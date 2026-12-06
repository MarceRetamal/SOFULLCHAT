import {
  buildTelegramSend,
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
      default:
        // Instagram y Messenger llegan en F2.
        await setStatus(env, msg.id, "fallido", { error: `Canal ${job.channel} sin adaptador todavía` });
    }
  }
  return null;
}
