// Funções puras da remoção definitiva + teste de integração contra um banco DESCARTÁVEL (restaurado de um backup).
// Integração: REMOCAO_TESTE_DB=postgres://…/<banco com "teste" no nome> REMOCAO_TESTE_UPLOADS=<pasta com cópias de
// {tenant}/…> npx vitest run src/server/remocaoConta.test.ts. Sem as variáveis, só os testes puros rodam.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BucketEmpresa } from '../lib/storage';
import { arestaPuxa, ErroRemocao, limparCopiasVencidas, ordemDeExclusao, removerConta, type Aresta, type DepsRemocao, type StripeRemocao } from './remocaoConta';

describe('remoção de conta: regras puras', () => {
  const a = (filho: string, pai: string, acao: string): Aresta => ({ filho, pai, acao, colunas: ['x'], refs: ['id'] });

  it('filhos antes dos pais e erro em ciclo', () => {
    const arestas = [a('eventos', 'tenants', 'c'), a('eventos', 'status_orcamento', 'r'), a('status_orcamento', 'tenants', 'c'),
      a('orcamentos', 'eventos', 'a'), a('orcamento_versoes', 'orcamentos', 'c'), a('orcamentos', 'tenants', 'c'), a('planos', 'x', 'c')];
    const ordem = ordemDeExclusao(['tenants', 'eventos', 'status_orcamento', 'orcamentos', 'orcamento_versoes'], arestas);
    const pos = (t: string) => ordem.indexOf(t);
    expect(pos('orcamento_versoes')).toBeLessThan(pos('orcamentos'));
    expect(pos('orcamentos')).toBeLessThan(pos('eventos'));
    expect(pos('eventos')).toBeLessThan(pos('status_orcamento'));
    expect(ordem.at(-1)).toBe('tenants');
    expect(() => ordemDeExclusao(['a', 'b'], [a('a', 'b', 'c'), a('b', 'a', 'c')])).toThrow(/ciclo/);
  });

  it('SET NULL só puxa a linha quando aponta para a própria empresa', () => {
    expect(arestaPuxa(a('jornada_saida', 'tenants', 'n'))).toBe(true);
    expect(arestaPuxa(a('mensagens', 'usuarios', 'n'))).toBe(false);
    expect(arestaPuxa(a('tenant_usuarios', 'usuarios', 'c'))).toBe(true);
    expect(arestaPuxa(a('eventos', 'status_orcamento', 'r'))).toBe(true);
    expect(arestaPuxa(a('orcamentos', 'eventos', 'a'))).toBe(true);
  });

  it('rotina diária apaga só as cópias com mais de 30 dias e parciais esquecidos', async () => {
    const pasta = await fs.mkdtemp(path.join(os.tmpdir(), 'copias-'));
    const id = '11111111-1111-4111-8111-111111111111';
    for (const n of [`${id}-20261120-100000.tar.gz`, `${id}-20261123-100000.tar.gz`, `${id}-20261201-000000.tar.gz`, 'outro.txt', 'x.tar.gz.parcial']) {
      await fs.writeFile(path.join(pasta, n), 'x');
    }
    const velho = new Date('2026-12-01T00:00:00Z');
    await fs.utimes(path.join(pasta, 'x.tar.gz.parcial'), velho, velho);
    const n = await limparCopiasVencidas(new Date('2026-12-22T10:00:00Z'), pasta);
    expect(n).toBe(2);
    expect((await fs.readdir(pasta)).sort()).toEqual([`${id}-20261201-000000.tar.gz`, `${id}-20261123-100000.tar.gz`, 'outro.txt'].sort());
    expect(await limparCopiasVencidas(new Date(), path.join(pasta, 'nao-existe'))).toBe(0);
    await fs.rm(pasta, { recursive: true, force: true });
  });
});

// ---------------------------------------------------------------------------
// Integração (banco descartável)
// ---------------------------------------------------------------------------

const URL_DB = process.env.REMOCAO_TESTE_DB;
const FIXTURES = process.env.REMOCAO_TESTE_UPLOADS;
const PEST = '9fa77f82-b1c8-4244-889e-f4f25bbb435a'; // empresa do site (conta de teste)
const NACASA = '36a436fe-cd3b-4036-8eb8-7922529261be'; // empresa importada do Busca e reivindicada
const ARTH = 'b6dd086b-78a0-4502-9ec4-f0c89054bb6e'; // outra empresa (recebe o usuário compartilhado)

