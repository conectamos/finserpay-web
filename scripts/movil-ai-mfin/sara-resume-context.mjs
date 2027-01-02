import {saraPersistedStatusCandidateProjection} from './sara-persisted-credit-recognition.mjs'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const helper=identity+'.sara_resume_context'
const signature=helper+'(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const copies=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url),'utf8'))
const topics=['payment-proof','payment-status','payment-methods','credit-summary','payoff','extension','receipt','peace','device-support','image','general']
if(Object.keys(copies).length!==topics.length||topics.some(topic=>{
 const pair=copies[topic]
 return !pair||Object.keys(pair).length!==2||['thanks','clarification'].some(kind=>typeof pair[kind]!=='string'||pair[kind].length<8||pair[kind].length>200)
}))throw Error('Invalid Sara resume context copies')
const hash=value=>createHash('sha256').update(value).digest('hex')
const q=value=>"'"+value.replaceAll("'","''")+"'"
const normalize=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const list=items=>items.map(q).join(',')
const acknowledgement=['ok','okay','oki','ok gracias','okay gracias','listo','lista','vale','de acuerdo','entendido','entendida','perfecto','perfecta','gracias','muchas gracias','mil gracias','bueno','esta bien','dale','listo gracias','perfecto gracias']
const nudges=['me confirma','me confirmas','me confirma por favor','me confirmas por favor','me avisa','me avisas','me responde','sigo pendiente','estoy pendiente','que sigue','y entonces','que hacemos','como seguimos','me ayudas por favor']
const ack=raw=>`${normalize(raw)} IN (${list(acknowledgement)})`
const anchoredAck=raw=>`(${ack(raw)} OR ${normalize(raw)}='si')`
const nudge=raw=>`(trim(coalesce(${raw},''))~'^[¿?.]{1,4}$' OR ${normalize(raw)} IN (${list(nudges)}))`
const weak=raw=>`(${anchoredAck(raw)} OR ${nudge(raw)})`
const signed=(m,a)=>`${m}."metaPhoneNumberId"=${a}.phone_number_id AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
    AND length(${m}."metaWamid")<=506 AND ${m}."externalId"='meta:'||${m}."metaWamid"`
