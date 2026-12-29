import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import {PGlite} from '@electric-sql/pglite';
import {attentionPaymentReceiptSchemaStatements} from '../scripts/atencion-payment-receipt-schema.mjs';
import {installSaraInboundRecovery} from '../scripts/movil-ai-mfin/sara-inbound-recovery.mjs';
import {installSaraObservePerformance} from '../scripts/movil-ai-mfin/sara-observe-performance.mjs';

const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)];
const signature='movil_collections_live.observe(text,text,text)';
const phone='1162059967000416',waba='2148284059050848';

test('optimized fair observation matches the exact former result while skipping expired, answered and consumed sources before candidate evaluation',async t=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text,"linkedCreditId" int);
      CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text);
      CREATE INDEX "AttentionMessage_timeline" ON public."AttentionMessage"("conversationId","sentAt",id);
      CREATE INDEX "AttentionMessage_inbound" ON public."AttentionMessage"("conversationId","sentAt",id) WHERE direction='inbound';
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE INDEX "AttentionMetaBinding_conversation" ON public."AttentionMetaBinding"("conversationId");
      CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
      CREATE INDEX "AttentionMetaOutbox_conversation" ON public."AttentionMetaOutbox"("conversationId","updatedAt");
      CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);`);
    for(const statement of attentionPaymentReceiptSchemaStatements)await db.exec(statement);
    for(const script of ['setup-whatsapp-automation-meta.sql','setup-movil-collections-live.sql'])
      await db.exec(readFileSync(new URL('../scripts/'+script,import.meta.url),'utf8'));
    await db.query('BEGIN');
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
      VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '12 days',now()-interval '12 days')`,owner);
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$4,$5,$2,'OWNER-PROOF-0001',$3,now()-interval '12 days',now()-interval '5 seconds',now()+interval '108 seconds',NULL)`,[...owner,phone,waba]);
    await installSaraInboundRecovery(db);
    // A synthetic backlog with the real indexed source geometry. Forty valid
    // candidates span both queue classes; ten more have gates that only the
    // original candidate may reject. No external system is involved.
    await db.query(`CREATE TEMP TABLE sample AS SELECT n,md5('conv-'||n)::uuid AS conv,md5('message-'||n)::uuid AS inbound,
      '57300'||lpad(n::text,7,'0') AS contact,
      CASE WHEN n<=700 THEN now()-interval '30 hours'-(n||' seconds')::interval ELSE now()-(n||' seconds')::interval END AS stamp,
      CASE WHEN n BETWEEN 961 AND 975 OR n>=1001 THEN 'Hola' ELSE '123456789' END AS content
      FROM generate_series(1,1030) n`);
    await db.query(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged","metaLastInboundAt",status,mode,version,phone)
      SELECT conv,'whatsapp',true,stamp+CASE WHEN n BETWEEN 1016 AND 1020 THEN interval '1 second' ELSE interval '0 seconds' END,
        CASE WHEN n BETWEEN 1001 AND 1010 THEN 'closed' ELSE 'pending' END,'ai',1,'+'||contact FROM sample`);
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
      SELECT inbound,conv,'meta:wamid.'||n,'inbound',content,stamp,'wamid.'||n,CASE WHEN n BETWEEN 1011 AND 1015 THEN 'wrong' ELSE $1 END FROM sample`,[phone]);
    await db.query(`INSERT INTO public."AttentionMetaBinding" SELECT conv,$1,$2,contact FROM sample WHERE n NOT BETWEEN 1026 AND 1030`,[phone,waba]);
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt")
      SELECT md5('answer-'||n)::uuid,conv,'outbound','Already answered',stamp+interval '1 second' FROM sample WHERE n BETWEEN 701 AND 900`);
    await db.query(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","actorKey","authorName",status)
      SELECT md5('outbox-'||n)::uuid,conv,'SYSTEM_MOVIL','Sara · MOVIL AI','read' FROM sample WHERE n BETWEEN 901 AND 960`);
    await db.query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,source_digest,expected_version,outbox_id)
      SELECT inbound,conv,$1,$2,$3,'CLAIM-SAMPLE-'||n,repeat('d',64),'balance',repeat('e',64),1,md5('outbox-'||n)::uuid FROM sample WHERE n BETWEEN 901 AND 960`,owner);
    await db.query(`INSERT INTO public."AttentionPaymentReceiptJob"(id,"conversationId","phoneNumberId","wabaId","contactId","inboundWamid","inboundAt",day,status,"inboundVersion","expectedVersion","conversationFingerprint")
      SELECT md5('receipt-'||n)::uuid,conv,$1,$2,contact,'wamid.'||n,stamp,CURRENT_DATE,'PENDING',1,1,'fixture' FROM sample WHERE n BETWEEN 1021 AND 1025`,[phone,waba]);
    await db.query(`INSERT INTO public."AttentionDaptaEvent"("workspaceId","agentId","agentChannelId","phoneNumberId","wabaId",event,"messageAt",status,"conversationId")
      SELECT 'lab-workspace','lab-agent','lab-channel',$1,$2,'new_message_received',now()-interval '10 days','complete',NULL FROM generate_series(1,3000)`,[phone,waba]);
    await db.query('ANALYZE public."AttentionConversation"');
    await db.query('ANALYZE public."AttentionMessage"');
    await db.query('ANALYZE public."AttentionMetaBinding"');
    await db.query('ANALYZE public."AttentionDaptaEvent"');
    // Count calls while still executing the exact real candidate underneath.
    // A sequence is an instrumentation-only laboratory counter and is never
    // created by the production migration.
    await db.exec(`ALTER FUNCTION movil_collections_live.candidate(text,text,text,uuid,uuid) RENAME TO candidate_under_test;
      CREATE SEQUENCE public.candidate_call_count;
      CREATE FUNCTION movil_collections_live.candidate(s text,rev text,proof text,inbound uuid,except_outbox uuid DEFAULT NULL)
      RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version int,inbound_at timestamptz,contact_key text,inbound_wamid text,action_kind text,reply_text text)
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $$ BEGIN
        PERFORM nextval('public.candidate_call_count'::regclass);
        RETURN QUERY SELECT x.* FROM movil_collections_live.candidate_under_test(s,rev,proof,inbound,except_outbox) x;
      END $$;`);
    const metadata=async()=>(await db.query(`SELECT proowner,proacl::text,prosecdef,proconfig::text,provolatile FROM pg_proc WHERE oid=$1::regprocedure`,[signature])).rows[0];
    const run=async()=>{
      await db.query("SELECT setval('public.candidate_call_count',1,false)");
      const start=performance.now();
      const rows=(await db.query('SELECT * FROM movil_collections_live.observe($1,$2,$3)',owner)).rows;
      const elapsed=performance.now()-start;
      const counter=(await db.query('SELECT last_value::int,is_called FROM public.candidate_call_count')).rows[0];
      return {rows,elapsed,calls:counter.is_called?counter.last_value:0};
    };
    const authority=await metadata();
    const old=await run();
    assert.equal(old.rows.length,20);
    assert.equal(old.rows.filter(row=>row.action_kind==='balance').length,10);
    assert.equal(old.rows.filter(row=>row.action_kind==='greeting').length,10);
    assert.ok(old.calls>=1000,`old candidate calls: ${old.calls}`);
    await installSaraObservePerformance(db);
    await installSaraObservePerformance(db);
    assert.deepEqual(await metadata(),authority);
    const improved=await run();
    assert.deepEqual(improved.rows,old.rows);
    assert.equal(improved.calls,50);
    t.diagnostic(`same output and fair cap20; full candidate calls ${old.calls} → ${improved.calls}; elapsed ${old.elapsed.toFixed(0)}ms → ${improved.elapsed.toFixed(0)}ms in disposable PGlite`);
  }finally{await db.close();}
});
