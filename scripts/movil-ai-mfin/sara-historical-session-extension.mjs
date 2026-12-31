import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const identity='movil_collections_identity'
const active=identity+'.birth_active_context(text,text,text,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')

const formerState=`AND upper(trim(credit.estado))<>'GENERADO'`
// The existing identity helper admits GENERADO only with the two server-side
// IMPORTACION_MASIVA markers. Keep the full session, deadline and parent guards.
const importedState=`AND (upper(trim(credit.estado))<>'GENERADO' OR ${identity}.birth_credit_eligible(credit.estado,credit."equalityService",credit."contratoSnapshot"))`
const historyPredicate=`SELECT FROM identity_ok t WHERE t.intent='balance'
       AND NOT movil_collections_live.device_state_question(t.request_text)
       AND NOT movil_collections_live.natural_extension_request(t.request_text)
       AND NOT (coalesce(t.request_text,'') ~* '^[[:space:]]*(confirmo (la )?pr[oó]rroga|confirmar pr[oó]rroga|pr[oó]rroga [12] d[ií]as?)([[:space:]]|$)')
       AND movil_collections_live.account_question_topic(t.request_text) IS NOT NULL`

// An imported-credit operation requires the verified, exact single-credit
// 60-day holder session and its native extension authorization. Primary and
// separately registered additional contacts retain their historical read scope.
const historicalOperation=`t.intent='balance' AND t.action_kind='balance' AND t.alternate_grant IS NULL
          AND t.holder_year_session IS NOT NULL AND t.holder_year_extension AND t.holder_year_credit=c.id`
const expanded=`${historyPredicate} OR (${historicalOperation})`
const marker=`|| CASE WHEN (SELECT count(*) FROM selected_credits)=1 AND EXISTS(SELECT FROM selected_credits c
   WHERE upper(trim(c.estado))='GENERADO' AND c.historical_import AND ${historicalOperation})
   THEN jsonb_build_object('historicalExtension',true) ELSE '{}'::jsonb END`
const final='ELSE NULL END FROM identity_ok t'

function once(value,before,after){
  if(value.split(before).length!==2)throw Error('Unexpected Sara historical extension baseline')
  return value.replace(before,()=>after)
}
async function definition(db,signature){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
    p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.proretset AS retset,p.prorettype::text AS rettype,
    p.proargtypes::text AS args,p.proargnames::text AS argnames,p.procost AS cost,p.prorows AS estimate
    FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
  if(rows.length!==1)throw Error('Missing Sara historical extension function')
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}
async function state(db){
  const session=await definition(db,active),read=await definition(db,bundle)
  const changed=session.body.split(importedState).length===2&&read.body.split(expanded).length===2&&read.body.split(marker).length===2
  const baseline=session.body.split(formerState).length===2&&read.body.split(historyPredicate).length===2&&!read.body.includes(marker)
  if(changed&&!baseline)return {session,read,changed:true}
  if(baseline&&!changed)return {session,read,changed:false}
  throw Error('Partial Sara historical extension upgrade: '+[session.body.split(formerState).length-1,session.body.split(importedState).length-1,
    read.body.split(historyPredicate).length-1,read.body.split(expanded).length-1,read.body.split(marker).length-1].join('/'))
}
export async function verifySaraHistoricalSessionExtension(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  if(!(await state(db)).changed)throw Error('Sara historical extension missing')
  return true
}
export async function upgradeSaraHistoricalSessionExtension(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const {session,read,changed}=await state(db)
  if(changed)return true
  for(const [signature,prior,body] of [[active,session,once(session.body,formerState,importedState)],
    [bundle,read,once(once(read.body,historyPredicate,expanded),final,marker+'\n '+final)]]){
    await db.query(once(prior.ddl,prior.body,body))
    const next=await definition(db,signature)
    if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara historical extension authority changed')
    const updated=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
      WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,hash(body),hash(prior.body)])
    if(updated.rows.length!==1)throw Error('Sara historical extension manifest drift')
  }
  return verifySaraHistoricalSessionExtension(db)
}
