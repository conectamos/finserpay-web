import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth,saraMenuCopy} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const turn=identity+'.sara_payment_turn(text,text,text,uuid,text)'
const docContext=identity+'.birth_document_context(text,text,text,uuid)'
const inboundContext=identity+'.birth_inbound(text,text,text,uuid)'
const activeContext=identity+'.birth_active_context(text,text,text,uuid)'
const challenge=identity+'.birth_next(text,text,text,uuid)'
const prompted=identity+'.sara_prompted_document(text,text,text,uuid)'
const topic=live+'.account_question_topic(text)'
const support=live+'.support_intent(text)'
const doc=identity+'.sara_document_text(text)'
const birthTopic=identity+'.birth_topic(text)'
const reserve=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const observe=live+'.observe(text,text,text)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const hash=value=>createHash('sha256').update(value).digest('hex')
const q=value=>"'"+value.replaceAll("'","''")+"'"
export const saraProofCopies=Object.freeze({
 document:'Recibí tu cédula. ¿Quieres revisar un pago o algún dato de tu crédito?',
 edit:'Vi que editaste un mensaje. Confírmame la cédula del titular, sin puntos ni espacios.',
 photo:'Recibí tu comprobante. Para verificar si el pago fue aplicado, compárteme la cédula del titular.',
 image:'Recibí tu imagen. Si es un comprobante, dime «Validar el pago» para revisarlo.',
})
const editMarker='[Edición de mensaje pendiente de confirmación]'
const correctedPattern='^Cédula corregida: ([0-9]{5,12})$'
const corrected=raw=>`${raw}~${q(correctedPattern)}`
const fence=raw=>`(${raw}=${q(editMarker)} OR ${corrected(raw)})`
const editRank=raw=>`CASE WHEN ${raw}=${q(editMarker)} THEN 2 WHEN ${corrected(raw)} THEN 1 ELSE 0 END`
const paymentRequest=live+'.sara_payment_status_request'
const paymentPhoto=identity+'.sara_payment_photo'
const paymentImageTurn=identity+'.sara_payment_image_turn'
const paymentProof=identity+'.sara_payment_proof'
const paymentClaim=identity+'.sara_payment_claim'
const recentDocument=identity+'.sara_payment_recent_document'
const canonical='Validar el pago'
const claimPattern='^validar (el )?pago del [0-9]{2}/[0-9]{2}/[0-9]{4} por [$]?[0-9., ]{1,24}$'
const requestPattern='^((hola|buenas|buenos dias|buenas tardes|buenas noches) )?(por favor )?((quiero |quisiera |necesito |puedes |me puedes |me ayudas a )?(validar|valida|validame|confirmar|confirma) (el |mi |un |este )?(pago|abono|comprobante( de pago)?)|((ya )?(se aplico|se registro|se acredito|aparece|figura|llego|se refleja|quedo aplicado|quedo registrado) (el |mi |un |este )?(pago|abono))|((el |mi |este )?(pago|abono)( ya)? (se aplico|se registro|se acredito|esta aplicado|esta registrado|aparece|figura|llego|se refleja))|te envio (el |mi )?comprobante( de pago)?|adjunto (el |mi )?comprobante( de pago)?|este es (el |mi )?comprobante( de pago)?|comprobante de pago enviado)( por favor| porfa| gracias)?$'
const requestBody=`
 SELECT length(coalesce(raw,''))<=160 AND (trim(raw)~*${q(claimPattern)} OR
 trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))~${q(requestPattern)})
`
// Only a signed Meta image with a supported MIME and native media identifier.
// A SHA may be absent, but malformed hashes are never accepted as proof.
const photoBody=`
 SELECT CASE WHEN jsonb_typeof(value)='object' AND value->>'kind'='image'
   AND value->>'mimeType' IN ('image/jpeg','image/png') AND value->>'mediaId'~'^[0-9]{5,30}$'
   AND (value->>'sha256' IS NULL OR value->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$')
 THEN jsonb_build_object('mediaId',value->>'mediaId','mimeType',value->>'mimeType','sha256',CASE
   WHEN value->>'sha256'~'^[A-Fa-f0-9]{64}$' THEN lower(value->>'sha256')
   WHEN value->>'sha256'~'^[A-Za-z0-9+/]{43}=$' THEN encode(decode(value->>'sha256','base64'),'hex') END) END
`
const signed=(m,a)=>`${m}.direction='inbound' AND ${m}."metaPhoneNumberId"=${a}.phone_number_id
   AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(${m}."metaWamid")<=506 AND ${m}."externalId"='meta:'||${m}."metaWamid"`
const textOnly=m=>`(${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
// A bare picture after a document or payment request is a receipt-check
// candidate, never evidence of a posted payment. Other pictures keep their
// ordinary support route. The outer identity/candidate functions still own
// the Meta conversation binding and all financial access.
const imageTurnBody=`
 SELECT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof) a
 JOIN public."AttentionMessage" m ON m.id=inbound AND ${signed('m','a')}
 JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
 WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
   AND ${paymentPhoto}(m.attachment) IS NOT NULL
   AND (${paymentRequest}(m.text) OR lower(trim(coalesce(m.text,''))) IN ('comprobante','comprobante de pago','recibo de pago','pago realizado','ya pagué','ya pague')
    OR trim(coalesce(m.text,''))='' AND EXISTS(SELECT FROM public."AttentionMessage" p
      WHERE p."conversationId"=c.id AND p.id<>m.id AND ${signed('p','a')} AND ${textOnly('p')}
      AND p."sentAt" BETWEEN m."sentAt"-interval '30 minutes' AND m."sentAt"
      AND (${identity}.sara_document_text(p.text) IS NOT NULL OR ${paymentRequest}(p.text))
      AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=c.id AND n.id NOT IN (p.id,m.id)
        AND ${signed('n','a')} AND ${textOnly('n')} AND n."sentAt" BETWEEN p."sentAt" AND m."sentAt" AND ${fence('n.text')})))
 )
`
// Attach a media descriptor only after read_bundle has independently authorized
// the holder. An explicit reply must match the actual prior image; no arbitrary
// cross-chat lookup and no choosing between several recent images.
const proofBody=`
 WITH source AS MATERIALIZED (SELECT * FROM ${identity}.birth_inbound(s,rev,proof,inbound)),
 candidates AS (
  SELECT ${paymentPhoto}(p.attachment) AS descriptor
  FROM source a JOIN public."AttentionMessage" p ON p."conversationId"=a.conversation_id
   AND ${signed('p','a')} AND p."sentAt" BETWEEN a.sent_at-interval '30 minutes' AND a.sent_at
  WHERE ${paymentPhoto}(p.attachment) IS NOT NULL
    AND (p.id=inbound AND ${paymentImageTurn}(s,rev,proof,inbound)
      OR p.id<>inbound AND NOT ${paymentImageTurn}(s,rev,proof,inbound) AND ${paymentRequest}(a.text) AND a.text!~*${q(claimPattern)}
        AND (a.reply_to_wamid=p."metaWamid" OR a.reply_to_wamid IS NULL AND ${paymentImageTurn}(s,rev,proof,p.id)))
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" n
       WHERE n."conversationId"=a.conversation_id AND n.id NOT IN (p.id,inbound) AND ${signed('n','a')}
       AND ${textOnly('n')} AND n."sentAt" BETWEEN p."sentAt" AND a.sent_at AND ${fence('n.text')})
 ) SELECT (array_agg(descriptor))[1] FROM candidates HAVING count(*)=1
