-- psql -X -v ON_ERROR_STOP=1, after 001 + legacy.sql + 002.
-- Run in a disposable database as the migration owner. The app role below
-- is deliberately neither superuser nor table owner and has no BYPASSRLS.
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM tenants WHERE display_name='Legacy A') THEN
  RAISE EXCEPTION 'legacy tenant lost';
 END IF;
 IF NOT EXISTS (SELECT FROM audit_events WHERE event_type='legacy.created'
   AND metadata='{"retained":true}' AND at='2025-01-01T00:00:00Z') THEN
  RAISE EXCEPTION 'legacy audit lost';
 END IF;
 IF NOT EXISTS (SELECT FROM tenant_members WHERE av_subject='av:b' AND role='viewer') THEN
  RAISE EXCEPTION 'legacy membership migration failed';
 END IF;
 IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r'
   AND c.relname NOT IN ('public_rate_windows', 'auth_organization_map') AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)) THEN
  RAISE EXCEPTION 'table missing forced RLS';
 END IF;
END $$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='isolation_app') THEN
  CREATE ROLE isolation_app NOSUPERUSER NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE ON SCHEMA public TO isolation_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO isolation_app;
-- The tenant routing map is readable before RLS scope but writable only
-- with the dedicated enrollment/migration role, never the application role.
REVOKE INSERT,UPDATE,DELETE ON auth_organization_map FROM isolation_app;
REVOKE DELETE ON public_rate_windows FROM isolation_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO isolation_app;
SET ROLE isolation_app;
DO $$ BEGIN
 BEGIN
  INSERT INTO auth_organization_map (auth_org_id,tenant_id)
    VALUES('forged_org','11111111-1111-4111-8111-111111111111');
  RAISE EXCEPTION 'app role modified trusted Better Auth mapping';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
DO $$ DECLARE t record; n bigint; BEGIN
 FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public'
   AND tablename NOT IN ('public_rate_windows', 'auth_organization_map') LOOP
  EXECUTE format('SELECT count(*) FROM %I',t.tablename) INTO n;
  IF n<>0 THEN RAISE EXCEPTION 'missing tenant exposes %',t.tablename; END IF;
 END LOOP;
 BEGIN
  INSERT INTO tenants(display_name) VALUES ('must fail');
  RAISE EXCEPTION 'missing tenant write allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
BEGIN;
SELECT set_config('app.tenant_id','11111111-1111-4111-8111-111111111111',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM tenants)<>1 OR (SELECT count(*) FROM tenant_members)<>1 THEN
  RAISE EXCEPTION 'cross tenant read';
 END IF;
 IF (SELECT count(*) FROM memberships)<>1 THEN RAISE EXCEPTION 'legacy membership leak'; END IF;
 IF (SELECT count(*) FROM audit_events)<>1 THEN RAISE EXCEPTION 'audit isolation'; END IF;
 UPDATE tenants SET display_name='must not change' WHERE id='22222222-2222-4222-8222-222222222222';
 IF FOUND THEN RAISE EXCEPTION 'cross tenant update'; END IF;
 DELETE FROM tenants WHERE id='22222222-2222-4222-8222-222222222222';
 IF FOUND THEN RAISE EXCEPTION 'cross tenant delete'; END IF;
 BEGIN
  INSERT INTO delivery_outbox(tenant_id,idempotency_key,event_type,payload)
   VALUES ('22222222-2222-4222-8222-222222222222','bad','test','{}');
  RAISE EXCEPTION 'cross tenant write';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $$;
INSERT INTO audit_events(tenant_id,event_type,entity_type,entity_id,actor_av_subject,actor_auth_user_id)
 VALUES ('11111111-1111-4111-8111-111111111111','new.event','test',gen_random_uuid(),'av:a','auth:a');
INSERT INTO tenant_auth_members(tenant_id,auth_user_id,role)
 VALUES ('11111111-1111-4111-8111-111111111111','auth:a','admin');
DO $membership$ BEGIN
 IF (SELECT count(*) FROM tenant_auth_members)<>1 THEN RAISE EXCEPTION 'Better Auth membership isolation'; END IF;
 BEGIN
  INSERT INTO tenant_auth_members(tenant_id,auth_user_id,role)
   VALUES ('22222222-2222-4222-8222-222222222222','cross:tenant','owner');
  RAISE EXCEPTION 'cross-tenant Better Auth membership write allowed';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $membership$;
INSERT INTO delivery_outbox(tenant_id,idempotency_key,event_type,payload)
 VALUES ('11111111-1111-4111-8111-111111111111','retry-key','test','{}');
INSERT INTO delivery_outbox(tenant_id,idempotency_key,event_type,payload)
 VALUES ('11111111-1111-4111-8111-111111111111','retry-key','test','{}') ON CONFLICT DO NOTHING;
DO $$ BEGIN
 IF (SELECT count(*) FROM delivery_outbox)<>1 THEN RAISE EXCEPTION 'outbox duplicate'; END IF;
 IF EXISTS (SELECT FROM audit_events WHERE at IS NULL) THEN RAISE EXCEPTION 'audit default missing'; END IF;
END $$;
COMMIT;
DO $$ BEGIN
 IF (SELECT count(*) FROM tenants)<>0 THEN RAISE EXCEPTION 'tenant setting leaked after commit'; END IF;
END $$;
BEGIN;
SELECT set_config('app.tenant_id','11111111-1111-4111-8111-111111111111',true);
UPDATE tenants SET display_name='rolled back';
ROLLBACK;
BEGIN;
SELECT set_config('app.tenant_id','22222222-2222-4222-8222-222222222222',true);
DO $$ BEGIN
 IF (SELECT display_name FROM tenants)<>'Legacy B' THEN RAISE EXCEPTION 'tenant B modified'; END IF;
 IF (SELECT count(*) FROM audit_events)<>0 OR (SELECT count(*) FROM delivery_outbox)<>0
    OR (SELECT count(*) FROM tenant_auth_members)<>0 THEN
  RAISE EXCEPTION 'tenant B read tenant A data';
 END IF;
END $$;
COMMIT;
RESET ROLE;
DO $$ BEGIN
 IF (SELECT display_name FROM tenants WHERE id='11111111-1111-4111-8111-111111111111')<>'Legacy A' THEN
  RAISE EXCEPTION 'rollback failed';
 END IF;
END $$;
DO $$ BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_name = 'intake_requests' AND column_name = 'client_email'
 ) THEN RAISE EXCEPTION 'migration 005 client email missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_name = 'delivery_outbox' AND column_name = 'manual_provider_id'
 ) THEN RAISE EXCEPTION 'migration 006 delivery provenance missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.tables
   WHERE table_name = 'auth_organization_map'
 ) THEN RAISE EXCEPTION 'migration 007 organization mapping missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.tables
   WHERE table_name = 'public_rate_windows'
 ) THEN RAISE EXCEPTION 'migration 004 public limiter missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_name = 'delivery_outbox' AND column_name = 'provider_message_id'
 ) THEN RAISE EXCEPTION 'migration 009 provider receipt missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.tables
   WHERE table_name = 'private_retention_jobs'
 ) THEN RAISE EXCEPTION 'migration 008 retention ledger missing'; END IF;
 IF NOT EXISTS (
   SELECT 1 FROM information_schema.columns
   WHERE table_name = 'intake_submissions' AND column_name = 'purged_at'
 ) THEN RAISE EXCEPTION 'migration 008 purge flag missing'; END IF;
END $$;
SELECT 'PASS: migrations 001-009, legacy upgrade, RLS, tenant isolation and delivery metadata' AS result;
