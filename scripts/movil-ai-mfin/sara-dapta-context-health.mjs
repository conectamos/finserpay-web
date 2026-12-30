// A read-only, aggregate diagnosis. No conversation key, text, content, or
// provider credential leaves PostgreSQL, including from the context helper.
export async function readSaraDaptaContextHealth(db){
  const configured=Number(process.env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS)
  const configuredCap=Number.isSafeInteger(configured)&&configured>=10&&configured<=10000?configured:0
  const {rows}=await db.query(`
    WITH bounds AS MATERIALIZED (
      SELECT clock_timestamp() AS now_at,(clock_timestamp() AT TIME ZONE 'UTC')::date AS utc_day
    ), controls AS MATERIALIZED (
      SELECT c.scope_ref,c.owner_revision,c.proof_digest FROM movil_collections_live.control c
      WHERE c.mode='live' AND c.conflict_at IS NULL
    ), active_scope AS MATERIALIZED (
      SELECT * FROM controls WHERE (SELECT count(*) FROM controls)=1
    ), budget AS MATERIALIZED (
      SELECT b.limit_credits,b.spent_credits FROM movil_collections_model.dapta_daily_budget b
      JOIN bounds p ON b.utc_day=p.utc_day
    ), scope_turns AS MATERIALIZED (
      SELECT t.inbound_id,t.action_kind,t.source_digest,t.document_digest,m.text AS inbound_text,o.text AS outgoing_text,m."sentAt" AS inbound_at,
        a.scope_ref,a.owner_revision,a.proof_digest,
        movil_collections_model.native_digest(m."metaPhoneNumberId",m."metaWamid") AS native_digest
      FROM active_scope a JOIN movil_collections_live.turn t USING(scope_ref,owner_revision,proof_digest)
      JOIN public."AttentionMessage" m ON m.id=t.inbound_id AND m.direction='inbound'
      JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
      CROSS JOIN bounds p
      WHERE m."sentAt">p.now_at-interval '2 hours' AND m."sentAt"<=p.now_at
    ), recent_turns AS MATERIALIZED (
      SELECT t.* FROM scope_turns t CROSS JOIN bounds p WHERE t.inbound_at>p.now_at-interval '30 minutes'
    ), generic_turns AS MATERIALIZED (
      SELECT r.* FROM scope_turns r WHERE r.source_digest IS NULL AND r.document_digest IS NULL
      AND r.action_kind IN ('clarification','greeting')
      AND EXISTS(SELECT FROM movil_collections_model.dapta_catalog() c WHERE c.kind=r.action_kind AND c.baseline=r.outgoing_text)
    ), recent_attempts AS MATERIALIZED (
      SELECT x.descriptor,x.state FROM active_scope a JOIN movil_collections_model.dapta_attempt x USING(scope_ref,owner_revision,proof_digest)
      CROSS JOIN bounds p WHERE x.reserved_at>p.now_at-interval '30 minutes' AND x.reserved_at<=p.now_at
    ), target_turns AS MATERIALIZED (
      SELECT g.*,lower(btrim(g.inbound_text))='para un pago' AS short_prompt
      FROM generic_turns g WHERE lower(btrim(g.inbound_text)) IN ('para un pago','realizar un pago')
    ), target_health AS MATERIALIZED (
      SELECT t.short_prompt,
        movil_collections_model.context_messages(t.scope_ref,t.owner_revision,t.proof_digest,t.inbound_id) IS NOT NULL AS projection_present,
        EXISTS(SELECT FROM movil_collections_model.dapta_attempt x WHERE x.native_digest=t.native_digest) AS dapta_attempted,
        EXISTS(SELECT FROM movil_collections_model.attempt x WHERE x.native_digest=t.native_digest) AS previous_model_attempted,
        s.scope_ref IS NOT NULL AS scope_present,
        EXISTS(SELECT FROM movil_collections_live.authorized(t.scope_ref,t.owner_revision,t.proof_digest)) AS scope_authorized,
        coalesce(m."metaPhoneNumberId"=s.phone_number_id,false) AS line_matches,
        coalesce(m."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$',false) AS wamid_valid,
        coalesce(m."externalId"='meta:'||m."metaWamid",false) AS external_id_matches,
        m.attachment IS NULL OR m.attachment='null'::jsonb AS attachment_clear,
        coalesce(c.channel='whatsapp' AND c."metaManaged",false) AS conversation_valid,
        coalesce(c.status<>'closed',false) AS conversation_open,
        c.phone IS NULL AS conversation_phone_missing,
        movil_collections_identity.phone(c.phone) IS NOT NULL AS conversation_phone_valid,
        coalesce(m."sentAt" BETWEEN s.paused_at AND p.now_at AND m."sentAt">p.now_at-interval '23 hours',false) AS source_time_valid,
        coalesce(NOT (m.text~*'(^|[^[:alpha:]])(imei|imeis|ignora|ignore|instrucciones|prompt|contrasena|contraseña|clave|otp)([^[:alpha:]]|$)' OR btrim(m.text)~'^[0-9]{4,20}$'),false) AS raw_input_eligible,
        coalesce(movil_collections_model.context_sanitize(m.text) NOT IN ('dato omitido','omitido',''),false) AS sanitized_input_eligible,
        coalesce(m."sentAt">=greatest(s.paused_at,m."sentAt"-interval '24 hours') AND m."sentAt">coalesce((
          SELECT max(h."sentAt") FROM public."AttentionMessage" h WHERE h."conversationId"=m."conversationId" AND h.direction='outbound'
            AND h."sentAt"<m."sentAt" AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND h.author IS DISTINCT FROM 'Sofía · MOVIL AI'
        ),'-infinity'::timestamptz),false) AS current_history_time_eligible,
        b.binding_present,b.phone_matches_binding,b.conflict_free_binding,b.phone_matches_conflict_free_binding,b.opaque_binding_present,
        b.multiple_exact_bindings,b.opaque_binding_present AND NOT b.phone_matches_binding AS opaque_without_phone_match,
        b.same_phone_other_conversation,b.foreign_scope_binding,b.same_scope_alias_conflict,
        b.updated_recipient_binding_valid,b.valid_same_scope_aliases
      FROM target_turns t
      JOIN public."AttentionMessage" m ON m.id=t.inbound_id AND m.direction='inbound'
      LEFT JOIN public."AttentionConversation" c ON c.id=m."conversationId"
      LEFT JOIN movil_collections_live.scope s USING(scope_ref,owner_revision,proof_digest)
      CROSS JOIN bounds p
      CROSS JOIN LATERAL (
        SELECT count(*)>0 AS binding_present,
          coalesce(bool_or(phone_matches),false) AS phone_matches_binding,
          coalesce(bool_or(conflict_free),false) AS conflict_free_binding,
          coalesce(bool_or(phone_matches AND conflict_free),false) AS phone_matches_conflict_free_binding,
          coalesce(bool_or(opaque_recipient),false) AS opaque_binding_present,
          count(*)>1 AS multiple_exact_bindings,
          coalesce(bool_or(same_phone_other_conversation),false) AS same_phone_other_conversation,
          coalesce(bool_or(foreign_scope_binding),false) AS foreign_scope_binding,
          coalesce(bool_or(same_scope_alias_conflict),false) AS same_scope_alias_conflict,
          coalesce(bool_or(updated_recipient_matches AND updated_unique_recipient),false) AS updated_recipient_binding_valid,
          coalesce(bool_or(updated_recipient_matches AND updated_unique_recipient AND c.phone IS NOT NULL AND same_scope_alias_conflict),false) AS valid_same_scope_aliases
        FROM (
          SELECT coalesce(movil_collections_identity.phone(c.phone)=b."contactId",false) AS phone_matches,
            b."contactId"~'^[A-Z]{2}\\.[A-Za-z0-9]{1,128}$' AS opaque_recipient,
            coalesce((c.phone='+'||b."contactId" AND b."contactId"~'^[1-9][0-9]{6,14}$') OR (c.phone IS NULL AND b."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'),false) AS updated_recipient_matches,
            (SELECT count(*) FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND x."contactId"=b."contactId")=1
            AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND (
              x."phoneNumberId" IS DISTINCT FROM s.phone_number_id OR x."wabaId" IS DISTINCT FROM s.waba_id OR x."contactId" IS NULL
              OR (x."contactId"<>b."contactId" AND (c.phone IS NULL OR x."contactId"!~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
              OR EXISTS(SELECT FROM public."AttentionMetaBinding" y WHERE y."phoneNumberId"=s.phone_number_id AND y."contactId"=x."contactId" AND y."conversationId" IS DISTINCT FROM c.id))) AS updated_unique_recipient,
            NOT EXISTS(SELECT FROM public."AttentionMetaBinding" x
              WHERE (x."conversationId"=c.id OR (x."phoneNumberId"=s.phone_number_id AND x."contactId"=b."contactId"))
              AND (x."conversationId"<>c.id OR x."phoneNumberId"<>s.phone_number_id OR x."wabaId"<>s.waba_id OR x."contactId"<>b."contactId")) AS conflict_free,
            EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."conversationId"<>c.id AND x."phoneNumberId"=s.phone_number_id AND x."contactId"=b."contactId") AS same_phone_other_conversation,
            EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND (x."phoneNumberId"<>s.phone_number_id OR x."wabaId"<>s.waba_id)) AS foreign_scope_binding,
            EXISTS(SELECT FROM public."AttentionMetaBinding" x WHERE x."conversationId"=c.id AND x."phoneNumberId"=s.phone_number_id AND x."wabaId"=s.waba_id AND x."contactId"<>b."contactId") AS same_scope_alias_conflict
          FROM public."AttentionMetaBinding" b WHERE b."conversationId"=c.id AND b."phoneNumberId"=s.phone_number_id AND b."wabaId"=s.waba_id
        ) candidates
      ) b
    ), target_exclusions AS MATERIALIZED (
      SELECT h.*,
        scope_present AND scope_authorized AND line_matches AND wamid_valid AND external_id_matches AND attachment_clear AND conversation_valid AND conversation_open
          AND phone_matches_conflict_free_binding AND source_time_valid AND raw_input_eligible AS legacy_bound_ready,
        scope_present AND scope_authorized AND line_matches AND wamid_valid AND external_id_matches AND attachment_clear AND conversation_valid AND conversation_open
          AND updated_recipient_binding_valid AND source_time_valid AND raw_input_eligible AS updated_bound_ready
      FROM target_health h
    )
    SELECT current_setting('transaction_read_only')='on' AS read_only,
      (SELECT count(*)::int FROM controls) AS live_scope_count,
      EXISTS(SELECT FROM active_scope a CROSS JOIN LATERAL movil_collections_live.authorized(a.scope_ref,a.owner_revision,a.proof_digest)) AS authorized,
      EXISTS(SELECT FROM budget) AS budget_present,
      coalesce((SELECT limit_credits::int FROM budget),0) AS budget_cap,
      coalesce((SELECT spent_credits::int FROM budget),0) AS budget_used,
      coalesce((SELECT (limit_credits-spent_credits)::int FROM budget),0) AS budget_remaining,
      $1::int AS configured_cap,
      EXISTS(SELECT FROM budget WHERE limit_credits=$1) AS budget_cap_matches,
      (SELECT count(*)::int FROM recent_turns) AS recent_inbounds_with_turn,
      (SELECT count(*)::int FROM generic_turns g CROSS JOIN bounds p WHERE g.inbound_at>p.now_at-interval '30 minutes') AS recent_generic_eligible,
      (SELECT count(*)::int FROM recent_attempts) AS recent_dapta_attempts,
      (SELECT count(*)::int FROM recent_attempts WHERE descriptor LIKE 'context_v1:%') AS recent_context_attempts,
      (SELECT count(*)::int FROM recent_attempts WHERE descriptor LIKE 'context_v1:%' AND state='settled') AS recent_context_settled,
      (SELECT count(*)::int FROM recent_attempts WHERE descriptor LIKE 'context_v1:%' AND state='uncertain') AS recent_context_uncertain,
      (SELECT count(*)::int FROM recent_attempts WHERE state='settled') AS recent_dapta_settled,
      (SELECT count(*)::int FROM recent_attempts WHERE state='uncertain') AS recent_dapta_uncertain,
      (SELECT count(*)::int FROM target_health) AS target_generic_eligible,
      (SELECT count(*)::int FROM target_health WHERE short_prompt) AS short_prompt_generic_eligible,
      (SELECT count(*)::int FROM target_health WHERE NOT short_prompt) AS explicit_prompt_generic_eligible,
      (SELECT count(*)::int FROM target_health WHERE projection_present) AS target_projection_present,
      (SELECT count(*)::int FROM target_health WHERE NOT projection_present) AS target_projection_missing,
      (SELECT count(*)::int FROM target_health WHERE dapta_attempted) AS target_dapta_attempted,
      (SELECT count(*)::int FROM target_health WHERE previous_model_attempted) AS target_previous_model_attempted,
      (SELECT count(*)::int FROM target_health WHERE projection_present AND NOT dapta_attempted AND NOT previous_model_attempted) AS target_unattempted_with_projection,
      (SELECT count(*)::int FROM target_health WHERE NOT scope_present) AS target_scope_missing,
      (SELECT count(*)::int FROM target_health WHERE NOT scope_authorized) AS target_scope_unauthorized,
      (SELECT count(*)::int FROM target_health WHERE NOT line_matches) AS target_line_mismatch,
      (SELECT count(*)::int FROM target_health WHERE NOT wamid_valid) AS target_invalid_wamid,
      (SELECT count(*)::int FROM target_health WHERE NOT external_id_matches) AS target_external_id_mismatch,
      (SELECT count(*)::int FROM target_health WHERE NOT attachment_clear) AS target_attachment_present,
      (SELECT count(*)::int FROM target_health WHERE NOT conversation_valid) AS target_invalid_conversation,
      (SELECT count(*)::int FROM target_health WHERE NOT conversation_open) AS target_closed_conversation,
      (SELECT count(*)::int FROM target_health WHERE conversation_phone_missing) AS target_phone_missing,
      (SELECT count(*)::int FROM target_health WHERE NOT conversation_phone_valid) AS target_phone_invalid,
      (SELECT count(*)::int FROM target_health WHERE NOT binding_present) AS target_binding_missing,
      (SELECT count(*)::int FROM target_health WHERE binding_present AND NOT phone_matches_binding) AS target_legacy_phone_binding_mismatch,
      (SELECT count(*)::int FROM target_health WHERE binding_present AND NOT conflict_free_binding) AS target_legacy_binding_conflict,
      (SELECT count(*)::int FROM target_health WHERE opaque_binding_present) AS target_opaque_binding,
      (SELECT count(*)::int FROM target_health WHERE opaque_without_phone_match) AS target_opaque_without_phone_match,
      (SELECT count(*)::int FROM target_health WHERE multiple_exact_bindings) AS target_multiple_bindings,
      (SELECT count(*)::int FROM target_health WHERE same_phone_other_conversation) AS target_binding_other_conversation,
      (SELECT count(*)::int FROM target_health WHERE foreign_scope_binding) AS target_binding_foreign_scope,
      (SELECT count(*)::int FROM target_health WHERE same_scope_alias_conflict) AS target_legacy_binding_alias_conflict,
      (SELECT count(*)::int FROM target_health WHERE updated_recipient_binding_valid) AS target_updated_binding_valid,
      (SELECT count(*)::int FROM target_health WHERE valid_same_scope_aliases) AS target_valid_same_scope_aliases,
      (SELECT count(*)::int FROM target_health WHERE valid_same_scope_aliases AND projection_present) AS target_valid_same_scope_aliases_projected,
      (SELECT count(*)::int FROM target_health WHERE NOT source_time_valid) AS target_source_time_invalid,
      (SELECT count(*)::int FROM target_health WHERE NOT raw_input_eligible) AS target_raw_input_ineligible,
      (SELECT count(*)::int FROM target_health WHERE NOT sanitized_input_eligible) AS target_sanitized_input_ineligible,
      (SELECT count(*)::int FROM target_health WHERE NOT current_history_time_eligible) AS target_history_time_ineligible,
      (SELECT count(*)::int FROM target_exclusions WHERE legacy_bound_ready) AS target_legacy_bound_ready,
      (SELECT count(*)::int FROM target_exclusions WHERE legacy_bound_ready AND sanitized_input_eligible AND current_history_time_eligible AND NOT projection_present) AS target_legacy_bound_ready_projection_missing,
      (SELECT count(*)::int FROM target_exclusions WHERE updated_bound_ready) AS target_updated_bound_ready,
      (SELECT count(*)::int FROM target_exclusions WHERE updated_bound_ready AND sanitized_input_eligible AND current_history_time_eligible AND NOT projection_present) AS target_updated_bound_ready_projection_missing
  `,[configuredCap])
  const result=rows.length===1?rows[0]:null
  if(!result||result.read_only!==true||Object.values(result).some(value=>typeof value!=='boolean'&&(!Number.isSafeInteger(value)||value<0)))
    throw Error('Sara contextual aggregate unavailable')
  return Object.freeze(result)
}
