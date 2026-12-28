// The caller's transaction preserves the deployed function owners, ACLs and
// cancellation rules. This migration changes the existing public reply and vocabulary.
export const payment = '¡Con gusto! Te recomiendo pagar por Bre-B.\n\n💚 *Bre-B:* llave 902052909 · FINSER PAY\n🏦 *Bancolombia (ahorros):* 06800016173\n🏪 *Efecty:* convenio 113950 · referencia: cédula del titular\n🌐 *Portal:* https://finserpay.com/clientes\n\nSi tienes dudas, te ayudo.'
export const recovery = 'No pude verificar la titularidad desde este WhatsApp. Puedo orientarte con los pagos y las prórrogas. Para consultar los datos de un crédito o aplicar una prórroga necesito una autorización vigente del titular.\n\n' + payment
export const generalExtension = 'Las prórrogas de FINSER PAY son de uno o dos días a partir del vencimiento original de la cuota, siempre que el crédito cumpla las condiciones. Si quieres solicitarla, dime que deseas una prórroga y revisamos.'
export const menu = 'Ya tengo la cédula que compartiste. Puedes pagar o revisar las opciones de autogestión.'
export const continueReply = 'Puedo orientarte con los pagos y las prórrogas. Para consultar un crédito o aplicar una prórroga necesito una autorización vigente del titular. Los recibos se envían al WhatsApp principal.'

const oldPayment = '¡Con gusto! Te recomiendo pagar por Bre-B: llave 902052909, FINSER PAY. También puedes pagar en Bancolombia ahorros 06800016173, Efecty convenio 113950 con la cédula del titular o en https://finserpay.com/clientes.'
const oldRecovery = 'No pude verificar la titularidad desde este WhatsApp. Puedes pagar por Bre-B: llave 902052909, FINSER PAY; Bancolombia ahorros 06800016173 o Efecty convenio 113950 con la cédula del titular. Confirma el valor con el titular. Para consultar tu crédito, usa el número principal o solicita registrar este WhatsApp en FINSER PAY.'
const topics = [
  '(ya )?(aplicaron|registraron|recibieron|acreditaron) mi (ultimo )?(pago|abono)',
  '(ya )?(se (aplico|registro|acredito)|aparece|quedo (aplicado|registrado)) mi (ultimo )?(pago|abono)',
  'mi (ultimo )?(pago|abono)( ya)? (aparece|se aplico|se registro|esta (registrado|aplicado))',
  '(mi ultimo (pago|abono)|mis (pagos|abonos)( aplicados| registrados)?|tengo (pagos|abonos) (registrados|aplicados))',
  '(estoy|me encuentro|mi credito esta) (en mora|al dia)|tengo (mora|cuotas? (vencidas?|atrasadas?|en mora))',
  '(mi |el |cual es mi )?saldo (pendiente|de (mi |el )?credito)',
  'cuantas cuotas (tengo|me (quedan|faltan))( pendientes| por pagar)?|cuantas cuotas pendientes (tengo|me quedan)',
  '(cuanto es|cuanto vale|de cuanto es|cual es el (valor|monto) de) (mi |la )?(proxima |siguiente )?cuota',
  '(cuando vence|cuando pago|cuando debo pagar) (mi |la )?(proxima |siguiente )?cuota',
  '(cuando es|cual es) (mi |la )?(proxima |siguiente )?(fecha de pago|cuota)',
  '(como (esta|va) mi credito|estado de (mi |el )?credito|tengo saldo en mora|saldo (en mora|vencido)|cuanto (debo en mora|tengo vencido))',
  'cuanto (me cuesta |me vale |debo pagar para |vale )?liquidar( mi credito| el credito| la deuda)? hoy',
].join('|')
const balance = "WHEN message~'^(por favor )?(dime |quiero saber |quisiera saber |necesito saber |me puedes decir )?("+topics+")( por favor)?$' THEN 'balance'"
const general = "message~'^(por favor )?(como (funciona(n)?|es|son|se (pide|solicita)) (una |la |las )?prorrogas?|que es (una |la )?prorroga|cual es (el |la )?(plazo|tiempo|duracion)( maximo| maxima)? (de|para) (una |la )?prorroga|cuantos dias (de prorroga (dan|manejan|ofrecen)|dura (una |la )?prorroga)|informacion (de|sobre) (las |la )?prorrogas?|condiciones (de|para) (las |una )?prorrogas?)( por favor)?$'"
const paymentOptions = "message~'^(por favor )?(cuales son |dime |me das |enviame )?((los )?(metodos|medios|canales|opciones|formas) de pagos?( de finser ?pay)?|donde (puedo )?pagar( mi cuota)?|como (puedo )?pagar por (efecty|bancolombia|bre ?b)|cual es (la llave de bre ?b|el convenio de efecty))( por favor)?$'"
const quoted = value => "'" + value.replaceAll("'","''") + "'"

function replaceExactly(ddl,oldText,newText,count) {
  if(ddl.split(oldText).length!==count+1) throw Error('Unexpected collections public reply baseline')
  return ddl.replaceAll(oldText,()=>newText)
}

export async function installSaraPublicInfo(db) {
  const definition = async name => {
    const {rows}=await db.query("SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])
    if(rows.length!==1) throw Error('Collections public reply function unavailable')
    return rows[0].ddl.replaceAll('\r\n','\n')
  }
  const support=await definition('support_intent')
  if(!support.includes(balance)) {
    const marker='SELECT CASE WHEN message~'
    await db.query(replaceExactly(support,marker,'SELECT CASE '+balance+' WHEN message~',1))
  }
  let policy=await definition('policy')
  if(!policy.includes(quoted(generalExtension))) {
    if(!policy.includes(oldPayment)) throw Error('Missing existing payment reply')
    policy=policy.replaceAll(quoted(oldPayment),()=>quoted(payment))
    policy=replaceExactly(policy,quoted('Consulta tus cuotas y solicita una prórroga desde el WhatsApp principal o uno adicional autorizado. Si solo quieres pagar, elige Pagar cuota. Los recibos disponibles se envían al WhatsApp principal.'),quoted(continueReply),1)
    const marker='WHEN movil_collections_live.support_intent(raw) IS NOT NULL THEN'
    policy=replaceExactly(policy,marker+" 'request-document'",'WHEN '+general+" THEN 'clarification' WHEN "+paymentOptions+" THEN 'payment-help' "+marker+" 'request-document'",1)
    const prompt=" 'Claro, compárteme tu número de cédula para revisar tu crédito.'"
    await db.query(replaceExactly(policy,marker+prompt,'WHEN '+general+' THEN '+quoted(generalExtension)+' WHEN '+paymentOptions+' THEN '+quoted(payment)+' '+marker+prompt,1))
  }
  const candidate=await definition('candidate')
  if(!candidate.includes(quoted(menu))) {
    const oldMenu='Ya tengo la cédula que compartiste. Para revisar tu solicitud desde otro WhatsApp, elige cómo quieres seguir.'
    await db.query(replaceExactly(candidate,quoted(oldMenu),quoted(menu),1))
  }
  for(const name of ['reserve','start_send']) {
    const ddl=await definition(name)
    if(ddl.split(quoted(recovery)).length===3) continue
    await db.query(replaceExactly(ddl,quoted(oldRecovery),quoted(recovery),2))
  }
}
