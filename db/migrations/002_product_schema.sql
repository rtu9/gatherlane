-- Schema migration v002. Apply with a dedicated migration role, not the unprivileged app login.
-- PostgreSQL 15+ is required for security_invoker views where used.
-- CloudNativePG provides the cluster; this file is NOT evidence of a live migration.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS tenants(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS tenant_members(
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 av_subject text NOT NULL CHECK (length(av_subject) BETWEEN 1 AND 512),
 role text NOT NULL CHECK (role IN ('owner','admin','reviewer','viewer')),
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,av_subject)
);
CREATE TABLE IF NOT EXISTS audit_events(
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_av_subject text,
 event_type text NOT NULL CHECK(length(event_type) BETWEEN 1 AND 100),
 entity_type text NOT NULL,
 entity_id uuid NOT NULL,
 metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
 at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS delivery_outbox(
 tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 idempotency_key text NOT NULL,
 event_type text NOT NULL,
 payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','leased','sent','dead')),
 attempts integer NOT NULL DEFAULT 0 CHECK (attempts>=0),
 available_at timestamptz NOT NULL DEFAULT now(),
 leased_until timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_outbox_ready ON delivery_outbox(state,available_at) WHERE state IN ('pending','leased');

-- Upgrade the initial (unexecuted here) 001_foundation.sql sketch safely.
-- Running 001 before 002 is mandatory. Retain old columns until a verified
-- data migration is completed; do not silently discard legacy audit events.
ALTER TABLE tenants ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS display_name text;
UPDATE tenants SET display_name=name WHERE display_name IS NULL;
ALTER TABLE tenants ALTER COLUMN display_name SET NOT NULL;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE tenants ALTER COLUMN name DROP NOT NULL;

INSERT INTO tenant_members(tenant_id,av_subject,role)
SELECT tenant_id,av_subject,
       CASE WHEN role IN ('owner','admin','reviewer','viewer') THEN role ELSE 'viewer' END
FROM memberships ON CONFLICT DO NOTHING;
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON memberships;
CREATE POLICY tenant_isolation ON memberships
 USING (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS actor_av_subject text;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS event_type text;
UPDATE audit_events SET event_type=event WHERE event_type IS NULL;
ALTER TABLE audit_events ALTER COLUMN event_type SET NOT NULL;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS entity_type text NOT NULL DEFAULT 'legacy';
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS entity_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
UPDATE audit_events SET metadata=record WHERE metadata='{}'::jsonb AND record!='{}'::jsonb;
ALTER TABLE audit_events ADD COLUMN IF NOT EXISTS at timestamptz;
UPDATE audit_events SET at=created_at WHERE at IS NULL;
ALTER TABLE audit_events ALTER COLUMN at SET NOT NULL;
ALTER TABLE audit_events ALTER COLUMN at SET DEFAULT now();
ALTER TABLE audit_events ALTER COLUMN event DROP NOT NULL;
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_events(tenant_id,at DESC);

CREATE TABLE IF NOT EXISTS intake_requests(
 tenant_id uuid NOT NULL REFERENCES tenants(id),
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 title text NOT NULL CHECK(length(title) BETWEEN 3 AND 200),
 client_label text NOT NULL CHECK(length(client_label) BETWEEN 1 AND 200),
 link_sha256 bytea UNIQUE NOT NULL CHECK(octet_length(link_sha256)=32),
 link_expires_at timestamptz NOT NULL,
 link_revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id)
);
CREATE TABLE IF NOT EXISTS intake_items(
 tenant_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 request_id uuid NOT NULL,
 label text NOT NULL CHECK(length(label) BETWEEN 1 AND 200),
 kind text NOT NULL CHECK(kind IN ('text','url','file')),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','submitted','approved','rejected')),
 rejection_reason text,
 revision integer NOT NULL DEFAULT 0 CHECK(revision>=0),
 position integer NOT NULL CHECK(position>=0),
 approved_by text,
 approved_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,request_id,position),
 FOREIGN KEY(tenant_id,request_id) REFERENCES intake_requests(tenant_id,id) ON DELETE RESTRICT
);
CREATE TABLE IF NOT EXISTS intake_submissions(
 tenant_id uuid NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid(),
 item_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 answer_text text,
 object_key text,
 object_sha256 bytea,
 byte_length integer CHECK(byte_length BETWEEN 1 AND 1000000),
 submitted_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,item_id,revision),
 FOREIGN KEY(tenant_id,item_id) REFERENCES intake_items(tenant_id,id) ON DELETE RESTRICT,
 CHECK ((answer_text IS NOT NULL AND object_key IS NULL AND object_sha256 IS NULL)
     OR (answer_text IS NULL AND object_key IS NOT NULL AND object_sha256 IS NOT NULL AND octet_length(object_sha256)=32))
);
CREATE INDEX IF NOT EXISTS idx_intake_items_request ON intake_items(tenant_id,request_id,state);
-- Uploaded file bytes never live in PostgreSQL JSONB; use private object storage
-- and malware scanning, with authorized signed reads and retention.
-- RLS defense in depth. Application role must not be a table superuser
-- or own migration rights. Set app.tenant_id with SET LOCAL in each transaction.
-- Public bearer-link exchanges run through an individually scoped SECURITY DEFINER
-- function or tightly constrained server route; do not disable RLS globally.
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenants;
CREATE POLICY tenant_isolation ON tenants
  USING(id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tenant_members;
CREATE POLICY tenant_isolation ON tenant_members
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON audit_events;
CREATE POLICY tenant_isolation ON audit_events
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE delivery_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON delivery_outbox;
CREATE POLICY tenant_isolation ON delivery_outbox
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE intake_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE intake_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON intake_requests;
CREATE POLICY tenant_isolation ON intake_requests
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE intake_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE intake_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON intake_items;
CREATE POLICY tenant_isolation ON intake_items
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);

ALTER TABLE intake_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE intake_submissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON intake_submissions;
CREATE POLICY tenant_isolation ON intake_submissions
  USING(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid)
  WITH CHECK(tenant_id = NULLIF(current_setting('app.tenant_id',true),'')::uuid);
