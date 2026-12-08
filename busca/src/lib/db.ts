// Banco do Banket Busca (vitrine pública). Conecta como o papel banket_busca (migration 064 do SaaS, em
// ../app/db/migrations): sem superusuário, lê só as tabelas que a vitrine consulta e grava só busca_metricas_dia.
// O papel cruza empresas (BYPASSRLS): quem filtra o que é público é o SQL (perfil publicado, empresa ativa).
import pg from 'pg';

function env(name: string): string | undefined {
  return process.env[name] ?? (import.meta.env as Record<string, string | undefined>)[name];
}

function criarPool(nome: string, config: pg.PoolConfig): pg.Pool {
  const pool = new pg.Pool({ connectionString: env('DATABASE_URL'), connectionTimeoutMillis: 10_000, ...config });
  // Conexão ociosa que cai (restart do Postgres, rede) emite 'error' no pool: sem este ouvinte o processo inteiro cai
  pool.on('error', (err) => console.error(`[db] conexão do pool ${nome} caiu:`, err.message));
  return pool;
}

// O papel aceita 20 conexões (CONNECTION LIMIT): 8 de leitura + 2 de métricas deixam folga para a troca do contêiner
const leituraPool = criarPool('leitura', { max: Number(env('DB_POOL') || 8), statement_timeout: 5_000 });
const metricasPool = criarPool('metricas', { max: 2, statement_timeout: 5_000 });

export type Db = pg.PoolClient;

/** Transação somente leitura (o chamador filtra o que é público). Consulta lenta é cortada em 5 s. */
export async function withLeituraPublica<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await leituraPool.connect();
  try {
    await db.query('BEGIN TRANSACTION READ ONLY');
    const resultado = await fn(db);
    await db.query('COMMIT');
    return resultado;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

/**
 * Grava um contador da vitrine sem esperar (a página nunca depende dele). Com o pool de métricas ocupado e fila
 * grande, descarta: perder uma contagem é melhor que acumular conexões sob robôs.
 */
export function gravarMetrica(text: string, params: unknown[]): void {
  if (metricasPool.waitingCount > 50) return;
  metricasPool.query(text, params).catch((err) => console.error('[busca] métrica:', err.message));
}

/** Para /api/health: o banco responde? */
export async function bancoResponde(): Promise<boolean> {
  try {
    await leituraPool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}
