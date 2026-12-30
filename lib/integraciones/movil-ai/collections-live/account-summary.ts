import type {BalanceSupportTopic,ContactAccess,CreditProjection} from './credit-context'
import {paymentProofSummary} from './payment-proof'

const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',minimumFractionDigits:0,maximumFractionDigits:2})
const dates=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
const portal='Portal de clientes: https://finserpay.com/clientes.'
const payOnline='Puedes pagar en https://finserpay.com/clientes.'
const spanishDate=(date:string)=>dates.format(new Date(date+'T00:00:00Z'))
const remaining=(count:number)=>count===0?'No tienes cuotas pendientes':count===1?'Te queda 1 cuota pendiente':`Te quedan ${count} cuotas pendientes`
const creditStatus=(item:CreditProjection)=>item.estado==='MORA'?'en mora':item.estado==='PAGADO'?'pagado':'al día'

function datedAmounts(entries:{fecha:string;valor:number}[],heading=''){
  const rows=entries.map(({fecha,valor})=>fecha.split('-').reverse().join('/')+' · '+cop.format(valor))
  const all=[heading,...rows].filter(Boolean).join('\n')
  if(all.length<=2000)return all
  // A single reserved reply cannot be split into multiple WhatsApp sends.
  // Never cut a value or silently present a partial ledger as complete.
  const tail='\nMás movimientos en https://finserpay.com/clientes'
  let text=heading
  for(const row of rows){
    if(text.length+row.length+1+tail.length>2000)break
    text+=(text?'\n':'')+row
  }
  return text+tail
}

function deviceStatus(item:CreditProjection){
  const lock=item.deviceLock
  if(!lock)return null
  const reasons=[lock.mora===true?'mora':'',lock.robo===true?'robo':''].filter(Boolean)
  if(reasons.length)return `FINSER PAY registra un bloqueo por ${reasons.join(' y ')}.`
  if(lock.mora===false&&lock.robo===false)return 'En FINSER PAY no figura un bloqueo por mora ni por robo.'
  return 'El registro de FINSER PAY no permite confirmar el estado de bloqueo.'
}

function describeCollectionsAccount(item:CreditProjection,topic:Exclude<BalanceSupportTopic,'payment-history'|'payment-status'>):string|null{
  switch(topic){
    case 'installment-count': {
      const count=remaining(item.cuotasPendientes)+'.'
      if(!item.cuotasPendientes||item.planPendiente?.length!==item.cuotasPendientes)return count
      return datedAmounts(item.planPendiente,count+'\n\n*Plan de pagos pendiente*')
    }
    case 'payoff':
      if(item.estado==='PAGADO')return 'Tu crédito ya está pagado.'
      return item.capitalLiquidacion===null?'Por ahora no está disponible la liquidación anticipada de tu crédito.':`Puedes terminar de pagar tu crédito hoy con ${cop.format(item.capitalLiquidacion)}.`
    case 'next-payment':
      if(item.estado==='PAGADO')return 'Tu crédito está pagado. No tienes cuotas pendientes.'
      if(!item.fechaVencimiento)return 'Por ahora no figura una próxima fecha de pago.'
      return item.estado==='MORA'
        ?`Tu cuota pendiente de ${cop.format(item.valorCuotaPendiente)} venció el ${spanishDate(item.fechaVencimiento)}.`
        :`Tu próxima cuota es de ${cop.format(item.valorCuotaPendiente)} y vence el ${spanishDate(item.fechaVencimiento)}.`
    case 'status':
      return item.estado==='MORA'?`Tienes ${item.cuotasVencidas===1?'1 cuota vencida':item.cuotasVencidas+' cuotas vencidas'} por ${cop.format(item.saldoVencido)}.`:`Tu crédito está ${creditStatus(item)}.`
    case 'credit-list':
      return creditStatus(item)+'.'
    case 'device-lock':
      return deviceStatus(item)
    case 'balance': {
      if(item.estado==='PAGADO')return `Tu crédito está pagado. Tu saldo pendiente es de ${cop.format(0)}.`
      const saldo=`${remaining(item.cuotasPendientes)} por un total de ${cop.format(item.saldoPendiente)}.`
      return item.capitalLiquidacion===null?saldo:saldo+` También puedes liquidarlo hoy por ${cop.format(item.capitalLiquidacion)}.`
    }
  }
}

/** The topic is obtained from the current authorized FINSER turn. A legacy
 * balance enquiry without a topic still receives a concise balance response. */
export function collectionsAccountSummary(records:CreditProjection[],contact:ContactAccess,supportTopic:BalanceSupportTopic|null=null){
  if(!records.length)return null
  if(contact==='session'&&(records.length!==1||supportTopic===null||supportTopic==='device-lock'))return null
  const topic=supportTopic??(records.some(item=>item.deviceLock!==null)?'device-lock':'balance')
  if(topic==='device-lock'&&(contact!=='primary'||records.some(item=>!item.deviceLock)))return null
  if(topic!=='device-lock'&&records.some(item=>item.deviceLock!==null))return null
  if(topic==='payment-status')return paymentProofSummary(records,null,'general')
  if(topic==='payment-history'){
    // Only dates and values, including when the same holder has several credits.
    const entries:{fecha:string;valor:number}[]=[]
    for(const item of records){
      const rows=item.historialAbonos??item.ultimosAbonos
      if(rows.length!==item.pagos.length)return null
      entries.push(...rows)
    }
    if(!entries.length)return 'Todavía no figuran pagos registrados.'
    return datedAmounts(entries.sort((a,b)=>b.fecha.localeCompare(a.fecha)))
  }
  const descriptions=records.map(item=>describeCollectionsAccount(item,topic))
  if(descriptions.some(item=>item===null))return null
  const footer=topic==='device-lock'?'El estado del teléfono en tiempo real puede variar.':
    topic==='next-payment'&&records.some(item=>item.estado!=='PAGADO'&&item.fechaVencimiento&&item.valorCuotaPendiente>0)?payOnline:
    topic==='payoff'&&records.some(item=>item.estado!=='PAGADO'&&item.capitalLiquidacion!==null)?
      '💚 Puedes pagar por *Bre-B* con la llave *902052909* de FINSER PAY.\nTambién puedes elegir «Liquidar crédito» en https://finserpay.com/clientes.':''
  if(records.length===1){
    const reply=topic==='credit-list'
      ?contact==='primary'?`Tienes 1 crédito registrado, ${creditStatus(records[0])}.`:`El crédito que puedes consultar está ${creditStatus(records[0])}.`
      :descriptions[0]!
    return [reply,footer].filter(Boolean).join('\n')
  }
  const heading=`En FINSER PAY figuran ${records.length} créditos.`
  const lines=records.map((item,index)=>`${item.folio}: ${descriptions[index]}`)
  const full=[heading,...lines,footer].filter(Boolean).join('\n')
  if(full.length<=2000)return full
  let text=heading,count=0
  const tail=(left:number)=>'\n'+[ `Quedan ${left} créditos por mostrar.`,footer,footer===payOnline?'':portal].filter(Boolean).join('\n')
  for(const line of lines){
    if(text.length+1+line.length+tail(lines.length-count-1).length>2000)break
    text+='\n'+line;count++
  }
  return text+tail(lines.length-count)
}
