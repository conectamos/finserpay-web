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
const retries = {};
runInNewContext(compile("face-retry"), {exports:retries, URL, require(name) {
  assert.equal(name,"node:crypto");
  return crypto;
}});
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

test("exige invalidación inequívoca, intentos fallidos y la identidad de la invitación activa", async () => {
  const { client, data } = mock();
  const attempts = ["error_not_similarity", "error_not_similarity", "flow_error_not_similarity"].map((error, i) => ({
    date: Date.now() - 4_000 + i * 1_000, successful: false, errorMessages: [{ key: "FACE", error }],
  }));
  const rejected = { platform: "whatsapp", phone: contact.phone, status: "INVALIDATED",
    finish: true, attempts, hash: data.hash, ocrData: { ...ocr, name: person.name, surname: "PEÑA" } };
  Object.assign(data, rejected);
  assert.equal(await client.confirmInvalidatedFace(whatsappFace), true);
  assert.equal(await client.confirmInvalidatedFace(whatsappFace, Date.now()), false);
  assert.equal(await client.confirmInvalidatedFace(face), false);
  for (const value of [{ status: "BLOCKED" }, { status: "APPROVED" }, { finish: false },
    { attempts: [] }, { attempts: [{}] }, { attempts: [{ successful: false }, ok] },
    { attempts: [{ successful: false }] }, { hash: "" }, { ocrData: { documentNumber: person.documentNumber } },
    { ocrData: { ...rejected.ocrData, documentNumber: "987654321" } }, { finish: undefined },
    { attempts: [attempts[0], attempts[0], attempts[2]] },
    ...[undefined, [], [{key:"FACE",error:"unknown"}], [{key:"FACE",error:"error_face_not_found"}],
        [{key:"FACE",error:"flow_error_not_similarity",alert:"GUARDIAN"}]].map(errorMessages =>
      ({attempts:[attempts[0], attempts[1], {...attempts[2], errorMessages}]})),
    { signals: [{ severity: "UNKNOWN" }] }]) {
    Object.assign(data, rejected, value);
    assert.equal(await client.confirmInvalidatedFace(whatsappFace), false);
  }
  Object.assign(data, rejected, { phone: "+573000000001" });
  await assert.rejects(client.confirmInvalidatedFace(whatsappFace), /AUCO_MISMATCH/);
});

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
      if (name === "./face-retry") return retries;
      throw Error("Unexpected dependency");
    },
    async fetch(address, init) {
      const endpoint = init.method + " " + address.pathname.slice("/v1.5/ext".length);
      const body = init.body && JSON.parse(init.body);
      calls.push({ ...init, body, url: address.href });
      if (endpoint === "POST /document/upload") document.custom = body.custom;
      const reply = replies[endpoint];
      const response = typeof reply === "function" ? reply(body) : reply;
      if (response instanceof Error) throw response;
      return response instanceof Response ? response : Response.json(response);
    },
  });
  const make = exports.createAucoCreditClient;
  return { make, client: make(keys), env, calls, data, replies, document, roadmap };
}

test("al abandonar la ficha se cancela la consulta y se descarta la caché de la vista previa", async()=>{
  const {make,calls}=mock();
  const controller=new AbortController();
  const preview=make(keys,{preview:true,signal:controller.signal});
  await preview.previewFace(face);
  assert.equal(calls[0].signal.aborted,false);
  controller.abort();
  assert.equal(calls[0].signal.aborted,true);
  await assert.rejects(preview.previewFace(face),/AUCO_UNAVAILABLE/);
  assert.equal(calls.length,1);
});

test("la vista previa resume la validación vinculada sin datos personales, fotos ni identificadores", async () => {
  const { make, client, data, calls } = mock();
  const preview = (input = whatsappFace) => make(keys, { preview: true }).previewFace(input);
  await assert.rejects(client.previewFace(whatsappFace), /AUCO_PREVIEW_REQUIRED/);
  assert.equal(calls.length, 0);
  Object.assign(data, { code: face.code, platform: "whatsapp", phone: contact.phone.slice(1),
    emailValidated: keys.creator, attempts: [whatsappAttempt] });
  for (const status of ["INPROGRESS", "APPROVED", "VALIDATED", "BLOCKED", "INVALIDATED", "EXPIRED"]) {
    data.status = status;
    assert.deepEqual({ ...await preview() }, { status, attempts: 1, contact: "MATCH" });
  }
  Object.assign(data, { phone: "+573000000001", attempts: [] });
  assert.deepEqual({ ...await preview() }, { status: "EXPIRED", attempts: 0, contact: "DIFFERENT" });
  for (const attempts of [undefined, { count: 1 }, [null], [[]], Array(4).fill(ok)]) {
    Object.assign(data, { attempts, phone: "3000000000", status: keys.creator });
    assert.deepEqual({ ...await preview() }, { status: "UNKNOWN", attempts: null, contact: "UNKNOWN" });
  }
  for (const overrides of [{ code: "X".repeat(16) }, { reference: crypto.randomUUID() },
    { name: "OTRO TITULAR" }, { documentNumber: "987654321" }]) {
    await assert.rejects(preview({ ...whatsappFace, ...overrides }), /AUCO_MISMATCH/);
  }
  assert.ok(calls.every(call => call.method === "GET" && call.headers.Authorization === keys.puk));
});

test("una vista comparte una sola consulta por código y operación, sin omitir comprobaciones ni contaminar otras vistas", async () => {
  const { make, data, calls, client } = mock();
  Object.assign(data, { platform: "whatsapp", phone: contact.phone, status: "BLOCKED" });
  const view = make(keys, { preview: true });
  const [first, second, check] = await Promise.all([
    view.previewFace(whatsappFace), view.previewFace(whatsappFace), view.inspectFaceInvitation(whatsappFace, Date.now()),
  ]);
  assert.equal(check.kind, "BLOCKED");
  first.status = "VALIDATED";
  assert.equal(second.status, "BLOCKED");
  await assert.rejects(view.previewFace({ ...whatsappFace, documentNumber: "123456780" }), /AUCO_MISMATCH/);
  assert.equal(calls.length, 1);
  data.status = "APPROVED";
  assert.equal((await view.previewFace(whatsappFace)).status, "BLOCKED");
  assert.equal((await view.previewFace({ ...whatsappFace, code: "X".repeat(16) })).status, "APPROVED");
  assert.equal((await make(keys, { preview: true }).previewFace(whatsappFace)).status, "APPROVED");
  await client.inspectFaceInvitation(whatsappFace, Date.now());
  await client.inspectFaceInvitation(whatsappFace, Date.now());
  assert.equal(calls.length, 5);

  const bound = await cancellationFixture();
  const preview = bound.make(keys, { preview: true });
  assert.equal(await preview.inspectUnsignedCancellationTarget(whatsappDoc), true);
  assert.equal((await preview.getDocument(whatsappDoc)).status, "CREATED");
  assert.equal(await preview.inspectUnsignedCancellationTarget(whatsappDoc), true);
  assert.deepEqual(bound.calls.map(call => call.url), [api + "/document?code=" + doc.code, api + "/document/roadmap?code=" + doc.code]);
});

test("un fallo compartido no reintenta el proveedor dentro del mismo diagnóstico", async () => {
  const { make, replies, calls, data } = mock();
  replies["GET /veriface"] = Error("causa privada");
  const view = make(keys, { preview: true });
  await Promise.all([view.previewFace(face), view.getFace(face)].map(action => assert.rejects(action, /AUCO_UNAVAILABLE/)));
  replies["GET /veriface"] = data;
  await assert.rejects(view.previewFace(face), /AUCO_UNAVAILABLE/);
  assert.equal(calls.length, 1);
  assert.equal((await make(keys, { preview: true }).previewFace(face)).contact, "UNKNOWN");
  assert.equal(calls.length, 2);
});

test("la consulta de opciones no permite crear, notificar, cancelar ni reactivar procesos", async () => {
  const { make, calls } = mock();
  const options = { preview: true };
  const view = make(keys, options);
  options.preview = false;
  for (const [operation, input] of [
    ["createFace", whatsappFace], ["uploadDocument", whatsappUpload], ["remindDocument", whatsappDoc],
    ["reactivateDocument", whatsappDoc], ["cancelUnsignedDocument", whatsappDoc],
  ]) await assert.rejects(view[operation](input), /AUCO_PREVIEW_READ_ONLY/);
  assert.equal(calls.length, 0);
});

function incompleteFaceFixture() {
  const fixture = mock();
  const contactAt = Date.now() - 25 * 60 * 60_000;
  const approvedNoticeAt = contactAt + 50_000;
  const exactOcr = { ...ocr, name: person.name, surname: "PEÑA" };
  const failed = {
    ...whatsappAttempt, successful: false, date: contactAt + 1000, identificationCardData: exactOcr,
    errorMessages: [{ key: "FACE", error: "error_photo_not_face" }],
  };
  const approved = {
    ...ok, date: contactAt + 2000, identificationCardData: exactOcr,
    identificationCardFront: "https://evidence.invalid/final-front?temporary",
  };
  const incomplete = { ...fixture.data, code: face.code, platform: "whatsapp", phone: contact.phone,
    finish: true, ocrData: exactOcr, attempts: [failed, approved] };
  return { ...fixture, contactAt, approvedNoticeAt, exactOcr, failed, approved, incomplete };
}

test("solamente el inspector de contacto aprobado reconoce otro WhatsApp con evidencia completa y permite volver a comprobarlo",async()=>{
  const {client,calls,replies,contactAt,approvedNoticeAt,approved,incomplete,exactOcr}=incompleteFaceFixture();
  const actualPhone="+573000000009";
  const completed={...approved,identificationCardBack:"https://evidence.invalid/final-back?temporary",
    photo:"https://evidence.invalid/final-face?temporary"};
  const baseline={...incomplete,phone:actualPhone,attempts:[completed]};
  const inspect=()=>client.inspectApprovedContactMismatch(whatsappFace,contactAt,approvedNoticeAt);
  replies["GET /veriface"]=baseline;
  const proof=await inspect();
  assert.equal(proof.phone,actualPhone);
  assert.match(proof.digest,/^[a-f0-9]{64}$/);
  assert.equal(proof.approvedAt,completed.date);
  await assert.rejects(client.inspectFinalFaceApproval(whatsappFace,contactAt,approvedNoticeAt),
    error=>error.message==="AUCO_MISMATCH"&&error.code==="AUCO_FACE_CONTACT_MISMATCH"&&!String(error).includes(actualPhone));
  const correct={...whatsappFace,phone:actualPhone};
  const strict=await client.inspectFinalFaceApproval(correct,contactAt,approvedNoticeAt,undefined,true);
  assert.equal(strict.digest,proof.digest);
  // AUCO can omit the process code in the response to an exact code-bound GET.
  // Both the administrative offer and the later dispatch must keep the proof.
  replies["GET /veriface"]={...baseline,code:undefined};
  assert.equal((await inspect()).digest,proof.digest);
  assert.equal((await client.inspectFinalFaceApproval(correct,contactAt,approvedNoticeAt,undefined,true)).digest,proof.digest);
  for(const code of ["X".repeat(16),null,""]){
    replies["GET /veriface"]={...baseline,code};
    await assert.rejects(inspect(),error=>error.message==="AUCO_MISMATCH");
    await assert.rejects(client.inspectFinalFaceApproval(correct,contactAt,approvedNoticeAt,undefined,true),
      error=>error.message==="AUCO_MISMATCH");
  }
  replies["GET /veriface"]={...baseline,phone:actualPhone.slice(1),attempts:[{...completed,photo:completed.photo+"2"}]};
  assert.equal((await inspect()).digest,proof.digest,"Se conservan las fotos aunque cambie el token temporal");
  for(const patch of [
    {phone:contact.phone},{phone:undefined},{phone:"3000000009"},
    {status:"INVALIDATED"},{alert:"GUARDIAN"},{signals:[{severity:"ALERT"}]},
    {ocrData:{...exactOcr,documentNumber:"999999999"}},
    {attempts:[{...completed,photo:undefined}]},
    {attempts:[{...completed,photo:completed.identificationCardBack+"2"}]},
    {attempts:[{...completed,alerts:[{}]}]},
  ]){
    replies["GET /veriface"]={...baseline,...patch};
    assert.equal(await inspect(),null,JSON.stringify(patch));
  }
  replies["GET /veriface"]={...baseline,attempts:[{...completed,photo:"https://evidence.invalid/different"}]};
  assert.notEqual((await inspect()).digest,proof.digest);
  replies["GET /veriface"]={...baseline,name:"OTRA PERSONA"};
  await assert.rejects(inspect(),error=>error.message==="AUCO_MISMATCH"&&error.code===undefined);
  await assert.rejects(client.inspectFinalFaceApproval(whatsappFace,contactAt,approvedNoticeAt),
    error=>error.message==="AUCO_MISMATCH"&&error.code===undefined);
  assert.ok(calls.every(call=>call.method==="GET"&&call.url===api+"/veriface?code="+face.code));
});

test("contacto comprobado tras repetir frente y selfie exige aprobación final exacta y vincula el historial", async () => {
  const {client,calls,approved,failed,incomplete,replies,contactAt,approvedNoticeAt,exactOcr}=incompleteFaceFixture();
  const phone="+573000000009";
  const first={...failed,identificationCardData:{},errorMessages:[
    {key:"ID_FRONT",error:"error_identification_not_document"},{key:"FACE",error:"error_face_not_found"}]};
  const last={...approved,photo:"https://evidence.invalid/final-selfie?temporary"};
  const data={...incomplete,phone,attempts:[first,last]};
  const inspect=async (prior=first,final=last,patch={})=>{
    replies["GET /veriface"]={...data,attempts:[prior,final],...patch};
    return client.inspectApprovedContactMismatch(whatsappFace,contactAt,approvedNoticeAt);
  };
  const proof=await inspect();
  assert.equal(proof.phone,phone);
  const verify=(confirmed)=>client.inspectFinalFaceApproval({...whatsappFace,phone},contactAt,approvedNoticeAt,undefined,true,confirmed);
  assert.equal((await verify(true)).digest,proof.digest);
  assert.equal(await verify(false),null);
  assert.equal((await client.inspectFinalFaceApproval({...whatsappFace,phone},contactAt,approvedNoticeAt)).digest,proof.digest);
  await assert.rejects(client.inspectFinalFaceApproval(whatsappFace,contactAt,approvedNoticeAt),
    error=>error.code==="AUCO_FACE_CONTACT_MISMATCH");
  assert.equal((await inspect(first,last,{attempts:[last,first]})).digest,proof.digest);
  assert.notEqual((await inspect({...first,identificationCardBack:"https://evidence.invalid/other"})).digest,proof.digest);
  for(const patch of [{identificationCardBack:null},{identificationCardBack:last.photo},
    {errorMessages:[...first.errorMessages,{key:"ID_BACK",error:"error_identification_not_document"}]},
    {errorMessages:[first.errorMessages[0],{key:"FACE",error:"flow_error_not_similarity"}]},
    {identificationCardData:{documentNumber:"999999999"}},{alert:"FRAUD"},{signals:[{severity:"ALERT"}]}]) {
    assert.equal(await inspect({...first,...patch}),null);
  }
  for(const patch of [{photo:null},{identificationCardFront:null},{successful:false},{alerts:[{}]},
    {identificationCardData:{...exactOcr,documentNumber:"999999999"}}]) assert.equal(await inspect(first,{...last,...patch}),null);
  for(const patch of [{finish:false},{hash:""},{status:"INVALIDATED"},{status:"BLOCKED"},{status:"VALIDATED"},
    {signals:[{severity:"ALERT"}]},{attempts:[last]},{attempts:[first,first,last]}]) assert.equal(await inspect(first,last,patch),null);
  assert.ok(calls.every(c=>c.method==="GET"));
});

