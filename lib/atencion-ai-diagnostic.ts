import 'server-only'
import { AttentionError, assertAttentionActor, attentionUuid } from '@/lib/atencion-core'
import type { AttentionActor } from '@/lib/atencion-types'

type QueryPort = { query<T>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>; execute?(sql:string):Promise<unknown> }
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
const readCodes = ['ready','not_checked','query_cancelled','lock_unavailable','permission_denied','relation_missing','column_missing','function_missing','internal_error','read_unavailable'] as const
type ReadCode = typeof readCodes[number]
type DiagnosticReason = 'resident_disabled' | 'read_unavailable' | 'owner_inactive' | 'conversation_closed' | 'not_meta_managed' | 'no_inbound' | 'non_native_inbound' | 'outside_reply_window' | 'latest_inbound_mismatch' | 'binding_mismatch' | 'already_answered' | 'prior_turn' | 'blocking_outbox_or_job' | 'human_activity_recent' | 'candidate_rejected' | 'candidate_eligible' | 'candidate_unavailable'

export type AttentionAiDiagnostic = {
  state: 'ready' | 'disabled' | 'unavailable'; reason: DiagnosticReason;
  factsStatus: ReadCode;
  owner: { mode: typeof ownerModes[number] | null; conflict: boolean | null; scopeActive: boolean | null; scopeRecordActive: boolean } | null;
  conversation: { status: typeof conversationStatuses[number]; mode: typeof modes[number]; assigned: boolean; metaManaged: boolean } | null;
  inbound: { present: boolean; native: boolean; withinWindow: boolean; latestMatches: boolean; bindingMatches: boolean; alreadyAnswered: boolean } | null;
  human: { activityPresent: boolean; recent: boolean; manualReturn: boolean; mayIncludeSales: boolean } | null;
  blockers: BlockerGroup[];
  priorTurn: { action: typeof actionKinds[number] | null; outboxStatus: OutboxStatus | null } | null;
  feed: { candidate: boolean | null; action: typeof actionKinds[number] | null; candidateStatus: ReadCode; inObserve: null; position: null; batchCount: null } | null;
}

/** Only a fixed category is exposed, including Prisma's wrapped PostgreSQL code. */
function readCode(error:unknown):ReadCode {
  if(!error||typeof error!=='object')return 'read_unavailable'
  const e=error as {code?:unknown;meta?:{code?:unknown;driverAdapterError?:{cause?:{originalCode?:unknown}}};cause?:{code?:unknown;originalCode?:unknown}}
  const codes:Record<string,ReadCode>={'57014':'query_cancelled','55P03':'lock_unavailable','42501':'permission_denied','42P01':'relation_missing','42703':'column_missing','42883':'function_missing','XX000':'internal_error'}
  for(const code of [e.code,e.meta?.code,e.meta?.driverAdapterError?.cause?.originalCode,e.cause?.originalCode,e.cause?.code])if(typeof code==='string'&&Object.hasOwn(codes,code))return codes[code]
  return 'read_unavailable'
}

