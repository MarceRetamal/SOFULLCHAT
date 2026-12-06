import { InboundEventSchema, contactKey, type InboundEvent } from "@sofullchat/core";
import {
  TELEGRAM_SECRET_HEADER,
  buildAnswerCallback,
  metaVerifyChallenge,
  parseMetaWebhook,
  parseTelegramUpdate,
  parseWebMessage,
  parseWhatsAppWebhook,
  verifyMetaSignature,
  verifyTelegramSecret,
  type MetaWebhook,
  type TelegramUpdate,
  type WaWebhook,
} from "@sofullchat/channels";
import { WINDOW_CLOSED } from "./contact-session.ts";
import { getSealer } from "./crypto.ts";
import type { Env, InboundJob, OutboundJob } from "./env.ts";
import { corsHeaders, isAdmin, json, readJson } from "./http.ts";
import { deliver } from "./sender.ts";
import { identityOf } from "./store.ts";
import { WIDGET_HTML } from "./widget.ts";

export { ContactSession } from "./contact-session.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function session(env: Env, channel: InboundJob["event"]["channel"], externalUserId: string) {
  return env.CONTACT_SESSION.get(env.CONTACT_SESSION.idFromName(contactKey(channel, externalUserId)));
}

async function telegramWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!verifyTelegramSecret(req.headers.get(TELEGRAM_SECRET_HEADER), env.TELEGRAM_WEBHOOK_SECRET)) {
    return new Response("forbidden", { status: 403 });
  }
  let update: TelegramUpdate;
  try {
    update = (await readJson(req, 65_536)) as TelegramUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  const parsed = parseTelegramUpdate(update, new Date());
  if (parsed) {
    await env.INBOUND.send({ type: "inbound", event: parsed.event });
    if (parsed.callbackQueryId) {
      const spec = buildAnswerCallback(env.TELEGRAM_BOT_TOKEN, parsed.callbackQueryId);
      ctx.waitUntil(fetch(spec.url, spec.init).catch(() => undefined));
    }
  }
  // Siempre 200 si el secreto es válido: Telegram reintenta cualquier otra respuesta.
  return new Response("ok");
}

async function whatsappWebhook(req: Request, url: URL, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (!env.WHATSAPP_PHONE_NUMBER_ID || !env.WHATSAPP_APP_SECRET || !env.WHATSAPP_VERIFY_TOKEN) {
    return new Response("not found", { status: 404 });
  }
  if (req.method === "GET") {
    const challenge = metaVerifyChallenge(url, env.WHATSAPP_VERIFY_TOKEN);
    return challenge ? new Response(challenge, { headers: { "content-type": "text/plain" } }) : new Response("forbidden", { status: 403 });
  }

  // La firma se calcula sobre el cuerpo crudo: hay que leerlo como texto antes de interpretarlo.
  const raw = await req.text();
  if (raw.length > 2_000_000) return new Response("too large", { status: 413 });
  if (!(await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), env.WHATSAPP_APP_SECRET))) {
    return new Response("forbidden", { status: 403 });
  }
  let body: WaWebhook;
  try {
    body = JSON.parse(raw) as WaWebhook;
  } catch {
    return new Response("bad request", { status: 400 });
  }

  const { events, statuses } = parseWhatsAppWebhook(body, env.WHATSAPP_PHONE_NUMBER_ID, new Date());
  for (let i = 0; i < events.length; i += 100) {
    await env.INBOUND.sendBatch(events.slice(i, i + 100).map((event) => ({ body: { type: "inbound" as const, event } })));
  }
  if (statuses.length) {
    const stmts = statuses.map((s) =>
      env.DB.prepare(
        `UPDATE messages SET delivery_status = ?,
           status = CASE WHEN ? = 'failed' THEN 'fallido' ELSE status END,
           error = COALESCE(?, error)
         WHERE external_message_id = ?`,
      ).bind(s.status, s.status, s.error ?? null, s.externalMessageId),
    );
    ctx.waitUntil(env.DB.batch(stmts).then(() => undefined, (e: Error) => console.error(`Estados de WhatsApp: ${e.message}`)));
  }
  return new Response("ok");
}

