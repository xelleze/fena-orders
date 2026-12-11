# syntax=docker/dockerfile:1.7

ARG NODE_VERSION=22.24.0
ARG BUN_VERSION=1.4.5
ARG NGINX_VERSION=1.29

FROM oven/bun:${BUN_VERSION}-slim AS bun

FROM node:${NODE_VERSION}-bookworm-slim AS toolchain
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
ENV HUSKY=0
WORKDIR /repo

FROM toolchain AS manifests
COPY package.json bun.lock ./
COPY patches ./patches
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/application/package.json packages/application/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/errors/package.json packages/errors/
COPY packages/id/package.json packages/id/
COPY packages/providers/package.json packages/providers/
COPY packages/queue/package.json packages/queue/
COPY packages/telemetry/package.json packages/telemetry/
COPY packages/tsconfig/package.json packages/tsconfig/
COPY tests/package.json tests/

FROM manifests AS deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

FROM deps AS build
COPY . .
ARG VITE_API_URL=/api
ENV VITE_API_URL=${VITE_API_URL}
RUN bun run build --filter=@orders/api --filter=@orders/worker --filter=@orders/web

FROM manifests AS api-deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter=@orders/api

FROM manifests AS worker-deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter=@orders/worker

FROM node:${NODE_VERSION}-bookworm-slim AS node-runtime
ENV NODE_ENV=production TZ=UTC
WORKDIR /repo

FROM node-runtime AS api
COPY --from=api-deps /repo/node_modules ./node_modules
COPY --from=api-deps /repo/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /repo/apps/api/dist ./apps/api/dist
WORKDIR /repo/apps/api
USER node
EXPOSE 3000
CMD ["node", "dist/server.mjs"]

FROM node-runtime AS worker
COPY --from=worker-deps /repo/node_modules ./node_modules
COPY --from=worker-deps /repo/apps/worker/node_modules ./apps/worker/node_modules
COPY --from=build /repo/apps/worker/dist ./apps/worker/dist
WORKDIR /repo/apps/worker
USER node
CMD ["node", "dist/main.mjs"]

FROM nginxinc/nginx-unprivileged:${NGINX_VERSION}-alpine AS web
ENV API_UPSTREAM=http://api:3000 DNS_RESOLVER=127.0.0.11
COPY docker/web/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
