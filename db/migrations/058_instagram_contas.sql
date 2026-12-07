-- Instagram conectado pela empresa (07/12/2026): login do Instagram (Business Login for Instagram), sem Página do
-- Facebook. Uma conta por empresa; uma conta do Instagram só pode estar em uma empresa (ig_user_id único global).
-- token = token de longa duração (60 dias), cifrado com lib/cripto.ts; o agendador renova antes de vencer.
CREATE TABLE IF NOT EXISTS instagram_contas (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ig_user_id         VARCHAR(40) NOT NULL,          -- id da conta profissional (entry.id nos webhooks)
  ig_app_user_id     VARCHAR(40),                   -- id do usuário devolvido na troca do code
  username           VARCHAR(100),
  nome               VARCHAR(200),
  foto_url           TEXT,
  token              TEXT NOT NULL,
  token_expira_em    TIMESTAMPTZ NOT NULL,
  token_renovado_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  escopos            TEXT[] NOT NULL DEFAULT '{}',
  webhook_ativo      BOOLEAN NOT NULL DEFAULT false,
  ultimo_erro        TEXT,
  conectado_por      UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  conectado_em       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT instagram_contas_tenant_unico UNIQUE (tenant_id),
  CONSTRAINT instagram_contas_ig_user_unico UNIQUE (ig_user_id)
);
CREATE INDEX IF NOT EXISTS instagram_contas_expira ON instagram_contas (token_expira_em);
SELECT aplicar_rls('instagram_contas');
