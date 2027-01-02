import {generalExtension} from './sara-public-info.mjs'

const sqlString = value => "'" + value.replaceAll("'","''") + "'"
const normalized = "trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))"
const greetingPrefix='(hola|buenos dias|buen dia|buenas tardes|buenas noches|buenas)'
const courtesy = value => `trim(regexp_replace(regexp_replace(${value},'^${greetingPrefix} (sara |diana )?',''),'( por favor| porfa| gracias)$',''))`
const extension = 'movil_collections_live.natural_extension_request'
const extensionPattern = '^(por favor |porfa )?(quiero |quisiera |deseo |necesito |solicito |puedo (pedir|solicitar|tener) |(me )?(puede(n|s)? |podria(n|s)? )(dar(me)?|conceder(me)?|regalar(me)?|ayudar(me)? con) |me (das|regalas|dan|regala|concede) )?(una? |la |el )?(prorroga|plazo adicional|plazo)( de (un|uno|dos|[12]) dias?)?( para (pagar|mi cuota))?$'
export const saraNaturalExtensionLegacyBody=`
    SELECT phrase ~ ${sqlString(extensionPattern)} AND phrase NOT IN ('plazo','el plazo','un plazo')
    FROM (SELECT ${courtesy(normalized)} AS phrase) request
  `
const how = '^(por favor )?(como (hago( para)?|puedo|se hace para|se debe) (pedir|solicitar|obtener)|como (pedir|solicitar)|que (debo hacer|necesito) para (pedir|solicitar))( una| la)? prorroga( de (pago|mi cuota))?$'
const payoff = [
  'para (cancelar|pagar|liquidar)( por completo| completa| todo| toda)? (la|mi|el) (deuda|credito)( completa| total| en su totalidad)? (en cuanto (me )?(quedaria|kedaria|queda|keda)|cuanto (es|seria|debo|me cuesta))',
  '(en cuanto|cuanto) (me )?(queda|keda|quedaria|kedaria|sale|saldria) (pagar|liquidar|cancelar) (todo |toda |completa )?(el |mi |la )?(credito|deuda)( hoy| completa| por completo)?',
  'cuanto (me )?(queda|keda|quedaria|kedaria) para (cancelar|liquidar|pagar) (todo|toda la deuda|(el|mi) credito)( hoy)?',
  '(quiero|quisiera|necesito) (liquidar|cancelar|pagar) (por completo |toda |todo |completa )?(mi|la|el) (deuda|credito)( completa| en su totalidad| hoy)?',
  '(quisiera saber |me (puede|puedes|podria) decir |dime |necesito saber |quiero saber )?(cuanto (debo|me falta por pagar)( de (mi|el) credito| de mi deuda| en total| hoy)?|cual es (mi |el )?saldo( de (mi|el) credito)?)',
  '(quiero |quisiera |necesito |consultar |ver )?(mi |el )?estado de (mi |el )?(credito|cuenta)',
].join('|')
const ordinaryDebt = `phrase ~ ${sqlString('^('+payoff+')$')}`
const person='(un(a)? (asesor(a)?|agente|persona|operador(a)?|analista)( human[oa]| real)?|(el |la |mi )?(asesor(a)?|operador(a)?|supervisor(a)?|analista|gerente|representante)|alguien (real|humano)|una persona|[[:alpha:]]{2,30}( [[:alpha:]]{2,30})?)'
const human = [
  '((un(a)? )?(asesor(a)?|agente humano|operador(a)?|humano|representante))',
  '(quiero|quisiera|necesito|prefiero) (un(a)? )?(asesor(a)?|agente humano|persona real|operador(a)?|humano|representante)',
  '(quiero |necesito |quisiera |deseo |prefiero |puedo )?(hablar|comunicarme|contactar) (con |a )'+person,
  '(pasame|paseme|comuniqueme|comunicame|transfierame|transfiereme|pongame|ponme) (con |a )'+person,
  '(me )?(puedes|puede|podria|podrias) (pasar(me)?|comunicar(me)?|transferir(me)?) (con |a )'+person,
  '(quiero|quisiera|prefiero|necesito) que (me atienda(n)? |me llame |me contacte )'+person,
  '(quiero|quisiera|prefiero|necesito) que '+person+' me (atienda|llame|contacte)',
].join('|')
const specialist='((la |mi )?facturacion (de(l)?|para el) aliado|la factura (de(l)?|para el) aliado|enrolamiento (de(l)?|de mi) (equipo|telefono)|garantia (de(l)?|de mi) (equipo|celular|telefono)|un (nuevo )?estudio de credito)'
const humanRequest = `((phrase ~ ${sqlString('^('+human+')( (por|sobre|para) .{1,100})?$')} AND phrase !~ '(con (usted(es)?|sara|calma|respeto|el bot)|contigo)( |$)') OR phrase ~ ${sqlString('(^| )'+specialist+'( |$)')})`
const greeting = `message ~ ${sqlString('^'+greetingPrefix+'( (sra |sr |doña |don )?[[:alpha:]]{2,30}( [[:alpha:]]{2,30})?)? (espero (que )?(este(n|s)?|se encuentre(n|s)?) (muy )?bien|como esta(s)?|como le va)$')} OR message ~ ${sqlString('^'+greetingPrefix+' (sara|diana|finser pay)$')}`
const greetingType="CASE WHEN message ~ '^buen(os)? dia' THEN '¡Buenos días!' WHEN message ~ '^buenas tardes' THEN '¡Buenas tardes!' WHEN message ~ '^buenas noches' THEN '¡Buenas noches!' ELSE '¡Hola!' END || ' Cuéntame, ¿qué necesitas revisar de tu crédito?'"
const clarify = 'Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'
const handoff = 'Quiero ayudarte con esto. Voy a solicitar que un asesor revise tu mensaje.'

