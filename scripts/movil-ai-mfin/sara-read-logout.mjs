import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const remembered=identity+'.birth_document_context(text,text,text,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const quote=value=>"'"+value.replaceAll("'","''")+"'"
export const saraReadLogoutCopy='Listo, cerramos la consulta en este chat. Cuando quieras volver a revisar tu crédito, escríbeme y te ayudo.'

// A logout is an exact, signed inbound signal of this particular canonical
// WhatsApp conversation. It ends the temporary read session and its remembered
// document; it never alters the credit's permanent phone or authorized grants.
const logout=raw=>`translate(lower(trim(${raw})),'ó','o') IN ('cerrar sesion','olvidar este whatsapp')`
const logoutSignal=row=>`(${logout(row+'.text')} AND ${row}."metaPhoneNumberId"=a.phone_number_id
     AND ${row}."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND ${row}."externalId"='meta:'||${row}."metaWamid"
     AND (${row}.attachment IS NULL OR ${row}.attachment='null'::jsonb))`
const sessionBefore=`AND other."sentAt" BETWEEN source."sentAt" AND a.sent_at AND ((${identity}.sara_document_text(other.text) IS NOT NULL AND ${identity}.sara_document_text(other.text)<>doc.value) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula')))`
const memoryBefore=`AND m."sentAt" BETWEEN d.document_at AND a.sent_at AND ((${identity}.sara_document_text(m.text) IS NOT NULL AND ${identity}.sara_document_text(m.text)<>d.document) OR lower(trim(m.text)) IN ('cambiar cédula','cambiar cedula')))`
const sessionChange={before:sessionBefore,after:sessionBefore.slice(0,-2)+` OR ${logoutSignal('other')}))`}
const memoryChange={before:memoryBefore,after:memoryBefore.slice(0,-2)+` OR ${logoutSignal('m')}))`}
const requestBefore=`OR trim(a.text)~'^[0-9]{4}$' OR ${identity}.sara_document_text(a.text) IS NOT NULL)`
const requestChange={before:requestBefore,after:requestBefore.slice(0,-1)+` OR ${logout('a.text')})`}
const decisionBefore=`SELECT CASE
      WHEN EXISTS(SELECT FROM verified_service WHERE topic='menu')`
const decisionChange={before:decisionBefore,after:`SELECT CASE
      WHEN ${logout('a.text')} THEN ${quote(saraReadLogoutCopy)}
      WHEN EXISTS(SELECT FROM verified_service WHERE topic='menu')`}
const edits=[
  [active,[sessionChange]],
  [remembered,[memoryChange]],
  // Change the already installed inner menu, preserving the exact outer
  // verification-followup wrapper used by its own idempotent verifier.
  [native,[sessionChange,requestChange,decisionChange]],
]

function occurrences(body,part){return body.split(part).length-1}
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,p.proconfig::text AS config,
    p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames
    FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing Sara read logout definition')
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}
function mode(body,changes){
  const old=changes.every(({before,after})=>occurrences(body,before)===1&&occurrences(body,after)===0)
  const next=changes.every(({before,after})=>occurrences(body,before)===0&&occurrences(body,after)===1)
  if(old===next)throw Error('Unexpected Sara read logout definition')
  return old?'old':'new'
}
async function patch(db,signature,prior,changes){
  if(mode(prior.body,changes)!=='old'||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara read logout baseline')
  const body=changes.reduce((value,{before,after})=>value.replace(before,()=>after),prior.body)
  if(mode(body,changes)!=='new')throw Error('Sara read logout transformation is incomplete')
  await db.query(prior.ddl.replace(prior.body,()=>body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara read logout changed function authority')
  return [hash(next.body),hash(prior.body)]
}

export async function upgradeSaraReadLogout(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const current=[]
  for(const [signature,changes] of edits){
    const prior=await definition(db,signature)
    if(signature===native&&(!prior.body.startsWith('SELECT verification_base.inbound_id,')||!prior.body.includes('verified_service AS MATERIALIZED')||!prior.body.includes('confirmed_menu')))
      throw Error('Sara logout requires the verified conversation menu')
    current.push({signature,changes,prior,state:mode(prior.body,changes)})
  }
  if(!current.every(item=>item.state===current[0].state))throw Error('Partial Sara read logout upgrade')
  if(current[0].state==='new')return true
  for(const {signature,changes,prior} of current){
    const hashes=await patch(db,signature,prior,changes)
    const manifest=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])
    if(manifest.rows.length!==1)throw Error('Sara read logout manifest mismatch')
    if(signature===native){
      if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)
        throw Error('Sara read logout voice manifest mismatch')
      if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
        throw Error('Sara read logout retry manifest mismatch')
    }
  }
  return verifySaraBirthyearAuth(db,{access:'active'})
}
