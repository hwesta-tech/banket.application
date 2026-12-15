// Cloudflare Turnstile no cadastro público. Padrão dos quatro sistemas (Banket, Yosp, Artabri, Embarke) desde
// 15/12/2026. Motivo: a sondagem de 14-15/12/2026 criou contas em série por script; o limite por IP não segura
// quem troca de IP.
//
// Fluxo: a tela de cadastro mostra o widget (ação "signup"), que põe o token no campo `cf-turnstile-response`
// do formulário; aqui o token é conferido na Cloudflare (siteverify) com a chave secreta do widget "Banket".
// Cada token vale uma vez e por 5 minutos. Só roda no servidor.
//
// Sem TURNSTILE_SITE_KEY e TURNSTILE_SECRET_KEY no ambiente, não mostra o widget nem verifica (permite publicar
// o código antes de criar o widget). Cloudflare fora do ar, lenta ou recusando a nossa chave → recusa o
// cadastro (`indisponivel`): deixar passar abria uma porta para quem conseguisse provocar o erro, e a equipe é
// avisada pelo Manager (lib/hwesta/cadastro.ts).
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5_000;
const TOKEN_MAX = 2048;
/** Nome do campo que o widget acrescenta ao formulário. */
export const CAMPO_TURNSTILE = 'cf-turnstile-response';
// O widget só emite token nos domínios cadastrados nele; a conferência aqui é a segunda tranca.
const DOMINIOS = ['banket.com.br'];
// Erros que são nossos ou da Cloudflare, não de quem tentou o cadastro.
const ERROS_DO_SERVICO = new Set(['missing-input-secret', 'invalid-input-secret', 'bad-request', 'internal-error']);

export interface ResultadoCaptcha {
  ok: boolean;
  /** Código da recusa (missing_token, invalid-input-response, timeout-or-duplicate, action:…, hostname:…). */
  motivo?: string;
  /** A recusa é por falha do serviço ou da nossa configuração, não de quem tentou. */
  indisponivel?: boolean;
}

const env = (nome: string): string =>
  (process.env[nome] ?? (import.meta.env as Record<string, string | undefined>)[nome] ?? '').trim();

/** Chave de site (pública) para o widget; vazia quando o captcha está desligado. */
export const chaveDeSiteTurnstile = (): string => (turnstileAtivo() ? env('TURNSTILE_SITE_KEY') : '');
export const turnstileAtivo = (): boolean => Boolean(env('TURNSTILE_SITE_KEY') && env('TURNSTILE_SECRET_KEY'));

const dominioAceito = (host: string) => DOMINIOS.some((d) => host === d || host.endsWith(`.${d}`));

export async function verificarTurnstile(d: { token: unknown; ip?: string | null; acao?: string }): Promise<ResultadoCaptcha> {
  if (!turnstileAtivo()) return { ok: true };
  const token = typeof d.token === 'string' ? d.token : '';
  if (!token) return { ok: false, motivo: 'missing_token' };
  if (token.length > TOKEN_MAX) return { ok: false, motivo: 'invalid-input-response' };

  let r: { success?: unknown; 'error-codes'?: unknown; hostname?: unknown; action?: unknown; metadata?: { result_with_testing_key?: boolean } } | null;
  try {
    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: env('TURNSTILE_SECRET_KEY'),
        response: token,
        remoteip: d.ip && d.ip !== 'desconhecido' ? d.ip : undefined,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // A Cloudflare responde JSON também nos erros (chave secreta errada vem com HTTP 400).
    r = await res.json().catch(() => null);
    if (!r || typeof r.success !== 'boolean') {
      console.error('[turnstile] siteverify HTTP', res.status);
      return { ok: false, motivo: `api_error:${res.status}`, indisponivel: true };
    }
  } catch (err) {
    console.warn('[turnstile] indisponível:', err instanceof Error ? err.message : err);
    return { ok: false, motivo: 'unavailable', indisponivel: true };
  }

  if (!r.success) {
    const codigos = Array.isArray(r['error-codes']) ? r['error-codes'].map(String) : [];
    const doServico = codigos.find((c) => ERROS_DO_SERVICO.has(c));
    if (doServico) {
      console.error('[turnstile] siteverify recusou a chamada:', doServico);
      return { ok: false, motivo: `api_error:${doServico}`, indisponivel: true };
    }
    // invalid-input-response (token forjado ou de outro widget), timeout-or-duplicate (vencido ou já usado).
    return { ok: false, motivo: codigos[0] ?? 'refused' };
  }
  // Chaves de teste da Cloudflare (desenvolvimento) respondem com hostname "example.com" e sem ação.
  if (r.metadata?.result_with_testing_key) return { ok: true };
  const acao = d.acao ?? 'signup';
  if (r.action !== acao) return { ok: false, motivo: `action:${typeof r.action === 'string' && r.action ? r.action : '-'}` };
  const host = typeof r.hostname === 'string' ? r.hostname : '';
  if (!dominioAceito(host)) return { ok: false, motivo: `hostname:${host || '-'}` };
  return { ok: true };
}
