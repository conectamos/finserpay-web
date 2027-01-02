import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {saraDaptaFirstPriorBody,verifySaraDaptaContext} from './sara-dapta-context.mjs'
import {saraPayInstallmentCandidateCopy} from './sara-pay-installment.mjs'
import {saraExtensionPendingFragment,saraPendingAnyDaptaBody,saraPendingDaptaBody} from './sara-extension-conversation-context.mjs'

const identity='movil_collections_identity',live='movil_collections_live',model='movil_collections_model'
const worker='movil_collections_live_worker'
const privateRoles=['PUBLIC',worker,'movil_collections_identity_reader','movil_collections_control_writer']
const args='(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const document=identity+'.birth_document_context'+args,active=identity+'.birth_active_context'+args
const prompted=identity+'.sara_prompted_document'+args
const prior=identity+'.sara_dapta_context_request_text'+args
const effective=identity+'.sara_dapta_effective_request'
const materialized=identity+'.sara_dapta_first_prior_request'
const pendingAny=identity+'.sara_dapta_pending_document'
const decision=id=>model+'.dialogue_intent(s,rev,proof,'+id+')'
const request=id=>effective+'(s,rev,proof,'+id+')'
const priorRequest=id=>materialized+'(s,rev,proof,'+id+')'
const pendingDocument=identity+'.sara_pending_extension_document'
const pendingProjection=(id,raw,other)=>`CASE WHEN ${saraExtensionPendingFragment(raw)}
   THEN CASE WHEN EXISTS(SELECT FROM ${pendingDocument}(s,rev,proof,${id})) THEN ${raw} ELSE ${other} END
   ELSE ${other} END`

const q=value=>"'"+value.replaceAll("'","''")+"'"
const hash=value=>createHash('sha256').update(value).digest('hex')
const topic=raw=>live+'.account_question_topic('+raw+')'
const support=raw=>live+'.support_intent('+raw+')'

// Map language interpretation to the existing native request grammar.
// Native raw data such as amounts and receipt count is kept only when the
// corresponding existing native recognizer agrees. It is never supplied
// by the model, nor may a model decision confirm or grant an operation.
const paymentTypes={
 'next-payment':['next-payment','¿Cuándo vence mi próxima cuota?'],
 'installment-count':['installment-count','Cuántas cuotas debo'],
 'pay-installment':['pay-installment','PAGAR CUOTA'],
 'credit-status':['status','Estado de mi crédito'],
 'credit-list':['credit-list','Mis créditos'],
 'financing-cost':['financing-cost','No entiendo por qué tanto interés'],
 payoff:['payoff','Quiero liquidar mi deuda'],
 'payment-history':['payment-history','Historial de pagos'],
 'payment-status':['payment-status','Validar el pago'],
}
const typedCases=Object.entries(paymentTypes).map(([intent,[nativeTopic,canonical]])=>
 `WHEN ${q(intent)} THEN CASE WHEN ${support('m.text')}='balance' AND ${topic('m.text')}=${q(nativeTopic)} THEN m.text ELSE ${q(canonical)} END`).join('\n  ')
