import { beforeEach, describe, expect, it, vi } from 'vitest';

const systemQuery = vi.fn();
const avisarJornada = vi.fn();
vi.mock('../lib/db', () => ({ systemQuery }));
vi.mock('../lib/hwesta/jornadas', () => ({ avisarJornada }));
vi.mock('../lib/mail', () => ({ appUrl: (p: string) => `https://app.banket.com.br${p}` }));

const { avisarCobranca, cartaoVencendo, dataDoRebaixamento, formaPagamentoTexto, montarPessoas, periodicidadeTexto, varrerCobrancaJornadas } =
  await import('./jornadasCobranca');
const c = await import('./jornadasCobranca');

const pessoa = (id: string, role: string, extra: Partial<{ whatsapp: string | null; nome: string }> = {}) => ({
  id, nome: extra.nome ?? `Pessoa ${id}`, email: `${id}@buffet.com.br`, role, empresa: 'Buffet Alegria', whatsapp: extra.whatsapp ?? null,
});

describe('regras puras', () => {
  it('cartão vencendo: até 30 dias antes do fim do mês da validade, e não depois de vencer', () => {
    expect(cartaoVencendo('01/27', '2027-01-01')).toBe('2027-01-31');
    expect(cartaoVencendo('01/27', '2027-01-31')).toBe('2027-01-31');
    expect(cartaoVencendo('01/27', '2026-12-15')).toBeNull();
    expect(cartaoVencendo('01/27', '2027-02-01')).toBeNull();
    expect(cartaoVencendo('02/28', '2028-01-31')).toBe('2028-02-29');
    expect(cartaoVencendo(null, '2027-01-01')).toBeNull();
    expect(cartaoVencendo('13/27', '2027-01-01')).toBeNull();
  });

  it('data do rebaixamento: Pix no dia seguinte ao vencimento; cartão depois das novas tentativas', () => {
    expect(dataDoRebaixamento('2027-01-10', true)).toBe('11/01/2027');
    expect(dataDoRebaixamento('2027-01-10', false)).toBe('10/02/2027');
  });

  it('textos da forma de pagamento e da periodicidade', () => {
    expect(formaPagamentoTexto('cartao', '4242')).toBe('cartão final 4242');
    expect(formaPagamentoTexto('cartao', null)).toBe('cartão de crédito');
    expect(formaPagamentoTexto('pix')).toBe('Pix');
    expect(formaPagamentoTexto(null)).toBe('');
    expect(periodicidadeTexto('ano')).toBe('anual');
    expect(periodicidadeTexto('mes')).toBe('mensal');
  });

  it('contato é o proprietário mais antigo, com o WhatsApp autorizado; os outros vão em recipients sem telefone', () => {
    const r = montarPessoas([pessoa('u1', 'owner', { whatsapp: '5511999990000' }), pessoa('u2', 'admin', { whatsapp: '5511999990000' })]);
    expect(r?.contato).toEqual({ role: 'owner', name: 'Pessoa u1', email: 'u1@buffet.com.br', user_id: 'u1', phone: '5511999990000' });
    expect(r?.recipients.map((p) => [p.role, p.phone])).toEqual([['owner', '5511999990000'], ['admin', undefined]]);
    expect(montarPessoas([])).toBeNull();
    expect(montarPessoas([pessoa('u2', 'admin')])).toBeNull();
  });
});

describe('situação da empresa trocada pelo Manager', () => {
  it('cancelada vira account.closed com o prazo da política; reativada só ao voltar de suspensa ou cancelada', () => {
    const fechada = c.eventoDoStatus('active', 'canceled', new Date('2026-12-15T15:00:00Z'));
    expect(fechada).toEqual({ evento: 'account.closed', dados: {
      data_fim_acesso: '15/12/2026', data_exclusao_dados: '15/03/2027', link_planos: c.LINK_REATIVAR,
    } });
    expect(c.eventoDoStatus('suspended', 'canceled')?.evento).toBe('account.closed');
    expect(c.eventoDoStatus('canceled', 'canceled')).toBeNull();
    expect(c.eventoDoStatus('canceled', 'active')?.evento).toBe('account.reactivated');
    expect(c.eventoDoStatus('suspended', 'active')?.evento).toBe('account.reactivated');
    expect(c.eventoDoStatus('active', 'suspended')).toBeNull();
    expect(c.eventoDoStatus(null, 'active')).toBeNull();
  });
});

