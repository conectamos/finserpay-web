import {readFile} from 'node:fs/promises'

const live='movil_collections_live',store='movil_collections_model'
const worker='movil_collections_live_worker'
const privateRoles=['PUBLIC',worker,'movil_collections_control_writer','movil_collections_identity_reader']
const mode="current_setting('finser.sara_model_mode',true)"
const candidateSignature=live+'.candidate(text,text,text,uuid,uuid)'
const maxCall=3648000,maxDaily=1000000000
const catalogURL=new URL('../../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url)
const quote=value=>"'"+value.replaceAll("'","''")+"'"

export async function saraEconomicCatalog(){
  const catalog=JSON.parse(await readFile(catalogURL,'utf8'))
  const descriptors=new Set(),phrases=new Set()
  if(!Array.isArray(catalog)||catalog.length!==10)throw Error('Unexpected model copy catalog')
  for(const entry of catalog){
    const {descriptor,kind,baselines,variants}=entry
    if(Object.keys(entry).sort().join(',')!=='baselines,descriptor,kind,variants'||!/^([a-z_]+)$/.test(descriptor)||
       descriptors.has(descriptor)||!['greeting','clarification'].includes(kind)||!Array.isArray(baselines)||
       !baselines.length||!Array.isArray(variants)||variants.length!==2)throw Error('Unexpected model copy entry')
    descriptors.add(descriptor)
    for(const phrase of [...baselines,...variants]){
      if(typeof phrase!=='string'||phrase.trim()!==phrase||phrase.length>180||phrase.length<8||
         /[\p{N}\r\n@<>$]|https?:|www\./iu.test(phrase)||phrases.has(phrase))throw Error('Invalid model public copy')
      phrases.add(phrase)
    }
  }
  return catalog
}
function catalogBody(catalog){
  return ' VALUES '+catalog.flatMap(entry=>entry.baselines.map(base=>
    '('+[entry.descriptor,entry.kind,base,...entry.variants].map(quote).join(',')+')')).join(',\n')+' '
}

const budgetSchema=`
CREATE TABLE ${store}.daily_budget(
  utc_day date PRIMARY KEY, limit_nanos bigint NOT NULL CHECK(limit_nanos BETWEEN ${maxCall} AND ${maxDaily}),
  spent_nanos bigint NOT NULL DEFAULT 0 CHECK(spent_nanos>=0), reserved_nanos bigint NOT NULL DEFAULT 0 CHECK(reserved_nanos>=0)
);
CREATE TABLE ${store}.attempt(
  native_digest text PRIMARY KEY CHECK(native_digest~'^[a-f0-9]{64}$'),reservation_ref uuid UNIQUE NOT NULL,
  utc_day date NOT NULL REFERENCES ${store}.daily_budget(utc_day),scope_ref text NOT NULL,owner_revision text NOT NULL,
  inbound_id uuid NOT NULL,conversation_version integer NOT NULL CHECK(conversation_version>0),descriptor text NOT NULL,
  state text NOT NULL CHECK(state IN ('reserved','settled','uncertain')),actual_nanos bigint CHECK(actual_nanos BETWEEN 0 AND 9007199254740991),
  chosen text CHECK(chosen IN ('a','b')),reserved_at timestamptz NOT NULL,settled_at timestamptz,
  CHECK((state='reserved' AND actual_nanos IS NULL AND chosen IS NULL AND settled_at IS NULL)
    OR (state='settled' AND actual_nanos IS NOT NULL AND settled_at IS NOT NULL)
    OR (state='uncertain' AND actual_nanos IS NULL AND chosen IS NULL AND settled_at IS NOT NULL))
);
CREATE INDEX sara_model_pending ON ${store}.attempt(state,reserved_at);
`
const digestBody=` SELECT encode(sha256(convert_to('sara-economic-native-v1/'||phone||'/'||wamid,'UTF8')),'hex') `
const nativeDigest=(phone,wamid)=>`${store}.native_digest(${phone},${wamid})`
const chooseBody=`
DECLARE answer text;phone text;ref text;
BEGIN
 IF ${mode} IS DISTINCT FROM 'v1' AND except_outbox IS NULL THEN RETURN baseline_arg; END IF;
 IF kind_arg NOT IN ('greeting','clarification') OR NOT EXISTS(SELECT FROM ${store}.catalog() p WHERE p.kind=kind_arg AND p.baseline=baseline_arg)
   THEN RETURN baseline_arg; END IF;
 SELECT m."metaPhoneNumberId" INTO phone FROM public."AttentionMessage" m WHERE m.id=inbound AND m.direction='inbound'
   AND m."metaWamid"=wamid AND (m.attachment IS NULL OR m.attachment='null'::jsonb);
 IF NOT FOUND THEN RETURN baseline_arg; END IF;
 ref:=${nativeDigest('phone','wamid')};
 SELECT CASE x.chosen WHEN 'a' THEN p.variant_a WHEN 'b' THEN p.variant_b END INTO answer
  FROM ${store}.attempt x JOIN ${store}.catalog() p ON p.descriptor=x.descriptor AND p.kind=kind_arg AND p.baseline=baseline_arg
  WHERE x.native_digest=ref AND x.scope_ref=s AND x.owner_revision=rev AND x.inbound_id=inbound
    AND x.conversation_version=version AND x.state='settled' AND x.chosen IS NOT NULL;
 IF answer IS NULL THEN RETURN baseline_arg; END IF;
 IF except_outbox IS NOT NULL AND NOT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
   WHERE t.inbound_id=inbound AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
     AND t.outbox_id=except_outbox AND t.action_kind=kind_arg AND t.source_digest IS NULL AND t.document_digest IS NULL
     AND o.text=answer AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI') THEN RETURN baseline_arg; END IF;
 RETURN answer;
END `
const admitBody=`
DECLARE current_row record;ref text;loc uuid;day date;cap bigint;reservation uuid;stale record;phone text;
BEGIN
 IF ${mode} IS DISTINCT FROM 'v1' OR cap_nanos NOT BETWEEN ${maxCall} AND ${maxDaily}
   OR expected_version<1 OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN; END IF;
 -- All writers use this short lock. No API call runs in the transaction.
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0)) THEN RETURN; END IF;
 SELECT m."conversationId",m."metaPhoneNumberId" INTO loc,phone FROM public."AttentionMessage" m
  WHERE m.id=inbound AND m.direction='inbound' AND (m.attachment IS NULL OR m.attachment='null'::jsonb);
 IF loc IS NULL THEN RETURN; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
 SELECT * INTO current_row FROM ${live}.candidate(s,rev,proof,inbound,NULL);
 IF NOT FOUND OR current_row.conversation_version<>expected_version OR NOT EXISTS(SELECT FROM ${store}.catalog() p
   WHERE p.kind=current_row.action_kind AND p.baseline=current_row.reply_text AND p.descriptor=expected_descriptor)
   OR EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=inbound) THEN RETURN; END IF;
 ref:=${nativeDigest('phone','current_row.inbound_wamid')};
 IF ref IS NULL OR EXISTS(SELECT FROM ${store}.attempt a WHERE a.native_digest=ref) THEN RETURN; END IF;
 -- Conservatively consume older abandoned reservations without reopening.
 FOR stale IN SELECT a.native_digest,a.utc_day FROM ${store}.attempt a WHERE a.state='reserved'
   AND a.reserved_at<clock_timestamp()-interval '2 minutes' ORDER BY a.reserved_at LIMIT 32 LOOP
   UPDATE ${store}.daily_budget b SET reserved_nanos=b.reserved_nanos-${maxCall},spent_nanos=b.spent_nanos+${maxCall} WHERE b.utc_day=stale.utc_day;
   UPDATE ${store}.attempt a SET state='uncertain',settled_at=clock_timestamp() WHERE a.native_digest=stale.native_digest;
 END LOOP;
 day:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
 INSERT INTO ${store}.daily_budget(utc_day,limit_nanos) VALUES(day,cap_nanos) ON CONFLICT(utc_day) DO NOTHING;
 SELECT b.limit_nanos INTO cap FROM ${store}.daily_budget b WHERE b.utc_day=day;
 IF cap IS DISTINCT FROM cap_nanos THEN RETURN; END IF;
 UPDATE ${store}.daily_budget b SET reserved_nanos=b.reserved_nanos+${maxCall} WHERE b.utc_day=day
   AND b.spent_nanos+b.reserved_nanos+${maxCall}<=b.limit_nanos;
 IF NOT FOUND THEN RETURN; END IF;
 reservation:=gen_random_uuid();
 INSERT INTO ${store}.attempt(native_digest,reservation_ref,utc_day,scope_ref,owner_revision,inbound_id,conversation_version,descriptor,state,reserved_at)
  VALUES(ref,reservation,day,s,rev,inbound,expected_version,expected_descriptor,'reserved',clock_timestamp());
 RETURN QUERY SELECT reservation;
END `
const settleBody=`
DECLARE a record;current_row record;selected_choice text;loc uuid;
BEGIN
 IF ${mode} IS DISTINCT FROM 'v1' OR actual IS NOT NULL AND actual NOT BETWEEN 0 AND 9007199254740991
   OR proposed IS NOT NULL AND proposed NOT IN ('a','b') THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
 SELECT x.* INTO a FROM ${store}.attempt x WHERE x.reservation_ref=reservation AND x.scope_ref=s AND x.owner_revision=rev;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM ${live}.scope sc WHERE sc.scope_ref=s AND sc.owner_revision=rev AND sc.proof_digest=proof) THEN RETURN false; END IF;
 IF a.state<>'reserved' THEN RETURN false; END IF;
 -- Cost is recorded even if the chat changes or authorization expires.
 IF actual IS NOT NULL AND actual<=${maxCall} AND proposed IS NOT NULL AND clock_timestamp()<a.reserved_at+interval '2 minutes'
   AND EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN
  SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=a.inbound_id AND m.direction='inbound'
   AND (m.attachment IS NULL OR m.attachment='null'::jsonb);
  IF loc IS NOT NULL THEN
   PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
   SELECT * INTO current_row FROM ${live}.candidate(s,rev,proof,a.inbound_id,NULL);
   IF FOUND AND current_row.conversation_version=a.conversation_version AND NOT EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=a.inbound_id)
     AND EXISTS(SELECT FROM ${store}.catalog() p WHERE p.kind=current_row.action_kind AND p.baseline=current_row.reply_text AND p.descriptor=a.descriptor)
    THEN selected_choice:=proposed; END IF;
  END IF;
 END IF;
 UPDATE ${store}.daily_budget b SET reserved_nanos=b.reserved_nanos-${maxCall},spent_nanos=b.spent_nanos+coalesce(actual,${maxCall}) WHERE b.utc_day=a.utc_day;
 UPDATE ${store}.attempt x SET state=CASE WHEN actual IS NULL THEN 'uncertain' ELSE 'settled' END,
  actual_nanos=actual,chosen=selected_choice,settled_at=clock_timestamp() WHERE x.reservation_ref=reservation;
 RETURN selected_choice IS NOT NULL;
END `

function functions(values){
  return [
    [store+'.catalog()',`CREATE FUNCTION ${store}.catalog() RETURNS TABLE(descriptor text,kind text,baseline text,variant_a text,variant_b text)
      LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $model$${values}$model$`,values,false,'i',false],
    [store+'.native_digest(text,text)',`CREATE FUNCTION ${store}.native_digest(phone text,wamid text) RETURNS text
      LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $model$${digestBody}$model$`,digestBody,false,'i',false],
    [store+'.choose_copy(text,text,text,uuid,int,text,text,text,uuid)',`CREATE FUNCTION ${store}.choose_copy(s text,rev text,proof text,inbound uuid,version int,kind_arg text,baseline_arg text,wamid text,except_outbox uuid) RETURNS text
      LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $model$${chooseBody}$model$`,chooseBody,false,'s',false],
    [live+'.sara_model_admit(text,text,text,uuid,int,text,bigint)',`CREATE FUNCTION ${live}.sara_model_admit(s text,rev text,proof text,inbound uuid,expected_version int,expected_descriptor text,cap_nanos bigint)
      RETURNS TABLE(reservation_ref uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $model$${admitBody}$model$`,admitBody,true,'v',true],
    [live+'.sara_model_settle(text,text,text,uuid,bigint,text)',`CREATE FUNCTION ${live}.sara_model_settle(s text,rev text,proof text,reservation uuid,actual bigint,proposed text)
      RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $model$${settleBody}$model$`,settleBody,true,'v',true],
  ]
}
const normalize=body=>body.replaceAll('\r\n','\n')
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.prorows::int AS estimate,
    p.procost::int AS cost,p.proowner::text AS owner,p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,p.proconfig::text AS config,
    p.proretset AS set_returning,pg_get_function_result(p.oid) AS result,p.proowner=current_user::regrole AS owned
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)return null
  const {body,ddl,...authority}=rows[0]
  return {body:normalize(body),ddl:normalize(ddl),authority}
}
async function verifyStorage(db,defs,grantRuntime){
  const {rows:[schema]}=await db.query(`SELECT nspowner=current_user::regrole AS owned,
    NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_schema_privilege(r,oid,'USAGE,CREATE')) AS restricted,
    NOT EXISTS(SELECT FROM aclexplode(coalesce(nspacl,acldefault('n',nspowner))) x WHERE x.grantee<>nspowner) AS owner_acl
    FROM pg_namespace WHERE nspname=$1`,[store,privateRoles.slice(1)])
  if(!schema)return false
  if(!schema.owned||!schema.restricted||!schema.owner_acl)throw Error('Model schema ownership')
  const shapes={daily_budget:{columns:['utc_day','limit_nanos','spent_nanos','reserved_nanos'],pk:'PRIMARY KEY (utc_day)',checks:3},
    attempt:{columns:['native_digest','reservation_ref','utc_day','scope_ref','owner_revision','inbound_id','conversation_version','descriptor','state','actual_nanos','chosen','reserved_at','settled_at'],pk:'PRIMARY KEY (native_digest)',checks:6}}
  for(const [name,shape] of Object.entries(shapes)){
    const {rows:[table]}=await db.query(`SELECT relowner=current_user::regrole AND relkind='r' AS owned,
      NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')) AS restricted,
      NOT EXISTS(SELECT FROM aclexplode(coalesce(relacl,acldefault('r',relowner))) x WHERE x.grantee<>relowner) AS owner_acl,
      (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) AS columns,
      (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid AND contype='p') AS pk,
      (SELECT count(*)::int FROM pg_constraint WHERE conrelid=c.oid AND contype='c' AND convalidated) AS checks,
      (SELECT count(*)::int FROM pg_constraint WHERE conrelid=c.oid AND contype='u' AND convalidated) AS unique_count,
      (SELECT count(*)::int FROM pg_constraint WHERE conrelid=c.oid AND contype='f' AND convalidated) AS fk_count
      FROM pg_class c WHERE c.oid=to_regclass($1)`,[store+'.'+name,privateRoles.slice(1)])
    if(!table?.owned||!table.restricted||!table.owner_acl||JSON.stringify(table.columns)!==JSON.stringify(shape.columns)||
       table.pk!==shape.pk||table.checks!==shape.checks||(name==='attempt'&&(table.unique_count!==1||table.fk_count!==1)))throw Error('Model ledger privileges or shape')
  }
  for(const [signature,,body,definer,volatility,grant] of defs){
    const allowed=grantRuntime&&grant
    const found=await definition(db,signature)
    const {rows:[acl]}=await db.query(`SELECT has_function_privilege($2,p.oid,'EXECUTE') AS worker,
      NOT EXISTS(SELECT FROM unnest($3::text[]) role WHERE has_function_privilege(role,p.oid,'EXECUTE')) AS other,
      NOT EXISTS(SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) x
        WHERE x.grantee<>proowner AND NOT ($4::boolean AND x.grantee=to_regrole($2)::oid AND x.privilege_type='EXECUTE' AND NOT x.is_grantable)) AS exact_acl
      FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,worker,privateRoles.slice(2),allowed])
    if(!found||!found.authority.owned||found.body!==normalize(body)||found.authority.definer!==definer||
       found.authority.volatility!==volatility||found.authority.config!=='{search_path=pg_catalog}'||
       acl?.worker!==allowed||!acl?.other||!acl.exact_acl)throw Error('Model function controls')
  }
  return true
}
async function wrapCandidate(db,readOnly=false){
  const before=await definition(db,candidateSignature)
  if(!before||before.authority.estimate!==1||!before.authority.owned||!before.authority.definer||
     before.authority.volatility!=='s'||before.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected model candidate authority')
  const columns='inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind'
  const start=` SELECT ${columns},CASE WHEN (${mode}='v1' OR except_outbox IS NOT NULL) AND base.action_kind IN ('greeting','clarification')
    THEN ${store}.choose_copy(s,rev,proof,base.inbound_id,base.conversation_version,base.action_kind,base.reply_text,base.inbound_wamid,except_outbox) ELSE base.reply_text END
    FROM (`
  const end=`) AS base(${columns},reply_text) `
  if(before.body.includes(store+'.choose_copy(')){
    if(!before.body.startsWith(start)||!before.body.endsWith(end)||before.body.split(store+'.choose_copy(').length!==2)
      throw Error('Unexpected model candidate wrapper')
    return
  }
  if(readOnly)throw Error('Model candidate wrapper not installed')
  const wrapped=start+before.body+end
  if(before.ddl.split(before.body).length!==2)throw Error('Unexpected model candidate definition')
  await db.query(before.ddl.replace(before.body,()=>wrapped))
  const after=await definition(db,candidateSignature)
  if(after.body!==wrapped||JSON.stringify(after.authority)!==JSON.stringify(before.authority))throw Error('Model candidate authority changed')
}
// The production installation is dormant. Existing deployments validate an
// exact worker definer allowlist before doing any work. Granting an extra
// function while that process is still active would interrupt its service.
// Explicit grantRuntime is used by disposable model-execution fixtures.
export async function installSaraEconomicModel(db,{grantRuntime=false}={}){
  if(typeof grantRuntime!=='boolean')throw Error('Invalid model installation access')
  const defs=functions(catalogBody(await saraEconomicCatalog()))
  if(!await verifyStorage(db,defs,grantRuntime)){
    if((await db.query('SELECT EXISTS(SELECT FROM unnest($1::text[]) f WHERE to_regprocedure(f) IS NOT NULL) AS present',[defs.map(item=>item[0])])).rows[0].present)
      throw Error('Partial model installation')
    await db.query(`CREATE SCHEMA ${store}`)
    await db.query(`REVOKE ALL ON SCHEMA ${store} FROM ${privateRoles.join(',')}`)
    for(const ddl of budgetSchema.split(';').map(value=>value.trim()).filter(Boolean))await db.query(ddl)
    await db.query(`REVOKE ALL ON TABLE ${store}.daily_budget,${store}.attempt FROM ${privateRoles.join(',')}`)
    for(const [signature,ddl,,,,grant] of defs){
      await db.query(ddl)
      await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM ${privateRoles.join(',')}`)
      if(grantRuntime&&grant)await db.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${worker}`)
    }
    if(!await verifyStorage(db,defs,grantRuntime))throw Error('Model manifest not installed')
  }
  await wrapCandidate(db)
}
export async function verifySaraEconomicModel(db,{grantRuntime=false}={}){
  if(typeof grantRuntime!=='boolean')throw Error('Invalid model installation access')
  const defs=functions(catalogBody(await saraEconomicCatalog()))
  if(!await verifyStorage(db,defs,grantRuntime))throw Error('Model storage not installed')
  await wrapCandidate(db,true)
  return true
}
