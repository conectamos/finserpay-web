import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {retireSaraPaymentImagePrompts,saraPaymentImagePromptsRetired} from './sara-payment-proof-context.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const route=identity+'.sara_image_handoff_route'
const signature=route+'(text,text,text,uuid)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const q=value=>"'"+value.replaceAll("'","''")+"'"
const hash=value=>createHash('sha256').update(value).digest('hex')
export const saraImageHandoffCopy='Recibí tu imagen. Voy a pasarla a un asesor para que la revise.'
export const saraImageReviewedCopy='Con gusto. Quedo atenta si necesitas algo más.'
const oldImageHandoff='Recibí tu mensaje. Voy a solicitar que un asesor revise tu caso.'
const normalize=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const list=values=>values.map(q).join(',')
const acknowledgements=['ok','okay','oki','ok gracias','okay gracias','listo','lista','vale','de acuerdo','entendido','entendida','perfecto','perfecta','gracias','muchas gracias','mil gracias','bueno','esta bien','dale','si','claro','correcto','asi es','listo gracias','perfecto gracias']
const courtesyAcknowledgements=[...acknowledgements,'con mucho gusto','con gusto','con todo gusto','un gusto','un placer',
 'de nada','no hay de que','por nada','a usted','a ustedes','a ti','gracias a usted','gracias a ustedes','gracias a ti',
 'muy amable','muchisimas gracias','le agradezco','te agradezco','a la orden','a sus ordenes','listo con gusto',
 'perfecto con gusto','ok con gusto','con mucho gusto gracias','con gusto gracias','gracias de nuevo']
const closure=identity+'.sara_human_closure_hold'
const closureSignature=closure+'(text,text,text,uuid)'
// Complete social utterances, never substrings within requests. A question,
// amount, date, document or operation cannot be a courtesy closure.
const courtesyAtom='(?:ok(?:ay|ey|i)?|vale|list[oa]|perfect[oa]|de acuerdo|entendid[oa]|si|claro|correcto|asi es|bueno|esta bien|dale|'+
 '(?:muchas |mil |muchisimas )?gracias(?: (?:a usted(?:es)?|a ti|por (?:todo|la (?:ayuda|atencion|informacion|respuesta)|su (?:ayuda|atencion|tiempo|respuesta))))?|'+
 'con (?:mucho |todo |el mayor |gran |enorme )?gusto|mucho gusto|un gusto|un placer|de nada|no hay de que|por nada|a usted(?:es)?|a ti|a la orden|a sus ordenes|muy amable|muy gentil|le agradezco|te agradezco|'+
 'bendiciones|igualmente|hasta luego|hasta pronto|(?:que tenga(?:s)? )?(?:un(?:a)? )?(?:buen(?:a)?|feliz|excelente|lind[oa]) (?:dia|tarde|noche))'
const courtesyPattern='^'+courtesyAtom+'(?: '+courtesyAtom+'){0,4}$'
const courtesyText=raw=>`trim(regexp_replace(${normalize(raw)},'[👍🙏😊✅🙌💚❤️❤🙂🏻🏼🏽🏾🏿]+',' ','g'))`
const pureCourtesy=raw=>`(length(coalesce(${raw},'')) BETWEEN 1 AND 160 AND ${raw}!~'[¿?0-9]'
 AND (trim(regexp_replace(${courtesyText(raw)},'[[:space:]]+',' ','g'))~${q(courtesyPattern)}
   OR trim(coalesce(${raw},''))~'^[[:space:]👍🙏😊✅🙌💚❤️❤🙂🏻🏼🏽🏾🏿]+$'))`
const nudges=['me confirma','me confirmas','me confirma por favor','me confirmas por favor','me avisa','me avisas','me responde','sigo pendiente','estoy pendiente','que sigue','y entonces','que hacemos','como seguimos','me ayudas por favor','hola','buenas','buenos dias','buenas tardes','buenas noches']
const ack=raw=>`${normalize(raw)} IN (${list(acknowledgements)})`
const nudge=raw=>`(trim(coalesce(${raw},''))~'^[¿?.]{1,4}$' OR ${normalize(raw)} IN (${list(nudges)}))`
const demonstration=raw=>`(${normalize(raw)}~'^(?:(?:si|claro|correcto|asi es) )?(?:(?:ese|esa|este|esta|eso) )?es (?:el |la |mi |un |una )?(?:comprobante|recibo|soporte|factura|imagen|foto|captura)(?: de pago)?(?: gracias)?$'
 OR ${normalize(raw)}~'^(?:si|claro) (?:el |la |mi )?(?:comprobante|recibo|soporte|factura|imagen|foto|captura)(?: de pago)?(?: gracias)?$')`
