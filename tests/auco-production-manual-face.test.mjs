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
const contract = await load("credit-amortization-contract");
const { calculateFrenchAmortization } = await load("credit-amortization");
const record = await load("auco/record");
const hooks = await load("auco/production-webhook");
const flow = await load("auco/flow");
const evidence = await load("auco/evidence");
const { digest, openReceipt } = record;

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
  const receipt = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel: "whatsapp",
    fingerprint: record.fingerprint(draft), face: "B".repeat(16), documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...row.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, receipt };
}

test("validación manual en AUCO, fábrica y cierre con PostgreSQL aislado", async t => {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = crypto.randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (key === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = key;
    await db.close();
  });
  t.mock.method(globalThis, "fetch", () => assert.fail("Tráfico externo no permitido"));
  await db.waitReady;
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, estado text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      imei text, payload jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz,
      "closedReason" text, "closedAt" timestamptz, "updatedAt" timestamptz DEFAULT now());
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
  `);
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const tagged = parts => parts.map((s, i) => i ? "$" + i + s : s).join("");
  const adapter = client => ({
    async $queryRawUnsafe(sql, ...params) { return (await client.query(sql, params)).rows; },
    async $executeRawUnsafe(sql, ...params) { return (await client.query(sql, params)).affectedRows; },
    $queryRaw(parts, ...params) { return this.$queryRawUnsafe(tagged(parts), ...params); },
    $executeRaw(parts, ...params) { return this.$executeRawUnsafe(tagged(parts), ...params); },
  });
  const prisma = { ...adapter(db), $transaction: fn => db.transaction(tx => fn(adapter(tx))) };
  const current = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const { draft, receipt } = fixture();
  const id = draft.id;
  const actor = 72;
  const faceHash = digest("veriface:" + receipt.face);
  const manualKey = digest("finser.auco.manual-face.v1:" + faceHash);
  const signature = { code: "D".repeat(10), signerId: "AA" };
  const docHash = digest("document:" + signature.code);
  const source = Buffer.from("%PDF-six-unsigned");
  const signed = Buffer.from("%PDF-six-with-certificate");
  const decision = { digest: digest("manual-test"), firstAttemptAt: receipt.startedAt + 1000,
    lastAttemptAt: receipt.startedAt + 3000 };
  let locked = false, sends, reads, verified, finished, invalidPdf, lost, changed, concurrent, trail;
  const alert = status => db.query(`
    INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,$3,true,true)`, [digest("alert:" + status), faceHash, status]);
  const api = {
    createFace: () => assert.fail("No se debe crear otra validación"),
    async inspectManualFace(input) {
      assert.ok(locked);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.code, receipt.face);
      assert.equal(input.reference, (await current()).processUuid);
      assert.equal(input.name, receipt.fullName);
      assert.equal(input.documentNumber, receipt.documentNumber);
      reads++;
      if (concurrent && reads === 1) await concurrent();
      return changed ? changed(reads) : decision;
    },
    async getFace() { return { status: "REVIEW" }; },
    async uploadDocument(input) {
      sends++;
      assert.ok(locked);
      assert.equal((await current()).state, "SIGN_RESERVED");
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.deepEqual(input.pdf, source);
      if (lost) throw Error("Se perdió la respuesta");
      return { ...signature };
    },
    async getDocument(input) {
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.code, signature.code);
      assert.equal(input.originalSha256, digest(source));
      return finished ? { status: "FINISH", signerStatus: "FINISH", url: "mock" }
        : { status: "CREATED", signerStatus: "PENDING" };
    },
    async getRoadmap() { return { signed: finished, review: false, ...trail }; },
  };

  const secret = crypto.randomBytes(32).toString("base64url");
  const env = {
    NODE_ENV: "production", NEXT_RUNTIME: "nodejs", RAILWAY_ENVIRONMENT_NAME: "production",
    RAILWAY_SERVICE_NAME: "finserpay-web", AUCO_PRODUCTION_ENABLED: "true",
    AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true", AUCO_PRODUCTION_WEBHOOK_SECRET: secret,
    AUCO_PRODUCTION_WEBHOOK_URL: hooks.AUCO_WEBHOOK_URL,
  };
  const after = [];
  const modules = {
    "server-only": {}, "node:util": await import("node:util"), "node:crypto": crypto,
    "next/server": { after: fn => after.push(fn) },
    "@/lib/credit-amortization-contract": contract, "@/lib/prisma": { default: prisma },
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      assert.equal(locked, false);
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./production-webhook": hooks, "@/lib/auco/production-webhook": hooks, "./flow": flow,
    "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, webhook: hooks.AUCO_WEBHOOK_URL,
      productionKeys: () => ({ whatsapp: true, company: digest("synthetic") }) },
    "./evidence": { ...evidence, getAucoEvidenceForDraft: id => evidence.getAucoEvidenceForDraft(id, prisma) },
    "./draft": { prepare: async () => ({
      snapshot: receipt.snapshot, fingerprint: receipt.fingerprint,
      signer: { phone: receipt.phone, identification: receipt.documentNumber, name: receipt.fullName, email: receipt.email },
      render: async () => ({ folio: receipt.snapshot.aucoFolio, bytes: source,
        sha256: digest(source), fileName: "test.pdf", position: [] }),
    }) },
    "./verify": { verifyAucoPdf: async (url, original, code, policy) => {
      assert.equal(url, "mock");
      assert.deepEqual(original, source);
      assert.equal(code, signature.code);
      assert.equal(policy, "six-photo-v2");
      verified++;
      return invalidPdf ? null : signed;
    } },
    "./analyst-surname": { resumeAutomaticSurname: async () => null },
    "./reissue": { reconcileReissue: async () => {} },
  };
  function compile(path) {
    const file = new URL("../" + path + ".ts", import.meta.url);
    const js = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    runInNewContext(js, { exports, Buffer, Error, Date, URL, AbortSignal, Response, Request, setTimeout,
      process: { env }, require(name) { assert.ok(Object.hasOwn(modules, name), name); return modules[name]; },
      console: { warn: message => assert.fail(message) },
      async fetch(url, options) {
        assert.equal(url, "https://api.auco.ai/v1.5/ext/company");
        assert.equal(options.method, "GET");
        return Response.json({ name: "FINSER PAY", id: "synthetic", webhooks: [{ id: "default",
          url: hooks.AUCO_WEBHOOK_URL, header: { key: "Authorization", value: "Bearer " + secret } }] });
      },
    }, { filename: fileURLToPath(file) });
    return exports;
  }
  const server = compile("lib/auco/server");
  modules["./server"] = modules["@/lib/auco/server"] = server;
  for (const name of ["manual-face", "identity-rejection", "document-recovery"]) {
    modules["./" + name] = compile("lib/auco/" + name);
  }
  const route = compile("app/api/auco/webhook/route");
  const manual = { type: "veriface", code: receipt.face, finish: true, status: "VALIDATED" };
  async function post(body, wake = true) {
    const result = await route.POST(new Request(hooks.AUCO_WEBHOOK_URL, {
      method: "POST", headers: { authorization: "Bearer " + secret, "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    assert.equal(result.status, 200);
    for (const fn of after.splice(0)) if (wake) await fn();
  }
  async function setup(state = "REVIEW", change = {}) {
    reads = sends = verified = 0;
    finished = invalidPdf = lost = false;
    changed = concurrent = trail = null;
    await db.exec('TRUNCATE "CreditoBorrador","AucoFactoryProcess","AucoFactoryAudit","AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId",estado,"currentStep","clienteDocumento",imei,payload)
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    const value = { ...receipt, ...change };
    let row = await evidence.writeReceipt(prisma, await current(), "FACE_RESERVED", { ...value, face: undefined });
    row = await evidence.writeReceipt(prisma, row, "FACE_PENDING", value);
    if (state === "FACE_PENDING") return row;
    await post({ ...manual, status: "BLOCKED", message: "ERROR_MULTIPLE_FACES" }, false);
    return evidence.writeReceipt(prisma, row, state, value);
  }
  const recheck = () => server.recheckAucoReview(id, actor);
  const verifiedDraft = () => evidence.getAucoEvidenceForDraft(id, prisma);

  await t.test("un aviso nuevo retoma una única firma, preserva el historial y exige el PDF antes de la entrega", async () => {
    for (const state of ["FACE_PENDING", "BLOCKED", "REVIEW"]) {
      const prior = await setup(state);
      await post(manual);
      const pending = await current();
      const data = openReceipt(pending);
      assert.equal(pending.state, "SIGN_PENDING", state);
      assert.equal(pending.docHash, docHash);
      assert.equal(pending.faceHash, prior.faceHash);
      assert.equal(data.manualFace.digest, decision.digest);
      assert.equal(data.manualFace.eventKey, manualKey);
      assert.equal(data.manualFace.sourceRevision, prior.revision);
      assert.equal(data.manualFace.validatedAt, data.identityAt);
      assert.ok(data.identityAt >= decision.lastAttemptAt);
      assert.equal(data.recheckedBy, undefined);
      assert.equal(data.signed, undefined);
      assert.equal((await verifiedDraft()).signed, false);
      assert.ok(reads >= 2);
      const notices = (await db.query('SELECT * FROM "AucoWebhookInbox"')).rows;
      assert.equal(notices.length, state === "FACE_PENDING" ? 1 : 2);
      assert.ok(notices.every(w => !w.needsReview));
      assert.ok(notices.some(w => w.status === "VALIDATED" && w.eventKey === manualKey));
      if (state !== "FACE_PENDING") {
        assert.ok(notices.some(w => w.status === "BLOCKED" && w.eventKey === hooks.captureBlockKey(faceHash, true)));
      }
      await post(manual);
      await recheck();
      assert.equal(sends, 1);
      const before = reads;
      finished = true;
      await post({ code: signature.code, status: "FINISH" });
      assert.ok(reads > before);
      const result = await current();
      assert.equal(result.state, "SIGNED");
      assert.equal((await verifiedDraft()).signedHash, digest(signed));
      assert.deepEqual(openReceipt(result).manualFace, data.manualFace);
      await post(manual);
      await post({ code: signature.code, status: "FINISH" });
      assert.equal(verified, 1);
      assert.equal(sends, 1);
      const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
      assert.equal(audit.length, result.revision);
      assert.equal(audit.filter(a => a.state === "SIGN_RESERVED").length, 1);
      assert.equal(audit.filter(a => a.state === "SIGNED").length, 1);
    }
  });

  await t.test("los avisos anteriores solo se retoman por revalidación nominal", async () => {
    await setup();
    await post(manual, false);
    await post(manual);
    await server.reconcileAuco(faceHash, "veriface");
    assert.equal(sends, 0);
    assert.equal((await current()).state, "REVIEW");
    assert.equal((await recheck()).state, "SIGN_PENDING");
    assert.equal(openReceipt(await current()).recheckedBy, actor);
    assert.equal(sends, 1);
  });

  await t.test("si ya había folio y firma, la decisión tardía conserva la identidad y verifica ese mismo PDF", async () => {
    for (const hold of [false, true]) {
      const pending = await setup("FACE_PENDING");
      const initial = { ...receipt, identityAt: decision.lastAttemptAt };
      const original = { name: "test.pdf", folio: receipt.snapshot.aucoFolio, sha: digest(source), bytes: source.toString("base64") };
      await post({ ...manual, status: "APPROVED" }, false);
      let row = await evidence.writeReceipt(prisma, pending, "FACE_APPROVED", initial);
      row = await evidence.writeReceipt(prisma, row, "SIGN_RESERVED", { ...initial, original });
      row = await evidence.writeReceipt(prisma, row, "SIGN_PENDING", { ...initial, original, signature });
      if (hold) row = await evidence.writeReceipt(prisma, row, "REVIEW", { ...initial, original, signature });
      finished = true;
      await post({ code: signature.code, status: "FINISH" }, false);
      await post(manual);
      const result = await current();
      assert.equal(result.state, "SIGNED");
      assert.equal(result.docHash, row.docHash);
      const stored = openReceipt(result);
      assert.equal(stored.identityAt, initial.identityAt);
      assert.equal(stored.manualFace.priorIdentityAt, initial.identityAt);
      assert.deepEqual(stored.original, original);
      assert.deepEqual(stored.signature, signature);
      assert.equal(verified, 1);
      assert.equal(sends, 0);
    }
  });

  await t.test("un aviso incompleto, ajeno o con señales no causa un envío", async () => {
    for (const patch of [
      { code: "C".repeat(16) }, { finish: false }, { signals: [{ severity: "ALERT" }] },
      { message: "IDENTITY_GUARD_BLOCKED" },
    ]) {
      await setup();
      await post({ ...manual, ...patch });
      await recheck();
      assert.equal(sends, 0);
      assert.equal((await current()).state, "REVIEW");
      assert.equal(openReceipt(await current()).manualFace, undefined);
    }
  });

  await t.test("se conserva el bloqueo ante contradicciones, una solicitud cerrada o un aviso concurrente", async () => {
    for (const change of [
      () => alert("INVALIDATED"), () => alert("BLOCKED"), () => alert("VALIDATED"),
      () => db.exec(`UPDATE "CreditoBorrador" SET estado='CERRADO'`),
    ]) {
      const prior = await setup();
      concurrent = change;
      await post(manual, false);
      await server.reconcileAuco(faceHash, "veriface", false, manualKey);
      assert.ok(reads > 0);
      assert.equal(sends, 0);
      assert.deepEqual(await current(), prior);
      assert.ok((await db.query('SELECT * FROM "AucoWebhookInbox"')).rows.every(w => w.needsReview));
    }
  });

  await t.test("no se retoman documentos alterados, autorizaciones vencidas ni rechazos", async () => {
    for (const patch of [
      { fingerprint: digest("otro borrador") }, { identityRejection: { reason: "INVALIDATED", at: Date.now() } },
      { contactAuthorizedAt: receipt.startedAt - 1 }, { startedAt: Date.now() - 86401000 },
      { identityAt: decision.lastAttemptAt }, { original: { folio: receipt.snapshot.aucoFolio } },
    ]) {
      const prior = await setup("REVIEW", patch);
      await post(manual);
      assert.equal(sends, 0);
      assert.deepEqual(await current(), prior);
      assert.equal(await evidence.hasAlerts(prisma, prior), true);
    }
  });

  await t.test("el comprobante debe estar presente y seguir siendo idéntico antes de enviar y al firmar", async () => {
    for (const result of [null, { ...decision, digest: digest("otra decisión") }]) {
      await setup();
      changed = n => n === 1 ? decision : result;
      await post(manual);
      assert.equal(sends, 0);
      assert.equal((await current()).state, "REVIEW");
      await setup();
      await post(manual);
      finished = true;
      changed = () => result;
      await post({ code: signature.code, status: "FINISH" });
      assert.equal(sends, 1);
      assert.equal(verified, 0);
      assert.equal((await verifiedDraft()).signed, false);
      assert.equal((await current()).state, "REVIEW");
    }
  });

  await t.test("sin confirmación suficiente en AUCO o ante un envío ambiguo no se repite la operación", async () => {
    await setup();
    changed = () => null;
    await post(manual);
    assert.equal(sends, 0);
    assert.equal((await current()).state, "REVIEW");
    await setup();
    lost = true;
    await post(manual);
    await post(manual);
    await recheck();
    assert.equal(sends, 1);
    assert.equal((await current()).state, "REVIEW");
    assert.equal((await verifiedDraft()).signed, false);
  });

  await t.test("el rechazo de firma seguido de lectura y firma exige los dos avisos de cierre vinculados", async () => {
    await setup();
    await post(manual);
    const at = openReceipt(await current()).identityAt;
    trail = { priorRejection: true, rejectedAt: at + 1, readAt: at + 2, signedAt: at + 3 };
    finished = true;
    assert.equal((await recheck()).state, "SIGN_PENDING");
    await post({ code: signature.code, status: "FINISH" }, false);
    const replaceKey = key => db.query(`UPDATE "AucoWebhookInbox" SET "eventKey"=$1 WHERE status='VALIDATED'`, [key]);
    await replaceKey(digest("otro aviso"));
    assert.equal((await recheck()).state, "SIGN_PENDING");
    assert.equal(verified, 0);
    await replaceKey(manualKey);
    assert.equal((await recheck()).state, "SIGNED");
    assert.equal(openReceipt(await current()).priorRejection, true);
    assert.equal(verified, 1);
    assert.equal(sends, 1);
  });

  await t.test("solo se puede recuperar el mismo PDF verificado y las alertas tardías bloquean el cierre", async () => {
    await setup();
    await post(manual);
    invalidPdf = finished = true;
    await post({ code: signature.code, status: "FINISH" });
    const hold = await current();
    assert.equal(hold.state, "REVIEW");
    assert.equal((await verifiedDraft()).signed, false);
    invalidPdf = false;
    assert.equal((await recheck()).state, "SIGNED");
    assert.equal(verified, 2);
    assert.equal(sends, 1);
    assert.equal((await current()).docHash, hold.docHash);
    const verifiedRow = await verifiedDraft();
    assert.equal(verifiedRow.signed, true);
    await post({ ...manual, signals: [{ severity: "ALERT" }] });
    assert.equal((await verifiedDraft()).signed, false);
    await db.exec('INSERT INTO "Credito" VALUES (73)');
    assert.equal(await evidence.linkAucoEvidence(prisma, id, 73, verifiedRow.processUuid, verifiedRow.revision), false);
  });
});
