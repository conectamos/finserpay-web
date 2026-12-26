import type {Offer} from './capture-service'
import {digestOpaque} from './capture-service'

/** Pure candidate for FINSER PAY 528f0e2. Supply the reviewed host exports
 * directly; the caller owns accreditation, current draft and catalog lookup. */
export const accreditedQuoteSourceRevision='528f0e2fc0b90843064a53a25ce8c27c0cc7276b'
export const INDIVIDUAL_QUOTE_SOURCE='528f0e2'
type Platform='ANDROID'|'IPHONE'
type AresSettings={calculoVersion:'ARES_FRANCES_V1'|'ARES_FRANCES_V2';tasaInteresEa:number;fianzaTotalPorcentaje:number;seguroCuotaPorcentaje:number;
  frecuenciaPago:'QUINCENAL';tasaPeriodoDecimales:6;redondeoComercial:{modo:'PISO';multiplo:50}}
type LegacySettings={calculoVersion:'FRANCES_V1';tasaInteresEa:number;fianzaCuotaPorcentaje:number;seguroCuotaPorcentaje:number;frecuenciaPago:'QUINCENAL'}
export type IndividualQuoteFinancialSettings=AresSettings|LegacySettings
type Terms={initialPaymentPercentage:number;maxFinancedAmount:number;installmentCount:number;maxInstallmentAmount:number|null;financialSettings:IndividualQuoteFinancialSettings}
export type IndividualOfficialQuoteInput={
  caseRef:string;resultRef:string;policyRevisionId:string;policyVersion:number;configurationDigest:string;platform:Platform;
  assessment:{source:'institutional-verified'|'fixture';approved:true;individualPolicyVerified:true;configurationVerified:true;usedLegacyFallback:false;
    approvalSource:'persisted-approved-draft-snapshot'|'current-policy';sourceReceiptDigest:string;validUntil:string;terms:Terms};
  draft:{state:'unlocked';approvalBindingVerified:true;sourceDigest:string;validUntil:string};
  capitalLimit:{source:'policy'|'manual';verified:true;policyMaxFinancedAmount:number;effectiveMaxFinancedAmount:number;evidenceDigest:string;validUntil:string};
  platformSettings:{verified:true;iphoneMaxFinancedAmount:number|null;sourceDigest:string;validUntil:string};
  catalog:{verified:true;active:true;platform:Platform;id:number;brand:string;model:string;deviceReference:string;priceBase:number;commercialPrice:number;
    finserCatalogDigest:string;commercialPriceDigest:string;matchedAt:string;validUntil:string};
  commercial:{deviceReference:string;initial:number;perPaymentLimit?:number;paymentFrequency:'QUINCENAL'};
  checkedAt:string;
}

type ResolvedSettings={calculoVersion:IndividualQuoteFinancialSettings['calculoVersion'];tasaInteresEa:number;fianzaCuotaPorcentaje:number;
  seguroCuotaPorcentaje:number;frecuenciaPago:string;tasaPeriodoDecimales:number;redondeoComercial:{modo:'REDONDEO'|'PISO';multiplo:number};
  fianzaSource:'POLITICA'|'OFERTA_LEGACY_TOTAL'|'GLOBAL'}
type AmortizationPlan={version:IndividualQuoteFinancialSettings['calculoVersion'];valorVenta:number;cuotaInicial:number;valorFinanciado:number;numeroCuotas:number;
  frecuenciaPago:string;cuotaCobro:number;montoTotal:number;cuotas:{numero:number;fechaVencimiento:string;cuotaCobro:number}[]}