/** Webhook común de Instagram (object "instagram") y Messenger (object "page"). */
async function metaWebhook(req: Request, url: URL, env: Env): Promise<Response> {
  if (!env.META_PAGE_ID || !env.META_APP_SECRET || !env.META_VERIFY_TOKEN) return new Response("not found", { status: 404 });
  if (req.method === "GET") {
    const challenge = metaVerifyChallenge(url, env.META_VERIFY_TOKEN);
    return challenge ? new Response(challenge, { headers: { "content-type": "text/plain" } }) : new Response("forbidden", { status: 403 });
  }
  const raw = await req.text();
  if (raw.length > 2_000_000) return new Response("too large", { status: 413 });
  if (!(await verifyMetaSignature(raw, req.headers.get("x-hub-signature-256"), env.META_APP_SECRET))) {
    return new Response("forbidden", { status: 403 });
  }
  let body: MetaWebhook;
  try {
    body = JSON.parse(raw) as MetaWebhook;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  const events = parseMetaWebhook(body, { pageId: env.META_PAGE_ID, igAccountId: env.INSTAGRAM_ACCOUNT_ID || undefined }, new Date());
  for (let i = 0; i < events.length; i += 100) {
    await env.INBOUND.sendBatch(events.slice(i, i + 100).map((event) => ({ body: { type: "inbound" as const, event } })));
  }
  return new Response("ok");
}

/**
 * Si el remitente es un alias (id de Messenger de alguien que llegó por un comentario de Facebook),
 * el evento se entrega al contacto original y se recuerda a qué id hay que contestarle.
 */
async function resolveAlias(env: Env, event: InboundEvent): Promise<InboundEvent> {
  if (event.source === "comment" || (event.channel !== "messenger" && event.channel !== "instagram")) return event;
  const row = await env.DB.prepare("SELECT external_id FROM identity_aliases WHERE channel = ? AND alias_id = ?")
    .bind(event.channel, event.externalUserId)
    .first<{ external_id: string }>();
  return row ? { ...event, externalUserId: row.external_id, deliverTo: event.externalUserId } : event;
}

async function webPost(req: Request, env: Env, cors: Record<string, string>): Promise<Response> {
  let body: unknown;
  try {
    body = await readJson(req);
  } catch {
    return json({ error: "JSON inválido" }, 400, cors);
  }
  const event = parseWebMessage(body, new Date());
  if (!event) return json({ error: "Mensaje inválido" }, 400, cors);
  if (env.WEB_LIMITER) {
    const ip = req.headers.get("cf-connecting-ip") ?? "";
    const { success } = await env.WEB_LIMITER.limit({ key: `${event.externalUserId}:${ip}` });
    if (!success) return json({ error: "Demasiados mensajes. Esperá un minuto." }, 429, cors);
  }
  await env.INBOUND.send({ type: "inbound", event });
  return json({ ok: true }, 202, cors);
}

async function webPoll(url: URL, env: Env, cors: Record<string, string>): Promise<Response> {
  const sessionId = url.searchParams.get("session") ?? "";
  const after = Number(url.searchParams.get("after") ?? "0");
  if (!UUID.test(sessionId) || !Number.isInteger(after) || after < 0) return json({ error: "Parámetros inválidos" }, 400, cors);
  const rows = await env.DB.prepare(
    `SELECT m.rowid AS seq, m.body_json FROM messages m
       JOIN contact_identities ci ON ci.contact_id = m.contact_id
      WHERE ci.channel = 'web' AND ci.external_id = ? AND m.direction = 'out' AND m.rowid > ?
      ORDER BY m.rowid LIMIT 50`,
  )
    .bind(sessionId, after)
    .all<{ seq: number; body_json: string }>();
  const sealer = await getSealer(env.MESSAGES_KEY);
  const messages = [];
  for (const r of rows.results) messages.push({ seq: r.seq, ...(JSON.parse(await sealer.open(r.body_json)) as object) });
  return json({ messages }, 200, cors);
}

async function admin(req: Request, url: URL, env: Env): Promise<Response> {
  if (!isAdmin(req, env)) return json({ error: "No autorizado" }, 401);
  const parts = url.pathname.split("/").filter(Boolean); // ["admin", ...]

  if (req.method === "GET" && parts[1] === "handoffs") {
    const rows = await env.DB.prepare(
      `SELECT c.id, c.display_name, c.handoff_priority, c.handoff_since, c.handoff_note, ci.channel
         FROM contacts c JOIN contact_identities ci ON ci.contact_id = c.id
        WHERE c.handoff_since IS NOT NULL
        ORDER BY c.handoff_priority = 'alta' DESC, c.handoff_since`,
    ).all();
    return json({ handoffs: rows.results });
  }

  if (parts[1] === "contacts" && parts[2] && UUID.test(parts[2])) {
    const contactId = parts[2];
    const action = parts[3];

    if (req.method === "GET" && action === "messages") {
      const rows = await env.DB.prepare(
        `SELECT id, direction, sent_by, status, body_json, flow_id, node_id, error, created_at
           FROM messages WHERE contact_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 200`,
      )
        .bind(contactId)
        .all<{ body_json: string } & Record<string, unknown>>();
      const sealer = await getSealer(env.MESSAGES_KEY);
      const messages = [];
      for (const { body_json, ...rest } of rows.results) messages.push({ ...rest, body: JSON.parse(await sealer.open(body_json)) });
      return json({ messages });
    }

    if (req.method === "GET" && action === "profile") {
      const sealer = await getSealer(env.MESSAGES_KEY);
      const [fields, tags, ids] = await Promise.all([
        env.DB.prepare("SELECT key, value FROM contact_fields WHERE contact_id = ?").bind(contactId).all<{ key: string; value: string }>(),
        env.DB.prepare("SELECT tag FROM contact_tags WHERE contact_id = ?").bind(contactId).all<{ tag: string }>(),
        env.DB.prepare("SELECT channel, handle, last_inbound_at FROM contact_identities WHERE contact_id = ?")
          .bind(contactId)
          .all<{ channel: string; handle: string | null; last_inbound_at: string | null }>(),
      ]);
      const out: Record<string, string> = {};
      for (const f of fields.results) out[f.key] = await sealer.open(f.value);
      const identities = [];
      for (const i of ids.results) identities.push({ ...i, handle: i.handle ? await sealer.open(i.handle) : null });
      return json({ fields: out, tags: tags.results.map((t) => t.tag), identities });
    }

    const identity = await identityOf(env.DB, contactId);
    if (!identity) return json({ error: "Contacto inexistente" }, 404);
    const stub = session(env, identity.channel, identity.external_id);

    if (req.method === "GET" && action === "state") return json({ state: (await stub.getState()) ?? null });

    if (req.method === "POST" && action === "reply") {
      const body = (await readJson(req).catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 4000) return json({ error: "Texto inválido" }, 400);
      try {
        return json({ id: await stub.humanReply(text) }, 202);
      } catch (e) {
        if ((e as Error).message.includes(WINDOW_CLOSED)) {
          const error =
            identity.channel === "whatsapp"
              ? "Pasaron más de 24 h desde el último mensaje del contacto: solo se puede enviar una plantilla aprobada."
              : "La ventana para escribirle está cerrada: el contacto tiene que volver a escribir (o, si la app tiene Human Agent aprobado, hasta 7 días).";
          return json({ error }, 409);
        }
        throw e;
      }
    }

    if (req.method === "POST" && action === "template") {
      const body = (await readJson(req).catch(() => null)) as { name?: unknown; language?: unknown; bodyParams?: unknown } | null;
      const name = typeof body?.name === "string" ? body.name : "";
      const language = typeof body?.language === "string" ? body.language : "es_AR";
      const params = Array.isArray(body?.bodyParams) ? body.bodyParams : [];
      if (!/^[a-z0-9_]{1,512}$/.test(name) || !/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) return json({ error: "Plantilla inválida" }, 400);
      if (params.length > 20 || !params.every((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 1024)) {
        return json({ error: "Parámetros inválidos" }, 400);
      }
      if (identity.channel !== "whatsapp") return json({ error: "Las plantillas solo existen en WhatsApp" }, 400);
      return json({ id: await stub.sendTemplate({ name, language, bodyParams: params }) }, 202);
    }

    if (req.method === "POST" && action === "resume") {
      await stub.resume();
      return json({ ok: true });
    }
  }
  return json({ error: "No encontrado" }, 404);
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/webhooks/telegram" && req.method === "POST") return telegramWebhook(req, env, ctx);
    if (path === "/webhooks/whatsapp" && (req.method === "GET" || req.method === "POST")) return whatsappWebhook(req, url, env, ctx);
    if (path === "/webhooks/meta" && (req.method === "GET" || req.method === "POST")) return metaWebhook(req, url, env);

    if (path.startsWith("/web/")) {
      const cors = corsHeaders(req, env);
      if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      if (path === "/web/chat" && req.method === "GET") {
        return new Response(WIDGET_HTML, {
          headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self' " + (env.ALLOWED_ORIGINS ?? "").split(",").join(" "),
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
          },
        });
      }
      if (path === "/web/messages" && req.method === "POST") return webPost(req, env, cors);
      if (path === "/web/messages" && req.method === "GET") return webPoll(url, env, cors);
    }

    if (path.startsWith("/admin/")) return admin(req, url, env);
    if (path === "/health") return json({ ok: true });
    return new Response("not found", { status: 404 });
  },

  async queue(batch, env): Promise<void> {
    if (batch.queue.endsWith("-inbound")) {
      for (const msg of batch.messages as readonly Message<InboundJob>[]) {
        const parsed = InboundEventSchema.safeParse(msg.body.event);
        if (!parsed.success) {
          console.error("Evento inválido descartado");
          msg.ack();
          continue;
        }
        try {
          const event = await resolveAlias(env, parsed.data);
          await session(env, event.channel, event.externalUserId).handleInbound(event);
          msg.ack();
        } catch (e) {
          console.error(`Error procesando ${parsed.data.eventId}: ${(e as Error).message}`);
          msg.retry({ delaySeconds: 5 });
        }
      }
      return;
    }
    for (const msg of batch.messages as readonly Message<OutboundJob>[]) {
      try {
        const wait = await deliver(env, msg.body);
        if (wait === null) msg.ack();
        else msg.retry({ delaySeconds: Math.min(Math.max(wait, 1), 300) });
      } catch (e) {
        console.error(`Error enviando: ${(e as Error).message}`);
        msg.retry({ delaySeconds: 15 });
      }
    }
  },

  async scheduled(_controller, env): Promise<void> {
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
    await env.DB.prepare("DELETE FROM events_inbox WHERE received_at < ?").bind(cutoff).run();
  },
} satisfies ExportedHandler<Env, InboundJob | OutboundJob>;
