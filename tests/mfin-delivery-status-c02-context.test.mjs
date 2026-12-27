import assert from 'node:assert/strict'
import {createHmac,createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {createJiti} from 'jiti'
const {prepareC02DeliveryPin,c02DeliveryPlan}=await createJiti(import.meta.url,{fsCache:false}).import('../lib/integraciones/movil-ai/delivery-status-c02-pin.ts')

const now=new Date('2026-12-27T04:44:30.000Z'),observedAt='2026-12-27T03:35:48.433Z',confirmationAt='2026-12-27T04:43:00.000Z'
const r=(k,c)=>`MFIN-${k?k+'-':''}${c.repeat(32)}`,hash=c=>c.repeat(64)
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v)
const statusKey={id:'fixture-status',secret:Buffer.alloc(32,7)},hmac=(domain,v)=>createHmac('sha256',statusKey.secret).update(`${domain}\n${canonical(v)}`,'utf8').digest('hex')
const holderBinding={caseRef:r('','a'),scopeRef:r('V','b'),actorRef:r('O','c'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'d'.repeat(32),consentRef:r('C','e'),consentEventRef:r('E','f'),authorizationDigest:hash('1'),archiveRef:r('E','2'),archiveSubmissionDigest:hash('3'),holderStatusDigest:hash('4')}
const scope={role:'seller',allyId:1,userId:2,sellerId:3,sedeId:4},assessment={id:'11111111-1111-4111-8111-111111111111',scope,platform:'IPHONE',createdAt:'2026-12-26T05:34:07.707Z',updatedAt:'2026-12-26T05:34:15.866Z',expiresAt:'2027-01-10T05:34:07.707Z'}
const binding={caseRef:holderBinding.caseRef,scopeRef:holderBinding.scopeRef,referralRef:holderBinding.referralRef,planDigest:createHash('sha256').update(canonical(c02DeliveryPlan)).digest('hex')}
const original={version:1,source:'finser-holder-data-date-resolution-v1',status:'imported',...holderBinding,requestRef:r('E','6'),inviteReceiptRef:r('E','7'),holderReceivedAt:'2026-12-27T02:42:38.010Z',fieldCount:20,conflictingFieldCount:0,assessmentDigest:hmac('finser-holder-data-review-v1:assessment',assessment),observedAt,newCreditCheck:false,identityVerified:false,historicalConsentVerified:false}
const receipt={payload:original,keyId:statusKey.id,signature:hmac('finser-holder-data-date-resolution-v1',original)},source={status:'imei-confirmed',imeiConfirmed:true,confirmationAt,draftUpdatedAt:confirmationAt,resolutionReceipt:receipt,assessmentBinding:assessment}
const input={binding,holderBinding,plan:c02DeliveryPlan,draftRef:r('B','8'),expiresAt:'2027-01-01T20:30:31.036Z',source,statusKey,now},operatorKey='test-operator',fingerprint=hash('9')

test('installer derives a distinct private observation pin from authenticated old probe only',()=>{
  const pin=prepareC02DeliveryPin(input)
  assert.ok(pin);assert.equal(pin.assessmentId,assessment.id);assert.equal(pin.resolutionReceiptSignature,receipt.signature);assert.equal(pin.draftRef,input.draftRef)
  assert.ok(!('historicalConsentVerified' in pin));assert.ok(!('source' in pin));assert.ok(!('statusKey' in pin))
  assert.equal(prepareC02DeliveryPin({...input,source:{...source,assessmentBinding:{...assessment,id:'22222222-2222-4222-8222-222222222222'}}}),null)
  assert.equal(prepareC02DeliveryPin({...input,source:{...source,resolutionReceipt:{...receipt,signature:hash('0')}}}),null)
  const historicFabricated={...original,historicalConsentVerified:true}
  assert.equal(prepareC02DeliveryPin({...input,source:{...source,resolutionReceipt:{payload:historicFabricated,keyId:statusKey.id,signature:hmac('finser-holder-data-date-resolution-v1',historicFabricated)}}}),null)
  assert.equal(prepareC02DeliveryPin({...input,source:{...source,status:'blocked',imeiConfirmed:false,confirmationAt:null}}),null)
  assert.equal(prepareC02DeliveryPin({...input,expiresAt:'2027-01-02T00:00:00.000Z'}),null)
  assert.equal(prepareC02DeliveryPin({...input,binding:{...binding,caseRef:r('','0')}}),null)
  assert.equal(prepareC02DeliveryPin({...input,plan:{...c02DeliveryPlan,installments:36}}),null)
})

test('private C02 context holds exact previous assessment and separates current observation from historical proof',async()=>{
  const db=new PGlite(),pin=prepareC02DeliveryPin(input),imei='100000000000001',doc='1000000001'
  const ddl=readFileSync(new URL('../scripts/movil-ai-mfin/delivery-status-c02-context.sql',import.meta.url),'utf8').replace('now_at timestamptz:=clock_timestamp()',`now_at timestamptz:='${now.toISOString()}'::timestamptz`)
  const payload={equipoMarca:'IPHONE',equipoModelo:'IPHONE 13 128GB',valorEquipoTotal:'2200000',cuotaInicial:'500000',plazoMeses:'37',frecuenciaPago:'QUINCENAL',calculoVersion:'ARES_FRANCES_V2',cuotaComercial:90850,dataCreditoAssessmentId:assessment.id,clienteDocumento:doc,imei}
  try{
    await db.exec(`CREATE SCHEMA finser_movil_capture; CREATE ROLE finser_movil_capture_runtime NOLOGIN; GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_capture_runtime;
      CREATE TABLE finser_movil_capture.holder_intake_date_resolution_manifest(id int,release_commit text,record jsonb);
      CREATE TABLE finser_movil_capture.holder_intake_invitation(request_ref text,case_ref text,ally_id int,scope_ref text,actor_ref text,referral_ref text,operator_key_id text,operator_fingerprint text,invite_receipt_ref text,invite jsonb);
      CREATE TABLE finser_movil_capture.holder_intake_submission(request_ref text,case_ref text,ally_id int,field_count int,received_at timestamptz);
      CREATE TABLE finser_movil_capture.fixture_authority(enabled boolean); INSERT INTO finser_movil_capture.fixture_authority VALUES(true);
      CREATE FUNCTION finser_movil_capture.current_institutional_principal(p_actor text,p_key text,p_case text,p_now timestamptz) RETURNS jsonb LANGUAGE sql AS $$ SELECT CASE WHEN p_actor='${holderBinding.actorRef}' AND p_key='${operatorKey}' AND p_case='${holderBinding.caseRef}' AND enabled THEN jsonb_build_object('actorRef',p_actor,'fingerprint','${fingerprint}','validUntil','2027-01-01T20:30:31.036Z','scope','${JSON.stringify(scope)}'::jsonb) END FROM finser_movil_capture.fixture_authority $$;
      CREATE FUNCTION finser_movil_capture.holder_intake_archive_matches(p_invite jsonb,p_scope jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT enabled AND p_invite='${JSON.stringify(holderBinding)}'::jsonb AND p_scope='${JSON.stringify(scope)}'::jsonb AND current_setting('transaction_isolation')='read committed' FROM finser_movil_capture.fixture_authority $$;
      CREATE TABLE public."Aliado"(id int,activo boolean); INSERT INTO public."Aliado" VALUES(1,true);
      CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean); INSERT INTO public."Sede" VALUES(4,1,true);
      CREATE TABLE public."ListaNegraDocumento"(documento text,activa boolean);
      CREATE TABLE public."DataCreditoAssessment"(id uuid,"aliadoId" int,"userId" int,"sellerId" int,"sedeId" int,platform text,status text,decision text,"providerEnvironment" text,"createdAt" timestamptz,"consentAt" timestamptz,"updatedAt" timestamptz,"expiresAt" timestamptz,"retainedUntil" timestamptz,"consumedAt" timestamptz,"claimedAt" timestamptz,"claimExpiresAt" timestamptz,"claimTokenHash" text,"creditId" int,"reusedFromAssessmentId" uuid);
      CREATE TABLE public."CreditoBorrador"(id int,"dataCreditoAssessmentId" uuid,"usuarioId" int,"vendedorId" int,"sedeId" int,plataforma text,estado text,"creditoId" int,"withdrawalRequestedAt" timestamptz,"closedAt" timestamptz,"expiresAt" timestamptz,"updatedAt" timestamptz,"currentStep" int,"clienteDocumento" text,imei text,payload jsonb,"closedReason" text);
      CREATE TABLE public."Credito"(id int,estado text,"deliverableReady" boolean,"equipoModelo" text,"valorEquipoTotal" numeric,"cuotaInicial" numeric,"plazoMeses" int,"frecuenciaPago" text,"valorCuota" numeric,"contratoAceptadoAt" timestamptz,"pagareAceptadoAt" timestamptz,"usuarioId" int,"vendedorId" int,"sedeId" int,imei text,"clienteDocumento" text,"contratoCedulaFrenteDataUrl" text,"contratoCedulaRespaldoDataUrl" text,"iphoneSelfieCedulaDataUrl" text,"fotoEntregaDataUrl" text,"fotoRemisionDataUrl" text);
      CREATE TABLE public."AucoFactoryProcess"("draftId" int,"creditoId" int,state text,"completedAt" timestamptz);
      CREATE TABLE public."IphoneEnrollmentReview"(id uuid,"solicitudId" int,decision text,"supersededAt" timestamptz);
      INSERT INTO public."DataCreditoAssessment" VALUES('${assessment.id}',1,2,3,4,'IPHONE','APROBADO','APROBADO','prod','${assessment.createdAt}','2026-12-26 05:34:07.578+00','${assessment.updatedAt}','${assessment.expiresAt}','2027-02-01',NULL,NULL,NULL,NULL,NULL,NULL);
      INSERT INTO public."CreditoBorrador" VALUES(8956,'${assessment.id}',2,3,4,'IPHONE','ABIERTO',NULL,NULL,NULL,'2027-01-10','${confirmationAt}',3,'${doc}','${imei}','${JSON.stringify(payload)}',NULL);
      ${ddl}`)
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_date_resolution_manifest VALUES(1,'b17514e0b649e1d37b02fe9ae77dcf549bb2c212',$1::jsonb)`,[JSON.stringify(receipt)])
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_invitation VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[original.requestRef,holderBinding.caseRef,holderBinding.scopeRef,holderBinding.actorRef,holderBinding.referralRef,operatorKey,fingerprint,original.inviteReceiptRef,JSON.stringify(holderBinding)])
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_submission VALUES($1,$2,1,20,$3::timestamptz)`,[original.requestRef,holderBinding.caseRef,original.holderReceivedAt])
    const sql=`SELECT finser_movil_capture.read_c02_delivery_status_context($1::jsonb,$2,$3) AS value`,read=async(p=pin,fp=fingerprint)=>{
      await db.exec('BEGIN READ ONLY');try{return (await db.query(sql,[JSON.stringify(p),operatorKey,fp])).rows[0].value}finally{await db.exec('ROLLBACK')}
    }
    const open=await read();assert.ok(open);assert.equal(open.open,true);assert.equal(open.officialFinalized,false);assert.equal(open.evidenceCount,0);assert.equal(open.planMatches,true)
    assert.equal(open.draftRef,pin.draftRef);assert.equal(open.assessmentId,pin.assessmentId);assert.ok(!JSON.stringify(open).includes(imei));assert.ok(!JSON.stringify(open).includes(doc));assert.ok(!('historicalConsentVerified' in open));assert.ok(!('identityVerified' in open))
    assert.equal(await read({...pin,assessmentId:'22222222-2222-4222-8222-222222222222'}),null)
    assert.equal(await read({...pin,plan:{...pin.plan,installments:36}}),null)
    assert.equal(await read({...pin,resolutionReceiptSignature:hash('0')}),null);assert.equal(await read(pin,hash('0')),null)
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');try{assert.equal((await db.query(sql,[JSON.stringify(pin),operatorKey,fingerprint])).rows[0].value,null)}finally{await db.exec('ROLLBACK')}
    await db.exec('SET ROLE finser_movil_capture_runtime');await assert.rejects(db.query(sql,[JSON.stringify(pin),operatorKey,fingerprint]));await db.exec('RESET ROLE')
    await db.exec('UPDATE finser_movil_capture.fixture_authority SET enabled=false');assert.equal(await read(),null);await db.exec('UPDATE finser_movil_capture.fixture_authority SET enabled=true')
    await db.exec('UPDATE public."CreditoBorrador" SET "currentStep"=5');assert.equal(await read(),null)
    await db.exec(`INSERT INTO public."AucoFactoryProcess" VALUES(8956,NULL,'PENDING',NULL)`);assert.equal(await read(),null)
    await db.exec(`UPDATE public."AucoFactoryProcess" SET state='SIGNED'`);assert.equal(await read(),null)
    await db.exec(`UPDATE public."AucoFactoryProcess" SET "completedAt"='${confirmationAt}'`);assert.equal((await read()).open,true)
    const replacement=ddl.replace('CREATE FUNCTION finser_movil_capture.read_c02_delivery_status_context(','CREATE OR REPLACE FUNCTION finser_movil_capture.read_c02_delivery_status_context(')
    const oldReplacement=replacement.replace(/draft\."expiresAt">now_at\s+AND \(draft\."currentStep" IN \(2,3,4\) OR \(draft\."currentStep"=5 AND auco\."draftId"=draft\.id AND auco\.state='SIGNED' AND auco\."completedAt" IS NOT NULL AND auco\."creditoId" IS NULL\)\)/,"draft.\"expiresAt\">now_at AND draft.\"currentStep\" IN (2,3,4)")
    assert.notEqual(oldReplacement,replacement)
    await db.exec('BEGIN');await db.exec(oldReplacement);await db.exec('COMMIT');assert.equal(await read(),null)
    await db.exec('BEGIN');await db.exec(replacement);await db.exec('COMMIT');assert.equal((await read()).open,true)
    await db.exec('SET ROLE finser_movil_capture_runtime');await assert.rejects(db.query(sql,[JSON.stringify(pin),operatorKey,fingerprint]));await db.exec('RESET ROLE')
    await db.exec('UPDATE public."CreditoBorrador" SET "currentStep"=6');assert.equal(await read(),null)
    await db.exec('UPDATE public."CreditoBorrador" SET "currentStep"=5')
    await db.exec(`INSERT INTO public."Credito" VALUES(21,'ENTREGABLE',true,'IPHONE 13 128GB',2200000,500000,37,'QUINCENAL',90850,'${confirmationAt}','${confirmationAt}',2,3,4,'${imei}','${doc}','p1','p2','p3','p4','p5');
      UPDATE public."CreditoBorrador" SET estado='CERRADO',"closedReason"='FINALIZADA',"closedAt"='${confirmationAt}',"creditoId"=21;
      UPDATE public."DataCreditoAssessment" SET "creditId"=21,"consumedAt"='${confirmationAt}',"updatedAt"='${confirmationAt}';
      UPDATE public."AucoFactoryProcess" SET "creditoId"=21; INSERT INTO public."IphoneEnrollmentReview" VALUES('22222222-2222-4222-8222-222222222222',8956,'APROBADO',null)`)
    const final=await read();assert.ok(final);assert.equal(final.open,false);assert.equal(final.officialFinalized,true);assert.equal(final.officialDeliverable,true);assert.equal(final.aucoLinked,true);assert.equal(final.evidenceCount,5)
    assert.ok(!('historicalConsentVerified' in final));assert.ok(!('enrollmentConfirmed' in final));assert.ok(!('identityVerified' in final));assert.ok(!JSON.stringify(final).includes(imei));assert.ok(!JSON.stringify(final).includes(doc))
    await db.exec('UPDATE public."Credito" SET "valorCuota"=1');assert.equal((await read()).planMatches,false)
    await db.exec('UPDATE public."Credito" SET "valorCuota"=90850; UPDATE public."DataCreditoAssessment" SET "creditId"=22');assert.equal(await read(),null)
  }finally{await db.close()}
})
