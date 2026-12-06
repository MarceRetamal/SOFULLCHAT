import type { InboundEvent, OutboundMessage } from "@sofullchat/core";
import type { HttpRequestSpec, SendOutcome } from "./telegram.ts";

/**
 * Adaptador de WhatsApp Cloud API.
 * Referencias (verificadas el 06/12/2026, Graph API v27.0):
 * - Botones de respuesta: hasta 3, título hasta 20 caracteres, cuerpo hasta 1024.
 * - Listas: hasta 10 filas, título de fila hasta 24, botón hasta 20, cuerpo hasta 4096.
 * - Identidad: desde abril de 2026 cada usuario trae un BSUID (`from_user_id` / `user_id`);
 *   el teléfono (`from` / `wa_id`) puede faltar si el usuario adoptó nombre de usuario.
 */

export const WA_TEXT_MAX = 4096;
export const WA_BUTTON_BODY_MAX = 1024;
export const WA_BUTTON_TITLE_MAX = 20;
export const WA_MAX_BUTTONS = 3;
export const WA_LIST_ROW_TITLE_MAX = 24;
export const WA_LIST_MAX_ROWS = 10;

interface WaMessage {
  id: string;
  from?: string;
  from_user_id?: string;
  timestamp?: string;
  type: string;
  text?: { body?: string };
  interactive?: {
    type: string;
    button_reply?: { id: string; title?: string };
    list_reply?: { id: string; title?: string };
  };
  button?: { payload?: string; text?: string };
  image?: { id?: string };
  audio?: { id?: string };
  video?: { id?: string };
  document?: { id?: string };
  sticker?: { id?: string };
  errors?: unknown[];
}

interface WaStatus {
  id: string;
  status: "sent" | "delivered" | "read" | "failed" | string;
  recipient_id?: string;
  recipient_user_id?: string;
  errors?: { code?: number; title?: string; message?: string }[];
}

export interface WaWebhook {
  object?: string;
  entry?: {
    id?: string;
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        contacts?: { profile?: { name?: string; username?: string }; wa_id?: string; user_id?: string }[];
        messages?: WaMessage[];
        statuses?: WaStatus[];
      };
    }[];
  }[];
}

export interface WaStatusUpdate {
  externalMessageId: string;
  status: string;
  error?: string;
}

export interface ParsedWaWebhook {
  events: InboundEvent[];
  statuses: WaStatusUpdate[];
}

const MEDIA_TYPES = ["image", "audio", "video", "document", "sticker"] as const;

/**
 * Traduce un webhook de WhatsApp a eventos canónicos y actualizaciones de estado.
 * Solo procesa el número de negocio configurado: lo demás se ignora.
 */
export function parseWhatsAppWebhook(body: WaWebhook, phoneNumberId: string, receivedAt: Date): ParsedWaWebhook {
  const out: ParsedWaWebhook = { events: [], statuses: [] };
  if (body.object !== "whatsapp_business_account") return out;

  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages" || !change.value) continue;
      const v = change.value;
      if (v.metadata?.phone_number_id !== phoneNumberId) continue;

      for (const m of v.messages ?? []) {
        const userId = m.from_user_id ?? m.from;
        if (!userId || m.errors?.length) continue;
        const contact = v.contacts?.find((c) => (c.user_id && c.user_id === m.from_user_id) || (c.wa_id && c.wa_id === m.from)) ?? v.contacts?.[0];
        const base = {
          eventId: `wa:${m.id}`,
          channel: "whatsapp" as const,
          externalUserId: userId,
          displayName: contact?.profile?.name || contact?.profile?.username || undefined,
          handle: m.from ? `+${m.from.replace(/^\+/, "")}` : undefined,
          receivedAt: receivedAt.toISOString(),
        };

        if (m.type === "text" && m.text?.body !== undefined) {
          out.events.push({ ...base, text: m.text.body.slice(0, WA_TEXT_MAX) });
        } else if (m.type === "interactive") {
          const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
          if (reply?.id) out.events.push({ ...base, payload: reply.id.slice(0, 200) });
        } else if (m.type === "button" && (m.button?.payload || m.button?.text)) {
          // Botón de respuesta rápida de una plantilla.
          out.events.push({ ...base, payload: (m.button.payload || m.button.text)!.slice(0, 200) });
        } else if ((MEDIA_TYPES as readonly string[]).includes(m.type)) {
          const media = m[m.type as (typeof MEDIA_TYPES)[number]];
          out.events.push({ ...base, attachment: { type: m.type, id: media?.id } });
        }
        // reaction, location, contacts, system, unsupported: se ignoran en F1.
      }

      for (const s of v.statuses ?? []) {
        const e = s.errors?.[0];
        out.statuses.push({
          externalMessageId: s.id,
          status: s.status,
          error: e ? `${e.code ?? ""} ${e.title ?? e.message ?? ""}`.trim() : undefined,
        });
      }
    }
  }
  return out;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function splitText(text: string, max: number): string[] {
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

/** Destinatario: BSUID (contiene un punto, p. ej. AR.123...) o teléfono. */
function recipient(externalUserId: string): Record<string, string> {
  return externalUserId.includes(".") ? { recipient: externalUserId } : { to: externalUserId };
}

export interface WaConfig {
  token: string;
  phoneNumberId: string;
  apiVersion: string;
}

function call(cfg: WaConfig, payload: Record<string, unknown>): HttpRequestSpec {
  return {
    url: `https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`,
    init: {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...payload }),
    },
  };
}

