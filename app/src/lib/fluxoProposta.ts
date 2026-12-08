// Fluxo de geração de proposta no Direct do Instagram: regras PURAS (testadas em fluxoProposta.test.ts).
// O usuário escolhe, por conta, quais perguntas do formulário de captação o fluxo faz, a ordem e o texto de cada uma.
// O sistema pergunta uma por vez; cada resposta é conferida aqui (data, número, e-mail, telefone, opção) antes de
// valer (a pergunta aberta, 'detalhes', aceita o que o cliente escrever). Respostas simples ("15/03", "150", "2") são entendidas sem IA; o resto passa pela IA (server/inbox/fluxoProposta.ts),
// que também só devolve valores conferidos por `validarValor`. No fim, `paraRespostasFormulario` converte as respostas
// nas chaves do formulário público para criar o pedido com a mesma regra (briefingDoPedido).
// Sem dependências de Node: roda também na tela de configuração.
import { telefoneValido } from './mascaras';
import type { Respostas } from './formularios/modelo';

/** 'texto_longo' = pergunta aberta (dúvidas, pedidos): a mensagem inteira do cliente é a resposta, sem IA. */
export type TipoPerguntaFluxo = 'texto' | 'texto_longo' | 'email' | 'telefone' | 'data' | 'numero' | 'opcao';
/** Opções que vêm do banco ou do modelo do formulário, montadas no servidor (`OpcoesFluxo`). */
export type OrigemOpcoesFluxo = 'natureza' | 'ocasioes' | 'local' | 'espacos' | 'infraestrutura' | 'budget' | 'perfil' | 'formatos';

export interface OpcaoFluxo {
  valor: string;
  rotulo: string;
}

export interface PerguntaCatalogo {
  chave: ChaveFluxo;
  /** Nome curto (configuração, progresso no Inbox, resumo do pedido) */
  rotulo: string;
  tipo: TipoPerguntaFluxo;
  /** Texto padrão enviado ao cliente */
  texto: string;
  /** Marcada na configuração inicial */
  padrao: boolean;
  opcoes?: OrigemOpcoesFluxo;
  /** Só é feita quando outra pergunta tem este valor */
  mostrarSe?: { chave: ChaveFluxo; valor: string };
  /** Precisa de outra pergunta antes (as opções dependem dela): é incluída junto na configuração */
  depende?: ChaveFluxo;
}

export const CHAVES_FLUXO = [
  'nome', 'natureza', 'ocasiao', 'empresa', 'data', 'convidados', 'local_tipo', 'espaco', 'infraestrutura',
  'budget', 'perfil_publico', 'formato_servico', 'email', 'whatsapp', 'detalhes',
] as const;
export type ChaveFluxo = (typeof CHAVES_FLUXO)[number];

