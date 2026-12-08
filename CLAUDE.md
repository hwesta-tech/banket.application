# CLAUDE.md

## Estrutura do repositório

| Pasta | O que é |
|---|---|
| `app/` | Plataforma SaaS (Astro SSR, migrations, scripts, testes, deploy blue-green). Produção em `app.banket.com.br`. Documentação completa em `app/CLAUDE.md` |
| `site/` | Site institucional em HTML estático. Produção em `banket.com.br` (o Nginx serve `site/` direto, sem build) |
| `help/` | Central de Ajuda (Astro + Pagefind, contêiner próprio `banket-help`). Produção em `app.banket.com.br/ajuda/`. Ver `help/DEPLOY.md` |
| `busca/` | Banket Busca: vitrine pública (Astro SSR, contêiner próprio `banket-busca`). Produção em `busca.banket.com.br`. Importa o código comum de `app/src` (alias `@app`). Ver `busca/CLAUDE.md` e `busca/README.md` |

O `Makefile` e o `.env` ficam em `app/` (fora do git). Os alvos `make deploy`, `make status`, `make help-*` e `make busca-*` rodam de lá.

Os dados coletados para o Banket Busca (`busca/dados/`: scrapping, imagens e `sites.csv`) ficam só na VPS, fora do git.

`CLAUDE.md` e `AGENTS.md` são cópias idênticas (aqui e em `app/`): ao alterar um, copie para o outro.
