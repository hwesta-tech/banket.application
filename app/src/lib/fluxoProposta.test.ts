import { describe, expect, it } from 'vitest';
import {
  botoesDaPergunta,
  mensagemDaPergunta,
  respostaDoBotao,
  tituloBotao,
  interpretarSimples,
  normalizarPerguntas,
  paraRespostasFormulario,
  perguntasPadrao,
  progressoFluxo,
  proximaPergunta,
  respostaLivre,
  resumoFluxo,
  textoParaEnviar,
  validarValor,
  type OpcoesFluxo,
  type RespostasFluxo,
} from './fluxoProposta';

const HOJE = '2026-12-07';
const OPCOES: OpcoesFluxo = {
  natureza: [
    { valor: 'B2B', rotulo: 'Corporativo' },
    { valor: 'B2C', rotulo: 'Social' },
  ],
  ocasioesPorNatureza: { B2C: [{ valor: 'oc-casamento', rotulo: 'Casamento' }], B2B: [] },
  local: [
    { valor: 'espaco_proprio', rotulo: 'Nosso espaço' },
    { valor: 'externo', rotulo: 'Local externo' },
  ],
  espacos: [{ valor: 'esp-1', rotulo: 'Unidade Centro' }],
  budget: [
    { valor: 'B2C:Até R$ 10.000', rotulo: 'Até R$ 10.000' },
    { valor: 'B2B:Até R$ 5.000', rotulo: 'Até R$ 5.000' },
  ],
};

describe('normalizarPerguntas', () => {
  it('descarta chaves desconhecidas e repetidas e usa o texto padrão quando vazio', () => {
    const r = normalizarPerguntas([{ chave: 'data', texto: '' }, { chave: 'xyz' }, { chave: 'data', texto: 'outra' }]);
    expect(r).toEqual([{ chave: 'data', texto: 'Qual é a data do evento?' }]);
  });

  it('inclui a dependência antes de quem depende dela, com o texto escolhido', () => {
    const r = normalizarPerguntas([{ chave: 'ocasiao' }, { chave: 'espaco' }, { chave: 'natureza', texto: 'Empresa ou festa?' }]);
    expect(r.map((p) => p.chave)).toEqual(['natureza', 'ocasiao', 'local_tipo', 'espaco']);
    expect(r[0].texto).toBe('Empresa ou festa?');
  });

  it('padrão já vem com as dependências em ordem', () => {
    expect(normalizarPerguntas(perguntasPadrao())).toEqual(perguntasPadrao());
  });
});

describe('proximaPergunta e progresso', () => {
  const perguntas = normalizarPerguntas([{ chave: 'natureza' }, { chave: 'ocasiao' }, { chave: 'empresa' }, { chave: 'local_tipo' }, { chave: 'espaco' }, { chave: 'data' }]);

  it('segue a ordem e pula o que não se aplica', () => {
    const r: RespostasFluxo = {};
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('natureza');
    r.natureza = { valor: 'B2C', rotulo: 'Social' };
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('ocasiao');
    r.ocasiao = { valor: 'oc-casamento', rotulo: 'Casamento' };
    // empresa só no corporativo
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('local_tipo');
    r.local_tipo = { valor: 'externo', rotulo: 'Local externo' };
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('data');
    r.data = { valor: null, rotulo: 'A definir' };
    expect(proximaPergunta(perguntas, r, OPCOES)).toBeNull();
    expect(progressoFluxo(perguntas, r, OPCOES)).toEqual({ respondidas: 4, total: 4 });
  });

  it('ocasião some quando não há ocasiões para o tipo', () => {
    const r: RespostasFluxo = { natureza: { valor: 'B2B', rotulo: 'Corporativo' } };
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('empresa');
  });

  it('natureza "a definir" pula ocasião e empresa', () => {
    const r: RespostasFluxo = { natureza: { valor: null, rotulo: 'A definir' } };
    expect(proximaPergunta(perguntas, r, OPCOES)?.chave).toBe('local_tipo');
  });
});

describe('interpretarSimples', () => {
  const opc = OPCOES.local!;
  it('opção pelo número ou pelo rótulo', () => {
    expect(interpretarSimples('opcao', '2', opc, HOJE)).toBe('externo');
    expect(interpretarSimples('opcao', 'nosso espaco', opc, HOJE)).toBe('espaco_proprio');
    expect(interpretarSimples('opcao', '5', opc, HOJE)).toBeNull();
    expect(interpretarSimples('opcao', 'não sei ainda', opc, HOJE)).toBeNull();
  });

  it('data sem ano vai para a próxima ocorrência', () => {
    expect(interpretarSimples('data', '15/03', [], HOJE)).toBe('2027-03-15');
    expect(interpretarSimples('data', '20/12', [], HOJE)).toBe('2026-12-20');
    expect(interpretarSimples('data', 'dia 5/1/28', [], HOJE)).toBe('2028-01-05');
    expect(interpretarSimples('data', 'em março', [], HOJE)).toBeNull();
  });

  it('número sozinho', () => {
    expect(interpretarSimples('numero', '150', [], HOJE)).toBe('150');
    expect(interpretarSimples('numero', 'uns 1.200 convidados', [], HOJE)).toBe('1200');
    expect(interpretarSimples('numero', 'entre 100 e 150', [], HOJE)).toBeNull();
  });

  it('texto livre fica para a IA', () => {
    expect(interpretarSimples('texto', 'Maria', [], HOJE)).toBeNull();
  });
});

