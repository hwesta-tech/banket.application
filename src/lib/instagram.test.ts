import { describe, expect, it } from 'vitest';
import { janelaInstagram } from './instagram';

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
