import {createHash,createHmac,timingSafeEqual,X509Certificate} from 'node:crypto'
import type {PoolConfig} from 'pg'
import {createCollectionsLiveExecutor,type OwnerContext,type Claim,type PublicDecision,type Provider,type LiveSource,type NativeRow,type ResidentObservationOutcome} from './executor'
import {createNativeHolderCreditSource} from './credit-context-native'
import {collectionsAccountSummary,collectionsUnavailableCertificateReply} from './account-summary'
import {paymentProofSummary,readTypedPaymentClaim,type PaymentOcr} from './payment-proof'
import {saraTerminalCreditDenial,saraBirthyearCopies,saraBirthyearOffer,saraBirthyearPrompt,saraBirthyearRetry,saraBirthyearBlocked,saraVerifiedServiceCopies,saraReadDelayed,saraReadSessionPrompt,saraReadSessionRetry,saraReportedPaymentCopy,saraReportedPaymentNativeMarker,isRetiredSaraImageCopy} from './public-copy'
import {createResidentHealth,type ResidentHealthSnapshot} from './resident-health'
import {disabledResidentRecovery,type ResidentRecoverySnapshot} from './resident-recovery'
import {createRecoverableCollectionsPool} from './resident-pool'
import {residentRoleQuery as roleQuery} from '../../../../scripts/movil-ai-mfin/collections-resident-boundary.mjs'
import {createNativeCollectionsDocumentSource,type DocumentSource} from './document-source'
import {createCollectionsControlRuntime} from './control'
import {createScopedVoiceStore,createVoiceTranscriptionRunner} from './voice-transcription-runner'
import {createPrivateVoiceTranscriber} from './voice-transcription-http'
import {createSaraEconomicModel} from './sara-economic-model'
import {createSaraDaptaModel,saraDaptaCandidate,saraDaptaMaxCallCredits,saraDaptaMaxDailyCredits} from './sara-dapta-model'
import {createSaraDaptaContextModel,saraDaptaContextCandidate,type SaraDaptaContextStage} from './sara-dapta-context-model'
import {createSaraDaptaDialogueModel,saraDaptaDialogueCandidate,type SaraDaptaDialogueStage} from './sara-dapta-dialogue-model'
import saraEconomicCatalog from './sara-economic-copy.json'
import {FINSER_WELCOME_PERMISSION_TEMPLATE,FINSER_WELCOME_PLAN_V2_TEMPLATE,FINSER_WELCOME_CONECTAMOS_TEMPLATE,isGeneralWelcomeTemplate,isWelcomePlanSummaryTemplate,selectedWelcomePlanTemplate} from '@/lib/whatsapp-automation-meta-config'

