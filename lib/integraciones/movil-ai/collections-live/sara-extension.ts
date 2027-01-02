import {addFinancialDays,financialDate,parseAttentionExtension} from '../../../atencion-financial-core'
import type {AttentionFinancial,AttentionFinancialCredit,AttentionExtensionInput} from '../../../atencion-financial-types'
import {colombiaDateKey} from '../../../colombia-date'
import {saraExtensionDate} from './sara-extension-copy'

// Eligibility is provided by the authenticated financial store. The writer
// must repeat the checks under the credit lock before it records anything.
export function saraExtensionOptions(financial:AttentionFinancial,creditId:number,now:Date){
 const matching=financial.credits.filter(c=>c.id===creditId)
 if(financial.blockedReason||matching.length!==1)return []
 const credit=matching[0],x=credit.extension
 if(!['AL_DIA','EN_MORA'].includes(credit.state)||!x.canGrant||x.active||x.blockedReason||
    x.compliance?.phase!=='NONE'||!x.dueDate||!x.installmentNumber||!Number.isFinite(x.promise.amount)||x.promise.amount<=0)return []
 const due=financialDate(x.dueDate),today=colombiaDateKey(now)
 if(!['02','17'].includes(due.slice(-2)))return []
 return x.choices.filter(c=>(c.days===1||c.days===2)&&c.expiresOn===addFinancialDays(due,c.days)&&c.expiresOn>=today)
   .map(c=>({...c,creditId,installmentDueDate:due,installmentNumber:x.installmentNumber!,promiseAmount:x.promise.amount,version:financial.version}))
}
export function validateSaraExtension(financial:AttentionFinancial,input:AttentionExtensionInput,now:Date){
 const parsed=parseAttentionExtension({...input})
 const match=saraExtensionOptions(financial,parsed.creditId,now).find(c=>c.days===parsed.days&&c.version===parsed.version&&
   c.installmentNumber===parsed.installmentNumber&&c.installmentDueDate===parsed.installmentDueDate&&
   c.promiseAmount===parsed.promiseAmount&&c.expiresOn===parsed.promiseDate)
 return match?parsed:null
}

/** Explain current official eligibility without exposing internal codes or
 * asking the customer to request the same extension again. */
export function saraExtensionUnavailable(extension:AttentionFinancialCredit['extension'],now:Date){
 const compliance=extension.compliance
 if(extension.active){
   return extension.active.expiresOn
     ? 'Ya tienes una prórroga vigente hasta el '+saraExtensionDate(extension.active.expiresOn)+'. Recuerda pagar antes de que termine ese día.'
     : 'Ya tienes una prórroga vigente. Por ahora no puedo darte otra.'
 }
 if(compliance?.paymentDateReview)return 'Hay un pago pendiente de revisión. Por ahora no puedo otorgarte otra prórroga.'
 if(compliance?.phase==='RESTRICTED')return compliance.enabledOn
   ? 'Por ahora no puedo darte otra prórroga. Puedes volver a solicitarla desde el '+saraExtensionDate(compliance.enabledOn)+'.'
   : 'Por ahora no puedo darte otra prórroga.'
 if(compliance?.phase==='TOLERANCE')return compliance.toleranceEndsOn
   ? 'Aún tienes hasta el '+saraExtensionDate(compliance.toleranceEndsOn)+' para cumplir tu compromiso. Por ahora no puedo darte otra prórroga.'
   : 'Por ahora no puedo darte otra prórroga.'
 if(extension.blockedReason==='Ya existe una solicitud pendiente o una excepción vigente para este crédito.')
   return 'Ya hay una solicitud pendiente o una excepción vigente para tu crédito. Por ahora no puedo darte otra prórroga.'
 if(extension.blockedReason==='El crédito no tiene una cuota regular pendiente.')return 'No tienes una cuota pendiente a la que pueda aplicarle una prórroga.'
 if(extension.dueDate&&['02','17'].includes(extension.dueDate.slice(-2))){
   const maximum=addFinancialDays(extension.dueDate,2)
   if(maximum<colombiaDateKey(now))return 'El plazo máximo para esta cuota era el '+saraExtensionDate(maximum)+'. Ya pasó, así que no puedo darte una prórroga por WhatsApp.'
 }
 return 'No tengo una prórroga disponible para tu cuota en este momento. Si quieres, revisemos tu próxima fecha de pago.'
}
