import { describe, expect, it } from 'vitest';
import { CONFIANCA_MINIMA, LIMITE_RESPOSTA, MAX_POR_HORA, SITUACOES, decidirResposta, limparResposta, type EntradaDecisao } from './atendimentoAutomatico';

const base: EntradaDecisao = {
  situacao: 'localizacao',
  confianca: 0.9,
  ativas: new Set(['localizacao']),
  respostasNaUltimaHora: 0,
  janelaAberta: true,
  usoNoMes: 0,
  limiteMes: 1000,
};

describe('SITUACOES', () => {
  it('20 situações com chaves únicas e abordagem', () => {
    expect(SITUACOES).toHaveLength(20);
    expect(new Set(SITUACOES.map((s) => s.chave)).size).toBe(20);
    expect(SITUACOES.every((s) => s.abordagem && s.descricao && s.chave.length <= 40)).toBe(true);
  });
});

describe('decidirResposta', () => {
  it('responde quando tudo permite', () => {
    expect(decidirResposta(base)).toEqual({ responder: true });
  });

  it('nenhuma ou situação desconhecida', () => {
    expect(decidirResposta({ ...base, situacao: 'nenhuma' })).toEqual({ responder: false, motivo: 'nenhuma' });
    expect(decidirResposta({ ...base, situacao: null })).toEqual({ responder: false, motivo: 'nenhuma' });
    expect(decidirResposta({ ...base, situacao: 'inventada' })).toEqual({ responder: false, motivo: 'nenhuma' });
  });

  it('situação desligada', () => {
    expect(decidirResposta({ ...base, situacao: 'preco' })).toEqual({ responder: false, motivo: 'inativa' });
  });

  it('confiança abaixo do mínimo', () => {
    expect(decidirResposta({ ...base, confianca: CONFIANCA_MINIMA - 0.01 })).toEqual({ responder: false, motivo: 'confianca' });
    expect(decidirResposta({ ...base, confianca: CONFIANCA_MINIMA })).toEqual({ responder: true });
    expect(decidirResposta({ ...base, confianca: Number.NaN })).toEqual({ responder: false, motivo: 'confianca' });
  });

  it('janela, anti-loop e limite', () => {
    expect(decidirResposta({ ...base, janelaAberta: false })).toEqual({ responder: false, motivo: 'janela' });
    expect(decidirResposta({ ...base, respostasNaUltimaHora: MAX_POR_HORA })).toEqual({ responder: false, motivo: 'anti_loop' });
    expect(decidirResposta({ ...base, respostasNaUltimaHora: MAX_POR_HORA - 1 })).toEqual({ responder: true });
    expect(decidirResposta({ ...base, usoNoMes: 1000 })).toEqual({ responder: false, motivo: 'limite' });
    expect(decidirResposta({ ...base, usoNoMes: 999 })).toEqual({ responder: true });
    expect(decidirResposta({ ...base, usoNoMes: 10 ** 6, limiteMes: Number.POSITIVE_INFINITY })).toEqual({ responder: true });
  });
});

describe('limparResposta', () => {
  it('tira espaços e linhas em branco demais', () => {
    expect(limparResposta('  Olá!  \n\n\n\nTudo bem?  ')).toBe('Olá!\n\nTudo bem?');
  });

  it('corta no tamanho máximo', () => {
    const r = limparResposta('a'.repeat(LIMITE_RESPOSTA + 50));
    expect(r.length).toBe(LIMITE_RESPOSTA);
    expect(r.endsWith('…')).toBe(true);
  });
});
