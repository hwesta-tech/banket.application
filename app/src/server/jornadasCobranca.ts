// Eventos de cobrança das Jornadas do Manager Hwesta (Matriz A, grupos 5, 6 e 7): teste grátis, assinatura do Stripe,
// faturas e rebaixamento para o plano Busca. Mesmo contrato de lib/hwesta/jornadas.ts: o Banket avisa o fato depois do
// COMMIT e, quando o modo do evento é 'live', deixa de mandar o próprio e-mail (quem chama decide pelo modo devolvido).
//
// Contato = o proprietário mais antigo (o mesmo e-mail do account.created, para o Manager ligar a pessoa); os demais
// proprietários e administradores vão em recipients (role owner/admin), para a jornada incluí-los pelo papel. O
// telefone só vai quando a empresa ligou os avisos no WhatsApp (Configurações › Empresa): é o número que ela autorizou.
//
// Nunca lança: em qualquer falha devolve 'off' e quem chama manda o e-mail próprio.
import { systemQuery } from '../lib/db';
import { appUrl } from '../lib/mail';
import { avisarJornada, type ContatoJornada, type ModoJornada } from '../lib/hwesta/jornadas';
import { diferencaDias, emSaoPaulo, somarDias } from '../lib/planos/trial';
import { DIAS_TENTATIVAS_CARTAO } from '../lib/planos/cobranca';

export type DadosJornada = Record<string, string | number | boolean | null>;

export const dataBR = (iso: string | null | undefined): string => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '');
export const dataDe = (d: Date | null | undefined): string => (d ? dataBR(emSaoPaulo(d).data) : '');
export const brl = (v: number | null | undefined): string =>
  v == null ? '' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** "cartão final 4242" ou "Pix" (texto que completa "a forma de pagamento é …"). */
export function formaPagamentoTexto(forma: string | null | undefined, final?: string | null): string {
  if (forma === 'pix') return 'Pix';
  if (forma === 'cartao') return final ? `cartão final ${final}` : 'cartão de crédito';
  return '';
}

export const periodicidadeTexto = (ciclo: string | null | undefined): string => (ciclo === 'ano' ? 'anual' : ciclo === 'mes' ? 'mensal' : '');

/**
 * Data em que a empresa volta ao plano Busca se a fatura não for paga (regra de lib/planos/cobranca.ts): Pix às 12h do
 * dia seguinte ao vencimento; cartão depois das novas tentativas do Stripe (teto de DIAS_TENTATIVAS_CARTAO).
 */
export function dataDoRebaixamento(vencimento: string, pix: boolean): string {
  return dataBR(somarDias(pix ? vencimento : somarDias(vencimento, DIAS_TENTATIVAS_CARTAO), 1));
}

/**
 * Cartão vencendo: a validade MM/AA vale até o fim do mês; avisa a partir de 30 dias antes desse fim (e só enquanto
 * não venceu). Devolve o último dia de validade (YYYY-MM-DD) ou null.
 */
export function cartaoVencendo(validade: string | null | undefined, hoje: string): string | null {
  const m = /^(\d{2})\/(\d{2})$/.exec(validade ?? '');
  if (!m) return null;
  const mes = Number(m[1]);
  const ano = 2000 + Number(m[2]);
  if (mes < 1 || mes > 12) return null;
  const ultimo = new Date(Date.UTC(ano, mes, 0)).toISOString().slice(0, 10);
  if (hoje > ultimo) return null;
  return somarDias(hoje, 30) >= ultimo ? ultimo : null;
}

interface Pessoa {
  id: string;
  nome: string;
  email: string;
  role: string;
  empresa: string;
  whatsapp: string | null;
}

const SQL_PESSOAS = `
  SELECT u.id, u.nome, lower(u.email) AS email, tu.role, t.nome AS empresa,
         CASE WHEN c.whatsapp_avisos_ativo THEN NULLIF(c.whatsapp_avisos, '') END AS whatsapp
    FROM tenant_usuarios tu
    JOIN usuarios u ON u.id = tu.usuario_id
    JOIN tenants t ON t.id = tu.tenant_id
    LEFT JOIN configuracoes_tenant c ON c.tenant_id = t.id
   WHERE tu.tenant_id = $1 AND tu.ativo AND tu.role IN ('owner', 'admin') AND u.email_verificado_em IS NOT NULL
   ORDER BY (tu.role = 'owner') DESC, tu.created_at`;

