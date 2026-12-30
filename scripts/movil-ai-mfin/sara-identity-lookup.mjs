import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')

// These are necessary, deliberately insufficient, conditions for the private
// normalizers. All exact identity, binding, duplicate and authorization checks
// remain authoritative. Index expressions reference only pg_catalog builtins.
const digits=(alias,column)=>`pg_catalog.regexp_replace(${alias}."${column}",'[^0-9]','','g')`
const tail=value=>`pg_catalog.right(${value},10)`
const phoneFilter=(alias,key)=>tail(digits(alias,'clienteTelefono'))+'='+tail(key)
const phone=(alias,key)=>{
  const exact=`${identity}.phone(${alias}."clienteTelefono")=${key}`
  return [exact,'('+phoneFilter(alias,key)+' AND '+exact+')']
}
const document=(alias,key)=>{
  const exact=`${identity}.document(${alias}."clienteDocumento",${alias}."clienteTipoDocumento")=${key}`
  return [exact,'('+digits(alias,'clienteDocumento')+'='+key+' AND '+exact+')']
}

// A predicate inside the original CASE is not indexable. Select a superset
// of IDs first, using the same exclusive branch order. Keep the original
// CASE as the exact check before the existing ORDER BY / LIMIT 101. In
// particular a phone conflict with a different document must stay visible.
const exactBranch=`CASE WHEN t.holder_year_session IS NOT NULL THEN c.id=t.holder_year_credit WHEN t.alternate_grant IS NOT NULL THEN c.id=t.alternate_credit
     ELSE ${identity}.phone(c."clienteTelefono")=t.contact_key END`
const candidates=[
  'FROM current_turn t JOIN public."Credito" c ON '+exactBranch,
  `FROM current_turn t JOIN LATERAL (
     SELECT t.holder_year_credit AS id WHERE t.holder_year_session IS NOT NULL
     UNION ALL SELECT t.alternate_credit WHERE t.holder_year_session IS NULL AND t.alternate_grant IS NOT NULL
     UNION ALL SELECT lookup.id FROM public."Credito" lookup
       WHERE t.holder_year_session IS NULL AND t.alternate_grant IS NULL
         AND ${phoneFilter('lookup','t.contact_key')}
     OFFSET 0
   ) lookup_ids ON true JOIN public."Credito" c ON c.id=lookup_ids.id AND ${exactBranch}`
]
const menu=key=>[phone('menu_credit',key),phone('other_menu_credit',key)]
const unique=document('x','doc.value')
const edits=[
  [identity+'.birth_active_context(text,text,text,uuid)',[unique]],
  [identity+'.birth_next(text,text,text,uuid)',[phone('x','a.contact_key')]],
  ['movil_collections_live.advance_birth_challenge(text,text,text,uuid)',[document('c','supplied_document')]],
  [identity+'.read_bundle(text,text,text,uuid,uuid)',[...menu('k.contact_key'),phone('primary_credit','t.contact_key'),candidates]],
  [native,[unique,...menu('b."contactId"'),phone('x','a.contact_key'),phone('conflict','a.contact_key')]],
]

// PostgreSQL flattens the nested routing layers. That replicates the entire
// document/turn lookup in each reference to action_kind or reply_text. Keep
// the first projection intact, including all its filters, and consume its
// columns in the outer layers. OFFSET 0 does not skip or cap any rows.
const endOfPolicy='AND o."leaseToken" IS NULL AND o."leaseUntil" IS NULL),false))))'
const baseProjection=') AS base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)) base('
const projectionEdit=body=>{
  const eol=body.includes(endOfPolicy+'\r\n')?'\r\n':'\n'
  return [[endOfPolicy+eol+baseProjection,endOfPolicy+eol+'OFFSET 0'+eol+baseProjection]]
}
function state(body,changes){
  const installed=changes.every(([before,after])=>{
    const rest=body.split(after)
    return rest.length===2&&rest.every(part=>!part.includes(before))
  })
  const original=changes.every(([before,after])=>!body.includes(after)&&body.split(before).length===2)
  if(original===installed)throw Error('Unexpected Sara lookup baseline')
  return installed?'installed':'original'
}
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,
    to_jsonb(p)-'prosrc' AS authority FROM pg_proc p WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing Sara lookup function')
  return rows[0]
}

// Run under the existing owner release lock after the indexes have been
// verified and the 60-day read and logout migrations have been validated.
export async function upgradeSaraIdentityLookup(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const plan=[]
  for(const [signature,changes] of edits){
    const prior=await definition(db,signature)
    if(signature===native&&(!prior.body.includes('verified_service AS MATERIALIZED')||!prior.body.includes('olvidar este whatsapp')))
      throw Error('Sara lookup requires verified logout')
    plan.push({signature,changes,prior,status:state(prior.body,changes)})
  }
  if(plan.some(item=>item.status!==plan[0].status))throw Error('Partial Sara lookup upgrade')
  const nativeBody=plan.find(item=>item.signature===native).prior.body
  const projection=projectionEdit(nativeBody)
  const projectionState=state(nativeBody,projection)
  if(plan[0].status==='original'&&projectionState!=='original')throw Error('Partial Sara projection upgrade')
  if(plan[0].status==='original'){
    for(const item of plan)await applyLookupEdit(db,item)
  }
  // Indexed releases also need this step. Read the new definition after the
  // index prefilters so every manifest comparison uses the current digest.
  if(projectionState==='original'){
    const prior=await definition(db,native)
    await applyLookupEdit(db,{signature:native,changes:projection,prior})
  }
  return verifySaraBirthyearAuth(db,{access:'active'})
}

async function applyLookupEdit(db,{signature,changes,prior}){
  const body=changes.reduce((sql,[before,after])=>sql.replace(before,()=>after),prior.body)
  if(state(body,changes)!=='installed'||prior.ddl.split(prior.body).length!==2)throw Error('Invalid Sara lookup patch')
  await db.query(prior.ddl.replace(prior.body,()=>body))
  const next=await definition(db,signature)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara lookup function authority changed')
  const hashes=[hash(next.body),hash(prior.body)]
  const result=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])
  if(result.rows.length!==1)throw Error('Sara lookup manifest mismatch')
  if(signature===native){
    if((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1)
      throw Error('Sara lookup voice manifest mismatch')
    if((await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
      throw Error('Sara lookup retry manifest mismatch')
  }
}
