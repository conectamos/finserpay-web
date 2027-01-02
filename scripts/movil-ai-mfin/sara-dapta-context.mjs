import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {saraPayoffGuidance,verifySaraPayoffContext} from './sara-payoff-context.mjs'
import {daptaCallCredits,daptaMaxDailyCredits} from './sara-economic-model.mjs'

const live='movil_collections_live',store='movil_collections_model',identity='movil_collections_identity'
const worker='movil_collections_live_worker'
const privateRoles=['PUBLIC',worker,'movil_collections_identity_reader','movil_collections_control_writer']
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)',bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const reserve=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const prompted=identity+'.sara_prompted_document(text,text,text,uuid)',birthDocument=identity+'.birth_document_context(text,text,text,uuid)',birthActive=identity+'.birth_active_context(text,text,text,uuid)'
const admit=live+'.sara_dapta_context_admit(text,text,text,uuid,int,bigint)',settle=live+'.sara_dapta_context_settle(text,text,text,uuid,text,text)'
const mode="current_setting('finser.sara_context_mode',true)='v1' AND current_setting('finser.sara_model_mode',true)='v1' AND current_setting('finser.sara_model_provider',true)='dapta-v1'"
const q=value=>"'"+value.replaceAll("'","''")+"'",hash=body=>createHash('sha256').update(body).digest('hex')
const vocab=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-context-words.json',import.meta.url),'utf8'))
if(!Array.isArray(vocab)||vocab.length<20||new Set(vocab).size!==vocab.length||!vocab.includes('omitido')||vocab.some(w=>typeof w!=='string'||!/^([a-z]+)$/.test(w)))throw Error('Invalid contextual vocabulary')

export const saraContextGuidance=Object.freeze({
 'credit-summary':'Claro, compárteme tu número de cédula para revisar tu crédito.',
 payoff:'Claro, te ayudo a revisar el valor para cancelar la deuda. Compárteme el número de cédula del titular del crédito.',
 'payment-methods':['¡Con gusto! Te recomiendo pagar por Bre-B.','','💚 *Bre-B:* llave 902052909 · FINSER PAY','🏦 *Bancolombia (ahorros):* 06800016173','🏪 *Efecty:* convenio 113950 · referencia: cédula del titular','🌐 *Portal:* https://finserpay.com/clientes','','Si tienes dudas, te ayudo.'].join('\n'),
 extension:'Las prórrogas de FINSER PAY son de uno o dos días a partir del vencimiento original de la cuota, siempre que el crédito cumpla las condiciones. Si quieres solicitarla, dime que deseas una prórroga y revisamos.',
 receipt:'Si necesitas un recibo de pago, escríbeme «Quiero mi recibo» para revisar qué comprobantes están disponibles.',
 human:'¿Quieres hablar con un asesor? Escríbeme «Quiero hablar con un asesor» y te ayudo a continuar.',
 sales:'¡Con gusto! Cuéntame qué celular estás buscando para que podamos ayudarte.',
})
const intents=['greeting','payment-methods','credit-summary','payoff','extension','receipt','sales','human','unknown']
const opArgs='s text,rev text,proof text,inbound uuid'
const signatureArgs='(text,text,text,uuid)'
const sanitize=store+'.context_sanitize',messages=store+'.context_messages',evidence=store+'.context_evidence',canonical=store+'.context_reply',choose=store+'.context_choose'
const directPrior=identity+'.sara_dapta_context_direct_request',followup=identity+'.sara_dapta_context_payoff_followup',prior=identity+'.sara_dapta_context_request_text'
const currentRaw=raw=>`NOT (${raw} ~* '(^|[^[:alpha:]])(imei|imeis|ignora|ignore|instrucciones|prompt|contrasena|contraseña|clave|otp)([^[:alpha:]]|$)' OR btrim(${raw})~'^[0-9]{4,20}$')`
const signed=a=>`${a}."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND ${a}."externalId"='meta:'||${a}."metaWamid"`
const noAttachment=a=>`(${a}.attachment IS NULL OR ${a}.attachment='null'::jsonb)`
const contextHash=x=>`encode(sha256(convert_to(${x}::text,'UTF8')),'hex')`
const eligible=(kind,copy)=>`(${kind} IN ('greeting','clarification') AND EXISTS(SELECT FROM ${store}.dapta_catalog() p WHERE p.kind=${kind} AND p.baseline=${copy}))`

// Only words on this compile-time public vocabulary can leave the database.
// Replace explicit contact, URL and secret patterns before tokenization; any
// remaining unknown token or digit-containing token collapses to one placeholder.
const sanitizeBody=`
 WITH normalized AS (SELECT translate(lower(left(coalesce(raw,''),1000)),'áéíóúüñ','aeiouun') AS text),
 redacted AS (SELECT regexp_replace(regexp_replace(regexp_replace(text,
    '(https?://|www\\.)[^[:space:]]+|[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}',' omitido ','g'),
    '(me llamo|mi nombre es|mi correo|mi telefono|mi direccion|mi clave|contrasena|codigo de verificacion|pin)[^,.;!?]*',' omitido ','g'),
    '[^a-z0-9]+',' ','g') AS text FROM normalized),
 tokens AS (SELECT CASE WHEN token IN (${vocab.map(q).join(',')}) THEN token ELSE 'omitido' END AS word, ord
    FROM redacted CROSS JOIN LATERAL regexp_split_to_table(trim(text),' ') WITH ORDINALITY AS words(token,ord) WHERE token<>''),
 runs AS (SELECT word,ord,lag(word) OVER (ORDER BY ord) AS previous FROM tokens),
 compact AS (SELECT word,ord FROM runs WHERE word<>'omitido' OR previous IS DISTINCT FROM 'omitido'),
 bounded AS (SELECT word,ord,sum(length(word)+1) OVER (ORDER BY ord) AS used FROM compact)
 SELECT CASE WHEN EXISTS(SELECT FROM normalized WHERE text~'(^|[^a-z])(me llamo|mi nombre|soy|direccion|domicilio|correo|telefono|nacimiento|clave|contrasena|pin|otp|codigo de verificacion|imei|mi cedula|mi documento|mi identificacion|cedula es|documento es)([^a-z]|$)' OR text~'(^|[^a-z])(cedula|documento|identificacion|numero)([^a-z]|$)' AND text~'[0-9]')
   THEN 'dato omitido' ELSE coalesce(string_agg(word,' ' ORDER BY ord) FILTER (WHERE used<=241),'omitido') END FROM bounded
`

