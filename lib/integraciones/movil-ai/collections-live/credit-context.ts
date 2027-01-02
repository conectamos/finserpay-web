import {createHmac} from 'node:crypto'
import {attentionCreditIsRegistered} from '../../../atencion-classification'
import type {OwnerContext} from './executor'
import type {PaymentProofDescriptor} from './payment-proof'
import {parseHypotheticalPayment,projectHypotheticalPayment,type HypotheticalPayment,type HypotheticalPaymentProjection} from './hypothetical-payment'
import {isSafeHolderFirstName} from './public-copy'

type PlanInput={planCapitalVigente:unknown;montoCredito:number;valorCuota:number;plazoMeses:number|null;frecuenciaPago:string;fechaPrimerPago:string|null;fechaProximoPago:string|null;abonos:Array<{valor:number;fechaAbono:string}>;today:Date;settled:boolean}
type Plan={estadoPago:'AL_DIA'|'MORA'|'PAGADO';saldoPendiente:number;nextInstallment:{saldoPendiente:number;fechaVencimiento:string}|null;installments:Array<{saldoPendiente:number;estaEnMora:boolean;fechaVencimiento?:string}>}
type PayoffTerms={saldoBaseFinanciado:number;valorInteres:number;valorFianza:number}
export type PlanPorts={build(input:PlanInput):Plan;verifyCapitalSnapshot(value:unknown):boolean;payoff(input:PlanInput & PayoffTerms):{eligible:boolean;capitalPendiente:number;saldoObligacion:number}}
export type HolderReadPort={read(owner:OwnerContext,inboundId:string):Promise<unknown>}
type AppliedPayment={fecha:string;valor:number}
type DeviceLock={mora:boolean|null;robo:boolean|null}
export type BalanceSupportTopic='installment-count'|'payoff'|'next-payment'|'pay-installment'|'payment-history'|'payment-status'|'balance'|'status'|'credit-list'|'device-lock'|'hypothetical-payment'|'financing-cost'
const balanceSupportTopics:readonly BalanceSupportTopic[]=['installment-count','payoff','next-payment','pay-installment','payment-history','payment-status','balance','status','credit-list','device-lock','hypothetical-payment','financing-cost']
function isBalanceSupportTopic(value:unknown):value is BalanceSupportTopic{
  return typeof value==='string'&&balanceSupportTopics.includes(value as BalanceSupportTopic)
}
export type CreditProjection={cuotasPendientes:number;cuotasVencidas:number;valorCuotaPendiente:number;ultimoAbono:AppliedPayment|null;ultimosAbonos:AppliedPayment[];deviceLock:DeviceLock|null;creditRef:string;folio:string;estado:'AL_DIA'|'MORA'|'PAGADO';saldoPendiente:number;saldoVencido:number;valorAPagar:number;fechaVencimiento:string|null;capitalLiquidacion:number|null;pagos:Array<{reference:string;status:'ACREDITADO'}>;pazYSalvoElegible:boolean
  planPendiente?:AppliedPayment[]
  historialAbonos?:AppliedPayment[]
  pagosVerificables?:AppliedPayment[]
  hypotheticalPayment?:HypotheticalPaymentProjection
}
export type ContactAccess='primary'|'additional'|'session'
type Context={status:'ready';contactAccess:ContactAccess;canExtend:boolean;inboundRef:string;currentDocumentRef:string;nativeDigest:string|null;intent:'balance'|'receipt'|'paz-y-salvo';supportTopic:BalanceSupportTopic|null;reportedPayment?:true;paymentProof?:PaymentProofDescriptor;paymentClaimText?:string;context:{environment:'production';identity:{conversationRef:string;holderRef:string;documentRef:string;proofRef:string;purpose:'credit-support';verifiedAt:string;validUntil:string;verified:true;revoked:false};source:{kind:'official-finser';requestRef:string;sourceDigest:string;conversationRef:string;holderRef:string;documentRef:string;identityProofRef:string;observedAt:string;validUntil:string;ok:true;encontrado:true;estado:'AL_DIA'|'MORA'|'PAGADO';creditos:CreditProjection[];paymentMethods:[];documents:[]};existingPaymentAutomation:{active:boolean;verified:false}}}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const ref=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value)
const exact=(value:unknown,fields:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k))
const instant=(value:unknown)=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null
const dateOnly=(value:unknown)=>{
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}/.test(value))return null
  const day=value.slice(0,10),date=new Date(day+'T00:00:00.000Z')
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,10)===day?day:null
}
const money=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&Number.isSafeInteger(Math.round(value*100))&&value>=0&&Math.abs(Math.round(value*100)-value*100)<0.000001
const positiveId=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>0
// GENERADO has a separate historical-import contract and cannot be admitted
// as an ordinary financial record solely because it is registered.
export function regularCollectionsCreditState(value:unknown):value is string{
  return typeof value==='string'&&value.trim().toUpperCase()!=='GENERADO'&&attentionCreditIsRegistered({estado:value})
}
const round=(value:number)=>Math.round(value*100)/100
function paymentProofHash(value:unknown):string|null|undefined{
  if(value===null)return null
  if(typeof value!=='string')return undefined
  if(/^[a-f0-9]{64}$/i.test(value))return value.toLowerCase()
  if(!/^[A-Za-z0-9+/]{43}=$/.test(value))return undefined
  const bytes=Buffer.from(value,'base64')
  return bytes.length===32&&bytes.toString('base64')===value?bytes.toString('hex'):undefined
}
function unavailable(reason:string):{status:'blocked';temporary?:true}{
  if(reason==='read-error')return{status:'blocked',temporary:true}
  console.warn("collections-read-blocked",reason);return{status:'blocked'}
}

