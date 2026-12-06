import { describe, expect, it } from "vitest";
import {
  IG_TEXT_MAX_BYTES,
  buildCommentReply,
  buildMetaSend,
  classifyMetaResponse,
  parseMetaWebhook,
  splitMeasured,
  type MetaWebhook,
} from "../src/index.ts";

const ids = { pageId: "PAGE", igAccountId: "IGACC" };
const now = new Date("2026-12-06T12:00:00.000Z");
const cfg = { token: "tok", pageId: "PAGE", apiVersion: "v27.0" };
const body = (spec: { init: { body: string } }) => JSON.parse(spec.init.body);

const ig = (messaging: unknown[] = [], changes: unknown[] = []): MetaWebhook =>
  ({ object: "instagram", entry: [{ id: "IGACC", time: 1, messaging, changes }] }) as MetaWebhook;
const fb = (messaging: unknown[] = [], changes: unknown[] = []): MetaWebhook =>
  ({ object: "page", entry: [{ id: "PAGE", time: 1, messaging, changes }] }) as MetaWebhook;

describe("webhook de Instagram y Messenger", () => {
  it("texto, respuesta rápida y postback", () => {
    const events = parseMetaWebhook(
      ig([
        { sender: { id: "u1" }, recipient: { id: "IGACC" }, message: { mid: "m1", text: "hola" } },
        { sender: { id: "u1" }, recipient: { id: "IGACC" }, message: { mid: "m2", text: "Sí", quick_reply: { payload: "si" } } },
        { sender: { id: "u1" }, recipient: { id: "IGACC" }, timestamp: 5, postback: { payload: "menu", title: "Menú" } },
      ]),
      ids,
      now,
    );
    expect(events.map((e) => [e.eventId, e.channel, e.externalUserId, e.text ?? e.payload])).toEqual([
      ["ig:m1", "instagram", "u1", "hola"],
      ["ig:m2", "instagram", "u1", "si"],
      ["ig:pb:u1:5", "instagram", "u1", "menu"],
    ]);
  });

  it("descarta ecos, mensajes borrados, envíos de la propia cuenta y cuentas ajenas", () => {
    const events = parseMetaWebhook(
      {
        object: "instagram",
        entry: [
          {
            id: "IGACC",
            messaging: [
              { sender: { id: "IGACC" }, message: { mid: "a", text: "eco" } },
              { sender: { id: "u1" }, message: { mid: "b", text: "x", is_echo: true } },
              { sender: { id: "u1" }, message: { mid: "c", is_deleted: true } },
            ],
          },
          { id: "OTRA", messaging: [{ sender: { id: "u2" }, message: { mid: "d", text: "hola" } }] },
        ],
      },
      ids,
      now,
    );
    expect(events).toEqual([]);
  });

  it("respuestas y menciones en historias, y adjuntos", () => {
    const events = parseMetaWebhook(
      ig([
        { sender: { id: "u1" }, message: { mid: "s1", text: "¡Qué bueno!", reply_to: { story: { id: "st", url: "https://x" } } } },
        { sender: { id: "u1" }, message: { mid: "s2", attachments: [{ type: "story_mention", payload: { url: "https://x" } }] } },
        { sender: { id: "u1" }, message: { mid: "s3", attachments: [{ type: "audio", payload: { url: "https://x" } }] } },
      ]),
      ids,
      now,
    );
    expect(events[0]).toMatchObject({ source: "story_reply", text: "¡Qué bueno!" });
    expect(events[1]).toMatchObject({ source: "story_mention", attachment: { type: "story_mention" } });
    expect(events[2]).toMatchObject({ attachment: { type: "audio" } });
    expect(events[2]!.source).toBeUndefined();
  });

  it("comentario de Instagram: ignora los de la propia cuenta (evita bucles con la respuesta pública)", () => {
    const events = parseMetaWebhook(
      ig(
        [],
        [
          { field: "comments", value: { id: "c1", text: "INFO", from: { id: "u1", username: "ana" }, media: { id: "med" } } },
          { field: "comments", value: { id: "c2", text: "Te escribí", from: { id: "IGACC", username: "estudio" }, media: { id: "med" } } },
        ],
      ),
      ids,
      now,
    );
    expect(events).toEqual([
      {
        eventId: "igc:c1",
        channel: "instagram",
        externalUserId: "u1",
        displayName: "ana",
        receivedAt: now.toISOString(),
        text: "INFO",
        source: "comment",
        comment: { id: "c1", mediaId: "med" },
      },
    ]);
  });

  it("comentario de Facebook: solo altas de comentarios ajenos; sin autor, se identifica por el comentario", () => {
    const events = parseMetaWebhook(
      fb(
        [],
        [
          { field: "feed", value: { item: "comment", verb: "add", comment_id: "p_1", post_id: "p", message: "info", from: { id: "f1", name: "Ana" } } },
          { field: "feed", value: { item: "comment", verb: "edited", comment_id: "p_2", post_id: "p", message: "info", from: { id: "f1" } } },
          { field: "feed", value: { item: "comment", verb: "add", comment_id: "p_3", post_id: "p", message: "gracias", from: { id: "PAGE" } } },
          { field: "feed", value: { item: "reaction", verb: "add", post_id: "p", from: { id: "f2" } } },
          { field: "feed", value: { item: "comment", verb: "add", comment_id: "p_4", post_id: "p", message: "info" } },
        ],
      ),
      ids,
      now,
    );
    expect(events.map((e) => [e.eventId, e.channel, e.externalUserId, e.comment?.mediaId])).toEqual([
      ["fbc:p_1", "messenger", "f1", "p"],
      ["fbc:p_4", "messenger", "c:p_4", "p"],
    ]);
  });

  it("sin cuenta de Instagram configurada no procesa Instagram", () => {
    expect(parseMetaWebhook(ig([{ sender: { id: "u1" }, message: { mid: "m", text: "hola" } }]), { pageId: "PAGE" }, now)).toEqual([]);
  });
});

