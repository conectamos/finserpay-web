import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'
import {upgradeSaraPayInstallmentDialogue,verifySaraPayInstallmentDialogue} from './sara-dapta-dialogue.mjs'
import {saraTerminalDenialProjection} from './sara-image-handoff.mjs'

const identity='movil_collections_identity',live='movil_collections_live'
const support=live+'.support_intent(text)',topic=live+'.account_question_topic(text)'
const policy=live+'.policy(text,jsonb)',birth=identity+'.birth_topic(text)'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const bundle=identity+'.read_bundle(text,text,text,uuid,uuid)'
const hash=value=>createHash('sha256').update(value).digest('hex')
const q=value=>"'"+value.replaceAll("'","''")+"'"
export const saraPayInstallmentCandidateCopy='Consultar valor de cuota para pagar.'
const paymentCopy=`¡Con gusto! Te recomiendo pagar por Bre-B.

💚 *Bre-B:* llave 902052909 · FINSER PAY
🏦 *Bancolombia (ahorros):* 06800016173
🏪 *Efecty:* convenio 113950 · referencia: cédula del titular
🌐 *Portal:* https://finserpay.com/clientes

Si tienes dudas, te ayudo.`

// The exact menu action is an individualized read, unlike public payment
// instructions. Authentication and credit selection remain in read_bundle.
const supportBefore="WHEN message IN ('liquidar deuda','extension fecha de pago') THEN 'balance'"
const supportAfter="WHEN message='pagar cuota' THEN 'balance' "+supportBefore
const topicBefore="WHEN msg='cuotas pendientes' THEN 'installment-count'"
const topicAfter="WHEN msg='pagar cuota' THEN 'pay-installment' "+topicBefore
const birthBefore="'payment-status','financing-cost','hypothetical-payment')"
const birthAfter="'payment-status','financing-cost','hypothetical-payment','pay-installment')"
const policyKindBefore="WHEN message='pagar cuota' THEN 'payment-help'"
const policyKindAfter="WHEN message='pagar cuota' THEN 'request-document'"
const policyReplyBefore="WHEN message='pagar cuota' THEN "+q(paymentCopy)
const policyReplyAfter="WHEN message='pagar cuota' THEN "+q('Claro, compárteme tu número de cédula para revisar tu crédito.')

// A direct, native balance candidate has an internal marker for the runtime
// and the model admission guard. The same marker covers the document/year
// response to a previously recognized payment request. No credit values or
// names are read through the candidate function.
const exactTopic=raw=>`${live}.account_question_topic(${raw})='pay-installment'`
const payRequest=raw=>`(${exactTopic(raw)} OR ((${identity}.sara_document_text(${raw}) IS NOT NULL OR ${raw}~'[0-9]{4}') AND (
  EXISTS(SELECT FROM ${identity}.birth_document_context(s,rev,proof,inbound) d JOIN public."AttentionMessage" req ON req.id=d.request_inbound_id WHERE ${exactTopic('req.text')})
  OR EXISTS(SELECT FROM ${identity}.birth_active_context(s,rev,proof,inbound) session WHERE ${exactTopic('session.request_text')}))))`
// Preserve the exact prior outer image/terminal-denial projection and each
// protected inner projection; only decorate the native balance descriptor.
const nativeOpenBefore=saraTerminalDenialProjection+'\n FROM ('
const nativeOpenAfter=nativeOpenBefore+`SELECT base.inbound_id,base.conversation_id,base.conversation_version,base.inbound_at,base.contact_key,base.inbound_wamid,base.action_kind,
 CASE WHEN base.action_kind='balance' AND ${payRequest('pay_message.text')} THEN ${q(saraPayInstallmentCandidateCopy)} ELSE base.reply_text END
 FROM (`
const nativeAlias='base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)'
const nativeJoin='\n JOIN public."AttentionMessage" current_message ON current_message.id=base.inbound_id'
const nativeCloseBefore=nativeAlias+nativeJoin
const nativeCloseAfter=nativeAlias+'\n JOIN public."AttentionMessage" pay_message ON pay_message.id=base.inbound_id) '+nativeAlias+nativeJoin

// Only the selected, authorized credit may supply a salutation. Prefer the
// structured official first name, with a conservative first-token fallback
// for legacy records. Invalid names and ambiguous credit selections yield null.
const firstToken=`split_part(trim(regexp_replace(coalesce(NULLIF(trim(to_jsonb(credit)->>'clientePrimerNombre'),''),to_jsonb(credit)->>'clienteNombre',''),'[[:space:]]+',' ','g')),' ',1)`
const nameProjection=`
 || CASE WHEN t.intent='balance' AND NOT t.holder_year_extension AND ${exactTopic('t.request_text')}
   THEN jsonb_build_object('holderFirstName',CASE WHEN (SELECT count(*) FROM selected_credits)=1 THEN (
     SELECT CASE WHEN name.value~'^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+(?:[''-][A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+)*$' AND length(name.value)<=40 THEN name.value END
     FROM selected_credits selected JOIN public."Credito" credit ON credit.id=selected.id
     CROSS JOIN LATERAL (SELECT ${firstToken} AS value) name) END) ELSE '{}'::jsonb END`
