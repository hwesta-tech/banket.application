// Remoção definitiva de uma empresa (HCP DELETE /api/hwesta/v1/accounts/:id, pedida por um administrador do Manager
// Hwesta com o código do app de autenticação; contrato em PROTOCOLO.md, seção "DELETE {prefix}/accounts/:id").
//
//   1. Conexão própria (fora dos pools), uma transação; a linha da empresa fica travada (FOR UPDATE) do começo ao fim:
//      nada novo que aponte para ela entra no meio (a FK precisa da trava da linha), webhooks do Stripe esperam.
//      Empresa ativa → 409 (só remove suspensa ou cancelada pelo kill-switch).
//   2. Levantamento das linhas pelas FKs do próprio banco (pg_constraint), sem lista fixa de tabelas: a empresa, os
//      usuários que só pertencem a ela e, a partir daí, toda linha com tenant_id da empresa e toda linha que a
//      exclusão levaria junto (CASCADE) ou barraria (RESTRICT / NO ACTION). Mais os registros sem FK que são dela:
//      hwesta_events (data.account_id) e instagram_events (conta do Instagram dela). Tabela nova entra sozinha.
//   3. Cópia: .tar.gz 600 em CONTAS_REMOVIDAS_DIR com um JSON por tabela (banco/<tabela>.json), os arquivos do disco e
//      do R2 (arquivos/...) e o manifesto. Guardada 30 dias (limparCopiasVencidas, agendador diário). Falhou → 500.
//   4. Stripe: assinaturas vivas do customer canceladas na hora (Pix pendente cancelado, faturas abertas anuladas,
//      sem proração nem fatura nova). O customer fica (histórico fiscal). Falhou → 502 e a cópia é descartada.
//   5. Exclusão explícita, filhos antes dos pais (RESTRICT nunca dispara), conferência de que nada sobrou, COMMIT.
//   6. Depois do COMMIT: pasta da empresa no disco e prefixo no R2; inscrição do webhook do Instagram cancelada na Meta
//      (best-effort, como em desconectarInstagram). Nenhum e-mail, jornada ou evento ao cliente.
//
// Empresa que veio da importação do Banket Busca (perfil reivindicado): o perfil importado não some da vitrine. Os
// perfis com linha em busca_importacao voltam a ser de uma empresa importada nova, sem dono (id novo; o id removido
// passa a dar 404), com os dados públicos do perfil, as fotos anteriores à reivindicação, o espaço criado pela
// importação e as métricas da vitrine. Sai o que a conta acrescentou: logo, fotos posteriores, pacotes, cidades
// atendidas, bloqueios, pedidos, avaliações, nível do plano e o resto da empresa.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';
import { conexaoDedicada, type Db } from '../lib/db';
import { bucketDaEmpresa, pastaDaEmpresa, type BucketEmpresa } from '../lib/storage';
import { TarGz } from '../lib/tarGz';

export const DIAS_COPIA = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOME_COPIA = /^([0-9a-f-]{36})-(\d{8})-(\d{6})\.tar\.gz$/;

/** Colunas com segredo de integração que não vão para a cópia (a integração precisa ser refeita de qualquer forma). */
const OCULTAR: Record<string, string[]> = {
  instagram_contas: ['token'],
  usuario_google: ['refresh_token', 'access_token'],
};

/** Tabelas da vitrine que acompanham o perfil importado na devolução à importação. */
const VITRINE = ['busca_perfis', 'busca_importacao', 'busca_fotos', 'busca_metricas_dia', 'espacos'];

export class ErroRemocao extends Error {
  constructor(
    readonly codigo: 'conta_ativa' | 'stripe_falhou' | 'copia_falhou' | 'sobrou_dado',
    readonly status: number,
    mensagem?: string,
    opts?: { cause?: unknown }
  ) {
    super(mensagem ?? codigo, opts);
  }
}

// ---------------------------------------------------------------------------
// Dependências externas (injetáveis nos testes)
// ---------------------------------------------------------------------------

export interface StripeRemocao {
  /** Ids das assinaturas que ainda cobram (inclui a do espelho local, se viva). */
  assinaturasVivas(customerId: string | null, assinaturaId: string | null): Promise<string[]>;
  /** Cancela na hora: Pix pendente, faturas abertas anuladas, sem proração nem fatura nova. */
  encerrar(assinaturaId: string): Promise<void>;
}