test("el mismo WhatsApp admite recaptura exacta con aviso y descarta alertas anidadas en INFO", async () => {
  const {client, approved, failed, incomplete, replies, contactAt, approvedNoticeAt}=incompleteFaceFixture();
  const first={...failed, identificationCardData:{}, errorMessages:[
    {key:"ID_FRONT",error:"error_identification_not_document"}, {key:"FACE",error:"error_face_not_found"}]};
  const last={...approved, photo:"https://evidence.invalid/final-selfie?temporary"};
  const verify=async (patch={})=>{
    replies["GET /veriface"]={...incomplete, attempts:[first,last], ...patch};
    return client.inspectFinalFaceApproval(whatsappFace,contactAt,approvedNoticeAt);
  };
  const proof=await verify();
  assert.match(proof.digest,/^[a-f0-9]{64}$/);
  const info={severity:"INFO",code:"NOTE"};
  assert.equal((await verify({signals:[info]})).digest,proof.digest);
  for(const warning of [{signals:[{severity:"ALERT"}]}, {errorMessages:["unknown"]}, {alert:"GUARDIAN"}]){
    const signals=[{...info,...warning}];
    assert.equal(await verify({signals}),null);
    assert.equal(await verify({attempts:[{...first,signals},last]}),null);
    assert.equal(await verify({attempts:[first,{...last,signals}]}),null);
    assert.equal(await verify({ocrData:{...incomplete.ocrData,signals}}),null);
  }
  assert.equal(await verify({attempts:[{...first, identificationCardData:{documentNumber:"999999999"}},last]}),null);
});

test("una aprobación incompleta solo acredita que se puede solicitar una captura nueva", async () => {
  const { client, calls, replies, contactAt, approvedNoticeAt, exactOcr, failed, approved, incomplete } = incompleteFaceFixture();
  const inspect = () => client.inspectIncompleteApprovedFace(whatsappFace, contactAt, approvedNoticeAt);
  replies["GET /veriface"] = incomplete;
  assert.equal(await inspect(), true);
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  replies["GET /veriface"] = { ...incomplete, attempts: [approved, failed] };
  assert.equal(await inspect(), true);
  assert.equal(await client.inspectIncompleteApprovedFace(whatsappFace, contactAt, contactAt - 1), false);
  assert.equal(await client.inspectIncompleteApprovedFace(face, contactAt, approvedNoticeAt), false);

  for (const patch of [
    { status: "INVALIDATED" }, { status: "BLOCKED" }, { finish: false }, { finished: false },
    { emailValidated: keys.creator }, { alert: { code: "GUARDIAN" } }, { alerts: ["UNEXPECTED"] },
    { signals: [{ severity: "ALERT" }] }, { errorMessages: [{ key: "FACE", error: "alert_fraud" }] },
    { ocrData: null }, { ocrData: { ...exactOcr, documentNumber: "200.000.000" } },
    { identificationCardData: { ...exactOcr, surname: "PÉREZ" } },
  ]) {
    replies["GET /veriface"] = { ...incomplete, ...patch };
    assert.equal(await inspect(), false, JSON.stringify(patch));
  }

  for (const attempts of [
    [failed, approved, approved], [failed], [{ ...failed, successful: true }, approved],
    [{ ...failed, date: contactAt - 1 }, approved], [failed, { ...approved, date: failed.date }],
    [failed, { ...approved, date: failed.date - 1 }],
    [failed, { ...approved, date: approvedNoticeAt + 60_001 }],
    [{ ...failed, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] }, approved],
    [{ ...failed, errorMessages: [{ ...failed.errorMessages[0], alert: "GUARDIAN" }] }, approved],
    [{ ...failed, ocrData: { ...exactOcr, documentNumber: "200.000.000" } }, approved],
    [failed, { ...approved, alert: { code: "GUARDIAN" } }],
    [failed, { ...approved, errorMessages: failed.errorMessages }],
    [failed, { ...approved, identificationCardData: null }],
    [failed, { ...approved, identificationCardData: { ...exactOcr, name: "ANA PÉREZ" } }],
    [failed, { ...approved, ocrData: { ...exactOcr, documentNumber: "200.000.000" } }],
    [failed, { ...approved, identificationCardFront: "http://evidence.invalid/unsafe-front" }],
    [failed, { ...approved, identificationCardBack: whatsappAttempt.identificationCardBack }],
    [failed, { ...approved, photo: whatsappAttempt.photo }],
  ]) {
    replies["GET /veriface"] = { ...incomplete, attempts };
    assert.equal(await inspect(), false, JSON.stringify(attempts));
  }
  replies["GET /veriface"] = incomplete;
  await assert.rejects(client.inspectIncompleteApprovedFace({ ...whatsappFace, phone: "+573000000001" },
    contactAt, approvedNoticeAt), /AUCO_MISMATCH/);
  assert.ok(calls.every(call => call.method === "GET" && call.url === api + "/veriface?code=" + face.code &&
    call.headers.Authorization === keys.puk));
});