/**
 * Arma las llamadas para un mensaje. Con opciones: botones si son hasta 3 con títulos cortos;
 * si no, lista (hasta 10). Los textos largos se parten y las opciones van con el último trozo.
 */
export function buildWhatsAppSend(cfg: WaConfig, externalUserId: string, msg: OutboundMessage): HttpRequestSpec[] {
  const to = recipient(externalUserId);

  if (msg.template) {
    const t = msg.template;
    const components = t.bodyParams?.length
      ? [{ type: "body", parameters: t.bodyParams.map((text) => ({ type: "text", text })) }]
      : undefined;
    return [call(cfg, { ...to, type: "template", template: { name: t.name, language: { code: t.language }, ...(components ? { components } : {}) } })];
  }

  const qrs = (msg.quickReplies ?? []).slice(0, WA_LIST_MAX_ROWS);
  if (qrs.length === 0) {
    return splitText(msg.text, WA_TEXT_MAX).map((body) => call(cfg, { ...to, type: "text", text: { body, preview_url: false } }));
  }

  const useButtons = qrs.length <= WA_MAX_BUTTONS && qrs.every((q) => q.title.length <= WA_BUTTON_TITLE_MAX);
  const lastMax = useButtons ? WA_BUTTON_BODY_MAX : WA_TEXT_MAX;
  const chunks = splitText(msg.text, WA_TEXT_MAX);
  // El último trozo lleva las opciones; si excede el máximo del interactivo, se parte otra vez.
  const tail = splitText(chunks.pop()!, lastMax);
  const lastBody = tail.pop()!;
  const plain = [...chunks, ...tail];

  const interactive = useButtons
    ? {
        type: "button",
        body: { text: lastBody },
        action: { buttons: qrs.map((q) => ({ type: "reply", reply: { id: q.payload, title: q.title } })) },
      }
    : {
        type: "list",
        body: { text: lastBody },
        action: {
          button: "Ver opciones",
          sections: [{ title: "Opciones", rows: qrs.map((q) => ({ id: q.payload, title: truncate(q.title, WA_LIST_ROW_TITLE_MAX) })) }],
        },
      };

  return [
    ...plain.map((body) => call(cfg, { ...to, type: "text", text: { body, preview_url: false } })),
    call(cfg, { ...to, type: "interactive", interactive }),
  ];
}

/** Códigos que conviene reintentar: límites de envío y errores temporales. */
const RETRY_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131048, 131056, 133004]);

/**
 * Clasifica la respuesta del endpoint /messages.
 * 131047 (fuera de la ventana de 24 h) es definitivo: hace falta una plantilla.
 */
export function classifyWhatsAppResponse(status: number, body: unknown): SendOutcome {
  const b = (body ?? {}) as { messages?: { id?: string }[]; error?: { code?: number; message?: string; error_data?: { details?: string } } };
  if (status >= 200 && status < 300 && b.messages?.[0]?.id) return { kind: "ok", messageId: b.messages[0].id };
  const code = b.error?.code;
  const error = `${status} ${code ?? ""} ${b.error?.error_data?.details ?? b.error?.message ?? "sin descripción"}`.replace(/\s+/g, " ").trim();
  if (status === 429 || status >= 500 || (code !== undefined && RETRY_CODES.has(code))) {
    return { kind: "retry", afterSeconds: code === 131056 ? 60 : 10, error };
  }
  return { kind: "fail", error };
}

export function isOutsideWindowError(error: string): boolean {
  return /\b131047\b/.test(error);
}
