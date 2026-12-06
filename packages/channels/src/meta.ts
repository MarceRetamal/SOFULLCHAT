import { timingSafeEqual } from "@sofullchat/core";

/**
 * Verifica la firma X-Hub-Signature-256 que Meta agrega a cada webhook
 * (HMAC-SHA256 del cuerpo crudo con el secreto de la app). Sirve para WhatsApp, Instagram y Messenger.
 */
export async function verifyMetaSignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(rawBody)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(header.slice(7).toLowerCase(), hex);
}

/** Respuesta al GET de verificación del webhook (hub.mode, hub.verify_token, hub.challenge). */
export function metaVerifyChallenge(url: URL, verifyToken: string): string | null {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge");
  if (mode !== "subscribe" || !challenge || !verifyToken || !timingSafeEqual(token, verifyToken)) return null;
  return challenge;
}
