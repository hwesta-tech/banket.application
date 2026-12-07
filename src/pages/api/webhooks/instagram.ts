// Webhook do Instagram (Meta, API do Instagram com login do Instagram). GET: verificação no painel da
// Meta (hub.verify_token = INSTAGRAM_VERIFY_TOKEN, devolve hub.challenge). POST: eventos das contas dos buffets que
// conectaram o Instagram (Direct, comentários), autenticados pela assinatura X-Hub-Signature-256 com
// INSTAGRAM_APP_SECRET (chave da app de Instagram) ou INSTAGRAM_META_APP_SECRET (chave da app da Meta): a Meta
// assina com uma delas conforme o produto, então as duas são aceitas. Rota pública no middleware (/api/webhooks/*).
// Por enquanto só guarda cada evento em instagram_events (idempotente pelo id da mensagem ou do evento); a entrada no
// Inbox das negociações vem depois. Sempre 200 para evento válido, senão a Meta reenvia e acaba desativando o webhook.
import type { APIRoute } from 'astro';
import { createHash } from 'node:crypto';
import { systemQuery } from '../../../lib/db';
import { assinaturaWebhookValida } from '../../../lib/whatsapp';

export const prerender = false;

const LIMITE_CORPO = 1024 * 1024;
const env = (nome: string) => process.env[nome] ?? (import.meta.env as Record<string, string | undefined>)[nome];

export const GET: APIRoute = async ({ url }) => {
  const token = env('INSTAGRAM_VERIFY_TOKEN');
  const p = url.searchParams;
  if (token && p.get('hub.mode') === 'subscribe' && p.get('hub.verify_token') === token) {
    return new Response(p.get('hub.challenge') ?? '', { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }
  return new Response('Forbidden', { status: 403 });
};

interface EntradaMeta {
  id?: string;
  time?: number;
  messaging?: { message?: { mid?: string }; read?: { mid?: string }; reaction?: { mid?: string } }[];
  changes?: { field?: string; value?: { id?: string } }[];
}

/** Id estável de cada item: mid da mensagem, id do comentário ou, sem eles, o hash do item. */
function idDoItem(conta: string, tipo: string, item: unknown, mid?: string): string {
  const base = mid ?? createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 40);
  return `${conta}:${tipo}:${base}`.slice(0, 200);
}

export const POST: APIRoute = async ({ request }) => {
  const segredos = [env('INSTAGRAM_APP_SECRET'), env('INSTAGRAM_META_APP_SECRET')].filter((s): s is string => !!s?.trim());
  if (!segredos.length) return new Response('Webhook não configurado.', { status: 503 });
  const corpo = await request.text();
  if (corpo.length > LIMITE_CORPO) return new Response('Corpo grande demais.', { status: 413 });
  const assinatura = request.headers.get('x-hub-signature-256');
  if (!segredos.some((s) => assinaturaWebhookValida(corpo, assinatura, s.trim()))) {
    return new Response('Assinatura inválida.', { status: 401 });
  }
  let payload: { object?: string; entry?: EntradaMeta[] };
  try {
    payload = JSON.parse(corpo);
  } catch {
    return new Response('JSON inválido.', { status: 400 });
  }
  for (const e of payload.entry ?? []) {
    const conta = String(e.id ?? '?');
    for (const m of e.messaging ?? []) {
      const tipo = m.message ? 'message' : m.read ? 'read' : m.reaction ? 'reaction' : 'messaging';
      const id = idDoItem(conta, tipo, m, m.message?.mid ?? m.read?.mid ?? m.reaction?.mid);
      await systemQuery('INSERT INTO instagram_events (id, payload) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, JSON.stringify({ conta, time: e.time, ...m })]);
    }
    for (const c of e.changes ?? []) {
      const id = idDoItem(conta, c.field ?? 'change', c, c.value?.id);
      await systemQuery('INSERT INTO instagram_events (id, payload) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, JSON.stringify({ conta, time: e.time, ...c })]);
    }
  }
  return new Response(null, { status: 200 });
};
