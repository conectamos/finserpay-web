import { strict as assert } from 'node:assert';
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verifyDeliveryStatusRelease, installOrVerifyDeliveryStatus } from '../scripts/movil-ai-mfin/install-delivery-status.mjs';

// Fully synthetic refs, credentials and CA fixture.
const now=new Date('2026-12-27T19:15:00.000Z');
const key=n=>Buffer.alloc(32,n).toString('base64url');
const envValue=JSON.stringify;
const ref=(type,n)=>'MFIN-'+(type?type+'-':'')+String(n).repeat(32);
const hash=n=>String(n).repeat(64);
const commit='a'.repeat(40);
const expiresAt='2027-01-01T18:00:00.000Z';
const maximumExpiry='2027-01-01T20:30:31.036Z';
const prefix='FINSER_MFIN_DELIVERY_STATUS_';
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v);
const plan={device:'iPhone 13 128GB',price:2200000,initial:500000,installments:37,paymentPerInstallment:90850,acceptedAt:'2026-12-27T04:35:44.000Z',quoteObservedAt:'2026-12-27T04:33:18.000Z'};
const planDigest=createHash('sha256').update(canonical(plan)).digest('hex');
const binding={caseRef:ref('',1),scopeRef:ref('V',2),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+String(3).repeat(32),planDigest};
const previousImeiBinding={caseRef:binding.caseRef,scopeRef:binding.scopeRef,actorRef:ref('O',4),referralRef:binding.referralRef,consentRef:ref('C',5),consentEventRef:ref('E',6),archiveRef:ref('E',7),authorizationDigest:hash(4),archiveSubmissionDigest:hash(5),holderStatusDigest:hash(6)};
const approval={binding,acceptedPlan:plan,previousImeiBinding,sourceProofDigest:hash(8),maximumExpiry};
const ca=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8');
const env={
  RAILWAY_GIT_COMMIT_SHA:commit,RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
  [prefix+'RELEASE_COMMIT']:commit,[prefix+'INSTALL_ENABLED']:'true',[prefix+'ENABLED']:'true',[prefix+'EXPIRES_AT']:expiresAt,[prefix+'BINDING_JSON']:envValue(binding),[prefix+'APPROVAL_JSON']:envValue(approval),
  [prefix+'KEYS_JSON']:envValue({'movil-delivery-status-to-finser':{id:'new-request-fixture',secret:key(1)},'finser-delivery-status-to-movil':{id:'new-response-fixture',secret:key(2)}}),
  [prefix+'DIGEST_KEY']:key(3),[prefix+'DATABASE_URL']:`postgresql://finser_mfin_delivery_reader_login:${key(7)}@verified.railway.internal:5432/railway`,
  DATABASE_URL:`postgresql://postgres:${key(8)}@verified.railway.internal:5432/railway`,FINSER_MFIN_PG_CA_PEM:ca,FINSER_MFIN_EXPECTED_PG_CA_SHA256:new X509Certificate(ca).fingerprint256,
  FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED:'true',FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED:'false',
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED:'false',FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_INSTALL_ENABLED:'false',
  FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON:envValue(previousImeiBinding),FINSER_MFIN_HOLDER_DATA_KEYS_JSON:envValue({'finser-holder-data-status-to-movil':{id:'old-fixture',secret:key(4)}}),
  FINSER_MFIN_HOLDER_IMEI_STATUS_KEYS_JSON:envValue({'movil-holder-imei-status-to-finser':{id:'imeirequest',secret:key(5)},'finser-holder-imei-status-to-movil':{id:'imeiresponse',secret:key(6)}}),
  FINSER_MFIN_ARCHIVE_CASE_REF:binding.caseRef,FINSER_MFIN_ARCHIVE_SCOPE_REF:binding.scopeRef,FINSER_MFIN_ARCHIVE_ACTOR_REF:previousImeiBinding.actorRef,FINSER_MFIN_ARCHIVE_REFERRAL_REF:binding.referralRef,
  FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:previousImeiBinding.consentRef,FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:previousImeiBinding.consentEventRef,
  FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:'fixture-principal',FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:hash(9),
};

