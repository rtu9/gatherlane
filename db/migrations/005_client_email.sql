-- Migration 005: opt-in client email for transactional status notices.
-- No reusable public capability or file content is sent or queued.
ALTER TABLE intake_requests ADD COLUMN IF NOT EXISTS client_email text;
ALTER TABLE intake_requests
  ADD CONSTRAINT intake_client_email_valid
  CHECK (
    client_email IS NULL OR (
      length(client_email) BETWEEN 5 AND 254 AND
      client_email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+[.][^[:space:]@<>]+$'
    )
  );
