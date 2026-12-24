import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const record = await jiti.import("../lib/auco/record.ts");
const evidence = await jiti.import("../lib/auco/evidence.ts");
const { writeReceipt } = evidence;
const flow = await jiti.import("../lib/auco/flow.ts");
const source = readFileSync(new URL("../lib/auco/identity-rejection.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;

test("el rechazo por identidad exige una invalidación final de AUCO y conserva el expediente", async t => {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (key === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = key;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY, estado text);
    INSERT INTO "Credito" VALUES (98, 'ACTIVO');
    CREATE TABLE "DataCreditoAssessment" (id integer PRIMARY KEY, status text);
    INSERT INTO "DataCreditoAssessment" VALUES (2, 'APROBADO');
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, estado text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      imei text, payload jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz,
      "closedReason" text, "closedAt" timestamptz, "updatedAt" timestamptz DEFAULT now(), "withdrawalRequestedAt" timestamptz
      );
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
  `);
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const adapter = client => ({
    async $queryRawUnsafe(sql, ...params) { return (await client.query(sql, params)).rows; },
  });
  const prisma = { ...adapter(db), $transaction: fn => db.transaction(tx => fn(adapter(tx))) };
  const dependencies = {
    "server-only": {}, "node:util": await import("node:util"),
    "@/lib/prisma": { default: prisma }, "./record": record,
  };
  const service = {};
  runInNewContext(compiled, {
    exports: service, Date,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
  });

  const { row } = aucoFolioFixture();
  const draft = { ...row, imei: row.payload.imei };
  const startedAt = Date.now() - 5000;
  const initial = {
    channel: "whatsapp", actorId: row.usuarioId, startedAt, contactAuthorizedAt: startedAt,
    fingerprint: record.fingerprint(draft), face: "F".repeat(16), documentNumber: row.clienteDocumento,
    phone: "+57" + row.clienteTelefono, fullName: row.clienteNombre, snapshot: row.payload,
    email: row.payload.clienteCorreo,
  };
  const readDraft = async () => (await db.query('SELECT * FROM "CreditoBorrador"')).rows[0];
  const readProcess = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const readAudit = async () => (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows.map(a => a.state);
  const notify = (hash, status = "INVALIDATED", finished = true) => db.query(`
    INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,$3,$4,true)`, [record.digest(JSON.stringify(
      ["auco-v1","veriface",hash,status,finished,"",true])), hash, status, finished]);
  async function setup(patch = {}, state = "FACE_PENDING") {
    await db.exec(`TRUNCATE "CreditoBorrador","AucoFactoryProcess","AucoFactoryAudit","AucoWebhookInbox",
      "VeriffIdentityValidation","FirmaSeguroProcess","FirmaSeguroDraftDispatch"`);
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId",estado,"currentStep","clienteDocumento",imei,payload)
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [draft.id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [draft.id]);
    let processRow = await readProcess();
    const receipt = { ...initial, ...patch };
    processRow = await writeReceipt(prisma, processRow, "FACE_RESERVED", { ...receipt, face: undefined });
    processRow = await writeReceipt(prisma, processRow, "FACE_PENDING", receipt);
    if (state !== "FACE_PENDING") processRow = await writeReceipt(prisma, processRow, state, receipt);
    await notify(processRow.faceHash);
    return processRow;
  }
  const run = (processRow, confirmInvalidatedFace = async () => true, receipt = record.openReceipt(processRow)) =>
    service.rejectInvalidatedIdentity(processRow, receipt, { confirmInvalidatedFace });

  await t.test("el aviso despierta el servidor bajo bloqueo y el asesor solo puede leer el cierre", async () => {
    const initialRow = await setup({}, "BLOCKED");
    let locked = false, reads = 0;
    const api = { confirmInvalidatedFace: async () => { assert.equal(locked,true); reads++; return true; } };
    const modules = {
      ...dependencies, "node:crypto": await import("node:crypto"),
      "@/lib/prisma": { default: { ...prisma, $queryRaw: (parts,...params) => prisma.$queryRawUnsafe(
        parts.map((s,i)=>i ? "$"+i+s : s).join(""), ...params) } },
      "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
        assert.equal(locked,false); locked=true;
        return {release:async()=>{locked=false;}};
      } },
      "./config": {productionAucoEnabled:()=>true, productionKeys:()=>({ whatsapp:true })},
      "./client": {createAucoCreditClient:()=>api}, "./flow":flow, "./identity-rejection":service,
      "./draft":{authorizeAdvisor:async(id,allowClosed)=>{
        assert.equal(id,draft.id);
        if(!allowClosed)throw Error("AUCO_FORBIDDEN");
        return null;
      }},
      "./evidence":{...evidence,aucoPhase:async()=>(await readProcess()).state}, "./verify":{},
    };
    const server = {};
    const js = ts.transpileModule(readFileSync(new URL("../lib/auco/server.ts",import.meta.url),"utf8"),{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
    }).outputText;
    runInNewContext(js,{exports:server,require(name){assert.ok(name in modules,name);return modules[name];},
      Buffer,Response,URL,Request,Error});
    const url="https://example.invalid/auco";
    assert.equal((await server.handleAuco(new Request(url),draft.id)).status,410);
    await server.reconcileAuco(initialRow.faceHash,"veriface");
    await server.reconcileAuco(initialRow.faceHash,"veriface",true);
    assert.equal(locked,false);
    assert.equal(reads,1);
    assert.equal((await readDraft()).closedReason,"RECHAZADA");
    const summary = await (await server.handleAuco(new Request(url),draft.id)).json();
    assert.equal(summary.identityRejected,true);
    assert.equal(summary.signed,false);
    assert.equal(summary.canResume,undefined);
    assert.equal((await server.handleAuco(new Request(url+"?pdf=1"),draft.id)).status,403);
    assert.equal((await readAudit()).length,4);
  });

  await t.test("cierra una sola vez con el código y WhatsApp vigentes y un comprobante cifrado", async () => {
    const destination = { phone: "+573000000002", reference: randomUUID(), changes: [] };
    const before = await setup({ destination }, "REVIEW");
    const received = [];
    const confirm = async input => { received.push({ ...input }); return true; };
    const saved = await run(before, confirm);
    assert.equal(saved?.state, "BLOCKED");
    assert.equal(saved.revision, before.revision + 1);
    assert.equal(saved.faceHash, before.faceHash);
    assert.deepEqual(received, [{ reference: destination.reference, documentNumber: initial.documentNumber,
      name: initial.fullName, code: initial.face, channel: "whatsapp", phone: destination.phone }]);
    const closed = await readDraft();
    assert.equal(closed.estado, "CERRADO");
    assert.equal(closed.closedReason, "RECHAZADA");
    assert.equal(closed.creditoId, null);
    assert.deepEqual(closed.payload, row.payload);
    const receipt = record.openReceipt(saved);
    assert.deepEqual(receipt, { ...initial, destination, identityRejection: {
      reason: "INVALIDATED", at: closed.closedAt.getTime(),
    } });
    assert.equal(await run(before, confirm), null);
    assert.equal(await run(saved, confirm), null);
    assert.equal(received.length, 1);
    assert.deepEqual(await readAudit(), ["FACE_RESERVED", "FACE_PENDING", "REVIEW", "BLOCKED"]);
    assert.deepEqual((await db.query('SELECT * FROM "DataCreditoAssessment"')).rows, [{ id: 2, status: "APROBADO" }]);
    assert.deepEqual((await db.query('SELECT * FROM "Credito"')).rows, [{ id: 98, estado: "ACTIVO" }]);
  });

  await t.test("un bloqueo técnico carece de fuerza de rechazo por sí solo", async () => {
    for (const state of ["FACE_PENDING", "REVIEW", "BLOCKED"]) {
      const before = await setup({}, state);
      assert.equal(await run(before, async () => false), null);
      assert.equal(await run(before, async () => { throw Error("AUCO_UNAVAILABLE"); }), null);
      assert.deepEqual(await readProcess(), before);
      assert.equal((await readDraft()).estado, "ABIERTO");
      assert.equal((await run(before))?.state, "BLOCKED");
      assert.equal((await readDraft()).closedReason, "RECHAZADA");
    }
  });

  await t.test("ignora avisos de otro proceso, incompletos o contradictorios e historiales con firma", async () => {
    for (const sql of [
      'DELETE FROM "AucoWebhookInbox"',
      'UPDATE "AucoWebhookInbox" SET finished=false',
      'UPDATE "AucoWebhookInbox" SET "needsReview"=false',
      `UPDATE "AucoWebhookInbox" SET "eventKey"=repeat('a',64)`,
      `UPDATE "AucoWebhookInbox" SET status='BLOCKED'`,
      `UPDATE "AucoWebhookInbox" SET "processHash"=repeat('0',64)`,
      `UPDATE "AucoFactoryAudit" SET state='SIGN_RESERVED' WHERE revision=1`,
      `INSERT INTO "FirmaSeguroDraftDispatch" SELECT id FROM "CreditoBorrador"`,
      'UPDATE "CreditoBorrador" SET "creditoId"=98',
      'UPDATE "CreditoBorrador" SET "currentStep"=5',
      `UPDATE "CreditoBorrador" SET "expiresAt"=now()-interval '1 minute'`,
      `UPDATE "CreditoBorrador" SET payload='{}'`,
    ]) {
      const before = await setup();
      await db.exec(sql);
      let reads = 0;
      assert.equal(await run(before, async () => { reads++; return true; }), null, sql);
      assert.equal(reads, 0);
      assert.deepEqual(await readProcess(), before);
      assert.equal((await readDraft()).estado, "ABIERTO");
    }
    for (const status of ["APPROVED", "VALIDATED", "BLOCKED"]) {
      const before = await setup();
      await notify(before.faceHash, status);
      assert.equal(await run(before), null);
      assert.equal((await readDraft()).estado, "ABIERTO");
    }
    for (const patch of [{ identityAt: startedAt }, { signature: { code: "old" } },
      { original: {} }, { channel: "web" }, { fingerprint: "inconsistente" }]) {
      assert.equal(await run(await setup(patch)), null);
      assert.equal((await readDraft()).estado, "ABIERTO");
    }
    const current = await setup();
    assert.equal(await run(current, undefined, { ...initial, fullName: "OTRA PERSONA" }), null);
  });

  await t.test("una aprobación intercalada antes del cierre revierte también el comprobante", async () => {
    const before=await setup();
    await db.exec(`
      CREATE FUNCTION late_approval() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
          VALUES (repeat('e',64),'veriface',NEW."faceHash",'APPROVED',true,false);
        RETURN NEW;
      END $$;
      CREATE TRIGGER late_approval AFTER UPDATE ON "AucoFactoryProcess" FOR EACH ROW EXECUTE FUNCTION late_approval();
    `);
    try {
      await assert.rejects(run(before),/AUCO_CONFLICT/);
      assert.deepEqual(await readProcess(),before);
      assert.equal((await readDraft()).estado,"ABIERTO");
    } finally {
      await db.exec('DROP TRIGGER late_approval ON "AucoFactoryProcess"');
    }
  });

  await t.test("recomprueba la versión y las señales tras el GET y revierte un cierre incompleto", async () => {
    for (const race of [
      async row => notify(row.faceHash, "APPROVED"),
      async () => db.exec('UPDATE "CreditoBorrador" SET "updatedAt"=now()'),
      async () => db.exec('UPDATE "AucoFactoryProcess" SET "updatedAt"=now()'),
      async () => db.exec(`UPDATE "AucoFactoryAudit" SET state='SIGN_PENDING' WHERE revision=1`),
    ]) {
      const before = await setup();
      assert.equal(await run(before, async () => { await race(before); return true; }), null);
      assert.equal((await readProcess()).revision, before.revision);
      assert.equal((await readDraft()).estado, "ABIERTO");
    }
    const before = await setup();
    await db.exec(`
      CREATE FUNCTION prevent_close() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
      CREATE TRIGGER prevent_close BEFORE UPDATE ON "CreditoBorrador" FOR EACH ROW EXECUTE FUNCTION prevent_close();
    `);
    await assert.rejects(run(before), /AUCO_CONFLICT/);
    assert.deepEqual(await readProcess(), before);
    assert.deepEqual(await readAudit(), ["FACE_RESERVED", "FACE_PENDING"]);
  });
});
