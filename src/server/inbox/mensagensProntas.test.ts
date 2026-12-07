import { describe, expect, it } from 'vitest';
import { aplicarVariaveisMensagem } from './mensagensProntas';

describe('aplicarVariaveisMensagem', () => {
  const valores = { nome_cliente: 'Ana', empresa: 'Buffet Sol', unidade: 'Centro' };

  it('troca as variáveis conhecidas', () => {
    expect(aplicarVariaveisMensagem('Olá, {nome_cliente}! Aqui é a {empresa} ({unidade}).', valores)).toBe('Olá, Ana! Aqui é a Buffet Sol (Centro).');
  });
  it('mantém variável desconhecida como está', () => {
    expect(aplicarVariaveisMensagem('Valor: {preco}', valores)).toBe('Valor: {preco}');
  });
  it('aceita valor vazio (contato sem nome)', () => {
    expect(aplicarVariaveisMensagem('Olá, {nome_cliente}!', { ...valores, nome_cliente: '' })).toBe('Olá, !');
  });
});
