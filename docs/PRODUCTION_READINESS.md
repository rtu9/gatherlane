# Production-readiness gate — gatherlane (2026-11-16)

**Decision: BLOCKED FOR PRODUCTION.** The server refuses NODE_ENV=production. This is intentional; it is not a deployment bug to bypass.

## What is implemented (private GitHub master)
- Deterministic API/domain prototype with local HTTP E2E tests; client links expire/revoke, submitted/approved state transitions are guarded, and Marginlock rotates quotes on reissue.
- Browser demo pages, demo-key input (no hardcoded admin key in HTML), same-origin and request-size guards, security headers, basic rate limiting, local-only binding default.
- Product-specific audit event buffer, static upload signature verification (Gatherlane; not malware scanning, no private object storage).
- AV adapter fails closed; EVE draft-only tool definitions exist without direct AI SDK calls.
- Tenant-scoped PostgreSQL schema and transaction boundary: RLS, typed records, hashed-token columns, audit and durable outbox definitions. The 001-to-002 migration incompatibility is explicitly bridged.
- Flux Kustomizations for database and dev application that depend on one cluster-owned CNPG operator, avoiding duplicate operator ownership. K3s dev-only nonproduction image and default-deny ingress. `k8s/operators` is a platform bootstrap template only.
- LaTeX/Beamer deck source, no PPTX. No GitHub Actions.

## What was actually tested
- Matching local prototype Node tests **10/10 passed** after domain, HTTP, and transaction safeguards; later UI static-check tests were added to GitHub but have not been run on a clone of this exact commit.
- Matching local static K3s/Flux/CNPG YAML checks: passed (parsed via PyYAML; NOT a cluster run).
- Latest private GitHub files can be inspected via connector, but that is not equivalent to running their full checkout.
- Attempting direct local Chromium navigation timed out; no credible Playwright/browser result exists.

## Hard blockers here
1. **No package network:** npm registry and GitHub CLI network resolution fail; vinext/Vite+ and EVE dependencies cannot be installed or built here. Installed package versions have not been resolved into a lockfile.
2. **No Kubernetes tooling:** neither K3s, kubectl, Helm, Flux, nor a container engine is installed. No CNPG Pod or database instance can be launched here.
3. **No identified AV SDK/issuer/keys:** user selected AV, but no precise usable AV adapter contract has been provided; do not substitute generic authentication or bypass fail-closed behavior.
4. **No production persistence:** the HTTP handlers still use in-memory stores. SQL migrations are unexecuted, RLS unproven, the transaction helper is isolated and DB credentials are absent.
5. **No secure file/delivery infrastructure:** uploads must move from demo base64 to authenticated, encrypted object storage with AV scoping, malware scanning and retention. Email requires real provider credentials, rate limits and deliverability verification.
6. **No funded production deployment:** images, TLS, private registry, backups, migrations and restore/rollback drills have not been configured; no production URLs or real end users.
7. **No verified EVE service contracts:** the intended six underlying services are unspecified, so only draft-only EVE tool shells exist, not a working multi-service agent.
8. **No paid pilot evidence:** market need and willingness to pay are still hypotheses; sandbox subscriptions are not production payments.

## Commands for a genuinely capable Work/Codex cloud environment
```sh
# In the PRIVATE checked-out repo (not in GitHub Actions):
npm test
npm run check:architecture
python3 -m pip install -r requirements-dev.txt
npm run check:k8s
vp install
vp check
NITRO_PRESET=node vp build
cd pitch && xelatex -interaction=nonstopmode -halt-on-error deck.tex
```

Next, provision an **authorized** K3s host with a container runtime and Flux. Bootstrap a *single* CNPG operator owner named `platform-cloudnativepg`; reconcile the two product repositories into separate namespaces, with source credentials encrypted through SOPS/secret manager. Use real private image digests and private ingress. Run fresh-db and upgrade-from-001 migrations against real PostgreSQL, verify RLS across two identities, backup and restore, pod-restart durability, idempotent outbox, concurrency and late-replay behavior.

Do not accept a green manifest parser as K3s validation; do not accept mock AV as authentication; do not call an npm/vinext build verified without running it. Do not remove production refusal until every necessary hard gate passes.

## Cost and topology decision
Co-host the two small SaaS apps in a shared development K3s cluster if resources permit. Install **one** CNPG operator. Namespace the apps and restrict credentials/traffic. Single-node K3s and a 1Gi local-path CNPG Cluster are **development-only** and a single failure domain. Production needs independent backup and restoration, a storage class with tested durability, monitored resource requests, admission controls, TLS and capacity planning. Establish actual provider and hosting quotes before pricing; do not assume a zero-cost Kubernetes stack.

## Evidence and revisions
- This file identifies **unexecuted** checks separately from executed matching-source tests.
- The canonical full handoff is in private [issue #1](https://github.com/imxade/gatherlane/issues/1).
- The shared architecture reference [idea-proposals/ideas/chatbot.md](https://github.com/imxade/idea-proposals/blob/master/ideas/chatbot.md) was consulted read-only; do not modify the public repository.