test("tres fallos de similitud facial con VALIDATED solo identifican un resultado para archivar", async () => {
  const { client, calls, replies, data } = mock();
  const contactAt = Date.now() - 60_000;
  const reading = { ...ocr, name: person.name, surname: "PEÑA" };
  const failed = (index, error) => ({
    successful: false, similarity: 25 + index, date: contactAt + 1000 + index * 1000,
    photo: "https://evidence.invalid/photo/" + index + "?token=old",
    errorMessages: [{ key: "FACE", error }],
  });
  const first = {
    ...failed(0, "error_not_similarity"), identificationCardData: reading,
    identificationCardFront: whatsappAttempt.identificationCardFront,
    identificationCardBack: whatsappAttempt.identificationCardBack,
  };
  const second = failed(1, "error_not_similarity");
  const third = failed(2, "flow_error_not_similarity");
  const terminal = {
    ...data, status: "VALIDATED", finish: true, platform: "whatsapp", phone: contact.phone,
    createdAt: contactAt, ocrData: reading, attempts: [first, second, third],
  };
  const inspect = (patch = {}) => {
    replies["GET /veriface"] = { ...terminal, ...patch };
    return client.inspectManualMismatchRestart(whatsappFace, contactAt);
  };

  const digest = await inspect();
  assert.match(digest, /^[a-f0-9]{64}$/);
  const inspectPortal = async (patch = {}) => {
    replies["GET /veriface"] = { ...terminal, ...patch };
    return client.inspectCentralPortalValidatedMismatch(whatsappFace, contactAt);
  };
  const portalDigest = await inspectPortal();
  assert.match(portalDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(portalDigest, digest);
  assert.equal(await inspectPortal({ attempts: [third, second, { ...first, photo: first.photo.replace("old", "latest") }] }), portalDigest);
  assert.notEqual(await inspectPortal({ hash: "replacement-evidence" }), portalDigest);
  assert.notEqual(await inspectPortal({ attempts: [first, second, { ...third, similarity: 19 }] }), portalDigest);
  for (const patch of [
    { status: "BLOCKED" }, { status: "INVALIDATED" }, { status: "APPROVED" },
    { emailValidated: keys.creator }, { hash: "" }, { finish: false },
    { signals: [{ code: "ALERT_FACE", severity: "ALERT" }] },
    { attempts: [first, { ...second, alerts: ["GUARDIAN"] }, third] },
    { attempts: [first, second, { ...third, successful: true }] },
    { attempts: [first, second, { ...third, photo: null }] },
    { attempts: [first, second] },
    { ocrData: { ...reading, documentNumber: "987654321" } },
    { ocrData: { ...reading, name: "ANA PEREZ" } },
    { createdAt: null },
  ]) assert.equal(await inspectPortal(patch), null);
  await assert.rejects(inspectPortal({ phone: "+573000000001" }), /AUCO_MISMATCH/);
  replies["GET /veriface"] = terminal;
  await assert.rejects(client.inspectCentralPortalValidatedMismatch({ ...whatsappFace, documentNumber: "987654321" }, contactAt), /AUCO_MISMATCH/);
  const beforeInvalidProof = calls.length;
  assert.equal(await client.inspectCentralPortalValidatedMismatch(whatsappFace, 0), null);
  assert.equal(await client.inspectCentralPortalValidatedMismatch(whatsappFace, Number.NaN), null);
  assert.equal(calls.length, beforeInvalidProof);
  assert.equal(await client.inspectManualMismatchRestart(whatsappFace, contactAt, true), null);
  await inspect({ emailValidated: keys.creator, signals: [{severity:"INFO", code:"NOTE"}] });
  const attributed = await client.inspectManualMismatchRestart(whatsappFace, contactAt, true);
  assert.match(attributed, /^[a-f0-9]{64}$/);
  assert.notEqual(attributed, digest);
  await inspect({ emailValidated: "reviewer@demo.local" });
  assert.notEqual(await client.inspectManualMismatchRestart(whatsappFace, contactAt, true), attributed);
  for (const patch of [
    {ocrData:{documentNumber: person.documentNumber}},
    {attempts:[{ ...first, identificationCardData: {documentNumber: person.documentNumber} }, second, third]},
    {signals:[{severity:"INFO", code:"NOTE", alert:"GUARDIAN"}]},
    {signals:[{severity:"UNKNOWN", code:"NOTE"}]},
  ]) {
    await inspect({ ...patch, emailValidated: keys.creator });
    assert.equal(await client.inspectManualMismatchRestart(whatsappFace, contactAt, true), null);
  }
  assert.equal(await inspect({ attempts: [third, second, { ...first, photo: first.photo.replace("old", "latest") }] }), digest);
  assert.notEqual(await inspect({ hash: "replacement-evidence" }), digest);
  assert.notEqual(await inspect({ attempts: [first, second, { ...third, similarity: 19 }] }), digest);
  for (const patch of [
    { status: "APPROVED" }, { status: "BLOCKED" }, { status: "INVALIDATED" },
    { finish: false, finished: true }, { finished: false }, { hash: "" },
    { emailValidated: keys.creator }, { alerts: ["GUARDIAN"] }, { signals: [{ severity: "INFO" }] },
    { errorMessages: [{ key: "FACE", error: "IDENTITY_CONFLICT" }] },
    { createdAt: contactAt + 2000 }, { createdAt: null }, { createdAt: contactAt - 61_000 },
    { ocrData: null }, { ocrData: { ...reading, documentNumber: "987654321" } },
    { ocrData: { ...reading, name: "ANA PEREZ" } },
    { identificationCardData: { ...reading, documentNumber: "987654321" } },
  ]) assert.equal(await inspect(patch), null);
  for (const attempts of [
    [first, second], [first, second, second],
    [{ ...first, identificationCardData: null }, second, third],
    [{ ...first, identificationCardData: { ...reading, documentNumber: "987654321" } }, second, third],
    [first, { ...second, date: contactAt - 1 }, third],
    [first, { ...second, successful: true }, third],
    [first, { ...second, similarity: 101 }, third],
    [first, { ...second, ocrData: { ...reading, documentNumber: "987654321" } }, third],
    [first, { ...second, alert: "GUARDIAN" }, third],
    [first, { ...second, errorMessages: [{ ...second.errorMessages[0], alerts: ["GUARDIAN"] }] }, third],
    [first, second, { ...third, errorMessages: [{ key: "FACE", error: "error_not_similarity" }] }],
    [first, second, { ...third, photo: "http://evidence.invalid/unsafe-photo" }],
  ]) assert.equal(await inspect({ attempts }), null);
  await assert.rejects(inspect({ phone: "+573000000001" }), /AUCO_MISMATCH/);
  replies["GET /veriface"] = terminal;
  assert.equal(await client.inspectFaceRestart(whatsappFace, "CAPTURE_HISTORY"), false);
  assert.equal(await client.inspectManualFace(whatsappFace), null);
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  assert.ok(calls.every(call => call.method === "GET" && call.headers.Authorization === keys.puk));
});

test("una secuencia mixta bloqueada permite comprobar solo la necesidad de una captura nueva",async()=>{
  const {client,data,replies,calls}=mock();
  const contactAt=Date.now()-60_000,noticeAt=Date.now()-1_000;
  const reading={...ocr,surname:"PEÑA",name:person.name};
  const attempts=["error_face_not_found","error_face_not_found","flow_error_not_similarity"].map((error,index)=>({
    date:contactAt+1000*(index+1),successful:false,similarity:index===2?20:0,
    identificationCardData:reading,identificationCardFront:`https://evidence.invalid/front-${index}?token`,
    ...(index===0?{identificationCardBack:"https://evidence.invalid/back?token"}:{}),
    photo:`https://evidence.invalid/selfie-${index}?token`,errorMessages:[{key:"FACE",error}],
  }));
  const original={...data,code:face.code,platform:"whatsapp",phone:contact.phone,status:"BLOCKED",finish:true,
    createdAt:contactAt,ocrData:reading,attempts};
  const inspect=(patch={})=>{replies["GET /veriface"]={...original,...patch};return client.inspectMixedCaptureRestart(whatsappFace,contactAt,noticeAt)};
  const proof=await inspect();
  assert.match(proof,/^[a-f0-9]{64}$/);
  assert.equal(await inspect({attempts:[...attempts].reverse()}),proof);
  assert.notEqual(await inspect({hash:"cambio"}),proof);
  for(const patch of [{status:"INVALIDATED"},{status:"VALIDATED"},{status:"APPROVED"},{finish:false},{hash:null},
    {emailValidated:keys.creator},{alert:"GUARDIAN"},{signals:[{severity:"ALERT"}]},{ocrData:null},
    {ocrData:{...reading,documentNumber:"999999999"}}, {attempts:attempts.slice(0,2)},
    {attempts:[attempts[0],{...attempts[1],successful:true},attempts[2]]},
    {attempts:[attempts[0],{...attempts[1],identificationCardData:{...reading,documentNumber:"999999999"}},attempts[2]]},
    {attempts:[attempts[0],attempts[1],{...attempts[2],photo:null}]},
    {attempts:[attempts[0],attempts[1],{...attempts[2],errorMessages:[{key:"FACE",error:"error_face_not_found"}]}]},
    {attempts:[attempts[0],attempts[1],{...attempts[2],alerts:[{}]}]},
  ]) assert.equal(await inspect(patch),null,JSON.stringify(patch));
  await assert.rejects(inspect({phone:"+573000000001"}),/AUCO_MISMATCH/);
  replies["GET /veriface"]=original;
  assert.equal((await client.getFace(whatsappFace)).status,"BLOCKED");
  assert.equal(await client.inspectManualFace(whatsappFace),null);
  assert.ok(calls.every(call=>call.method==="GET"&&call.headers.Authorization===keys.puk));
});

test("las aprobaciones final y manual reconocen el alias de Ñ solo con el nombre completo exacto", async () => {
  const { client, replies, calls, contactAt, approvedNoticeAt, incomplete, approved } = incompleteFaceFixture();
  const query = { ...whatsappFace, name: "ANA MARIA MUÑOZ LOPEZ" };
  const parts = { given: ["ANA", "MARIA"], surnames: ["MUÑOZ", "LOPEZ"] };
  const reading = { givenNames: "ANA MARIA", surname: "MUNOZ LOPEZ", name: "ANA MARIA MUNOZ LOPEZ",
    fullName: "MUÑOZ LOPEZ ANA MARIA", documentNumber: person.documentNumber };
  const exact = { ...reading, surname: "MUÑOZ LOPEZ", name: query.name };
  const capture = { ...whatsappAttempt, ...approved };
  const response = (root, last = root, status = "APPROVED") => ({
    ...incomplete, name: query.name, status, ocrData: root,
    attempts: [{ ...capture, identificationCardData: last }],
  });
  const final = async (root, last = root) => {
    replies["GET /veriface"] = response(root, last);
    return client.inspectFinalFaceApproval(query, contactAt, approvedNoticeAt, parts, true);
  };
  const manual = async (root, last = root) => {
    replies["GET /veriface"] = response(root, last, "VALIDATED");
    return client.inspectProviderValidatedFace(query, contactAt, approvedNoticeAt, parts);
  };
  const canonical = await final(exact);
  assert.match(canonical.digest, /^[a-f0-9]{64}$/);
  assert.equal((await final(reading)).digest, canonical.digest);
  assert.equal((await final(reading, exact)).digest, canonical.digest);
  assert.equal((await final({ ...reading, fullName: query.name })).digest, canonical.digest);
  const manualProof = await manual(reading);
  assert.match(manualProof, /^[a-f0-9]{64}$/);
  assert.equal(await manual(reading), manualProof);
  assert.match(await manual(reading, exact), /^[a-f0-9]{64}$/);
  for (const contradictory of [
    { ...reading, fullName: "MUÑOZ OTRO ANA MARIA" },
    { ...reading, name: "ANA MARIA MUNOZ OTRO" },
    { ...reading, surname: "MUNOZ OTRO" },
    { ...reading, documentNumber: "987654321" },
  ]) {
    assert.equal(await final(contradictory), null);
    assert.equal(await final(reading, contradictory), null);
    assert.equal(await manual(contradictory), null);
    assert.equal(await manual(reading, contradictory), null);
  }
  assert.ok(calls.every(call => call.method === "GET"));
});

test("la aprobación final usa dos componentes exactos del OCR sin depender de fotos", async () => {
  const { client, calls, replies, contactAt, approvedNoticeAt, incomplete } = incompleteFaceFixture();
  const input = { ...whatsappFace, name: "ANA MARIA LOPEZ PEREZ" };
  const parts = { given: ["ANA", "MARIA"], surnames: ["LOPEZ", "PEREZ"] };
  const reading = (givenNames, surname) => ({
    givenNames, surname, documentNumber: person.documentNumber,
    name: givenNames + " " + surname, fullName: surname + " " + givenNames,
  });
  const response = (ocrData, name = input.name) => ({
    ...incomplete, name, finish: undefined, ocrData,
    attempts: [
      { successful: false, date: contactAt + 1000,
        errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_document" }] },
      { successful: true, date: contactAt + 2000, identificationCardData: ocrData },
    ],
  });
  const inspect = (nameParts = parts, target = input) =>
    client.inspectFinalFaceApproval(target, contactAt, approvedNoticeAt, nameParts);
  for (const [given, surname] of [
    ["ANA MARIA", "ORTEGA RUIZ"],
    ["ROSA LAURA", "LOPEZ PEREZ"],
    ["ROSA MARIA", "LOPEZ RUIZ"],
  ]) {
    replies["GET /veriface"] = response(reading(given, surname));
    const proof = await inspect();
    assert.match(proof.digest, /^[a-f0-9]{64}$/);
    assert.equal(proof.approvedAt, contactAt + 2000);
    assert.deepEqual(Object.keys(proof).sort(), ["approvedAt", "digest"]);
  }
  for (const ocr of [
    { givenNames: "ANA MARIA", documentNumber: person.documentNumber, name: "ANA MARIA" },
    { surname: "LOPEZ PEREZ", documentNumber: person.documentNumber, fullName: "LOPEZ PEREZ" },
    reading("ANA MARIA", "ORTEGA"),
    reading("ROSA", "LOPEZ PEREZ"),
    reading("ANA", "LOPEZ"),
  ]) {
    replies["GET /veriface"] = response(ocr);
    assert.ok(await inspect(), JSON.stringify(ocr));
    assert.equal(await inspect({ ...parts, inferredFromFullName: true }), null);
  }

  const baseline = response(reading("ANA MARIA", "ORTEGA RUIZ"));
  replies["GET /veriface"] = baseline;
  const proof = await inspect();
  assert.equal((await inspect({ ...parts, inferredFromFullName: true })).digest, proof.digest);
  const [failed, approved] = baseline.attempts;
  replies["GET /veriface"] = { ...baseline, attempts: [
    { ...approved, identificationCardFront: "https://evidence.invalid/unread", photo: null }, failed,
  ] };
  assert.equal((await inspect()).digest, proof.digest);
  const info = { code: "ALERT_PHONE_CHANGED", severity: "INFO" };
  replies["GET /veriface"] = { ...baseline, attempts: [failed, { ...approved, signals: [info] }] };
  assert.equal((await inspect()).digest, proof.digest);
  replies["GET /veriface"] = { ...baseline, signals: [info], attempts: [failed, { ...approved, signals: [info] }] };
  assert.equal((await inspect()).digest, proof.digest);
  assert.equal(await client.inspectFinalFaceApproval(input, contactAt, approvedNoticeAt), null);
  replies["GET /veriface"] = { ...baseline, ocrData: { givenNames: "ANA MARIA", documentNumber: person.documentNumber } };
  assert.ok(await inspect());
  replies["GET /veriface"] = { ...baseline, attempts: [
    { ...failed, ocrData: reading("ANA MARIAA", "OTRA PERSONA") }, approved,
  ] };
  assert.equal((await inspect()).digest, proof.digest);

  for (const ocr of [
    reading("ANA LUCIA", "ORTEGA RUIZ"),
    reading("ANA ANA", "ORTEGA RUIZ"),
    reading("LOPEZ PEREZ", "ANA MARIA"),
    { ...baseline.ocrData, fullName: "ANA CARMEN PEREZ GOMEZ" },
  ]) {
    replies["GET /veriface"] = response(ocr);
    assert.equal(await inspect(), null);
  }
  const repeated = { ...input, name: "ANA ANA LOPEZ PEREZ" };
  replies["GET /veriface"] = response(reading("ANA LUCIA", "ORTEGA RUIZ"), repeated.name);
  assert.equal(await inspect({ ...parts, given: ["ANA", "ANA"] }, repeated), null);
  const compound = { ...input, name: "ANA MARIA DE LA CRUZ" };
  const compoundParts = { given: ["ANA MARIA", ""], surnames: ["DE LA", "CRUZ"] };
  replies["GET /veriface"] = response(reading("ANA MARIA", "DE LA CRUZ"), compound.name);
  assert.ok(await inspect(compoundParts, compound));
  replies["GET /veriface"] = response(reading("ANA MARIA", "ROSAS CRUZ"), compound.name);
  assert.equal(await inspect(compoundParts, compound), null);

  for (const change of [
    { status: "EXPIRED" }, { status: "INVALIDATED" }, { finish: false }, { finish: true, finished: false },
    { emailValidated: keys.creator }, { alert: "GUARDIAN" }, { signals: [{ severity: "ALERT" }] },
    { errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
    { ocrData: { ...baseline.ocrData, documentNumber: "200000000" } }, { ocrData: null },
    { attempts: [failed, { ...approved, identificationCardData: { ...baseline.ocrData, documentNumber: "200000000" } }] },
    { attempts: [failed, { ...approved, identificationCardData: reading("ROSA MARIA", "LOPEZ RUIZ") }] },
    { ocrData: { givenNames: "ANA", documentNumber: person.documentNumber }, attempts: [
      failed, { ...approved, identificationCardData: { surname: "LOPEZ", documentNumber: person.documentNumber } },
    ] },
    { attempts: [{ ...failed, identificationCardData: { ...baseline.ocrData, documentNumber: "200000000" } }, approved] },
    { attempts: [{ ...failed, ocrData: { ...baseline.ocrData, documentNumber: "200000000" } }, approved] },
    { attempts: [{ ...failed, ocrData: { ...baseline.ocrData, alert: "GUARDIAN" } }, approved] },
    { attempts: [{ ...failed, signals: [{ severity: "INFO" }] }, approved] },
    { attempts: [{ ...failed, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] }, approved] },
    { attempts: [failed, { ...approved, signals: [info], alerts: [{ code: "GUARDIAN" }] }] },
    ...[
      [{ ...info, severity: "ALERT" }], [{ ...info, severity: "REPORT" }], [{ ...info, severity: "UNKNOWN" }],
      [{ ...info, code: "" }], [null], info, [{ ...info, alert: "GUARDIAN" }],
    ].map(signals => ({ attempts: [failed, { ...approved, signals }] })),
    { attempts: [{ ...failed, date: contactAt - 1 }, approved] },
    { attempts: [failed, { ...approved, date: approvedNoticeAt + 60_001 }] },
    { attempts: [failed, { ...approved, date: failed.date }] },
    { attempts: [{ ...failed, successful: true }, approved] },
  ]) {
    replies["GET /veriface"] = { ...baseline, ...change };
    assert.equal(await inspect(), null, JSON.stringify(change));
  }
  replies["GET /veriface"] = baseline;
  assert.equal(await client.inspectFinalFaceApproval(input, contactAt, contactAt - 1, parts), null);
  await assert.rejects(inspect(parts, { ...input, phone: "+573000000001" }), /AUCO_MISMATCH/);
  assert.ok(calls.every(call => call.method === "GET" && call.url === api + "/veriface?code=" + face.code &&
    call.headers.Authorization === keys.puk));
});

test("la aprobación final admite rostro no detectado en capturas anteriores sin alertas", async () => {
  const { client, calls, replies, contactAt, approvedNoticeAt, exactOcr, failed, approved, incomplete } = incompleteFaceFixture();
  const noFace = { key: "FACE", error: "error_face_not_found" };
  const first = { ...failed, errorMessages: [noFace] };
  const second = { ...first, date: contactAt + 2000, identificationCardBack: undefined };
  const last = { ...approved, date: contactAt + 3000, identificationCardBack: undefined, photo: whatsappAttempt.photo };
  const inspect = (attempts = [first, second, last]) => {
    replies["GET /veriface"] = { ...incomplete, attempts };
    return client.inspectFinalFaceApproval(whatsappFace, contactAt, approvedNoticeAt);
  };

  const proof = await inspect();
  assert.equal(proof?.approvedAt, last.date);
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  assert.equal(await client.inspectIncompleteApprovedFace(whatsappFace, contactAt, approvedNoticeAt), false);
  for (const attempts of [
    [{ ...first, errorMessages: [{ ...noFace, key: "ID_FRONT" }] }, second, last],
    [{ ...first, errorMessages: [{ key: "FACE", error: "error_not_similarity" }] }, second, last],
    [{ ...first, errorMessages: [{ ...noFace, alert: "GUARDIAN" }] }, second, last],
    [{ ...first, identificationCardData: { ...exactOcr, documentNumber: "200000000" } }, second, last],
    [first, second, { ...last, errorMessages: [noFace] }],
  ]) assert.equal(await inspect(attempts), null);
  assert.ok(calls.every(call => call.method === "GET"));
});

test("la aprobación auténtica acumula una sola cédula correcta y la selfie final tras errores exclusivamente faciales", async () => {
  const { client, calls, replies, contactAt, approvedNoticeAt, incomplete, failed } = incompleteFaceFixture();
  const input = { ...whatsappFace, name: "ANA LOPEZ PEREZ" };
  const reading = { givenNames: "ANA", surname: "LOPEZ PEREZ", name: input.name,
    fullName: "LOPEZ PEREZ ANA", documentNumber: person.documentNumber };
  const first = { ...failed, identificationCardData: reading,
    errorMessages: [{ key: "FACE", error: "error_not_similarity" }] };
  const second = { successful: false, date: contactAt + 2000, photo: "https://evidence.invalid/second-face?temporary",
    errorMessages: [{ key: "FACE", error: "error_multiple_faces" }] };
  const last = { successful: true, date: contactAt + 3000, photo: "https://evidence.invalid/final-face?temporary", similarity: 94 };
  const baseline = { ...incomplete, name: input.name, ocrData: reading, attempts: [first, second, last] };
  const inspect = (patch = {}, strict = false, confirmed = false) => {
    replies["GET /veriface"] = { ...baseline, ...patch };
    return client.inspectFinalFaceApproval(input, contactAt, approvedNoticeAt, undefined, strict, confirmed);
  };
  const proof = await inspect();
  assert.equal(proof?.approvedAt, last.date);
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  assert.equal((await inspect({ attempts: [last, first, second] })).digest, proof.digest);
  assert.equal((await inspect({ attempts: [first, second, { ...last, photo: last.photo + "-new-token" }] })).digest, proof.digest);
  assert.notEqual((await inspect({ attempts: [first, second, { ...last, photo: "https://evidence.invalid/another-face" }] })).digest, proof.digest);
  assert.equal(await inspect({}, true), null);
  assert.equal(await inspect({}, true, true), null);
  for (const patch of [
    { status: "INVALIDATED" }, { finish: false }, { finish: undefined }, { hash: "" },
    { signals: [{severity: "ALERT", code: "GUARDIAN"}] }, { ocrData: null },
    { ocrData: { ...reading, documentNumber: "200000000" } },
    { ocrData: { ...reading, surname: "OTRA PERSONA" } },
    { attempts: [{ ...first, identificationCardData: null }, second, last] },
    { attempts: [{ ...first, identificationCardData: { ...reading, documentNumber: "200000000" } }, second, last] },
    { attempts: [{ ...first, identificationCardFront: null }, second, last] },
    { attempts: [{ ...first, identificationCardBack: first.photo }, second, last] },
    { attempts: [{ ...first, errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_document" }] }, second, last] },
    { attempts: [{ ...first, errorMessages: [{key: "FACE", error: "error_not_similarity", alert: "GUARDIAN"}] }, second, last] },
    { attempts: [first, { ...second, identificationCardData: reading }, last] },
    { attempts: [first, { ...second, successful: true }, last] },
    { attempts: [first, second, { ...last, photo: second.photo }] },
    { attempts: [first, second, { ...last, similarity: undefined }] },
    { attempts: [first, second, { ...last, successful: false }] },
    { attempts: [first, second, { ...last, date: approvedNoticeAt + 60_001 }] },
  ]) assert.equal(await inspect(patch), null, JSON.stringify(patch));
  assert.ok(calls.every(call => call.method === "GET"));
});

test("la aprobación final distingue una cédula ausente en un frente rechazado de una contradicción", async () => {
  const { client, calls, replies, contactAt, approvedNoticeAt, failed, approved, incomplete } = incompleteFaceFixture();
  const input = { ...whatsappFace, name: "ANA MARIA LOPEZ PEREZ" };
  const parts = { given: ["ANA", "MARIA"], surnames: ["LOPEZ", "PEREZ"], inferredFromFullName: true };
  const frontFailed = { key: "ID_FRONT", error: "error_identification_not_document" };
  const reading = {
    givenNames: "ANA MARIA", surname: "LOPEZ RUIZ", name: "ANA MARIA LOPEZ RUIZ",
    fullName: "LOPEZ RUIZ ANA MARIA", documentNumber: person.documentNumber,
  };
  const first = { ...failed, identificationCardData: {}, errorMessages: [frontFailed] };
  const last = { ...approved, identificationCardData: reading };
  const inspect = (attempt = first, final = last, ocrData = reading) => {
    replies["GET /veriface"] = { ...incomplete, name: input.name, ocrData, attempts: [attempt, final] };
    return client.inspectFinalFaceApproval(input, contactAt, approvedNoticeAt, parts);
  };

  const proof = await inspect();
  assert.equal(proof?.approvedAt, last.date);
  assert.equal((await inspect({ ...first, identificationCardData: { documentNumber: null } }))?.digest, proof.digest);
  for (const number of ["200000000", "", "INVALIDO", 123456789]) {
    assert.equal(await inspect({ ...first, identificationCardData: { documentNumber: number } }), null);
  }
  for (const attempt of [
    { ...first, identificationCardData: { alert: "GUARDIAN" } },
    { ...first, errorMessages: [{ ...frontFailed, key: "ID_BACK" }] },
    { ...first, errorMessages: [{ key: "FACE", error: "error_face_not_found" }] },
    { ...first, errorMessages: [frontFailed, { key: "FACE", error: "error_face_not_found" }] },
    { ...first, ocrData: {} },
    { ...first, ocrData: { documentNumber: "200000000" } },
  ]) assert.equal(await inspect(attempt), null);
  const noDocument = { ...reading, documentNumber: undefined };
  assert.equal(await inspect(first, { ...last, identificationCardData: noDocument }), null);
  assert.equal(await inspect(first, last, noDocument), null);
  assert.ok(calls.every(call => call.method === "GET"));
});

test("la evidencia para revisión del portal fija el frente nuevo, reverso y selfie con procedencia estable", async () => {
  const fixture = incompleteFaceFixture();
  const { client, calls, replies, contactAt, approvedNoticeAt, exactOcr, failed, approved } = fixture;
  const frontError = { key: "ID_FRONT", error: "error_identification_not_document" };
  const first = { ...failed, similarity: 91, errorMessages: [frontError] };
  const incomplete = { ...fixture.incomplete, attempts: [first, approved] };
  const inspect = () => client.inspectPortalApprovedFace(whatsappFace, contactAt, approvedNoticeAt);
  replies["GET /veriface"] = incomplete;
  const proof = await inspect();
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  assert.equal(proof.firstAttemptAt, first.date);
  assert.equal(proof.lastAttemptAt, approved.date);
  assert.deepEqual(Object.keys(proof).sort(), ["digest", "firstAttemptAt", "lastAttemptAt"]);
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");

  replies["GET /veriface"] = { ...incomplete, attempts: [
    { ...approved, identificationCardFront: approved.identificationCardFront.replace("?temporary", "?rotated") },
    { ...first, photo: first.photo.replace("?temporary", "?renewed") },
  ] };
  assert.equal((await inspect()).digest, proof.digest);
  for (const changed of [
    { hash: "other-authenticated-validation" },
    { attempts: [{ ...first, date: first.date + 1 }, approved] },
    { attempts: [{ ...first, photo: "https://evidence.invalid/other-photo" }, approved] },
    { attempts: [{ ...first, errorMessages: [{ ...frontError, error: "error_identification_not_identification" }] }, approved] },
  ]) {
    replies["GET /veriface"] = { ...incomplete, ...changed };
    assert.notEqual((await inspect()).digest, proof.digest);
  }

  for (const changed of [
    { status: "INVALIDATED" }, { emailValidated: keys.creator }, { alerts: [{ code: "GUARDIAN" }] },
    { attempts: [failed, approved] },
    { attempts: [{ ...first, errorMessages: [{ ...frontError, key: "ID_BACK" }] }, approved] },
    { attempts: [{ ...first, errorMessages: [frontError, frontError] }, approved] },
    { attempts: [{ ...first, identificationCardData: null }, approved] },
    { attempts: [{ ...first, identificationCardData: { ...exactOcr, documentNumber: "200.000.000" } }, approved] },
    { attempts: [{ ...first, identificationCardData: { ...exactOcr, name: "ANA PÉREZ" } }, approved] },
    { attempts: [{ ...first, identificationCardBack: null }, approved] },
    { attempts: [{ ...first, photo: null }, approved] },
    { attempts: [{ ...first, photo: first.identificationCardBack.replace("?temporary", "?different") }, approved] },
    { attempts: [first, { ...approved, identificationCardFront: first.identificationCardFront }] },
    { attempts: [first, { ...approved, date: first.date - 1 }] },
  ]) {
    replies["GET /veriface"] = { ...incomplete, ...changed };
    assert.equal(await inspect(), null);
  }
  replies["GET /veriface"] = incomplete;
  assert.equal(await client.inspectPortalApprovedFace(whatsappFace, contactAt + 1001, approvedNoticeAt), null);
  await assert.rejects(client.inspectPortalApprovedFace({ ...whatsappFace, phone: "+573000000001" },
    contactAt, approvedNoticeAt), /AUCO_MISMATCH/);
  assert.ok(calls.every(call => call.method === "GET" && call.url === api + "/veriface?code=" + face.code &&
    call.headers.Authorization === keys.puk));
});

async function cancellationFixture() {
  const fixture = mock();
  await fixture.client.uploadDocument(whatsappUpload);
  fixture.calls.length = 0;
  const { document, roadmap } = fixture;
  document.status = "CREATED";
  document.signProfile[0].status = "NOTIFICATION";
  document.data = { code: doc.code, signFinish: false };
  roadmap.participants[0].phone = contact.phone;
  const notice = { action: "NOTIFICATION_SIGN", participant: doc.signerId, platform: "WHATSAPP",
    by: contact.phone, timestamp: new Date(Date.now() - 60000).toISOString() };
  roadmap.activityLog = [notice];
  const cancelEvent = () => ({ action: "CANCEL_SIGN", platform: "ARCHIVE", participant: "ARCHIVE",
    by: keys.creator, timestamp: new Date().toISOString() });
  fixture.replies["POST /document/cancel"] = () => {
    document.status = "REJECTED";
    roadmap.activityLog.push(cancelEvent());
    return { success: 1, errors: { cant: 0 } };
  };
  return { ...fixture, notice, cancelEvent };
}

test("cancela un solo folio pendiente con llave privada y exige confirmación de AUCO antes de devolver éxito", async () => {
  const { client, document, calls, roadmap } = await cancellationFixture();
  assert.equal(await client.inspectUnsignedCancellationTarget(whatsappDoc), true);
  assert.equal(await client.confirmCancellation(whatsappDoc), false);
  assert.equal(await client.cancelUnsignedDocument(whatsappDoc), true);
  const writes = calls.filter(call => call.method === "POST");
  assert.equal(writes.length, 1);
  const [write] = writes;
  assert.equal(write.url, api + "/document/cancel");
  assert.equal(write.headers.Authorization, keys.prk);
  assert.equal(write.redirect, "error");
  assert.deepEqual(write.body.codes, [doc.code]);
  assert.equal(write.body.email, keys.creator);
  assert.equal(typeof write.body.message, "string");
  assert.deepEqual(Object.keys(write.body).sort(), ["codes", "email", "message"]);
  for (const read of calls.filter(call => call.method === "GET")) {
    assert.equal(new URL(read.url).searchParams.get("code"), doc.code);
    assert.equal(read.headers.Authorization, keys.puk);
  }
  assert.equal(await client.confirmCancellation(whatsappDoc), true);
  assert.equal(await client.confirmCancellation(whatsappDoc, Date.now() + 1000), false);
  await assert.rejects(client.cancelUnsignedDocument(whatsappDoc), /AUCO_CANCEL_CONFLICT/);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
  document.status = "CREATED";
  assert.equal(await client.confirmCancellation(whatsappDoc), false);
  document.status = "REJECTED";
  roadmap.activityLog.push({ ...roadmap.activityLog.at(-1), action: "REACTIVATION_SIGN" });
  assert.equal(await client.confirmCancellation(whatsappDoc), false);
});

test("no cancela firmas hechas o rechazadas, historiales ambiguos ni un folio de otro contacto", async () => {
  for (const action of ["PARTICIPANT_SIGN", "PARTICIPANT_REJECT", "CANCEL_SIGN",
    "REACTIVATION_SIGN", "UNKNOWN_EVENT"]) {
    const { client, calls, roadmap, notice } = await cancellationFixture();
    roadmap.activityLog.push({ ...notice, action });
    assert.equal(await client.inspectUnsignedCancellationTarget(whatsappDoc), false);
    await assert.rejects(client.cancelUnsignedDocument(whatsappDoc), /AUCO_CANCEL_CONFLICT/);
    assert.equal(calls.filter(call => call.method === "POST").length, 0);
  }
  const { client, calls, document } = await cancellationFixture();
  await assert.rejects(client.cancelUnsignedDocument({ ...whatsappDoc, phone: "+573000000003" }), /AUCO_MISMATCH/);
  document.data.signFinish = true;
  assert.equal(await client.inspectUnsignedCancellationTarget(whatsappDoc), false);
  assert.equal(calls.filter(call => call.method === "POST").length, 0);
});

test("una cancelación ambigua no ocasiona un segundo POST y se puede comprobar por lectura", async () => {
  const fixtures = [
    ({ document }) => { document.status = "REJECTED"; return { success: 1, errors: { cant: 0, documents: [doc.code] } }; },
    () => ({ success: 0, errors: { cant: 1, documents: [doc.code] } }),
    () => { throw Error("Timeout simulado"); },
  ];
  for (const response of fixtures) {
    const fixture = await cancellationFixture();
    const { client, calls, replies, document, roadmap, cancelEvent } = fixture;
    replies["POST /document/cancel"] = () => response(fixture);
    await assert.rejects(client.cancelUnsignedDocument(whatsappDoc), /AUCO_(CANCEL_UNCERTAIN|UNAVAILABLE)/);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
    assert.equal(await client.confirmCancellation(whatsappDoc), false);
    document.status = "REJECTED";
    roadmap.activityLog.push({ ...cancelEvent(), by: "other@demo.local" });
    assert.equal(await client.confirmCancellation(whatsappDoc), false);
    roadmap.activityLog[roadmap.activityLog.length - 1] = cancelEvent();
    assert.equal(await client.confirmCancellation(whatsappDoc), true);
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
  }
});

test("acepta la respuesta de Stage sin CANCEL_SIGN solo después de un ACK autenticado", async () => {
  const { client, replies, document, roadmap, calls, notice, cancelEvent } = await cancellationFixture();
  delete roadmap.participants[0].phone;
  delete document.signProfile[0].role;
  roadmap.activityLog = [];
  const requestedAt = Date.now();
  replies["POST /document/cancel"] = () => {
    document.status = "REJECTED";
    return { success: 1, errors: { cant: 0, documents: [] } };
  };
  assert.equal(await client.cancelUnsignedDocument(whatsappDoc), true);
  assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt), false);
  assert.equal(await client.confirmCancellation(whatsappDoc, undefined, true), false);
  assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt, true), true);
  assert.equal(await client.confirmCancellation(whatsappDoc, Date.now() + 5000, true), false);
  roadmap.activityLog = [notice];
  assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt, true), true);
  for (const action of ["PARTICIPANT_SIGN", "PARTICIPANT_REJECT", "REACTIVATION_SIGN"]) {
    roadmap.activityLog = [notice, { ...notice, action }];
    assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt, true), false);
  }
  roadmap.activityLog = [];
  document.signProfile[0].status = "REJECT";
  assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt, true), false);
  roadmap.activityLog = [notice, cancelEvent()];
  assert.equal(await client.confirmCancellation(whatsappDoc, requestedAt), true);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});

