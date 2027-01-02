import persistedCreditStatusCopies from './persisted-credit-status-copies.json'

const saraPaymentChannels = [
  '💚 *Bre-B:* llave 902052909 · FINSER PAY',
  '🏦 *Bancolombia (ahorros):* 06800016173',
  '🏪 *Efecty:* convenio 113950 · referencia: cédula del titular',
  '🌐 *Portal:* https://finserpay.com/clientes',
]

const saraPaymentClosing = 'Si tienes dudas, te ayudo.'

export const saraPaymentHelp = [
  '¡Con gusto! Te recomiendo pagar por Bre-B.',
  '',
  ...saraPaymentChannels,
  '',
  saraPaymentClosing,
].join('\n')

export const saraPayInstallmentPaid = 'Tu crédito está pagado. No tienes cuotas por pagar.'
export const saraPayInstallmentMultiple = 'Tienes varios créditos con cuotas pendientes. ¿Cuál deseas pagar? Puedes consultar cada crédito en https://finserpay.com/clientes.'
export const saraPayInstallmentNativeMarker = 'Consultar valor de cuota para pagar.'
const saraPayInstallmentSuffix = [
  'Te comparto las opciones para realizar tu pago.',
  '',
  'Te recomiendo pagar por *Bre-B*.',
  '',
  ...saraPaymentChannels,
  '',
  saraPaymentClosing,
].join('\n')

