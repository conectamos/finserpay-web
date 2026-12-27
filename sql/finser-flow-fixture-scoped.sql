-- Only the explicitly approved fixture schema. Run inside the installer-owned
-- verified TLS transaction with fixture roles created by the same transaction.
-- The installer validates and replaces all four placeholders before execution.
DO $$
BEGIN
  IF current_database() <> '__DATABASE__' OR current_user <> 'finser_flow_fixture_owner' THEN
    RAISE EXCEPTION 'fixture scope and owner required';
  END IF;
END $$;
REVOKE ALL ON SCHEMA flow_fixture FROM PUBLIC;
CREATE TABLE flow_fixture.fixture_case (
  case_ref text PRIMARY KEY CHECK (case_ref='__CASE__'),
  request_ref text NOT NULL UNIQUE CHECK (request_ref='__REQUEST__'),
  recipient_ref text NOT NULL CHECK (recipient_ref='__RECIPIENT__'),
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('flow-waiting','protected-pending','ready-for-review','held')),
  flow_hash text NOT NULL UNIQUE CHECK (flow_hash~'^[a-f0-9]{64}$'),
  secure_hash text UNIQUE CHECK (secure_hash~'^[a-f0-9]{64}$'),
  sealed text NOT NULL CHECK (length(sealed) BETWEEN 40 AND 30000 AND sealed~'^[A-Za-z0-9_-]+$'),
  CHECK ((status IN ('protected-pending','ready-for-review'))=(secure_hash IS NOT NULL))
);
ALTER TABLE flow_fixture.fixture_case ENABLE ROW LEVEL SECURITY;
ALTER TABLE flow_fixture.fixture_case FORCE ROW LEVEL SECURITY;
CREATE POLICY fixture_exact_scope ON flow_fixture.fixture_case FOR ALL TO finser_flow_fixture_runtime_group
  USING (case_ref='__CASE__' AND request_ref='__REQUEST__' AND recipient_ref='__RECIPIENT__')
  WITH CHECK (case_ref='__CASE__' AND request_ref='__REQUEST__' AND recipient_ref='__RECIPIENT__');
CREATE TABLE flow_fixture.install_manifest (
  id integer PRIMARY KEY CHECK(id=1),
  schema_sha256 text NOT NULL CHECK(schema_sha256~'^[a-f0-9]{64}$'),
  release_commit text NOT NULL CHECK(release_commit~'^[a-f0-9]{40}$')
);
REVOKE ALL ON flow_fixture.fixture_case,flow_fixture.install_manifest FROM PUBLIC;
GRANT USAGE ON SCHEMA flow_fixture TO finser_flow_fixture_runtime_group;
GRANT SELECT,INSERT ON flow_fixture.fixture_case TO finser_flow_fixture_runtime_group;
GRANT UPDATE(status,secure_hash,sealed) ON flow_fixture.fixture_case TO finser_flow_fixture_runtime_group;
