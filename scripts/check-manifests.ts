import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { parseAllDocuments } from "yaml";
// Static source assertions only. Not a YAML parser or live Kubernetes validation.
const root = process.cwd(),
  read = (p: string) => readFileSync(resolve(root, p), "utf8");
const operators = read("k8s/operators/helmrelease.yaml");
const flux = read("k8s/flux/stages.yaml");
const db = read("k8s/state/postgres.yaml");
const application = read("k8s/application/deployment.yaml");
const network = read("k8s/application/networkpolicy.yaml");
assert.match(operators, /kind:\s*HelmRelease/);
assert.match(operators, /cloudnative-pg/);
assert.match(db, /kind:\s*Cluster/);
assert.match(db, /postgresql\.cnpg\.io\/v1/);
assert.match(flux, /platform-cloudnativepg/);
assert.doesNotMatch(flux, /path:\s*\.\/k8s\/operators/);
assert.match(flux, /dependsOn:/);
assert.match(application, /kind:\s*Deployment/);
assert.match(application, /kind:\s*Service/);
assert.match(application, /\/api\/health/);
assert.match(network, /policyTypes:\s*\[Ingress\]/);
assert.match(network, /ingress:\s*\[\]/);
const resources = parseAllDocuments(application).map((doc) => {
  assert.deepEqual(doc.errors, []);
  return doc.toJSON();
});
const container = resources.find((resource) => resource.kind === "Deployment").spec.template.spec
  .containers[0];
const service = resources.find((resource) => resource.kind === "Service");
const port = container.ports[0].containerPort;
assert.equal(
  container.readinessProbe.httpGet.port,
  port,
  "readiness probe must target the application port",
);
assert.equal(service.spec.ports[0].targetPort, port, "service must target the application port");
console.log("STATIC manifests pass (not real K3s or CloudNativePG verification)");
