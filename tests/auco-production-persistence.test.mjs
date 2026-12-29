// All PostgreSQL tables, credits, documents and credentials in this file are synthetic.
// Inject the transaction adapter on every call so the application never opens Prisma.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false,
});
const { calculateFrenchAmortization } = await jiti.import("../lib/credit-amortization.ts");
const { createFinancingTermsSeal } = await jiti.import("../lib/credit-amortization-contract.ts");
const { digest, fingerprint, newGrant, matchesGrant, openReceipt, sealReceipt } =
  await jiti.import("../lib/auco/record.ts");
const { assignNewDraft, aucoPhase, isAucoAssigned, writeReceipt, hasAlerts, getAucoEvidenceForDraft,
  getAucoEvidenceForCredit, linkAucoEvidence } = await jiti.import("../lib/auco/evidence.ts");
const { verifiedAucoContract } = await jiti.import("../lib/auco/credit-close.ts");
const sql = name => readFileSync(new URL("../scripts/" + name, import.meta.url), "utf8");
const random = (n = 32) => randomBytes(n).toString("base64url");
const blob = text => {
  const bytes = Buffer.from("%PDF-1.7\n" + text);
  return { bytes: bytes.toString("base64"), sha: digest(bytes) };
};

function transaction(client) {
  return {
    async $queryRawUnsafe(query, ...values) {
      return (await client.query(query, values)).rows;
    },
  };
}

