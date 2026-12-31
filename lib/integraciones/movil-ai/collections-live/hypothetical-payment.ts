import type {PlanPorts} from './credit-context'

export type HypotheticalPayment={amount:number;kind:'ordinary'|'capital'|'unspecified'}
type PlanInput=Parameters<PlanPorts['build']>[0]
type Plan=ReturnType<PlanPorts['build']>
type PayoffTerms=Omit<Parameters<PlanPorts['payoff']>[0],keyof PlanInput>

export type HypotheticalPaymentProjection=HypotheticalPayment & (
  {outcome:'ordinary-estimate';remainingBalance:number;estimatedPayoff:number|null} |
  {outcome:'capital-estimate';remainingCapital:number} |
  {outcome:'already-paid'|'exceeds-balance'|'equals-capital'|'exceeds-capital'|'unavailable'}
)

const isMoney=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&
  Number.isSafeInteger(Math.round(value*100))&&Math.abs(Math.round(value*100)-value*100)<0.000001
const cents=(value:number)=>Math.round(value*100)

export function parseHypotheticalPayment(value:unknown):HypotheticalPayment|null{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==2||
    !('amount' in value)||!('kind' in value)||!isMoney(value.amount)||!Number.isInteger(value.amount)||value.amount<1000||value.amount>100000000||
    (value.kind!=='ordinary'&&value.kind!=='capital'&&value.kind!=='unspecified'))return null
  return {amount:value.amount,kind:value.kind}
}

/** A hypothetical payment only. The official plan and payoff motors receive
 * a transient copy of the verified ledger; no payment or quote is persisted.
 * A direct principal payment needs separate reconciliation and eligibility,
 * which the read port does not provide. Its optional calculation is strictly
 * a conditional reduction of the currently verified payoff capital. */
export function projectHypotheticalPayment(request:HypotheticalPayment,planInput:PlanInput,plan:Plan,terms:PayoffTerms|null,
  currentCapital:number|null,canonical:PlanPorts):HypotheticalPaymentProjection{
  const unavailable={...request,outcome:'unavailable'} as const
  if(!parseHypotheticalPayment(request)||!isMoney(plan.saldoPendiente))return unavailable
  if(plan.estadoPago==='PAGADO'||plan.saldoPendiente===0)return {...request,outcome:'already-paid'}
  if(cents(request.amount)>cents(plan.saldoPendiente))return {...request,outcome:'exceeds-balance'}
  if(request.kind==='capital'){
    if(!isMoney(currentCapital)||currentCapital<=0)return unavailable
    if(cents(request.amount)>cents(currentCapital))return {...request,outcome:'exceeds-capital'}
    if(cents(request.amount)===cents(currentCapital))return {...request,outcome:'equals-capital'}
    return {...request,outcome:'capital-estimate',remainingCapital:(cents(currentCapital)-cents(request.amount))/100}
  }
  const projectedInput={...planInput,abonos:[...planInput.abonos,{valor:request.amount,fechaAbono:planInput.today.toISOString()}]}
  const projected=canonical.build(projectedInput)
  if(!isMoney(projected.saldoPendiente)||projected.saldoPendiente>plan.saldoPendiente||
    Math.abs(cents(projected.saldoPendiente)-(cents(plan.saldoPendiente)-cents(request.amount)))>100)return unavailable
  let estimatedPayoff:number|null=null
  if(terms&&projected.saldoPendiente>0){
    const quote=canonical.payoff({...projectedInput,...terms})
    if(quote.eligible&&isMoney(quote.capitalPendiente)&&quote.capitalPendiente>0&&
      quote.saldoObligacion===projected.saldoPendiente&&quote.capitalPendiente<=quote.saldoObligacion)estimatedPayoff=quote.capitalPendiente
  }
  return {...request,outcome:'ordinary-estimate',remainingBalance:projected.saldoPendiente,estimatedPayoff}
}
