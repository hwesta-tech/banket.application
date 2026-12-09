import { jsonEndpoint } from '../../../lib/api';
import { withTenant } from '../../../lib/db';
import { carimboInbox } from '../../../server/conversas';

// Carimbo do Inbox para a tela se atualizar sozinha (ver components/inbox/AoVivo.astro).
// ?conversas=<id>,<id> = conversas abertas na tela (status das mensagens e fluxo de proposta).
export const GET = jsonEndpoint(async ({ locals, url }) => {
  const user = locals.user;
  const conversas = (url.searchParams.get('conversas') ?? '').split(',').filter(Boolean);
  const carimbo = await withTenant(user.tenantId, (db) => carimboInbox(db, user, conversas));
  return new Response(JSON.stringify({ carimbo }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
});