test("un rechazo previo solo admite lectura y firma inequívocas posteriores del mismo WhatsApp", async()=>{
  const { client, roadmap }=mock();
  const identityAt=Date.parse("2026-01-01T10:30:00Z");
  const args={...whatsappDoc,identityAt};
  const log=["NOTIFICATION_SIGN","PARTICIPANT_REJECT","PARTICIPANT_READ","PARTICIPANT_SIGN"]
    .map((action,i)=>({action,participant:doc.signerId,platform:"WHATSAPP",by:contact.phone.slice(1),
      timestamp:new Date(identityAt+(i+1)*1000).toISOString()}));
  roadmap.participants[0].phone=contact.phone;
  roadmap.activityLog=log;
  const result=await client.getRoadmap(args);
  assert.equal(result.signed,true);
  assert.equal(result.priorRejection,true);
  assert.equal(result.rejectedAt,identityAt+2000);
  assert.equal((await client.getRoadmap(whatsappDoc)).review,true);
  assert.equal((await client.getRoadmap({...args,identityAt:identityAt+5000})).review,true);
  for(const change of [
    log.slice(0,2),[...log,log[1]],log.filter((_,i)=>i!==2),
    [log[0],log[2],log[1],log[3]], [log[0],log[1],log[3],log[2]],
    ...[{timestamp:log[2].timestamp},{by:undefined},{by:"+573000000003"},{participant:"BB"},
      {timestamp:"invalida"},{platform:"EMAIL"},{action:"UPDATE_SIGNER"}]
      .map(item=>log.map((e,i)=>i===1?{...e,...item}:e))
  ]){
    roadmap.activityLog=change;
    const denied=await client.getRoadmap(args);
    assert.equal(denied.review,true);
    assert.equal(denied.signed,false);
  }
  roadmap.activityLog=log;
  roadmap.participants[0].status="REJECT";
  assert.equal((await client.getRoadmap(args)).review,true);
});

