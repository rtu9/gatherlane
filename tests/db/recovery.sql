SET ROLE isolation_app;
BEGIN;
SELECT set_config('app.tenant_id','11111111-1111-4111-8111-111111111111',true);
SELECT set_config('test.expected_receipts', :'expected_receipts', true) AS expected_receipts \gset
DO $receipt$
BEGIN
  IF NOT row_security_active('public.intake_submissions') THEN
    RAISE EXCEPTION 'restored database did not retain runtime RLS';
  END IF;
  IF (SELECT count(*) FROM delivery_outbox
      WHERE provider_message_id LIKE 'fixture-send-%' AND state='sent')
      <> current_setting('test.expected_receipts')::integer THEN
    RAISE EXCEPTION 'restored database lost delivery receipts';
  END IF;
  IF NOT EXISTS (SELECT FROM intake_submissions WHERE revision=2) THEN
    RAISE EXCEPTION 'restored database lost the reviewed submission revision';
  END IF;
  IF EXISTS (SELECT FROM intake_requests WHERE tenant_id <> '11111111-1111-4111-8111-111111111111') THEN
    RAISE EXCEPTION 'restored role can read other tenants';
  END IF;
END
$receipt$;
COMMIT;
SELECT 'PASS: restored PostgreSQL receipts, submission revisions and application-role RLS' AS result;