const effectiveBody=`
 SELECT CASE d.intent
  WHEN 'greeting' THEN 'Hola'
  WHEN 'thanks' THEN 'Gracias'
  WHEN 'unknown' THEN 'Necesito ayuda'
  WHEN 'identity' THEN 'Mi crédito'
  WHEN 'payment-methods' THEN 'Medios de pago'
  WHEN 'credit-summary' THEN CASE WHEN ${support('m.text')}='balance'
    AND ${topic('m.text')} IN ('balance','next-payment','installment-count','credit-list','status','financing-cost','pay-installment')
    THEN m.text ELSE 'Quiero saber mi saldo' END
  ${typedCases}
  WHEN 'hypothetical-payment' THEN CASE WHEN ${topic('m.text')}='hypothetical-payment'
    AND ${support('m.text')}='balance' THEN m.text ELSE '¿Cuánto me quedaría debiendo?' END
  WHEN 'extension' THEN CASE WHEN ${support('m.text')}='balance' AND ${live}.natural_extension_request(m.text)
    THEN m.text ELSE 'Quiero una prórroga' END
  WHEN 'receipt' THEN CASE WHEN ${support('m.text')}='receipt' THEN m.text ELSE 'Quiero mi recibo' END
  WHEN 'paz-y-salvo' THEN CASE WHEN ${support('m.text')}='paz-y-salvo' THEN m.text ELSE 'Paz y salvo' END
  WHEN 'device-support' THEN CASE WHEN ${live}.device_state_question(m.text) THEN m.text ELSE 'Estado de bloqueo de mi celular' END
  WHEN 'sales' THEN 'Quiero comprar un equipo'
  WHEN 'human' THEN 'Quiero hablar con un asesor'
  END
 FROM (SELECT ${decision('inbound')} AS intent OFFSET 0) d
 JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound'
 WHERE d.intent IS NOT NULL AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
   AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND m."externalId"='meta:'||m."metaWamid"
   AND ${identity}.sara_document_text(m.text) IS NULL AND ${identity}.sara_inline_extension_document(m.text) IS NULL
   AND NOT (m.text~*'^[[:space:]]*(confirmo (la )?pr[oó]rroga|confirmar pr[oó]rroga|pr[oó]rroga [12] d[ií]as?)([[:space:]]|$)')
`
// A remembered model meaning is valid only after a genuine materialized
// native document prompt. A committed but unsent/failed reservation cannot
// establish this prior, even though its own native dispatch may still recheck
// the sealed decision. The actual recipient and owner revision remain bound.
const priorBody=`
 SELECT projected.value
 FROM ${live}.authorized(s,rev,proof) a
 JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
   AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND m."externalId"='meta:'||m."metaWamid"
   AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
 JOIN ${live}.turn t ON t.inbound_id=m.id AND t.conversation_id=m."conversationId" AND t.scope_ref=s
   AND t.owner_revision=rev AND t.proof_digest=proof AND t.action_kind='request-document'
   AND t.source_digest IS NULL AND t.document_digest IS NULL
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=t.conversation_id
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
   AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
   AND o.attachment IS NULL AND o.template IS NULL AND o.status IN ('accepted','sent','delivered','read')
   AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND o."sendStartedAt">=m."sentAt"
   AND o."acceptedAt" BETWEEN o."sendStartedAt" AND clock_timestamp()
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=t.conversation_id
   AND sent.direction='outbound' AND sent.author=o."authorName" AND sent.text=o.text
   AND sent."metaPhoneNumberId"=o."phoneNumberId" AND sent."metaWamid"=o.wamid AND sent."externalId"='meta:'||o.wamid
   AND sent."sentAt">=o."sendStartedAt" AND sent."sentAt"<=clock_timestamp()
 JOIN public."AttentionMetaBinding" b ON b."conversationId"=t.conversation_id
   AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id AND b."contactId"=o."contactId"
 CROSS JOIN LATERAL (SELECT ${request('inbound')} AS value OFFSET 0) projected
 WHERE ${support('projected.value')} IN ('balance','receipt','paz-y-salvo')
 LIMIT 1
`

function once(body,before,after,count=1){
 if(body.split(before).length!==count+1)throw Error('Unexpected Dapta-first SQL baseline: '+before.slice(0,130))
 return body.replaceAll(before,()=>after)
}
function messageProjection(alias,id,filter){
 // Do not persist synthetic text or pass customer data to Dapta. Keep the
 // current native message ID and all original transport proof fields.
 return `JOIN LATERAL (SELECT raw.id,raw.direction,raw."metaPhoneNumberId",raw."metaWamid",raw."externalId",raw."conversationId",raw."sentAt",raw.attachment,raw."replyToWamid",
     ${pendingProjection('raw.id','raw.text',`coalesce(${request('raw.id')},raw.text)`)} AS text
   FROM public."AttentionMessage" raw WHERE raw.id=${id}${filter} OFFSET 0) ${alias} ON true`
}
const nativeJoin='JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction=\'inbound\' AND m."metaPhoneNumberId"=a.phone_number_id'
const bundleJoin='JOIN public."AttentionMessage" m ON m.id=k.inbound_id'
const nativeProjection=messageProjection('m','inbound',` AND raw.direction='inbound' AND raw."metaPhoneNumberId"=a.phone_number_id`)
const bundleProjection=messageProjection('m','k.inbound_id','')
const shape='base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)'
const commercialOld=`CROSS JOIN LATERAL (SELECT CASE WHEN current_setting('finser.sofia_commercial_mode',true)='v1' AND base.action_kind='clarification'`
const commercialNew=`CROSS JOIN LATERAL (SELECT CASE
        WHEN ${decision('base.inbound_id')}='sales' AND current_setting('finser.sofia_commercial_mode',true)='v1' AND base.action_kind IN ('clarification','greeting')
        THEN coalesce(${live}.sofia_commercial_reply(s,rev,proof,base.inbound_id,base.contact_key),'Soy Sofía, de ventas. ¿Qué marca o modelo de celular estás buscando?')
        WHEN ${decision('base.inbound_id')} IS NOT NULL AND ${decision('base.inbound_id')}<>'sales' THEN NULL
        WHEN current_setting('finser.sofia_commercial_mode',true)='v1' AND base.action_kind='clarification'`
