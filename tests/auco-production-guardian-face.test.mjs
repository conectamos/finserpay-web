import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

function compile(name) {
  return ts.transpileModule(readFileSync(new URL("../lib/auco/" + name + ".ts", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const keys = { puk: "puk_" + "u".repeat(32), prk: "prk_" + "v".repeat(32), creator: "owner@example.invalid" };
const person = {
  reference: "11111111-1111-4111-8111-111111111111", documentNumber: "1111111111",
  name: "PERSONA FICTICIA APELLIDO PRUEBA", code: "Q".repeat(16), channel: "whatsapp", phone: "+573000000000",
};
const hash = value => crypto.createHash("sha256").update(value).digest("hex");
const faceHash = hash("veriface:" + person.code);
const blocked = hash("finser.auco.blocked-face-alert.v1:" + faceHash + ":1");
const validated = hash("finser.auco.manual-face-alert.v1:" + faceHash);

function mock() {
  const contactAt = Date.now() - 10000;
  const noticeAt = contactAt + 5000;
  const ocr = {
    documentNumber: person.documentNumber, givenNames: "PERSONA FICTICIA",
    surname: "APELLIDO PRUEBA", name: person.name, fullName: person.name,
  };
  const signalFace = { code: "ALERT_FACE", severity: "ALERT" };
  const signalPhone = { code: "ALERT_PHONE", severity: "ALERT" };
  const attempt = {
    date: contactAt + 1000, successful: true, similarity: 97, identificationCardData: ocr,
    identificationCardFront: "https://evidence.invalid/front?temporary",
    identificationCardBack: "https://evidence.invalid/back?temporary",
    photo: "https://evidence.invalid/photo?temporary",
    signals: [signalPhone, signalFace],
  };
  const record = {
    name: person.name, phone: person.phone, custom: { reference: person.reference }, code: person.code,
    email: keys.creator, country: "CO", identificationType: "CC", identificationNumber: person.documentNumber,
    platform: "whatsapp", status: "VALIDATED", finish: true, hash: "synthetic-evidence-hash", ocrData: ocr,
    createdAt: contactAt, attempts: [attempt],
  };
  const process = { env: {
    NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
    AUCO_PRODUCTION_ENABLED: "true", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true",
    AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook",
  }, versions: { node: "test" }};
  const config = {};
  const retries = {};
  const exports = {};
  const calls = [];
  let data = record;
  runInNewContext(compile("config"), { exports: config, process });
  runInNewContext(compile("face-retry"), { exports: retries, URL, require(n) { assert.equal(n,"node:crypto"); return crypto; } });
  runInNewContext(compile("client"), {
    exports, process, URL, Uint8Array, AbortSignal, TextDecoder,
    require(name) {
      if (name === "node:crypto") return crypto;
      if (name === "node:buffer") return { Buffer };
      if (name === "server-only") return {};
      if (name === "./config") return config;
      if (name === "./face-retry") return retries;
      throw Error("Unexpected dependency");
    },
    fetch(address, init) {
      calls.push({ address: address.href, method: init.method });
      assert.equal(address.href, "https://api.auco.ai/v1.5/ext/veriface?code=" + person.code);
      assert.equal(init.method, "GET");
      return Promise.resolve(Response.json(data));
    },
  });
  const client = exports.createAucoCreditClient(keys);
  return {
    client, record, attempt, ocr, signalFace, signalPhone, calls, contactAt, noticeAt,
    set(value) { data = value; },
    inspect(input = person, start = contactAt, end = noticeAt, b = blocked, v = validated) {
      return client.inspectGuardianManualFace(input, start, end, b, v);
    },
    inspectPortal(input = person, start = contactAt, end = noticeAt, b = blocked, v = validated) {
      return client.inspectGuardianPortalFace(input, start, end, b, v);
    },
    inspectProvider(input = person, start = contactAt, end = noticeAt, parts, requireKnownGuardianSignal=false) {
      return client.inspectProviderValidatedFace(input, start, end, parts, requireKnownGuardianSignal);
    },
  };
}

test("GET VALIDATED acredita decisión del proveedor sin aviso, autor ni tres fotografías en un intento", async () => {
  const f = mock();
  const ocr = { documentNumber: person.documentNumber, fullName: "PERSONA OTRA APELLIDO DISTINTO" };
  const attempt = { date: f.contactAt + 1000, successful: false, similarity: 5,
    photo: "https://evidence.invalid/photo?old",
    errorMessages: [{ key: "FACE", error: "flow_error_not_similarity" }],
    signals: [{ code: "ALERT_DEVICE", severity: "ALERT" }, { code: "NEW_INFORMATION", severity: "INFO" }],
    identificationCardData: ocr };
  const data = { ...f.record, ocrData: ocr, attempts: [attempt] };
  f.set(data);
  const proof = await f.inspectProvider();
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.equal(f.calls.length, 1);
  assert.equal(await f.inspectProvider(person, f.contactAt, f.noticeAt + 200), proof);
  f.set({ ...data, attempts: [{ ...attempt, photo: "https://evidence.invalid/photo?rotated" }] });
  assert.equal(await f.inspectProvider(), proof);
  f.set({ ...data, emailValidated: keys.creator });
  assert.notEqual(await f.inspectProvider(), proof);
  for (const name of ["PERSONA FICTICIA", "APELLIDO PRUEBA", "FICTICIA PRUEBA"]) {
    const reading = { documentNumber: person.documentNumber, name };
    f.set({ ...data, ocrData: reading, attempts: [{ ...attempt, identificationCardData: reading }] });
    assert.match(await f.inspectProvider(), /^[a-f0-9]{64}$/);
  }
  f.set({ ...data, attempts: [] });
  assert.match(await f.inspectProvider(), /^[a-f0-9]{64}$/);
  assert.equal(await f.inspectProvider(undefined,undefined,undefined,undefined,true),null);
  f.set({ ...data,finish:undefined,finished:undefined });
  assert.equal(await f.inspectProvider(undefined,undefined,undefined,undefined,true),proof);
  f.set({ ...data,attempts:[{...attempt,signals:[{code:"NEW_INFORMATION",severity:"INFO"}]}] });
  assert.match(await f.inspectProvider(),/^[a-f0-9]{64}$/);
  assert.equal(await f.inspectProvider(undefined,undefined,undefined,undefined,true),null);
});

test("GET VALIDATED mantiene el bloqueo con identidad contradictoria, fraude, REPORT o estado no final", async () => {
  const f = mock();
  const data = f.record;
  const attempt = f.attempt;
  const negatives = [
    { status: "BLOCKED" }, { status: "INVALIDATED" }, { status: "APPROVED" }, { finish: false }, {finished:false},
    { hash: "" }, { emailValidated: 7 }, { ocrData: null, attempts: [{ ...attempt, identificationCardData: null }] },
    { ocrData: { ...f.ocr, documentNumber: "2222222222" } },
    { attempts: [{ ...attempt, identificationCardData: { ...f.ocr, documentNumber: "2222222222" } }] },
    { attempts: [{ date: f.contactAt + 500, identificationCardData: { documentNumber: "2222222222" } }, attempt] },
    { attempts: [{ ...attempt, identificationCardData: { documentNumber: person.documentNumber, name: "OTRA PERSONA" } }] },
    { ocrData: { documentNumber: person.documentNumber, name: "INEXISTENTE" }, attempts: [] },
    { ocrData: { ...f.ocr, fullName: "NOMBRE CONTRADICTORIO" } },
    { attempts: [{ ...attempt, date: f.contactAt - 1 }] },
    ...["REPORT_FACE", "REPORT_DECEASED", "ALERT_IDENTITY_MISMATCH", "ALERT_IDENTIFICATION_NOT_FOUND",
      "NEW_ALERT"].map(code => ({ signals: [{ code, severity: "ALERT" }] })),
    { attempts: [{ ...attempt, signals: [{ code: "ALERT_PHONE", severity: "REPORT" }] }] },
    { attempts: [{ ...attempt, signals: [{ code: "REPORT_PHONE", severity: "INFO" }] }] },
  ];
  for (const change of negatives) {
    f.set({ ...data, ...change });
    assert.equal(await f.inspectProvider(), null, JSON.stringify(change));
  }
  f.set({ ...data, phone: "+573000000001" });
  await assert.rejects(f.inspectProvider(), { code: "AUCO_FACE_CONTACT_MISMATCH" });
  f.set({ ...data, name: "PERSONA DISTINTA" });
  await assert.rejects(f.inspectProvider(), /AUCO_MISMATCH/);
});

test("visor devuelve evidencia del proceso vinculada y metadatos sin exponer OCR ni credenciales en el fingerprint", async () => {
  const f = mock();
  const capture = await f.client.readFaceCaptures(person);
  assert.equal(capture.status, "VALIDATED");
  assert.match(capture.providerFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(capture.attempts[0].number, 1);
  assert.equal(capture.attempts[0].date, new Date(f.attempt.date).toISOString());
  assert.equal(capture.attempts[0].images.front, f.attempt.identificationCardFront);
  assert.deepEqual(Array.from(capture.attempts[0].signalCodes), ["ALERT_FACE", "ALERT_PHONE"]);
  assert.equal("identificationCardData" in capture.attempts[0], false);
  f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "https://evidence.invalid/photo?rotated" }] });
  assert.equal((await f.client.readFaceCaptures(person)).providerFingerprint, capture.providerFingerprint);
  f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "https://evidence.invalid/new?rotated" }] });
  assert.notEqual((await f.client.readFaceCaptures(person)).providerFingerprint, capture.providerFingerprint);
  f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "http://evidence.invalid/new" }] });
  assert.equal((await f.client.readFaceCaptures(person)).attempts[0].images.selfie, undefined);
  f.set({ ...f.record, phone: "+573000000001" });
  await assert.rejects(f.client.readFaceCaptures(person), { code: "AUCO_FACE_CONTACT_MISMATCH" });
});

