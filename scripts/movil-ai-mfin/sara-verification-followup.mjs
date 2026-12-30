import {createHash} from 'node:crypto'
import {birthYearCopy,verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const guard=identity+'.birth_prompt_matches(text,text,text,uuid,uuid,text,boolean)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const offer=quote(birthYearCopy.offer)
const protectedCopies=Object.values(birthYearCopy).map(quote).join(',')
export const saraVerificationGuide='Por seguridad necesito confirmar tu identidad para esta consulta. Pulsa VALIDAR IDENTIDAD en mi mensaje anterior.'
const guidance=quote(saraVerificationGuide)

// This is a clarification about a real current offer, not a new credit
// request. Deliberately require a short, affirmative reference to repeating it.
const followQuestion=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))
 ~ '^(otra vez|de nuevo|nuevamente|por que otra vez|por que de nuevo|por que nuevamente|ya valide|pero ya valide|ya habia validado|pero ya habia validado|tengo que validar otra vez|debo validar otra vez|toca validar otra vez|tengo que validar de nuevo|por que volver a validar|por que me pide validar otra vez|por que tengo que validar de nuevo)( por favor)?$'`
const signed=alias=>`${alias}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND ${alias}."externalId"='meta:'||${alias}."metaWamid"`
const noAttachment=alias=>`(${alias}.attachment IS NULL OR ${alias}.attachment='null'::jsonb)`
const offerChallenge=(source)=>`
 JOIN ${identity}.birth_challenge ch ON ch.conversation_id=a.conversation_id AND ch.scope_ref=s AND ch.owner_revision=rev AND ch.proof_digest=proof
   AND ch.origin_key=a.origin_key AND ch.source_inbound_id=${source} AND ch.stage='offer' AND ch.consumed_at IS NULL
   AND ch.expires_at>clock_timestamp() AND ch.created_at<=clock_timestamp()
 JOIN ${identity}.birth_event ev ON ev.inbound_id=ch.source_inbound_id AND ev.conversation_id=a.conversation_id
   AND ev.scope_ref=s AND ev.owner_revision=rev AND ev.proof_digest=proof AND ev.origin_key=a.origin_key
   AND ev.action='offer' AND ev.challenge_ref=ch.challenge_ref AND ev.document_key=ch.document_key`
const latestOffer=`NOT EXISTS(SELECT FROM ${identity}.birth_challenge newer WHERE newer.conversation_id=a.conversation_id
    AND newer.scope_ref=s AND newer.owner_revision=rev AND newer.proof_digest=proof AND newer.origin_key=a.origin_key
    AND newer.consumed_at IS NULL AND newer.created_at>ch.created_at)`
const noHuman=`NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id
    AND h."createdAt" BETWEEN origin."sentAt" AND a.sent_at
    AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))`
const priorOfferValid=`t.action_kind='clarification' AND t.source_digest IS NULL AND t.document_digest IS NULL
    AND o.status IN ('delivered','read') AND o.text=${offer} AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
    AND origin.direction='inbound' AND origin."metaPhoneNumberId"=a.phone_number_id AND ${signed('origin')} AND ${noAttachment('origin')}
    AND ${signed('sent')} AND sent."sentAt" BETWEEN origin."sentAt" AND a.sent_at AND o."sendStartedAt"<=a.sent_at
    AND ${latestOffer} AND ${noHuman}`

const nativeOffer=`
 SELECT ${guidance} FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${live}.turn t ON t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
 ${offerChallenge('t.inbound_id')}
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o."userId" IS NULL
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent.direction='outbound' AND sent."conversationId"=a.conversation_id
   AND sent."metaPhoneNumberId"=a.phone_number_id AND sent."metaWamid"=o.wamid AND sent.text=o.text AND sent.author='Sara · MOVIL AI'
 JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id AND origin."conversationId"=a.conversation_id
 WHERE ${priorOfferValid} AND ${followQuestion('a.text')} AND a.sent_at>=sent."sentAt"
   AND (a.reply_to_wamid IS NULL OR a.reply_to_wamid=o.wamid)
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id AND n.id NOT IN(inbound,sent.id)
     AND ((n.direction='inbound' AND (n."sentAt",n.id)>(origin."sentAt",origin.id)) OR (n.direction='outbound' AND (n."sentAt",n.id)>(sent."sentAt",sent.id)))
     AND n."sentAt"<=a.sent_at)
 LIMIT 1`
const nativePrefix=`SELECT verification_base.inbound_id,verification_base.conversation_id,verification_base.conversation_version,verification_base.inbound_at,
 verification_base.contact_key,verification_base.inbound_wamid,
 CASE WHEN verification_followup.copy IS NOT NULL THEN 'clarification' ELSE verification_base.action_kind END,
 coalesce(verification_followup.copy,verification_base.reply_text)
 FROM (`
const nativeSuffix=`) verification_base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)
 LEFT JOIN LATERAL (SELECT followup.copy FROM (${nativeOffer}) followup(copy)
   WHERE verification_base.action_kind IN ('clarification','greeting','handoff')
     AND verification_base.reply_text NOT IN (${protectedCopies}) OFFSET 0) verification_followup ON true`

// The old predicate remains byte-for-byte equivalent for every ordinary
// click and every year response. The sole exception permits the original
// offer button after one genuine request and one delivered native guidance.
const oldIntervening=`NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id AND n.id NOT IN(inbound,sent.id)
   AND ((n.direction='inbound' AND (n."sentAt",n.id)>(origin."sentAt",origin.id)) OR (n.direction='outbound' AND (n."sentAt",n.id)>(sent."sentAt",sent.id)))
   AND n."sentAt"<=a.sent_at)`
const previousGuard=`
 SELECT EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${live}.turn t ON t.inbound_id=source_inbound AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o."userId" IS NULL
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent.direction='outbound' AND sent."conversationId"=a.conversation_id
   AND sent."metaPhoneNumberId"=a.phone_number_id AND sent."metaWamid"=o.wamid AND sent.text=o.text AND sent.author='Sara · MOVIL AI'
 JOIN public."AttentionMessage" origin ON origin.id=source_inbound AND origin."conversationId"=a.conversation_id
 WHERE t.action_kind='clarification' AND t.source_digest IS NULL AND o.status IN ('delivered','read') AND o.text=copy
 AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND (a.reply_to_wamid=o.wamid OR (NOT reply_required AND a.reply_to_wamid IS NULL))
 AND sent."sentAt" BETWEEN origin."sentAt" AND a.sent_at AND o."sendStartedAt"<=a.sent_at
 AND ${oldIntervening})
