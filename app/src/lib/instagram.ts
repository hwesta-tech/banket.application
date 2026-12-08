// Instagram (Business Login for Instagram), só com fetch: autorização, troca do code, token de longa duração (60 dias)
// e renovação, perfil da conta e inscrição no webhook. Sem Página do Facebook nem Login do Facebook.
// Configuração: INSTAGRAM_APP_ID e INSTAGRAM_APP_SECRET (ID e chave secreta da APP DE INSTAGRAM, que são diferentes
// dos da app da Meta) e a URL de redirecionamento registrada no painel: APP_URL + /api/integracoes/instagram/callback.
import { SignJWT, jwtVerify } from 'jose';
import { appUrl } from './mail';

function env(nome: string): string | undefined {
  const v = process.env[nome] ?? (import.meta.env as Record<string, string | undefined>)[nome];
  return v?.trim() || undefined;
}

export const ESCOPOS_INSTAGRAM = ['instagram_business_basic', 'instagram_business_manage_messages'];
const GRAPH = 'https://graph.instagram.com';
const versao = () => env('INSTAGRAM_API_VERSION') ?? 'v23.0';

export const instagramConfigurado = () => Boolean(env('INSTAGRAM_APP_ID') && env('INSTAGRAM_APP_SECRET'));
export const redirectUriInstagram = () => appUrl('/api/integracoes/instagram/callback');

function credenciais(): { appId: string; segredo: string } {
  const appId = env('INSTAGRAM_APP_ID');
  const segredo = env('INSTAGRAM_APP_SECRET');
  if (!appId || !segredo) throw new Error('Instagram não configurado (INSTAGRAM_APP_ID / INSTAGRAM_APP_SECRET).');
  return { appId, segredo };
}

// ---------------------------------------------------------------------------
// State assinado (10 min): empresa, usuário e um nonce que também vai num cookie (só o navegador que iniciou o fluxo
// conclui a conexão).
// ---------------------------------------------------------------------------
export interface EstadoInstagram {
  tenantId: string;
  usuarioId: string;
  nonce: string;
}

function segredoEstado(): Uint8Array {
  const s = env('JWT_SECRET');
  if (!s) throw new Error('JWT_SECRET ausente');
  return new TextEncoder().encode(`instagram-oauth:${s}`);
}

export async function assinarEstadoInstagram(e: EstadoInstagram): Promise<string> {
  return new SignJWT({ ...e, purpose: 'instagram_oauth' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('10m').sign(segredoEstado());
}

export async function verificarEstadoInstagram(token: string | null): Promise<EstadoInstagram | null> {
  if (!token) return null;
  try {
    const { payload: p } = await jwtVerify(token, segredoEstado());
    if (p.purpose !== 'instagram_oauth' || typeof p.tenantId !== 'string' || typeof p.usuarioId !== 'string' || typeof p.nonce !== 'string') return null;
    return { tenantId: p.tenantId, usuarioId: p.usuarioId, nonce: p.nonce };
  } catch {
    return null;
  }
}

export function urlAutorizacaoInstagram(state: string): string {
  const { appId } = credenciais();
  const p = new URLSearchParams({
    enable_fb_login: '0',
    force_reauth: 'true',
    client_id: appId,
    redirect_uri: redirectUriInstagram(),
    response_type: 'code',
    scope: ESCOPOS_INSTAGRAM.join(','),
    state,
  });
  return `https://www.instagram.com/oauth/authorize?${p}`;
}

// ---------------------------------------------------------------------------
// Chamadas à API
// ---------------------------------------------------------------------------
export class ErroInstagram extends Error {
  constructor(mensagem: string, readonly status?: number, readonly codigo?: number) {
    super(mensagem);
  }
}

async function lerResposta<T>(r: Response): Promise<T> {
  const corpo = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok || corpo.error) {
    const e = corpo.error ?? corpo;
    const msg = (typeof e === 'object' ? e.message ?? e.error_message : null) ?? corpo.error_message ?? `HTTP ${r.status}`;
    throw new ErroInstagram(String(msg).slice(0, 300), r.status, typeof e === 'object' ? e.code : undefined);
  }
  return corpo as T;
}

const comPrazo = () => AbortSignal.timeout(15_000);

/** Troca o code do callback pelo token de curta duração (1 h). */
export async function trocarCodigoInstagram(code: string): Promise<{ token: string; userId: string; escopos: string[] }> {
  const { appId, segredo } = credenciais();
  const corpo = new URLSearchParams({ client_id: appId, client_secret: segredo, grant_type: 'authorization_code', redirect_uri: redirectUriInstagram(), code: code.replace(/#_$/, '') });
  const r = await fetch('https://api.instagram.com/oauth/access_token', { method: 'POST', body: corpo, signal: comPrazo() });
  const j = await lerResposta<{ access_token?: string; user_id?: number | string; permissions?: string[] | string; data?: { access_token: string; user_id: number | string; permissions?: string }[] }>(r);
  const d = j.data?.[0] ?? j;
  if (!d.access_token) throw new ErroInstagram('O Instagram não devolveu o token de acesso.');
  const escopos = Array.isArray(d.permissions) ? d.permissions : String(d.permissions ?? '').split(',').filter(Boolean);
  return { token: d.access_token, userId: String(d.user_id ?? ''), escopos };
}

/** Token de curta duração → longa duração (60 dias). */
export async function tokenLongaDuracao(tokenCurto: string): Promise<{ token: string; expiraEm: Date }> {
  const { segredo } = credenciais();
  const p = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: segredo, access_token: tokenCurto });
  const j = await lerResposta<{ access_token: string; expires_in: number }>(await fetch(`${GRAPH}/access_token?${p}`, { signal: comPrazo() }));
  return { token: j.access_token, expiraEm: new Date(Date.now() + (j.expires_in ?? 60 * 86400) * 1000) };
}

/** Renova um token de longa duração (precisa ter mais de 24 h e ainda não ter vencido). */
export async function renovarTokenInstagram(token: string): Promise<{ token: string; expiraEm: Date }> {
  const p = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token });
  const j = await lerResposta<{ access_token: string; expires_in: number }>(await fetch(`${GRAPH}/refresh_access_token?${p}`, { signal: comPrazo() }));
  return { token: j.access_token, expiraEm: new Date(Date.now() + (j.expires_in ?? 60 * 86400) * 1000) };
}

