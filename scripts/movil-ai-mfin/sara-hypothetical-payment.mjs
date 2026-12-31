import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {saraPaymentCaptionDocumentExpression} from './sara-payment-proof-context.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const parser=identity+'.sara_hypothetical_payment_text',context=identity+'.sara_hypothetical_payment_context'
const peaceFollow=identity+'.sara_peace_certificate_followup'
const captionMemory=identity+'.sara_verified_caption_document'
const support=live+'.support_intent(text)',topic=live+'.account_question_topic(text)'
const birth=identity+'.birth_topic(text)',bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const reserve=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const parserSignature=parser+'(text)',contextSignature=context+'(text,text,text,uuid,text)'
const peaceSignature=peaceFollow+'(text,text,text,uuid)'
const captionSignature=captionMemory+'(text,text,text,uuid)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const hash=value=>createHash('sha256').update(value).digest('hex')
const q=value=>"'"+value.replaceAll("'","''")+"'"

// Hypothetical questions only. A past-tense report, receipt or bare number
// must never become a simulated payment.
const capital='(?:a capital|al capital|directamente a capital|directamente al capital)'
const ordinary='(?:a cuotas|a las cuotas|en cuotas|para cuotas|para las cuotas|para pagar cuotas)'
const kind='(?:'+capital+'|'+ordinary+')'
const number='(?:[1-9][0-9]{0,7}|[1-9][0-9]{0,2}(?:[.][0-9]{3}){1,2}|[1-9][0-9]{0,2} (?:mil|millon(?:es)?)|(?:un|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez) millon(?:es)?|(?:cien|doscientos|trescientos|cuatrocientos|quinientos|seiscientos|setecientos|ochocientos|novecientos) mil)'
const condition='(?:si (?:abono|pago|abonara|pagara|hago un abono de)|abonando|pagando|con un abono de|un abono de|quiero abonar)'
const direct='^(?:y )?'+condition+' (?:('+kind+') )?[$ ]*('+number+')(?: pesos)?(?: ('+kind+'))?(?: por favor| porfa| gracias)?$'
const remaining='^(?:y |entonces )?cuanto (?:me )?(?:quedaria (?:debiendo|por pagar|faltando|pendiente|de saldo|de deuda)|faltaria por pagar|seguiria debiendo)(?: despues del abono| por favor| porfa| gracias)?$'
const peacePattern='^(?:por favor )?(?:(?:me (?:dan|da|darian|pueden dar|puede dar|podrian dar|envian|envia|pueden enviar|puede enviar|mandan)|me regalan|pueden darme|pueden enviarme|quiero|necesito|solicito|podrian enviarme) )?(?:(?:el|mi|un|una) )?(?:(?:certificado|copia|documento) de )?paz y salvo(?: por favor| porfa| gracias)?$'
const normalized=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const peaceRequest=raw=>`${normalized(raw)}~${q(peacePattern)}`
const peaceShort=raw=>`(trim(coalesce(${raw},''))~'^[¿?.]{1,4}$' OR ${normalized(raw)} IN ('si','credito'))`
const words=Object.entries({un:1,uno:1,dos:2,tres:3,cuatro:4,cinco:5,seis:6,siete:7,ocho:8,nueve:9,diez:10,cien:100,doscientos:200,trescientos:300,cuatrocientos:400,quinientos:500,seiscientos:600,setecientos:700,ochocientos:800,novecientos:900})
const parserBody=`
 DECLARE value text;parts text[];token text;payment_kind text; monto numeric;quantity numeric;
 BEGIN
   IF raw IS NULL OR length(raw)>160 THEN RETURN NULL; END IF;
   value:=trim(regexp_replace(translate(lower(raw),'áéíóúü','aeiouu'),'[[:space:]¿¡?!]+',' ','g'));
   IF value!~'(abon|pag|capital|cuot|quedaria|faltaria|seguiria)' THEN RETURN NULL; END IF;
   IF value~${q('^'+capital+'$')} THEN RETURN jsonb_build_object('kind','capital'); END IF;
   IF value~${q('^'+ordinary+'$')} THEN RETURN jsonb_build_object('kind','ordinary'); END IF;
   IF value~${q(remaining)} THEN RETURN jsonb_build_object('kind','unspecified'); END IF;
   parts:=regexp_match(value,${q(direct)});
   IF parts IS NULL OR (parts[1] IS NOT NULL AND parts[3] IS NOT NULL) THEN RETURN NULL; END IF;
   token:=parts[2];
   IF token~'^[0-9.]+$' THEN monto:=replace(token,'.','')::numeric;
   ELSE
     quantity:=CASE split_part(token,' ',1) ${words.map(([word,count])=>`WHEN ${q(word)} THEN ${count}`).join(' ')} ELSE
       CASE WHEN split_part(token,' ',1)~'^[0-9]+$' THEN split_part(token,' ',1)::numeric END END;
     monto:=quantity*CASE WHEN split_part(token,' ',2)='mil' THEN 1000 ELSE 1000000 END;
   END IF;
   IF monto IS NULL OR monto<1000 OR monto>100000000 THEN RETURN NULL; END IF;
   payment_kind:=CASE WHEN coalesce(parts[1],parts[3])~${q('^'+capital+'$')} THEN 'capital'
     WHEN coalesce(parts[1],parts[3])~${q('^'+ordinary+'$')} THEN 'ordinary' ELSE 'unspecified' END;
   RETURN jsonb_build_object('amount',monto,'kind',payment_kind);
 END
`
const signedMeta=(m,a)=>`${m}.direction='inbound' AND ${m}."metaPhoneNumberId"=${a}.phone_number_id
   AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(${m}."metaWamid")<=506
   AND ${m}."externalId"='meta:'||${m}."metaWamid"`
