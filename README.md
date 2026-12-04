> **Pre-CI implementation rebaseline (22 November 2026, `feat/pre-ci-product-completion`):** the active production candidate uses **Better Auth server-verified sessions**, a separate mapping from opaque Better Auth organization IDs to internal PostgreSQL tenant UUIDs, and managed PostgreSQL with forced tenant RLS. A real PostgreSQL pool, public capability API, owner/reviewer workspace, encrypted private S3 adapter with ClamAV scanning, opt-in Resend outbox, explicit manual delivery reconciliation, and owner-confirmed file retention are implemented on this development branch. Fresh migrations are **001–009**. This implementation has not been run against real services or the full Node 24 build; it is **not production certified**. Never enable the demo admin key in production. The earlier AV-only/K3s-only guidance below is historical and superseded by [the current pre-CI operating guide](docs/PRE-CI-IMPLEMENTATION.md). K3s/Flux/CNPG and EVE are optional future capabilities, not launch prerequisites. Do not run GitHub Actions.

> **Latest local validation (16 November 2026):** see [docs/TESTING.md](docs/TESTING.md) for checks on the exact private checkout, fixes and remaining blockers. The earlier handoff evidence below is historical; production remains blocked.

# Gatherlane — client information collection

The secure intake candidate uses production Better Auth, PostgreSQL, private storage and scanning. The [dated engineering handoff](docs/HANDOFF-2026-11-17-BETTER-AUTH-POSTGRES.md) records the candidate configuration, validation and open release gates.

**Source implemented in TypeScript/React. Production release is gated.**

This is a customer-facing SaaS prototype. There is **no handwritten HTML, JavaScript, or Python application code**; React/TSX and TypeScript sources compile into runtime JavaScript as required by the web platform. YAML, SQL migrations, Dockerfiles, JSON configuration, and XeLaTeX pitches are intentionally retained. **No PPTX. No GitHub Actions. No public repository edits.**

## 1. Exact operating architecture

- **Frontend/API:** React App Router under `app/`, TypeScript route handlers under `app/api/`, `vinext 1.4.5` on Vite 8 with **Vite+ 1.6.0** and Nitro 3 Node target. Source code lives in `app/`, `components/`, `src/`, `identity/` and `tests/`. **Cloudflare is not the application host**; it can supply optional DNS, WAF or authenticated Tunnel.
- **Deployment:** **Kubernetes** for production, **K3s** for local development and VPS validation. Two small SaaS apps may share one cluster, isolated by namespaces and credentials. Run each app as its own Deployment/ClusterIP Service; a production Ingress and TLS must be added only after AV sessions and storage are ready.
- **GitOps:** **Flux CD** Source Controller + Kustomize Controller + Helm Controller. One `GitRepository` per PRIVATE application repo (branch `master`) with a per-repo readonly SSH deploy key. One **cluster-owned** Flux Kustomization named `platform-cloudnativepg` reconciles the CNPG operator HelmRelease, then the application-specific Flux Kustomizations reconcile DB and app in that order. **Never install duplicate operators into the same cluster.**
- **Database:** Kubernetes-native PostgreSQL managed by **CloudNativePG**, one `Cluster` per app namespace. Both source migrations must run in order, `001_foundation.sql` and `002_product_schema.sql`, with a dedicated migration role. PostgreSQL RLS and tenant-scoped `SET LOCAL` transactions are mandatory; do not use the demo in-memory store in production.
- **Identity:** strictly **AV**. The adapter in `identity/av-contract.ts` deliberately fails closed: exact AV SDK, issuer, JWKS and claims mapping have not been specified. Validate subject, signed token/claim source, tenant membership, role, expiry, audience and revocation at every protected request. Never accept tenant identity from browser JSON.
- **Agents:** when needed use **Vercel EVE ONLY** as the orchestration/provider/tool boundary. `agent/agent.ts` disables default agent tools and demands `EVE_MODEL_ID`; draft-only tools are under `agent/tools/`. Keep EVE off until the intended six underlying services are identified, AV routes authenticated, and workflow world/sandboxes secured. EVE self-hosting requires both `/eve/` and `/.well-known/workflow/` callback routing, durable state and explicit provider credentials. Do **not** call those services directly outside EVE.
- **Storage/secrets:** CloudNativePG is for relational data; use a private encrypted object store with content sniffing, antivirus and retention for user uploads if applicable. Encrypt GitOps secrets via SOPS or an approved secret manager. Do not commit plaintext credentials, SSH private keys or bearer links.
- **Cost:** local development can begin with one K3s node and a single-instance CNPG database. This is not HA and has no disaster recovery. Production requires tested backups/restore, storage reliability, monitoring, encryption, resource limits and a cost quotation before launch.

