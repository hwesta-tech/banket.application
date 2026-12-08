// Leituras públicas do Banket Busca (vitrine): cruzam empresas, então rodam na conexão de sistema, sempre numa
// transação READ ONLY e sempre filtrando perfis publicados de empresas ativas. É o ÚNICO módulo do Busca que lê
// sem RLS; só colunas públicas saem daqui. Escritas da vitrine (pedido, avaliação, métricas) entram por withTenant.
import { gravarMetrica, withLeituraPublica, type Db } from '@/lib/db';
import { slugTexto } from '@app/lib/busca/geo';
import { urlMidia } from '@app/lib/busca/url';
import { POR_PAGINA, semFiltrosSecundarios, type Criterios } from '@app/lib/busca/filtros';
import { compativel, disponibilidade, passaFiltros, type CandidatoBusca } from '@app/lib/busca/matching';
import { lerPesos, lerRegras, ordenar, sementeDoDia, type OpcoesRanking, type Rankeavel } from '@app/lib/busca/ranking';
import { RESTRICOES, TIPOS_SERVICO } from '@app/lib/busca/catalogos';

export interface Cidade {
  id: number;
  nome: string;
  uf: string;
  slug: string;
  lat: number;
  lng: number;
}

/** Transação somente leitura no pool da vitrine (lib/db: withLeituraPublica). */
export const leituraPublica = withLeituraPublica;

/** Condição dos perfis visíveis na vitrine (alias p = busca_perfis, t = tenants). */
export const PERFIL_VISIVEL = `p.publicado AND t.status = 'active'`;

/** UF de foco da vitrine no lançamento: desempata cidades homônimas (Santo André SP × PB). */
const UF_FOCO = 'SP';

/** Autocomplete de cidade: prefixo e semelhança sem acento; cidades com buffets publicados, a UF de foco e capitais primeiro. */
export async function buscarCidades(termo: string, limite = 8): Promise<Cidade[]> {
  const q = slugTexto(termo, 60).replace(/-/g, ' ').trim();
  if (q.length < 2) return [];
  return leituraPublica(async (db) => {
    const { rows } = await db.query<Cidade>(
      `SELECT c.id, c.nome, c.uf, c.slug, c.lat, c.lng FROM busca_cidades c
        WHERE busca_sem_acento(c.nome) LIKE $1 || '%' OR busca_sem_acento(c.nome) % $1
        ORDER BY (busca_sem_acento(c.nome) LIKE $1 || '%') DESC,
                 (SELECT count(*) FROM busca_perfis p WHERE p.cidade_id = c.id AND p.publicado) DESC,
                 (c.uf = $3) DESC, c.capital DESC, similarity(busca_sem_acento(c.nome), $1) DESC, c.nome
        LIMIT $2`,
      [q, Math.min(Math.max(limite, 1), 20), UF_FOCO]
    );
    return rows;
  });
}

export async function cidadePorSlug(slug: string): Promise<Cidade | null> {
  if (!/^[a-z0-9-]{3,140}$/.test(slug)) return null;
  return leituraPublica(async (db) => {
    const { rows } = await db.query<Cidade>('SELECT id, nome, uf, slug, lat, lng FROM busca_cidades WHERE slug = $1', [slug]);
    return rows[0] ?? null;
  });
}

export interface PerfilPublico {
  tenantId: string;
  slug: string;
  nome: string;
  descricao: string | null;
  logo: string | null;
  cidade: string | null;
  /** busca_cidades.slug ("sao-paulo-sp"): links para as páginas de categoria e local */
  cidade_slug: string | null;
  uf: string | null;
  bairro: string | null;
  tipos_evento: string[];
  tipos_servico: string[];
  restricoes: string[];
  atende_domicilio: boolean;
  raio_km: number | null;
  espaco_proprio: boolean;
  capacidade_min: number | null;
  capacidade_max: number | null;
  nivel: 'gratuito' | 'cliente';
  nota_media: number | null;
  total_avaliacoes: number;
  tempo_resposta_texto: string | null;
  instagram: string | null;
  site: string | null;
  fotos: { url: string; legenda: string | null; tags: string[] }[];
  atualizado_em: Date;
  publicado: boolean;
  /** Perfil importado ainda sem dono: mostra o convite para reivindicar */
  reivindicavel: boolean;
}

/**
 * Perfil publicado pelo endereço (null se não existe, não publicado ou empresa suspensa). Aceita o endereço atual, o id
 * do perfil e endereços antigos (slugs_antigos); quem chama redireciona quando `slug` ≠ o pedido. `previaDoTenant`: o dono logado vê
 * o próprio perfil ainda não publicado (prévia); nunca o de outra empresa.
 */