/** Perguntas obrigatórias do formulário de captação que o fluxo sabe fazer, na ordem sugerida. */
export const CATALOGO_FLUXO: PerguntaCatalogo[] = [
  { chave: 'nome', rotulo: 'Nome', tipo: 'texto', texto: 'Para começar, qual é o seu nome?', padrao: true },
  { chave: 'natureza', rotulo: 'Corporativo ou social', tipo: 'opcao', opcoes: 'natureza', texto: 'O evento é corporativo (de empresa) ou social (casamento, aniversário, festa)?', padrao: true },
  { chave: 'ocasiao', rotulo: 'Ocasião', tipo: 'opcao', opcoes: 'ocasioes', depende: 'natureza', texto: 'Qual é a ocasião?', padrao: true },
  { chave: 'empresa', rotulo: 'Empresa', tipo: 'texto', mostrarSe: { chave: 'natureza', valor: 'B2B' }, depende: 'natureza', texto: 'Qual é o nome da empresa?', padrao: true },
  { chave: 'data', rotulo: 'Data do evento', tipo: 'data', texto: 'Qual é a data do evento?', padrao: true },
  { chave: 'convidados', rotulo: 'Convidados', tipo: 'numero', texto: 'Quantos convidados você espera?', padrao: true },
  { chave: 'local_tipo', rotulo: 'Local', tipo: 'opcao', opcoes: 'local', texto: 'O evento vai ser no nosso espaço ou em um local externo?', padrao: true },
  { chave: 'espaco', rotulo: 'Espaço', tipo: 'opcao', opcoes: 'espacos', mostrarSe: { chave: 'local_tipo', valor: 'espaco_proprio' }, depende: 'local_tipo', texto: 'Em qual dos nossos espaços?', padrao: true },
  { chave: 'infraestrutura', rotulo: 'Infraestrutura do local', tipo: 'opcao', opcoes: 'infraestrutura', mostrarSe: { chave: 'local_tipo', valor: 'externo' }, depende: 'local_tipo', texto: 'Como é a infraestrutura do local?', padrao: false },
  { chave: 'budget', rotulo: 'Verba estimada', tipo: 'opcao', opcoes: 'budget', depende: 'natureza', texto: 'Qual é a verba estimada para o evento?', padrao: false },
  { chave: 'perfil_publico', rotulo: 'Perfil do público', tipo: 'opcao', opcoes: 'perfil', mostrarSe: { chave: 'natureza', valor: 'B2B' }, depende: 'natureza', texto: 'Qual é o perfil do público?', padrao: false },
  { chave: 'formato_servico', rotulo: 'Formato de serviço', tipo: 'opcao', opcoes: 'formatos', texto: 'Qual formato de serviço você prefere?', padrao: false },
  { chave: 'email', rotulo: 'E-mail', tipo: 'email', texto: 'Qual é o seu e-mail? Vamos enviar a proposta por lá.', padrao: true },
  { chave: 'whatsapp', rotulo: 'WhatsApp', tipo: 'telefone', texto: 'Qual é o seu WhatsApp, com DDD?', padrao: true },
  // Pergunta aberta (campo "detalhes" do formulário): o cliente escreve o que quiser; a resposta vai inteira para o pedido
  { chave: 'detalhes', rotulo: 'Dúvidas e observações', tipo: 'texto_longo', texto: 'Para terminar: você tem alguma dúvida ou quer contar mais alguma coisa sobre o evento (estilo, tema, um pedido especial)? Pode escrever à vontade. Se não tiver, é só responder "não".', padrao: true },
];

const PORCHAVE = new Map(CATALOGO_FLUXO.map((p) => [p.chave, p]));
export const perguntaDoCatalogo = (chave: string): PerguntaCatalogo | undefined => PORCHAVE.get(chave as ChaveFluxo);

export const LIMITE_TEXTO_PERGUNTA = 300;

/** Pergunta escolhida para a conta: chave + texto (o do usuário ou o padrão). */
export interface PerguntaFluxo {
  chave: ChaveFluxo;
  texto: string;
}

/**
 * Lista válida para gravar: só chaves conhecidas, sem repetição, texto aparado (vazio = padrão) e as dependências
 * incluídas antes de quem depende delas (ocasião precisa de "corporativo ou social"; espaço, do local).
 */
export function normalizarPerguntas(lista: { chave: string; texto?: string | null }[]): PerguntaFluxo[] {
  const saida: PerguntaFluxo[] = [];
  const vistas = new Set<string>();
  const incluir = (chave: ChaveFluxo, texto?: string | null) => {
    if (vistas.has(chave)) return;
    const cat = PORCHAVE.get(chave)!;
    if (cat.depende && !vistas.has(cat.depende)) {
      const dep = lista.find((x) => x.chave === cat.depende);
      incluir(cat.depende, dep?.texto);
    }
    vistas.add(chave);
    const t = (texto ?? '').trim().slice(0, LIMITE_TEXTO_PERGUNTA);
    saida.push({ chave, texto: t || cat.texto });
  };
  for (const item of lista) if (PORCHAVE.has(item.chave as ChaveFluxo)) incluir(item.chave as ChaveFluxo, item.texto);
  return saida;
}