export interface PerfilInstagram {
  user_id: string;
  username: string | null;
  name: string | null;
  profile_picture_url: string | null;
}

export async function perfilInstagram(token: string): Promise<PerfilInstagram> {
  const p = new URLSearchParams({ fields: 'user_id,username,name,profile_picture_url', access_token: token });
  const j = await lerResposta<Record<string, unknown>>(await fetch(`${GRAPH}/${versao()}/me?${p}`, { signal: comPrazo() }));
  const s = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : null);
  const userId = s(j.user_id) ?? s(j.id);
  if (!userId) throw new ErroInstagram('O Instagram não devolveu o id da conta.');
  return { user_id: userId, username: s(j.username), name: s(j.name), profile_picture_url: s(j.profile_picture_url) };
}

/** Campos do webhook por conta: mensagens do Direct e toques nos botões do button template (postbacks). */
export const CAMPOS_WEBHOOK = 'messages,messaging_postbacks';

/** Inscreve a conta no webhook da app (idempotente). */
export async function inscreverWebhook(token: string): Promise<void> {
  const p = new URLSearchParams({ subscribed_fields: CAMPOS_WEBHOOK, access_token: token });
  await lerResposta(await fetch(`${GRAPH}/${versao()}/me/subscribed_apps?${p}`, { method: 'POST', signal: comPrazo() }));
}

/** Remove a inscrição (melhor esforço, ao desconectar). */
export async function cancelarWebhook(token: string): Promise<void> {
  const p = new URLSearchParams({ access_token: token });
  await lerResposta(await fetch(`${GRAPH}/${versao()}/me/subscribed_apps?${p}`, { method: 'DELETE', signal: comPrazo() }));
}

// ---------------------------------------------------------------------------
// Direct: perfil de quem escreveu e envio de mensagem (Send API)
// ---------------------------------------------------------------------------
/** Janelas da Meta: resposta livre até 24 h da última mensagem do cliente; com a tag HUMAN_AGENT, até 7 dias. */
export const JANELA_PADRAO_MS = 24 * 3600_000;
export const JANELA_HUMANA_MS = 7 * 24 * 3600_000;
export const LIMITE_TEXTO_INSTAGRAM = 1000;

export type JanelaInstagram = 'aberta' | 'humana' | 'fechada';

/** Situação da janela de resposta a partir da última mensagem do cliente (função pura). */
export function janelaInstagram(ultimaEntrada: Date | string | null, agora = Date.now()): JanelaInstagram {
  if (!ultimaEntrada) return 'fechada';
  const passou = agora - new Date(ultimaEntrada).getTime();
  if (passou <= JANELA_PADRAO_MS) return 'aberta';
  if (passou <= JANELA_HUMANA_MS) return 'humana';
  return 'fechada';
}

export interface ContatoInstagram {
  username: string | null;
  nome: string | null;
  foto_url: string | null;
}

