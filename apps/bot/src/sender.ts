import { buildTelegramSend, classifyTelegramResponse, type HttpRequestSpec, type SendOutcome } from "@sofullchat/channels";
import type { Env, OutboundJob } from "./env.ts";

async function callTelegram(spec: HttpRequestSpec): Promise<SendOutcome> {
  try {
    const res = await fetch(spec.url, spec.init);
    const body = await res.json().catch(() => null);
    return classifyTelegramResponse(res.status, body);
  } catch (e) {
    return { kind: "retry", afterSeconds: 10, error: (e as Error).message };
  }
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
        let lastId: string | undefined;
        for (const spec of buildTelegramSend(env.TELEGRAM_BOT_TOKEN, job.externalUserId, msg)) {
          const r = await callTelegram(spec);
          if (r.kind === "retry") return r.afterSeconds;
          if (r.kind === "fail") {
            await setStatus(env, msg.id, "fallido", { error: r.error });
            lastId = undefined;
            break;
          }
          lastId = r.messageId;
        }
        if (lastId !== undefined) await setStatus(env, msg.id, "enviado", { externalId: lastId });
        break;
      }
      default:
        // WhatsApp, Instagram y Messenger llegan en F1 y F2.
        await setStatus(env, msg.id, "fallido", { error: `Canal ${job.channel} sin adaptador todavía` });
    }
  }
  return null;
}