describe('avisarCobranca', () => {
  beforeEach(() => {
    systemQuery.mockReset();
    avisarJornada.mockReset();
  });

  it('monta o corpo com o contato, os dados padrão e o id; devolve o modo', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [pessoa('u1', 'owner', { nome: 'Maria Souza' })] });
    avisarJornada.mockResolvedValueOnce('live');
    const modo = await avisarCobranca('billing.trial_milestone7', 't1', 'trial_d7:t1:2027-01-07', { data_fim_trial: '07/01/2027' });
    expect(modo).toBe('live');
    const [evento, corpo, opcoes] = avisarJornada.mock.calls[0];
    expect(evento).toBe('billing.trial_milestone7');
    expect(opcoes).toEqual({ id: 'trial_d7:t1:2027-01-07' });
    expect(corpo.account_id).toBe('t1');
    expect(corpo.contact.email).toBe('u1@buffet.com.br');
    expect(corpo.data).toEqual({
      nome_conta: 'Buffet Alegria',
      link_faturamento: 'https://app.banket.com.br/configuracoes/financeiro',
      data_fim_trial: '07/01/2027',
    });
  });

  it('sem proprietário ou com erro no banco devolve off (quem chama manda o e-mail próprio)', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [] });
    expect(await avisarCobranca('billing.trial_milestone1', 't1', 'x')).toBe('off');
    systemQuery.mockRejectedValueOnce(new Error('caiu'));
    expect(await avisarCobranca('billing.trial_milestone1', 't1', 'x')).toBe('off');
    expect(avisarJornada).not.toHaveBeenCalled();
  });
});

describe('varrerCobrancaJornadas', () => {
  beforeEach(() => {
    systemQuery.mockReset();
    avisarJornada.mockReset();
  });

  it('antes das 9h não faz nada', async () => {
    expect(await varrerCobrancaJornadas(new Date('2027-01-09T10:00:00Z'))).toBe(0); // 07h em São Paulo
    expect(systemQuery).not.toHaveBeenCalled();
  });

  it('avisa a fatura Pix que vence amanhã e o cartão que vence em 30 dias', async () => {
    systemQuery
      .mockResolvedValueOnce({ rows: [{ tenant_id: 't1', stripe_id: 'in_1', valor: 197, vencimento: '2027-01-10', plano_nome: 'Profissional' }] })
      .mockResolvedValueOnce({ rows: [pessoa('u1', 'owner')] })
      .mockResolvedValueOnce({
        rows: [
          { id: 't2', cartao_final: '4242', cartao_validade: '01/27', periodo_fim: new Date('2027-01-20T12:00:00Z') },
          { id: 't3', cartao_final: '1111', cartao_validade: '12/29', periodo_fim: null },
        ],
      })
      .mockResolvedValueOnce({ rows: [pessoa('u2', 'owner')] });
    avisarJornada.mockResolvedValue('live');
    expect(await varrerCobrancaJornadas(new Date('2027-01-09T13:00:00Z'))).toBe(2);
    expect(systemQuery.mock.calls[0][1]).toEqual(['2027-01-10']);
    const [ev1, corpo1, op1] = avisarJornada.mock.calls[0];
    expect([ev1, op1.id]).toEqual(['billing.invoice_due_soon', 'fatura_vencendo:in_1']);
    expect(corpo1.data).toMatchObject({
      valor_fatura: expect.stringContaining('197,00'),
      data_vencimento: '10/01/2027',
      data_suspensao: '11/01/2027',
      link_fatura: 'https://app.banket.com.br/configuracoes/financeiro/pagar/in_1',
    });
    const [ev2, corpo2, op2] = avisarJornada.mock.calls[1];
    expect([ev2, op2.id]).toEqual(['billing.card_expiring', 'cartao_vencendo:t2:4242:01/27']);
    expect(corpo2.data).toMatchObject({ final_cartao: '4242', validade_cartao: '01/27', data_proxima_cobranca: '20/01/2027' });
  });
});

