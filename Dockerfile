# syntax=docker/dockerfile:1
# atto-mcp as a stdio MCP server (Docker MCP Catalog, `docker run -i`).
# Only for the npm package at the repo root: the landing page in site/ is deployed separately and ignores this file.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:22-slim
ENV NODE_ENV=production \
    ATTO_CONFIG=/config/atto.config.json \
    ATTO_DEMO_DIR=/data/demo
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY public ./public
COPY docker/entrypoint.mjs ./docker/entrypoint.mjs
RUN ln -s /app/dist/cli.js /usr/local/bin/atto-mcp \
 && mkdir -p /data /config \
 && chown node:node /data /config
USER node
WORKDIR /data
LABEL org.opencontainers.image.title="atto-mcp" \
      org.opencontainers.image.description="Audit log, approvals and undo for AI agents: an MCP proxy that records every tool call." \
      org.opencontainers.image.source="https://github.com/zfir-dev/atto-mcp" \
      org.opencontainers.image.licenses="MIT"
# No arguments: proxy $ATTO_CONFIG if that file exists, else the built-in demo. With arguments: `atto-mcp <args>`.
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "/app/docker/entrypoint.mjs"]
