-- Migration 009: retain the official delivery provider ID on successful acknowledgement.
-- Provider IDs are never stored in client-visible payloads.
ALTER TABLE delivery_outbox ADD COLUMN IF NOT EXISTS provider_message_id text;
CREATE UNIQUE INDEX IF NOT EXISTS idx_delivery_provider_receipt_tenant
  ON delivery_outbox(tenant_id,provider_message_id)
  WHERE provider_message_id IS NOT NULL;
