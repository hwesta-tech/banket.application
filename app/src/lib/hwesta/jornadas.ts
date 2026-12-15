// Jornadas do Manager Hwesta (INTEGRACAO_JORNADAS.md no Manager): o Banket só avisa o que aconteceu, para quem e com
// quais dados; texto, canal e ordem ficam na jornada editada no Manager. Mesmo modelo do Embarke e do Yosp: fila no
// banco (jornada_saida, migration 066), envio fora da transação do fato, id estável por evento (o Manager não dispara
// duas vezes o mesmo id).
//
// Modo por evento (jornada_modos, troca sem deploy):
//   off    só o Banket envia (nada vai para o Manager); evento sem linha vale off
//   mirror o Banket envia o próprio e-mail e avisa o Manager (jornada em rascunho: só registra)
//   live   só a jornada do Manager envia; o Banket deixa de mandar o e-mail próprio
//
// Quem chama: SEMPRE depois do COMMIT do fato, e manda o e-mail próprio quando o modo não é 'live':
//   if ((await avisarJornada('auth.password_reset_requested', corpo)) !== 'live') await enviarEmail();
//
// Os links levam tokens de uso único: vão no corpo (o Manager precisa deles), nunca no log; ao terminar o envio
// (enviado ou falhou), os tokens guardados na fila viram "[removido]".
import { createHmac, randomUUID } from 'node:crypto';
import { systemQuery } from '../db';
import { dominioReservado } from '../mail';
import { hwestaEnv } from './auth';

export type ModoJornada = 'off' | 'mirror' | 'live';

/** Pessoa da jornada (contact, recipients[], recipient). */
export interface ContatoJornada {
  role: string;
  name: string;
  email: string;
  phone?: string;
  user_id?: string;
}

export interface CorpoJornada {
  /** Id do tenant (empresa); sem ele o Manager liga o evento pela pessoa */
  account_id?: string | null;
  contact?: ContatoJornada;
  recipients?: ContatoJornada[];
  /** Só nos manual.* */
  recipient?: ContatoJornada;
  data?: Record<string, string | number | boolean | null>;
  message?: Record<string, string>;
  actor?: { name: string; email?: string };
}

const INTERVALO_MS = 15_000;
const TIMEOUT_MS = 10_000;
const LOTE = 20;
export const MAX_TENTATIVAS = 8;

const managerBase = () => (hwestaEnv('HWESTA_MANAGER_URL') ?? '').replace(/\/+$/, '');
const chave = () => hwestaEnv('HWESTA_APP_KEY') ?? '';
export const integracaoAtiva = () => Boolean(managerBase() && chave());

/** Assinatura das Jornadas (§2): sha256=<hex HMAC-SHA256(chave, "<timestamp>.<corpo cru>")>. */
export const assinar = (key: string, ts: string, raw: string) => 'sha256=' + createHmac('sha256', key).update(`${ts}.${raw}`).digest('hex');

/** 2xx = aceito; 429/5xx/rede = repetir com o mesmo id; outro 4xx = erro do corpo ou da chave (não adianta repetir). */
export function resultadoPara(status: number): 'sent' | 'retry' | 'failed' {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 0 || status === 429 || status >= 500) return 'retry';
  return 'failed';
}

/** manual.* vai para /api/public/cr/manual; o resto, para /api/public/cr/events. */
export const destinoDo = (evento: string): 'manual' | 'events' => (evento.startsWith('manual.') ? 'manual' : 'events');

/** E-mails das pessoas do corpo (para o filtro de domínios reservados). */
export function emailsDoCorpo(corpo: CorpoJornada): string[] {
  return [corpo.contact, corpo.recipient, ...(corpo.recipients ?? [])].map((c) => c?.email ?? '').filter(Boolean);
}

/** Corpo enviado ao Manager: id e event sempre do app, occurred_at = agora (o chamador pode informar). */
export function montarCorpo(evento: string, corpo: CorpoJornada, id: string, agora = new Date()): Record<string, unknown> {
  const limpo = Object.fromEntries(Object.entries(corpo).filter(([, v]) => v !== undefined && v !== null));
  return { occurred_at: agora.toISOString(), ...limpo, id, event: evento };
}

