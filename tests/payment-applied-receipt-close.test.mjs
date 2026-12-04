import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installPaymentAppliedReceiptSchema } from "../scripts/payment-applied-receipt-schema.mjs";
const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {snapshotPaymentAppliedReceiptChat,finalizePaymentAppliedReceiptChats}=await jiti.import("../lib/payment-applied-receipt-close.ts");
const {readPaymentAppliedReceiptData}=await jiti.import("../lib/payment-applied-receipt-data.ts");
const {META_ATTENTION_LINE:scope}=await jiti.import("../lib/atencion-meta.ts");
const now=()=>new Date("2026-12-03T20:00:00Z"),phone="573000000001",text="Gracias por su pago. Solicitud atendida.";
async function fixture(t){
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE "Credito"(id INTEGER PRIMARY KEY,folio TEXT,"clienteNombre" TEXT,"clienteDocumento" TEXT,"clienteTipoDocumento" TEXT DEFAULT 'CC',"clienteTelefono" TEXT,
    estado TEXT DEFAULT 'ACTIVO',"montoCredito" NUMERIC DEFAULT 400,"valorCuota" NUMERIC DEFAULT 100,"plazoMeses" INTEGER DEFAULT 4,"frecuenciaPago" TEXT DEFAULT 'QUINCENAL',
    "fechaPrimerPago" TIMESTAMP DEFAULT '2026-12-02 12:00:00',"fechaProximoPago" TIMESTAMP,"pazYSalvoEmitidoAt" TIMESTAMP,"planCapitalVigente" JSONB);
    CREATE TABLE "CreditoAbono"(id INTEGER PRIMARY KEY,"creditoId" INTEGER REFERENCES "Credito"(id),valor NUMERIC DEFAULT 100,"fechaAbono" TIMESTAMP DEFAULT '2026-12-03 12:00:00',
    "createdAt" TIMESTAMP DEFAULT '2026-12-03 15:00:00',"metodoPago" TEXT DEFAULT 'EFECTIVO',observacion TEXT,estado TEXT DEFAULT 'ACTIVO',"anuladoAt" TIMESTAMP,"fechaEfectivaPagoVerificada" BOOLEAN DEFAULT TRUE);
    CREATE TABLE "AttentionConversation"(id UUID PRIMARY KEY,version INTEGER DEFAULT 5,phone TEXT,channel TEXT DEFAULT 'whatsapp',"metaManaged" BOOLEAN DEFAULT TRUE,
    mode TEXT DEFAULT 'human',status TEXT DEFAULT 'pending',"linkedCreditId" INTEGER,"assigneeKey" TEXT,"assigneeUserId" INTEGER,"assigneeSellerId" INTEGER,
    "lastContactAt" TIMESTAMPTZ DEFAULT '2026-12-03T16:00:00Z',"closedAt" TIMESTAMPTZ,"updatedAt" TIMESTAMPTZ DEFAULT '2026-12-03T16:00:00Z');
    CREATE TABLE "AttentionMetaBinding"(id UUID PRIMARY KEY,"conversationId" UUID,"phoneNumberId" TEXT,"wabaId" TEXT,"contactId" TEXT);
    CREATE TABLE "AttentionMessage"(id UUID PRIMARY KEY,"conversationId" UUID,"externalId" TEXT,direction TEXT,text TEXT,"sentAt" TIMESTAMPTZ,author TEXT,
    "metaWamid" TEXT,"metaPhoneNumberId" TEXT,attachment JSONB,"deliveryStatus" TEXT,"deliveryAt" TIMESTAMPTZ,UNIQUE("metaPhoneNumberId","metaWamid"));
    CREATE TABLE "AttentionMetaOutbox"(id UUID PRIMARY KEY,"conversationId" UUID,status TEXT,"updatedAt" TIMESTAMPTZ DEFAULT '2026-12-03T16:00:00Z');
    CREATE TABLE "AttentionAudit"(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),"conversationId" UUID,"actorKind" TEXT,"actorKey" TEXT,action TEXT,metadata JSONB);
    INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(101,'SYN-101','Persona sintética','9000012345','3000000001');
    INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(401,101);`);
  await installPaymentAppliedReceiptSchema({query:(sql,values=[])=>pg.query(sql,values)});
  const conversationId=randomUUID();
  await pg.query('INSERT INTO "AttentionConversation"(id,phone) VALUES($1,$2)',[conversationId,`+${phone}`]);
  await pg.query('INSERT INTO "AttentionMetaBinding" VALUES($1,$2,$3,$4,$5)',[randomUUID(),conversationId,scope.phoneNumberId,scope.wabaId,phone]);
  const queries=[];
  const wrap=connection=>({$queryRawUnsafe:async(sql,...values)=>{queries.push(sql);return(await connection.query(sql,values)).rows;}});
  const db={...wrap(pg),$transaction:callback=>pg.transaction(tx=>callback(wrap(tx)))};
  const snapshot=()=>pg.transaction(tx=>snapshotPaymentAppliedReceiptChat(wrap(tx),{phone,creditId:101}));
  const job=async({status="ACCEPTED",chat=true}={})=>{
    const identity=chat?await snapshot():null;
    const data=await readPaymentAppliedReceiptData(db,{creditId:101,paymentId:401});assert.equal(data.status,"ready");
    const id=randomUUID(),wamid=`wamid.synthetic.${id}`;
    await pg.query(`INSERT INTO "PaymentAppliedReceipt"(id,"paymentId","creditId",source,status,phone,fingerprint,wamid,"mediaId","fileName",attachment,text,"sendStartedAt","acceptedAt",
      "conversationId","conversationVersion","conversationFingerprint") VALUES($1,401,101,'MANUAL',$2,$3,$4,$5,'123456789',$6,$7,$8,'2026-12-03T19:59:55Z','2026-12-03T19:59:56Z',$9,$10,$11)`,
    [id,status,phone,data.fingerprint,wamid,data.fileName,JSON.stringify({kind:"document",mimeType:"application/pdf",mediaId:"123456789",fileName:data.fileName,size:1000,sha256:"a".repeat(64)}),text,
      identity?.conversationId??null,identity?.version??null,identity?.fingerprint??null]);
    return{id,wamid,identity};
  };
  return{pg,db,queries,conversationId,snapshot,job,finalize:()=>finalizePaymentAppliedReceiptChats(db,{now})};
}

test("snapshot sólo lee el chat nativo exacto y su identidad; nunca crea ni asigna conversaciones",async t=>{
  const f=await fixture(t);const before=f.queries.length;
  const snap=await f.snapshot();assert.equal(snap.conversationId,f.conversationId);assert.equal(snap.version,5);assert.match(snap.fingerprint,/^[a-f0-9]{64}$/);
  assert.ok(f.queries.slice(before).every(sql=>/^\s*SELECT\b/i.test(sql)));assert.ok(!f.queries.slice(before).some(sql=>sql.includes('"PaymentAppliedReceipt"')));
  assert.equal(await snapshotPaymentAppliedReceiptChat(f.db,{phone:"573000000002",creditId:101}),null);
  await f.pg.exec('UPDATE "AttentionMetaBinding" SET "wabaId"=\'9999999999\'');assert.equal(await f.snapshot(),null);
});

test("recibo confirmado queda en CRM con cuerpo/archivo exactos y cierra una sola vez sin modificar pagos",async t=>{
  const f=await fixture(t),job=await f.job();const before=(await f.pg.query('SELECT * FROM "CreditoAbono"')).rows;
  const result=await f.finalize();assert.equal(result.recorded,1);assert.equal(result.closed,1);
  const [message]=(await f.pg.query('SELECT * FROM "AttentionMessage"')).rows;
  assert.equal(message.author,"Sistema FINSER PAY");assert.equal(message.text,text);assert.equal(message.metaWamid,job.wamid);assert.equal(message.attachment.mediaId,"123456789");
  const [row]=(await f.pg.query('SELECT * FROM "PaymentAppliedReceipt"')).rows;
  const [chat]=(await f.pg.query('SELECT * FROM "AttentionConversation"')).rows;
  assert.equal(row.messageId,message.id);assert.equal(row.closedVersion,chat.version);assert.equal(chat.status,"closed");assert.ok(row.finalizedAt);
  assert.equal((await f.finalize()).processed,0);assert.equal((await f.pg.query('SELECT version FROM "AttentionConversation"')).rows[0].version,chat.version);
  assert.deepEqual((await f.pg.query('SELECT * FROM "CreditoAbono"')).rows,before);
  const locked=f.queries.filter(sql=>/FOR UPDATE/.test(sql));
  assert.ok(locked.findIndex(sql=>sql.includes('FROM "AttentionConversation"'))<locked.findIndex(sql=>sql.includes('FROM "PaymentAppliedReceipt"')));
});

test("nuevo inbound humano o cambio de responsable registra el envío real pero no cierra ni sobrescribe el estado",async t=>{
  const f=await fixture(t);await f.job();
  await f.pg.query('INSERT INTO "AttentionMessage"(id,"conversationId",direction,text,"sentAt") VALUES($1,$2,\'inbound\',\'Otra consulta\',\'2026-12-03T19:59:57Z\')',[randomUUID(),f.conversationId]);
  await f.pg.query('UPDATE "AttentionConversation" SET version=version+1,"assigneeKey"=\'analyst:22\',"assigneeUserId"=22 WHERE id=$1',[f.conversationId]);
  const result=await f.finalize();assert.equal(result.recorded,1);assert.equal(result.closed,0);
  const [chat]=(await f.pg.query('SELECT * FROM "AttentionConversation"')).rows;assert.equal(chat.status,"pending");assert.equal(chat.assigneeKey,"analyst:22");
  assert.equal((await f.pg.query('SELECT "closedVersion" FROM "PaymentAppliedReceipt"')).rows[0].closedVersion,null);
});

test("watermark detecta nuevas entradas o outbox humano incluso si la versión no fue incrementada",async t=>{
  for(const kind of ["inbound","outbox"]){
    const f=await fixture(t);await f.job();
    if(kind==="inbound")await f.pg.query('INSERT INTO "AttentionMessage"(id,"conversationId",direction,text,"sentAt") VALUES($1,$2,\'inbound\',\'Entrada tardía\',\'2026-12-03T15:00:00Z\')',[randomUUID(),f.conversationId]);
    else await f.pg.query('INSERT INTO "AttentionMetaOutbox"(id,"conversationId",status) VALUES($1,$2,\'queued\')',[randomUUID(),f.conversationId]);
    const result=await f.finalize();assert.equal(result.recorded,1);assert.equal(result.closed,0);
    assert.equal((await f.pg.query('SELECT status FROM "AttentionConversation"')).rows[0].status,"pending");
  }
});

test("cambio de vínculo/identidad no permite insertar el recibo en otro titular ni cerrar su chat",async t=>{
  const f=await fixture(t);await f.job();await f.pg.exec('UPDATE "Credito" SET "clienteTelefono"=\'3000000002\' WHERE id=101');
  const result=await f.finalize();assert.equal(result.recorded,0);assert.equal(result.closed,0);
  assert.equal((await f.pg.query('SELECT id FROM "AttentionMessage"')).rows.length,0);
  assert.ok((await f.pg.query('SELECT "finalizedAt" FROM "PaymentAppliedReceipt"')).rows[0].finalizedAt);
});

test("cambio de cédula en el mismo crédito no asocia el PDF anterior a la identidad actual del CRM",async t=>{
  const f=await fixture(t),job=await f.job();await f.pg.exec('UPDATE "Credito" SET "clienteDocumento"=\'9000098765\' WHERE id=101');
  const result=await f.finalize();assert.equal(result.recorded,0);assert.equal(result.closed,0);
  assert.equal((await f.pg.query('SELECT id FROM "AttentionMessage"')).rows.length,0);
  const [row]=(await f.pg.query('SELECT status,wamid,"finalizedAt" FROM "PaymentAppliedReceipt"')).rows;
  assert.equal(row.status,"ACCEPTED");assert.equal(row.wamid,job.wamid);assert.ok(row.finalizedAt);
});

test("anulación posterior al ACK conserva la aceptación del proveedor pero no registra ni cierra el chat",async t=>{
  const f=await fixture(t);await f.job();await f.pg.exec('UPDATE "CreditoAbono" SET estado=\'ANULADO\',"anuladoAt"=\'2026-12-03 19:59:57\'');
  const result=await f.finalize();assert.equal(result.recorded,0);assert.equal(result.closed,0);
  assert.equal((await f.pg.query('SELECT id FROM "AttentionMessage"')).rows.length,0);
  assert.equal((await f.pg.query('SELECT status FROM "PaymentAppliedReceipt"')).rows[0].status,"ACCEPTED");
});

test("fallo tardío reabre sólo el cierre propio intacto y no se repite",async t=>{
  const f=await fixture(t);await f.job();await f.finalize();
  await f.pg.exec('UPDATE "PaymentAppliedReceipt" SET status=\'FAILED\'');
  const result=await f.finalize();assert.equal(result.reopened,1);
  assert.equal((await f.pg.query('SELECT status FROM "AttentionConversation"')).rows[0].status,"pending");
  assert.equal((await f.pg.query('SELECT "deliveryStatus" FROM "AttentionMessage"')).rows[0].deliveryStatus,"failed");
  assert.equal((await f.finalize()).processed,0);
});

test("fallo tardío no reabre si una persona ya cambió el caso después del cierre",async t=>{
  const f=await fixture(t);await f.job();await f.finalize();
  await f.pg.exec('UPDATE "AttentionConversation" SET version=version+1,"assigneeKey"=\'analyst:22\';UPDATE "PaymentAppliedReceipt" SET status=\'FAILED\'');
  const result=await f.finalize();assert.equal(result.reopened,0);
  const [chat]=(await f.pg.query('SELECT * FROM "AttentionConversation"')).rows;assert.equal(chat.status,"closed");assert.equal(chat.assigneeKey,"analyst:22");
  assert.equal((await f.pg.query('SELECT "closedVersion" FROM "PaymentAppliedReceipt"')).rows[0].closedVersion,null);
});

test("un chat ya cerrado no se convierte en cierre propio y los estados de entrega sólo actualizan el recibo",async t=>{
  const f=await fixture(t);await f.pg.exec('UPDATE "AttentionConversation" SET status=\'closed\',"closedAt"=\'2026-12-03T15:00:00Z\'');
  await f.job();assert.equal((await f.finalize()).closed,0);
  const version=(await f.pg.query('SELECT version FROM "AttentionConversation"')).rows[0].version;
  await f.pg.exec('UPDATE "PaymentAppliedReceipt" SET status=\'READ\'');await f.finalize();
  assert.equal((await f.pg.query('SELECT "deliveryStatus" FROM "AttentionMessage"')).rows[0].deliveryStatus,"read");
  assert.equal((await f.pg.query('SELECT version FROM "AttentionConversation"')).rows[0].version,version);
  await f.pg.exec('UPDATE "PaymentAppliedReceipt" SET status=\'FAILED\'');await f.finalize();
  assert.equal((await f.pg.query('SELECT status FROM "AttentionConversation"')).rows[0].status,"closed");
});

test("UNKNOWN/SENDING o prueba incompleta nunca crean una falsa entrega/cierre; sin chat no se crea ninguno",async t=>{
  for(const status of ["UNKNOWN","SENDING"]){const f=await fixture(t);await f.job({status});assert.equal((await f.finalize()).processed,0);}
  const f=await fixture(t);await f.job();await f.pg.exec('UPDATE "PaymentAppliedReceipt" SET attachment=NULL');
  assert.equal((await f.finalize()).closed,0);assert.equal((await f.pg.query('SELECT id FROM "AttentionMessage"')).rows.length,0);
  const g=await fixture(t);await g.job({chat:false});assert.equal((await g.finalize()).closed,0);
  assert.equal((await g.pg.query('SELECT id FROM "AttentionConversation"')).rows.length,1);
  assert.ok((await g.pg.query('SELECT "finalizedAt" FROM "PaymentAppliedReceipt"')).rows[0].finalizedAt);
});
