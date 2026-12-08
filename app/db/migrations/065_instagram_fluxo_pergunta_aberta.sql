-- 065_instagram_fluxo_pergunta_aberta.sql
-- Fluxo de geração de proposta no Direct (08/12/2026): pergunta aberta "Dúvidas e observações" (chave 'detalhes'), a
-- última do fluxo, em que o cliente escreve o que quiser; a resposta vai para o "Comentário do cliente" do pedido.
-- Entra ligada por padrão: as contas que já gravaram a configuração ganham a pergunta no fim da lista (quem não quiser
-- desliga na aba da conta). O texto é o padrão de lib/fluxoProposta.ts (CATALOGO_FLUXO).
-- Compatível com a versão anterior: a versão antiga ignora chaves que não conhece (normalizarPerguntas). Idempotente.

UPDATE instagram_fluxo_config
   SET perguntas = perguntas || jsonb_build_array(jsonb_build_object(
         'chave', 'detalhes',
         'texto', 'Para terminar: você tem alguma dúvida ou quer contar mais alguma coisa sobre o evento (estilo, tema, um pedido especial)? Pode escrever à vontade. Se não tiver, é só responder "não".'))
 WHERE NOT perguntas @> '[{"chave": "detalhes"}]'::jsonb;
