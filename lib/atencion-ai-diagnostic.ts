import 'server-only'
import { AttentionError, assertAttentionActor, attentionUuid } from '@/lib/atencion-core'
import type { AttentionActor } from '@/lib/atencion-types'

type QueryPort = { query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }> }
type Config = { scopeRef: string; enabled: boolean; learning: boolean; commercial: boolean }
type ReadResult = { status: 'disabled' } | { status: 'ready'; row: unknown }
type Reader = (actor: AttentionActor, conversationId: string, config: Config) => Promise<ReadResult>

const prefix = 'FINSER_MOVIL_COLLECTIONS_LIVE_'
const modes = ['unknown', 'ai', 'human_requested', 'human'] as const
const conversationStatuses = ['pending', 'open', 'closed'] as const
const ownerModes = ['shadow', 'live', 'draining', 'revoked'] as const
const outboxStatuses = ['queued', 'sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'uncertain'] as const
const receiptStatuses = ['PENDING', 'PROCESSING', 'COMPLETED', 'BLOCKED', 'UNKNOWN'] as const
const ages = ['under_10m', '10m_to_23h', 'at_least_23h'] as const
const actionKinds = ['greeting','thanks','clarification','request-document','payment-help','balance','document','handoff','sales','extension','extension-info','extension-confirmation','device-status','native'] as const
type OutboxStatus = typeof outboxStatuses[number]
type BlockerGroup = { kind: 'attention_outbox' | 'receipt_job' | 'automation_outbox'; status: OutboxStatus | typeof receiptStatuses[number]; age: typeof ages[number]; currentInbound: boolean; count: number }
type DiagnosticReason = 'resident_disabled' | 'read_unavailable' | 'owner_inactive' | 'conversation_closed' | 'not_meta_managed' | 'no_inbound' | 'non_native_inbound' | 'outside_reply_window' | 'latest_inbound_mismatch' | 'binding_mismatch' | 'already_answered' | 'prior_turn' | 'blocking_outbox_or_job' | 'human_activity_recent' | 'candidate_rejected' | 'outside_observe_batch' | 'in_observe_batch'

export type AttentionAiDiagnostic = {
  state: 'ready' | 'disabled' | 'unavailable'; reason: DiagnosticReason;
  owner: { mode: typeof ownerModes[number] | null; conflict: boolean | null; scopeActive: boolean } | null;
  conversation: { status: typeof conversationStatuses[number]; mode: typeof modes[number]; assigned: boolean; metaManaged: boolean } | null;
  inbound: { present: boolean; native: boolean; withinWindow: boolean; latestMatches: boolean; bindingMatches: boolean; alreadyAnswered: boolean } | null;
  human: { activityPresent: boolean; recent: boolean; manualReturn: boolean } | null;
  blockers: BlockerGroup[];
  priorTurn: { action: typeof actionKinds[number] | null; outboxStatus: OutboxStatus | null } | null;
  feed: { candidate: boolean; action: typeof actionKinds[number] | null; inObserve: boolean; position: number | null; batchCount: number } | null;
}

function requireAdministrator(actor: AttentionActor) {
  assertAttentionActor(actor)
  if (!actor.central || !actor.admin) throw new AttentionError('El diagnóstico de IA requiere administración central.', 403)
}

/** Central administration has global attention access. The normal detail reader
 * writes a view audit and reads the customer's credit data; this deliberately
 * revalidates that same account and exact conversation without those effects. */
export async function queryAttentionAiDiagnosticRows(db: QueryPort, actor: AttentionActor, id: string, config: Config): Promise<ReadResult> {
  requireAdministrator(actor)
  const conversationId = attentionUuid(id)
  const actorRows = (await db.query<{ allowed: boolean }>(`SELECT EXISTS(SELECT 1 FROM public."Usuario" u
    JOIN public."Rol" r ON r.id=u."rolId" JOIN public."Sede" s ON s.id=u."sedeId" JOIN public."Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo AND s.activa AND a.activo AND upper(trim(a.codigo))='FINSERPAY'
    AND upper(trim(r.nombre))='ADMIN' AND u."sedeId"=$2 AND s."aliadoId"=$3) AS allowed`, [actor.userId,actor.sedeId,actor.aliadoId])).rows
  if (actorRows.length !== 1 || actorRows[0].allowed !== true) throw new AttentionError('La cuenta de atención ya no está autorizada.',403)
  const chat = (await db.query<{ present: boolean }>(`SELECT EXISTS(SELECT 1 FROM public."AttentionConversation" WHERE id=$1::uuid AND channel='whatsapp') AS present`, [conversationId])).rows
  if (chat.length !== 1 || chat[0].present !== true) throw new AttentionError('Conversación de WhatsApp no encontrada.',404)
  if (!config.enabled) return { status: 'disabled' }
  // Match the resident's candidate session flags, always local to this read-only transaction.
  if (config.learning) await db.query("SELECT set_config('finser.sara_learning_mode',$1,true)", ['copy-v1'])
  if (config.commercial) await db.query("SELECT set_config('finser.sofia_commercial_mode',$1,true)", ['v1'])
  const rows = (await db.query(`WITH
  service AS MATERIALIZED (SELECT mode,owner_revision,proof_digest,conflict FROM movil_collections_live.service_state($1)),
  owner_scope AS MATERIALIZED (SELECT s.* FROM service JOIN LATERAL movil_collections_live.authorized($1,service.owner_revision,service.proof_digest) s ON true),
  c AS MATERIALIZED (SELECT id,phone,status,mode,"metaManaged","metaLastInboundAt","assigneeKey","assigneeUserId","assigneeSellerId" FROM public."AttentionConversation" WHERE id=$2::uuid AND channel='whatsapp'),
  m AS MATERIALIZED (SELECT id,"sentAt","metaWamid","metaPhoneNumberId" FROM public."AttentionMessage" WHERE "conversationId"=$2::uuid AND direction='inbound' ORDER BY "sentAt" DESC,id DESC LIMIT 1),
  candidate AS MATERIALIZED (SELECT x.action_kind FROM owner_scope a CROSS JOIN m CROSS JOIN LATERAL movil_collections_live.candidate($1,a.owner_revision,a.proof_digest,m.id,NULL) x),
  feed AS MATERIALIZED (SELECT x.conversation_id,x.inbound_id,x.ordinality::int AS position FROM owner_scope a CROSS JOIN LATERAL movil_collections_live.observe($1,a.owner_revision,a.proof_digest) WITH ORDINALITY x),
  audit AS MATERIALIZED (SELECT action,metadata,"createdAt","userId","sellerId","actorKind" FROM public."AttentionAudit" WHERE "conversationId"=$2::uuid AND action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST') ORDER BY "createdAt" DESC,id DESC LIMIT 1),
  activity AS MATERIALIZED (SELECT
    (SELECT "createdAt" FROM audit) AS audit_at,
    (SELECT max(h."sentAt") FROM public."AttentionMessage" h WHERE h."conversationId"=c.id AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI'
      AND NOT (coalesce(current_setting('finser.sofia_commercial_mode',true)='v1',false) AND h.author IS NOT DISTINCT FROM 'Sofía · MOVIL AI' AND EXISTS(SELECT 1 FROM owner_scope a WHERE movil_collections_live.sofia_confirmed_outbound($1,a.owner_revision,a.proof_digest,c.id,h.id)))) AS message_at,
    (SELECT max(ro."sendStartedAt") FROM movil_collections_live.turn rt JOIN public."AttentionMetaOutbox" ro ON ro.id=rt.outbox_id WHERE rt.conversation_id=c.id AND rt.action_kind='handoff' AND ro.status IN ('accepted','sent','delivered','read')) AS handoff_at
    FROM c),
  manual_return AS (SELECT EXISTS(SELECT 1 FROM c,audit,activity
     WHERE c."assigneeKey"='analyst:51' AND c."assigneeUserId"=51 AND c."assigneeSellerId" IS NULL
       AND audit.action='CONVERSATION_TRANSFER' AND audit.metadata->>'assigneeKey'='analyst:51' AND audit."createdAt"<=clock_timestamp()
       AND audit."actorKind"='user' AND audit."sellerId" IS NULL
       AND (activity.message_at IS NULL OR activity.message_at<audit."createdAt") AND (activity.handoff_at IS NULL OR activity.handoff_at<audit."createdAt")
       AND EXISTS(SELECT 1 FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId" JOIN public."Sede" s ON s.id=u."sedeId" JOIN public."Aliado" a ON a.id=s."aliadoId" WHERE u.id=51 AND lower(trim(u.nombre))='agente ia' AND upper(trim(r.nombre))='ANALISTA_APROBACION' AND u.activo AND s.activa AND a.activo AND upper(trim(a.codigo))='FINSERPAY')
       AND EXISTS(SELECT 1 FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId" JOIN public."Sede" s ON s.id=u."sedeId" JOIN public."Aliado" a ON a.id=s."aliadoId" WHERE u.id=audit."userId" AND upper(trim(r.nombre))='ADMIN' AND u.activo AND s.activa AND a.activo AND upper(trim(a.codigo))='FINSERPAY')) AS valid),
  prior AS (SELECT t.action_kind,o.status FROM m JOIN movil_collections_live.turn t ON t.inbound_id=m.id LEFT JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id),
  blocker_rows AS (
    SELECT 'attention_outbox' AS kind,o.status,o."createdAt" AS created_at,false AS current_inbound FROM public."AttentionMetaOutbox" o WHERE o."conversationId"=$2::uuid AND o.status IN ('queued','sending','uncertain')
    UNION ALL SELECT 'receipt_job',j.status,j."createdAt",coalesce(j."inboundWamid"=m."metaWamid",false) FROM public."AttentionPaymentReceiptJob" j JOIN owner_scope a ON j."phoneNumberId"=a.phone_number_id LEFT JOIN m ON true WHERE j."conversationId"=$2::uuid AND (j."inboundWamid"=m."metaWamid" OR j.status IN ('PENDING','PROCESSING','UNKNOWN'))
    UNION ALL SELECT 'automation_outbox',o.status,o."createdAt",false FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=$2::uuid AND o.status IN ('queued','sending','uncertain')
  ), blocker_groups AS (SELECT kind,status,CASE WHEN created_at>clock_timestamp()-interval '10 minutes' THEN 'under_10m' WHEN created_at>clock_timestamp()-interval '23 hours' THEN '10m_to_23h' ELSE 'at_least_23h' END AS age,current_inbound,count(*)::int AS count FROM blocker_rows GROUP BY 1,2,3,4)
  SELECT
    (SELECT mode FROM service) AS owner_mode,(SELECT conflict FROM service) AS owner_conflict,EXISTS(SELECT 1 FROM owner_scope) AS scope_active,
    c.status,c.mode,(c."assigneeKey" IS NOT NULL OR c."assigneeUserId" IS NOT NULL OR c."assigneeSellerId" IS NOT NULL) AS assigned,c."metaManaged" AS meta_managed,
    m.id IS NOT NULL AS inbound_present,coalesce(m."metaPhoneNumberId"=(SELECT phone_number_id FROM owner_scope) AND m."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND length(m."metaWamid")<=506,false) AS inbound_native,
    coalesce(m."sentAt">=(SELECT paused_at FROM owner_scope) AND m."sentAt"<=clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours',false) AS within_window,
    coalesce(c."metaLastInboundAt"=m."sentAt",false) AS latest_matches,
    (SELECT count(*)=1 FROM owner_scope a JOIN public."AttentionMetaBinding" x ON x."conversationId"=c.id AND x."phoneNumberId"=a.phone_number_id AND x."wabaId"=a.waba_id
      WHERE ((c.phone IS NOT NULL AND x."contactId"~'^[1-9][0-9]{6,14}$' AND c.phone='+'||x."contactId") OR (c.phone IS NULL AND x."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
        AND NOT EXISTS(SELECT 1 FROM public."AttentionMetaBinding" other WHERE other."conversationId"=c.id AND other."phoneNumberId"=a.phone_number_id AND other."wabaId"=a.waba_id AND other."contactId"<>x."contactId" AND other."contactId"!~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')) AS binding_matches,
    EXISTS(SELECT 1 FROM public."AttentionMessage" n WHERE n."conversationId"=c.id AND n.direction='outbound' AND n."sentAt">=m."sentAt") AS already_answered,
    greatest(activity.audit_at,activity.message_at,activity.handoff_at) IS NOT NULL AS activity_present,
    coalesce(NOT (m."sentAt">=greatest(activity.audit_at,activity.message_at,activity.handoff_at)+interval '10 minutes' OR clock_timestamp()>=greatest(m."sentAt",activity.audit_at,activity.message_at,activity.handoff_at)+interval '10 minutes'),false) AND greatest(activity.audit_at,activity.message_at,activity.handoff_at) IS NOT NULL AS activity_recent,
    (SELECT valid FROM manual_return) AS manual_return,
    (SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY kind,status,age,current_inbound),'[]'::jsonb) FROM blocker_groups g) AS blockers,
    EXISTS(SELECT 1 FROM prior) AS prior_exists,(SELECT action_kind FROM prior) AS prior_action,(SELECT status FROM prior) AS prior_outbox_status,
    EXISTS(SELECT 1 FROM candidate) AS candidate,(SELECT action_kind FROM candidate) AS candidate_action,
    EXISTS(SELECT 1 FROM feed WHERE conversation_id=c.id AND inbound_id=m.id) AS in_observe,(SELECT position FROM feed WHERE conversation_id=c.id AND inbound_id=m.id) AS observe_position,(SELECT count(*)::int FROM feed) AS batch_count
  FROM c LEFT JOIN m ON true CROSS JOIN activity`, [config.scopeRef,conversationId])).rows
  if (rows.length !== 1) throw new Error('AI diagnostic aggregate unavailable')
  return { status: 'ready', row: rows[0] }
}

async function readDiagnostic(actor: AttentionActor, id: string, config: Config): Promise<ReadResult> {
  const { default: prisma } = await import('@/lib/prisma')
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const db: QueryPort = { async query<T>(sql: string, values: unknown[] = []) { return { rows: await tx.$queryRawUnsafe<T[]>(sql,...values) } } }
    return queryAttentionAiDiagnosticRows(db, actor, id, config)
  }, { timeout: 10000 })
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isOneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => typeof value === 'string' && list.includes(value as T)
const nullable = <T extends string>(value: unknown,list:readonly T[]): value is T|null => value===null||isOneOf(value,list)
function decode(value: unknown): AttentionAiDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const bools = ['scope_active','assigned','meta_managed','inbound_present','inbound_native','within_window','latest_matches','binding_matches','already_answered','activity_present','activity_recent','manual_return','prior_exists','candidate','in_observe']
  if (bools.some(key=>typeof row[key]!=='boolean') || !(row.owner_conflict===null||typeof row.owner_conflict==='boolean') || !nullable(row.owner_mode,ownerModes)
      || !isOneOf(row.status,conversationStatuses)||!isOneOf(row.mode,modes)||!nullable(row.prior_action,actionKinds)||!nullable(row.prior_outbox_status,outboxStatuses)||!nullable(row.candidate_action,actionKinds)
      || !isCount(row.batch_count)||row.batch_count>20||!(row.observe_position===null||(isCount(row.observe_position)&&row.observe_position>=1&&row.observe_position<=row.batch_count))
      || !Array.isArray(row.blockers)||row.blockers.length>54) return null
  if (row.in_observe !== (row.observe_position!==null) || (row.in_observe && !row.candidate) || row.candidate !== (row.candidate_action!==null) || row.prior_exists !== (row.prior_action!==null)) return null
  const groups: BlockerGroup[] = []
  const keys = new Set<string>()
  for (const raw of row.blockers) {
    if (!raw || typeof raw!=='object'||Array.isArray(raw)) return null
    const { kind,status,age,current_inbound:currentInbound,count }=raw as Record<string,unknown>
    if (!isOneOf(kind,['attention_outbox','receipt_job','automation_outbox'] as const) || !isOneOf(age,ages)||typeof currentInbound!=='boolean'||!isCount(count)||count<1
       || (kind==='receipt_job'?!isOneOf(status,receiptStatuses):!isOneOf(status,['queued','sending','uncertain'] as const)) || (kind!=='receipt_job'&&currentInbound)) return null
    const key=[kind,status,age,currentInbound].join(':'); if(keys.has(key))return null;keys.add(key)
    groups.push({kind,status:status as BlockerGroup['status'],age,currentInbound,count})
  }
  const reason: DiagnosticReason = !row.scope_active ? 'owner_inactive' : row.in_observe ? 'in_observe_batch' : row.prior_exists ? 'prior_turn' : row.candidate ? 'outside_observe_batch' : row.status==='closed' ? 'conversation_closed' : !row.meta_managed ? 'not_meta_managed' : !row.inbound_present ? 'no_inbound' : !row.inbound_native ? 'non_native_inbound' : !row.within_window ? 'outside_reply_window' : !row.latest_matches ? 'latest_inbound_mismatch' : !row.binding_matches ? 'binding_mismatch' : row.already_answered ? 'already_answered' : groups.length ? 'blocking_outbox_or_job' : row.activity_recent && !row.manual_return ? 'human_activity_recent' : 'candidate_rejected'
  // Only selected, validated aggregate values are returned; never spread database rows.
  return { state:'ready',reason,
    owner:{mode:row.owner_mode,conflict:row.owner_conflict,scopeActive:row.scope_active===true},
    conversation:{status:row.status,mode:row.mode,assigned:row.assigned===true,metaManaged:row.meta_managed===true},
    inbound:{present:row.inbound_present===true,native:row.inbound_native===true,withinWindow:row.within_window===true,latestMatches:row.latest_matches===true,bindingMatches:row.binding_matches===true,alreadyAnswered:row.already_answered===true},
    human:{activityPresent:row.activity_present===true,recent:row.activity_recent===true,manualReturn:row.manual_return===true},
    blockers:groups,priorTurn:row.prior_exists?{action:row.prior_action,outboxStatus:row.prior_outbox_status}:null,
    feed:row.scope_active?{candidate:row.candidate===true,action:row.candidate_action,inObserve:row.in_observe===true,position:row.observe_position,batchCount:row.batch_count}:null }
}

