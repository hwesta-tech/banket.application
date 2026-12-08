#!/usr/bin/env bash
# Volta o Banket Busca para a imagem anterior (banket-busca:previous). Rodar de novo desfaz a volta.
# Uso: busca/scripts/rollback.sh      ou, de app/:  make busca-rollback
set -euo pipefail

BUSCA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${BUSCA_ENV_FILE:-$BUSCA_DIR/../app/.env}"
COMPOSE=(docker compose --env-file "$ENV_FILE" -f "$BUSCA_DIR/docker-compose.yml")
PORT="${BUSCA_PORT:-5176}"

docker image inspect banket-busca:previous >/dev/null 2>&1 || { echo "✗ não há imagem anterior (banket-busca:previous)"; exit 1; }
docker image tag banket-busca:latest banket-busca:trocando
docker image tag banket-busca:previous banket-busca:latest
docker image tag banket-busca:trocando banket-busca:previous
docker image rm banket-busca:trocando >/dev/null
"${COMPOSE[@]}" up -d --no-build --force-recreate
for _ in $(seq 1 30); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/health" || true)" = "200" ] && { echo "✓ imagem anterior no ar"; exit 0; }
  sleep 1
done
echo "✗ a imagem anterior não respondeu em 127.0.0.1:$PORT"; exit 1