test("inspector administrativo reconoce las alertas revisadas sobre evidencia biométrica exitosa y ligada al titular", async () => {
  const f = mock();
  const proof = await f.inspect();
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.client.getFace(person)).status, "REVIEW");
  assert.equal(await f.client.inspectManualFace(person), null);
  f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "https://evidence.invalid/photo?rotated", signals: [...f.attempt.signals].reverse() }] });
  assert.equal(await f.inspect(), proof, "la firma temporal de la foto y el orden de señales no modifican la prueba");
  f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "https://evidence.invalid/new-photo" }] });
  assert.notEqual(await f.inspect(), proof, "el cambio de evidencia no conserva la prueba");
  f.set({ ...f.record, emailValidated: keys.creator });
  assert.notEqual(await f.inspect(), proof, "la decisión posterior de un revisor distinto o acreditado cambia la prueba");
  for (const signal of [f.signalFace, f.signalPhone]) {
    f.set({ ...f.record, attempts: [{ ...f.attempt, signals: [signal] }] });
    const singleProof = await f.inspect();
    assert.match(singleProof, /^[a-f0-9]{64}$/);
    assert.notEqual(singleProof, proof, "la prueba identifica exactamente las alertas presentes");
    assert.equal((await f.client.getFace(person)).status, "REVIEW");
    assert.equal(await f.client.inspectManualFace(person), null);
    f.set({ ...f.record, attempts: [{ ...f.attempt, photo: "https://evidence.invalid/photo?rotated", signals: [signal] }] });
    assert.equal(await f.inspect(), singleProof);
  }
  f.set(f.record);
  assert.equal(await f.inspect(), proof, "se conserva la prueba de los procesos históricos con ambas alertas");
});

