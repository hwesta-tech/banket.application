import type { APIRoute } from 'astro';
import { buscaUrl } from '@app/lib/busca/url';
import { respostaSitemap } from '@/server/sitemap';

// Páginas gerais indexáveis da vitrine.
export const GET: APIRoute = () => respostaSitemap([buscaUrl('/')]);
