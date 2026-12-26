-- Candidate only, install with archive gates off. Dedicated NOLOGIN groups have no privileges on credit operations.
CREATE SCHEMA IF NOT EXISTS finser_movil_capture;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='finser_movil_consent_archive_writer') THEN
    CREATE ROLE finser_movil_consent_archive_writer NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='finser_movil_consent_archive_reader') THEN
    CREATE ROLE finser_movil_consent_archive_reader NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION;
  END IF;
END $$;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_consent_archive_writer,finser_movil_consent_archive_reader;

CREATE TABLE IF NOT EXISTS finser_movil_capture.consent_archive_entry (
  archive_ref text PRIMARY KEY CHECK (archive_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  source_event_ref text UNIQUE NOT NULL CHECK (source_event_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  case_ref text NOT NULL CHECK (case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  consent_ref text NOT NULL CHECK (consent_ref ~ '^MFIN-C-[a-f0-9]{32}$'),
  scope_ref text NOT NULL CHECK (scope_ref ~ '^MFIN-V-[a-f0-9]{32}$'),
  ally_id integer NOT NULL CHECK (ally_id>0),
  phase text NOT NULL CHECK (phase IN ('decision','revocation')),
  decision text NOT NULL CHECK (decision IN ('granted','denied','revoked')),
  prior_event_ref text REFERENCES finser_movil_capture.consent_archive_entry(source_event_ref),
  occurred_at timestamptz NOT NULL,
  source_received_at timestamptz NOT NULL,
  archived_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  submission_digest text NOT NULL CHECK (submission_digest ~ '^[a-f0-9]{64}$'),
  record_digest text NOT NULL CHECK (record_digest ~ '^[a-f0-9]{64}$'),
  record jsonb NOT NULL,
  UNIQUE (case_ref,consent_ref,phase),
  CHECK (occurred_at<=source_received_at AND source_received_at<=archived_at),
  CHECK ((phase='decision' AND decision IN ('granted','denied') AND prior_event_ref IS NULL) OR
         (phase='revocation' AND decision='revoked' AND prior_event_ref IS NOT NULL)),
  CHECK (jsonb_typeof(record)='object' AND record->>'schemaVersion'='1' AND record->>'purpose'='continue-existing-financing')
);

ALTER TABLE finser_movil_capture.consent_archive_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.consent_archive_entry FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS consent_archive_select ON finser_movil_capture.consent_archive_entry;
CREATE POLICY consent_archive_select ON finser_movil_capture.consent_archive_entry FOR SELECT
  TO finser_movil_consent_archive_writer,finser_movil_consent_archive_reader
  USING (ally_id::text=current_setting('finser_movil_capture.ally_id',true));
DROP POLICY IF EXISTS consent_archive_insert ON finser_movil_capture.consent_archive_entry;
CREATE POLICY consent_archive_insert ON finser_movil_capture.consent_archive_entry FOR INSERT
  TO finser_movil_consent_archive_writer
  WITH CHECK (ally_id::text=current_setting('finser_movil_capture.ally_id',true));

REVOKE ALL ON finser_movil_capture.consent_archive_entry FROM PUBLIC,finser_movil_consent_archive_writer,finser_movil_consent_archive_reader;
GRANT SELECT,INSERT ON finser_movil_capture.consent_archive_entry TO finser_movil_consent_archive_writer;
GRANT SELECT ON finser_movil_capture.consent_archive_entry TO finser_movil_consent_archive_reader;

CREATE OR REPLACE FUNCTION finser_movil_capture.check_consent_archive_entry() RETURNS trigger
  LANGUAGE plpgsql SET search_path=pg_catalog,finser_movil_capture AS $$
DECLARE original finser_movil_capture.consent_archive_entry%ROWTYPE;
DECLARE source_body jsonb;
BEGIN
  -- The record-only writer does not establish the holder, authorization for a credit check, or a financial decision.
  IF NEW.archived_at>clock_timestamp()+interval '2 seconds' OR NEW.record->>'archiveRef' IS DISTINCT FROM NEW.archive_ref OR
     NEW.record->>'recordDigest' IS DISTINCT FROM NEW.record_digest OR NEW.record->>'submissionDigest' IS DISTINCT FROM NEW.submission_digest OR
     NEW.record#>>'{submission,caseRef}' IS DISTINCT FROM NEW.case_ref OR NEW.record#>>'{submission,consentRef}' IS DISTINCT FROM NEW.consent_ref OR
     NEW.record#>>'{submission,scopeRef}' IS DISTINCT FROM NEW.scope_ref OR NEW.record#>>'{scope,allyId}' IS DISTINCT FROM NEW.ally_id::text OR
     NEW.record#>>'{event,eventRef}' IS DISTINCT FROM NEW.source_event_ref OR NEW.record#>>'{event,decision}' IS DISTINCT FROM NEW.decision OR
     NEW.record#>>'{event,consentVersion}' IS DISTINCT FROM 'reuse-finser-v1' OR NEW.record#>>'{event,actDigest}' IS DISTINCT FROM 'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128' OR
     NOT COALESCE(NEW.record#>>'{event,authorizationDigest}' ~ '^[a-f0-9]{64}$',false) OR NEW.record#>>'{event,authorizationDigest}'=NEW.record#>>'{event,actDigest}' OR
     NEW.record#>>'{act,version}' IS DISTINCT FROM 'reuse-finser-v1' OR NEW.record#>>'{act,purpose}' IS DISTINCT FROM 'continue-existing-financing' OR
     NEW.record#>>'{act,text}' IS DISTINCT FROM '¿Autorizas a FINSER PAY S.A.S. a utilizar tu evaluación de financiación vigente y los datos que nos suministres para completar tu solicitud de compra de celular? Tu decisión es voluntaria. Esta etapa no implica una nueva consulta a DataCrédito Experian' OR
     NEW.record#>>'{act,yes}' IS DISTINCT FROM 'SÍ AUTORIZO' OR NEW.record#>>'{act,no}' IS DISTINCT FROM 'NO AUTORIZO' OR
     NEW.record#>>'{act,privacyPolicy}' IS DISTINCT FROM 'https://finserpay.com/politica-privacidad' OR
     NEW.record#>>'{event,priorEventRef}' IS DISTINCT FROM NEW.prior_event_ref OR
     (NEW.record#>>'{event,occurredAt}')::timestamptz IS DISTINCT FROM NEW.occurred_at OR
     (NEW.record#>>'{submission,source,receivedAt}')::timestamptz IS DISTINCT FROM NEW.source_received_at OR
     (NEW.record->>'archivedAt')::timestamptz IS DISTINCT FROM NEW.archived_at OR
     NOT COALESCE(NEW.record#>>'{submission,source,payloadDigest}' ~ '^[a-f0-9]{64}$',false) OR
     encode(sha256(convert_to(NEW.record#>>'{submission,source,body}','UTF8')),'hex') IS DISTINCT FROM NEW.record#>>'{submission,source,payloadDigest}' OR
     NOT COALESCE(NEW.record#>>'{transport,payloadDigest}' ~ '^[a-f0-9]{64}$',false) OR
     encode(sha256(convert_to(NEW.record#>>'{transport,body}','UTF8')),'hex') IS DISTINCT FROM NEW.record#>>'{transport,payloadDigest}' OR
     (NEW.record#>>'{transport,body}')::jsonb IS DISTINCT FROM jsonb_build_object('submission',NEW.record->'submission','attestation',NEW.record->'originAttestation') OR
     NOT COALESCE(NEW.record#>>'{sourceVerificationDigest}' ~ '^[a-f0-9]{64}$',false) OR NOT COALESCE(NEW.record#>>'{caseVerificationDigest}' ~ '^[a-f0-9]{64}$',false)
  THEN RAISE EXCEPTION 'consent archive invalid' USING ERRCODE='23514'; END IF;
  source_body := (NEW.record#>>'{submission,source,body}')::jsonb;
  IF source_body IS DISTINCT FROM NEW.record->'event' THEN RAISE EXCEPTION 'consent source altered' USING ERRCODE='23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('finser-consent-archive'),hashtext(NEW.case_ref));
  IF NEW.phase='revocation' THEN
    SELECT * INTO original FROM finser_movil_capture.consent_archive_entry WHERE source_event_ref=NEW.prior_event_ref;
    IF NOT FOUND OR original.phase<>'decision' OR original.decision<>'granted' OR original.case_ref<>NEW.case_ref OR original.consent_ref<>NEW.consent_ref OR
       original.scope_ref<>NEW.scope_ref OR original.ally_id<>NEW.ally_id OR original.occurred_at>=NEW.occurred_at OR
       original.record#>>'{event,authorizationDigest}'=NEW.record#>>'{event,authorizationDigest}'
    THEN RAISE EXCEPTION 'revocation has no matching original' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION finser_movil_capture.deny_consent_archive_mutation() RETURNS trigger
  LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'consent archive is append-only' USING ERRCODE='42501'; END $$;
DROP TRIGGER IF EXISTS consent_archive_validate ON finser_movil_capture.consent_archive_entry;
CREATE TRIGGER consent_archive_validate BEFORE INSERT ON finser_movil_capture.consent_archive_entry FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.check_consent_archive_entry();
DROP TRIGGER IF EXISTS consent_archive_immutable ON finser_movil_capture.consent_archive_entry;
CREATE TRIGGER consent_archive_immutable BEFORE UPDATE OR DELETE ON finser_movil_capture.consent_archive_entry FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.deny_consent_archive_mutation();
DROP TRIGGER IF EXISTS consent_archive_no_truncate ON finser_movil_capture.consent_archive_entry;
CREATE TRIGGER consent_archive_no_truncate BEFORE TRUNCATE ON finser_movil_capture.consent_archive_entry FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_capture.deny_consent_archive_mutation();
REVOKE ALL ON FUNCTION finser_movil_capture.check_consent_archive_entry(),finser_movil_capture.deny_consent_archive_mutation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.check_consent_archive_entry() TO finser_movil_consent_archive_writer;
