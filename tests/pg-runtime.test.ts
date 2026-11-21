import test from "node:test";
import assert from "node:assert/strict";
import { postgresRuntimeOptions } from "../src/pg-runtime.ts";

test("production DSN must point to a credentialed, remote PostgreSQL server", () => {
  const cfg = postgresRuntimeOptions(
    "postgresql://app:pass@database.example.test:5432/gatherlane?sslmode=require",
  );
  assert.equal(cfg.ssl && cfg.ssl.rejectUnauthorized, true);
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
  assert.equal(remote.ssl && remote.ssl.rejectUnauthorized, true);
});
