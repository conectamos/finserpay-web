import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {attentionPaymentReceiptSchemaStatements} from '../scripts/atencion-payment-receipt-schema.mjs'
import {installSaraInboundRecovery} from '../scripts/movil-ai-mfin/sara-inbound-recovery.mjs'
import {installSaraObservePerformance} from '../scripts/movil-ai-mfin/sara-observe-performance.mjs'
import {installSaraPlannerEstimates} from '../scripts/movil-ai-mfin/sara-planner-estimates.mjs'
import {installSaraNaturalConversation} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'
import {validateSofiaCommercialCopy} from '../scripts/movil-ai-mfin/sara-commercial-routing.mjs'
import {recovery as oldRecovery} from '../scripts/movil-ai-mfin/sara-public-info.mjs'

const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)]
const phone='1162059967000416',waba='2148284059050848'
const copies=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'))
const greeting='¡Buenos días! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?'
const unconfirmed='No pude confirmar un crédito de FINSER PAY con la cédula que compartiste. ¿Puedes revisar el número o decirme con qué entidad tienes tu financiación?'

test('commercial copy accepts only the exact approved price and contact keys',()=>{
  assert.deepEqual(validateSofiaCommercialCopy({...copies}),copies)
  assert.throws(()=>validateSofiaCommercialCopy({...copies,unapprovedExtra:'Una frase suficientemente larga.'}),/Invalid approved/)
  const {contactNeiva,...missing}=copies
  assert.throws(()=>validateSofiaCommercialCopy({...missing,otherContact:contactNeiva}),/Invalid approved/)
  assert.throws(()=>validateSofiaCommercialCopy({...copies,contactNeiva:copies.contactSeller}),/Invalid approved/)
})

async function database(){
  const db=new PGlite()
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text,"linkedCreditId" int);
      CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text,"replyToWamid" text);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
      CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);
      CREATE TABLE public."AttentionAudit"(id bigserial,"conversationId" uuid,action text,"createdAt" timestamptz,metadata jsonb,"userId" int,"sellerId" int,"actorKind" text,"actorKey" text);
      CREATE TABLE public."Rol"(id serial PRIMARY KEY,nombre text);
      CREATE TABLE public."Usuario"(id serial PRIMARY KEY,nombre text,activo boolean,"rolId" int,"sedeId" int);
      CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean);
      CREATE TABLE public."Aliado"(id int,activo boolean,codigo text);
      CREATE TABLE public."Credito"(id int PRIMARY KEY,folio text,estado text,"montoCredito" double precision,"valorCuota" double precision,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"clienteTelefono" text,"clienteDocumento" text,"clienteTipoDocumento" text,"saldoBaseFinanciado" double precision,"valorInteres" double precision,"valorFianza" double precision,"bloqueoRobo" boolean,"bloqueoMora" boolean);
      CREATE TABLE public."CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor double precision,"fechaAbono" timestamp,estado text,"anuladoAt" timestamp,"fechaEfectivaPagoVerificada" boolean,"updatedAt" timestamp);
      CREATE TABLE public."PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')))`)
    for(const statement of attentionPaymentReceiptSchemaStatements)await db.exec(statement)
    for(const script of ['setup-whatsapp-automation-meta.sql','setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql'])
      await db.exec(readFileSync(new URL('../scripts/'+script,import.meta.url),'utf8'))
    await db.query('BEGIN')
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
      VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '1 hour',now()-interval '1 hour')`,owner)
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$4,$5,$2,'OWNER-PROOF-0001',$3,now()-interval '1 hour',now()-interval '10 seconds',now()+interval '90 seconds',NULL)`,[...owner,phone,waba])
    const live=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
    await live.updateRoutingFunctions(db)
    await live.updateRoutingFunctions(db,true)
    await live.updateRoutingFunctions(db,true,true)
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
      installSaraInboundRecovery,installSaraObservePerformance,installSaraPlannerEstimates,
    ])await install(db)
    return db
  }catch(error){await db.close();throw error}
}

