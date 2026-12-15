// Sino de notificações (15/12/2026, migration 069): avisos dentro do Banket, por pessoa e empresa (cada um só vê os
// seus: todas as leituras filtram usuario_id, além da RLS da empresa). A fonte hoje são os passos in-app das Jornadas
// do Manager Hwesta: o evento HCP cr.notification chega em lib/hwesta/adapter.ts (onEvent, assinatura conferida e id
// deduplicado) e vira notificação aqui. O Banket não tem push; um passo de push chega como aviso no sino.
// Modelo: yosp/api/src/lib/journey-inbound.js e artabri/app/src/lib/hwesta/jornadas-notificacao.ts.
import { createHash } from 'node:crypto';
import { withTenant, type Db } from '../lib/db';

export type TipoNotificacao = 'conta' | 'suporte' | 'aviso';

export interface Notificacao {
  id: string;
  tipo: TipoNotificacao;
  titulo: string;
  mensagem: string | null;
  link: string | null;
  lida_em: Date | null;
  created_at: Date;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown) => UUID_RE.test(String(v ?? ''));

/** Tipo pelo evento da jornada: plano, cobrança e conta; suporte; o resto é aviso. */
export function tipoDoAviso(eventKey: unknown): TipoNotificacao {
  const k = String(eventKey ?? '');
  if (/^(billing|plan|limits|account)\./.test(k)) return 'conta';
  if (k.startsWith('support.')) return 'suporte';
  return 'aviso';
}

/** O sino só guarda caminho interno: link do próprio Banket vira caminho; de fora (ou mailto:) fica sem link. */
export function linkInterno(url: unknown, hostsDoApp: string[]): string | null {
  const s = String(url ?? '').trim();
  if (!s) return null;
  if (s.startsWith('/') && !s.startsWith('//')) return s.slice(0, 500);
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return hostsDoApp.includes(u.hostname) ? `${u.pathname}${u.search}${u.hash}`.slice(0, 500) : null;
  } catch {
    return null;
  }
}

export function hostsDoApp(): string[] {
  const hosts = new Set(['app.banket.com.br']);
  try { if (process.env.APP_URL) hosts.add(new URL(process.env.APP_URL).hostname); } catch { /* APP_URL inválida */ }
  return [...hosts];
}

/** Um aviso por execução da jornada e título (in-app e push do mesmo aviso não duplicam). */
export const chaveDoAviso = (runId: unknown, titulo: string) =>
  `jornada:${String(runId ?? 'avulso').slice(0, 40)}:${createHash('sha256').update(titulo).digest('hex').slice(0, 24)}`;

const COLUNAS = 'id, tipo, titulo, mensagem, link, lida_em, created_at';

export async function listarNotificacoes(db: Db, usuarioId: string, opcoes: { limite?: number; offset?: number; naoLidas?: boolean } = {}): Promise<Notificacao[]> {
  const limite = Math.min(Math.max(opcoes.limite ?? 20, 1), 100);
  const { rows } = await db.query<Notificacao>(
    `SELECT ${COLUNAS} FROM notificacoes
      WHERE usuario_id = $1 AND ($2::boolean IS FALSE OR lida_em IS NULL)
      ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`,
    [usuarioId, Boolean(opcoes.naoLidas), limite, Math.max(opcoes.offset ?? 0, 0)],
  );
  return rows;
}

export async function contarNotificacoes(db: Db, usuarioId: string): Promise<{ total: number; naoLidas: number }> {
  const { rows } = await db.query<{ total: number; nao_lidas: number }>(
    'SELECT count(*) AS total, count(*) FILTER (WHERE lida_em IS NULL) AS nao_lidas FROM notificacoes WHERE usuario_id = $1',
    [usuarioId],
  );
  return { total: rows[0]?.total ?? 0, naoLidas: rows[0]?.nao_lidas ?? 0 };
}

export async function contarNaoLidasDoSino(db: Db, usuarioId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>('SELECT count(*) AS n FROM notificacoes WHERE usuario_id = $1 AND lida_em IS NULL', [usuarioId]);
  return rows[0]?.n ?? 0;
}

/** Marca como lida e devolve o link (ou null). Notificação de outra pessoa: null, sem mudar nada. */
export async function marcarLida(db: Db, usuarioId: string, id: string): Promise<{ achou: boolean; link: string | null }> {
  if (!isUuid(id)) return { achou: false, link: null };
  const { rows } = await db.query<{ link: string | null }>(
    'UPDATE notificacoes SET lida_em = coalesce(lida_em, now()) WHERE id = $1 AND usuario_id = $2 RETURNING link',
    [id, usuarioId],
  );
  return { achou: rows.length > 0, link: rows[0]?.link ?? null };
}

export async function marcarTodasLidas(db: Db, usuarioId: string): Promise<number> {
  const { rowCount } = await db.query('UPDATE notificacoes SET lida_em = now() WHERE usuario_id = $1 AND lida_em IS NULL', [usuarioId]);
  return rowCount ?? 0;
}

export interface AvisoDaJornada {
  account_id?: unknown; event_key?: unknown; channel?: unknown; title?: unknown; body?: unknown; url?: unknown; run_id?: unknown;
  recipient?: { user_id?: unknown } | null;
}

/** cr.notification do Manager. @returns o que foi feito (vai para o log). Dado ruim: "ignorado: …", nunca lança. */
export async function receberAvisoDaJornada(d: AvisoDaJornada): Promise<string> {
  const tenantId = String(d.account_id ?? '');
  const usuarioId = String(d.recipient?.user_id ?? '');
  if (!isUuid(tenantId)) return 'ignorado: sem empresa';
  if (!isUuid(usuarioId)) return 'ignorado: destinatário sem user_id';
  const titulo = String(d.title ?? '').trim().slice(0, 200);
  if (!titulo) return 'ignorado: sem título';
  const mensagem = String(d.body ?? '').trim().slice(0, 500) || null;
  return withTenant(tenantId, async (db) => {
    const membro = (await db.query('SELECT 1 FROM tenant_usuarios WHERE usuario_id = $1 AND ativo', [usuarioId])).rowCount;
    if (!membro) return 'ignorado: destinatário fora da empresa ou desativado';
    const { rowCount } = await db.query(
      `INSERT INTO notificacoes (tenant_id, usuario_id, tipo, titulo, mensagem, link, chave)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, usuario_id, chave) DO NOTHING`,
      [tenantId, usuarioId, tipoDoAviso(d.event_key), titulo, mensagem, linkInterno(d.url, hostsDoApp()), chaveDoAviso(d.run_id, titulo)],
    );
    return rowCount ? 'notificação gravada' : 'ignorado: notificação já existia';
  });
}
