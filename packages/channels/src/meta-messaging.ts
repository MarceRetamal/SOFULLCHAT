import type { Channel, InboundEvent, OutboundMessage, QuickReply } from "@sofullchat/core";
import type { HttpRequestSpec, SendOutcome } from "./telegram.ts";

/**
 * Adaptador de Instagram y Messenger por la plataforma de mensajería de Meta (Facebook Login,
 * token de página, host graph.facebook.com). Un solo token y un solo webhook sirven a los dos canales.
 * Referencias (verificadas el 06/12/2026, Graph API v27.0):
 * - Texto: Instagram hasta 1000 bytes UTF-8; Messenger menos de 2000 caracteres.
 * - Respuestas rápidas: hasta 13, título hasta 20 caracteres. En Instagram no se ven en escritorio.
 * - Respuesta privada: `recipient.comment_id`, un único mensaje por comentario, dentro de los 7 días.
 * - Etiqueta HUMAN_AGENT: respuesta humana hasta 7 días después del último mensaje del contacto.
 */

export const IG_TEXT_MAX_BYTES = 1000;
export const MSGR_TEXT_MAX = 1999;
export const META_MAX_QUICK_REPLIES = 13;
export const META_QR_TITLE_MAX = 20;

export interface MetaIds {
  /** Página de Facebook (Messenger y, vinculada, la cuenta de Instagram). */
  pageId: string;
  /** Cuenta profesional de Instagram vinculada a la página. Vacío si no se usa Instagram. */
  igAccountId?: string;
}

interface MetaMessaging {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    quick_reply?: { payload?: string };
    attachments?: { type?: string; payload?: { url?: string } }[];
    reply_to?: { mid?: string; story?: { id?: string; url?: string } };
  };
  postback?: { mid?: string; payload?: string; title?: string };
}

interface MetaChange {
  field?: string;
  value?: {
    // Instagram (comments / live_comments)
    id?: string;
    text?: string;
    from?: { id?: string; username?: string; name?: string };
    media?: { id?: string };
    // Facebook (feed)
    item?: string;
    verb?: string;
    comment_id?: string;
    post_id?: string;
    message?: string;
  };
}

export interface MetaWebhook {
  object?: string;
  entry?: { id?: string; time?: number; messaging?: MetaMessaging[]; changes?: MetaChange[] }[];
}

const MEDIA = new Set(["image", "audio", "video", "file", "media", "ig_reel", "reel", "ig_post", "share", "story", "ig_story", "sticker"]);

/**
 * Traduce un webhook de Meta (object "instagram" o "page") a eventos canónicos.
 * Descarta ecos de lo que envía la propia cuenta, mensajes borrados y cuentas que no son las configuradas.
 */
export function parseMetaWebhook(body: MetaWebhook, ids: MetaIds, receivedAt: Date): InboundEvent[] {
  const out: InboundEvent[] = [];
  const channel: Channel | undefined =
    body.object === "instagram" ? "instagram" : body.object === "page" ? "messenger" : undefined;
  if (!channel) return out;
  const own = channel === "instagram" ? ids.igAccountId : ids.pageId;
  if (!own) return out;
  const prefix = channel === "instagram" ? "ig" : "fb";
  const at = receivedAt.toISOString();

  for (const entry of body.entry ?? []) {
    if (entry.id !== own) continue;

    for (const m of entry.messaging ?? []) {
      const from = m.sender?.id;
      if (!from || from === own) continue;
      const base = { channel, externalUserId: from, receivedAt: at };

      if (m.postback?.payload) {
        const id = m.postback.mid ?? `${from}:${m.timestamp ?? 0}`;
        out.push({ ...base, eventId: `${prefix}:pb:${id}`, payload: m.postback.payload.slice(0, 200) });
        continue;
      }
      const msg = m.message;
      if (!msg?.mid || msg.is_echo || msg.is_deleted) continue;
      const eventId = `${prefix}:${msg.mid}`;

      if (msg.quick_reply?.payload) {
        out.push({ ...base, eventId, payload: msg.quick_reply.payload.slice(0, 200) });
        continue;
      }
      const mention = msg.attachments?.find((a) => a.type === "story_mention");
      if (mention) {
        out.push({ ...base, eventId, source: "story_mention", attachment: { type: "story_mention" } });
        continue;
      }
      const source = msg.reply_to?.story ? ("story_reply" as const) : undefined;
      if (msg.text !== undefined) {
        out.push({ ...base, eventId, text: msg.text.slice(0, 4096), ...(source ? { source } : {}) });
        continue;
      }
      const media = msg.attachments?.find((a) => a.type && MEDIA.has(a.type));
      if (media?.type) out.push({ ...base, eventId, attachment: { type: media.type }, ...(source ? { source } : {}) });
      else if (msg.is_unsupported) out.push({ ...base, eventId, attachment: { type: "unsupported" } });
    }

    for (const c of entry.changes ?? []) {
      const v = c.value;
      if (!v) continue;
      if (channel === "instagram" && (c.field === "comments" || c.field === "live_comments")) {
        if (!v.id || !v.from?.id || v.from.id === own) continue;
        out.push({
          eventId: `igc:${v.id}`,
          channel,
          externalUserId: v.from.id,
          displayName: v.from.username,
          receivedAt: at,
          text: (v.text ?? "").slice(0, 4096),
          source: "comment",
          comment: { id: v.id, mediaId: v.media?.id },
        });
      } else if (channel === "messenger" && c.field === "feed") {
        if (v.item !== "comment" || v.verb !== "add" || !v.comment_id || v.from?.id === own) continue;
        out.push({
          eventId: `fbc:${v.comment_id}`,
          channel,
          // Facebook puede omitir al autor del comentario: el contacto queda identificado por el comentario
          // hasta que conteste la respuesta privada (ver alias en el envío).
          externalUserId: v.from?.id ?? `c:${v.comment_id}`,
          displayName: v.from?.name,
          receivedAt: at,
          text: (v.message ?? "").slice(0, 4096),
          source: "comment",
          comment: { id: v.comment_id, mediaId: v.post_id },
        });
      }
    }
  }
  return out;
}

