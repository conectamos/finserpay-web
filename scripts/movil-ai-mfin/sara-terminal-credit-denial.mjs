import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {verifySaraConversationState,saraImageHandoffProjection,saraTerminalDenialProjection,saraLegacyCreditDenial,saraTerminalCreditDenial} from './sara-image-handoff.mjs'

const live='movil_collections_live',identity='movil_collections_identity'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const reserve=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const start=live+'.start_send(text,text,text,uuid,uuid)'
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const hash=value=>createHash('sha256').update(value).digest('hex')

// Translate only the final public clarification. Earlier SQL still uses
// the historical copy as a marker for matching delivered identity context.
const guard=(row,kind,digest,reply)=>`${row}.action_kind='balance' AND ${kind}='clarification' AND ${digest} IS NULL AND ${reply}=`
const reserveGuard=guard('row','expected_kind','expected_source_digest','expected_reply')
const startGuard=guard('current_row','t.action_kind','t.source_digest','o.text')
const edits=[
 [native,saraImageHandoffProjection,saraTerminalDenialProjection,1],
 [reserve,reserveGuard+quote(saraLegacyCreditDenial),reserveGuard+quote(saraTerminalCreditDenial),2],
 [start,startGuard+quote(saraLegacyCreditDenial),startGuard+quote(saraTerminalCreditDenial),2],
]

async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
 FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing Sara terminal credit denial function')
 return rows[0]
}
function count(body,marker){return body.split(marker).length-1}
async function definitions(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 await verifySaraConversationState(db)
 const context=await definition(db,identity+'.birth_document_context(text,text,text,uuid)')
 if(!context.body.includes(quote(saraLegacyCreditDenial))||!context.body.includes(quote(saraTerminalCreditDenial)))
   throw Error('Sara terminal denial identity continuity missing')
 const plan=[]
 for(const [signature,before,after,expected] of edits){
   const prior=await definition(db,signature)
   const original=count(prior.body,before)===expected&&count(prior.body,after)===0
   const current=count(prior.body,before)===0&&count(prior.body,after)===expected
   if(original===current||prior.ddl.split(prior.body).length!==2)throw Error('Unexpected Sara terminal denial function baseline')
   plan.push({signature,before,after,prior,original})
 }
 if(plan.some(item=>item.original!==plan[0].original))throw Error('Partial Sara terminal denial migration')
 return plan
}

export async function upgradeSaraTerminalCreditDenial(db){
 const plan=await definitions(db)
 if(!plan[0].original)return verifySaraTerminalCreditDenial(db)
 for(const {signature,before,after,prior} of plan){
   const body=prior.body.replaceAll(before,()=>after)
   await db.query(prior.ddl.replace(prior.body,()=>body))
   const next=await definition(db,signature)
   if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara terminal denial authority drift')
   const hashes=[hash(body),hash(prior.body)]
   if((await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])).rows.length!==1)
     throw Error('Sara terminal denial birth manifest drift')
   if(signature!==reserve){
     const column=signature===native?'native_sha':'guarded_sha'
     if((await db.query(`UPDATE movil_audio.manifest SET ${column}=$1 WHERE ${column}=$2 RETURNING ${column}`,hashes)).rows.length!==1||
        (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,signature])).rows.length!==1)
       throw Error('Sara terminal denial voice manifest drift')
   }
 }
 return verifySaraTerminalCreditDenial(db)
}

export async function verifySaraTerminalCreditDenial(db){
 const plan=await definitions(db)
 if(plan[0].original)throw Error('Sara terminal denial migration missing')
 return true
}
