import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import { cspBusca, scriptsEmArquivo } from '../app/src/lib/csp-politica.mjs';

// Banket Busca: app à parte do SaaS. O código comum (lib/busca, componentes, CSS, ícones) é importado de ../app/src
// pelo alias @app (tsconfig.json), como o peritos do Artabri importa o CSS do site.
export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  security: {
    // Rejeita POST de formulário vindo de outra origem (a página de reivindicação é o único formulário)
    checkOrigin: true,
    // Atrás do Nginx: confia em X-Forwarded-Proto/Host só para o domínio público
    allowedDomains: [{ protocol: 'https', hostname: 'busca.banket.com.br' }, { hostname: 'localhost' }],
    // Content-Security-Policy: lista em app/src/lib/csp-politica.mjs; app/src/lib/csp.ts (middleware) decide se só
    // relata ou bloqueia (CSP_MODO)
    csp: cspBusca,
  },
  vite: {
    // Scripts sempre em arquivo (nunca embutidos na página), para passarem na CSP sem 'unsafe-inline'
    build: { assetsInlineLimit: scriptsEmArquivo },
    // Os componentes de ../app/src achariam o "astro" de app/node_modules: um só, o deste app
    resolve: { dedupe: ['astro'] },
    server: { fs: { allow: ['..'] } },
  },
});