export type OfficialIndividualQuoteEngine={
  resolveCreditEquipmentPlatform:(input:{requestedPlatform:Platform;equipoMarca:string;equipoModelo:string;catalogItemId:number;
    catalogItem:{id:number;marca:string;modelo:string;activo:true}})=>{ok:true;platform:Platform}|{ok:false};
  resolveRequiredInitialPaymentByPlatform:(input:{valorTotalEquipo:number;precioBaseVenta:number;initialPaymentPercentage:number;platform:Platform;
    iphoneMaxFinancedAmount?:number|null;maxFinancedAmount:number})=>{requiredInitialPayment:number};
  resolveEffectiveDataCreditoFinancingLimit:(input:{platform:Platform;precioBaseVenta:number;iphoneMaxFinancedAmount?:number|null;maxFinancedAmount:number})=>number;
  resolveDataCreditoOfferFinancingTerms:(platform:Platform,input:{installmentCount:number;maxInstallmentAmount:number|null})=>
    {installmentCount:number;maxInstallmentAmount:number|null;usedLegacyFallback:boolean}|null;
  parseDataCreditoPolicyFinancialSettings:(input:unknown)=>unknown;
  hasCurrentCreditOriginationTerms:(input:unknown)=>boolean;
  resolveCreditPolicyFinancialSettings:(input:{globalSettings:{calculoVersion:IndividualQuoteFinancialSettings['calculoVersion'];tasaInteresEa:number;
    fianzaTotalPorcentaje:number|null;fianzaCuotaPorcentaje:number;seguroCuotaPorcentaje:number;frecuenciaPago:string};
    policyFinancialSettings:IndividualQuoteFinancialSettings;numeroCuotas:number})=>ResolvedSettings;
  getDefaultFirstPaymentDate:(from:string,frequency:'QUINCENAL')=>string;
  validateIphoneInstallmentLimit:(input:{platform:Platform;valorCuota:number;iphoneMaxInstallmentValue?:number|null;enforceFactoryRange:true})=>
    {outsideRange:boolean;minInstallment:number;maxInstallment:number;belowMinimum:boolean;exceeded:boolean};
  calculateFrenchAmortization:(input:{calculoVersion:IndividualQuoteFinancialSettings['calculoVersion'];tasaPeriodoDecimales:number;
    redondeoComercial:{modo:'REDONDEO'|'PISO';multiplo:number};valorVenta:number;cuotaInicial:number;numeroCuotas:number;tasaInteresEa:number;
    fianzaCuotaPorcentaje:number;seguroCuotaPorcentaje:number;frecuenciaPago:string;fechaPrimerPago:string})=>AmortizationPlan;
}

type Evaluation={installments:number;status:'compatible'|'below-iphone-min'|'above-iphone-max'|'above-customer-payment-limit'|'invalid-official-schedule';
  officialPayment:number|null;maximumScheduledPayment:number|null;lastPayment:number|null;totalWithInitial:number|null}
type Proof={source:string;assessmentSource:IndividualOfficialQuoteInput['assessment']['source'];exhaustive:true;caseRef:string;resultRef:string;configurationDigest:string;checkedAt:string;expiresAt:string;firstPaymentDate:string;
  commercialPrice:number;initial:number;perPaymentLimit:number|null;officialMinimumInitial:number;minimumInitialCop:number;effectivePrincipalLimit:number;
  maximumInstallments:number;policyMaximumInstallment:number|null;evaluations:Evaluation[];globalRejection:'initial-too-low'|'no-financed-principal'|null;evidenceDigest:string}
export type IndividualOfficialQuoteResult={status:'compatible';offer:Offer;proof:Proof}|
  {status:'no-compatible-plan';proof:Proof}|{status:'blocked';reason:'unverified-input'|'configuration-mismatch'|'unsupported-current-origination'|'official-calculation-error'|'unrepresentable-cop'}

const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const opaque=(value:string,kind:string)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const uuid=(value:string)=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)
const cop=(value:unknown,min=1,max=100_000_000):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const pct=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=100&&Math.abs(Math.round(value*1_000_000)/1_000_000-value)<1e-10
const label=(value:unknown):value is string=>typeof value==='string'&&/^[\p{L}\p{M}0-9 +()./-]{2,80}$/u.test(value)&&!/\d{7,}/.test(value)
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
function exact(value:unknown,required:string[],optional:string[]=[]){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&required.every(key=>Object.hasOwn(value,key))&&
    Object.keys(value).every(key=>required.includes(key)||optional.includes(key))
}
const identity=(value:string)=>value.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/\s+/g,' ').toUpperCase()
function catalogLabel(brand:string,model:string){const a=identity(brand),b=identity(model);return b===a||b.startsWith(a+' ')?b:a+' '+b}

