const identity='movil_collections_identity'
const documentFn=identity+'.sara_document_text'
const contextFn=identity+'.sara_prompted_document'
const candidate='movil_collections_live.candidate(text,text,text,uuid,uuid)'
const voiceCandidate='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const contextCall=`${contextFn}(s,rev,proof,m.id)`

// A name is never a credential. It may label one document on the next line.
const documentSql=`CREATE FUNCTION ${documentFn}(raw text) RETURNS text
LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path=pg_catalog AS $document$
  WITH v AS (SELECT regexp_replace(coalesce(raw,''),'^[[:space:]]+|[[:space:]]+$','','g') AS text)
  SELECT CASE WHEN length(text)>160 THEN NULL
    WHEN text~'^[0-9]{5,15}$' THEN text
    WHEN text !~* '(^|[[:space:]])(no|quiero|voy|pagar|pago|pagu[eé]|cuota|deuda|saldo|asesor|mensaje|autorizo)([[:space:]]|$)'
      AND text~*('^[[:alpha:]][[:alpha:]''-]{0,29}( [[:alpha:]][[:alpha:]''-]{0,29}){1,5}(?:[[:blank:]]+|[[:blank:]]*' || chr(13) || '?' || chr(10) || '[[:blank:]]*)(?:cc[[:blank:]]*:?[[:blank:]]*|c[eé]dula[[:blank:]]*:?[[:blank:]]*)?[0-9]{5,15}$')
      THEN (regexp_match(text,'([0-9]{5,15})$'))[1]
    ELSE NULL END FROM v
$document$`

// A compound reply follows the exact signed credit query and Sara's accepted
// prompt in the same bound conversation. The existing credit authorization
// and source-digest checks are still used for any individual response.
const contextSql=`CREATE FUNCTION ${contextFn}(s text,rev text,proof text,inbound uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $context$
  SELECT ${documentFn}(m.text)
  FROM movil_collections_live.authorized(s,rev,proof) a
  JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound'
    AND m."metaPhoneNumberId"=a.phone_number_id AND m."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$'
    AND m."externalId"='meta:'||m."metaWamid" AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
    AND m."sentAt">=a.paused_at AND m."sentAt"<=clock_timestamp()
  JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged"
  JOIN LATERAL (SELECT p.* FROM public."AttentionMessage" p
    WHERE p."conversationId"=c.id AND p.direction='inbound' AND p."metaPhoneNumberId"=a.phone_number_id
      AND (p."sentAt",p.id)<(m."sentAt",m.id) AND p."sentAt">=m."sentAt"-interval '10 minutes'
    ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1) p ON true
  JOIN movil_collections_live.turn t ON t.inbound_id=p.id AND t.conversation_id=c.id
    AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.action_kind='request-document'
  JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=c.id AND o."actorKey"='SYSTEM_MOVIL'
    AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI' AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
    AND o.status IN ('accepted','sent','delivered','read') AND o."sendStartedAt">=p."sentAt" AND o."sendStartedAt"<=m."sentAt"
    AND (o."acceptedAt"<=m."sentAt" OR (o.status IN ('sent','delivered','read') AND o."deliveryAt">=o."sendStartedAt" AND o."deliveryAt"<=m."sentAt"))
    AND o.wamid~'^wamid\\.[A-Za-z0-9_+/=.-]+$'
  WHERE ${documentFn}(m.text) IS NOT NULL AND trim(m.text)!~'^[0-9]{5,15}$'
    AND p."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND p."externalId"='meta:'||p."metaWamid"
    AND (p.attachment IS NULL OR p.attachment='null'::jsonb)
    AND movil_collections_live.support_intent(p.text) IN ('balance','receipt')
    AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=c.id
      AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id AND b."contactId"=o."contactId"
      AND c.phone='+'||b."contactId")
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=c.id AND h.direction='outbound'
      AND h."sentAt">o."sendStartedAt" AND h."sentAt"<=m."sentAt" AND h.author IS DISTINCT FROM 'Sara · MOVIL AI')
$context$`