export async function perfilPublico(slug: string, previaDoTenant: string | null = null): Promise<PerfilPublico | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return null;
  return leituraPublica(async (db) => {
    const { rows } = await db.query(
      `SELECT p.id, p.tenant_id, p.slug, p.nome, p.descricao, p.logo_path, c.nome AS cidade, c.slug AS cidade_slug, c.uf, p.bairro,
              p.tipos_evento, p.tipos_servico, p.restricoes, p.atende_domicilio, p.raio_km, p.espaco_proprio,
              p.capacidade_min, p.capacidade_max, p.nivel, p.nota_media, p.total_avaliacoes, p.tempo_resposta_texto,
              p.instagram, p.site, p.updated_at, p.publicado,
              fn_tenant_pode(p.tenant_id, 'busca_fotos_tags') AS grupos_fotos,
              (t.origem_cadastro = 'importacao' AND NOT EXISTS (SELECT 1 FROM tenant_usuarios tu WHERE tu.tenant_id = t.id)) AS reivindicavel
         FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN busca_cidades c ON c.id = p.cidade_id
        WHERE (p.slug = $1 OR p.id::text = $1 OR $1 = ANY(p.slugs_antigos))
          AND (${PERFIL_VISIVEL} OR (p.tenant_id = $2::uuid AND t.status = 'active'))
        ORDER BY (p.slug = $1) DESC, (p.id::text = $1) DESC
        LIMIT 1`,
      [slug, previaDoTenant]
    );
    const p = rows[0];
    if (!p) return null;
    // Um client só faz uma consulta por vez (pg): em sequência
    const fotos = await db.query(`SELECT path, legenda, tags FROM busca_fotos WHERE perfil_id = $1 AND bloqueado_plano_em IS NULL ORDER BY capa DESC, ordem, created_at`, [p.id]);
    return {
      tenantId: p.tenant_id, slug: p.slug, nome: p.nome, descricao: p.descricao, logo: urlMidia(p.tenant_id, p.logo_path),
      cidade: p.cidade, cidade_slug: p.cidade_slug, uf: p.uf, bairro: p.bairro, tipos_evento: p.tipos_evento, tipos_servico: p.tipos_servico,
      restricoes: p.restricoes, atende_domicilio: p.atende_domicilio, raio_km: p.raio_km, espaco_proprio: p.espaco_proprio,
      capacidade_min: p.capacidade_min, capacidade_max: p.capacidade_max, nivel: p.nivel, nota_media: p.nota_media,
      total_avaliacoes: p.total_avaliacoes, tempo_resposta_texto: p.tempo_resposta_texto, instagram: p.instagram, site: p.site,
      // Grupos de fotos são recurso pago: sem ele (rebaixado ao Perfil Simples), a galeria sai sem grupos
      fotos: fotos.rows.map((f) => ({ url: urlMidia(p.tenant_id, f.path)!, legenda: f.legenda, tags: p.grupos_fotos ? f.tags : [] })),
      atualizado_em: p.updated_at,
      publicado: p.publicado,
      reivindicavel: p.reivindicavel,
    };
  });
}

// ---------------------------------------------------------------------------
// Busca, destaques e perfil completo (fase 3)
// ---------------------------------------------------------------------------

/** Até onde o pré-filtro SQL olha em volta da cidade (a decisão fina é de lib/busca/matching). */
const RAIO_PREFILTRO_M = 200_000;
/** Teto de candidatos antes do ranking: acima da base importada de São Paulo (~1.500 perfis) com folga. */
const MAX_CANDIDATOS = 5000;

export interface ItemResultado extends CandidatoBusca, Rankeavel {
  raioKm: number | null;
  tenantId: string;
  slug: string;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  foto: string | null;
  selo: boolean;
  disponibilidade: 'disponivel' | 'indisponivel' | 'consultar' | null;
  /** Vaga de destaque no topo da primeira página (pagante relevante) */
  destaque: boolean;
}

function env(name: string): string | undefined {
  return process.env[name] ?? (import.meta.env as Record<string, string | undefined>)[name];
}

/**
 * Cidade pelo slug completo ("campinas-sp") ou curto ("campinas"): o curto escolhe a cidade com buffets publicados
 * e, no empate, a UF de foco.
 */
