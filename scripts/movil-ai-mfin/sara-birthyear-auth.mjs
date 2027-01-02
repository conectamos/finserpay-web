import {createHash} from 'node:crypto'
import {saraExtensionButtonParentBaseline,saraExtensionButtonParentOpaque} from './sara-question-topics.mjs'

const identity='movil_collections_identity'
const live='movil_collections_live'
const worker='movil_collections_live_worker'
const nativeSignature='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const candidateSignature=live+'.candidate(text,text,text,uuid,uuid)'
const bundleSignature=identity+'.read_bundle(text,text,text,uuid,uuid)'
const reserveSignature=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const startSignature=live+'.start_send(text,text,text,uuid,uuid)'
const advanceSignature=live+'.advance_birth_challenge(text,text,text,uuid)'
const extensionButtonSignature=live+'.extension_button_parent(text,text,text,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const quote=value=>"'"+value.replaceAll("'","''")+"'"
export const birthYearCopy=Object.freeze({
  offer:'Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.',
  'ask-year':'Escribe tu año de nacimiento con cuatro dígitos para continuar.',
  retry:'No pude validar tu acceso. Revisa el año e inténtalo nuevamente.',
  blocked:'No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.',
})
const deniedCopy='Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'
const copies=Object.values(birthYearCopy).map(quote).join(',')
const tables=['birth_secret','birth_manifest','birth_challenge','birth_event','birth_session']
const helpers=[
  'birth_enabled()','birth_key(text,text)','birth_topic(text)','birth_credit_eligible(text,text,jsonb)',
  'birth_inbound(text,text,text,uuid)','birth_document_context(text,text,text,uuid)',
  'birth_prompt_matches(text,text,text,uuid,uuid,text,boolean)','birth_active_context(text,text,text,uuid)',
  'birth_next(text,text,text,uuid)','birth_copy(text)','birth_ready_to_send(text,text,text,uuid,text)',
].map(name=>identity+'.'+name)

