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
const whatsapp = { channel: "whatsapp", phone: contact.phone };
const whatsappFace = { ...face, ...whatsapp };
const whatsappUpload = { ...upload, ...whatsapp };
const whatsappDoc = { ...doc, ...whatsapp };
const whatsappAttempt = { ...ok,
  identificationCardFront: "https://evidence.invalid/front?temporary",
  identificationCardBack: "https://evidence.invalid/back?temporary",
  photo: "https://evidence.invalid/photo?temporary",
};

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

test("WhatsApp exige teléfono y canal válidos antes de cada solicitud", async () => {
  const { client, calls } = mock();
  for (const patch of [{ phone: undefined }, { phone: "573000000000" }, { phone: "+5730" },
    { phone: "+12025550153" }, { channel: "email" }, { channel: null }]) {
    await assert.rejects(client.createFace({ ...whatsappFace, ...patch }), /AUCO_INPUT/);
    await assert.rejects(client.getFace({ ...whatsappFace, ...patch }), /AUCO_INPUT/);
    await assert.rejects(client.uploadDocument({ ...whatsappUpload, ...patch }), /AUCO_INPUT/);
    await assert.rejects(client.getDocument({ ...whatsappDoc, ...patch }), /AUCO_INPUT/);
    await assert.rejects(client.getRoadmap({ ...whatsappDoc, ...patch }), /AUCO_INPUT/);
  }
  await assert.rejects(client.getDocument({ ...doc, signerId: "" }), /AUCO_INPUT/);
  await assert.rejects(client.getRoadmap({ ...whatsappDoc, signerId: "" }), /AUCO_INPUT/);
  assert.equal(calls.length, 0);
});

test("Solo una validación de WhatsApp en curso con cero intentos confirmados permite cambiar el destino", async () => {
  const { client, calls, replies, data } = mock();
  const pending = { ...data, platform: "whatsapp", phone: contact.phone, status: "INPROGRESS",
    attempts: [], validationTypes: undefined, hash: undefined, ocrData: undefined };
  for (const [patch, expected] of [
    [{}, true],
    [{ signals: [] }, true],
    [{ attempts: undefined }, false],
    [{ attempts: null }, false],
    [{ attempts: { length: 0 } }, false],
    [{ attempts: [{ successful: false }] }, false],
    [{ attempts: [whatsappAttempt] }, false],
    [{ signals: [{ severity: "INFO" }] }, false],
    [{ signals: [{ severity: "ALERT" }] }, false],
    [{ signals: {} }, false],
    [{ emailValidated: keys.creator }, false],
  ]) {
    replies["GET /veriface"] = { ...pending, ...patch };
    const result = await client.getFace(whatsappFace);
    assert.equal(result.status, "INPROGRESS");
    assert.equal(result.unused, expected);
    assert.deepEqual(Object.keys(result).sort(), ["status", "unused"]);
  }
  for (const status of ["BLOCKED", "EXPIRED", "INVALIDATED", "VALIDATED", "APPROVED", "UNKNOWN"]) {
    replies["GET /veriface"] = { ...pending, status };
    assert.notEqual((await client.getFace(whatsappFace)).unused, true, status);
  }
  replies["GET /veriface"] = { ...data, status: "INPROGRESS", attempts: [] };
  assert.notEqual((await client.getFace(face)).unused, true);
  assert.ok(calls.every(c => c.method === "GET" && c.url === api + "/veriface?code=" + face.code));
});

test("AucoFace por WhatsApp exige tres imágenes del mismo intento exitoso y OCR concordante", async () => {
  const { client, calls, replies, data } = mock();
  const approved = { ...data, platform: "whatsapp", phone: contact.phone, validationTypes: undefined,
    attempts: [whatsappAttempt] };
  const receipt = await client.createFace({ ...person, ...whatsapp, email: contact.email, otp: "IGNORE" });
  assert.equal(receipt.code, face.code);
  assert.deepEqual(calls[0].body, { email: keys.creator, platform: "whatsapp", country: "CO", type: "CC",
    name: person.name, identification: person.documentNumber, phone: contact.phone, custom: { reference: person.reference } });
  replies["GET /veriface"] = approved;
  const result = await client.getFace(whatsappFace);
  assert.equal(result.status, "APPROVED");
  assert.equal(result.approvedAt, Date.parse(ok.date));
  assert.deepEqual(Object.keys(result).sort(), ["approvedAt", "status"]);
  await assert.rejects(client.getFace(face), /AUCO_MISMATCH/);
  for (const patch of [{ platform: "web" }, { phone: undefined }, { phone: "+573000000002" }, { name: "OTRA" },
    { identificationNumber: "987654321" }, { custom: { reference: "other" } }]) {
    replies["GET /veriface"] = { ...approved, ...patch };
    await assert.rejects(client.getFace(whatsappFace), /AUCO_MISMATCH/);
  }
  const earlier = { ...whatsappAttempt, date: "2026-01-01T10:20:00Z", successful: false };
  for (const patch of [{ identificationCardFront: undefined }, { identificationCardBack: "" },
    { photo: null }, { photo: "http://evidence.invalid/photo" }, { photo: "https://user@evidence.invalid/photo" },
    { signals: [{ severity: "REPORT" }] }, { successful: false }, { errorMessages: ["REVIEW"] },
    { identificationCardData: { ...ocr, documentNumber: "123456780" } }, { identificationCardData: null }]) {
    replies["GET /veriface"] = { ...approved, attempts: [earlier, { ...whatsappAttempt, ...patch }] };
    assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  }
  for (const patch of [{ hash: " " }, { attempts: [] }, { attempts: [whatsappAttempt, whatsappAttempt] },
    { emailValidated: keys.creator }, { ocrData: { ...ocr, fullName: "OTRA" } }, { ocrData: null }]) {
    replies["GET /veriface"] = { ...approved, ...patch };
    assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  }
  replies["GET /veriface"] = { ...approved, status: "INPROGRESS", attempts: [] };
  assert.equal((await client.getFace(whatsappFace)).status, "INPROGRESS");
  assert.ok(calls.slice(1).every(c => c.method === "GET" && c.url === api + "/veriface?code=" + face.code));
});