function fixture() {
  const { row, credit } = aucoFolioFixture();
  const draft = { ...row, imei: row.payload.imei };
  const financialTermsSeal = createFinancingTermsSeal({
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
    startedAt, actorId: row.usuarioId, consentAt: startedAt, fingerprint: fingerprint(draft),
    documentNumber: draft.clienteDocumento, fullName: credit.clienteNombre,
    email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, credit, initial };
}

test("AUCO conserva la reserva, protege las evidencias y vincula una única vez en PostgreSQL efímero", async t => {
  const db = new PGlite();
  const adapter = transaction(db);
  const { draft, credit, initial } = fixture();
  const insert = async (client, id) => client.query(`
    INSERT INTO "CreditoBorrador" ("id","usuarioId","vendedorId","sedeId","clienteDocumento","imei","payload")
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [id, draft.usuarioId, draft.vendedorId, draft.sedeId,
    draft.clienteDocumento, draft.imei, JSON.stringify(draft.payload)]);
  const processFor = async (id = draft.id) => (await db.query(
    'SELECT * FROM "AucoFactoryProcess" WHERE "draftId"=$1', [id])).rows[0];
  const events = async () => (await db.query(
    'SELECT "revision","state" FROM "AucoFactoryAudit" WHERE "draftId"=$1 ORDER BY "revision"', [draft.id])).rows;
  const alert = (kind, code, status, review = true) => db.query(`
    INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
    VALUES ($1,$2,$3,$4,$5,$6)`, [digest(random()), kind, digest(kind + ":" + code), status,
    kind === "veriface" ? true : null, review]);
  const old = process.env;
  try {
    await db.waitReady;
    t.mock.method(globalThis, "fetch", () => assert.fail("La prueba no debe acceder a la red"));
    process.env = {
      NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
      AUCO_PRODUCTION_ENABLED: "false", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "false",
      AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook",
      AUCO_PRODUCTION_PUBLIC_KEY: "puk_" + random(24), AUCO_PRODUCTION_PRIVATE_KEY: "prk_" + random(24),
      AUCO_PRODUCTION_SDK_PUBLIC_KEY: "puk_" + random(24), AUCO_PRODUCTION_CREATOR: "issuer@example.invalid",
      AUCO_PRODUCTION_WEBHOOK_SECRET: random(), AUCO_PRODUCTION_STORAGE_KEY: random(),
      AUCO_PRODUCTION_COMPANY_SHA256: digest("SYNTHETIC-ONLY"),
    };
    await db.exec(`
      CREATE TABLE "Credito" ("id" integer PRIMARY KEY);
      CREATE TABLE "CreditoBorrador" (
        "id" integer PRIMARY KEY, "usuarioId" integer NOT NULL, "vendedorId" integer, "sedeId" integer NOT NULL,
        "estado" text NOT NULL DEFAULT 'ABIERTO', "creditoId" integer, "clienteDocumento" text,
        "imei" text, "payload" jsonb NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz
      );
      CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
      CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
      CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
      INSERT INTO "VeriffIdentityValidation" VALUES (3);
      INSERT INTO "FirmaSeguroProcess" VALUES (3);
    `);
    await insert(db, 3);
    const install = async () => {
      await db.exec(sql("setup-auco-webhook.sql"));
      await db.exec(sql("setup-auco-factory.sql"));
    };
    await install();
    await install();
    assert.equal(await isAucoAssigned(3, adapter), false);
    await db.transaction(async tx => {
      await insert(tx, 4);
      await assignNewDraft(transaction(tx), 4);
    });
    assert.equal(await aucoPhase(4, adapter), null);
    process.env.AUCO_PRODUCTION_ENABLED = "true";
    await assert.rejects(db.transaction(async tx => {
      await insert(tx, 5);
      await assignNewDraft(transaction(tx), 5);
    }), /AUCO_DISABLED/);
    assert.equal((await db.query('SELECT 1 FROM "CreditoBorrador" WHERE "id"=5')).rows.length, 0);
    process.env.AUCO_PRODUCTION_WEBHOOKS_ENABLED = "true";
    await db.transaction(async tx => {
      await insert(tx, draft.id);
      await assignNewDraft(transaction(tx), draft.id);
    });
    assert.equal(await aucoPhase(draft.id, adapter), "READY");
    assert.equal(await isAucoAssigned(3, adapter), false);
    assert.equal(await isAucoAssigned(4, adapter), false);
    await assert.rejects(assignNewDraft(adapter, draft.id));
    assert.equal(await getAucoEvidenceForDraft(3, adapter), null);
    assert.equal((await getAucoEvidenceForDraft(draft.id, adapter)).signed, false);

    const ready = await processFor();
    const races = await Promise.allSettled(Array.from({length: 2}, () =>
      writeReceipt(adapter, ready, "FACE_RESERVED", initial)));
    assert.equal(races.filter(r => r.status === "fulfilled").length, 1);
    assert.match(races.find(r => r.status === "rejected").reason.message, /AUCO_CONFLICT/);
    const reserved = await processFor();
    assert.equal(reserved.revision, 1);
    assert.deepEqual(await events(), [{ revision: 1, state: "FACE_RESERVED" }]);
    assert.deepEqual(openReceipt(reserved), initial);
    assert.notEqual(sealReceipt(reserved, initial), reserved.sealed);
    for (const sample of [initial.documentNumber, initial.fullName, initial.email, initial.phone]) {
      assert.equal(Buffer.from(reserved.sealed, "base64").includes(Buffer.from(sample)), false);
    }
    const box = Buffer.from(reserved.sealed, "base64");
    box[box.length - 1] ^= 1;
    for (const tamper of [{ sealed: box.toString("base64") }, { revision: 2 }, { state: "FACE_PENDING" },
      { draftId: 4 }, { processUuid: randomUUID() }, { sealed: null }, { faceHash: digest("fake") }]) {
      assert.throws(() => openReceipt({ ...reserved, ...tamper }));
    }
    const originalKey = process.env.AUCO_PRODUCTION_STORAGE_KEY;
    process.env.AUCO_PRODUCTION_STORAGE_KEY = random();
    assert.throws(() => openReceipt(reserved));
    process.env.AUCO_PRODUCTION_STORAGE_KEY = process.env.AUCO_PRODUCTION_WEBHOOK_SECRET;
    assert.throws(() => openReceipt(reserved), /AUCO_KEY/);
    process.env.AUCO_PRODUCTION_STORAGE_KEY = originalKey;

    const { token, grant } = newGrant(300000, Date.now()+600000);
    const mobile = newGrant(600000, Date.now()+3600000);
    const pending = { ...initial, face: "TESTFACE00000001", ticket: grant };
    const first = await writeReceipt(adapter, reserved, "FACE_PENDING", pending);
    assert.ok(matchesGrant(token, openReceipt(first).ticket));
    assert.equal(matchesGrant(mobile.token, grant), false);
    assert.equal(matchesGrant(token, { ...grant, expires: Date.now()-1 }), false);
    assert.equal(first.ticketHash, digest(token));
    assert.equal(first.faceHash, digest("veriface:"+pending.face));
    assert.throws(() => openReceipt({ ...first, ticketHash: null }), /AUCO_INTEGRITY/);
    await assert.rejects(writeReceipt(adapter, first, "FACE_PENDING", { ...pending, mobile: mobile.grant }));
    assert.equal((await processFor()).revision, first.revision);
    const approved = { ...initial, face: pending.face, identityAt: initial.startedAt+1000, mobile: mobile.grant };
    const approvedRow = await writeReceipt(adapter, first, "FACE_APPROVED", approved);
    assert.equal(approvedRow.ticketHash, null);
    assert.equal(approvedRow.mobileHash, digest(mobile.token));
    assert.throws(() => openReceipt({ ...approvedRow, mobileHash: null }), /AUCO_INTEGRITY/);
    const prepared = { ...approved, original: { ...blob("ORIGINAL"), folio: credit.folio, name: "test.pdf" } };
    const forSign = await writeReceipt(adapter, approvedRow, "SIGN_RESERVED", prepared);
    const signing = { ...prepared, signature: { code:"TESTDOC001", signerId:"TS" } };
    const sign = await writeReceipt(adapter, forSign, "SIGN_PENDING", signing);
    assert.equal(sign.docHash, digest("document:"+signing.signature.code));
    assert.throws(() => openReceipt({ ...sign, docHash: digest("OTHER") }), /AUCO_INTEGRITY/);
    const complete = { ...signing, signed:{ ...blob("SIGNED"), at: initial.startedAt+2000 } };
    delete complete.mobile;
    const signed = await writeReceipt(adapter, sign, "SIGNED", complete);
    assert.equal(signed.completedAt.getTime(), complete.signed.at);
    assert.equal(signed.revision, 6);
    await assert.rejects(writeReceipt(adapter, signed, "REVIEW", initial), /AUCO_CONFLICT/);
    assert.deepEqual((await events()).map(e => e.state), [
      "FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING","SIGNED",
    ]);
    await install();
    assert.equal((await processFor()).sealed, signed.sealed);
    assert.equal(await hasAlerts(adapter, signed), false);
    await alert("document", "OTHER00001", "REJECTED");
    await alert("veriface", pending.face, "APPROVED", false);
    assert.equal(await hasAlerts(adapter, signed), false);
    await t.test("la nueva captura conserva el aviso manual antiguo sin reutilizarlo y bloquea avisos adversos tardíos", async () => {
      const retiredFace = "OLDFACE000000001";
      const previousFaceHash = digest("veriface:" + retiredFace);
      const manualKey = digest("finser.auco.manual-face.v1:" + previousFaceHash);
      const restart = { manualMismatch: { digest: digest("synthetic-provider-proof") },
        actorId: 42, at: initial.startedAt, previousFaceHash, previousReference: randomUUID(),
        previousRevision: 3, previousSealed: reserved.sealed };
      const insertRetired = (key, status, finished, needsReview) => db.query(`
        INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
        VALUES ($1,'veriface',$2,$3,$4,$5)`, [key, previousFaceHash, status, finished, needsReview]);
      assert.equal(await hasAlerts(adapter, signed, restart), false);
      await insertRetired(manualKey, "VALIDATED", true, true);
      assert.equal(await hasAlerts(adapter, signed, restart), false);
      for (const change of [
        { previousFaceHash: signed.faceHash }, { previousRevision: 4 }, { manualMismatch: { digest: "wrong" } },
        { expiredRenewal: { reason: "UNUSED" } }, { technicalBlockKey: manualKey }, { ocrManualKey: manualKey },
      ]) assert.equal(await hasAlerts(adapter, signed, { ...restart, ...change }), true);
      for (const [status, finished, needsReview] of [
        ["INVALIDATED", true, true], ["VALIDATED", false, true], ["VALIDATED", true, true], ["APPROVED", true, false],
      ]) {
        const eventKey = digest(random());
        await insertRetired(eventKey, status, finished, needsReview);
        assert.equal(await hasAlerts(adapter, signed, restart), true, status);
        await db.query('DELETE FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [eventKey]);
      }
      await db.query('DELETE FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [manualKey]);
      await insertRetired(manualKey, "VALIDATED", true, false);
      assert.equal(await hasAlerts(adapter, signed, restart), true);
      await db.query('DELETE FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [manualKey]);
    });
    const check = () => getAucoEvidenceForDraft(draft.id, adapter);
    const evidence = await check();
    assert.equal(evidence.signed, true);
    const expected = { draftId:draft.id, creditId:null, document:initial.documentNumber, imei:draft.imei };
    assert.equal(verifiedAucoContract(evidence, expected).signedHash, complete.signed.sha);
    assert.equal(verifiedAucoContract(evidence, { ...expected, imei: "000000000000001" }), null);
    const link = (client, creditId = 700, revision = signed.revision, uuid = signed.processUuid) =>
      linkAucoEvidence(transaction(client),draft.id,creditId,uuid,revision);
    for (const [kind, code, status] of [
      ["veriface",pending.face,"INVALIDATED"],["document",signing.signature.code,"REJECTED"],
    ]) {
      await alert(kind, code, status);
      assert.equal(await hasAlerts(adapter, signed), true);
      assert.equal((await check()).signed, false);
      assert.equal(await db.transaction(tx => link(tx)), false);
      await db.query('DELETE FROM "AucoWebhookInbox" WHERE "processHash"=$1 AND "needsReview"', [digest(kind+":"+code)]);
    }
    for (const table of ["VeriffIdentityValidation","FirmaSeguroProcess","FirmaSeguroDraftDispatch"]) {
      await db.query('INSERT INTO "' + table + '" VALUES ($1)', [draft.id]);
      assert.equal((await check()).signed, false);
      await db.query('DELETE FROM "' + table + '" WHERE "draftId"=$1', [draft.id]);
    }
    const changePayload = payload => db.query('UPDATE "CreditoBorrador" SET "payload"=$1::jsonb WHERE "id"=$2',
      [JSON.stringify(payload),draft.id]);
    await changePayload({ ...draft.payload, cuotaInicial: draft.payload.cuotaInicial+1 });
    assert.equal((await check()).signed, false);
    const delivery = { ...draft.payload, wizardStep:5, fotoEntregaDataUrl:"X".repeat(1_000_000),
      contratoCedulaFrenteDataUrl:"foto", fotoRemisionCapturedAt:"fecha" };
    await changePayload(delivery);
    let projectedDraft;
    const observingAdapter = {
      async $queryRawUnsafe(query, ...values) {
        const rows = await adapter.$queryRawUnsafe(query, ...values);
        if (query.includes('FROM public."CreditoBorrador"')) projectedDraft = rows[0];
        return rows;
      },
    };
    assert.equal((await getAucoEvidenceForDraft(draft.id, observingAdapter)).signed, true);
    assert.equal(projectedDraft.payload.fotoEntregaDataUrl, undefined);
    assert.equal(projectedDraft.payload.contratoCedulaFrenteDataUrl, undefined);
    assert.equal(projectedDraft.payload.fotoRemisionCapturedAt, undefined);
    assert.equal(fingerprint(projectedDraft), fingerprint({ ...draft, payload: delivery }));
    for (const legacy of [["fotoEntregaDataUrl"], "anterior", null]) {
      await changePayload(legacy);
      assert.equal((await getAucoEvidenceForDraft(draft.id, observingAdapter)).signed, false);
      assert.deepEqual(projectedDraft.payload, legacy);
    }
    await changePayload({ ...draft.payload, wizardStep:5, fotoEntregaDataUrl:"synthetic" });
    await db.query('UPDATE "AucoFactoryProcess" SET "sealed"=$1 WHERE "draftId"=$2',[reserved.sealed,draft.id]);
    await assert.rejects(check());
    await db.query('UPDATE "AucoFactoryProcess" SET "sealed"=$1 WHERE "draftId"=$2',[signed.sealed,draft.id]);
    assert.equal(await db.transaction(tx => link(tx,700,signed.revision-1)), false);
    assert.equal(await db.transaction(tx => link(tx,700,signed.revision,randomUUID())), false);
    await assert.rejects(db.transaction(async tx => {
      await tx.exec('INSERT INTO "Credito" VALUES (700)');
      assert.equal(await link(tx), true);
      throw Error("ROLLBACK_TEST");
    }), /ROLLBACK_TEST/);
    assert.equal((await processFor()).creditoId, null);
    assert.equal(await getAucoEvidenceForCredit(700,adapter), null);
    await db.transaction(async tx => {
      await tx.exec('INSERT INTO "Credito" VALUES (700)');
      assert.equal(await link(tx), true);
      await tx.query('UPDATE "CreditoBorrador" SET "creditoId"=700, "estado"=$1 WHERE "id"=$2',["CERRADO",draft.id]);
    });
    assert.equal(await db.transaction(tx => link(tx,701)), false);
    assert.equal((await processFor()).creditoId, 700);
    assert.equal((await getAucoEvidenceForCredit(700,adapter)).signed, true);
    await alert("document",signing.signature.code,"BLOCKED");
    assert.equal((await getAucoEvidenceForCredit(700,adapter)).signed, false);
    assert.equal(await getAucoEvidenceForCredit(701,adapter), null);
  } finally {
    process.env = old;
    await db.close();
  }
});
