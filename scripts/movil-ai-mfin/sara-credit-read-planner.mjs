import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {verifySaraLookupIndexes} from './sara-lookup-indexes.mjs'

const identity='movil_collections_identity'
const hash=value=>createHash('sha256').update(value).digest('hex')
const signatures=[
  // Unique signed inbound/conversation and one exact normalized contact.
  ['birth_inbound',['m.id=inbound','count(*) FILTER (WHERE x."contactId"=b."contactId")=1','WHERE own_binding."conversationId"=c.id']],
  // Direct branch or the single remembered document, never both.
  ['birth_document_context',['ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1','SELECT * FROM direct UNION ALL SELECT * FROM remembered WHERE NOT EXISTS(SELECT FROM direct)']],
  // Verified session projection ends with a single selection.
  ['birth_active_context',['ORDER BY session.created_at DESC LIMIT 1']],
  // Prioritized, exclusive branches over the bounded upstream projections.
  ['birth_next',['ORDER BY c.created_at DESC LIMIT 1','UNION ALL SELECT * FROM session WHERE NOT EXISTS(SELECT FROM existing)',
    'UNION ALL SELECT * FROM offer WHERE NOT EXISTS(SELECT FROM existing) AND NOT EXISTS(SELECT FROM session) AND NOT EXISTS(SELECT FROM next_prompt)',
    'UNION ALL SELECT * FROM no_context WHERE NOT EXISTS(SELECT FROM existing) AND NOT EXISTS(SELECT FROM session) AND NOT EXISTS(SELECT FROM next_prompt) AND NOT EXISTS(SELECT FROM offer)']],
].map(([name,anchors])=>({signature:identity+'.'+name+'(text,text,text,uuid)',anchors}))

async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,p.proowner::text AS owner,p.proacl::text AS acl,p.proconfig::text AS config,
    p.provolatile AS volatility,p.prosecdef AS definer,p.prorows AS estimate,p.procost AS cost,p.proretset AS retset,
    p.prorettype::text AS rettype,p.proargtypes::text AS args,p.proargnames::text AS argnames,l.lanname AS language
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[signature])
  if(rows.length!==1)throw Error('Missing Sara verified-read planner helper')
  return rows[0]
}

async function state(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  await verifySaraLookupIndexes(db)
  const result=[]
  for(const {signature,anchors} of signatures){
    const current=await definition(db,signature)
    if(!current.retset||current.definer||current.volatility!=='s'||current.language!=='sql'||
      current.config!=='{search_path=pg_catalog}'||current.cost!==100||![1,1000].includes(current.estimate)||
      anchors.some(anchor=>!current.body.includes(anchor)))
      throw Error('Unexpected verified-read planner helper: '+signature)
    result.push({signature,current})
  }
  if(result.some(item=>item.current.estimate!==result[0].current.estimate))throw Error('Partial verified-read planner upgrade')
  return result
}

// Under the existing owner release transaction, update only a truthful
// cardinality estimate. The SQL bodies, digest construction, exact holder and
// conversation checks, roles, grants and query timeout remain unchanged.
export async function upgradeSaraCreditReadPlanner(db){
  const before=await state(db)
  if(before[0].current.estimate===1)return true
  for(const {signature,current} of before){
    await db.query('ALTER FUNCTION '+signature+' ROWS 1')
    const actual=await definition(db,signature)
    if(JSON.stringify(actual)!==JSON.stringify({...current,estimate:1}))throw Error('Verified-read planner authority changed')
    const updated=await db.query(`UPDATE ${identity}.birth_manifest
      SET functions=jsonb_set(functions,ARRAY[$1,'authority','estimate'],to_jsonb(1::real),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$2
        AND functions#>>ARRAY[$1,'authority','estimate']='1000' RETURNING singleton`,[signature,hash(current.body)])
    if(updated.rows.length!==1)throw Error('Verified-read planner manifest mismatch')
  }
  return verifySaraCreditReadPlanner(db)
}

export async function verifySaraCreditReadPlanner(db){
  const after=await state(db)
  if(after.some(item=>item.current.estimate!==1))throw Error('Verified-read planner estimates not installed')
  return true
}
