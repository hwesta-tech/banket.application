import { jsonEndpoint } from '../../../lib/api';
import { withTenant } from '../../../lib/db';
import { contarNaoLidasDoSino, listarNotificacoes } from '../../../server/notificacoes';

// Painel do sino (components/Sino.astro): as últimas notificações da pessoa nesta empresa e o total não lido.
export const GET = jsonEndpoint(async ({ locals }) => {
  const user = locals.user;
  const r = await withTenant(user.tenantId, async (db) => ({
    naoLidas: await contarNaoLidasDoSino(db, user.id),
    itens: await listarNotificacoes(db, user.id, { limite: 8 }),
  }));
  return new Response(JSON.stringify(r), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
});
