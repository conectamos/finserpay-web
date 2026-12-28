import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
import {readFileSync} from 'node:fs';
import {X509Certificate} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

const jiti=createJiti(import.meta.url);
const {signShadowRequest,verifyShadowRequest,signShadowResponse,verifyShadowResponse,handleVerifiedShadowRequest,shadowPath}=await jiti.import('../lib/integraciones/movil-ai/collections-shadow/protocol.ts');
const {createShadowPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-shadow/source.ts');
const {createShadowRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-shadow/runtime.ts');
const {readCollectionsShadowRelease,prepareCollectionsShadowFromRailway}=await import('../scripts/movil-ai-mfin/install-collections-shadow.mjs');
const now=new Date('2026-12-27T23:00:00.000Z');
const scopeRef='MCOL-S-0123456789abcdef0123456789abcdef',requestKey={id:'test-request-v1',secret:Buffer.alloc(32,1)},responseKey={id:'test-response-v1',secret:Buffer.alloc(32,2)},referenceKey=Buffer.alloc(32,3);
const scope={scope_ref:scopeRef,sender:'+573124085562',phone_number_id:'1162059967000416',waba_id:'2148284059050848',workspace_id:'workspace-demo',agent_id:'agent-demo',agent_channel_id:'channel-demo',mode:'shadow',owner:'diana-or-native',feed_enabled:true,approved_at:'2026-12-27T22:00:00.000Z',valid_until:'2026-12-28T22:00:00.000Z',observe_since:'2026-12-27T22:00:00.000Z'};
const event={event_key:'00000000-0000-4000-8000-000000000001',conversation_key:'00000000-0000-4000-8000-000000000003',verified_at:'2026-12-27T22:59:00.000Z',message_at:'2026-12-27T22:58:00.000Z',fingerprint:'a'.repeat(64)};
const common={version:1,requestRef:'MCOL-E-0123456789abcdef0123456789abcde0',scopeRef,issuedAt:now.toISOString()};
const readiness={...common,operation:'shadow-readiness'};
const feed={...common,operation:'shadow-turns',cursor:null};
const wire=request=>({method:'POST',path:shadowPath,...signShadowRequest(request,requestKey,now,'a'.repeat(32))});
const resultReady={status:'ready',mode:'shadow',sender:'+573124085562',owner:'diana-or-native',sendingEnabled:false,feedEnabled:true};

test('request and receipt signed correlation, wrong key, expiry, tamper, unsupported live operation rejected',()=>{
  const signed=wire(readiness);
  assert.deepEqual(verifyShadowRequest(signed,requestKey,now),readiness);
  assert.equal(verifyShadowRequest(signed,responseKey,now),null);
  assert.equal(verifyShadowRequest(signed,requestKey,new Date(now.getTime()+120001)),null);
  assert.equal(verifyShadowRequest({...signed,path:'/api/mfin/collections/transport'},requestKey,now),null);
  const altered=Uint8Array.from(signed.body);altered[altered.length-2]^=1;
  assert.equal(verifyShadowRequest({...signed,body:altered},requestKey,now),null);
  assert.throws(()=>wire({...common,operation:'send'}));
  const response=signShadowResponse(signed.body,resultReady,responseKey,now);
  assert.deepEqual(verifyShadowResponse(response,signed.body,responseKey,now),resultReady);
  assert.equal(verifyShadowResponse(response,wire(feed).body,responseKey,now),null);
  assert.equal(verifyShadowResponse(response,signed.body,requestKey,now),null);
  assert.throws(()=>signShadowResponse(signed.body,{...resultReady,sendingEnabled:true},responseKey,now));
});

test('scope is owner-bound, readiness does not read feed, opaque cursor and projection reject tampering',async()=>{
  let examined=0;
  const ports=createShadowPorts({scope:async()=>scope,turns:async(_ref,_afterAt,afterId)=>{examined++;return afterId?[]:[event]}},referenceKey,now);
  const readyResult=await handleVerifiedShadowRequest(readiness,ports,now);
  assert.deepEqual(readyResult,resultReady);
  assert.equal(examined,0);
  const page=await handleVerifiedShadowRequest(feed,ports,now);
  assert.equal(page.status,'read');assert.equal(page.turns.length,1);assert.match(page.cursor,/^[A-Za-z0-9_-]+$/);
  assert.equal(page.turns[0].ownership,'diana-or-native');assert.equal(page.turns[0].kind,'unknown');
  assert.equal(page.turns[0].receivedAt,event.message_at);
  assert.doesNotMatch(JSON.stringify(page),new RegExp(event.event_key));
  assert.doesNotMatch(JSON.stringify(page),new RegExp(event.conversation_key));
  assert.doesNotMatch(JSON.stringify(page),new RegExp(event.fingerprint));
  const next=await handleVerifiedShadowRequest({...feed,cursor:page.cursor},ports,now);
  assert.deepEqual(next,{status:'read',observedAt:now.toISOString(),cursor:page.cursor,turns:[]});
  const changed=page.cursor.slice(0,-1)+(page.cursor.endsWith('A')?'B':'A');
  assert.deepEqual(await handleVerifiedShadowRequest({...feed,cursor:changed},ports,now),{status:'blocked',reason:'UNAVAILABLE'});
  const wrong=createShadowPorts({scope:async()=>({...scope,owner:'movil'}),turns:async()=>{throw Error('unexpected')}},referenceKey,now);
  assert.deepEqual(await handleVerifiedShadowRequest(readiness,wrong,now),{status:'blocked',reason:'SCOPE'});
  const paused=createShadowPorts({scope:async()=>({...scope,feed_enabled:false}),turns:async()=>{throw Error('unexpected')}},referenceKey,now);
  assert.deepEqual(await handleVerifiedShadowRequest(feed,paused,now),{status:'blocked',reason:'MODE'});
});

function fixtureEnv(){
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8');
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+1000);
  const pass=Buffer.alloc(32,4).toString('base64url');
  const prefix='FINSER_MOVIL_COLLECTIONS_SHADOW_';
  const env={
    DATABASE_URL:`postgresql://postgres:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    RAILWAY_GIT_COMMIT_SHA:'2'.repeat(40),
    [prefix+'RELEASE_COMMIT']:'2'.repeat(40),
    [prefix+'BASE_COMMIT']:'848e30f1ae14d136a01ad263a1cd20fe44fc8f7b',
    [prefix+'INSTALL_ENABLED']:'true',
    [prefix+'PG_ROLE']:'movil_collections_shadow_reader',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_shadow_reader:${pass}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
    [prefix+'REQUEST_KEY_ID']:requestKey.id,[prefix+'REQUEST_KEY_HEX']:requestKey.secret.toString('hex'),
    [prefix+'RESPONSE_KEY_ID']:responseKey.id,[prefix+'RESPONSE_KEY_HEX']:responseKey.secret.toString('hex'),
    [prefix+'REFERENCE_KEY_HEX']:referenceKey.toString('hex'),[prefix+'SCOPE_REF']:scopeRef,
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phone_number_id,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.waba_id,
    DAPTA_ATTENTION_WORKSPACE_ID:scope.workspace_id,DAPTA_ATTENTION_AGENT_ID:scope.agent_id,DAPTA_ATTENTION_AGENT_CHANNEL_ID:scope.agent_channel_id,
  };
  const approvedAt=new Date(date.getTime()-500).toISOString();
  env[prefix+'SCOPE_APPROVAL_JSON']=JSON.stringify({scopeRef,sender:scope.sender,phoneNumberId:scope.phone_number_id,wabaId:scope.waba_id,workspaceId:scope.workspace_id,agentId:scope.agent_id,agentChannelIdFromConfig:true,approvedAt,observeSince:approvedAt,validUntil:new Date(date.getTime()+60_000).toISOString(),feedEnabled:true,ownerApprovalDigest:'c'.repeat(64)});
  return {env,date,prefix}
}

test('release preflight distinguishes install off, activation guard, exact channel and separate credentials',()=>{
  const {env,date,prefix}=fixtureEnv();
  assert.equal(readCollectionsShadowRelease(env,date).activating,false);
  assert.throws(()=>readCollectionsShadowRelease({...env,[prefix+'ENABLED']:'true'},date));
  const combined={...env,[prefix+'ENABLED']:'true',[prefix+'ACTIVATION_VERIFY_ENABLED']:'true',[prefix+'REGISTER_SCOPE_ENABLED']:'true'};
  const release=readCollectionsShadowRelease(combined,date);
  assert.equal(release.activating,true);assert.equal(release.scope.agentChannelId,scope.agent_channel_id);
  assert.throws(()=>readCollectionsShadowRelease({...combined,DAPTA_ATTENTION_AGENT_ID:'other-agent'},date));
  assert.throws(()=>readCollectionsShadowRelease({...combined,[prefix+'REFERENCE_KEY_HEX']:requestKey.secret.toString('hex')},date));
  assert.throws(()=>readCollectionsShadowRelease({...combined,RAILWAY_GIT_COMMIT_SHA:'3'.repeat(40)},date));
});

test('combined predeploy seeds only exact owner scope and verifies TLS/restricted reader before shadow activation',async()=>{
  const {env,date,prefix}=fixtureEnv();
  const combined={...env,[prefix+'ENABLED']:'true',[prefix+'ACTIVATION_VERIFY_ENABLED']:'true',[prefix+'REGISTER_SCOPE_ENABLED']:'true'};
  const calls=[],clients=[];
  const createClient=config=>{
    clients.push(config);
    const role=config.user,owner=role==='postgres';
    return{async connect(){},async end(){},async query(sql,args=[]){
      calls.push({role,sql,args});
      if(sql.startsWith('SELECT session_user'))return{rows:[{login:role,role,encrypted:true}]};
      if(sql.startsWith('SELECT rolcanlogin'))return{rows:[{rolcanlogin:false}]};
      if(sql.includes('AS no_other_definers'))return{rows:[{restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]};
      if(sql.includes('count(*)::integer AS n'))return{rows:[{n:1}]};
      if(sql.includes('AS matched'))return{rows:[{matched:true}]};
      if(sql.startsWith('SELECT * FROM movil_collections_shadow.read_scope'))return{rows:[{feed_enabled:true}]};
      if(sql.startsWith('SELECT * FROM movil_collections_shadow.read_turns')){assert.notEqual(args[0],scopeRef);return{rows:[]}}
      assert.ok(owner,'only owner can provision schema or scope');
      return{rows:[]};
    }}
  };
  const summary=await prepareCollectionsShadowFromRailway(combined,{now:date,createClient});
  assert.equal(summary.enabled,true);assert.equal(summary.scopeRows,1);assert.equal(summary.readerTlsVerified,true);
  assert.equal(summary.messagesSent,0);assert.equal(summary.rawTableAccess,false);
  assert.equal(clients.length,2);assert.ok(clients.every(client=>client.ssl.rejectUnauthorized));
  assert.ok(calls.some(call=>call.sql.startsWith('INSERT INTO movil_collections_shadow.scope')&&call.args[0]===scopeRef));
  const roleAlter=calls.find(call=>call.sql.startsWith('ALTER ROLE'));
  assert.match(roleAlter.sql,/SCRAM-SHA-256/);
  assert.ok(!roleAlter.sql.includes(clients[1].password));
  const readonly={...combined,[prefix+'INSTALL_ENABLED']:'false',[prefix+'REGISTER_SCOPE_ENABLED']:'false'};
  calls.length=0;
  const proof=await prepareCollectionsShadowFromRailway(readonly,{now:date,createClient});
  assert.equal(proof.enabled,true);assert.equal(proof.schemaInstalled,false);
  assert.ok(calls.some(call=>call.sql==='BEGIN READ ONLY'));
  assert.ok(!calls.some(call=>call.sql.includes('CREATE SCHEMA')||call.sql.startsWith('ALTER ROLE')||call.sql.startsWith('INSERT INTO')));
});

test('runtime is closed by default and rejects credentials without querying DB; signed readiness uses verified read-only role',async()=>{
  let opened=0;
  const {env,date,prefix}=fixtureEnv(),queries=[];
  const closed=createShadowRuntime({},()=>{throw Error('unexpected pool')});
  assert.equal((await closed.POST(new Request(`http://localhost${shadowPath}`,{method:'POST'}))).status,503);
  const clock=()=>date,active={...env,[prefix+'ENABLED']:'true'};
  const runtime=createShadowRuntime(active,()=>{opened++;return {async connect(){return {async query(sql,args){queries.push(sql);if(sql.startsWith('SELECT session_user'))return {rows:[{login:'movil_collections_shadow_reader',role:'movil_collections_shadow_reader',encrypted:true,restricted:true,no_raw_tables:true,no_schema_create:true,no_memberships:true,no_other_definers:true}]};
    if(sql.includes('read_scope($1)'))return {rows:[{...scope,approved_at:new Date(date.getTime()-500),observe_since:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60_000)}]};
    return {rows:[]}},release(){}}}}},clock);
  const req={...readiness,issuedAt:date.toISOString()},signed=signShadowRequest(req,requestKey,date,'b'.repeat(32));
  const makeRequest=(headers=signed.headers)=>new Request(`http://localhost${shadowPath}`,{method:'POST',headers,body:signed.body});
  const unsigned=await runtime.POST(makeRequest(new Headers({'content-type':'application/json'})));
  assert.equal(unsigned.status,401);assert.equal(opened,0);
  const response=await runtime.POST(makeRequest());
  assert.equal(response.status,200);assert.equal(opened,1);
  assert.deepEqual(verifyShadowResponse({headers:response.headers,body:new Uint8Array(await response.arrayBuffer())},signed.body,responseKey,date),resultReady);
  assert.ok(queries.includes('BEGIN READ ONLY'));assert.ok(queries.includes('COMMIT'));assert.ok(!queries.some(q=>q.startsWith('SELECT * FROM movil_collections_shadow.read_turns')));
});

