import {createHash} from 'node:crypto'

const live='movil_collections_live',identity='movil_collections_identity'
const candidate=live+'.candidate(text,text,text,uuid,uuid)',native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const support=live+'.support_intent(text)',topic=live+'.account_question_topic(text)',document=identity+'.sara_document_text(text)'
const prompted=identity+'.sara_prompted_document(text,text,text,uuid)',bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const birthDocument=identity+'.birth_document_context(text,text,text,uuid)',birthActive=identity+'.birth_active_context(text,text,text,uuid)'
const context=identity+'.sara_payoff_context',request=identity+'.sara_payoff_request_text'
const privateRoles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const quote=value=>"'"+value.replaceAll("'","''")+"'",hash=value=>createHash('sha256').update(value).digest('hex')

export const saraPayoffGuidance=Object.freeze({
  request:'Claro, te ayudo a revisar el valor para cancelar la deuda. Compárteme el número de cédula del titular del crédito.',
  device:'Gracias por compartir el IMEI. Para revisar la liquidación necesito la cédula del titular.',
  followUp:'Con gusto, te ayudo a encontrar la solución. Estoy pendiente de la cédula del titular para revisar la liquidación.',
  secondDevice:'Recibí el segundo IMEI. Con la cédula del titular revisamos los créditos y el valor para liquidarlos.',
})
const followCopies=[saraPayoffGuidance.device,saraPayoffGuidance.followUp,saraPayoffGuidance.secondDevice].map(quote).join(',')
const deviceCopies=[saraPayoffGuidance.device,saraPayoffGuidance.secondDevice].map(quote).join(',')
const birthCopies=['Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.','Escribe tu año de nacimiento con cuatro dígitos para continuar.','No pude validar tu acceso. Revisa el año e inténtalo nuevamente.','No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.'].map(quote).join(',')

// Match affirmative questions about settling the full debt, excluding sales,
// single installments, negative requests or payment promises.
const direct='^((hola|buenos dias|buenas tardes|buenas noches|buenas) (sara |diana )?)?(entonces )?((como (puedo|podemos|podria|podriamos|hago( para)?|hacemos( para)?|se puede)|que (debo|debemos|tengo que|tenemos que) hacer para) (cancelar|liquidar) (la|mi|el|nuestro|nuestra) (deuda|credito)( pendiente| total| por completo| completa| hoy)?|(como (puedo|podemos|podria|podriamos|hago( para)?|hacemos( para)?|se puede)|que (debo|debemos|tengo que|tenemos que) hacer para) pagar (todo (el|mi) credito|toda (la|mi) deuda|(el|mi) credito (completo|por completo)|(la|mi) deuda (completa|total|por completo)))( por favor| porfa| gracias)?$'
const followPattern='^(entonces )?((amiga|amigo|sara|diana) )?(me (avisas|avisa|puedes avisar|puede avisar|podrias avisar) )?(que solucion (puedes|puede|podrias|podria) darme|que solucion me (puedes|puede|podrias|podria) dar|como (lo|la) podemos (resolver|solucionar)|como podemos seguir|que hacemos|que podemos hacer|como seguimos)( por favor| porfa| gracias)?$'
const normalized=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const explicitImei=raw=>`(length(${raw})<=160 AND ${raw} ~* '(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' AND ${raw} ~ '(^|[^0-9])[0-9]{15}([^0-9]|$)')`
const bareImei=raw=>`trim(${raw})~'^[0-9]{15}$'`
const secondImei=raw=>`(${normalized(raw)} ~ '(^| )(2 imei|segundo imei|imei (2|segundo))( |$)')`
const follow=raw=>`(${normalized(raw)} ~ ${quote(followPattern)} OR trim(${raw}) IN ('?','¿','??'))`
const directPayoff=raw=>`coalesce(${live}.support_intent(${raw})='balance' AND ${live}.account_question_topic(${raw})='payoff',false)`

