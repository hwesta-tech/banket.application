// Acesso diário de cada usuário por empresa (acessos_dia), lido pelo Manager Hwesta em manager_ro.v_contas
// ("último acesso", "dias ativos nas últimas 4 semanas"). Chamado pelo middleware a cada requisição autenticada:
// grava no máximo uma vez a cada 10 min por usuário e processo (ultimo_em tem essa precisão) e nunca espera,
// pelo pool de métricas, que descarta sob pressão. Perder um acesso não afeta o app.
//
// O 1º acesso do dia do usuário na empresa (a linha do dia acabou de nascer) vira o evento de jornada session.login,
// com id estável login:<usuário>:<dia> (o mesmo usuário em duas empresas no mesmo dia gera um só evento).
import { gravarMetrica } from './db';
import { emSaoPaulo } from './planos/trial';
import { avisarJornada } from './hwesta/jornadas';

export const INTERVALO_ACESSO_MS = 10 * 60_000;

const ultimos = new Map<string, number>();

export function registrarAcesso(
  usuarioId: string,
  tenantId: string,
  agora = new Date(),
  pessoa?: { nome: string; email: string; role?: string }
): void {
  const chave = `${usuarioId}:${tenantId}`;
  const ultimo = ultimos.get(chave);
  if (ultimo !== undefined && agora.getTime() - ultimo < INTERVALO_ACESSO_MS) return;
  ultimos.set(chave, agora.getTime());
  const dia = emSaoPaulo(agora).data;
  gravarMetrica(
    `INSERT INTO acessos_dia (tenant_id, usuario_id, dia) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, usuario_id, dia) DO UPDATE SET ultimo_em = now()
     RETURNING (xmax = 0) AS novo`,
    [tenantId, usuarioId, dia],
    (r) => {
      if (!pessoa || !r.rows[0]?.novo) return;
      const contato = { role: pessoa.role || 'owner', name: pessoa.nome, email: pessoa.email, user_id: usuarioId };
      void avisarJornada('session.login', { account_id: tenantId, contact: contato, recipients: [contato] }, { id: `login:${usuarioId}:${dia}` });
    }
  );
}
