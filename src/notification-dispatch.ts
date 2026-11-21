import type { SqlClient } from "./tenant-transaction.ts";
import type { TenantScope } from "./better-auth-tenant.ts";
import {
  claimTenantDeliveries, markDeliverySent, markDeliverySkipped,
} from "./delivery-outbox.ts";
import type { TransactionalEmail } from "./resend-mail.ts";

type RowSet<T> = { rows: T[] };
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

/**
 * Dispatch only for an authenticated owner/admin and explicit opt-in email.
 * Runs inside the tenant transaction and uses the outbox's SQL leases, not
 * per-request in-memory locks. No link bearer or private contents leave RLS.
 */
export async function dispatchTenantNotifications(
  client: SqlClient, scope: TenantScope, mail: TransactionalEmail,
  limit = 5,
): Promise<{ sent: number; skipped: number; uncertain: number }> {
  const deliveries = await claimTenantDeliveries(client, scope, limit, 600);
  let sent = 0, skipped = 0, uncertain = 0;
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
    try {
      const content = messageFor(delivery.eventType);
      // Deterministic per-tenant event key; provider supports an additional
      // 24-hour idempotency window. Our SQL ledger keeps the longer record.
      const idempotencyKey = "intake:" + scope.tenantId + ":" + delivery.id;
      await mail.send({ to, ...content, idempotencyKey });
      await markDeliverySent(client, scope, delivery.id, delivery.attempt);
      sent++;
    } catch {
      // Ambiguous provider write: keep leased for operator reconciliation.
      uncertain++;
    }
  }
  return { sent, skipped, uncertain };
}