const textOnly=m=>`(${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
const paidPhotoIntent=raw=>`${normalize(raw)}~'(^| )(comprobante|recibo|factura|soporte) de pago( |$)'
     OR ${normalize(raw)}~'(^| )(verificar|validar|confirmar|confirma) (el |mi )?pago( |$)'`
const photoTopic=m=>`CASE WHEN ${identity}.sara_payment_photo(${m}.attachment) IS NOT NULL THEN
   CASE WHEN ${identity}.sara_payment_image_turn(s,rev,proof,${m}.id) OR (${paidPhotoIntent(m+'.text')})
     THEN 'payment-proof' ELSE 'image' END END`
const support=raw=>`${live}.support_intent(${raw})`
const topic=raw=>`${live}.account_question_topic(${raw})`
const textTopic=m=>`CASE WHEN ${live}.device_state_question(${m}.text) THEN 'device-support'
   WHEN ${topic(m+'.text')}='payment-status' THEN 'payment-status'
   WHEN ${support(m+'.text')}='receipt' THEN 'receipt'
   WHEN ${support(m+'.text')}='paz-y-salvo' THEN 'peace'
   WHEN ${live}.natural_extension_request(${m}.text) THEN 'extension'
   WHEN ${topic(m+'.text')}='payoff' THEN 'payoff'
   WHEN ${support(m+'.text')}='balance' THEN 'credit-summary'
   WHEN EXISTS(SELECT FROM ${live}.policy(${m}.text,NULL) p WHERE p.action_kind='payment-help') THEN 'payment-methods' END`
const confirmedHuman=(m,a)=>`(${signed(m,a)} AND ${m}.author IS NOT NULL
   AND coalesce(${m}."deliveryStatus",'accepted') IN ('accepted','sent','delivered','read'))`
// A labeled document reply can sit between the active subject and a later
// acknowledgement, but only when a real scoped native prompt proves its
// meaning. A changed/corrected document always remains a context boundary.
const neutralDocument=(m,a)=>`CASE WHEN ${textOnly(m)} AND ${normalize(m+'.text')}~'^((cc|cedula) [0-9]{5,15}|[0-9]{5,15} (cc|cedula))$'
   AND ${identity}.sara_document_text(${m}.text) IS NOT NULL THEN EXISTS(
     SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
     JOIN public."AttentionMessage" p ON p.id=o."messageId" AND p.direction='outbound' AND p."conversationId"=${a}.conversation_id
       AND p.author='Sara · MOVIL AI' AND ${signed('p',a)} AND p."metaWamid"=o.wamid AND p.text=o.text
     WHERE t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.conversation_id=${a}.conversation_id
       AND t.action_kind='request-document' AND t.source_digest IS NULL AND o."conversationId"=${a}.conversation_id
       AND o."phoneNumberId"=${a}.phone_number_id AND o."wabaId"=${a}.waba_id AND o."contactId"=${a}.contact_key
       AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
       AND o.status IN ('accepted','sent','delivered','read') AND o."sendStartedAt"<=${m}."sentAt"
       AND p."sentAt" BETWEEN ${m}."sentAt"-interval '10 minutes' AND ${m}."sentAt"
       AND (${m}."replyToWamid"=o.wamid OR (${m}."replyToWamid" IS NULL AND NOT EXISTS(
         SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=${a}.conversation_id AND n.direction='inbound'
           AND (n."sentAt",n.id)>(p."sentAt",p.id) AND (n."sentAt",n.id)<(${m}."sentAt",${m}.id))))
   ) ELSE false END`
const topicWords={
 'payment-proof':'pago|pagos|comprobante|recibo|abono|transferencia',
 'payment-status':'pago|pagos|comprobante|recibo|abono|transferencia',
 'payment-methods':'pago|pagar|banco|cuenta|transferencia|breb|efecty',
 'credit-summary':'credito|cuota|cuotas|saldo|deuda|mora|vencimiento',
 payoff:'liquidacion|liquidar|saldo|deuda|capital',extension:'prorroga|vencimiento|aplazar|plazo',
 receipt:'recibo|comprobante|pago',peace:'paz|salvo|certificado',
 'device-support':'equipo|celular|telefono|bloqueo|desbloqueo',
 image:'imagen|foto|captura|adjunto',
}
const humanRelevant=(topicArg,textArg,attachmentArg)=>`(${attachmentArg}->>'kind'='sticker'
   OR ${ack(textArg)} OR ${normalize(textArg)}~'^(recibido|recibida|con gusto|ya reviso|lo revisamos|gracias por (el|la|tu) (mensaje|informacion|comprobante|pago))$'
   OR CASE ${topicArg} ${Object.entries(topicWords).map(([name,words])=>`WHEN ${q(name)} THEN ${normalize(textArg)}~${q('(^| )('+words+')( |$)')}`).join(' ')} ELSE false END)`
const copyExpression=(topicArg,kindArg)=>`CASE ${topicArg} ${topics.map(name=>`WHEN ${q(name)} THEN CASE ${kindArg} WHEN 'thanks' THEN ${q(copies[name].thanks)} ELSE ${q(copies[name].clarification)} END`).join(' ')} END`

// An acknowledgement carries only a public topic, never an old permission,
// financial result or pending operation.
const helperBody=`
 WITH raw_current AS MATERIALIZED (
   SELECT m.id FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound' AND ${textOnly('m')} AND ${weak('m.text')}
 ), active AS MATERIALIZED (
   SELECT b.*,m.id AS current_id,sco.paused_at,
     CASE WHEN ${anchoredAck('b.text')} THEN 'thanks' ELSE 'clarification' END AS action_kind,
     ${ack('b.text')} AS general_ack
   FROM raw_current raw CROSS JOIN LATERAL ${identity}.birth_inbound(s,rev,proof,raw.id) b
   JOIN ${live}.authorized(s,rev,proof) sco ON sco.phone_number_id=b.phone_number_id AND sco.waba_id=b.waba_id
   JOIN public."AttentionMessage" m ON m.id=inbound AND m."conversationId"=b.conversation_id AND m.direction='inbound'
     AND ${signed('m','b')} AND ${textOnly('m')}
   WHERE ${weak('b.text')}
 ), recent AS MATERIALIZED (
   SELECT p.*
   FROM active a CROSS JOIN LATERAL (
     SELECT h.* FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id AND h.direction='inbound'
       AND ${signed('h','a')} AND (h."sentAt",h.id)<(a.sent_at,a.current_id)
       AND h."sentAt">=greatest(a.paused_at,a.sent_at-interval '23 hours')
     ORDER BY h."sentAt" DESC,h.id DESC LIMIT 12
   ) p
   WHERE NOT ${weak('p.text')} AND NOT (${neutralDocument('p','a')})
   ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
 ), history AS (
   SELECT p.id,p."sentAt" AS sent_at,p."metaWamid" AS wamid,
     CASE WHEN ${textOnly('p')} THEN ${textTopic('p')} ELSE ${photoTopic('p')} END AS topic
   FROM recent p
 ), anchor AS (
   SELECT p.* FROM history p CROSS JOIN active a WHERE p.topic IS NOT NULL
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id AND n.direction='inbound'
       AND (n."sentAt",n.id)>(p.sent_at,p.id) AND (n."sentAt",n.id)<(a.sent_at,a.current_id)
       AND NOT coalesce((${signed('n','a')} AND ${textOnly('n')} AND (${weak('n.text')} OR (${neutralDocument('n','a')}))),false))
     AND (a.reply_to_wamid IS NULL OR a.reply_to_wamid=p.wamid OR EXISTS(SELECT FROM public."AttentionMessage" quoted
       WHERE quoted."conversationId"=a.conversation_id AND quoted.direction='outbound' AND quoted."metaWamid"=a.reply_to_wamid
         AND ${signed('quoted','a')} AND quoted."sentAt" BETWEEN p.sent_at AND a.sent_at
         AND coalesce(quoted."deliveryStatus",'accepted') IN ('accepted','sent','delivered','read')))
   ORDER BY p.sent_at DESC,p.id DESC LIMIT 1
 ), last_human AS (
   SELECT h.*, ${confirmedHuman('h','a')} AS confirmed
   FROM active a CROSS JOIN LATERAL (
     SELECT n.* FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id AND n.direction='outbound'
       AND n.author IS DISTINCT FROM 'Sara · MOVIL AI' AND n.author IS DISTINCT FROM 'Sofía · MOVIL AI'
       AND n."sentAt">=greatest(a.paused_at,a.sent_at-interval '23 hours') AND (n."sentAt",n.id)<(a.sent_at,a.current_id)
     ORDER BY n."sentAt" DESC,n.id DESC LIMIT 1
   ) h
 ), chosen AS (
   SELECT a.action_kind,CASE WHEN p.topic IS NOT NULL AND (h.id IS NULL OR (h."sentAt",h.id)<(p.sent_at,p.id)
       OR (h.confirmed AND ${humanRelevant('p.topic','h.text','h.attachment')})) THEN p.topic
     WHEN a.general_ack THEN 'general' END AS topic,
     coalesce(h.confirmed AND (p.id IS NULL OR (h."sentAt",h.id)>(p.sent_at,p.id)),false) AS human_replied
   FROM active a LEFT JOIN anchor p ON true LEFT JOIN last_human h ON true
 )
 SELECT jsonb_build_object('topic',topic,'kind',action_kind,'copy',${copyExpression('topic','action_kind')},'humanReplied',human_replied)
 FROM chosen WHERE topic IS NOT NULL
