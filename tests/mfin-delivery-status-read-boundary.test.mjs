import assert from 'node:assert/strict'
import test from 'node:test'
import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'

const sql=readFileSync(new URL('../scripts/movil-ai-mfin/delivery-status-read-boundary.sql',import.meta.url),'utf8')
const legacySql=sql.replace("  AND l.assessment_id=((SELECT finser_delivery_read.read_context())->>'assessmentId')::uuid","  AND l.draft_ref=(SELECT finser_delivery_read.read_context()->>'draftRef')\n  AND l.assessment_id=((SELECT finser_delivery_read.read_context())->>'assessmentId')::uuid").replace("\n  AND l.proof_source='institutional-verified';",';')
const upgradeView=sql.match(/CREATE VIEW finser_delivery_read\.preexisting_assessment_link WITH \(security_barrier=true\) AS[\s\S]*?;/)[0].replace(/^CREATE VIEW/,'CREATE OR REPLACE VIEW')
const caseRef='MFIN-'+'1'.repeat(32),assessment='11111111-1111-4111-8111-111111111111',scopeRef='MFIN-V-'+'2'.repeat(32),referralRef='PILOT-FINANCE-REF-AUTO-TURN-'+'3'.repeat(32),planDigest='4'.repeat(64)
const faceHash='5'.repeat(64),docHash='6'.repeat(64),otherHash='7'.repeat(64),actorRef='MFIN-O-'+'8'.repeat(32),fp='9'.repeat(64)
const binding={caseRef,scopeRef,referralRef,planDigest},scope={allyId:1,sedeId:2,userId:3,sellerId:4,role:'seller'},plan={device:'IPHONE',price:2,initial:1}
const context={draftId:12,draftRef:'MFIN-B-'+'a'.repeat(32),assessmentId:assessment,creditId:null,scope,consentEventRef:'MFIN-E-'+'b'.repeat(32),open:true,planMatches:true,officialFinalized:false,officialDeliverable:false,evidenceCount:0,enrollmentReviewId:null,aucoLinked:false,readAt:'2026-12-27T19:00:00.000Z'}
const payload={...binding,plan,holderBinding:{actorRef},expiresAt:'2099-01-01T00:00:00.000Z'}