const oldInnerOpen=" FROM (SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,\n CASE WHEN persisted_status.copy"
const oldInnerClose=shape+'\n JOIN public."AttentionMessage" pay_message ON pay_message.id=base.inbound_id'
const social="base.action_kind IN ('greeting','thanks','clarification','request-document')"
const nativeWrapperOpen=` FROM (SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
 CASE WHEN ${social} AND dmodel.intent IN ('greeting','thanks') THEN dmodel.intent
 WHEN ${social} AND dmodel.intent='unknown' THEN 'clarification' ELSE base.action_kind END,
 CASE WHEN ${social} AND dmodel.intent IN ('greeting','thanks') THEN
   (SELECT p.reply_text FROM ${live}.policy(CASE WHEN dmodel.intent='greeting' THEN 'Hola' ELSE 'Gracias' END,NULL) p)
 WHEN ${social} AND dmodel.intent='unknown' THEN (SELECT p.reply_text FROM ${live}.policy('Necesito ayuda',NULL) p)
 WHEN base.action_kind='balance' AND ( ${topic(request('base.inbound_id'))}='pay-installment'
  OR (CASE WHEN ${identity}.sara_document_text(raw.text) IS NOT NULL OR raw.text~'[0-9]{4}' THEN
    EXISTS(SELECT FROM ${identity}.birth_document_context(s,rev,proof,inbound) d WHERE ${topic(priorRequest('d.request_inbound_id'))}='pay-installment')
    OR EXISTS(SELECT FROM ${identity}.birth_active_context(s,rev,proof,inbound) sctx WHERE ${topic('sctx.request_text')}='pay-installment')
  ELSE false END)) THEN ${q(saraPayInstallmentCandidateCopy)} ELSE base.reply_text END
 FROM (`
const nativeWrapperClose=`${shape}
 JOIN public."AttentionMessage" raw ON raw.id=base.inbound_id
 CROSS JOIN LATERAL (SELECT ${decision('base.inbound_id')} AS intent OFFSET 0) dmodel) `
function editNative(body){
 body=once(body,nativeJoin,nativeProjection)
 body=once(body,commercialOld,commercialNew)
 // Keep the prior exact terminal/image and payment projections at the
 // exterior. The effective request changes only their protected input.
 body=once(body,oldInnerOpen,nativeWrapperOpen+oldInnerOpen.slice(' FROM ('.length))
 return once(body,oldInnerClose,nativeWrapperClose+oldInnerClose)
}
const birthDocProjection=`coalesce(${identity}.sara_payment_turn(s,rev,proof,inbound,b.text)->>'query',b.text)`
const docPriorOld='prior AS (SELECT m.* FROM active a JOIN public."AttentionMessage" m'
const docPriorNew=`prior AS (SELECT m.id,m."metaWamid",m."externalId",m.attachment,m."sentAt",m.direction,m."metaPhoneNumberId",
   coalesce(${priorRequest('m.id')},m.text) AS text FROM active a JOIN public."AttentionMessage" m`
const docRememberOld=`OR ${identity}.birth_topic(a.text) IS NOT NULL OR (CASE WHEN`
const docRememberNew=`OR ${identity}.birth_topic(a.text) IS NOT NULL OR
   (${request('inbound')} IS NOT NULL AND ${support('a.text')} IN ('balance','receipt','paz-y-salvo')) OR (CASE WHEN`
