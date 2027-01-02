import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const helper=identity+'.sara_financing_context'
const signature=helper+'(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const support=live+'.support_intent(text)',topic=live+'.account_question_topic(text)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const q=value=>"'"+value.replaceAll("'","''")+"'"
const hash=value=>createHash('sha256').update(value).digest('hex')
const normalize=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const financingWords='(^| )(interes(?:es)?|ineteres|interece(?:s)?|costo(?:s)? de (la )?financiacion|costo financiero|tasa de interes)( |$)'
const financeQuestion='(^| )(por que|porque|como|cuanto|cual|no entiendo|no comprendo|explica|explicame|tanto|tan alto|tantos|muy alto|que solucion|quiero saber|me cobra|me cobran)( |$)'
const explicit=raw=>`(length(coalesce(${raw},'')) BETWEEN 1 AND 480 AND NOT ${live}.natural_extension_request(${raw})
 AND (${normalize(raw)}~${q('^(?:el |los |tanto )?(?:interes(?:es)?|ineteres|interece(?:s)?|tasa de interes)$')}
 OR (${normalize(raw)}~${q(financingWords)} AND ${normalize(raw)}~${q(financeQuestion)})))`
const concern=raw=>`(${explicit(raw)} OR ${normalize(raw)}~'^(?:(?:no entiendo|no comprendo) )?(?:por que|porque|como) (?:se )?(?:sube|subio|aumenta|aumento|incrementa|incremento|cuesta|vale|sale)(?: tanto| tan caro| tanto el credito)?$')`
const fragment=raw=>`(${normalize(raw)} IN ('tanto','que solucion','que solucion puede haber','puede haber','puede aver','si el celular','el celular','eso','y eso','como asi','entonces que','ineteres','interes','intereses')
 OR ${normalize(raw)}~'^(?:el celular )?(?:estaba|costaba|valia|me dijeron que estaba) (?:en |por )?[0-9]+(?: [0-9]+){0,3}(?: mil| millones?| pesos)?$')`
