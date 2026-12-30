import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {createJiti} from 'jiti';

const base=fileURLToPath(new URL('..',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':base}});
const {readPaymentProofText,readTypedPaymentClaim,paymentProofSummary,createPaymentProofReader}=await jiti.import('../lib/integraciones/movil-ai/collections-live/payment-proof.ts');
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts');
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts');
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts');

const date=new Date('2025-02-01T12:00:00.000Z');
const bytes=readFileSync(new URL('./fixtures/sara-payment-proof-synthetic.png',import.meta.url));
const hash=createHash('sha256').update(bytes).digest('hex');
const base64=createHash('sha256').update(bytes).digest('base64');
const expected={day:'2025-01-08',amountCents:7245075};
const receiptText='Comprobante de transferencia\nFecha\n08 de enero de 2025 a las 03:10 p. m.\nValor enviado\n$72.450,75\nReferencia DEMO123456';
const descriptor={mediaId:'70000123456',mimeType:'image/png',sha256:hash};
const owner={scopeRef:'MCOL-S-0000000000000000',ownerRevision:'LAB-OWNER-0001',proofDigest:'a'.repeat(64)};
const inbound='00000000-0000-4000-8000-000000000007';

test('payment proof parser handles local bank date/amount layouts and fails closed on ambiguity and malformed fields',()=>{
  assert.deepEqual(readPaymentProofText(receiptText),expected);
  assert.deepEqual(readPaymentProofText('Comprobante de pago\nFecha: 08/01/2025\nValor de venta: COP $72,450.75'),expected);
  assert.deepEqual(readPaymentProofText('Transferencia\nFecha: 2025-01-08\nValor transferido: $72 450,75'),expected);
  assert.deepEqual(readPaymentProofText('Comprobante ficticio\nFecha\n18 de febrero de 2025\nValor de venta\n$83.110,00\nReferencia LAB654321'),{day:'2025-02-18',amountCents:8311000});
  assert.deepEqual(readTypedPaymentClaim('Validar el pago del 08/01/2025 por $72.450,75'),expected);
  for(const text of [
    `${receiptText}\nValor enviado: $79.000`,`${receiptText}\nFecha: 09/01/2025`,
    `${receiptText}\nFecha: 08/01/2025 y 10/01/2025`,`${receiptText}\nValor: no se lee`,
    'Comprobante de transferencia\nFecha: 31/02/2025\nValor: 72450',
    'Comprobante de transferencia\nFecha: 08/01/2025\nValor: 72.45.075',
    'Documento general\n08/01/2025\n$72450',
    'Comprobante de transferencia\nFecha: 08/01/2025\nReferencia: 72450',
  ])assert.equal(readPaymentProofText(text),null,text);
  for(const text of ['Validar el pago del 08/01/2025 por $72 4 50,75','Validar el pago del 31/02/2025 por 72450','Validar el pago del 08/01/2025 por 72450 cc 999999999'])assert.equal(readTypedPaymentClaim(text),null);
});

test('proof inspection is bounded, checks exact Meta bytes and only caches the parsed fields',async()=>{
  let downloads=0,recognitions=0,release;
  const wait=new Promise(resolve=>release=resolve);
  const reader=createPaymentProofReader(async input=>{downloads++;assert.deepEqual(input,{mediaId:descriptor.mediaId,maxBytes:5*1024*1024});return {bytes,mimeType:'image/png',status:200}},async input=>{recognitions++;assert.deepEqual(input,bytes);await wait;return receiptText});
  const first=reader.inspect('owner-and-inbound-version',descriptor);
  assert.deepEqual(first,{state:'pending'});
  assert.equal(reader.inspect('owner-and-inbound-version',descriptor),first);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(downloads,1);assert.equal(recognitions,1);
  release();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(reader.inspect('owner-and-inbound-version',descriptor),{state:'ready',claim:expected});
  assert.equal(downloads,1);assert.equal(recognitions,1);
  for(const [proof,response] of [
    [{...descriptor,sha256:'0'.repeat(64)},{bytes,mimeType:'image/png',status:200}],
    [descriptor,{bytes,mimeType:'image/jpeg',status:200}],
    [descriptor,{bytes,mimeType:'image/png',status:206}],
    [descriptor,{bytes:Buffer.alloc(5*1024*1024+1),mimeType:'image/png',status:200}],
  ]){
    let unexpectedOcr=0;
    const failed=createPaymentProofReader(async()=>response,async()=>{unexpectedOcr++;return receiptText});
    assert.equal(failed.inspect('current',proof).state,'pending');await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(failed.inspect('current',proof),{state:'ready',claim:null});assert.equal(unexpectedOcr,0);
  }
});

const credit={id:1,folio:'LAB-0001',estado:'ACTIVO',montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2025-01-02',fechaProximoPago:'2025-01-17',pazYSalvoEmitidoAt:null,planCapitalVigente:null,
  abonos:[{id:1,valor:72450.75,fechaAbono:'2025-01-08',fechaEfectivaPagoVerificada:true}]};
const bundle=(overrides={})=>({conversationId:'00000000-0000-4000-8000-000000000008',inboundId:inbound,version:1,receivedAt:'2025-02-01T11:59:59.000Z',proofRef:'LAB-PROOF-0001',ownerObservedAt:'2025-02-01T11:59:59.000Z',validUntil:'2025-02-01T12:01:00.000Z',credits:[credit],intent:'balance',supportTopic:'payment-status',nativeDigest:'b'.repeat(64),paymentProof:descriptor,...overrides});
const read=async body=>createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,nativeReceiptFlag:true,reader:{read:async()=>body},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,7),clock:()=>date}).read(owner,inbound,'LAB-PAYMENT-PROOF');

