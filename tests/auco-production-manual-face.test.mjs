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
      "closedReason" text, "closedAt" timestamptz, "updatedAt" timestamptz DEFAULT now(), "withdrawalRequestedAt" timestamptz
      );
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
  const redirectFace = "C".repeat(16);
  const redirectPhone = "+573100000017";
  const factoryOrigin = "https://fabrica.example";
  const originalSignature = { code: "E".repeat(10), signerId: "BB" };
  const originalFolio = { name: "folio-original.pdf", folio: receipt.snapshot.aucoFolio,
    sha: digest(source), bytes: source.toString("base64") };
  const decision = { digest: digest("manual-test"), firstAttemptAt: receipt.startedAt + 1000,
    lastAttemptAt: receipt.startedAt + 3000 };
  let locked = false, sends, reads, verified, finished, invalidPdf, lost, changed, concurrent, trail;
  let redirectSession, advisorChecks, providerValidatedProof, providerValidatedRace, providerValidatedReads;
  const destinationPhone = () => redirectSession ? redirectPhone : receipt.phone;
  const alert = status => db.query(`
    INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,$3,true,true)`, [digest("alert:" + status), faceHash, status]);
  const api = {
    async createFace(input) {
      assert.ok(redirectSession?.creating, "La aprobación manual no debe crear otra validación");
      assert.equal(input.phone, redirectPhone);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.channel, "whatsapp");
      redirectSession.reference = input.reference;
      redirectSession.creating = false;
      return { code: redirectFace };
    },
    async inspectUnsignedCancellationTarget(input) {
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.code, originalSignature.code);
      assert.equal(input.signerId, originalSignature.signerId);
      return true;
    },
    async cancelUnsignedDocument(input) {
      assert.ok(redirectSession?.creating);
      assert.equal((await current()).state, "REVIEW");
      return api.inspectUnsignedCancellationTarget(input);
    },
    async confirmCancellation(input) {
      assert.ok(locked);
      assert.equal(input.originalSha256, originalFolio.sha);
      await api.inspectUnsignedCancellationTarget(input);
      const duringAuthorization = redirectSession.duringAuthorization;
      redirectSession.duringAuthorization = undefined;
      await duringAuthorization?.();
      return true;
    },
    async inspectManualFace(input) {
      assert.ok(locked);
      assert.equal(input.phone, destinationPhone());
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.code, redirectSession ? redirectFace : receipt.face);
      assert.equal(input.reference, redirectSession?.reference ?? (await current()).processUuid);
      assert.equal(input.name, receipt.fullName);
      assert.equal(input.documentNumber, receipt.documentNumber);
      reads++;
      if (concurrent && reads === 1) await concurrent();
      if (redirectSession) {
        const contactAt = openReceipt(await current()).contactAuthorizedAt;
        return { digest: digest("manual-redirect-test"), firstAttemptAt: contactAt, lastAttemptAt: contactAt };
      }
      return changed ? changed(reads) : decision;
    },
    async inspectProviderValidatedFace(input,contactAt,observedAt) {
      providerValidatedReads++;
      assert.ok(locked);
      const active=await current(), value=openReceipt(active);
      assert.equal(input.code,value.face);
      assert.equal(input.phone,value.destination?.phone??value.phone);
      assert.equal(input.documentNumber,value.documentNumber);
      assert.equal(input.reference,value.destination?.reference??active.processUuid);
      assert.equal(contactAt,value.contactAuthorizedAt);
      assert.ok(observedAt>=contactAt);
      if (providerValidatedRace) {
        const race=providerValidatedRace;
        providerValidatedRace=undefined;
        await race();
      }
      return providerValidatedProof;
    },
    async getFace() { return { status: "REVIEW" }; },
    async inspectFinalFaceApproval() { return null; },
    async inspectManualMismatchRestart() { return null; },
    async inspectGuardianManualFace() { return null; },
    async inspectCentralPortalValidatedMismatch() { return null; },
    async inspectGuardianPortalFace() { return null; },
    async uploadDocument(input) {
      sends++;
      assert.ok(locked);
      assert.equal((await current()).state, "SIGN_RESERVED");
      assert.equal(input.phone, destinationPhone());
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.deepEqual(input.pdf, source);
      if (redirectSession) {
        assert.equal(input.reference, redirectSession.reference);
        assert.equal(input.documentName, originalFolio.name);
      }
      if (lost) throw Error("Se perdió la respuesta");
      return { ...signature };
    },
    async getDocument(input) {
      assert.equal(input.phone, destinationPhone());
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
    AUCO_PRODUCTION_STORAGE_KEY: process.env.AUCO_PRODUCTION_STORAGE_KEY,
  };
  const after = [];
  const modules = {
    "server-only": {}, "node:util": await import("node:util"), "node:crypto": crypto,
    "next/server": { after: fn => after.push(fn) },
    "@/lib/credit-amortization-contract": contract, "@/lib/prisma": { default: prisma },
    "@/lib/credit-approval-errors": await load("credit-approval-errors"),
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      assert.equal(locked, false);
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./production-webhook": hooks, "@/lib/auco/production-webhook": hooks, "./flow": flow,
    "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, webhook: hooks.AUCO_WEBHOOK_URL, origin: factoryOrigin,
      productionKeys: () => ({ whatsapp: true, company: digest("synthetic") }) },
    "./evidence": { ...evidence, aucoPhase: id => evidence.aucoPhase(id, prisma),
      getAucoEvidenceForDraft: id => evidence.getAucoEvidenceForDraft(id, prisma) },
    "./draft": { authorizeAdvisor: async requestedId => {
      assert.equal(requestedId, id);
      advisorChecks++;
      return draft.usuarioId;
    }, prepare: async () => ({
      snapshot: receipt.snapshot, fingerprint: receipt.fingerprint,
      signer: { phone: receipt.phone, identification: receipt.documentNumber, name: receipt.fullName, email: receipt.email },
      render: async () => {
        assert.equal(redirectSession, undefined, "Se debe recuperar el PDF de origen");
        return { folio: receipt.snapshot.aucoFolio, bytes: source,
          sha256: digest(source), fileName: "test.pdf", position: [] };
      },
    }) },
    "./folio": { signatureLayout: async (bytes, name) => {
      assert.deepEqual(bytes, source);
      assert.equal(name, receipt.fullName);
      return { pages: 6, position: [] };
    } },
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
  for (const name of ["manual-face", "identity-rejection", "document-recovery", "folio-redirect", "admin-face-review","provider-validated-face"]) {
    modules["./" + name] = compile("lib/auco/" + name);
  }
  const route = compile("app/api/auco/webhook/route");
  const factory = compile("app/api/creditos/borradores/[id]/auco/route");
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
    reads = sends = verified = advisorChecks = 0;
    finished = invalidPdf = lost = false;
    changed = concurrent = trail = null;
    redirectSession = undefined;
    providerValidatedProof=null;
    providerValidatedRace=undefined;
    providerValidatedReads=0;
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
  const newManual = { ...manual, code: redirectFace };
  const newHash = digest("veriface:" + redirectFace);
  const newManualKey = hooks.manualFaceKey(newHash);
  async function setupRedirect(state = "FACE_PENDING") {
    let row = await setup("FACE_PENDING");
    const identity = { ...receipt, identityAt: decision.lastAttemptAt };
    await post({ ...manual, status: "APPROVED" }, false);
    row = await evidence.writeReceipt(prisma, row, "FACE_APPROVED", identity);
    const folioSource = { ...identity, original: originalFolio };
    row = await evidence.writeReceipt(prisma, row, "SIGN_RESERVED", folioSource);
    const original = await evidence.writeReceipt(prisma, row, "SIGN_PENDING", { ...folioSource, signature: originalSignature });
    redirectSession = { creating: true };
    const redirect = modules["./folio-redirect"];
    const offer = await redirect.inspectAucoFolioRedirect(id, actor);
    assert.equal(offer.available, true);
    assert.equal((await redirect.redirectAucoFolio(id, actor, offer.proof, redirectPhone.slice(3))).state, "FACE_PENDING");
    row = await current();
    if (state !== "FACE_PENDING") {
      await post({ ...newManual, status: "BLOCKED", message: "ERROR_MULTIPLE_FACES" }, false);
      row = await evidence.writeReceipt(prisma, row, state, openReceipt(row));
    }
    return { original, row };
  }
  async function changeRedirectedReceipt(change) {
    const row = await current();
    const receipt = openReceipt(row);
    await db.query('UPDATE "AucoFactoryProcess" SET sealed=$1', [record.sealReceipt(row, change(receipt))]);
  }
  const recheck = () => server.recheckAucoReview(id, actor);
  const verifiedDraft = () => evidence.getAucoEvidenceForDraft(id, prisma);

  await t.test("VALIDATED autenticado recupera el mismo proceso con o sin aviso y conserva una sola firma",async()=>{
    const proof=digest("decisión final autenticada");
    await setup("FACE_PENDING");
    providerValidatedProof=proof;
    assert.equal((await recheck()).state,"SIGN_PENDING");
    assert.equal(sends,1);
    const approved=openReceipt(await current());
    assert.equal(approved.administrativeFace.source,"AUCO_VALIDATED");
    assert.equal(approved.administrativeFace.digest,proof);
    assert.equal(approved.administrativeFace.actorId,undefined);
    assert.equal(approved.administrativeFace.reviewedAt,approved.identityAt);
    assert.ok(providerValidatedReads>=2);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "AucoWebhookInbox"')).rows[0].n,0);
    await post(manual);
    assert.equal((await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1',[manualKey])).rows[0].needsReview,false);
    assert.equal((await current()).state,"SIGN_PENDING");
    assert.equal(sends,1);
    finished=true;
    await post({code:signature.code,status:"FINISH"});
    assert.equal((await current()).state,"SIGNED");
    assert.equal((await verifiedDraft()).signed,true);

    const poll=await setup("FACE_PENDING");
    await db.query(`UPDATE "CreditoBorrador" SET "createdAt"=now()-interval '5 days'`);
    await db.query(`UPDATE "AucoFactoryProcess" SET "createdAt"=now()-interval '5 days'`);
    providerValidatedProof=proof;
    const cutoff=new Date(Date.now()-60_000).toISOString();
    const pollItem={draftId:id,revision:poll.revision,hash:poll.faceHash};
    assert.equal(await server.recoverProviderValidatedFace(pollItem,cutoff),true);
    assert.equal((await current()).state,"SIGN_PENDING");
    assert.equal(sends,1);
    await assert.rejects(server.recoverProviderValidatedFace(pollItem,cutoff),/AUCO_CONFLICT/);
    assert.equal(sends,1);

    await setup("REVIEW");
    providerValidatedProof=proof;
    await post(manual);
    assert.equal((await current()).state,"SIGN_PENDING");
    assert.equal(openReceipt(await current()).administrativeFace.source,"AUCO_VALIDATED");
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "AucoWebhookInbox" WHERE "needsReview"')).rows[0].n,0);
    assert.equal(sends,1);

    await setup("REVIEW");
    providerValidatedProof=proof;
    await alert("INVALIDATED");
    assert.equal((await recheck()).state,"REVIEW");
    assert.equal(providerValidatedReads,0);
    assert.equal(sends,0);

    await setup("REVIEW");
    providerValidatedProof=proof;
    providerValidatedRace=()=>alert("INVALIDATED");
    assert.equal((await recheck()).state,"REVIEW");
    assert.equal(sends,0);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM "AucoWebhookInbox" WHERE "needsReview"')).rows[0].n,2);

    await setup("FACE_PENDING",{startedAt:Date.now()-86_400_001,contactAuthorizedAt:Date.now()-86_400_001});
    providerValidatedProof=proof;
    await recheck();
    assert.equal(providerValidatedReads,0);
    assert.equal(sends,0);
  });

  await t.test("la actualización autenticada de fábrica recupera un aviso pendiente solo tras cambiar el WhatsApp", async () => {
    async function readFactory() {
      const response = await factory.GET(new Request(`${factoryOrigin}/api/creditos/borradores/${id}/auco`),
        { params: Promise.resolve({ id: String(id) }) });
      assert.equal(response.status, 200);
      return response.json();
    }
    async function refreshFactory() {
      const response = await factory.POST(new Request(`${factoryOrigin}/api/creditos/borradores/${id}/auco`, {
        method: "POST", headers: { origin: factoryOrigin, "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ action: "refresh" }),
      }), { params: Promise.resolve({ id: String(id) }) });
      assert.equal(response.status, 200);
      assert.ok(advisorChecks > 0);
      return response.json();
    }

    await setupRedirect("REVIEW");
    await post(newManual, false);
    assert.equal((await readFactory()).manualRedirectPending, true);
    assert.equal((await current()).state, "REVIEW");
    assert.equal(reads, 0);
    assert.equal(sends, 0);
    assert.equal((await refreshFactory()).state, "SIGN_PENDING");
    assert.equal(openReceipt(await current()).manualFace.eventKey, newManualKey);
    assert.equal(sends, 1);

    await setup();
    await post(manual, false);
    assert.equal((await readFactory()).manualRedirectPending, undefined);
    assert.equal((await refreshFactory()).state, "REVIEW");
    assert.equal(openReceipt(await current()).manualFace, undefined);
    assert.equal(reads, 0);
    assert.equal(sends, 0);
  });

  await t.test("la validación manual del nuevo WhatsApp envía una vez el mismo folio y verifica la firma", async () => {
    for (const state of ["FACE_PENDING", "REVIEW", "BLOCKED"]) {
      const { original, row } = await setupRedirect(state);
      const before = openReceipt(row);
      assert.equal(row.faceHash, newHash);
      assert.notEqual(row.faceHash, original.faceHash);
      assert.equal(before.folioRedirect.status, "CANCELLED");
      assert.equal(before.folioRedirect.sourceRevision, original.revision);
      assert.equal(before.folioRedirect.sourceSealed, original.sealed);
      assert.equal(before.folioRedirect.actorId, actor);
      assert.equal(before.actorId, actor);
      assert.equal(before.destination.phone, redirectPhone);
      assert.equal(before.destination.reference, redirectSession.reference);
      assert.equal(before.contactAuthorizedAt, before.folioRedirect.cancelledAt);
      const audit = (await db.query('SELECT revision,state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
      assert.deepEqual(audit.slice(original.revision - 1).map(item => item.state), [
        "SIGN_PENDING", "REVIEW", "FACE_RESERVED", "FACE_PENDING", ...(state === "FACE_PENDING" ? [] : [state]),
      ]);

      await post(newManual);
      const pending = await current();
      const saved = openReceipt(pending);
      assert.equal(pending.state, "SIGN_PENDING", state);
      assert.equal(pending.faceHash, newHash);
      assert.equal(pending.docHash, docHash);
      assert.equal(sends, 1);
      assert.ok(reads >= 2);
      assert.equal(saved.manualFace.eventKey, newManualKey);
      assert.equal(saved.manualFace.sourceRevision, row.revision);
      assert.equal(saved.recheckedBy, undefined);
      assert.equal(saved.identityAt, saved.manualFace.validatedAt);
      assert.ok(saved.identityAt >= before.contactAuthorizedAt);
      assert.deepEqual(saved.original, originalFolio);
      assert.deepEqual(saved.folioRedirect, before.folioRedirect);
      assert.equal((await verifiedDraft()).signed, false);

      await post(newManual);
      assert.equal(sends, 1);
      finished = true;
      await post({ code: signature.code, status: "FINISH" });
      assert.equal((await current()).state, "SIGNED");
      assert.equal((await verifiedDraft()).signedHash, digest(signed));
      assert.equal(verified, 1);
      assert.equal(sends, 1);
    }
  });

  await t.test("la validación anterior y una llave de aviso de otro proceso no aprueban el nuevo WhatsApp", async () => {
    const { row } = await setupRedirect();
    await post(manual);
    await post(newManual, false);
    await server.reconcileAuco(newHash, "veriface", false, manualKey);
    assert.deepEqual(await current(), row);
    assert.equal(reads, 0);
    assert.equal(sends, 0);
    const notices = (await db.query('SELECT "eventKey","needsReview" FROM "AucoWebhookInbox" WHERE status=$1', ["VALIDATED"])).rows;
    assert.equal(notices.length, 2);
    assert.ok(notices.every(notice => notice.needsReview));
  });

  await t.test("un FINISH anterior o una invalidación conserva el bloqueo aunque llegue dentro de la autorización", async () => {
    for (const event of [
      { code: originalSignature.code, status: "FINISH" },
      { ...manual, status: "INVALIDATED" },
      { ...newManual, status: "INVALIDATED" },
    ]) {
      for (const during of [false, true]) {
        const { row } = await setupRedirect("REVIEW");
        if (during) redirectSession.duringAuthorization = () => post(event, false);
        else await post(event, false);
        await post(newManual);
        if (during) {
          assert.ok(reads > 0);
          assert.equal(redirectSession.duringAuthorization, undefined);
        }
        assert.equal(sends, 0);
        assert.deepEqual(await current(), row);
        const [notice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [newManualKey])).rows;
        assert.equal(notice.needsReview, true);
      }
    }
  });

  await t.test("el aviso manual exige la cancelación sellada y la misma autorización y cronología del nuevo destino", async () => {
    const patches = [
      value => ({ ...value, destination: { ...value.destination, phone: "+573100000018" } }),
      value => ({ ...value, destination: { ...value.destination, reference: "other-test-reference" } }),
      value => ({ ...value, actorId: actor + 1 }),
      value => ({ ...value, startedAt: value.startedAt - 1, contactAuthorizedAt: value.contactAuthorizedAt - 1 }),
      value => ({ ...value, folioRedirect: { ...value.folioRedirect, status: "RESERVED" } }),
    ];
    for (const change of patches) {
      await setupRedirect("REVIEW");
      await changeRedirectedReceipt(change);
      const prior = await current();
      await post(newManual);
      assert.equal(sends, 0);
      assert.equal(reads, 0);
      assert.deepEqual(await current(), prior);
    }

    const { original, row } = await setupRedirect("REVIEW");
    await db.query('UPDATE "AucoFactoryAudit" SET state=$1 WHERE revision=$2', ["FACE_APPROVED", original.revision]);
    await post(newManual);
    assert.equal(sends, 0);
    assert.equal(reads, 0);
    assert.deepEqual(await current(), row);
  });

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

  await t.test("un revisor omitido se vincula al bloqueo técnico y al aviso manual en el mismo proceso", async t => {
    const captureBlockKey = hooks.captureBlockKey(faceHash, true);
    const inspect = api.inspectManualFace;
    const contexts = [];
    t.mock.method(api, "inspectManualFace", async (input, notice) => {
      const proof = await inspect(input);
      const bound = notice?.eventKey === manualKey && notice?.captureBlockKey === captureBlockKey;
      contexts.push(bound);
      return bound ? { ...proof, captureBlockKey } : null;
    });

    const prior = await setup("BLOCKED");
    await post(manual);
    const pending = await current();
    const result = openReceipt(pending);
    assert.equal(pending.state, "SIGN_PENDING");
    assert.equal(result.manualFace.captureBlockKey, captureBlockKey);
    assert.equal(result.manualFace.eventKey, manualKey);
    assert.equal(result.manualFace.sourceRevision, prior.revision);
    assert.ok(contexts.length >= 2 && contexts.every(Boolean));
    assert.equal(record.matchesManualFace(pending, result, decision), false);
    assert.equal(sends, 1);
    await recheck();
    assert.equal(sends, 1);
    finished = true;
    await post({ code: signature.code, status: "FINISH" });
    assert.equal((await current()).state, "SIGNED");
    assert.equal(openReceipt(await current()).manualFace.captureBlockKey, captureBlockKey);
    assert.ok(contexts.every(Boolean));

    for (const state of ["FACE_PENDING", "REVIEW"]) {
      await setup(state);
      await post(manual);
      assert.equal(sends, 0);
      assert.equal((await current()).docHash, null);
      assert.equal(openReceipt(await current()).manualFace, undefined);
    }
    await setup("BLOCKED");
    await post({ ...manual, status: "BLOCKED", finish: false, message: "ERROR_MULTIPLE_FACES" }, false);
    await post(manual);
    assert.equal(sends, 0);
    assert.equal(openReceipt(await current()).manualFace, undefined);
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

  await t.test("la recaptura tras fallos de coincidencia exige su propia aprobación o la revisión administrativa", async t => {
    async function setupMismatch() {
      const oldPending = await setup("FACE_PENDING");
      const oldBlocked = await evidence.writeReceipt(prisma, oldPending, "BLOCKED", receipt);
      const at = Date.now() - 10;
      const renewed = { ...receipt, face: undefined, startedAt: at, contactAuthorizedAt: at,
        destination: { reference: crypto.randomUUID(), phone: receipt.phone, changes: [] },
        faceRestart: { manualMismatch: { digest: digest("synthetic-provider-proof") },
          actorId: actor, at, previousFaceHash: oldBlocked.faceHash, previousReference: oldBlocked.processUuid,
          previousRevision: oldBlocked.revision, previousSealed: oldBlocked.sealed } };
      const reservation = { ...oldBlocked, state: "FACE_RESERVED", revision: oldBlocked.revision + 1 };
      await db.query('UPDATE "AucoFactoryProcess" SET state=$1,revision=$2,"faceHash"=NULL,sealed=$3',
        [reservation.state, reservation.revision, record.sealReceipt(reservation, renewed)]);
      await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)',
        [id, reservation.revision, reservation.state]);
      await evidence.writeReceipt(prisma, await current(), "FACE_PENDING", { ...renewed, face: redirectFace });
      await post(manual);
      assert.equal((await current()).state, "FACE_PENDING");
      assert.equal(sends, 0);
      return renewed;
    }

    await setupMismatch();
    await post(newManual);
    assert.equal((await recheck()).state, "REVIEW");
    assert.equal(reads, 0);
    assert.equal(sends, 0);
    assert.equal(openReceipt(await current()).manualFace, undefined);

    const renewed = await setupMismatch();
    const proof = { digest: digest("synthetic-automatic-proof"), approvedAt: renewed.contactAuthorizedAt };
    const automatic = t.mock.method(api, "inspectFinalFaceApproval", async (input, contactAt) => {
      assert.equal(input.code, redirectFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.reference, renewed.destination.reference);
      assert.equal(contactAt, renewed.contactAuthorizedAt);
      return proof;
    });
    await post({ ...newManual, status: "APPROVED" });
    const signing = await current();
    assert.equal(signing.state, "SIGN_PENDING");
    assert.equal(openReceipt(signing).finalFace.digest, proof.digest);
    assert.equal(sends, 1);
    assert.equal(reads, 0);
    assert.equal(automatic.mock.callCount(), 2);
    await post({ ...newManual, status: "APPROVED" });
    assert.equal(sends, 1);

    // Simula el comprobante administrativo ya autorizado y reservado por
    // la operación de Administración Central, sin crear un aviso de AUCO.
    const administrativeDigest = digest("synthetic-administrative-proof");
    let providerDigest = administrativeDigest;
    const inspectAdministrative = t.mock.method(api, "inspectManualMismatchRestart", async (input, contactAt) => {
      const row = await current();
      const record = openReceipt(row);
      assert.equal(input.code, record.face);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.reference, record.destination?.reference ?? row.processUuid);
      assert.equal(contactAt, record.contactAuthorizedAt);
      return providerDigest;
    });
    async function administrativeFixture(firstInvitation = false, centralPortalReview = false) {
      if (firstInvitation) await setup("FACE_PENDING");
      else await setupMismatch();
      const blocked = await evidence.writeReceipt(prisma, await current(), "BLOCKED", openReceipt(await current()));
      const reviewedAt = Date.now();
      const approved = { ...openReceipt(blocked), identityAt: reviewedAt,
        ...(centralPortalReview ? { recheckedBy: actor } : {}), administrativeFace: {
        digest: administrativeDigest, actorId: actor, sourceRevision: blocked.revision,
        reviewedAt, reason: "Se revisó la decisión manual y la identidad en AUCO",
        ...(centralPortalReview ? { centralPortalReview: true } : {}),
      } };
      const target = { ...blocked, state: "FACE_APPROVED", revision: blocked.revision + 1 };
      assert.equal(record.matchesAdministrativeFace(target, approved, administrativeDigest), true);
      assert.equal(record.matchesAdministrativeFace(target, approved, null), false);
      await db.query('UPDATE "AucoFactoryProcess" SET state=$1,revision=$2,sealed=$3',
        [target.state, target.revision, record.sealReceipt(target, approved)]);
      await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)',
        [id, target.revision, target.state]);
      return approved;
    }

    const approved = await administrativeFixture();
    assert.equal((await recheck()).state, "SIGN_PENDING");
    assert.equal(sends, 1);
    assert.equal(inspectAdministrative.mock.callCount(), 1);
    const [{ count }] = (await db.query('SELECT count(*)::int AS count FROM "AucoWebhookInbox" WHERE "processHash"=$1', [newHash])).rows;
    assert.equal(count, 0, "La revisión no simula ningún aviso de identidad");
    await post(newManual);
    assert.equal((await current()).state, "SIGN_PENDING");
    assert.equal(sends, 1);
    assert.equal(await evidence.hasAlerts(prisma, await current(), approved.faceRestart, undefined, approved.administrativeFace), false);
    const [lateNotice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [newManualKey])).rows;
    assert.equal(lateNotice.needsReview, false);
    invalidPdf = finished = true;
    await post({ code: signature.code, status: "FINISH" });
    assert.equal((await current()).state, "REVIEW");
    assert.equal((await verifiedDraft()).signed, false);
    invalidPdf = false;
    assert.equal((await recheck()).state, "SIGNED");
    assert.deepEqual(openReceipt(await current()).administrativeFace, approved.administrativeFace);
    assert.equal((await verifiedDraft()).signedHash, digest(signed));
    assert.equal(sends, 1);

    const inspectCentral = t.mock.method(api, "inspectCentralPortalValidatedMismatch", async (input, contactAt) => {
      const row = await current();
      const record = openReceipt(row);
      assert.equal(input.code, record.face);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.reference, row.processUuid);
      assert.equal(contactAt, record.contactAuthorizedAt);
      return providerDigest;
    });
    await administrativeFixture(true,true);
    const ordinaryReads = inspectAdministrative.mock.callCount();
    assert.equal((await recheck()).state,"SIGN_PENDING");
    assert.equal(inspectCentral.mock.callCount(),1);
    assert.equal(sends,1);
    await post(manual);
    const [lateCentralNotice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [manualKey])).rows;
    assert.equal(lateCentralNotice.needsReview,false);
    assert.equal((await current()).state,"SIGN_PENDING");
    finished=true;
    await post({code:signature.code,status:"FINISH"});
    assert.equal((await current()).state,"SIGNED");
    assert.equal(openReceipt(await current()).administrativeFace.centralPortalReview,true);
    assert.equal(inspectAdministrative.mock.callCount(),ordinaryReads);
    assert.equal(sends,1);
    await administrativeFixture(true,true);
    providerDigest=digest("resultado diferente");
    assert.equal((await recheck()).state,"REVIEW");
    assert.equal(sends,0);
    providerDigest=administrativeDigest;
    await administrativeFixture(true,true);
    await post({...manual,status:"BLOCKED",signals:[{severity:"ALERT"}]},false);
    assert.equal((await recheck()).state,"REVIEW");
    assert.equal(sends,0);

    // Si AUCO informa un rechazo de la firma, exige FINISH autenticado
    // del documento y la decisión administrativa todavía vigente.
    const reviewed = await administrativeFixture();
    assert.equal((await recheck()).state, "SIGN_PENDING");
    const at = reviewed.identityAt;
    trail = { priorRejection: true, rejectedAt: at + 1, readAt: at + 2, signedAt: at + 3 };
    finished = true;
    assert.equal((await recheck()).state, "SIGN_PENDING");
    await post({ code: signature.code, status: "FINISH" }, false);
    assert.equal((await recheck()).state, "SIGNED");
    assert.equal(openReceipt(await current()).priorRejection, true);
    assert.equal(sends, 1);
    await post(newManual);
    const [lateSignedNotice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [newManualKey])).rows;
    assert.equal(lateSignedNotice.needsReview, false);
    assert.equal((await current()).state, "SIGNED");
    assert.equal(sends, 1);

    // Un resultado cambiado o una alerta adicional conserva el bloqueo.
    await administrativeFixture();
    providerDigest = digest("otra decisión");
    assert.equal((await recheck()).state, "REVIEW");
    assert.equal(sends, 0);
    providerDigest = administrativeDigest;
    await administrativeFixture();
    await post({ ...newManual, signals: [{ severity: "ALERT" }] }, false);
    assert.equal((await recheck()).state, "REVIEW");
    assert.equal(sends, 0);

    const firstReview = await administrativeFixture(true);
    assert.equal(firstReview.administrativeFace.sourceRevision, 3);
    assert.equal((await recheck()).state, "SIGN_PENDING");
    assert.equal(sends, 1);
    await post(manual);
    const [lateFirstNotice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [manualKey])).rows;
    assert.equal(lateFirstNotice.needsReview, false);
    invalidPdf = finished = true;
    await post({ code: signature.code, status: "FINISH" });
    assert.equal((await current()).state, "REVIEW");
    invalidPdf = false;
    assert.equal((await recheck()).state, "SIGNED");
    assert.equal((await verifiedDraft()).signedHash, digest(signed));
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

  await t.test("una validación manual de Guardián concilia por webhook y envía un único folio", async t => {
    await setup("FACE_PENDING");
    const signals = [{code:"ALERT_FACE",severity:"ALERT"}];
    const proof = digest("guardian-live-proof");
    const readsGuardian = t.mock.method(api,"inspectGuardianManualFace",async (input,contactAt,noticeAt,blocked,validated) => {
      assert.equal(input.code,receipt.face);
      assert.equal(input.phone,receipt.phone);
      assert.equal(contactAt,receipt.contactAuthorizedAt);
      assert.ok(noticeAt>=contactAt);
      assert.equal(blocked,digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"));
      assert.equal(validated,hooks.guardianManualFaceKey(faceHash));
      return proof;
    });
    await post({...manual,status:"BLOCKED",signals});
    assert.equal((await current()).state,"REVIEW");
    assert.equal(sends,0);
    await post({...manual,signals});
    const row=await current(), saved=openReceipt(row);
    assert.equal(row.state,"SIGN_PENDING");
    assert.equal(saved.administrativeFace.source,"AUCO");
    assert.equal(saved.administrativeFace.actorId,undefined);
    assert.equal(saved.administrativeFace.digest,proof);
    assert.equal(sends,1);
    assert.ok(readsGuardian.mock.callCount()>=2);
    await post({...manual,signals});
    assert.equal(sends,1);
  });
  await t.test("la revisión nominal de Guardián en el portal vuelve a comprobar la misma prueba antes de enviar y firmar", async t => {
    const signals = [{code:"ALERT_FACE",severity:"ALERT"}];
    const proof = digest("guardian-portal-live-proof");
    let liveProof = proof;
    const portalReads = t.mock.method(api,"inspectGuardianPortalFace",async (input,contactAt,noticeAt,blocked,validated) => {
      assert.equal(input.code,receipt.face);
      assert.equal(input.phone,receipt.phone);
      assert.equal(contactAt,receipt.contactAuthorizedAt);
      assert.ok(noticeAt>=contactAt);
      assert.equal(blocked,digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"));
      assert.equal(validated,hooks.guardianManualFaceKey(faceHash));
      return liveProof;
    });
    async function nominalGuardianFixture() {
      await setup("FACE_PENDING");
      const beforePortalReads = portalReads.mock.callCount();
      await post({...manual,status:"BLOCKED",signals});
      await post({...manual,signals});
      const held = await current();
      assert.equal(held.state,"REVIEW");
      assert.equal(held.revision,3);
      assert.equal(sends,0);
      assert.equal(portalReads.mock.callCount(),beforePortalReads,"el webhook no usa la prueba nominal");
      const { rows:notices } = await db.query('SELECT "eventKey",status,"receivedAt" FROM "AucoWebhookInbox" ORDER BY "receivedAt"');
      const [blocked,validated] = notices;
      assert.equal(blocked.status,"BLOCKED");
      assert.equal(validated.status,"VALIDATED");
      const reviewedAt = Date.now();
      const guardianReview = { blockedEventKey:blocked.eventKey,validatedEventKey:validated.eventKey,
        blockedAt:blocked.receivedAt.getTime(),validatedAt:validated.receivedAt.getTime() };
      const approved = { ...openReceipt(held),identityAt:reviewedAt,recheckedBy:actor,
        administrativeFace:{digest:proof,actorId:actor,sourceRevision:3,reviewedAt,
          reason:"Se comprobó la revisión de Guardián en el portal de AUCO",attributed:true,guardianPortalReview:true,guardianReview} };
      await db.query('UPDATE "AucoWebhookInbox" SET "needsReview"=FALSE');
      const row = {...held,state:"FACE_APPROVED",revision:held.revision+1};
      await db.query('UPDATE "AucoFactoryProcess" SET state=$1,revision=$2,sealed=$3',
        [row.state,row.revision,record.sealReceipt(row,approved)]);
      await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)',[id,row.revision,row.state]);
      assert.equal(record.matchesAdministrativeFace(row,approved,proof),true);
      return approved;
    }
    const approved = await nominalGuardianFixture();
    assert.equal((await recheck()).state,"SIGN_PENDING");
    assert.equal(sends,1);
    await post({...manual,signals});
    assert.equal(sends,1);
    finished = true;
    await post({code:signature.code,status:"FINISH"});
    assert.equal((await current()).state,"SIGNED");
    assert.deepEqual(openReceipt(await current()).administrativeFace,approved.administrativeFace);
    assert.equal((await verifiedDraft()).signedHash,digest(signed));
    assert.equal(sends,1);
    for (const result of [null,digest("cambió la revisión")]) {
      await nominalGuardianFixture();
      liveProof = result;
      assert.equal((await recheck()).state,"REVIEW");
      assert.equal(sends,0);
      liveProof = proof;
    }
    await nominalGuardianFixture();
    assert.equal((await recheck()).state,"SIGN_PENDING");
    liveProof = digest("cambió antes de firmar");
    finished = true;
    await post({code:signature.code,status:"FINISH"});
    assert.equal((await current()).state,"REVIEW");
    assert.equal((await verifiedDraft()).signed,false);
    assert.equal(sends,1);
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
