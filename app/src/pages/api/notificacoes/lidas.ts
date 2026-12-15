import { z } from 'zod';
import { jsonEndpoint, readJson } from '../../../lib/api';
import { withTenant } from '../../../lib/db';
import { marcarLida, marcarTodasLidas } from '../../../server/notificacoes';

// Marca como lida uma notificação ({ id }) ou todas ({}), só as da própria pessoa.
const entrada = z.object({ id: z.uuid().optional() });

export const POST = jsonEndpoint(async ({ locals, request }) => {
  const user = locals.user;
  const { id } = entrada.parse(await readJson(request));
  return withTenant(user.tenantId, async (db) => (id
    ? { ok: (await marcarLida(db, user.id, id)).achou }
    : { ok: true, marcadas: await marcarTodasLidas(db, user.id) }));
});
