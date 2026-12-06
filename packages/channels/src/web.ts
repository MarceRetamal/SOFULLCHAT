import { z } from "zod";
import type { InboundEvent } from "@sofullchat/core";

/** Cuerpo que envía el widget de chat web. */
export const WebMessageSchema = z
  .object({
    /** UUID generado por el navegador; funciona como identificador y credencial de la sesión. */
    sessionId: z.uuid(),
    /** UUID por mensaje: permite reintentar desde el navegador sin duplicar. */
    clientMessageId: z.uuid(),
    displayName: z.string().trim().max(80).optional(),
    text: z.string().trim().min(1).max(2000).optional(),
    payload: z.string().min(1).max(64).optional(),
  })
  .strict()
  .refine((b) => b.text !== undefined || b.payload !== undefined, { message: "Falta text o payload" });
export type WebMessage = z.infer<typeof WebMessageSchema>;

export function parseWebMessage(body: unknown, receivedAt: Date): InboundEvent | null {
  const r = WebMessageSchema.safeParse(body);
  if (!r.success) return null;
  const b = r.data;
  return {
    eventId: `web:${b.sessionId}:${b.clientMessageId}`,
    channel: "web",
    externalUserId: b.sessionId,
    displayName: b.displayName || undefined,
    receivedAt: receivedAt.toISOString(),
    text: b.text,
    payload: b.payload,
  };
}
