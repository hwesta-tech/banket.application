import { describe, expect, it } from 'vitest';
import { assinarPrevia, lerPrevia, VALIDADE_PREVIA_MS } from './previa';

const CHAVE = 'k'.repeat(64);
const TENANT = '11111111-2222-4333-8444-555555555555';

describe('prévia assinada do perfil', () => {
  it('aceita o token dentro da validade e devolve a empresa', () => {
    const token = assinarPrevia(TENANT, CHAVE, 1_000)!;
    expect(lerPrevia(token, CHAVE, 1_000 + VALIDADE_PREVIA_MS - 1)).toBe(TENANT);
  });
  it('recusa token vencido, adulterado ou de outra chave', () => {
    const token = assinarPrevia(TENANT, CHAVE, 1_000)!;
    expect(lerPrevia(token, CHAVE, 1_000 + VALIDADE_PREVIA_MS + 1)).toBeNull();
    expect(lerPrevia(token.replace(TENANT, '99999999-2222-4333-8444-555555555555'), CHAVE, 1_000)).toBeNull();
    expect(lerPrevia(token, 'x'.repeat(64), 1_000)).toBeNull();
    expect(lerPrevia(`${token}.extra`, CHAVE, 1_000)).toBeNull();
    expect(lerPrevia('1', CHAVE)).toBeNull();
    expect(lerPrevia(null, CHAVE)).toBeNull();
  });
  it('não assina nem lê sem chave forte', () => {
    expect(assinarPrevia(TENANT, undefined)).toBeNull();
    expect(assinarPrevia(TENANT, 'curta')).toBeNull();
    expect(assinarPrevia('não-é-uuid', CHAVE)).toBeNull();
    expect(lerPrevia(assinarPrevia(TENANT, CHAVE)!, 'curta')).toBeNull();
  });
});
