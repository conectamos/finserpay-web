import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const statusSession=identity+'.sara_persisted_status_session(text,text,text,uuid)'
const statusReply=identity+'.sara_persisted_status_reply(text,text,text,uuid)'
const copies=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json',import.meta.url),'utf8'))
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const hash=value=>createHash('sha256').update(value).digest('hex')
const roles=['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']
const previous="('INSCRITO','ENTREGABLE','ENTREGADO','FINALIZADO','ACTIVO','AL_DIA','MORA','MORA_BLOQUEADO','ROBO_BLOQUEADO','PAGADO','PAZ_Y_SALVO')"
const next=previous.replace("'PAZ_Y_SALVO')","'PAZ_Y_SALVO','APROBADO')")
const choice=`AND ${identity}.birth_credit_eligible(c.estado,c."equalityService",c."contratoSnapshot") ORDER BY c.id LIMIT 2) x;`
// Keep a unique existing eligible holder as the first choice. Only when no such
// record exists can the same identity check bind one exact persisted Credit.
const choiceNext=`AND (${identity}.birth_credit_eligible(c.estado,c."equalityService",c."contratoSnapshot") OR NOT EXISTS(
            SELECT FROM public."Credito" eligible WHERE pg_catalog.regexp_replace(eligible."clienteDocumento",'[^0-9]','','g')=supplied_document
              AND ${identity}.document(eligible."clienteDocumento",eligible."clienteTipoDocumento")=supplied_document
              AND ${identity}.birth_credit_eligible(eligible.estado,eligible."equalityService",eligible."contratoSnapshot"))) ORDER BY c.id LIMIT 2) x;`
const sessionSource=`FROM ${identity}.birth_active_context(s,rev,proof,inbound)),`
// The inexpensive indexed gate skips the extra identity context on ordinary
// operational credits. It cannot itself authorize a status or send a copy.
const possibleSession=(conversation,origin)=>`EXISTS(SELECT FROM ${identity}.birth_session persisted_session JOIN public."Credito" persisted_credit ON persisted_credit.id=persisted_session.credit_id
   WHERE persisted_session.conversation_id=${conversation} AND persisted_session.scope_ref=s AND persisted_session.owner_revision=rev AND persisted_session.proof_digest=proof
   AND persisted_session.expires_at>clock_timestamp() ${origin?`AND persisted_session.origin_key=${origin}`:''}
   AND NOT ${identity}.birth_credit_eligible(persisted_credit.estado,persisted_credit."equalityService",persisted_credit."contratoSnapshot"))`
const possiblePrimary=contact=>`(${contact}~'^573[0-9]{9}$' AND EXISTS(SELECT FROM public."Credito" persisted_credit
   WHERE pg_catalog.right(pg_catalog.regexp_replace(persisted_credit."clienteTelefono",'[^0-9]','','g'),10)=pg_catalog.right(${contact},10)
   AND ${identity}.phone(persisted_credit."clienteTelefono")=${contact}
   AND NOT ${identity}.birth_credit_eligible(persisted_credit.estado,persisted_credit."equalityService",persisted_credit."contratoSnapshot")))`
const sessionNext=`FROM ${identity}.birth_active_context(s,rev,proof,inbound)
   UNION ALL SELECT 'verified'::text,NULL::uuid,NULL::uuid,NULL::uuid,NULL::text FROM active status_active
   WHERE CASE WHEN ${possibleSession('status_active.conversation_id','status_active.origin_key')}
     THEN EXISTS(SELECT FROM ${identity}.sara_persisted_status_session(s,rev,proof,inbound)) ELSE false END),`