const previousMessagesBody=`
 WITH bound AS (
  SELECT m.id,m."conversationId" AS conversation_id,m."sentAt" AS inbound_at,m.text AS latest,a.phone_number_id,a.waba_id,a.paused_at,b."contactId"
  FROM ${live}.authorized(s,rev,proof) a JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id AND ${signed('m')} AND ${noAttachment('m')}
  JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
  JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
  WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
    AND ${identity}.phone(c.phone)=b."contactId" AND ${currentRaw('m.text')}
    AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE (x."conversationId"=c.id OR (x."phoneNumberId"=a.phone_number_id AND x."contactId"=b."contactId"))
      AND (x."conversationId"<>c.id OR x."phoneNumberId"<>a.phone_number_id OR x."wabaId"<>a.waba_id OR x."contactId"<>b."contactId"))
 ), history AS (
  SELECT m.id,m."sentAt" AS sent_at,CASE WHEN m.direction='inbound' THEN 'user' ELSE 'assistant' END AS role,
   CASE WHEN m.direction='inbound' THEN ${sanitize}(m.text)
     WHEN t.action_kind='request-document' AND position('liquidaci' in lower(o.text))>0 THEN 'solicita cedula del titular para liquidar deuda'
     WHEN t.action_kind='request-document' AND position('cancelar la deuda' in lower(o.text))>0 THEN 'solicita cedula del titular para liquidar deuda'
     WHEN t.action_kind='request-document' THEN 'solicita cedula del titular para consultar credito'
     WHEN t.action_kind='payment-help' THEN 'medios de pago'
     WHEN t.action_kind='balance' THEN 'informacion del credito'
     WHEN t.action_kind='document' THEN 'documento de pago'
     WHEN t.action_kind='handoff' THEN 'asesor'
     WHEN t.action_kind='sales' THEN 'pregunta compra celular'
     WHEN t.source_digest IS NULL AND t.document_digest IS NULL AND ${store}.dapta_is_social_copy(o.text) THEN ${sanitize}(o.text)
     ELSE 'consulta pendiente' END AS text
  FROM bound c JOIN public."AttentionMessage" m ON m."conversationId"=c.conversation_id AND (m."sentAt",m.id)<=(c.inbound_at,c.id)
  LEFT JOIN public."AttentionMetaOutbox" o ON o."messageId"=m.id AND o."conversationId"=c.conversation_id AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL
    AND o."authorName" IN ('Sara · MOVIL AI','Sofía · MOVIL AI') AND o."phoneNumberId"=c.phone_number_id AND o."wabaId"=c.waba_id AND o."contactId"=c."contactId" AND o.status IN ('accepted','sent','delivered','read')
  LEFT JOIN ${live}.turn t ON t.outbox_id=o.id AND t.conversation_id=c.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
  WHERE m."sentAt">=greatest(c.paused_at,c.inbound_at-interval '24 hours')
    AND m."sentAt">coalesce((SELECT max(h."sentAt") FROM public."AttentionMessage" h WHERE h."conversationId"=c.conversation_id AND h.direction='outbound' AND h."sentAt"<c.inbound_at AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h.author IS DISTINCT FROM 'Sofía · MOVIL AI'),'-infinity'::timestamptz)
    AND ((m.direction='inbound' AND m."metaPhoneNumberId"=c.phone_number_id AND ${signed('m')} AND ${noAttachment('m')}) OR (m.direction='outbound' AND t.inbound_id IS NOT NULL))
  ORDER BY m."sentAt" DESC,m.id DESC LIMIT 6
 )
 SELECT CASE WHEN EXISTS(SELECT FROM history h WHERE h.id=inbound AND h.role='user' AND h.text NOT IN ('dato omitido','omitido',''))
   THEN (SELECT jsonb_agg(jsonb_build_object('role',role,'text',text) ORDER BY sent_at,id) FROM history) END
`

// A proposal must have a topic supported by the conversation, not just by the
// provider. Recent explicit follow-ups may refer to a previous user's topic.
const legacyEvidenceBody=`
 WITH last_user AS (SELECT coalesce(history->(-1)->>'text','') AS text),
 available AS (SELECT CASE WHEN l.text~'^(si|claro|entonces|y|bueno|ok|vale)( [a-z ]{0,35})?$' OR l.text~'^(como|que) (seguimos|hacemos|podemos hacer)$'
   THEN coalesce((SELECT string_agg(m->>'text',' ') FROM jsonb_array_elements(history) m WHERE m->>'role'='user'),'') ELSE l.text END AS text,l.text AS latest FROM last_user l)
 SELECT CASE WHEN wanted IN ('greeting','unknown') THEN true
  WHEN latest~'(^| )(no (quiero|quisiera|necesito|deseo|voy|es)|deja de|nunca)( |$)' THEN false
  WHEN wanted='payment-methods' THEN text~'(^| )(pago|pagos|pagar|medios|transferencia|banco|canales)( |$)'
  WHEN wanted='credit-summary' THEN text~'(^| )(saldo|credito|deuda|cuota|cuotas|vencimiento|vencidas|mora|abono|abonos|pendiente|pendientes|debo|faltan|faltante)( |$)'
  WHEN wanted='payoff' THEN text~'(^| )(liquidar|liquidacion|cancelar|cancelacion|capital|total)( |$)' AND text~'(^| )(credito|deuda|saldo|liquidacion|liquidar|pagar|total)( |$)'
  WHEN wanted='extension' THEN text~'(^| )(prorroga|plazo|aplazar|aplazamiento|extension|extender)( |$)'
  WHEN wanted='receipt' THEN text~'(^| )(recibo|recibos|comprobante|comprobantes)( |$)'
  WHEN wanted='sales' THEN text~'(^| )(comprar|compra|celular|equipo|telefono|modelo|precio|precios)( |$)'
  WHEN wanted='human' THEN text~'(^| )(asesor|persona|humano|humana|representante)( |$)' ELSE false END FROM available
`
// A bare device noun is not evidence of a sale. Confirm purchase/price
// language and give device lock/unlock the native support path. Account
// details requested here are only the existing public payment channels.
const deviceEvidence='(^| )(bloque[a-z]*|desbloque[a-z]*)( |$)'
const accountEvidence='(^| )(numero (de (la )?)?cuenta|cuenta bancaria|datos (bancarios|de (la )?cuenta))( |$)'
const greetingEvidence='^(hola )?(hola|buenas|buenos|buenos dias|buen dia|dias|buenas tardes|tardes|buenas noches|noches|saludos|como estas|como esta|que tal)( (hola|como estas|como esta|que tal|todo bien|gracias))*$'
const explicitPayment='(^| )(como (puedo |hago para )?pagar|donde (puedo )?pagar|medios de pago|formas de pago|cuenta para (pagar|consignar))( |$)'
const explicitCredit='(^| )(cuanto(s|as)? (debo|me faltan|me queda[n]?|tengo pendiente)|cuantas cuotas|(consultar|saber|ver) (mi |el )?saldo|saldo (pendiente|de mi credito|de mi deuda)|fecha (de pago|de vencimiento)|valor de (mi |la )?cuota|estado (de mora|de mi credito))( |$)'
const explicitPayoff='(^| )((liquidar|cancelar|saldar) (mi |la |el )?(deuda|credito|saldo)|(liquidacion|cancelacion) anticipada)( |$)'
const latestText="coalesce(history->(-1)->>'text','')"
const explicitIntent=latest=>`CASE WHEN ${latest}~${q(accountEvidence)} OR ${latest}~${q(explicitPayment)} THEN 'payment-methods'
   WHEN ${latest}~${q(explicitPayoff)} THEN 'payoff'
   WHEN ${latest}~${q(explicitCredit)} THEN 'credit-summary' END`
