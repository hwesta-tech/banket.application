import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { avaliarCadastro, corpoDoCadastro, deveAvisar, registrarBloqueio } from './cadastro';

const resposta = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('segurança do cadastro (Hwesta Manager)', () => {
  beforeEach(() => {
    vi.stubEnv('HWESTA_MANAGER_URL', 'http://manager.teste');
    vi.stubEnv('HWESTA_APP_KEY', 'chave-de-teste');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('monta o corpo sem campos vazios nem IP desconhecido', () => {
    expect(corpoDoCadastro({ email: 'a@b.com', nome: '', ip: 'desconhecido', userAgent: null })).toEqual({
      etapa: 'cadastro',
      email: 'a@b.com',
      nome: undefined,
      telefone: undefined,
      documento: undefined,
      ip: undefined,
      user_agent: undefined,
    });
  });

  it('barra quando o Manager manda bloquear e repassa a mensagem', async () => {
    const fetchMock = vi.fn(async () =>
      resposta(200, { ok: true, decisao: 'bloquear', mensagem: 'Use um e-mail permanente.', motivos: [{ codigo: 'descartavel', texto: 'x' }] })
    );
    vi.stubGlobal('fetch', fetchMock);
    const r = await avaliarCadastro({ email: 'x@mailinator.com', ip: '200.1.1.1', userAgent: 'Mozilla/5.0' });
    expect(r).toEqual({ bloqueado: true, mensagem: 'Use um e-mail permanente.', motivos: ['descartavel'] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://manager.teste/api/public/seguranca/cadastro');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer chave-de-teste');
    expect(JSON.parse(String(init.body))).toMatchObject({ etapa: 'cadastro', email: 'x@mailinator.com', ip: '200.1.1.1', user_agent: 'Mozilla/5.0' });
  });

  it('deixa seguir quando o Manager permite', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => resposta(200, { ok: true, decisao: 'permitir', motivos: [] })));
    expect(await avaliarCadastro({ email: 'a@b.com' })).toEqual({ bloqueado: false, mensagem: undefined, motivos: [] });
  });

  it('deixa seguir quando o Manager falha, não responde ou não está configurado', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => resposta(500, { ok: false })));
    expect((await avaliarCadastro({ email: 'a@b.com' })).bloqueado).toBe(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('rede'); }));
    expect((await avaliarCadastro({ email: 'a@b.com' })).bloqueado).toBe(false);
    vi.stubEnv('HWESTA_APP_KEY', '');
    const semChamada = vi.fn();
    vi.stubGlobal('fetch', semChamada);
    expect((await avaliarCadastro({ email: 'a@b.com' })).bloqueado).toBe(false);
    expect(semChamada).not.toHaveBeenCalled();
  });

  it('avisa um bloqueio só uma vez por hora para a mesma origem', () => {
    const agora = 1_000_000;
    expect(deveAvisar('limite_ip:9.9.9.9:', agora)).toBe(true);
    expect(deveAvisar('limite_ip:9.9.9.9:', agora + 59 * 60_000)).toBe(false);
    expect(deveAvisar('limite_ip:9.9.9.9:', agora + 61 * 60_000)).toBe(true);
  });

  it('registra o bloqueio no Manager sem esperar', async () => {
    const fetchMock = vi.fn(async () => resposta(200, { ok: true, decisao: 'bloquear', motivos: [] }));
    vi.stubGlobal('fetch', fetchMock);
    registrarBloqueio('documento_repetido', { etapa: 'ativacao', email: 'novo@teste.com', documento: '12345678909', ip: '8.8.4.4' });
    registrarBloqueio('documento_repetido', { etapa: 'ativacao', email: 'novo@teste.com', documento: '12345678909', ip: '8.8.4.4' });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toMatchObject({ etapa: 'ativacao', bloqueio: { codigo: 'documento_repetido' } });
  });
});
