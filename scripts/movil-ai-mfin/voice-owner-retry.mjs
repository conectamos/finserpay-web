import {createHash} from 'node:crypto'
import {verifyVoiceCollections} from './voice-collections-install.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const fail=stage=>new Error(`FINSER_AUDIO_RETRY_${stage}`)
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const hex64=/^[a-f0-9]{64}$/
const policyDigest=hash('finser-owner-exact-second-native-audio-chat-approval-v1')
const signature={native:'movil_audio.native_candidate(text,text,text,uuid,uuid)',
  candidate:'movil_collections_live.candidate(text,text,text,uuid,uuid)',start:'movil_collections_live.start_send(text,text,text,uuid,uuid)',
  source:'movil_audio.source_for_route(text,text,text,uuid,uuid)',enqueue:'movil_audio.enqueue(text,text,text,uuid)',
  discover:'movil_audio.discover(text,text,text)',match:'movil_audio.owner_retry_match(text,text,text,uuid)',
  authority:'movil_audio.voice_authority(text,text,text,uuid,uuid)'}

export function ownerRetryConfig(env,base,now=Date.now()){
  const config={...base,markerId:env.FINSER_MOVIL_AUDIO_RETRY_IDENTITY_MARKER_ID,previousAudioId:env.FINSER_MOVIL_AUDIO_RETRY_PREVIOUS_AUDIO_ID,
    previousReplyId:env.FINSER_MOVIL_AUDIO_RETRY_PREVIOUS_REPLY_ID,targetId:env.FINSER_MOVIL_AUDIO_RETRY_TARGET_ID,
    approvalDigest:env.FINSER_MOVIL_AUDIO_RETRY_APPROVAL_DIGEST,approvedAt:env.FINSER_MOVIL_AUDIO_RETRY_APPROVED_AT,
    retryExpiresAt:env.FINSER_MOVIL_AUDIO_RETRY_EXPIRES_AT,phase:env.FINSER_MOVIL_AUDIO_RETRY_PHASE}
  const ids=[config.markerId,config.previousAudioId,config.previousReplyId,config.targetId]
  const approved=Date.parse(config.approvedAt),expires=Date.parse(config.retryExpiresAt)
  const canonical=(value,parsed)=>Number.isFinite(parsed)&&new Date(parsed).toISOString()===value
  if(!['install','activate'].includes(config.phase)||ids.some(id=>!uuid.test(id??''))||new Set(ids).size!==4||
    !hex64.test(config.approvalDigest??'')||/^0+$/.test(config.approvalDigest)||
    !canonical(config.approvedAt,approved)||!canonical(config.retryExpiresAt,expires)||approved>now||expires<=now||
    expires>approved+2*60*60*1000||expires>Date.parse(base.expiresAt))throw fail('CONFIGURATION')
  return config
}