const verifiedMenu=quote('¡Listo! ¿Qué quieres revisar de tu crédito?')
const memoryBefore=`${quote('Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.')},${verifiedMenu}))`
const memoryNext=memoryBefore.replace(`${verifiedMenu}))`,`${verifiedMenu},${Object.values(copies).map(quote).join(',')}))`)
const candidateBefore="coalesce(resume_ctx.value->>'kind',base.action_kind),coalesce(resume_ctx.value->>'copy',base.reply_text)"
export const saraPersistedStatusCandidateProjection="CASE WHEN persisted_status.copy IS NOT NULL THEN 'clarification' ELSE coalesce(resume_ctx.value->>'kind',base.action_kind) END,coalesce(persisted_status.copy,resume_ctx.value->>'copy',base.reply_text)"
const lateralBefore='resume_ctx ON true) base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)'
const lateralNext=`resume_ctx ON true
 LEFT JOIN LATERAL (SELECT CASE WHEN resume_ctx.value IS NULL AND base.action_kind IN ('balance','clarification','request-document')
   AND base.reply_text NOT IN ('Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.','Escribe tu año de nacimiento con cuatro dígitos para continuar.','No pude validar tu acceso. Revisa el año e inténtalo nuevamente.','No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.')
   AND (${possibleSession('base.conversation_id')} OR ${possiblePrimary('base.contact_key')})
   THEN ${identity}.sara_persisted_status_reply(s,rev,proof,inbound) END AS copy OFFSET 0) persisted_status ON true) base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)`
