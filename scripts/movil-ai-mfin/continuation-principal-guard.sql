-- Candidate after institutional-principal-schema.sql and preexisting-institutional-schema.sql.
-- The principal owner's scoped visibility is limited to four opaque columns, solely to detect the approved lane.
GRANT SELECT(case_ref,draft_ref,ally_id,proof_source) ON finser_movil_capture.institutional_draft_link,finser_movil_capture.preexisting_assessment_link TO finser_movil_principal_owner;
CREATE POLICY principal_continuation_scope ON finser_movil_capture.institutional_draft_link TO finser_movil_principal_owner
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
CREATE POLICY principal_continuation_scope ON finser_movil_capture.preexisting_assessment_link TO finser_movil_principal_owner
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
GRANT CREATE ON SCHEMA finser_movil_capture TO finser_movil_principal_owner;
CREATE FUNCTION finser_movil_capture.guard_current_continuation_principal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE lane text; n integer; g jsonb; p jsonb;
BEGIN
  SELECT count(*)::integer,min(proof_source) INTO n,lane FROM (
    SELECT proof_source FROM finser_movil_capture.institutional_draft_link WHERE case_ref=NEW.case_ref AND draft_ref=NEW.draft_ref AND ally_id=NEW.ally_id
    UNION ALL SELECT proof_source FROM finser_movil_capture.preexisting_assessment_link WHERE case_ref=NEW.case_ref AND draft_ref=NEW.draft_ref AND ally_id=NEW.ally_id
  ) source;
  IF n<>1 THEN RAISE EXCEPTION 'continuation principal lane unavailable' USING ERRCODE='23514'; END IF;
  IF lane='fixture' THEN RETURN NEW; END IF;
  g:=NEW.data->'grant';
  IF (lane='institutional-verified' AND g->>'actorRef' ~ '^MFIN-O-[a-f0-9]{32}$' AND g->>'operatorKeyId' ~ '^[A-Za-z0-9_-]{1,64}$' AND g->>'operatorKeyFingerprint' ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'continuation principal unavailable' USING ERRCODE='23514';
  END IF;
  -- Acquires the principal authority's shared transaction advisory lock. Revocation uses the exclusive same lock.
  p:=finser_movil_capture.current_institutional_principal(g->>'actorRef',g->>'operatorKeyId',NEW.case_ref,clock_timestamp());
  IF (p IS NOT NULL AND p->>'actorRef'=g->>'actorRef' AND p->>'fingerprint'=g->>'operatorKeyFingerprint' AND p->'scope'=g->'scope' AND (p->>'validUntil')::timestamptz>=NEW.expires_at) IS NOT TRUE THEN
    RAISE EXCEPTION 'continuation principal unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_current_continuation_principal BEFORE INSERT OR UPDATE ON finser_movil_capture.draft_continuation FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_current_continuation_principal();
ALTER FUNCTION finser_movil_capture.guard_current_continuation_principal() OWNER TO finser_movil_principal_owner;
REVOKE CREATE ON SCHEMA finser_movil_capture FROM finser_movil_principal_owner;
REVOKE ALL ON FUNCTION finser_movil_capture.guard_current_continuation_principal() FROM PUBLIC;
