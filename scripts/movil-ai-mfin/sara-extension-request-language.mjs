import {saraNaturalExtensionLegacyBody} from './sara-natural-language.mjs'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const live='movil_collections_live'
const signature=live+'.natural_extension_request(text)'
const topicSignature=live+'.account_question_topic(text)'
export const saraExtensionTopicGuard=`SELECT CASE WHEN ${live}.natural_extension_request(raw) THEN NULL WHEN `
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const words=pattern=>`phrase ~ ${quote('(^| )(?:'+pattern+')( |$)')}`

// Route a request to the existing eligibility/offer flow. Neither the
// proposed date nor a duration in free text is an extension confirmation.
const courtesy='(?:(?:por favor|porfavor|porfa) )?'
const extension='(?:prorroga|proroga|porroga|poroga|plazo(?: adicional)?|extension(?: de (?:la )?fecha de pago)?)'
const want='(?:necesit(?:o|aba|aria|amos|abamos)|quisier(?:a|amos)|quiero|queria|solicito|solicitaba|deseo|requiero)'
const give='(?:me|nos) (?:(?:puede[n]?|puedes|podria[n]?|podrias|podran|puedan|quisieran) )?(?:dar|dari[a-z]*|dan|da|regalar|regalan|regala|conceder|conceden|concede|brindar|brindan|otorgar|otorgan|ampliar|extender)'
const askExtension=words(`(?:${want} |${give} |(?:dame|deme|denme|regalame|regaleme|concedame) )${courtesy}(?:una? |la |el |otra |un poco de )?${extension}`)
const date='(?:(?:el |la |los |las )?(?:dia )?(?:0?[1-9]|[12][0-9]|3[01]|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieciseis|diecisiete|dieciocho|diecinueve|veinte|veintiuno|veintidos|veintitres|veinticuatro|veinticinco|veintiseis|veintisiete|veintiocho|veintinueve|treinta(?: y uno)?|lunes|martes|miercoles|jueves|viernes|sabado|domingo)|(?:pasado )?ma[nñ]ana|fin(?:al)? de mes|quincena|la proxima semana)'
const untilDate=words('hasta '+date)
const requestedDate=words('(?:hasta |para |el dia |el )'+date)
const pay=words('pagar(?:la|lo|las|los)?|abon(?:ar|arlo|arla)|cuotas?|vencimiento|fecha de pago')
const paymentDue=words('me toca|nos toca|me corresponde|venc(?:e|ia|en)|tengo que pagar|fecha de (?:pago|vencimiento)|(?:cuota|pago) de (?:hoy|ma[nñ]ana)|pagar (?:hoy|ma[nñ]ana)')
const timeRequest=words(`${want}|(?:me|nos) (?:(?:puede[n]?|puedes|podria[n]?|podrias) )?(?:esperar|esperan|espera|aguantar|aguantan|dar|dan|da|dejan|dejar|permitir|permiten)|puedo|podria|podriamos|podemos|seria posible|es posible|habria posibilidad`)
const forwardDate=words('(?:puedo|podria|podremos|podemos|podriamos|me (?:dejan|deja|permiten|permite|pueden dejar|puede dejar|pueden permitir|puede permitir)|seria posible|es posible) (?:pagar|abonar)')
const negativeForward=words('no (?:puedo|podria|podremos|podemos|podriamos) (?:pagar|abonar)')
const wantPayDate=words(`${want} (?:poder )?(?:pagar|abonar)`)
const delay=words('(?:aplazar|posponer|reprogramar|mover|correr|extender|cambiar|ampliar|pasar) (?:me |nos )?(?:(?:la |el |mi |mis |las )?(?:fecha(?: de (?:pago|vencimiento))?|dia de pago|cuotas?|pago|vencimiento))')
const inability=words('no (?:puedo|alcanzo|tengo dinero|tengo plata|tengo como|tengo con que|me alcanza|voy a poder|logro)|no me han pagado')
const payday=words('me pagan|nos pagan|me consignan|me desembolsan|recibo (?:la |mi )?(?:quincena|nomina|salario|pension)')
const duration=words('(?:un(?:o)?|una|dos|tres|cuatro|cinco|seis|siete|[0-9]{1,2}) dias? (?:mas|adicionales|de plazo|para pagar)')
const denied=words(`no (?:necesito|quiero|solicito|pido|requiero|deseo) (?:una? |la |el )?${extension}|no (?:me|nos) (?:den|de|concedan|otorguen) (?:una? |la |el )?${extension}|no (?:quiero|necesito|deseo) (?:aplazar|posponer|mover|correr|extender|cambiar|reprogramar) (?:la |el |mi )?(?:fecha de pago|cuota|pago|vencimiento)`)
const explicitExtension=words('prorroga|proroga|porroga|poroga|extension de (?:la )?fecha de pago')

