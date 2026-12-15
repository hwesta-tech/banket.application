import { afterEach, describe, expect, it } from 'vitest';
import { aplicarCsp } from './csp';
import { cspApp, cspBusca, hashDeScript, scriptsEmArquivo, snippetGtm, GTM_IDS } from './csp-politica.mjs';

const DO_ASTRO = "default-src 'self';form-action 'self'; script-src 'self' https://challenges.cloudflare.com 'sha256-abc='; style-src 'self' 'unsafe-inline' ;";
const html = (extra: Record<string, string> = {}) => new Headers({ 'Content-Type': 'text/html', ...extra });

afterEach(() => {
  delete process.env.CSP_MODO;
  delete process.env.CSP_REPORT_URI;
});

describe('aplicarCsp', () => {
  it('em relato: travas bloqueiam e a política do Astro vai como Report-Only, com destino no Manager', () => {
    const h = html({ 'Content-Security-Policy': DO_ASTRO });
    aplicarCsp(h, 'banket');
    expect(h.get('Content-Security-Policy')).toBe("frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
    expect(h.get('Content-Security-Policy-Report-Only')).toBe(
      "default-src 'self'; form-action 'self'; script-src 'self' https://challenges.cloudflare.com 'sha256-abc='; style-src 'self' 'unsafe-inline'; report-uri https://manager.hwesta.tech/api/public/seguranca/csp?app=banket",
    );
  });

  it('em bloqueio: um cabeçalho só, com a política, as travas e o destino do relato', () => {
    process.env.CSP_MODO = 'bloqueio';
    const h = html({ 'Content-Security-Policy': DO_ASTRO });
    aplicarCsp(h, 'banket-busca');
    expect(h.get('Content-Security-Policy-Report-Only')).toBeNull();
    const csp = h.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com 'sha256-abc='");
    expect(csp).toContain("frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
    expect(csp.endsWith('report-uri https://manager.hwesta.tech/api/public/seguranca/csp?app=banket-busca')).toBe(true);
  });

  it('formulário público embutível: sem frame-ancestors, nos dois modos', () => {
    const relato = html({ 'Content-Security-Policy': DO_ASTRO });
    aplicarCsp(relato, 'banket', { embutivel: true });
    expect(relato.get('Content-Security-Policy')).toBe("base-uri 'self'; object-src 'none'");
    process.env.CSP_MODO = 'bloqueio';
    const bloqueio = html({ 'Content-Security-Policy': DO_ASTRO });
    aplicarCsp(bloqueio, 'banket', { embutivel: true });
    expect(bloqueio.get('Content-Security-Policy')).not.toContain('frame-ancestors');
  });

  it('página HTML sem política do Astro (dev, resposta montada à mão) recebe só as travas', () => {
    const h = html();
    aplicarCsp(h, 'banket');
    expect(h.get('Content-Security-Policy')).toBe("frame-ancestors 'self'; base-uri 'self'; object-src 'none'");
    expect(h.get('Content-Security-Policy-Report-Only')).toBeNull();
  });

  it('não mexe em arquivo servido, em redirecionamento nem em rota com política própria', () => {
    const pdf = new Headers({ 'Content-Type': 'application/pdf' });
    aplicarCsp(pdf, 'banket');
    expect(pdf.get('Content-Security-Policy')).toBeNull();
    const redirecionamento = new Headers({ Location: '/auth/login' });
    aplicarCsp(redirecionamento, 'banket');
    expect(redirecionamento.get('Content-Security-Policy')).toBeNull();
    const propria = html({ 'Content-Security-Policy': "default-src 'none'; sandbox" });
    aplicarCsp(propria, 'banket');
    expect(propria.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
    expect(propria.get('Content-Security-Policy-Report-Only')).toBeNull();
  });

  it('CSP_REPORT_URI troca o destino do relato', () => {
    process.env.CSP_REPORT_URI = 'https://exemplo.test/csp';
    const h = html({ 'Content-Security-Policy': DO_ASTRO });
    aplicarCsp(h, 'banket');
    expect(h.get('Content-Security-Policy-Report-Only')).toContain('report-uri https://exemplo.test/csp');
  });
});

describe('política', () => {
  it("não libera script embutido nem eval, e autoriza o snippet do GTM pelo hash", () => {
    for (const p of [cspApp, cspBusca]) {
      expect(p.scriptDirective.resources).not.toContain("'unsafe-inline'");
      expect(p.scriptDirective.resources).not.toContain("'unsafe-eval'");
      expect(p.scriptDirective.hashes).toHaveLength(1);
    }
    expect(cspApp.scriptDirective.hashes[0]).toBe(hashDeScript(snippetGtm(GTM_IDS.app)));
    expect(cspBusca.scriptDirective.hashes[0]).toBe(hashDeScript(snippetGtm(GTM_IDS.busca)));
    expect(cspApp.scriptDirective.hashes[0]).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
  });

  it('a vitrine pode embutir o formulário do app', () => {
    expect(cspBusca.directives.find((d) => d.startsWith('frame-src'))).toContain('https://app.banket.com.br');
  });

  it('scripts saem como arquivo; o resto segue a regra padrão do Vite', () => {
    expect(scriptsEmArquivo('_astro/pagina.abc123.js')).toBe(false);
    expect(scriptsEmArquivo('_astro/logo.abc123.svg')).toBeUndefined();
  });
});