describe("envío a Instagram y Messenger", () => {
  it("mensaje normal con respuestas rápidas truncadas a 20 caracteres", () => {
    const [spec] = buildMetaSend(cfg, "messenger", "psid", {
      id: "1",
      text: "¿Tema?",
      quickReplies: [{ title: "Un título bastante largo", payload: "a" }],
    });
    expect(spec!.url).toBe("https://graph.facebook.com/v27.0/PAGE/messages");
    expect(spec!.init.headers.authorization).toBe("Bearer tok");
    expect(body(spec!)).toEqual({
      recipient: { id: "psid" },
      messaging_type: "RESPONSE",
      message: { text: "¿Tema?", quick_replies: [{ content_type: "text", title: "Un título bastante …", payload: "a" }] },
    });
  });

  it("Instagram parte el texto a 1000 bytes sin romper caracteres", () => {
    const text = "ñ".repeat(900); // 1800 bytes
    const specs = buildMetaSend(cfg, "instagram", "igsid", { id: "1", text });
    expect(specs.length).toBe(2);
    for (const s of specs) expect(new TextEncoder().encode(body(s).message.text).length).toBeLessThanOrEqual(IG_TEXT_MAX_BYTES);
    expect(specs.map((s) => body(s).message.text).join("")).toBe(text);
  });

  it("respuesta privada: un solo mensaje al comentario; en Instagram, opciones numeradas", () => {
    const msg = { id: "1", text: "Hola", quickReplies: [{ title: "Sí", payload: "si" }, { title: "No", payload: "no" }], privateReplyTo: "c1" };
    const [igSpec, ...rest] = buildMetaSend(cfg, "instagram", "u1", { ...msg, text: "x".repeat(5000) });
    expect(rest).toEqual([]);
    const igBody = body(igSpec!);
    expect(igBody.recipient).toEqual({ comment_id: "c1" });
    expect(igBody.message.quick_replies).toBeUndefined();
    expect(new TextEncoder().encode(igBody.message.text).length).toBeLessThanOrEqual(IG_TEXT_MAX_BYTES);

    const shortIg = body(buildMetaSend(cfg, "instagram", "u1", msg)[0]!);
    expect(shortIg.message.text).toBe("Hola\n\n1. Sí\n2. No\n\nRespondé con el número o el texto de la opción.");

    const fbBody = body(buildMetaSend(cfg, "messenger", "f1", msg)[0]!);
    expect(fbBody.recipient).toEqual({ comment_id: "c1" });
    expect(fbBody.message.quick_replies).toHaveLength(2);
  });

  it("respuesta humana con la etiqueta HUMAN_AGENT", () => {
    const b = body(buildMetaSend(cfg, "messenger", "psid", { id: "1", text: "Hola", humanAgent: true })[0]!);
    expect(b.messaging_type).toBe("MESSAGE_TAG");
    expect(b.tag).toBe("HUMAN_AGENT");
  });

  it("respuesta pública a comentarios", () => {
    expect(buildCommentReply(cfg, "instagram", "c1", "Te escribí").url).toBe("https://graph.facebook.com/v27.0/c1/replies");
    const spec = buildCommentReply(cfg, "messenger", "p_1", "Te escribí");
    expect(spec.url).toBe("https://graph.facebook.com/v27.0/p_1/comments");
    expect(body(spec)).toEqual({ message: "Te escribí" });
  });

  it("clasifica respuestas de la Graph API", () => {
    expect(classifyMetaResponse(200, { recipient_id: "r", message_id: "m" })).toEqual({ kind: "ok", messageId: "m", recipientId: "r" });
    expect(classifyMetaResponse(200, { id: "c" })).toEqual({ kind: "ok", messageId: "c", recipientId: undefined });
    expect(classifyMetaResponse(400, { error: { code: 613, message: "Calls exceeded" } }).kind).toBe("retry");
    expect(classifyMetaResponse(500, {}).kind).toBe("retry");
    const fail = classifyMetaResponse(400, { error: { code: 10, error_subcode: 2018278, message: "outside window" } });
    expect(fail).toEqual({ kind: "fail", error: "400 10/2018278 outside window" });
  });

  it("splitMeasured respeta saltos de línea", () => {
    expect(splitMeasured("aaaa\nbbbb", 6, (s) => s.length)).toEqual(["aaaa", "bbbb"]);
  });
});
