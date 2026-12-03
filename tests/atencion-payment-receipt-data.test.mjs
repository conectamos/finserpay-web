import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {readAttentionPaymentReceiptData,ATTENTION_PAYMENT_RECEIPT_MAX_COUNT}=await jiti.import("../lib/atencion-payment-receipt-data.ts");
const {buildClientPaymentReceiptPdf}=await jiti.import("../lib/client-payment-receipt-pdf.ts");
const plain=value=>JSON.parse(JSON.stringify(value));
const phone="+573000000001",scope={phoneNumberId:"10000000001",wabaId:"20000000001",contactId:phone.slice(1)};

async function fixture(t){
  const pg=new PGlite();t.after(()=>pg.close());const conversationId=randomUUID(),messageId=randomUUID();
  await pg.exec(`CREATE TABLE "AttentionConversation"(id UUID PRIMARY KEY,phone TEXT,"linkedCreditId" INTEGER,version INTEGER DEFAULT 1,channel TEXT DEFAULT 'whatsapp',"metaManaged" BOOLEAN DEFAULT TRUE);
    CREATE TABLE "AttentionMetaBinding"(id UUID PRIMARY KEY,"conversationId" UUID,"phoneNumberId" TEXT,"wabaId" TEXT,"contactId" TEXT);
    CREATE TABLE "AttentionMessage"(id UUID PRIMARY KEY,"conversationId" UUID,"metaPhoneNumberId" TEXT,"metaWamid" TEXT,direction TEXT,"sentAt" TIMESTAMPTZ,text TEXT);
    CREATE TABLE "Credito"(id INTEGER PRIMARY KEY,folio TEXT,"clienteNombre" TEXT,"clienteDocumento" TEXT,"clienteTipoDocumento" TEXT DEFAULT 'CC',"clienteTelefono" TEXT,
      estado TEXT DEFAULT 'ACTIVO',"montoCredito" NUMERIC DEFAULT 400,"valorCuota" NUMERIC DEFAULT 100,"plazoMeses" INTEGER DEFAULT 4,"frecuenciaPago" TEXT DEFAULT 'QUINCENAL',
      "fechaPrimerPago" TIMESTAMP DEFAULT '2026-12-02 12:00:00',"fechaProximoPago" TIMESTAMP,"pazYSalvoEmitidoAt" TIMESTAMP,"planCapitalVigente" JSONB);
    CREATE TABLE "CreditoAbono"(id INTEGER PRIMARY KEY,"creditoId" INTEGER,valor NUMERIC DEFAULT 100,"fechaAbono" TIMESTAMP,"createdAt" TIMESTAMP DEFAULT '2026-12-03 15:00:00',
      "metodoPago" TEXT DEFAULT 'EFECTIVO',observacion TEXT,estado TEXT DEFAULT 'ACTIVO',"anuladoAt" TIMESTAMP,"fechaEfectivaPagoVerificada" BOOLEAN DEFAULT TRUE);`);
  await pg.query('INSERT INTO "AttentionConversation"(id,phone) VALUES($1,$2)',[conversationId,phone]);
  await pg.query('INSERT INTO "AttentionMetaBinding" VALUES($1,$2,$3,$4,$5)',[randomUUID(),conversationId,scope.phoneNumberId,scope.wabaId,scope.contactId]);
  await pg.query('INSERT INTO "AttentionMessage" VALUES($1,$2,$3,$4,\'inbound\',$5,$6)',[messageId,conversationId,scope.phoneNumberId,"wamid.synthetic-payment-button","2026-12-03T16:00:00Z","YA REALICÉ EL PAGO"]);
  const queries=[];
  const db={$queryRawUnsafe:async(sql,...values)=>{queries.push(sql);return(await pg.query(sql,values)).rows;}};
  const input={conversationId,...scope,day:"2026-12-03",now:new Date("2026-12-03T17:00:00Z"),inboundWamid:"wamid.synthetic-payment-button"};
  const credit=async(id=101,{document="9000012345",phone:creditPhone="3000000001",state="ACTIVO"}={})=>pg.query('INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono",estado) VALUES($1,$2,$3,$4,$5,$6)',[id,`SYN-${id}`,"Persona sintética",document,creditPhone,state]);
  const pay=async(id=401,{creditId=101,at="2026-12-03T12:00:00Z",amount=100,status="ACTIVO",annulled=null,verified=true}={})=>pg.query('INSERT INTO "CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"anuladoAt","fechaEfectivaPagoVerificada") VALUES($1,$2,$3,$4,$5,$6,$7)',[id,creditId,amount,at,status,annulled,verified]);
  await credit();return{pg,db,input,credit,pay,queries,read:patch=>readAttentionPaymentReceiptData(db,{...input,...patch})};
}