describe('validarValor', () => {
  it('data passada ou inexistente é recusada', () => {
    expect(validarValor('data', '2026-12-06', [], HOJE)).toEqual({ ok: false });
    expect(validarValor('data', '2027-02-30', [], HOJE)).toEqual({ ok: false });
    expect(validarValor('data', '2027-03-15', [], HOJE)).toEqual({ ok: true, valor: '2027-03-15', rotulo: '15/03/2027' });
  });

  it('telefone com DDD e formatação', () => {
    expect(validarValor('telefone', '11912345678', [], HOJE)).toEqual({ ok: true, valor: '(11) 91234-5678', rotulo: '(11) 91234-5678' });
    expect(validarValor('telefone', '+55 11 3123-4567', [], HOJE)).toEqual({ ok: true, valor: '(11) 3123-4567', rotulo: '(11) 3123-4567' });
    expect(validarValor('telefone', '912345678', [], HOJE)).toEqual({ ok: false });
  });

  it('número, e-mail e opção', () => {
    expect(validarValor('numero', '0', [], HOJE)).toEqual({ ok: false });
    expect(validarValor('email', 'Maria@Exemplo.com', [], HOJE)).toEqual({ ok: true, valor: 'maria@exemplo.com', rotulo: 'maria@exemplo.com' });
    expect(validarValor('opcao', 'outra', OPCOES.local!, HOJE)).toEqual({ ok: false });
  });
});

describe('textoParaEnviar', () => {
  it('lista numerada nas perguntas de opção', () => {
    expect(textoParaEnviar({ chave: 'local_tipo', texto: 'Onde?' }, OPCOES.local!)).toBe('Onde?\n1. Nosso espaço\n2. Local externo');
  });
});

describe('paraRespostasFormulario', () => {
  it('usa as chaves do fluxo social', () => {
    const r: RespostasFluxo = {
      nome: { valor: 'Maria', rotulo: 'Maria' },
      natureza: { valor: 'B2C', rotulo: 'Social' },
      ocasiao: { valor: 'oc-casamento', rotulo: 'Casamento' },
      data: { valor: '2027-03-15', rotulo: '15/03/2027' },
      convidados: { valor: '150', rotulo: '150' },
      budget: { valor: 'B2C:Até R$ 10.000', rotulo: 'Até R$ 10.000' },
    };
    const f = paraRespostasFormulario(r);
    expect(f).toMatchObject({ nome: 'Maria', natureza: 'B2C', b2c_ocasiao: 'oc-casamento', b2c_data: '2027-03-15', b2c_adultos: '150', b2c_budget: 'Até R$ 10.000' });
    expect(f).not.toHaveProperty('b2b_empresa');
  });

  it('usa as chaves do corporativo', () => {
    const f = paraRespostasFormulario({
      natureza: { valor: 'B2B', rotulo: 'Corporativo' },
      empresa: { valor: 'ACME', rotulo: 'ACME' },
      convidados: { valor: '80', rotulo: '80' },
    });
    expect(f).toMatchObject({ b2b_empresa: 'ACME', b2b_participantes: '80' });
  });

  it('resumo mostra "A definir"', () => {
    const perguntas = normalizarPerguntas([{ chave: 'data' }, { chave: 'convidados' }]);
    expect(resumoFluxo(perguntas, { data: { valor: null, rotulo: 'A definir' } })).toEqual([{ chave: 'data', rotulo: 'Data do evento', valor: 'A definir' }]);
  });
});

