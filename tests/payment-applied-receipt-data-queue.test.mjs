import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import { installPaymentAppliedReceiptSchema } from "../scripts/payment-applied-receipt-schema.mjs";
const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {readPaymentAppliedReceiptData}=await jiti.import("../lib/payment-applied-receipt-data.ts");
const {enqueuePaymentAppliedReceipt}=await jiti.import("../lib/payment-applied-receipt-queue.ts");
const enabled={PAYMENT_APPLIED_RECEIPT_ENABLED:"true"};
const plain=value=>JSON.parse(JSON.stringify(value));
async function fixture(t){
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE "Credito"(id INTEGER PRIMARY KEY,folio TEXT,"clienteNombre" TEXT,"clienteDocumento" TEXT,"clienteTipoDocumento" TEXT DEFAULT 'CC',"clienteTelefono" TEXT,
    "clienteTelefonoSecundario" TEXT,"telefonoReferencia" TEXT,estado TEXT DEFAULT 'ACTIVO',"montoCredito" NUMERIC DEFAULT 400,"valorCuota" NUMERIC DEFAULT 100,
    "plazoMeses" INTEGER DEFAULT 4,"frecuenciaPago" TEXT DEFAULT 'QUINCENAL',"fechaPrimerPago" TIMESTAMP DEFAULT '2026-12-02 12:00:00',"fechaProximoPago" TIMESTAMP,"pazYSalvoEmitidoAt" TIMESTAMP,"planCapitalVigente" JSONB);
    CREATE TABLE "CreditoAbono"(id INTEGER PRIMARY KEY,"creditoId" INTEGER REFERENCES "Credito"(id),valor NUMERIC DEFAULT 100,"fechaAbono" TIMESTAMP DEFAULT '2026-12-03 12:00:00',
      "createdAt" TIMESTAMP DEFAULT '2026-12-03 15:00:00',"metodoPago" TEXT DEFAULT 'EFECTIVO',observacion TEXT,estado TEXT DEFAULT 'ACTIVO',"anuladoAt" TIMESTAMP,"fechaEfectivaPagoVerificada" BOOLEAN DEFAULT TRUE);
    INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(101,'SYN-101','Persona sintética','9000012345','3000000001');
    INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(401,101);`);
  const queries=[];
  const wrap=connection=>({$queryRawUnsafe:async(sql,...values)=>{queries.push(sql);return(await connection.query(sql,values)).rows;}});
  const db=wrap(pg),client={query:(sql,values=[])=>pg.query(sql,values)};
  await installPaymentAppliedReceiptSchema(client);
  return{pg,db,wrap,queries,client,read:patch=>readPaymentAppliedReceiptData(db,{creditId:101,paymentId:401,...patch})};
}

test("cola opt-in por abono exacto: repetición/concurrencia no duplica intención y fuentes se conservan",async t=>{
  const f=await fixture(t),input={creditId:101,paymentId:401,source:"MANUAL"};
  const before=f.queries.length;
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,input,{}),false);assert.equal(f.queries.length,before);
  const results=await Promise.all([enqueuePaymentAppliedReceipt(f.db,input,enabled),enqueuePaymentAppliedReceipt(f.db,input,enabled)]);
  assert.deepEqual(results.sort(),[false,true]);
  const [row]=(await f.pg.query('SELECT * FROM "PaymentAppliedReceipt"')).rows;
  assert.equal(row.paymentId,401);assert.equal(row.creditId,101);assert.equal(row.source,"MANUAL");assert.equal(row.status,"PENDING");
  assert.equal(row.attempts,0);assert.equal(row.phone,null);assert.equal(row.sendStartedAt,null);
  await f.pg.exec('INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(402,101)');
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,{...input,paymentId:402,source:"CAPITAL"},enabled),true);
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,{...input,paymentId:402,source:"MANUAL"},enabled),false);
  assert.equal((await f.pg.query('SELECT source FROM "PaymentAppliedReceipt" WHERE "paymentId"=402')).rows[0].source,"CAPITAL");
});

test("pago e intención se confirman o revierten en la misma transacción sin locks de CRM ni red",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.pg.transaction(async tx=>{
    await tx.query('INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(402,101)');
    await enqueuePaymentAppliedReceipt(f.wrap(tx),{creditId:101,paymentId:402,source:"MANUAL"},enabled);
    throw new Error("rollback after queue");
  }),/rollback after queue/);
  assert.equal((await f.pg.query('SELECT id FROM "CreditoAbono" WHERE id=402')).rows.length,0);
  assert.equal((await f.pg.query('SELECT id FROM "PaymentAppliedReceipt"')).rows.length,0);
  await f.pg.transaction(async tx=>{
    await tx.query('INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(402,101)');
    await enqueuePaymentAppliedReceipt(f.wrap(tx),{creditId:101,paymentId:402,source:"CAPITAL"},enabled);
  });
  assert.equal((await f.pg.query('SELECT id FROM "PaymentAppliedReceipt" WHERE "paymentId"=402')).rows.length,1);
  assert.ok(f.queries.every(sql=>!sql.includes("AttentionConversation")&&!sql.includes("FOR UPDATE")),"enqueue must not invert credit→CRM locks");
});

test("no adopta pagos ajenos o inexistentes ni admite fuentes históricas o desconocidas",async t=>{
  const f=await fixture(t);
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,{creditId:102,paymentId:401,source:"MANUAL"},enabled),false);
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,{creditId:101,paymentId:999,source:"MANUAL"},enabled),false);
  for(const source of ["UNKNOWN","HISTORICAL",""])
    await assert.rejects(enqueuePaymentAppliedReceipt(f.db,{creditId:101,paymentId:401,source},enabled),/INVALID_PAYMENT_APPLIED_RECEIPT_INPUT/);
  assert.equal((await f.pg.query('SELECT id FROM "PaymentAppliedReceipt"')).rows.length,0);
});

test("lector devuelve el pago solicitado con PDF oficial, sin requerir inbound, día actual o actor nominal",async t=>{
  const f=await fixture(t);
  await f.pg.exec(`UPDATE "CreditoAbono" SET "fechaAbono"='2026-10-01 12:00:00';
    INSERT INTO "CreditoAbono"(id,"creditoId",valor,"fechaAbono") VALUES(402,101,75,'2026-12-03 13:00:00');`);
  const data=await f.read();assert.equal(data.status,"ready");assert.equal(data.phone,"573000000001");assert.equal(data.paymentId,401);
  assert.equal(data.fileName,"recibo-pago-101-401.pdf");assert.equal(data.pdf.receiptNumber,"RP-SYN-101-401");
  assert.equal(data.pdf.paymentAmount,100);assert.equal(data.pdf.totalPaidThroughPayment,100);assert.equal(data.pdf.paymentSequence,1);
  const stored=(await f.pg.query('SELECT "fechaAbono" FROM "CreditoAbono" WHERE id=401')).rows[0].fechaAbono;
  assert.equal(data.pdf.paymentDate.toISOString(),stored.toISOString(),"preserve the recorded date; never replace it by today");
  assert.ok(f.queries.every(sql=>/^\s*SELECT\b/i.test(sql)),"reader may not create a message, session, audit actor or payment");
  assert.ok(f.queries.some(sql=>sql.includes('FROM "Credito" c WHERE c.id=$1 FOR SHARE')));
  assert.ok(f.queries.some(sql=>sql.includes('FROM "CreditoAbono"')&&sql.includes("FOR SHARE")));
});

test("fecha efectiva, estado, anulación e identidad exacta del pago son obligatorios",async t=>{
  const f=await fixture(t);
  for(const sql of [
    'UPDATE "CreditoAbono" SET estado=\'ANULADO\'',
    'UPDATE "CreditoAbono" SET "anuladoAt"=\'2026-12-03 16:00:00\'',
    'UPDATE "CreditoAbono" SET "fechaEfectivaPagoVerificada"=FALSE',
    'UPDATE "CreditoAbono" SET valor=0',
    'UPDATE "CreditoAbono" SET estado=\'PENDIENTE\'',
  ]){
    await f.pg.exec(sql);assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"PAYMENT_NOT_VALID"});
    await f.pg.exec('UPDATE "CreditoAbono" SET estado=\'ACTIVO\',"anuladoAt"=NULL,"fechaEfectivaPagoVerificada"=TRUE,valor=100');
  }
  assert.equal((await f.read({creditId:102})).status,"blocked");assert.equal((await f.read({paymentId:999})).status,"blocked");
});

test("sólo el celular principal colombiano es destino, sin familiares ni saneamiento arbitrario",async t=>{
  const f=await fixture(t);
  await f.pg.exec('UPDATE "Credito" SET "clienteTelefonoSecundario"=\'3000000001\',"telefonoReferencia"=\'3000000001\'');
  for(const phone of [null,"","+15550000001","abc3000000001"]){
    await f.pg.query('UPDATE "Credito" SET "clienteTelefono"=$1',[phone]);assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"INVALID_PHONE"});
  }
  await f.pg.exec('UPDATE "Credito" SET "clienteTelefono"=\'+57 (300) 000-0001\'');
  assert.equal((await f.read()).phone,"573000000001");
});

test("celular entre titulares diferentes bloquea, múltiples créditos del mismo documento no bloquean",async t=>{
  const f=await fixture(t);
  await f.pg.exec(`INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono",estado)
    VALUES(102,'SYN-102','Otro titular','9000099999','+57 3000000001','PAGADO');`);
  assert.deepEqual(plain(await f.read()),{status:"blocked",reason:"SHARED_PHONE"});
  await f.pg.exec('UPDATE "Credito" SET "clienteDocumento"=\'9000012345\' WHERE id=102');
  assert.equal((await f.read()).status,"ready");
  await f.pg.exec('UPDATE "Credito" SET "clienteTipoDocumento"=\'CE\' WHERE id=102');
  assert.equal((await f.read()).reason,"SHARED_PHONE");
});

test("crédito finalizado permite su recibo, crédito anulado/borrador o estado desconocido no",async t=>{
  const f=await fixture(t);
  for(const state of ["ANULADO","BORRADOR","DESCONOCIDO"]){await f.pg.query('UPDATE "Credito" SET estado=$1 WHERE id=101',[state]);assert.equal((await f.read()).reason,"CREDIT_NOT_VALID");}
  await f.pg.exec('UPDATE "Credito" SET estado=\'PAGADO\',"pazYSalvoEmitidoAt"=\'2026-12-03 15:00:00\'');
  assert.equal((await f.read()).pdf.creditClosed,true);
});

test("fingerprint impide cambiar destinatario, identidad o importe después de preparar",async t=>{
  const f=await fixture(t);const first=await f.read();assert.equal(first.status,"ready");
  assert.equal((await f.read()).fingerprint,first.fingerprint);
  await f.pg.exec('UPDATE "Credito" SET "clienteTelefono"=\'3000000002\' WHERE id=101');
  assert.equal((await f.read({expectedFingerprint:first.fingerprint})).reason,"SOURCE_CHANGED");
  await f.pg.exec('UPDATE "Credito" SET "clienteTelefono"=\'3000000001\',"clienteNombre"=\'Nombre corregido\' WHERE id=101');
  assert.equal((await f.read({expectedFingerprint:first.fingerprint})).reason,"SOURCE_CHANGED");
  await f.pg.exec('UPDATE "Credito" SET "clienteNombre"=\'Persona sintética\' WHERE id=101;UPDATE "CreditoAbono" SET valor=125');
  assert.equal((await f.read({expectedFingerprint:first.fingerprint})).reason,"SOURCE_CHANGED");
});

test("reutiliza desglose de capital confirmado y propaga indisponibilidad sin fabricar autorización",async t=>{
  const f=await fixture(t);
  await f.pg.exec('CREATE TABLE "CreditPrincipalPaymentRevision"("creditoId" INTEGER,"abonoId" INTEGER,resultado JSONB)');
  await f.pg.query('INSERT INTO "CreditPrincipalPaymentRevision" VALUES(101,401,$1)',[JSON.stringify({quote:{saldoCapitalAntes:400,saldoCapitalDespues:300,abonoCapital:100,cuotasEliminadas:1}})]);
  const result=await f.read();assert.equal(result.pdf.paymentType,"PRINCIPAL");assert.equal(result.pdf.principalPayment.capitalApplied,100);
  await assert.rejects(readPaymentAppliedReceiptData({$queryRawUnsafe:async()=>{throw new Error("DB unavailable");}},{paymentId:401,creditId:101}),/DB unavailable/);
});

test("instalador es idempotente y no reencola pagos históricos; su DDL revierte completo si falla",async t=>{
  const f=await fixture(t);await installPaymentAppliedReceiptSchema(f.client);
  assert.equal((await f.pg.query('SELECT id FROM "PaymentAppliedReceipt"')).rows.length,0);
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec('CREATE TABLE "Credito"(id INTEGER PRIMARY KEY);CREATE TABLE "CreditoAbono"(id INTEGER PRIMARY KEY);');
  await assert.rejects(installPaymentAppliedReceiptSchema({query:async(sql,params=[])=>{if(sql.startsWith("CREATE INDEX"))throw new Error("injected schema failure");return pg.query(sql,params);}}),/injected schema failure/);
  assert.equal((await pg.query('SELECT to_regclass(\'public."PaymentAppliedReceipt"\') AS name')).rows[0].name,null);
});

test("hooks sólo están dentro de las transacciones manuales nuevas, después de caja/revisión y fuera de previews/replay",()=>{
  const files=[['app/api/creditos/[id]/abonos/route.ts','MANUAL','tx.cajaMovimiento.create'],['app/api/creditos/[id]/abono-capital/route.ts','CAPITAL','persistPrincipalPaymentRevision']];
  for(const [file,source,previous] of files){
    const text=readFileSync(path.join(root,file),"utf8"),ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
    const calls=[],transactions=[];
    function visit(node){if(ts.isCallExpression(node)){if(node.expression.getText(ast)==="enqueuePaymentAppliedReceipt")calls.push(node);if(node.expression.getText(ast)==="prisma.$transaction")transactions.push(node);}ts.forEachChild(node,visit);}visit(ast);
    assert.equal(calls.length,1);const call=calls[0],transaction=transactions.find(tx=>tx.pos<call.pos&&tx.end>call.end);
    assert.ok(transaction,"notification must commit atomically with the new payment");assert.equal(call.arguments[0].getText(ast),"tx");
    assert.match(call.arguments[1].getText(ast),new RegExp('source:\\s*"'+source+'"'));
    const prefix=text.slice(transaction.pos,call.pos);assert.ok(prefix.lastIndexOf(previous)>prefix.lastIndexOf("creditoAbono.create"));
    if(source==="CAPITAL"){assert.match(prefix,/alreadyApplied:\s*true/);assert.match(prefix,/if\s*\(!confirming\)\s*return/);}
  }
  for(const file of ["app/api/creditos/[id]/conciliacion-historica/route.ts"])
    assert.doesNotMatch(readFileSync(path.join(root,file),"utf8"),/enqueuePaymentAppliedReceipt/);
});

test('Wompi y Efecty verifican fecha y encolan una sola vez por pago nuevo tras migrar la cola anterior',async t=>{
 const f=await fixture(t);
 const {upgradeReceiptSources}=await import('../scripts/payment-applied-receipt-schema.mjs');
 await f.pg.exec(`ALTER TABLE "PaymentAppliedReceipt" DROP CONSTRAINT "PaymentAppliedReceipt_source_check", ADD CONSTRAINT "PaymentAppliedReceipt_source_check" CHECK(source IN ('MANUAL','CAPITAL'))`);
 await upgradeReceiptSources(f.client);await upgradeReceiptSources(f.client);
 await f.pg.exec(`INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(402,101)`);
 for(const [source,file,paymentId,date] of [['WOMPI','wompi-payment-processing',401,'effectivePaymentDate'],['EFECTY','efecty-recaudos',402,'item.paidAt']]){
  const code=readFileSync(path.join(root,'lib',file+'.ts'),'utf8');
  assert.ok(code.indexOf('if ('+date+') await enqueuePaymentAppliedReceipt(tx,')>code.indexOf('const created = await tx.creditoAbono.create'));
  const input={creditId:101,paymentId,source};
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,input,enabled),true);
  assert.equal(await enqueuePaymentAppliedReceipt(f.db,input,enabled),false);
 }
 assert.equal((await f.pg.query('SELECT id FROM "PaymentAppliedReceipt"')).rows.length,2);
});
