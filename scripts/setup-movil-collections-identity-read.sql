-- Candidate: separate read-only holder source for the current Meta inbound.
-- No login password is seeded. This requires the independently reviewed live
-- scope/turn schema. No unrestricted document lookup and no payment operation.
BEGIN;
CREATE SCHEMA IF NOT EXISTS movil_collections_identity;
REVOKE ALL ON SCHEMA movil_collections_identity FROM PUBLIC;
DO $$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname='movil_collections_identity_reader') THEN
   CREATE ROLE movil_collections_identity_reader NOLOGIN NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS;
 END IF;
END $$;
GRANT USAGE ON SCHEMA movil_collections_identity TO movil_collections_identity_reader;

-- The same exact-phone normalization as Attention credit identity, adapted
-- to Colombia's verified mobile Meta recipient. Reject malformed values.
CREATE OR REPLACE FUNCTION movil_collections_identity.phone(raw text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 WITH value AS (SELECT regexp_replace(coalesce(raw,''),'^[[:space:]]+|[[:space:]]+$','','g') AS raw),
 digits AS (SELECT raw,regexp_replace(regexp_replace(raw,'[^0-9]','','g'),'^00','') AS digits FROM value),
 normalized AS (SELECT raw,CASE WHEN length(digits)=10 AND digits LIKE '3%' THEN '57'||digits ELSE digits END AS number FROM digits)
 SELECT CASE WHEN raw~'^(\+|00)?[0-9[:space:]().-]+$' AND number~'^573[0-9]{9}$' THEN number ELSE NULL END FROM normalized
$$;
CREATE OR REPLACE FUNCTION movil_collections_identity.document(raw text,kind text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN regexp_replace(translate(upper(coalesce(kind,'')),'ÁÉÍÓÚÜ','AEIOUU'),'[[:space:]._-]','','g') IN ('1','CC','CEDULADECIUDADANIA')
  AND regexp_replace(coalesce(raw,''),'[[:space:].-]','','g')~'^[0-9]{5,15}$'
  THEN regexp_replace(raw,'[[:space:].-]','','g') ELSE NULL END
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.phone(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION movil_collections_identity.document(text,text) FROM PUBLIC;

-- The caller supplies only the internal inbound UUID already resolved from
-- the opaque signed live authority. The document number comes exclusively
-- from that exact persisted Meta message. We require compatible chat phone,
-- unique stored CC identity across all exact-phone records, and present
-- linked-credit consistency. Only registered delivered/active/settled
-- credits and active non-annulled payment ledger rows are then projected.
CREATE OR REPLACE FUNCTION movil_collections_identity.read_bundle(s text,rev text,proof text,inbound uuid,except_outbox uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH authority AS (
   SELECT a.* FROM movil_collections_live.authorized(s,rev,proof) a
 ), current_turn AS (
   SELECT k.*,a.proof_ref,a.observed_at,a.valid_until,m.text AS supplied_document,c."linkedCreditId" AS linked_credit_id,recent.intent
   FROM authority a CROSS JOIN LATERAL movil_collections_live.candidate(s,rev,proof,inbound,except_outbox) k
   JOIN public."AttentionMessage" m ON m.id=k.inbound_id
   JOIN public."AttentionConversation" c ON c.id=k.conversation_id
   CROSS JOIN LATERAL (SELECT movil_collections_live.support_intent(earlier.text) AS intent FROM public."AttentionMessage" earlier
     WHERE earlier."conversationId"=k.conversation_id AND earlier.direction='inbound' AND earlier."metaPhoneNumberId"=a.phone_number_id
       AND earlier."metaWamid"~'^wamid\.[A-Za-z0-9_+/=.-]+$' AND (earlier."sentAt",earlier.id)<(m."sentAt",m.id)
       AND earlier."sentAt">=m."sentAt"-interval '10 minutes' ORDER BY earlier."sentAt" DESC,earlier.id DESC LIMIT 1) recent
   WHERE trim(m.text)~'^[0-9]{5,15}$' AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
     AND k.contact_key~'^573[0-9]{9}$' AND movil_collections_identity.phone(c.phone)=k.contact_key
     -- The current raw numeric inbound is not itself a request for financial
     -- data. Require a recent real, preceding inbound with an explicit
     -- credit-balance query (and no other intervening inbound).
     AND recent.intent IS NOT NULL
     AND NOT EXISTS(SELECT 1 FROM public."AttentionMetaBinding" b
       WHERE (b."conversationId"=k.conversation_id OR (b."phoneNumberId"=a.phone_number_id AND b."contactId"=k.contact_key))
       AND (b."conversationId"<>k.conversation_id OR b."phoneNumberId"<>a.phone_number_id OR b."wabaId"<>a.waba_id
         OR (movil_collections_identity.phone(b."contactId") IS NOT NULL AND movil_collections_identity.phone(b."contactId")<>k.contact_key)))
 ), matching_phone AS (
   SELECT c.id,c.folio,c.estado,c."montoCredito",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",
     c."pazYSalvoEmitidoAt",c."planCapitalVigente",movil_collections_identity.document(c."clienteDocumento",c."clienteTipoDocumento") AS document
   FROM current_turn t JOIN public."Credito" c ON movil_collections_identity.phone(c."clienteTelefono")=t.contact_key
   ORDER BY c.id LIMIT 101
 ), identity_ok AS (
   SELECT t.* FROM current_turn t
   WHERE (SELECT count(*) FROM matching_phone) BETWEEN 1 AND 100
     AND NOT EXISTS(SELECT 1 FROM matching_phone c WHERE c.document IS NULL OR c.document<>trim(t.supplied_document))
     AND (t.linked_credit_id IS NULL OR EXISTS(SELECT FROM matching_phone c WHERE c.id=t.linked_credit_id))
 ), selected_credits AS (
   SELECT c.* FROM matching_phone c WHERE upper(trim(c.estado)) IN ('ENTREGABLE','ENTREGADO','FINALIZADO','ACTIVO','AL_DIA','MORA','MORA_BLOQUEADO','ROBO_BLOQUEADO','PAGADO','PAZ_Y_SALVO')
 ), active_payments AS (
   SELECT p.id,p."creditoId",p.valor,p."fechaAbono" FROM public."CreditoAbono" p
   JOIN selected_credits c ON c.id=p."creditoId" WHERE upper(trim(p.estado))='ACTIVO' AND p."anuladoAt" IS NULL AND p.valor>0
   ORDER BY p."creditoId",p."fechaAbono",p.id LIMIT 10001
 )
 SELECT CASE WHEN (SELECT count(*) FROM selected_credits)>0 AND (SELECT count(*) FROM active_payments)<=10000
 THEN jsonb_build_object('conversationId',t.conversation_id,'inboundId',t.inbound_id,'version',t.conversation_version,
   'receivedAt',t.inbound_at,'proofRef',t.proof_ref,'ownerObservedAt',t.observed_at,'validUntil',t.valid_until,'intent',t.intent,
   'credits',(SELECT jsonb_agg(jsonb_build_object('id',c.id,'folio',c.folio,'estado',c.estado,'montoCredito',c."montoCredito",
     'valorCuota',c."valorCuota",'plazoMeses',c."plazoMeses",'frecuenciaPago',c."frecuenciaPago",'fechaPrimerPago',c."fechaPrimerPago",
     'fechaProximoPago',c."fechaProximoPago",'pazYSalvoEmitidoAt',c."pazYSalvoEmitidoAt",'planCapitalVigente',c."planCapitalVigente",
     'abonos',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'valor',p.valor,'fechaAbono',p."fechaAbono") ORDER BY p."fechaAbono",p.id)
       FROM active_payments p WHERE p."creditoId"=c.id),'[]'::jsonb)) ORDER BY c.id) FROM selected_credits c))
 ELSE NULL END FROM identity_ok t
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.read_bundle(text,text,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_identity.read_bundle(text,text,text,uuid,uuid) TO movil_collections_identity_reader;

CREATE OR REPLACE FUNCTION movil_collections_identity.source_digest(s text,rev text,proof text,inbound uuid,except_outbox uuid DEFAULT NULL)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH source AS (SELECT movil_collections_identity.read_bundle(s,rev,proof,inbound,except_outbox) AS bundle),
 ids AS (SELECT (item->>'id')::int AS id FROM source CROSS JOIN LATERAL jsonb_array_elements(source.bundle->'credits') item),
 credit_versions AS (SELECT jsonb_agg(jsonb_build_array(c.id,to_jsonb(c)->'updatedAt') ORDER BY c.id) AS versions FROM public."Credito" c JOIN ids ON ids.id=c.id),
 payment_versions AS (SELECT jsonb_agg(jsonb_build_array(p.id,to_jsonb(p)->'updatedAt',to_jsonb(p)->'fechaEfectivaPagoVerificada',to_jsonb(p)->'metodoPago') ORDER BY p.id) AS versions FROM public."CreditoAbono" p JOIN ids ON ids.id=p."creditoId" WHERE upper(trim(p.estado))='ACTIVO' AND p."anuladoAt" IS NULL)
 SELECT encode(sha256(convert_to((source.bundle-'ownerObservedAt'-'validUntil')::text||':'||(CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text||':'||coalesce(credit_versions.versions::text,'[]')||':'||coalesce(payment_versions.versions::text,'[]'),'UTF8')),'hex') FROM source,credit_versions,payment_versions
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.source_digest(text,text,text,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_identity.source_digest(text,text,text,uuid,uuid) TO movil_collections_identity_reader;
COMMIT;
