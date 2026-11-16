-- Run after 001, before 002, in a disposable database.
INSERT INTO tenants(id,name) VALUES
 ('11111111-1111-4111-8111-111111111111','Legacy A'),
 ('22222222-2222-4222-8222-222222222222','Legacy B');
INSERT INTO memberships VALUES
 ('11111111-1111-4111-8111-111111111111','av:a','owner'),
 ('22222222-2222-4222-8222-222222222222','av:b','unknown-legacy-role');
INSERT INTO audit_events(tenant_id,event,record,created_at) VALUES
 ('11111111-1111-4111-8111-111111111111','legacy.created','{"retained":true}','2025-01-01T00:00:00Z');
