import { InboundEventSchema, contactKey } from "@sofullchat/core";
import {
  TELEGRAM_SECRET_HEADER,
  buildAnswerCallback,
  parseTelegramUpdate,
  parseWebMessage,
  verifyTelegramSecret,
  type TelegramUpdate,
} from "@sofullchat/channels";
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
  const messages = rows.results.map((r) => ({ seq: r.seq, ...(JSON.parse(r.body_json) as object) }));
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
        .all();
      return json({ messages: rows.results });
    }

    const identity = await identityOf(env.DB, contactId);
    if (!identity) return json({ error: "Contacto inexistente" }, 404);
    const stub = session(env, identity.channel, identity.external_id);

    if (req.method === "GET" && action === "state") return json({ state: (await stub.getState()) ?? null });

    if (req.method === "POST" && action === "reply") {
      const body = (await readJson(req).catch(() => null)) as { text?: unknown } | null;
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!text || text.length > 4000) return json({ error: "Texto inválido" }, 400);
      return json({ id: await stub.humanReply(text) }, 202);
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
          await session(env, parsed.data.channel, parsed.data.externalUserId).handleInbound(parsed.data);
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
