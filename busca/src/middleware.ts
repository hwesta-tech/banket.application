// Banket Busca (busca.banket.com.br): só a vitrine pública mora aqui. O que é do sistema (área do buffet, login,
// cadastro, termos) fica em app.banket.com.br: links antigos para essas rotas neste host seguem para lá.
import { defineMiddleware } from 'astro:middleware';
import { appUrl } from '@app/lib/mail';
import { aplicarCsp } from '@app/lib/csp';

// Rotas do SaaS que já responderam neste host (até 12/2026 os dois eram o mesmo app, separados pelo middleware)
const DO_APP = ['/busca', '/auth', '/dashboard', '/termos', '/privacidade', '/f', '/p', '/equipe', '/uploads', '/ajuda', '/configuracoes'];
const casa = (pathname: string, prefixo: string) => pathname === prefixo || pathname.startsWith(`${prefixo}/`);

const CABECALHOS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Frame-Options': 'SAMEORIGIN',
  ...(import.meta.env.PROD ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
};

function comCabecalhos(response: Response): Response {
  // Content-Security-Policy das páginas HTML (@app/lib/csp): travas sempre; a política de scripts relata ou bloqueia
  try {
    for (const [k, v] of Object.entries(CABECALHOS)) if (!response.headers.has(k)) response.headers.set(k, v);
    aplicarCsp(response.headers, 'banket-busca');
    return response;
  } catch {
    // Headers imutáveis (ex.: Response.redirect): copia a resposta
    const copia = new Response(response.body, response);
    for (const [k, v] of Object.entries(CABECALHOS)) copia.headers.set(k, v);
    aplicarCsp(copia.headers, 'banket-busca');
    return copia;
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname, search } = context.url;
  // Endereço da época em que a vitrine ficava sob /vitrine: 301 para a forma limpa
  if (casa(pathname, '/vitrine')) {
    return comCabecalhos(context.redirect(`${pathname.replace(/^\/vitrine/, '') || '/'}${search}`, 301));
  }
  if (DO_APP.some((p) => casa(pathname, p))) return comCabecalhos(context.redirect(appUrl(`${pathname}${search}`), 302));
  return comCabecalhos(await next());
});
