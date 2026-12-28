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
const [record, evidence, states, hooks, errors, controls, roles, allies] = await Promise.all([
  load("auco/record"), load("auco/evidence"), load("auco/solicitud-state"),
  load("auco/production-webhook"), load("credit-approval-errors"),
  load("auco/operations-control"), load("roles"), load("aliados"),
]);

function compile(path, dependencies) {
  const location = new URL("../" + path + ".ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(location, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, { exports, Response, URL, Buffer, TextDecoder, require(name) {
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
    CREATE TABLE "AucoFactoryAudit" ("draftId" integer, revision integer, state text, PRIMARY KEY ("draftId",revision));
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
  const { readAucoOperationsDiagnosis, readAucoOperationsContext, sameAucoOperationsContext } = compile("lib/auco/operations-diagnosis", {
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
    "./record": record, "./evidence": evidence, "./solicitud-state": states, "./operations-control": controls,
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
      advisory = true, receivedAt = new Date() } = options;
    await pg.query('INSERT INTO "AucoWebhookInbox" VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [key, kind, status, hash, finished, advisory, receivedAt]);
  }
  async function expect(code, action, central = false) {
    const result = await readAucoOperationsDiagnosis(id, prisma, central);
    assert.equal(result.code, code);
    assert.equal(result.action, action);
    assert.deepEqual(Object.keys(result).sort(), ["action", "code", "control", "detail", "title"]);
    assert.deepEqual(Object.keys(result.control).sort(), ["central", "channel", "draftId", "hasDocument", "identity",
      "limit", "paused", "phase", "reservations", "revision", "signature"]);
    assert.equal(controls.isAucoControl(result.control, id), true);
    assert.equal(controls.isAucoControl(result.control, id + 1), false);
    assert.equal(result.control.central, central);
    assert.equal(result.control.limit, 2);
    assert.doesNotMatch(JSON.stringify(result), /Nombre Sintético|1000000001|3000000000|311111111111111|example.invalid|private-|PDF-MOCK|FC-SYNTHETIC|FFFFFFFF|[a-f0-9]{64}|12345678-aaaa|https?:|@/i);
    return { ...result.control, ...controls.planAucoOperations(result.control, result.code) };
  }

  await set({ row: { state: "READY", faceHash: null, revision: 0 }, receipt: { face: undefined,channel:undefined } });
  await pg.exec(`INSERT INTO "AucoFactoryAudit" VALUES (72,1,'FACE_RESERVED')`);
  const initial = await expect("FACE_NOT_STARTED", "none");
  assert.equal(initial.reservations, 0);
  assert.deepEqual(initial.tools, ["initial"]);
  await pg.exec(`INSERT INTO "AucoFactoryAudit" VALUES (71,1,'FACE_RESERVED'),(71,2,'FACE_PENDING')`);
  await set({ row: { state: "FACE_PENDING" } });
  const pending = await expect("FACE_PENDING", "revalidate");
  assert.equal(pending.phase, "FACE_PENDING");
  assert.equal(pending.identity, "PENDING");
  assert.equal(pending.signature, "NONE");
  assert.equal(pending.channel, "WHATSAPP");
  assert.equal(pending.reservations, 1);
  assert.ok(pending.tools.includes("capture"));
  const before=await readAucoOperationsContext(id,prisma,true);
  assert.equal(await sameAucoOperationsContext(before.row,prisma),true);
  await notice("VALIDATED", { key: hooks.manualFaceKey(baseRow.faceHash) });
  assert.equal(await sameAucoOperationsContext(before.row,prisma),false);
  await expect("MANUAL_FACE", "revalidate");
  await notice("BLOCKED");
  await expect("AUCO_ALERT", "support");
  await notice("INVALIDATED");
  const invalidation = await expect("IDENTITY_INVALIDATION", "revalidate", true);
  assert.deepEqual(invalidation.tools, []);
  assert.equal(invalidation.check, "face");
  // A pending invitation with a contradictory notice cannot offer a fresh capture.
  // Once the first invitation is blocked, Central can consult the recovery endpoint.
  await set({ row: { state: "BLOCKED" } });
  await notice("BLOCKED", { key: hooks.captureBlockKey(baseRow.faceHash, true), receivedAt: new Date(contactAt + 500) });
  await notice("INVALIDATED", { key: record.digest(JSON.stringify(["auco-v1", "veriface", baseRow.faceHash,
    "INVALIDATED", true, "", true])), receivedAt: new Date(contactAt + 1000) });
  const blockedInvalidation = await expect("IDENTITY_INVALIDATION", "revalidate", true);
  assert.deepEqual(blockedInvalidation.tools, ["capture"]);
  assert.equal(blockedInvalidation.mixedOnly, true);
  const analystInvalidation = await expect("IDENTITY_INVALIDATION", "revalidate");
  assert.deepEqual(analystInvalidation.tools, []);
  assert.equal(analystInvalidation.mixedOnly, false);
  await set({ receipt: { identityRejection: { reason: "INVALIDATED" } } });
  const invalidated = await expect("IDENTITY_REJECTED", "none", true);
  assert.equal(invalidated.identity, "INVALIDATED");
  assert.equal(invalidated.check, null);
  assert.deepEqual(invalidated.tools, []);
  await set();
  await notice("VALIDATED");
  await expect("AUCO_ALERT", "support");
  const guardianBlocked = record.digest("finser.auco.blocked-face-alert.v1:" + baseRow.faceHash + ":1");
  const guardianValidated = record.digest("finser.auco.manual-face-alert.v1:" + baseRow.faceHash);
  const guardianBlock = receivedAt => notice("BLOCKED", { key: guardianBlocked, receivedAt });
  const guardianDecision = receivedAt => notice("VALIDATED", { key: guardianValidated, receivedAt });
  const blockedAt = new Date(contactAt + 500);
  const validatedAt = new Date(contactAt + 1000);
  await set();
  await guardianBlock(blockedAt);
  assert.equal((await expect("AUCO_ALERT", "support")).check, null);
  await guardianDecision(validatedAt);
  assert.deepEqual((await expect("AUCO_ALERT", "revalidate", true)).tools, ["guardian"]);
  const guardian = await expect("AUCO_ALERT", "revalidate");
  assert.equal(guardian.check, "face");
  assert.equal(guardian.identity, "NOTICE");
  assert.deepEqual(guardian.tools, []);
  await notice("BLOCKED", { key: record.digest("otra alerta") });
  assert.equal((await expect("AUCO_ALERT", "support")).check, null);
  await set();
  await guardianBlock(validatedAt);
  await guardianDecision(blockedAt);
  assert.equal((await expect("AUCO_ALERT", "support")).check, null);
  await set();
  await notice("BLOCKED", { key: hooks.captureBlockKey(baseRow.faceHash, true) });
  assert.ok((await expect("TECHNICAL_CAPTURE_BLOCK", "capture")).tools.includes("capture"));
  await pg.exec(`INSERT INTO "AucoFactoryAudit" VALUES (71,3,'REVIEW'),(71,4,'FACE_RESERVED')`);
  const exhausted = await expect("TECHNICAL_CAPTURE_BLOCK", "capture", true);
  assert.equal(exhausted.reservations, 2);
  assert.ok(!exhausted.tools.includes("capture"));
  await pg.exec(`DELETE FROM "AucoFactoryAudit" WHERE "draftId"=71 AND revision>2`);

  const approve = () => notice("APPROVED", { advisory: false, key: record.digest(JSON.stringify([
    "auco-v1", "veriface", baseRow.faceHash, "APPROVED", true, "", false,
  ])) });
  await set();
  await approve();
  assert.equal((await expect("NAME_REVIEW", "revalidate")).identity, "NOTICE");
  const cause = (code, revision = baseRow.revision) => ({ code, revision, detail: "private-technical-data" });
  for (const [code, action] of [
    ["PROVIDER_DATA_REVIEW", "revalidate"], ["PROVIDER_FORMAT_REVIEW", "support"],
    ["CONTRACT_BINDING_REVIEW", "support"], ["FACE_INVITATION_EXPIRED", "capture"],
  ]) {
    await set({ receipt: { reviewCause: cause(code) } });
    const plan = await expect(code, action);
    if (code === "CONTRACT_BINDING_REVIEW") {
      assert.equal(plan.check, null);
      assert.deepEqual(plan.tools, []);
    }
  }
  await set({ receipt: { reviewCause: cause("FACE_PROOF_REVIEW") } });
  await expect("FACE_REVIEW", "revalidate");
  await approve();
  assert.equal((await expect("FACE_PROOF_REVIEW", "revalidate")).identity, "NOTICE");
  await set({ receipt: { reviewCause: cause("AUCO_FACE_CONTACT_MISMATCH") } });
  await approve();
  const analyst = await expect("AUCO_FACE_CONTACT_MISMATCH", "support");
  const central = await expect("AUCO_FACE_CONTACT_MISMATCH", "support", true);
  assert.equal(analyst.identity, "NOTICE");
  assert.deepEqual(analyst.tools, []);
  assert.deepEqual(central.tools, ["contact"]);
  await notice("BLOCKED");
  assert.ok(!(await expect("AUCO_ALERT", "support", true)).tools.includes("contact"));
  for (const reviewCause of [cause("AUCO_FACE_CONTACT_MISMATCH", 2), cause("private-unsupported-reason")]) {
    await set({ receipt: { reviewCause } });
    await expect("FACE_REVIEW", "revalidate");
  }
  await set({ row: { state: "FACE_PENDING" }, receipt: { reviewCause: cause("AUCO_FACE_CONTACT_MISMATCH") } });
  await expect("FACE_PENDING", "revalidate");
  await pg.exec(`UPDATE "AucoFactoryProcess" SET sealed='invalid'`);
  const unreadable = await expect("RECEIPT_UNAVAILABLE", "support", true);
  assert.equal(unreadable.channel, "UNKNOWN");
  assert.deepEqual(unreadable.tools, []);
  await set({ receipt: { startedAt: contactAt - 86_400_000 } });
  await expect("FACE_INVITATION_EXPIRED", "capture");
  await set({ row: { state: "FACE_APPROVED" } });
  await expect("FACE_APPROVED", "revalidate");
  for (const state of ["FACE_RESERVED", "REVIEW"]) {
    await set({ row: { state, faceHash: null }, receipt: { face: undefined } });
    assert.deepEqual((await expect("FACE_DISPATCH_UNCONFIRMED", "support")).tools, []);
  }
  for (const state of ["SIGN_RESERVED", "REVIEW"]) {
    await set({ row: { state }, receipt: { original } });
    assert.deepEqual((await expect("SIGN_DISPATCH_UNCONFIRMED", "support")).tools, []);
  }

  for (const [code, action] of [
    ["SIGN_TRAIL_REVIEW", "verify"], ["SIGN_BLOCKED", "verify"], ["PROVIDER_DATA_REVIEW", "verify"],
    ["SIGN_EXPIRED", "support"], ["SIGN_REJECTED", "verify"],
  ]) {
    await set({ row: { docHash }, receipt: { identityAt: contactAt, original, signature, reviewCause: cause(code) } });
    const review = await expect(code, action);
    assert.equal(review.identity, "RECORDED");
    assert.equal(review.check, "pdf");
    assert.equal(review.tools.includes("capture"), false);
    if (code === "SIGN_TRAIL_REVIEW") {
      assert.ok(!review.tools.includes("email"));
      assert.ok((await expect(code, action, true)).tools.includes("email"));
    }
    if (code === "SIGN_EXPIRED" || code === "SIGN_REJECTED") {
      assert.equal(review.signature, code === "SIGN_EXPIRED" ? "EXPIRED" : "REJECTED");
      assert.deepEqual(review.tools, ["reactivate"]);
    }
    await notice("BLOCKED", { kind: "document", hash: docHash, finished: null });
    assert.deepEqual((await expect("AUCO_ALERT", "support", true)).tools, []);
  }
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature } });
  const whatsapp = await expect("SIGN_PENDING", "remind");
  assert.deepEqual(whatsapp.tools, ["remind", "redirect"]);
  assert.equal(whatsapp.signature, "WAIT");
  await pg.exec(`INSERT INTO "AucoFactoryAudit" VALUES (71,3,'FACE_RESERVED'),(71,4,'SIGN_RESERVED')`);
  const reminder = await expect("SIGN_PENDING", "remind");
  assert.equal(reminder.reservations, 2);
  assert.deepEqual(reminder.tools, ["remind"]);
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature, signatureDelivery: { channel: "email" } } });
  const email = await expect("SIGN_PENDING", "verify");
  assert.equal(email.signature, "WAIT");
  assert.equal(email.channel, "EMAIL");
  assert.deepEqual(email.tools, []);
  assert.match((await readAucoOperationsDiagnosis(id)).detail, /correo electrónico registrado/);
  await notice("NOTIFICATION", { kind: "document", hash: docHash, finished: null, advisory: false });
  await expect("VERIFY_EXISTING_PDF", "verify");
  await notice("FINISH", { kind: "document", hash: docHash, finished: null, advisory: false });
  await expect("VERIFY_EXISTING_PDF", "verify");
  await pg.query('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now() WHERE id=$1', [id]);
  const paused = await expect("WITHDRAWAL_PENDING", "none", true);
  assert.equal(paused.paused, true);
  assert.deepEqual(paused.tools, []);
  assert.equal(paused.check, null);
  await pg.query('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=NULL WHERE id=$1', [id]);
  await notice("REJECTED", { kind: "document", hash: docHash, finished: null });
  const finish = { kind: "document", hash: docHash, finished: null, advisory: false };
  const expectFinish = async () => {
    const plan = await expect("FINISH_REVIEW", "verify", true);
    assert.equal(plan.check, "pdf");
    assert.equal(plan.signature, "VERIFY");
    assert.deepEqual(plan.tools, []);
  };
  // A rejection received after a finish still rules out a new invitation.
  await expectFinish();
  for (const status of ["REJECT", "REJECTED", "EXPIRED", "VALIDATED"]) {
    await set({ row: { state: "BLOCKED", docHash }, receipt: { original, signature, identityAt: contactAt } });
    if (status === "VALIDATED") await notice(status, { key: hooks.manualFaceKey(baseRow.faceHash) });
    else await notice(status, { kind: "document", hash: docHash, finished: null });
    await notice("NOTIFICATION", finish);
    await notice("FINISH", { ...finish, hash: record.digest("other-document"), key: record.digest("other-finish") });
    const prior = status === "VALIDATED" ? "MANUAL_FACE" : status === "EXPIRED" ? "SIGN_EXPIRED" : "SIGN_REJECTED";
    await expect(prior, status === "EXPIRED" ? "support" : "verify");
    await notice("FINISH", finish);
    await expectFinish();
    await notice("BLOCKED", { kind: "document", hash: docHash, finished: null });
    assert.equal((await expect("AUCO_ALERT", "support")).check, null);
    await notice("INVALIDATED");
    assert.equal((await expect("IDENTITY_INVALIDATION", "support")).check, null);
  }
  for (const code of ["SIGN_REJECTED", "SIGN_EXPIRED"]) {
    await set({ row: { docHash }, receipt: { original, signature, reviewCause: cause(code) } });
    await notice("FINISH", finish);
    await expectFinish();
  }
  await set({ row: { docHash }, receipt: { original, signature } });
  await notice("REJECTED", { kind: "document", hash: docHash, finished: null });
  await notice("FINISH", { ...finish, advisory: true });
  assert.equal((await expect("AUCO_ALERT", "support")).check, null);
  await set({ row: { state: "SIGN_PENDING", docHash }, receipt: { original, signature } });
  await notice("EXPIRED", { kind: "document", hash: docHash, finished: null });
  await expect("SIGN_EXPIRED", "support");
  for (const status of ["ACCEPTED","RESERVED","UNCERTAIN"]) {
    const eventKey=record.digest("finser.auco.expired-document.v1:"+docHash);
    const noticeAt=Date.now();
    const notices=[{eventKey,status:"EXPIRED",noticeAt}];
    await set({row:{docHash},receipt:{original,signature,reactivationRequest:{status,notices}}});
    await notice("EXPIRED",{kind:"document",hash:docHash,finished:null,key:eventKey});
    await pg.query('UPDATE "AucoWebhookInbox" SET "receivedAt"=$1',[new Date(noticeAt)]);
    await expect(status==="ACCEPTED"?"REACTIVATED":"REACTIVATION_UNCONFIRMED","verify");
    await notice("FINISH", finish);
    await expectFinish();
    await notice("EXPIRED",{kind:"document",hash:docHash,finished:null,key:record.digest("alert!")});
    await expect("AUCO_ALERT","support");
  }
  for (const [stage, code] of [["DOWNLOAD", "PDF_DOWNLOAD_REVIEW"], ["INTEGRITY", "PDF_INTEGRITY_REVIEW"],
    ["CERTIFICATE_LAYOUT", "PDF_CERTIFICATE_REVIEW"]]) {
    await set({ row: { docHash }, receipt: { original, signature, pdfReview: stage } });
    await notice("FINISH", { kind: "document", hash: docHash, finished: null, advisory: false });
    await expect(code, "verify");
    await notice("REJECTED", { kind: "document", hash: docHash, finished: null });
    const held = await expect(code, "verify", true);
    assert.equal(held.signature, "VERIFY");
    assert.deepEqual(held.tools, []);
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
  const signed = await expect("SIGNED", "none");
  assert.equal(signed.signature, "VERIFIED");
  assert.deepEqual(signed.tools, []);
  provider = "FIRMA_SEGURO";
  await assert.rejects(readAucoOperationsDiagnosis(id), error => error.status === 404);
});

