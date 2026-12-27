import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';
import {verifyHolderImeiRelease} from '../scripts/movil-ai-mfin/install-holder-imei-status.mjs';

const jiti=createJiti(import.meta.url,{fsCache:false});
const {canonicalImeiJson,holderImeiStatusPath,holderImeiRequestChannel,holderImeiReceiptChannel,quoteDigestFor,parseHolderImeiRequest,verifyImeiSource,createImeiStatusHandler,signHolderImeiDelivery}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/imei-status.ts');
const now=new Date('2026-12-27T04:44:30.000Z'),resolutionAt='2026-12-27T03:35:48.433Z';
const ref=(k,c)=>`MFIN-${k?k+'-':''}${c.repeat(32)}`,hash=c=>c.repeat(64);
const binding={caseRef:ref('','a'),scopeRef:ref('V','b'),actorRef:ref('O','c'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'d'.repeat(32),consentRef:ref('C','e'),consentEventRef:ref('E','f'),authorizationDigest:hash('1'),archiveRef:ref('E','2'),archiveSubmissionDigest:hash('3'),holderStatusDigest:hash('4')};
const quote={device:'iPhone 13 128GB',price:2200000,initial:500000,installments:37,paymentPerInstallment:90850,acceptedAt:'2026-12-27T04:35:44.000Z',quoteObservedAt:'2026-12-27T04:33:18.000Z'};
const p={version:1,requestRef:ref('E','5'),...binding,quoteDigest:quoteDigestFor(quote),...quote};
const incoming={id:'imei-in-test',secret:Buffer.alloc(32,5)},outgoing={id:'imei-out-test',secret:Buffer.alloc(32,6)},statusKey={id:'old-intake-status-test',secret:Buffer.alloc(32,7)};
const scope={role:'seller',allyId:1,userId:2,sellerId:3,sedeId:4};
const assessment={id:'11111111-1111-4111-8111-111111111111',scope,platform:'IPHONE',createdAt:'2026-12-26T05:34:07.707Z',updatedAt:'2026-12-26T05:34:15.866Z',expiresAt:'2027-01-10T05:34:07.707Z'};
const hmac=(key,domain,value)=>createHmac('sha256',key.secret).update(`${domain}\n${canonicalImeiJson(value)}`,'utf8').digest('hex');
const confirmationAt='2026-12-27T04:43:00.000Z';
const rPayload={version:1,source:'finser-holder-data-date-resolution-v1',status:'imported',...binding,requestRef:ref('E','6'),inviteReceiptRef:ref('E','7'),holderReceivedAt:'2026-12-27T02:42:38.010Z',fieldCount:20,conflictingFieldCount:0,assessmentDigest:hmac(statusKey,'finser-holder-data-review-v1:assessment',assessment),observedAt:resolutionAt,newCreditCheck:false,identityVerified:false,historicalConsentVerified:false};
const resolutionReceipt={payload:rPayload,keyId:statusKey.id,signature:hmac(statusKey,'finser-holder-data-date-resolution-v1',rPayload)};
const source={status:'imei-confirmed',imeiConfirmed:true,confirmationAt,draftUpdatedAt:confirmationAt,resolutionReceipt,assessmentBinding:assessment};
const config={binding,operatorKeyId:'fixture-operator',operatorFingerprint:hash('9'),incoming,outgoing,statusKey,expiresAt:'2027-01-01T20:30:31.036Z'};
const request=(payload=p,key=incoming,at=now,path=holderImeiStatusPath)=>{const signed=signHolderImeiDelivery(holderImeiRequestChannel,key,payload,at);return new Request('https://finserpay.com'+path,{method:'POST',body:signed.body,headers:signed.headers})};

test('exact pilot contract and signed original assessment binding block tamper and unrelated references',()=>{
  assert.deepEqual(parseHolderImeiRequest(p,binding),p);
  for(const changed of [{...p,initial:0},{...p,price:2300000},{...p,quoteDigest:hash('0')},{...p,scopeRef:ref('V','8')},{...p,data:'private'}])assert.equal(parseHolderImeiRequest(changed,binding),null);
  assert.equal(verifyImeiSource(source,p,statusKey,now).imeiConfirmed,true);
  for(const changed of [{...source,assessmentBinding:{...assessment,id:'22222222-2222-4222-8222-222222222222'}},{...source,confirmationAt:p.quoteObservedAt},{...source,resolutionReceipt:{...resolutionReceipt,signature:hash('0')}},{...source,status:'waiting-imei'},{...source,imei:'111111111111111'}])assert.equal(verifyImeiSource(changed,p,statusKey,now),null);
});

test('HTTP gate, transport and receipt bind exact case and use only a read-only DB transaction',async()=>{
  const calls=[];let row=source;
  const pool={async connect(){calls.push('connect');return {async query(sql,parameters){calls.push(sql);if(sql.startsWith('SELECT')){assert.equal(JSON.parse(parameters[0]).caseRef,p.caseRef);return {rows:[{value:row}]}}return {rows:[]}},release(){calls.push('release')}}}};
  const handler=createImeiStatusHandler({configuration:config,pool,clock:()=>now});
  const disabled=createImeiStatusHandler({configuration:null,pool,clock:()=>now});
  assert.equal((await disabled(request())).status,503);
  assert.equal((await handler(request(p,{...incoming,secret:Buffer.alloc(32,8)}))).status,401);
  assert.equal((await handler(request(p,incoming,new Date(now-91_000)))).status,401);
  assert.equal((await handler(request(p,incoming,now,'/api/mfin/other'))).status,404);
  assert.deepEqual(calls,[]);
  const r=await handler(request()),v=await r.json();
  assert.equal(r.status,200);assert.equal(r.headers.get('x-mfin-channel'),holderImeiReceiptChannel);assert.equal(v.status,'imei-confirmed');assert.equal(v.imeiConfirmed,true);
  assert.equal(v.identityVerified,false);assert.equal(v.historicalConsentVerified,false);assert.equal(v.creditCheckPerformed,false);
  assert.equal(v.requestDigest,createHash('sha256').update(JSON.stringify(p)).digest('hex'));
  assert.equal(Object.hasOwn(v,'imei'),false);assert.equal(Object.hasOwn(v,'assessmentBinding'),false);
  assert.deepEqual(calls,['connect','BEGIN READ ONLY','SELECT finser_movil_capture.read_c02_holder_imei_status($1::jsonb,$2,$3) AS value','COMMIT','release']);
  row=null;assert.equal((await (await handler(request())).json()).status,'blocked');
});

test('one release can install and expose narrow status only with prior exact environment and fresh keys',()=>{
  const commit='a'.repeat(40),key=v=>Buffer.alloc(32,v).toString('base64url'),env={RAILWAY_GIT_COMMIT_SHA:commit,RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
    FINSER_MFIN_HOLDER_IMEI_STATUS_RELEASE_COMMIT:commit,FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED:'true',FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED:'true',FINSER_MFIN_HOLDER_IMEI_STATUS_EXPIRES_AT:config.expiresAt,FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',
    FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON:JSON.stringify(binding),FINSER_MFIN_HOLDER_IMEI_STATUS_KEYS_JSON:JSON.stringify({[holderImeiRequestChannel]:{id:incoming.id,secret:key(5)},[holderImeiReceiptChannel]:{id:outgoing.id,secret:key(6)}}),FINSER_MFIN_HOLDER_DATA_KEYS_JSON:JSON.stringify({'finser-holder-data-status-to-movil':{id:statusKey.id,secret:key(7)}}),FINSER_MFIN_ARCHIVE_CASE_REF:binding.caseRef,FINSER_MFIN_ARCHIVE_SCOPE_REF:binding.scopeRef,FINSER_MFIN_ARCHIVE_ACTOR_REF:binding.actorRef,FINSER_MFIN_ARCHIVE_REFERRAL_REF:binding.referralRef,FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:binding.consentRef,FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:binding.consentEventRef,FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:config.operatorKeyId,FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:config.operatorFingerprint};
  const release=verifyHolderImeiRelease(env,now);assert.equal(release.enabled,true);assert.equal(release.installing,true);assert.equal(release.request.quoteDigest,p.quoteDigest);
  for(const override of [{FINSER_MOVIL_CONTINUATION_ENABLED:'true'},{FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED:'true'},{FINSER_MFIN_HOLDER_IMEI_STATUS_RELEASE_COMMIT:'b'.repeat(40)},{FINSER_MFIN_HOLDER_IMEI_STATUS_EXPIRES_AT:'2027-01-02T00:00:00.000Z'},{FINSER_MFIN_REFERENCE_SECRET:key(5)}])assert.throws(()=>verifyHolderImeiRelease({...env,...override},now));
});

test('real PostgreSQL execution grants only function and waits for explicit current IMEI confirmation; plan drift blocks',async()=>{
  const db=new PGlite(),fakeImei='100000000000001';
  try{
    await db.exec(`CREATE ROLE finser_movil_capture_runtime NOLOGIN;CREATE SCHEMA finser_movil_capture;GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_capture_runtime;
      CREATE TABLE finser_movil_capture.holder_intake_date_resolution_manifest(id int,release_commit text,record jsonb);
      CREATE TABLE finser_movil_capture.holder_intake_invitation(request_ref text,case_ref text,ally_id int,scope_ref text,actor_ref text,referral_ref text,operator_key_id text,operator_fingerprint text,invite_receipt_ref text,invite jsonb);
      CREATE TABLE finser_movil_capture.holder_intake_submission(request_ref text,case_ref text,ally_id int,field_count int,received_at timestamptz);
      CREATE TABLE finser_movil_capture.test_authority(active boolean); INSERT INTO finser_movil_capture.test_authority VALUES(true);
      CREATE FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) RETURNS jsonb LANGUAGE sql AS $$SELECT CASE WHEN active THEN '${JSON.stringify({actorRef:binding.actorRef,fingerprint:config.operatorFingerprint,scope,validUntil:config.expiresAt})}'::jsonb END FROM finser_movil_capture.test_authority$$;
      CREATE FUNCTION finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb) RETURNS boolean LANGUAGE sql AS $$SELECT active FROM finser_movil_capture.test_authority$$;
      CREATE TABLE public."Aliado"(id int,activo bool,codigo text);INSERT INTO public."Aliado" VALUES(1,true,'FIXTURE');
      CREATE TABLE public."Sede"(id int,"aliadoId" int,activa bool);INSERT INTO public."Sede" VALUES(4,1,true);
      CREATE TABLE public."Rol"(id int,nombre text);INSERT INTO public."Rol" VALUES(1,'USUARIO');
      CREATE TABLE public."Usuario"(id int,"rolId" int,"sedeId" int,activo bool);INSERT INTO public."Usuario" VALUES(2,1,4,true);
      CREATE TABLE public."Vendedor"(id int,activo bool,"tipoPerfil" text);INSERT INTO public."Vendedor" VALUES(3,true,'VENDEDOR');
      CREATE TABLE public."SedeVendedor"("vendedorId" int,"sedeId" int,activo bool);INSERT INTO public."SedeVendedor" VALUES(3,4,true);
      CREATE TABLE public."ListaNegraDocumento"("documento" text,"activa" bool);
      CREATE TABLE public."DataCreditoAssessment"(id uuid,"aliadoId" int,"userId" int,"sellerId" int,"sedeId" int,platform text,status text,decision text,"providerEnvironment" text,"createdAt" timestamptz,"consentAt" timestamptz,"updatedAt" timestamptz,"expiresAt" timestamptz,"retainedUntil" timestamptz,"consumedAt" timestamptz,"claimedAt" timestamptz,"claimExpiresAt" timestamptz,"claimTokenHash" text,"creditId" int,"reusedFromAssessmentId" uuid);
      INSERT INTO public."DataCreditoAssessment" VALUES('${assessment.id}',1,2,3,4,'IPHONE','APROBADO','APROBADO','prod','${assessment.createdAt}','2026-12-26T05:34:07.578Z','${assessment.updatedAt}','${assessment.expiresAt}','2027-02-01',NULL,NULL,NULL,NULL,NULL,NULL);
      CREATE TABLE public."CreditoBorrador"(id int,"dataCreditoAssessmentId" uuid,"usuarioId" int,"vendedorId" int,"sedeId" int,"plataforma" text,"estado" text,"creditoId" int,"withdrawalRequestedAt" timestamptz,"closedAt" timestamptz,"expiresAt" timestamptz,"updatedAt" timestamptz,"currentStep" int,"clienteDocumento" text,"imei" text,"payload" jsonb);
    `);
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_date_resolution_manifest VALUES(1,'b17514e0b649e1d37b02fe9ae77dcf549bb2c212',$1::jsonb)`,[JSON.stringify(resolutionReceipt)]);
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_invitation VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[rPayload.requestRef,binding.caseRef,binding.scopeRef,binding.actorRef,binding.referralRef,config.operatorKeyId,config.operatorFingerprint,rPayload.inviteReceiptRef,JSON.stringify(binding)]);
    await db.query(`INSERT INTO finser_movil_capture.holder_intake_submission VALUES($1,$2,1,20,$3::timestamptz)`,[rPayload.requestRef,binding.caseRef,rPayload.holderReceivedAt]);
    const draftPayload={equipoMarca:'IPHONE',equipoModelo:'IPHONE 13 128GB',valorEquipoTotal:'2200000',cuotaInicial:'500000',plazoMeses:'37',frecuenciaPago:'QUINCENAL',calculoVersion:'ARES_FRANCES_V2',cuotaComercial:90850,dataCreditoAssessmentId:assessment.id,clienteDocumento:'1000000001',imei:fakeImei};
    await db.query(`INSERT INTO public."CreditoBorrador" VALUES(8956,$1::uuid,2,3,4,'IPHONE','ABIERTO',NULL,NULL,NULL,'2027-01-10',$2::timestamptz,2,'1000000001',$3,$4::jsonb)`,[assessment.id,confirmationAt,fakeImei,JSON.stringify(draftPayload)]);
    const ddl=readFileSync(new URL('../scripts/movil-ai-mfin/holder-imei-status.sql',import.meta.url),'utf8').replace('actual_now timestamptz:=clock_timestamp()',`actual_now timestamptz:='${now.toISOString()}'::timestamptz`);
    await db.exec(ddl);
    const metadata=(await db.query(`SELECT p.prosrc,p.proconfig FROM pg_proc p WHERE p.oid='finser_movil_capture.read_c02_holder_imei_status(jsonb,text,text)'::regprocedure`)).rows[0];
    assert.equal(metadata.prosrc.replace(/\r\n/g,'\n'),'\n'+ddl.replace(/\r\n/g,'\n').split('AS $$\n')[1].split('\nEND $$;')[0]+'\nEND ');
    assert.ok(metadata.proconfig.some(v=>v.replaceAll(' ','')==='search_path=pg_catalog,pg_temp'));
    assert.ok(metadata.proconfig.some(v=>v.toLowerCase()==='timezone=utc'));
    const query=async(payload=p)=>{await db.exec('SET ROLE finser_movil_capture_runtime; BEGIN READ ONLY');try{return (await db.query(`SELECT finser_movil_capture.read_c02_holder_imei_status($1::jsonb,$2,$3) AS value`,[JSON.stringify(payload),config.operatorKeyId,config.operatorFingerprint])).rows[0].value}finally{await db.exec('ROLLBACK; RESET ROLE')}};
    assert.equal((await query()).status,'waiting-imei');
    await db.exec('SET ROLE finser_movil_capture_runtime');await assert.rejects(db.query('SELECT "imei" FROM public."CreditoBorrador"'));await assert.rejects(db.query('SELECT record FROM finser_movil_capture.holder_intake_date_resolution_manifest'));await db.exec('RESET ROLE');
    const confirmation={imei:fakeImei,confirmedAt:confirmationAt,confirmedByUserId:2,confirmedBySellerId:3};
    await db.query(`UPDATE public."CreditoBorrador" SET "payload"=$1::jsonb`,[JSON.stringify({...draftPayload,imeiConfirmation:confirmation,imeiConfirmationHistory:[confirmation]})]);
    const state=await query();assert.equal(state.status,'imei-confirmed');assert.equal(verifyImeiSource(state,p,statusKey,now).imeiConfirmed,true);assert.equal(JSON.stringify(state).includes(fakeImei),false);
    await db.exec('UPDATE public."Usuario" SET activo=false');assert.equal((await query()).status,'waiting-imei');await db.exec('UPDATE public."Usuario" SET activo=true');
    await db.query(`UPDATE public."CreditoBorrador" SET "payload"=jsonb_set("payload",'{cuotaComercial}','92000'::jsonb)`);
    assert.equal((await query()).status,'blocked');assert.equal((await query({...p,caseRef:ref('','0')})),null);
    await db.exec('UPDATE finser_movil_capture.test_authority SET active=false');assert.equal(await query(),null);
  }finally{await db.close()}
});
