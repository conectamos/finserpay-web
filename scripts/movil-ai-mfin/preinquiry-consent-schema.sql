-- Candidato aislado. Instalar exclusivamente mediante revisión y migración autorizadas.
CREATE SCHEMA IF NOT EXISTS finser_preinquiry;
REVOKE ALL ON SCHEMA finser_preinquiry FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='finser_mfin_preinquiry_writer') THEN
    CREATE ROLE finser_mfin_preinquiry_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='finser_mfin_preinquiry_dispatcher') THEN
    CREATE ROLE finser_mfin_preinquiry_dispatcher NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;

CREATE TABLE finser_preinquiry.holder_decision (
  ally_id bigint NOT NULL CHECK (ally_id>0),
  consent_ref text NOT NULL CHECK (consent_ref ~ '^MFIN-C-[a-f0-9]{32}$'),
  event_ref text NOT NULL CHECK (event_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  revision integer NOT NULL CHECK (revision IN (1,2)),
  decision text NOT NULL CHECK (decision IN ('granted','denied','revoked')),
  scope_digest text NOT NULL CHECK (scope_digest ~ '^[a-f0-9]{64}$'),
  receipt_digest text NOT NULL CHECK (receipt_digest ~ '^[a-f0-9]{64}$'),
  envelope jsonb NOT NULL,
  occurred_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (ally_id,consent_ref,revision),
  UNIQUE (ally_id,event_ref),
  UNIQUE (ally_id,receipt_digest),
  CHECK ((revision=1 AND decision IN ('granted','denied')) OR (revision=2 AND decision='revoked')),
  CHECK (occurred_at<=verified_at AND verified_at<=received_at AND received_at<expires_at),
  CHECK ((envelope#>>'{payload,consentRef}'=consent_ref AND envelope#>>'{payload,eventRef}'=event_ref AND envelope#>>'{payload,decision}'=decision
    AND envelope#>>'{payload,scope,allyId}'=ally_id::text AND envelope#>>'{payload,revision}'=revision::text
    AND envelope#>>'{payload,act,version}'='risk-finser-v1' AND envelope#>>'{payload,act,purpose}'='evaluate-financial-risk'
    AND envelope#>>'{payload,source}'='institutional-verified'
    AND envelope#>>'{payload,actDigest}'='f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7') IS TRUE)
);

CREATE TABLE finser_preinquiry.inquiry_dispatch (
  ally_id bigint NOT NULL CHECK (ally_id>0),
  consent_ref text NOT NULL CHECK (consent_ref ~ '^MFIN-C-[a-f0-9]{32}$'),
  assessment_id uuid NOT NULL UNIQUE,
  correlation_id uuid NOT NULL UNIQUE,
  consent_digest text NOT NULL CHECK (consent_digest ~ '^[a-f0-9]{64}$'),
  official_binding_digest text NOT NULL CHECK (official_binding_digest ~ '^[a-f0-9]{64}$'),
  marked_at timestamptz NOT NULL,
  PRIMARY KEY (ally_id,consent_ref),
  FOREIGN KEY (ally_id,consent_digest) REFERENCES finser_preinquiry.holder_decision (ally_id,receipt_digest)
);

CREATE FUNCTION finser_preinquiry.immutable_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'El historial de autorizaciones es inmutable'; END $$;
CREATE TRIGGER holder_decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_preinquiry.holder_decision FOR EACH STATEMENT EXECUTE FUNCTION finser_preinquiry.immutable_event();
CREATE TRIGGER inquiry_dispatch_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_preinquiry.inquiry_dispatch FOR EACH STATEMENT EXECUTE FUNCTION finser_preinquiry.immutable_event();

CREATE FUNCTION finser_preinquiry.lock_consent(p_ally bigint,p_consent text) RETURNS void LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('finser-preinquiry-v1:'||p_ally::text||':'||p_consent,0));
$$;

CREATE FUNCTION finser_preinquiry.guard_holder_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior finser_preinquiry.holder_decision%ROWTYPE;
BEGIN
  PERFORM finser_preinquiry.lock_consent(NEW.ally_id,NEW.consent_ref);
  SELECT * INTO prior FROM finser_preinquiry.holder_decision WHERE ally_id=NEW.ally_id AND consent_ref=NEW.consent_ref ORDER BY revision DESC LIMIT 1;
  IF NEW.received_at>clock_timestamp() THEN RAISE EXCEPTION 'Fecha de recepción futura'; END IF;
  IF NEW.revision=1 AND FOUND THEN RAISE EXCEPTION 'Decisión inicial existente'; END IF;
  IF NEW.revision=2 AND (NOT FOUND OR prior.revision<>1 OR prior.decision<>'granted' OR prior.scope_digest<>NEW.scope_digest OR NEW.occurred_at<prior.occurred_at OR prior.received_at>NEW.received_at) THEN
    RAISE EXCEPTION 'Revocación sin antecedente verificable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER before_holder_decision BEFORE INSERT ON finser_preinquiry.holder_decision FOR EACH ROW EXECUTE FUNCTION finser_preinquiry.guard_holder_decision();

CREATE FUNCTION finser_preinquiry.guard_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE chosen finser_preinquiry.holder_decision%ROWTYPE;
BEGIN
  PERFORM finser_preinquiry.lock_consent(NEW.ally_id,NEW.consent_ref);
  SELECT * INTO chosen FROM finser_preinquiry.holder_decision WHERE ally_id=NEW.ally_id AND consent_ref=NEW.consent_ref ORDER BY revision DESC LIMIT 1;
  IF NOT FOUND OR chosen.decision<>'granted' OR chosen.receipt_digest<>NEW.consent_digest OR chosen.received_at>NEW.marked_at OR
    NEW.marked_at>=chosen.expires_at OR NEW.marked_at>clock_timestamp() OR clock_timestamp()>=chosen.expires_at THEN
      RAISE EXCEPTION 'La consulta requiere autorización vigente y archivada';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER before_inquiry_dispatch BEFORE INSERT ON finser_preinquiry.inquiry_dispatch FOR EACH ROW EXECUTE FUNCTION finser_preinquiry.guard_dispatch();

ALTER TABLE finser_preinquiry.holder_decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_preinquiry.holder_decision FORCE ROW LEVEL SECURITY;
ALTER TABLE finser_preinquiry.inquiry_dispatch ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_preinquiry.inquiry_dispatch FORCE ROW LEVEL SECURITY;
CREATE POLICY holder_decision_scope ON finser_preinquiry.holder_decision TO finser_mfin_preinquiry_writer,finser_mfin_preinquiry_dispatcher
 USING (ally_id=NULLIF(current_setting('finser_preinquiry.ally_id',true),'')::bigint)
 WITH CHECK (ally_id=NULLIF(current_setting('finser_preinquiry.ally_id',true),'')::bigint);
CREATE POLICY inquiry_dispatch_scope ON finser_preinquiry.inquiry_dispatch TO finser_mfin_preinquiry_dispatcher
 USING (ally_id=NULLIF(current_setting('finser_preinquiry.ally_id',true),'')::bigint)
 WITH CHECK (ally_id=NULLIF(current_setting('finser_preinquiry.ally_id',true),'')::bigint);
REVOKE ALL ON ALL TABLES IN SCHEMA finser_preinquiry FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA finser_preinquiry FROM PUBLIC;
GRANT USAGE ON SCHEMA finser_preinquiry TO finser_mfin_preinquiry_writer,finser_mfin_preinquiry_dispatcher;
GRANT SELECT,INSERT ON finser_preinquiry.holder_decision TO finser_mfin_preinquiry_writer;
GRANT SELECT ON finser_preinquiry.holder_decision TO finser_mfin_preinquiry_dispatcher;
GRANT SELECT,INSERT ON finser_preinquiry.inquiry_dispatch TO finser_mfin_preinquiry_dispatcher;
GRANT EXECUTE ON FUNCTION finser_preinquiry.lock_consent(bigint,text) TO finser_mfin_preinquiry_writer,finser_mfin_preinquiry_dispatcher;