`
const claimBody=`
 SELECT trim(a.text) FROM ${identity}.birth_inbound(s,rev,proof,inbound) a WHERE length(a.text)<=160 AND trim(a.text)~*${q(claimPattern)}
`
// Keep a document sent in the same burst before a previous reply can arrive.
// Its use never authorizes a read. The native holder checks still decide.
const recentDocumentBody=`
 SELECT p.id FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN public."AttentionMessage" p ON p."conversationId"=a.conversation_id AND p.id<>inbound AND ${signed('p','a')}
 WHERE (${paymentRequest}(a.text) OR ${paymentImageTurn}(s,rev,proof,inbound)) AND ${textOnly('p')}
   AND p."sentAt" BETWEEN a.sent_at-interval '30 minutes' AND a.sent_at
   AND ${identity}.sara_document_text(p.text)~'^[0-9]{5,12}$'
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
     AND n.id NOT IN (p.id,inbound) AND ${signed('n','a')} AND ${textOnly('n')}
     AND n."sentAt" BETWEEN p."sentAt" AND a.sent_at
     AND (n.text=${q(editMarker)} OR ((${corrected('n.text')} OR ${identity}.sara_document_text(n.text) IS NOT NULL)
       AND (n."sentAt">p."sentAt" OR n."sentAt"=p."sentAt" AND ${editRank('n.text')}>=${editRank('p.text')})
       AND (${corrected('n.text')} OR ${identity}.sara_document_text(n.text) IS DISTINCT FROM ${identity}.sara_document_text(p.text)))))
   AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id
     AND h."createdAt" BETWEEN p."sentAt" AND a.sent_at AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id
     AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h."sentAt" BETWEEN p."sentAt" AND a.sent_at)
 ORDER BY p."sentAt" DESC,${editRank('p.text')} DESC,p.id DESC LIMIT 1
