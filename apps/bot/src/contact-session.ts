import { DurableObject } from "cloudflare:workers";
import { HUMAN_AGENT_HOURS, isWindowOpen, type InboundEvent, type OutboundMessage, type TemplateRef } from "@sofullchat/core";
import {
  handleInbound,
  handleWake,
  newContactState,
  resumeBot,
  type ContactState,
  type Effect,
} from "@sofullchat/flow-runtime";
import type { Env, OutboundJob } from "./env.ts";
import { flows } from "./flows.ts";
import { getSealer, type Sealer } from "./crypto.ts";
import { audit, ensureContact, insertMessage, logEvent, mirrorContact, setHandle, toStatements, type SqlSpec } from "./store.ts";

/** Lo que falta reflejar afuera (D1 y cola de salida) después de guardar un paso. */
interface Outbox {
  sql: SqlSpec[];
  jobs: OutboundJob[];
}

type AlarmOp = { type: "set"; at: number } | { type: "delete" };

/** Error que el panel traduce a 409: el canal no permite mensajes libres fuera de la ventana. */
export const WINDOW_CLOSED = "VENTANA_CERRADA";

const RECENT_EVENTS = 500;
const RETRY_FLUSH_MS = 30_000;

/**
 * Una instancia por contacto y canal. Cloudflare ejecuta sus métodos de a uno,
 * así que dos mensajes simultáneos del mismo contacto nunca se pisan.
 *
 * Cada paso se confirma así: (1) se guardan juntos, de forma atómica, el estado nuevo,
 * la bandeja de salida y el id del evento procesado; (2) se vacía la bandeja hacia D1 y la cola.
 * Si (2) falla, la bandeja queda guardada y se reintenta con una alarma o con el próximo evento:
 * no se pierden mensajes ni se procesa dos veces el mismo webhook.
 */
export class ContactSession extends DurableObject<Env> {
  private load(): Promise<ContactState | undefined> {
    return this.ctx.storage.get<ContactState>("state");
  }

  private sealer(): Promise<Sealer> {
    return getSealer(this.env.MESSAGES_KEY);
  }

