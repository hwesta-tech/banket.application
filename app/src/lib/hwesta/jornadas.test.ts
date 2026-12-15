import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const systemQuery = vi.fn();
vi.mock('../db', () => ({ systemQuery: (...args: unknown[]) => systemQuery(...args) }));

const j = await import('./jornadas');

const contato = { role: 'owner', name: 'Maria Souza', email: 'maria@buffet.com.br', user_id: 'u1' };

describe('regras puras', () => {
  it('assina como o Manager confere (§2)', () => {
    const esperado = 'sha256=' + createHmac('sha256', 'chave').update('1700000000.{"a":1}').digest('hex');
    expect(j.assinar('chave', '1700000000', '{"a":1}')).toBe(esperado);
  });

  it('classifica o status: 2xx envia, 429/5xx/rede repete, outro 4xx falha', () => {
    expect(j.resultadoPara(200)).toBe('sent');
    expect(j.resultadoPara(0)).toBe('retry');
    expect(j.resultadoPara(429)).toBe('retry');
    expect(j.resultadoPara(503)).toBe('retry');
    expect(j.resultadoPara(400)).toBe('failed');
    expect(j.resultadoPara(401)).toBe('failed');
  });

  it('manual.* vai para /manual, o resto para /events', () => {
    expect(j.destinoDo('manual.signup_confirmation_resend')).toBe('manual');
    expect(j.destinoDo('account.created')).toBe('events');
  });

  it('monta o corpo com id, event e occurred_at do app', () => {
    const c = j.montarCorpo('account.created', { contact: contato, account_id: null }, 'id-1', new Date('2026-12-15T12:00:00Z'));
    expect(c).toEqual({ occurred_at: '2026-12-15T12:00:00.000Z', contact: contato, id: 'id-1', event: 'account.created' });
  });

  it('tira os tokens dos links guardados', () => {
    const c = j.semTokens({ id: 'x', data: { link_ativacao: 'https://app/auth/verificar?token=abc123&x=1', validade_link_horas: 24 } });
    expect(c.data).toEqual({ link_ativacao: 'https://app/auth/verificar?token=[removido]&x=1', validade_link_horas: 24 });
  });

  it('resume a resposta sem dados pessoais', () => {
    expect(j.resumoDaResposta({ ok: true, results: [{ id: 'a', started: [{ journey_id: 1 }], skipped: [] }] })).toEqual({
      ok: true, warning: undefined, duplicate: undefined, started: [{ journey_id: 1 }], skipped: [],
    });
    expect(j.resumoDaResposta(null)).toBeNull();
  });
});

describe('avisarJornada', () => {
  beforeEach(() => systemQuery.mockReset());

  it('grava e devolve o modo, com id estável quando informado', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [{ modo: 'mirror', gravados: 0 }] });
    const modo = await j.avisarJornada('session.login', { account_id: 't1', contact: contato, recipients: [contato] }, { id: 'login:u1:2026-12-15' });
    expect(modo).toBe('mirror');
    const [, params] = systemQuery.mock.calls[0];
    expect(params[0]).toBe('session.login');
    expect(params[1]).toBe('login:u1:2026-12-15');
    expect(params[2]).toBe('events');
    expect(JSON.parse(params[3])).toMatchObject({ id: 'login:u1:2026-12-15', event: 'session.login', account_id: 't1' });
    expect(params[4]).toBe('t1');
  });

  it('sem id gera um uuid', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [{ modo: 'live', gravados: 0 }] });
    await j.avisarJornada('manual.signup_confirmation_resend', { recipient: contato });
    const [, params] = systemQuery.mock.calls[0];
    expect(params[1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(params[2]).toBe('manual');
    expect(params[4]).toBeNull();
  });

  it('falha do banco devolve off (o chamador manda o e-mail próprio) e não lança', async () => {
    systemQuery.mockRejectedValueOnce(Object.assign(new Error('x'), { code: '42P01' }));
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await j.avisarJornada('account.created', { contact: contato })).toBe('off');
    erro.mockRestore();
  });

  it('domínio reservado (seeds, e2e) não vai à fila', async () => {
    const teste = { ...contato, email: 'contato@buffet.test' };
    expect(await j.avisarJornada('account.created', { contact: teste, recipients: [teste] })).toBe('off');
    expect(await j.avisarJornada('account.created', { data: {} })).toBe('off');
    expect(systemQuery).not.toHaveBeenCalled();
  });
});

describe('enviarPendentes', () => {
  const fetchOriginal = globalThis.fetch;
  beforeEach(() => {
    systemQuery.mockReset();
    process.env.HWESTA_MANAGER_URL = 'http://manager.local/';
    process.env.HWESTA_APP_KEY = 'chave-teste';
  });
  afterEach(() => {
    globalThis.fetch = fetchOriginal;
    delete process.env.HWESTA_MANAGER_URL;
    delete process.env.HWESTA_APP_KEY;
  });

  it('posta assinado no destino certo e conclui sem os tokens', async () => {
    const corpo = { id: 'e1', event: 'auth.password_reset_requested', data: { link_reset_senha: 'https://app/auth/redefinir?token=segredo' } };
    systemQuery
      .mockResolvedValueOnce({ rows: [{ id: 'f1', evento: corpo.event, destino: 'events', corpo, tentativas: 1 }] })
      .mockResolvedValueOnce({ rows: [] });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, results: [{ id: 'e1', started: [] }] }), { status: 200 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await j.enviarPendentes()).toEqual({ enviados: 1, falhas: 0 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://manager.local/api/public/cr/events');
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer chave-teste');
    expect(h['X-Hwesta-Signature']).toBe(j.assinar('chave-teste', h['X-Hwesta-Timestamp'], init.body as string));
    expect(JSON.parse(init.body as string)).toEqual(corpo);

    const [, params] = systemQuery.mock.calls[1];
    expect(params.slice(0, 4)).toEqual(['f1', 'sent', 200, null]);
    expect(params[5]).not.toContain('segredo');
  });

  it('5xx volta para a fila como retry', async () => {
    systemQuery
      .mockResolvedValueOnce({ rows: [{ id: 'f2', evento: 'account.created', destino: 'events', corpo: { id: 'e2' }, tentativas: 3 }] })
      .mockResolvedValueOnce({ rows: [] });
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 502 })) as unknown as typeof fetch;
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await j.enviarPendentes()).toEqual({ enviados: 0, falhas: 1 });
    expect(systemQuery.mock.calls[1][1].slice(0, 3)).toEqual(['f2', 'retry', 502]);
    aviso.mockRestore();
  });

  it('sem a integração configurada não faz nada', async () => {
    delete process.env.HWESTA_APP_KEY;
    expect(await j.enviarPendentes()).toEqual({ enviados: 0, falhas: 0 });
    expect(systemQuery).not.toHaveBeenCalled();
  });
});
