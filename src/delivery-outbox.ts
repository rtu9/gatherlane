import type { SqlClient } from "./tenant-transaction.ts";
import { requireTenantRole, type TenantScope } from "./better-auth-tenant.ts";

type SqlRows<T> = { rows: T[] };
export interface LeasedDelivery {
  id: string;
  eventType: string;
  entityId: string;
  attempt: number;
}
const EVENTS = new Set([
  "intake.request_created",
  "intake.item_reviewed",
  "intake.link_renewed",
  "intake.link_revoked",
]);
const UUID_TEXT = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

/**
 * Tenant-scoped claim of pending delivery events. A worker must use a trusted
 * tenant session/role or a separately authorized internal service identity.
 *
 * Expired leases are never reclaimed automatically: a provider may have
 * accepted the email before the worker crashed. Replays require reconciliation.
 */
export async function claimTenantDeliveries(
  client: SqlClient, scope: TenantScope,
  batchSize: number, leaseSeconds: number,
): Promise<LeasedDelivery[]> {
  requireTenantRole(scope, ["owner", "admin"]);
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 50 ||
      !Number.isSafeInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 3600)
    throw new Error("invalid_delivery_settings");

  const data = (await client.query(
    `WITH next AS (
       SELECT tenant_id, id FROM delivery_outbox
       WHERE tenant_id = current_setting('app.tenant_id')::uuid
         AND state = 'pending' AND available_at <= now()
         AND event_type = ANY($2::text[])
         AND jsonb_typeof(payload->'entityId') = 'string'
         AND payload->>'entityId' ~* $3
       ORDER BY created_at, id
       FOR UPDATE SKIP LOCKED LIMIT $1
     )
     UPDATE delivery_outbox AS d
     SET state = 'leased', attempts = d.attempts + 1,
         leased_until = now() + ($4::int * interval '1 second')
     FROM next
     WHERE d.tenant_id = next.tenant_id AND d.id = next.id
       AND d.state = 'pending'
     RETURNING d.id, d.event_type, d.payload, d.attempts`,
    [batchSize, [...EVENTS], UUID_TEXT, leaseSeconds],
  )) as SqlRows<{
    id: string; event_type: string;
    payload: { entityId?: unknown }; attempts: number;
  }>;
  return data.rows.map(row => {
    if (!EVENTS.has(row.event_type) ||
        typeof row.payload?.entityId !== "string")
      throw new Error("invalid_delivery_payload");
    return {
      id: row.id, eventType: row.event_type,
      entityId: row.payload.entityId, attempt: row.attempts,
    };
  });
}

/** Acknowledge only after provider acceptance is independently confirmed. */
export async function markDeliverySent(
  client: SqlClient, scope: TenantScope,
  deliveryId: string, attempt: number, providerId: string,
): Promise<void> {
  requireTenantRole(scope, ["owner", "admin"]);
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new Error("invalid_delivery_attempt");
  if (typeof providerId !== "string" || !/^[A-Za-z0-9_:-]{6,128}$/.test(providerId))
    throw new Error("invalid_delivery_receipt");
  const result = (await client.query(
    `UPDATE delivery_outbox SET state = 'sent', leased_until = NULL,
       provider_message_id = $3
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND id = $1 AND attempts = $2 AND state = 'leased'
     RETURNING id`,
    [deliveryId, attempt, providerId],
  )) as SqlRows<{ id: string }>;
  if (result.rows.length !== 1) throw new Error("delivery_ack_conflict");
}

/** Mark events without an opted-in recipient as intentionally skipped. */
export async function markDeliverySkipped(
  client: SqlClient, scope: TenantScope,
  deliveryId: string, attempt: number,
): Promise<void> {
  requireTenantRole(scope, ["owner", "admin"]);
  if (!Number.isSafeInteger(attempt) || attempt < 1)
    throw new Error("invalid_delivery_attempt");
  const result = (await client.query(
    `UPDATE delivery_outbox SET state='dead', leased_until=NULL
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND id=$1 AND attempts=$2 AND state='leased'
     RETURNING id`,
    [deliveryId, attempt],
  )) as SqlRows<{ id: string }>;
  if (result.rows.length !== 1) throw new Error("delivery_ack_conflict");
}


/**
 * An operator has independently verified acceptance in the email provider.
 * Only an expired uncertain lease can be manually confirmed, never a pending
 * or previously acknowledged notice. The proof and audit are one SQL txn.
 */
export async function confirmUncertainDelivery(
  client: SqlClient, scope: TenantScope,
  deliveryId: string, attempt: number, providerId: string,
): Promise<void> {
  requireTenantRole(scope, ["owner", "admin"]);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deliveryId) ||
      !Number.isSafeInteger(attempt) || attempt < 1 ||
      typeof providerId !== "string" ||
      !/^[A-Za-z0-9_:-]{6,128}$/.test(providerId)) {
    throw new Error("invalid_delivery_attestation");
  }
  const updated = (await client.query(
    `UPDATE delivery_outbox
     SET state='sent',leased_until=NULL,
         manual_provider_id=$3,manual_confirmed_by=$4,
         provider_message_id=$3
     WHERE tenant_id=current_setting('app.tenant_id')::uuid
       AND id=$1 AND attempts=$2 AND state='leased'
       AND leased_until < now() RETURNING id`,
    [deliveryId, attempt, providerId, scope.authUserId],
  )) as SqlRows<{ id: string }>;
  if (updated.rows.length !== 1) throw new Error("delivery_ack_conflict");
  await client.query(
    `INSERT INTO audit_events
      (tenant_id,event_type,entity_type,entity_id,actor_auth_user_id,metadata)
     VALUES(current_setting('app.tenant_id')::uuid,
       'notification.manual_confirmed','delivery_outbox',$1,$2,$3::jsonb)`,
    [deliveryId, scope.authUserId, JSON.stringify({ method: "provider_receipt_attestation" })],
  );
}

/** Read stuck leases for human reconciliation without blind delivery retries. */
export async function listUncertainDeliveries(client: SqlClient, scope: TenantScope) {
  requireTenantRole(scope, ["owner", "admin"]);
  const result = (await client.query(
    `SELECT id, event_type, attempts, leased_until
     FROM delivery_outbox
     WHERE tenant_id = current_setting('app.tenant_id')::uuid
       AND state = 'leased' AND leased_until < now()
     ORDER BY leased_until, id LIMIT 100`,
  )) as SqlRows<{ id: string; event_type: string; attempts: number; leased_until: Date | string }>;
  return result.rows;
}
