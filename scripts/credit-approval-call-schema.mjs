// Additive call evidence and continuity: existing decisions retain a null recording pointer.
function constraint(table, name, definition) {
  return `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='${name}' AND conrelid='public."${table}"'::regclass)
    THEN ALTER TABLE public."${table}" ADD CONSTRAINT "${name}" ${definition}; END IF; END $$`;
}
function extensibleCheckConstraint(table, name, definition, requiredFragment) {
  return `DO $$ DECLARE current_definition TEXT; BEGIN
    SELECT pg_get_constraintdef(oid) INTO current_definition FROM pg_constraint
      WHERE conname='${name}' AND conrelid='public."${table}"'::regclass AND contype='c';
    IF current_definition IS NULL THEN
      ALTER TABLE public."${table}" ADD CONSTRAINT "${name}" ${definition};
    ELSIF POSITION('${requiredFragment}' IN LOWER(current_definition))=0 THEN
      ALTER TABLE public."${table}" DROP CONSTRAINT "${name}";
      ALTER TABLE public."${table}" ADD CONSTRAINT "${name}" ${definition};
    END IF;
  END $$`;
}
export const creditApprovalCallSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS public."CreditApprovalCallRecording" (
    "id" UUID PRIMARY KEY,"creditoId" INTEGER NOT NULL,"revision" INTEGER NOT NULL,"reviewHash" VARCHAR(64) NOT NULL,
    "fileName" VARCHAR(160) NOT NULL,"mimeType" VARCHAR(32) NOT NULL,"sizeBytes" INTEGER NOT NULL,"sha256" VARCHAR(64) NOT NULL,
    "bytes" BYTEA NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
    "actorUserId" INTEGER,"actorName" VARCHAR(160) NOT NULL,"actorKind" VARCHAR(16) NOT NULL,
    "actorGrantId" UUID,"actorSessionId" UUID,"idempotencyKey" UUID NOT NULL)`,
  `ALTER TABLE public."CreditApprovalCallRecording" ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_creditoId_fkey", `FOREIGN KEY ("creditoId") REFERENCES public."Credito"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_actorUserId_fkey", `FOREIGN KEY ("actorUserId") REFERENCES public."Usuario"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_shared_actor_fkey", `FOREIGN KEY ("actorSessionId","actorGrantId") REFERENCES public."CreditApprovalSharedSession"("id","grantId") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_revision_check", `CHECK ("revision">0)`),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_hash_check", `CHECK ("reviewHash" ~ '^[a-f0-9]{64}$' AND "sha256" ~ '^[a-f0-9]{64}$')`),
  extensibleCheckConstraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_file_check", `CHECK (LENGTH(BTRIM("fileName")) BETWEEN 1 AND 160 AND "mimeType" IN ('audio/mpeg','audio/mp4','audio/ogg','audio/wav'))`, "audio/ogg"),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_bytes_check", `CHECK ("sizeBytes" BETWEEN 1 AND 10485760 AND octet_length("bytes")="sizeBytes" AND encode(sha256("bytes"),'hex')="sha256")`),
  constraint("CreditApprovalCallRecording", "CreditApprovalCallRecording_actor_check", `CHECK (LENGTH(BTRIM("actorName"))>0 AND (
    ("actorKind"='USER' AND "actorUserId" IS NOT NULL AND "actorUserId">0 AND "actorGrantId" IS NULL AND "actorSessionId" IS NULL)
    OR ("actorKind"='SHARED_LINK' AND "actorUserId" IS NULL AND "actorGrantId" IS NOT NULL AND "actorSessionId" IS NOT NULL)))`),
  `CREATE UNIQUE INDEX IF NOT EXISTS "CreditApprovalCallRecording_idempotencyKey_key" ON public."CreditApprovalCallRecording"("idempotencyKey")`,
  `CREATE INDEX IF NOT EXISTS "CreditApprovalCallRecording_current_idx" ON public."CreditApprovalCallRecording"("creditoId","revision","reviewHash","createdAt" DESC,"id" DESC)`,
  `CREATE INDEX IF NOT EXISTS "CreditApprovalEvent_credit_type_revision_idx" ON public."CreditApprovalEvent"("creditoId","eventType","revision")`,
  `CREATE TABLE IF NOT EXISTS public."CreditApprovalCallContinuation" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),"creditoId" INTEGER NOT NULL,"recordingId" UUID NOT NULL,
    "noveltyId" UUID NOT NULL,"noveltyEventId" UUID NOT NULL,"sourceRevision" INTEGER NOT NULL,
    "sourceReviewHash" VARCHAR(64) NOT NULL,"targetRevision" INTEGER NOT NULL,"targetReviewHash" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))`,
  `ALTER TABLE public."CreditApprovalCallContinuation" ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_creditoId_fkey", `FOREIGN KEY ("creditoId") REFERENCES public."Credito"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_recordingId_fkey", `FOREIGN KEY ("recordingId") REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_noveltyId_fkey", `FOREIGN KEY ("noveltyId") REFERENCES public."CreditApprovalNovelty"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_noveltyEventId_fkey", `FOREIGN KEY ("noveltyEventId") REFERENCES public."CreditApprovalNoveltyEvent"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_revision_check", `CHECK ("sourceRevision">0 AND "targetRevision">"sourceRevision")`),
  constraint("CreditApprovalCallContinuation", "CreditApprovalCallContinuation_hash_check", `CHECK ("sourceReviewHash" ~ '^[a-f0-9]{64}$' AND "targetReviewHash" ~ '^[a-f0-9]{64}$')`),
  `CREATE UNIQUE INDEX IF NOT EXISTS "CreditApprovalCallContinuation_noveltyEvent_key" ON public."CreditApprovalCallContinuation"("noveltyEventId")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CreditApprovalCallContinuation_target_key" ON public."CreditApprovalCallContinuation"("creditoId","targetRevision","targetReviewHash")`,
  `CREATE INDEX IF NOT EXISTS "CreditApprovalCallContinuation_recording_idx" ON public."CreditApprovalCallContinuation"("recordingId")`,
  `ALTER TABLE public."CreditApprovalReview" ADD COLUMN IF NOT EXISTS "callRecordingId" UUID`,
  `ALTER TABLE public."CreditApprovalEvent" ADD COLUMN IF NOT EXISTS "callRecordingId" UUID`,
  ...["CreditApprovalReview","CreditApprovalEvent"].map(table => constraint(table, `${table}_callRecordingId_fkey`, `FOREIGN KEY ("callRecordingId") REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT`)),
  `CREATE TABLE IF NOT EXISTS public."CreditApprovalCallEvidenceSeal" (
    "evidenceRevisionId" UUID PRIMARY KEY,"creditoId" INTEGER NOT NULL,"recordingId" UUID NOT NULL,
    "sourceRevision" INTEGER NOT NULL,"sourceReviewHash" VARCHAR(64) NOT NULL,"contractHash" VARCHAR(64) NOT NULL,
    "captureKind" VARCHAR(16) NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))`,
  `ALTER TABLE public."CreditApprovalCallEvidenceSeal" ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_evidence_fkey", `FOREIGN KEY ("evidenceRevisionId") REFERENCES public."CreditApprovalEvidenceRevision"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_credit_fkey", `FOREIGN KEY ("creditoId") REFERENCES public."Credito"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_recording_fkey", `FOREIGN KEY ("recordingId") REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_revision_check", `CHECK ("sourceRevision">0)`),
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_hash_check", `CHECK ("sourceReviewHash" ~ '^[a-f0-9]{64}$' AND "contractHash" ~ '^[a-f0-9]{64}$')`),
  constraint("CreditApprovalCallEvidenceSeal", "CreditApprovalCallEvidenceSeal_kind_check", `CHECK ("captureKind" IN ('LIVE','MIGRATED'))`),
  `CREATE INDEX IF NOT EXISTS "CreditApprovalCallEvidenceSeal_recording_idx" ON public."CreditApprovalCallEvidenceSeal"("recordingId")`,
  `CREATE TABLE IF NOT EXISTS public."CreditApprovalCallReissueSeal" (
    "operationId" UUID PRIMARY KEY,"creditoId" INTEGER NOT NULL,"recordingId" UUID NOT NULL,
    "sourceRevision" INTEGER NOT NULL,"sourceReviewHash" VARCHAR(64) NOT NULL,"contractHash" VARCHAR(64) NOT NULL,
    "captureKind" VARCHAR(16) NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))`,
  `ALTER TABLE public."CreditApprovalCallReissueSeal" ALTER COLUMN "createdAt" SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`,
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_operation_fkey", `FOREIGN KEY ("operationId") REFERENCES public."CreditApprovalReissue"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_credit_fkey", `FOREIGN KEY ("creditoId") REFERENCES public."Credito"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_recording_fkey", `FOREIGN KEY ("recordingId") REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT`),
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_revision_check", `CHECK ("sourceRevision">0)`),
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_hash_check", `CHECK ("sourceReviewHash" ~ '^[a-f0-9]{64}$' AND "contractHash" ~ '^[a-f0-9]{64}$')`),
  constraint("CreditApprovalCallReissueSeal", "CreditApprovalCallReissueSeal_kind_check", `CHECK ("captureKind" IN ('LIVE','MIGRATED'))`),
  `CREATE INDEX IF NOT EXISTS "CreditApprovalCallReissueSeal_recording_idx" ON public."CreditApprovalCallReissueSeal"("recordingId")`,
  `CREATE TABLE IF NOT EXISTS public."CreditApprovalCallDocumentContinuation" (
    "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    "creditoId" INTEGER NOT NULL REFERENCES public."Credito"("id") ON DELETE RESTRICT,
    "recordingId" UUID NOT NULL REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT,
    "processUuid" TEXT NOT NULL CHECK (LENGTH(BTRIM("processUuid")) BETWEEN 1 AND 128),
    "sourceRevision" INTEGER NOT NULL CHECK ("sourceRevision">0),
    "sourceReviewHash" VARCHAR(64) NOT NULL CHECK ("sourceReviewHash" ~ '^[a-f0-9]{64}$'),
    "targetRevision" INTEGER NOT NULL CHECK ("targetRevision"="sourceRevision"+1),
    "targetReviewHash" VARCHAR(64) NOT NULL CHECK ("targetReviewHash" ~ '^[a-f0-9]{64}$'),
    "contextHash" VARCHAR(64) NOT NULL,"documentHash" VARCHAR(64) NOT NULL,
    "evidenceSourceHash" VARCHAR(64) CHECK ("evidenceSourceHash" IS NULL OR "evidenceSourceHash" ~ '^[a-f0-9]{64}$'),
    "requestEventId" UUID NOT NULL,"recoveryEventId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC'))`,
  `ALTER TABLE public."CreditApprovalCallDocumentContinuation" ADD COLUMN IF NOT EXISTS "evidenceSourceHash" VARCHAR(64)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "CreditApprovalCallDocumentContinuation_target_key"
    ON public."CreditApprovalCallDocumentContinuation"("creditoId","targetRevision","targetReviewHash")`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_signed_pdf_hash(value TEXT)
    RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$ DECLARE document_bytes BYTEA; normalized TEXT; BEGIN
      IF value IS NULL OR value='' THEN RETURN NULL; END IF;
      IF LENGTH(value)>46000000 THEN RETURN NULL; END IF;
      normalized:=REGEXP_REPLACE(REGEXP_REPLACE(value,'^data:application/pdf;base64,','','i'),'[[:space:]]','','g');
      IF normalized !~ '^[A-Za-z0-9+/]+={0,2}$' THEN RETURN NULL; END IF;
      document_bytes:=decode(normalized,'base64');
      IF octet_length(document_bytes)<5 OR octet_length(document_bytes)>33554432
        OR encode(substring(document_bytes FROM 1 FOR 5),'hex')<>'255044462d' THEN RETURN NULL; END IF;
      RETURN encode(sha256(document_bytes),'hex');
    EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation THEN RETURN NULL;
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_contract_hash(target_credit_id INTEGER)
    RETURNS TEXT LANGUAGE sql STABLE AS $$
      SELECT encode(sha256(convert_to(jsonb_build_object(
        'creditId',credit."id",'folio',credit."folio",'document',credit."clienteDocumento",'name',credit."clienteNombre",
        'email',credit."clienteCorreo",'phone',credit."clienteTelefono",'department',credit."clienteDepartamento",
        'city',credit."clienteCiudad",'address',credit."clienteDireccion",'equipmentReference',credit."referenciaEquipo",
        'allyId',site."aliadoId",
        'contractImei',COALESCE(NULLIF(BTRIM(credit."contratoSnapshot" #>> '{financiero,selloFinanciero,snapshot,imei}'),''),
          NULLIF(BTRIM(credit."contratoSnapshot" #>> '{equipo,imei}'),''),NULLIF(BTRIM(credit."imei"),'')),
        'brand',credit."equipoMarca",'model',credit."equipoModelo",'saleValue',credit."valorEquipoTotal",
        'downPayment',credit."cuotaInicial",'principal',credit."saldoBaseFinanciado",'total',credit."montoCredito",
        'financial',COALESCE(credit."contratoSnapshot"->'financiero','null'::jsonb),
        'assessment',(SELECT jsonb_build_array(assessment."id",assessment."score",assessment."offer",assessment."status")
          FROM public."DataCreditoAssessment" assessment WHERE assessment."creditId"=credit."id"
            AND assessment."consumedAt" IS NOT NULL AND assessment."retainedUntil">CURRENT_TIMESTAMP
            AND (NULLIF(BTRIM(credit."contratoSnapshot" #>> '{financiero,dataCredito,assessmentId}'),'') IS NULL
              OR assessment."id"::text=credit."contratoSnapshot" #>> '{financiero,dataCredito,assessmentId}')
          ORDER BY assessment."consumedAt" DESC,assessment."id" DESC LIMIT 1)
      )::text,'UTF8')),'hex')
      FROM public."Credito" credit JOIN public."Sede" site ON site."id"=credit."sedeId"
      WHERE credit."id"=target_credit_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_number_equal(expected TEXT, actual DOUBLE PRECISION)
    RETURNS BOOLEAN LANGUAGE plpgsql IMMUTABLE AS $$
    BEGIN
      IF expected IS NULL OR actual IS NULL THEN RETURN FALSE; END IF;
      RETURN ABS(expected::numeric-actual::numeric)<=0.011;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RETURN FALSE;
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_contract_matches_snapshot(target_credit_id INTEGER)
    RETURNS BOOLEAN LANGUAGE plpgsql STABLE AS $$
    DECLARE credit RECORD; terms JSONB;
    BEGIN
      SELECT * INTO credit FROM public."Credito" WHERE "id"=target_credit_id;
      IF NOT FOUND THEN RETURN FALSE; END IF;
      terms:=credit."contratoSnapshot" #> '{financiero,selloFinanciero,snapshot}';
      IF jsonb_typeof(terms) IS DISTINCT FROM 'object' THEN RETURN FALSE; END IF;
      RETURN UPPER(REGEXP_REPLACE(BTRIM(COALESCE(terms->>'clienteNombre','')),'\\s+',' ','g'))
          =UPPER(REGEXP_REPLACE(BTRIM(COALESCE(credit."clienteNombre",'')),'\\s+',' ','g'))
        AND UPPER(BTRIM(COALESCE(terms->>'documento','')))=UPPER(BTRIM(COALESCE(credit."clienteDocumento",'')))
        AND REGEXP_REPLACE(COALESCE(terms->>'imei',''),'[^0-9]','','g')<>''
        AND UPPER(BTRIM(COALESCE(terms->>'equipoMarca','')))=UPPER(BTRIM(COALESCE(credit."equipoMarca",'')))
        AND UPPER(BTRIM(COALESCE(terms->>'equipoModelo','')))=UPPER(BTRIM(COALESCE(credit."equipoModelo",'')))
        AND public.credit_approval_call_number_equal(terms->>'valorVenta',credit."valorEquipoTotal")
        AND public.credit_approval_call_number_equal(terms->>'cuotaInicial',credit."cuotaInicial")
        AND public.credit_approval_call_number_equal(terms->>'valorFinanciado',credit."saldoBaseFinanciado")
        AND public.credit_approval_call_number_equal(terms->>'totalPagar',credit."montoCredito");
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_data_url_hash(value TEXT)
    RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
    BEGIN
      IF value IS NULL THEN RETURN NULL; END IF;
      IF value ~* '^data:image/(png|jpe?g|webp);base64,[A-Za-z0-9+/]*={0,2}$' THEN
        RETURN encode(sha256(decode(split_part(value,',',2),'base64')),'hex');
      END IF;
      RETURN encode(sha256(convert_to(value,'UTF8')),'hex');
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_evidence_hash(target_credit_id INTEGER, evidence_key TEXT)
    RETURNS TEXT LANGUAGE sql STABLE AS $$
      SELECT public.credit_approval_call_data_url_hash(CASE evidence_key
        WHEN 'cedula-frente' THEN "contratoCedulaFrenteDataUrl"
        WHEN 'cedula-posterior' THEN "contratoCedulaRespaldoDataUrl"
        WHEN 'selfie-cedula' THEN "iphoneSelfieCedulaDataUrl"
        WHEN 'foto-entrega' THEN "fotoEntregaDataUrl"
        WHEN 'foto-remision' THEN "fotoRemisionDataUrl" END)
      FROM public."Credito" WHERE "id"=target_credit_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_evidence_transition_valid(
      target_credit_id INTEGER, source_revision INTEGER, target_revision INTEGER)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT target_revision=source_revision+1 AND (
        SELECT COUNT(*)=1 AND COUNT(DISTINCT event."revision")=1
          AND COUNT(*) FILTER (WHERE event."reason"='CREDIT_DOCUMENTATION_CHANGED')=1
        FROM public."CreditApprovalEvent" event
        WHERE event."creditoId"=target_credit_id AND event."eventType"='INVALIDATED'
          AND event."revision">source_revision AND event."revision"<=target_revision)
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_document_context_hash(target_credit_id INTEGER)
    RETURNS TEXT LANGUAGE sql STABLE AS $$
      WITH active_process AS (
        SELECT process.* FROM public."FirmaSeguroProcess" process
        WHERE process."creditoId"=target_credit_id AND process."supersededAt" IS NULL
      )
      SELECT encode(sha256(convert_to(jsonb_build_object(
        'contract',public.credit_approval_call_contract_hash(target_credit_id),
        'plan',(SELECT jsonb_build_array(credit."plazoMeses",credit."frecuenciaPago",credit."valorCuota",credit."fechaPrimerPago",
          (SELECT amortization."cuotaComercial" FROM public."CreditoAmortizacion" amortization
            WHERE amortization."creditoId"=credit."id")) FROM public."Credito" credit WHERE credit."id"=target_credit_id),
        'evidence',jsonb_build_array(
          public.credit_approval_call_evidence_hash(target_credit_id,'cedula-frente'),
          public.credit_approval_call_evidence_hash(target_credit_id,'cedula-posterior'),
          public.credit_approval_call_evidence_hash(target_credit_id,'selfie-cedula'),
          public.credit_approval_call_evidence_hash(target_credit_id,'foto-entrega'),
          public.credit_approval_call_evidence_hash(target_credit_id,'foto-remision')),
        'process',jsonb_build_array(process."id",process."processUuid",process."status",process."completedAt"),
        'document',public.credit_approval_call_signed_pdf_hash(process."signedDocumentBase64")
      )::text,'UTF8')),'hex') FROM active_process process
      WHERE (SELECT COUNT(*) FROM active_process)=1
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_novelty_transition_valid(
      target_credit_id INTEGER,source_revision INTEGER,target_revision INTEGER)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT target_revision>=source_revision AND (
        SELECT COUNT(*)=(target_revision-source_revision)::bigint
          AND COUNT(DISTINCT event."revision")=(target_revision-source_revision)::bigint
          AND COUNT(*) FILTER (WHERE event."eventType"='INVALIDATED' AND event."reason"='NOVELTY_CHANGED')
            =(target_revision-source_revision)::bigint
        FROM public."CreditApprovalEvent" event WHERE event."creditoId"=target_credit_id
          AND event."revision">source_revision AND event."revision"<=target_revision)
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_document_recovery_revision(
      target_credit_id INTEGER,target_revision INTEGER)
    RETURNS INTEGER LANGUAGE sql STABLE AS $$
      SELECT event."revision" FROM public."CreditApprovalEvent" event
      WHERE event."creditoId"=target_credit_id AND event."revision" BETWEEN 2 AND target_revision
        AND event."eventType"='INVALIDATED' AND event."reason"='SIGNED_DOCUMENT_CHANGED'
        AND public.credit_approval_call_novelty_transition_valid(target_credit_id,event."revision",target_revision)
      ORDER BY event."revision" DESC LIMIT 1
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_evidence_event_matches(evidence_revision_id UUID)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT COUNT(*)=1
      FROM public."CreditApprovalEvidenceRevision" evidence
      JOIN public."CreditApprovalEvent" invalidation
        ON invalidation."creditoId"=evidence."creditoId" AND invalidation."eventType"='INVALIDATED'
        AND invalidation."revision"=evidence."reviewRevision"+1
        AND invalidation."reason"='CREDIT_DOCUMENTATION_CHANGED'
        AND invalidation."createdAt"=evidence."createdAt"
      WHERE evidence."id"=evidence_revision_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_reissue_transition_valid(
      target_credit_id INTEGER, source_revision INTEGER, target_revision INTEGER)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT target_revision>source_revision AND (
        SELECT COUNT(*)=(target_revision-source_revision)::bigint
          AND COUNT(DISTINCT event."revision")=(target_revision-source_revision)::bigint
          AND COUNT(*) FILTER (WHERE event."reason"='SIGNATURE_REISSUE_REQUESTED')=1
          AND COUNT(*) FILTER (WHERE event."reason" NOT IN ('SIGNATURE_REISSUE_REQUESTED','SIGNED_DOCUMENT_CHANGED'))=0
          AND COUNT(*) FILTER (WHERE event."revision"=source_revision+1 AND event."reason"='SIGNATURE_REISSUE_REQUESTED')=1
        FROM public."CreditApprovalEvent" event
        WHERE event."creditoId"=target_credit_id AND event."eventType"='INVALIDATED'
          AND event."revision">source_revision AND event."revision"<=target_revision)
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_reissue_is_current(operation_id UUID)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT COUNT(*)=1 AND COUNT(*) FILTER (
        WHERE process."processUuid"=COALESCE(operation."newProcessUuid",operation."previousProcessUuid"))=1
      FROM public."CreditApprovalReissue" operation
      JOIN public."FirmaSeguroProcess" process ON process."creditoId"=operation."creditoId" AND process."supersededAt" IS NULL
      WHERE operation."id"=operation_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_reissue_event_matches(operation_id UUID, source_review_hash TEXT)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT
        (SELECT COUNT(*)=1 FROM public."CreditApprovalReissueEvent" operation_event
          WHERE operation_event."operationId"=operation."id"
            AND operation_event."previousStatus" IS NULL AND operation_event."status"='PREPARING')
        AND (SELECT COUNT(*)=1 FROM public."CreditApprovalEvent" invalidation
          WHERE invalidation."creditoId"=operation."creditoId" AND invalidation."eventType"='INVALIDATED'
            AND invalidation."revision"=operation."sourceRevision"+1
            AND invalidation."reason"='SIGNATURE_REISSUE_REQUESTED'
            AND (invalidation."reviewHash" IS NULL OR invalidation."reviewHash"=source_review_hash)
            AND invalidation."createdAt">=(SELECT MIN(operation_event."createdAt")
              FROM public."CreditApprovalReissueEvent" operation_event
              WHERE operation_event."operationId"=operation."id" AND operation_event."previousStatus" IS NULL))
        AND NOT EXISTS (SELECT 1 FROM public."CreditApprovalReissue" other
          WHERE other."creditoId"=operation."creditoId" AND other."sourceRevision"=operation."sourceRevision"
            AND other."id"<>operation."id")
      FROM public."CreditApprovalReissue" operation WHERE operation."id"=operation_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_reissue_terms_match(operation_id UUID)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT public.credit_approval_call_contract_matches_snapshot(operation."creditoId")
        AND operation."sourceTermsHash"=operation."originalContractSnapshot" #>> '{financiero,selloFinanciero,checksum}'
        AND operation."sourceTermsHash"=(SELECT credit."contratoSnapshot" #>> '{financiero,selloFinanciero,checksum}'
          FROM public."Credito" credit WHERE credit."id"=operation."creditoId")
      FROM public."CreditApprovalReissue" operation WHERE operation."id"=operation_id
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_contract_migration_safe(
      target_credit_id INTEGER, source_recording_id UUID)
    RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
      SELECT public.credit_approval_call_contract_matches_snapshot(credit."id")
        AND REGEXP_REPLACE(COALESCE(credit."imei",''),'[^0-9]','','g')
          =REGEXP_REPLACE(COALESCE(credit."contratoSnapshot" #>> '{financiero,selloFinanciero,snapshot,imei}',''),'[^0-9]','','g')
        AND NULLIF(BTRIM(credit."contratoSnapshot" #>> '{financiero,dataCredito,assessmentId}'),'') IS NOT NULL
        AND (SELECT COUNT(*)=1 FROM public."DataCreditoAssessment" assessment
          WHERE assessment."creditId"=credit."id" AND assessment."consumedAt" IS NOT NULL
            AND assessment."retainedUntil">CURRENT_TIMESTAMP
            AND assessment."consumedAt"<=recording."createdAt" AND assessment."updatedAt"<=recording."createdAt"
            AND assessment."id"::text=credit."contratoSnapshot" #>> '{financiero,dataCredito,assessmentId}')
      FROM public."Credito" credit
      JOIN public."CreditApprovalCallRecording" recording ON recording."id"=source_recording_id
        AND recording."creditoId"=credit."id"
      WHERE credit."id"=target_credit_id
    $$`,
  // This schema is installed before the optional AUCO extension. Only resolve
  // that function once the extension's transaction has committed.
  `CREATE OR REPLACE FUNCTION public.credit_approval_auco_call(
      target_credit_id INTEGER, target_revision INTEGER, target_review_hash TEXT)
    RETURNS UUID LANGUAGE plpgsql STABLE AS $$
    BEGIN
      IF to_regprocedure('public.auco_effective_call(integer,integer,text)') IS NULL THEN RETURN NULL; END IF;
      RETURN public.auco_effective_call(target_credit_id,target_revision,target_review_hash);
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_effective_call_recording(
      target_credit_id INTEGER, target_revision INTEGER, target_review_hash TEXT)
    RETURNS UUID LANGUAGE sql STABLE AS $$
      WITH candidates AS (
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallRecording" recording
        WHERE recording."creditoId"=target_credit_id
          AND recording."revision"=target_revision
          AND recording."reviewHash"=target_review_hash
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallContinuation" continuation
        JOIN public."CreditApprovalCallRecording" recording ON recording."id"=continuation."recordingId"
        WHERE continuation."creditoId"=target_credit_id
          AND continuation."targetRevision"=target_revision
          AND continuation."targetReviewHash"=target_review_hash
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallDocumentContinuation" continuation
        JOIN public."CreditApprovalCallRecording" recording ON recording."id"=continuation."recordingId"
        WHERE continuation."creditoId"=target_credit_id
          AND public.credit_approval_call_novelty_transition_valid(target_credit_id,continuation."targetRevision",target_revision)
          AND continuation."targetReviewHash"=target_review_hash
          AND continuation."contextHash"=public.credit_approval_call_document_context_hash(target_credit_id)
          AND continuation."documentHash"=(SELECT public.credit_approval_call_signed_pdf_hash(process."signedDocumentBase64")
            FROM public."FirmaSeguroProcess" process WHERE process."creditoId"=target_credit_id
              AND process."processUuid"=continuation."processUuid" AND process."supersededAt" IS NULL LIMIT 1)
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalEvent" approval_event
        JOIN public."CreditApprovalCallRecording" recording ON recording."id"=approval_event."callRecordingId"
        WHERE approval_event."creditoId"=target_credit_id
          AND approval_event."eventType"='APPROVED'
          AND approval_event."revision"=target_revision
          AND approval_event."reviewHash"=target_review_hash
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallEvidenceSeal" seal
        JOIN public."CreditApprovalEvidenceRevision" evidence ON evidence."id"=seal."evidenceRevisionId"
        JOIN public."CreditApprovalCallRecording" recording ON recording."id"=seal."recordingId"
        WHERE seal."creditoId"=target_credit_id
          AND public.credit_approval_call_contract_hash(target_credit_id)=seal."contractHash"
          AND public.credit_approval_call_evidence_transition_valid(target_credit_id,seal."sourceRevision",target_revision)
          AND public.credit_approval_call_evidence_event_matches(evidence."id")
          AND public.credit_approval_call_evidence_hash(target_credit_id,evidence."evidenceKey")=evidence."nextSha256"
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallReissueSeal" seal
        JOIN public."CreditApprovalReissue" operation ON operation."id"=seal."operationId"
        JOIN public."CreditApprovalCallRecording" recording ON recording."id"=seal."recordingId"
        WHERE seal."creditoId"=target_credit_id
          AND public.credit_approval_call_contract_hash(target_credit_id)=seal."contractHash"
          AND public.credit_approval_call_reissue_transition_valid(target_credit_id,seal."sourceRevision",target_revision)
          AND public.credit_approval_call_reissue_is_current(operation."id")
          AND public.credit_approval_call_reissue_event_matches(operation."id",seal."sourceReviewHash")
          AND public.credit_approval_call_reissue_terms_match(operation."id")
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallRecording" recording
        WHERE recording."creditoId"=target_credit_id
          AND recording."id"=public.credit_approval_auco_call(target_credit_id,target_revision,target_review_hash)
        UNION ALL
        SELECT recording."id",recording."createdAt"
        FROM public."CreditApprovalCallRecording" recording
        WHERE recording."creditoId"=target_credit_id
          AND recording."reviewHash"=target_review_hash
          AND recording."revision"<target_revision
          AND (
            SELECT COUNT(*)=(target_revision-recording."revision")::bigint
              AND COUNT(DISTINCT event."revision")=(target_revision-recording."revision")::bigint
              AND COUNT(*) FILTER (WHERE event."eventType"='INVALIDATED' AND event."reason"='NOVELTY_CHANGED')
                =(target_revision-recording."revision")::bigint
            FROM public."CreditApprovalEvent" event
            WHERE event."creditoId"=target_credit_id
              AND event."revision">recording."revision" AND event."revision"<=target_revision
          )
      ), deduplicated AS (
        SELECT "id",MAX("createdAt") AS "createdAt" FROM candidates GROUP BY "id"
      )
      SELECT "id" FROM deduplicated ORDER BY "createdAt" DESC,"id" DESC LIMIT 1
    $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_document_continuation_insert()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE current_review RECORD; process RECORD; transition_time TIMESTAMP;
      transition_count BIGINT; allowed_count BIGINT; expected_recording UUID;
      request_id UUID; recovery_id UUID;
    BEGIN
      PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO current_review FROM public."CreditApprovalReview" WHERE "creditoId"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND OR current_review."status"<>'PENDING'
        OR NOT public.credit_approval_call_novelty_transition_valid(NEW."creditoId",NEW."targetRevision",current_review."revision")
        OR NEW."targetRevision"<>NEW."sourceRevision"+1 THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_INVALID' USING ERRCODE='23514';
      END IF;
      IF (SELECT COUNT(*) FROM public."FirmaSeguroProcess" candidate
        WHERE candidate."creditoId"=NEW."creditoId" AND candidate."supersededAt" IS NULL)<>1 THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_PROCESS_INVALID' USING ERRCODE='23514';
      END IF;
      SELECT * INTO process FROM public."FirmaSeguroProcess" candidate
        WHERE candidate."creditoId"=NEW."creditoId" AND candidate."processUuid"=NEW."processUuid"
          AND candidate."supersededAt" IS NULL;
      IF NOT FOUND OR process."completedAt" IS NULL
        OR public.credit_approval_call_signed_pdf_hash(process."signedDocumentBase64") IS NULL THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_PROCESS_INVALID' USING ERRCODE='23514';
      END IF;
      SELECT COUNT(*),COUNT(*) FILTER (WHERE event."eventType"='INVALIDATED' AND event."reason"='SIGNED_DOCUMENT_CHANGED'),
        MIN(event."createdAt") INTO transition_count,allowed_count,transition_time
      FROM public."CreditApprovalEvent" event WHERE event."creditoId"=NEW."creditoId"
        AND event."revision">NEW."sourceRevision" AND event."revision"<=NEW."targetRevision";
      IF transition_count<>1 OR allowed_count<>1 THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_TRANSITION_INVALID' USING ERRCODE='23514';
      END IF;
      IF to_regclass('public."CreditApprovalDocumentRefreshEvent"') IS NULL THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_AUDIT_INVALID' USING ERRCODE='23514';
      END IF;
      SELECT requested."id",recovered."id" INTO request_id,recovery_id
      FROM public."CreditApprovalDocumentRefreshEvent" requested
      JOIN public."CreditApprovalDocumentRefreshEvent" recovered ON recovered."creditoId"=requested."creditoId"
        AND recovered."processUuid"=requested."processUuid" AND recovered."status"='RECOVERED'
      WHERE requested."creditoId"=NEW."creditoId" AND requested."processUuid"=NEW."processUuid"
        AND requested."status"='REQUESTED' AND requested."createdAt"<=transition_time
        AND recovered."createdAt">=transition_time AND recovered."createdAt">=requested."createdAt"
      ORDER BY recovered."createdAt" DESC,requested."createdAt" DESC LIMIT 1;
      IF request_id IS NULL OR recovery_id IS NULL THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_AUDIT_INVALID' USING ERRCODE='23514';
      END IF;
      SELECT public.credit_approval_effective_call_recording(
        NEW."creditoId",NEW."sourceRevision",NEW."sourceReviewHash") INTO expected_recording;
      IF expected_recording IS DISTINCT FROM NEW."recordingId" THEN
        RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_SOURCE_INVALID' USING ERRCODE='23514';
      END IF;
      -- The existing evidence resolver deliberately ignores its target hash.
      -- Require an exact stored tuple or the server-reconstructed pre-photo,
      -- missing-PDF source hash; otherwise PDF1 -> photo -> PDF2 could revive it.
      IF NOT (
        EXISTS (SELECT 1 FROM public."CreditApprovalCallRecording" recording
          WHERE recording."id"=NEW."recordingId" AND recording."creditoId"=NEW."creditoId"
            AND recording."revision"=NEW."sourceRevision" AND recording."reviewHash"=NEW."sourceReviewHash")
        OR EXISTS (SELECT 1 FROM public."CreditApprovalCallContinuation" continuation
          WHERE continuation."creditoId"=NEW."creditoId" AND continuation."recordingId"=NEW."recordingId"
            AND continuation."targetRevision"=NEW."sourceRevision" AND continuation."targetReviewHash"=NEW."sourceReviewHash")
        OR EXISTS (SELECT 1 FROM public."CreditApprovalEvent" event
          WHERE event."creditoId"=NEW."creditoId" AND event."callRecordingId"=NEW."recordingId"
            AND event."eventType"='APPROVED' AND event."revision"=NEW."sourceRevision" AND event."reviewHash"=NEW."sourceReviewHash")
        OR EXISTS (SELECT 1 FROM public."CreditApprovalCallEvidenceSeal" seal
          JOIN public."CreditApprovalEvidenceRevision" evidence ON evidence."id"=seal."evidenceRevisionId"
          WHERE seal."creditoId"=NEW."creditoId" AND seal."recordingId"=NEW."recordingId"
            AND seal."sourceRevision"=NEW."sourceRevision"-1 AND seal."sourceReviewHash"=NEW."evidenceSourceHash"
            AND public.credit_approval_call_contract_hash(NEW."creditoId")=seal."contractHash"
            AND public.credit_approval_call_evidence_transition_valid(NEW."creditoId",seal."sourceRevision",NEW."sourceRevision")
            AND public.credit_approval_call_evidence_event_matches(evidence."id")
            AND public.credit_approval_call_evidence_hash(NEW."creditoId",evidence."evidenceKey")=evidence."nextSha256"
            AND public.credit_approval_call_data_url_hash(evidence."previousDataUrl") IS NOT DISTINCT FROM evidence."previousSha256")
      ) THEN RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_SOURCE_HASH_INVALID' USING ERRCODE='23514'; END IF;
      NEW."contextHash":=public.credit_approval_call_document_context_hash(NEW."creditoId");
      NEW."documentHash":=public.credit_approval_call_signed_pdf_hash(process."signedDocumentBase64");
      IF NEW."contextHash" IS NULL THEN RAISE EXCEPTION 'CALL_DOCUMENT_CONTINUATION_CONTEXT_INVALID' USING ERRCODE='23514'; END IF;
      NEW."requestEventId":=request_id; NEW."recoveryEventId":=recovery_id;
      NEW."createdAt":=CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallDocumentContinuation_insert_guard"
    BEFORE INSERT ON public."CreditApprovalCallDocumentContinuation"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_document_continuation_insert()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallDocumentContinuation_immutable"
    BEFORE UPDATE OR DELETE ON public."CreditApprovalCallDocumentContinuation"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallDocumentContinuation_no_truncate"
    BEFORE TRUNCATE ON public."CreditApprovalCallDocumentContinuation"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_restore_document_call(
      target_credit_id INTEGER,target_revision INTEGER,target_review_hash TEXT,source_review_hash TEXT,process_uuid TEXT,
      evidence_source_hash TEXT DEFAULT NULL)
    RETURNS UUID LANGUAGE plpgsql VOLATILE AS $$
    DECLARE source_recording UUID; restored_recording UUID; document_revision INTEGER; BEGIN
      -- A waiting row lock does not refresh a REPEATABLE READ snapshot after a
      -- concurrent upload. Only READ COMMITTED may associate the current audio.
      IF current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
      IF target_revision<2 OR target_review_hash !~ '^[a-f0-9]{64}$' OR source_review_hash !~ '^[a-f0-9]{64}$'
        OR process_uuid IS NULL OR LENGTH(BTRIM(process_uuid)) NOT BETWEEN 1 AND 128
        OR to_regclass('public."CreditApprovalDocumentRefreshEvent"') IS NULL THEN RETURN NULL; END IF;
      -- Re-evaluate the latest effective source under the same locks as audio uploads.
      PERFORM 1 FROM public."Credito" WHERE "id"=target_credit_id FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      PERFORM 1 FROM public."CreditApprovalReview" WHERE "creditoId"=target_credit_id
        AND "revision"=target_revision AND "status"='PENDING' FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      SELECT public.credit_approval_call_document_recovery_revision(target_credit_id,target_revision) INTO document_revision;
      IF document_revision IS NULL THEN RETURN NULL; END IF;
      SELECT public.credit_approval_effective_call_recording(
        target_credit_id,document_revision-1,source_review_hash) INTO source_recording;
      IF source_recording IS NULL THEN RETURN NULL; END IF;
      INSERT INTO public."CreditApprovalCallDocumentContinuation"
        ("creditoId","recordingId","processUuid","sourceRevision","sourceReviewHash","targetRevision","targetReviewHash","evidenceSourceHash")
        VALUES (target_credit_id,source_recording,process_uuid,document_revision-1,source_review_hash,document_revision,target_review_hash,evidence_source_hash)
        ON CONFLICT ("creditoId","targetRevision","targetReviewHash") DO NOTHING;
      SELECT public.credit_approval_effective_call_recording(
        target_credit_id,target_revision,target_review_hash) INTO restored_recording;
      RETURN restored_recording;
    EXCEPTION WHEN check_violation OR foreign_key_violation OR unique_violation THEN RETURN NULL;
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_evidence_seal_insert()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE evidence public."CreditApprovalEvidenceRevision"%ROWTYPE;
      current_review public."CreditApprovalReview"%ROWTYPE; expected_recording UUID; current_contract_hash TEXT;
    BEGIN
      PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO current_review FROM public."CreditApprovalReview" WHERE "creditoId"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO evidence FROM public."CreditApprovalEvidenceRevision" WHERE "id"=NEW."evidenceRevisionId";
      IF NOT FOUND OR evidence."creditoId"<>NEW."creditoId"
        OR evidence."reviewRevision" IS DISTINCT FROM NEW."sourceRevision"
        OR evidence."reviewHash" IS DISTINCT FROM NEW."sourceReviewHash"
        OR public.credit_approval_call_data_url_hash(evidence."previousDataUrl") IS DISTINCT FROM evidence."previousSha256"
        THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT public.credit_approval_effective_call_recording(
        NEW."creditoId",NEW."sourceRevision",NEW."sourceReviewHash") INTO expected_recording;
      IF expected_recording IS DISTINCT FROM NEW."recordingId"
        THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      IF NEW."captureKind"='LIVE' THEN
        IF current_review."revision"<>NEW."sourceRevision"
          OR public.credit_approval_call_evidence_hash(NEW."creditoId",evidence."evidenceKey") IS DISTINCT FROM evidence."previousSha256"
          THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
      ELSIF NEW."captureKind"='MIGRATED' THEN
        IF NOT public.credit_approval_call_evidence_transition_valid(
            NEW."creditoId",NEW."sourceRevision",current_review."revision")
          OR public.credit_approval_call_evidence_hash(NEW."creditoId",evidence."evidenceKey") IS DISTINCT FROM evidence."nextSha256"
          OR NOT public.credit_approval_call_evidence_event_matches(NEW."evidenceRevisionId")
          OR NOT public.credit_approval_call_contract_migration_safe(NEW."creditoId",NEW."recordingId")
          THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_MIGRATION_INVALID' USING ERRCODE='23514'; END IF;
      ELSE RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT public.credit_approval_call_contract_hash(NEW."creditoId") INTO current_contract_hash;
      IF current_contract_hash IS NULL THEN RAISE EXCEPTION 'CALL_EVIDENCE_SEAL_CONTRACT_INVALID' USING ERRCODE='23514'; END IF;
      NEW."contractHash":=current_contract_hash;
      NEW."createdAt":=CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallEvidenceSeal_insert_guard"
    BEFORE INSERT ON public."CreditApprovalCallEvidenceSeal"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_evidence_seal_insert()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallEvidenceSeal_immutable"
    BEFORE UPDATE OR DELETE ON public."CreditApprovalCallEvidenceSeal"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallEvidenceSeal_no_truncate"
    BEFORE TRUNCATE ON public."CreditApprovalCallEvidenceSeal"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_reissue_seal_insert()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE operation public."CreditApprovalReissue"%ROWTYPE;
      current_review public."CreditApprovalReview"%ROWTYPE; expected_recording UUID; current_contract_hash TEXT;
    BEGIN
      PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO current_review FROM public."CreditApprovalReview" WHERE "creditoId"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO operation FROM public."CreditApprovalReissue" WHERE "id"=NEW."operationId";
      IF NOT FOUND OR operation."creditoId"<>NEW."creditoId" OR operation."sourceRevision"<>NEW."sourceRevision"
        OR NOT public.credit_approval_call_reissue_event_matches(NEW."operationId",NEW."sourceReviewHash")
        THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT public.credit_approval_effective_call_recording(
        NEW."creditoId",NEW."sourceRevision",NEW."sourceReviewHash") INTO expected_recording;
      IF expected_recording IS DISTINCT FROM NEW."recordingId"
        THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      IF NOT public.credit_approval_call_reissue_transition_valid(
          NEW."creditoId",NEW."sourceRevision",current_review."revision")
        OR NOT public.credit_approval_call_reissue_is_current(NEW."operationId")
        OR NOT public.credit_approval_call_reissue_terms_match(NEW."operationId")
        THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
      IF NEW."captureKind"='LIVE' THEN
        IF current_review."revision"<>NEW."sourceRevision"+1
          THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
      ELSIF NEW."captureKind"='MIGRATED' THEN
        IF NOT public.credit_approval_call_reissue_terms_match(NEW."operationId")
          OR NOT public.credit_approval_call_contract_migration_safe(NEW."creditoId",NEW."recordingId")
          THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_MIGRATION_INVALID' USING ERRCODE='23514'; END IF;
      ELSE RAISE EXCEPTION 'CALL_REISSUE_SEAL_INVALID' USING ERRCODE='23514'; END IF;
      SELECT public.credit_approval_call_contract_hash(NEW."creditoId") INTO current_contract_hash;
      IF current_contract_hash IS NULL THEN RAISE EXCEPTION 'CALL_REISSUE_SEAL_CONTRACT_INVALID' USING ERRCODE='23514'; END IF;
      NEW."contractHash":=current_contract_hash;
      NEW."createdAt":=CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallReissueSeal_insert_guard"
    BEFORE INSERT ON public."CreditApprovalCallReissueSeal"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_reissue_seal_insert()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallReissueSeal_immutable"
    BEFORE UPDATE OR DELETE ON public."CreditApprovalCallReissueSeal"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallReissueSeal_no_truncate"
    BEFORE TRUNCATE ON public."CreditApprovalCallReissueSeal"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `INSERT INTO public."CreditApprovalCallEvidenceSeal"
      ("evidenceRevisionId","creditoId","recordingId","sourceRevision","sourceReviewHash","captureKind")
    SELECT evidence."id",evidence."creditoId",source."recordingId",evidence."reviewRevision",evidence."reviewHash",'MIGRATED'
    FROM public."CreditApprovalEvidenceRevision" evidence
    JOIN public."CreditApprovalReview" review ON review."creditoId"=evidence."creditoId"
    CROSS JOIN LATERAL (SELECT public.credit_approval_effective_call_recording(
      evidence."creditoId",evidence."reviewRevision",evidence."reviewHash") AS "recordingId") source
    WHERE evidence."reviewRevision" IS NOT NULL AND evidence."reviewHash" IS NOT NULL
      AND source."recordingId" IS NOT NULL
      AND public.credit_approval_call_evidence_transition_valid(evidence."creditoId",evidence."reviewRevision",review."revision")
      AND public.credit_approval_call_evidence_hash(evidence."creditoId",evidence."evidenceKey")=evidence."nextSha256"
      AND public.credit_approval_call_evidence_event_matches(evidence."id")
      AND public.credit_approval_call_data_url_hash(evidence."previousDataUrl") IS NOT DISTINCT FROM evidence."previousSha256"
      AND public.credit_approval_call_contract_migration_safe(evidence."creditoId",source."recordingId")
      AND NOT EXISTS (SELECT 1 FROM public."CreditApprovalCallEvidenceSeal" existing
        WHERE existing."evidenceRevisionId"=evidence."id")
    ON CONFLICT ("evidenceRevisionId") DO NOTHING`,
  `INSERT INTO public."CreditApprovalCallReissueSeal"
      ("operationId","creditoId","recordingId","sourceRevision","sourceReviewHash","captureKind")
    SELECT operation."id",operation."creditoId",source."recordingId",operation."sourceRevision",source."sourceReviewHash",'MIGRATED'
    FROM public."CreditApprovalReissue" operation
    JOIN public."CreditApprovalReview" review ON review."creditoId"=operation."creditoId"
    CROSS JOIN LATERAL (
      SELECT MIN(candidate."recordingId"::text)::uuid AS "recordingId",
        MIN(candidate."sourceReviewHash") AS "sourceReviewHash"
      FROM (
        SELECT recording."id" AS "recordingId",recording."reviewHash" AS "sourceReviewHash"
        FROM public."CreditApprovalCallRecording" recording
        WHERE recording."creditoId"=operation."creditoId"
          AND recording."revision"=operation."sourceRevision"
          AND recording."createdAt"<=operation."requestedAt"
          AND public.credit_approval_effective_call_recording(
            operation."creditoId",operation."sourceRevision",recording."reviewHash")=recording."id"
      ) candidate
      HAVING COUNT(*)=1
    ) source
    WHERE public.credit_approval_call_reissue_transition_valid(
        operation."creditoId",operation."sourceRevision",review."revision")
      AND public.credit_approval_effective_call_recording(
        operation."creditoId",operation."sourceRevision",source."sourceReviewHash")=source."recordingId"
      AND public.credit_approval_call_reissue_is_current(operation."id")
      AND public.credit_approval_call_reissue_event_matches(operation."id",source."sourceReviewHash")
      AND public.credit_approval_call_reissue_terms_match(operation."id")
      AND public.credit_approval_call_contract_migration_safe(operation."creditoId",source."recordingId")
      AND NOT EXISTS (SELECT 1 FROM public."CreditApprovalCallReissueSeal" existing
        WHERE existing."operationId"=operation."id")
    ON CONFLICT ("operationId") DO NOTHING`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_continuation_insert()
    RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      current_review public."CreditApprovalReview"%ROWTYPE;
      event_type TEXT; event_item_id UUID; event_payload JSONB; event_credit_id INTEGER;
      item_key TEXT; item_status TEXT; item_version INTEGER; item_response_text TEXT;
      item_photo_hash TEXT; snapshot_photo_hash TEXT; current_photo_value TEXT; current_photo_hash TEXT;
      invalidation_count BIGINT; allowed_invalidation_count BIGINT; distinct_revision_count BIGINT;
    BEGIN
      -- The lock order remains Credit, then Review, matching upload, approval and settlement.
      PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'CALL_CONTINUATION_INVALID' USING ERRCODE='23514'; END IF;
      SELECT * INTO current_review FROM public."CreditApprovalReview"
        WHERE "creditoId"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND OR current_review."status"<>'PENDING' OR current_review."revision"<>NEW."targetRevision"
        THEN RAISE EXCEPTION 'CALL_CONTINUATION_INVALID' USING ERRCODE='23514'; END IF;
      IF public.credit_approval_effective_call_recording(
          NEW."creditoId",NEW."sourceRevision",NEW."sourceReviewHash") IS DISTINCT FROM NEW."recordingId"
        THEN RAISE EXCEPTION 'CALL_CONTINUATION_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
      SELECT novelty."creditoId",event."type",event."itemId",event."payload"
        INTO event_credit_id,event_type,event_item_id,event_payload
      FROM public."CreditApprovalNoveltyEvent" event
      JOIN public."CreditApprovalNovelty" novelty ON novelty."id"=event."noveltyId"
      WHERE event."id"=NEW."noveltyEventId" AND event."noveltyId"=NEW."noveltyId";
      IF NOT FOUND OR event_credit_id IS DISTINCT FROM NEW."creditoId"
        OR event_type NOT IN ('REPORTED','GENERAL_RESPONDED','PHOTO_RESPONDED','ANALYST_VERIFIED')
        THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;

      SELECT COUNT(*),
        COUNT(*) FILTER (WHERE "eventType"='INVALIDATED' AND "reason"='NOVELTY_CHANGED'),
        COUNT(DISTINCT "revision")
      INTO invalidation_count,allowed_invalidation_count,distinct_revision_count
      FROM public."CreditApprovalEvent"
      WHERE "creditoId"=NEW."creditoId"
        AND "revision">NEW."sourceRevision" AND "revision"<=NEW."targetRevision";

      IF event_type IN ('REPORTED','GENERAL_RESPONDED') THEN
        IF NEW."sourceReviewHash"<>NEW."targetReviewHash"
          OR invalidation_count<>(NEW."targetRevision"-NEW."sourceRevision")
          OR allowed_invalidation_count<>invalidation_count
          OR distinct_revision_count<>invalidation_count
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
        IF event_type='REPORTED' THEN
          IF event_item_id IS NOT NULL OR event_payload->>'reviewRevision' IS DISTINCT FROM NEW."sourceRevision"::text
            THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;
        ELSE
          IF NEW."targetRevision"<>NEW."sourceRevision"+1 OR event_item_id IS NULL
            THEN RAISE EXCEPTION 'CALL_CONTINUATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
          SELECT "key","status","responsePhotoHash" INTO item_key,item_status,item_photo_hash
          FROM public."CreditApprovalNoveltyItem"
          WHERE "id"=event_item_id AND "noveltyId"=NEW."noveltyId";
          IF NOT FOUND OR item_key<>'GENERAL' OR item_status<>'RESPONDED'
            OR event_payload->>'key' IS DISTINCT FROM 'GENERAL'
            THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;
        END IF;
      ELSIF event_type='ANALYST_VERIFIED' THEN
        IF NEW."targetRevision"<>NEW."sourceRevision"+1
          OR NEW."sourceReviewHash"<>NEW."targetReviewHash"
          OR invalidation_count<>1 OR allowed_invalidation_count<>1 OR distinct_revision_count<>1
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
        IF event_item_id IS NULL
          OR NOT (event_payload ?& ARRAY['key','note','itemVersion','reviewRevision','reviewHash'])
          OR (SELECT COUNT(*) FROM jsonb_object_keys(event_payload))<>5
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;
        SELECT "key","status","version","responseText","responsePhotoHash"
          INTO item_key,item_status,item_version,item_response_text,item_photo_hash
        FROM public."CreditApprovalNoveltyItem"
        WHERE "id"=event_item_id AND "noveltyId"=NEW."noveltyId";
        IF NOT FOUND OR item_status<>'VERIFIED'
          OR event_payload->>'key' IS DISTINCT FROM item_key
          OR event_payload->>'note' IS DISTINCT FROM item_response_text
          OR event_payload->>'itemVersion' IS DISTINCT FROM (item_version-1)::text
          OR event_payload->>'reviewRevision' IS DISTINCT FROM NEW."sourceRevision"::text
          OR event_payload->>'reviewHash' IS DISTINCT FROM NEW."sourceReviewHash"
          OR (item_key='GENERAL' AND item_photo_hash IS NOT NULL)
          OR (item_key<>'GENERAL' AND (item_photo_hash IS NULL OR item_photo_hash !~ '^[a-f0-9]{64}$'))
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;
        IF item_key<>'GENERAL' THEN
          SELECT CASE item_key
            WHEN 'cedula-frente' THEN "contratoCedulaFrenteDataUrl"
            WHEN 'cedula-posterior' THEN "contratoCedulaRespaldoDataUrl"
            WHEN 'selfie-cedula' THEN "iphoneSelfieCedulaDataUrl"
            WHEN 'foto-entrega' THEN "fotoEntregaDataUrl"
            WHEN 'foto-remision' THEN "fotoRemisionDataUrl"
          END INTO current_photo_value FROM public."Credito" WHERE "id"=NEW."creditoId";
          IF current_photo_value IS NULL
            THEN RAISE EXCEPTION 'CALL_CONTINUATION_PHOTO_INVALID' USING ERRCODE='23514'; END IF;
          IF current_photo_value ~* '^data:image/(png|jpe?g|webp);base64,[A-Za-z0-9+/]*={0,2}$' THEN
            current_photo_hash:=encode(sha256(decode(split_part(current_photo_value,',',2),'base64')),'hex');
          ELSE
            current_photo_hash:=encode(sha256(convert_to(current_photo_value,'UTF8')),'hex');
          END IF;
          IF current_photo_hash IS DISTINCT FROM item_photo_hash
            THEN RAISE EXCEPTION 'CALL_CONTINUATION_PHOTO_INVALID' USING ERRCODE='23514'; END IF;
        END IF;
      ELSE
        IF NEW."targetRevision"<>NEW."sourceRevision"+2
          OR NEW."sourceReviewHash"=NEW."targetReviewHash"
          OR invalidation_count<>2 OR distinct_revision_count<>2
          OR NOT EXISTS (SELECT 1 FROM public."CreditApprovalEvent"
            WHERE "creditoId"=NEW."creditoId" AND "revision"=NEW."sourceRevision"+1
              AND "eventType"='INVALIDATED' AND "reason"='CREDIT_DOCUMENTATION_CHANGED')
          OR NOT EXISTS (SELECT 1 FROM public."CreditApprovalEvent"
            WHERE "creditoId"=NEW."creditoId" AND "revision"=NEW."targetRevision"
              AND "eventType"='INVALIDATED' AND "reason"='NOVELTY_CHANGED')
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
        SELECT "key","status","responsePhotoHash" INTO item_key,item_status,item_photo_hash
        FROM public."CreditApprovalNoveltyItem"
        WHERE "id"=event_item_id AND "noveltyId"=NEW."noveltyId";
        IF NOT FOUND OR item_key='GENERAL' OR item_status<>'RESPONDED'
          OR item_photo_hash IS NULL OR event_payload->>'key' IS DISTINCT FROM item_key
          OR event_payload->>'nextSha256' IS DISTINCT FROM item_photo_hash
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_EVENT_INVALID' USING ERRCODE='23514'; END IF;
        SELECT CASE item_key
          WHEN 'cedula-frente' THEN "contratoSnapshot" #>> '{evidencia,cedulaFrente,sha256}'
          WHEN 'cedula-posterior' THEN "contratoSnapshot" #>> '{evidencia,cedulaRespaldo,sha256}'
          WHEN 'selfie-cedula' THEN "contratoSnapshot" #>> '{evidencia,selfieConCedula,sha256}'
          WHEN 'foto-entrega' THEN "contratoSnapshot" #>> '{evidencia,fotoEntrega,sha256}'
          WHEN 'foto-remision' THEN "contratoSnapshot" #>> '{evidencia,fotoRemision,sha256}'
        END INTO snapshot_photo_hash FROM public."Credito" WHERE "id"=NEW."creditoId";
        IF snapshot_photo_hash IS DISTINCT FROM item_photo_hash
          THEN RAISE EXCEPTION 'CALL_CONTINUATION_PHOTO_INVALID' USING ERRCODE='23514'; END IF;
      END IF;
      NEW."createdAt":=CURRENT_TIMESTAMP AT TIME ZONE 'UTC';
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallContinuation_insert_guard"
    BEFORE INSERT ON public."CreditApprovalCallContinuation"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_continuation_insert()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallContinuation_immutable"
    BEFORE UPDATE OR DELETE ON public."CreditApprovalCallContinuation"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallContinuation_no_truncate"
    BEFORE TRUNCATE ON public."CreditApprovalCallContinuation"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_recording_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE current_review public."CreditApprovalReview"%ROWTYPE; previous_time TIMESTAMP(3);
    BEGIN
      PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
      SELECT * INTO current_review FROM public."CreditApprovalReview" WHERE "creditoId"=NEW."creditoId" FOR UPDATE;
      IF NOT FOUND OR current_review."status"<>'PENDING' OR current_review."revision"<>NEW."revision"
        OR NOT public.credit_approval_is_required(NEW."creditoId")
        OR EXISTS (SELECT 1 FROM public."LiquidacionAliadoCredito" WHERE "creditoId"=NEW."creditoId")
        OR EXISTS (SELECT 1 FROM public."Credito" WHERE "id"=NEW."creditoId" AND UPPER(BTRIM(COALESCE("estado",''))) IN ('ANULADO','ANULADA','CANCELADO','CANCELADA'))
        OR EXISTS (SELECT 1 FROM public."Credito" credit JOIN public."Sede" site ON site."id"=credit."sedeId"
          JOIN public."Aliado" ally ON ally."id"=site."aliadoId" WHERE credit."id"=NEW."creditoId" AND UPPER(BTRIM(ally."codigo"))='FINSERPAY')
        OR EXISTS (SELECT 1 FROM public."CreditApprovalReissue" WHERE "creditoId"=NEW."creditoId"
          AND "status" IN ('PREPARING','DISPATCHING','AWAITING_SIGNATURE','UNCERTAIN'))
        THEN RAISE EXCEPTION 'CALL_RECORDING_NOT_ALLOWED' USING ERRCODE='23514'; END IF;
      SELECT MAX("createdAt") INTO previous_time FROM public."CreditApprovalCallRecording" WHERE "creditoId"=NEW."creditoId";
      -- Strict ordering survives millisecond precision and transactions started earlier.
      NEW."createdAt":=GREATEST(clock_timestamp() AT TIME ZONE 'UTC',previous_time+INTERVAL '1 millisecond');
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallRecording_insert_guard" BEFORE INSERT ON public."CreditApprovalCallRecording"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_recording_insert()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallRecording_immutable" BEFORE UPDATE OR DELETE ON public."CreditApprovalCallRecording"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalCallRecording_no_truncate" BEFORE TRUNCATE ON public."CreditApprovalCallRecording"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation()`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_actor_can_skip_call_recording(
      actor_kind TEXT, actor_user_id INTEGER)
    RETURNS BOOLEAN LANGUAGE plpgsql VOLATILE AS $$
    BEGIN
      IF actor_kind IS DISTINCT FROM 'USER' OR actor_user_id IS NULL THEN RETURN FALSE; END IF;
      PERFORM 1
      FROM public."Usuario" account
      JOIN public."Rol" user_role ON user_role."id"=account."rolId"
      JOIN public."Sede" site ON site."id"=account."sedeId"
      JOIN public."Aliado" ally ON ally."id"=site."aliadoId"
      WHERE account."id"=actor_user_id
        AND account."activo" IS TRUE
        AND site."activa" IS TRUE
        AND ally."activo" IS TRUE
        AND UPPER(BTRIM(user_role."nombre"))='ADMIN'
        AND UPPER(BTRIM(ally."codigo"))='FINSERPAY'
      FOR SHARE OF account,user_role,site,ally;
      RETURN FOUND;
    END $$`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_require_call_recording() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE latest_id UUID;
    BEGIN
      IF NEW."status"='PENDING' THEN NEW."callRecordingId":=NULL; RETURN NEW; END IF;
      IF NEW."status"<>'APPROVED' THEN RETURN NEW; END IF;
      -- A neutral write cannot turn an existing approval into a new decision.
      IF TG_OP='UPDATE' AND OLD."status"='APPROVED' AND
        ROW(NEW."creditoId",NEW."revision",NEW."approvedRevision",NEW."approvedAt",NEW."reviewHash",NEW."approvedByUserId",NEW."approvedByName",
          NEW."approvedByKind",NEW."approvedByGrantId",NEW."approvedBySessionId",NEW."callRecordingId") IS NOT DISTINCT FROM
        ROW(OLD."creditoId",OLD."revision",OLD."approvedRevision",OLD."approvedAt",OLD."reviewHash",OLD."approvedByUserId",OLD."approvedByName",
          OLD."approvedByKind",OLD."approvedByGrantId",OLD."approvedBySessionId",OLD."callRecordingId") THEN RETURN NEW; END IF;
      SELECT public.credit_approval_effective_call_recording(
        NEW."creditoId",NEW."revision",NEW."reviewHash") INTO latest_id;
      IF latest_id IS NOT NULL THEN
        IF NEW."callRecordingId" IS NULL OR NEW."callRecordingId"<>latest_id
          THEN RAISE EXCEPTION 'CALL_RECORDING_REQUIRED' USING ERRCODE='23514'; END IF;
      ELSIF NEW."callRecordingId" IS NOT NULL
        OR NOT public.credit_approval_actor_can_skip_call_recording(
          NEW."approvedByKind",NEW."approvedByUserId") THEN
        RAISE EXCEPTION 'CALL_RECORDING_REQUIRED' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalReview_call_required" BEFORE INSERT OR UPDATE ON public."CreditApprovalReview"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_require_call_recording()`,
  `CREATE OR REPLACE FUNCTION public.credit_approval_call_event() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE current_review public."CreditApprovalReview"%ROWTYPE;
    BEGIN
    IF NEW."eventType"='APPROVED' THEN
      SELECT * INTO current_review FROM public."CreditApprovalReview"
        WHERE "creditoId"=NEW."creditoId" AND "status"='APPROVED' AND "revision"=NEW."revision"
          AND "reviewHash"=NEW."reviewHash" AND "reviewHashVersion"=NEW."reviewHashVersion"
          AND "approvedHashVersion"=NEW."reviewHashVersion" FOR SHARE;
      IF NOT FOUND
        THEN RAISE EXCEPTION 'CALL_RECORDING_EVENT_REQUIRED' USING ERRCODE='23514'; END IF;
      IF NEW."callRecordingId" IS NULL THEN
        IF current_review."callRecordingId" IS NOT NULL
          OR NOT public.credit_approval_actor_can_skip_call_recording(
            current_review."approvedByKind",current_review."approvedByUserId")
          OR ROW(NEW."actorKind",NEW."actorUserId",NEW."actorName",NEW."actorGrantId",NEW."actorSessionId") IS DISTINCT FROM
            ROW(current_review."approvedByKind",current_review."approvedByUserId",current_review."approvedByName",
              current_review."approvedByGrantId",current_review."approvedBySessionId")
          THEN RAISE EXCEPTION 'CALL_RECORDING_EVENT_REQUIRED' USING ERRCODE='23514'; END IF;
      ELSIF current_review."callRecordingId" IS DISTINCT FROM NEW."callRecordingId" THEN
        RAISE EXCEPTION 'CALL_RECORDING_EVENT_REQUIRED' USING ERRCODE='23514';
      END IF;
    ELSIF NEW."callRecordingId" IS NOT NULL THEN
      RAISE EXCEPTION 'CALL_RECORDING_EVENT_INVALID' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END $$`,
  `CREATE OR REPLACE TRIGGER "CreditApprovalEvent_call_recording" BEFORE INSERT ON public."CreditApprovalEvent"
    FOR EACH ROW EXECUTE FUNCTION public.credit_approval_call_event()`,
];
export async function installCreditApprovalCallSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-credit-approval-call-schema'))");
    for (const statement of creditApprovalCallSchemaStatements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