function validInput(input:IndividualOfficialQuoteInput):boolean{
  const {assessment,draft,capitalLimit,platformSettings,catalog,commercial}=input
  const terms=assessment?.terms,checkedAt=Date.parse(input.checkedAt)
  if(!exact(input,['caseRef','resultRef','policyRevisionId','policyVersion','configurationDigest','platform','assessment','draft','capitalLimit','platformSettings','catalog','commercial','checkedAt'])||
    !exact(assessment,['source','approved','individualPolicyVerified','configurationVerified','usedLegacyFallback','approvalSource','sourceReceiptDigest','validUntil','terms'])||
    !exact(terms,['initialPaymentPercentage','maxFinancedAmount','installmentCount','maxInstallmentAmount','financialSettings'])||
    !exact(draft,['state','approvalBindingVerified','sourceDigest','validUntil'])||
    !exact(capitalLimit,['source','verified','policyMaxFinancedAmount','effectiveMaxFinancedAmount','evidenceDigest','validUntil'])||
    !exact(platformSettings,['verified','iphoneMaxFinancedAmount','sourceDigest','validUntil'])||
    !exact(catalog,['verified','active','platform','id','brand','model','deviceReference','priceBase','commercialPrice','finserCatalogDigest','commercialPriceDigest','matchedAt','validUntil'])||
    !exact(commercial,['deviceReference','initial','paymentFrequency'],['perPaymentLimit'])||
    !opaque(input.caseRef,'')||!opaque(input.resultRef,'R')||!uuid(input.policyRevisionId)||!cop(input.policyVersion)||!digest(input.configurationDigest)||
    !['ANDROID','IPHONE'].includes(input.platform)||!utc(input.checkedAt)||!assessment||!['fixture','institutional-verified'].includes(assessment.source)||
    assessment.approved!==true||assessment.individualPolicyVerified!==true||assessment.configurationVerified!==true||assessment.usedLegacyFallback!==false||
    !['persisted-approved-draft-snapshot','current-policy'].includes(assessment.approvalSource)||!digest(assessment.sourceReceiptDigest)||!terms||
    !pct(terms.initialPaymentPercentage)||!cop(terms.maxFinancedAmount)||!cop(terms.installmentCount,1,60)||
    (input.platform==='IPHONE'?!cop(terms.maxInstallmentAmount):terms.maxInstallmentAmount!==null)||
    !draft||draft.state!=='unlocked'||draft.approvalBindingVerified!==true||!digest(draft.sourceDigest)||
    !capitalLimit||capitalLimit.verified!==true||!['policy','manual'].includes(capitalLimit.source)||capitalLimit.policyMaxFinancedAmount!==terms.maxFinancedAmount||
    !cop(capitalLimit.effectiveMaxFinancedAmount)||(capitalLimit.source==='policy'&&capitalLimit.effectiveMaxFinancedAmount!==terms.maxFinancedAmount)||!digest(capitalLimit.evidenceDigest)||
    !platformSettings||platformSettings.verified!==true||!digest(platformSettings.sourceDigest)||
    (input.platform==='IPHONE'?!cop(platformSettings.iphoneMaxFinancedAmount):platformSettings.iphoneMaxFinancedAmount!==null)||
    !catalog||catalog.verified!==true||catalog.active!==true||catalog.platform!==input.platform||!cop(catalog.id)||!label(catalog.brand)||!label(catalog.model)||
    !label(catalog.deviceReference)||![identity(catalog.model),catalogLabel(catalog.brand,catalog.model)].includes(identity(catalog.deviceReference))||!cop(catalog.priceBase)||!cop(catalog.commercialPrice)||
    !digest(catalog.finserCatalogDigest)||!digest(catalog.commercialPriceDigest)||!utc(catalog.matchedAt)||Date.parse(catalog.matchedAt)>checkedAt||
    !commercial||commercial.paymentFrequency!=='QUINCENAL'||!label(commercial.deviceReference)||identity(commercial.deviceReference)!==identity(catalog.deviceReference)||
    !cop(commercial.initial,0)||(commercial.perPaymentLimit!==undefined&&!cop(commercial.perPaymentLimit))||
    ![assessment.validUntil,draft.validUntil,capitalLimit.validUntil,platformSettings.validUntil,catalog.validUntil].every(value=>utc(value)&&Date.parse(value)>checkedAt))return false
  return true
}
function verifiedSettings(input:IndividualOfficialQuoteInput,engine:OfficialIndividualQuoteEngine){
  const settings=input.assessment.terms.financialSettings
  const parsed=engine.parseDataCreditoPolicyFinancialSettings(settings)
  return !!parsed&&same(parsed,settings)&&settings.frecuenciaPago==='QUINCENAL'&&
    ['ARES_FRANCES_V2','ARES_FRANCES_V1','FRANCES_V1'].includes(settings.calculoVersion)
}
function datesValid(plan:AmortizationPlan,installments:number,firstPaymentDate:string){
  return plan.cuotas.length===installments&&plan.cuotas.every((row,index)=>row.numero===index+1&&/^\d{4}-\d{2}-\d{2}$/.test(row.fechaVencimiento)&&
    Number.isFinite(row.cuotaCobro)&&row.cuotaCobro>0&&(index===0?row.fechaVencimiento===firstPaymentDate:row.fechaVencimiento>plan.cuotas[index-1].fechaVencimiento))
}
function representable(plan:AmortizationPlan){
  return Number.isSafeInteger(plan.cuotaCobro)&&plan.cuotaCobro>0&&Number.isSafeInteger(plan.montoTotal)&&
    plan.cuotas.slice(0,-1).every(row=>row.cuotaCobro===plan.cuotaCobro)&&Number.isSafeInteger(plan.cuotas.at(-1)?.cuotaCobro)&&
    plan.montoTotal===(plan.numeroCuotas-1)*plan.cuotaCobro+plan.cuotas.at(-1)!.cuotaCobro
}

