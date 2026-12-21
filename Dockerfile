# syntax=docker/dockerfile:1
# SolSus web app. One image, two processes:
#   web:   docker run -p 3000:3000 --env-file .env.local ghcr.io/<owner>/sol-sus
#   game:  docker run -p 3001:3001 -e PORT=3001 -v solsus-games:/app/.mp-state ghcr.io/<owner>/sol-sus node server/mp-server.mjs
# NEXT_PUBLIC_* values are inlined into the browser bundle at build time, so pass them as build
# args; server-only settings (CHAIN_WRITER, keys, LLM provider...) are read at run time.

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /app
ARG NEXT_PUBLIC_SOLANA_RPC_URL=""
ARG NEXT_PUBLIC_SOLSUS_PROGRAM_ID=""
ARG NEXT_PUBLIC_MP_URL=""
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build args arrive as environment variables even when empty, and the code falls back to its defaults
# with `??`, which an empty string defeats: unset the empty ones. prebuild runs `npm run sync`.
RUN for v in NEXT_PUBLIC_SOLANA_RPC_URL NEXT_PUBLIC_SOLSUS_PROGRAM_ID NEXT_PUBLIC_MP_URL; do \
      [ -z "$(printenv "$v")" ] && unset "$v"; \
    done; \
    npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/package.json /app/next.config.mjs ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/src/data ./src/data
COPY --from=build --chown=node:node /app/server ./server
COPY --from=build --chown=node:node /app/src/engine ./src/engine
COPY --from=build --chown=node:node /app/src/chain ./src/chain
RUN mkdir .mp-state && chown node:node .mp-state
USER node
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npx", "--no-install", "next", "start"]
