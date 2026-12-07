-- 063_instagram_atendimento_automatico.sql
-- Atendimento automático no Direct do Instagram (07/12/2026, entrega C):
--   - instagram_atendimento_situacoes: por conta, as situações que a IA responde sozinha (liga/desliga) e a abordagem
--     de cada uma (o que dizer). Situação sem linha = desligada, com a abordagem sugerida;
--   - instagram_atendimento_log: cada decisão do atendimento (situação reconhecida, confiança, resposta, se foi enviada
--     e o motivo quando não foi), para a equipe conferir na aba da conta;
--   - mensagens.automacao_detalhe: a situação respondida (selo "Automática · <situação>" no Inbox).
-- Compatível com a versão anterior: tabelas e coluna novas.

CREATE TABLE IF NOT EXISTS instagram_atendimento_situacoes (
  conta_id       UUID NOT NULL REFERENCES instagram_contas(id) ON DELETE CASCADE,
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  situacao       VARCHAR(40) NOT NULL,
  ativo          BOOLEAN NOT NULL DEFAULT false,
  abordagem      VARCHAR(2000) NOT NULL,
  atualizado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conta_id, situacao)
);
SELECT aplicar_rls('instagram_atendimento_situacoes');

CREATE TABLE IF NOT EXISTS instagram_atendimento_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id UUID NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  conta_id    UUID REFERENCES instagram_contas(id) ON DELETE SET NULL,
  mensagem_id UUID REFERENCES mensagens(id) ON DELETE SET NULL,
  situacao    VARCHAR(40),
  confianca   NUMERIC(4,3),
  resposta    TEXT,
  enviada     BOOLEAN NOT NULL DEFAULT false,
  motivo      VARCHAR(40),
  modelo      VARCHAR(60),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_instagram_atendimento_log_conversa ON instagram_atendimento_log (conversa_id, created_at);
CREATE INDEX IF NOT EXISTS idx_instagram_atendimento_log_conta ON instagram_atendimento_log (conta_id, created_at DESC);
SELECT aplicar_rls('instagram_atendimento_log');

ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS automacao_detalhe VARCHAR(40);