const imageReference=raw=>`(${normalize(raw)}~'(^| )(imagen|foto|captura)( |$)'
 OR (${normalize(raw)}~'(^| )(comprobante|soporte|factura)( de pago)?( |$)'
  AND ${normalize(raw)}~'(^| )(valid[a-z]*|confirm[a-z]*|revis[a-z]*|verific[a-z]*|envio|envie|adjunto|mande|mire|mira)( |$)'))`
const weak=raw=>`(${ack(raw)} OR ${nudge(raw)} OR ${demonstration(raw)})`
const typedStatus=raw=>`(${live}.account_question_topic(${raw})='payment-status' OR ${live}.sara_payment_status_request(${raw}))`
const related=raw=>`(${weak(raw)} OR ${imageReference(raw)} OR ${typedStatus(raw)} OR ${identity}.sara_document_text(${raw}) IS NOT NULL
   OR trim(coalesce(${raw},''))~'^[0-9]{4}$' OR ${normalize(raw)}='validar identidad')`
const image=m=>`(${m}.attachment->>'kind'='image')`
const textOnly=m=>`(${m}.attachment IS NULL OR ${m}.attachment='null'::jsonb)`
const maybeRelated=m=>`(${image(m)} OR (${textOnly(m)} AND
     (${weak(m+'.text')} OR ${m}.text~*'(pago|abono|comprobante|recibo|factura|soporte|foto|imagen|captura|identidad|c[eé]dula|(^|[[:space:]])cc([[:space:]]|$)|[0-9]{4,15})')))`
const bareImageSubject=raw=>`${normalize(raw)}~'^(?:(?:el|la|mi|un|una|este|ese|esta|esa) )?(?:comprobante|recibo|soporte|factura|foto|imagen|captura)(?: de pago)?$'`
const paymentFragment=raw=>`${normalize(raw)}~'(^| )(pago|pagos|pague|abono|abonos|transferencia|comprobante|recibo|factura|soporte|foto|imagen|captura)( |$)'`
const intentWords=raw=>`regexp_replace(${normalize(raw)},${q('^'+courtesyAtom+'(?: (?:pero|y|entonces))? ')},'')`
const contextualNudge=raw=>`(${nudge(raw)} OR ${normalize(raw)}~'^(?:y )?(?:que paso|como va|como sigue|cuando (?:me )?(?:confirman|confirma|avisan|avisa|responden|responde)|ya (?:lo )?(?:revisaron|miraron))$')`
const statusWords=raw=>`${normalize(raw)}~'(^| )(validar|verificar|revisar|confirmar|confirmame|verificame|aplico|registro|acredito|aplicado|registrado)( (el|mi|un|este))? pago( |$)'`
// A distinct substantive request resets the image association. Unknown
// text, dates, amounts and document fragments do not start a bot operation.
const cheapIndependent=raw=>`CASE
 WHEN ${pureCourtesy(raw)} OR ${demonstration(raw)} OR ${imageReference(raw)} OR ${bareImageSubject(raw)}
   OR ${statusWords(raw)} OR ${contextualNudge(raw)} THEN false
 WHEN ${intentWords(raw)}~'^(mi|el) (credito|saldo|deuda|cuota|cuotas)$' THEN true
 WHEN ${intentWords(raw)}~'^(pagar cuota|medios? de pagos?|formas? de pago|opciones? de pago|(?:como|donde) (?:puedo )?pagar(?: mi cuota)?|(?:cuanto|cuantas) (?:debo|me faltan|me queda[n]?|cuotas debo)(?: pendientes)?|liquidar deuda|recoger deuda|extensi[oó]n fecha de pago|cuotas pendientes|historial de pagos|(?:descargar|pedir|solicitar) (?:mi |el |ultimo )?recibo(?: de pago)?|paz y salvo|prorroga|fecha de pago)$' THEN true
 WHEN ${normalize(raw)}~'(^| )(comprar|compra|cotizar|precio|cuesta|vale|venden|financiar)( |$)'
   AND ${normalize(raw)}~'(^| )(iphone|celular|celulares|telefono|telefonos|equipo|equipos)( |$)' THEN true
 WHEN ${intentWords(raw)}~'^(quiero|quisiera|necesito|deseo|solicito) (?:una? |mi |el |la )?(prorroga|liquidacion|saldo|credito|cuota|certificado|paz y salvo)( |$)' THEN true
 WHEN ${paymentFragment(raw)} OR ${normalize(raw)}~'(^| )(asesor|humano|representante)( |$)' THEN false
 WHEN ${raw}~'[¿?]' AND ${intentWords(raw)}~'^(como|donde|cuando|cuanto|cuantos|cual|cuales|que|quien|por que|puedo|podemos|me puede|me pueden) [[:alpha:]]' THEN true
 WHEN ${intentWords(raw)}~'^(quiero|quisiera|necesito|deseo|solicito) (consultar|cotizar|comprar|saber|actualizar|cancelar|revisar) [[:alpha:]]' THEN true
 ELSE false END`
