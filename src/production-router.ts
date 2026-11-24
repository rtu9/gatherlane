import { createHash } from "node:crypto";
import type { SqlPool } from "./tenant-transaction.ts";
import type { BetterAuthServerSessionPort } from "./better-auth-session.ts";
import { createBetterAuthSessionVerifier } from "./better-auth-session.ts";
import { createPostgresOrganizationResolver } from "./auth-organization-map.ts";
import { createAdminIntakeHandler } from "./admin-intake-api.ts";
import { createPublicIntakeHandler } from "./public-intake-api.ts";
import { json } from "./shared.ts";
import type { PrivateObjectStorage } from "./s3-private-storage.ts";
import type { MalwareScanner } from "./private-upload.ts";
import type { TransactionalEmail } from "./resend-mail.ts";

/**
 * The rate limiter MUST be implemented by an authorized production ingress
 * using durable, cross-instance counters and its own trusted client identity.
 * A token hash alone is not an IP/rate-control substitute.
 */
export interface ProductionIntakeServices {
  pool: SqlPool;
  auth: BetterAuthServerSessionPort;
  storage?: PrivateObjectStorage;
  scanner?: MalwareScanner;
  mail?: TransactionalEmail;
  allowPublicRequest: (input: {
    request: Request;
    capabilityHash: string;
    method: string;
  }) => Promise<boolean>;
}

export function createProductionIntakeRouter(services: ProductionIntakeServices) {
  const admin = createAdminIntakeHandler(
    services.pool, createBetterAuthSessionVerifier(
      services.auth, createPostgresOrganizationResolver(services.pool),
    ),
    services.storage, services.mail,
  );
  const publicIntake = createPublicIntakeHandler(services.pool, services.storage, services.scanner);

  return async function route(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/api/health" && request.method === "GET") {
      try {
        const client = await services.pool.connect();
        try {
          await client.query("SELECT id FROM intake_requests LIMIT 0");
        } finally {
          client.release();
        }
        return json({ status: "ready" });
      } catch {
        return json({ error: "database_unavailable" }, 503);
      }
    }
    if (path.startsWith("/api/admin/")) return admin(request);

    if (path.startsWith("/api/public/")) {
      // Avoid logging or exposing bearer-token request paths to telemetry.
      // The rate-limiter sees only an opaque hash plus a trusted Request.
      const candidate = path.split("/")[3] ?? "";
      const capabilityHash = createHash("sha256").update(candidate).digest("hex");
      let permitted = false;
      try {
        permitted = await services.allowPublicRequest({
          request, capabilityHash, method: request.method,
        });
      } catch {
        // A broken or inaccessible shared limiter must block public writes
        // and reads instead of opening an unlimited fallback.
        return json({ error: "rate_limit_unavailable" }, 503);
      }
      if (!permitted) return json({ error: "rate_limit_exceeded" }, 429);
      return publicIntake(request);
    }
    return json({ error: "not_found" }, 404);
  };
}

let configuredRuntime: ReturnType<typeof createProductionIntakeRouter> | null = null;

/**
 * A separately reviewed server-only startup module must install real Better
 * Auth, an unprivileged PostgreSQL pool and durable rate limiting here.
 * Never register mock services in a deployment.
 */
export function configureProductionIntakeRuntime(services: ProductionIntakeServices): void {
  if (configuredRuntime) throw new Error("production_runtime_already_configured");
  configuredRuntime = createProductionIntakeRouter(services);
}

export async function productionIntakeHandle(request: Request): Promise<Response> {
  if (!configuredRuntime) {
    return json({ error: "production_services_not_configured" }, 503);
  }
  return configuredRuntime(request);
}
