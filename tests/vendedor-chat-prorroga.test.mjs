import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { attentionTestDb } from "./helpers/atencion-pglite.mjs";
import { installMoraExceptionRequestSchema } from "../scripts/mora-exception-requests-schema.mjs";
import { installAnalystMoraSchema } from "../scripts/analyst-mora-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, {
  alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") },
});
const { createSellerExtensionService } = await jiti.import("../lib/vendedor-chat/prorroga.ts");
const { answerSeller } = await jiti.import("../lib/vendedor-chat/service.ts");
const { sellerJournal } = await jiti.import("../lib/vendedor-chat/journal.ts");

const actor = {
  user: { id: 1, rolNombre: "VENDEDOR", activo: true, sedeId: 10, aliadoId: 1,
    sedeAccesoId: 10, aliadoAccesoId: 1, sedeAccesoActiva: true, aliadoAccesoActivo: true },
  seller: { id: 2, sedeId: 10, accesoSedeId: 10, nombre: "Nombre no fiable",
    tipoPerfil: "VENDEDOR", activo: true, debeCambiarPin: false },
};

function wrap(db, rejectAudit = false) {
  return {
    $queryRawUnsafe: async (sql, ...values) => {
      if (rejectAudit && sql.includes('INSERT INTO "CreditMoraExceptionEvent"')) throw Error("audit unavailable");
      return (await db.query(sql, values)).rows;
    },
    $executeRawUnsafe: async (sql, ...values) => (await db.query(sql, values)).affectedRows,
    $transaction: fn => db.transaction(tx => fn(wrap(tx, rejectAudit))),
  };
}

async function fixture(t) {
  const db = attentionTestDb(t);
  await db.exec(`
    CREATE TABLE "Rol"(id int PRIMARY KEY,nombre text);
    CREATE TABLE "Aliado"(id int PRIMARY KEY,codigo text,activo boolean);
    CREATE TABLE "Sede"(id int PRIMARY KEY,nombre text,"aliadoId" int,activa boolean);
    CREATE TABLE "Usuario"(id int PRIMARY KEY,nombre text,activo boolean,"sedeId" int,"rolId" int);
    CREATE TABLE "Vendedor"(id int PRIMARY KEY,nombre text,activo boolean,"tipoPerfil" text,"debeCambiarPin" boolean);
    CREATE TABLE "SedeVendedor"("sedeId" int,"vendedorId" int,activo boolean);
    CREATE TABLE "Credito"(id int PRIMARY KEY,folio text,"clienteNombre" text,"clienteDocumento" text,"clienteTipoDocumento" text DEFAULT 'CC',
      "clienteTelefono" text,estado text DEFAULT 'ACTIVO',"montoCredito" float DEFAULT 400000,"valorCuota" float DEFAULT 100000,
      "plazoMeses" int DEFAULT 4,"frecuenciaPago" text DEFAULT 'QUINCENAL',"fechaPrimerPago" timestamp DEFAULT '2033-01-02 12:00:00',
      "fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"sedeId" int DEFAULT 10,"vendedorId" int DEFAULT 2);
    CREATE TABLE "CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor float,"fechaAbono" timestamp,"createdAt" timestamp DEFAULT '2033-01-01 13:00:00',
      "metodoPago" text DEFAULT 'EFECTIVO',observacion text,estado text DEFAULT 'ACTIVO',"anuladoAt" timestamp);
    INSERT INTO "Rol" VALUES (1,'VENDEDOR'),(2,'ADMIN');
    INSERT INTO "Aliado" VALUES (1,'SINTETICO',true),(2,'OTRO',true);
    INSERT INTO "Sede" VALUES (10,'Local',1,true),(20,'Otra',2,true);
    INSERT INTO "Usuario" VALUES (1,'Cuenta de sede',true,10,1);
    INSERT INTO "Vendedor" VALUES (2,'Perfil de prueba',true,'VENDEDOR',false),(3,'Otro perfil',true,'VENDEDOR',false);
    INSERT INTO "SedeVendedor" VALUES (10,2,true),(10,3,true);
    INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono")
      SELECT id,'FC-'||id,'Cliente ficticio','0000000'||id,'0000000000' FROM generate_series(11,23) id;
    UPDATE "Credito" SET "vendedorId"=3 WHERE id=13;
    UPDATE "Credito" SET "sedeId"=20 WHERE id=14;
    UPDATE "Credito" SET "clienteTipoDocumento"='CE' WHERE id=15;
    UPDATE "Credito" SET "clienteDocumento"='000000016' WHERE id=17;
    UPDATE "Credito" SET estado='ANULADO' WHERE id=18;
    UPDATE "Credito" SET "pazYSalvoEmitidoAt"='2032-12-25' WHERE id=19;
    UPDATE "Credito" SET "fechaPrimerPago"='2033-01-17 12:00:00' WHERE id=20;
    UPDATE "Credito" SET "fechaPrimerPago"=NULL WHERE id=21;
  `);
  const sql = { query: (query, values = []) => db.query(query, values) };
  await installMoraExceptionRequestSchema(sql);
  await installAnalystMoraSchema(sql);
  await db.exec(readFileSync(path.join(root, "scripts/setup-vendedor-chat.sql"), "utf8"));
  await db.exec(`ALTER TABLE "CreditMoraExceptionRequest" ALTER COLUMN "createdAt" SET DEFAULT '2033-01-01T17:00:00Z'::timestamptz`);
  return db;
}