test('authorized projection alone supplies proof metadata and exact verified ledger entries',async()=>{
  for(const sha256 of [hash,hash.toUpperCase(),base64]){
    const ready=await read(bundle({paymentProof:{...descriptor,sha256}}));
    assert.equal(ready.status,'ready');assert.deepEqual(ready.paymentProof,descriptor);
    assert.deepEqual(ready.context.source.creditos[0].pagosVerificables,[{fecha:'2025-01-08',valor:72450.75}]);
    assert.doesNotMatch(JSON.stringify(ready.context),new RegExp(descriptor.mediaId+'|'+hash));
    assert.match(paymentProofSummary(ready.context.source.creditos,expected,'proof'),/En FINSER PAY encontré un pago registrado/);
  }
  for(const invalid of [
    bundle({paymentProof:{...descriptor,sha256:'A'.repeat(42)+'B='}}),
    bundle({paymentProof:{...descriptor,mimeType:'application/pdf'}}),
    bundle({paymentProof:{...descriptor,url:'https://example.invalid'}}),
    bundle({supportTopic:'payment-history'}),bundle({nativeDigest:null}),bundle({intent:'receipt'}),
    bundle({paymentClaimText:'Validar el pago del 08/01/2025 por $72450 cc 999999999'}),
  ])assert.equal((await read(invalid)).status,'blocked');
  assert.equal((await read(null)).status,'blocked');
  const alternative=await read(bundle({holderYearSessionRef:'00000000-0000-4000-8000-000000000006'}));
  assert.equal(alternative.status,'ready');assert.equal(alternative.contactAccess,'session');assert.equal(alternative.canExtend,false);
  const noDate=await read(bundle({credits:[{...credit,abonos:[{...credit.abonos[0],fechaEfectivaPagoVerificada:false}]}]}));
  assert.equal(noDate.status,'ready');assert.deepEqual(noDate.context.source.creditos[0].pagosVerificables,[]);
  assert.match(paymentProofSummary(noDate.context.source.creditos,expected,'proof'),/no puedo confirmar un pago/);
  const absent=await read(bundle({credits:[{...credit,abonos:[]}]}));
  assert.equal(absent.status,'ready');assert.match(paymentProofSummary(absent.context.source.creditos,expected,'proof'),/no puedo confirmar un pago/);
  const multiple=await read(bundle({credits:[{...credit,abonos:[...credit.abonos,{...credit.abonos[0],id:2}]}]}));
  assert.equal(multiple.status,'ready');assert.match(paymentProofSummary(multiple.context.source.creditos,expected,'proof'),/Encontré más de un pago/);
  const oneVerified=await read(bundle({credits:[{...credit,abonos:[...credit.abonos,{...credit.abonos[0],id:2,fechaEfectivaPagoVerificada:false}]}]}));
  assert.equal(oneVerified.status,'ready');assert.match(paymentProofSummary(oneVerified.context.source.creditos,expected,'proof'),/En FINSER PAY encontré un pago registrado/);
  const general=collectionsAccountSummary(multiple.context.source.creditos,'primary','payment-status');
  assert.match(general,/necesito la fecha y el valor/);
  assert.doesNotMatch(general,/pago más reciente|encontré un pago registrado/i);
  assert.match(paymentProofSummary(multiple.context.source.creditos,null,'proof'),/Necesito confirmar la fecha y el valor/);
});