const signed=(m,a)=>`${signedMeta(m,a)} AND (${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`

// Reconstruct a short, uninterrupted hypothetical exchange from the same
// verified Meta conversation. The caller has already passed read_bundle's
// current credit/holder checks. No provider-produced amount is used.
const contextBody=`
 WITH active AS (
   SELECT b.*,m.id AS current_id,${parser}(request_text) AS requested
   FROM ${identity}.birth_inbound(s,rev,proof,inbound) b
   JOIN public."AttentionMessage" m ON m.id=inbound AND m."conversationId"=b.conversation_id AND ${signed('m','b')}
   WHERE ${parser}(request_text) IS NOT NULL
 ), history AS (
   SELECT m.id,m."sentAt" AS sent_at,${parser}(m.text) AS hypothesis,
     coalesce(t.action_kind='balance' AND t.source_digest IS NOT NULL AND o.id IS NOT NULL AND confirmed.id IS NOT NULL,false) AS verified_turn,
     NOT EXISTS(SELECT FROM ${live}.turn any_turn WHERE any_turn.inbound_id=m.id) AS pending_turn
   FROM active a JOIN public."AttentionMessage" m ON m."conversationId"=a.conversation_id AND m.direction='inbound'
    AND (m."sentAt",m.id)<(a.sent_at,a.current_id) AND m."sentAt">=a.sent_at-interval '10 minutes'
   LEFT JOIN ${live}.turn t ON t.inbound_id=m.id AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
   LEFT JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."phoneNumberId"=a.phone_number_id
     AND o."wabaId"=a.waba_id AND o."contactId"=a.contact_key AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
     AND o.status IN ('accepted','sent','delivered','read') AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND o."sendStartedAt" BETWEEN m."sentAt" AND a.sent_at
   LEFT JOIN public."AttentionMessage" confirmed ON confirmed.id=o."messageId" AND confirmed."conversationId"=a.conversation_id
     AND confirmed.direction='outbound' AND confirmed.author='Sara · MOVIL AI' AND confirmed."metaPhoneNumberId"=a.phone_number_id
     AND confirmed."metaWamid"=o.wamid AND confirmed."externalId"='meta:'||o.wamid AND confirmed.text=o.text
   WHERE ${signed('m','a')} ORDER BY m."sentAt" DESC,m.id DESC LIMIT 8
 ), anchor AS (
   SELECT h.* FROM history h CROSS JOIN active a
   WHERE h.hypothesis?'amount' AND (h.verified_turn OR (h.pending_turn AND h.sent_at>=a.sent_at-interval '90 seconds'))
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
       AND (n."sentAt",n.id)>(h.sent_at,h.id) AND (n."sentAt",n.id)<(a.sent_at,a.current_id)
       AND ((n.direction='inbound' AND NOT EXISTS(SELECT FROM history x WHERE x.id=n.id AND x.hypothesis IS NOT NULL
         AND (x.verified_turn OR (x.pending_turn AND x.sent_at>=a.sent_at-interval '90 seconds'))))
         OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
     AND NOT EXISTS(SELECT FROM public."AttentionAudit" event WHERE event."conversationId"=a.conversation_id
       AND event."createdAt" BETWEEN h.sent_at AND a.sent_at AND event.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
   ORDER BY h.sent_at DESC,h.id DESC LIMIT 1
 )
 SELECT CASE WHEN a.requested?'amount' THEN a.requested ELSE (SELECT jsonb_build_object('amount',h.hypothesis->'amount','kind',
   coalesce(nullif(a.requested->>'kind','unspecified'),(SELECT later.hypothesis->>'kind' FROM history later
     WHERE (later.sent_at,later.id)>=(h.sent_at,h.id) AND later.hypothesis->>'kind'<>'unspecified'
     ORDER BY later.sent_at DESC,later.id DESC LIMIT 1),'unspecified')) FROM anchor h) END
 FROM active a
`

