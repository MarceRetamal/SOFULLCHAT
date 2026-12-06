import { normalizeText } from "@sofullchat/core";

/**
 * Protocolo de urgencias. Corre antes que cualquier flujo y ningún flujo puede desactivarlo.
 * Las frases se comparan sobre texto normalizado (minúsculas, sin tildes).
 */
export const DEFAULT_SAFETY_PATTERNS: readonly string[] = [
  "violencia",
  "me pega",
  "me golpea",
  "me golpeo",
  "me golpearon",
  "me quiere matar",
  "me va a matar",
  "amenaza",
  "me amenazo",
  "me amenazan",
  "abuso",
  "abusa de",
  "abusaron",
  "detenido",
  "detenida",
  "lo detuvieron",
  "la detuvieron",
  "me detuvieron",
  "allanamiento",
  "restriccion de acercamiento",
  "perimetral",
];

export const DEFAULT_SAFETY_MESSAGE =
  "Si estás en peligro ahora, llamá al 911.\n" +
  "Violencia de género: línea 144, gratuita y las 24 horas.\n" +
  "Violencia familiar y sexual: línea 137.\n" +
  "Ya le avisé al estudio para que te contacte con prioridad.";

export interface SafetyConfig {
  patterns: readonly string[];
  message: string;
}

export const DEFAULT_SAFETY: SafetyConfig = {
  patterns: DEFAULT_SAFETY_PATTERNS,
  message: DEFAULT_SAFETY_MESSAGE,
};

export function matchSafety(text: string, cfg: SafetyConfig): string | null {
  const t = ` ${normalizeText(text).replace(/[^a-z0-9ñ ]/g, " ").replace(/\s+/g, " ")} `;
  for (const p of cfg.patterns) {
    if (t.includes(` ${normalizeText(p)}`)) return p;
  }
  return null;
}