## 2. What works and what does not

**Implemented:** TypeScript domain rules, request/approval state transitions, versioned/revocable/expiring bearer links, React client/admin pages, request/response route handlers, CSV export or asset review, guardrails on content type and admin access, prototype tests, parameterized PostgreSQL tenant-transaction helper, CNPG schema/RLS migration drafts, Flux Kustomization/HelmRelease manifests, Dockerfiles and LaTeX deck.

**Not integrated:** actual AV sessions, production PostgreSQL repositories, file object store/virus scan, durable outbox and mail delivery, real EVE service integrations, secure ingress, paid subscriptions, real user data or live cluster release. The API deliberately returns HTTP **503 in NODE_ENV=production**. This must remain until the missing controls are implemented.

**Execution evidence (2026-11-16):** A locally reconstructed copy of the TypeScript domain/API source passed **11/11 tests** in this ChatGPT container, including tenant transactions; TypeScript source checked without external modules using minimal ambient Node stubs. The exact new vinext build, React compile, GitHub checkout, Playwright browser journey, PostgreSQL migrations and K3s deployment are **NOT verified** because npm DNS/network, container engine, kubectl, K3s and Flux tools are absent. These must be executed by Work/Codex. Do not infer release-readiness from local mocks.

## 3. Reproducible development commands — no CI

Use a private authenticated checkout on a machine with Internet access, Node 24+, Docker/containerd, and optionally K3s. **Do not use GitHub Actions.**

```sh
git clone git@github.com:imxade/gatherlane.git
cd gatherlane
node --version
npm install
# After dependency resolution, generate + commit a lockfile to this PRIVATE repo:
npm test
npm run test:coverage
npm run check:types
npm run check:manifests
npm run check
NITRO_PRESET=node npm run build
# Dev-only run; never expose this key/session publicly:
export DEMO_ADMIN_KEY="$(openssl rand -hex 32)"
NODE_ENV=development GATHERLANE_TEST_MODE=true npm run dev
# In a second terminal: test private localhost UI and every API path
npx playwright install chromium
npm run test:e2e  # TypeScript Playwright suite; currently unexecuted here
```

The `package-lock.json` is not present yet because npm registry DNS was unavailable here; creating it is a **required** first step in the connected development environment. The Dockerfile currently installs dependencies without a frozen lock and is **prototype-only**; switch to `npm ci --ignore-scripts` (or appropriate verified lifecycle), pin an image digest and scan the image before production.

## 4. K3s + Flux CD + CloudNativePG bootstrap, locally or on VPS

**Perform on an authorized Linux host, not in GitHub Actions.** A single local node is for testing only. Protect the node with SSH, firewalls, limited RBAC and encrypted credentials.

```sh
# Install K3s and obtain a local kubeconfig (review installer/security settings):
curl -sfL https://get.k3s.io | sh -
sudo k3s kubectl get nodes
# Install Flux controllers in the cluster from a trusted compatible CLI:
flux install
kubectl -n flux-system get pods

# Generate a new read-only repository-specific deploy key offline.
ssh-keygen -t ed25519 -f ./flux-repo-key -N ''
ssh-keyscan github.com > ./github_known_hosts
# Add flux-repo-key.pub as a READ-ONLY deploy key to PRIVATE imxade/gatherlane.
kubectl -n flux-system create secret generic gatherlane-flux-readonly-key \
  --from-file=identity=./flux-repo-key \
  --from-file=known_hosts=./github_known_hosts
rm -f ./flux-repo-key ./github_known_hosts
# Keep secrets out of logs; follow an auditable key-rotation process.

kubectl apply -f k8s/flux/source.yaml
flux get sources git
# If this is a dedicated cluster: register ONE shared operator owner.
# If BOTH products share the cluster, apply this step from only ONE repository.
kubectl apply -f k8s/bootstrap/platform-cloudnativepg.yaml
flux get kustomizations
kubectl -n cnpg-system get helmrelease
kubectl -n cnpg-system get deployments
kubectl apply -k k8s/flux
flux get kustomizations
kubectl -n gatherlane-dev get clusters.postgresql.cnpg.io
kubectl -n gatherlane-dev get pods
```

