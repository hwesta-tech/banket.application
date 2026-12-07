// Instagram conectado pela empresa (instagram_contas): várias contas por empresa (uma por unidade/filial, migration
// 060), conexão pelo callback do login do Instagram, desconexão, unidade e renovação dos tokens pelo agendador. O token fica cifrado (lib/cripto.ts) e nunca sai do servidor.
// A busca por ig_user_id (de qualquer empresa) usa a conexão de sistema: é o que o webhook e a checagem de conta
// já conectada em outra empresa precisam; o resto roda em withTenant.
import { systemQuery, withTenant, type Db } from '../lib/db';
import { cifrar, decifrar } from '../lib/cripto';
import { UserError } from '../lib/forms';
import { exigir } from '../lib/planos/gating';
import {
  cancelarWebhook,
  inscreverWebhook,
  perfilInstagram,
  renovarTokenInstagram,
  tokenLongaDuracao,
  trocarCodigoInstagram,
} from '../lib/instagram';

export interface ContaInstagram {
  id: string;
  ig_user_id: string;
  espaco_id: string | null;
  espaco_nome: string | null;
  username: string | null;
  nome: string | null;
  foto_url: string | null;
  token_expira_em: Date;
  webhook_ativo: boolean;
  ultimo_erro: string | null;
  conectado_em: Date;
  desconectado_em: Date | null;
  conectado_por_nome: string | null;
  mensagens_prontas_ativo: boolean;
  fluxo_proposta_ativo: boolean;
  atendimento_automatico_ativo: boolean;
}

/** Contas da empresa (conectadas e desligadas), na ordem da conexão. */
export async function contasInstagram(tenantId: string): Promise<ContaInstagram[]> {
  return withTenant(tenantId, async (db) => {
    const { rows } = await db.query<ContaInstagram>(
      `SELECT c.id, c.ig_user_id, c.espaco_id, e.nome AS espaco_nome, c.username, c.nome, c.foto_url, c.token_expira_em,
              c.webhook_ativo, c.ultimo_erro, c.conectado_em, c.desconectado_em, u.nome AS conectado_por_nome,
              c.mensagens_prontas_ativo, c.fluxo_proposta_ativo, c.atendimento_automatico_ativo
         FROM instagram_contas c LEFT JOIN usuarios u ON u.id = c.conectado_por LEFT JOIN espacos e ON e.id = c.espaco_id
        ORDER BY c.conectado_em, c.id`
    );
    return rows;
  });
}

/**
 * Conclui a conexão: code → token de longa duração → perfil → grava → inscreve no webhook. A mesma conta conectada de
 * novo só atualiza a linha (token, perfil); outra conta vira mais uma linha da empresa.
 */
