// Gestão dos usuários da empresa: papéis, ativação e convites.
import { z } from 'zod';
import type { Db } from '../lib/db';
import { type Role, type SessionUser } from '../lib/auth';
import { exigirLimite } from '../lib/planos/gating';
import { CONTAGEM_SQL } from './planos';
import { UserError, checkbox, requiredText } from '../lib/forms';
import { invalidateMembership } from '../lib/membership';
import { generateToken, hashToken } from '../lib/tokens';
import type { PageParams } from '../lib/pagination';
import { CONVITE_VALIDADE_DIAS, avisoDaMudanca, avisoDaRemocao, avisoDoCancelamento, type AvisoMembro, type ConviteFeito } from './jornadasEquipe';

export { CONVITE_VALIDADE_DIAS };

const roleEnum = z.enum(['owner', 'admin', 'usuario'], { error: 'Selecione o papel do usuário.' });

export const conviteSchema = z.object({
  nome: requiredText('Informe o nome da pessoa convidada.'),
  email: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v), z.email('E-mail inválido.')),
  role: roleEnum,
});

export const membroSchema = z.object({
  role: roleEnum,
  ativo: checkbox(),
});

export interface MembroRow {
  id: string;
  nome: string;
  email: string;
  role: Role;
  ativo: boolean;
  created_at: Date;
}

export interface ConviteRow {
  id: string;
  email: string;
  nome: string;
  role: Role;
  expira_em: Date;
  created_at: Date;
}

/** Papéis que o usuário logado pode atribuir. */
export function papeisAtribuiveis(actor: Pick<SessionUser, 'role'>): Role[] {
  return actor.role === 'owner' ? ['owner', 'admin', 'usuario'] : ['admin', 'usuario'];
}

export async function listarMembros(
  db: Db,
  filtros: { busca: string | null; papel: string | null },
  page: PageParams
): Promise<{ rows: MembroRow[]; total: number }> {
  const params = [filtros.busca, filtros.papel || null];
  const where = `WHERE ($1::text IS NULL OR u.nome ILIKE $1 OR u.email ILIKE $1) AND ($2::text IS NULL OR tu.role = $2)`;
  const { rows } = await db.query<MembroRow>(
    `SELECT u.id, u.nome, u.email, tu.role, tu.ativo, tu.created_at
       FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id
       ${where}
      ORDER BY tu.ativo DESC, lower(u.nome)
      LIMIT $3 OFFSET $4`,
    [...params, page.pageSize, page.offset]
  );
  const count = await db.query<{ total: number }>(
    `SELECT count(*) AS total FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id ${where}`,
    params
  );
  return { rows, total: count.rows[0].total };
}

export async function listarConvitesPendentes(db: Db): Promise<ConviteRow[]> {
  const { rows } = await db.query<ConviteRow>(
    `SELECT id, email, payload->>'nome' AS nome, payload->>'role' AS role, expira_em, created_at
       FROM auth_tokens
      WHERE tipo = 'convite' AND usado_em IS NULL
      ORDER BY created_at DESC`
  );
  return rows;
}

async function carregarMembro(db: Db, usuarioId: string) {
  const { rows } = await db.query<{ role: Role; ativo: boolean; nome: string; email: string; empresa: string }>(
    `SELECT tu.role, tu.ativo, u.nome, lower(u.email) AS email, t.nome AS empresa
       FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id JOIN tenants t ON t.id = tu.tenant_id
      WHERE tu.usuario_id = $1`,
    [usuarioId]
  );
  if (!rows[0]) throw new UserError('Usuário não encontrado.');
  return rows[0];
}

