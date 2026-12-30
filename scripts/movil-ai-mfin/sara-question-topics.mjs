// Only a bounded semantic label accompanies the already-authorized financial
// projection. Raw message content never leaves the existing identity boundary.
const schema='movil_collections_live'
const topicHelper=schema+'.account_question_topic'
const bundleSignature='movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'
const candidateSignature=schema+'.candidate(text,text,text,uuid,uuid)'
const buttonHelper=schema+'.extension_button_parent'
const input='lower(trim(m.text))'
const typedOne="('1','1 día','1 dia')"
const typedTwo="('2','2 días','2 dias')"
const typedYes="('sí','si')"
const typedReply=`(${input} IN ${typedOne} OR ${input} IN ${typedTwo} OR ${input} IN ${typedYes})`
const choice=`(${typedReply} OR trim(m.text) IN ('PRÓRROGA 1 DÍA','PRÓRROGA 2 DÍAS','CONFIRMAR PRÓRROGA'))`
const normalize="trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))"
const displayedDate='([1-9]|[12][0-9]|3[01]) de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre) de [0-9]{4}'
const categories=[
  ['installment-count','(cuantas cuotas|cantidad de cuotas|numero de cuotas|cuotas (me )?(faltan|quedan))'],
  ['payoff','(liquidar|liquidacion|saldo (a|de) capital|(pagar|cancelar) (por completo|completa|todo|toda)|cancelar (la|mi) deuda)'],
  ['credit-list','((mis|cuantos|que) creditos|creditos asociados)'],
  ['payment-history','(mi ultimo (pago|abono)|mis (pagos|abonos)|(mi )?(pago|abono) (ya )?(fue |esta |quedo )?(aplicado|registrado|acreditado)|pagos (registrados|aplicados)|abonos (registrados|aplicados)|(aplicaron|registro|acredito|registraron|aplico|acreditaron|recibieron) mi (ultimo )?(pago|abono))'],
  ['next-payment','(proxima cuota|siguiente cuota|proxima fecha|fecha(s)? de (mi )?(pago|vencimiento)|cuando (me toca pagar|pago|debo pagar|vence)|que dia(s)? (debo pagar|pago))'],
  ['status','(estado de|como (va|esta) mi credito|mora|al dia|cuotas? (vencidas?|atrasadas?))'],
  ['balance','(saldo|cuanto (debo|me falta (por )?pagar)|cuanto es mi deuda)'],
]

const read=async(db,signature)=>(await db.query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[signature])).rows[0].ddl.replaceAll('\r\n','\n')
function once(ddl,before,after) {
  if(ddl.split(before).length!==2)throw Error('Unexpected Sara question routing baseline')
  return ddl.replace(before,()=>after)
}

