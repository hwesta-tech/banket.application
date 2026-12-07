// POST /api/integracoes/instagram/recursos — liga/desliga um recurso de uma conta do Instagram (switches do card da
// conta em Configurações › Integrações). Só proprietário/admin: /api/integracoes fica fora da restrição do middleware.
import type { APIRoute } from 'astro';
import { z } from 'zod';
import { jsonEndpoint, readJson } from '../../../../lib/api';
import { isAdmin } from '../../../../lib/auth';
import { UserError } from '../../../../lib/forms';
import { RECURSOS_CONTA_INSTAGRAM, alternarRecursoInstagram, type RecursoContaInstagram } from '../../../../server/instagram';

const corpoSchema = z.object({
  contaId: z.uuid(),
  recurso: z.enum(Object.keys(RECURSOS_CONTA_INSTAGRAM) as [RecursoContaInstagram, ...RecursoContaInstagram[]]),
  ativo: z.boolean(),
});

export const POST: APIRoute = jsonEndpoint(async ({ request, locals }) => {
  if (!isAdmin(locals.user)) throw new UserError('Só proprietários e administradores mudam os recursos da conta.');
  const { contaId, recurso, ativo } = corpoSchema.parse(await readJson(request));
  await alternarRecursoInstagram(locals.user.tenantId, contaId, recurso, ativo);
  return { ok: true };
});
