import { body, HttpError, json, requireOrigin } from "./shared.ts";
import {
  createIntakeRequest,
  renewIntakeRequestLink,
  reviewIntakeItem,
  revokeIntakeRequest,
  type NewIntakeRequest,
} from "./intake-postgres.ts";
import {
  withBetterAuthTenantTransaction,
  type BetterAuthIdentity,
  type TenantScope,
} from "./better-auth-tenant.ts";
import type { SqlClient, SqlPool } from "./tenant-transaction.ts";

type SqlRows<T> = { rows: T[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Must be implemented only by the official Better Auth server SDK's
 * getSession({headers}) call, with durable organization/tenant association.
 * Browser-supplied identity headers and bodies are NEVER session evidence.
 */
export type VerifyBetterAuthSession =
  (request: Request) => Promise<BetterAuthIdentity | null>;

/** Read a bounded administrative dashboard with no reusable capability tokens. */
export async function listTenantIntakeRequests(client: SqlClient, scope: TenantScope) {
  const requests = (await client.query(
    `SELECT id, title, client_label, link_expires_at, link_revoked_at, created_at
     FROM intake_requests
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
     ORDER BY created_at DESC, id DESC LIMIT 100`,
  )) as SqlRows<{
    id: string; title: string; client_label: string;
    link_expires_at: Date | string; link_revoked_at: Date | string | null;
    created_at: Date | string;
  }>;
  const items = requests.rows.length
    ? (await client.query(
        `SELECT id, request_id, label, kind, state, rejection_reason, revision
         FROM intake_items
         WHERE tenant_id = current_setting('app.tenant_id')::uuid
           AND request_id = ANY($1::uuid[])
         ORDER BY request_id, position ASC`,
        [requests.rows.map(row => row.id)],
      )) as SqlRows<{
        id: string; request_id: string; label: string; kind: string;
        state: string; rejection_reason: string | null; revision: number;
      }>
    : { rows: [] as Array<{
        id: string; request_id: string; label: string; kind: string;
        state: string; rejection_reason: string | null; revision: number;
      }> };
  const byRequest = new Map<string, typeof items.rows>();
  for (const item of items.rows) {
    const target = byRequest.get(item.request_id) ?? [];
    target.push(item);
    byRequest.set(item.request_id, target);
  }
  const result = requests.rows.map(row => ({
    id: row.id,
    title: row.title,
    client: row.client_label,
    expiresAt: row.link_expires_at,
    revokedAt: row.link_revoked_at,
    createdAt: row.created_at,
    items: (byRequest.get(row.id) ?? []).map(item => ({
      id: item.id,
      label: item.label,
      type: item.kind,
      status: item.state,
      rejection: item.rejection_reason ?? "",
      revision: item.revision,
    })),
  }));
  return {
    requests: result,
    stats: { requests: result.length, approved: result.reduce(
      (total, request) => total + request.items.filter(item => item.status === "approved").length,
      0,
    ) },
    hasMore: requests.rows.length === 100,
    role: scope.role,
  };
}

function newRequestPayload(payload: Record<string, unknown>): NewIntakeRequest {
  if (!Array.isArray(payload.items)) throw new Error("invalid_intake_request");
  return {
    title: payload.title as string,
    clientLabel: payload.clientLabel as string,
    items: payload.items as NewIntakeRequest["items"],
    linkLifetimeDays: payload.linkLifetimeDays as number,
  };
}

/**
 * Safe, origin-checked protected HTTP boundary. No API session is created by
 * this module. Callers must inject an OFFICIAL server-verified Better Auth
 * session and a least-privileged RLS PostgreSQL pool.
 *
 * This does not enable the existing demo route in production.
 */
export function createAdminIntakeHandler(
  pool: SqlPool,
  verifySession: VerifyBetterAuthSession,
): (request: Request) => Promise<Response> {
  return async function adminIntakeHandler(request: Request): Promise<Response> {
    try {
      const path = new URL(request.url).pathname;
      if (!path.startsWith("/api/admin/")) return json({ error: "not_found" }, 404);

      if (request.method !== "GET") {
        // Cookie-authenticated mutations require an explicit same-origin
        // browser Origin; absence is rejected rather than assumed safe.
        if (!request.headers.has("origin")) {
          return json({ error: "origin_required" }, 403);
        }
        requireOrigin(request);
      }
      const identity = await verifySession(request);
      if (!identity) return json({ error: "unauthorized" }, 401);

      if (path === "/api/admin/requests" && request.method === "GET") {
        return json(await withBetterAuthTenantTransaction(
          pool, identity, listTenantIntakeRequests,
        ));
      }
      if (path === "/api/admin/requests" && request.method === "POST") {
        const input = newRequestPayload(await body(request, 16384));
        const created = await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) => createIntakeRequest(client, scope, input),
        );
        return json(created, 201);
      }
      const renew = /^\/api\/admin\/requests\/([^/]+)\/renew$/.exec(path);
      const revoke = /^\/api\/admin\/requests\/([^/]+)\/revoke$/.exec(path);
      const review = /^\/api\/admin\/requests\/([^/]+)\/items\/([^/]+)\/review$/.exec(path);
      if (request.method === "POST" && renew) {
        if (!UUID.test(renew[1]!)) return json({ error: "invalid_request_id" }, 400);
        const input = await body(request, 1024);
        const result = await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) =>
            renewIntakeRequestLink(client, scope, renew[1]!, input.linkLifetimeDays as number),
        );
        return json(result);
      }
      if (request.method === "POST" && revoke) {
        if (!UUID.test(revoke[1]!)) return json({ error: "invalid_request_id" }, 400);
        await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) => revokeIntakeRequest(client, scope, revoke[1]!),
        );
        return json({ status: "revoked" });
      }
      if (request.method === "POST" && review) {
        if (!UUID.test(review[1]!) || !UUID.test(review[2]!))
          return json({ error: "invalid_item_id" }, 400);
        const data = await body(request, 2048);
        await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) => reviewIntakeItem(client, scope, {
            requestId: review[1]!, itemId: review[2]!,
            decision: data.decision as "approved" | "rejected",
            reason: data.reason as string | undefined,
          }),
        );
        return json({ status: "reviewed" });
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      if (error instanceof Error) {
        const known: Record<string, number> = {
          verified_better_auth_session_required: 401,
          tenant_membership_required: 403,
          tenant_role_forbidden: 403,
          invalid_intake_text: 422,
          invalid_intake_item: 422,
          invalid_intake_request: 422,
          invalid_review_decision: 422,
          request_missing_or_revoked: 409,
          review_conflict_or_missing: 409,
          intake_insert_failed: 503,
        };
        if (Object.hasOwn(known, error.message))
          return json({ error: error.message }, known[error.message]!);
      }
      return json({ error: "internal_error" }, 500);
    }
  };
}
