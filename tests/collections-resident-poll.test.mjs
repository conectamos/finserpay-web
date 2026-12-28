import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,createHmac,X509Certificate} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createJiti} from 'jiti';

// Runtime under test is the isolated copy, dependencies from the exact
// deployed 6e3a9b0 checkout. No real database or Meta requests.
const base=fileURLToPath(new URL('../../finser-collections-shadow-review-848e/',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':base,'server-only':path.join(base,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCollectionsLiveRuntime,livePath}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts');
const pem=readFileSync(path.join(base,'scripts/movil-ai-mfin/tls-ca-root-fixture.pem'),'utf8'),ca=new X509Certificate(pem);
const date=new Date(Date.parse(ca.validFrom)+10_000),clock=()=>date,scopeRef='MCOL-S-'+'1'.repeat(32),ownerRevision='OWNER-REV-0001',proofDigest='a'.repeat(64);
const requestKey=Buffer.alloc(32,1),responseKey=Buffer.alloc(32,2),requestKeyId='fixture-monitor-key';
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_';
const env={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',[prefix+'SCOPE_REF']:scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
  [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/postgres`,[prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
  [prefix+'REQUEST_KEY_ID']:requestKeyId,[prefix+'REQUEST_KEY_HEX']:requestKey.toString('hex'),[prefix+'RESPONSE_KEY_ID']:'fixture-response',[prefix+'RESPONSE_KEY_HEX']:responseKey.toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848'};
const role={login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true};
const native={inbound_id:'00000000-0000-4000-8000-000000000001',conversation_id:'00000000-0000-4000-8000-000000000002',conversation_version:1,inbound_at:new Date(date.getTime()-2000),action_kind:'greeting',reply_text:'¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?',proof_ref:'OWNER-PROOF-0001',observed_at:new Date(date.getTime()-1000),valid_until:new Date(date.getTime()+60000)};

function fixture({mode='shadow',pending=false,providerFailure=false,settlementReadiness=undefined}={}){
  let providerChecks=0,sends=0;const queries=[];
  const factory=()=>({async connect(){return{async query(sql){queries.push(sql);
    if(sql.startsWith('SELECT session_user'))return{rows:[role]};
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return{rows:mode==='live'?[{owner_revision:ownerRevision,proof_digest:proofDigest}]:[]};
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe'))return{rows:pending?[native]:[]};
    if(sql.startsWith('SELECT * FROM movil_collections_live.service_state'))return{rows:[{mode,owner_revision:ownerRevision,proof_digest:proofDigest,heartbeat_at:null,conflict:false}]};
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve'))throw new Error('Unexpected reservation');
    return{rows:[]};},release(){}};}});
  const provider=()=>({async verifyConnection(){providerChecks++;if(providerFailure)throw new Error('Synthetic unavailable');return{};},async sendText(){sends++;throw new Error('Unexpected send');}});
  const runtime=createCollectionsLiveRuntime(env,provider,factory,clock,settlementReadiness);
  return{runtime,queries,get providerChecks(){return providerChecks;},get sends(){return sends;}};
}

test('resident shadow and unassigned/idle live cycles perform zero provider calls',async()=>{
  const shadow=fixture();for(let n=0;n<3;n++)assert.deepEqual(await shadow.runtime.tick(),{observed:0,accepted:0,held:1});
  assert.equal(shadow.providerChecks,0);assert.equal(shadow.sends,0);assert.equal(shadow.queries.filter(sql=>sql.startsWith('SELECT * FROM movil_collections_live.resident_admit')).length,3);assert.ok(!shadow.queries.some(sql=>sql.startsWith('SELECT * FROM movil_collections_live.observe')));
  const live=fixture({mode:'live'});for(let n=0;n<3;n++)assert.deepEqual(await live.runtime.tick(),{observed:0,accepted:0,held:0});
  assert.equal(live.providerChecks,0);assert.equal(live.sends,0);assert.equal(live.queries.filter(sql=>sql.startsWith('SELECT * FROM movil_collections_live.observe')).length,3);
});

test('a current live turn still requires provider verification before any reservation and fails closed',async()=>{
  const f=fixture({mode:'live',pending:true,providerFailure:true});
  assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:0,held:1});
  assert.equal(f.providerChecks,1);assert.equal(f.sends,0);assert.ok(!f.queries.some(sql=>sql.startsWith('SELECT * FROM movil_collections_live.reserve')));
});

test('explicit signed readiness still verifies the native provider in shadow before cutover',async()=>{
  const f=fixture(),body=Buffer.from(JSON.stringify({version:1,requestRef:'FIXTURE-READINESS-01',issuedAt:date.toISOString(),owner:{scopeRef,ownerRevision,proofDigest},operation:'readiness'}));
  const timestamp=date.toISOString(),nonce='d'.repeat(32),hash=createHash('sha256').update(body).digest('hex');
  const signature=createHmac('sha256',requestKey).update(['finser-collections-live-request-v1','POST',livePath,requestKeyId,timestamp,nonce,hash].join('\n')).digest('hex');
  const response=await f.runtime.POST(new Request(`http://localhost${livePath}`,{method:'POST',body,headers:{'content-type':'application/json','x-mfin-collections-key-id':requestKeyId,'x-mfin-collections-timestamp':timestamp,'x-mfin-collections-nonce':nonce,'x-mfin-collections-signature':signature}}));
  assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer()),result=JSON.parse(bytes).result;
  assert.equal(result.mode,'shadow');assert.equal(result.capabilities.handoff,true);assert.equal(result.capabilities.dispatch,false);assert.equal(f.providerChecks,1);assert.equal(f.sends,0);
  const receipt=createHmac('sha256',responseKey).update(['finser-collections-live-response-v1','fixture-response',createHash('sha256').update(bytes).digest('hex')].join('\n')).digest('hex');
  assert.equal(response.headers.get('x-mfin-collections-response-signature'),receipt);
});