/** A short-lived, server-derived context for one current Meta inbound from
 * a registered phone or an additional contact authorized for one credit.
 * The restricted SQL port returns only plan/payment fields and, for the
 * specific payment instruction, one verified first-name token. Contacts,
 * raw document numbers and original text are never released. This does not
 * issue receipts, paz y salvo, discounts or extensions. */
export function createVerifiedHolderCreditSource(input:{enabled:boolean;reader:HolderReadPort;canonical:PlanPorts;referenceKey:Uint8Array;nativeReceiptFlag?:boolean;birthyearEnabled?:boolean;clock?:()=>Date}){
  if(input.referenceKey.byteLength!==32||input.referenceKey.every(value=>value===0))throw Error('Invalid holder context key.')
  const now=input.clock??(()=>new Date())
  // Bind the internal session identifier to this exact, freshly verified
  // projection. Keep it out of serialized replies, prompts and CRM events.
  const extensionSessions=new WeakMap<Context,string>()
  // A name is needed exclusively to render the authorized payment message.
  // Keep it out of the transferable holder context and all model input.
  const paymentNames=new WeakMap<Context,string>()
  const opaque=(owner:OwnerContext,purpose:string,value:string)=>createHmac('sha256',input.referenceKey).update(JSON.stringify(['finser-movil-live-v1',owner.scopeRef,owner.ownerRevision,purpose,value])).digest('hex')
  function credit(owner:OwnerContext,value:unknown,at:Date,balance:boolean,deviceRequested:boolean,topic:BalanceSupportTopic|null,hypotheticalPayment:HypotheticalPayment|null):CreditProjection|null{
    const fields=['id','folio','estado','montoCredito','valorCuota','plazoMeses','frecuenciaPago','fechaPrimerPago','fechaProximoPago','pazYSalvoEmitidoAt','planCapitalVigente','abonos']
    const historicalImport=!!value&&typeof value==='object'&&'historicalImport' in value
    if(historicalImport){
      if(!balance||deviceRequested||value.historicalImport!==true)return null
      fields.push('historicalImport')
    }
    if(balance&&value&&typeof value==='object'&&Object.hasOwn(value,'payoffTerms'))fields.push('payoffTerms')
    if(deviceRequested)fields.push('deviceLock')
    if(!exact(value,fields)||
      !positiveId(value.id)||typeof value.folio!=='string'||!/^[A-Za-z0-9_-]{1,80}$/.test(value.folio)||
      typeof value.estado!=='string'||(historicalImport?value.estado.trim().toUpperCase()!=='GENERADO':!regularCollectionsCreditState(value.estado))||!money(value.montoCredito)||!money(value.valorCuota)||
      typeof value.frecuenciaPago!=='string'||!['QUINCENAL','MENSUAL','SEMANAL','CATORCENAL'].includes(value.frecuenciaPago)||!Array.isArray(value.abonos))return null
    const nextDue=dateOnly(value.fechaProximoPago),firstDue=value.fechaPrimerPago===null?nextDue:dateOnly(value.fechaPrimerPago)
    if(value.fechaProximoPago!==null&&!nextDue)return null
    const revised=value.planCapitalVigente!==null
    if(revised&&!input.canonical.verifyCapitalSnapshot(value.planCapitalVigente))return null
    const plazoMeses=value.plazoMeses??1 // Same legacy default as the customer portal.
    if(!revised&&(!firstDue||!positiveId(plazoMeses)||plazoMeses>500||value.montoCredito<=0||value.valorCuota<=0))return null
    const settledAt=value.pazYSalvoEmitidoAt===null?null:instant(value.pazYSalvoEmitidoAt)
    if(value.pazYSalvoEmitidoAt!==null&&!settledAt)return null
    const abonos:Array<{valor:number;fechaAbono:string}>=[],pagos:Array<{reference:string;status:'ACREDITADO'}>=[],seen=new Set<number>(),pagosVerificables:AppliedPayment[]=[]
    // read_bundle orders active, non-annulled entries by fechaAbono and id.
    for(const payment of value.abonos){
      const paymentFields=['id','valor','fechaAbono']
      if(topic==='payment-status'&&payment&&typeof payment==='object'&&Object.hasOwn(payment,'fechaEfectivaPagoVerificada'))paymentFields.push('fechaEfectivaPagoVerificada')
      if(!exact(payment,paymentFields)||!positiveId(payment.id)||!money(payment.valor)||payment.valor<=0||typeof payment.fechaAbono!=='string'||!dateOnly(payment.fechaAbono)||seen.has(payment.id)||
        (paymentFields.includes('fechaEfectivaPagoVerificada')&&typeof payment.fechaEfectivaPagoVerificada!=='boolean'))return null
      seen.add(payment.id);abonos.push({valor:payment.valor,fechaAbono:payment.fechaAbono})
      pagos.push({reference:opaque(owner,'payment',String(payment.id)),status:'ACREDITADO'})
      const recordedAt=Date.parse(payment.fechaAbono)
      if(topic==='payment-status'&&payment.fechaEfectivaPagoVerificada===true&&Number.isFinite(recordedAt)&&recordedAt<=at.getTime())
        pagosVerificables.push({fecha:dateOnly(payment.fechaAbono)!,valor:payment.valor})
    }
    const state=value.estado.trim().toUpperCase()
    const ultimosAbonos=abonos.slice(-3).reverse().map(p=>({fecha:dateOnly(p.fechaAbono)!,valor:p.valor}))
    const ultimoAbono=ultimosAbonos[0]??null
    let deviceLock:DeviceLock|null=null
    if(deviceRequested){
      const lock=value.deviceLock
      if(!exact(lock,['mora','robo'])||(lock.mora!==null&&typeof lock.mora!=='boolean')||(lock.robo!==null&&typeof lock.robo!=='boolean'))return null
      deviceLock={mora:lock.mora,robo:lock.robo}
    }
    const planInput:PlanInput={planCapitalVigente:value.planCapitalVigente,montoCredito:value.montoCredito,valorCuota:value.valorCuota,
      plazoMeses:positiveId(plazoMeses)?plazoMeses:null,frecuenciaPago:value.frecuenciaPago,fechaPrimerPago:firstDue,fechaProximoPago:nextDue,
      abonos,today:at,settled:settledAt!==null||state==='PAZ_Y_SALVO'}
    const plan=input.canonical.build(planInput)
    if(!plan||!['AL_DIA','MORA','PAGADO'].includes(plan.estadoPago)||!money(plan.saldoPendiente)||!Array.isArray(plan.installments)||
      plan.installments.some(item=>!money(item.saldoPendiente)||typeof item.estaEnMora!=='boolean'))return null
    const saldoVencido=round(plan.installments.reduce((sum,item)=>sum+(item.estaEnMora?item.saldoPendiente:0),0)),proxima=plan.saldoPendiente>0?plan.nextInstallment:null
    if(saldoVencido>plan.saldoPendiente||plan.estadoPago==='MORA'&&saldoVencido<=0||plan.estadoPago==='PAGADO'&&(plan.saldoPendiente>0||saldoVencido>0)||
      plan.saldoPendiente>0&&(!proxima||!money(proxima.saldoPendiente)||!dateOnly(proxima.fechaVencimiento)))return null
    const valorAPagar=plan.estadoPago==='MORA'?saldoVencido:proxima?.saldoPendiente??0
    let capitalLiquidacion:number|null=null
    let payoffTerms:PayoffTerms|null=null
    if(fields.includes('payoffTerms')){
      const terms=value.payoffTerms
      if(!exact(terms,['saldoBaseFinanciado','valorInteres','valorFianza'])||
        !money(terms.saldoBaseFinanciado)||!money(terms.valorInteres)||!money(terms.valorFianza))return null
      payoffTerms={saldoBaseFinanciado:terms.saldoBaseFinanciado,valorInteres:terms.valorInteres,valorFianza:terms.valorFianza}
      const quote=input.canonical.payoff({...planInput,...payoffTerms})
      if(quote.eligible){
        if(!money(quote.capitalPendiente)||quote.capitalPendiente<=0||quote.saldoObligacion!==plan.saldoPendiente||quote.capitalPendiente>quote.saldoObligacion)return null
        capitalLiquidacion=quote.capitalPendiente
      }
    }
    // Project date and amount only for the requested, authorized answer.
    // Never recalculate a date from the customer’s usual collection cycle.
    const pendientes=plan.installments.filter(i=>i.saldoPendiente>0)
    const details:Pick<CreditProjection,'planPendiente'|'historialAbonos'|'pagosVerificables'|'hypotheticalPayment'>={}
    if(topic==='payment-history'){
      details.historialAbonos=abonos.map(p=>({fecha:dateOnly(p.fechaAbono)!,valor:p.valor})).reverse()
    }
    if(topic==='installment-count'&&pendientes.every(i=>dateOnly(i.fechaVencimiento))){
      details.planPendiente=pendientes.map(i=>({fecha:dateOnly(i.fechaVencimiento)!,valor:i.saldoPendiente}))
    }
    if(topic==='payment-status')details.pagosVerificables=pagosVerificables
    if(hypotheticalPayment)details.hypotheticalPayment=projectHypotheticalPayment(hypotheticalPayment,planInput,plan,payoffTerms,capitalLiquidacion,input.canonical)
    return{...details,cuotasPendientes:pendientes.length,creditRef:opaque(owner,'credit',String(value.id)),folio:value.folio,estado:plan.estadoPago,saldoPendiente:plan.saldoPendiente,saldoVencido,
      cuotasVencidas:plan.installments.filter(i=>i.estaEnMora&&i.saldoPendiente>0).length,valorCuotaPendiente:proxima?.saldoPendiente??0,
      valorAPagar,fechaVencimiento:proxima?.fechaVencimiento??null,capitalLiquidacion,pagos,ultimoAbono,ultimosAbonos,deviceLock,pazYSalvoElegible:settledAt!==null&&plan.saldoPendiente===0}
  }
  return {
    extensionSessionFor(verified:Context){return extensionSessions.get(verified)},
    paymentNameFor(verified:Context){return paymentNames.get(verified)??null},
    async read(owner:OwnerContext,inboundId:string,requestRef:string):Promise<Context|ReturnType<typeof unavailable>>{
      if(!input.enabled||!ref(owner.scopeRef)||!ref(owner.ownerRevision)||!/^[a-f0-9]{64}$/.test(owner.proofDigest)||!uuid.test(inboundId)||!ref(requestRef))return unavailable('context')
      try{
        const bundle=await input.reader.read(owner,inboundId),at=now()
        const fields=['conversationId','inboundId','version','receivedAt','proofRef','ownerObservedAt','validUntil','credits','intent']
        if(bundle&&typeof bundle==='object'&&'intent' in bundle&&bundle.intent==='receipt'&&'receiptLimit' in bundle&&bundle.receiptLimit===3)fields.push('receiptLimit')
        const nativeDigest=bundle&&typeof bundle==='object'&&'nativeDigest' in bundle&&typeof bundle.nativeDigest==='string'&&/^[a-f0-9]{64}$/.test(bundle.nativeDigest)?bundle.nativeDigest:null
        const reportedPayment=!!bundle&&typeof bundle==='object'&&'reportedPayment' in bundle&&bundle.reportedPayment===true&&'intent' in bundle&&bundle.intent==='receipt'&&nativeDigest!==null&&!('receiptLimit' in bundle)
        if(reportedPayment)fields.push('reportedPayment')
        let grantRef:string|null=null
        let sessionRef:string|null=null
        let historicalExtension=false
        let canExtend=true
        let supportTopic:BalanceSupportTopic|null=null
        let holderFirstName:string|null=null
        let hypotheticalPayment:HypotheticalPayment|null=null
        let paymentProof:PaymentProofDescriptor|undefined
        let paymentClaimText:string|undefined
        if(bundle&&typeof bundle==='object'&&'supportTopic' in bundle){
          if(!isBalanceSupportTopic(bundle.supportTopic)||!nativeDigest||!('intent' in bundle)||bundle.intent!=='balance')return unavailable('support-topic')
          supportTopic=bundle.supportTopic
          fields.push('supportTopic')
        }
        if(supportTopic==='pay-installment'){
          if(!bundle||typeof bundle!=='object'||!('holderFirstName' in bundle)||
            (bundle.holderFirstName!==null&&!isSafeHolderFirstName(bundle.holderFirstName)))return unavailable('payment-name')
          holderFirstName=bundle.holderFirstName
          fields.push('holderFirstName')
        }
        if(bundle&&typeof bundle==='object'&&'hypotheticalPayment' in bundle){
          hypotheticalPayment=parseHypotheticalPayment(bundle.hypotheticalPayment)
          if(supportTopic!=='hypothetical-payment'||!nativeDigest||!hypotheticalPayment)return unavailable('hypothetical-payment')
          fields.push('hypotheticalPayment')
        }
        if(bundle&&typeof bundle==='object'&&'historicalExtension' in bundle){
          if(bundle.historicalExtension!==true||!nativeDigest||supportTopic!==null)return unavailable('historical-extension')
          historicalExtension=true
          fields.push('historicalExtension')
        }
        if(bundle&&typeof bundle==='object'&&'paymentProof' in bundle){
          const proof=bundle.paymentProof
          if(supportTopic!=='payment-status'||!exact(proof,['mediaId','mimeType','sha256'])||typeof proof.mediaId!=='string'||!/^[0-9]{5,30}$/.test(proof.mediaId)||
            (proof.mimeType!=='image/jpeg'&&proof.mimeType!=='image/png'))return unavailable('payment-proof')
          const sha256=paymentProofHash(proof.sha256)
          if(sha256===undefined)return unavailable('payment-proof')
          paymentProof={mediaId:proof.mediaId,mimeType:proof.mimeType,sha256}
          fields.push('paymentProof')
        }
        if(bundle&&typeof bundle==='object'&&'paymentClaimText' in bundle){
          if(supportTopic!=='payment-status'||typeof bundle.paymentClaimText!=='string'||!/^validar (?:el )?pago del \d{2}\/\d{2}\/\d{4} por \$?[\d., ]{1,24}$/i.test(bundle.paymentClaimText))return unavailable('payment-claim')
          paymentClaimText=bundle.paymentClaimText
          fields.push('paymentClaimText')
        }
        const deviceRequested=supportTopic==='device-lock'
        if(bundle&&typeof bundle==='object'&&'alternateGrantRef' in bundle){
          if(typeof bundle.alternateGrantRef!=='string'||!uuid.test(bundle.alternateGrantRef)||!nativeDigest||
            !('credits' in bundle)||!Array.isArray(bundle.credits)||bundle.credits.length!==1||
            !('intent' in bundle)||bundle.intent!=='balance'||!('alternateCanExtend' in bundle)||typeof bundle.alternateCanExtend!=='boolean')return unavailable('contact-authorization')
          fields.push('alternateGrantRef','alternateCanExtend')
          canExtend=bundle.alternateCanExtend
          grantRef=bundle.alternateGrantRef
        }
        if(bundle&&typeof bundle==='object'&&'holderYearSessionRef' in bundle){
          const extension='holderYearExtension' in bundle&&bundle.holderYearExtension===true
          if(input.birthyearEnabled!==true||grantRef!==null||typeof bundle.holderYearSessionRef!=='string'||!uuid.test(bundle.holderYearSessionRef)||!nativeDigest||
            extension!==(supportTopic===null)||deviceRequested||!('intent' in bundle)||bundle.intent!=='balance'||!('credits' in bundle)||!Array.isArray(bundle.credits)||bundle.credits.length!==1)return unavailable('contact-authorization')
          if(extension)fields.push('holderYearExtension')
          fields.push('holderYearSessionRef')
          sessionRef=bundle.holderYearSessionRef
          canExtend=extension
        }
        if(!exact(bundle,nativeDigest?[...fields,'nativeDigest']:fields)||typeof bundle.conversationId!=='string'||!uuid.test(bundle.conversationId)||bundle.inboundId!==inboundId||
          !positiveId(bundle.version)||!ref(bundle.proofRef)||!Array.isArray(bundle.credits)||bundle.credits.length<1||bundle.credits.length>100||
          (bundle.intent!=='balance'&&bundle.intent!=='receipt'&&bundle.intent!=='paz-y-salvo'))return unavailable('identity-or-bundle')
        const receivedAt=instant(bundle.receivedAt),ownerObservedAt=instant(bundle.ownerObservedAt),ownerUntil=instant(bundle.validUntil)
        if(!receivedAt||!ownerObservedAt||!ownerUntil||receivedAt>at.toISOString()||ownerObservedAt>at.toISOString()||ownerUntil<=at.toISOString()||at.getTime()-Date.parse(ownerObservedAt)>120_000)return unavailable('freshness')
        const creditos:CreditProjection[]=[]
        if(deviceRequested&&(grantRef!==null||bundle.intent!=='balance'))return unavailable('contact-authorization')
        const historicalRead=bundle.credits.some(value=>!!value&&typeof value==='object'&&'historicalImport' in value)
        if(historicalExtension&&(!historicalRead||bundle.credits.length!==1||bundle.intent!=='balance'||!canExtend||grantRef!==null||sessionRef===null))
          return unavailable('historical-extension')
        if(historicalRead){
          if((!supportTopic&&!historicalExtension)||deviceRequested||bundle.intent!=='balance')return unavailable('support-topic')
          canExtend=historicalExtension
        }
        for(const native of bundle.credits){const item=credit(owner,native,at,bundle.intent==='balance',deviceRequested,supportTopic,bundle.credits.length===1?hypotheticalPayment:null);if(!item)return unavailable('payment-plan');creditos.push(item)}
        if(new Set(creditos.map(item=>item.creditRef)).size!==creditos.length||new Set(creditos.map(item=>item.folio)).size!==creditos.length)return unavailable('ambiguous-plan')
        const conversationRef=opaque(owner,'conversation',bundle.conversationId),inboundRef=opaque(owner,'inbound',inboundId)
        const holderRef=opaque(owner,'verified-holder',creditos.map(item=>item.creditRef).sort().join(':'))
        const documentRef=opaque(owner,'verified-document-event',JSON.stringify([conversationRef,inboundRef,holderRef]))
        const proofInputs=[documentRef,bundle.proofRef,owner.proofDigest,bundle.version]
        if(grantRef)proofInputs.push(grantRef,canExtend?'extend':'read')
        if(sessionRef)proofInputs.push(sessionRef,canExtend?'extension-session':'read-session')
        const proofRef=opaque(owner,'identity-proof',JSON.stringify(proofInputs))
        const observedAt=at.toISOString(),validUntil=new Date(Math.min(Date.parse(ownerUntil),at.getTime()+120_000)).toISOString()
        const identity={conversationRef,holderRef,documentRef,proofRef,purpose:'credit-support' as const,verifiedAt:observedAt,validUntil,verified:true as const,revoked:false as const}
        const estado=creditos.some(item=>item.estado==='MORA')?'MORA':creditos.some(item=>item.estado==='AL_DIA')?'AL_DIA':'PAGADO'
        const sourceDigest=opaque(owner,'credit-source',JSON.stringify([identity,creditos,supportTopic,observedAt,requestRef,...(supportTopic==='pay-installment'?[holderFirstName]:[])]))
        const contactAccess:ContactAccess=sessionRef?'session':grantRef?'additional':'primary'
        const verified:Context={status:'ready',contactAccess,canExtend,inboundRef,currentDocumentRef:documentRef,nativeDigest,intent:bundle.intent,supportTopic,...(reportedPayment?{reportedPayment:true}:{}),...(paymentProof?{paymentProof}:{}),...(paymentClaimText?{paymentClaimText}:{}),context:{environment:'production',identity,source:{kind:'official-finser',requestRef,sourceDigest,conversationRef,holderRef,documentRef,identityProofRef:proofRef,observedAt,validUntil,ok:true,encontrado:true,estado,creditos,paymentMethods:[],documents:[]},existingPaymentAutomation:{active:contactAccess==='primary'&&input.nativeReceiptFlag===true,verified:false}}}
        if(sessionRef&&canExtend)extensionSessions.set(verified,sessionRef)
        if(holderFirstName!==null)paymentNames.set(verified,holderFirstName)
        return verified
      }catch{return unavailable('read-error')}
    }
  }
}