test('existing SECURITY BARRIER views retain ACLs and exact scope after the verified historical-link replacement',async()=>{
  const db=new PGlite()
  try{
    await db.exec(`CREATE SCHEMA finser_movil_capture; CREATE ROLE finser_movil_capture_runtime NOLOGIN NOINHERIT; CREATE ROLE finser_mfin_delivery_reader_login LOGIN NOINHERIT;
      GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_capture_runtime;
      CREATE TABLE finser_movil_capture.provider_proof_receipt(case_ref text,ally_id bigint,kind text,subject_ref text,issued_at timestamptz,expires_at timestamptz,state text,payload_digest text,signature text);
      ALTER TABLE finser_movil_capture.provider_proof_receipt ENABLE ROW LEVEL SECURITY;
      CREATE POLICY scoped_receipt ON finser_movil_capture.provider_proof_receipt TO finser_movil_capture_runtime USING(ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
      GRANT SELECT ON finser_movil_capture.provider_proof_receipt TO finser_movil_capture_runtime;
      CREATE TABLE finser_movil_capture.preexisting_assessment_link(case_ref text,ally_id bigint,draft_id int,draft_ref text,assessment_id uuid,consent_event_ref text,result_ref text,expedient_ref text,review_digest text,holder_evidence_digest text,identity_binding_digest text,draft_binding_digest text,verified_at timestamptz,valid_until timestamptz,proof_source text);
      CREATE TABLE public."CreditoBorrador"(id int,estado text,"createdAt" timestamptz,"expiresAt" timestamptz,"closedAt" timestamptz,"creditoId" int,"usuarioId" int,"vendedorId" int,"sedeId" int,"clienteDocumento" text,imei text,payload jsonb,"dataCreditoAssessmentId" uuid,plataforma text);
      CREATE TABLE public."DataCreditoAssessment"(id uuid,"aliadoId" int,"userId" int,"sellerId" int,"sedeId" int,"consentAt" timestamptz,"createdAt" timestamptz);
      CREATE TABLE public."Credito"(id int,estado text,"deliverableReady" boolean,"contratoSnapshot" jsonb,"usuarioId" int,"vendedorId" int,"sedeId" int,imei text,"clienteDocumento" text,"contratoCedulaFrenteDataUrl" text,"contratoCedulaRespaldoDataUrl" text,"iphoneSelfieCedulaDataUrl" text,"fotoEntregaDataUrl" text,"fotoRemisionDataUrl" text);
      CREATE TABLE public."Usuario"(id int,activo boolean,"rolId" int,"sedeId" int); CREATE TABLE public."Rol"(id int,nombre text); CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean); CREATE TABLE public."Aliado"(id int,codigo text,activo boolean); CREATE TABLE public."Vendedor"(id int,activo boolean,"tipoPerfil" text); CREATE TABLE public."SedeVendedor"("vendedorId" int,"sedeId" int,activo boolean);
      CREATE TABLE public."AucoFactoryProcess"("draftId" int,"creditoId" int,"processUuid" uuid,state text,revision int,sealed text,"completedAt" timestamptz,"ticketHash" text,"mobileHash" text,"faceHash" text,"docHash" text);
      CREATE TABLE public."AucoWebhookInbox"("processHash" text,kind text,status text,finished boolean,"needsReview" boolean,"eventKey" text,"receivedAt" timestamptz);
      CREATE TABLE public."VeriffIdentityValidation"("draftId" int); CREATE TABLE public."FirmaSeguroProcess"(id int,"draftId" int,"createdAt" timestamptz,"supersededAt" timestamptz,"completedAt" timestamptz,"signedDocumentBase64" text,"draftPayload" jsonb); CREATE TABLE public."FirmaSeguroDraftDispatch"("draftId" int);
      CREATE TABLE public."IphoneEnrollmentReview"(id uuid,"solicitudId" int,decision text,"checklistVersion" text,checklist jsonb,"documentHash" text,"imeiHash" text,"checklistHash" text,"analystName" text,"analystExternalId" text,"identityKeyVersion" text,"grantId" uuid,"grantIssuedByUserId" int,"grantIssuedByName" text,"accessFingerprint" text,"correlationId" uuid,"approvedAt" timestamptz,"createdAt" timestamptz,"supersededAt" timestamptz);
      INSERT INTO public."CreditoBorrador"(id,"sedeId",payload,"clienteDocumento") VALUES(12,2,'{"imeiConfirmation":{"confirmedByUserId":3}}','synthetic-one'),(99,99,'{}','synthetic-other');
      INSERT INTO public."AucoFactoryProcess"("draftId","faceHash","docHash") VALUES(12,'${faceHash}','${docHash}'),(99,'${otherHash}',null);
      INSERT INTO public."AucoWebhookInbox"("processHash",status) VALUES('${faceHash}','APPROVED'),('${otherHash}','BLOCKED');
      INSERT INTO finser_movil_capture.provider_proof_receipt(case_ref,ally_id,kind,subject_ref) VALUES('${caseRef}',1,'historical-assessment-consent','allowed'),('${caseRef}',99,'historical-assessment-consent','other-ally'),('other',1,'historical-assessment-consent','other-case'),('${caseRef}',1,'operator-access','other-kind');
      INSERT INTO finser_movil_capture.preexisting_assessment_link(case_ref,ally_id,draft_id,draft_ref,assessment_id,consent_event_ref,proof_source) VALUES
        ('${caseRef}',1,12,'MFIN-B-${'d'.repeat(32)}','${assessment}','${context.consentEventRef}','institutional-verified'),
        ('${caseRef}',1,12,'unverified','${assessment}','${context.consentEventRef}','operator-reported'),
        ('${caseRef}',99,12,'other-ally','${assessment}','${context.consentEventRef}','institutional-verified'),
        ('${caseRef}',1,99,'other-draft','${assessment}','${context.consentEventRef}','institutional-verified'),
        ('${caseRef}',1,12,'other-assessment','22222222-2222-4222-8222-222222222222','${context.consentEventRef}','institutional-verified'),
        ('${caseRef}',1,12,'other-consent','${assessment}','other','institutional-verified'),
        ('other-case',1,12,'other-case','${assessment}','${context.consentEventRef}','institutional-verified');
      CREATE FUNCTION finser_movil_capture.read_c02_delivery_status_context(p jsonb,k text,f text) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT CASE WHEN p->>'caseRef'='${caseRef}' AND k='test-key' AND f='${fp}' AND current_setting('transaction_read_only')='on' AND current_setting('transaction_isolation')='read committed' THEN '${JSON.stringify(context)}'::jsonb END $$;
      REVOKE ALL ON FUNCTION finser_movil_capture.read_c02_delivery_status_context(jsonb,text,text) FROM PUBLIC;
      ${legacySql}`)
    await db.query('INSERT INTO finser_delivery_read.scope_pin VALUES($1,$2::jsonb,$3,$4,$5)', ['finser_mfin_delivery_reader_login',JSON.stringify(payload),'test-key',fp,payload.expiresAt])
    await db.exec('SET SESSION AUTHORIZATION finser_mfin_delivery_reader_login')
    await db.exec('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY')
    assert.equal((await db.query('SELECT finser_delivery_read.read_context() AS value')).rows[0].value.draftId,12)
    assert.equal((await db.query('SELECT finser_delivery_read.receipt_rls_active() AS ok')).rows[0].ok,true)
    assert.deepEqual((await db.query('SELECT id FROM finser_delivery_read."CreditoBorrador"')).rows,[{id:12}])
    assert.deepEqual((await db.query('SELECT status FROM finser_delivery_read."AucoWebhookInbox"')).rows,[{status:'APPROVED'}])
    assert.equal((await db.query('SELECT finser_delivery_read.owns_current_auco_hash($1) AS ok',[otherHash])).rows[0].ok,false)
    assert.deepEqual((await db.query('SELECT subject_ref FROM finser_delivery_read.provider_proof_receipt')).rows,[{subject_ref:'allowed'}])
    assert.deepEqual((await db.query('SELECT draft_ref FROM finser_delivery_read.preexisting_assessment_link')).rows,[])
    assert.equal((await db.query('SELECT finser_delivery_read.read_approved_context($1,$2,$3,$4,$5) AS value',[JSON.stringify({caseRef,plan}),actorRef,'test-key',fp,JSON.stringify({...binding,scopeRef:'wrong'})])).rows[0].value,null)
    await db.exec('COMMIT')
    assert.equal((await db.query('SELECT finser_delivery_read.read_context() AS value')).rows[0].value,null,'not a read-only transaction')
    await assert.rejects(db.query('SELECT * FROM public."CreditoBorrador"'),/permission denied/i)
    await assert.rejects(db.query('SELECT * FROM finser_delivery_read.scope_pin'),/permission denied/i)
    await db.exec('RESET SESSION AUTHORIZATION')
    await db.exec('BEGIN');await db.exec(upgradeView);await db.exec('COMMIT')
    await db.exec('SET SESSION AUTHORIZATION finser_mfin_delivery_reader_login');await db.exec('BEGIN READ ONLY')
    assert.deepEqual((await db.query('SELECT draft_ref FROM finser_delivery_read.preexisting_assessment_link')).rows,[{draft_ref:'MFIN-B-'+'d'.repeat(32)}])
    assert.deepEqual((await db.query('SELECT subject_ref FROM finser_delivery_read.provider_proof_receipt')).rows,[{subject_ref:'allowed'}]);await db.exec('COMMIT')
    await assert.rejects(db.query('SELECT * FROM finser_movil_capture.preexisting_assessment_link'),/permission denied/i)
    await db.exec('RESET SESSION AUTHORIZATION')
  }finally{await db.close()}
})