`

const economic=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url),'utf8'))
const genericCopies=[...new Set([
 ...economic.filter(item=>['clarification','clarification_again'].includes(item.descriptor)).flatMap(item=>[...item.baselines,...item.variants]),
 'Claro, cuéntame un poco más y te ayudo.',
 ])]
const eligible=`(((base.action_kind='thanks' AND base.reply_text='¡Con gusto! Aquí estamos para ayudarte.')
 OR (base.action_kind='clarification' AND base.reply_text IN (${list(genericCopies)})))
 AND EXISTS(SELECT FROM public."AttentionMessage" m WHERE m.id=base.inbound_id AND m.direction='inbound' AND ${textOnly('m')} AND ${weak('m.text')}))`
const marker=`LEFT JOIN LATERAL (SELECT CASE WHEN ${eligible} THEN ${helper}(s,rev,proof,inbound) END AS value OFFSET 0) resume_ctx ON true`
const nativeBody=body=>`SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
 coalesce(resume_ctx.value->>'kind',base.action_kind),coalesce(resume_ctx.value->>'copy',base.reply_text)
 FROM (${body}) base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)
 ${marker}`

async function definition(db,name){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
  p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,
  p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
  FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[name])
 if(rows.length!==1)throw Error('Missing Sara resume context definition: '+name)
 const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
const exists=async db=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[signature])).rows[0]?.present===true
async function validatePrivate(db){
 const current=await definition(db,signature)
 const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
     FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])
 if(current.body!==helperBody||current.authority.definer||current.authority.config!=='{search_path=pg_catalog}'||current.authority.volatility!=='s'||!acl?.private||!acl.owner_only)
   throw Error('Sara resume context owner-only helper drift')
}
export async function verifySaraResumeContext(db){
 if(!await exists(db))throw Error('Sara resume context absent')
 await validatePrivate(db)
 await verifySaraBirthyearAuth(db,{access:'active'})
 const {body}=await definition(db,native)
 if(body.split(marker).length!==2||(!body.includes("coalesce(resume_ctx.value->>'kind',base.action_kind),coalesce(resume_ctx.value->>'copy',base.reply_text)")&&!body.includes(saraPersistedStatusCandidateProjection))||
   !body.includes("clock_timestamp()>=greatest(m.\"sentAt\",activity.last_at)+interval '10 minutes'"))
   throw Error('Sara resume context native route drift')
 const {rows:[manifests]}=await db.query(`SELECT m.native_sha=$1 AND r.function_sha=$1 AND b.functions#>>ARRAY[$2,'sha']=$1 AS exact
   FROM movil_audio.manifest m CROSS JOIN movil_audio.owner_retry_manifest r CROSS JOIN ${identity}.birth_manifest b
   WHERE r.signature=$2 AND b.singleton AND b.active`,[hash(body),native])
 if(manifests?.exact!==true)throw Error('Sara resume context manifest drift')
 return true
}
export async function upgradeSaraResumeContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db))return verifySaraResumeContext(db)
 const prior=await definition(db,native)
 if(prior.ddl.split(prior.body).length!==2||prior.body.includes(helper+'(')||prior.authority.config!=='{search_path=pg_catalog}'||
   !prior.body.includes("clock_timestamp()>=greatest(m.\"sentAt\",activity.last_at)+interval '10 minutes'")||
   !prior.body.includes('movil_collections_identity.sara_verified_caption_document'))
   throw Error('Unexpected Sara resume context native baseline')
 await db.query(`CREATE FUNCTION ${helper}(s text,rev text,proof text,inbound uuid) RETURNS jsonb
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $resume$${helperBody}$resume$`)
 await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 const body=nativeBody(prior.body)
 await db.query(prior.ddl.replace(prior.body,()=>body))
 const current=await definition(db,native)
 if(current.body!==body||JSON.stringify(current.authority)!==JSON.stringify(prior.authority))
   throw Error('Sara resume context native authority changed')
 const hashes=[hash(body),hash(prior.body)]
 if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
   WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[native,...hashes])).rows.length!==1||
   (await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
   (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1)
   throw Error('Sara resume context native manifest changed')
 return verifySaraResumeContext(db)
}