  private async sealedFields(s: ContactState): Promise<Record<string, string>> {
    const sealer = await this.sealer();
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.fields)) out[k] = await sealer.seal(v);
    return out;
  }

  async handleInbound(event: InboundEvent): Promise<void> {
    await this.flush();
    const recent = (await this.ctx.storage.get<string[]>("recent")) ?? [];
    if (recent.includes(event.eventId)) return; // webhook duplicado

    const now = new Date();
    const at = now.toISOString();
    let state = await this.load();
    if (!state) {
      const contactId = await ensureContact(this.env.DB, event.channel, event.externalUserId, event.displayName, at);
      state = newContactState({ contactId, channel: event.channel, externalUserId: event.externalUserId, displayName: event.displayName });
    } else if (event.displayName && event.displayName !== state.displayName) {
      state = { ...state, displayName: event.displayName };
    }

    // Facebook: el contacto llegó por un comentario y ahora escribe por Messenger con otro id.
    if (event.deliverTo && state.deliverTo !== event.deliverTo) state = { ...state, deliverTo: event.deliverTo };

    // El teléfono que informa el canal (WhatsApp) queda disponible para los flujos.
    if (event.handle && state.fields.telefono_canal !== event.handle) {
      state = { ...state, fields: { ...state.fields, telefono_canal: event.handle } };
    }
    const result = handleInbound(
      state,
      {
        text: event.text,
        payload: event.payload,
        attachment: event.attachment?.type,
        source: event.source,
        commentId: event.comment?.id,
        mediaId: event.comment?.mediaId,
      },
      { flows, now },
    );
    const sealer = await this.sealer();
    const pre: SqlSpec[] = [
      logEvent(event.eventId, event.channel, at),
      insertMessage({
        id: crypto.randomUUID(),
        contactId: state.contactId,
        channel: event.channel,
        direction: "in",
        bodyJson: await sealer.seal(
          JSON.stringify({ text: event.text, payload: event.payload, attachment: event.attachment, source: event.source, comment: event.comment }),
        ),
        sentBy: "contacto",
        status: "recibido",
        at,
      }),
    ];
    if (event.handle) pre.push(setHandle(event.channel, event.externalUserId, await sealer.seal(event.handle)));
    const nextRecent = [...recent, event.eventId].slice(-RECENT_EVENTS);
    await this.commit(result.state, result.effects, pre, event, nextRecent);
  }

  override async alarm(): Promise<void> {
    if (!(await this.flush())) return;
    const state = await this.load();
    if (!state) return;
    const result = handleWake(state, { flows, now: new Date() });
    await this.commit(result.state, result.effects, []);
    // La alarma pudo haber sido un reintento de la bandeja: si el flujo espera una fecha futura, se reprograma.
    const wakeAt = result.state.run?.wakeAt ? Date.parse(result.state.run.wakeAt) : undefined;
    if (wakeAt !== undefined && wakeAt > Date.now() && (await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(wakeAt);
    }
  }

  /**
   * Respuesta escrita por una persona desde el panel. No altera la derivación.
   * En canales con ventana de 24 h, fuera de ella: WhatsApp solo admite una plantilla (sendTemplate);
   * Instagram y Messenger admiten la etiqueta HUMAN_AGENT hasta los 7 días, si la app la tiene aprobada.
   */
  async humanReply(text: string): Promise<string> {
    await this.flush();
    const state = await this.load();
    if (!state) throw new Error("Contacto sin estado");
    const now = new Date();
    const msg: OutboundMessage = { id: crypto.randomUUID(), text };
    if (!isWindowOpen(state.channel, state.lastInboundAt, now)) {
      const hours = HUMAN_AGENT_HOURS[state.channel];
      const last = state.lastInboundAt ? Date.parse(state.lastInboundAt) : undefined;
      if (hours === undefined || this.env.META_HUMAN_AGENT !== "true" || last === undefined || now.getTime() - last >= hours * 3_600_000) {
        throw new Error(WINDOW_CLOSED);
      }
      msg.humanAgent = true;
    }
    return this.sendHuman(state, msg, msg.humanAgent ? "respuesta_humana_human_agent" : "respuesta_humana");
  }

  /** Envía una plantilla aprobada de WhatsApp. Válido dentro y fuera de la ventana. */
  async sendTemplate(template: TemplateRef): Promise<string> {
    await this.flush();
    const state = await this.load();
    if (!state) throw new Error("Contacto sin estado");
    if (state.channel !== "whatsapp") throw new Error("Las plantillas solo existen en WhatsApp");
    const text = `[plantilla ${template.name}${template.bodyParams?.length ? `: ${template.bodyParams.join(" | ")}` : ""}]`;
    return this.sendHuman(state, { id: crypto.randomUUID(), text, template }, `plantilla_${template.name}`);
  }

  private async sendHuman(state: ContactState, msg: OutboundMessage, action: string): Promise<string> {
    const at = new Date().toISOString();
    const text = msg.text;
    const sealer = await this.sealer();
    await this.persist(state, {
      sql: [
        insertMessage({
          id: msg.id,
          contactId: state.contactId,
          channel: state.channel,
          direction: "out",
          bodyJson: await sealer.seal(JSON.stringify({ text })),
          sentBy: "humano",
          status: "en_cola",
          at,
        }),
        audit("admin", action, state.contactId, null, at),
      ],
      jobs: [{ type: "deliver", channel: state.channel, externalUserId: state.deliverTo ?? state.externalUserId, messages: [msg] }],
    });
    return msg.id;
  }

  /** Devuelve el control al bot. */
  async resume(): Promise<void> {
    await this.flush();
    const state = await this.load();
    if (!state) return;
    const next = resumeBot(state);
    const at = new Date().toISOString();
    await this.persist(next, {
      sql: [...mirrorContact(next, at, await this.sealedFields(next)), audit("admin", "reanudar_bot", next.contactId, null, at)],
      jobs: [],
    });
  }

  async getState(): Promise<ContactState | undefined> {
    return this.load();
  }

  /** Traduce los efectos del motor a bandeja de salida y alarmas, y confirma el paso. */
  private async commit(state: ContactState, effects: Effect[], pre: SqlSpec[], event?: InboundEvent, recent?: string[]) {
    const at = new Date().toISOString();
    const sql = [...pre];
    const jobs: OutboundJob[] = [];
    const outgoing: OutboundMessage[] = [];
    const alarms: AlarmOp[] = [];
    const sealer = await this.sealer();

    for (const e of effects) {
      switch (e.type) {
        case "send": {
          const msg: OutboundMessage = { id: crypto.randomUUID(), text: e.text, quickReplies: e.quickReplies, privateReplyTo: e.privateReplyTo };
          outgoing.push(msg);
          sql.push(
            insertMessage({
              id: msg.id,
              contactId: state.contactId,
              channel: state.channel,
              direction: "out",
              bodyJson: await sealer.seal(JSON.stringify({ text: e.text, quickReplies: e.quickReplies, privateReplyTo: e.privateReplyTo })),
              sentBy: "bot",
              status: "en_cola",
              flowId: e.flowId,
              nodeId: e.node,
              at,
            }),
          );
          break;
        }
        case "comment_reply":
          if (state.channel === "instagram" || state.channel === "messenger") {
            jobs.push({ type: "comment_reply", channel: state.channel, commentId: e.commentId, text: e.text, contactId: state.contactId });
          }
          break;
        case "schedule":
          alarms.push({ type: "set", at: Date.parse(e.at) });
          break;
        case "cancel_schedule":
          alarms.push({ type: "delete" });
          break;
        case "handoff":
          sql.push(audit("bot", `derivacion_${e.priority}`, state.contactId, `${e.reason}${e.note ? `: ${e.note}` : ""}`, at));
          if (this.env.OWNER_TELEGRAM_CHAT_ID) jobs.push({ type: "notify", text: this.handoffNotice(state, e, event) });
          break;
        case "log":
          // Solo ids y descripciones técnicas: nunca el contenido de los mensajes.
          console[e.level === "info" ? "log" : e.level](`[contacto ${state.contactId}] ${e.message}`);
          break;
      }
    }
    if (outgoing.length) {
      jobs.unshift({
        type: "deliver",
        channel: state.channel,
        externalUserId: state.deliverTo ?? state.externalUserId,
        canonicalId: state.externalUserId,
        messages: outgoing,
      });
    }
    sql.push(...mirrorContact(state, at, await this.sealedFields(state)));
    await this.persist(state, { sql, jobs }, alarms, recent);
  }

  private async persist(state: ContactState, outbox: Outbox, alarms: AlarmOp[] = [], recent?: string[]) {
    const entries: Record<string, unknown> = { state, outbox };
    if (recent) entries.recent = recent;
    await this.ctx.storage.put(entries); // atómico
    for (const op of alarms) {
      if (op.type === "set") await this.ctx.storage.setAlarm(op.at);
      else await this.ctx.storage.deleteAlarm();
    }
    await this.flush();
  }

  /** Vacía la bandeja de salida. Devuelve false si quedó pendiente (se reintenta con una alarma). */
  private async flush(): Promise<boolean> {
    const outbox = await this.ctx.storage.get<Outbox>("outbox");
    if (!outbox) return true;
    try {
      if (outbox.sql.length) {
        await this.env.DB.batch(toStatements(this.env.DB, outbox.sql));
        await this.ctx.storage.put("outbox", { sql: [], jobs: outbox.jobs } satisfies Outbox);
      }
      if (outbox.jobs.length) await this.env.OUTBOUND.sendBatch(outbox.jobs.map((body) => ({ body })));
      await this.ctx.storage.delete("outbox");
      return true;
    } catch (err) {
      console.error(`Bandeja de salida pendiente: ${(err as Error).message}`);
      const retryAt = Date.now() + RETRY_FLUSH_MS;
      const current = await this.ctx.storage.getAlarm();
      if (current === null || current > retryAt) await this.ctx.storage.setAlarm(retryAt);
      return false;
    }
  }

  private handoffNotice(state: ContactState, e: Extract<Effect, { type: "handoff" }>, event?: InboundEvent): string {
    const lines = [
      `Derivación ${e.priority === "alta" ? "PRIORITARIA" : "normal"} (${state.channel})`,
      `Contacto: ${state.displayName ?? "sin nombre"} · ${state.contactId}`,
      `Motivo: ${e.note ?? e.reason}`,
    ];
    if (this.env.NOTIFY_INCLUDE_TEXT === "true" && event?.text) lines.push(`Último mensaje: ${event.text.slice(0, 300)}`);
    return lines.join("\n");
  }
}
