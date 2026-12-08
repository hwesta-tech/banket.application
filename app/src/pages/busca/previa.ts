// "Ver prévia" do perfil do Banket Busca ainda não publicado. A vitrine é outro app (../busca), sem sessão: aqui o
// SaaS confere quem está logado (middleware) e redireciona para o perfil na vitrine com um link assinado e curto
// (lib/busca/previa.ts). Perfil já publicado vai direto ao endereço público.
import type { APIRoute } from 'astro';
import { withTenant } from '../../lib/db';
import { assinarPrevia } from '../../lib/busca/previa';
import { buscaUrl } from '../../lib/busca/url';

export const GET: APIRoute = async ({ locals, redirect }) => {
  const user = locals.user;
  if (!user) return redirect('/auth/login?next=%2Fbusca', 302);
  const perfil = await withTenant(user.tenantId, async (db) => {
    const { rows } = await db.query<{ slug: string; publicado: boolean }>('SELECT slug, publicado FROM busca_perfis LIMIT 1');
    return rows[0] ?? null;
  });
  if (!perfil) return redirect('/busca', 302);
  const destino = buscaUrl(`/buffet/${perfil.slug}`);
  if (perfil.publicado) return redirect(destino, 302);
  const token = assinarPrevia(user.tenantId, process.env.BUSCA_INTERNO_KEY);
  // Sem a chave configurada não há como assinar: volta ao cadastro em vez de abrir um 404 na vitrine
  if (!token) return redirect('/busca?etapa=6', 302);
  return new Response(null, { status: 302, headers: { Location: `${destino}?previa=${token}`, 'Cache-Control': 'no-store' } });
};
