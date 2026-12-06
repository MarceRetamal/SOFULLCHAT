export interface TemplateContext {
  displayName?: string;
  fields: Record<string, string>;
  channel: string;
}

/** Reemplaza {{first_name}}, {{name}}, {{channel}} y {{fields.clave}}. Lo desconocido queda vacío. */
export function renderTemplate(text: string, ctx: TemplateContext): string {
  return text.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/gi, (_, key: string) => {
    if (key === "first_name") return ctx.displayName?.trim().split(/\s+/)[0] ?? "";
    if (key === "name") return ctx.displayName?.trim() ?? "";
    if (key === "channel") return ctx.channel;
    if (key.startsWith("fields.")) return ctx.fields[key.slice(7)] ?? "";
    return "";
  });
}
