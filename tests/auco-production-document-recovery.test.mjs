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
const source = readFileSync(new URL("../lib/auco/document-recovery.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;

function fixture() {
  const { row, credit } = aucoFolioFixture();
  row.payload.dataCreditoAssessmentId = "11456912-d05f-45b2-830c-1bce7202df39";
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

test("conciliación del mismo folio en revisión con PostgreSQL efímero y AUCO simulado", async t => {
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
      "imei" text, "payload" jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz
      );
  `);
  for (const file of ["setup-auco-webhook.sql","setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const sqlClient = client => ({ async $queryRawUnsafe(sql, ...values) { return (await client.query(sql, values)).rows; } });
  const prisma = { ...sqlClient(db), $transaction: callback => db.transaction(tx => callback(sqlClient(tx))) };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const { initial, draft, credit } = fixture();
  const id = draft.id;
  const dependencies = {
    "server-only": {}, "node:util": await import("node:util"),
    "@/lib/credit-amortization-contract": contract, "@/lib/prisma": { default: prisma },
    "./flow": flow, "./record": record, "./evidence": evidence,
  };
  const api = {};
  runInNewContext(compiled, {
    exports: api, Buffer, Date,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
  });
  const originalBytes = Buffer.from("%PDF-six-page-original");
  const signedBytes = Buffer.from("%PDF-six-page-signed-certificate");
  const original = { bytes: originalBytes.toString("base64"), sha: record.digest(originalBytes),
    folio: credit.folio, name: "test.pdf" };
  const signature = { code: "D".repeat(10), signerId: "AA" };
  const identityAt = initial.startedAt + 1000;
  const calls = [];
  const forbidden = () => { calls.push("forbidden"); assert.fail("Nunca se permite alta, envío ni escritura ordinaria"); };
  const prepared = {
    fingerprint: initial.fingerprint, snapshot: initial.snapshot, render: forbidden,
    signer: { phone: initial.phone, identification: initial.documentNumber, name: initial.fullName, email: initial.email },
  };
  const ports = {
    whatsapp: true, save: forbidden, authorize: forbidden, alerted: row => evidence.hasAlerts(prisma, row),
    finishConfirmed: async row => row.docHash === record.digest("document:" + signature.code),
    api: {
      createFace: forbidden, uploadDocument: forbidden, inspectSurname: forbidden,
      async getDocument(input) {
        calls.push("document");
        assert.equal(input.signerId, signature.signerId);
        assert.equal(input.code, signature.code);
        assert.equal(input.originalSha256, original.sha);
        assert.equal(input.channel, "whatsapp");
        assert.equal(input.phone, initial.phone);
        return { status: "FINISH", signerStatus: "FINISH", signerId: signature.signerId, url: "https://documents.auco.ai/mock" };
      },
      async getRoadmap(input) {
        calls.push("roadmap");
        assert.equal(input.signerId, signature.signerId);
        assert.equal(input.code, signature.code);
        assert.equal(input.identityAt, identityAt);
        return { signed: true, review: false, priorRejection: true,
          rejectedAt: identityAt + 100, readAt: identityAt + 200, signedAt: identityAt + 300 };
      },
      async getFace(input) {
        calls.push("face");
        assert.equal(input.code, initial.face);
        return { status: "APPROVED", approvedAt: identityAt };
      },
    },
    async verify(url, source, code, policy, signer) {
      calls.push("pdf");
      assert.equal(url, "https://documents.auco.ai/mock");
      assert.deepEqual(source, originalBytes);
      assert.equal(code, signature.code);
      assert.equal(policy, "six-photo-v2");
      assert.deepEqual(signer, prepared.signer);
      return signedBytes;
    },
  };

  async function setup(change = {}, hold = "REVIEW") {
    calls.length = 0;
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","estado","currentStep","clienteDocumento","imei","payload")
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    let row = await processRow();
    for (const phase of ["FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING",hold]) {
      row = await evidence.writeReceipt(prisma, row, phase, { ...initial, original, signature, identityAt, ...change });
    }
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'APPROVED',true,false), ($3,'document',$4,'FINISH',NULL,false)`,
    [record.digest("face"),row.faceHash,record.digest("doc"),row.docHash || record.digest("invalido")]);
    return row;
  }
  const run = (row, overrides = {}, receipt = record.openReceipt(row), source = prepared) =>
    api.recoverSignedDocument(row, receipt, source, { ...ports, ...overrides });
  const assertNoWrite = async row => {
    assert.deepEqual(await processRow(), row);
    assert.equal((await db.query('SELECT * FROM "AucoFactoryAudit"')).rows.length, row.revision);
    assert.equal(calls.includes("forbidden"), false);
  };

  await t.test("el folio terminado pasa directamente a SIGNED una sola vez y conserva la trazabilidad", async () => {
    const row = await setup();
    const result = await run(row, { recheckedBy: 27 });
    assert.equal(result?.state, "SIGNED");
    assert.equal(result.signed, true);
    assert.equal(result.revision, row.revision + 1);
    assert.equal(await run(row), null);
    assert.deepEqual(calls, ["document","roadmap","face","pdf"]);
    const stored = await processRow();
    const receipt = record.openReceipt(stored);
    assert.equal(stored.state, "SIGNED");
    assert.equal(stored.completedAt.getTime(), receipt.signed.at);
    assert.equal(stored.docHash, row.docHash);
    assert.equal(stored.faceHash, row.faceHash);
    assert.deepEqual(receipt.original, original);
    assert.deepEqual(receipt.signature, signature);
    assert.equal(receipt.recheckedBy, 27);
    assert.equal(receipt.actorId, initial.actorId);
    assert.equal(receipt.signed.sha, record.digest(signedBytes));
    assert.equal(receipt.priorRejection, true);
    assert.deepEqual(receipt.signatureTimeline, {
      rejectedAt: identityAt + 100, readAt: identityAt + 200, signedAt: identityAt + 300,
    });
    assert.equal(receipt.identityAt, identityAt);
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision DESC LIMIT 3')).rows;
    assert.deepEqual(audit.map(a => a.state), ["SIGNED","REVIEW","SIGN_PENDING"]);
  });

  await t.test("un bloqueo de firma exige analista, cierre confirmado, historial limpio y PDF íntegro", async () => {
    const actor = {recheckedBy:27};
    for (const change of [
      `DELETE FROM "AucoWebhookInbox" WHERE status='FINISH'`,
      `UPDATE "AucoWebhookInbox" SET "needsReview"=true WHERE status='APPROVED'`,
      `UPDATE "AucoWebhookInbox" SET "needsReview"=true WHERE status='FINISH'`,
    ]) {
      const row = await setup({}, "BLOCKED");
      await db.exec(change);
      assert.equal(await run(row, actor), null);
      await assertNoWrite(row);
      assert.deepEqual(calls, []);
    }
    const row = await setup({}, "BLOCKED");
    assert.equal(await run(row), null);
    assert.deepEqual(calls, []);
    assert.equal(await run(row, { ...actor, verify: async () => null }), null);
    await assertNoWrite(row);
    calls.length=0;
    assert.equal((await run(row, actor))?.state,"SIGNED");
    assert.deepEqual(calls, ["document","roadmap","face","pdf"]);
    const saved=await processRow();
    assert.equal(record.openReceipt(saved).recheckedBy,27);
    assert.equal(saved.docHash,row.docHash);
  });

  await t.test("no puede suplir una aprobación, una firma pendiente ni una validación de integridad", async () => {
    const row = await setup();
    const doc = await ports.api.getDocument({ ...signature, channel: "whatsapp", phone: initial.phone, originalSha256: original.sha });
    for (const override of [
      { whatsapp: false }, { verify: async () => null }, { finishConfirmed: async () => false },
      { api: { ...ports.api, getDocument: async () => ({ ...doc, signerStatus: "PENDING" }) } },
      { api: { ...ports.api, getDocument: async () => ({ ...doc, signerId: "BB" }) } },
      { api: { ...ports.api, getDocument: async () => ({ ...doc, status: "REJECTED" }) } },
      { api: { ...ports.api, getDocument: async () => { throw Error("AUCO_MISMATCH"); } } },
      { api: { ...ports.api, getFace: async () => ({ status: "APPROVED", approvedAt: identityAt + 1 }) } },
      { api: { ...ports.api, getRoadmap: async () => ({ signed: true, review: true }) } },
      { api: { ...ports.api, getRoadmap: async () => ({ signed: false, review: false }) } },
    ]) assert.equal(await run(row, override), null);
    await assertNoWrite(row);
    const timedOut = { ...ports.api, getDocument: async () => { throw Error("AUCO_TIMEOUT"); } };
    await assert.rejects(run(row, { api: timedOut }), /AUCO_TIMEOUT/);
    await assertNoWrite(row);
  });

  await t.test("exige la prueba original de DataCrédito cuando fue necesaria para autorizar la firma", async () => {
    const proof = record.digest("original");
    const row = await setup({ surnameReview: { method: "DATACREDITO", originalProof: proof, digest: record.digest("ocr"),
      approvedAt: identityAt, reviewedAt: identityAt + 100, sourceRevision: 3,
      registeredSurname: "DE PRUEBA", readSurname: "DE PRUEBO" } });
    assert.equal(await run(row), null);
    assert.equal(await run(row, { originalIdentity: async () => record.digest("otra") }), null);
    await assertNoWrite(row);
    const status = await run(row, {
      originalIdentity: async () => proof,
      api: { ...ports.api, getRoadmap: async () => ({ signed: true, review: false }) },
    });
    assert.equal(status?.state, "SIGNED");
    const receipt = record.openReceipt(await processRow());
    assert.equal(receipt.recheckedBy, undefined);
    assert.equal(receipt.priorRejection, undefined);
    assert.equal(receipt.surnameReview.originalProof, proof);
  });

  await t.test("solo admite la revisión posterior a una firma pendiente con ambos avisos válidos", async () => {
    for (const query of [
      'DELETE FROM "AucoWebhookInbox" WHERE kind=\'veriface\'',
      'DELETE FROM "AucoWebhookInbox" WHERE kind=\'document\'',
      'UPDATE "AucoWebhookInbox" SET "needsReview"=true',
      'UPDATE "CreditoBorrador" SET "estado"=\'CERRADO\'',
      'UPDATE "CreditoBorrador" SET "expiresAt"=now()',
      'UPDATE "CreditoBorrador" SET "imei"=\'otro\'',
      'UPDATE "AucoFactoryAudit" SET "state"=\'SIGN_RESERVED\' WHERE "revision"=5',
    ]) {
      const row = await setup();
      await db.exec(query);
      assert.equal(await run(row), null);
      assert.deepEqual(calls, []);
      await assertNoWrite(row);
    }
    for (const change of [
      { original: { ...original, sha: record.digest("otro") } }, { original: undefined },
      { channel: "web" }, { identityAt: undefined }, { signature: { ...signature, signerId: "" } },
      { startedAt: Date.now() - 86400001 }, { contactAuthorizedAt: undefined },
    ]) {
      const row = await setup(change);
      assert.equal(await run(row), null);
      assert.deepEqual(calls, []);
      await assertNoWrite(row);
    }
    const row = await setup();
    assert.equal(await run(row, {}, { ...record.openReceipt(row), signed: {} }), null);
    assert.equal(await run(row, {}, { ...record.openReceipt(row), phone: "+573000000001" }), null);
    assert.equal(await run(row, {}, undefined, { ...prepared, fingerprint: record.digest("otro") }), null);
    assert.deepEqual(calls, []);
    await assertNoWrite(row);
  });

  await t.test("una alerta tardía o cambio concurrente impide confirmar incluso con PDF verificado", async () => {
    for (const query of [
      'UPDATE "CreditoBorrador" SET "estado"=\'CERRADO\'',
      'UPDATE "CreditoBorrador" SET "imei"=\'otro\'',
      'UPDATE "AucoFactoryProcess" SET "updatedAt"=clock_timestamp()',
      'UPDATE "AucoWebhookInbox" SET "needsReview"=true',
      'DELETE FROM "AucoWebhookInbox" WHERE kind=\'document\'',
    ]) {
      const row = await setup();
      const result = await run(row, {
        alerted: async () => false,
        verify: async () => { await db.exec(query); return signedBytes; },
      });
      assert.equal(result, null);
      assert.deepEqual(calls, ["document","roadmap","face"]);
      await assertNoWrite(await processRow());
    }
  });

  await t.test("una cancelación reservada o una firma del folio anterior deja el reemplazo en revisión", async () => {
    const sourceDocHash = record.digest("documento anterior");
    const folioRedirect = {
      status: "CANCELLED", actorId: 27, at: initial.startedAt - 1500, cancelledAt: initial.startedAt - 1000,
      phone: initial.phone, reference: "12345678-aaaa-42cd-b001-123456789abc",
      sourceDocHash, sourceFaceHash: record.digest("validación anterior"), sourceRevision: 5, sourceSealed: "sintético",
    };
    const addFinish = () => db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'document',$2,'FINISH',NULL,false)`, [record.digest("firma del folio anterior"), sourceDocHash]);

    const reserved = await setup({ folioRedirect: { ...folioRedirect, status: "RESERVED", cancelledAt: undefined } });
    assert.equal(await run(reserved), null);
    assert.deepEqual(calls, []);
    await assertNoWrite(reserved);

    const alreadyFinished = await setup({ folioRedirect });
    await addFinish();
    assert.equal(await run(alreadyFinished), null);
    assert.deepEqual(calls, []);
    await assertNoWrite(alreadyFinished);

    const lateFinish = await setup({ folioRedirect });
    const result = await run(lateFinish, {
      alerted: async () => false,
      verify: async (...args) => {
        const verified = await ports.verify(...args);
        await addFinish();
        return verified;
      },
    });
    assert.equal(result, null);
    assert.deepEqual(calls, ["document", "roadmap", "face", "pdf"]);
    await assertNoWrite(lateFinish);

    const cleanReplacement = await setup({ folioRedirect });
    assert.equal((await run(cleanReplacement))?.state, "SIGNED");
    assert.deepEqual(record.openReceipt(await processRow()).folioRedirect, folioRedirect);
  });

  await t.test("la carrera entre dos conciliaciones no duplica ni el cierre ni la auditoría", async () => {
    const row = await setup();
    const results = await Promise.all([run(row), run(row)]);
    assert.equal(results.filter(r => r?.signed).length, 1);
    assert.equal((await processRow()).revision, row.revision + 1);
    assert.equal((await db.query('SELECT * FROM "AucoFactoryAudit" WHERE state=\'SIGNED\'')).rows.length, 1);
    assert.equal(calls.includes("forbidden"), false);
  });
});
