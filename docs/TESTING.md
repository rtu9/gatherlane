# Validation ledger (16 November 2026)

## Completed in originating ChatGPT execution workspace
- Node domain tests plus local HTTP end-to-end lifecycle: **4/4 passed** (matching prototype implementation). No payment operations.
- Static YAML topology/Flux stage ordering: passed for matching local manifests.
- AV identity interface test: fail-closed contract passed. This is **not** real AV authentication.
- Local XeLaTeX/Beamer pitch compiled to 10-page PDF; GitHub contains separately versioned ten-slide `pitch/deck.tex`, to be rebuilt and rechecked in Codex/Work.

## Not yet validated
- Tests on exact GitHub checkout and a successful vinext/Vite+ Node/Nitro build.
- Browser Playwright tests (previous local Chromium navigation was blocked).
- Live Kubernetes/K3s and FluxCD reconciliation, CloudNativePG deployment, PostgreSQL persistence/backup/restore.
- Real AV provider authentication, live EVE services, secure storage, email delivery, multi-tenant authorization, paid customers, and production deployment.

## Commands to run in authorized cloud environment
```sh
npm test
npm run check:architecture
npm install
npm run build:web
# Bootstrap K3s, FluxCD, private deploy keys and CNPG before applying k8s/flux.
cd pitch && make
```

Never run GitHub Actions; quotas are exhausted. Never deploy the demo to production or use real client data.

Track unresolved gates in private [issue #1](https://github.com/imxade/gatherlane/issues/1).
