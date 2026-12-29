import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createAudioLabDatabase} from './voice-collections-fixture.mjs'
import {installSaraDocumentContext,verifySaraDocumentContext} from '../scripts/movil-ai-mfin/sara-document-context.mjs'

const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)]
const phone='1162059967000416',waba='2148284059050848'
const digest='d'.repeat(64)

test('compound name and CC after native Sara prompt preserves verified credit intent, memory and authorization',async()=>{
  const db=await createAudioLabDatabase()
  try{
    const q=async(sql,args=[])=>(await db.query(sql,args)).rows
    const reader=async(sql,args=[])=>{
      await db.query('SET ROLE movil_collections_identity_reader')
      try{return await q(sql,args)}finally{await db.query('RESET ROLE')}
    }
    await db.query('BEGIN')
    await installSaraDocumentContext(db)
    await installSaraDocumentContext(db)
    await db.query('COMMIT')
    await db.query('BEGIN READ ONLY')
    try{assert.equal(await verifySaraDocumentContext(db),true)}finally{await db.query('ROLLBACK')}
    const addCredit=async(id,contact,cc)=>{
      await q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago",
        "clienteTelefono","clienteDocumento","clienteTipoDocumento","saldoBaseFinanciado","valorInteres","valorFianza")
        VALUES($1,$2,'ENTREGABLE',300000,100000,3,'QUINCENAL','2026-12-17',$3,$4,'CC',300000,0,0)`,[id,'LAB-FOLIO-'+id,contact.slice(2),cc])
      await q(`INSERT INTO public."CreditoAbono" VALUES($1,$1,100000,'2026-12-17','ACTIVO',NULL,true,now())`,[id])
    }
    const pause=()=>new Promise(resolve=>setTimeout(resolve,5))
    let nextContact=70
    const chat=async({creditId,cc,alternate=false}={})=>{
      const contact='5730000000'+String(nextContact++),conv=randomUUID()
      if(creditId)await addCredit(creditId,alternate?'5730000000'+String(nextContact++):contact,cc)
      await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version)
        VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conv,'+'+contact])
      await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,phone,waba,contact])
      return {conv,contact}
    }
    const input=async(chat,text,attachment=null)=>{
      await pause()
      const id=randomUUID(),wamid='wamid.'+id
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt",attachment)
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6::jsonb)`,[id,chat.conv,wamid,phone,text,JSON.stringify(attachment)])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[id,chat.conv])
      chat.id=id
      return id
    }
    const candidate=async(c)=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...owner,c.id]))[0]
    const bundle=async(c,proof=owner[2])=>(await reader('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle',[owner[0],owner[1],proof,c.id]))[0].bundle
    const source=async(c)=>(await reader('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...owner,c.id]))[0].digest
    const reserve=async(c,kind,text,sourceDigest=null)=>q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[
      ...owner,c.id,(await candidate(c)).conversation_version,'DOC-'+c.id,digest,kind,text,sourceDigest])
    const deliver=async(c,kind,body,sourceDigest=null)=>{
      const [out]=await reserve(c,kind,body,sourceDigest)
      assert.equal(out.result,'reserved')
      assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...owner,out.outbox_id,out.lease_token]))[0].ok,true)
      assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...owner,out.outbox_id,out.lease_token,'wamid.delivery.'+c.id]))[0].state,'accepted')
      const [sent]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
      await q('UPDATE public."AttentionMessage" SET "deliveryStatus"=\'delivered\' WHERE id=$1',[sent.id])
      await pause()
      return out.outbox_id
    }
    const prompt=async(c,text='LIQUIDAR DEUDA')=>{
      await input(c,text)
      const row=await candidate(c)
      assert.equal(row.action_kind,'request-document')
      assert.equal(await bundle(c),null)
      return deliver(c,'request-document',row.reply_text)
    }
    const verifyCredit=async(c,id,intent,topic)=>{
      assert.equal((await candidate(c)).action_kind,'balance')
      const actual=await bundle(c)
      assert.ok(actual,'verified source exists')
      assert.equal(actual.intent,intent)
      assert.equal(actual.supportTopic,topic)
      assert.equal(actual.credits.length,1)
      assert.equal(actual.credits[0].id,id)
      assert.equal(actual.credits[0].abonos.length,1)
      assert.doesNotMatch(JSON.stringify(actual),/Cliente Ficticio|Persona Prueba|99000000/)
      assert.match(await source(c),/^[a-f0-9]{64}$/)
      return actual
    }
    const first=await chat({creditId:1,cc:'990000001'})
    await prompt(first)
    await input(first,'Cliente Ficticio 990000001')
    await verifyCredit(first,1,'balance','payoff')
    assert.equal(await bundle(first,'b'.repeat(64)),null)
    const originalSource=await source(first)
    assert.deepEqual(await reserve(first,'balance','Saldo de prueba verificado',null),[])
    await deliver(first,'balance','Saldo de prueba verificado',originalSource)
    await input(first,'Cuándo vence mi cuota')
    await verifyCredit(first,1,'balance','next-payment')
    await deliver(first,'balance','Fecha de prueba verificada',await source(first))
    await input(first,'Cambiar cédula')
    assert.equal((await candidate(first)).action_kind,'request-document')
    assert.equal(await bundle(first),null)
    await deliver(first,'request-document',(await candidate(first)).reply_text)
    await input(first,'Cuándo vence mi cuota')
    assert.equal((await candidate(first)).action_kind,'request-document')
    assert.equal(await bundle(first),null)
    const second=await chat({creditId:2,cc:'990000002'})
    await prompt(second,'COPIA DE RECIBO')
    await input(second,'Persona Prueba\nCC: 990000002')
    await verifyCredit(second,2,'receipt',undefined)
    for(const [n,opts,queryText,reply,attachment] of [
      [3,{creditId:3,cc:'990000003'},'LIQUIDAR DEUDA','Cliente Ficticio 990000099',null],
      [4,{creditId:4,cc:'990000004',alternate:true},'LIQUIDAR DEUDA','Cliente Ficticio 990000004',null],
      [5,{creditId:5,cc:'990000005'},'LIQUIDAR DEUDA','Cliente Ficticio 990000005 123456789',null],
      [6,{creditId:6,cc:'990000006'},'LIQUIDAR DEUDA','Cliente Ficticio 990000006',{kind:'image'}],
    ]){
      const c=await chat(opts)
      await prompt(c,queryText)
      await input(c,reply,attachment)
      assert.equal(await bundle(c),null,String(n))
      assert.equal(await source(c),null,String(n))
      if(await candidate(c))assert.deepEqual(await reserve(c,'balance','Saldo inventado',digest),[],String(n))
    }
    const noPrompt=await chat({creditId:7,cc:'990000007'})
    await input(noPrompt,'LIQUIDAR DEUDA')
    assert.equal((await candidate(noPrompt)).action_kind,'request-document')
    await input(noPrompt,'Cliente Ficticio 990000007')
    assert.equal(await bundle(noPrompt),null)
    assert.notEqual((await candidate(noPrompt))?.action_kind,'balance')
    // A later acknowledgement cannot establish a previously missing prompt.
    const late=await chat({creditId:8,cc:'990000008'})
    const outbox=await prompt(late)
    await input(late,'Cliente Ficticio 990000008')
    await q('UPDATE public."AttentionMetaOutbox" SET "acceptedAt"=clock_timestamp()+interval \'10 seconds\',"deliveryAt"=NULL WHERE id=$1',[outbox])
    assert.equal(await bundle(late),null)
    await q('UPDATE public."AttentionMetaOutbox" SET "deliveryAt"="sendStartedAt" WHERE id=$1',[outbox])
    await verifyCredit(late,8,'balance','payoff')
    await q('UPDATE movil_collections_live.turn SET proof_digest=$2 WHERE outbox_id=$1',[outbox,'b'.repeat(64)])
    assert.equal(await bundle(late),null)
    await assert.rejects(reader('SELECT movil_collections_identity.sara_document_text($1)',['Cliente Ficticio 990000008']),{code:'42501'})
  }finally{await db.close()}
})
