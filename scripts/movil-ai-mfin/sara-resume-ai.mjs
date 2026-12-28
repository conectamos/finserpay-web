// Returning a chat to the institutional AI analyst is an explicit, auditable
// reassignment, not a human claim. The roster's documented AI account is 51.
// A real, unanswered enquiry may also resume after ten minutes without
// human activity, without requiring the client to write another message.
const signature = 'movil_collections_live.candidate(text,text,text,uuid,uuid)'
const policyJoin = 'CROSS JOIN LATERAL movil_collections_live.policy(m.text,m.attachment) policy'
const oldMode = "AND (c.mode IN ('unknown','ai','human') OR"
const oldRecovery = "c.mode='human_requested' AND policy.action_kind IN ('payment-help','request-document','balance','greeting')"
const oldAudit = `AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=c.id
   AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')
   AND h."createdAt">=m."sentAt"-interval '30 minutes')`
const oldOutbound = `AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=c.id
   AND h.direction='outbound' AND h."sentAt">=m."sentAt"-interval '30 minutes'
   AND h.author IS DISTINCT FROM 'Sara · MOVIL AI')`

const resumeJoin = `
 LEFT JOIN LATERAL (
   SELECT last_handling."createdAt" AS resumed_at
   FROM (
     SELECT h.action,h.metadata,h."createdAt",h."userId",h."sellerId",h."actorKind"
     FROM public."AttentionAudit" h
     WHERE h."conversationId"=c.id
       AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')
     ORDER BY h."createdAt" DESC,h.id DESC LIMIT 1
   ) last_handling
   WHERE c."assigneeKey"='analyst:51' AND c."assigneeUserId"=51 AND c."assigneeSellerId" IS NULL
     AND last_handling.action='CONVERSATION_TRANSFER'
     AND last_handling.metadata->>'assigneeKey'='analyst:51'
     AND last_handling."createdAt"<=clock_timestamp()
     AND last_handling."actorKind"='user' AND last_handling."sellerId" IS NULL
     AND EXISTS(SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
       JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
       WHERE u.id=51 AND lower(trim(u.nombre))='agente ia'
       AND upper(trim(r.nombre))='ANALISTA_APROBACION'
       AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY')
     AND EXISTS(SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
       JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
       WHERE u.id=last_handling."userId" AND upper(trim(r.nombre))='ADMIN'
       AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY')
 ) return_to_ia ON true
 LEFT JOIN LATERAL (
   SELECT
     (SELECT max(h."createdAt") FROM public."AttentionAudit" h WHERE h."conversationId"=c.id
       AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')) AS audit_at,
     (SELECT max(h."sentAt") FROM public."AttentionMessage" h WHERE h."conversationId"=c.id
       AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI') AS message_at,
     (SELECT max(ro."sendStartedAt") FROM movil_collections_live.turn rt
       JOIN public."AttentionMetaOutbox" ro ON ro.id=rt.outbox_id
       WHERE rt.conversation_id=c.id AND rt.action_kind='handoff'
       AND ro.status IN ('accepted','sent','delivered','read')) AS handoff_at
 ) handling ON true
 CROSS JOIN LATERAL (
   SELECT greatest(handling.audit_at,handling.message_at) AS human_at,
     greatest(handling.audit_at,handling.message_at,handling.handoff_at) AS last_at
 ) activity`
const unassigned = `c."assigneeKey" IS NULL AND c."assigneeUserId" IS NULL AND c."assigneeSellerId" IS NULL`
const support = `policy.action_kind IN ('payment-help','request-document','balance','greeting','clarification','thanks')`
const manualReturn = `return_to_ia.resumed_at IS NOT NULL
   AND (handling.message_at IS NULL OR handling.message_at<return_to_ia.resumed_at)
   AND (handling.handoff_at IS NULL OR handling.handoff_at<return_to_ia.resumed_at)`
const agedActivity = `activity.last_at IS NOT NULL AND
   (m."sentAt">=activity.last_at+interval '10 minutes' OR
    clock_timestamp()>=greatest(m."sentAt",activity.last_at)+interval '10 minutes')`
const resumeMode = `AND (
 (c.mode IN ('unknown','ai') AND ${unassigned} AND (activity.last_at IS NULL OR (${agedActivity}))) OR
 (c.mode IN ('unknown','ai','human','human_requested') AND ${support} AND ${manualReturn}) OR
 (c.mode IN ('unknown','ai','human','human_requested') AND ${support} AND ${agedActivity}) OR`
const resumeRecovery = `c.mode='human_requested' AND
   ${unassigned} AND activity.human_at IS NULL AND
   (policy.action_kind IN ('payment-help','request-document','balance','greeting')
    OR (policy.action_kind='clarification' AND trim(m.text) IN ('?','¿','??')))`
const resumeAudit = `-- Human handling is checked by the explicit-return and inactivity gates above.`
const resumeOutbound = `-- Manual outbound activity is checked there as well; the latest-message guard below remains mandatory.`

function once(sql, before, after) {
  if (sql.split(before).length !== 2) throw Error('Unexpected Sara reassignment migration baseline')
  return sql.replace(before, () => after)
}

// The caller already holds the installation transaction. Replacing only the
// exact known function body retains all ACLs, locks, identity and outbox gates.
export async function installSaraResumeAI(db) {
  const read = async () => (await db.query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[signature])).rows[0].ddl.replaceAll('\r\n','\n')
  const original = await read()
  // Later releases exclude only authenticated Sofía sales replies from the human activity clock.
  const salesActivity = " AND NOT (coalesce(current_setting('finser.sofia_commercial_mode',true)='v1',false) AND h.author IS NOT DISTINCT FROM 'Sofía · MOVIL AI' AND movil_collections_live.sofia_confirmed_outbound(s,rev,proof,c.id,h.id))"
  const installed = value => [resumeJoin,resumeMode,resumeRecovery,resumeAudit,resumeOutbound].every(fragment => value.replace(salesActivity,'').includes(fragment))
  if(installed(original)) return
  if(original.includes('return_to_ia')) throw Error('Incomplete Sara reassignment migration')
  let sql=once(original,policyJoin,policyJoin+resumeJoin)
  for(const [before,after] of [[oldMode,resumeMode],[oldRecovery,resumeRecovery],[oldAudit,resumeAudit],[oldOutbound,resumeOutbound]])sql=once(sql,before,after)
  await db.query(sql)
  if(!installed(await read())) throw Error('Sara reassignment migration not verified')
}
