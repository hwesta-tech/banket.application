// Mensagens pré-definidas de cada conta do Instagram (recurso "Mensagens pré-definidas" ligado na conta): o usuário
// cadastra textos prontos e os insere na resposta do Direct no Inbox, com as variáveis aplicadas.
// Quem edita: proprietário/admin ou quem tem "Gerenciar" na conta (matriz instagram_acessos).
import { z } from 'zod';
import type { Db } from '../../lib/db';
import { isAdmin, type SessionUser } from '../../lib/auth';
import { UserError, checkbox, optionalUuid, requiredText } from '../../lib/forms';
import { LIMITE_TEXTO_INSTAGRAM } from '../../lib/instagram';
import { reordenar } from '../reordenar';
import { carregarEmpresa } from '../empresa';
import type { ConversaDetalhe } from '../conversas';

export const VARIAVEIS_MENSAGEM_PRONTA = {
  nome_cliente: 'Nome do cliente (ou o @ dele)',
  empresa: 'Nome da empresa',
  unidade: 'Unidade da conta (ou o nome da empresa)',
} as const;

export interface MensagemPronta {
  id: string;
  titulo: string;
  texto: string;
  ordem: number;
  ativo: boolean;
}

export interface ContaParaMensagens {
  id: string;
  ig_user_id: string;
  username: string | null;
  espaco_nome: string | null;
  mensagens_prontas_ativo: boolean;
  desconectado_em: Date | null;
}

const ehUuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);

/** Conta da empresa (pelo id da linha), com o que a tela das mensagens precisa. */
export async function contaParaMensagens(db: Db, contaId: string): Promise<ContaParaMensagens | null> {
  if (!ehUuid(contaId)) return null;
  const { rows } = await db.query<ContaParaMensagens>(
    `SELECT c.id, c.ig_user_id, c.username, e.nome AS espaco_nome, c.mensagens_prontas_ativo, c.desconectado_em
       FROM instagram_contas c LEFT JOIN espacos e ON e.id = c.espaco_id WHERE c.id = $1`,
    [contaId]
  );
  return rows[0] ?? null;
}

/** Proprietário/admin ou "Gerenciar" na conta. */
export async function podeEditarMensagens(db: Db, user: SessionUser, contaId: string): Promise<boolean> {
  if (isAdmin(user)) return true;
  if (!ehUuid(contaId)) return false;
  const { rows } = await db.query(
    `SELECT 1 FROM instagram_acessos WHERE conta_id = $1 AND usuario_id = $2 AND nivel = 'gerenciar'`,
    [contaId, user.id]
  );
  return rows.length > 0;
}

async function exigirEdicao(db: Db, user: SessionUser, contaId: string): Promise<void> {
  if (!(await podeEditarMensagens(db, user, contaId))) throw new UserError('Você não pode editar as mensagens desta conta do Instagram.');
}

/** Contas cujas mensagens o usuário pode editar (atalho "Mensagens prontas" do Inbox). */
export async function contasComMensagensEditaveis(db: Db, user: SessionUser): Promise<ContaParaMensagens[]> {
  const { rows } = await db.query<ContaParaMensagens>(
    `SELECT c.id, c.ig_user_id, c.username, e.nome AS espaco_nome, c.mensagens_prontas_ativo, c.desconectado_em
       FROM instagram_contas c LEFT JOIN espacos e ON e.id = c.espaco_id
      WHERE c.mensagens_prontas_ativo
        AND ($1::boolean OR EXISTS (SELECT 1 FROM instagram_acessos a WHERE a.conta_id = c.id AND a.usuario_id = $2 AND a.nivel = 'gerenciar'))
      ORDER BY c.conectado_em, c.id`,
    [isAdmin(user), user.id]
  );
  return rows;
}

export async function listarMensagensProntas(db: Db, contaId: string, apenasAtivas = false): Promise<MensagemPronta[]> {
  const { rows } = await db.query<MensagemPronta>(
    `SELECT id, titulo, texto, ordem, ativo FROM instagram_mensagens_prontas
      WHERE conta_id = $1 ${apenasAtivas ? 'AND ativo' : ''} ORDER BY ordem, lower(titulo)`,
    [contaId]
  );
  return rows;
}

export const mensagemProntaSchema = z.object({
  id: optionalUuid(),
  titulo: requiredText('Informe o título.', 80),
  texto: requiredText('Escreva a mensagem.', LIMITE_TEXTO_INSTAGRAM),
  ativo: checkbox(),
});

