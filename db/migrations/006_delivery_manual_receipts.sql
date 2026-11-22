-- Migration 006 — manual receipt attestations for uncertain email delivery.
-- Adds provenance without ever storing client email, file data or public links.
ALTER TABLE delivery_outbox
  ADD COLUMN IF NOT EXISTS manual_provider_id text;
ALTER TABLE delivery_outbox
  ADD COLUMN IF NOT EXISTS manual_confirmed_by text;
