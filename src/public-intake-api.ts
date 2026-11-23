import { body, HttpError, json, requireOrigin } from "./shared.ts";
import {
  readPublicIntake,
  submitPublicIntakeText,
  withPublicIntakeTransaction,
} from "./public-intake-postgres.ts";
import type { SqlPool } from "./tenant-transaction.ts";

/**
 * Production-capable public capability API boundary.
 *
 * It deliberately accepts only an injected SQL pool. A future server runtime
 * must provide an unprivileged PostgreSQL role under FORCE RLS and enforce
 * distributed abuse limits at its ingress. This is NOT wired to demo routes;
 * the existing production 503 remains until that deployment is verified.
 */
export function createPublicIntakeHandler(pool: SqlPool): (request: Request) => Promise<Response> {
  return async function publicIntakeHandler(request: Request): Promise<Response> {
    try {
      requireOrigin(request);
      const path = new URL(request.url).pathname;
      const read = /^\/api\/public\/([^/]+)$/.exec(path);
      const submit =
        /^\/api\/public\/([^/]+)\/items\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/submit$/i.exec(
          path,
        );
      if (read && request.method === "GET") {
        const data = await withPublicIntakeTransaction(pool, read[1]!, readPublicIntake);
        return json(data);
      }
      if (submit && request.method === "POST") {
        // JSON-only and bounded input: no public file ingestion or implicit
        // HTML form parsing. SQL verifies capability proof and tenant scope.
        const payload = await body(request, 4096);
        const answer = payload.answer;
        const result = await withPublicIntakeTransaction(pool, submit[1]!, (client, scope) =>
          submitPublicIntakeText(client, scope, submit[2]!, answer),
        );
        return json(result);
      }
      if (read || submit)
        return json({ error: "method_not_allowed" }, 405, { Allow: read ? "GET" : "POST" });
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      if (error instanceof Error) {
        const status: Record<string, number> = {
          public_link_unavailable: 404,
          public_link_revoked: 410,
          public_link_expired: 410,
          invalid_intake_answer: 422,
          invalid_intake_url: 422,
          intake_item_not_found: 404,
          intake_item_not_editable: 409,
          intake_concurrent_submission: 409,
          private_file_storage_not_configured: 503,
        };
        const code = error.message;
        if (Object.hasOwn(status, code)) return json({ error: code }, status[code]!);
      }
      return json({ error: "internal_error" }, 500);
    }
  };
}
