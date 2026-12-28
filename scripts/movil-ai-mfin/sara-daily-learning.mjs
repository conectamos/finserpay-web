import {readFile} from 'node:fs/promises'

const live='movil_collections_live', storage='movil_collections_learning'
const catalogue=new URL('../../lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json',import.meta.url)
const topics=['greeting','clarification','document-request','payment-methods','extension-info']
const kinds=new Set(['greeting','clarification','request-document','payment-help'])
const literal=s=>"'"+s.replaceAll("'","''")+"'"
const today="(statement_timestamp() AT TIME ZONE 'America/Bogota')::date"
const mode="current_setting('finser.sara_learning_mode',true)"
const privateRoles=['movil_collections_live_worker','movil_collections_control_writer','movil_collections_identity_reader']
const rejectChangeBody=" BEGIN RAISE EXCEPTION 'Immutable learning snapshot' USING ERRCODE='55000'; END "

function once(ddl,from,to) {
  if(ddl.split(from).length!==2)throw Error('Unexpected daily learning installation baseline')
  return ddl.replace(from,()=>to)
}

async function installSnapshot(db) {
  await db.query(`CREATE SCHEMA IF NOT EXISTS ${storage}`)
  await db.query(`REVOKE ALL ON SCHEMA ${storage} FROM PUBLIC,movil_collections_live_worker,movil_collections_control_writer,movil_collections_identity_reader`)
  await db.query(`CREATE TABLE IF NOT EXISTS ${storage}.daily_snapshot(
    scope_ref text NOT NULL, owner_revision text NOT NULL, algorithm text NOT NULL CHECK(algorithm='copy-v1'),
    day date NOT NULL,topic text NOT NULL CHECK(topic IN (${topics.map(literal).join(',')})),
    baseline_positive integer NOT NULL CHECK(baseline_positive>=0), baseline_negative integer NOT NULL CHECK(baseline_negative>=0),
    baseline_neutral integer NOT NULL CHECK(baseline_neutral>=0), alternative_positive integer NOT NULL CHECK(alternative_positive>=0),
    alternative_negative integer NOT NULL CHECK(alternative_negative>=0), alternative_neutral integer NOT NULL CHECK(alternative_neutral>=0),
    weight integer NOT NULL CHECK(weight IN (0,20,80)), created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
    PRIMARY KEY(scope_ref,owner_revision,algorithm,day,topic))`)
  await db.query(`REVOKE ALL ON TABLE ${storage}.daily_snapshot FROM PUBLIC,movil_collections_live_worker,movil_collections_control_writer,movil_collections_identity_reader`)
  await db.query(`CREATE OR REPLACE FUNCTION ${storage}.reject_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog
    AS $f$${rejectChangeBody}$f$`)
  await db.query(`REVOKE ALL ON FUNCTION ${storage}.reject_change() FROM PUBLIC`)
  await db.query(`CREATE OR REPLACE TRIGGER immutable_snapshot BEFORE UPDATE OR DELETE OR TRUNCATE ON ${storage}.daily_snapshot
    FOR EACH STATEMENT EXECUTE FUNCTION ${storage}.reject_change()`)
}

async function catalogBody() {
  const entries=JSON.parse(await readFile(catalogue,'utf8'))
  const phrases=new Set(),present=new Set()
  for(const {topic,kind,baseline,alternative} of entries) {
    if(!topics.includes(topic)||!kinds.has(kind)||![baseline,alternative].every(t=>typeof t==='string'&&t.trim()===t&&t.length>0&&t.length<=1000)
      ||baseline===alternative||phrases.has(baseline)||phrases.has(alternative))throw Error('Invalid public learning catalog')
    phrases.add(baseline);phrases.add(alternative);present.add(topic)
  }
  if(present.size!==topics.length)throw Error('Incomplete public learning catalog')
  const values=entries.map(e=>'('+[e.topic,e.kind,e.baseline,e.alternative].map(literal).join(',')+')')
  return ' VALUES '+values.join(',\n')+' '
}

function nativeMessage(alias,phone) {
  return `${alias}."metaPhoneNumberId"=${phone} AND ${alias}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
    AND length(${alias}."metaWamid")<=506 AND ${alias}."externalId"='meta:'||${alias}."metaWamid"`
}
const normalized=value=>`CASE WHEN length(${value})<=300 THEN trim(regexp_replace(translate(lower(${value}),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g')) ELSE '' END`