async function definition(db,signature){
  const {rows}=await db.query(`SELECT pg_get_functiondef(p.oid) AS ddl,p.prosrc AS body,p.proowner::text owner,p.proacl::text acl,
    p.provolatile volatility,p.prosecdef definer,p.proconfig::text config,p.prorows::int estimate
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Unexpected Sara document context baseline')
  return rows[0]
}
function once(value,old,next){
  if(value.split(old).length!==2)throw Error('Unexpected Sara document context source')
  return value.replace(old,()=>next)
}
function remembered(body,aliases){
  for(const alias of aliases){
    const old=`trim(${alias}.text)`
    if(!body.includes(old))throw Error('Missing Sara remembered document baseline')
    const parsed=`${documentFn}(${alias}.text)`
    body=body.replaceAll(old+"~'^[0-9]{5,15}$'",()=>`${parsed} IS NOT NULL`)
    // Explicit 'Cambiar cédula' still invalidates the remembered document.
    body=body.replaceAll(old,(match,offset,source)=>source.slice(Math.max(0,offset-6),offset)==='lower('?match:parsed)
  }
  return body
}
async function patch(db,signature,transform){
  const before=await definition(db,signature),body=transform(before.body)
  if(body===before.body||before.ddl.split(before.body).length!==2||!before.definer||before.volatility!=='s'||before.config!=='{search_path=pg_catalog}')throw Error('Unexpected Sara document function authority')
  await db.query(before.ddl.replace(before.body,()=>body))
  const after=await definition(db,signature)
  for(const key of ['owner','acl','volatility','definer','config','estimate'])if(before[key]!==after[key])throw Error('Sara document function privileges changed')
  if(after.body!==body)throw Error('Sara document function was not installed')
}

export async function verifySaraDocumentContext(db){
  const copied=(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[voiceCandidate])).rows[0].present
  const current=await definition(db,copied?voiceCandidate:candidate),reader=await definition(db,bundle)
  if(!current.body.includes(contextCall)||!reader.body.includes(contextCall)||!current.body.includes(documentFn+'(d.text)')||!reader.body.includes(documentFn+'(d.text)'))throw Error('Sara document context is missing')
  for(const signature of [documentFn+'(text)',contextFn+'(text,text,text,uuid)']){
    const fn=await definition(db,signature)
    const {rows}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private FROM unnest($2::text[]) AS role`,[signature,roles])
    if(!fn.definer||fn.config!=='{search_path=pg_catalog}'||rows[0].private!==true)throw Error('Sara document helper exposure')
  }
  return true
}
export async function installSaraDocumentContext(db){
  const present=(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[contextFn+'(text,text,text,uuid)'])).rows[0].present
  if(present)return verifySaraDocumentContext(db)
  await db.query(documentSql)
  await db.query(contextSql)
  await db.query(`REVOKE ALL ON FUNCTION ${documentFn}(text),${contextFn}(text,text,text,uuid) FROM PUBLIC,${roles.join(',')}`)
  await patch(db,candidate,body=>remembered(once(body,'ELSE m.text END,m.attachment) policy',`ELSE coalesce(${contextCall},m.text) END,m.attachment) policy`),['d','n','other']))
  await patch(db,bundle,body=>{
    const restored=remembered(once(once(body,"CASE WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text ELSE (",`CASE WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text WHEN ${contextCall} IS NOT NULL THEN ${contextCall} ELSE (`),"WHERE (trim(m.text)~'^[0-9]{5,15}$' OR current_intent.value IS NOT NULL)",`WHERE (trim(m.text)~'^[0-9]{5,15}$' OR ${contextCall} IS NOT NULL OR current_intent.value IS NOT NULL)`),['d','other'])
    const other=`${documentFn}(other.text) IS NOT NULL AND ${documentFn}(other.text)<>${documentFn}(d.text)`
    return once(restored,'AND '+other,`AND ((${other}) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula'))`)
  })
  return verifySaraDocumentContext(db)
}
