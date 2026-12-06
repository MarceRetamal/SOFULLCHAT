import { isWindowOpen, normalizeText, type Channel, type QuickReply } from "@sofullchat/core";
import { evaluate } from "./conditions.ts";
import { parseDuration } from "./duration.ts";
import type { FlowRegistry } from "./registry.ts";
import { DEFAULT_SAFETY, matchSafety, type SafetyConfig } from "./safety.ts";
import type { FlowDefinition, FlowNode, Trigger } from "./schema.ts";
import { renderTemplate } from "./template.ts";
import { validate } from "./validators.ts";

export type HandoffPriority = "normal" | "alta";

export interface RunState {
  flowId: string;
  version: number;
  node: string;
  status: "waiting_input" | "waiting_delay";
  retries: number;
  wakeAt?: string;
}

/** Estado completo de un contacto. Lo persiste el Durable Object; el motor lo trata como inmutable. */
export interface ContactState {
  contactId: string;
  channel: Channel;
  externalUserId: string;
  displayName?: string;
  /** false hasta procesar el primer mensaje: habilita el disparador new_contact. */
  seenBefore: boolean;
  lastInboundAt?: string;
  fields: Record<string, string>;
  tags: string[];
  run?: RunState;
  handoff?: { since: string; priority: HandoffPriority; note?: string };
  optedOut: boolean;
}

export type Effect =
  | { type: "send"; text: string; quickReplies?: QuickReply[]; flowId?: string; node?: string }
  | { type: "schedule"; at: string }
  | { type: "cancel_schedule" }
  | { type: "handoff"; priority: HandoffPriority; reason: "flow" | "safety" | "error" | "invalid_input"; note?: string }
  | { type: "log"; level: "info" | "warn" | "error"; message: string };

export interface StepResult {
  state: ContactState;
  effects: Effect[];
}

export interface EngineContext {
  flows: FlowRegistry;
  now: Date;
  random?: () => number;
  safety?: SafetyConfig;
}

export interface InboundInput {
  text?: string;
  payload?: string;
  /** Tipo de adjunto (audio, image...) cuando el contacto mandó un archivo en lugar de texto. */
  attachment?: string;
}

/** Palabras de baja y alta. Son globales: valen en cualquier punto de cualquier flujo. */
export const OPT_OUT_WORDS = ["baja", "stop"];
export const OPT_IN_WORDS = ["alta"];
export const OPT_OUT_MESSAGE =
  "Listo, no vas a recibir más mensajes automáticos. Si querés volver a activarlos, escribí ALTA.";
export const OPT_IN_MESSAGE = "Listo, se reactivaron las respuestas automáticas.";
export const ATTACHMENT_MESSAGE =
  "Recibí tu archivo y queda guardado para el estudio, pero no puedo escuchar audios ni leer archivos. ¿Me escribís la respuesta, por favor?";

const MAX_STEPS = 100;

export function newContactState(init: {
  contactId: string;
  channel: Channel;
  externalUserId: string;
  displayName?: string;
}): ContactState {
  return { ...init, seenBefore: false, fields: {}, tags: [], optedOut: false };
}

class Execution {
  readonly effects: Effect[] = [];
  readonly state: ContactState;
  private readonly ctx: EngineContext;

  constructor(state: ContactState, ctx: EngineContext) {
    this.state = structuredClone(state);
    this.ctx = ctx;
  }

  get now(): Date {
    return this.ctx.now;
  }

  send(text: string, quickReplies?: QuickReply[], origin?: { flowId: string; node: string }) {
    const rendered = renderTemplate(text, {
      displayName: this.state.displayName,
      fields: this.state.fields,
      channel: this.state.channel,
    });
    this.effects.push({ type: "send", text: rendered, quickReplies, flowId: origin?.flowId, node: origin?.node });
  }

  log(level: "info" | "warn" | "error", message: string) {
    this.effects.push({ type: "log", level, message });
  }

  clearRun() {
    if (this.state.run?.wakeAt) this.effects.push({ type: "cancel_schedule" });
    delete this.state.run;
  }

