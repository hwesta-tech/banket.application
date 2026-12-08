import type { APIRoute } from 'astro';
import { buscaUrl } from '@app/lib/busca/url';
import { caminhosPerfisPublicados } from '@/server/locais';
import { respostaSitemap } from '@/server/sitemap';

// As URLs de perfil existentes permanecem iguais, sem barra final ou parâmetros adicionais.
export const GET: APIRoute = async () => respostaSitemap((await caminhosPerfisPublicados()).map(buscaUrl));