const independent=raw=>`CASE
 WHEN ${pureCourtesy(raw)} OR ${demonstration(raw)} OR ${imageReference(raw)} OR ${bareImageSubject(raw)}
   OR ${typedStatus(raw)} OR ${identity}.sara_document_text(${raw}) IS NOT NULL
   OR trim(coalesce(${raw},''))~'^[0-9]{4}$' OR ${normalize(raw)} IN ('validar identidad','no enviar mensajes') THEN false
 WHEN ${cheapIndependent(raw)} THEN true
 WHEN ${live}.support_intent(${raw}) IS NOT NULL OR ${live}.device_state_question(${raw})
   OR ${live}.natural_extension_request(${raw}) OR ${live}.account_question_topic(${raw}) IS NOT NULL THEN true
 ELSE false END`
const stateRelated=raw=>`NOT (${independent(raw)})`
const stateMaybe=m=>`(${image(m)} OR (${textOnly(m)} AND NOT (${cheapIndependent(m+'.text')})))`
const signed=(m,a)=>`${m}."metaPhoneNumberId"=${a}.phone_number_id AND ${m}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
  AND length(${m}."metaWamid")<=506 AND ${m}."externalId"='meta:'||${m}."metaWamid"`

// Same verified phone or unique Meta opaque contact as the native authority.
const bindingGuard=`AND (SELECT (count(*)=1 OR (c.phone IS NOT NULL AND count(*)=2))
   AND count(*) FILTER (WHERE x."contactId"=b."contactId")=1
   AND bool_and(x."phoneNumberId" IS NOT DISTINCT FROM a.phone_number_id
     AND x."wabaId" IS NOT DISTINCT FROM a.waba_id AND x."contactId" IS NOT NULL
     AND (x."contactId"=b."contactId" OR (c.phone='+'||b."contactId" AND x."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')))
   FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id)
 AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" own_binding
   JOIN public."AttentionMetaBinding" other_binding ON other_binding."phoneNumberId"=a.phone_number_id
     AND other_binding."contactId"=own_binding."contactId"
   WHERE own_binding."conversationId"=c.id AND other_binding."conversationId" IS DISTINCT FROM c.id)`

const humanResolved=`EXISTS(SELECT FROM public."AttentionMessage" h
 WHERE h."conversationId"=a."conversationId" AND h.direction='outbound' AND ${signed('h','a')}
   AND (h."sentAt",h.id)>(p."sentAt",p.id) AND (h."sentAt",h.id)<(a."sentAt",a.id)
   AND h.author IS NOT NULL AND h.author NOT LIKE '% · MOVIL AI'
   AND coalesce(h."deliveryStatus",'accepted') IN ('accepted','sent','delivered','read')
   AND NOT EXISTS(SELECT FROM public."AttentionMetaOutbox" o WHERE o."conversationId"=a."conversationId"
     AND o."phoneNumberId"=a.phone_number_id AND o.wamid=h."metaWamid" AND o."actorKey"='SYSTEM_MOVIL')
   AND NOT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=a."conversationId"
     AND o."phoneNumberId"=a.phone_number_id AND o.wamid=h."metaWamid"))`

const manualResolved=`(a.assignee_key='analyst:51' AND a.assignee_user=51 AND a.assignee_seller IS NULL
 AND EXISTS(SELECT FROM (
   SELECT h.* FROM public."AttentionAudit" h WHERE h."conversationId"=a."conversationId"
     AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')
     AND h."createdAt" BETWEEN p."sentAt" AND a."sentAt"
   ORDER BY h."createdAt" DESC,h.id DESC LIMIT 1
 ) last_handling WHERE last_handling.action='CONVERSATION_TRANSFER'
   AND last_handling.metadata->>'assigneeKey'='analyst:51' AND last_handling."actorKind"='user' AND last_handling."sellerId" IS NULL
   AND EXISTS(SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
     JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
     WHERE u.id=51 AND lower(trim(u.nombre))='agente ia' AND upper(trim(r.nombre))='ANALISTA_APROBACION'
       AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY')
   AND EXISTS(SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
     JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
     WHERE u.id=last_handling."userId" AND upper(trim(r.nombre))='ADMIN'
       AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY')))`