  handoff(priority: HandoffPriority, reason: "flow" | "safety" | "error" | "invalid_input", note?: string) {
    this.clearRun();
    const current = this.state.handoff;
    // Una derivación de prioridad alta no se degrada por otra normal.
    const effective: HandoffPriority = current?.priority === "alta" ? "alta" : priority;
    this.state.handoff = { since: current?.since ?? this.now.toISOString(), priority: effective, note: note ?? current?.note };
    this.effects.push({ type: "handoff", priority: effective, reason, note });
  }

  /** Ejecuta nodos desde `nodeId` hasta encontrar uno que espere o el fin del flujo. */
  run(flow: FlowDefinition, nodeId: string | undefined) {
    let current: FlowDefinition = flow;
    let id = nodeId;
    for (let steps = 0; steps < MAX_STEPS; steps++) {
      if (id === undefined) {
        this.clearRun();
        return;
      }
      const node: FlowNode | undefined = current.nodes[id];
      if (!node) {
        this.log("error", `Nodo inexistente ${current.id}.${id}`);
        this.handoff("normal", "error", `Error en el flujo ${current.id}`);
        return;
      }
      const origin = { flowId: current.id, node: id };
      switch (node.type) {
        case "send":
          this.send(node.text, undefined, origin);
          id = node.next;
          break;

        case "ask": {
          const quickReplies = node.options?.map((o) => ({ title: o.title, payload: o.value ?? o.title }));
          this.send(node.text, quickReplies, origin);
          if (this.state.run?.wakeAt) this.effects.push({ type: "cancel_schedule" });
          this.state.run = { flowId: current.id, version: current.version, node: id, status: "waiting_input", retries: 0 };
          if (node.timeout) {
            const at = new Date(this.now.getTime() + parseDuration(node.timeout.after)).toISOString();
            this.state.run.wakeAt = at;
            this.effects.push({ type: "schedule", at });
          }
          return;
        }

        case "condition":
          id = evaluate(node.when, {
            fields: this.state.fields,
            tags: this.state.tags,
            channel: this.state.channel,
            now: this.now,
          })
            ? node.then
            : node.else;
          break;

        case "action":
          for (const t of node.add_tags ?? []) if (!this.state.tags.includes(t)) this.state.tags.push(t);
          if (node.remove_tags) this.state.tags = this.state.tags.filter((t) => !node.remove_tags!.includes(t));
          for (const [k, v] of Object.entries(node.set_fields ?? {})) {
            this.state.fields[k] = renderTemplate(v, {
              displayName: this.state.displayName,
              fields: this.state.fields,
              channel: this.state.channel,
            });
          }
          id = node.next;
          break;

        case "delay": {
          const at = new Date(this.now.getTime() + parseDuration(node.for)).toISOString();
          if (this.state.run?.wakeAt) this.effects.push({ type: "cancel_schedule" });
          this.state.run = { flowId: current.id, version: current.version, node: id, status: "waiting_delay", retries: 0, wakeAt: at };
          this.effects.push({ type: "schedule", at });
          return;
        }

        case "random": {
          const total = node.branches.reduce((s, b) => s + b.weight, 0);
          let r = (this.ctx.random ?? Math.random)() * total;
          let chosen = node.branches[node.branches.length - 1]!.next;
          for (const b of node.branches) {
            if (r < b.weight) {
              chosen = b.next;
              break;
            }
            r -= b.weight;
          }
          id = chosen;
          break;
        }

        case "handoff":
          if (node.text) this.send(node.text, undefined, origin);
          this.handoff(node.priority, "flow", node.note);
          return;

        case "goto": {
          const target = this.ctx.flows.get(node.flow);
          if (!target) {
            this.log("error", `goto a flujo inexistente ${node.flow}`);
            this.handoff("normal", "error", `Error en el flujo ${current.id}`);
            return;
          }
          current = target;
          id = node.node ?? target.start;
          break;
        }

        case "end":
          this.clearRun();
          return;
      }
    }
    this.log("error", `El flujo ${current.id} superó ${MAX_STEPS} pasos sin esperar: posible ciclo`);
    this.handoff("normal", "error", `Ciclo en el flujo ${current.id}`);
  }

