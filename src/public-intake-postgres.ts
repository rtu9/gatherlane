import { createHash } from "node:crypto";
import type { SqlClient, SqlPool } from "./tenant-transaction.ts";

type SqlRows<T> = { rows: T[] };
export interface PublicIntakeScope {
  tenantId: string;
  requestId: string;
}
type PublicItem = {
  id: string;
  label: string;
  kind: "text" | "url" | "file";
  state: "pending" | "submitted" | "approved" | "rejected";
  rejection_reason: string | null;
  revision: number;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Capability links have the form tenantUUID.256bitRandomSecret.
 * The UUID is a database routing hint only; never treat it as a logged-in
 * identity. The full token's SHA-256 must match an active tenant-scoped row.
 */
function parseCapability(token: string): { tenantId: string; sha256: Buffer } {
  if (typeof token !== "string" || token.length > 128) throw new Error("public_link_unavailable");
  const pieces = token.split(".");
  if (pieces.length !== 2 || !UUID.test(pieces[0]!) || !/^[A-Za-z0-9_-]{43}$/.test(pieces[1]!))
    throw new Error("public_link_unavailable");
  return { tenantId: pieces[0]!, sha256: createHash("sha256").update(token).digest() };
}

/**
 * The only allowed cross-tenant entry point for anonymous intake capabilities.
 * No SECURITY DEFINER or RLS bypass is required: candidate tenant context is
 * established inside the transaction, then proof of the secret is checked
 * BEFORE any application business query or response.
 *
 * Use an unprivileged DB role with FORCE RLS. Do not hand the client to a
 * generic user-controlled SQL executor; operations must be allowlisted.
 */
export async function withPublicIntakeTransaction<T>(
  pool: SqlPool,
  token: string,
  operation: (client: SqlClient, scope: PublicIntakeScope) => Promise<T>,
): Promise<T> {
  const capability = parseCapability(token);
  const client = await pool.connect();
  let active = false;
  try {
    await client.query("BEGIN");
    active = true;
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [capability.tenantId]);
    const proof = (await client.query(
      `SELECT id, link_expires_at, link_revoked_at
       FROM intake_requests
       WHERE tenant_id = current_setting('app.tenant_id')::uuid
         AND link_sha256 = $1
       FOR SHARE`,
      [capability.sha256],
    )) as SqlRows<{
      id: string;
      link_expires_at: Date | string;
      link_revoked_at: Date | string | null;
    }>;
    const link = proof.rows[0];
    if (!link) throw new Error("public_link_unavailable");
    if (link.link_revoked_at) throw new Error("public_link_revoked");
    const expiresAt = new Date(link.link_expires_at).getTime();
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now())
      throw new Error("public_link_expired");
    const result = await operation(client, {
      tenantId: capability.tenantId,
      requestId: link.id,
    });
    // A dropped connection during COMMIT leaves the transaction outcome
    // unknown. Never tell a caller that a submit failed and is retryable:
    // the row may have been committed and the private object must remain.
    try {
      await client.query("COMMIT");
    } catch {
      throw new Error("public_intake_commit_uncertain");
    }
    active = false;
    return result;
  } catch (error) {
    if (active) {
      try {
        await client.query("ROLLBACK");
      } catch {
        /* preserve cause */
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function readPublicIntake(
  client: SqlClient,
  scope: PublicIntakeScope,
): Promise<{
  title: string;
  client: string;
  expiresAt: Date | string;
  items: Array<{
    id: string;
    label: string;
    type: PublicItem["kind"];
    status: PublicItem["state"];
    rejection: string;
    revision: number;
  }>;
}> {
  const request = (await client.query(
    `SELECT title, client_label, link_expires_at
     FROM intake_requests WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND id = $1`,
    [scope.requestId],
  )) as SqlRows<{ title: string; client_label: string; link_expires_at: Date | string }>;
  const row = request.rows[0];
  if (!row) throw new Error("public_link_unavailable");
  const result = (await client.query(
    `SELECT id, label, kind, state, rejection_reason, revision
     FROM intake_items
     WHERE tenant_id = current_setting('app.tenant_id')::uuid AND request_id = $1
     ORDER BY position ASC`,
    [scope.requestId],
  )) as SqlRows<PublicItem>;
  return {
    title: row.title,
    client: row.client_label,
    expiresAt: row.link_expires_at,
    items: result.rows.map((item) => ({
      id: item.id,
      label: item.label,
      type: item.kind,
      status: item.state,
      rejection: item.rejection_reason || "",
      revision: item.revision,
    })),
  };
}

export async function submitPublicIntakeText(
  client: SqlClient,
  scope: PublicIntakeScope,
  itemId: string,
  raw: unknown,
): Promise<{ id: string; status: "submitted"; revision: number }> {
  if (typeof raw !== "string" || raw.trim().length < 2 || raw.trim().length > 2000) {
    throw new Error("invalid_intake_answer");
  }
  const selected = (await client.query(
    `SELECT kind, state FROM intake_items
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND request_id = $1 AND id = $2 FOR UPDATE`,
    [scope.requestId, itemId],
  )) as SqlRows<{ kind: PublicItem["kind"]; state: PublicItem["state"] }>;
  const item = selected.rows[0];
  if (!item) throw new Error("intake_item_not_found");
  if (item.state !== "pending" && item.state !== "rejected")
    throw new Error("intake_item_not_editable");
  if (item.kind === "file") throw new Error("private_file_storage_not_configured");
  let value = raw.trim();
  if (item.kind === "url") {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error("invalid_intake_url");
    }
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new Error("invalid_intake_url");
    }
    value = parsed.href;
  }
  const updated = (await client.query(
    `UPDATE intake_items SET state='submitted', revision=revision+1,
       rejection_reason=NULL, approved_by=NULL, approved_at=NULL
     WHERE tenant_id = current_setting('app.tenant_id')::uuid AND request_id = $1
       AND id = $2 AND state IN ('pending', 'rejected')
     RETURNING revision`,
    [scope.requestId, itemId],
  )) as SqlRows<{ revision: number }>;
  const revision = updated.rows[0]?.revision;
  if (revision === undefined) throw new Error("intake_concurrent_submission");
  await client.query(
    `INSERT INTO intake_submissions (tenant_id, item_id, revision, answer_text)
     VALUES (current_setting('app.tenant_id')::uuid, $1, $2, $3)`,
    [itemId, revision, value],
  );
  await client.query(
    `INSERT INTO audit_events (tenant_id, event_type, entity_type, entity_id)
     VALUES (current_setting('app.tenant_id')::uuid, 'item.submitted', 'intake_item', $1)`,
    [itemId],
  );
  return { id: itemId, status: "submitted", revision };
}

/**
 * Versioned private file submission. Caller must first verify the capability,
 * scan the bytes and durably write an encrypted private object. RLS and a
 * locked intake item prevent cross-tenant or concurrent version overwrites.
 */
export async function submitPublicIntakeFile(
  client: SqlClient,
  scope: PublicIntakeScope,
  itemId: string,
  uploaded: { objectKey: string; sha256: Buffer; byteLength: number },
): Promise<{ id: string; status: "submitted"; revision: number }> {
  if (!UUID.test(itemId) || typeof uploaded.objectKey !== "string" ||
      uploaded.objectKey.length > 300 ||
      !Buffer.isBuffer(uploaded.sha256) || uploaded.sha256.length !== 32 ||
      !Number.isSafeInteger(uploaded.byteLength) ||
      uploaded.byteLength < 1 || uploaded.byteLength > 1_000_000)
    throw new Error("invalid_private_file_metadata");
  const selected = (await client.query(
    `SELECT kind, state FROM intake_items
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND request_id = $1 AND id = $2 FOR UPDATE`,
    [scope.requestId, itemId],
  )) as SqlRows<{ kind: PublicItem["kind"]; state: PublicItem["state"] }>;
  const item = selected.rows[0];
  if (!item) throw new Error("intake_item_not_found");
  if (item.kind !== "file") throw new Error("intake_item_type_mismatch");
  if (item.state !== "pending" && item.state !== "rejected")
    throw new Error("intake_item_not_editable");
  const updated = (await client.query(
    `UPDATE intake_items SET state='submitted', revision=revision+1,
       rejection_reason=NULL, approved_by=NULL, approved_at=NULL
     WHERE tenant_id = current_setting('app.tenant_id')::uuid AND request_id = $1
       AND id = $2 AND state IN ('pending', 'rejected')
     RETURNING revision`,
    [scope.requestId, itemId],
  )) as SqlRows<{ revision: number }>;
  const revision = updated.rows[0]?.revision;
  if (revision === undefined) throw new Error("intake_concurrent_submission");
  await client.query(
    `INSERT INTO intake_submissions
      (tenant_id,item_id,revision,object_key,object_sha256,byte_length)
     VALUES(current_setting('app.tenant_id')::uuid,$1,$2,$3,$4,$5)`,
    [itemId, revision, uploaded.objectKey, uploaded.sha256, uploaded.byteLength],
  );
  await client.query(
    `INSERT INTO audit_events(tenant_id,event_type,entity_type,entity_id)
     VALUES(current_setting('app.tenant_id')::uuid,'item.submitted','intake_item',$1)`,
    [itemId],
  );
  return { id: itemId, status: "submitted", revision };
}