test("reactivar exige sesión nominal, mismo origen y confirmación sin cambiar el destinatario",async()=>{
  const origin="https://example.invalid";
  const headers={"Cache-Control":"private, no-store, max-age=0",Vary:"Cookie"};
  const actions=[];
  let authorized=false;
  const route=compile("app/api/aprobaciones/centro/auco/[id]/reactivar-folio/route",{
    "@/lib/analyst-center-http":{
      analystCenterPrivateHeaders:headers,
      async requireAnalystCenterActor(){
        if(!authorized)throw new errors.CreditApprovalError("FORBIDDEN","Cuenta personal requerida",403);
        return {id:18};
      },
      analystCenterErrorResponse:error=>Response.json({error:error.message},{status:error.status??500,headers}),
    },
    "@/lib/credit-approval-errors":errors,
    "@/lib/auco/config":{origin},
    "@/lib/auco/signature-reactivation":{
      async inspectAucoReactivation(id,actor){actions.push(["GET",id,actor]);return {available:true};},
      async reactivateAucoSignature(id,actor,input){actions.push(["POST",id,actor,input.reason]);return {message:"OK"};},
    },
  });
  const url=origin+"/71/reactivar-folio";
  const context={params:Promise.resolve({id:"71"})};
  const post=(patch={},extra={})=>route.POST(new Request(url,{
    method:"POST",headers:{"content-type":"application/json",origin,...extra},
    body:JSON.stringify({reason:"A solicitud del cliente",sameCustomer:true,confirm:true,suffix:"1234",
      proof:"1".repeat(13)+"."+"a".repeat(64),...patch}),
  }),context);
  assert.equal((await post()).status,403);
  assert.equal((await route.GET(new Request(url),context)).status,403);
  authorized=true;
  assert.equal((await post({},{origin:"https://other.invalid"})).status,403);
  assert.equal((await post({},{"sec-fetch-site":"cross-site"})).status,403);
  assert.equal((await route.GET(new Request(url+"?phone=0"),context)).status,400);
  for (const patch of [{sameCustomer:false},{confirm:false},{reason:"ok"},{proof:""},{suffix:"12"},
    {phone:"3000000000"},{actorId:42},{email:"other@example.invalid"},{reason:"x".repeat(5000)}]) {
    assert.equal((await post(patch)).status,400);
  }
  assert.deepEqual(actions,[]);
  assert.equal((await route.GET(new Request(url),context)).headers.get("cache-control"),headers["Cache-Control"]);
  assert.equal((await post()).status,200);
  assert.deepEqual(actions,[["GET",71,18],["POST",71,18,"A solicitud del cliente"]]);
});