// A short "¿?", "sí" or "crédito" can continue a recent explicit paz y
// salvo request, unless a different subject, human intervention or a prior
// document issuance intervened. The existing official document route still
// owns sender identity and certificate eligibility.
const peaceBody=`
 WITH active AS (
   SELECT b.*,m.id AS current_id FROM ${identity}.birth_inbound(s,rev,proof,inbound) b
   JOIN public."AttentionMessage" m ON m.id=inbound AND m."conversationId"=b.conversation_id AND ${signed('m','b')}
   WHERE ${peaceShort('b.text')}
 ), anchor AS (
   SELECT p.id,p."sentAt" AS sent_at FROM active a JOIN public."AttentionMessage" p ON p."conversationId"=a.conversation_id
     AND ${signed('p','a')} AND (p."sentAt",p.id)<(a.sent_at,a.current_id) AND p."sentAt">=a.sent_at-interval '10 minutes'
   WHERE ${peaceRequest('p.text')} ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
 )
 SELECT 'paz y salvo'::text FROM active a CROSS JOIN anchor p
 WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
   AND (n."sentAt",n.id)>(p.sent_at,p.id) AND (n."sentAt",n.id)<(a.sent_at,a.current_id)
   AND ((n.direction='inbound' AND NOT coalesce((${signed('n','a')} AND ${peaceShort('n.text')}),false))
     OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
 AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id AND h."createdAt" BETWEEN p.sent_at AND a.sent_at
   AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
 AND NOT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMessage" h ON h.id=t.inbound_id
   WHERE t.conversation_id=a.conversation_id AND (h."sentAt",h.id)>=(p.sent_at,p.id) AND (h."sentAt",h.id)<(a.sent_at,a.current_id)
     AND (t.scope_ref<>s OR t.owner_revision<>rev OR t.proof_digest<>proof OR t.action_kind IN ('document','handoff','sales')))
 AND (a.reply_to_wamid IS NULL OR EXISTS(SELECT FROM public."AttentionMetaOutbox" o JOIN ${live}.turn t ON t.outbox_id=o.id
   JOIN public."AttentionMessage" h ON h.id=t.inbound_id
   JOIN public."AttentionMessage" confirmed ON confirmed.id=o."messageId" AND confirmed."conversationId"=a.conversation_id
     AND confirmed.direction='outbound' AND confirmed.author='Sara · MOVIL AI' AND confirmed."metaPhoneNumberId"=a.phone_number_id
     AND confirmed."metaWamid"=o.wamid AND confirmed."externalId"='meta:'||o.wamid AND confirmed.text=o.text
   WHERE o.wamid=a.reply_to_wamid AND o."conversationId"=a.conversation_id
    AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."contactId"=a.contact_key
    AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o."userId" IS NULL
    AND o.status IN ('accepted','sent','delivered','read') AND o."sendStartedAt" BETWEEN h."sentAt" AND a.sent_at
    AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND (h."sentAt",h.id)>=(p.sent_at,p.id)
    AND (h."sentAt",h.id)<(a.sent_at,a.current_id)))
`
const peaceAt=(id,raw)=>`CASE WHEN ${peaceShort(raw)} THEN ${peaceFollow}(s,rev,proof,${id}) END`