/** Configuração inicial: as perguntas marcadas como padrão, na ordem do catálogo. */
export const perguntasPadrao = (): PerguntaFluxo[] => CATALOGO_FLUXO.filter((p) => p.padrao).map((p) => ({ chave: p.chave, texto: p.texto }));

// ---------------------------------------------------------------------------
// Respostas e andamento
// ---------------------------------------------------------------------------
/** Resposta guardada: valor (null = "a definir") e o texto legível para o Inbox e o resumo. */
export interface RespostaFluxo {
  valor: string | null;
  rotulo: string;
}
export type RespostasFluxo = Partial<Record<ChaveFluxo, RespostaFluxo>>;
export type OpcoesFluxo = Partial<Record<OrigemOpcoesFluxo, OpcaoFluxo[]>> & { ocasioesPorNatureza?: Partial<Record<'B2B' | 'B2C', OpcaoFluxo[]>> };

export const A_DEFINIR = 'A definir';
/** Pergunta aberta respondida com "não" */
export const SEM_DETALHES = 'Nada a acrescentar';
/** Marcação da resposta à pergunta aberta no "Comentário do cliente" do pedido */
export const MARCA_RESPOSTA_LIVRE = 'Dúvidas e observações do cliente (resposta no Direct do Instagram):';
/** Tamanho máximo da resposta à pergunta aberta (o do texto de uma mensagem do Direct) */
export const LIMITE_RESPOSTA_LIVRE = 1000;

/** Opções da pergunta para as respostas atuais (ocasião e verba dependem de corporativo/social). */
export function opcoesDaPergunta(chave: ChaveFluxo, opcoes: OpcoesFluxo, respostas: RespostasFluxo): OpcaoFluxo[] {
  const cat = PORCHAVE.get(chave);
  if (!cat?.opcoes) return [];
  const natureza = respostas.natureza?.valor === 'B2B' ? 'B2B' : 'B2C';
  if (cat.opcoes === 'ocasioes') return opcoes.ocasioesPorNatureza?.[natureza] ?? [];
  if (cat.opcoes === 'budget') return (opcoes.budget ?? []).filter((o) => o.valor.startsWith(`${natureza}:`));
  return opcoes[cat.opcoes] ?? [];
}

/**
 * A pergunta vale para esta conversa? Condição (mostrarSe) atendida, dependência respondida com um valor e, se for de
 * opções, alguma opção disponível (sem ocasiões ligadas ao tipo, a pergunta some, como no formulário).
 */
export function perguntaAplicavel(chave: ChaveFluxo, respostas: RespostasFluxo, opcoes: OpcoesFluxo): boolean {
  const cat = PORCHAVE.get(chave);
  if (!cat) return false;
  if (cat.mostrarSe && respostas[cat.mostrarSe.chave]?.valor !== cat.mostrarSe.valor) return false;
  if (cat.depende && !respostas[cat.depende]?.valor) return false;
  if (cat.tipo === 'opcao' && opcoesDaPergunta(chave, opcoes, respostas).length === 0) return false;
  return true;
}

/** Próxima pergunta sem resposta (null = fluxo completo). */
export function proximaPergunta(perguntas: PerguntaFluxo[], respostas: RespostasFluxo, opcoes: OpcoesFluxo): PerguntaFluxo | null {
  return perguntas.find((p) => !respostas[p.chave] && perguntaAplicavel(p.chave, respostas, opcoes)) ?? null;
}

/** Andamento para o Inbox: perguntas que valem agora (respondidas + que faltam). */
export function progressoFluxo(perguntas: PerguntaFluxo[], respostas: RespostasFluxo, opcoes: OpcoesFluxo) {
  const validas = perguntas.filter((p) => respostas[p.chave] || perguntaAplicavel(p.chave, respostas, opcoes));
  const respondidas = validas.filter((p) => respostas[p.chave]).length;
  return { respondidas, total: validas.length };
}

