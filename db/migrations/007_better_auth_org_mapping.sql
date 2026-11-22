-- Migration 007 — map Better Auth's opaque organization IDs to tenant UUIDs.
-- Better Auth IDs may be nanoids, not UUIDs. Never accept a browser-provided
-- UUID in place of a signed session's active organization.
CREATE TABLE IF NOT EXISTS auth_organization_map (
  auth_org_id text PRIMARY KEY CHECK(length(auth_org_id) BETWEEN 1 AND 512),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Lookup is intentionally outside tenant RLS, because it precedes SET LOCAL.
-- Expose SELECT only to the dedicated API role; INSERT/UPDATE/DELETE only to
-- the separately privileged, audited provisioning role. Never expose SQL.
