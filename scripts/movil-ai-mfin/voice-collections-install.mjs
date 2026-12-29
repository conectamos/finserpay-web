import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'

// The caller owns the verified TLS owner transaction. This installer leaves
// runtime processing disabled, recording only the exact approved test pin.

const signature='movil_collections_live.candidate(text,text,text,uuid,uuid)'
const privateSignature='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const candidateName='FUNCTION movil_collections_live.candidate('
const startSignature='movil_collections_live.start_send(text,text,text,uuid,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const voiceWorker='movil_collections_live_worker'
const voiceFunctions=[
  'movil_audio.discover(text,text,text)',
  'movil_audio.claim(text,text,text,uuid,uuid)',
  'movil_audio.check_claim(text,text,text,uuid,uuid)',
  'movil_audio.complete(text,text,text,uuid,uuid,text,text,numeric,integer,integer)',
  'movil_audio.fail(text,text,text,uuid,uuid,text)',
]

async function definition(db,name){
  const result=await db.query(`SELECT pg_get_functiondef(p.oid) AS ddl,p.prosrc AS body,
    p.proowner::text AS owner,p.proacl::text AS acl,p.provolatile AS volatility,
    p.prosecdef AS definer,p.proconfig::text AS config,p.prorows::int AS estimate
    FROM pg_proc p WHERE p.oid=$1::regprocedure`,[name])
  if(result.rows.length!==1)throw Error('Unexpected audio bridge fixture')
  return result.rows[0]
}

export async function verifyVoiceWorkerAccess(db){
  const result=await db.query(`SELECT
    (SELECT count(*)::int FROM unnest($1::text[]) f JOIN pg_proc p ON p.oid=to_regprocedure(f) WHERE p.prosecdef) AS functions,
    (SELECT count(*)::int FROM unnest($1::text[]) f WHERE has_function_privilege($2,to_regprocedure(f),'EXECUTE')) AS granted,
    has_schema_privilege($2,'movil_audio','USAGE') AS usage,
    NOT has_schema_privilege($2,'movil_audio','CREATE') AS no_create,
    NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='movil_audio'
      AND has_function_privilege($2,p.oid,'EXECUTE') AND NOT (p.oid=ANY(ARRAY(SELECT to_regprocedure(f)::oid FROM unnest($1::text[]) f)))) AS no_extra,
    NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='movil_audio' AND c.relkind IN ('r','p')
      AND (has_table_privilege($2,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($2,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables`,[voiceFunctions,voiceWorker])
  const r=result.rows[0]
  if(r?.functions!==5||!r.no_create||!r.no_extra||!r.no_tables)throw Error('Voice worker permissions are not restricted')
  if(r.granted===0&&r.usage===false)return 'dormant'
  if(r.granted===5&&r.usage===true)return 'active'
  throw Error('Partial voice worker activation')
}

export async function verifyVoiceCollections(db,{access='dormant'}={}){
  const sql=await readFile(new URL('./voice-collections.sql',import.meta.url),'utf8')
  const manifest=(await db.query('SELECT schema_sha,native_sha,guarded_sha FROM movil_audio.manifest')).rows
  const native=await definition(db,privateSignature),candidate=await definition(db,signature),start=await definition(db,startSignature)
  if(manifest.length!==1||manifest[0].schema_sha!==hash(sql)||manifest[0].native_sha!==hash(native.body)||manifest[0].guarded_sha!==hash(start.body)||
     !candidate.body.includes('movil_audio.route_for_dispatch')||!candidate.body.includes('owner-test-v1')||!start.body.includes('verified_voice_grant_before_native_send'))throw Error('Voice schema manifest does not match')
  const state=await verifyVoiceWorkerAccess(db)
  if(access!=='either'&&state!==access)throw Error('Unexpected voice worker activation state')
  return true
}

/** Called only by the later verified owner activation transaction. */
export async function grantVoiceCollectionsAccess(db){
  await verifyVoiceCollections(db,{access:'either'})
  if(await verifyVoiceWorkerAccess(db)==='active')return
  await db.query(`GRANT USAGE ON SCHEMA movil_audio TO ${voiceWorker}`)
  await db.query(`GRANT EXECUTE ON FUNCTION ${voiceFunctions.join(',')} TO ${voiceWorker}`)
  await verifyVoiceCollections(db,{access:'active'})
}

const resumeSupport="policy.action_kind IN ('payment-help','request-document','balance','greeting','clarification','thanks')"

// The existing native policies classify attachments as handoffs before the
// voice projection. Only a signed, current owner-test audio may use the
// existing explicit-return or ten-minute inactivity paths for an assigned chat.
// This predicate is independent of marker(), which calls native_candidate().
const ownerTestAudio=`(
    policy.action_kind='handoff' AND current_setting('finser.movil_audio_mode',true)='owner-test-v1'
    AND m.direction='inbound' AND m.text='' AND m."externalId"='meta:'||m."metaWamid"
    AND a.phone_number_id='1162059967000416' AND a.waba_id='2148284059050848'
    AND m.attachment->>'kind'='audio' AND m.attachment->>'mimeType'='audio/ogg'
    AND m.attachment->>'mediaId'~'^[0-9]{5,30}$'
    AND m.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$'
    AND EXISTS(SELECT FROM movil_audio.gate g
      CROSS JOIN LATERAL (
        SELECT p.* FROM public."AttentionMessage" p
        WHERE p."conversationId"=c.id AND p.direction='inbound'
          AND (p."sentAt",p.id)<(m."sentAt",m.id)
        ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1
      ) prior
      WHERE g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof
        AND g.recipient_key=b."contactId" AND c.phone='+'||g.recipient_key
        AND g.approved AND g.approved_at<=prior."sentAt" AND g.expires_at>clock_timestamp()
        AND prior.text='AUTORIZO PRUEBA DE AUDIO MOVIL AI'
        AND (prior.attachment IS NULL OR prior.attachment='null'::jsonb)
        AND prior."metaPhoneNumberId"=m."metaPhoneNumberId" AND prior."externalId"='meta:'||prior."metaWamid"
        AND prior."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND length(prior."metaWamid")<=506
        AND prior."sentAt"<m."sentAt" AND prior."sentAt"+interval '20 minutes'>clock_timestamp())
  ) /* voice_owner_resume_v1 */`

const patchedSupport=`(${resumeSupport} OR ${ownerTestAudio})`

/** The caller must hold the existing owner activation locks and verify the
 * unused approved scope. Repair only the private candidate's two resume paths. */
export async function repairVoiceOwnerResume(db){
  await verifyVoiceCollections(db,{access:'active'})
  const before=await definition(db,privateSignature)
  const count=(body,fragment)=>body.split(fragment).length-1
  if(count(before.body,patchedSupport)===2&&count(before.body,'voice_owner_resume_v1')===2&&count(before.body,resumeSupport)===2)return false
  if(count(before.body,'voice_owner_resume_v1')!==0||count(before.body,resumeSupport)!==2||
     !before.body.includes('return_to_ia.resumed_at IS NOT NULL')||
     !before.body.includes("clock_timestamp()>=greatest(m.\"sentAt\",activity.last_at)+interval '10 minutes'")||
     count(before.ddl,before.body)!==1)throw Error('Unexpected voice owner resume baseline')
  const manifest=(await db.query('SELECT native_sha FROM movil_audio.manifest FOR UPDATE')).rows
  if(manifest.length!==1||manifest[0].native_sha!==hash(before.body))throw Error('Voice owner resume manifest changed')
  const body=before.body.replaceAll(resumeSupport,()=>patchedSupport)
  await db.query(before.ddl.replace(before.body,()=>body))
  const after=await definition(db,privateSignature)
  if(after.body!==body||['owner','acl','volatility','definer','config','estimate'].some(key=>after[key]!==before[key]))
    throw Error('Voice owner resume authority changed')
  const updated=(await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',[hash(body),hash(before.body)])).rows
  if(updated.length!==1||updated[0].native_sha!==hash(body))throw Error('Voice owner resume manifest changed')
  await verifyVoiceCollections(db,{access:'active'})
  return true
}

/** Retain the exact native candidate as a private function. Existing observe,
 * reserve, finish and receipt continue to use the original inbound and outbox. */
export async function installVoiceCollections(db,{scopeRef,recipient,expiresAt}){
  if(!/^[A-Za-z0-9_-]{8,128}$/.test(scopeRef)||!/^573[0-9]{9}$/.test(recipient)||typeof expiresAt!=='string'||new Date(expiresAt).toISOString()!==expiresAt||Date.parse(expiresAt)<=Date.now()||Date.parse(expiresAt)-Date.now()>86400000)throw Error('Invalid approved voice test scope')
  const sql=await readFile(new URL('./voice-collections.sql',import.meta.url),'utf8')
  const existing=(await db.query("SELECT to_regclass('movil_audio.gate') IS NOT NULL AS installed")).rows[0].installed
  if(existing){
    const row=(await db.query('SELECT recipient_key,expires_at,approved FROM movil_audio.gate WHERE scope_ref=$1',[scopeRef])).rows[0]
    const manifest=(await db.query('SELECT schema_sha FROM movil_audio.manifest')).rows[0]
    if(row?.recipient_key!==recipient||new Date(row.expires_at).toISOString()!==expiresAt||row.approved!==true||manifest?.schema_sha!==hash(sql))throw Error('Approved voice scope has changed')
    return verifyVoiceCollections(db)
  }
  const native=await definition(db,signature)
  if(native.volatility!=='s'||native.definer!==true||native.config!=='{search_path=pg_catalog}'||native.estimate!==1||
     !native.body.includes('movil_collections_live.sofia_commercial_reply')||!native.body.includes('welcome_permission_decision_v1')||
     native.ddl.split(candidateName).length!==2)throw Error('Unexpected native candidate release')
  const start=await definition(db,startSignature)
  const anchor='PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=t.conversation_id FOR UPDATE;'
  if(start.body.split(anchor).length!==2||start.definer!==true||start.volatility!=='v')throw Error('Unexpected native start guard')
  await db.query(sql)
  await db.query(`CREATE TABLE movil_audio.manifest(schema_sha text PRIMARY KEY CHECK(schema_sha~'^[0-9a-f]{64}$'),native_sha text NOT NULL,start_sha text NOT NULL,guarded_sha text)`)
  await db.query('REVOKE ALL ON TABLE movil_audio.manifest FROM PUBLIC,movil_collections_live_worker')
  await db.query('INSERT INTO movil_audio.manifest(schema_sha,native_sha,start_sha) VALUES($1,$2,$3)',[hash(sql),hash(native.body),hash(start.body)])
  const gate=await db.query(`INSERT INTO movil_audio.gate(scope_ref,owner_revision,proof_digest,policy_digest,recipient_key,approved,approved_at,expires_at)
    SELECT c.scope_ref,c.owner_revision,c.proof_digest,$2,$3,true,clock_timestamp(),$4::timestamptz FROM movil_collections_live.control c
      WHERE c.scope_ref=$1 AND c.mode='live' AND c.conflict_at IS NULL RETURNING scope_ref`,[scopeRef,hash('AUTORIZO PRUEBA DE AUDIO MOVIL AI|owner-test-v1'),recipient,expiresAt])
  if(gate.rows.length!==1)throw Error('Missing current approved collections owner')
  {
    await db.query(native.ddl.replace(candidateName,'FUNCTION movil_audio.native_candidate('))
    await db.query(`REVOKE ALL ON FUNCTION ${privateSignature} FROM PUBLIC,movil_collections_live_worker`)
    const copied=await definition(db,privateSignature)
    if(copied.body!==native.body||copied.owner!==native.owner||copied.config!==native.config||copied.estimate!==native.estimate)throw Error('Native guard copy changed')
    await db.query(`CREATE OR REPLACE FUNCTION movil_collections_live.candidate(s text,rev text,proof text,inbound uuid,except_outbox uuid DEFAULT NULL)
      RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version integer,inbound_at timestamptz,contact_key text,inbound_wamid text,action_kind text,reply_text text)
      LANGUAGE sql STABLE SECURITY DEFINER ROWS 1 SET search_path=pg_catalog AS $bridge$
        WITH base AS MATERIALIZED (SELECT * FROM movil_audio.native_candidate(s,rev,proof,inbound,except_outbox)),
        voice AS MATERIALIZED (
          SELECT b.*,coalesce(current_setting('finser.movil_audio_mode',true)='owner-test-v1'
            AND m.text='AUTORIZO PRUEBA DE AUDIO MOVIL AI' AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
            AND m."externalId"='meta:'||m."metaWamid" AND EXISTS(SELECT FROM movil_audio.gate g WHERE g.scope_ref=s AND g.owner_revision=rev
            AND g.proof_digest=proof AND g.recipient_key=b.contact_key AND g.approved AND g.approved_at<=m."sentAt" AND g.expires_at>clock_timestamp()),false) AS is_marker,
            CASE WHEN current_setting('finser.movil_audio_mode',true)='owner-test-v1' AND b.action_kind='handoff' AND m.attachment->>'kind'='audio'
              AND EXISTS(SELECT FROM movil_audio.gate g WHERE g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof
                AND g.recipient_key=b.contact_key AND g.approved AND g.expires_at>clock_timestamp())
              THEN EXISTS(SELECT FROM movil_audio.marker(s,rev,proof,inbound,except_outbox)) ELSE false END AS is_voice,
            NOT coalesce(m.attachment->>'mimeType'='audio/ogg' AND m.attachment->>'mediaId'~'^[0-9]{5,30}$'
              AND m.attachment->>'sha256'~'^([A-Fa-f0-9]{64}|[A-Za-z0-9+/]{43}=)$',false) AS invalid_media
          FROM base b JOIN public."AttentionMessage" m ON m.id=b.inbound_id
        )
        SELECT * FROM base WHERE current_setting('finser.movil_audio_mode',true) IS DISTINCT FROM 'owner-test-v1'
        UNION ALL
        SELECT v.inbound_id,v.conversation_id,v.conversation_version,v.inbound_at,v.contact_key,v.inbound_wamid,
          CASE WHEN v.is_voice AND v.invalid_media THEN 'clarification' WHEN v.is_voice THEN a.action_kind ELSE v.action_kind END,
          CASE WHEN v.is_voice AND v.invalid_media THEN 'Recibí tu audio, pero no lo pude entender con claridad. ¿Puedes escribir tu consulta?' WHEN v.is_voice THEN a.reply_text ELSE v.reply_text END
        FROM voice v LEFT JOIN LATERAL (
          SELECT r.* FROM movil_audio.route_for_dispatch(s,rev,proof,inbound,except_outbox) r WHERE v.is_voice
        ) a ON true
        WHERE current_setting('finser.movil_audio_mode',true)='owner-test-v1' AND NOT v.is_marker AND (NOT v.is_voice OR v.invalid_media OR (a.route_status IN ('ready','fallback') AND a.action_kind IN ('sales','greeting','thanks','payment-help','clarification')
          AND (a.action_kind<>'sales' OR current_setting('finser.sofia_commercial_mode',true)='v1')
          AND a.reply_text IS NOT NULL AND length(a.reply_text) BETWEEN 1 AND 1024))
      $bridge$`)
    const after=await definition(db,signature)
    for(const key of ['owner','acl','volatility','definer','config','estimate'])if(after[key]!==native[key])throw Error('Native candidate privileges changed')
    const guard=`${anchor}
 IF EXISTS(SELECT FROM movil_audio.job j WHERE j.inbound_id=t.inbound_id)
    OR EXISTS(SELECT FROM movil_audio.marker(s,rev,proof,t.inbound_id,oid)) THEN
   IF current_setting('finser.movil_audio_mode',true) IS DISTINCT FROM 'owner-test-v1' THEN RETURN false; END IF;
   PERFORM 1 FROM movil_audio.gate g WHERE g.scope_ref=s AND g.owner_revision=rev AND g.proof_digest=proof
      AND g.approved AND g.expires_at>clock_timestamp() FOR SHARE;
   IF NOT FOUND THEN RETURN false; END IF;
   IF EXISTS(SELECT FROM movil_audio.job j WHERE j.inbound_id=t.inbound_id) THEN
     PERFORM 1 FROM movil_audio.consent c JOIN movil_audio.job j ON j.grant_ref=c.grant_ref
       WHERE j.inbound_id=t.inbound_id AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp() FOR SHARE OF c;
     IF NOT FOUND THEN RETURN false; END IF;
   END IF;
 END IF; /* verified_voice_grant_before_native_send */`
    await db.query(start.ddl.replace(start.body,start.body.replace(anchor,guard)))
    const guarded=await definition(db,startSignature)
    for(const key of ['owner','acl','volatility','definer','config','estimate'])if(guarded[key]!==start[key])throw Error('Native start privileges changed')
    await db.query('UPDATE movil_audio.manifest SET guarded_sha=$1',[hash(guarded.body)])
    await verifyVoiceCollections(db)
  }
}
