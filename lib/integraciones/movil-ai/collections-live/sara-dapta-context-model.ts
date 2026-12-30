import vocabulary from './dapta-context-words.json'
import {createSaraDaptaTransport,saraDaptaCandidate,saraDaptaMaxCallCredits,saraDaptaMaxDailyCredits,saraDaptaSocialReply} from './sara-dapta-model'
import type {NativeRow,OwnerContext} from './executor'

export const saraDaptaContextCopies={
  receipt:'Si necesitas un recibo de pago, escríbeme «Quiero mi recibo» para revisar qué comprobantes están disponibles.',
  human:'¿Quieres hablar con un asesor? Escríbeme «Quiero hablar con un asesor» y te ayudo a continuar.',
  sales:'¡Con gusto! Cuéntame qué celular estás buscando para que podamos ayudarte.',
} as const

const allowedWords=new Set(vocabulary)
const approvedIntents=['greeting','unknown','payment-methods','credit-summary','payoff','extension','receipt','sales','human'] as const
type Intent=(typeof approvedIntents)[number]
type Message={role:'user'|'assistant';text:string}
type Proposal={intent:Intent;reply:string|null}
type Operation='dapta-context-admit'|'dapta-context-settle'
export type SaraDaptaContextStage='configured'|'configuration-disabled'|'configuration-unavailable'|'configuration-budget-invalid'|'provider-gate-conflict'|'candidate-queued'|'candidate-ineligible'|'admission-empty'|'admission-invalid'|'admission-failed'|'admitted'|'projection-invalid'|'provider-request'|'provider-unavailable'|'proposal-invalid'|'settled'|'settlement-declined'|'settlement-failed'
type Input={enabled:boolean;flowUrl:string|undefined;dailyCredits:number;query:(operation:Operation,sql:string,params:unknown[])=>Promise<unknown[]>;fetchImpl?:typeof fetch;timeoutMs?:number;report?:(stage:SaraDaptaContextStage)=>void}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))

// Only an already-eligible native public conversation can receive a language
// proposal. Known financial, authorization, device and sales turns continue
// through FINSER's existing authoritative routing instead.
export const saraDaptaContextCandidate=(row:NativeRow)=>
  (row.action_kind==='clarification'||row.action_kind==='greeting')&&saraDaptaCandidate(row)

function projectedMessages(value:unknown):Message[]|null{
  if(!Array.isArray(value)||value.length<1||value.length>6)return null
  const messages:Message[]=[]
  for(const item of value){
    if(!exact(item,['role','text'])||(item.role!=='user'&&item.role!=='assistant')||
      typeof item.text!=='string'||item.text.length<1||item.text.length>240||!/^([a-z]+)( [a-z]+)*$/.test(item.text)||
      !item.text.split(' ').every(word=>allowedWords.has(word)))return null
    messages.push({role:item.role,text:item.text})
  }
  const latest=messages.at(-1)
  if(latest?.role!=='user'||latest.text==='omitido'||latest.text==='dato omitido')return null
  return messages
}
function proposal(value:unknown):Proposal|null{
  if(!exact(value,['version','intent','reply'])||value.version!==1||typeof value.intent!=='string'||
    !approvedIntents.includes(value.intent as Intent))return null
  const intent=value.intent as Intent
  if(intent==='greeting'||intent==='unknown'){
    const kind=intent==='greeting'?'greeting':'clarification'
    if(!saraDaptaSocialReply(kind,value.reply))return null
    return {intent,reply:value.reply}
  }
  return value.reply===null?{intent,reply:null}:null
}

// The database projects the chronological context, seals its owner/inbound,
// charges the shared budget and checks the proposed intent before routing.
// This process never receives unprojected CRM text or emits a financial reply.
export function createSaraDaptaContextModel(input:Input){
  const {dailyCredits,query}=input
  const report=(stage:SaraDaptaContextStage)=>{try{input.report?.(stage)}catch{/* Diagnostics never block the worker. */}}
  if(!Number.isSafeInteger(dailyCredits)||dailyCredits<saraDaptaMaxCallCredits||dailyCredits>saraDaptaMaxDailyCredits||typeof query!=='function')return null
  const post=createSaraDaptaTransport(input)
  if(!post)return null
  return {
    async prepare(owner:OwnerContext,row:NativeRow):Promise<boolean>{
      if(!saraDaptaContextCandidate(row))return false
      const ownerArgs=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
      let reservation:string,messages:Message[]|null
      try{
        const result=await query('dapta-context-admit','SELECT * FROM movil_collections_live.sara_dapta_context_admit($1,$2,$3,$4::uuid,$5,$6::bigint)',
          [...ownerArgs,row.inbound_id,row.conversation_version,dailyCredits])
        if(result.length===0){report('admission-empty');return false}
        const admitted=result.length===1?result[0]:null
        if(!exact(admitted,['reservation_ref','messages'])||typeof admitted.reservation_ref!=='string'||!uuid.test(admitted.reservation_ref)){report('admission-invalid');return false}
        reservation=admitted.reservation_ref
        report('admitted')
        messages=projectedMessages(admitted.messages)
      }catch{report('admission-failed');return false}
      let proposed:Proposal|null=null
      if(messages){
        const payload=JSON.stringify({version:1,actor:'sara',messages})
        const body=JSON.stringify({payload})
        if(Buffer.byteLength(body,'utf8')<=2048){
          report('provider-request')
          const answer=await post(body)
          if(answer===null)report('provider-unavailable')
          else{
            proposed=proposal(answer)
            if(!proposed)report('proposal-invalid')
          }
        }else report('projection-invalid')
      }else report('projection-invalid')
      // Every admitted attempt is closed once, including malformed context,
      // timeouts and invalid provider responses. It is never automatically retried.
      try{
        const result=await query('dapta-context-settle','SELECT movil_collections_live.sara_dapta_context_settle($1,$2,$3,$4::uuid,$5,$6) AS chosen',
          [...ownerArgs,reservation,proposed?.intent??null,proposed?.reply??null])
        const settled=result.length===1&&exact(result[0],['chosen'])&&result[0].chosen===true
        report(settled?'settled':'settlement-declined')
        return settled
      }catch{report('settlement-failed');return false}
    }
  }
}
