import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity', live='movil_collections_live'
const helper=identity+'.sara_identity_same_second'
const helperSignature=helper+'(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const observe=live+'.observe(text,text,text)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const hash=value=>createHash('sha256').update(value).digest('hex')

// Meta's inbound clock reports whole seconds, while FINSER's accepted outbound
// has subsecond precision. A unique, signed prior identity prompt can explain
// that narrow apparent reversal. No other inbound or outbound is ignored.
const body=`
 WITH active AS MATERIALIZED (SELECT a.* FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
   WHERE a.sent_at=date_trunc('second',a.sent_at) AND length(a.text)<=160),
 document_prompt AS MATERIALIZED (
   SELECT d.request_inbound_id AS prior_id,'request-document'::text AS kind FROM active a
   CROSS JOIN LATERAL ${identity}.birth_document_context(s,rev,proof,inbound) d
   WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND d.document_inbound_id=inbound AND d.request_inbound_id<>inbound
 ), year_prompt AS MATERIALIZED (
   SELECT c.source_inbound_id AS prior_id,'clarification'::text AS kind FROM active a
   JOIN ${identity}.birth_challenge c ON c.conversation_id=a.conversation_id AND c.scope_ref=s AND c.owner_revision=rev
     AND c.proof_digest=proof AND c.origin_key=a.origin_key AND c.created_at>a.sent_at-interval '24 hours'
     AND c.source_inbound_id<>inbound
   JOIN ${identity}.birth_event e ON e.inbound_id=c.source_inbound_id AND e.conversation_id=a.conversation_id
     AND e.scope_ref=s AND e.owner_revision=rev AND e.proof_digest=proof AND e.origin_key=a.origin_key
   WHERE (translate(lower(trim(a.text)),'áéíóúñ','aeioun')~'^(?:(?:mi ano de nacimiento es|ano de nacimiento|ano|naci en)[[:blank:]]+)?[0-9]{1,4}[.!]?$'
     OR translate(lower(trim(a.text)),'áéíóúñ','aeioun')='validar identidad')
     AND e.action IN ('offer','ask-year','retry')
     AND ${identity}.birth_prompt_matches(s,rev,proof,inbound,c.source_inbound_id,${identity}.birth_copy(e.action),a.reply_to_wamid IS NOT NULL)
 ), prior AS (SELECT * FROM document_prompt UNION SELECT * FROM year_prompt),
 exact AS MATERIALIZED (
   SELECT DISTINCT t.inbound_id AS prior_id,o."messageId" AS outbound_id
   FROM active a CROSS JOIN prior p
   JOIN ${live}.turn t ON t.inbound_id=p.prior_id AND t.action_kind=p.kind AND t.source_digest IS NULL
     AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
   JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id
     AND o."contactId"=a.contact_key AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
     AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
     AND o.status IN ('accepted','sent','delivered','read') AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
     AND o."sendStartedAt">=a.sent_at AND o."sendStartedAt"<a.sent_at+interval '1 second'
     AND (a.reply_to_wamid IS NULL OR a.reply_to_wamid=o.wamid)
   JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id AND origin."conversationId"=a.conversation_id
     AND origin.direction='inbound' AND origin."metaPhoneNumberId"=a.phone_number_id AND origin."externalId"='meta:'||origin."metaWamid"
     AND origin."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND origin."sentAt"<=a.sent_at
   JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=a.conversation_id
     AND sent.direction='outbound' AND sent.author='Sara · MOVIL AI' AND sent."metaPhoneNumberId"=a.phone_number_id
     AND sent."metaWamid"=o.wamid AND sent."externalId"='meta:'||o.wamid AND sent.text=o.text
     AND sent."sentAt">=a.sent_at AND sent."sentAt"<a.sent_at+interval '1 second'
   WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" competing WHERE competing."conversationId"=a.conversation_id
     AND competing."sentAt">=a.sent_at AND competing."sentAt"<a.sent_at+interval '1 second'
     AND competing.id NOT IN(inbound,origin.id,sent.id))
 ) SELECT ARRAY[prior_id,outbound_id] FROM exact WHERE (SELECT count(*) FROM exact)=1
`
const signatureAnchor=(message,other)=>`CASE WHEN ${message}."sentAt"=date_trunc('second',${message}."sentAt")
 AND ${other}."sentAt">=${message}."sentAt" AND ${other}."sentAt"<${message}."sentAt"+interval '1 second'
 THEN ${other}.id=ANY(coalesce(${helper}(s,rev,proof,${message}.id),ARRAY[]::uuid[])) ELSE false END`
