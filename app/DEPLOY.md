# Deploy na VPS

Produção: `https://app.banket.com.br` — Docker Compose (`docker-compose.prod.yml`) + Nginx no host, deploy **blue-green**
(sem indisponibilidade).

## Como funciona

- Duas cópias do app: `webapp_blue` (`127.0.0.1:${APP_PORT_BLUE}`, padrão 5168) e `webapp_green`
  (`127.0.0.1:${APP_PORT_GREEN}`, padrão 5169). Mesmo Postgres, mesmo volume de uploads.
- O Nginx envia o tráfego para o upstream `banket_app`, definido em `/etc/nginx/conf.d/banket-upstream.conf`.
- A cada deploy, `scripts/deploy-remoto.sh` constrói e sobe a cor **inativa**, espera ela responder, reescreve o
  upstream, dá `nginx -t` + `reload` (gracioso) e, após 15 s de drenagem, **para** a cor antiga (sem remover).
- Se a cor nova não subir, o Nginx não é tocado e a versão atual segue no ar.
- A cor ativa fica em `.deploy-ativo` (fora do git).

## Fluxo do dia a dia

O SaaS fica em `app/` dentro do repositório (`site/`, `help/` e `busca/` são projetos à parte, na raiz). O `Makefile` e o
`.env` ficam em `app/`, fora do git: cada ambiente tem o seu, e `make deploy` faz a coisa certa em cada um. Todos os
comandos abaixo rodam em `app/`.

**No Mac (dev):**

```bash
git add … && git commit -m "…" && git push
make deploy      # valida e publica na VPS por SSH (= scripts/deploy.sh)
make rollback    # volta para a versão anterior, se algo der errado
```

Recusa o deploy se houver commits não enviados, valida build + testes do commit numa cópia limpa,
roda o blue-green na VPS por SSH e confere a URL pública.

**Na VPS** (`ssh synka-main`, `cd /var/www/banket/app`):

```bash
make deploy      # git pull + blue-green aqui mesmo (sem a validação de build/testes do Mac)
make rollback
make status      # cor ativa, commit e containers
make logs        # logs da cor ativa
make psql
```

Makefile da VPS (se precisar recriar; as linhas de comando começam com TAB):

```make
.PHONY: deploy rollback status logs psql help-deploy help-rollback help-logs busca-deploy busca-rollback busca-logs r2-sync r2-sync-dry

DC = docker compose -f docker-compose.prod.yml

deploy:
	git pull --ff-only
	@bash scripts/deploy-remoto.sh

rollback:
	@bash scripts/deploy-remoto.sh --rollback

status:
	@echo "cor ativa: $$(cat .deploy-ativo 2>/dev/null || echo '?')"
	@git log --oneline -1
	@$(DC) ps -a

logs:
	$(DC) logs -f --tail 100 webapp_$$(cat .deploy-ativo)

psql:
	$(DC) exec postgres psql -U banket_user banket_db

# Central de Ajuda (../help/, ver ../help/DEPLOY.md)
help-deploy:
	@bash ../help/scripts/deploy.sh

help-rollback:
	@bash ../help/scripts/rollback.sh

help-logs:
	docker logs -f --tail 100 banket-help

# Banket Busca (../busca/): vitrine pública em contêiner próprio (banket-busca); gera a imagem e troca só ele
busca-deploy:
	@bash ../busca/scripts/deploy.sh

# Banket Busca: volta para a imagem anterior (rodar de novo desfaz)
busca-rollback:
	@bash ../busca/scripts/rollback.sh

busca-logs:
	docker logs -f --tail 100 banket-busca

# Cloudflare R2 (14/12/2026): manda ao bucket os arquivos do volume de uploads que ainda não estão lá
# (migração dos antigos e envio que falhou). Idempotente, nunca apaga. Ver scripts/r2-sync.mjs.
r2-sync:
	@node scripts/r2-sync.mjs

r2-sync-dry:
	@node scripts/r2-sync.mjs --dry-run
```

## ⚠ Migrations precisam ser compatíveis com a versão anterior

Durante a troca, a versão antiga continua atendendo com o banco **já migrado** pela nova (as migrations rodam na
inicialização do container). E o `make rollback` volta o código, mas **não** desfaz migrations. Então:

- **Adicionar** tabela/coluna (nullable ou com default): ok.
- **Remover ou renomear** coluna/tabela: em dois deploys — primeiro o código para de usar, no deploy seguinte a
  migration remove.
- Nunca editar uma migration que já rodou em produção; sempre criar um arquivo novo.

## Primeira instalação

```bash
git clone git@github.com:hwesta-tech/banket.application.git /var/www/banket
cd /var/www/banket/app
cp .env.example .env
# Edite o .env: senhas fortes para POSTGRES_PASSWORD e APP_DB_PASSWORD,
# JWT_SECRET (openssl rand -base64 48), APP_URL=https://app.banket.com.br, RESEND_API_KEY
nano .env
printf 'upstream banket_app {\n    server 127.0.0.1:5168;\n}\n' > /etc/nginx/conf.d/banket-upstream.conf
# Rede compartilhada com o Manager Hwesta (o compose de produção a declara como externa; sem ela o up falha)
docker network inspect hwesta_external_net >/dev/null 2>&1 || docker network create hwesta_external_net
```

As chaves `HWESTA_APP_KEY` / `HWESTA_MANAGER_KEY` não são preenchidas à mão: o registro da plataforma no Manager
as gera e grava no `.env` (ver [INTEGRACAO_HWESTA.md](INTEGRACAO_HWESTA.md)).

`/etc/nginx/sites-enabled/app.banket.com.br.conf`:

