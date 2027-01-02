import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const helper=identity+'.sara_extension_conversation_context'
const signature=helper+'(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const reader=identity+'.read_bundle(text,text,text,uuid,uuid)'
const document=identity+'.birth_document_context(text,text,text,uuid)'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const canonical='quiero una prorroga'
const normalize=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúüñ','aeiouun'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const date='(?:(?:el |la )?(?:dia )?(?:0?[1-9]|[12][0-9]|3[01]|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|lunes|martes|miercoles|jueves|viernes|sabado|domingo)(?: de [[:alpha:]]{3,12})?|(?:pasado )?manana|hoy|fin de mes|quincena|la proxima semana|ese dia)'
const payment='(?:me pagan|me consignan|nos pagan|nos consignan|recibo (?:mi |la )?(?:quincena|nomina|salario)|(?:ya )?(?:puedo|podria|voy a poder) (?:pagar|abonar))'
const hardship='(?:no me han pagado|todavia no me pagan|aun no me pagan|no tengo (?:plata|dinero)|no alcanzo a pagar|no puedo pagar(?: hoy| manana)?|se (?:me )?atraso (?:el pago|la quincena|mi salario))'
const fragmentPattern='^(?:(?:si |claro |es que |pues |por que |porque )?(?:'+payment+'(?: '+date+')?|'+date+' '+payment+'|(?:hasta|para) '+date+'(?: '+payment+')?|'+hardship+')(?: por favor)?|(?:hasta|para) '+date+')$'
const fragment=raw=>`(length(coalesce(${raw},'')) BETWEEN 3 AND 160 AND ${normalize(raw)}~${quote(fragmentPattern)})`
const continueText=raw=>`(${fragment(raw)} OR ${normalize(raw)} IN ('si','por favor','porfa','claro','correcto','es que'))`
const value=(raw,id)=>`CASE WHEN ${fragment(raw)} THEN ${helper}(s,rev,proof,${id}) END`
const signed=(m,a)=>`${m}.direction='inbound' AND ${m}."metaPhoneNumberId"=${a}.phone_number_id AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(${m}."metaWamid")<=506 AND ${m}."externalId"='meta:'||${m}."metaWamid" AND (${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
const oldExtensionInfo='Las prórrogas de FINSER PAY son de uno o dos días a partir del vencimiento original de la cuota, siempre que el crédito cumpla las condiciones. Si quieres solicitarla, dime que deseas una prórroga y revisamos.'
const oldGeneric='Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'

// Recover an operational request only from this signed conversation. The
// result is the existing request intent, not a selection or payment date.
const body=`
 WITH current_text AS MATERIALIZED (SELECT m.id,m."conversationId" FROM public."AttentionMessage" m
   WHERE m.id=inbound AND m.direction='inbound' AND ${fragment('m.text')}),
 active AS MATERIALIZED (
   SELECT a.conversation_id,a.contact_key,a.phone_number_id,a.waba_id,a.sent_at,m.id AS current_id FROM current_text m
     JOIN ${identity}.birth_inbound(s,rev,proof,inbound) a ON a.conversation_id=m."conversationId"
   UNION ALL
   SELECT c.id,b."contactId",a.phone_number_id,a.waba_id,m."sentAt",m.id FROM current_text current
     JOIN public."AttentionMessage" m ON m.id=current.id JOIN public."AttentionConversation" c ON c.id=m."conversationId"
     CROSS JOIN ${live}.authorized(s,rev,proof) a
     JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
     WHERE NOT ${identity}.birth_enabled() AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
       AND b."contactId"~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=b."contactId" AND ${signed('m','a')}
       AND m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
       AND (SELECT count(*) BETWEEN 1 AND 2 AND count(*) FILTER (WHERE x."contactId"=b."contactId")=1
         AND bool_and(x."phoneNumberId" IS NOT DISTINCT FROM a.phone_number_id AND x."wabaId" IS NOT DISTINCT FROM a.waba_id
           AND (x."contactId"=b."contactId" OR (c.phone='+'||b."contactId" AND x."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')))
         FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id)
       AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" own_binding JOIN public."AttentionMetaBinding" other_binding
         ON other_binding."phoneNumberId"=a.phone_number_id AND other_binding."contactId"=own_binding."contactId"
         WHERE own_binding."conversationId"=c.id AND other_binding."conversationId" IS DISTINCT FROM c.id)),
 request AS MATERIALIZED (
   SELECT a.*,p.id AS prior_id,p."sentAt" AS prior_at FROM active a CROSS JOIN LATERAL (
     SELECT m.id,m."sentAt" FROM public."AttentionMessage" m
     WHERE m."conversationId"=a.conversation_id AND ${signed('m','a')}
       AND m."sentAt" BETWEEN a.sent_at-interval '10 minutes' AND a.sent_at
       AND m."sentAt"<a.sent_at AND (${live}.natural_extension_request(m.text) OR EXISTS(
         SELECT FROM ${live}.turn prior_turn JOIN public."AttentionMetaOutbox" prior_out ON prior_out.id=prior_turn.outbox_id
         JOIN public."AttentionMessage" confirmed ON confirmed.id=prior_out."messageId"
         WHERE prior_turn.inbound_id=m.id AND prior_turn.conversation_id=a.conversation_id
           AND prior_turn.scope_ref=s AND prior_turn.owner_revision=rev AND prior_turn.proof_digest=proof
           AND ((prior_turn.action_kind='clarification' AND prior_turn.source_digest IS NULL AND prior_out.text=${quote(oldExtensionInfo)})
             OR (prior_turn.action_kind='balance' AND prior_turn.source_digest IS NOT NULL
               AND prior_out.text LIKE 'Elige el plazo de tu prórroga para la cuota %' AND prior_out.text~'(^|[[:space:]])[12] d[ií]as? · [0-9]{1,2} de [a-z]+ de [0-9]{4}$'))
           AND prior_out."conversationId"=a.conversation_id AND prior_out."contactId"=a.contact_key AND prior_out."phoneNumberId"=a.phone_number_id
           AND prior_out."wabaId"=a.waba_id AND prior_out."actorKey"='SYSTEM_MOVIL' AND prior_out."userId" IS NULL AND prior_out."authorName"='Sara · MOVIL AI'
           AND prior_out.status IN ('accepted','sent','delivered','read') AND prior_out.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
           AND prior_out."acceptedAt">=prior_out."sendStartedAt" AND prior_out."sendStartedAt">=m."sentAt"
           AND confirmed."conversationId"=a.conversation_id AND confirmed.direction='outbound' AND confirmed.author='Sara · MOVIL AI'
           AND confirmed."metaPhoneNumberId"=a.phone_number_id AND confirmed."metaWamid"=prior_out.wamid
           AND confirmed."externalId"='meta:'||prior_out.wamid AND confirmed.text=prior_out.text
           AND confirmed."sentAt" BETWEEN prior_out."sendStartedAt" AND a.sent_at))
     ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) p
   WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
     AND n.id NOT IN (p.id,a.current_id) AND n."sentAt" BETWEEN p."sentAt" AND a.sent_at
     AND ((n.direction='inbound' AND NOT coalesce((${signed('n','a')} AND ${continueText('n.text')}),false))
       OR (n.direction='outbound' AND NOT EXISTS(
         SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
         JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id
         WHERE t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
           AND origin."conversationId"=a.conversation_id AND ${signed('origin','a')}
           AND origin."sentAt" BETWEEN p."sentAt" AND a.sent_at
           AND (origin.id=p.id OR ${continueText('origin.text')})
           AND (t.action_kind='request-document' OR (t.action_kind='clarification' AND (o.text=${quote(oldExtensionInfo)}
             OR (origin.id=p.id AND ${live}.natural_extension_request(origin.text) AND o.text=${quote(oldGeneric)})))
             OR (t.action_kind='balance' AND t.source_digest IS NOT NULL))
           AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key AND o."phoneNumberId"=a.phone_number_id
           AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
           AND o.status IN ('accepted','sent','delivered','read') AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
           AND o."acceptedAt">=o."sendStartedAt" AND o."sendStartedAt">=origin."sentAt"
           AND o."messageId"=n.id AND n.author='Sara · MOVIL AI' AND n."metaPhoneNumberId"=a.phone_number_id
           AND n."metaWamid"=o.wamid AND n."externalId"='meta:'||o.wamid AND n.text=o.text
           AND n."sentAt" BETWEEN o."sendStartedAt" AND a.sent_at))))
   AND NOT EXISTS(SELECT FROM public."AttentionAudit" e WHERE e."conversationId"=a.conversation_id
     AND e."createdAt" BETWEEN p."sentAt" AND a.sent_at AND e.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')))
 SELECT ${quote(canonical)} FROM request
`
const currentValue='extension_request.value'
const priorValue=value('p.text','p.id')
const recentValue=value('earlier.text','earlier.id')
const lateral=`CROSS JOIN LATERAL (SELECT ${value('m.text','inbound')} AS value OFFSET 0) extension_request`
const financingEnd='END AS value OFFSET 0) financing_request'
const financingValue="NULLIF(financing_request.value,'silent')"
const normalizeFinancing=sql=>sql.replaceAll(`${live}.support_intent(coalesce(${financingValue},`,()=>`${live}.support_intent(coalesce(${currentValue},${financingValue},`)

function once(sql,before,after,count=1){
 if(sql.split(before).length!==count+1)throw Error('Unexpected Sara extension-context baseline: '+before.slice(0,100))
 return sql.replaceAll(before,()=>after)
}
function editNative(sql){
 sql=once(sql,financingEnd,financingEnd+'\n '+lateral)
 sql=once(sql,`${live}.policy(CASE WHEN ${financingValue}`,`${live}.policy(CASE WHEN ${currentValue} IS NOT NULL THEN ${currentValue} WHEN ${financingValue}`)
 return normalizeFinancing(sql)
}
function editReader(sql){
 sql=once(sql,financingEnd,financingEnd+'\n       '+lateral)
 const current=`${identity}.sara_payment_turn(s,rev,proof,m.id,m.text)->>'query',m.text)`
 sql=once(sql,current,`${currentValue},${current}`,2)
 const recent=`${identity}.sara_payment_turn(s,rev,proof,earlier.id,earlier.text)->>'query',coalesce(`
 sql=once(sql,recent,`${recentValue},${recent}`,2)
 return normalizeFinancing(sql)
}
function editDocument(sql){
 const direct="OR (CASE WHEN translate(lower(trim(p.text)),'ú','u')"
 sql=once(sql,direct,`OR (${priorValue}) IS NOT NULL AND t.action_kind='request-document'\n      ${direct}`)
 const unanswered=`OR (${live}.support_intent(p.text)='balance' AND ${live}.natural_extension_request(p.text)))`
 sql=once(sql,unanswered,`OR (${priorValue}) IS NOT NULL\n         ${unanswered}`)
 const remembered=`WHERE (${identity}.birth_topic(a.text) IS NOT NULL OR `
 return once(sql,remembered,`WHERE ((${value('a.text','inbound')}) IS NOT NULL OR ${identity}.birth_topic(a.text) IS NOT NULL OR `)
}
function editActive(sql){
 for(const [alias,id] of [['b','inbound'],['r','r.id']]){
   const previous=`coalesce(${identity}.sara_payment_turn(s,rev,proof,${id},${alias}.text)->>'query',${alias}.text) AS text`
   sql=once(sql,previous,`coalesce(${value(alias+'.text',id)},${identity}.sara_payment_turn(s,rev,proof,${id},${alias}.text)->>'query',${alias}.text) AS text`)
 }
 return sql
}
const plans=[[native,editNative],[reader,editReader],[document,editDocument],[active,editActive]]
async function definition(db,name){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority FROM pg_proc p
   WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[name])
 if(rows.length!==1)throw Error('Missing Sara extension-context definition: '+name)
 return rows[0]
}
async function exists(db){return (await db.query('SELECT to_regprocedure($1) IS NOT NULL AS ok',[signature])).rows[0]?.ok===true}
export async function verifySaraExtensionConversationContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const actual=await definition(db,signature)
 const [acl]=(await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])).rows
 if(actual.body!==body||actual.authority.prosecdef||actual.authority.provolatile!=='s'||JSON.stringify(actual.authority.proconfig)!=='["search_path=pg_catalog"]'||!acl?.private||!acl.owner_only)
   throw Error('Sara extension-context helper authority drift')
 for(const [name] of plans)if(!(await definition(db,name)).body.includes(helper+'(s,rev,proof,'))throw Error('Sara extension-context route missing: '+name)
 return true
}
export async function upgradeSaraExtensionConversationContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db))return verifySaraExtensionConversationContext(db)
 const plan=[]
 for(const [name,edit] of plans){
   const prior=await definition(db,name),next=edit(prior.body)
   if(prior.ddl.split(prior.body).length!==2||prior.body===next)throw Error('Sara extension-context baseline drift')
   plan.push({name,prior,next})
 }
 await db.query(`CREATE FUNCTION ${helper}(s text,rev text,proof text,inbound uuid) RETURNS text LANGUAGE sql STABLE SET search_path=pg_catalog AS $ext_context$${body}$ext_context$`)
 await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 for(const {name,prior,next} of plan){
   await db.query(prior.ddl.replace(prior.body,()=>next))
   const updated=await definition(db,name)
   if(updated.body!==next||JSON.stringify(updated.authority)!==JSON.stringify(prior.authority))throw Error('Sara extension-context authority changed')
   const hashes=[hash(next),hash(prior.body)]
   if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false) WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[name,...hashes])).rows.length!==1)throw Error('Sara extension-context birth manifest changed: '+name)
   if(name===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
     (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))throw Error('Sara extension-context native manifest changed')
 }
 return verifySaraExtensionConversationContext(db)
}
