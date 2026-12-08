// Prévia do perfil do Banket Busca ainda não publicado. A vitrine roda em outro app (../busca), sem sessão: o SaaS
// confere quem está logado e gera um link assinado e curto; a vitrine só confere a assinatura. A chave é
// BUSCA_INTERNO_KEY, conhecida pelos dois. Puro (node:crypto), usado pelos dois apps.
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Validade do link de prévia. */
export const VALIDADE_PREVIA_MS = 10 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assinatura = (tenantId: string, expira: number, chave: string) =>
  createHmac('sha256', chave).update(`previa:${tenantId}:${expira}`).digest('base64url');

/** Token "<tenant>.<expira em ms>.<assinatura>" para ?previa=; null sem chave configurada. */
export function assinarPrevia(tenantId: string, chave: string | undefined, agora = Date.now()): string | null {
  if (!chave || chave.length < 32 || !UUID.test(tenantId)) return null;
  const expira = agora + VALIDADE_PREVIA_MS;
  return `${tenantId}.${expira}.${assinatura(tenantId, expira, chave)}`;
}

/** Empresa dona da prévia se o token for válido e não tiver vencido; senão null. */
export function lerPrevia(token: string | null | undefined, chave: string | undefined, agora = Date.now()): string | null {
  if (!token || !chave || chave.length < 32) return null;
  const [tenantId, expiraTxt, assinado, ...resto] = token.split('.');
  const expira = Number(expiraTxt);
  if (resto.length || !UUID.test(tenantId ?? '') || !Number.isSafeInteger(expira) || expira < agora || !assinado) return null;
  const esperado = Buffer.from(assinatura(tenantId, expira, chave));
  const recebido = Buffer.from(assinado);
  return esperado.length === recebido.length && timingSafeEqual(esperado, recebido) ? tenantId.toLowerCase() : null;
}
