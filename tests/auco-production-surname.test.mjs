import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const record = await load("auco/record");
const contract = await load("credit-amortization-contract");
const evidence = await load("auco/evidence");
const flow = await load("auco/flow");
const { calculateFrenchAmortization } = await load("credit-amortization");
const source = readFileSync(new URL("../lib/auco/analyst-surname.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;

function fixture() {
  const { row, credit } = aucoFolioFixture();
  const draft = { ...row, imei: row.payload.imei, currentStep: 4 };
  const financialTermsSeal = contract.createFinancingTermsSeal({
    folio: credit.folio, documento: row.clienteDocumento,
    contrato: { ...row.payload, tipoDocumento: row.payload.clienteTipoDocumento },
    amortizacion: calculateFrenchAmortization({
      calculoVersion: credit.calculoVersion, valorVenta: credit.valorEquipoTotal, cuotaInicial: credit.cuotaInicial,
      numeroCuotas: credit.plazoMeses, frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: credit.fechaPrimerPago,
      tasaInteresEa: credit.tasaInteresEa, fianzaCuotaPorcentaje: credit.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: credit.seguroCuotaPorcentaje,
    }),
    parametros: { fianzaTotalPorcentaje: 75, fianzaModalidad: "TOTAL_CREDITO", fianzaFuente: "TEST",
      tasaPeriodoDecimales: 12, redondeoComercial: { modo: "PISO", multiplo: 50 } },
  });
  const startedAt = Date.now() - 10000;
  const initial = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel: "whatsapp",
    fingerprint: record.fingerprint(draft), face: "B".repeat(16), documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, credit, initial };
}

test("revisión nominal de apellido con PostgreSQL efímero y AUCO simulado", async t => {
  const old = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (old === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = old;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "estado" text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      "imei" text, "payload" jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz);
  `);
  for (const file of ["setup-auco-webhook.sql","setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const prisma = { async $queryRawUnsafe(sql, ...values) { return (await db.query(sql, values)).rows; } };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const { initial, draft, credit } = fixture();
  const id = draft.id;
  const actor = 72;
  const candidate = { registeredSurname: "DE PRUEBA", readSurname: "DE PRUEBO", approvedAt: initial.startedAt + 1000,
    digest: record.digest("VINCULO-SINTETICO") };
  let locked = false, pushes, reads, invalid, lost, stale, conflict;
  async function setup(change = {}) {
    pushes = reads = 0;
    invalid = lost = stale = conflict = false;
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","estado","currentStep","clienteDocumento","imei","payload")
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    let row = await processRow();
    for (const phase of ["FACE_RESERVED","FACE_PENDING","REVIEW"]) {
      row = await evidence.writeReceipt(prisma, row, phase, { ...initial, ...change });
    }
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'APPROVED',true,false)`,[record.digest("aviso"),row.faceHash]);
  }
  const bytes = Buffer.from("%PDF-synthetic");
  const prepared = {
    fingerprint: initial.fingerprint, snapshot: initial.snapshot,
    signer: { phone: initial.phone, identification: initial.documentNumber, name: initial.fullName, email: initial.email },
    render: async () => ({ folio: credit.folio, bytes, sha256: record.digest(bytes), fileName: "test.pdf", position: [] }),
  };
  const api = {
    async createFace() { assert.fail("La validación facial no se vuelve a crear"); },
    async inspectSurname(input) {
      assert.equal(input.code, initial.face);
      assert.equal(input.phone, initial.phone);
      return invalid ? null : candidate;
    },
    async getFace(input) {
      reads++;
      assert.equal(input.surnameReviewDigest, candidate.digest);
      return stale ? { status: "REVIEW" } : { status: "APPROVED", approvedAt: candidate.approvedAt };
    },
    async uploadDocument(input) {
      pushes++;
      assert.equal((await processRow()).state, "SIGN_RESERVED");
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.phone, initial.phone);
      assert.equal(input.email, initial.email);
      if (lost) throw Error("Respuesta ambigua");
      return { code: "D".repeat(10), signerId: "AA" };
    },
    async getDocument() { return { status: "FINISH", signerStatus: "FINISH", signerId: "AA", url: "mock" }; },
    async getRoadmap() { return { signed: true, review: false }; },
  };
  const dependencies = {
    "server-only": {}, "node:crypto": await import("node:crypto"),
    "@/lib/credit-amortization-contract": contract, "@/lib/prisma": { default: prisma },
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      if (locked) return null;
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./evidence": evidence, "./flow": flow,
    "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
    "./draft": { prepare: async () => prepared },
    "./server": { confirmOrganization: async () => {
      if (conflict) await db.query('UPDATE "CreditoBorrador" SET "estado"=$1', ["CERRADO"]);
    } },
    "./verify": { verifyAucoPdf: async () => assert.fail("La aprobación no completa la firma") },
  };
  const service = {};
  runInNewContext(compiled, { exports: service, require(name) {
    assert.ok(name in dependencies, name); return dependencies[name];
  }, Buffer, process });
  const inspect = () => service.inspectAnalystSurname(id, actor);
  const decision = async () => ({ proof: (await inspect()).proof, confirmed: true, surname: candidate.registeredSurname });
  const approve = (body, user = actor) => service.approveAnalystSurname(id, user, body);

  await t.test("solo permite una aprobación confirmada y del mismo actor y expediente", async () => {
    await setup();
    const view = await inspect();
    assert.equal(view.available, true);
    assert.deepEqual(Object.keys(view).sort(), ["available","expiresAt","proof","readSurname","registeredSurname","suffix"]);
    assert.equal(view.readSurname, candidate.readSurname);
    assert.equal((await processRow()).state, "REVIEW");
    const body = await decision();
    for (const change of [{ confirmed: false },{ surname: candidate.readSurname },{ proof: "0".repeat(78) },
      { proof: "1000000000000." + "f".repeat(64) }]) await assert.rejects(approve({ ...body, ...change }));
    await assert.rejects(approve(body, actor + 1));
    invalid = true;
    await assert.rejects(approve(body));
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(pushes, 0);
  });

  await t.test("alerta, vencimiento, cambio de estado, intento de firma o borrador diferente impiden retomar", async () => {
    for (const change of [{ startedAt: Date.now()-86401000 }, { signature: { code: "D".repeat(10) } },
      { identityAt: Date.now() }, { fingerprint: "distinto" }, { surnameReview: { actorId: actor } }]) {
      await setup(change);
      assert.equal((await inspect()).available, false);
    }
    for (const sql of [
      'UPDATE "CreditoBorrador" SET "currentStep"=3',
      'UPDATE "AucoWebhookInbox" SET "needsReview"=true',
      'DELETE FROM "AucoWebhookInbox"',
      `UPDATE "AucoFactoryAudit" SET state='SIGN_RESERVED' WHERE revision=1`,
    ]) {
      await setup();
      const body = await decision();
      await db.exec(sql);
      assert.equal((await inspect()).available, false);
      await assert.rejects(approve(body));
      assert.equal(pushes, 0);
    }
    await setup();
    const body = await decision();
    conflict = true;
    await assert.rejects(approve(body));
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(pushes, 0);
  });

  await t.test("competencia y repetición producen un solo folio, con revisión sellada y firma aún pendiente", async () => {
    await setup();
    const body = await decision();
    const results = await Promise.allSettled([approve(body),approve(body)]);
    assert.equal(results.filter(r=>r.status==="fulfilled"&&r.value.sent===true).length, 1);
    assert.equal(pushes, 1);
    assert.equal(reads, 2);
    await assert.rejects(approve(body));
    assert.equal(pushes, 1);
    const row = await processRow();
    assert.equal(row.state, "SIGN_PENDING");
    const receipt = record.openReceipt(row);
    assert.equal(receipt.surnameReview.actorId, actor);
    assert.equal(receipt.surnameReview.sourceRevision, 3);
    assert.equal(receipt.surnameReview.digest, candidate.digest);
    assert.equal(receipt.face, initial.face);
    assert.equal(receipt.identityAt, candidate.approvedAt);
    assert.equal(receipt.signed, undefined);
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
    assert.deepEqual(audit.map(r => r.state), ["FACE_RESERVED","FACE_PENDING","REVIEW","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING"]);
    const complete = async verify => flow.transition({ row, receipt, draft: prepared, actorId: 1, action: "refresh" },
      { api, whatsapp:true, alerted: () => evidence.hasAlerts(prisma,row), verify,
        save: (...args) => evidence.writeReceipt(prisma,...args), authorize: async () => {} });
    const done = await complete(async () => Buffer.from("%PDF-verified-synthetic"));
    assert.equal(done.state, "SIGNED");
    assert.equal(reads, 3);
    assert.equal(record.openReceipt(await processRow()).surnameReview.digest, candidate.digest);
  });

  await t.test("una lectura cambiada o una respuesta perdida nunca vuelve a enviar", async () => {
    for (const interrupted of [false, true]) {
      await setup();
      const body = await decision();
      lost = interrupted; stale = !interrupted;
      assert.equal((await approve(body)).sent, false);
      assert.equal((await processRow()).state, "REVIEW");
      await assert.rejects(approve(body));
      assert.equal(pushes, interrupted ? 1 : 0);
    }
  });
});
