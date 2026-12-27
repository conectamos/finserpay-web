-- Dedicated synthetic database only. The owner and login must be provisioned
-- separately by an authorized administrator; no existing FINSER role is used.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'finser_flow_fixture_lab' OR current_user <> 'finser_flow_fixture_owner' THEN
    RAISE EXCEPTION 'fixture database/owner required';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname='finser_flow_fixture_runtime'
      AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
      AND NOT rolreplication AND NOT rolbypassrls
  ) THEN RAISE EXCEPTION 'dedicated fixture login required'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS flow_fixture AUTHORIZATION finser_flow_fixture_owner;
REVOKE ALL ON SCHEMA flow_fixture FROM PUBLIC;
CREATE TABLE IF NOT EXISTS flow_fixture.fixture_case (
  case_ref text PRIMARY KEY CHECK (case_ref~'^LAB-WF-[A-F0-9]{12}$'),
  request_ref text NOT NULL UNIQUE CHECK (request_ref~'^LAB-FLOW-REQ-[a-f0-9]{32}$'),
  recipient_ref text NOT NULL CHECK (recipient_ref~'^LAB-RECIPIENT-[a-f0-9]{32}$'),
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('flow-waiting','protected-pending','ready-for-review','held')),
  flow_hash text NOT NULL UNIQUE CHECK (flow_hash~'^[a-f0-9]{64}$'),
  secure_hash text UNIQUE CHECK (secure_hash~'^[a-f0-9]{64}$'),
  sealed text NOT NULL CHECK (length(sealed) BETWEEN 40 AND 30000 AND sealed~'^[A-Za-z0-9_-]+$'),
  CHECK ((status IN ('protected-pending','ready-for-review'))=(secure_hash IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS flow_fixture.install_manifest (
  id integer PRIMARY KEY CHECK (id=1),
  schema_sha256 text NOT NULL CHECK (schema_sha256~'^[a-f0-9]{64}$'),
  release_commit text NOT NULL CHECK (release_commit~'^[a-f0-9]{40}$')
);
REVOKE ALL ON flow_fixture.install_manifest FROM PUBLIC;
REVOKE ALL ON flow_fixture.fixture_case FROM PUBLIC;
GRANT USAGE ON SCHEMA flow_fixture TO finser_flow_fixture_runtime;
GRANT SELECT,INSERT ON flow_fixture.fixture_case TO finser_flow_fixture_runtime;
GRANT UPDATE(status,secure_hash,sealed) ON flow_fixture.fixture_case TO finser_flow_fixture_runtime;
COMMIT;
