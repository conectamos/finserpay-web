import { createHash } from 'node:crypto'

const version = 'finser-originacion-multientidad-privacidad-v1'
const purpose = 'gestionar-y-comparar-alternativas-de-financiacion-de-celular'
const title = 'Aviso de privacidad de tu solicitud de financiación'
const summary = 'Conoce quién trata tus datos, para qué los utilizamos, con qué financieras puedes compartirlos y cómo ejercer tus derechos antes de decidir si autorizas.'

const sections = Object.freeze([
  Object.freeze({
    heading: 'Quién gestiona tu información',
    text: 'El responsable del tratamiento de la información de este formulario es FINSER PAY S.A.S., NIT 902.052.909-4, con domicilio en Ibagué, Tolima. CONECTAMOS es la marca y el canal de atención comercial de esta misma entidad. MOVIL AI es su herramienta tecnológica interna de apoyo a la atención y gestión de la solicitud. Intercrédito de Colombia S.A.S. y Banco de Bogotá S.A. gestionan sus propias evaluaciones crediticias y el tratamiento de los datos en sus respectivos canales. Puedes consultar los avisos de referencia y los canales de atención indicados al final.',
  }),
  Object.freeze({
    heading: 'Qué datos se solicitan',
    text: 'Se solicitan únicamente los datos necesarios para tu solicitud, como identificación, nombres y apellidos, fecha de nacimiento, contacto, domicilio y datos económicos u ocupacionales cuando los requiera la financiera elegida. También se conservan datos técnicos y una constancia de tu decisión, su fecha, el alcance informado y los eventos necesarios para dar trazabilidad a la solicitud. El intercambio inicial se limita a los campos necesarios de cada financiera; tus referencias personales, datos biométricos, códigos de seguridad y firmas quedan fuera de ese intercambio.',
  }),
  Object.freeze({
    heading: 'Para qué utilizamos los datos',
    text: 'La finalidad de este formulario es gestionar y comparar alternativas de financiación para la compra de tu celular, preparar los datos que requiera cada entidad y tramitar las solicitudes que decidas gestionar, incluidas las evaluaciones crediticias y las consultas a centrales de riesgo que correspondan conforme a las condiciones y autorizaciones de la entidad. También podemos usar la información necesaria para verificar datos de la solicitud, prevenir accesos indebidos, registrar tus decisiones, atender tus solicitudes o reclamos y demostrar el cumplimiento de las obligaciones aplicables. El alcance de este formulario se limita a dichas finalidades.',
  }),
  Object.freeze({
    heading: 'Con qué financieras se comparten tus datos',
    text: 'De acuerdo con tu autorización y la entidad que elijas, los datos estrictamente necesarios podrán comunicarse a FINSER PAY S.A.S., NIT 902.052.909-4; Intercrédito de Colombia S.A.S. (SUMAS), NIT 800.139.398-6; y Banco de Bogotá S.A., NIT 860.002.964-4. Cada financiera aplica sus políticas y toma su decisión de crédito. Puedes pedir que limitemos los destinatarios antes de remitir tu información. Una entidad diferente o una finalidad adicional requerirá informarte y obtener el alcance de autorización que corresponda. Los prestadores tecnológicos que intervengan en la custodia y transmisión deben actuar bajo el alcance de su función y las medidas de seguridad y confidencialidad aplicables.',
  }),
  Object.freeze({
    heading: 'Tu decisión y tus datos sensibles',
    text: 'Autorizar este trámite es voluntario. Puedes aceptarlo, rechazarlo, solicitar que se limite a determinadas financieras o pedir que se detenga su uso futuro, cuando proceda. Si rechazas, el proceso multientidad se detiene. Para limitar destinatarios, indica cuáles autorizas mediante el canal de privacidad antes de que se comuniquen tus datos; FINSER deberá registrar tu instrucción y excluir de las remisiones futuras a las entidades no autorizadas. Este proceso está dirigido a personas mayores de edad. La información sensible y la de niñas, niños y adolescentes tienen protección especial: la respuesta a preguntas sobre esos datos es facultativa y su eventual tratamiento exige las condiciones y autorizaciones previstas por la ley.',
  }),
  Object.freeze({
    heading: 'Tu solicitud en el portal de cada financiera',
    text: 'Cada entidad puede pedirte sus propias autorizaciones y condiciones, validar tu identidad, enviarte un código de seguridad y solicitar tu firma. Tú conservas el control de esos pasos y la decisión de aceptar una oferta. Introduce códigos de seguridad, claves y firmas personalmente en el canal protegido de la entidad. El consentimiento de este formulario corresponde a la gestión inicial de alternativas de financiación; por sí solo no contrata un crédito, acepta una oferta ni acredita que se efectuó una consulta crediticia.',
  }),
  Object.freeze({
    heading: 'Protección y conservación de tus datos',
    text: 'La custodia de la información y de la constancia de tu decisión debe mantenerse mediante acceso restringido, controles de seguridad proporcionales, trazabilidad y confidencialidad. Los datos se conservarán durante el tiempo necesario para tramitar y documentar la solicitud, atender consultas y reclamos y cumplir obligaciones legales o contractuales aplicables. Si rechazas el tratamiento, se deberá conservar exclusivamente la evidencia estrictamente necesaria para acreditar y respetar tu decisión, durante el plazo que justifique esa finalidad o una obligación aplicable. Una vez termine la finalidad y el periodo obligatorio de conservación, procederá la supresión o anonimización conforme a la ley. Si existe obligación de conservar información, se limitará el acceso y uso al motivo que la justifique.',
  }),
  Object.freeze({
    heading: 'Cómo ejercer tus derechos',
    text: 'Puedes acceder gratuitamente a tus datos en los términos legales, conocer su uso, actualizarlos, rectificarlos, solicitar prueba o copia de tu autorización, presentar consultas y reclamos, pedir la limitación de destinatarios, revocar el consentimiento o solicitar la supresión cuando proceda. Para ejercer estos derechos, escribe a admin@finserpay.com con el asunto «Protección de datos – financiación». Indica qué derecho deseas ejercer, describe tu solicitud, suministra un medio de respuesta y, si la tienes, la referencia de tu solicitud. También puedes pedir orientación por el WhatsApp oficial de FINSER PAY +57 312 408 5562. Si se requiere verificar tu identidad, FINSER deberá hacerlo por un canal protegido. La solicitud de revocación o limitación que proceda deberá detener el tratamiento futuro o las remisiones correspondientes, sin afectar obligaciones de conservación aplicables. En relación con datos ya recibidos por otra financiera, consulta su canal de privacidad; FINSER deberá orientar la gestión que corresponda. Las consultas y reclamos se tramitarán conforme a los términos legales aplicables. Agotado el trámite ante el responsable o encargado correspondiente, puedes presentar una queja ante la Superintendencia de Industria y Comercio.',
  }),
  Object.freeze({
    heading: 'Plazos de atención de consultas y reclamos',
    text: 'Para las consultas de datos personales bajo el régimen general de la Ley 1581 de 2012, el plazo máximo es de diez días hábiles desde la recepción. Para los reclamos, el plazo máximo es de quince días hábiles contados desde el día siguiente a la recepción. Cuando proceda una ampliación legal, se deben informar sus motivos y la fecha de respuesta dentro del plazo correspondiente. El régimen especial de información financiera y crediticia de la Ley 1266 de 2008 se aplica cuando corresponda.',
  }),
  Object.freeze({
    heading: 'Consulta el aviso y las políticas de referencia',
    text: 'Este aviso describe el tratamiento previsto para el formulario de originación multientidad. Puedes consultar las políticas de referencia de FINSER PAY, CONECTAMOS, SUMAS y Banco de Bogotá mediante los enlaces indicados. También puedes pedir una copia del aviso y de la autorización por el canal de privacidad. Los cambios de finalidad o destinatarios que afecten tu consentimiento deberán informarse antes de realizar el tratamiento correspondiente.',
  }),
])