const modelFallbackIntent=`CASE WHEN ${latestText}!~${q(deviceEvidence)} THEN ${explicitIntent(latestText)} END`
const evidenceBody=exactly(exactly(exactly(exactly(exactly(legacyEvidenceBody,
  "WHEN wanted IN ('greeting','unknown') THEN true",
  `WHEN latest~${q(deviceEvidence)} THEN false
  WHEN wanted IS DISTINCT FROM coalesce(${explicitIntent('latest')},wanted) THEN false
  WHEN wanted='greeting' THEN latest~${q(greetingEvidence)}
  WHEN wanted='unknown' THEN true`),
  "WHEN wanted='payment-methods' THEN text~'(^| )(pago|pagos|pagar|medios|transferencia|banco|canales)( |$)'",
  `WHEN wanted='payment-methods' THEN text~'(^| )(pago|pagos|pagar|medios|transferir|transferencia|transferencias|banco|canales|consignar|consignacion|bancolombia|efecty|breb|bre)( |$)' OR text~${q(accountEvidence)}`),
  "WHEN wanted='credit-summary' THEN text~'(^| )(saldo|credito|deuda|cuota|cuotas|vencimiento|vencidas|mora|abono|abonos|pendiente|pendientes|debo|faltan|faltante)( |$)'",
  `WHEN wanted='credit-summary' THEN text~'(^| )(saldo|credito|deuda|cuota|cuotas|vencimiento|vencidas|mora|abono|abonos|pendiente|pendientes|debo|faltan|faltante)( |$)' OR latest~${q(explicitCredit)}`),
  "WHEN wanted='payoff' THEN text~'(^| )(liquidar|liquidacion|cancelar|cancelacion|capital|total)( |$)'",
  "WHEN wanted='payoff' THEN text~'(^| )(liquidar|liquidacion|cancelar|cancelacion|saldar|capital|total)( |$)'"),
  "WHEN wanted='sales' THEN text~'(^| )(comprar|compra|celular|equipo|telefono|modelo|precio|precios)( |$)'",
  `WHEN wanted='sales' THEN latest!~${q(deviceEvidence)} AND text!~${q(deviceEvidence)} AND latest!~${q(accountEvidence)}
    AND text~'(^| )(comprar|compra|cotizar|cotizacion|busco|buscando|adquirir|precio|precios|cuesta|vale|venden)( |$)'
    AND text~'(^| )(celular|equipo|telefono|modelo|precio|precios)( |$)'`)
const canonicalBody=`SELECT CASE wanted ${Object.entries(saraContextGuidance).map(([intent,copy])=>`WHEN ${q(intent)} THEN ${q(copy)}`).join(' ')} END`

const intentList=intents.map(q).join(',')
const admitBody=`
 DECLARE row_now record;loc uuid;phone text;ref text;history jsonb;day date;cap bigint;reservation uuid;
 BEGIN
  IF (${mode}) IS DISTINCT FROM true OR cap_credits IS NULL OR cap_credits NOT BETWEEN ${daptaCallCredits} AND ${daptaMaxDailyCredits} OR expected_version<1
    OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
  SELECT m."conversationId",m."metaPhoneNumberId" INTO loc,phone FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound' AND ${noAttachment('m')};
  IF loc IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
  SELECT * INTO row_now FROM ${live}.candidate(s,rev,proof,inbound,NULL);
  IF NOT FOUND OR row_now.conversation_version<>expected_version OR NOT ${eligible('row_now.action_kind','row_now.reply_text')}
    OR EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=inbound) THEN RETURN; END IF;
  ref:=${store}.native_digest(phone,row_now.inbound_wamid);
  IF ref IS NULL OR EXISTS(SELECT FROM ${store}.dapta_attempt x WHERE x.native_digest=ref) OR EXISTS(SELECT FROM ${store}.attempt x WHERE x.native_digest=ref) THEN RETURN; END IF;
  history:=${messages}(s,rev,proof,inbound);
  IF history IS NULL OR jsonb_array_length(history) NOT BETWEEN 1 AND 6 OR octet_length(history::text)>1800 THEN RETURN; END IF;
  UPDATE ${store}.dapta_attempt x SET state='uncertain',settled_at=clock_timestamp()
   WHERE x.native_digest IN (SELECT a.native_digest FROM ${store}.dapta_attempt a WHERE a.state='reserved' AND a.reserved_at<clock_timestamp()-interval '2 minutes' ORDER BY a.reserved_at LIMIT 32);
  day:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
  INSERT INTO ${store}.dapta_daily_budget(utc_day,limit_credits) VALUES(day,cap_credits) ON CONFLICT(utc_day) DO NOTHING;
  SELECT b.limit_credits INTO cap FROM ${store}.dapta_daily_budget b WHERE b.utc_day=day;
  IF cap IS DISTINCT FROM cap_credits THEN RETURN; END IF;
  UPDATE ${store}.dapta_daily_budget b SET spent_credits=b.spent_credits+${daptaCallCredits} WHERE b.utc_day=day AND b.spent_credits+${daptaCallCredits}<=b.limit_credits;
  IF NOT FOUND THEN RETURN; END IF;
  reservation:=gen_random_uuid();
  INSERT INTO ${store}.dapta_attempt(native_digest,reservation_ref,utc_day,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version,descriptor,state,reserved_at)
   VALUES(ref,reservation,day,s,rev,proof,inbound,expected_version,'context_v1:pending:'||${contextHash('history')},'reserved',clock_timestamp());
  RETURN QUERY SELECT reservation,history;
 END `

const legacySettleBody=`
 DECLARE a record;row_now record;loc uuid;history jsonb;selected text;
 BEGIN
  IF (${mode}) IS DISTINCT FROM true THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
  SELECT x.* INTO a FROM ${store}.dapta_attempt x WHERE x.reservation_ref=reservation AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
  IF NOT FOUND OR a.state<>'reserved' OR a.descriptor!~'^context_v1:pending:[a-f0-9]{64}$' THEN RETURN false; END IF;
  IF proposed_intent IN (${intentList}) AND clock_timestamp()<a.reserved_at+interval '2 minutes' AND EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN
   SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=a.inbound_id AND m.direction='inbound' AND ${noAttachment('m')};
   IF loc IS NOT NULL THEN
    PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
    SELECT * INTO row_now FROM ${live}.candidate(s,rev,proof,a.inbound_id,NULL);
    IF FOUND AND row_now.conversation_version=a.conversation_version AND ${eligible('row_now.action_kind','row_now.reply_text')}
     AND NOT EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=a.inbound_id)
     AND EXISTS(SELECT FROM public."AttentionMessage" m WHERE m.id=a.inbound_id AND ${store}.native_digest(m."metaPhoneNumberId",m."metaWamid")=a.native_digest) THEN
      history:=${messages}(s,rev,proof,a.inbound_id);
      IF history IS NOT NULL AND ${contextHash('history')}=split_part(a.descriptor,':',3) AND ${evidence}(proposed_intent,history) THEN
       IF proposed_intent IN ('greeting','unknown') AND ${store}.dapta_is_social_copy(proposed_reply) THEN selected:=proposed_reply;
       ELSIF row_now.action_kind='clarification' AND proposed_reply IS NULL AND proposed_intent NOT IN ('greeting','unknown') THEN selected:=${canonical}(proposed_intent); END IF;
      END IF;
    END IF;
   END IF;
  END IF;
  UPDATE ${store}.dapta_attempt x SET state=CASE WHEN selected IS NULL THEN 'uncertain' ELSE 'settled' END,
   descriptor=CASE WHEN selected IS NULL THEN a.descriptor ELSE 'context_v1:'||proposed_intent||':'||split_part(a.descriptor,':',3) END,
   reply_text=selected,settled_at=clock_timestamp() WHERE x.reservation_ref=reservation;
  RETURN selected IS NOT NULL;
 END `