export async function resolverCidade(slug: string | null): Promise<Cidade | null> {
  if (!slug || !/^[a-z0-9-]{2,140}$/.test(slug)) return null;
  return leituraPublica(async (db) => {
    const { rows } = await db.query<Cidade>(
      `SELECT c.id, c.nome, c.uf, c.slug, c.lat, c.lng FROM busca_cidades c
        WHERE c.slug = $1 OR c.slug ~ ('^' || $1 || '-[a-z]{2}$')
        ORDER BY (c.slug = $1) DESC, (SELECT count(*) FROM busca_perfis p WHERE p.cidade_id = c.id AND p.publicado) DESC,
                 (c.uf = $2) DESC, c.capital DESC
        LIMIT 1`,
      [slug, UF_FOCO]
    );
    return rows[0] ?? null;
  });
}

// Recursos do plano só para clientes: no plano gratuito (nivel = 'gratuito', sincronizado pelo trocarPlano) os três são
// falsos, e fn_tenant_pode por linha custava ~0,4 ms × milhares de perfis importados em cada busca.
// Evento que ocupa a data de um perfil: o do espaço da própria unidade ou de nenhum espaço de outra unidade da empresa
// (redes têm um perfil por unidade; o evento numa unidade não tira as outras da busca). `e` = eventos, `p` = perfil.
const EVENTO_DA_UNIDADE = `(e.espaco_id IS NOT DISTINCT FROM p.espaco_id OR NOT EXISTS (
    SELECT 1 FROM busca_perfis o WHERE o.tenant_id = p.tenant_id AND o.id <> p.id AND o.espaco_id IS NOT NULL AND o.espaco_id = e.espaco_id))`;

const SQL_CANDIDATOS = `
  SELECT p.id, p.tenant_id, p.slug, p.nome, p.bairro, c.nome AS cidade, c.uf, p.cidade_id, p.tipos_evento, p.tipos_servico,
         p.restricoes, p.atende_domicilio, p.raio_km, p.espaco_proprio, p.capacidade_min, p.capacidade_max, p.aceita_menor,
         p.completude, p.nota_media, p.total_avaliacoes, p.taxa_resposta, p.sincronizar_agenda,
         GREATEST(p.updated_at, p.ultima_resposta_em) AS atividade_em,
         CASE WHEN $1::float8 IS NULL OR p.lat IS NULL THEN NULL
              ELSE earth_distance(ll_to_earth(p.lat, p.lng), ll_to_earth($1, $2)) / 1000 END AS distancia_km,
         ARRAY(SELECT pc.cidade_id FROM busca_perfil_cidades pc WHERE pc.perfil_id = p.id) AS cidades,
         (SELECT f.path FROM busca_fotos f WHERE f.perfil_id = p.id AND f.bloqueado_plano_em IS NULL ORDER BY f.capa DESC, f.ordem LIMIT 1) AS foto,
         p.nivel = 'cliente' AND fn_tenant_pode(p.tenant_id, 'busca_prioridade') AS prioridade,
         p.nivel = 'cliente' AND fn_tenant_pode(p.tenant_id, 'busca_selo') AS selo,
         p.nivel = 'cliente' AND fn_tenant_pode(p.tenant_id, 'busca_disponibilidade') AS agenda,
         CASE WHEN $5::date IS NULL THEN false ELSE (
           EXISTS (SELECT 1 FROM eventos e JOIN status_orcamento s ON s.id = e.status_id
                    WHERE e.tenant_id = p.tenant_id AND e.data_evento = $5::date AND s.variante = 'aprovado' AND ${EVENTO_DA_UNIDADE})
           OR EXISTS (SELECT 1 FROM busca_bloqueios b WHERE b.perfil_id = p.id AND $5::date BETWEEN b.data_inicio AND b.data_fim)
         ) END AS ocupado
    FROM busca_perfis p
    JOIN tenants t ON t.id = p.tenant_id
    LEFT JOIN busca_cidades c ON c.id = p.cidade_id
   WHERE ${PERFIL_VISIVEL}
     AND ($4::text IS NULL OR $4 = ANY(p.tipos_evento))
     AND ($6::text IS NULL OR strpos(busca_sem_acento(p.nome), busca_sem_acento($6)) > 0)
     AND ($7::uuid[] IS NULL OR p.id = ANY($7::uuid[]))
     AND ($1::float8 IS NULL OR p.cidade_id = $3
          OR EXISTS (SELECT 1 FROM busca_perfil_cidades pc WHERE pc.perfil_id = p.id AND pc.cidade_id = $3)
          OR (p.lat IS NOT NULL AND earth_box(ll_to_earth($1, $2), ${RAIO_PREFILTRO_M}) @> ll_to_earth(p.lat, p.lng)))
   LIMIT $8`;