// A document found inside a real signed image-caption is remembered only
// after a source-backed balance reply. It remains specific to the same
// primary WhatsApp and exact credit document, and does not enter the global
// text-document parser. A later changed document or human handoff stops it.
const captionBody=`
 WITH active AS (
   SELECT b.*,m.id AS current_id FROM ${identity}.birth_inbound(s,rev,proof,inbound) b
   JOIN public."AttentionMessage" m ON m.id=inbound AND m."conversationId"=b.conversation_id AND ${signed('m','b')}
   WHERE b.contact_key~'^573[0-9]{9}$' AND (${live}.support_intent(b.text) IS NOT NULL OR ${peaceAt('inbound','b.text')} IS NOT NULL)
 ), candidates AS (
   SELECT p.id,p."sentAt" AS sent_at,${saraPaymentCaptionDocumentExpression('p.text')} AS document
   FROM active a JOIN public."AttentionMessage" p ON p."conversationId"=a.conversation_id AND ${signedMeta('p','a')}
     AND (p."sentAt",p.id)<(a.sent_at,a.current_id) AND p."sentAt">=a.sent_at-interval '24 hours'
   JOIN ${live}.turn t ON t.inbound_id=p.id AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev
     AND t.proof_digest=proof AND t.action_kind='balance' AND t.source_digest IS NOT NULL
   JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
     AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL
     AND o."authorName"='Sara · MOVIL AI' AND o.status IN ('accepted','sent','delivered','read') AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
     AND o."sendStartedAt" BETWEEN p."sentAt" AND a.sent_at
   JOIN public."AttentionMessage" confirmed ON confirmed.id=o."messageId" AND confirmed."conversationId"=a.conversation_id
     AND confirmed.direction='outbound' AND confirmed.author='Sara · MOVIL AI' AND confirmed."metaPhoneNumberId"=a.phone_number_id
     AND confirmed."metaWamid"=o.wamid AND confirmed."externalId"='meta:'||o.wamid AND confirmed.text=o.text
   WHERE CASE WHEN ${saraPaymentCaptionDocumentExpression('p.text')} IS NOT NULL THEN ${identity}.sara_payment_image_turn(s,rev,proof,p.id) ELSE false END
   ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
 )
 SELECT p.document FROM active a CROSS JOIN candidates p
 WHERE EXISTS(SELECT FROM public."Credito" credit WHERE ${identity}.phone(credit."clienteTelefono")=a.contact_key
   AND ${identity}.document(credit."clienteDocumento",credit."clienteTipoDocumento")=p.document
   AND ${identity}.birth_credit_eligible(credit.estado,credit."equalityService",credit."contratoSnapshot"))
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
   AND (n."sentAt",n.id)>(p.sent_at,p.id) AND (n."sentAt",n.id)<=(a.sent_at,a.current_id)
   AND ((${signedMeta('n','a')} AND (${normalized('n.text')} IN ('cambiar cedula','cerrar sesion','olvidar este whatsapp')
    OR n.text='[Edición de mensaje pendiente de confirmación]' OR n.text~'^Cédula corregida: ([0-9]{5,12})$'
    OR (${identity}.sara_document_text(n.text) IS NOT NULL AND ${identity}.sara_document_text(n.text)<>p.document)
    OR (CASE WHEN ${saraPaymentCaptionDocumentExpression('n.text')} IS NOT NULL THEN ${identity}.sara_payment_image_turn(s,rev,proof,n.id) ELSE false END
      AND ${saraPaymentCaptionDocumentExpression('n.text')}<>p.document)))
    OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
 AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id AND h."createdAt" BETWEEN p.sent_at AND a.sent_at
   AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
`