const routeKind=intent=>`CASE WHEN ${intent} IN ('credit-summary','payoff') THEN 'request-document' WHEN ${intent}='payment-methods' THEN 'payment-help' WHEN ${intent} IN ('greeting','unknown') THEN kind_arg ELSE 'clarification' END`
const chooseBody=`
 WITH sealed AS MATERIALIZED (SELECT a.*,split_part(a.descriptor,':',2) AS intent FROM ${store}.dapta_attempt a
  WHERE a.native_digest=(SELECT ${store}.native_digest(m."metaPhoneNumberId",m."metaWamid") FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound') AND a.scope_ref=s AND a.owner_revision=rev AND a.proof_digest=proof AND a.inbound_id=inbound
    AND a.conversation_version=expected_version AND a.state='settled' AND a.descriptor~'^context_v1:[a-z-]+:[a-f0-9]{64}$' AND ((${mode}) IS true OR except_outbox IS NOT NULL)
    AND ${eligible('kind_arg','baseline')}),
 histories AS MATERIALIZED (SELECT x.*,${messages}(s,rev,proof,inbound) AS history FROM sealed x),
 valid AS (SELECT x.*,${routeKind('x.intent')} AS routed_kind FROM histories x
  WHERE x.intent IN (${intentList}) AND ${contextHash('x.history')}=split_part(x.descriptor,':',3)
   AND ${evidence}(x.intent,x.history)
   AND ((x.intent IN ('greeting','unknown') AND ${store}.dapta_is_social_copy(x.reply_text)) OR (kind_arg='clarification' AND x.intent NOT IN ('greeting','unknown') AND x.reply_text=${canonical}(x.intent))))
 SELECT x.routed_kind,x.reply_text FROM valid x WHERE
   ((except_outbox IS NULL AND (${mode}) IS true) OR (except_outbox IS NOT NULL AND EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
     WHERE t.inbound_id=inbound AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.outbox_id=except_outbox AND t.action_kind=x.routed_kind
      AND t.source_digest IS NULL AND t.document_digest IS NULL AND o.text=x.reply_text AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI')))
 LIMIT 1
`

// An otherwise eligible generic turn still gets a useful, fixed public next
// step when the model mistakes a clear request for social conversation. The
// chosen intent is sealed and rechecked by context_choose just like any model
// classification. This never creates a protected reply or authorizes access.
const settleBody=exactly(exactly(exactly(legacySettleBody,
  'loc uuid;history jsonb;selected text;', 'loc uuid;history jsonb;selected text;selected_intent text;'),
  `IF history IS NOT NULL AND ${contextHash('history')}=split_part(a.descriptor,':',3) AND ${evidence}(proposed_intent,history) THEN
       IF proposed_intent IN ('greeting','unknown') AND ${store}.dapta_is_social_copy(proposed_reply) THEN selected:=proposed_reply;
       ELSIF row_now.action_kind='clarification' AND proposed_reply IS NULL AND proposed_intent NOT IN ('greeting','unknown') THEN selected:=${canonical}(proposed_intent); END IF;`,
  `IF history IS NOT NULL AND ${contextHash('history')}=split_part(a.descriptor,':',3) THEN
       selected_intent:=proposed_intent;
       IF row_now.action_kind='clarification' AND proposed_intent IN ('greeting','unknown') AND ${store}.dapta_is_social_copy(proposed_reply) THEN
        selected_intent:=coalesce(${modelFallbackIntent},proposed_intent);
       END IF;
       IF ${evidence}(selected_intent,history) THEN
        IF selected_intent IN ('greeting','unknown') AND ${store}.dapta_is_social_copy(proposed_reply) THEN selected:=proposed_reply;
        ELSIF row_now.action_kind='clarification' AND (proposed_reply IS NULL OR selected_intent<>proposed_intent) AND selected_intent NOT IN ('greeting','unknown') THEN selected:=${canonical}(selected_intent); END IF;
       END IF;`),
  "ELSE 'context_v1:'||proposed_intent||':'||split_part(a.descriptor,':',3) END,",
  "ELSE 'context_v1:'||selected_intent||':'||split_part(a.descriptor,':',3) END,")

// This prior identifies a public question already delivered by Sara. It
// carries only the topic, never an authorization grant or a customer value.
const directPriorBody=`
 SELECT CASE split_part(x.descriptor,':',2) WHEN 'payoff' THEN 'Quiero liquidar mi deuda' ELSE 'Quiero saber mi saldo' END
 FROM ${live}.authorized(s,rev,proof) a JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound'
  AND m."metaPhoneNumberId"=a.phone_number_id AND ${signed('m')} AND ${noAttachment('m')}
 JOIN ${store}.dapta_attempt x ON x.native_digest=${store}.native_digest(m."metaPhoneNumberId",m."metaWamid") AND x.inbound_id=m.id
  AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof AND x.state='settled' AND x.descriptor~'^context_v1:(credit-summary|payoff):[a-f0-9]{64}$'
 JOIN ${live}.turn t ON t.inbound_id=m.id AND t.conversation_id=m."conversationId" AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
  AND t.action_kind='request-document' AND t.source_digest IS NULL AND t.document_digest IS NULL AND t.expected_version=x.conversation_version
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=m."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
 WHERE o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI' AND o.status IN ('delivered','read') AND o."messageId" IS NOT NULL
  AND o."sendStartedAt" IS NOT NULL AND o.wamid~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND o.text=x.reply_text AND o.text=${canonical}(split_part(x.descriptor,':',2))
  AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=m."conversationId" AND b."contactId"=o."contactId" AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id)
 LIMIT 1
`

const payoffFollowCopies=[saraPayoffGuidance.device,saraPayoffGuidance.followUp,saraPayoffGuidance.secondDevice].map(q).join(',')
const deviceCopies=[saraPayoffGuidance.device,saraPayoffGuidance.secondDevice].map(q).join(',')
const birthCopies=['Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.','Escribe tu año de nacimiento con cuatro dígitos para continuar.','No pude validar tu acceso. Revisa el año e inténtalo nuevamente.','No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.'].map(q).join(',')
const normalized=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const explicitImei=raw=>`(length(${raw})<=160 AND ${raw} ~* '(^|[^[:alpha:]])imei(s)?([^[:alpha:]]|$)' AND ${raw} ~ '(^|[^0-9])[0-9]{15}([^0-9]|$)')`
const followPattern='^(entonces )?((amiga|amigo|sara|diana) )?(me (avisas|avisa|puedes avisar|puede avisar|podrias avisar) )?(que solucion (puedes|puede|podrias|podria) darme|que solucion me (puedes|puede|podrias|podria) dar|como (lo|la) podemos (resolver|solucionar)|como podemos seguir|que hacemos|que podemos hacer|como seguimos)( por favor| porfa| gracias)?$'
const follow=raw=>`(${normalized(raw)}~${q(followPattern)} OR trim(${raw}) IN ('?','¿','??'))`
const bareInBurst=a=>`(trim(${a}.text)~'^[0-9]{15}$' AND EXISTS(SELECT FROM public."AttentionMessage" p WHERE p.id=(SELECT z.id FROM public."AttentionMessage" z WHERE z."conversationId"=${a}."conversationId" AND z.direction='inbound' AND (z."sentAt",z.id)<(${a}."sentAt",${a}.id) ORDER BY z."sentAt" DESC,z.id DESC LIMIT 1)
  AND ${explicitImei('p.text')} AND NOT EXISTS(SELECT FROM public."AttentionMessage" answer WHERE answer."conversationId"=${a}."conversationId" AND answer.direction='outbound' AND (answer."sentAt",answer.id)>(p."sentAt",p.id) AND (answer."sentAt",answer.id)<(${a}."sentAt",${a}.id))))`
