import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {attentionPaymentReceiptSchemaStatements} from '../scripts/atencion-payment-receipt-schema.mjs';
import {installSaraInboundRecovery} from '../scripts/movil-ai-mfin/sara-inbound-recovery.mjs';

const row=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)];
const phone='1162059967000416',waba='2148284059050848',contact='573000000001';
const candidateSignature='movil_collections_live.candidate(text,text,text,uuid,uuid)';
const observeSignature='movil_collections_live.observe(text,text,text)';

async function database() {
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text,"linkedCreditId" int);
      CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
      CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);`);
    for(const statement of attentionPaymentReceiptSchemaStatements)await db.exec(statement);
    for(const script of ['setup-whatsapp-automation-meta.sql','setup-movil-collections-live.sql'])
      await db.exec(readFileSync(new URL('../scripts/'+script,import.meta.url),'utf8'));
    await db.exec('BEGIN');
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
      VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '1 hour',now()-interval '1 hour')`,owner);
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$4,$5,$2,'OWNER-PROOF-0001',$3,now()-interval '1 hour',now()-interval '10 seconds',now()+interval '60 seconds',NULL)`,[...owner,phone,waba]);
    return db;
  }catch(error){await db.close();throw error;}
}

async function inbound(db,conversation,id,message,age='15 minutes',customer=contact){
  await db.query(`INSERT INTO public."AttentionConversation" VALUES($1,'whatsapp',true,now()-$2::interval,'pending','ai',NULL,NULL,NULL,1,now()-$2::interval,now(),$3,NULL)`,[row(conversation),age,'+'+customer]);
  await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[row(conversation),phone,waba,customer]);
  await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
    VALUES($1,$2,'meta:'||$3,'inbound',$4,now()-$5::interval,$3,$6)`,[row(id),row(conversation),'wamid.message-'+id,message,age,phone]);
}

async function oldReceipt(db,conversation,job=200,operation=201){
  await db.query(`INSERT INTO public."AttentionPaymentReceiptJob"(id,"conversationId","phoneNumberId","wabaId","contactId","inboundWamid","inboundAt",day,status,"inboundVersion","expectedVersion","conversationFingerprint","createdAt","updatedAt")
    VALUES($1,$2,$3,$4,$5,'wamid.historical',now()-interval '12 days',CURRENT_DATE-12,'UNKNOWN',1,1,'fixture',now()-interval '12 days',now()-interval '12 days')`,[row(job),row(conversation),phone,waba,contact]);
  await db.query(`INSERT INTO public."AttentionPaymentReceiptOutbox"(id,"jobId","conversationId","operationKey","phoneNumberId","wabaId","contactId",kind,"creditId","paymentId",fingerprint,"identityFingerprint",status,text,"sendStartedAt","createdAt","updatedAt")
    VALUES($1,$2,$3,'fixture-operation',$4,$5,$6,'RECEIPT',1,1,'fixture','fixture','UNKNOWN','Fixture receipt',now()-interval '12 days',now()-interval '12 days',now()-interval '12 days')`,[row(operation),row(job),row(conversation),phone,waba,contact]);
}

async function oldAutomation(db,conversation,id=300){
  await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt") VALUES($1,$2,'outbound','Historical fixture',now()-interval '12 days')`,[row(id+1),row(conversation)]);
  await db.query(`INSERT INTO public."WhatsAppAutomationMetaOutbox"(id,"operationKey",provider,fingerprint,"templateName",language,"phoneNumberId","wabaId","contactId","bodyParameters","conversationId","messageId",status,"sendStartedAt","createdAt","updatedAt")
    VALUES($1,'fixture-automation','meta','fixture','bienvenida','es',$2,$3,$4,'[]',$5,$6,'uncertain',now()-interval '12 days',now()-interval '12 days',now()-interval '12 days')`,[row(id),phone,waba,contact,row(conversation),row(id+1)]);
}

const candidate=async(db,id)=>(await db.query('SELECT action_kind,reply_text FROM movil_collections_live.candidate($1,$2,$3,$4::uuid,NULL)',[...owner,row(id)])).rows;
const observe=async db=>(await db.query('SELECT inbound_id,action_kind FROM movil_collections_live.observe($1,$2,$3)',owner)).rows;
const authority=async db=>(await db.query(`SELECT proowner,proacl::text,prosecdef,proconfig::text,provolatile FROM pg_proc WHERE oid IN ($1::regprocedure,$2::regprocedure) ORDER BY oid`,[candidateSignature,observeSignature])).rows;