test("Prórrogas del vendedor con el calendario, reglas y auditoría oficiales", { timeout: 120000 }, async t => {
  const db = await fixture(t);
  const row = async sql => (await db.query(sql)).rows[0];
  const syncs = [];
  const sync = async (id, options) => {
    syncs.push({ id, options });
    if (id === 20) throw Error("offline");
    return { action: "NO_CHANGE" };
  };
  let date = "2033-01-01";
  const now = () => new Date(date + "T17:00:00Z");
  const run = createSellerExtensionService(wrap(db), sync, now);

  await t.test("Ofrece las dos fechas desde el vencimiento y el importe exacto, sin registrar ni sincronizar", async () => {
    const offer = await run(actor, "000000011");
    assert.equal(offer.status, "confirm", offer.text);
    assert.deepEqual(offer.choices.map(c => c.label), ["1 día · 3 de enero de 2033", "2 días · 4 de enero de 2033"]);
    assert.match(offer.fields[1].value, /2 de enero de 2033/);
    assert.match(offer.fields[2].value, /100\.000/);
    for (const c of offer.choices) assert.match(c.key, /^[0-9a-f]{64}$/);
    assert.notEqual(offer.choices[0].key, offer.choices[1].key);
    assert.deepEqual(offer, await run(actor, "000000011"));
    date = "2033-01-04";
    assert.deepEqual((await run(actor, "000000011")).choices.map(c => c.label), ["2 días · 4 de enero de 2033"]);
    date = "2033-01-05";
    assert.equal((await run(actor, "000000011")).status, "blocked");
    date = "2033-01-01";
    assert.equal((await row('SELECT count(*)::int AS n FROM "CreditMoraExceptionRequest"')).n, 0);
    assert.deepEqual(syncs, []);
  });

  await t.test("Rechaza otra cédula, tipo, vendedor, sede, aliado, crédito ambiguo, anulado, saldado o sin calendario", async () => {
    for (const value of ["000000013","000000014","000000015","000000016","000000018","000000019","000000021","000000099","abc"]) {
      const reply = await run(actor, value);
      assert.equal(reply.status, "blocked", value);
      assert.equal(reply.choices, undefined);
      assert.equal(reply.text.includes(value), false);
    }
    for (const user of [{ activo: false },{ aliadoId: 2 },{ rolNombre: "ADMIN" },{ aliadoAccesoId: 2 }]) {
      assert.equal((await run({ ...actor, user: { ...actor.user, ...user } }, "000000011")).status, "blocked");
    }
    for (const seller of [{ debeCambiarPin: true },{ tipoPerfil: "OTRO" },{ activo: false }]) {
      assert.equal((await run({ ...actor, seller: { ...actor.seller, ...seller } }, "000000011")).status, "blocked");
    }
    const key = (await run(actor, "000000011")).choices[0].key;
    await db.exec('UPDATE "SedeVendedor" SET activo=false');
    assert.equal((await run(actor, "000000011", key)).status, "blocked");
    await db.exec('UPDATE "SedeVendedor" SET activo=true');
    assert.deepEqual(syncs, []);
  });

  await t.test("Revalida cédula, versión, cuota, compromiso, abonos y fecha antes de escribir", async () => {
    const key = (await run(actor, "000000011")).choices[1].key;
    for (const other of ["", "0".repeat(64), "3 días"]) assert.equal((await run(actor, "000000011", other)).status, "blocked");
    assert.equal((await run(actor, "000000012", key)).status, "blocked");
    date = "2033-01-02";
    assert.equal((await run(actor, "000000011", key)).status, "blocked");
    date = "2033-01-01";
    await db.exec(`UPDATE "Credito" SET folio='VERSION2' WHERE id=11`);
    assert.equal((await run(actor, "000000011", key)).status, "blocked");
    const fresh = (await run(actor, "000000011")).choices[1].key;
    await db.exec(`INSERT INTO "CreditoAbono"(id,"creditoId",valor,"fechaAbono") VALUES (1,11,25000,'2033-01-01 10:00:00')`);
    assert.equal((await run(actor, "000000011", fresh)).status, "blocked");
    assert.match((await run(actor, "000000011")).fields[2].value, /75\.000/);
    assert.deepEqual(syncs, []);
  });

  await t.test("Revierte toda la operación si falla la auditoría, sin sincronizar", async () => {
    const runBroken = createSellerExtensionService(wrap(db, true), sync, now);
    const key = (await run(actor, "000000012")).choices[0].key;
    await assert.rejects(runBroken(actor, "000000012", key), /audit unavailable/);
    for (const table of ["CreditMoraExceptionRequest","CreditMoraManagementEvent","CreditMoraExceptionEvent"]) {
      assert.equal((await row('SELECT count(*)::int AS n FROM "' + table + '"')).n, 0);
    }
    assert.deepEqual(syncs, []);
  });

  await t.test("Un único compromiso, actor real, activación oficial y una sola sincronización ante doble confirmación", async () => {
    const key = (await run(actor, "000000011")).choices[1].key;
    const replies = await Promise.all([run(actor, "000000011", key), run(actor, "000000011", key)]);
    assert.deepEqual(replies.map(r => r.status).sort(), ["blocked", "ok"]);
    assert.match(replies.find(r => r.status === "ok").text, /75\.000.*4 de enero de 2033/);
    const req = await row('SELECT *, "promiseDate"::text AS due FROM "CreditMoraExceptionRequest" WHERE "creditoId"=11');
    assert.equal(req.status, "APPROVED");
    assert.equal(req.createdByName, "Vendedor · Perfil de prueba");
    assert.equal(req.decidedByName, req.createdByName);
    assert.equal(req.decidedByUserId, 1);
    assert.equal(req.due, "2033-01-04");
    assert.equal(Number(req.promiseAmount), 75000);
    assert.equal(req.activationWhatsApp.status, "PENDING");
    assert.equal(req.activationWhatsApp.approvedDays, 2);
    const record = await row('SELECT *, "agreementDate"::text AS due FROM "CreditMoraManagementEvent" WHERE "creditoId"=11');
    assert.equal(record.actorName, req.createdByName);
    assert.equal(record.resultCode, "ACUERDO_PAGO");
    assert.equal(record.due, req.due);
    assert.equal(Number(record.agreementAmount), 75000);
    const event = await row('SELECT * FROM "CreditMoraExceptionEvent" WHERE "creditoId"=11');
    assert.equal(event.payload.source, "VENDEDOR_CHAT");
    assert.equal(event.payload.managementId, record.id);
    assert.equal(event.payload.sellerId, 2);
    assert.equal(event.payload.commitmentConfirmed, true);
    assert.deepEqual(syncs, [{ id: 11, options: { preventNewMoraBlock: true, forceRemoteAudit: true } }]);
  });

  await t.test("Una falla de sincronización tras aprobar no repite la prórroga ni el intento", async () => {
    const key = (await run(actor, "000000020")).choices[0].key;
    const accepted = await run(actor, "000000020", key);
    assert.equal(accepted.status, "ok");
    assert.match(accepted.text, /18 de enero de 2033.*pendiente/);
    assert.equal((await run(actor, "000000020", key)).status, "blocked");
    assert.equal(syncs.filter(s => s.id === 20).length, 1);
  });

  await t.test("Conserva la tolerancia y la restricción por incumplimiento del motor de cartera", async () => {
    date = "2033-01-05";
    assert.match((await run(actor, "000000011")).text, /tolerancia/);
    date = "2033-01-07";
    assert.match((await run(actor, "000000011")).text, /cumplimiento/);
    assert.equal((await row('SELECT state FROM "CreditMoraExtensionCompliance" WHERE "creditoId"=11')).state, "BREACHED");
    date = "2033-01-01";
    assert.equal(syncs.filter(s => s.id === 11).length, 1);
  });

  await t.test("Confirmación firmada del asistente con casilla de compromiso, bitácora y fecha límite real", async () => {
    date = "2033-01-04";
    const request = { actor, operations: { prorroga: run }, secret: "laboratorio", session: "sintetica",
      journal: sellerJournal(wrap(db)) };
    const query = { intent: "prorroga", documento: "000000022" };
    const preview = await answerSeller({ ...request, query });
    assert.equal(preview.status, "confirm", preview.text);
    assert.deepEqual(preview.choices.map(c => c.label), ["2 días · 4 de enero de 2033"]);
    assert.equal(preview.choices[0].key, undefined);
    const token = preview.choices[0].token;
    assert.equal((await answerSeller({ ...request, query: { ...query, token } })).status, "blocked");
    assert.equal(syncs.filter(s => s.id === 22).length, 0);
    const confirm = { ...request, query: { ...query, token, compromiso: true } };
    const reply = await answerSeller(confirm);
    assert.equal(reply.status, "ok", reply.text);
    assert.match(reply.text, /100\.000.*4 de enero de 2033/);
    assert.equal((await answerSeller(confirm)).status, "blocked");
    assert.equal(syncs.filter(s => s.id === 22).length, 1);
    const record = await row('SELECT * FROM "VendedorChatEvento" WHERE confirma IS NOT NULL');
    assert.equal(record.resultado, "ok");
    assert.equal(record.vendedor, 2);
    assert.match(record.documento, /^[a-f0-9]{64}$/);
  });
});
