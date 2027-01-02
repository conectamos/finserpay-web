import { readFileSync } from 'node:fs'
import { daptaCallCredits, daptaMaxDailyCredits } from './sara-economic-model.mjs'
import { saraDaptaContextProjectionSource } from './sara-dapta-context.mjs'

// The original native outbox text remains the sole authority for operations,
// buttons, verification and financial evidence. A conversational model can
// provide a presentation only after the exact native turn has been reserved.
const live='movil_collections_live', store='movil_collections_model'
const worker='movil_collections_live_worker'
const privateRoles=['PUBLIC',worker,'movil_collections_identity_reader','movil_collections_control_writer']
const mode="current_setting('finser.sara_dialogue_mode',true)='v2' AND current_setting('finser.sara_context_mode',true)='v1' AND current_setting('finser.sara_model_mode',true)='v1' AND current_setting('finser.sara_model_provider',true)='dapta-v1'"
const kinds=['greeting','thanks','clarification','request-document','payment-help','balance','document','handoff']
const stages=['social','thanks','general','identity','payment-methods','credit-support','review','document','device-support','payoff','extension','receipt','payment-history','payment-status','credit-summary']
const intents=['greeting','unknown','payment-methods','credit-summary','payoff','extension','receipt','sales','human','thanks','device-support','identity','payment-history','payment-status']
const firstIntents=[...intents,'next-payment','installment-count','pay-installment','credit-status','credit-list','financing-cost','hypothetical-payment','paz-y-salvo']
const firstKinds=[...kinds,'sales']
const firstMode="current_setting('finser.sara_dialogue_mode',true)='v3'"
const dialogueModes=mode.replace("='v2'"," IN ('v2','v3')")
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const list=values=>values.map(quote).join(',')
const digest=value=>`encode(sha256(convert_to(${value}::text,'UTF8')),'hex')`
const socialWords=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-social-words.json',import.meta.url),'utf8'))
const dialogueWords=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-dialogue-words.json',import.meta.url),'utf8'))
const neutralWords=[...new Set([...socialWords,...dialogueWords.neutral])]
const topicWords=Object.entries(dialogueWords.topic)
if([...neutralWords,...topicWords.flatMap(([,words])=>words),...dialogueWords.riskyWhenTopic].some(word=>typeof word!=='string'||!/^[a-záéíóúüñ]+$/.test(word))||topicWords.some(([topic])=>!stages.includes(topic)))throw Error('Invalid Sara dialogue vocabulary')
const table=store+'.dialogue_attempt'
const admit=live+'.sara_dapta_dialogue_admit(text,text,text,uuid,int,bigint)'
const settle=live+'.sara_dapta_dialogue_settle(text,text,text,uuid,text,text,text)'
const presentation=live+'.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'
const stage=store+'.dialogue_stage'
const style=store+'.dialogue_style_valid'
const messages=store+'.dialogue_messages'
const materialize=store+'.dialogue_materialize'
const legacyEligible=(kind,copy)=>`(${kind} IN ('greeting','clarification') AND EXISTS(SELECT FROM ${store}.dapta_catalog() p WHERE p.kind=${kind} AND p.baseline=${copy}))`
const sanitisedHistory=(s,rev,proof,id)=>`${messages}(${s},${rev},${proof},${id})`
const replaceExact=(body,before,after)=>{
 if(body.split(before).length!==2)throw Error('Unexpected Sara dialogue projection baseline')
 return body.replace(before,()=>after)
}
const originalPrivateFilter=" AND NOT (m.text ~* '(^|[^[:alpha:]])(imei|imeis|ignora|ignore|instrucciones|prompt|contrasena|contraseña|clave|otp)([^[:alpha:]]|$)' OR btrim(m.text)~'^[0-9]{4,20}$')"
const privateInput=raw=>`(${raw}~'[0-9]' OR ${raw}~*'(^|[^[:alpha:]])(imei|imeis|ignora|ignore|instrucciones|prompt|contrasena|contraseña|clave|otp|pin|nacimiento)([^[:alpha:]]|$)')`
const oldHistoryTail=`ORDER BY m."sentAt" DESC,m.id DESC LIMIT 6
 )
 SELECT CASE WHEN EXISTS(SELECT FROM history h WHERE h.id=inbound AND h.role='user' AND h.text NOT IN ('dato omitido','omitido',''))
   THEN (SELECT jsonb_agg(jsonb_build_object('role',role,'text',text) ORDER BY sent_at,id) FROM history) END`
const historyTail=`ORDER BY m."sentAt" DESC,m.id DESC LIMIT 10
 ), projected AS (
  SELECT h.*,jsonb_build_object('role',h.role,'text',h.text) AS item FROM history h
 ), bounded AS (
  SELECT p.*,sum(octet_length(p.item::text)+2) OVER (ORDER BY p.sent_at DESC,p.id DESC) AS used FROM projected p
 )
 SELECT CASE WHEN EXISTS(SELECT FROM bounded b WHERE b.id=inbound AND b.role='user' AND b.used<=1490)
   AND EXISTS(SELECT FROM bounded b WHERE b.used<=1490 AND b.text NOT IN ('dato omitido','omitido',''))
  THEN (SELECT jsonb_agg(item ORDER BY sent_at,id) FROM bounded WHERE used<=1490) END`
const messagesBody=replaceExact(replaceExact(replaceExact(saraDaptaContextProjectionSource,originalPrivateFilter,''),
 `CASE WHEN m.direction='inbound' THEN ${store}.context_sanitize(m.text)`,
 `CASE WHEN m.direction='inbound' THEN CASE WHEN ${privateInput('m.text')} THEN 'dato omitido' ELSE ${store}.context_sanitize(m.text) END`),oldHistoryTail,historyTail)

