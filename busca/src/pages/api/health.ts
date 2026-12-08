// Verificação do deploy (busca/scripts/deploy.sh): o processo está de pé e o banco responde.
import type { APIRoute } from 'astro';
import { bancoResponde } from '@/lib/db';

export const GET: APIRoute = async () => {
  const banco = await bancoResponde();
  return new Response(JSON.stringify({ ok: banco, app: 'banket-busca' }), {
    status: banco ? 200 : 503,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
};