`
const definitions=[
 [paymentRequest+'(text)',paymentRequest+'(raw text)','boolean','IMMUTABLE',requestBody],
 [paymentPhoto+'(jsonb)',paymentPhoto+'(value jsonb)','jsonb','IMMUTABLE',photoBody],
 [paymentImageTurn+'(text,text,text,uuid)',paymentImageTurn+'(s text,rev text,proof text,inbound uuid)','boolean','STABLE',imageTurnBody],
 [paymentProof+'(text,text,text,uuid)',paymentProof+'(s text,rev text,proof text,inbound uuid)','jsonb','STABLE',proofBody],
 [paymentClaim+'(text,text,text,uuid)',paymentClaim+'(s text,rev text,proof text,inbound uuid)','text','STABLE',claimBody],
 [recentDocument+'(text,text,text,uuid)',recentDocument+'(s text,rev text,proof text,inbound uuid)','uuid','STABLE',recentDocumentBody],
]

async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
 p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
 if(rows.length!==1)throw Error('Missing Sara payment proof function: '+signature)
 const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
const replace=(body,before,after,count=1)=>{
 if(body.split(before).length!==count+1)throw Error('Sara payment proof baseline mismatch: '+before.slice(0,100))
 return body.replaceAll(before,()=>after)
}
// Receipt submissions with a labeled document may follow a signed photo.
const deliveryPattern=String.raw`^[[:blank:]]*(?:le|te)[[:blank:]]+env[ií]o[[:blank:]]+(?:(?:el|la|mi)[[:blank:]]+)?(?:factura|comprobante|recibo)[[:blank:]]+de[[:blank:]]+pago[[:blank:]]*(?:[\r\n]+(?:[[:alpha:]][[:alpha:] '-]{0,79}[\r\n]+)?[[:blank:]]*(?:cc|c\.c\.|c[eé]dula)[[:blank:]]*:?[[:blank:]]*([0-9]{5,12}))?[[:space:]]*$`
const imageCaptionPattern=String.raw`^[[:blank:]]*pago[[:blank:]]+total[[:blank:]]+del[[:blank:]]+(?:celular|cr[eé]dito)[[:blank:]]+([0-9]{5,12})[[:blank:]]*$`
const explicitDelivery=raw=>`(length(coalesce(${raw},''))<=160 AND ${raw}~*${q(deliveryPattern)})`
const normalizeRequest=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const reviewPattern='^(?:por favor )?revisar (?:(?:(?:un|mi|el) )?pago|si se aplico (?:(?:el|mi|un) )?(?:pago|abono))(?: por favor| gracias)?$'
const reviewPayment=raw=>`(length(coalesce(${raw},''))<=160 AND ${normalizeRequest(raw)}~${q(reviewPattern)})`
// A bare request to review a payment is the next installment, while an
// explicit question about an already applied payment remains verification.
const nextReviewMarker='/* sara_review_next_payment_v1 */'
export const saraNextPaymentReviewPattern='^(?:(?:por favor )?revisar (?:(?:un|mi|el|algun) )?pago(?: por favor| gracias)?|algun pago)$'
export const saraReportedPaymentPattern='^(?:por favor )?(?:ya (?:(?:pague|pago)(?: (?:mi|la|el) (?:cuota|pago))?|(?:hice|realice) (?:el|mi) pago)|estoy al dia|pague)(?: por favor| gracias)?$'
export const saraReportedPaymentNativeMarker='Consultar recibo reciente del pago informado.'
export const saraReportedPaymentCopy='Gracias por avisarme. Por favor, envíame el comprobante de pago para que podamos revisarlo.'
const nextReview=raw=>`(length(coalesce(${raw},''))<=160 AND ${normalizeRequest(raw)}~${q(saraNextPaymentReviewPattern)})`
// Explicit due-date questions have the same official next-installment read.
// Verbs of obligation/expiry express a date inquiry; permissive postponement
// requests and reports of an applied payment remain in their own routes.
const nextDueDatePattern='^(?:por favor )?(?:(?:cuando|en que fecha|que dia) (?:(?:(?:tengo que|debo|me toca|me corresponde) pagar)|pago|vence|se vence)(?: (?:mi|la|el))? (?:(?:proxima|proximo) )?(?:cuota|pago)|(?:cual es )?(?:la )?fecha (?:de (?:vencimiento|pago) (?:de )?|del |de )(?:mi |la |el )?(?:proxima cuota|proximo pago|cuota))(?: por favor| gracias)?$'
const nextDueDate=raw=>`(length(coalesce(${raw},''))<=160 AND ${normalizeRequest(raw)}~${q(nextDueDatePattern)})`
const nextPaymentRequest=raw=>`(${nextReview(raw)} OR ${nextDueDate(raw)})`

const reportedPayment=raw=>`(length(coalesce(${raw},''))<=160 AND ${raw}!~'[¿?]' AND ${normalizeRequest(raw)}~${q(saraReportedPaymentPattern)})`
const nextInstallmentRequest='cuando me toca pagar'
const greetingTypoExpanded=raw=>`(length(coalesce(${raw},''))<=60 AND ${normalizeRequest(raw)}~'^(?:buenos diad|(?:hoa|hol|ola)(?: (?:buenos dias|buenas tardes|buenas noches))?)$')`


const greetingTypo=raw=>`(length(coalesce(${raw},''))<=40 AND ${normalizeRequest(raw)}='buenos diad')`
const imageCaption=raw=>`(length(coalesce(${raw},''))<=160 AND ${raw}~*${q(imageCaptionPattern)})`
const compoundDocument=raw=>`(CASE WHEN ${explicitDelivery(raw)} THEN (regexp_match(${raw},${q(deliveryPattern)},'i'))[1] END)`
const captionDocument=raw=>`(CASE WHEN ${imageCaption(raw)} THEN (regexp_match(${raw},${q(imageCaptionPattern)},'i'))[1] END)`
export const saraPaymentCaptionDocumentExpression=captionDocument
const continuationRequestBody=replace(requestBody,' AND (trim(raw)',` AND (${explicitDelivery('raw')} OR ${reviewPayment('raw')} OR trim(raw)`)
const nextReviewRequestBody=replace(continuationRequestBody,reviewPayment('raw'),`(${reviewPayment('raw')} AND NOT ${nextReview('raw')}) ${nextReviewMarker}`)
const continuationImageTurnBody=replace(imageTurnBody,`AND (${paymentRequest}(m.text) OR`, `AND (${imageCaption('m.text')} OR ${paymentRequest}(m.text) OR`)
const continuationProofBody=replace(proofBody,`a.reply_to_wamid IS NULL AND ${paymentImageTurn}(s,rev,proof,p.id)`,
 `a.reply_to_wamid IS NULL AND (${paymentImageTurn}(s,rev,proof,p.id) OR ((${explicitDelivery('a.text')} OR ${reviewPayment('a.text')}) AND trim(coalesce(p.text,''))=''
       AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id
         AND h."createdAt" BETWEEN p."sentAt" AND a.sent_at AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
       AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id
         AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h."sentAt" BETWEEN p."sentAt" AND a.sent_at)))`)
const continuationRecentDocumentBody=`
 SELECT CASE WHEN ${imageCaption('a.text')} AND ${paymentImageTurn}(s,rev,proof,inbound) THEN
    CASE WHEN EXISTS(SELECT FROM public."Credito" x WHERE ${identity}.phone(x."clienteTelefono")=a.contact_key
      AND ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=${captionDocument('a.text')}) THEN inbound END
   WHEN ${compoundDocument('a.text')} IS NOT NULL THEN inbound ELSE (${recentDocumentBody}) END
 FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
`
const continuationBodies=new Map([
 [paymentRequest+'(text)',continuationRequestBody],
 [paymentImageTurn+'(text,text,text,uuid)',continuationImageTurnBody],
 [paymentProof+'(text,text,text,uuid)',continuationProofBody],
 [recentDocument+'(text,text,text,uuid)',continuationRecentDocumentBody],
])
const captionFence=(alias,previous)=>`(${signed(alias,'a')} AND ${paymentPhoto}(${alias}.attachment) IS NOT NULL AND ${captionDocument(alias+'.text')} IS NOT NULL AND ${captionDocument(alias+'.text')} IS DISTINCT FROM ${previous})`
const continuationPatches=[
 [doc,body=>replace(body,"WHEN text~'^[0-9]{5,15}$' THEN text",`WHEN ${compoundDocument('text')} IS NOT NULL THEN ${compoundDocument('text')}\n    WHEN text~'^[0-9]{5,15}$' THEN text`)],
 [turn,body=>replace(body,"\n   phrase:=trim(regexp_replace",`\n   IF (${explicitDelivery('raw')} OR ${reviewPayment('raw')} OR ${greetingTypo('raw')}) AND EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) b WHERE b.text IS NOT DISTINCT FROM raw) THEN\n     RETURN jsonb_build_object('query',CASE WHEN ${greetingTypo('raw')} THEN '?' ELSE 'Validar el pago' END,'at',(SELECT b.sent_at FROM ${identity}.birth_inbound(s,rev,proof,inbound) b));\n   END IF;\n   phrase:=trim(regexp_replace`)],
 [docContext,body=>{
  body=replace(body,docFence('m','d.document_inbound_id'),`${docFence('m','d.document_inbound_id')} OR ${captionFence('m','d.document')}`)
  return replace(body,`SELECT ${identity}.sara_document_text(p.text),p.id,inbound FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound)`,
   `SELECT coalesce(${identity}.sara_document_text(p.text),CASE WHEN p.id=inbound AND ${paymentImageTurn}(s,rev,proof,p.id) THEN ${captionDocument('p.text')} END),p.id,inbound FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound)`)
 }],
 [activeContext,body=>replace(body,docFence('other','source.id'),`${docFence('other','source.id')} OR ${captionFence('other','doc.value')}`)],
 [challenge,body=>replace(body,fence('edit.text'),`(${fence('edit.text')} OR ${captionFence('edit',`${identity}.sara_document_text(original.text)`)})`)],
 [native,body=>{
   body=replace(body,`WHEN ${payQuery} AND saved.document IS NULL THEN ${q(saraProofCopies.photo)}`,`WHEN ${payQuery} AND saved.document IS NULL AND ${reviewPayment('m.text')} THEN ${q(saraMenuCopy.prompt)} WHEN ${payQuery} AND saved.document IS NULL THEN ${q(saraProofCopies.photo)}`)
   body=replace(body,docFence('n','d.id'),`${docFence('n','d.id')} OR ${captionFence('n',`${identity}.sara_document_text(d.text)`)}`,2)
   body=replace(body,docFence('other','d.id'),`${docFence('other','d.id')} OR ${captionFence('other',`${identity}.sara_document_text(d.text)`)}`)
   return replace(body,docFence('other','source.id'),`${docFence('other','source.id')} OR ${captionFence('other','doc.value')}`)
 }],
 [bundle,body=>{
   body=replace(body,docFence('other','d.id'),`${docFence('other','d.id')} OR ${captionFence('other',`${identity}.sara_document_text(d.text)`)}`)
   return replace(body,`SELECT ${identity}.sara_document_text(p.text) FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound)`,
    `SELECT coalesce(${identity}.sara_document_text(p.text),CASE WHEN p.id=inbound AND ${paymentImageTurn}(s,rev,proof,p.id) THEN ${captionDocument('p.text')} END) FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound)`)
 }],
]
const payQuery=`payment_turn.info->>'query'=${q(canonical)}`
const payCopies=q(saraProofCopies.document)
const denied=q('Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.')
const menu=q('¡Listo! ¿Qué quieres revisar de tu crédito?')
const greeting=q('¡Hola! 😊 ¿Me compartes la cédula del titular para ayudarte?')
const docMarker=q(saraProofCopies.edit)
const docFence=(alias,sourceId)=>`(${alias}.id<>${sourceId} AND ${fence(alias+'.text')})`

const routeProof=`   IF ${paymentImageTurn}(s,rev,proof,inbound) AND EXISTS(SELECT FROM public."AttentionMessage" proof_message WHERE proof_message.id=inbound AND proof_message.text IS NOT DISTINCT FROM raw) THEN
     RETURN jsonb_build_object('query',${q(canonical)},'at',(SELECT proof_message."sentAt" FROM public."AttentionMessage" proof_message WHERE proof_message.id=inbound AND proof_message.text IS NOT DISTINCT FROM raw));
   END IF;`
const statusCase=`SELECT CASE WHEN ${paymentRequest}(raw) THEN 'payment-status' `
const supportCase=`SELECT CASE WHEN ${paymentRequest}(raw) THEN 'balance' `
const normalizedProof=`(${paymentImageTurn}(s,rev,proof,inbound) OR (m.attachment IS NULL OR m.attachment='null'::jsonb))`
const requestSource=`CASE WHEN t.holder_year_session IS NOT NULL AND EXISTS(SELECT FROM ${identity}.birth_session sy WHERE sy.session_ref=t.holder_year_session AND sy.verified_inbound_id=inbound)
   THEN (SELECT sy.request_inbound_id FROM ${identity}.birth_session sy WHERE sy.session_ref=t.holder_year_session) ELSE inbound END`
const appendProof=`
 || CASE WHEN ${live}.account_question_topic(t.request_text)='payment-status' THEN
   coalesce((SELECT jsonb_build_object('paymentClaimText',claim.value) FROM (SELECT ${paymentClaim}(s,rev,proof,${requestSource}) AS value OFFSET 0) claim WHERE claim.value IS NOT NULL),
      (SELECT jsonb_build_object('paymentProof',photo.value) FROM (SELECT ${paymentProof}(s,rev,proof,${requestSource}) AS value OFFSET 0) photo WHERE photo.value IS NOT NULL),'{}'::jsonb)
   ELSE '{}'::jsonb END
`
export function paymentProofBirthInboundBody(body){
 return replace(body,"AND (m.attachment IS NULL OR m.attachment='null'::jsonb)",`AND ${normalizedProof}`)
}

function identityFences(body,alias,sourceId,count=1){
 const marker=`OR lower(trim(${alias}.text)) IN ('cambiar cédula','cambiar cedula')`
 return replace(body,marker,marker+` OR ${docFence(alias,sourceId)}`,count)
}
function patchNative(body){
 body=replace(body,'(n."sentAt",n.id)>(m."sentAt",m.id)',`(n."sentAt",${editRank('n.text')},n.id)>(m."sentAt",${editRank('m.text')},m.id)`)
 // A reply to the edited original does not supersede the later, signed
 // correction. The existing human and all other outbound guards remain.
 const editedOriginalReply=`(${corrected('m.text')} AND EXISTS(SELECT FROM ${live}.turn prior_turn JOIN public."AttentionMetaOutbox" prior_out ON prior_out.id=prior_turn.outbox_id
    JOIN public."AttentionMessage" prior_in ON prior_in.id=prior_turn.inbound_id AND prior_in."conversationId"=c.id AND ${signed('prior_in','a')}
    WHERE prior_turn.conversation_id=c.id AND prior_turn.scope_ref=s AND prior_turn.owner_revision=rev AND prior_turn.proof_digest=proof
      AND prior_in."metaWamid"=m."replyToWamid" AND prior_in."sentAt"<=m."sentAt" AND prior_out."messageId"=n.id
      AND prior_out."conversationId"=c.id AND prior_out."actorKey"='SYSTEM_MOVIL' AND prior_out."authorName"='Sara · MOVIL AI'
      AND prior_out."phoneNumberId"=a.phone_number_id AND prior_out."wabaId"=a.waba_id AND prior_out."contactId"=b."contactId"
      AND prior_out.status IN ('accepted','sent','delivered','read')))`
 body=replace(body,`(n.direction='outbound' AND n."sentAt">=m."sentAt")`,`(n.direction='outbound' AND n."sentAt">=m."sentAt" AND NOT ${editedOriginalReply})`)
 body=replace(body,`WHEN payment_turn.info->>'query'='cuando me toca pagar' THEN 'cuando me toca pagar'`,`WHEN ${payQuery} THEN ${q(canonical)} WHEN payment_turn.info->>'query'='cuando me toca pagar' THEN 'cuando me toca pagar'`)
 body=replace(body,'m.text) END,m.attachment) policy',`m.text) END,CASE WHEN ${payQuery} THEN NULL::jsonb ELSE m.attachment END) policy`)
 body=replace(body,`WHEN policy.action_kind='request-document' AND saved.document IS NOT NULL THEN 'balance'`,`WHEN policy.action_kind='request-document' AND (saved.document IS NOT NULL OR ((${payQuery} OR ${paymentRequest}(m.text)) AND ${recentDocument}(s,rev,proof,inbound) IS NOT NULL)) THEN 'balance' WHEN ${payQuery} AND saved.document IS NULL THEN 'request-document'`)
 body=replace(body,`WHEN payment_turn.info->>'query'='cuando me toca pagar' AND saved.document IS NULL THEN`, `WHEN ${payQuery} AND saved.document IS NULL THEN ${q(saraProofCopies.photo)} WHEN payment_turn.info->>'query'='cuando me toca pagar' AND saved.document IS NULL THEN`)
 body=replace(body,`sent.text=${menu}`,`sent.text IN (${menu},${payCopies})`)
 body=identityFences(body,'n','d.id',2)
 const savedFence=`movil_collections_identity.sara_document_text(other.text)<>movil_collections_identity.sara_document_text(d.text)) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula')`
 body=replace(body,savedFence,savedFence+` OR ${docFence('other','d.id')}`)
 const sessionFence=`movil_collections_identity.sara_document_text(other.text)<>doc.value) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula')`
 body=replace(body,sessionFence,sessionFence+` OR ${docFence('other','source.id')}`)
 // A corrected or unsolicited document is an identifying input, not a
 // finance command. Acknowledgement enables future explicit queries, which
 // still require the holder checks. A genuine existing birth offer wins.
 return `SELECT proof_base.inbound_id,proof_base.conversation_id,proof_base.conversation_version,proof_base.inbound_at,proof_base.contact_key,proof_base.inbound_wamid,
 CASE WHEN response.copy=${docMarker} THEN 'request-document' WHEN response.copy IS NOT NULL OR image_context.copy IS NOT NULL THEN 'clarification' ELSE proof_base.action_kind END,
 coalesce(response.copy,image_context.copy,proof_base.reply_text)
 FROM (${body}) proof_base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)
 LEFT JOIN LATERAL (SELECT CASE
   WHEN a.text=${q(editMarker)} THEN ${docMarker}
   WHEN (${corrected('a.text')} OR (${identity}.sara_document_text(a.text) IS NOT NULL AND proof_base.reply_text=${denied}))
     AND proof_base.reply_text<>${q('Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.')}
     THEN ${payCopies} END AS copy
 FROM ${identity}.birth_inbound(s,rev,proof,inbound) a WHERE a.conversation_id=proof_base.conversation_id AND a.contact_key=proof_base.contact_key OFFSET 0) response ON true${obsoleteImageJoin}`
}

// Exact original wrapper retained as the deployed migration baseline.
const obsoleteImageJoin=`
 LEFT JOIN LATERAL (SELECT ${q(saraProofCopies.image)} AS copy FROM ${live}.authorized(s,rev,proof) owner
   JOIN public."AttentionMessage" current_message ON current_message.id=proof_base.inbound_id AND current_message."conversationId"=proof_base.conversation_id AND ${signed('current_message','owner')}
   WHERE (proof_base.action_kind='handoff' AND trim(coalesce(current_message.text,''))='' AND ${paymentPhoto}(current_message.attachment) IS NOT NULL)
     OR (proof_base.action_kind='clarification' AND proof_base.reply_text IN ('Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?','Con gusto. ¿Qué quieres revisar primero, tu crédito o un pago?','Claro, cuéntame un poco más y te ayudo.')
       AND ${textOnly('current_message')} AND ${identity}.sara_document_text(current_message.text) IS NULL
       AND ${live}.support_intent(current_message.text) IS NULL AND trim(current_message.text)~'^[[:alpha:]][[:alpha:]''-]{1,29}( [[:alpha:]][[:alpha:]''-]{1,29}){1,4}$'
       AND lower(trim(current_message.text)) !~ '(^| )(asesor|humano|persona|quiero|necesito|puedo|no|pago|cuota|gracias|ayuda)( |$)'
       AND EXISTS(SELECT FROM public."AttentionMessage" prior_image WHERE prior_image."conversationId"=proof_base.conversation_id
           AND ${signed('prior_image','owner')} AND prior_image."sentAt" BETWEEN current_message."sentAt"-interval '10 minutes' AND current_message."sentAt"
           AND prior_image.id<>current_message.id AND ${paymentPhoto}(prior_image.attachment) IS NOT NULL)) OFFSET 0
 ) image_context ON response.copy IS NULL`
const typedProofFallback=`WHEN ${payQuery} AND saved.document IS NULL AND ${reviewPayment('m.text')} THEN ${q(saraMenuCopy.prompt)} WHEN ${payQuery} AND saved.document IS NULL THEN ${q(saraProofCopies.photo)}`
const typedDocumentFallback=`WHEN ${payQuery} AND saved.document IS NULL THEN ${q(saraMenuCopy.prompt)}`
export function retireSaraPaymentImagePrompts(body){
 body=replace(body,obsoleteImageJoin,'')
 body=replace(body,"WHEN response.copy IS NOT NULL OR image_context.copy IS NOT NULL THEN 'clarification'","WHEN response.copy IS NOT NULL THEN 'clarification'")
 body=replace(body,'coalesce(response.copy,image_context.copy,proof_base.reply_text)','coalesce(response.copy,proof_base.reply_text)')
 return replace(body,typedProofFallback,typedDocumentFallback)
}
export function saraPaymentImagePromptsRetired(body){
 return !body.includes('image_context')&&!body.includes(saraProofCopies.image)&&!body.includes(saraProofCopies.photo)&&
   body.split(typedDocumentFallback).length===2
}
const patches=[
 [support,body=>replace(body,'SELECT CASE WHEN ',supportCase+'WHEN ')],
 [topic,body=>replace(body,'SELECT CASE WHEN ',statusCase+'WHEN ')],
 [birthTopic,body=>replace(body,"'credit-list','payment-history'","'credit-list','payment-history','payment-status'")],
 [doc,body=>replace(body,"WHEN text~'^[0-9]{5,15}$' THEN text",`WHEN ${corrected('text')} THEN (regexp_match(text,${q(correctedPattern)}))[1]\n    WHEN text~'^[0-9]{5,15}$' THEN text`)],
 [inboundContext,paymentProofBirthInboundBody],
 [turn,body=>replace(body,"\n   phrase:=trim(regexp_replace",'\n'+routeProof+`\n   IF raw=${q(editMarker)} AND EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) b WHERE b.text=raw) THEN\n     RETURN jsonb_build_object('query','?','at',(SELECT b.sent_at FROM ${identity}.birth_inbound(s,rev,proof,inbound) b));\n   END IF;\n   phrase:=trim(regexp_replace`)],
 [docContext,body=>{
   body=identityFences(body,'m','d.document_inbound_id')
   body=replace(body,`o.text IN (${denied},`, `o.text IN (${payCopies},${denied},`)
   body=replace(body,`o.text=${greeting}`,`o.text IN (${greeting},${docMarker})`)
   body=replace(body,"AND (p.attachment IS NULL OR p.attachment='null'::jsonb)",`AND (${textOnly('p')} OR ${paymentImageTurn}(s,rev,proof,p.id))`)
   return replace(body,`SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)`,
     `SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)
     UNION ALL SELECT ${identity}.sara_document_text(p.text),p.id,inbound FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound)
       AND NOT EXISTS(SELECT FROM direct) AND NOT EXISTS(SELECT FROM remembered)`)
 }],
 [prompted,body=>{
   body=replace(body,`o.text=${greeting}`,`o.text IN (${greeting},${docMarker})`)
   return replace(body,"AND (p.attachment IS NULL OR p.attachment='null'::jsonb)",`AND (${textOnly('p')} OR ${paymentImageTurn}(s,rev,proof,p.id))`)
 }],
 [activeContext,body=>identityFences(body,'other','source.id')],
 [challenge,body=>replace(body,'WHERE c.consumed_at IS NULL AND c.expires_at>clock_timestamp() ORDER BY',`WHERE c.consumed_at IS NULL AND c.expires_at>clock_timestamp()
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" edit JOIN public."AttentionMessage" original ON original.id=c.document_inbound_id
     WHERE edit."conversationId"=a.conversation_id AND edit.id<>original.id AND ${signed('edit','a')}
       AND edit."sentAt" BETWEEN original."sentAt" AND a.sent_at AND ${fence('edit.text')}) ORDER BY`)],
 [native,patchNative],
 [observe,body=>{
   body=replace(body,`FROM public."AttentionMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound'\n     ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) latest`,
     `FROM public."AttentionMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound'
     AND m."sentAt"=(SELECT z."sentAt" FROM public."AttentionMessage" z WHERE z."conversationId"=c.id AND z.direction='inbound' ORDER BY z."sentAt" DESC,z.id DESC LIMIT 1)
     ORDER BY ${editRank('m.text')} DESC,m.id DESC LIMIT 1) latest`)
   body=replace(body,`SELECT m.id,m."sentAt",m."metaWamid",m."metaPhoneNumberId"`,`SELECT m.id,m."sentAt",m."metaWamid",m."metaPhoneNumberId",m.text`)
   return replace(body,`AND n.direction='outbound' AND n."sentAt">=latest."sentAt")`,`AND n.direction='outbound' AND n."sentAt">=latest."sentAt" AND NOT (${corrected('latest.text')}))`)
 }],
 [bundle,body=>{
   body=identityFences(body,'other','d.id')
   body=replace(body,`sent.text=${menu}`,`sent.text IN (${menu},${payCopies})`)
   body=replace(body,"AND (m.attachment IS NULL OR m.attachment='null'::jsonb)",`AND ${normalizedProof}`)
   body=replace(body,`ELSE (SELECT min(${identity}.sara_document_text(d.text)) AS document`,`ELSE coalesce((SELECT min(${identity}.sara_document_text(d.text)) AS document`)
   body=replace(body,`HAVING count(DISTINCT ${identity}.sara_document_text(d.text))=1) END AS supplied_document`,
     `HAVING count(DISTINCT ${identity}.sara_document_text(d.text))=1), (SELECT ${identity}.sara_document_text(p.text) FROM public."AttentionMessage" p WHERE p.id=${recentDocument}(s,rev,proof,inbound))) END AS supplied_document`)
   // Use to_jsonb for backwards compatibility with historic imported rows
   // before the effective-payment-date flag was introduced.
   body=replace(body,`p.valor,p."fechaAbono" FROM public."CreditoAbono" p`,`p.valor,p."fechaAbono",coalesce(to_jsonb(p)->'fechaEfectivaPagoVerificada','false'::jsonb)='true'::jsonb AS effective_verified FROM public."CreditoAbono" p`)
   body=replace(body,`jsonb_build_object('id',p.id,'valor',p.valor,'fechaAbono',p."fechaAbono") ORDER BY`, `jsonb_build_object('id',p.id,'valor',p.valor,'fechaAbono',p."fechaAbono") || CASE WHEN ${live}.account_question_topic(t.request_text)='payment-status' THEN jsonb_build_object('fechaEfectivaPagoVerificada',p.effective_verified) ELSE '{}'::jsonb END ORDER BY`)
   return replace(body,'ELSE NULL END FROM identity_ok t',appendProof+' ELSE NULL END FROM identity_ok t')
 }],
 [reserve,body=>replace(body,'row.inbound_wamid,expected_reply;',`CASE WHEN EXISTS(SELECT FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound' AND ${fence('m.text')}) THEN '' ELSE row.inbound_wamid END,expected_reply;`)],
]
const manifestTable=identity+'.birth_manifest'
async function updateManifest(db,signature,before,after){
 const {rows}=await db.query(`SELECT functions#>>ARRAY[$1,'sha'] AS hash FROM ${manifestTable} WHERE singleton AND active`,[signature])
 if(rows.length!==1)throw Error('Sara payment proof birth manifest missing')
 if(rows[0].hash!==null){
  if(rows[0].hash!==hash(before))throw Error('Sara payment proof birth manifest drift: '+signature)
  const result=await db.query(`UPDATE ${manifestTable} SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false) WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(after),hash(before)])
  if(result.rows.length!==1)throw Error('Sara payment proof birth manifest drift')
 }
 if(signature===native){
  const hashes=[hash(after),hash(before)]
  if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
     (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)throw Error('Sara payment proof native manifest drift')
 }
}
const installedSignatures=definitions.map(d=>d[0])
async function presence(db){
 const {rows}=await db.query('SELECT count(*)::int AS count FROM unnest($1::text[]) sig WHERE to_regprocedure(sig) IS NOT NULL',[installedSignatures])
 return rows[0].count
}
export async function verifyInstalledSaraPaymentProofContext(db){
 if(await presence(db)===0)return false
 return verifySaraPaymentProofContext(db)
}
export async function verifySaraPaymentProofContext(db){
 if(await presence(db)!==definitions.length)throw Error('Sara payment proof functions incomplete')
 let current=0
 for(const [signature,,,volatility,body] of definitions){
  const next=await definition(db,signature)
  const upgraded=continuationBodies.get(signature)
  const reviewRevision=signature===paymentRequest+'(text)'&&next.body===nextReviewRequestBody
  if(upgraded&&(next.body===upgraded||reviewRevision))current++
  const {rows}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT p.proowner=current_user::regrole AND NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl WHERE acl.grantee<>p.proowner) FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])
  if((next.body!==body&&next.body!==upgraded&&!reviewRevision)||next.authority.definer||next.authority.config!=='{search_path=pg_catalog}'||next.authority.volatility!==volatility[0].toLowerCase()||rows[0]?.private!==true||rows[0]?.owner_only!==true)throw Error('Sara payment proof helper drift: '+signature)
 }
 if(current!==0&&current!==continuationBodies.size)throw Error('Partial Sara payment proof continuation')
 await verifySaraBirthyearAuth(db,{access:'active'})
 const {rows:[checks]}=await db.query(`SELECT ${live}.account_question_topic('Validar el pago')='payment-status' AS topic,${live}.support_intent('Validar el pago')='balance' AS intent,${identity}.birth_topic('Validar el pago')='payment-status' AS birth,
 ${identity}.sara_document_text('Cédula corregida: 990000001')='990000001' AS corrected`)
 if(!checks||Object.values(checks).some(value=>value!==true))throw Error('Sara payment proof classification mismatch')
 if(current)await verifyContinuationClassification(db)
 return true
}

async function verifyContinuationClassification(db){
 const synthetic='Le envío factura de pago\nNombre Ficticio\nCc 1234567890'
 const plainCaption='Pago total del celular 1234567890'
 const nextReviewInstalled=(await definition(db,paymentRequest+'(text)')).body===nextReviewRequestBody
 const expectedReview=nextReviewInstalled?'next-payment':'payment-status'
 const {rows:[checks]}=await db.query(`SELECT ${identity}.sara_document_text($1)='1234567890' AS document,
   ${live}.account_question_topic($1)='payment-status' AS topic,${live}.support_intent($1)='balance' AS intent,
   ${identity}.sara_document_text($2) IS NULL AS text_caption_not_document,
   (SELECT bool_and(${live}.account_question_topic(raw)=$3 AND ${live}.support_intent(raw)='balance' AND ${identity}.birth_topic(raw)=$3)
    FROM unnest(ARRAY['Revisar un pago','Revisar pago','Revisar mi pago']) raw) AS review,
   ${live}.account_question_topic('Revisar si se aplicó el pago')='payment-status' AS explicit_review,
   NOT ${paymentRequest}('DESCARGAR ULTIMO RECIBO DE PAGO') AS receipt_copy_distinct`,[synthetic,plainCaption,expectedReview])
 if(!checks||Object.values(checks).some(value=>value!==true))throw Error('Sara payment proof continuation classification mismatch')
 const currentTurn=await definition(db,turn),currentBundle=await definition(db,bundle)
 if(!currentTurn.body.includes(explicitDelivery('raw'))||!currentTurn.body.includes(reviewPayment('raw'))||!currentTurn.body.includes(greetingTypo('raw'))||!currentBundle.body.includes(captionDocument('p.text')))throw Error('Sara payment proof continuation route drift')
}

export async function verifySaraPaymentProofContinuation(db){
 await verifySaraPaymentProofContext(db)
 for(const [signature,body] of continuationBodies){
  const actual=(await definition(db,signature)).body
  if(actual!==body&&!(signature===paymentRequest+'(text)'&&actual===nextReviewRequestBody))throw Error('Sara payment proof continuation missing')
 }
 return true
}

export async function upgradeSaraPaymentProofContinuation(db){
 await verifySaraPaymentProofContext(db)
 const installed=await definition(db,paymentRequest+'(text)')
 if(installed.body===continuationRequestBody||installed.body===nextReviewRequestBody)return verifySaraPaymentProofContinuation(db)
 for(const [signature,body] of continuationBodies){
  const prior=await definition(db,signature),legacy=definitions.find(item=>item[0]===signature)[4]
  if(prior.body!==legacy||prior.ddl.split(prior.body).length!==2)throw Error('Sara payment proof continuation baseline drift: '+signature)
  await db.query(replace(prior.ddl,prior.body,body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara payment proof continuation authority drift: '+signature)
 }
 for(const [signature,transform] of continuationPatches){
  const prior=await definition(db,signature),body=transform(prior.body)
  if(prior.body===body||prior.ddl.split(prior.body).length!==2||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Sara payment proof continuation baseline drift: '+signature)
  await db.query(replace(prior.ddl,prior.body,body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara payment proof continuation authority drift: '+signature)
  await updateManifest(db,signature,prior.body,body)
 }
 return verifySaraPaymentProofContinuation(db)
}

/** Run inside the existing owner-locked release transaction. Every modified
 * function retains its exact metadata and receives the existing manifest SHA. */
export async function upgradeSaraPaymentProofContext(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const exists=await presence(db)
 if(exists===definitions.length)return verifySaraPaymentProofContext(db)
 if(exists!==0)throw Error('Partial Sara payment proof migration')
 for(const [signature,declaration,returns,volatility,body] of definitions){
  await db.query(`CREATE FUNCTION ${declaration} RETURNS ${returns} LANGUAGE sql ${volatility} SET search_path=pg_catalog AS $proof$${body}$proof$`)
  await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 }
 for(const [signature,transform] of patches){
  const prior=await definition(db,signature),updated=transform(prior.body)
  if(updated===prior.body||prior.ddl.split(prior.body).length!==2||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected Sara payment proof baseline: '+signature)
  await db.query(replace(prior.ddl,prior.body,updated))
  const next=await definition(db,signature)
  if(next.body!==updated||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara payment proof authority changed: '+signature)
  await updateManifest(db,signature,prior.body,next.body)
 }
 return verifySaraPaymentProofContext(db)
}

// Forward-only correction for the bare payment-review command and ordinary
// reports that a payment was made. Exact native receipt-button handling,
// images, and explicit verification remain separate existing mechanisms.
const reviewTopicAnchor=`WHEN ${paymentRequest}(raw) THEN 'payment-status'`
const reviewTopicProjection=`WHEN ${nextPaymentRequest('raw')} THEN 'next-payment' ${nextReviewMarker}
 WHEN ${reportedPayment('raw')} THEN NULL ${reviewTopicAnchor}`
const reviewSupportAnchor=`WHEN ${paymentRequest}(raw) THEN 'balance'`
const reviewSupportProjection=`WHEN ${nextPaymentRequest('raw')} THEN 'balance' WHEN ${reportedPayment('raw')} THEN 'receipt' ${reviewSupportAnchor}`
const turnReviewAnchor=`   IF (${explicitDelivery('raw')} OR ${reviewPayment('raw')} OR ${greetingTypo('raw')})`
const turnReviewProjection=`   IF (${nextPaymentRequest('raw')} OR ${greetingTypoExpanded('raw')}) AND EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) b WHERE b.text IS NOT DISTINCT FROM raw) THEN
     RETURN jsonb_build_object('query',CASE WHEN ${greetingTypoExpanded('raw')} THEN '?' ELSE ${q(nextInstallmentRequest)} END,'at',(SELECT b.sent_at FROM ${identity}.birth_inbound(s,rev,proof,inbound) b));
   END IF;
${turnReviewAnchor}`
const policyKindAnchor="WHEN message='continuar' THEN 'clarification'"
const policyKindProjection=`WHEN ${reportedPayment('raw')} THEN 'request-document' WHEN ${nextPaymentRequest('raw')} THEN 'request-document' ${policyKindAnchor}`
const policyReplyAnchor="WHEN message='continuar' THEN 'Puedo orientarte"
const policyReplyProjection=`WHEN ${reportedPayment('raw')} THEN 'Claro, compárteme tu número de cédula para revisar tu crédito.' WHEN ${nextPaymentRequest('raw')} THEN 'Claro, compárteme tu número de cédula para revisar tu crédito.' ${policyReplyAnchor}`

const physicalReported=`EXISTS(SELECT FROM public."AttentionMessage" physical WHERE physical.id=inbound AND ${reportedPayment('physical.text')} AND (physical.attachment IS NULL OR physical.attachment='null'::jsonb))`
const reportReadAnchor=`FROM identity_ok t WHERE ${identity}.sara_image_handoff_route(s,rev,proof,inbound) IS NULL AND NOT ${identity}.sara_human_closure_hold(s,rev,proof,inbound)`
const reportReadProjection=`${reportReadAnchor}
 AND (NOT (${physicalReported}) OR (t.intent='receipt' AND t.alternate_grant IS NULL AND t.holder_year_session IS NULL))`
// The existing exact native paid-button path identifies a unique holder using
// the registered primary WhatsApp. Keep that same lookup when a report has
// no prior document. Still require the original identity_ok, linked-credit,
// exact recipient, unique document and single authorized receipt checks.
const reportPrimaryAnchor=`CASE WHEN year_session.session_ref IS NOT NULL THEN year_session.document WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text`
const reportPrimaryProjection=`CASE WHEN year_session.session_ref IS NOT NULL THEN year_session.document
 WHEN ${reportedPayment('m.text')} AND k.contact_key~'^573[0-9]{9}$' THEN (
   SELECT min(primary_doc.document) FROM (
    SELECT ${identity}.document(primary_credit."clienteDocumento",primary_credit."clienteTipoDocumento") AS document
    FROM public."Credito" primary_credit
    WHERE pg_catalog.right(pg_catalog.regexp_replace(primary_credit."clienteTelefono",'[^0-9]','','g'),10)=pg_catalog.right(k.contact_key,10)
      AND ${identity}.phone(primary_credit."clienteTelefono")=k.contact_key
    ORDER BY primary_credit.id LIMIT 101) primary_doc
   HAVING count(*) BETWEEN 1 AND 100 AND count(primary_doc.document)=count(*) AND count(DISTINCT primary_doc.document)=1)
 WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text`
const reportMarkerAnchor=` || CASE WHEN t.intent='balance' AND NOT t.holder_year_extension AND ${live}.account_question_topic(t.request_text)='pay-installment'`
const reportMarkerProjection=` || CASE WHEN t.intent='receipt' AND ${physicalReported} THEN jsonb_build_object('reportedPayment',true) ELSE '{}'::jsonb END
${reportMarkerAnchor}`
const reportNativeActionAnchor=" CASE WHEN base.action_kind IN ('greeting','thanks','clarification','request-document') AND dmodel.intent IN ('greeting','thanks') THEN dmodel.intent"
const reportNativeReplyAnchor=" CASE WHEN base.action_kind IN ('greeting','thanks','clarification','request-document') AND dmodel.intent IN ('greeting','thanks') THEN\n"
const reportNativeCurrent=`${reportedPayment('raw.text')} AND (raw.attachment IS NULL OR raw.attachment='null'::jsonb)`
const reportNativeActionProjection=` CASE WHEN ${reportNativeCurrent} THEN 'balance' WHEN ${reportNativeActionAnchor.slice(' CASE WHEN '.length)}`
const reportNativeReplyProjection=` CASE WHEN ${reportNativeCurrent} THEN ${q(saraReportedPaymentNativeMarker)} WHEN ${reportNativeReplyAnchor.slice(' CASE WHEN '.length)}`
const reportReserveCondition=`row.action_kind='balance' AND row.reply_text=${q(saraReportedPaymentNativeMarker)} AND expected_kind='clarification'
   AND expected_reply=${q(saraReportedPaymentCopy)} AND expected_source_digest IS NULL AND expected_document_digest IS NULL`
const reportStartCondition=`current_row.action_kind='balance' AND current_row.reply_text=${q(saraReportedPaymentNativeMarker)} AND t.action_kind='clarification'
   AND o.text=${q(saraReportedPaymentCopy)} AND t.source_digest IS NULL AND t.document_digest IS NULL AND o.attachment IS NULL AND o.template IS NULL`
const reportReserveKindAnchor="ELSIF row.action_kind<>expected_kind AND NOT (row.action_kind='balance' AND expected_kind='document') THEN RETURN;"
const reportReserveCopyAnchor="ELSIF expected_source_digest IS NOT NULL OR row.reply_text<>expected_reply THEN RETURN;"
const reportStartKindAnchor="ELSIF current_row.action_kind<>t.action_kind AND NOT(current_row.action_kind='balance' AND t.action_kind='document') THEN RETURN false;"
const reportStartCopyAnchor="ELSIF current_row.reply_text<>o.text THEN RETURN false;"
const publicReportException=(condition,anchor)=>`ELSIF ${condition} THEN NULL; ${anchor}`
const startSend=live+'.start_send(text,text,text,uuid,uuid)'
const reviewNativeSignatures=[
 [topic,reviewTopicAnchor,reviewTopicProjection],
 [support,reviewSupportAnchor,reviewSupportProjection],
 [turn,turnReviewAnchor,turnReviewProjection],
 [live+'.policy(text,jsonb)',policyKindAnchor,policyKindProjection],
 [live+'.policy(text,jsonb)',policyReplyAnchor,policyReplyProjection],
 [native,reportNativeActionAnchor,reportNativeActionProjection],
 [native,reportNativeReplyAnchor,reportNativeReplyProjection],
 [bundle,reportPrimaryAnchor,reportPrimaryProjection],
 [bundle,reportReadAnchor,reportReadProjection],
 [bundle,reportMarkerAnchor,reportMarkerProjection],
 [reserve,reportReserveKindAnchor,publicReportException(reportReserveCondition,reportReserveKindAnchor)],
 [reserve,reportReserveCopyAnchor,publicReportException(reportReserveCondition,reportReserveCopyAnchor)],
 [startSend,reportStartKindAnchor,publicReportException(reportStartCondition,reportStartKindAnchor)],
 [startSend,reportStartCopyAnchor,publicReportException(reportStartCondition,reportStartCopyAnchor)],
]
async function applyReviewDefinition(db,signature,before,next){
 if(before.body===next||before.ddl.split(before.body).length!==2)throw Error('Sara payment-review release baseline drift: '+signature)
 await db.query(replace(before.ddl,before.body,next))
 const actual=await definition(db,signature)
 if(actual.body!==next||JSON.stringify(actual.authority)!==JSON.stringify(before.authority))throw Error('Sara payment-review release authority drift: '+signature)
 await updateManifest(db,signature,before.body,next)
 if(signature===startSend){
  const hashes=[hash(next),hash(before.body)]
  if((await db.query('UPDATE movil_audio.manifest SET guarded_sha=$1 WHERE guarded_sha=$2 RETURNING guarded_sha',hashes)).rows.length!==1||
    (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
    throw Error('Sara payment-review send manifest drift')
 }
}
export async function upgradeSaraPaymentReviewRouting(db){
 await verifySaraPaymentProofContinuation(db)
 const current=await definition(db,paymentRequest+'(text)')
 if(current.body===nextReviewRequestBody){
  const narrowed=reviewNativeSignatures.map(([name,,projection])=>
    [name,projection.replaceAll(nextPaymentRequest('raw'),()=>nextReview('raw')),projection]).filter(([,before,after])=>before!==after)
  const topicBody=(await definition(db,topic)).body
  if(topicBody.includes(reviewTopicProjection))return verifySaraPaymentReviewRouting(db)
  for(const signature of new Set(narrowed.map(([name])=>name))){
   const before=await definition(db,signature)
   const next=narrowed.filter(([name])=>name===signature).reduce((body,[,anchor,projection])=>replace(body,anchor,projection),before.body)
   await applyReviewDefinition(db,signature,before,next)
  }
  return verifySaraPaymentReviewRouting(db)
 }
 if(current.body!==continuationRequestBody)throw Error('Sara payment-review request baseline drift')
 for(const signature of new Set(reviewNativeSignatures.map(([signature])=>signature))){
   const before=await definition(db,signature)
   const next=reviewNativeSignatures.filter(([name])=>name===signature).reduce((body,[,anchor,projection])=>replace(body,anchor,projection),before.body)
   await applyReviewDefinition(db,signature,before,next)
 }
 await applyReviewDefinition(db,paymentRequest+'(text)',current,nextReviewRequestBody)
 return verifySaraPaymentReviewRouting(db)
}
export async function verifySaraPaymentReviewRouting(db){
 if((await definition(db,paymentRequest+'(text)')).body!==nextReviewRequestBody)throw Error('Sara payment-review request release missing')
 await verifySaraPaymentProofContinuation(db)
 for(const [signature,,projection] of reviewNativeSignatures)if((await definition(db,signature)).body.split(projection).length!==2)
   throw Error('Sara payment-review route drift: '+signature)
 const {rows:[checks]}=await db.query(`SELECT
  (SELECT bool_and(${live}.account_question_topic(raw)='next-payment' AND ${live}.support_intent(raw)='balance' AND NOT ${paymentRequest}(raw))
   FROM unnest(ARRAY['Revisar un pago','Revisar pago','Revisar mi pago','Revisar el pago','Revisar algún pago','Algún pago','¿Cuándo tengo que pagar mi próxima cuota?','¿En qué fecha debo pagar mi próxima cuota?','¿Cuándo vence mi próxima cuota?','Fecha de vencimiento de mi próxima cuota']) raw) AS review,
  (SELECT bool_and(${live}.account_question_topic(raw)='payment-status' AND ${paymentRequest}(raw))
   FROM unnest(ARRAY['Validar el pago','Revisar si se aplicó el pago']) raw) AS verification,
  (SELECT bool_and(${live}.account_question_topic(raw) IS NULL AND ${live}.support_intent(raw)='receipt'
    AND (SELECT p.action_kind='request-document' FROM ${live}.policy(raw,NULL) p))
   FROM unnest(ARRAY['Ya pagué','Ya pago','Ya pagué mi cuota','Ya hice el pago','Ya realicé mi pago','YA REALICE EL PAGO','Estoy al día','Pagué']) raw) AS reported,
  NOT ${reportedPayment(q('¿Estoy al día?'))} AS question,
  (SELECT p.action_kind='handoff' FROM ${live}.policy('Ya pagué','{"kind":"image"}'::jsonb) p) AS image`)
 if(!checks||Object.values(checks).some(value=>value!==true))throw Error('Sara payment-review release classification drift')
 return true
}