const statements=[
`CREATE TABLE ${identity}.birth_secret (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), secret bytea NOT NULL CHECK(octet_length(secret)=32)
)`,
`INSERT INTO ${identity}.birth_secret(secret) VALUES(decode(replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),'hex'))`,
`CREATE TABLE ${identity}.birth_manifest (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), active boolean NOT NULL DEFAULT false, functions jsonb NOT NULL CHECK(jsonb_typeof(functions)='object')
)`,
`CREATE TABLE ${identity}.birth_challenge (
 challenge_ref uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL,
 scope_ref text NOT NULL, owner_revision text NOT NULL, proof_digest text NOT NULL,
 origin_key text NOT NULL CHECK(origin_key~'^[a-f0-9]{64}$'), document_key text NOT NULL CHECK(document_key~'^[a-f0-9]{64}$'),
 document_inbound_id uuid NOT NULL, request_inbound_id uuid NOT NULL, source_inbound_id uuid NOT NULL UNIQUE,
 stage text NOT NULL CHECK(stage IN ('offer','year')), created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 consumed_at timestamptz, CHECK(expires_at>created_at AND expires_at<=created_at+interval '5 minutes'),
 CHECK(consumed_at IS NULL OR consumed_at>=created_at)
)`,
`CREATE INDEX sara_birth_challenge_chat ON ${identity}.birth_challenge(conversation_id,created_at DESC)`,
`CREATE TABLE ${identity}.birth_event (
 inbound_id uuid PRIMARY KEY, conversation_id uuid NOT NULL, scope_ref text NOT NULL, owner_revision text NOT NULL, proof_digest text NOT NULL,
 origin_key text NOT NULL CHECK(origin_key~'^[a-f0-9]{64}$'), document_key text NOT NULL CHECK(document_key~'^[a-f0-9]{64}$'),
 action text NOT NULL CHECK(action IN ('offer','ask-year','verified','retry','blocked')),
 challenge_ref uuid REFERENCES ${identity}.birth_challenge(challenge_ref), counted boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL, CHECK(NOT counted OR action IN ('verified','retry','blocked'))
)`,
`CREATE INDEX sara_birth_attempt_origin ON ${identity}.birth_event(origin_key,created_at) WHERE counted`,
`CREATE INDEX sara_birth_attempt_document ON ${identity}.birth_event(document_key,created_at) WHERE counted`,
`CREATE TABLE ${identity}.birth_session (
 session_ref uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL, scope_ref text NOT NULL, owner_revision text NOT NULL, proof_digest text NOT NULL,
 origin_key text NOT NULL CHECK(origin_key~'^[a-f0-9]{64}$'), document_key text NOT NULL CHECK(document_key~'^[a-f0-9]{64}$'),
 document_inbound_id uuid NOT NULL, request_inbound_id uuid NOT NULL, verified_inbound_id uuid NOT NULL UNIQUE,
 challenge_ref uuid NOT NULL UNIQUE REFERENCES ${identity}.birth_challenge(challenge_ref), credit_id integer NOT NULL,
 holder_binding text NOT NULL CHECK(holder_binding~'^[a-f0-9]{64}$'), created_at timestamptz NOT NULL, expires_at timestamptz NOT NULL,
 CHECK(expires_at>created_at AND expires_at<=created_at+interval '10 minutes')
)`,
`CREATE INDEX sara_birth_session_chat ON ${identity}.birth_session(conversation_id,created_at DESC)`,
`CREATE FUNCTION ${identity}.birth_enabled() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 SELECT coalesce(current_setting('finser.sara_birthyear_mode',true)='v1',false) AND EXISTS(SELECT FROM ${identity}.birth_manifest WHERE singleton AND active)
$body$`,
`CREATE FUNCTION ${identity}.birth_key(domain text,raw text) RETURNS text LANGUAGE sql STABLE STRICT SET search_path=pg_catalog AS $body$
 SELECT encode(sha256(secret||convert_to(jsonb_build_array('sara-birthyear-v1',domain,raw)::text,'UTF8')),'hex') FROM ${identity}.birth_secret WHERE singleton
$body$`,
`CREATE FUNCTION ${identity}.birth_topic(raw text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $body$
 SELECT CASE WHEN ${live}.support_intent(raw)='balance' AND NOT ${live}.device_state_question(raw) AND NOT ${live}.natural_extension_request(raw)
 AND ${live}.account_question_topic(raw) IN ('balance','installment-count','next-payment','payoff','status','credit-list','payment-history')
 THEN ${live}.account_question_topic(raw) END
$body$`,
`CREATE FUNCTION ${identity}.birth_credit_eligible(state text,service text,snapshot jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $body$
 SELECT upper(trim(state)) IN ('ENTREGABLE','ENTREGADO','FINALIZADO','ACTIVO','AL_DIA','MORA','MORA_BLOQUEADO','ROBO_BLOQUEADO','PAGADO','PAZ_Y_SALVO')
 OR (upper(trim(state))='GENERADO' AND coalesce(service,'')='IMPORTACION_MASIVA' AND coalesce(snapshot#>>'{origen,tipo}','')='IMPORTACION_MASIVA')
$body$`,
`CREATE FUNCTION ${identity}.birth_inbound(s text,rev text,proof text,inbound uuid)
 RETURNS TABLE(conversation_id uuid,contact_key text,phone_number_id text,waba_id text,sent_at timestamptz,text text,reply_to_wamid text,linked_credit_id integer,origin_key text)
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 SELECT c.id,b."contactId",a.phone_number_id,a.waba_id,m."sentAt",m.text,m."replyToWamid",c."linkedCreditId",
 ${identity}.birth_key('origin',b."contactId")
 FROM ${live}.authorized(s,rev,proof) a
 JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
 JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
 JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id AND b."contactId"~'^573[0-9]{9}$'
 WHERE ${identity}.birth_enabled() AND ${identity}.phone(c.phone)=b."contactId" AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
 AND m."externalId"='meta:'||m."metaWamid" AND m."sentAt" BETWEEN a.paused_at AND clock_timestamp()
 AND m."sentAt">clock_timestamp()-interval '23 hours' AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
 AND (SELECT count(*) FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND x."phoneNumberId"=a.phone_number_id AND x."wabaId"=a.waba_id)=1
 AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."phoneNumberId"=a.phone_number_id AND x."contactId"=b."contactId" AND x."conversationId"<>c.id)
$body$`,
`CREATE FUNCTION ${identity}.birth_document_context(s text,rev text,proof text,inbound uuid)
 RETURNS TABLE(document text,document_inbound_id uuid,request_inbound_id uuid)
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 WITH active AS(SELECT * FROM ${identity}.birth_inbound(s,rev,proof,inbound)),
 prior AS (SELECT m.* FROM active a JOIN public."AttentionMessage" m ON m."conversationId"=a.conversation_id
   WHERE m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id AND m.id<>inbound
   AND m."sentAt"<a.sent_at ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1),
 direct AS (
   SELECT ${identity}.sara_document_text(a.text) AS document,inbound AS document_inbound_id,p.id AS request_inbound_id
   FROM active a CROSS JOIN prior p JOIN ${live}.turn t ON t.inbound_id=p.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
   JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
     AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
   WHERE ${identity}.sara_document_text(a.text) IS NOT NULL AND ${identity}.birth_topic(p.text) IS NOT NULL
     AND p."sentAt">=a.sent_at-interval '10 minutes' AND o.status IN ('delivered','read') AND o."messageId" IS NOT NULL
     AND t.action_kind IN ('request-document','clarification') AND o."sendStartedAt"<=a.sent_at
 ), remembered AS (
   SELECT d.document,d.document_inbound_id,inbound AS request_inbound_id
   FROM active a CROSS JOIN LATERAL (
     SELECT ${identity}.sara_document_text(m.text) AS document,m.id AS document_inbound_id,m."sentAt" AS document_at
     FROM public."AttentionMessage" m JOIN ${live}.turn t ON t.inbound_id=m.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
     JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
       AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o."userId" IS NULL
     WHERE m."conversationId"=a.conversation_id AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
       AND m."sentAt" BETWEEN a.sent_at-interval '24 hours' AND a.sent_at AND m.id<>inbound
       AND ${identity}.sara_document_text(m.text) IS NOT NULL AND t.action_kind='clarification' AND t.source_digest IS NULL
       AND o.status IN ('delivered','read') AND o.text IN (${quote(deniedCopy)},${quote(birthYearCopy.offer)})
     ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1
   ) d
   WHERE ${identity}.birth_topic(a.text) IS NOT NULL AND NOT EXISTS(SELECT FROM public."AttentionMessage" m WHERE m."conversationId"=a.conversation_id AND m.direction='inbound'
     AND m."sentAt" BETWEEN d.document_at AND a.sent_at AND ((${identity}.sara_document_text(m.text) IS NOT NULL AND ${identity}.sara_document_text(m.text)<>d.document) OR lower(trim(m.text)) IN ('cambiar cédula','cambiar cedula')))
 ) SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)
$body$`,
`CREATE FUNCTION ${identity}.birth_prompt_matches(s text,rev text,proof text,inbound uuid,source_inbound uuid,copy text,reply_required boolean)
 RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 SELECT EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${live}.turn t ON t.inbound_id=source_inbound AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
 JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o."userId" IS NULL
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent.direction='outbound' AND sent."conversationId"=a.conversation_id
   AND sent."metaPhoneNumberId"=a.phone_number_id AND sent."metaWamid"=o.wamid AND sent.text=o.text AND sent.author='Sara · MOVIL AI'
 JOIN public."AttentionMessage" origin ON origin.id=source_inbound AND origin."conversationId"=a.conversation_id
 WHERE t.action_kind='clarification' AND t.source_digest IS NULL AND o.status IN ('delivered','read') AND o.text=copy
 AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND (a.reply_to_wamid=o.wamid OR (NOT reply_required AND a.reply_to_wamid IS NULL))
 AND sent."sentAt" BETWEEN origin."sentAt" AND a.sent_at AND o."sendStartedAt"<=a.sent_at
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id AND n.id NOT IN(inbound,sent.id)
   AND ((n.direction='inbound' AND (n."sentAt",n.id)>(origin."sentAt",origin.id)) OR (n.direction='outbound' AND (n."sentAt",n.id)>(sent."sentAt",sent.id)))
   AND n."sentAt"<=a.sent_at))
$body$`,
`CREATE FUNCTION ${identity}.birth_active_context(s text,rev text,proof text,inbound uuid)
 RETURNS TABLE(session_ref uuid,credit_id integer,document text,request_text text,expires_at timestamptz)
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 SELECT session.session_ref,credit.id,doc.value,CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END,session.expires_at
 FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${identity}.birth_session session ON session.conversation_id=a.conversation_id AND session.scope_ref=s AND session.owner_revision=rev AND session.proof_digest=proof
   AND session.origin_key=a.origin_key AND session.expires_at>clock_timestamp() AND session.created_at<=clock_timestamp()
 JOIN public."AttentionMessage" verified ON verified.id=session.verified_inbound_id AND verified."conversationId"=a.conversation_id AND verified."sentAt"<=a.sent_at
 JOIN public."AttentionMessage" request ON request.id=session.request_inbound_id AND request."conversationId"=a.conversation_id AND request.direction='inbound' AND request."sentAt"<=verified."sentAt"
 JOIN public."AttentionMessage" source ON source.id=session.document_inbound_id AND source."conversationId"=a.conversation_id AND source.direction='inbound'
 CROSS JOIN LATERAL (SELECT ${identity}.sara_document_text(source.text) AS value) doc
 JOIN public."Credito" credit ON credit.id=session.credit_id AND ${identity}.document(credit."clienteDocumento",credit."clienteTipoDocumento")=doc.value
   AND ${identity}.birth_credit_eligible(credit.estado,credit."equalityService",credit."contratoSnapshot")
 WHERE session.document_key=${identity}.birth_key('document',doc.value) AND ${identity}.phone(credit."clienteTelefono")<>a.contact_key
 AND credit."clienteFechaNacimiento" IS NOT NULL AND ${identity}.birth_key('holder',jsonb_build_array(credit.id,credit.folio,doc.value,${identity}.phone(credit."clienteTelefono"),credit."clienteFechaNacimiento")::text)=session.holder_binding
 AND (a.linked_credit_id IS NULL OR a.linked_credit_id=credit.id)
 AND ${identity}.birth_topic(CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END) IS NOT NULL
 AND NOT EXISTS(SELECT FROM ${identity}.birth_session newer WHERE newer.conversation_id=session.conversation_id AND newer.created_at>session.created_at)
 AND (SELECT count(*) FROM (SELECT 1 FROM public."Credito" x WHERE ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=doc.value AND ${identity}.birth_credit_eligible(x.estado,x."equalityService",x."contratoSnapshot") LIMIT 2) distinct_credits)=1
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" other WHERE other."conversationId"=a.conversation_id AND other.direction='inbound'
   AND other."sentAt" BETWEEN source."sentAt" AND a.sent_at AND ((${identity}.sara_document_text(other.text) IS NOT NULL AND ${identity}.sara_document_text(other.text)<>doc.value) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula')))
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h."sentAt" BETWEEN verified."sentAt" AND a.sent_at)
 AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id AND h."createdAt" BETWEEN verified."sentAt" AND a.sent_at AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
 ORDER BY session.created_at DESC LIMIT 1
$body$`,
`CREATE FUNCTION ${identity}.birth_copy(action text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $body$
 SELECT CASE action ${Object.entries(birthYearCopy).map(([action,copy])=>`WHEN ${quote(action)} THEN ${quote(copy)}`).join(' ')} END
$body$`,
`CREATE FUNCTION ${identity}.birth_next(s text,rev text,proof text,inbound uuid)
 RETURNS TABLE(action text,challenge_ref uuid,document_inbound_id uuid,request_inbound_id uuid,document_key text)
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 WITH active AS(SELECT * FROM ${identity}.birth_inbound(s,rev,proof,inbound)),
 existing AS (SELECT e.action,e.challenge_ref,NULL::uuid AS document_inbound_id,NULL::uuid AS request_inbound_id,e.document_key
   FROM active a JOIN ${identity}.birth_event e ON e.inbound_id=inbound AND e.conversation_id=a.conversation_id AND e.origin_key=a.origin_key
   AND e.scope_ref=s AND e.owner_revision=rev AND e.proof_digest=proof),
 session AS (SELECT 'verified'::text AS action,NULL::uuid AS challenge_ref,NULL::uuid AS document_inbound_id,NULL::uuid AS request_inbound_id,NULL::text AS document_key
   FROM ${identity}.birth_active_context(s,rev,proof,inbound)),
 current_challenge AS (SELECT c.* FROM active a JOIN ${identity}.birth_challenge c ON c.conversation_id=a.conversation_id AND c.scope_ref=s AND c.owner_revision=rev AND c.proof_digest=proof AND c.origin_key=a.origin_key
   WHERE c.consumed_at IS NULL AND c.expires_at>clock_timestamp() ORDER BY c.created_at DESC LIMIT 1),
 next_prompt AS (SELECT CASE c.stage WHEN 'offer' THEN 'ask-year' ELSE 'retry' END AS action,c.challenge_ref,c.document_inbound_id,c.request_inbound_id,c.document_key
   FROM active a CROSS JOIN current_challenge c JOIN ${identity}.birth_event e ON e.inbound_id=c.source_inbound_id
   WHERE (c.stage='offer' AND a.text='VALIDAR IDENTIDAD' AND ${identity}.birth_prompt_matches(s,rev,proof,inbound,c.source_inbound_id,${quote(birthYearCopy.offer)},true))
     OR (c.stage='year' AND trim(a.text)~'^[0-9]{1,4}$' AND e.action IN ('ask-year','retry')
      AND ${identity}.birth_prompt_matches(s,rev,proof,inbound,c.source_inbound_id,${identity}.birth_copy(e.action),false))),
 offer AS (SELECT 'offer'::text AS action,NULL::uuid AS challenge_ref,d.document_inbound_id,d.request_inbound_id,${identity}.birth_key('document',d.document) AS document_key
   FROM active a CROSS JOIN ${identity}.birth_document_context(s,rev,proof,inbound) d
   WHERE NOT EXISTS(SELECT FROM public."Credito" x WHERE ${identity}.phone(x."clienteTelefono")=a.contact_key AND ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=d.document)
   AND NOT EXISTS(SELECT FROM ${identity}.additional_whatsapp g JOIN public."Credito" x ON x.id=g.credit_id WHERE g.phone=a.contact_key AND g.revoked_at IS NULL AND g.granted_at<=a.sent_at
    AND ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=d.document AND g.holder_binding=${identity}.additional_holder_binding(x.id,x.folio,d.document,${identity}.phone(x."clienteTelefono")))),
 no_context AS (SELECT 'blocked'::text AS action,NULL::uuid AS challenge_ref,NULL::uuid AS document_inbound_id,NULL::uuid AS request_inbound_id,${identity}.birth_key('document','unlinked') AS document_key
   FROM active a WHERE trim(a.text)~'^[0-9]{4}$' OR a.text='VALIDAR IDENTIDAD')
 SELECT * FROM existing WHERE existing.action<>'verified' OR EXISTS(SELECT FROM session)
 UNION ALL SELECT * FROM session WHERE NOT EXISTS(SELECT FROM existing)
 UNION ALL SELECT * FROM next_prompt WHERE NOT EXISTS(SELECT FROM existing) AND NOT EXISTS(SELECT FROM session)
 UNION ALL SELECT * FROM offer WHERE NOT EXISTS(SELECT FROM existing) AND NOT EXISTS(SELECT FROM session) AND NOT EXISTS(SELECT FROM next_prompt)
 UNION ALL SELECT * FROM no_context WHERE NOT EXISTS(SELECT FROM existing) AND NOT EXISTS(SELECT FROM session) AND NOT EXISTS(SELECT FROM next_prompt) AND NOT EXISTS(SELECT FROM offer)
$body$`,
`CREATE FUNCTION ${identity}.birth_ready_to_send(s text,rev text,proof text,inbound uuid,copy text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$
 SELECT CASE WHEN copy IN (${copies}) THEN EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
   JOIN ${identity}.birth_event e ON e.inbound_id=inbound AND e.conversation_id=a.conversation_id AND e.origin_key=a.origin_key AND e.scope_ref=s AND e.owner_revision=rev AND e.proof_digest=proof
   WHERE ${identity}.birth_copy(e.action)=copy AND (e.action='blocked' OR EXISTS(
    SELECT FROM ${identity}.birth_challenge c WHERE c.challenge_ref=e.challenge_ref AND c.source_inbound_id=inbound AND c.consumed_at IS NULL AND c.expires_at>clock_timestamp()))) ELSE true END
$body$`,
`CREATE FUNCTION ${live}.advance_birth_challenge(s text,rev text,proof text,inbound uuid) RETURNS TABLE(action text)
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $body$
 DECLARE a record; pending record; chosen record; challenge record; prior record; now_at timestamptz; outcome text; next_ref uuid;
   lock_origin bigint; lock_doc bigint; origin_count int; document_count int; counted boolean=false; same_year boolean=false; supplied_document text;
 BEGIN
  SELECT * INTO a FROM ${identity}.birth_inbound(s,rev,proof,inbound);
  IF NOT FOUND THEN RETURN QUERY SELECT 'none'::text; RETURN; END IF;
  PERFORM 1 FROM public."AttentionConversation" WHERE id=a.conversation_id FOR UPDATE;
  SELECT * INTO prior FROM ${identity}.birth_event e WHERE e.inbound_id=inbound AND e.scope_ref=s AND e.owner_revision=rev AND e.proof_digest=proof AND e.conversation_id=a.conversation_id AND e.origin_key=a.origin_key;
  IF FOUND THEN RETURN QUERY SELECT prior.action; RETURN; END IF;
  SELECT * INTO pending FROM ${identity}.birth_next(s,rev,proof,inbound);
  IF NOT FOUND OR pending.action='verified' THEN RETURN QUERY SELECT 'none'::text; RETURN; END IF;
  IF NOT EXISTS(SELECT FROM ${live}.candidate(s,rev,proof,inbound,NULL) c WHERE c.action_kind='clarification' AND c.reply_text=${identity}.birth_copy(pending.action))
  THEN RETURN QUERY SELECT 'none'::text; RETURN; END IF;
  now_at:=clock_timestamp(); outcome:=pending.action;
  IF pending.action IN ('ask-year','retry') THEN
    SELECT * INTO challenge FROM ${identity}.birth_challenge c WHERE c.challenge_ref=pending.challenge_ref AND c.consumed_at IS NULL AND c.expires_at>now_at FOR UPDATE;
    IF NOT FOUND THEN RETURN QUERY SELECT 'none'::text; RETURN; END IF;
    UPDATE ${identity}.birth_challenge SET consumed_at=now_at WHERE challenge_ref=challenge.challenge_ref;
  END IF;
  IF pending.action='retry' THEN
    lock_origin:=hashtextextended('sara-birth-origin:'||a.origin_key,0); lock_doc:=hashtextextended('sara-birth-document:'||pending.document_key,0);
    PERFORM pg_advisory_xact_lock(least(lock_origin,lock_doc));
    IF lock_origin<>lock_doc THEN PERFORM pg_advisory_xact_lock(greatest(lock_origin,lock_doc)); END IF;
    now_at:=clock_timestamp();
    SELECT count(*)::int INTO origin_count FROM ${identity}.birth_event e WHERE e.origin_key=a.origin_key AND e.counted AND e.created_at>now_at-interval '24 hours';
    SELECT count(*)::int INTO document_count FROM ${identity}.birth_event e WHERE e.document_key=pending.document_key AND e.counted AND e.created_at>now_at-interval '24 hours';
    IF challenge.expires_at<=now_at OR origin_count>=3 OR document_count>=3 THEN outcome:='blocked';
    ELSE
      counted:=true;
      SELECT ${identity}.sara_document_text(m.text) INTO supplied_document FROM public."AttentionMessage" m WHERE m.id=pending.document_inbound_id AND m."conversationId"=a.conversation_id AND m.direction='inbound';
      IF supplied_document IS NOT NULL AND ${identity}.birth_key('document',supplied_document)=pending.document_key AND trim(a.text)~'^[0-9]{4}$' THEN
        SELECT count(*) AS matches,min(x.id) AS credit_id,min(x.folio) AS folio,min(${identity}.phone(x."clienteTelefono")) AS primary_phone,min(x."clienteFechaNacimiento") AS born
        INTO chosen FROM (SELECT c.* FROM public."Credito" c WHERE ${identity}.document(c."clienteDocumento",c."clienteTipoDocumento")=supplied_document
          AND ${identity}.birth_credit_eligible(c.estado,c."equalityService",c."contratoSnapshot") ORDER BY c.id LIMIT 2) x;
        same_year:=chosen.matches=1 AND chosen.primary_phone IS NOT NULL AND chosen.primary_phone<>a.contact_key AND chosen.born IS NOT NULL
          AND (a.linked_credit_id IS NULL OR a.linked_credit_id=chosen.credit_id) AND chosen.born<=now_at
          AND extract(year FROM chosen.born)::int BETWEEN 1900 AND extract(year FROM (now_at AT TIME ZONE 'America/Bogota'))::int
          AND extract(year FROM chosen.born)::int=trim(a.text)::int;
      END IF;
      IF same_year IS TRUE THEN
        outcome:='verified';
        INSERT INTO ${identity}.birth_session(conversation_id,scope_ref,owner_revision,proof_digest,origin_key,document_key,document_inbound_id,request_inbound_id,verified_inbound_id,challenge_ref,credit_id,holder_binding,created_at,expires_at)
        VALUES(a.conversation_id,s,rev,proof,a.origin_key,pending.document_key,pending.document_inbound_id,pending.request_inbound_id,inbound,challenge.challenge_ref,chosen.credit_id,
          ${identity}.birth_key('holder',jsonb_build_array(chosen.credit_id,chosen.folio,supplied_document,chosen.primary_phone,chosen.born)::text),now_at,now_at+interval '10 minutes');
      ELSIF origin_count>=2 OR document_count>=2 THEN outcome:='blocked'; END IF;
    END IF;
  END IF;
  IF outcome IN ('offer','ask-year','retry') THEN
    UPDATE ${identity}.birth_challenge SET consumed_at=now_at WHERE conversation_id=a.conversation_id AND consumed_at IS NULL;
    INSERT INTO ${identity}.birth_challenge(conversation_id,scope_ref,owner_revision,proof_digest,origin_key,document_key,document_inbound_id,request_inbound_id,source_inbound_id,stage,created_at,expires_at)
    VALUES(a.conversation_id,s,rev,proof,a.origin_key,pending.document_key,pending.document_inbound_id,pending.request_inbound_id,inbound,CASE WHEN outcome='offer' THEN 'offer' ELSE 'year' END,now_at,now_at+interval '5 minutes') RETURNING challenge_ref INTO next_ref;
  END IF;
  INSERT INTO ${identity}.birth_event(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,origin_key,document_key,action,challenge_ref,counted,created_at)
  VALUES(inbound,a.conversation_id,s,rev,proof,a.origin_key,pending.document_key,outcome,coalesce(next_ref,pending.challenge_ref),counted,now_at);
  RETURN QUERY SELECT outcome;
 END
$body$`,
]

