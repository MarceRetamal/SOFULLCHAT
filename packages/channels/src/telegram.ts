import { timingSafeEqual, type InboundEvent, type OutboundMessage } from "@sofullchat/core";

/** Subconjunto del objeto Update de la Bot API que usa el adaptador. */
export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    date: number;
    chat: { id: number; type: string };
    from?: { id: number; first_name?: string; last_name?: string; username?: string; is_bot?: boolean };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: { id: number; first_name?: string; last_name?: string; username?: string };
    message?: { chat: { id: number; type: string } };
    data?: string;
  };
}

export interface ParsedTelegramUpdate {
  event: InboundEvent;
  /** Si viene de un botón, hay que confirmarlo con answerCallbackQuery. */
  callbackQueryId?: string;
}

export const TELEGRAM_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";
export const TELEGRAM_MAX_TEXT = 4096;

/** Verifica el encabezado secreto que Telegram envía si se configuró secret_token en setWebhook. */
export function verifyTelegramSecret(header: string | null, secret: string): boolean {
  if (!header || !secret) return false;
  return timingSafeEqual(header, secret);
}

function fullName(u: { first_name?: string; last_name?: string; username?: string }): string | undefined {
  const n = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
  return n || u.username || undefined;
}

/**
 * Traduce un Update de Telegram a evento canónico.
 * Solo se atienden chats privados: el bot ignora grupos y canales.
 */
export function parseTelegramUpdate(u: TelegramUpdate, receivedAt: Date): ParsedTelegramUpdate | null {
  if (u.message) {
    const m = u.message;
    if (m.chat.type !== "private" || m.from?.is_bot || m.text === undefined) return null;
    return {
      event: {
        eventId: `tg:${u.update_id}`,
        channel: "telegram",
        externalUserId: String(m.chat.id),
        displayName: m.from ? fullName(m.from) : undefined,
        receivedAt: receivedAt.toISOString(),
        text: m.text.slice(0, TELEGRAM_MAX_TEXT),
      },
    };
  }
  if (u.callback_query) {
    const q = u.callback_query;
    if (!q.data || (q.message && q.message.chat.type !== "private")) return null;
    return {
      event: {
        eventId: `tg:${u.update_id}`,
        channel: "telegram",
        externalUserId: String(q.message?.chat.id ?? q.from.id),
        displayName: fullName(q.from),
        receivedAt: receivedAt.toISOString(),
        payload: q.data.slice(0, 64),
      },
      callbackQueryId: q.id,
    };
  }
  return null;
}

export interface HttpRequestSpec {
  url: string;
  init: { method: "POST"; headers: Record<string, string>; body: string };
}

function call(token: string, method: string, body: unknown): HttpRequestSpec {
  return {
    url: `https://api.telegram.org/bot${token}/${method}`,
    init: { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
  };
}

/** Parte un texto largo en trozos que Telegram acepta, cortando preferentemente en saltos de línea. */
export function splitText(text: string, max = TELEGRAM_MAX_TEXT): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  parts.push(rest);
  return parts;
}

/** Arma las llamadas sendMessage para un mensaje. Los botones van en el último trozo. */
export function buildTelegramSend(token: string, chatId: string, msg: OutboundMessage): HttpRequestSpec[] {
  const chunks = splitText(msg.text);
  return chunks.map((text, i) => {
    const body: Record<string, unknown> = { chat_id: chatId, text, link_preview_options: { is_disabled: true } };
    if (i === chunks.length - 1 && msg.quickReplies?.length) {
      body.reply_markup = {
        inline_keyboard: msg.quickReplies.map((q) => [{ text: q.title, callback_data: q.payload }]),
      };
    }
    return call(token, "sendMessage", body);
  });
}

export function buildAnswerCallback(token: string, callbackQueryId: string): HttpRequestSpec {
  return call(token, "answerCallbackQuery", { callback_query_id: callbackQueryId });
}

export function buildSetWebhook(token: string, url: string, secret: string): HttpRequestSpec {
  return call(token, "setWebhook", {
    url,
    secret_token: secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
  });
}

/** Clasifica la respuesta de la Bot API para decidir si reintentar. */
export type SendOutcome =
  | { kind: "ok"; messageId?: string; recipientId?: string }
  | { kind: "retry"; afterSeconds: number; error: string }
  | { kind: "fail"; error: string };

export function classifyTelegramResponse(status: number, body: unknown): SendOutcome {
  const b = (body ?? {}) as { ok?: boolean; description?: string; result?: { message_id?: number }; parameters?: { retry_after?: number } };
  if (status === 200 && b.ok) return { kind: "ok", messageId: b.result?.message_id?.toString() };
  const error = `${status} ${b.description ?? "sin descripción"}`;
  if (status === 429) return { kind: "retry", afterSeconds: b.parameters?.retry_after ?? 5, error };
  if (status >= 500) return { kind: "retry", afterSeconds: 10, error };
  return { kind: "fail", error };
}
