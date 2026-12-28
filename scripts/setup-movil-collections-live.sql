-- Candidate only. Dedicated machine principal; no human Usuario borrowed.
-- Never install while Diana is being transitioned without separately reviewed
-- scope and verified pause evidence. No authority row or login secret seeded.
BEGIN;
CREATE SCHEMA IF NOT EXISTS movil_collections_live;
REVOKE ALL ON SCHEMA movil_collections_live FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname='movil_collections_live_worker') THEN
    CREATE ROLE movil_collections_live_worker NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
  END IF;
  IF NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname='movil_collections_control_writer') THEN
    CREATE ROLE movil_collections_control_writer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA movil_collections_live TO movil_collections_live_worker;
GRANT USAGE ON SCHEMA movil_collections_live TO movil_collections_control_writer;
CREATE TABLE IF NOT EXISTS movil_collections_live.scope(
  scope_ref text PRIMARY KEY CHECK(scope_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  sender text NOT NULL CHECK(sender='+573124085562'), phone_number_id text NOT NULL CHECK(phone_number_id='1162059967000416'),
  waba_id text NOT NULL CHECK(waba_id='2148284059050848'),
  owner_revision text NOT NULL CHECK(owner_revision ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_ref text NOT NULL CHECK(proof_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
  paused_at timestamptz NOT NULL, observed_at timestamptz NOT NULL, valid_until timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK(paused_at<=observed_at AND observed_at<valid_until AND valid_until<=observed_at+interval '2 minutes')
);
REVOKE ALL ON TABLE movil_collections_live.scope FROM PUBLIC,movil_collections_live_worker;
-- Durable operator-controlled handover. UI pause is persistent at Dapta. It
-- is recorded only by an authorized cutover procedure, never by runtime.
-- The worker refreshes a short internal DB lease under this durable proof;
-- that lease is not a fabricated observation of Dapta's current UI.
CREATE TABLE IF NOT EXISTS movil_collections_live.control(
  scope_ref text PRIMARY KEY CHECK(scope_ref ~ '^MCOL-S-[a-f0-9]{32}$'),
  mode text NOT NULL CHECK(mode IN ('shadow','live','draining','revoked')),
  owner_revision text NOT NULL CHECK(owner_revision ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_ref text NOT NULL CHECK(proof_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
  owner_approval_digest text NOT NULL CHECK(owner_approval_digest ~ '^[a-f0-9]{64}$'),
  workspace_id text NOT NULL, agent_id text NOT NULL, agent_channel_id text NOT NULL,
  paused_at timestamptz, changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  heartbeat_at timestamptz, conflict_at timestamptz,
  CHECK(mode<>'live' OR (paused_at IS NOT NULL AND paused_at<=changed_at)),
  CHECK(conflict_at IS NULL OR mode<>'live')
);
REVOKE ALL ON TABLE movil_collections_live.control FROM PUBLIC,movil_collections_live_worker,movil_collections_control_writer;
CREATE TABLE IF NOT EXISTS movil_collections_live.control_event(
  request_ref text PRIMARY KEY CHECK(request_ref~'^[A-Za-z0-9_-]{8,128}$'),
  request_digest text NOT NULL CHECK(request_digest~'^[a-f0-9]{64}$'),
  scope_ref text NOT NULL REFERENCES movil_collections_live.control(scope_ref),
  operation text NOT NULL CHECK(operation IN ('activate','drain','revoke')),
  next_revision text NOT NULL, mode text NOT NULL CHECK(mode IN ('live','draining','revoked')),
  proof_digest text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON TABLE movil_collections_live.control_event FROM PUBLIC,movil_collections_live_worker,movil_collections_control_writer;

CREATE OR REPLACE FUNCTION movil_collections_live.change_control(s text,request_ref text,request_digest text,op text,expected_revision text,next_revision text,approval_digest text,proof_ref text,proof_digest text,paused_at timestamptz,observed_at timestamptz)
RETURNS TABLE(result text,mode text,revision text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g record;old_event record;next_mode text;
BEGIN
 IF op NOT IN ('activate','drain','revoke') OR request_ref!~'^[A-Za-z0-9_-]{8,128}$' OR request_digest!~'^[a-f0-9]{64}$'
   OR next_revision!~'^[A-Za-z0-9_-]{8,128}$' OR next_revision=expected_revision OR approval_digest!~'^[a-f0-9]{64}$'
   OR proof_ref!~'^[A-Za-z0-9_-]{8,128}$' OR proof_digest!~'^[a-f0-9]{64}$'
   OR observed_at>clock_timestamp() OR observed_at<clock_timestamp()-interval '120 seconds' THEN RETURN; END IF;
 SELECT * INTO g FROM movil_collections_live.control c WHERE c.scope_ref=s FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO old_event FROM movil_collections_live.control_event e WHERE e.request_ref=change_control.request_ref;
 IF FOUND THEN
  IF old_event.scope_ref=s AND old_event.request_digest=change_control.request_digest THEN RETURN QUERY SELECT 'duplicate'::text,old_event.mode,old_event.next_revision; END IF;
  RETURN;
 END IF;
 IF g.owner_revision<>expected_revision OR g.owner_approval_digest<>approval_digest THEN RETURN; END IF;
 IF op='activate' THEN
  IF g.mode NOT IN ('shadow','revoked') OR paused_at IS NULL OR paused_at>observed_at OR paused_at<observed_at-interval '120 seconds'
   OR EXISTS(SELECT 1 FROM public."AttentionDaptaEvent" e WHERE e."workspaceId"=g.workspace_id AND e."agentId"=g.agent_id
     AND e."agentChannelId"=g.agent_channel_id AND e.event='new_message_sent' AND e.status='pending') THEN RETURN; END IF;
  next_mode:='live';
 ELSIF op='drain' THEN
  IF g.mode NOT IN ('live','draining') THEN RETURN; END IF;
  next_mode:='draining';
 ELSE
  IF g.mode<>'draining' OR EXISTS(SELECT 1 FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
   WHERE t.scope_ref=s AND o.status IN ('queued','sending','uncertain')) THEN RETURN; END IF;
  next_mode:='revoked';
 END IF;
 UPDATE movil_collections_live.control c SET mode=next_mode,owner_revision=next_revision,proof_ref=change_control.proof_ref,proof_digest=change_control.proof_digest,
  owner_approval_digest=approval_digest,paused_at=CASE WHEN op='activate' THEN change_control.paused_at ELSE c.paused_at END,
  changed_at=clock_timestamp(),heartbeat_at=NULL,conflict_at=CASE WHEN op='activate' THEN NULL ELSE c.conflict_at END WHERE c.scope_ref=s;
 UPDATE movil_collections_live.scope x SET revoked_at=clock_timestamp() WHERE x.scope_ref=s AND x.revoked_at IS NULL;
 INSERT INTO movil_collections_live.control_event(request_ref,request_digest,scope_ref,operation,next_revision,mode,proof_digest)
 VALUES(change_control.request_ref,change_control.request_digest,s,op,next_revision,next_mode,change_control.proof_digest);
 RETURN QUERY SELECT 'registered'::text,next_mode,next_revision;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.change_control(text,text,text,text,text,text,text,text,text,timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.change_control(text,text,text,text,text,text,text,text,text,timestamptz,timestamptz) TO movil_collections_control_writer;

CREATE OR REPLACE FUNCTION movil_collections_live.diana_conflict(s text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM movil_collections_live.control g JOIN public."AttentionDaptaEvent" e
   ON e."workspaceId"=g.workspace_id AND e."agentId"=g.agent_id AND e."agentChannelId"=g.agent_channel_id
   AND e."phoneNumberId"='1162059967000416' AND e."wabaId"='2148284059050848'
   WHERE g.scope_ref=s AND g.paused_at IS NOT NULL AND e.event='new_message_sent'
     AND e."messageAt">=g.paused_at AND e.status IN ('pending','complete','blocked')
     -- Business-initiated notices outside a post-cutover conversation do not
     -- represent a Diana response. A conversational collision is conservative.
     AND EXISTS(SELECT 1 FROM public."AttentionConversation" c
       WHERE c.id=e."conversationId" AND c."metaLastInboundAt">=g.paused_at AND c."metaLastInboundAt"<=e."messageAt"))
$$;
REVOKE ALL ON FUNCTION movil_collections_live.diana_conflict(text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION movil_collections_live.resident_admit(s text)
RETURNS TABLE(owner_revision text,proof_digest text) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE g record;
BEGIN
 SELECT * INTO g FROM movil_collections_live.control c WHERE c.scope_ref=s FOR UPDATE;
 IF NOT FOUND OR g.mode<>'live' OR g.paused_at IS NULL OR g.changed_at>clock_timestamp()-interval '15 seconds' THEN RETURN; END IF;
 IF movil_collections_live.diana_conflict(s) THEN
   UPDATE movil_collections_live.control SET mode='draining',conflict_at=clock_timestamp(),changed_at=clock_timestamp() WHERE scope_ref=s;
   UPDATE movil_collections_live.scope SET revoked_at=clock_timestamp() WHERE scope_ref=s AND revoked_at IS NULL;
   RETURN;
 END IF;
 -- Old Dapta events already in flight must settle before exclusive admission.
 IF EXISTS(SELECT 1 FROM public."AttentionDaptaEvent" e WHERE e."workspaceId"=g.workspace_id AND e."agentId"=g.agent_id
     AND e."agentChannelId"=g.agent_channel_id AND e.event='new_message_sent' AND e.status='pending') THEN RETURN; END IF;
 INSERT INTO movil_collections_live.scope(scope_ref,sender,phone_number_id,waba_id,owner_revision,proof_ref,proof_digest,paused_at,observed_at,valid_until)
 VALUES(s,'+573124085562','1162059967000416','2148284059050848',g.owner_revision,g.proof_ref,g.proof_digest,g.paused_at,clock_timestamp(),clock_timestamp()+interval '90 seconds')
 ON CONFLICT(scope_ref) DO UPDATE SET owner_revision=EXCLUDED.owner_revision,proof_ref=EXCLUDED.proof_ref,proof_digest=EXCLUDED.proof_digest,
 paused_at=EXCLUDED.paused_at,observed_at=EXCLUDED.observed_at,valid_until=EXCLUDED.valid_until,revoked_at=NULL;
 UPDATE movil_collections_live.control SET heartbeat_at=clock_timestamp() WHERE scope_ref=s;
 RETURN QUERY SELECT g.owner_revision,g.proof_digest;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.resident_admit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.resident_admit(text) TO movil_collections_live_worker;

CREATE OR REPLACE FUNCTION movil_collections_live.service_state(s text)
RETURNS TABLE(mode text,owner_revision text,proof_digest text,heartbeat_at timestamptz,conflict boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT g.mode,g.owner_revision,g.proof_digest,g.heartbeat_at,(g.conflict_at IS NOT NULL OR movil_collections_live.diana_conflict(s))
 FROM movil_collections_live.control g WHERE g.scope_ref=s
$$;
REVOKE ALL ON FUNCTION movil_collections_live.service_state(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.service_state(text) TO movil_collections_live_worker;
-- Ordinary human rows retain their existing FK and are never updated. Only
-- explicit machine-owned rows can omit a nominal userId.
ALTER TABLE public."AttentionMetaOutbox" ALTER COLUMN "userId" DROP NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_catalog.pg_constraint WHERE conrelid='public."AttentionMetaOutbox"'::regclass AND conname='AttentionMetaOutbox_movil_actor') THEN
    ALTER TABLE public."AttentionMetaOutbox" ADD CONSTRAINT "AttentionMetaOutbox_movil_actor"
      CHECK(("userId" IS NOT NULL AND "actorKey"<>'SYSTEM_MOVIL') OR
      ("userId" IS NULL AND "actorKey"='SYSTEM_MOVIL' AND "authorName"='Sara · MOVIL AI' AND template IS NULL));
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS movil_collections_live.turn(
  inbound_id uuid PRIMARY KEY REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES public."AttentionConversation"(id) ON DELETE RESTRICT,
  scope_ref text NOT NULL REFERENCES movil_collections_live.scope(scope_ref), owner_revision text NOT NULL,
  proof_digest text NOT NULL, claim_ref text NOT NULL UNIQUE CHECK(claim_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  action_digest text NOT NULL CHECK(action_digest ~ '^[a-f0-9]{64}$'),
  action_kind text NOT NULL CHECK(action_kind IN ('greeting','thanks','clarification','request-document','payment-help','balance','document','handoff')),
  source_digest text CHECK(source_digest IS NULL OR source_digest~'^[a-f0-9]{64}$'),
  document_digest text CHECK(document_digest IS NULL OR document_digest~'^[a-f0-9]{64}$'),
  CHECK(action_kind NOT IN ('balance','document') OR source_digest IS NOT NULL),
  CHECK((action_kind='document')=(document_digest IS NOT NULL)),
  expected_version integer NOT NULL, outbox_id uuid NOT NULL UNIQUE REFERENCES public."AttentionMetaOutbox"(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE movil_collections_live.turn FROM PUBLIC,movil_collections_live_worker;

CREATE OR REPLACE FUNCTION movil_collections_live.authorized(s text,rev text,proof text)
RETURNS SETOF movil_collections_live.scope LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT x.* FROM movil_collections_live.scope x WHERE x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof
 AND x.revoked_at IS NULL AND x.observed_at<=clock_timestamp() AND x.valid_until>clock_timestamp()
 AND EXISTS(SELECT 1 FROM movil_collections_live.control c WHERE c.scope_ref=s AND c.mode='live' AND c.owner_revision=rev AND c.proof_digest=proof AND c.conflict_at IS NULL)
 AND NOT movil_collections_live.diana_conflict(s)
$$;
REVOKE ALL ON FUNCTION movil_collections_live.authorized(text,text,text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION movil_collections_live.support_intent(raw text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH normalized AS (SELECT trim(regexp_replace(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'),'[[:space:]]+',' ','g')) AS message,trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:space:]]+',' ','g')) AS native_label)
 SELECT CASE WHEN message~'^(consultar|consulta|quiero consultar|quisiera consultar|necesito consultar|quiero saber|necesito saber|dime|cuanto debo|mi) (mi )?(credito|saldo|cuota|cuotas|saldo de mi credito|estado de mi credito)$' THEN 'balance'
 WHEN message~'^(mi |quiero |necesito |enviame |me puedes enviar |puedes enviarme |mandame |solicito )?(el |mi |un )?(ultimo )?(recibo|recibo de pago|comprobante|comprobante de pago)( del ultimo pago)?$' THEN 'receipt'
 WHEN message~'^(mi |quiero |necesito |enviame |me puedes enviar |puedes enviarme |mandame |solicito )?(el |mi |un )?(paz y salvo)$' THEN 'paz-y-salvo'
 ELSE NULL END FROM normalized
$$;
REVOKE ALL ON FUNCTION movil_collections_live.support_intent(text) FROM PUBLIC;
CREATE OR REPLACE FUNCTION movil_collections_live.policy(raw text,attachment jsonb)
RETURNS TABLE(action_kind text,reply_text text) LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH normalized AS (SELECT trim(regexp_replace(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'),'[[:space:]]+',' ','g')) AS message,trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:space:]]+',' ','g')) AS native_label)
 SELECT CASE WHEN attachment IS NOT NULL AND attachment<>'null'::jsonb THEN 'handoff'
   WHEN native_label='ya realice el pago' OR message='no enviar mensajes' THEN 'native'
   WHEN message IN ('hola','buenas','buenos dias','buenas tardes','buenas noches','que tal') THEN 'greeting'
   WHEN message IN ('gracias','muchas gracias','mil gracias') THEN 'thanks'
   WHEN message IN ('necesito ayuda','me puedes ayudar','me ayudas','tengo una duda','una pregunta') THEN 'clarification'
   WHEN movil_collections_live.support_intent(raw) IS NOT NULL THEN 'request-document'
   WHEN message IN ('como pago','donde pago','como pagar','donde puedo pagar','quiero pagar','medios de pago','link de pago') THEN 'payment-help'
   WHEN message~'^[0-9]{5,15}$' THEN 'balance'
   ELSE 'handoff' END,
 CASE WHEN attachment IS NOT NULL AND attachment<>'null'::jsonb THEN 'Recibí tu mensaje. Voy a solicitar que un asesor revise tu caso.'
   WHEN native_label='ya realice el pago' OR message='no enviar mensajes' THEN ''
   WHEN message='buenos dias' THEN '¡Buenos días! Cuéntame, ¿qué necesitas revisar de tu crédito?'
   WHEN message='buenas tardes' THEN '¡Buenas tardes! Cuéntame, ¿qué necesitas revisar de tu crédito?'
   WHEN message='buenas noches' THEN '¡Buenas noches! Cuéntame, ¿qué necesitas revisar de tu crédito?'
   WHEN message IN ('hola','buenas','que tal') THEN '¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?'
   WHEN message IN ('gracias','muchas gracias','mil gracias') THEN '¡Con gusto! Aquí estamos para ayudarte.'
   WHEN message IN ('necesito ayuda','me puedes ayudar','me ayudas','tengo una duda','una pregunta') THEN 'Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'
   WHEN movil_collections_live.support_intent(raw) IS NOT NULL THEN 'Claro, compárteme tu número de cédula para revisar tu crédito.'
   WHEN message IN ('como pago','donde pago','como pagar','donde puedo pagar','quiero pagar','medios de pago','link de pago') THEN 'Puedes consultar y pagar tu crédito desde la APP FINSER PAY en https://finserpay.com/clientes. Si tienes dudas, dime y te ayudo.'
   WHEN message~'^[0-9]{5,15}$' THEN ''
   ELSE 'Quiero ayudarte con esto. Voy a solicitar que un asesor revise tu mensaje.' END
 FROM normalized
$$;
REVOKE ALL ON FUNCTION movil_collections_live.policy(text,jsonb) FROM PUBLIC;

-- Scoped, latest signed Meta inbound only, no raw text/documents on output.
-- The native receipt and opt-out turns stay with FINSER. Existing human and
-- automation messages, queued/unknown sends, closed and assigned chats win.
CREATE OR REPLACE FUNCTION movil_collections_live.candidate(s text,rev text,proof text,inbound uuid,except_outbox uuid DEFAULT NULL)
RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version int,inbound_at timestamptz,contact_key text,inbound_wamid text,action_kind text,reply_text text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT m.id,c.id,c.version,m."sentAt",b."contactId",m."metaWamid",policy.action_kind,
 CASE WHEN policy.action_kind='greeting' AND NOT EXISTS(SELECT FROM public."AttentionMessage" prior WHERE prior."conversationId"=c.id AND prior.direction='outbound' AND prior.author='Sara · MOVIL AI')
 THEN replace(policy.reply_text,'Cuéntame','Soy Sara, del equipo de FINSER PAY. Cuéntame') ELSE policy.reply_text END
 FROM movil_collections_live.authorized(s,rev,proof) a
 JOIN public."AttentionMessage" m ON m.id=inbound AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
 JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged"
 JOIN LATERAL (SELECT min(x."contactId") AS "contactId" FROM public."AttentionMetaBinding" x
   WHERE x."conversationId"=c.id AND x."phoneNumberId"=a.phone_number_id AND x."wabaId"=a.waba_id HAVING count(*)=1) b ON true
 CROSS JOIN LATERAL movil_collections_live.policy(m.text,m.attachment) policy
 WHERE m."metaWamid" ~ '^wamid\.[A-Za-z0-9_+/=.-]+$' AND length(m."metaWamid")<=506
 AND m."sentAt">=a.paused_at AND m."sentAt"<=clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
 AND c."metaLastInboundAt"=m."sentAt" AND c.status<>'closed' AND c.mode IN ('unknown','ai')
 AND c."assigneeKey" IS NULL AND c."assigneeUserId" IS NULL AND c."assigneeSellerId" IS NULL
 AND policy.action_kind<>'native'
 AND NOT EXISTS(SELECT 1 FROM public."AttentionMessage" n WHERE n."conversationId"=c.id AND
   ((n.direction='inbound' AND (n."sentAt",n.id)>(m."sentAt",m.id)) OR (n.direction='outbound' AND n."sentAt">=m."sentAt")))
 AND NOT EXISTS(SELECT 1 FROM public."AttentionMetaOutbox" o WHERE o."conversationId"=c.id
   AND o.status IN ('queued','sending','uncertain') AND (except_outbox IS NULL OR o.id<>except_outbox))
 AND NOT EXISTS(SELECT 1 FROM public."AttentionPaymentReceiptJob" j WHERE j."conversationId"=c.id
   AND j."phoneNumberId"=a.phone_number_id AND (j."inboundWamid"=m."metaWamid" OR j.status IN ('PENDING','PROCESSING','UNKNOWN')))
 AND NOT EXISTS(SELECT 1 FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=c.id AND o.status IN ('queued','sending','uncertain'))
$$;
REVOKE ALL ON FUNCTION movil_collections_live.candidate(text,text,text,uuid,uuid) FROM PUBLIC;

-- Feed uses source metadata only. The private inbound UUID is mapped by the
-- service to opaque refs before any external response. No arbitrary message.
CREATE OR REPLACE FUNCTION movil_collections_live.observe(s text,rev text,proof text)
RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version int,inbound_at timestamptz,action_kind text,reply_text text,proof_ref text,observed_at timestamptz,valid_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT x.inbound_id,x.conversation_id,x.conversation_version,x.inbound_at,x.action_kind,x.reply_text,a.proof_ref,a.observed_at,a.valid_until
 FROM movil_collections_live.authorized(s,rev,proof) a
 JOIN public."AttentionConversation" c ON c.channel='whatsapp' AND c."metaManaged" AND c."metaLastInboundAt">=a.paused_at
 JOIN LATERAL (SELECT m.id FROM public."AttentionMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound' ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) latest ON true
 CROSS JOIN LATERAL movil_collections_live.candidate(s,rev,proof,latest.id,NULL) x
 WHERE NOT EXISTS(SELECT FROM movil_collections_live.turn t WHERE t.inbound_id=x.inbound_id)
 ORDER BY x.inbound_at,x.inbound_id LIMIT 20
$$;
REVOKE ALL ON FUNCTION movil_collections_live.observe(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.observe(text,text,text) TO movil_collections_live_worker;

CREATE OR REPLACE FUNCTION movil_collections_live.reserve(
 s text,rev text,proof text,inbound uuid,expected_version int,claim text,action_digest text,expected_kind text,expected_reply text,expected_source_digest text DEFAULT NULL,expected_document_digest text DEFAULT NULL
) RETURNS TABLE(result text,outbox_id uuid,lease_token uuid,contact_key text,inbound_at timestamptz,inbound_wamid text,reply_text text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE row record; loc uuid; previous record; oid uuid; lease uuid; intent text;
BEGIN
 IF NOT EXISTS(SELECT FROM movil_collections_live.authorized(s,rev,proof))
    OR claim !~ '^[A-Za-z0-9_-]{8,128}$' OR action_digest !~ '^[a-f0-9]{64}$' THEN RETURN; END IF;
 SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=inbound;
 IF loc IS NULL THEN RETURN; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
 SELECT t.*,o.status AS outbox_status INTO previous FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id WHERE t.inbound_id=inbound;
 IF FOUND THEN
   IF previous.scope_ref=s AND previous.owner_revision=rev AND previous.proof_digest=proof AND previous.claim_ref=claim AND previous.action_digest=action_digest
   THEN RETURN QUERY SELECT 'duplicate'::text,previous.outbox_id,NULL::uuid,NULL::text,NULL::timestamptz,NULL::text,NULL::text; END IF;
   RETURN;
 END IF;
 SELECT * INTO row FROM movil_collections_live.candidate(s,rev,proof,inbound,NULL);
 IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;
 IF row.action_kind='balance' AND expected_kind='handoff' THEN
   IF expected_source_digest IS DISTINCT FROM movil_collections_identity.source_digest(s,rev,proof,inbound)
     OR expected_reply NOT IN ('No logré confirmar tu crédito. Voy a solicitar que un asesor te ayude a revisarlo.','Voy a solicitar que un asesor revise tu documento y te ayude.') THEN RETURN; END IF;
 ELSIF row.action_kind<>expected_kind AND NOT (row.action_kind='balance' AND expected_kind='document') THEN RETURN;
 END IF;
 IF expected_kind='balance' OR expected_kind='document' THEN
   IF expected_source_digest IS NULL OR expected_source_digest IS DISTINCT FROM movil_collections_identity.source_digest(s,rev,proof,inbound)
     OR length(expected_reply)<8 OR length(expected_reply)>2000 THEN RETURN; END IF;
   intent:=movil_collections_identity.read_bundle(s,rev,proof,inbound)->>'intent';
   IF expected_kind='balance' AND intent IS DISTINCT FROM 'balance' THEN RETURN; END IF;
   IF expected_kind='document' AND (expected_document_digest IS NULL OR expected_document_digest !~ '^[a-f0-9]{64}$'
     OR NOT ((intent='receipt' AND expected_reply='Comprobante del pago registrado en FINSER PAY.') OR
       (intent='paz-y-salvo' AND expected_reply='Tu certificado de paz y salvo emitido por FINSER PAY.'))) THEN RETURN; END IF;
 ELSIF row.action_kind='balance' AND expected_kind='handoff' THEN NULL;
 ELSIF expected_source_digest IS NOT NULL OR row.reply_text<>expected_reply THEN RETURN; END IF;
 IF expected_kind<>'document' AND expected_document_digest IS NOT NULL THEN RETURN; END IF;
 oid:=gen_random_uuid();lease:=gen_random_uuid();
 INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","userId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"leaseToken","leaseUntil",attempts)
 VALUES(oid,loc,NULL,'SYSTEM_MOVIL','Sara · MOVIL AI',gen_random_uuid(),action_digest,expected_version,'1162059967000416','2148284059050848',row.contact_key,expected_reply,'queued',lease,clock_timestamp()+interval '2 minutes',1);
 INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,source_digest,document_digest,expected_version,outbox_id)
 VALUES(inbound,loc,s,rev,proof,claim,action_digest,expected_kind,expected_source_digest,expected_document_digest,expected_version,oid);
 RETURN QUERY SELECT 'reserved'::text,oid,lease,row.contact_key,row.inbound_at,row.inbound_wamid,expected_reply;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.reserve(text,text,text,uuid,int,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.reserve(text,text,text,uuid,int,text,text,text,text,text,text) TO movil_collections_live_worker;

CREATE OR REPLACE FUNCTION movil_collections_live.attach_document(s text,rev text,proof text,oid uuid,lease uuid,doc_digest text,media text,filename text,bytes_count integer,bytes_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t record;o record;
BEGIN
 SELECT * INTO t FROM movil_collections_live.turn x WHERE x.outbox_id=oid AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
 IF NOT FOUND OR t.action_kind<>'document' OR t.document_digest<>doc_digest OR media !~ '^[0-9]{5,40}$' OR filename !~ '^[A-Za-z0-9_.-]{1,160}\.pdf$'
   OR bytes_count<1 OR bytes_count>10485760 OR bytes_digest !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=t.conversation_id FOR UPDATE;
 SELECT * INTO o FROM public."AttentionMetaOutbox" x WHERE x.id=oid FOR UPDATE;
 IF NOT FOUND OR o."actorKey"<>'SYSTEM_MOVIL' OR o."leaseToken" IS DISTINCT FROM lease OR o."leaseUntil"<=clock_timestamp() OR o.status<>'queued' OR o.attachment IS NOT NULL
 OR t.source_digest IS DISTINCT FROM movil_collections_identity.source_digest(s,rev,proof,t.inbound_id,oid) THEN RETURN false; END IF;
 UPDATE public."AttentionMetaOutbox" SET "uploadedMediaId"=media,
 attachment=jsonb_build_object('kind','document','mimeType','application/pdf','fileName',filename,'size',bytes_count,'sha256',bytes_digest,'mediaId',media),"updatedAt"=clock_timestamp() WHERE id=oid;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.attach_document(text,text,text,uuid,uuid,text,text,text,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.attach_document(text,text,text,uuid,uuid,text,text,text,integer,text) TO movil_collections_live_worker;

-- Final admission happens in the official Meta adapter's beforeSend callback.
CREATE OR REPLACE FUNCTION movil_collections_live.start_send(s text,rev text,proof text,oid uuid,lease uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t record; o record; current_row record;
BEGIN
 SELECT * INTO t FROM movil_collections_live.turn x WHERE x.outbox_id=oid AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=t.conversation_id FOR UPDATE;
 SELECT * INTO o FROM public."AttentionMetaOutbox" b WHERE b.id=oid FOR UPDATE;
 IF NOT FOUND OR o."actorKey"<>'SYSTEM_MOVIL' OR o."userId" IS NOT NULL OR o."leaseToken" IS DISTINCT FROM lease OR o."leaseUntil"<=clock_timestamp() OR o.status<>'queued' OR o."sendStartedAt" IS NOT NULL THEN RETURN false; END IF;
 SELECT * INTO current_row FROM movil_collections_live.candidate(s,rev,proof,t.inbound_id,oid);
 IF NOT FOUND OR current_row.conversation_version<>t.expected_version OR current_row.contact_key<>o."contactId" THEN RETURN false; END IF;
 IF current_row.action_kind='balance' AND t.action_kind='handoff' THEN
   IF t.source_digest IS DISTINCT FROM movil_collections_identity.source_digest(s,rev,proof,t.inbound_id,oid) OR o.text NOT IN ('No logré confirmar tu crédito. Voy a solicitar que un asesor te ayude a revisarlo.','Voy a solicitar que un asesor revise tu documento y te ayude.') THEN RETURN false; END IF;
 ELSIF current_row.action_kind<>t.action_kind AND NOT(current_row.action_kind='balance' AND t.action_kind='document') THEN RETURN false;
 END IF;
 IF t.action_kind IN ('balance','document') THEN
   IF t.source_digest IS NULL OR t.source_digest IS DISTINCT FROM movil_collections_identity.source_digest(s,rev,proof,t.inbound_id,oid) THEN RETURN false; END IF;
   IF t.action_kind='document' AND (o.attachment IS NULL OR o."uploadedMediaId" IS NULL OR o.attachment->>'mimeType'<>'application/pdf') THEN RETURN false; END IF;
 ELSIF current_row.action_kind='balance' AND t.action_kind='handoff' THEN NULL;
 ELSIF current_row.reply_text<>o.text THEN RETURN false; END IF;
 UPDATE public."AttentionMetaOutbox" SET status='sending',"sendStartedAt"=clock_timestamp(),"updatedAt"=clock_timestamp() WHERE id=oid;
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.start_send(text,text,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.start_send(text,text,text,uuid,uuid) TO movil_collections_live_worker;

-- Retain provider acceptance as native outbox/message evidence. No retry after
-- an ambiguous send. A webhook may have already materialized this exact wamid.
CREATE OR REPLACE FUNCTION movil_collections_live.finish_send(
 s text,rev text,proof text,oid uuid,lease uuid,provider_id text,uncertain boolean
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE t record; o record; message_key uuid; handoff boolean;
BEGIN
 SELECT * INTO t FROM movil_collections_live.turn x WHERE x.outbox_id=oid AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
 IF NOT FOUND THEN RETURN 'blocked'; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=t.conversation_id FOR UPDATE;
 SELECT * INTO o FROM public."AttentionMetaOutbox" b WHERE b.id=oid FOR UPDATE;
 IF NOT FOUND OR o."actorKey"<>'SYSTEM_MOVIL' OR o."userId" IS NOT NULL THEN RETURN 'blocked'; END IF;
 IF o."messageId" IS NOT NULL AND o.wamid IS NOT NULL THEN
   IF provider_id IS NOT NULL AND provider_id<>o.wamid THEN RETURN 'blocked'; END IF;
   IF t.action_kind='handoff' AND o.status IN ('accepted','sent','delivered','read') THEN
     UPDATE public."AttentionConversation" SET mode='human_requested',"updatedAt"=clock_timestamp(),version=version+1
     WHERE id=t.conversation_id AND mode IN ('unknown','ai') AND status<>'closed'
       AND "assigneeKey" IS NULL AND "assigneeUserId" IS NULL AND "assigneeSellerId" IS NULL;
   END IF;
   RETURN o.status;
 END IF;
 IF o."leaseToken" IS DISTINCT FROM lease THEN RETURN 'blocked'; END IF;
 IF provider_id IS NULL THEN
   UPDATE public."AttentionMetaOutbox" SET status=CASE WHEN uncertain OR "sendStartedAt" IS NOT NULL THEN 'uncertain' ELSE 'failed' END,
    "errorCode"=CASE WHEN uncertain OR "sendStartedAt" IS NOT NULL THEN 'ACK_PENDING' ELSE 'PRECONDITION_FAILED' END,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=clock_timestamp() WHERE id=oid;
   RETURN CASE WHEN uncertain OR o."sendStartedAt" IS NOT NULL THEN 'uncertain' ELSE 'failed' END;
 END IF;
 IF provider_id !~ '^wamid\.[A-Za-z0-9_+/=.-]+$' OR length(provider_id)>506 OR o."sendStartedAt" IS NULL OR o.status NOT IN ('sending','uncertain') THEN RETURN 'blocked'; END IF;
 message_key:=gen_random_uuid();
 INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus",attachment)
 VALUES(message_key,t.conversation_id,'meta:'||provider_id,'outbound',o.text,o."sendStartedAt",o."authorName",provider_id,o."phoneNumberId",'accepted',o.attachment);
 UPDATE public."AttentionMetaOutbox" SET "messageId"=message_key,wamid=provider_id,status='accepted',
   "acceptedAt"=clock_timestamp(),"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=clock_timestamp() WHERE id=oid;
 UPDATE public."AttentionConversation" SET "lastContactAt"=greatest("lastContactAt",o."sendStartedAt"),"updatedAt"=clock_timestamp(),
   version=version+1,mode=CASE WHEN t.action_kind='handoff' AND mode IN ('unknown','ai') AND status<>'closed'
     AND "assigneeKey" IS NULL AND "assigneeUserId" IS NULL AND "assigneeSellerId" IS NULL THEN 'human_requested' ELSE mode END
 WHERE id=t.conversation_id;
 RETURN 'accepted';
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.finish_send(text,text,text,uuid,uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.finish_send(text,text,text,uuid,uuid,text,boolean) TO movil_collections_live_worker;

-- Native webhook may confirm first (including after a POST timeout). Only a
-- genuine materialized outbound belonging to a retained MOVIL handoff may
-- move an unassigned AI conversation into the existing human review queue.
CREATE OR REPLACE FUNCTION movil_collections_live.reconcile_handoff()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW."actorKey"='SYSTEM_MOVIL' AND NEW."userId" IS NULL AND NEW."messageId" IS NOT NULL
   AND NEW.wamid IS NOT NULL AND NEW.status IN ('accepted','sent','delivered','read') AND OLD."messageId" IS NULL
   AND EXISTS(SELECT 1 FROM movil_collections_live.turn t WHERE t.outbox_id=NEW.id AND t.action_kind='handoff' AND t.conversation_id=NEW."conversationId")
 THEN
   UPDATE public."AttentionConversation" SET mode='human_requested',version=version+1,"updatedAt"=clock_timestamp()
   WHERE id=NEW."conversationId" AND mode IN ('unknown','ai') AND status<>'closed'
     AND "assigneeKey" IS NULL AND "assigneeUserId" IS NULL AND "assigneeSellerId" IS NULL;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION movil_collections_live.reconcile_handoff() FROM PUBLIC;
DROP TRIGGER IF EXISTS "AttentionMetaOutbox_movil_handoff" ON public."AttentionMetaOutbox";
CREATE TRIGGER "AttentionMetaOutbox_movil_handoff"
AFTER UPDATE OF status,"messageId" ON public."AttentionMetaOutbox"
FOR EACH ROW WHEN (NEW."actorKey"='SYSTEM_MOVIL') EXECUTE FUNCTION movil_collections_live.reconcile_handoff();

-- Correlated readback after an uncertain attempt. No resend. No provider
-- identifier, message body or customer data is returned outside FINSER.
CREATE OR REPLACE FUNCTION movil_collections_live.read_receipt(s text,rev text,proof text,claim text,digest text)
RETURNS TABLE(inbound_id uuid,conversation_id uuid,outbox_id uuid,expected_version int,received_at timestamptz,action_kind text,status text,occurred_at timestamptz,human_queued boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT t.inbound_id,t.conversation_id,t.outbox_id,t.expected_version,m."sentAt",t.action_kind,o.status,
   coalesce(o."deliveryAt",o."acceptedAt",o."sendStartedAt",o."updatedAt"),
   t.action_kind='handoff' AND c.mode='human_requested'
 FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
 JOIN public."AttentionMessage" m ON m.id=t.inbound_id JOIN public."AttentionConversation" c ON c.id=t.conversation_id
 WHERE t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.claim_ref=claim AND t.action_digest=digest
   AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL
$$;
REVOKE ALL ON FUNCTION movil_collections_live.read_receipt(text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.read_receipt(text,text,text,text,text) TO movil_collections_live_worker;

CREATE OR REPLACE FUNCTION movil_collections_live.service_counts(s text)
RETURNS TABLE(observed_turns int,accepted int,delivered int,read int,failed int,ambiguous int,human_queued int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT count(*)::int,count(*) FILTER(WHERE o.status IN ('accepted','sent'))::int,
   count(*) FILTER(WHERE o.status='delivered')::int,count(*) FILTER(WHERE o.status='read')::int,
   count(*) FILTER(WHERE o.status='failed')::int,count(*) FILTER(WHERE o.status IN ('sending','uncertain','queued'))::int,
   count(*) FILTER(WHERE t.action_kind='handoff' AND c.mode='human_requested')::int
 FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
 JOIN public."AttentionConversation" c ON c.id=t.conversation_id WHERE t.scope_ref=s AND o."actorKey"='SYSTEM_MOVIL'
$$;
REVOKE ALL ON FUNCTION movil_collections_live.service_counts(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_live.service_counts(text) TO movil_collections_live_worker;
COMMIT;
