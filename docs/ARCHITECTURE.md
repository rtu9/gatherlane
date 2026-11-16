# Architecture adopted selectively from the public Ideas Proposal reference

**Read-only source:** https://github.com/imxade/idea-proposals/blob/master/ideas/chatbot.md

## Adopted

- **Kubernetes only** for the full deployed application, including web, API, workers, EVE runtime and PostgreSQL. **K3s** locally.
- **Flux CD** staged reconciliation of operators, custom resources and workloads via Kustomize/HelmRelease. Bootstrap Flux after cluster provisioning.
- **CloudNativePG** operator managing in-cluster PostgreSQL, no SQLite production substitution. Drizzle is the migration target; app currently uses an in-memory prototype.
- **AV identity boundary** for verified tenant principal, owner/staff roles and session revocation. The exact AV SDK or issuer was not provided; the adapter is intentionally fail-closed. Demo keys are local-only.
- **EVE** is the only agent tool/runtime layer. No direct AI-provider calls; keep domain transactions independent of the model. Current tools are draft-only.
- **Flux CD + SOPS** secrets; never commit unencrypted credentials or private deploy keys.
- Tenant-scoped records, durable outbox, idempotency and audit events to be implemented before production.
- TypeScript, **vinext** and **Vite+** for the product web stack; test vinext's Nitro standalone Node output before deploying it to Kubernetes.
- Cloudflare can provide DNS, CDN/WAF or optional authenticated Tunnel for development handoff, **not app hosting**.

## Not adopted

No chatbot's conversation history, bot registry, Chat SDK adapters, voice or multi-channel broadcasting: neither product needs them for MVP. No Kubernetes cluster per tenant. No marketplace payouts.

## Status and blockers

The checked-in HTTP API and demo UI store state in memory and REFUSE `NODE_ENV=production`. The vinext route is currently a scaffold. Flux, CNPG, EVE and K3s have not been run here. AV identity provider is not configured. No production deployment, persistence, browser acceptance or paid-customer validation is claimed.
