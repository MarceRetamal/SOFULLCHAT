import { describe, expect, it } from "vitest";
import {
  buildTelegramSend,
  classifyTelegramResponse,
  parseTelegramUpdate,
  parseWebMessage,
  splitText,
  verifyTelegramSecret,
} from "../src/index.ts";

const now = new Date("2026-12-06T10:00:00Z");

describe("telegram", () => {
  it("traduce un mensaje privado a evento canónico", () => {
    const r = parseTelegramUpdate(
      {
        update_id: 10,
        message: { message_id: 1, date: 0, chat: { id: 555, type: "private" }, from: { id: 555, first_name: "Ana", last_name: "Paz" }, text: "hola" },
      },
      now,
    );
    expect(r?.event).toEqual({
      eventId: "tg:10",
      channel: "telegram",
      externalUserId: "555",
      displayName: "Ana Paz",
      receivedAt: now.toISOString(),
      text: "hola",
    });
  });

  it("ignora grupos y mensajes sin texto", () => {
    expect(parseTelegramUpdate({ update_id: 1, message: { message_id: 1, date: 0, chat: { id: -1, type: "group" }, text: "x" } }, now)).toBeNull();
    expect(parseTelegramUpdate({ update_id: 2, message: { message_id: 1, date: 0, chat: { id: 1, type: "private" } } }, now)).toBeNull();
  });

  it("traduce botones (callback_query) a payload", () => {
    const r = parseTelegramUpdate(
      { update_id: 11, callback_query: { id: "q1", from: { id: 7, first_name: "Leo" }, message: { chat: { id: 7, type: "private" } }, data: "laboral" } },
      now,
    );
    expect(r?.callbackQueryId).toBe("q1");
    expect(r?.event.payload).toBe("laboral");
    expect(r?.event.externalUserId).toBe("7");
  });

  it("verifica el secreto del webhook", () => {
    expect(verifyTelegramSecret("abc", "abc")).toBe(true);
    expect(verifyTelegramSecret("abd", "abc")).toBe(false);
    expect(verifyTelegramSecret(null, "abc")).toBe(false);
    expect(verifyTelegramSecret("", "")).toBe(false);
  });

  it("arma sendMessage con teclado en línea solo en el último trozo", () => {
    const long = "a".repeat(5000);
    const reqs = buildTelegramSend("T", "9", { id: "m", text: long, quickReplies: [{ title: "Sí", payload: "si" }] });
    expect(reqs).toHaveLength(2);
    expect(reqs[0]!.url).toBe("https://api.telegram.org/botT/sendMessage");
    expect(JSON.parse(reqs[0]!.init.body).reply_markup).toBeUndefined();
    expect(JSON.parse(reqs[1]!.init.body).reply_markup).toEqual({ inline_keyboard: [[{ text: "Sí", callback_data: "si" }]] });
  });

  it("parte textos en saltos de línea", () => {
    const parts = splitText("uno\ndos\ntres", 8);
    expect(parts).toEqual(["uno\ndos", "tres"]);
  });

  it("clasifica respuestas de la Bot API", () => {
    expect(classifyTelegramResponse(200, { ok: true, result: { message_id: 3 } })).toEqual({ kind: "ok", messageId: "3" });
    expect(classifyTelegramResponse(429, { ok: false, parameters: { retry_after: 7 } })).toMatchObject({ kind: "retry", afterSeconds: 7 });
    expect(classifyTelegramResponse(403, { ok: false, description: "Forbidden: bot was blocked by the user" }).kind).toBe("fail");
  });
});

describe("web", () => {
  const sessionId = "6f1c2a52-3a1e-4f43-9a0b-1c2d3e4f5a6b";
  const clientMessageId = "0b7d4a1e-2c3f-4d5e-8f9a-0b1c2d3e4f5a";

  it("valida y traduce el mensaje del widget", () => {
    const e = parseWebMessage({ sessionId, clientMessageId, text: " hola " }, now);
    expect(e).toMatchObject({ eventId: `web:${sessionId}:${clientMessageId}`, channel: "web", externalUserId: sessionId, text: "hola" });
  });

  it("rechaza cuerpos inválidos", () => {
    expect(parseWebMessage({ sessionId: "x", clientMessageId, text: "hola" }, now)).toBeNull();
    expect(parseWebMessage({ sessionId, clientMessageId }, now)).toBeNull();
    expect(parseWebMessage({ sessionId, clientMessageId, text: "hola", extra: 1 }, now)).toBeNull();
  });
});
