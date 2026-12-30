import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth,saraMenuCopy} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity'
const live='movil_collections_live'
const turn=identity+'.sara_payment_turn'
const turnSignature=turn+'(text,text,text,uuid,text)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const direct=identity+'.birth_document_context(text,text,text,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const prompted=identity+'.sara_prompted_document(text,text,text,uuid)'
const hash=text=>createHash('sha256').update(text).digest('hex')
const quote=text=>"'"+text.replaceAll("'","''")+"'"
export const saraGreetingDocument='¡Hola! 😊 ¿Me compartes la cédula del titular para ayudarte?'
const nextPayment='cuando me toca pagar'
const greeting='(hola|buenas|buen(os)? dias?|buena(s)? (tarde(s)?|noche(s)?))( (sara|finser pay))?'
const courtesy='(por favor|porfa|por fa|porfavor)'
const sender='((me |nos )?((puede(s|n)?|podria(s|n)?|pudiera(s|n)?)( hacer(me)? el favor de)?|hace(s|n)? el favor de) ('+courtesy+' )?)?'
const send='(enviar|mandar|compartir|regalar|pasar|facilitar|dar|reenviar)(me|nos)?|'+
  '(me |nos )?(envia(s|n)?|manda(s|n)?|comparte(s|n)?|regala(s|n)?|pasa(s|n)?|da(s|n)?)(me|nos)?'
const linkWord='(link|links|lin|lik|linc|linke|enlace|vinculo)'
const pay='(de pago(s)?|para (pagar|realizar (el |mi )?pago)|del pago|para el pago)( (de )?(mi |la |una )?cuota)?'
// Full turns only. In particular, a typo is never a payment intent by
// itself. Do not infer anything from an attachment, URL, amount or refusal.
const request='^('+greeting+' )?('+courtesy+' )?'+
  '(('+sender+'('+send+')|quiero|quisiera|necesito|solicito|deseo|me gustaria|me ayuda(s|n)? con) ('+courtesy+' )?)?'+
  '((el |un |mi )?('+linkWord+'|lomo|limo|lino|lunk|limk|lonk|lknk) '+pay+'|'+
  '(el |un |mi )?'+linkWord+' para pagar (el |mi )?credito)( '+courtesy+')?( (muchas )?gracias)?$'
const hello='^('+greeting+'( (como esta(s|n)?|que tal|como le va))?|que tal|hola necesito ayuda|necesito ayuda|me puedes ayudar|me ayudas|tengo una duda|una pregunta)$'
const filler='^(muchas gracias|gracias|mil gracias|muchas gracias sara|gracias sara|'+courtesy+')$'
const normalize=raw=>`trim(regexp_replace(translate(lower(coalesce(${raw},'')),'áéíóúüÁÉÍÓÚÜ','aeiouuaeiouu'),'[[:space:]¿?¡!,.;:]+',' ','g'))`
const polite=(raw,phrase)=>`(${phrase}~${quote(filler)} OR trim(${raw})~'^[.]{1,3}$')`

// Return one of two pre-existing service queries, never a mixed user input.
// A short run of courtesy messages can carry an unanswered request forward.
// An already-sent prompt is instead bound to its real inbound. No new turn
// will be dispatched for a thank-you. A dot/question may ask for one reminder.
// The existing readers still establish identity and financial permissions.
const paymentBody=`
 DECLARE
   a record; m record; phrase text; route text; anchor_at timestamptz;
   prompt_id uuid; prompt_message uuid; prompt_text text; prompt_wamid text;
   prompts uuid[]:='{}'; sent_messages uuid[]:='{}'; replies text[]:='{}'; prompt_wamids text[]:='{}'; copies text[]:='{}';
 BEGIN
   IF raw IS NULL OR length(raw)>240 OR NOT ${identity}.birth_enabled() THEN RETURN NULL; END IF;
   phrase:=${normalize('raw')};
   IF phrase~${quote(request)} THEN route:=${quote(nextPayment)};
   ELSIF phrase~${quote(hello)} THEN route:='?';
   ELSIF NOT ${polite('raw','phrase')} AND trim(raw)!~'^[¿?]{1,2}$' THEN RETURN NULL;
   END IF;
   SELECT * INTO a FROM ${identity}.birth_inbound(s,rev,proof,inbound);
   IF NOT FOUND OR a.text IS DISTINCT FROM raw THEN RETURN NULL; END IF;
   IF route IS NOT NULL THEN RETURN jsonb_build_object('query',route,'at',a.sent_at); END IF;
   IF a.reply_to_wamid IS NOT NULL THEN replies:=array_append(replies,a.reply_to_wamid); END IF;
   FOR m IN SELECT p.id,p.text,p."sentAt",p."metaPhoneNumberId",p."metaWamid",p."externalId",p."replyToWamid",p.attachment
     FROM public."AttentionMessage" p WHERE p."conversationId"=a.conversation_id AND p.direction='inbound'
       AND (p."sentAt",p.id)<(a.sent_at,inbound) AND p."sentAt">=a.sent_at-
         CASE WHEN a.reply_to_wamid IS NULL THEN interval '2 minutes' ELSE interval '10 minutes' END
     ORDER BY p."sentAt" DESC,p.id DESC LIMIT 4
   LOOP
     IF m."metaPhoneNumberId" IS DISTINCT FROM a.phone_number_id OR m."metaWamid" IS NULL
       OR m."metaWamid"!~'^wamid[.][A-Za-z0-9_+/=.-]+$' OR m."externalId" IS DISTINCT FROM 'meta:'||m."metaWamid"
       OR (m.attachment IS NOT NULL AND m.attachment<>'null'::jsonb)
       OR m.text IS NULL OR length(m.text)>240 THEN RETURN NULL; END IF;
     IF EXISTS(SELECT FROM ${live}.turn t WHERE t.inbound_id=m.id) THEN
       IF cardinality(prompts)>=2 THEN RETURN NULL; END IF;
       SELECT t.inbound_id,o."messageId",o.text,o.wamid INTO prompt_id,prompt_message,prompt_text,prompt_wamid
         FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id
         JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=a.conversation_id
           AND sent.direction='outbound' AND sent.author=o."authorName" AND sent.text=o.text
           AND sent."metaPhoneNumberId"=a.phone_number_id AND sent."metaWamid"=o.wamid AND sent."externalId"='meta:'||o.wamid
           AND sent."sentAt" BETWEEN m."sentAt" AND a.sent_at
         WHERE t.inbound_id=m.id AND t.conversation_id=a.conversation_id AND t.scope_ref=s AND t.owner_revision=rev
           AND t.proof_digest=proof AND t.action_kind='request-document' AND t.source_digest IS NULL AND t.document_digest IS NULL
           AND o."conversationId"=a.conversation_id AND o."contactId"=a.contact_key AND o."phoneNumberId"=a.phone_number_id
           AND o."wabaId"=a.waba_id AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"='Sara · MOVIL AI'
           AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND o.status IN ('accepted','sent','delivered','read')
           AND o."sendStartedAt" BETWEEN m."sentAt" AND a.sent_at;
       IF NOT FOUND THEN RETURN NULL; END IF;
       prompts:=array_append(prompts,prompt_id);
       copies:=array_append(copies,prompt_text);
       sent_messages:=array_append(sent_messages,prompt_message);
       prompt_wamids:=array_append(prompt_wamids,prompt_wamid);
     END IF;
     phrase:=${normalize('m.text')};
     IF phrase~${quote(request)} THEN route:=${quote(nextPayment)};
     ELSIF phrase~${quote(hello)} THEN route:='?';
     ELSIF NOT ${polite('m.text','phrase')} AND trim(m.text)!~'^[¿?]{1,2}$' THEN RETURN NULL;
     END IF;
     IF route IS NOT NULL THEN
       IF NOT EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,m.id) old
          WHERE old.conversation_id=a.conversation_id AND old.origin_key=a.origin_key) THEN RETURN NULL; END IF;
       IF NOT replies <@ array_append(prompt_wamids,m."metaWamid") THEN RETURN NULL; END IF;
       anchor_at:=m."sentAt"; EXIT;
     END IF;
     IF m."replyToWamid" IS NOT NULL THEN replies:=array_append(replies,m."replyToWamid"); END IF;
   END LOOP;
   IF route IS NULL OR NOT (CASE WHEN route='?' THEN ${quote(saraGreetingDocument)} ELSE ${quote(saraMenuCopy.prompt)} END=ALL(copies))
     OR EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=a.conversation_id
       AND h.direction='outbound' AND h."sentAt" BETWEEN anchor_at AND a.sent_at AND h.id<>ALL(sent_messages))
     OR EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=a.conversation_id
       AND h."createdAt" BETWEEN anchor_at AND a.sent_at AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST'))
   THEN RETURN NULL; END IF;
   prompt_id:=CASE WHEN cardinality(prompts)=1 AND trim(raw)~'^([.]{1,3}|[¿?]{1,2})$' THEN NULL ELSE prompts[1] END;
   RETURN jsonb_build_object('query',route,'at',anchor_at,'prompt',prompt_id);
 END
`

const call=(id,raw)=>`${turn}(s,rev,proof,${id},${raw})`
const lookup=row=>call(row+'.id',row+'.text')
const effective=row=>`coalesce(${lookup(row)}->>'query',${row}.text)`
const normalizedInbound=`(SELECT b.conversation_id,b.contact_key,b.phone_number_id,b.waba_id,b.sent_at,
    coalesce(${call('inbound','b.text')}->>'query',b.text) AS text,b.reply_to_wamid,b.linked_credit_id,b.origin_key
    FROM ${identity}.birth_inbound(s,rev,proof,inbound) b OFFSET 0) a`
// Keep all existing session, logout, claim and holder predicates intact.
// Only the text used by the topic selector is canonicalized.
const sessionEdits=[
  [`FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${identity}.birth_session session`,`FROM ${normalizedInbound}
 JOIN ${identity}.birth_session session`],
  [`JOIN public."AttentionMessage" request ON request.id=session.request_inbound_id`,
   `JOIN LATERAL (SELECT r.id,r."conversationId",r.direction,r."sentAt",${effective('r')} AS text
     FROM public."AttentionMessage" r WHERE r.id=session.request_inbound_id OFFSET 0) request ON request.id=session.request_inbound_id`],
]
const contextual=row=>`coalesce(${identity}.sara_dapta_context_request_text(s,rev,proof,${row}.id),coalesce(${identity}.sara_payoff_request_text(s,rev,proof,${row}.id),${row}.text))`
const normalizePrior=row=>[contextual(row),`coalesce(${lookup(row)}->>'query',${contextual(row)})`]
const promptSource=`coalesce((${lookup('p')}->>'prompt')::uuid,p.id)`
const link=`payment_turn.info->>'query'=${quote(nextPayment)}`
const asks=`payment_turn.info->>'query'='?' AND saved.document IS NULL`
const edits=[
 [native,[
   ...sessionEdits,
   [`CROSS JOIN LATERAL ${live}.policy(CASE WHEN (CASE WHEN`,
    `CROSS JOIN LATERAL (SELECT ${lookup('m')} AS info OFFSET 0) payment_turn
 CROSS JOIN LATERAL ${live}.policy(CASE WHEN ${link} THEN ${quote(nextPayment)}
  WHEN payment_turn.info->>'query'='?' THEN 'hola' WHEN (CASE WHEN`],
   [`m."metaWamid",CASE WHEN policy.action_kind='request-document'`,
    `m."metaWamid",CASE WHEN ${asks} THEN 'request-document' WHEN policy.action_kind='request-document'`],
   [`CASE WHEN policy.action_kind='request-document' AND saved.document IS NULL AND ${live}.support_intent(m.text) IS NOT NULL`,
    `CASE WHEN ${asks} THEN ${quote(saraGreetingDocument)} WHEN ${link} AND saved.document IS NULL THEN ${quote(saraMenuCopy.prompt)}
 WHEN policy.action_kind='request-document' AND saved.document IS NULL AND ${live}.support_intent(m.text) IS NOT NULL`],
   [`saved ON policy.action_kind='request-document'
 WHERE m."metaWamid"`,`saved ON policy.action_kind='request-document' OR payment_turn.info->>'query'='?'
 WHERE payment_turn.info->>'prompt' IS NULL AND m."metaWamid"`],
   [`AND original.contact_key=a.contact_key AND original.conversation_id=a.conversation_id
       AND ((CASE`,`AND original.contact_key=a.contact_key AND original.conversation_id=a.conversation_id
       AND (${call('inbound','a.text')}->>'query') IS DISTINCT FROM ${quote(nextPayment)}
       AND (${call('inbound','a.text')}->>'query'='?' OR (CASE`],
   [`WHERE translate(lower(trim(p.text)),'ú','u') IN ('?','¿','??','menu','ver opciones','opciones','autogestión','autogestion')`,
    `WHERE ${lookup('p')}->>'query'='?' OR translate(lower(trim(p.text)),'ú','u') IN ('?','¿','??','menu','ver opciones','opciones','autogestión','autogestion')`],
 ]],
 [active, sessionEdits],
 [direct,[
   [`WITH active AS(SELECT * FROM ${identity}.birth_inbound(s,rev,proof,inbound))`,`WITH active AS(SELECT * FROM ${normalizedInbound})`],
   [`JOIN ${live}.turn t ON t.inbound_id=p.id`,`JOIN ${live}.turn t ON t.inbound_id=${promptSource}`],
   normalizePrior('p'),
   [`IS NOT NULL OR (CASE WHEN translate(lower(trim(p.text))`,
    `IS NOT NULL OR (${lookup('p')}->>'query'='?' AND t.action_kind='request-document' AND o.text=${quote(saraGreetingDocument)})
      OR (CASE WHEN translate(lower(trim(p.text))`],
 ]],
 [bundle,[
   ['WHEN current_intent.value IS NOT NULL THEN m.text ELSE recent.request_text',
    `WHEN current_intent.value IS NOT NULL THEN ${effective('m')} ELSE recent.request_text`],
   [`ELSE ${live}.support_intent(m.text) END AS value`,`ELSE ${live}.support_intent(${effective('m')}) END AS value`],
   ['WHEN current_intent.value IS NOT NULL THEN m."sentAt" ELSE recent.request_at',
    `WHEN current_intent.value IS NOT NULL THEN coalesce((${lookup('m')}->>'at')::timestamptz,m."sentAt") ELSE recent.request_at`],
   [...normalizePrior('earlier'),2],
   [`AS request_text,earlier."sentAt" AS request_at`,`AS request_text,coalesce((${lookup('earlier')}->>'at')::timestamptz,earlier."sentAt") AS request_at`],
 ]],
 [prompted,[
   [`t.inbound_id=p.id AND t.conversation_id=c.id`,`t.inbound_id=${promptSource} AND t.conversation_id=c.id`],
   [`o."sendStartedAt">=p."sentAt"`,`o."sendStartedAt">=coalesce((${lookup('p')}->>'at')::timestamptz,p."sentAt")`],
   [`${live}.support_intent(${contextual('p')}) IN ('balance','receipt')`,
    `(${live}.support_intent(coalesce(${lookup('p')}->>'query',${contextual('p')})) IN ('balance','receipt')
      OR (${lookup('p')}->>'query'='?' AND o.text=${quote(saraGreetingDocument)}))`],
 ]],
]

async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
    p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,
    p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
    FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
  if(rows.length!==1)throw Error('Sara payment turn function not found: '+signature)
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}
function transform(text,changes,signature){
  let body=text
  for(const [before,after,count=1] of changes){
    if(body.split(before).length!==count+1||body.includes(after))
      throw Error('Unexpected payment context baseline: '+signature+' '+changes.findIndex(e=>e[0]===before))
    body=body.replaceAll(before,()=>after)
  }
  return body
}

