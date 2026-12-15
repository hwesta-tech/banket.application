-- Convite cancelado ou substituído por um convite novo ao mesmo e-mail (server/jornadasEquipe.ts): o evento
-- team.invite_cancelled leva o id do convite e só tira o convidado do lembrete de convite no Manager, que mandaria o
-- link que deixou de valer. Não há mensagem nem e-mail próprio. Só dados: a versão anterior do app não lê este modo.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('team.invite_cancelled', 'live', 'Convite cancelado ou substituído: só encerra o lembrete do convite (sem mensagem)')
ON CONFLICT (evento) DO UPDATE SET modo = EXCLUDED.modo, observacao = EXCLUDED.observacao;
