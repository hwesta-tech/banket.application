// GET /api/integracoes/instagram/callback — retorno do login do Instagram (URL registrada no painel da Meta).
// Confere o state assinado contra o nonce do cookie e a sessão atual (mesma empresa e mesmo usuário), troca o code
// pelo token de longa duração e grava a conta (server/instagram.ts). Sempre volta para Configurações › Integrações.
import type { APIRoute } from 'astro';
import { isAdmin } from '../../../../lib/auth';
import { setFlash } from '../../../../lib/flash';
import { userMessage } from '../../../../lib/forms';
import { ErroInstagram, verificarEstadoInstagram } from '../../../../lib/instagram';
import { conectarInstagram } from '../../../../server/instagram';
import { NONCE_INSTAGRAM } from './conectar';

export const prerender = false;
const VOLTAR = '/configuracoes/integracoes';

export const GET: APIRoute = async ({ url, cookies, locals, redirect }) => {
  const estado = await verificarEstadoInstagram(url.searchParams.get('state'));
  const nonce = cookies.get(NONCE_INSTAGRAM)?.value;
  cookies.delete(NONCE_INSTAGRAM, { path: '/api/integracoes/instagram' });

  const user = locals.user;
  if (!estado || !nonce || nonce !== estado.nonce || !user || estado.tenantId !== user.tenantId || estado.usuarioId !== user.id || !isAdmin(user)) {
    setFlash(cookies, 'error', 'Não foi possível validar o retorno do Instagram. Tente conectar de novo.');
    return redirect(VOLTAR);
  }
  const code = url.searchParams.get('code');
  if (!code) {
    const motivo = url.searchParams.get('error_reason') ?? url.searchParams.get('error');
    setFlash(cookies, 'error', motivo === 'user_denied' || motivo === 'access_denied' ? 'Conexão com o Instagram cancelada.' : 'O Instagram não autorizou a conexão. Tente de novo.');
    return redirect(VOLTAR);
  }
  try {
    const r = await conectarInstagram(user.tenantId, user.id, code);
    const conta = r.username ? `@${r.username}` : 'A conta';
    setFlash(cookies, r.webhook ? 'success' : 'error', r.webhook
      ? `${conta} foi conectada ao Banket.`
      : `${conta} foi conectada, mas o Instagram não confirmou o recebimento das mensagens. Tente conectar de novo em alguns minutos.`);
  } catch (err) {
    console.error('[instagram] callback', err);
    setFlash(cookies, 'error', err instanceof ErroInstagram ? `O Instagram recusou a conexão: ${err.message}` : userMessage(err, 'Não foi possível conectar o Instagram. Tente de novo.'));
  }
  return redirect(VOLTAR);
};
