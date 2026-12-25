FROM node:24-bookworm-slim AS tooling
WORKDIR /srv
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@10.34.10 && npm cache clean --force
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/web/package.json apps/web/
COPY packages/automation-engine/package.json packages/automation-engine/
COPY packages/contracts/package.json packages/contracts/

# Keep build dependencies, Chromium downloads and the pnpm store out of the app image.
FROM tooling AS compile
COPY apps/web/ apps/web/
COPY packages/contracts/ packages/contracts/
RUN --mount=type=tmpfs,target=/tmp \
    pnpm install --frozen-lockfile --ignore-scripts --store-dir=/tmp/store \
    && pnpm build \
    && rm -rf node_modules apps/web/node_modules packages/*/node_modules apps/web/.next

FROM tooling AS dependencies
RUN --mount=type=tmpfs,target=/tmp \
    pnpm --filter commerce-reliability install --prod --ignore-scripts --frozen-lockfile --store-dir=/tmp/store \
    && rm -rf node_modules/.pnpm/@next+swc-* node_modules/.pnpm/@img+sharp-*

FROM tooling AS browser-dependencies
RUN pnpm --filter @crp/engine install --prod --frozen-lockfile --ignore-scripts \
    && rm -rf /root/.local/share/pnpm/store

FROM node:24-bookworm-slim AS browser
WORKDIR /srv
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=browser-dependencies /srv/node_modules ./node_modules
COPY --from=browser-dependencies /srv/packages/automation-engine/node_modules ./packages/automation-engine/node_modules
RUN packages/automation-engine/node_modules/.bin/playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /ipc
COPY infra/scripts/browser.mjs packages/automation-engine/browser.mjs
COPY infra/scripts/admission.mjs packages/automation-engine/admission.mjs
USER node
CMD ["node","packages/automation-engine/browser.mjs"]

FROM node:24-bookworm-slim AS service
WORKDIR /srv
ENV NODE_ENV=production
COPY --from=dependencies /srv/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY apps/api/ apps/api/
COPY apps/worker/ apps/worker/
COPY packages/ packages/
COPY --from=compile /srv/apps/web/out/ apps/web/out/
RUN install -d -o node -g node -m 0700 /data
USER node
CMD ["node","--import","tsx","apps/api/main.ts"]

FROM service AS demo
COPY tests/store.ts tests/store.ts
COPY infra/scripts/container-demo.mjs infra/scripts/container-demo.mjs
CMD ["node","--import","tsx","infra/scripts/container-demo.mjs","api"]
