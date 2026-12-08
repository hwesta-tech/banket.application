-- Eventos do webhook do Instagram (Meta), 07/12/2026: guardados brutos e sem duplicar, até o Inbox das negociações
-- passar a ler o Direct. RLS forçado sem política = só a conexão de sistema (mesmo padrão de whatsapp_events).
CREATE TABLE IF NOT EXISTS instagram_events (
  id            VARCHAR(200) PRIMARY KEY,
  payload       JSONB NOT NULL,
  received_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at  TIMESTAMP
);
CREATE INDEX IF NOT EXISTS instagram_events_pendentes ON instagram_events (received_at) WHERE processed_at IS NULL;
ALTER TABLE instagram_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE instagram_events FORCE ROW LEVEL SECURITY;