/** Contato (proprietário mais antigo) e destinatários (proprietários e administradores) da empresa. */
export function montarPessoas(rows: Pessoa[]): { contato: ContatoJornada; recipients: ContatoJornada[]; empresa: string } | null {
  if (!rows.length || rows[0].role !== 'owner') return null;
  const pessoa = (p: Pessoa, comTelefone: boolean): ContatoJornada => ({
    role: p.role,
    name: p.nome.trim(),
    email: p.email.trim(),
    user_id: p.id,
    ...(comTelefone && p.whatsapp ? { phone: p.whatsapp } : {}),
  });
  const contato = pessoa(rows[0], true);
  return { contato, recipients: [contato, ...rows.slice(1).map((p) => pessoa(p, false))], empresa: rows[0].empresa };
}

/** Proprietários e administradores da empresa (conexão de sistema); null sem proprietário com e-mail confirmado. */
export async function pessoasDaEmpresa(tenantId: string) {
  const { rows } = await systemQuery<Pessoa>(SQL_PESSOAS, [tenantId]);
  return montarPessoas(rows);
}

/**
 * Avisa um evento de cobrança da empresa. `id` estável (o Manager e a fila não repetem o mesmo id). Os dados recebem
 * nome_conta e link_faturamento por padrão. Sem primeiro_nome: o aviso vai ao proprietário e aos administradores, e o
 * Manager monta o primeiro nome de cada destinatário (um primeiro_nome aqui valeria para todos, com o nome do dono).
 * Devolve o modo do evento ('off' em falha).
 */
export async function avisarCobranca(evento: string, tenantId: string, id: string, dados: DadosJornada = {}): Promise<ModoJornada> {
  try {
    const pessoas = await pessoasDaEmpresa(tenantId);
    if (!pessoas) return 'off';
    return await avisarJornada(
      evento,
      {
        account_id: tenantId,
        contact: pessoas.contato,
        recipients: pessoas.recipients,
        data: {
          nome_conta: pessoas.empresa,
          link_faturamento: appUrl('/configuracoes/financeiro'),
          ...dados,
        },
      },
      { id: id.slice(0, 120) }
    );
  } catch (err) {
    console.error('[jornadas] cobrança:', evento, (err as Error).message);
    return 'off';
  }
}

// ---------------------------------------------------------------------------
// Situação da empresa trocada pelo Manager (HCP PATCH /status; lib/hwesta/adapter.ts)
// ---------------------------------------------------------------------------

/** Política de privacidade, item 5: após o encerramento, os dados são excluídos em até 90 dias. */
export const DIAS_DADOS_APOS_ENCERRAMENTO = 90;
/** Empresa encerrada não entra no sistema: reativar é falar com a equipe. */
export const LINK_REATIVAR = 'mailto:contato@banket.com.br?subject=Reativar%20a%20conta';

/** account.closed ao cancelar; account.reactivated ao voltar de suspensa ou cancelada. Só na mudança de fato. */
export function eventoDoStatus(antes: string | null | undefined, depois: string, agora = new Date()):
  { evento: string; dados: DadosJornada } | null {
  if (antes === depois) return null;
  if (depois === 'canceled') {
    const hoje = emSaoPaulo(agora).data;
    return { evento: 'account.closed', dados: {
      data_fim_acesso: dataBR(hoje), data_exclusao_dados: dataBR(somarDias(hoje, DIAS_DADOS_APOS_ENCERRAMENTO)), link_planos: LINK_REATIVAR,
    } };
  }
  if (depois === 'active' && (antes === 'suspended' || antes === 'canceled')) {
    return { evento: 'account.reactivated', dados: { link_painel: appUrl('/') } };
  }
  return null;
}

