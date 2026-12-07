// Atendimento automático no Direct do Instagram: regras PURAS (testadas em atendimentoAutomatico.test.ts).
// O usuário liga, por conta, as situações que a IA pode responder sozinha e escreve a abordagem de cada uma (o que
// dizer). Para cada mensagem do cliente, a IA primeiro diz qual situação é (ou "nenhuma") e a confiança; só responde
// se a situação está ligada, a confiança passa do mínimo e as proteções deixam (anti-loop, janela de 24 h, limite do
// plano). A resposta usa só a abordagem da situação: a IA não inventa preço, data nem informação.
// O servidor fica em server/inbox/atendimentoAutomatico.ts.

export interface Situacao {
  chave: string;
  rotulo: string;
  /** Para a IA reconhecer a situação */
  descricao: string;
  /** Abordagem sugerida (o usuário edita) */
  abordagem: string;
}

export const SITUACOES: readonly Situacao[] = [
  { chave: 'saudacao', rotulo: 'Saudação / primeiro contato', descricao: 'O cliente só cumprimenta ou faz o primeiro contato, sem pergunta específica.', abordagem: 'Cumprimente o cliente de forma calorosa e pergunte como podemos ajudar com o evento dele.' },
  { chave: 'pedido_orcamento', rotulo: 'Pedido de orçamento', descricao: 'O cliente pede orçamento, proposta ou quer contratar o buffet para um evento.', abordagem: 'Agradeça o interesse e peça os dados básicos do evento: tipo de evento, data, número de convidados e cidade.' },
  { chave: 'preco', rotulo: 'Preço / valor por pessoa', descricao: 'O cliente pergunta preço, valor por pessoa ou quanto custa.', abordagem: 'Explique que o valor depende do tipo de evento, do cardápio e do número de convidados, e ofereça montar um orçamento sem compromisso.' },
  { chave: 'disponibilidade', rotulo: 'Disponibilidade de data', descricao: 'O cliente pergunta se há data disponível ou se a agenda está livre num dia.', abordagem: 'Peça a data e o número de convidados e diga que a equipe confirma a disponibilidade em seguida.' },
  { chave: 'localizacao', rotulo: 'Localização / como chegar', descricao: 'O cliente pergunta o endereço, onde fica ou como chegar.', abordagem: 'Informe o endereço e uma referência da unidade. (Escreva aqui o endereço.)' },
  { chave: 'capacidade', rotulo: 'Capacidade de convidados', descricao: 'O cliente pergunta quantas pessoas cabem ou o mínimo e máximo de convidados.', abordagem: 'Informe a capacidade mínima e máxima do espaço. (Escreva aqui os números.)' },
  { chave: 'tipos_evento', rotulo: 'Tipos de evento atendidos', descricao: 'O cliente pergunta se o buffet faz determinado tipo de evento.', abordagem: 'Diga quais eventos o buffet faz (casamentos, aniversários, corporativos etc.) e convide a contar mais sobre o evento.' },
  { chave: 'cardapio', rotulo: 'Cardápio / opções de menu', descricao: 'O cliente pergunta sobre cardápio, pratos ou opções de menu.', abordagem: 'Apresente as linhas de cardápio em poucas palavras e convide para montar um orçamento.' },
  { chave: 'restricoes', rotulo: 'Restrições alimentares', descricao: 'O cliente pergunta sobre opções vegetarianas, veganas, sem glúten, sem lactose ou alergias.', abordagem: 'Diga que temos opções vegetarianas, veganas, sem glúten e sem lactose, ajustadas no cardápio de cada evento.' },
  { chave: 'bebidas', rotulo: 'Bebidas e bar', descricao: 'O cliente pergunta sobre bebidas, bar, drinks ou se pode levar bebida.', abordagem: 'Explique o que está incluso em bebidas e o que é opcional (bar, drinks).' },
  { chave: 'horario_contatos', rotulo: 'Horário de atendimento / contatos', descricao: 'O cliente pergunta o horário de atendimento, telefone, WhatsApp ou e-mail.', abordagem: 'Informe os horários de atendimento e os canais oficiais. (Escreva aqui horários e contatos.)' },
  { chave: 'visita', rotulo: 'Visita ao espaço', descricao: 'O cliente quer conhecer ou visitar o espaço.', abordagem: 'Diga que a visita é agendada com a equipe e peça o melhor dia e horário para ele.' },
  { chave: 'degustacao', rotulo: 'Degustação', descricao: 'O cliente pergunta sobre degustação.', abordagem: 'Explique como funciona a degustação e que a equipe agenda depois do orçamento.' },
  { chave: 'pagamento', rotulo: 'Formas de pagamento', descricao: 'O cliente pergunta formas de pagamento, parcelamento ou sinal.', abordagem: 'Informe as formas de pagamento aceitas e o parcelamento. (Escreva aqui as condições.)' },
  { chave: 'estrutura', rotulo: 'Estrutura e itens inclusos', descricao: 'O cliente pergunta o que está incluso: mobiliário, decoração, som, estacionamento.', abordagem: 'Explique a estrutura e os itens inclusos (mobiliário, decoração, som, estacionamento).' },
  { chave: 'local_externo', rotulo: 'Evento em local externo / domicílio', descricao: 'O cliente pergunta se o buffet atende em outro local, em casa ou em outra cidade.', abordagem: 'Diga se atendemos fora do nosso espaço e em que região.' },
  { chave: 'andamento', rotulo: 'Andamento de pedido ou proposta', descricao: 'O cliente pergunta como está o pedido, a proposta ou o contrato que já fez.', abordagem: 'Agradeça, diga que a equipe vai verificar o pedido e retornar em breve.' },
  { chave: 'reclamacao', rotulo: 'Reclamação / problema', descricao: 'O cliente reclama ou relata um problema.', abordagem: 'Acolha o cliente, peça desculpas pelo ocorrido e diga que uma pessoa da equipe vai cuidar disso pessoalmente.' },
  { chave: 'falar_atendente', rotulo: 'Pedido para falar com atendente', descricao: 'O cliente pede para falar com uma pessoa, atendente ou humano.', abordagem: 'Confirme que uma pessoa da equipe vai responder aqui mesmo em breve.' },
  { chave: 'agradecimento', rotulo: 'Agradecimento / despedida', descricao: 'O cliente agradece ou se despede.', abordagem: 'Agradeça o contato e se coloque à disposição.' },
];