// A verified name is one official first-name token, never a chat nickname or
// interpolated prose. No markup, whitespace, numbers or control characters.
export const isSafeHolderFirstName = (value:unknown):value is string => typeof value==='string'&&
  value.length<=40&&value===value.normalize('NFC')&&/^\p{L}[\p{L}\p{M}]*(?:[-'’]\p{L}[\p{L}\p{M}]*)*$/u.test(value)

export function saraPayInstallmentCopy(firstName:string|null,amount:string){
  const greeting=isSafeHolderFirstName(firstName)?`Claro, *${firstName}* 😊`:'Claro 😊'
  return `${greeting}\n\n💳 *VALOR CUOTA: ${amount}*\n\n${saraPayInstallmentSuffix}`
}

// The official amount and optional holder name may not be decorated by a
// dialogue-model presentation. Match the complete reviewed message layout.
export function isSaraPayInstallmentCopy(value:string){
  if(value===saraPayInstallmentPaid||value===saraPayInstallmentMultiple)return true
  const boundary='\n\n'+saraPayInstallmentSuffix
  if(!value.endsWith(boundary))return false
  const [greeting,amount,...extra]=value.slice(0,-boundary.length).split('\n\n')
  const named=/^Claro, \*(.+)\* 😊$/.exec(greeting)
  return extra.length===0&&(greeting==='Claro 😊'||isSafeHolderFirstName(named?.[1]))&&/^💳 \*VALOR CUOTA: \$ [\d.]+(?:,\d{1,2})?\*$/.test(amount??'')
}

export const saraPublicRecovery = 'No pude verificar la titularidad desde este WhatsApp. Puedo orientarte con los pagos y las prórrogas. Para consultar los datos de un crédito o aplicar una prórroga necesito una autorización vigente del titular.\n\n' + saraPaymentHelp

export const saraCreditLookupUnverified = 'Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'
export const saraTerminalCreditDenial = 'No pude verificar el crédito con los datos de este chat. ¿Puedes revisar la cédula del titular?'

export const saraPayoffGuidance = {
  request: 'Claro, te ayudo a revisar el valor para cancelar la deuda. Compárteme el número de cédula del titular del crédito.',
  device: 'Gracias por compartir el IMEI. Para revisar la liquidación necesito la cédula del titular.',
  followUp: 'Con gusto, te ayudo a encontrar la solución. Estoy pendiente de la cédula del titular para revisar la liquidación.',
  secondDevice: 'Recibí el segundo IMEI. Con la cédula del titular revisamos los créditos y el valor para liquidarlos.',
} as const

export const saraBirthyearOffer = 'Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.'
export const saraBirthyearPrompt = 'Escribe tu año de nacimiento con cuatro dígitos para continuar.'
export const saraBirthyearRetry = 'No pude validar tu acceso. Revisa el año e inténtalo nuevamente.'
export const saraBirthyearBlocked = 'No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.'
export const saraReadSessionPrompt = 'Escribe tu año de nacimiento con 4 dígitos. Al validarlo, podrás consultar tu crédito desde este WhatsApp durante 60 días. Si el teléfono es prestado, escribe «Cerrar sesión» al terminar.'
export const saraReadSessionRetry = 'Revisa tu año de nacimiento e inténtalo de nuevo. El acceso para consultas dura 60 días. Para terminarlo, escribe «Cerrar sesión».'
export const saraReadLogoutCopy = 'Listo, cerramos la consulta en este chat. Cuando quieras volver a revisar tu crédito, escríbeme y te ayudo.'
export const saraBirthyearCopies:readonly string[] = [saraBirthyearOffer,saraBirthyearPrompt,saraBirthyearRetry,saraBirthyearBlocked,saraReadSessionPrompt,saraReadSessionRetry]

export const saraGeneralExtension = 'Las prórrogas de FINSER PAY son de uno o dos días a partir del vencimiento original de la cuota, siempre que el crédito cumpla las condiciones. Si quieres solicitarla, dime que deseas una prórroga y revisamos.'

export const saraExtensionLimit = 'Puedo ayudarte con una prórroga de uno o dos días desde la fecha original de vencimiento, si tu crédito aplica. El máximo son dos días. ¿Quieres revisar esa opción?'

export const saraPublicMenu = 'Ya tengo la cédula que compartiste. Puedes pagar o revisar las opciones de autogestión.'
export const saraIdentifiedMenu = '¡Listo! ¿Qué quieres revisar de tu crédito?'
export const saraVerificationGuide = 'Por seguridad necesito confirmar tu identidad para esta consulta. Pulsa VALIDAR IDENTIDAD en mi mensaje anterior.'
export const saraReadDelayed = 'Disculpa la demora. No pude consultar el crédito en este momento. Vuelve a elegir la opción en unos segundos o entra a https://finserpay.com/clientes.'
export const saraMenuDocument = 'Para revisar tu crédito, compárteme la cédula del titular, sin puntos ni espacios.'
// This greeting is an identity request, never a social prompt for the model.
export const saraGreetingDocument = '¡Hola! 😊 ¿Me compartes la cédula del titular para ayudarte?'
export const saraPaymentProofDocument = 'Recibí tu comprobante. Para verificar si el pago fue aplicado, compárteme la cédula del titular.'
export const saraCorrectedDocumentPrompt = 'Vi que editaste un mensaje. Confírmame la cédula del titular, sin puntos ni espacios.'
export const saraDocumentAcknowledged = 'Recibí tu cédula. ¿Quieres revisar un pago o algún dato de tu crédito?'
export const saraPaymentImagePrompt = 'Recibí tu imagen. Si es un comprobante, dime «Validar el pago» para revisarlo.'
export const saraReportedPaymentNativeMarker = 'Consultar recibo reciente del pago informado.'
export const saraReportedPaymentCopy = 'Gracias por avisarme. Por favor, envíame el comprobante de pago para que podamos revisarlo.'
export const saraImageHandoff = 'Recibí tu imagen. Voy a pasarla a un asesor para que la revise.'
// Historical wording must not reach customers after the human-image handoff.
// Compare the complete phrases, allowing for signing, punctuation, accents or
// whitespace changes in a stored presentation. Typed payment questions remain valid.
const imageCopyWords=(value:string)=>value.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const retiredImageCopy=[saraPaymentProofDocument,saraPaymentImagePrompt].map(imageCopyWords)
export function isRetiredSaraImageCopy(value:unknown):boolean{
  if(typeof value!=='string')return false
  const text=' '+imageCopyWords(value)+' '
  return retiredImageCopy.some(copy=>text.includes(' '+copy+' '))
}
// Only the native credit lookup can select these after holder verification.
export const saraPersistedCreditStatusCopies = persistedCreditStatusCopies
export const isSaraPersistedCreditStatusCopy=(value:string)=>Object.values(saraPersistedCreditStatusCopies).includes(value)
export const saraVerifiedServiceCopies:readonly string[] = [
  saraIdentifiedMenu,
  'Por privacidad, los recibos se envían únicamente al WhatsApp principal de tu crédito. Puedes pedirlos desde ese número.',
  'Ya puedes consultar tu crédito. Para cambiar la fecha de pago, usa el WhatsApp principal o uno autorizado para prórrogas.',
  'Por ahora, este crédito solo permite consultas por WhatsApp. No se registró ninguna prórroga.',
  'Ese botón ya no está vigente. No hice ningún cambio. Si quieres revisar los plazos disponibles, escribe «prórroga».',
  ...Object.values(saraPersistedCreditStatusCopies),
]

export const saraPublicContinue = 'Puedo orientarte con los pagos y las prórrogas. Para consultar un crédito o aplicar una prórroga necesito una autorización vigente del titular. Los recibos se envían al WhatsApp principal.'

// These greetings invite a natural conversation. The SQL classifier chooses
// the greeting from the received words without guessing a local time of day.
export const saraNaturalGreetings = [
  '¡Hola! 😊 ¿En qué puedo ayudarte hoy?',
  '¡Buenos días! 😊 ¿En qué puedo ayudarte hoy?',
  '¡Buenas tardes! 😊 ¿En qué puedo ayudarte hoy?',
  '¡Buenas noches! 😊 ¿En qué puedo ayudarte hoy?',
  '¡Hola! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?',
  '¡Buenos días! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?',
  '¡Buenas tardes! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?',
  '¡Buenas noches! 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?',
] as const
