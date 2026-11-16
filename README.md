# Gatherlane

**Private prototype repository. Not production-ready.**

This repository will contain the Kubernetes/K3s + Flux CD + CloudNativePG architecture and the source-only XeLaTeX/Beamer pitch, following the patterns of the public reference at https://github.com/imxade/idea-proposals/blob/master/ideas/chatbot.md. The public reference has not been modified.

Stack: Kubernetes-only application deployment; K3s local test cluster; Flux CD GitOps; PostgreSQL with CloudNativePG; **AV identity** contract (fail-closed until exact SDK/issuer is configured); EVE-only optional agent actions; vinext/Vite+ target; Cloudflare optional DNS/tunnel, not application hosting.

No PowerPoint. No GitHub Actions. No marketplace payouts. Tests and production gates are documented separately.

## Current implementation

- Deterministic **local-only Node HTTP prototype**: /src, /public, and /tests; in-memory storage and a public demo key; NODE_ENV=production aborts. Not production-ready.
- **4/4 matching local tests passed** in the originating ChatGPT workspace, including full HTTP lifecycle tests. After checkout, rerun `npm test` in Work/Codex; production migrations and real Kubernetes tests remain unexecuted.
- **Kubernetes/K3s**: Flux CD stages CloudNativePG HelmRelease, in-cluster PostgreSQL Cluster, then private demo Deployment. See `k8s/`. Flux must be bootstrapped separately with a private read-only deploy key. The app is **not yet connected to PostgreSQL**.
- **Web stack:** Cloudflare's vinext + Vite+ Node/Nitro target scaffold in `app/` and `vite.config.ts`; no successful build yet. Cloudflare DNS/Tunnel remains optional; application hosting is Kubernetes.
- **Identity:** AV adapter is fail-closed and awaiting exact official issuer/SDK. **Agents:** EVE-only draft tools not yet executed.
- **Pitch:** `pitch/deck.tex` is the source of the XeLaTeX Beamer deck; **no PowerPoint artifacts** or GitHub Actions.
- **Private implementation handoff:** [Issue #1](https://github.com/imxade/gatherlane/issues/1).

**Source blueprint consulted read-only:** https://github.com/imxade/idea-proposals/blob/master/ideas/chatbot.md
