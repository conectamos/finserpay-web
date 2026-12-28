import test from 'node:test';
import assert from 'node:assert/strict';
import {createJiti} from 'jiti';
import {fileURLToPath} from 'node:url';
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('../',import.meta.url))}});
const {readSettlementReadiness}=await jiti.import('../lib/ally-settlement-delivery-readiness.ts');
const counts={emailQueued:1,whatsappQueued:2,whatsappProcessing:0,whatsappUncertain:0,whatsappSent:23,whatsappFailed:0,daptaOpenClaims:1};
const historicalHold={eligible:false,cutoff:'2026-12-28T03:02:42.611Z',count:0,digest:null};
test('independent settlement readback keeps current Dapta provider while reporting prospective native exact readiness and aggregate only',async()=>{
 let countReads=0,templateReads=0;const result=await readSettlementReadiness({WHATSAPP_SETTLEMENT_PROVIDER:'dapta'},
  {async evidence(){countReads++;return{counts,historicalHold}},async native(){templateReads++;return{nativeReady:true,reason:'APPROVED'}},clock:()=>new Date('2026-12-28T03:09:00Z')});
 assert.deepEqual(result,{status:'settlement-readiness',provider:'dapta',nativeReady:true,reason:'APPROVED',counts,historicalHold,observedAt:'2026-12-28T03:09:00.000Z'});
 assert.equal(countReads,1);assert.equal(templateReads,1);
 const blocked=await readSettlementReadiness({WHATSAPP_SETTLEMENT_PROVIDER:'dapta'},{async evidence(){return null},async native(){throw Error('no network')}});
 assert.deepEqual(blocked,{status:'blocked',reason:'settlement-queue-unavailable'});
});
