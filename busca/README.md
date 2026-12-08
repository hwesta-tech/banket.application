# Banket Busca

Vitrine pública de buffets em `busca.banket.com.br`: busca, perfil, páginas de categoria e de cidade, sitemaps, a API
`/api/vitrine/*`, as fotos públicas (`/busca-media/*`) e a página de reivindicação de perfil.

É um app Astro SSR à parte do SaaS (`../app`), com contêiner próprio (`banket-busca`). A área do buffet (cadastro do
perfil, desempenho, planos) continua no SaaS, em `app.banket.com.br/busca`.

## O que mora onde

| Onde | O quê |
|---|---|
| `src/pages`, `src/layouts`, `src/components` | Páginas e componentes só da vitrine |
| `src/server` | Consultas da vitrine (`publico.ts`, `locais.ts`, `vitrine.ts`, `sitemap.ts`, `reivindicacao.ts`) |
| `src/lib/db.ts` | Conexão com o papel `banket_busca`: transação somente leitura e o contador de métricas |
| `src/lib/saas.ts` | Chamada interna ao SaaS (pedido de reivindicação) |
| `src/lib/midia.ts` | Leitura das fotos no volume de uploads do SaaS (montado somente leitura) |
| `../app/src` (alias `@app`) | Código comum: `lib/busca/*`, `BuffetCard`, `CampoCidade`, `Icon`, CSS, ícones, `rateLimit` |
| `public/busca/` | Imagens da home e og:image (versionadas) |
| resto de `public/` | Copiado de `../app/public` por `scripts/sync-comum.mjs` (fora do git) |
| `dados/` | Dados de coleta (scrapping, imagens, `sites.csv`): só na VPS, fora do git e da imagem |

Regra do alias: `@/…` é `busca/src`; `@app/…` é `app/src`. Só entra por `@app` o que é puro ou componente de tela;
nada que abra conexão do SaaS (`lib/db`), sessão ou segredos.

## Ligações com o SaaS

- **Banco**: papel `banket_busca`, criado pela migration `app/db/migrations/064_papel_banket_busca.sql`. Lê só as
  tabelas e colunas listadas lá e grava só em `busca_metricas_dia`. Consulta nova em tabela ou coluna fora da lista
  falha com `permission denied`: acrescente o `GRANT` numa migration do SaaS e publique o SaaS antes do Busca.
- **Reivindicação**: a página valida e limita por IP, depois chama `POST {SAAS_URL}/api/interno/busca/reivindicacoes`
  com `BUSCA_INTERNO_KEY`. Gravação, e-mails e aviso ao Manager são do SaaS.
- **Prévia do perfil não publicado**: o SaaS gera `?previa=<token>` assinado com `BUSCA_INTERNO_KEY`, válido por
  10 minutos (`app/src/lib/busca/previa.ts`); a página do perfil confere a assinatura.
- **Pedido de orçamento**: iframe de `APP_URL/f/<slug>?busca=<perfil>`; quem grava é o SaaS.
- **Fotos**: `/busca-media/<empresa>/busca/<arquivo>` lê o volume `banket_uploads_data`.

## Desenvolvimento

```bash
cd busca
npm install
npm run check     # tipos (astro check)
npm test          # vitest
npm run build     # copia os estáticos comuns e gera dist/
```

`npm run dev` sobe em `http://localhost:4322` e precisa de `DATABASE_URL`, `APP_URL` e `BUSCA_URL` no ambiente. O Postgres de produção não publica
porta: para testar contra dados reais, rode a imagem na rede `banket_default` (como faz o `docker-compose.yml`).

## Deploy (VPS)

Os segredos vêm de `app/.env` (`BUSCA_DB_PASSWORD`, `BUSCA_INTERNO_KEY`, além de `APP_URL`, `BUSCA_URL`,
`POSTGRES_DB` e os `BUSCA_RANKING_*`). Os alvos ficam no Makefile de `app/`:

```bash
cd /var/www/banket/app
git pull --ff-only
make busca-deploy     # gera a imagem, troca o contêiner banket-busca e confere as rotas
make busca-rollback   # volta para a imagem anterior
make busca-logs
```

- A troca do contêiner derruba a vitrine por poucos segundos (não há blue-green aqui).
- Commit com migration ou rota interna nova: `make deploy` (SaaS) primeiro, `make busca-deploy` depois.
- Mudou código comum em `app/src` (por exemplo `lib/busca/*` ou `busca.css`)? Publique os dois.
- Nginx: `busca.banket.com.br` faz proxy para `127.0.0.1:5176` (modelo em `deploy/nginx.conf`).
- O contêiner roda sem root, com disco somente leitura, e fica só na rede `banket_default`.

## Variáveis do contêiner

| Variável | Para quê |
|---|---|
| `DATABASE_URL` | Montada pelo compose com o papel `banket_busca` e `BUSCA_DB_PASSWORD` |
| `SAAS_URL` | `http://banket_saas:4321` (alias da cor ativa do SaaS na rede do compose) |
| `BUSCA_INTERNO_KEY` | Chave das chamadas internas e da prévia assinada |
| `APP_URL`, `BUSCA_URL` | Endereços públicos do SaaS e da vitrine (links, canonical, sitemap) |
| `BUSCA_RANKING_PESOS`, `BUSCA_RANKING_REGRAS` | Ajuste opcional do ranking (JSON) |
| `UPLOAD_DIR` | `/data/uploads` (volume de uploads, somente leitura) |
| `DB_POOL` | Conexões de leitura (padrão 8; o papel aceita 20) |