// Only the financial operation may confirm an extension; this identifies the
// immediate, delivered source turn so the normal holder/eligibility checks run.
const buttonSQL=`CREATE OR REPLACE FUNCTION ${buttonHelper}(s text,rev text,proof text,inbound uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $p$
 SELECT o.id
 FROM movil_collections_live.authorized(s,rev,proof) a
 JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
 JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
 JOIN LATERAL (SELECT x.*,origin."sentAt" AS original_at FROM movil_collections_live.turn t
  JOIN public."AttentionMetaOutbox" x ON x.id=t.outbox_id AND x."conversationId"=t.conversation_id
  JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id AND origin."conversationId"=t.conversation_id
  WHERE t.conversation_id=c.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
  AND t.action_kind='balance' AND t.source_digest IS NOT NULL AND x."actorKey"='SYSTEM_MOVIL' AND x."userId" IS NULL AND x."authorName"='Sara · MOVIL AI'
  AND x."phoneNumberId"=a.phone_number_id AND x."wabaId"=a.waba_id AND x."contactId"=movil_collections_identity.phone(c.phone)
  AND x.status IN ('delivered','read') AND x."messageId" IS NOT NULL
  AND x.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(x.wamid)<=506 AND x."acceptedAt" BETWEEN m."sentAt"-interval '10 minutes' AND m."sentAt"
  AND x."acceptedAt">clock_timestamp()-interval '10 minutes'
  ORDER BY x."acceptedAt" DESC,x.id DESC LIMIT 1) o ON true
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=c.id AND sent.direction='outbound'
  AND sent."metaWamid"=o.wamid AND sent."metaPhoneNumberId"=a.phone_number_id AND sent.author=o."authorName" AND sent.text=o.text
  AND sent."sentAt" BETWEEN o.original_at AND m."sentAt"
 WHERE m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(m."metaWamid")<=506 AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
 AND m."sentAt" BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
 AND (m."replyToWamid"=o.wamid OR (m."replyToWamid" IS NULL AND ${typedReply}))
 AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=c.id AND b."contactId"=o."contactId" AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id)
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=c.id AND n.id NOT IN(m.id,sent.id)
     AND n."sentAt">=sent."sentAt")
 AND CASE WHEN trim(m.text)='CONFIRMAR PRÓRROGA' OR ${input} IN ${typedYes}
   THEN o.text LIKE 'Vas a solicitar una prórroga de %' AND o.text~'¿Confirmas pagar .+ el ${displayedDate}[?]$'
   WHEN trim(m.text)='PRÓRROGA 1 DÍA' OR ${input} IN ${typedOne} THEN o.text LIKE 'Elige el plazo de tu prórroga para la cuota %'
     AND o.text~'(^|\n)1 día · ${displayedDate}(\n|$)'
   WHEN trim(m.text)='PRÓRROGA 2 DÍAS' OR ${input} IN ${typedTwo} THEN o.text LIKE 'Elige el plazo de tu prórroga para la cuota %'
     AND o.text~'(^|\n)2 días · ${displayedDate}(\n|$)'
   ELSE false END
$p$`

const phoneButtonRecipient=`x."contactId"=movil_collections_identity.phone(c.phone)`
const opaqueButtonRecipient=`(${phoneButtonRecipient} OR (
    c.phone IS NULL AND x."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$' AND t.birth_extension_session IS NOT NULL
    AND EXISTS(SELECT FROM movil_collections_identity.birth_inbound(s,rev,proof,inbound) bound
      JOIN movil_collections_identity.birth_session b ON b.session_ref=t.birth_extension_session AND b.conversation_id=bound.conversation_id
       AND b.scope_ref=s AND b.owner_revision=rev AND b.proof_digest=proof AND b.origin_key=bound.origin_key
       AND b.expires_at>clock_timestamp() AND b.expires_at-b.created_at=interval '1440 hours' AND b.created_at<=bound.sent_at
      WHERE bound.conversation_id=c.id AND bound.contact_key=x."contactId"
        AND bound.phone_number_id=a.phone_number_id AND bound.waba_id=a.waba_id
        AND (origin."sentAt">=b.created_at OR origin.id=b.verified_inbound_id)
        AND NOT EXISTS(SELECT FROM movil_collections_identity.birth_session newer
          WHERE newer.conversation_id=b.conversation_id AND newer.created_at>b.created_at))))`
export const saraExtensionButtonParentBaseline=buttonSQL.split('$p$')[1]
export const saraExtensionButtonParentOpaque=once(saraExtensionButtonParentBaseline,phoneButtonRecipient,opaqueButtonRecipient)

export async function installSaraQuestionTopics(db) {
  const cases=categories.map(([topic,pattern])=>"WHEN msg ~ '(^| )"+pattern+"( |$)' THEN '"+topic+"'").join('\n')
  await db.query(`CREATE OR REPLACE FUNCTION ${topicHelper}(raw text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $topic$
    SELECT CASE ${cases} ELSE NULL END FROM (SELECT ${normalize} AS msg) n
  $topic$`)
  await db.query(`REVOKE ALL ON FUNCTION ${topicHelper}(text) FROM PUBLIC`)
  const [{ok}]=(await db.query(`SELECT has_function_privilege(proowner,$1::regprocedure,'EXECUTE') AS ok FROM pg_proc WHERE oid=$2::regprocedure`,[topicHelper+'(text)',bundleSignature])).rows
  if(!ok)throw Error('Verified reader lacks question topic access')
  const bundle=await read(db,bundleSignature)
  const topic=`${topicHelper}(t.request_text)`
  if(!bundle.includes(topic)){
    const tag=`|| CASE WHEN t.intent='balance' AND NOT ${schema}.device_state_question(t.request_text)
         AND NOT ${schema}.natural_extension_request(t.request_text)
         AND NOT (coalesce(t.request_text,'') ~* '^[[:space:]]*(confirmo (la )?pr[oó]rroga|confirmar pr[oó]rroga|pr[oó]rroga [12] d[ií]as?)([[:space:]]|$)')
         AND ${topic} IS NOT NULL
         THEN jsonb_build_object('supportTopic',${topic}) ELSE '{}'::jsonb END`
    await db.query(once(bundle,'ELSE NULL END FROM identity_ok t',tag+'\n ELSE NULL END FROM identity_ok t'))
  }
  await installButtonContext(db)
}