**Images, secret and private demo access:** Build a local image on the K3s host or transfer it securely to the private registry. For the local-node-only `imagePullPolicy: Never` manifest:

```sh
docker build -t gatherlane:local .
docker save gatherlane:local | sudo k3s ctr images import -
# After Flux has created the namespace and before starting the demo workload:
kubectl -n gatherlane-dev create secret generic local-demo-auth \
  --from-literal=demo-key="$(openssl rand -hex 32)"
# The Flux application Kustomization is intentionally suspended initially.
flux resume kustomization gatherlane-application
kubectl -n gatherlane-dev rollout status deployment/gatherlane
kubectl -n gatherlane-dev get deployments
kubectl -n gatherlane-dev port-forward service/gatherlane 3000:80
# Open http://127.0.0.1:3000 from the same trusted machine.
```

**Important:** The demo application Kustomization starts suspended and must be resumed only after the image and private demo secret exist. Keep it suspended for production until AV, PostgreSQL and secure ingress are wired. The default-deny ingress policy intentionally blocks network access except explicitly authorized test paths. Keep all application routes private until AV and persistence are implemented. Do not put dev keys in the browser source.

**Database migration + release tests (must run on an actual CNPG cluster):**

1. Wait for CNPG `Cluster` Ready and PostgreSQL writable endpoint; obtain a migration-role credential from a secret manager.
2. Connect with `psql` over a trusted port-forward/TLS path. Apply `db/migrations/001_foundation.sql` then `002_product_schema.sql` in order inside a controlled migration process; inspect statements before use and make a backup first.
3. Prove RLS denies queries with missing `app.tenant_id`; prove tenant A cannot read/write tenant B; verify that `withTenantTransaction` rolls back and releases connections.
4. Verify quote/request approval concurrency and idempotent outbox retries using **real SQL**. Restart pods and database, then restore a fresh copy from encrypted backup and verify data integrity.
5. With application secrets and AV set, test the private Ingress/TLS, client/tenant approval journeys, rate limits and failure behavior. Only then consider removing the production 503 guard.

## 5. Enable EVE agents only after external dependencies are defined

```sh
cd agent
npm install
# Choose a trusted model through EVE, not a direct provider SDK:
export EVE_MODEL_ID='owner-approved/model-id'
# Set AI_GATEWAY_API_KEY only through a secret manager and use a provider policy.
npm run build
npm run start
```

Never deploy this optional agent service into Kubernetes without authentication. A self-hosted EVE service needs protected routes **both** `/eve/` and `/.well-known/workflow/`, a durable compatible Workflow World (the default local world is not production durability), sandbox isolation, AV-authenticated principals, network policy, cost caps, secrets and explicit human approval. Integrate the owner's six services through EVE connections/tools only after their contracts are supplied. Do not run agent-initiated client communications or legally binding quotations automatically.

## 6. Production acceptance gate (mandatory)

- [ ] Real `npm install` + frozen lockfile, TypeScript typecheck, Vite+ and vinext/Nitro build pass on the exact private checkout.
- [ ] Real Playwright desktop/mobile E2E and accessibility/security tests, including unauthorized, expired/revoked, replay, invalid file/price, concurrent requests and error paths.
- [ ] Verified AV identity/tenant membership; audit trails, session revoke, logout, re-auth and two-tenant isolation.
- [ ] App uses CNPG-backed transactions, not in-memory arrays; RLS tested; migrations upgrade old schema with real Postgres.
- [ ] Secure object/delivery infrastructure, encrypted backups, restore and retention policies, event/outbox retries.
- [ ] Real K3s Flux operator→database→workload reconciliation and private image deployment; pod restart, failover/rollback checks and no unintended public Ingress.
- [ ] Optional EVE: auth, world/sandbox, callback routes, six service contracts and cost caps tested, or explicitly disabled.
- [ ] Only ordinary SaaS payment intake via provider sandbox; **never marketplace splits or escrow**.
- [ ] Real customer interviews, paid pilots and operational cost measurement before declaring business validation.

**Current decision: NOT PRODUCTION READY.** The code and configurations are an implementation starting point, not verified live infrastructure. All tasks above remain open as applicable. Pitch is source-only at `pitch/deck.tex` (XeLaTeX Beamer). No PowerPoint artifacts or GitHub Actions workflows.
