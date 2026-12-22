-- 076_manager_ro_stripe_eventos.sql
-- Eventos do webhook do Stripe para o card "Integração Stripe" de /infraestrutura no Hwesta Manager (mesmo contrato
-- nos 4 sistemas: Yosp, Banket, Artabri, Embarke). Últimos 30 dias, sem payload (LGPD): só tipo, empresa e situação.

CREATE OR REPLACE VIEW manager_ro.v_stripe_eventos AS
SELECT e.id::text          AS id,
       e.type::text        AS tipo,
       e.livemode          AS livemode,
       e.tenant_id::text   AS conta_id,
       e.received_at       AS recebido_em,
       e.processed_at      AS processado_em,
       e.error::text       AS erro
  FROM stripe_events e
 WHERE e.received_at >= now() - interval '30 days';

COMMENT ON VIEW manager_ro.v_stripe_eventos IS
  'Eventos do webhook do Stripe dos últimos 30 dias (sem payload), para o monitoramento do Manager. Migration 076.';

GRANT SELECT ON manager_ro.v_stripe_eventos TO manager_reader;
