-- Candidate only. Run in an authorized disposable database first. Do not apply to FINSER production.
-- Install as a separate trusted migration owner. Runtime must use a non-owner, non-BYPASSRLS principal.
CREATE SCHEMA IF NOT EXISTS finser_movil_capture;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='finser_movil_capture_runtime') THEN
  CREATE ROLE finser_movil_capture_runtime NOLOGIN;
END IF; END $$;
REVOKE ALL ON SCHEMA finser_movil_capture FROM PUBLIC;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_capture_runtime;

CREATE OR REPLACE FUNCTION finser_movil_capture.exact_keys(value jsonb,keys text[]) RETURNS boolean LANGUAGE SQL IMMUTABLE AS $$
  SELECT (jsonb_typeof(value)='object' AND value ?& keys AND value-keys='{}'::jsonb) IS TRUE
$$;
CREATE OR REPLACE FUNCTION finser_movil_capture.valid_consent(value jsonb) RETURNS boolean LANGUAGE SQL IMMUTABLE AS $$
  SELECT (finser_movil_capture.exact_keys(value,ARRAY['eventRef','caseRef','consentRef','consentVersion','decision','occurredAt','actDigest','authorizationDigest'])
    AND value->>'eventRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND value->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND value->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$'
    AND value->>'consentVersion'='risk-finser-v1' AND value->>'decision' IN ('granted','denied')
    AND value->>'occurredAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'
    AND value->>'actDigest' ~ '^[a-f0-9]{64}$' AND value->>'authorizationDigest' ~ '^[a-f0-9]{64}$') IS TRUE