const helperDefinitions=[
 [parserSignature,`${parser}(raw text)`,'jsonb','plpgsql','IMMUTABLE',parserBody],
 [contextSignature,`${context}(s text,rev text,proof text,inbound uuid,request_text text)`,'jsonb','sql','STABLE',contextBody],
 [peaceSignature,`${peaceFollow}(s text,rev text,proof text,inbound uuid)`,'text','sql','STABLE',peaceBody],
 [captionSignature,`${captionMemory}(s text,rev text,proof text,inbound uuid)`,'text','sql','STABLE',captionBody],
]
const classifier=(body,value)=>exactly(body,'SELECT CASE WHEN ',`SELECT CASE WHEN ${parser}(raw) IS NOT NULL THEN '${value}' WHEN `)
// A preceding source-backed balance may already have been accepted by Meta
// while the delivery callback is pending. Reuse only that exact scoped prior
// document and persisted outbound; the current read_bundle still performs
// its full, independent holder check. The remaining documented menus retain
// their existing delivered/read requirement.
const priorStatus="AND sent.status IN ('delivered','read')\n"
const certificateCopies=[
 '¿De cuál de tus créditos necesitas el paz y salvo?',
 'Tu crédito todavía tiene saldo pendiente. El paz y salvo estará disponible cuando el pago total quede aplicado. Si ya pagaste, puedo ayudarte a verificarlo.',
 'Aún no aparece disponible el paz y salvo. Si ya pagaste la totalidad, puedo revisar si el pago fue aplicado.',
 'Tu crédito figura pagado. Puedes consultar tu paz y salvo en https://finserpay.com/clientes.',
 'Tu crédito figura pagado. En este momento no pude preparar el paz y salvo. Vuelve a pedírmelo en unos minutos.',
]
const receiptGuard=`(intent IS NOT DISTINCT FROM 'receipt' AND expected_reply IN
     ('Todavía no aparecen pagos registrados en tu crédito. Cuando se registre un pago podrás pedirme el recibo por aquí.',
      'No pude preparar un comprobante verificado para esta consulta. Puedes revisar los pagos de cada crédito en https://finserpay.com/clientes.')) THEN`
const certificateGuard=`(${receiptGuard.slice(0,-5)} OR (intent IS NOT DISTINCT FROM 'paz-y-salvo' AND expected_reply IN (${certificateCopies.map(q).join(',')}))) THEN`
const acceptedBalance=contact=>`AND (sent.status IN ('delivered','read') OR (
       (${live}.support_intent(m.text) IS NOT NULL OR (${peaceAt('inbound','m.text')}) IS NOT NULL) AND sent.status IN ('accepted','sent')
       AND prev.action_kind='balance' AND prev.source_digest IS NOT NULL AND prev.scope_ref=s AND prev.owner_revision=rev
       AND prev.proof_digest=proof AND prev.conversation_id=d."conversationId" AND ${signed('d','a')}
       AND sent."conversationId"=d."conversationId" AND sent."contactId"=${contact}
       AND sent."phoneNumberId"=a.phone_number_id AND sent."wabaId"=a.waba_id AND sent."actorKey"='SYSTEM_MOVIL'
       AND sent."userId" IS NULL AND sent."authorName"='Sara · MOVIL AI' AND sent.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
       AND sent."sendStartedAt" BETWEEN d."sentAt" AND m."sentAt"
       AND EXISTS(SELECT FROM public."AttentionMessage" prior_reply WHERE prior_reply.id=sent."messageId"
         AND prior_reply."conversationId"=d."conversationId" AND prior_reply.direction='outbound' AND prior_reply.author='Sara · MOVIL AI'
         AND prior_reply."metaPhoneNumberId"=a.phone_number_id AND prior_reply."metaWamid"=sent.wamid
         AND prior_reply."externalId"='meta:'||sent.wamid AND prior_reply.text=sent.text
         AND prior_reply."sentAt" BETWEEN d."sentAt" AND m."sentAt")
     ))\n`
