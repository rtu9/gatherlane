import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SqlClient } from "./tenant-transaction.ts";
import { requireTenantRole, type TenantScope } from "./better-auth-tenant.ts";

type ItemKind = "text" | "url" | "file";
type SqlResult<T> = { rows: T[] };

export interface NewIntakeRequest {
  title: string;
  clientLabel: string;
  clientEmail?: string;
  items: Array<{ label: string; kind: ItemKind }>;
  linkLifetimeDays: number;
}
export interface CreatedIntakeRequest {
  id: string;
  token: string;
  expiresAt: string;
}
const KINDS = new Set<ItemKind>(["text", "url", "file"]);
/**
 * Atomic event-only outbox: never store reusable public tokens, private text,
 * customer files or email addresses in the delivery payload.
 */
async function queueIntakeEvent(
  client: SqlClient,
  eventType: string,
  entityId: string,
  idempotencyKey: string,
): Promise<void> {
  await client.query(
    `INSERT INTO delivery_outbox (tenant_id, idempotency_key, event_type, payload)
     VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3::jsonb)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
    [idempotencyKey, eventType, JSON.stringify({ entityId })],
  );
}

function issueCapability(tenantId: string, lifetimeDays: number): {
  token: string;
  tokenHash: Buffer;
  expiresAt: Date;
} {
  if (!Number.isInteger(lifetimeDays) || lifetimeDays < 1 || lifetimeDays > 30)
    throw new Error("invalid_intake_request");
  // Return the bearer capability only to the caller. PostgreSQL stores only
  // its hash, so renewal immediately invalidates the old bearer link.
  const token = tenantId + "." + randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: createHash("sha256").update(token).digest(),
    expiresAt: new Date(Date.now() + lifetimeDays * 86_400_000),
  };
}

function requiredText(value: string, min: number, max: number): string {
  if (typeof value !== "string") throw new Error("invalid_intake_text");
  const text = value.trim();
  if (text.length < min || text.length > max) throw new Error("invalid_intake_text");
  return text;
}

/**
 * Tenant-safe PostgreSQL operations. Every call must run within the same
 * withBetterAuthTenantTransaction: the scope is verified from DB membership,
 * and app.tenant_id is set transaction-locally. Never use a superuser app role.
 * Only link hashes, not reusable bearer tokens, persist in PostgreSQL.
 */
export async function createIntakeRequest(
  client: SqlClient,
  scope: TenantScope,
  input: NewIntakeRequest,
): Promise<CreatedIntakeRequest> {
  requireTenantRole(scope, ["owner", "admin"]);
  const title = requiredText(input.title, 3, 200);
  const clientLabel = requiredText(input.clientLabel, 1, 200);
  const clientEmail = input.clientEmail?.trim().toLowerCase() || null;
  if (clientEmail && (
    clientEmail.length > 254 ||
    !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(clientEmail)
  )) throw new Error("invalid_intake_client_email");
  if (
    !Array.isArray(input.items) ||
    input.items.length < 1 ||
    input.items.length > 12 ||
    !Number.isInteger(input.linkLifetimeDays) ||
    input.linkLifetimeDays < 1 ||
    input.linkLifetimeDays > 30
  ) {
    throw new Error("invalid_intake_request");
  }
  const items = input.items.map((item) => {
    if (!item || !KINDS.has(item.kind)) throw new Error("invalid_intake_item");
    return { label: requiredText(item.label, 1, 200), kind: item.kind };
  });
  // The tenant ID is an untrusted routing hint, NOT authorization. The
  // capability is valid only after a tenant-scoped hash/expiry/revocation
  // lookup in withPublicIntakeTransaction.
  const { token, tokenHash, expiresAt } = issueCapability(scope.tenantId, input.linkLifetimeDays);
  const created = (await client.query(
    `INSERT INTO intake_requests
      (tenant_id, title, client_label, link_sha256, link_expires_at, client_email)
      VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4, $5)
      RETURNING id`,
    [title, clientLabel, tokenHash, expiresAt, clientEmail],
  )) as SqlResult<{ id: string }>;
  const id = created.rows[0]?.id;
  if (!id) throw new Error("intake_insert_failed");
  for (let position = 0; position < items.length; position++) {
    const item = items[position]!;
    await client.query(
      `INSERT INTO intake_items (tenant_id, request_id, label, kind, position)
       VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3, $4)`,
      [id, item.label, item.kind, position],
    );
  }
  await client.query(
    `INSERT INTO audit_events
      (tenant_id, actor_auth_user_id, event_type, entity_type, entity_id)
      VALUES (current_setting('app.tenant_id')::uuid, $1, 'request.created', 'intake_request', $2)`,
    [scope.authUserId, id],
  );
  await queueIntakeEvent(client, "intake.request_created", id, "request.created:" + id);
  return { id, token, expiresAt: expiresAt.toISOString() };
}

/**
 * Rotate a live request's public capability without changing its items,
 * submissions, or audit history. Revoked requests cannot be silently
 * reactivated: owners must create a new request for a new authorization.
 * Must run inside the authorized tenant SQL transaction.
 */
export async function renewIntakeRequestLink(
  client: SqlClient,
  scope: TenantScope,
  requestId: string,
  lifetimeDays: number,
): Promise<CreatedIntakeRequest> {
  requireTenantRole(scope, ["owner", "admin"]);
  const { token, tokenHash, expiresAt } = issueCapability(scope.tenantId, lifetimeDays);
  const changed = (await client.query(
    `UPDATE intake_requests
     SET link_sha256 = $1, link_expires_at = $2
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND id = $3 AND link_revoked_at IS NULL
     RETURNING id`,
    [tokenHash, expiresAt, requestId],
  )) as SqlResult<{ id: string }>;
  const id = changed.rows[0]?.id;
  if (!id) throw new Error("request_missing_or_revoked");
  await client.query(
    `INSERT INTO audit_events
      (tenant_id, actor_auth_user_id, event_type, entity_type, entity_id)
      VALUES (current_setting('app.tenant_id')::uuid, $1, 'request.link_renewed', 'intake_request', $2)`,
    [scope.authUserId, id],
  );
  await queueIntakeEvent(client, "intake.link_renewed", id,
    "request.link_renewed:" + id + ":" + randomUUID());
  return { id, token, expiresAt: expiresAt.toISOString() };
}

export async function reviewIntakeItem(
  client: SqlClient,
  scope: TenantScope,
  input: {
    requestId: string;
    itemId: string;
    revision: number;
    decision: "approved" | "rejected";
    reason?: string;
  },
): Promise<void> {
  requireTenantRole(scope, ["owner", "admin", "reviewer"]);
  if (!Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 2147483647)
    throw new Error("invalid_review_revision");
  if (input.decision !== "approved" && input.decision !== "rejected")
    throw new Error("invalid_review_decision");
  const rejection = input.decision === "rejected" ? requiredText(input.reason || "", 1, 300) : null;
  const changed = (await client.query(
    `UPDATE intake_items SET state = $1, rejection_reason = $2,
       approved_by = CASE WHEN $1 = 'approved' THEN $3 ELSE NULL END,
       approved_at = CASE WHEN $1 = 'approved' THEN now() ELSE NULL END
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND request_id = $4 AND id = $5 AND state = 'submitted' AND revision = $6
     RETURNING id`,
    [input.decision, rejection, scope.authUserId, input.requestId, input.itemId, input.revision],
  )) as SqlResult<{ id: string }>;
  if (changed.rows.length !== 1) throw new Error("review_conflict_or_missing");
  await client.query(
    `INSERT INTO audit_events
      (tenant_id, actor_auth_user_id, event_type, entity_type, entity_id)
      VALUES (current_setting('app.tenant_id')::uuid, $1, $2, 'intake_item', $3)`,
    [scope.authUserId, "item." + input.decision, input.itemId],
  );
  await queueIntakeEvent(client, "intake.item_reviewed", input.itemId,
    "item.reviewed:" + input.itemId + ":" + randomUUID());
}

export async function revokeIntakeRequest(
  client: SqlClient,
  scope: TenantScope,
  id: string,
): Promise<void> {
  requireTenantRole(scope, ["owner", "admin"]);
  const changed = (await client.query(
    `UPDATE intake_requests SET link_revoked_at = now()
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND id = $1 AND link_revoked_at IS NULL
     RETURNING id`,
    [id],
  )) as SqlResult<{ id: string }>;
  if (changed.rows.length !== 1) throw new Error("request_missing_or_revoked");
  await client.query(
    `INSERT INTO audit_events
      (tenant_id, actor_auth_user_id, event_type, entity_type, entity_id)
      VALUES (current_setting('app.tenant_id')::uuid, $1, 'request.revoked', 'intake_request', $2)`,
    [scope.authUserId, id],
  );
  await queueIntakeEvent(client, "intake.link_revoked", id, "request.revoked:" + id);
}
