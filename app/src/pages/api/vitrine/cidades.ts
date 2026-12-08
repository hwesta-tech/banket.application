import type { APIRoute } from 'astro';
import { ipDaRequisicao, permitir } from '../../../lib/rateLimit';
import { withLeituraPublica } from '../../../lib/db';
import { buscarCidades } from '../../../lib/busca/cidades';

// Autocomplete de cidades do cadastro do perfil (/busca, etapa Região): GET ?q=santo. 60 consultas por minuto por IP.
// A vitrine pública (../busca) tem a rota dela, com a mesma consulta (lib/busca/cidades.ts).
export const GET: APIRoute = async ({ url, request, clientAddress }) => {
  if (!permitir(`cidades:${ipDaRequisicao(request, clientAddress)}`, 60, 60_000)) {
    return Response.json({ error: 'Muitas consultas. Aguarde um instante.' }, { status: 429 });
  }
  const cidades = await buscarCidades(withLeituraPublica, url.searchParams.get('q') ?? '', Number(url.searchParams.get('limite') ?? 8));
  return Response.json(
    cidades.map((c) => ({ id: c.id, nome: c.nome, uf: c.uf, slug: c.slug })),
    { headers: { 'Cache-Control': 'public, max-age=3600' } }
  );
};
