import type { SqlClient, SqlPool } from "./tenant-transaction.ts";
import {
  withBetterAuthTenantTransaction,
  type BetterAuthIdentity,
  type TenantScope,
} from "./better-auth-tenant.ts";
import {
  claimTenantDeliveries, markDeliverySent, markDeliverySkipped,
} from "./delivery-outbox.ts";
import type { TransactionalEmail } from "./resend-mail.ts";

type RowSet<T> = { rows: T[] };
type PreparedDelivery = {
  id: string;
  attempt: number;
  eventType: string;
  to: string;
};

function messageFor(type: string): { subject: string; text: string } {
  switch (type) {
    case "intake.request_created": return {
      subject: "A client intake request has been prepared",
      text: "An intake request is ready. Please ask your project contact for the private link.",
    };
    case "intake.item_reviewed": return {
      subject: "Your submitted intake information was reviewed",
      text: "A submission has been reviewed. Please contact your project team for details.",
    };
    case "intake.link_renewed": return {
      subject: "Your previous private intake link was changed",
      text: "Your previous intake link may no longer work. Contact your project team for a new link.",
    };
    case "intake.link_revoked": return {
      subject: "Your previous private intake link was revoked",
      text: "Your previous intake link has been withdrawn. Contact your project team if needed.",
    };
    default: throw new Error("invalid_delivery_payload");
  }
}

/** Prepare one delivery and commit its lease BEFORE contacting the provider. */
async function prepareTenantNotifications(
  client: SqlClient, scope: TenantScope,
): Promise<{ ready: PreparedDelivery[]; skipped: number }> {
  const deliveries = await claimTenantDeliveries(client, scope, 1, 600);
  const ready: PreparedDelivery[] = [];
  let skipped = 0;
  for (const delivery of deliveries) {
    const requestId = delivery.eventType === "intake.item_reviewed"
      ? null : delivery.entityId;
    const contact = (await client.query(
      requestId
        ? `SELECT client_email FROM intake_requests
           WHERE tenant_id=current_setting('app.tenant_id')::uuid AND id=$1`
        : `SELECT r.client_email FROM intake_requests AS r
           JOIN intake_items AS i ON i.tenant_id=r.tenant_id AND i.request_id=r.id
           WHERE r.tenant_id=current_setting('app.tenant_id')::uuid AND i.id=$1`,
      [delivery.entityId],
    )) as RowSet<{ client_email: string | null }>;
    const to = contact.rows[0]?.client_email;
    if (!to) {
      await markDeliverySkipped(client, scope, delivery.id, delivery.attempt);
      skipped++;
      continue;
    }
    ready.push({
      id: delivery.id,
      attempt: delivery.attempt,
      eventType: delivery.eventType,
      to,
    });
  }
  return { ready, skipped };
}

/**
 * Provider network calls MUST NOT run within a PostgreSQL transaction:
 * claims are committed first; each confirmed result is acknowledged in a
 * fresh tenant-scoped transaction. If delivery or acknowledgement is
 * ambiguous, its lease remains outstanding for manual reconciliation.
 *
 * The caller supplies a server-verified Better Auth identity, never a
 * browser-supplied role or tenant identifier. Sending is explicitly
 * operator-triggered and opt-in only; no private links or file bytes leave.
 */
export async function dispatchTenantNotifications(
  pool: SqlPool,
  identity: BetterAuthIdentity,
  mail: TransactionalEmail,
  limit = 5,
): Promise<{ sent: number; skipped: number; uncertain: number }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    throw new Error("invalid_delivery_settings");
  let sent = 0;
  let skipped = 0;
  let uncertain = 0;
  for (let index = 0; index < limit; index++) {
    // Refresh database membership and the opted-in recipient before each
    // admission. A crash or permission loss cannot strand an entire batch.
    const prepared = await withBetterAuthTenantTransaction(
      pool, identity, prepareTenantNotifications,
    );
    skipped += prepared.skipped;
    const delivery = prepared.ready[0];
    if (!delivery) {
      if (prepared.skipped) continue;
      break;
    }
    try {
      const content = messageFor(delivery.eventType);
      const idempotencyKey = "intake:" + identity.tenantId + ":" + delivery.id;
      const receipt = await mail.send({ to: delivery.to, ...content, idempotencyKey });
      await withBetterAuthTenantTransaction(
        pool, identity,
        (client, scope) => markDeliverySent(
          client, scope, delivery.id, delivery.attempt, receipt.providerId,
        ),
      );
      sent++;
    } catch {
      // Do not replay an ambiguous email or recreate a pending outbox entry.
      // Only a separately authorized reconciliation may resolve this lease.
      uncertain++;
    }
  }
  return { sent, skipped, uncertain };
}