/** Texto enviado ao cliente: a pergunta e, se for de opções, a lista numerada (dá para responder com o número). */
export function textoParaEnviar(p: PerguntaFluxo, opcoes: OpcaoFluxo[]): string {
  if (!opcoes.length) return p.texto;
  return `${p.texto}\n${opcoes.map((o, i) => `${i + 1}. ${o.rotulo}`).join('\n')}`;
}

/** Botões de resposta rápida do Instagram: até 13, com título de até 20 caracteres (não aparecem no computador). */
export const MAX_BOTOES = 13;
export const LIMITE_TITULO_BOTAO = 20;
/** Texto do button template (Instagram): até 640 caracteres. */
export const LIMITE_TEXTO_TEMPLATE = 640;

export interface BotaoResposta {
  titulo: string;
  payload: string;
}

/** Título curto da opção: sem o detalhe entre parênteses e cortado em 20 caracteres. */
export function tituloBotao(rotulo: string): string {
  const t = rotulo.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim() || rotulo.trim();
  return t.length > LIMITE_TITULO_BOTAO ? `${t.slice(0, LIMITE_TITULO_BOTAO - 1).trimEnd()}…` : t;
}

/**
 * Pergunta de escolha vira botões (o texto continua com a lista numerada, para quem está no computador). O payload
 * leva a pergunta e o número da opção: o toque volta como a resposta "N" àquela pergunta. Mais de 13 opções: só a lista.
 */
export function botoesDaPergunta(p: PerguntaFluxo, opcoes: OpcaoFluxo[]): BotaoResposta[] {
  if (!opcoes.length || opcoes.length > MAX_BOTOES) return [];
  return opcoes.map((o, i) => ({ titulo: tituloBotao(o.rotulo), payload: `fp:${p.chave}:${i + 1}` }));
}

/** Até 3 opções: button template (card com os botões, sem a lista no texto). */
export const MAX_BOTOES_TEMPLATE = 3;

/**
 * A mensagem de uma pergunta: até 3 opções → button template (o texto é só a pergunta; o card mostra os botões);
 * de 4 a 13 → respostas rápidas com a lista numerada no texto (os botões não aparecem no computador); mais de 13 ou
 * sem opções → só o texto (com a lista, se houver opções).
 */
export function mensagemDaPergunta(
  p: PerguntaFluxo,
  opcoes: OpcaoFluxo[],
  prefixo = ''
): { texto: string; botoes: { tipo: 'template' | 'rapida'; itens: BotaoResposta[] } | null } {
  const itens = botoesDaPergunta(p, opcoes);
  const comPrefixo = (t: string) => (prefixo ? `${prefixo} ${t}` : t);
  if (itens.length && itens.length <= MAX_BOTOES_TEMPLATE && comPrefixo(p.texto).length <= LIMITE_TEXTO_TEMPLATE) {
    return { texto: comPrefixo(p.texto), botoes: { tipo: 'template', itens } };
  }
  return { texto: comPrefixo(textoParaEnviar(p, opcoes)), botoes: itens.length ? { tipo: 'rapida', itens } : null };
}

/** Toque num botão do fluxo: o número da opção, se o botão é da pergunta `chave` (botão antigo de outra pergunta não vale). */
export function respostaDoBotao(payload: string | null | undefined, chave: string): string | null {
  const m = /^fp:([a-z_]+):(\d{1,2})$/.exec(payload ?? '');
  return m && m[1] === chave ? m[2] : null;
}

// ---------------------------------------------------------------------------
// Conferência dos valores
// ---------------------------------------------------------------------------
const pad = (n: number) => String(n).padStart(2, '0');
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
const MAX_CONVIDADOS = 100_000;