const refresh=`CREATE OR REPLACE FUNCTION ${live}.refresh_sara_learning(s text,rev text,proof text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $learning$
DECLARE d date:=${today}; cutoff timestamptz:=d::timestamp AT TIME ZONE 'America/Bogota'; inserted integer;
BEGIN
  IF ${mode} IS DISTINCT FROM 'refresh-v1' OR statement_timestamp()<cutoff+interval '30 minutes'
    OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN false; END IF;
  IF EXISTS(SELECT FROM ${storage}.daily_snapshot WHERE scope_ref=s AND owner_revision=rev AND day=d AND algorithm='copy-v1')
    OR NOT pg_try_advisory_xact_lock(hashtextextended('sara-learning/copy-v1/'||s||'/'||rev||'/'||d::text,0)) THEN RETURN false; END IF;

  WITH samples AS (
    SELECT DISTINCT ON (cat.topic,t.conversation_id) cat.topic,t.conversation_id,o.text=cat.alternative AS alternative,
      sent."sentAt" AS sent_at,m.id AS incoming_id,sent.id AS outgoing_id,m.text AS incoming,sent."metaPhoneNumberId" AS phone,o.wamid,cat.kind
    FROM ${live}.authorized(s,rev,proof) a
    JOIN ${live}.turn t ON t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
      AND t.created_at>=cutoff-interval '8 days' AND t.source_digest IS NULL AND t.document_digest IS NULL
    JOIN public."AttentionConversation" c ON c.id=t.conversation_id AND c.channel='whatsapp' AND c."metaManaged"
    JOIN public."AttentionMessage" m ON m.id=t.inbound_id AND m."conversationId"=c.id AND m.direction='inbound'
      AND ${nativeMessage('m','a.phone_number_id')} AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
    JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=c.id AND o."userId" IS NULL
      AND o."actorKey"='SYSTEM_MOVIL' AND o."authorName"='Sara · MOVIL AI' AND o.template IS NULL
      AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o.status IN ('delivered','read')
      AND o."acceptedAt" IS NOT NULL AND o."acceptedAt"<=statement_timestamp() AND (o.attachment IS NULL OR o.attachment='null'::jsonb)
    JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=c.id AND sent.direction='outbound'
      AND sent.author=o."authorName" AND sent.text=o.text AND sent."metaWamid"=o.wamid AND ${nativeMessage('sent','a.phone_number_id')}
      AND sent."deliveryStatus" IN ('delivered','read') AND (sent.attachment IS NULL OR sent.attachment='null'::jsonb)
    JOIN ${storage}.catalog() cat ON cat.kind=t.action_kind AND o.text IN (cat.baseline,cat.alternative)
    WHERE sent."sentAt">=cutoff-interval '7 days' AND sent."sentAt"<cutoff AND m."sentAt">=a.paused_at AND m."sentAt"<=sent."sentAt"
      AND EXISTS(SELECT FROM public."AttentionMetaBinding" b WHERE b."conversationId"=c.id AND b."contactId"=o."contactId"
        AND b."wabaId"=a.waba_id AND b."phoneNumberId"=a.phone_number_id)
    ORDER BY cat.topic,t.conversation_id,sent."sentAt",t.inbound_id
  ), replies AS (
    SELECT p.topic,p.alternative,p.kind,${normalized('p.incoming')} AS question,${normalized('n.text')} AS reply
    FROM samples p LEFT JOIN LATERAL (
      SELECT first_msg.text FROM (
        SELECT * FROM public."AttentionMessage" msg WHERE msg."conversationId"=p.conversation_id
          AND msg."sentAt">p.sent_at AND msg."sentAt"<=p.sent_at+interval '30 minutes'
        ORDER BY msg."sentAt",msg.id LIMIT 1
      ) first_msg
      WHERE first_msg.direction='inbound' AND ${nativeMessage('first_msg','p.phone')}
        AND (first_msg.attachment IS NULL OR first_msg.attachment='null'::jsonb)
        AND (first_msg."replyToWamid" IS NULL OR first_msg."replyToWamid"=p.wamid)
        AND NOT EXISTS(SELECT FROM public."AttentionMessage" simultaneous WHERE simultaneous."conversationId"=p.conversation_id
          AND simultaneous."sentAt"=p.sent_at AND simultaneous.id NOT IN (p.incoming_id,p.outgoing_id))
        AND NOT EXISTS(SELECT FROM public."AttentionMessage" tie WHERE tie."conversationId"=p.conversation_id
          AND tie."sentAt"=first_msg."sentAt" AND tie.id<>first_msg.id)
    ) n ON true
  ), classified AS (
    SELECT topic,alternative,CASE
      WHEN reply='' THEN 0
      WHEN reply=question OR reply~'^(no entiendo|no entendi|no es (eso|correcto)|eso no (es|fue) lo que (pregunte|pedi)|no me queda claro|quiero (hablar con )?(un asesor|una persona)|pasame con un asesor)( por favor)?$' THEN -1
      WHEN reply~'^(gracias|muchas gracias|mil gracias|listo gracias|ya entendi|me quedo claro|entendido gracias|eso era gracias)$' THEN 1
      WHEN kind='request-document' AND reply~'^[0-9]{5,15}$' THEN 1
      WHEN topic='extension-info' AND ${live}.natural_extension_request(reply) THEN 1
      WHEN topic IN ('greeting','clarification') AND ${live}.support_intent(reply) IS NOT NULL AND reply<>question THEN 1
      ELSE 0 END AS result FROM replies
  ), counts AS (
    SELECT c.topic,count(*) FILTER(WHERE alternative=false AND result=1)::int AS bp,
      count(*) FILTER(WHERE alternative=false AND result=-1)::int AS bn,count(*) FILTER(WHERE alternative=false AND result=0)::int AS bz,
      count(*) FILTER(WHERE alternative=true AND result=1)::int AS ap,count(*) FILTER(WHERE alternative=true AND result=-1)::int AS an,
      count(*) FILTER(WHERE alternative=true AND result=0)::int AS az
    FROM (SELECT DISTINCT topic FROM ${storage}.catalog()) c LEFT JOIN classified r ON r.topic=c.topic GROUP BY c.topic
  )
  INSERT INTO ${storage}.daily_snapshot(scope_ref,owner_revision,algorithm,day,topic,baseline_positive,baseline_negative,baseline_neutral,
    alternative_positive,alternative_negative,alternative_neutral,weight)
    SELECT s,rev,'copy-v1',d,topic,bp,bn,bz,ap,an,az,
      CASE WHEN bp+bn<12 OR ap+an<12 THEN 20
        WHEN ap::numeric/(ap+an)-bp::numeric/(bp+bn)>=0.15 THEN 80
        WHEN bp::numeric/(bp+bn)-ap::numeric/(ap+an)>=0.15 THEN 0 ELSE 20 END
    FROM counts ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted=ROW_COUNT;
  RETURN inserted>0;
END $learning$`

