import {addFinancialDays,financialDate,parseAttentionExtension} from '../../../atencion-financial-core'
import type {AttentionFinancial,AttentionExtensionInput} from '../../../atencion-financial-types'
import {colombiaDateKey} from '../../../colombia-date'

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