export const livePath='/api/mfin/collections/live'
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const role='movil_collections_live_worker'
const requestDomain='finser-collections-live-request-v1'
const responseDomain='finser-collections-live-response-v1'
const ref=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(v)
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const digest=(body:Uint8Array)=>createHash('sha256').update(body).digest('hex')
const exact=(value:unknown,fields:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k))
const unavailable=()=>Error('Live collections unavailable.')
type Key={id:string;secret:Buffer}
type Common={version:1;requestRef:string;issuedAt:string;owner:OwnerContext}
type RequestBody=Common & ({operation:'observe'|'readiness'|'service-status'|'settlement-readiness'|'resident-health'}|{operation:'dispatch';claim:Claim;decision:PublicDecision}|{operation:'receipt';claim:Claim})
function parseRequest(value:unknown):RequestBody|null{
  if(!value||typeof value!=='object'||!('operation' in value))return null
  const operation=value.operation
  if(operation!=='observe'&&operation!=='dispatch'&&operation!=='receipt'&&operation!=='readiness'&&operation!=='service-status'&&operation!=='settlement-readiness'&&operation!=='resident-health')return null
  const fields=['version','requestRef','issuedAt','owner','operation']
  const required=operation==='dispatch'?[...fields,'claim','decision']:operation==='receipt'?[...fields,'claim']:fields
  const row=value as Record<string,unknown>
  if(!exact(row,required)||row.version!==1||!ref(row.requestRef)||!utc(row.issuedAt)||!exact(row.owner,['scopeRef','ownerRevision','proofDigest'])||!ref(row.owner.scopeRef)||!ref(row.owner.ownerRevision)||!hex(row.owner.proofDigest))return null
  if((operation==='dispatch'||operation==='receipt')&&(!row.claim||typeof row.claim!=='object'||Array.isArray(row.claim)))return null
  if(operation==='dispatch'&&(!row.decision||typeof row.decision!=='object'||Array.isArray(row.decision)))return null
  return row as RequestBody
}
function secret(value:string|undefined){
  if(!hex(value)||/^0+$/.test(value))throw unavailable()
  return Buffer.from(value,'hex')
}
function key(env:NodeJS.ProcessEnv,name:string):Key{
  const id=env[prefix+name+'_KEY_ID']??''
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(id))throw unavailable()
  return{id,secret:secret(env[prefix+name+'_KEY_HEX'])}
}
function readConfig(env:NodeJS.ProcessEnv,now:Date){
  const scopeRef=env[prefix+'SCOPE_REF']??'',requestKey=key(env,'REQUEST'),responseKey=key(env,'RESPONSE'),referenceKey=secret(env[prefix+'REFERENCE_KEY_HEX'])
  if(!ref(scopeRef)||requestKey.id===responseKey.id||timingSafeEqual(requestKey.secret,responseKey.secret)||timingSafeEqual(requestKey.secret,referenceKey)||timingSafeEqual(responseKey.secret,referenceKey)||
    env[prefix+'PG_ROLE']!==role||!(env[prefix+'PUBLIC_ONLY']==='true'||env[prefix+'PUBLIC_ONLY']==='false'&&env[prefix+'FINANCIAL_ENABLED']==='true')||env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848')throw unavailable()
  const url=new URL(env[prefix+'DATABASE_URL']??'')
  if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==role||!/^[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(url.password))||
    !/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.hash||url.search)throw unavailable()
  const pem=env[prefix+'PG_CA_PEM']??'',fingerprint=(env[prefix+'PG_CA_SHA256']??'').replaceAll(':','').toLowerCase()
  if(!hex(fingerprint)||pem.length>65_536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw unavailable()
  const ca=new X509Certificate(pem)
  if(!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||ca.fingerprint256.replaceAll(':','').toLowerCase()!==fingerprint||
     now.getTime()<Date.parse(ca.validFrom)||now.getTime()>=Date.parse(ca.validTo))throw unavailable()
  const database:PoolConfig={connectionString:url.toString(),ssl:{rejectUnauthorized:true,ca:ca.toString()},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,statement_timeout:8_000}
  return{scopeRef,requestKey,responseKey,referenceKey,database}
}
function authenticate(input:{body:Uint8Array;headers:Headers},key:Key,now:Date):RequestBody|null{
  const timestamp=input.headers.get('x-mfin-collections-timestamp'),nonce=input.headers.get('x-mfin-collections-nonce'),given=input.headers.get('x-mfin-collections-signature')
  if(input.headers.get('content-type')!=='application/json'||input.headers.get('x-mfin-collections-key-id')!==key.id||!utc(timestamp)||Math.abs(now.getTime()-Date.parse(timestamp))>120_000||
    !nonce||!/^[a-f0-9]{32}$/.test(nonce)||!hex(given)||input.body.length===0||input.body.length>16384)return null
  const expected=createHmac('sha256',key.secret).update([requestDomain,'POST',livePath,key.id,timestamp,nonce,digest(input.body)].join('\n')).digest('hex')
  if(!timingSafeEqual(Buffer.from(given,'hex'),Buffer.from(expected,'hex')))return null
  try{const request=parseRequest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input.body)))
    return request&&request.issuedAt<=timestamp&&Math.abs(now.getTime()-Date.parse(request.issuedAt))<=120_000?request:null}catch{return null}
}
function signedResponse(body:Uint8Array,request:RequestBody,result:unknown,key:Key,now:Date){
  const envelope={version:1,requestRef:request.requestRef,scopeRef:request.owner.scopeRef,requestDigest:digest(body),issuedAt:now.toISOString(),result}
  const encoded=Buffer.from(JSON.stringify(envelope),'utf8')
  const signature=createHmac('sha256',key.secret).update([responseDomain,key.id,digest(encoded)].join('\n')).digest('hex')
  return new Response(encoded,{headers:{'content-type':'application/json','cache-control':'no-store','x-mfin-collections-response-key-id':key.id,'x-mfin-collections-response-signature':signature}})
}
type Client={query(sql:string,params?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean):void}
type DriverPool={connect():Promise<Client>}
type PoolFactory=(config:PoolConfig)=>DriverPool
const defaultPool:PoolFactory=config=>createRecoverableCollectionsPool(config) as unknown as DriverPool
type ServiceState={mode:string;owner_revision:string;proof_digest:string;heartbeat_at:Date|string|null;conflict:boolean}
type ServiceCounts={observed_turns:number;accepted:number;delivered:number;read:number;failed:number;ambiguous:number;human_queued:number}
type HolderSource=NonNullable<ReturnType<typeof createNativeHolderCreditSource>>
async function extension(owner:OwnerContext,id:string,commit:boolean,holder:HolderSource,verified:Extract<Awaited<ReturnType<HolderSource['read']>>,{status:'ready'}>,onCommitted?:()=>void){
 const session=holder.extensionSessionFor(verified)
 if((verified.contactAccess==='session')!==(session!==undefined))throw unavailable()
 const {saraExtensionTurn}=await import('@/lib/atencion-financial-storage')
 const {default:prisma}=await import('@/lib/prisma')
 return saraExtensionTurn(prisma as unknown as import('@/lib/atencion-storage').AttentionDatabase,owner,id,commit,undefined,undefined,session,onCommitted)
}
type ResidentFinancialCycle={
  extensionScanUnavailable:boolean
  extensionCommitHeld:Set<string>
  failedReads:Set<string>
  initialReadOnly:Map<string,{reply:string;sourceDigest:string}>
}
type PendingObservation={pendingCount:number;oldestPendingAt:number|null}
const oldest=(left:number|null,right:number|null)=>left===null?right:right===null?left:Math.min(left,right)
type NativeOperation='extension-observe'|'observe'|'reserve'|'attach-document'|'start'|'finish'|'receipt'|'admit'|'service-state'|'service-counts'|'voice-discover'|'voice-store'|'model-admit'|'model-settle'|'dapta-admit'|'dapta-settle'|'dapta-context-admit'|'dapta-context-settle'|'dapta-dialogue-admit'|'dapta-dialogue-settle'|'dapta-dialogue-presentation'|'birthyear-advance'|'identity'
type NativeQueryStage='connect'|'role'|'role-rejected'|'transaction'|'statement'|'rollback'
const approvedSqlStates=['57014','55P03','40P01','40001','42501','42P01','42883','25P02','25006','08001','08003','08006','53300','57P01'] as const
type NativeSqlState=typeof approvedSqlStates[number]|'unknown'
function sanitizedSqlState(error:unknown):NativeSqlState{
  const code=error&&typeof error==='object'&&'code' in error?error.code:undefined
  return approvedSqlStates.find(state=>state===code)??'unknown'
}
function source(pool:DriverPool,holder:HolderSource|null,documents:DocumentSource|null,extensions:boolean,learning:boolean,commercial:boolean,report:(stage:ResidentFailureStage)=>void,reportContext:(stage:SaraDaptaContextStage|SaraDaptaDialogueStage)=>void,env:NodeJS.ProcessEnv,voiceEnabled:boolean){
  const birthyearEnabled=env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED==='true'&&holder!==null
  function verifiedReadOnlyReply(verified:Extract<Awaited<ReturnType<HolderSource['read']>>,{status:'ready'}>){
    // A stale SQL deployment must not turn an image descriptor into an OCR
    // request or an automated financial answer. The native image route queues its review.
    if(verified.paymentProof)return null
    if(verified.supportTopic!=='payment-status')return collectionsAccountSummary(verified.context.source.creditos,verified.contactAccess,verified.supportTopic,holder?.paymentNameFor(verified)??null)
    const records=verified.context.source.creditos
    if(verified.paymentClaimText)return paymentProofSummary(records,readTypedPaymentClaim(verified.paymentClaimText),'typed')
    return paymentProofSummary(records,null,'general')
  }
  // Bounded resident-only failure counts. No account fields or durable
  // records are retained; a changed owner or native version starts a new key.
  const delayedReads=new Map<string,{count:number;at:number;extensionUncertain?:true}>()
  const financialKey=(owner:OwnerContext,row:NativeRow)=>JSON.stringify([owner.scopeRef,owner.ownerRevision,owner.proofDigest,row.inbound_id,row.conversation_version])
  function newFinancialCycle():ResidentFinancialCycle{
    const cutoff=Date.now()-10*60_000
    for(const [key,state] of delayedReads)if(state.at<cutoff)delayedReads.delete(key)
    return {extensionScanUnavailable:false,extensionCommitHeld:new Set(),failedReads:new Set(),initialReadOnly:new Map()}
  }
  function reachedReadDelay(cycle:ResidentFinancialCycle|undefined,key:string){
    return birthyearEnabled&&!!cycle&&(delayedReads.get(key)?.count??0)>=2
  }
  function shouldReplyDelayed(cycle:ResidentFinancialCycle|undefined,key:string){
    return reachedReadDelay(cycle,key)&&cycle?.failedReads.has(key)===true
  }
  function recordReadFailure(cycle:ResidentFinancialCycle|undefined,key:string){
    report('financial-row-unavailable')
    if(!cycle||cycle.failedReads.has(key))return
    cycle.failedReads.add(key)
    if(!birthyearEnabled||delayedReads.get(key)?.extensionUncertain)return
    const count=Math.min(2,(delayedReads.get(key)?.count??0)+1)
    delayedReads.delete(key)
    delayedReads.set(key,{count,at:Date.now()})
    while(delayedReads.size>256){const oldestKey=delayedReads.keys().next().value;if(oldestKey===undefined)break;delayedReads.delete(oldestKey)}
  }
  function resetReadFailure(cycle:ResidentFinancialCycle|undefined,key:string){
    if(cycle&&!delayedReads.get(key)?.extensionUncertain)delayedReads.delete(key)
  }
  function markExtensionUncertain(key:string){
    delayedReads.delete(key)
    delayedReads.set(key,{count:0,at:Date.now(),extensionUncertain:true})
    while(delayedReads.size>256){const oldestKey=delayedReads.keys().next().value;if(oldestKey===undefined)break;delayedReads.delete(oldestKey)}
  }
  async function query(operation:NativeOperation,sql:string,params:unknown[],write:boolean,purpose?:'candidate'|'learning-review'){
    let client:Client|undefined,done=false,stage:NativeQueryStage='connect'
    try{
      client=await pool.connect()
      stage='role'
      const limit=(await client.query(roleQuery)).rows[0] as Record<string,unknown>|undefined
      if(!limit||limit.login!==role||limit.role!==role||['encrypted','restricted','no_memberships','no_tables','no_schema_create','no_other_definers'].some(key=>limit[key]!==true)){stage='role-rejected';throw unavailable()}
      stage='transaction'
      await client.query(write?'BEGIN':'BEGIN READ ONLY')
      if(operation==='voice-store'||operation==='dapta-admit'||operation==='dapta-settle'||operation==='dapta-context-admit'||operation==='dapta-context-settle'||operation.startsWith('dapta-dialogue-')||operation==='birthyear-advance')await client.query('SET LOCAL log_parameter_max_length_on_error=0')
      // Candidate selection is latency-sensitive and its large guarded SQL
      // expression can trigger repeated LLVM compilation on PostgreSQL.
      if(purpose==='candidate')await client.query('SET LOCAL jit=off')
      if(learning&&purpose)await client.query("SELECT set_config('finser.sara_learning_mode',$1,true)",[purpose==='candidate'?'copy-v1':'refresh-v1'])
      if(commercial&&purpose==='candidate')await client.query("SELECT set_config('finser.sofia_commercial_mode',$1,true)",['v1'])
      if(voiceEnabled&&purpose==='candidate')await client.query("SELECT set_config('finser.movil_audio_mode',$1,true)",['owner-test-v1'])
      if((model||daptaModel)&&purpose==='candidate')await client.query("SELECT set_config('finser.sara_model_mode',$1,true)",['v1'])
      if(daptaModel&&purpose==='candidate')await client.query("SELECT set_config('finser.sara_model_provider',$1,true)",['dapta-v1'])
      if((contextModel||dialogueModel)&&purpose==='candidate')await client.query("SELECT set_config('finser.sara_context_mode',$1,true)",['v1'])
      if(dialogueModel&&purpose==='candidate')await client.query("SELECT set_config('finser.sara_dialogue_mode',$1,true)",[dialogueFirstRequested?'v3':'v2'])
      if(birthyearEnabled&&purpose==='candidate')await client.query("SELECT set_config('finser.sara_birthyear_mode',$1,true)",['v1'])
      stage='statement'
      const rows=(await client.query(sql,params)).rows
      stage='transaction'
      await client.query('COMMIT');done=true;return rows
    }catch(error){report(`db-${operation}-${stage}-${sanitizedSqlState(error)}`);throw error}
    finally{
      if(client){
        if(!done)await client.query('ROLLBACK').catch(error=>report(`db-${operation}-rollback-${sanitizedSqlState(error)}`))
        client.release(!done)
      }
    }
  }
  const ownerArgs=(owner:OwnerContext)=>[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
  // One provider only. A conflicting configuration keeps deterministic
  // public replies and ordinary financial/sales dispatch available.
  const openAIRequested=env.FINSER_MOVIL_SARA_MODEL_ENABLED==='true',daptaRequested=env.FINSER_MOVIL_SARA_DAPTA_ENABLED==='true'
  const model=createSaraEconomicModel({enabled:openAIRequested&&!daptaRequested,apiKey:env.FINSER_MOVIL_SARA_MODEL_API_KEY,
    limitNanodollars:Number(env.FINSER_MOVIL_SARA_MODEL_DAILY_LIMIT_NANOS),timeoutMs:1800,query:(operation,sql,params)=>query(operation,sql,params,true,'candidate')})
  const daptaModel=createSaraDaptaModel({enabled:daptaRequested&&!openAIRequested,flowUrl:env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL,
    dailyCredits:Number(env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS),timeoutMs:env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS===undefined?undefined:Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS),
    query:(operation,sql,params)=>query(operation,sql,params,true,'candidate')})
  const contextRequested=env.FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED==='true'
  const dialogueRequested=env.FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED==='true'
  const dialogueFirstRequested=env.FINSER_MOVIL_COLLECTIONS_DAPTA_DIALOGUE_FIRST_ENABLED==='true'
  const contextCredits=Number(env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS)
  const configuredDialogueTimeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??4000)
  const dialogueTimeout=Number.isInteger(configuredDialogueTimeout)&&configuredDialogueTimeout>=1&&configuredDialogueTimeout<=8000?Math.min(4000,configuredDialogueTimeout):NaN
  const dialogueModel=createSaraDaptaDialogueModel({enabled:daptaRequested&&!openAIRequested&&contextRequested&&dialogueRequested,
    flowUrl:env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL,dailyCredits:contextCredits,
    timeoutMs:dialogueTimeout,protocolVersion:dialogueFirstRequested?3:2,
    query:(operation,sql,params)=>query(operation,sql,params,true,'candidate'),report:reportContext})
  const contextModel=createSaraDaptaContextModel({enabled:daptaRequested&&!openAIRequested&&contextRequested&&!dialogueModel,
    flowUrl:env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL,dailyCredits:contextCredits,
    timeoutMs:env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS===undefined?undefined:Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS),
    query:(operation,sql,params)=>query(operation,sql,params,true,'candidate'),report:reportContext})
  if(dialogueRequested){
    if(dialogueModel)reportContext(dialogueFirstRequested?'dialogue-first-configured':'dialogue-configured')
    else reportContext('dialogue-configuration-unavailable')
  }
  if(contextRequested&&!dialogueModel){
    if(contextModel)reportContext('configured')
    else if(!daptaRequested||openAIRequested)reportContext('provider-gate-conflict')
    else if(!Number.isSafeInteger(contextCredits)||contextCredits<saraDaptaMaxCallCredits||contextCredits>saraDaptaMaxDailyCredits)reportContext('configuration-budget-invalid')
    else reportContext('configuration-unavailable')
  }else if(daptaRequested&&!dialogueModel)reportContext('configuration-disabled')

  // Do not block recognized financial turns while Dapta responds to another
  // chat. At most two contextual HTTP requests are in flight. Every eligible
  // generic turn waits for its own attempt, then uses the freshly observed SQL
  // decision (including the deterministic fallback). The durable ledger still
  // prevents repeated provider calls across process restarts.
  const conversationModel=dialogueModel??contextModel
  const isContextCandidate=dialogueModel?(row:NativeRow)=>saraDaptaDialogueCandidate(row,dialogueFirstRequested?3:2):saraDaptaContextCandidate
  const contextInFlight=new Set<string>(),contextCompleted=new Map<string,number>(),dialogueWaiting=new Map<string,number>()
  const contextKey=(owner:OwnerContext,row:NativeRow)=>JSON.stringify([owner.scopeRef,owner.ownerRevision,owner.proofDigest,row.inbound_id,row.conversation_version])
  const contextPending=(owner:OwnerContext,row:NativeRow)=>{
    if(!conversationModel||isRetiredSaraImageCopy(row.reply_text)||!isContextCandidate(row))return false
    const key=contextKey(owner,row)
    if(contextCompleted.has(key))return false
    // A surge of requests must not indefinitely block known financial turns
    // while two other conversations await language suggestions. A queued but
    // unadmitted turn can safely use its official response after four seconds.
    if(dialogueModel&&!contextInFlight.has(key)&&Date.now()-(dialogueWaiting.get(key)??Date.now())>=4000){
      dialogueWaiting.delete(key)
      contextCompleted.set(key,Date.now())
      return false
    }
    return true
  }
  function prepareContext(owner:OwnerContext,rows:NativeRow[]){
    if(!conversationModel)return false
    if(rows.some(row=>row.action_kind==='clarification'||row.action_kind==='greeting')&&!rows.some(isContextCandidate))reportContext(dialogueModel?'dialogue-candidate-ineligible':'candidate-ineligible')
    let scheduled=false
    const cutoff=Date.now()-120_000
    for(const [key,completedAt] of contextCompleted)if(completedAt<cutoff)contextCompleted.delete(key)
    for(const [key,firstAt] of dialogueWaiting)if(firstAt<cutoff)dialogueWaiting.delete(key)
    if(dialogueModel)for(const row of rows){
      const key=contextKey(owner,row)
      if(isContextCandidate(row)&&!contextCompleted.has(key)&&!contextInFlight.has(key)&&!dialogueWaiting.has(key))dialogueWaiting.set(key,Date.now())
    }
    while(dialogueWaiting.size>512){const oldestKey=dialogueWaiting.keys().next().value;if(oldestKey===undefined)break;dialogueWaiting.delete(oldestKey)}
    while(contextCompleted.size>256){const oldestKey=contextCompleted.keys().next().value;if(oldestKey===undefined)break;contextCompleted.delete(oldestKey)}
    for(const row of rows){
      if(contextInFlight.size>=2)break
      if(!contextPending(owner,row))continue
      const key=contextKey(owner,row)
      if(contextInFlight.has(key))continue
      contextInFlight.add(key)
      dialogueWaiting.delete(key)
      reportContext(dialogueModel?'dialogue-candidate-queued':'candidate-queued')
      scheduled=true
      void conversationModel.prepare(owner,row).catch(()=>false).finally(()=>{
        contextCompleted.set(key,Date.now())
        while(contextCompleted.size>256){const oldestKey=contextCompleted.keys().next().value;if(oldestKey===undefined)break;contextCompleted.delete(oldestKey)}
        contextInFlight.delete(key)
      })
    }
    return scheduled
  }
  async function observation(owner:OwnerContext,extensionScan=false){
    return await query(extensionScan?'extension-observe':'observe',extensionScan?'SELECT * FROM movil_collections_live.observe($1,$2,$3) /* extension-preparation */':'SELECT * FROM movil_collections_live.observe($1,$2,$3)',ownerArgs(owner),false,'candidate') as NativeRow[]
  }
  async function advanceBirthyearTurns(owner:OwnerContext,rows:NativeRow[]){
    if(!birthyearEnabled)return rows
    const challenges=rows.filter(row=>row.action_kind==='clarification'&&saraBirthyearCopies.includes(row.reply_text))
    if(!challenges.length)return rows
    const results=new Map<string,string>()
    const expectedCopies:Record<string,string>={'offer':saraBirthyearOffer,'ask-year':saraBirthyearPrompt,'retry':saraBirthyearRetry,'blocked':saraBirthyearBlocked}
    for(const row of challenges){
      try{
        const result=await query('birthyear-advance','SELECT action FROM movil_collections_live.advance_birth_challenge($1,$2,$3,$4::uuid)',[...ownerArgs(owner),row.inbound_id],true,'candidate')
        if(result.length===1&&exact(result[0],['action'])&&typeof result[0].action==='string'&&
          (result[0].action==='verified'||Object.hasOwn(expectedCopies,result[0].action)))results.set(row.inbound_id,result[0].action)
      }catch{/* A failed transition must not send its candidate. */}
    }
    // The SQL candidate reflects the transitioned session state and rechecks
    // the latest native turn. Never substitute a new inbound into this batch.
    try{
      const expected=new Set(rows.map(row=>row.inbound_id)),challengeIds=new Set(challenges.map(row=>row.inbound_id))
      return (await observation(owner)).filter(row=>{
        if(!expected.has(row.inbound_id))return false
        if(!challengeIds.has(row.inbound_id))return true
        const action=results.get(row.inbound_id)
        return action==='verified'
          ?row.action_kind==='balance'||row.action_kind==='clarification'&&saraVerifiedServiceCopies.includes(row.reply_text)
          :!!action&&row.action_kind==='clarification'&&(row.reply_text===expectedCopies[action]||
            (action==='ask-year'&&row.reply_text===saraReadSessionPrompt)||(action==='retry'&&row.reply_text===saraReadSessionRetry))
      })
    }catch{
      const candidates=new Set(challenges.map(row=>row.inbound_id))
      return rows.filter(row=>!candidates.has(row.inbound_id))
    }
  }
  const native={
    async observe(owner:OwnerContext,financialCycle?:ResidentFinancialCycle,initialRows?:NativeRow[],reportExcluded?:(pending:PendingObservation)=>void,matches?:(row:NativeRow)=>boolean){
      // A dispatch must rediscover the current native candidate, but only its
      // exact claimed inbound needs a fresh protected read or preparation.
      const discoveredRows=matches?(await observation(owner)).filter(matches):initialRows??await observation(owner)
      const rows=await advanceBirthyearTurns(owner,discoveredRows)
      const prepared:typeof rows=[]
      for(const row of rows){
        if(isRetiredSaraImageCopy(row.reply_text)){report('retired-image-copy');continue}
        if(contextPending(owner,row))continue
        const key=financialKey(owner,row)
        if(row.action_kind==='balance'&&row.reply_text===saraReportedPaymentNativeMarker){
          let reply:NativeRow={...row,action_kind:'clarification',reply_text:saraReportedPaymentCopy,source_digest:undefined,document_digest:undefined}
          try{
            const credit=await holder?.read(owner,row.inbound_id,`BALANCE-${digest(Buffer.from(row.inbound_id)).slice(0,32)}`)
            if(credit?.status==='ready'&&credit.contactAccess==='primary'&&credit.intent==='receipt'&&credit.reportedPayment===true&&credit.nativeDigest){
              const doc=await documents?.read(owner,row.inbound_id,null,credit.nativeDigest)
              if(doc?.kind==='receipt'&&doc.sourceDigest===credit.nativeDigest)reply={...row,action_kind:'document',reply_text:doc.caption,source_digest:doc.sourceDigest,document_digest:doc.documentDigest}
            }
          }catch{report('financial-row-unavailable')}
          resetReadFailure(financialCycle,key)
          prepared.push(reply)
          continue
        }
        if(row.action_kind!=='balance'){resetReadFailure(financialCycle,key);prepared.push(row);continue}
        if(financialCycle&&(financialCycle.extensionCommitHeld.has(row.inbound_id)||delayedReads.get(key)?.extensionUncertain))continue
        if(financialCycle?.failedReads.has(key)){
          // No repeated protected query for the failed exact turn in the same
          // resident cycle, including the dispatch reobservation. A different
          // native action/version is always evaluated afresh instead.
          if(shouldReplyDelayed(financialCycle,key))prepared.push({...row,action_kind:'clarification',reply_text:saraReadDelayed})
          continue
        }
        if(!holder){report('financial-row-unavailable');continue}
        const initialRead=reportExcluded&&financialCycle?.initialReadOnly.get(key)
        if(initialRead){
          financialCycle?.initialReadOnly.delete(key)
          // Two earlier dispatch-only timeouts must not be erased by a
          // successful prepass. Prepare the public fallback for a fresh
          // read-only check; the dispatch will replace it if that check works.
          if(reachedReadDelay(financialCycle,key))prepared.push({...row,action_kind:'clarification',reply_text:saraReadDelayed})
          else prepared.push({...row,reply_text:initialRead.reply,source_digest:initialRead.sourceDigest})
          continue
        }
        let credit:Awaited<ReturnType<HolderSource['read']>>
        try{
          credit=await holder.read(owner,row.inbound_id,`BALANCE-${digest(Buffer.from(row.inbound_id)).slice(0,32)}`)
        }catch{
          recordReadFailure(financialCycle,key)
          if(shouldReplyDelayed(financialCycle,key))prepared.push({...row,action_kind:'clarification',reply_text:saraReadDelayed})
          continue
        }
        if(credit.status==='blocked'&&credit.temporary){
          recordReadFailure(financialCycle,key)
          if(shouldReplyDelayed(financialCycle,key))prepared.push({...row,action_kind:'clarification',reply_text:saraReadDelayed})
          continue
        }
        if(!reportExcluded)resetReadFailure(financialCycle,key)
        // A failed extension inventory does not forbid a newly verified
        // read-only topic. It never permits a receipt or an unconfirmed
        // extension action, even if the ordinary observation recovers.
        if(financialCycle?.extensionScanUnavailable&&!(credit.status==='ready'&&credit.nativeDigest&&credit.intent==='balance'&&
          credit.supportTopic!==null))continue
        try{
          if(credit.status!=='ready'||!credit.nativeDigest){prepared.push({...row,action_kind:'clarification',reply_text:saraTerminalCreditDenial});continue}
          if(credit.paymentProof){report('financial-row-unavailable');continue}
          if(reportExcluded&&reachedReadDelay(financialCycle,key)&&credit.intent==='balance'&&(!credit.canExtend||credit.supportTopic!==null)){
            prepared.push({...row,action_kind:'clarification',reply_text:saraReadDelayed})
            continue
          }
          if(credit.intent!=='balance'){
            const doc=await documents?.read(owner,row.inbound_id,null,credit.nativeDigest)
            if(doc){prepared.push({...row,action_kind:'document',reply_text:doc.caption,source_digest:doc.sourceDigest,document_digest:doc.documentDigest});continue}
            if(credit.intent==='receipt'){
              const reply=credit.context.source.creditos.every(item=>item.pagos.length===0)?
                'Todavía no aparecen pagos registrados en tu crédito. Cuando se registre un pago podrás pedirme el recibo por aquí.':
                'No pude preparar un comprobante verificado para esta consulta. Puedes revisar los pagos de cada crédito en https://finserpay.com/clientes.'
              prepared.push({...row,reply_text:reply,source_digest:credit.nativeDigest})
              continue
            }
            prepared.push({...row,reply_text:collectionsUnavailableCertificateReply(credit.context.source.creditos,credit.contactAccess),source_digest:credit.nativeDigest});continue
          }
          if(extensions&&!financialCycle?.extensionScanUnavailable&&credit.canExtend&&credit.supportTopic===null){
            const reply=await extension(owner,row.inbound_id,false,holder,credit)
            if(reply){prepared.push({...row,reply_text:reply,source_digest:credit.nativeDigest});continue}
          }
          if(credit.contactAccess==='session'&&credit.canExtend)continue
          const reply=verifiedReadOnlyReply(credit)
          if(!reply)continue
          prepared.push({...row,reply_text:reply,source_digest:credit.nativeDigest})
        }catch{report('financial-row-unavailable')}
      }
      // For the initial resident discovery only, account for eligible native
      // rows withheld during preparation without retaining customer data.
      if(reportExcluded){
        const preparedIds=new Set(prepared.map(row=>row.inbound_id))
        let pendingCount=0,oldestPendingAt:number|null=null
        for(const row of discoveredRows){
          if(preparedIds.has(row.inbound_id))continue
          pendingCount++
          const at=row.inbound_at instanceof Date?row.inbound_at.getTime():Date.parse(row.inbound_at)
          if(Number.isFinite(at))oldestPendingAt=oldest(oldestPendingAt,at)
        }
        reportExcluded({pendingCount,oldestPendingAt})
      }
      return prepared
    },
    async observeDispatch(owner:OwnerContext,matches:(row:NativeRow)=>boolean):Promise<NativeRow[]>{return native.observe(owner,undefined,undefined,undefined,matches)},
    async reserve(owner,row,claim){const rows=await query('reserve','SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4::uuid,$5,$6,$7,$8,$9,$10,$11)',[...ownerArgs(owner),row.inbound_id,row.conversation_version,claim.claimRef,claim.actionDigest,row.action_kind,row.reply_text,row.source_digest??null,row.document_digest??null],true,'candidate');return rows.length===1?rows[0] as NonNullable<Awaited<ReturnType<LiveSource['reserve']>>>:null},
    async presentation(owner,id,lease){
      if(!dialogueModel)return null
      const rows=await query('dapta-dialogue-presentation','SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation($1,$2,$3,$4::uuid,$5::uuid)',[...ownerArgs(owner),id,lease],true,'candidate')
      if(rows.length===0)return null
      if(rows.length!==1||!exact(rows[0],['text'])||typeof rows[0].text!=='string')throw unavailable()
      return rows[0].text
    },
    async prepareDocument(owner,row,except){return row.source_digest&&documents?await documents.read(owner,row.inbound_id,except,row.source_digest):null},
    async attachDocument(owner,id,lease,documentDigest,mediaId,fileName,size,bytesDigest){const rows=await query('attach-document','SELECT movil_collections_live.attach_document($1,$2,$3,$4::uuid,$5::uuid,$6,$7,$8,$9,$10) AS attached',[...ownerArgs(owner),id,lease,documentDigest,mediaId,fileName,size,bytesDigest],true);return (rows[0] as {attached:boolean}|undefined)?.attached===true},
    async start(owner,id,lease){const rows=await query('start','SELECT movil_collections_live.start_send($1,$2,$3,$4::uuid,$5::uuid) AS started',[...ownerArgs(owner),id,lease],true,'candidate');return (rows[0] as {started:boolean}|undefined)?.started===true},
    async finish(owner,id,lease,providerId,uncertain){const rows=await query('finish','SELECT movil_collections_live.finish_send($1,$2,$3,$4::uuid,$5::uuid,$6,$7) AS state',[...ownerArgs(owner),id,lease,providerId,uncertain],true);return (rows[0] as {state:string}|undefined)?.state??'blocked'},
    async receipt(owner,claim){const rows=await query('receipt','SELECT * FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5)',[...ownerArgs(owner),claim.claimRef,claim.actionDigest],false);return rows.length===1?rows[0] as NonNullable<Awaited<ReturnType<LiveSource['receipt']>>>:null}
  } satisfies LiveSource
  return{...native,
    newFinancialCycle,
    modelEnabled:model!==null,
    daptaEnabled:daptaModel!==null,
    daptaContextEnabled:conversationModel!==null,
    dialogueFirstEnabled:dialogueFirstRequested&&dialogueModel!==null,
    birthyearEnabled,
    async prepareModel(owner:OwnerContext,rows:NativeRow[]){
      const currentRows=rows.filter(row=>!isRetiredSaraImageCopy(row.reply_text))
      const contextScheduled=prepareContext(owner,currentRows)
      const row=currentRows.find(r=>daptaModel?(r.action_kind!=='sales'||commercial)&&(!conversationModel||r.action_kind==='sales'&&!(dialogueModel&&dialogueFirstRequested))&&saraDaptaCandidate(r):
        saraEconomicCatalog.some(entry=>entry.kind===r.action_kind&&entry.baselines.includes(r.reply_text)))
      const active=model??daptaModel
      const legacyPrepared=!!active&&!!row&&await active.prepare(owner,row)
      return contextScheduled||legacyPrepared
    },
    async modelRows(owner:OwnerContext){return observation(owner)},
    async voiceDiscover(owner:OwnerContext){
      if(!voiceEnabled)return null
      const rows=await query('voice-discover','SELECT * FROM movil_audio.discover($1,$2,$3)',ownerArgs(owner),false,'candidate')
      const row=rows[0] as {inbound_id?:string}|undefined
      return rows.length===1&&typeof row?.inbound_id==='string'&&/^[0-9a-f-]{36}$/i.test(row.inbound_id)?row.inbound_id:null
    },
    voiceStore(owner:OwnerContext,inboundId:string){return createScopedVoiceStore({owner,inboundId,
      query:async(sql,params)=>({rows:await query('voice-store',sql,params,true,'candidate') as Record<string,unknown>[]})})},
    async confirmedExtensions(owner:OwnerContext,cycle:ResidentFinancialCycle,deferForDialogue=false){
      if(!extensions||!holder)return undefined
      const rows=await observation(owner,true)
      let committed=false
      for(const row of rows){
        if(row.action_kind!=='balance'||row.reply_text===saraReportedPaymentNativeMarker||isRetiredSaraImageCopy(row.reply_text))continue
        // V3 must seal the customer's interpretation before preparing any
        // protected read or operation. Exact controls are declined by model
        // admission and proceed in the next resident cycle; provider failures
        // clear the pending gate and retain the existing deterministic path.
        if(deferForDialogue&&contextPending(owner,row))continue
        const key=financialKey(owner,row)
        let verified:Awaited<ReturnType<HolderSource['read']>>
        try{
          verified=await holder.read(owner,row.inbound_id,'EXTENSION-'+digest(Buffer.from(row.inbound_id)).slice(0,32))
        }catch{recordReadFailure(cycle,key);continue}
        if(verified.status==='blocked'&&verified.temporary){recordReadFailure(cycle,key);continue}
        if(verified.status!=='ready'||!verified.nativeDigest||verified.intent!=='balance'||verified.paymentProof)continue
        if(verified.canExtend&&verified.supportTopic===null){
          try{
            await extension(owner,row.inbound_id,true,holder,verified,()=>{committed=true})
            delayedReads.delete(key)
          }catch{
            cycle.extensionCommitHeld.add(row.inbound_id)
            markExtensionUncertain(key)
          }
          continue
        }
        if(!delayedReads.get(key)?.extensionUncertain){
          // Cache only an already projected read-only reply for this initial
          // discovery. Every dispatch reobserves and rereads the protected
          // balance with current scope, version and source digest.
          const reply=verifiedReadOnlyReply(verified)
          if(reply)cycle.initialReadOnly.set(key,{reply,sourceDigest:verified.nativeDigest})
        }
      }
      // Recording the promise increments the conversation version. Rediscover
      // it before claiming the acknowledgment, never repeat the operation.
      return committed?undefined:rows
    },
    async residentAdmit(scopeRef:string,refresh=false){const rows=await query('admit','SELECT * FROM movil_collections_live.resident_admit($1)',[scopeRef],true,refresh?'learning-review':undefined);return rows.length===1?rows[0] as {owner_revision:string;proof_digest:string}:null},
    async serviceState(scopeRef:string){const rows=await query('service-state','SELECT * FROM movil_collections_live.service_state($1)',[scopeRef],false);return rows.length===1?rows[0] as ServiceState:null},
    async serviceCounts(scopeRef:string){const rows=await query('service-counts','SELECT * FROM movil_collections_live.service_counts($1)',[scopeRef],false);return rows.length===1?rows[0] as ServiceCounts:null}
  }
}
async function readBody(request:Request){
  const declared=request.headers.get('content-length')
  if(declared&&(!/^\d+$/.test(declared)||Number(declared)>16384)||!request.body)throw unavailable()
  const reader=request.body.getReader(),chunks:Uint8Array[]=[]
  let length=0
  try{
    for(;;){const result=await reader.read();if(result.done)break;length+=result.value.byteLength;if(length>16384){await reader.cancel();throw unavailable()};chunks.push(result.value)}
    return Buffer.concat(chunks)
  }finally{reader.releaseLock()}
}
function blocked(status=503){return Response.json({status:'blocked',reason:'unavailable'},{status,headers:{'cache-control':'no-store'}})}
type ResidentFailureStage='runtime-init-unavailable'|'owner-admission-unavailable'|'owner-admission-denied'|'extension-scan-unavailable'|'financial-row-unavailable'|'retired-image-copy'|'dispatch-cycle-unavailable'|`db-${NativeOperation}-${NativeQueryStage}-${NativeSqlState}`
export function createCollectionsLiveRuntime(env:NodeJS.ProcessEnv,provider:()=>Provider,poolFactory:PoolFactory=defaultPool,clock=()=>new Date(),settlementReadiness=async(env:NodeJS.ProcessEnv)=>(await import('@/lib/ally-settlement-delivery-readiness')).readSettlementReadiness(env),_paymentOcr?:PaymentOcr,readRecovery:()=>ResidentRecoverySnapshot=()=>disabledResidentRecovery,readResidentObservation?:()=>ResidentHealthSnapshot|undefined){
  let config:ReturnType<typeof readConfig>|null=null,executor:ReturnType<typeof createCollectionsLiveExecutor>|null=null,residentSource:ReturnType<typeof source>|null=null,residentProvider:Provider|null=null,holderSource:HolderSource|null=null,documentSource:ReturnType<typeof createNativeCollectionsDocumentSource>|null=null
  const providerPause={retryAt:0}
  const controlProbe=createCollectionsControlRuntime(env)
  const internallyOwned=()=>env[prefix+'DISPATCHER']==='finser-resident'&&env[prefix+'RESIDENT_ENABLED']==='true'
  const residentEnabled=()=>env[prefix+'ENABLED']==='true'&&internallyOwned()
  const observationHealth=createResidentHealth({clock:()=>clock().getTime()})
  function checkObservationHealth(){
    if(residentEnabled()){observationHealth.enable();observationHealth.check()}
    else observationHealth.disable()
  }
  const unavailableCycle=()=>{
    const counts={observed:0,accepted:0,held:1}
    if(residentEnabled())observationHealth.record({...counts,healthy:false,pendingCount:0,oldestPendingAt:null})
    else observationHealth.disable()
    return counts
  }
  const learningEnabled=env[prefix+'LEARNING_ENABLED']==='true'
  const commercialEnabled=env[prefix+'SOFIA_COMMERCIAL_ENABLED']==='true'
  const voice=(()=>{
    if(env.FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED!=='true')return null
    try{
      const expires=env.FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT
      if(!utc(expires)||Date.parse(expires)<=clock().getTime()||Date.parse(expires)-clock().getTime()>86400000||!/^573[0-9]{9}$/.test(env.FINSER_MOVIL_AUDIO_TEST_RECIPIENT??''))return null
      const key=secret(env.FINSER_MOVIL_AUDIO_HMAC_KEY_HEX),jobReferenceKey=secret(env.FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX)
      if(timingSafeEqual(key,jobReferenceKey))return null
      return {jobReferenceKey,transcribe:createPrivateVoiceTranscriber({endpoint:env.FINSER_MOVIL_AUDIO_ENDPOINT??'',key}),expires}
    }catch{return null}
  })()
  let voiceInFlight:Promise<void>|null=null
  let learningInFlight:Promise<boolean>|null=null
  const nextDiagnostic=new Map<ResidentFailureStage,number>()
  function reportResidentStage(stage:ResidentFailureStage){
    const at=Date.now()
    if(at<(nextDiagnostic.get(stage)??0))return
    nextDiagnostic.set(stage,at+60_000)
    // Only a fixed stage code is logged; errors may contain private data.
    console.warn('[collections-resident] held',stage)
  }
  const nextContextDiagnostic=new Map<SaraDaptaContextStage|SaraDaptaDialogueStage,number>()
  function reportDaptaContext(stage:SaraDaptaContextStage|SaraDaptaDialogueStage){
    const at=Date.now()
    if(at<(nextContextDiagnostic.get(stage)??0))return
    nextContextDiagnostic.set(stage,at+60_000)
    // Only fixed readiness, admission and transport stages, no identifiers,
    // customer text, model output, credentials or provider error detail.
    try{console.info('[collections-resident] dapta-context',stage)}catch{/* Keep diagnostics independent of dispatch. */}
  }
  const initSource=()=>{
    if(!config)config=readConfig(env,clock())
    if(!residentSource){
      holderSource=env[prefix+'PUBLIC_ONLY']==='false'?createNativeHolderCreditSource(env,config.referenceKey,poolFactory,clock,(stage,error)=>reportResidentStage(`db-identity-${stage}-${sanitizedSqlState(error)}`)):null
      documentSource=holderSource&&env[prefix+'DOCUMENTS_ENABLED']==='true'?createNativeCollectionsDocumentSource({enabled:true,referenceKey:config.referenceKey,clock}):null
      residentSource=source(poolFactory(config.database),holderSource,documentSource,env[prefix+'SARA_EXTENSIONS_ENABLED']==='true',learningEnabled,commercialEnabled,reportResidentStage,reportDaptaContext,env,voice!==null)
    }
    return {config,residentSource}
  }
  const init=()=>{
    const {config,residentSource}=initSource()
    if(!residentProvider)residentProvider=provider()
    if(!executor)executor=createCollectionsLiveExecutor({enabled:true,learningEnabled,commercialEnabled,voiceEnabled:voice!==null,modelEnabled:residentSource.modelEnabled,daptaEnabled:residentSource.daptaEnabled,daptaContextEnabled:residentSource.daptaContextEnabled,birthyearEnabled:residentSource.birthyearEnabled,source:residentSource,provider:residentProvider,referenceKey:config.referenceKey,clock,providerPause})
    return {config,executor,residentSource,residentProvider}
  }
  const summary=async(owner:OwnerContext)=>{
    const {residentSource,residentProvider}=init(),state=await residentSource.serviceState(owner.scopeRef),at=clock()
    const heartbeat=state?.heartbeat_at?new Date(state.heartbeat_at):null
    const fresh=heartbeat!==null&&Number.isFinite(heartbeat.getTime())&&heartbeat<=at&&at.getTime()-heartbeat.getTime()<=20_000
    const match=state?.owner_revision===owner.ownerRevision&&state.proof_digest===owner.proofDigest
    let providerVerified=false
    if(match){try{await residentProvider.verifyConnection();providerVerified=true}catch{/* no claim */}}
    const dispatch=internallyOwned()&&state?.mode==='live'&&!state.conflict&&fresh&&match&&providerVerified
    const identity=match&&holderSource!==null&&await holderSource.verify()
    const documents=identity&&documentSource!==null&&typeof documentSource.verify==='function'&&await documentSource.verify()&&typeof residentProvider.uploadMedia==='function'&&typeof residentProvider.sendMedia==='function'
    const rollback=match&&await controlProbe.verify()
    let welcome=false
    if(match&&env.WHATSAPP_FINSER_WELCOME_PLAN_ENABLED==='true'&&env.WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED==='true')try{
      const template=selectedWelcomePlanTemplate(env)
      if(template){
        const {verifyWhatsAppAutomationTemplateReady}=await import('@/lib/whatsapp-automation-meta')
        const plan=await verifyWhatsAppAutomationTemplateReady(template,{env})
        const requiresPermission=isWelcomePlanSummaryTemplate(template)
        welcome=plan.ready&&(!requiresPermission||(await verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_PERMISSION_TEMPLATE,{env})).ready)
        if(welcome&&isGeneralWelcomeTemplate(template)){
          welcome=(await verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_CONECTAMOS_TEMPLATE,{env})).ready
            &&(await verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_PLAN_V2_TEMPLATE,{env})).ready
        }
      }
    }catch{/* unavailable */}
    const mode=dispatch?'live':state?.mode==='shadow'?'shadow':'off',ownerLabel=state?.mode==='live'&&match?'movil-exclusive-confirmed':'diana-or-native',dispatcher=dispatch?'finser-resident':'none'
    return{state,at,heartbeat:heartbeat&&Number.isFinite(heartbeat.getTime())?heartbeat.toISOString():null,mode,ownerLabel,dispatcher,dispatch,identity,match,documents,rollback,welcome,providerVerified}
  }
  return{checkObservationHealth,observationHealth:()=>observationHealth.snapshot(),async refreshLearning(){
    if(!learningEnabled||env[prefix+'ENABLED']!=='true'||!internallyOwned())return false
    if(learningInFlight)return learningInFlight
    const {config,residentSource}=initSource()
    learningInFlight=residentSource.residentAdmit(config.scopeRef,true)
      .then(admitted=>!!admitted&&ref(admitted.owner_revision)&&hex(admitted.proof_digest))
    try{return await learningInFlight}finally{learningInFlight=null}
  },async tick(){
    checkObservationHealth()
    if(!residentEnabled())return{observed:0,accepted:0,held:0}
    // Admission is local and authoritative. Shadow/idle passes must not
    // consume Meta API calls. The executor verifies the provider immediately
    // before each actual reservation, and the transport revalidates on send.
    let stage:ResidentFailureStage='runtime-init-unavailable'
    try{
      const {config,residentSource,residentProvider}=init()
      stage='owner-admission-unavailable'
      const owner=await residentSource.residentAdmit(config.scopeRef)
      if(!owner||!ref(owner.owner_revision)||!hex(owner.proof_digest)){
        reportResidentStage('owner-admission-denied')
        return unavailableCycle()
      }
      const context={scopeRef:config.scopeRef,ownerRevision:owner.owner_revision,proofDigest:owner.proof_digest}
      if(voice&&!voiceInFlight&&residentProvider.downloadMedia&&clock().getTime()>=providerPause.retryAt&&clock().getTime()<Date.parse(voice.expires)){
        // A single bounded test audio never stalls ordinary text dispatch.
        const download=residentProvider.downloadMedia.bind(residentProvider)
        voiceInFlight=(async()=>{
          const inboundId=await residentSource.voiceDiscover(context)
          if(!inboundId||!residentEnabled())return
          await createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:voice.jobReferenceKey,store:residentSource.voiceStore(context,inboundId),download,transcribe:voice.transcribe,clock}).tick()
        })().catch(()=>undefined).finally(()=>{voiceInFlight=null})
      }
      // Extension preparation is independent from confirmed read-only topics.
      // Keep failed protected reads and uncertain mutations scoped to this
      // resident cycle without authorizing any new operation.
      const financialCycle=residentSource.newFinancialCycle()
      let initialRows:NativeRow[]|undefined
      let dialoguePreparedFirst=false
      if(residentSource.dialogueFirstEnabled&&clock().getTime()>=providerPause.retryAt){
        try{
          const modelRows=await residentSource.modelRows(context)
          dialoguePreparedFirst=true
          initialRows=await residentSource.prepareModel(context,modelRows)?undefined:modelRows
        }catch{/* Existing deterministic responses continue. */}
      }
      if(env[prefix+'SARA_EXTENSIONS_ENABLED']==='true'){
        try{
          initialRows=await residentSource.confirmedExtensions(context,financialCycle,dialoguePreparedFirst)
        }catch{financialCycle.extensionScanUnavailable=true}
        if(financialCycle.extensionScanUnavailable||financialCycle.extensionCommitHeld.size||financialCycle.failedReads.size)reportResidentStage('extension-scan-unavailable')
      }
      if(!dialoguePreparedFirst&&clock().getTime()>=providerPause.retryAt&&(residentSource.modelEnabled||residentSource.daptaEnabled)){
        try{
          const modelRows=initialRows??await residentSource.modelRows(context)
          if(await residentSource.prepareModel(context,modelRows))initialRows=undefined
          else initialRows=modelRows
        }catch{/* Existing deterministic responses continue. */}
      }
      stage='dispatch-cycle-unavailable'
      const cycle:{outcome:ResidentObservationOutcome|null;excluded:PendingObservation}={outcome:null,excluded:{pendingCount:0,oldestPendingAt:null}}
      let discovering=true
      const guardedSource={...residentSource,observe:(owner:OwnerContext)=>{
        // Only the initial discovery uses this cycle's feed and health counts.
        const rows=initialRows;initialRows=undefined
        const reportExcluded=discovering?(pending:PendingObservation)=>{cycle.excluded=pending}:undefined
        discovering=false
        return residentSource.observe(owner,financialCycle,rows,reportExcluded)
      },observeDispatch:(owner:OwnerContext,matches:(row:NativeRow)=>boolean)=>
        residentSource.observe(owner,financialCycle,undefined,undefined,matches)}
      const guardedExecutor=createCollectionsLiveExecutor({enabled:true,learningEnabled,commercialEnabled,voiceEnabled:voice!==null,modelEnabled:residentSource.modelEnabled,daptaEnabled:residentSource.daptaEnabled,daptaContextEnabled:residentSource.daptaContextEnabled,birthyearEnabled:residentSource.birthyearEnabled,source:guardedSource,provider:residentProvider,referenceKey:config.referenceKey,clock,providerPause,
        onResidentObservation:outcome=>{cycle.outcome=outcome}})
      const counts=await guardedExecutor.tick(context)
      const outcome=cycle.outcome
      if(residentEnabled())observationHealth.record({...counts,healthy:outcome?.healthy===true,
        pendingCount:outcome?.healthy?outcome.pendingCount+cycle.excluded.pendingCount:0,
        oldestPendingAt:outcome?.healthy?oldest(outcome.oldestPendingAt,cycle.excluded.oldestPendingAt):null})
      else observationHealth.disable()
      return counts
    }catch{
      reportResidentStage(stage)
      return unavailableCycle()
    }
  },async POST(request:Request){
    if(env[prefix+'ENABLED']!=='true')return blocked()
    try{
      const url=new URL(request.url),now=clock()
      if(request.method!=='POST'||url.pathname!==livePath||url.search||url.hash)return blocked(401)
      if(!config)config=readConfig(env,now)
      const body=await readBody(request),decoded=authenticate({body,headers:request.headers},config.requestKey,now)
      if(!decoded)return blocked(401)
      if(decoded.owner.scopeRef!==config.scopeRef)return signedResponse(body,decoded,{status:'blocked',reason:'scope'},config.responseKey,now)
      // The resident FINSER service is the only dispatch owner. CRM HMAC
      // credentials are observation credentials, never another send channel.
      if(decoded.operation==='dispatch')return signedResponse(body,decoded,{status:'blocked',reason:'resident-dispatch-only'},config.responseKey,clock())
      if(decoded.operation==='resident-health'){
        // Local aggregate observation only: unlike provider-readiness, this
        // check must never perform a Meta probe, call a model or enqueue a turn.
        const state=await initSource().residentSource.serviceState(decoded.owner.scopeRef)
        if(state?.owner_revision!==decoded.owner.ownerRevision||state.proof_digest!==decoded.owner.proofDigest)
          return signedResponse(body,decoded,{status:'blocked',reason:'authority'},config.responseKey,clock())
        const at=clock(),heartbeat=state.heartbeat_at?new Date(state.heartbeat_at):null
        const ownerMode=state.mode==='live'||state.mode==='shadow'||state.mode==='draining'?state.mode:state.mode==='revoked'?'off':'unknown'
        // Next bundles the route and instrumentation separately. Read the
        // process resident's actual observation rather than a route-local copy.
        const observation=readResidentObservation?.()??observationHealth.snapshot(at.getTime())
        const recovery=readRecovery()
        return signedResponse(body,decoded,{status:'resident-health',observedAt:at.toISOString(),
          workerHeartbeatAt:heartbeat&&Number.isFinite(heartbeat.getTime())&&heartbeat<=at?heartbeat.toISOString():null,
          ownerMode,ownerConflict:state.conflict!==false,observation,recovery},config.responseKey,clock())
      }
      const attached=init()
      let result:unknown
      if(decoded.operation==='settlement-readiness'){
        const state=await attached.residentSource.serviceState(decoded.owner.scopeRef)
        if(state?.owner_revision!==decoded.owner.ownerRevision||state.proof_digest!==decoded.owner.proofDigest)return signedResponse(body,decoded,{status:'blocked',reason:'authority'},config.responseKey,clock())
        result=await settlementReadiness(env)
      }else if(decoded.operation==='readiness'||decoded.operation==='service-status'){
        const report=await summary(decoded.owner),observedAt=report.at.toISOString(),base={mode:report.mode,owner:report.ownerLabel,dispatcher:report.dispatcher,sender:'+573124085562',observedAt}
        if(!report.match)return signedResponse(body,decoded,{status:'blocked',reason:'authority'},config.responseKey,clock())
        if(decoded.operation==='readiness')result={status:report.dispatch?'ready':'blocked',...base,validUntil:report.dispatch?new Date(report.at.getTime()+60_000).toISOString():observedAt,
          capabilities:{dispatch:report.dispatch,identity:report.identity,creditStatus:report.identity,receipt:report.documents,pazYSalvo:report.documents,welcome:report.welcome,handoff:report.providerVerified,rollback:report.rollback}}
        else{
          const counts=await attached.residentSource.serviceCounts(decoded.owner.scopeRef)
          if(!counts||Object.values(counts).some(value=>!Number.isSafeInteger(value)||value<0))return signedResponse(body,decoded,{status:'blocked',reason:'service-status-unavailable'},config.responseKey,clock())
          result={status:'service-status',...base,workerHeartbeatAt:report.heartbeat,serviceRunning:report.dispatch,continuityVerified:report.dispatch&&report.identity&&report.documents&&report.welcome&&report.rollback&&counts.ambiguous===0&&counts.delivered+counts.read>0,
            counts:{observedTurns:counts.observed_turns,accepted:counts.accepted,delivered:counts.delivered,read:counts.read,failed:counts.failed,ambiguous:counts.ambiguous,humanQueued:counts.human_queued}}
        }
      }else result=decoded.operation==='observe'?{status:'blocked',reason:'resident-internal-only'}:decoded.operation==='receipt'?await attached.executor.receipt(decoded.owner,decoded.claim):{status:'blocked',reason:'operation'}
      return signedResponse(body,decoded,result,config.responseKey,clock())
    }catch{return blocked()}
  }}
}
