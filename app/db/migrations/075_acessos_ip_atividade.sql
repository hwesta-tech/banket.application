-- IP de origem e atividade por hora, para o Manager Hwesta detectar abuso (gente se passando por cliente para copiar o
-- sistema: volume alto de acesso, muitos IPs, automação). Pedido de 21/12/2026, igual nos 4 sistemas.
--
--   usuarios.cadastro_ip / cadastro_user_agent   de onde a pessoa criou o acesso (cadastro, Google, convite, reivindicação)
--   tenants.cadastro_ip / cadastro_user_agent    de onde a empresa foi cadastrada (cadastro complementar) ou assumida
--                                                (reivindicação de perfil importado do Busca)
--   acessos_login                                cada sessão aberta (senha, link, Google, confirmação, convite, reivindicação)
--   atividade_hora                               requisições autenticadas por usuário × empresa × hora (lib/atividade.ts)
--
-- O IP vem de lib/origemAcesso.ts: X-Real-IP do Nginx (IP real do visitante: o vhost troca o IP do Cloudflare pelo
-- CF-Connecting-IP), nunca o primeiro item do X-Forwarded-For. Colunas e tabelas novas e nulas: a versão anterior do
-- código as ignora (blue-green). Nenhuma view existente muda.

ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS cadastro_ip INET;
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS cadastro_user_agent TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS cadastro_ip INET;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS cadastro_user_agent TEXT;

CREATE TABLE IF NOT EXISTS acessos_login (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id  UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  -- Nulo quando a sessão aberta é a do cadastro complementar (conta ainda sem empresa)
  tenant_id   UUID REFERENCES tenants(id) ON DELETE CASCADE,
  metodo      TEXT NOT NULL CHECK (metodo IN ('senha', 'link', 'google', 'verificacao', 'convite', 'reivindicacao')),
  ip          INET,
  user_agent  TEXT,
  em          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_acessos_login_em ON acessos_login (em);
CREATE INDEX IF NOT EXISTS idx_acessos_login_usuario ON acessos_login (usuario_id, em);
CREATE INDEX IF NOT EXISTS idx_acessos_login_tenant ON acessos_login (tenant_id, em);

CREATE TABLE IF NOT EXISTS atividade_hora (
  tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id   UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  hora         TIMESTAMPTZ NOT NULL,
  requisicoes  INTEGER NOT NULL DEFAULT 0,
  exportacoes  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, usuario_id, hora)
);
CREATE INDEX IF NOT EXISTS idx_atividade_hora_hora ON atividade_hora (hora);

-- Só a conexão de sistema grava e lê (como acessos_dia): RLS forçado e nenhuma política
ALTER TABLE acessos_login ENABLE ROW LEVEL SECURITY;
ALTER TABLE acessos_login FORCE ROW LEVEL SECURITY;
ALTER TABLE atividade_hora ENABLE ROW LEVEL SECURITY;
ALTER TABLE atividade_hora FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------------------------
-- v_acessos_ip: o cadastro de cada conta (sempre, mesmo sem IP: contas antigas e importadas) + cada sessão aberta com
-- IP nos últimos 90 dias. tipo = cadastro | login (o Banket não tem app móvel: 'app' não aparece).
-- No cadastro, user_id/email são do primeiro proprietário; o IP é o do cadastro da empresa e, sem ele, o de quando o
-- proprietário criou o acesso (perfis importados do Busca e assumidos antes desta migration).
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE VIEW manager_ro.v_acessos_ip AS
SELECT t.id::text AS conta_id,
       d.usuario_id::text AS user_id,
       d.email::text AS email,
       'cadastro'::text AS tipo,
       t.created_at AT TIME ZONE 'UTC' AS em,
       coalesce(t.cadastro_ip, d.cadastro_ip) AS ip,
       CASE WHEN t.cadastro_ip IS NOT NULL THEN t.cadastro_user_agent ELSE d.cadastro_user_agent END AS user_agent
  FROM tenants t
  LEFT JOIN LATERAL (
    SELECT tu.usuario_id, u.email, u.cadastro_ip, u.cadastro_user_agent
      FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id
     WHERE tu.tenant_id = t.id AND tu.role = 'owner'
     ORDER BY tu.created_at
     LIMIT 1
  ) d ON true
UNION ALL
SELECT l.tenant_id::text,
       l.usuario_id::text,
       u.email::text,
       'login'::text,
       l.em,
       l.ip,
       l.user_agent
  FROM acessos_login l
  JOIN usuarios u ON u.id = l.usuario_id
 WHERE l.tenant_id IS NOT NULL
   AND l.ip IS NOT NULL
   AND l.em > now() - interval '90 days';

-- ---------------------------------------------------------------------------------------------------------------
-- v_atividade_hora: últimos 7 dias. O Banket não tem tabela de auditoria: eventos = requisições autenticadas ao app
-- (páginas, ações e APIs; sem arquivos enviados e sem a consulta de 0,5 s do Inbox ao vivo) e exportacoes = CSVs
-- (eventos, financeiro, respostas de formulário, lista de compras), PDFs (proposta, documento, lista de compras) e o
-- contexto da IA baixados. Contagem desde a publicação desta migration.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE VIEW manager_ro.v_atividade_hora AS
SELECT a.tenant_id::text AS conta_id,
       a.usuario_id::text AS user_id,
       a.hora,
       a.requisicoes::bigint AS eventos,
       a.exportacoes::bigint AS exportacoes
  FROM atividade_hora a
 WHERE a.hora > now() - interval '7 days';

GRANT SELECT ON manager_ro.v_acessos_ip, manager_ro.v_atividade_hora TO manager_reader;