function bucketFalso(): BucketEmpresa & { objetos: Map<string, Buffer> } {
  const objetos = new Map<string, Buffer>();
  return {
    objetos,
    async listar(prefixo) { return [...objetos.keys()].filter((k) => k.startsWith(prefixo)); },
    async ler(chave) { const b = objetos.get(chave); if (!b) throw new Error(`sem ${chave}`); return b; },
    async gravar(chave, conteudo) { objetos.set(chave, Buffer.from(conteudo)); },
    async apagar(chave) { objetos.delete(chave); },
  };
}

describe.skipIf(!URL_DB || !FIXTURES)('remoção de conta: banco descartável', { timeout: 180_000 }, () => {
  let db: pg.Client;
  let trabalho: string;
  let uploads: string;
  let copias: string;
  const bucket = bucketFalso();
  const stripeChamadas: string[] = [];
  const instagramCancelados: string[] = [];
  let stripeFalha = false;
  const stripe: StripeRemocao = {
    async assinaturasVivas(customer, assinatura) { return customer || assinatura ? ['sub_teste_remocao'] : []; },
    async encerrar(id) { if (stripeFalha) throw new Error('Stripe fora do ar (simulado)'); stripeChamadas.push(id); },
  };
  let deps: Partial<DepsRemocao>;
  let exclusivosPest: string[] = [];
  let igPest: string;

  /** Retrato do banco fora das empresas indicadas: contagem e md5 por tabela. */
  async function retrato(fora: string[], usuariosFora: string[], igFora: string[]): Promise<Record<string, string>> {
    const { rows: tabelas } = await db.query<{ t: string; tenant: boolean }>(
      `SELECT c.relname AS t, EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped) AS tenant
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`
    );
    const { rows: cu } = await db.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'usuario_id'
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`
    );
    const comUsuario = new Set(cu.map((r) => r.t));
    const out: Record<string, string> = {};
    for (const { t, tenant } of tabelas) {
      let onde = 'true';
      // Linha sem empresa de um usuário que só pertencia à empresa removida (ex.: token de senha) sai com ele
      if (tenant) onde = `(x.tenant_id IS NULL OR NOT (x.tenant_id = ANY($1::uuid[])))` + (comUsuario.has(t) ? ` AND NOT (x.tenant_id IS NULL AND x.usuario_id = ANY($2::uuid[]))` : '');
      else if (t === 'tenants') onde = `NOT (x.id = ANY($1::uuid[]))`;
      else if (t === 'usuarios') onde = `NOT (x.id = ANY($2::uuid[]))`;
      else if (t === 'hwesta_events') onde = `coalesce(x.payload->'data'->>'account_id', '') <> ALL($1::text[])`;
      else if (t === 'instagram_events') onde = `coalesce(x.payload->>'conta', '') <> ALL($3::text[])`;
      const { rows } = await db.query(
        `SELECT count(*)::int AS n, md5(coalesce(string_agg(to_jsonb(x)::text, '|' ORDER BY to_jsonb(x)::text), '')) AS h
           FROM "${t}" x WHERE ${onde} AND cardinality($1::uuid[]) >= 0 AND cardinality($2::uuid[]) >= 0 AND cardinality($3::text[]) >= 0`,
        [fora, usuariosFora, igFora]
      );
      out[t] = `${rows[0].n}:${rows[0].h}`;
    }
    return out;
  }

  async function linhasDaEmpresa(id: string): Promise<Record<string, number>> {
    const { rows: tabelas } = await db.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`
    );
    const out: Record<string, number> = {};
    for (const { t } of tabelas) {
      const { rows } = await db.query(`SELECT count(*)::int AS n FROM "${t}" WHERE tenant_id = $1`, [id]);
      if (rows[0].n) out[t] = rows[0].n;
    }
    const { rows } = await db.query('SELECT count(*)::int AS n FROM tenants WHERE id = $1', [id]);
    if (rows[0].n) out.tenants = rows[0].n;
    return out;
  }

  async function abrirCopia(arquivo: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(trabalho, 'copia-'));
    execFileSync('tar', ['-xzf', arquivo, '-C', dir]);
    return dir;
  }

  async function arquivosEm(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
      if (e.isFile()) out.push(path.relative(dir, path.join(e.parentPath, e.name)));
    }
    return out.sort();
  }

  beforeAll(async () => {
    process.env.DATABASE_URL_SYSTEM = URL_DB;
    process.env.DATABASE_URL = URL_DB;
    db = new pg.Client({ connectionString: URL_DB });
    await db.connect();
    const { rows: [banco] } = await db.query('SELECT current_database() AS d');
    if (!/teste/.test(banco.d)) throw new Error(`banco "${banco.d}" não parece descartável: o nome precisa conter "teste"`);
    trabalho = await fs.mkdtemp(path.join(os.tmpdir(), 'remocao-'));
    uploads = path.join(trabalho, 'uploads');
    copias = path.join(trabalho, 'copias');
    await fs.cp(FIXTURES!, uploads, { recursive: true });
    deps = {
      stripe, bucket,
      async cancelarWebhookInstagram(token) { instagramCancelados.push(token); },
      pastaUploads: (id) => path.join(uploads, id),
      pastaCopias: copias,
      pastaCopiasHost: '/var/backups/banket/contas-removidas',
    };

    // Cenário: usuário compartilhado, Stripe, Instagram, eventos do Manager, fila das jornadas e arquivo só no R2
    const { rows: [u] } = await db.query(
      `INSERT INTO usuarios (nome, email, senha_hash) VALUES ('Compartilhado Teste', 'compartilhado-remocao@teste.invalid', 'x') RETURNING id`
    );
    await db.query(`INSERT INTO tenant_usuarios (tenant_id, usuario_id, role, ativo) VALUES ($1, $3, 'usuario', true), ($2, $3, 'usuario', true)`, [PEST, ARTH, u.id]);
    await db.query(
      `UPDATE tenants SET stripe_customer_id = 'cus_teste_remocao', stripe_assinatura_id = 'sub_teste_remocao', stripe_assinatura_status = 'active' WHERE id = $1`,
      [PEST]
    );
    igPest = '17800000000000001';
    await db.query(
      `INSERT INTO instagram_contas (tenant_id, ig_user_id, username, token, token_expira_em) VALUES ($1, $2, 'pestanas_teste', 'token-cifrado-falso', now() + interval '30 days')`,
      [PEST, igPest]
    );
    await db.query(`INSERT INTO instagram_events (id, payload) VALUES ('teste-remocao-1', $1)`, [JSON.stringify({ conta: igPest, sender: { id: '1' }, message: { text: 'oi' } })]);
    await db.query(`INSERT INTO hwesta_events (id, type, payload) VALUES (gen_random_uuid(), 'cr.notification', $1)`, [JSON.stringify({ data: { account_id: PEST, title: 'x' } })]);
    await db.query(`INSERT INTO jornada_saida (id_evento, evento, destino, corpo, tenant_id) VALUES ('teste-remocao', 'account.closed', 'events', '{}', $1)`, [PEST]);
    await db.query(`INSERT INTO stripe_events (id, type, livemode, payload, tenant_id) VALUES ('evt_teste_remocao', 'customer.subscription.updated', false, '{}', $1)`, [PEST]);
    for (const id of [PEST, NACASA]) {
      for (const rel of await arquivosEm(path.join(uploads, id))) bucket.objetos.set(`${id}/${rel}`, await fs.readFile(path.join(uploads, id, rel)));
    }
    bucket.objetos.set(`${PEST}/documentos/so-no-r2.pdf`, Buffer.from('%PDF-1.4 só no R2'));
    bucket.objetos.set(`${ARTH}/empresa/outra.jpg`, Buffer.from('de outra empresa'));
    const { rows: ex } = await db.query(
      `SELECT usuario_id FROM tenant_usuarios t WHERE tenant_id = $1
          AND NOT EXISTS (SELECT 1 FROM tenant_usuarios o WHERE o.usuario_id = t.usuario_id AND o.tenant_id <> $1)`,
      [PEST]
    );
    exclusivosPest = ex.map((r) => r.usuario_id);
  }, 120_000);

  afterAll(async () => {
    await db?.end();
    if (trabalho) await fs.rm(trabalho, { recursive: true, force: true });
  });

  it('empresa ativa: 409 e nada muda', async () => {
    const antes = await linhasDaEmpresa(PEST);
    await expect(removerConta(PEST, { requestedBy: null, reason: null }, deps)).rejects.toMatchObject({ codigo: 'conta_ativa', status: 409 });
    expect(await linhasDaEmpresa(PEST)).toEqual(antes);
    await expect(fs.readdir(copias)).rejects.toThrow();
  });

  it('Stripe fora do ar: 502, nada apagado e cópia descartada', async () => {
    await db.query(`UPDATE tenants SET status = 'suspended', suspenso_em = now(), suspenso_motivo = 'teste' WHERE id = $1`, [PEST]);
    const antes = await linhasDaEmpresa(PEST);
    stripeFalha = true;
    await expect(removerConta(PEST, { requestedBy: null, reason: null }, deps)).rejects.toMatchObject({ codigo: 'stripe_falhou', status: 502 });
    stripeFalha = false;
    expect(await linhasDaEmpresa(PEST)).toEqual(antes);
    expect(await fs.readdir(copias)).toEqual([]);
    expect((await arquivosEm(path.join(uploads, PEST))).length).toBeGreaterThan(0);
  });

  it('cópia que não grava: 500, nada apagado e Stripe nem chamado', async () => {
    const antes = await linhasDaEmpresa(PEST);
    const arquivoNoCaminho = path.join(trabalho, 'nao-e-pasta');
    await fs.writeFile(arquivoNoCaminho, 'x');
    await expect(removerConta(PEST, { requestedBy: null, reason: null }, { ...deps, pastaCopias: path.join(arquivoNoCaminho, 'copias') }))
      .rejects.toMatchObject({ codigo: 'copia_falhou', status: 500 });
    const leituraFalha = { ...bucket, ler: async () => { throw new Error('R2 fora do ar (simulado)'); } };
    await expect(removerConta(PEST, { requestedBy: null, reason: null }, { ...deps, bucket: leituraFalha }))
      .rejects.toMatchObject({ codigo: 'copia_falhou', status: 500 });
    expect(stripeChamadas).toEqual([]);
    expect(await linhasDaEmpresa(PEST)).toEqual(antes);
    expect(await fs.readdir(copias)).toEqual([]);
  });

  it('remove a empresa do site: banco, disco, R2, Stripe, Instagram; outras empresas intactas; cópia completa', async () => {
    const antesOutras = await retrato([PEST], exclusivosPest, [igPest]);
    const antesLinhas = await linhasDaEmpresa(PEST);
    const arquivosAntes = [...new Set([...(await arquivosEm(path.join(uploads, PEST))), 'documentos/so-no-r2.pdf'])].sort();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await removerConta(PEST, { requestedBy: 'admin@hwesta.test', reason: 'teste de remoção' }, deps);
    log.mockRestore();
    expect(r).not.toBeNull();

    // banco
    expect(await linhasDaEmpresa(PEST)).toEqual({});
    const { rows: us } = await db.query('SELECT count(*)::int AS n FROM usuarios WHERE id = ANY($1::uuid[])', [exclusivosPest]);
    expect(us[0].n).toBe(0);
    const { rows: comp } = await db.query(
      `SELECT tu.tenant_id FROM usuarios u JOIN tenant_usuarios tu ON tu.usuario_id = u.id WHERE u.email = 'compartilhado-remocao@teste.invalid'`
    );
    expect(comp.map((c) => c.tenant_id)).toEqual([ARTH]);
    const { rows: ev } = await db.query(`SELECT count(*)::int AS n FROM hwesta_events WHERE payload->'data'->>'account_id' = $1`, [PEST]);
    expect(ev[0].n).toBe(0);
    const { rows: ig } = await db.query(`SELECT count(*)::int AS n FROM instagram_events WHERE payload->>'conta' = $1`, [igPest]);
    expect(ig[0].n).toBe(0);
    expect(await retrato([PEST], exclusivosPest, [igPest])).toEqual(antesOutras);
    for (const [t, n] of Object.entries(antesLinhas)) expect(r!.rows_deleted[t], t).toBe(n);
    expect(r!.rows_deleted.usuarios).toBe(exclusivosPest.length);

    // arquivos
    await expect(fs.stat(path.join(uploads, PEST))).rejects.toThrow();
    expect([...bucket.objetos.keys()].filter((k) => k.startsWith(`${PEST}/`))).toEqual([]);
    expect(bucket.objetos.has(`${ARTH}/empresa/outra.jpg`)).toBe(true);
    expect(r!.files_deleted).toBe(arquivosAntes.length);

    // integrações
    expect(stripeChamadas).toEqual(['sub_teste_remocao']);
    expect(r!.stripe.canceled_subscription).toBe('sub_teste_remocao');
    expect(instagramCancelados).toEqual(['token-cifrado-falso']);
    expect(r!.busca).toBeNull();

    // cópia
    const nome = path.basename(r!.copy.path);
    expect(r!.copy.path).toBe(`/var/backups/banket/contas-removidas/${nome}`);
    expect(nome).toMatch(new RegExp(`^${PEST}-\\d{8}-\\d{6}\\.tar\\.gz$`));
    const arq = path.join(copias, nome);
    const st = await fs.stat(arq);
    expect(st.mode & 0o777).toBe(0o600);
    expect(st.size).toBe(r!.copy.bytes);
    expect(new Date(r!.copy.expires_at).getTime() - new Date(r!.removed_at).getTime()).toBe(30 * 86_400_000);
    const dir = await abrirCopia(arq);
    const manifesto = JSON.parse(await fs.readFile(path.join(dir, 'manifesto.json'), 'utf8'));
    expect(manifesto.conta.id).toBe(PEST);
    expect(manifesto.pedido_por).toBe('admin@hwesta.test');
    for (const [t, n] of Object.entries(r!.rows_deleted)) {
      const linhas = JSON.parse(await fs.readFile(path.join(dir, 'banco', `${t}.json`), 'utf8'));
      expect(linhas.length, t).toBe(n);
      expect(manifesto.linhas[t], t).toBe(n);
    }
    const contas = JSON.parse(await fs.readFile(path.join(dir, 'banco', 'instagram_contas.json'), 'utf8'));
    expect(contas[0].token).toBe('[omitido na cópia]');
    const tenants = JSON.parse(await fs.readFile(path.join(dir, 'banco', 'tenants.json'), 'utf8'));
    expect(tenants[0].stripe_customer_id).toBe('cus_teste_remocao');
    expect((await arquivosEm(path.join(dir, 'arquivos')))).toEqual(arquivosAntes);
    expect(await fs.readFile(path.join(dir, 'arquivos', 'documentos', 'so-no-r2.pdf'), 'utf8')).toBe('%PDF-1.4 só no R2');

    // de novo: 404
    expect(await removerConta(PEST, { requestedBy: null, reason: null }, deps)).toBeNull();
  });

  it('empresa importada do Busca: perfil volta à vitrine sem dono, o resto sai', async () => {
    const { rows: [perfil] } = await db.query(
      `SELECT p.id, p.slug, p.espaco_id FROM busca_perfis p JOIN busca_importacao i ON i.perfil_id = p.id WHERE p.tenant_id = $1`,
      [NACASA]
    );
    const { rows: [t0] } = await db.query('SELECT slug FROM tenants WHERE id = $1', [NACASA]);
    const { rows: [claim] } = await db.query('SELECT min(created_at) AS em FROM tenant_usuarios WHERE tenant_id = $1', [NACASA]);
    // Foto da importação (antes da reivindicação) e foto enviada pelo dono (depois)
    await fs.mkdir(path.join(uploads, NACASA, 'busca'), { recursive: true });
    await fs.writeFile(path.join(uploads, NACASA, 'busca', 'importada.webp'), 'foto importada');
    await fs.writeFile(path.join(uploads, NACASA, 'busca', 'do-dono.webp'), 'foto do dono');
    await db.query(
      `INSERT INTO busca_fotos (tenant_id, perfil_id, path, created_at) VALUES ($1, $2, 'busca/importada.webp', $3::timestamp - interval '1 day'),
              ($1, $2, 'busca/do-dono.webp', $3::timestamp + interval '1 day')`,
      [NACASA, perfil.id, claim.em]
    );
    const { rows: ex } = await db.query(
      `SELECT usuario_id FROM tenant_usuarios t WHERE tenant_id = $1
          AND NOT EXISTS (SELECT 1 FROM tenant_usuarios o WHERE o.usuario_id = t.usuario_id AND o.tenant_id <> $1)`,
      [NACASA]
    );
    const { rows: [vitrine0] } = await db.query(
      `SELECT count(*)::int AS n FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id WHERE p.publicado AND t.status = 'active'`
    );
    await db.query(`UPDATE tenants SET status = 'canceled', suspenso_em = now(), suspenso_motivo = 'teste' WHERE id = $1`, [NACASA]);
    const antesOutras = await retrato([NACASA], ex.map((e) => e.usuario_id), []);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await removerConta(NACASA, { requestedBy: 'admin@hwesta.test', reason: null }, deps);
    log.mockRestore();
    expect(r?.busca?.modo).toBe('devolvido_a_importacao');
    const novo = r!.busca!.tenant_id;
    expect(novo).not.toBe(NACASA);
    expect(r!.stripe.canceled_subscription).toBeNull();

    expect(await linhasDaEmpresa(NACASA)).toEqual({});
    expect(await retrato([NACASA, novo], ex.map((e) => e.usuario_id), [])).toEqual(antesOutras);

    const { rows: [t] } = await db.query('SELECT * FROM tenants WHERE id = $1', [novo]);
    expect(t).toMatchObject({ slug: t0.slug, origem_cadastro: 'importacao', status: 'active', stripe_customer_id: null, onboarding_completo: false });
    const { rows: [p] } = await db.query('SELECT * FROM busca_perfis WHERE id = $1', [perfil.id]);
    expect(p).toMatchObject({ tenant_id: novo, slug: perfil.slug, publicado: true, logo_path: null, nivel: 'gratuito' });
    const linhasNovo = await linhasDaEmpresa(novo);
    expect(linhasNovo.tenant_usuarios).toBeUndefined();
    expect(linhasNovo.busca_importacao).toBe(1);
    expect(linhasNovo.busca_fotos).toBe(1);
    expect(linhasNovo.tenant_plano_historico).toBe(1);
    const { rows: fotos } = await db.query('SELECT path FROM busca_fotos WHERE perfil_id = $1', [perfil.id]);
    expect(fotos.map((f) => f.path)).toEqual(['busca/importada.webp']);
    if (perfil.espaco_id && p.espaco_id) expect(linhasNovo.espacos).toBe(1);
    // vitrine: mesmo número de perfis publicados de empresas ativas (o da NaCasa continua lá)
    const { rows: [vitrine1] } = await db.query(
      `SELECT count(*)::int AS n FROM busca_perfis p JOIN tenants t ON t.id = p.tenant_id WHERE p.publicado AND t.status = 'active'`
    );
    expect(vitrine1.n).toBe(vitrine0.n); // contado antes de cancelar a NaCasa: o perfil dela segue publicado
    // arquivos: a foto importada mudou de pasta; o resto saiu
    expect(await fs.readFile(path.join(uploads, novo, 'busca', 'importada.webp'), 'utf8')).toBe('foto importada');
    expect(bucket.objetos.has(`${novo}/busca/importada.webp`)).toBe(true);
    await expect(fs.stat(path.join(uploads, NACASA))).rejects.toThrow();
    expect([...bucket.objetos.keys()].filter((k) => k.startsWith(`${NACASA}/`))).toEqual([]);
    // cópia tem tudo, inclusive o que ficou na vitrine
    const dir = await abrirCopia(path.join(copias, path.basename(r!.copy.path)));
    const perfis = JSON.parse(await fs.readFile(path.join(dir, 'banco', 'busca_perfis.json'), 'utf8'));
    expect(perfis.map((x: { id: string }) => x.id)).toContain(perfil.id);
    expect(await arquivosEm(path.join(dir, 'arquivos'))).toContain('busca/do-dono.webp');
  });

  it('ErroRemocao carrega o código do contrato', () => {
    expect(new ErroRemocao('conta_ativa', 409).message).toBe('conta_ativa');
  });
});
