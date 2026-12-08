import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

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
  },
  vite: {
    // Os componentes de ../app/src achariam o "astro" de app/node_modules: um só, o deste app
    resolve: { dedupe: ['astro'] },
    server: { fs: { allow: ['..'] } },
  },
});
