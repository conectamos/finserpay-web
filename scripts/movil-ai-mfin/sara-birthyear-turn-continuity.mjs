import {createHash} from 'node:crypto'
import {birthYearCopy,verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const next=identity+'.birth_next(text,text,text,uuid)'
const advance=live+'.advance_birth_challenge(text,text,text,uuid)'
const prompt=identity+'.birth_prompt_matches(text,text,text,uuid,uuid,text,boolean)'
const document=identity+'.birth_document_context(text,text,text,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const offer=quote(birthYearCopy.offer)
// Exactly one four-digit year, in the two forms already expected in WhatsApp
// and a small set of natural, unambiguous replies. No numeric substring search.
const year=raw=>`substring(translate(lower(trim(${raw})),'áéíóúñ','aeioun') from '^(?:(?:mi ano de nacimiento es|ano de nacimiento|ano|naci en)[[:blank:]]+)?([0-9]{4})[.!]?$')`
const yearAttempt=raw=>`(trim(${raw})~'^[0-9]{1,4}$' OR ${year(raw)} IS NOT NULL)`
const validate=raw=>`translate(upper(trim(${raw})),'ÁÉÍÓÚ','AEIOU')='VALIDAR IDENTIDAD'`
// Meta signs integer seconds; FINSER stores its local acknowledgement with
// sub-second precision. The exception is bounded to that exact provider second.
export const birthPromptTimeEnd=`(CASE WHEN a.sent_at=date_trunc('second',a.sent_at) THEN a.sent_at+interval '1 second'-interval '1 microsecond' ELSE a.sent_at END)`
const oldAck=`(o."acceptedAt" BETWEEN o."sendStartedAt" AND a.sent_at OR (o.status IN ('sent','delivered','read') AND o."deliveryAt" BETWEEN o."sendStartedAt" AND a.sent_at))`
const newAck=oldAck.replaceAll('a.sent_at',birthPromptTimeEnd)

function once(body,before,after){
  if(body.split(before).length!==2)throw Error('Unexpected Sara birth-year turn baseline: '+before.slice(0,100))
  return body.replace(before,()=>after)
}
function editPrompt(body){
  body=once(body,oldAck,newAck)
  body=once(body,`\n AND sent."sentAt" BETWEEN origin."sentAt" AND a.sent_at AND o."sendStartedAt"<=a.sent_at`,
    `\n AND sent."sentAt" BETWEEN origin."sentAt" AND ${birthPromptTimeEnd} AND o."sendStartedAt"<=${birthPromptTimeEnd}
 AND origin.direction='inbound' AND origin."metaPhoneNumberId"=a.phone_number_id AND origin."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
 AND origin."externalId"='meta:'||origin."metaWamid" AND sent."externalId"='meta:'||o.wamid
 AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id
   AND h."createdAt" BETWEEN origin."sentAt" AND ${birthPromptTimeEnd} AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))`)
  // Preserve the existing signed exception for a user asking why they must
  // validate again. For the direct path, reject ambiguous additional messages
  // in the same provider second rather than ordering random UUIDs as a clock.
  const old=`n.id NOT IN(inbound,sent.id)\n   AND ((n.direction='inbound' AND (n."sentAt",n.id)>(origin."sentAt",origin.id)) OR (n.direction='outbound' AND (n."sentAt",n.id)>(sent."sentAt",sent.id)))\n   AND n."sentAt"<=a.sent_at`
  const replacement=`n.id NOT IN(inbound,sent.id,origin.id)
   AND ((n.direction='inbound' AND n."sentAt">=origin."sentAt") OR (n.direction='outbound' AND n."sentAt">=sent."sentAt"))
   AND NOT (n.direction='inbound' AND n."sentAt"=origin."sentAt" AND n."sentAt"=date_trunc('second',n."sentAt")
     AND EXISTS(SELECT FROM ${live}.turn before_turn
       JOIN public."AttentionMetaOutbox" before_out ON before_out.id=before_turn.outbox_id
       JOIN public."AttentionMessage" before_msg ON before_msg.id=before_out."messageId"
       WHERE before_turn.inbound_id=n.id AND before_turn.conversation_id=a.conversation_id
         AND before_turn.scope_ref=s AND before_turn.owner_revision=rev AND before_turn.proof_digest=proof
         AND before_turn.action_kind='request-document' AND before_out."conversationId"=a.conversation_id
         AND before_out."contactId"=a.contact_key AND before_out."phoneNumberId"=a.phone_number_id AND before_out."wabaId"=a.waba_id
         AND before_out."actorKey"='SYSTEM_MOVIL' AND before_out."authorName"='Sara · MOVIL AI' AND before_out."userId" IS NULL
         AND before_out.status IN ('accepted','sent','delivered','read') AND before_out."acceptedAt" IS NOT NULL
         AND before_out."sendStartedAt">=n."sentAt" AND before_out."acceptedAt">=before_out."sendStartedAt"
         AND before_out."acceptedAt"<n."sentAt"+interval '1 second'
         AND before_out.wamid=origin."replyToWamid" AND before_out.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
         AND before_msg."conversationId"=a.conversation_id AND before_msg.direction='outbound' AND before_msg."metaPhoneNumberId"=a.phone_number_id
         AND before_msg."metaWamid"=before_out.wamid AND before_msg."externalId"='meta:'||before_out.wamid
         AND before_msg.author='Sara · MOVIL AI' AND before_msg.text=before_out.text
         AND n."metaPhoneNumberId"=a.phone_number_id AND n."externalId"='meta:'||n."metaWamid" AND n."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'))
   AND n."sentAt"<=${birthPromptTimeEnd}`
  return once(body,old,replacement)
}
function editNext(body){
  body=once(body,'WHERE c.consumed_at IS NULL AND c.expires_at>clock_timestamp()',
    `WHERE c.consumed_at IS NULL AND c.created_at>clock_timestamp()-interval '24 hours'`)
  body=once(body,`CASE c.stage WHEN 'offer' THEN 'ask-year' ELSE 'retry' END AS action`,
    `CASE WHEN c.expires_at<=clock_timestamp() THEN 'offer' WHEN c.stage='offer' AND ${validate('a.text')} THEN 'ask-year' ELSE 'retry' END AS action`)
  body=once(body,`(c.stage='offer' AND a.text='VALIDAR IDENTIDAD' AND ${identity}.birth_prompt_matches(s,rev,proof,inbound,c.source_inbound_id,${offer},true))`,
    `(c.stage='offer' AND (${validate('a.text')} OR ${yearAttempt('a.text')}) AND ${identity}.birth_prompt_matches(s,rev,proof,inbound,c.source_inbound_id,${offer},a.reply_to_wamid IS NOT NULL))`)
  body=once(body,`(c.stage='year' AND trim(a.text)~'^[0-9]{1,4}$' AND e.action IN ('ask-year','retry')`,
    `(c.stage='year' AND ${yearAttempt('a.text')} AND e.action IN ('ask-year','retry')`)
  return once(body,`trim(a.text)~'^[0-9]{4}$' OR a.text='VALIDAR IDENTIDAD'`,`${year('a.text')} IS NOT NULL OR ${validate('a.text')}`)
}
function editAdvance(body){
  body=once(body,`AND trim(a.text)~'^[0-9]{4}$' THEN`,`AND ${year('a.text')} IS NOT NULL THEN`)
  return once(body,'=trim(a.text)::int;',`=(${year('a.text')})::int;`)
}
function editDocument(body){
  // A same-second document may follow a committed, signed prompt. Without
  // the quoted reference or a uniquely proven prior prompt, keep it ambiguous.
  const old=`AND m."sentAt"<a.sent_at ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1`
  const replacement=`AND (m."sentAt"<a.sent_at OR (m."sentAt"=a.sent_at AND a.sent_at=date_trunc('second',a.sent_at)
     AND EXISTS(SELECT FROM ${live}.turn prompt_turn JOIN public."AttentionMetaOutbox" prompt_out ON prompt_out.id=prompt_turn.outbox_id
       WHERE prompt_turn.inbound_id=m.id AND prompt_turn.conversation_id=a.conversation_id AND prompt_turn.scope_ref=s
         AND prompt_turn.owner_revision=rev AND prompt_turn.proof_digest=proof AND prompt_out."conversationId"=a.conversation_id
         AND prompt_out."contactId"=a.contact_key AND prompt_out."phoneNumberId"=a.phone_number_id AND prompt_out."wabaId"=a.waba_id
         AND prompt_out."actorKey"='SYSTEM_MOVIL' AND prompt_out."authorName"='Sara · MOVIL AI' AND prompt_out."userId" IS NULL
         AND prompt_out.status IN ('accepted','sent','delivered','read') AND prompt_out."acceptedAt" IS NOT NULL
         AND prompt_out."sendStartedAt" BETWEEN m."sentAt" AND ${birthPromptTimeEnd}
         AND (a.reply_to_wamid=prompt_out.wamid OR a.reply_to_wamid IS NULL AND NOT EXISTS(
           SELECT FROM public."AttentionMessage" ambiguous WHERE ambiguous."conversationId"=a.conversation_id
             AND ambiguous.direction='inbound' AND ambiguous.id NOT IN(m.id,inbound) AND ambiguous."sentAt"=a.sent_at)))))
   ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1`
  body=once(body,old,replacement)
  // Only the directly preceding, independently signed/document-requested
  // response gets the timestamp-precision adjustment.
  body=once(body,`AND p."sentAt">=a.sent_at-interval '10 minutes' AND o.status IN ('accepted','sent','delivered','read') AND o."messageId" IS NOT NULL AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'\n AND ${oldAck}`,
    `AND p."sentAt">=a.sent_at-interval '10 minutes' AND o.status IN ('accepted','sent','delivered','read') AND o."messageId" IS NOT NULL AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'\n AND ${newAck}`)
  body=body.replace(`AND actual."sentAt" BETWEEN o."sendStartedAt" AND a.sent_at)`,
    `AND actual."sentAt" BETWEEN o."sendStartedAt" AND ${birthPromptTimeEnd})`)
  body=once(body,`AND t.conversation_id=a.conversation_id AND o."sendStartedAt"<=a.sent_at`,
    `AND t.conversation_id=a.conversation_id AND o."sendStartedAt"<=${birthPromptTimeEnd}`)
  // The later original direct guard may repeat the same upper bound.
  return body.replace(`AND o."sendStartedAt"<=a.sent_at\n ), current_document`, `AND o."sendStartedAt"<=${birthPromptTimeEnd}\n ), current_document`)
}
const edits=[
  [prompt,editPrompt,newAck],[next,editNext,'CASE WHEN c.expires_at<=clock_timestamp() THEN'],
  [advance,editAdvance,`=(${year('a.text')})::int;`],[document,editDocument,'prompt_turn.inbound_id=m.id']
]
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
    FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
  if(rows.length!==1)throw Error('Missing Sara birth-year turn definition')
  return rows[0]
}
export async function verifySaraBirthyearTurnContinuity(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  for(const [signature,,marker] of edits)if(!(await definition(db,signature)).body.includes(marker))throw Error('Missing Sara birth-year turn continuity: '+signature)
  return true
}
export async function upgradeSaraBirthyearTurnContinuity(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const plan=[]
  for(const [signature,transform,marker] of edits){
    const prior=await definition(db,signature),installed=prior.body.includes(marker)
    plan.push({signature,prior,installed,body:installed?prior.body:transform(prior.body)})
  }
  if(plan.some(item=>item.installed!==plan[0].installed))throw Error('Partial Sara birth-year turn continuity migration')
  if(!plan[0].installed)for(const {signature,prior,body} of plan){
    if(prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara birth-year turn authority')
    await db.query(prior.ddl.replace(prior.body,()=>body))
    const actual=await definition(db,signature)
    if(actual.body!==body||JSON.stringify(actual.authority)!==JSON.stringify(prior.authority))throw Error('Sara birth-year turn permission drift')
    const {rows}=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(body),hash(prior.body)])
    if(rows.length!==1)throw Error('Sara birth-year turn manifest drift')
  }
  return verifySaraBirthyearTurnContinuity(db)
}
