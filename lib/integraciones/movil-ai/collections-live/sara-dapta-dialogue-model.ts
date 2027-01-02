import vocabulary from './dapta-context-words.json'
import socialVocabulary from './dapta-social-words.json'
import dialogueVocabulary from './dapta-dialogue-words.json'
import {saraBirthyearCopies,saraImageHandoff,isSaraPersistedCreditStatusCopy,saraPayInstallmentNativeMarker,saraReportedPaymentNativeMarker,saraReportedPaymentCopy} from './public-copy'
import {createSaraDaptaDialogueTransport,saraDaptaMaxCallCredits,saraDaptaMaxDailyCredits} from './sara-dapta-model'
import type {NativeRow,OwnerContext} from './executor'
import type {SaraDaptaContextStage} from './sara-dapta-context-model'

const actions=['greeting','thanks','clarification','request-document','payment-help','balance','document','handoff'] as const
const firstActions=[...actions,'sales'] as const
const stages=['social','thanks','general','identity','payment-methods','credit-support','review','document',
  'device-support','payoff','extension','receipt','payment-history','payment-status','credit-summary'] as const
const intents=['greeting','unknown','payment-methods','credit-summary','payoff','extension','receipt','sales','human',
  'thanks','device-support','identity','payment-history','payment-status'] as const
const firstIntents=[...intents,'next-payment','installment-count','pay-installment','credit-status','credit-list','financing-cost','hypothetical-payment','paz-y-salvo'] as const
type Action=(typeof firstActions)[number]
type Stage=(typeof stages)[number]
type Intent=(typeof firstIntents)[number]
type Message={role:'user'|'assistant';text:string}
type NativeProjection={action:Action;stage:Stage}
type Proposal={intent:Intent;lead:string|null;closing:string|null}
type DialogueOperation='dapta-dialogue-admit'|'dapta-dialogue-settle'
export type SaraDaptaDialogueStage=`dialogue-${SaraDaptaContextStage}`|'dialogue-first-configured'
type Input={enabled:boolean;flowUrl:string|undefined;dailyCredits:number;protocolVersion?:2|3;
  query:(operation:DialogueOperation,sql:string,params:unknown[])=>Promise<unknown[]>;
  fetchImpl?:typeof fetch;timeoutMs?:number;report?:(stage:SaraDaptaDialogueStage)=>void}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const allowedWords=new Set(vocabulary)
const neutralWords=new Set([...socialVocabulary,...dialogueVocabulary.neutral])
const riskyWords=new Set(dialogueVocabulary.riskyWhenTopic)
const topics:Record<string,string[]>=dialogueVocabulary.topic
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
const enumValue=<T extends string>(values:readonly T[],value:unknown):value is T=>typeof value==='string'&&values.some(item=>item===value)

/** Cover every eligible Sara action before protected data is expanded in the
 * worker. Native candidate discovery remains the sole authority for a turn. */
export const saraDaptaDialogueCandidate=(row:NativeRow,protocolVersion:2|3=2)=>uuid.test(row.inbound_id)&&
  Number.isSafeInteger(row.conversation_version)&&row.conversation_version>0&&enumValue(protocolVersion===3?firstActions:actions,row.action_kind)&&
  row.reply_text!==saraReportedPaymentNativeMarker&&row.reply_text!==saraReportedPaymentCopy&&
  !(row.action_kind==='handoff'&&row.reply_text===saraImageHandoff)&&
  !(row.action_kind==='balance'&&row.reply_text===saraPayInstallmentNativeMarker)&&
  !(row.action_kind==='clarification'&&(saraBirthyearCopies.includes(row.reply_text)||isSaraPersistedCreditStatusCopy(row.reply_text)))