// A naked 15-digit number is another reference only when immediately following
// a labeled IMEI in an unanswered burst; a document reply remains a document.
const bareInBurst=alias=>`(${bareImei(alias+'.text')} AND EXISTS(SELECT FROM public."AttentionMessage" previous
 WHERE previous.id=(SELECT p.id FROM public."AttentionMessage" p WHERE p."conversationId"=${alias}."conversationId" AND p.direction='inbound'
   AND (p."sentAt",p.id)<(${alias}."sentAt",${alias}.id) ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1)
 AND ${explicitImei('previous.text')}
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" answer WHERE answer."conversationId"=${alias}."conversationId" AND answer.direction='outbound'
   AND (answer."sentAt",answer.id)>(previous."sentAt",previous.id) AND (answer."sentAt",answer.id)<(${alias}."sentAt",${alias}.id))))`
const signed=alias=>`${alias}."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND ${alias}."externalId"='meta:'||${alias}."metaWamid" AND (${alias}.attachment IS NULL OR ${alias}.attachment='null'::jsonb)`

const legacyContextBody=`
 WITH bound AS (
   SELECT m.*,a.phone_number_id,a.waba_id,b."contactId" AS contact
   FROM ${live}.authorized(s,rev,proof) a JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound'
      AND m."metaPhoneNumberId"=a.phone_number_id AND ${signed('m')}
   JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
   JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
   WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
      AND b."contactId"~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=b."contactId"
      AND (${directPayoff('m.text')} OR ${explicitImei('m.text')} OR ${bareImei('m.text')} OR ${follow('m.text')})
      AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" conflict WHERE (conflict."conversationId"=c.id OR (conflict."phoneNumberId"=a.phone_number_id AND conflict."contactId"=b."contactId"))
         AND (conflict."conversationId"<>c.id OR conflict."phoneNumberId"<>a.phone_number_id OR conflict."wabaId"<>a.waba_id OR conflict."contactId"<>b."contactId"))
 ), anchor AS (
   SELECT p.* FROM bound m JOIN public."AttentionMessage" p ON p."conversationId"=m."conversationId" AND p.direction='inbound'
      AND p."metaPhoneNumberId"=m.phone_number_id AND ${signed('p')} AND (p."sentAt",p.id)<(m."sentAt",m.id)
      AND p."sentAt">=m."sentAt"-interval '10 minutes' AND ${directPayoff('p.text')}
   ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
 ), pending AS (
   SELECT m.* FROM bound m CROSS JOIN anchor p
   WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=m."conversationId"
      AND (n."sentAt",n.id)>(p."sentAt",p.id) AND (n."sentAt",n.id)<(m."sentAt",m.id)
      AND ((n.direction='inbound' AND NOT coalesce(n."metaPhoneNumberId"=m.phone_number_id AND ${signed('n')}
           AND (${explicitImei('n.text')} OR ${bareInBurst('n')} OR ${follow('n.text')}),false))
           OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
   AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=m."conversationId" AND h."createdAt" BETWEEN p."sentAt" AND m."sentAt"
      AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
   AND NOT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMessage" n ON n.id=t.inbound_id
      WHERE t.conversation_id=m."conversationId" AND (n."sentAt",n.id)>=(p."sentAt",p.id) AND (n."sentAt",n.id)<(m."sentAt",m.id)
      AND t.action_kind IN ('balance','document') AND t.source_digest IS NOT NULL)
 )
 SELECT ${quote(saraPayoffGuidance.request)} FROM bound m WHERE ${directPayoff('m.text')}
 UNION ALL
 SELECT CASE WHEN ${explicitImei('m.text')} AND ${secondImei('m.text')} AND EXISTS(SELECT FROM public."AttentionMessage" earlier CROSS JOIN anchor p
      WHERE earlier."conversationId"=m."conversationId" AND earlier.direction='inbound' AND (earlier."sentAt",earlier.id)>(p."sentAt",p.id)
         AND (earlier."sentAt",earlier.id)<(m."sentAt",m.id) AND ${explicitImei('earlier.text')}) THEN ${quote(saraPayoffGuidance.secondDevice)}
    WHEN ${explicitImei('m.text')} OR ${bareInBurst('m')} THEN ${quote(saraPayoffGuidance.device)}
    ELSE ${quote(saraPayoffGuidance.followUp)} END
 FROM pending m WHERE NOT ${directPayoff('m.text')} AND (${explicitImei('m.text')} OR ${bareInBurst('m')} OR ${follow('m.text')})
`
const legacyBindingGuard=`AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" conflict WHERE (conflict."conversationId"=c.id OR (conflict."phoneNumberId"=a.phone_number_id AND conflict."contactId"=b."contactId"))
         AND (conflict."conversationId"<>c.id OR conflict."phoneNumberId"<>a.phone_number_id OR conflict."wabaId"<>a.waba_id OR conflict."contactId"<>b."contactId"))`