describe('botões de resposta rápida', () => {
  it('título curto sem parênteses e com até 20 caracteres', () => {
    expect(tituloBotao('Corporativo (empresa)')).toBe('Corporativo');
    expect(tituloBotao('Social (casamento, aniversário, festa)')).toBe('Social');
    expect(tituloBotao('Unidade Jardim Botânico Sul')).toBe('Unidade Jardim Botâ…');
    expect(tituloBotao('Unidade Jardim Botânico Sul').length).toBe(20);
  });

  it('uma por opção, com a pergunta e o número no payload', () => {
    expect(botoesDaPergunta({ chave: 'natureza', texto: 'Tipo?' }, OPCOES.natureza!)).toEqual([
      { titulo: 'Corporativo', payload: 'fp:natureza:1' },
      { titulo: 'Social', payload: 'fp:natureza:2' },
    ]);
  });

  it('sem opções ou com mais de 13: só a lista numerada', () => {
    expect(botoesDaPergunta({ chave: 'data', texto: 'Data?' }, [])).toEqual([]);
    const muitas = Array.from({ length: 14 }, (_, i) => ({ valor: `v${i}`, rotulo: `Opção ${i}` }));
    expect(botoesDaPergunta({ chave: 'espaco', texto: 'Qual?' }, muitas)).toEqual([]);
  });

  it('o toque vale só para a pergunta do botão', () => {
    expect(respostaDoBotao('fp:natureza:2', 'natureza')).toBe('2');
    expect(respostaDoBotao('fp:natureza:2', 'local_tipo')).toBeNull();
    expect(respostaDoBotao('qualquer', 'natureza')).toBeNull();
    expect(respostaDoBotao(null, 'natureza')).toBeNull();
  });

  it('o número do botão é entendido como a opção', () => {
    expect(interpretarSimples('opcao', respostaDoBotao('fp:natureza:2', 'natureza')!, OPCOES.natureza!, HOJE)).toBe('B2C');
  });
});

describe('mensagemDaPergunta', () => {
  it('até 3 opções: button template, só com a pergunta no texto', () => {
    expect(mensagemDaPergunta({ chave: 'natureza', texto: 'Corporativo ou social?' }, OPCOES.natureza!)).toEqual({
      texto: 'Corporativo ou social?',
      botoes: { tipo: 'template', itens: [{ titulo: 'Corporativo', payload: 'fp:natureza:1' }, { titulo: 'Social', payload: 'fp:natureza:2' }] },
    });
  });

  it('de 4 a 13: respostas rápidas com a lista numerada', () => {
    const quatro = Array.from({ length: 4 }, (_, i) => ({ valor: `v${i}`, rotulo: `Opção ${i + 1}` }));
    const r = mensagemDaPergunta({ chave: 'ocasiao', texto: 'Qual?' }, quatro);
    expect(r.botoes?.tipo).toBe('rapida');
    expect(r.botoes?.itens).toHaveLength(4);
    expect(r.texto).toBe('Qual?\n1. Opção 1\n2. Opção 2\n3. Opção 3\n4. Opção 4');
  });

  it('prefixo de "não entendi" e pergunta sem opções', () => {
    expect(mensagemDaPergunta({ chave: 'natureza', texto: 'Tipo?' }, OPCOES.natureza!, 'Desculpe.').texto).toBe('Desculpe. Tipo?');
    expect(mensagemDaPergunta({ chave: 'data', texto: 'Data?' }, [])).toEqual({ texto: 'Data?', botoes: null });
  });
});

describe('pergunta aberta (dúvidas e observações)', () => {
  it('entra ligada por padrão e é a última', () => {
    expect(perguntasPadrao().at(-1)?.chave).toBe('detalhes');
  });
  it('a mensagem inteira é a resposta, mesmo quando é uma dúvida', () => {
    expect(respostaLivre('  Vocês fazem decoração? Quero tema tropical.  ')).toEqual({ intencao: 'resposta', valor: 'Vocês fazem decoração? Quero tema tropical.' });
    expect(respostaLivre('Não quero bebida alcoólica na festa').intencao).toBe('resposta');
    expect(respostaLivre('Tive que cancelar o outro buffet, por isso a pressa').intencao).toBe('resposta');
    expect(respostaLivre('x'.repeat(1500)).valor).toHaveLength(1000);
  });
  it('"não", "nada", "só isso" = nada a acrescentar', () => {
    for (const t of ['não', 'Não.', 'nao, obrigado', 'Nada', 'nenhuma', 'só isso', 'é isso mesmo', 'sem dúvidas', 'Não tenho dúvidas', 'por enquanto não', 'ok', 'Obrigada!']) {
      expect(respostaLivre(t).intencao, t).toBe('nada');
    }
  });
  it('"cancelar" sozinho encerra o fluxo', () => {
    expect(respostaLivre('cancelar').intencao).toBe('cancelar');
    expect(respostaLivre('Quero cancelar o pedido.').intencao).toBe('cancelar');
  });
  it('aceita qualquer texto e leva a resposta para o formulário (campo detalhes)', () => {
    const v = validarValor('texto_longo', 'Quero tema tropical', [], HOJE);
    expect(v).toEqual({ ok: true, valor: 'Quero tema tropical', rotulo: 'Quero tema tropical' });
    expect(interpretarSimples('texto_longo', 'qualquer coisa', [], HOJE)).toBeNull();
    expect(paraRespostasFormulario({ detalhes: { valor: 'Quero tema tropical', rotulo: 'Quero tema tropical' } }).detalhes).toBe('Quero tema tropical');
    expect(paraRespostasFormulario({ detalhes: { valor: null, rotulo: 'Nada a acrescentar' } }).detalhes).toBeNull();
  });
});