test('historical receipts allow only a new native public turn; prior uncertainty and idempotence are preserved',async()=>{
  const db=await database();
  try{
    await inbound(db,11,10,'Buenas noches');
    await oldReceipt(db,11);
    assert.deepEqual(await candidate(db,10),[]);
    const priorAuthority=await authority(db);
    await installSaraInboundRecovery(db);
    await installSaraInboundRecovery(db);
    assert.deepEqual(await authority(db),priorAuthority);
    const [greeting]=await candidate(db,10);
    assert.equal(greeting.action_kind,'greeting');
    assert.equal((await observe(db)).length,1);
    await db.query('SAVEPOINT guard_checks');
    for(const [statement,params=[]] of [
      [`UPDATE public."AttentionPaymentReceiptJob" SET "inboundWamid"='wamid.message-10'`],
      [`UPDATE public."AttentionPaymentReceiptJob" SET status='PENDING'`],
      [`UPDATE public."AttentionPaymentReceiptJob" SET status='PROCESSING'`],
      [`UPDATE public."AttentionPaymentReceiptJob" SET "leaseToken"=$1,"leaseUntil"=now()+interval '1 minute'`,[row(99)]],
      [`UPDATE public."AttentionPaymentReceiptJob" SET "inboundAt"=now()-interval '23 hours'`],
      [`UPDATE public."AttentionPaymentReceiptJob" SET "updatedAt"=now()`],
      [`UPDATE public."AttentionPaymentReceiptOutbox" SET status='SENDING'`],
      [`UPDATE public."AttentionPaymentReceiptOutbox" SET "sendStartedAt"=NULL`],
      [`UPDATE public."AttentionPaymentReceiptOutbox" SET "sendStartedAt"=now()`],
      [`UPDATE public."AttentionPaymentReceiptOutbox" SET "contactId"='573000000002'`],
      [`UPDATE public."AttentionMessage" SET text='Quiero consultar mi crédito' WHERE id=$1`,[row(10)]],
      [`UPDATE public."AttentionMessage" SET text='987654321' WHERE id=$1`,[row(10)]],
      [`UPDATE public."AttentionMessage" SET "externalId"='unproven' WHERE id=$1`,[row(10)]],
      [`UPDATE public."AttentionMessage" SET attachment='{}'::jsonb WHERE id=$1`,[row(10)]],
      [`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=now() WHERE id=$1`,[row(11)]],
      [`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt") VALUES($1,$2,'outbound','Answered already',now())`,[row(12),row(11)]],
      [`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId",status) VALUES($1,$2,'uncertain')`,[row(98),row(11)]],
    ]){
      await db.query(statement,params);
      assert.deepEqual(await candidate(db,10),[],statement);
      await db.query('ROLLBACK TO SAVEPOINT guard_checks');
    }
    const [reserved]=(await db.query(`SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,1,'CLAIM-REPLY-001',$5,'greeting',$6)`,[...owner,row(10),'d'.repeat(64),greeting.reply_text])).rows;
    assert.equal(reserved.result,'reserved');
    assert.deepEqual(await observe(db),[]);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...owner,reserved.outbox_id,reserved.lease_token])).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...owner,reserved.outbox_id,reserved.lease_token])).rows[0].ok,false);
    assert.equal((await db.query('SELECT status FROM public."AttentionPaymentReceiptJob"')).rows[0].status,'UNKNOWN');
    assert.equal((await db.query('SELECT status FROM public."AttentionPaymentReceiptOutbox"')).rows[0].status,'UNKNOWN');
  }finally{await db.close();}
});

