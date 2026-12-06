import type { Channel } from "@sofullchat/core";
import type { ContactState } from "@sofullchat/flow-runtime";

/** Acceso a D1. Todas las consultas usan parámetros; nunca concatenación. */

/** Sentencia serializable: se guarda en la bandeja de salida del Durable Object hasta que D1 la confirma. */
export interface SqlSpec {
  sql: string;
  params: (string | number | null)[];
}

const q = (sql: string, ...params: (string | number | null | undefined)[]): SqlSpec => ({
  sql,
  params: params.map((p) => (p === undefined ? null : p)),
});

export function toStatements(db: D1Database, specs: SqlSpec[]): D1PreparedStatement[] {
  return specs.map((s) => db.prepare(s.sql).bind(...s.params));
}

export function logEvent(eventId: string, channel: Channel, at: string): SqlSpec {
  return q("INSERT OR IGNORE INTO events_inbox (event_id, channel, received_at) VALUES (?, ?, ?)", eventId, channel, at);
}

/** Devuelve el contacto del canal o lo crea. */
export async function ensureContact(
  db: D1Database,
  channel: Channel,
  externalId: string,
  displayName: string | undefined,
  at: string,
): Promise<string> {
  const found = await db
    .prepare("SELECT contact_id FROM contact_identities WHERE channel = ? AND external_id = ?")
    .bind(channel, externalId)
    .first<{ contact_id: string }>();
  if (found) return found.contact_id;
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO contacts (id, display_name, created_at, last_seen_at) VALUES (?, ?, ?, ?)").bind(id, displayName ?? null, at, at),
    db
      .prepare("INSERT OR IGNORE INTO contact_identities (contact_id, channel, external_id, last_inbound_at) VALUES (?, ?, ?, ?)")
      .bind(id, channel, externalId, at),
  ]);
  // Si otro proceso creó la identidad en paralelo, gana la existente.
  const winner = await db
    .prepare("SELECT contact_id FROM contact_identities WHERE channel = ? AND external_id = ?")
    .bind(channel, externalId)
    .first<{ contact_id: string }>();
  return winner?.contact_id ?? id;
}

export interface MessageRow {
  id: string;
  contactId: string;
  channel: Channel;
  direction: "in" | "out";
  /** JSON del cuerpo, ya cifrado si hay clave. */
  bodyJson: string;
  sentBy: "contacto" | "bot" | "humano" | "sistema";
  status: "recibido" | "en_cola" | "enviado" | "fallido";
  flowId?: string;
  nodeId?: string;
  externalMessageId?: string;
  at: string;
}

export function insertMessage(m: MessageRow): SqlSpec {
  return q(
    `INSERT OR IGNORE INTO messages (id, contact_id, channel, direction, body_json, external_message_id, flow_id, node_id, sent_by, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    m.id,
    m.contactId,
    m.channel,
    m.direction,
    m.bodyJson,
    m.externalMessageId,
    m.flowId,
    m.nodeId,
    m.sentBy,
    m.status,
    m.at,
  );
}

/** Refleja en D1 el estado del Durable Object: campos, etiquetas, derivación y baja. */
/** `fields`: valores de los campos ya cifrados (misma clave que en el estado). */
export function mirrorContact(s: ContactState, at: string, fields: Record<string, string>): SqlSpec[] {
  const specs: SqlSpec[] = [
    q(
      `UPDATE contacts SET display_name = COALESCE(?, display_name), last_seen_at = ?, status = ?,
         handoff_priority = ?, handoff_since = ?, handoff_note = ? WHERE id = ?`,
      s.displayName,
      s.lastInboundAt ?? at,
      s.optedOut ? "baja" : "activo",
      s.handoff?.priority,
      s.handoff?.since,
      s.handoff?.note,
      s.contactId,
    ),
    q("UPDATE contact_identities SET last_inbound_at = ? WHERE channel = ? AND external_id = ?", s.lastInboundAt, s.channel, s.externalUserId),
    q("DELETE FROM contact_fields WHERE contact_id = ?", s.contactId),
    q("DELETE FROM contact_tags WHERE contact_id = ?", s.contactId),
  ];
  for (const [k, v] of Object.entries(fields)) {
    specs.push(q("INSERT INTO contact_fields (contact_id, key, value, updated_at) VALUES (?, ?, ?, ?)", s.contactId, k, v, at));
  }
  for (const t of s.tags) {
    specs.push(q("INSERT INTO contact_tags (contact_id, tag, added_at) VALUES (?, ?, ?)", s.contactId, t, at));
  }
  return specs;
}

export function audit(actor: string, action: string, contactId: string | null, detail: string | null, at: string): SqlSpec {
  return q("INSERT INTO audit_log (actor, action, contact_id, detail, at) VALUES (?, ?, ?, ?, ?)", actor, action, contactId, detail, at);
}

export function setHandle(channel: Channel, externalId: string, sealedHandle: string): SqlSpec {
  return q("UPDATE contact_identities SET handle = ? WHERE channel = ? AND external_id = ?", sealedHandle, channel, externalId);
}

export async function identityOf(db: D1Database, contactId: string) {
  return db
    .prepare("SELECT channel, external_id FROM contact_identities WHERE contact_id = ? ORDER BY last_inbound_at DESC LIMIT 1")
    .bind(contactId)
    .first<{ channel: Channel; external_id: string }>();
}