async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing birth-year function')
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}
function once(body,before,after){
  if(body.split(before).length!==2)throw Error('Unexpected birth-year migration baseline')
  return body.replace(before,()=>after)
}
async function replaceDefinition(db,signature,transform){
  const prior=await definition(db,signature),body=transform(prior.body)
  if(body===prior.body||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected birth-year function baseline')
  await db.query(once(prior.ddl,prior.body,body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Birth-year function metadata changed')
  return {prior,next}
}
function candidateBody(body){
  if(!body.includes(deniedCopy)||!body.includes('AttentionMetaBinding'))throw Error('Missing protected native candidate')
  return `SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,
    CASE WHEN birth.action='verified' THEN 'balance' WHEN birth.action IS NOT NULL THEN 'clarification' ELSE base.action_kind END,
    CASE WHEN birth.action='verified' THEN '' WHEN birth.action IS NOT NULL THEN ${identity}.birth_copy(birth.action) ELSE base.reply_text END
    FROM (${body}) base LEFT JOIN LATERAL (SELECT x.action FROM ${identity}.birth_next(s,rev,proof,inbound) x WHERE base.action_kind IN ('balance','clarification','handoff','request-document')) birth ON true`
}
function bundleBody(body){
  if(!body.includes('historicalImport')||!body.includes('sara_prompted_document'))throw Error('Missing protected native identity bundle')
  body=once(body,"a.observed_at,a.valid_until,CASE WHEN trim(m.text)~'^[0-9]{5,15}$'",`a.observed_at,least(a.valid_until,coalesce(year_session.expires_at,a.valid_until)) AS valid_until,year_session.session_ref AS holder_year_session,year_session.credit_id AS holder_year_credit,CASE WHEN year_session.session_ref IS NOT NULL THEN year_session.document WHEN trim(m.text)~'^[0-9]{5,15}$'`)
  body=once(body,'coalesce(current_intent.value,recent.intent) AS intent',"CASE WHEN year_session.session_ref IS NOT NULL THEN 'balance' ELSE coalesce(current_intent.value,recent.intent) END AS intent")
  body=once(body,'CASE WHEN current_intent.value IS NOT NULL THEN m.text ELSE recent.request_text END AS request_text','CASE WHEN year_session.session_ref IS NOT NULL THEN year_session.request_text WHEN current_intent.value IS NOT NULL THEN m.text ELSE recent.request_text END AS request_text')
  body=once(body,'JOIN public."AttentionConversation" c ON c.id=k.conversation_id',`JOIN public."AttentionConversation" c ON c.id=k.conversation_id LEFT JOIN LATERAL ${identity}.birth_active_context(s,rev,proof,inbound) year_session ON true`)
  body=once(body,"WHERE (trim(m.text)~'^[0-9]{5,15}$' OR", "WHERE (year_session.session_ref IS NOT NULL OR trim(m.text)~'^[0-9]{5,15}$' OR")
  body=once(body,'AND coalesce(current_intent.value,recent.intent) IS NOT NULL','AND (year_session.session_ref IS NOT NULL OR coalesce(current_intent.value,recent.intent) IS NOT NULL)')
  body=once(body,'WHERE g.phone=t.contact_key AND g.revoked_at IS NULL','WHERE t.holder_year_session IS NULL AND g.phone=t.contact_key AND g.revoked_at IS NULL')
  body=once(body,'JOIN public."Credito" c ON CASE WHEN t.alternate_grant IS NOT NULL THEN c.id=t.alternate_credit','JOIN public."Credito" c ON CASE WHEN t.holder_year_session IS NOT NULL THEN c.id=t.holder_year_credit WHEN t.alternate_grant IS NOT NULL THEN c.id=t.alternate_credit')
  body=once(body,"|| CASE WHEN t.alternate_grant IS NOT NULL THEN jsonb_build_object('alternateGrantRef',t.alternate_grant,'alternateCanExtend',t.can_extend) ELSE '{}'::jsonb END",`|| CASE WHEN t.holder_year_session IS NOT NULL THEN jsonb_build_object('holderYearSessionRef',t.holder_year_session) ELSE '{}'::jsonb END\n || CASE WHEN t.alternate_grant IS NOT NULL THEN jsonb_build_object('alternateGrantRef',t.alternate_grant,'alternateCanExtend',t.can_extend) ELSE '{}'::jsonb END`)
  return body
}
async function installedState(db){
  return (await db.query(`SELECT to_regprocedure($1) IS NOT NULL AS voice,to_regclass('movil_audio.owner_retry_manifest') IS NOT NULL AS retry,to_regclass('movil_collections_model.dapta_attempt') IS NOT NULL AS dapta,to_regclass('${identity}.birth_manifest') IS NOT NULL AS installed`,[nativeSignature])).rows[0]
}
async function verifyContinuity(db,state){
  if(state.retry)await (await import('./voice-owner-retry.mjs')).verifyRetrySchema(db)
  else if(state.voice)await (await import('./voice-collections-install.mjs')).verifyVoiceCollections(db,{access:'either'})
  if(state.dapta){
    await (await import('./sara-economic-model.mjs')).verifySaraDaptaModel(db,{access:'active'})
    await (await import('./sara-commercial-routing.mjs')).verifySofiaDaptaContinuity(db)
  }
}
async function manifestBody(db,signatures){
  const entries=[]
  for(const signature of signatures){const d=await definition(db,signature),{acl,...authority}=d.authority;entries.push([signature,{sha:hash(d.body),authority}])}
  return Object.fromEntries(entries)
}

export async function installSaraBirthyearAuth(db){
  const state=await installedState(db)
  if(state.installed){
    const {rows:[m]}=await db.query(`SELECT active FROM ${identity}.birth_manifest WHERE singleton`)
    return verifySaraBirthyearAuth(db,{access:m?.active?'active':'dormant'})
  }
  await verifyContinuity(db,state)
  const target=state.voice?nativeSignature:candidateSignature
  for(const statement of statements)await db.query(statement)
  await db.query(`REVOKE ALL ON TABLE ${tables.map(t=>identity+'.'+t).join(',')} FROM PUBLIC,${worker},movil_collections_identity_reader,movil_collections_control_writer`)
  for(const signature of [...helpers,advanceSignature])await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${worker},movil_collections_identity_reader,movil_collections_control_writer`)
  const native=await replaceDefinition(db,target,candidateBody)
  const reserve=await replaceDefinition(db,reserveSignature,body=>once(body,'IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;',`IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;\n IF NOT ${identity}.birth_ready_to_send(s,rev,proof,inbound,expected_reply) THEN RETURN; END IF;`))
  const start=await replaceDefinition(db,startSignature,body=>once(body,'IF NOT FOUND OR current_row.conversation_version<>t.expected_version OR current_row.contact_key<>o."contactId" THEN RETURN false; END IF;',`IF NOT FOUND OR current_row.conversation_version<>t.expected_version OR current_row.contact_key<>o."contactId" THEN RETURN false; END IF;\n IF NOT ${identity}.birth_ready_to_send(s,rev,proof,t.inbound_id,o.text) THEN RETURN false; END IF;`))
  await replaceDefinition(db,bundleSignature,bundleBody)
  if(state.voice){
    const {rows}=await db.query('UPDATE movil_audio.manifest SET native_sha=$1,guarded_sha=$2 WHERE native_sha=$3 AND guarded_sha=$4 RETURNING native_sha',[hash(native.next.body),hash(start.next.body),hash(native.prior.body),hash(start.prior.body)])
    if(rows.length!==1)throw Error('Voice birth-year manifest baseline changed')
    if(state.retry){
      for(const [signature,result] of [[target,native],[startSignature,start]]){
        const {rows}=await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$2 AND function_sha=$3 RETURNING signature',[hash(result.next.body),signature,hash(result.prior.body)])
        if(rows.length!==1)throw Error('Voice retry birth-year manifest baseline changed')
      }
    }
  }
  await db.query(`INSERT INTO ${identity}.birth_manifest(active,functions) VALUES(false,$1::jsonb)`,[JSON.stringify(await manifestBody(db,[...helpers,advanceSignature,target,reserveSignature,startSignature,bundleSignature]))])
  await verifyContinuity(db,state)
  return verifySaraBirthyearAuth(db,{access:'dormant'})
}

export async function verifySaraBirthyearAuth(db,{access='dormant'}={}){
  if(access!=='active'&&access!=='dormant')throw Error('Invalid birth-year access mode')
  const state=await installedState(db),target=state.voice?nativeSignature:candidateSignature
  const {rows:[manifest]}=await db.query(`SELECT active,functions FROM ${identity}.birth_manifest WHERE singleton`)
  const managedHelpers=manifest?.functions?.[extensionAuthorization]?[...helpers,extensionParent,extensionAuthorization]:helpers
  const paymentTurn=identity+'.sara_payment_turn(text,text,text,uuid,text)'
  if(manifest?.functions?.[paymentTurn]){
    if(!manifest.functions[extensionAuthorization])throw Error('Missing Sara payment turn prerequisites')
    managedHelpers.push(paymentTurn)
  }
  if(manifest?.functions?.[extensionButtonSignature]){
    if(!manifest.functions[extensionAuthorization]||manifest.functions[extensionButtonSignature].sha!==hash(saraExtensionButtonParentOpaque))
      throw Error('Sara opaque extension button manifest drift')
    managedHelpers.push(extensionButtonSignature)
  }
  const actual=await manifestBody(db,[...managedHelpers,advanceSignature,target,reserveSignature,startSignature,bundleSignature])
  const canonical=value=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.entries(value).sort().map(([k,v])=>[k,canonical(v)])):value
  if(!manifest||manifest.active!==(access==='active')||JSON.stringify(canonical(manifest.functions))!==JSON.stringify(canonical(actual)))throw Error('Birth-year manifest drift')
  const roles=[worker,'movil_collections_identity_reader','movil_collections_control_writer']
  for(const table of tables){
    const {rows:[acl]}=await db.query(`SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner) AS private,
      NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS restricted
      FROM pg_class c WHERE c.oid=to_regclass($1)`,[identity+'.'+table,roles])
    if(!acl?.private||!acl.restricted)throw Error('Birth-year table permissions changed')
  }
  if(managedHelpers!==helpers)await verifySessionExtensionBindings(db,actual)
  for(const signature of [...managedHelpers,advanceSignature]){
    const {rows:[acl]}=await db.query(`SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner AND NOT ($2::boolean AND a.grantee=to_regrole($3)::oid AND NOT a.is_grantable AND a.privilege_type='EXECUTE')) AS exact,
      has_function_privilege($3,to_regprocedure($1),'EXECUTE') AS worker,
      has_function_privilege('movil_collections_identity_reader',to_regprocedure($1),'EXECUTE') AS reader,
      has_function_privilege('movil_collections_control_writer',to_regprocedure($1),'EXECUTE') AS controller FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,signature===advanceSignature&&access==='active',worker])
    if(!acl?.exact||acl.worker!==(signature===advanceSignature&&access==='active')||acl.reader||acl.controller)throw Error('Birth-year function permissions changed')
  }
  return true
}