const copy=`CREATE OR REPLACE FUNCTION ${live}.sara_learning_copy(s text,rev text,proof text,inbound uuid,except_outbox uuid,kind text,baseline text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $learning$
DECLARE phrase record;conv uuid;reserved text;ratio int;d date:=${today};
BEGIN
  IF ${mode} IS DISTINCT FROM 'copy-v1' THEN RETURN baseline; END IF;
  SELECT c.* INTO phrase FROM ${storage}.catalog() c WHERE c.kind=$6 AND c.baseline=$7;
  IF NOT FOUND OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN baseline; END IF;
  SELECT m."conversationId" INTO conv FROM public."AttentionMessage" m WHERE m.id=inbound;
  IF conv IS NULL THEN RETURN baseline; END IF;
  IF except_outbox IS NOT NULL THEN
    SELECT o.text INTO reserved FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=t.conversation_id
      WHERE t.inbound_id=inbound AND t.conversation_id=conv AND t.outbox_id=except_outbox AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
      AND t.action_kind=$6 AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
      AND o.text IN (phrase.baseline,phrase.alternative);
    RETURN coalesce(reserved,baseline);
  END IF;
  SELECT weight INTO ratio FROM ${storage}.daily_snapshot b WHERE b.scope_ref=s AND b.owner_revision=rev AND b.day=d AND b.algorithm='copy-v1' AND b.topic=phrase.topic;
  IF abs(hashtextextended(s||'/'||rev||'/'||conv::text||'/'||d::text||'/'||phrase.topic||'/copy-v1',0)%100)<ratio
    THEN RETURN phrase.alternative; END IF;
  RETURN baseline;
END $learning$`

