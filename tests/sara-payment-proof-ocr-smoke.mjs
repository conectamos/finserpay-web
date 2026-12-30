import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {recognizePaymentProof,readPaymentProofText} from '../lib/integraciones/movil-ai/collections-live/payment-proof.ts';

// Native Linux build proof with a generated fictitious receipt. No customer
// file, provider call, transcription log, or external OCR service.
const started=Date.now();
for(const [name,expected] of [
  ['sara-payment-proof-synthetic.png',{day:'2025-01-08',amountCents:7245075}],
  ['sara-payment-proof-mobile-synthetic.png',{day:'2025-02-18',amountCents:8311000}],
]){
  const bytes=readFileSync(new URL('./fixtures/'+name,import.meta.url));
  const text=await recognizePaymentProof(bytes);
  assert.ok(text,'native Spanish receipt OCR must be available');
  assert.deepEqual(readPaymentProofText(text),expected);
}
console.log('Spanish payment proof OCR verified',{fixtures:2,milliseconds:Date.now()-started});
