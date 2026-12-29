import {readFile} from 'node:fs/promises'
import {menu as oldUnverifiedMenu,recovery as oldUnverifiedRecovery} from './sara-public-info.mjs'

const live='movil_collections_live'
const policySignature=live+'.policy(text,jsonb)'
const supportSignature=live+'.support_intent(text)'
const extensionSignature=live+'.natural_extension_request(text)'
const salesSignature=live+'.sofia_commercial_reply(text,text,text,uuid,text)'
const candidateSignature=live+'.candidate(text,text,text,uuid,uuid)'
const reserveSignature=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const startSignature=live+'.start_send(text,text,text,uuid,uuid)'
const catalogPath=new URL('../../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url)
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const unconfirmedCredit='No pude confirmar un crédito de FINSER PAY con la cédula que compartiste. ¿Puedes revisar el número o decirme con qué entidad tienes tu financiación?'
const expectedCopy={
  contactNeiva:'¡Claro! Te ayudo con el vendedor de Neiva. ¿Buscas comprar un equipo o contactar al vendedor que ya te atendió?',
  contactSeller:'¡Claro! Te ayudo con el contacto del vendedor. ¿Buscas comprar un equipo o contactar al vendedor que ya te atendió?',
  contactCity:'¡Claro! Te ayudo con el contacto de ventas. ¿En qué ciudad estás?',
  contactPriorSeller:'Entiendo. ¿Recuerdas el nombre del vendedor o el punto de venta donde te atendieron? Así podemos ubicar el contacto correcto.',
}
const morning='buen(os)? dias?'
const afternoon='buenas tardes'
const evening='buenas noches'
const timeGreeting='('+morning+'|'+afternoon+'|'+evening+')'
const wellness='(como esta(s)?|como le va|como va(s)?|que tal|que mas|todo bien)'
const salutation='(hola|buenas|'+timeGreeting+')'
// Match entire social turns, never just a greeting prefix on a credit query.
// Existing bare greetings retain their approved daily-learning variants.
const greetingPattern='^('+salutation+'( (sara|diana|sofia|finser pay))?( '+timeGreeting+')?( '+wellness+')?( '+timeGreeting+')?|'+wellness+'( (sara|diana|sofia|finser pay))?( '+timeGreeting+')?)$'
const compoundGreeting="message ~ "+quote(greetingPattern)+" AND message NOT IN ('hola','buenas','buenos dias','buenas tardes','buenas noches','que tal')"
const contains=regex=>"message ~ "+quote('(^| )'+regex+'( |$)')
const greetingCopy="(CASE WHEN "+contains(morning)+" THEN '¡Buenos días!' WHEN "+contains(afternoon)+" THEN '¡Buenas tardes!' WHEN "+contains(evening)+" THEN '¡Buenas noches!' ELSE '¡Hola!' END) || CASE WHEN "+contains(wellness)+" THEN ' 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?' ELSE ' 😊 ¿En qué puedo ayudarte hoy?' END"
const oldGreetingKind="WHEN message IN ('hola','buenas','buenos dias','buenas tardes','buenas noches','que tal') THEN 'greeting'"
const oldGreetingCopy="WHEN message='buenos dias' THEN '¡Buenos días! Cuéntame, ¿qué necesitas revisar de tu crédito?'"
const policyChanges=[
  [oldGreetingKind,"WHEN "+compoundGreeting+" THEN 'greeting'\n   "+oldGreetingKind],
  [oldGreetingCopy,"WHEN "+compoundGreeting+" THEN "+greetingCopy+"\n   "+oldGreetingCopy],
]
// Native Meta list titles are persisted as the same text a customer can
// type. Route the three credit-specific titles through the ordinary identity
// and account engines. The two public payment titles are already recognized.
const supportMarker='SELECT CASE WHEN message~'
const supportChanges=[[supportMarker,"SELECT CASE WHEN message IN ('liquidar deuda','extension fecha de pago') THEN 'balance' WHEN message='copia de recibo' THEN 'receipt' WHEN message~"]]
const extensionMarker='SELECT phrase ~ '
const extensionChanges=[[extensionMarker,"SELECT phrase='extension fecha de pago' OR phrase ~ "]]

const askContact='((necesito|quiero|quisiera|busco|solicito|(me )?(puede(n|s)?|podria(n|s)?) (dar(me)?|pasar(me)?|enviar(me)?|compartir(me)?|brindar(me)?)|dame|pasame|enviame|comparteme) )?((el|un) )?(contacto|numero( de contacto)?|telefono|whatsapp)( (del|de la|de los|de un(a)?|de))? (vendedor(a)?|asesor(a)? comercial|tienda( fisica)?|equipo comercial|ventas)'
const location='[[:alpha:]]{2,25}( [[:alpha:]]{2,25}){0,3}'
const contactGuard="contact_phrase !~ '(^| )(cuota(s)?|abono(s)?|pago(s)?|pagar|credito|deuda|mora|prorroga|garantia|repar[a-z]*|bloque[a-z]*|desbloque[a-z]*|asesor humano|no quiero)( |$)'"
const contactContextCity='^(en |de |soy de |estoy en )?'
const knownCities='(bogota|medellin|cali|barranquilla|cartagena|bucaramanga|ibague|pereira|manizales|santa marta|villavicencio|cucuta|armenia|pasto|popayan|monteria|valledupar|sincelejo|tunja|pitalito|garzon|la plata)'
const priorPurchase='^((quiero|quisiera|necesito|busco) )?(comprar|comprar (un )?(celular|equipo|telefono)|una compra nueva|compra nueva|equipo nuevo|un equipo nuevo)$'
const priorSeller='^((quiero|quisiera|necesito|prefiero) )?((contactar|hablar con) (el |al |la )?(vendedor(a)? (que )?(ya )?me atendio|mi vendedor(a)?)|(el |al |la )?(vendedor(a)? que ya me atendio|que me atendio)|ya me atendieron|ya compre|compra anterior|compra que ya hice)$'
export function salesChanges(copy){
  const declaration='menu_family text;selected_label text;'
  const early=" device:='"
  const contextual=" IF FOUND AND starts_with(prior.text,'Precios base de FINSER PAY para iPhone ') THEN"
  return [
    [declaration,declaration+'contact_phrase text;'],
    [early,` contact_phrase:=trim(regexp_replace(msg,${quote('^(('+salutation+'|'+wellness+'|sara|sofia) )+')} ,''));
 IF ${contactGuard} THEN
   IF contact_phrase ~ ${quote('^'+askContact+' (de|en) neiva$')} THEN RETURN ${quote(copy.contactNeiva)}; END IF;
   IF contact_phrase ~ ${quote('^'+askContact+' (de|en) '+location+'$')} THEN RETURN ${quote(copy.contactSeller)}; END IF;
   IF contact_phrase ~ ${quote('^'+askContact+'$')} THEN RETURN ${quote(copy.contactCity)}; END IF;
 END IF;
${early}`],
    [contextual,` IF FOUND AND prior.text=${quote(copy.contactCity)} AND ${contactGuard} THEN
   IF msg ~ ${quote(contactContextCity+'neiva$')} THEN RETURN ${quote(copy.contactNeiva)}; END IF;
   IF msg ~ ${quote(contactContextCity+knownCities+'$')} OR msg ~ ${quote('^(en |de |soy de |estoy en )'+location+'$')} THEN
     RETURN ${quote(copy.contactSeller)};
   END IF;
 END IF;
 IF FOUND AND prior.text IN (${quote(copy.contactNeiva)},${quote(copy.contactSeller)}) AND ${contactGuard} THEN
   IF msg ~ ${quote(priorPurchase)} THEN RETURN ${quote(copy.askModel)}; END IF;
   IF msg ~ ${quote(priorSeller)} THEN RETURN ${quote(copy.contactPriorSeller)}; END IF;
 END IF;
${contextual}`],
  ]
}

const normalize=body=>body.replaceAll('\r\n','\n')
function replaceOnce(text,old,next){
  if(text.split(old).length!==2)throw Error('Unexpected natural conversation function baseline')
  return text.replace(old,()=>next)
}
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,
    p.prorows::int AS estimate,p.procost::int AS cost,p.proowner::text AS owner,
    p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,p.proconfig::text AS config,
    p.proretset AS set_returning,l.lanname AS language,p.proargnames::text AS args,p.proargmodes::text AS modes,
    pg_get_function_result(p.oid) AS result,p.proisstrict AS strict,p.proparallel AS parallel,p.proleakproof AS leakproof
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=$1::regprocedure`,[signature])
  if(rows.length!==1)throw Error('Missing natural conversation function')
  const {body,ddl,...authority}=rows[0]
  return {body:normalize(body),ddl:normalize(ddl),authority}
}
function assertShape(def,estimate,language,volatility,definer){
  const authority=def.authority
  if(authority.estimate!==estimate||authority.language!==language||authority.volatility!==volatility||
    authority.definer!==definer||authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected natural conversation function authority')
}
async function installChanges(db,signature,original,changes){
  const already=changes.map(([,next,count=1])=>original.body.split(next).length===count+1)
  if(already.some(Boolean)&&!already.every(Boolean))throw Error('Partial natural conversation installation')
  let body=original.body
  if(!already.every(Boolean)){
    for(const [old,next,count=1] of changes){
      if(body.split(old).length!==count+1)throw Error('Unexpected natural conversation function baseline')
      body=body.replaceAll(old,()=>next)
    }
    await db.query(replaceOnce(original.ddl,original.body,body))
  }
  const after=await definition(db,signature)
  if(after.body!==body||JSON.stringify(after.authority)!==JSON.stringify(original.authority))throw Error('Natural conversation authority verification failed')
}

function recoveryChanges(row,kind,digest,copy){
  // The existing recovery exception is available only from a financial
  // candidate with an unattested source and no digest. Keep that exact gate.
  const old=row+".action_kind='balance' AND "+kind+"='clarification' AND "+digest+" IS NULL AND "+copy+'='+quote(oldUnverifiedRecovery)
  return [[old,old.replace(quote(oldUnverifiedRecovery),()=>quote(unconfirmedCredit)),2]]
}

/** Owner-transaction upgrade after cc105b3: exact predicate/copy additions,
 * the unauthenticated recovery text is neutral; no privilege or planner changes. */
export async function installSaraNaturalConversation(db){
  const copy=JSON.parse(await readFile(catalogPath,'utf8'))
  for(const [key,value] of Object.entries(expectedCopy))if(copy[key]!==value)throw Error('Unexpected commercial contact copy')
  if(typeof copy.askModel!=='string'||!copy.askModel)throw Error('Missing approved model question')
  const protectedSignatures=[
    [live+'.authorized(text,text,text)',1],
    [live+'.observe(text,text,text)',20],
  ]
  const protectedBefore=[]
  for(const [signature,estimate] of protectedSignatures){
    const before=await definition(db,signature)
    assertShape(before,estimate,'sql','s',true)
    protectedBefore.push(before)
  }
  const policy=await definition(db,policySignature)
  assertShape(policy,1,'sql','i',false)
  const support=await definition(db,supportSignature)
  assertShape(support,0,'sql','i',false)
  const extension=await definition(db,extensionSignature)
  assertShape(extension,0,'sql','i',false)
  const sales=await definition(db,salesSignature)
  assertShape(sales,0,'plpgsql','s',true)
  const candidate=await definition(db,candidateSignature)
  assertShape(candidate,1,'sql','s',true)
  const reserve=await definition(db,reserveSignature)
  assertShape(reserve,1000,'plpgsql','v',true)
  const start=await definition(db,startSignature)
  assertShape(start,0,'plpgsql','v',true)
  await installChanges(db,policySignature,policy,policyChanges)
  await installChanges(db,supportSignature,support,supportChanges)
  await installChanges(db,extensionSignature,extension,extensionChanges)
  await installChanges(db,salesSignature,sales,salesChanges(copy))
  await installChanges(db,candidateSignature,candidate,[[quote(oldUnverifiedMenu),quote(unconfirmedCredit)]])
  await installChanges(db,reserveSignature,reserve,recoveryChanges('row','expected_kind','expected_source_digest','expected_reply'))
  await installChanges(db,startSignature,start,recoveryChanges('current_row','t.action_kind','t.source_digest','o.text'))
  for(const [n,[signature]] of protectedSignatures.entries()){
    const after=await definition(db,signature)
    const before=protectedBefore[n]
    if(after.body!==before.body||JSON.stringify(after.authority)!==JSON.stringify(before.authority))throw Error('Natural conversation altered protected routing')
  }
}
