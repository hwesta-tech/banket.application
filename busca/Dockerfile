# Banket Busca (vitrine pública). O contexto do build é a RAIZ do repositório (ver docker-compose.yml): a vitrine
# importa o código comum de app/src e os estáticos comuns de app/public. O que entra no contexto está em
# Dockerfile.dockerignore (só app/src, app/public e busca/).
FROM node:22-alpine AS builder

WORKDIR /repo/busca
COPY busca/package.json busca/package-lock.json ./
RUN npm ci
COPY app/src /repo/app/src
COPY app/public /repo/app/public
COPY busca/ ./
# Os arquivos de app/src resolvem "astro" subindo a árvore de pastas: aponta para as dependências deste app
RUN ln -s /repo/busca/node_modules /repo/node_modules
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4321
COPY --from=builder /repo/busca/node_modules ./node_modules
COPY --from=builder /repo/busca/dist ./dist
COPY --from=builder /repo/busca/package.json ./
# Processo sem root: o app só lê o volume de uploads e não grava em disco
USER node
EXPOSE 4321
CMD ["node", "./dist/server/entry.mjs"]