// The earlier marker is identity provenance at the time of the NEW owner
// directive. Its previous consent is never extended or reused.
const evidenceSql=`SELECT g.owner_revision,g.proof_digest,m."conversationId" AS conversation_id,
    m."metaWamid" AS native_wamid,m.attachment->>'mediaId' AS media_id,
    CASE WHEN m.attachment->>'sha256'~'^[A-Fa-f0-9]{64}$' THEN lower(m.attachment->>'sha256')
      ELSE encode(decode(m.attachment->>'sha256','base64'),'hex') END AS source_sha256,
    (SELECT count(*)::int FROM movil_audio.job) AS jobs,
    (SELECT count(*)::int FROM movil_audio.consent) AS consents,
    EXISTS(SELECT FROM movil_audio.job j JOIN movil_audio.consent v ON v.grant_ref=j.grant_ref
      WHERE j.scope_ref=g.scope_ref AND j.owner_revision=g.owner_revision AND j.proof_digest=g.proof_digest
      AND j.conversation_id=c.id AND j.inbound_id=prior.id AND j.status='rejected' AND j.finished_at IS NOT NULL
      AND j.failure_code IS NOT NULL AND j.failure_code NOT IN ('stop','possible-stop','sensitive')
      AND v.scope_ref=g.scope_ref AND v.conversation_id=c.id AND v.owner_revision=g.owner_revision
      AND v.proof_digest=g.proof_digest AND v.native_inbound_id=marker.id AND v.native_wamid=marker."metaWamid"
      AND v.revoked_at IS NULL) AS prior_job_ok
  FROM movil_audio.gate g
  JOIN LATERAL movil_collections_live.authorized(g.scope_ref,g.owner_revision,g.proof_digest) a ON true
  JOIN public."AttentionMessage" m ON m.id=$6::uuid AND m.direction='inbound' AND m."metaPhoneNumberId"=a.phone_number_id
  JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged"
    AND c.phone='+'||g.recipient_key AND c.status<>'closed' AND c."metaLastInboundAt"=m."sentAt"
  JOIN LATERAL (SELECT min(b."contactId") AS contact FROM public."AttentionMetaBinding" b
    WHERE b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id AND b."contactId"=g.recipient_key
      AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" other WHERE other."conversationId"=c.id
        AND other."phoneNumberId"=a.phone_number_id AND other."wabaId"=a.waba_id AND other."contactId"<>b."contactId"
        AND other."contactId"!~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$') HAVING count(*)=1) b
    ON b.contact=g.recipient_key
  JOIN public."AttentionMessage" marker ON marker.id=$3::uuid AND marker."conversationId"=c.id AND marker.direction='inbound'
  JOIN public."AttentionMessage" prior ON prior.id=$4::uuid AND prior."conversationId"=c.id AND prior.direction='inbound'
  JOIN movil_collections_live.turn t ON t.inbound_id=prior.id AND t.scope_ref=g.scope_ref AND t.conversation_id=c.id
    AND t.owner_revision=g.owner_revision AND t.proof_digest=g.proof_digest AND t.action_kind='clarification'
  JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=c.id AND o."messageId"=$5::uuid
    AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
    AND o."contactId"=g.recipient_key AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id
    AND o.status IN ('delivered','read') AND o.text='Recibí tu audio, pero no lo pude entender con claridad. ¿Puedes escribir tu consulta?'
  JOIN public."AttentionMessage" reply ON reply.id=o."messageId" AND reply."conversationId"=c.id AND reply.direction='outbound'
    AND reply.text=o.text AND reply.author=o."authorName" AND reply."metaWamid"=o.wamid
  WHERE g.scope_ref=$1 AND g.recipient_key=$2 AND g.approved AND g.approved_at<=marker."sentAt"
    AND g.expires_at>= $8::timestamptz AND $7::timestamptz<=clock_timestamp() AND $8::timestamptz>clock_timestamp()
    AND $8::timestamptz<=$7::timestamptz+interval '2 hours'
    AND a.phone_number_id='1162059967000416' AND a.waba_id='2148284059050848'
    AND marker.text='AUTORIZO PRUEBA DE AUDIO MOVIL AI' AND (marker.attachment IS NULL OR marker.attachment='null'::jsonb)
    AND marker."sentAt"<prior."sentAt" AND prior."sentAt"<=reply."sentAt" AND reply."sentAt"<m."sentAt"
    AND m."sentAt"<=$7::timestamptz AND $7::timestamptz<marker."sentAt"+interval '20 minutes'
    AND marker."metaPhoneNumberId"=a.phone_number_id AND prior."metaPhoneNumberId"=a.phone_number_id
    AND reply."metaPhoneNumberId"=a.phone_number_id
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" x WHERE x."conversationId"=c.id AND x.direction='inbound'
      AND ((x."sentAt",x.id)>(m."sentAt",m.id) OR ((x."sentAt",x.id)>(marker."sentAt",marker.id)
      AND (x."sentAt",x.id)<(m."sentAt",m.id) AND x.id<>prior.id)))
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" x WHERE x."conversationId"=c.id AND x.direction='outbound' AND x."sentAt">=m."sentAt")
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" x WHERE x.id IN (marker.id,prior.id,reply.id,m.id)
      AND (x."metaWamid" IS NULL OR x."metaWamid"!~'^wamid\\.[A-Za-z0-9_+/=.-]+$' OR length(x."metaWamid")>506
      OR x."externalId" IS DISTINCT FROM 'meta:'||x."metaWamid"))
    AND prior.text='' AND prior.attachment->>'kind'='audio'
    AND m.text='' AND m.attachment->>'kind'='audio' AND m.attachment->>'mimeType'='audio/ogg'
    AND m.attachment->>'mediaId'~'^[0-9]{5,30}$' AND m.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
    AND NOT EXISTS(SELECT FROM public."AttentionMetaOutbox" x WHERE x."conversationId"=c.id AND x.status IN ('queued','sending','uncertain'))
    AND NOT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" x WHERE x."conversationId"=c.id AND x.status IN ('queued','sending','uncertain'))
    AND NOT EXISTS(SELECT FROM public."AttentionPaymentReceiptJob" x WHERE x."conversationId"=c.id AND x.status IN ('PENDING','PROCESSING','UNKNOWN'))
    AND NOT EXISTS(SELECT FROM movil_collections_live.turn x WHERE x.inbound_id=m.id)`

