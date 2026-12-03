### -------- Build stage: produce Node SSR bundle + static assets --------
FROM oven/bun:1 AS build
ARG FRONTEND_BUILD_ID=local
LABEL org.opencontainers.image.revision="${FRONTEND_BUILD_ID}"
WORKDIR /app
COPY package.json bun.lock* bunfig.toml* ./
RUN bun install --frozen-lockfile || bun install
COPY . .
ENV FRONTEND_BUILD_ID="${FRONTEND_BUILD_ID}"
# Force node-server preset; @lovable.dev/vite-tanstack-config auto-forces
# cloudflare-module when DEV_SERVER__PROJECT_PATH is set (Lovable sandbox),
# so unset it here to make sure Docker builds emit `.output/`.
RUN rm -rf dist .output && \
    unset DEV_SERVER__PROJECT_PATH LOVABLE_SANDBOX && \
    bun run build && \
    test -f .output/server/index.mjs || (echo "ERROR: SSR entry .output/server/index.mjs missing" && ls -la .output .output/server 2>/dev/null && exit 1) && \
    test -d .output/public || (echo "ERROR: static output .output/public missing" && exit 1) && \
    grep -R -q "Income analysis reports" .output/public && \
    grep -R -q "expense.*receipt.*income.*collection.*vendor" .output/public || (echo "ERROR: ETL Income upload UI is missing from the production bundle" && exit 1)

### -------- SSR runtime image (Node) -----------------------------------
# Runs the TanStack Start SSR server on port 3000. The `web` (nginx) container
# proxies to this service.
FROM node:20-alpine AS ssr
ARG FRONTEND_BUILD_ID=local
LABEL org.opencontainers.image.revision="${FRONTEND_BUILD_ID}"
WORKDIR /app
COPY --from=build /app/.output ./.output
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]

### -------- Nginx static / reverse-proxy image ------------------------
# Serves /health and proxies:
#   /api/*  -> api  container (fastify, port 4000)
#   /*      -> ssr  container (node ssr,  port 3000)
# Upstreams are templated via env vars (API_UPSTREAM / SSR_UPSTREAM) using
# the official nginx image's built-in envsubst-on-templates entrypoint step,
# so the same image works both in docker-compose (service-name DNS) and in
# Azure Container Apps (internal FQDN DNS) without a rebuild.
FROM nginx:1.27-alpine AS web
ARG FRONTEND_BUILD_ID=local
LABEL org.opencontainers.image.revision="${FRONTEND_BUILD_ID}"
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/*
COPY web/templates/default.conf.template /etc/nginx/templates/default.conf.template
COPY web/maintenance.html /usr/share/nginx/html/maintenance.html
RUN printf '%s' "${FRONTEND_BUILD_ID}" > /usr/share/nginx/html/frontend-build-id.txt
ENV API_UPSTREAM="http://api:4000"
ENV SSR_UPSTREAM="http://ssr:3000"
EXPOSE 80
