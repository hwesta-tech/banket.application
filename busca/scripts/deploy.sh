#!/usr/bin/env bash
# Publica o Banket Busca (vitrine pública): gera a imagem, troca o contêiner banket-busca e confere.
# Não toca no SaaS (blue-green), no Postgres nem no Nginx. A troca derruba a vitrine por poucos segundos.
#
# Uso (de qualquer diretório):  busca/scripts/deploy.sh      ou, de app/:  make busca-deploy
# Antes: `git pull` e, se o commit trouxer migration ou rota interna nova, o deploy do SaaS (make deploy).
set -euo pipefail

BUSCA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${BUSCA_ENV_FILE:-$BUSCA_DIR/../app/.env}"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$BUSCA_DIR/docker-compose.yml")
PORT="${BUSCA_PORT:-5176}"

[ -f "$ENV_FILE" ] || { echo "✗ não achei $ENV_FILE"; exit 1; }
cd "$BUSCA_DIR"

echo "▸ 1/4 Guardando a versão atual para rollback"
if docker image inspect banket-busca:latest >/dev/null 2>&1; then
  docker image tag banket-busca:latest banket-busca:previous
  # Um contêiner parado segura a imagem: um "docker image prune" só apaga imagens sem contêiner.
  docker rm -f banket-busca-previous >/dev/null 2>&1 || true
  docker create --name banket-busca-previous banket-busca:previous >/dev/null
fi

echo "▸ 2/4 Gerando a imagem"
DOCKER_BUILDKIT=1 "${COMPOSE[@]}" build

echo "▸ 3/4 Trocando o contêiner"
"${COMPOSE[@]}" up -d

echo "▸ 4/4 Verificando"
for _ in $(seq 1 30); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)" = "200" ] && break
  sleep 1
done
check() { # caminho esperado
  local got; got=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT$1")
  if [ "$got" = "$2" ]; then echo "  ✓ $1 → $got"; else echo "  ✗ $1 → $got (esperado $2)"; return 1; fi
}
ok=0
check /api/health 200 || ok=1
check / 200 || ok=1
check /buscar 200 || ok=1
check /sitemap.xml 200 || ok=1
check /robots.txt 200 || ok=1
check /pagina-que-nao-existe-xyz 404 || ok=1
if [ $ok -ne 0 ]; then
  "${COMPOSE[@]}" logs --tail 30 busca || true
  echo "✗ Verificação falhou. Para voltar à imagem anterior: make busca-rollback (ver busca/README.md)"
  exit 1
fi
echo "✓ Banket Busca publicado ($(git -C "$BUSCA_DIR" log --oneline -1 2>/dev/null || echo 'sem git'))."