const patches=[
 [support,body=>exactly(classifier(body,'balance'),'SELECT CASE WHEN ',`SELECT CASE WHEN ${peaceRequest('raw')} THEN 'paz-y-salvo' WHEN `)],
 [topic,body=>classifier(body,'hypothetical-payment')],
 [birth,body=>exactly(body,"'credit-list','payment-history','payment-status'","'credit-list','payment-history','payment-status','hypothetical-payment'")],
 [reserve,body=>exactly(body,receiptGuard,certificateGuard)],
 [native,body=>{
   body=exactly(body,priorStatus,acceptedBalance('b."contactId"'))
   body=exactly(body,`CROSS JOIN LATERAL ${live}.policy(CASE WHEN `,`CROSS JOIN LATERAL ${live}.policy(CASE WHEN (${peaceAt('inbound','m.text')}) IS NOT NULL THEN 'paz y salvo' WHEN `)
   body=exactly(body,`WHEN policy.action_kind='request-document' AND (saved.document IS NOT NULL OR `,`WHEN policy.action_kind='request-document' AND (saved.document IS NOT NULL OR ${captionMemory}(s,rev,proof,inbound) IS NOT NULL OR `)
   return exactly(body,`AND saved.document IS NULL AND ${live}.support_intent(m.text) IS NOT NULL`,`AND saved.document IS NULL AND ${live}.support_intent(coalesce(${peaceAt('inbound','m.text')},m.text)) IS NOT NULL`,2)
 }],
 [bundle,body=>{
   body=exactly(body,priorStatus,acceptedBalance('k.contact_key'))
   body=exactly(body,`coalesce(${identity}.sara_payment_turn(s,rev,proof,m.id,m.text)->>'query',m.text)`,`coalesce(${peaceAt('m.id','m.text')},${identity}.sara_payment_turn(s,rev,proof,m.id,m.text)->>'query',m.text)`,2)
   body=exactly(body,`coalesce(${identity}.sara_payment_turn(s,rev,proof,earlier.id,earlier.text)->>'query',`,`coalesce(${peaceAt('earlier.id','earlier.text')},${identity}.sara_payment_turn(s,rev,proof,earlier.id,earlier.text)->>'query',`,2)
   body=exactly(body,`WHERE p.id=${identity}.sara_payment_recent_document(s,rev,proof,inbound))) END AS supplied_document`,`WHERE p.id=${identity}.sara_payment_recent_document(s,rev,proof,inbound)),${captionMemory}(s,rev,proof,inbound)) END AS supplied_document`)
   return exactly(body,'ELSE NULL END FROM identity_ok t',`|| CASE WHEN t.intent='balance' AND ${live}.account_question_topic(t.request_text)='hypothetical-payment'
     AND (SELECT count(*) FROM selected_credits)=1 THEN coalesce((SELECT jsonb_build_object('hypotheticalPayment',h.value)
       FROM (SELECT ${context}(s,rev,proof,inbound,t.request_text) AS value OFFSET 0) h WHERE h.value IS NOT NULL),'{}'::jsonb) ELSE '{}'::jsonb END
 ELSE NULL END FROM identity_ok t`)
 }],
]
function exactly(body,before,after,count=1){
 if(body.split(before).length!==count+1)throw Error('Unexpected Sara hypothetical payment baseline: '+before.slice(0,100))
 return body.replaceAll(before,()=>after)
}
async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
  p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,
  p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
  FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing Sara hypothetical payment function: '+signature)
 const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
