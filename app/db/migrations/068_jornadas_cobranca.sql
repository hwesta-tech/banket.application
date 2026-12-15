-- Cobrança nas Jornadas do Manager (15/12/2026; Matriz A, grupos 5, 6 e 7): teste grátis, assinatura do Stripe,
-- faturas e rebaixamento para o plano Busca viram eventos (server/jornadasCobranca.ts, server/planos.ts,
-- server/assinatura.ts). Em 'live' só a jornada envia: os e-mails próprios do teste (D-7, D-1 e fim) e da
-- cobrança (assinatura confirmada, pagamento recusado, fatura Pix, cancelamento agendado, rebaixamentos) deixam de
-- sair. Os demais eventos não tinham e-mail próprio. O aviso do último dia do teste (D0) não tem evento na Matriz A e
-- continua com o e-mail do Banket. Voltar um evento ao e-mail do Banket: modo 'off'.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('billing.trial_milestone7', 'live', 'Teste: faltam 7 dias (antes: e-mail próprio d7)'),
  ('billing.trial_milestone1', 'live', 'Teste: falta 1 dia (antes: e-mail próprio d1)'),
  ('billing.trial_expired', 'live', 'Teste encerrado sem plano, empresa de volta ao plano Busca (antes: e-mail próprio fim)'),
  ('billing.subscription_activated', 'live', 'Primeiro pagamento da assinatura (antes: e-mail próprio ativada)'),
  ('billing.payment_failed', 'live', 'Cartão recusado na 1ª tentativa (antes: e-mail próprio pagamento_falhou)'),
  ('billing.invoice_generated', 'live', 'Fatura Pix disponível (antes: e-mail próprio fatura_pix)'),
  ('billing.subscription_cancelled', 'live', 'Cancelamento agendado para o fim do período (antes: e-mail próprio cancelamento_agendado)'),
  ('plan.downgraded_to_free', 'live', 'Rebaixamento por fatura não paga, assinatura encerrada ou estorno (antes: e-mails próprios rebaixada_*)'),
  ('billing.subscription_reactivated', 'live', 'Cancelamento desfeito (só a jornada envia)'),
  ('billing.payment_succeeded', 'live', 'Pagamentos depois do primeiro (só a jornada envia)'),
  ('billing.payment_action_required', 'live', '3D Secure pedido pelo banco (só a jornada envia)'),
  ('billing.renewal_upcoming', 'live', 'Renovação próxima no cartão, invoice.upcoming do Stripe (só a jornada envia)'),
  ('billing.refund_issued', 'live', 'Reembolso total ou parcial (só a jornada envia)'),
  ('billing.payment_method_updated', 'live', 'Forma de pagamento trocada na mesma assinatura (só a jornada envia)'),
  ('billing.card_expiring', 'live', 'Cartão da assinatura vence em até 30 dias (só a jornada envia)'),
  ('billing.invoice_due_soon', 'live', 'Fatura Pix vence amanhã (só a jornada envia)'),
  ('plan.changed', 'live', 'Troca de plano com assinatura (só a jornada envia)')
ON CONFLICT (evento) DO NOTHING;