function projectedMessages(value:unknown):Message[]|null{
  if(!Array.isArray(value)||value.length<1||value.length>10)return null
  const messages:Message[]=[]
  for(const item of value){
    if(!exact(item,['role','text'])||(item.role!=='user'&&item.role!=='assistant')||
      typeof item.text!=='string'||item.text.length<1||item.text.length>240||!/^([a-z]+)( [a-z]+)*$/.test(item.text)||
      !(item.role==='user'&&item.text==='imagen recibida')&&!item.text.split(' ').every(word=>allowedWords.has(word)))return null
    messages.push({role:item.role,text:item.text})
  }
  return messages.at(-1)?.role==='user'&&Buffer.byteLength(JSON.stringify(messages),'utf8')<=1500?messages:null
}
function nativeProjection(value:unknown,version:2|3):NativeProjection|null{
  return exact(value,['action','stage'])&&enumValue(version===3?firstActions:actions,value.action)&&enumValue(stages,value.stage)
    ? {action:value.action,stage:value.stage}:null
}
const markerOnly=(value:string)=>value==='omitido'||value==='dato omitido'
function usefulContext(messages:Message[],native:NativeProjection,version:2|3){
  const latest=messages.at(-1)
  if(!latest||latest.role!=='user')return false
  if(!markerOnly(latest.text))return true
  return (version===3||!['social','thanks','general'].includes(native.stage))&&messages.slice(0,-1).some(message=>!markerOnly(message.text))
}
function safeStyle(value:unknown,max:number,native:NativeProjection,neutralOnly=false):value is string|null{
  if(value===null)return true
  if(typeof value!=='string'||value.length<2||value.length>max||value!==value.trim()||value!==value.normalize('NFC')||
    !/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(value))return false
  const words=value.toLowerCase().match(/[a-záéíóúüñ]+/g)
  if(!words?.length)return false
  const topic=new Set(neutralOnly?[]:topics[native.stage]??[])
  const usesTopic=words.some(word=>!neutralWords.has(word))
  const publicSocial=native.stage==='social'||native.stage==='thanks'||native.stage==='general'
  return words.every(word=>neutralWords.has(word)||topic.has(word))&&
    (!(usesTopic||!publicSocial)||!words.some(word=>riskyWords.has(word)))&&(!usesTopic||!/[¿?]/.test(value))
}
const chosenStage:Record<Intent,Stage>={
  greeting:'social',thanks:'thanks',unknown:'general',identity:'identity',human:'review',sales:'general',
  'payment-methods':'payment-methods','pay-installment':'payment-methods','credit-summary':'credit-summary',
  'next-payment':'credit-summary','installment-count':'credit-summary','credit-status':'credit-summary','credit-list':'credit-summary',
  'financing-cost':'credit-summary','hypothetical-payment':'credit-summary',payoff:'payoff',extension:'extension',
  receipt:'receipt','paz-y-salvo':'receipt','device-support':'device-support','payment-history':'payment-history','payment-status':'payment-status',
}
function proposal(value:unknown,native:NativeProjection,version:2|3):{value:Proposal;invalidStyle:boolean}|null{
  if(!exact(value,['version','intent','lead','closing'])||(value.version!==2&&(version!==3||value.version!==3))||
    !enumValue(value.version===3?firstIntents:intents,value.intent)||
    (value.lead!==null&&typeof value.lead!=='string')||(value.closing!==null&&typeof value.closing!=='string'))return null
  // In V3 the native stage is a hint to Dapta. Validate any returned words
  // against the selected family; the database independently validates it.
  const presentation=version===3?{...native,stage:chosenStage[value.intent]}:native
  const lead=safeStyle(value.lead,160,presentation),closing=safeStyle(value.closing,80,presentation,true)
  // Discard prose that adds unsupported requirements even when the provider
  // correctly understood the customer's intent. Keep the native next step.
  return {value:{intent:value.intent,lead:lead?value.lead as string|null:null,closing:closing?value.closing as string|null:null},invalidStyle:!lead||!closing}
}

/** The database admits a signed inbound, projects finite public vocabulary
 * and fixes a native action before any provider request. Never pass raw row
 * text, identities, account details, credentials or operational results.
 * Dapta cannot perform an action; the database seals a bounded style plan. */
export function createSaraDaptaDialogueModel(input:Input){
  const {dailyCredits,query}=input
  const version=input.protocolVersion??2
  const report=(stage:SaraDaptaContextStage)=>{try{input.report?.(`dialogue-${stage}`)}catch{/* Diagnostics cannot block dispatch. */}}
  if(!Number.isSafeInteger(dailyCredits)||dailyCredits<saraDaptaMaxCallCredits||dailyCredits>saraDaptaMaxDailyCredits||typeof query!=='function')return null
  const post=createSaraDaptaDialogueTransport(input)
  if(!post)return null
  return {
    async prepare(owner:OwnerContext,row:NativeRow):Promise<boolean>{
      if(!saraDaptaDialogueCandidate(row,version))return false
      const ownerArgs=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
      let reservation:string,messages:Message[]|null,native:NativeProjection|null
      try{
        const result=await query('dapta-dialogue-admit','SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4::uuid,$5,$6::bigint)',
          [...ownerArgs,row.inbound_id,row.conversation_version,dailyCredits])
        if(result.length===0){report('admission-empty');return false}
        const admitted=result.length===1?result[0]:null
        if(!exact(admitted,['reservation_ref','messages','native'])||typeof admitted.reservation_ref!=='string'||!uuid.test(admitted.reservation_ref)){
          report('admission-invalid');return false
        }
        reservation=admitted.reservation_ref
        report('admitted')
        messages=projectedMessages(admitted.messages)
        native=nativeProjection(admitted.native,version)
      }catch{report('admission-failed');return false}
      let proposed:Proposal|null=null
      if(messages&&native&&native.action===row.action_kind&&usefulContext(messages,native,version)){
        const body=JSON.stringify({payload:JSON.stringify({version,actor:'sara',messages,native})})
        if(Buffer.byteLength(body,'utf8')<=2048){
          report('provider-request')
          const answer=await post(body)
          if(answer===null)report('provider-unavailable')
          else{
            const parsed=proposal(answer,native,version)
            proposed=parsed?.value??null
            if(!parsed||parsed.invalidStyle)report('proposal-invalid')
          }
        }else report('projection-invalid')
      }else report('projection-invalid')
      // Resolve the one durable attempt, including failed or rejected output.
      // No legacy provider request is made for an admitted v2 turn.
      try{
        const result=await query('dapta-dialogue-settle','SELECT movil_collections_live.sara_dapta_dialogue_settle($1,$2,$3,$4::uuid,$5,$6,$7) AS chosen',
          [...ownerArgs,reservation,proposed?.intent??null,proposed?.lead??null,proposed?.closing??null])
        const settled=result.length===1&&exact(result[0],['chosen'])&&result[0].chosen===true
        report(settled?'settled':'settlement-declined')
        return settled
      }catch{report('settlement-failed');return false}
    }
  }
}
