import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Separate JS realm with a synthetic environment and an in-memory fetch only.
function compile(name) {
  const path = new URL("../lib/auco/" + name + ".ts", import.meta.url);
  return ts.transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}
const clientSource = compile("client");
const configSource = compile("config");
const api = "https://api.auco.ai/v1.5/ext";
const keys = { puk: "puk_" + "q".repeat(32), prk: "prk_" + "p".repeat(32), creator: "owner@demo.local" };
const person = { reference: "12345678-aaaa-42cd-b001-123456789abc", documentNumber: "123456789", name: "ANA PEÑA" };
const face = { ...person, code: "F".repeat(16) };
const contact = { email: "synthetic@demo.local", phone: "+573000000000" };
const position = Array.from({ length: 6 }, (_, i) => ({ page: i + 1, x: 0.065, y: 0.13, w: 227, h: 50 }));
const pdf = Buffer.from("%PDF-MOCK-ONLY");
const upload = { ...person, ...contact, position, documentName: "Folio ficticio", pdf };
const doc = { ...person, ...contact, code: "D".repeat(10), signerId: "AA",
  originalSha256: crypto.createHash("sha256").update(pdf).digest("hex") };
const url = "https://documents.auco.ai/mock.pdf?token=NOT_FOR_LOGGING";
const ocr = { givenNames: "ANA", surname: "PENA", name: "ANA PENA", fullName: "PEÑA ANA", documentNumber: "123.456.789" };
const ok = { successful: true, date: "2026-01-01T10:30:00Z", identificationCardData: ocr };
const participant = { id: doc.signerId, name: person.name, ...contact };

function mock() {
  const calls = [];
  const env = {
    NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
    AUCO_PRODUCTION_ENABLED: "true", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true",
    AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook",
  };
  const data = {
    country: "CO", platform: "web", identificationType: "CC", identificationNumber: person.documentNumber,
    email: keys.creator, name: person.name, custom: { reference: person.reference }, status: "APPROVED",
    validationTypes: ["photo", "identification", "identificationBack"], hash: "mock-hash",
    attempts: [ok], ocrData: ocr,
  };
  const document = { code: doc.code, url, status: "FINISH", signProfile: [{ ...participant, status: "FINISH" }] };
  const roadmap = { documentCode: doc.code, participants: [{ id: doc.signerId, role: "SIGN" }],
    activityLog: [{ participant: doc.signerId, action: "PARTICIPANT_SIGN" }] };
  const replies = { "POST /veriface": { code: face.code }, "GET /veriface": data,
    "POST /document/upload": { document: doc.code, signProfile: [participant] },
    "GET /document": document, "GET /document/roadmap": roadmap };
  const process = { env, versions: { node: "test" } };
  const config = {};
  runInNewContext(configSource, { exports: config, process });
  const exports = {};
  runInNewContext(clientSource, {
    exports, process, URL, Uint8Array, AbortSignal, TextDecoder,
    require(name) {
      if (name === "node:crypto") return crypto;
      if (name === "node:buffer") return { Buffer };
      if (name === "server-only") return {};
      if (name === "./config") return config;
      throw Error("Unexpected dependency");
    },
    async fetch(address, init) {
      const endpoint = init.method + " " + address.pathname.slice("/v1.5/ext".length);
      const body = init.body && JSON.parse(init.body);
      calls.push({ ...init, body, url: address.href });
      if (endpoint === "POST /document/upload") document.custom = body.custom;
      const response = replies[endpoint];
      if (response instanceof Error) throw response;
      return response instanceof Response ? response : Response.json(response);
    },
  });
  const make = exports.createAucoCreditClient;
  return { make, client: make(keys), env, calls, data, replies, document, roadmap };
}