function editDocument(body){
 body=once(body,birthDocProjection,pendingProjection('inbound','b.text',`coalesce(${request('inbound')},${birthDocProjection})`))
 body=once(body,docPriorOld,docPriorNew)
 body=once(body,docRememberOld,docRememberNew)
 // Model-directed receipt, certificate and device reads still need the
 // previously sealed prompt and original document; all old branches remain.
 const paymentFallback='UNION ALL SELECT coalesce('+identity+'.sara_document_text(p.text),CASE WHEN p.id=inbound'
 body=once(body,paymentFallback,`UNION ALL SELECT recovered.* FROM active a CROSS JOIN LATERAL ${pendingAny}(s,rev,proof,inbound) recovered
 WHERE NOT EXISTS(SELECT FROM direct) AND NOT EXISTS(SELECT FROM remembered) AND NOT EXISTS(SELECT FROM current_document)
  AND NOT EXISTS(SELECT FROM unanswered) AND NOT EXISTS(SELECT FROM ${identity}.sara_pending_extension_document(s,rev,proof,inbound))
  AND ${identity}.sara_payment_recent_document(s,rev,proof,inbound) IS NULL
  ${paymentFallback}`)
 const service=`WHEN ${live}.support_intent(p.text)='receipt' THEN 'receipt'`
 body=once(body,service,`WHEN ${priorRequest('p.id')} IS NOT NULL AND ${support('p.text')} IN ('receipt','paz-y-salvo','balance') THEN 'receipt'\n ${service}`)
 return body
}
// The installed projection already resolves payment/extension continuations.
// Keep those exact expressions and place V3's settled request before them.
const activeStart='FROM (SELECT b.conversation_id,b.contact_key,b.phone_number_id,b.waba_id,b.sent_at,\n    '
const activeTail=' AS text,b.reply_to_wamid,b.linked_credit_id,b.origin_key'
const activePriorStart='JOIN LATERAL (SELECT r.id,r."conversationId",r.direction,r."sentAt",'
const activePriorTail=' AS text\n     FROM public."AttentionMessage" r'
function wrapProjectedText(body,start,end,request){
 const at=body.indexOf(start)+start.length
 if(!body.includes(start)||body.split(start).length!==2)throw Error('Dapta-first session projection missing')
 const finish=body.indexOf(end,at)
 if(finish<at)throw Error('Dapta-first session text end missing')
 return body.slice(0,at)+'coalesce('+request+','+body.slice(at,finish)+')'+body.slice(finish)
}
function editActive(body){
 body=wrapProjectedText(body,activeStart,activeTail,request('inbound'))
 return wrapProjectedText(body,activePriorStart,activePriorTail,priorRequest('r.id'))
}
const bundleRecentOld='FROM public."AttentionMessage" earlier\n     WHERE earlier."conversationId"=k.conversation_id'
const bundleRecentNew=`FROM (SELECT raw.id,raw."conversationId",raw.direction,raw."metaPhoneNumberId",raw."metaWamid",raw."sentAt",
     coalesce(${priorRequest('raw.id')},raw.text) AS text FROM public."AttentionMessage" raw) earlier
     WHERE earlier."conversationId"=k.conversation_id`
function editBundle(body){
 body=once(body,bundleJoin,bundleProjection)
 // Existing calls to sara_dapta_context_request_text now also recognise the
 // sealed V3 prompt; the prior projection retains exact payment multiplicity.
 return once(body,bundleRecentOld,bundleRecentNew)
}
const promptedBefore=`OR (${identity}.sara_payment_turn(s,rev,proof,p.id,p.text)->>'query'='?'`
const promptedAfter=`OR (${priorRequest('p.id')} IS NOT NULL AND ${support(priorRequest('p.id'))}='paz-y-salvo')
      ${promptedBefore}`
