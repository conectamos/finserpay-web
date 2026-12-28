import type {CreditProjection} from './credit-context'

const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',minimumFractionDigits:0,maximumFractionDigits:2})
function describeCollectionsAccount(item:CreditProjection){
  if(item.deviceLock){
    const {mora,robo}=item.deviceLock
    const reasons=[mora===true?'mora':'',robo===true?'robo':''].filter(Boolean)
    const status=reasons.length?`FINSER PAY registra un bloqueo por ${reasons.join(' y ')}.`:mora===false&&robo===false?'En FINSER PAY no figura un bloqueo por mora ni por robo.':'El registro de FINSER PAY no permite confirmar el estado de bloqueo.'
    return `Crédito ${item.folio}. ${status} El estado del teléfono en tiempo real puede variar.`
  }
  let payment='Todavía no figuran abonos registrados.'
  if(item.ultimoAbono){
    const last=item.ultimoAbono
    if(item.pagos.length===1)payment=`El último abono registrado fue de ${cop.format(last.valor)} el ${last.fecha}. En total figura 1 abono.`
    else payment=`Figuran ${item.pagos.length} abonos. Los más recientes son: ${item.ultimosAbonos.map(p=>cop.format(p.valor)+' el '+p.fecha).join(', ')}.`
  }
  if(item.estado==='PAGADO')return `Tu crédito ${item.folio} está pagado. Tu saldo pendiente es ${cop.format(0)}. ${payment}`
  const remaining=item.cuotasPendientes===1?'Te queda 1 cuota':`Te quedan ${item.cuotasPendientes} cuotas`
  const installment=cop.format(item.valorCuotaPendiente)
  const due=item.estado==='MORA'
    ? `Tienes ${item.cuotasVencidas===1?'1 cuota vencida':item.cuotasVencidas+' cuotas vencidas'} por ${cop.format(item.saldoVencido)}. Tu primera cuota pendiente es de ${installment}, con vencimiento el ${item.fechaVencimiento}.`
    : `Estás al día. Tu próxima cuota es de ${installment} y vence el ${item.fechaVencimiento}.`
  const payoff=item.capitalLiquidacion===null?'La liquidación anticipada no está disponible en el portal para este crédito.'
    :`Para liquidar hoy, el saldo a capital que muestra FINSER PAY es ${cop.format(item.capitalLiquidacion)}. Puedes pagarlo con «Liquidar crédito» en el portal.`
  return `Crédito ${item.folio}. ${remaining} por un total de ${cop.format(item.saldoPendiente)}. ${due}\n${payment}\n${payoff}`
}

export function collectionsAccountSummary(records:CreditProjection[],contact:'primary'|'additional'){
  if(!records.length)return null
  if(records.some(item=>item.deviceLock!==null)&&contact!=='primary')return null
  const portal='Portal de clientes: https://finserpay.com/clientes.'
  const offer=contact==='primary'&&records.length===1&&!records[0].deviceLock&&records[0].pagos.length>0?' Si necesitas tus comprobantes, escríbeme «Mis últimos 3 recibos».':''
  if(records.length<=3){
    const details=records.map(describeCollectionsAccount).join('\n\n')+'\n'+portal+offer
    if(details.length<=2000)return details
  }
  const heading=`En FINSER PAY figuran ${records.length} créditos.`
  const lines=records.map(item=>{
    if(item.deviceLock){
      const {mora,robo}=item.deviceLock
      const flags=[mora===true?'mora':'',robo===true?'robo':''].filter(Boolean)
      return item.folio+': '+(flags.length?'bloqueo registrado por '+flags.join(' y '):mora===false&&robo===false?'sin bloqueo por mora o robo registrado':'estado de bloqueo sin confirmar')+'.'
    }
    const status=item.estado==='MORA'?'en mora':item.estado==='PAGADO'?'pagado':'al día'
    return `${item.folio}: ${status}, ${item.cuotasPendientes} ${item.cuotasPendientes===1?'cuota pendiente':'cuotas pendientes'}, saldo ${cop.format(item.saldoPendiente)}.`
  })
  const full=[heading,...lines,portal].join('\n')
  if(full.length<=2000)return full
  let text=heading,count=0
  const tail=(left:number)=>`\nQuedan ${left} créditos por mostrar.\n${portal}`
  for(const line of lines){
    if(text.length+1+line.length+tail(lines.length-count-1).length>2000)break
    text+='\n'+line;count++
  }
  return text+tail(lines.length-count)
}
