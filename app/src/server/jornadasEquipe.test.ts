import { beforeEach, describe, expect, it, vi } from 'vitest';

const systemQuery = vi.fn();
const avisarJornada = vi.fn();
const sendMail = vi.fn();
vi.mock('../lib/db', () => ({ systemQuery }));
vi.mock('../lib/hwesta/jornadas', () => ({ avisarJornada }));
vi.mock('../lib/mail', () => ({ appUrl: (p: string) => `https://app.banket.com.br${p}`, sendMail }));

const e = await import('./jornadasEquipe');

const convite = (extra: Partial<Parameters<typeof e.enviarConvite>[0]> = {}) => ({
  conviteId: 'cv1', tenantId: 't1', empresa: 'Buffet Alegria', email: 'ana@buffet.com.br', nome: 'Ana Souza',
  role: 'admin' as const, token: 'tok123456789012345678901234567890', remetente: 'Bruno Lima', reenvio: false, ...extra,
});
const link = 'https://app.banket.com.br/auth/cadastro-convidado?token=tok123456789012345678901234567890';

beforeEach(() => {
  systemQuery.mockReset();
  avisarJornada.mockReset();
  sendMail.mockReset();
});

describe('convite', () => {
  it('convite novo: team.invite_sent com o convidado como contato (member) e o id do convite', () => {
    const { evento, corpo } = e.eventoDoConvite(convite());
    expect(evento).toBe('team.invite_sent');
    expect(corpo).toEqual({
      account_id: 't1',
      contact: { role: 'member', name: 'Ana Souza', email: 'ana@buffet.com.br' },
      recipients: [{ role: 'member', name: 'Ana Souza', email: 'ana@buffet.com.br' }],
      data: {
        nome_conta: 'Buffet Alegria', link_convite: link, validade_convite_dias: 7, id_convidado: 'cv1',
        nome_gestor: 'Bruno Lima', perfil: 'Administrador',
      },
    });
    expect((corpo.data as Record<string, unknown>).primeiro_nome).toBeUndefined();
  });

  it('reenvio: manual.user_invite_resend com recipient e actor', () => {
    const { evento, corpo } = e.eventoDoConvite(convite({ reenvio: true }));
    expect(evento).toBe('manual.user_invite_resend');
    expect(corpo).toEqual({
      account_id: 't1',
      recipient: { role: 'member', name: 'Ana Souza', email: 'ana@buffet.com.br' },
      data: { nome_conta: 'Buffet Alegria', link_convite: link, validade_convite_dias: 7, id_convidado: 'cv1' },
      actor: { name: 'Bruno Lima' },
    });
  });

  it("em 'live' só a jornada envia; fora dela sai o e-mail próprio", async () => {
    avisarJornada.mockResolvedValueOnce('live');
    expect(await e.enviarConvite(convite())).toBe('live');
    expect(sendMail).not.toHaveBeenCalled();
    expect(avisarJornada.mock.calls[0][2].id).toMatch(/^team\.invite_sent:cv1:\d+$/);

    avisarJornada.mockResolvedValueOnce('mirror');
    sendMail.mockResolvedValueOnce({ delivered: true });
    await e.enviarConvite(convite({ reenvio: true }));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'ana@buffet.com.br', subject: 'Convite para Buffet Alegria no Banket' });
    expect(sendMail.mock.calls[0][0].text).toContain(link);
  });

  it('e-mail próprio que falha vira UserError (o convite fica para reenviar)', async () => {
    avisarJornada.mockResolvedValueOnce('off');
    sendMail.mockRejectedValueOnce(new Error('Falha ao enviar e-mail (500)'));
    await expect(e.enviarConvite(convite())).rejects.toThrow(/Reenviar convite/);
  });

  it('cancelado: team.invite_cancelled só com o id do convite (encerra o lembrete, sem mensagem)', () => {
    expect(e.avisoDoCancelamento({ conviteId: 'cv1', tenantId: 't1', nome: 'Ana Souza', email: 'ana@buffet.com.br' })).toEqual({
      evento: 'team.invite_cancelled', tenantId: 't1', pessoa: { nome: 'Ana Souza', email: 'ana@buffet.com.br' }, dados: { id_convidado: 'cv1' },
    });
  });

  it('convite novo que substitui um pendente: cancela o antigo antes de enviar o novo', async () => {
    avisarJornada.mockResolvedValue('live');
    await e.enviarConvite(convite({ conviteId: 'cv2', substituidos: ['cv1'] }));
    expect(avisarJornada.mock.calls.map((c) => c[0])).toEqual(['team.invite_cancelled', 'team.invite_sent']);
    expect(avisarJornada.mock.calls[0][1]).toMatchObject({ account_id: 't1', contact: { email: 'ana@buffet.com.br' }, data: { id_convidado: 'cv1' } });
    expect(avisarJornada.mock.calls[1][1].data.id_convidado).toBe('cv2');
  });
});