const weak=raw=>`(${fragment(raw)} AND ${normalize(raw)} NOT IN ('que solucion','que solucion puede haber','como asi','entonces que'))`
const possible=raw=>`(${concern(raw)} OR ${fragment(raw)})`
const canonical='por que tanto interes del credito'
export const financingCopyPrefix='Entiendo tu duda. El total de las cuotas pendientes'
const signed=(m,a)=>`${m}.direction='inbound' AND ${m}."metaPhoneNumberId"=${a}.phone_number_id AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(${m}."metaWamid")<=506
 AND ${m}."externalId"='meta:'||${m}."metaWamid" AND (${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
const proven=(t,o,origin,confirmed,a)=>`${t}.conversation_id=${a}.conversation_id AND ${t}.scope_ref=s AND ${t}.owner_revision=rev AND ${t}.proof_digest=proof
 AND ${origin}."conversationId"=${a}.conversation_id AND ${origin}.direction='inbound'
 AND ${t}.action_kind='balance' AND ${t}.source_digest IS NOT NULL AND ${t}.document_digest IS NULL
 AND ${o}."conversationId"=${a}.conversation_id AND ${o}."phoneNumberId"=${a}.phone_number_id AND ${o}."wabaId"=${a}.waba_id
 AND ${o}."contactId"=${a}.contact_key AND ${o}."actorKey"='SYSTEM_MOVIL' AND ${o}."userId" IS NULL AND ${o}."authorName"='Sara · MOVIL AI'
 AND ${o}.status IN ('accepted','sent','delivered','read') AND ${o}.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
 AND ${o}."sendStartedAt" BETWEEN ${origin}."sentAt" AND ${a}.sent_at
 AND ${confirmed}."conversationId"=${a}.conversation_id AND ${confirmed}.direction='outbound' AND ${confirmed}.author='Sara · MOVIL AI'
 AND ${confirmed}."metaPhoneNumberId"=${a}.phone_number_id AND ${confirmed}."metaWamid"=${o}.wamid AND ${confirmed}."externalId"='meta:'||${o}.wamid AND ${confirmed}.text=${o}.text
 AND ${confirmed}."sentAt" BETWEEN ${origin}."sentAt" AND ${a}.sent_at`

// Reconstruct only a short exchange after a source-backed balance reply. A
// new subject, human intervention or unrelated fragment ends this context.
// The result is a bounded intent, never the historic credit data or amount.
const body=`
 WITH current_text AS MATERIALIZED (SELECT m.* FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound'
   AND (${possible('m.text')})),
 active AS MATERIALIZED (SELECT a.*,m.id AS current_id FROM current_text m JOIN ${identity}.birth_inbound(s,rev,proof,inbound) a
   ON a.conversation_id=m."conversationId" AND ${signed('m','a')}),
 prior_balance AS MATERIALIZED (SELECT a.*,confirmed."sentAt" AS reply_at,confirmed.id AS reply_id FROM active a CROSS JOIN LATERAL (
   SELECT c.id,c."sentAt" FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
   JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id JOIN public."AttentionMessage" c ON c.id=o."messageId"
   WHERE ${proven('t','o','origin','c','a')} AND o.text NOT LIKE ${q(financingCopyPrefix+'%')}
     AND (c."sentAt",c.id)<(a.sent_at,a.current_id) AND c."sentAt">=a.sent_at-interval '30 minutes'
   ORDER BY c."sentAt" DESC,c.id DESC LIMIT 1) confirmed),
 inquiry AS MATERIALIZED (SELECT a.*,h.id AS inquiry_id,h."sentAt" AS inquiry_at FROM prior_balance a CROSS JOIN LATERAL (
   SELECT m.id,m."sentAt" FROM public."AttentionMessage" m WHERE m."conversationId"=a.conversation_id AND ${signed('m','a')}
     AND (m."sentAt",m.id)>(a.reply_at,a.reply_id) AND (m."sentAt",m.id)<=(a.sent_at,a.current_id)
     AND m."sentAt">=a.sent_at-interval '10 minutes' AND ${concern('m.text')}
   ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) h
   WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
     AND (n."sentAt",n.id)>(h."sentAt",h.id) AND (n."sentAt",n.id)<(a.sent_at,a.current_id)
     AND ((n.direction='inbound' AND NOT coalesce((${signed('n','a')} AND ${possible('n.text')}),false))
          OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
   AND NOT EXISTS(SELECT FROM public."AttentionAudit" e WHERE e."conversationId"=a.conversation_id
     AND e."createdAt" BETWEEN a.reply_at AND a.sent_at AND e.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')))
 SELECT CASE WHEN ${weak('a.text')} AND EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
    JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id JOIN public."AttentionMessage" c ON c.id=o."messageId"
    WHERE ${proven('t','o','origin','c','a')} AND o.text LIKE ${q(financingCopyPrefix+'%')}
      AND (c."sentAt",c.id)>(a.reply_at,a.reply_id) AND (c."sentAt",c.id)<(a.sent_at,a.current_id))
   THEN 'silent' ELSE ${q(canonical)} END FROM inquiry a
`

const value=(raw,id)=>`CASE WHEN ${possible(raw)} THEN ${helper}(s,rev,proof,${id}) END`
const requestValue="NULLIF(financing_request.value,'silent')"
const lateral=`CROSS JOIN LATERAL (SELECT ${value('m.text','inbound')} AS value OFFSET 0) financing_request`
const silentGuard=`AND (${value('current_message.text','current_message.id')}) IS DISTINCT FROM 'silent'`
const extensionTopicPrefix=`SELECT CASE WHEN ${live}.natural_extension_request(raw) THEN NULL WHEN `
const supportPrefix=`SELECT CASE WHEN ${explicit('raw')} THEN 'balance' WHEN `
const topicPrefix=extensionTopicPrefix+`${explicit('raw')} THEN 'financing-cost' WHEN `

function replaceExact(sql,before,after,count=1){
 if(sql.split(before).length!==count+1)throw Error('Unexpected financing-context baseline: '+before.slice(0,95))
 return sql.replaceAll(before,()=>after)
}
function replacePresent(sql,before,after){
 if(!sql.includes(before))throw Error('Missing financing-context anchor: '+before.slice(0,95))
 return sql.replaceAll(before,()=>after)
}
function transformNative(sql){
 const policy=`CROSS JOIN LATERAL ${live}.policy(CASE WHEN `
 sql=replaceExact(sql,policy,`${lateral}\n ${policy}${requestValue} IS NOT NULL THEN ${requestValue} WHEN `)
 sql=replacePresent(sql,`${live}.support_intent(m.text)`,`${live}.support_intent(coalesce(${requestValue},m.text))`)
 sql=replacePresent(sql,`${live}.support_intent(coalesce(CASE WHEN `,`${live}.support_intent(coalesce(${requestValue},CASE WHEN `)
 if(!sql.includes("WHERE image_ctx.value IS DISTINCT FROM 'pending' AND image_ctx.value IS DISTINCT FROM 'reviewed-ack'")||!sql.includes('current_message.id'))
   throw Error('Financing context requires the current conversation-state boundary')
 return sql.trimEnd()+'\n '+silentGuard+'\n'
}
function transformBundle(sql){
 const join='JOIN public."AttentionMessage" m ON m.id=k.inbound_id'
 sql=replaceExact(sql,join,join+'\n       '+lateral)
 const last=`${identity}.sara_payment_turn(s,rev,proof,m.id,m.text)->>'query',m.text)`
 sql=replaceExact(sql,last,`${requestValue},${last}`,2)
 sql=replacePresent(sql,`${live}.support_intent(m.text)`,`${live}.support_intent(coalesce(${requestValue},m.text))`)
 return sql
}
function transformActive(sql){
 const raw='ELSE a.text END'
 return replacePresent(sql,raw,`ELSE coalesce(NULLIF(${value('a.text','inbound')},'silent'),a.text) END`)
}
const edits=[
 [support,sql=>replaceExact(sql,'SELECT CASE WHEN ',supportPrefix)],
 [topic,sql=>replaceExact(sql,extensionTopicPrefix,topicPrefix)],
 [active,transformActive],[native,transformNative],[bundle,transformBundle]
]

async function definition(db,name){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
  p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,
  p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
  FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[name])
 if(rows.length!==1)throw Error('Missing financing-context definition: '+name)
 const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
const exists=async db=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[signature])).rows[0]?.present===true

export async function verifySaraFinancingContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(!await exists(db))throw Error('Missing financing-context migration')
 const current=await definition(db,signature)
 const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
   FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])
 if(current.body!==body||current.authority.definer||current.authority.config!=='{search_path=pg_catalog}'||current.authority.volatility!=='s'||!acl?.private||!acl.owner_only)
   throw Error('Financing-context helper authority drift')
 const candidate=await definition(db,native),reader=await definition(db,bundle),session=await definition(db,active)
 if(candidate.body.split(lateral).length!==2||!candidate.body.includes(silentGuard)||reader.body.split(lateral).length!==2||
   !session.body.includes(value('a.text','inbound'))||!(await definition(db,support)).body.includes(supportPrefix)||!(await definition(db,topic)).body.includes(topicPrefix))
   throw Error('Financing-context protected routing drift')
 const {rows:[m]}=await db.query(`SELECT m.native_sha=$1 AND r.function_sha=$1 AND b.functions#>>ARRAY[$2,'sha']=$1
   AND b.functions#>>ARRAY[$3,'sha']=$4 AND b.functions#>>ARRAY[$5,'sha']=$6 AS exact FROM movil_audio.manifest m CROSS JOIN movil_audio.owner_retry_manifest r
   CROSS JOIN ${identity}.birth_manifest b WHERE r.signature=$2 AND b.singleton AND b.active`,[hash(candidate.body),native,bundle,hash(reader.body),active,hash(session.body)])
 if(m?.exact!==true)throw Error('Financing-context manifests drift')
 const {rows:[classification]}=await db.query(`SELECT ${live}.support_intent('No entiendo por qué tanto interés')='balance' AS intent,
   ${live}.account_question_topic('No entiendo por qué tanto interés')='financing-cost' AS topic,
   ${identity}.birth_topic('No entiendo por qué tanto interés')='financing-cost' AS session,
   ${live}.account_question_topic('Quiero prórroga') IS NULL AS extension`)
 if(!classification||Object.values(classification).some(value=>value!==true))throw Error('Financing-context classification drift')
 return true
}

/** The context supplies only an intent; the existing native reader retains
 * responsibility for the credit, identity, amounts, digests and permissions. */
export async function upgradeSaraFinancingContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db))return verifySaraFinancingContext(db)
 const plan=[]
 for(const [name,transform] of edits){
   const prior=await definition(db,name),next=transform(prior.body)
   if(prior.body===next||prior.ddl.split(prior.body).length!==2||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected financing-context migration baseline')
   plan.push({name,prior,next})
 }
 await db.query(`CREATE FUNCTION ${helper}(s text,rev text,proof text,inbound uuid) RETURNS text
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $financing$${body}$financing$`)
 await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 for(const {name,prior,next} of plan){
   await db.query(prior.ddl.replace(prior.body,()=>next))
   const current=await definition(db,name)
   if(current.body!==next||JSON.stringify(current.authority)!==JSON.stringify(prior.authority))throw Error('Financing-context function authority changed')
   const hashes=[hash(next),hash(prior.body)]
   if([active,bundle,native].includes(name)&&((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
     WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[name,...hashes])).rows.length!==1))throw Error('Financing-context birth manifest changed')
   if(name===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
     (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))
     throw Error('Financing-context native manifests changed')
 }
 return verifySaraFinancingContext(db)
}
