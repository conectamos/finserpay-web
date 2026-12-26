-- Candidate after capture-schema.sql and capture-dispatch-schema.sql; never install by default.
CREATE TABLE finser_movil_capture.callback_poll_ack (
  event_ref text PRIMARY KEY REFERENCES finser_movil_capture.callback_outbox(event_ref) ON DELETE RESTRICT,
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'), consent_ref text NOT NULL CHECK(consent_ref ~ '^MFIN-C-[a-f0-9]{32}$'),
  ally_id bigint NOT NULL CHECK(ally_id>0), lease_ref text NOT NULL UNIQUE CHECK(lease_ref ~ '^[a-f0-9]{32}$'),
  payload_digest text NOT NULL CHECK(payload_digest ~ '^[a-f0-9]{64}$'), acknowledged_at timestamptz NOT NULL
);
ALTER TABLE finser_movil_capture.callback_poll_ack ENABLE ROW LEVEL SECURITY;
CREATE POLICY callback_poll_ack_scope ON finser_movil_capture.callback_poll_ack
  USING(ally_id::text=current_setting('finser_movil_capture.ally_id',true))
  WITH CHECK(ally_id::text=current_setting('finser_movil_capture.ally_id',true));
REVOKE ALL ON finser_movil_capture.callback_poll_ack FROM PUBLIC;
GRANT SELECT,INSERT ON finser_movil_capture.callback_poll_ack TO finser_movil_capture_runtime;