const pendingHandoff=`EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMessage" h ON h.id=t.inbound_id
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
 WHERE t.conversation_id=a."conversationId" AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
   AND t.action_kind='handoff' AND t.source_digest IS NULL AND t.document_digest IS NULL
   AND h."conversationId"=a."conversationId" AND h.direction='inbound' AND ${signed('h','a')}
   AND (h."sentAt",h.id)>=(p."sentAt",p.id) AND (h."sentAt",h.id)<(a."sentAt",a.id)
   AND o."conversationId"=a."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
   AND o."contactId"=a.contact_key AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
   AND ((o.text=${q(saraImageHandoffCopy)} AND o.status IN ('queued','sending','uncertain','failed','accepted','sent','delivered','read'))
     OR (o.text=${q(oldImageHandoff)} AND (o.status IN ('accepted','sent','delivered','read') OR (a.mode='human_requested' AND a.status='pending')))))`

// Every signed image is a human review, independent of MIME or content.
const helperBody=`
 WITH raw_current AS MATERIALIZED (
   SELECT m.* FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound' AND ${maybeRelated('m')}
 ), active AS MATERIALIZED (
   SELECT m.*,a.phone_number_id,a.waba_id,a.paused_at,b."contactId" AS contact_key,c.mode,c.status,
     c."assigneeKey" AS assignee_key,c."assigneeUserId" AS assignee_user,c."assigneeSellerId" AS assignee_seller
   FROM raw_current m JOIN ${live}.authorized(s,rev,proof) a ON ${signed('m','a')}
   JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
   JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
     AND ((b."contactId"~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=b."contactId")
       OR (c.phone IS NULL AND b."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
   WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
     ${bindingGuard}
 ), prior AS MATERIALIZED (
   SELECT p.id,p."sentAt" FROM active a CROSS JOIN LATERAL (
     SELECT h.id,h."sentAt" FROM public."AttentionMessage" h
       WHERE h."conversationId"=a."conversationId" AND h.direction='inbound' AND ${signed('h','a')} AND ${image('h')}
         AND (h."sentAt",h.id)<(a."sentAt",a.id) AND h."sentAt">=greatest(a.paused_at,a."sentAt"-interval '23 hours')
       ORDER BY h."sentAt" DESC,h.id DESC LIMIT 1
   ) p
   WHERE ${textOnly('a')} AND ${related('a.text')}
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a."conversationId" AND n.direction='inbound'
       AND (n."sentAt",n.id)>(p."sentAt",p.id) AND (n."sentAt",n.id)<(a."sentAt",a.id)
       AND NOT coalesce((${signed('n','a')} AND ${textOnly('n')} AND ${related('n.text')}),false))
 ), resolution AS (
   SELECT p.id AS prior_id,coalesce((${humanResolved} OR ${manualResolved}),false) AS resolved,
     ${pendingHandoff} AS pending
   FROM prior p CROSS JOIN active a
 )
 SELECT CASE WHEN ${image('a')} THEN 'image'
   WHEN r.prior_id IS NULL THEN NULL
   WHEN r.resolved THEN CASE WHEN (${ack('a.text')} OR ${demonstration('a.text')}) THEN 'reviewed-ack'
     WHEN ${imageReference('a.text')} OR (${nudge('a.text')} AND ${normalize('a.text')} NOT IN ('hola','buenas','buenos dias','buenas tardes','buenas noches')) THEN 'followup' END
   WHEN r.pending THEN 'pending' ELSE 'followup' END
 FROM active a LEFT JOIN resolution r ON true
`

const eligibleRoute=(m,id='inbound')=>`CASE WHEN ${maybeRelated(m)} THEN ${route}(s,rev,proof,${id}) END`
const institutional=`(c."assigneeKey"='analyst:51' AND c."assigneeUserId"=51 AND c."assigneeSellerId" IS NULL
 AND EXISTS(SELECT FROM public."Usuario" u JOIN public."Rol" rr ON rr.id=u."rolId"
   JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
   WHERE u.id=51 AND lower(trim(u.nombre))='agente ia' AND upper(trim(rr.nombre))='ANALISTA_APROBACION'
     AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY'))`
const unassigned=`c."assigneeKey" IS NULL AND c."assigneeUserId" IS NULL AND c."assigneeSellerId" IS NULL`
const reserved=`(except_outbox IS NOT NULL AND EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
   WHERE t.inbound_id=m.id AND t.conversation_id=c.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
     AND t.action_kind='handoff' AND t.source_digest IS NULL AND t.document_digest IS NULL AND t.outbox_id=except_outbox
     AND t.expected_version=c.version AND o."conversationId"=c.id AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
     AND o."contactId"=b."contactId" AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o.text=${q(saraImageHandoffCopy)}
     AND o.status='queued' AND o."sendStartedAt" IS NULL))`
const imageMode=`((${eligibleRoute('m')}) IN ('image','followup') AND
 ((c.mode IN ('unknown','ai','human_requested') AND ${unassigned}) OR ${institutional} OR ${reserved}))`