test("AUCO gestiona WhatsApp y OTP telefónico, con foto y seis marcas sin segundo POST", async () => {
  const { client, calls, replies, document } = mock();
  replies["POST /document/upload"] = { document: doc.code };
  const receipt = await client.uploadDocument({ ...whatsappUpload, otp: "IGNORE", notification: false });
  assert.equal(receipt.code, doc.code);
  assert.equal(receipt.signerId, "");
  assert.equal(calls.length, 1);
  const { custom, ...body } = calls[0].body;
  assert.deepEqual(body, {
    email: keys.creator, name: upload.documentName, file: pdf.toString("base64"), notification: true,
    signProfile: [{ name: person.name, ...contact, role: "SIGNER", notification: true, camera: true, otpCode: true,
      options: { camera: "photo", otpCode: "phone", whatsapp: true, both: false }, position }],
  });
  assert.deepEqual(Object.keys(custom).sort(), ["reference", "signerBinding"]);
  const query = { ...whatsappDoc, ...receipt };
  const signed = document.signProfile;
  document.status = "CREATED";
  document.signProfile = [{ ...participant, id: undefined, status: "PENDING" }];
  const pending = await client.getDocument(query);
  assert.equal(pending.signerId, undefined);
  assert.equal(pending.signerStatus, "PENDING");
  assert.equal(pending.url, undefined);
  document.status = "FINISH";
  await assert.rejects(client.getDocument(query), /AUCO_MISMATCH/);
  document.signProfile = signed;
  const result = await client.getDocument(query);
  assert.equal(result.signerId, doc.signerId);
  assert.equal(result.status, "FINISH");
  assert.equal(result.url, url);
  assert.deepEqual(Object.keys(result).sort(), ["certificateUrl", "signerId", "signerStatus", "status", "url"]);
  await assert.rejects(client.getDocument(doc), /AUCO_MISMATCH/);
  await assert.rejects(client.getDocument({ ...whatsappDoc, signerId: "AB" }), /AUCO_MISMATCH/);
  assert.ok(calls.slice(1).every(c => c.method === "GET" && c.url === api + "/document?code=" + doc.code));
});

test("WhatsApp concilia id diferido y rechaza cambios de contacto, canal, OTP y foto", async () => {
  const { client, replies, document } = mock();
  for (const shape of [[], [{ ...participant, id: undefined }], [participant]]) {
    replies["POST /document/upload"] = { document: doc.code, signProfile: shape };
    const receipt = await client.uploadDocument(whatsappUpload);
    assert.equal(receipt.signerId, shape[0]?.id ?? "");
    assert.equal((await client.getDocument({ ...whatsappDoc, ...receipt })).signerId, doc.signerId);
  }
  const signer = document.signProfile[0];
  for (const patch of [{ phone: "+573000000001" }, { email: "someone@demo.local" }, { notification: false },
    { camera: false }, { otpCode: false }, { options: { otpCode: "email" } }, { options: { both: true } },
    { options: { camera: "identification" } }, { options: { whatsapp: false } }]) {
    document.signProfile = [{ ...signer, ...patch }];
    await assert.rejects(client.getDocument(whatsappDoc), /AUCO_(MISMATCH|SIGNER_CONFIG)/);
    document.signProfile = [signer];
    document.data = { signProfile: [{ ...signer, ...patch }] };
    await assert.rejects(client.getDocument(whatsappDoc), /AUCO_(MISMATCH|SIGNER_CONFIG)/);
    document.data = undefined;
  }
  replies["POST /document/upload"] = { document: doc.code };
  await assert.rejects(client.uploadDocument(upload), /AUCO_MISMATCH/);
  await assert.rejects(client.getDocument(whatsappDoc), /AUCO_MISMATCH/);
});

test("trazabilidad de WhatsApp exige invitación seguida de firma por el mismo teléfono", async () => {
  const { client, roadmap, calls } = mock();
  const event = { participant: doc.signerId, by: contact.phone, platform: "WHATSAPP" };
  const invite = { ...event, action: "NOTIFICATION_SIGN" };
  const read = { ...event, action: "PARTICIPANT_READ" };
  const sign = { ...event, action: "PARTICIPANT_SIGN" };
  roadmap.activityLog = [invite, read, sign];
  assert.equal((await client.getRoadmap(whatsappDoc)).signed, true);
  assert.equal((await client.getRoadmap(doc)).signed, false);
  roadmap.activityLog = [invite, { ...sign, by: undefined }];
  assert.equal((await client.getRoadmap(whatsappDoc)).signed, false);
  roadmap.participants[0].phone = contact.phone;
  assert.equal((await client.getRoadmap(whatsappDoc)).signed, true);
  for (const events of [[sign], [sign, invite], [invite, sign, sign],
    [invite, { ...sign, by: "+573000000009" }], [invite, { ...sign, platform: "EMAIL" }],
    [invite, { ...sign, participant: "AB" }], [{ ...invite, action: "NOTIFICATION_FAILED_SIGN" }, sign]]) {
    roadmap.activityLog = events;
    const status = await client.getRoadmap(whatsappDoc);
    assert.equal(status.signed, false);
    assert.equal(status.review, true);
  }
  assert.ok(calls.every(c => c.method === "GET" && c.url === api + "/document/roadmap?code=" + doc.code));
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