export const CONFIANCA_MINIMA = 0.75;
/** Respostas automáticas por conversa em 1 hora (anti-loop). */
export const MAX_POR_HORA = 5;
export const LIMITE_ABORDAGEM = 2000;
/** Tamanho máximo da resposta gerada. */
export const LIMITE_RESPOSTA = 600;

export const situacaoPorChave = (chave: string | null | undefined): Situacao | undefined => SITUACOES.find((s) => s.chave === chave);

export type MotivoDecisao =
  | 'nenhuma'
  | 'confianca'
  | 'inativa'
  | 'anti_loop'
  | 'janela'
  | 'limite'
  | 'desconectada'
  | 'erro'
  | 'ia_indisponivel'
  | 'fluxo_iniciado';

export const ROTULO_MOTIVO: Record<MotivoDecisao, string> = {
  nenhuma: 'Nenhuma situação reconhecida',
  confianca: 'Confiança baixa',
  inativa: 'Situação desligada',
  anti_loop: `Mais de ${MAX_POR_HORA} respostas na última hora`,
  janela: 'Fora das 24 h',
  limite: 'Limite do plano',
  desconectada: 'Conta desconectada',
  erro: 'Instagram recusou o envio',
  ia_indisponivel: 'IA indisponível',
  fluxo_iniciado: 'Fluxo de proposta iniciado',
};

export interface EntradaDecisao {
  situacao: string | null;
  confianca: number;
  ativas: ReadonlySet<string>;
  respostasNaUltimaHora: number;
  janelaAberta: boolean;
  usoNoMes: number;
  /** Infinity = sem limite */
  limiteMes: number;
}

export type Decisao = { responder: true } | { responder: false; motivo: MotivoDecisao };

/** Responder ou não, pela classificação e pelas proteções (na ordem em que a equipe entende o motivo). */
export function decidirResposta(e: EntradaDecisao): Decisao {
  if (!e.situacao || e.situacao === 'nenhuma' || !situacaoPorChave(e.situacao)) return { responder: false, motivo: 'nenhuma' };
  if (!e.ativas.has(e.situacao)) return { responder: false, motivo: 'inativa' };
  if (!(e.confianca >= CONFIANCA_MINIMA)) return { responder: false, motivo: 'confianca' };
  if (!e.janelaAberta) return { responder: false, motivo: 'janela' };
  if (e.respostasNaUltimaHora >= MAX_POR_HORA) return { responder: false, motivo: 'anti_loop' };
  if (e.usoNoMes + 1 > e.limiteMes) return { responder: false, motivo: 'limite' };
  return { responder: true };
}

/** Limpa a resposta da IA: sem espaços sobrando e no tamanho do Instagram. */
export function limparResposta(texto: string): string {
  const t = texto.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > LIMITE_RESPOSTA ? `${t.slice(0, LIMITE_RESPOSTA - 1).trimEnd()}…` : t;
}