// The verified Meta ingestion path can store a phone and a business-scoped
// alias on one chat. Keep the canonical phone when both are present. A chat
// without a phone can use its unique verified Meta contact as its own origin.
// A contact is never evidence of credit holder identity on its own.
const oldPhoneGuard=`AND (SELECT count(*) FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND x."phoneNumberId"=a.phone_number_id AND x."wabaId"=a.waba_id)=1
 AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."phoneNumberId"=a.phone_number_id AND x."contactId"=b."contactId" AND x."conversationId"<>c.id)`
const verifiedPhoneGuard=`AND (SELECT count(*) BETWEEN 1 AND 2
       AND count(*) FILTER (WHERE x."contactId"=b."contactId")=1
       AND bool_and(x."phoneNumberId" IS NOT DISTINCT FROM a.phone_number_id
        AND x."wabaId" IS NOT DISTINCT FROM a.waba_id AND x."contactId" IS NOT NULL
        AND (x."contactId"=b."contactId" OR (c.phone='+'||b."contactId" AND x."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')))
      FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id)
 AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" own_binding
   JOIN public."AttentionMetaBinding" other_binding ON other_binding."phoneNumberId"=a.phone_number_id
     AND other_binding."contactId"=own_binding."contactId"
   WHERE own_binding."conversationId"=c.id AND other_binding."conversationId" IS DISTINCT FROM c.id)`