/** Troca o valor de token= (e de qualquer parâmetro *token*) nos textos de data por "[removido]". */
export function semTokens(corpo: Record<string, unknown>): Record<string, unknown> {
  const data = corpo.data;
  if (!data || typeof data !== 'object') return corpo;
  const limpo = Object.fromEntries(
    Object.entries(data as Record<string, unknown>).map(([k, v]) => [
      k,
      typeof v === 'string' ? v.replace(/([?&][^=&#]*token[^=&#]*=)[^&#]*/gi, '$1[removido]') : v,
    ])
  );
  return { ...corpo, data: limpo };
}

// Grava só se o modo não for off; o mesmo id_evento de novo não grava (idempotência local).
const SQL_ENFILEIRAR = `
  WITH m AS (SELECT coalesce((SELECT modo FROM jornada_modos WHERE evento = $1), 'off') AS modo),
  ins AS (
    INSERT INTO jornada_saida (id_evento, evento, destino, corpo, tenant_id)
    SELECT $2, $1, $3, $4::jsonb, $5::uuid FROM m WHERE m.modo <> 'off'
    ON CONFLICT (id_evento) DO NOTHING
    RETURNING id
  )
  SELECT m.modo, (SELECT count(*) FROM ins) AS gravados FROM m`;

/**
 * Grava o evento na fila e devolve o modo. Nunca lança: em qualquer falha devolve 'off', para o chamador mandar o
 * e-mail próprio (a jornada não pode deixar ninguém sem a mensagem). Chame depois do COMMIT do fato.
 * @param opcoes.id id estável quando o chamador quer idempotência (ex.: login:<usuário>:<dia>); sem ele, um uuid
 */
export async function avisarJornada(evento: string, corpo: CorpoJornada, opcoes: { id?: string } = {}): Promise<ModoJornada> {
  try {
    // Seeds e testes (domínios reservados, .test): nada vai ao Manager; o sendMail também os descarta
    const emails = emailsDoCorpo(corpo);
    if (!emails.length || emails.some(dominioReservado)) return 'off';
    const id = (opcoes.id ?? randomUUID()).slice(0, 120);
    const payload = montarCorpo(evento, corpo, id);
    const { rows } = await systemQuery<{ modo: ModoJornada; gravados: number }>(SQL_ENFILEIRAR, [
      evento, id, destinoDo(evento), JSON.stringify(payload), corpo.account_id ?? null,
    ]);
    const modo = rows[0]?.modo ?? 'off';
    if (modo !== 'off' && rows[0]?.gravados) dispararEnvio();
    return modo;
  } catch (err) {
    console.error('[jornadas] não gravou na fila:', evento, (err as { code?: string }).code ?? (err as Error).message);
    return 'off';
  }
}

export interface ResultadoPost {
  resultado: 'sent' | 'retry' | 'failed';
  status: number;
  corpo: any;
  erro?: string;
}

/** POST assinado ao Manager. Nunca lança. */
export async function postarManager(caminho: string, payload: unknown): Promise<ResultadoPost> {
  if (!integracaoAtiva()) return { resultado: 'retry', status: 0, corpo: null, erro: 'integração sem HWESTA_MANAGER_URL/HWESTA_APP_KEY' };
  const key = chave();
  const raw = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  let res: Response;
  try {
    res = await fetch(`${managerBase()}${caminho}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'X-Hwesta-Timestamp': ts,
        'X-Hwesta-Signature': assinar(key, ts, raw),
      },
      body: raw,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { resultado: 'retry', status: 0, corpo: null, erro: `rede: ${(err as Error).name}` };
  }
  const corpo = await res.json().catch(() => null);
  const resultado = resultadoPara(res.status);
  return {
    resultado,
    status: res.status,
    corpo,
    ...(resultado !== 'sent' && { erro: String(corpo?.error || corpo?.message || `HTTP ${res.status}`) }),
  };
}

/** Resumo da resposta sem dados pessoais: só o que o Manager disparou ou pulou. */
export function resumoDaResposta(corpo: any): Record<string, unknown> | null {
  if (!corpo || typeof corpo !== 'object') return null;
  const r0 = Array.isArray(corpo.results) ? corpo.results[0] : undefined;
  return {
    ok: corpo.ok,
    warning: corpo.warning,
    duplicate: corpo.duplicate ?? r0?.duplicate,
    started: corpo.started ?? r0?.started,
    skipped: corpo.skipped ?? r0?.skipped,
  };
}

// Reserva com SKIP LOCKED: as duas cores do blue-green rodam o envio ao mesmo tempo sem pegar a mesma linha. A
// reserva empurra proxima_em 2 min: processo que morrer no meio devolve a linha à fila sozinho.
const SQL_RESERVAR = `
  UPDATE jornada_saida s SET proxima_em = now() + interval '2 minutes', tentativas = s.tentativas + 1
   WHERE s.id IN (SELECT x.id FROM jornada_saida x
                   WHERE x.situacao = 'pendente' AND x.proxima_em <= now()
                   ORDER BY x.proxima_em LIMIT $1 FOR UPDATE SKIP LOCKED)
  RETURNING s.id, s.evento, s.destino, s.corpo, s.tentativas`;

// sent → enviado; retry → pendente com espera crescente (30 s × 2^tentativas, até 1 h), até MAX_TENTATIVAS; senão falhou.
// Terminou (enviado ou falhou): o corpo fica sem os tokens ($6).
const SQL_CONCLUIR = `
  UPDATE jornada_saida SET
    situacao = CASE WHEN $2 = 'sent' THEN 'enviado' WHEN $2 = 'retry' AND tentativas < ${MAX_TENTATIVAS} THEN 'pendente' ELSE 'falhou' END,
    enviado_em = CASE WHEN $2 = 'sent' THEN now() END,
    proxima_em = now() + make_interval(secs => least(3600, 30 * power(2, tentativas))),
    status_http = $3, erro = left($4, 500), resposta = $5::jsonb,
    corpo = CASE WHEN $2 = 'sent' OR NOT ($2 = 'retry' AND tentativas < ${MAX_TENTATIVAS}) THEN $6::jsonb ELSE corpo END
  WHERE id = $1`;

let rodando = false;
let deNovo = false;

/** Envia o que estiver pendente. Nunca lança. */
export async function enviarPendentes(): Promise<{ enviados: number; falhas: number }> {
  const total = { enviados: 0, falhas: 0 };
  if (!integracaoAtiva()) return total;
  if (rodando) {
    deNovo = true;
    return total;
  }
  rodando = true;
  try {
    do {
      deNovo = false;
      const { rows } = await systemQuery<{ id: string; evento: string; destino: string; corpo: Record<string, unknown>; tentativas: number }>(
        SQL_RESERVAR,
        [LOTE]
      );
      for (const item of rows) {
        const r = await postarManager(`/api/public/cr/${item.destino}`, item.corpo);
        const resposta = resumoDaResposta(r.corpo);
        await systemQuery(SQL_CONCLUIR, [
          item.id, r.resultado, r.status, r.erro ?? null, resposta && JSON.stringify(resposta), JSON.stringify(semTokens(item.corpo)),
        ]);
        if (r.resultado === 'sent') total.enviados++;
        else {
          total.falhas++;
          console.warn('[jornadas] envio', item.evento, r.resultado, r.status, `tentativa ${item.tentativas}`);
        }
      }
      if (rows.length === LOTE) deNovo = true;
    } while (deNovo);
  } catch (err) {
    console.error('[jornadas] fila falhou:', (err as { code?: string }).code ?? (err as Error).message);
  } finally {
    rodando = false;
  }
  return total;
}

/** Disparo logo depois de gravar (sem esperar; o laço de 15 s pega o que sobrar). */
function dispararEnvio(): void {
  setImmediate(() => void enviarPendentes());
}

/** Laço de envio (15 s), um por processo. Chamado pelo agendador (server/agendador.ts). */
export function iniciarEnvioJornadas(): void {
  const g = globalThis as unknown as { __banketJornadas?: ReturnType<typeof setInterval> };
  if (g.__banketJornadas || !integracaoAtiva()) return;
  g.__banketJornadas = setInterval(() => void enviarPendentes(), INTERVALO_MS);
  g.__banketJornadas.unref?.();
}
