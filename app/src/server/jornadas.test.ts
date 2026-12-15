import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/db', () => ({ withSystem: vi.fn(), withTenant: vi.fn() }));
vi.mock('./planos', () => ({ deveEscolherPlano: vi.fn(), destinoInicial: vi.fn() }));

const { contatoJornada, primeiroNome, proximoPasso } = await import('./jornadas');

const passo = (href: string, feito: boolean, titulo = 'Passo') => ({ titulo, descricao: '', href, feito });

describe('proximoPasso', () => {
  it('é o primeiro passo não feito, em texto que completa a frase', () => {
    const r = proximoPasso([passo('/configuracoes/empresa', true), passo('/cardapio/itens', false), passo('/eventos/novo', false)], false);
    expect(r).toEqual({ texto: 'cadastrar os itens do cardápio', href: '/cardapio/itens' });
  });

  it('empresa só com o Banket Busca vai para o perfil', () => {
    expect(proximoPasso([passo('/cardapio/itens', false)], true)).toEqual({
      texto: 'completar o perfil do buffet no Banket Busca',
      href: '/busca',
    });
  });

  it('tudo feito leva ao Painel de Propostas; passo desconhecido usa o título', () => {
    expect(proximoPasso([passo('/eventos/novo', true)], false).href).toBe('/eventos');
    expect(proximoPasso([passo('/novo', false, 'Algo Novo')], false).texto).toBe('algo novo');
  });
});

describe('contato', () => {
  it('normaliza o e-mail e leva o user_id', () => {
    expect(contatoJornada({ id: 'u1', nome: ' Maria Souza ', email: 'Maria@Buffet.com.br ' })).toEqual({
      role: 'owner', name: 'Maria Souza', email: 'maria@buffet.com.br', user_id: 'u1',
    });
    expect(contatoJornada({ nome: 'Ana', email: 'ana@x.com' })).toEqual({ role: 'owner', name: 'Ana', email: 'ana@x.com' });
    expect(primeiroNome('  Maria  Souza')).toBe('Maria');
  });
});
