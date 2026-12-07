// PATCH /api/integracoes/instagram/mensagens/ordem?conta=<id> — nova ordem das mensagens pré-definidas de uma conta
// (proprietário/admin ou "Gerenciar" na conta; conferido em server/inbox/mensagensProntas.ts).
import type { APIRoute } from 'astro';
import { jsonEndpoint, readJson } from '../../../../../lib/api';
import { withTenant } from '../../../../../lib/db';
import { reordenarSchema } from '../../../../../server/reordenar';
import { reordenarMensagensProntas } from '../../../../../server/inbox/mensagensProntas';

export const PATCH: APIRoute = jsonEndpoint(async ({ request, locals, url }) => {
  const { ids } = reordenarSchema.parse(await readJson(request));
  await withTenant(locals.user.tenantId, (db) => reordenarMensagensProntas(db, locals.user, url.searchParams.get('conta') ?? '', ids));
  return { ok: true };
});
