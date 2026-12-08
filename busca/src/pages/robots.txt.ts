// robots.txt da vitrine: tudo aberto (as páginas que não devem ser indexadas já saem com noindex) e o endereço do
// sitemap. O Cloudflare acrescenta o bloco gerenciado dele por cima deste.
import type { APIRoute } from 'astro';
import { buscaUrl } from '@app/lib/busca/url';

export const GET: APIRoute = () =>
  new Response(`User-agent: *\nAllow: /\n\nSitemap: ${buscaUrl('/sitemap.xml')}\n`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
