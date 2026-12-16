-- Fatura vencida nas Jornadas do Manager (16/12/2026; Matriz A 6.6, achado P0 do status de 16/12): a varredura do
-- agendador (server/jornadasCobranca.ts, varrerFaturasVencidas) avisa a fatura da assinatura em aberto depois do
-- vencimento, antes do rebaixamento para o plano Busca: Pix no dia seguinte ao vencimento, até as 12h; cartão do 3º
-- ao 7º dia de atraso (o 1º dia já tem billing.payment_failed). Não havia e-mail próprio: só a jornada envia.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('billing.payment_overdue_d1', 'live', 'Fatura vencida antes do rebaixamento: Pix até 12h de D+1, cartão do 3º ao 7º dia (só a jornada envia)')
ON CONFLICT (evento) DO NOTHING;
