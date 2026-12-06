import { describe, expect, it } from "vitest";
import { FlowRegistry, Simulator, type FlowInput } from "../src/index.ts";
import { repoFlows } from "./helpers.ts";

const commentFlow = (over: Partial<FlowInput> = {}): FlowInput => ({
  id: "c",
  version: 1,
  triggers: [{ kind: "comment", keywords: ["info"], reply_public: ["Te escribí por privado."] }],
  start: "a",
  nodes: {
    a: { type: "send", text: "Hola", next: "b" },
    b: {
      type: "ask",
      text: "¿Seguimos?",
      validate: "options",
      options: [
        { title: "Sí", value: "si", next: "fin" },
        { title: "No", value: "no" },
      ],
    },
    fin: { type: "send", text: "Perfecto" },
  },
  ...over,
});

describe("comentario a mensaje privado", () => {
  it("une todo lo enviado en una única respuesta privada y responde en público", () => {
    const sim = new Simulator(new FlowRegistry([commentFlow()]), { channel: "instagram" });
    expect(sim.comment("Quiero INFO!", { commentId: "17890" })).toEqual(["Hola\n\n¿Seguimos?"]);
    const send = sim.lastSend()!;
    expect(send.privateReplyTo).toBe("17890");
    expect(send.quickReplies?.map((q) => q.payload)).toEqual(["si", "no"]);
    expect(sim.effects).toContainEqual({ type: "comment_reply", commentId: "17890", text: "Te escribí por privado." });
    // El comentario no abre la ventana: queda esperando que el contacto conteste el mensaje privado.
    expect(sim.state.lastInboundAt).toBeUndefined();
    expect(sim.state.run?.node).toBe("b");
    expect(sim.say("1")).toEqual(["Perfecto"]);
  });

  it("ignora comentarios sin palabra clave, de otra publicación o de otro canal", () => {
    const reg = new FlowRegistry([
      commentFlow({ triggers: [{ kind: "comment", keywords: ["info"], media_ids: ["m1"], channels: ["instagram"] }] }),
    ]);
    const ig = new Simulator(reg, { channel: "instagram" });
    expect(ig.comment("hola")).toEqual([]);
    expect(ig.comment("info", { mediaId: "m2" })).toEqual([]);
    expect(ig.comment("info", { mediaId: "m1" })).toHaveLength(1);
    const fb = new Simulator(reg, { channel: "messenger" });
    expect(fb.comment("info", { mediaId: "m1" })).toEqual([]);
  });

  it("no repite la respuesta privada al mismo contacto dentro del enfriamiento", () => {
    const sim = new Simulator(new FlowRegistry([commentFlow()]), { channel: "instagram" });
    expect(sim.comment("info")).toHaveLength(1);
    sim.advance("2h");
    expect(sim.comment("info otra vez")).toEqual([]);
    sim.advance("23h");
    expect(sim.comment("info")).toHaveLength(1);
  });

  it("no responde comentarios de quien pidió la baja ni con derivación activa", () => {
    const sim = new Simulator(new FlowRegistry([commentFlow()]), { channel: "messenger" });
    sim.say("baja");
    expect(sim.comment("info")).toEqual([]);
  });

  it("las palabras de baja y urgencias no se aplican a comentarios públicos", () => {
    const sim = new Simulator(new FlowRegistry([commentFlow()]), { channel: "instagram" });
    expect(sim.comment("stop")).toEqual([]);
    expect(sim.state.optedOut).toBe(false);
    expect(sim.state.handoff).toBeUndefined();
  });

  it("los timeouts de un flujo de comentario no escriben si el contacto nunca contestó", () => {
    const reg = new FlowRegistry([
      commentFlow({
        nodes: {
          a: { type: "ask", text: "¿Seguimos?", timeout: { after: "2h", next: "rec" } },
          rec: { type: "send", text: "¿Seguís ahí?" },
        },
      }),
    ]);
    const sim = new Simulator(reg, { channel: "instagram" });
    sim.comment("info");
    expect(sim.advance("3h")).toEqual([]);
    expect(sim.state.run).toBeUndefined();
  });

  it("flujo real: el comentario lleva al menú de consultas en un solo mensaje", () => {
    const sim = new Simulator(repoFlows(), { channel: "instagram" });
    const [msg] = sim.comment("Consulta por favor");
    expect(msg).toContain("asistente automático");
    expect(msg).toContain("¿Sobre qué tema es tu consulta?");
    expect(sim.lastSend()?.quickReplies).toHaveLength(5);
    expect(sim.effects.some((e) => e.type === "comment_reply")).toBe(true);
    sim.say("1");
    expect(sim.state.fields.area).toBe("laboral");
  });
});

describe("historias", () => {
  it("una mención inicia su flujo, pero no interrumpe una pregunta pendiente", () => {
    const sim = new Simulator(repoFlows(), { channel: "instagram" });
    expect(sim.storyMention()[0]).toContain("Gracias por mencionarnos");
    sim.say("menu");
    expect(sim.state.run?.node).toBe("menu");
    expect(sim.storyMention()).toEqual([]);
    expect(sim.state.run?.node).toBe("menu");
  });

  it("una respuesta a historia usa su disparador antes que el flujo por defecto", () => {
    const reg = new FlowRegistry([
      { id: "def", version: 1, triggers: [{ kind: "default" }], start: "a", nodes: { a: { type: "send", text: "default" } } },
      { id: "hist", version: 1, triggers: [{ kind: "story_reply", keywords: ["precio"] }], start: "a", nodes: { a: { type: "send", text: "historia" } } },
    ]);
    const sim = new Simulator(reg, { channel: "instagram" });
    expect(sim.storyReply("¿Qué precio tiene?")).toEqual(["historia"]);
    expect(sim.storyReply("linda foto")).toEqual(["default"]);
    expect(sim.state.lastInboundAt).toBeDefined();
  });
});
