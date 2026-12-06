import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildWhatsAppSend,
  classifyWhatsAppResponse,
  isOutsideWindowError,
  metaVerifyChallenge,
  parseWhatsAppWebhook,
  verifyMetaSignature,
  type WaWebhook,
} from "../src/index.ts";

const now = new Date("2026-12-06T10:00:00Z");
const cfg = { token: "TOK", phoneNumberId: "106540352242922", apiVersion: "v27.0" };

const hook = (value: object): WaWebhook => ({
  object: "whatsapp_business_account",
  entry: [{ id: "1", changes: [{ field: "messages", value: { metadata: { phone_number_id: cfg.phoneNumberId }, ...value } }] }],
});

describe("firma de Meta", () => {
  it("acepta la firma correcta y rechaza la alterada", async () => {
    const body = '{"a":1}';
    const sig = "sha256=" + createHmac("sha256", "secreto").update(body).digest("hex");
    expect(await verifyMetaSignature(body, sig, "secreto")).toBe(true);
    expect(await verifyMetaSignature(body + " ", sig, "secreto")).toBe(false);
    expect(await verifyMetaSignature(body, sig, "otro")).toBe(false);
    expect(await verifyMetaSignature(body, null, "secreto")).toBe(false);
    expect(await verifyMetaSignature(body, "md5=abc", "secreto")).toBe(false);
  });

  it("responde el challenge solo con el token correcto", () => {
    const ok = new URL("https://x/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=tk&hub.challenge=123");
    expect(metaVerifyChallenge(ok, "tk")).toBe("123");
    expect(metaVerifyChallenge(ok, "otro")).toBeNull();
    expect(metaVerifyChallenge(ok, "")).toBeNull();
  });
});