// WhatsApp users often answer with a noun phrase rather than a request verb.
// Require an explicit extension (or a payment postponement), an actual date,
// and a bounded request-shaped phrase. Past grants and payment notices do not
// qualify. The date here is context for the offer, never a confirmation.
const paymentWait='(?:una? )?(?:espera|plazo|aplazamiento) (?:de|para) (?:(?:mi |el |la )?pago|pagar(?: mi cuota)?)'
const nominalExtension='(?:una? |otra |la )?(?:prorroga|proroga|porroga|poroga|extension de (?:la )?fecha de pago)'
const explanation=`(?:(?:osea|o sea|es decir) )?${paymentWait}`
const nominalRequest=quote(`^${courtesy}(?:${nominalExtension}(?: ${explanation}| para pagar(?: mi cuota)?)?|${paymentWait}) hasta ${date}(?: de [[:alpha:]]{3,12})?$`)
const nominalDateRequest=`length(phrase) BETWEEN 5 AND 1024 AND NOT (${denied}) AND phrase ~ ${nominalRequest}`

// The purpose of a new conversation is often stated without a first-person
// request: “para realizar una prórroga”. Route bounded verb/purpose phrases
// to eligibility, while leaving explanations, past grants and cancellations
// outside the request classifier. Text here never confirms a commitment.
const extensionVerb='(?:realizar|hacer|solicitar|pedir|tramitar|gestionar|obtener|programar)'
const requestPrefix=`(?:para |(?:es|era|me comunico|estoy escribiendo) para |${want} |${want} ayuda para |me gustaria |puedo |voy a |vengo a |(?:me|nos) (?:pueden?|podrian?|puedes|podrias) ayudar a |(?:me|nos) ayudan? a )?`
const directPurpose=`(?:${requestPrefix}${extensionVerb} |(?:(?:es|era) )?para |(?:me|nos) (?:puedes?|pueden|podrias?|podrian|ayudas?|ayudan) (?:ayudar )?con )`
const purposeExtension='(?:una? |otra |la )?(?:prorroga|proroga|porroga|poroga|extension(?: de (?:la )?fecha de pago)?|plazo adicional)'
const purposeRequest=quote(`^${courtesy}${directPurpose}${courtesy}${purposeExtension}(?:(?: (?:de|por) (?:un|uno|dos|tres|cuatro|cinco|seis|siete|[0-9]{1,2}) dias?)|(?: hasta ${date}(?: de [[:alpha:]]{3,12})?)|(?: para (?:pagar(?: (?:mi|la) cuota)?|mi cuota)))?$`)
const directPurposeRequest=`length(phrase) BETWEEN 5 AND 1024 AND NOT (${denied}) AND phrase ~ ${purposeRequest}`

const dateRequest=`CASE WHEN length(phrase) BETWEEN 5 AND 1024 AND NOT (${denied}) THEN
      ((${askExtension} AND (${explicitExtension} OR ${pay})) OR (${pay} AND (
        (${untilDate} AND (${timeRequest} OR ${inability})) OR
        (${requestedDate} AND ((${forwardDate} AND NOT (${negativeForward})) OR ${delay} OR (${wantPayDate} AND ${paymentDue}))) OR
        (${payday} AND ${inability} AND ${paymentDue}) OR
        (${duration} AND (${timeRequest} OR ${delay}))
      ))) ELSE false END`

const previousBody=saraNaturalExtensionLegacyBody.replace('SELECT phrase ~ ',"SELECT phrase='extension fecha de pago' OR phrase ~ ")
export const saraExtensionRequestLanguageV1Body=previousBody.replace('\n    FROM (SELECT',`\n      OR (${dateRequest})\n    FROM (SELECT`)
export const saraExtensionRequestLanguageV2Body=saraExtensionRequestLanguageV1Body.replace('\n    FROM (SELECT',()=>`\n      OR (${nominalDateRequest})\n    FROM (SELECT`)
export const saraExtensionRequestLanguageV3Body=saraExtensionRequestLanguageV2Body.replace('\n    FROM (SELECT',()=>`\n      OR (${directPurposeRequest})\n    FROM (SELECT`)