function paraItem(r: any, data: string | null): ItemResultado {
  const item: ItemResultado = {
    id: r.id, tenantId: r.tenant_id, slug: r.slug, nome: r.nome, bairro: r.bairro, cidade: r.cidade, uf: r.uf,
    cidadeId: r.cidade_id, cidadesAtendidas: r.cidades ?? [], tiposEvento: r.tipos_evento, tiposServico: r.tipos_servico,
    restricoes: r.restricoes, atendeDomicilio: r.atende_domicilio, raioKm: r.raio_km, espacoProprio: r.espaco_proprio,
    capacidadeMin: r.capacidade_min, capacidadeMax: r.capacidade_max, aceitaMenor: r.aceita_menor,
    distanciaKm: r.distancia_km == null ? null : Number(r.distancia_km),
    notaMedia: r.nota_media == null ? null : Number(r.nota_media), totalAvaliacoes: r.total_avaliacoes,
    taxaResposta: r.taxa_resposta == null ? null : Number(r.taxa_resposta), completude: r.completude,
    prioridade: r.prioridade === true, selo: r.selo === true, usaAgenda: r.agenda === true && r.sincronizar_agenda,
    ocupado: r.ocupado === true, foto: urlMidia(r.tenant_id, r.foto), disponibilidade: null,
    atividadeEm: r.atividade_em, destaque: false,
  };
  item.disponibilidade = disponibilidade(item, data);
  return item;
}

async function candidatos(db: Db, crit: Pick<Criterios, 'tipo' | 'data' | 'nome'>, cidade: Cidade | null, ids: string[] | null = null): Promise<ItemResultado[]> {
  const { rows } = await db.query(SQL_CANDIDATOS, [cidade?.lat ?? null, cidade?.lng ?? null, cidade?.id ?? null, crit.tipo, crit.data, crit.nome, ids, ids ? null : MAX_CANDIDATOS]);
  return rows.map((r) => paraItem(r, crit.data));
}

export interface Faceta {
  valor: string;
  rotulo: string;
  total: number;
}

export interface ResultadoBusca {
  cidade: Cidade | null;
  total: number;
  itens: ItemResultado[];
  /** Há mais itens além da página atual ("Mostrar mais") */
  temMais: boolean;
  facetas: { servicos: Faceta[]; restricoes: Faceta[]; local: Faceta[] };
  /** Estado vazio: quantos apareceriam afrouxando a busca */
  sugestoes: { chave: 'filtros' | 'data' | 'convidados' | 'raio'; total: number }[];
}

/** Busca da vitrine: compatibilidade → filtros → ranking → "Mostrar mais" (páginas acumuladas). */
export async function buscarBuffets(crit: Criterios): Promise<ResultadoBusca> {
  const cidade = await resolverCidade(crit.cidade);
  return leituraPublica(async (db) => {
    const todos = await candidatos(db, crit, cidade);
    const base = todos.filter((c) => compativel(c, crit, cidade));
    const filtrados = base.filter((c) => passaFiltros(c, crit, cidade));
    const ordenados = ordenar(filtrados, crit.ordem, {
      ...opcoesRanking(), raioRef: crit.raio ?? 30, semente: sementeDoDia(cidade?.slug ?? null, crit.tipo), porPagina: POR_PAGINA,
    });
    const facetas = facetasDe(base, crit, cidade);
    const sugestoes: ResultadoBusca['sugestoes'] = [];
    if (!filtrados.length) {
      const semSec = semFiltrosSecundarios(crit);
      const total = (c: Criterios) => todos.filter((x) => compativel(x, c, cidade) && passaFiltros(x, c, cidade)).length;
      if (base.length) sugestoes.push({ chave: 'filtros', total: base.length });
      if (crit.data) sugestoes.push({ chave: 'data', total: total({ ...semSec, data: null }) });
      if (cidade) sugestoes.push({ chave: 'raio', total: total({ ...semSec, raio: 50 }) });
    }
    const limite = crit.pagina * POR_PAGINA;
    return {
      cidade, total: ordenados.length, itens: ordenados.slice(0, limite), temMais: ordenados.length > limite, facetas,
      sugestoes: sugestoes.filter((s) => s.total > 0),
    };
  });
}