async function wrapCallers(db) {
  const read=async sig=>(await db.query('SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=$1::regprocedure',[sig])).rows[0]
  const candidate=await read(live+'.candidate(text,text,text,uuid,uuid)')
  if(!candidate.body.includes(live+'.sara_learning_copy(')) {
    if(!candidate.body.includes(live+'.extension_button_parent'))throw Error('Expected deployed Sara button routing')
    const cols='inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind'
    const wrapped=` SELECT ${cols},CASE WHEN ${mode}='copy-v1' AND base.action_kind IN ('greeting','clarification','request-document','payment-help')
      THEN ${live}.sara_learning_copy(s,rev,proof,base.inbound_id,except_outbox,base.action_kind,base.reply_text) ELSE base.reply_text END
      FROM (${candidate.body}) AS base(${cols},reply_text)`
    await db.query(once(candidate.ddl,candidate.body,wrapped))
  }
  const admit=await read(live+'.resident_admit(text)')
  const legacyBranch=`
 IF ${mode}='refresh-v1' THEN
   SELECT a.* INTO g FROM ${live}.scope a WHERE a.scope_ref=s AND a.revoked_at IS NULL;
   IF FOUND THEN
     BEGIN
       IF ${live}.refresh_sara_learning(s,g.owner_revision,g.proof_digest) THEN
         RETURN QUERY SELECT g.owner_revision,g.proof_digest;
       END IF;
     EXCEPTION WHEN OTHERS THEN RETURN;
     END;
   END IF;
   RETURN;
 END IF;`
  const branch=`
 IF ${mode}='refresh-v1' THEN
   SELECT a.* INTO g FROM ${live}.scope a WHERE a.scope_ref=s AND a.revoked_at IS NULL;
   IF FOUND THEN
     BEGIN
       PERFORM ${live}.refresh_sara_learning(s,g.owner_revision,g.proof_digest);
       IF EXISTS(SELECT FROM ${live}.authorized(s,g.owner_revision,g.proof_digest))
         AND (SELECT count(*) FROM ${storage}.daily_snapshot snap
           WHERE snap.scope_ref=s AND snap.owner_revision=g.owner_revision AND snap.day=${today} AND snap.algorithm='copy-v1')=${topics.length} THEN
         RETURN QUERY SELECT g.owner_revision,g.proof_digest;
       END IF;
     EXCEPTION WHEN OTHERS THEN
       RAISE EXCEPTION 'Sara learning refresh unavailable' USING ERRCODE=SQLSTATE;
     END;
   END IF;
   RETURN;
 END IF;`
  if(admit.body.includes(branch)) return
  if(admit.body.includes(live+'.refresh_sara_learning(')) {
    await db.query(once(admit.ddl,admit.body,once(admit.body,legacyBranch,branch)))
  } else {
    const patched=once(admit.body,admit.body.includes('BEGIN\r\n SELECT * INTO g FROM')?'BEGIN\r\n SELECT * INTO g FROM':'BEGIN\n SELECT * INTO g FROM','BEGIN'+branch+'\n SELECT * INTO g FROM')
    await db.query(once(admit.ddl,admit.body,patched))
  }
}