test("inspector administrativo falla ante invalidación, falta de evidencia, errores, alertas extra o diferencias de identidad y contacto", async () => {
  const f = mock();
  for (const change of [
    { status: "INVALIDATED" }, { status: "BLOCKED" }, { status: "APPROVED" }, { finish: false },
    { finished: false }, { hash: "" }, { emailValidated: "" }, { errorMessages: ["FALLO"] },
    { signals: [{ code: "OTHER_ALERT", severity: "ALERT" }] }, { ocrData: null },
    { ocrData: { ...f.ocr, documentNumber: "9999999999" } },
    { attempts: [{ ...f.attempt, successful: false }] },
    { attempts: [{ ...f.attempt, similarity: 0 }] },
    { attempts: [{ ...f.attempt, photo: null }] },
    { attempts: [{ ...f.attempt, identificationCardData: { ...f.ocr, documentNumber: "9999999999" } }] },
    { attempts: [{ ...f.attempt, errorMessages: [{ key: "FACE", error: "error_not_similarity" }] }] },
    { attempts: [{ ...f.attempt, date: f.contactAt - 1 }] },
    { attempts: [{ ...f.attempt, date: f.noticeAt + 60001 }] },
    { attempts: [{ ...f.attempt, signals: [] }] },
    { attempts: [{ ...f.attempt, signals: [{ ...f.signalFace, severity: "INFO" }] }] },
    { attempts: [{ ...f.attempt, signals: [{ code: "ALERT_LIVENESS", severity: "ALERT" }] }] },
    { attempts: [{ ...f.attempt, signals: [f.signalFace, f.signalFace] }] },
    { attempts: [{ ...f.attempt, signals: [...f.attempt.signals, { code: "ALERT_LIVENESS", severity: "ALERT" }] }] },
    { attempts: [{ ...f.attempt, signals: [f.signalFace, { ...f.signalPhone, severity: "INFO" }] }] },
    { attempts: [{ ...f.attempt, signals: [f.signalFace, { ...f.signalPhone, alerts: [{ code: "REPORT_PHONE" }] }] }] },
  ]) {
    f.set({ ...f.record, ...change });
    assert.equal(await f.inspect(), null, JSON.stringify(Object.keys(change)));
  }
  f.set(f.record);
  await assert.rejects(f.inspect({ ...person, name: "NOMBRE DISTINTO" }), /AUCO_MISMATCH/);
  await assert.rejects(f.inspect({ ...person, phone: "+573000000001" }), /AUCO_MISMATCH/);
  await assert.rejects(f.inspect({ ...person, documentNumber: "9999999999" }), /AUCO_MISMATCH/);
  f.set({ ...f.record, custom: { reference: "22222222-2222-4222-8222-222222222222" } });
  await assert.rejects(f.inspect(), /AUCO_MISMATCH/);
  const before = f.calls.length;
  assert.equal(await f.inspect(person, f.contactAt, f.noticeAt, "a".repeat(64), validated), null);
  assert.equal(await f.inspect(person, f.contactAt, f.noticeAt, blocked, "b".repeat(64)), null);
  assert.equal(await f.inspect(person, f.contactAt, f.contactAt - 1), null);
  assert.equal(f.calls.length, before, "un par de avisos no autenticado no consulta el proveedor");
});

