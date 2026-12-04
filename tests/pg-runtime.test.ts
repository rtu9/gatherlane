import test from "node:test";
import assert from "node:assert/strict";
import { postgresRuntimeOptions } from "../src/pg-runtime.ts";

test("production DSN must point to a credentialed, remote PostgreSQL server", () => {
  const cfg = postgresRuntimeOptions(
    "postgresql://app:pass@database.example.test:5432/gatherlane?sslmode=require",
  );
  assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
  assert.equal(cfg.max, 10);
  assert.equal(cfg.connectionString.includes("sslmode="), false);
  assert.throws(
    () => postgresRuntimeOptions("postgresql://app:pass@localhost:5432/gatherlane"),
    /production_database_must_be_remote/,
  );
  assert.throws(() => postgresRuntimeOptions("https://example.test/db"), /invalid_postgres_url/);
  assert.throws(() => postgresRuntimeOptions("postgresql://db.example.test/db"), /invalid_postgres_url/);
});
test("local development supports plain PostgreSQL only on loopback", () => {
  const local = postgresRuntimeOptions(
    "postgresql://postgres:pass@127.0.0.1:5432/gatherlane", false,
  );
  assert.equal(local.ssl, false);
  const remote = postgresRuntimeOptions(
    "postgresql://app:pass@db.example.test:5432/gatherlane", false,
  );
  assert.deepEqual(remote.ssl, { rejectUnauthorized: true });
});
test("query parameters cannot override PostgreSQL host, TLS or session policy", () => {
  const uri = "postgresql://app:pass@database.example.test:5432/gatherlane?";
  for (const query of [
    "host=127.0.0.1", "ssl=no-verify", "options=-csearch_path%3Dfixture",
    "user=postgres", "sslmode=require&sslmode=disable",
  ]) {
    assert.throws(
      () => postgresRuntimeOptions(uri + query),
      /unsupported_postgres_connection_parameter/,
    );
  }
});
