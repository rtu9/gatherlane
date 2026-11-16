# Verification ledger — 16 November 2026

Production remains blocked. These results use the exact private repository, starting at `97daacfc904107744096e7d26d8024d33e14fa32`, plus the changes in this branch. No GitHub Actions, public hosting, external application credentials, or customer data were used.

## Executed locally in Codex Cloud

| Check                              | Evidence                                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node / npm                         | Node 24.22.1, npm 11.9.0; registry and private checkout available                                                                                |
| Frozen dependencies                | npm install and npm ci --ignore-scripts; application and optional EVE lockfiles committed                                                        |
| Domain/API tests                   | 11/11; line coverage 92.36% (does not measure browser or infrastructure coverage)                                                                |
| Application types and Vite+ checks | Full React/TypeScript check; formatting and lint                                                                                                 |
| Browser                            | 8/8 Playwright checks, desktop Chromium and emulated Pixel 7; real UI workflow and HTTP negative paths                                           |
| Built Nitro Node server            | Production health/admin/mutations return 503; private development mode returns expected 200/401/403/400 statuses                                 |
| PostgreSQL 17.12                   | 001 then 002, seeded legacy data, non-superuser migration owner, forced RLS, two-tenant read/write denial, rollback, defaults, outbox uniqueness |
| Local recovery                     | pg_dump, AES-256-CBC/PBKDF2 encrypted scratch backup, restore to fresh database, data/RLS assertions, PostgreSQL container restart               |
| Manifests                          | Static source and YAML assertions, including readiness and Service target ports; no live cluster claim                                           |
| Dependency audit                   | Application npm audit: zero known vulnerabilities after fflate 0.7.5 override                                                                    |
| Optional EVE                       | Separate package typecheck; eve pinned to 1.0.0. Build deliberately refuses missing EVE_MODEL_ID; no model/provider invocation                   |
| Pitch                              | XeLaTeX source compiled to 10 pages with a local Lato font; generated binaries remain outside git                                                |

Browser checks cover authorization, origin rejection, malformed inputs, replay/concurrent requests and product-specific invalid file or price handling. Expiry is exercised by domain tests. Label/landmark and viewport checks are basic accessibility smoke tests, not a complete accessibility audit. Local PostgreSQL recovery does not establish CNPG recovery or production backup safety.

## Container validation

Both application Docker builds completed with the pinned Node digest and frozen lockfiles. This environment intercepts registry TLS, so validation used a temporary Dockerfile that mounts the session CA as a BuildKit secret and sets NODE_EXTRA_CA_CERTS only for npm installation; TLS verification stayed enabled and the CA was not copied into the image.

Each image was run privately with no network, no host ports, a read-only filesystem, dropped capabilities and no-new-privileges. The process ran as UID 1000; production health returned 503, and the explicit development container returned 200 for health, 401 for unauthenticated admin access and 200 with its local test key.

The first multi-layer build exhausted the 7.9 GB workspace under Docker VFS. Combining install/build/cleanup in one layer and removing task-generated caches allowed sequential builds. Images were never published. OS image CVE scanning remains unverified; Docker Scout is unavailable here.

## Repairs

- Use the Vite+ 1.6.0 Vite alias with an npm override, and load vinext's public Next-compatible types. Keep the optional EVE package's typecheck separate.
- Disable Nitro's FastResponse optimization: with the pinned stack, vinext response cloning otherwise turns error statuses into HTTP 200. Regression tests exercise the built HTTP server.
- Read NODE_ENV through node:process at runtime. Bundling process.env.NODE_ENV previously froze the guard to production and prevented the intentionally private development workload from operating. Production still fails closed.
- Wait for hydration before enabling demo login; scope browser fixtures to their own records and use separate local ports.
- Move the audit index after the legacy-column upgrade; restore missing actor_av_subject and generated tenant/audit defaults. Preserve legacy records.
- Freeze Docker installation, pin the Node image digest, exclude local secrets/artifacts from the build context, and remove build dependencies in the same layer to limit disk use.

## Reproduce without application credentials

```sh
npm ci --ignore-scripts
npm test
npm run test:coverage
npm run check:types
npm run check:manifests
npm run check
NITRO_PRESET=node npm run build
npm run test:runtime
npx playwright install chromium
npm run test:e2e
npm run test:db
(cd agent && npm ci --ignore-scripts && npm run check:types)
(cd pitch && xelatex -interaction=nonstopmode -halt-on-error deck.tex)
```

npm run test:db requires Docker and creates/removes its own pinned PostgreSQL container and volume with no network or host port. It applies migrations as a non-superuser owner and switches to an unprivileged application role for isolation assertions. Never point this fixture at a live database. tests/db/restored.sql verifies the recovery fixture after a separate dump/restore.

## Still blocked

- K3s inside this managed rootless Docker runtime fails before startup: /sys/fs/cgroup/init: Permission denied. Flux reconciliation, the shared CNPG operator, CNPG migrations/restore, private port-forward E2E, image scan and cluster failure/rollback remain unverified.
- AV issuer, SDK, JWKS, audience, claims mapping, membership and revocation contracts are unspecified. Production identity and database repositories remain unwired.
- Private object storage, malware scanning, durable delivery/outbox workers, secure ingress/TLS, retention, operational monitoring and payments require implementation and approved service configuration.
- EVE remains disabled pending an approved model, six service contracts, AV authentication, durable Workflow World, sandbox/callback policies and cost limits.
- Customer interviews, paid pilots and measured operating costs remain unperformed.

Keep the production 503 guard, private network policy, suspended application Flux stage and shared operator ownership. Keep issue #1 open.
