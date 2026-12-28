import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes,X509Certificate} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,writeFileSync,readFileSync,copyFileSync,mkdtempSync,openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import pg from 'pg';
import {prepareCollectionsLiveFromRailway,selectsCollectionsLiveRelease} from '../scripts/movil-ai-mfin/install-collections-live.mjs';
import {allySettlementDeliverySchemaStatements} from '../scripts/ally-settlement-delivery-schema.mjs';
import {readSettlementQueueEvidence,settlementHistoricalCutoff} from '../scripts/movil-ai-mfin/settlement-historical-hold.mjs';
const pgBin='C:/Program Files/PostgreSQL/18/bin',openssl='C:/Program Files/Git/mingw64/bin/openssl.exe';
const available=process.platform==='win32'&&existsSync(join(pgBin,'initdb.exe'))&&existsSync(openssl);
const exec=(file,args)=>execFileSync(file,args,{windowsHide:true,stdio:'pipe',timeout:60_000});
const pgCommand=(name,args)=>exec(join(pgBin,name+'.exe'),args),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
test('consolidated installer with real PG18/TLS creates shadow only, three isolated logins and preserves native outbox',{skip:!available,timeout:180000},async()=>{
 const dir=mkdtempSync(resolve('../','collections-install-pg18-')),data=join(dir,'data'),port=await freePort(),file=n=>join(dir,n);
 const dbPassword=randomBytes(32).toString('base64url');writeFileSync(file('password.txt'),dbPassword+'\n');
 pgCommand('initdb',['-D',data,'-U','postgres','-A','scram-sha-256','--pwfile',file('password.txt'),'--no-locale','--encoding=UTF8']);
 exec(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file('ca.key'),'-out',file('ca.crt'),'-days','2','-subj','/CN=Fixture CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);
 exec(openssl,['req','-newkey','rsa:2048','-nodes','-keyout',file('server.key'),'-out',file('server.csr'),'-subj','/CN=localhost']);
 writeFileSync(file('ext.cnf'),'basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n');
 exec(openssl,['x509','-req','-in',file('server.csr'),'-CA',file('ca.crt'),'-CAkey',file('ca.key'),'-CAcreateserial','-out',file('server.crt'),'-days','2','-extfile',file('ext.cnf')]);
 copyFileSync(file('server.key'),join(data,'server.key'));copyFileSync(file('server.crt'),join(data,'server.crt'));writeFileSync(join(data,'postgresql.auto.conf'),`ssl=on\nlisten_addresses='127.0.0.1'\nport=${port}\n`);
 const pem=readFileSync(file('ca.crt'),'utf8'),ca=new X509Certificate(pem),pin=ca.fingerprint256.replaceAll(':','').toLowerCase();let server,admin;
 try{
  const fd=openSync(file('postgres.log'),'w');server=spawn(join(pgBin,'postgres.exe'),['-D',data],{windowsHide:true,stdio:['ignore',fd,fd]});closeSync(fd);
  const createClient=config=>new pg.Client({...config,host:'127.0.0.1',port,ssl:{...config.ssl,servername:'localhost'}});
  for(let n=0;n<40;n++){admin=createClient({user:'postgres',password:dbPassword,database:'postgres',ssl:{rejectUnauthorized:true,ca:pem}});try{await admin.connect();break}catch(error){await admin.end();admin=null;if(n===39||server.exitCode!==null)throw error;await sleep(250);}}
  const identityTest=readFileSync(new URL('./collections-live-identity.test.mjs',import.meta.url),'utf8');
  const fixture=/await db\.exec\(`(CREATE TABLE public\."AttentionConversation"[\s\S]*?)`\);/.exec(identityTest)?.[1];assert.ok(fixture);await admin.query(fixture);
  await admin.query(`ALTER TABLE public."WhatsAppAutomationMetaOutbox" ADD COLUMN "templateName" text NOT NULL DEFAULT 'bienvenida',ADD COLUMN "createdAt" timestamptz NOT NULL DEFAULT now();
   CREATE SCHEMA movil_collections_shadow;CREATE TABLE movil_collections_shadow.scope(scope_ref text,sender text,phone_number_id text,waba_id text,workspace_id text,agent_id text,agent_channel_id text,owner text,revoked_at timestamptz,valid_until timestamptz);`);
  const scopeRef='MCOL-S-'+'1'.repeat(32),scope={scopeRef,sender:'+573124085562',phoneNumberId:'1162059967000416',wabaId:'2148284059050848',workspaceId:'lab-workspace',agentId:'lab-agent',agentChannelIdFromConfig:true,ownerApprovalDigest:'a'.repeat(64)};
  await admin.query(`INSERT INTO movil_collections_shadow.scope VALUES($1,$2,$3,$4,$5,$6,'lab-channel','diana-or-native',NULL,now()+interval '1 hour')`,[scopeRef,scope.sender,scope.phoneNumberId,scope.wabaId,scope.workspaceId,scope.agentId]);
  const date=new Date(),pre='FINSER_MOVIL_COLLECTIONS_LIVE_',sha=v=>createHash('sha256').update(v).digest('hex'),files=['setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql','setup-whatsapp-automation-meta.sql'];
  const manifest=sha(JSON.stringify(files.map(n=>[n,sha(readFileSync(new URL('../scripts/'+n,import.meta.url),'utf8').replaceAll('\r\n','\n'))])));
  const env={RAILWAY_GIT_COMMIT_SHA:'b'.repeat(40),DATABASE_URL:`postgresql://postgres:${dbPassword}@postgres.railway.internal/postgres`,DAPTA_ATTENTION_WORKSPACE_ID:scope.workspaceId,DAPTA_ATTENTION_AGENT_ID:scope.agentId,DAPTA_ATTENTION_AGENT_CHANNEL_ID:'lab-channel',WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'true',WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:'true',
   [pre+'INSTALL_ENABLED']:'true',[pre+'BASE_COMMIT']:'1bba0b449da8f6932599448cb61b8d1572aaf532',[pre+'RELEASE_COMMIT']:'b'.repeat(40),[pre+'DISPATCHER']:'finser-resident',[pre+'PUBLIC_ONLY']:'false',[pre+'ENABLED']:'true',[pre+'RESIDENT_ENABLED']:'true',[pre+'FINANCIAL_ENABLED']:'true',[pre+'DOCUMENTS_ENABLED']:'true',[pre+'CONTROL_APPROVAL_JSON']:JSON.stringify({...scope,approvedAt:date.toISOString()}),[pre+'SCHEMA_MANIFEST_SHA256']:manifest,[pre+'REQUEST_KEY_ID']:'test-request',[pre+'RESPONSE_KEY_ID']:'test-response',[pre+'REQUEST_KEY_HEX']:'1'.repeat(64),[pre+'RESPONSE_KEY_HEX']:'2'.repeat(64),[pre+'REFERENCE_KEY_HEX']:'3'.repeat(64),FINSER_MOVIL_COLLECTIONS_IDENTITY_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_IDENTITY_APPROVED:'true',FINSER_MOVIL_COLLECTIONS_CONTROL_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_HEX:'4'.repeat(64),FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_ID:'test-control'};
  const roles=[];for(const [prefix,role] of [[pre,'movil_collections_live_worker'],['FINSER_MOVIL_COLLECTIONS_IDENTITY_','movil_collections_identity_reader'],['FINSER_MOVIL_COLLECTIONS_CONTROL_','movil_collections_control_writer']]){const password=randomBytes(32).toString('base64url');roles.push({role,password});Object.assign(env,{[prefix+'DATABASE_URL']:`postgresql://${role}:${password}@postgres.railway.internal/postgres`,[prefix+'PG_ROLE']:role,[prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,[prefix+'SCOPE_REF']:scopeRef});}
  const deps={now:date,createClient,expectedCaPin:pin};
  await assert.rejects(prepareCollectionsLiveFromRailway({...env,[pre+'DOCUMENTS_ENABLED']:'false'},deps),/release/);
  assert.equal((await admin.query("SELECT to_regnamespace('movil_collections_live') AS schema")).rows[0].schema,null);
  const result=await prepareCollectionsLiveFromRailway(env,deps);assert.equal(result.controlMode,'shadow');assert.equal(result.liveOwners,0);assert.equal(result.restrictedLogins,3);
  assert.equal((await admin.query('SELECT mode FROM movil_collections_live.control')).rows[0].mode,'shadow');assert.equal((await admin.query('SELECT count(*)::int AS n FROM movil_collections_live.scope')).rows[0].n,0);
  for(const {role,password} of roles){const reader=createClient({user:role,password,database:'postgres',ssl:{ca:pem,rejectUnauthorized:true}});await reader.connect();try{await assert.rejects(reader.query('SELECT * FROM public."AttentionMessage"'),{code:'42501'});}finally{await reader.end();}}
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM public."WhatsAppAutomationMetaOutbox"')).rows[0].n,0);
  const verification={...env,RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40),[pre+'INSTALL_ENABLED']:'false',[pre+'VERIFY_ENABLED']:'true',
   [pre+'BASE_COMMIT']:'906fbf14b641056e4e1049171cf38c0e8cb36e8f',[pre+'RELEASE_COMMIT']:'c'.repeat(40),WHATSAPP_AUTOMATIONS_PROVIDER:'meta',DAPTA_BIENVENIDA_ENABLED:'true',
   WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',WHATSAPP_GRAPH_API_VERSION:'v25.0',WHATSAPP_ATTENTION_ACCESS_TOKEN:'fixture-only'};
  assert.equal(selectsCollectionsLiveRelease({[pre+'VERIFY_ENABLED']:'true'}),true);assert.equal(selectsCollectionsLiveRelease({}),false);
  const calls=[],readOnlyClient=config=>{const client=createClient(config),query=client.query.bind(client);client.query=(sql,...args)=>{calls.push(sql);assert.match(sql,/^(SELECT|WITH attempts AS \(|BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL|COMMIT|ROLLBACK)/);return query(sql,...args)};return client};
  const readOnlyDeps={...deps,createClient:readOnlyClient};
  await assert.rejects(prepareCollectionsLiveFromRailway({...verification,[pre+'INSTALL_ENABLED']:'true'},readOnlyDeps),/release/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...verification,[pre+'BASE_COMMIT']:env[pre+'BASE_COMMIT']},readOnlyDeps),/release/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...verification,[pre+'SCHEMA_MANIFEST_SHA256']:'0'.repeat(64)},readOnlyDeps),/schema_digest/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...verification,WHATSAPP_ATTENTION_SEND_ENABLED:'false'},readOnlyDeps),/runtime_flags/);
  assert.equal(calls.length,0);
  const verified=await prepareCollectionsLiveFromRailway(verification,readOnlyDeps);
  assert.deepEqual(verified,{schemaInstalled:false,schemaVerified:true,readOnly:true,liveScopes:0,liveTurns:0,controlAttempts:0,welcomeAttempts:0,manifest,controlMode:'shadow',liveOwners:0,restrictedLogins:3,encrypted:true,customerDataRead:false,messagesSent:0});
  assert.equal(calls.filter(sql=>sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY').length,1);
  await admin.query("UPDATE movil_collections_live.control SET owner_approval_digest=repeat('b',64)");
  await assert.rejects(prepareCollectionsLiveFromRailway(verification,readOnlyDeps),/control/);
  await admin.query("UPDATE movil_collections_live.control SET owner_approval_digest=repeat('a',64)");
  await admin.query('ALTER TABLE public."AttentionMetaOutbox" DISABLE TRIGGER "AttentionMetaOutbox_movil_handoff"');
  await assert.rejects(prepareCollectionsLiveFromRailway(verification,readOnlyDeps),/schema_catalog/);
  await admin.query('ALTER TABLE public."AttentionMetaOutbox" ENABLE TRIGGER "AttentionMetaOutbox_movil_handoff"');
  await admin.query('ALTER FUNCTION movil_collections_identity.phone(text) STABLE');
  await assert.rejects(prepareCollectionsLiveFromRailway(verification,readOnlyDeps),/schema_functions/);
  await admin.query('ALTER FUNCTION movil_collections_identity.phone(text) IMMUTABLE');
  await admin.query('GRANT EXECUTE ON FUNCTION movil_collections_identity.phone(text) TO movil_collections_identity_reader');
  await assert.rejects(prepareCollectionsLiveFromRailway(verification,readOnlyDeps),/schema_grants/);
  await admin.query('REVOKE EXECUTE ON FUNCTION movil_collections_identity.phone(text) FROM movil_collections_identity_reader');
  assert.equal((await prepareCollectionsLiveFromRailway(verification,readOnlyDeps)).schemaVerified,true);
  // The settlement queue is pre-existing and its historical deliveries are
  // preserved. The next code-only release keeps Dapta as the current owner.
  await admin.query('CREATE TABLE public."Aliado"(id int PRIMARY KEY);CREATE TABLE public."LiquidacionAliado"(id int PRIMARY KEY,"aliadoId" int REFERENCES public."Aliado"(id));INSERT INTO public."Aliado" VALUES(1);INSERT INTO public."LiquidacionAliado" VALUES(1,1)');
  for(const sql of allySettlementDeliverySchemaStatements)await admin.query(sql);
  await admin.query(`INSERT INTO public."AllySettlementDelivery"("settlementId",channel) VALUES(1,'WHATSAPP');
    INSERT INTO public."AllySettlementDeliveryAttempt"(id,"settlementId",channel,sequence,"requestId",payload,status) VALUES(gen_random_uuid(),1,'WHATSAPP',1,gen_random_uuid(),'{}','SENT')`);
  const settlementVerification={...verification,RAILWAY_GIT_COMMIT_SHA:'d'.repeat(40),[pre+'BASE_COMMIT']:'6e3a9b0fd451861cb6d23f2d7d82efdea34a3c81',[pre+'RELEASE_COMMIT']:'d'.repeat(40),
    ALLY_SETTLEMENT_DELIVERY_ENABLED:'true',WHATSAPP_SETTLEMENT_PROVIDER:'dapta',WHATSAPP_SETTLEMENT_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_SETTLEMENT_BUSINESS_ACCOUNT_ID:'2148284059050848',WHATSAPP_SETTLEMENT_TEMPLATE_NAME:'liquidacion_aliado',WHATSAPP_SETTLEMENT_TEMPLATE_LANGUAGE:'es_CO'};
  await assert.rejects(prepareCollectionsLiveFromRailway({...settlementVerification,WHATSAPP_SETTLEMENT_PROVIDER:'meta'},readOnlyDeps),/settlement_runtime_flags/);
  const next=await prepareCollectionsLiveFromRailway(settlementVerification,readOnlyDeps);assert.equal(next.settlementQueueVerified,true);assert.equal(next.settlementProvider,'dapta');assert.equal(next.readOnly,true);
  const activateSettlement={...settlementVerification,[pre+'SETTLEMENT_ACTIVATION_ENABLED']:'true',WHATSAPP_SETTLEMENT_PROVIDER:'meta',WHATSAPP_SETTLEMENT_ACCESS_TOKEN:settlementVerification.WHATSAPP_ATTENTION_ACCESS_TOKEN};
  await assert.rejects(prepareCollectionsLiveFromRailway({...settlementVerification,WHATSAPP_SETTLEMENT_TEMPLATE_NAME:'liquidacion_aliado_v2'},readOnlyDeps),/settlement_runtime_flags/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...activateSettlement,WHATSAPP_SETTLEMENT_TEMPLATE_NAME:'otra_plantilla'},readOnlyDeps),/settlement_runtime_flags/);
  const formatted=await prepareCollectionsLiveFromRailway({...activateSettlement,WHATSAPP_SETTLEMENT_TEMPLATE_NAME:'liquidacion_aliado_v2'},readOnlyDeps);
  assert.equal(formatted.readOnly,true);
  assert.equal(formatted.messagesSent,0);
  await assert.rejects(prepareCollectionsLiveFromRailway({...activateSettlement,WHATSAPP_SETTLEMENT_ACCESS_TOKEN:'different-synthetic-token'},readOnlyDeps),/settlement_runtime_flags/);
  await admin.query(`INSERT INTO public."AllySettlementDeliveryAttempt"(id,"settlementId",channel,sequence,"requestId",payload,status) VALUES(gen_random_uuid(),1,'WHATSAPP',2,gen_random_uuid(),'{}','UNCERTAIN')`);
  await assert.rejects(prepareCollectionsLiveFromRailway(activateSettlement,readOnlyDeps),/settlement_transit/);
  await admin.query('UPDATE public."AllySettlementDeliveryAttempt" SET status=\'QUEUED\' WHERE sequence=2');
  await admin.query(`INSERT INTO public."AllySettlementDaptaClaim"("attemptId",recipient) SELECT id,'573001234567' FROM public."AllySettlementDeliveryAttempt" WHERE sequence=2`);
  await assert.rejects(prepareCollectionsLiveFromRailway(activateSettlement,readOnlyDeps),/settlement_transit/);
  await admin.query('UPDATE public."AllySettlementDeliveryAttempt" SET status=\'FAILED\' WHERE sequence=2; UPDATE public."AllySettlementDaptaClaim" SET "receiptStatus"=\'FAILED\'');
  const activated=await prepareCollectionsLiveFromRailway(activateSettlement,readOnlyDeps);assert.equal(activated.settlementProvider,'meta');assert.equal(activated.settlementTransitClear,true);assert.equal(activated.readOnly,true);assert.equal(activated.messagesSent,0);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM public."AllySettlementDeliveryAttempt" WHERE status=\'SENT\'')).rows[0].n,1);
  const historicalVerification={...settlementVerification,[pre+'BASE_COMMIT']:'f06f33db59ea66a518095d5561b16bdf9eade21e',RAILWAY_GIT_COMMIT_SHA:'e'.repeat(40),[pre+'RELEASE_COMMIT']:'e'.repeat(40)};
  const readEvidence=()=>readSettlementQueueEvidence(async(sql,cutoff)=>(await admin.query(sql,[cutoff])).rows);
  const empty=await readEvidence();assert.equal(empty.historicalHold.eligible,true);assert.equal(empty.historicalHold.count,0);assert.equal(empty.historicalHold.cutoff,settlementHistoricalCutoff);
  const historicalActivation={...historicalVerification,[pre+'SETTLEMENT_ACTIVATION_ENABLED']:'true',WHATSAPP_SETTLEMENT_PROVIDER:'meta',WHATSAPP_SETTLEMENT_ACCESS_TOKEN:historicalVerification.WHATSAPP_ATTENTION_ACCESS_TOKEN};
  const withApproval=(hold)=>({...historicalActivation,[pre+'SETTLEMENT_HOLD_CUTOFF']:hold.cutoff,[pre+'SETTLEMENT_HOLD_COUNT']:String(hold.count),[pre+'SETTLEMENT_HOLD_DIGEST']:hold.digest});
  await assert.rejects(prepareCollectionsLiveFromRailway(historicalActivation,readOnlyDeps),/settlement_hold_approval/);
  assert.equal((await prepareCollectionsLiveFromRailway(withApproval(empty.historicalHold),readOnlyDeps)).settlementHistoricalHeldCount,0);
  await admin.query(`INSERT INTO public."LiquidacionAliado" SELECT n,1 FROM generate_series(2,7)n;
    INSERT INTO public."AllySettlementDelivery"("settlementId",channel) SELECT n,'WHATSAPP' FROM generate_series(2,7)n;
    INSERT INTO public."AllySettlementDeliveryAttempt"(id,"settlementId",channel,sequence,"requestId",recipient,payload,status,"createdAt","attemptedAt","sendStartedAt")
      SELECT gen_random_uuid(),n,'WHATSAPP',1,gen_random_uuid(),'573001234567','{}','UNCERTAIN','2026-12-26T12:00:00Z','2026-12-26T12:02:00Z','2026-12-26T12:03:00Z' FROM generate_series(2,7)n;
    INSERT INTO public."AllySettlementDaptaClaim"("attemptId",recipient,"claimedAt","receiptStatus")
      SELECT id,recipient,'2026-12-26T12:04:00Z','UNCERTAIN' FROM public."AllySettlementDeliveryAttempt" WHERE "settlementId">1`);
  const evidence=await readEvidence();assert.equal(evidence.historicalHold.eligible,true);assert.equal(evidence.historicalHold.count,6);assert.equal(evidence.counts.whatsappUncertain,6);assert.equal(evidence.counts.daptaOpenClaims,6);assert.match(evidence.historicalHold.digest,/^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(evidence).includes('573001234567'),false);
  assert.notEqual(evidence.historicalHold.digest,empty.historicalHold.digest);
  assert.equal((await prepareCollectionsLiveFromRailway(historicalVerification,readOnlyDeps)).settlementProvider,'dapta');
  await assert.rejects(prepareCollectionsLiveFromRailway({...withApproval(evidence.historicalHold),[pre+'SETTLEMENT_HOLD_DIGEST']:'f'.repeat(64)},readOnlyDeps),/settlement_hold_mismatch/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...withApproval(evidence.historicalHold),[pre+'SETTLEMENT_HOLD_COUNT']:'0'},readOnlyDeps),/settlement_hold_mismatch/);
  await assert.rejects(prepareCollectionsLiveFromRailway({...withApproval(evidence.historicalHold),[pre+'SETTLEMENT_HOLD_CUTOFF']:'2026-12-28T03:03:00.000Z'},readOnlyDeps),/settlement_hold_approval/);
  const held=await prepareCollectionsLiveFromRailway(withApproval(evidence.historicalHold),readOnlyDeps);assert.equal(held.settlementHistoricalHeldCount,6);assert.equal(held.settlementTransitClear,false);assert.equal(held.settlementHistoricalHoldVerified,true);assert.equal(held.messagesSent,0);
  assert.equal((await readEvidence()).historicalHold.digest,evidence.historicalHold.digest);
  await admin.query(`UPDATE public."AllySettlementDeliveryAttempt" SET "sendStartedAt"='2026-12-28T03:03:00Z' WHERE "settlementId"=2`);
  await assert.rejects(prepareCollectionsLiveFromRailway(withApproval(evidence.historicalHold),readOnlyDeps),/settlement_hold_mismatch/);
  const changed=await readEvidence();assert.equal(changed.historicalHold.eligible,false);assert.equal(changed.historicalHold.count,5);assert.equal(changed.historicalHold.digest,null);
  await admin.query(`UPDATE public."AllySettlementDeliveryAttempt" SET "sendStartedAt"='2026-12-26T12:03:00Z' WHERE "settlementId"=2`);
  assert.equal((await readEvidence()).historicalHold.digest,evidence.historicalHold.digest);
  await admin.query(`UPDATE public."AllySettlementDaptaClaim" SET recipient='573009876543' WHERE "attemptId" IN(SELECT id FROM public."AllySettlementDeliveryAttempt" WHERE "settlementId"=2)`);
  const wrongRecipient=await readEvidence();assert.equal(wrongRecipient.historicalHold.eligible,false);assert.equal(wrongRecipient.diagnostics.recipient,1);
  await admin.query(`UPDATE public."AllySettlementDaptaClaim" SET recipient='573001234567' WHERE "attemptId" IN(SELECT id FROM public."AllySettlementDeliveryAttempt" WHERE "settlementId"=2)`);
  await admin.query(`UPDATE public."AllySettlementDeliveryAttempt" SET "leaseUntil"=now()+interval '1 minute' WHERE "settlementId"=2`);
  const leased=await readEvidence();assert.equal(leased.historicalHold.eligible,false);assert.equal(leased.diagnostics.lease,1);
  await admin.query(`UPDATE public."AllySettlementDeliveryAttempt" SET "leaseUntil"=NULL WHERE "settlementId"=2;
    INSERT INTO public."AllySettlementDeliveryAttempt"(id,"settlementId",channel,sequence,"requestId",payload,status) VALUES(gen_random_uuid(),2,'WHATSAPP',2,gen_random_uuid(),'{}','QUEUED')`);
  const later=await readEvidence();assert.equal(later.historicalHold.eligible,false);assert.equal(later.diagnostics.newerAttempt,1);
  await admin.query(`DELETE FROM public."AllySettlementDeliveryAttempt" WHERE "settlementId"=2 AND sequence=2`);
  await admin.query(`UPDATE public."AllySettlementDaptaClaim" SET "receiptAt"='2026-12-26T12:05:00Z' WHERE "attemptId" IN(SELECT id FROM public."AllySettlementDeliveryAttempt" WHERE "settlementId"=2)`);
  const revised=await readEvidence();assert.equal(revised.historicalHold.eligible,true);assert.notEqual(revised.historicalHold.digest,evidence.historicalHold.digest);
  await assert.rejects(prepareCollectionsLiveFromRailway(withApproval(evidence.historicalHold),readOnlyDeps),/settlement_hold_mismatch/);
  await admin.query('ALTER TABLE public."AllySettlementDeliveryAttempt" RENAME COLUMN "leaseUntil" TO "incompatibleLease"');
  await assert.rejects(prepareCollectionsLiveFromRailway(settlementVerification,readOnlyDeps),/settlement_queue_schema/);
  await admin.query('ALTER TABLE public."AllySettlementDeliveryAttempt" RENAME COLUMN "incompatibleLease" TO "leaseUntil"');
    await admin.query('BEGIN');
    await admin.query('CREATE TABLE public."AttentionAudit"("conversationId" uuid,action text,"createdAt" timestamptz)');
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(admin);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(admin,true);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(admin,true,true);

    const {testLearningContention}=await import('./sara-daily-learning-native-fixture.mjs')
    await testLearningContention(admin,async()=>{
      const worker=createClient({user:roles[0].role,password:roles[0].password,database:'postgres',ssl:{ca:pem,rejectUnauthorized:true}})
      await worker.connect()
      return worker
    },scope)
 }finally{await admin?.end().catch(()=>{});if(server&&server.exitCode===null){try{pgCommand('pg_ctl',['-D',data,'stop','-m','fast','-w']);}catch{server.kill();}}}
});
