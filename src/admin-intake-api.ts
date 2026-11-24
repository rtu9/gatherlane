import { body, HttpError, json, requireOrigin } from "./shared.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import { requireTenantRole } from "./better-auth-tenant.ts";
import type { PrivateObjectStorage } from "./s3-private-storage.ts";
import type { TransactionalEmail } from "./resend-mail.ts";
import { dispatchTenantNotifications } from "./notification-dispatch.ts";
import {
  queueExpiredPrivateFiles,executeTenantFileRetention,listTenantRetentionJobs,
  confirmUncertainPrivatePurge,
} from "./private-retention.ts";
import {
  listUncertainDeliveries, confirmUncertainDelivery,
} from "./delivery-outbox.ts";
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


/** Latest submission of each item; limited and tenant-scoped, without object keys. */
export async function readTenantRequestSubmissions(
  client: SqlClient, scope: TenantScope, requestId: string,
) {
  requireTenantRole(scope, ["owner", "admin", "reviewer"]);
  if (!UUID.test(requestId)) throw new Error("invalid_request_id");
  const result = (await client.query(
    `SELECT DISTINCT ON (s.item_id)
      s.item_id, i.label, i.kind, i.state, s.revision, s.answer_text,
      (s.object_key IS NOT NULL AND s.purged_at IS NULL) AS has_file, s.submitted_at
     FROM intake_submissions AS s
     JOIN intake_items AS i ON i.tenant_id = s.tenant_id
       AND i.id = s.item_id
     WHERE s.tenant_id = current_setting('app.tenant_id')::uuid
       AND i.request_id = $1
     ORDER BY s.item_id, s.revision DESC
     LIMIT 100`,
    [requestId],
  )) as SqlRows<{
    item_id: string; label: string; kind: string; state: string;
    revision: number; answer_text: string | null;
    has_file: boolean; submitted_at: Date | string;
  }>;
  return {
    requestId,
    submissions: result.rows.map(row => ({
      itemId: row.item_id,
      label: row.label,
      kind: row.kind,
      state: row.state,
      revision: row.revision,
      answer: row.answer_text,
      hasFile: row.has_file,
      submittedAt: row.submitted_at,
    })),
  };
}