/** "2026-03-15" válida (dia existente). */
function dataIsoValida(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

const dataBr = (iso: string) => iso.split('-').reverse().join('/');

/**
 * Confere um valor (da IA ou do parser simples) para a pergunta. `hoje` = "AAAA-MM-DD" (fuso de São Paulo).
 * Datas passadas e números fora da faixa são recusados.
 */
export function validarValor(
  tipo: TipoPerguntaFluxo,
  valor: string | null | undefined,
  opcoes: OpcaoFluxo[],
  hoje: string
): { ok: true; valor: string; rotulo: string } | { ok: false } {
  const v = (valor ?? '').trim();
  if (!v) return { ok: false };
  switch (tipo) {
    case 'texto':
      return v.length <= 200 ? { ok: true, valor: v, rotulo: v } : { ok: false };
    case 'texto_longo': {
      const t = v.slice(0, LIMITE_RESPOSTA_LIVRE);
      return { ok: true, valor: t, rotulo: t };
    }
    case 'email': {
      const e = v.toLowerCase();
      return EMAIL.test(e) && e.length <= 255 ? { ok: true, valor: e, rotulo: e } : { ok: false };
    }
    case 'telefone': {
      const d = v.replace(/\D/g, '');
      if (!telefoneValido(d)) return { ok: false };
      const n = d.length > 11 ? d.slice(2) : d;
      const rotulo = `(${n.slice(0, 2)}) ${n.slice(2, n.length - 4)}-${n.slice(-4)}`;
      return { ok: true, valor: rotulo, rotulo };
    }
    case 'data':
      return dataIsoValida(v) && v >= hoje ? { ok: true, valor: v, rotulo: dataBr(v) } : { ok: false };
    case 'numero': {
      if (!/^\d{1,6}$/.test(v)) return { ok: false };
      const n = Number(v);
      return n >= 1 && n <= MAX_CONVIDADOS ? { ok: true, valor: String(n), rotulo: String(n) } : { ok: false };
    }
    case 'opcao': {
      const o = opcoes.find((x) => x.valor === v);
      return o ? { ok: true, valor: o.valor, rotulo: o.rotulo } : { ok: false };
    }
  }
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/**
 * Entende respostas diretas sem IA: número da opção ou o rótulo exato, data "15/03", "15/03/27" ou "15/03/2027"
 * (sem ano = a próxima ocorrência), número sozinho ("150" ou "150 pessoas"), e-mail e telefone sozinhos.
 * Texto livre (nome, empresa) não é decidido aqui: devolve null e quem chama usa a IA.
 */
export function interpretarSimples(tipo: TipoPerguntaFluxo, mensagem: string, opcoes: OpcaoFluxo[], hoje: string): string | null {
  const t = mensagem.trim().replace(/[.!]+$/, '');
  if (!t) return null;
  switch (tipo) {
    case 'opcao': {
      const n = /^(?:op[cç][aã]o\s*)?(\d{1,2})$/i.exec(t);
      if (n) return opcoes[Number(n[1]) - 1]?.valor ?? null;
      const alvo = semAcento(t);
      return opcoes.find((o) => semAcento(o.rotulo) === alvo)?.valor ?? null;
    }
    case 'data': {
      const m = /^(?:dia\s+)?(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2}|\d{4}))?$/i.exec(t);
      if (!m) return null;
      const [ah, mh, dh] = hoje.split('-').map(Number);
      const dia = Number(m[1]);
      const mes = Number(m[2]);
      let ano = m[3] ? Number(m[3].length === 2 ? `20${m[3]}` : m[3]) : ah;
      if (!m[3] && (mes < mh || (mes === mh && dia < dh))) ano += 1;
      return `${ano}-${pad(mes)}-${pad(dia)}`;
    }
    case 'numero': {
      const m = /^(?:cerca de |uns |umas |aproximadamente )?(\d{1,3}(?:\.\d{3})?|\d{1,6})\s*(pessoas|convidados|participantes)?$/i.exec(t);
      return m ? m[1].replace('.', '') : null;
    }
    case 'email':
      return EMAIL.test(t) ? t : null;
    case 'telefone':
      return /^[\d\s()+-]{8,20}$/.test(t) ? t : null;
    case 'texto':
    case 'texto_longo':
      return null;
  }
}