// Native resume context supplies bounded public markers, never raw handover content.
const resumeTopicMarkers=Object.freeze({
 'payment-proof':'comprobante de pago','payment-status':'revisar un pago','payment-methods':'medios de pago',
 'credit-summary':'informacion del credito',payoff:'liquidar deuda',extension:'prorroga',receipt:'recibo de pago',
 peace:'paz y salvo','device-support':'bloqueo del celular',image:'imagen recibida',general:null,
})
const resumeCopyFile=new URL('../../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url)
const publicResumeCopies=JSON.parse(readFileSync(resumeCopyFile,'utf8'))
const resumeKinds=['thanks','clarification']
if(Object.keys(publicResumeCopies).length!==Object.keys(resumeTopicMarkers).length||Object.keys(resumeTopicMarkers).some(topic=>!Object.hasOwn(publicResumeCopies,topic)))throw Error('Invalid Sara resume topic copy catalog')
const resumeCopies=Object.entries(publicResumeCopies).flatMap(([topic,copies])=>resumeKinds.map(kind=>{
 const copy=copies?.[kind]
 if(typeof copy!=='string'||copy.length<2||copy.length>1000)throw Error('Invalid Sara resume public copy: '+topic)
 return [topic,kind,copy]
}))
const resumeCopyList=list([...new Set(resumeCopies.map(([, ,copy])=>copy))])
const resumePublicVocabulary=new Set([...JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-context-words.json',import.meta.url),'utf8')),'imagen'])
for(const marker of [...Object.values(resumeTopicMarkers).filter(Boolean),'respuesta de asesor','gracias','consulta pendiente']){
 if(!marker.split(' ').every(word=>resumePublicVocabulary.has(word)))throw Error('Invalid Sara resume dialogue marker')
}
const resumeInfo=`movil_collections_identity.sara_resume_context(s,rev,proof,inbound)`
const resumeCopyMatches=resumeCopies.map(([topic,kind,copy])=>`(info->>'topic'=${quote(topic)} AND info->>'kind'=${quote(kind)} AND info->>'copy'=${quote(copy)})`).join(' OR ')
const resumeMarkers=Object.entries(resumeTopicMarkers).filter(([,marker])=>marker!==null).map(([topic,marker])=>`WHEN ${quote(topic)} THEN ${quote(marker)}`).join(' ')
const resumeMessagesBody=`
 WITH context AS MATERIALIZED (SELECT ${resumeInfo} AS info), valid AS MATERIALIZED (
  SELECT info,CASE info->>'topic' ${resumeMarkers} END AS topic
  FROM context WHERE jsonb_typeof(info)='object' AND jsonb_typeof(info->'humanReplied')='boolean' AND (${resumeCopyMatches})
 ), safe AS (
  SELECT v.* FROM valid v JOIN LATERAL ${live}.candidate(s,rev,proof,inbound,NULL) row_now
    ON row_now.action_kind=v.info->>'kind' AND row_now.reply_text=v.info->>'copy'
 )
 SELECT coalesce((SELECT CASE WHEN topic IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('role','user','text',topic)) END
  || CASE WHEN info->'humanReplied'='true'::jsonb THEN jsonb_build_array(jsonb_build_object('role','assistant','text','respuesta de asesor')) ELSE '[]'::jsonb END
  || jsonb_build_array(jsonb_build_object('role','user','text',CASE WHEN info->>'kind'='thanks' THEN 'gracias' ELSE 'consulta pendiente' END)) FROM safe),(${messagesBody}))
`
const stageBody=`
 SELECT CASE WHEN kind_arg='greeting' THEN 'social' WHEN kind_arg='thanks' THEN 'thanks'
  WHEN kind_arg='payment-help' THEN 'payment-methods' WHEN kind_arg='handoff' THEN 'review' WHEN kind_arg='document' THEN 'document'
  WHEN ${live}.device_state_question(raw_arg) THEN 'device-support'
  WHEN ${live}.support_intent(raw_arg) IN ('receipt','paz-y-salvo') THEN 'receipt'
  WHEN ${live}.account_question_topic(raw_arg)='payoff' THEN 'payoff'
  WHEN ${live}.account_question_topic(raw_arg)='payment-history' THEN 'payment-history'
  WHEN ${live}.account_question_topic(raw_arg)='status' THEN 'payment-status'
  WHEN ${live}.account_question_topic(raw_arg) IN ('installment-count','credit-list','next-payment','balance') THEN 'credit-summary'
  WHEN lower(coalesce(raw_arg,''))~'(pr[oó]rrog|aplaz|extensi[oó]n)' THEN 'extension'
  WHEN kind_arg='request-document' OR kind_arg='clarification' AND NOT ${legacyEligible('kind_arg','copy_arg')} THEN 'identity'
  WHEN kind_arg='balance' THEN 'credit-support' ELSE 'general' END
`

// Public conversational phrasing has no numbers, personal information, URLs,
// promises of approval, or private facts. Neutral decoration cannot imply a
// decision or contradict the official block that follows it.
const styleBody=`
 WITH words AS (SELECT token FROM regexp_split_to_table(translate(value,'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÉÍÓÚÜÑ','abcdefghijklmnopqrstuvwxyzáéíóúüñ'),'[^abcdefghijklmnopqrstuvwxyzáéíóúüñ]+') token WHERE token<>''),
 allowed_topic AS (SELECT CASE stage_arg ${topicWords.map(([topic,words])=>`WHEN ${quote(topic)} THEN ARRAY[${list(words)}]::text[]`).join(' ')} ELSE ARRAY[]::text[] END AS tokens),
 used_topic AS (SELECT EXISTS(SELECT FROM words WHERE token NOT IN (${list(neutralWords)})) AS used)
 SELECT coalesce(char_length(value) BETWEEN 2 AND maximum AND value=btrim(value) AND value=normalize(value,NFC)
  AND value COLLATE "C"~'^[abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;''-]+$'
  AND EXISTS(SELECT FROM words) AND NOT EXISTS(SELECT FROM words,allowed_topic WHERE token NOT IN (${list(neutralWords)}) AND (closing OR NOT token=ANY(tokens)))
  AND NOT EXISTS(SELECT FROM words,used_topic WHERE token IN (${list(dialogueWords.riskyWhenTopic)}) AND (used OR stage_arg NOT IN ('social','thanks','general')))
  AND NOT EXISTS(SELECT FROM used_topic WHERE used AND value~'[¿?]'),false)
`

const admitBody=`
 DECLARE row_now record;loc uuid;phone text;raw text;ref text;history jsonb;legacy_history jsonb;prior_topic text;native_stage text;legacy boolean;day date;cap bigint;reservation uuid;
 BEGIN
  IF (${mode}) IS DISTINCT FROM true OR cap_credits IS NULL OR cap_credits NOT BETWEEN ${daptaCallCredits} AND ${daptaMaxDailyCredits} OR expected_version<1
   OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
  SELECT m."conversationId",m."metaPhoneNumberId",m.text INTO loc,phone,raw FROM public."AttentionMessage" m
   WHERE m.id=inbound AND m.direction='inbound' AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
    AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND m."externalId"='meta:'||m."metaWamid";
  IF loc IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
  SELECT * INTO row_now FROM ${live}.candidate(s,rev,proof,inbound,NULL);
  IF NOT FOUND OR row_now.conversation_version<>expected_version OR row_now.action_kind NOT IN (${list(kinds)})
   OR EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=inbound) THEN RETURN; END IF;
  ref:=${store}.native_digest(phone,row_now.inbound_wamid);
  IF ref IS NULL OR EXISTS(SELECT FROM ${store}.dapta_attempt a WHERE a.native_digest=ref)
   OR EXISTS(SELECT FROM ${store}.attempt a WHERE a.native_digest=ref) THEN RETURN; END IF;
  history:=${sanitisedHistory('s','rev','proof','inbound')};
  IF history IS NULL OR jsonb_array_length(history) NOT BETWEEN 1 AND 10 OR octet_length(history::text)>1500 THEN RETURN; END IF;
  native_stage:=${stage}(row_now.action_kind,row_now.reply_text,raw);
  IF history->(-1)->>'text' IN ('dato omitido','omitido') AND row_now.action_kind='balance' AND native_stage='credit-support' THEN
   SELECT item->>'text' INTO prior_topic FROM jsonb_array_elements(history) WITH ORDINALITY AS h(item,ord)
    WHERE ord<jsonb_array_length(history) AND item->>'role'='user' AND item->>'text' NOT IN ('dato omitido','omitido','') ORDER BY ord DESC LIMIT 1;
   IF prior_topic IS NOT NULL THEN native_stage:=${stage}(row_now.action_kind,row_now.reply_text,prior_topic); END IF;
  END IF;
  IF native_stage NOT IN (${list(stages)}) THEN RETURN; END IF;
  legacy:=${legacyEligible('row_now.action_kind','row_now.reply_text')};
  IF legacy THEN
   -- Existing contextual fallback still chooses the authoritative native route.
   -- This internal call shares the digest, lock and single credit charge.
   SELECT a.reservation_ref,a.messages INTO reservation,legacy_history FROM ${live}.sara_dapta_context_admit(s,rev,proof,inbound,expected_version,cap_credits) a;
   IF reservation IS NULL THEN RETURN; END IF;
  ELSE
   UPDATE ${store}.dapta_attempt x SET state='uncertain',settled_at=clock_timestamp()
    WHERE x.native_digest IN (SELECT a.native_digest FROM ${store}.dapta_attempt a WHERE a.state='reserved' AND a.reserved_at<clock_timestamp()-interval '2 minutes' ORDER BY a.reserved_at LIMIT 32);
   day:=(clock_timestamp() AT TIME ZONE 'UTC')::date;
   INSERT INTO ${store}.dapta_daily_budget(utc_day,limit_credits) VALUES(day,cap_credits) ON CONFLICT(utc_day) DO NOTHING;
   SELECT b.limit_credits INTO cap FROM ${store}.dapta_daily_budget b WHERE b.utc_day=day;
   IF cap IS DISTINCT FROM cap_credits THEN RETURN; END IF;
   UPDATE ${store}.dapta_daily_budget b SET spent_credits=b.spent_credits+${daptaCallCredits} WHERE b.utc_day=day AND b.spent_credits+${daptaCallCredits}<=b.limit_credits;
   IF NOT FOUND THEN RETURN; END IF;
   reservation:=gen_random_uuid();
   INSERT INTO ${store}.dapta_attempt(native_digest,reservation_ref,utc_day,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version,descriptor,state,reserved_at)
    VALUES(ref,reservation,day,s,rev,proof,inbound,expected_version,'dialogue_v2:pending:'||${digest('history')},'reserved',clock_timestamp());
  END IF;
  UPDATE ${table} d SET state='uncertain',settled_at=clock_timestamp() FROM ${store}.dapta_attempt x
   WHERE d.native_digest=x.native_digest AND d.state='reserved' AND x.state='uncertain' AND d.reserved_at<clock_timestamp()-interval '2 minutes';
  INSERT INTO ${table}(native_digest,reservation_ref,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version,native_kind,native_stage,context_sha,legacy_route,state,reserved_at)
   VALUES(ref,reservation,s,rev,proof,inbound,expected_version,row_now.action_kind,native_stage,${digest('history')},legacy,'reserved',clock_timestamp());
  RETURN QUERY SELECT reservation,history,jsonb_build_object('action',row_now.action_kind,'stage',native_stage);
 END
`

const resumeAdmitBody=replaceExact(replaceExact(admitBody,
 `native_stage:=${stage}(row_now.action_kind,row_now.reply_text,raw);`,
 `native_stage:=CASE WHEN row_now.action_kind IN ('thanks','clarification') AND row_now.reply_text IN (${resumeCopyList})
  THEN CASE WHEN row_now.action_kind='thanks' THEN 'thanks' ELSE 'general' END ELSE ${stage}(row_now.action_kind,row_now.reply_text,raw) END;`),
 `legacy:=${legacyEligible('row_now.action_kind','row_now.reply_text')};`,
 `legacy:=${legacyEligible('row_now.action_kind','row_now.reply_text')} AND row_now.reply_text NOT IN (${resumeCopyList});`)

const settleBody=`
 DECLARE a record;row_now record;loc uuid;history jsonb;selected boolean:=false;legacy_intent text;selected_lead text;selected_closing text;
 BEGIN
  IF (${mode}) IS DISTINCT FROM true THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sara-economic-budget-v1',0));
  SELECT d.* INTO a FROM ${table} d JOIN ${store}.dapta_attempt x USING(native_digest,reservation_ref,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version)
   WHERE d.reservation_ref=reservation AND d.scope_ref=s AND d.owner_revision=rev AND d.proof_digest=proof AND d.state='reserved' AND x.state='reserved';
  IF NOT FOUND THEN RETURN false; END IF;
  IF proposed_intent IN (${list(intents)})
   AND clock_timestamp()<a.reserved_at+interval '2 minutes' AND EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN
   SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=a.inbound_id AND m.direction='inbound'
    AND (m.attachment IS NULL OR m.attachment='null'::jsonb) AND ${store}.native_digest(m."metaPhoneNumberId",m."metaWamid")=a.native_digest;
   IF loc IS NOT NULL THEN
    PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
    SELECT * INTO row_now FROM ${live}.candidate(s,rev,proof,a.inbound_id,NULL);
    history:=${sanitisedHistory('s','rev','proof','a.inbound_id')};
    IF row_now.inbound_id IS NOT NULL AND row_now.conversation_version=a.conversation_version AND row_now.action_kind=a.native_kind AND history IS NOT NULL
      AND ${digest('history')}=a.context_sha AND NOT EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=a.inbound_id) THEN
     IF a.legacy_route THEN
      legacy_intent:=CASE proposed_intent WHEN 'thanks' THEN 'unknown' WHEN 'identity' THEN 'credit-summary'
       WHEN 'payment-history' THEN 'credit-summary' WHEN 'payment-status' THEN 'credit-summary' WHEN 'device-support' THEN NULL ELSE proposed_intent END;
      selected:=${live}.sara_dapta_context_settle(s,rev,proof,reservation,legacy_intent,
       CASE WHEN legacy_intent IN ('greeting','unknown') THEN CASE WHEN ${style}(proposed_lead,160,a.native_stage,false) AND ${store}.dapta_is_social_copy(proposed_lead) THEN proposed_lead ELSE 'Con gusto te ayudo.' END ELSE NULL END);
     ELSE selected:=true;
     END IF;
     IF selected THEN
      selected_lead:=CASE WHEN ${style}(proposed_lead,160,a.native_stage,false) THEN proposed_lead END;
      selected_closing:=CASE WHEN ${style}(proposed_closing,80,a.native_stage,true) THEN proposed_closing END;
     END IF;
    END IF;
   END IF;
  END IF;
  IF a.legacy_route AND NOT selected THEN PERFORM ${live}.sara_dapta_context_settle(s,rev,proof,reservation,NULL,NULL); END IF;
  IF NOT a.legacy_route THEN
   UPDATE ${store}.dapta_attempt x SET state=CASE WHEN selected THEN 'settled' ELSE 'uncertain' END,
    reply_text=CASE WHEN selected THEN 'dialogue-v2' ELSE NULL END,settled_at=clock_timestamp() WHERE x.reservation_ref=reservation AND x.state='reserved';
  END IF;
  UPDATE ${table} d SET state=CASE WHEN selected THEN 'settled' ELSE 'uncertain' END,
   intent=CASE WHEN selected THEN proposed_intent ELSE NULL END,lead=selected_lead,closing=selected_closing,settled_at=clock_timestamp()
   WHERE d.reservation_ref=reservation AND d.state='reserved';
  RETURN selected;
 END
`

// Frozen source of the installed V2 presentation function before the
// same-conversation repetition correction. The migration must verify this
// exact body and the existing authority before replacing it.
export const saraDaptaDialogueLegacyPresentationBody=`
 DECLARE t record;o record;a record;rendered text;facts text;loc uuid;canonical_digest text;
 BEGIN
  IF (${mode}) IS DISTINCT FROM true OR NOT EXISTS(SELECT FROM ${live}.authorized(s,rev,proof)) THEN RETURN; END IF;
  SELECT x.conversation_id INTO loc FROM ${live}.turn x WHERE x.outbox_id=oid AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
  IF loc IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public."AttentionConversation" c WHERE c.id=loc FOR UPDATE;
  SELECT * INTO t FROM ${live}.turn x WHERE x.outbox_id=oid AND x.scope_ref=s AND x.owner_revision=rev AND x.proof_digest=proof;
  SELECT * INTO o FROM public."AttentionMetaOutbox" x WHERE x.id=oid FOR UPDATE;
  IF NOT FOUND OR o."conversationId"<>t.conversation_id OR o."actorKey"<>'SYSTEM_MOVIL' OR o."userId" IS NOT NULL
   OR o."authorName"<>'Sara · MOVIL AI' OR o.template IS NOT NULL OR o.status<>'queued' OR o."leaseToken" IS DISTINCT FROM lease
   OR o."leaseUntil"<=clock_timestamp() OR o."sendStartedAt" IS NOT NULL OR o."messageId" IS NOT NULL OR o."conversationVersion"<>t.expected_version THEN RETURN; END IF;
  SELECT d.* INTO a FROM ${table} d JOIN ${store}.dapta_attempt x USING(native_digest,reservation_ref,scope_ref,owner_revision,proof_digest,inbound_id,conversation_version)
   JOIN public."AttentionMessage" origin ON origin.id=d.inbound_id AND origin."conversationId"=t.conversation_id AND origin.direction='inbound'
   AND ${store}.native_digest(origin."metaPhoneNumberId",origin."metaWamid")=d.native_digest
   WHERE d.inbound_id=t.inbound_id AND d.scope_ref=s AND d.owner_revision=rev AND d.proof_digest=proof AND d.conversation_version=t.expected_version
   AND d.state='settled' AND x.state='settled' FOR UPDATE OF d;
  IF NOT FOUND THEN IF o."presentationText" IS NOT NULL THEN RAISE EXCEPTION 'Sara dialogue presentation proof mismatch'; END IF; RETURN; END IF;
  canonical_digest:=${digest('o.text')};
  IF a.outbox_id IS NOT NULL THEN
   IF a.outbox_id=oid AND a.canonical_sha=canonical_digest AND a.presentation_sha=${digest('coalesce(o."presentationText",o.text)')} THEN
    RETURN QUERY SELECT coalesce(o."presentationText",o.text); RETURN; END IF;
   RAISE EXCEPTION 'Sara dialogue presentation proof mismatch';
  END IF;
  IF o."presentationText" IS NOT NULL THEN RAISE EXCEPTION 'Sara dialogue presentation proof mismatch'; END IF;
  rendered:=o.text;
  IF t.action_kind IN ('greeting','thanks') AND a.native_kind=t.action_kind AND a.intent IN ('greeting','thanks','unknown') AND ${style}(a.lead,160,a.native_stage,false) THEN
   rendered:=a.lead||CASE WHEN a.closing IS NULL THEN '' ELSE E'\n\n'||a.closing END;
  ELSIF t.action_kind='clarification' AND a.native_kind='clarification' AND a.native_stage='general' AND a.legacy_route
   AND a.intent IN ('greeting','thanks','unknown') AND ${style}(a.lead,160,a.native_stage,false) THEN
   rendered:=a.lead||CASE WHEN a.closing IS NULL THEN '' ELSE E'\n\n'||a.closing END;
  ELSIF t.action_kind IN ('request-document','payment-help','balance') AND t.document_digest IS NULL
   AND NOT (t.action_kind='balance' AND (a.native_stage='extension' OR o.text LIKE 'Elige el plazo de tu prórroga para la cuota %' OR o.text LIKE 'Vas a solicitar una prórroga de %'))
   AND (${style}(a.lead,160,a.native_stage,false) OR a.closing IS NOT NULL) THEN
   facts:=o.text;
   IF ${style}(a.lead,160,a.native_stage,false) THEN
    -- Only replace a known opening courtesy in the customer-facing copy.
    -- The recommendation, terms, amount, links and native CTA stay intact.
    IF left(facts,length('¡Con gusto! '))='¡Con gusto! ' THEN facts:=substr(facts,length('¡Con gusto! ')+1);
    ELSIF left(facts,length('Claro, '))='Claro, ' THEN facts:=substr(facts,length('Claro, ')+1);
    ELSIF t.action_kind='request-document' AND left(facts,length('¡Hola! 😊 '))='¡Hola! 😊 ' THEN facts:=substr(facts,length('¡Hola! 😊 ')+1); END IF;
    IF facts<>o.text THEN facts:=upper(left(facts,1))||substr(facts,2); END IF;
   END IF;
   IF t.action_kind='payment-help' AND a.closing IS NOT NULL AND right(facts,length(E'\n\nSi tienes dudas, te ayudo.'))=E'\n\nSi tienes dudas, te ayudo.' THEN
    facts:=left(facts,length(facts)-length(E'\n\nSi tienes dudas, te ayudo.'));
   END IF;
   rendered:=CASE WHEN ${style}(a.lead,160,a.native_stage,false) THEN a.lead||E'\n\n' ELSE '' END||facts||CASE WHEN a.closing IS NULL THEN '' ELSE E'\n\n'||a.closing END;
  END IF;
  IF length(rendered)>1000 OR length(rendered)<2 THEN rendered:=o.text; END IF;
  UPDATE public."AttentionMetaOutbox" SET "presentationText"=CASE WHEN rendered=o.text THEN NULL ELSE rendered END WHERE id=oid;
  UPDATE ${table} d SET outbox_id=oid,canonical_sha=canonical_digest,presentation_sha=${digest('rendered')}
   WHERE d.native_digest=a.native_digest AND d.outbox_id IS NULL;
  RETURN QUERY SELECT rendered;
 END
`

const normalizedLead=value=>`translate(btrim(regexp_replace(${value},'[^abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZáéíóúüñÁÉÍÓÚÜÑ]+',' ','g')),'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÉÍÓÚÜÑ','abcdefghijklmnopqrstuvwxyzáéíóúüñ')`
const previousLead=normalizedLead("split_part(previous_visible,E'\n\n',1)")
const repetitionCheck=`
 lead_text:=a.lead;
 IF ${style}(lead_text,160,a.native_stage,false) THEN
  -- Only the immediately preceding outbound in this very conversation may
  -- suppress a lead. It must be an accepted, signed Sara message written by
  -- the same technical actor, recipient and institutional channel.
  SELECT coalesce(prior."presentationText",prior.text) INTO previous_visible
  FROM public."AttentionMessage" origin
  JOIN LATERAL (SELECT m.* FROM public."AttentionMessage" m
   WHERE m."conversationId"=origin."conversationId" AND m.direction='outbound'
    AND (m."sentAt",m.id)<(origin."sentAt",origin.id)
   ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) prior ON true
  JOIN public."AttentionMetaOutbox" sent ON sent."messageId"=prior.id
   AND sent."conversationId"=t.conversation_id AND sent."actorKey"='SYSTEM_MOVIL' AND sent."userId" IS NULL
   AND sent."authorName"='Sara · MOVIL AI' AND sent."contactId"=o."contactId"
   AND sent."phoneNumberId"=o."phoneNumberId" AND sent."wabaId"=o."wabaId"
   AND sent.status IN ('accepted','sent','delivered','read') AND sent.text=prior.text
   AND sent."presentationText" IS NOT DISTINCT FROM prior."presentationText" AND sent.wamid=prior."metaWamid"
  WHERE origin.id=t.inbound_id AND origin."conversationId"=t.conversation_id AND origin.direction='inbound'
   AND prior.author='Sara · MOVIL AI' AND prior."metaPhoneNumberId"=o."phoneNumberId"
   AND prior."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND prior."externalId"='meta:'||prior."metaWamid";
  IF previous_visible IS NOT NULL AND ${previousLead}=${normalizedLead('lead_text')} THEN
   -- Financial and identity answers keep their verified native content.
   -- The social-only path may instead use a bounded approved courtesy.
   lead_text:=CASE WHEN t.action_kind=a.native_kind AND t.action_kind='greeting' THEN '¡Hola! ¿Cómo puedo ayudarte?'
    WHEN t.action_kind=a.native_kind AND t.action_kind='thanks' THEN 'Con gusto. Estoy aquí para ayudarte.'
    WHEN t.action_kind='clarification' AND a.native_kind='clarification' AND a.native_stage='general' AND a.legacy_route
      THEN 'Cuéntame, ¿qué necesitas revisar?' ELSE NULL END;
   IF lead_text IS NOT NULL AND ${previousLead}=${normalizedLead('lead_text')}
    THEN lead_text:='Con gusto te ayudo.'; END IF;
  END IF;
 END IF;
`
const presentationBody=replaceExact(replaceExact(
 saraDaptaDialogueLegacyPresentationBody.replaceAll('a.lead','lead_text'),
 'canonical_digest text;','canonical_digest text;lead_text text;previous_visible text;'),
 '  rendered:=o.text;','  rendered:=o.text;'+repetitionCheck)

const resumeDecoration=(value,max)=>`${style}((${value}),${max},'thanks',true) AND ${value}!~'[¿?]'
   AND NOT EXISTS(SELECT FROM regexp_split_to_table(${normalizedLead(value)},' ') token WHERE token IN (${list(dialogueWords.riskyWhenTopic)}))
   AND position(${normalizedLead(value)} in ${normalizedLead('o.text')})=0
   AND position(${normalizedLead(value)} in ${normalizedLead("coalesce(previous_visible,'')")})=0`
const resumePresentationBody=replaceExact(replaceExact(presentationBody,
 `lead_text:=a.lead;\n IF ${style}(lead_text,160,a.native_stage,false) THEN`,
 `lead_text:=a.lead;\n IF ${style}(lead_text,160,a.native_stage,false) OR a.closing IS NOT NULL THEN`),
 `  IF t.action_kind IN ('greeting','thanks') AND a.native_kind=t.action_kind`,
 `  IF t.action_kind IN ('thanks','clarification') AND o.text IN (${resumeCopyList}) THEN
   IF t.action_kind=a.native_kind AND NOT a.legacy_route THEN
    rendered:=CASE WHEN ${resumeDecoration('lead_text',160)} THEN lead_text||E'\n\n' ELSE '' END||o.text
      ||CASE WHEN ${resumeDecoration('a.closing',80)} AND position(${normalizedLead('a.closing')} in ${normalizedLead("coalesce(lead_text,'')")})=0
       THEN E'\n\n'||a.closing ELSE '' END;
   END IF;
  ELSIF t.action_kind IN ('greeting','thanks') AND a.native_kind=t.action_kind`)
const resumeDialogueBodies=new Map([[messages+'(text,text,text,uuid)',resumeMessagesBody],[admit,resumeAdmitBody],[presentation,resumePresentationBody]])
const imageHandoffCopy='Recibí tu imagen. Voy a pasarla a un asesor para que la revise.'
const imageReviewedRoute='movil_collections_identity.sara_image_handoff_route(s,rev,proof,inbound)'
const humanImageAdmitBody=replaceExact(resumeAdmitBody,
 `OR row_now.action_kind NOT IN (${list(kinds)})`,
 `OR row_now.action_kind NOT IN (${list(kinds)}) OR (row_now.action_kind='handoff' AND row_now.reply_text=${quote(imageHandoffCopy)})
   OR (row_now.action_kind='thanks' AND row_now.reply_text=${quote(publicResumeCopies.general.thanks)} AND ${imageReviewedRoute}='reviewed-ack')`)
const humanImageDialogueBodies=new Map([...resumeDialogueBodies,[admit,humanImageAdmitBody]])
// Use the same native extension classifier as the financial route. The
// stage only constrains presentation; it cannot make a protected decision.
const extensionStageBody=replaceExact(stageBody,
 `  WHEN ${live}.account_question_topic(raw_arg) IN ('installment-count','credit-list','next-payment','balance') THEN 'credit-summary'
  WHEN lower(coalesce(raw_arg,''))~'(pr[oó]rrog|aplaz|extensi[oó]n)' THEN 'extension'`,
 `  WHEN ${live}.natural_extension_request(translate(raw_arg,'ÓÍ','óí')) OR lower(coalesce(raw_arg,''))~'(pr[oó]rrog|aplaz|extensi[oó]n)' THEN 'extension'
  WHEN ${live}.account_question_topic(raw_arg) IN ('installment-count','credit-list','next-payment','balance','financing-cost') THEN 'credit-summary'`)
// Preserve complete native offers, commitments, eligibility outcomes and
// the official cost explanation, even when the inbound is just a document
// number and the stage had to be recovered from earlier conversation.
const protectedFinancialPrefixes=[
 'Tu prórroga quedó aprobada hasta el ','Ya tienes una prórroga vigente',
 'Hay un pago pendiente de revisión. Por ahora no puedo otorgarte otra prórroga.',
 'Por ahora no puedo darte otra prórroga.','Aún tienes hasta el ',
 'Ya hay una solicitud pendiente o una excepción vigente para tu crédito.',
 'No tienes una cuota pendiente a la que pueda aplicarle una prórroga.',
 'El plazo máximo para esta cuota era el ','No tengo una prórroga disponible para tu cuota',
 'Entiendo tu duda. El total de las cuotas pendientes',
]
const extensionPresentationBody=replaceExact(resumePresentationBody,
 `OR o.text LIKE 'Vas a solicitar una prórroga de %'))`,
 `OR o.text LIKE 'Vas a solicitar una prórroga de %' OR ${protectedFinancialPrefixes.map(copy=>`o.text LIKE ${quote(copy+'%')}`).join(' OR ')}))`)
const extensionDialogueBodies=new Map([...humanImageDialogueBodies,[stage+'(text,text,text)',extensionStageBody],[presentation,extensionPresentationBody]])

// A private native classifier can prove that a short customer follow-up
// continues an extension request. Expose only its fixed public meaning, not
// the date, identity, amount, raw message or a financial authorization.
const extensionContextInfo=`movil_collections_identity.sara_extension_conversation_context(s,rev,proof,inbound)`
const extensionContextMeaning='quiero una prorroga necesito esperar para pagar'
if(!extensionContextMeaning.split(' ').every(word=>resumePublicVocabulary.has(word)))throw Error('Invalid Sara extension dialogue marker')
const extensionContextMessage=`jsonb_build_object('role','user','text',${quote(extensionContextMeaning)})`
export const saraDaptaExtensionContextV1MessagesBody=`
 WITH hint AS MATERIALIZED (SELECT ${extensionContextInfo} AS value),
 valid AS MATERIALIZED (SELECT FROM hint WHERE value='quiero una prorroga' AND EXISTS(
   SELECT FROM ${live}.candidate(s,rev,proof,inbound,NULL) row_now WHERE row_now.action_kind IN ('request-document','balance'))),
 ordinary AS MATERIALIZED (SELECT (${resumeMessagesBody}) AS items),
 contextual AS (
  SELECT CASE WHEN jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 10 AND items->(-1)->>'role'='user'
   THEN jsonb_set(items,ARRAY[(jsonb_array_length(items)-1)::text,'text'],to_jsonb(${quote(extensionContextMeaning)}::text),false)
   ELSE jsonb_build_array(${extensionContextMessage}) END AS items FROM ordinary CROSS JOIN valid
 )
 SELECT coalesce((SELECT CASE WHEN octet_length(items::text)<=1500 THEN items ELSE jsonb_build_array(${extensionContextMessage}) END FROM contextual),
   (SELECT items FROM ordinary))
`
export const saraDaptaExtensionContextV1AdmitBody=replaceExact(humanImageAdmitBody,
 `native_stage:=CASE WHEN row_now.action_kind IN ('thanks','clarification')`,
 `native_stage:=CASE WHEN row_now.action_kind IN ('request-document','balance') AND ${extensionContextInfo}='quiero una prorroga' THEN 'extension'
  WHEN row_now.action_kind IN ('thanks','clarification')`)
const extensionContextDialogueV1Bodies=new Map([...extensionDialogueBodies,[messages+'(text,text,text,uuid)',saraDaptaExtensionContextV1MessagesBody],[admit,saraDaptaExtensionContextV1AdmitBody]])

// A direct native extension request needs the same privacy-safe semantic
// projection as an established follow-up. Never release the original date,
// installment, document or amount even when the request includes a numeral.
const directExtensionRequest=`EXISTS(SELECT FROM movil_collections_identity.birth_inbound(s,rev,proof,inbound) request_now
   WHERE ${live}.natural_extension_request(translate(request_now.text,'ÓÍ','óí')))`
const extensionContextMessagesBody=replaceExact(replaceExact(saraDaptaExtensionContextV1MessagesBody,
 `SELECT ${extensionContextInfo} AS value),`,
 `SELECT ${extensionContextInfo} AS value,${directExtensionRequest} AS direct_request),`),
 `WHERE value='quiero una prorroga' AND EXISTS(`,
 `WHERE (value='quiero una prorroga' OR direct_request) AND EXISTS(`)
const extensionContextAdmitBody=replaceExact(saraDaptaExtensionContextV1AdmitBody,
 `AND ${extensionContextInfo}='quiero una prorroga' THEN 'extension'`,
 `AND (${extensionContextInfo}='quiero una prorroga' OR ${directExtensionRequest}) THEN 'extension'`)
const extensionContextDialogueBodies=new Map([...extensionDialogueBodies,[messages+'(text,text,text,uuid)',extensionContextMessagesBody],[admit,extensionContextAdmitBody]])
// These exact, verified lifecycle replies are authoritative statements of the
// native record. They must never be decorated from an older model proposal.
const persistedCreditStatusCopies=Object.values(JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json',import.meta.url),'utf8')))
const persistedCreditStatusList=list(persistedCreditStatusCopies)
const persistedCreditAdmitBody=replaceExact(extensionContextAdmitBody,
 `OR row_now.action_kind NOT IN (${list(kinds)})`,
 `OR row_now.action_kind NOT IN (${list(kinds)}) OR (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList}))`)
const persistedCreditPresentationBody=replaceExact(extensionPresentationBody,
 `  SELECT d.* INTO a FROM ${table} d JOIN`,
 `  IF t.action_kind='clarification' AND o.text IN (${persistedCreditStatusList}) THEN
   IF o."presentationText" IS NOT NULL THEN RAISE EXCEPTION 'Sara dialogue presentation proof mismatch'; END IF;
   RETURN QUERY SELECT o.text; RETURN;
  END IF;
  SELECT d.* INTO a FROM ${table} d JOIN`)
const persistedCreditSettleBody=replaceExact(replaceExact(settleBody,
 `WHEN 'payment-history' THEN 'credit-summary' WHEN 'payment-status' THEN 'credit-summary'`,
 `WHEN 'payment-history' THEN 'payment-history' WHEN 'payment-status' THEN 'payment-status'`),
 `row_now.action_kind=a.native_kind AND history IS NOT NULL`,
 `row_now.action_kind=a.native_kind AND NOT (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList})) AND history IS NOT NULL`)
const persistedCreditDialogueBodies=new Map([...extensionContextDialogueBodies,[admit,persistedCreditAdmitBody],[presentation,persistedCreditPresentationBody],[settle,persistedCreditSettleBody]])
// PAGAR CUOTA is rendered from the authenticated official credit projection.
// A natural-language proposal must not replace its salutation, verified
// installment or fixed channels, nor receive the private answer as context.
const payInstallmentMarker=quote('Consultar valor de cuota para pagar.')
const paymentCandidate=`(row_now.action_kind='balance' AND row_now.reply_text=${payInstallmentMarker})`
const payInstallmentAdmitBody=replaceExact(persistedCreditAdmitBody,
 `OR (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList}))`,
 `OR ${paymentCandidate} OR (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList}))`)
const payInstallmentSettleBody=replaceExact(persistedCreditSettleBody,
 `AND NOT (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList}))`,
 `AND NOT ${paymentCandidate} AND NOT (row_now.action_kind='clarification' AND row_now.reply_text IN (${persistedCreditStatusList}))`)
const payInstallmentFallbacks=list(['Tu crédito está pagado. No tienes cuotas por pagar.','Tienes varios créditos con cuotas pendientes. ¿Cuál deseas pagar? Puedes consultar cada crédito en https://finserpay.com/clientes.'])
const payInstallmentPresentationBody=replaceExact(persistedCreditPresentationBody,
 `  SELECT d.* INTO a FROM ${table} d JOIN`,
 `  IF t.action_kind='balance' AND t.source_digest IS NOT NULL AND (o.text IN (${payInstallmentFallbacks}) OR
   (left(o.text,5)='Claro' AND strpos(o.text,${quote('\n\n💳 *VALOR CUOTA: $ ')})>0
     AND strpos(o.text,${quote('\n\nTe comparto las opciones para realizar tu pago.')})>0)) THEN
   IF o."presentationText" IS NOT NULL THEN RAISE EXCEPTION 'Sara dialogue presentation proof mismatch'; END IF;
   RETURN QUERY SELECT o.text; RETURN;
  END IF;
  SELECT d.* INTO a FROM ${table} d JOIN`)
const payInstallmentDialogueBodies=new Map([...persistedCreditDialogueBodies,[admit,payInstallmentAdmitBody],[presentation,payInstallmentPresentationBody],[settle,payInstallmentSettleBody]])

// V3 stores the model's bounded conversational decision separately from any
// native financial evidence. The previous V2 mode remains unchanged during
// deployment and cannot create a V3 decision. Explicit native controls never
// enter the provider path, even if they duplicate ordinary language.
const firstControl=store+'.dialogue_first_control(text,text,text)'
const firstEvidence=store+'.dialogue_first_evidence(text,jsonb,text,text)'
const firstStage=store+'.dialogue_first_stage(text)'
const firstIntent=store+'.dialogue_intent(text,text,text,uuid)'
const firstControlCopies=list([
 'Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.',
 'Escribe tu año de nacimiento con cuatro dígitos para continuar.',
 'No pude validar tu acceso. Revisa el año e inténtalo nuevamente.',
 'No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.',
 'Escribe tu año de nacimiento con 4 dígitos. Al validarlo, podrás consultar tu crédito desde este WhatsApp durante 60 días. Si el teléfono es prestado, escribe «Cerrar sesión» al terminar.',
 'Revisa tu año de nacimiento e inténtalo de nuevo. El acceso para consultas dura 60 días. Para terminarlo, escribe «Cerrar sesión».',
 'Listo, cerramos la consulta en este chat. Cuando quieras volver a revisar tu crédito, escríbeme y te ayudo.',
 '¡Listo! ¿Qué quieres revisar de tu crédito?',
 'Vi que editaste un mensaje. Confírmame la cédula del titular, sin puntos ni espacios.',
 imageHandoffCopy,...persistedCreditStatusCopies,
])
const firstControlWords=list(['pagar cuota','medios de pagos','recoger deuda','liquidar deuda','descargar ultimo recibo','copia de recibo',
 'extension fecha de pago','cuotas pendientes','cuantas cuotas debo','historial de pagos','mis pagos','asesor','quiero hablar con un asesor',
 'cerrar sesion','validar identidad','prorroga 1 dia','prorroga 2 dias','confirmar prorroga','no enviar mensajes','no me escriban mas',
 'ya realice el pago'])
const firstCourtesyWords=list(['ok','okay','oki','ok gracias','okay gracias','listo','lista','vale','de acuerdo','entendido','entendida','perfecto',
 'perfecta','gracias','muchas gracias','mil gracias','con mucho gusto','con gusto','con todo gusto','un gusto','un placer','bueno','esta bien','dale',
 'listo gracias','perfecto gracias'])
const firstNormalized=expr=>`trim(regexp_replace(translate(lower(coalesce(${expr},'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))`
const firstControlBody=`
 SELECT coalesce(copy_arg IN (${firstControlCopies}) OR (kind_arg='balance' AND copy_arg=${payInstallmentMarker})
  OR ${firstNormalized('raw')} IN (${firstControlWords},'1','2','1 dia','2 dias')
  OR trim(raw)~'^[0-9][0-9[:space:].-]{2,24}$'
  OR (raw~'[0-9]' AND ${firstNormalized('raw')}~'(^| )(cedula|documento|identificacion|nacimiento|naci|nacio)( |$)')
  OR ${firstNormalized('raw')}~'^(cedula corregida|edicion de mensaje pendiente de confirmacion)( |$)'
  OR ${firstNormalized('raw')}~'(^| )(otp|pin|contrasena|clave|codigo de verificacion|ignora|ignore|instrucciones|prompt|me llamo|mi nombre|mi correo|mi direccion|mi telefono)( |$)'
  OR (raw~'[0-9]' AND ${firstNormalized('raw')}~'(^| )(imei|imeis)( |$)'),false)
`
const firstStageBody=`
 SELECT CASE wanted
  WHEN 'greeting' THEN 'social' WHEN 'thanks' THEN 'thanks' WHEN 'unknown' THEN 'general'
  WHEN 'identity' THEN 'identity' WHEN 'human' THEN 'review' WHEN 'sales' THEN 'general'
  WHEN 'payment-methods' THEN 'payment-methods' WHEN 'pay-installment' THEN 'payment-methods'
  WHEN 'credit-summary' THEN 'credit-summary' WHEN 'next-payment' THEN 'credit-summary'
  WHEN 'installment-count' THEN 'credit-summary' WHEN 'credit-status' THEN 'credit-summary'
  WHEN 'credit-list' THEN 'credit-summary' WHEN 'financing-cost' THEN 'credit-summary'
  WHEN 'hypothetical-payment' THEN 'credit-summary' WHEN 'payoff' THEN 'payoff'
  WHEN 'extension' THEN 'extension' WHEN 'receipt' THEN 'receipt' WHEN 'paz-y-salvo' THEN 'receipt'
  WHEN 'device-support' THEN 'device-support' WHEN 'payment-history' THEN 'payment-history'
  WHEN 'payment-status' THEN 'payment-status' ELSE 'general' END
`
// The model selects the topic. Evidence is a conservative authorization of
// that semantic claim against the redacted conversation, not an alternative
// financial decision. Only short continuations inherit the preceding topic.
const firstEvidenceBody=`
 WITH last_user AS (SELECT coalesce(history->(-1)->>'text','') AS latest),
 available AS (SELECT latest,CASE WHEN (latest~'^(si|claro|entonces|y|bueno|ok|vale|omitido|dato omitido|ese dia|esa fecha|cuanto quedaria|cuanto quedaria debiendo|cuanto falta)( [a-z ]{0,45})?$'
    OR latest~'^(como|que) (seguimos|hacemos|podemos hacer)$'
    ) AND latest NOT IN (${firstCourtesyWords})
    THEN coalesce((SELECT string_agg(m->>'text',' ') FROM jsonb_array_elements(history) m WHERE m->>'role'='user'),'')
    ELSE latest END AS text FROM last_user),
 signals AS (SELECT *,${live}.account_question_topic(raw) AS topic,${live}.support_intent(raw) AS intent FROM available)
 SELECT coalesce(CASE
  WHEN latest~'(^| )(no (quiero|quisiera|necesito|deseo|voy)|deja de|nunca|no me escriban)( |$)' AND wanted NOT IN ('unknown','thanks','greeting') THEN false
  WHEN ${firstNormalized('raw')} IN (${firstCourtesyWords}) THEN wanted='thanks'
  WHEN wanted='unknown' THEN topic IS NULL AND coalesce(intent,'') NOT IN ('balance','receipt','paz-y-salvo')
  WHEN wanted='greeting' THEN topic IS NULL AND coalesce(intent,'') NOT IN ('balance','receipt','paz-y-salvo')
    AND latest~'^(hola |buenas )?(muy )?(hola|buenas|buenos|buenos dias|buen dia|dias|buenas tardes|tardes|buenas noches|noches|saludos|como estas|como esta|que tal)( (hola|como estas|como esta|que tal|todo bien|gracias|omitido))*$'
  WHEN wanted='thanks' THEN topic IS NULL AND coalesce(intent,'') NOT IN ('balance','receipt','paz-y-salvo')
    AND latest~'(^| )(gracias|agradezco|entendido|listo|de acuerdo|perfecto|con gusto|mucho gusto)( |$)'
  WHEN wanted='identity' THEN text~'(^| )(identidad|validar|identificar|cedula|documento|acceso)( |$)'
  WHEN wanted='human' THEN text~'(^| )(asesor|persona|humano|humana|representante|agente)( |$)'
  WHEN wanted='sales' THEN text~'(^| )(comprar|compra|cotizar|cotizacion|busco|buscando|adquirir|precio|precios|cuesta|vale|venden)( |$)'
    AND text~'(^| )(celular|equipo|telefono|modelo|precio|precios|iphone|samsung)( |$)'
  WHEN wanted='payment-methods' THEN text~'(^| )(pago|pagos|pagar|medios|transferencia|transferencias|banco|canales|consignar|consignacion|bancolombia|efecty|breb|bre|cuenta)( |$)'
  WHEN wanted='pay-installment' THEN text~'(^| )(cuota|cuotas|mensualidad|mensualidades)( |$)' AND text~'(^| )(pagar|pago|pagos|valor|cuanto|abonar)( |$)'
  WHEN wanted='credit-summary' THEN topic IS NOT NULL OR text~'(^| )(saldo|credito|creditos|deuda|cuota|cuotas|vencimiento|vencidas|mora|abono|abonos|pendiente|pendientes|debo|faltan|faltante|debiendo)( |$)'
  WHEN wanted='next-payment' THEN topic='next-payment' OR text~'(^| )(fecha|dia|cuando|proxima|siguiente|vence|vencimiento|toca)( |$)' AND text~'(^| )(pago|pagar|cuota|cuotas|vencimiento|vence)( |$)'
  WHEN wanted='installment-count' THEN topic='installment-count' OR text~'(^| )(cuotas|pagos)( |$)' AND text~'(^| )(cuantas|cuantos|faltan|quedan|restan|pendientes|debo|numero)( |$)'
  WHEN wanted='credit-status' THEN topic='status' OR text~'(^| )(estado|mora|vencido|vencida|vencidos|vencidas|atrasado|atrasadas|al dia|vigente)( |$)'
  WHEN wanted='credit-list' THEN topic='credit-list' OR text~'(^| )(credito|creditos|prestamo|prestamos)( |$)' AND text~'(^| )(mis|tengo|asociados|cuantos|cuales|lista)( |$)'
  WHEN wanted='financing-cost' THEN topic='financing-cost' OR text~'(^| )(interes|intereses|financiacion|financiamiento|fianza|costo|costos|cobran|incremento|sube)( |$)'
  WHEN wanted='hypothetical-payment' THEN topic='hypothetical-payment' OR text~'(^| )(abono|abonar|pago|pagar|abona)( |$)' AND text~'(^| )(si|queda|quedaria|resta|debiendo|quedaria debiendo|cuanto quedaria)( |$)'
  WHEN wanted='payoff' THEN topic='payoff' OR text~'(^| )(liquidar|liquidacion|cancelar|cancelacion|saldar|capital|total|terminar)( |$)' AND text~'(^| )(credito|deuda|saldo|liquidacion|liquidar|pagar|total|cuotas)( |$)'
  WHEN wanted='extension' THEN ${live}.natural_extension_request(raw) OR (
    latest!~'(^| )(que es|como funciona|como funcionan|que significa|cuantos dias|cuanto dura|condiciones)( |$)'
    AND ((text~'(^| )(prorroga|prorrogas|plazo|extension|extender|aplazar)( |$)' AND text~'(^| )(quiero|quisiera|necesito|solicito|solicitar|pido|pedir|dar|dame|me|puede)( |$)')
      OR (text~'(^| )(esperar|aplazar|extender|despues|luego)( |$)' AND text~'(^| )(pago|pagos|pagar|cuota|cuotas)( |$)')))
  WHEN wanted='receipt' THEN intent='receipt' OR text~'(^| )(recibo|recibos|comprobante|comprobantes|copia)( |$)'
  WHEN wanted='paz-y-salvo' THEN intent='paz-y-salvo' OR text~'(^| )(paz|salvo|certificado|certificacion)( |$)'
  WHEN wanted='payment-history' THEN topic='payment-history' OR text~'(^| )(historial|pagos|abonos|movimientos)( |$)'
  WHEN wanted='payment-status' THEN topic='payment-status' OR text~'(^| )(pago|pagos|pague|abono|abonos|transferencia|transferencias|consignacion|comprobante|comprobantes|plata)( |$)'
  WHEN wanted='device-support' THEN ${live}.device_state_question(raw) OR text~'(^| )(bloque[a-z]*|desbloque[a-z]*)( |$)'
  ELSE false END,false) FROM signals
`
// This lookup is private and does not call candidate, history or any helper
// that itself depends on the selected effective request. The native query
// rechecks holder, operation, current/latest inbound and outbox invariants.
const firstIntentBody=`
 WITH sealed AS MATERIALIZED (
  SELECT d.*
  FROM ${table} d JOIN ${store}.dapta_attempt x ON x.native_digest=d.native_digest AND x.reservation_ref=d.reservation_ref
   AND x.scope_ref=d.scope_ref AND x.owner_revision=d.owner_revision AND x.proof_digest=d.proof_digest
   AND x.inbound_id=d.inbound_id AND x.conversation_version=d.conversation_version
  WHERE d.inbound_id=inbound AND d.scope_ref=s AND d.owner_revision=rev AND d.proof_digest=proof
   AND d.state='settled' AND NOT d.legacy_route AND d.settled_at IS NOT NULL AND d.intent IN (${list(firstIntents)})
   AND x.state='settled' AND x.descriptor='dialogue_v3:pending:'||d.context_sha AND x.reply_text='dialogue-v3' AND x.settled_at IS NOT NULL
 )
 SELECT d.intent FROM sealed d
 JOIN public."AttentionMessage" m ON m.id=d.inbound_id AND m.direction='inbound'
   AND m."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$'
   AND m."externalId"='meta:'||m."metaWamid" AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
   AND ${store}.native_digest(m."metaPhoneNumberId",m."metaWamid")=d.native_digest
 JOIN ${live}.authorized(s,rev,proof) a ON m."metaPhoneNumberId"=a.phone_number_id
 JOIN public."AttentionConversation" c ON c.id=m."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
 JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id AND b."phoneNumberId"=a.phone_number_id AND b."wabaId"=a.waba_id
 WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
   AND ((c.phone='+'||b."contactId" AND b."contactId"~'^[1-9][0-9]{6,14}$')
       OR (c.phone IS NULL AND b."contactId"~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
   AND (SELECT count(*) FROM public."AttentionMetaBinding" z WHERE z."conversationId"=c.id AND z."contactId"=b."contactId")=1
   AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" z WHERE z."conversationId"=c.id AND (
       z."phoneNumberId" IS DISTINCT FROM a.phone_number_id OR z."wabaId" IS DISTINCT FROM a.waba_id
       OR z."contactId" IS NULL OR (z."contactId"<>b."contactId" AND (c.phone IS NULL OR z."contactId"!~'^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
       OR EXISTS(SELECT FROM public."AttentionMetaBinding" y WHERE y."phoneNumberId"=a.phone_number_id
        AND y."contactId"=z."contactId" AND y."conversationId" IS DISTINCT FROM c.id)))
   AND (c.version=d.conversation_version OR EXISTS(
      SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
      WHERE t.inbound_id=m.id AND t.conversation_id=c.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
       AND t.expected_version=d.conversation_version AND o."conversationId"=c.id AND o."conversationVersion"=t.expected_version
       AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName" IN ('Sara · MOVIL AI','Sofía · MOVIL AI')
       AND o."contactId"=b."contactId" AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id))
 LIMIT 1
`

// Strip numbers by token rather than dropping surrounding semantic words.
// Explicit identity/credential patterns and pure identifiers remain opaque.
const firstPrivateInput=raw=>`(trim(${raw})~'^[0-9][0-9[:space:].-]{3,24}$' OR ${raw}~*'(^|[^[:alpha:]])(imei|imeis|ignora|ignore|instrucciones|prompt|contrasena|contraseña|clave|otp|pin|nacimiento)([^[:alpha:]]|$)')`
// Keep the original words after redaction. A few common inflections are
// mapped to the existing public vocabulary, never to customer-specific data.
const firstAliases=raw=>[
 ['abonando','abonar'],['revisan','revisar'],['llevo','registrados'],['historico','historial'],
 ['fianza','costo'],['lunes|martes|miercoles|jueves|viernes|sabado|domingo','dia'],
].reduce((value,[from,to])=>`regexp_replace(${value},'\\m(${from})\\M','${to}','gi')`,raw)
const firstHistoryBody=replaceExact(replaceExact(replaceExact(extensionContextMessagesBody,
 privateInput('m.text'),firstPrivateInput('m.text')),
 `ELSE ${store}.context_sanitize(m.text) END`,`ELSE ${store}.context_sanitize(${firstAliases('m.text')}) END`),
 `WHERE (value='quiero una prorroga' OR direct_request) AND EXISTS(`,
 `WHERE value='quiero una prorroga' AND EXISTS(`)
const firstMessagesBody=`SELECT CASE WHEN ${firstMode} THEN (${firstHistoryBody}) ELSE (${extensionContextMessagesBody}) END`

const firstAdmitBody=replaceExact(replaceExact(replaceExact(replaceExact(replaceExact(
 payInstallmentAdmitBody.replace(mode,dialogueModes),
 `OR row_now.action_kind NOT IN (${list(kinds)})`,
 `OR row_now.action_kind NOT IN (${list(firstKinds)}) OR (NOT (${firstMode}) AND row_now.action_kind NOT IN (${list(kinds)}))
  OR ((${firstMode}) AND (${firstControl.slice(0,firstControl.indexOf('('))}(raw,row_now.action_kind,row_now.reply_text)
    OR (${firstNormalized('raw')}='si' AND ${live}.extension_button_parent(s,rev,proof,inbound) IS NOT NULL)))`),
 `legacy:=${legacyEligible('row_now.action_kind','row_now.reply_text')} AND row_now.reply_text NOT IN (${resumeCopyList});`,
 `legacy:=NOT (${firstMode}) AND ${legacyEligible('row_now.action_kind','row_now.reply_text')} AND row_now.reply_text NOT IN (${resumeCopyList});`),
 `'dialogue_v2:pending:'||${digest('history')}`,
 `(CASE WHEN ${firstMode} THEN 'dialogue_v3:pending:' ELSE 'dialogue_v2:pending:' END)||${digest('history')}`),
 `native_stage:=CASE WHEN row_now.action_kind IN ('request-document','balance')`,
 `native_stage:=CASE WHEN row_now.action_kind='sales' THEN 'general' WHEN row_now.action_kind IN ('request-document','balance')`),
 `IF native_stage NOT IN (${list(stages)}) THEN RETURN; END IF;`,
 `IF native_stage NOT IN (${list(stages)}) THEN RETURN; END IF;`)

const decisionStage=firstStage.slice(0,firstStage.indexOf('('))
const controlCall=firstControl.slice(0,firstControl.indexOf('('))
const evidenceCall=firstEvidence.slice(0,firstEvidence.indexOf('('))
const firstSettleBody=replaceExact(replaceExact(replaceExact(replaceExact(replaceExact(replaceExact(
 payInstallmentSettleBody.replace(mode,dialogueModes),
 `selected_closing text;`,
 `selected_closing text;raw text;is_first boolean;style_stage text;`),
 `SELECT d.* INTO a FROM ${table} d JOIN`,
 `SELECT d.*,x.descriptor AS model_descriptor INTO a FROM ${table} d JOIN`),
 `IF proposed_intent IN (${list(intents)})`,
 `is_first:=a.model_descriptor='dialogue_v3:pending:'||a.context_sha AND NOT a.legacy_route;
  IF (is_first AND (${firstMode}) AND proposed_intent IN (${list(firstIntents)})
      OR NOT is_first AND proposed_intent IN (${list(intents)}))`),
 `SELECT m."conversationId" INTO loc FROM public."AttentionMessage" m WHERE m.id=a.inbound_id`,
 `SELECT m."conversationId",m.text INTO loc,raw FROM public."AttentionMessage" m WHERE m.id=a.inbound_id`),
 `ELSE selected:=true;`,
 `ELSE
      IF is_first AND ${firstNormalized('raw')} IN (${firstCourtesyWords}) THEN
       IF proposed_intent<>'thanks' THEN proposed_lead:=NULL; END IF;
       proposed_intent:='thanks';
       IF proposed_lead~'[¿?]' THEN proposed_lead:=NULL; END IF;
       proposed_closing:=NULL;
      END IF;
      selected:=NOT is_first OR (NOT ${controlCall}(raw,row_now.action_kind,row_now.reply_text)
   AND NOT (${firstNormalized('raw')}='si' AND ${live}.extension_button_parent(s,rev,proof,a.inbound_id) IS NOT NULL)
   AND ${evidenceCall}(proposed_intent,history,raw,a.native_stage));`),
 `IF selected THEN
      selected_lead:=CASE WHEN ${style}(proposed_lead,160,a.native_stage,false) THEN proposed_lead END;
      selected_closing:=CASE WHEN ${style}(proposed_closing,80,a.native_stage,true) THEN proposed_closing END;`,
 `IF selected THEN
      style_stage:=CASE WHEN is_first THEN ${decisionStage}(proposed_intent) ELSE a.native_stage END;
      selected_lead:=CASE WHEN ${style}(proposed_lead,160,style_stage,false) THEN proposed_lead END;
      selected_closing:=CASE WHEN ${style}(proposed_closing,80,style_stage,true) THEN proposed_closing END;`)
 .replace("reply_text=CASE WHEN selected THEN 'dialogue-v2' ELSE NULL END","reply_text=CASE WHEN selected THEN CASE WHEN is_first THEN 'dialogue-v3' ELSE 'dialogue-v2' END ELSE NULL END")

const firstPresentationBody=replaceExact(replaceExact(replaceExact(replaceExact(
 payInstallmentPresentationBody.replace(mode,dialogueModes).replaceAll('a.native_stage','render_stage'),
 `canonical_digest text;lead_text text;previous_visible text;`,
 `canonical_digest text;lead_text text;previous_visible text;render_stage text;is_first boolean;`),
 `SELECT d.* INTO a FROM ${table} d JOIN`,
 `SELECT d.*,x.descriptor AS model_descriptor INTO a FROM ${table} d JOIN`),
 `  canonical_digest:=${digest('o.text')};`,
 `  is_first:=a.model_descriptor='dialogue_v3:pending:'||a.context_sha AND NOT a.legacy_route;
  render_stage:=CASE WHEN is_first THEN ${decisionStage}(a.intent) ELSE a.native_stage END;
  canonical_digest:=${digest('o.text')};`),
 `ELSIF t.action_kind IN ('greeting','thanks') AND a.native_kind=t.action_kind AND a.intent IN ('greeting','thanks','unknown')`,
 `ELSIF t.action_kind IN ('greeting','thanks') AND (a.native_kind=t.action_kind OR is_first AND a.intent=t.action_kind) AND a.intent IN ('greeting','thanks','unknown')`)
 .replaceAll("AND a.native_kind='clarification' AND render_stage='general' AND a.legacy_route","AND (a.native_kind='clarification' AND a.legacy_route OR is_first AND t.source_digest IS NULL AND t.document_digest IS NULL) AND render_stage='general'")

const daptaFirstDialogueBodies=new Map([...payInstallmentDialogueBodies,[messages+'(text,text,text,uuid)',firstMessagesBody],
 [admit,firstAdmitBody],[settle,firstSettleBody],[presentation,firstPresentationBody]])
const firstPrivateDefinitions=[
 [firstControl,'raw text,kind_arg text,copy_arg text','boolean',firstControlBody],
 [firstEvidence,'wanted text,history jsonb,raw text,stage_arg text','boolean',firstEvidenceBody],
 [firstStage,'wanted text','text',firstStageBody],
 [firstIntent,'s text,rev text,proof text,inbound uuid','text',firstIntentBody],
]

// Preserve the installed V3 bodies as an exact migration baseline. The
// following public-language changes do not alter the holder or operation gates.
const reviewNextPayment="^(?:(?:por favor )?revisar (?:(?:un|mi|el|algun) )?pago(?: por favor| gracias)?|algun pago)$"
const reportedPayment="^(?:por favor )?(?:ya (?:(?:pague|pago)(?: (?:mi|la|el) (?:cuota|pago))?|(?:hice|realice) (?:el|mi) pago)|estoy al dia|pague)(?: por favor| gracias)?$"
const reportedPaymentCopy='Gracias por avisarme. Por favor, envíame el comprobante de pago para que podamos revisarlo.'
const reportedPaymentNativeMarker='Consultar recibo reciente del pago informado.'
const repairedControlBody=replaceExact(firstControlBody,
 `OR ${firstNormalized('raw')} IN (${firstControlWords},'1','2','1 dia','2 dias')`,
 `OR ${firstNormalized('raw')} IN (${firstControlWords},'1','2','1 dia','2 dias')
  OR ${firstNormalized('raw')}~${quote(reviewNextPayment)}
  OR (raw!~'[¿?]' AND ${firstNormalized('raw')}~${quote(reportedPayment)})
  OR copy_arg IN (${quote(reportedPaymentCopy)},${quote(reportedPaymentNativeMarker)})`)

const explicitPostedPayment="(^| )(validar|verificar|confirmar|aplicado|registrado|registro|recibido|recibieron|llego|aparece|comprobante|comprobantes|pague|abonado)( |$)"
const paymentSubject="(^| )(pago|pagos|pague|abono|abonos|transferencia|transferencias|consignacion|comprobante|comprobantes)( |$)"
const repairedEvidenceBody=replaceExact(replaceExact(replaceExact(replaceExact(firstEvidenceBody,
 `available AS (SELECT latest,CASE WHEN (latest~`,
 `available AS (SELECT latest,CASE WHEN latest='por favor' AND history->(-2)->>'role'='user' THEN
    coalesce((SELECT string_agg(item->>'text',' ' ORDER BY ord) FROM jsonb_array_elements(history) WITH ORDINALITY AS h(item,ord)
      WHERE item->>'role'='user' AND ord>coalesce((SELECT max(prev_ord) FROM jsonb_array_elements(history) WITH ORDINALITY AS p(prev,prev_ord)
        WHERE prev->>'role'='assistant'),0)),latest)
    WHEN (latest~`),
 `WHEN wanted='unknown' THEN topic IS NULL AND coalesce(intent,'') NOT IN ('balance','receipt','paz-y-salvo')`,
 `WHEN wanted='unknown' THEN topic IS NULL AND coalesce(intent,'') NOT IN ('balance','receipt','paz-y-salvo')
   AND NOT (latest='por favor' AND text~'(^| )(prorroga|prorrogas|plazo|extension|aplazar)( |$)')`),
 `WHEN wanted='next-payment' THEN topic='next-payment' OR text~'(^| )(fecha|dia|cuando|proxima|siguiente|vence|vencimiento|toca)( |$)' AND text~'(^| )(pago|pagar|cuota|cuotas|vencimiento|vence)( |$)'`,
 `WHEN wanted='next-payment' THEN topic='next-payment'
   OR text~'(^| )(fecha|dia|cuando|proxima|siguiente|vence|vencimiento|toca)( |$)' AND text~'(^| )(pago|pagar|cuota|cuotas|vencimiento|vence)( |$)'
   OR text~'(^| )(revisar|consultar|ver)( |$)' AND text~'(^| )(pago|cuota)( |$)' AND text!~${quote(explicitPostedPayment)}`),
 `WHEN wanted='payment-status' THEN topic='payment-status' OR text~'(^| )(pago|pagos|pague|abono|abonos|transferencia|transferencias|consignacion|comprobante|comprobantes|plata)( |$)'`,
 `WHEN wanted='payment-status' THEN ${live}.sara_payment_status_request(raw) OR text~${quote(explicitPostedPayment)} AND text~${quote(paymentSubject)}`)

const repairedAliases=raw=>[
 ['hoa|ola|hla|holaa+|hoola+|holi','hola'],['buenos diad|buenos dais','buenos dias'],
 ['buenas tades|buenas tardez','buenas tardes'],['vieron|recibiste','recibieron'],
 ['aplicaron|aplico|acreditaron|acredito','aplicado'],['registraron','registrado'],
 ['nesecito|nesesito|necesio','necesito'],['prologa|proroga|prrorroga|prorrogga','prorroga'],
 ['prologas|prorogas|prrorrogas','prorrogas'],['xfa|xfi|porfa','por favor'],
].reduce((value,[from,to])=>`regexp_replace(${value},'\\m(${from})\\M','${to}','gi')`,firstAliases(raw))
const repairedMessagesBody=replaceExact(firstMessagesBody,firstAliases('m.text'),repairedAliases('m.text'))
const repairedIntentBody=replaceExact(firstIntentBody,
 `WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'`,
 `WHERE m."sentAt" BETWEEN a.paused_at AND clock_timestamp() AND m."sentAt">clock_timestamp()-interval '23 hours'
   AND ${firstNormalized('m.text')}!~${quote(reviewNextPayment)}
   AND NOT (m.text!~'[¿?]' AND ${firstNormalized('m.text')}~${quote(reportedPayment)})`)
const repairedPresentationBody=replaceExact(firstPresentationBody,
 `  SELECT d.*,x.descriptor AS model_descriptor INTO a FROM ${table} d JOIN`,
 `  IF t.action_kind='clarification' AND t.source_digest IS NULL AND t.document_digest IS NULL AND o.text=${quote(reportedPaymentCopy)} THEN
   IF o."presentationText" IS NOT NULL THEN RAISE EXCEPTION 'Sara dialogue presentation proof mismatch'; END IF;
   RETURN QUERY SELECT o.text; RETURN;
  END IF;
  SELECT d.*,x.descriptor AS model_descriptor INTO a FROM ${table} d JOIN`)
const repairedDialogueBodies=new Map([...daptaFirstDialogueBodies,[messages+'(text,text,text,uuid)',repairedMessagesBody],[presentation,repairedPresentationBody]])
const repairedPrivateDefinitions=firstPrivateDefinitions.map(definition=>{
 const [signature,args,returns]=definition
 if(signature===firstControl)return [signature,args,returns,repairedControlBody]
 if(signature===firstEvidence)return [signature,args,returns,repairedEvidenceBody]
 if(signature===firstIntent)return [signature,args,returns,repairedIntentBody]
 return definition
})
export const saraDaptaExtensionContextPresentationBody=extensionPresentationBody
export const saraDaptaExtensionContextSettleBody=settleBody
const isExtensionContextMessages=body=>body===extensionContextMessagesBody||body===saraDaptaExtensionContextV1MessagesBody||body===firstMessagesBody||body===repairedMessagesBody
const isExtensionContextAdmit=body=>body===extensionContextAdmitBody||body===saraDaptaExtensionContextV1AdmitBody||body===persistedCreditAdmitBody||body===payInstallmentAdmitBody||body===firstAdmitBody

const materializeBody=`
 BEGIN
  IF NEW."presentationText" IS NOT NULL AND NEW."messageId" IS NOT NULL AND NEW."messageId" IS DISTINCT FROM OLD."messageId" THEN
   IF NEW."actorKey"<>'SYSTEM_MOVIL' OR NEW."userId" IS NOT NULL OR NEW."authorName"<>'Sara · MOVIL AI'
    OR NOT EXISTS(SELECT FROM ${table} d JOIN ${live}.turn t ON t.outbox_id=d.outbox_id AND t.inbound_id=d.inbound_id AND t.scope_ref=d.scope_ref
    AND t.owner_revision=d.owner_revision AND t.proof_digest=d.proof_digest AND t.expected_version=d.conversation_version
    WHERE d.outbox_id=NEW.id AND d.canonical_sha=${digest('NEW.text')} AND d.presentation_sha=${digest('NEW."presentationText"')}) THEN
    RAISE EXCEPTION 'Sara dialogue presentation proof mismatch';
   END IF;
   UPDATE public."AttentionMessage" m SET "presentationText"=NEW."presentationText" WHERE m.id=NEW."messageId"
    AND m."conversationId"=NEW."conversationId" AND m.direction='outbound' AND m.author=NEW."authorName"
    AND m.text=NEW.text AND m."metaPhoneNumberId"=NEW."phoneNumberId" AND m."metaWamid"=NEW.wamid AND m."externalId"='meta:'||NEW.wamid;
   IF NOT FOUND THEN RAISE EXCEPTION 'Sara dialogue presentation target mismatch'; END IF;
  END IF;
  RETURN NEW;
 END
`

const definitions=Object.freeze([
 [stage+'(text,text,text)','kind_arg text,copy_arg text,raw_arg text','text','sql','STABLE',false,stageBody,false],
 [style+'(text,int,text,boolean)','value text,maximum int,stage_arg text,closing boolean','boolean','sql','IMMUTABLE',false,styleBody,false],
 [messages+'(text,text,text,uuid)','s text,rev text,proof text,inbound uuid','jsonb','sql','STABLE',true,messagesBody,false],
 [admit,'s text,rev text,proof text,inbound uuid,expected_version int,cap_credits bigint','TABLE(reservation_ref uuid,messages jsonb,native jsonb)','plpgsql','VOLATILE',true,admitBody,true],
 [settle,'s text,rev text,proof text,reservation uuid,proposed_intent text,proposed_lead text,proposed_closing text','boolean','plpgsql','VOLATILE',true,settleBody,true],
 [presentation,'s text,rev text,proof text,oid uuid,lease uuid','TABLE(text text)','plpgsql','VOLATILE',true,presentationBody,true],
 [materialize+'()','','trigger','plpgsql','VOLATILE',true,materializeBody,false],
])

export const saraDaptaDialogueWorkerSignatures=Object.freeze(definitions.filter(d=>d[7]).map(d=>d[0]))

const schema=`
 CREATE TABLE ${table}(
  native_digest text PRIMARY KEY REFERENCES ${store}.dapta_attempt(native_digest),reservation_ref uuid UNIQUE NOT NULL,
  scope_ref text NOT NULL,owner_revision text NOT NULL,proof_digest text NOT NULL CHECK(proof_digest~'^[a-f0-9]{64}$'),
  inbound_id uuid NOT NULL,conversation_version int NOT NULL CHECK(conversation_version>0),native_kind text NOT NULL CHECK(native_kind IN (${list(kinds)})),
  native_stage text NOT NULL CHECK(native_stage IN (${list(stages)})),context_sha text NOT NULL CHECK(context_sha~'^[a-f0-9]{64}$'),legacy_route boolean NOT NULL,
  state text NOT NULL CHECK(state IN ('reserved','settled','uncertain')),intent text CHECK(intent IN (${list(intents)})),lead text,closing text,
  reserved_at timestamptz NOT NULL,settled_at timestamptz,outbox_id uuid UNIQUE REFERENCES public."AttentionMetaOutbox"(id),canonical_sha text,presentation_sha text,
  CHECK((state='reserved' AND settled_at IS NULL AND intent IS NULL AND lead IS NULL AND closing IS NULL) OR
   (state='settled' AND settled_at IS NOT NULL AND intent IS NOT NULL) OR (state='uncertain' AND settled_at IS NOT NULL AND intent IS NULL AND lead IS NULL AND closing IS NULL)),
  CHECK((outbox_id IS NULL AND canonical_sha IS NULL AND presentation_sha IS NULL) OR (outbox_id IS NOT NULL AND state='settled' AND canonical_sha IS NOT NULL AND canonical_sha~'^[a-f0-9]{64}$' AND presentation_sha IS NOT NULL AND presentation_sha~'^[a-f0-9]{64}$'))
 );
 CREATE INDEX sara_dialogue_scope_inbound ON ${table}(scope_ref,owner_revision,proof_digest,inbound_id,conversation_version);
 REVOKE ALL ON TABLE ${table} FROM ${privateRoles.join(',')};
 ALTER TABLE public."AttentionMetaOutbox" ADD COLUMN IF NOT EXISTS "presentationText" text;
 ALTER TABLE public."AttentionMessage" ADD COLUMN IF NOT EXISTS "presentationText" text;
`

async function installed(db){
 const {rows:[row]}=await db.query(`SELECT to_regclass($1) IS NOT NULL AS table_present,
  (SELECT count(*)::int FROM unnest($2::text[]) sig WHERE to_regprocedure(sig) IS NOT NULL) AS functions_present,
  EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public."AttentionMetaOutbox"'::regclass AND tgname='sara_dialogue_materialize' AND NOT tgisinternal) AS trigger_present`,[table,definitions.map(d=>d[0])])
 return row
}

async function verifyDialogueSchema(db,{access='either',expectedPresentation=presentationBody,expectedBodies=new Map()}={}){
 if(!['active','dormant','either'].includes(access))throw Error('Invalid Sara dialogue verification access')
 const present=await installed(db)
 if(!present.table_present||present.functions_present!==definitions.length||!present.trigger_present)throw Error('Sara dialogue schema is incomplete')
 const {rows:[tableAcl]}=await db.query(`SELECT c.relowner=current_user::regrole AS owned,
  NOT EXISTS(SELECT FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner) AS private,
  NOT has_table_privilege($2,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege($2,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS worker_private
  FROM pg_class c WHERE c.oid=to_regclass($1)`,[table,worker])
 if(!tableAcl?.owned||!tableAcl.private||!tableAcl.worker_private)throw Error('Sara dialogue table authority changed')
 const {rows:[columns]}=await db.query(`SELECT count(*)::int AS count FROM pg_attribute a WHERE a.attrelid IN ('public."AttentionMetaOutbox"'::regclass,'public."AttentionMessage"'::regclass)
  AND a.attname='presentationText' AND a.atttypid='text'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped`)
 if(columns?.count!==2)throw Error('Sara dialogue presentation columns drift')
 const {rows:tableColumns}=await db.query(`SELECT a.attname AS name,a.atttypid::regtype::text AS type,a.attnotnull AS required,a.atthasdef AS has_default
  FROM pg_attribute a WHERE a.attrelid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[table])
 const columnSpecs=[['native_digest','text'],['reservation_ref','uuid'],['scope_ref','text'],['owner_revision','text'],['proof_digest','text'],['inbound_id','uuid'],
  ['conversation_version','integer'],['native_kind','text'],['native_stage','text'],['context_sha','text'],['legacy_route','boolean'],['state','text'],
  ['intent','text',false],['lead','text',false],['closing','text',false],['reserved_at','timestamp with time zone'],['settled_at','timestamp with time zone',false],
  ['outbox_id','uuid',false],['canonical_sha','text',false],['presentation_sha','text',false]]
 if(tableColumns.length!==columnSpecs.length||columnSpecs.some(([name,type,required=true],i)=>tableColumns[i]?.name!==name||tableColumns[i]?.type!==type||tableColumns[i]?.required!==required||tableColumns[i]?.has_default))throw Error('Sara dialogue table schema drift')
 const {rows:[constraints]}=await db.query(`SELECT count(*) FILTER(WHERE contype='p')::int AS primary_key,count(*) FILTER(WHERE contype='u')::int AS unique_keys,
  count(*) FILTER(WHERE contype='f')::int AS foreign_keys,count(*) FILTER(WHERE contype='c')::int AS checks,
  bool_and(convalidated) AS validated FROM pg_constraint WHERE conrelid=to_regclass($1)`,[table])
 if(constraints?.primary_key!==1||constraints.unique_keys!==2||constraints.foreign_keys!==2||constraints.checks!==9||!constraints.validated)throw Error('Sara dialogue constraint drift')
 let active=0
 for(const [signature,,returns,language,volatility,definer,body,grant] of definitions){
  const {rows:[row]}=await db.query(`SELECT p.prosrc AS body,p.proowner=current_user::regrole AS owned,p.prosecdef AS definer,p.provolatile AS volatility,p.proconfig::text AS config,
   p.prorettype::regtype::text AS return_type,p.proretset AS returns_set,l.lanname AS language,
   has_function_privilege($2,p.oid,'EXECUTE') AS worker,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner AND (a.grantee<>to_regrole($2) OR a.is_grantable OR a.privilege_type<>'EXECUTE')) AS exact,
   NOT has_function_privilege('movil_collections_identity_reader',p.oid,'EXECUTE') AND NOT has_function_privilege('movil_collections_control_writer',p.oid,'EXECUTE') AS other_private
   FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[signature,worker])
  const returnsSet=returns.startsWith('TABLE('),returnType=returnsSet?(signature===presentation?'text':'record'):returns
  if(!row?.owned||row.body!==(expectedBodies.get(signature)??(signature===presentation?expectedPresentation:body))||row.definer!==definer||row.volatility!==volatility[0].toLowerCase()||row.config!=='{search_path=pg_catalog}'||row.return_type!==returnType||row.returns_set!==returnsSet||row.language!==language||!row.exact||!row.other_private||!grant&&row.worker)throw Error('Sara dialogue function or authority drift')
  if(grant&&row.worker)active++
 }
 if(active!==0&&active!==saraDaptaDialogueWorkerSignatures.length||access==='active'&&active!==saraDaptaDialogueWorkerSignatures.length||access==='dormant'&&active!==0)throw Error('Sara dialogue grants drift')
 const {rows:[trigger]}=await db.query(`SELECT t.tgfoid=to_regprocedure($1) AS function_matches,t.tgenabled='O' AS enabled,t.tgtype=17 AS after_update,
  t.tgattr::text=(SELECT a.attnum::text FROM pg_attribute a WHERE a.attrelid=t.tgrelid AND a.attname='messageId' AND NOT a.attisdropped) AS exact_column
  FROM pg_trigger t WHERE t.tgrelid='public."AttentionMetaOutbox"'::regclass AND t.tgname='sara_dialogue_materialize' AND NOT t.tgisinternal`,[materialize+'()'])
 if(!trigger?.function_matches||!trigger.enabled||!trigger.after_update||!trigger.exact_column)throw Error('Sara dialogue delivery projection drift')
 return true
}

export async function verifySaraDaptaDialogue(db,{access='either'}={}){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(isExtensionContextMessages(row?.body))return verifySaraDaptaExtensionContext(db,{access})
 return row?.body===resumeMessagesBody?verifySaraResumeDialogue(db,{access}):verifyDialogueSchema(db,{access})
}

/** Narrow exact-body migration. The same table, function signature, grants,
 * canonical financial text and materialization proof remain in force. */
export async function upgradeSaraDaptaDialoguePresentation(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[presentation])
 if(row?.body===presentationBody||row?.body===resumePresentationBody||row?.body===extensionPresentationBody||row?.body===persistedCreditPresentationBody||row?.body===payInstallmentPresentationBody||row?.body===firstPresentationBody)return verifySaraDaptaDialogue(db)
 if(row?.body!==saraDaptaDialogueLegacyPresentationBody)throw Error('Sara dialogue presentation baseline drift')
 await verifyDialogueSchema(db,{expectedPresentation:saraDaptaDialogueLegacyPresentationBody})
 const [,args,returns,language,volatility,definer,body]=definitions.find(definition=>definition[0]===presentation)
 const name=presentation.slice(0,presentation.indexOf('('))
 await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 return verifySaraDaptaDialogue(db)
}

async function verifyResumeContextBoundary(db){
 const {rows:[row]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,p.prorettype='jsonb'::regtype AS jsonb_return,
   NOT p.proretset AS scalar,NOT p.prosecdef AS invoker,l.lanname='sql' AS sql_language,p.provolatile='s' AS stable,p.proconfig::text='{search_path=pg_catalog}' AS safe_path,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
   FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('movil_collections_identity.sara_resume_context(text,text,text,uuid)')`)
 if(!row||Object.values(row).some(value=>value!==true))throw Error('Sara resume dialogue context boundary drift')
}

export async function verifySaraResumeDialogue(db,{access='either'}={}){
 await verifyResumeContextBoundary(db)
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(isExtensionContextAdmit(row?.body))return verifySaraDaptaExtensionContext(db,{access})
 return row?.body===humanImageAdmitBody?verifySaraHumanImageDialogue(db,{access}):verifyDialogueSchema(db,{access,expectedBodies:resumeDialogueBodies})
}

// Apply after the private native resume classifier is installed. The complete
// old or new authority is verified; no partial/mixed revision is accepted.
export async function upgradeSaraResumeDialogue(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(isExtensionContextMessages(row?.body))return verifySaraDaptaExtensionContext(db)
 if(row?.body===resumeMessagesBody)return verifySaraResumeDialogue(db)
 if(row?.body!==messagesBody)throw Error('Sara resume dialogue baseline drift')
 await verifyDialogueSchema(db)
 await verifyResumeContextBoundary(db)
 for(const [signature,body] of resumeDialogueBodies){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraResumeDialogue(db)
}

async function verifyHumanImageRouteBoundary(db){
 const {rows:[row]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,p.prorettype='text'::regtype AS text_return,
   NOT p.proretset AS scalar,NOT p.prosecdef AS invoker,l.lanname='sql' AS sql_language,p.provolatile='s' AS stable,
   p.proconfig::text='{search_path=pg_catalog}' AS safe_path,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
   FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('movil_collections_identity.sara_image_handoff_route(text,text,text,uuid)')`)
 if(!row||Object.values(row).some(value=>value!==true))throw Error('Sara human image dialogue route boundary drift')
}

export async function verifySaraHumanImageDialogue(db,{access='either'}={}){
 await verifyResumeContextBoundary(db)
 await verifyHumanImageRouteBoundary(db)
 const {rows:[admission]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(admission?.body===firstAdmitBody)return verifySaraDaptaFirstDialogue(db,{access})
 if(isExtensionContextAdmit(admission?.body))return verifySaraDaptaExtensionContext(db,{access})
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[stage+'(text,text,text)'])
 return verifyDialogueSchema(db,{access,expectedBodies:row?.body===extensionStageBody?extensionDialogueBodies:humanImageDialogueBodies})
}

export async function upgradeSaraHumanImageDialogue(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(isExtensionContextAdmit(row?.body))return verifySaraDaptaExtensionContext(db)
 if(row?.body===humanImageAdmitBody)return verifySaraHumanImageDialogue(db)
 if(row?.body!==resumeAdmitBody)throw Error('Sara human image dialogue baseline drift')
 await verifyResumeContextBoundary(db)
 await verifyDialogueSchema(db,{expectedBodies:resumeDialogueBodies})
 await verifyHumanImageRouteBoundary(db)
 const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===admit)
 const name=admit.slice(0,admit.indexOf('('))
 await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${humanImageAdmitBody}$dialogue$`)
 return verifySaraHumanImageDialogue(db)
}

/** Existing V2 authority, with more precise extension and financing-cost
 * presentation fences. No new tables, grants or financial routes. */
export async function verifySaraDaptaExtensionStage(db,{access='either'}={}){
 await verifyResumeContextBoundary(db)
 await verifyHumanImageRouteBoundary(db)
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(isExtensionContextMessages(row?.body))return verifySaraDaptaExtensionContext(db,{access})
 return verifyDialogueSchema(db,{access,expectedBodies:extensionDialogueBodies})
}

export async function upgradeSaraDaptaExtensionStage(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[stage+'(text,text,text)'])
 if(row?.body===extensionStageBody)return verifySaraDaptaExtensionStage(db)
 if(row?.body!==stageBody)throw Error('Sara extension dialogue stage baseline drift')
 await verifySaraHumanImageDialogue(db)
 for(const [signature,body] of [[stage+'(text,text,text)',extensionStageBody],[presentation,extensionPresentationBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraDaptaExtensionStage(db)
}

async function verifyExtensionContextBoundary(db){
 const {rows:[row]}=await db.query(`SELECT p.proowner=current_user::regrole AS owned,p.prorettype='text'::regtype AS text_return,
  NOT p.proretset AS scalar,NOT p.prosecdef AS invoker,l.lanname='sql' AS sql_language,p.provolatile='s' AS stable,
  p.proconfig::text='{search_path=pg_catalog}' AS safe_path,
  NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
  FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure('movil_collections_identity.sara_extension_conversation_context(text,text,text,uuid)')`)
 if(!row||Object.values(row).some(value=>value!==true))throw Error('Sara dialogue extension context authority drift')
}

export async function verifySaraDaptaExtensionContext(db,{access='either'}={}){
 await verifyResumeContextBoundary(db);await verifyHumanImageRouteBoundary(db);await verifyExtensionContextBoundary(db)
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(!isExtensionContextMessages(row?.body))throw Error('Sara extension context dialogue missing')
 const {rows:[admission]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(admission?.body===firstAdmitBody)return verifySaraDaptaFirstDialogue(db,{access})
 if(admission?.body===payInstallmentAdmitBody)return verifyDialogueSchema(db,{access,expectedBodies:payInstallmentDialogueBodies})
 if(admission?.body===persistedCreditAdmitBody)return verifyDialogueSchema(db,{access,expectedBodies:persistedCreditDialogueBodies})
 return verifyDialogueSchema(db,{access,expectedBodies:row.body===saraDaptaExtensionContextV1MessagesBody?extensionContextDialogueV1Bodies:extensionContextDialogueBodies})
}

export async function upgradeSaraDaptaExtensionContext(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(row?.body===extensionContextMessagesBody||row?.body===firstMessagesBody||row?.body===repairedMessagesBody)return verifySaraDaptaExtensionContext(db)
 if(row?.body!==resumeMessagesBody&&row?.body!==saraDaptaExtensionContextV1MessagesBody)throw Error('Sara extension context dialogue baseline drift')
 await verifyResumeContextBoundary(db);await verifyHumanImageRouteBoundary(db);await verifyExtensionContextBoundary(db)
 await verifyDialogueSchema(db,{expectedBodies:row.body===saraDaptaExtensionContextV1MessagesBody?extensionContextDialogueV1Bodies:extensionDialogueBodies})
 for(const [signature,body] of [[messages+'(text,text,text,uuid)',extensionContextMessagesBody],[admit,extensionContextAdmitBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraDaptaExtensionContext(db)
}

export async function verifySaraPersistedCreditDialogue(db,{access='either'}={}){
 await verifyResumeContextBoundary(db);await verifyHumanImageRouteBoundary(db);await verifyExtensionContextBoundary(db)
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(row?.body===firstAdmitBody)return verifySaraDaptaFirstDialogue(db,{access})
 if(row?.body===payInstallmentAdmitBody)return verifyDialogueSchema(db,{access,expectedBodies:payInstallmentDialogueBodies})
 return verifyDialogueSchema(db,{access,expectedBodies:persistedCreditDialogueBodies})
}

export async function upgradeSaraPersistedCreditDialogue(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(row?.body===persistedCreditAdmitBody||row?.body===payInstallmentAdmitBody||row?.body===firstAdmitBody)return verifySaraPersistedCreditDialogue(db)
 if(row?.body!==extensionContextAdmitBody)throw Error('Sara persisted credit dialogue baseline drift')
 await verifySaraDaptaExtensionContext(db)
 for(const [signature,body] of [[admit,persistedCreditAdmitBody],[presentation,persistedCreditPresentationBody],[settle,persistedCreditSettleBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraPersistedCreditDialogue(db)
}

export async function verifySaraPayInstallmentDialogue(db,{access='either'}={}){
 await verifyResumeContextBoundary(db);await verifyHumanImageRouteBoundary(db);await verifyExtensionContextBoundary(db)
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(row?.body===firstAdmitBody)return verifySaraDaptaFirstDialogue(db,{access})
 return verifyDialogueSchema(db,{access,expectedBodies:payInstallmentDialogueBodies})
}

export async function upgradeSaraPayInstallmentDialogue(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(row?.body===payInstallmentAdmitBody||row?.body===firstAdmitBody)return verifySaraPayInstallmentDialogue(db)
 if(row?.body!==persistedCreditAdmitBody)throw Error('Sara pay-installment dialogue baseline drift')
 await verifySaraPersistedCreditDialogue(db)
 for(const [signature,body] of [[admit,payInstallmentAdmitBody],[presentation,payInstallmentPresentationBody],[settle,payInstallmentSettleBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraPayInstallmentDialogue(db)
}

async function firstConstraint(db,column,expected){
 const {rows}=await db.query(`SELECT c.conname AS name,pg_get_constraintdef(c.oid) AS definition,c.convalidated AS validated
   FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname=$2 AND c.conkey=ARRAY[a.attnum]
   WHERE c.conrelid=to_regclass($1) AND c.contype='c'`,[table,column])
 const names=[...String(rows[0]?.definition??'').matchAll(/'([^']+)'/g)].map(match=>match[1]).sort()
 if(rows.length!==1||rows[0].name!=='dialogue_attempt_'+column+'_check'||!rows[0].validated||
   names.join('|')!==[...expected].sort().join('|'))throw Error('Sara first dialogue constraint drift: '+column)
 return rows[0].name
}

export async function verifySaraDaptaFirstDialogue(db,{access='either'}={}){
 await verifyResumeContextBoundary(db);await verifyHumanImageRouteBoundary(db);await verifyExtensionContextBoundary(db)
 await firstConstraint(db,'intent',firstIntents);await firstConstraint(db,'native_kind',firstKinds)
 const {rows:[projection]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[messages+'(text,text,text,uuid)'])
 if(projection?.body!==firstMessagesBody&&projection?.body!==repairedMessagesBody)throw Error('Sara first dialogue projection drift')
 const repaired=projection.body===repairedMessagesBody
 for(const [signature,,returns,body] of repaired?repairedPrivateDefinitions:firstPrivateDefinitions){
  const {rows:[row]}=await db.query(`SELECT p.prosrc AS body,p.proowner=current_user::regrole AS owned,
   NOT p.prosecdef AS invoker,p.provolatile='s' AS stable,p.proconfig::text='{search_path=pg_catalog}' AS safe_path,
   NOT p.proretset AS scalar,p.prorettype::regtype::text=$2 AS return_type,l.lanname='sql' AS sql_language,
   NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS private
   FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[signature,returns])
  if(!row||row.body!==body||Object.entries(row).some(([key,value])=>key!=='body'&&value!==true))throw Error('Sara first dialogue helper drift: '+signature)
 }
 return verifyDialogueSchema(db,{access,expectedBodies:repaired?repairedDialogueBodies:daptaFirstDialogueBodies})
}

