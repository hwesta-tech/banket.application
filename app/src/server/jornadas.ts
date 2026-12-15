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

// Janela da varredura do marco de valor: maior que o intervalo do agendador (10 min) para tolerar uma cor parada.
// Empresas que chegaram ao marco antes disso não são avisadas (o evento não existia).
const JANELA_PRIMEIRO_VALOR = '2 hours';

/**
 * onboarding.first_value: a primeira proposta da empresa enviada a um cliente (orcamento_versoes.enviado_em). Roda no
 * agendador; id estável primeiro_valor:<empresa>, então um só por empresa mesmo com as duas cores do blue-green.
 * Contato = o proprietário mais antigo (o mesmo da conta ativada). Devolve quantas empresas foram avisadas.
 */
export async function varrerPrimeiroValor(): Promise<number> {
  const empresas = await withSystem(async (db) => {
    const { rows } = await db.query<{ tenant_id: string; nome_conta: string; dono_id: string; dono_nome: string; dono_email: string }>(
      `WITH primeira AS (
         SELECT o.tenant_id, min(v.enviado_em) AS em
           FROM orcamento_versoes v JOIN orcamentos o ON o.id = v.orcamento_id
          WHERE v.enviado_em IS NOT NULL
            AND o.tenant_id IN (SELECT o2.tenant_id FROM orcamento_versoes v2 JOIN orcamentos o2 ON o2.id = v2.orcamento_id
                                 WHERE v2.enviado_em > now() - $1::interval)
          GROUP BY o.tenant_id
       )
       SELECT p.tenant_id, t.nome AS nome_conta, u.id AS dono_id, u.nome AS dono_nome, u.email AS dono_email
         FROM primeira p
         JOIN tenants t ON t.id = p.tenant_id
         JOIN LATERAL (SELECT u.id, u.nome, u.email FROM tenant_usuarios tu JOIN usuarios u ON u.id = tu.usuario_id
                        WHERE tu.tenant_id = p.tenant_id AND tu.ativo AND tu.role = 'owner'
                        ORDER BY tu.created_at LIMIT 1) u ON true
        WHERE p.em > now() - $1::interval`,
      [JANELA_PRIMEIRO_VALOR]
    );
    return rows;
  });
  let n = 0;
  for (const e of empresas) {
    const contato = contatoJornada({ id: e.dono_id, nome: e.dono_nome, email: e.dono_email });
    const modo = await avisarJornada(
      'onboarding.first_value',
      {
        account_id: e.tenant_id,
        contact: contato,
        recipients: [contato],
        data: {
          primeiro_nome: primeiroNome(e.dono_nome),
          nome_conta: e.nome_conta,
          marco: 'A primeira proposta foi enviada a um cliente',
          proximo_passo: 'acompanhar a resposta do cliente no Inbox',
          link_proximo_passo: appUrl('/inbox'),
        },
      },
      { id: `primeiro_valor:${e.tenant_id}` }
    );
    if (modo !== 'off') n++;
  }
  return n;
}
