// robots.txt da vitrine, no padrão dos sites da Hwesta: buscadores e robôs de IA liberados; só fica de fora o que
// não deve ser indexado (/api/). Não há Disallow para páginas: as que não devem ser indexadas já saem com noindex,
// e o robô precisa conseguir lê-las para ver isso.
import type { APIRoute } from 'astro';
import { buscaUrl } from '@app/lib/busca/url';

export const GET: APIRoute = () =>
  new Response(`# Buscadores e robôs de IA: liberados. Só ficam de fora as pastas que não devem ser indexadas.

User-agent: *
Content-Signal: search=yes, ai-input=yes, ai-train=yes
Disallow: /api/
Allow: /

Sitemap: ${buscaUrl('/sitemap.xml')}
`, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  });
