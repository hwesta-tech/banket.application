// Mensagens automáticas no Direct do Instagram (fluxo de proposta e atendimento automático): envio, apresentação e
// limite do plano. Regras da Meta: só dentro das 24 h da última mensagem do cliente e nunca com a tag HUMAN_AGENT (que é
// só para resposta escrita por uma pessoa). A 1ª mensagem automática de cada conversa começa pela apresentação
// (texto por conta, em instagram_fluxo_config.apresentacao; na mesma mensagem, ou numa à parte quando as duas não cabem
// juntas), para o cliente saber que fala com um atendimento automático.
// Cada mensagem é gravada como saída `automatica` (selo "Automática" no Inbox) e conta no limite mensal do plano.
import { z } from 'zod';
import { withTenant, type Db } from '../../lib/db';
import type { SessionUser } from '../../lib/auth';
import { limite } from '../../lib/planos/gating';
import {
  ErroInstagram,
  LIMITE_TEXTO_INSTAGRAM,
  LIMITE_TEXTO_TEMPLATE,
  comApresentacao,
  enviarMensagemInstagram,
  inscreverWebhook,
  janelaInstagram,
  type BotoesInstagram,
} from '../../lib/instagram';
import { perguntasPadrao } from '../../lib/fluxoProposta';
import { tokenDaConta } from '../instagram';
import { trecho } from '../conversas';
import { CONTAGEM_SQL } from '../planos';

export const RECURSO_PLANO = 'instagram_automacao_mes';
export const APRESENTACAO_PADRAO =
  'Olá! Esta é uma mensagem automática da {empresa}. Uma pessoa da nossa equipe também acompanha esta conversa.';
export const LIMITE_APRESENTACAO = 500;

export type ResultadoEnvio = 'ok' | 'janela' | 'limite' | 'desconectada' | 'erro';

export const MOTIVO_ENVIO: Record<Exclude<ResultadoEnvio, 'ok'>, string> = {
  janela: 'O cliente não escreveu nas últimas 24 h: mensagens automáticas só podem sair dentro desse prazo. Aguarde ele escrever de novo.',
  limite: 'O limite de mensagens automáticas do plano neste mês acabou.',
  desconectada: 'Esta conta do Instagram está desconectada (ou o acesso venceu). Conecte de novo em Configurações › Integrações.',
  erro: 'O Instagram recusou a mensagem automática. Tente de novo em instantes.',
};

/** Qual automação mandou a mensagem: selo no Inbox ("Automática · <detalhe>"). */
export interface Automacao {
  tipo: 'fluxo_proposta' | 'atendimento';
  /** Atendimento: a situação respondida */
  detalhe?: string | null;
}

const aplicar = (texto: string, v: { empresa: string; nome_cliente: string }) =>
  texto.replace(/\{empresa\}/g, v.empresa).replace(/\{nome_cliente\}/g, v.nome_cliente).trim();

/** Primeiro nome do cliente ({nome_cliente}): o informado no fluxo, o nome do perfil ou o @. */
function nomeCliente(nomeInformado: string | null | undefined, c: { ig_nome: string | null; ig_username: string | null }): string {
  const nome = nomeInformado ?? c.ig_nome;
  if (nome) return nome.trim().split(/\s+/)[0];
  return c.ig_username ? `@${c.ig_username}` : '';
}

/** Apresentação da conta (ou a padrão). */
export async function apresentacaoDaConta(db: Db, contaId: string): Promise<string> {
  const { rows } = await db.query<{ apresentacao: string | null }>('SELECT apresentacao FROM instagram_fluxo_config WHERE conta_id = $1', [contaId]);
  return rows[0]?.apresentacao ?? APRESENTACAO_PADRAO;
}

const apresentacaoSchema = z.preprocess(
  (v) => (typeof v === 'string' ? v.trim() : ''),
  z.string().min(1, 'Escreva a apresentação.').max(LIMITE_APRESENTACAO, `A apresentação pode ter até ${LIMITE_APRESENTACAO} caracteres.`)
);

/** Salva a apresentação (card "Apresentação automática" da aba da conta). */
export async function salvarApresentacao(db: Db, user: SessionUser, contaId: string, data: Record<string, unknown>): Promise<void> {
  const apresentacao = apresentacaoSchema.parse(data.apresentacao);
  await db.query(
    `INSERT INTO instagram_fluxo_config (conta_id, tenant_id, perguntas, apresentacao, atualizado_por)
     VALUES ($1, app_tenant_id(), $2, $3, $4)
     ON CONFLICT (conta_id) DO UPDATE SET apresentacao = EXCLUDED.apresentacao, atualizado_por = EXCLUDED.atualizado_por, updated_at = now()`,
    [contaId, JSON.stringify(perguntasPadrao()), apresentacao, user.id]
  );
}

// Contas conectadas antes do button template só tinham o campo "messages": inscreve de novo (idempotente), uma vez
// por conta em cada processo, antes do 1º template — sem isso o toque no botão não chega
const inscritas = new Set<string>();
async function garantirPostbacks(token: string, igContaId: string): Promise<void> {
  if (inscritas.has(igContaId)) return;
  try {
    await inscreverWebhook(token);
    inscritas.add(igContaId);
  } catch (err) {
    console.warn('[instagram] inscrição em messaging_postbacks:', err instanceof Error ? err.message : err);
  }
}

