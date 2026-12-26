-- Candidato aislado. Requiere aprobación del propietario de los objetos FINSER y de la autoridad institucional.
-- Los identificadores internos y el payload protegido permanecen exclusivamente en FINSER PAY.
CREATE SCHEMA IF NOT EXISTS finser_movil_capture;
CREATE TABLE finser_movil_capture.draft_continuation (
  continuation_ref text PRIMARY KEY CHECK (continuation_ref ~ '^MFIN-N-[a-f0-9]{32}$'),
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  draft_ref text NOT NULL CHECK(draft_ref ~ '^MFIN-B-[a-f0-9]{32}$'),
  request_ref text NOT NULL UNIQUE CHECK(request_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  ally_id integer NOT NULL CHECK(ally_id>0),
  grant_revision text NOT NULL CHECK(grant_revision ~ '^[a-f0-9]{64}$'),
  token_hash text UNIQUE CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL CHECK(state IN ('reserved','issued','uncertain','consumed')),
  expires_at timestamptz NOT NULL,
  data jsonb NOT NULL,
  UNIQUE(case_ref,draft_ref,grant_revision),
  CHECK(jsonb_typeof(data)='object' AND data->>'continuationRef'=continuation_ref AND data->>'state'=state
    AND data->'request'->>'caseRef'=case_ref AND data->'request'->>'draftRef'=draft_ref AND data->'request'->>'requestRef'=request_ref AND data->'request'->>'continuationRef'=continuation_ref
    AND data->'grant'->>'grantRevision'=grant_revision AND (data->'grant'->'scope'->>'allyId')::int=ally_id),
  CHECK((state='consumed')=(token_hash IS NULL)),
  CHECK(data->>'tokenHash' IS NOT DISTINCT FROM token_hash)
);
CREATE UNIQUE INDEX continuation_one_pending ON finser_movil_capture.draft_continuation(case_ref,draft_ref) WHERE state IN ('reserved','issued','uncertain');
ALTER TABLE finser_movil_capture.draft_continuation ENABLE ROW LEVEL SECURITY;
-- The definer of the token resolver is the controlled migration owner; the application role is never an owner or BYPASSRLS.
CREATE POLICY continuation_ally_scope ON finser_movil_capture.draft_continuation
  USING (ally_id::text=current_setting('finser_movil_capture.ally_id',true))
  WITH CHECK (ally_id::text=current_setting('finser_movil_capture.ally_id',true));

CREATE FUNCTION finser_movil_capture.guard_continuation_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.continuation_ref,NEW.case_ref,NEW.draft_ref,NEW.request_ref,NEW.ally_id,NEW.grant_revision,NEW.expires_at)
    IS DISTINCT FROM (OLD.continuation_ref,OLD.case_ref,OLD.draft_ref,OLD.request_ref,OLD.ally_id,OLD.grant_revision,OLD.expires_at)
    OR (NEW.data - ARRAY['tokenHash','state','delivery','receipt']) IS DISTINCT FROM (OLD.data - ARRAY['tokenHash','state','delivery','receipt']) THEN
    RAISE EXCEPTION 'continuation immutable';
  END IF;
  IF NOT((OLD.state='reserved' AND NEW.state IN ('issued','uncertain') AND NEW.token_hash=OLD.token_hash
       AND NEW.data->'receipt'='null'::jsonb AND (NEW.state='issued')=(NEW.data->'delivery'<>'null'::jsonb))
    OR (OLD.state='issued' AND NEW.state='consumed' AND NEW.token_hash IS NULL
       AND NEW.data->'delivery'=OLD.data->'delivery' AND NEW.data->'receipt'<>'null'::jsonb)) THEN
    RAISE EXCEPTION 'continuation invalid transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER continuation_history_guard BEFORE UPDATE ON finser_movil_capture.draft_continuation
  FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_continuation_update();

