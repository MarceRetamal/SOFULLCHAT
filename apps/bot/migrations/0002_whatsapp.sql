-- Fase 1: WhatsApp.
-- handle: dato de contacto del canal (teléfono en WhatsApp), cifrado como el resto de los datos personales.
ALTER TABLE contact_identities ADD COLUMN handle TEXT;
-- delivery_status: sent, delivered, read o failed, según los webhooks de estado de WhatsApp.
ALTER TABLE messages ADD COLUMN delivery_status TEXT;
CREATE INDEX idx_messages_external ON messages(external_message_id) WHERE external_message_id IS NOT NULL;