const params=c=>[c.scopeRef,c.recipient,c.markerId,c.previousAudioId,c.previousReplyId,c.targetId,c.approvedAt,c.retryExpiresAt]
export async function verifyOwnerRetrySource(db,config){
  const rows=(await db.query(evidenceSql,params(config))).rows
  const row=rows[0]
  if(rows.length!==1||!row||!((row.jobs===0&&row.consents===0)||(row.jobs===1&&row.consents===1&&row.prior_job_ok===true))||
    !hex64.test(row.source_sha256??''))throw fail('SOURCE')
  return row
}

export async function verifyRetryInstallationState(db,config){
  const rows=(await db.query(`SELECT (SELECT count(*)::int FROM movil_audio.job) AS jobs,
    (SELECT count(*)::int FROM movil_audio.consent) AS consents,
    NOT EXISTS(SELECT FROM movil_audio.job j WHERE j.status NOT IN ('ready','rejected') OR j.scope_ref<>g.scope_ref OR
      j.owner_revision<>g.owner_revision OR j.proof_digest<>g.proof_digest) AS terminal,
    NOT EXISTS(SELECT FROM movil_audio.consent c WHERE c.scope_ref<>g.scope_ref OR c.owner_revision<>g.owner_revision OR c.proof_digest<>g.proof_digest) AS scoped
    FROM movil_audio.gate g JOIN LATERAL movil_collections_live.authorized(g.scope_ref,g.owner_revision,g.proof_digest) a ON true
    WHERE g.scope_ref=$1 AND g.recipient_key=$2 AND g.approved AND g.expires_at=$3::timestamptz AND g.expires_at>clock_timestamp()`,
    [config.scopeRef,config.recipient,config.expiresAt])).rows
  const row=rows[0]
  if(rows.length!==1||row.jobs>1||row.consents>1||row.terminal!==true||row.scoped!==true)throw fail('INSTALLATION_STATE')
  return row
}

