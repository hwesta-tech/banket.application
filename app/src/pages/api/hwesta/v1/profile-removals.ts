// POST /api/hwesta/v1/profile-removals — pedido de remoção do perfil do Banket Busca marcado como Atendido na
// Privacidade do Manager Hwesta (PROTOCOLO.md, seção 4.3). Roda a mesma remoção da fila /equipe/reivindicacoes
// (aprovarRemocao): apaga o perfil, o espaço e a empresa importada sem usuário, grava a exclusão e avisa quem pediu.
// Idempotente: pedido já concluído responde "already".
// Body: { reference: 'banket-busca:reivindicacao:<id>', origin_url, subject_name, subject_email, actor_name, request_id }
import type { APIRoute } from 'astro';
import { requireManager } from '../../../../lib/hwesta/auth';
import { systemQuery } from '../../../../lib/db';
import { UserError } from '../../../../lib/forms';
import { aprovarRemocao } from '../../../../server/busca/reivindicacao';

export const prerender = false;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const POST: APIRoute = async ({ request }) => {
  const negado = requireManager(request);
  if (negado) return negado;
  let body: any;
  try { body = await request.json(); } catch { return json({ message: 'JSON inválido' }, 400); }
  const id = String(body?.reference ?? '').replace(/^banket-busca:reivindicacao:/, '');
  if (!UUID.test(id)) return json({ message: 'Referência do pedido inválida (esperado banket-busca:reivindicacao:<id>).' }, 422);

  const { rows } = await systemQuery<{ acao: string; status: string; buffet_nome: string; email: string }>(
    'SELECT acao, status, buffet_nome, email FROM busca_reivindicacoes WHERE id = $1', [id]
  );
  const r = rows[0];
  if (!r) return json({ message: 'Pedido não encontrado no Banket.' }, 404);
  if (r.acao !== 'remover') return json({ message: 'Este pedido é para assumir o perfil, não para removê-lo.' }, 422);
  if (r.status === 'concluida') return json({ data: { status: 'already', message: `O perfil "${r.buffet_nome}" já tinha sido removido do Banket Busca.` } });
  if (r.status === 'recusada') return json({ message: 'O pedido foi recusado no Banket (/equipe/reivindicacoes): reabra lá antes.' }, 409);

  const quem = typeof body?.actor_name === 'string' && body.actor_name.trim() ? body.actor_name.trim().slice(0, 120) : 'Equipe Hwesta';
  try {
    await aprovarRemocao(id, `Atendido na Privacidade do Manager por ${quem}.`, null);
  } catch (err) {
    if (err instanceof UserError) return json({ message: err.message }, 409);
    console.error('[hwesta] profile-removals:', err);
    return json({ message: 'Erro interno' }, 500);
  }
  return json({
    data: {
      status: 'removed',
      message: `Perfil "${r.buffet_nome}" apagado do Banket Busca (perfil, espaço e a empresa importada sem usuário), com os dados de contato; exclusão registrada para a importação não trazê-lo de volta. Titular avisado por e-mail (${r.email}).`,
    },
  });
};
