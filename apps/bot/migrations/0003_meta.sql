-- Fase 2: Instagram y Messenger.
-- Facebook identifica a quien comenta con un id distinto del que usa en Messenger. Cuando la respuesta
-- privada se entrega, la API devuelve el id de Messenger: se guarda como alias del contacto original
-- para que su respuesta continúe la misma conversación.
CREATE TABLE identity_aliases (
  channel     TEXT NOT NULL,
  alias_id    TEXT NOT NULL,
  external_id TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (channel, alias_id)
);