test('natural greetings, real-contact intent and unmatched identity use the intended actor and preserve existing guards',async()=>{
  const db=await database()
  try{
    const q=async(sql,args=[])=>(await db.query(sql,args)).rows
    const policy=async(text,attachment=null)=>(await q('SELECT * FROM movil_collections_live.policy($1,$2::jsonb)',[text,attachment]))[0]
    assert.equal((await policy('Hola cómo estás buen día')).action_kind,'clarification')
    const metadata=()=>q(`SELECT p.proname,p.prorows::int,p.proowner,p.proacl::text,p.prosecdef,p.proconfig::text,p.provolatile
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='movil_collections_live'
      AND p.proname IN ('policy','authorized','candidate','observe','reserve','start_send','sofia_commercial_reply') ORDER BY p.proname`)
    const authority=await metadata()
    await installSaraNaturalConversation(db)
    await installSaraNaturalConversation(db)
    assert.deepEqual(await metadata(),authority)
    for(const [input,reply_text] of [
      ['Hola cómo estás buen día',greeting],
      ['Buenas tardes, ¿cómo estás?','¡Buenas tardes! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?'],
      ['Hola, ¿cómo estás? Buenas noches','¡Buenas noches! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?'],
      ['¿Cómo estás?','¡Hola! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?'],
      ['Hola Sara buen día','¡Buenos días! 😊 ¿En qué puedo ayudarte hoy?'],
      ['Hola buenas tardes','¡Buenas tardes! 😊 ¿En qué puedo ayudarte hoy?'],
      ['Hola buenas noches','¡Buenas noches! 😊 ¿En qué puedo ayudarte hoy?'],
      ['Hola Sara','¡Hola! 😊 ¿En qué puedo ayudarte hoy?'],
    ])assert.deepEqual(await policy(input),{action_kind:'greeting',reply_text},input)
    for(const input of ['Hola cómo estás buen día, ¿cuánto debo de mi crédito?','Hola necesito un asesor humano','Hola, quiero mi recibo','Hola cómo estás buen día mi celular está bloqueado'])
      assert.notEqual((await policy(input)).action_kind,'greeting',input)
    for(const input of ['Ya realicé el pago','No enviar mensajes'])assert.equal((await policy(input)).action_kind,'native',input)
    assert.equal((await policy('Hola cómo estás buen día',JSON.stringify({type:'image'}))).action_kind,'handoff')
    const conv=randomUUID(),contact='573000000099'
    await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conv,'+'+contact])
    await q(`INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)`,[conv,phone,waba,contact])
    let message
    const input=async(text,context=null,attachment=null)=>{
      message=randomUUID()
      const wamid='wamid.'+message
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt","replyToWamid",attachment)
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6,$7::jsonb)`,[message,conv,wamid,phone,text,context,attachment===null?null:JSON.stringify(attachment)])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[message,conv])
    }
    const candidate=async(proof=owner[2])=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[owner[0],owner[1],proof,message]))[0]
    const mode=val=>q("SELECT set_config('finser.sofia_commercial_mode',$1,true)",[val])
    const reserve=async(kind,text,digest=null)=>q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[...owner,message,(await candidate()).conversation_version,'NATURAL-'+message,'d'.repeat(64),kind,text,digest])
    const deliver=async(kind,expected,actor,candidateKind=kind)=>{
      const hit=await candidate()
      assert.equal(hit?.action_kind,candidateKind)
      if(candidateKind===kind)assert.equal(hit?.reply_text,expected)
      assert.deepEqual(await reserve(kind,'Una respuesta inventada'),[])
      const [t]=await reserve(kind,expected)
      assert.equal(t.result,'reserved')
      assert.deepEqual((await q('SELECT "actorKey","authorName","userId" FROM public."AttentionMetaOutbox" WHERE id=$1',[t.outbox_id]))[0],{actorKey:'SYSTEM_MOVIL',authorName:actor,userId:null})
      const start=async()=>(await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...owner,t.outbox_id,t.lease_token]))[0].ok
      if(kind==='sales'){await mode('');assert.equal(await start(),false);await mode('v1')}
      if(candidateKind==='balance'){
        await q('UPDATE public."AttentionMetaOutbox" SET text=$1 WHERE id=$2',[oldRecovery,t.outbox_id])
        assert.equal(await start(),false)
        await q('UPDATE public."AttentionMetaOutbox" SET text=$1 WHERE id=$2',[expected,t.outbox_id])
      }
      assert.equal(await start(),true)
      assert.equal(await start(),false)
      const wamid='wamid.delivery.'+message
      assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...owner,t.outbox_id,t.lease_token,wamid]))[0].state,'accepted')
      const [out]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered' WHERE id=$1 RETURNING "messageId" AS id`,[t.outbox_id])
      assert.deepEqual((await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1 RETURNING author,text`,[out.id]))[0],{author:actor,text:expected})
      return wamid
    }
    await input('Hola cómo estás buen día')
    await deliver('greeting',greeting,'Sara · MOVIL AI')
    await input('Necesito el contacto del vendedor de Neiva')
    assert.equal((await candidate()).action_kind,'clarification')
    await mode('v1')
    assert.equal(await candidate('0'.repeat(64)),undefined)
    await input('Hola cómo estás buen día, necesito el contacto del vendedor de Neiva')
    assert.deepEqual([(await candidate()).action_kind,(await candidate()).reply_text],['sales',copies.contactNeiva])
    await input('Necesito el contacto del vendedor de Neiva')
    const neiva=await deliver('sales',copies.contactNeiva,'Sofía · MOVIL AI')
    await input('El vendedor que ya me atendió',neiva)
    await deliver('sales',copies.contactPriorSeller,'Sofía · MOVIL AI')
    await input('Necesito el contacto del vendedor')
    const city=await deliver('sales',copies.contactCity,'Sofía · MOVIL AI')
    await input('Neiva','wamid.other')
    assert.notEqual((await candidate())?.action_kind,'sales')
    await input('Neiva',city)
    // The intervening unverified inbound broke the exact previous-turn proof.
    assert.notEqual((await candidate())?.action_kind,'sales')
    await input('Necesito el contacto del vendedor')
    const city2=await deliver('sales',copies.contactCity,'Sofía · MOVIL AI')
    await input('Neiva',city2)
    const cityResult=await deliver('sales',copies.contactNeiva,'Sofía · MOVIL AI')
    await input('Quiero comprar un equipo',cityResult)
    await deliver('sales',copies.askModel,'Sofía · MOVIL AI')
    for(const [text,attachment] of [
      ['Necesito el contacto del vendedor de Neiva para pagar mi cuota',null],
      ['No quiero el contacto del vendedor de Neiva',null],
      ['Quiero un asesor humano',null],
      ['Necesito el vendedor de Neiva para mi garantía',null],
      ['Necesito el contacto del vendedor de Neiva',{type:'image'}],
      ['No enviar mensajes',null],
    ]){
      await input(text,null,attachment)
      assert.notEqual((await candidate())?.action_kind,'sales',text)
    }
    await input('Necesito el contacto del vendedor de Bogotá')
    assert.deepEqual([(await candidate()).action_kind,(await candidate()).reply_text],['sales',copies.contactSeller])

    // A separate conversation avoids reusing the commercial question above
    // as identity evidence. The document is deliberately absent from Credito.
    await input('¿Cuántas cuotas me faltan?')
    await input('123456789')
    assert.equal((await candidate()).action_kind,'balance')
    assert.deepEqual(await reserve('clarification',oldRecovery),[])
    assert.deepEqual(await reserve('clarification',unconfirmed,'a'.repeat(64)),[])
    await deliver('clarification',unconfirmed,'Sara · MOVIL AI','balance')
    await input('¿Cuántas cuotas me faltan?')
    assert.deepEqual([(await candidate()).action_kind,(await candidate()).reply_text],['clarification',unconfirmed])
    const payment=await policy('¿Cuáles son los medios de pago?')
    assert.equal(payment.action_kind,'payment-help')
    assert.match(payment.reply_text,/Bre-B/)
    assert.equal((await q(`SELECT count(*)::int AS total FROM movil_collections_live.turn WHERE action_kind='sales'`))[0].total,6)
  }finally{await db.close()}
})

test('five exact self-service titles keep public payment guidance separate from verified account operations',async()=>{
  const db=await database()
  try{
    const q=async(sql,args=[])=>(await db.query(sql,args)).rows
    const policy=async text=>(await q('SELECT * FROM movil_collections_live.policy($1,NULL)',[text]))[0]
    const publicBefore=await Promise.all(['PAGAR CUOTA','MEDIOS DE PAGOS'].map(policy))
    assert.ok(publicBefore.every(row=>row.action_kind==='payment-help'))
    await installSaraNaturalConversation(db)
    await installSaraNaturalConversation(db)
    assert.deepEqual(await Promise.all(['PAGAR CUOTA','MEDIOS DE PAGOS'].map(policy)),publicBefore)
    for(const [label,intent] of [['LIQUIDAR DEUDA','balance'],['COPIA DE RECIBO','receipt'],['EXTENSIÓN FECHA DE PAGO','balance']]){
      assert.equal((await policy(label)).action_kind,'request-document')
      assert.equal((await q('SELECT movil_collections_live.support_intent($1) AS intent',[label]))[0].intent,intent)
      assert.equal((await q('SELECT movil_collections_live.support_intent($1) AS intent',[label.toLowerCase()]))[0].intent,intent)
    }
    assert.equal((await q("SELECT movil_collections_live.account_question_topic('LIQUIDAR DEUDA') AS topic"))[0].topic,'payoff')
    assert.equal((await q("SELECT movil_collections_live.natural_extension_request('EXTENSIÓN FECHA DE PAGO') AS request"))[0].request,true)
    assert.equal((await q("SELECT movil_collections_live.natural_extension_request('EXTENSIÓN FECHA DE PAGO 9 DÍAS') AS request"))[0].request,false)
    assert.equal((await policy('No enviar mensajes')).action_kind,'native')

    const holderPhone='573000000001',document='987654321'
    await q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago",
      "fechaPrimerPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(1,'LAB-FOLIO-001','ENTREGABLE',300000,100000,3,'QUINCENAL','2026-12-17',$1,$2,'CC',300000,0,0)`,[holderPhone.slice(2),document])
    await q(`INSERT INTO public."CreditoAbono" VALUES(1,1,100000,'2026-12-17','ACTIVO',NULL,true,now())`)
    let conv,contact,message
    const fresh=async newContact=>{
      contact=newContact
      conv=randomUUID()
      await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conv,'+'+contact])
      await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,phone,waba,contact])
    }
    const input=async(text,replyTo=null)=>{
      message=randomUUID()
      const wamid='wamid.'+message
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt","replyToWamid")
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6)`,[message,conv,wamid,phone,text,replyTo])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[message,conv])
    }
    const candidate=async()=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...owner,message]))[0]
    const bundle=async()=>(await q('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle',[...owner,message]))[0].bundle
    const sourceDigest=async()=>(await q('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...owner,message]))[0].digest
    const reserve=async(kind,text,digest=null)=>q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[...owner,message,(await candidate()).conversation_version,'MENU-'+message,'d'.repeat(64),kind,text,digest])
    const deliver=async(kind,text,digest=null)=>{
      const [t]=await reserve(kind,text,digest)
      assert.equal(t.result,'reserved')
      assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...owner,t.outbox_id,t.lease_token]))[0].ok,true)
      const wamid='wamid.delivery.'+message
      assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...owner,t.outbox_id,t.lease_token,wamid]))[0].state,'accepted')
      const [out]=await q('UPDATE public."AttentionMetaOutbox" SET status=\'delivered\' WHERE id=$1 RETURNING "messageId" AS id',[t.outbox_id])
      await q('UPDATE public."AttentionMessage" SET "deliveryStatus"=\'delivered\' WHERE id=$1',[out.id])
      return wamid
    }
    const hello=async()=>{
      await input('Hola cómo estás buen día')
      assert.equal((await candidate()).action_kind,'greeting')
      return deliver('greeting',greeting)
    }
    // The native list title and the same text typed manually have the same
    // behavior. Neither public option opens the private account reader.
    for(const [index,label] of ['PAGAR CUOTA','MEDIOS DE PAGOS'].entries()){
      await fresh('5730000000'+String(10+index))
      await input(label,await hello())
      assert.deepEqual([(await candidate()).action_kind,(await candidate()).reply_text],['payment-help',publicBefore[index].reply_text])
      assert.equal(await bundle(),null)
      await deliver('payment-help',publicBefore[index].reply_text)
      await input(label.toLowerCase())
      assert.equal((await candidate()).reply_text,publicBefore[index].reply_text)
      assert.equal(await bundle(),null)
    }
    // A real matching synthetic registered contact may proceed only after
    // supplying the matching document. Exercise payable balance first to
    // establish a verified remembered context for the subsequent titles.
    await fresh(holderPhone)
    await input('LIQUIDAR DEUDA',await hello())
    assert.equal((await candidate()).action_kind,'request-document')
    assert.equal(await bundle(),null)
    await deliver('request-document',(await candidate()).reply_text)
    await input(document)
    assert.equal((await candidate()).action_kind,'balance')
    const payoff=await bundle()
    assert.equal(payoff.intent,'balance')
    assert.equal(payoff.supportTopic,'payoff')
    assert.equal(payoff.credits.length,1)
    assert.deepEqual(payoff.credits[0].payoffTerms,{saldoBaseFinanciado:300000,valorInteres:0,valorFianza:0})
    const digest=await sourceDigest()
    assert.match(digest,/^[a-f0-9]{64}$/)
    assert.deepEqual(await reserve('balance','Saldo de prueba verificado',null),[])
    await deliver('balance','Saldo de prueba verificado',digest)
    for(const [index,label] of ['PAGAR CUOTA','MEDIOS DE PAGOS'].entries()){
      await input(label)
      assert.equal((await candidate()).action_kind,'payment-help')
      assert.equal((await candidate()).reply_text,publicBefore[index].reply_text)
      assert.equal(await bundle(),null)
      await deliver('payment-help',publicBefore[index].reply_text)
    }
    // Direct financial list selections with the existing, proved document.
    for(const [label,intent,topic] of [
      ['COPIA DE RECIBO','receipt',undefined],
      ['EXTENSIÓN FECHA DE PAGO','balance',undefined],
      ['LIQUIDAR DEUDA','balance','payoff'],
    ]){
      await input(label)
      assert.equal((await candidate()).action_kind,'balance',label)
      const result=await bundle()
      assert.equal(result.intent,intent,label)
      assert.equal(result.supportTopic,topic,label)
      assert.equal(result.alternateGrantRef,undefined,label)
      // The single-copy option never increases the existing receipt limit.
      assert.equal(result.receiptLimit,undefined,label)
      assert.match(await sourceDigest(),/^[a-f0-9]{64}$/)
    }
    for(const [index,label] of ['LIQUIDAR DEUDA','COPIA DE RECIBO','EXTENSIÓN FECHA DE PAGO'].entries()){
      await fresh('5730000000'+String(20+index))
      await input(label,await hello())
      assert.equal((await candidate()).action_kind,'request-document')
      await deliver('request-document',(await candidate()).reply_text)
      // Even a correct document is unauthorized from an unrelated contact.
      await input(document)
      assert.equal(await bundle(),null)
      assert.equal(await sourceDigest(),null)
      assert.deepEqual(await reserve('balance','Saldo de prueba inventado','a'.repeat(64)),[])
    }
    // Existing additional-contact permission is not a receipt permission or
    // an extension permission. The new title must use the same guard.
    const alternate='573000000033'
    await db.exec(`INSERT INTO public."Aliado" VALUES(1,true,'FINSERPAY');
      INSERT INTO public."Sede" VALUES(1,1,true);
      INSERT INTO public."Rol" VALUES(1,'ADMIN');
      INSERT INTO public."Usuario" VALUES(1,'Lab admin',true,1,1)`)
    await q('SELECT movil_collections_identity.set_additional_whatsapp(1,1,$1,NULL,$2,false)',[alternate,'LAB-MENU-READ-ONLY'])
    await fresh(alternate)
    await hello()
    for(const label of ['COPIA DE RECIBO','EXTENSIÓN FECHA DE PAGO']){
      await input(label)
      await deliver('request-document',(await candidate()).reply_text)
      await input(document)
      assert.equal(await bundle(),null,label)
    }
    await input('LIQUIDAR DEUDA')
    await deliver('request-document',(await candidate()).reply_text)
    await input(document)
    const alternateBalance=await bundle()
    assert.equal(alternateBalance.intent,'balance')
    assert.equal(alternateBalance.supportTopic,'payoff')
    assert.equal(alternateBalance.alternateCanExtend,false)
  }finally{await db.close()}
})
