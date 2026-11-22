-- Migration 008: explicit, auditable private object retention workflow.
-- Purges are never scheduled automatically. Owner approval, verified backups
-- and policy review are required before any deletion is performed.
ALTER TABLE intake_submissions ADD COLUMN IF NOT EXISTS purged_at timestamptz;

CREATE TABLE IF NOT EXISTS private_retention_jobs (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL,
  object_key text NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','leased','purged')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  PRIMARY KEY (tenant_id,id),
  UNIQUE (tenant_id,submission_id),
  FOREIGN KEY (tenant_id,submission_id)
    REFERENCES intake_submissions(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_retention_pending
  ON private_retention_jobs(tenant_id,created_at,id)
  WHERE state='pending';
ALTER TABLE private_retention_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_retention_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON private_retention_jobs;
CREATE POLICY tenant_isolation ON private_retention_jobs
  USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);
