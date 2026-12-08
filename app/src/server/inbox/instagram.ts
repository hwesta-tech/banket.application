// Direct do Instagram no Inbox: processamento dos eventos guardados pelo webhook (instagram_events) e resposta pela
// Send API. Cada pessoa que escreve para uma conta da empresa (a empresa pode ter várias, uma por unidade) vira UMA
// conversa (canal 'instagram', ig_conta_id = conta da empresa, ig_contato_id = IGSID), sem evento até a equipe usar
// "Criar pedido" ou "Vincular a um evento". Quem vê e quem responde é a matriz instagram_acessos (server/conversas.ts:
// VISIVEL e pode_gerenciar); o primeiro a responder vira o responsável.
// Janela da Meta: resposta livre até 24 h da última mensagem do cliente; de 24 h a 7 dias só com a tag HUMAN_AGENT
// (sempre escrita por uma pessoa: nada automático usa esta função); depois disso, só pelo app do Instagram.
// Mensagens automáticas (fluxo de proposta) ficam em server/inbox/fluxoProposta.ts e só saem dentro das 24 h.
// Idempotente: a mensagem é única pelo ig_mid (o eco do que a empresa enviou não duplica) e o aviso no WhatsApp tem
// chave por mensagem, então o webhook e o agendador podem processar o mesmo evento sem efeito duplicado.
import { randomUUID } from 'node:crypto';
import { systemQuery, withTenant, type Db } from '../../lib/db';
import type { SessionUser } from '../../lib/auth';
import { UserError } from '../../lib/forms';
import { saveFile } from '../../lib/storage';
import {
  ErroInstagram,
  LIMITE_TEXTO_INSTAGRAM,
  baixarAnexoInstagram,
  enviarMensagemInstagram,
  janelaInstagram,
  mensagemVazia,
  perfilContatoInstagram,
  type ContatoInstagram,
} from '../../lib/instagram';
import { tenantDaContaInstagram, tokenDaConta } from '../instagram';
import { gerarTokenConversa, trecho, type AnexoMensagem, type ConversaDetalhe } from '../conversas';
import { registrarTimeline } from '../timeline';
import { avisarWhatsapp } from '../whatsapp';
import { aoReceberMensagemInstagram } from './fluxoProposta';

const LIMITE_ANEXO = 8 * 1024 * 1024;
const MAX_TENTATIVAS = 5;
const PERFIL_VALE_MS = 7 * 24 * 3600_000;
const EXTENSAO: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const ROTULO_ANEXO: Record<string, string> = {
  image: 'Imagem',
  video: 'Vídeo',
  audio: 'Áudio',
  file: 'Arquivo',
  share: 'Publicação compartilhada',
  story_mention: 'Menção no story',
  reel: 'Reel',
  ig_reel: 'Reel',
};

interface AnexoMeta {
  type?: string;
  payload?: { url?: string; title?: string; generic?: { elements?: unknown[] } };
}

export interface EventoDirect {
  conta?: string;
  time?: number;
  timestamp?: number;
  sender?: { id?: string };
  recipient?: { id?: string };
  message?: {
    mid?: string;
    text?: string;
    /** Toque numa resposta rápida (o título vem em `text`) */
    quick_reply?: { payload?: string };
    is_echo?: boolean;
    is_deleted?: boolean;
    is_unsupported?: boolean;
    attachments?: AnexoMeta[];
  };
  /** Toque num botão do button template */
  postback?: { mid?: string; title?: string; payload?: string };
}

/**
 * O toque num botão do button template entra como uma mensagem do cliente com o título do botão (e o payload, como
 * numa resposta rápida). O mid do postback pode repetir o da mensagem do botão: o gravado leva o horário do toque.
 */
function postbackComoMensagem(ev: EventoDirect): EventoDirect {
  const pb = ev.postback;
  if (ev.message || !pb?.mid) return ev;
  return { ...ev, message: { mid: `pb:${pb.mid}:${ev.timestamp ?? ev.time ?? ''}`.slice(0, 200), text: pb.title ?? '', quick_reply: pb.payload ? { payload: pb.payload } : undefined } };
}

