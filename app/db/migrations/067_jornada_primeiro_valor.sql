-- Marco de valor da empresa (15/12/2026): a primeira proposta enviada a um cliente vira onboarding.first_value
-- (jornada 4.2 do Manager, e fim da espera dos primeiros passos 4.1). A varredura do agendador (server/jornadas.ts,
-- varrerPrimeiroValor) grava um por empresa, com id estável. Sem e-mail próprio: só a jornada envia.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('onboarding.first_value', 'live', 'Marco de valor: primeira proposta enviada a um cliente (só a jornada envia)')
ON CONFLICT (evento) DO NOTHING;
