import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {birthPromptTimeEnd} from './sara-birthyear-turn-continuity.mjs'

const identity='movil_collections_identity', live='movil_collections_live'
const documentContext=identity+'.birth_document_context(text,text,text,uuid)'
const promptMatches=identity+'.birth_prompt_matches(text,text,text,uuid,uuid,text,boolean)'
const documentText=identity+'.sara_document_text(text)'
const birthTopic=identity+'.birth_topic(text)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const inline=identity+'.sara_inline_extension_document'
const inlineSignature=inline+'(text)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const sha=value=>createHash('sha256').update(value).digest('hex')

// A document alone is not authority. The inline form is only supported for
// a recognized extension request and a unique document line. A bare number
// must be followed by a name or explicitly labeled. Mobile phones, IMEIs,
// other numeric lines, amounts and conflicting documents cannot be selected.
const inlineBody=`
 SELECT CASE WHEN raw IS NULL OR length(raw)>1200 OR position(chr(10) in raw)=0 OR raw~*'(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' THEN NULL ELSE (
 WITH lines AS MATERIALIZED (
  SELECT trim(line) AS line,ord FROM regexp_split_to_table(raw,E'\\\\r?\\\\n') WITH ORDINALITY t(line,ord)
  WHERE length(coalesce(raw,''))<=1200 AND ${live}.natural_extension_request(raw)
 ), numbers AS (
  SELECT l.*, (regexp_match(l.line,'^(?:(?:cc|c[.]c[.]|c[eé]dula)[[:blank:]]*:?[[:blank:]]*)?([0-9]{5,15})$','i'))[1] AS document
  FROM lines l WHERE l.line~*'^(?:(?:cc|c[.]c[.]|c[eé]dula)[[:blank:]]*:?[[:blank:]]*)?[0-9]{5,15}$'
 ) SELECT n.document FROM numbers n WHERE (SELECT count(*) FROM numbers)=1 AND length(n.document)<=12
   AND (n.line~*'^(cc|c[.]c[.]|c[eé]dula)[[:blank:]]*:?[[:blank:]]*[0-9]+$'
      OR (n.document!~'^3[0-9]{9}$' AND EXISTS(SELECT FROM lines next_line WHERE next_line.ord=n.ord+1
           AND next_line.line~'^[[:alpha:]][[:alpha:] ''-]{1,79}$' AND next_line.line~'[[:alpha:]][[:space:]]+[[:alpha:]]')))
 ) END
`
const signedInbound=(m,a)=>`${m}.direction='inbound' AND ${m}."metaPhoneNumberId"=${a}.phone_number_id AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(${m}."metaWamid")<=506 AND ${m}."externalId"='meta:'||${m}."metaWamid"`
const textOnly=m=>`(${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
const accepted=`o.status IN ('accepted','sent','delivered','read') AND o."messageId" IS NOT NULL AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
 AND (o."acceptedAt" BETWEEN o."sendStartedAt" AND a.sent_at OR (o.status IN ('sent','delivered','read') AND o."deliveryAt" BETWEEN o."sendStartedAt" AND a.sent_at))`
const outboundProof=`EXISTS(SELECT FROM public."AttentionMessage" actual WHERE actual.id=o."messageId" AND actual."conversationId"=a.conversation_id
    AND actual.direction='outbound' AND actual.author='Sara · MOVIL AI' AND actual.text=o.text
    AND actual."metaPhoneNumberId"=a.phone_number_id AND actual."metaWamid"=o.wamid AND actual."externalId"='meta:'||o.wamid
    AND actual."sentAt" BETWEEN o."sendStartedAt" AND a.sent_at)`
const continuityProof=`${accepted} AND ${outboundProof}`

const fallbackDocument=`(SELECT input.document FROM ${identity}.birth_document_context(s,rev,proof,inbound) input)`
const inlineCurrent=`${inline}(m.text) IS NOT NULL`
const directGuard=` AND ${signedInbound('p','a')} AND ${textOnly('p')}
     AND t.conversation_id=a.conversation_id AND o."sendStartedAt"<=a.sent_at
     AND EXISTS(SELECT FROM public."AttentionMessage" origin WHERE origin.id=t.inbound_id AND origin."conversationId"=a.conversation_id
       AND ${signedInbound('origin','a')} AND origin."sentAt"<=o."sendStartedAt")`
const oldDirect=`AND p."sentAt">=a.sent_at-interval '10 minutes' AND o.status IN ('delivered','read') AND o."messageId" IS NOT NULL`
const newDirect=`AND p."sentAt">=a.sent_at-interval '10 minutes' AND ${continuityProof}${directGuard}`
const oldRemembered=`AND o.status IN ('delivered','read')\r\n       AND t.conversation_id=a.conversation_id AND o."messageId" IS NOT NULL`
const newRemembered=`AND ${continuityProof}\n       AND t.conversation_id=a.conversation_id AND o."sendStartedAt" BETWEEN m."sentAt" AND a.sent_at`
const rememberedVerified=`OR (translate(lower(trim(a.text)),'ú','u') IN ('?','¿','??','menu','ver opciones','opciones','autogestión','autogestion')) AND t.action_kind IN ('balance','document') AND t.source_digest IS NOT NULL)`
const rememberedNew=`OR t.action_kind IN ('balance','document') AND t.source_digest IS NOT NULL)`
const legacyDenied="'Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'"
const currentDenied="'No pude verificar el crédito con los datos de este chat. ¿Puedes revisar la cédula del titular?'"
const inlineCte=` ), current_document AS MATERIALIZED (
   SELECT ${inline}(m.text) AS document,inbound AS document_inbound_id,inbound AS request_inbound_id
   FROM active a JOIN public."AttentionMessage" m ON m.id=inbound AND m."conversationId"=a.conversation_id AND ${signedInbound('m','a')} AND ${textOnly('m')}
   WHERE ${inline}(m.text) IS NOT NULL
 ), unanswered AS MATERIALIZED (
   SELECT ${identity}.sara_document_text(a.text) AS document,inbound AS document_inbound_id,p.id AS request_inbound_id
   FROM active a CROSS JOIN prior p WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND ${inline}(a.text) IS NULL
     AND ${signedInbound('p','a')} AND ${textOnly('p')} AND p."sentAt">=a.sent_at-interval '3 minutes'
     AND ${identity}.sara_document_text(p.text) IS NULL
     AND (${identity}.birth_topic(p.text) IS NOT NULL OR ${live}.support_intent(p.text)='receipt'
         OR (${live}.support_intent(p.text)='balance' AND ${live}.natural_extension_request(p.text)))
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id AND h.direction='outbound'
       AND h."sentAt">=p."sentAt" AND h."sentAt"<=a.sent_at)
     AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id AND h."createdAt" BETWEEN p."sentAt" AND a.sent_at
       AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
 ), remembered AS (`

function once(body,before,after){
  if(body.split(before).length!==2)throw Error('Unexpected Sara identity continuity baseline: '+before.slice(0,100))
  return body.replace(before,()=>after)
}
function editContext(body){
  body=once(body,oldDirect,newDirect)
  body=once(body,`WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND coalesce(`,`WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND ${inline}(a.text) IS NULL AND coalesce(`)
  body=once(body,body.includes(oldRemembered)?oldRemembered:oldRemembered.replaceAll('\r\n','\n'),newRemembered)
  body=once(body,legacyDenied,`${legacyDenied},${currentDenied}`)
  body=once(body,rememberedVerified,rememberedNew)
  body=once(body,' ), remembered AS (',inlineCte)
  body=once(body,'SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)',`SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)
       AND NOT EXISTS(SELECT FROM current_document) AND NOT EXISTS(SELECT FROM unanswered)
     UNION ALL SELECT * FROM current_document WHERE NOT EXISTS(SELECT FROM direct)
     UNION ALL SELECT * FROM unanswered WHERE NOT EXISTS(SELECT FROM direct) AND NOT EXISTS(SELECT FROM current_document)`)
  return once(body,'AND NOT EXISTS(SELECT FROM direct) AND NOT EXISTS(SELECT FROM remembered)','AND NOT EXISTS(SELECT FROM direct) AND NOT EXISTS(SELECT FROM remembered) AND NOT EXISTS(SELECT FROM current_document) AND NOT EXISTS(SELECT FROM unanswered)')
}
const evidenceTopic=`${live}.support_intent(m.text) IN ('balance','receipt')`
const explicitContext=`(${evidenceTopic} AND ${fallbackDocument} IS NOT NULL)`
const nativeMarker="WHEN policy.action_kind='request-document' AND (saved.document IS NOT NULL OR "
const nativeReplacement=nativeMarker+`${inlineCurrent} OR ${explicitContext} OR `
const bundleMarker=`WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text WHEN ${identity}.sara_prompted_document(s,rev,proof,m.id)`
const bundleReplacement=`WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text WHEN ${inlineCurrent} THEN ${inline}(m.text) WHEN ${identity}.sara_prompted_document(s,rev,proof,m.id)`
const bundleTail=`${identity}.sara_verified_caption_document(s,rev,proof,inbound)) END AS supplied_document`
const bundleTailNew=`${identity}.sara_verified_caption_document(s,rev,proof,inbound),CASE WHEN ${evidenceTopic} THEN ${fallbackDocument} END) END AS supplied_document`
const docMarker="SELECT CASE WHEN length(text)>160 OR text~*'(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' THEN NULL"
const docReplacement=`SELECT CASE WHEN ${inline}(text) IS NOT NULL THEN ${inline}(text)\n    WHEN length(text)>160 OR text~*'(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' THEN NULL`
const topicMarker="'credit-list','payment-history','payment-status'"
const topicReplacement="'credit-list','payment-history','payment-status','financing-cost'"
const promptOld="o.status IN ('delivered','read') AND o.text=copy"
const promptNew=`${accepted} AND o.text=copy`

const edits=[
 [documentText,body=>once(body,docMarker,docReplacement),docReplacement],
 [birthTopic,body=>once(body,topicMarker,topicReplacement),topicReplacement],
 [documentContext,editContext,'current_document AS MATERIALIZED'],
 [promptMatches,body=>once(body,promptOld,promptNew),promptNew],
 [native,body=>once(body,nativeMarker,nativeReplacement),nativeReplacement],
 [bundle,body=>once(once(body,bundleMarker,bundleReplacement),bundleTail,bundleTailNew),bundleTailNew]
]
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,p.proconfig::text AS config,
    p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
    FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
  if(rows.length!==1)throw Error('Missing Sara identity continuity definition')
  const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
async function exists(db){return (await db.query('SELECT to_regprocedure($1) IS NOT NULL AS ok',[inlineSignature])).rows[0]?.ok===true}
async function updateManifest(db,signature,prior,body){
  const hashes=[sha(body),sha(prior)]
  const {rows:[manifest]}=await db.query(`SELECT functions#>>ARRAY[$1,'sha'] AS sha FROM ${identity}.birth_manifest WHERE singleton AND active`,[signature])
  if(!manifest||manifest.sha!==null&&manifest.sha!==hashes[1])throw Error('Sara identity continuity manifest drift')
  if(manifest.sha!==null&&(await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])).rows.length!==1)throw Error('Sara identity continuity manifest drift')
  if(signature===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
    (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))throw Error('Sara identity continuity voice manifest drift')
}
export async function verifySaraIdentityContinuity(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  if(!await exists(db))throw Error('Sara identity continuity absent')
  const helper=await definition(db,inlineSignature)
  const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
    (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[inlineSignature,roles])
  if(helper.body!==inlineBody||helper.authority.definer||helper.authority.volatility!=='i'||helper.authority.config!=='{search_path=pg_catalog}'||!acl?.private||!acl.owner_only)throw Error('Sara inline document helper drift')
  for(const [signature,,marker] of edits){
    const current=(await definition(db,signature)).body
    // The later financing migration canonically normalizes contextual intent
    // from the same signed chat. Verify either exact form of our guard.
    const financingMarker=marker.replaceAll(`${live}.support_intent(m.text)`,`${live}.support_intent(coalesce(NULLIF(financing_request.value,'silent'),m.text))`)
    const extensionMarker=financingMarker.replaceAll(`${live}.support_intent(coalesce(NULLIF(financing_request.value,'silent'),`,`${live}.support_intent(coalesce(extension_request.value,NULLIF(financing_request.value,'silent'),`)
    const birthPromptMarker=signature===promptMatches?marker.replaceAll('a.sent_at',birthPromptTimeEnd):marker
    if(!current.includes(marker)&&!current.includes(financingMarker)&&!current.includes(extensionMarker)&&!current.includes(birthPromptMarker))throw Error('Sara identity continuity route drift: '+signature)
    if(signature===documentContext&&!current.includes(`${legacyDenied},${currentDenied}`))throw Error('Sara identity continuity remembered route drift')
  }
  return true
}
export async function upgradeSaraIdentityContinuity(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  if(await exists(db))return verifySaraIdentityContinuity(db)
  const plan=[]
  for(const [signature,transform] of edits){const prior=await definition(db,signature),body=transform(prior.body);if(prior.ddl.split(prior.body).length!==2||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected Sara identity continuity authority');plan.push({signature,prior,body})}
  await db.query(`CREATE FUNCTION ${inline}(raw text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $inline$${inlineBody}$inline$`)
  await db.query(`REVOKE ALL ON FUNCTION ${inlineSignature} FROM PUBLIC,${roles.join(',')}`)
  for(const {signature,prior,body} of plan){
    await db.query(prior.ddl.replace(prior.body,()=>body))
    const next=await definition(db,signature)
    if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara identity continuity permission drift')
    await updateManifest(db,signature,prior.body,body)
  }
  return verifySaraIdentityContinuity(db)
}
