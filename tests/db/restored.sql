-- Run as the disposable database administrator after pg_restore/restart.
DO $$ BEGIN
 IF (SELECT count(*) FROM tenants)<>2
    OR (SELECT count(*) FROM tenant_members)<>2
    OR (SELECT count(*) FROM tenant_auth_members)<>1
    OR (SELECT count(*) FROM audit_events)<>2
    OR (SELECT count(*) FROM delivery_outbox)<>1 THEN
  RAISE EXCEPTION 'restored data counts do not match the isolation fixture';
 END IF;
 IF NOT EXISTS (SELECT FROM audit_events WHERE actor_auth_user_id='auth:a' AND event_type='new.event') THEN
  RAISE EXCEPTION 'restored Better Auth audit actor missing';
 END IF;
 IF NOT EXISTS (SELECT FROM audit_events WHERE metadata='{"retained":true}'
    AND event_type='legacy.created' AND at='2025-01-01T00:00:00Z') THEN
  RAISE EXCEPTION 'restored legacy audit changed';
 END IF;
 IF EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='public' AND c.relkind='r' AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)) THEN
  RAISE EXCEPTION 'restored RLS missing';
 END IF;
END $$;
SET ROLE isolation_app;
DO $$ BEGIN
 IF (SELECT count(*) FROM tenants)<>0 THEN RAISE EXCEPTION 'unscoped restore access'; END IF;
END $$;
BEGIN;
SELECT set_config('app.tenant_id','22222222-2222-4222-8222-222222222222',true);
DO $$ BEGIN
 IF (SELECT count(*) FROM tenants)<>1 OR (SELECT display_name FROM tenants)<>'Legacy B'
    OR (SELECT count(*) FROM audit_events)<>0 OR (SELECT count(*) FROM delivery_outbox)<>0
    OR (SELECT count(*) FROM tenant_auth_members)<>0 THEN
  RAISE EXCEPTION 'restored tenant isolation failed';
 END IF;
END $$;
COMMIT;
RESET ROLE;
SELECT 'PASS: restored data, legacy audit and tenant isolation' AS result;