test('historical uncertain automation cannot bypass an active financial job or a current automation send',async()=>{
  const db=await database();
  try{
    await inbound(db,11,10,'Gracias');
    await oldAutomation(db,11);
    assert.deepEqual(await candidate(db,10),[]);
    await installSaraInboundRecovery(db);
    assert.equal((await candidate(db,10))[0].action_kind,'thanks');
    await db.query('SAVEPOINT automation_checks');
    for(const statement of [
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET status='queued'`,
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET status='sending'`,
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET "leaseUntil"=now()+interval '1 minute'`,
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET "updatedAt"=now()`,
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET "sendStartedAt"=NULL`,
      `UPDATE public."WhatsAppAutomationMetaOutbox" SET "wabaId"='wrong-waba'`,
      `UPDATE public."AttentionMessage" SET text='Quiero mi recibo' WHERE direction='inbound'`,
    ]){
      await db.query(statement);
      assert.deepEqual(await candidate(db,10),[],statement);
      await db.query('ROLLBACK TO SAVEPOINT automation_checks');
    }
    await oldReceipt(db,11);
    assert.equal((await candidate(db,10))[0].action_kind,'thanks');
    await db.query(`UPDATE public."AttentionPaymentReceiptJob" SET status='PENDING'`);
    assert.deepEqual(await candidate(db,10),[]);
    assert.equal((await db.query('SELECT status FROM public."WhatsAppAutomationMetaOutbox"')).rows[0].status,'uncertain');
  }finally{await db.close();}
});

test('observe retains cap20 and deterministic access for a later public turn despite 20 older financial rows',async()=>{
  const db=await database();
  try{
    for(let i=1;i<=20;i++)await inbound(db,100+i,200+i,'123456789',`${40-i} minutes`,`573000000${String(i).padStart(3,'0')}`);
    await inbound(db,11,10,'Hola','5 minutes');
    const before=await observe(db);
    assert.equal(before.length,20);
    assert.ok(before.every(result=>result.action_kind==='balance'));
    await installSaraInboundRecovery(db);
    const after=await observe(db);
    assert.equal(after.length,20);
    assert.equal(after[1].inbound_id,row(10));
    assert.equal(after[1].action_kind,'greeting');
    assert.deepEqual(await observe(db),after);
    assert.equal(after.filter(result=>result.action_kind==='balance').length,19);
  }finally{await db.close();}
});

test('installed Sara/Sofía/Meta welcome wrappers retain the historical recovery guards and public reply',async()=>{
  const db=await database();
  try{
    await db.exec(`CREATE TABLE public."AttentionAudit"(id bigserial,"conversationId" uuid,action text,"createdAt" timestamptz,metadata jsonb,"userId" int,"sellerId" int,"actorKind" text,"actorKey" text);
      CREATE TABLE public."Rol"(id serial PRIMARY KEY,nombre text);
      CREATE TABLE public."Usuario"(id serial PRIMARY KEY,nombre text,activo boolean,"rolId" int,"sedeId" int);
      CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean);
      CREATE TABLE public."Aliado"(id int,activo boolean,codigo text);
      CREATE TABLE public."Credito"(id int PRIMARY KEY,folio text,estado text,"montoCredito" double precision,"valorCuota" double precision,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"clienteTelefono" text,"clienteDocumento" text,"clienteTipoDocumento" text,"saldoBaseFinanciado" double precision,"valorInteres" double precision,"valorFianza" double precision,"bloqueoRobo" boolean,"bloqueoMora" boolean);
      CREATE TABLE public."CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor double precision,"fechaAbono" timestamp,estado text,"anuladoAt" timestamp,"fechaEfectivaPagoVerificada" boolean,"updatedAt" timestamp);
      CREATE TABLE public."PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')));
      ALTER TABLE public."AttentionMessage" ADD COLUMN "replyToWamid" text`);
    await db.exec(readFileSync(new URL('../scripts/setup-movil-collections-identity-read.sql',import.meta.url),'utf8'));
    // Native identity initialization owns its own transaction; the release
    // below runs in a new controlled caller transaction.
    await db.query('BEGIN');
    const live=await import('../scripts/movil-ai-mfin/install-collections-live.mjs');
    await live.updateRoutingFunctions(db);
    await live.updateRoutingFunctions(db,true);
    await live.updateRoutingFunctions(db,true,true);
    for(const install of [live.installRecovery,live.installSaraRelease,live.installSaraQueries,
      (await import('../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs')).installAdditionalWhatsapp,live.installSaraFriendlyQueries,
      (await import('../scripts/movil-ai-mfin/sara-resume-ai.mjs')).installSaraResumeAI,
      (await import('../scripts/movil-ai-mfin/sara-public-info.mjs')).installSaraPublicInfo,
      (await import('../scripts/movil-ai-mfin/sara-device-state.mjs')).installSaraDeviceState,
      (await import('../scripts/movil-ai-mfin/sara-natural-language.mjs')).installSaraNaturalLanguage,
      (await import('../scripts/movil-ai-mfin/sara-question-topics.mjs')).installSaraQuestionTopics,
      (await import('../scripts/movil-ai-mfin/sara-daily-learning.mjs')).installSaraDailyLearning,
      (await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')).installSaraCommercialRouting,
      (await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')).installWelcomePermissionRouting,
    ])await install(db);
    await db.query("SET LOCAL finser.sofia_commercial_mode='v1'");
    await inbound(db,11,10,'Buenas noches');
    await oldReceipt(db,11);
    assert.deepEqual(await candidate(db,10),[]);
    await installSaraInboundRecovery(db);
    assert.equal((await candidate(db,10))[0].action_kind,'greeting');
    await db.query(`UPDATE public."AttentionMessage" SET text='?' WHERE id=$1`,[row(10)]);
    assert.equal((await candidate(db,10))[0].action_kind,'clarification');
    await db.query(`UPDATE public."AttentionMessage" SET text='Cuánto cuesta el iPhone 13' WHERE id=$1`,[row(10)]);
    assert.deepEqual(await candidate(db,10),[]);
    await db.query(`UPDATE public."AttentionMessage" SET text='Quiero una prórroga' WHERE id=$1`,[row(10)]);
    assert.deepEqual(await candidate(db,10),[]);
  }finally{await db.close();}
});
