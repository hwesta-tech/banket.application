// Equipe da empresa nas Jornadas do Manager Hwesta (Matriz A, grupo 3), no modelo da Yosp:
//
//   convite enviado        team.invite_sent             contato = convidado; o lembrete (3.3) espera o aceite
//   convite reenviado      manual.user_invite_resend    ação manual: o link novo substitui o anterior
//   convite aceito         team.invite_accepted         contato = convidado (solta o lembrete); aviso aos
//                                                       proprietários e administradores (recipients owner/admin)
//   papel alterado         team.role_updated            membro ativo cujo papel mudou
//   acesso desativado      team.member_suspended
//   acesso removido        team.member_removed
//   convite cancelado      team.invite_cancelled        cancelado ou substituído por um convite novo ao mesmo e-mail:
//                                                       só encerra o lembrete no Manager, sem mensagem
//
// As funções de server/usuarios.ts e server/convites.ts devolvem o aviso; quem chama o emite DEPOIS do COMMIT. O
// e-mail próprio do convite só sai quando o evento não está em 'live' (a pessoa nunca fica sem o link). Os demais
// não tinham e-mail próprio. Só enviarConvite lança (UserError, quando o e-mail próprio falha).
import { appUrl, sendMail } from '../lib/mail';
import { ROLE_LABELS, type Role } from '../lib/auth';
import { avisarJornada, type ContatoJornada, type ModoJornada } from '../lib/hwesta/jornadas';
import { UserError } from '../lib/forms';
import { emailLayout } from './emails';
import { dataDe, pessoasDaEmpresa, type DadosJornada } from './jornadasCobranca';

export const CONVITE_VALIDADE_DIAS = 7;

export const linkConvite = (token: string) => appUrl(`/auth/cadastro-convidado?token=${token}`);
export const papelTexto = (role: Role) => ROLE_LABELS[role] ?? 'Usuário';

/** Convite gravado (novo ou reenviado). conviteId = id do auth_tokens: o mesmo no reenvio e no aceite. */
export interface ConviteFeito {
  conviteId: string;
  tenantId: string;
  empresa: string;
  email: string;
  nome: string;
  role: Role;
  token: string;
  remetente: string;
  reenvio: boolean;
  /** Convites pendentes ao mesmo e-mail apagados por este (convite novo): o lembrete deles é encerrado. */
  substituidos?: string[];
}

/** Convite aceito (aceitarConvite). */
export interface ConviteAceito {
  conviteId: string;
  tenantId: string;
  empresa: string;
  usuarioId: string;
  nome: string;
  email: string;
  role: Role;
}

/** Mudança de acesso de um membro (atualizarMembro / removerMembro). */
export interface AvisoMembro {
  evento: 'team.role_updated' | 'team.member_suspended' | 'team.member_removed' | 'team.invite_cancelled';
  tenantId: string;
  pessoa: { id?: string; nome: string; email: string };
  dados: DadosJornada;
}

/** O convidado e o membro vão como "member": os passos com papel (owner/admin) nunca os incluem por engano. */
const contatoDe = (p: { id?: string; nome: string; email: string }): ContatoJornada => ({
  role: 'member',
  name: p.nome.trim(),
  email: p.email.trim().toLowerCase(),
  ...(p.id ? { user_id: p.id } : {}),
});

/** Corpo do convite para o Manager (puro, para teste). */
export function eventoDoConvite(c: ConviteFeito): { evento: string; corpo: Parameters<typeof avisarJornada>[1] } {
  const contato = contatoDe({ nome: c.nome, email: c.email });
  const base = { nome_conta: c.empresa, link_convite: linkConvite(c.token), validade_convite_dias: CONVITE_VALIDADE_DIAS, id_convidado: c.conviteId };
  return c.reenvio
    ? { evento: 'manual.user_invite_resend', corpo: { account_id: c.tenantId, recipient: contato, data: base, actor: { name: c.remetente } } }
    : { evento: 'team.invite_sent', corpo: {
        account_id: c.tenantId, contact: contato, recipients: [contato],
        data: { ...base, nome_gestor: c.remetente, perfil: papelTexto(c.role) },
      } };
}

async function emailDoConvite(c: ConviteFeito) {
  const { html, text } = emailLayout({
    titulo: `Você foi convidado para o Banket`,
    paragrafos: [
      `Olá, ${c.nome}!`,
      `${c.remetente} convidou você para acessar a ${c.empresa} no Banket como ${papelTexto(c.role).toLowerCase()}.`,
      `O convite é válido por ${CONVITE_VALIDADE_DIAS} dias.`,
    ],
    cta: { texto: 'Aceitar convite', url: linkConvite(c.token) },
  });
  await sendMail({ to: c.email, subject: `Convite para ${c.empresa} no Banket`, html, text });
}