test('one explicitly selected release can install and activate an isolated read-only gate after predeploy',()=>{
  const release=verifyDeliveryStatusRelease(env,now);
  assert.equal(release.installing,true);assert.equal(release.enabled,true);
  assert.equal(release.upgrading,false);
  assert.deepEqual(release.binding,binding);assert.equal(release.request.quoteDigest,planDigest);
  assert.equal(release.statusKey.id,'old-fixture');assert.equal(release.target.username,'finser_mfin_delivery_reader_login');
  assert.match(release.approvalDigest,/^[a-f0-9]{64}$/);
  const recheck=verifyDeliveryStatusRelease({...env,[prefix+'INSTALL_ENABLED']:'false'},now);
  assert.equal(recheck.installing,false);
  const upgrade=verifyDeliveryStatusRelease({...env,[prefix+'INSTALL_ENABLED']:'false',[prefix+'STEP5_UPGRADE_ENABLED']:'true'},now);
  assert.equal(upgrade.upgrading,true);
});

test('release guard rejects scope, credit hooks, stale authorization, wrong CA and credentials',()=>{
  for(const patch of [
    {RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40)}, {[prefix+'RELEASE_COMMIT']:'ee5b8c8a23ebb0c73540ffda3fa125747c103a40',RAILWAY_GIT_COMMIT_SHA:'ee5b8c8a23ebb0c73540ffda3fa125747c103a40'},
    {RAILWAY_SERVICE_ID:'wrong'}, {FINSER_MFIN_CAPTURE_ENABLED:'true'}, {FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED:'true'}, {FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED:'true'},
    {[prefix+'EXPIRES_AT']:'2027-01-02T00:00:00.000Z'}, {[prefix+'EXPIRES_AT']:'2026-12-27T18:00:00.000Z'},
    {[prefix+'BINDING_JSON']:envValue({...binding,planDigest:hash(3)})}, {[prefix+'APPROVAL_JSON']:undefined}, {[prefix+'APPROVAL_JSON']:envValue({...approval,previousImeiBinding:{...previousImeiBinding,archiveRef:ref('E',1)}})},
    {[prefix+'APPROVAL_JSON']:envValue({...approval,maximumExpiry:'2027-01-01T16:00:00.000Z'})}, {[prefix+'APPROVAL_JSON']:envValue({...approval,acceptedPlan:{...plan,installments:38}})},
    {[prefix+'DIGEST_KEY']:key(4)}, {[prefix+'KEYS_JSON']:envValue({'movil-delivery-status-to-finser':{id:'imeirequest',secret:key(12)},'finser-delivery-status-to-movil':{id:'new-response-fixture',secret:key(2)}})},
    {[prefix+'DATABASE_URL']:`postgresql://finser_mfin_delivery_reader_login:${key(8)}@verified.railway.internal:5432/railway`}, {[prefix+'DATABASE_URL']:`postgresql://finser_mfin_delivery_reader_login:${key(7)}@unverified.example:5432/railway`},
    {FINSER_MFIN_EXPECTED_PG_CA_SHA256:hash(1)},
    {[prefix+'STEP5_UPGRADE_ENABLED']:'true'}, {[prefix+'STEP5_UPGRADE_ENABLED']:'yes'},
    {[prefix+'INSTALL_ENABLED']:'false',[prefix+'STEP5_UPGRADE_ENABLED']:'true',[prefix+'RELEASE_COMMIT']:'bdd05fa2d1bda1d5692f891774066450935db0c1',RAILWAY_GIT_COMMIT_SHA:'bdd05fa2d1bda1d5692f891774066450935db0c1'},
  ])assert.throws(()=>verifyDeliveryStatusRelease({...env,...patch},now),/^Error: No se acreditó la lectura institucional de entrega \([a-z-]+\)\.$/);
});