// Normalize only complete, known spelling variants of the extension noun.
// The existing request, past-payment and refusal guards then share the same
// vocabulary. This is a classifier for a request, never a commitment or day.
const extensionSpelling='(^| )(?:proroga|porroga|poroga|prologa|prorogga)(?= |$)'
const subjunctiveVerb='(?:me|nos) (?:den|de|concedan|conceda|regalen|regale|otorguen|otorgue|brinden|brinde|amplien|amplie)'
const subjunctiveLead='(?:es que|quiero que|necesito que|quisiera que|deseo que|solicito que|pido que|les pido que|me gustaria que|ojala que)'
const subjunctiveRequest=`(${words(`${subjunctiveLead} ${subjunctiveVerb}`)} OR phrase~${quote(`^(?:(?:que|por favor) )?${subjunctiveVerb}( |$)`)})`
const subjunctivePlazo=words(`${subjunctiveVerb} (?:una? |el |la |otra )?(?:prorroga|plazo(?: adicional)?|extension(?: de (?:la )?fecha de pago)?) (?:para (?:pagar(?:la|lo|las|los)?|abonar|el pago(?: de)?|realizar (?:el |mi )?pago)|de pago)`)
const negativeSubjunctive=words(`no (?:(?:quiero|quisiera|necesito|deseo|solicito|pido|es) que|${subjunctiveVerb})`)
const subjunctivePaymentRequest=`length(phrase) BETWEEN 5 AND 1024 AND NOT (${denied}) AND NOT (${negativeSubjunctive}) AND ${subjunctiveRequest} AND (${subjunctivePlazo})`
const requestInformation=`^${courtesy}(?:(?:quiero|quisiera|necesito|me gustaria) (?:saber|conocer) )?(?:como (?:solicito|pido|tramito|realizo|obtengo|hago|consigo|gestiono|(?:(?:puedo|debo|hago para|se hace para|se debe|se puede|se) )?(?:solicitar|pedir|tramitar|realizar|obtener|gestionar|consigo|solicita|pide|tramita))|que (?:debo|tengo que|necesito) hacer para (?:solicitar|pedir|tramitar)|que necesito para (?:solicitar|pedir|tramitar)) (?:una? |la )?prorroga(?: |$)`
const currentBody=saraExtensionRequestLanguageV3Body.replace('SELECT phrase=',()=> 'SELECT (phrase=')
  .replace('\n    FROM (SELECT',()=>`\n      OR (${subjunctivePaymentRequest})) AND phrase !~ ${quote(requestInformation)}\n    FROM (SELECT regexp_replace(`)
  .replace(' AS phrase) request',()=>`,${quote(extensionSpelling)},${quote('\\1prorroga')},'g') AS phrase) request`)

const correctedCourtesyBody=currentBody
  .replace('FROM (SELECT regexp_replace(',()=> 'FROM (SELECT regexp_replace(regexp_replace(')
  .replace(' AS phrase) request',()=>`,${quote('(^| )nesecito(?= |$)')},${quote('\\1necesito')},'g') AS phrase) request`)

async function definition(db,name=signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority,
    p.proowner=current_user::regrole AS owner,l.lanname AS language,p.provolatile AS volatility,p.prosecdef AS definer,
    p.proconfig::text AS config,p.proretset AS set_returning,
    NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[name])
  if(rows.length!==1)throw Error('Missing Sara extension language helper')
  const row=rows[0]
  if(!row.owner||!row.private||row.language!=='sql'||row.volatility!=='i'||row.definer||row.set_returning||row.config!=='{search_path=pg_catalog}')
    throw Error('Unexpected Sara extension language authority')
  return row
}

