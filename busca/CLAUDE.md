# Banket Busca (vitrine pública)

App Astro SSR à parte do SaaS, em produção em `busca.banket.com.br` (contêiner `banket-busca`). Operação, deploy e
variáveis: [README.md](README.md). O SaaS e as convenções gerais do projeto (idioma, design system, migrations,
commits) estão em [../app/CLAUDE.md](../app/CLAUDE.md) e valem aqui.

## Regras deste app

- **Só a vitrine pública mora aqui**: páginas, componentes e consultas exclusivos dela (`src/`). A área do buffet
  (cadastro do perfil, desempenho, planos) é do SaaS.
- **Código comum não se copia**: `lib/busca/*`, `BuffetCard`, `CampoCidade`, `Icon`, CSS e ícones ficam em
  `../app/src` e entram pelo alias `@app/…` (`@/…` é `busca/src`). Por `@app` só entra módulo puro ou componente de
  tela: nada que importe `lib/db` do SaaS, sessão, ou pacote fora de `astro`, `@astrojs/node` e `pg`.
- **Banco**: papel `banket_busca` (migration 064 do SaaS), em transação somente leitura (`withLeituraPublica`). Toda
  consulta filtra `p.publicado AND t.status = 'active'` (`PERFIL_VISIVEL`): o papel cruza empresas, quem protege é o
  SQL. Tabela ou coluna nova pede `GRANT` em migration do SaaS, publicada antes. A única escrita é
  `registrarMetrica` (`busca_metricas_dia`).
- **Sem sessão e sem segredos de terceiros**: o pedido de reivindicação vai ao SaaS por `lib/saas.ts`; a prévia do
  perfil não publicado chega por link assinado (`?previa=<token>`, `@app/lib/busca/previa`).
- **URLs públicas não mudam**: estão indexadas. Slug antigo redireciona por 301; página nova entra no sitemap.
- **Estáticos**: `public/busca/` (imagens da home e og:image) é daqui e versionado; fontes, logos, favicon,
  `thumb-buffet.webp` e `busca-demo/` são copiados de `../app/public` por `scripts/sync-comum.mjs` (fora do git).
- **Dados de coleta** (`dados/`: scrapping, imagens, `sites.csv`) ficam só na VPS, fora do git e da imagem.
- Testes: `npm test` (vitest) e `npm run check`. Os e2e que exercitam vitrine e cadastro juntos ficam em
  `../app/tests/e2e` (variável `VITRINE`, padrão `http://localhost:4322`).
- **Content-Security-Policy**: lista em `../app/src/lib/csp-politica.mjs` (`cspBusca`), aplicada por `@app/lib/csp`
  no middleware; em modo relato até `BUSCA_CSP_MODO=bloqueio`. Sem `is:inline` nem `onclick=`; domínio externo novo
  no navegador entra na lista antes do deploy.
- Deploy: `make busca-deploy` em `../app` (sem blue-green: poucos segundos de troca). Mudança em código comum pede
  também `make deploy`.

## Vitrine: rotas e regras de negócio

Os caminhos abaixo são relativos a `busca/` quando começam por `src/`; `lib/busca/*` e `components/busca/*` estão em
`../app/src`.

- **Rotas**: `/` (buscador, tipos com contagem, serviços, "Cidades mais buscadas", como funciona, destaques, depoimentos,
  chamada para buffets), `/buscar` (filtros na URL, `noindex` com canonical para a página-base; sem filtro nem ordenação
  por preço), `/buffet/[slug]` (perfil), as **páginas de categoria e local** (abaixo), `/sitemap.xml` (índice de páginas gerais, categorias, locais e perfis),
  `/sitemap-categorias.xml`, `/sitemap-cidades.xml`, `/sitemap-perfis.xml`, `/sitemap-paginas.xml` (home), `/orcamento` (provisória até a fase 6), `/api/vitrine/cidades`.
  A landing antiga `/buffet/[tipo]/[cidade]` só redireciona (301) para a página nova.
- **Páginas de categoria e local** (10/11/2026; `lib/busca/categorias.ts`, `src/server/locais.ts`,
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
  satisfação respondidas (`SQL_AVALIACOES` em `src/server/publico.ts`; pesquisa de evento no espaço de outra unidade
  não entra); `busca_perfis.nota_media/total_avaliacoes` por `busca_recalcular_avaliacoes`.
- **Host**: este app responde na raiz de `busca.banket.com.br` (sem o prefixo `/vitrine` de quando morava no SaaS).
  `src/middleware.ts` aplica os cabeçalhos de segurança, manda `/vitrine/*` para a forma limpa (301) e as rotas do
  sistema (`/busca`, `/auth`, `/termos`…) para `APP_URL` (302); o resto que não existe responde o 404 da vitrine
  (`src/pages/404.astro`). No SaaS, `app…/vitrine/*` redireciona (301) para cá. As páginas não usam cookie
  e saem com `Cache-Control: public, s-maxage=300` (a prévia e a reivindicação, `private, no-store`).
