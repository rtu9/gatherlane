# Production-readiness acceptance — gatherlane (16 November 2026)

**State: NOT PRODUCTION READY.** Source uses TypeScript and React/TSX exclusively for application code; Docker, Kubernetes YAML, SQL and XeLaTeX are necessary nonapplication formats. Cloudflare is not the host; use Kubernetes, K3s on local/VPS, Flux CD and a cluster-owned CloudNativePG operator. Optional agents use Vercel EVE only. GitHub Actions are disabled.

## Complete implementation to be done before release

1. **Dependency integrity:** On the private checkout with Node 24+, run `npm install`, commit a private lockfile, then run `npm test`, `npm run test:coverage`, `npm run check:types`, `npm run check`, `npm run check:manifests`, and `NITRO_PRESET=node npm run build`. Fix version/type errors and replace Dockerfile's mutable npm install with a reproducible locked installation. Verify the output executable.
2. **Browser:** install official Playwright Chromium with `npx playwright install chromium`, run `npm run test:e2e` and fix failures; test invalid forms, expired/replayed/withdrawn links, forbidden access, mobile rendering, CSRF, XSS, upload/file errors, CSV formula injection and accessibility. This is untested here.
3. **AV identity:** obtain the exact official AV SDK/issuer/JWKS, audience, tenant/role mapping, revocation and session model. Replace the intentionally fail-closed `identity/av-contract.ts` with verified authentication. Never trust user-supplied tenant IDs. Integrate tenant transactions behind AV principals, with strict authorization for every administrative route.
4. **Persistence:** replace `src/domain.ts` in-memory stores with transactional CloudNativePG-backed repositories. Apply `db/migrations/001_foundation.sql` and `002_product_schema.sql` on an actual database with a separate migration role, test the upgrade path, enforce RLS and audit/outbox idempotency, verify concurrent request transitions and two-tenant isolation. Current migrations have not run.
5. **Sensitive data:** keep link hashes, not raw reusable tokens, in persistent tables. Add replay checks and expiry/revocation. Gatherlane must migrate base64 demo uploads to private encrypted object storage with content scanning, allowed types, safe downloads, retention and deletion; Marginlock must record immutable quote versions, decisions and invoice references. Secure actual client emails through a durable delivery outbox; do not send automatically without consent.
6. **Cluster:** on an authorized Linux host, install K3s then Flux CD. Create a read-only SSH deploy key for this private repository, secret `gatherlane-flux-readonly-key` in `flux-system`, apply `k8s/flux/source.yaml`, and choose exactly **one** `platform-cloudnativepg` owner for the cluster using `k8s/bootstrap/platform-cloudnativepg.yaml`. The per-application stages in `k8s/flux/stages.yaml` wait for CNPG and keep the app **suspended**. Verify database readiness, import a private image digest, create demo-only secret if testing the dev app, then `flux resume kustomization gatherlane-application`. Real TLS/Ingress requires AV and data controls.
7. **Backup/restore and operations:** migrate, restart, back up/restore CNPG, test failover and rollback, enforce namespace access controls and TLS/egress policies, set alerts/limits, prove no public demo exposure, document cost. A 1-instance local-path K3s Cluster is a development fixture and not a resilient production DB.
8. **Agents:** Vercel EVE is optional and separate. Install `agent/package.json`, configure `EVE_MODEL_ID` and approved six service contracts (still unspecified), protected `/eve/` and `/.well-known/workflow/` routes, AV auth, compatible durable Workflow World, sandbox isolation, secrets and limits. Never invoke provider SDKs directly or allow an agent to perform binding financial/client actions without human approval.
9. **Commercial pilot:** sandbox subscription checkout only; no marketplace payout/escrow/MoR. Get real customer interviews, paid pilots, security review and incident/runbook readiness before production sign-off.

## Verified here

Locally reconstructed TypeScript domain/API unit and Request/Response flows: **11/11 passed**; offline TS domain type check and reconstructed current YAML topology checks passed. Actual GitHub checkout, vinext/Vite+ compile, Playwright, K3s, PostgreSQL, AV and EVE have **not** passed. Npm DNS EAI_AGAIN and Chromium timeout were observed. Do not claim a verified release until live tests with evidence exist.

## Exact commands

```sh
npm install
npm test
npm run test:coverage
npm run check:types
npm run check:manifests
npm run check
NITRO_PRESET=node npm run build
npx playwright install chromium
npm run test:e2e
# On K3s host, after installing Flux and creating private source credentials:
kubectl apply -f k8s/flux/source.yaml
kubectl apply -f k8s/bootstrap/platform-cloudnativepg.yaml # only ONE app per shared cluster
kubectl apply -k k8s/flux
flux get kustomizations
kubectl -n gatherlane-dev get clusters.postgresql.cnpg.io
# Import image and set secrets before:
flux resume kustomization gatherlane-application
```

**Release remains blocked until real cluster and production-authenticated functional tests are green.**