function newRequestPayload(payload: Record<string, unknown>): NewIntakeRequest {
  if (!Array.isArray(payload.items)) throw new Error("invalid_intake_request");
  return {
    title: payload.title as string,
    clientLabel: payload.clientLabel as string,
    clientEmail: payload.clientEmail as string | undefined,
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
  storage?: PrivateObjectStorage,
  mail?: TransactionalEmail,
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

      if(path==="/api/admin/retention/confirm" && request.method==="POST"){
        const payload=await body(request,1024);
        if(payload.confirmed!==true)
          return json({error:"retention_owner_confirmation_required"},422);
        await withBetterAuthTenantTransaction(
          pool,identity,(client,scope)=>confirmUncertainPrivatePurge(
            client,scope,payload.jobId as string,
            payload.attempt as number,payload.evidence as string,
          ),
        );
        return json({status:"confirmed"});
      }
      if (path === "/api/admin/retention/jobs" && request.method === "GET") {
        const items = await withBetterAuthTenantTransaction(
          pool, identity, listTenantRetentionJobs,
        );
        return json({ items });
      }
      if (path === "/api/admin/retention/queue" && request.method === "POST") {
        const data = await body(request, 256);
        if (data.confirmed !== true)
          return json({ error: "retention_owner_confirmation_required" }, 422);
        const queued = await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) => queueExpiredPrivateFiles(
            client, scope, data.retentionDays as number,
          ),
        );
        return json({ queued });
      }
      if (path === "/api/admin/retention/run" && request.method === "POST") {
        if (!storage) return json({ error: "private_storage_not_configured" }, 503);
        const data = await body(request, 256);
        if (data.confirmed !== true)
          return json({ error: "retention_owner_confirmation_required" }, 422);
        const result = await executeTenantFileRetention(pool, identity, storage, 5);
        return json(result);
      }
      if (path === "/api/admin/notifications/uncertain" && request.method === "GET") {
        const items = await withBetterAuthTenantTransaction(
          pool, identity, listUncertainDeliveries,
        );
        return json({ items });
      }
      if (path === "/api/admin/notifications/confirm" && request.method === "POST") {
        const payload = await body(request, 512);
        if (payload.confirmed !== true)
          return json({ error: "delivery_attestation_required" }, 422);
        await withBetterAuthTenantTransaction(
          pool, identity, (client, scope) => confirmUncertainDelivery(
            client, scope, payload.deliveryId as string,
            payload.attempt as number, payload.providerId as string,
          ),
        );
        return json({ status: "confirmed" });
      }
      if (path === "/api/admin/notifications/dispatch" && request.method === "POST") {
        if (!mail) return json({ error: "notification_delivery_not_configured" }, 503);
        const payload = await body(request, 256);
        const limit = payload.limit ?? 5;
        if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 10)
          return json({ error: "invalid_notification_batch" }, 422);
        const result = await dispatchTenantNotifications(
          pool, identity, mail, limit as number,
        );
        return json(result);
      }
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

      const submitted = /^\/api\/admin\/requests\/([^/]+)\/submissions$/.exec(path);
      if (request.method === "GET" && submitted) {
        if (!UUID.test(submitted[1]!))
          return json({ error: "invalid_request_id" }, 400);
        const result = await withBetterAuthTenantTransaction(
          pool, identity,
          (client, scope) => readTenantRequestSubmissions(
            client, scope, submitted[1]!,
          ),
        );
        return json(result);
      }

      const download = /^\/api\/admin\/requests\/([^/]+)\/items\/([^/]+)\/download$/.exec(path);
      if (request.method === "GET" && download) {
        if (!UUID.test(download[1]!) || !UUID.test(download[2]!))
          return json({ error: "invalid_item_id" }, 400);
        if (!storage?.get) return json({ error: "private_storage_not_configured" }, 503);
        // Resolve the latest file under RLS, with a server-verified Better Auth
        // member. Never accept a browser-provided object key or tenant ID.
        const record = await withBetterAuthTenantTransaction(
          pool, identity, async (client, scope) => {
            requireTenantRole(scope, ["owner", "admin", "reviewer"]);
            const found = (await client.query(
              `SELECT s.object_key, s.object_sha256, s.byte_length
               FROM intake_submissions AS s
               JOIN intake_items AS i ON i.tenant_id = s.tenant_id
                 AND i.id = s.item_id
               WHERE s.tenant_id = current_setting('app.tenant_id')::uuid
                 AND i.request_id = $1 AND i.id = $2 AND i.kind = 'file'
                 AND s.object_key IS NOT NULL AND s.purged_at IS NULL
               ORDER BY s.revision DESC LIMIT 1`,
              [download[1], download[2]],
            )) as SqlRows<{
              object_key: string; object_sha256: Buffer; byte_length: number;
            }>;
            return found.rows[0] ?? null;
          },
        );
        if (!record) return json({ error: "file_not_found" }, 404);
        const prefix = identity.tenantId + "/" + download[1] + "/" + download[2] + "/";
        if (!record.object_key.startsWith(prefix) ||
            !Buffer.isBuffer(record.object_sha256) ||
            record.object_sha256.byteLength !== 32 ||
            record.byte_length < 1 || record.byte_length > 1_000_000)
          return json({ error: "file_metadata_invalid" }, 503);
        const bytes = await storage.get(record.object_key);
        const digest = createHash("sha256").update(bytes).digest();
        if (bytes.length !== Number(record.byte_length) ||
            !timingSafeEqual(digest, record.object_sha256))
          return json({ error: "file_integrity_failed" }, 503);
        return new Response(Buffer.from(bytes) as unknown as BodyInit, {
          status: 200,
          headers: {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": 'attachment; filename="client-attachment"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
          },
        });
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
            revision: typeof data.revision === "number" ? data.revision : NaN,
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
          invalid_intake_client_email: 422,
          invalid_notification_payload: 422,
          invalid_delivery_settings: 422,
          invalid_delivery_attestation: 422,
          invalid_retention_policy: 422,
          invalid_retention_batch: 422,
          invalid_retention_receipt: 422,
          invalid_retention_confirmation: 422,
          retention_state_conflict: 409,
          delivery_ack_conflict: 409,
          invalid_review_decision: 422,
          request_missing_or_revoked: 409,
          review_conflict_or_missing: 409,
          invalid_review_revision: 400,
          intake_insert_failed: 503,
          private_storage_operation_failed: 503,
          private_storage_read_too_large: 503,
          private_storage_empty_response: 503,
        };
        if (Object.hasOwn(known, error.message))
          return json({ error: error.message }, known[error.message]!);
      }
      return json({ error: "internal_error" }, 500);
    }
  };
}
