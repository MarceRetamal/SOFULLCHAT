import type { Channel } from "@sofullchat/core";
import { handleInbound, handleWake, newContactState, type ContactState, type Effect, type EngineContext } from "./engine.ts";
import type { FlowRegistry } from "./registry.ts";
import { parseDuration } from "./duration.ts";
import type { SafetyConfig } from "./safety.ts";

export interface TranscriptLine {
  from: "contacto" | "bot" | "sistema";
  text: string;
  at: string;
}

/**
 * Simulador de conversaciones: ejecuta el motor real con un reloj falso.
 * Sirve para probar flujos sin Cloudflare ni canales.
 */
export class Simulator {
  state: ContactState;
  now: Date;
  readonly transcript: TranscriptLine[] = [];
  readonly effects: Effect[] = [];

  private readonly flows: FlowRegistry;
  private readonly random?: () => number;
  private readonly safety?: SafetyConfig;

  constructor(
    flows: FlowRegistry,
    opts: { start?: Date; channel?: Channel; displayName?: string; random?: () => number; safety?: SafetyConfig } = {},
  ) {
    this.flows = flows;
    this.now = opts.start ?? new Date("2026-01-05T12:00:00.000Z");
    this.random = opts.random;
    this.safety = opts.safety;
    this.state = newContactState({
      contactId: "sim",
      channel: opts.channel ?? "telegram",
      externalUserId: "sim",
      displayName: opts.displayName,
    });
  }

  private ctx(): EngineContext {
    return { flows: this.flows, now: this.now, random: this.random, safety: this.safety };
  }

  private record(effects: Effect[]): string[] {
    const out: string[] = [];
    for (const e of effects) {
      this.effects.push(e);
      if (e.type === "send") {
        out.push(e.text);
        this.transcript.push({ from: "bot", text: e.text, at: this.now.toISOString() });
      } else if (e.type === "handoff") {
        this.transcript.push({ from: "sistema", text: `[derivación ${e.priority}: ${e.reason}]`, at: this.now.toISOString() });
      }
    }
    return out;
  }

  /** El contacto escribe un texto. Devuelve lo que contesta el bot. */
  say(text: string): string[] {
    this.transcript.push({ from: "contacto", text, at: this.now.toISOString() });
    const r = handleInbound(this.state, { text }, this.ctx());
    this.state = r.state;
    return this.record(r.effects);
  }

  /** El contacto toca un botón. */
  tap(payload: string): string[] {
    this.transcript.push({ from: "contacto", text: `[botón ${payload}]`, at: this.now.toISOString() });
    const r = handleInbound(this.state, { payload }, this.ctx());
    this.state = r.state;
    return this.record(r.effects);
  }

  /** El contacto comenta una publicación. Devuelve el mensaje privado que recibiría (como mucho uno). */
  comment(text: string, opts: { commentId?: string; mediaId?: string } = {}): string[] {
    this.transcript.push({ from: "contacto", text: `[comentario] ${text}`, at: this.now.toISOString() });
    const commentId = opts.commentId ?? `c${this.transcript.length}`;
    const r = handleInbound(this.state, { text, source: "comment", commentId, mediaId: opts.mediaId }, this.ctx());
    this.state = r.state;
    return this.record(r.effects);
  }

  /** El contacto responde una historia. */
  storyReply(text: string): string[] {
    this.transcript.push({ from: "contacto", text: `[respuesta a historia] ${text}`, at: this.now.toISOString() });
    const r = handleInbound(this.state, { text, source: "story_reply" }, this.ctx());
    this.state = r.state;
    return this.record(r.effects);
  }

  /** El contacto menciona la cuenta en una historia. */
  storyMention(): string[] {
    this.transcript.push({ from: "contacto", text: "[mención en historia]", at: this.now.toISOString() });
    const r = handleInbound(this.state, { attachment: "story_mention", source: "story_mention" }, this.ctx());
    this.state = r.state;
    return this.record(r.effects);
  }

  /** Avanza el reloj y dispara las alarmas vencidas. */
  advance(duration: string): string[] {
    const target = this.now.getTime() + parseDuration(duration);
    const out: string[] = [];
    for (;;) {
      const wakeAt = this.state.run?.wakeAt ? Date.parse(this.state.run.wakeAt) : undefined;
      if (wakeAt === undefined || wakeAt > target) break;
      this.now = new Date(wakeAt);
      const r = handleWake(this.state, this.ctx());
      this.state = r.state;
      out.push(...this.record(r.effects));
    }
    this.now = new Date(target);
    return out;
  }

  /** Último mensaje del bot con sus botones, para inspección en tests. */
  lastSend(): Extract<Effect, { type: "send" }> | undefined {
    return this.effects.filter((e): e is Extract<Effect, { type: "send" }> => e.type === "send").at(-1);
  }
}