const birthInboundSignature=identity+'.birth_inbound(text,text,text,uuid)'
const legacyBirthInbound=statements.find(sql=>sql.startsWith('CREATE FUNCTION '+identity+'.birth_inbound(')).split('$body$')[1]
const phoneBirthInbound=once(legacyBirthInbound,oldPhoneGuard,verifiedPhoneGuard)
const opaqueContact=`c.phone IS NULL AND b."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'`
const opaqueRecipientBirthInbound=once(once(phoneBirthInbound,
  `AND b."contactId"~'^573[0-9]{9}$'`,
  `AND (b."contactId"~'^573[0-9]{9}$' OR (${opaqueContact}))`),
  `${identity}.birth_enabled() AND ${identity}.phone(c.phone)=b."contactId"`,
  `${identity}.birth_enabled() AND (${identity}.phone(c.phone)=b."contactId" OR (${opaqueContact}))`)
const opaqueBirthInbound=once(opaqueRecipientBirthInbound,`count(*) BETWEEN 1 AND 2`,
  `(count(*)=1 OR (c.phone IS NOT NULL AND count(*)=2))`)
const phoneBundleContact=`\n     AND k.contact_key~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=k.contact_key`
const opaqueBundleContact=`\n     AND ((k.contact_key~'^573[0-9]{9}$' AND ${identity}.phone(c.phone)=k.contact_key)
     OR (c.phone IS NULL AND k.contact_key~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'
       AND year_session.session_ref IS NOT NULL AND year_session.credit_id IS NOT NULL
       AND EXISTS(SELECT FROM public."AttentionMetaBinding" opaque_binding
         WHERE opaque_binding."conversationId"=k.conversation_id AND opaque_binding."phoneNumberId"=a.phone_number_id
         AND opaque_binding."wabaId"=a.waba_id AND opaque_binding."contactId"=k.contact_key)))`

// Only the release transaction can change this function. No new grants,
// sessions, verification events or outbound messages are created here.
export async function upgradeSaraBirthyearBindings(db){
  const {rows:[manifest]}=await db.query(`SELECT active FROM ${identity}.birth_manifest WHERE singleton FOR UPDATE`)
  if(!manifest?.active)throw Error('Birth-year binding update requires the active manifest')
  await verifySaraBirthyearAuth(db,{access:'active'})
  const signature=birthInboundSignature
  const current=await definition(db,signature)
  if(current.authority.definer||current.authority.volatility!=='s'||current.authority.config!=='{search_path=pg_catalog}')throw Error('Birth-year binding metadata drift')
  if(current.body===phoneBirthInbound||current.body===opaqueBirthInbound)return true
  const proof=await import('./sara-payment-proof-context.mjs')
  if(current.body===proof.paymentProofBirthInboundBody(opaqueBirthInbound))return proof.verifySaraPaymentProofContext(db)
  if(current.body!==legacyBirthInbound)throw Error('Unknown birth-year phone binding')
  const change=await replaceDefinition(db,signature,body=>once(body,legacyBirthInbound,phoneBirthInbound))
  const {rows}=await db.query(`UPDATE ${identity}.birth_manifest
    SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(change.next.body),hash(change.prior.body)])
  if(rows.length!==1)throw Error('Birth-year binding manifest changed')
  return verifySaraBirthyearAuth(db,{access:'active'})
}

// Permit the existing year challenge and its verified read bundle for a
// unique opaque-only recipient. The ordinary phone-only lookup remains
// unchanged for anyone without a verified year session.
export async function upgradeSaraBirthyearOpaqueContacts(db){
  const signature=birthInboundSignature
  const {rows:[manifest]}=await db.query(`SELECT active FROM ${identity}.birth_manifest WHERE singleton FOR UPDATE`)
  if(!manifest?.active)throw Error('Birth-year opaque update requires the active manifest')
  await verifySaraBirthyearAuth(db,{access:'active'})
  const current=await definition(db,signature)
  if(current.authority.definer||current.authority.volatility!=='s'||current.authority.config!=='{search_path=pg_catalog}')throw Error('Birth-year binding metadata drift')
  const bundle=await definition(db,bundleSignature)
  const bundleInstalled=bundle.body.split(opaqueBundleContact).length===2
  const {rows:[details]}=await db.query(`SELECT functions FROM ${identity}.birth_manifest WHERE singleton AND active`)
  if(!details?.functions?.[extensionAuthorization]||!details.functions[extensionParent])throw Error('Sara opaque binding requires session extensions')
  const button=await definition(db,extensionButtonSignature)
  if(!button.authority.definer||button.authority.volatility!=='s'||button.authority.config!=='{search_path=pg_catalog}')throw Error('Sara extension button metadata drift')
  const buttonInstalled=button.body===saraExtensionButtonParentOpaque
  if(current.body===opaqueBirthInbound&&bundleInstalled&&buttonInstalled&&details.functions[extensionButtonSignature])return true
  const proof=await import('./sara-payment-proof-context.mjs')
  if(current.body===proof.paymentProofBirthInboundBody(opaqueBirthInbound)&&bundleInstalled&&buttonInstalled&&details.functions[extensionButtonSignature])
    return proof.verifySaraPaymentProofContext(db)
  if(current.body!==phoneBirthInbound||bundleInstalled||buttonInstalled||details.functions[extensionButtonSignature]||button.body!==saraExtensionButtonParentBaseline||bundle.body.split(phoneBundleContact).length!==2||
     !bundle.body.includes(`LEFT JOIN LATERAL ${identity}.birth_active_context(s,rev,proof,inbound) year_session ON true`))
     throw Error('Unknown birth-year opaque binding baseline')
  const changes=[[signature,await replaceDefinition(db,signature,body=>once(body,phoneBirthInbound,opaqueBirthInbound))],
    [bundleSignature,await replaceDefinition(db,bundleSignature,body=>once(body,phoneBundleContact,opaqueBundleContact))]]
  for(const [changed,change] of changes){
    const {rows}=await db.query(`UPDATE ${identity}.birth_manifest
      SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[changed,hash(change.next.body),hash(change.prior.body)])
    if(rows.length!==1)throw Error('Birth-year opaque manifest changed')
  }
  await replaceDefinition(db,extensionButtonSignature,body=>once(body,saraExtensionButtonParentBaseline,saraExtensionButtonParentOpaque))
  const {rows}=await db.query(`UPDATE ${identity}.birth_manifest SET functions=functions||$1::jsonb
    WHERE singleton AND active AND NOT (functions ? $2) RETURNING singleton`,
    [JSON.stringify(await manifestBody(db,[extensionButtonSignature])),extensionButtonSignature])
  if(rows.length!==1)throw Error('Sara opaque extension button manifest changed')
  return verifySaraBirthyearAuth(db,{access:'active'})
}

export async function activateSaraBirthyearAuth(db){
  const {rows:[manifest]}=await db.query(`SELECT active FROM ${identity}.birth_manifest WHERE singleton FOR UPDATE`)
  if(manifest?.active)return verifySaraBirthyearAuth(db,{access:'active'})
  await verifySaraBirthyearAuth(db,{access:'dormant'})
  await db.query(`GRANT EXECUTE ON FUNCTION ${advanceSignature} TO ${worker}`)
  await db.query(`UPDATE ${identity}.birth_manifest SET active=true WHERE singleton AND NOT active`)
  return verifySaraBirthyearAuth(db,{access:'active'})
}

export const saraMenuCopy=Object.freeze({
  prompt:'Para revisar tu crédito, compárteme la cédula del titular, sin puntos ni espacios.',
  menu:'¡Listo! ¿Qué quieres revisar de tu crédito?',
  receipt:'Por privacidad, los recibos se envían únicamente al WhatsApp principal de tu crédito. Puedes pedirlos desde ese número.',
  extension:'Ya puedes consultar tu crédito. Para cambiar la fecha de pago, usa el WhatsApp principal o uno autorizado para prórrogas.',
})
const menuRequest=raw=>`translate(lower(trim(${raw})),'ú','u') IN ('?','¿','??','menu','ver opciones','opciones','autogestión','autogestion')`
const serviceTopic=raw=>`CASE WHEN ${menuRequest(raw)} THEN 'menu'
 WHEN ${live}.support_intent(${raw})='receipt' THEN 'receipt'
 WHEN ${live}.support_intent(${raw})='balance' AND ${live}.natural_extension_request(${raw}) THEN 'extension' END`

// A menu request is not a balance inquiry. Extend only the input that can
// start a challenge, never the topics authorized by birth_active_context.
function menuDocumentBody(body){
  const request=`${identity}.birth_topic(coalesce(${identity}.sara_dapta_context_request_text(s,rev,proof,p.id),coalesce(${identity}.sara_payoff_request_text(s,rev,proof,p.id),p.text))) IS NOT NULL`
  body=once(body,request,`(${request} OR (${serviceTopic('p.text')}) IS NOT NULL AND t.action_kind='request-document'
     AND (NOT (${menuRequest('p.text')}) OR o.text=${quote(saraMenuCopy.prompt)})
     AND p."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND p."externalId"='meta:'||p."metaWamid"
     AND (p.attachment IS NULL OR p.attachment='null'::jsonb))`)
  body=once(body,`${identity}.birth_topic(a.text) IS NOT NULL`,
    `(${identity}.birth_topic(a.text) IS NOT NULL OR (${serviceTopic('a.text')}) IS NOT NULL)`)
  const old=`AND t.action_kind='clarification' AND t.source_digest IS NULL
       AND o.status IN ('delivered','read') AND o.text IN (${quote(deniedCopy)},${quote(birthYearCopy.offer)})`
  return once(body,old,`AND o.status IN ('delivered','read')
       AND t.conversation_id=a.conversation_id AND o."messageId" IS NOT NULL
       AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND m."externalId"='meta:'||m."metaWamid"
       AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
       AND ((t.action_kind='clarification' AND t.source_digest IS NULL
        AND o.text IN (${quote(deniedCopy)},${quote(birthYearCopy.offer)},${quote(saraMenuCopy.menu)}))
        OR (${menuRequest('a.text')}) AND t.action_kind IN ('balance','document') AND t.source_digest IS NOT NULL)`)
}