const modeAnchor=`AND c."metaLastInboundAt"=m."sentAt" AND c.status<>'closed' AND (`
export const saraImageHandoffProjection=`SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
 CASE WHEN image_ctx.value IN ('image','followup') THEN 'handoff' WHEN image_ctx.value='reviewed-ack' THEN 'thanks' ELSE base.action_kind END,
 CASE WHEN image_ctx.value IN ('image','followup') THEN ${q(saraImageHandoffCopy)}
   WHEN image_ctx.value='reviewed-ack' THEN ${q(saraImageReviewedCopy)} ELSE base.reply_text END`
const projection=saraImageHandoffProjection
export const saraLegacyCreditDenial='Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'
export const saraTerminalCreditDenial='No pude verificar el crédito con los datos de este chat. ¿Puedes revisar la cédula del titular?'
export const saraTerminalDenialProjection=projection.replace(' ELSE base.reply_text END',
 ` WHEN base.action_kind='clarification' AND base.reply_text=${q(saraLegacyCreditDenial)} THEN ${q(saraTerminalCreditDenial)} ELSE base.reply_text END`)
const nativeBody=body=>`${projection}
 FROM (${exactly(body,modeAnchor,modeAnchor+'\n '+imageMode+' OR ')}) base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)
 JOIN public."AttentionMessage" current_message ON current_message.id=base.inbound_id
 LEFT JOIN LATERAL (SELECT ${eligibleRoute('current_message','base.inbound_id')} AS value OFFSET 0) image_ctx ON true
 WHERE image_ctx.value IS DISTINCT FROM 'pending'`
const requestSource=`CASE WHEN t.holder_year_session IS NOT NULL AND EXISTS(SELECT FROM ${identity}.birth_session sy WHERE sy.session_ref=t.holder_year_session AND sy.verified_inbound_id=inbound)
   THEN (SELECT sy.request_inbound_id FROM ${identity}.birth_session sy WHERE sy.session_ref=t.holder_year_session) ELSE inbound END`
const oldPhotoProjection=`(SELECT jsonb_build_object('paymentProof',photo.value) FROM (SELECT ${identity}.sara_payment_proof(s,rev,proof,${requestSource}) AS value OFFSET 0) photo WHERE photo.value IS NOT NULL),`
const bundleBody=body=>exactly(exactly(body,oldPhotoProjection,''),'ELSE NULL END FROM identity_ok t',
 `ELSE NULL END FROM identity_ok t WHERE ${route}(s,rev,proof,inbound) IS NULL`)
const oldAckSet=`IN (${list(acknowledgements)})`
const currentAckSet=`IN (${list(courtesyAcknowledgements)})`
const withCourtesy=body=>body.replaceAll(oldAckSet,()=>currentAckSet)
const courtesyHelperBody=withCourtesy(helperBody)
const courtesyImageMode=withCourtesy(imageMode)
// Do not run the deeper intent checks unless the current signed text has a
// preceding image in the same conversation. The normal financial paths exit
// on the cheap independent-intent test or this indexed existence check.
const stateSourceMaybe=m=>`(${stateMaybe(m)} AND (${image(m)} OR EXISTS(
 SELECT FROM public."AttentionMessage" recent_image WHERE recent_image."conversationId"=${m}."conversationId"
   AND recent_image.direction='inbound' AND recent_image."metaPhoneNumberId"=${m}."metaPhoneNumberId"
   AND recent_image."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND recent_image."externalId"='meta:'||recent_image."metaWamid"
   AND ${image('recent_image')} AND (recent_image."sentAt",recent_image.id)<(${m}."sentAt",${m}.id)
   AND recent_image."sentAt">=${m}."sentAt"-interval '23 hours')))`
const alreadyNewTurn=`EXISTS(SELECT FROM ${live}.turn turn_reset JOIN public."AttentionMetaOutbox" sent_reset ON sent_reset.id=turn_reset.outbox_id
 WHERE turn_reset.inbound_id=n.id AND turn_reset.conversation_id=a."conversationId" AND turn_reset.scope_ref=s
   AND turn_reset.owner_revision=rev AND turn_reset.proof_digest=proof
   AND turn_reset.action_kind IN ('payment-help','request-document','balance','document','sales')
   AND sent_reset."conversationId"=a."conversationId" AND sent_reset."phoneNumberId"=a.phone_number_id AND sent_reset."wabaId"=a.waba_id
   AND sent_reset."contactId"=a.contact_key AND sent_reset."actorKey"='SYSTEM_MOVIL' AND sent_reset."userId" IS NULL
   AND sent_reset.status IN ('accepted','sent','delivered','read')
   AND NOT (${statusWords('n.text')} OR ${imageReference('n.text')} OR ${bareImageSubject('n.text')}))`
