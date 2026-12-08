# Banket — Sistema de gestão para buffets

SaaS multi-empresa (multi-tenant) para buffets e casas de eventos. Cobre a captação do pedido (formulário público ou
cadastro manual), o quadro de vendas (Kanban), o orçamento versionado montado a partir do catálogo (cardápios,
bebidas, staff, locação por espaço), a geração do PDF da proposta, o envio por e-mail com as respostas do cliente no
Inbox, a lista de compras por evento, a agenda com reuniões no Google Meet, o dashboard, os espaços de eventos, a gestão
da equipe, a **gestão financeira** (contas a receber/pagar, plano de pagamento do evento), a **pesquisa de satisfação**
pós-evento (NPS + CSAT, link público por e-mail) e a **assinatura do próprio Banket** (planos, teste de 30 dias e
cobrança pelo Stripe, no modelo do Yosp).

- Produção: <https://app.banket.com.br> (VPS `synka-main`, código em `/var/www/banket/app`)
- **Estrutura do repositório** (desde 08/12/2026, no modelo do Artabri): o SaaS fica em `app/` (este diretório, com o
  `Makefile` e o `.env`); na raiz do repositório ficam os projetos à parte `site/` (site institucional estático),
  `help/` (Central de Ajuda, contêiner próprio) e `busca/` (Banket Busca; hoje só dados de coleta, a vitrine ainda é
  servida por este app e será separada para lá). Neste documento, caminhos como `src/…`, `db/…`, `scripts/…` são
  relativos a `app/`; os que começam por `site/`, `help/`, `base/`, `scrapping/` ou `busca/` são relativos à raiz do
  repositório (`../` a partir daqui)
- Repositório: `git@github.com:hwesta-tech/banket.application.git` (branch `main`)
- Idioma do código, das mensagens, dos commits e da UI: **português**
- Leitura complementar: [README.md](README.md) (setup local), [DEPLOY.md](DEPLOY.md) (VPS, Nginx, blue-green) e
  [help/DEPLOY.md](../help/DEPLOY.md) (Central de Ajuda: conteúdo, publicação, rollback)
- `CLAUDE.md` é a fonte principal desta documentação; `AGENTS.md` é uma cópia idêntica. Ao alterar um, copie para o outro.