const enc = new TextEncoder();
const bytes = (s: string) => enc.encode(s).length;

/** Corta el texto en trozos que no superan `max` según la medida dada (bytes o caracteres), sin romper caracteres. */
export function splitMeasured(text: string, max: number, measure: (s: string) => number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (measure(rest) > max) {
    // Mayor prefijo (en puntos de código) que entra en el límite.
    const chars = Array.from(rest);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (measure(chars.slice(0, mid).join("")) <= max) lo = mid;
      else hi = mid - 1;
    }
    const head = chars.slice(0, lo).join("");
    let cut = head.lastIndexOf("\n");
    if (cut < head.length / 2) cut = head.lastIndexOf(" ");
    if (cut < head.length / 2) cut = head.length;
    parts.push(head.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, "");
  }
  parts.push(rest);
  return parts;
}

/** Recorta al límite agregando "…". */
export function truncateMeasured(text: string, max: number, measure: (s: string) => number): string {
  if (measure(text) <= max) return text;
  const chars = Array.from(text);
  while (chars.length && measure(chars.join("") + "…") > max) chars.pop();
  return chars.join("") + "…";
}

function limits(channel: Channel) {
  return channel === "instagram"
    ? { max: IG_TEXT_MAX_BYTES, measure: bytes }
    : { max: MSGR_TEXT_MAX, measure: (s: string) => Array.from(s).length };
}

function quickReplies(qrs: QuickReply[]) {
  return qrs.slice(0, META_MAX_QUICK_REPLIES).map((q) => ({
    content_type: "text",
    title: truncateMeasured(q.title, META_QR_TITLE_MAX, (s) => Array.from(s).length),
    payload: q.payload,
  }));
}

export interface MetaConfig {
  token: string;
  pageId: string;
  apiVersion: string;
}

function graph(cfg: MetaConfig, path: string, body: Record<string, unknown>): HttpRequestSpec {
  return {
    url: `https://graph.facebook.com/${cfg.apiVersion}/${path}`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(body),
    },
  };
}

/**
 * Arma las llamadas para un mensaje de Instagram o Messenger.
 * - Respuesta privada: un solo mensaje (se recorta si excede el límite). En Instagram las opciones van
 *   numeradas en el texto, porque la respuesta privada se documenta solo con texto y los botones no se ven en escritorio.
 * - Mensaje normal: el texto largo se parte y las respuestas rápidas van con el último trozo.
 * - humanAgent: fuera de las 24 h, con la etiqueta HUMAN_AGENT.
 */
export function buildMetaSend(cfg: MetaConfig, channel: "instagram" | "messenger", recipientId: string, msg: OutboundMessage): HttpRequestSpec[] {
  const { max, measure } = limits(channel);
  const qrs = msg.quickReplies ?? [];
  const path = `${cfg.pageId}/messages`;

  if (msg.privateReplyTo) {
    let text = msg.text;
    let withQrs = qrs.length > 0;
    if (channel === "instagram" && qrs.length) {
      text = `${text}\n\n${qrs.map((q, i) => `${i + 1}. ${q.title}`).join("\n")}\n\nRespondé con el número o el texto de la opción.`;
      withQrs = false;
    }
    const message: Record<string, unknown> = { text: truncateMeasured(text, max, measure) };
    if (withQrs) message.quick_replies = quickReplies(qrs);
    return [graph(cfg, path, { recipient: { comment_id: msg.privateReplyTo }, message })];
  }

  const type = msg.humanAgent ? { messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" } : { messaging_type: "RESPONSE" };
  const chunks = splitMeasured(msg.text, max, measure);
  return chunks.map((text, i) => {
    const message: Record<string, unknown> = { text };
    if (i === chunks.length - 1 && qrs.length) message.quick_replies = quickReplies(qrs);
    return graph(cfg, path, { recipient: { id: recipientId }, ...type, message });
  });
}

/** Respuesta pública a un comentario: Instagram usa /replies; Facebook, /comments. */
export function buildCommentReply(cfg: MetaConfig, channel: "instagram" | "messenger", commentId: string, text: string): HttpRequestSpec {
  const edge = channel === "instagram" ? "replies" : "comments";
  return graph(cfg, `${encodeURIComponent(commentId)}/${edge}`, { message: text });
}

/** Límites de uso y errores temporales de la Graph API. */
const RETRY_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export function classifyMetaResponse(status: number, body: unknown): SendOutcome {
  const b = (body ?? {}) as {
    message_id?: string;
    recipient_id?: string;
    id?: string;
    error?: { code?: number; error_subcode?: number; message?: string };
  };
  if (status >= 200 && status < 300 && (b.message_id || b.id)) {
    return { kind: "ok", messageId: b.message_id ?? b.id, recipientId: b.recipient_id };
  }
  const code = b.error?.code;
  const sub = b.error?.error_subcode;
  const error = `${status} ${code ?? ""}${sub ? `/${sub}` : ""} ${b.error?.message ?? "sin descripción"}`.replace(/\s+/g, " ").trim();
  if (status === 429 || status >= 500 || (code !== undefined && RETRY_CODES.has(code))) {
    return { kind: "retry", afterSeconds: code === 613 || code === 32 ? 60 : 10, error };
  }
  return { kind: "fail", error };
}
