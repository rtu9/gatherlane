-- Migration 009: retain the official delivery provider ID on successful acknowledgement.
-- Provider IDs are never stored in client-visible payloads.
ALTER TABLE delivery_outbox ADD COLUMN IF NOT EXISTS provider_message_id text;