const command=(db:QueryPort,sql:string)=>db.execute?db.execute(sql):db.query(sql)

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
  await command(db,"SET LOCAL statement_timeout='3000ms'")
  await command(db,"SET LOCAL lock_timeout='1000ms'")
  await command(db,'SET LOCAL jit=off')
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
  // Exact-chat facts avoid global owner/activity checks and the shared observe feed.
  const rows = (await db.query<Record<string, unknown>>(`WITH
  control AS MATERIALIZED (SELECT mode,owner_revision,proof_digest,conflict_at FROM movil_collections_live.control WHERE scope_ref=$1),
  owner_scope AS MATERIALIZED (SELECT s.* FROM movil_collections_live.scope s WHERE s.scope_ref=$1),
  c AS MATERIALIZED (SELECT id,phone,status,mode,"metaManaged","metaLastInboundAt","assigneeKey","assigneeUserId","assigneeSellerId" FROM public."AttentionConversation" WHERE id=$2::uuid AND channel='whatsapp'),
  m AS MATERIALIZED (SELECT id,"sentAt","metaWamid","metaPhoneNumberId" FROM public."AttentionMessage" WHERE "conversationId"=$2::uuid AND direction='inbound' ORDER BY "sentAt" DESC,id DESC LIMIT 1),
  audit AS MATERIALIZED (SELECT action,metadata,"createdAt","userId","sellerId","actorKind" FROM public."AttentionAudit" WHERE "conversationId"=$2::uuid AND action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST') ORDER BY "createdAt" DESC,id DESC LIMIT 1),
  activity AS MATERIALIZED (SELECT
    (SELECT "createdAt" FROM audit) AS audit_at,
    (SELECT max(h."sentAt") FROM public."AttentionMessage" h WHERE h."conversationId"=c.id AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI') AS message_at,
    EXISTS(SELECT 1 FROM public."AttentionMessage" h WHERE h."conversationId"=c.id AND h.direction='outbound' AND h.author='Sofía · MOVIL AI') AS sales_present,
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
    (SELECT mode FROM control) AS owner_mode,EXISTS(SELECT 1 FROM owner_scope a JOIN control g ON g.owner_revision=a.owner_revision AND g.proof_digest=a.proof_digest WHERE g.mode='live' AND g.conflict_at IS NULL AND a.revoked_at IS NULL AND a.observed_at<=clock_timestamp() AND a.valid_until>clock_timestamp()) AS scope_record_active,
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
    (SELECT valid FROM manual_return) AS manual_return,activity.sales_present AND coalesce(current_setting('finser.sofia_commercial_mode',true)='v1',false) AS may_include_sales,
    (SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY kind,status,age,current_inbound),'[]'::jsonb) FROM blocker_groups g) AS blockers,
    EXISTS(SELECT 1 FROM prior) AS prior_exists,(SELECT action_kind FROM prior) AS prior_action,(SELECT status FROM prior) AS prior_outbox_status
  FROM c LEFT JOIN m ON true CROSS JOIN activity`, [config.scopeRef,conversationId])).rows
  if (rows.length !== 1) throw new Error('AI diagnostic aggregate unavailable')
  const facts=rows[0]
  // The exact candidate may encounter a global conflict/authority check; its
  // statement has a separate timeout and cannot erase already-read chat facts.
  await command(db,'SAVEPOINT ai_diagnostic_candidate')
  try {
    const result=(await db.query<Record<string,unknown>>(`WITH service AS MATERIALIZED (SELECT mode,owner_revision,proof_digest,conflict FROM movil_collections_live.service_state($1)),
      owner_scope AS MATERIALIZED (SELECT s.* FROM service JOIN LATERAL movil_collections_live.authorized($1,service.owner_revision,service.proof_digest) s ON true),
      m AS MATERIALIZED (SELECT id FROM public."AttentionMessage" WHERE "conversationId"=$2::uuid AND direction='inbound' ORDER BY "sentAt" DESC,id DESC LIMIT 1),
      candidate AS MATERIALIZED (SELECT x.action_kind FROM owner_scope a CROSS JOIN m CROSS JOIN LATERAL movil_collections_live.candidate($1,a.owner_revision,a.proof_digest,m.id,NULL) x)
      SELECT (SELECT conflict FROM service) AS owner_conflict,EXISTS(SELECT 1 FROM owner_scope) AS scope_active,
        EXISTS(SELECT 1 FROM candidate) AS candidate,(SELECT action_kind FROM candidate) AS candidate_action`,[config.scopeRef,conversationId])).rows
    if(result.length!==1)throw new Error('Candidate diagnostic unavailable')
    await command(db,'RELEASE SAVEPOINT ai_diagnostic_candidate')
    return {status:'ready',row:{...facts,...result[0],candidate_status:'ready'}}
  } catch(error) {
    await command(db,'ROLLBACK TO SAVEPOINT ai_diagnostic_candidate')
    await command(db,'RELEASE SAVEPOINT ai_diagnostic_candidate')
    return {status:'ready',row:{...facts,owner_conflict:null,scope_active:null,candidate:null,candidate_action:null,candidate_status:readCode(error)}}
  }
}

