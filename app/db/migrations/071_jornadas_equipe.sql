-- Equipe da empresa nas Jornadas do Manager (server/jornadasEquipe.ts): convite enviado e reenviado (o e-mail próprio
-- do convite deixa de sair; a jornada manda o link), convite aceito, papel alterado, acesso desativado e removido (estes
-- não tinham e-mail próprio). Só dados: a versão anterior do app não lê estes modos.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('team.invite_sent', 'live', 'Convite de usuário (a jornada manda o link; sem o e-mail próprio)'),
  ('manual.user_invite_resend', 'live', 'Convite reenviado (a jornada manda o link novo; sem o e-mail próprio)'),
  ('team.invite_accepted', 'live', 'Convite aceito: solta o lembrete e avisa proprietários e administradores'),
  ('team.role_updated', 'live', 'Papel do membro alterado (só a jornada envia)'),
  ('team.member_suspended', 'live', 'Acesso do membro desativado (só a jornada envia)'),
  ('team.member_removed', 'live', 'Acesso do membro removido (só a jornada envia)')
ON CONFLICT (evento) DO UPDATE SET modo = EXCLUDED.modo, observacao = EXCLUDED.observacao;