  /** Procesa la respuesta del contacto a un nodo ask. */
  answer(flow: FlowDefinition, nodeId: string, node: AskNode, input: InboundInput) {
    const run = this.state.run!;
    const resolved = resolveAnswer(node, input);
    const value = resolved?.value ?? null;
    const next = resolved?.next;

    if (value === null) {
      run.retries += 1;
      if (run.retries > node.max_retries) {
        if (node.on_invalid) {
          this.clearRun();
          this.run(flow, node.on_invalid);
        } else {
          this.handoff("normal", "invalid_input", `Respuesta inválida en ${flow.id}.${nodeId}`);
        }
        return;
      }
      const quickReplies = node.options?.map((o) => ({ title: o.title, payload: o.value ?? o.title }));
      this.send(node.retry_text ?? "No pude entender esa respuesta. ¿Podés intentarlo de nuevo?", quickReplies, {
        flowId: flow.id,
        node: nodeId,
      });
      return;
    }

    if (node.save_to) this.state.fields[node.save_to] = value;
    this.clearRun();
    this.run(flow, next);
  }
}

type AskNode = Extract<FlowNode, { type: "ask" }>;

/** Interpreta la respuesta a un ask. Devuelve null si no es válida. */
export function resolveAnswer(node: AskNode, input: InboundInput): { value: string; next?: string } | null {
  if (node.validate === "options") {
    const options = node.options ?? [];
    const text = input.text !== undefined ? normalizeText(input.text) : undefined;
    const index = text !== undefined && /^\d+$/.test(text) ? Number(text) - 1 : -1;
    const chosen =
      options.find((o) => input.payload !== undefined && (o.value ?? o.title) === input.payload) ??
      options.find((o) => text !== undefined && normalizeText(o.title) === text) ??
      options[index];
    return chosen ? { value: chosen.value ?? chosen.title, next: chosen.next ?? node.next } : null;
  }
  const v = validate(node.validate, input.text ?? input.payload ?? "");
  return v.ok ? { value: v.value, next: node.next } : null;
}

function triggerMatches(t: Trigger, text: string | undefined, channel: Channel): boolean {
  if (t.kind !== "keyword" || text === undefined) return false;
  if (t.channels && !t.channels.includes(channel)) return false;
  const words = (s: string) => normalizeText(s).replace(/[^a-z0-9ñ ]/g, " ").replace(/\s+/g, " ").trim();
  const norm = words(text);
  return t.keywords.some((k) => {
    const nk = words(k);
    return t.match === "exact" ? norm === nk : ` ${norm} `.includes(` ${nk} `);
  });
}

/** Elige el flujo a iniciar: palabra clave, luego contacto nuevo, luego flujo por defecto. */
export function selectFlow(
  flows: FlowRegistry,
  input: InboundInput,
  channel: Channel,
  isNewContact: boolean,
  keywordsOnly = false,
): FlowDefinition | undefined {
  const byKind = (kind: Trigger["kind"], pred: (t: Trigger) => boolean) => {
    let best: { flow: FlowDefinition; priority: number } | undefined;
    for (const flow of flows.all()) {
      for (const t of flow.triggers) {
        if (t.kind !== kind || !pred(t)) continue;
        if (!best || t.priority > best.priority) best = { flow, priority: t.priority };
      }
    }
    return best?.flow;
  };
  const text = input.text ?? input.payload;
  const keyword = byKind("keyword", (t) => triggerMatches(t, text, channel));
  if (keywordsOnly) return keyword;
  return (
    keyword ??
    (isNewContact ? byKind("new_contact", () => true) : undefined) ??
    byKind("default", () => true)
  );
}