export interface DepsRemocao {
  /** null = Stripe sem chave neste ambiente. */
  stripe: StripeRemocao | null;
  bucket: BucketEmpresa | null;
  cancelarWebhookInstagram(tokenCifrado: string): Promise<void>;
  pastaUploads(tenantId: string): string;
  pastaCopias: string;
  /** Pasta das cópias como o host a vê (vai na resposta ao Manager). */
  pastaCopiasHost: string;
  agora(): Date;
}

const VIVAS = new Set(['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']);

async function stripePadrao(): Promise<StripeRemocao | null> {
  const { cobrancaConfigurada, stripe, APP_STRIPE } = await import('../lib/stripe');
  if (!cobrancaConfigurada()) return null;
  return {
    async assinaturasVivas(customerId, assinaturaId) {
      const s = stripe();
      const ids = new Set<string>();
      if (customerId) {
        for await (const sub of s.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })) {
          if (VIVAS.has(sub.status) && (!sub.metadata?.app || sub.metadata.app === APP_STRIPE)) ids.add(sub.id);
        }
      }
      if (assinaturaId && !ids.has(assinaturaId)) {
        const sub = await s.subscriptions
          .retrieve(assinaturaId)
          .catch((e) => (e?.code === 'resource_missing' ? null : Promise.reject(e)));
        if (sub && VIVAS.has(sub.status)) ids.add(sub.id);
      }
      return [...ids];
    },
    async encerrar(assinaturaId) {
      const s = stripe();
      for await (const inv of s.invoices.list({ subscription: assinaturaId, status: 'open', limit: 20 })) {
        const pix = inv.metadata?.banket_pix_pi;
        if (pix) {
          const pi = await s.paymentIntents.retrieve(pix).catch(() => null);
          if (pi?.status === 'succeeded') throw new Error(`fatura ${inv.id} com Pix pago`);
          if (pi && ['requires_action', 'requires_payment_method', 'requires_confirmation'].includes(pi.status)) await s.paymentIntents.cancel(pi.id);
        }
        const anulada = await s.invoices.voidInvoice(inv.id!).catch(async (err) => {
          const atual = await s.invoices.retrieve(inv.id!);
          if (atual.status !== 'void') throw new Error(`fatura ${inv.id} não foi anulada (status ${atual.status})`, { cause: err });
          return atual;
        });
        void anulada;
      }
      await s.subscriptions
        .cancel(assinaturaId, { invoice_now: false, prorate: false })
        .catch((e) => (e?.code === 'resource_missing' ? null : Promise.reject(e)));
    },
  };
}

export function pastaCopias(): string {
  return path.resolve(process.env.CONTAS_REMOVIDAS_DIR ?? './contas-removidas');
}

async function depsPadrao(): Promise<DepsRemocao> {
  const pasta = pastaCopias();
  return {
    stripe: await stripePadrao(),
    bucket: bucketDaEmpresa(),
    async cancelarWebhookInstagram(tokenCifrado) {
      const [{ decifrar }, { cancelarWebhook }] = await Promise.all([import('../lib/cripto'), import('../lib/instagram')]);
      const token = decifrar(tokenCifrado);
      if (token) await cancelarWebhook(token);
    },
    pastaUploads: pastaDaEmpresa,
    pastaCopias: pasta,
    pastaCopiasHost: process.env.CONTAS_REMOVIDAS_HOST_DIR || pasta,
    agora: () => new Date(),
  };
}

// ---------------------------------------------------------------------------
// Esquema (FKs e chaves) lido do banco
// ---------------------------------------------------------------------------

export interface Aresta {
  filho: string;
  colunas: string[];
  pai: string;
  refs: string[];
  /** confdeltype: a NO ACTION, r RESTRICT, c CASCADE, n SET NULL, d SET DEFAULT */
  acao: string;
}

export interface Esquema {
  pk: Map<string, string[]>;
  comTenant: Set<string>;
  arestas: Aresta[];
}

type Consulta = Pick<pg.ClientBase, 'query'>;

