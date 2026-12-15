// Content-Security-Policy nas respostas do Banket (app e Banket Busca), em duas camadas (15/12/2026):
//
// 1. TRAVAS, que bloqueiam desde já: a página não pode ser exibida dentro de outro site (exceto o formulário
//    público /f/, feito para ser embutido), não aceita <base> apontando para fora nem <object>/<embed>.
// 2. ALVO: de onde a página pode carregar script, estilo, fonte, conexão e iframe, e para onde um formulário pode
//    enviar. A lista está em lib/csp-politica.mjs; o Astro monta o cabeçalho de cada página (security.csp).
//    Com CSP_MODO=relato (padrão) o alvo vai como Content-Security-Policy-Report-Only: nada é bloqueado e o
//    navegador manda ao Manager o que seria (`make seg-csp APP=banket` no Manager). Com CSP_MODO=bloqueio o alvo
//    passa a valer; é o que impede script injetado (XSS) de rodar.
//
// Só entra em página HTML. Arquivo servido (PDF, imagem, download) e rota que define a própria política ficam
// como estão.
export type AppCsp = 'banket' | 'banket-busca';

const RELATO_PADRAO = 'https://manager.hwesta.tech/api/public/seguranca/csp';
const TRAVAS = ["frame-ancestors 'self'", "base-uri 'self'", "object-src 'none'"];

const env = (nome: string) => (process.env[nome] ?? '').trim();

export function aplicarCsp(headers: Headers, app: AppCsp, opcoes: { embutivel?: boolean } = {}): void {
  if (!(headers.get('content-type') ?? '').toLowerCase().startsWith('text/html')) return;
  const travas = opcoes.embutivel ? TRAVAS.filter((t) => !t.startsWith('frame-ancestors')) : TRAVAS;
  const atual = headers.get('content-security-policy');
  if (atual === null) {
    headers.set('Content-Security-Policy', travas.join('; '));
    return;
  }
  const diretivas = atual.split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean);
  // Só a política montada pelo Astro é convertida; a de uma rota (ex.: "sandbox") não tem script-src 'self'
  if (!diretivas.some((d) => d.startsWith("script-src 'self'"))) return;
  const relato = env('CSP_REPORT_URI') || `${RELATO_PADRAO}?app=${app}`;
  if (env('CSP_MODO') === 'bloqueio') {
    headers.set('Content-Security-Policy', [...diretivas, ...travas, `report-uri ${relato}`].join('; '));
    return;
  }
  headers.set('Content-Security-Policy', travas.join('; '));
  headers.set('Content-Security-Policy-Report-Only', [...diretivas, `report-uri ${relato}`].join('; '));
}