function once(text,before,after) {
  if(text.split(before).length!==2) throw Error('Unexpected Sara natural-language migration baseline')
  return text.replace(before,()=>after)
}

export async function installSaraNaturalLanguage(db) {
  const read=async name=>(await db.query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[name])).rows[0].ddl.replaceAll('\r\n','\n')
  await db.query(`CREATE OR REPLACE FUNCTION ${extension}(raw text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $f$${saraNaturalExtensionLegacyBody}$f$`)
  await db.query(`REVOKE ALL ON FUNCTION ${extension}(text) FROM PUBLIC`)
  const callers=await db.query(`SELECT bool_and(has_function_privilege(proowner,$1::regprocedure,'EXECUTE')) AS ok FROM pg_proc
   WHERE oid IN ('movil_collections_live.policy(text,jsonb)'::regprocedure,'movil_collections_live.support_intent(text)'::regprocedure,
   'movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'::regprocedure,'movil_collections_live.candidate(text,text,text,uuid,uuid)'::regprocedure)`,[extension+'(text)'])
  if(callers.rows[0]?.ok!==true) throw Error('Existing classifier lacks authority for extension language')

  const source = ' FROM normalized CROSS JOIN LATERAL (SELECT '+courtesy('message')+' AS phrase) natural_words'
  let intent=await read('movil_collections_live.support_intent(text)')
  if(!intent.includes('natural_words')){
    intent=once(intent,'ELSE NULL END FROM normalized',`WHEN ${ordinaryDebt} OR ${extension}(raw) THEN 'balance' ELSE NULL END${source}`)
    await db.query(intent)
  }
  let policy=await read('movil_collections_live.policy(text,jsonb)')
  if(!policy.includes('natural_words')){
    policy=once(policy,'FROM normalized',source.trim())
    // An explicit STOP remains native even when WhatsApp includes a caption.
    const attachment="WHEN attachment IS NOT NULL AND attachment<>'null'::jsonb THEN "
    policy=once(policy,attachment+"'handoff'","WHEN message='no enviar mensajes' THEN 'native' "+attachment+"'handoff'")
    const attachmentText="'Recibí tu mensaje. Voy a solicitar que un asesor revise tu caso.'"
    policy=once(policy,attachment+attachmentText,"WHEN message='no enviar mensajes' THEN '' "+attachment+attachmentText)
    const questions=`phrase ~ ${sqlString(how)}`
    const humanCase='WHEN '+humanRequest+' THEN '
    const howCase='WHEN '+questions+' THEN '
    const greetingCase='WHEN '+greeting+' THEN '
    policy=once(policy,"ELSE 'handoff' END,",humanCase+"'handoff' "+howCase+"'clarification' "+greetingCase+"'greeting' ELSE 'clarification' END,")
    policy=once(policy,'ELSE '+sqlString(handoff)+' END',humanCase+sqlString(handoff)+' '+howCase+sqlString(generalExtension)+' '+greetingCase+greetingType+' ELSE '+sqlString(clarify)+' END')
    await db.query(policy)
  }
  const bundle=await read('movil_collections_identity.read_bundle(text,text,text,uuid,uuid)')
  const sameScope=`(t.alternate_grant IS NULL OR t.can_extend OR NOT ${extension}(t.request_text))`
  if(!bundle.includes(sameScope)){
    const guard='WHERE t.supplied_document IS NOT NULL AND '
    await db.query(once(bundle,guard,guard+sameScope+' AND '))
  }
}
