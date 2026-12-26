# Offline fallback only. Pin both locally built, trusted demo image IDs before use.
FROM crp-demo-browser:latest AS browser
COPY infra/scripts/browser.mjs packages/automation-engine/browser.mjs
COPY infra/scripts/admission.mjs packages/automation-engine/admission.mjs
COPY packages/automation-engine/resource-sample.mjs packages/automation-engine/resource-sample.mjs

FROM crp-demo-api:latest AS demo
COPY package.json tsconfig.json ./
COPY apps/api/ apps/api/
COPY apps/worker/ apps/worker/
COPY packages/ packages/
COPY apps/web/out/ apps/web/out/
COPY tests/store.ts tests/store.ts
COPY infra/scripts/container-demo.mjs infra/scripts/container-demo.mjs
COPY infra/scripts/resource-control.mjs infra/scripts/governor.mjs infra/scripts/
