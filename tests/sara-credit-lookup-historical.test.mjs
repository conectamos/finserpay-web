import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {createAudioLabDatabase} from './voice-collections-fixture.mjs'
import {installSaraHistoricalCreditRead} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const ownerArgs=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const phone='1162059967000416',waba='2148284059050848'
const origin='IMPORTACION_MASIVA'

test('historical imported balance keeps official plan, exact authorization, provenance and unchanged operation eligibility',async()=>{
 const db=await createAudioLabDatabase()
 try{
  const q=async(sql,args=[])=>(await db.query(sql,args)).rows
  await db.query('ALTER TABLE public."Credito" ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb')
  const installed=await installSaraHistoricalCreditRead(db)
  assert.equal(installed,true)
  assert.equal(await installSaraHistoricalCreditRead(db),true)
  const due=new Date(Date.now()+15*86400000).toISOString().slice(0,10)
  const paymentDate=new Date(Date.now()-2*86400000).toISOString().slice(0,10)
  let id=0
  const addCredit=async({service=origin,snapshot=origin,state='GENERADO'}={})=>{
   id++
   const contact='573000001'+String(id).padStart(3,'0'),document='9000000'+String(id).padStart(2,'0')
   await q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago",
    "fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","saldoBaseFinanciado","valorInteres","valorFianza","equalityService","contratoSnapshot")
    VALUES($1,$2,$3,300000,100000,3,'QUINCENAL',$4,$4,$5,$6,'CC',240000,45000,15000,$7,$8::jsonb)`,
    [id,'LAB-HISTORY-'+id,state,due,contact.slice(2),document,service,JSON.stringify(snapshot?{origen:{tipo:snapshot}}:null)])
   await q(`INSERT INTO public."CreditoAbono" VALUES($1,$1,100000,$2,'ACTIVO',NULL,true,now())`,[id,paymentDate])
   return {id,contact,document}
  }
  const prepare=async({contact,document},text='Quiero saber mi saldo')=>{
   const conversation=randomUUID()
   await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conversation,'+'+contact])
   await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conversation,phone,waba,contact])
   const inbound=async message=>{
    const ref=randomUUID(),wamid='wamid.'+ref
    await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt")
     VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp())`,[ref,conversation,wamid,phone,message])
    await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[ref,conversation])
    return ref
   }
   const first=await inbound(text)
   const [candidate]=await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...ownerArgs,first])
   assert.equal(candidate.action_kind,'request-document',text)
   const [out]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...ownerArgs,first,candidate.conversation_version,'HIST-'+first,'d'.repeat(64),'request-document',candidate.reply_text,null,null])
   assert.equal(out.result,'reserved')
   assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...ownerArgs,out.outbox_id,out.lease_token]))[0].ok,true)
   assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...ownerArgs,out.outbox_id,out.lease_token,'wamid.delivery.'+first]))[0].state,'accepted')
   const [sent]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered' WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
   await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[sent.id])
   return inbound(document)
  }
  const read=async inbound=>{
   await db.query('SET ROLE movil_collections_identity_reader')
   try{
    const [row]=await q('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle,movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...ownerArgs,inbound])
    if(!row.bundle)return null
    return {...row.bundle,nativeDigest:row.digest}
   }finally{await db.query('RESET ROLE')}
  }
  const historical=await addCredit(),inbound=await prepare(historical)
  const bundle=await read(inbound)
  assert.equal(bundle.supportTopic,'balance')
  assert.equal(bundle.credits[0].estado,'GENERADO')
  assert.equal(bundle.credits[0].historicalImport,true)
  assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(bundle),/IMPORTACION_MASIVA|contratoSnapshot|equalityService|900000001|573000001001/)
  const holder=createVerifiedHolderCreditSource({enabled:true,reader:{read:()=>read(inbound)},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4)})
  const ready=await holder.read(owner,inbound,'HISTORICAL-0001')
  assert.equal(ready.status,'ready')
  assert.equal(ready.canExtend,false)
  assert.equal(ready.context.source.creditos[0].estado,'AL_DIA')
  assert.equal(ready.context.source.creditos[0].saldoPendiente,200000)
  assert.equal(ready.context.source.creditos[0].cuotasPendientes,2)
  assert.equal(ready.context.source.creditos[0].capitalLiquidacion,160000)
  assert.match(collectionsAccountSummary(ready.context.source.creditos,ready.contactAccess,ready.supportTopic),/200\.000/)
  for(const altered of [
   {...bundle,credits:[{...bundle.credits[0],historicalImport:false}]},
   {...bundle,credits:bundle.credits.map(({historicalImport,...credit})=>credit)},
   {...bundle,intent:'receipt'},
   {...bundle,credits:[{...bundle.credits[0],estado:'ACTIVO'}]},
  ]){
   const invalid=createVerifiedHolderCreditSource({enabled:true,reader:{read:async()=>altered},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4)})
   assert.equal((await invalid.read(owner,inbound,'HISTORICAL-0001')).status,'blocked')
  }
  for(const options of [
   {service:null,snapshot:null},{service:origin,snapshot:null},{service:null,snapshot:origin},
   {service:origin,snapshot:'ORIGEN_NORMAL'},
  ])assert.equal(await read(await prepare(await addCredit(options))),null)
  const wrongDocument=await addCredit()
  assert.equal(await read(await prepare({...wrongDocument,document:'900099999'})),null)
  const otherPhone=await addCredit()
  assert.equal(await read(await prepare({...otherPhone,contact:'573000009999'})),null)
  for(const topic of ['Quiero una prórroga','Quiero mi recibo','Necesito paz y salvo']){
   assert.equal(await read(await prepare(await addCredit(),topic)),null,topic)
  }
  const normal=await read(await prepare(await addCredit({state:'ACTIVO',service:null,snapshot:null})))
  assert.equal(normal.credits[0].estado,'ACTIVO')
  assert.equal(Object.hasOwn(normal.credits[0],'historicalImport'),false)
 }finally{await db.close()}
})
