import test from 'node:test'
import assert from 'node:assert/strict'
import {createJiti} from 'jiti'
import {fileURLToPath} from 'node:url'
import path from 'node:path'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {saraExtensionOffer,saraExtensionCommitment,saraExtensionLabels,matchesSaraExtensionOffer,matchesSaraExtensionCommitment}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension-copy.ts')
const {saraExtensionUnavailable}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension.ts')

const one={days:1,expiresOn:'2027-01-03',promiseAmount:100000}
const two={days:2,expiresOn:'2027-01-04',promiseAmount:100000}
const choices=[one,two]
const oldOffer='Elige el plazo de tu prórroga para la cuota 7 del crédito FC-77.\nValor de la cuota: $100.000. Vence el 2 de enero de 2027.\n1 día · 3 de enero de 2027\n2 días · 4 de enero de 2027'
const oldCommitment='Vas a solicitar una prórroga de 2 días para la cuota 7 del crédito FC-77.\n¿Confirmas pagar $100.000 el 4 de enero de 2027?'

test('Sara states the two-day policy and retains exact payment confirmation, including in-flight older copy',()=>{
 const offer=saraExtensionOffer(7,'FC-77','2027-01-02',choices)
 assert.match(offer,/Máximo 2 días después del vencimiento/)
 assert.match(offer,/Vence el 2 de enero de 2027 · \$100\.000/)
 assert.doesNotMatch(offer,/5 de enero|portal|https:/i)
 assert.deepEqual(saraExtensionLabels(offer),['PRÓRROGA 1 DÍA','PRÓRROGA 2 DÍAS'])
 assert.deepEqual(saraExtensionLabels(saraExtensionOffer(7,'FC-77','2027-01-02',[two])),['PRÓRROGA 2 DÍAS'])
 const confirmation=saraExtensionCommitment(7,'FC-77',two)
 assert.match(confirmation,/¿Confirmas pagar \$100\.000 el 4 de enero de 2027\?$/)
 assert.deepEqual(saraExtensionLabels(confirmation),['CONFIRMAR PRÓRROGA'])
 for(const body of [offer,oldOffer]){
   assert.equal(matchesSaraExtensionOffer(body,7,'FC-77','2027-01-02',choices),true)
   assert.equal(matchesSaraExtensionOffer(body,7,'FC-78','2027-01-02',choices),false)
   assert.equal(matchesSaraExtensionOffer(body,7,'FC-77','2027-01-02',[{...one,promiseAmount:100001},{...two,promiseAmount:100001}]),false)
 }
 for(const body of [confirmation,oldCommitment]){
   assert.equal(matchesSaraExtensionCommitment(body,7,'FC-77',two),true)
   assert.equal(matchesSaraExtensionCommitment(body,7,'FC-77',one),false)
   assert.equal(matchesSaraExtensionCommitment(body,7,'FC-77',{...two,promiseAmount:100001}),false)
   assert.equal(matchesSaraExtensionCommitment(body,8,'FC-77',two),false)
 }
})

test('An unavailable extension returns a short reason from the official state without a new offer',()=>{
 const extension={canGrant:false,active:null,blockedReason:null,dueDate:'2027-01-02',choices:[],installmentNumber:7,promise:{amount:100000,date:'2027-01-04'}}
 const before=new Date('2027-01-03T16:00:00Z'),after=new Date('2027-01-05T16:00:00Z')
 const cases=[
   [extension,after,/plazo máximo .*4 de enero de 2027. Ya pasó/],
   [{...extension,active:{id:'1',expiresOn:'2027-01-04'}},before,/Ya tienes una prórroga vigente hasta el 4 de enero de 2027/],
   [{...extension,compliance:{phase:'RESTRICTED',enabledOn:'2027-01-31'}},before,/volver a solicitarla desde el 31 de enero de 2027/],
   [{...extension,compliance:{phase:'TOLERANCE',toleranceEndsOn:'2027-01-06'}},before,/hasta el 6 de enero de 2027 para cumplir tu compromiso/],
   [{...extension,compliance:{phase:'RESTRICTED',paymentDateReview:true}},before,/pago pendiente de revisión/],
   [{...extension,blockedReason:'Ya existe una solicitud pendiente o una excepción vigente para este crédito.'},before,/solicitud pendiente o una excepción vigente/],
   [{...extension,blockedReason:'El crédito no tiene una cuota regular pendiente.'},before,/No tienes una cuota pendiente/],
   [extension,before,/No tengo una prórroga disponible/],
 ]
 for(const [state,at,expected] of cases){
   const copy=saraExtensionUnavailable(state,at)
   assert.match(copy,expected)
   assert.ok(copy.length<200)
   assert.doesNotMatch(copy,/https:|portal|1 a 4 días|solicitud aprobada/i)
   assert.deepEqual(saraExtensionLabels(copy),[])
 }
})
