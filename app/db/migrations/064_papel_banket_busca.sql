-- Papel de banco da vitrine pública do Banket Busca (app separado em ../busca, contêiner banket-busca).
--
-- Até aqui a vitrine rodava dentro do SaaS e lia pelo dono das tabelas (superusuário), só com a transação em
-- READ ONLY. O app separado conecta com este papel: sem superusuário, enxerga apenas o que a vitrine consulta e
-- grava só os contadores de métricas. BYPASSRLS é necessário porque a vitrine cruza empresas (as tabelas têm
-- FORCE ROW LEVEL SECURITY por tenant); o que limita o papel é a lista de GRANTs abaixo. O filtro do que é
-- público (perfil publicado, empresa ativa) continua no SQL da vitrine.
--
-- O papel nasce NOLOGIN: scripts/migrate.mjs liga o LOGIN e define a senha quando BUSCA_DB_PASSWORD existe.
-- Nada é concedido por padrão a tabelas novas: cada tabela que a vitrine passar a ler pede um GRANT em migration.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'banket_busca') THEN
    CREATE ROLE banket_busca NOLOGIN;
  END IF;
END $$;

ALTER ROLE banket_busca NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 20;
ALTER ROLE banket_busca SET statement_timeout = '8s';
ALTER ROLE banket_busca SET idle_in_transaction_session_timeout = '15s';

-- Tabelas do próprio Busca e catálogos sem dado sensível: leitura da tabela inteira
GRANT SELECT ON
  busca_cidades, busca_perfis, busca_perfil_cidades, busca_fotos, busca_bloqueios, busca_avaliacoes, busca_pedidos,
  status_orcamento, categorias_evento, tipos_evento,
  cardapio_opcoes, cardapio_opcao_secoes, cardapio_opcao_itens, catalogo_secoes, catalogo_itens
TO banket_busca;

-- Tabelas centrais do SaaS: só as colunas que a vitrine usa (situação da empresa, agenda ocupada, depoimentos,
-- endereço do formulário de orçamento, existência de usuário e de pedido em análise)
GRANT SELECT (id, status, origem_cadastro) ON tenants TO banket_busca;
GRANT SELECT (tenant_id) ON tenant_usuarios TO banket_busca;
GRANT SELECT (id, tenant_id, data_evento, status_id, tipo_evento_id, categoria_evento_id, espaco_id) ON eventos TO banket_busca;
GRANT SELECT (id, tenant_id, evento_id, nota_busca, depoimento, depoimento_nome, busca_oculta, busca_resposta, respondida_em)
  ON pesquisa_envios TO banket_busca;
GRANT SELECT (id, tenant_id, slug, ativo, usar_no_busca, created_at) ON formularios TO banket_busca;
GRANT SELECT (perfil_id, status) ON busca_reivindicacoes TO banket_busca;

-- Única escrita: contadores do dia (aparições, visualizações, cliques), por INSERT ... ON CONFLICT DO UPDATE
GRANT SELECT, INSERT, UPDATE ON busca_metricas_dia TO banket_busca;
