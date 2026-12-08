import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exigirInterno } from './interno';

const CHAVE = 'c'.repeat(64);
const req = (headers: Record<string, string>) => new Request('http://banket_saas:4321/api/interno/x', { method: 'POST', headers });

describe('chamadas internas da vitrine', () => {
  beforeEach(() => { process.env.BUSCA_INTERNO_KEY = CHAVE; });
  afterEach(() => { delete process.env.BUSCA_INTERNO_KEY; });

  it('aceita a chave certa vinda pela rede interna', () => {
    expect(exigirInterno(req({ Authorization: `Bearer ${CHAVE}` }))).toBeNull();
  });
  it('recusa chave errada ou ausente', () => {
    expect(exigirInterno(req({ Authorization: 'Bearer errada' }))?.status).toBe(401);
    expect(exigirInterno(req({}))?.status).toBe(401);
  });
  it('recusa o que chegou pelo Nginx, mesmo com a chave certa', () => {
    expect(exigirInterno(req({ Authorization: `Bearer ${CHAVE}`, 'X-Real-IP': '203.0.113.7' }))?.status).toBe(404);
    expect(exigirInterno(req({ Authorization: `Bearer ${CHAVE}`, 'X-Forwarded-For': '203.0.113.7' }))?.status).toBe(404);
  });
  it('fica desligado sem chave forte', () => {
    process.env.BUSCA_INTERNO_KEY = 'curta';
    expect(exigirInterno(req({ Authorization: 'Bearer curta' }))?.status).toBe(503);
  });
});