`
const allowedIntervening=`(reply_required AND copy=${offer} AND a.text='VALIDAR IDENTIDAD' AND a.reply_to_wamid=o.wamid
 AND EXISTS(SELECT FROM public."AttentionMessage" question
   ${offerChallenge('source_inbound')}
   JOIN ${live}.turn gt ON gt.inbound_id=question.id AND gt.conversation_id=a.conversation_id
     AND gt.scope_ref=s AND gt.owner_revision=rev AND gt.proof_digest=proof
   JOIN public."AttentionMetaOutbox" go ON go.id=gt.outbox_id AND go."conversationId"=a.conversation_id AND go."contactId"=a.contact_key
     AND go."phoneNumberId"=a.phone_number_id AND go."wabaId"=a.waba_id AND go."actorKey"='SYSTEM_MOVIL' AND go."authorName"='Sara · MOVIL AI' AND go."userId" IS NULL
   JOIN public."AttentionMessage" gs ON gs.id=go."messageId" AND gs."conversationId"=a.conversation_id AND gs.direction='outbound'
     AND gs."metaPhoneNumberId"=a.phone_number_id AND gs."metaWamid"=go.wamid AND gs.author='Sara · MOVIL AI' AND gs.text=go.text
   WHERE ${priorOfferValid} AND question."conversationId"=a.conversation_id AND question.direction='inbound'
     AND question."metaPhoneNumberId"=a.phone_number_id AND ${signed('question')} AND ${noAttachment('question')}
     AND question.id NOT IN(inbound,source_inbound) AND ${followQuestion('question.text')}
     AND (question."replyToWamid" IS NULL OR question."replyToWamid"=o.wamid)
     AND question."sentAt" BETWEEN sent."sentAt" AND a.sent_at
     AND gt.action_kind='clarification' AND gt.source_digest IS NULL AND gt.document_digest IS NULL
     AND go.status IN ('delivered','read') AND go.text=${guidance} AND go.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND ${signed('gs')}
     AND go."sendStartedAt" BETWEEN question."sentAt" AND a.sent_at
     AND gs."sentAt" BETWEEN question."sentAt" AND a.sent_at
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
       AND n.id NOT IN(inbound,sent.id,question.id,gs.id)
       AND ((n.direction='inbound' AND (n."sentAt",n.id)>(origin."sentAt",origin.id)) OR (n.direction='outbound' AND (n."sentAt",n.id)>(sent."sentAt",sent.id)))
       AND n."sentAt"<=a.sent_at)))`
const updatedGuard=previousGuard.replace(oldIntervening,()=>`(${oldIntervening} OR ${allowedIntervening})`)

async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,p.proconfig::text AS config,
    p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing Sara verification follow-up definition')
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}
async function patch(db,signature,prior,body){
  if(prior.body===body||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara verification follow-up baseline')
  await db.query(prior.ddl.replace(prior.body,()=>body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara verification follow-up authority changed')
  return [signature,hash(prior.body),hash(next.body)]
}
function priorNative(body){
  if(!body.includes('verified_service AS MATERIALIZED')||!body.includes('confirmed_menu')||!body.includes('movil_collections_model.context_choose('))
    throw Error('Sara verification follow-up requires the installed identified menu')
  return body
}

export async function upgradeSaraVerificationFollowup(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const currentNative=await definition(db,native),currentGuard=await definition(db,guard)
  if(currentNative.body.startsWith(nativePrefix)&&currentNative.body.endsWith(nativeSuffix)){
    priorNative(currentNative.body.slice(nativePrefix.length,-nativeSuffix.length))
    if(currentGuard.body!==updatedGuard)throw Error('Incomplete Sara verification follow-up upgrade')
    return true
  }
  if(currentNative.body.includes('verification_followup')||currentGuard.body!==previousGuard)throw Error('Unexpected Sara verification follow-up baseline')
  const nativeChange=await patch(db,native,currentNative,nativePrefix+priorNative(currentNative.body)+nativeSuffix)
  const guardChange=await patch(db,guard,currentGuard,updatedGuard)
  for(const [signature,before,after] of [nativeChange,guardChange]){
    const result=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,after,before])
    if(result.rows.length!==1)throw Error('Sara verification follow-up birth manifest mismatch')
  }
  const [signature,before,after]=nativeChange
  if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',[after,before])).rows.length!==1)
    throw Error('Sara verification follow-up voice manifest mismatch')
  if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[after,before,signature])).rows.length!==1)
    throw Error('Sara verification follow-up retry manifest mismatch')
  return verifySaraBirthyearAuth(db,{access:'active'})
}
