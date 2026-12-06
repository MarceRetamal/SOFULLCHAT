import {
  buildCommentReply,
  buildMetaSend,
  buildTelegramSend,
  classifyMetaResponse,
  buildWhatsAppSend,
  classifyTelegramResponse,
  classifyWhatsAppResponse,
  isOutsideWindowError,
  type HttpRequestSpec,
  type SendOutcome,
} from "@sofullchat/channels";
import type { Env, OutboundJob } from "./env.ts";

async function callApi(spec: HttpRequestSpec, classify: (status: number, body: unknown) => SendOutcome): Promise<SendOutcome> {
  try {
    const res = await fetch(spec.url, spec.init);
    const body = await res.json().catch(() => null);
    return classify(res.status, body);
  } catch (e) {
    return { kind: "retry", afterSeconds: 10, error: (e as Error).message };
  }
}

const callTelegram = (spec: HttpRequestSpec) => callApi(spec, classifyTelegramResponse);
const callWhatsApp = (spec: HttpRequestSpec) => callApi(spec, classifyWhatsAppResponse);
const callMeta = (spec: HttpRequestSpec) => callApi(spec, classifyMetaResponse);

function metaConfig(env: Env) {
  if (!env.META_PAGE_TOKEN || !env.META_PAGE_ID) return null;
  return { token: env.META_PAGE_TOKEN, pageId: env.META_PAGE_ID, apiVersion: env.META_API_VERSION || "v27.0" };
}

/** Errores de Meta que conviene explicar en el panel. */
function explainMetaError(error: string, privateReply: boolean): string {
  if (privateReply) return `Respuesta privada rechazada (ya enviada, comentario de más de 7 días o sin permiso): ${error}`;
  if (/\b10\/2018278\b/.test(error)) return `Fuera de la ventana de 24 h: ${error}`;
  if (/\b551\b/.test(error)) return `La persona no está disponible para recibir mensajes: ${error}`;
  return error;
}

/** Envía las llamadas de un mensaje en orden. Devuelve el id externo del último trozo, o el resultado de error. */
async function sendSpecs(
  specs: HttpRequestSpec[],
  call: (s: HttpRequestSpec) => Promise<SendOutcome>,
): Promise<SendOutcome> {
  let last: SendOutcome = { kind: "ok" };
  for (const spec of specs) {
    last = await call(spec);
    if (last.kind !== "ok") return last;
  }
  return last;
}

async function setStatus(env: Env, id: string, status: "enviado" | "fallido", extra: { externalId?: string; error?: string } = {}) {
  await env.DB.prepare("UPDATE messages SET status = ?, external_message_id = COALESCE(?, external_message_id), error = ? WHERE id = ?")
    .bind(status, extra.externalId ?? null, extra.error ?? null, id)
    .run();
}

/**
 * Envía un trabajo de la cola de salida. Los mensajes ya enviados se saltean,
 * así un reintento del lote no duplica lo que el contacto ya recibió.
 * Devuelve los segundos a esperar si hay que reintentar, o null si terminó.
 */
export async function deliver(env: Env, job: OutboundJob): Promise<number | null> {
  if (job.type === "notify") {
    if (!env.OWNER_TELEGRAM_CHAT_ID || !env.TELEGRAM_BOT_TOKEN) return null;
    for (const spec of buildTelegramSend(env.TELEGRAM_BOT_TOKEN, env.OWNER_TELEGRAM_CHAT_ID, { id: "aviso", text: job.text })) {
      const r = await callTelegram(spec);
      if (r.kind === "retry") return r.afterSeconds;
      if (r.kind === "fail") console.error(`Aviso al titular no enviado: ${r.error}`);
    }
    return null;
  }

  if (job.type === "comment_reply") {
    const cfg = metaConfig(env);
    if (!cfg) return null;
    const r = await callMeta(buildCommentReply(cfg, job.channel, job.commentId, job.text));
    if (r.kind === "retry") return r.afterSeconds;
    const at = new Date().toISOString();
    await env.DB.prepare("INSERT INTO audit_log (actor, action, contact_id, detail, at) VALUES ('bot', ?, ?, ?, ?)")
      .bind(r.kind === "ok" ? "respuesta_publica" : "respuesta_publica_fallida", job.contactId, r.kind === "ok" ? null : r.error, at)
      .run();
    return null;
  }

  const ids = job.messages.map((m) => m.id);
  const placeholders = ids.map(() => "?").join(",");
  const rows = await env.DB.prepare(`SELECT id, status FROM messages WHERE id IN (${placeholders})`)
    .bind(...ids)
    .all<{ id: string; status: string }>();
  const done = new Set(rows.results.filter((r) => r.status === "enviado" || r.status === "fallido").map((r) => r.id));

  for (const msg of job.messages) {
    if (done.has(msg.id)) continue;
    switch (job.channel) {
      case "web":
        // El widget lee por consulta periódica: queda disponible apenas se marca enviado.
        await setStatus(env, msg.id, "enviado");
        break;
      case "telegram": {
        const r = await sendSpecs(buildTelegramSend(env.TELEGRAM_BOT_TOKEN, job.externalUserId, msg), callTelegram);
        if (r.kind === "retry") return r.afterSeconds;
        if (r.kind === "fail") await setStatus(env, msg.id, "fallido", { error: r.error });
        else await setStatus(env, msg.id, "enviado", { externalId: r.messageId });
        break;
      }
      case "whatsapp": {
        if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) {
          await setStatus(env, msg.id, "fallido", { error: "WhatsApp sin configurar" });
          break;
        }
        const cfg = { token: env.WHATSAPP_TOKEN, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID, apiVersion: env.WHATSAPP_API_VERSION || "v27.0" };
        const r = await sendSpecs(buildWhatsAppSend(cfg, job.externalUserId, msg), callWhatsApp);
        if (r.kind === "retry") return r.afterSeconds;
        if (r.kind === "fail") {
          const error = isOutsideWindowError(r.error) ? `Fuera de la ventana de 24 h: usar una plantilla (${r.error})` : r.error;
          await setStatus(env, msg.id, "fallido", { error });
        } else {
          await setStatus(env, msg.id, "enviado", { externalId: r.messageId });
        }
        break;
      }
      case "instagram":
      case "messenger": {
        const cfg = metaConfig(env);
        if (!cfg || (job.channel === "instagram" && !env.INSTAGRAM_ACCOUNT_ID)) {
          await setStatus(env, msg.id, "fallido", { error: `${job.channel} sin configurar` });
          break;
        }
        const r = await sendSpecs(buildMetaSend(cfg, job.channel, job.externalUserId, msg), callMeta);
        if (r.kind === "retry") return r.afterSeconds;
        if (r.kind === "fail") {
          await setStatus(env, msg.id, "fallido", { error: explainMetaError(r.error, !!msg.privateReplyTo) });
          break;
        }
        await setStatus(env, msg.id, "enviado", { externalId: r.messageId });
        // La respuesta privada revela el id de chat de quien comentó. Si difiere del id del comentario
        // (Facebook), se guarda como alias para que su respuesta siga en la misma conversación.
        const canonical = job.canonicalId ?? job.externalUserId;
        if (msg.privateReplyTo && r.recipientId && r.recipientId !== canonical) {
          await env.DB.prepare("INSERT OR IGNORE INTO identity_aliases (channel, alias_id, external_id, created_at) VALUES (?, ?, ?, ?)")
            .bind(job.channel, r.recipientId, canonical, new Date().toISOString())
            .run();
        }
        break;
      }
      default:
        await setStatus(env, msg.id, "fallido", { error: "Canal sin adaptador" });
    }
  }
  return null;
}
