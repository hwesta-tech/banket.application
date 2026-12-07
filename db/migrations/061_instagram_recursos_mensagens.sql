-- 061_instagram_recursos_mensagens.sql
-- Recursos por conta do Instagram (07/12/2026): três chaves que o proprietário/admin liga em Configurações ›
-- Integrações; cada uma ligada vira um card na aba da conta.
--   - mensagens_prontas_ativo: mensagens pré-definidas (inseridas pelo usuário na resposta do Inbox);
--   - fluxo_proposta_ativo: perguntas que geram o pedido (próxima entrega);
--   - atendimento_automatico_ativo: respostas automáticas por IA (próxima entrega).
-- instagram_mensagens_prontas: mensagens de cada conta (título, texto até 1.000 caracteres, ordem, ativa).
-- Compatível com a versão anterior: só colunas com padrão e tabela nova.

ALTER TABLE instagram_contas ADD COLUMN IF NOT EXISTS mensagens_prontas_ativo BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE instagram_contas ADD COLUMN IF NOT EXISTS fluxo_proposta_ativo BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE instagram_contas ADD COLUMN IF NOT EXISTS atendimento_automatico_ativo BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS instagram_mensagens_prontas (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conta_id   UUID NOT NULL REFERENCES instagram_contas(id) ON DELETE CASCADE,
  titulo     VARCHAR(80) NOT NULL,
  texto      VARCHAR(1000) NOT NULL,
  ordem      INTEGER NOT NULL DEFAULT 0,
  ativo      BOOLEAN NOT NULL DEFAULT true,
  criado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_instagram_mensagens_prontas_conta ON instagram_mensagens_prontas (conta_id, ordem);
CREATE UNIQUE INDEX IF NOT EXISTS instagram_mensagens_prontas_titulo ON instagram_mensagens_prontas (conta_id, lower(titulo));
SELECT aplicar_rls('instagram_mensagens_prontas');
