import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
const exec = promisify(execFile);
const name = "tenant-isolation-" + randomUUID();
const image =
  "postgres:17-alpine@sha256:a77aa70e641402a21411b92b721c58d10f23b50ae5fdd2333efd22d166e1e5f7";
async function docker(...args: string[]) {
  const { stdout, stderr } = await exec("docker", args, { maxBuffer: 8 * 1024 * 1024 });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}
// No host port, external database, or application credential is used.
try {
  await docker(
    "run",
    "-d",
    "--name",
    name,
    "--network",
    "none",
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    image,
  );
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      // The image starts a temporary socket-only server during initialization.
      await exec("docker", ["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
      ready = true;
      break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw Error("Disposable PostgreSQL did not start");
  await docker(
    "exec",
    name,
    "psql",
    "-X",
    "-U",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    "CREATE ROLE migration_user LOGIN NOSUPERUSER NOBYPASSRLS",
    "-c",
    "CREATE DATABASE isolation_test OWNER migration_user",
  );
  await docker("cp", resolve("db"), name + ":/tmp/migrations-root");
  await docker("cp", resolve("tests/db"), name + ":/tmp/tests");
  await docker(
    "exec",
    name,
    "psql",
    "-X",
    "-U",
    "migration_user",
    "-d",
    "isolation_test",
    "-v",
    "ON_ERROR_STOP=1",
    "-1",
    "-f",
    "/tmp/migrations-root/migrations/001_foundation.sql",
    "-f",
    "/tmp/tests/legacy.sql",
    "-f",
    "/tmp/migrations-root/migrations/002_product_schema.sql",
    "-f",
    "/tmp/migrations-root/migrations/003_better_auth_membership.sql",
    "-f",
    "/tmp/migrations-root/migrations/004_public_rate_limits.sql",
    "-f",
    "/tmp/migrations-root/migrations/005_client_email.sql",
    "-f",
    "/tmp/migrations-root/migrations/006_delivery_manual_receipts.sql",
    "-f",
    "/tmp/migrations-root/migrations/007_better_auth_org_mapping.sql",
    "-f",
    "/tmp/migrations-root/migrations/008_private_retention.sql",
    "-f",
    "/tmp/migrations-root/migrations/009_provider_receipts.sql",
  );
  await docker(
    "exec",
    name,
    "psql",
    "-X",
    "-U",
    "postgres",
    "-d",
    "isolation_test",
    "-v",
    "ON_ERROR_STOP=1",
    "-f",
    "/tmp/tests/isolation.sql",
  );
} finally {
  await docker("rm", "-fv", name);
}