test("reactiva un folio rechazado dos veces solo con evento de archivo y recordatorio del mismo WhatsApp", async()=>{
  const {client,roadmap,document}=mock();
  const identityAt=Date.parse("2026-01-01T10:30:00Z");
  const args={...whatsappDoc,identityAt};
  const actions=["NOTIFICATION_SIGN","PARTICIPANT_REJECT","PARTICIPANT_REJECT","REACTIVATION_SIGN",
    "REMINDER_SIGN","PARTICIPANT_READ","PARTICIPANT_SIGN"];
  const log=actions.map((action,i)=>({
    action,participant:i===3?"ARCHIVE":doc.signerId,platform:i===3?"ARCHIVE":"WHATSAPP",
    by:i===3?keys.creator:contact.phone.slice(1),timestamp:new Date(identityAt+(i+1)*1000).toISOString(),
  }));
  roadmap.participants[0].phone=contact.phone;
  roadmap.activityLog=log;
  const result=await client.getRoadmap(args);
  assert.equal(result.signed,true);
  assert.equal(result.priorRejection,true);
  assert.equal(result.rejectedAt,identityAt+2000);
  assert.equal(result.lastRejectedAt,identityAt+3000);
  assert.equal(result.reactivatedAt,identityAt+4000);
  assert.equal(result.notifiedAt,identityAt+5000);
  assert.equal(result.readAt,identityAt+6000);
  assert.equal(result.signedAt,identityAt+7000);
  roadmap.activityLog=log.filter(item=>item.action!=="PARTICIPANT_REJECT");
  assert.equal((await client.getRoadmap(args)).signed,false);
  assert.equal((await client.getRoadmap({...args,reactivation:"REJECTED"})).signed,false);
  roadmap.author={email:keys.creator};
  const expired=await client.getRoadmap({...args,reactivation:"EXPIRED"});
  assert.equal(expired.signed,true);
  assert.equal(expired.afterExpiry,true);
  assert.equal(expired.priorRejection,undefined);
  assert.equal(expired.reactivatedAt,result.reactivatedAt);
  assert.equal(expired.signedAt,result.signedAt);
  for (const patch of [
    {by:"otra@demo.local"},{platform:"WHATSAPP"},{participant:doc.signerId},{signals:[{severity:"BLOCK"}]},
  ]) {
    roadmap.activityLog=log.map((event,i)=>i===3?{...event,...patch}:event);
    assert.equal((await client.getRoadmap(args)).review,true);
  }
  for (const change of [
    log.slice(0,-1),log.filter((_,i)=>i!==3),log.filter((_,i)=>i!==4),
    [...log.slice(0,4),log[3],...log.slice(4)],
    log.map((event,i)=>i===4?{...event,by:"+573000000011"}:event),
    log.map((event,i)=>i===5?{...event,participant:"BB"}:event),
    log.map((event,i)=>i===6?{...event,action:"UPDATE_SIGNER"}:event),
  ]) {
    roadmap.activityLog=change;
    assert.equal((await client.getRoadmap(args)).signed,false);
  }
  roadmap.activityLog=log;
  roadmap.participants[0].status="REJECT";
  assert.equal((await client.getRoadmap(args)).review,true);
  delete roadmap.participants[0].status;
  await client.uploadDocument(whatsappUpload);
  assert.equal((await client.getDocument({...whatsappDoc,forReactivation:true})).status,"FINISH");
  document.hash="synthetic-final-hash";
  document.signProfile[0].status="REJECT";
  const stale=await client.getDocument({...whatsappDoc,forReactivation:true});
  assert.equal(stale.signerStatus,"REJECT");
  assert.equal(stale.url,url);
  assert.equal(stale.hash,document.hash);
  assert.equal((await client.getDocument(whatsappDoc)).url,undefined);
  document.signals=[{severity:"ALERT"}];
  await assert.rejects(client.getDocument({...whatsappDoc,forReactivation:true}),/AUCO_MISMATCH/);
});

test("la conversión de WhatsApp a correo conserva los hitos originales y admite recordatorios opcionales",async()=>{
  const {client,document,roadmap,calls}=mock();
  const identityAt=Date.parse("2026-01-01T10:30:00Z");
  await client.uploadDocument(whatsappUpload);
  const sequence=["NOTIFICATION_SIGN","PARTICIPANT_READ","REMINDER_SIGN","UPDATE_SIGN",
    "UPDATE_SIGNER","PARTICIPANT_READ","PARTICIPANT_SIGN"];
  const log=sequence.map((action,i)=>({action,participant:doc.signerId,platform:i<3?"WHATSAPP":"EMAIL",
    by:i<3?contact.phone.slice(1):contact.email,timestamp:new Date(identityAt+(i+1)*1000).toISOString()}));
  roadmap.activityLog=log;
  roadmap.participants[0].phone=contact.phone;
  const proof=await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt);
  assert.match(proof.digest,/^[a-f0-9]{64}$/);
  assert.equal(proof.signedAt,identityAt+7000);
  assert.equal(proof.url,url);
  assert.equal(proof.remindedAt,identityAt+3000);
  roadmap.activityLog=log.filter((_,i)=>i!==2);
  const noReminder=await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt);
  assert.equal(noReminder.remindedAt,null);
  assert.equal(noReminder.signedAt,proof.signedAt);
  assert.notEqual(noReminder.digest,proof.digest);
  const extra=(i,action)=>({...log[i],action,timestamp:identityAt+(i+1)*1000+250});
  roadmap.activityLog=[log[0],log[1],extra(1,"READ_PARTICIPANT"),log[2],extra(2,"REMINDER_SIGN"),
    log[3],log[4],extra(4,"REMINDER_SIGN"),log[5],extra(5,"PARTICIPANT_READ"),log[6],extra(6,"NOTIFICATION_FINISH")];
  assert.equal((await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt)).digest,proof.digest);
  roadmap.activityLog[2].by="+573000000001";
  assert.equal(await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt),null);
  roadmap.activityLog=log;
  assert.equal((await client.getRoadmap({...whatsappDoc,identityAt})).review,true);
  for(const change of [
    log.slice(0,-1),log.filter((_,i)=>i!==4),[...log,log[6]],
    log.filter((_,i)=>i!==1),log.filter((_,i)=>i!==3),log.filter((_,i)=>i!==5),
    log.map((event,i)=>i===3?{...event,by:keys.creator}:event),
    log.map((event,i)=>i===6?{...event,by:"otro@demo.local"}:event),
    log.map((event,i)=>i===2?{...event,by:"+573000000001"}:event),
    log.map((event,i)=>i===4?{...event,participant:"BB"}:event),
    log.map((event,i)=>i===5?{...event,timestamp:log[2].timestamp}:event),
    log.map((event,i)=>i===3?{...event,signals:[{severity:"ALERT"}]}:event),
  ]) {
    roadmap.activityLog=change;
    assert.equal(await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt),null);
  }
  roadmap.activityLog=log;
  document.signProfile[0].options={camera:"photo",otpCode:"email",whatsapp:false};
  assert.equal((await client.inspectHistoricalEmailSignature(whatsappDoc,identityAt)).digest,proof.digest);
  await assert.rejects(client.getDocument(whatsappDoc),/AUCO_SIGNER_CONFIG/);
  document.signProfile[0].options.otpCode="phone";
  await assert.rejects(client.inspectHistoricalEmailSignature(whatsappDoc,identityAt),/AUCO_SIGNER_CONFIG/);
  assert.equal(calls.filter(call=>call.method==="POST").length,1);
});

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

test("renueva una invitación vencida solo si AUCO confirma que está sin uso", async () => {
  const { client, calls, replies, data } = mock();
  const contactAt = Date.parse("2026-01-01T10:20:00Z");
  const expired = { ...data, platform: "whatsapp", phone: contact.phone, status: "EXPIRED", attempts: [], ocrData: null };
  replies["GET /veriface"] = expired;
  assert.equal(await client.inspectExpiredFaceRestart(whatsappFace, "UNUSED", contactAt), true);
  for (const patch of [{ status: "INPROGRESS" }, { status: "INVALIDATED" }, { attempts: [ok] }, { ocrData: ocr },
    { photo: whatsappAttempt.photo }, { alerts: ["FRAUD"] }, { signals: [{ code: "NOTE", severity: "INFO" }] }]) {
    replies["GET /veriface"] = { ...expired, ...patch };
    assert.equal(await client.inspectExpiredFaceRestart(whatsappFace, "UNUSED", contactAt), false);
  }
  replies["GET /veriface"] = { ...expired, phone: "+573000000001" };
  await assert.rejects(client.inspectExpiredFaceRestart(whatsappFace, "UNUSED", contactAt), /AUCO_MISMATCH/);
  assert.ok(calls.every(call => call.method === "GET"));
});

