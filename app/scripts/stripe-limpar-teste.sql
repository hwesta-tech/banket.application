-- Virada do Stripe para produção (DEPLOY.md, "Stripe: virada para produção", passo 5).
-- Apaga o que veio da sandbox: ids de teste (cus_/sub_/in_) não existem no modo live e quebram a reconciliação.
-- Histórico do plano (tenant_plano_historico) e dedup dos e-mails (plano_avisos) ficam: são registro, não estado.
-- Rodar com dump antes:  docker exec -i banket-postgres-1 psql -U banket_user -d banket_db -v ON_ERROR_STOP=1 < scripts/stripe-limpar-teste.sql
BEGIN;

-- Eventos do webhook recebidos da sandbox
DELETE FROM stripe_events WHERE livemode = false;

-- Faturas espelhadas da sandbox (todas: até a virada só havia sandbox)
DELETE FROM assinatura_faturas;

-- Espelho da assinatura nas empresas. O plano atual (plano_id) fica: sem assinatura nem teste, a empresa vira
-- "manual" (lib/planos/cobranca.ts) e nada acontece sozinho; pode assinar de novo pelo app.
UPDATE tenants
   SET stripe_customer_id = NULL, stripe_assinatura_id = NULL, stripe_assinatura_status = NULL,
       cobranca_intervalo = NULL, forma_pagamento = NULL, cartao_bandeira = NULL, cartao_final = NULL,
       cartao_validade = NULL, periodo_fim = NULL, cancelar_no_fim = false, cancelar_em = NULL,
       cancelamento_motivo = NULL, plano_pendente_id = NULL
 WHERE stripe_customer_id IS NOT NULL OR stripe_assinatura_id IS NOT NULL OR plano_pendente_id IS NOT NULL;

SELECT 'empresas com Stripe' AS conferencia, count(*) FROM tenants WHERE stripe_customer_id IS NOT NULL
UNION ALL SELECT 'faturas', count(*) FROM assinatura_faturas
UNION ALL SELECT 'eventos de teste', count(*) FROM stripe_events WHERE livemode = false;

COMMIT;
