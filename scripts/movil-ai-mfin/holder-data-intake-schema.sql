-- Isolated record-only candidate; no installation or credit workflow is enabled by this artifact.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='finser_movil_holder_intake_writer') THEN
    CREATE ROLE finser_movil_holder_intake_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.rolname='finser_movil_holder_intake_writer'
    AND (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
      OR EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid))) THEN
    RAISE EXCEPTION 'holder intake role must be restricted';
  END IF;
END $$;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_holder_intake_writer;

-- This is a narrowly scoped archive check, not a principal or holder authorization.
-- Its owner already has FORCE RLS-limited archive SELECT from the archive migration.
CREATE FUNCTION finser_movil_capture.holder_intake_archive_matches(p_invite jsonb,p_scope jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE p_ally integer; previous_scope text; verified boolean;
BEGIN
  IF (p_invite->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND p_invite->>'archiveRef' ~ '^MFIN-E-[a-f0-9]{32}$'
    AND p_invite->>'consentEventRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND p_invite->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$'
    AND p_invite->>'scopeRef' ~ '^MFIN-V-[a-f0-9]{32}$' AND p_invite->>'actorRef' ~ '^MFIN-O-[a-f0-9]{32}$'
    AND p_invite->>'referralRef' ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$'
    AND p_invite->>'authorizationDigest' ~ '^[a-f0-9]{64}$' AND p_invite->>'archiveSubmissionDigest' ~ '^[a-f0-9]{64}$'
    AND p_scope->>'role'='seller' AND p_scope->>'allyId' ~ '^[1-9][0-9]{0,9}$') IS NOT TRUE THEN RETURN false; END IF;
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN RETURN false; END IF;
  p_ally:=(p_scope->>'allyId')::integer;
  -- Same case lock as the archive decision/revocation trigger.
  PERFORM pg_advisory_xact_lock(hashtext('finser-consent-archive'),hashtext(p_invite->>'caseRef'));
  previous_scope:=current_setting('finser_movil_capture.ally_id',true);
  PERFORM set_config('finser_movil_capture.ally_id',p_ally::text,true);
  SELECT EXISTS(
    SELECT 1 FROM finser_movil_capture.consent_archive_entry a
    WHERE a.ally_id=p_ally AND a.case_ref=p_invite->>'caseRef' AND a.archive_ref=p_invite->>'archiveRef'
      AND a.source_event_ref=p_invite->>'consentEventRef' AND a.consent_ref=p_invite->>'consentRef'
      AND a.scope_ref=p_invite->>'scopeRef' AND a.submission_digest=p_invite->>'archiveSubmissionDigest'
      AND a.phase='decision' AND a.decision='granted' AND a.prior_event_ref IS NULL AND a.archived_at<=clock_timestamp()
      AND a.record->>'archiveRef'=a.archive_ref AND a.record->>'submissionDigest'=a.submission_digest
      AND a.record->'scope'=p_scope AND a.record->>'purpose'='continue-existing-financing'
      AND a.record#>>'{submission,caseRef}'=a.case_ref AND a.record#>>'{submission,scopeRef}'=a.scope_ref
      AND a.record#>>'{submission,actorRef}'=p_invite->>'actorRef' AND a.record#>>'{submission,referralRef}'=p_invite->>'referralRef'
      AND a.record#>>'{submission,consentRef}'=a.consent_ref
      AND a.record#>>'{event,eventRef}'=a.source_event_ref AND a.record#>>'{event,caseRef}'=a.case_ref
      AND a.record#>>'{event,consentRef}'=a.consent_ref AND a.record#>>'{event,decision}'='granted'
      AND a.record#>>'{event,consentVersion}'='reuse-finser-v1'
      AND a.record#>>'{event,actDigest}'='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'
      AND a.record#>>'{event,authorizationDigest}'=p_invite->>'authorizationDigest'
      AND a.record#>>'{act,version}'='reuse-finser-v1' AND a.record#>>'{act,purpose}'='continue-existing-financing'
      AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.consent_archive_entry r
        WHERE r.ally_id=p_ally AND r.case_ref=a.case_ref AND r.consent_ref=a.consent_ref AND r.phase='revocation')
  ) INTO verified;
  PERFORM set_config('finser_movil_capture.ally_id',COALESCE(previous_scope,''),true);
  RETURN verified;
END $$;
GRANT CREATE ON SCHEMA finser_movil_capture TO finser_movil_consent_archive_reader;
ALTER FUNCTION finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb) OWNER TO finser_movil_consent_archive_reader;
REVOKE CREATE ON SCHEMA finser_movil_capture FROM finser_movil_consent_archive_reader;
REVOKE ALL ON FUNCTION finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb) FROM PUBLIC,finser_movil_consent_archive_reader;
GRANT EXECUTE ON FUNCTION finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb) TO finser_movil_holder_intake_writer;

