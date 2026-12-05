# Gatherlane engineering continuation — 2026-11-17

**Status: source-only partial implementation; PUBLIC PRODUCTION STILL 503; keep issue #1 open.** This note is append-only history and supersedes the **AV-only** identity and **Kubernetes-only deployment** instructions in older README/architecture/handoff documents. Historical AV contracts, the existing proof-of-concept and prior Codex test receipts are preserved, not evidence that the current code passes new tests.

## Latest explicit owner direction

- Use **Better Auth** and a validated server-side session identity (not AV, a browser-supplied tenant/role, or a demo admin header) for production administration. Google OAuth only where the product actually requires it. The Better Auth session schema, SDK adapter, organization enrollment, role revocation and persistence still need implementation and official integration tests.
- Prefer **Neon PostgreSQL** or Azure PostgreSQL if Neon cannot be used. The existing CloudNativePG/K3s/Flux/operator manifests are a **future durable-workload option**, not required for a static/serverless intake product. For present Azure deployment, author/review Terraform instead of treating Kubernetes YAML as a deployed release; never destroy or overwrite an existing production database.
- Vite+/vinext are already declared in the current prototype; no Cloudflare vinext migration, cloud hosting, browser acceptance or real Nitro deployment is implied. Keep Vercel Eve disabled until session identity, provider/model, durable world, sandbox/tool permissions and costs are verified.
- No marketplace, splits, escrow or payouts. Any future approved payment is ordinary intake and requires separate sandbox and live-approval gates.

## Source commits made 2026-11-17 on master

- `f2e60aa`: additive `003_better_auth_membership.sql`: tenant+auth-user membership and audit actor while preserving all old AV-era rows and tables, with FORCE RLS. Does not install Better Auth's own session/account schema.
- `c79000d`: separate server-side Better Auth principal/membership checked **inside a tenant-local SQL transaction**; DB membership, not any user-provided role, authorizes operations; rollback and connection release on failure. **Shape checking by itself is not session verification**; only the future official Better Auth session middleware may call this route.
- `27e1ea9`, `4869590`: tenant-bound SQL create/review/revoke operations, conditional review transition, audit rows, 256-bit capability token returned once, only its hash persisted. Token encodes a tenant UUID as an untrusted RLS routing hint, not an identity grant.
- `85e456d`: anonymous intake capability exchange proves the full SHA-256 hash under FORCE RLS, checks expiry/revocation, then exposes only allowed request information; transactional, versioned text/URL submissions and audit. File-type submissions **fail closed** until private object storage and scanning exist. No generalized SQL execution or cross-tenant lookup is exposed.
- `20b8544`, `85defc3`: isolated fake-SQL tests covering transaction membership, denial/rollback, token validation, expiry, revocation, CAS reviews, submissions and file refusal; tests are authored **but not executed** in the current environment.
- `ef73ca4`, `e9fcf2a`, `9517e31`: update disposable PostgreSQL migration runner, two-tenant isolation fixture and restore assertions for migration 003. They require execution on a real disposable PostgreSQL before any deployment.

Existing `src/api.ts` and demo routes remain intentionally separate and use in-memory state. **No new PostgreSQL route is registered in production.** `onlyDemo()` continues to return HTTP 503 in production; never remove this guard until Better Auth server integration, tenant transaction wiring, storage, CSRF/rate-limit policies and browser acceptance have passed.

## Mandatory coding work before lifting the guard

1. In a private checkout with Node 24+, run `npm ci --ignore-scripts`, `npm test`, `npm run test:coverage`, `npm run check:types`, `npm run check`, `npm run check:manifests`, `NITRO_PRESET=node npm run build`, `npm run test:runtime`, `npm run test:e2e`, `npm run test:db`. Fix anything introduced by migration 003/new repository modules. These checks passed previously on an older SHA, **not after today's commits**. No local checkout, npm registry, Docker, PostgreSQL or browser with the private repo was available in this session, so there is no fresh pass receipt.
2. Implement **official Better Auth** on the server with organization/tenant membership provisioning, session revoke/logout, stable auth user linkage, CSRF/Origin, same-site cookies and protected admin APIs. Run two-tenant and role tests, ensuring external input cannot construct a trusted tenant scope. Wire admin CRUD through `withBetterAuthTenantTransaction` and `src/intake-postgres.ts` with an unprivileged DB role, migrations, configuration and audit.
3. Wire public token endpoints through `withPublicIntakeTransaction` with strict request-body/file limits, per-token/address throttling, lifecycle/CSRF protections appropriate for capability links, meaningful status mapping (invalid/revoked/expired/concurrent), and **no token logging**. Test link issuance/renewal, multiple submissions, revocation racing reads, client intake on mobile, and simultaneous approvals against a real PostgreSQL transaction.
4. Add private encrypted object storage with MIME sniffing and malware scanning, short-lived read grants, retention/deletion/audit, object metadata in SQL. Never persist base64 blobs in production JSON or allow direct unsafe public downloads. Add transactional message outbox and approved email delivery with idempotent retries, reconciliation and opt-in.
5. Validate migration 001→002→003 on fresh and legacy seeded real PostgreSQL, test FORCE RLS with an unprivileged role (including new membership), and verify backup/restore and transaction connection hygiene. Write Terraform for Azure static/serverless service plus Neon/Azure PostgreSQL only after requirements and actual infrastructure/state are understood. Review plan before apply.
6. Produce trusted browser/e2e, accessibility, adversarial tenant isolation, replay, CSRF, SSRF, object-store, retention and real external provider acceptance evidence. Do not deploy or remove the production 503 guard simply because health or mock tests succeed.

