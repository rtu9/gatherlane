import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { checkPublicIntake } from "../tests/db/public-intake.ts";
const exec = promisify(execFile);
const name = "tenant-isolation-" + randomUUID();
const password = randomBytes(24).toString("hex");
const image =
  "postgres:17-alpine@sha256:a77aa70e641402a21411b92b721c58d10f23b50ae5fdd2333efd22d166e1e5f7";
async function docker(...args: string[]) {
  const { stdout, stderr } = await exec("docker", args, {
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, POSTGRES_PASSWORD: password },
  });
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
}
// Docker assigns an ephemeral port bound to loopback for the real SQL adapter.
try {
  await docker(
    "run",
    "-d",
    "--name",
    name,
    "-p",
    "127.0.0.1::5432",
    "-e",
    "POSTGRES_PASSWORD",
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
  await exec("docker", [
    "exec",
    "-e",
    "PGOPTIONS=-c log_statement=none",
    name,
    "psql",
    "-X",
    "-U",
    "postgres",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `ALTER ROLE isolation_app LOGIN PASSWORD '${password}'`,
  ]).catch(() => {
    throw new Error("Could not configure disposable PostgreSQL role");
  });
  const { stdout } = await exec("docker", ["port", name, "5432/tcp"]);
  const port = /^127\.0\.0\.1:(\d+)$/.exec(stdout.trim())?.[1];
  if (!port) throw new Error("Could not resolve disposable PostgreSQL loopback port");
  await checkPublicIntake(Number(port), password);
  await docker(
    "exec", name, "pg_dump", "-U", "postgres", "-d", "isolation_test",
    "--format=custom", "--file=/tmp/gatherlane-recovery.dump",
  );
  await docker("exec", name, "createdb", "-U", "postgres", "isolation_restore");
  await docker(
    "exec", name, "pg_restore", "-U", "postgres", "-d", "isolation_restore",
    "--exit-on-error", "/tmp/gatherlane-recovery.dump",
  );
  await docker(
    "exec", name, "psql", "-X", "-U", "postgres", "-d", "isolation_restore",
    "-v", "ON_ERROR_STOP=1",
    "-v", "expected_receipts=" + (process.env.GATHERLANE_BROWSER_BUILD_ORIGIN ? "4" : "2"),
    "-f", "/tmp/tests/recovery.sql",
  );
} finally {
  await docker("rm", "-fv", name);
}