async function garantirOutroProprietario(db: Db, usuarioId: string) {
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(*) AS n FROM tenant_usuarios WHERE role = 'owner' AND ativo AND usuario_id <> $1`,
    [usuarioId]
  );
  if (!rows[0].n) throw new UserError('A empresa precisa de pelo menos um proprietário ativo.');
}

function exigirPermissaoSobre(actor: SessionUser, alvo: { role: Role }, novoRole?: Role) {
  if (actor.role !== 'owner' && (alvo.role === 'owner' || novoRole === 'owner')) {
    throw new UserError('Apenas proprietários podem gerenciar outros proprietários.');
  }
}

/** Devolve o aviso da jornada (papel alterado ou acesso desativado), para emitir depois do COMMIT. */
export async function atualizarMembro(db: Db, actor: SessionUser, usuarioId: string, input: z.infer<typeof membroSchema>): Promise<AvisoMembro | null> {
  if (usuarioId === actor.id && (input.role !== actor.role || !input.ativo)) {
    throw new UserError('Você não pode alterar o próprio papel nem desativar a si mesmo.');
  }
  const atual = await carregarMembro(db, usuarioId);
  exigirPermissaoSobre(actor, atual, input.role);
  if (atual.role === 'owner' && (input.role !== 'owner' || !input.ativo)) {
    await garantirOutroProprietario(db, usuarioId);
  }
  // Reativar ocupa uma vaga do plano (e limpa a marca de bloqueio por excedente)
  if (input.ativo && !atual.ativo) await exigirUsuarios(db, actor.tenantId);
  await db.query('UPDATE tenant_usuarios SET role = $1, ativo = $2, bloqueado_plano_em = CASE WHEN $2 THEN NULL ELSE bloqueado_plano_em END WHERE usuario_id = $3', [input.role, input.ativo, usuarioId]);
  invalidateMembership(usuarioId, actor.tenantId);
  return avisoDaMudanca(atual, { role: input.role, ativo: input.ativo }, {
    tenantId: actor.tenantId, empresa: atual.empresa, ator: actor.nome,
    pessoa: { id: usuarioId, nome: atual.nome, email: atual.email },
  });
}

/** Devolve o aviso da jornada (acesso removido), para emitir depois do COMMIT. */
export async function removerMembro(db: Db, actor: SessionUser, usuarioId: string): Promise<AvisoMembro> {
  if (usuarioId === actor.id) throw new UserError('Você não pode remover a si mesmo.');
  const atual = await carregarMembro(db, usuarioId);
  exigirPermissaoSobre(actor, atual);
  if (atual.role === 'owner') await garantirOutroProprietario(db, usuarioId);
  // Remove só o vínculo com a empresa: a conta pode pertencer a outras empresas.
  await db.query('DELETE FROM tenant_usuarios WHERE usuario_id = $1', [usuarioId]);
  invalidateMembership(usuarioId, actor.tenantId);
  return avisoDaRemocao({ tenantId: actor.tenantId, empresa: atual.empresa, pessoa: { id: usuarioId, nome: atual.nome, email: atual.email } });
}

async function nomeDaEmpresa(db: Db): Promise<string> {
  const { rows } = await db.query<{ nome: string }>('SELECT nome FROM tenants');
  return rows[0]?.nome ?? 'sua empresa';
}

/**
 * Grava o convite e devolve o que enviarConvite (server/jornadasEquipe.ts) manda DEPOIS do COMMIT: o evento da jornada
 * e, fora de 'live', o e-mail próprio.
 */
export async function convidarUsuario(db: Db, actor: SessionUser, input: z.infer<typeof conviteSchema>): Promise<ConviteFeito> {
  if (!papeisAtribuiveis(actor).includes(input.role)) {
    throw new UserError('Apenas proprietários podem convidar outros proprietários.');
  }
  const { rows: membro } = await db.query(
    'SELECT 1 FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id WHERE lower(u.email) = $1',
    [input.email]
  );
  if (membro.length) throw new UserError('Esta pessoa já faz parte da empresa.');
  await exigirUsuarios(db, actor.tenantId);

  const token = generateToken();
  // Substitui um convite pendente anterior para o mesmo e-mail (o lembrete dele é encerrado em enviarConvite)
  const { rows: antigos } = await db.query<{ id: string }>(
    `DELETE FROM auth_tokens WHERE tipo = 'convite' AND usado_em IS NULL AND lower(email) = $1 RETURNING id`, [input.email]
  );
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO auth_tokens (tipo, token_hash, email, tenant_id, payload, expira_em, criado_por)
     VALUES ('convite', $1, $2, app_tenant_id(), $3, now() + ($4 || ' days')::interval, $5)
     RETURNING id`,
    [hashToken(token), input.email, { nome: input.nome, role: input.role }, CONVITE_VALIDADE_DIAS, actor.id]
  );
  return {
    conviteId: rows[0].id, tenantId: actor.tenantId, empresa: await nomeDaEmpresa(db), email: input.email, nome: input.nome,
    role: input.role, token, remetente: actor.nome, reenvio: false, substituidos: antigos.map((a) => a.id),
  };
}

// Convite de proprietário é assunto de proprietário: admin não reenvia nem cancela (como não convida nem altera owners)
const SO_OWNER_MEXE_EM_OWNER = `($4 = 'owner' OR payload->>'role' IS DISTINCT FROM 'owner')`;

export async function reenviarConvite(db: Db, actor: SessionUser, conviteId: string): Promise<ConviteFeito> {
  const token = generateToken();
  const { rows } = await db.query<{ id: string; email: string; nome: string; role: Role }>(
    `UPDATE auth_tokens SET token_hash = $1, expira_em = now() + ($2 || ' days')::interval
      WHERE id = $3 AND tipo = 'convite' AND usado_em IS NULL AND ${SO_OWNER_MEXE_EM_OWNER}
      RETURNING id, email, payload->>'nome' AS nome, payload->>'role' AS role`,
    [hashToken(token), CONVITE_VALIDADE_DIAS, conviteId, actor.role]
  );
  if (!rows[0]) throw new UserError('Convite não encontrado.');
  const c = rows[0];
  return {
    conviteId: c.id, tenantId: actor.tenantId, empresa: await nomeDaEmpresa(db), email: c.email, nome: c.nome ?? '',
    role: c.role ?? 'usuario', token, remetente: actor.nome, reenvio: true,
  };
}

/** Apaga o convite pendente e devolve o aviso que encerra o lembrete dele (quem chama emite depois do COMMIT). */
export async function cancelarConvite(db: Db, actor: SessionUser, conviteId: string): Promise<AvisoMembro> {
  const { rows } = await db.query<{ id: string; email: string; nome: string | null }>(
    `DELETE FROM auth_tokens WHERE id = $1 AND tipo = 'convite' AND usado_em IS NULL AND ($2 = 'owner' OR payload->>'role' IS DISTINCT FROM 'owner')
     RETURNING id, email, payload->>'nome' AS nome`,
    [conviteId, actor.role]
  );
  if (!rows[0]) throw new UserError('Convite não encontrado.');
  return avisoDoCancelamento({ conviteId: rows[0].id, tenantId: actor.tenantId, nome: rows[0].nome ?? '', email: rows[0].email });
}

/** Limite de usuários do plano: vínculos ativos + convites pendentes. */
async function exigirUsuarios(db: Db, tenantId: string) {
  await exigirLimite(tenantId, 'usuarios', async () => Number((await db.query<{ n: number }>(CONTAGEM_SQL.usuarios)).rows[0]?.n ?? 0), 'usuários');
}