const oldResolved=`WHEN r.resolved THEN CASE WHEN (${withCourtesy(ack('a.text'))} OR ${demonstration('a.text')}) THEN 'reviewed-ack'
     WHEN ${imageReference('a.text')} OR (${nudge('a.text')} AND ${normalize('a.text')} NOT IN ('hola','buenas','buenos dias','buenas tardes','buenas noches')) THEN 'followup' END`
const newResolved=`WHEN r.resolved THEN CASE WHEN ${pureCourtesy('a.text')} OR ${demonstration('a.text')} THEN 'reviewed-ack'
     WHEN ${typedStatus('a.text')} AND NOT (${imageReference('a.text')}) THEN NULL
     WHEN ${imageReference('a.text')} OR (${contextualNudge('a.text')} AND ${normalize('a.text')} NOT IN ('hola','buenas','buenos dias','buenas tardes','buenas noches')) THEN 'followup'
     WHEN ${normalize('a.text')} IN ('hola','buenas','buenos dias','buenas tardes','buenas noches') THEN NULL
     ELSE 'reviewed-ack' END`
const stateHelperBody=exactly(exactly(exactly(exactly(courtesyHelperBody,
 withCourtesy(maybeRelated('m')),stateSourceMaybe('m')),
 withCourtesy(related('a.text')),stateRelated('a.text')),
 withCourtesy(related('n.text')),`(NOT (${cheapIndependent('n.text')}) AND NOT (${alreadyNewTurn}))`),
 oldResolved,newResolved)
const stateEligibleRoute=(m,id='inbound')=>`CASE WHEN ${stateMaybe(m)} THEN ${route}(s,rev,proof,${id}) END`
const stateImageMode=exactly(courtesyImageMode,withCourtesy(eligibleRoute('m')),stateEligibleRoute('m'))
const closureCheck=(m,id='inbound')=>`CASE WHEN ${textOnly(m)} AND ${pureCourtesy(m+'.text')} THEN ${closure}(s,rev,proof,${id}) ELSE false END`
const stateNativeFilter=`WHERE image_ctx.value IS DISTINCT FROM 'pending' AND image_ctx.value IS DISTINCT FROM 'reviewed-ack'
 AND NOT (${closureCheck('current_message','base.inbound_id')})`
const stateNativeBody=body=>exactly(exactly(exactly(body,courtesyImageMode,stateImageMode),
 withCourtesy(eligibleRoute('current_message','base.inbound_id')),stateEligibleRoute('current_message','base.inbound_id')),
 "WHERE image_ctx.value IS DISTINCT FROM 'pending'",stateNativeFilter)
const stateBundleGuard=`FROM identity_ok t WHERE ${route}(s,rev,proof,inbound) IS NULL AND NOT ${closure}(s,rev,proof,inbound)`
const stateBundleBody=body=>exactly(body,`FROM identity_ok t WHERE ${route}(s,rev,proof,inbound) IS NULL`,stateBundleGuard)

// General closure state, independent of image/credit subject. Only the
// latest actual human outbound and a sequence of complete courtesy turns
// can silence the bot. A new question or action always breaks the sequence.
const closureBody=`
 WITH raw_current AS MATERIALIZED (
   SELECT m.* FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound'
     AND ${textOnly('m')} AND ${pureCourtesy('m.text')}
 ), active AS MATERIALIZED (
   SELECT m.*,a.phone_number_id,a.waba_id,a.paused_at
   FROM raw_current m JOIN ${live}.authorized(s,rev,proof) a ON ${signed('m','a')}
   JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
   JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
     AND ((b."contactId"~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=b."contactId")
       OR (c.phone IS NULL AND b."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
   WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
     ${bindingGuard}
 )
 SELECT EXISTS(SELECT FROM active a CROSS JOIN LATERAL (
   SELECT n.* FROM public."AttentionMessage" n WHERE n."conversationId"=a."conversationId" AND n.direction='outbound'
     AND (n."sentAt",n.id)<(a."sentAt",a.id) AND n."sentAt">=greatest(a.paused_at,a."sentAt"-interval '23 hours')
     AND ${signed('n','a')} AND n.author IS NOT NULL AND n.author NOT LIKE '% · MOVIL AI'
     AND coalesce(n."deliveryStatus",'accepted') IN ('accepted','sent','delivered','read')
     AND NOT EXISTS(SELECT FROM public."AttentionMetaOutbox" o WHERE o."conversationId"=a."conversationId"
       AND o."phoneNumberId"=a.phone_number_id AND o.wamid=n."metaWamid" AND o."actorKey"='SYSTEM_MOVIL')
     AND NOT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=a."conversationId"
       AND o."phoneNumberId"=a.phone_number_id AND o.wamid=n."metaWamid")
   ORDER BY n."sentAt" DESC,n.id DESC LIMIT 1
 ) h WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a."conversationId" AND n.direction='inbound'
     AND (n."sentAt",n.id)>(h."sentAt",h.id) AND (n."sentAt",n.id)<(a."sentAt",a.id)
     AND NOT coalesce((${signed('n','a')} AND ${textOnly('n')} AND ${pureCourtesy('n.text')}),false)))
`
function exactly(body,before,after){
 if(body.split(before).length!==2)throw Error('Unexpected Sara image handoff baseline: '+before.slice(0,100))
 return body.replace(before,()=>after)
}

