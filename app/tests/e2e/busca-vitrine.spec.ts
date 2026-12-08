import { expect, test } from '@playwright/test';
import { psql } from './helpers';

// Banket Busca, fase 3: vitrine pública e ranking. Usa o seed 011_busca_demo (clientes Banket: Sabor de Festa, Casa
// Jardim, Mesa Posta, Villa Toscana; gratuitos: Brasa & Cia, Doce Encanto, Food Truck, Ateliê, Recanto; não
// publicado: Sabores do ABC). A vitrine é outro app (../busca): em dev roda em http://localhost:4322; para outro endereço, use VITRINE=<url>.
const V = process.env.VITRINE ?? 'http://localhost:4322';
// Perfis gratuitos usam o id do perfil no endereço (migration 036); o nome antigo fica em slugs_antigos
const slugDe = (antigo: string) => psql(`SELECT slug FROM busca_perfis WHERE slug = '${antigo}' OR '${antigo}' = ANY(slugs_antigos)`);
const nomes = async (page: import('@playwright/test').Page) => page.locator('[data-buffet]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.nome));

test.describe('Banket Busca: vitrine', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => sessionStorage.clear());
  });

  test('home: buscador, tipos com contagem real, destaques e depoimentos; JSON-LD do site', async ({ page }) => {
    await page.goto(`${V}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('buffet certo');
    await expect(page.getByRole('search', { name: 'Buscar buffets' })).toBeVisible();
    await expect(page.locator('.vh-categoria', { hasText: 'Casamento' })).toContainText(/\d+ buffets?/);
    await expect(page.locator('#h-destaques')).toBeVisible();
    await expect(page.locator('.vh-depoimento').first()).toBeVisible();
    const ld = await page.locator('script[type="application/ld+json"]').first().textContent();
    expect(JSON.parse(ld!)['@type']).toBe('WebSite');
  });

  test('reivindicação: busca só sem buffet escolhido; "Trocar buffet" traz a busca de volta', async ({ page }) => {
    // Acesso direto: sem buffet escolhido, a busca aparece
    await page.goto(`${V}/para-buffets/reivindicar`);
    await expect(page.getByRole('search', { name: 'Buscar o seu buffet' })).toBeVisible();
    // Vindo do perfil: o buffet já está selecionado e a busca some
    await page.goto(`${V}/para-buffets/reivindicar/${slugDe('buffet-sabor-de-festa')}`);
    await expect(page.locator('.rv-buffet-cabeca')).toContainText('Sabor de Festa');
    await expect(page.getByRole('search', { name: 'Buscar o seu buffet' })).toHaveCount(0);
    // Tirando a seleção, a busca volta
    await page.getByRole('link', { name: /Trocar buffet/ }).click();
    await expect(page.getByRole('search', { name: 'Buscar o seu buffet' })).toBeVisible();
    await expect(page.locator('.rv-buffet-cabeca')).toHaveCount(0);
  });

  test('busca: clientes Banket primeiro, selo e disponibilidade só para cliente', async ({ page }) => {
    const data = psql(`SELECT to_char(current_date + 3, 'YYYY-MM-DD')`);
    await page.goto(`${V}/buscar?tipo=aniversario&cidade=santo-andre-sp&data=${data}`);
    const lista = await nomes(page);
    expect(lista.slice(0, 2).sort()).toEqual(['Buffet Sabor de Festa', 'Villa Toscana Recepções']);
    const sabor = page.locator('[data-buffet="buffet-sabor-de-festa"]');
    await expect(sabor).toContainText('Cliente Banket');
    await expect(sabor).toContainText('Disponível na data');
    const brasa = page.locator(`[data-buffet="${slugDe('brasa-e-cia-churrasco')}"]`);
    await expect(brasa).not.toContainText('Cliente Banket');
    await expect(brasa).toContainText('Consultar disponibilidade');
  });

  test('data ocupada na agenda elimina só o cliente Banket', async ({ page }) => {
    const ocupada = psql(`SELECT to_char(min(e.data_evento), 'YYYY-MM-DD') FROM eventos e JOIN status_orcamento s ON s.id = e.status_id
                          JOIN tenants t ON t.id = e.tenant_id WHERE t.slug = 'buffet-sabor-de-festa' AND s.variante = 'aprovado' AND e.data_evento >= current_date`);
    await page.goto(`${V}/buscar?tipo=aniversario&cidade=santo-andre-sp&data=${ocupada}`);
    const lista = await nomes(page);
    expect(lista).not.toContain('Buffet Sabor de Festa');
    expect(lista).toContain('Brasa & Cia Churrasco');
  });

  test('capacidade e tipo eliminam; filtros ficam na URL e viram chips', async ({ page }) => {
    await page.goto(`${V}/buscar?tipo=infantil&cidade=santo-andre-sp&convidados=80`);
    expect((await nomes(page)).sort()).toEqual(['Buffet Sabor de Festa', 'Doce Encanto Festas']);
    await page.locator('.vr-lateral').getByLabel('Espaço próprio do buffet').check();
    await page.waitForURL(/local=espaco/);
    await expect(page.locator('.vr-chip', { hasText: 'Espaço próprio' })).toBeVisible();
    await page.locator('.vr-chip', { hasText: 'Espaço próprio' }).click();
    await page.waitForURL((u) => !u.search.includes('local='));
  });

  test('estado vazio com sugestões reais para ampliar a busca', async ({ page }) => {
    await page.goto(`${V}/buscar?tipo=casamento&cidade=santo-andre-sp&convidados=900`);
    await expect(page.locator('.vr-vazio')).toContainText('Nenhum buffet encontrado');
    const sugestao = page.locator('.vr-sugestao', { hasText: 'Sem o número de convidados' });
    await expect(sugestao).toBeVisible();
    await sugestao.click();
    await expect(page.locator('[data-buffet]').first()).toBeVisible();
  });

  test('perfil: pagante abre o formulário no modal; não pagante mostra os contatos', async ({ page }) => {
    // Pagante = nível cliente (plano pago ou teste) com formulário ativo; o formulário marcado para o Busca vem primeiro
    const pagante = psql(`SELECT p.slug || '|' || f.slug FROM busca_perfis p JOIN formularios f ON f.tenant_id = p.tenant_id AND f.ativo
                            WHERE p.publicado AND p.nivel = 'cliente' ORDER BY f.usar_no_busca DESC, f.created_at LIMIT 1`).split('|');
    await page.goto(`${V}/buffet/${pagante[0]}?tipo=casamento&data=2027-05-20&convidados=120`);
    await expect(page.locator('[data-abrir-contatos]')).toHaveCount(0);
    await page.locator('.vp-aside [data-abrir-orcamento]').click();
    await expect(page.locator('[data-modal-orcamento]')).toBeVisible();
    await expect(page.locator('[data-frame-orcamento]')).toHaveAttribute('src', new RegExp(`/f/${pagante[1]}\\?busca=[0-9a-f-]{36}&tipo=casamento&data=2027-05-20&convidados=120$`));
    const form = page.frameLocator('[data-frame-orcamento]');
    await expect(form.locator('input[name="natureza"][value="B2C"]')).toBeChecked();
    await page.locator('[data-modal-orcamento] [data-fechar-modal]').click();

    const gratuito = psql(`SELECT slug FROM busca_perfis WHERE publicado AND nivel = 'gratuito' AND whatsapp IS NOT NULL LIMIT 1`);
    await page.goto(`${V}/buffet/${gratuito}`);
    await expect(page.locator('[data-abrir-orcamento]')).toHaveCount(0);
    await page.locator('.vp-aside [data-abrir-contatos]').click();
    await expect(page.locator('.vp-contato', { hasText: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/55\d{10,11}$/);
  });

  test('perfil: cliente mostra cardápios e JSON-LD; nenhuma menção a preço; gratuito sem cardápio', async ({ page }) => {
    await page.goto(`${V}/buffet/buffet-sabor-de-festa?convidados=80`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Buffet Sabor de Festa');
    await expect(page.locator('.vp-cabeca')).toContainText('Cliente Banket');
    await expect(page.locator('#h-cardapios')).toHaveText('Cardápios');
    await page.getByText('Ver cardápio').first().click();
    await expect(page.locator('.vp-cardapio').first()).toContainText('Coxinha de frango');
    await expect(page.locator('main')).not.toContainText('R$');
    await expect(page.locator('main')).not.toContainText('por pessoa');
    const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent())!);
    expect(ld.aggregateRating.reviewCount).toBeGreaterThan(0);
    expect(ld).not.toHaveProperty('makesOffer');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/buffet\/buffet-sabor-de-festa$/);

    await page.goto(`${V}/buffet/brasa-e-cia-churrasco?data=${psql(`SELECT to_char(current_date + 20, 'YYYY-MM-DD')`)}`);
    await expect(page.locator('#h-cardapios')).toHaveCount(0);
    await expect(page.getByText('Ver cardápio')).toHaveCount(0);
    await expect(page.locator('.vp-aside')).toContainText('Consultar disponibilidade');
  });

  test('endereço do perfil: gratuito usa o id; nome antigo e id do cliente redirecionam (301)', async ({ page, request }) => {
    const id = slugDe('brasa-e-cia-churrasco');
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const antigo = await request.get(`${V}/buffet/brasa-e-cia-churrasco?convidados=50`, { maxRedirects: 0 });
    expect(antigo.status()).toBe(301);
    expect(antigo.headers().location).toMatch(new RegExp(`/buffet/${id}\\?convidados=50$`));
    await page.goto(`${V}/buffet/${id}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Brasa');
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`/buffet/${id}$`));
    // Cliente Banket com endereço próprio: o id leva ao endereço com o nome
    const idCliente = psql(`SELECT id FROM busca_perfis WHERE slug = 'buffet-sabor-de-festa'`);
    const res = await request.get(`${V}/buffet/${idCliente}`, { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    expect(res.headers().location).toMatch(/\/buffet\/buffet-sabor-de-festa$/);
  });

  test('galeria do topo: sem foto real só a imagem padrão; 1 foto sozinha; miniaturas a partir da 2ª', async ({ page }) => {
    const brasa = slugDe('brasa-e-cia-churrasco');
    await page.goto(`${V}/buffet/${brasa}`);
    await expect(page.locator('.vp-galeria img')).toHaveCount(1);
    await expect(page.locator('.vp-galeria-extra')).toHaveCount(0);
    const perfil = `(SELECT id FROM busca_perfis WHERE slug = '${brasa}')`;
    try {
      psql(`INSERT INTO busca_fotos (tenant_id, perfil_id, path, ordem, capa) SELECT tenant_id, id, '/busca-demo/mesa-1.svg', 90, false FROM busca_perfis WHERE id = ${perfil}`);
      await page.goto(`${V}/buffet/${brasa}?x=1`);
      await expect(page.locator('.vp-galeria')).toHaveClass(/vp-galeria--1/);
      await expect(page.locator('.vp-galeria-principal img')).toHaveAttribute('src', '/busca-demo/mesa-1.svg');
      await expect(page.locator('.vp-galeria-extra')).toHaveCount(0);
      psql(`INSERT INTO busca_fotos (tenant_id, perfil_id, path, ordem, capa) SELECT tenant_id, id, '/busca-demo/salao-1.svg', 91, false FROM busca_perfis WHERE id = ${perfil}`);
      await page.goto(`${V}/buffet/${brasa}?x=2`);
      await expect(page.locator('.vp-galeria')).toHaveClass(/vp-galeria--2/);
      await expect(page.locator('.vp-galeria-extra')).toHaveCount(1);
    } finally {
      psql(`DELETE FROM busca_fotos WHERE perfil_id = ${perfil} AND path LIKE '/busca-demo/%'`);
    }
  });

  test('páginas de categoria e local: 301 das URLs antigas, H1, canonical, breadcrumb, 404 e sitemap', async ({ page, request }) => {
    // Landing antiga e busca só por tipo (+ cidade) vão para o endereço novo
    const antiga = await request.get(`${V}/buffet/casamento/campinas`, { maxRedirects: 0 });
    expect(antiga.status()).toBe(301);
    expect(antiga.headers().location).toMatch(/\/buffet-para-casamento\/campinas-sp\/$/);
    const busca = await request.get(`${V}/buscar?tipo=casamento&cidade=campinas-sp`, { maxRedirects: 0 });
    expect(busca.status()).toBe(301);
    expect(busca.headers().location).toMatch(/\/buffet-para-casamento\/campinas-sp\/$/);
    // Com filtro além do tipo, continua na busca (noindex, canonical para a página-base)
    expect((await request.get(`${V}/buscar?tipo=casamento&cidade=campinas-sp&convidados=100`, { maxRedirects: 0 })).status()).toBe(200);
    // Barra final e ?pagina=1 padronizados
    expect((await request.get(`${V}/buffet-para-casamento/campinas-sp`, { maxRedirects: 0 })).status()).toBe(301);
    expect((await request.get(`${V}/buffet-para-casamento/campinas-sp/?pagina=1`, { maxRedirects: 0 })).status()).toBe(301);

    await page.goto(`${V}/buffet-para-casamento/campinas-sp/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Buffet para casamento em Campinas');
    await expect(page).toHaveTitle(/^Buffet para casamento em Campinas: \d+ buffets? com orçamento grátis \| Banket Busca$/);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/buffet-para-casamento\/campinas-sp\/$/);
    const tipos = await page.locator('script[type="application/ld+json"]').evaluateAll((els) => els.map((e) => JSON.parse(e.textContent ?? '{}')['@type']));
    expect(tipos).toContain('BreadcrumbList');
    await expect(page.locator('.vl-migalhas')).toContainText('Buffet para casamento');
    await expect(page.locator('.vr-intro')).toBeVisible();
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);

    expect((await request.get(`${V}/buffet-categoria-inexistente/`)).status()).toBe(404);
    expect((await request.get(`${V}/buffets-em/cidade-que-nao-existe-xx/`)).status()).toBe(404);
    const sitemap = await request.get(`${V}/sitemap-cidades.xml`);
    expect(sitemap.headers()['content-type']).toContain('application/xml');
    const indice = await (await request.get(`${V}/sitemap.xml`)).text();
    for (const grupo of ['paginas', 'categorias', 'cidades', 'perfis']) expect(indice).toContain(`/sitemap-${grupo}.xml</loc>`);
    const perfis = await (await request.get(`${V}/sitemap-perfis.xml`)).text();
    expect(perfis).toContain('/buffet/');
    expect(perfis).not.toContain('/buffet/sabores-do-abc</loc>');
  });

  test('nunca expõe perfil não publicado nem empresa suspensa', async ({ request }) => {
    expect((await request.get(`${V}/buffet/sabores-do-abc`)).status()).toBe(404);
    const buscaAntes = await (await request.get(`${V}/buscar?cidade=santo-andre-sp`)).text();
    expect(buscaAntes).not.toContain('Sabores do ABC');
    psql(`UPDATE tenants SET status = 'suspended' WHERE slug = 'doce-encanto-festas'`);
    try {
      expect((await request.get(`${V}/buffet/doce-encanto-festas`)).status()).toBe(404);
      expect(await (await request.get(`${V}/buscar?cidade=sao-caetano-do-sul-sp`)).text()).not.toContain('Doce Encanto');
    } finally {
      psql(`UPDATE tenants SET status = 'active' WHERE slug = 'doce-encanto-festas'`);
    }
  });

  test('páginas públicas sem cookie e com cache; busca livre fora do índice', async ({ request }) => {
    const res = await request.get(`${V}/buffet/casa-jardim-eventos`);
    expect(res.headers()['set-cookie']).toBeUndefined();
    expect(res.headers()['cache-control']).toContain('s-maxage=300');
    expect(await (await request.get(`${V}/buscar`)).text()).toContain('<meta name="robots" content="noindex, follow"');
  });
});

test.describe('Banket Busca: vitrine no celular', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('resumo editável e gaveta de filtros', async ({ page }) => {
    await page.goto(`${V}/buscar?tipo=aniversario&cidade=santo-andre-sp`);
    await expect(page.locator('.fbusca--barra')).toBeHidden();
    await page.locator('[data-resumo-botao]').click();
    await expect(page.locator('.fbusca--barra')).toBeVisible();
    await page.getByRole('button', { name: /Filtros/ }).click();
    const gaveta = page.locator('[data-gaveta-filtros]');
    await expect(gaveta).toBeVisible();
    await gaveta.getByLabel('Em domicílio').check();
    await gaveta.getByRole('button', { name: 'Ver buffets' }).click();
    await page.waitForURL(/local=domicilio/);
  });
});

// Sem o beforeEach acima: a sessão guarda a última busca para o "Voltar aos resultados" do perfil
test('busca: o card leva ao perfil (sem seleção) e o perfil volta para a mesma busca', async ({ page }) => {
  const busca = `${V}/buscar?cidade=sao-paulo-sp&ordem=avaliacao`;
  await page.goto(busca);
  await expect(page.locator('[data-selecionar], [data-barra-selecao]')).toHaveCount(0);
  const card = page.locator('[data-buffet]').first();
  await card.locator('.bcard-acoes a', { hasText: 'Ver detalhes' }).click();
  await page.waitForURL(/\/buffet\//);
  await expect(page.locator('[data-voltar-busca]')).toHaveAttribute('href', new RegExp(`${busca.replace(/[?.]/g, '\\$&')}$`));
});
