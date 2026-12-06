import { describe, expect, it } from "vitest";
import { FlowRegistry, Simulator, handleInbound, newContactState, resumeBot, type FlowInput } from "../src/index.ts";

const flow = (f: Partial<FlowInput> & Pick<FlowInput, "nodes" | "start">): FlowInput => ({
  id: "f",
  version: 1,
  triggers: [{ kind: "default" }],
  ...f,
});

describe("motor", () => {
  it("ejecuta nodos send encadenados y renderiza plantillas", () => {
    const reg = new FlowRegistry([
      flow({
        start: "a",
        nodes: {
          a: { type: "send", text: "Hola {{first_name}}", next: "b" },
          b: { type: "send", text: "Canal {{channel}}" },
        },
      }),
    ]);
    const sim = new Simulator(reg, { displayName: "Ana Pérez" });
    expect(sim.say("hola")).toEqual(["Hola Ana", "Canal telegram"]);
    expect(sim.state.run).toBeUndefined();
  });

  it("ask con opciones acepta botón, título o número", () => {
    const reg = new FlowRegistry([
      flow({
        start: "q",
        nodes: {
          q: {
            type: "ask",
            text: "¿Color?",
            validate: "options",
            options: [
              { title: "Rojo", value: "r", next: "rojo" },
              { title: "Azul", value: "a", next: "azul" },
            ],
            save_to: "color",
          },
          rojo: { type: "send", text: "rojo elegido" },
          azul: { type: "send", text: "azul elegido" },
        },
      }),
    ]);
    const a = new Simulator(reg);
    a.say("x");
    expect(a.lastSend()?.quickReplies).toEqual([
      { title: "Rojo", payload: "r" },
      { title: "Azul", payload: "a" },
    ]);
    expect(a.tap("a")).toEqual(["azul elegido"]);
    expect(a.state.fields.color).toBe("a");

    const b = new Simulator(reg);
    b.say("x");
    expect(b.say("ROJO")).toEqual(["rojo elegido"]);

    const c = new Simulator(reg);
    c.say("x");
    expect(c.say("2")).toEqual(["azul elegido"]);
  });

  it("reintenta respuestas inválidas y deriva al agotar reintentos", () => {
    const reg = new FlowRegistry([
      flow({
        start: "q",
        nodes: { q: { type: "ask", text: "¿Email?", validate: "email", max_retries: 1, retry_text: "Email inválido" } },
      }),
    ]);
    const sim = new Simulator(reg);
    sim.say("hola");
    expect(sim.say("no es email")).toEqual(["Email inválido"]);
    expect(sim.say("tampoco")).toEqual([]);
    expect(sim.state.handoff?.priority).toBe("normal");
    expect(sim.effects.some((e) => e.type === "handoff" && e.reason === "invalid_input")).toBe(true);
  });

  it("on_invalid desvía en lugar de derivar", () => {
    const reg = new FlowRegistry([
      flow({
        start: "q",
        nodes: {
          q: { type: "ask", text: "¿Número?", validate: "number", max_retries: 0, on_invalid: "ayuda" },
          ayuda: { type: "send", text: "Te paso con el menú" },
        },
      }),
    ]);
    const sim = new Simulator(reg);
    sim.say("hola");
    expect(sim.say("abc")).toEqual(["Te paso con el menú"]);
    expect(sim.state.handoff).toBeUndefined();
  });

  it("condiciones sobre campos, etiquetas y fechas", () => {
    const reg = new FlowRegistry([
      flow({
        start: "fecha",
        nodes: {
          fecha: { type: "ask", text: "¿Fecha?", validate: "date", save_to: "f", next: "tag" },
          tag: { type: "action", add_tags: ["vip"], next: "c" },
          c: {
            type: "condition",
            when: { all: [{ tag: "vip" }, { field: "f", op: "days_since_gt", value: 300 }] },
            then: "vieja",
            else: "nueva",
          },
          vieja: { type: "send", text: "vieja" },
          nueva: { type: "send", text: "nueva" },
        },
      }),
    ]);
    const start = new Date("2026-06-01T12:00:00Z");
    const a = new Simulator(reg, { start });
    a.say("hola");
    expect(a.say("01/01/2025")).toEqual(["vieja"]);
    expect(a.state.fields.f).toBe("2025-01-01");
    const b = new Simulator(reg, { start });
    b.say("hola");
    expect(b.say("15/05/2026")).toEqual(["nueva"]);
  });

  it("delay programa una alarma y continúa al vencer", () => {
    const reg = new FlowRegistry([
      flow({
        start: "a",
        nodes: {
          a: { type: "send", text: "uno", next: "d" },
          d: { type: "delay", for: "2h", next: "b" },
          b: { type: "send", text: "dos" },
        },
      }),
    ]);
    const sim = new Simulator(reg);
    expect(sim.say("hola")).toEqual(["uno"]);
    expect(sim.state.run?.status).toBe("waiting_delay");
    expect(sim.advance("1h")).toEqual([]);
    expect(sim.advance("1h")).toEqual(["dos"]);
    expect(sim.state.run).toBeUndefined();
  });

  it("no envía tras una demora si la ventana de 24 h del canal se cerró", () => {
    const reg = new FlowRegistry([
      flow({
        start: "d",
        nodes: { d: { type: "delay", for: "2d", next: "b" }, b: { type: "send", text: "tarde" } },
      }),
    ]);
    const ig = new Simulator(reg, { channel: "instagram" });
    ig.say("hola");
    expect(ig.advance("2d")).toEqual([]);
    expect(ig.effects.some((e) => e.type === "log" && e.message.includes("Ventana"))).toBe(true);

    const tg = new Simulator(reg, { channel: "telegram" });
    tg.say("hola");
    expect(tg.advance("2d")).toEqual(["tarde"]);
  });

  it("timeout de ask lleva al nodo indicado", () => {
    const reg = new FlowRegistry([
      flow({
        start: "q",
        nodes: {
          q: { type: "ask", text: "¿Seguís?", timeout: { after: "30m", next: "chau" }, next: "ok" },
          ok: { type: "send", text: "ok" },
          chau: { type: "send", text: "chau" },
        },
      }),
    ]);
    const sim = new Simulator(reg);
    sim.say("hola");
    expect(sim.advance("31m")).toEqual(["chau"]);

    const sim2 = new Simulator(reg);
    sim2.say("hola");
    expect(sim2.say("sí")).toEqual(["ok"]);
    expect(sim2.effects.some((e) => e.type === "cancel_schedule")).toBe(true);
    expect(sim2.advance("1h")).toEqual([]);
  });

  it("random elige según pesos", () => {
    const reg = new FlowRegistry([
      flow({
        start: "r",
        nodes: {
          r: { type: "random", branches: [{ weight: 1, next: "a" }, { weight: 3, next: "b" }] },
          a: { type: "send", text: "A" },
          b: { type: "send", text: "B" },
        },
      }),
    ]);
    expect(new Simulator(reg, { random: () => 0.1 }).say("x")).toEqual(["A"]);
    expect(new Simulator(reg, { random: () => 0.5 }).say("x")).toEqual(["B"]);
  });

  it("detecta ciclos y deriva en lugar de colgarse", () => {
    const reg = new FlowRegistry([
      flow({ start: "a", nodes: { a: { type: "action", next: "b" }, b: { type: "action", next: "a" } } }),
    ]);
    const sim = new Simulator(reg);
    sim.say("x");
    expect(sim.state.handoff).toBeDefined();
    expect(sim.effects.some((e) => e.type === "log" && e.level === "error")).toBe(true);
  });

  it("con derivación activa el bot calla hasta que se reanuda", () => {
    const reg = new FlowRegistry([
      flow({ start: "h", nodes: { h: { type: "handoff", text: "Te paso con una persona" } } }),
    ]);
    const sim = new Simulator(reg);
    expect(sim.say("hola")).toEqual(["Te paso con una persona"]);
    expect(sim.say("¿hay alguien?")).toEqual([]);
    sim.state = resumeBot(sim.state);
    expect(sim.say("hola")).toEqual(["Te paso con una persona"]);
  });

  it("BAJA desactiva el bot y ALTA lo reactiva", () => {
    const reg = new FlowRegistry([flow({ start: "a", nodes: { a: { type: "send", text: "hola" } } })]);
    const sim = new Simulator(reg);
    expect(sim.say("Baja")[0]).toContain("no vas a recibir");
    expect(sim.say("hola")).toEqual([]);
    expect(sim.say("ALTA")[0]).toContain("reactivaron");
    expect(sim.say("hola")).toEqual(["hola"]);
  });

  it("la palabra clave tiene prioridad sobre el flujo por defecto y respeta límites de palabra", () => {
    const reg = new FlowRegistry([
      flow({ id: "def", start: "a", nodes: { a: { type: "send", text: "default" } } }),
      {
        id: "kw",
        version: 1,
        triggers: [{ kind: "keyword", keywords: ["precio"], match: "contains" }],
        start: "a",
        nodes: { a: { type: "send", text: "keyword" } },
      },
    ]);
    expect(new Simulator(reg).say("¿Cuál es el PRECIO?")).toEqual(["keyword"]);
    expect(new Simulator(reg).say("preciosa tarde")).toEqual(["default"]);
  });

  it("new_contact solo se dispara en el primer mensaje", () => {
    const reg = new FlowRegistry([
      {
        id: "nuevo",
        version: 1,
        triggers: [{ kind: "new_contact" }],
        start: "a",
        nodes: { a: { type: "send", text: "bienvenida" } },
      },
    ]);
    const sim = new Simulator(reg);
    expect(sim.say("hola")).toEqual(["bienvenida"]);
    expect(sim.say("hola")).toEqual([]);
  });

  it("no muta el estado recibido", () => {
    const reg = new FlowRegistry([flow({ start: "a", nodes: { a: { type: "action", add_tags: ["t"] } } })]);
    const s = newContactState({ contactId: "c", channel: "web", externalUserId: "x" });
    const r = handleInbound(s, { text: "hola" }, { flows: reg, now: new Date() });
    expect(s.tags).toEqual([]);
    expect(r.state.tags).toEqual(["t"]);
  });
});

describe("validación de flujos", () => {
  it("rechaza referencias a nodos inexistentes", () => {
    expect(() => new FlowRegistry([flow({ start: "a", nodes: { a: { type: "send", text: "x", next: "z" } } })])).toThrow(
      /Nodo inexistente: z/,
    );
  });

  it("rechaza goto a flujos inexistentes", () => {
    expect(() => new FlowRegistry([flow({ start: "a", nodes: { a: { type: "goto", flow: "otro" } } })])).toThrow(
      /flujo inexistente/,
    );
  });

  it("rechaza ask de opciones sin opciones", () => {
    expect(() => new FlowRegistry([flow({ start: "a", nodes: { a: { type: "ask", text: "?", validate: "options" } } })])).toThrow();
  });
});
