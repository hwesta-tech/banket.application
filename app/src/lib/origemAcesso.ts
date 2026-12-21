// De onde veio cada acesso com conta: IP real e navegador, gravados no cadastro (usuarios/tenants.cadastro_ip) e a
// cada sessão aberta (acessos_login). O Manager Hwesta lê em manager_ro.v_acessos_ip para mostrar o IP do cadastro e
// detectar abuso (migration 075).
//
// O IP é o de ipDaRequisicao (lib/rateLimit.ts): X-Real-IP posto pelo Nginx, que já trocou o IP do Cloudflare pelo do
// visitante (snippets/cloudflare-realip.conf); nunca o primeiro item do X-Forwarded-For, que o cliente forja.
// Valor que não é um IP (sem Nginx, "desconhecido") vira null: a coluna é inet.
import { isIP } from 'node:net';
import { gravarMetrica } from './db';
import { ipDaRequisicao } from './rateLimit';

export interface OrigemAcesso {
  ip: string | null;
  userAgent: string | null;
}

/** Como a sessão foi aberta (acessos_login.metodo). */
export type MetodoLogin = 'senha' | 'link' | 'google' | 'verificacao' | 'convite' | 'reivindicacao';

const MAX_USER_AGENT = 512;

/** IP válido (v4 ou v6, sem zona) ou null. Aceita o "::ffff:1.2.3.4" que o Node entrega e o reduz ao IPv4. */
export function ipValido(valor: string | null | undefined): string | null {
  const ip = valor?.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  return ip && isIP(ip) ? ip : null;
}

export function origemDoAcesso(request: Request, clientAddress?: string): OrigemAcesso {
  const ua = request.headers.get('user-agent')?.trim();
  return { ip: ipValido(ipDaRequisicao(request, clientAddress)), userAgent: ua ? ua.slice(0, MAX_USER_AGENT) : null };
}

/**
 * Registra uma sessão aberta. tenantId nulo = conta ainda sem empresa (segue para o cadastro complementar).
 * Não espera nem falha: pelo pool de métricas, como acessos_dia. Perder um registro não afeta o login.
 */
export function registrarLogin(usuarioId: string, tenantId: string | null, metodo: MetodoLogin, origem: OrigemAcesso): void {
  gravarMetrica(
    'INSERT INTO acessos_login (usuario_id, tenant_id, metodo, ip, user_agent) VALUES ($1, $2, $3, $4, $5)',
    [usuarioId, tenantId, metodo, origem.ip, origem.userAgent]
  );
}
