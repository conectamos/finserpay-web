import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const record = await load("auco/record");
const evidence = await load("auco/evidence");
const contract = await load("credit-amortization-contract");
const { calculateFrenchAmortization } = await load("credit-amortization");

const keys = { creator: "owner@demo.local", company: "company-fixture", whatsapp: true };
const reference = "12345678-aaaa-42cd-b001-123456789abc";
const previousPhone = "+573000000019";
const newPhone = "3100000017";
const actor = 72;
const folioCode = "D".repeat(10);
const oldFace = "B".repeat(16);
const newFace = "C".repeat(16);
const originalPdf = Buffer.from("%PDF-synthetic-folio-redirect");

function compileService(dependencies) {
  const file = new URL("../lib/auco/folio-redirect.ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Buffer, Error, process,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), "Dependencia inesperada " + name);
      return dependencies[name];
    },
  }, { filename: fileURLToPath(file) });
  return exports;
}

function draftFixture() {
  const { row, credit } = aucoFolioFixture();
  const draft = { ...row, imei: row.payload.imei };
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
  const startedAt = Date.now() - 60_000;
  const receipt = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel: "whatsapp",
    fingerprint: record.fingerprint(draft), face: oldFace, documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: row.payload.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
    destination: { phone: previousPhone, reference, changes: [] }, identityAt: startedAt + 2000,
    original: { folio: credit.folio, name: "folio.pdf", sha: record.digest(originalPdf), bytes: originalPdf.toString("base64") },
    signature: { code: folioCode, signerId: "01" },
  };
  const prepared = {
    fingerprint: receipt.fingerprint, snapshot: receipt.snapshot,
    signer: { phone: receipt.phone, identification: receipt.documentNumber, name: receipt.fullName, email: receipt.email },
    render: async () => assert.fail("El cambio debe conservar los bytes del folio original"),
  };
  return { draft, receipt, prepared };
}