test("solo producción habilitada en el servicio web, incluso al reutilizar el cliente", async () => {
  for (const override of [
    { NODE_ENV: "development" }, { RAILWAY_ENVIRONMENT_NAME: "staging" },
    { RAILWAY_SERVICE_NAME: "other" }, { AUCO_STAGE_ENABLED: "true" },
    { AUCO_PRODUCTION_ENABLED: "false" }, { AUCO_PRODUCTION_WEBHOOKS_ENABLED: undefined },
    { AUCO_PRODUCTION_WEBHOOK_URL: "https://other.invalid" }, { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
  ]) {
    const { client, env, make, calls } = mock();
    Object.assign(env, override);
    assert.throws(() => make(keys), /AUCO_DISABLED/);
    await assert.rejects(client.createFace(person), /AUCO_DISABLED/);
    assert.equal(calls.length, 0);
  }
});

test("AucoFace independiente, un PDF con seis marcas, selfie y sin envíos automáticos", async () => {
  const { client, calls } = mock();
  assert.equal((await client.createFace({ ...person, ...contact })).code, face.code);
  assert.equal((await client.getFace(face)).status, "APPROVED");
  const receipt = await client.uploadDocument({ ...upload, notification: true, readers: [contact], code: "ignore" });
  assert.equal(receipt.code, doc.code);
  assert.equal(receipt.signerId, doc.signerId);
  const signed = await client.getDocument(doc);
  assert.equal(signed.status, "FINISH");
  assert.equal(signed.signerStatus, "FINISH");
  assert.equal(signed.url, url);
  assert.equal((await client.getRoadmap(doc)).signed, true);
  assert.deepEqual(calls.map(c => c.url), [
    "/veriface", "/veriface?code=" + face.code, "/document/upload",
    "/document?code=" + doc.code, "/document/roadmap?code=" + doc.code,
  ].map(path => api + path));
  for (const call of calls) {
    assert.equal(call.headers.Authorization, call.method === "GET" ? keys.puk : keys.prk);
    assert.equal(call.redirect, "error");
    assert.equal(call.credentials, "omit");
    assert.equal(call.cache, "no-store");
  }
  assert.deepEqual(calls[0].body, {
    email: keys.creator, name: person.name, platform: "web", country: "CO", type: "CC",
    identification: person.documentNumber, validationTypes: ["photo", "identification", "identificationBack"],
    custom: { reference: person.reference },
  });
  const { custom, ...body } = calls[2].body;
  assert.deepEqual(body, { email: keys.creator, name: upload.documentName, file: pdf.toString("base64"), notification: false,
    signProfile: [{ name: person.name, ...contact, role: "SIGNER", notification: false,
      camera: true, otpCode: false, options: { camera: "photo" }, position }] });
  assert.equal(custom.reference, person.reference);
  assert.match(custom.signerBinding, /^[a-f0-9]{64}$/);
});

test("no aprueba validación manual, incompleta, contradictoria, en alerta o suplantada", async () => {
  const { client, replies, data } = mock();
  const older = { date: "2026-01-01T10:29:00Z", successful: false };
  for (const patch of [
    { status: "VALIDATED" }, { emailValidated: keys.creator }, { hash: "" },
    { validationTypes: ["photo", "identification"] }, { attempts: [] }, { ocrData: {} },
    { attempts: [{ ...ok, date: undefined }] }, { attempts: [{ ...ok, identificationCardData: null }] },
    { attempts: [{ ...ok, errorMessages: ["FAILED"] }] }, { attempts: [ok, ok] },
    { attempts: [ok, { ...older, date: ok.date }] }, { attempts: [ok, { ...older, signals: [{ severity: "REPORT" }] }] },
    { signals: [{ severity: "ALERT" }] }, { signals: [{ severity: "OTHER" }] },
    { ocrData: { ...ocr, documentNumber: "123.456.780" } }, { ocrData: { ...ocr, fullName: "PENA ANA" } },
    { ocrData: { documentNumber: person.documentNumber }, attempts: [{ ...ok,
      identificationCardData: { documentNumber: person.documentNumber } }] },
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    assert.equal((await client.getFace(face)).status, "REVIEW");
  }
  for (const patch of [{ custom: {} }, { code: "WRONG" }, { name: "ANA PENA" }, { identificationNumber: "987654321" }]) {
    replies["GET /veriface"] = { ...data, ...patch };
    await assert.rejects(client.getFace(face), /AUCO_MISMATCH/);
  }
  replies["GET /veriface"] = { ...data, attempts: [ok, older] };
  const result = await client.getFace(face);
  assert.equal(result.status, "APPROVED");
  assert.equal(result.approvedAt, Date.parse(ok.date));
  assert.deepEqual(Object.keys(result).sort(), ["approvedAt", "status"]);
});

test("liga la evidencia al original y firmante, rechaza otros orígenes y exige trazabilidad inequívoca", async () => {
  const { client, document, roadmap } = mock();
  await client.uploadDocument(upload);
  for (const change of [{ originalSha256: "f".repeat(64) }, { documentNumber: "987654321" }, { signerId: "BB" }]) {
    await assert.rejects(client.getDocument({ ...doc, ...change }), /MISMATCH/);
  }
  for (const address of ["https://documents-stage.auco.ai/pdf", "http://documents.auco.ai/pdf",
    "https://documents.auco.ai.other.invalid/pdf", "https://user@documents.auco.ai/pdf", "https://documents.auco.ai/pdf#ref"]) {
    document.url = address;
    await assert.rejects(client.getDocument(doc), /AUCO_URL/);
  }
  document.url = url;
  document.signProfile[0].camera = false;
  await assert.rejects(client.getDocument(doc), /AUCO_SIGNER_CONFIG/);
  for (const action of ["PARTICIPANT_SIGN", "UPDATE_SIGNER", "PARTICIPANT_REJECT", "CANCEL_SIGN", "UNKNOWN"]) {
    roadmap.activityLog.push({ participant: doc.signerId, action });
    const status = await client.getRoadmap(doc);
    assert.equal(status.signed, false);
    assert.equal(status.review, true);
    roadmap.activityLog.pop();
  }
  roadmap.activityLog = [];
  assert.equal((await client.getRoadmap(doc)).signed, false);
});

test("rechaza datos de ensayo y posiciones inválidas antes del POST y nunca reintenta altas inciertas", async () => {
  const { client, calls, replies } = mock();
  for (const patch of [{ phone: "+12025550153" }, { email: "firmante@example.com" },
    { position: position.slice(1) }, { position: [...position].reverse() }, { position: Array(6).fill(position[0]) }]) {
    await assert.rejects(client.uploadDocument({ ...upload, ...patch }), /AUCO_INPUT/);
  }
  assert.equal(calls.length, 0);
  const failures = [new Error("DO_NOT_LOG"), Response.json({ detail: "DO_NOT_LOG" }, { status: 500 }),
    new Response("DO_NOT_LOG", { status: 302 }), Response.json({ body: "a".repeat(1024 * 1024) }),
    Response.json({ wrong: "DO_NOT_LOG" })];
  for (const response of failures) {
    replies["POST /document/upload"] = response;
    await assert.rejects(client.uploadDocument(upload), err =>
      /^AUCO_(UNAVAILABLE|HTTP_\d+|CREATION_SCHEMA|SCHEMA)$/.test(err.message));
  }
  assert.equal(calls.length, failures.length);
});