test("las invitaciones aprobadas con evidencia incompleta solo admiten otra captura ligada al aviso", async () => {
  const { client, calls, replies, data } = mock();
  const contactAt = Date.parse("2026-01-01T10:20:00Z");
  const noticeAt = Date.parse("2026-01-01T10:32:00Z");
  const first = { successful: false, date: "2026-01-01T10:22:00Z",
    errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_identification" }] };
  const approved = { ...whatsappAttempt, identificationCardBack: undefined, photo: undefined };
  const incomplete = { ...data, platform: "whatsapp", phone: contact.phone, attempts: [approved, first],
    signals: [{ code: "NOTE", severity: "INFO" }] };
  const inspect = (patch = {}) => {
    replies["GET /veriface"] = { ...incomplete, ...patch };
    return client.inspectExpiredFaceRestart(whatsappFace, "INCOMPLETE", contactAt, noticeAt);
  };
  assert.equal(await inspect(), true);
  for (const patch of [
    { status: "VALIDATED" },
    { attempts: [whatsappAttempt, first] },
    { attempts: [approved, { ...first, date: "2026-01-01T10:19:00Z" }] },
    { attempts: [approved, { ...first, ocrData: { ...ocr, documentNumber: "123456780" } }] },
    { attempts: [{ ...approved, date: "2026-01-01T10:34:00Z" }, first] },
    { signals: [{ code: "FRAUD", severity: "WARNING" }] },
  ]) assert.equal(await inspect(patch), false);
  assert.equal(await client.inspectExpiredFaceRestart(whatsappFace, "INCOMPLETE", contactAt), false);
  assert.ok(calls.every(call => call.method === "GET"));
});

test("una lectura intermedia contradictoria solo permite repetir las fotos tras tres fallos técnicos de documento", async () => {
  const { client, calls, replies, data } = mock();
  const correct = { ...ocr, name: person.name, surname: "PEÑA", documentNumber: person.documentNumber };
  const different = { ...correct, documentNumber: "123456780" };
  const failure = (minute, reading, error = "error_identification_not_identification") => ({
    successful: false, date: "2026-01-01T10:" + minute + ":00Z", identificationCardData: reading,
    errorMessages: [{ key: "ID_FRONT", error }],
  });
  const first = { ...whatsappAttempt, ...failure(30, correct) };
  const middle = failure(31, different);
  const last = failure(32, correct, "error_identification_not_document");
  const original = { ...data, platform: "whatsapp", phone: contact.phone, code: face.code,
    status: "VALIDATED", finish: true, ocrData: correct, attempts: [first, middle, last] };
  const inspect = (patch = {}, input = whatsappFace) => {
    replies["GET /veriface"] = { ...original, ...patch };
    return client.inspectFaceRestart(input, "OCR_RECAPTURE", true);
  };
  assert.equal(await inspect({ attempts: [last, first, middle] }), true, "se contrasta la secuencia cronológica");
  assert.equal(await inspect(), true);
  assert.equal(await client.inspectFaceRestart(whatsappFace, "CAPTURE_HISTORY"), false);
  await assert.rejects(client.inspectFaceRestart(whatsappFace, "CAPTURE_HISTORY", true), /AUCO_CAPTURE_OCR_MISMATCH/);
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  assert.equal(await client.inspectSurname(whatsappFace, true), null);
  assert.equal(await client.inspectManualFace(whatsappFace), null);
  replies["GET /veriface"] = { ...original, emailValidated: "operator@demo.local" };
  assert.equal(await client.inspectManualFace(whatsappFace), null, "el revisor tampoco corrige la cédula contradictoria");
  assert.equal(await inspect({}, face), false);
  for (const patch of [{ phone: "+573000000001" }, { custom: {} }, { identificationNumber: different.documentNumber }]) {
    await assert.rejects(inspect(patch), /AUCO_MISMATCH/);
  }
  for (const patch of [
    ...["BLOCKED", "INVALIDATED", "APPROVED", "INPROGRESS", "EXPIRED"].map(status => ({ status })),
    { finish: false }, { finish: undefined }, { finished: false },
    { status: "EXPIRED", attempts: [], ocrData: null },
    { signals: [{ severity: "ALERT" }] }, { alerts: ["fraud"] }, { errorMessages: ["reject"] },
    { ocrData: different }, { ocrData: undefined }, { ocrData: { ...correct, name: "OTRA" } },
    { ocrData: { ...correct, signals: [{ severity: "ALERT" }] } },
    { attempts: [first, last] }, { attempts: [first, middle, last, last] },
    { attempts: [{ ...first, identificationCardData: different }, middle, last] },
    { attempts: [first, middle, { ...last, identificationCardData: different }] },
    { attempts: [first, middle, { ...last, identificationCardData: undefined }] },
    ...[{ successful: true }, { successful: undefined }, { date: "invalid" }, { date: first.date },
      { date: "2026-01-01T10:33:00Z" },
      { signals: [{ severity: "REPORT" }] }, { alerts: ["fraud"] },
      { identificationCardData: { ...different, signals: [{ severity: "ALERT" }] } },
      { identificationCardData: { ...different, name: "OTRA" } },
      { ocrData: { ...different, documentNumber: "111111111" } },
      { identificationCardData: correct }, { identificationCardData: { ...correct, documentNumber: "123.456.789" } },
      { identificationCardData: { ...different, documentNumber: "?" } },
      { errorMessages: [] }, { errorMessages: [{ key: "FACE", error: "error_multiple_faces" }] },
      { errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
      { errorMessages: [...middle.errorMessages, { key: "ID_FRONT", error: "unknown" }] },
    ].map(change => ({ attempts: [first, { ...middle, ...change }, last] })),
  ]) {
    assert.equal(await inspect(patch), false, JSON.stringify(patch));
  }
  assert.ok(calls.every(c => c.method === "GET" && c.url === api + "/veriface?code=" + face.code));
});

function manualFixture() {
  const fixture = mock();
  const first = { ...whatsappAttempt, successful: false,
    errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_document" }] };
  const second = { successful: false, date: "2026-01-01T10:31:00Z", photo: "https://evidence.invalid/photo2",
    errorMessages: [{ key: "FACE", error: "error_multiple_faces" }] };
  const third = { successful: false, date: "2026-01-01T10:32:00Z", photo: "https://evidence.invalid/photo3",
    errorMessages: [{ key: "FACE", error: "error_photo_not_face" }] };
  const manual = { ...fixture.data, platform: "whatsapp", phone: contact.phone, code: face.code,
    status: "VALIDATED", emailValidated: "operator@demo.local", finish: true, createdAt: "2026-01-01T10:29:00Z",
    attempts: [first, second, third] };
  const inspect = (patch = {}, input = whatsappFace, noticeContext) => {
    fixture.replies["GET /veriface"] = { ...manual, ...patch };
    return fixture.client.inspectManualFace(input, noticeContext);
  };
  return { ...fixture, inspect, first, second, third };
}

test("la decisión manual de AUCO genera una prueba estable, separada del éxito biométrico", async () => {
  const { client, calls, inspect, first, second, third } = manualFixture();
  assert.equal(await inspect({}, face), null);
  assert.equal(calls.length, 0);
  const result = await inspect();
  assert.deepEqual(Object.keys(result).sort(), ["digest", "firstAttemptAt", "lastAttemptAt"]);
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.equal(result.firstAttemptAt, Date.parse(first.date));
  assert.equal(result.lastAttemptAt, Date.parse(third.date));
  assert.equal((await client.getFace(whatsappFace)).status, "REVIEW");
  const renewed = { ...first, photo: first.photo + "=renewed" };
  assert.deepEqual(await inspect({ finish: undefined, finished: true, attempts: [third, renewed, second] }), result);
  for (const patch of [
    { emailValidated: "another@demo.local" }, { hash: "new-provider-hash" },
    { attempts: [first, second] }, { attempts: [first, { ...second, date: "2026-01-01T10:31:15Z" }, third] },
    { attempts: [first, { ...second, errorMessages: third.errorMessages }, third] },
    { attempts: [{ ...first, photo: "https://evidence.invalid/other" }, second, third] },
    { attempts: [first, second, { ...third, successful: true, errorMessages: [] }] },
  ]) {
    const changed = await inspect(patch);
    assert.ok(changed);
    assert.notEqual(changed.digest, result.digest);
  }
  for (const patch of [
    { attempts: [whatsappAttempt] }, { attempts: [first], ocrData: undefined },
    { attempts: [{ ...first, identificationCardData: undefined }] },
  ]) {
    const proof = await inspect(patch);
    assert.equal(proof.firstAttemptAt, proof.lastAttemptAt);
  }
  assert.ok(calls.every(c => c.method === "GET" && c.url === api + "/veriface?code=" + face.code &&
    c.headers.Authorization === keys.puk && c.body === undefined));
});

test("el correo omitido en una decisión manual exige ambos avisos autenticados y una prueba independiente", async () => {
  const { inspect, first, second, third } = manualFixture();
  const hash = value => crypto.createHash("sha256").update(value).digest("hex");
  const faceHash = hash("veriface:" + face.code);
  const eventKey = hash("finser.auco.manual-face.v1:" + faceHash);
  const captureBlockKey = hash("finser.auco.capture-block.v1:" + faceHash + ":1");
  const context = { eventKey, captureBlockKey };
  const omitted = { emailValidated: undefined };
  assert.equal(await inspect(omitted), null);
  const regular = await inspect();
  assert.deepEqual(await inspect({}, whatsappFace, context), regular);
  const proof = await inspect(omitted, whatsappFace, context);
  assert.equal(proof?.captureBlockKey, captureBlockKey);
  assert.notEqual(proof.digest, regular.digest);
  assert.deepEqual(await inspect(omitted, whatsappFace, context), proof);
  for (const invalid of [
    { ...context, eventKey: captureBlockKey },
    { ...context, captureBlockKey: eventKey },
    { ...context, captureBlockKey: hash("finser.auco.capture-block.v1:" + faceHash + ":0") },
  ]) assert.equal(await inspect(omitted, whatsappFace, invalid), null);
  for (const patch of [
    { emailValidated: null }, { emailValidated: "" }, { emailValidated: "invalid" },
    { status: "BLOCKED" }, { finish: false }, { alerts: ["GUARDIAN"] },
    { ocrData: { ...ocr, documentNumber: "987654321" } },
    { attempts: [{ ...first, identificationCardBack: null }, second, third] },
    { attempts: [first, second, { ...third, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] }] },
  ]) assert.equal(await inspect({ ...omitted, ...patch }, whatsappFace, context), null);
});

test("una revisión manual exige la misma invitación y descarta alertas, rechazos, incoherencias o fotos incompletas", async () => {
  const { inspect, first, second, third } = manualFixture();
  for (const patch of [
    { phone: "+573000000009" }, { email: "other@demo.local" }, { name: "OTRA" }, { code: "X".repeat(16) },
    { platform: "web" }, { custom: {} }, { country: "US" }, { identificationType: "CE" },
    { identificationNumber: "123456780" },
  ]) await assert.rejects(inspect(patch), /AUCO_MISMATCH/);
  const incomplete = { ...first, identificationCardBack: null };
  const partial = { documentNumber: person.documentNumber };
  for (const patch of [
    ...["APPROVED", "INVALIDATED", "INPROGRESS", "BLOCKED", "EXPIRED"].map(status => ({ status })),
    { finish: false }, { finish: undefined }, { finished: false }, { finish: false, finished: true },
    { hash: " " }, { hash: null }, { emailValidated: "" }, { emailValidated: "inválido" },
    { emailValidated: undefined }, { emailValidated: true }, { emailValidated: "x".repeat(255) + "@demo.local" },
    { signals: [{ severity: "INFO" }] }, { alerts: [{}] }, { signals: {} }, { errorMessages: ["reject"] },
    { attempts: [] }, { attempts: [null] }, { attempts: [first, second, third, third] },
    { attempts: [first, first] }, { attempts: [whatsappAttempt, second] },
    { attempts: [{ ...whatsappAttempt, similarity: 0 }] },
    { attempts: [{ ...whatsappAttempt, errorMessages: first.errorMessages }] },
    { attempts: [{ ...first, date: "2026-02-30T10:30:00Z" }] },
    { attempts: [incomplete, { ...second, identificationCardBack: first.identificationCardBack }] },
    { attempts: [{ ...first, photo: null }] }, { attempts: [{ ...first, photo: first.identificationCardFront }] },
    { attempts: [{ ...first, identificationCardBack: "http://evidence.invalid/back" }] },
    { attempts: [{ ...first, identificationCardData: partial }], ocrData: partial },
    { createdAt: second.date }, { createdAt: "invalid" },
    ...[{ successful: true }, { successful: undefined }, { signals: [{ severity: "ALERT" }] }, { alerts: ["warning"] },
      { date: "invalid" }, { errorMessages: [] }, { errorMessages: ["unknown"] },
      { errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
      { errorMessages: [...second.errorMessages, { key: "ID_FRONT", error: "unknown" }] },
    ].map(change => ({ attempts: [first, { ...second, ...change }, third] })),
  ]) assert.equal(await inspect(patch), null, JSON.stringify(patch));
  for (const change of [{ documentNumber: "987654321" }, { name: "OTRA" }, { givenNames: "OTRA" },
    { surname: "OTRO" }, { fullName: "OTRA" }]) {
    const conflict = { ...ocr, ...change };
    assert.equal(await inspect({ ocrData: conflict }), null);
    assert.equal(await inspect({ attempts: [first, { ...second, identificationCardData: conflict }, third] }), null);
    assert.equal(await inspect({ attempts: [first, { ...third, ocrData: conflict }] }), null);
  }
});

function surnameFixture() {
  const f = mock();
  const query = { ...whatsappFace, name: "ANA MARÍA RIVAS LUNA" };
  const reading = { givenNames: "ANA MARÍA", surname: "RIBAS LUNA", name: "ANA MARÍA RIBAS LUNA",
    fullName: "RIBAS LUNA ANA MARÍA", documentNumber: person.documentNumber };
  const attempt = { ...whatsappAttempt, identificationCardData: { ...reading } };
  Object.assign(f.data, { name: query.name, platform: "whatsapp", phone: query.phone,
    code: query.code, validationTypes: undefined, attempts: [attempt], ocrData: { ...reading } });
  return { ...f, query, reading, attempt };
}

function givenNameOcrFixture({
  secondName = "VALERIA", readGiven = "ANA VALERI", familyFirst = true, surname = "RIVAS LUNA",
} = {}) {
  const f = mock();
  const query = { ...whatsappFace, name: "ANA " + secondName + " " + surname };
  const name = readGiven + " " + surname;
  const reading = { givenNames: readGiven, surname, name, fullName: familyFirst ? surname + " " + readGiven : name,
    documentNumber: person.documentNumber };
  const attempt = { ...whatsappAttempt, identificationCardData: { ...reading } };
  Object.assign(f.data, { name: query.name, platform: "whatsapp", phone: query.phone,
    code: query.code, validationTypes: undefined, attempts: [attempt], ocrData: { ...reading } });
  return { ...f, query, reading, attempt };
}

function partialNameFixture(first = ["ANA LUCIA", "RIVAS DUARTE"]) {
  const fixture = mock();
  const registered = { given: ["ANA", "MARIA"], surnames: ["PEÑA", "DUARTE"] };
  const query = { ...whatsappFace, name: "ANA MARIA PEÑA DUARTE" };
  const partialQuery = { ...query, partialNameParts: registered };
  const reading = (givenNames, surname, documentNumber = person.documentNumber, surnamesFirst = true) => ({
    givenNames, surname, documentNumber, name: givenNames + " " + surname,
    fullName: surnamesFirst ? surname + " " + givenNames : givenNames + " " + surname,
  });
  const ocrData = reading(...first);
  const successful = { ...whatsappAttempt, identificationCardData: { ...ocrData } };
  Object.assign(fixture.data, {
    status: "APPROVED", finish: true, name: query.name, platform: "whatsapp", phone: query.phone,
    code: query.code, validationTypes: undefined, attempts: [successful], ocrData,
  });
  return { ...fixture, query, partialQuery, successful, reading };
}

test("la consulta directa exige cierre, coincidencia y evidencia completa sin inventar un aviso", async () => {
  const {client, replies, data, partialQuery, successful} = partialNameFixture(["ANA MARIA","LUNA RIVAS"]);
  const at = Date.parse(successful.date);
  const previous = {date: at-1000, successful:false, errorMessages:[{key:"FACE",error:"error_face_not_found"}]};
  const query = { ...partialQuery, directCheck:{contactAt: at-2000, observedAt: at+2000, nameParts:partialQuery.partialNameParts} };
  const read = async (patch={}) => {
    replies["GET /veriface"] = { ...data, attempts: [previous,successful], ...patch };
    return client.getFace(query);
  };
  const approved = await read({signals:[{severity:"INFO",code:"NOTE"}],errorMessages:[]});
  assert.equal(approved.status,"APPROVED");
  assert.equal(approved.approvedAt,at);
  assert.equal(approved.directFace.observedAt,at+2000);
  assert.match(approved.directFace.digest,/^[a-f0-9]{64}$/);
  assert.equal((await read()).directFace.digest,approved.directFace.digest);
  assert.notEqual((await read({hash:"other"})).directFace.digest,approved.directFace.digest);
  assert.equal(JSON.stringify(approved).includes("https:"),false);
  for(const patch of [
    {finish:false}, {finish:undefined}, {finished:false}, {alerts:[{code:"GUARDIAN"}]},
    {signals:[{severity:"INFO",code:"NOTE",alerts:["RISK"]}]}, {signals:[{severity:"UNKNOWN",code:"NOTE"}]},
    {attempts:[{...previous, errorMessages:[]},successful]},
    {attempts:[{...previous, date:at-5000},successful]},
    {attempts:[{...previous, identificationCardData:{documentNumber:"123456780"}},successful]},
    {attempts:[{...previous, signals:[{severity:"ALERT"}]},successful]},
    {attempts:[{...previous, errorMessages:[{key:"FACE",error:"error_not_similarity"}]},successful]},
    {attempts:[previous,{...successful,photo:successful.identificationCardFront}]},
    {attempts:[previous,{...successful,identificationCardBack:undefined}]},
    {attempts:[previous,{...successful,identificationCardData:undefined}]},
    {ocrData:{...data.ocrData,documentNumber:"123456780"}},
  ]) {
    const result=await read(patch);
    assert.equal(result.status,"REVIEW");
    assert.equal(result.directFace,undefined);
  }
});

test("la cédula y coincidencias exactas por grupo admiten la aprobación automática de AUCO", async () => {
  for (const names of [
    ["ANA LUCIA", "RIVAS DUARTE"], ["IRENE MARIA", "PEÑA RIVAS"],
    ["LUCIA ANA", "DUARTE RIVAS"], ["ANA MARIA", "PEÑA LUNA"],
    ["IRENE MARIA", "PEÑA DUARTE"],
  ]) {
    const { client, query, partialQuery, data, calls, reading, successful } = partialNameFixture(names);
    data.ocrData = reading(...names, "123.456.789", false);
    successful.identificationCardData = reading(...names);
    assert.equal((await client.getFace(query)).status, "REVIEW", names.join(" / "));
    const first = await client.getFace(partialQuery);
    assert.equal(first.status, "APPROVED", names.join(" / "));
    assert.equal(first.approvedAt, Date.parse(ok.date));
    assert.match(first.partialNameDigest, /^[a-f0-9]{64}$/);
    successful.photo = "https://evidence.invalid/photo?rotated";
    data.ocrData = reading(...names, "123 456 789");
    successful.identificationCardData = reading(...names, person.documentNumber, false);
    assert.equal((await client.getFace(partialQuery)).partialNameDigest, first.partialNameDigest);
    delete data.finish;
    data.finished = true;
    assert.equal((await client.getFace(partialQuery)).partialNameDigest, first.partialNameDigest);
    successful.photo = "https://evidence.invalid/other-photo";
    const otherPhoto = await client.getFace(partialQuery);
    assert.equal(otherPhoto.status, "APPROVED");
    assert.match(otherPhoto.partialNameDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(otherPhoto.partialNameDigest, first.partialNameDigest);
    data.hash = "new-proof";
    const updated = await client.getFace(partialQuery);
    assert.equal(updated.status, "APPROVED");
    assert.match(updated.partialNameDigest, /^[a-f0-9]{64}$/);
    assert.notEqual(updated.partialNameDigest, otherPhoto.partialNameDigest);
    assert.ok(calls.every(call => call.method === "GET" && call.url === api + "/veriface?code=" + face.code));
  }
});

test("el cruce parcial descarta grupos inconsistentes, cédula distinta y evidencia incompleta", async () => {
  const { client, partialQuery, data, reading, successful, replies } = partialNameFixture();
  const wrongParts = { given: ["ANA", "PEÑA"], surnames: ["MARIA", "DUARTE"] };
  const mismatched = await client.getFace({ ...partialQuery, partialNameParts: wrongParts });
  assert.equal(mismatched.status, "REVIEW");
  assert.equal(mismatched.partialNameDigest, undefined);
  const approved = patch => ({ attempts: [{ ...successful, ...patch }] });
  const alterReading = (...fields) => {
    const modified = reading(...fields);
    return { ocrData: modified, ...approved({ identificationCardData: { ...modified } }) };
  };
  const equal = await client.getFace(partialQuery);
  const changed = alterReading("ANA INES", "RIVAS DUARTE");
  replies["GET /veriface"] = { ...data, ...changed };
  const second = await client.getFace(partialQuery);
  assert.equal(second.status, "APPROVED");
  assert.match(second.partialNameDigest, /^[a-f0-9]{64}$/);
  assert.notEqual(second.partialNameDigest, equal.partialNameDigest);
  for (const sameGroup of [alterReading("ANA MARIA", "LUNA RIVAS"), alterReading("IRENE LUCIA", "PEÑA DUARTE")]) {
    replies["GET /veriface"] = { ...data, ...sameGroup };
    assert.equal((await client.getFace(partialQuery)).status, "APPROVED");
  }
  for (const patch of [
    { finish: false }, { finish: undefined }, { finished: false }, { emailValidated: keys.creator },
    { errorMessages: ["UNKNOWN"] }, { signals: [{ severity: "WARN" }] }, { alerts: [{}] },
    { ocrData: null }, { ocrData: { ...data.ocrData, documentNumber: "123456780" } },
    { ocrData: reading("ANA INES", "RIVAS DUARTE") },
    { ocrData: { ...data.ocrData, fullName: "ANA LUCIA RIVAS LUNA" } },
    approved({ identificationCardData: { ...data.ocrData, documentNumber: "123456780" } }),
    approved({ identificationCardData: null }),
    approved({ signals: [{ severity: "ALERT" }] }), approved({ alerts: [{}] }),
    approved({ identificationCardFront: null }), approved({ identificationCardBack: null }),
    approved({ photo: null }), approved({ photo: "https://evidence.invalid/back?rotated" }),
    alterReading("ANA ANA", "LUNA RIVAS"), alterReading("IRENE LUCIA", "PEÑA PEÑA"),
    alterReading("PEÑA DUARTE", "ANA MARIA"), alterReading("ANA", "RIVAS DUARTE"),
    alterReading("ANA LUCIA TERCERA", "RIVAS DUARTE"),
    alterReading("ANA LUCIA", "RIVAS DUARTE", "123.45.6789"),
    alterReading("АNA LUCIA", "RIVAS DUARTE"), // Cyrillic А
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    const result = await client.getFace(partialQuery);
    assert.equal(result.status, "REVIEW", JSON.stringify(patch));
    assert.equal(result.partialNameDigest, undefined);
  }
  for (const status of ["INPROGRESS", "INVALIDATED", "BLOCKED", "EXPIRED", "VALIDATED"]) {
    replies["GET /veriface"] = { ...data, status };
    const result = await client.getFace(partialQuery);
    assert.notEqual(result.status, "APPROVED", status);
    assert.equal(result.partialNameDigest, undefined);
  }
  for (const patch of [
    { custom: {} }, { code: "T".repeat(16) }, { email: "otro@demo.local" },
    { phone: "+573000000009" }, { identificationNumber: "123456780" },
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    await assert.rejects(client.getFace(partialQuery), /AUCO_MISMATCH/);
  }
});

test("una partícula aislada no cuenta como el apellido coincidente", async () => {
  const { client, data, query, partialQuery } = partialNameFixture(["ANA LUCIA", "DE RIVAS"]);
  const name = "ANA MARIA DE DUARTE";
  data.name = name;
  const result = await client.getFace({ ...query, name,
    partialNameParts: { ...partialQuery.partialNameParts, surnames: ["DE", "DUARTE"] } });
  assert.equal(result.status, "REVIEW");
  assert.equal(result.partialNameDigest, undefined);
});

test("el cruce parcial permite errores de captura previos y vincula la evidencia al único éxito", async () => {
  const { client, partialQuery, data, reading, successful, replies } = partialNameFixture();
  const previous = {
    ...successful, successful: false, date: "2026-01-01T10:25:00Z",
    photo: "https://evidence.invalid/previous-photo?temporary",
    errorMessages: [{ key: "FACE", error: "error_photo_not_face" }],
  };
  replies["GET /veriface"] = { ...data, attempts: [previous, successful] };
  const result = await client.getFace(partialQuery);
  assert.equal(result.status, "APPROVED");
  assert.match(result.partialNameDigest, /^[a-f0-9]{64}$/);
  replies["GET /veriface"] = { ...data, attempts: [successful, previous] };
  assert.equal((await client.getFace(partialQuery)).partialNameDigest, result.partialNameDigest);
  for (const prior of [
    { ...previous, successful: true },
    { ...previous, date: successful.date },
    { ...previous, date: "2026-01-01T10:31:00Z" },
    { ...previous, signals: [{ severity: "ALERT" }] },
    { ...previous, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
    { ...previous, identificationCardData: reading("ANA LUCIA", "RIVAS DUARTE", "123456780") },
  ]) {
    replies["GET /veriface"] = { ...data, attempts: [prior, successful] };
    assert.equal((await client.getFace(partialQuery)).status, "REVIEW", JSON.stringify(prior));
  }
  replies["GET /veriface"] = { ...data, attempts: [previous, { ...successful, photo: null }] };
  assert.equal((await client.getFace(partialQuery)).status, "REVIEW");
});

function singleNameFixture(readGiven = "MARINA", surname = "RIVAS LUNA", registered = "MARINA RIVAS LUNA") {
  const f = givenNameOcrFixture({ readGiven, surname });
  f.query.name = f.data.name = registered;
  f.data.finish = true;
  f.attempt.signals = [{ severity: "INFO", code: "NOTICE" }];
  return f;
}

test("un nombre y dos apellidos: dos coincidencias distintas y una letra requieren prueba sellada", async () => {
  for (const [given, surname] of [["MARINO", "RIVAS LUNA"], ["MARINA", "RIBAS LUNA"],
    ["MARINA", "RIVAS LUN"], ["MARINNA", "RIVAS LUNA"]]) {
    const { client, query, data, attempt } = singleNameFixture(given, surname);
    const review = await client.inspectSurname(query, true);
    assert.equal(review.reason, "SINGLE_NAME_OCR");
    assert.equal(review.registeredSurname, "RIVAS LUNA");
    assert.equal(review.readSurname, surname);
    assert.equal((await client.getFace(query)).status, "REVIEW");
    const decision = { ...query, singleNameOcr: true, surnameReviewDigest: review.digest };
    assert.equal((await client.getFace({ ...query, singleNameOcr: true })).status, "REVIEW");
    assert.equal((await client.getFace({ ...decision, givenNameOcr: true })).status, "REVIEW");
    assert.equal((await client.getFace({ ...decision, singleNameOcr: false })).status, "REVIEW");
    assert.equal((await client.getFace({ ...decision, surnameReviewDigest: "0".repeat(64) })).status, "REVIEW");
    attempt.photo = "https://evidence.invalid/photo?fresh";
    assert.equal((await client.getFace(decision)).status, "APPROVED");
    data.hash = "another-approval";
    assert.equal((await client.getFace(decision)).status, "REVIEW");
  }
});

test("la comparación de tres componentes conserva los controles de identidad, captura, alertas y aprobación", async () => {
  for (const fixture of [
    singleNameFixture("MARTA"), singleNameFixture("MARIN", "RIVAS LUNO"), singleNameFixture("MARIN", "LUNA RIVAS"),
    singleNameFixture("MARIN", "LUNA LUNA", "MARINA LUNA LUNA"), singleNameFixture("MARIN", "DE LUNA", "MARINA DE LUNA"),
  ]) assert.equal(await fixture.client.inspectSurname(fixture.query, true), null);
  const { client, query, data, attempt, reading, replies } = singleNameFixture("MARIN");
  assert.equal(await client.inspectSurname(query), null);
  for (const patch of [
    { finish: false }, { status: "BLOCKED" }, { status: "INVALIDATED" }, { status: "VALIDATED" },
    { alerts: ["alert"] }, { signals: [{ code: "X", severity: "REPORT" }] }, { hash: "" },
    { ocrData: { ...reading, documentNumber: "55555" } }, { ocrData: { ...reading, surname: "LUNA RIVAS" } },
    { identificationCardData: { ...reading, documentNumber: "55555" } },
    { attempts: [attempt, attempt] }, { attempts: [{ ...attempt, identificationCardBack: null }] },
    { attempts: [{ ...attempt, photo: attempt.identificationCardFront }] },
    { attempts: [{ ...attempt, signals: [{ severity: "ALERT" }] }] },
    { attempts: [{ ...attempt, ocrData: { ...reading, givenNames: "OTRO" } }] },
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    assert.equal(await client.inspectSurname(query, true), null);
  }
});

test("una sola discrepancia de nombre exige el intento aprobado y la prueba de revisión", async () => {
  for (const settings of [
    {},
    { secondName: "ESTEFANÍA", readGiven: "ANA ESTELA", familyFirst: false },
    { readGiven: "IRENE VALERIA" },
  ]) {
    const { client, query, data, attempt } = givenNameOcrFixture(settings);
    assert.equal(await client.inspectSurname(query), null);
    assert.equal(await client.inspectSurname(query, true, false), null);
    assert.equal((await client.getFace(query)).status, "REVIEW");
    assert.equal((await client.getFace({ ...query, givenNameOcr: true })).status, "REVIEW");
    const review = await client.inspectSurname(query, true);
    assert.equal(review.reason, "GIVEN_NAME_OCR");
    assert.equal(review.registeredSurname, "RIVAS LUNA");
    assert.equal(review.readSurname, "RIVAS LUNA");
    assert.equal(review.approvedAt, Date.parse(ok.date));
    assert.match(review.digest, /^[a-f0-9]{64}$/);
    const decision = { ...query, givenNameOcr: true, surnameReviewDigest: review.digest };
    assert.equal((await client.getFace({ ...query, surnameReviewDigest: review.digest })).status, "REVIEW");
    assert.equal((await client.getFace({ ...decision, selfieRetry: true })).status, "REVIEW");
    attempt.photo = "https://evidence.invalid/photo?renewed";
    assert.equal((await client.inspectSurname(query, true, true)).digest, review.digest);
    assert.deepEqual({ ...await client.getFace(decision) }, { status: "APPROVED", approvedAt: review.approvedAt });
    data.hash = "changed-after-review";
    assert.equal((await client.getFace(decision)).status, "REVIEW");
  }
});

test("la discrepancia de un nombre no oculta otros cambios, alertas o fotos incompletas", async () => {
  const { client, query, data, reading, attempt, replies } = givenNameOcrFixture();
  const { digest } = await client.inspectSurname(query, true, true);
  const decision = { ...query, surnameReviewDigest: digest, givenNameOcr: true };
  const changeReading = (givenNames, surname = reading.surname) => {
    const altered = { ...reading, givenNames, surname,
      name: givenNames + " " + surname, fullName: surname + " " + givenNames };
    return { ocrData: altered, attempts: [{ ...attempt, identificationCardData: { ...altered } }] };
  };
  for (const patch of [
    { finish: false }, { hash: "" }, { status: "VALIDATED" }, { emailValidated: keys.creator },
    { signals: [{ severity: "ALERT" }] }, { errorMessages: ["UNKNOWN"] },
    { attempts: [] }, { attempts: [attempt, attempt] },
    { attempts: [{ successful: false, date: "2026-01-01T10:20:00Z" }, attempt] },
    { attempts: [{ ...attempt, photo: null }] },
    { attempts: [{ ...attempt, identificationCardFront: null }] },
    { attempts: [{ ...attempt, identificationCardBack: null }] },
    { attempts: [{ ...attempt, signals: [{ severity: "ALERT" }] }] },
    { attempts: [{ ...attempt, identificationCardData: { ...reading, documentNumber: "123456780" } }] },
    { ocrData: { ...reading, documentNumber: "123456780" } },
    { ocrData: { ...reading, fullName: reading.name } },
    { ocrData: { ...reading, givenNames: undefined } },
    changeReading("AN VALERI"), changeReading("ANA VALERIA"), changeReading("LUCÍA VALERO"),
    changeReading("ANA VALERІ"), // Cyrillic І
    changeReading("ANA"), changeReading("ANA VALERI TERCER"), changeReading("VALERIA ANA"),
    changeReading(reading.givenNames, "RIVAS"), changeReading(reading.givenNames, "RIVAS LONÁ"),
    changeReading(reading.givenNames, "LUNA RIVAS"),
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    assert.equal(await client.inspectSurname(query, true, true), null, JSON.stringify(patch));
    assert.equal((await client.getFace(decision)).status, "REVIEW", JSON.stringify(patch));
  }
  for (const patch of [
    { identificationNumber: "123456780" }, { phone: "+573000000009" }, { code: "T".repeat(16) },
    { name: reading.name }, { custom: {} }, { email: "otro@demo.local" }, { platform: "web" },
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    await assert.rejects(client.inspectSurname(query, true, true), /AUCO_MISMATCH/);
  }
  for (const surname of ["RIVAS", "RIVAS DE LUNA"]) {
    const other = givenNameOcrFixture({ surname });
    assert.equal(await other.client.inspectSurname(other.query, true), null);
  }
});

test("la discrepancia de apellido solo permite revisión explícita y vinculada al mismo intento", async () => {
  const { client, query, calls, data, attempt } = surnameFixture();
  const review = await client.inspectSurname(query);
  assert.deepEqual(Object.keys(review).sort(), ["approvedAt", "digest", "readSurname", "registeredSurname"]);
  assert.equal(review.registeredSurname, "RIVAS LUNA");
  assert.equal(review.readSurname, "RIBAS LUNA");
  assert.equal(review.approvedAt, Date.parse(ok.date));
  assert.match(review.digest, /^[a-f0-9]{64}$/);
  assert.equal((await client.getFace(query)).status, "REVIEW");
  const reviewed = { ...query, surnameReviewDigest: review.digest };
  attempt.photo = "https://evidence.invalid/photo?renewed";
  assert.equal((await client.inspectSurname(query)).digest, review.digest);
  const approval = await client.getFace(reviewed);
  assert.deepEqual({ ...approval }, { status: "APPROVED", approvedAt: review.approvedAt });
  for (const invalid of ["", "0".repeat(64), true, null]) {
    assert.equal((await client.getFace({ ...query, surnameReviewDigest: invalid })).status, "REVIEW");
  }
  data.hash = "another-hash";
  assert.equal((await client.getFace(reviewed)).status, "REVIEW");
  assert.ok(calls.every(call => call.method === "GET" && call.url === api + "/veriface?code=" + face.code));
  for (const fullName of ["ANA MARÍA RIVAS LONA", "RIVAS LONA ANA MARÍA"]) {
    const f = surnameFixture();
    const other = { ...f.reading, name: "ANA MARÍA RIVAS LONA", surname: "RIVAS LONA", fullName };
    f.data.ocrData = f.attempt.identificationCardData = other;
    assert.equal((await f.client.inspectSurname(query)).readSurname, "RIVAS LONA");
    assert.equal((await f.client.getFace(reviewed)).status, "REVIEW");
  }
});

test("revisar un apellido nunca oculta otra discrepancia, una alerta o evidencia incompleta", async () => {
  const { client, data, replies, query, reading, attempt } = surnameFixture();
  const decision = { ...query, surnameReviewDigest: (await client.inspectSurname(query)).digest };
  assert.equal(await client.inspectSurname(face), null);
  const at = patch => ({ attempts: [{ ...attempt, ...patch }] });
  const read = patch => ({ ocrData: { ...reading, ...patch }, ...at({ identificationCardData: { ...reading, ...patch } }) });
  const changeName = (givenNames, surname) => read({ givenNames, surname,
    name: givenNames + " " + surname, fullName: surname + " " + givenNames });
  for (const patch of [
    ...["INPROGRESS", "BLOCKED", "EXPIRED", "INVALIDATED", "VALIDATED", "UNKNOWN"].map(status => ({ status })),
    { hash: "" }, { emailValidated: keys.creator }, { signals: [{ severity: "WARN" }] },
    { attempts: [] }, { attempts: [attempt, attempt] },
    { attempts: [{ successful: false, date: "2026-01-01T10:20:00Z" }, attempt] },
    at({ signals: [{ severity: "ALERT" }] }), at({ errorMessages: ["ERR"] }), at({ successful: false }),
    at({ photo: null }), at({ identificationCardFront: null }), at({ identificationCardBack: "http://evidence.invalid/test" }),
    at({ date: "NOT_A_DATE" }), at({ identificationCardData: null }), { ocrData: null },
    read({ surname: null }), read({ name: "" }), read({ fullName: "" }), read({ givenNames: "" }),
    read({ documentNumber: "123456780" }), read({ name: query.name }), read({ fullName: query.name }),
    { ocrData: { ...reading, surname: "RIVAS LUNA" } },
    at({ identificationCardData: { ...reading, documentNumber: "123456780" } }),
    changeName("ANA MARÍA", "RIVAS LUNA"), changeName("ANA MARÍA", "RIBA LUNA"),
    changeName("ANA MARÍA", "RIVASS LUNA"), changeName("ANA MARÍA", "RIBAS LONA"),
    changeName("ANA MARÍA", "R1VAS LUNA"), changeName("ANA MARÍA", "R-VAS LUNA"),
    changeName("ANA MARÍA", "RІVAS LUNA"), // Cyrillic І
    changeName("ANA MARÍA", "LUNA RIVAS"), changeName("ANA MARIA", "RIVAS LUNA"),
    changeName("ANA MERÍA", "RIVAS LUNA"), changeName("MARÍA ANA", "RIBAS LUNA"),
  ]) {
    replies["GET /veriface"] = { ...data, ...patch };
    assert.equal(await client.inspectSurname(query), null, JSON.stringify(patch));
    assert.equal((await client.getFace(decision)).status, "REVIEW", JSON.stringify(patch));
  }
  for (const patch of [{ email: "other@demo.local" }, { custom: {} }, { code: "WRONG" },
    { platform: "web" }, { phone: "+573000000009" }, { country: "ES" }, { identificationType: "CE" },
    { identificationNumber: "123456780" }, { name: reading.name }]) {
    replies["GET /veriface"] = { ...data, ...patch };
    await assert.rejects(client.inspectSurname(query), /AUCO_MISMATCH/);
    await assert.rejects(client.getFace(decision), /AUCO_MISMATCH/);
  }
});

test("una revisión de apellido no se puede reutilizar en otra referencia, teléfono, documento o intento", async () => {
  const { client, query } = surnameFixture();
  const { digest } = await client.inspectSurname(query);
  for (const change of ["reference", "code", "phone", "document", "time"]) {
    const f = surnameFixture();
    if (change === "reference") f.data.custom.reference = f.query.reference = crypto.randomUUID();
    if (change === "code") f.data.code = f.query.code = "T".repeat(16);
    if (change === "phone") f.data.phone = f.query.phone = "+573000000008";
    if (change === "document") {
      f.data.identificationNumber = f.query.documentNumber = "987654321";
      f.data.ocrData.documentNumber = f.attempt.identificationCardData.documentNumber = f.query.documentNumber;
    }
    if (change === "time") f.attempt.date = "2026-01-01T10:31:00Z";
    assert.notEqual((await f.client.inspectSurname(f.query)).digest, digest, change);
    assert.equal((await f.client.getFace({ ...f.query, surnameReviewDigest: digest })).status, "REVIEW", change);
  }
});

test("solo el correo devuelto por WhatsApp admite cambio de caja ASCII y el vínculo conserva el original", async () => {
  const { client, document, calls } = mock();
  const email = "Synthetic@Demo.Local";
  await client.uploadDocument({ ...whatsappUpload, email });
  assert.equal(calls[0].body.signProfile[0].email, email);
  const query = { ...whatsappDoc, email };
  document.data = { signProfile: [{ ...participant, email: email.toUpperCase(), status: "FINISH" }] };
  assert.equal((await client.getDocument(query)).status, "FINISH");
  await assert.rejects(client.getDocument(whatsappDoc), /AUCO_MISMATCH/); // HMAC exige el original.
  for (const wrong of [null, "", " " + email, email + " ", "synthetic+tag@demo.local", "synthetíc@demo.local",
    "synthetic@other.local", "syn.thetic@demo.local", "someone@demo.local"]) {
    document.data.signProfile[0].email = wrong;
    await assert.rejects(client.getDocument(query), /AUCO_MISMATCH/);
    await assert.rejects(client.getDocument({ ...query, email: wrong }), /AUCO_(INPUT|MISMATCH)/);
  }
  document.data = undefined;
  document.signProfile[0].email = undefined;
  await assert.rejects(client.getDocument(query), /AUCO_MISMATCH/);
  await assert.rejects(client.uploadDocument({ ...upload, email }), /AUCO_MISMATCH/);
  await assert.rejects(client.uploadDocument({ ...whatsappUpload, email: "synthetİc@demo.local" }), /AUCO_MISMATCH/);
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

function emailSignatureParticipant(email = contact.email, status = "FINISH") {
  return { ...participant, email, status, role: "SIGNER", identification: person.documentNumber,
    notification: true, camera: true, otpCode: true,
    options: { camera: "photo", whatsapp: false, both: false, otpCode: "email" } };
}

test("la firma por correo tras identidad WhatsApp reserva un solo folio con OTP por correo y vínculo propio", async () => {
  const { client, calls, document, replies } = mock();
  const email = "Synthetic@Demo.Local";
  const input = { ...whatsappUpload, email, signatureChannel: "email" };
  replies["POST /document/upload"] = { document: doc.code };
  const receipt = await client.uploadDocument(input);
  assert.deepEqual([receipt.code, receipt.signerId], [doc.code, ""]);
  assert.equal(calls.length, 1);
  const { custom, ...body } = calls[0].body;
  assert.deepEqual(body, {
    email: keys.creator, name: upload.documentName, file: pdf.toString("base64"), notification: true,
    subject: "Firma de tu folio de FINSER PAY",
    message: "Revisa y firma el folio de tu solicitud de crédito en FINSER PAY. No compartas tu código de verificación.",
    signProfile: [{ name: person.name, ...contact, email, role: "SIGNER", notification: true, camera: true,
      otpCode: true, options: { camera: "photo", whatsapp: false, both: false, otpCode: "email" }, position }],
  });
  assert.deepEqual(custom, {
    reference: person.reference,
    signerBinding: crypto.createHmac("sha256", keys.prk).update(JSON.stringify([
      "finser.auco.production.six-photo.email-otp.v1", keys.creator, person.reference, person.documentNumber,
      person.name, email, contact.phone, doc.originalSha256,
    ])).digest("hex"),
  });
  const query = { ...whatsappDoc, email, ...receipt, signatureChannel: "email" };
  document.status = "CREATED";
  document.signProfile = [{ ...emailSignatureParticipant(undefined, "PENDING"), id: undefined }];
  const pending = await client.getDocument(query);
  assert.equal(pending.signerStatus, "PENDING");
  assert.equal(pending.signerId, undefined);
  assert.equal(pending.url, undefined);
  document.status = "FINISH";
  await assert.rejects(client.getDocument(query), /AUCO_MISMATCH/);
  document.signProfile = [emailSignatureParticipant()];
  const finished = await client.getDocument(query);
  assert.equal(finished.status, "FINISH");
  assert.equal(finished.signerStatus, "FINISH");
  assert.equal(finished.signerId, doc.signerId);
  assert.equal(finished.url, url);
  document.data = { code: doc.code, signProfile: [emailSignatureParticipant(email.toUpperCase())] };
  assert.equal((await client.getDocument(query)).status, "FINISH");
  await assert.rejects(client.getDocument({ ...query, email: contact.email }), /AUCO_MISMATCH/);
  await assert.rejects(client.getDocument({ ...query, signatureChannel: undefined }), /AUCO_(MISMATCH|SIGNER_CONFIG)/);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
  const legacy = mock();
  await legacy.client.uploadDocument({ ...whatsappUpload, email });
  assert.notEqual(legacy.calls[0].body.custom.signerBinding, custom.signerBinding);
  assert.deepEqual(legacy.calls[0].body.signProfile[0].options,
    { camera: "photo", whatsapp: true, both: false, otpCode: "phone" });
});

test("la firma por correo rechaza opciones de autenticación débiles, otro destinatario y documentos de otro canal", async () => {
  const { client, calls, document } = mock();
  await assert.rejects(client.uploadDocument({ ...upload, signatureChannel: "email" }), /AUCO_INPUT/);
  await assert.rejects(client.uploadDocument({ ...whatsappUpload, signatureChannel: "email", email: "firmante@example.com" }), /AUCO_INPUT/);
  assert.equal(calls.length, 0);
  const query = { ...whatsappDoc, signatureChannel: "email" };
  await client.uploadDocument({ ...whatsappUpload, signatureChannel: "email" });
  const profile = emailSignatureParticipant();
  for (const patch of [
    { email: "other@demo.local" }, { email: " " + contact.email }, { phone: "+573000000091" },
    { identification: "999999999" }, { id: "ZZ" }, { name: "OTRA PERSONA" },
    { otpCode: false }, { camera: false }, { notification: false },
    { options: { ...profile.options, otpCode: "phone" } },
    { options: { ...profile.options, whatsapp: true } },
    { options: { ...profile.options, both: true } },
    { options: { ...profile.options, camera: "identification" } },
  ]) {
    document.signProfile = [{ ...profile, ...patch }];
    await assert.rejects(client.getDocument(query), /AUCO_(MISMATCH|SIGNER_CONFIG)/);
    document.signProfile = [profile];
    document.data = { signProfile: [{ ...profile, ...patch }] };
    await assert.rejects(client.getDocument(query), /AUCO_(MISMATCH|SIGNER_CONFIG)/);
    document.data = undefined;
  }
  document.signProfile = [profile];
  const binding = document.custom;
  document.custom = { ...binding, signerBinding: "a".repeat(64) };
  await assert.rejects(client.getDocument(query), /AUCO_MISMATCH/);
  document.custom = binding;
  document.signProfile = [{ ...profile, status: "REJECT" }];
  assert.equal((await client.getDocument(query)).url, undefined);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});

test("la trazabilidad de firma por correo exige notificación, lectura y firma del email autorizado", async () => {
  const { client, roadmap, calls } = mock();
  const identityAt = Date.now() - 60_000;
  const email = "Synthetic@Demo.Local";
  const query = { ...whatsappDoc, email, signatureChannel: "email", identityAt };
  const steps = ["NOTIFICATION_SIGN", "PARTICIPANT_READ", "PARTICIPANT_SIGN"].map((action, index) => ({
    action, participant: doc.signerId, platform: "EMAIL", by: contact.email, timestamp: identityAt + (index+1)*1000,
  }));
  roadmap.author = { email: keys.creator };
  roadmap.participants = [{ id: doc.signerId, role: "SIGN", email: contact.email, phone: contact.phone,
    status: "FINISH" }];
  roadmap.status = "FINISH";
  roadmap.activityLog = steps;
  const verified = await client.getRoadmap(query);
  assert.equal(verified.signed, true);
  assert.equal(verified.review, false);
  assert.deepEqual(Object.entries(verified.emailSignature), [
    ["notifiedAt", steps[0].timestamp], ["readAt", steps[1].timestamp], ["signedAt", steps[2].timestamp],
  ]);
  assert.equal((await client.getRoadmap(whatsappDoc)).signed, false);
  const finish = { ...steps[2], action: "NOTIFICATION_FINISH", timestamp: steps[2].timestamp+1000 };
  roadmap.activityLog = [...steps, finish];
  assert.equal((await client.getRoadmap(query)).signed, true);
  const reminder = {...steps[0],action:"REMINDER_SIGN",timestamp:identityAt+1500};
  const secondRead = {...steps[1],action:"READ_PARTICIPANT",timestamp:identityAt+2500};
  roadmap.activityLog = [steps[0], reminder, steps[1], secondRead, {...secondRead}, steps[2],finish];
  assert.deepEqual((await client.getRoadmap(query)).emailSignature,verified.emailSignature);
  roadmap.activityLog[3]={...secondRead,alerts:[{code:"ALERT"}]};
  assert.equal((await client.getRoadmap(query)).review,true);
  roadmap.activityLog[3]={...secondRead,by:"ajeno@demo.local"};
  assert.equal((await client.getRoadmap(query)).review,true);
  roadmap.status = "CREATED";
  roadmap.participants[0].status = "NOTIFICATION";
  for (const prefix of [[], steps.slice(0,1), steps.slice(0,2),[steps[0],reminder,steps[1],secondRead]]) {
    roadmap.activityLog = prefix;
    const pending = await client.getRoadmap(query);
    assert.equal(pending.signed, false);
    assert.equal(pending.review, false);
  }
  roadmap.status = "FINISH";
  roadmap.participants[0].status = "FINISH";
  for (const events of [
    [steps[2]], [steps[0],steps[2]], [steps[1],steps[0],steps[2]], [...steps,steps[2]],
    [steps[0],steps[1],{...steps[2],platform:"WHATSAPP"}],
    [steps[0],steps[1],{...steps[2],by:contact.phone}],
    [steps[0],steps[1],{...steps[2],by:"other@demo.local"}],
    [steps[0],steps[1],{...steps[2],by:contact.email+" "}],
    [steps[0],steps[1],{...steps[2],participant:"ZZ"}],
    [steps[0],steps[1],{...steps[2],timestamp:steps[1].timestamp}],
    [{...steps[0],timestamp:identityAt},steps[1],steps[2]],
    [steps[0],steps[1],{...steps[2],timestamp:Date.now()+120_000}],
    [steps[0],{...steps[1],action:"UPDATE_SIGNER"},steps[2]],
    [steps[0],{...steps[1],action:"PARTICIPANT_REJECT"},steps[2]],
    [steps[0],{...steps[1],alerts:[{code:"GUARDIAN"}]},steps[2]],
    [...steps,{...finish,by:"other@demo.local"}],
  ]) {
    roadmap.activityLog = events;
    const denied = await client.getRoadmap(query);
    assert.equal(denied.signed, false, JSON.stringify(events));
    assert.equal(denied.review, true, JSON.stringify(events));
  }
  roadmap.activityLog = steps;
  roadmap.participants[0].email = "other@demo.local";
  const wrongParticipant = await client.getRoadmap(query);
  assert.equal(wrongParticipant.signed, false);
  assert.equal(wrongParticipant.review, true);
  assert.ok(calls.every(c => c.method === "GET" && c.url === api + "/document/roadmap?code=" + doc.code));
});

test("si el GET de correo omite el teléfono, la trazabilidad debe corroborarlo", async()=>{
  const {client,roadmap,document}=mock();
  const query={...whatsappDoc,signatureChannel:"email",identityAt:Date.now()-100000};
  await client.uploadDocument({...whatsappUpload,signatureChannel:"email"});
  document.signProfile=[{...emailSignatureParticipant(),phone:undefined}];
  const result=await client.getDocument(query);
  assert.equal(result.requireRoadmapPhone,true);
  roadmap.activityLog=["NOTIFICATION_SIGN","READ_PARTICIPANT","PARTICIPANT_SIGN"].map((action,i)=>({
    by:contact.email,platform:"EMAIL",participant:doc.signerId,action,timestamp:query.identityAt+1000*(i+1)}));
  const read=()=>client.getRoadmap({...query,requireRoadmapPhone:result.requireRoadmapPhone});
  assert.equal((await read()).review,true);
  roadmap.participants[0].phone="+573000000001";
  assert.equal((await read()).review,true);
  roadmap.participants[0].phone=contact.phone;
  assert.equal((await read()).signed,true);
  document.signProfile[0].phone="+573000000001";
  await assert.rejects(client.getDocument(query),/AUCO_MISMATCH/);
});

test("WhatsApp conserva la fecha de firma acreditada y retiene contradicciones, alertas o fechas inválidas",async()=>{
  const {client,roadmap,document}=mock();
  const identityAt=Date.now()-100000;
  const query={...whatsappDoc,identityAt};
  const [invite,sign]=["NOTIFICATION_SIGN","PARTICIPANT_SIGN"].map((action,i)=>({
    by:contact.phone,platform:"WHATSAPP",participant:doc.signerId,action,timestamp:identityAt+1000*(i+1)}));
  roadmap.activityLog=[invite,sign];
  assert.equal((await client.getRoadmap(query)).signedAt,sign.timestamp);
  for (const patch of [{alerts:[{}]},{signals:[{severity:"ALERT"}]},{timestamp:identityAt-2000},
    {timestamp:"sin fecha"},{timestamp:Date.now()+120000}]) {
    roadmap.activityLog=[invite,{...sign,...patch}];
    assert.equal((await client.getRoadmap(query)).review,true);
  }
  await client.uploadDocument(whatsappUpload);
  document.signProfile[0].signals=[{severity:"ALERT"}];
  await assert.rejects(client.getDocument(whatsappDoc),/AUCO_MISMATCH/);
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
