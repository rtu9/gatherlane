# PostgreSQL persistence gate

**NOT integrated or migrated.** This is a production-oriented schema and transactional boundary to be used after the verified AV identity provider is configured. Prototype state remains in memory; production startup is blocked.

Use the CloudNativePG cluster's in-cluster rw Service. Use separate non-superuser roles for schema migrations and application traffic. Enforce `FORCE ROW LEVEL SECURITY`; do not let the app disable its policies. For each verified AV principal, begin a transaction, run `set_config('app.tenant_id', $1, true)`, then all tenant-scoped SQL on that same client. Never use a tenantId from the request JSON. Never bypass with unrestricted privileged queries.

Use SHA-256 digests of random link tokens in durable columns; show bearer links only once to an authorized owner. Requoting must atomically revoke previous tokens. Persist money in integer minor currency units, not floating point. An outbox handles reminders/notifications with unique idempotency keys and lease/retry safeguards; ordinary subscriptions never require marketplace payouts.

Upload bytes are not to be persisted in JSONB; store validated metadata and encrypted object references. Add MIME sniffing, malware scanning, signed read authorization and retention. The current in-memory demonstration of base64 file submission is not an acceptable production implementation.

## Remaining production verification

1. Provision private K3s; install Flux and one CNPG operator per cluster.
2. Apply migrations in a disposable PostgreSQL database through the migration role.
3. Exercise two tenant scopes, RLS, concurrent approval/review transitions and constraint races.
4. Test backup + full restoration and pod restart; test failed outbox jobs and replay.
5. Wire verified AV sessions, production API repositories and endpoint authorizations.
6. Only then remove the production startup refusal.

Local PostgreSQL 17 migration, legacy-data upgrade, RLS and recovery checks now pass. Run `npm run test:db` for an isolated Docker regression check. These results do not establish CloudNativePG reconciliation, production repositories, concurrent SQL product transitions or production disaster recovery. See [the current validation ledger](../docs/TESTING.md).