const CANCELAR_LIVRE = /^(quero |pode |vou )?(cancelar|cancela|cancele|desistir|desisto|parar)( o pedido| o orcamento| tudo)?$/;
const NADA_LIVRE = /^(nao|n|nada|nenhuma?|ok|obrigad[oa]|so isso|e isso|e so|tudo certo|nada mais|sem duvidas?|nao tenho|nao tenho (nenhuma )?duvidas?|nenhuma duvida|por enquanto (nao|e so|nada))( mesmo| por enquanto| nao| obrigad[oa]| e so isso| so isso)*$/;

/**
 * Resposta à pergunta aberta, sem IA: a mensagem inteira vale como resposta (uma dúvida do cliente também é resposta,
 * fica no pedido para a equipe). "não", "nada", "só isso" = nada a acrescentar; "cancelar" sozinho encerra o fluxo.
 */
export function respostaLivre(mensagem: string): { intencao: 'resposta' | 'nada' | 'cancelar'; valor: string } {
  const t = mensagem.trim();
  const simples = semAcento(t).replace(/[.,!?;:"']/g, '').replace(/\s+/g, ' ').trim();
  if (CANCELAR_LIVRE.test(simples)) return { intencao: 'cancelar', valor: '' };
  if (NADA_LIVRE.test(simples)) return { intencao: 'nada', valor: '' };
  return { intencao: 'resposta', valor: t.slice(0, LIMITE_RESPOSTA_LIVRE) };
}

// ---------------------------------------------------------------------------
// Fim do fluxo: respostas no formato do formulário de captação
// ---------------------------------------------------------------------------
/** Converte nas chaves do formulário público (b2b_/b2c_ pela natureza; sem natureza conta como social). */
export function paraRespostasFormulario(r: RespostasFluxo): Respostas {
  const b2b = r.natureza?.valor === 'B2B';
  const v = (c: ChaveFluxo) => r[c]?.valor ?? null;
  const saida: Respostas = {
    nome: v('nome'),
    email: v('email'),
    whatsapp: v('whatsapp'),
    natureza: v('natureza'),
    [b2b ? 'b2b_ocasiao' : 'b2c_ocasiao']: v('ocasiao'),
    [b2b ? 'b2b_data' : 'b2c_data']: v('data'),
    [b2b ? 'b2b_participantes' : 'b2c_adultos']: v('convidados'),
    local_tipo: v('local_tipo'),
    espaco: v('espaco'),
    infraestrutura: v('infraestrutura'),
    formato_servico: v('formato_servico'),
    detalhes: v('detalhes'),
  };
  if (b2b) {
    saida.b2b_empresa = v('empresa');
    saida.b2b_perfil = v('perfil_publico');
  }
  // A verba é guardada como "B2B:<rótulo>": no pedido vale o rótulo
  const budget = v('budget');
  if (budget) saida[b2b ? 'b2b_budget' : 'b2c_budget'] = budget.replace(/^B2[BC]:/, '');
  return saida;
}

/** Resumo legível (rótulo da pergunta: resposta), na ordem das perguntas, com "A definir" no que ficou sem valor. */
export function resumoFluxo(perguntas: PerguntaFluxo[], r: RespostasFluxo): { chave: ChaveFluxo; rotulo: string; valor: string }[] {
  return perguntas
    .filter((p) => r[p.chave])
    .map((p) => ({ chave: p.chave, rotulo: PORCHAVE.get(p.chave)!.rotulo, valor: r[p.chave]!.rotulo }));
}