test("una recaptura de reverso con revisión de dispositivo produce una prueba distinta para revisión nominal del portal", async () => {
  const f = mock();
  const device = { code: "ALERT_DEVICE", severity: "ALERT" };
  const historical = {
    ...f.attempt, successful: false, signals: [],
    identificationCardData: { documentNumber: person.documentNumber, name: "PERSONA FICTICIA APELLIDO ERROR" },
    errorMessages: [{ key: "ID_BACK", error: "error_identification_not_document" }],
  };
  const final = {
    successful: true, date: f.contactAt + 2000, identificationCardBack: "https://evidence.invalid/newback?q=1",
    identificationCardData: f.ocr, signals: [device],
  };
  const inspect = async (attempts, patch = {}) => {
    f.set({ ...f.record, ...patch, attempts });
    return f.inspectPortal();
  };
  const proof = await inspect([historical, final]);
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.equal(await f.inspect(), null);
  assert.equal(await f.client.inspectManualFace(person), null);
  assert.equal((await f.client.getFace(person)).status, "REVIEW");
  assert.equal(await inspect([
    { ...final, identificationCardBack: final.identificationCardBack.replace("q=1", "q=2") }, historical,
  ]), proof);
  assert.notEqual(await inspect([historical, final], { hash: "otro-hash" }), proof);
  assert.notEqual(await inspect([historical, {...final, signals: [device, f.signalFace]}]), proof);
  assert.notEqual(await inspect([historical, {...final, signals: [f.signalFace, device]}]), proof);
  assert.equal(await inspect([historical, {...final, signals: [device, f.signalFace]}]),
    await inspect([historical, {...final, signals: [f.signalFace, device]}]));
  for (const patch of [{ status: "BLOCKED" }, { status: "INVALIDATED" }, { status: "APPROVED" },
    { finish: false }, { hash: "" }, { ocrData: null }, { alerts: ["GUARDIAN"] }]) {
    assert.equal(await inspect([historical, final], patch), null);
  }
  for (const attempt of [
    { ...historical, photo: null },
    { ...historical, similarity: 0 },
    { ...historical, signals: [device] },
    { ...historical, errorMessages: [{ key: "FACE", error: "error_not_similarity" }] },
    { ...historical, errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_document" }] },
    { ...historical, identificationCardData: { ...historical.identificationCardData, documentNumber: "9999999999" } },
    { ...historical, identificationCardData: { ...historical.identificationCardData, name: "OTRO NOMBRE DISTINTO" } },
  ]) assert.equal(await inspect([attempt, final]), null);
  for (const attempt of [
    { ...final, identificationCardBack: null },
    { ...final, identificationCardBack: historical.photo },
    { ...final, identificationCardBack: historical.identificationCardBack },
    { ...final, identificationCardData: null },
    { ...final, date: historical.date },
    { ...final, date: f.noticeAt + 60001 },
    { ...final, signals: [] },
    { ...final, signals: [device, device] },
    { ...final, signals: [{ ...device, severity: "REPORT" }] },
    { ...final, signals: [{ ...device, alert: "GUARDIAN" }] },
    { ...final, signals: [{ code: "ALERT_LIVENESS", severity: "ALERT" }] },
  ]) assert.equal(await inspect([historical, attempt]), null);

  // Three chronological captures can retain a role only while no subsequent
  // attempt reports a technical failure for that role.
  const middle = {
    successful: false, date: f.contactAt + 1500, signals: [],
    identificationCardBack: "https://evidence.invalid/middleback",
    errorMessages: [{ key: "FACE", error: "error_face_not_found" }],
  };
  const last = {
    successful: true, date: f.contactAt + 3000, photo: "https://evidence.invalid/newselfie", similarity: 91,
    identificationCardData: f.ocr, signals: [f.signalPhone],
  };
  assert.match(await inspect([historical, middle, last]), /^[a-f0-9]{64}$/);
  assert.equal(await inspect([historical, middle, {...last, photo: null}]), null);
  f.set(f.record);
  assert.match(await f.inspectPortal(), /^[a-f0-9]{64}$/);
  assert.notEqual(await f.inspectPortal(), await f.inspect());
  const before = f.calls.length;
  assert.equal(await f.inspectPortal(person, f.contactAt, f.noticeAt, "a".repeat(64), validated), null);
  assert.equal(await f.inspectPortal(person, f.contactAt, f.noticeAt, blocked, "b".repeat(64)), null);
  assert.equal(f.calls.length, before);
});