test('real PostgreSQL-compatible schema enforces read-only role, exact completed inbound scope, no historical or cross-line rows',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionDaptaEvent"(id uuid PRIMARY KEY,"conversationId" uuid,event text,status text,"workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,"contactId" text,"completedAt" timestamptz,"messageAt" timestamptz,fingerprint text);
      CREATE TABLE public."AttentionMessage"(id uuid,text text)`);
    await db.exec(readFileSync(new URL('../scripts/setup-movil-collections-shadow.sql',import.meta.url),'utf8'));
    await db.query(`INSERT INTO "movil_collections_shadow"."scope"(scope_ref,sender,phone_number_id,waba_id,workspace_id,agent_id,agent_channel_id,feed_enabled,approved_at,valid_until,observe_since,owner_approval_digest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,true,now()-interval '1 hour',now()+interval '1 hour',now()-interval '1 hour',$8)`,[scopeRef,scope.sender,scope.phone_number_id,scope.waba_id,scope.workspace_id,scope.agent_id,scope.agent_channel_id,'c'.repeat(64)]);
    await db.query('INSERT INTO public."AttentionConversation" VALUES($1,\'whatsapp\',true)',[event.conversation_key]);
    await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[event.conversation_key,scope.phone_number_id,scope.waba_id,'hidden-contact']);
    const insert=(id,channel,status,minutes)=>db.query(`INSERT INTO public."AttentionDaptaEvent" VALUES($1,$2,'new_message_received',$3,$4,$5,$6,$7,$8,'hidden-contact',now()-$9*interval '1 minute',now()-$9*interval '1 minute',$10)`,
      [id,event.conversation_key,status,scope.workspace_id,scope.agent_id,channel,scope.phone_number_id,scope.waba_id,minutes,event.fingerprint]);
    await insert(event.event_key,scope.agent_channel_id,'complete',1);
    await insert('00000000-0000-4000-8000-000000000002','foreign-channel','complete',1);
    await insert('00000000-0000-4000-8000-000000000004',scope.agent_channel_id,'pending',1);
    await insert('00000000-0000-4000-8000-000000000005',scope.agent_channel_id,'complete',90);
    await db.exec('SET ROLE movil_collections_shadow_reader');
    assert.equal((await db.query('SELECT * FROM movil_collections_shadow.read_scope($1)',[scopeRef])).rows.length,1);
    const page=(await db.query('SELECT * FROM movil_collections_shadow.read_turns($1,NULL,NULL,now())',[scopeRef])).rows;
    assert.equal(page.length,1);assert.equal(page[0].event_key,event.event_key);
    assert.deepEqual(Object.keys(page[0]),['event_key','conversation_key','verified_at','message_at','fingerprint']);
    assert.equal((await db.query('SELECT * FROM movil_collections_shadow.read_turns($1,NULL,NULL,now())',['unknown-scope'])).rows.length,0);
    await assert.rejects(db.query('SELECT * FROM public."AttentionMessage"'));
    await assert.rejects(db.query('SELECT * FROM movil_collections_shadow.scope'));
    await assert.rejects(db.query('UPDATE public."AttentionDaptaEvent" SET status=\'complete\''));
  }finally{await db.close()}
});