test('signed settlement-readiness only exposes independent provider/aggregate counts, exact scope/revision and no dispatch',async()=>{
  const counts={emailQueued:1,whatsappQueued:2,whatsappProcessing:0,whatsappUncertain:0,whatsappSent:42,whatsappFailed:0,daptaOpenClaims:0};
  let reads=0;const expected={status:'settlement-readiness',provider:'dapta',nativeReady:false,reason:'META_RATE_LIMITED',counts,historicalHold:{eligible:false,cutoff:'2026-12-28T03:02:42.611Z',count:0,digest:null},observedAt:date.toISOString()};
  const f=fixture({settlementReadiness:async()=>{reads++;return expected;}});
  async function call(revision,signatureOverride){
    const body=Buffer.from(JSON.stringify({version:1,requestRef:'FIXTURE-SETTLEMENT-01',issuedAt:date.toISOString(),owner:{scopeRef,ownerRevision:revision,proofDigest},operation:'settlement-readiness'}));
    const timestamp=date.toISOString(),nonce='e'.repeat(32),hash=createHash('sha256').update(body).digest('hex');
    const signature=createHmac('sha256',requestKey).update(['finser-collections-live-request-v1','POST',livePath,requestKeyId,timestamp,nonce,hash].join('\n')).digest('hex');
    const response=await f.runtime.POST(new Request(`http://localhost${livePath}`,{method:'POST',body,headers:{'content-type':'application/json','x-mfin-collections-key-id':requestKeyId,'x-mfin-collections-timestamp':timestamp,'x-mfin-collections-nonce':nonce,'x-mfin-collections-signature':signatureOverride??signature}}));
    const bytes=Buffer.from(await response.arrayBuffer());return{response,bytes,result:JSON.parse(bytes).result};
  }
  assert.equal((await call(ownerRevision,'0'.repeat(64))).response.status,401);assert.equal(reads,0);
  const wrong=await call('OWNER-WRONG-REVISION');assert.deepEqual(wrong.result,{status:'blocked',reason:'authority'});assert.equal(reads,0);
  const good=await call(ownerRevision);assert.equal(good.response.status,200);assert.deepEqual(good.result,expected);assert.equal(reads,1);
  assert.equal(f.providerChecks,0);assert.equal(f.sends,0);assert.ok(!f.queries.some(sql=>sql.startsWith('SELECT * FROM movil_collections_live.resident_admit')));
  const receipt=createHmac('sha256',responseKey).update(['finser-collections-live-response-v1','fixture-response',createHash('sha256').update(good.bytes).digest('hex')].join('\n')).digest('hex');
  assert.equal(good.response.headers.get('x-mfin-collections-response-signature'),receipt);
});
