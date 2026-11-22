import pg from "pg";
import { postgresRuntimeOptions } from "../src/pg-runtime.ts";
import { provisionTenantOwner } from "../src/tenant-provision.ts";

/**
 * Trusted operator-only tool. Before using, verify the exact Better Auth
 * organization's UUID and owner user ID in the identity administration
 * console. Never expose this command as a browser route.
 */
const approved = process.env.APPROVE_TENANT_BOOTSTRAP === "verified-owner-and-organization";
const databaseUrl = process.env.PROVISIONING_DATABASE_URL;
const organizationId = process.env.BETTER_AUTH_ORGANIZATION_ID;
const authUserId = process.env.BETTER_AUTH_OWNER_USER_ID;
const displayName = process.env.TENANT_DISPLAY_NAME;

if (!approved || !databaseUrl || !organizationId || !authUserId || !displayName) {
  console.error(
    "Provisioning requires approved ownership evidence and explicit, separately privileged environment settings.",
  );
  process.exitCode = 2;
} else {
  const pool = new pg.Pool(postgresRuntimeOptions(
    databaseUrl, process.env.NODE_ENV === "production",
  ));
  try {
    const result = await provisionTenantOwner(pool, {
      organizationId, authUserId, displayName,
    });
    console.log(result.created
      ? "Tenant owner enrollment committed."
      : "Tenant owner enrollment already present; no modification.");
  } catch {
    // Never output the connection string, tenant IDs or provider credentials.
    console.error("Tenant owner enrollment failed. Check permissions, signed identity evidence and migrations.");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