test("sólo pagos efectivos verificados, activos, positivos y no anulados del día Bogotá producen recibos oficiales",async t=>{
  const f=await fixture(t);
  await f.pay(401,{at:"2026-12-03T04:59:59Z"});
  await f.pay(402,{at:"2026-12-03T05:00:00Z"});
  await f.pay(403,{at:"2026-12-04T04:59:59Z"});
  await f.pay(404,{at:"2026-12-04T05:00:00Z"});
  await f.pay(405,{status:"ANULADO"});await f.pay(406,{annulled:"2026-12-03T14:00:00Z"});
  await f.pay(407,{verified:false});await f.pay(408,{status:"PENDIENTE"});await f.pay(409,{amount:0});
  const result=await f.read();assert.equal(result.status,"ready");
  assert.deepEqual(result.receipts.map(r=>r.paymentId),[402,403]);assert.equal(result.identityKey,"CC:9000012345");
  assert.equal(result.receipts[0].pdf.receiptNumber,"RP-SYN-101-402");assert.equal(result.receipts[0].pdf.paymentAmount,100);
  assert.equal(result.receipts[0].fileName,"recibo-pago-101-402.pdf");assert.equal(result.inbound.wamid,f.input.inboundWamid);
  const bytes=await buildClientPaymentReceiptPdf(result.receipts[0].pdf);assert.equal(bytes.subarray(0,5).toString(),"%PDF-");
  assert.ok(f.queries.every(sql=>/^\s*SELECT\b/i.test(sql)),"reader must never write or impersonate an actor");
});

test("varios créditos de la misma identidad y varios pagos legítimos se incluyen sin escoger el último global",async t=>{
  const f=await fixture(t);await f.credit(102);await f.pay(401,{at:"2026-12-03T12:00:00Z"});
  await f.pay(402,{at:"2026-12-03T13:00:00Z"});await f.pay(403,{creditId:102,at:"2026-12-03T14:00:00Z",amount:75});
  const result=await f.read();assert.equal(result.status,"ready");assert.equal(result.receipts.length,3);
  assert.deepEqual(result.receipts.map(r=>[r.creditId,r.paymentId]),[[101,401],[101,402],[102,403]]);
  assert.equal(result.receipts[0].pdf.totalPaidThroughPayment,100);assert.equal(result.receipts[0].pdf.paymentSequence,1);
  assert.equal(result.receipts[1].pdf.totalPaidThroughPayment,200);assert.equal(result.receipts[1].pdf.paymentSequence,2);
  assert.equal(result.receipts[2].pdf.totalPaidThroughPayment,75);
  await f.pg.exec('UPDATE "Credito" SET "pazYSalvoEmitidoAt"=\'2026-12-03 15:00:00\' WHERE id=101');
  const closed=await f.read();assert.equal(closed.receipts[0].pdf.creditClosed,false);assert.equal(closed.receipts[1].pdf.creditClosed,true);
});

test("ausencia de pago de hoy nunca devuelve el recibo antiguo ni el abono Wompi con fecha todavía sin verificar",async t=>{
  const f=await fixture(t);await f.pay(401,{at:"2026-12-02T17:00:00Z"});await f.pay(402,{verified:false});
  assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"NO_PAYMENT"});
});

test("teléfono ambiguo falla cerrado; un vínculo CRM vigente elige sólo su identidad documental",async t=>{
  const f=await fixture(t);await f.credit(102,{document:"9000099999"});await f.pay();await f.pay(402,{creditId:102});
  assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"AMBIGUOUS_IDENTITY"});
  await f.pg.query('UPDATE "AttentionConversation" SET "linkedCreditId"=102 WHERE id=$1',[f.input.conversationId]);
  const selected=await f.read();assert.equal(selected.status,"ready");assert.equal(selected.identityKey,"CC:9000099999");assert.deepEqual(selected.receipts.map(r=>r.paymentId),[402]);
  await f.pg.query('UPDATE "AttentionConversation" SET "linkedCreditId"=999 WHERE id=$1',[f.input.conversationId]);
  assert.equal((await f.read()).status,"blocked");
});

test("créditos de otro teléfono, anulados o sin cédula no amplían la capacidad",async t=>{
  const f=await fixture(t);await f.credit(102,{phone:"3000000002"});await f.credit(103,{state:"ANULADO"});
  await f.pay(402,{creditId:102});await f.pay(403,{creditId:103});
  assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"NO_PAYMENT"});
  await f.pg.exec('UPDATE "Credito" SET "clienteDocumento"=NULL WHERE id IN(101,103)');
  assert.equal((await f.read()).reason,"AMBIGUOUS_IDENTITY");
});

test("binding, número, remitente y mensaje nativo deben pertenecer al chat exacto",async t=>{
  const f=await fixture(t);await f.pay();
  for(const patch of [{contactId:"3000000002"},{contactId:"CO.opaque"},{phoneNumberId:"10000000002"},{wabaId:"20000000002"}])
    assert.equal((await f.read(patch)).status,"blocked");
  for(const patch of [{inboundWamid:"wamid.other"},{inboundWamid:"https://example.test"}])assert.equal((await f.read(patch)).status,"blocked");
  await f.pg.exec('UPDATE "AttentionMessage" SET direction=\'outbound\'');assert.equal((await f.read()).reason,"REQUEST_NOT_CURRENT");
  await f.pg.exec('UPDATE "AttentionMessage" SET direction=\'inbound\',text=\'Consulta de saldo\'');assert.equal((await f.read()).reason,"REQUEST_NOT_CURRENT");
  await f.pg.exec('UPDATE "AttentionMessage" SET text=\'  Ya  realicé\n el pago  \'');assert.equal((await f.read()).status,"ready");
});