/** Contagens do painel de filtros sobre a lista compatível (busca e páginas de categoria/local). */
export function facetasDe(base: ItemResultado[], crit: Criterios, cidade: Cidade | null): ResultadoBusca['facetas'] {
  const conta = (f: (c: ItemResultado) => boolean) => base.filter(f).length;
  return {
    servicos: TIPOS_SERVICO.map((s) => ({ valor: s.slug, rotulo: s.rotulo, total: conta((c) => c.tiposServico.includes(s.slug)) })).filter((f) => f.total > 0 || crit.servicos.includes(f.valor)),
    restricoes: RESTRICOES.map((r) => ({ valor: r.slug, rotulo: r.rotulo, total: conta((c) => c.restricoes.includes(r.slug)) })).filter((f) => f.total > 0 || crit.restricoes.includes(f.valor)),
    local: [
      { valor: 'espaco', rotulo: 'Espaço próprio do buffet', total: conta((c) => passaFiltros(c, { ...semFiltrosSecundarios(crit), local: 'espaco' }, cidade)) },
      { valor: 'domicilio', rotulo: 'Em domicílio', total: conta((c) => passaFiltros(c, { ...semFiltrosSecundarios(crit), local: 'domicilio' }, cidade)) },
    ],
  };
}

/**
 * Buffets de uma página de categoria/local (ids já escolhidos pelo inventário), na ordem do ranking da busca
 * (sem destaque fora da cidade: `cidade` só dá a distância). Sem filtros: a página é a lista inteira do local.
 */
export async function buffetsPorIds(ids: string[], cidade: Cidade | null, semente: { cidade: string | null; tipo: string | null }, porPagina: number): Promise<ItemResultado[]> {
  if (!ids.length) return [];
  return leituraPublica(async (db) => {
    const lista = await candidatos(db, { tipo: null, data: null, nome: null }, cidade, ids);
    return ordenar(lista, 'relevancia', { ...opcoesRanking(), raioRef: 30, semente: sementeDoDia(semente.cidade, semente.tipo), porPagina });
  });
}

/** Pesos e regras do ranking (BUSCA_RANKING_PESOS e BUSCA_RANKING_REGRAS). */
function opcoesRanking(): OpcoesRanking {
  return { pesos: lerPesos(env('BUSCA_RANKING_PESOS')), regras: lerRegras(env('BUSCA_RANKING_REGRAS')) };
}

/**
 * "Buffets em destaque" da home escolhidos pela equipe (ids de busca_perfis), na ordem exibida. Perfis que saírem do ar
 * (despublicados ou suspensos) somem sozinhos; sem nenhum visível, a home volta ao ranking automático.
 */
export const DESTAQUES_FIXOS: readonly string[] = [
  '9edbeba4-5f7d-4c4a-9b27-abc691a2cfc6', // ESPAÇO MELVALEN · São Paulo
  'c95667e3-987c-4971-925d-0b85fc5bbb81', // Buffet Dois Amores Angela · Curitiba
  'd3b688c8-06de-4e3d-94cb-2754305bf1ce', // Casa de festas Maison garden · Rio de Janeiro
];

/** Destaques da home: a lista fixa (DESTAQUES_FIXOS) ou, sem ela, os mais bem colocados no ranking geral (rodízio do dia). */
export async function destaques(limite = 6): Promise<ItemResultado[]> {
  return leituraPublica(async (db) => {
    if (DESTAQUES_FIXOS.length) {
      const fixos = new Map((await candidatos(db, { tipo: null, data: null, nome: null }, null, [...DESTAQUES_FIXOS])).map((c) => [c.id, c]));
      const lista = DESTAQUES_FIXOS.flatMap((id) => fixos.get(id) ?? []).slice(0, limite);
      if (lista.length) return lista.map((c) => ({ ...c, destaque: false }));
    }
    const lista = await candidatos(db, { tipo: null, data: null, nome: null }, null);
    return ordenar(lista.filter((c) => c.foto), 'relevancia', { ...opcoesRanking(), semente: sementeDoDia(null, null) })
      .slice(0, limite).map((c) => ({ ...c, destaque: false }));
  });
}

export interface SugestaoBuffet {
  slug: string;
  nome: string;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
}

/**
 * Instant search da barra de busca: buffets publicados cujo nome contém o texto (sem acento), os que começam com ele
 * primeiro; sem nenhum, os de nome parecido (trigrama, tolera erro de digitação).
 */
