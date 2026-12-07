-- 060_instagram_varias_contas.sql
-- Várias contas do Instagram por empresa, com matriz de permissões (07/12/2026): uma empresa com filiais conecta o
-- Instagram de cada unidade e decide, por usuário, quem vê ou gerencia o Direct de cada conta.
--   - instagram_contas perde a unicidade por empresa (continua única por ig_user_id no sistema inteiro), ganha a
--     unidade opcional (espaco_id: as unidades do Banket são os espaços, como nos perfis do Busca) e o desligamento
--     sem apagar (desconectado_em, token NULL): histórico e permissões ficam para quando a conta voltar;
--   - instagram_acessos: matriz usuário × conta, nivel 'ver' (lê as conversas) ou 'gerenciar' (responde, vincula a
--     evento, arquiva). Vale para todos os papéis, inclusive proprietário e administrador (que editam a matriz);
--   - conversas.ig_conta_id = ig_user_id da conta que recebeu o Direct; a conversa passa a ser única por
--     (empresa, conta, contato). Guarda o id do Instagram e não o da linha, para o histórico seguir a conta.
-- Backfill: a conta já conectada dá 'gerenciar' a quem conectou e aos proprietários (o padrão de toda conta nova).
-- Compatibilidade: a versão anterior faz upsert por tenant_id (conectar) e por (tenant_id, ig_contato_id) (Direct);
-- durante a troca do blue-green essas duas operações falham na versão antiga: a conexão pode ser repetida e o evento
-- do Direct fica pendente e é reprocessado pela versão nova (instagram_events.tentativas).

ALTER TABLE instagram_contas DROP CONSTRAINT IF EXISTS instagram_contas_tenant_unico;
ALTER TABLE instagram_contas ADD COLUMN IF NOT EXISTS espaco_id UUID REFERENCES espacos(id) ON DELETE SET NULL;
ALTER TABLE instagram_contas ADD COLUMN IF NOT EXISTS desconectado_em TIMESTAMPTZ;
ALTER TABLE instagram_contas ALTER COLUMN token DROP NOT NULL;

CREATE TABLE IF NOT EXISTS instagram_acessos (
  tenant_id  UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  conta_id   UUID NOT NULL REFERENCES instagram_contas(id) ON DELETE CASCADE,
  usuario_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  nivel      VARCHAR(10) NOT NULL CHECK (nivel IN ('ver', 'gerenciar')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (conta_id, usuario_id)
);
CREATE INDEX IF NOT EXISTS idx_instagram_acessos_usuario ON instagram_acessos (usuario_id);
SELECT aplicar_rls('instagram_acessos');

INSERT INTO instagram_acessos (tenant_id, conta_id, usuario_id, nivel)
SELECT ic.tenant_id, ic.id, tu.usuario_id, 'gerenciar'
  FROM instagram_contas ic
  JOIN tenant_usuarios tu ON tu.tenant_id = ic.tenant_id AND tu.ativo
 WHERE tu.role = 'owner' OR tu.usuario_id = ic.conectado_por
ON CONFLICT DO NOTHING;

ALTER TABLE conversas ADD COLUMN IF NOT EXISTS ig_conta_id VARCHAR(40);
UPDATE conversas c SET ig_conta_id = ic.ig_user_id
  FROM instagram_contas ic
 WHERE c.canal = 'instagram' AND c.ig_conta_id IS NULL AND ic.tenant_id = c.tenant_id;

DROP INDEX IF EXISTS conversas_instagram_contato;
CREATE UNIQUE INDEX IF NOT EXISTS conversas_instagram_conta_contato
  ON conversas (tenant_id, ig_conta_id, ig_contato_id) WHERE canal = 'instagram';
CREATE INDEX IF NOT EXISTS idx_conversas_ig_conta ON conversas (ig_conta_id) WHERE canal = 'instagram';
