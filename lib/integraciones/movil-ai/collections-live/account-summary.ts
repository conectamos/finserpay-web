import type {CreditProjection} from './credit-context'

const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',minimumFractionDigits:0,maximumFractionDigits:2})
function describeCollectionsAccount(item:CreditProjection){
  const payment=item.ultimoAbono?`El último abono registrado fue de ${cop.format(item.ultimoAbono.valor)} el ${item.ultimoAbono.fecha}.`:'Todavía no figuran abonos registrados.'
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
  if(!records.length||records.length>3)return null
  const offer=contact==='primary'&&records.length===1&&records[0].pagos.length>0?' Si necesitas tus comprobantes, escríbeme «Mis últimos 3 recibos».':''
  const reply=records.map(describeCollectionsAccount).join('\n\n')+'\nPortal de clientes: https://finserpay.com/clientes.'+offer
  return reply.length<=2000?reply:null
}
