-- 062_instagram_fluxo_proposta.sql
-- Fluxo de geração de proposta no Direct do Instagram (07/12/2026, entrega B):
--   - instagram_fluxo_config: por conta, as perguntas escolhidas (chave + texto, na ordem), a mensagem de abertura,
--     a de encerramento e a apresentação (a 1ª mensagem automática de cada conversa se identifica como automática);
--   - instagram_fluxos: o fluxo de cada conversa (perguntas congeladas no início, pergunta atual, respostas, tentativas,
--     quem iniciou, evento criado no fim). No máximo um em andamento por conversa;
--   - mensagens.automatica / automacao: mensagem enviada pelo sistema (selo "Automática" no Inbox, contagem do plano);
--   - conversas.ig_apresentou_em: quando a conversa recebeu a apresentação;
--   - eventos.origem aceita 'instagram' (pedido criado pelo fluxo);
--   - recurso de plano instagram_automacao_mes (mensagens automáticas por mês): Profissional 1.000, Prime 5.000,
--     Master e Completo sem limite; Busca e Essencial sem o recurso.
-- Compatível com a versão anterior: tabelas novas, colunas com padrão e um CHECK mais permissivo.

ALTER TABLE eventos DROP CONSTRAINT IF EXISTS eventos_origem_check;
ALTER TABLE eventos ADD CONSTRAINT eventos_origem_check CHECK (origem IN ('manual', 'formulario', 'busca', 'instagram'));

CREATE TABLE IF NOT EXISTS instagram_fluxo_config (
  conta_id        UUID PRIMARY KEY REFERENCES instagram_contas(id) ON DELETE CASCADE,
  tenant_id       UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  perguntas       JSONB NOT NULL DEFAULT '[]'::jsonb,
  mensagem_inicio VARCHAR(1000),
  mensagem_fim    VARCHAR(1000),
  apresentacao    VARCHAR(500),
  atualizado_por  UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
SELECT aplicar_rls('instagram_fluxo_config');

CREATE TABLE IF NOT EXISTS instagram_fluxos (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conversa_id    UUID NOT NULL REFERENCES conversas(id) ON DELETE CASCADE,
  conta_id       UUID REFERENCES instagram_contas(id) ON DELETE SET NULL,
  status         VARCHAR(12) NOT NULL DEFAULT 'em_andamento' CHECK (status IN ('em_andamento', 'concluido', 'cancelado')),
  perguntas      JSONB NOT NULL,
  pergunta_atual VARCHAR(40),
  respostas      JSONB NOT NULL DEFAULT '{}'::jsonb,
  tentativas     SMALLINT NOT NULL DEFAULT 0,
  iniciado_por   VARCHAR(10) NOT NULL CHECK (iniciado_por IN ('ia', 'usuario')),
  usuario_id     UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  evento_id      UUID REFERENCES eventos(id) ON DELETE SET NULL,
  motivo_fim     VARCHAR(200),
  encerrado_em   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_instagram_fluxos_conversa ON instagram_fluxos (conversa_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS instagram_fluxos_um_em_andamento ON instagram_fluxos (conversa_id) WHERE status = 'em_andamento';
SELECT aplicar_rls('instagram_fluxos');

ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS automatica BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS automacao VARCHAR(20);
CREATE INDEX IF NOT EXISTS idx_mensagens_automaticas ON mensagens (tenant_id, created_at) WHERE automatica;

ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_apresentou_em TIMESTAMPTZ;

UPDATE planos SET recursos = recursos || '{"instagram_automacao_mes": 0}'::jsonb WHERE slug IN ('busca', 'essencial');
UPDATE planos SET recursos = recursos || '{"instagram_automacao_mes": 1000}'::jsonb WHERE slug = 'profissional';
UPDATE planos SET recursos = recursos || '{"instagram_automacao_mes": 5000}'::jsonb WHERE slug = 'prime';
UPDATE planos SET recursos = recursos || '{"instagram_automacao_mes": -1}'::jsonb WHERE slug IN ('master', 'completo');