const edits=[
 [identity+'.birth_credit_eligible(text,text,jsonb)','upper(trim(state)) IN '+previous,'upper(trim(state)) IN '+next,true],
 [identity+'.read_bundle(text,text,text,uuid,uuid)','upper(trim(c.estado)) IN '+previous,'upper(trim(c.estado)) IN '+next,true],
 [identity+'.additional_whatsapp_events(integer,integer)','upper(trim(cr.estado)) IN '+previous,'upper(trim(cr.estado)) IN '+next,false],
 [live+'.advance_birth_challenge(text,text,text,uuid)',choice,choiceNext,true],
 [identity+'.birth_next(text,text,text,uuid)',sessionSource,sessionNext,true],
 [identity+'.birth_document_context(text,text,text,uuid)',memoryBefore,memoryNext,true],
 [native,candidateBefore,saraPersistedStatusCandidateProjection,true],
 [native,lateralBefore,lateralNext,true],
]
function once(body,before,after){
 if(body.split(before).length!==2)throw Error('Unexpected persisted credit SQL marker: '+before.slice(0,120))
 return body.replace(before,()=>after)
}
async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
   FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing persisted credit function: '+signature)
 return rows[0]
}
function sessionBody(body){
 // Reuse the installed session invalidation conditions verbatim. Unlike the
 // financial reader, this helper has no need for extension-parent extraction,
 // payment interpretation, or a digest. Its only output is holder status.
 const invalidation=` AND NOT EXISTS(SELECT FROM ${identity}.birth_session newer WHERE newer.conversation_id=session.conversation_id AND newer.created_at>session.created_at)`
 if(body.split(invalidation).length!==2)throw Error('Unexpected persisted-credit session guard baseline')
 const counted=` AND ${identity}.birth_credit_eligible(x.estado,x."equalityService",x."contratoSnapshot") LIMIT 2) distinct_credits)=1`
 const tail=once(body.slice(body.indexOf(invalidation)),counted,' LIMIT 2) distinct_credits)=1')
 return `
 SELECT session.session_ref,credit.id,doc.value,CASE WHEN session.verified_inbound_id=inbound THEN request.text ELSE a.text END,session.expires_at
 FROM ${identity}.birth_inbound(s,rev,proof,inbound) a
 JOIN ${identity}.birth_session session ON session.conversation_id=a.conversation_id AND session.scope_ref=s AND session.owner_revision=rev AND session.proof_digest=proof
   AND session.origin_key=a.origin_key AND session.expires_at>clock_timestamp() AND session.created_at<=clock_timestamp()
 JOIN public."AttentionMessage" verified ON verified.id=session.verified_inbound_id AND verified."conversationId"=a.conversation_id AND verified."sentAt"<=a.sent_at
 JOIN public."AttentionMessage" request ON request.id=session.request_inbound_id AND request."conversationId"=a.conversation_id AND request.direction='inbound' AND request."sentAt"<=verified."sentAt"
 JOIN public."AttentionMessage" source ON source.id=session.document_inbound_id AND source."conversationId"=a.conversation_id AND source.direction='inbound'
 CROSS JOIN LATERAL (SELECT ${identity}.sara_document_text(source.text) AS value) doc
 JOIN public."Credito" credit ON credit.id=session.credit_id AND ${identity}.document(credit."clienteDocumento",credit."clienteTipoDocumento")=doc.value
   AND NOT ${identity}.birth_credit_eligible(credit.estado,credit."equalityService",credit."contratoSnapshot")
 WHERE session.document_key=${identity}.birth_key('document',doc.value) AND ${identity}.phone(credit."clienteTelefono")<>a.contact_key
 AND credit."clienteFechaNacimiento" IS NOT NULL AND ${identity}.birth_key('holder',jsonb_build_array(credit.id,credit.folio,doc.value,${identity}.phone(credit."clienteTelefono"),credit."clienteFechaNacimiento")::text)=session.holder_binding
 AND (a.linked_credit_id IS NULL OR a.linked_credit_id=credit.id)
 AND (session.verified_inbound_id=inbound OR (session.created_at<=a.sent_at AND (
   ${identity}.birth_topic(a.text) IS NOT NULL OR ${live}.support_intent(a.text) IN ('balance','receipt')
   OR translate(lower(trim(a.text)),'ú','u') IN ('?','¿','??','menu','ver opciones','opciones','autogestión','autogestion')
   OR ${live}.natural_extension_request(a.text))))
${tail}`
}
// This private function returns a bounded status only. It contains no amount,
// folio, birth date or state label from an unknown record and never grants an
// extension, receipt, payoff, payment, device operation or financial digest.
const replyBody=`
 WITH active AS(SELECT * FROM ${identity}.birth_inbound(s,rev,proof,inbound)),
 verified AS (SELECT c.id,c.estado FROM ${identity}.sara_persisted_status_session(s,rev,proof,inbound) x
   JOIN public."Credito" c ON c.id=x.credit_id),
 primary_match AS (SELECT c.id,c.estado FROM active a CROSS JOIN ${identity}.birth_document_context(s,rev,proof,inbound) d
   JOIN public."Credito" c ON pg_catalog.regexp_replace(c."clienteDocumento",'[^0-9]','','g')=d.document
     AND ${identity}.document(c."clienteDocumento",c."clienteTipoDocumento")=d.document
   WHERE a.contact_key~'^573[0-9]{9}$' AND ${identity}.phone(c."clienteTelefono")=a.contact_key
     AND (a.linked_credit_id IS NULL OR a.linked_credit_id=c.id)
     AND NOT ${identity}.birth_credit_eligible(c.estado,c."equalityService",c."contratoSnapshot")
     AND (SELECT count(*) FROM (SELECT 1 FROM public."Credito" x
       WHERE pg_catalog.regexp_replace(x."clienteDocumento",'[^0-9]','','g')=d.document
         AND ${identity}.document(x."clienteDocumento",x."clienteTipoDocumento")=d.document LIMIT 2) exact)=1
     AND NOT EXISTS(SELECT FROM public."Credito" other WHERE pg_catalog.right(pg_catalog.regexp_replace(other."clienteTelefono",'[^0-9]','','g'),10)=pg_catalog.right(a.contact_key,10)
       AND ${identity}.phone(other."clienteTelefono")=a.contact_key
       AND ${identity}.document(other."clienteDocumento",other."clienteTipoDocumento") IS DISTINCT FROM d.document)),
 matched AS (SELECT * FROM verified UNION SELECT * FROM primary_match)
 SELECT CASE WHEN upper(trim(m.estado)) IN ('ANULADO','ANULADA','CANCELADO','CANCELADA') THEN ${quote(copies.cancelled)}
   WHEN upper(trim(m.estado)) IN ('RECHAZADO','RECHAZADA') THEN ${quote(copies.rejected)}
   WHEN upper(trim(m.estado)) IN ('GENERADO','BORRADOR','PENDIENTE','SOLICITADO','SOLICITADA') THEN ${quote(copies.pending)}
   ELSE ${quote(copies.unknown)} END FROM matched m WHERE (SELECT count(*) FROM matched)=1
`
async function replaceBody(db,signature,prior,body,managed){
 if(prior.ddl.split(prior.body).length!==2)throw Error('Persisted credit DDL drift')
 await db.query(prior.ddl.replace(prior.body,()=>body))
 const actual=await definition(db,signature)
 if(actual.body!==body||JSON.stringify(actual.authority)!==JSON.stringify(prior.authority))throw Error('Persisted credit authority drift')
 const hashes=[hash(body),hash(prior.body)]
 if(managed&&(await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])).rows.length!==1)
   throw Error('Persisted credit birth manifest drift: '+signature)
 if(signature===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
   (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))
   throw Error('Persisted credit voice manifest drift')
}
const exists=async(db,signature)=>(await db.query('SELECT to_regprocedure($1) IS NOT NULL AS present',[signature])).rows[0].present
export async function upgradeSaraPersistedCreditRecognition(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if(await exists(db,statusSession))return verifySaraPersistedCreditRecognition(db)
 if(await exists(db,statusReply))throw Error('Partial persisted credit installation')
 const prior=await definition(db,active)
 const body=sessionBody(prior.body)
 const ddl=once(prior.ddl,prior.body,body).replace('FUNCTION '+identity+'.birth_active_context(','FUNCTION '+identity+'.sara_persisted_status_session(')
 if(!ddl.includes('FUNCTION '+identity+'.sara_persisted_status_session('))throw Error('Unexpected persisted session DDL')
 await db.query(ddl)
 await db.query(`CREATE FUNCTION ${identity}.sara_persisted_status_reply(s text,rev text,proof text,inbound uuid) RETURNS text
   LANGUAGE sql STABLE SET search_path=pg_catalog AS $body$${replyBody}$body$`)
 for(const signature of [statusSession,statusReply])await db.query(`REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,${roles.join(',')}`)
 // Keep native changes atomic and advance every existing owner manifest.
 for(const signature of new Set(edits.map(([name])=>name))){
   const original=await definition(db,signature),changes=edits.filter(([name])=>name===signature)
   const updated=changes.reduce((source,[,before,after])=>once(source,before,after),original.body)
   await replaceBody(db,signature,original,updated,changes[0][3])
 }
 return verifySaraPersistedCreditRecognition(db)
}
export async function verifySaraPersistedCreditRecognition(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const prior=await definition(db,active)
 for(const [signature,expected] of [[statusSession,sessionBody(prior.body)],[statusReply,replyBody]]){
   const actual=await definition(db,signature)
   const {rows:[acl]}=await db.query(`SELECT NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner)
      AND NOT EXISTS(SELECT FROM unnest($2::text[]) role WHERE has_function_privilege(role,p.oid,'EXECUTE')) AS private
      FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature,roles])
   if(actual.body!==expected||actual.authority.prosecdef||actual.authority.provolatile!=='s'||
      actual.authority.proconfig?.join(',')!=='search_path=pg_catalog'||!acl?.private)
     throw Error('Persisted credit helper authority drift: '+signature)
 }
 for(const [signature,before,after] of edits){
   const actual=await definition(db,signature)
   if(actual.body.includes(before)||actual.body.split(after).length!==2)throw Error('Persisted credit installation drift: '+signature)
 }
 const result=await db.query(`SELECT ${identity}.birth_credit_eligible('APROBADO',NULL,NULL) AS approved,
   NOT ${identity}.birth_credit_eligible('GENERADO',NULL,NULL) AND NOT ${identity}.birth_credit_eligible('ANULADO',NULL,NULL)
   AND NOT ${identity}.birth_credit_eligible('RECHAZADO',NULL,NULL) AND NOT ${identity}.birth_credit_eligible('OTRO',NULL,NULL) AS restricted`)
 if(Object.values(result.rows[0]??{}).some(value=>value!==true))throw Error('Unexpected persisted credit operational eligibility')
 return true
}