/** Nome, @ e foto de quem mandou Direct (IGSID). Só funciona para quem já escreveu para a conta. */
export async function perfilContatoInstagram(token: string, igsid: string): Promise<ContatoInstagram> {
  if (!/^\d{1,40}$/.test(igsid)) throw new ErroInstagram('Id do contato inválido.');
  const p = new URLSearchParams({ fields: 'name,username,profile_pic', access_token: token });
  const j = await lerResposta<Record<string, unknown>>(await fetch(`${GRAPH}/${versao()}/${igsid}?${p}`, { signal: comPrazo() }));
  const s = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return { username: s(j.username), nome: s(j.name), foto_url: s(j.profile_pic) };
}

/**
 * Envia um texto no Direct. `humano` = resposta fora das 24 h (até 7 dias), com a tag HUMAN_AGENT: só pode ser
 * escrita por uma pessoa da equipe, nunca automática. Devolve o id da mensagem (o mesmo do eco no webhook).
 */
/** Botões de uma mensagem: button template (card com 1 a 3 botões; o toque volta como postback) ou respostas rápidas (até 13). */
export interface BotoesInstagram {
  tipo: 'template' | 'rapida';
  itens: { titulo: string; payload: string }[];
}

/** Texto do button template: até 640 caracteres. */
export const LIMITE_TEXTO_TEMPLATE = 640;

export async function enviarMensagemInstagram(
  token: string,
  igsid: string,
  texto: string,
  humano: boolean,
  botoes: BotoesInstagram | null = null
): Promise<{ mid: string | null }> {
  let message: Record<string, unknown> = { text: texto };
  if (botoes?.itens.length && botoes.tipo === 'template') {
    message = {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: texto.slice(0, LIMITE_TEXTO_TEMPLATE),
          buttons: botoes.itens.slice(0, 3).map((b) => ({ type: 'postback', title: b.titulo, payload: b.payload })),
        },
      },
    };
  } else if (botoes?.itens.length) {
    message.quick_replies = botoes.itens.slice(0, 13).map((b) => ({ content_type: 'text', title: b.titulo, payload: b.payload }));
  }
  const corpo: Record<string, unknown> = { recipient: { id: igsid }, message };
  if (humano) Object.assign(corpo, { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' });
  const r = await fetch(`${GRAPH}/${versao()}/me/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(corpo),
    signal: comPrazo(),
  });
  const j = await lerResposta<{ message_id?: string }>(r);
  return { mid: j.message_id ?? null };
}

/**
 * Mensagem que só traz um template vazio, sem texto. O Instagram manda uma dessas junto de algumas mensagens do
 * cliente (visto com um número de telefone: chega o texto e, à parte, um template `generic` sem elementos). Não há o
 * que mostrar no Inbox, e não pode contar como resposta do cliente no fluxo de proposta. Função pura.
 */
export function mensagemVazia(m: { text?: string; is_unsupported?: boolean; attachments?: { type?: string; payload?: Record<string, unknown> }[] }): boolean {
  if (m.text?.trim() || m.is_unsupported || !m.attachments?.length) return false;
  return m.attachments.every((a) => {
    if (a.type !== 'template') return false;
    const p = a.payload ?? {};
    if (p.url || p.title) return false;
    const elementos = (p.generic as { elements?: unknown[] } | undefined)?.elements;
    return Object.keys(p).every((k) => k === 'generic') && (!elementos || elementos.length === 0);
  });
}

/**
 * Apresentação do atendimento automático junto da 1ª mensagem (uma saudação só, numa mensagem). Fica numa mensagem à
 * parte, antes, só quando as duas juntas passam de `limitePrimeira` ou não há mensagem para acompanhar. Função pura.
 */
export function comApresentacao(apresentacao: string, mensagens: string[], limitePrimeira = LIMITE_TEXTO_INSTAGRAM): string[] {
  const texto = apresentacao.trim();
  if (!texto) return mensagens;
  if (!mensagens.length) return [texto];
  const junta = `${texto}\n\n${mensagens[0]}`;
  return junta.length <= limitePrimeira ? [junta, ...mensagens.slice(1)] : [texto, ...mensagens];
}

/** Baixa um anexo do Direct (URL temporária do CDN da Meta), até `limite` bytes. */
export async function baixarAnexoInstagram(url: string, limite: number): Promise<{ conteudo: Uint8Array; tipo: string } | null> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || !/(^|\.)(fbsbx\.com|fbcdn\.net|cdninstagram\.com)$/i.test(u.hostname)) return null;
  const r = await fetch(u, { signal: comPrazo(), redirect: 'follow' });
  if (!r.ok) return null;
  const tamanho = Number(r.headers.get('content-length') ?? 0);
  if (tamanho > limite) return null;
  const buf = new Uint8Array(await r.arrayBuffer());
  if (buf.byteLength > limite) return null;
  return { conteudo: buf, tipo: (r.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() };
}