const views=['CreditoBorrador','DataCreditoAssessment','Credito','Usuario','Rol','Sede','Aliado','Vendedor','SedeVendedor','AucoFactoryProcess','AucoWebhookInbox','VeriffIdentityValidation','FirmaSeguroProcess','FirmaSeguroDraftDispatch','IphoneEnrollmentReview','preexisting_assessment_link','provider_proof_receipt'];
const functions=['read_approved_context(jsonb, text, text, text, jsonb)','read_context()','owns_current_auco_hash(text)','receipt_rls_active()','read_bound_receipts()'];
const firstAssets='fa63907ad8b8177429d486b0b128498c8c900d1fa2546fb3e3f8793d7253b400';
const readRealSql=name=>readFileSync(new URL('../scripts/movil-ai-mfin/'+name,import.meta.url),'utf8');
function fakeInstallation({unsafe=false,malformedSource=false}={}){
  let installed=false,storedPin,storedManifest,ddl=0,pinDerived=0,replacedContext=false,replacedView=false,queries=[];
  const query=async(sql,args=[])=>{
    queries.push(sql);
    if(sql.includes('CREATE OR REPLACE FUNCTION finser_movil_capture.read_c02_delivery_status_context')){ddl++;replacedContext=true;return {rows:[]}};
    if(sql.startsWith('CREATE OR REPLACE VIEW finser_delivery_read.preexisting_assessment_link')){ddl++;replacedView=true;return {rows:[]}};
    if(sql.includes('manifest_unfiltered'))return {rows:[{database:'railway',administrator:true,manifest_unfiltered:true}]};
    if(sql.includes('pg_advisory_xact_lock'))return {rows:[]};
    if(sql.includes('to_regnamespace'))return {rows:[{installed,role_exists:installed}]};
    if(sql.includes('read_c02_holder_imei_status'))return {rows:[{value:{authenticated:true}}]};
    if(sql.includes('CREATE ROLE')){ddl++;return {rows:[]}};
    if(sql==='fixture-context'||sql==='fixture-boundary'||sql.startsWith('-- Canonical C02')||sql.startsWith('-- Exact case-scoped')){ddl++;return {rows:[]}};
    if(sql.includes('INSERT INTO finser_delivery_read.scope_pin')){storedPin={payload:JSON.parse(args[1]),operator_key:args[2],operator_fingerprint:args[3],expires_at:args[4]};return {rows:[]}};
    if(sql.includes('CREATE TABLE')){ddl++;return {rows:[]}};
    if(sql.includes('REVOKE ALL'))return {rows:[]};
    if(sql.includes('pg_get_viewdef'))return {rows:views.map(name=>({name,definition:replacedView&&name==='preexisting_assessment_link'?'upgraded':'fixture',options:['security_barrier=true']}))};
    if(sql.includes('pg_get_functiondef'))return {rows:[...functions,'bound_case_ref()','source_context()'].map(signature=>({schema:'fixture',signature,definition:replacedContext&&signature==='source_context()'?'upgraded':'fixture',owner:'fixture'}))};
    if(sql.includes('INSERT INTO finser_delivery_read.installation_manifest')){storedManifest={assets_digest:args[0],schema_digest:args[1],approval_digest:args[2],pin_digest:args[3]};installed=true;return {rows:[]}};
    if(sql.includes('SELECT assets_digest'))return {rows:[{...storedManifest}]};
    if(sql.includes('SELECT payload,operator_key'))return {rows:[storedPin]};
    if(sql.includes('AS limited')&&sql.includes('AS isolated'))return {rows:[{limited:true,isolated:!unsafe}]};
    if(sql.includes('AS no_direct_tables'))return {rows:[{no_direct_tables:true,no_schema_create:true,boundary_usage:true,pin_private:true,manifest_private:true,no_context_bypass:true,database_limited:true}]};
    if(sql.includes('c.relname AS name,c.relkind'))return {rows:[...views.map(name=>({name,kind:'v',readable:true,no_write:true,barrier:true})),...['scope_pin','installation_manifest'].map(name=>({name,kind:'r',readable:false,no_write:true,barrier:false}))]};
    if(sql.includes('AS private_acl'))return {rows:[...functions.map(signature=>({signature,executable:true,private_acl:true,definer:true})),{signature:'bound_case_ref()',executable:false,private_acl:true,definer:true}]};
    if(sql.startsWith('UPDATE finser_delivery_read.installation_manifest')){
      assert.deepEqual([storedManifest.assets_digest,storedManifest.schema_digest,storedManifest.approval_digest,storedManifest.pin_digest],args.slice(2));
      storedManifest={...storedManifest,assets_digest:args[0],schema_digest:args[1]};return {rows:[],rowCount:1};
    }
    throw Error('Unexpected fixture SQL shape');
  };
  const dependencies={verifyArchive:async()=>({archiveCount:1,preinquiryDecisionCount:0,preinquiryDispatchCount:0}),createScramVerifier:()=>`SCRAM-SHA-256$4096:${Buffer.alloc(16,1).toString('base64')}$${Buffer.alloc(32,2).toString('base64')}:${Buffer.alloc(32,3).toString('base64')}`,
    prepareC02DeliveryPin:input=>{pinDerived++;assert.equal(input.source.authenticated,true);return malformedSource?null:{...input.binding,holderBinding:input.holderBinding,plan:input.plan,draftRef:input.draftRef,assessmentId:'00000000-0000-4000-8000-000000000001',resolutionReceiptSignature:hash(1),expiresAt:input.expiresAt}},readSql:async name=>name.includes('c02')?'fixture-context':'fixture-boundary'};
  return {tx:{query},dependencies,stats:()=>({ddl,pinDerived}),queries,markFirstInstall(){storedManifest.assets_digest=firstAssets},manifest:()=>({...storedManifest}),corruptSchema(){storedManifest.schema_digest=hash(0)}};
}