test("la ruta exige sesión nominal y devuelve solo el diagnóstico privado", async () => {
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  let authenticated = true;
  const actor = { id: 28, nombre: "private-analyst" };
  let user = null;
  const requests = [];
  const result = { code: "VERIFY_EXISTING_PDF", title: "Firma", detail: "Verifica el PDF.", action: "verify" };
  const route = compile("app/api/aprobaciones/centro/auco/[id]/diagnostico/route", {
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => user },
    "@/lib/aliados": allies,
    "@/lib/roles": roles,
    "@/lib/analyst-center-http": {
      analystCenterPrivateHeaders: headers,
      async requireAnalystCenterActor() {
        if (!authenticated) throw new errors.CreditApprovalError("UNAUTHORIZED", "Inicia sesión", 401);
        return actor;
      },
      analystCenterQuery(request, accepted) {
        assert.equal(accepted.length, 0);
        if (new URL(request.url).search) throw new errors.CreditApprovalError("INVALID_REQUEST", "Consulta inválida", 400);
      },
      analystCenterErrorResponse: error => Response.json({ error: error.message }, { status: error.status, headers }),
    },
    "@/lib/credit-approval-errors": errors,
    "@/lib/auco/operations-diagnosis": { async readAucoOperationsDiagnosis(id, db, central) {
      assert.equal(db, undefined);
      requests.push([id, central]);
      return { ...result, control: { central } };
    } },
  });
  const request = (id, query = "") => route.GET(new Request("https://example.invalid/diagnostico" + query),
    { params: Promise.resolve({ id }) });
  assert.equal(route.POST, undefined);
  authenticated = false;
  assert.equal((await request("71")).status, 401);
  authenticated = true;
  assert.equal((await request("071")).status, 400);
  assert.equal((await request("71", "?case=72")).status, 400);
  assert.equal((await request("71", "?central=true")).status, 400);
  assert.equal((await request("71")).status, 401);
  user = { id: actor.id + 1, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
  assert.equal((await request("71")).status, 401);
  assert.deepEqual(requests, []);
  for (const [rolNombre, aliadoAccesoCodigo, central] of [
    ["ANALISTA_APROBACION", "FINSERPAY", false], ["ADMIN", "OTRO", false], ["ADMIN", "FINSERPAY", true],
  ]) {
    user = { ...actor, rolNombre, aliadoAccesoCodigo };
    const response = await request("71");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), headers["Cache-Control"]);
    assert.deepEqual(await response.json(), { ...result, control: { central } });
  }
  assert.deepEqual(requests, [[71, false], [71, false], [71, true]]);
});