test("el cambio de WhatsApp de un folio AUCO pendiente conserva la solicitud, el documento y su auditoría", async t => {
  const originalKey = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = crypto.randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (originalKey === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = originalKey;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("La prueba no realiza tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, estado text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      imei text, payload jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz,
      "closedAt" timestamptz, "closedReason" text, "withdrawalRequestedAt" timestamptz
      );
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
  `);
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const transactionQueries = [];
  const prisma = {
    async $queryRawUnsafe(sql, ...values) { return (await db.query(sql, values)).rows; },
    $transaction: run => db.transaction(tx => run({
      async $queryRawUnsafe(sql, ...values) {
        transactionQueries.push({ sql, values });
        return (await tx.query(sql, values)).rows;
      },
    })),
  };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const current = async () => record.openReceipt(await processRow());
  const { draft, receipt, prepared } = draftFixture();
  const { id } = draft;
  const calls = [];
  const readbacks = [];
  let locked = false, beforeReserve, duringCancel, cancellationConfirmed, newInvitation;
  let preflightConflict, documentResult, signatureTrail;
  async function setup(used = 0, change = {}) {
    calls.length = 0;
    readbacks.length = 0;
    transactionQueries.length = 0;
    beforeReserve = undefined;
    duringCancel = undefined;
    cancellationConfirmed = true;
    newInvitation = true;
    preflightConflict = false;
    documentResult = { status: "CREATED", signerStatus: "PENDING", signerId: receipt.signature.signerId };
    signatureTrail = { signed: false, review: false, priorRejection: false };
    assert.equal(locked, false);
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId",estado,"currentStep","clienteDocumento",imei,payload)
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id, draft.usuarioId, draft.sedeId, draft.clienteDocumento, draft.imei, draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    let row = await processRow();
    for (let index = 0; index < used; index++) {
      const capture = { ...receipt, face: undefined, original: undefined, signature: undefined, identityAt: undefined };
      row = await evidence.writeReceipt(prisma, row, "FACE_RESERVED", capture);
      row = await evidence.writeReceipt(prisma, row, "FACE_PENDING",
        { ...capture, face: index === used - 1 ? receipt.face : "Q".repeat(16) });
    }
    return evidence.writeReceipt(prisma, row, "SIGN_PENDING", { ...receipt, ...change });
  }
  const finish = docHash => db.query(`INSERT INTO "AucoWebhookInbox"
    ("eventKey","kind","processHash","status","finished","needsReview")
    VALUES ($1,'document',$2,'FINISH',NULL,false)`, [record.digest("test-finish:" + docHash), docHash]);
  const provider = {
    async inspectUnsignedCancellationTarget(input) {
      assert.equal(input.code, folioCode);
      assert.equal(input.originalSha256, receipt.original.sha);
      assert.equal(input.signerId, receipt.signature.signerId);
      assert.equal(input.phone, previousPhone);
      return documentResult.status !== "FINISH";
    },
    async cancelUnsignedDocument(input) {
      assert.equal(input.code, folioCode);
      assert.equal(locked, true);
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal((await current()).folioRedirect.status, "RESERVED");
      if (preflightConflict) throw Error("AUCO_CANCEL_CONFLICT");
      calls.push("cancelar");
      await duringCancel?.();
      return cancellationConfirmed;
    },
    async getDocument(input) {
      readbacks.push("folio");
      assert.equal(input.code, folioCode);
      assert.equal(input.signerId, receipt.signature.signerId);
      assert.equal(input.originalSha256, receipt.original.sha);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      assert.equal(input.reference, reference);
      assert.equal(input.phone, previousPhone);
      assert.equal(input.email, receipt.email);
      assert.equal(input.channel, "whatsapp");
      return documentResult;
    },
    async getRoadmap(input) {
      readbacks.push("historial");
      assert.equal(input.code, folioCode);
      assert.equal(input.signerId, receipt.signature.signerId);
      assert.equal(input.identityAt, receipt.identityAt);
      assert.equal(input.phone, previousPhone);
      assert.equal(input.channel, "whatsapp");
      return signatureTrail;
    },
    async confirmCancellation(input, at) {
      assert.equal(input.code, folioCode);
      assert.equal(input.phone, previousPhone);
      assert.equal(at, (await current()).folioRedirect.at);
      return cancellationConfirmed;
    },
    async createFace(input) {
      calls.push("validar");
      assert.equal(locked, true);
      const row = await processRow();
      assert.equal(row.state, "FACE_RESERVED");
      assert.equal(row.docHash, null);
      const reserved = record.openReceipt(row);
      assert.equal(reserved.folioRedirect.status, "CANCELLED");
      assert.equal(reserved.destination.reference, input.reference);
      assert.notEqual(input.reference, reference);
      assert.equal(input.phone, "+57" + newPhone);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      if (!newInvitation) throw Error("Resultado de validación incierto");
      return { code: newFace };
    },
  };
  const service = compileService({
    "server-only": {}, "node:crypto": crypto, "@/lib/prisma": { default: prisma },
    "@/lib/credit-amortization-contract": contract,
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async requestedId => {
      assert.equal(requestedId, id);
      if (locked) return null;
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./evidence": evidence, "./client": { createAucoCreditClient: () => provider },
    "./config": { productionAucoEnabled: () => true, productionKeys: () => keys },
    "./draft": { prepare: async requestedId => { assert.equal(requestedId, id); return prepared; } },
    "./folio": { signatureLayout: async (bytes, signer) => {
      assert.deepEqual(bytes, originalPdf);
      assert.equal(signer, receipt.fullName);
      return { pages: 6, position: [] };
    } },
    "./server": { confirmOrganization: async () => beforeReserve?.() },
  });
  const inspect = () => service.inspectAucoFolioRedirect(id, actor);
  const send = (proof, analyst = actor) => service.redirectAucoFolio(id, analyst, proof, newPhone);

  await t.test("el correo de firma autorizado no permite cancelar y cambiar el WhatsApp del folio", async () => {
    const original = await setup(0, { signatureDelivery: { channel: "email" } });
    const offer = await inspect();
    assert.equal(offer.available, false);
    assert.match(offer.reason, /correo electrónico registrado/);
    await assert.rejects(send(`${Date.now()+60000}.${"a".repeat(64)}`));
    assert.equal(calls.length, 0);
    assert.deepEqual(await processRow(), original);
  });

  async function assertRestoredSignature(original) {
    const row = await processRow();
    assert.equal(row.state, "SIGN_PENDING");
    assert.equal(row.revision, original.revision + 2);
    assert.equal(row.processUuid, original.processUuid);
    assert.equal(row.docHash, original.docHash);
    assert.equal(row.faceHash, original.faceHash);
    assert.equal(row.completedAt, null);
    assert.deepEqual(record.openReceipt(row), receipt);
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
    assert.deepEqual(audit.map(entry => entry.state), ["SIGN_PENDING", "REVIEW", "SIGN_PENDING"]);
  }

  await t.test("solo una confirmación simultánea cancela el folio y pide otra validación", async () => {
    const original = await setup();
    const offer = await inspect();
    assert.equal(offer.available, true);
    assert.equal(offer.suffix, previousPhone.slice(-4));
    assert.deepEqual(Object.keys(offer).sort(), ["available", "proof", "suffix"]);
    await assert.rejects(send(offer.proof, actor + 1), error => error.status === 409);
    assert.deepEqual(calls, []);

    const outcomes = await Promise.allSettled([send(offer.proof), send(offer.proof)]);
    assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
    assert.equal(outcomes.find(outcome => outcome.status === "fulfilled").value.state, "FACE_PENDING");
    assert.equal(outcomes.find(outcome => outcome.status === "rejected").reason.status, 409);
    assert.deepEqual(calls, ["cancelar", "validar"]);

    const row = await processRow();
    const redirected = record.openReceipt(row);
    assert.equal(row.processUuid, original.processUuid);
    assert.equal(row.draftId, id);
    assert.equal(row.state, "FACE_PENDING");
    assert.equal(row.docHash, null);
    assert.equal(row.faceHash, record.digest("veriface:" + newFace));
    assert.equal(row.creditoId, null);
    assert.equal(redirected.identityAt, undefined);
    assert.equal(redirected.signature, undefined);
    assert.equal(redirected.destination.changes[0].previousPhone, previousPhone);
    assert.equal(redirected.snapshot.financialTermsSeal.checksum, receipt.snapshot.financialTermsSeal.checksum);
    const { originalRow, source } = service.restoreFolioRedirectSource(row, redirected);
    assert.equal(originalRow.docHash, original.docHash);
    assert.equal(originalRow.sealed, original.sealed);
    assert.deepEqual(source, receipt);

    const restored = await service.renderRedirectedFolio(row, redirected, prepared);
    assert.deepEqual(restored.bytes, originalPdf);
    assert.equal(restored.fileName, receipt.original.name);
    assert.equal(restored.sha256, receipt.original.sha);
    assert.equal(restored.folio, receipt.original.folio);
    assert.equal(restored.pages, 6);
    assert.equal(await service.verifyPriorFolioCancellation(row, redirected, provider), true);
    cancellationConfirmed = false;
    assert.equal(await service.verifyPriorFolioCancellation(row, redirected, provider), false);

    const [unmodifiedDraft] = (await db.query('SELECT estado,"currentStep","creditoId",payload FROM "CreditoBorrador"')).rows;
    assert.deepEqual(unmodifiedDraft, { estado: "ABIERTO", currentStep: 4, creditoId: null, payload: draft.payload });
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
    assert.deepEqual(audit.map(entry => entry.state), ["SIGN_PENDING", "REVIEW", "FACE_RESERVED", "FACE_PENDING"]);
    assert.equal((await inspect()).available, false);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.deepEqual(calls, ["cancelar", "validar"]);
  });

  await t.test("agotadas las dos reservas, nunca se cancela el folio pendiente ni se solicita otra validación", async () => {
    const exhausted = await setup(2);
    const offer = await inspect();
    assert.equal(offer.available, false);
    assert.equal(offer.reason, evidence.aucoFaceLimitMessage);
    assert.equal(offer.proof, undefined);
    await assert.rejects(send(String(Date.now()+60_000)+"."+"a".repeat(64)), error => error.status === 409);
    assert.deepEqual(calls, []);
    assert.deepEqual(await processRow(), exhausted);

    const original = await setup(1);
    const pending = await inspect();
    assert.equal(pending.available, true);
    beforeReserve = () => db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)',
      [id, original.revision+100, "FACE_RESERVED"]);
    await assert.rejects(send(pending.proof), error => error.status === 409);
    assert.deepEqual(calls, []);
    assert.deepEqual(await processRow(), original);
  });

  await t.test("una cancelación incierta mantiene el folio previo en revisión y no inicia una validación", async () => {
    const original = await setup();
    cancellationConfirmed = false;
    const offer = await inspect();
    await assert.rejects(send(offer.proof), error => error.status === 502);
    assert.deepEqual(calls, ["cancelar"]);
    const row = await processRow();
    assert.equal(row.state, "REVIEW");
    assert.equal(row.docHash, original.docHash);
    assert.equal(row.faceHash, original.faceHash);
    const waiting = record.openReceipt(row);
    assert.equal(waiting.folioRedirect.status, "RESERVED");
    assert.deepEqual(service.restoreFolioRedirectSource(row, waiting).source, receipt);
    assert.equal(await service.verifyPriorFolioCancellation(row, waiting, provider), false);
    assert.equal((await inspect()).available, false);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.deepEqual(calls, ["cancelar"]);
    assert.deepEqual(readbacks, ["folio"]);
  });

  await t.test("si AUCO confirma que el cliente firmó durante la cancelación, restaura el folio para verificar la firma existente", async () => {
    for (const transportError of [false, true]) {
      const original = await setup();
      cancellationConfirmed = false;
      const offer = await inspect();
      duringCancel = () => {
        documentResult = { ...documentResult, status: "FINISH", signerStatus: "FINISH" };
        signatureTrail = { ...signatureTrail, signed: true };
        if (transportError) throw Error("Conexión interrumpida");
      };

      await assert.rejects(send(offer.proof), error => error.status === 409 && /Verifica la firma existente/.test(error.message));
      await assertRestoredSignature(original);
      assert.equal((await inspect()).available, false);
      await assert.rejects(send(offer.proof), error => error.status === 409);
      assert.deepEqual(calls, ["cancelar"]);
      assert.deepEqual(readbacks, ["folio", "historial"]);
    }
  });

  await t.test("un aviso tardío firmado puede recuperar el folio tras una cancelación incierta sin repetir llamadas", async () => {
    const original = await setup();
    const offer = await inspect();
    cancellationConfirmed = false;
    await assert.rejects(send(offer.proof), error => error.status === 502);
    const reserved = await processRow();
    assert.equal(reserved.state, "REVIEW");
    assert.equal(await service.reconcileReservedFolio(reserved, record.openReceipt(reserved), provider), null);
    documentResult = { ...documentResult, status: "FINISH", signerStatus: "FINISH" };
    signatureTrail = { ...signatureTrail, signed: true };

    const restored = await service.reconcileReservedFolio(reserved, record.openReceipt(reserved), provider);
    assert.equal(restored?.row.state, "SIGN_PENDING");
    assert.equal(restored?.row.docHash, original.docHash);
    assert.deepEqual(restored?.receipt, receipt);
    assert.deepEqual(calls, ["cancelar"]);
  });

  await t.test("una firma con un firmante distinto o un historial que requiere revisión no restaura el folio", async () => {
    for (const differentSigner of [false, true]) {
      await setup();
      const offer = await inspect();
      cancellationConfirmed = false;
      duringCancel = () => {
        documentResult = { status: "FINISH", signerStatus: "FINISH", signerId: differentSigner ? "02" : receipt.signature.signerId };
        signatureTrail = { ...signatureTrail, signed: true, review: true };
      };

      await assert.rejects(send(offer.proof), error => error.status === 502);
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal((await current()).folioRedirect.status, "RESERVED");
      assert.deepEqual(calls, ["cancelar"]);
      assert.deepEqual(readbacks, differentSigner ? ["folio"] : ["folio", "historial"]);
    }
  });

  await t.test("el conflicto detectado antes de cancelar devuelve el folio al trámite de firma", async () => {
    const original = await setup();
    const offer = await inspect();
    preflightConflict = true;
    await assert.rejects(send(offer.proof), error => error.status === 409);
    await assertRestoredSignature(original);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.deepEqual(calls, []);
    assert.deepEqual(readbacks, []);
  });

  await t.test("si el proveedor no confirma la nueva validación, conserva la cancelación sin reenviar", async () => {
    const original = await setup();
    newInvitation = false;
    const offer = await inspect();
    await assert.rejects(send(offer.proof), error => error.status === 502);
    const row = await processRow();
    const waiting = record.openReceipt(row);
    assert.equal(row.state, "REVIEW");
    assert.equal(row.docHash, null);
    assert.equal(row.faceHash, null);
    assert.equal(waiting.folioRedirect.status, "CANCELLED");
    assert.equal(waiting.folioRedirect.sourceSealed, original.sealed);
    assert.equal((await inspect()).available, false);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.deepEqual(calls, ["cancelar", "validar"]);
  });

  await t.test("un aviso de firma previo o recibido durante la reserva impide cancelar", async () => {
    let original = await setup();
    await finish(original.docHash);
    assert.equal((await inspect()).available, false);
    assert.deepEqual(calls, []);

    original = await setup();
    const offer = await inspect();
    beforeReserve = () => finish(original.docHash);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.equal((await processRow()).revision, original.revision);
    assert.deepEqual(calls, []);
    const lockedNotices = transactionQueries.filter(({ sql }) => sql.includes("pg_advisory_xact_lock"));
    assert.deepEqual(lockedNotices.map(({ values }) => values[0]), [original.docHash, original.faceHash].sort());
  });

  await t.test("un aviso de firma recibido al cancelar bloquea la nueva invitación", async () => {
    const original = await setup();
    const offer = await inspect();
    duringCancel = () => finish(original.docHash);
    await assert.rejects(send(offer.proof), error => error.status === 409);
    assert.equal((await processRow()).state, "REVIEW");
    assert.deepEqual(calls, ["cancelar"]);
    assert.equal((await inspect()).available, false);
  });
});