const secondImei=raw=>`(${normalized(raw)}~'(^| )(2 imei|segundo imei|imei (2|segundo))( |$)')`
const previousFollowupBody=`
 WITH bound AS (
  SELECT m.*,a.phone_number_id,a.waba_id,b."contactId" AS contact FROM ${live}.authorized(s,rev,proof) a
   JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id AND ${signed('m')} AND ${noAttachment('m')}
   JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
   JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
  WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours' AND ${identity}.phone(c.phone)=b."contactId"
   AND (${explicitImei('m.text')} OR ${follow('m.text')} OR ${bareInBurst('m')})
   AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE (x."conversationId"=c.id OR (x."phoneNumberId"=a.phone_number_id AND x."contactId"=b."contactId"))
      AND (x."conversationId"<>c.id OR x."phoneNumberId"<>a.phone_number_id OR x."wabaId"<>a.waba_id OR x."contactId"<>b."contactId"))
 ), anchor AS (
  SELECT p.* FROM bound m JOIN public."AttentionMessage" p ON p."conversationId"=m."conversationId" AND p.direction='inbound' AND p."metaPhoneNumberId"=m.phone_number_id
   AND (p."sentAt",p.id)<(m."sentAt",m.id) AND p."sentAt">=m."sentAt"-interval '10 minutes'
   AND ${directPrior}(s,rev,proof,p.id)='Quiero liquidar mi deuda' ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
 ), pending AS (
  SELECT m.* FROM bound m CROSS JOIN anchor p WHERE NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=m."conversationId"
    AND (n."sentAt",n.id)>(p."sentAt",p.id) AND (n."sentAt",n.id)<(m."sentAt",m.id)
    AND ((n.direction='inbound' AND NOT coalesce(n."metaPhoneNumberId"=m.phone_number_id AND ${signed('n')} AND ${noAttachment('n')} AND (${explicitImei('n.text')} OR ${bareInBurst('n')} OR ${follow('n.text')}),false))
        OR (n.direction='outbound' AND n.author IS DISTINCT FROM 'Sara · MOVIL AI')))
   AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=m."conversationId" AND h."createdAt" BETWEEN p."sentAt" AND m."sentAt" AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
   AND NOT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMessage" n ON n.id=t.inbound_id WHERE t.conversation_id=m."conversationId" AND (n."sentAt",n.id)>=(p."sentAt",p.id)
     AND (n."sentAt",n.id)<(m."sentAt",m.id) AND t.action_kind IN ('balance','document') AND t.source_digest IS NOT NULL)
 )
 SELECT CASE WHEN ${explicitImei('m.text')} AND ${secondImei('m.text')} AND EXISTS(SELECT FROM public."AttentionMessage" earlier CROSS JOIN anchor p WHERE earlier."conversationId"=m."conversationId"
     AND earlier.direction='inbound' AND (earlier."sentAt",earlier.id)>(p."sentAt",p.id) AND (earlier."sentAt",earlier.id)<(m."sentAt",m.id) AND ${explicitImei('earlier.text')}) THEN ${q(saraPayoffGuidance.secondDevice)}
   WHEN ${explicitImei('m.text')} OR ${bareInBurst('m')} THEN ${q(saraPayoffGuidance.device)} ELSE ${q(saraPayoffGuidance.followUp)} END FROM pending m LIMIT 1
`
const priorBody=`
 SELECT coalesce(${directPrior}(s,rev,proof,inbound),(SELECT 'Quiero liquidar mi deuda'
  FROM ${live}.authorized(s,rev,proof) a JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id AND ${signed('m')} AND ${noAttachment('m')}
  JOIN ${live}.turn t ON t.inbound_id=m.id AND t.conversation_id=m."conversationId" AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.action_kind='request-document' AND t.source_digest IS NULL AND t.document_digest IS NULL
  JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=m."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
  WHERE o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI' AND o.status IN ('delivered','read') AND o."messageId" IS NOT NULL AND o."sendStartedAt" IS NOT NULL
    AND o.wamid~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND o.text IN (${payoffFollowCopies}) AND o.text=${followup}(s,rev,proof,inbound)
    AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=m."conversationId" AND b."contactId"=o."contactId" AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id) LIMIT 1))
`

// Webhook ingestion can bind a phone and a Meta business-scoped ID to
// one chat. Only the native recipient is used for conversation history.
// Never parse opaque IDs as phone numbers or use them as proof of identity.
const oldBinding=`NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE (x."conversationId"=c.id OR (x."phoneNumberId"=a.phone_number_id AND x."contactId"=b."contactId"))
      AND (x."conversationId"<>c.id OR x."phoneNumberId"<>a.phone_number_id OR x."wabaId"<>a.waba_id OR x."contactId"<>b."contactId"))`
const bsuid="'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'"
const uniqueRecipient=`(SELECT count(*) FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND x."contactId"=b."contactId")=1
    AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND (
      x."phoneNumberId" IS DISTINCT FROM a.phone_number_id OR x."wabaId" IS DISTINCT FROM a.waba_id
      OR x."contactId" IS NULL OR (x."contactId"<>b."contactId" AND (c.phone IS NULL OR x."contactId" !~ ${bsuid}))
      OR EXISTS(SELECT FROM public."AttentionMetaBinding" y WHERE y."phoneNumberId"=a.phone_number_id
        AND y."contactId"=x."contactId" AND y."conversationId" IS DISTINCT FROM c.id)))`
const phoneContact=`${identity}.phone(c.phone)=b."contactId"`
const publicContact=`((c.phone='+'||b."contactId" AND b."contactId"~'^[1-9][0-9]{6,14}$')
      OR (c.phone IS NULL AND b."contactId"~${bsuid}))`
const messagesBody=exactly(exactly(previousMessagesBody,phoneContact,publicContact),oldBinding,uniqueRecipient)
// V2 uses the same verified scope and redaction predicates with a separate,
// bounded history projection. The V1 digest and function remain unchanged.
export const saraDaptaContextProjectionSource=messagesBody
// Continuity of a request for a document retains its original phone check.
const followupBody=exactly(previousFollowupBody,oldBinding,uniqueRecipient)

