-- Situação da empresa trocada pelo Manager (HCP PATCH /status; lib/hwesta/adapter.ts → server/jornadasCobranca.ts):
-- cancelada → account.closed ("Conta encerrada" e "Reconquista após o encerramento"; dados por 90 dias, política de
-- privacidade item 5); de volta de suspensa ou cancelada → account.reactivated. Nenhum tinha e-mail próprio.
-- Só dados: compatível com a versão anterior do app.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('account.closed', 'live', 'Empresa cancelada pelo Manager (só a jornada envia)'),
  ('account.reactivated', 'live', 'Empresa reativada pelo Manager, de suspensa ou cancelada (só a jornada envia)')
ON CONFLICT (evento) DO NOTHING;