async function readDiagnostic(actor: AttentionActor, id: string, config: Config): Promise<ReadResult> {
  const { default: prisma } = await import('@/lib/prisma')
  return prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    const db: QueryPort = { async query<T>(sql: string, values: unknown[] = []) { return { rows: await tx.$queryRawUnsafe<T[]>(sql,...values) } }, execute:sql=>tx.$executeRawUnsafe(sql) }
    return queryAttentionAiDiagnosticRows(db, actor, id, config)
  }, { timeout: 10000 })
}

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const isOneOf = <T extends string>(value: unknown, list: readonly T[]): value is T => typeof value === 'string' && list.includes(value as T)
const nullable = <T extends string>(value: unknown,list:readonly T[]): value is T|null => value===null||isOneOf(value,list)
function decode(value: unknown): AttentionAiDiagnostic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const bools = ['scope_record_active','assigned','meta_managed','inbound_present','inbound_native','within_window','latest_matches','binding_matches','already_answered','activity_present','activity_recent','manual_return','may_include_sales','prior_exists']
  if (bools.some(key=>typeof row[key]!=='boolean') || !(row.owner_conflict===null||typeof row.owner_conflict==='boolean') || !(row.scope_active===null||typeof row.scope_active==='boolean') || !(row.candidate===null||typeof row.candidate==='boolean') || !nullable(row.owner_mode,ownerModes)
      || !isOneOf(row.status,conversationStatuses)||!isOneOf(row.mode,modes)||!nullable(row.prior_action,actionKinds)||!nullable(row.prior_outbox_status,outboxStatuses)||!nullable(row.candidate_action,actionKinds)
      || !isOneOf(row.candidate_status,readCodes)
      || !Array.isArray(row.blockers)||row.blockers.length>54) return null
  if ((row.candidate===true)!==(row.candidate_action!==null) || row.prior_exists !== (row.prior_action!==null) || (row.candidate_status==='ready')!==(row.candidate!==null&&row.scope_active!==null)) return null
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
  let reason: DiagnosticReason
  if(row.scope_active===false||!row.scope_record_active)reason='owner_inactive'
  else if(row.prior_exists)reason='prior_turn'
  else if(row.candidate===true)reason='candidate_eligible'
  else if(row.status==='closed')reason='conversation_closed'
  else if(!row.meta_managed)reason='not_meta_managed'
  else if(!row.inbound_present)reason='no_inbound'
  else if(!row.inbound_native)reason='non_native_inbound'
  else if(!row.within_window)reason='outside_reply_window'
  else if(!row.latest_matches)reason='latest_inbound_mismatch'
  else if(!row.binding_matches)reason='binding_mismatch'
  else if(row.already_answered)reason='already_answered'
  else if(row.candidate===null)reason='candidate_unavailable'
  else if(groups.length)reason='blocking_outbox_or_job'
  else if(row.activity_recent&&!row.manual_return&&!row.may_include_sales)reason='human_activity_recent'
  else reason='candidate_rejected'
  // Only selected, validated aggregate values are returned; never spread database rows.
  return { state:'ready',reason,factsStatus:'ready',
    owner:{mode:row.owner_mode,conflict:row.owner_conflict,scopeActive:row.scope_active,scopeRecordActive:row.scope_record_active===true},
    conversation:{status:row.status,mode:row.mode,assigned:row.assigned===true,metaManaged:row.meta_managed===true},
    inbound:{present:row.inbound_present===true,native:row.inbound_native===true,withinWindow:row.within_window===true,latestMatches:row.latest_matches===true,bindingMatches:row.binding_matches===true,alreadyAnswered:row.already_answered===true},
    human:{activityPresent:row.activity_present===true,recent:row.activity_recent===true,manualReturn:row.manual_return===true,mayIncludeSales:row.may_include_sales===true},
    blockers:groups,priorTurn:row.prior_exists?{action:row.prior_action,outboxStatus:row.prior_outbox_status}:null,
    feed:{candidate:row.candidate,action:row.candidate_action,candidateStatus:row.candidate_status,inObserve:null,position:null,batchCount:null} }
}

export async function loadAttentionAiDiagnostic(actor: AttentionActor, id: string, options: {env?: NodeJS.ProcessEnv; read?: Reader} = {}): Promise<AttentionAiDiagnostic> {
  requireAdministrator(actor)
  const conversationId = attentionUuid(id), env = options.env ?? process.env
  const scopeRef = env[prefix+'SCOPE_REF']??''
  const config: Config = { scopeRef,enabled:/^MCOL-S-[a-f0-9]{32}$/.test(scopeRef)&&env[prefix+'ENABLED']==='true'&&env[prefix+'RESIDENT_ENABLED']==='true'&&env[prefix+'DISPATCHER']==='finser-resident',learning:env[prefix+'LEARNING_ENABLED']==='true',commercial:env[prefix+'SOFIA_COMMERCIAL_ENABLED']==='true' }
  const empty = (state:'disabled'|'unavailable',reason:'resident_disabled'|'read_unavailable',factsStatus:ReadCode='not_checked'): AttentionAiDiagnostic => ({state,reason,factsStatus,owner:null,conversation:null,inbound:null,human:null,blockers:[],priorTurn:null,feed:null})
  try {
    const result = await (options.read??readDiagnostic)(actor,conversationId,config)
    return result.status==='disabled'?empty('disabled','resident_disabled'):decode(result.row)??empty('unavailable','read_unavailable','read_unavailable')
  } catch (error) {
    if (error instanceof AttentionError && [403,404].includes(error.status)) throw error
    return empty('unavailable','read_unavailable',readCode(error))
  }
}
