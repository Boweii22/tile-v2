# One image: the relay, which also serves the built web app on the same port.
# Build:  docker build -t tile .
# Run:    docker run -p 8787:8787 tile    then open http://localhost:8787
# Put it behind HTTPS (a reverse proxy) for phones: see docs/https.md.

FROM node:24-alpine AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/web/package.json apps/web/
COPY apps/relay/package.json apps/relay/
COPY packages/core/package.json packages/core/
COPY packages/sdk/package.json packages/sdk/
COPY worlds/pond/package.json worlds/pond/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @tile/web build \
 && pnpm --filter @tile/relay deploy --prod --legacy /out

FROM node:24-alpine
ENV NODE_ENV=production PORT=8787 STATIC_DIR=/app/public
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/package.json ./package.json
COPY --from=build /src/apps/relay/src ./src
COPY --from=build /src/apps/web/dist ./public
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "src/main.ts"]