export async function buffetsPorNome(termo: string, limite = 6): Promise<SugestaoBuffet[]> {
  const q = termo.replace(/\s+/g, ' ').trim().slice(0, 80);
  if (q.length < 2) return [];
  return leituraPublica(async (db) => {
    const { rows } = await db.query<SugestaoBuffet>(
      `WITH termo AS (SELECT busca_sem_acento($1) AS q)
       SELECT p.slug, p.nome, p.bairro, c.nome AS cidade, c.uf
         FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN busca_cidades c ON c.id = p.cidade_id, termo
        WHERE ${PERFIL_VISIVEL}
          AND (strpos(busca_sem_acento(p.nome), termo.q) > 0 OR word_similarity(termo.q, busca_sem_acento(p.nome)) >= 0.5)
        ORDER BY (strpos(busca_sem_acento(p.nome), termo.q) = 1) DESC, (strpos(busca_sem_acento(p.nome), termo.q) > 0) DESC,
                 word_similarity(termo.q, busca_sem_acento(p.nome)) DESC, p.completude DESC, p.nome
        LIMIT $2`,
      [q, Math.min(Math.max(limite, 1), 10)]
    );
    return rows;
  });
}

/** Quantos buffets publicados atendem cada tipo de evento (home e categorias). */
export async function totaisPorTipo(): Promise<Record<string, number>> {
  return leituraPublica(async (db) => {
    const { rows } = await db.query<{ tipo: string; n: number }>(
      `SELECT unnest(p.tipos_evento) AS tipo, count(*) AS n FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id
        WHERE ${PERFIL_VISIVEL} GROUP BY 1`
    );
    return Object.fromEntries(rows.map((r) => [r.tipo, Number(r.n)]));
  });
}

export interface Depoimento {
  nome: string;
  texto: string;
  nota: number;
  buffet: string;
  slug: string;
  tipoEvento: string;
  data: Date;
}

// Avaliações de um perfil: as do Busca (publicadas) e as pesquisas de satisfação respondidas (nota = média CSAT). Pesquisa
// de evento no espaço de outra unidade da empresa não entra; depoimento só com autorização e sem ocultar.
const SQL_AVALIACOES = `
  SELECT a.perfil_id, a.nome_exibicao AS nome, a.nota::numeric AS nota, a.texto, a.tipo_evento AS "tipoEvento",
         a.respondida_em AS data, a.resposta
    FROM (SELECT a.perfil_id, a.nome_exibicao, a.nota, a.texto, d.tipo_evento, a.respondida_em, a.resposta_buffet AS resposta
            FROM busca_avaliacoes a JOIN busca_pedidos d ON d.id = a.pedido_id WHERE a.publicada AND a.nota IS NOT NULL) a
  UNION ALL
  SELECT bp.id, coalesce(pe.depoimento_nome, 'Cliente'), pe.nota_busca,
         CASE WHEN pe.busca_oculta THEN NULL ELSE pe.depoimento END,
         coalesce(ce.nome, te.nome, 'Evento'), pe.respondida_em,
         CASE WHEN pe.busca_oculta THEN NULL ELSE pe.busca_resposta END
    FROM pesquisa_envios pe
    JOIN eventos e ON e.id = pe.evento_id
    LEFT JOIN categorias_evento ce ON ce.id = e.categoria_evento_id
    LEFT JOIN tipos_evento te ON te.id = e.tipo_evento_id
    JOIN busca_perfis bp ON bp.tenant_id = pe.tenant_id
   WHERE pe.nota_busca IS NOT NULL
     AND (e.espaco_id = bp.espaco_id OR NOT EXISTS (
           SELECT 1 FROM busca_perfis o WHERE o.tenant_id = bp.tenant_id AND o.espaco_id IS NOT NULL AND o.espaco_id = e.espaco_id))`;

/** Avaliações reais, publicadas e bem dadas (nota ≥ 4), mais recentes primeiro. */
export async function depoimentos(limite = 3, perfilSlug?: string): Promise<Depoimento[]> {
  return leituraPublica(async (db) => {
    const { rows } = await db.query<Depoimento>(
      `SELECT a.nome, a.texto, round(a.nota)::int AS nota, p.nome AS buffet, p.slug, a."tipoEvento", a.data
         FROM (${SQL_AVALIACOES}) a JOIN busca_perfis p ON p.id = a.perfil_id JOIN tenants t ON t.id = p.tenant_id
        WHERE a.nota >= 4 AND length(coalesce(a.texto, '')) >= 20 AND ${PERFIL_VISIVEL}
          AND ($2::text IS NULL OR p.slug = $2)
        ORDER BY a.nota DESC, a.data DESC LIMIT $1`,
      [limite, perfilSlug ?? null]
    );
    return rows;
  });
}

export interface AvaliacaoPublica {
  nome: string;
  nota: number;
  texto: string | null;
  tipoEvento: string;
  data: Date;
  resposta: string | null;
}

