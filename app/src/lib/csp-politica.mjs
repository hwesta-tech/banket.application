// Política de Content-Security-Policy do Banket (15/12/2026), lida pelo astro.config.mjs do app e do Banket Busca
// (security.csp). O Astro monta o cabeçalho de cada página com esta lista mais o hash dos scripts que ele mesmo
// gera (ilhas do Preact); lib/csp.ts decide se o cabeçalho só relata ou bloqueia.
//
// Arquivo .mjs puro porque o astro.config.mjs o importa. Domínio externo novo no navegador (script, fonte, API,
// iframe) entra AQUI antes do deploy; em modo bloqueio o que faltar para de funcionar sem aviso na tela.
import { createHash } from 'node:crypto';

export const GTM_IDS = { app: 'GTM-MXR2K7FR', busca: 'GTM-MW2LK75W' };

/** Snippet oficial do GTM. É o único script embutido à mão nas páginas: entra na política pelo hash abaixo. */
export const snippetGtm = (id) => `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','dataLayer','${id}');`;

export const hashDeScript = (texto) => `sha256-${createHash('sha256').update(texto, 'utf8').digest('base64')}`;

// Google Analytics (via GTM) e o medidor da Cloudflare (Web Analytics, injetado por ela nas páginas)
const ANALYTICS = 'https://www.googletagmanager.com https://*.google-analytics.com https://analytics.google.com https://*.analytics.google.com https://stats.g.doubleclick.net https://cloudflareinsights.com';
// Microsoft Clarity, carregado pelo GTM do Banket Busca (os endereços de coleta mudam de subdomínio)
const CLARITY_SCRIPTS = ['https://www.clarity.ms', 'https://scripts.clarity.ms'];
const ESTILO = { resources: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'] };
const COMUNS = [
  "default-src 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "form-action 'self'",
];

/** app.banket.com.br */
export const cspApp = {
  directives: [
    ...COMUNS,
    `connect-src 'self' https://viacep.com.br ${ANALYTICS}`,
    "frame-src 'self' https://challenges.cloudflare.com https://www.googletagmanager.com",
  ],
  scriptDirective: {
    resources: ["'self'", 'https://challenges.cloudflare.com', 'https://www.googletagmanager.com', 'https://static.cloudflareinsights.com', "'report-sample'"],
    hashes: [hashDeScript(snippetGtm(GTM_IDS.app))],
  },
  styleDirective: ESTILO,
};

/** busca.banket.com.br: a página do buffet embute o formulário público do app (/f/) */
export const cspBusca = {
  directives: [
    ...COMUNS,
    `connect-src 'self' ${ANALYTICS} https://*.clarity.ms`,
    "frame-src 'self' https://app.banket.com.br https://www.googletagmanager.com",
  ],
  scriptDirective: {
    resources: ["'self'", 'https://www.googletagmanager.com', 'https://static.cloudflareinsights.com', ...CLARITY_SCRIPTS, "'report-sample'"],
    hashes: [hashDeScript(snippetGtm(GTM_IDS.busca))],
  },
  styleDirective: ESTILO,
};

/**
 * vite.build.assetsInlineLimit: o Astro embute na página todo script com menos de 4 KB, e script embutido não passa
 * numa política sem 'unsafe-inline'. Com isto os scripts saem sempre como arquivo de /_astro/ (cobertos por 'self');
 * imagens e fontes pequenas seguem a regra padrão.
 */
export const scriptsEmArquivo = (arquivo) => (/\.m?js$/.test(arquivo) ? false : undefined);
