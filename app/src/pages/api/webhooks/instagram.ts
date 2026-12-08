// Webhook do Instagram (Meta, API do Instagram com login do Instagram). GET: verificação no painel da
// Meta (hub.verify_token = INSTAGRAM_VERIFY_TOKEN, devolve hub.challenge). POST: eventos das contas dos buffets que
// conectaram o Instagram (Direct, comentários), autenticados pela assinatura X-Hub-Signature-256 com
// INSTAGRAM_APP_SECRET (chave da app de Instagram) ou INSTAGRAM_META_APP_SECRET (chave da app da Meta): a Meta
// assina com uma delas conforme o produto, então as duas são aceitas. Rota pública no middleware (/api/webhooks/*).
// Guarda cada evento em instagram_events (idempotente pelo id da mensagem ou do evento) e, depois de responder, leva o
// Direct ao Inbox (server/inbox/instagram.ts); o que falhar o agendador reprocessa. Sempre 200 para evento válido,
// senão a Meta reenvia e acaba desativando o webhook.
import type { APIRoute } from 'astro';
import { createHash } from 'node:crypto';
import { systemQuery } from '../../../lib/db';
import { assinaturaWebhookValida } from '../../../lib/whatsapp';
import { processarPendentesInstagram } from '../../../server/inbox/instagram';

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
  messaging?: { message?: { mid?: string }; read?: { mid?: string }; reaction?: { mid?: string }; postback?: { mid?: string }; timestamp?: number }[];
  changes?: { field?: string; value?: { id?: string } }[];
}

/** Id estável de cada item: mid da mensagem, id do comentário ou, sem eles, o hash do item. */
function idDoItem(conta: string, tipo: string, item: unknown, mid?: string): string {
  const base = mid ?? createHash('sha256').update(JSON.stringify(item)).digest('hex').slice(0, 40);
  return `${conta}:${tipo}:${base}`.slice(0, 200);
}

let assinadoPor: string | null = null;

async function gravar(id: string, payload: unknown, novos: string[]): Promise<void> {
  const r = await systemQuery('INSERT INTO instagram_events (id, payload) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id', [id, JSON.stringify(payload)]);
  if (r.rowCount) novos.push(id);
}

export const POST: APIRoute = async ({ request }) => {
  const segredos = [env('INSTAGRAM_APP_SECRET'), env('INSTAGRAM_META_APP_SECRET')].filter((s): s is string => !!s?.trim());
  if (!segredos.length) return new Response('Webhook não configurado.', { status: 503 });
  const corpo = await request.text();
  if (corpo.length > LIMITE_CORPO) return new Response('Corpo grande demais.', { status: 413 });
  const assinatura = request.headers.get('x-hub-signature-256');
  const segredo = segredos.findIndex((s) => assinaturaWebhookValida(corpo, assinatura, s.trim()));
  if (segredo < 0) return new Response('Assinatura inválida.', { status: 401 });
  // Diagnóstico (temporário): qual chave a Meta usa para assinar; depois fica só a certa
  if (!assinadoPor) {
    assinadoPor = segredo === 0 ? 'INSTAGRAM_APP_SECRET' : 'INSTAGRAM_META_APP_SECRET';
    console.log(`[instagram] webhook assinado com ${assinadoPor}`);
  }
  let payload: { object?: string; entry?: EntradaMeta[] };
  try {
    payload = JSON.parse(corpo);
  } catch {
    return new Response('JSON inválido.', { status: 400 });
  }
  const novos: string[] = [];
  for (const e of payload.entry ?? []) {
    const conta = String(e.id ?? '?');
    for (const m of e.messaging ?? []) {
      const tipo = m.message ? 'message' : m.read ? 'read' : m.reaction ? 'reaction' : m.postback ? 'postback' : 'messaging';
      // Postback: o mid pode ser o da mensagem do botão (o mesmo em vários toques), então entra o horário do toque
      const mid = m.postback ? (m.postback.mid ? `${m.postback.mid}:${m.timestamp ?? ''}` : undefined) : (m.message?.mid ?? m.read?.mid ?? m.reaction?.mid);
      const id = idDoItem(conta, tipo, m, mid);
      await gravar(id, { conta, time: e.time, ...m }, novos);
    }
    for (const c of e.changes ?? []) {
      const id = idDoItem(conta, c.field ?? 'change', c, c.value?.id);
      await gravar(id, { conta, time: e.time, ...c }, novos);
    }
  }
  // Fora da resposta: a Meta espera o 200 rápido; erro aqui fica pendente para o agendador
  if (novos.length) {
    void processarPendentesInstagram(novos).catch((err) => console.error('[instagram] processamento:', err instanceof Error ? err.message : err));
  }
  return new Response(null, { status: 200 });
};
