import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';

// Official builder from the exact reviewed FINSER checkout. Synthetic records
// are used in a disposable database; no customer data or provider requests.
const base=fileURLToPath(new URL('..',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':base}});
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts');
const {createIdentityReadPort,officialCreditPlanPorts,createNativeHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts');
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)};
const phoneId='1162059967000416',waba='2148284059050848',row=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

test('exact current Meta credit enquiry and numeric reply: native identity, correct official schedule, raw PII not returned, ambiguity rejected',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text,"linkedCreditId" int);
      CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
      CREATE TABLE public."AttentionPaymentReceiptJob"("conversationId" uuid,"phoneNumberId" text,"inboundWamid" text,status text);
      CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);
      CREATE TABLE public."WhatsAppAutomationMetaOutbox"("conversationId" uuid,status text);
      CREATE TABLE public."Credito"(id int PRIMARY KEY,folio text,estado text,"montoCredito" double precision,"valorCuota" double precision,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"clienteTelefono" text,"clienteDocumento" text,"clienteTipoDocumento" text);
      CREATE TABLE public."CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor double precision,"fechaAbono" timestamp,estado text,"anuladoAt" timestamp,"fechaEfectivaPagoVerificada" boolean,"updatedAt" timestamp);`);
    for(const script of ['setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql'])await db.exec(readFileSync(new URL('../scripts/'+script,import.meta.url),'utf8'));
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
     VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '45 seconds',now()-interval '30 seconds')`,[owner.scopeRef,owner.ownerRevision,owner.proofDigest]);
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$2,$3,$4,'OWNER-PROOF-0001',$5,now()-interval '45 seconds',now()-interval '15 seconds',now()+interval '60 seconds',NULL)`,[owner.scopeRef,phoneId,waba,owner.ownerRevision,owner.proofDigest]);
    await db.query(`INSERT INTO public."AttentionConversation" VALUES($1,'whatsapp',true,now()-interval '30 seconds','pending','ai',NULL,NULL,NULL,1,now()-interval '30 seconds',now(),'+573000000001',1)`,[row(11)]);
    await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,\'573000000001\')',[row(11),phoneId,waba]);
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") VALUES
      ($1,$3,'wamid.demo-prior','inbound','Quiero consultar mi crédito',now()-interval '40 seconds','wamid.demo-prior',$4),
      ($2,$3,'wamid.demo-doc','inbound','987654321',(SELECT "metaLastInboundAt" FROM public."AttentionConversation" WHERE id=$3),'wamid.demo-doc',$4)`,[row(9),row(10),row(11),phoneId]);
    const creditArgs=[1,'LAB-FOLIO-001','ENTREGABLE',300000,100000,3,'QUINCENAL','2026-12-17',null,null,null,'3000000001','987654321','CC'];
    const insertCredit=args=>db.query('INSERT INTO public."Credito" VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',args);
    await insertCredit(creditArgs);
    await db.exec(`INSERT INTO public."CreditoAbono" VALUES(1,1,100000,'2026-12-17','ACTIVO',NULL,true,now()),(2,1,100000,'2026-12-18','ANULADO','2026-12-19',true,now());`);
    const bundle=async(inbound=row(10),proof=owner.proofDigest)=>{await db.exec('SET ROLE movil_collections_identity_reader');try{return (await db.query('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle',[owner.scopeRef,owner.ownerRevision,proof,inbound])).rows[0].bundle;}finally{await db.exec('RESET ROLE');}};
    const first=await bundle();assert.equal(first.credits.length,1);assert.equal(first.credits[0].abonos.length,1);
    assert.doesNotMatch(JSON.stringify(first),/987654321|3000000001|Quiero consultar/);
    const service=createVerifiedHolderCreditSource({enabled:true,reader:{read:()=>bundle()},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4)});
    const result=await service.read(owner,row(10),'LAB-REQUEST-0001');assert.equal(result.status,'ready');
    assert.equal(result.context.source.creditos[0].cuotasPendientes,2);assert.equal(result.context.source.creditos[0].saldoPendiente,200000);assert.equal(result.context.source.creditos[0].pagos.length,1);
    assert.equal(result.context.source.creditos[0].capitalLiquidacion,null);assert.equal(result.context.source.creditos[0].pazYSalvoElegible,false);
    assert.deepEqual(result.context.source.documents,[]);assert.deepEqual(result.context.source.paymentMethods,[]);
    assert.equal(result.context.existingPaymentAutomation.verified,false);
    assert.doesNotMatch(JSON.stringify(result),/987654321|3000000001|00000000-0000-4000/);
    assert.equal(await bundle(row(9)),null);assert.equal(await bundle(row(10),'b'.repeat(64)),null);
    await db.exec('SET ROLE movil_collections_identity_reader');try{
      await assert.rejects(db.query('SELECT * FROM public."Credito"'));
      await assert.rejects(db.query('SELECT * FROM public."AttentionMessage"'));
      await assert.rejects(db.query('SELECT * FROM movil_collections_live.scope'));
      await assert.rejects(db.query('UPDATE public."Credito" SET "montoCredito"=0'));
    }finally{await db.exec('RESET ROLE')}
    await db.query('UPDATE public."AttentionMessage" SET text=\'Hola\' WHERE id=$1',[row(9)]);assert.equal(await bundle(),null);
    await db.query('UPDATE public."AttentionMessage" SET text=\'Quiero consultar mi crédito\' WHERE id=$1',[row(9)]);
    await db.query('UPDATE public."AttentionMessage" SET text=\'123456789\' WHERE id=$1',[row(10)]);assert.equal(await bundle(),null);
    await db.query('UPDATE public."AttentionMessage" SET text=\'987654321\' WHERE id=$1',[row(10)]);
    const ambiguous=[...creditArgs];ambiguous[0]=2;ambiguous[1]='LAB-FOLIO-002';ambiguous[12]='876543210';await insertCredit(ambiguous);assert.equal(await bundle(),null);
    await db.query('DELETE FROM public."Credito" WHERE id=2');
    await db.query('UPDATE public."AttentionConversation" SET "assigneeKey"=\'user:1\' WHERE id=$1',[row(11)]);assert.equal(await bundle(),null);
    await db.query('BEGIN');
    await db.query('CREATE TABLE public."AttentionAudit"("conversationId" uuid,action text,"createdAt" timestamptz)');
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(db);
    await db.query(`UPDATE public."AttentionConversation" SET mode='human' WHERE id=$1`,[row(11)]);
    await db.query(`UPDATE public."AttentionMessage" SET text='Buenas noches' WHERE id=$1`,[row(10)]);
    const greeting=async()=> (await db.query('SELECT reply_text FROM movil_collections_live.observe($1,$2,$3)',[owner.scopeRef,owner.ownerRevision,owner.proofDigest])).rows;
    assert.match((await greeting())[0].reply_text,/Soy Sara/);
    const alias=async id=>db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[row(11),phoneId,waba,id]);
    await alias('CO.Fixture123');
    assert.deepEqual(await greeting(),[]);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(db,true);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).updateRoutingFunctions(db,true,true);
    await db.exec(`CREATE TABLE "Rol"(id serial primary key,nombre text,descripcion text,"updatedAt" timestamp);
    CREATE TABLE "Usuario"(nombre text,usuario text,"claveHash" text,activo boolean,"rolId" int,"sedeId" int,"updatedAt" timestamp);
    CREATE TABLE "Sede"(id int,"aliadoId" int,activa boolean);
    CREATE TABLE "Aliado"(id int,activo boolean,codigo text);
    INSERT INTO "Sede" VALUES(1,1,true);INSERT INTO "Aliado" VALUES(1,true,'FINSERPAY')`);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).installSaraProfile(db);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).installRecovery(db);
    const {installSaraRelease,installSaraMenus}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs');
    await db.exec(`CREATE TABLE "PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')))`);
    await assert.rejects(installSaraMenus(db),/menu_policy/);
    await installSaraRelease(db);
    await db.query('SAVEPOINT recovery');
    await db.query("UPDATE public.\"AttentionMessage\" SET text='123456789' WHERE id=$1",[row(10)]);
    const recovery=async text=>(await db.query("SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,'TEST-RECOVERY',$6,'clarification',$7)",[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10),(await db.query('SELECT version FROM public."AttentionConversation" WHERE id=$1',[row(11)])).rows[0].version,'d'.repeat(64),text])).rows;
    assert.deepEqual(await recovery('Saldo privado'),[]);
    const [safe]=await recovery('No pude verificar la titularidad desde este WhatsApp. Si quieres pagar, puedes hacerlo en Efecty con el convenio 113950 y la cédula del titular como referencia. Confirma el valor con el titular antes de pagar. Para consultar tus cuotas, entra en https://finserpay.com/clientes.');
    assert.equal(safe.result,'reserved');
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) ok',[owner.scopeRef,owner.ownerRevision,owner.proofDigest,safe.outbox_id,safe.lease_token])).rows[0].ok,true);
    await db.query(`UPDATE public."AttentionMetaOutbox" SET status='read' WHERE id=$1`,[safe.outbox_id]);
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") VALUES($1,$2,'inbound','Quiero mi recibo',now()-interval '1 second','wamid.choice',$3)`,[row(95),row(11),phoneId]);
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=now()-interval '1 second'`);
    assert.match((await greeting())[0].reply_text,/Ya tengo la cédula/);
    assert.equal(await bundle(row(95)),null);
    await db.query(`UPDATE public."AttentionMessage" SET text='Quiero una prórroga' WHERE id=$1`,[row(95)]);
    assert.match((await greeting())[0].reply_text,/Ya tengo la cédula/);
    assert.equal(await bundle(row(95)),null);
    await db.query('ROLLBACK TO recovery');
    const say=async value=>{await db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',[value,row(10)]);return (await greeting())[0]?.reply_text};
    for(const query of ['Quiero pagar la cuota de otra persona','¿Puedo pagar por un familiar?', 'Me bloquearon el celular, cómo pago mi cuota', 'Quiero pagar el crédito de mi mamá con la cédula 987654321']){
      const help=await say(query);
      assert.match(help,/Efecty con el convenio 113950/);
      assert.doesNotMatch(help,/987654321|asesor|saldo|folio|compárteme/);
    }
    assert.match(await say('Continuar'),/finserpay.com/);
    assert.match(await say('Pagar cuota'),/113950/);
    assert.match(await say('Cambiar cédula'),/correcta/);
    await db.exec(`ALTER TABLE public."Credito" ADD COLUMN "saldoBaseFinanciado" double precision NOT NULL DEFAULT 240000,
      ADD COLUMN "valorInteres" double precision NOT NULL DEFAULT 45000, ADD COLUMN "valorFianza" double precision NOT NULL DEFAULT 15000`);
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).installSaraQueries(db);
    await db.query('SAVEPOINT alt_test');
    const {testAdditionalWhatsapp}=await import('./sara-additional-whatsapp-fixture.mjs');
    await testAdditionalWhatsapp({db,bundle,owner,row});
    const {installSaraFriendlyQueries}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs');
    await installSaraFriendlyQueries(db);
    await installSaraFriendlyQueries(db);
    const policyFor=async text=>(await db.query('SELECT * FROM movil_collections_live.policy($1,NULL)',[text])).rows[0];
    for(const text of ['¿Necesito una prórroga de 5 días?', 'Prórroga de 3 días', 'Quiero prórroga de más de dos días']){
      const response=await policyFor(text);
      assert.equal(response.action_kind,'clarification');
      assert.match(response.reply_text,/máximo son dos días/);
    }
    for(const text of ['¿Cuáles son los medios de pago?', '¿Cómo puedo pagar por Bre-B?', 'Formas de pago']){
      const response=await policyFor(text);
      assert.equal(response.action_kind,'payment-help');
      assert.match(response.reply_text,/Bre-B: llave 902052909/);
    }
    for(const text of ['¿Cuál es mi fecha de pago?', '¿Cuándo me toca pagar?', 'Fechas de vencimiento']){
      const result=await db.query('SELECT movil_collections_live.support_intent($1) AS intent',[text]);
      assert.equal(result.rows[0].intent,'balance');
    }
    const {testSaraPublicInfo}=await import('./sara-public-info-fixture.mjs');
    await testSaraPublicInfo({db,bundle,owner,row});
    const {testSaraDeviceState}=await import('./sara-device-state-fixture.mjs');
    await testSaraDeviceState({db,bundle,owner,row});
    await db.query('ROLLBACK TO alt_test');
    await (await import('../scripts/movil-ai-mfin/sara-payoff-read.mjs')).installSaraPayoffRead(db);
    // A redeploy on a schema that already includes the quantity must be a no-op.
    await (await import('../scripts/movil-ai-mfin/sara-receipt-limit.mjs')).installReceiptLimit(db);
    assert.match(await say('?'),/Aquí estoy/);
    assert.match(await say('Pagar cuota'),/Bre-B: llave 902052909/);
    assert.match(await say('¿Cómo puedo pagar mi cuota?'),/Bre-B/);
    for(const message of ['¿Cuánto debo?', 'Liquidar crédito', '¿Cuánto debo para liquidar mi crédito hoy?', 'Liquidación anticipada']){
      const {rows}=await db.query('SELECT movil_collections_live.support_intent($1) AS intent',[message]);
      assert.equal(rows[0].intent,'balance',message);
    }
    assert.match(await say('Cuántas cuotas me faltan'),/cédula/);
    assert.equal(await bundle(),null);
    await db.query(`UPDATE public."AttentionMessage" SET text='Cuántas cuotas me faltan' WHERE id=$1`,[row(9)]);
    await say('987654321');
    assert.equal((await bundle()).intent,'balance');
    await db.query('SAVEPOINT payoff_fixture');
    // The portal and Sara must see the same obligation and remaining capital.
    await db.exec(`UPDATE public."Credito" SET "fechaPrimerPago"=current_date+30`);
    const currentQuote=async()=> (await service.read(owner,row(10),'LAB-PAYOFF-REQUEST')).context.source.creditos[0];
    const current=await currentQuote();
    const {testAccountSummary}=await import('./sara-account-summary-fixture.mjs');
    await testAccountSummary({db,jiti,owner,row,bundle,currentQuote,current});
    assert.equal(current.saldoPendiente,200000);
    assert.equal(current.capitalLiquidacion,160000);
    const {calculateMassCreditComponents}=await jiti.import('../lib/mass-credit-financial-components.ts');
    const {calculateCreditEarlyPayoff}=await jiti.import('../lib/credit-early-payoff.ts');
    const marker=calculateMassCreditComponents({capital:240000,cuota:100000,numeroCuotas:3,fianzaPorcentaje:6.25,seguroCuotaPorcentaje:1});
    assert.equal(marker.seguro,7200);
    await db.query('UPDATE public."Credito" SET "valorInteres"=$1',[marker.intereses]);
    const massCredit=(await bundle()).credits[0];
    const portal=calculateCreditEarlyPayoff({...massCredit,...massCredit.payoffTerms,
      contratoSnapshot:{financiero:{componentesMasivos:marker}}, today:new Date()});
    assert.ok(portal.eligible && portal.valorSeguroReconocido>0);
    assert.equal((await currentQuote()).capitalLiquidacion,portal.capitalPendiente);
    await db.exec(`UPDATE public."Credito" SET "valorInteres"=45000`);
    await db.exec(`UPDATE public."Credito" SET "saldoBaseFinanciado"=0`);
    assert.equal((await currentQuote()).capitalLiquidacion,160000); // portal fallback subtracts charges
    await db.exec(`UPDATE public."CreditoAbono" SET valor=150000 WHERE id=1`);
    assert.equal((await currentQuote()).capitalLiquidacion,120000); // same-day payment
    await db.exec(`UPDATE public."Credito" SET "fechaPrimerPago"=current_date-365`);
    assert.equal((await currentQuote()).capitalLiquidacion,null); // overdue
    await db.exec(`UPDATE public."Credito" SET "pazYSalvoEmitidoAt"=now()`);
    assert.equal((await currentQuote()).capitalLiquidacion,null);
    await db.query('ROLLBACK TO payoff_fixture');
    const previousQuery=async text=>db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',[text,row(9)]);
    await previousQuery('Envíame los últimos 3 recibos');
    assert.equal((await bundle()).intent,'receipt');
    assert.equal((await bundle()).receiptLimit,3);
    const sourceDigest=async()=> (await db.query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10)])).rows[0].digest;
    const threeReceiptDigest=await sourceDigest();
    await db.query('SAVEPOINT three_receipts');
    const reserveBatch=async caption=>(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[
      owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10),(await bundle()).version,'CLAIM-THREE-RECEIPTS','d'.repeat(64),'document',caption,threeReceiptDigest,'e'.repeat(64),
    ])).rows;
    assert.deepEqual(await reserveBatch('Comprobante del pago registrado en FINSER PAY.'),[]);
    const [batchTurn]=await reserveBatch('Tus últimos recibos de pago registrados en FINSER PAY.');
    assert.equal(batchTurn.result,'reserved');
    const permission=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,batchTurn.outbox_id,batchTurn.lease_token];
    assert.equal((await db.query('SELECT movil_collections_live.attach_document($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS ok',
      [...permission,'e'.repeat(64),'1234567','recibos-pago-finser.pdf',1500,'f'.repeat(64)])).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',permission)).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',permission)).rows[0].ok,false);
    await db.query('ROLLBACK TO three_receipts');
    await previousQuery('Quiero mi recibo');
    assert.equal((await bundle()).intent,'receipt');
    assert.equal((await bundle()).receiptLimit,undefined);
    assert.notEqual(await sourceDigest(),threeReceiptDigest);
    await previousQuery('Cuántas cuotas me faltan');
    await db.query(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","actorKey","authorName",status) VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI','read')`,[row(90),row(11)]);
    await db.query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,source_digest,expected_version,outbox_id)
     VALUES($1,$2,$3,$4,$5,'FIXTURE-VERIFIED',$5,'balance',$5,1,$6)`,[row(10),row(11),owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(90)]);
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
     VALUES($1,$2,'inbound','Cuantas cuotas me faltan',now()-interval '1 second','wamid.next',$3)`,[row(91),row(11),phoneId]);
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1)`,[row(91)]);
    assert.equal((await bundle(row(91))).intent,'balance');
    assert.doesNotMatch(JSON.stringify(await bundle(row(91))),/987654321/);
    await db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Envíame los últimos 3 recibos',row(91)]);
    assert.equal((await bundle(row(91))).receiptLimit,3);
    await db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Quiero mi recibo',row(91)]);
    assert.equal((await bundle(row(91))).intent,'receipt');
    assert.equal((await bundle(row(91))).receiptLimit,undefined);
    await db.query(`UPDATE public."AttentionMetaOutbox" SET status='failed'`);
    assert.equal(await bundle(row(91)),null);
    await db.query(`UPDATE public."AttentionMetaOutbox" SET status='read'`);
    await db.query(`UPDATE public."AttentionMessage" SET text='Buenas noches' WHERE id=$1`,[row(91)]);

    assert.match((await greeting())[0].reply_text,/Soy Sara/);
    await alias('573000000002');
    assert.deepEqual(await greeting(),[]);
    await db.query(`DELETE FROM public."AttentionMetaBinding" WHERE "contactId"='573000000002'`);
    await db.query(`INSERT INTO public."AttentionAudit" VALUES($1,'CONVERSATION_CLAIM',now())`,[row(11)]);
    assert.deepEqual(await greeting(),[]);
    await db.query(`UPDATE public."AttentionAudit" SET "createdAt"=now()-interval '2 days'`);
    assert.equal((await greeting()).length,1);
    await db.query(`UPDATE public."AttentionConversation" SET mode='human_requested'`);
    assert.deepEqual(await greeting(),[]);
    const {testSaraResumeAI}=await import('./sara-resume-ai-fixture.mjs');
    await testSaraResumeAI({db,row,owner,greeting});
    await db.query('ROLLBACK');
    await db.query('UPDATE public."AttentionConversation" SET "assigneeKey"=NULL WHERE id=$1',[row(11)]);
    await db.query('UPDATE public."AttentionMessage" SET text=\'Quiero mi recibo\' WHERE id=$1',[row(9)]);
    assert.equal((await bundle()).intent,'receipt');
    const digest=(await db.query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10)])).rows[0].digest;
    await db.exec('SET ROLE movil_collections_live_worker');
    const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10),1,'CLAIM-DOCUMENT-0001','d'.repeat(64),'document','Comprobante del pago registrado en FINSER PAY.',digest,'e'.repeat(64)];
    const [reserved]=(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',args)).rows;
    assert.equal(reserved.result,'reserved');
    assert.equal((await db.query('SELECT movil_collections_live.attach_document($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS ok',[owner.scopeRef,owner.ownerRevision,owner.proofDigest,reserved.outbox_id,reserved.lease_token,'e'.repeat(64),'1234567','recibo-pago-finser.pdf',500,'f'.repeat(64)])).rows[0].ok,true);
    await db.exec('RESET ROLE');await db.exec('UPDATE public."CreditoAbono" SET "fechaEfectivaPagoVerificada"=false WHERE id=1');
    await db.exec('SET ROLE movil_collections_live_worker');
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[owner.scopeRef,owner.ownerRevision,owner.proofDigest,reserved.outbox_id,reserved.lease_token])).rows[0].ok,false);
  }finally{await db.close()}
});

test('native holder reader is gated and checks restricted role before read-only transaction',async()=>{
  assert.equal(createNativeHolderCreditSource({},Buffer.alloc(32,4),()=>{throw Error('must not connect')}),null);
  const calls=[];
  const reader=createIdentityReadPort({async connect(){return{async query(sql,params){calls.push({sql,params});if(sql.startsWith('SELECT session_user'))return{rows:[{login:'movil_collections_identity_reader',role:'movil_collections_identity_reader',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]};if(sql.startsWith('SELECT movil_collections_identity'))return{rows:[{bundle:{fixture:true},source_digest:'a'.repeat(64)}]};return{rows:[]}},release(){}}}},owner.scopeRef);
  assert.deepEqual(await reader.read(owner,row(10)),{fixture:true,nativeDigest:'a'.repeat(64)});
  assert.deepEqual(calls.map(c=>c.sql.startsWith('SELECT session_user')?'role':c.sql.startsWith('SELECT movil_collections_identity')?'bundle':c.sql),['role','BEGIN READ ONLY','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0','bundle','COMMIT']);
  await assert.rejects(reader.read({...owner,scopeRef:'MCOL-S-foreign'},row(10)));assert.equal(calls.length,7);
});