/**
 * Convite cancelado ou substituído (puro). Sem mensagem: o evento só tira o convidado do lembrete do Manager, que
 * casa pelo id_convidado e, sem ele, mandaria o link que deixou de valer.
 */
export function avisoDoCancelamento(c: { conviteId: string; tenantId: string; nome: string; email: string }): AvisoMembro {
  return { evento: 'team.invite_cancelled', tenantId: c.tenantId, pessoa: { nome: c.nome, email: c.email }, dados: { id_convidado: c.conviteId } };
}

/** Convite novo ou reenviado: evento e, fora de 'live', o e-mail próprio. */
export async function enviarConvite(c: ConviteFeito): Promise<ModoJornada> {
  // Convite anterior ao mesmo e-mail, apagado pelo novo: encerra o lembrete dele antes de começar o do novo.
  for (const id of c.substituidos ?? []) await avisarMembro(avisoDoCancelamento({ conviteId: id, tenantId: c.tenantId, nome: c.nome, email: c.email }));
  const { evento, corpo } = eventoDoConvite(c);
  // Um evento por envio (o link muda a cada reenvio). Nada do token no id: o id fica guardado na fila.
  const modo = await avisarJornada(evento, corpo, { id: `${evento}:${c.conviteId}:${Date.now()}` });
  if (modo !== 'live') {
    try {
      await emailDoConvite(c);
    } catch (err) {
      // Antes o envio era dentro da transação e desfazia o convite; agora o convite fica e a pessoa pode reenviar.
      console.error('[jornadas] e-mail do convite:', (err as Error).message);
      throw new UserError('O convite foi registrado, mas o e-mail não saiu. Tente "Reenviar convite" em instantes.');
    }
  }
  return modo;
}

/** Corpo do aceite (puro). recipients = proprietários e administradores, sem o próprio convidado. */
export function eventoDoAceite(a: ConviteAceito, administradores: ContatoJornada[]): Parameters<typeof avisarJornada>[1] {
  const contato = contatoDe({ id: a.usuarioId, nome: a.nome, email: a.email });
  return {
    account_id: a.tenantId, contact: contato,
    recipients: administradores.filter((p) => p.email !== contato.email),
    data: {
      nome_convidado: a.nome.trim(), perfil: papelTexto(a.role), nome_conta: a.empresa,
      link_equipe: appUrl('/configuracoes/usuarios'), id_convidado: a.conviteId,
    },
  };
}

export async function avisarConviteAceito(a: ConviteAceito): Promise<ModoJornada> {
  try {
    const pessoas = await pessoasDaEmpresa(a.tenantId);
    return await avisarJornada('team.invite_accepted', eventoDoAceite(a, pessoas?.recipients ?? []), { id: `team.invite_accepted:${a.conviteId}` });
  } catch (err) {
    console.error('[jornadas] convite aceito:', (err as Error).message);
    return 'off';
  }
}

/**
 * Qual aviso a mudança de um membro gera (puro). Desativado → member_suspended; papel diferente num membro que
 * continua ativo → role_updated; o resto (reativação, nada mudou) não avisa.
 */
export function avisoDaMudanca(
  antes: { role: Role; ativo: boolean },
  depois: { role: Role; ativo: boolean },
  ctx: { tenantId: string; empresa: string; ator: string; pessoa: AvisoMembro['pessoa'] }
): AvisoMembro | null {
  if (antes.ativo && !depois.ativo) {
    return { evento: 'team.member_suspended', tenantId: ctx.tenantId, pessoa: ctx.pessoa, dados: { nome_conta: ctx.empresa } };
  }
  if (antes.ativo && depois.ativo && antes.role !== depois.role) {
    return { evento: 'team.role_updated', tenantId: ctx.tenantId, pessoa: ctx.pessoa, dados: {
      nome_conta: ctx.empresa, perfil_anterior: papelTexto(antes.role), perfil: papelTexto(depois.role),
      alterado_por: ctx.ator, link_painel: appUrl('/'),
    } };
  }
  return null;
}

export function avisoDaRemocao(ctx: { tenantId: string; empresa: string; pessoa: AvisoMembro['pessoa'] }, agora = new Date()): AvisoMembro {
  return { evento: 'team.member_removed', tenantId: ctx.tenantId, pessoa: ctx.pessoa, dados: { nome_conta: ctx.empresa, data_alteracao: dataDe(agora) } };
}

export async function avisarMembro(a: AvisoMembro | null): Promise<ModoJornada> {
  if (!a) return 'off';
  const contato = contatoDe(a.pessoa);
  return avisarJornada(a.evento, { account_id: a.tenantId, contact: contato, recipients: [contato], data: a.dados });
}
