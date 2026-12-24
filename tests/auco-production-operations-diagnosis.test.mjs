import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const [record, evidence, states, hooks, errors] = await Promise.all([
  load("auco/record"), load("auco/evidence"), load("auco/solicitud-state"),
  load("auco/production-webhook"), load("credit-approval-errors"),
]);

function compile(path, dependencies) {
  const location = new URL("../" + path + ".ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(location, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, { exports, Response, URL, require(name) {
    assert.ok(Object.hasOwn(dependencies, name), "Dependencia inesperada " + name);
    return dependencies[name];
  } }, { filename: fileURLToPath(location) });
  return exports;
}

class CaseNotFound extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}

test("diagnostica con recibos y avisos canónicos sin publicar evidencia ni ordenar envíos", async t => {
  const storage = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = randomBytes(32).toString("base64url");
  const pg = new PGlite();
  t.after(async () => {
    if (storage === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = storage;
    await pg.close();
  });
  t.mock.method(globalThis, "fetch", () => assert.fail("El diagnóstico no consulta un proveedor"));
  await pg.exec(`
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "clienteDocumento" text, imei text, payload jsonb, estado text,
      "currentStep" integer, "creditoId" integer, "expiresAt" timestamptz, "createdAt" timestamptz DEFAULT now(), "withdrawalRequestedAt" timestamptz
      );
    CREATE TABLE "AucoFactoryProcess" ("draftId" integer PRIMARY KEY, "processUuid" uuid, "creditoId" integer,
      state text, revision integer, sealed text, "completedAt" timestamptz,
      "ticketHash" text, "mobileHash" text, "faceHash" text, "docHash" text);
    CREATE TABLE "AucoWebhookInbox" ("eventKey" text PRIMARY KEY, kind text, status text,
      "processHash" text, finished boolean, "needsReview" boolean, "receivedAt" timestamptz DEFAULT now());
  `);
  const id = 71;
  const source = { id, usuarioId: 22, vendedorId: null, sedeId: 3, clienteDocumento: "1000000001",
    imei: "311111111111111", payload: { clienteNombre: "Nombre Sintético", clienteTelefono: "3000000000" } };
  const contactAt = Date.now() - 3000;
  const face = "F".repeat(16);
  const docHash = record.digest("document:private-doc-code");
  const baseRow = { draftId: id, processUuid: "12345678-aaaa-42cd-b001-123456789abc",
    creditoId: null, state: "REVIEW", revision: 3, sealed: null, completedAt: null,
    ticketHash: null, mobileHash: null, faceHash: record.digest("veriface:" + face), docHash: null };
  const baseReceipt = { startedAt: contactAt, contactAuthorizedAt: contactAt, actorId: 22, fingerprint: record.fingerprint(source),
    channel: "whatsapp", face, documentNumber: source.clienteDocumento, fullName: source.payload.clienteNombre,
    email: "firmante@example.invalid", phone: "+573000000000", snapshot: source.payload };
  const original = { folio: "FC-SYNTHETIC", bytes: "PDF-MOCK", name: "private-pdf", sha: "private-sha" };
  const signature = { code: "private-doc-code", signerId: "11" };
  await pg.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","vendedorId","sedeId","clienteDocumento",imei,payload,estado,"currentStep")
    VALUES ($1,$2,$3,$4,$5,$6,$7,'ABIERTO',4)`,
  [id, source.usuarioId, source.vendedorId, source.sedeId, source.clienteDocumento, source.imei, source.payload]);
  const prisma = { async $queryRawUnsafe(sql, ...args) {
    assert.match(sql.trimStart(), /^SELECT /i);
    assert.doesNotMatch(sql, /\b(?:UPDATE|INSERT|DELETE)\b/i);
    return (await pg.query(sql, args)).rows;
  } };
  let provider = "AUCO";
  let signatureStatus = "TECHNICAL_ERROR";
  const { readAucoOperationsDiagnosis } = compile("lib/auco/operations-diagnosis", {
    "server-only": {}, "@/lib/prisma": { default: prisma },
    "@/lib/approval-operations-read": {
      OperationalCaseReadError: CaseNotFound,
      async getOperationalCase(kind, selected, db) {
        assert.equal(kind, "DRAFT");
        assert.equal(selected, id);
        assert.equal(db, prisma);
        return { signature: { provider, status: signatureStatus }, ...source };
      },
    },
    "./record": record, "./evidence": evidence, "./solicitud-state": states,
  });
  async function set({ row = {}, receipt = {} } = {}) {
    await pg.exec('TRUNCATE "AucoFactoryProcess", "AucoWebhookInbox"');
    const current = { ...baseRow, ...row };
    const sealed = record.sealReceipt(current, { ...baseReceipt, ...receipt });
    await pg.query(`INSERT INTO "AucoFactoryProcess" VALUES ($1,$2,NULL,$3,$4,$5,$6,NULL,NULL,$7,$8)`,
      [id, current.processUuid, current.state, current.revision, sealed, current.completedAt, current.faceHash, current.docHash]);
    return current;
  }
  async function notice(status, options = {}) {
    const { kind = "veriface", hash = baseRow.faceHash, key = record.digest(status), finished = true,
      advisory = true } = options;
    await pg.query('INSERT INTO "AucoWebhookInbox" VALUES ($1,$2,$3,$4,$5,$6)', [key, kind, status, hash, finished, advisory]);
  }
  async function expect(code, action) {
    const result = await readAucoOperationsDiagnosis(id);
    assert.equal(result.code, code);
    assert.equal(result.action, action);
    assert.deepEqual(Object.keys(result).sort(), ["action", "code", "detail", "title"]);
    assert.doesNotMatch(JSON.stringify(result), /Nombre Sintético|1000000001|3000000000|example.invalid|private-|PDF-MOCK/);
  }

  await set({ row: { state: "FACE_PENDING" } });
  await expect("FACE_PENDING", "revalidate");
  await notice("VALIDATED", { key: hooks.manualFaceKey(baseRow.faceHash) });
  await expect("MANUAL_FACE", "revalidate");
  await notice("BLOCKED");
  await expect("AUCO_ALERT", "support");
  await notice("INVALIDATED");
  await expect("IDENTITY_INVALIDATION", "revalidate");
  await set();
  await notice("VALIDATED");
  await expect("AUCO_ALERT", "support");
  await set();
  await notice("BLOCKED", { key: hooks.captureBlockKey(baseRow.faceHash, true) });
  await expect("TECHNICAL_CAPTURE_BLOCK", "capture");

  await set();
  await notice("APPROVED", { advisory: false, key: record.digest(JSON.stringify([
    "auco-v1", "veriface", baseRow.faceHash, "APPROVED", true, "", false,
  ])) });
  await expect("NAME_REVIEW", "revalidate");
  await set({ receipt: { startedAt: contactAt - 86_400_000 } });
  await expect("FACE_INVITATION_EXPIRED", "capture");
  await set({ row: { state: "FACE_APPROVED" } });
  await expect("FACE_APPROVED", "revalidate");
  for (const state of ["FACE_RESERVED", "REVIEW"]) {
    await set({ row: { state, faceHash: null }, receipt: { face: undefined } });
    await expect("FACE_DISPATCH_UNCONFIRMED", "support");
  }
  for (const state of ["SIGN_RESERVED", "REVIEW"]) {
    await set({ row: { state }, receipt: { original } });
    await expect("SIGN_DISPATCH_UNCONFIRMED", "support");
  }

  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature } });
  await expect("SIGN_PENDING", "remind");
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature, signatureDelivery: { channel: "email" } } });
  await expect("SIGN_PENDING", "verify");
  assert.match((await readAucoOperationsDiagnosis(id)).detail, /correo electrónico registrado/);
  await notice("NOTIFICATION", { kind: "document", hash: docHash, finished: null, advisory: false });
  await expect("VERIFY_EXISTING_PDF", "verify");
  await notice("FINISH", { kind: "document", hash: docHash, finished: null, advisory: false });
  await expect("VERIFY_EXISTING_PDF", "verify");
  await pg.query('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now() WHERE id=$1', [id]);
  await expect("WITHDRAWAL_PENDING", "none");
  await pg.query('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=NULL WHERE id=$1', [id]);
  await notice("REJECTED", { kind: "document", hash: docHash, finished: null });
  await expect("SIGN_REJECTED", "verify");
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature } });
  await notice("EXPIRED", { kind: "document", hash: docHash, finished: null });
  await expect("SIGN_EXPIRED", "support");
  for (const [stage, code] of [["DOWNLOAD", "PDF_DOWNLOAD_REVIEW"], ["INTEGRITY", "PDF_INTEGRITY_REVIEW"],
    ["CERTIFICATE_LAYOUT", "PDF_CERTIFICATE_REVIEW"]]) {
    await set({ row: { docHash }, receipt: { original, signature, pdfReview: stage } });
    await notice("FINISH", { kind: "document", hash: docHash, finished: null, advisory: false });
    await expect(code, "verify");
    await notice("BLOCKED", { kind: "document", hash: docHash, finished: null });
    await expect("AUCO_ALERT", "support");
  }
  await set({ row: { docHash }, receipt: { original, signature, folioRedirect: { status: "RESERVED" } } });
  await expect("CANCELLATION_UNCONFIRMED", "verify");
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: {
    original, signature, signatureReminder: { status: "UNCERTAIN" },
  } });
  await expect("REMINDER_UNCONFIRMED", "verify");
  await set({ receipt: { fingerprint: record.digest("draft-anterior") } });
  await expect("DRAFT_CHANGED", "support");
  signatureStatus = "SIGNED";
  await set({ row: { state: "SIGNED", docHash, completedAt: new Date() }, receipt: { original, signature, signed: {} } });
  await expect("SIGNED", "none");
  provider = "FIRMA_SEGURO";
  await assert.rejects(readAucoOperationsDiagnosis(id), error => error.status === 404);
});

test("la ruta exige sesión nominal y devuelve solo el diagnóstico privado", async () => {
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  let authenticated = true;
  const requests = [];
  const result = { code: "VERIFY_EXISTING_PDF", title: "Firma", detail: "Verifica el PDF.", action: "verify" };
  const route = compile("app/api/aprobaciones/centro/auco/[id]/diagnostico/route", {
    "@/lib/analyst-center-http": {
      analystCenterPrivateHeaders: headers,
      async requireAnalystCenterActor() {
        if (!authenticated) throw new errors.CreditApprovalError("UNAUTHORIZED", "Inicia sesión", 401);
      },
      analystCenterQuery(request) {
        if (new URL(request.url).search) throw new errors.CreditApprovalError("INVALID_REQUEST", "Consulta inválida", 400);
      },
      analystCenterErrorResponse: error => Response.json({ error: error.message }, { status: error.status, headers }),
    },
    "@/lib/credit-approval-errors": errors,
    "@/lib/auco/operations-diagnosis": { async readAucoOperationsDiagnosis(id) { requests.push(id); return result; } },
  });
  const request = (id, query = "") => route.GET(new Request("https://example.invalid/diagnostico" + query),
    { params: Promise.resolve({ id }) });
  assert.equal(route.POST, undefined);
  authenticated = false;
  assert.equal((await request("71")).status, 401);
  authenticated = true;
  assert.equal((await request("071")).status, 400);
  assert.equal((await request("71", "?case=72")).status, 400);
  assert.deepEqual(requests, []);
  const response = await request("71");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), headers["Cache-Control"]);
  assert.deepEqual(await response.json(), result);
  assert.deepEqual(requests, [71]);
});