// Derive a public service notice from the same complete, unexpired session
// guards without adding a topic to read_bundle, receipt issuance or extensions.
function menuNativeBody(body){
  const active=statements.find(sql=>sql.startsWith('CREATE FUNCTION '+identity+'.birth_active_context(')).split('$body$')[1]
  const raw='CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END'
  const service=once(once(active,
    `session.session_ref,credit.id,doc.value,${raw},session.expires_at`,`(${serviceTopic(raw)}) AS topic`),
    `${identity}.birth_topic(${raw}) IS NOT NULL`,`(${serviceTopic(raw)}) IS NOT NULL`)
  return `SELECT original.inbound_id,original.conversation_id,original.conversation_version,original.inbound_at,
    original.contact_key,original.inbound_wamid,
    CASE WHEN decision.copy=${quote(saraMenuCopy.prompt)} THEN 'request-document'
      WHEN decision.copy IS NOT NULL THEN 'clarification' ELSE original.action_kind END,
    coalesce(decision.copy,original.reply_text)
   FROM (${body}) original(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)
   LEFT JOIN LATERAL (
    WITH current_request AS MATERIALIZED (
      SELECT a.* FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
      WHERE original.action_kind IN ('clarification','request-document','balance','handoff','greeting')
       AND original.contact_key=a.contact_key AND original.conversation_id=a.conversation_id
       AND ((${serviceTopic('a.text')}) IS NOT NULL OR trim(a.text)~'^[0-9]{4}$' OR ${identity}.sara_document_text(a.text) IS NOT NULL)
    ), verified_service AS MATERIALIZED (${service}),
    menu_doc AS MATERIALIZED (
      SELECT d.document FROM current_request a
      CROSS JOIN LATERAL ${identity}.birth_document_context(s,rev,proof,inbound) d
      JOIN public."AttentionMessage" p ON p.id=d.request_inbound_id AND p."conversationId"=a.conversation_id
      WHERE ${menuRequest('p.text')}
    )
    SELECT CASE
      WHEN EXISTS(SELECT FROM verified_service WHERE topic='menu') THEN ${quote(saraMenuCopy.menu)}
      WHEN EXISTS(SELECT FROM verified_service WHERE topic='receipt') THEN ${quote(saraMenuCopy.receipt)}
      WHEN EXISTS(SELECT FROM verified_service WHERE topic='extension') THEN ${quote(saraMenuCopy.extension)}
      WHEN original.reply_text IN (${copies}) THEN NULL
      WHEN EXISTS(SELECT FROM menu_doc d JOIN public."Credito" x
        ON ${identity}.phone(x."clienteTelefono")=a.contact_key AND ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=d.document
        AND ${identity}.birth_credit_eligible(x.estado,x."equalityService",x."contratoSnapshot")
        WHERE (a.linked_credit_id IS NULL OR EXISTS(SELECT FROM public."Credito" linked WHERE linked.id=a.linked_credit_id
          AND ${identity}.phone(linked."clienteTelefono")=a.contact_key AND ${identity}.document(linked."clienteDocumento",linked."clienteTipoDocumento")=d.document))
        AND NOT EXISTS(SELECT FROM public."Credito" conflict WHERE ${identity}.phone(conflict."clienteTelefono")=a.contact_key
          AND ${identity}.document(conflict."clienteDocumento",conflict."clienteTipoDocumento") IS DISTINCT FROM d.document))
        THEN ${quote(saraMenuCopy.menu)}
      WHEN ${menuRequest('a.text')} AND original.reply_text IS DISTINCT FROM ${identity}.sara_payoff_context(s,rev,proof,inbound)
        AND original.reply_text IS DISTINCT FROM ${identity}.sara_dapta_context_payoff_followup(s,rev,proof,inbound)
        THEN ${quote(saraMenuCopy.prompt)}
      ELSE NULL END AS copy FROM current_request a OFFSET 0
   ) decision ON true`
}

export async function upgradeSaraIdentifiedMenu(db){
  const {transformSaraMenuPrincipalMemory}=await import('./sara-menu-principal-memory.mjs')
  await verifySaraBirthyearAuth(db,{access:'active'})
  const input=identity+'.birth_document_context(text,text,text,uuid)'
  const current=await definition(db,nativeSignature)
  const doc=await definition(db,input),reader=await definition(db,bundleSignature)
  if(current.body.includes('verified_service AS MATERIALIZED')){
    if(!current.body.includes(quote(saraMenuCopy.menu))||!doc.body.includes(quote(saraMenuCopy.prompt))||!reader.body.includes('confirmed_menu'))throw Error('Incomplete Sara menu upgrade')
    return true
  }
  if(!current.body.includes('movil_collections_model.context_choose(')||!doc.body.includes('sara_dapta_context_request_text('))throw Error('Sara menu requires current conversation context')
  const active=await definition(db,identity+'.birth_active_context(text,text,text,uuid)')
  const contextualRequest=`coalesce(${identity}.sara_dapta_context_request_text(s,rev,proof,request.id),coalesce(${identity}.sara_payoff_request_text(s,rev,proof,request.id),request.text))`
  const baseline=statements.find(sql=>sql.startsWith('CREATE FUNCTION '+identity+'.birth_active_context(')).split('$body$')[1]
  if(active.body!==baseline.replaceAll('THEN request.text ELSE a.text',`THEN ${contextualRequest} ELSE a.text`))throw Error('Unexpected Sara session definition')
  const native=await replaceDefinition(db,nativeSignature,body=>menuNativeBody(transformSaraMenuPrincipalMemory(body,'b."contactId"')))
  const updates=[[nativeSignature,native],[input,await replaceDefinition(db,input,menuDocumentBody)],
    [bundleSignature,await replaceDefinition(db,bundleSignature,body=>transformSaraMenuPrincipalMemory(body,'k.contact_key'))]]
  for(const [signature,change] of updates){
    const r=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(change.next.body),hash(change.prior.body)])
    if(r.rows.length!==1)throw Error('Sara menu birth manifest mismatch')
  }
  const hashes=[hash(native.next.body),hash(native.prior.body)]
  if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)throw Error('Sara menu voice manifest mismatch')
  if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,nativeSignature])).rows.length!==1)throw Error('Sara menu retry manifest mismatch')
  return verifySaraBirthyearAuth(db,{access:'active'})
}

// The read-session menu sits above the existing, independently authorized
// route. Do not replace a real extension request with the read-only notice
// if this exact permission already existed for this holder at receipt time.
// read_bundle calls candidate, so calling it from here would recurse. The
// reader and the financial writer still enforce their own full checks.
const extensionMenuTopic='('+serviceTopic('CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END')+') AS topic'
const explicitExtensionMenuTopic=once(extensionMenuTopic,"THEN 'extension' END) AS topic",`THEN CASE
   WHEN original.action_kind='balance' AND session.verified_inbound_id<>inbound
    AND EXISTS(SELECT FROM ${identity}.additional_whatsapp extension_grant
      WHERE extension_grant.credit_id=credit.id AND extension_grant.phone=a.contact_key
       AND extension_grant.can_extend IS TRUE AND extension_grant.revoked_at IS NULL
       AND extension_grant.granted_at<=a.sent_at
       AND extension_grant.holder_binding=${identity}.additional_holder_binding(credit.id,credit.folio,doc.value,${identity}.phone(credit."clienteTelefono")))
   THEN NULL ELSE 'extension' END END) AS topic`)

export async function upgradeSaraExtensionGrantPriority(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const current=await definition(db,nativeSignature)
  if(!current.body.includes('verified_service AS MATERIALIZED')||!current.body.includes('olvidar este whatsapp')||
     !current.body.includes("WHEN EXISTS(SELECT FROM verified_service WHERE topic='extension') THEN "+quote(saraMenuCopy.extension)))
    throw Error('Sara extension priority requires the verified read menu')
  const {rows}=await db.query(`SELECT m.native_sha,r.function_sha FROM movil_audio.manifest m
    CROSS JOIN movil_audio.owner_retry_manifest r WHERE r.signature=$1`,[nativeSignature])
  if(rows.length!==1||rows[0].native_sha!==hash(current.body)||rows[0].function_sha!==hash(current.body))
    throw Error('Sara extension priority manifest drift')
  if(current.body.split(explicitExtensionMenuTopic).length===2&&!current.body.includes(extensionMenuTopic))return true
  if(current.body.includes('extension_grant.'))throw Error('Partial Sara extension priority upgrade')
  const change=await replaceDefinition(db,nativeSignature,body=>once(body,extensionMenuTopic,explicitExtensionMenuTopic))
  const hashes=[hash(change.next.body),hash(change.prior.body)]
  const updated=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[nativeSignature,...hashes])
  if(updated.rows.length!==1)throw Error('Sara extension priority birth manifest mismatch')
  if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)
    throw Error('Sara extension priority voice manifest mismatch')
  if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,nativeSignature])).rows.length!==1)
    throw Error('Sara extension priority retry manifest mismatch')
  return verifySaraBirthyearAuth(db,{access:'active'})
}

const readDelayed='Disculpa la demora. No pude consultar el crédito en este momento. Vuelve a elegir la opción en unos segundos o entra a https://finserpay.com/clientes.'

