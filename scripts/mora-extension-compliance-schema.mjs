/** Prospective compliance ledger. It deliberately never changes device protection dates/statuses. */
export function moraExtensionComplianceSchemaStatements() {
  return [
    `CREATE TABLE IF NOT EXISTS "MoraExtensionCompliancePolicy" (
      id INTEGER PRIMARY KEY CHECK(id=1), "graceDays" INTEGER NOT NULL CHECK("graceDays" BETWEEN 0 AND 30),
      "restrictionDays" INTEGER NOT NULL CHECK("restrictionDays" BETWEEN 1 AND 365),
      version INTEGER NOT NULL DEFAULT 1, "effectiveFrom" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `INSERT INTO "MoraExtensionCompliancePolicy"(id,"graceDays","restrictionDays") VALUES(1,2,30) ON CONFLICT DO NOTHING`,
    `ALTER TABLE "CreditMoraExceptionRequest" ADD COLUMN IF NOT EXISTS "compliancePromiseAmount" NUMERIC(20,2)`,
    `ALTER TABLE "CreditMoraExceptionRequest" ADD COLUMN IF NOT EXISTS "centralComplianceAuthorization" JSONB`,
    `CREATE TABLE IF NOT EXISTS "CreditMoraExtensionCompliance" (
      "requestId" UUID PRIMARY KEY REFERENCES "CreditMoraExceptionRequest"(id) ON DELETE RESTRICT,
      "creditoId" INTEGER NOT NULL REFERENCES "Credito"(id) ON DELETE RESTRICT,
      "customerKey" TEXT NOT NULL, "approvedAt" TIMESTAMPTZ NOT NULL, "expiresOn" DATE NOT NULL,
      "promiseAmount" NUMERIC(20,2) NOT NULL CHECK("promiseAmount">0),
      "graceDays" INTEGER NOT NULL, "restrictionDays" INTEGER NOT NULL, "policyVersion" INTEGER NOT NULL,
      "toleranceEndsOn" DATE NOT NULL, "breachedOn" DATE, "enabledOn" DATE,
      state TEXT NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','FULFILLED','BREACHED','WAIVED','CANCELLED')),
      "baselinePaymentIds" INTEGER[] NOT NULL DEFAULT '{}', "paidTowardPromise" NUMERIC(20,2) NOT NULL DEFAULT 0,
      "paymentDateReview" BOOLEAN NOT NULL DEFAULT FALSE,
      "evaluatedAt" TIMESTAMPTZ, notification JSONB,
      "releasedByUserId" INTEGER REFERENCES "Usuario"(id) ON DELETE RESTRICT,
      "releasedByName" TEXT, "releaseReason" TEXT, "releasedAt" TIMESTAMPTZ,
      CHECK ((state<>'WAIVED') OR ("releasedByUserId" IS NOT NULL AND length(trim("releaseReason"))>=5)))`,
    // IF NOT EXISTS on ALTER TABLE still takes an exclusive lock. On a warm schema
    // avoid DDL on both tables. For upgrades follow the same order as refresh.
    `DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='"CreditMoraExtensionCompliance"'::regclass
        AND attname='paymentDateReview' AND attnum>0 AND NOT attisdropped) THEN
        ALTER TABLE "CreditMoraExtensionCompliance" ADD COLUMN IF NOT EXISTS "paymentDateReview" BOOLEAN NOT NULL DEFAULT FALSE;
      END IF;
      IF to_regclass('"CreditMoraExtensionCompliance_customer"') IS NULL THEN
        CREATE INDEX IF NOT EXISTS "CreditMoraExtensionCompliance_customer" ON "CreditMoraExtensionCompliance"("customerKey","enabledOn");
      END IF;
      IF to_regclass('"CreditMoraExtensionCompliance_due"') IS NULL THEN
        CREATE INDEX IF NOT EXISTS "CreditMoraExtensionCompliance_due" ON "CreditMoraExtensionCompliance"("evaluatedAt") WHERE state NOT IN ('WAIVED','CANCELLED');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='"CreditoAbono"'::regclass
        AND attname='fechaEfectivaPagoVerificada' AND attnum>0 AND NOT attisdropped) THEN
        ALTER TABLE "CreditoAbono" ADD COLUMN IF NOT EXISTS "fechaEfectivaPagoVerificada" BOOLEAN NOT NULL DEFAULT TRUE;
      END IF;
    END $$`,
    `CREATE TABLE IF NOT EXISTS "MoraExtensionComplianceEvent" (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), "requestId" UUID REFERENCES "CreditMoraExtensionCompliance"("requestId"),
      action TEXT NOT NULL, payload JSONB NOT NULL, "actorUserId" INTEGER REFERENCES "Usuario"(id),
      "actorName" TEXT NOT NULL, "idempotencyKey" UUID UNIQUE, "requestHash" TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    `DROP TRIGGER IF EXISTS "MoraExtensionComplianceEvent_immutable" ON "MoraExtensionComplianceEvent"`,
    `CREATE TRIGGER "MoraExtensionComplianceEvent_immutable" BEFORE UPDATE OR DELETE OR TRUNCATE
      ON "MoraExtensionComplianceEvent" FOR EACH STATEMENT EXECUTE FUNCTION public.mora_exception_history_immutable()`,
    `CREATE OR REPLACE FUNCTION public.mora_compliance_customer_key(credit_id INTEGER) RETURNS TEXT AS $$
      SELECT CASE WHEN NULLIF(regexp_replace(upper(trim(COALESCE("clienteDocumento",''))),'[.[:space:]-]','','g'),'') IS NOT NULL
        THEN 'document:'||regexp_replace(upper(trim("clienteDocumento")),'[.[:space:]-]','','g') ELSE 'credit:'||id::text END
      FROM "Credito" WHERE id=credit_id;
    $$ LANGUAGE SQL STABLE`,
    `CREATE OR REPLACE FUNCTION public.mora_compliance_notice_at(clock_at TIMESTAMPTZ) RETURNS TIMESTAMPTZ AS $$
      SELECT CASE
        WHEN (clock_at AT TIME ZONE 'America/Bogota')::time<'10:00'::time THEN
          ((clock_at AT TIME ZONE 'America/Bogota')::date+'10:00'::time) AT TIME ZONE 'America/Bogota'
        WHEN (clock_at AT TIME ZONE 'America/Bogota')::time<'11:00'::time THEN clock_at
        ELSE ((clock_at AT TIME ZONE 'America/Bogota')::date+1+'10:00'::time) AT TIME ZONE 'America/Bogota'
      END;
    $$ LANGUAGE SQL STABLE STRICT`,
    // fechaAbono is an effective UTC timestamp (Prisma timestamp without time zone), not ingestion time.
    `CREATE OR REPLACE FUNCTION public.mora_compliance_refresh(customer_key TEXT, clock_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP)
      RETURNS VOID AS $$
      DECLARE item RECORD; paid NUMERIC; unknown_paid NUMERIC; payment_review BOOLEAN; next_state TEXT; today DATE=(clock_at AT TIME ZONE 'America/Bogota')::date;
        breach DATE; enabled DATE; intent JSONB; customer JSONB;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtextextended(customer_key,3042026));
        FOR item IN SELECT * FROM "CreditMoraExtensionCompliance" WHERE "customerKey"=customer_key
          AND state NOT IN ('WAIVED','CANCELLED') ORDER BY "requestId" FOR UPDATE LOOP
          SELECT COALESCE(SUM(round(p.valor::numeric,2)) FILTER(WHERE p."fechaEfectivaPagoVerificada"
                AND p."fechaAbono">=((item."approvedAt" AT TIME ZONE 'America/Bogota')::date::timestamp AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'
                AND p."fechaAbono"<((item."toleranceEndsOn"+1)::timestamp AT TIME ZONE 'America/Bogota') AT TIME ZONE 'UTC'),0),
              COALESCE(SUM(round(p.valor::numeric,2)) FILTER(WHERE NOT p."fechaEfectivaPagoVerificada"),0)
            INTO paid,unknown_paid FROM "CreditoAbono" p
            WHERE p."creditoId"=item."creditoId" AND upper(trim(p.estado))='ACTIVO' AND p."anuladoAt" IS NULL AND p.valor>0
              AND NOT(p.id=ANY(item."baselinePaymentIds"));
          -- A missing date may defer the original finding, never reopen a
          -- restriction whose complete calendar term has already elapsed.
          payment_review=paid<item."promiseAmount" AND paid+unknown_paid>=item."promiseAmount"
            AND (item."enabledOn" IS NULL OR today<item."enabledOn");
          next_state=CASE WHEN paid>=item."promiseAmount" THEN 'FULFILLED'
            WHEN payment_review THEN 'PENDING'
            WHEN today>item."toleranceEndsOn" THEN 'BREACHED' ELSE 'PENDING' END;
          breach=item."breachedOn"; enabled=item."enabledOn"; intent=item.notification;
          IF next_state='BREACHED' THEN
            breach=COALESCE(breach,item."toleranceEndsOn"+1); enabled=COALESCE(enabled,breach+item."restrictionDays");
            IF intent IS NULL AND today<enabled THEN
              SELECT to_jsonb(c) INTO customer FROM "Credito" c WHERE c.id=item."creditoId";
              intent=jsonb_build_object('status','PENDING','name',customer->>'clienteNombre','phone',customer->>'clienteTelefono',
                'breachedOn',breach,'enabledOn',enabled,'restrictionDays',item."restrictionDays",'createdAt',clock_at,
                'sentAt',NULL,'error',NULL,'attempts',0,'operationKey',NULL,'nextAttemptAt',public.mora_compliance_notice_at(clock_at),'leaseToken',NULL,'leaseUntil',NULL);
            ELSIF intent->>'status'='CANCELLED' AND intent->>'error' IN ('PAYMENT_EFFECTIVE_WITHIN_DEADLINE','PAYMENT_EFFECTIVE_DATE_UNVERIFIED') AND today<enabled THEN
              -- Preserve attempt and operation identity: a provider receipt may
              -- already exist and must be reconciled before any further send.
              intent=intent||jsonb_build_object('status','PENDING','nextAttemptAt',public.mora_compliance_notice_at(clock_at),
                'leaseToken',NULL,'leaseUntil',NULL,'error',NULL);
            END IF;
          ELSIF intent IS NOT NULL AND intent->>'status'<>'SENT' THEN
            intent=intent||jsonb_build_object('status','CANCELLED','nextAttemptAt',NULL,
              'error',CASE WHEN payment_review THEN 'PAYMENT_EFFECTIVE_DATE_UNVERIFIED' ELSE 'PAYMENT_EFFECTIVE_WITHIN_DEADLINE' END);
          END IF;
          IF next_state IS DISTINCT FROM item.state OR payment_review IS DISTINCT FROM item."paymentDateReview" THEN
            INSERT INTO "MoraExtensionComplianceEvent"("requestId",action,payload,"actorName","createdAt")
              VALUES(item."requestId",CASE WHEN payment_review THEN 'PAYMENT_DATE_REVIEW'
                WHEN next_state='FULFILLED' AND (item.state='BREACHED' OR item."paymentDateReview") THEN 'PAYMENT_RECONCILED' ELSE next_state END,
                jsonb_build_object('from',item.state,'to',next_state,'paidTowardPromise',paid,'promiseAmount',item."promiseAmount",
                  'breachedOn',breach,'enabledOn',enabled,'evaluatedAt',clock_at,'paymentDateReview',payment_review,'unknownPaymentAmount',unknown_paid),'Sistema',clock_at);
          END IF;
          UPDATE "CreditMoraExtensionCompliance" SET state=next_state,"paidTowardPromise"=paid,"breachedOn"=breach,
            "enabledOn"=enabled,notification=intent,"paymentDateReview"=payment_review,"evaluatedAt"=clock_at WHERE "requestId"=item."requestId";
        END LOOP;
      END; $$ LANGUAGE plpgsql`,
    `CREATE OR REPLACE FUNCTION public.mora_compliance_request_guard() RETURNS trigger AS $$
      DECLARE key TEXT; policy RECORD; blocking_ids TEXT[]; primary_blocker TEXT; blocking_phase TEXT;
        payment_review BOOLEAN; central_authorization JSONB; authorized_ids TEXT[]; actor_name TEXT; authorized_at TIMESTAMPTZ;
      BEGIN
        IF TG_OP='UPDATE' THEN
          IF OLD."centralComplianceAuthorization" IS DISTINCT FROM NEW."centralComplianceAuthorization" THEN
            RAISE EXCEPTION 'La autorización central de cumplimiento es inmutable' USING ERRCODE='23514';
          END IF;
          IF EXISTS(SELECT 1 FROM "CreditMoraExtensionCompliance" WHERE "requestId"=OLD.id)
            AND (OLD."promiseAmount" IS DISTINCT FROM NEW."promiseAmount"
              OR OLD."compliancePromiseAmount" IS DISTINCT FROM NEW."compliancePromiseAmount"
              OR NEW."expiresOn" IS NULL) THEN
            RAISE EXCEPTION 'El compromiso aprobado se conserva en el historial de cumplimiento' USING ERRCODE='23514';
          END IF;
        END IF;
        IF TG_OP='INSERT' AND NEW."centralComplianceAuthorization" IS NOT NULL
          AND (NEW.status<>'APPROVED' OR NEW.source<>'CENTRAL_DIRECT') THEN
          RAISE EXCEPTION 'La autorización de cumplimiento sólo corresponde a una nueva decisión central' USING ERRCODE='23514';
        END IF;
        IF NEW.status NOT IN ('PENDING','APPROVED') THEN RETURN NEW; END IF;
        IF TG_OP='UPDATE' THEN
          IF OLD.status=NEW.status AND OLD."expiresOn" IS NOT DISTINCT FROM NEW."expiresOn" THEN RETURN NEW; END IF;
        END IF;
        key=public.mora_compliance_customer_key(NEW."creditoId");
        PERFORM public.mora_compliance_refresh(key);
        SELECT COALESCE(array_agg(c."requestId"::text ORDER BY c."requestId"),'{}'::text[]),COALESCE(bool_or(c."paymentDateReview"),FALSE)
          INTO blocking_ids,payment_review FROM "CreditMoraExtensionCompliance" c WHERE c."customerKey"=key AND c.state NOT IN ('WAIVED','CANCELLED')
          AND ((c."paymentDateReview" AND (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date<COALESCE(c."enabledOn",c."toleranceEndsOn"+1+c."restrictionDays"))
            OR (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date>c."expiresOn" AND (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date<=c."toleranceEndsOn"
            OR c.state='BREACHED' AND (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date<c."enabledOn");
        central_authorization=NEW."centralComplianceAuthorization";
        IF cardinality(blocking_ids)>0 THEN
          IF TG_OP<>'INSERT' OR NEW.source<>'CENTRAL_DIRECT' OR NEW.status<>'APPROVED' OR central_authorization IS NULL OR payment_review THEN
            RAISE EXCEPTION 'MORA_PRORROGA_RESTRICTED: El cliente tiene una restricción o tolerancia de cumplimiento vigente' USING ERRCODE='23514';
          END IF;
          SELECT c."requestId"::text,CASE WHEN c.state='BREACHED' THEN 'RESTRICTED' ELSE 'TOLERANCE' END
            INTO primary_blocker,blocking_phase FROM "CreditMoraExtensionCompliance" c WHERE c."requestId"::text=ANY(blocking_ids)
            ORDER BY CASE WHEN c.state='BREACHED' THEN 0 ELSE 1 END,c."enabledOn" DESC NULLS LAST,c."requestId" LIMIT 1;
          IF jsonb_typeof(central_authorization) IS DISTINCT FROM 'object' THEN
            RAISE EXCEPTION 'La autorización central de cumplimiento es inválida' USING ERRCODE='23514';
          END IF;
          IF (SELECT count(*) FROM jsonb_object_keys(central_authorization))<>10
            OR NOT (central_authorization ?& ARRAY['newRequestId','creditId','blockedRequestId','blockingRequestIds','phase','reason','requestReason','authorizedByUserId','authorizedByName','authorizedAt'])
            OR jsonb_typeof(central_authorization->'newRequestId') IS DISTINCT FROM 'string'
            OR central_authorization->>'newRequestId' IS DISTINCT FROM NEW.id::text
            OR jsonb_typeof(central_authorization->'creditId') IS DISTINCT FROM 'number'
            OR central_authorization->>'creditId' IS DISTINCT FROM NEW."creditoId"::text
            OR jsonb_typeof(central_authorization->'blockedRequestId') IS DISTINCT FROM 'string'
            OR central_authorization->>'blockedRequestId' IS DISTINCT FROM primary_blocker
            OR central_authorization->>'phase' IS DISTINCT FROM blocking_phase
            OR jsonb_typeof(central_authorization->'reason') IS DISTINCT FROM 'string'
            OR length(trim(central_authorization->>'reason')) NOT BETWEEN 5 AND 1000
            OR central_authorization->>'reason' IS DISTINCT FROM trim(central_authorization->>'reason')
            OR jsonb_typeof(central_authorization->'requestReason') IS DISTINCT FROM 'string'
            OR central_authorization->>'requestReason' IS DISTINCT FROM NEW.reason
            OR jsonb_typeof(central_authorization->'authorizedByUserId') IS DISTINCT FROM 'number'
            OR central_authorization->>'authorizedByUserId' IS DISTINCT FROM NEW."createdByUserId"::text
            OR NEW."createdByUserId" IS DISTINCT FROM NEW."decidedByUserId"
            OR jsonb_typeof(central_authorization->'authorizedByName') IS DISTINCT FROM 'string'
            OR central_authorization->>'authorizedByName' IS DISTINCT FROM NEW."createdByName"
            OR NEW."createdByName" IS DISTINCT FROM NEW."decidedByName"
            OR jsonb_typeof(central_authorization->'authorizedAt') IS DISTINCT FROM 'string'
            OR (central_authorization->>'authorizedAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{6}Z$'
            OR jsonb_typeof(central_authorization->'blockingRequestIds') IS DISTINCT FROM 'array' THEN
            RAISE EXCEPTION 'La autorización central no corresponde a esta operación' USING ERRCODE='23514';
          END IF;
          IF EXISTS(SELECT 1 FROM jsonb_array_elements(central_authorization->'blockingRequestIds') v
            WHERE jsonb_typeof(v) IS DISTINCT FROM 'string') THEN
            RAISE EXCEPTION 'Los antecedentes de la autorización central son inválidos' USING ERRCODE='23514';
          END IF;
          SELECT array_agg(v#>>'{}' ORDER BY v#>>'{}') INTO authorized_ids
            FROM jsonb_array_elements(central_authorization->'blockingRequestIds') v;
          IF authorized_ids IS DISTINCT FROM blocking_ids THEN
            RAISE EXCEPTION 'Los antecedentes de cumplimiento cambiaron; se requiere nueva autorización' USING ERRCODE='23514';
          END IF;
          BEGIN authorized_at=(central_authorization->>'authorizedAt')::timestamptz;
          EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
            RAISE EXCEPTION 'La fecha de autorización central es inválida' USING ERRCODE='23514';
          END;
          IF authorized_at IS DISTINCT FROM CURRENT_TIMESTAMP OR authorized_at IS DISTINCT FROM NEW."createdAt"
            OR authorized_at IS DISTINCT FROM NEW."decidedAt" THEN
            RAISE EXCEPTION 'La autorización central no corresponde al momento de esta operación' USING ERRCODE='23514';
          END IF;
          SELECT u.nombre INTO actor_name FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
            JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
            WHERE u.id=NEW."createdByUserId" AND u.activo=TRUE AND s.activa=TRUE AND a.activo=TRUE
              AND upper(trim(r.nombre))='ADMIN' AND upper(trim(a.codigo))='FINSERPAY' FOR SHARE OF u,r,s,a;
          IF actor_name IS NULL OR actor_name IS DISTINCT FROM NEW."createdByName" THEN
            RAISE EXCEPTION 'La autorización requiere administrador central vigente de FINSER PAY' USING ERRCODE='23514';
          END IF;
        ELSIF central_authorization IS NOT NULL AND TG_OP='INSERT' THEN
          RAISE EXCEPTION 'La autorización ya no corresponde a un bloqueo vigente' USING ERRCODE='23514';
        END IF;
        -- Keep the notice and the compliance snapshot on the same policy
        -- version even when the central configuration changes concurrently.
        SELECT * INTO policy FROM "MoraExtensionCompliancePolicy" WHERE id=1 FOR SHARE;
        IF NEW."createdAt">=policy."effectiveFrom" AND NEW.status='APPROVED' THEN
          IF NEW.type='PRORROGA' AND NEW."expiresOn" IS NULL THEN
            RAISE EXCEPTION 'La nueva prórroga requiere fecha de vencimiento' USING ERRCODE='23514';
          END IF;
          IF NEW."expiresOn" IS NOT NULL AND COALESCE(NEW."promiseAmount",NEW."compliancePromiseAmount",0)<=0 THEN
            RAISE EXCEPTION 'La nueva prórroga requiere un compromiso verificable' USING ERRCODE='23514';
          END IF;
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS "CreditMoraExceptionRequest_compliance_guard" ON "CreditMoraExceptionRequest"`,
    `CREATE TRIGGER "CreditMoraExceptionRequest_compliance_guard" BEFORE INSERT OR UPDATE OF status,"expiresOn","promiseAmount","compliancePromiseAmount","centralComplianceAuthorization"
      ON "CreditMoraExceptionRequest" FOR EACH ROW EXECUTE FUNCTION public.mora_compliance_request_guard()`,
    `CREATE OR REPLACE FUNCTION public.mora_compliance_capture() RETURNS trigger AS $$
      DECLARE policy RECORD; key TEXT;
      BEGIN
        SELECT * INTO policy FROM "MoraExtensionCompliancePolicy" WHERE id=1;
        IF NEW."createdAt"<policy."effectiveFrom" THEN RETURN NEW; END IF;
        key=public.mora_compliance_customer_key(NEW."creditoId");
        IF NEW.status='APPROVED' AND NEW."expiresOn" IS NOT NULL THEN
          INSERT INTO "CreditMoraExtensionCompliance"("requestId","creditoId","customerKey","approvedAt","expiresOn","promiseAmount",
            "graceDays","restrictionDays","policyVersion","toleranceEndsOn","baselinePaymentIds")
          VALUES(NEW.id,NEW."creditoId",key,NEW."decidedAt",NEW."expiresOn",COALESCE(NEW."promiseAmount",NEW."compliancePromiseAmount"),
            policy."graceDays",policy."restrictionDays",policy.version,NEW."expiresOn"+policy."graceDays",
            ARRAY(SELECT id FROM "CreditoAbono" WHERE "creditoId"=NEW."creditoId" AND upper(trim(estado))='ACTIVO' AND "anuladoAt" IS NULL))
          ON CONFLICT("requestId") DO UPDATE SET "expiresOn"=EXCLUDED."expiresOn",
            "toleranceEndsOn"=EXCLUDED."expiresOn"+"CreditMoraExtensionCompliance"."graceDays"
            WHERE "CreditMoraExtensionCompliance".state IN ('PENDING','FULFILLED');
        ELSIF NEW.status IN ('CANCELLED','REPLACED','REJECTED') THEN
          UPDATE "CreditMoraExtensionCompliance" SET state='CANCELLED' WHERE "requestId"=NEW.id AND state IN ('PENDING','FULFILLED');
        END IF;
        RETURN NEW;
      END; $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS "CreditMoraExceptionRequest_compliance_capture" ON "CreditMoraExceptionRequest"`,
    `CREATE TRIGGER "CreditMoraExceptionRequest_compliance_capture" AFTER INSERT OR UPDATE OF status,"expiresOn"
      ON "CreditMoraExceptionRequest" FOR EACH ROW EXECUTE FUNCTION public.mora_compliance_capture()`,
    `CREATE OR REPLACE FUNCTION public.mora_compliance_payment_changed() RETURNS trigger AS $$
      BEGIN
        IF TG_OP<>'INSERT' THEN PERFORM public.mora_compliance_refresh(public.mora_compliance_customer_key(OLD."creditoId")); END IF;
        IF TG_OP<>'DELETE' THEN PERFORM public.mora_compliance_refresh(public.mora_compliance_customer_key(NEW."creditoId")); END IF;
        RETURN NULL;
      END; $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS "CreditoAbono_mora_compliance" ON "CreditoAbono"`,
    `CREATE TRIGGER "CreditoAbono_mora_compliance" AFTER INSERT OR UPDATE OR DELETE ON "CreditoAbono"
      FOR EACH ROW EXECUTE FUNCTION public.mora_compliance_payment_changed()`,
  ];
}