export async function upgradeSaraPaymentLinkContext(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const {rows:[current]}=await db.query(`SELECT functions FROM ${identity}.birth_manifest WHERE singleton AND active FOR UPDATE`)
  if(!current?.functions?.[identity+'.birth_extension_authorized(text,text,text,uuid,uuid,integer,uuid)'])
    throw Error('Missing Sara session extension prerequisite')
  const installed=!!current.functions[turnSignature]
  const {rows}=await db.query(`SELECT m.native_sha,r.function_sha FROM movil_audio.manifest m
    CROSS JOIN movil_audio.owner_retry_manifest r WHERE r.signature=$1`,[native])
  const expected=current.functions[native]?.sha
  if(rows.length!==1||rows[0].native_sha!==expected||rows[0].function_sha!==expected)throw Error('Sara payment voice manifest mismatch')
  const plan=[]
  for(const [signature,changes] of edits){
    const prior=await definition(db,signature)
    if(installed){
      if(!changes.every(([,after,count=1])=>prior.body.split(after).length===count+1))
        throw Error('Partial Sara payment link migration: '+signature)
    }else{
      if(prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara payment function DDL')
      plan.push({signature,prior,body:transform(prior.body,changes,signature)})
    }
  }
  if(installed){
    if((await definition(db,turnSignature)).body!==paymentBody)throw Error('Sara payment helper mismatch')
    return true
  }
  await db.query(`CREATE FUNCTION ${turn}(s text,rev text,proof text,inbound uuid,raw text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $body$${paymentBody}$body$`)
  await db.query(`REVOKE ALL ON FUNCTION ${turnSignature} FROM PUBLIC,movil_collections_live_worker,movil_collections_identity_reader,movil_collections_control_writer`)
  const helper=await definition(db,turnSignature)
  const authority={...helper.authority}
  delete authority.acl
  if(helper.body!==paymentBody)throw Error('Sara payment helper mismatch')
  await db.query(`UPDATE ${identity}.birth_manifest SET functions=functions||$1::jsonb WHERE singleton AND active`,
    [JSON.stringify({[turnSignature]:{sha:hash(helper.body),authority}})])
  for(const {signature,prior,body} of plan){
    await db.query(prior.ddl.replace(prior.body,()=>body))
    const next=await definition(db,signature)
    if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara payment context authority changed')
    const hashes=[hash(body),hash(prior.body)]
    if(signature!==prompted){
      const updated=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
        WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])
      if(updated.rows.length!==1)throw Error('Sara payment context manifest mismatch')
    }
    if(signature===native){
      if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)
        throw Error('Sara payment context audio manifest mismatch')
      if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
        throw Error('Sara payment context owner retry manifest mismatch')
    }
  }
  return verifySaraBirthyearAuth(db,{access:'active'})
}
