import {payment} from './sara-public-info.mjs'
const signature='movil_collections_live.policy(text,jsonb)'
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const wellness='(como esta(s)?|como le va|como va(s)?|que tal|todo bien)'
// Match the entire social turn, protecting mixed financial questions.
const greetingPattern='^(hola )?(buenas? tarde|buenas? noche)( (sara|diana|sofia|finser pay))?( '+wellness+')?$'
const greeting='message ~ '+quote(greetingPattern)
const greetingCopy="(CASE WHEN message ~ '(^| )tarde( |$)' THEN '¡Buenas tardes!' ELSE '¡Buenas noches!' END) || CASE WHEN message ~ "+quote('(^| )'+wellness+'( |$)')+" THEN ' 😊 Muy bien, gracias. ¿En qué puedo ayudarte hoy?' ELSE ' 😊 ¿En qué puedo ayudarte hoy?' END"
// Explicit future payment intent. Past payment, receipt, amount/identity
// questions and mixed clauses retain their native routing.
const futurePaymentPattern='^((hola )?(buen(os)? dias?|buenas? tardes?|buenas? noches?) |hola )?(por favor )?(voy a pagar|quiero pagar|quisiera pagar|necesito pagar|deseo pagar|pienso pagar|voy a abonar|voy a realizar el pago de) (mi |la |una )?cuota( de hoy)?( hoy| ma(n|ñ)ana)?( por favor)?$'
const futurePayment='message ~ '+quote(futurePaymentPattern)
const oldKind="WHEN message IN ('hola','buenas','buenos dias','buenas tardes','buenas noches','que tal') THEN 'greeting'"
const oldCopy="WHEN message='buenos dias' THEN '¡Buenos días! Cuéntame, ¿qué necesitas revisar de tu crédito?'"
const replacements=[
  [oldKind,"WHEN "+greeting+" THEN 'greeting' WHEN "+futurePayment+" THEN 'payment-help' "+oldKind],
  [oldCopy,"WHEN "+greeting+" THEN "+greetingCopy+" WHEN "+futurePayment+" THEN "+quote(payment)+" "+oldCopy],
]
async function definition(db){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.prorows::int AS estimate,p.procost::int AS cost,
    p.proowner::text AS owner,p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,p.proconfig::text AS config,
    p.proowner=current_user::regrole AS owned FROM pg_proc p WHERE p.oid=$1::regprocedure`,[signature])
  if(rows.length!==1)throw Error('Missing Sara policy')
  const {body,ddl,...authority}=rows[0]
  if(!authority.owned||authority.definer!==false||authority.volatility!=='i'||authority.estimate!==1||authority.config!=='{search_path=pg_catalog}')
    throw Error('Unexpected Sara policy metadata')
  return {body:body.replaceAll('\r\n','\n'),ddl:ddl.replaceAll('\r\n','\n'),authority}
}
function installed(body){
  const matches=replacements.map(([,next])=>body.split(next).length===2)
  if(matches.some(Boolean)&&!matches.every(Boolean))throw Error('Partial Sara payment intent installation')
  return matches.every(Boolean)
}
export async function installSaraPaymentIntentRecovery(db){
  const before=await definition(db)
  if(installed(before.body))return
  let revised=before.body
  for(const [previous,next] of replacements){
    if(revised.split(previous).length!==2)throw Error('Unexpected Sara payment intent baseline')
    revised=revised.replace(previous,()=>next)
  }
  if(before.ddl.split(before.body).length!==2)throw Error('Unexpected Sara policy definition')
  await db.query(before.ddl.replace(before.body,()=>revised))
  const after=await definition(db)
  if(after.body!==revised||JSON.stringify(after.authority)!==JSON.stringify(before.authority)||!installed(after.body))
    throw Error('Sara payment intent changed policy authority')
}
export async function verifySaraPaymentIntentRecovery(db){
  const current=await definition(db)
  if(!installed(current.body))throw Error('Sara payment intent not installed')
  return true
}

// A customer asking how to make a payment can get the existing official
// instructions without waiting for a language model. Match the entire request
// to avoid answering a receipt, past payment, settlement or dispute this way.
const makePayment='^((hola|buen(as|os)? (dias?|tardes?|noches?))( sara)? )?(por favor )?'+
  '(para (un|el|mi) (pago|abono)|'+
  '((quiero|quisiera|necesito|voy a|deseo|me gustaria|para|como (puedo|hago para)|donde (puedo|se puede)) )?'+
  '(realizar|hacer|efectuar) (un|el|mi) (pago|abono)( de (la |mi |una )?cuota)?|'+
  'como (realizo|hago|efectuo) (un|el|mi) pago|'+
  '(para |quiero |necesito |voy a )?pagar (una |la |mi )?cuota)( hoy)?( por favor| porfa| gracias)?$'
const directRule='WHEN message ~ '+quote(makePayment)+' THEN '
const directPhrases=replacements.map(([,marker],index)=>[marker,directRule+(index===0?"'payment-help'":quote(payment))+' '+marker])
export async function installSaraDirectPaymentPhrases(db){
  await applyPhrases(db,directPhrases)
}

// The original payment instructions stay authoritative. Only explicit how-to
// questions belong here, never a report of a transfer or a payment review.
const installment='( (una |la |mi )?cuota)?'
const howToPay='^((hola|buenas|buenos dias|buenas tardes|buenas noches) (sara )?)?(por favor )?('+
  '(como|donde|por donde) ((hago para |hacer para |puedo |podria |debo |se puede )?pagar|pago|se paga)'+installment+
  '|(como|donde|por donde) se (hace|realiza) (el |un )?pago( de (la |mi |una )?cuota)?'+
  '|(para|puedo|voy a|necesito|quiero|quisiera|deseo) pagar'+installment+
  '|(hacer|realizar|efectuar) pago( de (la |mi |una )?cuota)?)( hoy)?( por favor| porfa| gracias)?$'
const guidance=directPhrases.map(([,existing],i)=>[existing,"WHEN message ~ "+quote(howToPay)+" THEN "+
  (i===0?"'payment-help'":quote(payment))+' '+existing])
export async function upgradeSaraPaymentQuestions(db){
  await installSaraDirectPaymentPhrases(db)
  await applyPhrases(db,guidance)
  const {rows}=await db.query(`SELECT count(*)=3 AND bool_and(p.action_kind IS NOT DISTINCT FROM 'payment-help'
    AND p.reply_text IS NOT DISTINCT FROM $1::text) AS ok
    FROM (VALUES ('Cómo hago para pagar'),('Pagar una cuota'),('Voy a pagar cuota')) AS asks(body)
    CROSS JOIN LATERAL movil_collections_live.policy(asks.body,NULL::jsonb) p`,[payment])
  if(!rows[0]?.ok)throw Error('Sara payment question response mismatch')
}

async function applyPhrases(db,phrases){
  const before=await definition(db)
  if(!installed(before.body))throw Error('Missing existing payment intent recovery')
  const present=phrases.map(([,next])=>before.body.split(next).length===2)
  if(present.every(Boolean))return
  if(present.some(Boolean))throw Error('Partial payment phrases installation')
  let body=before.body
  for(const [marker,next] of phrases){
    if(body.split(marker).length!==2)throw Error('Unexpected payment phrases baseline')
    body=body.replace(marker,()=>next)
  }
  if(before.ddl.split(before.body).length!==2)throw Error('Unexpected payment policy definition')
  await db.query(before.ddl.replace(before.body,()=>body))
  const after=await definition(db)
  if(after.body!==body||JSON.stringify(after.authority)!==JSON.stringify(before.authority)||!installed(after.body))
    throw Error('Payment phrase installation changed policy authority')
}
