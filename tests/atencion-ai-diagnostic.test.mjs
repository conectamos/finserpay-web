import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { createJiti } from 'jiti'
import { recoveryCaseEvidence } from '../scripts/movil-ai-mfin/install-collections-live.mjs'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {loadAttentionAiDiagnostic,queryAttentionAiDiagnosticRows}=await jiti.import('../lib/atencion-ai-diagnostic.ts')
const admin={userId:11,sellerId:null,key:'admin:11',name:'Admin ficticio',central:true,admin:true,supervisor:false,analyst:false,aliadoId:1,sedeId:1}
const analyst={...admin,key:'analyst:11',central:false,admin:false,analyst:true}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const scope='MCOL-S-'+'a'.repeat(32),revision='LAB-REVISION',proof='b'.repeat(64),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const env={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'SCOPE_REF']:scope,[prefix+'LEARNING_ENABLED']:'true',[prefix+'SOFIA_COMMERCIAL_ENABLED']:'true'}
const phoneId='1162059967000416',waba='2148284059050848'

test('central authorization and exact UUID precede all reads; unavailable errors contain no raw data',async()=>{
  let calls=0
  const read=async()=>{calls++;throw Error('private phone 573000000001 and raw SQL')}
  await assert.rejects(()=>loadAttentionAiDiagnostic(analyst,id(1),{env,read}),e=>e.status===403)
  await assert.rejects(()=>loadAttentionAiDiagnostic(admin,'invalid',{env,read}),e=>e.status===400)
  assert.equal(calls,0)
  const result=await loadAttentionAiDiagnostic(admin,id(1),{env,read})
  assert.equal(calls,1);assert.equal(result.state,'unavailable');assert.equal(result.reason,'read_unavailable')
  assert.doesNotMatch(JSON.stringify(result),/573000000001|raw SQL|private phone/)
  const rejected=await loadAttentionAiDiagnostic(admin,id(1),{env,read:async()=>({status:'ready',row:{text:'test-secret'}})})
  assert.equal(rejected.reason,'read_unavailable')
})