// Meta's signed importer can retain a phone and a co-accredited BSUID for
// the same chat. Only that exact same-scope alias type is compatible with
// the existing canonical Colombian phone; neither alias grants credit access.
const bindingGuard=`AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" conflict WHERE conflict."conversationId"=c.id
         AND (conflict."phoneNumberId"<>a.phone_number_id OR conflict."wabaId"<>a.waba_id
           OR (conflict."contactId"<>b."contactId" AND conflict."contactId"!~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')))
      AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" own_alias JOIN public."AttentionMetaBinding" other_alias
         ON other_alias."phoneNumberId"=own_alias."phoneNumberId" AND other_alias."contactId"=own_alias."contactId"
         WHERE own_alias."conversationId"=c.id AND own_alias."phoneNumberId"=a.phone_number_id AND own_alias."wabaId"=a.waba_id
           AND other_alias."conversationId"<>c.id)`
const contextBody=exactly(legacyContextBody,legacyBindingGuard,bindingGuard)
// Only the exact delivered native document prompt can carry the topic into a
// later document turn. This helper provides no authorization or identifiers.
const requestBody=`
 SELECT 'Quiero liquidar deuda'
 FROM ${live}.authorized(s,rev,proof) a JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND ${signed('m')}
 JOIN ${live}.turn t ON t.inbound_id=m.id AND t.conversation_id=m."conversationId" AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=m."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
 WHERE t.action_kind='request-document' AND t.source_digest IS NULL AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
   AND o.status IN ('delivered','read') AND o."messageId" IS NOT NULL AND o."sendStartedAt" IS NOT NULL AND o.wamid~'^wamid\\.[A-Za-z0-9_+/=.-]+$'
   AND o.text IN (${followCopies}) AND o.text=${context}(s,rev,proof,inbound)
   AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=m."conversationId" AND b."contactId"=o."contactId" AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id)
`
const helperArgs='s text,rev text,proof text,inbound uuid'
const helpers=[[context,contextBody],[request,requestBody]]
const contextAt=id=>`${context}(s,rev,proof,${id})`
const requestAt=(text,id)=>`coalesce(${request}(s,rev,proof,${id}),${text})`
const noImei=id=>`coalesce(${contextAt(id)} NOT IN (${deviceCopies}),true)`

async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text owner,p.proacl::text acl,p.proconfig::text config,
    p.provolatile volatility,p.prosecdef definer,p.prorows estimate,p.procost cost,p.proretset retset,p.prorettype::text rettype,p.proargtypes::text args,p.proargnames::text argnames
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing Sara payoff migration baseline')
  const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
