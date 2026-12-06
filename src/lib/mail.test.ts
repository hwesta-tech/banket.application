import { describe, expect, it } from 'vitest';
import { dominioReservado } from './mail';

describe('dominioReservado', () => {
  it('reconhece os domínios reservados usados pelos testes', () => {
    expect(dominioReservado('e2e-auto-1@example.com')).toBe(true);
    expect(dominioReservado('a@sub.example.org')).toBe(true);
    expect(dominioReservado('a@buffet.test')).toBe(true);
    expect(dominioReservado('A@EXAMPLE.NET ')).toBe(true);
  });

  it('não bloqueia domínios reais parecidos', () => {
    expect(dominioReservado('a@gmail.com')).toBe(false);
    expect(dominioReservado('a@example.com.br')).toBe(false);
    expect(dominioReservado('a@myexample.com')).toBe(false);
    expect(dominioReservado('a@teste.com')).toBe(false);
  });
});

describe('remetente', () => {
  it('usa o MAIL_FROM, com nome e/ou endereço próprios', async () => {
    const { remetente } = await import('./mail');
    const antes = process.env.MAIL_FROM;
    process.env.MAIL_FROM = 'Banket <contato@banket.com.br>';
    try {
      expect(remetente()).toBe('Banket <contato@banket.com.br>');
      expect(remetente('Ana · Buffet X')).toBe('"Ana · Buffet X" <contato@banket.com.br>');
      expect(remetente('Ana · Buffet X', 'r-abc@respostas.banket.com.br')).toBe('"Ana · Buffet X" <r-abc@respostas.banket.com.br>');
      expect(remetente(undefined, 'r-abc@respostas.banket.com.br')).toBe('"Banket" <r-abc@respostas.banket.com.br>');
      expect(remetente('A "<x>"', 'r-abc@respostas.banket.com.br')).toBe('"A x" <r-abc@respostas.banket.com.br>');
    } finally {
      if (antes === undefined) delete process.env.MAIL_FROM;
      else process.env.MAIL_FROM = antes;
    }
  });
});
