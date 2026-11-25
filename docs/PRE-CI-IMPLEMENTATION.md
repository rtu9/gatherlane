# Gatherlane — credential-independent implementation handoff
_Last source review: 22 November 2026. Development branch: `feat/pre-ci-product-completion`._

This guide is the current implementation and validation contract for the private
repository. Historical AV-only/Kubernetes-only architecture notes remain as
background, not the target for the public intake launch. **No CI/production
release acceptance is claimed by this document.**

## Delivered application paths

- Server-rendered static web entry `/` and React workspaces under
  `/workspace` and `/request/{capability}`. Production never accepts the
  demo-only `x-demo-admin-key` as authentication.
- API route `app/api/[...segments]/route.ts` switches to
  `src/production-bootstrap.ts` in production. An unconfigured runtime
  explicitly responds HTTP 503 rather than returning fabricated data.
- Trusted Better Auth `GET /api/auth/get-session` session query, HTTPS-pinned
  to `BETTER_AUTH_SERVER_ORIGIN`. The provider validates the cookie, session
  lifetime and active organization. `auth_organization_map` resolves opaque
  Better Auth org IDs to internal tenant UUIDs. The internal role comes from
  PostgreSQL `tenant_auth_members` under per-request tenant RLS.
- Operator-only `npm run tenant:provision` creates the internal tenant,
  mapping and owner membership after independent Better Auth administrative
  evidence is reviewed; conflicts fail closed and audit rows are written.
  It is **never** a public self-signup endpoint.
- Owner/admin: create, rotate and revoke private request links. Owner,
  admin or reviewer: view submitted text/revisions, review items and download
  attachments only via tenant authorization and SHA-256 verification.
- Public links: a 256-bit bearer token is hashed at rest, checked inside a
  tenant-scoped PostgreSQL transaction, rate limited in SQL across server
  replicas, and never logged by application code. Text/URL/file submissions
  are versioned and auditable.
- Private files: size and signature validation, mandatory ClamAV UNIX socket
  scan, SigV4 S3-compatible encrypted private writes, protected downloads,
  and owner-confirmed two-phase retention purge. A provider failure never
  fabricates a successful deletion.
- Optional client notices: event-only transaction outbox, opt-in recipient
  address in tenant records, explicitly enabled Resend sender, claims
  committed before the external email call, separate acknowledgment, and
  owner/admin inspection/manual provider-receipt reconciliation for ambiguous
  outcomes. No private client capability or attachment is mailed.

## Source-controlled configuration — placeholders, never actual credentials

| Setting | Use | Status without setting |
| --- | --- | --- |
| `DATABASE_URL` | Remote PostgreSQL, unprivileged service role, TLS hostname verification | Production 503 |
| `BETTER_AUTH_SERVER_ORIGIN` | Trusted HTTPS Better Auth host with server-owned session database | Production 503 |
| `PRIVATE_S3_ENDPOINT`, `PRIVATE_S3_REGION`, `PRIVATE_S3_BUCKET`, `PRIVATE_S3_ACCESS_KEY_ID`, `PRIVATE_S3_SECRET_ACCESS_KEY`, `CLAMAV_SOCKET_PATH` | Private encrypted object store and local ClamAV service | Uploads/downloads 503 if not configured; incomplete configuration blocks startup |
| `PRIVATE_S3_SESSION_TOKEN` | Optional temporary S3 credential security token | Optional |
| `NOTIFICATION_DELIVERY_ENABLED=true`, `RESEND_API_KEY`, `NOTIFICATION_FROM` | Explicit operator-approved notifications using a verified sender | Delivery route 503, no mail |
| `PROVISIONING_DATABASE_URL`, `APPROVE_TENANT_BOOTSTRAP=verified-owner-and-organization`, `BETTER_AUTH_ORGANIZATION_ID`, `BETTER_AUTH_OWNER_USER_ID`, `TENANT_DISPLAY_NAME` | Separate, operator-run first owner enrollment | No enrollment; normal server must not use this role |
| `NODE_ENV=production` | Production route and no demo fallback | Never deploy development demo mode |

The identity service must actually support the Better Auth organization plugin,
its backing session storage, revocation/sign-out, approved origin/cookie policy,
and owner verification. This repo's HTTP client does **not** substitute for
deploying and configuring the identity service. A frontend's browser tenant
header must never create a trusted session or membership.

## PostgreSQL and privileges

Apply additive migrations **001 through 009 in ascending order** using a
separate migration role on a fresh or thoroughly backed-up database, never
blindly to live customer data:

```text
001_foundation.sql
002_product_schema.sql
003_better_auth_membership.sql
004_public_rate_limits.sql
005_client_email.sql
006_delivery_manual_receipts.sql
007_better_auth_org_mapping.sql
008_private_retention.sql
009_provider_receipts.sql
```

