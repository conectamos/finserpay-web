-- FINSER PAY / MOVIL: install-only schema. No scope, login secret, live owner,
-- customer rows, messages, webhook changes or native outbox changes are seeded.
BEGIN;
CREATE SCHEMA IF NOT EXISTS movil_collections_shadow;
REVOKE ALL ON SCHEMA movil_collections_shadow FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='movil_collections_shadow_reader') THEN
    CREATE ROLE movil_collections_shadow_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='movil_collections_shadow_reader'
    AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)) THEN
    RAISE EXCEPTION 'Unexpected shadow reader role privileges';
  END IF;
END $$;
GRANT USAGE ON SCHEMA movil_collections_shadow TO movil_collections_shadow_reader;

CREATE TABLE IF NOT EXISTS movil_collections_shadow.scope (
  scope_ref text PRIMARY KEY CHECK(scope_ref ~ '^[A-Za-z0-9_-]{8,128}$'),
  sender text NOT NULL CHECK(sender='+573124085562'),
  phone_number_id text NOT NULL CHECK(phone_number_id ~ '^[0-9]{5,32}$'),
  waba_id text NOT NULL CHECK(waba_id ~ '^[0-9]{5,32}$'),
  workspace_id text NOT NULL CHECK(workspace_id ~ '^[A-Za-z0-9_-]{8,128}$'),
  agent_id text NOT NULL CHECK(agent_id ~ '^[A-Za-z0-9_-]{8,128}$'),
  agent_channel_id text NOT NULL CHECK(agent_channel_id ~ '^[A-Za-z0-9_-]{8,128}$'),
  mode text NOT NULL DEFAULT 'shadow' CHECK(mode='shadow'),
  owner text NOT NULL DEFAULT 'diana-or-native' CHECK(owner='diana-or-native'),
  feed_enabled boolean NOT NULL DEFAULT false,
  approved_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  observe_since timestamptz NOT NULL,
  owner_approval_digest text NOT NULL CHECK(owner_approval_digest ~ '^[a-f0-9]{64}$'),
  revoked_at timestamptz,
  CHECK(approved_at<valid_until),
  CHECK(observe_since>=approved_at AND observe_since<valid_until),
  CHECK(revoked_at IS NULL OR revoked_at>=approved_at)
);
REVOKE ALL ON TABLE movil_collections_shadow.scope FROM PUBLIC,movil_collections_shadow_reader;

-- Separate reader privileges: only narrow, argument-constrained SECURITY DEFINER
-- functions. Protect search_path and use explicit qualifications throughout.
CREATE OR REPLACE FUNCTION movil_collections_shadow.read_scope(requested_scope text)
RETURNS TABLE (
  scope_ref text, sender text, phone_number_id text, waba_id text,
  workspace_id text, agent_id text, agent_channel_id text, mode text,
  owner text, feed_enabled boolean, approved_at timestamptz, valid_until timestamptz, observe_since timestamptz
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $$
  SELECT s.scope_ref,s.sender,s.phone_number_id,s.waba_id,s.workspace_id,s.agent_id,s.agent_channel_id,
    s.mode,s.owner,s.feed_enabled,s.approved_at,s.valid_until,s.observe_since
  FROM movil_collections_shadow.scope s
  WHERE s.scope_ref=requested_scope AND s.revoked_at IS NULL
    AND s.approved_at<=clock_timestamp() AND s.observe_since<=clock_timestamp()
    AND s.valid_until>clock_timestamp()
$$;
REVOKE ALL ON FUNCTION movil_collections_shadow.read_scope(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_shadow.read_scope(text) TO movil_collections_shadow_reader;

-- Only independently verified completed Dapta INBOUND deliveries, bound to the
-- same WhatsApp conversation and Meta account. No contact, phone, text, name,
-- media payload, document, message identifier from Meta, or credit fields.
-- The completedAt keyset and 15-second visibility delay are for shadow
-- observation only. This must never be treated as an authoritative live queue.
CREATE OR REPLACE FUNCTION movil_collections_shadow.read_turns(
  requested_scope text, after_time timestamptz, after_id uuid, observed_at timestamptz
)
RETURNS TABLE (
  event_key uuid, conversation_key uuid, verified_at timestamptz, message_at timestamptz, fingerprint text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog
AS $$
  SELECT e.id,e."conversationId",e."completedAt",e."messageAt",e.fingerprint
  FROM movil_collections_shadow.scope s
  JOIN public."AttentionDaptaEvent" e ON e."workspaceId"=s.workspace_id
    AND e."agentId"=s.agent_id AND e."agentChannelId"=s.agent_channel_id
    AND e."phoneNumberId"=s.phone_number_id AND e."wabaId"=s.waba_id
  JOIN public."AttentionConversation" c ON c.id=e."conversationId" AND c.channel='whatsapp' AND c."metaManaged"=true
  WHERE s.scope_ref=requested_scope AND s.revoked_at IS NULL AND s.feed_enabled
    AND s.approved_at<=clock_timestamp() AND s.observe_since<=observed_at
    AND s.valid_until>clock_timestamp() AND observed_at<=clock_timestamp()+interval '2 seconds'
    AND observed_at>=clock_timestamp()-interval '2 minutes'
    AND e.event='new_message_received' AND e.status='complete' AND e."completedAt" IS NOT NULL
    AND e."messageAt">=s.observe_since AND e."completedAt">=s.observe_since
    AND e."completedAt"<=observed_at-interval '15 seconds' AND e."messageAt"<=observed_at
    AND EXISTS(SELECT 1 FROM public."AttentionMetaBinding" b
      WHERE b."conversationId"=c.id AND b."phoneNumberId"=s.phone_number_id AND b."wabaId"=s.waba_id
        AND b."contactId"=e."contactId")
    AND ((after_time IS NULL AND after_id IS NULL) OR
      (after_time IS NOT NULL AND after_id IS NOT NULL AND (e."completedAt",e.id)>(after_time,after_id)))
  ORDER BY e."completedAt",e.id
  LIMIT 20
$$;
REVOKE ALL ON FUNCTION movil_collections_shadow.read_turns(text,timestamptz,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION movil_collections_shadow.read_turns(text,timestamptz,uuid,timestamptz) TO movil_collections_shadow_reader;
COMMIT;