const privacyLinks = Object.freeze([
  Object.freeze({ label: 'FINSER PAY · política de privacidad vigente del portal de clientes', href: 'https://finserpay.com/politica-privacidad' }),
  Object.freeze({ label: 'CONECTAMOS · aviso del CRM y WhatsApp', href: 'https://conectamos.app/privacidad' }),
  Object.freeze({ label: 'SUMAS · políticas', href: 'https://sumas.co/nuestraspoliticas/' }),
  Object.freeze({ label: 'Banco de Bogotá · protección de datos personales', href: 'https://www.bancodebogota.com/atencion-al-cliente/proteccion-al-consumidor/proteccion-datos-personales' }),
])

const contacts = Object.freeze([
  Object.freeze({ label: 'FINSER PAY · correo de solicitudes de privacidad', value: 'admin@finserpay.com' }),
  Object.freeze({ label: 'FINSER PAY · WhatsApp oficial de orientación', value: '+57 312 408 5562 (finserpay.com/#soporte)' }),
  Object.freeze({ label: 'CONECTAMOS · contacto existente del canal comercial', value: 'andres03bk@gmail.com' }),
  Object.freeze({ label: 'SUMAS · atención de créditos', value: '(604) 604 26 26' }),
])

// The property owner approved this exact notice and its rights channels. That approval
// covers the notice text, while technical and operational readiness is independently
// required before real processing can take place.
const activationReadiness = Object.freeze({
  contentApprovedByOwner: true,
  verified: false,
  pending: Object.freeze([
    'Documentar el alcance operativo y los responsables internos de FINSER PAY en la originación, conforme a la declaración del propietario de que CONECTAMOS es su marca/canal y MOVIL AI su herramienta interna.',
    'Verificar la operación de los canales de derechos confirmados por el propietario y comprobar los enlaces vigentes de las entidades destinatarias.',
    'Poner a disposición la política de tratamiento que cubra este formulario de originación multientidad, con el aviso aprobado, sus procedimientos de derechos y el plazo de conservación aplicable.',
    'Acreditar custodia duradera previa al tratamiento, medidas de seguridad y aplicación efectiva de decisiones, limitaciones, revocaciones y mínima comunicación a las financieras.',
  ]),
})

// Fixed order and explicit tuples bind every visible notice field to the version.
const canonicalMaterial = [
  version,
  purpose,
  title,
  summary,
  sections.map(section => [section.heading, section.text]),
  privacyLinks.map(link => [link.label, link.href]),
  contacts.map(contact => [contact.label, contact.value]),
]
const digest = createHash('sha256').update(JSON.stringify(canonicalMaterial), 'utf8').digest('hex')

export const MULTI_FINANCE_PRIVACY_NOTICE = Object.freeze({
  version,
  digest,
  purpose,
  title,
  summary,
  sections,
  privacyLinks,
  contacts,
  approvedForRealClients: true,
  activationReadiness,
})
