import { strict as assert } from 'node:assert';
import { createHash, generateKeyPairSync, sign, X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createJiti } from 'jiti';
import pg from 'pg';

const root=fileURLToPath(new URL('..',import.meta.url));
const serverOnly=fileURLToPath(new URL('../node_modules/next/dist/compiled/server-only/empty.js',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':serverOnly}});
const {installedDeliveryStatusRoute,deliveryHistoricalReceiptOpener}=await jiti.import('../lib/integraciones/movil-ai/delivery-status-installed-source.ts');
const {sealVerifiedProviderReceipt,providerReceiptSigningBytes}=await jiti.import('../lib/integraciones/movil-ai/institutional-provider-registry.ts');
const {acceptedDeliveryPlanDigest}=await jiti.import('../lib/integraciones/movil-ai/delivery-status-source.ts');
const {signDeliveryStatus,deliveryRequestChannel,deliveryStatusPath}=await jiti.import('../lib/integraciones/movil-ai/delivery-status.ts');
const {digestOpaque}=await jiti.import('../lib/integraciones/movil-ai/capture-service.ts');

const key=n=>Buffer.alloc(32,n);
const ref=(type,n)=>'MFIN-'+(type?type+'-':'')+String(n).repeat(32);
const hash=n=>String(n).repeat(64);
const now=new Date();
const expiresAt=new Date(now.getTime()+60_000).toISOString();
const earlier=new Date(now.getTime()-10_000).toISOString();
const binding={caseRef:ref('',1),scopeRef:ref('V',2),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+String(3).repeat(32),planDigest:''};
const plan={device:'iPhone Demo',price:1000000,initial:100000,installments:12,paymentPerInstallment:100000,acceptedAt:earlier,quoteObservedAt:earlier};
binding.planDigest=acceptedDeliveryPlanDigest(plan);
const prior={caseRef:binding.caseRef,scopeRef:binding.scopeRef,actorRef:ref('O',4),referralRef:binding.referralRef,consentRef:ref('C',5),consentEventRef:ref('E',6),archiveRef:ref('E',7),authorizationDigest:hash(4),archiveSubmissionDigest:hash(5),holderStatusDigest:hash(6)};
const approval={binding,acceptedPlan:plan,previousImeiBinding:prior,sourceProofDigest:hash(7),maximumExpiry:expiresAt};
const channels={'movil-delivery-status-to-finser':{id:'request-fixture',secret:key(3).toString('base64url')},'finser-delivery-status-to-movil':{id:'receipt-fixture',secret:key(4).toString('base64url')}};

// Generate an ephemeral synthetic public CA in memory. No certificate or key
// material from production is used, and no connection reaches a database.
const der=(tag,...parts)=>{
  const content=Buffer.concat(parts);let length;
  if(content.length<128)length=Buffer.from([content.length]);
  else {const bytes=Buffer.from(content.length.toString(16).padStart(Math.ceil(content.length.toString(16).length/2)*2,'0'),'hex');length=Buffer.concat([Buffer.from([128+bytes.length]),bytes])}
  return Buffer.concat([Buffer.from([tag]),length,content]);
};
const seq=(...parts)=>der(0x30,...parts),oid=hex=>der(0x06,Buffer.from(hex,'hex'));
const caPair=generateKeyPairSync('ed25519');
const algorithm=seq(oid('2b6570'));
const name=seq(der(0x31,seq(oid('550403'),der(0x0c,Buffer.from('delivery-fixture-ca')))));
const validity=seq(der(0x17,Buffer.from('200101000000Z')),der(0x17,Buffer.from('451231235959Z')));
const extensions=der(0xa3,seq(seq(oid('551d13'),der(1,Buffer.from([255])),der(4,seq(der(1,Buffer.from([255])))))));
const tbs=seq(der(0xa0,der(2,Buffer.from([2]))),der(2,Buffer.from([1])),algorithm,name,validity,name,caPair.publicKey.export({type:'spki',format:'der'}),extensions);
const ca=new X509Certificate(seq(tbs,algorithm,der(3,Buffer.from([0]),sign(null,tbs,caPair.privateKey))));
assert.equal(ca.ca,true);
assert.equal(ca.verify(ca.publicKey),true);

const env={
  FINSER_MFIN_DELIVERY_STATUS_ENABLED:'true',FINSER_MFIN_DELIVERY_STATUS_EXPIRES_AT:expiresAt,
  FINSER_MFIN_DELIVERY_STATUS_APPROVAL_JSON:JSON.stringify(approval),FINSER_MFIN_DELIVERY_STATUS_BINDING_JSON:JSON.stringify(binding),
  FINSER_MFIN_DELIVERY_STATUS_KEYS_JSON:JSON.stringify(channels),FINSER_MFIN_DELIVERY_STATUS_DIGEST_KEY:key(1).toString('base64url'),
  FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY:key(2).toString('base64url'),FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:'fixture-principal',FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:hash(9),
  FINSER_MFIN_DELIVERY_STATUS_DATABASE_URL:`postgresql://finser_mfin_delivery_reader_login:${key(5).toString('base64url')}@fixture.railway.internal:5432/fixture`,
  FINSER_MFIN_PG_CA_PEM:ca.toString(),FINSER_MFIN_EXPECTED_PG_CA_SHA256:ca.fingerprint256,
};
const anonymous=()=>new Request('https://finserpay.com'+deliveryStatusPath,{method:'POST'});

test('absent issuer registry allows configured route authentication, invalid or explicitly empty issuer registry keeps it unavailable',async()=>{
  assert.equal((await installedDeliveryStatusRoute(env)(anonymous())).status,401);
  for(const value of ['', '{}', 'null','invalid',JSON.stringify({issuer:'invalid PEM'})]){
    assert.throws(()=>deliveryHistoricalReceiptOpener(value,key(2)));
    assert.equal((await installedDeliveryStatusRoute({...env,FINSER_MFIN_PROVIDER_RECEIPT_PUBLIC_KEYS_JSON:value})(anonymous())).status,503);
  }
  assert.equal((await installedDeliveryStatusRoute({...env,FINSER_MFIN_DELIVERY_STATUS_ENABLED:'false'})(anonymous())).status,503);
});

test('absence never verifies history; genuine configured issuer verifies only a valid signed and sealed receipt',async()=>{
  const issuer=generateKeyPairSync('ed25519');
  const publicKeys=new Map([['fixture-issuer',issuer.publicKey]]),registry=JSON.stringify({'fixture-issuer':issuer.publicKey.export({type:'spki',format:'pem'}).toString()});
  const payload={approved:true,historicalFixture:true};
  const metadata={kind:'historical-assessment-consent',caseRef:binding.caseRef,subjectRef:hash(8),allyId:1,issuedAt:earlier,expiresAt,state:'active',source:'institutional-verified',keyId:'fixture-issuer',payloadDigest:digestOpaque(payload)};
  const signature=sign(null,providerReceiptSigningBytes(metadata),issuer.privateKey).toString('base64url');
  const receipt=sealVerifiedProviderReceipt(metadata,payload,signature,publicKeys,key(2));
  const absent=deliveryHistoricalReceiptOpener(undefined,key(2)),configured=deliveryHistoricalReceiptOpener(registry,key(2));
  assert.equal(absent(receipt,now),null);
  assert.deepEqual(configured(receipt,now),payload);
  assert.equal(configured({...receipt,signature:Buffer.alloc(64).toString('base64url')},now),null);
  assert.equal((await installedDeliveryStatusRoute({...env,FINSER_MFIN_PROVIDER_RECEIPT_PUBLIC_KEYS_JSON:registry})(anonymous())).status,401);
});

test('signed current read with absent issuer waits for identity without verifying historic authorization or reaching a real connection',async()=>{
  const originalConnect=pg.Pool.prototype.connect;let connections=0,released=false,privateReads=0;
  const context={draftId:1,draftRef:ref('B',9),assessmentId:'00000000-0000-4000-8000-000000000001',creditId:null,scope:{allyId:1,sedeId:1,userId:1,sellerId:1,role:'seller'},consentEventRef:prior.consentEventRef,open:true,planMatches:true,officialFinalized:false,officialDeliverable:false,evidenceCount:0,enrollmentReviewId:null,aucoLinked:false,readAt:now.toISOString()};
  pg.Pool.prototype.connect=async function(){connections++;return {async query(statement){
    if(statement.includes('session_user::text AS login'))return {rows:[{login:'finser_mfin_delivery_reader_login',role:'finser_mfin_delivery_reader_login',encrypted:true}]};
    if(statement.startsWith('BEGIN')||statement==='COMMIT'||statement==='ROLLBACK')return {rows:[]};
    if(statement.includes('read_approved_context'))return {rows:[{value:context}]};
    if(statement.includes('SELECT "draftId","creditoId","processUuid",state,revision'))return {rows:[]};
    if(statement.includes('SELECT kind,subject_ref,issued_at'))return {rows:[]};
    if(statement.includes('FROM finser_delivery_read."CreditoBorrador" b JOIN')){privateReads++;return {rows:[{id:1,clienteDocumento:'123456',imei:'123456789012345',payload:{},credit_id:null}]}};
    if(statement.includes('to_regclass'))return {rows:[{present:true}]};
    if(statement.includes('FROM finser_delivery_read."AucoFactoryProcess"'))return {rows:[]};
    if(statement.includes('FROM finser_delivery_read.preexisting_assessment_link'))return {rows:[]};
    throw Error('Unexpected synthetic read');
  },release(){released=true}}};
  try{
    const signed=signDeliveryStatus(deliveryRequestChannel,{id:channels[deliveryRequestChannel].id,secret:key(3)},{version:1,requestRef:ref('E',8),...binding},new Date());
    const response=await installedDeliveryStatusRoute(env)(new Request('https://finserpay.com'+deliveryStatusPath,{method:'POST',headers:signed.headers,body:signed.body}));
    assert.equal(response.status,200);
    const value=await response.json();assert.equal(value.status,'waiting-identity');assert.equal(value.historicalConsentVerified,false);assert.equal(value.creditFinalized,false);assert.equal(value.creditCheckPerformed,false);
    assert.equal(connections,1);assert.equal(privateReads,1);assert.equal(released,true);
  }finally{pg.Pool.prototype.connect=originalConnect}
});