describe('convite aceito', () => {
  const aceito = { conviteId: 'cv1', tenantId: 't1', empresa: 'Buffet Alegria', usuarioId: 'u9', nome: 'Ana Souza', email: 'Ana@Buffet.com.br', role: 'usuario' as const };

  it('contato = convidado (solta o lembrete); recipients = owner/admin sem o convidado', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [
      { id: 'u1', nome: 'Dono', email: 'dono@buffet.com.br', role: 'owner', empresa: 'Buffet Alegria', whatsapp: null },
      { id: 'u9', nome: 'Ana Souza', email: 'ana@buffet.com.br', role: 'admin', empresa: 'Buffet Alegria', whatsapp: null },
    ] });
    avisarJornada.mockResolvedValueOnce('live');
    await e.avisarConviteAceito(aceito);
    const [evento, corpo, opcoes] = avisarJornada.mock.calls[0];
    expect(evento).toBe('team.invite_accepted');
    expect(opcoes).toEqual({ id: 'team.invite_accepted:cv1' });
    expect(corpo.contact).toEqual({ role: 'member', name: 'Ana Souza', email: 'ana@buffet.com.br', user_id: 'u9' });
    expect(corpo.recipients.map((p: { email: string }) => p.email)).toEqual(['dono@buffet.com.br']);
    expect(corpo.data).toEqual({
      nome_convidado: 'Ana Souza', perfil: 'Usuário', nome_conta: 'Buffet Alegria',
      link_equipe: 'https://app.banket.com.br/configuracoes/usuarios', id_convidado: 'cv1',
    });
  });

  it('falha na consulta não derruba o aceite', async () => {
    systemQuery.mockRejectedValueOnce(new Error('db fora'));
    expect(await e.avisarConviteAceito(aceito)).toBe('off');
  });
});

describe('mudanças de membro', () => {
  const ctx = { tenantId: 't1', empresa: 'Buffet Alegria', ator: 'Bruno Lima', pessoa: { id: 'u9', nome: 'Ana Souza', email: 'ana@buffet.com.br' } };

  it('desativado → member_suspended; papel trocado ativo → role_updated; o resto não avisa', () => {
    expect(e.avisoDaMudanca({ role: 'usuario', ativo: true }, { role: 'usuario', ativo: false }, ctx)?.evento).toBe('team.member_suspended');
    expect(e.avisoDaMudanca({ role: 'usuario', ativo: true }, { role: 'admin', ativo: false }, ctx)?.evento).toBe('team.member_suspended');
    expect(e.avisoDaMudanca({ role: 'usuario', ativo: true }, { role: 'admin', ativo: true }, ctx)).toEqual({
      evento: 'team.role_updated', tenantId: 't1', pessoa: ctx.pessoa,
      dados: { nome_conta: 'Buffet Alegria', perfil_anterior: 'Usuário', perfil: 'Administrador', alterado_por: 'Bruno Lima', link_painel: 'https://app.banket.com.br/' },
    });
    expect(e.avisoDaMudanca({ role: 'usuario', ativo: false }, { role: 'usuario', ativo: true }, ctx)).toBeNull();
    expect(e.avisoDaMudanca({ role: 'usuario', ativo: false }, { role: 'admin', ativo: false }, ctx)).toBeNull();
    expect(e.avisoDaMudanca({ role: 'admin', ativo: true }, { role: 'admin', ativo: true }, ctx)).toBeNull();
  });

  it('remoção leva a data em São Paulo; o aviso vai ao próprio membro', async () => {
    const aviso = e.avisoDaRemocao(ctx, new Date('2026-12-16T01:30:00Z'));
    expect(aviso.dados).toEqual({ nome_conta: 'Buffet Alegria', data_alteracao: '15/12/2026' });
    avisarJornada.mockResolvedValueOnce('live');
    await e.avisarMembro(aviso);
    const contato = { role: 'member', name: 'Ana Souza', email: 'ana@buffet.com.br', user_id: 'u9' };
    expect(avisarJornada).toHaveBeenCalledWith('team.member_removed', { account_id: 't1', contact: contato, recipients: [contato], data: aviso.dados });
    expect(await e.avisarMembro(null)).toBe('off');
  });
});