/** Opção de cardápio do cliente Banket no perfil público: seções e itens, sem preço (o Busca não divulga preço). */
export interface CardapioPublico {
  id: string;
  nome: string;
  descricao: string | null;
  secoes: { titulo: string; escolha: number | null; itens: { nome: string; restricoes: string[] }[] }[];
}

export interface PerfilCompleto extends PerfilPublico {
  id: string;
  selo: boolean;
  usaAgenda: boolean;
  mostraCardapio: boolean;
  logradouro: string | null;
  numero: string | null;
  aceita_menor: boolean;
  cidadesAtendidas: string[];
  avaliacoes: AvaliacaoPublica[];
  distribuicao: Record<1 | 2 | 3 | 4 | 5, number>;
  /** Opções de cardápio ativas da empresa (só com o recurso busca_cardapios) */
  cardapios: CardapioPublico[];
  disponibilidade: 'disponivel' | 'indisponivel' | 'consultar' | null;
  /** Datas ocupadas nos próximos 90 dias (só cliente com agenda) */
  datasOcupadas: string[];
  /**
   * Pedido de orçamento: buffet em plano pago ou em teste (nível 'cliente') com formulário ativo recebe pelo formulário
   * (o marcado para o Busca ou o ativo mais antigo), e o pedido cai no kanban dele; os demais mostram os contatos.
   */
  formularioSlug: string | null;
  /** Canais do perfil para "Ver contatos" / "Falar no WhatsApp" (todos os perfis) */
  contatos: { whatsapp: string | null; telefone: string | null; email: string | null; instagram: string | null; site: string | null } | null;
}

/** Perfil completo para a página pública: avaliações, cardápios (cliente Banket) e disponibilidade na data pedida. */
export async function perfilCompleto(slug: string, data: string | null, previaDoTenant: string | null = null): Promise<PerfilCompleto | null> {
  const base = await perfilPublico(slug, previaDoTenant);
  if (!base) return null;
  return leituraPublica(async (db) => {
    const { rows: [p] } = await db.query(
      `SELECT p.id, p.logradouro, p.numero, p.aceita_menor, p.sincronizar_agenda, p.whatsapp, p.telefone, p.email_contato,
              CASE WHEN p.nivel = 'cliente' THEN (
                SELECT f.slug FROM formularios f WHERE f.tenant_id = p.tenant_id AND f.ativo
                 ORDER BY f.usar_no_busca DESC, f.created_at, f.id LIMIT 1) END AS formulario,
              fn_tenant_pode(p.tenant_id, 'busca_selo') AS selo,
              fn_tenant_pode(p.tenant_id, 'busca_disponibilidade') AS agenda,
              fn_tenant_pode(p.tenant_id, 'busca_cardapios') AS cardapios,
              ARRAY(SELECT c.nome FROM busca_perfil_cidades pc JOIN busca_cidades c ON c.id = pc.cidade_id WHERE pc.perfil_id = p.id ORDER BY c.nome) AS cidades
         FROM busca_perfis p WHERE p.slug = $1`,
      [base.slug]
    );
    const usaAgenda = p.agenda === true && p.sincronizar_agenda;
    // Lista: as com texto primeiro (as só com nota completam), mais recentes primeiro
    const avs = await db.query<AvaliacaoPublica>(
        `SELECT a.nome, round(a.nota, 1)::float8 AS nota, a.texto, a."tipoEvento", a.data, a.resposta
           FROM (${SQL_AVALIACOES}) a WHERE a.perfil_id = $1
          ORDER BY (a.texto IS NOT NULL) DESC, a.data DESC LIMIT 20`,
        [p.id]
      );
    const dist = await db.query<{ nota: number; n: number }>(
      `SELECT LEAST(5, GREATEST(1, round(a.nota)))::int AS nota, count(*) AS n FROM (${SQL_AVALIACOES}) a WHERE a.perfil_id = $1 GROUP BY 1`,
      [p.id]
    );
    const ocupadas = await (usaAgenda
        ? db.query<{ d: string }>(
            `SELECT DISTINCT to_char(d, 'YYYY-MM-DD') AS d FROM (
               SELECT e.data_evento AS d FROM eventos e JOIN status_orcamento s ON s.id = e.status_id
                 JOIN busca_perfis p ON p.id = $2
                WHERE e.tenant_id = $1 AND s.variante = 'aprovado' AND e.data_evento BETWEEN current_date AND current_date + 90
                  AND ${EVENTO_DA_UNIDADE}
               UNION ALL
               SELECT generate_series(greatest(b.data_inicio, current_date), least(b.data_fim, current_date + 90), interval '1 day')::date
                 FROM busca_bloqueios b WHERE b.perfil_id = $2
             ) x ORDER BY 1`,
            [base.tenantId, p.id]
          )
        : Promise.resolve({ rows: [] as { d: string }[] }));
    const mostraCardapio = p.cardapios === true;
    const cardapios: CardapioPublico[] = [];
    if (mostraCardapio) {
      // Opções de cardápio ativas marcadas como públicas no app (seções e itens ativos)
      const { rows } = await db.query<{ opcao_id: string; opcao: string; descricao: string | null; titulo: string; escolha: number | null; nome: string; restricoes: string[] }>(
        `SELECT o.id AS opcao_id, o.nome AS opcao, o.descricao, coalesce(os.titulo, cs.nome) AS titulo, os.escolha_qtd AS escolha,
                ci.nome, ci.restricoes
           FROM cardapio_opcoes o
           JOIN cardapio_opcao_secoes os ON os.opcao_id = o.id
           JOIN catalogo_secoes cs ON cs.id = os.secao_id
           JOIN cardapio_opcao_itens oi ON oi.opcao_secao_id = os.id
           JOIN catalogo_itens ci ON ci.id = oi.item_id AND ci.ativo
          WHERE o.tenant_id = $1 AND o.ativo AND o.publico_busca
          ORDER BY o.nome, o.id, os.ordem, oi.ordem`,
        [base.tenantId]
      );
      for (const r of rows) {
        let op = cardapios.find((c) => c.id === r.opcao_id);
        if (!op) cardapios.push((op = { id: r.opcao_id, nome: r.opcao, descricao: r.descricao, secoes: [] }));
        let sec = op.secoes.find((x) => x.titulo === r.titulo);
        if (!sec) op.secoes.push((sec = { titulo: r.titulo, escolha: r.escolha, itens: [] }));
        sec.itens.push({ nome: r.nome, restricoes: r.restricoes ?? [] });
      }
    }
    const datasOcupadas = ocupadas.rows.map((r) => r.d);
    const distribuicao = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as PerfilCompleto['distribuicao'];
    for (const d of dist.rows) distribuicao[d.nota as 1 | 2 | 3 | 4 | 5] = Number(d.n);
    return {
      ...base, id: p.id, selo: p.selo === true, usaAgenda, mostraCardapio, logradouro: p.logradouro, numero: p.numero,
      aceita_menor: p.aceita_menor, cidadesAtendidas: p.cidades,
      avaliacoes: avs.rows, distribuicao, cardapios,
      disponibilidade: disponibilidade({ usaAgenda, ocupado: data != null && datasOcupadas.includes(data) }, data),
      datasOcupadas: usaAgenda ? datasOcupadas : [],
      formularioSlug: p.formulario ?? null,
      // Contato com um toque para todos: o pagante tem o formulário e também os contatos
      contatos: { whatsapp: p.whatsapp, telefone: p.telefone, email: p.email_contato, instagram: base.instagram, site: base.site },
    };
  });
}