export async function loadAttentionAiDiagnostic(actor: AttentionActor, id: string, options: {env?: NodeJS.ProcessEnv; read?: Reader} = {}): Promise<AttentionAiDiagnostic> {
  requireAdministrator(actor)
  const conversationId = attentionUuid(id), env = options.env ?? process.env
  const scopeRef = env[prefix+'SCOPE_REF']??''
  const config: Config = { scopeRef,enabled:/^MCOL-S-[a-f0-9]{32}$/.test(scopeRef)&&env[prefix+'ENABLED']==='true'&&env[prefix+'RESIDENT_ENABLED']==='true'&&env[prefix+'DISPATCHER']==='finser-resident',learning:env[prefix+'LEARNING_ENABLED']==='true',commercial:env[prefix+'SOFIA_COMMERCIAL_ENABLED']==='true' }
  const empty = (state:'disabled'|'unavailable',reason:'resident_disabled'|'read_unavailable'): AttentionAiDiagnostic => ({state,reason,owner:null,conversation:null,inbound:null,human:null,blockers:[],priorTurn:null,feed:null})
  try {
    const result = await (options.read??readDiagnostic)(actor,conversationId,config)
    return result.status==='disabled'?empty('disabled','resident_disabled'):decode(result.row)??empty('unavailable','read_unavailable')
  } catch (error) {
    if (error instanceof AttentionError && [403,404].includes(error.status)) throw error
    return empty('unavailable','read_unavailable')
  }
}
