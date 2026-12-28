import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
import {fileURLToPath} from 'node:url';
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('../',import.meta.url))}});
const {readSettlementReadiness}=await jiti.import('../lib/ally-settlement-delivery-readiness.ts');
const counts={emailQueued:1,whatsappQueued:2,whatsappProcessing:0,whatsappUncertain:0,whatsappSent:23,whatsappFailed:0,daptaOpenClaims:1};
test('independent settlement readback keeps current Dapta provider while reporting prospective native exact readiness and aggregate only',async()=>{
 let countReads=0,templateReads=0;const result=await readSettlementReadiness({WHATSAPP_SETTLEMENT_PROVIDER:'dapta'},
  {async counts(){countReads++;return counts},async native(){templateReads++;return{nativeReady:true,reason:'APPROVED'}},clock:()=>new Date('2026-12-28T02:00:00Z')});
 assert.deepEqual(result,{status:'settlement-readiness',provider:'dapta',nativeReady:true,reason:'APPROVED',counts,observedAt:'2026-12-28T02:00:00.000Z'});
 assert.equal(countReads,1);assert.equal(templateReads,1);
 const blocked=await readSettlementReadiness({WHATSAPP_SETTLEMENT_PROVIDER:'dapta'},{async counts(){return null},async native(){throw Error('no network')}});
 assert.deepEqual(blocked,{status:'blocked',reason:'settlement-queue-unavailable'});
});
