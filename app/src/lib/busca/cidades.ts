// Autocomplete de cidade do Banket Busca, usado pela vitrine (../../../busca) e pelo cadastro do perfil no SaaS
// (etapa Região). Cada app passa a sua transação somente leitura; busca_cidades é pública (política leitura_publica).
import { slugTexto } from './geo';
import type { Cidade } from './tipos';

/** O que a consulta precisa do banco: um `query` como o do pg. */
interface Consulta {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
export type LeituraPublica = <T>(fn: (db: Consulta) => Promise<T>) => Promise<T>;

/** UF de foco da vitrine no lançamento: desempata cidades homônimas (Santo André SP × PB). */
export const UF_FOCO = 'SP';

/** Prefixo e semelhança sem acento; cidades com buffets publicados, a UF de foco e capitais primeiro. */
export async function buscarCidades(leitura: LeituraPublica, termo: string, limite = 8): Promise<Cidade[]> {
  const q = slugTexto(termo, 60).replace(/-/g, ' ').trim();
  if (q.length < 2) return [];
  return leitura(async (db) => {
    const { rows } = await db.query(
      `SELECT c.id, c.nome, c.uf, c.slug, c.lat, c.lng FROM busca_cidades c
        WHERE busca_sem_acento(c.nome) LIKE $1 || '%' OR busca_sem_acento(c.nome) % $1
        ORDER BY (busca_sem_acento(c.nome) LIKE $1 || '%') DESC,
                 (SELECT count(*) FROM busca_perfis p WHERE p.cidade_id = c.id AND p.publicado) DESC,
                 (c.uf = $3) DESC, c.capital DESC, similarity(busca_sem_acento(c.nome), $1) DESC, c.nome
        LIMIT $2`,
      [q, Math.min(Math.max(limite, 1), 20), UF_FOCO]
    );
    return rows as Cidade[];
  });
}
