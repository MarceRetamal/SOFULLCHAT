export type Validation = { ok: true; value: string } | { ok: false };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Teléfono argentino. Acepta las formas habituales (011 15..., +54 9 11..., 221 4..., etc.)
 * y devuelve E.164 móvil o fijo: +54 9 <área><número> para celulares, +54 <área><número> para fijos.
 * Para no inventar datos, solo se reconoce como celular lo que trae el 9 internacional o el 15 local.
 */
export function normalizePhoneAR(raw: string): string | null {
  let d = raw.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  if (d.startsWith("00")) d = d.slice(2);
  let mobile = false;
  if (d.startsWith("54")) {
    d = d.slice(2);
    if (d.startsWith("9")) {
      mobile = true;
      d = d.slice(1);
    }
  }
  if (d.startsWith("0")) d = d.slice(1);
  // Prefijo 15 local: área (2 a 4 dígitos) + 15 + abonado, total 12 dígitos.
  if (!mobile && d.length === 12) {
    for (const areaLen of [2, 3, 4]) {
      if (d.slice(areaLen, areaLen + 2) === "15") {
        d = d.slice(0, areaLen) + d.slice(areaLen + 2);
        mobile = true;
        break;
      }
    }
  }
  if (d.length !== 10) return null;
  return mobile ? `+549${d}` : `+54${d}`;
}

/** Fecha dd/mm/aaaa (o con guiones o puntos) a ISO aaaa-mm-dd. */
export function parseDateAR(raw: string): string | null {
  const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(raw.trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  let year = Number(m[3]);
  if (m[3]!.length === 2) year += year > 50 ? 1900 : 2000;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

export function validate(kind: "text" | "email" | "phone_ar" | "number" | "date", raw: string): Validation {
  const v = raw.trim();
  if (!v) return { ok: false };
  switch (kind) {
    case "text":
      return { ok: true, value: v };
    case "email":
      return EMAIL.test(v) ? { ok: true, value: v.toLowerCase() } : { ok: false };
    case "phone_ar": {
      const p = normalizePhoneAR(v);
      return p ? { ok: true, value: p } : { ok: false };
    }
    case "number": {
      const n = Number(v.replace(/\./g, "").replace(",", "."));
      return Number.isFinite(n) ? { ok: true, value: String(n) } : { ok: false };
    }
    case "date": {
      const d = parseDateAR(v);
      return d ? { ok: true, value: d } : { ok: false };
    }
  }
}
