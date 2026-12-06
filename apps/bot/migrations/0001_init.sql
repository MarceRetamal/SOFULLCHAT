-- Esquema inicial de SOFULLCHAT (Fase 0).
-- El estado vivo de cada conversación está en su Durable Object; D1 es el registro consultable.

CREATE TABLE contacts (
  id               TEXT PRIMARY KEY,
  display_name     TEXT,
  created_at       TEXT NOT NULL,
  last_seen_at     TEXT,
  status           TEXT NOT NULL DEFAULT 'activo' CHECK (status IN ('activo', 'baja', 'bloqueado')),
  handoff_priority TEXT CHECK (handoff_priority IN ('normal', 'alta')),
  handoff_since    TEXT,
  handoff_note     TEXT
);
CREATE INDEX idx_contacts_handoff ON contacts(handoff_since) WHERE handoff_since IS NOT NULL;

CREATE TABLE contact_identities (
  contact_id      TEXT NOT NULL REFERENCES contacts(id),
  channel         TEXT NOT NULL,
  external_id     TEXT NOT NULL,
  last_inbound_at TEXT,
  PRIMARY KEY (channel, external_id)
);
CREATE INDEX idx_identities_contact ON contact_identities(contact_id);

CREATE TABLE contact_fields (
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (contact_id, key)
);

CREATE TABLE contact_tags (
  contact_id TEXT NOT NULL REFERENCES contacts(id),
  tag        TEXT NOT NULL,
  added_at   TEXT NOT NULL,
  PRIMARY KEY (contact_id, tag)
);

-- rowid implícito: cursor de lectura del chat web.
CREATE TABLE messages (
  id                  TEXT PRIMARY KEY,
  contact_id          TEXT NOT NULL REFERENCES contacts(id),
  channel             TEXT NOT NULL,
  direction           TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  body_json           TEXT NOT NULL,
  external_message_id TEXT,
  flow_id             TEXT,
  node_id             TEXT,
  sent_by             TEXT NOT NULL CHECK (sent_by IN ('contacto', 'bot', 'humano', 'sistema')),
  status              TEXT NOT NULL CHECK (status IN ('recibido', 'en_cola', 'enviado', 'fallido')),
  error               TEXT,
  created_at          TEXT NOT NULL
);
CREATE INDEX idx_messages_contact ON messages(contact_id, created_at);

-- Idempotencia: cada webhook se procesa una sola vez aunque la plataforma lo reintente.
CREATE TABLE events_inbox (
  event_id    TEXT PRIMARY KEY,
  channel     TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX idx_events_received ON events_inbox(received_at);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  contact_id TEXT,
  detail     TEXT,
  at         TEXT NOT NULL
);
