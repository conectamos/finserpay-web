import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {createJiti} from 'jiti'
import {fileURLToPath} from 'node:url'
import {saraExtensionRequestLanguageV1Body,saraExtensionRequestLanguageV2Body,saraExtensionRequestLanguageV3Body,upgradeSaraExtensionRequestLanguage,verifySaraExtensionRequestLanguage} from '../scripts/movil-ai-mfin/sara-extension-request-language.mjs'
import {birthYearCopy,readSessionPrompt} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+
    '\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url)),
  'server-only':fileURLToPath(new URL('../node_modules/next/dist/compiled/server-only/empty.js',import.meta.url))}})
const {extensionEligibility}=await jiti.import('../lib/atencion-financial-core.ts')
const {saraExtensionOptions,validateSaraExtension}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension.ts')
const {saraExtensionOffer,saraExtensionCommitment,saraExtensionLabels}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension-copy.ts')

const dateRequest='Sara es que necesitaba hasta el 5 para poder pagar la cuota del teléfono ya que me toca mañana y me pagan el 5'
const nominalRequest='Una prórroga ósea una espera de mi pago hasta el 5'
const purposeRequest='Para realizar una prórroga'
const typoRequest='Quiero una prologa para el pago de cuota del mes de enero'
const subjunctiveRequest='Yo eso lo sé es que me den un plazo para pagar la cuota # 12'
const installmentRequest='Quiero una prologa para la cuota 36'
const longRequest='Hola, hoy vence mi cuota si porfavor me dan una porroga hoy festivo y mañana domingo no tengo donde pagar adicional a eso mis pagos se corrieron en mi trabajo como lo he manifestado Porfavor lo agradezco de corazón para que no me suspendan ya que desde acá trabajo\n9900000021\nPERSONA FICTICIA'
const positives=[dateRequest,longRequest,nominalRequest,'Una prórroga hasta el 5','Prórroga hasta el viernes por favor',
  'Una prórroga para pagar mi cuota hasta el 5','Una prórroga, o sea, una espera para el pago hasta el día cinco',
  'Una espera de mi pago hasta el 5','Buenos días, ¿me pueden esperar hasta el viernes para pagar la cuota?',
  '¿Puedo pagar mi cuota el siete?','No puedo pagar mañana, me pagan el viernes','Necesito dos días más para pagar la cuota',
  'Necesitaría hasta pasado mañana para pagar','Me pueden correr la fecha de pago para el lunes?',
  'Me pueden regalar una proroga por 5 días por favor, me pagan después','Necesito hasta el 5 de enero para poder abonar',
  purposeRequest,'Para una prórroga','Hola, para tramitar una prórroga, por favor','Quiero hacer una prórroga',
  'Es para hacer una prórroga','Vengo a solicitar una prórroga','Prórroga por favor','Me ayudas con una extensión',
  'Me podría ayudar con una prórroga','Necesito ayuda para solicitar una prórroga','Me comunico para realizar una prórroga',
  'Solicitar una prórroga','Me gustaría solicitar una prórroga','Me pueden ayudar con una prórroga',
  'Necesito gestionar una prórroga para pagar mi cuota','Para realizar una prórroga hasta el 6','Voy a pedir una prórroga por 2 días',
  typoRequest,subjunctiveRequest,installmentRequest,'Quisiera una próloga para pagar mi cuota',
  'Necesito que me den un plazo adicional para abonar la cuota','Les pido que me concedan una plazo para el pago de la cuota',
  'Por favor me den una prórroga de pago','Quisiera que nos otorguen una prórroga para pagar','Que me den un plazo para pagar el 12']