> A fonte de verdade do schema é `db/migrations/` e a seção [Modelo de dados](#modelo-de-dados) abaixo.

---

## Stack

| Camada | Tecnologia |
|---|---|
| Framework | **Astro 7 SSR** (`output: 'server'`, adapter `@astrojs/node` standalone) |
| Ilhas interativas | **Preact** (Kanban, construtor de orçamento, editores de opção de cardápio e de formulário) |
| Banco | **PostgreSQL 15** (`postgres:15-alpine`) com **Row Level Security** por empresa |
| Acesso a dados | `pg` (node-postgres), **sem ORM**, SQL escrito à mão |
| Validação | **zod 4** |
| Sessão | JWT HS256 com `jose`, em cookie httpOnly; login por senha, link de acesso ou **Google** (OAuth 2.0) |
| Google | Login (OpenID Connect) e **Calendar API** (reuniões com sala do Google Meet) só com `fetch`, em `lib/google.ts` |
| Senhas | `pgcrypto`: `crypt(senha, gen_salt('bf'))` (bcrypt no próprio Postgres) |
| PDF | **Chromium** via `playwright-core` + **pdf-lib** para juntar capa/miolo/contracapa |
| E-mail | API HTTP do **Resend** (sem chave, o e-mail vai para o log) |
| WhatsApp | **Cloud API da Meta** só com `fetch` (`lib/whatsapp.ts`): avisos de template às empresas do Perfil Personalizado; sem token, vai para o log |
| Cobrança | **Stripe** (`stripe` SDK): assinatura com cartão (Checkout hospedado) ou Pix (fatura com 7 dias), webhook em `/api/webhooks/stripe` |
| Interface | CSS escrito à mão sobre os tokens do **design system** (`design-system/` → `src/styles/tokens.css`); fonte **General Sans** servida de `/public/fonts`; ícones **Tabler** em linha |
| Testes | **Vitest** (unitários em `src/**/*.test.ts`) e **Playwright** (e2e em `tests/e2e`) |
| Infra | Docker Compose; Nginx no host; deploy blue-green |
| Node | >= 22.12 |

Ícones: somente **Tabler Icons** (outline), desenhados em linha por `components/ui/Icon.astro` e `Icon.tsx` a partir de
`lib/icones.ts`. Visual, tokens e componentes: ver [Design system](#design-system-interface).

---

## Comandos

```bash
cp .env.example .env                    # preencha JWT_SECRET: openssl rand -base64 48
npm install                             # dependências no host (testes, astro check)
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build   # dev (ou: make dev no Mac)

npm test                 # unitários (Vitest)
npx astro check          # checagem de tipos
npm run test:e2e         # e2e (Playwright) contra o ambiente de dev no ar; SHOTS=/pasta salva screenshots
npm run build            # build de produção
npm run db:migrate       # aplica migrations (fora do Docker: exporte DATABASE_URL_SYSTEM)
npm run db:seed          # migrations + seeds de demonstração
node scripts/screenshots.mjs <saida> <rota>...   # capturas autenticadas para revisão visual
```

Dev em <http://localhost:4321>. O contêiner de dev aplica migrations **e seeds** ao subir. Usuários de demonstração
(senha `Banket.2026`): `leandro@banket.com.br` (owner, empresa Banket), `operacao@banket.com.br` (usuario, Banket),
`demo@outrobuffet.com.br` (owner, "Outro Buffet", usado para testar isolamento).

Sem `RESEND_API_KEY`, links de confirmação/convite/recuperação aparecem no log: `docker logs application-webapp-1`.

**Dev no Mac (iCloud/bind mount):** o Vite não percebe todas as mudanças pelo volume. Depois de alterar `src/server`,
`src/lib`, `src/middleware.ts` ou criar rotas, rode `docker restart application-webapp-1`.

O `Makefile` **não é versionado**: cada ambiente tem o seu (dev no Mac, produção na VPS). Ver DEPLOY.md.

---

## Estrutura

```
src/
  middleware.ts        sessão (JWT) + vínculo ativo, rotas públicas, restrição de Configurações, cabeçalhos de segurança
  env.d.ts             App.Locals: user (SessionUser) e flash
  lib/                 infraestrutura e funções puras (sem regra de domínio acoplada a página)
    db.ts              pools, withTenant / withSystem / tenantQuery / systemQuery
    auth.ts            JWT de sessão e de onboarding, papéis, cookies
    membership.ts      confere vínculo usuário↔empresa e o status da empresa a cada request (cache 30 s)
    hwesta/            integração com o Manager Hwesta (HCP v1): núcleo genérico + adapter.ts do Banket
    printToken.ts      JWT de 5 min para o Chromium abrir /print/*
    tokens.ts          tokens aleatórios de uso único (só o SHA-256 vai ao banco)
    rateLimit.ts       limite por janela fixa em memória + IP real atrás do Nginx
    senha.ts           política de senha
    estoqueRazoes.ts   motivos das movimentações de estoque e os campos que cada um exige (puro)
    financeiro.ts      rótulos, situação da conta (vencida é calculada) e geração das parcelas do plano de pagamento (puro)
    busca/             Banket Busca (puro, testado): catalogos.ts (tipos de evento e de serviço, restrições), geo.ts
                       (distância, slugs, CEP), url.ts (BUSCA_URL), filtros.ts (critérios ↔ query string, chips),
                       matching.ts (compatibilidade eliminatória e disponibilidade), ranking.ts (grupo + pontuação com
                       pesos), seo.ts (JSON-LD), categorias.ts (páginas de categoria e local: tabela de categorias,
                       slugs, title/H1/intro/breadcrumb), host.ts (roteamento por host do Busca),
                       onboarding.ts (as 6 etapas, conclusão, publicação e completude)
    stripe.ts          cliente do Stripe (chave, versão, erros → UserError, prazo do QR Pix)
    planos/            cobranca.ts (estado de cobrança puro: teste/ativa/vencida/rebaixar/manual), recursos.ts (catálogo de recursos e textos de upsell), rotas.ts (prefixo → recurso, puro),
                       gating.ts (fn_tenant_entitlements com cache 15 s; podeUsar/limite/exigir; ErroPlano), trial.ts e
                       excedentes.ts (regras puras do teste grátis e do rebaixamento)
    pesquisa.ts        tipos de pergunta, NPS/CSAT (classes, zonas), validação das respostas e a avaliação do Busca que sai
                       da resposta (avaliacaoDaPesquisa: média CSAT, depoimento autorizado; puro)
    whatsapp.ts        Cloud API da Meta: envio de template, número (DDI 55), parâmetros, assinatura do webhook
    fluxoProposta.ts   fluxo de proposta do Instagram (puro, testado): catálogo de perguntas, ordem, validação, conversão p/ formulário, botões de resposta rápida
    atendimentoAutomatico.ts  atendimento automático do Instagram (puro, testado): as 20 situações, decidirResposta (proteções), limparResposta
    tempoResposta.ts   opções do tempo de resposta (2–72 h), texto do perfil e momento do aviso de prazo (puro)
    cripto.ts          AES-256-GCM com chave derivada do JWT_SECRET (tokens OAuth do Google guardados cifrados)
    google.ts          OAuth do Google (state assinado + nonce), perfil, renovação de token e Calendar API (evento + Meet)
    storage.ts         arquivos em disco particionados por tenant
    mail.ts            envio via Resend / log em dev; appUrl(); remetente com nome de exibição, Reply-To e cabeçalhos
    resendReceiving.ts leitura de e-mails recebidos (Receiving API do Resend: corpo, cabeçalhos, anexos); injetável
    resendWebhook.ts   verificação da assinatura Svix dos webhooks do Resend (node:crypto)
    openai.ts          chamada à OpenAI (Chat Completions) com imagem e resposta JSON estruturada
    forms.ts           FormData → objeto, preprocessadores zod, UserError, tradução de erros do Postgres
    actions.ts         handleFormPost (POST → redirect → GET com flash)
    api.ts             jsonEndpoint / readJson para endpoints JSON
    flash.ts           mensagens que sobrevivem ao redirect (cookie banket_flash)
    html.ts            escapeHtml + template tag html`` para montar células de tabela com segurança
    icones.ts          ícones Tabler (miolo dos SVGs) + svgIcone() para scripts de navegador
    texto.ts           marcação simples dos blocos da proposta e dos documentos → HTML seguro
    extenso.ts         números, valores e datas por extenso (documentos)
    editorTexto.ts     barra de formatação do editor de documentos (aplica a marcação na seleção; navegador)
    documentos/        variáveis dos modelos de documento ({cliente}, {data_evento_extenso}…) e campos extras (puro)
    money.ts datas.ts documento.ts pagination.ts nav.ts
    calculo/           cálculo PURO do orçamento, do staff, da margem projetada (margem.ts) e do estoque × lista de compras
    formularios/       modelo do formulário de captação (compartilhado servidor/ilha/página pública)
  server/              regras de negócio por domínio; recebem `db` já dentro de withTenant
    espacos.ts         espaços de eventos (próprios/terceiros) e faixas de locação por espaço
    emailModelos.ts    modelos de e-mail (assunto/corpo com variáveis) e aplicarVariaveis
    emailTexto.ts      listaEmails, mensagemHtml (texto → HTML de e-mail), enderecoPuro
    conversas.ts       Inbox: conversas/mensagens por evento, envio dentro da conversa, permissões por papel
    inbox/receber.ts   processamento dos webhooks do Resend (e-mail recebido, status de entrega), idempotência
    documentos.ts      modelos de documento (contratos), geração por evento com numeração, PDF, envio pelo Inbox
    googleConta.ts     conta Google do usuário (login, vínculo, agenda ativa, access token renovado); conexão de sistema
    reunioes.ts        reuniões agendadas na agenda Google do organizador (Meet + convites), por evento ou avulsas
    estoque.ts         estoque: itens, saldo, movimentações por motivo (custo médio, CMV), itens do cardápio gerenciados
    ia/                assistentes de IA por evento (OpenAI): negociacao.ts (Assistente de Negociação IA), cardapio.ts
                       (Assistente de Orçamentos IA: alertas de estoque, sugestões, aplicar troca), comum.ts (histórico, limite)
    financeiro.ts      contas a receber/pagar, categorias, baixa, plano de pagamento do evento, contas do estoque, CSV
    pesquisas.ts       pesquisa de satisfação: questionário, envio pelo Inbox, página pública (token), indicadores, nota e
                       depoimento no Banket Busca (resposta pública e ocultar)
    whatsapp.ts        avisos à empresa no WhatsApp (avisarWhatsapp: recurso, aceite, tipos, dedup em whatsapp_mensagens)
    planos.ts          planos da empresa: único dono de tenants.plano_id (trocarPlano), teste grátis, rebaixamento para o
                       plano Busca, excedentes, push do Manager, eventos de upsell, e-mails do teste, contagens dos limites
    busca/             Banket Busca: perfil.ts (perfil da empresa, pré-preenchimento, nível pelo plano, excedentes,
                       urlMidia), publico.ts (ÚNICAS leituras que cruzam empresas: pool da vitrine READ ONLY, só perfis
                       publicados de empresas ativas; cidades, busca, destaques, depoimentos, perfil completo, métricas),
                       vitrine.ts (critérios da URL, cidade digitada, cache público), locais.ts (inventário das páginas de
                       categoria e local, indexação, sitemaps, links internos), sitemap.ts (XML), onboarding.ts (etapas do cadastro do
                       perfil: validação, fotos com limite e grupos pelo plano, captura dos dados da conta, cidades
                       atendidas, publicar/despublicar)
    assinatura.ts      assinatura pelo Stripe: checkout (cartão/Pix, agora ou no fim do teste), troca, cancelamento, portal,
                       Pix da fatura, espelho (tenants.stripe_*, assinatura_faturas), promoção do plano após o pagamento,
                       rebaixamento por fatura vencida/assinatura encerrada, webhook, varredura e e-mails de cobrança
    agendador.ts       setInterval por processo (10 min): rebaixa testes vencidos (D+1 12h), avisos D-7/D-1/D0, a
                       varredura da cobrança (fatura vencida, Pix abandonado, reconciliação com o Stripe a cada 6 h), a
                       taxa de resposta dos perfis do Busca (a cada hora) e o aviso de prazo vencendo no WhatsApp
  pages/               rotas Astro (SSR); POST de formulário na própria página
  pages/api/           endpoints JSON usados pelas ilhas Preact; api/webhooks/resend.ts e api/webhooks/stripe.ts recebem os
                       webhooks do Resend e do Stripe; api/assinatura/* são as ações da assinatura
  pages/vitrine/       páginas públicas do Banket Busca (home, buscar, buffet/[slug], buffet/[tipo]/[cidade], orcamento);
                       no host BUSCA_URL são servidas sem o prefixo /vitrine (middleware)
  pages/print/         páginas de impressão da proposta e dos documentos (só com print token)
  components/          ui/ (Button, Table, Drawer, Toast…), ilhas Preact (orcamento/ — inclui ListaCompras —, cardapio/,
                       formularios/), reunioes/ReuniaoDrawer.astro (agendar/editar reunião),
                       proposta/Proposta.astro (layout impresso), eventos/, templates/, espacos/ (drawer),
                       inbox/Conversa.astro (thread de e-mails com resposta), documentos/ (ModeloForm: editor com barra
                       de formatação e prévia; DocumentoImpresso: página de impressão do documento), financeiro/
                       (ContasLista, ContaDrawer, BaixaDrawer, PlanoDrawer, linhas.ts), pesquisas/EnvioDrawer.astro
  layouts/             Layout, AppLayout (sidebar+topbar), AuthLayout, EventoLayout (abas do evento), FormularioLayout
  styles/              tokens.css (tokens do design system + @font-face), global.css (base e classes utilitárias),
                       orcamento.css, editor.css, formularios.css (ilhas Preact), inbox.css (thread e lista do Inbox),
                       financeiro.css (indicadores, listas de contas e barras; usado também pelas Pesquisas)
db/migrations/         NNN_nome.sql, aplicadas em ordem
db/seeds/              dados de demonstração (só com --seed); arquivos com "_" no início são ignorados
scripts/               migrate.mjs, whatsapp-templates.mjs (cria os templates dos avisos na conta do WhatsApp Business), stripe-bootstrap.mjs (produtos, preços, descrição e recursos com limites dos planos pagos
                       no Stripe, inclusive o Master não público; Portal do Cliente), deploy.sh (Mac), deploy-remoto.sh (VPS), screenshots.mjs, importar-busca.mjs (base de
                       buffets → Busca; simula por padrão, --gravar grava, --remover-testes apaga as empresas de demonstração)
tests/e2e/             Playwright (helpers.ts: login, leitura de links de e-mail no log do contêiner)
public/ref/            PDFs de cardápios de referência (Brunch, Buffet, Boteco, Empratado) que originaram os seeds
public/fonts/          General Sans (woff2, pesos 300–700 + itálicos); logos em public/logo-{dark,light,mark}.png
design-system/         fonte de verdade do visual: readme.md (fundamentos), tokens/, components/ (especificação em
                       React + CSS .bk-*), ui_kits/banket-app (telas de referência), guidelines/. Não entra no build.
site/                  site institucional (https://banket.com.br): HTML estático de página única (index.html), servido
                       direto pelo Nginx. Não entra no build do app. Ver "Site institucional" em Infraestrutura e deploy.
help/                  Central de Ajuda (app.banket.com.br/ajuda/, só logado): support/ (fonte única: um .md por artigo
                       e as imagens por categoria, _categorias.yml), site/ (Astro 5 estático + Pagefind, lê ../support),
                       nginx/ (do contêiner e cópias das configs do host), Dockerfile, docker-compose.yml (banket-help,
                       127.0.0.1:5175), scripts/ (deploy, rollback), central-ajuda/ (protótipo do Claude Design, só
                       referência). Projeto separado: não entra no build nem no deploy do app. Runbook: help/DEPLOY.md
```

---

## Conexão com o banco de dados

### Dois papéis, duas conexões

| Variável | Papel Postgres | Uso |
|---|---|---|
| `DATABASE_URL` | `APP_DB_USER` (padrão `banket_app`): **NOSUPERUSER NOBYPASSRLS**, sujeito ao RLS | Toda consulta de dados da empresa, via `withTenant` |
| `DATABASE_URL_SYSTEM` | `POSTGRES_USER` (padrão `banket_user`): dono das tabelas, ignora RLS | Migrations e fluxos **sem empresa**: login, cadastro, verificação, convites, recuperação de senha, resolução do slug do formulário público, `membership`, health check |

O papel da aplicação é criado/atualizado por `scripts/migrate.mjs` (`ensureAppRole`) a cada subida: GRANT de
SELECT/INSERT/UPDATE/DELETE em todas as tabelas, sequences e EXECUTE em funções; `REVOKE` em `schema_migrations`
/`schema_seeds`. Em Docker o host do banco é `postgres:5432`; banco padrão `banket_db`.

### `src/lib/db.ts`

- `appPool` (max 10) usa `DATABASE_URL`; `systemPool` (max 3) usa `DATABASE_URL_SYSTEM`.
- Type parsers: `NUMERIC` e `INT8` viram `number` (valores monetários e `count(*)`).
- `withTenant(tenantId, db => …)`: abre transação, executa `set_config('app.current_tenant_id', tenantId, true)`
  (local à transação), roda `fn`, faz COMMIT/ROLLBACK e libera o client. **É assim que toda query de negócio é feita.**
- `tenantQuery(tenantId, sql, params)`: atalho para uma única query isolada.
- `withSystem(fn)` / `systemQuery(sql, params)`: conexão de sistema, sem tenant. Uso restrito aos fluxos acima.
- Tipo `Db = pg.PoolClient`: as funções de `server/` recebem `db` e nunca abrem conexão própria.

### Row Level Security

- Função `app_tenant_id()` lê `current_setting('app.current_tenant_id', true)`.
- Toda tabela de negócio tem `tenant_id` e passa por `aplicar_rls('tabela')`: `ENABLE` + `FORCE ROW LEVEL SECURITY`,
  política `tenant_isolation` com `USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())`
  e índice em `tenant_id`.
- `tenants`: só a própria linha (`id = app_tenant_id()`). `tenant_usuarios`: só vínculos do tenant.
  `usuarios`: só usuários vinculados ao tenant atual. `auth_tokens`: o app enxerga apenas `tipo = 'convite'` do tenant.
- **FKs não passam pelo RLS.** Ao gravar um id vindo do usuário, confirme que ele é visível no tenant antes
  (padrão: `validarReferencias` em `server/eventos.ts`; `definirTemplate` em `server/orcamento.ts`).

### Migrations (`scripts/migrate.mjs`)

- Aplica `db/migrations/*.sql` em ordem alfabética, **uma transação por arquivo**, registrando em `schema_migrations`.
  Com `--seed`, faz o mesmo com `db/seeds/*.sql` em `schema_seeds`.
- Roda automaticamente no `CMD` do contêiner antes do servidor (`node scripts/migrate.mjs && node ./dist/server/entry.mjs`).
- Banco criado antes do sistema de migrations (já tem `tenants`): marca `000_baseline` como aplicada.
- **Nunca edite uma migration já aplicada**; crie a próxima (`014_…`).
- **Compatibilidade com a versão anterior é obrigatória** (blue-green + rollback não desfaz migration): adicionar
  tabela/coluna nullable ou com default é ok; remover/renomear exige dois deploys (código para de usar → migration remove).
- Nova tabela de negócio: `tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE` + `SELECT aplicar_rls('tabela');`.
- Novo padrão de empresa: adicione em `aplicar_padroes_tenant*` (ver abaixo), idempotente (`IF NOT EXISTS`).

---

## Modelo de dados

Todas as PKs são `UUID DEFAULT gen_random_uuid()` (extensões `pgcrypto` e `uuid-ossp`). Datas: `created_at`/`updated_at`
`TIMESTAMP`; `eventos.data_evento` é `DATE` e horários são `TIME`. Unicidade de nomes é por empresa e sem diferenciar
maiúsculas (`UNIQUE (tenant_id, lower(nome))`).

### Visão geral dos relacionamentos

```
tenants 1─N tenant_usuarios N─1 usuarios            (papel + ativo por empresa)
tenants 1─1 configuracoes_tenant                    (parâmetros comerciais)
auth_tokens → usuarios / tenants                    (verificação, reset, link de acesso, convite)

clientes 1─N eventos N─1 status_orcamento           (status = coluna do Kanban)
eventos N─1 tipos_evento / categorias_evento / formatos_servico
categorias_evento N─N tipos_evento                  (categoria_evento_tipos)
eventos 1─N evento_checklist, evento_timeline, formulario_respostas
eventos 1─1 orcamentos 1─N orcamento_versoes        (conteúdo JSONB por versão)
orcamentos N─1 orcamento_templates                  (null = template padrão)

catalogo_secoes 1─N catalogo_itens N─1 categorias_item (principal/secundária), formatos_servico
cardapio_opcoes 1─N cardapio_opcao_secoes N─1 catalogo_secoes
cardapio_opcao_secoes 1─N cardapio_opcao_itens N─1 catalogo_itens
staff_servicos 1─N profissionais
formularios 1─N formulario_respostas → eventos, clientes
fin_categorias 1─N fin_contas N─1 eventos / clientes / estoque_movimentos   (contas a receber e a pagar)
eventos 1─1 pesquisa_envios 1─N pesquisa_respostas N─1 pesquisa_perguntas  (pesquisa de satisfação)
```

### SaaS e acesso

**`tenants`** — empresa cliente do SaaS. `nome`, `slug` (UNIQUE), `tipo_pessoa` (PF/PJ), `documento` (CPF/CNPJ,
UNIQUE quando informado: uma empresa por documento), `razao_social`, `email`, `telefone`, endereço desmembrado
(`cep`, `logradouro`, `numero`, `complemento`, `bairro`, `cidade`, `uf`; migration 040) e `endereco` (texto montado das
partes por `enderecoCompleto`, `lib/endereco.ts`, usado em propostas, `{empresa_endereco}` e Stripe), `logo_path`,
`segmento`, `porte`, `onboarding_completo`.

**`usuarios`** — conta global (pode pertencer a várias empresas). `nome`, `email` (UNIQUE, também `lower(email)`),
`senha_hash` (bcrypt via pgcrypto), `telefone`, `email_verificado_em`.

**`tenant_usuarios`** — vínculo. PK (`tenant_id`, `usuario_id`), `role` CHECK `owner | admin | usuario`, `ativo`.

**`auth_tokens`** — tokens de uso único. `tipo` CHECK `verificacao_email | reset_senha | convite | link_acesso`,
`token_hash` (SHA-256, UNIQUE), `email`, `usuario_id`, `tenant_id` (convites), `payload` JSONB (convite: `{nome, role}`),
`expira_em`, `usado_em`, `criado_por`. Validades: verificação 24 h, reset 1 h, link de acesso 15 min, convite 7 dias.

**`configuracoes_tenant`** — PK `tenant_id`. `validade_proposta_dias` (5), `criancas_isentas_ate` (5),
`criancas_meia_ate` (11), `espaco_padrao_id` (→ `espacos`, pré-selecionado em eventos novos e no formulário público),
`assinatura_nome/cargo/telefone`, `kanban_intervalo_meses` (NULL, 1, 3 ou 6), `tempo_resposta_horas` (2, 4, 6, 12, 24,
48 ou 72; padrão 48; migration 047), `whatsapp_avisos` (DDI+DDD+número), `whatsapp_avisos_ativo` (aceite) e
`whatsapp_avisos_tipos` (`novo_pedido | prazo_resposta | inbox | pesquisa`). `local_padrao`, `email_assunto` e
`email_corpo` ficaram **sem uso** (substituídos por `espaco_padrao_id` e por `email_modelos`; remover num deploy futuro).

**`email_modelos`** — modelos de e-mail (Configurações › Modelos de e-mail): `nome` (UNIQUE por empresa), `assunto`,
`corpo` (variáveis `{nome_cliente} {evento} {data_evento} {empresa} {valor_total} {versao}`), `padrao` (índice parcial:
um padrão por empresa), `ativo`, `ordem`. O padrão preenche o drawer de envio da proposta; qualquer modelo ativo pode
ser escolhido no envio, na resposta do Inbox e na mensagem nova.

### Configurações da empresa

**`status_orcamento`** — **as colunas do Kanban**. `nome`, `variante` CHECK `novo | negociacao | aprovado | recusado`,
`ordem`, `cor`. A variante dá a semântica usada pelo código: `novo` = entrada de pedidos; ao criar o orçamento o evento
vai para o primeiro `negociacao`; dashboard usa `aprovado`/`recusado` para conversão.

**`tipos_evento`** (`nome`, `descricao`, `slug`) — **fixos para o sistema inteiro** (migration 030): toda empresa tem
exatamente **Corporativo** (`slug = 'corporativo'`) e **Social** (`'social'`). Não há cadastro: o trigger
`tipos_evento_fixos` recusa outro nome e qualquer renomeação; o código identifica o tipo pelo `slug`.
**`categorias_evento`** (`nome`, `descricao`) — **Ocasiões** (Casamento, Aniversário…); ligada aos tipos via
**`categoria_evento_tipos`** (`categoria_id`, `tipo_evento_id`, `tenant_id`) — a matriz de toggles em Configurações ›
Ocasiões, que define as opções de ocasião no formulário do evento e no formulário de captação.
**`formatos_servico`** (`nome`, `descricao`, `ordem`) — Serviço volante, Buffet, Ilhas gastronômicas, Empratado, Coquetel.
**`categorias_item`** (`nome`, `tipo` CHECK `principal | secundaria`, `ordem`) — principal = tipo do alimento
(Salgado, Doce, **Bebida**); secundária = momento (Recepção, Entrada, Prato principal, Sobremesa). Seções cujos itens têm
categoria principal "Bebida" aparecem na aba Bebidas do orçamento.
**`espacos`** — locais onde os eventos acontecem (menu Espaços, todos os usuários). `nome` (UNIQUE por empresa), `tipo`
CHECK `proprio | terceiro`, `descricao`, `endereco`, `cidade`, `capacidade_min/max`, `contato_nome/telefone/email` e
`valor_referencia` (só terceiros: locação sugerida), `observacoes`, `ativo`, `ordem`. Próprio = locação calculada pelas
faixas; terceiro = valor de referência. Não pode ser excluído enquanto houver eventos nele (desative).
**`faixas_locacao`** (`espaco_id` → `espacos` CASCADE, `min_convidados`, `max_convidados` NULL = sem teto, `valor`,
`observacao`) — locação de um espaço **próprio** por faixa de convidados, sem sobreposição dentro do espaço. Faixas
antigas sem `espaco_id` contam como do espaço padrão (`COALESCE` nas leituras).

### Cardápio

**`catalogo_secoes`** — `nome`, `descricao`, `ordem`, `preco` (opcional), `unidade_cobranca` (`pessoa | unidade`).
**`estoque_itens`** — estoque da empresa: `nome` (UNIQUE por empresa), `tipo` (`consumivel | nao_consumivel`), `categoria`
(texto livre), `unidade` (`g | kg | ml | l | un`), `quantidade` (saldo; só muda por movimentação), `estoque_minimo`,
`custo_unitario` (custo médio), `local`, `observacoes`, `ativo`, `catalogo_item_id` (UNIQUE, → `catalogo_itens` SET NULL:
item do cardápio "gerenciado no estoque").
**`estoque_movimentos`** — `estoque_item_id` (CASCADE), `tipo` (`entrada | saida | ajuste` = contagem física), `razao`
(motivo, `lib/estoqueRazoes.ts`), `quantidade` (variação com sinal), `saldo_apos`, `custo_unitario` (pago na entrada; custo
médio do momento na saída, base do CMV), `fornecedor`, `documento` (NF), `evento_id`, `espaco_id`, `observacao`, `usuario_id`.
**`ia_analises`** — análises dos assistentes de IA: `evento_id` (CASCADE), `tipo` (`negociacao | cardapio`), `versao_numero`
(Assistente de Orçamentos), `contexto_md` (exatamente o que foi enviado à IA), `resultado` JSONB, `modelo`, `usuario_id`.
**`catalogo_itens`** — `secao_id` (NOT NULL, CASCADE), `nome` (UNIQUE por seção), `descricao`, `categoria_principal_id`,
`categoria_secundaria_id`, `formato_servico_id`, `custo_unitario`, `preco`, `unidade_cobranca`, `composicao`,
`restricoes TEXT[]` (`vegetariana, vegana, sem_gluten, sem_lactose, alergenicos`), `dados_operacionais TEXT[]`, `ativo`, `ordem`,
**`porcao_qtd`** + **`porcao_unidade`** (`g | kg | ml | l | un`): porção por pessoa, base da lista de compras do orçamento.
**`cardapio_opcoes`** — "opções prontas"/pacotes: `nome`, `descricao`, `preco_por_pessoa`, `duracao_horas`,
`formato_servico_id`, `tags TEXT[]`, `ativo`, `publico_busca` (exibida no perfil do Banket Busca; migration 042).
**`cardapio_opcao_secoes`** — seções da opção: `opcao_id`, `secao_id`, `titulo` (nome alternativo), `escolha_qtd`
("escolha N opções"), `preco`, `ordem`.
**`cardapio_opcao_itens`** — `opcao_secao_id`, `item_id`, `preco`, `ordem`; UNIQUE (`opcao_secao_id`, `item_id`).

### Staff

**`staff_servicos`** — função e regra de dimensionamento: `funcao`, `descricao`, `cache_diaria`, `hora_extra`, `auxilio`,
`por_evento`, `quantidade_fixa`, `convidados_por_profissional`, `minimo`, `incluir_por_padrao`, `tags`, `ativo`, `ordem`.
CHECK: precisa ser por evento, proporcional ou ter mínimo.
**`profissionais`** — base de profissionais: `nome`, `email`, `telefone`, `documento` (UNIQUE por empresa), `servico_id`
(especialidade), `chave_pix`, `observacoes`, `ativo`.

### Clientes e eventos

**`clientes`** — `tipo_pessoa` (PF/PJ), `nome`, `email` (UNIQUE por empresa em `lower`), `documento` (UNIQUE por empresa),
`telefone`, `endereco`, `observacoes`.

**`eventos`** — briefing completo e card do Kanban. `cliente_id`, `status_id` (→ `status_orcamento`, RESTRICT), `titulo`
(gerado se vazio: "Categoria – Cliente"), `tipo_evento_id`, `categoria_evento_id`, `formato_servico_id`,
`data_evento DATE`, `hora_inicio`, `hora_fim`, `duracao_evento_horas`, `duracao_alimentacao_horas`, `numero_convidados`,
`perfil_convidados`, `espaco_id` (→ `espacos`, SET NULL), `local_tipo` (`casa | externo`, derivado do espaço: próprio =
casa), `local_nome` (espelho do nome do espaço, ou texto livre em "Outro local"), `endereco`, `infraestrutura`, `verba_total`,
`verba_por_pessoa`, `verba_faixa` (faixa escolhida no formulário de captação, "Até R$ 5.000"; aparece como verba estimada quando não há valor; migration 051), `forma_pagamento`, `qualificacao` (`alta | media | baixa`), `responsavel_nome/email/whatsapp`,
`convite_experiencia`, `estilo_principal`, `estilo_secundario`, `bebidas_alcoolicas`, `bebidas_sem_alcool`,
`restricoes TEXT[]`, `compliance TEXT[]`, `staff_terceiros`, `comentario_cliente`, `origem` (`manual | formulario | busca | instagram`),
`criado_por`.

**`evento_checklist`** — `item`, `status` (`pendente | agendado | enviado | concluido`), `prazo`, `ordem`.
**`evento_timeline`** — histórico: `tipo` (`criado, editado, status, checklist, orcamento_criado, orcamento_versao,
pdf_gerado, email_enviado, email_recebido, documento_gerado, reuniao, formulario, financeiro, pesquisa, anotacao`), `descricao`, `dados JSONB`, `usuario_id` (null nos
registros do webhook). Sempre gravar via `registrarTimeline()` (`server/timeline.ts`).

### Orçamento e proposta

**`orcamentos`** — um por evento (`evento_id` UNIQUE NOT NULL, **sem CASCADE**: `excluirEvento` apaga o orçamento antes).
`versao_atual`, `valor_total` (espelho do total da versão atual), `template_id` (NULL = template padrão),
`mostrar_valor_total`, `data_vencimento`.

**`orcamento_versoes`** — `orcamento_id`, `numero` (UNIQUE por orçamento), `conteudo JSONB` (ver abaixo), `valor_total`,
`congelada`, `criado_por`, `pdf_path`, `pdf_gerado_em`, `enviado_em`, `enviado_para`. Índice parcial garante **uma única
versão não congelada** por orçamento.

**`orcamento_templates`** — visual do PDF: `nome`, `descricao`, `tags`, `padrao` (índice parcial: um padrão por empresa),
`fonte_titulo`, `fonte_corpo`, `cor_texto_primaria`, `cor_texto_secundaria`, `cor_fundo`, `logo_path`,
`capa_ativa`, `capa_imagem_path`, `capa_titulo`, `capa_conteudo`, `miolo_imagem_path`, `miolo_titulo`,
`miolo_introducao`, `rodape_logo_ativo`, `rodape_logo_posicao` (`esquerda | centro | direita`; o rodapé usa o `logo_path`),
`rodape_titulo`, `rodape_conteudo`, `contracapa_ativa`,
`contracapa_imagem_path`, `contracapa_titulo`, `contracapa_conteudo`.

**`orcamento_blocos_info`** — blocos de texto reutilizáveis: `chave` (UNIQUE por empresa), `titulo`, `pagina`
(`cardapio | bebidas | staff | informacoes | condicoes`), `texto` (marcação: `## Subtítulo`, `- item`, `**negrito**`,
linha em branco separa parágrafos → `lib/texto.ts`), `ativo_por_padrao`, `ordem`.

#### `orcamento_versoes.conteudo` (tipo `ConteudoOrcamento` em `lib/calculo/orcamento.ts`)

```jsonc
{
  "cabecalho": { "evento", "cliente", "contato", "telefone", "data_evento", "horario", "local",
                 "formato_servico", "duracao_evento", "duracao_alimentacao" },   // derivado do evento
  "pagantes": { "convidados", "criancas_meia", "criancas_isentas" },
  "cardapios": [{ "key", "opcao_id", "nome", "preco_base", "preco_pp_manual", "subtotal_manual",
                  "secoes": [{ "key", "secao_id", "nome", "escolha_qtd", "preco_catalogo", "preco_manual",
                               "itens": [{ "key", "item_id", "nome", "descricao", "selecionado",
                                           "preco_catalogo", "preco_manual", "restricoes": [] }] }] }],
  "bebidas": [{ "key", "ref_id", "nome", "descricao", "unidade": "pessoa|unidade", "quantidade",
                "preco_catalogo", "preco_manual", "subtotal_manual" }],
  "staff": [{ "key", "servico_id", "funcao", "regra": { RegraStaff }, "quantidade_manual", "valor_unit_manual" }],
  "locacao": { "incluir", "espaco_id", "espaco_nome", "faixa_id", "descricao", "valor_calc", "valor_manual" },
                                                 // espaco_id acompanha o evento na versão aberta; snapshot nas congeladas
  "extras": [{ "key", "descricao", "quantidade", "valor_unit" }],
  "informacoes_complementares": [BlocoInfo], "condicoes_gerais": [BlocoInfo],   // linhas label/valor, algumas "auto"
  "blocos_texto": [{ "key", "bloco_id", "titulo", "texto", "pagina" }],          // cópia do cadastro de blocos
  "lista_compras": [{ "key", "ref", "item_id", "nome", "grupo", "origem": "cardapio|bebida|manual", "unidade", "porcao",
                      "quantidade_calc", "quantidade_manual", "comprado", "observacao" }],   // uso interno, não vai à proposta
  "total_manual": null, "mostrar_valor_total": true, "observacoes": null,
  "totais": { "alimentos", "bebidas", "staff", "locacao", "extras", "total_calc", "total", "pagantes_equivalentes" }
}
```

Campos `*_calc` e `totais` são recalculados; `*_catalogo` são snapshots do preço no momento da inclusão; `*_manual`
são sobrescritas do usuário. O conteúdo é validado/normalizado por `conteudoSchema` (`server/orcamento.ts`), que aceita
conteúdo antigo ou parcial preenchendo padrões. Itens de cardápio e bebidas carregam `porcao_qtd`/`porcao_unidade`
(snapshot do catálogo; na versão em edição `sincronizarPorcoes` reaplica o cadastro atual). `lista_compras` é derivada
por `calcularListaCompras`: linhas `cardapio`/`bebida` nascem dos itens selecionados (`ref` = `item:<id>` ou `nome:<nome>`,
quantidade = porção × convidados; bebida por unidade = quantidade do orçamento; o mesmo item em dois cardápios soma) e só
guardam os ajustes do usuário (`quantidade_manual`, `comprado`, `observacao`); linhas `manual` são do usuário; linha
derivada cujo item saiu do orçamento desaparece.

### Formulários de captação

**`formularios`** — `nome`, `descricao`, `slug` (**UNIQUE global**, regex `^[a-z0-9]+(-[a-z0-9]+)*$`; a página pública
`/f/<slug>` descobre o tenant pelo slug), `ativo`, `config JSONB` (só os ajustes sobre o modelo), `mensagem_sucesso`,
`usar_no_busca` (formulário do pedido de orçamento no Banket Busca; no máximo um por empresa — sem marca, vale o ativo
mais antigo).
**`formulario_respostas`** — `formulario_id`, `evento_id`, `cliente_id`, `dados JSONB` (snapshot legível
`[{secao, chave, rotulo, valor}]`), `ip`.

### Documentos (contratos e formais)

**`documento_modelos`** — modelos editados por owner/admin: `nome` (UNIQUE por empresa), `descricao`, `titulo` (aceita
variáveis; vira o título da página e o nome do PDF), `corpo` (marcação simples com `{variaveis}`; toda variável que não
é do sistema vira campo a preencher ao gerar), `incluir_assinaturas`, `testemunhas`, `ativo`, `ordem` e a **identidade
visual própria** (`VisualDocumento`): `logo_path` (upload em `documentos/`), `logo_local` (`nenhum | cabecalho | rodape`),
`logo_alinhamento` (`esquerda | centro | direita`), `rodape_ativo`, `rodape_texto`, `fonte_titulo`, `fonte_corpo`
(lista `FONTES`), `cor_primaria` (títulos), `cor_secundaria` (detalhes), `cor_texto`. Página sempre A4 branca, sem imagem
de fundo. `template_id` ficou sem uso (migration 023).
**`documentos`** — cada documento gerado num evento: `evento_id` (CASCADE), `cliente_id`, `modelo_id`, `visual JSONB`
(snapshot do visual do modelo na geração: reimpressões saem iguais), `ano` + `numero` (UNIQUE por empresa: `2026/0007`,
sequencial por ano, lock consultivo na geração), `titulo`, `modelo_nome`, `corpo` (texto final com os dados aplicados),
`campos JSONB` (extras digitados), `incluir_assinaturas`, `testemunhas`, `pdf_path` (`documentos/{eventoId}/{id}.pdf`),
`pdf_gerado_em`, `criado_por`.

### Inbox (conversas por e-mail)

**`conversas`** — `canal` (`email | instagram`, migration 059). E-mail: uma por (evento, usuário dono), `evento_id`
obrigatório (CHECK `conversas_evento_por_canal`). Instagram: uma por pessoa e conta da empresa (`ig_conta_id` = conta que recebeu, `ig_contato_id` = IGSID; migration 060),
`evento_id` opcional (excluir o evento só solta a conversa, trigger `eventos_soltar_conversas_instagram`), `ig_username`,
`ig_nome`, `ig_foto_url`, `ig_perfil_em`, `ig_ultima_entrada_em` (janela de resposta), `ig_apresentou_em` (já recebeu a apresentação automática). Comuns: `evento_id` (CASCADE), `cliente_id`, `usuario_id` (quem enviou a
proposta ou iniciou; owner/admin veem todas, usuário comum só as suas), `assunto`, `token` (UNIQUE: endereço de resposta
`r-<token>@RESEND_INBOUND_DOMAIN`), `participantes TEXT[]` (e-mails do cliente), `ultima_mensagem_em`, `ultima_direcao`,
`ultimo_trecho`, `nao_lidas`, `arquivada`.
**`mensagens`** — cada e-mail: `conversa_id` (CASCADE), `direcao` (`entrada | saida`), `usuario_id` (remetente nas
saídas), `de`, `para TEXT[]`, `cc TEXT[]`, `assunto`, `texto`, `html` (recebido, já sem script/handlers), `message_id`,
`in_reply_to`, `referencias TEXT[]`, `resend_id` (UNIQUE parcial), `status` (`enviada | entregue | devolvida | falhou |
recebida`), `status_em`, `status_detalhe`, `anexos JSONB` (`[{nome, tipo, tamanho, path|null}]`), `lida_em`, `ig_mid` (id
da mensagem no Instagram, UNIQUE parcial: o eco do que a empresa enviou não duplica), `automatica` + `automacao` (enviada pelo sistema, ex.: `fluxo_proposta`; selo "Automática" e contagem do plano).
**`resend_events`** — eventos do webhook do Resend (`id` = svix-id, `type`, `payload`, `received_at`, `processed_at`,
`error`); RLS forçado sem política: só a conexão de sistema. Idempotência e reprocessamento dos pendentes.

### Google e reuniões

**`usuario_google`** — conta Google vinculada ao usuário (global, como `usuarios`; RLS forçado sem política: só a conexão
de sistema). PK `usuario_id`, `google_sub` (UNIQUE), `email`, `nome`, `refresh_token` e `access_token` **cifrados**
(`lib/cripto.ts`), `access_expira_em`, `escopos`, `agenda_ativa` (escopo `calendar.events` concedido + refresh token
guardado: pode agendar reuniões).
**`reunioes`** — reunião criada na agenda Google do organizador: `evento_id` (CASCADE, opcional), `cliente_id`, `usuario_id`
(organizador), `titulo`, `descricao`, `inicio`/`fim` TIMESTAMPTZ (interface em `America/Sao_Paulo`), `participantes TEXT[]`,
`local`, `google_event_id`, `meet_link`, `google_link`, `status` (`agendada | cancelada`).

### Financeiro

**`fin_categorias`** — plano de contas simples: `tipo` (`receber | pagar`), `nome` (UNIQUE por empresa e tipo), `ativo`,
`ordem`. Padrões em `aplicar_padroes_financeiro` (Venda de evento, Insumos e alimentos, Equipe e staff…).
**`fin_contas`** — cada conta/parcela: `tipo` (`receber | pagar`), `descricao`, `categoria_id` (SET NULL), `evento_id`
(SET NULL: excluir o evento não apaga o histórico financeiro), `cliente_id` (do evento), `fornecedor` (fornecedor ou
pagador avulso), `valor` (> 0), `vencimento DATE`, `forma_pagamento` (`pix | boleto | cartao_credito | cartao_debito |
transferencia | dinheiro | cheque | outro`), `documento`, `observacoes`, `origem` (`manual | plano | estoque`), `parcela`
(0 = entrada) + `parcelas`, `estoque_movimento_id` (SET NULL), `status` (`aberta | paga | cancelada`; **vencida** é
calculada: aberta com vencimento antes de hoje), `pago_em`, `valor_pago` (aceita juros/desconto; CHECK exige os dois
quando paga), `usuario_id`, `baixa_usuario_id`.

### Planos

**`planos`** — catálogo do próprio Banket (sem RLS; o papel do app só lê): `slug` (`busca` gratuito, `essencial`
R$ 89, `profissional` R$ 197, `prime` R$ 297, `master` R$ 449 — não público, contratado pela equipe, para grandes buffets
e redes —, `completo` interno; anual = 10 mensalidades; ilimitado (`-1`) só no Master e no Completo, migration 046), `nome`, `gratuito`, `publico`, `ativo`, `ordem`, `preco_mensal/anual`,
`trial_dias` (30), `recursos` JSONB (`{slug: true|false|int}`, `-1` = sem limite; slugs em `lib/planos/recursos.ts`),
`stripe_*` (padrão Hwesta, uso futuro). Valores versionados pela migration `031`.
**`tenants`** ganhou `plano_id`, `plano_pendente_id`, `trial_ate` (último dia do teste), `trial_iniciado_em`,
`trial_usado_em` (um teste por empresa), `trial_recusado_em`, `plano_rebaixado_em`, `origem_cadastro` (`site | busca`);
`usuarios.origem_cadastro`; `tenant_usuarios.bloqueado_plano_em` (vínculo desativado por excedente do plano).
**`tenant_plano_historico`** — uma linha por troca (`motivo`: cadastro, migracao, trial_iniciado, trial_encerrado,
upgrade, downgrade, hwesta, backoffice, assinatura, cancelamento; `origem`: app, hwesta, agendador, migracao, stripe).
**`plano_avisos`** — dedup dos e-mails do teste (PK tenant + chave `trial:<data>:d7|d1|d0`).
**`busca_upsell_eventos`** — funil de upsell: `tipo` (cadeado_visto, cta_clicado, planos_visitado, trial_iniciado,
trial_recusado, assinatura_concluida, rebaixado), `recurso`, `dados`.
**Assinatura (migration 039)**: `tenants` ganhou o espelho do Stripe — `stripe_customer_id`, `stripe_assinatura_id`,
`stripe_assinatura_status`, `cobranca_intervalo` (`mes | ano`), `forma_pagamento` (`cartao | pix`), `cartao_bandeira/
final/validade`, `periodo_fim`, `cancelar_no_fim`, `cancelar_em`, `cancelamento_motivo`; `plano_pendente_id` guarda o
plano escolhido no checkout até a confirmação. **`assinatura_faturas`** (RLS) — espelho das invoices: `stripe_id`
(UNIQUE), `assinatura_id`, `numero`, `status` (`draft|open|paid|void|uncollectible`), `valor`, `valor_restante`,
`vencimento` (Pix: due_date; cartão: data da cobrança), `pago_em`, `forma`, `motivo` (billing_reason), `cobranca`
(collection_method), `url_fatura`, `pdf_url`, `plano_id`. **`stripe_events`** — idempotência do webhook (RLS forçado
sem política: só sistema). `fn_tenant_entitlements` passou a devolver `origem_cadastro`, `assinatura_viva` e
`plano_pendente_id`; motivos novos no histórico: `plano_escolhido`, `inadimplencia`; funil: `checkout_iniciado`.
**`hwesta_entitlements`** passou a ser **override** por empresa (`capabilities` sobrepõe `planos.recursos`) e espelho
do último push; a verdade do plano é `tenants.plano_id`.

### Banket Busca (marketplace)

Tabelas da migration `032` (todas com RLS por empresa, exceto `busca_cidades`):
**`busca_cidades`** — municípios do IBGE com centroide (`ibge`, `nome`, `uf`, `slug` `campinas-sp`, `lat`, `lng`,
`capital`; migration `033`, 5.571 registros); índice GiST `ll_to_earth` e trigram em `busca_sem_acento(nome)`; leitura
liberada a todos. **`busca_perfis`** — um por unidade (ver abaixo): `slug` (UNIQUE global), dados públicos, `tipos_evento`/
`tipos_servico`/`restricoes` (slugs de `lib/busca/catalogos.ts`), região (`atende_domicilio`, `raio_km`, `espaco_proprio`,
endereço, `cidade_id`, `lat/lng`), capacidade, `etapa_concluida`, `publicado`, `completude`, `nivel` (`gratuito | cliente`,
sincronizado pelo `trocarPlano`), `nota_media`/`total_avaliacoes`/`taxa_resposta`, `excedentes` (tipos guardados no
rebaixamento), `slugs_antigos` (endereços anteriores, redirecionam 301; migration 036), `espaco_id` (→ `espacos`, SET NULL:
espaço da unidade). **Um perfil por unidade** desde a migration 037: a conta (tenant) é a empresa e cada filial tem o seu
perfil, ligado ao espaço da unidade (quem só atende em domicílio fica sem espaço); empresa comum tem um só. A tela `/busca`
ainda edita o primeiro perfil (`carregarPerfil` por `created_at`); limites do plano (fotos, tipos) valem por empresa.
**`busca_importacao`** — perfis vindos da importação (`scripts/importar-busca.mjs`): `perfil_id` (UNIQUE), `place_id`
(Google Maps, UNIQUE: reimportar não duplica), `lote` (arquivo), `dados` (linha original, sem nota/avaliações do Google).
Empresas importadas têm `tenants.origem_cadastro = 'importacao'`, plano Busca, **nenhum usuário** e nenhum padrão
(`aplicar_padroes_*`) até serem reivindicadas. **`busca_perfil_cidades`** (cidades atendidas), **`busca_pacotes`** e `busca_perfis.valor_minimo` (**sem uso**
desde a migration 034: o Busca não tem pacotes nem divulga preço; remover num deploy futuro), **`busca_fotos`** (`path` do
storage `busca/…` ou estático `/busca-demo/…`, `tags` = grupos de fotos por evento, `capa`, `bloqueado_plano_em`), **`busca_bloqueios`** (datas indisponíveis),
**`busca_pedidos`** (um por buffet escolhido; `grupo_id` junta o mesmo pedido; `evento_id`, `cliente_id`, `conversa_id`),
**`busca_avaliacoes`** (uma por pedido, link com `token_hash`), **`busca_metricas_dia`** (aparições, visualizações,
cliques por dia). `eventos.origem` aceita `busca`. Extensões: `cube`, `earthdistance`, `unaccent`, `pg_trgm`.

### Pesquisa de satisfação

**`pesquisa_config`** — PK `tenant_id`: `titulo`, `introducao`, `agradecimento` (página pública), `email_assunto`,
`email_corpo` (variáveis `{nome_cliente} {evento} {data_evento} {empresa} {link_pesquisa}`), `lembrete_dias` (0–90).
**`pesquisa_perguntas`** — questionário da empresa: `tipo` (`nps` 0–10 · `nota` 1–5 · `escolha` · `multipla` · `texto`),
`texto` (aceita `{empresa}`/`{evento}`), `ajuda`, `opcoes TEXT[]`, `obrigatoria`, `ativa`, `ordem`. Índice parcial: no
máximo **uma pergunta NPS** por empresa. Padrões em `aplicar_padroes_pesquisa` (NPS, 5 notas de CSAT, expectativa,
duas abertas, autorização de depoimento).
**`pesquisa_envios`** — um link por evento (`evento_id` UNIQUE, CASCADE): `token` (UNIQUE, 32 caracteres base64url),
`enviado_para TEXT[]`, `enviado_em`, `envios`, `enviado_por`, `respondida_em`, `nps` (cópia da nota para agregação), `ip`;
avaliação no Banket Busca (migration 047): `nota_busca` (média CSAT 1–5; sem CSAT, 1 + NPS × 0,4), `depoimento` (1ª
aberta com 20+ caracteres, só com "Sim" na pergunta de autorização de depoimento), `depoimento_nome` ("Mariana S."),
`busca_oculta`, `busca_resposta`, `busca_resposta_em`.
**`pesquisa_respostas`** — `envio_id` (CASCADE), `pergunta_id` (SET NULL), `tipo` e `pergunta_texto` copiados na
resposta, `ordem`, `nota`, `opcoes TEXT[]`, `texto`.

### Funções SQL

| Função | O que faz |
|---|---|
| `app_tenant_id()` | tenant da transação (base de todas as políticas) |
| `aplicar_rls(tabela)` | RLS forçado + política `tenant_isolation` + índice em `tenant_id` |
| `aplicar_padroes_tenant(id)` | `configuracoes_tenant`, 4 status do Kanban, tipos Social/Corporativo, 5 formatos, categorias de item, espaço próprio "Nosso espaço" (padrão) com 4 faixas de locação |
| `aplicar_padroes_tenant_proposta(id)` | template padrão + blocos Crianças, Hora adicional, Formas de pagamento |
| `aplicar_padroes_formulario(id)` | formulário "Formulário de contato" com slug `contato-xxxxxx` |
| `aplicar_padroes_email_modelos(id)` | modelo "Proposta padrão" a partir de `email_assunto`/`email_corpo` |
| `aplicar_padroes_documentos(id)` | modelo "Contrato de prestação de serviços" (texto genérico de exemplo) |
| `aplicar_padroes_financeiro(id)` | categorias iniciais de contas a receber e a pagar |
| `aplicar_padroes_pesquisa(id)` | `pesquisa_config` (textos e e-mail) + questionário inicial (NPS, CSAT, escolhas, abertas) |
| `fn_tenant_entitlements(id)` | **fonte única do plano**: `{sem_plano, plano_slug, gratuito, trial, trial_vencido, trial_usado, recursos, override}` (SECURITY DEFINER, datas em São Paulo); atalhos `fn_tenant_pode(id, recurso)` e `fn_tenant_limite(id, recurso)` |
| `aplicar_padroes_cardapio_staff(id)` | 8 seções do cardápio (Entradas, Prato Principal, Acompanhamentos, Saladas, Sobremesas, Bebidas não alcoólicas, Bebidas alcoólicas, Coffee Break) e 9 serviços de staff de exemplo com cachê zerado (Garçom 1/15 mín. 2, Chefe de salão por evento, Recepcionista 1/100, Barman 1/80, Sommelier por evento, Chef de cozinha por evento, Auxiliar de cozinha 1/30, Churrasqueiro 1/50, Auxiliar de limpeza 1/100; Barman, Sommelier e Churrasqueiro fora do padrão do orçamento); só quando a empresa não tem nenhum (migrations 052 e 055). É a referência de uso de toda conta nova |
| `aplicar_padroes_tenant_completo(id)` | chama as oito acima; usado no cadastro de empresa nova e na reivindicação do Busca |

### Histórico das migrations

| Arquivo | Mudança |
|---|---|
| `000_baseline` | schema original multi-tenant (UUID), RLS inicial |
| `001_seguranca_rls` | `app_tenant_id()`, RLS forçado com WITH CHECK em tudo, RLS nas tabelas SaaS |
| `002_clientes` | PF/PJ, documento, endereço, unicidades por empresa |
| `003_saas_auth` | `aplicar_rls()`, dados da empresa, papéis owner/admin/usuario, `ativo`, `auth_tokens` |
| `004_configuracoes` | status do orçamento vira coluna do Kanban (`eventos.status_id`), remove `pipeline_colunas`; formatos, categorias de item, faixas de locação, `configuracoes_tenant`, `aplicar_padroes_tenant` |
| `005_cardapio` | seções/itens com preço, categorias e restrições; `orcamento_opcoes` → `cardapio_opcoes` normalizado |
| `006_staff` | `staff_servicos`, `profissionais` |
| `007_eventos` | briefing completo, `data_evento` DATE + horas, checklist, timeline; remove cardápio/equipe por evento |
| `008_orcamento_versoes` | versões numeradas com snapshot JSONB; status sai do orçamento |
| `009_templates_blocos` | template redesenhado (imagens como path, textos de capa/miolo/rodapé/contracapa), blocos com `pagina` e `texto` |
| `010_indices_agenda_dashboard` | índices por data, criação e envio |
| `011_formularios` | formulários públicos e respostas |
| `012_kanban_intervalo` | `kanban_intervalo_meses` |
| `013_auth_autoatendimento` | token `link_acesso`, `usuarios.telefone`, documento de tenant único |
| `014_template_rodape_logo` | `rodape_logo_ativo` + `rodape_logo_posicao`; `rodape_logo_path` fica sem uso (remover num deploy futuro) |
| `015_template_fundos_ia` | galeria `template_fundos_ia` (fundos gerados por IA, status gerando/pronto/erro) |
| `016_fase4_ux` | `eventos.motivo_perda`/`fechado_em` (etapas recusado/aprovado), `evento_timeline.retorno_em` (anotações), `tenant_usuarios.ocultar_primeiros_passos` |
| `017_hwesta_integracao` | `tenants.status`/`suspenso_em`/`suspenso_motivo` (kill-switch do Manager), `hwesta_entitlements` (snapshot do plano, RLS por tenant), `hwesta_events` (eventos recebidos, só conexão de sistema) |
| `018_cores_etapas_design_system` | cores padrão das etapas do funil nos tons do design system (`#B0A194`, `#E35336`, `#5E8B65`, `#3A302A`); só troca etapas que ainda tinham a cor padrão antiga; `aplicar_padroes_tenant` passa a criar com as novas |
| `019_espacos` | tabela `espacos`; `faixas_locacao.espaco_id`, `configuracoes_tenant.espaco_padrao_id`, `eventos.espaco_id`; backfill de um espaço próprio por empresa (nome = `local_padrao` ou "Nosso espaço") com as faixas e os eventos "na casa"; `aplicar_padroes_tenant` cria o espaço |
| `020_email_modelos` | tabela `email_modelos` (um padrão por empresa), `aplicar_padroes_email_modelos` (backfill "Proposta padrão" a partir de `email_assunto`/`email_corpo`), `aplicar_padroes_tenant_completo` com 4 chamadas |
| `021_inbox` | `conversas`, `mensagens` (RLS) e `resend_events` (só sistema) |
| `022_documentos` | `documento_modelos` e `documentos`; `aplicar_padroes_documentos` (contrato de exemplo em toda empresa); `aplicar_padroes_tenant_completo` com 5 chamadas |
| `023_documentos_visual` | identidade visual própria dos modelos de documento (logo e posição, rodapé, fontes, três cores) e `documentos.visual` (snapshot); `template_id` sem uso |
| `024_porcoes_lista_compras` | `catalogo_itens.porcao_qtd`/`porcao_unidade` (porção por pessoa; a lista de compras fica em `orcamento_versoes.conteudo.lista_compras`) |
| `025_google_reunioes` | `usuario_google` (conta Google e tokens cifrados; só sistema) e `reunioes` (RLS) |
| `027_ia_analises` | `ia_analises` (análises de IA por evento: contexto .md + resultado JSON) e `estoque_itens.validade` |
| `026_estoque` | `estoque_itens` (saldo, mínimo, custo médio, ligação com o cardápio) e `estoque_movimentos` (motivo, NF, evento, espaço) |
| `028_financeiro` | `fin_categorias`, `fin_contas` (RLS), `aplicar_padroes_financeiro` (backfill em toda empresa), `aplicar_padroes_tenant_completo` com 6 chamadas |
| `029_pesquisas` | `pesquisa_config`, `pesquisa_perguntas`, `pesquisa_envios`, `pesquisa_respostas` (RLS), `aplicar_padroes_pesquisa` (backfill), `aplicar_padroes_tenant_completo` com 7 chamadas |
| `031_planos` | catálogo `planos` (Busca, Essencial, Profissional, Prime, Completo), plano e teste em `tenants`, `tenant_plano_historico`, `plano_avisos`, `busca_upsell_eventos`, `fn_tenant_*`; backfill de todas as empresas no Completo |
| `032_busca` | tabelas do Banket Busca, extensões de geolocalização e texto, `eventos.origem` com `busca` |
| `033_busca_cidades` | 5.571 municípios com centroide (fonte kelvins/municipios-brasileiros, dados do IBGE) |
| `034_busca_sem_pacotes` | cadastro do perfil em 6 etapas (sem pacotes nem preço): recalcula `etapa_concluida` (6 = publicado) e `completude` com os pesos novos |
| `062_instagram_fluxo_proposta` | fluxo de geração de proposta no Direct: `instagram_fluxo_config` (perguntas, apresentação, abertura, encerramento por conta) e `instagram_fluxos` (estado por conversa, um em andamento; RLS), `mensagens.automatica`/`automacao`, `conversas.ig_apresentou_em`, `eventos.origem` aceita `instagram`, recurso `instagram_automacao_mes` (Profissional 1.000, Prime 5.000, Master/Completo sem limite) |
| `063_instagram_atendimento_automatico` | atendimento automático no Direct: `instagram_atendimento_situacoes` (liga/desliga e abordagem por conta e situação) e `instagram_atendimento_log` (cada decisão; RLS), `mensagens.automacao_detalhe` |
| `061_instagram_recursos_mensagens` | recursos por conta do Instagram (`mensagens_prontas_ativo`, `fluxo_proposta_ativo`, `atendimento_automatico_ativo`) e `instagram_mensagens_prontas` (título, texto ≤ 1.000, ordem, ativa; RLS) |
| `060_instagram_varias_contas` | várias contas do Instagram por empresa (uma por unidade: `instagram_contas.espaco_id`), desligar sem apagar (`desconectado_em`, token NULL), matriz `instagram_acessos` (usuário × conta, `ver`/`gerenciar`; backfill: quem conectou + proprietários) e `conversas.ig_conta_id` (conversa única por empresa + conta + contato) |
| `059_inbox_instagram` | Direct no Inbox: `conversas.canal`, `evento_id` opcional só no Instagram (CHECK), contato e janela (`ig_*`), índice único (empresa, contato), trigger que solta a conversa do Instagram ao excluir o evento; `mensagens.ig_mid`; `instagram_events.error`/`tentativas` |
| `058_instagram_contas` | `instagram_contas` (Instagram conectado pela empresa: conta, token cifrado de 60 dias, webhook; RLS) |
| `057_instagram_events` | `instagram_events` (eventos do webhook do Instagram guardados brutos, idempotentes; só conexão de sistema) |
| `056_busca_reivindicacao_conversao` | `busca_reivindicacoes.crm_card_id`/`crm_card_url` (card do pedido de assumir no Board de Conversão do Manager) |
| `055_padroes_staff_completo` | `aplicar_padroes_cardapio_staff` com os 9 serviços de staff (contas novas; sem backfill) |
| `054_busca_reivindicacao_privacidade` | `busca_reivindicacoes.privacidade_id` (pedido na Privacidade do Manager) e `privacidade_fechado_em` (desfecho informado) |
| `052_padroes_cardapio_staff` | `aplicar_padroes_cardapio_staff` (seções do cardápio e staff de demonstração) em `aplicar_padroes_tenant_completo`; backfill nas empresas sem nenhum cadastro (fora as importadas sem dono) |
| `051_eventos_verba_faixa` | `eventos.verba_faixa` + backfill a partir do snapshot das respostas do formulário |
| `050_manager_ro` | leitura direta pelo Manager Hwesta: `acessos_dia` (acesso diário, gravado por `lib/acessos.ts` no middleware), schema `manager_ro` com as views de contrato (mesmas colunas do Yosp) e o papel `manager_reader` (NOLOGIN; senha fora do git). Mudou tabela usada por view? Mantenha a view (ver INTEGRACAO_HWESTA.md) |
| `048_essencial_busca_personalizado` | Essencial com os recursos do Busca do Profissional (Perfil Personalizado em todos os planos pagos; o Simples fica só no plano Busca) e descrição do plano |
| `047_busca_ranking_avaliacoes_whatsapp` | `busca_metricas_dia.cliques_contato`, `busca_perfis.ultima_resposta_em`, tempo de resposta e avisos do WhatsApp em `configuracoes_tenant`, avaliação do Busca em `pesquisa_envios` + `busca_recalcular_avaliacoes(tenant)`, `whatsapp_mensagens` (RLS) e `whatsapp_events` (só sistema) |
| `046_planos_precos_master` | preços (89/197/297; anual 10×), limites do Profissional e do Prime (ilimitado só no Master) e o plano Master (R$ 449, não público) |
| `045_planos_descricoes` | descrições dos planos sem o termo "Concierge", com Banket Busca Simples/Personalizado |
| `044_busca_simples_personalizado` | Busca em dois níveis: Essencial com os recursos do Busca do gratuito (Perfil Simples); `busca_personalizado` em Profissional, Prime e Completo; `busca_perfis.nivel` passa a seguir o recurso |
| `043_formulario_busca` | `formularios.usar_no_busca` (índice único parcial por empresa): o formulário que abre no pedido de orçamento do perfil no Banket Busca |
| `040_empresa_endereco` | endereço da empresa desmembrado em `tenants` (CEP, logradouro, número, complemento, bairro, cidade, UF); o texto antigo vai para o logradouro |
| `039_assinatura_stripe` | espelho do Stripe em `tenants`, `assinatura_faturas`, `stripe_events`; motivos `plano_escolhido`/`inadimplencia`, funil `checkout_iniciado`, `plano_avisos.chave` 80; `fn_tenant_entitlements` com origem e assinatura |
| `038_busca_reivindicacao` | `auth_tokens.tipo` aceita `reivindicacao`; `busca_reivindicacoes` (fila da equipe) e `busca_exclusoes` (buffets que saíram), só conexão de sistema |
| `037_busca_unidades_importacao` | `busca_perfis` sem unicidade por empresa (um perfil por unidade) + `espaco_id`; `tenants.origem_cadastro` aceita `importacao`; tabela `busca_importacao` |
| `042_cardapio_publico_busca` | `cardapio_opcoes.publico_busca`: só as opções marcadas aparecem no perfil do Busca |
| `041_busca_endereco_escolhido` | `busca_perfis.slug_escolhido`: endereço escolhido pela empresa não acompanha mais o nome |
| `036_busca_endereco_perfil` | endereço do perfil = id (UUID) sem o recurso `busca_slug`; `busca_perfis.slugs_antigos` para os redirecionamentos 301 |
| `035_busca_fotos_thumb` | fotos de demonstração (`/busca-demo/*.svg`) viram a imagem padrão `/thumb-buffet.webp` |
| `030_tipos_evento_fixos` | `tipos_evento.slug` (`corporativo`/`social`, único por empresa); garante os dois tipos em toda empresa, remove os demais (eventos vão para Social) e trava cadastro/renomeação por trigger |

### Seeds (somente dev, `--seed`)

`001` tenant Banket + usuários · `002` tenant "Outro Buffet" (isolamento) · `003` ajuste de tipos/categorias demo ·
`004` catálogo e opções a partir de `public/ref` · `005` staff e profissionais · `006` eventos demo · `007` template e
blocos no estilo dos PDFs de referência · `008` usuário `operacao@` (papel usuario) · `009` espaço de terceiro "Sede
TechCorp" ligado ao evento corporativo · `010` empresa "Buffet Gratuito Demo" no plano Busca
(`gratuito@buffetgratis.com.br`, owner) · `011` Banket Busca: 10 buffets fictícios em SP, Campinas, Santo André e ABC
(4 clientes, um em teste; 5 gratuitos publicados; 1 incompleto), com fotos (todas a imagem padrão `thumb-buffet.webp`), avaliações,
métricas, pedidos e opções de cardápio dos clientes (usuários `contato@<buffet>.test`, senha `Banket.2026`).
`_legacy_*` são ignorados.

---

## Autenticação, sessão e autorização

### Sessão
- Cookie `banket_session` (ou `banket_sessao` no domínio de `COOKIE_DOMAIN`, para valer também no host do Busca;
  leitura sempre por `lerTokenSessao`) (httpOnly, `sameSite=lax`, `secure` em produção), JWT HS256 de **7 dias** com
  `sub`, `nome`, `email`, `tenant_id`, `role`. `JWT_SECRET` obrigatório, mínimo 32 caracteres.
- A cada requisição o middleware chama `getMembership(usuario, tenant)` (conexão de sistema, cache de 30 s): se o vínculo
  foi desativado/removido, a sessão cai na hora; o papel e o nome vêm do banco, não do JWT. Após mudar papel/ativo,
  chame `invalidateMembership()`.
- Usuário com várias empresas troca a ativa por `POST /api/sessao/empresa` (reemite o JWT); lista em `empresasDoUsuario`.
- A conferência da sessão (JWT + vínculo ativo + emitida depois da última troca de senha) é `conferirSessao`
  (`lib/membership.ts`), usada pelo middleware e por `GET /api/ajuda/sessao` (Central de Ajuda).

### Middleware (`src/middleware.ts`)
- Públicas: `/auth/*`, `/f/*`, `/p/*` (pesquisa de satisfação pelo token), `/vitrine*` (páginas públicas do Banket
  Busca), `/api/vitrine/*` (API pública da vitrine), `/busca-media/*` (fotos do Busca: só `busca/<uuid>.png|jpg|webp`), `/api/public/*`, `/api/hwesta/*` (Bearer do Manager), `/api/webhooks/*` (assinatura
  Svix do Resend e Stripe-Signature do Stripe conferidas na rota), `/print/*` (exige print token), `/_astro/*`, `/_image`, `/api/health` e estáticos
  de `/public`. **`/uploads/*` é sempre protegido** e só serve arquivos do tenant da sessão.
- Sem sessão: páginas redirecionam para `/auth/login?next=…`; `/api/*` responde 401 JSON.
- `/configuracoes*`, `/api/configuracoes*`, `/financeiro*`, `/api/financeiro*` e a aba `/eventos/:id/financas`: só
  `owner` e `admin` (403 / redirect para o dashboard).
- **Plano** (depois do papel): `locals.plano` = `entitlements(tenant)` (cache 15 s). Teste vencido depois de D+1 12h
  rebaixa na hora (sem assinatura no Stripe; com assinatura, quem decide é `server/assinatura.ts`). `/` e `/dashboard`
  sem o recurso `propostas` vão para `/busca`, ou para `/planos?teste=1` se a empresa veio do site e ainda não escolheu
  o plano do teste (`deveEscolherPlano`). Rota de módulo fora do plano
  (`recursoDaRota`, `lib/planos/rotas.ts`): API/print → `403 {code: 'RECURSO_FORA_DO_PLANO', recurso, upgrade_url}`;
  página → `<início do plano>?bloqueado=<recurso>`, que abre o painel de upsell. Livres: `/busca`, `/planos`, `/conta`,
  `/suporte`, `/api/sessao`, `/api/planos`, `/api/assinatura`, `/configuracoes/financeiro`, `/uploads`.
- `/api/ajuda/sessao` passa pelo middleware sem flash nem plano: a rota confere a sessão sozinha e responde sem corpo
  200 (sessão válida), 401 (sem sessão) ou 403 (empresa suspensa). É o `auth_request` do Nginx para `/ajuda/`.
- Cabeçalhos: `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options: SAMEORIGIN`
  (exceto `/f/*`, que pode ser incorporado no site do buffet), HSTS em produção.
- CSRF: `security.checkOrigin` do Astro; `allowedDomains` confia no `X-Forwarded-*` só para `app.banket.com.br` e localhost.

### Papéis
| Papel | Rótulo | Pode |
|---|---|---|
| `owner` | Proprietário | tudo, inclusive gerenciar/convidar proprietários |
| `admin` | Administrador | Configurações, usuários (exceto proprietários) |
| `usuario` | Usuário | operação do dia a dia, sem Configurações |

Regras em `server/usuarios.ts`: ninguém altera o próprio papel nem se desativa/remove; a empresa sempre mantém pelo menos
um owner ativo; remover um membro apaga só o vínculo (a conta pode pertencer a outras empresas).

### Autoatendimento (`server/autoatendimento.ts`, conexão de sistema)
1. **Cadastro** (`/auth/cadastro`): nome+sobrenome, e-mail, senha (política: 8–128 caracteres, letras, números e símbolo),
   aceite de termos. Cadastro não confirmado anterior é sobrescrito. Envia e-mail de verificação (24 h).
2. **Verificação** (`/auth/verificar?token=`): marca `email_verificado_em`; se já tem empresa, entra; senão emite o cookie
   `banket_onboarding` (JWT 2 h, `path=/auth`) e leva a `/auth/cadastro-complemento`.
3. **Empresa nova**: PF (CPF) ou PJ (CNPJ + razão social), celular e nome do buffet; **sem endereço** (ele fica só em
   Configurações › Empresa). CPF/CNPJ validados e únicos entre empresas
   (quem já tem empresa entra por convite). Cria o tenant com slug único, aplica `aplicar_padroes_tenant_completo`,
   preenche a assinatura e vincula como `owner`.
4. **Login** (`/auth/login`): senha checada no Postgres (`crypt`). Resultados: sessão, onboarding, e-mail não verificado
   (`/auth/validacao` reenvia) ou inválido.
5. **Recuperação de senha** (`/auth/recuperacao` → `/auth/redefinir`, 1 h) e **link de acesso sem senha**
   (`/auth/link-acesso` → `/auth/entrar`, 15 min). Nenhum desses fluxos revela se o e-mail existe.
6. **Convite** (Configurações › Usuários): token de 7 dias; aceite em `/auth/cadastro-convidado` (`server/convites.ts`).
7. **Login com o Google** (`/auth/google` → consentimento → `/auth/google/callback`; `lib/google.ts`, `server/googleConta.ts`):
   só aparece com `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET`. O `state` é um JWT de 10 min (`google-oauth:` + `JWT_SECRET`)
   com um nonce que também vai no cookie `banket_google_nonce` (evita login CSRF). O consentimento já pede o escopo
   `calendar.events` com acesso offline: quem entra com o Google ativa a agenda para agendar reuniões. A conta é achada
   pelo `sub`, senão pelo e-mail confirmado pelo Google (vinculando e marcando o e-mail como verificado), senão é criada
   (senha aleatória; "Esqueceu a senha" define uma). Em **Minha conta › Conta Google** o usuário vincula/desvincula a conta
   (`GET /api/google/vincular`, `?agenda=1` força `prompt=consent` para obter um refresh token novo) e vê se a agenda
   está ativa. Tokens ficam cifrados em `usuario_google`; `accessTokenAgenda` renova pelo refresh token e, se o Google
   revogou (`invalid_grant`), desativa a agenda e pede para reativar.

Tokens: 32 bytes aleatórios em base64url; só o SHA-256 é gravado; emitir um token invalida os anteriores do mesmo tipo.

### Limites de tentativas (`lib/rateLimit.ts`, memória, por instância)
| Fluxo | Limite |
|---|---|
| Login | 10 senhas erradas / 15 min por IP+e-mail; 30 / 15 min por IP (acertos não contam e zeram) |
| Cadastro | 20 / hora por IP |
| Recuperação e link de acesso | 10 / hora por IP e 3 / 15 min por e-mail |
| Reenvio de verificação | 3 / 15 min por IP+e-mail |
| Formulário público | 5 envios / 10 min por slug+IP, mais honeypot `_website` |

O IP vem de `X-Real-IP` ou do **último** item de `X-Forwarded-For` (os primeiros podem ser forjados).

---

## Funcionalidades (módulos e rotas)

Navegação lateral (`components/Sidebar.astro`) — inclui **Estoque** antes de Staff: Dashboard, Propostas (página "Painel de Propostas", o Kanban; com o
contador de pedidos ainda na etapa de entrada, `contarPedidosNovos`, que cai quando o card é movido), Inbox (com o
contador de não lidas; os dois calculados no `AppLayout`), Cardápios, Clientes, Agenda, Formulários, **Financeiro** (só admin), Estoque, Staff, Espaços,
Templates, Documentos, **Pesquisas**, Banket Busca, Configurações (só admin), **Ajuda** (`/ajuda/`, a Central de Ajuda,
fora do app), Suporte.

### Dashboard — `/dashboard` (`server/dashboard.ts`)
Indicadores por período de entrada do pedido (30, 90, 365 dias ou tudo): eventos e valor por status, pedidos recebidos,
pipeline em negociação, aprovados, recusados, taxa de conversão, ticket médio, próximos eventos e **orçamentos parados**
(enviados há mais de 7 dias sem mudança). Valor do evento = total da versão atual do orçamento. Também mostra
"primeiros passos" para empresas novas.

### Fase 4 de UX (resumo do que existe além do descrito abaixo)
- **Etapas de fechamento**: mover para `recusado` pede o motivo e `aprovado` a data (`EtapaDialogo`, `moverEvento`
  com extras); sair da etapa limpa `motivo_perda`/`fechado_em`. A faixa do resumo troca etapa via fetch com Desfazer.
- **Anotações**: linha do tempo aceita anotações manuais (`registrarAnotacao`, tipo `anotacao`) com `retorno_em`;
  o dashboard lista os "Retornos combinados". Primeiros passos para todos, com "Ocultar" por usuário.
- **Formulários**: `/f/:slug?previa=1` mostra prévia ao dono logado (até inativo, sem envio); respostas com
  detalhe, filtro por período e CSV (`/formularios/:id/respostas-exportar`); "Compartilhar" com QR (lib `qrcode`),
  iframe e WhatsApp; confirmação por e-mail a quem preencheu; rascunho em `sessionStorage`.
- **Importação CSV** (`server/importacao.ts` + `lib/csv.ts`): `/clientes/importar` e `/cardapio/importar`
  (modelo para baixar; válidas entram, inválidas voltam por linha; seções criadas pelo nome).
- **Minha conta** (`/conta`, `server/conta.ts`, conexão de sistema): perfil, troca de senha, empresas, **Conta Google**
  (vincular/desvincular, situação da agenda, "Ativar agenda").
- **Termos**: `/termos` e `/privacidade` (públicas), aceite com link no cadastro/convite.
- **Login**: "Manter conectado" (cookie de sessão vs 7 dias, `setSessionCookie(…, persistente)`).
- **Categorias de item**: em Cardápios › Categorias (`/cardapio/categorias`); Configurações ficou com Ocasiões.
- **Prévias**: `/eventos/:id/orcamento/previa` (proposta) e a prévia real no editor de template, ambas via
  `/print/*` com print token; `FileUpload` comprime imagem no navegador (`comprimirKb`).

### Quadro de vendas (eventos) — `/eventos` (`server/eventos.ts`)
- Kanban com colunas = `status_orcamento` (arrastar e soltar → `PATCH /api/eventos/:id/status`, registra na timeline)
  e visão em lista paginada. Filtros: busca (título, cliente, responsável, local), período, tipo, formato, status.
- Intervalo de trabalho do Kanban (`kanban_intervalo_meses`): hoje até +N meses, eventos sem data sempre aparecem;
  datas escolhidas no filtro substituem o intervalo. Datas relativas usam `America/Sao_Paulo`.
- Exportação CSV (`/eventos/exportar`, separador `;` para o Excel em português).
- Evento (`/eventos/novo`, `/eventos/:id`, `/editar`): briefing completo, cliente existente ou novo no mesmo formulário.
  O local é um select de **Espaço** (nossos espaços, de terceiros ou "Outro local" com nome/endereço livres); o espaço
  padrão da empresa já vem selecionado. Abas do `EventoLayout`: resumo, **Orçamento** (sub-abas: itens, informações, condições, prévia, lista de compras, Assistente de Orçamentos IA), **Assistente de Negociação IA**, Informações complementares,
  Condições gerais, **Mensagens** (Inbox do evento), **Documentos** (contratos gerados), **Finanças** (só admin), Linha do tempo.
- Checklist operacional por evento (degustação, laudos, documentos) com status e prazo.
- Mudanças relevantes (data, convidados, cliente, espaço, status) vão para a linha do tempo.

### Espaços — `/espacos`, `/espacos/:id` (`server/espacos.ts`, `components/espacos/EspacoDrawer.astro`)
Cadastro dos locais onde os eventos acontecem, visível a todos os usuários. **Nosso espaço** (próprio): dados gerais,
capacidade e, no detalhe, as **faixas de locação** por número de convidados (antes em Configurações › Locação).
**Espaço de terceiro**: contato e valor de referência da locação. Espaços entram no select do evento, no select da seção
Locação do orçamento e no "Espaço padrão" de Configurações › Empresa. Excluir é bloqueado com eventos vinculados
(desative). O formulário público "no nosso espaço" aponta para o espaço padrão.

### Orçamento — `/eventos/:id/orcamento` (`server/orcamento.ts`, `lib/calculo/orcamento.ts`, `components/orcamento/*`)
- Criar o orçamento gera a **versão 01** com conteúdo inicial (staff marcado como padrão, blocos ativos por padrão,
  locação pelo espaço do evento) e move o evento de `novo` para o primeiro status `negociacao`.
- Construtor Preact (`OrcamentoBuilder`) com seções: Cardápios (a partir de opções prontas ou do catálogo, itens
  selecionáveis, preços manuais), Bebidas, Staff, Locação e extras, Textos da proposta (blocos). Salvamento automático
  parcial via `PUT /api/orcamentos/:eventoId/versoes/:numero`; o servidor mescla só as partes editáveis, **recalcula** e
  devolve o conteúdo.
- **Versionamento**: só a versão não congelada é editável; "Criar nova versão" congela a atual e abre `n+1`
  (também serve para restaurar uma versão antiga como nova). A versão em edição acompanha os dados atuais do evento
  (cabeçalho, convidados, espaço); versões congeladas preservam o que foi proposto (recalculadas **sem** as referências
  de locação, mantendo o `valor_calc` gravado) e reaproveitam o PDF já gerado.
- **Espaço na seção Locação**: o select mostra os espaços ativos (mais o já escolhido); trocar o espaço no orçamento
  também atualiza o evento (`salvarVersao` recebe `user`, grava `eventos.espaco_id/local_tipo/local_nome` e registra na
  timeline). `contextoOrcamento` devolve `refs: ReferenciasLocacao` (todos os espaços + faixas) e `espacos` (seleção).
- Template da proposta por orçamento (`definirTemplate`; vazio = padrão da empresa).
- **Lista de compras** (`/eventos/:id/lista-compras`, sub-aba do orçamento, `components/orcamento/ListaCompras.tsx`; uso
  interno, não entra na proposta): quantidade de cada item selecionado = **porção por pessoa** do cadastro do item
  (Cardápios › Itens, campo "Porção por pessoa" + unidade; também na importação CSV, colunas `porcao`/`porcao_unidade`)
  × convidados da versão. Ajuste manual por linha (vazio = calculado), "comprado", observação, linhas avulsas, aviso dos
  itens sem porção, exportação CSV (`/eventos/:id/lista-compras/exportar?versao=n`) e PDF em lista simples
  (`…/lista-compras/pdf?versao=n`, página `/print/compras/:versaoId` com print token `alvo: 'compras'`; o botão salva o
  que estiver pendente antes de baixar). Salva como parte `lista_compras`
  da versão pelo mesmo `PUT`; versão congelada é somente leitura. Quantidades em g/ml ≥ 1000 aparecem em kg/l.

**Regras de cálculo (função pura, mesmo código no navegador e no servidor):**
- Valor efetivo em todos os níveis = `manual ?? calculado`.
- Pagantes equivalentes = convidados − isentas − meia + meia × 0,5.
- Preço de uma seção = preço manual, senão preço do catálogo da seção, senão soma dos itens selecionados.
- Cardápio: preço por pessoa = `preco_base` da opção + soma das seções; subtotal = pp × pagantes equivalentes.
- Bebida: unitário × pagantes equivalentes (`pessoa`) ou × quantidade (`unidade`).
- Staff: quantidade = `quantidade_fixa` se por evento, senão `max(minimo, ceil(convidados / convidados_por_profissional))`;
  unitário = cachê/diária + auxílio.
- Locação (`calcularLocacao`): espaço próprio → faixa do espaço que contém o nº de convidados; espaço de terceiro →
  `valor_referencia`; sem espaço (ou apagado) → 0, mantendo `espaco_nome` como snapshot. Só com `incluir`.
- Total = alimentos + bebidas + staff + locação + extras (ou `total_manual`). Arredondamento a centavos.
- Blocos automáticos em Informações complementares: equipe (linhas por função) e contagem de opções por restrição
  alimentar; viram manuais quando o usuário edita.

### PDF da proposta (`server/pdf.ts`, `server/proposta.ts`, `components/proposta/Proposta.astro`)
- `GET /eventos/:id/orcamento/pdf[?versao=n][&ver=1]` baixa (ou abre) o PDF. Documentos usam o mesmo pipeline
  (`imprimir`), só com a parte `miolo` e a página `/print/documento/:id` (`components/documentos/DocumentoImpresso.astro`).
- Um Chromium compartilhado (lançado sob demanda, `--no-sandbox`) abre `http://127.0.0.1:$PORT/print/orcamento/:versaoId`
  com `?parte=capa|miolo|contracapa&token=<print token 5 min>`; cada parte vira um PDF A4 e o **pdf-lib** junta.
  Capa e contracapa só entram se ativas no template.
- As imagens do template/empresa são embutidas como data URI (a página de impressão não tem sessão).
- PDF salvo em `{UPLOAD_DIR}/{tenant}/orcamentos/{eventoId}/v{n}.pdf`; registra `pdf_gerado` na timeline.
- `/templates/:id/exemplo` gera um PDF com conteúdo fictício para conferir o visual.
- O Dockerfile instala `chromium` e fontes Noto (acentuação/emoji); `CHROMIUM_PATH=/usr/bin/chromium-browser`.

### Envio da proposta (`server/envio.ts`)
Rascunho com destinatário (responsável do evento ou e-mail do cliente) e select **Modelo** (modelos ativos com as
variáveis aplicadas no servidor; o padrão preenche assunto/mensagem). Até 5 destinatários, PDF anexado. O envio abre (ou
continua) a **conversa** do usuário com o cliente no evento (`obterOuCriarConversa` + `enviarNaConversa`): remetente
`"<usuário> · <empresa>" <r-<token>@RESEND_INBOUND_DOMAIN>` (o próprio endereço da conversa, `fromEmail` do `sendMail`)
e o mesmo endereço no `Reply-To`, para a resposta voltar à thread até em cliente que ignora o Reply-To (sem o domínio,
sai pelo `MAIL_FROM` com Reply-To no e-mail do usuário); `In-Reply-To`/`References` com os ids já conhecidos. Grava a mensagem de saída (PDF em
`anexos`), `enviado_em`/`enviado_para` na versão e `email_enviado` na timeline.

### Inbox — `/inbox`, `/inbox/:id`, `/eventos/:id/mensagens` (`server/conversas.ts`, `server/inbox/receber.ts`, `components/inbox/Conversa.astro`)
- Conversas de e-mail sempre ligadas a um evento: nascem no envio da proposta ou em "Nova mensagem" na aba Mensagens do
  evento. Conversas do **Instagram** (Direct; ver Avisos no WhatsApp › Instagram) podem ficar sem evento ("Sem evento"
  na lista, filtro "Instagram").
  Lista com busca, filtros todas / não lidas / minhas (admin), responsável (admin) e arquivadas; thread com as
  mensagens enviadas (status de entrega) e recebidas (texto; "Ver e-mail formatado" abre o HTML limpo num
  `<iframe sandbox>`), anexos (`/uploads/…`, sempre como download) e o form de resposta com "Inserir modelo".
- **Permissões**: `owner`/`admin` veem e respondem todas as conversas da empresa; `usuario` só as suas (`usuario_id`).
  Todas as consultas levam o fragmento `VISIVEL` (e-mail: `isAdmin(user) OR usuario_id = user.id`; Instagram: a matriz
  `instagram_acessos` para a conta da conversa, para todos os papéis; conta que saiu da empresa → só proprietários);
  responder, vincular, arquivar, marcar como lida e o contador do menu usam `GERENCIA` (Instagram: nível `gerenciar`).
  `pode_gerenciar` vem em cada conversa; sem ele a tela fica somente leitura. Fora do escopo → UserError.
- **Recebimento** (Resend Receiving, GA; o produto "Inboxes" do Resend não é usado): o domínio `RESEND_INBOUND_DOMAIN`
  tem MX apontando para o Resend; `POST /api/webhooks/resend` verifica a assinatura Svix (`RESEND_WEBHOOK_SECRET`),
  registra o evento em `resend_events` (duplicado → 200) e processa: `email.received` → só se algum destinatário é do
  domínio de respostas ou do `MAIL_FROM` (`destinadoAoBanket`: a conta do Resend é a da Hwesta, compartilhada com os
  outros sistemas, e o webhook recebe os e-mails de todos os domínios; os demais são ignorados sem ler o corpo) → conversa pelo token do
  destinatário (ou por `In-Reply-To`/`References` contra `mensagens.message_id`) → corpo/cabeçalhos pela Receiving API e
  anexos (≤ 10 MB, até 10; a URL de download vale 1 h) em `mensagens/{eventoId}/…` → `receberMensagem` (não lidas + 1,
  timeline `email_recebido`); `email.delivered|bounced|complained|failed|delivery_delayed` → status da mensagem pelo
  `resend_id`. Token desconhecido ou id de e-mail transacional → ignorado (200); erro transitório → 500 e o Resend
  reenvia (o evento fica `pendente` e é reprocessado). Só o token → empresa e o `resend_id` → empresa usam a conexão de
  sistema; o resto roda em `withTenant`.
- Contador de não lidas no menu (`contarNaoLidas`, uma consulta por página no `AppLayout`); abrir a conversa zera.
  Sem `RESEND_INBOUND_DOMAIN`, as telas avisam que as respostas vão para o e-mail do usuário.

### Estoque — `/estoque`, `/estoque/movimentos` (`server/estoque.ts`, `lib/estoqueRazoes.ts`, `lib/calculo/estoque.ts`)
- Menu Estoque (todos os usuários): resumo (itens ativos, abaixo do mínimo, zerados, valor em estoque), lista com filtros
  de tipo, categoria e situação, drawer do item (a quantidade inicial vira uma contagem "Saldo inicial"; depois o saldo
  só muda por movimentação; trocar a unidade exige saldo zero) e histórico de movimentações com filtros por item, tipo e motivo.
- **Movimentação** (`components/estoque/MovimentoDrawer.astro`, `movimentar` com o item travado `FOR UPDATE`): tipo
  Entrada, Saída ou Contagem e o **motivo**. Entradas: compra/NF (fornecedor e documento obrigatórios; custo recalcula
  o **custo médio ponderado**), devolução de evento (evento), ajuste de inventário/sobra (justificativa), produção interna
  (custo opcional), transferência entre espaços (espaço), bonificação (entra sem mexer no custo). Saídas: consumo em
  evento e degustação comercial (evento obrigatório), perda/vencimento e quebra/avaria (justificativa), consumo interno,
  ajuste/falta (justificativa), transferência (espaço), devolução ao fornecedor (fornecedor e justificativa). Contagem
  define o saldo e registra a diferença. O formulário mostra só os campos do motivo; `movimentoSchema` repete as regras
  no servidor. Saída maior que o saldo é recusada. Cada saída grava o custo médio do momento (CMV por evento).
- **Item do cardápio gerenciado no estoque**: switch no drawer de Cardápios › Itens (`estoque_gerenciado`;
  `sincronizarItemCardapio`): ligar cria (ou reativa, ou liga um avulso de mesmo nome) o item de estoque com unidade
  sugerida pela porção (g → kg, ml → l); desligar só desativa. Excluir o item de estoque desliga o switch.
- **Lista de compras**: coluna Estoque (`situacaoEstoque`): "Em estoque" (check) quando o saldo cobre a quantidade da
  linha (manual ?? calculada, com conversão g/kg e ml/l), "Faltam X" quando cobre parte, "Sem estoque" ou o saldo
  quando a unidade não converte. A linha casa com o estoque pelo item do cardápio ligado ou, sem ligação, pelo mesmo
  nome (avulsas, bebidas). Também no CSV e no PDF. O saldo é o atual da empresa (não reserva por evento).
- **Registro financeiro** (owner/admin): compra/NF (→ conta a pagar) e devolução ao fornecedor (→ conta a receber)
  mostram "Lançar no financeiro" no drawer (`TIPO_CONTA_DO_MOTIVO`; valor sugerido = quantidade × custo, vencimento,
  forma, categoria, "já foi pago"). `movimentarDoFormulario` registra a movimentação e chama `contaDoMovimento` (conta
  com `origem = 'estoque'`, fornecedor, NF e evento da movimentação). O histórico marca "No financeiro".

### Financeiro (owner/admin) — `/financeiro`, `/financeiro/receber`, `/financeiro/pagar`, `/financeiro/categorias`, `/eventos/:id/financas` (`server/financeiro.ts`, `lib/financeiro.ts`)
- **Plano de pagamento** (condições do contrato): ao mover o evento para a etapa `aprovado`, o `EtapaDialogo` (owner/admin)
  oferece "Cadastrar o plano de pagamento em seguida" e leva a `/eventos/:id/financas?plano=1`, que abre o `PlanoDrawer`;
  também pela aba a qualquer momento. Valor (sugerido: total do orçamento − já recebido no plano), entrada/sinal com
  vencimento, N parcelas do saldo (1 = à vista) a partir do 1º vencimento, intervalo mensal/bimestral/trimestral, forma
  e categoria; prévia ao vivo com `gerarParcelas` (puro; centavos na última parcela). `salvarPlano` troca as parcelas
  **em aberto** do plano anterior (as recebidas ficam) e cria uma conta a receber por parcela (`origem = 'plano'`,
  descrição "Título – Parcela 2/3"), com timeline `financeiro`. Variável `{plano_pagamento}` nos documentos
  (`textoPlanoPagamento`; sem plano, cai no `forma_pagamento` do briefing).
- **Aba Finanças do evento**: orçamento, a receber (recebido/em aberto), custos do evento (pago; estoque consumido = CMV
  das saídas de consumo/degustação), resultado previsto e margem; tabelas de contas a receber e a pagar do evento.
- **Contas** (`ContaDrawer`): descrição, valor, vencimento, categoria (do tipo), forma, evento (o cliente vem do evento),
  fornecedor/pagador, documento, observações; na criação, "já foi paga" com a data. Ações por linha (`linhas.ts`,
  `acaoConta`): Receber/Pagar (`BaixaDrawer`: data, valor pago, forma), Editar, Cancelar (sai dos totais, fica no
  histórico) e Reabrir (desfaz baixa/cancelamento); excluir no drawer. Baixa, cancelamento e reabertura de conta com
  evento vão para a linha do tempo.
- **Menu**: visão geral (a receber/a pagar em aberto e vencido, saldo previsto, realizado no mês, fluxo de caixa de 3
  meses atrás a 5 à frente — realizado pela data do pagamento, previsto pelo vencimento —, vencidas e próximos 7 dias com
  baixa direta); listas de contas a receber/pagar (`ContasLista`) com totais do recorte, filtros de situação (padrão: em
  aberto e vencidas), vencimento (`PERIODOS`), categoria, evento (`?evento=`) e busca, ordenação e CSV
  (`/financeiro/exportar?tipo=`); categorias por tipo (excluir deixa as contas sem categoria).

### Pesquisa de satisfação — `/pesquisas`, `/pesquisas/respostas[/:id]`, `/pesquisas/perguntas`, `/pesquisas/configurar`, público `/p/:token` (`server/pesquisas.ts`, `lib/pesquisa.ts`)
- **Metodologia**: NPS (0–10; promotores 9–10, neutros 7–8, detratores 0–6; NPS = % promotores − % detratores, com as
  zonas crítica/aperfeiçoamento/qualidade/excelência) + CSAT (notas 1–5 por aspecto; % de satisfeitos = notas 4 e 5 e
  média) + perguntas de escolha e abertas (insights).
- **Questionário** (`/pesquisas/configurar`, só owner/admin): perguntas com tipo, texto (`{empresa}`), apoio, opções
  (uma por linha), obrigatória, ativa; ordem por arrastar (`/api/pesquisas/perguntas/ordem`); uma só NPS; pergunta já
  respondida não muda de tipo; excluir mantém as respostas (enunciado copiado). Textos da página e do e-mail e os dias do
  lembrete no mesmo lugar.
- **Envio** (`EnvioDrawer`, todos os usuários): eventos na etapa `aprovado` com data já passada e sem resposta; o drawer
  monta assunto/mensagem no navegador a partir do modelo (`{link_pesquisa}` vira o link; sem ela, o link entra no fim).
  `enviarPesquisa` cria (ou reaproveita) o link do evento e envia **na conversa do evento** (`obterOuCriarConversa` +
  `enviarNaConversa`: respostas por e-mail caem no Inbox), com timeline `pesquisa`. Reenvio usa o mesmo link; "Copiar
  link" para mandar por WhatsApp.
- **Lembrete** (manual, sem envio automático): a visão geral lista eventos aprovados realizados há `lembrete_dias` ou
  mais (até 90) sem pesquisa enviada, com botão Enviar.
- **Página pública** `/p/:token` (`FormularioLayout`, funciona sem JS): `pesquisaPublica` acha o tenant pelo token
  (conexão de sistema) e carrega o questionário ativo em `withTenant`; `responderPesquisa` valida (`validarRespostas`),
  grava uma vez por link (`FOR UPDATE`), copia a nota NPS no envio e registra na timeline ("respondida — NPS 9
  (promotor)"). Honeypot `_website` e 10 envios / 10 min por IP.
- **Indicadores**: visão geral com filtros de período e tipo de evento (NPS e zona, respostas, taxa de resposta,
  promotores/detratores, distribuição 0–10, CSAT por aspecto, escolhas, comentários recentes); Respostas (status,
  classe NPS, período, busca no texto) com detalhe por pesquisa; **Por pergunta**: distribuição da pergunta (clicar numa
  linha filtra a nota/opção) e a lista de respostas com filtros de classe NPS, período e texto — é onde se leem as abertas.
- **Avaliação no Banket Busca** (é a avaliação do Perfil Personalizado; o módulo Pesquisas só existe do Profissional para
  cima): ao responder, `responderPesquisa` grava `nota_busca` e o depoimento autorizado (`avaliacaoDaPesquisa`) e chama
  `busca_recalcular_avaliacoes`. No detalhe da resposta, o cartão "No Banket Busca" mostra a nota e o depoimento;
  owner/admin escrevem a **resposta pública** e podem **ocultar** o depoimento (a nota continua na média).

### Assistentes de IA (OpenAI, `lib/openai.ts` → `openAiJson` com JSON Schema strict; `OPENAI_TOKEN`/`OPENAI_MODEL`)
- **Assistente de Negociação IA** — aba do evento `/eventos/:id/negociacao` (`server/ia/negociacao.ts`). "Analisar
  negociação" consolida num markdown os dados do evento e do cliente, o comentário do pedido, as versões da proposta
  (valores, envio), reuniões, linha do tempo (anotações, retornos, mudanças de etapa), e-mails do Inbox (usuário comum
  só leva as conversas dele, como no Inbox) e as respostas do formulário; a IA devolve temperatura do fechamento
  (fria/morna/quente, %, estágio, urgência), objeções com evidência e gravidade, sugestões de abordagem com roteiro
  pronto (botão Copiar), sinais positivos, próximos passos e lacunas. Histórico das análises na lateral.
- **Assistente de Orçamentos IA** — sub-aba do orçamento `/eventos/:id/assistente-orcamento` (`server/ia/cardapio.ts`).
  A **margem projetada** é cálculo do sistema (`lib/calculo/margem.ts`), também no resumo do construtor: custo dos
  insumos = `custo_unitario` do item (custo por porção, snapshot no orçamento e sincronizado na versão em edição) ×
  convidados; bebida por unidade × quantidade; receita = alimentos + bebidas; sem nenhum custo a margem fica "—".
  Mostra o custo por item e os alertas de estoque (validade em até 15 dias, 45+ dias sem saída). "Gerar sugestões"
  envia cardápio, alternativas das mesmas seções do catálogo e estoque; a IA sugere **substituições** (o servidor só
  aceita ids reais da mesma seção, com os dois custos conhecidos e custo menor; calcula a economia no evento) e **giro
  de estoque** (itens a incluir). "Aplicar troca"/"Incluir no cardápio" (`aplicarSugestao`) altera a versão em edição
  pelo `salvarVersao` e registra na linha do tempo.
- Comum (`server/ia/comum.ts`): cada análise fica em `ia_analises` com o contexto enviado (download em
  `/eventos/:id/ia-contexto/:analiseId`); limite de 20 análises / 10 min por empresa; o prompt trata o contexto (que
  inclui texto de clientes) como dado, nunca instrução; resposta em até 55 s (o Nginx corta em 60 s).

### Reuniões — `/eventos/:id/reunioes`, `/reunioes` (`server/reunioes.ts`, `components/reunioes/ReuniaoDrawer.astro`)
- Disponível só para quem tem a **agenda Google ativa** (login/vínculo com o Google, ver Autenticação); caso contrário as
  telas mostram o aviso com o link para Minha conta (ou avisam que o Google não está configurado no servidor).
- Agendar (título, evento opcional na página geral, data, horário, duração, participantes, local, descrição) cria o
  evento na **agenda principal do usuário** com sala do **Google Meet** (`conferenceData.createRequest`) e convites
  (`sendUpdates=all`), e grava em `reunioes` com `meet_link`/`google_link`; evento ligado recebe `reuniao` na timeline.
  A aba do evento pré-preenche o título e os e-mails do responsável/cliente.
- Editar e cancelar: só o organizador ou owner/admin; a alteração sai da agenda do organizador (token dele). Cancelar
  apaga o evento no Google (404/410 contam como feito) e marca `cancelada`.
- A **Agenda** (`/agenda`) mostra as reuniões no mês e na semana (tom cobalto, link para a aba do evento ou `/reunioes`)
  e tem o botão "Reuniões" (`/reunioes`: próximas/passadas, Meet, editar, cancelar, drawer com select de eventos em aberto).

### Documentos — `/documentos`, `/documentos/:id`, `/eventos/:id/documentos` (`server/documentos.ts`)
- **Modelos** (menu Documentos; lista visível a todos, edição só owner/admin): nome, descrição, título com variáveis,
  card **Identidade visual** (logotipo com upload e "Capturar cores do logo" via `POST /api/templates/sugestao`, posição
  do logo no cabeçalho ou no rodapé com alinhamento, rodapé sim/não com texto, fontes de título e texto, cores primária,
  secundária e do texto; A4 branco, sem imagem de fundo; o arquivo do logo é apagado só quando nenhum modelo/documento
  o usa, `logoEmUso`), corpo em marcação simples editado com **barra de formatação** (`lib/editorTexto.ts`: negrito, itálico, título `# `, subtítulo `## `, lista,
  lista numerada `1. `, centralizar `>> `, quebra de página `---`) e chips das variáveis do sistema
  (`lib/documentos/variaveis.ts`, grupos empresa/cliente/evento/orçamento/documento, com `{valor_total_extenso}`,
  `{data_evento_extenso}`, `{numero_documento}`…). Prévia ao vivo com dados de exemplo; "PDF de exemplo"
  (`/documentos/:id/exemplo`); duplicar (nasce inativo), excluir. Toda `{variavel}` desconhecida vira **campo extra**
  obrigatório na geração (`camposExtras`). Bloco de assinaturas (empresa com razão social/CNPJ e assinante das
  Configurações, cliente com CPF/CNPJ) e testemunhas opcionais por modelo.
- **Geração** (aba Documentos do evento): escolhe o modelo e preenche os campos extras; `criarDocumento` aplica as
  variáveis do evento/cliente/empresa/orçamento atual (`valoresDoEvento`), numera por empresa e ano e grava o texto
  final com o snapshot do visual; **em outra transação** `gerarPdfDocumento` imprime o PDF (`/print/documento/:id`,
  token `alvo: 'documento'`, só a parte `miolo`; `imprimir` de `server/pdf.ts` com título) — a página de impressão roda
  em outra requisição e só enxerga o documento depois do commit. Timeline `documento_gerado`. Lista com download (`…/pdf`, `?ver=1`
  abre), **Enviar** por e-mail (PDF anexado na conversa do Inbox, `enviarDocumento`) e excluir (apaga o PDF; o número
  não é reaproveitado). O PDF guardado é reusado; se faltar no disco, é reimpresso a partir do texto final.

### Cardápios — `/cardapio/itens`, `/cardapio/sessoes`, `/cardapio/opcoes` (`server/cardapio.ts`)
Catálogo de seções e itens (preço, unidade de cobrança, custo, categorias principal/secundária, formato, composição,
restrições, dados operacionais, ativo). Opções prontas (pacotes) editadas numa ilha Preact (`OpcaoEditor`) via
`/api/cardapio/opcoes[/:id]` (GET, POST cria/duplica, PUT, DELETE).

### Clientes — `/clientes`, `/clientes/:id` (`server/clientes.ts`)
Cadastro PF/PJ com CPF/CNPJ validado, e-mail e documento únicos por empresa, histórico de eventos do cliente.

### Agenda — `/agenda` (`server/agenda.ts`)
Eventos com data, por mês ou semana, coloridos pela cor do status; filtro por variante de status. Clicar num evento abre
o **resumo rápido** (diálogo com cliente, data, horário, convidados, local, formato e orçamento/verba; botão "Abrir
evento"); Ctrl/Cmd+clique segue o link. Mostra também as reuniões agendadas (`reunioesNoPeriodo`) e dá acesso a `/reunioes`.

### Formulários — `/formularios`, `/formularios/:id`, `/formularios/:id/respostas`, público `/f/:slug`
- Modelo fixo em `lib/formularios/modelo.ts` (seções de boas-vindas, local, dimensionamento B2B/B2C, gastronomia &
  experiência, detalhes finais; fluxos `todos | B2B | B2C`; perguntas condicionais `mostrarSe`; perguntas "travadas").
  No banco só ficam os ajustes (`config`): seções/perguntas ativas, obrigatoriedade, ordem e perguntas personalizadas.
- Editor Preact (`FormularioEditor`) via `/api/formularios/:id` (GET, PUT, DELETE, POST duplica — a cópia nasce inativa).
  Toda edição abre **logo abaixo da pergunta editada** (backlog de 26/11/2026): "Editar" de pergunta personalizada e
  "Editar opções"; só uma por vez (as demais ações esperam); "Adicionar pergunta" abre no fim da seção.
- **Ocasião** (`b2b_ocasiao`, `b2c_ocasiao`, `origemOpcoes: 'ocasioes'`): as opções vêm do banco
  (`ocasioesPorFluxo` em `server/formularios.ts`): ocasiões ligadas a Corporativo no fluxo B2B e a Social no B2C, pela
  matriz de Configurações › Ocasiões. O valor é o id da ocasião. Sem nenhuma ocasião ligada ao tipo, a pergunta não
  aparece nem é exigida (`perguntaExibida`). `montarFormulario(config, ocasioes)` recebe as opções; sem elas a
  pergunta fica vazia.
- **Dados de contato no navegador**: nome, e-mail, WhatsApp e tipo do evento (B2B/B2C) ficam em `localStorage`
  (`banket-contato`) ao avançar da primeira etapa e ao enviar; o próximo formulário (outro buffet no Busca ou outro
  formulário no mesmo host) já começa preenchido, com o aviso "Preenchemos com os dados do seu último pedido · Não sou eu"
  (que apaga). **Aberto pelo Banket Busca** (`?busca=<perfil>`): layout embutido (`FormularioLayout embutido`), natureza,
  data e convidados vêm da busca, e o envio leva `_perfil`/`_tipo`.
- Envio público (`POST /api/public/formularios/:slug`): resolve o tenant pelo slug (sistema), valida contra a
  configuração atual e, dentro de `withTenant`: reaproveita o cliente pelo e-mail (ou cria, PJ se B2B), converte as
  respostas no briefing (tipo pelo `slug` da natureza, ocasião pelo id — chaves antigas `casamento|debutante|aniversario`
  ainda caem no nome —, formato por nome), cria o evento com `origem = 'formulario'` no status de
  entrada e grava o snapshot em `formulario_respostas`. Com `_perfil` de um perfil **da mesma empresa** (a RLS confere),
  o evento nasce com `origem = 'busca'` (timeline "Pedido recebido pelo Banket Busca"), o pedido vai para
  `busca_pedidos` e owner/admin recebem o e-mail "Novo pedido pelo Banket Busca" com o link do evento.
- **Ajustes de 10/11/2026**: a 1ª etapa pergunta "O evento é corporativo ou social?" e, logo depois, "Qual a ocasião?"
  (`b2b_ocasiao`/`b2c_ocasiao` saíram do Dimensionamento para a seção `contato`, condicionais à natureza, com
  `fluxoOpcoes` dizendo de qual fluxo vêm as ocasiões; pergunta padrão condicional ausente da configuração entra logo
  depois da pergunta de que depende); "Nosso espaço" pergunta **em qual dos espaços próprios** (`espaco`, `origemOpcoes:
  'espacos'`, `espacosDoFormulario`, com a última opção "Ainda não defini qual dos espaços" = `ESPACO_A_DEFINIR`: evento
  sem espaço, local "Nosso espaço (a definir)"; sem resposta válida, o espaço padrão) e "Endereço do evento" (`regiao`,
  `endereco: true`) só aparece no local externo: CEP com máscara consultado na ViaCEP (`buscarCep`, `lib/endereco.ts`) que
  abre os campos rua, número, complemento, bairro, cidade e UF já preenchidos ("Não sei o CEP" abre vazios); a resposta é
  o texto de `enderecoCompleto` e vai para `eventos.endereco`; as faixas de budget têm `opcoesEditaveis` ("Editar opções"
  abre `OpcoesEditor` logo abaixo da pergunta: grupo Opções com o X de cada uma e o campo para adicionar no fim; o valor gravado
  é o rótulo, em `config.secoes[].perguntas[].opcoes`) e a faixa respondida vai para `eventos.verba_faixa`; o corporativo também pergunta
  staff de terceiros e restrições (`b2b_staff`, `b2b_restricoes`); "Bebidas e bar" é múltipla escolha; sem a opção "3
  orçamentos comparativos"; WhatsApp/telefone exigem DDD (`telefoneValido`, `lib/mascaras.ts`, no servidor e ao sair do
  campo); abaixo do cartão, os links do Banket (site e Instagram), fora do modo embutido.
- **Usar no Banket Busca**: ação no card do formulário (`/formularios`, `usarNoBusca`); o card escolhido mostra o selo
  "No Banket Busca".

### Staff — `/staff/profissionais`, `/staff/servicos` (`server/staff.ts`)
Serviços/funções com custo e regra de dimensionamento (usados no orçamento) e base de profissionais com especialidade,
documento, Pix.

### Templates — `/templates`, `/templates/novo`, `/templates/:id`, `/templates/blocos` (`server/templates.ts`)
Templates visuais (fontes da lista `FONTES`, cores, imagens de capa/miolo/contracapa/logos, textos), duplicar, definir
padrão, PDF de exemplo. O card "Identidade visual" reúne logo, fontes e cores; cada linha tem um botão de IA e as cores
têm "Capturar cores do logo" (`POST /api/templates/sugestao` → `server/identidadeVisual.ts`, OpenAI com o logo
convertido em PNG no navegador; 40 pedidos / 10 min por empresa). Os fundos de capa, conteúdo e contracapa têm
"Gerar com IA" e uma galeria (`server/imagemFundo.ts`, `components/templates/GaleriaFundos.astro`): JPEG 1664×2352
(A4 ~200 dpi) gerado em segundo plano (leva 1–2 min, acima do timeout do Nginx). `POST /api/templates/imagem-fundo`
cria a linha `gerando` em `template_fundos_ia` e dispara a geração; a tela consulta `GET /api/templates/imagem-fundo`
enquanto houver pendentes (dá para sair da página e voltar). A galeria é por empresa e página; escolher uma imagem
envia `ia_<campo>` e o template passa a usar o mesmo arquivo. Arquivos só são apagados quando nem templates nem a
galeria os usam (`arquivoEmUso`). Gerações presas há mais de 6 min viram erro. Limite: 15 / hora e 2 simultâneas. O rodapé do conteúdo não tem logo
próprio: liga/desliga e posição do logotipo principal. Blocos de informação por página da proposta, com marcação simples.

### Configurações (owner/admin) — `/configuracoes/*` (`server/configuracoes.ts`, `server/empresa.ts`, `server/usuarios.ts`)
**Financeiro** (`/configuracoes/financeiro`, aberta a todo plano — no plano Busca o item Configurações do menu abre direto nela, sem cadeado, e o submenu mostra só ela; ver Planos e gating): plano e situação,
contratação/troca, cancelamento, uso dos limites, faturas (Pix, PDF) e histórico do plano ·
Usuários e convites · **Integrações** (Instagram da empresa) · Ocasiões (matriz de toggles Corporativo/Social via `/api/configuracoes/categorias/tipos`;
`/configuracoes/tipos-evento` só redireciona para cá, os tipos são fixos) ·
Status de orçamento (colunas do Kanban: nome, variante, cor, ordem, intervalo do Kanban) · Formatos de serviço ·
Modelos de e-mail (`/configuracoes/modelos-email`, `server/emailModelos.ts`: nome, assunto, corpo com chips de
variáveis e prévia, padrão único, ativo; ao excluir o padrão o próximo ativo assume) · **Empresa** (primeiro item; aberta a todo plano — no plano Busca o menu Configurações abre nela e o submenu mostra só
Empresa e Financeiro, com os parâmetros da proposta ocultos): tenant da conta (somente leitura, com Copiar), dados
cadastrais, endereço desmembrado com o **CEP como primeiro campo, ligado à ViaCEP** (`buscarCep`: preenche rua, bairro,
cidade e UF — substitui o que estava; número e complemento ficam — e leva ao número), logo, validade da proposta, faixas de crianças, espaço
padrão, assinatura. **Tempo de resposta aos pedidos** (Parâmetros comerciais, visível em todo plano: 2 a 72 h, padrão
48 h) com o cumprimento dos últimos 90 dias (`cumprimentoDaEmpresa`, `server/busca/respostas.ts`: pedido do Busca ou de
formulário respondido = 1º e-mail enviado ao cliente numa conversa do evento ou 1ª ação de usuário — etapa, orçamento,
envio, reunião, anotação, checklist); o agendador grava a taxa em `busca_perfis.taxa_resposta` (ranking) e o perfil
mostra "Responde em até X horas". **Avisos no WhatsApp** (recurso `busca_aviso_whatsapp`; sem ele, cadeado): número
da empresa, aceite, tipos (novo pedido, prazo de resposta vencendo — quando restam 25% do prazo, só em prazos acima de
12 h —, resposta do cliente no Inbox, pesquisa respondida), "Salvar e enviar teste" e os últimos avisos com a
situação. Salvar copia nome, documento, e-mail, telefone, logo e o texto do tempo de resposta para os perfis do Busca
(`sincronizarPerfisComEmpresa`). A locação saiu daqui: fica em Espaços.

### Avisos no WhatsApp (`lib/whatsapp.ts`, `server/whatsapp.ts`, `scripts/whatsapp-templates.mjs`, `/api/webhooks/whatsapp`)
- Cloud API da Meta, mensagens de **template** (categoria Utilidade, pt_BR, botão de URL `APP_URL/{{1}}`):
  `banket_novo_pedido`, `banket_prazo_resposta`, `banket_resposta_cliente`, `banket_pesquisa_respondida`,
  `banket_avisos_ativados` (teste). `node scripts/whatsapp-templates.mjs` cria os que faltam no WABA e mostra a situação
  (`--status`, `--dry-run`); enquanto a Meta não aprova, o envio falha e fica registrado.
- `avisarWhatsapp(tenant, tipo, {variaveis, link, eventoId, chave})`: confere o recurso, o aceite e o tipo; grava em
  `whatsapp_mensagens` (dedup por `chave`: `pedido:<evento>`, `prazo:<evento>`, `inbox:<mensagem>`,
  `pesquisa:<envio>`) e chama a Meta **fora da transação**; nunca falha quem chama. Disparos: `receberResposta`
  (formulário/Busca), `processarEventoResend` (e-mail recebido), `responderPesquisa` e o agendador (`avisarPrazosVencendo`).
- Sem `WHATSAPP_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID`, o aviso vai para o log (`status = 'registrada'`).
- Webhook: `GET` responde o desafio (`hub.verify_token` = `WHATSAPP_VERIFY_TOKEN`); `POST` confere
  `X-Hub-Signature-256` com `WHATSAPP_APP_SECRET`, deduplica em `whatsapp_events` e atualiza o status pelo `wamid`
  (enviada → entregue → lida; falha guarda o motivo).
- **Instagram** (07/12/2026, em construção; `lib/instagram.ts`, `server/instagram.ts`): **login do Instagram** (Business Login
  for Instagram, permissões `instagram_business_basic` + `instagram_business_manage_messages` + Human Agent), sem Página
  do Facebook. Configurações › **Integrações** (`/configuracoes/integracoes`, owner/admin) → `GET /api/integracoes/instagram/conectar`
  (state JWT de 10 min + nonce em cookie) → `GET /api/integracoes/instagram/callback` (confere state, nonce, empresa e
  usuário da sessão; troca o code pelo token de longa duração de 60 dias, lê o perfil e inscreve a conta no webhook
  `messages`) → `instagram_contas` (**várias por empresa**, uma por unidade/filial com `espaco_id` opcional;
  `ig_user_id` único global, token cifrado; a mesma conta conectada de novo atualiza a linha). O Instagram conecta a
  conta logada no navegador: para outra conta, é preciso entrar com ela no Instagram antes. O agendador renova a cada
  6 h os tokens que vencem em até 15 dias; vencido = "conecte de novo". Desconectar **não apaga**: tira o token,
  cancela a inscrição e marca `desconectado_em` (histórico e permissões ficam). **Matriz de permissões** (mesma tela,
  "Quem vê cada conta"; `instagram_acessos`, `matrizInstagram`/`salvarMatrizInstagram`): usuário × conta com Sem
  acesso / Ver / Gerenciar, valendo para todos os papéis (owner/admin editam e podem se dar acesso). Conta nova:
  quem conectou e os proprietários recebem Gerenciar. O Inbox tem o filtro por conta quando o usuário vê mais de uma.
  **Abas** (`components/integracoes/IntegracoesAbas.astro`): "Contas e permissões" (`/configuracoes/integracoes`, sempre)
  e uma por conta (`/configuracoes/integracoes/instagram/<id>`, "@conta · Unidade"; conta desconectada continua com a
  aba). O card de cada conta tem as chaves **Recursos da conta** (`RECURSOS_CONTA_INSTAGRAM`, salvam na hora por
  `POST /api/integracoes/instagram/recursos`, só owner/admin): Mensagens pré-definidas, Fluxo de geração de proposta e
  Atendimento automático (os automáticos exigem o recurso de plano `instagram_automacao_mes`). Cada recurso ligado vira
  um card na aba da conta. **Mensagens pré-definidas** (`server/inbox/mensagensProntas.ts`,
  `components/instagram/MensagensProntas{Lista,Drawer}.astro`): título, texto até 1.000 caracteres com `{nome_cliente}`,
  `{empresa}` e `{unidade}`, ativa, ordem por arrastar (`PATCH /api/integracoes/instagram/mensagens/ordem?conta=`).
  Editam owner/admin (aba da conta) e quem tem Gerenciar na conta (`/inbox/mensagens-prontas`, botão "Mensagens prontas"
  no Inbox). Na resposta do Direct, "Inserir mensagem pronta" acrescenta o texto com as variáveis aplicadas.
  **Fluxo de geração de proposta** (migration 062; regras puras em `lib/fluxoProposta.ts`, servidor em
  `server/inbox/fluxoProposta.ts`, card `components/instagram/FluxoPropostaConfig.astro`): na aba da conta,
  owner/admin escolhem quais perguntas obrigatórias do formulário de captação o fluxo faz (`CATALOGO_FLUXO`: nome,
  corporativo/social, ocasião, empresa, data, convidados, local, espaço, infraestrutura, verba, perfil do público,
  formato, e-mail, WhatsApp), o texto e a ordem de cada uma, a abertura e o encerramento
  (`{empresa}`, `{nome_cliente}`); dependências entram sozinhas (`normalizarPerguntas`) e condições (`mostrarSe`) valem
  como no formulário. Começa quando a IA vê um pedido de orçamento numa conversa sem evento (`talvezIniciar`,
  confiança ≥ 0,75; não recomeça sozinha por 30 dias) ou por "Iniciar fluxo de proposta" no Inbox (quem gerencia).
  Uma pergunta por vez (as de escolha com opções numeradas, opções do cadastro e do formulário do Busca ou o ativo
  mais antigo; `mensagemDaPergunta`): até 3 opções → **button template** (card com os botões, texto só com a pergunta;
  o toque chega como evento `postback`, que `processarEventoDirect` grava como mensagem do cliente com o título do
  botão e `ig_mid` `pb:<mid>:<horário>`); de 4 a 13 → respostas rápidas (quick replies) com a lista numerada no texto
  (não aparecem no computador); mais de 13 → só a lista. Botões: título sem parênteses até 20 caracteres
  (`tituloBotao`), payload `fp:<pergunta>:<n>`, que vale como a opção N só para a pergunta atual (`respostaDoBotao`).
  O webhook da conta precisa do campo `messaging_postbacks` (`CAMPOS_WEBHOOK`; contas antigas são reinscritas antes do
  1º template, `garantirPostbacks`) e a app da Meta precisa desse campo assinado no produto Webhooks › Instagram.
  A mensagem gravada no Inbox leva a linha "[Botões: A · B]"; resposta direta é entendida sem IA (`interpretarSimples`), o resto pela IA (`openAiJson`), sempre
  conferida por `validarValor`; não entendeu → pergunta de novo uma vez, depois "A definir"; "não sei" → "A definir";
  o cliente pode cancelar; outro assunto → o atendimento automático responde (se ligado e a situação valer) e a
  pergunta atual é repetida; senão nada sai (a equipe responde). A equipe responde no meio sem pausar o
  fluxo e pode "Encerrar fluxo". As mensagens do cliente entram numa fila por conversa (`aoReceberMensagemInstagram`,
  chamada depois da gravação em `processarEventoDirect`, nunca lança). No fim: cliente pelo e-mail (ou o da conversa,
  ou novo), pedido com `briefingDoPedido` (mesma conversão do formulário, `paraRespostasFormulario`), `origem =
  'instagram'`, conversa ligada, timeline `instagram` com as respostas, aviso `novo_pedido` no WhatsApp e o
  encerramento. **Mensagens automáticas** (`server/inbox/automaticas.ts`, `enviarAutomaticas`): só com a janela de
  24 h aberta, nunca com HUMAN_AGENT, a 1ª da conversa precedida da apresentação (card "Apresentação automática" na
  aba da conta, aparece com o fluxo ou o atendimento ligado; guardada em `instagram_fluxo_config.apresentacao`),
  gravadas com `automatica = true`, `automacao` (`fluxo_proposta`/`atendimento`) e `automacao_detalhe` (situação) —
  selo "Automática · Fluxo de proposta" ou "Automática · <situação>" no Inbox — e contadas no limite mensal
  `instagram_automacao_mes` (`CONTAGEM_SQL`); ligar o recurso sem o plano → `ErroPlano`.
  **Atendimento automático** (migration 063; regras puras em `lib/atendimentoAutomatico.ts`, servidor em
  `server/inbox/atendimentoAutomatico.ts`, card `components/instagram/AtendimentoAutomaticoConfig.astro`): 20 situações
  (`SITUACOES`: saudação, pedido de orçamento, preço, disponibilidade, localização, capacidade, tipos de evento,
  cardápio, restrições, bebidas, horário/contatos, visita, degustação, pagamento, estrutura, local externo, andamento,
  reclamação, falar com atendente, agradecimento), cada uma com liga/desliga e abordagem editável
  (`instagram_atendimento_situacoes`; sem linha = desligada com a sugerida). Para cada mensagem de texto do cliente
  (`atenderMensagem`, na mesma fila do fluxo): proteções que dispensam a IA (no máximo 5 respostas por conversa por
  hora, limite do plano) → classificação pela IA (últimas 8 mensagens das 24 h, situação ou "nenhuma" + confiança) →
  `decidirResposta` (situação ligada, confiança ≥ 0,75, janela aberta) → resposta pela IA só com a abordagem (sem
  inventar, até 600 caracteres) → `enviarAutomaticas`. Sem fluxo em andamento, "Pedido de orçamento" com o fluxo
  ligado começa o fluxo (`talvezIniciar`); com o atendimento desligado (ou sem situação ligada) vale o fluxo como antes.
  Cada decisão vai para `instagram_atendimento_log` ("Últimas decisões" no card: situação, confiança, resposta, motivo).
  Webhook `/api/webhooks/instagram`: grava em `instagram_events` (id = conta + tipo + mid) e, depois do 200, processa os
  novos (`processarPendentesInstagram`, `server/inbox/instagram.ts`); o que falha fica com `error`/`tentativas` e o
  agendador tenta de novo a cada 10 min (até 5 vezes). Loga uma vez por processo qual chave assinou o webhook
  (`INSTAGRAM_APP_SECRET` ou `INSTAGRAM_META_APP_SECRET`; diagnóstico temporário).
  **Direct no Inbox** (migrations 059 e 060): cada pessoa vira uma conversa `canal = 'instagram'` por conta da empresa (perfil do contato pela Graph
  API, renovado a cada 7 dias; imagens até 8 MB guardadas em `mensagens/instagram/<contato>/`, outros anexos viram um
  texto "abra no Instagram"; mensagem apagada pelo cliente some daqui também; o eco do que a empresa manda pelo app do
  Instagram entra como saída). Quem vê e quem responde é a matriz; o primeiro a responder vira o responsável. Recebida = não lidas + 1,
  aviso `inbox` no WhatsApp e, com evento, timeline `instagram`. **Resposta** (`responderInstagram`, até 1.000
  caracteres): até 24 h da última mensagem do cliente sai normal; de 24 h a 7 dias com `MESSAGE_TAG`/`HUMAN_AGENT`
  (sempre escrita pela equipe; nada automático usa a Send API); depois disso o form fica bloqueado. **Criar pedido**
  (`/eventos/novo?instagram=<conversa>`: cliente novo com o nome do contato, comentário com as mensagens recebidas; ao
  salvar, a conversa é ligada ao evento) e **Vincular a um evento** / Desvincular (`vincularEvento`); ligada, a
  conversa aparece na aba Mensagens do evento.

### Uploads (`lib/storage.ts`, `pages/uploads/[...path].ts`)
Disco em `{UPLOAD_DIR}/{tenantId}/{pasta}/{uuid}.{ext}` (volume Docker `/data/uploads`). Imagens PNG/JPEG/WebP/SVG até
5 MB por padrão. `resolveKey` impede sair da pasta do tenant. Servidos em `/uploads/{tenantId}/…` apenas para a sessão
do mesmo tenant (`Cache-Control: private`). Anexos de e-mails recebidos (`mensagens/…`) saem com
`Content-Disposition: attachment`. Interface pensada para trocar por S3.

### Upload de arquivos (`components/ui/FileUpload.astro`)
Todo campo de arquivo usa o `FileUpload`: área "arraste e solte ou procure" e, com arquivo, cartão com miniatura, nome
e ações (Trocar, Remover/Desfazer, Descartar). O `<input type="file">` real segue no formulário (multipart normal).
Remoção: `removerName` (checkbox aplicado ao salvar) ou `removerAcao` (submit imediato com `_action`). Evento
`upload:externo` ({url, nome}) mostra uma imagem vinda de outra origem (galeria de IA).

### E-mail (`lib/mail.ts`, `server/emails.ts`)
`sendMail` usa `https://api.resend.com/emails` com `RESEND_API_KEY`/`MAIL_FROM`; sem chave, ou quando todos os
destinatários são de domínio reservado (`example.com`, `.test`…, ver `dominioReservado`), registra no log e retorna
`delivered: false` — é assim que os e2e leem os links mesmo com a chave ativa. `fromName` troca só o nome de exibição
(o endereço continua o de `MAIL_FROM`); `replyTo` aceita lista; `headers` leva `In-Reply-To`/`References`. E-mails
transacionais usam `emailLayout` (título, parágrafos, botão, rodapé); os do usuário (proposta, Inbox) usam
`mensagemHtml` (`server/emailTexto.ts`). Links usam `APP_URL`.

### Componentes de interface compartilhados
- **Drawer** (`components/ui/Drawer.astro`): envia o form por `fetch` com `Accept: application/json`; `handleFormPost`
  responde `{ok, redirect}` (flash no cookie) ou `{ok:false, error, fields}`. Em erro o painel continua aberto com a
  mensagem no topo e junto de cada campo (`.field-erro`, `aria-invalid`); fechar com alterações pede confirmação.
  `data-drawer-nativo` no form mantém o POST tradicional. `saveLoadingLabel` define o rótulo durante o envio.
- **Erros por campo**: `fieldErrors(err)` (`lib/forms.ts`) usa o `path` do zod (dê `path: ['campo']` aos `refine`),
  `UserError(msg, campo)` e o nome da restrição única do Postgres (`*_email_*`, `*_documento_*`, `*_nome_*`…).
- **`lib/ui.ts`** (navegador): `toast(msg, tipo, {acao})`, `confirmar({titulo, texto, confirmar, perigo})`,
  `emCarregamento(botao, rotulo)`, `baixarArquivo(url)`. Nunca use `window.confirm`/`window.banketToast` direto.
- **Toast**: erro fica até fechar (`role="alert"`); sucesso some em 5 s; ação opcional (ex.: Desfazer). Todo toast de erro passa por `mensagemAmigavel` (`lib/ui.ts`): "Failed to fetch", JSON inválido e erros HTTP viram texto para o usuário.
- **Checkbox obrigatório** (`components/ui/Checkbox.astro`): o input real é invisível, então o navegador não mostra o
  balão; o componente mostra `mensagemObrigatorio` junto da caixa (`#<id>-erro`, borda `--danger`) e some ao marcar.
  No cadastro, abaixo de "Continuar com o Google", o texto de aceite dos Termos e da Política.
- **Validação nativa em português** (`components/ui/ValidacaoNativa.astro` + `lib/validacao.ts`, nos layouts App, Auth e Formulário): `required`, e-mail, limites e tamanho com mensagem em pt-BR em qualquer idioma do navegador; `setCustomValidity` próprio de um campo prevalece.
- **Confirmar** (`components/ui/Confirmar.astro`, `<dialog>`): também via `data-confirm="Pergunta?"`
  (+ `data-confirm-texto`, `data-confirm-rotulo`); verbos Excluir/Remover/Cancelar/Descartar deixam o botão vermelho.
- **Carregando**: `data-carregando="Salvando…"` no botão de envio de formulário comum.
- **Máscaras** (`lib/mascaras.ts` + `components/ui/Mascaras.astro`): `data-mascara="telefone|cep|numero|cpf|cnpj|dinheiro"`;
  `data-mascara="documento" data-mascara-tipo="<id do select PF/PJ>"` (+ `data-rotulo-documento` no label).
- **Glossário** (`lib/rotulos.ts`): Tipo, Ocasião, Formato de serviço, Estilo gastronômico, Etapa, Propostas (menu) /
  Painel de Propostas (título do quadro).
  A interface usa estes nomes; o banco continua com `tipos_evento`, `categorias_evento`, `status_orcamento`.
- **Cores e foco**: só tokens do design system (ver [Design system](#design-system-interface)). Foco: `:focus-visible`
  global (`--focus-ring-forte`); campos usam borda `--border-focus` + `--focus-ring`; quem zera o `outline`/`box-shadow`
  precisa repor o anel.
- **Listas**: `EstadoVazio` no slot `empty` da `Table` (diferencie "sem cadastro" de "sem resultado": `estaFiltrando`);
  ordenação por coluna com `ordenar` na coluna + `orderBy(ord, MAPA, padrao)` no servidor (`lib/ordenacao.ts`: só
  expressões fixas do mapa entram no SQL); paginação com `?por=20|50|100`.
- **Reordenar** (`components/ui/Reordenar.astro`): `data-reordenar="<url PATCH>"` + `data-id`; na `Table`, prop
  `reordenar` (linhas com `_id`/`_nome`). Servidor: `server/reordenar.ts` (lista branca de tabelas).
- **Orçamento**: sub-abas `OrcamentoAbas` (itens, informações, condições); incluir itens com `AdicionarBusca`;
  remoções sem modal com `useRemoverComDesfazer` (Desfazer no aviso).

### Versão mobile (Fase 3 de UX)
- **Tudo em media queries** — `≤768px` celular, `769–1024px` tablet — para o desktop permanecer intocado.
  Nada de estilo mobile fora de `@media (max-width: …)`.
- Navegação: `NAV_PRINCIPAL` (`lib/nav.ts`) alimenta a `Sidebar` (desktop; só ícones no tablet) e a
  `MobileNav.astro` (barra inferior com Dashboard, Funil, Agenda, Clientes + painel "Mais" com o resto).
  O `.page-content` reserva espaço para a barra; toast sobe acima dela.
- `Table.astro`: cada célula sai com `data-key`/`data-rotulo`; no celular a linha vira cartão rótulo→valor,
  a coluna `acoes` vai para o rodapé do cartão e célula vazia some. Cabeçalho (e ordenação) só no desktop.
- Funil: chips `[data-etapa-chip]` mostram uma coluna por vez (`.kanban-col.mobile-ativa`); mover é pelo menu ⋯.
- `Drawer`: tela cheia no celular; ao abrir, os irmãos da cadeia de ancestrais ficam `inert` (toast e `dialog`
  preservados), Tab circula dentro e o foco volta a quem abriu. Menu do usuário: botão com `aria-expanded`,
  Esc e setas.
- E2e mobile em `tests/e2e/mobile.spec.ts` (viewport 390×844).

### Regra de salvamento (UX-013)
- Ilhas de edição contínua (orçamento, blocos, textos da proposta): salvamento automático com indicador de estado.
- Formulários (drawer, empresa, template, evento): botão Salvar; alterações não salvas pedem confirmação ao sair
  (drawer faz sozinho; página inteira: `data-form-sujo` no `<form>`).
- Exclusão: modal (`data-confirm`/`confirmar`) com o impacto; remoção reversível dentro de uma ilha: sem modal,
  com Desfazer no aviso.
- Filtros e período (selects de listagem, dashboard): aplicam na hora, não precisam de confirmação.

### Planos e gating — `/planos`, `/busca` (`lib/planos/*`, `server/planos.ts`, `server/agendador.ts`)
- **Modelo**: o Banket Busca é uma funcionalidade do Banket (não uma plataforma de mídia; decisão de 18/10/2026), em
  dois níveis: **Perfil Simples** (só o plano Busca, gratuito: 5 fotos gerais sem grupos, 3 tipos de evento e 3 de
  serviço, sem selo, prioridade, cardápio, agenda nem endereço com o nome; o cliente vê os contatos) e **Perfil
  Personalizado** (recurso `busca_personalizado`: **todos os planos pagos** — Essencial e Profissional com 30 fotos e
  6 tipos de cada, Prime com 60 e 10, Master e Completo sem limite; migration 048). `busca_perfis.nivel` = `gratuito`
  (Simples) ou `cliente` (Personalizado), por `nivelEm` (recurso, não o `gratuito` do plano); `trocarPlano` aplica os
  limites do Busca (`aplicarExcedentesBusca`) ao ir para o Simples e os devolve (`restaurarBusca`) ao ir para o
  Personalizado. No site, o card do Essencial traz "Banket Busca Personalizado", a comparação mostra o Personalizado
  nos três planos, e a seção `#banket-busca` (antes de "Para quem é") explica os dois perfis (Simples = plano Busca
  gratuito; Personalizado = todos os planos pagos).
  Os cards de `/planos` no app mostram os destaques de cada plano (`DESTAQUES_PLANO` em `lib/planos/recursos.ts`, mesmo
  texto do site), com o Banket Busca Personalizado.
  **Plano Busca** (gratuito, `publico = false`): só o menu Banket Busca, 1 usuário, o Perfil Simples, aviso de pedido
  só dentro do app, histórico de 3 meses. **Master** (R$ 449, `publico = false`) é o único plano comercial sem limites, contratado pela equipe; no site aparece só
  como chamada abaixo dos cards. **Completo** (interno) libera tudo e é o plano das empresas anteriores à migration 031.
  Preços: Essencial R$ 89, Profissional R$ 197, Prime R$ 297, Master R$ 449 por mês; anual = 10 mensalidades
  (R$ 890, 1.970, 2.970 e 4.490; o site mostra o anual como valor por mês). Limites (migrations 046 e 048):

  | Recurso | Busca | Essencial | Profissional | Prime | Master / Completo |
  |---|---|---|---|---|---|
  | Usuários | 1 | 2 | 5 | 15 | sem limite |
  | Espaços · templates · formulários · modelos de contrato | — | 1 | 3 | 10 | sem limite |
  | Opções de cardápio | — | 3 | 7 | 20 | sem limite |
  | Modelos de e-mail | — | — | 10 | 20 | sem limite |
  | Itens de estoque | — | — | 200 | 1.000 | sem limite |
  | Análises de IA / fundos de proposta por IA (por mês) | — | — | 30 / — | 100 / 20 | sem limite |
  | Mensagens automáticas no Instagram (por mês) | — | — | 1.000 | 5.000 | sem limite |
  | Fotos no Busca | 5 gerais | 30 em grupos | 30 em grupos | 60 em grupos | sem limite |
  | Tipos de evento / de serviço no Busca | 3 / 3 | 6 / 6 | 6 / 6 | 10 / 10 | sem limite |
  | Histórico | 3 meses | completo | completo | completo | completo |

  Quem já passa de um limite não perde nada: o limite só impede criar ou reativar. A fonte de verdade dos valores é
  `planos.recursos` (migrations); esta tabela é o resumo.
- **Gating**: nunca leia `planos` para decidir; use `podeUsar`/`limite`/`exigir`/`exigirLimite`/`exigirLimiteDb` de
  `lib/planos/gating.ts` no servidor (a interface só espelha). `ErroPlano` vira 403 JSON no `jsonEndpoint` e mensagem em
  `userMessage`. Empresa **sem plano** é permissiva. Recurso novo: slug em `RECURSOS` (`recursos.ts`), valor em cada
  plano (migration nova com `UPDATE planos SET recursos = recursos || '{…}'`), prefixo em `rotas.ts` se for módulo,
  `recurso` no item de `nav.ts`.
- **Limites aplicados** (contagens em `CONTAGEM_SQL`): usuários (convite e reativação; ativos + convites pendentes),
  espaços, templates, opções de cardápio, formulários, modelos de documento e de e-mail e itens de estoque (contam os
  ativos: criar ativo ou reativar ocupa vaga), análises de IA e fundos de template por mês (fuso SP).
- **Menu**: itens fora do plano ficam com cadeado (`nav-item--bloqueado`, `data-bloqueado`); o clique abre o painel
  (`components/planos/Upsell.astro`, no `AppLayout`), que também abre com `?bloqueado=` e com qualquer `fetch` 403 de
  plano. Texto do painel: selo "Exclusivo para planos superiores", "Desbloqueie <recurso> no seu buffet", texto padrão,
  "Ver planos e vantagens" e "Continuar no <plano atual>". **Abas e ações** seguem o mesmo padrão `data-bloqueado`
  (abas do evento em `EventoLayout` e sub-abas do orçamento via `recursoDaRota`; "Enviar ao cliente" sem `inbox`;
  "Cadastrar o plano de pagamento" no fechamento sem `financeiro`; "Gerenciado no estoque" sem `estoque`), com as classes
  `.btn-bloqueado` / `.campo-bloqueado` de `global.css`: o clique abre o painel na própria tela, sem navegar. Link direto
  para uma aba bloqueada de evento volta ao resumo do evento (`/eventos/:id?bloqueado=`), não ao dashboard. Item "Banket Busca" depois de Pesquisas, com o ícone `banket` (símbolo do logo no traço dos ícones; a pílula "busca" fica só no cabeçalho da vitrine). Card do plano no rodapé da sidebar (owner/admin).
- **Teste grátis** (modelo do Yosp): toda empresa nasce no plano Busca (`cadastroInicial`). **Escolher um plano inicia
  o teste de 30 dias**, sem cartão: owner/admin, uma vez por empresa (`trial_usado_em`). `/planos?teste=1` é a página de
  seleção ("Escolha o plano para começar"); quem se cadastrou pelo site cai nela depois do cadastro e a cada entrada
  enquanto não escolher. Também `POST /api/planos/trial {plano_id}`; `DELETE` = "não tenho interesse" (some dos avisos
  por 30 dias). Durante o teste, trocar de plano é livre e não muda o prazo (`escolherPlanoNoTeste`, motivo
  `plano_escolhido`: botão "Trocar o teste para este plano" em `/planos` ou `PUT /api/assinatura/plano`).
- **Fim do teste** sem conversão: volta ao plano Busca às 12h (SP) do dia seguinte a `trial_ate` (agendador a cada
  10 min ou a próxima página da empresa). Excedentes: ficam o proprietário e os vínculos mais recentes até o limite;
  os demais ficam `ativo = false` + `bloqueado_plano_em` (nada é apagado; o upgrade reativa). Avisos D-7, D-1 e D0 às
  9h por e-mail para owner/admin.
- **Assinatura** (Stripe, `server/assinatura.ts`, regras puras em `lib/planos/cobranca.ts`): contratar em
  **Configurações › Financeiro** (plano, mensal/anual, Pix ou cartão e, no teste, cobrar agora ou no fim do
  teste via `trial_end`). Cartão → Checkout hospedado (volta em `?checkout=sucesso`, a tela espera o webhook); Pix →
  assinatura `send_invoice` com 7 dias, paga em `/configuracoes/financeiro/pagar/<in_…>` (PaymentIntent Pix ligado à
  fatura, QR Code). Exige CPF/CNPJ válido (e razão social se PJ) em Configurações › Empresa. **O plano pago só entra
  depois da confirmação do Stripe** (`promoverPlano`: cartão com assinatura viva, Pix com fatura paga); até lá fica em
  `plano_pendente_id`. Assinatura cobrando encerra o teste do Banket (`trial_ate = NULL`). Troca com assinatura:
  proração do Stripe na próxima fatura. Cancelar = no fim do período (desfazer possível); "Cartão e recibos" abre o
  Portal do Cliente. **Rebaixam para o Busca** (cancelando no Stripe e anulando faturas abertas antes): fim do teste
  sem assinatura, fatura vencida não paga às 12h de D+1, assinatura `unpaid` ou encerrada. 1ª fatura Pix não paga até
  D+1 12h do vencimento: a contratação é desfeita (sem rebaixar). Plano pago sem teste nem assinatura (Completo,
  Manager) é `manual`: nada acontece sozinho, mas a empresa pode assinar (o plano escolhido entra após o pagamento). E-mails: assinatura confirmada, pagamento recusado, fatura Pix, cancelamento
  agendado e rebaixamento (dedup em `plano_avisos`). Sem `STRIPE_SECRET_KEY` ou sem preço no plano
  (`scripts/stripe-bootstrap.mjs` grava os ids), "Assinar" vira "Falar com a equipe". O Manager continua podendo
  trocar o plano pelo HCP (`plan_slug`); ver INTEGRACAO_HWESTA.md.

### Banket Busca: vitrine pública — `/vitrine/*` (em produção, `busca.banket.com.br/*`)
- **Separação em andamento (12/2026)**: a vitrine pública ganhou app próprio em `../busca` (contêiner `banket-busca`,
  ver `busca/README.md`), que é quem responde em `busca.banket.com.br` depois da virada do Nginx. Ele importa de
  `app/src` o código comum (`lib/busca/*`, `BuffetCard`, `CampoCidade`, `Icon`, `GoogleTagManager`, `styles/global.css`
  e `busca.css`, `lib/icones`, `lib/rateLimit`, `lib/mail`): mudar esses arquivos muda os dois apps, e o Busca precisa de
  `make busca-deploy` para refletir. Conecta ao banco pelo papel `banket_busca` (migration 064: sem superusuário, só as
  tabelas e colunas da vitrine, escrita só em `busca_metricas_dia`); **tabela ou coluna nova lida pela vitrine pede GRANT
  em migration**. O pedido de reivindicação chega ao SaaS por `POST /api/interno/busca/reivindicacoes` (`lib/interno.ts`:
  chave `BUSCA_INTERNO_KEY` e recusa do que vier pelo Nginx). A prévia do perfil usa link assinado
  (`lib/busca/previa.ts`). Até a limpeza (fase 2b) as cópias em `pages/vitrine`, `pages/api/vitrine`, `server/busca/
  {publico,locais,vitrine,sitemap}.ts` e o roteamento por host continuam aqui: **correção na vitrine vai nos dois lugares**.
- **Rotas**: `/` (buscador, tipos com contagem, serviços, "Cidades mais buscadas", como funciona, destaques, depoimentos,
  chamada para buffets), `/buscar` (filtros na URL, `noindex` com canonical para a página-base; sem filtro nem ordenação
  por preço), `/buffet/[slug]` (perfil), as **páginas de categoria e local** (abaixo), `/sitemap.xml` (índice de páginas gerais, categorias, locais e perfis),
  `/sitemap-categorias.xml`, `/sitemap-cidades.xml`, `/sitemap-perfis.xml`, `/sitemap-paginas.xml` (home), `/orcamento` (provisória até a fase 6), `/api/vitrine/cidades`.
  A landing antiga `/buffet/[tipo]/[cidade]` só redireciona (301) para a página nova.
- **Páginas de categoria e local** (10/11/2026; `lib/busca/categorias.ts`, `server/busca/locais.ts`,
  `components/busca/PaginaLocal.astro`): `/{categoria}/` (hub nacional), `/{categoria}/{cidade-uf}/`,
  `/{categoria}/{cidade-uf}/{bairro}/`, `/buffets-em/{cidade-uf}/` e `/buffets-em/{cidade-uf}/{bairro}/`. Categorias na
  tabela `CATEGORIAS` (todos os tipos de `TIPOS_EVENTO` e a domicílio; o perfil entra por tipo de evento, serviço ou
  `atende_domicilio`); sem página para combinações sem inventário. O índice `/sitemap.xml` aponta para os sitemaps
  de páginas gerais (home), categorias, cidades/bairros e perfis publicados de empresas ativas; URLs de perfil permanecem iguais.
  Cidade sempre com UF (`busca_cidades.slug`), bairro = `slugTexto(bairro)`, barra final e minúsculas (301). A cidade
  lista os buffets com sede nela ou que a atendem (`busca_perfil_cidades`); o bairro, só os com sede nele. **Indexação**: toda página com ao menos um buffet publicado de empresa ativa é indexável e entra no sitemap,
  independentemente da completude do perfil (inventário em cache de 10 min). Página sem buffet = 404. Template:
  H1 `{Categoria} em {Cidade}` / `Buffets em {Cidade}`, title `… : N buffets com orçamento grátis | Banket Busca`
  (`tituloCompleto` do `VitrineLayout`), description e intro (80–150 palavras) com os fatos do local, breadcrumb visível
  + `BreadcrumbList`, lista com os cards e filtros da busca (os filtros levam a `/buscar`), paginação com links reais
  (24 por página, `?pagina=N` com canonical própria; `?pagina=1` → 301 para a base), links para bairros/cidades e as
  outras categorias. `/buscar` só com tipo/serviço (+ cidade) → 301 para a categoria; só com a cidade → 302 para a página
  do local quando ela é indexável (o mesmo vale para as sugestões da busca única, que já trazem a URL). Home, rodapé
  (categorias, pares categoria × cidade, cidades) e perfil ("Voltar aos resultados", tipos de evento e serviços) linkam
  para essas páginas; serviços sem categoria continuam em `/buscar`. Buscas sem categoria equivalente usam a
  canonical do local indexável, quando disponível, ou da home. Listagens por ids não usam o teto de candidatos da busca.
- **Busca** (`buscarBuffets`): pré-filtro SQL largo (tipo, 200 km da cidade) → `compativel` (tipo, local, capacidade e,
  só para cliente Banket com agenda, data ocupada por evento aprovado ou bloqueio) → `passaFiltros` (serviço, restrição,
  atendimento, nota, raio) → `ordenar` (`lib/busca/ranking.ts`) → "Mostrar mais" de 12 em 12.
  Relevância igual para todos: distância 30%, avaliação 25%, completude 20%, resposta (cumprimento do prazo) 15% e
  atividade recente 10% (perfil atualizado ou pedido respondido; 0 em 90 dias). Pagante (`busca_prioridade`) ganha
  bônus de até 0,15 × completude × fator de distância (cai a 0 em 2× o raio); as 3 primeiras posições são **Destaque**
  (pagantes com relevância ≥ 0,40; rótulo no card e "Como ordenamos os resultados" na lista); na lista comum, no máximo
  3 pagantes seguidos (recomeça a cada página); empatados (< 0,03) em rodízio diário (semente dia SP + cidade + tipo).
  "Melhor avaliados" e "Mais próximos" ignoram bônus e destaque. `BUSCA_RANKING_PESOS` e `BUSCA_RANKING_REGRAS`
  sobrescrevem. Selo, prioridade, cardápio e disponibilidade vêm de `fn_tenant_pode` (plano), nunca do navegador.
  Acompanhamento semanal: participação de pagantes e gratuitos nas aparições e nos cliques (referência: pagantes com
  50–60% dos cliques, gratuitos com pelo menos 30% das aparições) e taxa de clique por posição; o ajuste é por
  `bonus_pago` e `vagas_destaque` em `BUSCA_RANKING_REGRAS`, sem mudar código.
- **Card** (`BuffetCard`): o card inteiro e o botão "Ver detalhes" levam ao perfil (sem seleção múltipla). A página de
  busca guarda a URL completa (filtros, ordem, página) em `sessionStorage` (`banket-busca-ultima`); o "Voltar aos
  resultados" do perfil usa essa URL (sem ela, cai nos critérios principais).
- **Pedido de orçamento no perfil** (contato com um toque para todos; o pagante tem caminhos a
  mais, nunca a menos; nunca bloquear link nem cópia dos contatos do gratuito, para não esvaziar a busca): buffet **pagante** =
  perfil `nivel = 'cliente'` (Perfil Personalizado) com formulário ativo → botão **Receber orçamento sem compromisso**
  ("Obter orçamento" na barra do celular) abre um modal com o formulário do buffet (o marcado `usar_no_busca`, senão o
  ativo mais antigo) num `<iframe>` de `APP_URL/f/<slug>?busca=<perfil>&tipo=&data=&convidados=` (`perfilCompleto` →
  `formularioSlug`), e o secundário **Falar no WhatsApp** (`wa.me` com a mensagem já preenchida com tipo, data e
  convidados da busca) + "Ver outros contatos". Os demais (gratuito, importados, pagante sem formulário) mostram **Ver
  contatos**: modal com WhatsApp (sem mensagem pronta), telefone, e-mail, Instagram e site (`contatos`, sempre
  devolvido). A página `/orcamento` ficou sem links.
- **Sem preço** (decisão de 16/10/2026): nenhuma menção a preço na vitrine (card, perfil, card lateral, landings,
  JSON-LD sem `priceRange`/`makesOffer`). Não há pacotes.
- **Perfil**: cliente (recurso `busca_cardapios`) mostra a seção **Cardápios** com as opções de cardápio **ativas e
  marcadas como públicas** (toggle "Cardápio público" no topo do editor da opção, ao lado de "Cardápio ativo") do
  catálogo do app (seções e itens, sem preço) e a disponibilidade; gratuito, "Consultar disponibilidade". Fotos com
  grupo (tags) aparecem separadas por grupo na seção Fotos. JSON-LD `LocalBusiness` + `AggregateRating`.
- **Endereço do perfil**: `/buffet/<slug>` em todos os planos. A migration 053 converte os UUIDs existentes e o trigger
  `busca_slug_publico` gera slugs do nome para cadastros e importações, com sufixos `-2`, `-3`… em colisões. Endereços
  atuais e antigos são reservados globalmente, com lock transacional; não mudam ao renomear ou rebaixar o plano.
  O recurso `busca_slug` permite escolher outro endereço na etapa 1, digitando ou pela **varinha de IA**
  (`POST /api/busca/endereco-sugestoes`). A escolha vira a URL oficial (canonical, links e sitemap); o UUID e todo o
  histórico continuam resolvendo com 301 direto para a oficial. Apagar a escolha gera novamente um slug automático.
  Slugs já legíveis são preservados na conversão. O banco preserva o histórico mesmo com versões anteriores do app.
- **Galeria do topo** (`vp-galeria--N`): conta só fotos reais (a imagem padrão não conta); sem foto, a imagem padrão
  sozinha; 1 foto, ela sozinha; da 2ª em diante, miniaturas (até 4) sem espaço vazio na grade.
- **Busca**: a faixa dos filtros aplicados sempre ocupa o espaço ("Nenhum filtro selecionado" quando vazia), sem salto.
- **Sem fotos**: card e perfil usam a imagem padrão `public/thumb-buffet.webp` (`FOTO_PADRAO` em `lib/busca/url.ts`, com
  `?v=` = 8 primeiros caracteres do md5sum: ao trocar a imagem, atualize o `?v=` para furar o cache de 4 h do Cloudflare),
  também como `og:image`; o JSON-LD não a declara como foto do buffet (nem quando ela está gravada como foto, caso dos
  perfis de demonstração desde a migration 035).
- **Métricas**: aparições (cards exibidos), visualizações (perfil), `cliques_orcamento` (abriu o formulário) e
  `cliques_contato` (abriu os contatos ou tocou num canal) por dia em `busca_metricas_dia`; os cliques chegam por
  `POST /api/vitrine/metrica` (`{perfil, tipo}`, uma vez por IP, perfil e tipo a cada 30 min); robôs e clientes de
  linha de comando não contam (`ehRobo`). Avaliações do perfil = `busca_avaliacoes` publicadas + pesquisas de
  satisfação respondidas (`SQL_AVALIACOES` em `server/busca/publico.ts`; pesquisa de evento no espaço de outra unidade
  não entra); `busca_perfis.nota_media/total_avaliacoes` por `busca_recalcular_avaliacoes`.
- **Host**: com `BUSCA_URL`, o middleware reescreve `busca.banket.com.br/x` para `/vitrine/x` (`decidirHost`), deixa
  estáticos, `/busca-media` e `/api/vitrine` passarem, e redireciona (301) `app…/vitrine/*` para o subdomínio. As páginas
  da vitrine não consomem o cookie de flash e saem com `Cache-Control: public, s-maxage=300`.

### Banket Busca: importação da base — `scripts/importar-busca.mjs`
- Entrada: CSV da coleta (Google Maps + sites; `base/` fica fora do git), em dois formatos detectados sozinhos: o de
  16/10 (`;`, colunas `*_valido`, `e_buffet_ia`; só São Paulo) e o de 17/10 (`,`, `email`/`telefone`/`whatsapp_celular`,
  `origem_email`, `codigo_ibge` de várias cidades). Ajustes manuais opcionais em `base/revisao/` (`removidos_categoria.csv`
  reincluir, `mantidos_categoria_limitrofe.csv` remover, `redes_propostas.csv` `manter_no_grupo`/`nome_conta`); relatório
  em `base/revisao/simulacao-<arquivo>.csv`. Conexão `DATABASE_URL_SYSTEM`. Sem `--gravar` é simulação (ROLLBACK).
- **Só buffets** (o Banket é nichado): use `--estrito` (padrão desde 19/10/2026). Categoria de buffet (infantil,
  casamento, para festas, serviço de bufê) entra salvo nome de outro negócio (bolos, salgados, balões, brinquedos,
  locação, parque, bar, mágico…); "Serviço de catering" precisa de sinal de evento no nome e não pode ser alimentação
  corporativa; demais categorias do ramo só com "buffet"/"catering" no nome; categorias fora do ramo (restaurante,
  padaria, marcenaria — "buffet" também é móvel —…) com "buffet" e palavra de evento; buffet por quilo nunca. Sem
  `--estrito` vale a regra antiga (categoria do ramo; limítrofes com sinal de buffet). `--sem-categoria` só para análise.
- **Contato**: `relevante = sim`, nome e ao menos um contato válido (e-mail, telefone, WhatsApp, Instagram ou site): sem
  e-mails setoriais (compras@, sac@…), de órgão público ou de plataformas; e-mail da busca web só se exclusivo e com o
  nome; WhatsApp só celular; telefone preferindo o DDD da cidade; site só domínio próprio que respondeu. E-mail,
  Instagram, site ou CNPJ usado por linhas de nomes sem relação é ignorado (dado de plataforma de links).
- **Deduplicação** (obrigatória; a base nova repete as cidades já importadas): fica de fora `place_id` já importado ou
  em `busca_exclusoes`; mesmo e-mail, WhatsApp, telefone, Instagram ou domínio de site de um perfil existente; mesmo
  nome a até 300 m de um perfil existente ou de outra linha; mesmo nome e contato no arquivo; mesmo WhatsApp/telefone a
  até 150 m de outra linha (o mesmo lugar com duas fichas no Google).
- **Redes**: unidades que compartilham e-mail, Instagram, CNPJ ou domínio do site são uma empresa (telefone não conta);
  nome da conta = prefixo comum dos nomes (ou o informado na revisão); o perfil mantém o nome da unidade.
- **Caracterização**: tipos de evento da coluna `tipos_evento` (15 anos → debutante, aniversário adulto → aniversário…)
  e da categoria; serviços pelos termos, categoria e nome, **sem** "buffet" e "catering" (genéricos); espaço próprio e
  domicílio pela coluna ou pela categoria/nome, domicílio com raio de 25 km; descrição neutra montada só com esses dados.
  Perfis publicados direto (etapa 6), completude calculada como em `lib/busca/onboarding.ts`; nota do Google não entra.

### Banket Busca: reivindicação de perfil — `/para-buffets/reivindicar`, `/equipe/reivindicacoes`, `/auth/reivindicar` (`server/busca/reivindicacao.ts`)
- Perfil **reivindicável** = empresa `origem_cadastro = 'importacao'` sem nenhum usuário. O perfil público mostra
  "É o proprietário deste buffet?" e a home tem o botão "Meu buffet já está aqui"; os dois levam à página de
  reivindicação (`/para-buffets/reivindicar/<id ou endereço>`; o antigo `?buffet=` redireciona), que tem busca pelo nome (instant search) e duas opções: **assumir e
  completar o perfil** (destaque) ou **remover** o buffet. A pessoa deixa nome, cargo, e-mail e WhatsApp.
- **A atribuição é sempre manual**: o pedido entra em `busca_reivindicacoes` (`pendente`), a equipe recebe e-mail e quem
  pediu recebe um recibo com os canais do perfil mascarados. Em `/equipe/reivindicacoes` (só e-mails de
  `BANKET_EQUIPE_EMAILS`; outros recebem 404) a equipe vê os canais reais do perfil, confere a posse fora do sistema e:
  **aprova assumir** → `aprovarAssumir` envia ao e-mail conferido o link `/auth/reivindicar?token=` (auth_tokens tipo
  `reivindicacao`, 72 h; status `aprovada`) → a pessoa cria o acesso (ou informa a senha), vira **owner da empresa
  inteira** (todas as unidades), a empresa recebe `aplicar_padroes_tenant_completo` e cai em `/busca` (status
  `concluida`; plano continua o Busca); **aprova remover** → `aprovarRemocao` grava `busca_exclusoes` e apaga o perfil,
  o espaço da unidade e a empresa se não sobrar unidade; ou **recusa** com o motivo (vai por e-mail a quem pediu).
- `scripts/importar-busca.mjs` não traz de volta quem está em `busca_exclusoes` (place_id, e-mail ou telefone).
- **Remoção = pedido de titular (LGPD)** (25/11/2026, `server/busca/privacidade.ts`): todo pedido de remover vai também
  para a área **Privacidade** do Manager Hwesta como "Eliminação" (prazo de 15 dias, origem = página de reivindicação,
  referência `banket-busca:reivindicacao:<id>`); a equipe continua decidindo aqui, e `aprovarRemocao`/`recusar` informam
  o desfecho ao Manager (Atendido/Recusado com o texto). Best-effort: o que não chegou (`privacidade_id` nulo ou
  decidido sem `privacidade_fechado_em`, migration 054) é reenviado ao abrir `/equipe/reivindicacoes`. O pedido é só do **perfil público** (importado, sem usuário), nunca de uma conta de
  cliente: vai com controlador Hwesta e sem `tenant_id`; buffet com conta despublica o perfil em `/busca`.
  Contrato: seção 4.3 do PROTOCOLO.md do HCP.
- **Assumir = lead no Board de Conversão do Manager** (26/11/2026, `server/busca/conversao.ts`): todo pedido de assumir
  vira card em "Novo Lead" no funil **Conversão** do Board do Banket no Manager Hwesta (`POST /api/public/crm/leads`,
  referência `banket-busca:reivindicacao:<id>`, com os canais reais do perfil no texto para a conferência). A equipe
  confere em "Em contato" e move para **Ganho**: o Manager chama `POST /api/hwesta/v1/profile-claims/approve`, que roda
  `aprovarAssumir` (link de criação do acesso ao e-mail do card, plano Busca). **Perdido** não muda nada no Banket (o
  pedido fica pendente). Com `HWESTA_MANAGER_URL`/`HWESTA_APP_KEY` configurados, `/equipe/reivindicacoes` só mostra os
  pedidos de assumir com o link do card (aprovar/recusar ficam no Manager). Best-effort: o que não chegou
  (`crm_card_id` nulo, migration 056) é reenviado ao abrir a fila. Contrato: seção 4.4 do PROTOCOLO.md do HCP.
- Perfil importado (com linha em `busca_importacao`) **não é despublicado** pelo `recalcular` quando o dono salva uma
  etapa incompleta: segue na busca enquanto ele completa (a completude pesa no ranking). Se ele despublicar, as regras
  normais (etapas 1 a 5) valem para publicar de novo. E-mails de provedores gratuitos valem como canal de confirmação.

### Banket Busca: área do buffet — `/busca?etapa=1..6` (`server/busca/onboarding.ts`, `lib/busca/onboarding.ts`, `components/busca/onboarding/*`)
- **Desempenho** (`/busca/desempenho`, botão na faixa de situação; `server/busca/desempenho.ts`): últimos 30 dias.
  Perfil Simples: aparições, visualizações e cliques em contato + "O que você deixou de ganhar" (média de pedidos dos
  perfis personalizados da cidade, ou do estado, só com 3+ perfis) e o convite para o teste do Personalizado.
  Personalizado: visualizações por dia (com a tabela), funil perfil → contato/formulário → pedido → aprovado, pedidos
  por origem, cumprimento do tempo de resposta e médias da região.
- **Cadastro gratuito**: `/auth/cadastro?plano=busca` (links da vitrine) grava `usuarios.origem_cadastro = 'busca'`; a
  empresa nasce no plano Busca (`cadastroInicial`) e quem entra cai em `/busca`.
- **Onboarding** = a própria página `/busca` do menu Banket Busca, dentro do `AppLayout` (faixa de situação com
  publicado/rascunho, etapas concluídas, completude e link da prévia; lista de etapas `Etapas.astro` à esquerda;
  `/busca/cadastro` redireciona 301 para `/busca`): 1 Dados da empresa (nome, CNPJ/CPF, e-mail, telefone/WhatsApp e logo **não são pedidos**: vêm de Configurações ›
  Empresa, mostrados só para leitura com "Editar dados da empresa" e o que falta para concluir; `sincronizarPerfisComEmpresa`
  copia para os perfis ao salvar a empresa, ao abrir `/busca` e ao salvar a etapa — celular vira WhatsApp, fixo vira
  telefone, logo PNG/JPG/WebP copiado para `busca/`, nome só quando há um perfil; o tempo de resposta aparece só para
  leitura, vindo de Configurações › Empresa; aqui ficam Instagram/site, endereço do perfil e descrição ≥ 80) · 2 Eventos e serviços
  (tiles; plano gratuito até 3 de cada, conferido no servidor com `ErroPlano` → painel de upsell) · 3 Região
  (cidade-base com autocomplete, espaço próprio com CEP pelo ViaCEP, domicílio com raio 10/25/50/100 km, outras cidades
  atendidas) · 4 Capacidade (mínimo ≤ máximo, aceita eventos menores sob consulta) · 5 Fotos (área de envio com
  clicar ou arrastar e soltar e miniaturas antes de enviar; JPG/PNG/WebP, reduzidas no navegador, capa, ordem, legenda; gratuito: 5 fotos gerais; planos pagos: sem limite e com **grupos** por evento
  (`busca_fotos_tags`; campo Grupo no envio e por foto, galeria agrupada)) · 6 Revisão (resumo por etapa, card da
  busca, aceite e Publicar/Despublicar). Sem pacotes nem preço. Cada etapa grava ao salvar; em erro, o que foi digitado
  volta (cookie curto `banket_busca_rascunho`). Publicar exige 1 a 5 (≥ 3 fotos); perder uma condição despublica e
  avisa. Endereços antigos com `?etapa=7` caem na revisão.
  "Cardápios" e "Disponibilidade" aparecem na lista como "Exclusivo Banket" (cadeado + upsell no gratuito).
  Planos pagos ainda têm o campo "Endereço do perfil" na etapa 1 (gratuito vê o endereço com o id e o cadeado).
- **Prévia**: `/vitrine/buffet/<slug>?previa=1` mostra o perfil ainda não publicado só para quem está logado na empresa
  dona (`private, no-store`, `noindex`); fica no host do app.
- **Host do Busca**: `busca.banket.com.br` serve **só a vitrine pública**. Toda tela interna e de cadastro (`/busca`,
  `/planos`, `/auth`, `/conta`…) fica em `app.banket.com.br`: no host do Busca elas redirecionam (302) para o app
  (`AREA_NO_HOST_BUSCA` vazio em `lib/busca/host.ts`; `urlArea` sempre aponta para o app). Com
  `COOKIE_DOMAIN=.banket.com.br` a sessão (`banket_sessao`) vale nos dois hosts; o cookie antigo `banket_session` (só
  do app) continua aceito e sai no próximo login.

### Central de Ajuda — `/ajuda/` (projeto `help/`, runbook em [help/DEPLOY.md](../help/DEPLOY.md))
- Base de conhecimento com um artigo por funcionalidade (21 categorias, uma por pasta de `help/support/`). Site estático
  (Astro 5 + busca Pagefind) num contêiner próprio (`banket-help`, `127.0.0.1:5175`), servido no mesmo host do app para
  o cookie de sessão valer sem mudar o domínio. Visual: estrutura do protótipo do Claude Design (`help/central-ajuda/`)
  com os tokens do design system do Banket (`help/site/src/styles/tokens.css` = cópia de `src/styles/tokens.css`,
  `npm run sync:tokens`), ícones Tabler.
- **Login obrigatório**: o Nginx do host faz `auth_request` em `/api/ajuda/sessao` antes de repassar qualquer arquivo
  (HTML, imagens, índice de busca); sem sessão → `302 /auth/login?next=<página>` (o login volta para a página; `next`
  só aceita caminho interno, `destinoInterno`), empresa suspensa → `/conta-suspensa`. Vale para todos os planos. O "sim"
  fica 30 s em cache no Nginx por cookie; o redirect sai com `Cache-Control: no-store` (Cloudflare).
- Conteúdo em `help/support/` é a fonte única: o build lê direto de lá, valida links e imagens (`npm run
  check:content`) e reescreve os links entre `.md`. URL = pasta e arquivo sem o prefixo numérico
  (`04-orcamento/01-criar-orcamento.md` → `/ajuda/orcamento/criar-orcamento/`). Publicar = `make help-deploy` em `app/`
  (não reinicia o app); `make help-rollback` volta a imagem anterior.

### Google Tag Manager — `components/GoogleTagManager.astro`
Snippet oficial, fonte única dos IDs e só em produção: `app.banket.com.br` = `GTM-MXR2K7FR` (`Layout`, `AuthLayout`, `LegalLayout`), `busca.banket.com.br` = `GTM-MW2LK75W` (`VitrineLayout`, fora de `?previa=1`). **Sem GTM** (a visualização de página manda a URL ao Analytics): qualquer endereço com `?token=` ou `?email=`, `/print/*` e `/p/*` (regra no componente, vale também para 404/500), e `/f/*` (`FormularioLayout` não usa o componente). O site institucional tem container próprio (ver Site institucional).

### Health check
`GET /api/health` → `{status:'ok'}` ou 503 se o banco não responde (usado no deploy).

### Integração com o Manager Hwesta (HCP v1) — detalhes em [INTEGRACAO_HWESTA.md](INTEGRACAO_HWESTA.md)
- **Leitura direta** (desde 23/10/2026): o Manager lê métricas no Postgres pelas views `manager_ro.*` (migration 050),
  pela rede interna `hwesta_data_net`, com o papel `manager_reader`. As views são contrato: ver INTEGRACAO_HWESTA.md.
- O Manager (`manager.hwesta.tech`) gerencia empresas, usuários, plano, suspensão e chamados **só por HTTP**, pelas
  rotas `/api/hwesta/v1/*` (públicas no middleware; autenticadas por Bearer `HWESTA_MANAGER_KEY`).
- `src/lib/hwesta/` é o núcleo genérico do protocolo (vem da skill `integrar-gestao`; não editar aqui). O que é do
  Banket fica em `src/lib/hwesta/adapter.ts` (conexão de sistema) e nas `capabilities` que ele declara.
- **Kill-switch**: `tenants.status` ≠ `active` → o middleware redireciona para `/conta-suspensa` (API: 403
  `ACCOUNT_SUSPENDED`). O status vem em `getMembership`; ao mudá-lo, chame `invalidateTenant()`.
- **Planos**: o catálogo é do Manager; aqui só o snapshot em `hwesta_entitlements`. Use `can()`/`limit()`/
  `withinLimit()` de `lib/hwesta`. Empresa sem snapshot não sofre restrição; nenhum limite é aplicado hoje.
- **Suporte** (`/suporte`, `server/suporte.ts`): chamados abertos no helpdesk do Manager; cada usuário vê os seus,
  na empresa atual. Respostas chegam também como evento em `hwesta_events`.

---

## Design system (interface)

Fonte de verdade: o diretório [`design-system/`](design-system/readme.md) — `readme.md` (fundamentos de conteúdo e
visual), `tokens/`, `components/<grupo>/` (cada componente em React com `.d.ts`, `.prompt.md` e o CSS `.bk-*` do grupo),
`ui_kits/banket-app/` (telas de referência; abra o `index.html` por um servidor HTTP) e `guidelines/`.
A aplicação **não importa** esse CSS nem os componentes React: ela implementa os mesmos valores nos componentes
Astro/Preact, com os nomes de classe próprios. O CSS `.bk-*` é a especificação de medidas, cores e estados.

**Direção:** "ateliê de cerâmica" — papel quente, argila e terracota; calmo e profissional. Cerca de 85% neutros
quentes, 10% terracota, 5% esmaltes (sálvia, ocre, cobalto, vinho). Sem gradiente, textura, emoji ou cinza frio.

### Tokens (`src/styles/tokens.css`)

Cópia de `design-system/tokens/*.css` mais os `@font-face` (General Sans em `/public/fonts`). Ao mudar o design system,
recopie os valores; não crie variável de cor fora dele. No código do produto use os **aliases semânticos**:

| Papel | Tokens |
|---|---|
| Superfícies | `--bg-app` (fundo, argila-50) · `--bg-surface` (cards) · `--clay-25` (cabeçalho de tabela, hover de linha, painéis) · `--bg-subtle` · `--bg-sidebar` · `--bg-accent-subtle`/`--bg-accent-soft` (destaque terracota) · `--bg-overlay` (scrim) |
| Texto | `--text-strong` · `--text-heading` · `--text-body` · `--text-secondary` · `--text-muted` · `--text-placeholder` · `--text-link`/`--text-accent` (terracota-700) · `--text-on-accent` |
| Bordas | `--border-subtle` (divisórias) · `--border-default` (cards) · `--border-strong` (campos, botões secundários) · `--border-accent` · `--border-focus` + `--focus-ring` |
| Ações | `--action-primary` (terracota-600; hover `-hover`, press `-active`) · `--action-secondary-*` · `--action-ghost-hover` |
| Situação | `--success*` (sálvia) · `--warning*` (ocre) · `--danger*` (vinho — erro nunca é terracota) · `--info*` (cobalto) |
| Funil | `--stage-new` · `--stage-negotiation` · `--stage-won` · `--stage-lost` (as etapas reais usam `status_orcamento.cor`, cujos padrões são estes tons) |
| Tipografia | `--font-sans` (General Sans) · `--font-mono` (variáveis `{nome_cliente}` e hex) · `--fw-regular` 400 / `--fw-medium` 500 · `--fs-11…40` · papéis `--type-*` |
| Espaço e forma | `--space-*` (base 4px) · `--radius-xs|sm|md|lg|xl|full` (4/6/8/12/16/pílula) · `--shadow-xs|sm|md|lg|xl|inset` · `--dur-fast|base|slow` + `--ease-out` |
| Layout | `--sidebar-width` 248 · `--header-height` 64 · `--subnav-height` 48 · `--content-pad-x/y` 32/28 · `--drawer-width` 560 · `--control-h-sm|md|lg` 32/40/48 |

### Regras

- **Tipografia**: General Sans, pesos **400** (texto) e **500** (interface e títulos); 600/700 não são usados na interface.
  Corpo 14px/1,5; rótulos 13px/500; legendas 12px; título de página 20px; saudação 24px; título de card 15px/500;
  KPI 28px/500 com `--ls-tight`. Números em colunas e valores: `font-variant-numeric: tabular-nums` (classe `.tabular`).
- **Caixa**: *sentence case* em títulos, botões, rótulos, abas e tags. Única exceção: **eyebrows** (rótulo de KPI, rótulo
  de grupo, dias da semana) — classe `.eyebrow` (11px/500, caixa alta, `--ls-eyebrow`).
- **Cantos**: campos e botões 8 · cards, tabelas e painéis 12 · tags 6 · checkbox e botões mínimos 4 · badges e switches em pílula.
- **Cards**: fundo branco, borda `--border-default`, raio 12, `--shadow-xs`; título 15px/500 com ícone em quadro
  `--bg-accent-subtle`/`--terracotta-600`. Card clicável: hover com `--border-strong` + `--shadow-md`.
- **Sombras** quentes e curtas: `xs` cards, `sm` controles, `md` hover, `lg` menus e barra flutuante, `xl` drawers e diálogos.
  Transparência e blur só no scrim (`--bg-overlay` + blur 2px) e na barra de ações flutuante (branco 92% + blur 8px).
- **Estados**: hover escurece um passo (primário 600→700; `--action-ghost-hover` em ícones; `--clay-25` em linhas);
  press = mais um passo + `translateY(.5px)`; movimento com `--dur-*` e `--ease-out`, sem bounce.
- **Botões**: um só primário por região; ação de card = `secondary`; destrutiva = `danger`; de linha de tabela =
  `.row-action`; texto no formato verbo + objeto ("Novo cliente", "Exportar CSV").
- **Microcopy**: pt-BR, voz prática e direta; valor vazio = travessão `—` (`.vazio`; a `Table` já faz isso com `''`,
  `null` e `'-'`); metadados separados por ` · `; contagens com dois dígitos em cards e colunas; sem emoji.
- **Ícones**: Tabler outline, traço 1,5 (1,75 até 16px), tamanhos 16 (botões) · 18 (padrão) · 20 (sidebar) · 22–26
  (estados vazios). `<Icon name="circle-plus" size={18} />`; em scripts, `svgIcone(nome, tamanho)`. Ícone novo: copie o
  miolo de `icons/outline/<nome>.svg` do pacote `@tabler/icons@3.19.0` para `lib/icones.ts`. Em pseudo-elementos de CSS
  use as data-URI de `global.css` (`--icone-chevron-down`, `--icone-alert-circle`, `--icone-check`) com `mask`.
- **Celular** (≤768px) e tablet (769–1024px) seguem os mesmos tokens, sempre dentro de media query.
- **`hidden`**: `global.css` garante `[hidden] { display: none !important }`; não precisa repetir por componente.
- **Estilo de célula de tabela**: a `Table` não tem variante por coluna; as páginas usam
  `:global(.data-table tbody td[data-key='…'])`. O cabeçalho da coluna `acoes` fica só para leitores de tela.

### Do design system para o código

| Design system | Na aplicação |
|---|---|
| Button, IconButton | `components/ui/Button.astro` (`primary · secondary/outline · ghost · soft · text · danger · success · dark`; `sm · md · large`; `icon`, `iconRight`); em HTML montado à mão e nas ilhas: `.btn .btn-<variante> .btn-<tamanho>` (os estilos ficam em `global.css`) |
| TextInput, Select, Textarea, Field | `.field` + `label` + campo, `.control`, `.form-grid` (`global.css`); telas de autenticação: `components/ui/Input.astro` |
| Checkbox, Switch | `components/ui/Checkbox.astro`; `.chip` (seleção em pílula) e `.switch` / `.switch-sm` (`global.css`) |
| FileField | `components/ui/FileUpload.astro` |
| SegmentedControl | `.segmented` |
| Tag · StatusBadge · StageDot | `.tag` (+ `tag-accent|sage|ochre|cobalt|wine`, `tag-sm`) · `.badge` (+ `badge-success|warning|danger|info|accent`) · `.status-name` + `.dot` |
| Table, Pagination, ReorderControls | `components/ui/Table.astro`, `Pagination.astro`, `Reordenar.astro` |
| Card | `components/ui/SectionCard.astro` (`title`, `description`, `icon`, `collapsible`, slot `actions`); título avulso com ícone: `.bloco-titulo`; rótulo → valor: `.kv` |
| CatalogCard | `components/ui/InfoCard.astro` (`title`, `description`, `rows`, `tags`; slots `status`, `subtitle`, padrão e `footer`) |
| StatCard, FunnelBreakdown, AgendaItem | `pages/dashboard/index.astro` |
| KanbanColumn, EventCard, Menu | `pages/eventos/index.astro` |
| CalendarMonth | `pages/agenda/index.astro` |
| Toolbar | `components/ui/PageToolbar.astro` |
| EmptyState | `components/ui/EstadoVazio.astro` |
| Drawer | `components/ui/Drawer.astro` (`md` = 560px, `lg` = 720px; Excluir/Salvar no cabeçalho) |
| Sidebar, AppHeader, UserMenu, Tabs | `components/Sidebar.astro`, `Topbar.astro` (título "Módulo / Página" vira trilha), `Submenu.astro`, `MobileNav.astro`; abas dentro da página: `components/orcamento/OrcamentoAbas.astro` |
| BackLink | classe `.voltar` (`global.css`) |
| CopyField, FormSection | formulários (`pages/formularios/*`, `components/formularios/FormularioEditor.tsx`, `styles/formularios.css`); seções numeradas também no editor de opção (`styles/editor.css`) |
| ActionBar (barra flutuante com o estado do salvamento) | editor de formulário (`styles/formularios.css`) e construtor de orçamento / blocos (`.orc-barra` em `styles/orcamento.css`) |
| VariableChip, ColorInput | `pages/configuracoes/empresa.astro` (variáveis do e-mail) e `components/templates/TemplateForm.astro` (cores do template) |
| Toast e modal de confirmação (não existem no kit) | `components/ui/Toast.astro` e `Confirmar.astro`, desenhados com os mesmos tokens |

### Fora do design system

- **PDF da proposta** (`components/proposta/Proposta.astro`, `pages/print/*`) e a prévia dele no editor de template:
  fontes, cores e imagens são as do template de cada buffet.
- **E-mails** (`server/emails.ts`, `server/envio.ts`): mesma paleta, mas com cores em hex e fontes de sistema — clientes
  de e-mail não carregam webfont nem variáveis CSS (por isso títulos e botões usam peso 600: Arial não tem 500).
- **Telas de autenticação** (`AuthLayout`): o véu terracota sobre `/bg-login.png` é o único gradiente da interface.
- Cores escolhidas pela empresa (etapas do funil, templates) vêm do banco e são aplicadas por `style`.

---

## Padrões de código

- **Toda consulta de dados de empresa passa por `withTenant(tenantId, db => …)`**; `tenantId` vem de
  `Astro.locals.user.tenantId`. Nunca filtre por `tenant_id` "na mão" como substituto do RLS; em INSERT, grave
  `tenant_id` explicitamente (o `WITH CHECK` confere).
- Regras de negócio em `src/server/<dominio>.ts`, recebendo `db: Db` (e `user`/`tenantId` quando precisa gravar).
  Páginas só orquestram: validam com o schema zod do módulo, chamam o servidor e redirecionam.
- Formulários HTML: POST na própria página → `setFlash` → `Astro.redirect` para a mesma URL (ou `handleFormPost`
  de `lib/actions.ts`). Campo `_action` diferencia ações (ex.: `delete`); `id` vazio = criação.
- Endpoints JSON para ilhas: `jsonEndpoint` (erros viram 400 `{error}`) e `readJson`.
- Erros para o usuário: lance `UserError('mensagem')`; `userMessage()` traduz zod e códigos do Postgres
  (`23505` duplicado, `23503` em uso, `22P02` id inválido) e loga o resto.
- Validação com zod usando os preprocessadores de `lib/forms.ts` (`optionalText`, `optionalMoney`, `checkbox`,
  `stringArray`, `tagList`…). Dinheiro no formato brasileiro via `lib/money.ts`.
- HTML fora de template Astro: use `html``…`` / `escapeHtml` de `lib/html.ts`; textos de blocos via `renderTexto`.
  No frontmatter, não quebre linha dentro de `${ … }` de um `html``…`` com outro `html``…`` aninhado: o compilador do
  Astro perde o fim do frontmatter ("CompilerError: Unexpected token"); extraia para uma função auxiliar.
- Listagens: `pageParams`/`pageInfo`/`searchTerm` (`?q=&page=`, 20 por página).
- Vitrine do Banket Busca (`VitrineLayout`, `styles/busca.css`) é **mobile-first** (desktop por `@media (min-width: 769px)`);
  é a exceção à regra "mobile só em max-width", que vale para o app.
- Interface nova segue o [design system](#design-system-interface): só tokens de `tokens.css` (nada de hex, cinza frio,
  peso 600/700 ou caixa alta fora de eyebrow), componentes de `components/ui` antes de CSS novo e ícones Tabler.
- Funções puras que rodam no navegador (cálculo, modelo de formulário, money) não podem importar `db` nem Node.
- Toda ação relevante sobre um evento registra na timeline (`registrarTimeline`).
- Unitários ficam ao lado do código (`*.test.ts`); fluxos de ponta a ponta em `tests/e2e/*.spec.ts`
  (agenda-dashboard, autoatendimento, cardápio, conta, drawer, estoque, eventos, financeiro, formulários, listas, mobile,
  orçamento, pesquisas, planos, busca-estrutura, busca-vitrine, busca-onboarding, segurança, staff, templates).
  Os e2e usam os seeds, rodam em série (`workers: 1`) e limpam o que criam. Contra a VPS:
  `APP_URL=https://app.banket.com.br E2E_CONTAINER=banket-webapp_$(cat .deploy-ativo)-1 E2E_DB_CONTAINER=banket-postgres-1
  npx playwright test` (e-mails de teste sempre em `@example.com`).

---

## Variáveis de ambiente

| Variável | Uso |
|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | dono das tabelas (`banket_user` / `banket_db`) |
| `APP_DB_USER` / `APP_DB_PASSWORD` | papel da aplicação sujeito ao RLS (`banket_app`) |
| `DATABASE_URL` / `DATABASE_URL_SYSTEM` | montadas pelo compose; defina à mão só fora do Docker |
| `JWT_SECRET` | sessão, onboarding e print token (≥ 32 caracteres, obrigatório) |
| `APP_URL` | URL pública nos links de e-mail |
| `RESEND_API_KEY` / `MAIL_FROM` | e-mail; **obrigatório em produção**. A chave é a da conta Resend da Hwesta, padronizada no Manager (`RESEND_API_KEY` em `/var/www/hwesta/manager/.env.segredos`): ao trocá-la lá, copie para o `.env` e faça `make deploy`. Para o Inbox a chave precisa ser de **acesso completo** (uma chave "sending only" recebe 401 na Receiving API) |
| `STRIPE_AMBIENTE` / `STRIPE_SECRET_KEY_DEV` / `STRIPE_WEBHOOK_SECRET_DEV` / `STRIPE_SECRET_KEY_PROD` / `STRIPE_WEBHOOK_SECRET_PROD` / `STRIPE_API_VERSION` / `STRIPE_PIX_EXPIRES_SECONDS` | cobrança da assinatura. `STRIPE_AMBIENTE=prod` usa o par `_PROD`; vazio ou `dev`, o par `_DEV` (sandbox) — `ambienteStripe` em `lib/stripe.ts`. Chave secreta + segredo `whsec_…` do webhook `/api/webhooks/stripe` de cada conta, versão fixa da API, validade do QR Pix (padrão 24 h). `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` sem sufixo ainda valem e têm prioridade (legado). `stripe-bootstrap.mjs` usa `_PROD` com `--live` e `_DEV` sem. Mudar o `.env` exige `make deploy`. Sem a chave, a contratação pelo app fica oculta |
| `RESEND_INBOUND_DOMAIN` / `RESEND_WEBHOOK_SECRET` | Inbox: domínio que recebe as respostas (`respostas.banket.com.br`, MX → Resend) e segredo `whsec_…` do webhook `/api/webhooks/resend`; sem o domínio, o Reply-To é o e-mail do usuário; sem o segredo, o webhook responde 503 |
| `OPENAI_TOKEN` / `OPENAI_MODEL` / `OPENAI_IMAGE_MODEL` | IA do template: sugestões de fontes/cores (padrão `gpt-4.1-mini`) e imagens de fundo (padrão `gpt-image-2`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | login com o Google e reuniões com Google Meet (cliente OAuth 2.0 "Aplicativo da Web" com a API Google Calendar ativada; URI de redirecionamento padrão `APP_URL/auth/google/callback`). Sem as chaves, botão e agendamento ficam ocultos |
| `UPLOAD_DIR` | uploads e PDFs (`/data/uploads` no contêiner) |
| `APP_PORT_BLUE` / `APP_PORT_GREEN` | portas do host em produção (5168 / 5169) |
| `HWESTA_APP_ID` / `HWESTA_MANAGER_URL` / `HWESTA_APP_KEY` / `HWESTA_MANAGER_KEY` | integração com o Manager Hwesta (só no compose de produção); sem as chaves a integração fica desligada |
| `BUSCA_URL` | endereço público da vitrine (`https://busca.banket.com.br`); sem ela, a vitrine fica em `APP_URL/vitrine` (`lib/busca/url.ts`) |
| `COOKIE_DOMAIN` | domínio dos cookies de sessão e onboarding (`.banket.com.br`): a sessão vale no app e no Busca; vazio = só o host atual |
| `BUSCA_RANKING_PESOS` | JSON parcial com os pesos da relevância (`distancia`, `avaliacao`, `completude`, `resposta`, `atividade`), normalizado para somar 1 |
| `BUSCA_RANKING_REGRAS` | JSON parcial com as regras do ranking: `bonus_pago` (0,15), `vagas_destaque` (3), `relevancia_minima_destaque` (0,40), `max_pagos_seguidos` (3), `empate` (0,03) |
| `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` / `WHATSAPP_WABA_ID` / `WHATSAPP_APP_SECRET` / `WHATSAPP_VERIFY_TOKEN` / `WHATSAPP_API_VERSION` | avisos no WhatsApp (Cloud API da Meta): token permanente de usuário do sistema (`whatsapp_business_messaging` + `whatsapp_business_management`), id do número, id da conta (templates), App Secret (assinatura do webhook `/api/webhooks/whatsapp`), token de verificação do webhook, versão da Graph API (padrão `v23.0`). Sem token/número, os avisos vão para o log |
| `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET` / `INSTAGRAM_VERIFY_TOKEN` / `INSTAGRAM_META_APP_SECRET` | Instagram dos buffets (login do Instagram, sem Página do Facebook): ID e chave secreta da **app de Instagram** (não são os da app da Meta), token de verificação do webhook `/api/webhooks/instagram` e, opcional, a chave da app da Meta (o webhook aceita as duas assinaturas). Sem ID/chave, o botão Conectar não aparece |
| `DB_POOL_VITRINE` | conexões do pool de leitura pública da vitrine (padrão 6) |
| `BANKET_EQUIPE_EMAILS` | e-mails da equipe Banket (vírgula) que acessam `/equipe/reivindicacoes` e recebem os pedidos de reivindicação do Busca |
| `BANKET_SEM_AGENDADOR` | `1` desliga o agendador do processo (rebaixamento e avisos do teste continuam pela próxima página da empresa) |
| `CHROMIUM_PATH`, `PORT`, `HOST` | definidos no Dockerfile |

---

## Infraestrutura e deploy

- **Dev** (`docker-compose.yml` + `docker-compose.dev.yml`): `webapp` no estágio `builder`, bind mount do código,
  `migrate --seed` + `astro dev` com polling; Postgres exposto em `5432`.
- **Produção** (`docker-compose.prod.yml`, projeto `name: banket`): `webapp_blue` (`127.0.0.1:5168`) e `webapp_green`
  (`127.0.0.1:5169`) com a mesma imagem, mesmo Postgres (sem porta publicada) e mesmo volume de uploads
  (`banket_postgres_data`, `banket_uploads_data`). Contêineres: `banket-webapp_blue-1`, `banket-webapp_green-1`,
  `banket-postgres-1`.
- **Nginx no host**: `/etc/nginx/sites-enabled/app.banket.com.br.conf` faz proxy para o upstream `banket_app`, definido em
  `/etc/nginx/conf.d/banket-upstream.conf` (reescrito a cada deploy). HTTPS via Certbot. `client_max_body_size 20m`.
- **Site institucional** (`site/`, <https://banket.com.br>): HTML estático sem build nem contêiner. É **página única**:
  todas as seções (hero, como funciona, recursos, para quem é, planos, dúvidas, contato) ficam no `index.html` e o menu
  usa âncoras; só páginas de fato separadas ganham arquivo `.html` próprio. Documentos legais: `site/termos/`, `site/privacidade/` e `site/cookies/` (`index.html` em cada pasta, URLs `/termos/`, `/privacidade/`, `/cookies/`, caminhos absolutos para `/assets`), com o mesmo cabeçalho e rodapé da home, abas entre eles e `assets/css/legal.css`; a coluna "Legal" do rodapé da home aponta para eles. São as URLs de privacidade e termos cadastradas no app da Meta (WhatsApp). Ao mudar o cabeçalho ou o rodapé da home, replique nas três páginas. Logo depois do topo, antes de "Como funciona", fica **O mercado** (`#mercado`, fundo branco: big numbers com fonte linkada — Abrape, IBGE e Harvard Business Review; ao atualizar um número, troque também a fonte); entre o Banket Busca e "Para quem é", o **Teste grátis** (`#teste-gratis`, faixa terracota: 30 dias sem cartão, 3 passos e CTAs). Os CTAs "Começar Grátis" dos cards de planos levam a `/register`, que o Nginx do site redireciona (302) para `https://app.banket.com.br/auth/cadastro` mantendo a query (`location ~ ^/register/?$` em `banket.com.br.conf`); o Master segue com "Falar com a equipe" (formulário de `#contato`). `assets/css/design-system.css` é cópia
  concatenada de `design-system/tokens` e `components` (recopiar quando o design system mudar); `assets/css/site.css` e
  `assets/js/site.js` são do site (JS puro: passos do "Como funciona", cobrança mensal/anual, comparação, dúvidas,
  staff, formulário, menu do celular). Nginx: `/etc/nginx/sites-enabled/banket.com.br.conf` (root em
  `/var/www/banket/site`, `www` e HTTP redirecionam); certificado `banket.com.br` (Certbot);
  DNS pelo Cloudflare (proxy), que guarda CSS/JS em cache: ao alterá-los, suba o `?v=` dos links no `index.html`.
  Publicar = salvar o arquivo.
- **Agendamento da demonstração** (formulário de `#contato`): acoplado à Agenda do Manager Hwesta
  (`/var/www/hwesta/manager`, calendário público `banket`, 30 min, Google Meet + e-mail pelo Resend). O navegador
  só chama `/api/agenda/slots` (GET), `/api/agenda/bookings` (POST) e `/api/agenda/ics/<token>` (GET) no próprio
  domínio; o Nginx repassa ao contêiner do Manager (`127.0.0.1:4329`, `/api/public/agenda/banket/…`) com
  `snippets/banket-agenda-proxy.conf`, método restrito por rota, `limit_req` por IP real (`conf.d/banket-site.conf`,
  `CF-Connecting-IP`) e sem cookies. Não há chave de API no site: usa-se o modo público do Manager, que aplica limite
  por IP, campo-isca `website` e máximo de 3 chamadas abertas por e-mail. Plano e volume de eventos vão em `notes`.
  Cabeçalhos em `snippets/banket-site-headers.conf`: CSP `script-src 'self'` + Google Tag Manager (`GTM-NCQVSJ2L`: snippet oficial em `assets/js/gtm.js`, carregado no `<head>` das 4 páginas, e `<noscript>` depois do `<body>`; nenhum script em linha; o beacon do Cloudflare Web Analytics fica bloqueado), `connect-src 'self'` + Google Analytics, `frame-ancestors 'self'`, HSTS.
  No JS, tudo que vem da API entra por `textContent`; a tela de confirmação só mostra o convite `.ics` (token
  validado por regex) — o link do Meet e o de cancelar chegam pelo e-mail. Para testar de ponta a ponta sem sujar a agenda, cancele a reserva com
  `POST /api/public/agenda/bookings/<token>/cancel` no Manager.
- **Blue-green** (`scripts/deploy-remoto.sh`): constrói e sobe a cor inativa, espera responder, troca o upstream,
  `nginx -t` + reload, drena 15 s e **para** (não remove) a cor antiga. Se a nova não subir, nada muda. A cor ativa fica em
  `.deploy-ativo` (fora do git). `--rollback` religa a cor anterior.
- **Fluxo**: no Mac, `git push` + `make deploy` (`scripts/deploy.sh`: recusa commits não enviados, valida build e testes
  numa cópia limpa, roda o blue-green na VPS por SSH em `synka-main:/var/www/banket/app` e confere a URL). Na VPS,
  `make deploy` faz `git pull --ff-only` + blue-green; também `make rollback | status | logs | psql`.
- Até setembro/2026 o código de produção ficava em `/opt/banket.application`; foi padronizado para `/var/www/banket`
  (commit `7630ceb`) e, em 08/12/2026, o SaaS passou para `/var/www/banket/app`. Os volumes não mudaram porque o
  compose fixa `name: banket`.
- **Central de Ajuda** (`help/`): contêiner `banket-help` (projeto Compose `banket-help`, porta `127.0.0.1:5175`), fora do
  blue-green; as `location /ajuda/` e `/_ajuda_sessao` ficam no `app.banket.com.br.conf` e o cache da verificação em
  `/etc/nginx/conf.d/banket-ajuda.conf` (cópias em `help/nginx/host-*.conf`). Ver [help/DEPLOY.md](../help/DEPLOY.md).
- `psql` em produção: `docker compose -f docker-compose.prod.yml exec postgres psql -U banket_user banket_db`.

---

## Armadilhas conhecidas

- Desde a migration 037 uma empresa pode ter **vários perfis** no Busca (unidades): nada de `SELECT … FROM busca_perfis
  WHERE tenant_id = … ` esperando uma linha só; laço por perfil. Empresas `origem_cadastro = 'importacao'` não têm usuário.

- Esquecer `withTenant` (ou usar `systemQuery` em fluxo com empresa) quebra o isolamento: o papel de sistema ignora RLS.
- IDs vindos do cliente em FKs precisam ser validados no tenant (FK não respeita RLS).
- `orcamentos.evento_id` não tem `ON DELETE CASCADE`; excluir evento passa por `excluirEvento`.
- Rate limit, cache de membership e cache de empresas são **em memória por instância**: durante a troca blue-green
  e com mais réplicas os contadores não são compartilhados.
- Migrations rodam na subida da cor nova enquanto a antiga ainda atende: mantenha compatibilidade retroativa.
- O servidor sempre recalcula o orçamento; não confie em totais enviados pelo navegador.
- Versão congelada não aceita edição (`salvarVersao` recusa); só uma versão aberta por orçamento (índice parcial).
- O Chromium do PDF acessa o próprio app em `127.0.0.1:$PORT`; a página `/print/*` precisa funcionar sem sessão.
- `conteudoSchema` descarta chaves desconhecidas: todo campo gravado numa versão congelada que precise sobreviver (ex.:
  `locacao.valor_calc`) tem de estar no schema; versões congeladas são recalculadas sem referências de locação.
- O webhook do Resend usa a conexão de sistema só para achar a empresa (token → conversa; `resend_id` → mensagem);
  o resto roda em `withTenant`. Anexos recebidos nunca são servidos inline. Reenvios do Resend são normais: idempotência
  por svix-id em `resend_events`.
- Faixas de locação gravadas pela versão anterior do código (sem `espaco_id`) pertencem ao espaço padrão; `local_padrao`
  e `email_assunto`/`email_corpo` ficaram sem uso até o próximo deploy.
- Tokens do Google são cifrados com chave derivada do `JWT_SECRET`: trocar o segredo invalida os vínculos (cada usuário
  precisa vincular de novo). `usuario_google` só é lida pela conexão de sistema (`server/googleConta.ts`); o resto das
  reuniões roda em `withTenant`. O Google só manda `refresh_token` no primeiro consentimento (ou com `prompt=consent`):
  por isso "Ativar agenda" usa `?agenda=1`.
- Contas do financeiro sobrevivem à exclusão do evento (`evento_id` SET NULL); os e2e as apagam explicitamente
  (`removerEventoBanco` em `tests/e2e/helpers.ts`).
- O plano fica 15 s em cache por processo: uma troca feita pelo Manager ou direto no banco demora até 15 s para valer na
  outra cor do blue-green (e nos e2e). Toda troca passa por `trocarPlano`, que invalida o cache do próprio processo.
- Num mesmo client do `pg` as consultas são em sequência: `Promise.all` de várias `db.query` no mesmo `db` gera aviso e
  será erro no pg 9. Paralelismo só entre transações diferentes.
- `:global()` só existe dentro de `<style>` de componente Astro; num `.css` comum o seletor é inválido e a regra inteira
  some (aconteceu em `busca.css`).
- Telas com barra de ações fixa no rodapé (onboarding) precisam subir o `.toast-root`, senão um erro cobre o botão.
- Cobrança: chamadas ao Stripe ficam **fora** das transações; o webhook busca sempre o objeto atual (eventos chegam
  duplicados e fora de ordem) e nunca grava `tenants.plano_id` direto — só `promoverPlano`/`avaliarEmpresa` (via
  `trocarPlano`/`rebaixarParaBusca`). Rebaixar solta a assinatura (`stripe_assinatura_id = NULL`): senão um plano dado
  depois pelo Manager seria rebaixado de novo pela assinatura encerrada.
- `registrarUpsell` usa SAVEPOINT: evento de funil nunca aborta a transação de quem chama.
- O link da pesquisa (`/p/<token>`) é a credencial do cliente: não exponha o token fora das telas da empresa.
- A lista de compras usa **todos** os convidados (crianças comem), não os pagantes equivalentes do cálculo de preço.