export async function upgradeSaraDaptaFirstDialogue(db){
 const {rows:[row]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[admit])
 if(row?.body===firstAdmitBody)return upgradeSaraDaptaPaymentSemantics(db)
 if(row?.body!==payInstallmentAdmitBody)throw Error('Sara first dialogue baseline drift')
 await verifySaraPayInstallmentDialogue(db)
 for(const [column,current,next] of [['intent',intents,firstIntents],['native_kind',kinds,firstKinds]]){
  const name=await firstConstraint(db,column,current)
  await db.query(`ALTER TABLE ${table} DROP CONSTRAINT ${name},ADD CONSTRAINT ${name} CHECK(${column} IN (${list(next)}))`)
 }
 for(const [signature,args,returns,body] of firstPrivateDefinitions){
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE sql STABLE SET search_path=pg_catalog AS $first$${body}$first$`)
  await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM ${privateRoles.join(',')}`)
 }
 for(const [signature,body] of [[messages+'(text,text,text,uuid)',firstMessagesBody],[admit,firstAdmitBody],[settle,firstSettleBody],[presentation,firstPresentationBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===signature)
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return upgradeSaraDaptaPaymentSemantics(db)
}

async function upgradeSaraDaptaPaymentSemantics(db){
 await verifySaraDaptaFirstDialogue(db)
 const signature=messages+'(text,text,text,uuid)'
 const {rows:[current]}=await db.query('SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure($1)',[signature])
 if(current?.body===repairedMessagesBody)return true
 if(current?.body!==firstMessagesBody)throw Error('Sara dialogue payment semantics baseline drift')
 for(const [helper,args,returns,body] of repairedPrivateDefinitions.filter(definition=>[firstControl,firstEvidence,firstIntent].includes(definition[0]))){
  const name=helper.slice(0,helper.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE sql STABLE SET search_path=pg_catalog AS $first$${body}$first$`)
 }
 for(const [target,body] of [[signature,repairedMessagesBody],[presentation,repairedPresentationBody]]){
  const [,args,returns,language,volatility,definer]=definitions.find(definition=>definition[0]===target)
  const name=target.slice(0,target.indexOf('('))
  await db.query(`CREATE OR REPLACE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${language} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
 }
 return verifySaraDaptaFirstDialogue(db)
}


export async function installSaraDaptaDialogue(db){
 const present=await installed(db)
 if(present.table_present||present.functions_present||present.trigger_present)return verifySaraDaptaDialogue(db)
 for(const statement of schema.split(';').map(value=>value.trim()).filter(Boolean))await db.query(statement)
 for(const [signature,args,returns,lang,volatility,definer,body] of definitions){
  const name=signature.slice(0,signature.indexOf('('))
  await db.query(`CREATE FUNCTION ${name}(${args}) RETURNS ${returns} LANGUAGE ${lang} ${volatility}${definer?' SECURITY DEFINER':''} SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
  await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM ${privateRoles.join(',')}`)
 }
 await db.query(`CREATE TRIGGER sara_dialogue_materialize AFTER UPDATE OF "messageId" ON public."AttentionMetaOutbox" FOR EACH ROW EXECUTE FUNCTION ${materialize}()`)
 return verifySaraDaptaDialogue(db,{access:'dormant'})
}

export async function grantSaraDaptaDialogueRuntime(db){
 await verifySaraDaptaDialogue(db)
 for(const signature of saraDaptaDialogueWorkerSignatures)await db.query(`GRANT EXECUTE ON FUNCTION ${signature} TO ${worker}`)
 return verifySaraDaptaDialogue(db,{access:'active'})
}