/** Nome que aparece na conversa: @usuario, nome ou um rótulo genérico. */
export function nomeDoContato(c: { ig_username?: string | null; ig_nome?: string | null; username?: string | null; nome?: string | null }): string {
  const user = c.ig_username ?? c.username;
  return user ? `@${user}` : (c.ig_nome ?? c.nome ?? 'Contato do Instagram');
}

/** Guarda as imagens (até 8 MB) e descreve os demais anexos; a URL do CDN da Meta expira, então nada é só link. */
async function anexosDaMensagem(tenantId: string, contato: string, anexos: AnexoMeta[]): Promise<{ anexos: AnexoMensagem[]; descricao: string[] }> {
  const salvos: AnexoMensagem[] = [];
  const descricao: string[] = [];
  for (const a of anexos.slice(0, 10)) {
    const tipo = a.type ?? 'file';
    const rotulo = ROTULO_ANEXO[tipo] ?? 'Anexo';
    if (tipo === 'image' && a.payload?.url) {
      try {
        const arq = await baixarAnexoInstagram(a.payload.url, LIMITE_ANEXO);
        const ext = arq ? EXTENSAO[arq.tipo] : undefined;
        if (arq && ext) {
          const chave = `mensagens/instagram/${contato}/${randomUUID()}${ext}`;
          await saveFile(tenantId, chave, arq.conteudo);
          salvos.push({ nome: `imagem${ext}`, tipo: arq.tipo, tamanho: arq.conteudo.byteLength, path: chave });
          continue;
        }
      } catch (err) {
        console.warn('[instagram] anexo não baixado:', err instanceof Error ? err.message : err);
      }
    }
    descricao.push(`[${rotulo}${a.payload?.title ? `: ${a.payload.title}` : ''} — abra no Instagram para ver]`);
  }
  return { anexos: salvos, descricao };
}

