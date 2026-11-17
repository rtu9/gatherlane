-- Migration 003 — additive Better Auth membership and audit boundary.
-- Apply only after 001 and 002, with a dedicated migration role, on a backed-up
-- disposable/test database first. Does not delete AV-era membership or history.
-- This is NOT a Better Auth SDK/session installation or a deployed migration.

CREATE TABLE IF NOT EXISTS tenant_auth_members (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  auth_user_id text NOT NULL CHECK (length(auth_user_id) BETWEEN 1 AND 512),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'reviewer', 'viewer')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, auth_user_id)
);

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS actor_auth_user_id text;
CREATE INDEX IF NOT EXISTS idx_audit_actor_auth_user
  ON audit_events (tenant_id, actor_auth_user_id, at DESC)
  WHERE actor_auth_user_id IS NOT NULL;

ALTER TABLE tenant_auth_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_auth_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_auth_members;
CREATE POLICY tenant_isolation ON tenant_auth_members
 USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- Membership rows must be provisioned ONLY by the trusted Better Auth
-- account/organization enrollment transaction. This migration grants no
-- unauthenticated tenant creation or public bearer-token lookup privileges.
