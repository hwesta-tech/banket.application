// Agendador mínimo do app (fase 1 do Banket Busca): um setInterval por processo para o que precisa acontecer sem
// requisição — rebaixamento dos testes vencidos (D+1 12h), avisos D-7/D-1/D0 do trial e a cobrança da assinatura
// (fatura vencida, contratação Pix abandonada, reconciliação com o Stripe; server/assinatura.ts), a taxa de resposta dos
// perfis do Busca (a cada hora), a renovação dos tokens do Instagram (a cada 6 h) e o aviso de prazo vencendo no WhatsApp (server/busca/respostas.ts). Idempotente: as
// duas cores do blue-green podem rodar ao mesmo tempo (dedup em plano_avisos e troca de plano com FOR UPDATE).
// Iniciado uma vez no módulo do middleware; o guard em globalThis segura o HMR do dev.
// Uma vez por dia (por processo; idempotente entre as cores): apaga as cópias de contas removidas com mais de 30 dias
// (server/remocaoConta.ts).
// Junto, o laço de 15 s da fila das Jornadas do Manager Hwesta (lib/hwesta/jornadas.ts; reserva com SKIP LOCKED).
import { varrerCobranca } from './assinatura';
import { varrerTrials } from './planos';
import { atualizarRespostasBusca, avisarPrazosVencendo } from './busca/respostas';
import { renovarTokensInstagram } from './instagram';
import { processarPendentesInstagram } from './inbox/instagram';
import { iniciarEnvioJornadas } from '../lib/hwesta/jornadas';
import { varrerPrimeiroValor } from './jornadas';
import { varrerCobrancaJornadas, varrerFaturasVencidas } from './jornadasCobranca';
import { limparCopiasVencidas } from './remocaoConta';

const INTERVALO_MS = 10 * 60_000;
const PRIMEIRA_MS = 30_000;
const RESPOSTAS_MS = 60 * 60_000;
const INSTAGRAM_MS = 6 * 60 * 60_000;
const COPIAS_MS = 24 * 60 * 60_000;
let ultimaTaxa = 0;
let ultimoInstagram = 0;
let ultimaLimpezaCopias = 0;

async function tique(): Promise<void> {
  try {
    const r = await varrerTrials(new Date());
    if (r.rebaixadas || r.avisos) console.log(`[agendador] trials: ${r.rebaixadas} rebaixada(s), ${r.avisos} aviso(s)`);
  } catch (err) {
    console.error('[agendador] varredura falhou:', err);
  }
  try {
    const c = await varrerCobranca(new Date());
    if (c.rebaixadas || c.abandonadas) console.log(`[agendador] cobrança: ${c.rebaixadas} rebaixada(s), ${c.abandonadas} contratação(ões) Pix abandonada(s)`);
  } catch (err) {
    console.error('[agendador] cobrança falhou:', err);
  }
  if (Date.now() - ultimaTaxa >= RESPOSTAS_MS) {
    try {
      await atualizarRespostasBusca();
      ultimaTaxa = Date.now();
    } catch (err) {
      console.error('[agendador] taxa de resposta falhou:', err);
    }
  }
  // Tokens do Instagram (60 dias): renova os que vencem em até 15 dias, a cada 6 h
  if (Date.now() - ultimoInstagram >= INSTAGRAM_MS) {
    try {
      const r = await renovarTokensInstagram();
      ultimoInstagram = Date.now();
      if (r.renovados || r.falhas) console.log(`[agendador] instagram: ${r.renovados} token(s) renovado(s), ${r.falhas} falha(s)`);
    } catch (err) {
      console.error('[agendador] renovação do Instagram falhou:', err);
    }
  }
  // Direct do Instagram que o webhook não conseguiu levar ao Inbox (erro transitório)
  try {
    const r = await processarPendentesInstagram();
    if (r.processados || r.falhas) console.log(`[agendador] instagram: ${r.processados} evento(s) processado(s), ${r.falhas} falha(s)`);
  } catch (err) {
    console.error('[agendador] eventos do Instagram falharam:', err);
  }
  // Marco de valor (primeira proposta enviada) para as Jornadas do Manager
  try {
    const n = await varrerPrimeiroValor();
    if (n) console.log(`[agendador] jornadas: ${n} marco(s) de valor`);
  } catch (err) {
    console.error('[agendador] marco de valor falhou:', err);
  }
  // Cobrança nas Jornadas do Manager: fatura Pix vencendo amanhã e cartão vencendo
  try {
    const n = await varrerCobrancaJornadas();
    if (n) console.log(`[agendador] jornadas: ${n} aviso(s) de cobrança`);
  } catch (err) {
    console.error('[agendador] avisos de cobrança falharam:', err);
  }
  // Fatura vencida antes do rebaixamento (Pix até as 12h de D+1; cartão do 3º ao 7º dia de atraso)
  try {
    const n = await varrerFaturasVencidas();
    if (n) console.log(`[agendador] jornadas: ${n} aviso(s) de fatura vencida`);
  } catch (err) {
    console.error('[agendador] avisos de fatura vencida falharam:', err);
  }
  if (Date.now() - ultimaLimpezaCopias >= COPIAS_MS) {
    try {
      const n = await limparCopiasVencidas();
      ultimaLimpezaCopias = Date.now();
      if (n) console.log(`[agendador] contas removidas: ${n} cópia(s) vencida(s) apagada(s)`);
    } catch (err) {
      console.error('[agendador] limpeza das cópias de contas removidas falhou:', err);
    }
  }
  try {
    const n = await avisarPrazosVencendo();
    if (n) console.log(`[agendador] whatsapp: ${n} aviso(s) de prazo`);
  } catch (err) {
    console.error('[agendador] aviso de prazo falhou:', err);
  }
}

export function iniciarAgendador(): void {
  const g = globalThis as unknown as { __banketAgendador?: ReturnType<typeof setInterval> };
  if (g.__banketAgendador || process.env.BANKET_SEM_AGENDADOR === '1') return;
  iniciarEnvioJornadas();
  g.__banketAgendador = setInterval(tique, INTERVALO_MS);
  g.__banketAgendador.unref?.();
  setTimeout(tique, PRIMEIRA_MS).unref?.();
}

/** Para testes e scripts: roda uma varredura agora. */
export const varrerAgora = tique;
