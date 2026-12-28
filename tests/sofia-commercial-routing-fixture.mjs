import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {installSaraCommercialRouting} from '../scripts/movil-ai-mfin/sara-commercial-routing.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'
import {installSaraDailyLearning} from '../scripts/movil-ai-mfin/sara-daily-learning.mjs'

export async function testSofiaRouting(db,owner) {
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows
  const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
  const copies=JSON.parse(await readFile(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'))
  await db.query('SAVEPOINT sofia_sales_test')
  try{
    await installSaraCommercialRouting(db)
    await installSaraResumeAI(db)
    await installSaraDailyLearning(db)
    await installSaraCommercialRouting(db)
    const [{direct}]=await q(`SELECT bool_or(has_function_privilege('movil_collections_live_worker',oid,'EXECUTE')) AS direct FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname IN ('sofia_confirmed_outbound','sofia_commercial_reply','verify_sofia_turn','sofia_finser_android_price','sofia_finser_iphone_price')`)
    assert.equal(direct,false)
    const conv=randomUUID(),actor='Sofía · MOVIL AI'
    const [a]=await q('SELECT * FROM movil_collections_live.authorized($1,$2,$3)',scope)
    assert.ok(a)
    await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,'+573000000099','pending','ai',1)`,[conv])
    await q(`INSERT INTO public."AttentionMetaBinding"("conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,'573000000099')`,[conv,a.phone_number_id,a.waba_id])
    let message
    const input=async(text,context=null,attachment=null)=>{
      message=randomUUID()
      const wamid='wamid.'+message
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt","replyToWamid",attachment)
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6,$7::jsonb)`,[message,conv,wamid,a.phone_number_id,text,context,attachment===null?null:JSON.stringify(attachment)])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[message,conv])
    }
    const candidate=async(proof=owner.proofDigest)=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[scope[0],scope[1],proof,message]))[0]
    const mode=val=>q("SELECT set_config('finser.sofia_commercial_mode',$1,true)",[val])
    const reserve=async(kind,text)=>q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...scope,message,(await candidate()).conversation_version,'SOFIA-'+message,'d'.repeat(64),kind,text])
    const deliver=async(expected,callbackFirst=false)=>{
      const hit=await candidate()
      assert.deepEqual([hit?.action_kind,hit?.reply_text],['sales',expected])
      assert.deepEqual(await reserve('sales','Precio inventado'),[])
      assert.deepEqual(await reserve('clarification',expected),[])
      const [t]=await reserve('sales',expected)
      assert.equal(t.result,'reserved')
      const [o]=await q('SELECT "actorKey","authorName","userId" FROM public."AttentionMetaOutbox" WHERE id=$1',[t.outbox_id])
      assert.deepEqual(o,{actorKey:'SYSTEM_MOVIL',authorName:actor,userId:null})
      await q('SET CONSTRAINTS finser_sofia_outbox_actor, movil_collections_live.finser_sofia_turn_actor IMMEDIATE')
      await q('SET CONSTRAINTS ALL DEFERRED')
      const start=async()=> (await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,t.outbox_id,t.lease_token]))[0].ok
      await mode('');assert.equal(await start(),false);await mode('v1')
      assert.equal(await start(),true)
      const wamid='wamid.delivery.'+message
      if(callbackFirst){
        const id=randomUUID()
        await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
          SELECT $1,"conversationId",'meta:'||$2,'outbound',text,"sendStartedAt","authorName",$2,"phoneNumberId",'delivered' FROM public."AttentionMetaOutbox" WHERE id=$3`,[id,wamid,t.outbox_id])
        await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"messageId"=$2,wamid=$3,"acceptedAt"=clock_timestamp(),
          "deliveryAt"=date_trunc('second',"sendStartedAt"),"leaseToken"=NULL,"leaseUntil"=NULL WHERE id=$1`,[t.outbox_id,id,wamid])
      }
      const finish=(await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...scope,t.outbox_id,t.lease_token,wamid]))[0].state
      assert.equal(finish,callbackFirst?'delivered':'accepted')
      const [out]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered' WHERE id=$1 RETURNING "messageId" AS id`,[t.outbox_id])
      const [sent]=await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1 RETURNING author,text`,[out.id])
      assert.deepEqual(sent,{author:actor,text:expected})
      assert.equal((await q('SELECT action_kind FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5)',[...scope,'SOFIA-'+message,'d'.repeat(64)]))[0].action_kind,'sales')
      if(callbackFirst){
        const [proof]=await q(`SELECT r.occurred_at=o."acceptedAt" AS exact,r.status='delivered' AS delivered,o."deliveryAt"<r.occurred_at AS rounded,
          (SELECT count(*)=1 FROM public."AttentionMessage" m WHERE m."metaWamid"=o.wamid) AS once
          FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5) r JOIN public."AttentionMetaOutbox" o ON o.id=r.outbox_id`,[...scope,'SOFIA-'+message,'d'.repeat(64)])
        assert.deepEqual(proof,{exact:true,delivered:true,rounded:true,once:true})
      }
      return wamid
    }
    await input('Cuánto cuesta el celular iPhone 13')
    assert.equal((await candidate()).action_kind,'clarification')
    await mode('v1')
    assert.equal(await candidate('0'.repeat(64)),undefined)
    const sent=await deliver(copies.askModeIphone13)
    await input('Solo quiero averiguar cuánto vale el celular',sent)
    await deliver(copies.askModeIphone13)
    await input('De contado','wamid.otro')
    assert.notEqual((await candidate())?.action_kind,'sales')
    await input('De contado')
    assert.notEqual((await candidate())?.action_kind,'sales')
    await q("SELECT set_config('finser.sara_learning_mode','copy-v1',true)")
    await input('Hola, ¿qué precio tiene el iPhone 13?')
    const sale=await deliver(copies.askModeIphone13)
    await input('Financiado',sale)
    const condition=await deliver(copies.askCondition)
    await input('De exhibición',condition)
    await deliver(copies.priceUnavailable)
    for(const txt of ['¿Cuánto me falta por pagar de mi crédito?','Mi celular está bloqueado','Quiero una prórroga','Ya realicé el pago','Cuánto cuesta reparar mi iPhone 13','No me escriban','Quiero hablar con un asesor humano','No quiero comprar un iPhone 13','¿Cuánto cuesta el iPhone 13 y cuánto debo de mi crédito?','otra cosa']){
      await input(txt);assert.notEqual((await candidate())?.action_kind,'sales',txt)
    }
    await input('Cuánto cuesta el celular iPhone 13',null,{type:'image'})
    assert.notEqual((await candidate())?.action_kind,'sales')
    await input('Quiero comprar un celular')
    const generic=await deliver(copies.askModel)
    await input('Samsung Galaxy A07',generic)
    await deliver(copies.askMode)
    await input('¿Cuánto cuesta el iPhone 13 nuevo de contado?')
    await deliver(copies.priceUnavailable)
    await q('CREATE TABLE public."CatalogoEquipoModelo"(id int PRIMARY KEY,marca text,modelo text,activo boolean,"precioBaseVenta" double precision)')
    await q(`INSERT INTO public."CatalogoEquipoModelo" VALUES(1,'IPHONE','13 128GB',true,1100100),(2,'APPLE','iPhone 13 256 GB',true,1234500),
      (3,'IPHONE','iPhone 13 CPO',true,1370020),(4,'APPLE','13 Pro Max 128GB',true,2900000),(5,'APPLE','13 512GB',false,1)`)
    for(const literal of ['Cuánto cuesta el iPhone 13 Max','Cuánto cuesta el iPhone 13 Ultra','Precio del iPhone 13 Pro Pro','Precio del iPhone 13 128GB o 256GB','Cuánto cuesta el iPhone 13 CPO o nuevo']){
      await input(literal)
      const actual=await candidate()
      assert.deepEqual([actual?.action_kind,actual?.reply_text],['sales',copies.askVariant],literal)
    }
    await input('Precio del iPhone 13 Pro Max')
    await deliver('El precio base del iPhone 13 Pro Max de 128 GB en FINSER PAY es $2.900.000. ¿Lo quieres de contado o financiado?')
    await q(`INSERT INTO public."CatalogoEquipoModelo" VALUES (6,'HONOR','MAGIC 8 LITE',true,1450500),(7,'INFINIX','SMART 20 128GB',true,790500),
      (8,'HONOR','MAGIC 8 LITE PRO',true,2100000),(9,'INFINIX','SMART 20 256GB',false,2)`)
    await input('Cuánto cuesta el celular Honor Magic 8 Lite')
    const honor=await deliver('El precio base del HONOR MAGIC 8 LITE en FINSER PAY es $1.450.500. ¿Lo quieres de contado o financiado?')
    await input('De contado',honor)
    await deliver('El precio base del HONOR MAGIC 8 LITE en FINSER PAY es $1.450.500.')
    await input('Cuánto cuesta el Infinix Smart 20 128GB financiado')
    await deliver('El precio base del INFINIX SMART 20 128GB en FINSER PAY es $790.500.')
    await input('Precio del Honor Magic 8')
    assert.equal((await candidate()).reply_text,copies.askModel)
    await input('Precio del Infinix Smart 20 256GB')
    assert.equal((await candidate()).reply_text,copies.askModel)
    const list='Precios base de FINSER PAY para iPhone 13:\n• iPhone 13 de 128 GB: $1.100.100\n• iPhone 13 de 256 GB: $1.234.500\n• iPhone 13 CPO: $1.370.020\n¿Cuál te interesa?'
    await input('Cuánto cuesta el celular iPhone 13')
    const menu=await deliver(list,true)
    await input('Solo quiero averiguar cuánto vale el celular',menu)
    const again=await deliver(list)
    await input('128 GB',again)
    const single='El precio base del iPhone 13 de 128 GB en FINSER PAY es $1.100.100.'
    const chosen=await deliver(single+' ¿Lo quieres de contado o financiado?')
    await input('De contado',chosen)
    await deliver(single)
    await input('Cuánto cuesta el iPhone 13 CPO financiado')
    await deliver('El precio base del iPhone 13 CPO en FINSER PAY es $1.370.020.')
    await input('Precio del iPhone 13 de 128 GB')
    const oldPrice=(await candidate()).reply_text
    assert.equal(oldPrice,single+' ¿Lo quieres de contado o financiado?')
    await q('UPDATE public."CatalogoEquipoModelo" SET "precioBaseVenta"=1500000 WHERE id=1')
    assert.deepEqual(await reserve('sales',oldPrice),[])
    const newPrice=(await candidate()).reply_text
    const [changed]=await reserve('sales',newPrice)
    await q('UPDATE public."CatalogoEquipoModelo" SET activo=false WHERE id=1')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,changed.outbox_id,changed.lease_token]))[0].ok,false)
    await q(`UPDATE public."AttentionMetaOutbox" SET status='failed' WHERE id=$1`,[changed.outbox_id])
    await q(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,author,text,"sentAt") VALUES($1,$2,'outbound',$3,'Intervención no atribuida',clock_timestamp())`,[randomUUID(),conv,actor])
    await input('Cuánto cuesta el iPhone 13')
    assert.equal(await candidate(),undefined)
  } finally {await db.query('ROLLBACK TO sofia_sales_test')}
}