// A session can authorize only a new, exact request or a response to its own
// delivered offer. Keep this association private on the native turn. A later
// grant, a new login and a principal phone cannot inherit that commitment.
const extensionParent=identity+'.birth_extension_parent(text,text,text,uuid,uuid)'
const extensionAuthorization=identity+'.birth_extension_authorized(text,text,text,uuid,uuid,integer,uuid)'
const extensionActive=identity+'.birth_active_context(text,text,text,uuid)'
const parentBody=`
 SELECT o.id
 FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${identity}.birth_session b ON b.session_ref=expected_session AND b.conversation_id=a.conversation_id
   AND b.scope_ref=s AND b.owner_revision=rev AND b.proof_digest=proof AND b.origin_key=a.origin_key
   AND b.expires_at>clock_timestamp() AND b.created_at<=a.sent_at
 JOIN public."AttentionMetaOutbox" o ON o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL'
   AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI' AND o.status IN ('delivered','read')
   AND o."acceptedAt" BETWEEN a.sent_at-interval '10 minutes' AND a.sent_at AND o."acceptedAt">clock_timestamp()-interval '10 minutes'
 JOIN ${live}.turn t ON t.outbox_id=o.id AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev
   AND t.proof_digest=proof AND t.action_kind='balance' AND t.source_digest IS NOT NULL AND t.birth_extension_session=b.session_ref
 JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id AND origin."conversationId"=a.conversation_id AND origin.direction='inbound'
   AND origin."metaPhoneNumberId"=a.phone_number_id AND (origin."sentAt">=b.created_at OR origin.id=b.verified_inbound_id)
 JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=a.conversation_id AND sent.direction='outbound'
   AND sent."metaPhoneNumberId"=a.phone_number_id AND sent."metaWamid"=o.wamid AND sent."externalId"='meta:'||o.wamid
   AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND sent.author=o."authorName" AND sent.text=o.text
   AND sent."sentAt" BETWEEN origin."sentAt" AND a.sent_at AND o."sendStartedAt" BETWEEN origin."sentAt" AND a.sent_at
 WHERE a.sent_at>clock_timestamp()-interval '10 minutes'
   AND (a.reply_to_wamid IS NULL OR a.reply_to_wamid=o.wamid)
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=a.conversation_id
     AND n.id NOT IN(inbound,sent.id) AND n."sentAt">=sent."sentAt")
   AND CASE WHEN translate(lower(trim(a.text)),'ÓÍóí','oioi')~'^confirmo prorroga [12] dias? por [0-9]+ el [0-9]{4}-[0-9]{2}-[0-9]{2}$'
      THEN o.text LIKE 'Elige el plazo de tu prórroga para la cuota %'
      ELSE o.id=${live}.extension_button_parent(s,rev,proof,inbound) END
 ORDER BY o."acceptedAt" DESC LIMIT 1
`

// Caller already holds the conversation and credit locks. Check again after
// locking the original session, including the latest Meta message and the
// exact offer/prompt, without granting either reader access to a table.
const authorizationBody=`
 BEGIN
  PERFORM 1 FROM ${identity}.birth_session b
   JOIN public."AttentionMessage" d ON d.id=b.document_inbound_id AND d."conversationId"=b.conversation_id
   JOIN public."AttentionMessage" r ON r.id=b.request_inbound_id AND r."conversationId"=b.conversation_id
   JOIN public."AttentionMessage" v ON v.id=b.verified_inbound_id AND v."conversationId"=b.conversation_id
   JOIN public."AttentionMetaBinding" x ON x."conversationId"=b.conversation_id
   WHERE b.session_ref=expected_session AND b.credit_id=expected_credit
    AND b.scope_ref=s AND b.owner_revision=rev AND b.proof_digest=proof FOR SHARE OF b,d,r,v,x;
  IF NOT FOUND THEN RETURN false; END IF;
  RETURN EXISTS(SELECT FROM ${identity}.birth_active_context(s,rev,proof,inbound) ctx
   JOIN public."AttentionMessage" m ON m.id=inbound
   WHERE ctx.session_ref=expected_session AND ctx.credit_id=expected_credit AND ctx.expires_at>clock_timestamp()
     AND ${identity}.birth_topic(ctx.request_text) IS NULL
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=m."conversationId" AND n.id<>inbound AND n."sentAt">=m."sentAt")
     AND (expected_parent IS NULL OR expected_parent=${identity}.birth_extension_parent(s,rev,proof,inbound,expected_session)));
 END
`

const activeText=`CASE WHEN session.verified_inbound_id=inbound THEN coalesce(${identity}.sara_dapta_context_request_text(s,rev,proof,request.id),coalesce(${identity}.sara_payoff_request_text(s,rev,proof,request.id),request.text)) ELSE a.text END`
const sessionText='CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END'
const extensionText=`translate(${sessionText},'ÓÍ','óí')`
const regularTopic=`${identity}.birth_topic(${activeText}) IS NOT NULL`
const expandedTopic=`(${regularTopic} OR (
   session.expires_at-session.created_at=interval '1440 hours' AND upper(trim(credit.estado))<>'GENERADO'
   AND (session.verified_inbound_id=inbound OR session.created_at<=a.sent_at)
   AND ((${live}.support_intent(${extensionText})='balance' AND ${live}.natural_extension_request(${extensionText}))
     OR (session.verified_inbound_id<>inbound
       AND translate(lower(trim(a.text)),'ÓÍóí','oioi')~'^(si|confirmar prorroga|(prorroga )?[12]( dias?)?|confirmo prorroga [12] dias? por [0-9]+ el [0-9]{4}-[0-9]{2}-[0-9]{2})$'
       AND ${identity}.birth_extension_parent(s,rev,proof,inbound,session.session_ref) IS NOT NULL))
   AND NOT EXISTS(SELECT FROM ${identity}.additional_whatsapp g
      WHERE g.credit_id=credit.id AND g.phone=a.contact_key AND g.can_extend AND g.revoked_at IS NULL
       AND g.granted_at<=a.sent_at AND source."sentAt">=a.sent_at-interval '24 hours' AND session.verified_inbound_id<>inbound
       AND g.holder_binding=${identity}.additional_holder_binding(credit.id,credit.folio,doc.value,${identity}.phone(credit."clienteTelefono")))
 ))`
const oldService=`(${serviceTopic(sessionText)}) IS NOT NULL`
export const historicalExtensionCopy='Por ahora, este crédito solo permite consultas por WhatsApp. No se registró ninguna prórroga.'
export const staleExtensionCopy='Ese botón ya no está vigente. No hice ningún cambio. Si quieres revisar los plazos disponibles, escribe «prórroga».'
const confirmButton="trim(a.text)='CONFIRMAR PRÓRROGA' AND a.reply_to_wamid IS NOT NULL"
const menuRequests="OR trim(a.text)~'^[0-9]{4}$' OR "+identity+'.sara_document_text(a.text) IS NOT NULL'
// A second click has a new inbound id, even if the original confirmation
// has already been used. Reply without disclosing the previous decision.
const staleConfirmation=`WHEN original.action_kind IN ('clarification','request-document') AND ${confirmButton}
       AND EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
         WHERE t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
           AND t.birth_extension_session IS NOT NULL AND t.action_kind='balance'
           AND o."conversationId"=a.conversation_id AND o.wamid=a.reply_to_wamid AND o."contactId"=a.contact_key
           AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL'
           AND o."authorName"='Sara · MOVIL AI' AND o.status IN ('delivered','read')
           AND o.text LIKE 'Vas a solicitar una prórroga de %')
       AND ${live}.extension_button_parent(s,rev,proof,inbound) IS NULL THEN ${quote(staleExtensionCopy)}`
const extensionNotice="WHEN EXISTS(SELECT FROM verified_service WHERE topic='extension') THEN "+quote(saraMenuCopy.extension)
const sessionService=`${oldService}
 AND NOT (original.action_kind='balance' AND ${live}.natural_extension_request(${sessionText})
   AND EXISTS(SELECT FROM ${identity}.birth_active_context(s,rev,proof,inbound) ext
    WHERE ext.session_ref=session.session_ref AND ext.credit_id=credit.id AND ${identity}.birth_topic(ext.request_text) IS NULL))`
const sessionField=`jsonb_build_object('holderYearSessionRef',t.holder_year_session)`
const extensionField=`${sessionField}
   || CASE WHEN t.holder_year_extension THEN jsonb_build_object('holderYearExtension',true) ELSE '{}'::jsonb END`
const oldIntent=`intent:=${identity}.read_bundle(s,rev,proof,inbound)->>'intent';`
const sessionIntent=`verified_bundle:=${identity}.read_bundle(s,rev,proof,inbound);
   intent:=verified_bundle->>'intent';`
const sessionPatches=[
  [extensionActive,[[regularTopic,expandedTopic]]],
  [nativeSignature,[
    [oldService,sessionService],
    [menuRequests,`OR (${confirmButton}) ${menuRequests}`],
    [explicitExtensionMenuTopic,`${explicitExtensionMenuTopic},
      (upper(trim(credit.estado))='GENERADO' AND ${live}.natural_extension_request(${sessionText})) AS historical_extension`],
    [extensionNotice,`${staleConfirmation}
      WHEN EXISTS(SELECT FROM verified_service WHERE historical_extension) THEN ${quote(historicalExtensionCopy)}
      ${extensionNotice}`],
  ]],
  [bundleSignature,[
    ['year_session.session_ref AS holder_year_session,',`year_session.session_ref AS holder_year_session,
     (year_session.session_ref IS NOT NULL AND ${identity}.birth_topic(year_session.request_text) IS NULL) AS holder_year_extension,`],
    ['WHERE t.supplied_document IS NOT NULL AND ',`WHERE t.supplied_document IS NOT NULL AND (NOT t.holder_year_extension OR t.action_kind='balance')
     AND (t.parent_button_outbox IS NULL OR EXISTS(SELECT FROM ${live}.turn parent WHERE parent.outbox_id=t.parent_button_outbox
       AND parent.birth_extension_session IS NOT DISTINCT FROM t.holder_year_session)) AND `],
    [sessionField,extensionField],
    [`THEN jsonb_build_object('supportTopic',${live}.account_question_topic(t.request_text))`,
      `AND NOT t.holder_year_extension THEN jsonb_build_object('supportTopic',${live}.account_question_topic(t.request_text))`],
  ]],
  [reserveSignature,[
    ['lease uuid; intent text;','lease uuid; intent text; verified_bundle jsonb;'],
    [oldIntent,sessionIntent],
    ['expected_version,outbox_id)','expected_version,outbox_id,birth_extension_session)'],
    ['expected_document_digest,expected_version,oid);',`expected_document_digest,expected_version,oid,
   CASE WHEN expected_kind='balance' AND verified_bundle->'holderYearExtension'='true'::jsonb
     THEN (verified_bundle->>'holderYearSessionRef')::uuid END);`],
  ]],
]

