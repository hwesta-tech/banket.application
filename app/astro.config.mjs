import { defineConfig } from 'astro/config';
import node from '@astrojs/node';
import preact from '@astrojs/preact';
import { cspApp, scriptsEmArquivo } from './src/lib/csp-politica.mjs';

// https://astro.build/config
export default defineConfig({
  output: 'server',
  adapter: node({
    mode: 'standalone'
  }),
  integrations: [preact()],
  security: {
    // Rejeita POST/PUT/PATCH/DELETE de formulários vindos de outra origem (proteção CSRF)
    checkOrigin: true,
    // Domínios servidos atrás do Nginx: confia em X-Forwarded-Proto/Host/For só para eles.
    // Sem isso o app vê "http://" (proxy → container) e o checkOrigin rejeita o POST vindo de "https://".
    allowedDomains: [
      { protocol: 'https', hostname: 'app.banket.com.br' },
      { hostname: 'localhost' },
    ],
    // Content-Security-Policy: o Astro monta o cabeçalho de cada página com a lista de lib/csp-politica.mjs e o
    // hash dos scripts que ele gera; lib/csp.ts (middleware) decide se só relata ou bloqueia (CSP_MODO)
    csp: cspApp,
  },
  vite: {
    // Scripts sempre em arquivo (nunca embutidos na página), para passarem na CSP sem 'unsafe-inline'
    build: { assetsInlineLimit: scriptsEmArquivo },
    server: {
      watch: {
        usePolling: true,
      },
    },
  },
});