const definitions=Object.freeze([
 [sanitize+'(text)','raw text','text','sql','IMMUTABLE',false,sanitizeBody,false],
 [messages+signatureArgs,opArgs,'jsonb','sql','STABLE',true,messagesBody,false],
 [evidence+'(text,jsonb)','wanted text,history jsonb','boolean','sql','IMMUTABLE',false,evidenceBody,false],
 [canonical+'(text)','wanted text','text','sql','IMMUTABLE',false,canonicalBody,false],
 [admit,opArgs+',expected_version int,cap_credits bigint','TABLE(reservation_ref uuid,messages jsonb)','plpgsql','VOLATILE',true,admitBody,true],
 [settle,'s text,rev text,proof text,reservation uuid,proposed_intent text,proposed_reply text','boolean','plpgsql','VOLATILE',true,settleBody,true],
 [choose+'(text,text,text,uuid,int,text,text,uuid)',opArgs+',expected_version int,kind_arg text,baseline text,except_outbox uuid','TABLE(action_kind text,reply_text text)','sql','STABLE',true,chooseBody,false],
 [directPrior+signatureArgs,opArgs,'text','sql','STABLE',true,directPriorBody,false],
 [followup+signatureArgs,opArgs,'text','sql','STABLE',true,followupBody,false],
 [prior+signatureArgs,opArgs,'text','sql','STABLE',true,priorBody,false],
])

// A model classification may preserve the customer's specific pending read
// request. The existing native document, holder and read-bundle checks still
// determine whether that request can be answered. No model proposal creates
// a payment, changes a credit, or releases financial data.
const paymentReadIntents=[...intents,'payment-history','payment-status'].map(q).join(',')
const paymentReadEvidenceBody=exactly(evidenceBody,
 `WHEN wanted='credit-summary' THEN`,
 `WHEN wanted='payment-history' THEN text~'(^| )(pago|pagos|abono|abonos|historial)( |$)'
  WHEN wanted='payment-status' THEN text~'(^| )(pago|pagos|pague|abono|abonos|transferencia|transferencias|consignacion|comprobante|comprobantes)( |$)' OR text~'(^| )verificar( |$).* (llego|recibido|aplicado)( |$)'
  WHEN wanted='credit-summary' THEN`)
const paymentReadCanonicalBody=exactly(canonicalBody,' END',
 ` WHEN 'payment-history' THEN ${q(saraContextGuidance['credit-summary'])} WHEN 'payment-status' THEN ${q(saraContextGuidance['credit-summary'])} END`)
const paymentReadSettleBody=exactly(settleBody,`proposed_intent IN (${intentList})`,`proposed_intent IN (${paymentReadIntents})`)
const paymentReadChooseBody=exactly(exactly(chooseBody,`x.intent IN (${intentList})`,`x.intent IN (${paymentReadIntents})`),
 `x.intent IN ('credit-summary','payoff')`,`x.intent IN ('credit-summary','payoff','payment-history','payment-status')`)
const paymentReadPriorBody=exactly(exactly(directPriorBody,
 `WHEN 'payoff' THEN 'Quiero liquidar mi deuda' ELSE 'Quiero saber mi saldo'`,
 `WHEN 'payoff' THEN 'Quiero liquidar mi deuda' WHEN 'payment-history' THEN 'Historial de pagos' WHEN 'payment-status' THEN 'Validar el pago' ELSE 'Quiero saber mi saldo'`),
 `context_v1:(credit-summary|payoff):`,`context_v1:(credit-summary|payoff|payment-history|payment-status):`)
const paymentReadBodies=new Map([
 [evidence+'(text,jsonb)',paymentReadEvidenceBody],[canonical+'(text)',paymentReadCanonicalBody],[settle,paymentReadSettleBody],
 [choose+'(text,text,text,uuid,int,text,text,uuid)',paymentReadChooseBody],[directPrior+signatureArgs,paymentReadPriorBody],
])

// An otherwise generic Dapta extension request can initiate the same native
// document workflow as a recognized extension. The model provides neither an
// extension date nor authority to grant one. Information questions and
// unrelated/negated messages never start this pending request.
const extensionRequestEvidence=`WHEN wanted='extension' THEN latest!~'(^| )(que es|como funciona|como funcionan|que significa|cuantos dias|cuanto dura)( |$)'
  AND ((text~'(^| )(prorroga|prorrogas|plazo|extension|extender|aplazar)( |$)' AND text~'(^| )(quiero|quisiera|necesito|solicito|solicitar|pido|pedir|dar|dame|me|puede)( |$)')
    OR (text~'(^| )(esperar|aplazar|extender)( |$)' AND text~'(^| )(pago|pagos|pagar|cuota|cuotas)( |$)'))`
const extensionReadEvidenceBody=exactly(paymentReadEvidenceBody,
 `WHEN wanted='extension' THEN text~'(^| )(prorroga|plazo|aplazar|aplazamiento|extension|extender)( |$)'`,extensionRequestEvidence)
const extensionReadCanonicalBody=exactly(paymentReadCanonicalBody,q(saraContextGuidance.extension),q(saraContextGuidance['credit-summary']))
const extensionReadChooseBody=exactly(paymentReadChooseBody,`x.intent IN ('credit-summary','payoff','payment-history','payment-status')`,
 `x.intent IN ('credit-summary','payoff','payment-history','payment-status','extension')`)

// Accepted/sent may precede Meta's delivery webhook. Keep the existing exact
// scope, claim, actor, canonical body and recipient proof, and require the
// native outbound materialization with matching WAMID and acceptance times.
function acceptedRequestProof(body){
 body=exactly(body,`JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=m."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id`,
 `JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=m."conversationId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
  JOIN public."AttentionMessage" confirmed ON confirmed.id=o."messageId" AND confirmed."conversationId"=o."conversationId"
   AND confirmed.direction='outbound' AND confirmed.author='Sara · MOVIL AI' AND confirmed."metaPhoneNumberId"=o."phoneNumberId"
   AND confirmed."metaWamid"=o.wamid AND confirmed."externalId"='meta:'||o.wamid AND confirmed.text=o.text`)
 body=exactly(body,`o.status IN ('delivered','read')`,`o.status IN ('accepted','sent','delivered','read')`)
 return exactly(body,`o."sendStartedAt" IS NOT NULL`,
 `o."sendStartedAt">=m."sentAt" AND o."acceptedAt" BETWEEN o."sendStartedAt" AND clock_timestamp()
  AND confirmed."sentAt" BETWEEN o."sendStartedAt" AND clock_timestamp()`)
}
const extensionReadPriorBody=acceptedRequestProof(exactly(exactly(paymentReadPriorBody,
 `WHEN 'payment-status' THEN 'Validar el pago' ELSE`,
 `WHEN 'payment-status' THEN 'Validar el pago' WHEN 'extension' THEN 'Quiero una prórroga' ELSE`),
 `context_v1:(credit-summary|payoff|payment-history|payment-status):`,
 `context_v1:(credit-summary|payoff|payment-history|payment-status|extension):`))
const extensionReadBodies=new Map([...paymentReadBodies,
 [evidence+'(text,jsonb)',extensionReadEvidenceBody],[canonical+'(text)',extensionReadCanonicalBody],
 [choose+'(text,text,text,uuid,int,text,text,uuid)',extensionReadChooseBody],[directPrior+signatureArgs,extensionReadPriorBody],
 [prior+signatureArgs,acceptedRequestProof(priorBody)],
])

