import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const legacyStates="('ENTREGABLE','ENTREGADO','FINALIZADO','ACTIVO','AL_DIA','MORA','MORA_BLOQUEADO','ROBO_BLOQUEADO','PAGADO','PAZ_Y_SALVO')"
const enrolledStates=legacyStates.replace("('ENTREGABLE'","('INSCRITO','ENTREGABLE'")
const stateChanges=[
 {signature:identity+'.birth_credit_eligible(text,text,jsonb)',operand:'upper(trim(state))',managed:true},
 {signature:identity+'.read_bundle(text,text,text,uuid,uuid)',operand:'upper(trim(c.estado))',managed:true},
 {signature:identity+'.additional_whatsapp_events(integer,integer)',operand:'upper(trim(cr.estado))',managed:false},
].map(item=>({...item,before:`${item.operand} IN ${legacyStates}`,after:`${item.operand} IN ${enrolledStates}`}))
const numericMenuInput=`OR trim(a.text)~'^[0-9]{4}$' OR ${identity}.sara_document_text(a.text) IS NOT NULL`
// A successfully verified natural-language year must resume the same menu as
// a numeric year. Only admit the completed, exact current event and session to
// the existing verified_service projection, never an unverified text fragment.
const verifiedMenuInput=`OR (trim(a.text)~'^[0-9]{4}$' OR EXISTS(SELECT FROM ${identity}.birth_event menu_event
       JOIN ${identity}.birth_session menu_session ON menu_session.verified_inbound_id=menu_event.inbound_id
         AND menu_session.conversation_id=menu_event.conversation_id AND menu_session.scope_ref=menu_event.scope_ref
         AND menu_session.owner_revision=menu_event.owner_revision AND menu_session.proof_digest=menu_event.proof_digest
         AND menu_session.origin_key=menu_event.origin_key AND menu_session.document_key=menu_event.document_key
         AND menu_session.challenge_ref=menu_event.challenge_ref
       WHERE menu_event.inbound_id=inbound AND menu_event.conversation_id=a.conversation_id AND menu_event.scope_ref=s
         AND menu_event.owner_revision=rev AND menu_event.proof_digest=proof AND menu_event.origin_key=a.origin_key
         AND menu_event.action='verified' AND menu_session.expires_at>clock_timestamp())) OR ${identity}.sara_document_text(a.text) IS NOT NULL`
const changes=[...stateChanges,{signature:native,managed:true,before:numericMenuInput,after:verifiedMenuInput}]
const hash=value=>createHash('sha256').update(value).digest('hex')

async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
   FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing enrolled-credit function: '+signature)
 return rows[0]
}
function count(body,marker){return body.split(marker).length-1}
async function plan(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 const entries=[]
 for(const item of changes){
  const prior=await definition(db,item.signature),{before,after}=item
  const original=count(prior.body,before)===1&&count(prior.body,after)===0
  const approvedAfter=item.signature===native?after:after.replace("'PAZ_Y_SALVO')","'PAZ_Y_SALVO','APROBADO')")
  const current=count(prior.body,before)===0&&(count(prior.body,after)===1||approvedAfter!==after&&count(prior.body,approvedAfter)===1)
  if(original===current||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected enrolled-credit eligibility baseline: '+item.signature)
  entries.push({...item,prior,before,after,original})
 }
 if(entries.some(item=>item.original!==entries[0].original))throw Error('Partial enrolled-credit eligibility migration')
 return entries
}

// INSCRITO is an official Equality enrollment status returned for a persisted
// operational credit. It is distinct from a GENERADO credit. Keep the existing
// historical-import marker, holder checks, digest and topic restrictions intact.
export async function upgradeSaraEnrolledCreditEligibility(db){
 const entries=await plan(db)
 if(!entries[0].original)return verifySaraEnrolledCreditEligibility(db)
 for(const {signature,prior,before,after,managed} of entries){
  const body=prior.body.replace(before,()=>after)
  await db.query(prior.ddl.replace(prior.body,()=>body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Enrolled-credit authority drift')
  if(managed){
   const {rows}=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(body),hash(prior.body)])
   if(rows.length!==1)throw Error('Enrolled-credit birth manifest drift: '+signature)
  }
  if(signature===native){
   const hashes=[hash(body),hash(prior.body)]
   if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
      (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE function_sha=$2 AND signature=$3 RETURNING signature',[...hashes,native])).rows.length!==1)
     throw Error('Verified-menu native manifest drift')
  }
 }
 return verifySaraEnrolledCreditEligibility(db)
}

export async function verifySaraEnrolledCreditEligibility(db){
 const entries=await plan(db)
 if(entries[0].original)throw Error('Enrolled-credit eligibility migration missing')
 const {rows:[row]}=await db.query(`SELECT
   ${identity}.birth_credit_eligible(' inscrito ',NULL,NULL) AS enrolled,
   ${identity}.birth_credit_eligible('ACTIVO',NULL,NULL) AS active,
   NOT ${identity}.birth_credit_eligible('GENERADO',NULL,NULL) AS generated,
   ${identity}.birth_credit_eligible('GENERADO','IMPORTACION_MASIVA','{"origen":{"tipo":"IMPORTACION_MASIVA"}}'::jsonb) AS historical,
   NOT ${identity}.birth_credit_eligible('ANULADO',NULL,NULL) AND NOT ${identity}.birth_credit_eligible('RECHAZADO',NULL,NULL) AS excluded`)
 if(!row||Object.values(row).some(value=>value!==true))throw Error('Enrolled-credit eligibility verification failed')
 return true
}