const schemaSql=[`CREATE TABLE movil_audio.owner_retry_authority(
  scope_ref text PRIMARY KEY REFERENCES movil_collections_live.control(scope_ref),
  target_id uuid NOT NULL UNIQUE REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  conversation_id uuid NOT NULL REFERENCES public."AttentionConversation"(id) ON DELETE RESTRICT,
  marker_id uuid NOT NULL REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  previous_audio_id uuid NOT NULL REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  previous_reply_id uuid NOT NULL REFERENCES public."AttentionMessage"(id) ON DELETE RESTRICT,
  owner_revision text NOT NULL,proof_digest text NOT NULL,recipient_key text NOT NULL,
  native_wamid text NOT NULL,media_id text NOT NULL,source_sha256 text NOT NULL CHECK(source_sha256~'^[a-f0-9]{64}$'),
  approval_digest text NOT NULL CHECK(approval_digest~'^[a-f0-9]{64}$'),policy_digest text NOT NULL CHECK(policy_digest~'^[a-f0-9]{64}$'),
  attempt_slot smallint NOT NULL CHECK(attempt_slot IN (1,2)),approved_at timestamptz NOT NULL,expires_at timestamptz NOT NULL,
  CHECK(approved_at<expires_at AND expires_at<=approved_at+interval '2 hours')
)`,
`CREATE TABLE movil_audio.owner_retry_manifest(signature text PRIMARY KEY,function_sha text NOT NULL CHECK(function_sha~'^[a-f0-9]{64}$'))`,
`REVOKE ALL ON movil_audio.owner_retry_authority,movil_audio.owner_retry_manifest FROM PUBLIC,movil_collections_live_worker`,
`ALTER TABLE movil_audio.consent ADD COLUMN authority_kind text NOT NULL DEFAULT 'native-marker' CHECK(authority_kind IN ('native-marker','owner-chat-retry'))`,
`ALTER TABLE movil_audio.consent ADD COLUMN retry_authority_id uuid REFERENCES movil_audio.owner_retry_authority(target_id) ON DELETE RESTRICT`,
`ALTER TABLE movil_audio.consent ADD CHECK((authority_kind='native-marker' AND retry_authority_id IS NULL) OR
  (authority_kind='owner-chat-retry' AND retry_authority_id IS NOT NULL AND retry_authority_id=native_inbound_id))`,
`ALTER TABLE movil_audio.job ADD COLUMN attempt_slot smallint NOT NULL DEFAULT 1 CHECK(attempt_slot IN(1,2))`,
`ALTER TABLE movil_audio.job ADD UNIQUE(scope_ref,attempt_slot)`,
`ALTER TABLE movil_audio.job ADD UNIQUE(grant_ref)`]