/** Processa um evento do webhook. 'ignorado' = nada a fazer (leitura, reação, conta desconhecida). */
export async function processarEventoDirect(evento: EventoDirect): Promise<'ok' | 'ignorado'> {
  const ev = postbackComoMensagem(evento);
  const m = ev.message;
  const conta = String(ev.conta ?? '');
  if (!m?.mid || !conta) return 'ignorado';
  const tenantId = await tenantDaContaInstagram(conta);
  if (!tenantId) return 'ignorado';

  // Cliente apagou a mensagem no Instagram: o conteúdo sai daqui também
  if (m.is_deleted) {
    await withTenant(tenantId, (db) =>
      db.query(
        `UPDATE mensagens SET texto = NULL, anexos = '[]'::jsonb, status_detalhe = 'Apagada pelo cliente no Instagram' WHERE ig_mid = $1`,
        [m.mid]
      )
    );
    return 'ok';
  }

  // Template vazio que o Instagram manda junto de certas mensagens (ex.: telefone): nada a mostrar nem a responder
  if (mensagemVazia(m)) return 'ignorado';

  const eco = Boolean(m.is_echo);
  const contato = String((eco ? ev.recipient?.id : ev.sender?.id) ?? '');
  if (!/^\d{1,40}$/.test(contato) || contato === conta) return 'ignorado';
  const quando = new Date(Number(ev.timestamp ?? ev.time ?? Date.now()));

  // Antes da transação (chamadas externas): perfil do contato, se ainda não temos ou está velho, e anexos
  const atual = await withTenant(tenantId, async (db) => {
    const { rows } = await db.query<{ ig_perfil_em: Date | null }>(
      `SELECT ig_perfil_em FROM conversas WHERE canal = 'instagram' AND ig_conta_id = $1 AND ig_contato_id = $2`,
      [conta, contato]
    );
    return { perfilEm: rows[0]?.ig_perfil_em ?? null, acesso: await tokenDaConta(db, conta) };
  });
  let perfil: ContatoInstagram | null = null;
  if (atual.acesso && (!atual.perfilEm || Date.now() - new Date(atual.perfilEm).getTime() > PERFIL_VALE_MS)) {
    perfil = await perfilContatoInstagram(atual.acesso.token, contato).catch((err) => {
      console.warn('[instagram] perfil do contato:', err instanceof Error ? err.message : err);
      return null;
    });
  }
  const { anexos, descricao } = await anexosDaMensagem(tenantId, contato, m.attachments ?? []);
  const texto = [m.text?.trim(), ...descricao, m.is_unsupported ? '[Mensagem que o Instagram não repassa — abra no Instagram para ver]' : '']
    .filter(Boolean)
    .join('\n') || null;
  const de = eco ? (atual.acesso?.username ? `@${atual.acesso.username}` : 'Empresa (pelo Instagram)') : nomeDoContato(perfil ?? {});

  const gravada = await withTenant(tenantId, async (db) => {
    const assunto = perfil ? nomeDoContato(perfil) : 'Contato do Instagram';
    const { rows: conv } = await db.query<{ id: string; evento_id: string | null; ig_username: string | null; ig_nome: string | null }>(
      `INSERT INTO conversas (tenant_id, canal, assunto, token, ig_contato_id, ig_username, ig_nome, ig_foto_url, ig_perfil_em, ig_conta_id)
       VALUES ($1, 'instagram', left($2, 255), $3, $4, left($5, 100), left($6, 200), $7, CASE WHEN $8::boolean THEN now() END, $9)
       ON CONFLICT (tenant_id, ig_conta_id, ig_contato_id) WHERE canal = 'instagram' DO UPDATE SET
         assunto = CASE WHEN $8::boolean THEN EXCLUDED.assunto ELSE conversas.assunto END,
         ig_username = COALESCE(EXCLUDED.ig_username, conversas.ig_username),
         ig_nome = COALESCE(EXCLUDED.ig_nome, conversas.ig_nome),
         ig_foto_url = COALESCE(EXCLUDED.ig_foto_url, conversas.ig_foto_url),
         ig_perfil_em = COALESCE(EXCLUDED.ig_perfil_em, conversas.ig_perfil_em)
       RETURNING id, evento_id, ig_username, ig_nome`,
      [tenantId, assunto, gerarTokenConversa(), contato, perfil?.username ?? null, perfil?.nome ?? null, perfil?.foto_url ?? null, Boolean(perfil), conta]
    );
    const c = conv[0];
    const deFinal = eco ? de : nomeDoContato(c);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO mensagens (tenant_id, conversa_id, direcao, de, texto, ig_mid, status, status_em, anexos, created_at)
       VALUES ($1, $2, $3, left($4, 320), $5, $6, $7, now(), $8, $9::timestamptz)
       ON CONFLICT (ig_mid) WHERE ig_mid IS NOT NULL DO NOTHING RETURNING id`,
      [tenantId, c.id, eco ? 'saida' : 'entrada', deFinal, texto, m.mid, eco ? 'enviada' : 'recebida', JSON.stringify(anexos), quando]
    );
    if (!rows[0]) return null;
    if (eco) {
      await db.query(
        `UPDATE conversas SET ultima_mensagem_em = GREATEST(ultima_mensagem_em, $2::timestamptz::timestamp), ultima_direcao = 'saida', ultimo_trecho = $3, updated_at = now()
          WHERE id = $1`,
        [c.id, quando, trecho(texto, null)]
      );
      return null;
    }
    await db.query(
      `UPDATE conversas SET nao_lidas = nao_lidas + 1, ultima_mensagem_em = GREATEST(ultima_mensagem_em, $2::timestamptz::timestamp), ultima_direcao = 'entrada',
              ultimo_trecho = $3, arquivada = false, ig_ultima_entrada_em = GREATEST(ig_ultima_entrada_em, $4), updated_at = now()
        WHERE id = $1`,
      [c.id, quando, trecho(texto, null), quando]
    );
    let titulo: string | null = null;
    if (c.evento_id) {
      await registrarTimeline(db, { tenantId, eventoId: c.evento_id, usuarioId: null }, 'instagram', `Mensagem recebida no Instagram de ${deFinal}`, {
        conversa_id: c.id,
        mensagem_id: rows[0].id,
      });
      const { rows: ev } = await db.query<{ titulo: string }>('SELECT titulo FROM eventos WHERE id = $1', [c.evento_id]);
      titulo = ev[0]?.titulo ?? null;
    }
    return { conversaId: c.id, eventoId: c.evento_id, mensagemId: rows[0].id, nome: deFinal, titulo };
  });

  if (gravada) {
    await avisarWhatsapp(tenantId, 'inbox', {
      variaveis: [gravada.nome, gravada.titulo ?? 'Direct do Instagram', trecho(texto, null) || '(sem texto)'],
      link: `inbox/${gravada.conversaId}`,
      eventoId: gravada.eventoId,
      chave: `inbox:${gravada.mensagemId}`,
    });
    // Fluxo de proposta e atendimento automático (se ligados na conta): em segundo plano, em fila por conversa; nunca falha aqui
    void aoReceberMensagemInstagram(tenantId, gravada.conversaId, gravada.mensagemId, m.text?.trim() || null, m.quick_reply?.payload ?? null);
  }
  return 'ok';
}

/**
 * Processa os eventos pendentes (todos, ou só os ids que o webhook acabou de gravar). Erro conta tentativa e fica
 * para o agendador; depois de 5 tentativas o evento é deixado de lado (fica com o erro para análise).
 */
export async function processarPendentesInstagram(ids?: string[]): Promise<{ processados: number; falhas: number }> {
  const { rows } = await systemQuery<{ id: string; payload: EventoDirect }>(
    `SELECT id, payload FROM instagram_events
      WHERE processed_at IS NULL AND tentativas < $1 AND ($2::text[] IS NULL OR id = ANY($2))
      ORDER BY received_at LIMIT 100`,
    [MAX_TENTATIVAS, ids ?? null]
  );
  let processados = 0;
  let falhas = 0;
  for (const e of rows) {
    try {
      await processarEventoDirect(e.payload);
      await systemQuery('UPDATE instagram_events SET processed_at = now(), error = NULL WHERE id = $1', [e.id]);
      processados++;
    } catch (err) {
      falhas++;
      const msg = (err instanceof Error ? err.message : String(err)).slice(0, 500);
      console.error('[instagram] evento não processado', e.id.slice(0, 60), msg);
      await systemQuery('UPDATE instagram_events SET tentativas = tentativas + 1, error = $2 WHERE id = $1', [e.id, msg]);
    }
  }
  return { processados, falhas };
}

// ---------------------------------------------------------------------------
// Resposta da equipe
// ---------------------------------------------------------------------------
/** Responde no Direct. Quem responde primeiro vira o dono da conversa. */
export async function responderInstagram(db: Db, user: SessionUser, conversa: ConversaDetalhe, texto: string): Promise<{ delivered: boolean }> {
  if (conversa.canal !== 'instagram' || !conversa.ig_contato_id || !conversa.ig_conta_id) throw new UserError('Esta conversa não é do Instagram.');
  if (!conversa.pode_gerenciar) throw new UserError('Você só pode ver as conversas desta conta do Instagram. Peça acesso de gerenciar a um administrador.');
  const corpo = texto.trim();
  if (corpo.length > LIMITE_TEXTO_INSTAGRAM) {
    throw new UserError(`O Instagram aceita até ${LIMITE_TEXTO_INSTAGRAM} caracteres por mensagem (esta tem ${corpo.length}). Divida em duas.`, 'texto');
  }
  const janela = janelaInstagram(conversa.ig_ultima_entrada_em);
  if (janela === 'fechada') {
    throw new UserError('Já passaram 7 dias da última mensagem do cliente: o Instagram não deixa mais responder por aqui. Responda pelo app do Instagram ou aguarde o cliente escrever de novo.');
  }
  const acesso = await tokenDaConta(db, conversa.ig_conta_id);
  if (!acesso) throw new UserError('Esta conta do Instagram está desconectada (ou o acesso venceu). Conecte de novo em Configurações › Integrações.');

  let mid: string | null;
  try {
    ({ mid } = await enviarMensagemInstagram(acesso.token, conversa.ig_contato_id, corpo, janela === 'humana'));
  } catch (err) {
    if (err instanceof ErroInstagram) throw new UserError(`O Instagram recusou a mensagem: ${err.message}`);
    throw err;
  }

  await db.query(
    `INSERT INTO mensagens (tenant_id, conversa_id, direcao, usuario_id, de, texto, ig_mid, status, status_em, status_detalhe)
     VALUES ($1, $2, 'saida', $3, left($4, 320), $5, $6, 'enviada', now(), $7)
     ON CONFLICT (ig_mid) WHERE ig_mid IS NOT NULL DO UPDATE SET usuario_id = EXCLUDED.usuario_id, de = EXCLUDED.de,
       status_detalhe = EXCLUDED.status_detalhe`,
    [user.tenantId, conversa.id, user.id, user.nome, corpo, mid, janela === 'humana' ? 'Enviada como atendimento humano (fora das 24 h)' : null]
  );
  await db.query(
    `UPDATE conversas SET ultima_mensagem_em = now(), ultima_direcao = 'saida', ultimo_trecho = $2, arquivada = false,
            usuario_id = COALESCE(usuario_id, $3), updated_at = now()
      WHERE id = $1`,
    [conversa.id, trecho(corpo, null), user.id]
  );
  if (conversa.evento_id) {
    await registrarTimeline(
      db,
      { tenantId: user.tenantId, eventoId: conversa.evento_id, usuarioId: user.id },
      'instagram',
      `Resposta enviada no Instagram para ${nomeDoContato(conversa)}`,
      { conversa_id: conversa.id }
    );
  }
  return { delivered: true };
}

/** Liga (ou desliga, com null) a conversa do Instagram a um evento; o cliente do evento passa a ser o da conversa. */
export async function vincularEvento(db: Db, user: SessionUser, conversa: ConversaDetalhe, eventoId: string | null): Promise<void> {
  if (conversa.canal !== 'instagram') throw new UserError('Só conversas do Instagram podem mudar de evento.');
  if (!conversa.pode_gerenciar) throw new UserError('Você só pode ver as conversas desta conta do Instagram.');
  if (eventoId) {
    const { rows } = await db.query<{ cliente_id: string | null }>('SELECT cliente_id FROM eventos WHERE id = $1', [eventoId]);
    if (!rows[0]) throw new UserError('Evento não encontrado.', 'evento_id');
    await db.query('UPDATE conversas SET evento_id = $2, cliente_id = $3, updated_at = now() WHERE id = $1', [conversa.id, eventoId, rows[0].cliente_id]);
    await registrarTimeline(
      db,
      { tenantId: user.tenantId, eventoId, usuarioId: user.id },
      'instagram',
      `Conversa do Instagram com ${nomeDoContato(conversa)} vinculada ao evento`,
      { conversa_id: conversa.id }
    );
  } else {
    await db.query('UPDATE conversas SET evento_id = NULL, cliente_id = NULL, updated_at = now() WHERE id = $1', [conversa.id]);
  }
}

/** Eventos para o select "Vincular a um evento": os mais recentes, com o cliente (até 200). */
export async function eventosParaVincular(db: Db): Promise<{ id: string; rotulo: string }[]> {
  const { rows } = await db.query<{ id: string; titulo: string | null; cliente: string | null; data_evento: string | null }>(
    `SELECT e.id, e.titulo, c.nome AS cliente, to_char(e.data_evento, 'DD/MM/YYYY') AS data_evento
       FROM eventos e LEFT JOIN clientes c ON c.id = e.cliente_id
      ORDER BY e.created_at DESC LIMIT 200`
  );
  return rows.map((e) => ({ id: e.id, rotulo: [e.titulo ?? 'Evento', e.cliente, e.data_evento].filter(Boolean).join(' · ') }));
}
