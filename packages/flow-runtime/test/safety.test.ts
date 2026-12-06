import { describe, expect, it } from "vitest";
import { DEFAULT_SAFETY, FlowRegistry, Simulator, matchSafety } from "../src/index.ts";

describe("protocolo de urgencias", () => {
  it("detecta frases sin importar tildes ni mayúsculas", () => {
    expect(matchSafety("Mi pareja ME GOLPEÓ anoche", DEFAULT_SAFETY)).toBe("me golpeo");
    expect(matchSafety("lo detuvieron ayer", DEFAULT_SAFETY)).toBe("lo detuvieron");
    expect(matchSafety("quiero consultar por un despido", DEFAULT_SAFETY)).toBeNull();
  });

  it("no confunde palabras que solo contienen el patrón", () => {
    expect(matchSafety("desamenazado", DEFAULT_SAFETY)).toBeNull();
  });

  it("corta cualquier flujo, envía los teléfonos y deriva con prioridad alta", () => {
    const reg = new FlowRegistry([
      {
        id: "f",
        version: 1,
        triggers: [{ kind: "default" }],
        start: "q",
        nodes: { q: { type: "ask", text: "¿Nombre?", save_to: "nombre" } },
      },
    ]);
    const sim = new Simulator(reg);
    sim.say("hola");
    const out = sim.say("necesito ayuda, hay violencia en casa");
    expect(out[0]).toContain("911");
    expect(out[0]).toContain("144");
    expect(sim.state.handoff?.priority).toBe("alta");
    expect(sim.state.run).toBeUndefined();
    expect(sim.state.fields.nombre).toBeUndefined();
    // No repite el mensaje de emergencia en cada mensaje posterior.
    expect(sim.say("me amenazó otra vez")).toEqual([]);
  });
});