async function presence(db){
 return (await db.query('SELECT count(*)::int AS count FROM unnest($1::text[]) s WHERE to_regprocedure(s) IS NOT NULL',[helperDefinitions.map(x=>x[0])])).rows[0].count
}
async function validateHelpers(db){
 for(const [signature,,,,volatility,body] of helperDefinitions){
   const current=await definition(db,signature)
   const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
      (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
       FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])
   if(current.body!==body||current.authority.definer||current.authority.config!=='{search_path=pg_catalog}'||current.authority.volatility!==volatility[0].toLowerCase()||!acl?.private||!acl.owner_only)
     throw Error('Sara hypothetical payment owner-only helper drift: '+signature)
 }
}
export async function verifySaraHypotheticalPayment(db){
 if(await presence(db)!==helperDefinitions.length)throw Error('Incomplete Sara hypothetical payment upgrade')
 await validateHelpers(db)
 await verifySaraBirthyearAuth(db,{access:'active'})
 const {rows:[checks]}=await db.query(`SELECT bool_and(${live}.support_intent(label)='balance'
   AND ${live}.account_question_topic(label)='hypothetical-payment' AND ${identity}.birth_topic(label)='hypothetical-payment') AS routing,
   ${parser}('Y abonando un millón')=jsonb_build_object('amount',1000000,'kind','unspecified') AS amount,
   ${parser}('A capital')=jsonb_build_object('kind','capital') AS kind,
   ${live}.support_intent('Me dan paz y salvo')='paz-y-salvo' AS peace,
   ${parser}('Ya aboné un millón') IS NULL AND ${parser}('900912345') IS NULL AS negatives
   FROM unnest(ARRAY['Y abonando un millón','Cuánto quedaría debiendo','A capital','En cuotas']) label`)
 if(!checks||Object.values(checks).some(value=>value!==true))throw Error('Sara hypothetical payment classification drift')
 const current=await definition(db,bundle)
 const candidate=await definition(db,native)
 const reservation=await definition(db,reserve)
 if(current.body.split(context+'(s,rev,proof,inbound,t.request_text)').length!==2||
   !current.body.includes(captionMemory+'(s,rev,proof,inbound)')||!candidate.body.includes(captionMemory+'(s,rev,proof,inbound)')||
   !current.body.includes(peaceFollow+'(s,rev,proof,m.id)')||!candidate.body.includes(peaceFollow+'(s,rev,proof,inbound)')||
   reservation.body.split(certificateGuard).length!==2)
   throw Error('Missing Sara verified contextual support route')
 return true
}

/** Install private deterministic parsing and a verified read projection.
 * The existing authority, database operation and runtime grants are reused. */
export async function upgradeSaraHypotheticalPayment(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const present=await presence(db)
 if(present===helperDefinitions.length)return verifySaraHypotheticalPayment(db)
 if(present!==0)throw Error('Partial Sara hypothetical payment upgrade')
 const planned=[]
 for(const [signature,transform] of patches){
   const prior=await definition(db,signature),body=transform(prior.body)
   if(prior.ddl.split(prior.body).length!==2||body===prior.body)throw Error('Unexpected Sara hypothetical payment migration definition')
   planned.push({signature,prior,body})
 }
 for(const [signature,header,returns,lang,volatility,body] of helperDefinitions){
   await db.query(`CREATE FUNCTION ${header} RETURNS ${returns} LANGUAGE ${lang} ${volatility} SET search_path=pg_catalog AS $hypothesis$${body}$hypothesis$`)
   await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 }
 for(const {signature,prior,body} of planned){
   await db.query(exactly(prior.ddl,prior.body,body))
   const current=await definition(db,signature)
   if(current.body!==body||JSON.stringify(current.authority)!==JSON.stringify(prior.authority))throw Error('Sara hypothetical payment authority changed')
   if([birth,bundle,native,reserve].includes(signature)){
     const result=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
       WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(body),hash(prior.body)])
     if(result.rows.length!==1)throw Error('Sara hypothetical payment birth manifest drift: '+signature)
   }
   if(signature===native){
     const hashes=[hash(body),hash(prior.body)]
     if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
       (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
       throw Error('Sara hypothetical payment native manifest drift')
   }
 }
 return verifySaraHypotheticalPayment(db)
}
