import { describe, expect, it } from "vitest";
import { ATTACHMENT_MESSAGE, Simulator, handleInbound } from "../src/index.ts";
import { repoFlows } from "./helpers.ts";

/** Conversaciones de punta a punta con los flujos reales de /flows. */
describe("flujos del repositorio", () => {
  const start = new Date("2026-12-01T12:00:00Z");

  it("bienvenida: menú, datos y derivación", () => {
    const sim = new Simulator(repoFlows(), { displayName: "Laura Gómez", start });
    const saludo = sim.say("hola");
    expect(saludo[0]).toContain("Hola Laura");
    expect(saludo[1]).toContain("¿Sobre qué tema");
    sim.tap("familia");
    sim.say("Laura Gómez");
    expect(sim.say("123")[0]).toContain("No reconocí el número");
    sim.say("221 15 456 7890");
    const cierre = sim.say("Quiero iniciar un reclamo de alimentos.");
    expect(cierre[0]).toContain("+5492214567890");
    expect(sim.state.fields).toMatchObject({ area: "familia", nombre: "Laura Gómez", telefono: "+5492214567890" });
    expect(sim.state.tags).toContain("consulta");
    expect(sim.state.handoff?.priority).toBe("normal");
  });

  it("bienvenida: abandono por timeout del relato", () => {
    const sim = new Simulator(repoFlows(), { start });
    sim.say("hola");
    sim.tap("laboral");
    sim.say("Juan");
    sim.say("11 2345 6789");
    expect(sim.advance("23h")[0]).toContain("MENU");
    expect(sim.state.handoff).toBeUndefined();
  });

  it("despido reciente: preguntas y continúa con la toma de datos", () => {
    const sim = new Simulator(repoFlows(), { start });
    sim.say("hola"); // contacto nuevo: bienvenida
    const out = sim.say("Me despidieron la semana pasada");
    expect(out[0]).toContain("Lamento");
    sim.say("25/11/2026");
    expect(sim.tap("si")[0]).toContain("nombre y apellido");
    expect(sim.state.tags).toEqual(expect.arrayContaining(["laboral", "despido"]));
    expect(sim.state.fields.area).toBe("laboral");
  });

  it("despido antiguo: derivación prioritaria", () => {
    const sim = new Simulator(repoFlows(), { start });
    sim.say("me echaron del trabajo");
    sim.say("10/01/2026");
    sim.tap("no");
    expect(sim.state.handoff?.priority).toBe("alta");
  });

  it("una palabra clave interrumpe el menú pero no una respuesta de texto libre", () => {
    const sim = new Simulator(repoFlows(), { start });
    sim.say("hola");
    expect(sim.say("me despidieron")[0]).toContain("Lamento");

    const libre = new Simulator(repoFlows(), { start });
    libre.say("hola");
    libre.tap("laboral");
    libre.say("Juan");
    libre.say("11 2345 6789");
    libre.say("Me despidieron sin causa y no me pagaron");
    expect(libre.state.fields.relato).toBe("Me despidieron sin causa y no me pagaron");
    expect(libre.state.handoff?.priority).toBe("normal");
  });

  it("un audio en medio de una pregunta no cuenta como intento fallido", () => {
    const sim = new Simulator(repoFlows(), { start });
    sim.say("hola");
    sim.tap("laboral");
    sim.say("Juan");
    sim.say("11 2345 6789");
    const r = handleInbound(sim.state, { attachment: "audio" }, { flows: repoFlows(), now: start });
    expect(r.effects).toEqual([{ type: "send", text: ATTACHMENT_MESSAGE, quickReplies: undefined, flowId: undefined, node: undefined }]);
    expect(r.state.run).toMatchObject({ node: "relato", retries: 0 });
  });

  it("con teléfono informado por el canal no lo vuelve a pedir", () => {
    const sim = new Simulator(repoFlows(), { start, channel: "whatsapp" });
    sim.state = { ...sim.state, fields: { telefono_canal: "+5492214567890" } };
    sim.say("hola");
    sim.tap("civil");
    expect(sim.say("Marta Ruiz")[0]).toContain("Contame en pocas líneas");
    expect(sim.state.fields.telefono).toBe("+5492214567890");
  });
});