export async function lerEsquema(db: Consulta): Promise<Esquema> {
  const { rows: chaves } = await db.query<{ tabela: string; colunas: string[] }>(
    `SELECT c.relname AS tabela,
            array(SELECT a.attname FROM unnest(i.indkey) WITH ORDINALITY k(n, o)
                    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.n ORDER BY k.o)::text[] AS colunas
       FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
      WHERE i.indisprimary AND c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`
  );
  const { rows: tabelas } = await db.query<{ tabela: string; tenant: boolean }>(
    `SELECT c.relname AS tabela,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant
       FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`
  );
  const { rows: arestas } = await db.query<Aresta>(
    `SELECT f.relname AS filho, p.relname AS pai, k.confdeltype::text AS acao,
            array(SELECT a.attname FROM unnest(k.conkey) WITH ORDINALITY x(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = x.n ORDER BY x.o)::text[] AS colunas,
            array(SELECT a.attname FROM unnest(k.confkey) WITH ORDINALITY x(n, o)
                    JOIN pg_attribute a ON a.attrelid = k.confrelid AND a.attnum = x.n ORDER BY x.o)::text[] AS refs
       FROM pg_constraint k
       JOIN pg_class f ON f.oid = k.conrelid AND f.relnamespace = 'public'::regnamespace
       JOIN pg_class p ON p.oid = k.confrelid AND p.relnamespace = 'public'::regnamespace
      WHERE k.contype = 'f'
      ORDER BY f.relname, k.conname`
  );
  const pk = new Map(chaves.map((c) => [c.tabela, c.colunas]));
  for (const t of tabelas) if (!pk.has(t.tabela)) throw new Error(`tabela sem chave primária: ${t.tabela}`);
  return { pk, comTenant: new Set(tabelas.filter((t) => t.tenant).map((t) => t.tabela)), arestas };
}

/** A aresta puxa a linha filha para a remoção? CASCADE/RESTRICT/NO ACTION sempre; SET NULL só a partir da empresa. */
export const arestaPuxa = (a: Aresta): boolean => a.pai === 'tenants' || a.acao === 'c' || a.acao === 'r' || a.acao === 'a';

/** Ordem de exclusão: filhos antes dos pais, entre as tabelas escolhidas. Ciclo → erro (nada é apagado). */
export function ordemDeExclusao(tabelas: string[], arestas: Aresta[]): string[] {
  const conjunto = new Set(tabelas);
  const filhos = new Map<string, Set<string>>(tabelas.map((t) => [t, new Set()]));
  for (const a of arestas) if (a.filho !== a.pai && conjunto.has(a.filho) && conjunto.has(a.pai)) filhos.get(a.pai)!.add(a.filho);
  const ordem: string[] = [];
  const estado = new Map<string, 'visitando' | 'feito'>();
  const visitar = (t: string, trilha: string[]) => {
    if (estado.get(t) === 'feito') return;
    if (estado.get(t) === 'visitando') throw new Error(`ciclo de FKs: ${[...trilha, t].join(' → ')}`);
    estado.set(t, 'visitando');
    for (const f of [...filhos.get(t)!].sort()) visitar(f, [...trilha, t]);
    estado.set(t, 'feito');
    ordem.push(t);
  };
  for (const t of [...tabelas].sort()) visitar(t, []);
  // pós-ordem pelos filhos: cada filho entra antes do pai
  return ordem;
}

const q = (nome: string): string => `"${nome.replace(/"/g, '""')}"`;
const tupla = (alias: string, cols: string[]): string => `(${cols.map((c) => `${alias}.${q(c)}`).join(', ')})`;

// ---------------------------------------------------------------------------
// Levantamento
// ---------------------------------------------------------------------------

class Selecao {
  readonly temp = new Map<string, string>();
  constructor(
    private readonly db: Consulta,
    private readonly esquema: Esquema
  ) {}

  private async tabelaTemp(tabela: string): Promise<string> {
    let t = this.temp.get(tabela);
    if (!t) {
      t = `_remocao_${this.temp.size}`;
      await this.db.query(`CREATE TEMP TABLE ${t} ON COMMIT DROP AS SELECT * FROM ${q(tabela)} WHERE false`);
      this.temp.set(tabela, t);
    }
    return t;
  }

