// Chamadas internas do app da vitrine (../busca, contêiner banket-busca) para o SaaS, pela rede do compose.
// Duas barreiras: a chave BUSCA_INTERNO_KEY (Bearer) e a origem — o Nginx sempre envia X-Real-IP, então uma
// requisição com esse cabeçalho veio da internet e é recusada mesmo com a chave certa.
import { timingSafeEqual } from 'node:crypto';

function env(name: string): string | undefined {
  return process.env[name] ?? (import.meta.env as Record<string, string | undefined>)[name];
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function igual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/** Response de erro se a chamada não vier do app da vitrine; null se estiver autorizada. */
export function exigirInterno(request: Request): Response | null {
  const chave = env('BUSCA_INTERNO_KEY');
  if (!chave || chave.length < 32) return json({ erro: 'Chamadas internas desligadas (BUSCA_INTERNO_KEY)' }, 503);
  if (request.headers.has('x-real-ip') || request.headers.has('x-forwarded-for')) return json({ erro: 'Não encontrado' }, 404);
  const auth = request.headers.get('authorization') ?? '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token || !igual(token, chave)) return json({ erro: 'Não autorizado' }, 401);
  return null;
}

export const respostaInterna = json;
