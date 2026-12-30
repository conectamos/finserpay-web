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
    ), recent_turns AS MATERIALIZED (
      SELECT t.inbound_id,t.action_kind,t.source_digest,t.document_digest,m.text AS inbound_text,o.text AS outgoing_text,
        a.scope_ref,a.owner_revision,a.proof_digest,
        movil_collections_model.native_digest(m."metaPhoneNumberId",m."metaWamid") AS native_digest
      FROM active_scope a JOIN movil_collections_live.turn t USING(scope_ref,owner_revision,proof_digest)
      JOIN public."AttentionMessage" m ON m.id=t.inbound_id AND m.direction='inbound'
      JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
      CROSS JOIN bounds p
      WHERE m."sentAt">p.now_at-interval '30 minutes' AND m."sentAt"<=p.now_at
    ), generic_turns AS MATERIALIZED (
      SELECT r.* FROM recent_turns r WHERE r.source_digest IS NULL AND r.document_digest IS NULL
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
        EXISTS(SELECT FROM movil_collections_model.attempt x WHERE x.native_digest=t.native_digest) AS previous_model_attempted
      FROM target_turns t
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
      (SELECT count(*)::int FROM generic_turns) AS recent_generic_eligible,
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
      (SELECT count(*)::int FROM target_health WHERE projection_present AND NOT dapta_attempted AND NOT previous_model_attempted) AS target_unattempted_with_projection
  `,[configuredCap])
  const result=rows.length===1?rows[0]:null
  if(!result||result.read_only!==true||Object.values(result).some(value=>typeof value!=='boolean'&&(!Number.isSafeInteger(value)||value<0)))
    throw Error('Sara contextual aggregate unavailable')
  return Object.freeze(result)
}