/** Procesa un mensaje entrante del contacto. */
export function handleInbound(state: ContactState, input: InboundInput, ctx: EngineContext): StepResult {
  const ex = new Execution(state, ctx);
  const s = ex.state;
  const isNew = !s.seenBefore;
  s.seenBefore = true;
  s.lastInboundAt = ctx.now.toISOString();

  const norm = input.text !== undefined ? normalizeText(input.text) : undefined;

  if (norm !== undefined && OPT_OUT_WORDS.includes(norm)) {
    ex.clearRun();
    s.optedOut = true;
    ex.send(OPT_OUT_MESSAGE);
    return { state: s, effects: ex.effects };
  }
  if (s.optedOut) {
    if (norm !== undefined && OPT_IN_WORDS.includes(norm)) {
      s.optedOut = false;
      ex.send(OPT_IN_MESSAGE);
    }
    return { state: s, effects: ex.effects };
  }

  if (input.text !== undefined) {
    const hit = matchSafety(input.text, ctx.safety ?? DEFAULT_SAFETY);
    if (hit && s.handoff?.priority !== "alta") {
      ex.send((ctx.safety ?? DEFAULT_SAFETY).message);
      ex.handoff("alta", "safety", `Protocolo de urgencias: "${hit}"`);
      return { state: s, effects: ex.effects };
    }
  }

  // Con derivación activa, el bot calla: contesta una persona.
  if (s.handoff) return { state: s, effects: ex.effects };

  const run = s.run;
  if (run?.status === "waiting_input") {
    const flow = ctx.flows.get(run.flowId);
    const node = flow?.nodes[run.node];
    // Un adjunto sin texto no cuenta como respuesta ni como intento fallido.
    if (flow && node?.type === "ask" && input.text === undefined && input.payload === undefined && input.attachment) {
      ex.send(ATTACHMENT_MESSAGE);
      return { state: s, effects: ex.effects };
    }
    if (flow && node?.type === "ask") {
      if (flow.version !== run.version) ex.log("warn", `Contacto en ${flow.id} v${run.version}, publicado v${flow.version}`);
      // Una palabra clave interrumpe una pregunta cerrada cuando la respuesta no es válida.
      // Las preguntas de texto libre no se interrumpen: el relato puede contener cualquier palabra.
      if (node.validate !== "text" && resolveAnswer(node, input) === null) {
        const kw = selectFlow(ctx.flows, input, s.channel, false, true);
        if (kw) {
          ex.clearRun();
          ex.run(kw, kw.start);
          return { state: s, effects: ex.effects };
        }
      }
      ex.answer(flow, run.node, node, input);
      return { state: s, effects: ex.effects };
    }
    ex.log("warn", `El nodo en espera ${run.flowId}.${run.node} ya no existe; se reinicia`);
    ex.clearRun();
  }

  const flow = selectFlow(ctx.flows, input, s.channel, isNew);
  if (!flow) return { state: s, effects: ex.effects };
  // Un disparador nuevo reemplaza una demora pendiente.
  ex.clearRun();
  ex.run(flow, flow.start);
  return { state: s, effects: ex.effects };
}

/** Procesa el vencimiento de una alarma: fin de una demora o de la espera de un ask. */
export function handleWake(state: ContactState, ctx: EngineContext): StepResult {
  const ex = new Execution(state, ctx);
  const s = ex.state;
  const run = s.run;
  if (!run?.wakeAt || Date.parse(run.wakeAt) > ctx.now.getTime() || s.handoff || s.optedOut) {
    return { state: s, effects: ex.effects };
  }

  if (!isWindowOpen(s.channel, s.lastInboundAt, ctx.now)) {
    ex.log("warn", `Ventana de ${s.channel} cerrada: se cancela ${run.flowId}.${run.node}`);
    delete s.run;
    return { state: s, effects: ex.effects };
  }

  const flow = ctx.flows.get(run.flowId);
  const node = flow?.nodes[run.node];
  if (!flow || !node) {
    ex.log("warn", `El nodo en espera ${run.flowId}.${run.node} ya no existe`);
    delete s.run;
    return { state: s, effects: ex.effects };
  }

  delete s.run; // la alarma ya se disparó: no hay nada que cancelar
  if (node.type === "delay") ex.run(flow, node.next);
  else if (node.type === "ask" && node.timeout) ex.run(flow, node.timeout.next);
  return { state: s, effects: ex.effects };
}

/** Saca al contacto de la derivación y le devuelve el control al bot. */
export function resumeBot(state: ContactState): ContactState {
  const s = structuredClone(state);
  delete s.handoff;
  return s;
}
