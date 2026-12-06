import type { Channel, InboundEvent, OutboundMessage } from "@sofullchat/core";
import type { ContactSession } from "./contact-session.ts";

export interface Env {
  DB: D1Database;
  CONTACT_SESSION: DurableObjectNamespace<ContactSession>;
  INBOUND: Queue<InboundJob>;
  OUTBOUND: Queue<OutboundJob>;
  WEB_LIMITER?: RateLimit;

  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ADMIN_TOKEN: string;
  OWNER_TELEGRAM_CHAT_ID?: string;
  ALLOWED_ORIGINS?: string;
  NOTIFY_INCLUDE_TEXT?: string;

  /** Clave AES-256 en base64 para cifrar mensajes y datos del contacto. */
  MESSAGES_KEY?: string;

  WHATSAPP_TOKEN?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_API_VERSION?: string;

  /** Instagram y Messenger (Facebook Login): secreto de la app, token de verificación y token de página. */
  META_APP_SECRET?: string;
  META_VERIFY_TOKEN?: string;
  META_PAGE_TOKEN?: string;
  /** Página de Facebook. Vacío desactiva Messenger e Instagram. */
  META_PAGE_ID?: string;
  /** Cuenta profesional de Instagram vinculada a la página. Vacío desactiva Instagram. */
  INSTAGRAM_ACCOUNT_ID?: string;
  META_API_VERSION?: string;
  /** "true" si la app tiene aprobada la función Human Agent (respuestas humanas hasta 7 días). */
  META_HUMAN_AGENT?: string;
}

export interface InboundJob {
  type: "inbound";
  event: InboundEvent;
}

export type OutboundJob =
  | {
      /** Mensajes de un mismo paso del motor: se envían en orden dentro de un solo trabajo. */
      type: "deliver";
      channel: Channel;
      externalUserId: string;
      /** Id con el que se creó el contacto, si difiere del destinatario (alias de Facebook). */
      canonicalId?: string;
      messages: OutboundMessage[];
    }
  | { type: "notify"; text: string }
  /** Respuesta pública a un comentario de Instagram o Facebook. */
  | { type: "comment_reply"; channel: "instagram" | "messenger"; commentId: string; text: string; contactId: string };