test('installer verifies signed prior source before any installation, persists one pin, and re-verifies without DDL',async()=>{
  const release=verifyDeliveryStatusRelease(env,now);const fake=fakeInstallation();
  const install=await installOrVerifyDeliveryStatus(fake.tx,release,fake.dependencies);
  assert.equal(install.verified,true);assert.equal(install.installed,true);assert.deepEqual(fake.stats(),{ddl:4,pinDerived:1});
  const verify=await installOrVerifyDeliveryStatus(fake.tx,{...release,installing:false},fake.dependencies);
  assert.equal(verify.installed,false);assert.deepEqual(fake.stats(),{ddl:4,pinDerived:1});
  const malformed=fakeInstallation({malformedSource:true});
  await assert.rejects(()=>installOrVerifyDeliveryStatus(malformed.tx,release,malformed.dependencies),/signed-source/);
  assert.deepEqual(malformed.stats(),{ddl:0,pinDerived:1});
});

test('unexpected role membership fails closed before a successful release can be reported',async()=>{
  const fake=fakeInstallation({unsafe:true});
  await assert.rejects(()=>installOrVerifyDeliveryStatus(fake.tx,verifyDeliveryStatusRelease(env,now),fake.dependencies),/\(role\)/);
});

test('one-shot upgrade verifies the prior asset, schema, pin and role before exactly two replacements; normal checks never migrate',async()=>{
  const release=verifyDeliveryStatusRelease(env,now),fake=fakeInstallation();
  await installOrVerifyDeliveryStatus(fake.tx,release,fake.dependencies);
  fake.markFirstInstall();
  const previous=fake.manifest(),readOnly={...release,installing:false},upgrade={...readOnly,upgrading:true};
  const dependencies={...fake.dependencies,readSql:readRealSql};
  await assert.rejects(()=>installOrVerifyDeliveryStatus(fake.tx,readOnly,dependencies),/\(manifest\)/);
  assert.deepEqual(fake.stats(),{ddl:4,pinDerived:1});
  const offset=fake.queries.length;
  const result=await installOrVerifyDeliveryStatus(fake.tx,upgrade,dependencies);
  assert.equal(result.upgraded,true);assert.equal(result.installed,false);assert.notEqual(result.manifest,firstAssets);
  const statements=fake.queries.slice(offset);
  const replaced=statements.filter(sql=>sql.includes('CREATE OR REPLACE'));
  assert.equal(replaced.length,2);
  assert.match(replaced[0],/draft\."currentStep"=5 AND auco\."draftId"=draft\.id AND auco\.state='SIGNED'/);
  assert.match(replaced[1],/l\.proof_source='institutional-verified'/);
  assert.ok(!replaced[1].includes("l.draft_ref=(SELECT"));
  assert.ok(statements.findIndex(sql=>sql.includes('AS private_acl'))<statements.indexOf(replaced[0]));
  assert.ok(statements.findIndex(sql=>sql.startsWith('UPDATE finser_delivery_read.installation_manifest'))>statements.indexOf(replaced[1]));
  assert.equal(fake.manifest().approval_digest,previous.approval_digest);assert.equal(fake.manifest().pin_digest,previous.pin_digest);
  assert.notEqual(fake.manifest().schema_digest,previous.schema_digest);
  assert.deepEqual(fake.stats(),{ddl:6,pinDerived:1});
  assert.equal((await installOrVerifyDeliveryStatus(fake.tx,readOnly,dependencies)).upgraded,undefined);
  assert.equal((await installOrVerifyDeliveryStatus(fake.tx,upgrade,dependencies)).upgraded,undefined);
  assert.deepEqual(fake.stats(),{ddl:6,pinDerived:1});
});

test('upgrade rejects tampered old schema, or any unrelated asset mutation before DDL',async()=>{
  const release=verifyDeliveryStatusRelease(env,now),upgrade={...release,installing:false,upgrading:true};
  for(const tamper of ['schema','asset']){
    const fake=fakeInstallation();await installOrVerifyDeliveryStatus(fake.tx,release,fake.dependencies);fake.markFirstInstall();
    if(tamper==='schema')fake.corruptSchema();
    const dependencies={...fake.dependencies,readSql:name=>tamper==='asset'?readRealSql(name)+'\n-- unexpected edit':readRealSql(name)};
    await assert.rejects(()=>installOrVerifyDeliveryStatus(fake.tx,upgrade,dependencies),tamper==='schema'?/\(manifest\)/:/\(upgrade-assets\)/);
    assert.deepEqual(fake.stats(),{ddl:4,pinDerived:1});
  }
});