async function verifyExisting(db,values) {
  const functions=[
    [storage+'.reject_change()',rejectChangeBody,false,'v'],
    [storage+'.catalog()',values,false,'i'],
    [live+'.refresh_sara_learning(text,text,text)',refresh.split('$learning$')[1],true,'v'],
    [live+'.sara_learning_copy(text,text,text,uuid,uuid,text,text)',copy.split('$learning$')[1],true,'s'],
  ]
  const namespace=(await db.query('SELECT oid,nspowner=current_user::regrole AS owned FROM pg_namespace WHERE nspname=$1',[storage])).rows[0]
  if(!namespace) {
    const orphan=(await db.query('SELECT EXISTS(SELECT FROM unnest($1::text[]) f WHERE to_regprocedure(f) IS NOT NULL) AS present',[functions.slice(2).map(f=>f[0])])).rows[0]
    if(orphan.present)throw Error('Incomplete daily learning installation')
    return false
  }
  if(!namespace.owned)throw Error('Unexpected daily learning schema owner')
  const id=storage+'.daily_snapshot'
  const props=(await db.query(`SELECT relkind='r' AND relowner=current_user::regrole AS owned FROM pg_class WHERE oid=to_regclass($1)`,[id])).rows[0]
  if(!props?.owned)throw Error('Unexpected daily learning table')
  const fields=(await db.query(`SELECT attname AS name,format_type(atttypid,atttypmod) AS type,attnotnull AS required,
    pg_get_expr(d.adbin,d.adrelid) AS default_value FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[id])).rows
  const names='scope_ref owner_revision algorithm day topic baseline_positive baseline_negative baseline_neutral alternative_positive alternative_negative alternative_neutral weight created_at'.split(' ')
  const types=['text','text','text','date','text',...Array(7).fill('integer'),'timestamp with time zone']
  if(fields.length!==names.length||fields.some((f,i)=>!f.required||f.name!==names[i]||f.type!==types[i]||
    f.default_value!==(f.name==='created_at'?'statement_timestamp()':null)))throw Error('Unexpected daily learning columns')
  const structure=(await db.query(`SELECT
    (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=$1::regclass AND contype='p') AS pk,
    (SELECT array_agg(pg_get_expr(conbin,conrelid)) FROM pg_constraint WHERE conrelid=$1::regclass AND contype='c' AND convalidated) AS guards,
    (SELECT count(*)=1 AND bool_and(tgname='immutable_snapshot' AND tgenabled='O' AND tgtype=58 AND tgfoid=to_regprocedure($2))
       FROM pg_trigger WHERE tgrelid=$1::regclass AND NOT tgisinternal) AS immutable,
    NOT EXISTS(SELECT FROM unnest($3::text[]) r WHERE has_schema_privilege(r,$4,'USAGE,CREATE')
      OR has_table_privilege(r,$1,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r,$1,'SELECT,INSERT,UPDATE,REFERENCES')) AS private`,
    [id,functions[0][0],privateRoles,storage])).rows[0]
  const guards=["(algorithm = 'copy-v1'::text)", "(topic = ANY (ARRAY["+topics.map(t=>literal(t)+'::text').join(', ')+"]))",
    '(weight = ANY (ARRAY[0, 20, 80]))',...names.slice(5,11).map(n=>'('+n+' >= 0)')]
  if(structure.pk!=='PRIMARY KEY (scope_ref, owner_revision, algorithm, day, topic)'||
    JSON.stringify(structure.guards?.sort())!==JSON.stringify(guards.sort())||
    !structure.immutable||!structure.private)throw Error('Unexpected daily learning table protections')
  for(const [signature,body,definer,volatility] of functions) {
    const proc=(await db.query(`SELECT proowner=current_user::regrole AS owned,prosrc AS body,prosecdef AS definer,provolatile AS volatility,
      proconfig=ARRAY['search_path=pg_catalog'] AS fixed_path,
      NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_function_privilege(r,p.oid,'EXECUTE')) AS private
      FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,privateRoles])).rows[0]
    if(!proc?.owned||!proc.fixed_path||!proc.private||proc.body!==body||proc.definer!==definer||proc.volatility!==volatility)
      throw Error('Unexpected daily learning helper')
  }
  return true
}

export async function installSaraDailyLearning(db) {
  const values=await catalogBody()
  if(await verifyExisting(db,values)) {
    await wrapCallers(db)
    return
  }
  await installSnapshot(db)
  await db.query(`CREATE FUNCTION ${storage}.catalog() RETURNS TABLE(topic text,kind text,baseline text,alternative text)
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $copy$${values}$copy$`)
  await db.query(`REVOKE ALL ON FUNCTION ${storage}.catalog() FROM PUBLIC`)
  await db.query(refresh)
  await db.query(copy)
  await db.query(`REVOKE ALL ON FUNCTION ${live}.refresh_sara_learning(text,text,text),${live}.sara_learning_copy(text,text,text,uuid,uuid,text,text) FROM PUBLIC`)
  if(!await verifyExisting(db,values))throw Error('Daily learning manifest missing after installation')
  await wrapCallers(db)
}