```nginx
server {
    listen 80;
    server_name app.banket.com.br;
    client_max_body_size 20m;
    location / {
        proxy_pass http://banket_app;
        proxy_next_upstream error timeout;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

```bash
nginx -t && systemctl reload nginx
certbot --nginx -d app.banket.com.br
bash scripts/deploy-remoto.sh     # primeira subida
```

## Útil (na VPS)

```bash
cd /var/www/banket/app
alias dc='docker compose -f docker-compose.prod.yml'
cat .deploy-ativo                  # cor no ar
dc ps
dc logs -f webapp_$(cat .deploy-ativo)
dc exec postgres psql -U banket_user banket_db
```

## Stripe: virada para produção

A conta Stripe é **a da Hwesta, compartilhada** com Yosp, Artabri e Embarke: cada sistema tem seus produtos
(`lookup_key` `banket_*`), sua configuração do Portal do Cliente (`metadata.app = 'banket'`) e seu endpoint de webhook;
todo objeto que o Banket cria leva `metadata.app = 'banket'` e o webhook ignora o que é de outro sistema. A chave
`STRIPE_SECRET_KEY_PROD` é a chave live da conta (a mesma da Yosp, de propósito). Padrão: `/var/www/hwesta/docs/padrao-integracao-stripe.md`.

Até a virada, `STRIPE_AMBIENTE=dev` (sandbox). Pré-requisito: a Yosp já publicada com o webhook que ignora eventos de
outros sistemas (sem isso, todo checkout do Banket faz o webhook da Yosp responder 500 e o Stripe acaba desativando o
endpoint dela) e o Portal da Yosp com configuração própria.

1. **Código publicado** (`make deploy`) com a configuração própria do Portal e o `metadata.app`. Continua em `dev`.
2. **Backup**: `dc exec -T postgres pg_dump -U banket_user banket_db | gzip > ~/backup-banket-antes-stripe-live-$(date +%Y%m%d%H%M).sql.gz`
3. **Webhook live** (Dashboard › Desenvolvedores › Webhooks, modo live, ou API): URL
   `https://app.banket.com.br/api/webhooks/stripe`, versão da API `2026-09-30.endive`, eventos `invoice.*`,
   `customer.subscription.*`, `checkout.session.completed`, `customer.updated`, `payment_method.attached`,
   `charge.dispute.created`, `charge.refunded`, `refund.created`, `refund.updated`. Copie o `whsec_` **deste** endpoint
   para `STRIPE_WEBHOOK_SECRET_PROD` no `.env` (hoje está o do endpoint da Yosp, que não serve).
4. **Produtos, preços e Portal no live**: `node scripts/stripe-bootstrap.mjs --live --dry-run`, conferir, e
   `node scripts/stripe-bootstrap.mjs --live`. Grava os `price_` live em `planos` e cria o Portal do Banket.
   A partir daqui o app em `dev` não acha os preços na sandbox: siga direto para os passos 5 e 6.
5. **Limpar a sandbox do banco**: `dc exec -T postgres psql -U banket_user -d banket_db -v ON_ERROR_STOP=1 < scripts/stripe-limpar-teste.sql`
   (eventos `livemode = false`, faturas e o espelho da assinatura de teste; o plano das empresas fica).
6. **Ligar**: `STRIPE_AMBIENTE=prod` no `.env` e `make deploy` (recria os contêineres; `restart` não relê o `.env`).
   Conferir: `docker exec banket-webapp_$(cat .deploy-ativo)-1 printenv STRIPE_AMBIENTE`.
7. **Prova real**: contratar o Essencial mensal no cartão com uma empresa da equipe → `stripe_events` com
   `livemode = t` e sem `error`, plano promovido, e-mail/jornada recebidos → reembolsar pelo Dashboard. Repetir no Pix.
8. **Jornadas de cobrança** no Manager (`billing.*`) em `live` para o Banket antes do primeiro cliente Pix.

## Banket Busca (busca.banket.com.br)

A vitrine pública é um app à parte (`../busca`, contêiner `banket-busca` em `127.0.0.1:5176`), fora do blue-green do
SaaS; as telas internas e de cadastro ficam em `app.banket.com.br`. Runbook completo em [busca/README.md](../busca/README.md).

- Publicar: `make busca-deploy` (gera a imagem, troca o contêiner e confere; a vitrine fica fora do ar por poucos
  segundos). Voltar: `make busca-rollback`. Logs: `make busca-logs`.
- O Busca importa código de `app/src`: mudou `lib/busca/*`, `BuffetCard`, `CampoCidade`, `busca.css` ou `global.css`?
  Rode `make deploy` **e** `make busca-deploy`.
- Ordem quando o commit traz migration ou rota interna nova para a vitrine: primeiro `make deploy`, depois `make busca-deploy`.
- `.env` (este, de `app/`): `BUSCA_DB_PASSWORD` (senha do papel de banco `banket_busca`; o `migrate.mjs` liga o login
  na subida do SaaS) e `BUSCA_INTERNO_KEY` (chamadas internas busca → SaaS). Gere com `openssl rand -hex 32`.

- DNS: registro `busca` no Cloudflare (proxy ligado).
- Nginx: `/etc/nginx/sites-enabled/busca.banket.com.br.conf` (proxy para `127.0.0.1:5176`; modelo em `busca/deploy/nginx.conf`);
  HTTPS pelo Certbot (`certbot --nginx -d busca.banket.com.br`).
- `.env`: `BUSCA_URL=https://busca.banket.com.br` e `COOKIE_DOMAIN=.banket.com.br` (a sessão vale nos dois hosts).
  Mudou o `.env`? `make deploy` recria os contêineres (um `docker restart` não relê as variáveis).