// ---------------------------------------------------------------------------
// Métricas (aparições nos resultados, visualizações do perfil, aberturas do formulário de orçamento e cliques em contato)
// ---------------------------------------------------------------------------
const ROBO = /bot|crawl|spider|slurp|bingpreview|facebookexternalhit|whatsapp|preview|headless|lighthouse|curl|wget|python|httpie|go-http|java\//i;
export const ehRobo = (userAgent: string | null) => !userAgent || ROBO.test(userAgent);

/** Soma métricas do dia (fuso SP). Contador de sistema: nunca falha a página. */
export type CampoMetrica = 'aparicoes' | 'visualizacoes' | 'cliques_orcamento' | 'cliques_contato';

const CAMPOS_METRICA: readonly CampoMetrica[] = ['aparicoes', 'visualizacoes', 'cliques_orcamento', 'cliques_contato'];

export async function registrarMetrica(perfilIds: string[], campo: CampoMetrica, userAgent: string | null): Promise<void> {
  // O nome da coluna entra no SQL: só os da lista
  if (!perfilIds.length || ehRobo(userAgent) || !CAMPOS_METRICA.includes(campo)) return;
  gravarMetrica(
    `INSERT INTO busca_metricas_dia (tenant_id, perfil_id, dia, ${campo})
     SELECT p.tenant_id, p.id, (now() AT TIME ZONE 'America/Sao_Paulo')::date, 1 FROM busca_perfis p WHERE p.id = ANY($1::uuid[]) AND p.publicado
     ON CONFLICT (perfil_id, dia) DO UPDATE SET ${campo} = busca_metricas_dia.${campo} + 1`,
    [perfilIds]
  );
}

