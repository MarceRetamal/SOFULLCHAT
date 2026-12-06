import { describe, expect, it } from "vitest";
import { normalizePhoneAR, parseDateAR, parseDuration, renderTemplate, validate } from "../src/index.ts";

describe("validadores", () => {
  it.each([
    ["221 15 456-7890", "+5492214567890"],
    ["+54 9 11 2345-6789", "+5491123456789"],
    ["011 15 2345 6789", "+5491123456789"],
    ["(0221) 456-7890", "+542214567890"],
    ["2966 15 123456", "+5492966123456"],
  ])("teléfono %s → %s", (raw, expected) => {
    expect(normalizePhoneAR(raw)).toBe(expected);
  });

  it("rechaza teléfonos con cantidad de dígitos imposible", () => {
    expect(normalizePhoneAR("12345")).toBeNull();
    expect(validate("phone_ar", "hola").ok).toBe(false);
  });

  it("fechas dd/mm/aaaa válidas e inválidas", () => {
    expect(parseDateAR("15/03/2026")).toBe("2026-03-15");
    expect(parseDateAR("1-2-25")).toBe("2025-02-01");
    expect(parseDateAR("31/02/2026")).toBeNull();
    expect(parseDateAR("2026-03-15")).toBeNull();
  });

  it("email y número", () => {
    expect(validate("email", " Ana@Mail.com ")).toEqual({ ok: true, value: "ana@mail.com" });
    expect(validate("email", "ana@")).toEqual({ ok: false });
    expect(validate("number", "1.500,50")).toEqual({ ok: true, value: "1500.5" });
  });

  it("duraciones", () => {
    expect(parseDuration("45s")).toBe(45_000);
    expect(parseDuration("2h")).toBe(7_200_000);
    expect(() => parseDuration("2 horas")).toThrow();
  });

  it("plantillas", () => {
    expect(renderTemplate("{{first_name}} / {{fields.x}} / {{nada}}", { displayName: "Juan Pérez", fields: { x: "1" }, channel: "web" })).toBe(
      "Juan / 1 / ",
    );
  });
});