  /** Acrescenta as linhas de `tabela` que atendem `onde` (alias x). Devolve quantas eram novas. */
  async incluir(tabela: string, onde: string, params: unknown[] = []): Promise<number> {
    const t = await this.tabelaTemp(tabela);
    const pk = this.esquema.pk.get(tabela)!;
    const r = await this.db.query(
      `INSERT INTO ${t} SELECT x.* FROM ${q(tabela)} x
        WHERE (${onde}) AND NOT EXISTS (SELECT 1 FROM ${t} y WHERE ${tupla('y', pk)} = ${tupla('x', pk)})`,
      params
    );
    return r.rowCount ?? 0;
  }

  /** Fecha o conjunto pelas FKs até não aparecer linha nova. */
  async fechar(): Promise<void> {
    for (let mudou = true; mudou; ) {
      mudou = false;
      for (const a of this.esquema.arestas) {
        if (!arestaPuxa(a) || !this.temp.has(a.pai)) continue;
        const n = await this.incluir(a.filho, `${tupla('x', a.colunas)} IN (SELECT ${a.refs.map((c) => `p.${q(c)}`).join(', ')} FROM ${this.temp.get(a.pai)} p)`);
        if (n) mudou = true;
      }
    }
  }

  async contagens(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [tabela, t] of this.temp) {
      const { rows } = await this.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
      if (rows[0].n) out[tabela] = rows[0].n;
    }
    return out;
  }

  async linhasJson(tabela: string): Promise<string> {
    const t = this.temp.get(tabela)!;
    const ocultar = OCULTAR[tabela] ?? [];
    const expr = ocultar.length
      ? `to_jsonb(r) || jsonb_build_object(${ocultar.map((c) => `'${c}', CASE WHEN r.${q(c)} IS NULL THEN NULL ELSE '[omitido na cópia]' END`).join(', ')})`
      : 'to_jsonb(r)';
    const { rows } = await this.db.query<{ j: string }>(`SELECT (${expr})::text AS j FROM ${t} r ORDER BY ${tupla('r', this.esquema.pk.get(tabela)!)}`);
    return `[\n${rows.map((r) => r.j).join(',\n')}\n]\n`;
  }
}

// ---------------------------------------------------------------------------
// Arquivos
// ---------------------------------------------------------------------------