## Operational and security boundaries

- No credentials, session cookies, reusable client capability links or customer files in repository, issues or logs.
- PostgreSQL queries rely on forced RLS and **unprivileged app role**, not a superuser/BYPASSRLS credential. Tenant UUID in the link is only a database index hint; the full random secret and its hash are the required proof. Do not extend the anonymous callback beyond allowlisted scoped operations.
- The demo still has in-memory, synthetic reminders and base64 file storage: it is test-only. No real outgoing communication, production identity, durable file delivery, background worker or payment success is claimed.
- External approvals/configuration remain blockers, but independent coding, isolation tests, Terraform planning and security work should continue. Keep all external acceptance issues open until proven. Continue by reading `AGENTS.md`, current README, issue #1, `docs/TESTING.md`, and this handoff first; inspect remote commits before pushing, append dated results, no force push or GitHub Actions.

## 2026-12-04 continuation

At `33b449ff93a97ba1db8f87553501b421b8778841`, the repository is public under `rtu9/gatherlane`, with `master` as default. Earlier private-repository and AV-only statements above are historical; no visibility change was made in this pass. On Node 24.22.3, `npm ci --ignore-scripts`, `npm run check:local` (36 tests), `npm run build`, `npm run test:runtime`, and `npm run test:e2e` (8 desktop/mobile cases) passed. Browser tests used the local isolated demo path, not production identity or storage. The production guard was retained. Nitro reported unresolved optional trace entries and unclassified routes; inspect these before a production deployment.

Continue with official Better Auth session and membership integration, durable PostgreSQL-backed routes, secure storage/scanning, outbox/delivery, retention, and reviewed Azure Terraform. Exercise actual application DB roles, failure paths and restore, then validate the configured production-shaped path using isolated services. This pass did not establish those integrations, live provider acceptance, or deployment readiness. Keep Eve disabled. See issue #1; preserve its history and do not close it on the basis of these checks.

### 2026-12-04 secure-intake integration candidate

The candidate incorporates the existing production integration at `82ce36e` and current `master`. The default branch still serves the guarded prototype. This candidate wires the Better Auth session API, organization mapping, PostgreSQL tenant and rate-limit transactions, protected intake and review, ClamAV, private S3, optional Resend delivery and retention reconciliation. Startup now rejects a PostgreSQL role with superuser or RLS-bypass authority and verifies that RLS applies to the tenant data tables. The production 503 remains when required settings or the database role check fail.

Node 24 local checks passed 122 tests, the vinext/Nitro build and its HTTP smoke passed, and Chromium passed eight isolated demo cases after clearing the stale lock from the prior local invocation. The disposable SQL suite passed migrations 001–009, legacy upgrade, application-role isolation, superuser rejection, concurrent intake and token rotation on PostgreSQL 16 Alpine. This workspace could not unpack the pinned PostgreSQL 17 image, so the run substituted the locally available pinned PostgreSQL 16 image for that invocation only.

Continue with a configured production-path browser test using isolated Better Auth, scanner, object storage and delivery services, followed by reviewed Azure Terraform and the managed PostgreSQL recovery drill. Optional Eve remains out of the deployed path.

### 2026-12-04 configured route and Azure candidate

The disposable PostgreSQL suite now exercises the configured production router with the supported adapters and isolated identity, object storage, ClamAV socket and delivery fixtures. It checks organization membership, cross-tenant download denial, rejection before storage when scanning fails, integrity checks on downloads, file review and durable provider receipts with no replay. That path exposed an old outbox record that blocked every later delivery. Dispatch now selects only supported intake events with valid entity IDs, preserving other rows for inspection. Production bootstrap requires an HTTPS identity origin.

