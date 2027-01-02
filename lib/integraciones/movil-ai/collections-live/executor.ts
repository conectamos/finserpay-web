import {createHash,createHmac} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {saraPaymentHelp,saraPublicRecovery,saraCreditLookupUnverified,saraTerminalCreditDenial,saraGeneralExtension,saraExtensionLimit,saraPublicMenu,saraPublicContinue,saraNaturalGreetings,saraBirthyearCopies,saraPayoffGuidance,saraMenuDocument,saraGreetingDocument,saraVerifiedServiceCopies,saraVerificationGuide,saraReadDelayed,saraReadLogoutCopy,saraCorrectedDocumentPrompt,saraDocumentAcknowledged,saraReportedPaymentCopy,saraReportedPaymentNativeMarker,saraImageHandoff,isRetiredSaraImageCopy,isSaraPersistedCreditStatusCopy,isSaraPayInstallmentCopy} from './public-copy'
import learningCatalog from './sara-learning-catalog.json'
import sofiaCommercialCopy from './sofia-commercial-copy.json'
import resumeContextCopy from './sara-resume-context-copies.json'
import {saraEconomicVariant} from './sara-economic-model'
import {saraDaptaSocialReply,sofiaDaptaSalesReply} from './sara-dapta-model'
import {saraDaptaContextCopies} from './sara-dapta-context-model'