function exactly(body,before,after,count=1){
  if(body.split(before).length!==count+1)throw Error('Unexpected Sara payoff SQL baseline')
  return body.replaceAll(before,()=>after)
}
async function patch(db,signature,transform){
  const prior=await definition(db,signature),body=transform(prior.body)
  if(body===prior.body||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara payoff metadata')
  await db.query(exactly(prior.ddl,prior.body,body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara payoff authority changed')
  return {signature,prior,next}
}
// Typed menu labels lack a Meta list id. Classify the words at the same
// boundary as other account questions, preserving the original CRM message.
// Never treat these words as consent, payment confirmation or authentication.
const writtenPayoff='^((hola|buenas|buenos dias|buenas tardes|buenas noches) (sara )?)?((quiero|quisiera|deseo|necesito|voy a|como puedo|como hago para|cuanto (es |necesito |debo |debo pagar |tengo que pagar |me falta )?para) )?recoger (la |mi |toda la |toda mi )?deuda( pendiente| total| completa)?( hoy)?( por favor| porfa| gracias)?$'
const writtenLabel=column=>"translate("+column+",'ÁÉÍÓÚÜ','aeiouu')"
const typedAliases=[
  [support,"WHEN message IN ('liquidar deuda','extension fecha de pago')",
    "WHEN "+writtenLabel('message')+" ~ "+quote(writtenPayoff)+" OR message IN ('cuotas pendientes','historial de pagos') THEN 'balance' "+
    "WHEN "+writtenLabel('message')+" IN ('descargar ultimo recibo','descargar ultimo recibo de pago') THEN 'receipt' "],
  [topic,"WHEN msg~"+quote(direct)+" THEN 'payoff'",
    "WHEN "+writtenLabel('msg')+" ~ "+quote(writtenPayoff)+" THEN 'payoff' "+
    "WHEN msg='cuotas pendientes' THEN 'installment-count' WHEN msg='historial de pagos' THEN 'payment-history' "],
]

// Called inside the release transaction under the owner lock. Reject a
// partial upgrade and require both original immutable classifiers.
export async function upgradeSaraWrittenMenu(db){
  const states=[]
  for(const [signature,anchor,alias] of typedAliases){
    const {body,authority}=await definition(db,signature)
    if(authority.definer||authority.volatility!=='i'||authority.config!=='{search_path=pg_catalog}'||
      body.split(anchor).length!==2||!body.includes(direct))throw Error('Sara written menu baseline changed')
    const installed=body.includes(alias+anchor)
    if(body.split(writtenPayoff).length!==(installed?2:1))throw Error('Unexpected Sara written menu alias')
    states.push(installed)
  }
  if(states[0]!==states[1])throw Error('Partial Sara written menu upgrade')
  if(!states[0])for(const [signature,anchor,alias] of typedAliases)
    await patch(db,signature,body=>exactly(body,anchor,alias+anchor))
  const {rows}=await db.query(`SELECT bool_and(
    ${live}.support_intent(label) IS NOT DISTINCT FROM intent AND
    (kind IS NULL OR ${live}.account_question_topic(label) IS NOT DISTINCT FROM kind)
  ) AS ok FROM (VALUES ('RECOGER DEUDA','balance','payoff'),
     ('LIQUIDAR DEUDA','balance','payoff'),('CUOTAS PENDIENTES','balance','installment-count'),
     ('HISTORIAL DE PAGOS','balance','payment-history'),('DESCARGAR ÚLTIMO RECIBO','receipt',NULL)
  ) AS checks(label,intent,kind)`)
  if(rows[0]?.ok!==true)throw Error('Sara written menu routing mismatch')
  return true
}

// Sara invites the customer to "consultar tu crédito o revisar algún pago".
// Both direct answers need a topic before the existing identity challenge can
// bind the next message (the document) to that exact read request.
const reviewPrefix='^((hola|buenas|buenos dias|buenas tardes|buenas noches) (sara )?)?(por favor )?'
const readVerb='((quiero|quisiera|deseo|necesito|puedo|me puedes ayudar a|me ayudas a|como puedo) )?'
const reviewSuffix='( por favor| porfa| gracias)?$'
const paymentObject='((un|el|mi|algun|mi ultimo|el ultimo) )?(pago|abono)( de (mi |la )?cuota)?'
const reviewPayment=reviewPrefix+'('+readVerb+'(revisar|consultar|verificar|ver|revisa|revisame|verifica|verificame) ('+
  paymentObject+'|(mis |los )?(pagos|abonos))|(algun|mi|el|un) (pago|abono)|'+
  '(ya )?(aparece|figura|se refleja|se ve|se aplico|se registro|llego) '+paymentObject+
  '|(mi|el) (pago|abono) (ya )?(aparece|figura|se refleja|se ve|se aplico|se registro|llego))'+reviewSuffix
const reviewCredit=reviewPrefix+'('+readVerb+'(consultar|consulta|revisar|ver) (mi |el |tu )?credito|(mi|el) credito)'+reviewSuffix
const reviewAliases=typedAliases.map(([signature,,anchor])=>{
  const label=writtenLabel(signature===support?'message':'msg')
  const fragment="WHEN "+label+" ~ "+quote(reviewPayment)+" THEN "+quote(signature===support?'balance':'payment-history')+
    " WHEN "+label+" ~ "+quote(reviewCredit)+" THEN 'balance' "
  return [signature,anchor,fragment]
})

export async function upgradeSaraReviewQuestions(db){
  const states=[]
  for(const [signature,anchor,fragment] of reviewAliases){
    const {body,authority}=await definition(db,signature)
    if(authority.definer||authority.volatility!=='i'||authority.config!=='{search_path=pg_catalog}'||
      body.split(anchor).length!==2)throw Error('Sara review question baseline changed')
    const installed=body.includes(fragment+anchor)
    if([reviewPayment,reviewCredit].some(pattern=>body.split(pattern).length!==(installed?2:1)))
      throw Error('Unexpected Sara review alias')
    states.push(installed)
  }
  if(states[0]!==states[1])throw Error('Partial Sara review upgrade')
  if(!states[0])for(const [signature,anchor,fragment] of reviewAliases)
    await patch(db,signature,body=>exactly(body,anchor,fragment+anchor))
  const reviewRevised=(await definition(db,topic)).body.includes('/* sara_review_next_payment_v1 */')
  const reviewTopic=reviewRevised?'next-payment':'payment-history'
  const {rows}=await db.query(`SELECT bool_and(
    ${live}.support_intent(label) IS NOT DISTINCT FROM 'balance' AND
    ${live}.account_question_topic(label) IS NOT DISTINCT FROM expected AND
    ${identity}.birth_topic(label) IS NOT DISTINCT FROM expected
  ) AS ok FROM (VALUES ('Revisar pago','${reviewTopic}'), ('Revisar algún pago','${reviewTopic}'),
    ('Consultar credito','balance'), ('Consultar mi crédito','balance')) AS cases(label,expected)`)
  if(rows[0]?.ok!==true)throw Error('Sara review question routing mismatch')
  return true
}

export async function upgradeSaraPayoffContextBindings(db){
  const signature=context+'(text,text,text,uuid)'
  const prior=await definition(db,signature)
  if(!prior.authority.definer||prior.authority.volatility!=='s'||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Sara payoff helper metadata drift')
  if(prior.body===contextBody)return true
  if(prior.body!==legacyContextBody)throw Error('Unexpected Sara payoff binding baseline')
  await patch(db,signature,body=>exactly(body,legacyBindingGuard,bindingGuard))
  return true
}
async function state(db){
  return (await db.query(`SELECT to_regprocedure($1) IS NOT NULL AS voice,to_regclass('movil_audio.owner_retry_manifest') IS NOT NULL AS retry,to_regclass('movil_collections_model.dapta_attempt') IS NOT NULL AS dapta,to_regclass('${identity}.birth_manifest') IS NOT NULL AS birth,to_regprocedure($2) IS NOT NULL AS installed`,[native,context+'(text,text,text,uuid)'])).rows[0]
}
async function verifyContinuity(db,installed){
  if(installed.retry)await (await import('./voice-owner-retry.mjs')).verifyRetrySchema(db)
  else if(installed.voice)await (await import('./voice-collections-install.mjs')).verifyVoiceCollections(db,{access:'either'})
  if(installed.dapta){
    await (await import('./sara-economic-model.mjs')).verifySaraDaptaModel(db,{access:'active'})
    await (await import('./sara-commercial-routing.mjs')).verifySofiaDaptaContinuity(db)
  }
  if(installed.birth){
    const m=(await db.query(`SELECT active FROM ${identity}.birth_manifest WHERE singleton`)).rows[0]
    await (await import('./sara-birthyear-auth.mjs')).verifySaraBirthyearAuth(db,{access:m?.active?'active':'dormant'})
  }
}

export async function verifySaraPayoffContext(db){
  const installed=await state(db),target=installed.voice?native:candidate
  for(const [name,body] of helpers){
    const signature=name+'(text,text,text,uuid)',d=await definition(db,signature)
    if(d.body!==body||!d.authority.definer||d.authority.volatility!=='s'||d.authority.config!=='{search_path=pg_catalog}')throw Error('Sara payoff helper metadata drift')
    const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private FROM unnest($2::text[]) role`,[signature,privateRoles])
    if(acl?.private!==true)throw Error('Sara payoff helper permissions drift')
  }
  if(!(await definition(db,support)).body.includes(direct)||!(await definition(db,topic)).body.includes(direct)||!(await definition(db,target)).body.includes(contextAt('inbound'))||
      !(await definition(db,bundle)).body.includes(requestAt('earlier.text','earlier.id'))||!(await definition(db,prompted)).body.includes(requestAt('p.text','p.id')))throw Error('Sara payoff routing drift')
  await verifyContinuity(db,installed)
  return true
}

export async function installSaraPayoffContext(db){
  const installed=await state(db),target=installed.voice?native:candidate
  if(installed.installed)return verifySaraPayoffContext(db)
  await verifyContinuity(db,installed)
  for(const [name,body] of helpers){
    await db.query(`CREATE FUNCTION ${name}(${helperArgs}) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $payoff$${body}$payoff$`)
    await db.query(`REVOKE ALL ON FUNCTION ${name}(text,text,text,uuid) FROM PUBLIC,${privateRoles.join(',')}`)
  }
  await patch(db,support,body=>exactly(body,'SELECT CASE WHEN message IN',`SELECT CASE WHEN message~${quote(direct)} THEN 'balance' WHEN message IN`))
  await patch(db,topic,body=>exactly(body,'SELECT CASE ',`SELECT CASE WHEN msg~${quote(direct)} THEN 'payoff' `))
  await patch(db,document,body=>exactly(body,'SELECT CASE WHEN length(text)>160 THEN NULL',"SELECT CASE WHEN length(text)>160 OR text~*'(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' THEN NULL"))
  await patch(db,prompted,body=>exactly(body,'movil_collections_live.support_intent(p.text)',`${live}.support_intent(${requestAt('p.text','p.id')})`))
  const eligible=`payoff.copy IS NOT NULL AND (payoff.copy=${quote(saraPayoffGuidance.request)} AND base.action_kind='request-document' OR payoff.copy IN (${followCopies}) AND base.action_kind IN ('clarification','balance','request-document') AND base.reply_text NOT IN (${birthCopies}))`
  const nativeResult=await patch(db,target,body=>`SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
    CASE WHEN ${eligible} THEN 'request-document' ELSE base.action_kind END,
    CASE WHEN ${eligible} THEN payoff.copy ELSE base.reply_text END
    FROM (${body}) base LEFT JOIN LATERAL (SELECT CASE WHEN base.action_kind IN ('clarification','balance','request-document') THEN ${contextAt('inbound')} END AS copy OFFSET 0) payoff ON true`)
  const changed=[nativeResult,await patch(db,bundle,body=>{
    body=exactly(body,'movil_collections_live.support_intent(earlier.text)',`${live}.support_intent(${requestAt('earlier.text','earlier.id')})`)
    body=exactly(body,'earlier.text AS request_text',`${requestAt('earlier.text','earlier.id')} AS request_text`)
    return exactly(body,'AND (m.attachment IS NULL OR m.attachment=\'null\'::jsonb)',`AND ${noImei('inbound')} AND (m.attachment IS NULL OR m.attachment='null'::jsonb)`)
  })]
  if(installed.birth){
    changed.push(await patch(db,birthDocument,body=>{
      body=exactly(body,`${identity}.birth_topic(p.text)`,`${identity}.birth_topic(${requestAt('p.text','p.id')})`)
      body=exactly(body,`WHERE ${identity}.sara_document_text(a.text) IS NOT NULL`,`WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND ${noImei('inbound')}`)
      return exactly(body,`AND ${identity}.sara_document_text(m.text) IS NOT NULL AND t.action_kind='clarification'`,`AND ${identity}.sara_document_text(m.text) IS NOT NULL AND ${noImei('m.id')} AND t.action_kind='clarification'`)
    }))
    changed.push(await patch(db,birthActive,body=>exactly(body,'CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END',`CASE WHEN session.verified_inbound_id=inbound THEN ${requestAt('request.text','request.id')} ELSE a.text END`,2)))
    for(const change of changed){
      const {rows}=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
        WHERE singleton AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[change.signature,hash(change.next.body),hash(change.prior.body)])
      if(rows.length!==1)throw Error('Sara payoff birth-year manifest drift')
    }
  }
  if(installed.voice){
    const {rows}=await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',[hash(nativeResult.next.body),hash(nativeResult.prior.body)])
    if(rows.length!==1)throw Error('Sara payoff voice manifest drift')
    if(installed.retry){
      const result=await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$2 AND function_sha=$3 RETURNING signature',[hash(nativeResult.next.body),target,hash(nativeResult.prior.body)])
      if(result.rows.length!==1)throw Error('Sara payoff voice retry manifest drift')
    }
  }
  return verifySaraPayoffContext(db)
}