-- The official principal function takes a transaction-scoped revocation lock.
-- The archive check then takes the archive case lock in the same transaction.
GRANT EXECUTE ON FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) TO finser_movil_holder_intake_writer;
CREATE FUNCTION finser_movil_capture.holder_intake_authorized_ally(p_invite jsonb,p_key_id text,p_fingerprint text)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE principal jsonb;
BEGIN
  IF (p_key_id ~ '^[A-Za-z0-9_-]{1,64}$' AND p_fingerprint ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN NULL; END IF;
  principal:=finser_movil_capture.current_institutional_principal(p_invite->>'actorRef',p_key_id,p_invite->>'caseRef',clock_timestamp());
  IF (principal->>'actorRef'=p_invite->>'actorRef' AND principal->>'fingerprint'=p_fingerprint
    AND principal#>>'{scope,role}'='seller' AND finser_movil_capture.holder_intake_archive_matches(p_invite,principal->'scope')) IS NOT TRUE THEN RETURN NULL; END IF;
  RETURN (principal#>>'{scope,allyId}')::integer;
END $$;
REVOKE ALL ON FUNCTION finser_movil_capture.holder_intake_authorized_ally(jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.holder_intake_authorized_ally(jsonb,text,text) TO finser_movil_holder_intake_writer;

-- A canonical digest over this fixed, scalar-only JSON contract.
CREATE FUNCTION finser_movil_capture.holder_intake_invite_digest(p_invite jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
  SELECT encode(sha256(convert_to('{'||string_agg(to_json(e.key)::text||':'||e.value::text,',' ORDER BY e.key COLLATE "C")||'}','UTF8')),'hex')
  FROM jsonb_each(p_invite) e
$$;
REVOKE ALL ON FUNCTION finser_movil_capture.holder_intake_invite_digest(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.holder_intake_invite_digest(jsonb) TO finser_movil_holder_intake_writer;

CREATE TABLE finser_movil_capture.holder_intake_invitation (
  request_ref text PRIMARY KEY CHECK(request_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  case_ref text UNIQUE NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  scope_ref text NOT NULL CHECK(scope_ref ~ '^MFIN-V-[a-f0-9]{32}$'),
  actor_ref text NOT NULL CHECK(actor_ref ~ '^MFIN-O-[a-f0-9]{32}$'),
  referral_ref text NOT NULL CHECK(referral_ref ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$'),
  ally_id integer NOT NULL CHECK(ally_id>0),
  operator_key_id text NOT NULL CHECK(operator_key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  operator_fingerprint text NOT NULL CHECK(operator_fingerprint ~ '^[a-f0-9]{64}$'),
  invite_receipt_ref text UNIQUE NOT NULL CHECK(invite_receipt_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  token_hash text UNIQUE NOT NULL CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz NOT NULL CHECK(isfinite(issued_at)),
  expires_at timestamptz NOT NULL CHECK(isfinite(expires_at)),
  invite jsonb NOT NULL,
  invite_digest text NOT NULL CHECK(invite_digest ~ '^[a-f0-9]{64}$'),
  UNIQUE(request_ref,case_ref,ally_id),
  CHECK(issued_at<expires_at AND expires_at-issued_at<=interval '20 minutes'),
  CHECK((jsonb_typeof(invite)='object' AND invite_digest=finser_movil_capture.holder_intake_invite_digest(invite)) IS TRUE)
);

CREATE TABLE finser_movil_capture.holder_intake_submission (
  request_ref text PRIMARY KEY,
  case_ref text NOT NULL,
  ally_id integer NOT NULL CHECK(ally_id>0),
  receipt_ref text UNIQUE NOT NULL CHECK(receipt_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  field_count integer NOT NULL CHECK(field_count IN (14,20)),
  received_at timestamptz NOT NULL CHECK(isfinite(received_at)),
  key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  iv text NOT NULL CHECK(iv ~ '^[A-Za-z0-9_-]{16}$'),
  tag text NOT NULL CHECK(tag ~ '^[A-Za-z0-9_-]{21}[AQgw]$'),
  ciphertext text NOT NULL CHECK(length(ciphertext) BETWEEN 2 AND 16384 AND ciphertext ~ '^[A-Za-z0-9_-]+$'
    AND (length(ciphertext)%4=0 OR length(ciphertext)%4=2 AND right(ciphertext,1) ~ '^[AQgw]$'
      OR length(ciphertext)%4=3 AND right(ciphertext,1) ~ '^[AEIMQUYcgkosw048]$')),
  FOREIGN KEY(request_ref,case_ref,ally_id) REFERENCES finser_movil_capture.holder_intake_invitation(request_ref,case_ref,ally_id)
);

CREATE FUNCTION finser_movil_capture.guard_holder_intake_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF ((SELECT count(*) FROM jsonb_object_keys(NEW.invite))=12
    AND NEW.invite->'version'='1'::jsonb AND NEW.invite->>'requestRef'=NEW.request_ref
    AND NEW.invite->>'caseRef'=NEW.case_ref AND NEW.invite->>'scopeRef'=NEW.scope_ref AND NEW.invite->>'actorRef'=NEW.actor_ref
    AND NEW.invite->>'referralRef'=NEW.referral_ref AND NEW.invite->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$'
    AND NEW.invite->>'consentEventRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND NEW.invite->>'archiveRef' ~ '^MFIN-E-[a-f0-9]{32}$'
    AND NEW.invite->>'authorizationDigest' ~ '^[a-f0-9]{64}$' AND NEW.invite->>'archiveSubmissionDigest' ~ '^[a-f0-9]{64}$'
    AND NEW.invite->>'expiresAt'=to_char(NEW.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    AND NEW.issued_at<=clock_timestamp()+interval '2 seconds' AND clock_timestamp()<NEW.expires_at
    AND finser_movil_capture.holder_intake_authorized_ally(NEW.invite,NEW.operator_key_id,NEW.operator_fingerprint)=NEW.ally_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'holder intake invitation not authorized' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION finser_movil_capture.guard_holder_intake_submission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE saved finser_movil_capture.holder_intake_invitation%ROWTYPE;
BEGIN
  SELECT * INTO saved FROM finser_movil_capture.holder_intake_invitation
  WHERE request_ref=NEW.request_ref AND case_ref=NEW.case_ref AND ally_id=NEW.ally_id;
  IF (FOUND AND saved.issued_at<=NEW.received_at AND NEW.received_at<saved.expires_at
    AND NEW.received_at<=clock_timestamp()+interval '2 seconds' AND clock_timestamp()<saved.expires_at
    AND finser_movil_capture.holder_intake_authorized_ally(saved.invite,saved.operator_key_id,saved.operator_fingerprint)=NEW.ally_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'holder intake submission not authorized' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION finser_movil_capture.deny_holder_intake_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN RAISE EXCEPTION 'holder intake is append-only' USING ERRCODE='42501'; END $$;
CREATE TRIGGER holder_intake_invitation_validate BEFORE INSERT ON finser_movil_capture.holder_intake_invitation
  FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_holder_intake_invitation();
CREATE TRIGGER holder_intake_invitation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_capture.holder_intake_invitation
  FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_capture.deny_holder_intake_mutation();
CREATE TRIGGER holder_intake_submission_validate BEFORE INSERT ON finser_movil_capture.holder_intake_submission
  FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_holder_intake_submission();
CREATE TRIGGER holder_intake_submission_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_capture.holder_intake_submission
  FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_capture.deny_holder_intake_mutation();
REVOKE ALL ON FUNCTION finser_movil_capture.guard_holder_intake_invitation(),finser_movil_capture.guard_holder_intake_submission(),finser_movil_capture.deny_holder_intake_mutation() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.guard_holder_intake_invitation(),finser_movil_capture.guard_holder_intake_submission() TO finser_movil_holder_intake_writer;

ALTER TABLE finser_movil_capture.holder_intake_invitation ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.holder_intake_invitation FORCE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.holder_intake_submission ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.holder_intake_submission FORCE ROW LEVEL SECURITY;
CREATE POLICY holder_intake_invitation_scope ON finser_movil_capture.holder_intake_invitation TO finser_movil_holder_intake_writer
  USING (ally_id::text=current_setting('finser_movil_capture.holder_intake_ally_id',true) AND case_ref=current_setting('finser_movil_capture.holder_intake_case_ref',true))
  WITH CHECK (ally_id::text=current_setting('finser_movil_capture.holder_intake_ally_id',true) AND case_ref=current_setting('finser_movil_capture.holder_intake_case_ref',true));
CREATE POLICY holder_intake_submission_scope ON finser_movil_capture.holder_intake_submission TO finser_movil_holder_intake_writer
  USING (ally_id::text=current_setting('finser_movil_capture.holder_intake_ally_id',true) AND case_ref=current_setting('finser_movil_capture.holder_intake_case_ref',true))
  WITH CHECK (ally_id::text=current_setting('finser_movil_capture.holder_intake_ally_id',true) AND case_ref=current_setting('finser_movil_capture.holder_intake_case_ref',true));

REVOKE ALL ON finser_movil_capture.holder_intake_invitation,finser_movil_capture.holder_intake_submission FROM PUBLIC,finser_movil_holder_intake_writer;
GRANT SELECT,INSERT ON finser_movil_capture.holder_intake_invitation TO finser_movil_holder_intake_writer;
-- Only aggregate fields are readable; the protected submission remains ciphertext at rest.
GRANT SELECT(request_ref,case_ref,ally_id,receipt_ref,field_count,received_at),INSERT ON finser_movil_capture.holder_intake_submission TO finser_movil_holder_intake_writer;
