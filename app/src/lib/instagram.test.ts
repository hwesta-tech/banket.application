import { describe, expect, it } from 'vitest';
import { comApresentacao, janelaInstagram, mensagemVazia } from './instagram';

describe('janelaInstagram', () => {
  const agora = Date.UTC(2026, 11, 7, 12);
  const horasAtras = (h: number) => new Date(agora - h * 3600_000);

  it('sem mensagem do cliente não dá para responder', () => {
    expect(janelaInstagram(null, agora)).toBe('fechada');
  });
  it('até 24 h a resposta é livre', () => {
    expect(janelaInstagram(horasAtras(1), agora)).toBe('aberta');
    expect(janelaInstagram(horasAtras(24), agora)).toBe('aberta');
  });
  it('de 24 h a 7 dias só como atendimento humano', () => {
    expect(janelaInstagram(horasAtras(25), agora)).toBe('humana');
    expect(janelaInstagram(horasAtras(7 * 24), agora)).toBe('humana');
  });
  it('depois de 7 dias fecha', () => {
    expect(janelaInstagram(horasAtras(7 * 24 + 1), agora)).toBe('fechada');
  });
  it('aceita a data como texto (vinda do banco)', () => {
    expect(janelaInstagram(horasAtras(2).toISOString(), agora)).toBe('aberta');
  });
});

describe('comApresentacao', () => {
  it('junta a apresentação à 1ª mensagem', () => {
    expect(comApresentacao('Olá! Sou automático.', ['Vamos ao orçamento.', 'Qual é o seu nome?'])).toEqual([
      'Olá! Sou automático.\n\nVamos ao orçamento.',
      'Qual é o seu nome?',
    ]);
  });
  it('manda à parte quando as duas não cabem no limite', () => {
    expect(comApresentacao('a'.repeat(400), ['b'.repeat(300)], 640)).toEqual(['a'.repeat(400), 'b'.repeat(300)]);
    expect(comApresentacao('a'.repeat(400), ['b'.repeat(238)], 640)).toHaveLength(1);
  });
  it('sem mensagem para acompanhar, vai sozinha; sem apresentação, nada muda', () => {
    expect(comApresentacao('Olá!', [])).toEqual(['Olá!']);
    expect(comApresentacao('  ', ['Oi'])).toEqual(['Oi']);
  });
});

describe('mensagemVazia', () => {
  it('template sem elementos e sem texto não é mensagem', () => {
    expect(mensagemVazia({ attachments: [{ type: 'template', payload: { generic: { elements: [] } } }] })).toBe(true);
    expect(mensagemVazia({ attachments: [{ type: 'template', payload: {} }] })).toBe(true);
  });
  it('texto, imagem, template com conteúdo ou mensagem não repassada continuam valendo', () => {
    expect(mensagemVazia({ text: '11 99999-0000' })).toBe(false);
    expect(mensagemVazia({ attachments: [{ type: 'image', payload: { url: 'https://x' } }] })).toBe(false);
    expect(mensagemVazia({ attachments: [{ type: 'template', payload: { generic: { elements: [{ title: 'Pergunta' }] } } }] })).toBe(false);
    expect(mensagemVazia({ text: 'oi', attachments: [{ type: 'template', payload: { generic: { elements: [] } } }] })).toBe(false);
    expect(mensagemVazia({ is_unsupported: true, attachments: [{ type: 'template', payload: {} }] })).toBe(false);
    expect(mensagemVazia({})).toBe(false);
  });
});
