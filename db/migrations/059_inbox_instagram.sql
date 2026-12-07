-- 059_inbox_instagram.sql
-- Direct do Instagram no Inbox (07/12/2026):
--   - conversas.canal ('email' | 'instagram'); conversa do Instagram = uma por pessoa (ig_contato_id, o IGSID de quem
--     escreveu para a conta da empresa) e pode existir SEM evento: evento_id passa a aceitar NULL só no Instagram
--     (CHECK); "Criar pedido" / "Vincular a um evento" preenchem depois;
--   - dados do contato (nome, @, foto) e o momento da última mensagem do cliente (janela de 24 h / 7 dias da Meta);
--   - mensagens.ig_mid (id da mensagem no Instagram, único: o eco do que a empresa envia não duplica);
--   - instagram_events ganha error/tentativas para o reprocessamento pelo agendador;
--   - excluir um evento não apaga a conversa do Instagram ligada a ele: ela volta a ficar sem evento (trigger).
-- Compatível com a versão anterior: o código antigo lista conversas com JOIN em eventos, então as do Instagram sem
-- evento simplesmente não aparecem nele; as de e-mail continuam com evento obrigatório pelo CHECK.

ALTER TABLE conversas ADD COLUMN IF NOT EXISTS canal VARCHAR(12) NOT NULL DEFAULT 'email';
DO $$ BEGIN
  ALTER TABLE conversas ADD CONSTRAINT conversas_canal_check CHECK (canal IN ('email', 'instagram'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE conversas ALTER COLUMN evento_id DROP NOT NULL;
DO $$ BEGIN
  ALTER TABLE conversas ADD CONSTRAINT conversas_evento_por_canal CHECK (canal = 'instagram' OR evento_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_contato_id VARCHAR(64);
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_username VARCHAR(100);
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_nome VARCHAR(200);
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_foto_url TEXT;
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_perfil_em TIMESTAMPTZ;
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_ultima_entrada_em TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS conversas_instagram_contato
  ON conversas (tenant_id, ig_contato_id) WHERE canal = 'instagram';

ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS ig_mid VARCHAR(400);
CREATE UNIQUE INDEX IF NOT EXISTS mensagens_ig_mid_unique ON mensagens (ig_mid) WHERE ig_mid IS NOT NULL;

ALTER TABLE instagram_events ADD COLUMN IF NOT EXISTS error TEXT;
ALTER TABLE instagram_events ADD COLUMN IF NOT EXISTS tentativas INTEGER NOT NULL DEFAULT 0;

-- Evento excluído: a conversa do Instagram fica sem evento em vez de sumir com o CASCADE
CREATE OR REPLACE FUNCTION conversas_instagram_soltar_evento() RETURNS trigger AS $$
BEGIN
  UPDATE conversas SET evento_id = NULL, updated_at = now() WHERE evento_id = OLD.id AND canal = 'instagram';
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS eventos_soltar_conversas_instagram ON eventos;
CREATE TRIGGER eventos_soltar_conversas_instagram
  BEFORE DELETE ON eventos FOR EACH ROW EXECUTE FUNCTION conversas_instagram_soltar_evento();
