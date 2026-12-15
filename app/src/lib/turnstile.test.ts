import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chaveDeSiteTurnstile, turnstileAtivo, verificarTurnstile } from './turnstile';

const resposta = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const simular = (fn: () => Response | Promise<Response>) => {
  const mock = vi.fn(async (_url: unknown, _init?: RequestInit) => fn());
  vi.stubGlobal('fetch', mock);
  return mock;
};

describe('captcha do cadastro (Cloudflare Turnstile)', () => {
  beforeEach(() => {
    vi.stubEnv('TURNSTILE_SITE_KEY', 'chave-de-site');
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'segredo-de-teste');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sem as duas chaves fica desligado: não mostra o widget nem chama a Cloudflare', async () => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', '');
    const fetchMock = simular(() => resposta(200, { success: false }));
    expect(turnstileAtivo()).toBe(false);
    expect(chaveDeSiteTurnstile()).toBe('');
    expect(await verificarTurnstile({ token: '' })).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('token ausente ou grande demais é recusado sem chamar a Cloudflare', async () => {
    const fetchMock = simular(() => resposta(200, { success: true }));
    expect(await verificarTurnstile({ token: undefined })).toEqual({ ok: false, motivo: 'missing_token' });
    expect(await verificarTurnstile({ token: 'x'.repeat(3000) })).toEqual({ ok: false, motivo: 'invalid-input-response' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('token forjado, repetido, de outra ação ou de outro domínio é recusado', async () => {
    simular(() => resposta(200, { success: false, 'error-codes': ['invalid-input-response'] }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'invalid-input-response' });
    simular(() => resposta(200, { success: false, 'error-codes': ['timeout-or-duplicate'] }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'timeout-or-duplicate' });
    simular(() => resposta(200, { success: true, action: 'login', hostname: 'app.banket.com.br' }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'action:login' });
    simular(() => resposta(200, { success: true, action: 'signup', hostname: 'banket.com.br.exemplo.com' }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'hostname:banket.com.br.exemplo.com' });
  });

  it('token válido passa e a chamada leva a chave secreta, o token e o IP', async () => {
    const fetchMock = simular(() => resposta(200, { success: true, action: 'signup', hostname: 'app.banket.com.br' }));
    expect(await verificarTurnstile({ token: 'x', ip: '181.77.116.10' })).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][0]).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ secret: 'segredo-de-teste', response: 'x', remoteip: '181.77.116.10' });
    simular(() => resposta(200, { success: true, hostname: 'example.com', metadata: { result_with_testing_key: true } }));
    expect(await verificarTurnstile({ token: 'x', ip: 'desconhecido' })).toEqual({ ok: true });
  });

  it('falha da Cloudflare ou da nossa chave recusa e marca indisponível', async () => {
    simular(() => new Response('<html>erro</html>', { status: 502 }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'api_error:502', indisponivel: true });
    simular(() => { throw new Error('timeout'); });
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'unavailable', indisponivel: true });
    simular(() => resposta(400, { success: false, 'error-codes': ['invalid-input-secret'] }));
    expect(await verificarTurnstile({ token: 'x' })).toEqual({ ok: false, motivo: 'api_error:invalid-input-secret', indisponivel: true });
  });
});