export const collectionsLiveSender='+573124085562'
export const collectionsLiveStyleRevision='finser-cartera-es-co-2026-12-27-v1'
type PublicKind='greeting'|'thanks'|'clarification'|'request-document'|'payment-help'|'balance'|'document'|'handoff'|'sales'
export type NativeRow={inbound_id:string;conversation_id:string;conversation_version:number;inbound_at:Date|string;action_kind:PublicKind;reply_text:string;proof_ref:string;observed_at:Date|string;valid_until:Date|string;source_digest?:string;document_digest?:string}
export type Authority={scopeRef:string;owner:'movil-exclusive-confirmed';mode:'live';sender:typeof collectionsLiveSender;dianaPaused:true;nativeReplyReserved:false;ownerRevision:string;conversationRef:string;inboundRef:string;eventDigest:string;proofRef:string;proofDigest:string;observedAt:string;validUntil:string}
export type PublicDecision={type:'public-greeting'|'public-acknowledgement'|'public-clarification'|'request-document'|'show-payment-instructions'|'show-balance'|'offer-official-document'|'human-review'|'commercial-reply';reason:string;message:string;conversationRef:string;messageRef:string;liveExecution:false;styleRevision:typeof collectionsLiveStyleRevision;agent:'Sara'|'Martín'|'Sofía'}
export type Claim={scopeRef:string;ownerRevision:string;conversationRef:string;inboundRef:string;eventDigest:string;proofRef:string;proofDigest:string;actionKind:'reply'|'document'|'handoff';actionDigest:string;claimedAt:string;claimRef:string}
export type OwnerContext={scopeRef:string;ownerRevision:string;proofDigest:string}
type Reserved={result:'reserved'|'duplicate';outbox_id:string;lease_token:string|null;contact_key:string|null;inbound_at:Date|string|null;inbound_wamid:string|null;reply_text:string|null}
type NativeReceipt={inbound_id:string;conversation_id:string;outbox_id:string;expected_version:number;received_at:Date|string;action_kind:PublicKind;status:string;occurred_at:Date|string;human_queued:boolean}
export type DocumentPlan={kind:'receipt'|'paz-y-salvo';sourceDigest:string;documentDigest:string;fileName:string;caption:string;render():Promise<Uint8Array>}
export type LiveSource={observe(owner:OwnerContext):Promise<NativeRow[]>;observeDispatch?(owner:OwnerContext,matches:(row:NativeRow)=>boolean):Promise<NativeRow[]>;reserve(owner:OwnerContext,row:NativeRow,claim:Claim):Promise<Reserved|null>;presentation?(owner:OwnerContext,outboxId:string,leaseToken:string):Promise<string|null>;start(owner:OwnerContext,outboxId:string,leaseToken:string):Promise<boolean>;finish(owner:OwnerContext,outboxId:string,leaseToken:string,providerId:string|null,uncertain:boolean):Promise<string>;receipt(owner:OwnerContext,claim:Claim):Promise<NativeReceipt|null>;prepareDocument?(owner:OwnerContext,row:NativeRow,exceptOutbox:string|null):Promise<DocumentPlan|null>;attachDocument?(owner:OwnerContext,outboxId:string,leaseToken:string,documentDigest:string,mediaId:string,fileName:string,size:number,bytesDigest:string):Promise<boolean>}
type SendBase={recipient:string;attemptId:string;replyToId?:string;lastInboundAt:Date;cutoverConfirmed:boolean}
export type Provider={verifyConnection:()=>Promise<unknown>;sendText:(input:SendBase&{text:string;presentationText?:string},beforeSend:()=>Promise<void>)=>Promise<{providerMessageId:string;recipient:string}>;uploadMedia?:(input:{bytes:Uint8Array;mimeType:'application/pdf';fileName:string;kind:'document'})=>Promise<{mediaId:string}>;sendMedia?:(input:SendBase&{mediaId:string;caption:string;fileName:string;kind:'document'},beforeSend:()=>Promise<void>)=>Promise<{providerMessageId:string;recipient:string}>;downloadMedia?:(input:{mediaId:string;maxBytes:number})=>Promise<{bytes:Uint8Array;mimeType:string;status:number}>}
export type ObserveResult={status:'observed';turns:{authority:Authority;decision:PublicDecision;receivedAt:string}[]}
export type LiveResult=ObserveResult|{status:'blocked'|'duplicate'|'uncertain'|'accepted'|'delivered'|'read'|'failed';reason?:string;receipt?:{claimRef:string;receiptRef:string;inboundRef:string;actionDigest:string;occurredAt:string;delivery:string;humanQueued:boolean}}
export type ResidentObservationOutcome={healthy:boolean;pendingCount:number;oldestPendingAt:number|null}

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const wamid=/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/
const ref=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(v)
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const iso=(v:Date|string)=>v instanceof Date?v.toISOString():v
const hash=(v:string)=>createHash('sha256').update(v,'utf8').digest('hex')
const exact=(value:unknown,fields:string[])=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field))
const ownerValid=(owner:OwnerContext)=>exact(owner,['scopeRef','ownerRevision','proofDigest'])&&ref(owner.scopeRef)&&ref(owner.ownerRevision)&&sha(owner.proofDigest)
const unavailable=(reason:string):LiveResult=>({status:'blocked',reason})
function claimValid(claim:Claim){
  return exact(claim,['scopeRef','ownerRevision','conversationRef','inboundRef','eventDigest','proofRef','proofDigest','actionKind','actionDigest','claimedAt','claimRef'])&&
    [claim.scopeRef,claim.ownerRevision,claim.conversationRef,claim.inboundRef,claim.proofRef,claim.claimRef].every(ref)&&
    [claim.eventDigest,claim.proofDigest,claim.actionDigest].every(sha)&&['reply','document','handoff'].includes(claim.actionKind)&&utc(claim.claimedAt)
}
const decisionType:Record<PublicKind,{type:PublicDecision['type'];reason:string}>={
  sales:{type:'commercial-reply',reason:'phone-purchase-inquiry'},
  greeting:{type:'public-greeting',reason:'social-greeting'},thanks:{type:'public-acknowledgement',reason:'social-thanks'},
  clarification:{type:'public-clarification',reason:'social-clarification'},'request-document':{type:'request-document',reason:'credit-support'},'payment-help':{type:'show-payment-instructions',reason:'official-portal'},balance:{type:'show-balance',reason:'verified-finser'},document:{type:'offer-official-document',reason:'verified-finser-document'},handoff:{type:'human-review',reason:'unknown'}
}
const resumeContextReplies={
  thanks:Object.values(resumeContextCopy).map(entry=>entry.thanks),
  clarification:Object.values(resumeContextCopy).map(entry=>entry.clarification),
}
const publicReplies:Record<PublicKind,readonly string[]>={
  sales:Object.values(sofiaCommercialCopy),
  greeting:['¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenos días! Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenas tardes! Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenas noches! Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Hola! Soy Sara, del equipo de FINSER PAY. Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenos días! Soy Sara, del equipo de FINSER PAY. Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenas tardes! Soy Sara, del equipo de FINSER PAY. Cuéntame, ¿qué necesitas revisar de tu crédito?','¡Buenas noches! Soy Sara, del equipo de FINSER PAY. Cuéntame, ¿qué necesitas revisar de tu crédito?',...saraNaturalGreetings],
  thanks:['¡Con gusto! Aquí estamos para ayudarte.',...resumeContextReplies.thanks],
  clarification:['¡Aquí estoy! Cuéntame, ¿qué necesitas revisar de tu crédito?',saraPublicMenu,saraPublicContinue,saraPublicRecovery,saraCreditLookupUnverified,saraTerminalCreditDenial,saraExtensionLimit,saraGeneralExtension,saraDocumentAcknowledged,saraReportedPaymentCopy,saraCorrectedDocumentPrompt,'Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?',...resumeContextReplies.clarification],
  'request-document':['Escríbeme la cédula correcta, sin puntos ni espacios.','Claro, compárteme tu número de cédula para revisar tu crédito.',saraCorrectedDocumentPrompt,...Object.values(saraPayoffGuidance)],
  'payment-help':[saraPaymentHelp],
  balance:[],document:['Comprobante del pago registrado en FINSER PAY.','Tus últimos recibos de pago registrados en FINSER PAY.','Tu certificado de paz y salvo emitido por FINSER PAY.'],
  handoff:['Quiero ayudarte con esto. Voy a solicitar que un asesor revise tu mensaje.','Recibí tu mensaje. Voy a solicitar que un asesor revise tu caso.','No logré confirmar tu crédito. Voy a solicitar que un asesor te ayude a revisarlo.','Voy a solicitar que un asesor revise tu documento y te ayude.',saraImageHandoff]
}
// Use the actual outward identity recorded by the outbox. Martín verifies internally.
export function signedCollectionsCopy(body:string,kind?:PublicKind){
  const prefix=kind==='sales'?'*Sofía · MOVIL AI:*\n':'*Sara · FINSER PAY:*\n'
  return body.startsWith(prefix)?body:prefix+body
}
function timeWindow(row:NativeRow,now:Date){
  const observedAt=iso(row.observed_at),validUntil=iso(row.valid_until),receivedAt=iso(row.inbound_at),at=now.toISOString()
  return utc(observedAt)&&utc(validUntil)&&utc(receivedAt)&&receivedAt<=at&&observedAt<=at&&at<validUntil&&
    now.getTime()-Date.parse(observedAt)<=120_000&&Date.parse(validUntil)-Date.parse(observedAt)<=120_000
}
function decisionFor(row:NativeRow,authority:Authority):PublicDecision{
  const metadata=decisionType[row.action_kind]
  const agent=row.action_kind==='sales'?'Sofía':row.action_kind==='balance'||row.action_kind==='document'?'Martín':'Sara'
  return {...metadata,message:row.reply_text,conversationRef:authority.conversationRef,messageRef:authority.inboundRef,liveExecution:false,styleRevision:collectionsLiveStyleRevision,agent}
}
const voiceCopies:Partial<Record<PublicKind,readonly string[]>>={
  sales:[
    '¡Claro! Para revisar la cuota inicial del iPhone 13, ¿qué capacidad de almacenamiento prefieres?',
    '¡Claro! Te ayudo a consultar la cuota inicial del equipo. ¿En qué ciudad estás?',
    'Con gusto te ayudo con la cuota inicial del equipo. ¿Qué versión o capacidad estás buscando?',
    'Soy Sofía, de ventas. ¿Qué marca o modelo de celular estás buscando?',
  ],
  clarification:[
    'Recibí tu audio, pero no lo pude entender con claridad. ¿Puedes escribir tu consulta?',
    'Te escuché. ¿Me confirmas qué necesitas para ayudarte mejor?',
    'Entendí tu consulta. Para revisar un crédito, recibo o prórroga de forma segura, escribe tu solicitud y continúa con la verificación del chat.',
  ],
}
type RoutingOptions={learningEnabled?:boolean;commercialEnabled?:boolean;voiceEnabled?:boolean;modelEnabled?:boolean;daptaEnabled?:boolean;daptaContextEnabled?:boolean;birthyearEnabled?:boolean}
// The database regenerates this reply from the active catalog row when it
// reserves a turn and immediately before the POST. This check limits its form.
const iphoneVariant=/^(iPhone (?:[6-9]|1[0-9])(?: (?:Pro Max|Pro|Plus|mini))?)(?: de (?:32|64|128|256|512|1024) GB| de [12] TB)?(?: CPO| nuevo| de exhibición)?$/
const androidModel=/^(?:SAMSUNG|XIAOMI|REDMI|MOTOROLA|HUAWEI|HONOR|OPPO|INFINIX|TECNO|VIVO|REALME|POCO)(?: [A-Z0-9]{1,12}){1,8}$/
function singleCatalogModel(label:string){
  return iphoneVariant.test(label)||(label.length<=70&&androidModel.test(label)&&/\d/.test(label)&&!/\d{5}/.test(label))
}
function catalogPesos(value:string){
  if(!/^[1-9]\d{0,2}(?:\.\d{3}){0,2}$/.test(value))return false
  const amount=Number(value.replaceAll('.',''))
  return amount<=99_999_999&&amount.toLocaleString('es-CO')===value
}
function validCommercialPrice(message:string){
  if(message.length>450||message.includes('\r'))return false
  const single=/^El precio base del ([^\n:]+) en FINSER PAY es \$([\d.]+)\.(?: ¿Lo quieres de contado o financiado\?)?$/.exec(message)
  if(single)return single[0]===message&&singleCatalogModel(single[1])&&catalogPesos(single[2])
  const lines=message.split('\n')
  if((lines.length!==4&&lines.length!==5)||lines.at(-1)!=='¿Cuál te interesa?')return false
  const family=/^Precios base de FINSER PAY para ([^:]+):$/.exec(lines[0])?.[1]
  if(!family||iphoneVariant.exec(family)?.[1]!==family)return false
  const labels=new Set<string>()
  for(const line of lines.slice(1,-1)){
    const item=/^• ([^:]+): \$([\d.]+)$/.exec(line)
    if(!item||iphoneVariant.exec(item[1])?.[1]!==family||!catalogPesos(item[2])||labels.has(item[1]))return false
    labels.add(item[1])
  }
  return true
}
function validRow(row:NativeRow,now:Date,options:RoutingOptions){
  if(isRetiredSaraImageCopy(row.reply_text)||row.reply_text===saraReportedPaymentNativeMarker)return false
  if(row.action_kind==='sales'&&options.commercialEnabled!==true)return false
  if(row.reply_text===saraImageHandoff&&(row.action_kind!=='handoff'||row.source_digest!==undefined||row.document_digest!==undefined))return false
  if(resumeContextReplies.thanks.includes(row.reply_text)||resumeContextReplies.clarification.includes(row.reply_text)){
    if((row.action_kind!=='thanks'&&row.action_kind!=='clarification')||!resumeContextReplies[row.action_kind].includes(row.reply_text)||
      row.source_digest!==undefined||row.document_digest!==undefined)return false
  }
  const sessionNotice=row.reply_text===saraVerificationGuide||row.reply_text===saraReadDelayed||row.reply_text===saraReadLogoutCopy
  if((saraBirthyearCopies.includes(row.reply_text)||sessionNotice)&&
    (row.action_kind!=='clarification'||options.birthyearEnabled!==true))return false
  return uuid.test(row.inbound_id)&&uuid.test(row.conversation_id)&&Number.isSafeInteger(row.conversation_version)&&row.conversation_version>0&&
    ref(row.proof_ref)&&timeWindow(row,now)&&Object.hasOwn(publicReplies,row.action_kind)&&
    (row.action_kind==='balance'?sha(row.source_digest)&&row.document_digest===undefined&&row.reply_text.length>=8&&row.reply_text.length<=2000:
      row.action_kind==='document'?sha(row.source_digest)&&sha(row.document_digest)&&publicReplies.document.includes(row.reply_text):
      row.document_digest===undefined&&(row.source_digest===undefined||row.action_kind==='handoff'&&sha(row.source_digest))&&(
        publicReplies[row.action_kind].includes(row.reply_text)||
        options.birthyearEnabled===true&&row.action_kind==='clarification'&&saraBirthyearCopies.includes(row.reply_text)||
        options.birthyearEnabled===true&&row.action_kind==='clarification'&&sessionNotice||
        options.birthyearEnabled===true&&row.action_kind==='request-document'&&(row.reply_text===saraMenuDocument||row.reply_text===saraGreetingDocument)||
        options.birthyearEnabled===true&&row.action_kind==='clarification'&&saraVerifiedServiceCopies.includes(row.reply_text)||
        options.daptaContextEnabled===true&&row.action_kind==='clarification'&&(Object.values(saraDaptaContextCopies) as readonly string[]).includes(row.reply_text)||
        options.voiceEnabled===true&&voiceCopies[row.action_kind]?.includes(row.reply_text)===true||
        options.modelEnabled===true&&saraEconomicVariant(row.action_kind,row.reply_text)||
        options.daptaEnabled===true&&saraDaptaSocialReply(row.action_kind,row.reply_text)||
        options.daptaEnabled===true&&row.action_kind==='sales'&&sofiaDaptaSalesReply(row.reply_text)||
        row.action_kind==='sales'&&validCommercialPrice(row.reply_text)||
        options.learningEnabled===true&&['greeting','clarification','request-document','payment-help'].includes(row.action_kind)&&
          learningCatalog.some(entry=>entry.kind===row.action_kind&&entry.alternative===row.reply_text&&publicReplies[row.action_kind].includes(entry.baseline))))
}
let nextDiagnostic=0
function reportHeld(stage:string){
  if(Date.now()<nextDiagnostic)return
  nextDiagnostic=Date.now()+60000
  console.warn('[collections-resident] held',stage)
}
export function createCollectionsLiveExecutor(input:RoutingOptions&{enabled:boolean;source:LiveSource;provider:Provider;referenceKey:Uint8Array;clock?:()=>Date;providerPause?:{retryAt:number};onResidentObservation?:(outcome:ResidentObservationOutcome)=>void}){
  if(input.referenceKey.byteLength!==32||input.referenceKey.every(v=>v===0))throw Error('Invalid live reference key.')
  function reportObservation(outcome:ResidentObservationOutcome){
    try{input.onResidentObservation?.(outcome)}catch{/* Supervision cannot interrupt dispatch. */}
  }
  const now=input.clock??(()=>new Date())
  // This is only a local work throttle based on the provider's authoritative
  // durable rate-limit error. Any actual provider request still uses its
  // fresh shared WABA guard, including after this deadline.
  const providerPause=input.providerPause??{retryAt:0}
  const providerPaused=()=>now().getTime()<providerPause.retryAt
  function rememberProviderPause(error:unknown){
    if(!error||typeof error!=='object'||!('code' in error)||error.code!=='META_RATE_LIMITED'||
      !('retryAt' in error)||typeof error.retryAt!=='number'||!Number.isSafeInteger(error.retryAt)||error.retryAt<=now().getTime())return false
    providerPause.retryAt=Math.max(providerPause.retryAt,error.retryAt)
    return true
  }
  const opaque=(owner:OwnerContext,purpose:string,value:string)=>createHmac('sha256',input.referenceKey).update(JSON.stringify(['finser-movil-live-v1',owner.scopeRef,owner.ownerRevision,purpose,value])).digest('hex')
  function project(owner:OwnerContext,row:NativeRow,at:Date){
    const authority:Authority={scopeRef:owner.scopeRef,owner:'movil-exclusive-confirmed',mode:'live',sender:collectionsLiveSender,dianaPaused:true,nativeReplyReserved:false,
      ownerRevision:owner.ownerRevision,conversationRef:opaque(owner,'conversation',row.conversation_id),inboundRef:opaque(owner,'inbound',row.inbound_id),
      eventDigest:opaque(owner,'event',JSON.stringify([row.inbound_id,row.conversation_id,row.conversation_version,iso(row.inbound_at),row.action_kind,row.reply_text,row.source_digest??null,row.document_digest??null])),
      proofRef:row.proof_ref,proofDigest:owner.proofDigest,observedAt:at.toISOString(),validUntil:iso(row.valid_until)}
    return {authority,decision:decisionFor(row,authority),receivedAt:iso(row.inbound_at)}
  }
  async function receipt(owner:OwnerContext,claim:Claim):Promise<LiveResult>{
    const stored=await input.source.receipt(owner,claim)
    if(!stored||!uuid.test(stored.outbox_id)||!uuid.test(stored.inbound_id)||!uuid.test(stored.conversation_id)||
      opaque(owner,'inbound',stored.inbound_id)!==claim.inboundRef||opaque(owner,'conversation',stored.conversation_id)!==claim.conversationRef)return unavailable('receipt-unavailable')
    const occurredAt=iso(stored.occurred_at)
    if(!utc(occurredAt)||occurredAt<claim.claimedAt||occurredAt>now().toISOString())return unavailable('receipt-time')
    const status=['accepted','sent','delivered','read','failed','uncertain'].includes(stored.status)?stored.status:'unknown'
    const effectiveStatus=status==='sent'?'accepted':status==='unknown'?'uncertain':status
    return {status:effectiveStatus as 'accepted'|'delivered'|'read'|'failed'|'uncertain',
      receipt:{claimRef:claim.claimRef,receiptRef:opaque(owner,'receipt',JSON.stringify([stored.outbox_id,status,occurredAt])),
        inboundRef:claim.inboundRef,actionDigest:claim.actionDigest,occurredAt,delivery:status,humanQueued:stored.human_queued===true}}
  }
  return {
    async observe(owner:OwnerContext):Promise<LiveResult>{
      if(!input.enabled||!ownerValid(owner))return unavailable('live-off')
      try{
        const rows=await input.source.observe(owner),at=now()
        if(rows.length>20||rows.some(row=>!validRow(row,at,input)))return unavailable('source-invalid')
        return {status:'observed',turns:rows.map(row=>project(owner,row,at))}
      }catch{return unavailable('observation-unavailable')}
    },
    async dispatch(owner:OwnerContext,claim:Claim,decision:PublicDecision):Promise<LiveResult>{
      if(!input.enabled||!ownerValid(owner)||!claimValid(claim)||claim.scopeRef!==owner.scopeRef||claim.ownerRevision!==owner.ownerRevision||claim.proofDigest!==owner.proofDigest)return unavailable('authority')
      try{
        const matches=(value:NativeRow)=>opaque(owner,'inbound',value.inbound_id)===claim.inboundRef
        const rows=await (input.source.observeDispatch?input.source.observeDispatch(owner,matches):input.source.observe(owner)),at=now()
        const row=rows.find(matches)
        if(!row)return receipt(owner,claim)
        if(!validRow(row,at,input)||claim.claimedAt>at.toISOString()||claim.claimedAt<iso(row.observed_at))return unavailable('source-invalid')
        const projected=project(owner,row,at),expected=projected.decision,authority=projected.authority
        if(claim.proofRef!==authority.proofRef||claim.eventDigest!==authority.eventDigest||claim.conversationRef!==authority.conversationRef||
          claim.actionKind!==(row.action_kind==='handoff'?'handoff':row.action_kind==='document'?'document':'reply')||hash(JSON.stringify(expected))!==claim.actionDigest||!isDeepStrictEqual(decision,expected))return unavailable('decision-mismatch')
        const imageHandoff=row.action_kind==='handoff'&&row.reply_text===saraImageHandoff
        // The native image reservation queues the review independently of
        // WhatsApp connectivity. No other action changes its transport order.
        if(!imageHandoff&&providerPaused())return unavailable('provider-rate-limited')
        if(!imageHandoff)await input.provider.verifyConnection()
        const reservation=await input.source.reserve(owner,row,claim)
        if(!reservation)return unavailable('reservation-blocked')
        if(reservation.result==='duplicate')return receipt(owner,claim)
        const {outbox_id:outboxId,lease_token:leaseToken,contact_key:contactKey,inbound_at:inboundAt,inbound_wamid:inboundWamid,reply_text:replyText}=reservation
        if(!uuid.test(outboxId)||!leaseToken||!uuid.test(leaseToken)||!contactKey||!inboundAt||typeof inboundWamid!=='string'||(inboundWamid!==''&&!wamid.test(inboundWamid))||replyText!==expected.message||iso(inboundAt)!==projected.receivedAt)return unavailable('reservation-invalid')
        let started=false
        try{
          if(imageHandoff)await input.provider.verifyConnection()
          // A verified edit event is not a quotable WhatsApp message. Only the native reservation can omit its context.
          const base:SendBase={recipient:contactKey,attemptId:outboxId,...(inboundWamid!==''?{replyToId:inboundWamid}:{}),lastInboundAt:new Date(inboundAt),cutoverConfirmed:true}
          // The canonical decision, action hash and button/document semantics
          // never change. Only the database-sealed presentation of this exact
          // lease can be displayed to a customer. A failed seal cannot be sent.
          const presentation=row.action_kind!=='sales'&&!isSaraPersistedCreditStatusCopy(replyText)&&!(row.action_kind==='balance'&&isSaraPayInstallmentCopy(replyText))&&input.source.presentation?await input.source.presentation(owner,outboxId,leaseToken):null
          if(presentation!==null&&(!presentation.trim()||presentation.length>2000||isRetiredSaraImageCopy(presentation)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(presentation)||
            (row.action_kind==='document'&&presentation!==replyText)))throw Error('Presentation changed.')
          const visible=presentation!==null&&presentation!==replyText?signedCollectionsCopy(presentation,row.action_kind):null
          const beforeSend=async()=>{
            if(started||!await input.source.start(owner,outboxId,leaseToken))throw Error('Owner or turn changed.')
            started=true
          }
          let confirmation
          if(row.action_kind==='document'){
            if(!input.source.prepareDocument||!input.source.attachDocument||!input.provider.uploadMedia||!input.provider.sendMedia||!row.document_digest)throw Error('Document unavailable.')
            const plan=await input.source.prepareDocument(owner,row,outboxId)
            if(!plan||plan.documentDigest!==row.document_digest||plan.sourceDigest!==row.source_digest||plan.caption!==replyText)throw Error('Document changed.')
            const bytes=await plan.render()
            if(bytes.length<8||bytes.length>10*1024*1024||Buffer.from(bytes.subarray(0,5)).toString()!=='%PDF-')throw Error('Invalid document.')
            const fresh=await input.source.prepareDocument(owner,row,outboxId)
            if(!fresh||fresh.documentDigest!==row.document_digest)throw Error('Document changed.')
            const upload=await input.provider.uploadMedia({bytes,mimeType:'application/pdf',fileName:plan.fileName,kind:'document'})
            if(!/^[0-9]{5,40}$/.test(upload.mediaId)||!await input.source.attachDocument(owner,outboxId,leaseToken,row.document_digest,upload.mediaId,plan.fileName,bytes.length,createHash('sha256').update(bytes).digest('hex')))throw Error('Document attachment changed.')
            confirmation=await input.provider.sendMedia({...base,mediaId:upload.mediaId,caption:signedCollectionsCopy(replyText),fileName:plan.fileName,kind:'document'},async()=>{
              const latest=await input.source.prepareDocument!(owner,row,outboxId)
              if(!latest||latest.documentDigest!==row.document_digest||latest.sourceDigest!==row.source_digest)throw Error('Document changed.')
              await beforeSend()
            })
          }else confirmation=await input.provider.sendText({...base,text:signedCollectionsCopy(replyText,row.action_kind),...(visible?{presentationText:visible}:{})},beforeSend)
          if(!started||!confirmation?.providerMessageId||!wamid.test(confirmation.providerMessageId)||confirmation.recipient!==contactKey)throw Error('Provider confirmation missing.')
          await input.source.finish(owner,outboxId,leaseToken,confirmation.providerMessageId,false)
        }catch(error){
          rememberProviderPause(error)
          // Never reattempt an ambiguous POST. Native webhook can reconcile it.
          await input.source.finish(owner,outboxId,leaseToken,null,started).catch(()=>undefined)
        }
        return receipt(owner,claim)
      }catch(e){
        if(rememberProviderPause(e))return unavailable('provider-rate-limited')
        const code=(e as {code?:unknown})?.code
        if(typeof code==='string'&&/^[0-9A-Z]{5}$/.test(code))reportHeld('db-'+code)
        return unavailable('dispatch-unavailable')
      }
    },
    /** The resident FINSER worker reserves only a decision freshly projected
     * by this same executor. HTTP callers cannot forge this internal claim. */
    async tick(owner:OwnerContext){
      const observation=await this.observe(owner)
      if(observation.status!=='observed'){
        reportHeld(observation.reason??'observe')
        reportObservation({healthy:false,pendingCount:0,oldestPendingAt:null})
        return {observed:0,accepted:0,held:1}
      }
      let accepted=0,held=0,oldestPendingAt:number|null=null
      for(const {authority,decision,receivedAt} of observation.turns){
        const claim:Claim={scopeRef:owner.scopeRef,ownerRevision:owner.ownerRevision,proofDigest:owner.proofDigest,proofRef:authority.proofRef,conversationRef:authority.conversationRef,inboundRef:authority.inboundRef,
          eventDigest:authority.eventDigest,actionKind:decision.type==='human-review'?'handoff':decision.type==='offer-official-document'?'document':'reply',actionDigest:hash(JSON.stringify(decision)),claimedAt:now().toISOString(),claimRef:opaque(owner,'claim',authority.inboundRef)}
        // Keep reporting pending work and admitting image reviews, but avoid
        // another database dispatch projection for every ordinary turn while
        // the provider has already declared a pause.
        const result=providerPaused()&&!(decision.type==='human-review'&&decision.message===saraImageHandoff)
          ?unavailable('provider-rate-limited'):await this.dispatch(owner,claim,decision)
        if(result.status==='accepted'||result.status==='delivered'||result.status==='read')accepted++
        else {
          held++
          const pendingAt=Date.parse(receivedAt)
          if(Number.isFinite(pendingAt))oldestPendingAt=oldestPendingAt===null?pendingAt:Math.min(oldestPendingAt,pendingAt)
          reportHeld(result.status==='blocked'?result.reason??'blocked':result.status)
        }
      }
      reportObservation({healthy:true,pendingCount:held,oldestPendingAt})
      return{observed:observation.turns.length,accepted,held}
    },
    async receipt(owner:OwnerContext,claim:Claim):Promise<LiveResult>{
      if(!input.enabled||!ownerValid(owner)||!claimValid(claim)||claim.scopeRef!==owner.scopeRef||claim.ownerRevision!==owner.ownerRevision||claim.proofDigest!==owner.proofDigest)return unavailable('authority')
      try{return await receipt(owner,claim)}catch{return unavailable('receipt-unavailable')}
    }
  }
}