export async function salvarMensagemPronta(db: Db, user: SessionUser, contaId: string, input: z.infer<typeof mensagemProntaSchema>): Promise<string> {
  await exigirEdicao(db, user, contaId);
  if (!(await contaParaMensagens(db, contaId))) throw new UserError('Conta não encontrada.');
  if (input.id) {
    const r = await db.query(
      `UPDATE instagram_mensagens_prontas SET titulo = $3, texto = $4, ativo = $5, updated_at = now() WHERE id = $1 AND conta_id = $2`,
      [input.id, contaId, input.titulo, input.texto, input.ativo]
    );
    if (!r.rowCount) throw new UserError('Mensagem não encontrada.');
    return input.id;
  }
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO instagram_mensagens_prontas (tenant_id, conta_id, titulo, texto, ativo, ordem, criado_por)
     VALUES ($1, $2, $3, $4, $5, COALESCE((SELECT max(ordem) + 1 FROM instagram_mensagens_prontas WHERE conta_id = $2), 0), $6)
     RETURNING id`,
    [user.tenantId, contaId, input.titulo, input.texto, input.ativo, user.id]
  );
  return rows[0].id;
}

export async function excluirMensagemPronta(db: Db, user: SessionUser, contaId: string, id: string): Promise<void> {
  await exigirEdicao(db, user, contaId);
  if (!ehUuid(id)) throw new UserError('Mensagem não encontrada.');
  const r = await db.query('DELETE FROM instagram_mensagens_prontas WHERE id = $1 AND conta_id = $2', [id, contaId]);
  if (!r.rowCount) throw new UserError('Mensagem não encontrada.');
}

/** Nova ordem das mensagens de uma conta (todas precisam ser da conta). */
export async function reordenarMensagensProntas(db: Db, user: SessionUser, contaId: string, ids: string[]): Promise<void> {
  await exigirEdicao(db, user, contaId);
  const { rows } = await db.query<{ n: number }>(
    'SELECT count(*) AS n FROM instagram_mensagens_prontas WHERE conta_id = $1 AND id = ANY($2::uuid[])',
    [contaId, ids]
  );
  if (Number(rows[0]?.n) !== ids.length) throw new UserError('A lista mudou desde que a página foi aberta. Recarregue e tente de novo.');
  await reordenar(db, 'mensagens_prontas', ids);
}

/** Troca {variavel} pelo valor; variável desconhecida fica como está. */
export function aplicarVariaveisMensagem(texto: string, valores: Record<string, string>): string {
  return texto.replace(/\{([a-z_]+)\}/g, (todo, nome: string) => (nome in valores ? valores[nome] : todo));
}

/** Mensagens ativas da conta da conversa, com as variáveis aplicadas (select "Inserir mensagem pronta"). */
export async function mensagensProntasDaConversa(db: Db, conversa: ConversaDetalhe): Promise<{ id: string; titulo: string; texto: string }[]> {
  if (conversa.canal !== 'instagram' || !conversa.ig_conta_id) return [];
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM instagram_contas WHERE ig_user_id = $1 AND mensagens_prontas_ativo',
    [conversa.ig_conta_id]
  );
  if (!rows[0]) return [];
  const mensagens = await listarMensagensProntas(db, rows[0].id, true);
  if (!mensagens.length) return [];
  const empresa = (await carregarEmpresa(db)).nome;
  const valores = {
    nome_cliente: conversa.ig_nome ?? (conversa.ig_username ? `@${conversa.ig_username}` : ''),
    empresa,
    unidade: conversa.ig_unidade ?? empresa,
  };
  return mensagens.map((m) => ({ id: m.id, titulo: m.titulo, texto: aplicarVariaveisMensagem(m.texto, valores) }));
}

/** POST dos formulários das mensagens (aba da conta e atalho do Inbox): salvar ou excluir. */
export async function acaoMensagemPronta(db: Db, user: SessionUser, contaId: string, data: Record<string, unknown>): Promise<string> {
  const id = typeof data.id === 'string' && data.id ? data.id : null;
  if (data._action === 'delete' && id) {
    await excluirMensagemPronta(db, user, contaId, id);
    return 'Mensagem excluída.';
  }
  await salvarMensagemPronta(db, user, contaId, mensagemProntaSchema.parse(data));
  return id ? 'Mensagem atualizada.' : 'Mensagem criada.';
}
