import { z } from "zod";
import { CHANNELS } from "@sofullchat/core";

/** Duración corta: 45s, 30m, 2h, 1d. */
export const DurationSchema = z.string().regex(/^\d+[smhd]$/, "Duración inválida: usar 45s, 30m, 2h o 1d");

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { tag: string }
  | { channel: (typeof CHANNELS)[number] }
  | {
      field: string;
      op: "eq" | "neq" | "contains" | "exists" | "gt" | "lt" | "days_since_gt" | "days_since_lt";
      value?: string | number;
    };

export const ConditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ all: z.array(ConditionSchema).min(1) }).strict(),
    z.object({ any: z.array(ConditionSchema).min(1) }).strict(),
    z.object({ not: ConditionSchema }).strict(),
    z.object({ tag: z.string().min(1) }).strict(),
    z.object({ channel: z.enum(CHANNELS) }).strict(),
    z
      .object({
        field: z.string().min(1),
        op: z.enum(["eq", "neq", "contains", "exists", "gt", "lt", "days_since_gt", "days_since_lt"]),
        value: z.union([z.string(), z.number()]).optional(),
      })
      .strict()
      .refine((c) => c.op === "exists" || c.value !== undefined, { message: "Falta value en la condición" }),
  ]),
);

const NodeId = z.string().regex(/^[a-z0-9_]+$/, "Ids de nodo: minúsculas, números y guion bajo");

const SendNode = z
  .object({
    type: z.literal("send"),
    text: z.string().min(1).max(4000),
    next: NodeId.optional(),
  })
  .strict();

const AskOption = z
  .object({
    title: z.string().min(1).max(40),
    /** Valor que se guarda y que viaja como payload del botón (máx. 64 bytes por Telegram). */
    value: z.string().min(1).max(64).optional(),
    next: NodeId.optional(),
  })
  .strict();

const AskNode = z
  .object({
    type: z.literal("ask"),
    text: z.string().min(1).max(4000),
    validate: z.enum(["text", "email", "phone_ar", "number", "date", "options"]).default("text"),
    options: z.array(AskOption).min(1).max(10).optional(),
    save_to: z.string().regex(/^[a-z0-9_]+$/).optional(),
    retry_text: z.string().max(4000).optional(),
    max_retries: z.number().int().min(0).max(5).default(2),
    /** Nodo al que se va si se agotan los reintentos. Sin él, se deriva a humano. */
    on_invalid: NodeId.optional(),
    timeout: z.object({ after: DurationSchema, next: NodeId }).strict().optional(),
    next: NodeId.optional(),
  })
  .strict()
  .refine((n) => n.validate !== "options" || (n.options && n.options.length > 0), {
    message: "validate: options requiere la lista options",
  });

const ConditionNode = z
  .object({ type: z.literal("condition"), when: ConditionSchema, then: NodeId, else: NodeId })
  .strict();

const ActionNode = z
  .object({
    type: z.literal("action"),
    add_tags: z.array(z.string().min(1)).optional(),
    remove_tags: z.array(z.string().min(1)).optional(),
    set_fields: z.record(z.string(), z.string()).optional(),
    next: NodeId.optional(),
  })
  .strict();

const DelayNode = z.object({ type: z.literal("delay"), for: DurationSchema, next: NodeId }).strict();

const RandomNode = z
  .object({
    type: z.literal("random"),
    branches: z.array(z.object({ weight: z.number().positive(), next: NodeId }).strict()).min(2),
  })
  .strict();

const HandoffNode = z
  .object({
    type: z.literal("handoff"),
    priority: z.enum(["normal", "alta"]).default("normal"),
    text: z.string().max(4000).optional(),
    note: z.string().max(500).optional(),
  })
  .strict();

const GotoNode = z.object({ type: z.literal("goto"), flow: z.string().min(1), node: NodeId.optional() }).strict();

const EndNode = z.object({ type: z.literal("end") }).strict();