/** Avisa a mudança de situação (um aviso por mudança: o minuto entra no id). Nunca lança. */
export async function avisarStatusDaEmpresa(tenantId: string, antes: string | null | undefined, depois: string, nomePlano: string | null): Promise<ModoJornada> {
  const agora = new Date();
  const e = eventoDoStatus(antes, depois, agora);
  if (!e) return 'off';
  const dados = e.evento === 'account.reactivated' ? { ...e.dados, nome_plano: nomePlano ?? '' } : e.dados;
  return avisarCobranca(e.evento, tenantId, `status:${tenantId}:${depois}:${agora.toISOString().slice(0, 16)}`, dados);
}

// ---------------------------------------------------------------------------
// Varredura do agendador: lembrete de vencimento do Pix (D-1) e cartão vencendo (30 dias antes)
// ---------------------------------------------------------------------------

/**
 * billing.invoice_due_soon: fatura Pix em aberto da assinatura atual que vence amanhã (a partir das 9h SP).
 * billing.card_expiring: assinatura no cartão cujo cartão vence nos próximos 30 dias.
 * Ids estáveis por fatura e por validade: as duas cores do blue-green podem rodar juntas. Devolve quantos avisou.
 */
export async function varrerCobrancaJornadas(agora = new Date()): Promise<number> {
  const { data: hoje, hora } = emSaoPaulo(agora);
  if (hora < 9) return 0;
  let n = 0;

  const { rows: faturas } = await systemQuery<{ tenant_id: string; stripe_id: string; valor: number; vencimento: string; plano_nome: string | null }>(
    `SELECT f.tenant_id, f.stripe_id, f.valor_restante AS valor, to_char(f.vencimento, 'YYYY-MM-DD') AS vencimento, p.nome AS plano_nome
       FROM assinatura_faturas f
       JOIN tenants t ON t.id = f.tenant_id AND t.stripe_assinatura_id = f.assinatura_id
       LEFT JOIN planos p ON p.id = COALESCE(f.plano_id, t.plano_pendente_id, t.plano_id)
      WHERE f.status = 'open' AND f.cobranca = 'send_invoice' AND f.valor_restante > 0 AND f.vencimento = $1::date`,
    [somarDias(hoje, 1)]
  );
  for (const f of faturas) {
    const modo = await avisarCobranca('billing.invoice_due_soon', f.tenant_id, `fatura_vencendo:${f.stripe_id}`, {
      nome_plano: f.plano_nome ?? '',
      valor_fatura: brl(f.valor),
      data_vencimento: dataBR(f.vencimento),
      data_suspensao: dataDoRebaixamento(f.vencimento, true),
      link_fatura: appUrl(`/configuracoes/financeiro/pagar/${f.stripe_id}`),
    });
    if (modo !== 'off') n++;
  }

  const { rows: cartoes } = await systemQuery<{ id: string; cartao_final: string | null; cartao_validade: string | null; periodo_fim: Date | null }>(
    `SELECT t.id, t.cartao_final, t.cartao_validade, t.periodo_fim FROM tenants t
      WHERE t.forma_pagamento = 'cartao' AND t.cartao_validade IS NOT NULL AND NOT t.cancelar_no_fim
        AND t.stripe_assinatura_status IN ('active', 'trialing', 'past_due')`
  );
  for (const c of cartoes) {
    if (!cartaoVencendo(c.cartao_validade, hoje)) continue;
    const modo = await avisarCobranca('billing.card_expiring', c.id, `cartao_vencendo:${c.id}:${c.cartao_final}:${c.cartao_validade}`, {
      final_cartao: c.cartao_final ?? '',
      validade_cartao: c.cartao_validade ?? '',
      data_proxima_cobranca: dataDe(c.periodo_fim),
      link_pagamento: appUrl('/configuracoes/financeiro'),
    });
    if (modo !== 'off') n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// Varredura do agendador: fatura vencida (billing.payment_overdue_d1, Matriz A 6.6)
// ---------------------------------------------------------------------------

/** Cartão: avisa a partir do 3º dia de atraso (o 1º dia já tem o "pagamento recusado") e alcança até o 7º. */
export const DIAS_AVISO_CARTAO = 3;
export const DIAS_AVISO_CARTAO_ATE = 7;

interface FaturaVencida {
  tenant_id: string;
  stripe_id: string;
  valor: number;
  vencimento: string;
  cobranca: string;
  plano_nome: string | null;
  cartao_final: string | null;
}

/**
 * Faturas da assinatura atual em aberto depois do vencimento, ainda antes do rebaixamento (estado "vencida" de
 * lib/planos/cobranca.ts). Pix: no dia seguinte ao vencimento, até as 12h, quando a empresa volta ao plano Busca.
 * Cartão: do 3º ao 7º dia de atraso, enquanto o Stripe tenta cobrar de novo. Fica de fora a fatura de uma assinatura
 * que nunca pagou nenhuma (contratação ainda não concluída: segue a regra do teste e não rebaixa por inadimplência).
 * Um aviso por fatura (id estável; as duas cores do blue-green podem rodar juntas). Devolve quantos avisou.
 */
export async function varrerFaturasVencidas(agora = new Date()): Promise<number> {
  const { data: hoje, hora } = emSaoPaulo(agora);
  if (hora < 9) return 0;
  const pixAinda = hora < 12; // depois das 12h de D+1 a fatura Pix já rebaixou a empresa
  const { rows } = await systemQuery<FaturaVencida>(
    `SELECT f.tenant_id, f.stripe_id, f.valor_restante AS valor, to_char(f.vencimento, 'YYYY-MM-DD') AS vencimento,
            f.cobranca, p.nome AS plano_nome, t.cartao_final
       FROM assinatura_faturas f
       JOIN tenants t ON t.id = f.tenant_id AND t.stripe_assinatura_id = f.assinatura_id
       LEFT JOIN planos p ON p.id = COALESCE(f.plano_id, t.plano_id)
      WHERE f.status = 'open' AND f.valor_restante > 0 AND f.vencimento IS NOT NULL
        AND f.motivo IS DISTINCT FROM 'subscription_create'
        AND t.status = 'active' AND t.stripe_assinatura_status IN ('active', 'past_due')
        AND EXISTS (SELECT 1 FROM assinatura_faturas pg
                     WHERE pg.tenant_id = f.tenant_id AND pg.assinatura_id = f.assinatura_id
                       AND pg.status = 'paid' AND pg.stripe_id <> f.stripe_id)
        AND ((f.cobranca = 'send_invoice' AND $1 AND f.vencimento = $2::date)
          OR (f.cobranca = 'charge_automatically' AND f.vencimento BETWEEN $3::date AND $4::date))`,
    [pixAinda, somarDias(hoje, -1), somarDias(hoje, -DIAS_AVISO_CARTAO_ATE), somarDias(hoje, -DIAS_AVISO_CARTAO)]
  );
  let n = 0;
  for (const f of rows) {
    const pix = f.cobranca === 'send_invoice';
    const diasAtraso = diferencaDias(f.vencimento, hoje);
    const caminho = pix ? `configuracoes/financeiro/pagar/${f.stripe_id}` : 'configuracoes/financeiro';
    const modo = await avisarCobranca('billing.payment_overdue_d1', f.tenant_id, `fatura_vencida:${f.stripe_id}`, {
      id_fatura: f.stripe_id,
      nome_plano: f.plano_nome ?? '',
      valor_fatura: brl(f.valor),
      data_vencimento: dataBR(f.vencimento),
      data_suspensao: dataDoRebaixamento(f.vencimento, pix),
      dias_atraso: diasAtraso,
      forma_pagamento: formaPagamentoTexto(pix ? 'pix' : 'cartao', f.cartao_final),
      link_fatura: appUrl(`/${caminho}`),
      caminho_fatura: caminho, // botão do WhatsApp (app.banket.com.br/{{1}})
    });
    if (modo !== 'off') n++;
  }
  return n;
}

/** O que continua no plano Busca (texto de "o que continua disponível" no rebaixamento). */
export const RESUMO_PLANO_BUSCA =
  'o perfil no Banket Busca (Perfil Simples), os pedidos recebidos por ele, 1 usuário e o histórico dos últimos 3 meses. Nada foi apagado: o resto volta ao assinar um plano.';

/** Prazo do estorno pelo meio de pagamento (texto que completa "em até …"). */
export const prazoDoReembolso = (pix: boolean): string => (pix ? '1 dia útil' : '10 dias úteis');
