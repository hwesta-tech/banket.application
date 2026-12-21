// Atividade por hora de cada usuário na empresa (atividade_hora), lida pelo Manager Hwesta em
// manager_ro.v_atividade_hora para detectar abuso (volume alto de acesso, automação, exportação em massa). O Banket não
// tem tabela de auditoria: conta as requisições autenticadas que passam pelo middleware.
//
// Conta em memória e grava a cada minuto, numa só consulta, pelo pool de métricas (que descarta sob pressão): nunca
// espera nem falha a requisição. Com duas cores no ar (blue-green) as duas somam na mesma linha.
import { gravarMetrica } from './db';

export const INTERVALO_GRAVACAO_MS = 60_000;
const MAX_PENDENTES = 5_000;

// Fora da contagem: arquivos enviados (cada página carrega vários) e a consulta do Inbox ao vivo (a cada 0,5–4 s com a
// aba aberta: mediria a aba, não a pessoa).
const IGNORADAS = [/^\/uploads\//, /^\/_/, /^\/api\/inbox\/carimbo$/];
// Exportações e downloads de dados: CSVs (eventos, financeiro, respostas de formulário, lista de compras), PDFs
// (proposta, documento, lista de compras) e o contexto enviado à IA.
const EXPORTACOES = [/\/exportar$/, /\/respostas-exportar$/, /\/pdf$/, /\/ia-contexto\/[^/]+$/];

export type TipoRequisicao = 'ignorar' | 'evento' | 'exportacao';

export function classificarRequisicao(pathname: string): TipoRequisicao {
  const caminho = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  if (IGNORADAS.some((re) => re.test(caminho))) return 'ignorar';
  return EXPORTACOES.some((re) => re.test(caminho)) ? 'exportacao' : 'evento';
}

type Contagem = { tenantId: string; usuarioId: string; hora: string; eventos: number; exportacoes: number };
const pendentes = new Map<string, Contagem>();
let timer: ReturnType<typeof setInterval> | null = null;

/** Início da hora (UTC) em ISO: a mesma hora em qualquer fuso. */
export function inicioDaHora(agora: Date): string {
  const d = new Date(agora.getTime());
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

export function registrarAtividade(usuarioId: string, tenantId: string, pathname: string, agora = new Date()): void {
  const tipo = classificarRequisicao(pathname);
  if (tipo === 'ignorar') return;
  const hora = inicioDaHora(agora);
  const chave = `${tenantId}:${usuarioId}:${hora}`;
  let c = pendentes.get(chave);
  if (!c) pendentes.set(chave, (c = { tenantId, usuarioId, hora, eventos: 0, exportacoes: 0 }));
  c.eventos += 1;
  if (tipo === 'exportacao') c.exportacoes += 1;
  if (pendentes.size >= MAX_PENDENTES) gravarAtividade();
  else if (!timer) {
    timer = setInterval(gravarAtividade, INTERVALO_GRAVACAO_MS);
    timer.unref?.();
  }
}

/** Grava o que foi contado desde a última vez (uma consulta, soma ao que já estava na hora). */
export function gravarAtividade(): void {
  if (!pendentes.size) return;
  const linhas = [...pendentes.values()];
  pendentes.clear();
  gravarMetrica(
    `INSERT INTO atividade_hora (tenant_id, usuario_id, hora, requisicoes, exportacoes)
     SELECT x.* FROM unnest($1::uuid[], $2::uuid[], $3::timestamptz[], $4::int[], $5::int[]) AS x(t, u, h, r, e)
      -- empresa ou usuário apagado no meio do minuto não derruba o lote inteiro pela FK
      WHERE EXISTS (SELECT 1 FROM tenants WHERE id = x.t) AND EXISTS (SELECT 1 FROM usuarios WHERE id = x.u)
     ON CONFLICT (tenant_id, usuario_id, hora) DO UPDATE
       SET requisicoes = atividade_hora.requisicoes + EXCLUDED.requisicoes,
           exportacoes = atividade_hora.exportacoes + EXCLUDED.exportacoes`,
    [
      linhas.map((l) => l.tenantId),
      linhas.map((l) => l.usuarioId),
      linhas.map((l) => l.hora),
      linhas.map((l) => l.eventos),
      linhas.map((l) => l.exportacoes),
    ]
  );
}