async function listarDisco(pasta: string): Promise<string[]> {
  const out: string[] = [];
  const andar = async (dir: string, rel: string) => {
    let itens: import('node:fs').Dirent[];
    try {
      itens = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    for (const it of itens) {
      const r = rel ? `${rel}/${it.name}` : it.name;
      if (it.isDirectory()) await andar(path.join(dir, it.name), r);
      else if (it.isFile()) out.push(r);
    }
  };
  await andar(pasta, '');
  return out.sort();
}

interface ArquivosDaEmpresa {
  disco: Set<string>;
  bucket: Set<string>;
  todos: string[];
}

async function arquivosDaEmpresa(deps: DepsRemocao, tenantId: string): Promise<ArquivosDaEmpresa> {
  const disco = new Set(await listarDisco(deps.pastaUploads(tenantId)));
  const prefixo = `${tenantId}/`;
  const bucket = new Set(deps.bucket ? (await deps.bucket.listar(prefixo)).map((k) => k.slice(prefixo.length)).filter(Boolean) : []);
  return { disco, bucket, todos: [...new Set([...disco, ...bucket])].sort() };
}

async function lerArquivo(deps: DepsRemocao, a: ArquivosDaEmpresa, tenantId: string, rel: string): Promise<Buffer> {
  if (a.disco.has(rel)) return fs.readFile(path.join(deps.pastaUploads(tenantId), rel));
  return deps.bucket!.ler(`${tenantId}/${rel}`);
}

// ---------------------------------------------------------------------------
// Remoção
// ---------------------------------------------------------------------------

export interface PedidoRemocao {
  requestedBy: string | null;
  reason: string | null;
}

export type ResultadoRemocao = {
  removed_at: string;
  rows_deleted: Record<string, number>;
  files_deleted: number;
  copy: { path: string; bytes: number; expires_at: string };
  stripe: { canceled_subscription: string | null; canceled_subscriptions: string[] };
  busca: null | { modo: 'devolvido_a_importacao'; tenant_id: string; perfis: number; fotos: number };
  instagram: { webhooks_cancelados: number; falhas: number };
}

const carimbo = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

/**
 * Remove a empresa. null = não existe. Erros: ErroRemocao (conta_ativa 409, stripe_falhou 502, copia_falhou 500,
 * sobrou_dado 500); em todos, nada é apagado.
 */
export async function removerConta(tenantId: string, pedido: PedidoRemocao, depsParciais: Partial<DepsRemocao> = {}): Promise<ResultadoRemocao | null> {
  if (!UUID.test(tenantId)) return null;
  const deps: DepsRemocao = { ...(await depsPadrao()), ...depsParciais };
  const agora = deps.agora();
  const db = await conexaoDedicada();
  let copia: TarGz | null = null;
  let copiaFinal: string | null = null;
  const copiados: string[] = []; // fotos copiadas para a empresa importada nova (desfazer se der erro)
  let novoTenant: string | null = null;
  try {
    await db.query('BEGIN');
    await db.query(`SET LOCAL lock_timeout = '15s'`);
    await db.query(`SET LOCAL idle_in_transaction_session_timeout = '10min'`);
    await db.query(`SET LOCAL statement_timeout = '5min'`);
    const { rows: [empresa] } = await db.query<{
      id: string; nome: string; slug: string; status: string; origem_cadastro: string;
      stripe_customer_id: string | null; stripe_assinatura_id: string | null;
    }>(
      `SELECT id, nome, slug, status, origem_cadastro, stripe_customer_id, stripe_assinatura_id FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId]
    );
    if (!empresa) {
      await db.query('ROLLBACK');
      return null;
    }
    if (empresa.status === 'active') throw new ErroRemocao('conta_ativa', 409);

    // --- levantamento
    const esquema = await lerEsquema(db);
    const sel = new Selecao(db, esquema);
    await sel.incluir('tenants', 'x.id = $1', [tenantId]);
    await sel.incluir(
      'usuarios',
      `x.id IN (SELECT usuario_id FROM tenant_usuarios WHERE tenant_id = $1)
       AND NOT EXISTS (SELECT 1 FROM tenant_usuarios o WHERE o.usuario_id = x.id AND o.tenant_id <> $1)`,
      [tenantId]
    );
    if (esquema.pk.has('hwesta_events')) await sel.incluir('hwesta_events', `x.payload->'data'->>'account_id' = $1`, [tenantId]);
    if (esquema.pk.has('instagram_events') && esquema.pk.has('instagram_contas')) {
      await sel.incluir('instagram_events', `x.payload->>'conta' IN (SELECT ig_user_id FROM instagram_contas WHERE tenant_id = $1)`, [tenantId]);
    }
    await sel.fechar();
    // Linha de outra empresa no conjunto = FK cruzando empresas: aborta em vez de apagar dado alheio
    for (const [tabela, t] of sel.temp) {
      if (!esquema.comTenant.has(tabela)) continue;
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id IS NOT NULL AND tenant_id <> $1`, [tenantId]);
      if (rows[0].n) throw new ErroRemocao('sobrou_dado', 500, `${tabela}: ${rows[0].n} linha(s) de outra empresa ligadas à conta`);
    }
    const contagens = await sel.contagens();
    const { rows: tokensInstagram } = await db.query<{ token: string }>(
      'SELECT token FROM instagram_contas WHERE tenant_id = $1 AND token IS NOT NULL',
      [tenantId]
    );

    // --- cópia
    const arquivos = await arquivosDaEmpresa(deps, tenantId);
    const expira = new Date(agora.getTime() + DIAS_COPIA * 86_400_000);
    const nome = `${tenantId}-${carimbo(agora)}.tar.gz`;
    let bytes: number;
    try {
      await fs.mkdir(deps.pastaCopias, { recursive: true, mode: 0o700 });
      copia = await TarGz.criar(path.join(deps.pastaCopias, nome));
      const { rows: [mig] } = await db.query<{ versao: string | null }>(
        `SELECT max(version)::text AS versao FROM schema_migrations`
      );
      await copia.adicionar('manifesto.json', JSON.stringify({
        app: 'banket', conta: { id: empresa.id, nome: empresa.nome, slug: empresa.slug, status: empresa.status, origem_cadastro: empresa.origem_cadastro },
        removida_em: agora.toISOString(), expira_em: expira.toISOString(), pedido_por: pedido.requestedBy, motivo: pedido.reason,
        ultima_migration: mig?.versao ?? null, linhas: contagens, arquivos: arquivos.todos.length,
        colunas_omitidas: OCULTAR,
        observacao: 'banco/<tabela>.json = linhas como estavam antes da remoção (to_jsonb); arquivos/ = {UPLOAD_DIR}/<conta>/ (disco + R2).',
      }, null, 2), agora);
      for (const tabela of Object.keys(contagens).sort()) await copia.adicionar(`banco/${tabela}.json`, await sel.linhasJson(tabela), agora);
      for (const rel of arquivos.todos) await copia.adicionar(`arquivos/${rel}`, await lerArquivo(deps, arquivos, tenantId, rel), agora);
      bytes = await copia.fechar();
      copiaFinal = copia.destino;
      copia = null;
    } catch (err) {
      await copia?.descartar().catch(() => undefined);
      copia = null;
      throw new ErroRemocao('copia_falhou', 500, `cópia não gravada: ${err instanceof Error ? err.message : err}`, { cause: err });
    }

    // --- Stripe
    let canceladas: string[] = [];
    if (empresa.stripe_customer_id || empresa.stripe_assinatura_id) {
      if (!deps.stripe) throw new ErroRemocao('stripe_falhou', 502, 'Stripe sem chave neste ambiente: não dá para garantir o cancelamento');
      try {
        canceladas = await deps.stripe.assinaturasVivas(empresa.stripe_customer_id, empresa.stripe_assinatura_id);
        for (const id of canceladas) await deps.stripe.encerrar(id);
      } catch (err) {
        throw new ErroRemocao('stripe_falhou', 502, `Stripe: ${err instanceof Error ? err.message : err}`, { cause: err });
      }
    }

    // --- Busca: perfis importados voltam a uma empresa importada sem dono
    let busca: ResultadoRemocao['busca'] = null;
    let fotosMantidas: string[] = [];
    const { rows: importados } = await db.query<{ id: string; nome_importado: string | null; lote: string }>(
      `SELECT p.id, i.dados->>'nome' AS nome_importado, i.lote FROM busca_perfis p JOIN busca_importacao i ON i.perfil_id = p.id
        WHERE p.tenant_id = $1 ORDER BY p.created_at, p.id`,
      [tenantId]
    );
    if (empresa.origem_cadastro === 'importacao' && importados.length) {
      novoTenant = randomUUID();
      const perfis = importados.map((p) => p.id);
      const nomeConta = importados.length === 1 && importados[0].nome_importado
        ? importados[0].nome_importado.replace(/\s+/g, ' ').trim().slice(0, 120)
        : empresa.nome;
      // Momento da reivindicação (1º vínculo de usuário; sem vínculo, tudo é da importação): o que veio depois sai
      const REIVINDICADO = '(SELECT min(created_at) FROM tenant_usuarios WHERE tenant_id = $1)';
      await db.query(
        `INSERT INTO tenants (id, nome, slug, tipo_pessoa, email, telefone, onboarding_completo, origem_cadastro, plano_id)
         SELECT $1, $2, $3, 'PJ', p.email_contato, coalesce(p.whatsapp, p.telefone), false, 'importacao', (SELECT id FROM planos WHERE slug = 'busca')
           FROM busca_perfis p WHERE p.id = ANY($4::uuid[])
          ORDER BY (p.email_contato IS NULL), p.created_at LIMIT 1`,
        [novoTenant, nomeConta, `remocao-${novoTenant}`, perfis]
      );
      await db.query(
        `INSERT INTO tenant_plano_historico (tenant_id, para_plano_id, motivo, origem, dados)
         VALUES ($1, (SELECT id FROM planos WHERE slug = 'busca'), 'cadastro', 'migracao', $2)`,
        [novoTenant, JSON.stringify({ importacao: importados[0].lote, devolvido_a_importacao_em: agora.toISOString() })]
      );
      await db.query(
        `UPDATE espacos SET tenant_id = $2 WHERE tenant_id = $1
            AND id IN (SELECT espaco_id FROM busca_perfis WHERE id = ANY($3::uuid[]))
            AND (${REIVINDICADO} IS NULL OR created_at < ${REIVINDICADO})`,
        [tenantId, novoTenant, perfis]
      );
      await db.query(
        `UPDATE busca_perfis SET tenant_id = $2, logo_path = NULL, nivel = 'gratuito', restricoes = '{}', aceita_menor = false,
                valor_minimo = NULL, tempo_resposta_texto = NULL, excedentes = '{}', taxa_resposta = NULL, ultima_resposta_em = NULL,
                sincronizar_agenda = true, nota_media = NULL, total_avaliacoes = 0, publicado = true,
                publicado_em = coalesce(publicado_em, now()), updated_at = now()
          WHERE id = ANY($1::uuid[])`,
        [perfis, novoTenant]
      );
      await db.query('UPDATE busca_importacao SET tenant_id = $2 WHERE perfil_id = ANY($1::uuid[])', [perfis, novoTenant]);
      await db.query('UPDATE busca_metricas_dia SET tenant_id = $2 WHERE perfil_id = ANY($1::uuid[])', [perfis, novoTenant]);
      const { rows: fotos } = await db.query<{ path: string }>(
        `UPDATE busca_fotos SET tenant_id = $2 WHERE tenant_id = $1 AND perfil_id = ANY($3::uuid[])
            AND (${REIVINDICADO} IS NULL OR created_at < ${REIVINDICADO})
         RETURNING path`,
        [tenantId, novoTenant, perfis]
      );
      fotosMantidas = fotos.map((f) => f.path).filter((p) => !p.startsWith('/'));
      // O que foi para a empresa nova sai do conjunto a apagar
      for (const tabela of VITRINE) {
        const t = sel.temp.get(tabela);
        if (!t) continue;
        const pk = esquema.pk.get(tabela)!;
        await db.query(`DELETE FROM ${t} y USING ${q(tabela)} x WHERE ${tupla('x', pk)} = ${tupla('y', pk)} AND x.tenant_id = $1`, [novoTenant]);
      }
      // Fotos mantidas: copiadas para a pasta da empresa nova (disco e R2) antes do COMMIT
      for (const rel of fotosMantidas) {
        if (!arquivos.todos.includes(rel)) continue;
        const conteudo = await lerArquivo(deps, arquivos, tenantId, rel);
        const destino = path.join(deps.pastaUploads(novoTenant), rel);
        await fs.mkdir(path.dirname(destino), { recursive: true });
        await fs.writeFile(destino, conteudo);
        if (deps.bucket) await deps.bucket.gravar(`${novoTenant}/${rel}`, conteudo);
        copiados.push(rel);
      }
      busca = { modo: 'devolvido_a_importacao', tenant_id: novoTenant, perfis: perfis.length, fotos: fotos.length };
    }

    // --- exclusão, filhos antes dos pais
    const tabelas = [...sel.temp.keys()];
    const apagadas: Record<string, number> = {};
    for (const tabela of ordemDeExclusao(tabelas, esquema.arestas)) {
      const t = sel.temp.get(tabela)!;
      const pk = esquema.pk.get(tabela)!;
      const r = await db.query(`DELETE FROM ${q(tabela)} x USING ${t} y WHERE ${tupla('x', pk)} = ${tupla('y', pk)}`);
      if (r.rowCount) apagadas[tabela] = r.rowCount;
    }
    // Conferência: nada da conta sobrou
    const sobras: string[] = [];
    for (const tabela of esquema.comTenant) {
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(tabela)} WHERE tenant_id = $1`, [tenantId]);
      if (rows[0].n) sobras.push(`${tabela}: ${rows[0].n}`);
    }
    for (const [tabela, t] of sel.temp) {
      const pk = esquema.pk.get(tabela)!;
      const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${q(tabela)} x JOIN ${t} y ON ${tupla('x', pk)} = ${tupla('y', pk)}`);
      if (rows[0].n) sobras.push(`${tabela}: ${rows[0].n}`);
    }
    if (sobras.length) throw new ErroRemocao('sobrou_dado', 500, `sobraram linhas da conta: ${sobras.join(', ')}`);

    if (novoTenant) {
      await db.query('UPDATE tenants SET slug = $2 WHERE id = $1', [novoTenant, empresa.slug]);
      const { recalcular } = await import('./busca/onboarding');
      for (const p of importados) await recalcular(db as unknown as Db, p.id);
    }
    await db.query('COMMIT');

    // --- depois do COMMIT: arquivos e Meta (falha só vai ao log; o banco já não aponta para eles)
    let removidos = 0;
    const falhasArquivo: string[] = [];
    try {
      await fs.rm(deps.pastaUploads(tenantId), { recursive: true, force: true });
    } catch (err) {
      falhasArquivo.push(`disco: ${err instanceof Error ? err.message : err}`);
    }
    for (const rel of arquivos.todos) {
      if (arquivos.bucket.has(rel) && deps.bucket) {
        try {
          await deps.bucket.apagar(`${tenantId}/${rel}`);
        } catch (err) {
          falhasArquivo.push(`r2 ${rel}: ${err instanceof Error ? err.message : err}`);
          continue;
        }
      }
      removidos++;
    }
    const instagram = { webhooks_cancelados: 0, falhas: 0 };
    for (const t of tokensInstagram) {
      try {
        await deps.cancelarWebhookInstagram(t.token);
        instagram.webhooks_cancelados++;
      } catch (err) {
        instagram.falhas++;
        console.warn(JSON.stringify({ level: 'warn', event: 'remocao_instagram_webhook', account_id: tenantId, error: err instanceof Error ? err.message : String(err) }));
      }
    }
    if (falhasArquivo.length) {
      console.warn(JSON.stringify({ level: 'warn', event: 'remocao_arquivos', account_id: tenantId, falhas: falhasArquivo.slice(0, 20), total: falhasArquivo.length }));
    }
    const resultado: ResultadoRemocao = {
      removed_at: agora.toISOString(),
      rows_deleted: apagadas,
      files_deleted: removidos,
      copy: { path: path.join(deps.pastaCopiasHost, nome), bytes, expires_at: expira.toISOString() },
      stripe: { canceled_subscription: canceladas[0] ?? null, canceled_subscriptions: canceladas },
      busca,
      instagram,
    };
    console.log(JSON.stringify({
      level: 'info', event: 'conta_removida', account_id: tenantId, requested_by: pedido.requestedBy, reason: pedido.reason,
      linhas: Object.values(apagadas).reduce((a, b) => a + b, 0), arquivos: removidos, copia: resultado.copy.path,
      stripe: canceladas, busca: busca?.tenant_id ?? null,
    }));
    return resultado;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    if (copiaFinal) await fs.rm(copiaFinal, { force: true }).catch(() => undefined);
    if (novoTenant && copiados.length) {
      await fs.rm(deps.pastaUploads(novoTenant), { recursive: true, force: true }).catch(() => undefined);
      if (deps.bucket) for (const rel of copiados) await deps.bucket.apagar(`${novoTenant}/${rel}`).catch(() => undefined);
    }
    throw err;
  } finally {
    await db.end().catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Rotina diária: cópias com mais de 30 dias
// ---------------------------------------------------------------------------

/** Apaga as cópias com mais de DIAS_COPIA dias (pelo carimbo do nome, UTC) e sobras `.parcial` de mais de 1 dia. */
export async function limparCopiasVencidas(agora = new Date(), pasta = pastaCopias()): Promise<number> {
  let itens: string[];
  try {
    itens = await fs.readdir(pasta);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  let apagadas = 0;
  for (const nome of itens) {
    const m = NOME_COPIA.exec(nome);
    let vence: number | null = null;
    if (m) {
      const [, , d, h] = m;
      const criada = Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +h.slice(0, 2), +h.slice(2, 4), +h.slice(4, 6));
      vence = criada + DIAS_COPIA * 86_400_000;
    } else if (nome.endsWith('.tar.gz.parcial')) {
      vence = (await fs.stat(path.join(pasta, nome))).mtimeMs + 86_400_000;
    }
    if (vence !== null && vence <= agora.getTime()) {
      await fs.rm(path.join(pasta, nome), { force: true });
      apagadas++;
    }
  }
  return apagadas;
}
