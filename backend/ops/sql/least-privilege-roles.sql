-- Manual Neon production grants. Do NOT place this file in ops/migrations:
-- migrate.js would apply it automatically. Run once as the database owner
-- after 001–014, after creating login roles in the Neon console.
-- Replace role names if needed. Never commit passwords.

-- Console (owner):
--   CREATE ROLE ops_migrate LOGIN PASSWORD '...';
--   CREATE ROLE ops_app LOGIN PASSWORD '...';
-- Then connect to database neondb and run this script.

GRANT CONNECT ON DATABASE neondb TO ops_migrate, ops_app;
GRANT USAGE ON SCHEMA ops TO ops_migrate, ops_app;
GRANT CREATE ON SCHEMA ops TO ops_migrate;

GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA ops TO ops_migrate;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA ops TO ops_migrate;
ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA ops
  GRANT ALL PRIVILEGES ON TABLES TO ops_migrate;
ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA ops
  GRANT ALL PRIVILEGES ON SEQUENCES TO ops_migrate;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ops TO ops_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ops TO ops_app;

-- Real app DELETEs (not reservations/customers): availability replace,
-- activity/capability edits, login rate-limit cleanup.
GRANT DELETE ON TABLE
  ops.guide_availability,
  ops.guide_activities,
  ops.provider_activities,
  ops.guide_capabilities,
  ops.auth_attempts
TO ops_app;

ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA ops
  GRANT SELECT, INSERT, UPDATE ON TABLES TO ops_app;
ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA ops
  GRANT USAGE, SELECT ON SEQUENCES TO ops_app;

REVOKE CREATE ON SCHEMA ops FROM ops_app;
REVOKE ALL ON SCHEMA public FROM ops_app;
