# CLAUDE.md

## Estrutura do repositório

| Pasta | O que é |
|---|---|
| `app/` | Plataforma SaaS (Astro SSR, migrations, scripts, testes, deploy blue-green). Produção em `app.banket.com.br`. Documentação completa em `app/CLAUDE.md` |
| `site/` | Site institucional em HTML estático. Produção em `banket.com.br` (o Nginx serve `site/` direto, sem build) |
| `help/` | Central de Ajuda (Astro + Pagefind, contêiner próprio `banket-help`). Produção em `app.banket.com.br/ajuda/`. Ver `help/DEPLOY.md` |
| `busca/` | Banket Busca. Hoje só os dados de coleta (fora do git); a vitrine pública (`busca.banket.com.br`) ainda é servida por `app/` e será separada para cá |

O `Makefile` e o `.env` ficam em `app/` (fora do git). Os alvos `make deploy`, `make status` e `make help-*` rodam de lá.

`base/`, `scrapping/` e `sites.csv` (dados coletados para o Banket Busca) ficam só na VPS, fora do git.

`CLAUDE.md` e `AGENTS.md` são cópias idênticas (aqui e em `app/`): ao alterar um, copie para o outro.
