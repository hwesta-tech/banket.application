import type { APIRoute } from 'astro';
import { buscaUrl } from '@app/lib/busca/url';
import { paginasIndexaveis } from '@/server/locais';
import { respostaSitemap } from '@/server/sitemap';

// Páginas de categoria indexáveis (hub, cidade e bairro com ao menos um buffet publicado).
export const GET: APIRoute = async () => respostaSitemap((await paginasIndexaveis()).categorias.map((p) => buscaUrl(p.caminho)));