// The first-intent bridge supplies a later, exact proof of a V3 document
// request. Preserve every previous V1/V2 lookup as the fallback.
export const saraDaptaFirstPriorBody=`
 SELECT coalesce(${identity}.sara_dapta_first_prior_request(s,rev,proof,inbound),(
 ${extensionReadBodies.get(prior+signatureArgs)}))
`

async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text owner,p.proacl::text acl,p.proconfig::text config,
   p.provolatile volatility,p.prosecdef definer,p.prorows estimate,p.procost cost,p.proretset retset,p.prorettype::text rettype,p.proargtypes::text args,p.proargnames::text argnames
   FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
 if(rows.length!==1)throw Error('Missing Sara contextual SQL definition')
 const {body,ddl,...authority}=rows[0]
 return {body,ddl,authority}
}
function exactly(body,before,after,count=1){
 if(body.split(before).length!==count+1)throw Error('Unexpected Sara context migration baseline')
 return body.replaceAll(before,()=>after)
}
async function patch(db,signature,transform){
 const before=await definition(db,signature),body=transform(before.body)
 if(body===before.body||before.ddl.split(before.body).length!==2)throw Error('Unexpected Sara contextual SQL metadata')
 await db.query(exactly(before.ddl,before.body,body))
 const after=await definition(db,signature)
 if(after.body!==body||JSON.stringify(after.authority)!==JSON.stringify(before.authority))throw Error('Sara contextual SQL authority changed')
 return {signature,before,after}
}
const legacyRequestAt=(text,id)=>`coalesce(${identity}.sara_payoff_request_text(s,rev,proof,${id}),${text})`
const requestAt=(text,id)=>`coalesce(${prior}(s,rev,proof,${id}),${legacyRequestAt(text,id)})`
const noImei=id=>`coalesce(${followup}(s,rev,proof,${id}) NOT IN (${deviceCopies}),true)`
const legacyImeiGuard=id=>`coalesce(${identity}.sara_payoff_context(s,rev,proof,${id}) NOT IN (${deviceCopies}),true)`
const followEligible=`follow.copy IS NOT NULL AND base.action_kind IN ('clarification','balance','request-document') AND base.reply_text NOT IN (${birthCopies})`
const pendingReserveGuard=`IF (${mode}) IS true AND ${eligible('row.action_kind','row.reply_text')} AND EXISTS(
  SELECT FROM ${store}.dapta_attempt pending WHERE pending.inbound_id=inbound AND pending.scope_ref=s AND pending.owner_revision=rev AND pending.proof_digest=proof
   AND pending.conversation_version=expected_version AND pending.state='reserved' AND pending.descriptor~'^context_v1:pending:[a-f0-9]{64}$'
   AND pending.reserved_at>clock_timestamp()-interval '15 seconds'
   AND pending.native_digest=(SELECT ${store}.native_digest(m."metaPhoneNumberId",m."metaWamid") FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound')) THEN RETURN; END IF;`
function nativeBody(body){
 return `SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
  CASE WHEN ${followEligible} THEN 'request-document' WHEN selected.action_kind IS NOT NULL THEN selected.action_kind ELSE base.action_kind END,
  CASE WHEN ${followEligible} THEN follow.copy WHEN selected.reply_text IS NOT NULL THEN selected.reply_text ELSE base.reply_text END
  FROM (${body}) base
  LEFT JOIN LATERAL (SELECT CASE WHEN base.action_kind IN ('clarification','balance','request-document') THEN ${followup}(s,rev,proof,inbound) END AS copy OFFSET 0) follow ON true
  LEFT JOIN LATERAL (SELECT * FROM ${choose}(s,rev,proof,inbound,base.conversation_version,base.action_kind,base.reply_text,except_outbox)
    WHERE ${eligible('base.action_kind','base.reply_text')} AND follow.copy IS NULL OFFSET 0) selected ON true`
}
async function installedCount(db){
 return Number((await db.query('SELECT count(*)::int AS n FROM unnest($1::text[]) AS x(signature) WHERE to_regprocedure(signature) IS NOT NULL',[definitions.map(d=>d[0])])).rows[0].n)
}

export async function verifySaraDaptaContext(db,{access='either',requirePaymentReadTopics=false,requireExtensionReadRoute=false}={}){
 if(!['active','dormant','either'].includes(access)||await installedCount(db)!==definitions.length)throw Error('Sara contextual schema is incomplete')
 const currentCanonical=await definition(db,canonical+'(text)')
 const hasExtensionReadRoute=currentCanonical.body===extensionReadCanonicalBody
 const hasPaymentReadTopics=hasExtensionReadRoute||currentCanonical.body===paymentReadCanonicalBody
 const {rows:[firstRoute]}=await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[identity+'.sara_dapta_first_prior_request(text,text,text,uuid)'])
 if(requirePaymentReadTopics&&!hasPaymentReadTopics)throw Error('Sara contextual payment topics missing')
 if(requireExtensionReadRoute&&!hasExtensionReadRoute)throw Error('Sara contextual extension route missing')
 let active=0
 for(const [signature,,, ,volatility,definer,body,grant] of definitions){
  const d=await definition(db,signature)
  const expected=signature===prior+signatureArgs&&firstRoute?.present?saraDaptaFirstPriorBody:
    hasExtensionReadRoute?extensionReadBodies.get(signature)??body:hasPaymentReadTopics?paymentReadBodies.get(signature)??body:body
  if(d.body!==expected||d.authority.definer!==definer||d.authority.volatility!==volatility[0].toLowerCase()||d.authority.config!=='{search_path=pg_catalog}')throw Error('Sara contextual SQL metadata drift')
  const {rows:[acl]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,has_function_privilege($2,$1,'EXECUTE') AS worker,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 OR a.grantee<>p.proowner AND (a.grantee<>to_regrole($2) OR a.is_grantable OR a.privilege_type<>'EXECUTE')) AS exact,
   NOT has_function_privilege('movil_collections_identity_reader',$1,'EXECUTE') AND NOT has_function_privilege('movil_collections_control_writer',$1,'EXECUTE') AS other_private
   FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,worker])
  if(!acl?.owned||!acl.exact||!acl.other_private||!grant&&acl.worker)throw Error('Sara contextual SQL permissions drift')
  if(grant&&acl.worker)active++
 }
 if(active!==0&&active!==2||access==='active'&&active!==2||access==='dormant'&&active!==0)throw Error('Sara contextual runtime grant mismatch')
 if(!(await definition(db,native)).body.includes(`${choose}(s,rev,proof,inbound,base.conversation_version`)||
    !(await definition(db,native)).body.includes(`${followup}(s,rev,proof,inbound)`)||
    !(await definition(db,bundle)).body.includes(requestAt('earlier.text','earlier.id'))||
    !(await definition(db,prompted)).body.includes(requestAt('p.text','p.id'))||
    !(await definition(db,reserve)).body.includes(pendingReserveGuard)||
    !(await definition(db,birthDocument)).body.includes(requestAt('p.text','p.id'))||
    !(await definition(db,birthActive)).body.includes(requestAt('request.text','request.id')))throw Error('Sara contextual SQL routing drift')
 await verifySaraPayoffContext(db)
 return true
}

