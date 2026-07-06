# syntax=docker/dockerfile:1

# ---- build stage: compile TypeScript -> dist/ ----
FROM node:20-bookworm-slim AS build
WORKDIR /app
# Install ALL deps (incl. dev) for the TypeScript build.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage: production deps + compiled output only ----
FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

# Production dependencies only (ssh2's native addon is optional — pure-JS fallback
# is used, so no build toolchain is required here).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Compiled app.
COPY --from=build /app/dist ./dist

# Brand assets served by the HTTP routes (logo / icon on the landing + Slack pages).
COPY assets ./assets

# Persistent data (server registry + OAuth installations) lives here; mount a
# volume over it. Owned by the unprivileged `node` user that the base image ships.
RUN mkdir -p /app/data && chown -R node:node /app
USER node

# Health + OAuth HTTP port.
EXPOSE 3000

# Liveness probe (no curl in the slim image — use Node's global fetch).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SLACK_OAUTH_PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/app.js"]
