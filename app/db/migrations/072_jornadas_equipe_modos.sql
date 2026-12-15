-- Repete a 071: em produção a 071 foi aplicada com o arquivo ainda vazio (o build do deploy anterior pegou o arquivo
-- enquanto era escrito) e ficou registrada sem gravar os modos. Idempotente: em banco novo, a 071 já grava e esta só
-- confirma os mesmos valores.
INSERT INTO jornada_modos (evento, modo, observacao) VALUES
  ('team.invite_sent', 'live', 'Convite de usuário (a jornada manda o link; sem o e-mail próprio)'),
  ('manual.user_invite_resend', 'live', 'Convite reenviado (a jornada manda o link novo; sem o e-mail próprio)'),
  ('team.invite_accepted', 'live', 'Convite aceito: solta o lembrete e avisa proprietários e administradores'),
  ('team.role_updated', 'live', 'Papel do membro alterado (só a jornada envia)'),
  ('team.member_suspended', 'live', 'Acesso do membro desativado (só a jornada envia)'),
  ('team.member_removed', 'live', 'Acesso do membro removido (só a jornada envia)')
ON CONFLICT (evento) DO UPDATE SET modo = EXCLUDED.modo, observacao = EXCLUDED.observacao;