-- Read-only resolution of the high-entropy token digest. Do not grant table-wide access to the public endpoint.
CREATE FUNCTION finser_movil_capture.scope_for_continuation_token(digest text) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT ally_id FROM finser_movil_capture.draft_continuation
  WHERE digest ~ '^[a-f0-9]{64}$' AND token_hash=digest AND state='issued' AND expires_at>clock_timestamp()
$$;

-- Current draft and assessment must be the pre-existing, approved, unconsumed records under the same seller/site/ally.
-- Only the trusted FINSER service may read the locked payload for its official validation; never an external response.
CREATE FUNCTION finser_movil_capture.lock_continuation_draft(continuation text)
RETURNS TABLE(updated_at timestamptz,payload jsonb) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v finser_movil_capture.draft_continuation%ROWTYPE; g jsonb;
BEGIN
  SELECT * INTO v FROM finser_movil_capture.draft_continuation WHERE continuation_ref=continuation
    AND ally_id::text=current_setting('finser_movil_capture.ally_id',true) AND state='issued' AND expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  g:=v.data->'grant';
  RETURN QUERY SELECT b."updatedAt", b."payload" FROM public."CreditoBorrador" b
    JOIN public."DataCreditoAssessment" a ON a.id=b."dataCreditoAssessmentId"
  WHERE b.id=(g->>'draftId')::int AND a.id=(g->>'assessmentId')::uuid
    AND b."usuarioId"=(g->'scope'->>'userId')::int AND b."vendedorId"=(g->'scope'->>'sellerId')::int AND b."sedeId"=(g->'scope'->>'sedeId')::int
    AND a."aliadoId"=v.ally_id AND a."userId"=b."usuarioId" AND a."sellerId"=b."vendedorId" AND a."sedeId"=b."sedeId"
    AND b."estado"='ABIERTO' AND b."currentStep"=1 AND b."identitySigningReachedAt" IS NULL AND b."withdrawalRequestedAt" IS NULL
    AND b."creditoId" IS NULL AND b."closedAt" IS NULL AND b."expiresAt">clock_timestamp()
    AND b."plataforma"=g->>'platform' AND a.platform=g->>'platform' AND a.status='APROBADO' AND a."consumedAt" IS NULL AND a."expiresAt">clock_timestamp()
    AND COALESCE(b."payload"->>'dataCreditoAssessmentId',a.id::text)=a.id::text
    AND jsonb_typeof(b."payload")='object' FOR UPDATE OF b,a;
END $$;