/** Mensagens automáticas enviadas no mês (para o limite do plano). */
export async function usoAutomacaoNoMes(db: Db): Promise<number> {
  return Number((await db.query<{ n: number }>(CONTAGEM_SQL[RECURSO_PLANO])).rows[0]?.n ?? 0);
}

/**
 * Envia as mensagens, uma a uma, dentro da janela de 24 h e do limite do plano, com a apresentação no começo da 1ª
 * automática da conversa. Grava cada uma como saída `automatica` (o eco do Instagram não duplica).
 */
export async function enviarAutomaticas(
  tenantId: string,
  conversaId: string,
  textos: string[],
  automacao: Automacao,
  nomeInformado?: string | null,
  /** Botões (button template ou respostas rápidas), na última mensagem */
  botoes: BotoesInstagram | null = null
): Promise<ResultadoEnvio> {
  const ctx = await withTenant(tenantId, async (db) => {
    const { rows } = await db.query<{
      ig_conta_id: string | null; ig_contato_id: string | null; ig_ultima_entrada_em: Date | null; ig_apresentou_em: Date | null;
      ig_nome: string | null; ig_username: string | null; empresa: string; conta_id: string | null;
    }>(
      `SELECT c.ig_conta_id, c.ig_contato_id, c.ig_ultima_entrada_em, c.ig_apresentou_em, c.ig_nome, c.ig_username,
              (SELECT nome FROM tenants LIMIT 1) AS empresa, ic.id AS conta_id
         FROM conversas c LEFT JOIN instagram_contas ic ON ic.ig_user_id = c.ig_conta_id
        WHERE c.id = $1 AND c.canal = 'instagram'`,
      [conversaId]
    );
    const c = rows[0];
    if (!c?.ig_conta_id || !c.ig_contato_id) return null;
    return {
      ...c,
      acesso: await tokenDaConta(db, c.ig_conta_id),
      apresentacao: c.conta_id ? await apresentacaoDaConta(db, c.conta_id) : null,
      uso: await usoAutomacaoNoMes(db),
    };
  });
  if (!ctx) return 'erro';
  if (!ctx.acesso) return 'desconectada';
  if (janelaInstagram(ctx.ig_ultima_entrada_em) !== 'aberta') return 'janela';

  const variaveis = { empresa: ctx.empresa, nome_cliente: nomeCliente(nomeInformado, ctx) };
  let mensagens = textos.map((t) => aplicar(t, variaveis)).filter(Boolean);
  if (!ctx.ig_apresentou_em && ctx.apresentacao) {
    // Só a 1ª mensagem leva a apresentação; se ela for também a dos botões do template, vale o limite do template
    const limitePrimeira = mensagens.length === 1 && botoes?.tipo === 'template' ? LIMITE_TEXTO_TEMPLATE : LIMITE_TEXTO_INSTAGRAM;
    mensagens = comApresentacao(aplicar(ctx.apresentacao, variaveis), mensagens, limitePrimeira);
  }
  const max = await limite(tenantId, RECURSO_PLANO);
  if (ctx.uso + mensagens.length > max) return 'limite';

  if (botoes?.tipo === 'template') await garantirPostbacks(ctx.acesso.token, ctx.ig_conta_id!);
  for (const [i, texto] of mensagens.entries()) {
    const corpo = texto.slice(0, LIMITE_TEXTO_INSTAGRAM);
    const comBotoes = i === mensagens.length - 1 ? botoes : null;
    // No Inbox, a mensagem mostra também os botões que o cliente viu
    const gravado = comBotoes?.itens.length ? `${corpo}\n[Botões: ${comBotoes.itens.map((b) => b.titulo).join(' · ')}]` : corpo;
    let mid: string | null;
    try {
      ({ mid } = await enviarMensagemInstagram(ctx.acesso.token, ctx.ig_contato_id!, corpo, false, comBotoes));
    } catch (err) {
      console.error('[instagram] mensagem automática recusada:', err instanceof ErroInstagram ? err.message : err);
      return 'erro';
    }
    await withTenant(tenantId, async (db) => {
      await db.query(
        `INSERT INTO mensagens (tenant_id, conversa_id, direcao, de, texto, ig_mid, status, status_em, automatica, automacao, automacao_detalhe)
         VALUES ($1, $2, 'saida', 'Atendimento automático', $3, $4, 'enviada', now(), true, $5, $6)
         ON CONFLICT (ig_mid) WHERE ig_mid IS NOT NULL DO UPDATE SET de = EXCLUDED.de, texto = EXCLUDED.texto, automatica = true,
           automacao = EXCLUDED.automacao, automacao_detalhe = EXCLUDED.automacao_detalhe`,
        [tenantId, conversaId, gravado, mid, automacao.tipo, automacao.detalhe ?? null]
      );
      await db.query(
        `UPDATE conversas SET ultima_mensagem_em = now(), ultima_direcao = 'saida', ultimo_trecho = $2,
                ig_apresentou_em = COALESCE(ig_apresentou_em, now()), updated_at = now()
          WHERE id = $1`,
        [conversaId, trecho(gravado, null)]
      );
    });
  }
  return 'ok';
}
