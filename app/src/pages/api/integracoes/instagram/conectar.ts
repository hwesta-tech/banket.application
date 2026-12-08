// GET /api/integracoes/instagram/conectar — inicia o login do Instagram (owner/admin, Configurações › Integrações).
// O nonce vai num cookie restrito a /api/integracoes/instagram e dentro do state assinado (lib/instagram.ts).
import type { APIRoute } from 'astro';
import crypto from 'node:crypto';
import { isAdmin } from '../../../../lib/auth';
import { setFlash } from '../../../../lib/flash';
import { assinarEstadoInstagram, instagramConfigurado, urlAutorizacaoInstagram } from '../../../../lib/instagram';
import { podeUsarEm } from '../../../../lib/planos/gating';

export const prerender = false;
export const NONCE_INSTAGRAM = 'banket_instagram_nonce';
const VOLTAR = '/configuracoes/integracoes';

export const GET: APIRoute = async ({ cookies, locals, redirect }) => {
  if (!isAdmin(locals.user)) return redirect('/dashboard');
  if (!podeUsarEm(locals.plano, 'configuracoes')) return redirect('/configuracoes/empresa?bloqueado=configuracoes');
  if (!instagramConfigurado()) {
    setFlash(cookies, 'error', 'A conexão com o Instagram ainda não está configurada neste servidor.');
    return redirect(VOLTAR);
  }
  const nonce = crypto.randomBytes(16).toString('base64url');
  cookies.set(NONCE_INSTAGRAM, nonce, { path: '/api/integracoes/instagram', httpOnly: true, secure: import.meta.env.PROD, sameSite: 'lax', maxAge: 600 });
  const state = await assinarEstadoInstagram({ tenantId: locals.user.tenantId, usuarioId: locals.user.id, nonce });
  return redirect(urlAutorizacaoInstagram(state));
};
