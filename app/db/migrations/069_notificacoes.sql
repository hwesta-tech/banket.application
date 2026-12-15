-- Sino de notificações (15/12/2026): avisos dentro do Banket, por pessoa e empresa. Hoje a fonte são as Jornadas do
-- Manager Hwesta (passos in-app, evento HCP cr.notification; server/notificacoes.ts), como no Yosp e no Artabri.
-- O e-mail continua sendo passo da própria jornada: aqui é só o sino.
-- Só objetos novos: compatível com a versão anterior do app.
-- Down (manual): DROP TABLE notificacoes;

CREATE TABLE notificacoes (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  usuario_id  UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  -- conta (plano, cobrança, situação da conta) · suporte · aviso (dicas, novidades, pesquisas)
  tipo        VARCHAR(20) NOT NULL DEFAULT 'aviso' CHECK (tipo IN ('conta', 'suporte', 'aviso')),
  titulo      VARCHAR(200) NOT NULL,
  mensagem    VARCHAR(500),
  -- só caminho interno do app (o link de fora não entra)
  link        VARCHAR(500) CHECK (link IS NULL OR (link LIKE '/%' AND link NOT LIKE '//%')),
  -- idempotência: o mesmo aviso (execução da jornada + título) não aparece duas vezes para a pessoa
  chave       VARCHAR(160) NOT NULL,
  lida_em     TIMESTAMP,
  created_at  TIMESTAMP NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, usuario_id, chave)
);
CREATE INDEX notificacoes_usuario_idx ON notificacoes (tenant_id, usuario_id, created_at DESC);
CREATE INDEX notificacoes_nao_lidas_idx ON notificacoes (tenant_id, usuario_id) WHERE lida_em IS NULL;
SELECT aplicar_rls('notificacoes');