const helpers=[`CREATE FUNCTION movil_audio.owner_retry_match(s text,rev text,proof text,inbound uuid)
RETURNS TABLE(marker_id uuid,marker_wamid text,marker_at timestamptz,consent_until timestamptz,policy_digest text,authority_kind text,attempt_slot smallint,retry_authority_id uuid)
LANGUAGE plpgsql STABLE ROWS 1 SET search_path=pg_catalog AS $retry$
BEGIN
  IF NOT EXISTS(SELECT FROM movil_audio.owner_retry_authority r WHERE r.scope_ref=s AND r.target_id=inbound) THEN RETURN; END IF;
  RETURN QUERY
  SELECT r.target_id,r.native_wamid,r.approved_at,r.expires_at,r.policy_digest,'owner-chat-retry'::text,r.attempt_slot,r.target_id
  FROM movil_audio.owner_retry_authority r JOIN movil_audio.gate g ON g.scope_ref=r.scope_ref
  JOIN public."AttentionMessage" m ON m.id=r.target_id AND m."conversationId"=r.conversation_id
    AND m.direction='inbound' AND m.text='' AND m."metaWamid"=r.native_wamid AND m."externalId"='meta:'||m."metaWamid"
    AND m.attachment->>'kind'='audio' AND m.attachment->>'mimeType'='audio/ogg' AND m.attachment->>'mediaId'=r.media_id
    AND m.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
  JOIN public."AttentionConversation" c ON c.id=r.conversation_id AND c.channel='whatsapp' AND c."metaManaged"
    AND c.phone='+'||r.recipient_key AND c.status<>'closed' AND c."metaLastInboundAt"=m."sentAt"
  JOIN public."AttentionMessage" marker ON marker.id=r.marker_id AND marker."conversationId"=c.id AND marker.direction='inbound'
    AND marker.text='AUTORIZO PRUEBA DE AUDIO MOVIL AI' AND (marker.attachment IS NULL OR marker.attachment='null'::jsonb)
    AND marker."externalId"='meta:'||marker."metaWamid" AND marker."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$'
    AND marker."sentAt"<=r.approved_at AND r.approved_at<marker."sentAt"+interval '20 minutes'
  JOIN public."AttentionMessage" prior ON prior.id=r.previous_audio_id AND prior."conversationId"=c.id AND prior.direction='inbound'
    AND prior.text='' AND prior.attachment->>'kind'='audio' AND prior."externalId"='meta:'||prior."metaWamid"
  JOIN movil_collections_live.turn t ON t.inbound_id=prior.id AND t.scope_ref=r.scope_ref AND t.conversation_id=c.id
    AND t.owner_revision=r.owner_revision AND t.proof_digest=r.proof_digest AND t.action_kind='clarification'
  JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."messageId"=r.previous_reply_id AND o."conversationId"=c.id
    AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI' AND o."contactId"=r.recipient_key
    AND o.status IN ('delivered','read') AND o.text='Recibí tu audio, pero no lo pude entender con claridad. ¿Puedes escribir tu consulta?'
  JOIN public."AttentionMessage" reply ON reply.id=o."messageId" AND reply."conversationId"=c.id AND reply.direction='outbound'
    AND reply.text=o.text AND reply.author=o."authorName" AND reply."metaWamid"=o.wamid
  WHERE current_setting('finser.movil_audio_mode',true)='owner-test-v1' AND r.scope_ref=s AND r.owner_revision=rev AND r.proof_digest=proof AND r.target_id=inbound
    AND g.owner_revision=rev AND g.proof_digest=proof AND g.recipient_key=r.recipient_key AND g.approved AND g.expires_at>=r.expires_at
    AND r.approved_at<=clock_timestamp() AND r.expires_at>clock_timestamp()
    AND marker."sentAt"<prior."sentAt" AND prior."sentAt"<=reply."sentAt" AND reply."sentAt"<m."sentAt" AND m."sentAt"<=r.approved_at
    AND marker."metaPhoneNumberId"=m."metaPhoneNumberId" AND prior."metaPhoneNumberId"=m."metaPhoneNumberId"
    AND reply."metaPhoneNumberId"=m."metaPhoneNumberId" AND o."phoneNumberId"=m."metaPhoneNumberId"
    AND r.policy_digest='${policyDigest}'
    AND ((r.attempt_slot=1 AND NOT EXISTS(SELECT FROM movil_audio.job j WHERE j.scope_ref=r.scope_ref AND j.inbound_id=r.previous_audio_id)) OR
      (r.attempt_slot=2 AND EXISTS(SELECT FROM movil_audio.job j JOIN movil_audio.consent v ON v.grant_ref=j.grant_ref
        WHERE j.scope_ref=r.scope_ref AND j.inbound_id=r.previous_audio_id AND j.attempt_slot=1 AND j.status='rejected' AND j.finished_at IS NOT NULL
        AND j.conversation_id=r.conversation_id AND j.owner_revision=r.owner_revision AND j.proof_digest=r.proof_digest
        AND j.failure_code NOT IN ('stop','possible-stop','sensitive') AND v.authority_kind='native-marker'
        AND v.native_inbound_id=r.marker_id AND v.native_wamid=marker."metaWamid" AND v.revoked_at IS NULL)))
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" x WHERE x."conversationId"=c.id AND x.direction='inbound' AND x.id<>prior.id
      AND (x."sentAt",x.id)>(marker."sentAt",marker.id) AND (x."sentAt",x.id)<(m."sentAt",m.id))
    AND CASE WHEN m.attachment->>'sha256'~'^[A-Fa-f0-9]{64}$' THEN lower(m.attachment->>'sha256')
      ELSE encode(decode(m.attachment->>'sha256','base64'),'hex') END=r.source_sha256
    AND NOT EXISTS(SELECT FROM movil_audio.consent old WHERE old.scope_ref=r.scope_ref AND old.native_inbound_id=r.marker_id AND old.revoked_at IS NOT NULL)
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" x WHERE x."conversationId"=c.id AND ((x.direction='inbound' AND (x."sentAt",x.id)>(m."sentAt",m.id)) OR (x.direction='outbound' AND x."sentAt">=m."sentAt")));
END
$retry$`,
`REVOKE ALL ON FUNCTION movil_audio.owner_retry_match(text,text,text,uuid) FROM PUBLIC,movil_collections_live_worker`,
`CREATE FUNCTION movil_audio.voice_authority(s text,rev text,proof text,inbound uuid,except_outbox uuid)
RETURNS TABLE(marker_id uuid,marker_wamid text,marker_at timestamptz,consent_until timestamptz,policy_digest text,authority_kind text,attempt_slot smallint,retry_authority_id uuid)
LANGUAGE plpgsql STABLE ROWS 1 SET search_path=pg_catalog AS $retry$
BEGIN
  IF EXISTS(SELECT FROM movil_audio.owner_retry_authority r WHERE r.scope_ref=s AND r.target_id=inbound) THEN
    RETURN QUERY SELECT r.* FROM movil_audio.owner_retry_match(s,rev,proof,inbound) r
      WHERE EXISTS(SELECT FROM movil_audio.native_candidate(s,rev,proof,inbound,except_outbox) n WHERE n.action_kind='handoff');
    RETURN;
  END IF;
  RETURN QUERY
  SELECT m.marker_id,m.marker_wamid,m.marker_at,m.consent_until,g.policy_digest,'native-marker'::text,1::smallint,NULL::uuid
  FROM movil_audio.marker(s,rev,proof,inbound,except_outbox) m JOIN movil_audio.gate g ON g.scope_ref=s;
END
$retry$`,
`REVOKE ALL ON FUNCTION movil_audio.voice_authority(text,text,text,uuid,uuid) FROM PUBLIC,movil_collections_live_worker`]