async function installButtonContext(db) {
  const {rows:current}=await db.query('SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure($1)',[buttonHelper+'(text,text,text,uuid)'])
  if(current[0]?.prosrc!==saraExtensionButtonParentOpaque)await db.query(buttonSQL)
  await db.query(`REVOKE ALL ON FUNCTION ${buttonHelper}(text,text,text,uuid) FROM PUBLIC`)
  const access=await db.query(`SELECT bool_and(has_function_privilege(proowner,$1::regprocedure,'EXECUTE')) AS ok
    FROM pg_proc WHERE oid IN ($2::regprocedure,$3::regprocedure,'movil_collections_identity.source_digest(text,text,text,uuid,uuid)'::regprocedure)`,
    [buttonHelper+'(text,text,text,uuid)',bundleSignature,candidateSignature])
  if(access.rows[0]?.ok!==true)throw Error('Missing existing extension context access')
  const parentId=`CASE WHEN ${choice} THEN ${buttonHelper}(s,rev,proof,m.id) END`
  const isButton=`(${parentId}) IS NOT NULL`
  const candidate=await read(db,candidateSignature)
  if(!candidate.includes(buttonHelper)){
    await db.query(once(candidate,'movil_collections_live.policy(m.text,m.attachment) policy',
      `movil_collections_live.policy(CASE WHEN ${isButton} THEN 'Quiero una prórroga' ELSE m.text END,m.attachment) policy`))
  }
  let bundle=await read(db,bundleSignature)
  if(!bundle.includes('parent_button_outbox')){
    // A digit from an offer is not a document. Resolve its intent while keeping
    // the previous verified numeric document and exact current input separate.
    const original='movil_collections_live.support_intent(m.text)'
    const join='JOIN public."AttentionMessage" m ON m.id=k.inbound_id'
    if(bundle.split(original).length<3)throw Error('Missing verified request intent')
    bundle=bundle.replaceAll(original,()=> 'current_intent.value')
    bundle=once(bundle,join,`${join}
      CROSS JOIN LATERAL (SELECT ${parentId} AS parent_button_outbox) buttons
      CROSS JOIN LATERAL (SELECT CASE WHEN buttons.parent_button_outbox IS NOT NULL THEN 'balance' ELSE ${original} END AS value) current_intent`)
    bundle=once(bundle,'SELECT k.*,a.proof_ref','SELECT k.*,buttons.parent_button_outbox,a.proof_ref')
    const guard='WHERE t.supplied_document IS NOT NULL AND '
    bundle=once(bundle,guard,guard+`(t.parent_button_outbox IS NULL OR t.alternate_grant IS NULL OR (t.can_extend AND EXISTS(
      SELECT FROM movil_collections_identity.additional_whatsapp g JOIN movil_collections_live.turn offered ON offered.outbox_id=t.parent_button_outbox
      JOIN public."AttentionMessage" origin ON origin.id=offered.inbound_id WHERE g.grant_id=t.alternate_grant AND g.revoked_at IS NULL
      AND g.can_extend AND origin."sentAt">=g.granted_at))) AND `)
    await db.query(bundle)
  }
  const digestSignature='movil_collections_identity.source_digest(text,text,text,uuid,uuid)'
  const digest=await read(db,digestSignature)
  if(!digest.includes(buttonHelper)){
    const last="coalesce(payment_versions.versions::text,'[]')"
    await db.query(once(digest,last,last+`||coalesce((
      SELECT '/extension-menu/'||(${parentId})::text FROM public."AttentionMessage" m WHERE m.id=inbound AND ${choice}
    ),'')`))
  }
}
