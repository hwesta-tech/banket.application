// Chamadas da vitrine para o SaaS pela rede do compose (SAAS_URL, ex.: http://banket_saas:4321), com a chave
// BUSCA_INTERNO_KEY. O SaaS recusa essas rotas quando a requisição chega pelo Nginx (ver app/src/lib/interno.ts).
function env(name: string): string | undefined {
  return process.env[name] ?? (import.meta.env as Record<string, string | undefined>)[name];
}

export const chaveInterna = (): string | undefined => env('BUSCA_INTERNO_KEY');

export type RespostaSaas = { ok: true } | { ok: false; erro: string };

const FALHA = 'Não foi possível enviar agora. Tente de novo em alguns minutos.';

/** POST JSON em /api/interno/<caminho>. Nunca lança: falha de rede vira mensagem para a pessoa. */
export async function chamarSaas(caminho: string, corpo: Record<string, unknown>): Promise<RespostaSaas> {
  const base = env('SAAS_URL')?.replace(/\/$/, '');
  const chave = chaveInterna();
  if (!base || !chave) {
    console.error('[busca] SAAS_URL ou BUSCA_INTERNO_KEY ausente: pedido não enviado');
    return { ok: false, erro: FALHA };
  }
  try {
    const r = await fetch(`${base}/api/interno/${caminho}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(corpo),
      signal: AbortSignal.timeout(20_000),
    });
    const dados = (await r.json().catch(() => ({}))) as { erro?: string };
    if (r.ok) return { ok: true };
    if (r.status !== 400) console.error(`[busca] SaaS respondeu ${r.status} em ${caminho}`);
    return { ok: false, erro: r.status === 400 && dados.erro ? dados.erro : FALHA };
  } catch (e) {
    console.error('[busca] SaaS fora do ar:', e instanceof Error ? e.message : e);
    return { ok: false, erro: FALHA };
  }
}
