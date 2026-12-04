import { createRemoteBetterAuthPort } from "./better-auth-http.ts";
import { createPostgresPublicLimiter } from "./public-rate-limit.ts";
import { assertIntakeDatabaseRole, getProductionSqlPool } from "./pg-runtime.ts";
import { createProductionIntakeRouter } from "./production-router.ts";
import { json } from "./shared.ts";
import { createClamAvScanner } from "./clamav.ts";
import { createS3PrivateStorage } from "./s3-private-storage.ts";
import { createResendMailAdapter } from "./resend-mail.ts";

let deployed: ReturnType<typeof createProductionIntakeRouter> | null = null;

/**
 * The production route uses REAL PostgreSQL transactions, a trusted Better Auth
 * server's get-session API and atomic Postgres abuse limits. It deliberately
 * refuses configuration-free demo fallbacks.
 *
 * Provision SQL migrations 001-009, an unprivileged app role with FORCE RLS,
 * trusted HTTPS identity backend and private credentials before enabling it.
 */
export async function handleProductionRequest(request: Request): Promise<Response> {
  if (!deployed) {
    const authOrigin = process.env.BETTER_AUTH_SERVER_ORIGIN;
    if (!authOrigin || !process.env.DATABASE_URL) {
      return json({ error: "production_services_not_configured" }, 503);
    }
    try {
      if (new URL(authOrigin).protocol !== "https:")
        return json({ error: "production_services_not_configured" }, 503);
      const pool = getProductionSqlPool();
      const auth = createRemoteBetterAuthPort({ origin: authOrigin });
      const allowPublicRequest = createPostgresPublicLimiter(pool);
      const storageEnv = {
        endpoint: process.env.PRIVATE_S3_ENDPOINT,
        region: process.env.PRIVATE_S3_REGION,
        bucket: process.env.PRIVATE_S3_BUCKET,
        accessKeyId: process.env.PRIVATE_S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.PRIVATE_S3_SECRET_ACCESS_KEY,
        sessionToken: process.env.PRIVATE_S3_SESSION_TOKEN,
        scanSocket: process.env.CLAMAV_SOCKET_PATH,
      };
      const supplied = Object.values(storageEnv).filter(Boolean).length;
      const required = [
        storageEnv.endpoint, storageEnv.region, storageEnv.bucket,
        storageEnv.accessKeyId, storageEnv.secretAccessKey, storageEnv.scanSocket,
      ];
      if (supplied && required.some(value => !value))
        return json({ error: "private_storage_incompletely_configured" }, 503);
      const storage = required.every(Boolean) ? createS3PrivateStorage({
        endpoint: storageEnv.endpoint!,
        region: storageEnv.region!,
        bucket: storageEnv.bucket!,
        accessKeyId: storageEnv.accessKeyId!,
        secretAccessKey: storageEnv.secretAccessKey!,
        ...(storageEnv.sessionToken ? { sessionToken: storageEnv.sessionToken } : {}),
      }) : undefined;
      const scanner = storage ? createClamAvScanner(storageEnv.scanSocket!) : undefined;
      const enabled = process.env.NOTIFICATION_DELIVERY_ENABLED === "true";
      if (enabled && (!process.env.RESEND_API_KEY || !process.env.NOTIFICATION_FROM))
        return json({ error: "notification_delivery_not_configured" }, 503);
      const mail = enabled ? createResendMailAdapter({
        apiKey: process.env.RESEND_API_KEY!,
        from: process.env.NOTIFICATION_FROM!,
      }) : undefined;
      await assertIntakeDatabaseRole(pool);
      deployed = createProductionIntakeRouter({
        pool, auth, allowPublicRequest,
        ...(storage ? { storage } : {}),
        ...(scanner ? { scanner } : {}),
        ...(mail ? { mail } : {}),
      });
    } catch {
      return json({ error: "production_services_not_configured" }, 503);
    }
  }
  return deployed(request);
}