- Production API role must be non-superuser and lack `BYPASSRLS`; all
  tenant tables have `FORCE ROW LEVEL SECURITY` and use transaction-local
  `app.tenant_id`.
- `auth_organization_map` is an early trusted lookup before tenant context
  exists. The API role gets **SELECT only**; a separately privileged owner
  enrollment role alone may write mappings. It must never be writable by a
  public user or a bearer capability.
- `public_rate_windows` is a pre-proof, hash-keyed limit table and is not
  tenant-RLS based. Give the API role only the narrowly necessary
  `SELECT/INSERT/UPDATE` privileges, enforce the SQL row limits, and perform
  old-window cleanup from an authorized maintenance service.
- Back up, restore to a separate disposable database, and prove tenant
  isolation with the actual unprivileged role before any production release.
  Real PostgreSQL behavior cannot be inferred from mock SQL tests.

## Pre-CI checks (not yet executed for this branch)

Use a private checkout on Node >=24.11 with a working npm registry, Docker,
disposable PostgreSQL and Playwright browser:

```sh
npm ci --ignore-scripts
npm run check:typescript
npm run check:types
npm test
npm run test:coverage
npm run check:manifests
npm run check
npm run build
npm run test:runtime
npm run test:db
npm run test:e2e
```

The disposable PG runner `scripts/check-postgres.ts` now executes migrations
001–009, including additive legacy-data and role tests. Production build
and device acceptance must be tested separately against a deployed,
authenticated candidate; physical UI, actual provider permissions, and
backup/restore sign-off are external gates. Do not trigger GitHub Actions
for this repository (its existing execution instructions prohibit them).

## Release hold

Do not merge to `master`, deploy, send notices, charge payments, purge real
customer files or claim a successful Better Auth session until required
external credentials and actual physical/CI acceptance are available and
explicitly authorized. These operations cannot be certified from source-only
GitHub reads.


## 2026-11-24 — fixed-hourly task, immediate local storage validation

Starting feature SHA: `ead3e5c3e29228473b8a85f20c7a990030075ad5`. The containing commit is the resulting feature revision; tested source blob `37701584f48596868503c0d3a16fdac8ca73e23c`, test blob `a9594638feb4802267735b8e8a30cee00dcf2c02`, unchanged upload validator blob `1196196fd5005f415876ea7b12cb8db25d3e931d`. Profily and Follower Gainer feature baselines remained f99b054c33e2bfdeeacdde93e3c6706e4ef22085 and cafc2a2de36ff5e3bfc3f64342174aaec233623f during initial comparisons. Scope: private S3 response cleanup on non-read success, upstream rejection and oversized advertised content; corrected unref'ed timer test and independent stalled GET stream regression. No real storage operations.

Validation: authenticated Git blob hashes matched the initial local copies. On Node 22.16.0, `node --experimental-strip-types --disable-warning=ExperimentalWarning --test tests/s3-private-storage.test.ts` initially produced 5 passes and 2 cancellations (event loop exited). Corrected the fixture: 8/8 passed. Added response-disposal regressions: 8 passed, 2 failed before production fix; after fix 10/10 passed. Focused `tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types src/s3-private-storage.ts src/private-upload.ts tests/s3-private-storage.test.ts` passed on TypeScript 5.8.3 with available Node types 25.1.0; earlier attempt without typeRoots failed due to missing Node types. Isolated fake-fetch fixtures, not S3/ClamAV acceptance or full-project typecheck.

Blockers: full source and issue review incomplete; GitHub and npm DNS unavailable in local runtime, no Docker/psql, project requires Node >=24.11. CI remains explicitly held; no workflow files in starting feature tree, no feature Actions runs observed before commit. Device/browser, actual Better Auth, real S3, ClamAV, PostgreSQL migrations/RLS and restore, and all production evidence remain unverified. Next: full dependency-backed checks and disposable PG/storage integration when available; continue independent code review. Shared qualifying no-change streak remains 0/4; this is real source/test work, not a qualifying no-change review.

## 2026-11-24 — 21:14 IST, bounded identity and notification responses

Starting feature revisions: Gatherlane 0064714899365448dfe57f326cc5a3b5cbe0c834; Profily f99b054c33e2bfdeeacdde93e3c6706e4ef22085; Follower Gainer cafc2a2de36ff5e3bfc3f64342174aaec233623f. Gatherlane ending revision is the commit containing this entry; other feature branches unchanged by this run. Default SHA observations: Gatherlane 33b449ff93a97ba1db8f87553501b421b8778841 (37 ahead before change), Follower Gainer 689ffec8fcdf9f0ee856f8d8f1946e2522739a04 (40 ahead), Profily e6f8b1e2ebdde691d16652cf8e9a0ae8f7a8b2c7 (13 ahead/6 behind). Complete feature Git trees nontruncated, zero tracked .js/.jsx/.mjs/.cjs in each. Feature Actions branch queries returned zero runs; Gatherlane had no workflow files. No CI or real providers invoked.