async function definition(db,name){
  const rows=(await db.query(`SELECT pg_get_functiondef(p.oid) AS ddl,p.prosrc AS body,p.proowner::text AS owner,
    p.proacl::text AS acl,p.provolatile AS volatility,p.prosecdef AS definer,p.proconfig::text AS config,p.prorows::int AS estimate
    FROM pg_proc p WHERE p.oid=$1::regprocedure`,[name])).rows
  if(rows.length!==1)throw fail('DEFINITION')
  return rows[0]
}
function replace(body,from,to,count=1){
  const anchor=body.includes(from)?from:from.replaceAll('\n','\r\n')
  if(body.split(anchor).length!==count+1)throw fail('BASELINE')
  return body.replaceAll(anchor,()=>anchor.includes('\r\n')?to.replaceAll('\n','\r\n'):to)
}
async function modify(db,name,transform){
  const before=await definition(db,name),body=transform(before.body)
  if(body===before.body||before.ddl.split(before.body).length!==2)throw fail('BASELINE')
  await db.query(before.ddl.replace(before.body,()=>body))
  const after=await definition(db,name)
  if(after.body!==body||['owner','acl','volatility','definer','config','estimate'].some(key=>after[key]!==before[key]))throw fail('BOUNDARY')
  return [hash(before.body),hash(after.body)]
}

async function schemaFingerprint(db){
  const tables=['consent','job','owner_retry_authority','owner_retry_manifest']
  const columns=(await db.query(`SELECT c.relname,a.attname,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull,
    pg_get_expr(d.adbin,d.adrelid) AS default_value,c.relowner::text AS owner,c.relacl::text AS acl
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE n.nspname='movil_audio' AND c.relname=ANY($1::text[]) AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY c.relname,a.attnum`,[tables])).rows
  const constraints=(await db.query(`SELECT c.relname,p.conname,p.convalidated,pg_get_constraintdef(p.oid) AS definition
    FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='movil_audio' AND c.relname=ANY($1::text[]) ORDER BY c.relname,p.conname`,[tables])).rows
  if(new Set(columns.map(c=>c.relname)).size!==tables.length||constraints.some(c=>!c.convalidated))throw fail('SCHEMA')
  return hash(JSON.stringify({columns,constraints}))
}
async function lockGate(db,config){
  const gate=(await db.query(`SELECT 1 FROM movil_audio.gate g JOIN movil_collections_live.control c USING(scope_ref)
    WHERE g.scope_ref=$1 AND g.recipient_key=$2 AND g.owner_revision=c.owner_revision AND g.proof_digest=c.proof_digest
      AND c.mode='live' AND c.conflict_at IS NULL FOR UPDATE OF g,c NOWAIT`,[config.scopeRef,config.recipient])).rows
  if(gate.length!==1)throw fail('GATE_LOCK')
}
async function lockSource(db,config){
  await lockGate(db,config)
  const locked=(await db.query(`SELECT 1 FROM public."AttentionConversation" c JOIN public."AttentionMessage" m ON m."conversationId"=c.id
    WHERE m.id=$1::uuid FOR UPDATE OF c NOWAIT`,[config.targetId])).rows
  if(locked.length!==1)throw fail('CONVERSATION_LOCK')
  return verifyOwnerRetrySource(db,config)
}