The Terraform candidate under `infra/azure` uses an existing Azure Container Apps environment, private registry and managed identity. Its HTTP workload scales to zero. Configure the database and provider credentials through Key Vault references. The optional ClamAV sidecar must expose the configured Unix socket in the shared directory with access for the application's non-root user. Terraform blocks external ingress unless identity, PostgreSQL, storage and a scanner are configured. Keep the runtime 503 guard and leave Eve disabled.

Provider-backed Terraform validation and the mocked private scale-to-zero and denied public ingress plans passed. The configured router fixture passed on disposable PostgreSQL 16; the original PostgreSQL 17 image remains the default test target. Live acceptance still requires a reviewed plan against the intended Azure state, a trusted identity service and TLS ingress, approved registry/images, private object and malware scanning services, verified delivery sender, and a real PostgreSQL restore rehearsal. No Azure resources were provisioned.

### 2026-12-04 local database recovery

The disposable PostgreSQL 16 suite now dumps and restores its database into a second database. The restored application role retains RLS and can read its own review revision and confirmed delivery receipts. The test also verifies that the role cannot see another tenant's intake rows. The managed database's encrypted backup, restore time and staging recovery drill remain unverified.

### 2026-12-04 web and agent compatibility

The existing vinext 1.4.5 App Router and Nitro Node build passed, including the built HTTP guard checks. Retain the existing Vite+ toolchain. The standalone Eve project is structurally separate from the intake app. Its model and draft tools do not supply an authenticated tenant session, a durable Workflow World or production policy enforcement. Keep it excluded from hosting until identity, tool permissions, provider/model, durable execution and operational limits have been validated together.

The production dependency audit found one Terser advisory. Updating the locked transitive package cleared the audit. The 122 local checks, vinext/Nitro build and built production/development HTTP checks passed with the patched lockfile.

### 2026-12-04 workspace sign-in and required file services

Set `BETTER_AUTH_SIGN_IN_PATH` to the same-origin sign-in page routed by the identity ingress. That page must return the authorized user to `/workspace` and issue the Better Auth session cookie for the public application origin. `BETTER_AUTH_SERVER_ORIGIN` remains the trusted HTTPS origin for server-side session verification. A missing or unsafe sign-in path cannot redirect, and the Azure public-ingress precondition requires a configured path. The production application returns 503 when private S3 or ClamAV configuration is missing even if identity and database settings are present.

All 123 checks passed, including the missing-storage regression. The production build and built runtime guards passed, and desktop/mobile Chromium followed the built redirect to an isolated identity ingress fixture. Terraform validated and all three mocked plans passed. Run the full authenticated browser intake and review journey against the configured staging identity, private storage, scanner and delivery services, and confirm the exact role and recovery procedure before opening ingress. Eve remains disabled.

### 2026-12-04 PostgreSQL connection policy

The runtime accepts a credentialed remote PostgreSQL URL and enforces verified TLS using the Node trust store. Connection URL query parameters cannot replace the validated host, login or session policy. Supply the connection through Key Vault and validate the exact managed application role and TLS connection before staging acceptance.

All 124 local checks and the built runtime guards passed. The disposable PostgreSQL 16 run passed legacy upgrade, two-tenant RLS, configured intake and provider boundaries, and backup/restore with durable receipts and revisions. It used temporary database storage in this workspace and the test's pinned PostgreSQL 17 image remains the default on regular runners.

### 2026-12-05 configured intake browser journey

The built Nitro pages exercised an isolated Better Auth ingress and the production intake router through a loopback test bridge. A desktop administrator signed in, created a private link and reviewed a file. A separate mobile client followed the link, received a malware rejection and submitted a clean replacement. The administrator downloaded the integrity-checked file, approved the submission and dispatched two isolated notices. A second tenant could not see the request. The disposable PostgreSQL restore preserved all four delivery receipts from the API and browser cases, submission revisions and application-role RLS.

To repeat, build the app and start its production output on a loopback port with `BETTER_AUTH_SIGN_IN_PATH=/identity/sign-in`. In a separate shell set `GATHERLANE_BROWSER_BUILD_ORIGIN` to that loopback HTTP origin and run `npm run test:db`. The test bridge uses the existing isolated identity, private storage, ClamAV socket and mail fixtures. The built app's separate 503 guard remains in force while those services are unconfigured. Staging still requires the deployed bootstrap, managed PostgreSQL role and restore, approved HTTPS identity, real private storage/scanning, verified delivery sender and a reviewed Azure plan. Eve remains disabled.

### 2026-12-05 credential-free journey retest

The configured intake API and built Chromium journey passed again on disposable PostgreSQL. The isolated identity, storage, ClamAV and delivery fixtures exercised desktop administration, mobile client intake, rejected and clean uploads, approval, private download and tenant isolation. Concurrent submission and capability rotation passed. Use the staged production bootstrap and authorized services to complete live acceptance.