export async function conectarInstagram(tenantId: string, usuarioId: string, code: string): Promise<{ username: string | null; webhook: boolean; nova: boolean }> {
  const curto = await trocarCodigoInstagram(code);
  const longo = await tokenLongaDuracao(curto.token);
  const perfil = await perfilInstagram(longo.token);

  const { rows: outra } = await systemQuery<{ tenant_id: string }>('SELECT tenant_id FROM instagram_contas WHERE ig_user_id = $1', [perfil.user_id]);
  if (outra[0] && outra[0].tenant_id !== tenantId) {
    throw new UserError('Esta conta do Instagram já está conectada a outra empresa no Banket. Desconecte lá antes de conectar aqui.');
  }

  let webhook = true;
  let erro: string | null = null;
  try {
    await inscreverWebhook(longo.token);
  } catch (err) {
    webhook = false;
    erro = `Inscrição no webhook: ${err instanceof Error ? err.message : String(err)}`;
    console.error('[instagram] inscrição no webhook falhou', perfil.user_id, erro);
  }

  await withTenant(tenantId, async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO instagram_contas (tenant_id, ig_user_id, ig_app_user_id, username, nome, foto_url, token, token_expira_em,
                                     token_renovado_em, escopos, webhook_ativo, ultimo_erro, conectado_por, conectado_em, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9, $10, $11, $12, now(), now())
       ON CONFLICT (ig_user_id) DO UPDATE SET
         ig_app_user_id = EXCLUDED.ig_app_user_id, username = EXCLUDED.username,
         nome = EXCLUDED.nome, foto_url = EXCLUDED.foto_url, token = EXCLUDED.token, token_expira_em = EXCLUDED.token_expira_em,
         token_renovado_em = now(), escopos = EXCLUDED.escopos, webhook_ativo = EXCLUDED.webhook_ativo,
         ultimo_erro = EXCLUDED.ultimo_erro, conectado_por = EXCLUDED.conectado_por, conectado_em = now(),
         desconectado_em = NULL, updated_at = now()
       RETURNING id`,
      [tenantId, perfil.user_id, curto.userId || null, perfil.username, perfil.name, perfil.profile_picture_url, cifrar(longo.token),
        longo.expiraEm, curto.escopos, webhook, erro, usuarioId]
    );
    // Padrão da matriz: quem conectou e os proprietários gerenciam; reconectar mantém o que já estava definido
    await db.query(
      `INSERT INTO instagram_acessos (tenant_id, conta_id, usuario_id, nivel)
       SELECT $1, $2, tu.usuario_id, 'gerenciar' FROM tenant_usuarios tu
        WHERE tu.ativo AND (tu.role = 'owner' OR tu.usuario_id = $3)
       ON CONFLICT DO NOTHING`,
      [tenantId, rows[0].id, usuarioId]
    );
  });
  return { username: perfil.username, webhook, nova: !outra[0] };
}

/**
 * Desliga a conta sem apagar: o token sai, o webhook é cancelado e as mensagens param de chegar; o histórico e a
 * matriz de permissões ficam para quando a mesma conta for conectada de novo.
 */
export async function desconectarInstagram(tenantId: string, contaId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(contaId)) throw new UserError('Conta não encontrada.');
  const token = await withTenant(tenantId, async (db) => {
    const { rows } = await db.query<{ token: string | null }>(
      `UPDATE instagram_contas n SET token = NULL, webhook_ativo = false, desconectado_em = now(), updated_at = now()
         FROM instagram_contas o WHERE n.id = o.id AND n.id = $1 RETURNING o.token`,
      [contaId]
    );
    if (!rows[0]) throw new UserError('Conta não encontrada.');
    return decifrar(rows[0].token);
  });
  if (token) await cancelarWebhook(token).catch((err) => console.warn('[instagram] cancelar webhook:', err instanceof Error ? err.message : err));
}

/** Unidade (espaço) da conta; null = sem unidade. O espaço precisa ser da empresa (FK não passa pelo RLS). */
export async function definirUnidadeInstagram(tenantId: string, contaId: string, espacoId: string | null): Promise<void> {
  await withTenant(tenantId, async (db) => {
    if (espacoId) {
      const { rows } = await db.query('SELECT 1 FROM espacos WHERE id = $1', [espacoId]);
      if (!rows[0]) throw new UserError('Unidade não encontrada.', 'espaco_id');
    }
    const r = await db.query('UPDATE instagram_contas SET espaco_id = $2, updated_at = now() WHERE id = $1', [contaId, espacoId]);
    if (!r.rowCount) throw new UserError('Conta não encontrada.');
  });
}

/** Token (decifrado) e @ de uma conta da empresa (pelo id do Instagram), dentro da transação; null sem conta ou vencida. */
export async function tokenDaConta(db: Db, igUserId: string): Promise<{ token: string; igUserId: string; username: string | null } | null> {
  const { rows } = await db.query<{ token: string | null; ig_user_id: string; username: string | null; token_expira_em: Date }>(
    'SELECT token, ig_user_id, username, token_expira_em FROM instagram_contas WHERE ig_user_id = $1 AND token IS NOT NULL',
    [igUserId]
  );
  const c = rows[0];
  if (!c || new Date(c.token_expira_em).getTime() < Date.now()) return null;
  const token = decifrar(c.token);
  return token ? { token, igUserId: c.ig_user_id, username: c.username } : null;
}

/** Empresa dona da conta do Instagram (webhook: entry.id → tenant). */
export async function tenantDaContaInstagram(igUserId: string): Promise<string | null> {
  const { rows } = await systemQuery<{ tenant_id: string }>(
    'SELECT tenant_id FROM instagram_contas WHERE ig_user_id = $1 AND desconectado_em IS NULL',
    [igUserId]
  );
  return rows[0]?.tenant_id ?? null;
}

/**
 * Renova os tokens que vencem em até 15 dias (renovados há mais de 24 h, exigência da Meta). Token vencido não
 * renova: a conta fica com o erro e a tela pede para conectar de novo. Idempotente entre as duas cores do deploy.
 */
export async function renovarTokensInstagram(): Promise<{ renovados: number; falhas: number }> {
  const { rows } = await systemQuery<{ id: string; token: string }>(
    `SELECT id, token FROM instagram_contas
      WHERE token IS NOT NULL AND token_expira_em < now() + interval '15 days' AND token_expira_em > now()
        AND token_renovado_em < now() - interval '1 day'`
  );
  let renovados = 0;
  let falhas = 0;
  for (const c of rows) {
    const atual = decifrar(c.token);
    if (!atual) continue;
    try {
      const novo = await renovarTokenInstagram(atual);
      await systemQuery(
        'UPDATE instagram_contas SET token = $2, token_expira_em = $3, token_renovado_em = now(), ultimo_erro = NULL, updated_at = now() WHERE id = $1',
        [c.id, cifrar(novo.token), novo.expiraEm]
      );
      renovados++;
    } catch (err) {
      falhas++;
      const msg = `Renovação do token: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500);
      await systemQuery('UPDATE instagram_contas SET ultimo_erro = $2, updated_at = now() WHERE id = $1', [c.id, msg]);
    }
  }
  return { renovados, falhas };
}