export async function verifyRetrySchema(db){
  await verifyVoiceCollections(db,{access:'active'})
  const expected=(await db.query('SELECT signature,function_sha FROM movil_audio.owner_retry_manifest')).rows
  if(expected.length!==Object.values(signature).length+1||expected.find(r=>r.signature==='schema')?.function_sha!==await schemaFingerprint(db))throw fail('MANIFEST')
  for(const name of Object.values(signature)){
    const item=expected.find(r=>r.signature===name)
    if(!item||hash((await definition(db,name)).body)!==item.function_sha)throw fail('MANIFEST')
  }
  return true
}

export async function verifyRetryDormant(db){
  await verifyRetrySchema(db)
  if((await db.query('SELECT NOT EXISTS(SELECT FROM movil_audio.owner_retry_authority) AS dormant')).rows[0]?.dormant!==true)
    throw fail('ALREADY_ACTIVATED')
}

/** Stage one: no prospective approval row is seeded, so the incumbent cannot
 * process the second recording before the new private engine is installed. */
export async function installOwnerRetrySchema(db,config){
  await verifyVoiceCollections(db,{access:'active'})
  await lockGate(db,config)
  const row=await verifyRetryInstallationState(db,config)
  if((await db.query("SELECT to_regclass('movil_audio.owner_retry_authority') IS NOT NULL AS installed")).rows[0]?.installed){
    await verifyRetryDormant(db);return {priorJobs:row.jobs}
  }
  const priorManifest=(await db.query('SELECT native_sha,guarded_sha FROM movil_audio.manifest FOR UPDATE')).rows[0]
  const consentConstraints=(await db.query("SELECT conname,pg_get_constraintdef(oid) AS ddl FROM pg_constraint WHERE conrelid='movil_audio.consent'::regclass AND contype='c'")).rows
  const time=consentConstraints.filter(c=>c.ddl.includes('granted_at < expires_at')&&c.ddl.includes('20'))
  const jobConstraints=(await db.query("SELECT conname,pg_get_constraintdef(oid) AS ddl FROM pg_constraint WHERE conrelid='movil_audio.job'::regclass AND contype='u'")).rows
  const scope=jobConstraints.filter(c=>c.ddl==='UNIQUE (scope_ref)')
  if(time.length!==1||scope.length!==1||![time[0].conname,scope[0].conname].every(n=>/^[a-z][a-z0-9_]*$/.test(n)))throw fail('CONSTRAINT_BASELINE')
  for(const statement of schemaSql)await db.query(statement)
  await db.query(`ALTER TABLE movil_audio.consent DROP CONSTRAINT ${time[0].conname}, ADD CHECK(granted_at<expires_at AND
    expires_at<=granted_at+CASE WHEN authority_kind='native-marker' THEN interval '20 minutes' ELSE interval '2 hours' END)`)
  await db.query(`ALTER TABLE movil_audio.job DROP CONSTRAINT ${scope[0].conname}`)
  for(const statement of helpers)await db.query(statement)
  const native=await modify(db,signature.native,body=>replace(body,'  ) /* voice_owner_resume_v1 */',`  OR (policy.action_kind='handoff' AND EXISTS(SELECT FROM movil_audio.owner_retry_match(s,rev,proof,m.id)))
  ) /* voice_owner_resume_v1 */`,2))
  // The original native-marker function remains unchanged and truthful.
  await modify(db,signature.candidate,body=>replace(body,'movil_audio.marker(s,rev,proof,inbound,except_outbox)','movil_audio.voice_authority(s,rev,proof,inbound,except_outbox)'))
  const start=await modify(db,signature.start,body=>replace(body,'movil_audio.marker(s,rev,proof,t.inbound_id,oid)','movil_audio.voice_authority(s,rev,proof,t.inbound_id,oid)'))
  await modify(db,signature.source,body=>{
    let next=replace(body,'movil_audio.marker(s,rev,proof,inbound,except_outbox)','movil_audio.voice_authority(s,rev,proof,inbound,except_outbox)')
    return replace(next,'consent_row.policy_digest=g.policy_digest','consent_row.policy_digest=marker.policy_digest AND consent_row.authority_kind=marker.authority_kind\n    AND consent_row.retry_authority_id IS NOT DISTINCT FROM marker.retry_authority_id')
  })
  await modify(db,signature.enqueue,body=>{
    let next=replace(body,"IF NOT FOUND OR EXISTS(SELECT FROM movil_audio.job x WHERE x.scope_ref=s AND x.inbound_id<>inbound) THEN RETURN 'blocked'; END IF;", "IF NOT FOUND THEN RETURN 'blocked'; END IF;")
    next=replace(next,'movil_audio.marker(s,rev,proof,inbound,NULL)','movil_audio.voice_authority(s,rev,proof,inbound,NULL)')
    next=replace(next,"IF NOT FOUND THEN RETURN 'blocked'; END IF;\n  INSERT INTO movil_audio.consent", "IF NOT FOUND OR EXISTS(SELECT FROM movil_audio.job x WHERE x.scope_ref=s AND x.attempt_slot=marker.attempt_slot AND x.inbound_id<>inbound) THEN RETURN 'blocked'; END IF;\n  INSERT INTO movil_audio.consent")
    next=replace(next,'policy_digest,granted_at,expires_at)','policy_digest,granted_at,expires_at,authority_kind,retry_authority_id)')
    next=replace(next,'g.policy_digest,marker.marker_at,marker.consent_until)','marker.policy_digest,marker.marker_at,marker.consent_until,marker.authority_kind,marker.retry_authority_id)')
    next=replace(next,'mime_type,source_sha256)','mime_type,source_sha256,attempt_slot)')
    return replace(next,'src.source_sha256) ON CONFLICT','src.source_sha256,marker.attempt_slot) ON CONFLICT')
  })
  await modify(db,signature.discover,body=>replace(replace(body,'movil_audio.marker(s,rev,proof,m.id,NULL)','movil_audio.voice_authority(s,rev,proof,m.id,NULL)'),
    "j.scope_ref=s AND (j.inbound_id<>m.id OR j.status<>'queued')","j.scope_ref=s AND j.attempt_slot=marker.attempt_slot AND (j.inbound_id<>m.id OR j.status<>'queued')"))
  if(native[0]!==priorManifest.native_sha||start[0]!==priorManifest.guarded_sha)throw fail('MANIFEST_BASELINE')
  const changed=(await db.query('UPDATE movil_audio.manifest SET native_sha=$1,guarded_sha=$2 WHERE native_sha=$3 AND guarded_sha=$4 RETURNING native_sha',[native[1],start[1],native[0],start[0]])).rows
  if(changed.length!==1)throw fail('MANIFEST')
  for(const name of Object.values(signature))await db.query('INSERT INTO movil_audio.owner_retry_manifest VALUES($1,$2)',[name,hash((await definition(db,name)).body)])
  await db.query('INSERT INTO movil_audio.owner_retry_manifest VALUES($1,$2)',['schema',await schemaFingerprint(db)])
  await verifyRetryDormant(db)
  return {priorJobs:row.jobs}
}

/** Stage two, only after the private new engine proof. The inserted row is a
 * new prospective owner-chat authority, never a fake WhatsApp marker. */
export async function activateOwnerRetry(db,config){
  await verifyRetryDormant(db)
  const row=await lockSource(db,config)
  const inserted=(await db.query(`INSERT INTO movil_audio.owner_retry_authority(scope_ref,target_id,conversation_id,marker_id,previous_audio_id,previous_reply_id,
    owner_revision,proof_digest,recipient_key,native_wamid,media_id,source_sha256,approval_digest,policy_digest,attempt_slot,approved_at,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING attempt_slot`,[config.scopeRef,config.targetId,row.conversation_id,
    config.markerId,config.previousAudioId,config.previousReplyId,row.owner_revision,row.proof_digest,config.recipient,row.native_wamid,row.media_id,
    row.source_sha256,config.approvalDigest,policyDigest,row.jobs+1,config.approvedAt,config.retryExpiresAt])).rows
  if(inserted.length!==1||inserted[0].attempt_slot!==row.jobs+1)throw fail('AUTHORITY')
  await verifyRetrySchema(db)
  return {priorJobs:row.jobs,attemptSlot:row.jobs+1}
}
