import { beforeEach, describe, expect, it, vi } from 'vitest';

const gravarMetrica = vi.fn();
vi.mock('./db', () => ({ gravarMetrica: (...args: unknown[]) => gravarMetrica(...args) }));

const { ipValido, origemDoAcesso, registrarLogin } = await import('./origemAcesso');

const req = (headers: Record<string, string>) => new Request('https://app.banket.com.br/auth/login', { headers });

describe('ipValido', () => {
  it('aceita IPv4 e IPv6 e recusa o resto', () => {
    expect(ipValido('189.40.89.174')).toBe('189.40.89.174');
    expect(ipValido(' 2804:7f0:841e:141::1 ')).toBe('2804:7f0:841e:141::1');
    expect(ipValido('::ffff:172.18.0.1')).toBe('172.18.0.1');
    expect(ipValido('desconhecido')).toBeNull();
    expect(ipValido('1.2.3.4, 5.6.7.8')).toBeNull();
    expect(ipValido('')).toBeNull();
    expect(ipValido(undefined)).toBeNull();
  });
});

describe('origemDoAcesso', () => {
  it('usa o X-Real-IP do Nginx, nunca o primeiro item do X-Forwarded-For', () => {
    const o = origemDoAcesso(req({ 'x-real-ip': '189.40.89.174', 'x-forwarded-for': '6.6.6.6, 189.40.89.174', 'user-agent': 'Mozilla/5.0' }));
    expect(o).toEqual({ ip: '189.40.89.174', userAgent: 'Mozilla/5.0' });
  });

  it('sem X-Real-IP fica com o último item do X-Forwarded-For (o que o Nginx acrescentou)', () => {
    expect(origemDoAcesso(req({ 'x-forwarded-for': '6.6.6.6, 2804:7f0::1' })).ip).toBe('2804:7f0::1');
  });

  it('sem cabeçalho cai no endereço da conexão; lixo vira null; user-agent limitado', () => {
    expect(origemDoAcesso(req({}), '10.0.0.5').ip).toBe('10.0.0.5');
    expect(origemDoAcesso(req({}))).toEqual({ ip: null, userAgent: null });
    expect(origemDoAcesso(req({ 'user-agent': 'x'.repeat(2000) })).userAgent).toHaveLength(512);
  });
});

describe('registrarLogin', () => {
  beforeEach(() => gravarMetrica.mockClear());

  it('grava usuário, empresa (ou null), método, IP e navegador', () => {
    registrarLogin('u1', 't1', 'senha', { ip: '189.40.89.174', userAgent: 'Mozilla/5.0' });
    registrarLogin('u2', null, 'google', { ip: null, userAgent: null });
    expect(gravarMetrica).toHaveBeenCalledTimes(2);
    expect(gravarMetrica.mock.calls[0][0]).toContain('INSERT INTO acessos_login');
    expect(gravarMetrica.mock.calls[0][1]).toEqual(['u1', 't1', 'senha', '189.40.89.174', 'Mozilla/5.0']);
    expect(gravarMetrica.mock.calls[1][1]).toEqual(['u2', null, 'google', null, null]);
  });
});