export async function upgradeSaraExtensionRequestLanguage(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const before=await definition(db)
  if(before.body===currentBody||before.body===correctedCourtesyBody)return verifySaraExtensionRequestLanguage(db)
  if([saraExtensionRequestLanguageV1Body,saraExtensionRequestLanguageV2Body,saraExtensionRequestLanguageV3Body].includes(before.body)){
    if(before.ddl.split(before.body).length!==2)throw Error('Unexpected Sara extension language baseline')
    const topic=await definition(db,topicSignature)
    if(topic.body.split(saraExtensionTopicGuard).length!==2)throw Error('Sara extension topic precedence missing')
    await db.query(before.ddl.replace(before.body,()=>currentBody))
    const after=await definition(db)
    if(after.body!==currentBody||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
      throw Error('Sara extension language changed authority')
    return verifySaraExtensionRequestLanguage(db)
  }
  if(before.body!==previousBody||before.ddl.split(previousBody).length!==2)throw Error('Unexpected Sara extension language baseline')
  const topic=await definition(db,topicSignature)
  if(topic.body.split('SELECT CASE WHEN ').length!==2||topic.body.includes(saraExtensionTopicGuard)||
    topic.ddl.split(topic.body).length!==2||!topic.body.includes("THEN 'payment-history'")||!topic.body.includes("THEN 'payment-status'"))
    throw Error('Unexpected Sara account topic precedence baseline')
  const updatedTopic=topic.body.replace('SELECT CASE WHEN ',()=>saraExtensionTopicGuard)
  await db.query(before.ddl.replace(previousBody,()=>currentBody))
  await db.query(topic.ddl.replace(topic.body,()=>updatedTopic))
  const after=await definition(db)
  if(after.body!==currentBody||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
    throw Error('Sara extension language changed authority')
  const nextTopic=await definition(db,topicSignature)
  if(nextTopic.body!==updatedTopic||JSON.stringify(nextTopic.authority)!==JSON.stringify(topic.authority))
    throw Error('Sara account topic precedence changed authority')
  return verifySaraExtensionRequestLanguage(db)
}

export async function verifySaraExtensionRequestLanguage(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  if(![currentBody,correctedCourtesyBody].includes((await definition(db)).body))throw Error('Sara extension language migration missing')
  const topic=await definition(db,topicSignature)
  if(topic.body.split(saraExtensionTopicGuard).length!==2)throw Error('Sara extension topic precedence missing')
  const {rows:[result]}=await db.query(`SELECT ${live}.natural_extension_request($1) AS extension,
    ${live}.support_intent($1) AS intent,${live}.account_question_topic($1) AS topic,
    ${live}.natural_extension_request($2) AND ${live}.support_intent($2)='balance' AND ${live}.account_question_topic($2) IS NULL AS explicit,
    ${live}.natural_extension_request($3) AND ${live}.support_intent($3)='balance' AND ${live}.account_question_topic($3) IS NULL AS nominal,
    ${live}.natural_extension_request($4) AND ${live}.support_intent($4)='balance' AND ${live}.account_question_topic($4) IS NULL
      AND (SELECT action_kind FROM ${live}.policy($4,NULL))='request-document' AS purpose,
    ${live}.natural_extension_request($5) AND ${live}.support_intent($5)='balance' AND ${live}.account_question_topic($5) IS NULL
      AND (SELECT action_kind FROM ${live}.policy($5,NULL))='request-document' AS spelling,
    ${live}.natural_extension_request($6) AND ${live}.support_intent($6)='balance' AND ${live}.account_question_topic($6) IS NULL
      AND (SELECT action_kind FROM ${live}.policy($6,NULL))='request-document' AS subjunctive,
    NOT ${live}.natural_extension_request('¿Cuáles son las condiciones para realizar una prórroga?') AS faq,
    NOT ${live}.natural_extension_request('Pagué la cuota el 5') AS past_payment,
    NOT ${live}.natural_extension_request('CONFIRMAR PRÓRROGA') AS confirmation`,[
      'Sara es que necesitaba hasta el 5 para poder pagar la cuota del teléfono ya que me toca mañana y me pagan el 5',
      'Hola, hoy vence mi cuota si porfavor me dan una porroga, mis pagos se corrieron en mi trabajo',
      'Una prórroga ósea una espera de mi pago hasta el 5',
      'Para realizar una prórroga','Quiero una prologa para el pago de cuota del mes de enero',
      'Yo eso lo sé es que me den un plazo para pagar la cuota # 12'])
  if(result?.extension!==true||result.intent!=='balance'||result.topic!==null||!result.explicit||!result.nominal||!result.purpose||!result.spelling||!result.subjunctive||!result.faq||!result.past_payment||!result.confirmation)
    throw Error('Sara extension language routing mismatch')
  return true
}

export async function upgradeSaraExtensionCourtesySpelling(db){
 await verifySaraExtensionRequestLanguage(db)
 const before=await definition(db)
 if(before.body===correctedCourtesyBody)return verifySaraExtensionCourtesySpelling(db)
 if(before.body!==currentBody||before.ddl.split(before.body).length!==2)throw Error('Sara extension courtesy spelling baseline drift')
 await db.query(before.ddl.replace(before.body,()=>correctedCourtesyBody))
 const after=await definition(db)
 if(after.body!==correctedCourtesyBody||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
   throw Error('Sara extension courtesy spelling authority drift')
 return verifySaraExtensionCourtesySpelling(db)
}
export async function verifySaraExtensionCourtesySpelling(db){
 await verifySaraExtensionRequestLanguage(db)
 if((await definition(db)).body!==correctedCourtesyBody)throw Error('Sara extension courtesy spelling missing')
 const {rows:[check]}=await db.query(`SELECT ${live}.natural_extension_request('Nesecito una prologa') AS typo,
  ${live}.support_intent('Nesecito una prologa')='balance' AS intent,
  NOT ${live}.natural_extension_request('No nesecito una prologa') AS refusal`)
 if(!check||Object.values(check).some(value=>value!==true))throw Error('Sara extension courtesy spelling drift')
 return true
}
