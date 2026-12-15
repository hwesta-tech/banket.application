-- Jornadas do Manager Hwesta (15/12/2026): o Banket avisa o que aconteceu, para quem e com quais dados; texto, canal
-- e ordem ficam na jornada editada no Manager (INTEGRACAO_JORNADAS.md no Manager). Mesmo modelo do Embarke (0012) e
-- do Yosp: fila no banco, envio fora da transação do fato, id estável por evento (o Manager não dispara duas vezes o
-- mesmo id). Código: src/lib/hwesta/jornadas.ts.
--
--   jornada_modos  modo de cada evento, trocado sem deploy:
--                    off    só o Banket envia (nada vai para o Manager); evento sem linha aqui vale off
--                    mirror o Banket envia o próprio e-mail e avisa o Manager (jornada em rascunho: só registra)
--                    live   só a jornada do Manager envia; o Banket deixa de mandar o e-mail próprio
--   jornada_saida  fila de saída para /api/public/cr/events (automáticos) e /api/public/cr/manual (manual.*)
--
-- Tabelas globais de sistema (como stripe_events e acessos_dia): RLS forçado e nenhuma política, só a conexão de
-- sistema lê e grava. O corpo leva links com token de uso único enquanto está pendente; ao terminar (enviado ou
-- falhou), o app troca os tokens por "[removido]".
-- Tabelas novas: a versão anterior do código as ignora (blue-green).
--
-- Down (o runner não aplica):
--   DROP TABLE jornada_saida, jornada_modos;

CREATE TABLE IF NOT EXISTS jornada_modos (
  evento        TEXT PRIMARY KEY CHECK (evento ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  modo          TEXT NOT NULL DEFAULT 'mirror' CHECK (modo IN ('off', 'mirror', 'live')),
  observacao    TEXT,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE jornada_modos ENABLE ROW LEVEL SECURITY;
ALTER TABLE jornada_modos FORCE ROW LEVEL SECURITY;

-- Onde o Banket já manda e-mail próprio, começa em mirror (as jornadas ficam em rascunho no Manager até a virada);
-- sem e-mail próprio, live (só a jornada envia; sem jornada ativa, o Manager só registra).
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('account.created', 'mirror', 'Cadastro self-service: e-mail com o link de confirmação (24 h)'),
  ('manual.signup_confirmation_resend', 'mirror', 'Reenvio do link de confirmação pela tela "Confirme seu e-mail"'),
  ('auth.signup_existing_email', 'live', 'Cadastro com e-mail que já tem conta confirmada (a tela mostra o erro; sem e-mail próprio)'),
  ('account.activated', 'live', 'Empresa criada no cadastro complementar ou perfil do Busca assumido (sem e-mail próprio)'),
  ('onboarding.trial_started', 'mirror', 'Início do teste grátis de um plano pago: e-mail "Seu teste grátis começou"'),
  ('auth.password_reset_requested', 'mirror', 'Pedido de redefinição de senha: e-mail com o link (1 h)'),
  ('auth.magic_link_requested', 'mirror', 'Pedido de link de acesso sem senha: e-mail com o link (15 min)'),
  ('auth.password_changed', 'live', 'Senha trocada em Minha conta ou redefinida pelo link (sem e-mail próprio)'),
  ('auth.password_setup_requested', 'mirror', 'Reivindicação do Busca aprovada: e-mail com o link para criar o acesso (72 h)'),
  ('session.login', 'live', 'Primeiro acesso do dia do usuário à empresa (sem e-mail próprio)')
ON CONFLICT (evento) DO NOTHING;

CREATE TABLE IF NOT EXISTS jornada_saida (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- id enviado ao Manager (idempotência lá): o id estável que o app escolheu (ex.: login:<usuário>:<dia>) ou este uuid
  id_evento   TEXT NOT NULL UNIQUE CHECK (length(id_evento) BETWEEN 1 AND 120),
  evento      TEXT NOT NULL,
  destino     TEXT NOT NULL CHECK (destino IN ('events', 'manual')),
  corpo       JSONB NOT NULL CHECK (jsonb_typeof(corpo) = 'object'),
  tenant_id   UUID REFERENCES tenants(id) ON DELETE SET NULL,
  situacao    TEXT NOT NULL DEFAULT 'pendente' CHECK (situacao IN ('pendente', 'enviado', 'falhou')),
  tentativas  INTEGER NOT NULL DEFAULT 0,
  proxima_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_http INTEGER,
  erro        TEXT,
  resposta    JSONB,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now(),
  enviado_em  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_jornada_saida_pendentes ON jornada_saida (proxima_em) WHERE situacao = 'pendente';
CREATE INDEX IF NOT EXISTS idx_jornada_saida_tenant ON jornada_saida (tenant_id, criado_em) WHERE tenant_id IS NOT NULL;
ALTER TABLE jornada_saida ENABLE ROW LEVEL SECURITY;
ALTER TABLE jornada_saida FORCE ROW LEVEL SECURITY;