test('read-only exact-chat facts survive candidate failure, omit private rows and never scan global observe',async()=>{
  const db=new PGlite()
  try {
    await db.exec(`CREATE TABLE public."Usuario"(id int,activo boolean,"rolId" int,"sedeId" int,nombre text);
      CREATE TABLE public."Rol"(id int,nombre text); CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean); CREATE TABLE public."Aliado"(id int,activo boolean,codigo text);
      INSERT INTO public."Usuario" VALUES(11,true,1,1,'PRIVATE_ADMIN'); INSERT INTO public."Rol" VALUES(1,'ADMIN'); INSERT INTO public."Sede" VALUES(1,1,true); INSERT INTO public."Aliado" VALUES(1,true,'FINSERPAY');
      CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text);
      CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid,"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text);
      CREATE TABLE public."AttentionAudit"(id int,"conversationId" uuid,action text,metadata jsonb,"createdAt" timestamptz,"userId" int,"sellerId" int,"actorKind" text);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text,"createdAt" timestamptz DEFAULT now());
      CREATE TABLE public."AttentionPaymentReceiptJob"("conversationId" uuid,"phoneNumberId" text,"inboundWamid" text,status text,"createdAt" timestamptz);
      CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);
      CREATE TABLE public."WhatsAppAutomationMetaOutbox"("conversationId" uuid,status text,"createdAt" timestamptz);`)
    await db.exec(await readFile(new URL('../scripts/setup-movil-collections-live.sql',import.meta.url),'utf8'))
    await db.exec(`CREATE FUNCTION movil_collections_live.sofia_confirmed_outbound(text,text,text,uuid,uuid) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;`)
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at) VALUES($1,'live',$2,'LAB-PROOF',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '1 minute',now()-interval '10 seconds')`,[scope,revision,proof])
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$2,$3,$4,'LAB-PROOF',$5,now()-interval '1 minute',now()-interval '10 seconds',now()+interval '1 minute',NULL)`,[scope,phoneId,waba,revision,proof])
    for (const n of [1,2]) {
      await db.query(`INSERT INTO public."AttentionConversation" VALUES($1,'whatsapp',true,now()-$2::int*interval '1 second','pending','ai',NULL,NULL,NULL,1,now(),now(),$3)`,[id(n),30+n,'+57300000000'+n])
      await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[id(n),phoneId,waba,'57300000000'+n])
      await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") SELECT $1,$2,$3,'inbound','Hola',"metaLastInboundAt",$3,$4 FROM public."AttentionConversation" WHERE id=$2`,[id(n+10),id(n),'wamid.FIXTURE_PRIVATE'+n,phoneId])
    }
    let observedConfig=null
    let candidateFails=false
    const read=async(actor,conversationId,config)=>{
      await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      try {
        const result=await queryAttentionAiDiagnosticRows({query:async(sql,args)=>{
          assert.doesNotMatch(sql,/movil_collections_live\.observe\(/)
          if(sql.includes('movil_collections_live.candidate(')){
            assert.equal((await db.query("SELECT current_setting('jit') AS jit")).rows[0].jit,'off')
            if(candidateFails)return db.query('SELECT nonexistent_fixture_function()')
          }
          return db.query(sql,args)
        }},actor,conversationId,config)
        observedConfig=(await db.query(`SELECT current_setting('transaction_read_only') AS readonly,current_setting('finser.sara_learning_mode',true) AS learning,current_setting('finser.sofia_commercial_mode',true) AS commercial,current_setting('statement_timeout') AS timeout,current_setting('jit') AS jit`)).rows[0]
        await db.exec('COMMIT');return result
      } catch(error){await db.exec('ROLLBACK');throw error}
    }
    const load=()=>loadAttentionAiDiagnostic(admin,id(1),{env,read})
    const ready=await load()
    assert.equal(ready.reason,'candidate_eligible',JSON.stringify(ready));assert.deepEqual(ready.feed,{candidate:true,action:'greeting',candidateStatus:'ready',inObserve:null,position:null,batchCount:null})
    assert.deepEqual(observedConfig,{readonly:'on',learning:'copy-v1',commercial:'v1',timeout:'3s',jit:'off'})
    assert.doesNotMatch(JSON.stringify(ready),/57300000000|wamid|FIXTURE_PRIVATE|MCOL-S-|00000000-0000|PRIVATE_ADMIN|Hola/)
    const installerEnv={...env,FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID:id(1)}
    const predeployEvidence=async()=>{
      await db.exec('BEGIN READ ONLY')
      try{return await recoveryCaseEvidence(db,installerEnv)}finally{await db.exec('ROLLBACK')}
    }
    const {candidateMs:predeployMs,jit:predeployJit,...predeploy}=await predeployEvidence()
    assert.equal(typeof predeployMs,'number');assert.ok(Number.isFinite(predeployMs)&&predeployMs>=0);assert.ok(['on','off'].includes(predeployJit))
    assert.deepEqual(predeploy,{conversationFound:true,nativeLatest:true,hasLaterOutbound:false,
      receiptBlockers:0,attentionBlockers:0,automationBlockers:0,priorTurn:false,factsStatus:'ready',candidate:true,candidateStatus:'ready',observed:null})
    candidateFails=true
    const partial=await load();assert.equal(partial.state,'ready');assert.equal(partial.factsStatus,'ready');assert.equal(partial.reason,'candidate_unavailable')
    assert.deepEqual(partial.feed,{candidate:null,action:null,candidateStatus:'function_missing',inObserve:null,position:null,batchCount:null})
    assert.deepEqual(partial.inbound,ready.inbound);assert.equal(partial.owner.scopeRecordActive,true);assert.equal(partial.owner.scopeActive,null)
    assert.doesNotMatch(JSON.stringify(partial),/nonexistent_fixture_function|FIXTURE_PRIVATE/)
    candidateFails=false
    await db.query(`INSERT INTO public."AttentionPaymentReceiptJob" VALUES($1,$2,'wamid.old-private','UNKNOWN',now()-interval '25 hours')`,[id(1),phoneId])
    await db.query(`INSERT INTO public."WhatsAppAutomationMetaOutbox" VALUES($1,'uncertain',now()-interval '1 hour'),($2,'queued',now())`,[id(1),id(2)])
    const blocked=await load();assert.equal(blocked.reason,'blocking_outbox_or_job');assert.equal(blocked.feed.candidate,false)
    assert.deepEqual(blocked.blockers,[{kind:'automation_outbox',status:'uncertain',age:'10m_to_23h',currentInbound:false,count:1},{kind:'receipt_job',status:'UNKNOWN',age:'at_least_23h',currentInbound:false,count:1}])
    const evidence=await predeployEvidence()
    assert.equal(evidence.candidate,false);assert.equal(evidence.candidateStatus,'ready');assert.equal(evidence.observed,null)
    assert.equal(evidence.receiptBlockers,1);assert.equal(evidence.automationBlockers,1)
    assert.doesNotMatch(JSON.stringify(evidence),/FIXTURE_PRIVATE|wamid|57300000000|00000000-0000/)
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=now() WHERE id=$1`,[id(1)])
    assert.equal((await load()).reason,'latest_inbound_mismatch')
    await db.query(`UPDATE public."Usuario" SET activo=false WHERE id=11`)
    await assert.rejects(load,e=>e.status===403)
    await db.query(`UPDATE public."Usuario" SET activo=true WHERE id=11`)
    await assert.rejects(()=>loadAttentionAiDiagnostic(admin,id(999),{env,read}),e=>e.status===404)
    assert.equal((await loadAttentionAiDiagnostic(admin,id(1),{env:{},read})).reason,'resident_disabled')
    await db.exec('BEGIN READ ONLY')
    try { await assert.rejects(()=>db.query('UPDATE public."AttentionConversation" SET version=2')) } finally { await db.exec('ROLLBACK') }
    assert.equal((await db.query('SELECT count(*)::int AS count FROM public."AttentionMessage"')).rows[0].count,2)
  } finally {await db.close()}
})