describe('varrerFaturasVencidas', () => {
  beforeEach(() => {
    systemQuery.mockReset();
    avisarJornada.mockReset();
  });

  it('antes das 9h não faz nada', async () => {
    expect(await c.varrerFaturasVencidas(new Date('2027-01-11T10:00:00Z'))).toBe(0); // 07h em São Paulo
    expect(systemQuery).not.toHaveBeenCalled();
  });

  it('Pix no dia seguinte ao vencimento (antes das 12h) e cartão do 3º ao 7º dia de atraso', async () => {
    systemQuery
      .mockResolvedValueOnce({
        rows: [
          { tenant_id: 't1', stripe_id: 'in_pix', valor: 197, vencimento: '2027-01-10', cobranca: 'send_invoice', plano_nome: 'Profissional', cartao_final: null },
          { tenant_id: 't2', stripe_id: 'in_cartao', valor: 89, vencimento: '2027-01-08', cobranca: 'charge_automatically', plano_nome: 'Essencial', cartao_final: '4242' },
        ],
      })
      .mockResolvedValueOnce({ rows: [pessoa('u1', 'owner')] })
      .mockResolvedValueOnce({ rows: [pessoa('u2', 'owner')] });
    avisarJornada.mockResolvedValue('live');
    expect(await c.varrerFaturasVencidas(new Date('2027-01-11T13:00:00Z'))).toBe(2); // 10h em São Paulo
    // Pix ainda vale (antes das 12h), vencida ontem; cartão vencido entre 7 e 3 dias atrás
    expect(systemQuery.mock.calls[0][1]).toEqual([true, '2027-01-10', '2027-01-04', '2027-01-08']);

    const [ev1, corpo1, op1] = avisarJornada.mock.calls[0];
    expect([ev1, op1.id]).toEqual(['billing.payment_overdue_d1', 'fatura_vencida:in_pix']);
    expect(corpo1.data).toMatchObject({
      id_fatura: 'in_pix',
      nome_plano: 'Profissional',
      valor_fatura: expect.stringContaining('197,00'),
      data_vencimento: '10/01/2027',
      data_suspensao: '11/01/2027',
      dias_atraso: 1,
      forma_pagamento: 'Pix',
      link_fatura: 'https://app.banket.com.br/configuracoes/financeiro/pagar/in_pix',
      caminho_fatura: 'configuracoes/financeiro/pagar/in_pix',
    });

    const [ev2, corpo2, op2] = avisarJornada.mock.calls[1];
    expect([ev2, op2.id]).toEqual(['billing.payment_overdue_d1', 'fatura_vencida:in_cartao']);
    expect(corpo2.data).toMatchObject({
      data_vencimento: '08/01/2027',
      data_suspensao: '08/02/2027',
      dias_atraso: 3,
      forma_pagamento: 'cartão final 4242',
      link_fatura: 'https://app.banket.com.br/configuracoes/financeiro',
      caminho_fatura: 'configuracoes/financeiro',
    });
  });

  it('depois das 12h o Pix sai da consulta (a empresa já voltou ao plano Busca)', async () => {
    systemQuery.mockResolvedValueOnce({ rows: [] });
    expect(await c.varrerFaturasVencidas(new Date('2027-01-11T16:00:00Z'))).toBe(0); // 13h em São Paulo
    expect(systemQuery.mock.calls[0][1][0]).toBe(false);
  });

  it('evento fora de live não conta', async () => {
    systemQuery
      .mockResolvedValueOnce({ rows: [{ tenant_id: 't1', stripe_id: 'in_1', valor: 50, vencimento: '2027-01-10', cobranca: 'send_invoice', plano_nome: null, cartao_final: null }] })
      .mockResolvedValueOnce({ rows: [pessoa('u1', 'owner')] });
    avisarJornada.mockResolvedValue('off');
    expect(await c.varrerFaturasVencidas(new Date('2027-01-11T13:00:00Z'))).toBe(0);
  });
});