async function verifySessionExtensionBindings(db,actual){
  if(actual[extensionParent]?.sha!==hash(parentBody)||actual[extensionAuthorization]?.sha!==hash(authorizationBody))
    throw Error('Sara extension helper drift')
  const {rows}=await db.query(`SELECT a.atttypid='uuid'::regtype AND NOT a.attnotnull AND NOT a.atthasdef
    AND NOT EXISTS(SELECT FROM unnest($1::text[]) r WHERE has_column_privilege(r,a.attrelid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES')) AS private
    FROM pg_attribute a WHERE a.attrelid='${live}.turn'::regclass AND a.attname='birth_extension_session' AND NOT a.attisdropped`,
    [[worker,'movil_collections_identity_reader','movil_collections_control_writer']])
  if(rows.length!==1||!rows[0].private)throw Error('Sara extension turn binding drift')
}

// Only the existing release transaction may install these private definitions.
// No session, credit, prior turn, eligibility rule or attempt counter is reset.
export async function upgradeSaraSessionExtensions(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const {rows:[manifest]}=await db.query(`SELECT functions FROM ${identity}.birth_manifest WHERE singleton AND active FOR UPDATE`)
  const installed=!!manifest?.functions?.[extensionAuthorization]
  const current=await definition(db,nativeSignature)
  if(!current.body.includes(explicitExtensionMenuTopic)||!current.body.includes('olvidar este whatsapp'))
    throw Error('Sara session extensions require active grant priority and logout')
  const {rows}=await db.query(`SELECT m.native_sha,r.function_sha FROM movil_audio.manifest m
    CROSS JOIN movil_audio.owner_retry_manifest r WHERE r.signature=$1`,[nativeSignature])
  if(rows.length!==1||rows[0].native_sha!==hash(current.body)||rows[0].function_sha!==hash(current.body))
    throw Error('Sara session extension voice manifest drift')
  for(const [signature,changes] of sessionPatches){
    const {body}=await definition(db,signature)
    if(!changes.every(([before,after])=>body.split(installed?after:before).length===2&&(installed||!body.includes(after))))
      throw Error('Partial Sara session extension migration: '+signature)
  }
  if(installed)return true
  await db.query(`ALTER TABLE ${live}.turn ADD COLUMN birth_extension_session uuid`)
  await db.query(`CREATE FUNCTION ${identity}.birth_extension_parent(s text,rev text,proof text,inbound uuid,expected_session uuid)
    RETURNS uuid LANGUAGE sql STABLE SET search_path=pg_catalog AS $p$${parentBody}$p$`)
  await db.query(`CREATE FUNCTION ${identity}.birth_extension_authorized(s text,rev text,proof text,inbound uuid,expected_session uuid,expected_credit integer,expected_parent uuid DEFAULT NULL)
    RETURNS boolean LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog AS $p$${authorizationBody}$p$`)
  for(const signature of [extensionParent,extensionAuthorization])
    await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${worker},movil_collections_identity_reader,movil_collections_control_writer`)
  const helpers=await manifestBody(db,[extensionParent,extensionAuthorization])
  await db.query(`UPDATE ${identity}.birth_manifest SET functions=functions||$1::jsonb WHERE singleton AND active`,[JSON.stringify(helpers)])
  for(const [signature,changes] of sessionPatches){
    const change=await replaceDefinition(db,signature,body=>changes.reduce((value,[before,after])=>once(value,before,after),body))
    const hashes=[hash(change.next.body),hash(change.prior.body)]
    const updated=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])
    if(updated.rows.length!==1)throw Error('Sara session extension manifest mismatch')
    if(signature===nativeSignature){
      if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)
        throw Error('Sara session extension voice manifest mismatch')
      if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
        throw Error('Sara session extension retry manifest mismatch')
    }
  }
  return verifySaraBirthyearAuth(db,{access:'active'})
}
const issueSession=ttl=>"now_at,now_at+interval '"+ttl+"');"
export const readSessionPrompt='Escribe tu año de nacimiento con 4 dígitos. Al validarlo, podrás consultar tu crédito desde este WhatsApp durante 60 días. Si el teléfono es prestado, escribe «Cerrar sesión» al terminar.'
export const readSessionRetry='Revisa tu año de nacimiento e inténtalo de nuevo. El acceso para consultas dura 60 días. Para terminarlo, escribe «Cerrar sesión».'
const disclosedCopies=Object.values({...birthYearCopy,'ask-year':readSessionPrompt,retry:readSessionRetry}).map(quote).join(',')
const yearCases=(ask,retry)=>"WHEN 'ask-year' THEN "+quote(ask)+" WHEN 'retry' THEN "+quote(retry)
// The same authenticated credit chat can also get a sales answer. Only a
// native delivery to this recipient with the existing Sofía proof qualifies.
const humanGuard="h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h.\"sentAt\" BETWEEN verified.\"sentAt\" AND a.sent_at)"
const knownSales={before:humanGuard,count:1,after:humanGuard.slice(0,-1)+`
   AND NOT (session.expires_at-session.created_at=interval '1440 hours'
     AND h.author IS NOT DISTINCT FROM 'Sofía · MOVIL AI'
     AND ${live}.sofia_confirmed_outbound(s,rev,proof,a.conversation_id,h.id)
     AND EXISTS(SELECT FROM public."AttentionMetaOutbox" so WHERE so."messageId"=h.id AND so."contactId"=a.contact_key)))`}
function recoveryGuard(row,kind,digest,document,reply){
  const prefix=row+".action_kind='balance' AND "+kind+"='clarification' AND "+digest+' IS NULL AND '
  const before=prefix+reply+'='+quote(deniedCopy)
  const after='('+before+' OR '+prefix+document+' IS NULL AND '+identity+'.birth_enabled() AND '+reply+'='+quote(readDelayed)+')'
  const terminal=after.replace(quote(deniedCopy),quote('No pude verificar el crédito con los datos de este chat. ¿Puedes revisar la cédula del titular?'))
  return {before,after,terminal,count:2}
}

async function sessionLimit(db){
  const {rows}=await db.query(`SELECT conname,pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint
    WHERE conrelid='${identity}.birth_session'::regclass AND contype='c' AND convalidated
    AND pg_get_expr(conbin,conrelid) LIKE '%expires_at%'`)
  if(rows.length!==1||!/^birth_session_[a-z_]+$/.test(rows[0].conname))throw Error('Unexpected session lifetime constraint')
  const expr=rows[0].expr.replace(/[\s()]/g,'')
  for(const interval of ['00:10:00','1440:00:00']){
    if(expr==="expires_at>created_atANDexpires_at<=created_at+'"+interval+"'::interval")return {name:rows[0].conname,interval}
  }
  throw Error('Unknown session lifetime expression')
}

// Runs inside the existing owner-locked release transaction. Neither existing
// expiry timestamps nor the challenge, attempt and identity rules are changed.
// The 60-day window is absolute, never extended by queries or clock changes.
export async function upgradeSaraReadContinuity(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  await db.query("SET LOCAL intervalstyle='postgres'")
  const edits=[
    [identity+'.birth_copy(text)',{before:yearCases(birthYearCopy['ask-year'],birthYearCopy.retry),after:yearCases(readSessionPrompt,readSessionRetry),count:1}],
    [identity+'.birth_ready_to_send(text,text,text,uuid,text)',{before:'copy IN ('+copies+')',after:'copy IN ('+disclosedCopies+')',count:1}],
    [nativeSignature,{before:'original.reply_text IN ('+copies+') THEN NULL',after:'original.reply_text IN ('+disclosedCopies+') THEN NULL',count:1}],
    [identity+'.birth_active_context(text,text,text,uuid)',knownSales],
    [nativeSignature,knownSales],
    [advanceSignature,{before:issueSession('10 minutes'),after:issueSession('1440 hours'),count:1}],
    [reserveSignature,recoveryGuard('row','expected_kind','expected_source_digest','expected_document_digest','expected_reply')],
    [startSignature,recoveryGuard('current_row','t.action_kind','t.source_digest','t.document_digest','o.text')],
  ]
  const limit=await sessionLimit(db)
  const current=limit.interval==='1440:00:00'
  for(const [signature,{before,after,terminal,count}] of edits){
    const {body}=await definition(db,signature)
    const installedCount=body.split(after).length-1+(terminal?body.split(terminal).length-1:0)
    if(installedCount!==(current?count:0)||(!current&&body.split(before).length-1!==count)||
       (terminal&&body.includes(after)&&body.includes(terminal)))
      throw Error('Unexpected Sara continuity baseline or partial upgrade')
  }
  if(current)return true
  await db.query(`ALTER TABLE ${identity}.birth_session DROP CONSTRAINT "${limit.name}",
    ADD CONSTRAINT "${limit.name}" CHECK(expires_at>created_at AND expires_at<=created_at+interval '1440 hours')`)
  if((await sessionLimit(db)).interval!=='1440:00:00')throw Error('Sara session lifetime verification failed')
  for(const [signature,{before,after,count}] of edits){
    const change=await replaceDefinition(db,signature,body=>{
      if(body.split(before).length-1!==count)throw Error('Sara continuity function changed')
      return body.replaceAll(before,()=>after)
    })
    const hashes=[hash(change.next.body),hash(change.prior.body)]
    const r=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])
    if(r.rows.length!==1)throw Error('Sara continuity manifest mismatch')
    if(signature===startSignature||signature===nativeSignature){
      const column=signature===startSignature?'guarded_sha':'native_sha'
      if((await db.query(`UPDATE movil_audio.manifest SET ${column}=$1 WHERE ${column}=$2 RETURNING ${column}`,hashes)).rows.length!==1)throw Error('Sara continuity voice manifest mismatch')
      if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)throw Error('Sara continuity retry manifest mismatch')
    }
  }
  return verifySaraBirthyearAuth(db,{access:'active'})
}
