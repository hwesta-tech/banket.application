// Instagram conectado pela empresa (instagram_contas): conexão pelo callback do login do Instagram, desconexão e
// renovação dos tokens pelo agendador. O token fica cifrado (lib/cripto.ts) e nunca sai do servidor.
// A busca por ig_user_id (de qualquer empresa) usa a conexão de sistema: é o que o webhook e a checagem de conta
// já conectada em outra empresa precisam; o resto roda em withTenant.
import { systemQuery, withTenant, type Db } from '../lib/db';
import { cifrar, decifrar } from '../lib/cripto';
import { UserError } from '../lib/forms';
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
  username: string | null;
  nome: string | null;
  foto_url: string | null;
  token_expira_em: Date;
  webhook_ativo: boolean;
  ultimo_erro: string | null;
  conectado_em: Date;
  conectado_por_nome: string | null;
}

export async function contaInstagram(tenantId: string): Promise<ContaInstagram | null> {
  return withTenant(tenantId, async (db) => {
    const { rows } = await db.query<ContaInstagram>(
      `SELECT c.id, c.ig_user_id, c.username, c.nome, c.foto_url, c.token_expira_em, c.webhook_ativo, c.ultimo_erro,
              c.conectado_em, u.nome AS conectado_por_nome
         FROM instagram_contas c LEFT JOIN usuarios u ON u.id = c.conectado_por`
    );
    return rows[0] ?? null;
  });
}

/** Conclui a conexão: code → token de longa duração → perfil → grava → inscreve no webhook. */
export async function conectarInstagram(tenantId: string, usuarioId: string, code: string): Promise<{ username: string | null; webhook: boolean }> {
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

  await withTenant(tenantId, (db) =>
    db.query(
      `INSERT INTO instagram_contas (tenant_id, ig_user_id, ig_app_user_id, username, nome, foto_url, token, token_expira_em,
                                     token_renovado_em, escopos, webhook_ativo, ultimo_erro, conectado_por, conectado_em, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now(), $9, $10, $11, $12, now(), now())
       ON CONFLICT (tenant_id) DO UPDATE SET
         ig_user_id = EXCLUDED.ig_user_id, ig_app_user_id = EXCLUDED.ig_app_user_id, username = EXCLUDED.username,
         nome = EXCLUDED.nome, foto_url = EXCLUDED.foto_url, token = EXCLUDED.token, token_expira_em = EXCLUDED.token_expira_em,
         token_renovado_em = now(), escopos = EXCLUDED.escopos, webhook_ativo = EXCLUDED.webhook_ativo,
         ultimo_erro = EXCLUDED.ultimo_erro, conectado_por = EXCLUDED.conectado_por, conectado_em = now(), updated_at = now()`,
      [tenantId, perfil.user_id, curto.userId || null, perfil.username, perfil.name, perfil.profile_picture_url, cifrar(longo.token),
        longo.expiraEm, curto.escopos, webhook, erro, usuarioId]
    )
  );
  return { username: perfil.username, webhook };
}

export async function desconectarInstagram(tenantId: string): Promise<void> {
  const token = await withTenant(tenantId, async (db) => {
    const { rows } = await db.query<{ token: string }>('DELETE FROM instagram_contas RETURNING token');
    return rows[0] ? decifrar(rows[0].token) : null;
  });
  if (token) await cancelarWebhook(token).catch((err) => console.warn('[instagram] cancelar webhook:', err instanceof Error ? err.message : err));
}

/** Token (decifrado) e @ da conta conectada, dentro da transação da empresa; null sem conta. */
export async function tokenDaEmpresa(db: Db): Promise<{ token: string; igUserId: string; username: string | null } | null> {
  const { rows } = await db.query<{ token: string; ig_user_id: string; username: string | null; token_expira_em: Date }>(
    'SELECT token, ig_user_id, username, token_expira_em FROM instagram_contas LIMIT 1'
  );
  const c = rows[0];
  if (!c || new Date(c.token_expira_em).getTime() < Date.now()) return null;
  const token = decifrar(c.token);
  return token ? { token, igUserId: c.ig_user_id, username: c.username } : null;
}

/** Empresa dona da conta do Instagram (webhook: entry.id → tenant). */
export async function tenantDaContaInstagram(igUserId: string): Promise<string | null> {
  const { rows } = await systemQuery<{ tenant_id: string }>('SELECT tenant_id FROM instagram_contas WHERE ig_user_id = $1', [igUserId]);
  return rows[0]?.tenant_id ?? null;
}

/**
 * Renova os tokens que vencem em até 15 dias (renovados há mais de 24 h, exigência da Meta). Token vencido não
 * renova: a conta fica com o erro e a tela pede para conectar de novo. Idempotente entre as duas cores do deploy.
 */
export async function renovarTokensInstagram(): Promise<{ renovados: number; falhas: number }> {
  const { rows } = await systemQuery<{ id: string; token: string }>(
    `SELECT id, token FROM instagram_contas
      WHERE token_expira_em < now() + interval '15 days' AND token_expira_em > now()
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
