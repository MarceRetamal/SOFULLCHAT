import { z } from "zod";

/** Canales soportados. Los de Meta quedan declarados para las fases F1 y F2. */
export const CHANNELS = ["telegram", "web", "whatsapp", "instagram", "messenger"] as const;
export type Channel = (typeof CHANNELS)[number];

/** Orígenes posibles de un evento entrante. */
export const EVENT_SOURCES = ["message", "comment", "story_reply", "story_mention"] as const;
export type EventSource = (typeof EVENT_SOURCES)[number];

export const QuickReplySchema = z.object({
  title: z.string().min(1).max(40),
  payload: z.string().min(1).max(64),
});
export type QuickReply = z.infer<typeof QuickReplySchema>;

/**
 * Evento canónico: lo que produce cualquier adaptador de canal al recibir un mensaje.
 * El motor nunca ve el formato propio de Telegram, Meta o el chat web.
 */
export const InboundEventSchema = z
  .object({
    /** Identificador único del evento en su canal; se usa para descartar duplicados. */
    eventId: z.string().min(1).max(200),
    channel: z.enum(CHANNELS),
    /** Identificador del contacto en el canal (chat id de Telegram, sesión del chat web, etc.). */
    externalUserId: z.string().min(1).max(200),
    displayName: z.string().max(200).optional(),
    receivedAt: z.iso.datetime(),
    text: z.string().max(4096).optional(),
    /** Payload de una respuesta rápida o botón. */
    payload: z.string().max(200).optional(),
    /** Dato de contacto secundario del canal (por ejemplo, el teléfono en WhatsApp cuando viene). */
    handle: z.string().max(64).optional(),
    /** Adjunto recibido (audio, imagen, documento...). Se guarda la referencia; el archivo no se descarga en F1. */
    attachment: z.object({ type: z.string().max(32), id: z.string().max(200).optional() }).optional(),
    /**
     * Origen del evento. "message" (por defecto) es un mensaje directo; "comment" es un comentario
     * público en una publicación; "story_reply" y "story_mention" son respuestas y menciones en historias.
     */
    source: z.enum(EVENT_SOURCES).optional(),
    /** Comentario que originó el evento: permite la respuesta privada (una sola, dentro de 7 días). */
    comment: z.object({ id: z.string().min(1).max(200), mediaId: z.string().max(200).optional() }).optional(),
    /**
     * Id con el que el canal identifica al contacto en los mensajes directos cuando difiere del que
     * trajo el comentario (Facebook). Lo agrega el ruteo de alias; ningún adaptador lo produce.
     */
    deliverTo: z.string().max(200).optional(),
  })
  .refine((e) => e.text !== undefined || e.payload !== undefined || e.attachment !== undefined, {
    message: "El evento debe traer texto, payload o adjunto",
  })
  .refine((e) => (e.source === "comment") === (e.comment !== undefined), {
    message: "Un comentario debe traer su id, y solo un comentario puede traerlo",
  });
export type InboundEvent = z.infer<typeof InboundEventSchema>;

/** Mensaje saliente ya resuelto por el motor, listo para que el adaptador lo envíe. */
export interface OutboundMessage {
  /** Id del mensaje en la tabla `messages`. */
  id: string;
  text: string;
  quickReplies?: QuickReply[];
  /** Plantilla aprobada: única forma de escribir por WhatsApp fuera de la ventana de 24 h. */
  template?: TemplateRef;
  /**
   * Respuesta privada a un comentario (Instagram y Messenger): se envía al comentario, no al contacto.
   * La plataforma admite un único mensaje por comentario, dentro de los 7 días.
   */
  privateReplyTo?: string;
  /** Etiqueta HUMAN_AGENT: respuesta humana entre las 24 h y los 7 días (Instagram y Messenger). */
  humanAgent?: boolean;
}

export interface TemplateRef {
  name: string;
  /** Código de idioma de la plantilla, por ejemplo es_AR. */
  language: string;
  /** Valores de las variables del cuerpo, en orden. */
  bodyParams?: string[];
}

/**
 * Ventana de atención por canal, en horas. `null` significa que el canal no impone ventana.
 * Instagram y Messenger: 24 h desde el último mensaje del contacto.
 * WhatsApp: 24 h para mensajes libres; fuera de ella solo plantillas aprobadas.
 */
export const WINDOW_HOURS: Record<Channel, number | null> = {
  telegram: null,
  web: null,
  whatsapp: 24,
  instagram: 24,
  messenger: 24,
};

export function isWindowOpen(channel: Channel, lastInboundAt: string | undefined, now: Date): boolean {
  const hours = WINDOW_HOURS[channel];
  if (hours === null) return true;
  if (!lastInboundAt) return false;
  return now.getTime() - Date.parse(lastInboundAt) < hours * 3_600_000;
}

/**
 * Plazo extendido para respuestas humanas con la etiqueta HUMAN_AGENT, en horas.
 * Solo Instagram y Messenger, y solo si la app tiene aprobada la función Human Agent.
 */
export const HUMAN_AGENT_HOURS: Partial<Record<Channel, number>> = { instagram: 168, messenger: 168 };

/** Clave estable del contacto en un canal; nombra al Durable Object que serializa su conversación. */
export function contactKey(channel: Channel, externalUserId: string): string {
  return `${channel}:${externalUserId}`;
}

/** Comparación de cadenas en tiempo constante, para secretos y tokens. */
export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Minúsculas, sin tildes y con espacios simples: base de todo matching de texto. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