describe("webhook de WhatsApp", () => {
  it("texto con BSUID y teléfono", () => {
    const r = parseWhatsAppWebhook(
      hook({
        contacts: [{ profile: { name: "Pablo Morales" }, wa_id: "5492214567890", user_id: "AR.13491208655302741918" }],
        messages: [{ id: "wamid.1", from: "5492214567890", from_user_id: "AR.13491208655302741918", type: "text", text: { body: "hola" } }],
      }),
      cfg.phoneNumberId,
      now,
    );
    expect(r.events).toEqual([
      {
        eventId: "wa:wamid.1",
        channel: "whatsapp",
        externalUserId: "AR.13491208655302741918",
        displayName: "Pablo Morales",
        handle: "+5492214567890",
        receivedAt: now.toISOString(),
        text: "hola",
      },
    ]);
  });

  it("usuario con nombre de usuario: sin teléfono, identificado por BSUID", () => {
    const r = parseWhatsAppWebhook(
      hook({
        contacts: [{ profile: { name: "", username: "pablo.m" }, user_id: "AR.999" }],
        messages: [{ id: "wamid.2", from_user_id: "AR.999", type: "text", text: { body: "consulta" } }],
      }),
      cfg.phoneNumberId,
      now,
    );
    expect(r.events[0]).toMatchObject({ externalUserId: "AR.999", displayName: "pablo.m", handle: undefined });
  });

  it("botones, listas, botones de plantilla y adjuntos", () => {
    const r = parseWhatsAppWebhook(
      hook({
        messages: [
          { id: "a", from_user_id: "AR.1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "laboral", title: "Laboral" } } },
          { id: "b", from_user_id: "AR.1", type: "interactive", interactive: { type: "list_reply", list_reply: { id: "humano", title: "Hablar" } } },
          { id: "c", from_user_id: "AR.1", type: "button", button: { payload: "si", text: "Sí" } },
          { id: "d", from_user_id: "AR.1", type: "audio", audio: { id: "media-1" } },
          { id: "e", from_user_id: "AR.1", type: "reaction" },
        ],
      }),
      cfg.phoneNumberId,
      now,
    );
    expect(r.events.map((e) => e.payload ?? e.attachment?.type)).toEqual(["laboral", "humano", "si", "audio"]);
    expect(r.events[3]!.attachment).toEqual({ type: "audio", id: "media-1" });
  });

  it("estados de entrega y errores", () => {
    const r = parseWhatsAppWebhook(
      hook({
        statuses: [
          { id: "wamid.x", status: "delivered", recipient_user_id: "AR.1" },
          { id: "wamid.y", status: "failed", errors: [{ code: 131047, title: "Re-engagement message" }] },
        ],
      }),
      cfg.phoneNumberId,
      now,
    );
    expect(r.statuses).toEqual([
      { externalMessageId: "wamid.x", status: "delivered", error: undefined },
      { externalMessageId: "wamid.y", status: "failed", error: "131047 Re-engagement message" },
    ]);
  });

  it("ignora otros números de negocio y otros objetos", () => {
    const other = hook({ messages: [{ id: "z", from: "1", type: "text", text: { body: "x" } }] });
    expect(parseWhatsAppWebhook(other, "otro-numero", now).events).toEqual([]);
    expect(parseWhatsAppWebhook({ object: "page" }, cfg.phoneNumberId, now).events).toEqual([]);
  });
});

describe("envío por WhatsApp", () => {
  const bodyOf = (s: { init: { body: string } }) => JSON.parse(s.init.body);

  it("texto simple al BSUID usa recipient; a un teléfono usa to", () => {
    const [a] = buildWhatsAppSend(cfg, "AR.123", { id: "m", text: "hola" });
    expect(a!.url).toBe("https://graph.facebook.com/v27.0/106540352242922/messages");
    expect(a!.init.headers.authorization).toBe("Bearer TOK");
    expect(bodyOf(a!)).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", recipient: "AR.123", type: "text", text: { body: "hola", preview_url: false } });
    expect(bodyOf(buildWhatsAppSend(cfg, "5492214567890", { id: "m", text: "hola" })[0]!).to).toBe("5492214567890");
  });

  it("hasta 3 opciones cortas: botones", () => {
    const [s] = buildWhatsAppSend(cfg, "AR.1", { id: "m", text: "¿Recibiste telegrama?", quickReplies: [{ title: "Sí", payload: "si" }, { title: "No", payload: "no" }] });
    expect(bodyOf(s!).interactive).toEqual({
      type: "button",
      body: { text: "¿Recibiste telegrama?" },
      action: { buttons: [{ type: "reply", reply: { id: "si", title: "Sí" } }, { type: "reply", reply: { id: "no", title: "No" } }] },
    });
  });

  it("más de 3 opciones o títulos largos: lista", () => {
    const qrs = ["Laboral", "Familia", "Civil o daños", "Otro tema", "Hablar con el estudio"].map((t, i) => ({ title: t, payload: `p${i}` }));
    const [s] = buildWhatsAppSend(cfg, "AR.1", { id: "m", text: "¿Tema?", quickReplies: qrs });
    const i = bodyOf(s!).interactive;
    expect(i.type).toBe("list");
    expect(i.action.button).toBe("Ver opciones");
    expect(i.action.sections[0].rows).toHaveLength(5);
    expect(i.action.sections[0].rows[4]).toEqual({ id: "p4", title: "Hablar con el estudio" });

    const long = buildWhatsAppSend(cfg, "AR.1", { id: "m", text: "x", quickReplies: [{ title: "Un título de más de veinticuatro letras", payload: "a" }] });
    const row = bodyOf(long[0]!).interactive.action.sections[0].rows[0];
    expect(row.title.length).toBe(24);
    expect(row.title.endsWith("…")).toBe(true);
  });

  it("texto largo con botones: el cuerpo del interactivo no supera 1024", () => {
    const text = ("palabra ".repeat(200)).trim(); // ~1600 caracteres
    const specs = buildWhatsAppSend(cfg, "AR.1", { id: "m", text, quickReplies: [{ title: "Ok", payload: "ok" }] });
    expect(specs.length).toBe(2);
    expect(bodyOf(specs[0]!).type).toBe("text");
    const last = bodyOf(specs[1]!);
    expect(last.type).toBe("interactive");
    expect(last.interactive.body.text.length).toBeLessThanOrEqual(1024);
  });

  it("plantillas con variables", () => {
    const [s] = buildWhatsAppSend(cfg, "AR.1", { id: "m", text: "", template: { name: "seguimiento", language: "es_AR", bodyParams: ["Ana"] } });
    expect(bodyOf(s!)).toMatchObject({
      type: "template",
      template: { name: "seguimiento", language: { code: "es_AR" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ana" }] }] },
    });
  });

  it("clasifica respuestas y errores de la API", () => {
    expect(classifyWhatsAppResponse(200, { messages: [{ id: "wamid.9" }] })).toEqual({ kind: "ok", messageId: "wamid.9" });
    expect(classifyWhatsAppResponse(400, { error: { code: 130429, message: "(#130429) Rate limit hit" } }).kind).toBe("retry");
    expect(classifyWhatsAppResponse(400, { error: { code: 131056 } })).toMatchObject({ kind: "retry", afterSeconds: 60 });
    const outside = classifyWhatsAppResponse(400, { error: { code: 131047, error_data: { details: "Message failed to send because more than 24 hours have passed" } } });
    expect(outside.kind).toBe("fail");
    expect(outside.kind === "fail" && isOutsideWindowError(outside.error)).toBe(true);
    expect(classifyWhatsAppResponse(401, { error: { code: 190 } }).kind).toBe("fail");
    expect(classifyWhatsAppResponse(503, null).kind).toBe("retry");
  });
});
