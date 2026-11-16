# One CloudNativePG operator per Kubernetes cluster

The two private applications are intended to share a small K3s/Kubernetes cluster when practical, in different namespaces. **They must not both reconcile the same cnpg-system HelmRelease.**

A separate cluster-level Flux Kustomization named `platform-cloudnativepg` (namespace `flux-system`) owns the single CloudNativePG operator. It can source `k8s/operators` from this repo as the bootstrap template, or preferably from a dedicated **private** platform GitOps repository. Choose a single owner and one read-only deployment credential. Never install competing operator owners from both application repositories.

Example cluster-level Kustomization contract:

```yaml
apiVersion: kustomize.toolkit.fluxcd.io/v1
kind: Kustomization
metadata:
  name: platform-cloudnativepg
  namespace: flux-system
spec:
  interval: 15m
  sourceRef:
    kind: GitRepository
    name: platform-private-source
  path: ./k8s/operators
  prune: false
  wait: true
  timeout: 10m
  healthChecks:
    - apiVersion: helm.toolkit.fluxcd.io/v2
      kind: HelmRelease
      name: cloudnative-pg
      namespace: cnpg-system
```

**Bootstrap contract:** Provision K3s, bootstrap Flux, create `platform-private-source` GitRepository with a private deploy key and install the platform Kustomization **before** applying this product's `k8s/flux` resources. The application Kustomization will then wait for `platform-cloudnativepg` and the database's health condition. These commands and manifests are not executed here.

**Security:** For each application, `k8s/application/deployment.yaml` is a nonproduction demo only. It opts into remote binding **inside the K3s network** with a user-supplied >=32-character demo key and a default-deny ingress NetworkPolicy. Never add a public Ingress or copy this demo deployment to production.

**Production transition:** Replace local-only image names, in-memory API, demo auth and local-path development PVCs with trusted private images, AV sessions, tenant-safe PostgreSQL repositories, encrypted backups and a proven storage class. Update/verify operator chart version against the target cluster and test rollback before promotion.
