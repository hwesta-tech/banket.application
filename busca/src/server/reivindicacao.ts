// Perfil que alguém quer assumir ou remover (página /para-buffets/reivindicar). Aqui fica só a leitura para montar a
// página; o pedido em si é gravado pelo SaaS (ver lib/saas.ts e app/src/server/busca/reivindicacao.ts).
import { withLeituraPublica } from '@/lib/db';

export type AcaoReivindicacao = 'assumir' | 'remover';

export interface PerfilReivindicavel {
  perfilId: string;
  tenantId: string;
  slug: string;
  nome: string;
  bairro: string | null;
  cidade: string | null;
  uf: string | null;
  /** Empresa da importação ainda sem usuário */
  reivindicavel: boolean;
  /** Canais do perfil mascarados, para a pessoa saber por onde a equipe vai conferir */
  canais: string[];
  /** Já há um pedido em análise para este perfil */
  emAnalise: boolean;
}

/** "contato@buffet.com.br" → "c•••@buffet.com.br" */
export function mascararEmail(email: string): string {
  const [local, dominio] = email.split('@');
  return dominio ? `${local.slice(0, 1)}•••@${dominio}` : '•••';
}

/** "11987654321" → "(11) 9••••-4321" */
export function mascararTelefone(digitos: string): string {
  const d = digitos.replace(/\D/g, '');
  if (d.length < 10) return '•••';
  return `(${d.slice(0, 2)}) ${d.length === 11 ? '9' : ''}••••-${d.slice(-4)}`;
}

export async function perfilParaReivindicar(ref: string | null): Promise<PerfilReivindicavel | null> {
  const r0 = (ref ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r0)) return null;
  // Página pública: leitura pelo pool da vitrine (somente leitura), não pelas conexões de login/cadastro
  const { rows } = await withLeituraPublica((db) => db.query(
    `SELECT p.id, p.tenant_id, p.slug, p.nome, p.bairro, c.nome AS cidade, c.uf, p.email_contato, p.whatsapp, p.telefone,
            (t.origem_cadastro = 'importacao' AND NOT EXISTS (SELECT 1 FROM tenant_usuarios tu WHERE tu.tenant_id = t.id)) AS reivindicavel,
            EXISTS (SELECT 1 FROM busca_reivindicacoes r WHERE r.perfil_id = p.id AND r.status IN ('pendente', 'aprovada')) AS em_analise
       FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN busca_cidades c ON c.id = p.cidade_id
      WHERE (p.slug = $1 OR p.id::text = $1 OR $1 = ANY(p.slugs_antigos)) AND p.publicado AND t.status = 'active'
      LIMIT 1`,
    [r0]
  ));
  const r = rows[0];
  if (!r) return null;
  const canais = [
    r.email_contato && `e-mail ${mascararEmail(r.email_contato)}`,
    r.whatsapp && `WhatsApp ${mascararTelefone(r.whatsapp)}`,
    !r.whatsapp && r.telefone && `telefone ${mascararTelefone(r.telefone)}`,
  ].filter(Boolean) as string[];
  return {
    perfilId: r.id, tenantId: r.tenant_id, slug: r.slug, nome: r.nome, bairro: r.bairro, cidade: r.cidade, uf: r.uf,
    reivindicavel: r.reivindicavel, canais, emAnalise: r.em_analise,
  };
}
