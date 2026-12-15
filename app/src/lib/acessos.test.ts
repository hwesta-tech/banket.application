import { beforeEach, describe, expect, it, vi } from 'vitest';

const gravarMetrica = vi.fn();
vi.mock('./db', () => ({ gravarMetrica: (...args: unknown[]) => gravarMetrica(...args) }));
const avisarJornada = vi.fn(async () => 'live');
vi.mock('./hwesta/jornadas', () => ({ avisarJornada: (...args: unknown[]) => avisarJornada(...(args as [])) }));

const { registrarAcesso, INTERVALO_ACESSO_MS } = await import('./acessos');

describe('registrarAcesso', () => {
  beforeEach(() => {
    gravarMetrica.mockClear();
    avisarJornada.mockClear();
  });

  it('grava uma vez por intervalo e de novo depois dele', () => {
    const t0 = new Date('2026-10-23T15:00:00Z');
    registrarAcesso('u1', 't1', t0);
    registrarAcesso('u1', 't1', new Date(t0.getTime() + 60_000));
    expect(gravarMetrica).toHaveBeenCalledTimes(1);
    registrarAcesso('u1', 't1', new Date(t0.getTime() + INTERVALO_ACESSO_MS));
    expect(gravarMetrica).toHaveBeenCalledTimes(2);
  });

  it('separa empresas do mesmo usuário e usa o dia de São Paulo', () => {
    registrarAcesso('u2', 't1', new Date('2026-10-24T02:30:00Z'));
    registrarAcesso('u2', 't2', new Date('2026-10-24T02:30:00Z'));
    expect(gravarMetrica).toHaveBeenCalledTimes(2);
    expect(gravarMetrica.mock.calls[0][1]).toEqual(['t1', 'u2', '2026-10-23']);
  });

  it('avisa session.login só quando a linha do dia nasce, com id estável', () => {
    const pessoa = { nome: 'Maria Souza', email: 'maria@buffet.com.br', role: 'admin' };
    registrarAcesso('u3', 't1', new Date('2026-12-15T13:00:00Z'), pessoa);
    const aoGravar = gravarMetrica.mock.calls[0][2] as (r: { rows: { novo: boolean }[] }) => void;
    aoGravar({ rows: [{ novo: false }] });
    expect(avisarJornada).not.toHaveBeenCalled();
    aoGravar({ rows: [{ novo: true }] });
    expect(avisarJornada).toHaveBeenCalledTimes(1);
    const [evento, corpo, opcoes] = avisarJornada.mock.calls[0] as unknown as [string, any, any];
    expect(evento).toBe('session.login');
    expect(opcoes).toEqual({ id: 'login:u3:2026-12-15' });
    expect(corpo.account_id).toBe('t1');
    expect(corpo.contact).toEqual({ role: 'admin', name: 'Maria Souza', email: 'maria@buffet.com.br', user_id: 'u3' });
    expect(corpo.recipients).toEqual([corpo.contact]);
  });

  it('sem os dados da pessoa não avisa', () => {
    registrarAcesso('u4', 't1', new Date('2026-12-15T13:00:00Z'));
    (gravarMetrica.mock.calls[0][2] as (r: unknown) => void)({ rows: [{ novo: true }] });
    expect(avisarJornada).not.toHaveBeenCalled();
  });
});
