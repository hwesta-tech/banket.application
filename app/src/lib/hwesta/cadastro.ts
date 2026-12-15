// HCP — segurança do cadastro: consulta o Hwesta Manager antes de criar a conta e conta a ele o que foi barrado aqui.
// Motivo: sondagem de 14-15/12/2026 (SVG com script no Banket e contas falsas no Yosp, do mesmo autor).
//
// As regras (e-mail descartável barra; user-agent de script, IP, telefone e documento repetidos viram aviso à equipe)
// ficam no Manager, iguais para Banket, Yosp, Artabri e Embarke: POST /api/public/seguranca/cadastro
// (lib/seguranca-cadastro.js do Manager). Só roda no servidor.
//
// Manager fora do ar, lento ou sem a rota → o cadastro segue: esta camada não pode derrubar a venda.
import { managerFetch } from './client';

const TIMEOUT_MS = 3_000;
const ROTA = '/api/public/seguranca/cadastro';

export interface DadosCadastro {
  etapa?: 'cadastro' | 'ativacao';
  email?: string | null;
  nome?: string | null;
  telefone?: string | null;
  documento?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface AvaliacaoCadastro {
  bloqueado: boolean;
  /** Texto para o usuário, quando barrado. */
  mensagem?: string;
  /** Códigos dos motivos (descartavel, user_agent, ip_repetido, telefone_repetido…). */
  motivos: string[];
}

/** Bloqueios feitos aqui que o Manager registra e avisa (BLOQUEIOS_DO_APP, no Manager). */
export type CodigoBloqueio = 'documento_repetido' | 'limite_ip' | 'captcha_recusado' | 'captcha_indisponivel';

export function corpoDoCadastro(d: DadosCadastro) {
  return {
    etapa: d.etapa ?? 'cadastro',
    email: d.email || undefined,
    nome: d.nome || undefined,
    telefone: d.telefone || undefined,
    documento: d.documento || undefined,
    ip: d.ip && d.ip !== 'desconhecido' ? d.ip : undefined,
    user_agent: d.userAgent || undefined,
  };
}

/** Avalia o cadastro no Manager. Qualquer falha da chamada vale como "pode seguir". */
export async function avaliarCadastro(d: DadosCadastro): Promise<AvaliacaoCadastro> {
  const r = await managerFetch<{ decisao?: string; mensagem?: string; motivos?: { codigo: string }[] }>(ROTA, {
    method: 'POST',
    body: corpoDoCadastro(d),
    timeoutMs: TIMEOUT_MS,
  });
  if (!r.ok || !r.data) return { bloqueado: false, motivos: [] };
  return {
    bloqueado: r.data.decisao === 'bloquear',
    mensagem: typeof r.data.mensagem === 'string' ? r.data.mensagem : undefined,
    motivos: Array.isArray(r.data.motivos) ? r.data.motivos.map((m) => m.codigo) : [],
  };
}

// Um aviso por bloqueio e origem a cada hora: quem insiste do mesmo IP não vira uma enxurrada de registros.
const JANELA_MS = 60 * 60_000;
const jaAvisados = new Map<string, number>();

export function deveAvisar(chave: string, agora = Date.now()): boolean {
  const ultimo = jaAvisados.get(chave);
  if (ultimo !== undefined && agora - ultimo < JANELA_MS) return false;
  if (jaAvisados.size > 2000) jaAvisados.clear();
  jaAvisados.set(chave, agora);
  return true;
}

/** Conta ao Manager um bloqueio feito aqui. Não espera nem falha: chame sem await. */
export function registrarBloqueio(codigo: CodigoBloqueio, d: DadosCadastro, detalhe?: string): void {
  if (!deveAvisar(`${codigo}:${d.ip ?? ''}:${d.email ?? ''}`)) return;
  void managerFetch(ROTA, {
    method: 'POST',
    body: { ...corpoDoCadastro(d), bloqueio: { codigo, ...(detalhe ? { detalhe: detalhe.slice(0, 120) } : {}) } },
    timeoutMs: TIMEOUT_MS,
  }).catch(() => {});
}