Defects: remote Better Auth previously buffered the entire body and measured UTF-16 string length; Resend parsed an unlimited JSON body and accepted invalid timeouts; rejected provider bodies were not disposed. Production changes: src/better-auth-http.ts and src/resend-mail.ts use shared streaming byte limit in src/bounded-response.ts (8192 bytes), cancel rejected or oversized bodies, preserve existing fail-closed errors and ambiguous delivery semantics; Resend validates timeout. New tests/provider-response.test.ts covers chunked multibyte overflow, early cancellation, unauthorized/error responses, declared length, valid split UTF-8 and receipt, invalid timeout. No auth bypass or retry change.

Local isolated Node 22.16.0 command: node --experimental-strip-types --disable-warning=ExperimentalWarning --test tests/provider-response.test.ts. Original adapter blob hashes matched remote d40b5ae44955a2a8b7510f45c1d7e35cf7bbce6f and a0689f4edcb14d92a046bcf730ba936166ea8a96. Before fix 1 pass, 5 fail; after fix 6 pass, 0 fail. Tested changed blobs: auth 1abd30be857337f9337b5e716e3587a9751cd2a1, bounded helper 6b68a4e23ec59baffad29b674a3e1d75c1911544, Resend a07a68d026e2d0365bcf20f3c9ea2fc2392b9859, regression test 8106b38d4cf0a307ef1ede593d202009e47764ae. Focused TS 5.8.3 command tsc --strict --noEmit --target ES2022 --module nodenext --moduleResolution nodenext --allowImportingTsExtensions --typeRoots /opt/nvm/versions/node/v22.16.0/lib/node_modules/ts-node/node_modules/@types src/*.ts tests/provider-response.test.ts passed in isolated subset; transitive better-auth-tenant copy did not match remote blob exactly, so this is not exact-tree typecheck evidence. Other original adapter tests and full project checks not run.

Blockers: code review incomplete across all products; local Node 24, Docker, psql and GitHub/npm DNS unavailable (node -v, tsc -v, command -v docker psql, getent hosts github.com registry.npmjs.org). No full dependency install, build, lint, migration or physical device checks. CI/deployment explicitly held. Credentials/infrastructure: actual Better Auth organization session and role revocation, tenant RLS/restore, S3/ClamAV and opt-in Resend receipts unverified. Next: execute full Node24 suite and disposable PostgreSQL migration/RLS/storage integration, reconcile Profily default divergence without overwriting newer feature work, investigate Follower Gainer paused tenant due-hint/recovery and account quota boundaries. Shared consecutive comprehensive no-change count: 0/4. This is substantive implementation/test work; no counter increment.


## 2026-11-25 — per-delivery authorization and opt-in admission

Starting Gatherlane feature SHA: e0b871ce0d08864e75fbbe755d8b49a5002cfda7. The containing commit is the resulting revision. A batch previously leased and copied all recipient addresses before the first provider request; membership loss or changed opt-in during one send did not prevent later sends. Admission now leases one delivery in a fresh tenant transaction, rechecks membership and current recipient, commits before provider I/O, and acknowledges separately. A crash strands at most one new lease per dispatcher; uncertain delivery is never replayed. Already admitted/in-flight provider requests cannot be retroactively revoked. This change does not make a database membership lookup a replacement for verified Better Auth session authentication.

Local Node 22.16.0 isolated test execution: `node --experimental-strip-types --disable-warning=ExperimentalWarning --test tests/*.test.ts` in /tmp/gatherlane-notices; baseline 5 passed / 3 failed, fixed 8/8 passed. Focused TypeScript 5.8.3 strict check passed with local Node types and a declaration-only copy of TransactionalEmail; not full-project typecheck. Original runtime blob hashes matched GitHub (notification-dispatch, better-auth-tenant, delivery-outbox and tenant-transaction); original notification test hash also matched. Fixed hashes 9c8335cf1d08a4c5291d92dbb8fbc20437ce559a, 6d3c368eb4f8fb51692997b1d7a36b771c94877e, d28e600b98a280750f29910e6d017982cbe66b52. These are isolated test-port regressions, not actual SQL or provider acceptance. Docker, PostgreSQL, Node24, Floci and registry DNS unavailable; full build, DB, genuine Better Auth, S3/ClamAV and provider gates remain. No CI, production, external provider or default branch operations. User disabled ChatGPT automation; none recreated.