async function definition(db,name){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
  p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,
  p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
  FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[name])
 if(rows.length!==1)throw Error('Missing Sara image handoff definition: '+name)
 const {body,ddl,...authority}=rows[0];return {body,ddl,authority}
}
const exists=async db=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[signature])).rows[0]?.present===true
export async function verifySaraImageHandoff(db){
 if(!await exists(db))throw Error('Sara image handoff absent')
 await verifySaraBirthyearAuth(db,{access:'active'})
 const helper=await definition(db,signature)
 const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
     FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[signature,roles])
 const courtesy=helper.body===courtesyHelperBody
 const state=helper.body===stateHelperBody
 if((helper.body!==helperBody&&!courtesy&&!state)||helper.authority.definer||helper.authority.config!=='{search_path=pg_catalog}'||helper.authority.volatility!=='s'||!acl?.private||!acl.owner_only)
   throw Error('Sara image handoff helper drift')
 const candidate=await definition(db,native),read=await definition(db,bundle)
 if(candidate.body.split(state?stateImageMode:courtesy?courtesyImageMode:imageMode).length!==2||
   (!candidate.body.startsWith(projection)&&!(state&&candidate.body.startsWith(saraTerminalDenialProjection)))||
   saraPaymentImagePromptsRetired(candidate.body)!==(courtesy||state)||
   !candidate.body.includes("WHERE image_ctx.value IS DISTINCT FROM 'pending'")||read.body.includes("jsonb_build_object('paymentProof'")||
   !read.body.includes(`FROM identity_ok t WHERE ${route}(s,rev,proof,inbound) IS NULL`)||!read.body.includes("jsonb_build_object('paymentClaimText'")||
   (candidate.body.includes(stateNativeFilter)!==state)||(read.body.includes(stateBundleGuard)!==state))
   throw Error('Sara image handoff candidate or proof guard drift')
 const {rows:[m]}=await db.query(`SELECT m.native_sha=$1 AND r.function_sha=$1 AND b.functions#>>ARRAY[$2,'sha']=$1
   AND b.functions#>>ARRAY[$3,'sha']=$4 AS exact FROM movil_audio.manifest m CROSS JOIN movil_audio.owner_retry_manifest r
   CROSS JOIN ${identity}.birth_manifest b WHERE r.signature=$2 AND b.singleton AND b.active`,[hash(candidate.body),native,bundle,hash(read.body)])
 if(m?.exact!==true)throw Error('Sara image handoff manifest drift')
 return true
}
export async function upgradeSaraImageHandoff(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db))return verifySaraImageHandoff(db)
 const plan=[]
 for(const [name,transform] of [[native,nativeBody],[bundle,bundleBody]]){
   const prior=await definition(db,name),body=transform(prior.body)
   if(prior.ddl.split(prior.body).length!==2||prior.body===body||prior.authority.config!=='{search_path=pg_catalog}')
     throw Error('Unexpected Sara image handoff authority baseline')
   plan.push({name,prior,body})
 }
 await db.query(`CREATE FUNCTION ${route}(s text,rev text,proof text,inbound uuid) RETURNS text
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $image$${helperBody}$image$`)
 await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 for(const {name,prior,body} of plan){
   await db.query(prior.ddl.replace(prior.body,()=>body))
   const current=await definition(db,name)
   if(current.body!==body||JSON.stringify(current.authority)!==JSON.stringify(prior.authority))
     throw Error('Sara image handoff authority changed')
   const hashes=[hash(body),hash(prior.body)]
   if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
     WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[name,...hashes])).rows.length!==1)
     throw Error('Sara image handoff birth manifest changed')
   if(name===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
     (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))
     throw Error('Sara image handoff voice manifest changed')
 }
 return verifySaraImageHandoff(db)
}

export async function verifySaraImageCourtesy(db){
 await verifySaraImageHandoff(db)
 if(![courtesyHelperBody,stateHelperBody].includes((await definition(db,signature)).body))
   throw Error('Sara image courtesy migration absent')
 return true
}