test("no interpreta fechas inválidas como hoy, no procesa botones históricos y respeta medianoche Colombia",async t=>{
  const f=await fixture(t);await f.pay();
  for(const patch of [{day:"2026-99-99"},{day:"2026-02-30"},{now:new Date(NaN)},{day:"2026-12-02"},{now:new Date("2026-12-04T05:00:00Z")}])
    assert.deepEqual(plain(await f.read(patch)),{status:"blocked",reason:"REQUEST_NOT_CURRENT"});
  await f.pg.exec('UPDATE "AttentionMessage" SET "sentAt"=\'2026-12-03T04:59:59Z\'');
  assert.equal((await f.read()).reason,"REQUEST_NOT_CURRENT");
});

test("límite de documentos se bloquea entero y nunca devuelve un subconjunto parcial",async t=>{
  const f=await fixture(t);assert.equal(ATTENTION_PAYMENT_RECEIPT_MAX_COUNT,10);
  for(let i=0;i<11;i++)await f.pay(401+i);
  const result=await f.read();assert.deepEqual(plain(result),{status:"blocked",reason:"LIMIT_EXCEEDED"});assert.ok(!("receipts" in result));
});

test("fingerprint es estable entre lecturas y cambios propios de versión, pero impide enviar datos financieros o identidad cambiados",async t=>{
  const f=await fixture(t);await f.pay();const first=await f.read();assert.equal(first.status,"ready");
  assert.equal((await f.read()).fingerprint,first.fingerprint);
  await f.pg.exec('UPDATE "AttentionConversation" SET version=version+1');
  const ownVersion=await f.read({expected:{fingerprint:first.fingerprint}});assert.equal(ownVersion.status,"ready");assert.equal(ownVersion.conversationVersion,2);
  await f.pg.exec('UPDATE "CreditoAbono" SET valor=125 WHERE id=401');
  assert.deepEqual(plain(await f.read({expected:{fingerprint:first.fingerprint}})),{status:"blocked",reason:"SOURCE_CHANGED"});
  await f.pg.exec('UPDATE "CreditoAbono" SET valor=100 WHERE id=401;UPDATE "Credito" SET "clienteNombre"=\'Nombre corregido\' WHERE id=101');
  assert.equal((await f.read({expected:{fingerprint:first.fingerprint}})).reason,"SOURCE_CHANGED");
});

test("anulación o nuevo pago durante preparación cambian el conjunto y no reutilizan autorización antigua",async t=>{
  const f=await fixture(t);await f.pay();const first=await f.read();
  await f.pay(402,{at:"2026-12-03T13:00:00Z"});
  assert.equal((await f.read({expected:{fingerprint:first.fingerprint}})).reason,"SOURCE_CHANGED");
  await f.pg.exec('UPDATE "CreditoAbono" SET "anuladoAt"=\'2026-12-03 16:30:00\'');
  assert.equal((await f.read()).reason,"NO_PAYMENT");
});

test("el desglose oficial de capital y liquidación se conserva sin inventar importes",async t=>{
  const f=await fixture(t);await f.pay();
  await f.pg.exec('CREATE TABLE "CreditPrincipalPaymentRevision"("creditoId" INTEGER,"abonoId" INTEGER,resultado JSONB)');
  await f.pg.query('INSERT INTO "CreditPrincipalPaymentRevision" VALUES(101,401,$1)',[JSON.stringify({quote:{saldoCapitalAntes:400,saldoCapitalDespues:300,abonoCapital:100,cuotasEliminadas:1}})]);
  const result=await f.read();assert.equal(result.receipts[0].pdf.paymentType,"PRINCIPAL");assert.equal(result.receipts[0].pdf.principalPayment.capitalApplied,100);
  await f.pg.exec('DELETE FROM "CreditPrincipalPaymentRevision";UPDATE "CreditoAbono" SET observacion=\'Liquidación anticipada\'');
  assert.equal((await f.read()).receipts[0].pdf.paymentType,"EARLY_PAYOFF");
  await f.pg.query('INSERT INTO "CreditPrincipalPaymentRevision" VALUES(101,401,$1)',[JSON.stringify({quote:{saldoCapitalAntes:400,saldoCapitalDespues:300,abonoCapital:99,cuotasEliminadas:1}})]);
  await assert.rejects(f.read(),{status:409});
});

test("fallos SQL no fabrican NO_PAYMENT ni un recibo utilizable",async()=>{
  await assert.rejects(readAttentionPaymentReceiptData({$queryRawUnsafe:async()=>{throw new Error("Database unavailable");}},
    {conversationId:randomUUID(),...scope,day:"2026-12-03",now:new Date("2026-12-03T17:00:00Z"),inboundWamid:"wamid.synthetic-payment-button"}),/Database unavailable/);
});
