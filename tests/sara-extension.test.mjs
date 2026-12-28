import test from 'node:test'
import assert from 'node:assert/strict'
import {createJiti} from 'jiti'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {extensionEligibility}=await jiti.import('../lib/atencion-financial-core.ts')
const {saraExtensionOptions:options,validateSaraExtension:check}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension.ts')
const day=n=>new Date('2026-12-0'+n+'T16:00:00Z')
const plan={montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2026-12-02',abonos:[],estado:'ACTIVO',pazYSalvoEmitidoAt:null}
const make=(extra={})=>({version:1,blockedReason:null,credits:[{id:1,state:'AL_DIA',extension:{...extensionEligibility(plan,null,day(2)),compliance:{phase:'NONE'},...extra}}]})
test('two days counted from due date, never from request',()=>{
 assert.deepEqual(options(make(),1,day(2)).map(c=>c.expiresOn),['2026-12-03','2026-12-04'])
 assert.deepEqual(options(make(),1,day(4)).map(c=>c.days),[2])
 assert.deepEqual(options(make(),1,day(5)),[])
})
test('restriction, unknown compliance, open exception and ineligible policy block',()=>{
 for(const e of [{compliance:undefined},{compliance:{phase:'RESTRICTED'}},{canGrant:false},{active:{id:'x'}},{dueDate:'2026-12-07'}])assert.deepEqual(options(make(e),1,day(2)),[])
})
test('reject stale, changed, or extended promise',()=>{
 const input={version:1,creditId:1,days:2,installmentNumber:1,installmentDueDate:'2026-12-02',promiseAmount:100000,promiseDate:'2026-12-04',reason:'Prueba interna',observation:'Solo laboratorio',requestId:randomUUID()}
 assert.ok(check(make(),input,day(2)))
 for(const changes of [{days:3},{version:2},{promiseAmount:1},{promiseDate:'2026-12-05'},{installmentNumber:2}])assert.equal(check(make(),{...input,...changes},day(2)),null)
})
