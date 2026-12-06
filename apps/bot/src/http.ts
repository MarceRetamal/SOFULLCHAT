import { timingSafeEqual } from "@sofullchat/core";
import type { Env } from "./env.ts";

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function corsHeaders(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const self = new URL(req.url).origin;
  if (origin !== self && !allowed.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

/** El panel exige el token de administrador. Además se recomienda poner /admin detrás de Cloudflare Access. */
export function isAdmin(req: Request, env: Env): boolean {
  const h = req.headers.get("authorization") ?? "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  return Boolean(env.ADMIN_TOKEN) && env.ADMIN_TOKEN.length >= 24 && timingSafeEqual(token, env.ADMIN_TOKEN);
}

export async function readJson(req: Request, maxBytes = 16_384): Promise<unknown> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxBytes) throw new Error("Cuerpo demasiado grande");
  const text = await req.text();
  if (text.length > maxBytes) throw new Error("Cuerpo demasiado grande");
  return JSON.parse(text);
}
