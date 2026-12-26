-- Candidate extension after capture-schema.sql. No deployment or runtime scheduler is activated.
ALTER TABLE finser_movil_capture.callback_outbox ADD CONSTRAINT callback_outbox_scope_key UNIQUE(event_ref,case_ref,ally_id);
CREATE TABLE finser_movil_capture.inbound_nonce (
  channel text NOT NULL CHECK(channel IN ('movil-case-to-finser','finser-assessment-internal')),
  key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  nonce text NOT NULL CHECK(nonce ~ '^[a-f0-9]{32}$'),ally_id bigint NOT NULL CHECK(ally_id>0),
  payload_digest text NOT NULL CHECK(payload_digest ~ '^[a-f0-9]{64}$'),expires_at timestamptz NOT NULL,
  PRIMARY KEY(channel,key_id,nonce)
);
CREATE TABLE finser_movil_capture.callback_delivery (
  event_ref text PRIMARY KEY,case_ref text NOT NULL,ally_id bigint NOT NULL CHECK(ally_id>0),
  payload_digest text NOT NULL CHECK(payload_digest ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK(state IN ('leased','uncertain','delivered','retired')),
  attempt_count integer NOT NULL CHECK(attempt_count>0),lease_ref text,lease_until timestamptz,
  next_attempt_at timestamptz NOT NULL,delivered_at timestamptz,
  FOREIGN KEY(event_ref,case_ref,ally_id) REFERENCES finser_movil_capture.callback_outbox(event_ref,case_ref,ally_id),
  CHECK((state='leased' AND lease_ref ~ '^[a-f0-9]{32}$' AND lease_until IS NOT NULL OR state<>'leased' AND lease_ref IS NULL AND lease_until IS NULL) IS TRUE),
  CHECK((state='delivered')=(delivered_at IS NOT NULL))
);
ALTER TABLE finser_movil_capture.inbound_nonce ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.callback_delivery ENABLE ROW LEVEL SECURITY;
CREATE POLICY ally_scope ON finser_movil_capture.inbound_nonce TO finser_movil_capture_runtime
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
CREATE POLICY ally_scope ON finser_movil_capture.callback_delivery TO finser_movil_capture_runtime
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
REVOKE ALL ON finser_movil_capture.inbound_nonce,finser_movil_capture.callback_delivery FROM PUBLIC,finser_movil_capture_runtime;
GRANT SELECT,INSERT ON finser_movil_capture.inbound_nonce TO finser_movil_capture_runtime;
GRANT SELECT ON finser_movil_capture.callback_delivery TO finser_movil_capture_runtime;

CREATE OR REPLACE FUNCTION finser_movil_capture.guard_delivery_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.event_ref IS DISTINCT FROM NEW.event_ref OR OLD.case_ref IS DISTINCT FROM NEW.case_ref OR OLD.ally_id IS DISTINCT FROM NEW.ally_id OR OLD.payload_digest IS DISTINCT FROM NEW.payload_digest OR OLD.state IN ('delivered','retired') THEN RAISE EXCEPTION 'Entrega inmutable' USING ERRCODE='23514'; END IF;
  IF NEW.state='leased' AND (NEW.attempt_count<>OLD.attempt_count+1 OR (OLD.state='leased' AND OLD.lease_until>CURRENT_TIMESTAMP)) THEN RAISE EXCEPTION 'Arrendamiento de entrega no autorizado' USING ERRCODE='23514'; END IF;
  IF NEW.state<>'leased' AND (OLD.state<>'leased' OR NEW.attempt_count<>OLD.attempt_count) THEN RAISE EXCEPTION 'No hay entrega reservada' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_delivery_change BEFORE UPDATE ON finser_movil_capture.callback_delivery FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_delivery_change();

-- Delivery state changes only via the bounded, scoped functions below. The runtime has no direct delivery UPDATE/INSERT and no outbox UPDATE.
CREATE FUNCTION finser_movil_capture.claim_delivery(p_event text,p_case text,p_ally bigint,p_digest text,p_attempt integer,p_lease text,p_until timestamptz,p_now timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed integer; target_ordinal integer;
BEGIN
  IF p_ally IS DISTINCT FROM NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint OR p_ally<1 OR p_digest !~ '^[a-f0-9]{64}$' OR p_lease !~ '^[a-f0-9]{32}$' OR p_attempt<1 OR p_until<=p_now OR p_until-p_now>interval '5 minutes' THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mfin-callback-claim:'||p_ally::text,0));
  SELECT ordinal INTO target_ordinal FROM finser_movil_capture.callback_outbox WHERE event_ref=p_event AND case_ref=p_case AND ally_id=p_ally;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox earlier LEFT JOIN finser_movil_capture.callback_delivery d ON d.event_ref=earlier.event_ref
    WHERE earlier.ally_id=p_ally AND earlier.case_ref=p_case AND earlier.ordinal<target_ordinal AND d.state IS DISTINCT FROM 'delivered') THEN RETURN false; END IF;
  INSERT INTO finser_movil_capture.callback_delivery AS prior(event_ref,case_ref,ally_id,payload_digest,state,attempt_count,lease_ref,lease_until,next_attempt_at)
    VALUES(p_event,p_case,p_ally,p_digest,'leased',p_attempt,p_lease,p_until,p_now)
    ON CONFLICT(event_ref) DO UPDATE SET state='leased',attempt_count=EXCLUDED.attempt_count,lease_ref=EXCLUDED.lease_ref,lease_until=EXCLUDED.lease_until,next_attempt_at=EXCLUDED.next_attempt_at
    WHERE prior.ally_id=p_ally AND prior.case_ref=p_case AND prior.payload_digest=p_digest AND prior.attempt_count+1=p_attempt AND
      (prior.state='uncertain' AND prior.next_attempt_at<=p_now OR prior.state='leased' AND prior.lease_until<=p_now AND prior.lease_until<=clock_timestamp());
  GET DIAGNOSTICS changed=ROW_COUNT; RETURN changed=1;
END $$;
CREATE FUNCTION finser_movil_capture.confirm_delivery(p_event text,p_ally bigint,p_digest text,p_lease text,p_when timestamptz)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed integer;
BEGIN
  IF p_ally IS DISTINCT FROM NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint OR p_ally<1 THEN RETURN false; END IF;
  UPDATE finser_movil_capture.callback_delivery SET state='delivered',lease_ref=NULL,lease_until=NULL,delivered_at=p_when
    WHERE event_ref=p_event AND ally_id=p_ally AND payload_digest=p_digest AND lease_ref=p_lease AND state='leased' AND p_when>=next_attempt_at;
  GET DIAGNOSTICS changed=ROW_COUNT;RETURN changed=1;
END $$;
CREATE FUNCTION finser_movil_capture.uncertain_delivery(p_event text,p_ally bigint,p_digest text,p_lease text,p_next timestamptz,p_retire boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE changed integer;
BEGIN
  IF p_ally IS DISTINCT FROM NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint OR p_ally<1 THEN RETURN false; END IF;
  UPDATE finser_movil_capture.callback_delivery SET state=CASE WHEN p_retire THEN 'retired' ELSE 'uncertain' END,lease_ref=NULL,lease_until=NULL,next_attempt_at=p_next
    WHERE event_ref=p_event AND ally_id=p_ally AND payload_digest=p_digest AND lease_ref=p_lease AND state='leased' AND p_next>=next_attempt_at;
  GET DIAGNOSTICS changed=ROW_COUNT;RETURN changed=1;
END $$;
REVOKE ALL ON FUNCTION finser_movil_capture.claim_delivery(text,text,bigint,text,integer,text,timestamptz,timestamptz),finser_movil_capture.confirm_delivery(text,bigint,text,text,timestamptz),finser_movil_capture.uncertain_delivery(text,bigint,text,text,timestamptz,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.claim_delivery(text,text,bigint,text,integer,text,timestamptz,timestamptz),finser_movil_capture.confirm_delivery(text,bigint,text,text,timestamptz),finser_movil_capture.uncertain_delivery(text,bigint,text,text,timestamptz,boolean) TO finser_movil_capture_runtime;