/** Enumerates the exact individual policy at the customer's unchanged initial. */
export function quoteIndividualFinser(input:IndividualOfficialQuoteInput,engine:OfficialIndividualQuoteEngine):IndividualOfficialQuoteResult{
  try{
    if(!validInput(input))return {status:'blocked',reason:'unverified-input'}
    const {assessment,catalog,capitalLimit,platformSettings,commercial,platform}=input,terms=assessment.terms,settings=terms.financialSettings
    if(!verifiedSettings(input,engine)||input.configurationDigest!==digestOpaque({purpose:'finser-individual-policy-v1',revision:input.policyRevisionId,
      version:input.policyVersion,platform,terms}))return {status:'blocked',reason:'configuration-mismatch'}
    if(assessment.approvalSource==='current-policy'&&!engine.hasCurrentCreditOriginationTerms(settings))return {status:'blocked',reason:'unsupported-current-origination'}
    const financing=engine.resolveDataCreditoOfferFinancingTerms(platform,{installmentCount:terms.installmentCount,maxInstallmentAmount:terms.maxInstallmentAmount})
    if(!financing||financing.usedLegacyFallback||financing.installmentCount!==terms.installmentCount||financing.maxInstallmentAmount!==terms.maxInstallmentAmount)
      return {status:'blocked',reason:'configuration-mismatch'}
    const equipment=engine.resolveCreditEquipmentPlatform({requestedPlatform:platform,equipoMarca:catalog.brand,equipoModelo:catalog.model,catalogItemId:catalog.id,
      catalogItem:{id:catalog.id,marca:catalog.brand,modelo:catalog.model,activo:true}})
    if(!equipment.ok||equipment.platform!==platform)return {status:'blocked',reason:'unverified-input'}
    const price=catalog.commercialPrice,initial=commercial.initial,limit=capitalLimit.effectiveMaxFinancedAmount
    const effectivePrincipalLimit=engine.resolveEffectiveDataCreditoFinancingLimit({platform,precioBaseVenta:catalog.priceBase,
      iphoneMaxFinancedAmount:platformSettings.iphoneMaxFinancedAmount,maxFinancedAmount:limit})
    const officialMinimumInitial=engine.resolveRequiredInitialPaymentByPlatform({valorTotalEquipo:price,precioBaseVenta:catalog.priceBase,
      initialPaymentPercentage:terms.initialPaymentPercentage,platform,iphoneMaxFinancedAmount:platformSettings.iphoneMaxFinancedAmount,maxFinancedAmount:limit}).requiredInitialPayment
    if(!Number.isFinite(officialMinimumInitial)||officialMinimumInitial<0||officialMinimumInitial>price||!cop(effectivePrincipalLimit))return {status:'blocked',reason:'official-calculation-error'}
    const minimumInitialCop=Math.ceil(officialMinimumInitial),firstPaymentDate=engine.getDefaultFirstPaymentDate(input.checkedAt,'QUINCENAL')
    if(!/^\d{4}-\d{2}-\d{2}$/.test(firstPaymentDate))return {status:'blocked',reason:'official-calculation-error'}
    const expiresAt=new Date(Math.min(...[assessment.validUntil,input.draft.validUntil,capitalLimit.validUntil,platformSettings.validUntil,catalog.validUntil].map(Date.parse))).toISOString()
    const base={source:INDIVIDUAL_QUOTE_SOURCE,assessmentSource:assessment.source,exhaustive:true as const,caseRef:input.caseRef,resultRef:input.resultRef,configurationDigest:input.configurationDigest,checkedAt:input.checkedAt,expiresAt,firstPaymentDate,
      commercialPrice:price,initial,perPaymentLimit:commercial.perPaymentLimit??null,officialMinimumInitial,minimumInitialCop,effectivePrincipalLimit,
      maximumInstallments:terms.installmentCount,policyMaximumInstallment:terms.maxInstallmentAmount}
    const evaluations:Evaluation[]=[],compatible:AmortizationPlan[]=[]
    const globalRejection:Proof['globalRejection']=initial>=price?'no-financed-principal':initial<minimumInitialCop||price-initial>effectivePrincipalLimit?'initial-too-low':null
    if(!globalRejection){
      for(let installments=1;installments<=terms.installmentCount;installments++){
        const ares=settings.calculoVersion!=='FRANCES_V1'
        const resolved=engine.resolveCreditPolicyFinancialSettings({globalSettings:{calculoVersion:settings.calculoVersion,tasaInteresEa:settings.tasaInteresEa,
          fianzaTotalPorcentaje:ares?settings.fianzaTotalPorcentaje:null,fianzaCuotaPorcentaje:ares?0:settings.fianzaCuotaPorcentaje,
          seguroCuotaPorcentaje:settings.seguroCuotaPorcentaje,frecuenciaPago:settings.frecuenciaPago},policyFinancialSettings:settings,numeroCuotas:installments})
        if(resolved.fianzaSource!=='POLITICA'||resolved.frecuenciaPago!=='QUINCENAL'||resolved.calculoVersion!==settings.calculoVersion)return {status:'blocked',reason:'configuration-mismatch'}
        let plan:AmortizationPlan
        try{plan=engine.calculateFrenchAmortization({calculoVersion:resolved.calculoVersion,tasaPeriodoDecimales:resolved.tasaPeriodoDecimales,
          redondeoComercial:resolved.redondeoComercial,valorVenta:price,cuotaInicial:initial,numeroCuotas:installments,tasaInteresEa:resolved.tasaInteresEa,
          fianzaCuotaPorcentaje:resolved.fianzaCuotaPorcentaje,seguroCuotaPorcentaje:resolved.seguroCuotaPorcentaje,frecuenciaPago:resolved.frecuenciaPago,fechaPrimerPago:firstPaymentDate})}
        catch(error){
          // The official V2 engine explicitly rejects a rounded collection below principal.
          if(error instanceof Error&&error.message==='El redondeo de la cuota no puede reducir el cobro total por debajo del capital financiado.'){
            evaluations.push({installments,status:'invalid-official-schedule',officialPayment:null,maximumScheduledPayment:null,lastPayment:null,totalWithInitial:null});continue
          }
          return {status:'blocked',reason:'official-calculation-error'}
        }
        if(plan.version!==settings.calculoVersion||plan.valorVenta!==price||plan.cuotaInicial!==initial||plan.valorFinanciado!==price-initial||plan.numeroCuotas!==installments||
          plan.frecuenciaPago!=='QUINCENAL'||!Number.isFinite(plan.cuotaCobro)||plan.cuotaCobro<=0||!Number.isFinite(plan.montoTotal)||plan.montoTotal<price-initial||
          !datesValid(plan,installments,firstPaymentDate))return {status:'blocked',reason:'official-calculation-error'}
        if(Math.round(plan.cuotas.reduce((total,row)=>total+row.cuotaCobro,0)*100)!==Math.round(plan.montoTotal*100))return {status:'blocked',reason:'official-calculation-error'}
        const scheduledMaximum=Math.max(...plan.cuotas.map(row=>row.cuotaCobro)),lastPayment=plan.cuotas.at(-1)!.cuotaCobro
        const iphone=engine.validateIphoneInstallmentLimit({platform,valorCuota:plan.cuotaCobro,iphoneMaxInstallmentValue:terms.maxInstallmentAmount,enforceFactoryRange:true})
        if(platform==='IPHONE'&&(iphone.minInstallment!==90_000||iphone.maxInstallment!==Math.min(terms.maxInstallmentAmount!,160_000)))
          return {status:'blocked',reason:'official-calculation-error'}
        const status:Evaluation['status']=iphone.belowMinimum?'below-iphone-min':iphone.exceeded||iphone.outsideRange||platform==='IPHONE'&&scheduledMaximum>iphone.maxInstallment?'above-iphone-max':
          commercial.perPaymentLimit!==undefined&&Math.max(plan.cuotaCobro,scheduledMaximum)>commercial.perPaymentLimit?'above-customer-payment-limit':'compatible'
        evaluations.push({installments,status,officialPayment:plan.cuotaCobro,maximumScheduledPayment:scheduledMaximum,lastPayment,totalWithInitial:initial+plan.montoTotal})
        if(status==='compatible')compatible.push(plan)
      }
    }
    const proofContent={...base,evaluations,globalRejection}
    const evidenceDigest=digestOpaque({purpose:'finser-individual-official-quote-v1',input,proof:proofContent})
    const proof:Proof={...proofContent,evidenceDigest}
    if(!compatible.length)return {status:'no-compatible-plan',proof}
    // Shortest compatible payable term. If a historical decimal contract cannot
    // be represented by MFIN's integer-COP offer, do not claim it has no plan.
    const selected=compatible.find(representable)
    if(!selected)return {status:'blocked',reason:'unrepresentable-cop'}
    const offer:Offer={offerRef:'MFIN-Q-'+digestOpaque({caseRef:input.caseRef,resultRef:input.resultRef,evidenceDigest,installments:selected.numeroCuotas}).slice(0,32),
      deviceReference:commercial.deviceReference,commercialValue:price,downPayment:initial,paymentFrequency:'QUINCENAL',installments:selected.numeroCuotas,
      installmentValue:selected.cuotaCobro,lastInstallmentValue:selected.cuotas.at(-1)!.cuotaCobro,totalWithInitial:initial+selected.montoTotal,currency:'COP',
      verifiedAt:input.checkedAt,expiresAt,evidenceDigest}
    return {status:'compatible',offer,proof}
  }catch{return {status:'blocked',reason:'official-calculation-error'}}
}