// Advance only the exact initial filter. The prior schema is otherwise left
// unchanged. The release verifies all function bodies and privileges again.
async function upgradePrivateContextFunction(db,signature,priorBodies,nextBody){
 const count=await installedCount(db)
 if(!count)return
 if(count!==definitions.length)throw Error('Sara contextual SQL partially installed')
 const current=await definition(db,signature)
 const {rows:[acl]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
   FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
 if(!acl?.owned||!acl.private||current.authority.definer||current.authority.volatility!=='i'||current.authority.config!=='{search_path=pg_catalog}')throw Error('Sara contextual SQL permissions drift')
 if(current.body===nextBody)return
 if(!priorBodies.includes(current.body))throw Error('Unknown Sara contextual SQL baseline')
 await patch(db,signature,body=>exactly(body,current.body,nextBody))
}

export async function upgradeSaraContextVocabulary(db){
 const additions=['un','realizar','buscando','terminar','favor','sigo','saldar','completo','soluciona','hablando','queria','quieres','debiendo','pagarle','informar','pagarla']
 const publicSupportWords=['numero','numeros','consignar','consignacion','transferencia','transferencias','bancaria','bancarias','bancario','bancarios','bancolombia','efecty','bre','breb','desbloqueado','desbloquea','desbloquearme','desbloquee','adquirir','venden','interesa']
 const previous=exactly(sanitizeBody,','+publicSupportWords.map(q).join(',')+') THEN token',') THEN token')
 const initial=exactly(previous,','+additions.map(q).join(',')+') THEN token',') THEN token')
 await upgradePrivateContextFunction(db,sanitize+'(text)',[initial,previous],sanitizeBody)
}

export async function upgradeSaraContextIntentEvidence(db){
 const count=await installedCount(db)
 if(count&&count===definitions.length&&[paymentReadCanonicalBody,extensionReadCanonicalBody].includes((await definition(db,canonical+'(text)')).body))return verifySaraDaptaContext(db,{requirePaymentReadTopics:true})
 await upgradePrivateContextFunction(db,evidence+'(text,jsonb)',[legacyEvidenceBody],evidenceBody)
 if(!count)return
 if(count!==definitions.length)throw Error('Sara contextual SQL partially installed')
 const current=await definition(db,settle)
 if(current.body===settleBody)return
 if(current.body!==legacySettleBody||!current.authority.definer||current.authority.volatility!=='v'||current.authority.config!=='{search_path=pg_catalog}')throw Error('Unknown Sara contextual settlement baseline')
 const {rows:[acl]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner
     AND (a.grantee<>to_regrole($2) OR a.is_grantable OR a.privilege_type<>'EXECUTE')) AS exact
   FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[settle,worker])
 if(!acl?.owned||!acl.exact)throw Error('Sara contextual SQL permissions drift')
 await patch(db,settle,body=>exactly(body,legacySettleBody,settleBody))
}

export async function upgradeSaraDaptaPaymentReadTopics(db){
 const current=await definition(db,canonical+'(text)')
 if([paymentReadCanonicalBody,extensionReadCanonicalBody].includes(current.body))return verifySaraDaptaContext(db,{requirePaymentReadTopics:true})
 if(current.body!==canonicalBody)throw Error('Sara contextual payment topic baseline drift')
 await verifySaraDaptaContext(db)
 for(const [signature,body] of paymentReadBodies){
  const baseline=definitions.find(item=>item[0]===signature)?.[6]
  await patch(db,signature,currentBody=>exactly(currentBody,baseline,body))
 }
 return verifySaraDaptaContext(db,{requirePaymentReadTopics:true})
}

export async function upgradeSaraDaptaExtensionReadRoute(db){
 const current=await definition(db,canonical+'(text)')
 if(current.body===extensionReadCanonicalBody)return verifySaraDaptaContext(db,{requireExtensionReadRoute:true})
 if(current.body!==paymentReadCanonicalBody)throw Error('Sara contextual extension route baseline drift')
 await verifySaraDaptaContext(db,{requirePaymentReadTopics:true})
 for(const [signature,body] of extensionReadBodies){
  const baseline=paymentReadBodies.get(signature)??definitions.find(item=>item[0]===signature)?.[6]
  if(body!==baseline)await patch(db,signature,currentBody=>exactly(currentBody,baseline,body))
 }
 return verifySaraDaptaContext(db,{requireExtensionReadRoute:true})
}

export async function upgradeSaraContextBindings(db){
 if(!await installedCount(db))return
 for(const [name,legacy,updated] of [[messages,previousMessagesBody,messagesBody],[followup,previousFollowupBody,followupBody]]){
  const signature=name+signatureArgs,current=await definition(db,signature)
  if(current.body===updated)continue
  if(current.body!==legacy||!current.authority.definer||current.authority.config!=='{search_path=pg_catalog}')throw Error('Unknown Sara context binding')
  await patch(db,signature,body=>exactly(body,legacy,updated))
 }
}

export async function installSaraDaptaContext(db){
 const count=await installedCount(db)
 if(count===definitions.length)return verifySaraDaptaContext(db)
 if(count!==0)throw Error('Sara contextual SQL partially installed')
 await verifySaraPayoffContext(db)
 for(const [signature,args,returns,lang,volatility,definer,body] of definitions){
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${lang} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $context$${body}$context$`)
  await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM ${privateRoles.join(',')}`)
 }
 const nativeResult=await patch(db,native,nativeBody)
 await patch(db,prompted,body=>exactly(body,legacyRequestAt('p.text','p.id'),requestAt('p.text','p.id')))
 const changed=[nativeResult,await patch(db,reserve,body=>exactly(body,'IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;',`IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;\n ${pendingReserveGuard}`)),await patch(db,bundle,body=>{
  body=exactly(body,legacyRequestAt('earlier.text','earlier.id'),requestAt('earlier.text','earlier.id'),2)
  return exactly(body,legacyImeiGuard('inbound'),`${noImei('inbound')} AND ${legacyImeiGuard('inbound')}`)
 }),await patch(db,birthDocument,body=>{
  body=exactly(body,legacyRequestAt('p.text','p.id'),requestAt('p.text','p.id'))
  body=exactly(body,legacyImeiGuard('inbound'),`${noImei('inbound')} AND ${legacyImeiGuard('inbound')}`)
  return exactly(body,legacyImeiGuard('m.id'),`${noImei('m.id')} AND ${legacyImeiGuard('m.id')}`)
 }),await patch(db,birthActive,body=>exactly(body,legacyRequestAt('request.text','request.id'),requestAt('request.text','request.id'),2))]
 for(const change of changed){
  const {rows}=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[change.signature,hash(change.after.body),hash(change.before.body)])
  if(rows.length!==1)throw Error('Sara contextual birth manifest drift')
 }
 const {rows:voice}=await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',[hash(nativeResult.after.body),hash(nativeResult.before.body)])
 if(voice.length!==1)throw Error('Sara contextual voice manifest drift')
 const {rows:retry}=await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$2 AND function_sha=$3 RETURNING signature',[hash(nativeResult.after.body),native,hash(nativeResult.before.body)])
 if(retry.length!==1)throw Error('Sara contextual retry manifest drift')
 return verifySaraDaptaContext(db,{access:'dormant'})
}

export async function grantSaraDaptaContextRuntime(db){
 await verifySaraDaptaContext(db)
 for(const [signature,,,,,,,grant] of definitions)if(grant)await db.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${worker}`)
 return verifySaraDaptaContext(db,{access:'active'})
}




