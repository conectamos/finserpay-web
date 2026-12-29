-- Owner-test schema confined to the approved recipient and an explicit native consent.
-- Installation runs inside the verified owner transaction.
CREATE SCHEMA IF NOT EXISTS movil_audio;
REVOKE ALL ON SCHEMA movil_audio FROM PUBLIC,movil_collections_live_worker;

-- Only a reviewed administrative operation may enable a scope and record
-- conversation-specific processing consent. The worker cannot write either.
CREATE TABLE movil_audio.gate(
  scope_ref text PRIMARY KEY REFERENCES movil_collections_live.control(scope_ref),
  owner_revision text NOT NULL CHECK(owner_revision ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
  policy_digest text NOT NULL CHECK(policy_digest ~ '^[a-f0-9]{64}$'),
  recipient_key text NOT NULL CHECK(recipient_key ~ '^573[0-9]{9}$'),
  approved boolean NOT NULL DEFAULT false,
  approved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK(approved_at<expires_at AND expires_at<=approved_at+interval '24 hours')
);
CREATE TABLE movil_audio.consent(
  grant_ref text PRIMARY KEY CHECK(grant_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  scope_ref text NOT NULL REFERENCES movil_audio.gate(scope_ref),
  conversation_id uuid NOT NULL REFERENCES public."AttentionConversation"(id) ON DELETE RESTRICT,
  native_inbound_id uuid NOT NULL UNIQUE REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  native_wamid text NOT NULL,
  owner_revision text NOT NULL CHECK(owner_revision ~ '^[A-Za-z0-9_-]{8,128}$'),
  proof_digest text NOT NULL CHECK(proof_digest ~ '^[a-f0-9]{64}$'),
  policy_digest text NOT NULL CHECK(policy_digest ~ '^[a-f0-9]{64}$'),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE(scope_ref,conversation_id,granted_at),
  CHECK(granted_at<expires_at AND expires_at<=granted_at+interval '20 minutes'),
  CHECK(revoked_at IS NULL OR revoked_at>=granted_at)
);
CREATE TABLE movil_audio.job(
  inbound_id uuid PRIMARY KEY REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES public."AttentionConversation"(id) ON DELETE RESTRICT,
  scope_ref text NOT NULL REFERENCES movil_audio.gate(scope_ref),
  owner_revision text NOT NULL,
  proof_digest text NOT NULL,
  grant_ref text NOT NULL REFERENCES movil_audio.consent(grant_ref),
  phone_number_id text NOT NULL,
  waba_id text NOT NULL,
  native_wamid text NOT NULL,
  media_id text NOT NULL,
  mime_type text NOT NULL,
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','ready','rejected')),
  lease_token uuid,
  lease_until timestamptz,
  action_kind text CHECK(action_kind IN ('sales','greeting','thanks','payment-help','clarification')),
  reply_text text CHECK(reply_text IS NULL OR length(reply_text) BETWEEN 1 AND 1024),
  confidence numeric CHECK(confidence IS NULL OR confidence BETWEEN .80 AND 1),
  duration_ms integer CHECK(duration_ms IS NULL OR duration_ms BETWEEN 1 AND 30000),
  byte_count integer CHECK(byte_count IS NULL OR byte_count BETWEEN 1 AND 4194304),
  failure_code text CHECK(failure_code IN ('timeout','integrity','duration','size','confidence','format','stop','possible-stop','sensitive','provider-unavailable','no-transcript')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz,
  UNIQUE(phone_number_id,native_wamid), UNIQUE(scope_ref),
  CHECK((status='queued')=(lease_token IS NULL)),
  CHECK((lease_token IS NULL)=(lease_until IS NULL)),
  CHECK((status IN ('ready','rejected'))=(finished_at IS NOT NULL)),
  CHECK((status='ready')=(action_kind IS NOT NULL AND reply_text IS NOT NULL AND confidence IS NOT NULL AND duration_ms IS NOT NULL AND byte_count IS NOT NULL)),
  CHECK(status='ready' OR (action_kind IS NULL AND reply_text IS NULL AND confidence IS NULL AND duration_ms IS NULL AND byte_count IS NULL)),
  CHECK((status='rejected')=(failure_code IS NOT NULL))
);
REVOKE ALL ON ALL TABLES IN SCHEMA movil_audio FROM PUBLIC,movil_collections_live_worker;

-- The existing native candidate is the authoritative source of latest
-- message, line, owner, binding, human handover and competing outbox checks.
-- This private helper intentionally exposes no contact to a transcription
-- service. A changed grant, media descriptor or stale message cannot resume.
CREATE FUNCTION movil_audio.native_candidate(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version integer,inbound_at timestamptz,contact_key text,inbound_wamid text,action_kind text,reply_text text)
LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog AS $audio$
  SELECT * FROM movil_collections_live.candidate(s,rev,proof,inbound,except_outbox)
$audio$;

-- The owner's pin never comes from the runtime role or customer text. The
-- immediately preceding native inbound must be the exact consent statement.
CREATE FUNCTION movil_audio.marker(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS TABLE(marker_id uuid,marker_wamid text,marker_at timestamptz,consent_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT prior.id,prior."metaWamid",prior."sentAt",least(g.expires_at,prior."sentAt"+interval '20 minutes')
  FROM movil_audio.native_candidate(s,rev,proof,inbound,except_outbox) n
  JOIN movil_audio.gate g ON g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof
    AND g.recipient_key=n.contact_key AND g.approved AND g.approved_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
  JOIN public."AttentionMessage" m ON m.id=n.inbound_id AND m.direction='inbound' AND m.text=''
    AND m."externalId"='meta:'||m."metaWamid" AND m.attachment->>'kind'='audio'
  CROSS JOIN LATERAL (
    SELECT p.* FROM public."AttentionMessage" p WHERE p."conversationId"=n.conversation_id AND p.direction='inbound'
      AND (p."sentAt",p.id)<(m."sentAt",m.id) ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
  ) prior
  WHERE current_setting('finser.movil_audio_mode',true)='owner-test-v1' AND n.action_kind='handoff'
    AND prior.text='AUTORIZO PRUEBA DE AUDIO MOVIL AI' AND (prior.attachment IS NULL OR prior.attachment='null'::jsonb)
    AND prior."metaPhoneNumberId"=m."metaPhoneNumberId" AND prior."externalId"='meta:'||prior."metaWamid"
    AND prior."metaWamid"~'^wamid\.[A-Za-z0-9_+/=.-]+$' AND length(prior."metaWamid")<=506 AND prior."sentAt">=g.approved_at
    AND prior."sentAt"<m."sentAt" AND prior."sentAt"+interval '20 minutes'>clock_timestamp()
$audio$;

CREATE FUNCTION movil_audio.source_for_route(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS TABLE(conversation_id uuid,grant_ref text,phone_number_id text,waba_id text,native_wamid text,
  media_id text,mime_type text,source_sha256 text,consent_until timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
BEGIN
  IF current_setting('finser.movil_audio_mode',true) IS DISTINCT FROM 'owner-test-v1' THEN RETURN; END IF;
  IF NOT EXISTS(SELECT FROM movil_audio.gate g WHERE g.scope_ref=s AND g.owner_revision=rev
    AND g.proof_digest=proof AND g.approved AND g.approved_at<=clock_timestamp() AND g.expires_at>clock_timestamp())
  THEN RETURN; END IF;
  RETURN QUERY WITH native AS MATERIALIZED (
    SELECT n.* FROM movil_audio.native_candidate(s,rev,proof,inbound,except_outbox) n WHERE n.action_kind='handoff'
  )
  SELECT n.conversation_id,consent_row.grant_ref,a.phone_number_id,a.waba_id,m."metaWamid",
         m.attachment->>'mediaId',m.attachment->>'mimeType',
         CASE WHEN m.attachment->>'sha256' ~ '^[A-Fa-f0-9]{64}$' THEN lower(m.attachment->>'sha256')
              ELSE encode(decode(m.attachment->>'sha256','base64'),'hex') END,
         least(g.expires_at,consent_row.expires_at)
  FROM native n JOIN public."AttentionMessage" m ON m.id=n.inbound_id AND m.id=inbound AND m.direction='inbound'
  JOIN movil_collections_live.scope a ON a.scope_ref=s AND a.owner_revision=rev AND a.proof_digest=proof
  JOIN movil_audio.gate g ON g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof AND g.recipient_key=n.contact_key
  CROSS JOIN LATERAL movil_audio.marker(s,rev,proof,inbound,except_outbox) marker
  CROSS JOIN LATERAL (
    SELECT c.* FROM movil_audio.consent c WHERE c.scope_ref=s AND c.conversation_id=n.conversation_id
    ORDER BY c.granted_at DESC,c.grant_ref DESC LIMIT 1
  ) consent_row
  WHERE a.phone_number_id='1162059967000416' AND a.waba_id='2148284059050848'
    AND m."metaPhoneNumberId"=a.phone_number_id AND m."externalId"='meta:'||m."metaWamid"
    AND m.text='' AND m.attachment->>'kind'='audio' AND m.attachment->>'mediaId' ~ '^[0-9]{5,30}$'
    AND m.attachment->>'mimeType'='audio/ogg'
    AND m.attachment->>'sha256' ~ '^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
    AND consent_row.owner_revision=rev AND consent_row.proof_digest=proof AND consent_row.native_inbound_id=marker.marker_id AND consent_row.native_wamid=marker.marker_wamid
    AND consent_row.policy_digest=g.policy_digest AND consent_row.granted_at<=clock_timestamp()
    AND consent_row.expires_at>clock_timestamp() AND consent_row.revoked_at IS NULL;
END $audio$;

CREATE FUNCTION movil_audio.source(s text,rev text,proof text,inbound uuid)
RETURNS TABLE(conversation_id uuid,grant_ref text,phone_number_id text,waba_id text,native_wamid text,
  media_id text,mime_type text,source_sha256 text,consent_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT * FROM movil_audio.source_for_route(s,rev,proof,inbound,NULL)
$audio$;

CREATE FUNCTION movil_audio.normalized(raw text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $audio$
  SELECT trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))
$audio$;
CREATE FUNCTION movil_audio.stop_requested(raw text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $audio$
  SELECT movil_audio.normalized(raw) ~ '(^| )(no (me )?(envien|envie|envies|manden|mande|mandes|escriban|escriba|escribas|contacten|contacte|llamen|llame|vuelvan a escribir|vuelva a escribir|vuelvas a escribir|volver a escribir)( mas)?( mensajes)?|no enviar mensajes|no quiero (mas )?mensajes|no quiero que me (manden|envien|escriban)|dejen de escribirme|deja de escribirme|dejen de contactarme|detener mensajes|stop)( |$)'
$audio$;
CREATE FUNCTION movil_audio.sensitive_requested(raw text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $audio$
  -- The exact storage labels are product descriptors. Other long digit
  -- sequences and every identity/authorization word remain sensitive.
  SELECT regexp_replace(message,'(^| )(32|64|128|256|512|1024) ?gb( |$)',' ','g')~'[0-9]{3,}'
    OR message~'(^| )(cedula|documento|dni|identidad|identific[a-z]*|pin|otp|clave|autoriz[a-z]*|consent[a-z]*|consient[a-z]*|confirm[a-z]*|recibo(s)?|comprobante(s)?|paz y salvo|prorroga(s)?|extension|compromiso|ya (realice|hice|pague|abone)|pago realizado)( |$)'
  FROM (SELECT movil_audio.normalized(raw) AS message) normalized
$audio$;

-- A down-payment question can be safely recognized as a new-device sales
-- inquiry only with an explicit, bounded purchase phrase. No values, terms
-- or approvals are supplied here, and an existing-credit question wins.
CREATE FUNCTION movil_audio.initial_purchase(raw text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $audio$
DECLARE phrase text;
  prefix constant text:='(me interesa( comprar)?|estoy interesad[oa] en( comprar)?|quiero comprar|quisiera comprar|necesito comprar|busco|quiero cotizar)';
  device constant text:='(iphone ?[0-9]{1,2}( (pro|max|plus|mini)){0,2}|(samsung|xiaomi|redmi|motorola|honor|huawei|oppo|infinix|tecno|vivo|realme|poco)( [a-z0-9]{1,12}){0,3}|celular|telefono|equipo)';
  capacity constant text:='( (de )?(32|64|128|256|512|1024) ?gb| (de )?[12] ?tb)?';
  initial_question constant text:='(de cuanto (es|seria|queda) (la )?cuota inicial|cuanto (es|vale|seria|queda) (la )?(cuota inicial|inicial)|cual es (la )?(cuota inicial|inicial)|con (cuanto|que) (de )?(cuota inicial|inicial))';
BEGIN
  phrase:=regexp_replace(movil_audio.normalized(raw),'^(hola |buen(os)? dias? |buenas tardes |buenas noches |buenas )+','');
  IF length(phrase)>240 OR phrase~'(^| )(mi credito|mi cuota|mis cuotas|mi deuda|saldo|vencimiento|mora|deuda|pagar|pago(s)?|garantia|bloque[a-z]*|desbloque[a-z]*|no quiero|asesor humano)( |$)'
    OR movil_audio.sensitive_requested(phrase) OR movil_audio.stop_requested(phrase) THEN RETURN NULL; END IF;
  IF phrase~('^'||prefix||' (un |una |el |la )?'||device||capacity||' (y )?'||initial_question||'( por favor| porfa| gracias)?$') THEN
    RETURN CASE WHEN phrase~'(^| )((32|64|128|256|512|1024) ?gb|[12] ?tb)( |$)' THEN 'device_with_capacity'
      WHEN phrase~'(^| )iphone ?13( |$)' AND phrase !~'(^| )iphone ?13 (pro|max|plus|mini)( |$)' THEN 'iphone13'
      ELSE 'device' END;
  END IF;
  RETURN NULL;
END $audio$;

-- Validate the live native source again after any asynchronous work. The
-- locked job can never migrate to a new grant or altered media.
CREATE FUNCTION movil_audio.same_source_for_route(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT EXISTS(SELECT FROM movil_audio.job j JOIN movil_audio.source_for_route(s,rev,proof,inbound,except_outbox) src
    ON src.conversation_id=j.conversation_id AND src.grant_ref=j.grant_ref
    AND src.phone_number_id=j.phone_number_id AND src.waba_id=j.waba_id
    AND src.native_wamid=j.native_wamid AND src.media_id=j.media_id AND src.mime_type=j.mime_type
    AND src.source_sha256=j.source_sha256
    WHERE j.inbound_id=inbound AND j.scope_ref=s AND j.owner_revision=rev AND j.proof_digest=proof)
$audio$;

CREATE FUNCTION movil_audio.same_source(s text,rev text,proof text,inbound uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT movil_audio.same_source_for_route(s,rev,proof,inbound,NULL)
$audio$;

CREATE FUNCTION movil_audio.enqueue(s text,rev text,proof text,inbound uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $audio$
DECLARE src record; j record; m record; marker record; g record;
BEGIN
  SELECT q."conversationId" INTO m FROM public."AttentionMessage" q WHERE q.id=inbound
    AND q.attachment->>'mimeType'='audio/ogg' AND q.attachment->>'mediaId'~'^[0-9]{5,30}$'
    AND q.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
    AND NOT EXISTS(SELECT FROM movil_collections_live.turn t WHERE t.inbound_id=q.id);
  IF NOT FOUND THEN RETURN 'blocked'; END IF;
  PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=m."conversationId" FOR UPDATE;
  SELECT * INTO g FROM movil_audio.gate x WHERE x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof AND x.approved FOR SHARE;
  IF NOT FOUND OR EXISTS(SELECT FROM movil_audio.job x WHERE x.scope_ref=s AND x.inbound_id<>inbound) THEN RETURN 'blocked'; END IF;
  SELECT * INTO marker FROM movil_audio.marker(s,rev,proof,inbound,NULL);
  IF NOT FOUND THEN RETURN 'blocked'; END IF;
  INSERT INTO movil_audio.consent(grant_ref,scope_ref,conversation_id,native_inbound_id,native_wamid,owner_revision,proof_digest,policy_digest,granted_at,expires_at)
  VALUES('VOICE-'||marker.marker_id::text,s,m."conversationId",marker.marker_id,marker.marker_wamid,rev,proof,g.policy_digest,marker.marker_at,marker.consent_until)
  ON CONFLICT DO NOTHING;
  SELECT * INTO src FROM movil_audio.source(s,rev,proof,inbound);
  IF NOT FOUND THEN RETURN 'blocked'; END IF;
  INSERT INTO movil_audio.job(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,grant_ref,
    phone_number_id,waba_id,native_wamid,media_id,mime_type,source_sha256)
  VALUES(inbound,src.conversation_id,s,rev,proof,src.grant_ref,src.phone_number_id,src.waba_id,src.native_wamid,
    src.media_id,src.mime_type,src.source_sha256) ON CONFLICT DO NOTHING;
  SELECT * INTO j FROM movil_audio.job WHERE inbound_id=inbound;
  IF NOT FOUND OR NOT movil_audio.same_source(s,rev,proof,inbound) THEN RETURN 'blocked'; END IF;
  RETURN j.status;
END $audio$;

CREATE FUNCTION movil_audio.discover(s text,rev text,proof text) RETURNS TABLE(inbound_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT m.id FROM movil_audio.gate g
  JOIN public."AttentionConversation" c ON c.phone='+'||g.recipient_key AND c.channel='whatsapp' AND c."metaManaged"
  CROSS JOIN LATERAL (SELECT n.* FROM public."AttentionMessage" n WHERE n."conversationId"=c.id AND n.direction='inbound'
    ORDER BY n."sentAt" DESC,n.id DESC LIMIT 1) m
  CROSS JOIN LATERAL movil_audio.marker(s,rev,proof,m.id,NULL) marker
  WHERE g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof AND g.approved
    AND NOT EXISTS(SELECT FROM movil_audio.job j WHERE j.scope_ref=s AND (j.inbound_id<>m.id OR j.status<>'queued'))
    AND NOT EXISTS(SELECT FROM movil_collections_live.turn t WHERE t.inbound_id=m.id)
    AND m.attachment->>'mimeType'='audio/ogg' AND m.attachment->>'mediaId'~'^[0-9]{5,30}$'
    AND m.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
  ORDER BY m."sentAt",m.id LIMIT 1
$audio$;

-- One attempt per authenticated inbound. No lease takeover or automatic
-- retry after an unknown worker/provider outcome.
CREATE FUNCTION movil_audio.claim(s text,rev text,proof text,inbound uuid,lease uuid)
RETURNS TABLE(job_id uuid,lease_token uuid,media_id text,mime_type text,source_sha256 text,lease_until timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $audio$
DECLARE j record; src record;
BEGIN
  IF lease IS NULL THEN RETURN; END IF;
  IF movil_audio.enqueue(s,rev,proof,inbound) IS DISTINCT FROM 'queued' THEN RETURN; END IF;
  SELECT * INTO j FROM movil_audio.job q WHERE q.inbound_id=inbound AND q.scope_ref=s
    AND q.owner_revision=rev AND q.proof_digest=proof FOR UPDATE;
  IF NOT FOUND OR j.status<>'queued' THEN RETURN; END IF;
  IF NOT movil_audio.same_source(s,rev,proof,inbound) THEN RETURN; END IF;
  SELECT * INTO src FROM movil_audio.source(s,rev,proof,inbound);
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE movil_audio.job q SET status='processing',lease_token=lease,
    lease_until=least(clock_timestamp()+interval '45 seconds',src.consent_until)
    WHERE q.inbound_id=inbound AND q.status='queued' AND src.consent_until>clock_timestamp()
    RETURNING q.inbound_id,q.lease_token,q.media_id,q.mime_type,q.source_sha256,q.lease_until
      INTO job_id,lease_token,media_id,mime_type,source_sha256,lease_until;
  IF FOUND THEN RETURN NEXT; END IF;
END $audio$;

-- Called immediately before using a downloaded recording for transcription.
-- A revoked grant or superseding inbound invalidates the original lease.
CREATE FUNCTION movil_audio.check_claim(s text,rev text,proof text,inbound uuid,lease uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT EXISTS(SELECT FROM movil_audio.job q WHERE q.inbound_id=inbound AND q.scope_ref=s
    AND q.owner_revision=rev AND q.proof_digest=proof AND q.status='processing' AND q.lease_token=lease
    AND q.lease_until>clock_timestamp() AND movil_audio.same_source(s,rev,proof,inbound))
$audio$;

-- Classify in memory and discard the raw transcript; only a bounded approved copy is stored.
CREATE FUNCTION movil_audio.classify(raw text) RETURNS TABLE(action_kind text,reply_text text)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $audio$
DECLARE message text; policy_row record; initial_interest text;
  understood constant text:='Te escuché. ¿Me confirmas qué necesitas para ayudarte mejor?';
  financial_guidance constant text:='Entendí tu consulta. Para revisar un crédito, recibo o prórroga de forma segura, escribe tu solicitud y continúa con la verificación del chat.';
BEGIN
  message:=movil_audio.normalized(raw);
  IF message~'(^| )(mi credito|mi cuota|mis cuotas|mi deuda|mi saldo|mora|pagar mi cuota)( |$)' THEN
    RETURN QUERY SELECT 'clarification'::text,financial_guidance; RETURN;
  END IF;
  -- A commercial voice turn can only invite the next purchase/contact question.
  -- An exact catalog price remains the responsibility of the native sales engine.
  initial_interest:=movil_audio.initial_purchase(raw);
  IF initial_interest IS NOT NULL THEN
    RETURN QUERY SELECT 'sales'::text,CASE WHEN initial_interest='iphone13'
      THEN '¡Claro! Para revisar la cuota inicial del iPhone 13, ¿qué capacidad de almacenamiento prefieres?'
      WHEN initial_interest='device_with_capacity' THEN '¡Claro! Te ayudo a consultar la cuota inicial del equipo. ¿En qué ciudad estás?'
      ELSE 'Con gusto te ayudo con la cuota inicial del equipo. ¿Qué versión o capacidad estás buscando?' END; RETURN;
  END IF;
  IF message !~ '(^| )(mi credito|mi cuota|deuda|mora|saldo|cuotas|pago|pagos|pagar|garantia|bloque[a-z]*|no quiero|no me interesa)( |$)' THEN
    IF message~'(^| )(contacto|telefono|whatsapp|numero) (del |de la |de )?(vendedor[a]?|asesor[a]? comercial|tienda|ventas)( |$)' THEN
      RETURN QUERY SELECT 'sales'::text,
        CASE WHEN message~'(^| )neiva( |$)' THEN '¡Claro! Te ayudo con el vendedor de Neiva. ¿Buscas comprar un equipo o contactar al vendedor que ya te atendió?'
             ELSE '¡Claro! Te ayudo con el contacto del vendedor. ¿Buscas comprar un equipo o contactar al vendedor que ya te atendió?' END; RETURN;
    END IF;
    IF message~'(^| )(quiero comprar|quiero cotizar|busco un|precio de|cuanto (vale|cuesta)|cotizame)( |$)' AND
       message~'(^| )(celular|equipo|telefono|iphone|samsung|xiaomi|redmi|motorola|honor)( |$)' THEN
      RETURN QUERY SELECT 'sales'::text,'Soy Sofía, de ventas. ¿Qué marca o modelo de celular estás buscando?'::text; RETURN;
    END IF;
  END IF;
  SELECT * INTO policy_row FROM movil_collections_live.policy(raw,NULL);
  IF policy_row.action_kind IN ('greeting','thanks','payment-help') AND length(policy_row.reply_text) BETWEEN 1 AND 1024 THEN
    RETURN QUERY SELECT policy_row.action_kind::text,policy_row.reply_text::text; RETURN;
  END IF;
  IF policy_row.action_kind IN ('balance','request-document','native') THEN
    RETURN QUERY SELECT 'clarification'::text,financial_guidance; RETURN;
  END IF;
  RETURN QUERY SELECT 'clarification'::text,understood;
END $audio$;

CREATE FUNCTION movil_audio.complete(s text,rev text,proof text,inbound uuid,lease uuid,verified_sha256 text,
  transcribed text,token_probability numeric,audio_duration_ms integer,audio_byte_count integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $audio$
DECLARE j record; failure text; classified record;
BEGIN
  SELECT * INTO j FROM movil_audio.job q WHERE q.inbound_id=inbound AND q.scope_ref=s
    AND q.owner_revision=rev AND q.proof_digest=proof FOR UPDATE;
  IF NOT FOUND OR lease IS NULL OR j.lease_token IS DISTINCT FROM lease
    OR NOT movil_audio.same_source(s,rev,proof,inbound) THEN RETURN 'blocked'; END IF;
  IF j.status IN ('ready','rejected') THEN RETURN j.status; END IF;
  IF j.status<>'processing' THEN RETURN 'blocked'; END IF;
  failure:=CASE
    WHEN j.lease_until<=clock_timestamp() THEN 'timeout'
    WHEN verified_sha256 IS DISTINCT FROM j.source_sha256 THEN 'integrity'
    WHEN audio_byte_count IS NULL OR audio_byte_count NOT BETWEEN 1 AND 4194304 THEN 'size'
    WHEN audio_duration_ms IS NULL OR audio_duration_ms NOT BETWEEN 1 AND 30000 THEN 'duration'
    WHEN (token_probability IS NULL OR NOT (token_probability BETWEEN .80 AND 1))
      AND movil_audio.stop_requested(transcribed) THEN 'possible-stop'
    WHEN token_probability IS NULL OR NOT (token_probability BETWEEN .80 AND 1) THEN 'confidence'
    WHEN transcribed IS NULL OR length(trim(transcribed)) NOT BETWEEN 1 AND 1600 OR transcribed ~ '[[:cntrl:]]' THEN 'format'
    WHEN movil_audio.stop_requested(transcribed) THEN 'stop'
    WHEN movil_audio.sensitive_requested(transcribed) THEN 'sensitive'
    ELSE NULL END;
  IF failure IS NOT NULL THEN
    UPDATE movil_audio.job SET status='rejected',failure_code=failure,finished_at=clock_timestamp() WHERE inbound_id=inbound;
    IF failure IN ('stop','possible-stop') THEN
      UPDATE movil_audio.consent SET revoked_at=clock_timestamp() WHERE grant_ref=j.grant_ref AND revoked_at IS NULL;
    END IF;
    RETURN 'rejected';
  END IF;
  SELECT * INTO classified FROM movil_audio.classify(transcribed);
  IF NOT FOUND OR classified.action_kind IS NULL OR classified.reply_text IS NULL THEN
    UPDATE movil_audio.job SET status='rejected',failure_code='format',finished_at=clock_timestamp() WHERE inbound_id=inbound;
    RETURN 'rejected';
  END IF;
  UPDATE movil_audio.job SET status='ready',action_kind=classified.action_kind,reply_text=classified.reply_text,confidence=token_probability,
    duration_ms=audio_duration_ms,byte_count=audio_byte_count,finished_at=clock_timestamp() WHERE inbound_id=inbound;
  RETURN 'ready';
END $audio$;

-- This projection is read-only and contains no raw transcript. No function
-- in this schema reserves a reply or invokes a financial operation. The
-- existing native outbox revalidation must be integrated independently.
CREATE FUNCTION movil_audio.route_for_dispatch(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS TABLE(route_status text,action_kind text,reply_text text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
DECLARE j record;
  fallback constant text:='Recibí tu audio, pero no lo pude entender con claridad. ¿Puedes escribir tu consulta?';
  financial_guidance constant text:='Entendí tu consulta. Para revisar un crédito, recibo o prórroga de forma segura, escribe tu solicitud y continúa con la verificación del chat.';
BEGIN
  SELECT * INTO j FROM movil_audio.job q WHERE q.inbound_id=inbound AND q.scope_ref=s
    AND q.owner_revision=rev AND q.proof_digest=proof;
  IF NOT FOUND OR NOT movil_audio.same_source_for_route(s,rev,proof,inbound,except_outbox) THEN
    RETURN QUERY SELECT 'unavailable'::text,NULL::text,NULL::text; RETURN;
  END IF;
  IF j.status='queued' OR (j.status='processing' AND j.lease_until>clock_timestamp()) THEN
    RETURN QUERY SELECT 'pending'::text,NULL::text,NULL::text; RETURN;
  END IF;
  IF j.status='processing' OR j.status='rejected' THEN
    IF j.failure_code IN ('stop','possible-stop') THEN
      RETURN QUERY SELECT 'native-stop'::text,'native'::text,NULL::text;
    ELSIF j.failure_code='sensitive' THEN
      RETURN QUERY SELECT 'fallback'::text,'clarification'::text,financial_guidance;
    ELSE
      RETURN QUERY SELECT 'fallback'::text,'clarification'::text,fallback;
    END IF;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ready'::text,j.action_kind::text,j.reply_text::text;
END $audio$;

CREATE FUNCTION movil_audio.route(s text,rev text,proof text,inbound uuid)
RETURNS TABLE(route_status text,action_kind text,reply_text text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $audio$
  SELECT * FROM movil_audio.route_for_dispatch(s,rev,proof,inbound,NULL)
$audio$;

CREATE FUNCTION movil_audio.fail(s text,rev text,proof text,inbound uuid,lease uuid,reason text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $audio$
DECLARE j record;
BEGIN
  IF reason IS NULL OR reason NOT IN ('timeout','integrity','duration','size','confidence','format','possible-stop','provider-unavailable','no-transcript')
    THEN RETURN 'blocked'; END IF;
  SELECT * INTO j FROM movil_audio.job q WHERE q.inbound_id=inbound AND q.scope_ref=s
    AND q.owner_revision=rev AND q.proof_digest=proof FOR UPDATE;
  IF NOT FOUND OR lease IS NULL OR j.lease_token IS DISTINCT FROM lease
    OR NOT movil_audio.same_source(s,rev,proof,inbound) THEN RETURN 'blocked'; END IF;
  IF j.status IN ('ready','rejected') THEN RETURN j.status; END IF;
  IF j.status<>'processing' THEN RETURN 'blocked'; END IF;
  UPDATE movil_audio.job SET status='rejected',failure_code=CASE WHEN j.lease_until<=clock_timestamp() THEN 'timeout' ELSE reason END,
    finished_at=clock_timestamp() WHERE inbound_id=inbound;
  RETURN 'rejected';
END $audio$;

-- Expiration may close a stale source even when the customer has since
-- revoked consent or sent a newer message. It cannot retry or create a reply.
CREATE FUNCTION movil_audio.expire(s text,rev text,proof text,inbound uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $audio$
BEGIN
  IF current_setting('finser.movil_audio_mode',true) IS DISTINCT FROM 'owner-test-v1'
    OR NOT EXISTS(SELECT FROM movil_collections_live.authorized(s,rev,proof)) THEN RETURN false; END IF;
  UPDATE movil_audio.job q SET status='rejected',failure_code='timeout',finished_at=clock_timestamp()
    WHERE q.inbound_id=inbound AND q.scope_ref=s AND q.owner_revision=rev AND q.proof_digest=proof
      AND q.status='processing' AND q.lease_until<=clock_timestamp();
  RETURN FOUND;
END $audio$;

-- The previous resident must remain compatible throughout initial installation.
-- Worker privileges are granted only in the later activation transaction.
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA movil_audio FROM PUBLIC,movil_collections_live_worker;