/** Atomic forward repair of the deployed image-handoff v1. */
export async function upgradeSaraImageCourtesy(db){
 await verifySaraImageHandoff(db)
 const previousHelper=await definition(db,signature)
 if(previousHelper.body===courtesyHelperBody||previousHelper.body===stateHelperBody)return verifySaraImageCourtesy(db)
 if(previousHelper.body!==helperBody||previousHelper.ddl.split(helperBody).length!==2)
   throw Error('Unexpected Sara image courtesy helper baseline')
 const previousNative=await definition(db,native)
 if(previousNative.body.split(oldAckSet).length!==3||previousNative.ddl.split(previousNative.body).length!==2)
   throw Error('Unexpected Sara image courtesy native baseline')
 const body=withCourtesy(retireSaraPaymentImagePrompts(previousNative.body))
 if(!saraPaymentImagePromptsRetired(body)||body.split(courtesyImageMode).length!==2)
   throw Error('Sara image courtesy retirement not exact')
 await db.query(previousHelper.ddl.replace(helperBody,()=>courtesyHelperBody))
 const nextHelper=await definition(db,signature)
 if(nextHelper.body!==courtesyHelperBody||JSON.stringify(nextHelper.authority)!==JSON.stringify(previousHelper.authority))
   throw Error('Sara image courtesy helper authority changed')
 await db.query(previousNative.ddl.replace(previousNative.body,()=>body))
 const nextNative=await definition(db,native)
 if(nextNative.body!==body||JSON.stringify(nextNative.authority)!==JSON.stringify(previousNative.authority))
   throw Error('Sara image courtesy native authority changed')
 const hashes=[hash(body),hash(previousNative.body)]
 if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
   WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[native,...hashes])).rows.length!==1||
   (await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
   (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1)
   throw Error('Sara image courtesy native manifest changed')
 return verifySaraImageCourtesy(db)
}

const closureExists=async db=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[closureSignature])).rows[0]?.present===true
export async function verifySaraConversationState(db){
 await verifySaraImageCourtesy(db)
 if((await definition(db,signature)).body!==stateHelperBody||!await closureExists(db))
   throw Error('Sara conversation state migration absent')
 const current=await definition(db,closureSignature)
 const {rows:[acl]}=await db.query(`SELECT bool_and(NOT has_function_privilege(role,$1,'EXECUTE')) AS private,
   (SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
     FROM pg_proc p WHERE p.oid=to_regprocedure($1)) AS owner_only FROM unnest($2::text[]) role`,[closureSignature,roles])
 if(current.body!==closureBody||current.authority.definer||current.authority.config!=='{search_path=pg_catalog}'||
   current.authority.volatility!=='s'||!acl?.private||!acl.owner_only)
   throw Error('Sara conversation closure helper drift')
 return true
}

/** Atomic forward migration from the released image-courtesy route. */
export async function upgradeSaraConversationState(db){
 await verifySaraImageCourtesy(db)
 const previousHelper=await definition(db,signature)
 if(previousHelper.body===stateHelperBody)return verifySaraConversationState(db)
 if(previousHelper.body!==courtesyHelperBody||await closureExists(db)||previousHelper.ddl.split(previousHelper.body).length!==2)
   throw Error('Unexpected Sara conversation state baseline')
 const plan=[{name:signature,prior:previousHelper,body:stateHelperBody}]
 for(const [name,transform] of [[native,stateNativeBody],[bundle,stateBundleBody]]){
   const prior=await definition(db,name),body=transform(prior.body)
   if(prior.ddl.split(prior.body).length!==2||prior.body===body||prior.authority.config!=='{search_path=pg_catalog}')
     throw Error('Unexpected Sara conversation state authority baseline')
   plan.push({name,prior,body})
 }
 await db.query(`CREATE FUNCTION ${closure}(s text,rev text,proof text,inbound uuid) RETURNS boolean
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $closure$${closureBody}$closure$`)
 await db.query(`REVOKE ALL ON FUNCTION ${closureSignature} FROM PUBLIC,${roles.join(',')}`)
 for(const {name,prior,body} of plan){
   await db.query(prior.ddl.replace(prior.body,()=>body))
   const current=await definition(db,name)
   if(current.body!==body||JSON.stringify(current.authority)!==JSON.stringify(prior.authority))
     throw Error('Sara conversation state authority changed')
   if(name===signature)continue
   const hashes=[hash(body),hash(prior.body)]
   if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
     WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[name,...hashes])).rows.length!==1)
     throw Error('Sara conversation state birth manifest changed')
   if(name===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
     (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))
     throw Error('Sara conversation state voice manifest changed')
 }
 return verifySaraConversationState(db)
}
