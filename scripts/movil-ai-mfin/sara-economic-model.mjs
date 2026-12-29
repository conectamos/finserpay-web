import {readFile} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'

const live='movil_collections_live',store='movil_collections_model'
const worker='movil_collections_live_worker'
const privateRoles=['PUBLIC',worker,'movil_collections_control_writer','movil_collections_identity_reader']
const mode="current_setting('finser.sara_model_mode',true)"
const daptaMode="current_setting('finser.sara_model_provider',true)"
const candidateSignature=live+'.candidate(text,text,text,uuid,uuid)'
const maxCall=3648000,maxDaily=1000000000
// Dapta Flow Studio returns no per-run credit accounting. Reserve a conservative
// fixed maximum before every call, even if the response is lost. This allowance
// covers the bounded minimised prompt and 200-answer-token node configuration.
export const daptaCallCredits=10
export const daptaMaxDailyCredits=10000
const catalogURL=new URL('../../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url)
const salesCatalogURL=new URL('../../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url)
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

// Dapta uses credits, not USD nanodollars; do not change the meaning of old
// accounting rows. The two ledgers share the native digest and advisory lock.
const daptaBudgetSchema=`
CREATE TABLE ${store}.dapta_daily_budget(
 utc_day date PRIMARY KEY, limit_credits bigint NOT NULL CHECK(limit_credits BETWEEN ${daptaCallCredits} AND ${daptaMaxDailyCredits}),
 spent_credits bigint NOT NULL DEFAULT 0 CHECK(spent_credits>=0 AND spent_credits<=limit_credits)
);
CREATE TABLE ${store}.dapta_attempt(
 native_digest text PRIMARY KEY CHECK(native_digest~'^[a-f0-9]{64}$'),reservation_ref uuid UNIQUE NOT NULL,
 utc_day date NOT NULL REFERENCES ${store}.dapta_daily_budget(utc_day),scope_ref text NOT NULL,owner_revision text NOT NULL,
 proof_digest text NOT NULL CHECK(proof_digest~'^[a-f0-9]{64}$'),
 inbound_id uuid NOT NULL,conversation_version integer NOT NULL CHECK(conversation_version>0),descriptor text NOT NULL,
 state text NOT NULL CHECK(state IN ('reserved','settled','uncertain')),reply_text text,
 reserved_at timestamptz NOT NULL,settled_at timestamptz,
 CHECK((state='reserved' AND reply_text IS NULL AND settled_at IS NULL)
   OR (state='settled' AND reply_text IS NOT NULL AND settled_at IS NOT NULL)
   OR (state='uncertain' AND reply_text IS NULL AND settled_at IS NOT NULL))
);
CREATE INDEX sara_dapta_pending ON ${store}.dapta_attempt(state,reserved_at);
`

// Same finite vocabulary as the runtime validator (no numeric or identifying
// text). PostgreSQL C locale and explicit translation avoid locale folding
// differences for accented Spanish letters.
const daptaSocialWords=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-social-words.json',import.meta.url),'utf8'))
if(!Array.isArray(daptaSocialWords)||!daptaSocialWords.length||new Set(daptaSocialWords).size!==daptaSocialWords.length||
 daptaSocialWords.some(word=>typeof word!=='string'||!/^[a-záéíóúüñ]+$/.test(word)||word!==word.normalize('NFC')))
 throw Error('Invalid Dapta social vocabulary')
const daptaSocialBody=`
 SELECT coalesce(char_length(value) BETWEEN 2 AND 160 AND value=btrim(value) AND value=normalize(value,NFC)
  AND value COLLATE "C" ~ '^[abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;''-]+$'
  AND value COLLATE "C" ~ '[abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZáéíóúüñÁÉÍÓÚÜÑ]'
  AND NOT EXISTS(SELECT FROM regexp_split_to_table(
   translate(value,'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÉÍÓÚÜÑ','abcdefghijklmnopqrstuvwxyzáéíóúüñ'),
   '[^abcdefghijklmnopqrstuvwxyzáéíóúüñ]+') AS token
   WHERE token<>'' AND token NOT IN (${daptaSocialWords.map(quote).join(',')})),false)
`
const daptaSalesDescriptors={
 sales_ask_model:'askModel',sales_ask_mode:'askMode',sales_ask_variant:'askVariant',
 sales_ask_condition:'askCondition',sales_ask_capacity:'askCapacity',
}
function daptaCatalogBody(){
 const catalog=JSON.parse(readFileSync(salesCatalogURL,'utf8'))
 const values=Object.entries(daptaSalesDescriptors).map(([descriptor,key])=>{
  const baseline=catalog[key]
  if(typeof baseline!=='string'||baseline.length<8||baseline.length>180||baseline.trim()!==baseline||
     /[\p{N}\r\n@<>$]|https?:|www\./iu.test(baseline))throw Error('Invalid Dapta sales question')
  return '('+[descriptor,'sales',baseline].map(quote).join(',')+')'
 })
 return ` SELECT p.descriptor,p.kind,p.baseline FROM ${store}.catalog() p UNION ALL VALUES ${values.join(',')} `
}
const daptaPrefixCheck=(reply,kind)=>`${store}.dapta_is_social_copy(${reply}) AND
 (${kind}<>'sales' OR (char_length(${reply})<=80 AND position('?' in ${reply})=0 AND position('¿' in ${reply})=0))`
const daptaChooseBlock=`
 IF ${daptaMode}='dapta-v1' OR except_outbox IS NOT NULL THEN
  SELECT CASE WHEN kind_arg='sales' THEN x.reply_text||chr(10)||chr(10)||baseline_arg ELSE x.reply_text END INTO answer
   FROM ${store}.dapta_attempt x JOIN ${store}.dapta_catalog() p ON p.descriptor=x.descriptor AND p.kind=kind_arg AND p.baseline=baseline_arg
   WHERE x.native_digest=ref AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof AND x.inbound_id=inbound
     AND x.conversation_version=version AND x.state='settled' AND ${daptaPrefixCheck('x.reply_text','kind_arg')};
  IF answer IS NOT NULL THEN
   IF except_outbox IS NOT NULL AND NOT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
     WHERE t.inbound_id=inbound AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
       AND t.outbox_id=except_outbox AND t.action_kind=kind_arg AND t.source_digest IS NULL AND t.document_digest IS NULL
       AND o.text=answer AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL
       AND o."authorName"=CASE WHEN kind_arg='sales' THEN 'Sofía · MOVIL AI' ELSE 'Sara · MOVIL AI' END) THEN RETURN baseline_arg; END IF;
   RETURN answer;
  END IF;
  IF ${daptaMode}='dapta-v1' AND except_outbox IS NULL THEN RETURN baseline_arg; END IF;
 END IF;
 IF kind_arg='sales' THEN RETURN baseline_arg; END IF;
`
const daptaChooseBody=chooseBody
 .replace("kind_arg NOT IN ('greeting','clarification') OR NOT EXISTS(SELECT FROM "+store+".catalog()",()=>"kind_arg NOT IN ('greeting','clarification','sales') OR NOT EXISTS(SELECT FROM "+store+".dapta_catalog()")
 .replace(' SELECT CASE x.chosen',()=>daptaChooseBlock+' SELECT CASE x.chosen')
const daptaAdmitBody=`
DECLARE current_row record;ref text;loc uuid;day date;cap bigint;reservation uuid;phone text;
BEGIN
 IF ${mode} IS DISTINCT FROM 'v1' OR ${daptaMode} IS DISTINCT FROM 'dapta-v1'
  OR cap_credits IS NULL OR cap_credits NOT BETWEEN ${daptaCallCredits} AND ${daptaMaxDailyCredits}
  OR expected_version<1 OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN; END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0)) THEN RETURN; END IF;
 SELECT m."conversationId",m."metaPhoneNumberId" INTO loc,phone FROM public."AttentionMessage" m
  WHERE m.id=inbound AND m.direction='inbound' AND (m.attachment IS NULL OR m.attachment='null'::jsonb);
 IF loc IS NULL THEN RETURN; END IF;
 PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
 SELECT * INTO current_row FROM ${live}.candidate(s,rev,proof,inbound,NULL);
 IF NOT FOUND OR current_row.conversation_version<>expected_version OR current_row.action_kind NOT IN ('greeting','clarification','sales')
  OR NOT EXISTS(SELECT FROM ${store}.dapta_catalog() p WHERE p.kind=current_row.action_kind
     AND p.baseline=current_row.reply_text AND p.descriptor=expected_descriptor)
  OR EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=inbound) THEN RETURN; END IF;
 ref:=${nativeDigest('phone','current_row.inbound_wamid')};
 IF ref IS NULL OR EXISTS(SELECT FROM ${store}.dapta_attempt a WHERE a.native_digest=ref)
  OR EXISTS(SELECT FROM ${store}.attempt a WHERE a.native_digest=ref) THEN RETURN; END IF;
 -- Never reopen a request, including abandoned reservations. Admission has
 -- already charged the conservative allowance even for uncertain responses.
 UPDATE ${store}.dapta_attempt x SET state='uncertain',settled_at=clock_timestamp()
  WHERE x.native_digest IN (SELECT a.native_digest FROM ${store}.dapta_attempt a WHERE a.state='reserved'
   AND a.reserved_at<clock_timestamp()-interval '2 minutes' ORDER BY a.reserved_at LIMIT 32);
 day:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
 INSERT INTO ${store}.dapta_daily_budget(utc_day,limit_credits) VALUES(day,cap_credits) ON CONFLICT(utc_day) DO NOTHING;
 SELECT b.limit_credits INTO cap FROM ${store}.dapta_daily_budget b WHERE b.utc_day=day;
 IF cap IS DISTINCT FROM cap_credits THEN RETURN; END IF;
 UPDATE ${store}.dapta_daily_budget b SET spent_credits=b.spent_credits+${daptaCallCredits} WHERE b.utc_day=day
  AND b.spent_credits+${daptaCallCredits}<=b.limit_credits;
 IF NOT FOUND THEN RETURN; END IF;
 reservation:=gen_random_uuid();
 INSERT INTO ${store}.dapta_attempt(native_digest,reservation_ref,utc_day,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version,descriptor,state,reserved_at)
  VALUES(ref,reservation,day,s,rev,proof,inbound,expected_version,expected_descriptor,'reserved',clock_timestamp());
 RETURN QUERY SELECT reservation;
END `
const daptaSettleBody=`
DECLARE a record;current_row record;selected_reply text;loc uuid;
BEGIN
 IF ${mode} IS DISTINCT FROM 'v1' OR ${daptaMode} IS DISTINCT FROM 'dapta-v1' THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
 SELECT x.* INTO a FROM ${store}.dapta_attempt x WHERE x.reservation_ref=reservation
  AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
 IF NOT FOUND OR a.state<>'reserved' THEN RETURN false; END IF;
 IF ${store}.dapta_is_social_copy(proposed_reply) AND clock_timestamp()<a.reserved_at+interval '2 minutes'
  AND EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN
  SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=a.inbound_id AND m.direction='inbound'
   AND (m.attachment IS NULL OR m.attachment='null'::jsonb);
  IF loc IS NOT NULL THEN
   PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
   SELECT * INTO current_row FROM ${live}.candidate(s,rev,proof,a.inbound_id,NULL);
   IF FOUND AND current_row.conversation_version=a.conversation_version AND current_row.action_kind IN ('greeting','clarification','sales')
    AND NOT EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=a.inbound_id)
    AND ${daptaPrefixCheck('proposed_reply','current_row.action_kind')}
    AND EXISTS(SELECT FROM ${store}.dapta_catalog() p WHERE p.kind=current_row.action_kind
      AND p.baseline=current_row.reply_text AND p.descriptor=a.descriptor)
      AND EXISTS(SELECT FROM public."AttentionMessage" m WHERE m.id=a.inbound_id
       AND ${nativeDigest('m."metaPhoneNumberId"','m."metaWamid"')}=a.native_digest)
    THEN selected_reply:=proposed_reply; END IF;
  END IF;
 END IF;
 UPDATE ${store}.dapta_attempt x SET state=CASE WHEN selected_reply IS NULL THEN 'uncertain' ELSE 'settled' END,
  reply_text=selected_reply,settled_at=clock_timestamp() WHERE x.reservation_ref=reservation;
 RETURN selected_reply IS NOT NULL;
END `

function daptaFunctions(){
 const catalog=daptaCatalogBody()
 return [
  [store+'.dapta_catalog()',`CREATE FUNCTION ${store}.dapta_catalog() RETURNS TABLE(descriptor text,kind text,baseline text)
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $model$${catalog}$model$`,catalog,false,'i',false],
  [store+'.dapta_is_social_copy(text)',`CREATE FUNCTION ${store}.dapta_is_social_copy(value text) RETURNS boolean
    LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $model$${daptaSocialBody}$model$`,daptaSocialBody,false,'i',false],
  [live+'.sara_dapta_admit(text,text,text,uuid,int,text,bigint)',`CREATE FUNCTION ${live}.sara_dapta_admit(s text,rev text,proof text,inbound uuid,expected_version int,expected_descriptor text,cap_credits bigint)
    RETURNS TABLE(reservation_ref uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $model$${daptaAdmitBody}$model$`,daptaAdmitBody,true,'v',true],
  [live+'.sara_dapta_settle(text,text,text,uuid,text)',`CREATE FUNCTION ${live}.sara_dapta_settle(s text,rev text,proof text,reservation uuid,proposed_reply text)
    RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $model$${daptaSettleBody}$model$`,daptaSettleBody,true,'v',true],
 ]
}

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
async function verifyModelFunctions(db,defs,grantRuntime,overrideChoose=false){
  for(const [signature,,body,definer,volatility,grant] of defs){
    const allowed=grantRuntime&&grant
    const expected=overrideChoose&&signature.startsWith(store+'.choose_copy(')?daptaChooseBody:body
    const found=await definition(db,signature)
    const {rows:[acl]}=await db.query(`SELECT has_function_privilege($2,p.oid,'EXECUTE') AS worker,
      NOT EXISTS(SELECT FROM unnest($3::text[]) role WHERE has_function_privilege(role,p.oid,'EXECUTE')) AS other,
      NOT EXISTS(SELECT FROM aclexplode(coalesce(proacl,acldefault('f',proowner))) x
        WHERE x.grantee<>proowner AND NOT ($4::boolean AND x.grantee=to_regrole($2)::oid AND x.privilege_type='EXECUTE' AND NOT x.is_grantable)) AS exact_acl
      FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,worker,privateRoles.slice(2),allowed])
    if(!found||!found.authority.owned||found.body!==normalize(expected)||found.authority.definer!==definer||
       found.authority.volatility!==volatility||found.authority.config!=='{search_path=pg_catalog}'||
       acl?.worker!==allowed||!acl?.other||!acl.exact_acl)throw Error('Model function controls')
  }
}

/** Verify the dedicated Dapta ledger and return its exact access state. */
async function verifyDaptaStorage(db){
 const defs=daptaFunctions()
 const {rows:[present]}=await db.query(`SELECT to_regclass($1) IS NOT NULL AS budget,to_regclass($2) IS NOT NULL AS attempt,
   (SELECT count(*)::int FROM unnest($3::text[]) f WHERE to_regprocedure(f) IS NOT NULL) AS functions`,
   [store+'.dapta_daily_budget',store+'.dapta_attempt',defs.map(item=>item[0])])
 if(!present?.budget&&!present?.attempt&&present?.functions===0)return null
 if(!present?.budget||!present?.attempt||present.functions!==defs.length)throw Error('Partial Dapta model installation')
 const shapes={
  dapta_daily_budget:{columns:['utc_day','limit_credits','spent_credits'],types:['date','bigint','bigint'],nullable:[],checks:2,pk:'PRIMARY KEY (utc_day)',unique:[],foreign:[]},
  dapta_attempt:{columns:['native_digest','reservation_ref','utc_day','scope_ref','owner_revision','proof_digest','inbound_id','conversation_version','descriptor','state','reply_text','reserved_at','settled_at'],
   types:['text','uuid','date','text','text','text','uuid','integer','text','text','text','timestamp with time zone','timestamp with time zone'],
   nullable:['reply_text','settled_at'],checks:5,pk:'PRIMARY KEY (native_digest)',unique:['UNIQUE (reservation_ref)'],foreign:['FOREIGN KEY (utc_day) REFERENCES movil_collections_model.dapta_daily_budget(utc_day)']}
 }
 for(const [name,shape] of Object.entries(shapes)){
  const {rows:[table]}=await db.query(`SELECT c.relowner=current_user::regrole AND c.relkind='r' AND NOT c.relrowsecurity AND NOT c.relforcerowsecurity AS owned,
   NOT EXISTS(SELECT FROM unnest($2::text[]) r WHERE has_table_privilege(r,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
   OR has_any_column_privilege(r,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')) AS restricted,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) x WHERE x.grantee<>c.relowner) AS owner_acl,
   (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) AS columns,
   (SELECT array_agg(format_type(atttypid,atttypmod) ORDER BY attnum) FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped) AS types,
   ARRAY(SELECT attname::text FROM pg_attribute WHERE attrelid=c.oid AND attnum>0 AND NOT attisdropped AND NOT attnotnull ORDER BY attnum) AS nullable,
   (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid AND contype='p' AND convalidated) AS pk,
   (SELECT count(*)::int FROM pg_constraint WHERE conrelid=c.oid AND contype='c' AND convalidated) AS checks,
   ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid AND contype='u' AND convalidated ORDER BY conname) AS unique,
   ARRAY(SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=c.oid AND contype='f' AND convalidated ORDER BY conname) AS foreign
   FROM pg_class c WHERE c.oid=to_regclass($1)`,[store+'.'+name,privateRoles.slice(1)])
  if(!table?.owned||!table.restricted||!table.owner_acl||
   ['columns','types','nullable','unique','foreign'].some(key=>JSON.stringify(table[key])!==JSON.stringify(shape[key]))||
   table.pk!==shape.pk||table.checks!==shape.checks)throw Error('Dapta model ledger controls')
 }
 const {rows:[grants]}=await db.query(`SELECT array_agg(has_function_privilege($2,f::regprocedure,'EXECUTE') ORDER BY f) AS access
   FROM unnest($1::text[]) f`,[defs.filter(item=>item[5]).map(item=>item[0]),worker])
 if(!Array.isArray(grants?.access)||grants.access.length!==2||grants.access[0]!==grants.access[1])throw Error('Partial Dapta model permissions')
 const active=grants.access[0]===true
 await verifyModelFunctions(db,defs,active)
 return active?'active':'dormant'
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
  const daptaAccess=await verifyDaptaStorage(db)
  // Never enable both providers on the same native ledger.
  if(daptaAccess&&grantRuntime)throw Error('Competing model installation access')
  await verifyModelFunctions(db,defs,grantRuntime,daptaAccess!==null)
  return true
}
const candidateKinds="AND base.action_kind IN ('greeting','clarification')"
const daptaCandidateKinds="AND base.action_kind IN ('greeting','clarification','sales')"
async function wrapCandidate(db,readOnly=false){
  const before=await definition(db,candidateSignature)
  if(!before||before.authority.estimate!==1||!before.authority.owned||!before.authority.definer||
     before.authority.volatility!=='s'||before.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected model candidate authority')
  const columns='inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind'
  const hasDapta=(await db.query("SELECT to_regclass('movil_collections_model.dapta_attempt') IS NOT NULL AS installed")).rows[0].installed
  const start=` SELECT ${columns},CASE WHEN (${mode}='v1' OR except_outbox IS NOT NULL) ${hasDapta?daptaCandidateKinds:candidateKinds}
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

/** Only extend the previously reviewed outer candidate allow-list. The
 * private voice candidate and pre-send functions remain byte-for-byte. The
 * exact owner-retry candidate hash must move by CAS in the same transaction. */
async function extendDaptaCandidate(db){
 const before=await definition(db,candidateSignature)
 if(!before?.body.includes(store+'.choose_copy(')||before.body.split(candidateKinds).length!==2||
    before.body.includes(daptaCandidateKinds)||before.ddl.split(before.body).length!==2)throw Error('Unexpected Dapta candidate baseline')
 const manifest=(await db.query("SELECT to_regclass('movil_audio.owner_retry_manifest') IS NOT NULL AS installed")).rows[0].installed
 const rawBefore=(await db.query('SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure($1)',[candidateSignature])).rows[0]?.prosrc
 const sha=body=>createHash('sha256').update(body).digest('hex')
 if(typeof rawBefore!=='string')throw Error('Missing Dapta candidate')
 if(manifest){
  const expected=(await db.query('SELECT function_sha FROM movil_audio.owner_retry_manifest WHERE signature=$1 FOR UPDATE',[candidateSignature])).rows
  if(expected.length!==1||expected[0].function_sha!==sha(rawBefore))throw Error('Dapta candidate retry manifest drift')
 }
 const next=before.body.replace(candidateKinds,daptaCandidateKinds)
 await db.query(before.ddl.replace(before.body,()=>next))
 const after=await definition(db,candidateSignature)
 if(after.body!==next||JSON.stringify(after.authority)!==JSON.stringify(before.authority))throw Error('Dapta candidate authority changed')
 if(manifest){
  const rawAfter=(await db.query('SELECT prosrc FROM pg_proc WHERE oid=to_regprocedure($1)',[candidateSignature])).rows[0]?.prosrc
  if(typeof rawAfter!=='string')throw Error('Missing Dapta candidate upgrade')
  const changed=(await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$2 AND function_sha=$3 RETURNING signature',
    [sha(rawAfter),candidateSignature,sha(rawBefore)])).rows
  if(changed.length!==1)throw Error('Dapta candidate retry manifest compare-and-set failed')
 }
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

/** A schema-only exact upgrade. The old candidate and worker grants are untouched. */
export async function installSaraDaptaModel(db){
 await verifySaraEconomicModel(db)
 const prior=await verifyDaptaStorage(db)
 if(prior==='dormant')return true
 if(prior!==null)throw Error('Dapta model already active')
 const signature=store+'.choose_copy(text,text,text,uuid,int,text,text,text,uuid)'
 const before=await definition(db,signature)
 if(before?.body!==normalize(chooseBody)||before.ddl.split(before.body).length!==2)throw Error('Model copy upgrade drift')
 for(const ddl of daptaBudgetSchema.split(';').map(value=>value.trim()).filter(Boolean))await db.query(ddl)
 await db.query(`REVOKE ALL ON TABLE ${store}.dapta_daily_budget,${store}.dapta_attempt FROM ${privateRoles.join(',')}`)
 for(const [name,ddl] of daptaFunctions()){
  await db.query(ddl)
  await db.query(`REVOKE ALL ON FUNCTION ${name} FROM ${privateRoles.join(',')}`)
 }
 await db.query(before.ddl.replace(before.body,()=>daptaChooseBody))
 const after=await definition(db,signature)
 if(after.body!==normalize(daptaChooseBody)||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
  throw Error('Model copy authority changed')
 await extendDaptaCandidate(db)
 return verifySaraDaptaModel(db,{access:'dormant'})
}

export async function verifySaraDaptaModel(db,{access='either'}={}){
 if(!['dormant','active','either'].includes(access))throw Error('Invalid Dapta verification access')
 await verifySaraEconomicModel(db)
 const found=await verifyDaptaStorage(db)
 if(!found||access!=='either'&&found!==access)throw Error('Dapta model access not installed')
 return true
}

export async function grantSaraDaptaModelRuntime(db){
 await verifySaraDaptaModel(db)
 for(const [signature,,,,,grant] of daptaFunctions())if(grant)
  await db.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${worker}`)
 return verifySaraDaptaModel(db,{access:'active'})
}

export async function saraDaptaModelAccess(db){
 await verifySaraEconomicModel(db)
 return verifyDaptaStorage(db)
}
