import { createRemoteBetterAuthPort } from "./better-auth-http.ts";
import { createPostgresPublicLimiter } from "./public-rate-limit.ts";
import { getProductionSqlPool } from "./pg-runtime.ts";
import { createProductionIntakeRouter } from "./production-router.ts";
import { json } from "./shared.ts";

let deployed: ReturnType<typeof createProductionIntakeRouter> | null = null;

/**
 * The production route uses REAL PostgreSQL transactions, a trusted Better Auth
 * server's get-session API and atomic Postgres abuse limits. It deliberately
 * refuses configuration-free demo fallbacks.
 *
 * Provision SQL migration 001-004, an unprivileged app role with FORCE RLS,
 * trusted HTTPS identity backend and private credentials before enabling it.
 */
export async function handleProductionRequest(request: Request): Promise<Response> {
  if (!deployed) {
    const authOrigin = process.env.BETTER_AUTH_SERVER_ORIGIN;
    if (!authOrigin || !process.env.DATABASE_URL) {
      return json({ error: "production_services_not_configured" }, 503);
    }
    try {
      const pool = getProductionSqlPool();
      const auth = createRemoteBetterAuthPort({ origin: authOrigin });
      const allowPublicRequest = createPostgresPublicLimiter(pool);
      deployed = createProductionIntakeRouter({ pool, auth, allowPublicRequest });
    } catch {
      return json({ error: "production_services_not_configured" }, 503);
    }
  }
  return deployed(request);
}