export const NodeSchema = z.discriminatedUnion("type", [
  SendNode,
  AskNode,
  ConditionNode,
  ActionNode,
  DelayNode,
  RandomNode,
  HandoffNode,
  GotoNode,
  EndNode,
]);
export type FlowNode = z.infer<typeof NodeSchema>;

export const TriggerSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("keyword"),
      keywords: z.array(z.string().min(1)).min(1),
      match: z.enum(["exact", "contains"]).default("exact"),
      channels: z.array(z.enum(CHANNELS)).optional(),
      priority: z.number().int().default(0),
    })
    .strict(),
  z
    .object({
      /** Comentario público en una publicación: responde por privado (un único mensaje por comentario). */
      kind: z.literal("comment"),
      /** Sin palabras clave, cualquier comentario dispara el flujo (conviene acotarlo con media_ids). */
      keywords: z.array(z.string().min(1)).min(1).optional(),
      match: z.enum(["exact", "contains"]).default("contains"),
      /** Ids de publicaciones a las que se limita el disparador. */
      media_ids: z.array(z.string().min(1)).min(1).optional(),
      channels: z.array(z.enum(["instagram", "messenger"])).optional(),
      /** Respuesta pública al comentario; si hay varias, se elige una al azar para no repetir siempre el mismo texto. */
      reply_public: z.array(z.string().min(1).max(300)).min(1).optional(),
      /** No vuelve a responder por privado al mismo contacto con este flujo antes de este lapso. */
      cooldown: DurationSchema.default("24h"),
      priority: z.number().int().default(0),
    })
    .strict(),
  z
    .object({
      /** Respuesta a una historia (Instagram). Sin palabras clave, cualquier respuesta dispara el flujo. */
      kind: z.literal("story_reply"),
      keywords: z.array(z.string().min(1)).min(1).optional(),
      match: z.enum(["exact", "contains"]).default("contains"),
      priority: z.number().int().default(0),
    })
    .strict(),
  z.object({ kind: z.literal("story_mention"), priority: z.number().int().default(0) }).strict(),
  z.object({ kind: z.literal("new_contact"), priority: z.number().int().default(0) }).strict(),
  z.object({ kind: z.literal("default"), priority: z.number().int().default(0) }).strict(),
]);
export type Trigger = z.infer<typeof TriggerSchema>;

export const FlowSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/, "Ids de flujo: minúsculas, números y guiones"),
    version: z.number().int().positive(),
    description: z.string().optional(),
    triggers: z.array(TriggerSchema).default([]),
    start: NodeId,
    nodes: z.record(NodeId, NodeSchema),
  })
  .strict()
  .superRefine((flow, ctx) => {
    const exists = (id: string | undefined, path: (string | number)[]) => {
      if (id !== undefined && !(id in flow.nodes)) {
        ctx.addIssue({ code: "custom", message: `Nodo inexistente: ${id}`, path });
      }
    };
    exists(flow.start, ["start"]);
    for (const [id, node] of Object.entries(flow.nodes)) {
      const p = ["nodes", id];
      switch (node.type) {
        case "send":
        case "action":
          exists(node.next, [...p, "next"]);
          break;
        case "ask":
          exists(node.next, [...p, "next"]);
          exists(node.on_invalid, [...p, "on_invalid"]);
          exists(node.timeout?.next, [...p, "timeout", "next"]);
          node.options?.forEach((o, i) => {
            exists(o.next, [...p, "options", i, "next"]);
            const payload = o.value ?? o.title;
            if (new TextEncoder().encode(payload).length > 64) {
              ctx.addIssue({ code: "custom", message: "El valor de la opción supera 64 bytes", path: [...p, "options", i] });
            }
          });
          break;
        case "condition":
          exists(node.then, [...p, "then"]);
          exists(node.else, [...p, "else"]);
          break;
        case "delay":
          exists(node.next, [...p, "next"]);
          break;
        case "random":
          node.branches.forEach((b, i) => exists(b.next, [...p, "branches", i, "next"]));
          break;
        default:
          break;
      }
    }
  });
export type FlowDefinition = z.infer<typeof FlowSchema>;
export type FlowInput = z.input<typeof FlowSchema>;
