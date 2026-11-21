-- Migration 004: opaque distributed public capability request limits.
-- This table is deliberately not tenant-scoped: it operates BEFORE the public
-- bearer capability has been authenticated and contains only SHA-256 hashes.
-- Restrict INSERT/UPDATE/SELECT privileges to the dedicated application role.
-- Never store raw capabilities, IP addresses, emails or user-agent strings.
CREATE TABLE IF NOT EXISTS public_rate_windows (
  key_hash bytea NOT NULL CHECK (octet_length(key_hash)=32),
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count BETWEEN 1 AND 10000),
  PRIMARY KEY (key_hash,window_start)
);
CREATE INDEX IF NOT EXISTS idx_public_rate_expiry ON public_rate_windows(window_start);
-- Run through the authorized maintenance role, not per-request:
-- DELETE FROM public_rate_windows WHERE window_start < now() - interval '2 hours';