// ---------------------------------------------------------------------------
// Matriz de permissões: usuário × conta, nível 'ver' ou 'gerenciar' (sem linha = sem acesso). Vale para todos os
// papéis; só owner/admin editam (Configurações › Integrações).
// ---------------------------------------------------------------------------
export type NivelAcessoInstagram = 'ver' | 'gerenciar';

export interface MatrizInstagram {
  usuarios: { id: string; nome: string; email: string; role: string }[];
  /** contaId → usuarioId → nível */
  acessos: Record<string, Record<string, NivelAcessoInstagram>>;
}

export async function matrizInstagram(tenantId: string): Promise<MatrizInstagram> {
  return withTenant(tenantId, async (db) => {
    const { rows: usuarios } = await db.query<MatrizInstagram['usuarios'][number]>(
      `SELECT u.id, u.nome, u.email, tu.role FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id
        WHERE tu.ativo ORDER BY CASE tu.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, lower(u.nome)`
    );
    const { rows } = await db.query<{ conta_id: string; usuario_id: string; nivel: NivelAcessoInstagram }>(
      'SELECT conta_id, usuario_id, nivel FROM instagram_acessos'
    );
    const acessos: MatrizInstagram['acessos'] = {};
    for (const a of rows) (acessos[a.conta_id] ??= {})[a.usuario_id] = a.nivel;
    return { usuarios, acessos };
  });
}

/**
 * Grava a matriz inteira enviada pelo formulário (campos `acesso:<contaId>:<usuarioId>` = '' | ver | gerenciar).
 * Só aceita contas e usuários ativos da empresa; o que não veio no formulário não muda.
 */
export async function salvarMatrizInstagram(tenantId: string, dados: Record<string, unknown>): Promise<number> {
  return withTenant(tenantId, async (db) => {
    const { rows: contas } = await db.query<{ id: string }>('SELECT id FROM instagram_contas');
    const { rows: usuarios } = await db.query<{ usuario_id: string }>('SELECT usuario_id FROM tenant_usuarios WHERE ativo');
    const contasOk = new Set(contas.map((c) => c.id));
    const usuariosOk = new Set(usuarios.map((u) => u.usuario_id));
    let alteradas = 0;
    for (const [chave, valor] of Object.entries(dados)) {
      const m = /^acesso:([0-9a-f-]{36}):([0-9a-f-]{36})$/i.exec(chave);
      if (!m || !contasOk.has(m[1]) || !usuariosOk.has(m[2])) continue;
      const nivel = valor === 'ver' || valor === 'gerenciar' ? valor : null;
      const r = nivel
        ? await db.query(
            `INSERT INTO instagram_acessos (tenant_id, conta_id, usuario_id, nivel) VALUES ($1, $2, $3, $4)
             ON CONFLICT (conta_id, usuario_id) DO UPDATE SET nivel = EXCLUDED.nivel, updated_at = now()
             WHERE instagram_acessos.nivel <> EXCLUDED.nivel`,
            [tenantId, m[1], m[2], nivel]
          )
        : await db.query('DELETE FROM instagram_acessos WHERE conta_id = $1 AND usuario_id = $2', [m[1], m[2]]);
      alteradas += r.rowCount ?? 0;
    }
    return alteradas;
  });
}

// ---------------------------------------------------------------------------
// Recursos por conta (chaves do card da conta; cada uma ligada vira um card na aba da conta)
// ---------------------------------------------------------------------------
export const RECURSOS_CONTA_INSTAGRAM = {
  mensagens_prontas: { coluna: 'mensagens_prontas_ativo', rotulo: 'Mensagens pré-definidas', disponivel: true, plano: null },
  fluxo_proposta: { coluna: 'fluxo_proposta_ativo', rotulo: 'Fluxo de geração de proposta', disponivel: true, plano: 'instagram_automacao_mes' },
  atendimento_automatico: { coluna: 'atendimento_automatico_ativo', rotulo: 'Atendimento automático', disponivel: false, plano: 'instagram_automacao_mes' },
} as const;
export type RecursoContaInstagram = keyof typeof RECURSOS_CONTA_INSTAGRAM;

/** Liga/desliga um recurso da conta (owner/admin; a rota confere o papel). */
export async function alternarRecursoInstagram(tenantId: string, contaId: string, recurso: RecursoContaInstagram, ativo: boolean): Promise<void> {
  const r = RECURSOS_CONTA_INSTAGRAM[recurso];
  if (!r) throw new UserError('Recurso desconhecido.');
  if (!r.disponivel && ativo) throw new UserError(`${r.rotulo} ainda não está disponível.`);
  if (ativo && r.plano) await exigir(tenantId, r.plano, 'Mensagens automáticas no Instagram');
  await withTenant(tenantId, async (db) => {
    const res = await db.query(`UPDATE instagram_contas SET ${r.coluna} = $2, updated_at = now() WHERE id = $1`, [contaId, ativo]);
    if (!res.rowCount) throw new UserError('Conta não encontrada.');
  });
}