const negatives=['Pagué la cuota el 5','Voy a pagar la cuota el viernes','Me pagan el 5 y voy a pagar la cuota',
  'Ya me dieron una prórroga hasta el 5','Una prórroga que ya me dieron hasta el 5','Gracias por la prórroga hasta el 5',
  'No quiero una prórroga hasta el 5','Una prórroga hasta el 5 que ya me dieron','1980',
  'Ya me dieron una prórroga','Gracias por la prórroga','No quiero una prórroga','No necesito cambiar la fecha de pago para el 5',
  'Necesito saber cuándo vence mi cuota el 5','Quiero pagar el 5','Algún pago','Sí','CONFIRMAR PRÓRROGA','5',
  'No puedo pagar el viernes','Necesito un recibo de pago para el viernes','EXTENSIÓN FECHA DE PAGO 9 DÍAS',
  'Para realizar una prórroga, ¿qué documentos necesito?','¿Cuáles son las condiciones para realizar una prórroga?',
  '¿Cómo hago para solicitar una prórroga?', '¿Qué es una prórroga?', 'No quiero realizar una prórroga',
  'Ya realicé una prórroga','Necesito saber si aprobaron mi prórroga','Si el 6 me pagan',
  'No quiero una prologa para el pago de cuota','Ya me dieron una próloga para la cuota 36',
  '¿Qué es una próloga?','¿Cuáles son las condiciones de una prologa?','¿Cómo solicito una próloga?',
  'No quiero que me den un plazo para pagar la cuota','No es que me den un plazo para abonar',
  'Ya me dijeron que me den un plazo para pagar','Quiero saber el plazo de mi crédito',
  'Pagué la cuota #12','Cuota 36','Enero','12','Si el 6 me pagan','Quiero pagar la cuota 36','CONFIRMAR PRÓLOGA']

test('Sara routes date and hardship requests to the existing extension workflow without treating a date or yes as confirmation',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    await install(f)
    const classify=async text=>(await f.q(`SELECT movil_collections_live.natural_extension_request($1) AS extension,
      movil_collections_live.support_intent($1) AS intent,movil_collections_live.account_question_topic($1) AS topic,
      (SELECT action_kind FROM movil_collections_live.policy($1,NULL)) AS action`,[text]))[0]
    assert.equal((await classify(dateRequest)).extension,false)
    assert.equal((await classify(longRequest)).extension,false)
    assert.equal((await classify(nominalRequest)).extension,false)
    assert.equal((await classify(purposeRequest)).extension,false)
    assert.equal((await classify(typoRequest)).extension,false)
    const authority=async()=>(await f.q(`SELECT to_jsonb(p)-'prosrc' AS authority FROM pg_proc p
      WHERE p.oid=to_regprocedure('movil_collections_live.natural_extension_request(text)')`))[0].authority
    const prior=await authority(),counts=await f.protectedCounts()
    await f.q('BEGIN')
    try{
      await upgradeSaraExtensionRequestLanguage(f.db)
      await upgradeSaraExtensionRequestLanguage(f.db)
      const [{body,ddl}]=await f.q(`SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=to_regprocedure('movil_collections_live.natural_extension_request(text)')`)
      await f.q(ddl.replace(body,()=>saraExtensionRequestLanguageV1Body))
      assert.equal((await classify(nominalRequest)).extension,false)
      await upgradeSaraExtensionRequestLanguage(f.db)
      await f.q(ddl.replace(body,()=>saraExtensionRequestLanguageV2Body))
      assert.equal((await classify(nominalRequest)).extension,true)
      assert.equal((await classify(purposeRequest)).extension,false)
      await upgradeSaraExtensionRequestLanguage(f.db)
      await f.q(ddl.replace(body,()=>saraExtensionRequestLanguageV3Body))
      assert.equal((await classify(purposeRequest)).extension,true)
      assert.equal((await classify(typoRequest)).extension,false)
      assert.equal((await classify(subjunctiveRequest)).extension,false)
      await upgradeSaraExtensionRequestLanguage(f.db)
      await f.q('COMMIT')
    }catch(error){await f.q('ROLLBACK');throw error}
    await verifySaraExtensionRequestLanguage(f.db)
    assert.deepEqual(await authority(),prior)
    assert.deepEqual(await f.protectedCounts(),counts)
    for(const text of positives){
      const row=await classify(text)
      assert.equal(row.extension,true,text)
      assert.equal(row.intent,'balance',text)
      assert.equal(row.topic,null,text)
      assert.equal(row.action,'request-document',text)
    }
    for(const text of negatives)assert.equal((await classify(text)).extension,false,text)

    const prospective=await f.chat()
    const greetingId=await prospective.input('Hola'),greeting=await f.candidate(greetingId)
    assert.match(greeting.reply_text,/cédula/i)
    await f.send(greetingId,greeting.action_kind,greeting.reply_text)
    const purposeId=await prospective.input(purposeRequest),purposeCandidate=await f.candidate(purposeId)
    assert.equal(purposeCandidate.action_kind,'request-document')
    assert.match(purposeCandidate.reply_text,/cédula/i)
    assert.equal(await f.bundle(purposeId),null)

    const pending=await f.chat()
    for(const text of [typoRequest,subjunctiveRequest,installmentRequest]){
      const inbound=await pending.input(text),candidate=await f.candidate(inbound)
      assert.equal(candidate?.action_kind,'request-document',text)
      assert.match(candidate.reply_text,/cédula/i)
      assert.equal(await f.bundle(inbound),null)
      await f.send(inbound,candidate.action_kind,candidate.reply_text)
    }

    const primary=await f.chat(),alternate=await f.chat(),doc='9900000021'
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(993,'LAB-NATURAL-EXTENSION','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,
      [due,primary.contact.slice(2),doc])
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const request=async(chat,text)=>{
      const id=await chat.input(text),candidate=await f.candidate(id)
      assert.equal(candidate.action_kind,'request-document')
      assert.equal(await f.bundle(id),null)
      await f.send(id,'request-document',candidate.reply_text)
      return chat.input(doc)
    }
    await renew()
    const id=await request(primary,dateRequest),row=await f.candidate(id),bundle=await f.bundle(id)
    assert.equal(row.action_kind,'balance')
    assert.equal(bundle.intent,'balance')
    assert.equal(bundle.supportTopic,undefined)
    assert.deepEqual(bundle.credits.map(c=>c.id),[993])
    assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)

    const alternateId=await request(alternate,nominalRequest)
    assert.equal(await f.bundle(alternateId),null)
    assert.equal(await f.advance(alternateId),'offer')
    const offer=await f.send(alternateId,'clarification',birthYearCopy.offer)
    const click=await alternate.input('VALIDAR IDENTIDAD',offer)
    assert.equal(await f.advance(click),'ask-year')
    const prompt=await f.send(click,'clarification',readSessionPrompt)
    const year=await alternate.input('1980',prompt)
    assert.equal(await f.advance(year),'verified')
    const verified=await f.bundle(year)
    assert.equal(verified.holderYearExtension,true)
    assert.equal(verified.supportTopic,undefined)
    assert.deepEqual(verified.credits.map(c=>c.id),[993])
    assert.equal((await f.candidate(year)).action_kind,'balance')
  }finally{await f.db.close()}
})