const changes=[
 [prior,()=>saraDaptaFirstPriorBody,false],
 [native,editNative,true],
 [bundle,editBundle,true],
 [document,editDocument,true],
 [active,editActive,true],
 [prompted,body=>once(body,promptedBefore,promptedAfter),false],
 [identity+'.sara_pending_extension_document'+args,()=>saraPendingDaptaBody,false],
]
async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
   FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing Dapta-first bridge function: '+signature)
 return rows[0]
}
async function replaceBody(db,signature,prior,next,managed){
 if(prior.ddl.split(prior.body).length!==2||prior.body===next)throw Error('Dapta-first replacement drift: '+signature)
 await db.query(prior.ddl.replace(prior.body,()=>next))
 const actual=await definition(db,signature)
 if(actual.body!==next||JSON.stringify(actual.authority)!==JSON.stringify(prior.authority))throw Error('Dapta-first authority drift: '+signature)
 const hashes=[hash(next),hash(prior.body)]
 const {rows:[old]}=await db.query(`SELECT functions#>>ARRAY[$1,'sha'] AS digest FROM ${identity}.birth_manifest WHERE singleton AND active`,[signature])
 if(managed&&old?.digest!==hashes[1])throw Error('Dapta-first birth manifest drift: '+signature)
 if(old?.digest!==null&&old?.digest!==undefined&&((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
   WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])).rows.length!==1))
   throw Error('Dapta-first birth manifest update missing: '+signature)
 if(signature===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
  (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1))
   throw Error('Dapta-first voice manifest drift')
}
const exists=async(db,signature)=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[signature])).rows[0].present
export async function upgradeSaraDaptaFirstBridge(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db,effective+args))return verifySaraDaptaFirstBridge(db)
 if(await exists(db,materialized+args)||await exists(db,pendingAny+args))throw Error('Partial Dapta-first bridge installation')
 await verifySaraDaptaContext(db,{requireExtensionReadRoute:true})
 if(!await exists(db,model+'.dialogue_intent'+args))throw Error('Dapta-first sealed decision helper unavailable')
 const edits=[]
 for(const [signature,edit,managed] of changes){
  const before=await definition(db,signature)
  edits.push({signature,before,next:edit(before.body),managed})
 }
 for(const [name,body] of [[effective,effectiveBody],[materialized,priorBody]]){
  await db.query(`CREATE FUNCTION ${name}(s text,rev text,proof text,inbound uuid) RETURNS text
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $bridge$${body}$bridge$`)
  await db.query(`REVOKE ALL ON FUNCTION ${name+args} FROM ${privateRoles.join(',')}`)
 }
 await db.query(`CREATE FUNCTION ${pendingAny}(s text,rev text,proof text,inbound uuid) RETURNS TABLE(document text,document_inbound_id uuid,request_inbound_id uuid)
  LANGUAGE sql STABLE SET search_path=pg_catalog AS $bridge$${saraPendingAnyDaptaBody}$bridge$`)
 await db.query(`REVOKE ALL ON FUNCTION ${pendingAny+args} FROM ${privateRoles.join(',')}`)
 for(const {signature,before,next,managed} of edits)await replaceBody(db,signature,before,next,managed)
 return verifySaraDaptaFirstBridge(db)
}
export async function verifySaraDaptaFirstBridge(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 await verifySaraDaptaContext(db,{requireExtensionReadRoute:true})
 for(const [name,body] of [[effective,effectiveBody],[materialized,priorBody],[pendingAny,saraPendingAnyDaptaBody]]){
  const actual=await definition(db,name+args)
  const {rows:[acl]}=await db.query(`SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS owner_only,
   NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_function_privilege(r,p.oid,'EXECUTE')) AS private FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[name+args,[worker,...privateRoles.slice(2)]])
  if(actual.body!==body||actual.authority.prosecdef||actual.authority.provolatile!=='s'||actual.authority.proconfig?.join(',')!=='search_path=pg_catalog'||!acl?.owner_only||!acl?.private)throw Error('Dapta-first private request helper drift')
 }
 const markers=[
  [native,[nativeProjection,commercialNew,topic(request('base.inbound_id'))]],
  [bundle,[bundleProjection,bundleRecentNew]],
  [document,[`coalesce(${request('inbound')},${birthDocProjection})`,docPriorNew,docRememberNew,pendingAny+'(s,rev,proof,inbound)']],
  [active,[activeStart+'coalesce('+request('inbound')+',',activePriorStart+'coalesce('+priorRequest('r.id')+',']],
  [prompted,[promptedAfter]],[prior,[saraDaptaFirstPriorBody]],
  [identity+'.sara_pending_extension_document'+args,[saraPendingDaptaBody]],
 ]
 for(const [signature,expected] of markers){
  const actual=await definition(db,signature)
  if(expected.some(marker=>!actual.body.includes(marker)))throw Error('Dapta-first bridge route drift: '+signature)
 }
 return true
}