function replace(body,before,after){
 if(body.split(before).length!==2)throw Error('Unexpected Sara same-second baseline: '+before)
 return body.replace(before,()=>after)
}
function editNative(body){
 body=replace(body,`(n.direction='inbound' AND (n."sentAt",CASE WHEN n.text=`,`(n.direction='inbound' AND NOT (${signatureAnchor('m','n')}) AND (n."sentAt",CASE WHEN n.text=`)
 return replace(body,`(n.direction='outbound' AND n."sentAt">=m."sentAt" AND NOT `,`(n.direction='outbound' AND n."sentAt">=m."sentAt" AND NOT (${signatureAnchor('m','n')}) AND NOT `)
}
function editObserve(body){
 const order=`ORDER BY CASE WHEN m.text='[Edición de mensaje pendiente de confirmación]' THEN 2 WHEN m.text~'^Cédula corregida: ([0-9]{5,12})$' THEN 1 ELSE 0 END DESC,m.id DESC LIMIT 1) latest`
 const prefer=`CASE WHEN m."sentAt"=date_trunc('second',m."sentAt") AND EXISTS(SELECT FROM public."AttentionMessage" same_second
   WHERE same_second."conversationId"=c.id AND same_second.direction='outbound' AND same_second."sentAt">=m."sentAt"
     AND same_second."sentAt"<m."sentAt"+interval '1 second') THEN ${helper}(s,rev,proof,m.id) IS NOT NULL ELSE false END DESC`
 body=replace(body,order,order.replace('END DESC,m.id','END DESC,'+prefer+',m.id'))
 return replace(body,`AND n.direction='outbound' AND n."sentAt">=latest."sentAt" AND NOT `,`AND n.direction='outbound' AND n."sentAt">=latest."sentAt" AND NOT (${signatureAnchor('latest','n')}) AND NOT `)
}
const edits=[[native,editNative],[observe,editObserve]]
async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
 FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing Sara same-second definition')
 return rows[0]
}
export async function verifySaraBirthyearSameSecond(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const actual=await definition(db,helperSignature)
 const [permissions]=(await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private FROM unnest($2::text[]) role`,[helperSignature,roles])).rows
 if(actual.body!==body||actual.authority.prosecdef||actual.authority.provolatile!=='s'||!permissions?.private)throw Error('Sara same-second proof drift')
 for(const [signature] of edits)if(!(await definition(db,signature)).body.includes(helper+'(s,rev,proof,'))throw Error('Missing Sara same-second guard')
 return true
}
export async function upgradeSaraBirthyearSameSecond(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if((await db.query('SELECT to_regprocedure($1) IS NOT NULL AS found',[helperSignature])).rows[0].found)return verifySaraBirthyearSameSecond(db)
 const plan=[]
 for(const [signature,edit] of edits){const before=await definition(db,signature);plan.push({signature,before,after:edit(before.body)})}
 await db.query(`CREATE FUNCTION ${helper}(s text,rev text,proof text,inbound uuid) RETURNS uuid[] LANGUAGE sql STABLE SET search_path=pg_catalog AS $same_second$${body}$same_second$`)
 await db.query(`REVOKE ALL ON FUNCTION ${helperSignature} FROM PUBLIC,${roles.join(',')}`)
 for(const {signature,before,after} of plan){
  if(before.ddl.split(before.body).length!==2)throw Error('Unexpected same-second function authority')
  await db.query(before.ddl.replace(before.body,()=>after))
  const actual=await definition(db,signature)
  if(actual.body!==after||JSON.stringify(actual.authority)!==JSON.stringify(before.authority))throw Error('Same-second grant drift')
  const {rows:[manifest]}=await db.query(`SELECT functions#>>ARRAY[$1,'sha'] AS sha FROM ${identity}.birth_manifest WHERE singleton AND active`,[signature])
  if(!manifest||manifest.sha!==null&&manifest.sha!==hash(before.body))throw Error('Same-second birth manifest drift')
  if(manifest.sha!==null&&(await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false) WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(after),hash(before.body)])).rows.length!==1)throw Error('Same-second birth manifest update drift')
  if(signature===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',[hash(after),hash(before.body)])).rows.length!==1||
    (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[hash(after),hash(before.body),native])).rows.length!==1))throw Error('Same-second native manifest drift')
 }
 return verifySaraBirthyearSameSecond(db)
}