const bundleBefore=" ELSE NULL END FROM identity_ok t WHERE movil_collections_identity.sara_image_handoff_route(s,rev,proof,inbound) IS NULL"
const bundleAfter=nameProjection+'\n'+bundleBefore

const edits=[
 [support,supportBefore,supportAfter,false],[topic,topicBefore,topicAfter,false],
 [policy,policyKindBefore,policyKindAfter,false],[policy,policyReplyBefore,policyReplyAfter,false],
 [birth,birthBefore,birthAfter,true],[native,nativeOpenBefore,nativeOpenAfter,true],[native,nativeCloseBefore,nativeCloseAfter,true],
 [bundle,bundleBefore,bundleAfter,true],
]
function once(body,before,after){
 if(body.split(before).length!==2)throw Error('Unexpected pay-installment SQL baseline: '+before.slice(0,100))
 return body.replace(before,()=>after)
}
async function definition(db,signature){
 const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,to_jsonb(p)-'prosrc' AS authority
   FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[signature])
 if(rows.length!==1)throw Error('Missing pay-installment function: '+signature)
 return rows[0]
}
async function replaceBody(db,signature,prior,body,managed){
 if(prior.ddl.split(prior.body).length!==2)throw Error('Pay-installment DDL drift')
 await db.query(prior.ddl.replace(prior.body,()=>body))
 const actual=await definition(db,signature)
 if(actual.body!==body||JSON.stringify(actual.authority)!==JSON.stringify(prior.authority))throw Error('Pay-installment authority drift')
 const hashes=[hash(body),hash(prior.body)]
 if(managed&&(await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
   WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[signature,...hashes])).rows.length!==1)
   throw Error('Pay-installment birth manifest drift: '+signature)
 if(signature===native&&((await db.query('UPDATE movil_audio.manifest SET native_sha=$1 WHERE native_sha=$2 RETURNING native_sha',hashes)).rows.length!==1||
   (await db.query('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$3 AND function_sha=$2 RETURNING signature',[...hashes,native])).rows.length!==1))
   throw Error('Pay-installment voice manifest drift')
}
export async function upgradeSaraPayInstallment(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 if((await definition(db,support)).body.includes(supportAfter))return verifySaraPayInstallment(db)
 for(const signature of new Set(edits.map(([signature])=>signature))){
   const prior=await definition(db,signature),changes=edits.filter(([name])=>name===signature)
   const next=changes.reduce((body,[,before,after])=>once(body,before,after),prior.body)
   await replaceBody(db,signature,prior,next,changes[0][3])
 }
 await upgradeSaraPayInstallmentDialogue(db)
 return verifySaraPayInstallment(db)
}
export async function verifySaraPayInstallment(db){
 await verifySaraBirthyearAuth(db,{access:'active'})
 await verifySaraPayInstallmentDialogue(db,{access:'active'})
 for(const [signature,,after] of edits){
   if((await definition(db,signature)).body.split(after).length!==2)throw Error('Pay-installment installation drift: '+signature)
 }
 const {rows:[result]}=await db.query(`SELECT
   (SELECT bool_and(${live}.support_intent(raw)='balance' AND ${exactTopic('raw')} AND ${identity}.birth_topic(raw)='pay-installment'
     AND (SELECT p.action_kind FROM ${live}.policy(raw,NULL) p)='request-document') FROM unnest(ARRAY['PAGAR CUOTA','Pagar cuota',' pagar  cuota ']) raw) AS payment,
   (SELECT bool_and(${live}.account_question_topic(raw) IS NULL AND (SELECT p.action_kind FROM ${live}.policy(raw,NULL) p)='payment-help')
    FROM unnest(ARRAY['MEDIOS DE PAGOS','¿Cómo hago para pagar?','Voy a pagar cuota']) raw) AS public_methods,
   ${live}.account_question_topic('Próxima cuota')='next-payment' AS next_payment,
   (SELECT p.action_kind FROM ${live}.policy('PAGAR CUOTA','{"kind":"image"}'::jsonb) p)='handoff' AS image`)
 if(!result||Object.values(result).some(value=>value!==true))throw Error('Pay-installment classification drift')
 return true
}
