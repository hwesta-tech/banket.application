import { beforeEach, describe, expect, it, vi } from 'vitest';

const gravarMetrica = vi.fn();
vi.mock('./db', () => ({ gravarMetrica: (...args: unknown[]) => gravarMetrica(...args) }));

const { classificarRequisicao, gravarAtividade, inicioDaHora, registrarAtividade } = await import('./atividade');

describe('classificarRequisicao', () => {
  it('ignora arquivos enviados, rotas internas do Astro e a consulta do Inbox ao vivo', () => {
    expect(classificarRequisicao('/uploads/t1/logos/a.png')).toBe('ignorar');
    expect(classificarRequisicao('/_image')).toBe('ignorar');
    expect(classificarRequisicao('/api/inbox/carimbo')).toBe('ignorar');
  });

  it('marca exportações e downloads de dados', () => {
    for (const p of [
      '/eventos/exportar',
      '/financeiro/exportar',
      '/formularios/abc/respostas-exportar',
      '/eventos/abc/lista-compras/exportar',
      '/eventos/abc/lista-compras/pdf',
      '/eventos/abc/orcamento/pdf',
      '/eventos/abc/documentos/def/pdf/',
      '/eventos/abc/ia-contexto/def',
    ]) {
      expect(classificarRequisicao(p), p).toBe('exportacao');
    }
  });

  it('o resto é evento', () => {
    expect(classificarRequisicao('/dashboard')).toBe('evento');
    expect(classificarRequisicao('/api/eventos/abc/status')).toBe('evento');
    expect(classificarRequisicao('/clientes')).toBe('evento');
  });
});

describe('registrarAtividade + gravarAtividade', () => {
  beforeEach(() => {
    gravarAtividade();
    gravarMetrica.mockClear();
  });

  it('hora cheia em UTC', () => {
    expect(inicioDaHora(new Date('2026-12-21T14:59:59.999Z'))).toBe('2026-12-21T14:00:00.000Z');
  });

  it('soma por empresa, usuário e hora e grava tudo numa consulta', () => {
    const t = new Date('2026-12-21T14:10:00Z');
    registrarAtividade('u1', 't1', '/dashboard', t);
    registrarAtividade('u1', 't1', '/eventos/exportar', t);
    registrarAtividade('u1', 't1', '/api/inbox/carimbo', t);
    registrarAtividade('u1', 't1', '/clientes', new Date('2026-12-21T15:01:00Z'));
    registrarAtividade('u2', 't1', '/dashboard', t);
    expect(gravarMetrica).not.toHaveBeenCalled();
    gravarAtividade();
    expect(gravarMetrica).toHaveBeenCalledTimes(1);
    const [sql, [tenants, usuarios, horas, eventos, exportacoes]] = gravarMetrica.mock.calls[0];
    expect(sql).toContain('ON CONFLICT (tenant_id, usuario_id, hora) DO UPDATE');
    expect(tenants).toEqual(['t1', 't1', 't1']);
    expect(usuarios).toEqual(['u1', 'u1', 'u2']);
    expect(horas).toEqual(['2026-12-21T14:00:00.000Z', '2026-12-21T15:00:00.000Z', '2026-12-21T14:00:00.000Z']);
    expect(eventos).toEqual([2, 1, 1]);
    expect(exportacoes).toEqual([1, 0, 0]);
    gravarAtividade();
    expect(gravarMetrica).toHaveBeenCalledTimes(1);
  });
});
