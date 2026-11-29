-- One-time audit timestamp display/export for existing entries.
-- audit_log.at is TIMESTAMPTZ: PostgreSQL stores the absolute UTC instant,
-- so shifting and updating these values would corrupt the timestamp.
-- This script converts presentation output to Asia/Kolkata without mutating
-- the stored instant. For local Docker, run:
--   cat backend/scripts/audit-times-ist.sql | docker compose exec -T db psql -U apf -d apartment_finance
-- Or connect to the published database port from the host:
--   psql postgres://apf:apf@localhost:5442/apartment_finance -f backend/scripts/audit-times-ist.sql

SELECT
  id,
  actor_email,
  entity,
  entity_id,
  action,
  to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') || ' IST' AS at_ist,
  at AS stored_utc_instant,
  ip
FROM audit_log
ORDER BY at DESC;
