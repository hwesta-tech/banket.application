// Eventos de jornada do Manager Hwesta que dependem de regra do Banket (fila e envio em lib/hwesta/jornadas.ts).
// Tudo aqui roda depois do COMMIT do fato e nunca lança.
import { withSystem, withTenant } from '../lib/db';
import { appUrl } from '../lib/mail';
import { entitlements, podeUsarEm } from '../lib/planos/gating';
import { avisarJornada, type ContatoJornada } from '../lib/hwesta/jornadas';
import { primeirosPassos, type PassoInicial } from './dashboard';
import { deveEscolherPlano, destinoInicial } from './planos';

export const primeiroNome = (nome: string) => nome.trim().split(/\s+/)[0] ?? '';

/** Contato no formato das jornadas. */
export function contatoJornada(u: { id?: string | null; nome: string; email: string }, role = 'owner'): ContatoJornada {
  return { role, name: u.nome.trim(), email: u.email.trim().toLowerCase(), ...(u.id ? { user_id: u.id } : {}) };
}

// Texto curto que completa "ainda falta o primeiro passo: …" (um por passo de primeirosPassos, pelo href)
const TEXTO_DO_PASSO: Record<string, string> = {
  '/configuracoes/empresa': 'completar os dados da empresa (logo e telefone)',
  '/cardapio/itens': 'cadastrar os itens do cardápio',
  '/cardapio/opcoes': 'montar as opções de cardápio',
  '/staff/servicos': 'cadastrar o staff',
  '/espacos': 'cadastrar os espaços e os valores de locação',
  '/eventos/novo': 'cadastrar o primeiro evento',
};

const PASSO_BUSCA = { texto: 'completar o perfil do buffet no Banket Busca', href: '/busca' };

/**
 * Primeiro passo que falta, a partir dos primeiros passos do dashboard. Empresa só com o Banket Busca (sem o Painel de
 * Propostas e sem o teste a escolher) não vê esses passos: o passo é o perfil do Busca.
 */
export function proximoPasso(passos: PassoInicial[], soBusca: boolean): { texto: string; href: string } {
  if (soBusca) return PASSO_BUSCA;
  const p = passos.find((x) => !x.feito);
  if (!p) return { texto: 'acompanhar os pedidos no Painel de Propostas', href: '/eventos' };
  return { texto: TEXTO_DO_PASSO[p.href] ?? p.titulo.toLowerCase(), href: p.href };
}

/**
 * account.activated: empresa criada no cadastro complementar (criarEmpresa) ou perfil do Busca assumido
 * (assumirPerfil). Contato = o proprietário, com o MESMO e-mail do account.created (o Manager casa a espera por ele).
 */
export async function avisarContaAtivada(tenantId: string, dono: { id: string; nome: string; email: string }): Promise<void> {
  try {
    const { nomeConta, ent } = await withSystem(async (db) => {
      const { rows } = await db.query<{ nome: string }>('SELECT nome FROM tenants WHERE id = $1', [tenantId]);
      return { nomeConta: rows[0]?.nome ?? '', ent: await entitlements(tenantId, db) };
    });
    const soBusca = !podeUsarEm(ent, 'propostas') && !deveEscolherPlano(ent);
    const passos = soBusca ? [] : await withTenant(tenantId, (db) => primeirosPassos(db));
    const passo = proximoPasso(passos, soBusca);
    const contato = contatoJornada(dono);
    await avisarJornada(
      'account.activated',
      {
        account_id: tenantId,
        contact: contato,
        recipients: [contato],
        data: {
          primeiro_nome: primeiroNome(dono.nome),
          nome_conta: nomeConta,
          link_painel: appUrl(destinoInicial(ent)),
          proximo_passo: passo.texto,
          link_primeiros_passos: appUrl(passo.href),
        },
      },
      { id: `account_activated:${tenantId}` }
    );
  } catch (err) {
    console.error('[jornadas] account.activated:', (err as Error).message);
  }
}