$$;
CREATE OR REPLACE FUNCTION finser_movil_capture.valid_callback(kind text,value jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE offer jsonb; conditions jsonb;
BEGIN
  IF NOT (jsonb_typeof(value)='object' AND value->>'eventRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND value->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$'
    AND value->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$' AND value->>'formRef' ~ '^MFIN-F-[a-f0-9]{32}$'
    AND value->>'occurredAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$') IS TRUE THEN RETURN false; END IF;
  IF kind='form' THEN RETURN (finser_movil_capture.exact_keys(value,ARRAY['eventRef','caseRef','consentRef','formRef','occurredAt','expiresAt','deliveryRef','deliveryStatus'])
    AND value->>'deliveryRef' ~ '^MFIN-D-[a-f0-9]{32}$' AND value->>'deliveryStatus' IN ('accepted','delivered') AND value->>'expiresAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$') IS TRUE; END IF;
  IF kind='consumption' THEN RETURN (finser_movil_capture.exact_keys(value,ARRAY['eventRef','caseRef','consentRef','formRef','expedientRef','occurredAt','evidenceDigest'])
    AND value->>'expedientRef' ~ '^MFIN-X-[a-f0-9]{32}$' AND value->>'evidenceDigest' ~ '^[a-f0-9]{64}$') IS TRUE; END IF;
  IF kind<>'result' OR NOT finser_movil_capture.exact_keys(value,ARRAY['eventRef','caseRef','consentRef','formRef','expedientRef','resultRef','status','occurredAt','expiresAt','evidenceDigest','offer','conditions']) OR NOT (value->>'resultRef' ~ '^MFIN-R-[a-f0-9]{32}$' AND value->>'status' IN ('pending','eligible','not-eligible','technical-failure') AND value->>'evidenceDigest' ~ '^[a-f0-9]{64}$'
    AND (value->>'expedientRef' ~ '^MFIN-X-[a-f0-9]{32}$' OR (value->>'status'='technical-failure' AND value->'expedientRef'='null'::jsonb))) IS TRUE THEN RETURN false; END IF;
  IF value->>'status'='eligible' THEN
    conditions:=value->'conditions'; offer:=value->'offer';
    IF NOT(finser_movil_capture.exact_keys(conditions,ARRAY['platform','policyRevision','minDownPaymentBps','maxPrincipal','maxInstallments','maxInstallment','configurationDigest','expiresAt'])
      AND conditions->>'platform' IN ('ANDROID','IPHONE') AND conditions->>'policyRevision' ~ '^MFIN-P-[a-f0-9]{32}$' AND conditions->>'configurationDigest' ~ '^[a-f0-9]{64}$'
      AND conditions->'expiresAt'=value->'expiresAt' AND jsonb_typeof(conditions->'minDownPaymentBps')='number' AND jsonb_typeof(conditions->'maxPrincipal')='number'
      AND jsonb_typeof(conditions->'maxInstallments')='number' AND jsonb_typeof(conditions->'maxInstallment')='number') IS TRUE THEN RETURN false; END IF;
    IF offer<>'null'::jsonb AND NOT(finser_movil_capture.exact_keys(offer,ARRAY['offerRef','deviceReference','commercialValue','downPayment','paymentFrequency','installments','installmentValue','lastInstallmentValue','totalWithInitial','currency','verifiedAt','expiresAt','evidenceDigest'])
      AND offer->>'offerRef' ~ '^MFIN-Q-[a-f0-9]{32}$' AND offer->>'deviceReference' ~ '^[[:alpha:]0-9 +()./-]{2,80}$' AND offer->>'deviceReference' !~ '[0-9]{7,}' AND offer->>'paymentFrequency'='QUINCENAL' AND offer->>'currency'='COP' AND offer->>'evidenceDigest' ~ '^[a-f0-9]{64}$'
      AND jsonb_typeof(offer->'commercialValue')='number' AND jsonb_typeof(offer->'downPayment')='number' AND jsonb_typeof(offer->'installments')='number' AND jsonb_typeof(offer->'installmentValue')='number' AND jsonb_typeof(offer->'lastInstallmentValue')='number' AND jsonb_typeof(offer->'totalWithInitial')='number'
      AND offer->>'verifiedAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' AND offer->>'expiresAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$') IS TRUE THEN RETURN false; END IF;
    RETURN value->>'expiresAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$';
  END IF;
  RETURN (value->'offer'='null'::jsonb AND value->'conditions'='null'::jsonb AND
    (value->>'status'='not-eligible' AND value->>'expiresAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$' OR value->>'status' IN ('pending','technical-failure') AND value->'expiresAt'='null'::jsonb)) IS TRUE;
END $$;

CREATE TABLE finser_movil_capture.capture_case (
  case_ref text PRIMARY KEY CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  ally_id bigint NOT NULL CHECK(ally_id>0),
  token_hash text UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz,
  state text NOT NULL CHECK(state IN ('awaiting-capture','captured','denied','revoked')),
  data jsonb NOT NULL,
  UNIQUE(case_ref,ally_id),
  CHECK(finser_movil_capture.exact_keys(data,ARRAY['caseRef','grant','lastConsentEvent','formRef','tokenHash','expiresAt','state','formReceipt','consumption','capturedPlatform','latestResult','callbackOrdinal'])),
  CHECK((finser_movil_capture.exact_keys(data->'grant',ARRAY['event','scope','validUntil']) AND finser_movil_capture.valid_consent(data#>'{grant,event}') AND finser_movil_capture.valid_consent(data->'lastConsentEvent') AND data#>>'{grant,validUntil}' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$') IS TRUE),
  CHECK(finser_movil_capture.exact_keys(data#>'{grant,scope}',ARRAY['allyId','sedeId','userId','sellerId','role']) AND (data#>>'{grant,scope,allyId}')::bigint=ally_id
    AND jsonb_typeof(data#>'{grant,scope,allyId}')='number' AND jsonb_typeof(data#>'{grant,scope,sedeId}')='number' AND jsonb_typeof(data#>'{grant,scope,userId}')='number'
    AND (data#>>'{grant,scope,sedeId}')::bigint>0 AND (data#>>'{grant,scope,userId}')::bigint>0 AND data#>>'{grant,scope,role}' IN ('seller','administrator')
    AND ((jsonb_typeof(data#>'{grant,scope,sellerId}')='number' AND (data#>>'{grant,scope,sellerId}')::bigint>0) OR (data#>>'{grant,scope,role}'='administrator' AND data#>'{grant,scope,sellerId}'='null'::jsonb))),
  CHECK(data->>'caseRef'=case_ref AND data#>>'{grant,event,caseRef}'=case_ref AND data#>>'{lastConsentEvent,caseRef}'=case_ref AND data->>'state'=state AND token_hash IS NOT DISTINCT FROM data->>'tokenHash' AND expires_at IS NOT DISTINCT FROM (data->>'expiresAt')::timestamptz),
  CHECK((state='awaiting-capture' AND token_hash IS NOT NULL AND expires_at IS NOT NULL AND data#>>'{lastConsentEvent,decision}'='granted' OR state<>'awaiting-capture' AND token_hash IS NULL) IS TRUE),
  CHECK(data->'formRef'='null'::jsonb OR data->>'formRef' ~ '^MFIN-F-[a-f0-9]{32}$'),
  CHECK(data->'capturedPlatform'='null'::jsonb OR data->>'capturedPlatform' IN ('ANDROID','IPHONE')),
  CHECK(data->'formReceipt'='null'::jsonb OR finser_movil_capture.valid_callback('form',data->'formReceipt')),
  CHECK(data->'consumption'='null'::jsonb OR finser_movil_capture.valid_callback('consumption',data->'consumption')),
  CHECK(data->'latestResult'='null'::jsonb OR finser_movil_capture.valid_callback('result',data->'latestResult')),
  CHECK(jsonb_typeof(data->'callbackOrdinal')='number' AND (data->>'callbackOrdinal')::integer>=0),
  CHECK(octet_length(data::text)<=20000)
);
CREATE TABLE finser_movil_capture.consent_event (
  event_ref text PRIMARY KEY CHECK(event_ref ~ '^MFIN-E-[a-f0-9]{32}$'),case_ref text NOT NULL,ally_id bigint NOT NULL,
  data jsonb NOT NULL CHECK(finser_movil_capture.valid_consent(data)),
  CHECK(data->>'eventRef'=event_ref AND data->>'caseRef'=case_ref),
  FOREIGN KEY(case_ref,ally_id) REFERENCES finser_movil_capture.capture_case(case_ref,ally_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE finser_movil_capture.identity_vault (
  case_ref text PRIMARY KEY,ally_id bigint NOT NULL,expires_at timestamptz NOT NULL,envelope jsonb NOT NULL,
  FOREIGN KEY(case_ref,ally_id) REFERENCES finser_movil_capture.capture_case(case_ref,ally_id),
  CHECK(finser_movil_capture.exact_keys(envelope,ARRAY['algorithm','keyId','nonce','tag','ciphertext','expiresAt']) AND envelope->>'algorithm'='AES-256-GCM'
    AND envelope->>'keyId' ~ '^[A-Za-z0-9._-]{1,32}$' AND envelope->>'nonce' ~ '^[A-Za-z0-9+/]{16}$' AND envelope->>'tag' ~ '^[A-Za-z0-9+/]{22}==$'
    AND envelope->>'ciphertext' ~ '^[A-Za-z0-9+/]+={0,2}$' AND length(envelope->>'ciphertext')<=1400 AND expires_at=(envelope->>'expiresAt')::timestamptz)
);
CREATE TABLE finser_movil_capture.callback_outbox (
  event_ref text PRIMARY KEY,case_ref text NOT NULL,ally_id bigint NOT NULL,ordinal integer NOT NULL CHECK(ordinal>0),kind text NOT NULL CHECK(kind IN ('form','consumption','result')),payload jsonb NOT NULL,
  FOREIGN KEY(case_ref,ally_id) REFERENCES finser_movil_capture.capture_case(case_ref,ally_id),UNIQUE(case_ref,ordinal),
  CHECK(event_ref=payload->>'eventRef' AND case_ref=payload->>'caseRef' AND finser_movil_capture.valid_callback(kind,payload))
);
CREATE UNIQUE INDEX finser_movil_result_ref_unique ON finser_movil_capture.callback_outbox ((payload->>'resultRef')) WHERE kind='result';
CREATE UNIQUE INDEX finser_movil_one_form_callback ON finser_movil_capture.callback_outbox(case_ref) WHERE kind='form';
CREATE UNIQUE INDEX finser_movil_one_consumption_callback ON finser_movil_capture.callback_outbox(case_ref) WHERE kind='consumption';

-- Row security is activated for the dedicated runtime role. The migration owner is trusted only to implement the narrow token-scope lookup below.
DO $$ DECLARE tbl text; BEGIN FOREACH tbl IN ARRAY ARRAY['capture_case','consent_event','identity_vault','callback_outbox'] LOOP
  EXECUTE format('ALTER TABLE finser_movil_capture.%I ENABLE ROW LEVEL SECURITY',tbl);
  EXECUTE format('CREATE POLICY ally_scope ON finser_movil_capture.%I TO finser_movil_capture_runtime USING (ally_id = NULLIF(current_setting(''finser_movil_capture.ally_id'',true),'''')::bigint) WITH CHECK (ally_id = NULLIF(current_setting(''finser_movil_capture.ally_id'',true),'''')::bigint)',tbl);
  EXECUTE format('REVOKE ALL ON finser_movil_capture.%I FROM PUBLIC,finser_movil_capture_runtime',tbl);
END LOOP; END $$;
GRANT SELECT,INSERT,UPDATE ON finser_movil_capture.capture_case TO finser_movil_capture_runtime;
GRANT SELECT,INSERT ON finser_movil_capture.consent_event,finser_movil_capture.callback_outbox TO finser_movil_capture_runtime;
GRANT SELECT,INSERT,DELETE ON finser_movil_capture.identity_vault TO finser_movil_capture_runtime;

-- Return only ally scope from a high entropy token digest; never expose the row, identity or token.
CREATE FUNCTION finser_movil_capture.scope_for_token(digest text) RETURNS bigint LANGUAGE SQL SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT ally_id FROM finser_movil_capture.capture_case WHERE digest ~ '^[a-f0-9]{64}$' AND token_hash=digest AND state='awaiting-capture' AND expires_at>clock_timestamp()
$$;
REVOKE ALL ON FUNCTION finser_movil_capture.scope_for_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.scope_for_token(text) TO finser_movil_capture_runtime;

CREATE OR REPLACE FUNCTION finser_movil_capture.guard_case_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.case_ref<>OLD.case_ref OR NEW.ally_id<>OLD.ally_id OR NEW.data->'grant' IS DISTINCT FROM OLD.data->'grant' OR NEW.data->'formRef' IS DISTINCT FROM OLD.data->'formRef' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR
    (NEW.token_hash IS NOT NULL AND NEW.token_hash IS DISTINCT FROM OLD.token_hash) OR OLD.state IN ('denied','revoked') OR OLD.state='captured' AND NEW.state NOT IN ('captured','revoked') OR OLD.state='awaiting-capture' AND NEW.state NOT IN ('awaiting-capture','captured','revoked') OR
    OLD.data->'formReceipt'<>'null'::jsonb AND NEW.data->'formReceipt' IS DISTINCT FROM OLD.data->'formReceipt' OR OLD.data->'consumption'<>'null'::jsonb AND NEW.data->'consumption' IS DISTINCT FROM OLD.data->'consumption' OR
    OLD.data->'capturedPlatform'<>'null'::jsonb AND NEW.data->'capturedPlatform' IS DISTINCT FROM OLD.data->'capturedPlatform' OR
    OLD.data#>>'{latestResult,status}' IN ('eligible','not-eligible') AND NEW.data->'latestResult' IS DISTINCT FROM OLD.data->'latestResult' OR
    (NEW.data->>'callbackOrdinal')::integer<(OLD.data->>'callbackOrdinal')::integer OR
    NEW.data->'lastConsentEvent' IS DISTINCT FROM OLD.data->'lastConsentEvent' AND (NEW.state<>'revoked' OR NEW.data#>>'{lastConsentEvent,decision}'<>'denied' OR (NEW.data#>>'{lastConsentEvent,occurredAt}')::timestamptz<=(OLD.data#>>'{lastConsentEvent,occurredAt}')::timestamptz) THEN RAISE EXCEPTION 'Cambio de captura no autorizado' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_case_change BEFORE UPDATE ON finser_movil_capture.capture_case FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_case_change();

CREATE OR REPLACE FUNCTION finser_movil_capture.require_complete_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE present record; callback_count integer; last_ordinal integer;
BEGIN
  SELECT state,data INTO present FROM finser_movil_capture.capture_case WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id;
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.consent_event WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND data=present.data#>'{grant,event}') OR
    NOT EXISTS(SELECT 1 FROM finser_movil_capture.consent_event WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND data=present.data->'lastConsentEvent') THEN
    RAISE EXCEPTION 'El caso requiere sus recibos de consentimiento' USING ERRCODE='23514'; END IF;
  SELECT count(*)::integer,COALESCE(max(ordinal),0) INTO callback_count,last_ordinal FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id;
  IF callback_count<>(present.data->>'callbackOrdinal')::integer OR last_ordinal<>callback_count OR
    present.data->'formReceipt'<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND kind='form' AND payload=present.data->'formReceipt') OR
    present.data->'consumption'<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND kind='consumption' AND payload=present.data->'consumption') OR
    present.data->'latestResult'<>'null'::jsonb AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND kind='result' AND payload=present.data->'latestResult') THEN
    RAISE EXCEPTION 'Los recibos no corresponden al estado persistido' USING ERRCODE='23514'; END IF;
  IF present.state='captured' AND (NOT EXISTS(SELECT 1 FROM finser_movil_capture.identity_vault WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id) OR
    NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND kind='consumption') OR
    NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id AND kind='result' AND payload->>'status'='pending')) THEN
    RAISE EXCEPTION 'La captura requiere expediente cifrado, consumo y recibo pendiente' USING ERRCODE='23514';
  END IF;
  IF present.state IN ('revoked','denied') AND EXISTS(SELECT 1 FROM finser_movil_capture.identity_vault WHERE case_ref=NEW.case_ref AND ally_id=NEW.ally_id) THEN RAISE EXCEPTION 'La captura revocada no conserva identidad previa a evaluación' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER require_complete_capture AFTER INSERT OR UPDATE ON finser_movil_capture.capture_case DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.require_complete_capture();
