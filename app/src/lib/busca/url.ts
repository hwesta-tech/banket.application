// Endereços do Banket Busca. A vitrine pública é um app à parte (../../../busca) e responde em BUSCA_URL
// (https://busca.banket.com.br); em dev, sem BUSCA_URL, ela roda em http://localhost:4322 (npm run dev em busca/).
// Módulo puro, usado pelos dois apps.
import { appUrl } from '../mail';

function env(name: string): string | undefined {
  return process.env[name] ?? (import.meta.env as Record<string, string | undefined>)[name];
}

const VITRINE_DEV = 'http://localhost:4322';

/** URL absoluta de uma página da vitrine. */
export function buscaUrl(path = '/'): string {
  const base = env('BUSCA_URL')?.replace(/\/$/, '') || VITRINE_DEV;
  const p = path.startsWith('/') ? path : `/${path}`;
  return p === '/' ? base : `${base}${p}`;
}

/** Caminho de uma página da vitrine dentro da própria vitrine (sem host). */
export function caminhoVitrine(path = '/'): string {
  return path.startsWith('/') ? path : `/${path}`;
}

/**
 * Página da área do buffet / autenticação: sempre no app (app.banket.com.br, menu Banket Busca).
 * Ex.: urlArea('/auth/cadastro?plano=busca').
 */
export function urlArea(path: string): string {
  return appUrl(path);
}

/** Arquivo da imagem padrão dos buffets (public/thumb-buffet.webp); é o `path` gravado nas fotos de demonstração. */
export const ARQUIVO_FOTO_PADRAO = '/thumb-buffet.webp';
/**
 * URL da imagem padrão (card, perfil e og:image dos buffets sem foto própria). O `?v=` muda quando a imagem é
 * trocada, para o navegador e o Cloudflare (cache de 4 h) buscarem a nova: use os 8 primeiros caracteres do md5sum.
 */
export const FOTO_PADRAO = `${ARQUIVO_FOTO_PADRAO}?v=c376cf5c`;

/** URL pública de uma foto ou logo do perfil: estáticos (seed) começam com "/"; o resto vem do storage. */
export function urlMidia(tenantId: string, path: string | null | undefined): string | null {
  if (!path) return null;
  if (path === ARQUIVO_FOTO_PADRAO) return FOTO_PADRAO;
  if (path.startsWith('/')) return path;
  return `/busca-media/${tenantId}/${path}`;
}