-- Only a previously locked, still-missing allowlisted patch can update the original step-1 draft.
-- Official FINSER client validations, current holder/operator evidence and scope are checked by the server before invoking this function.
CREATE FUNCTION finser_movil_capture.apply_continuation_patch(continuation text,digest text,observed timestamptz,patch jsonb,receipt jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE v finser_movil_capture.draft_continuation%ROWTYPE; locked record; f text; patch_keys text[]; expected_keys text[]; g jsonb; phone text;
BEGIN
  SELECT * INTO v FROM finser_movil_capture.draft_continuation WHERE continuation_ref=continuation AND token_hash=digest
    AND ally_id::text=current_setting('finser_movil_capture.ally_id',true) AND state='issued' AND expires_at>clock_timestamp() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT * INTO locked FROM finser_movil_capture.lock_continuation_draft(continuation);
  IF NOT FOUND OR date_trunc('milliseconds',locked.updated_at)<>observed OR jsonb_typeof(patch)<>'object' OR jsonb_typeof(receipt)<>'object' THEN RETURN false; END IF;
  SELECT array_agg(k ORDER BY k) INTO patch_keys FROM jsonb_object_keys(patch) k;
  SELECT array_agg(k ORDER BY k) INTO expected_keys FROM jsonb_array_elements_text(v.data->'fields') k;
  IF patch_keys IS NULL OR patch_keys IS DISTINCT FROM expected_keys OR receipt->'completedFields' IS DISTINCT FROM v.data->'fields' THEN RETURN false; END IF;
  g:=v.data->'grant';
  FOREACH f IN ARRAY patch_keys LOOP
    IF f NOT IN ('clienteFechaExpedicion','clienteFechaNacimiento','clienteTelefono','clienteCorreo','clienteDepartamento','clienteCiudad','clienteGenero','clienteEstadoCivil','clienteEstrato','clienteDireccion','referenciaFamiliar1Nombre','referenciaFamiliar1Parentesco','referenciaFamiliar1Telefono','referenciaFamiliar2Nombre','referenciaFamiliar2Parentesco','referenciaFamiliar2Telefono')
      OR (f LIKE 'referenciaFamiliar%' AND g->>'thirdPartyReferencesAuthorized'<>'true') OR jsonb_typeof(patch->f)<>'string'
      OR length(patch->>f)<1 OR length(patch->>f)>220 OR NOT (locked.payload->f IS NULL OR locked.payload->f='null'::jsonb OR locked.payload->>f='') THEN RETURN false; END IF;
    IF f IN ('clienteFechaExpedicion','clienteFechaNacimiento') AND patch->>f !~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN false; END IF;
    IF f IN ('clienteTelefono','referenciaFamiliar1Telefono','referenciaFamiliar2Telefono') AND patch->>f !~ '^\d{10}$' THEN RETURN false; END IF;
  END LOOP;
  IF jsonb_typeof(receipt->'remainingFieldCount')<>'number' OR jsonb_typeof(receipt->'clientDataComplete')<>'boolean'
    OR (receipt->>'remainingFieldCount')::int NOT BETWEEN 0 AND 20 OR ((receipt->>'remainingFieldCount')::int=0)<>(receipt->>'clientDataComplete')::boolean
    OR receipt->>'caseRef' IS DISTINCT FROM v.case_ref OR receipt->>'draftRef' IS DISTINCT FROM v.draft_ref OR receipt->>'continuationRef' IS DISTINCT FROM v.continuation_ref
    OR receipt->>'consentRef' IS DISTINCT FROM g->>'consentRef' OR NOT COALESCE(receipt->>'eventRef' ~ '^MFIN-E-[a-f0-9]{32}$',false) OR NOT COALESCE(receipt->>'evidenceDigest' ~ '^[a-f0-9]{64}$',false)
    OR NOT (receipt ?& ARRAY['eventRef','caseRef','draftRef','continuationRef','consentRef','completedFields','remainingFieldCount','clientDataComplete','occurredAt','evidenceDigest'])
    OR (SELECT count(*) FROM jsonb_object_keys(receipt))<>10 THEN RETURN false; END IF;
  phone:=patch->>'clienteTelefono';
  IF phone IS NOT NULL AND EXISTS(SELECT 1 FROM public."CreditoBorrador" WHERE id=(g->>'draftId')::int AND NULLIF("clienteTelefono",'') IS NOT NULL) THEN RETURN false; END IF;
  UPDATE public."CreditoBorrador" SET "payload"=locked.payload||patch,"clienteTelefono"=COALESCE(phone,"clienteTelefono"),"updatedAt"=clock_timestamp() WHERE id=(g->>'draftId')::int;
  UPDATE finser_movil_capture.draft_continuation SET state='consumed',token_hash=NULL,
    data=data||jsonb_build_object('state','consumed','tokenHash',NULL,'receipt',receipt) WHERE continuation_ref=continuation;
  RETURN true;
END $$;

REVOKE ALL ON finser_movil_capture.draft_continuation FROM PUBLIC;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_capture_runtime;
GRANT SELECT,INSERT,UPDATE ON finser_movil_capture.draft_continuation TO finser_movil_capture_runtime;
REVOKE ALL ON FUNCTION finser_movil_capture.scope_for_continuation_token(text),finser_movil_capture.lock_continuation_draft(text),
 finser_movil_capture.apply_continuation_patch(text,text,timestamptz,jsonb,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.scope_for_continuation_token(text),finser_movil_capture.lock_continuation_draft(text),
 finser_movil_capture.apply_continuation_patch(text,text,timestamptz,jsonb,jsonb) TO finser_movil_capture_runtime;
