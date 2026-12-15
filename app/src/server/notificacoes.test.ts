import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../lib/db', () => ({ withTenant: (_t: string, fn: (db: unknown) => unknown) => fn({ query }) }));

const n = await import('./notificacoes');

const EMPRESA = '11111111-1111-4111-8111-111111111111';
const PESSOA = '22222222-2222-4222-8222-222222222222';
const aviso = (extra: Record<string, unknown> = {}) => ({
  account_id: EMPRESA, event_key: 'billing.trial_milestone7', channel: 'inapp', run_id: 31,
  title: 'Seu teste termina em 7 dias', body: 'Escolha um plano.', url: 'https://app.banket.com.br/planos?x=1',
  recipient: { user_id: PESSOA }, ...extra,
});

function banco({ membro = true, nova = true } = {}) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM tenant_usuarios')) return { rowCount: membro ? 1 : 0, rows: [] };
    if (sql.includes('INSERT INTO notificacoes')) return { rowCount: nova ? 1 : 0, rows: [] };
    return { rowCount: 0, rows: [] };
  });
}
const inserida = () => query.mock.calls.find(([sql]) => String(sql).includes('INSERT INTO notificacoes'))?.[1];

describe('sino de notificações', () => {
  beforeEach(() => { query.mockReset(); });

  it('tipo pelo evento da jornada', () => {
    expect(n.tipoDoAviso('billing.payment_failed')).toBe('conta');
    expect(n.tipoDoAviso('plan.downgraded_to_free')).toBe('conta');
    expect(n.tipoDoAviso('account.reactivated')).toBe('conta');
    expect(n.tipoDoAviso('support.agent_reply')).toBe('suporte');
    expect(n.tipoDoAviso('nps.requested')).toBe('aviso');
    expect(n.tipoDoAviso(undefined)).toBe('aviso');
  });

  it('link: só caminho do próprio Banket', () => {
    const hosts = ['app.banket.com.br'];
    expect(n.linkInterno('https://app.banket.com.br/configuracoes/financeiro#faturas', hosts)).toBe('/configuracoes/financeiro#faturas');
    expect(n.linkInterno('/inbox', hosts)).toBe('/inbox');
    expect(n.linkInterno('//evil.com', hosts)).toBeNull();
    expect(n.linkInterno('https://busca.banket.com.br/x', hosts)).toBeNull();
    expect(n.linkInterno('mailto:contato@banket.com.br', hosts)).toBeNull();
    expect(n.linkInterno(null, hosts)).toBeNull();
  });

  it('a chave junta execução e título (in-app e push do mesmo aviso não duplicam)', () => {
    expect(n.chaveDoAviso(31, 'A')).toBe(n.chaveDoAviso(31, 'A'));
    expect(n.chaveDoAviso(31, 'A')).not.toBe(n.chaveDoAviso(32, 'A'));
    expect(n.chaveDoAviso(31, 'A')).not.toBe(n.chaveDoAviso(31, 'B'));
    expect(n.chaveDoAviso(31, 'A').length).toBeLessThanOrEqual(160);
  });

  it('grava o aviso da jornada para quem é da empresa', async () => {
    banco();
    expect(await n.receberAvisoDaJornada(aviso())).toBe('notificação gravada');
    const [empresa, pessoa, tipo, titulo, mensagem, link, chave] = inserida()!;
    expect([empresa, pessoa, tipo, titulo, mensagem, link]).toEqual([EMPRESA, PESSOA, 'conta', 'Seu teste termina em 7 dias', 'Escolha um plano.', '/planos?x=1']);
    expect(chave).toBe(n.chaveDoAviso(31, 'Seu teste termina em 7 dias'));
  });

  it('repetido não duplica; fora da empresa e dado ruim são ignorados', async () => {
    banco({ nova: false });
    expect(await n.receberAvisoDaJornada(aviso({ channel: 'push' }))).toBe('ignorado: notificação já existia');
    query.mockReset();
    banco({ membro: false });
    expect(await n.receberAvisoDaJornada(aviso())).toMatch(/^ignorado: destinatário fora/);
    expect(await n.receberAvisoDaJornada(aviso({ recipient: null }))).toMatch(/^ignorado/);
    expect(await n.receberAvisoDaJornada(aviso({ account_id: 'nao-e-uuid' }))).toMatch(/^ignorado/);
    expect(await n.receberAvisoDaJornada(aviso({ title: '' }))).toMatch(/^ignorado/);
    expect(inserida()).toBeUndefined();
  });

  it('marcar como lida só a da própria pessoa; id inválido não vai ao banco', async () => {
    query.mockResolvedValueOnce({ rows: [{ link: '/planos' }] });
    expect(await n.marcarLida({ query } as never, PESSOA, '33333333-3333-4333-8333-333333333333')).toEqual({ achou: true, link: '/planos' });
    expect(query.mock.calls[0][1]).toEqual(['33333333-3333-4333-8333-333333333333', PESSOA]);
    query.mockClear();
    expect(await n.marcarLida({ query } as never, PESSOA, 'x')).toEqual({ achou: false, link: null });
    expect(query).not.toHaveBeenCalled();
  });
});