test('requested fifth day cannot override two-day eligibility or confirmation',()=>{
  const now=new Date('2027-01-02T16:00:00Z')
  const credit={montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2027-01-02',abonos:[],estado:'ACTIVO',pazYSalvoEmitidoAt:null}
  const financial={version:1,blockedReason:null,credits:[{id:993,state:'AL_DIA',extension:{...extensionEligibility(credit,null,now),compliance:{phase:'NONE'}}}]}
  const choices=saraExtensionOptions(financial,993,now)
  assert.deepEqual(choices.map(c=>c.expiresOn),['2027-01-03','2027-01-04'])
  const offer=saraExtensionOffer(1,'LAB-NATURAL-EXTENSION','2027-01-02',choices)
  assert.deepEqual(saraExtensionLabels(offer),['PRÓRROGA 1 DÍA','PRÓRROGA 2 DÍAS'])
  assert.deepEqual(saraExtensionLabels(saraExtensionCommitment(1,'LAB-NATURAL-EXTENSION',choices[1])),['CONFIRMAR PRÓRROGA'])
  assert.equal(validateSaraExtension(financial,{version:1,creditId:993,days:3,installmentNumber:1,installmentDueDate:'2027-01-02',
    promiseAmount:100000,promiseDate:'2027-01-05',reason:'Prueba interna',observation:'Solo laboratorio',requestId:randomUUID()},now),null)
  assert.deepEqual(saraExtensionOptions({...financial,credits:[{...financial.credits[0],extension:{...financial.credits[0].extension,canGrant:false}}]},993,now),[])
})
