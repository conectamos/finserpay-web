import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

function compile(name, dependencies, globals = {}) {
  const file = new URL("../lib/auco/" + name + ".ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Buffer, URL, AbortSignal, TextDecoder,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), "Dependencia inesperada: " + name);
      return dependencies[name];
    },
    ...globals,
  }, { filename: fileURLToPath(file) });
  return exports;
}

const origin = "https://api.auco.ai";
const keys = { creator: "owner@demo.local", puk: "puk_" + "q".repeat(32), prk: "prk_" + "p".repeat(32) };
const phone = "+573000000000";
const alternatePhone = "3990000001";
const oldFace = "B".repeat(16);
const newFace = "C".repeat(16);
const name = "ANA GOMEZ DE PRUEBA";
const identification = "123456789";
const reference = "12345678-aaaa-42cd-b001-123456789abc";
const query = { reference, name, documentNumber: identification, channel: "whatsapp", phone, code: oldFace };
const ocr = { givenNames: "ANA", surname: "GOMEZ DE PRUEBA", name, fullName: "GOMEZ DE PRUEBA ANA",
  documentNumber: identification };
const approved = {
  successful: true, date: "2026-01-01T10:30:00Z",
  identificationCardFront: "https://synthetic.invalid/front", identificationCardData: ocr,
};
const earlier = {
  successful: false, date: "2026-01-01T10:29:00Z", identificationCardFront: "https://synthetic.invalid/previous-front",
  identificationCardBack: "https://synthetic.invalid/previous-back", photo: "https://synthetic.invalid/previous-photo",
  identificationCardData: ocr, errorMessages: [{ key: "ID_FRONT", error: "error_identification_not_document" }],
};
const incomplete = {
  country: "CO", identificationType: "CC", identificationNumber: identification, name, phone,
  email: keys.creator, code: oldFace, platform: "whatsapp", status: "APPROVED", finish: true,
  custom: { reference }, createdAt: "2026-01-01T10:28:00Z", hash: "a".repeat(64), ocrData: ocr,
  attempts: [earlier, approved],
};

function faceRestartClient(initial = incomplete) {
  let reply = initial;
  const requests = [];
  const config = { productionAucoEnabled: () => true };
  const retry = compile("face-retry", { "node:crypto": crypto });
  const { createAucoCreditClient } = compile("client", {
    "server-only": {}, "./config": config, "./face-retry": retry, "node:crypto": crypto, "node:buffer": { Buffer },
  }, {
    process: { env: {}, versions: { node: "test" } },
    async fetch(url, options) {
      requests.push({ url, options });
      return Response.json(reply);
    },
  });
  return { client: createAucoCreditClient(keys), requests, replyWith(value) { reply = value; } };
}

test("AUCO permite reintentar cuando el último intento aprobado está incompleto y el OCR coincide, solo por GET", async () => {
  const { client, requests, replyWith } = faceRestartClient();
  assert.equal(await client.inspectFaceRestart(query), true);
  for (const patch of [
    { finish: false },
    { status: "BLOCKED" },
    { emailValidated: keys.creator },
    { signals: [{ severity: "ALERT" }] },
    { ocrData: { ...ocr, documentNumber: "987654321" } },
    { ocrData: { ...ocr, surname: "GOMEZ DE PRUEBO" } },
    { attempts: [{ ...earlier, date: "2026-01-01T10:31:00Z" }, approved] },
    { attempts: [{ ...earlier, successful: true }, approved] },
    { attempts: [earlier, { ...approved, identificationCardData: { ...ocr, documentNumber: "987654321" } }] },
    { attempts: [earlier, { ...approved, signals: [{ severity: "ALERT" }] }] },
    { attempts: [earlier, { ...approved, identificationCardFront: null }] },
    { attempts: [{ ...earlier, errorMessages: [{ key: "ID_FRONT", error: "error_document_number_mismatch" }] }, approved] },
    { attempts: [earlier, { ...approved, photo: "https://synthetic.invalid/photo",
      identificationCardBack: "https://synthetic.invalid/back" }] },
  ]) {
    replyWith({ ...incomplete, ...patch });
    assert.equal(await client.inspectFaceRestart(query), false, JSON.stringify(patch));
  }
  for (const patch of [
    { custom: { reference: "b905583a-2fdb-42b1-8ed0-f82db5cc23ff" } },
    { phone: "+573000000001" }, { identificationNumber: "987654321" }, { email: "otro@demo.local" },
  ]) {
    replyWith({ ...incomplete, ...patch });
    await assert.rejects(client.inspectFaceRestart(query), /AUCO_MISMATCH/);
  }
  replyWith({ ...incomplete, attempts: [earlier, { ...approved, identificationCardData: null }] });
  await assert.rejects(client.inspectFaceRestart(query), /AUCO_SCHEMA/);
  assert.ok(requests.every(({ url, options }) => url.origin === origin && url.pathname === "/v1.5/ext/veriface" &&
    url.searchParams.get("code") === oldFace && options.method === "GET" && !options.body && options.headers.Authorization === keys.puk));
});

test("solo ofrece reemplazar una invitación sin usar y con el mismo destino confirmado por AUCO", async () => {
  const pending = { ...incomplete, status: "INPROGRESS", finish: false, hash: undefined, attempts: [], ocrData: undefined };
  const { client, replyWith, requests } = faceRestartClient(pending);
  assert.equal(await client.inspectFaceRestart(query, "FACE_PENDING"), true);
  for (const source of ["REVIEW", "BLOCKED", "CAPTURE_BLOCK", "CAPTURE_HISTORY"]) {
    assert.equal(await client.inspectFaceRestart(query, source), false);
  }
  for (const patch of [
    { finish: true }, { hash: incomplete.hash }, { attempts: [earlier] }, { attempts: undefined },
    { ocrData: ocr }, { signals: [{ severity: "INFO" }] }, { emailValidated: keys.creator },
    { signals: [{ severity: "ALERT" }] }, { status: "INVALIDATED" }, { status: "BLOCKED" },
    { errorMessages: [{ key: "FACE", error: "unknown" }] },
  ]) {
    replyWith({ ...pending, ...patch });
    assert.equal(await client.inspectFaceRestart(query, "FACE_PENDING"), false);
  }
  replyWith({ ...pending, phone: "+573000000001" });
  await assert.rejects(client.inspectFaceRestart(query, "FACE_PENDING"), /AUCO_MISMATCH/);
  const expired = { ...pending, status: "EXPIRED", finish: true };
  replyWith(expired);
  assert.equal(await client.inspectFaceRestart(query, "FACE_PENDING"), true);
  assert.equal(await client.inspectFaceRestart(query, "BLOCKED"), true);
  assert.equal(await client.inspectFaceRestart(query, "REVIEW"), false);
  assert.equal(await client.inspectFaceRestart(query, "CAPTURE_HISTORY"), false);
  replyWith({ ...expired, attempts: [earlier] });
  assert.equal(await client.inspectFaceRestart(query, "BLOCKED"), false);
  assert.ok(requests.every(({ options }) => options.method === "GET"));
});

test("la invitación en curso distingue cero capturas, actividad incierta y fallos exclusivamente técnicos", async () => {
  const contact = Date.parse(incomplete.createdAt) - 500;
  const pending = { ...incomplete, status: "INPROGRESS", finish: false, hash: undefined, attempts: [], ocrData: undefined };
  const { client, replyWith, requests } = faceRestartClient(pending);
  const check = () => client.inspectFaceInvitation(query, contact);
  assert.equal((await check()).kind, "UNUSED");
  for (const patch of [
    { attempts: null }, { alerts: ["ALERT"] }, { alert: true }, { finished: true }, { errorMessages: [{}] },
    { hash: "cerrado" }, { identificationCardData: ocr }, { photo: earlier.photo }, { signals: [{}] },
  ]) {
    replyWith({ ...pending, ...patch });
    assert.equal((await check()).kind, "UNKNOWN");
    assert.equal((await client.getFace(query)).unused, false);
  }
  replyWith({ ...pending, attempts: [{ successful: false }] });
  assert.equal((await check()).kind, "IN_PROGRESS");
  replyWith({ ...pending, status: "INVALIDATED" });
  assert.equal((await check()).kind, "INVALIDATED");
  replyWith(incomplete);
  assert.equal((await check()).kind, "COMPLETED");
  replyWith({ ...pending, status: "EXPIRED", finish: true });
  assert.equal((await check()).kind, "EXPIRED");
  replyWith({ ...pending, attempts: [earlier] });
  const technical = await check();
  assert.equal(technical.kind, "TECHNICAL");
  assert.match(technical.digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(technical).sort(), ["digest", "kind"]);
  replyWith({ ...pending, attempts: [{ ...earlier, photo: earlier.photo + "?otra-url-temporal" }] });
  assert.equal((await check()).digest, technical.digest);
  replyWith({ ...pending, attempts: [{ ...earlier, photo: earlier.photo + "-nueva" }] });
  assert.notEqual((await check()).digest, technical.digest);
  for (const attempt of [
    { ...earlier, successful: true }, { ...earlier, successful: undefined }, { ...earlier, date: contact - 1 },
    { ...earlier, signals: ["ALERT"] }, { ...earlier, alerts: [{}] },
    { ...earlier, errorMessages: [{ key: "FACE", error: "flow_error_not_similarity" }] },
    { ...earlier, errorMessages: [{ key: "FACE", error: "error_multiple_faces", alert: true }] },
    { ...earlier, identificationCardData: { ...ocr, documentNumber: "999999999" } },
    { ...earlier, ocrData: { ...ocr, name: "OTRO TITULAR" } },
  ]) {
    replyWith({ ...pending, attempts: [attempt] });
    assert.ok(!("digest" in await check()));
  }
  replyWith({ ...pending, attempts: [earlier], phone: "+57" + alternatePhone });
  await assert.rejects(check(), /AUCO_MISMATCH/);
  assert.ok(requests.every(r => r.options.method === "GET" && r.url.pathname.endsWith("/veriface")));
});

test("varios rostros o una foto ilegible admiten otra captura, nunca la aprobación de identidad", async () => {
  const { client, replyWith } = faceRestartClient(incomplete);
  for (const [key,error] of [["FACE","error_multiple_faces"],["FACE","error_photo_not_face"],
    ["ID_FRONT","error_identification_not_document"],["ID_BACK","error_identification_not_document"]]) {
    const technical={...incomplete, status:"BLOCKED", attempts:[{...earlier,errorMessages:[{key,error}]}]};
    replyWith(technical);
    assert.equal(await client.inspectFaceRestart(query,"CAPTURE_BLOCK"),true);
    assert.equal(await client.confirmInvalidatedFace(query),false);
    assert.equal((await client.getFace(query)).status,"BLOCKED");
    replyWith({...technical,status:"INVALIDATED"});
    assert.equal(await client.confirmInvalidatedFace(query),false);
    assert.equal(await client.inspectFaceRestart(query,"CAPTURE_BLOCK"),false);
    replyWith({...technical,status:"INVALIDATED",emailValidated:keys.creator});
    assert.equal(await client.confirmInvalidatedFace(query),false);
    assert.equal(await client.inspectFaceRestart(query,"CAPTURE_BLOCK"),false);
  }
  replyWith({...incomplete,attempts:[approved]});
  assert.equal(await client.inspectFaceRestart(query,"REVIEW"),true);
  replyWith({...incomplete,attempts:[{...approved,identificationCardData:null}]});
  await assert.rejects(client.inspectFaceRestart(query,"REVIEW"), /AUCO_SCHEMA/);
});

test("los intentos agotados requieren bloqueo técnico en el webhook y en toda la respuesta de AUCO", async () => {
  const other = { ...earlier, date: "2026-01-01T10:30:00Z",
    errorMessages: [{ key: "FACE", error: "error_photo_not_face" }] };
  const blocked = { ...incomplete, status: "BLOCKED", attempts: [earlier, other] };
  const { client, replyWith } = faceRestartClient(blocked);
  const inspect = () => client.inspectFaceRestart(query, "CAPTURE_BLOCK");
  assert.equal(await inspect(), true);
  assert.equal((await client.getFace(query)).status, "BLOCKED");
  replyWith({ ...blocked, attempts: [
    { ...earlier, errorMessages: [...earlier.errorMessages, { key: "FACE", error: "error_multiple_faces" }] }, other,
  ] });
  assert.equal(await inspect(), true);
  replyWith(blocked);
  for (const source of [undefined, "BLOCKED", "REVIEW", "FACE_PENDING"]) {
    assert.equal(await client.inspectFaceRestart(query, source), false);
  }
  for (const patch of [
    { attempts: [] }, { status: "INVALIDATED" }, { status: "APPROVED" }, { emailValidated: keys.creator },
    { alerts: [{}] }, { alert: true }, { attempts: [{ ...earlier, alerts: [{}] }] },
    { attempts: [{ ...earlier, ocrData: { ...ocr, documentNumber: "99999999" } }] },
    { attempts: [{ ...earlier, errorMessages: [{ ...earlier.errorMessages[0], alert: true }] }] },
    { signals: [{ severity: "INFO" }] }, { signals: [{ severity: "ALERT" }] },
    { ocrData: { ...ocr, surname: "OTRA PERSONA" } },
    { attempts: [earlier, { ...other, identificationCardData: { ...ocr, documentNumber: "99999999" } }] },
    { attempts: [earlier, { ...other, signals: [{ severity: "REPORT" }] }] },
    { attempts: [earlier, { ...other, successful: true }] },
    { attempts: [earlier, { ...other, errorMessages: [] }] },
    { attempts: [earlier, { ...other, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] }] },
    { attempts: [earlier, { ...other, errorMessages: [{ key: "FACE", error: "unknown" }] }] },
  ]) {
    replyWith({ ...blocked, ...patch });
    assert.equal(await inspect(), false);
  }
});

test("un WhatsApp alterno exige un bloqueo final de AUCO por fallos técnicos sin alertas", async () => {
  const blocked = { ...incomplete, status: "BLOCKED", attempts: [earlier] };
  const { client, replyWith, requests } = faceRestartClient(blocked);
  const inspect = () => client.inspectFaceRestart(query, "CAPTURE_BLOCK", true, true);
  assert.equal(await inspect(), true);
  replyWith({ ...blocked, finish: undefined, finished: true });
  assert.equal(await inspect(), true);

  for (const patch of [
    { finish: false }, { finish: undefined }, { finished: false }, { finish: false, finished: true },
    { status: "APPROVED" }, { status: "INVALIDATED" }, { status: "VALIDATED", emailValidated: keys.creator },
    { alerts: [{ severity: "ALERT" }] }, { alert: { severity: "ALERT" } },
    { signals: [{ severity: "INFO" }] }, { attempts: [] }, { attempts: [approved] },
    { attempts: [{ ...earlier, alerts: [{ severity: "ALERT" }] }] },
    { attempts: [{ ...earlier, errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] }] },
  ]) {
    replyWith({ ...blocked, ...patch });
    assert.equal(await inspect(), false, JSON.stringify(patch));
  }
  for (const response of [
    { ...blocked, ocrData: { ...ocr, documentNumber: "987654321" } },
    { ...blocked, attempts: [{ ...earlier, identificationCardData: { ...ocr, documentNumber: "987654321" } }] },
  ]) {
    replyWith(response);
    const allowed = await inspect().catch(error => {
      assert.equal(error.message, "AUCO_CAPTURE_OCR_MISMATCH");
      return false;
    });
    assert.equal(allowed, false);
  }
  for (const patch of [{ phone: "+57" + alternatePhone }, { identificationNumber: "987654321" }]) {
    replyWith({ ...blocked, ...patch });
    await assert.rejects(inspect(), /AUCO_MISMATCH/);
  }
  assert.ok(requests.every(({ url, options }) => url.origin === origin &&
    url.searchParams.get("code") === oldFace && options.method === "GET" && !options.body));
});

test("el historial de capturas técnicas admite reiniciar un proceso bloqueado o validado manualmente", async () => {
  const attempts = [
    { ...earlier, errorMessages: [...earlier.errorMessages, { key: "FACE", error: "error_multiple_faces" }] },
    { successful: false, date: "2026-01-01T10:30:00Z",
      errorMessages: [{ key: "FACE", error: "error_photo_not_face" }] },
    { successful: false, date: "2026-01-01T10:31:00Z",
      errorMessages: [{ key: "FACE", error: "error_multiple_faces" }] },
  ];
  const manual = { ...incomplete, status: "VALIDATED", attempts, emailValidated: "revision@auco.test" };
  const { client, replyWith, requests } = faceRestartClient(manual);
  const inspect = () => client.inspectFaceRestart(query, "CAPTURE_HISTORY");
  assert.equal(await inspect(), true);
  assert.equal((await client.getFace(query)).status, "REVIEW", "VALIDATED no aprueba la identidad");
  assert.equal(await client.confirmInvalidatedFace(query), false);

  for (const response of [
    { ...manual, emailValidated: undefined },
    { ...manual, finish: undefined, finished: true, attempts: attempts.slice(0, 1) },
    { ...manual, status: "BLOCKED", emailValidated: "", attempts: attempts.slice(0, 2) },
    { ...manual, ocrData: undefined, attempts: attempts.slice(1) },
    { ...manual, ocrData: undefined, emailValidated: undefined, attempts: attempts.map(({ date }, index) => ({
      successful: false, date, errorMessages: [{ key: "ID_FRONT",
        error: index < 2 ? "error_identification_not_identification" : "error_identification_not_document" }],
    })) },
  ]) {
    replyWith(response);
    assert.equal(await inspect(), true);
  }
  for (const patch of [
    { status: "INVALIDATED" }, { status: "APPROVED" }, { status: "BLOCKED" },
    { finish: false }, { finish: undefined }, { finished: false },
    { attempts: [] }, { attempts: [...attempts, attempts[2]] },
    { signals: [{ severity: "REPORT" }] }, { signals: [{ severity: "INFO" }] },
    { errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
    { emailValidated: "correo inválido" }, { emailValidated: true },
    { ocrData: { ...ocr, documentNumber: "987654321" } },
    { ocrData: { ...ocr, surname: "OTRA PERSONA" } },
  ]) {
    replyWith({ ...manual, ...patch });
    assert.equal(await inspect(), false, JSON.stringify(patch));
  }
  replyWith({ ...manual, attempts: [attempts[0],
    { ...attempts[1], identificationCardData: { ...ocr, documentNumber: "987654321" } }, attempts[2]] });
  await assert.rejects(client.inspectFaceRestart(query, "CAPTURE_HISTORY", true), /AUCO_CAPTURE_OCR_MISMATCH/);
  for (const patch of [
    { successful: true }, { successful: undefined }, { date: "dato inválido" },
    { signals: [{ severity: "ALERT" }] }, { signals: "dato inválido" },
    { identificationCardData: { ...ocr, documentNumber: "987654321" } },
    { identificationCardData: { ...ocr, name: "OTRA PERSONA" } },
    { errorMessages: [] }, { errorMessages: undefined },
    { errorMessages: [...attempts[0].errorMessages, { key: "FACE", error: "error_face_mismatch" }] },
    { errorMessages: [{ key: "ID_BACK", error: "unknown" }] },
  ]) {
    replyWith({ ...manual, attempts: [{ ...attempts[0], ...patch }, ...attempts.slice(1)] });
    assert.equal(await inspect(), false, JSON.stringify(patch));
  }
  for (const patch of [
    { custom: { reference: "b905583a-2fdb-42b1-8ed0-f82db5cc23ff" } },
    { code: newFace }, { phone: "+573000000001" }, { identificationNumber: "987654321" },
    { email: "otro@demo.local" }, { name: "OTRA PERSONA" }, { platform: "web" },
  ]) {
    replyWith({ ...manual, ...patch });
    await assert.rejects(inspect(), /AUCO_MISMATCH/);
  }
  assert.ok(requests.every(({ url, options }) => url.origin === origin && url.pathname === "/v1.5/ext/veriface" &&
    url.searchParams.get("code") === oldFace && options.method === "GET" && !options.body && options.headers.Authorization === keys.puk));
});

test("una selfie aprobada después de múltiples rostros permite solo un reinicio con captura completa", async () => {
  const previous = {
    ...earlier,
    errorMessages: [{ key: "FACE", error: "error_multiple_faces" }],
  };
  const selfieOnly = {
    date: approved.date,
    successful: true,
    photo: "https://synthetic.invalid/successful-selfie",
  };
  const split = { ...incomplete, attempts: [previous, selfieOnly] };
  const { client, requests, replyWith } = faceRestartClient(split);
  assert.equal(await client.inspectFaceRestart(query), true);
  const face = await client.getFace(query);
  assert.equal(face.status, "REVIEW", "Las capturas de dos intentos no aprueban la identidad");
  assert.deepEqual(Object.keys(face), ["status"]);

  const withAttempts = (first = previous, second = selfieOnly) => ({ ...split, attempts: [first, second] });
  const withoutFace = { ...previous, errorMessages: [{ key: "FACE", error: "error_photo_not_face" }] };
  replyWith(withAttempts(withoutFace));
  assert.equal(await client.inspectFaceRestart(query, "REVIEW"), true);
  assert.equal(await client.inspectFaceRestart(query, "FACE_PENDING"), false);
  assert.equal((await client.getFace(query)).status, "REVIEW");
  replyWith(withAttempts(withoutFace, { ...selfieOnly, identificationCardData: ocr, identificationCardBack: earlier.identificationCardBack }));
  assert.equal(await client.inspectFaceRestart(query, "REVIEW"), true);
  replyWith(withAttempts({ ...withoutFace, identificationCardData: { ...ocr, name: "OTRA PERSONA" } }, approved));
  assert.equal(await client.inspectFaceRestart(query, "REVIEW"), false);
  const denied = [
    ["alerta en el proceso", { ...split, signals: [{ severity: "ALERT" }] }],
    ["alerta en el intento anterior", withAttempts({ ...previous, signals: [{ severity: "ALERT" }] })],
    ["alerta en el intento aprobado", withAttempts(previous, { ...selfieOnly, signals: [{ severity: "ALERT" }] })],
    ["dos errores en el mismo intento", withAttempts({ ...previous, errorMessages: [
      ...previous.errorMessages, { key: "FACE", error: "error_multiple_faces" },
    ] })],
    ["error de captura distinto", withAttempts({ ...previous, errorMessages: earlier.errorMessages })],
    ["otro intento anterior", { ...split, attempts: [
      { ...previous, date: "2026-01-01T10:28:30Z" }, previous, selfieOnly,
    ] }],
    ["validación manual del proveedor", { ...split, emailValidated: keys.creator }],
    ["documento distinto en OCR del proceso", { ...split, ocrData: { ...ocr, documentNumber: "987654321" } }],
    ["nombre distinto en OCR del proceso", { ...split, ocrData: { ...ocr, fullName: "OTRA PERSONA" } }],
    ["documento distinto del primer intento", withAttempts({ ...previous,
      identificationCardData: { ...ocr, documentNumber: "987654321" } })],
    ["nombre distinto del primer intento", withAttempts({ ...previous,
      identificationCardData: { ...ocr, fullName: "OTRA PERSONA" } })],
    ["falta el OCR anterior", withAttempts({ ...previous, identificationCardData: undefined })],
    ["OCR anterior sin apellido", withAttempts({ ...previous,
      identificationCardData: { ...ocr, surname: undefined } })],
    ["falta frente de la captura anterior", withAttempts({ ...previous, identificationCardFront: undefined })],
    ["falta reverso de la captura anterior", withAttempts({ ...previous, identificationCardBack: undefined })],
    ["falta selfie de la captura anterior", withAttempts({ ...previous, photo: undefined })],
    ["falta selfie del intento aprobado", withAttempts(previous, { ...selfieOnly, photo: undefined })],
    ["selfie anterior reutilizada", withAttempts(previous, { ...selfieOnly, photo: previous.photo })],
    ["la cronología no es inequívoca", withAttempts({ ...previous, date: selfieOnly.date })],
  ];
  for (const [label, response] of denied) {
    replyWith(response);
    const allowed = await client.inspectFaceRestart(query).catch(error => {
      assert.equal(error.message, "AUCO_SCHEMA", label);
      return false;
    });
    assert.equal(allowed, false, label);
  }
  for (const response of [
    { ...split, custom: { reference: "b905583a-2fdb-42b1-8ed0-f82db5cc23ff" } },
    { ...split, name: "OTRA PERSONA" },
    { ...split, identificationNumber: "987654321" },
    { ...split, phone: "+573000000001" },
  ]) {
    replyWith(response);
    await assert.rejects(client.inspectFaceRestart(query), /AUCO_MISMATCH/);
  }
  assert.ok(requests.every(({ url, options }) => url.origin === origin && url.pathname === "/v1.5/ext/veriface" &&
    url.searchParams.get("code") === oldFace && options.method === "GET" && !options.body && options.headers.Authorization === keys.puk));
});

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const record = await load("auco/record");
const contract = await load("credit-amortization-contract");
const { createCreditAuthorizationChecklist } = await load("credit-authorizations");
const evidence = await load("auco/evidence");
const errors = await load("credit-approval-errors");
const { calculateFrenchAmortization } = await load("credit-amortization");
const { addPaymentFrequency } = await load("credit-factory");

test("la ruta de reintento exige sesión nominal, origen y confirmación ligados a la solicitud", async () => {
  const site = "https://finser.test";
  const proof = "1787970100000." + "a".repeat(64);
  const calls = [];
  let nominal = { id: 17, nombre: "Analista" };
  let shared;
  const http = compile("../analyst-center-http", {
    "server-only": {}, "next/server": { NextResponse: Response },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => nominal },
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: async () => shared },
    "@/lib/credit-approval-errors": errors,
    "@/lib/approval-operations-read": { OperationalCaseReadError: class extends Error {} },
  });
  const route = compile("../../app/api/aprobaciones/centro/auco/[id]/nuevo-intento/route", {
    "@/lib/aliados": { isFinserPayCentralAlly: codigo => codigo === "CENTRAL" },
    "@/lib/analyst-center-http": http,
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => nominal },
    "@/lib/auco/config": { origin: site },
    "@/lib/auco/face-restart": {
      inspectAucoFaceRestart: async (...args) => {
        calls.push(["inspect", ...args]);
        return { available: true, suffix: "0000", proof, allowAlternatePhone: true };
      },
      restartAucoFace: async (...args) => {
        calls.push(["restart", ...args]);
        return { state: "FACE_PENDING" };
      },
    },
    "@/lib/auco/signature-reminder": {
      inspectAucoSignatureReminder: async (...args) => {
        calls.push(["inspect-signature", ...args]);
        return { available: true, suffix: "0001", proof };
      },
      sendAucoSignatureReminder: async (...args) => {
        calls.push(["remind-signature", ...args]);
        return { state: "SIGN_PENDING" };
      },
    },
    "@/lib/credit-approval-errors": errors,
    "@/lib/roles": { isAdminRole: rol => rol === "ADMIN", isApprovalAnalystRole: rol => rol === "ANALISTA_APROBACION" },
  }, { Response });
  const confirmed = JSON.stringify({ proof, confirm: true });
  const confirmedAlternate = { proof, confirm: true, alternatePhone, sameCustomer: true };
  const firstPayment = "2027-01-15";
  const confirmedDate = { proof, confirm: true, confirmedFirstPaymentDate: firstPayment };
  async function request(method, { id = "71", suffix = "", body = confirmed, headers = {} } = {}) {
    const target = site + "/api/aprobaciones/centro/auco/" + id + "/nuevo-intento" + suffix;
    const response = await route[method](new Request(target, { method,
      headers: { origin: site, "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers },
      body: method === "POST" ? body : undefined,
    }), { params: Promise.resolve({ id }) });
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(response.headers.get("vary"), "Cookie");
    return response;
  }
  const signature = "?etapa=firma";
  for (const method of ["GET", "POST"]) {
    for (const suffix of ["", signature]) {
      nominal = undefined;
      assert.equal((await request(method, { suffix })).status, 401);
      nominal = { id: 17, nombre: "Analista" };
      shared = { id: 17 };
      assert.equal((await request(method, { suffix })).status, 403);
      shared = undefined;
      assert.equal((await request(method, { id: "071", suffix })).status, 400);
    }
    for (const suffix of ["?phone=%2B573000000001", "?etapa=cara", "?etapa=", "?etapa=FIRMA",
      "?etapa=%66irma", "?etapa=firma&etapa=firma", "?etapa=firma&otro=1", "?etapa=firma&"]) {
      assert.equal((await request(method, { suffix })).status, 400);
    }
  }
  for (const [parameters, status] of [
    [{ headers: { origin: "https://otro.invalid" } }, 403],
    [{ headers: { "sec-fetch-site": "same-site" } }, 403],
    [{ headers: { "content-type": "text/plain" } }, 400],
    [{ body: JSON.stringify({ proof, confirm: true, phone }) }, 400],
    [{ body: JSON.stringify({ proof, confirm: false }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, sameCustomer: false }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, sameCustomer: undefined }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, alternatePhone: undefined }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, alternatePhone: null }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, alternatePhone: "+57" + alternatePhone }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, alternatePhone: "399000000" }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, confirm: false }) }, 400],
    [{ body: JSON.stringify({ ...confirmedDate, confirmedFirstPaymentDate: "15/01/2027" }) }, 400],
    [{ body: JSON.stringify({ ...confirmedDate, confirmedFirstPaymentDate: "2027-02-30" }) }, 400],
    [{ body: JSON.stringify({ ...confirmedAlternate, confirmedFirstPaymentDate: firstPayment }) }, 400],
    [{ body: " ".repeat(200) + confirmed }, 400],
  ]) {
    for (const suffix of ["", signature]) {
      assert.equal((await request("POST", { ...parameters, suffix })).status, status);
    }
  }
  const alternateBody = JSON.stringify(confirmedAlternate);
  assert.equal((await request("POST", { suffix: signature, body: alternateBody })).status, 400);
  const dateBody = JSON.stringify(confirmedDate);
  assert.equal((await request("POST", { suffix: signature, body: dateBody })).status, 400);
  const mixedBody=JSON.stringify({proof,confirm:true,reason:"Cliente autorizó otro intento después de revisar las fotos."});
  assert.equal((await request("POST",{body:mixedBody})).status,403);
  assert.equal((await request("POST",{suffix:signature,body:mixedBody})).status,400);
  assert.equal((await request("POST",{body:JSON.stringify({proof,confirm:true,reason:"corto"})})).status,400);
  assert.equal((await request("POST",{body:JSON.stringify({proof,confirm:true,reason:"Motivo válido",alternatePhone})})).status,400);
  assert.deepEqual(calls, []);
  assert.deepEqual(await (await request("GET")).json(), {
    available: true, suffix: "0000", proof, allowAlternatePhone: true,
  });
  assert.deepEqual(await (await request("POST")).json(), { state: "FACE_PENDING" });
  assert.deepEqual(await (await request("POST", { body: alternateBody })).json(), { state: "FACE_PENDING" });
  assert.deepEqual(await (await request("POST", { body: dateBody })).json(), { state: "FACE_PENDING" });
  assert.deepEqual(calls, [["inspect", 71, 17, false], ["restart", 71, 17, proof, undefined, undefined, false],
    ["restart", 71, 17, proof, alternatePhone, undefined, false], ["restart", 71, 17, proof, undefined, firstPayment, false]]);
  calls.length = 0;
  nominal = { id: 17, nombre: "Administrador", rolNombre: "ADMIN", aliadoAccesoCodigo: "ALIADO" };
  assert.equal((await request("GET")).status, 200);
  nominal = { ...nominal, aliadoAccesoCodigo: "CENTRAL" };
  assert.equal((await request("GET")).status, 200);
  assert.equal((await request("POST")).status, 200);
  assert.equal((await request("POST",{body:mixedBody})).status,200);
  assert.deepEqual(calls, [["inspect", 71, 17, false], ["inspect", 71, 17, true],
    ["restart", 71, 17, proof, undefined, undefined, true],
    ["restart",71,17,proof,undefined,undefined,true,"Cliente autorizó otro intento después de revisar las fotos."]]);
  calls.length = 0;
  nominal = { id: 17, nombre: "Analista", rolNombre: "ANALISTA_APROBACION", aliadoAccesoCodigo: "CENTRAL" };
  const replacement = { ...confirmedAlternate, reason: "La invitación anterior no se pudo recuperar." };
  assert.equal((await request("GET")).status, 200);
  assert.equal((await request("POST", { body: mixedBody })).status, 200);
  assert.equal((await request("POST", { body: JSON.stringify(replacement) })).status, 200);
  assert.equal((await request("POST", { body: JSON.stringify({ ...replacement, sameCustomer: false }) })).status, 400);
  assert.equal((await request("POST", { body: JSON.stringify(replacement), suffix: signature })).status, 400);
  assert.deepEqual(calls, [["inspect",71,17,true],
    ["restart",71,17,proof,undefined,undefined,true,"Cliente autorizó otro intento después de revisar las fotos."],
    ["restart",71,17,proof,alternatePhone,undefined,true,replacement.reason]]);
  calls.length = 0;
  assert.deepEqual(await (await request("GET", { suffix: signature })).json(), { available: true, suffix: "0001", proof });
  assert.deepEqual(await (await request("POST", { suffix: signature })).json(), { state: "SIGN_PENDING" });
  assert.deepEqual(calls, [["inspect-signature", 71, 17], ["remind-signature", 71, 17, proof]]);
});

function draftFixture() {
  const { row, credit } = aucoFolioFixture();
  row.payload.clienteCorreo = credit.clienteCorreo = "cliente@demo.local";
  row.payload.dataCreditoAssessmentId = "11456912-d05f-45b2-830c-1bce7202df39";
  const draft = { ...row, imei: row.payload.imei };
  const sealFor = (fechaPrimerPago, changes = {}, autorizacionesTitular) => contract.createFinancingTermsSeal({
    folio: credit.folio, documento: row.clienteDocumento, autorizacionesTitular,
    contrato: { ...row.payload, tipoDocumento: row.payload.clienteTipoDocumento },
    amortizacion: calculateFrenchAmortization({
      calculoVersion: credit.calculoVersion, valorVenta: credit.valorEquipoTotal, cuotaInicial: credit.cuotaInicial,
      numeroCuotas: credit.plazoMeses, frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago,
      tasaInteresEa: credit.tasaInteresEa, fianzaCuotaPorcentaje: credit.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: credit.seguroCuotaPorcentaje, ...changes,
    }),
    parametros: { fianzaTotalPorcentaje: 75, fianzaModalidad: "TOTAL_CREDITO", fianzaFuente: "TEST",
      tasaPeriodoDecimales: 12, redondeoComercial: { modo: "PISO", multiplo: 50 } },
  });
  const financialTermsSeal = sealFor(credit.fechaPrimerPago);
  draft.payload.fechaPrimerPago = financialTermsSeal.snapshot.fechaPrimerPago;
  const startedAt = Date.now() - 10000;
  const receipt = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel: "whatsapp",
    fingerprint: record.fingerprint(draft), face: oldFace, documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  const prepared = {
    fingerprint: receipt.fingerprint, snapshot: receipt.snapshot,
    signer: { phone: receipt.phone, identification: receipt.documentNumber, name: receipt.fullName, email: receipt.email },
    render: async () => assert.fail("El reintento facial no prepara un folio"),
  };
  return { draft, receipt, prepared, sealFor };
}

test("un nuevo intento se reserva y envía una vez en el borrador existente", async t => {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = crypto.randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (key === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = key;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "estado" text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      "imei" text, "payload" jsonb, "createdAt" timestamptz DEFAULT now(), "updatedAt" timestamptz DEFAULT now(), "expiresAt" timestamptz,
      "closedAt" timestamptz, "closedReason" text, "withdrawalRequestedAt" timestamptz
      );
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
  `);
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const sqlClient = client => ({ async $queryRawUnsafe(sql, ...values) { return (await client.query(sql, values)).rows; } });
  const prisma = { ...sqlClient(db), $transaction: callback => db.transaction(tx => callback(sqlClient(tx))) };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const draftRow = async () => (await db.query('SELECT * FROM "CreditoBorrador"')).rows[0];
  const { draft, receipt, prepared, sealFor } = draftFixture();
  const id = draft.id;
  const actor = 72;
  const calls = [];
  let locked = false;
  let providerReady = true;
  let providerFailure = false;
  let closeBeforeReservation = false;
  let providerCode = newFace;

  let alertBeforeReservation = false;
  let expectedSource = "REVIEW";
  let historyFallback = false;
  let ocrMismatch = false;
  let removeNoticesBeforeReservation = false;
  let sources = [];
  let finalProviderReady = true;
  let expectedPhone = receipt.phone;
  let finalBlockChecks = 0;
  let expectedIncomplete, incompleteReady, duringAuthorization, clockOffset;
  let expectedExpired, expiredProviderReady, expiredReads;
  let mismatchProof,mixedProof,mixedReads;
  let invalidatedMixedProof, invalidatedMixedReads, expectedInvalidatedNotices;
  let finalFaceProof;
  let invitation;
  const replacementReason = "El cliente autorizó volver a capturar tras una interrupción.";
  let currentPrepared = prepared;
  let reservationDate;
  async function setup(change = {}, phase = "REVIEW") {
    calls.length = 0;
    locked = providerFailure = closeBeforeReservation = alertBeforeReservation = false;
    expectedSource = phase;
    sources = [];
    historyFallback = false;
    ocrMismatch = false;
    removeNoticesBeforeReservation = false;
    providerReady = true;
    providerCode = newFace;
    finalProviderReady = true;
    expectedPhone = receipt.phone;
    finalBlockChecks = 0;
    expectedIncomplete = undefined;
    incompleteReady = true;
    expectedExpired = undefined;
    expiredProviderReady = true;
    expiredReads = 0;
    mismatchProof = null;
    mixedProof = null;
    mixedReads = 0;
    invalidatedMixedProof = null;
    invalidatedMixedReads = 0;
    expectedInvalidatedNotices = undefined;
    finalFaceProof = null;
    invitation = { kind: "UNUSED", digest: record.digest("invitación sin usar") };
    duringAuthorization = undefined;
    clockOffset = 0;
    currentPrepared = prepared;
    reservationDate = prepared.snapshot.fechaPrimerPago;
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","estado","currentStep","clienteDocumento","imei","payload")
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    let row = await processRow();
    const initialChange = typeof change === "function" ? change(row) : change;
    const steps = ["FACE_RESERVED", "FACE_PENDING"];
    if (phase !== "FACE_PENDING") steps.push(phase);
    for (const step of steps) {
      row = await evidence.writeReceipt(prisma, row, step, { ...receipt, ...initialChange });
    }
    if (phase === "REVIEW") await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'APPROVED',true,false)`, [record.digest("aviso original"), row.faceHash]);
    return row;
  }
  async function block(finished = true, eventKey) {
    const row = await processRow();
    const key = eventKey ?? record.digest("finser.auco.capture-block.v1:" + row.faceHash + (finished ? ":1" : ":0"));
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'BLOCKED',$3,true)`, [key, row.faceHash, finished]);
    return key;
  }
  const api = {
    async inspectFaceInvitation(input, contactAt) {
      assert.equal(input.code, oldFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(contactAt, receipt.contactAuthorizedAt);
      return invitation;
    },
    async inspectFinalFaceApproval() { return finalFaceProof; },
    async inspectMixedCaptureRestart(input,contactAt,noticeAt) {
      mixedReads++;
      assert.equal(input.code,oldFace);
      assert.equal(input.phone,receipt.phone);
      assert.equal(input.documentNumber,receipt.documentNumber);
      assert.equal(contactAt,receipt.contactAuthorizedAt);
      assert.ok(noticeAt>=contactAt);
      return mixedProof;
    },
    async inspectInvalidatedMixedCaptureRestart(input, contactAt, noticeAt, blockAt) {
      assert.ok(expectedInvalidatedNotices);
      assert.equal(input.code, oldFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      assert.equal(contactAt, receipt.contactAuthorizedAt);
      assert.equal(noticeAt, expectedInvalidatedNotices.noticeAt);
      assert.equal(blockAt, expectedInvalidatedNotices.blockAt);
      invalidatedMixedReads++;
      return invalidatedMixedProof;
    },
    async inspectManualMismatchRestart(input, contactAt) {
      assert.equal(input.code, oldFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.channel, "whatsapp");
      assert.equal(contactAt, receipt.contactAuthorizedAt);
      return mismatchProof;
    },
    async inspectExpiredFaceRestart(input, reason, contactAt, noticeAt) {
      if (!expectedExpired) return false;
      assert.equal(reason, expectedExpired.reason);
      assert.equal(input.code, oldFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(input.reference, expectedExpired.reference);
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      assert.equal(contactAt, expectedExpired.contactAt);
      assert.equal(noticeAt, expectedExpired.noticeAt);
      expiredReads++;
      return expiredProviderReady;
    },
    async inspectIncompleteApprovedFace(input, contactAt, approvedNoticeAt) {
      assert.ok(expectedIncomplete, "La verificación adicional solo consulta la captura aprobada incompleta");
      assert.equal(input.code, expectedIncomplete.face);
      assert.equal(input.phone, expectedIncomplete.destination.phone);
      assert.equal(input.reference, expectedIncomplete.destination.reference);
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      assert.equal(contactAt, expectedIncomplete.contactAuthorizedAt);
      assert.equal(approvedNoticeAt, expectedIncomplete.approvedNoticeAt);
      return incompleteReady;
    },
    async inspectFaceRestart(input, source, reportOcrMismatch, requireFinalBlock) {
      assert.ok(source === expectedSource || (historyFallback && source === "CAPTURE_HISTORY") ||
        (ocrMismatch && source === "OCR_RECAPTURE"), source);
      sources.push(source);
      assert.equal(input.code, oldFace);
      assert.equal(input.phone, receipt.phone);
      assert.equal(reportOcrMismatch, true);
      if (requireFinalBlock) {
        assert.equal(source, "CAPTURE_BLOCK");
        finalBlockChecks++;
        if (!finalProviderReady) return false;
      }
      if (source === "OCR_RECAPTURE") return providerReady;
      if (ocrMismatch) throw Error("AUCO_CAPTURE_OCR_MISMATCH");
      return providerReady && (!historyFallback || source === "CAPTURE_HISTORY");
    },
    async createFace(input) {
      const row = await processRow();
      assert.equal(row.state, "FACE_RESERVED");
      assert.equal(row.faceHash, null, "La invitación anterior queda desvinculada antes del envío");
      assert.notEqual(input.reference, row.processUuid);
      assert.equal(input.phone, expectedPhone);
      assert.equal(input.documentNumber, receipt.documentNumber);
      assert.equal(input.name, receipt.fullName);
      assert.equal(input.channel, "whatsapp");
      calls.push(input);
      if (providerFailure) throw Error("Respuesta ambigua");
      return { code: providerCode };
    },
    async uploadDocument() { assert.fail("El reintento facial no envía un folio"); },
  };
  const service = compile("face-restart", {
    "server-only": {}, "node:crypto": crypto, "node:util": { isDeepStrictEqual },
    "@/lib/prisma": { default: prisma }, "@/lib/credit-amortization-contract": contract,
    "@/lib/credit-factory": { resolveActivationFirstPaymentDate: ({ frequency }) => {
      assert.equal(frequency, currentPrepared.snapshot.frecuenciaPago);
      return { dateKey: reservationDate };
    } },
    "@/lib/credit-approval-errors": errors,
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      if (locked) return null;
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./evidence": evidence, "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
    "./draft": { prepare: async () => ({ ...currentPrepared, fingerprint: record.fingerprint(await draftRow()) }) },
    "./server": { confirmOrganization: async () => {
      await duringAuthorization?.();
      if (closeBeforeReservation) await db.query('UPDATE "CreditoBorrador" SET "estado"=$1', ["CERRADO"]);
      if (removeNoticesBeforeReservation) await db.exec('DELETE FROM "AucoWebhookInbox"');
      if (alertBeforeReservation) await db.query(`INSERT INTO "AucoWebhookInbox"
        ("eventKey","kind","processHash","status","finished","needsReview")
        VALUES ($1,'veriface',$2,'BLOCKED',true,true)`, [record.digest("alerta tardía"), (await processRow()).faceHash]);
    } },
  }, { process, Error, Date: class extends Date { static now() { return Date.now() + clockOffset; } } });
  const inspect = () => service.inspectAucoFaceRestart(id, actor);
  const restart = (proof, user = actor) => service.restartAucoFace(id, user, proof);
  const restartWithDate = (proof, date) => service.restartAucoFace(id, actor, proof, undefined, date);
  const restartAlternate = (proof, options = {}) =>
    service.restartAucoFace(id, options.actor ?? actor, proof, options.phone ?? alternatePhone);

  await t.test("la segunda captura conserva la autorización original de firma por correo", async () => {
    const before = await setup(row => ({ signatureDelivery: {
      channel: "email", actorId: receipt.actorId, authorizedAt: receipt.contactAuthorizedAt,
      sourceRevision: row.revision, email: receipt.email, registeredPhone: receipt.phone,
      proof: record.emailSignatureOfferProof(row,receipt.phone,receipt.email),
    } }), "FACE_PENDING");
    const prior = record.openReceipt(before);
    assert.equal(record.matchesEmailSignatureDelivery(before,prior), true);
    const offer = await inspect();
    assert.equal(offer.available, true);
    await service.restartAucoFace(id, actor, offer.proof, undefined, undefined, true, replacementReason);
    const row = await processRow(), next = record.openReceipt(row);
    assert.equal(row.state, "FACE_PENDING");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].channel, "whatsapp");
    assert.deepEqual(next.signatureDelivery, prior.signatureDelivery);
    assert.equal(record.matchesEmailSignatureDelivery(row,next), true);
  });

  async function addCleanApproval(row, approvedAt = Date.now()) {
    const key = record.digest(JSON.stringify(["auco-v1", "veriface", row.faceHash, "APPROVED", true, "", false]));
    await db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview","receivedAt")
      VALUES ($1,'veriface',$2,'APPROVED',true,false,$3)`, [key, row.faceHash, new Date(approvedAt)]);
    return key;
  }

  const addHistoricalInvalidation = hash => db.query(`INSERT INTO "AucoWebhookInbox"
    ("eventKey","kind","processHash","status","finished","needsReview")
    VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`, [record.digest("invalidación tardía:" + hash), hash]);

  const addManualNotice = hash => db.query(`INSERT INTO "AucoWebhookInbox"
    ("eventKey","kind","processHash","status","finished","needsReview")
    VALUES ($1,'veriface',$2,'VALIDATED',true,true)`, [record.digest("finser.auco.manual-face.v1:" + hash), hash]);

  const mixedReason="Administración Central revisó las capturas y confirmó una nueva validación";
  const mixedInspect=()=>service.inspectAucoFaceRestart(id,actor,true);
  const mixedRestart=(proof,reason=mixedReason,phone)=>service.restartAucoFace(id,actor,proof,phone,undefined,true,reason);
  async function setupMixed() {
    const row=await setup();
    await db.exec('DELETE FROM "AucoWebhookInbox"');
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash",status,finished,"needsReview")
      VALUES ($1,'veriface',$2,'BLOCKED',true,true)`,[record.mixedCaptureBlockKey(row.faceHash),row.faceHash]);
    mixedProof=record.digest("resultado exacto de las tres capturas fallidas");
    return row;
  }

  await t.test("el nuevo intento mixto exige decisión nominal, prueba en vivo, límite y aprobación automática propia",async()=>{
    const before=await setupMixed();
    assert.equal((await inspect()).available,false);
    const offer=await mixedInspect();
    assert.equal(offer.available,true);
    assert.equal(offer.review,"MIXED_CAPTURE");
    assert.equal(offer.allowAlternatePhone,undefined);
    assert.equal(offer.suffix,receipt.phone.slice(-4));
    await assert.rejects(restart(offer.proof),/solicitud cambió/);
    await assert.rejects(mixedRestart(offer.proof,"corto"),/solicitud cambió/);
    await assert.rejects(mixedRestart(offer.proof,mixedReason,alternatePhone),/solicitud cambió/);
    assert.equal(calls.length,0);
    const results=await Promise.allSettled([mixedRestart(offer.proof),mixedRestart(offer.proof)]);
    assert.equal(results.filter(item=>item.status==="fulfilled").length,1);
    assert.equal(calls.length,1);
    assert.ok(mixedReads>=3);
    const fresh=await processRow(),value=record.openReceipt(fresh);
    assert.equal(fresh.state,"FACE_PENDING");
    assert.equal(fresh.docHash,null);
    assert.equal(value.identityAt,undefined);
    assert.equal(value.finalFace,undefined);
    assert.equal(value.destination.phone,receipt.phone);
    assert.equal(value.faceRestart.previousSealed,before.sealed);
    assert.equal(value.faceRestart.mixedCapture.reason,mixedReason);
    assert.equal(value.faceRestart.mixedCapture.digest,mixedProof);
    assert.equal(record.matchesMixedCaptureRestart(fresh,value),true);
    assert.equal(await evidence.hasAlerts(prisma,fresh,value.faceRestart),false);
    assert.equal((await mixedInspect()).reason,evidence.aucoFaceLimitMessage);

    const {transition}=await load("auco/flow");
    const proof={digest:record.digest("aprobación automática de la segunda captura"),approvedAt:Date.now()};
    let noticeAt=null,sent=0;
    const pdf=Buffer.from("%PDF-mixed-test");
    const ports={whatsapp:true,authorize:async()=>{},alerted:target=>evidence.hasAlerts(prisma,target,value.faceRestart),
      finalFaceNoticeAt:()=>Promise.resolve(noticeAt),save:(target,state,data)=>evidence.writeReceipt(prisma,target,state,data),
      api:{getFace:async()=>assert.fail("No se usa aprobación sin aviso"),createFace:async()=>assert.fail("No se vuelve a crear"),
        inspectFinalFaceApproval:async(input,contactAt,at,parts,complete)=>{
          assert.equal(input.code,value.face);assert.equal(input.phone,value.destination.phone);
          assert.equal(parts,undefined);assert.equal(complete,true);assert.equal(at,noticeAt);return proof;
        },uploadDocument:async()=>{sent++;return {code:"E".repeat(10),signerId:"AA"}}},
      verify:async()=>assert.fail("Aún no firmado")};
    const preparedDraft={...prepared,render:async()=>({folio:value.snapshot.aucoFolio,fileName:"folio.pdf",bytes:pdf,sha256:record.digest(pdf),position:[]})};
    const pending=await transition({row:fresh,receipt:value,draft:preparedDraft,action:"refresh",actorId:actor},ports);
    assert.equal(pending.state,"FACE_PENDING");assert.equal(sent,0);
    noticeAt=proof.approvedAt;
    await addCleanApproval(fresh,noticeAt);
    const signed=await transition({row:fresh,receipt:value,draft:preparedDraft,action:"refresh",actorId:actor},ports);
    assert.equal(signed.state,"SIGN_PENDING");assert.equal(sent,1);
    await addHistoricalInvalidation(before.faceHash);
    assert.equal(await evidence.hasAlerts(prisma,await processRow(),value.faceRestart),true);
  });

  await t.test("una alerta anterior tardía o una prueba modificada evita enviar la segunda captura",async()=>{
    const before=await setupMixed();
    let offer=await mixedInspect();
    duringAuthorization=()=>addHistoricalInvalidation(before.faceHash);
    await assert.rejects(mixedRestart(offer.proof),/solicitud cambió/);
    assert.deepEqual(await processRow(),before);assert.equal(calls.length,0);
    await setupMixed();
    offer=await mixedInspect();
    duringAuthorization=()=>{mixedProof=record.digest("resultado cambiado después de reservar")};
    await assert.rejects(mixedRestart(offer.proof),error=>error.code==="AUCO_FACE_RESTART_UNCERTAIN");
    assert.equal(calls.length,0);
    const held=await processRow();assert.equal(held.state,"REVIEW");assert.equal(held.faceHash,null);
    assert.equal(await evidence.aucoFaceLimitReached(prisma,id),true);
  });

  async function setupInvalidatedCapture({ lone = false, wrongOrder = false, extra = false, definitive = false } = {}) {
    const before = await setup({}, "BLOCKED");
    const blockAt = receipt.contactAuthorizedAt + (wrongOrder ? 3_000 : 2_000);
    const noticeAt = receipt.contactAuthorizedAt + (wrongOrder ? 2_000 : 3_000);
    const blockKey = record.digest("finser.auco.capture-block.v1:" + before.faceHash + ":1");
    const noticeKey = record.mixedCaptureInvalidationKey(before.faceHash);
    if (!lone) await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash",status,finished,"needsReview","receivedAt")
      VALUES ($1,'veriface',$2,'BLOCKED',true,true,$3)`, [blockKey,before.faceHash,new Date(blockAt)]);
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash",status,finished,"needsReview","receivedAt")
      VALUES ($1,'veriface',$2,'INVALIDATED',true,true,$3)`, [noticeKey,before.faceHash,new Date(noticeAt)]);
    if (extra) await addHistoricalInvalidation(before.faceHash);
    invalidatedMixedProof = definitive ? null : record.digest("prueba exacta de tres fallos de captura frente y reverso con similitud fallida");
    expectedInvalidatedNotices = { blockAt, noticeAt };
    return { before, blockAt, noticeAt, blockKey, noticeKey };
  }

  await t.test("invalidación técnica mixta autoriza un solo proceso nominal y exige nueva aprobación automática", async () => {
    const { before, blockAt, noticeAt, blockKey, noticeKey } = await setupInvalidatedCapture();
    assert.equal((await inspect()).available, false);
    const offer = await mixedInspect();
    assert.equal(offer.available, true);
    assert.equal(offer.review, "MIXED_CAPTURE");
    assert.equal(offer.allowAlternatePhone, undefined);
    assert.equal(offer.suffix, receipt.phone.slice(-4));
    await assert.rejects(restart(offer.proof), /solicitud cambió/);
    await assert.rejects(mixedRestart(offer.proof,mixedReason,alternatePhone), /solicitud cambió/);
    assert.equal(calls.length, 0);
    const results = await Promise.allSettled([mixedRestart(offer.proof),mixedRestart(offer.proof)]);
    assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(calls.length, 1);
    assert.ok(invalidatedMixedReads >= 3);
    const fresh = await processRow(), value = record.openReceipt(fresh);
    assert.equal(fresh.state, "FACE_PENDING");
    assert.equal(fresh.docHash, null);
    assert.equal(value.identityAt, undefined);
    assert.equal(value.finalFace, undefined);
    assert.equal(value.destination.phone, receipt.phone);
    assert.equal(value.faceRestart.previousSealed, before.sealed);
    assert.equal(value.faceRestart.previousFaceHash, before.faceHash);
    assert.equal(value.faceRestart.mixedCapture.reason, mixedReason);
    assert.equal(value.faceRestart.mixedCapture.digest, invalidatedMixedProof);
    assert.equal(value.faceRestart.mixedCapture.eventKey, noticeKey);
    assert.equal(value.faceRestart.mixedCapture.noticeAt, noticeAt);
    assert.equal(value.faceRestart.mixedCapture.technicalInvalidation.blockKey, blockKey);
    assert.equal(value.faceRestart.mixedCapture.technicalInvalidation.blockAt, blockAt);
    assert.equal(record.matchesMixedCaptureRestart(fresh,value), true);
    assert.equal(await evidence.hasAlerts(prisma,fresh,value.faceRestart), false);
    assert.equal((await mixedInspect()).reason, evidence.aucoFaceLimitMessage);
    const { transition } = await load("auco/flow");
    const proof = { digest: record.digest("aprobación automática de la segunda captura técnica"), approvedAt: Date.now() };
    let approvedNoticeAt = null, sent = 0;
    const pdf = Buffer.from("%PDF-technical-test");
    const ports = { whatsapp: true, authorize: async()=>{}, alerted: target=>evidence.hasAlerts(prisma,target,value.faceRestart),
      finalFaceNoticeAt:()=>Promise.resolve(approvedNoticeAt),save:(target,state,data)=>evidence.writeReceipt(prisma,target,state,data),
      api: { getFace:async()=>assert.fail("No se usa aprobación sin aviso"), createFace:async()=>assert.fail("No se vuelve a crear"),
        inspectFinalFaceApproval:async(input,contactAt,at,parts,complete)=>{
          assert.equal(input.code,value.face); assert.equal(input.phone,value.destination.phone);
          assert.equal(parts,undefined); assert.equal(complete,true); assert.equal(at,approvedNoticeAt); return proof;
        }, uploadDocument:async()=>{sent++;return {code:"E".repeat(10),signerId:"AA"};} },
      verify: async()=>assert.fail("Aún no firmado") };
    const preparedDraft = { ...prepared, render:async()=>({folio:value.snapshot.aucoFolio,fileName:"folio.pdf",bytes:pdf,sha256:record.digest(pdf),position:[]}) };
    assert.equal((await transition({row:fresh,receipt:value,draft:preparedDraft,action:"refresh",actorId:actor},ports)).state,"FACE_PENDING");
    assert.equal(sent,0);
    approvedNoticeAt = proof.approvedAt;
    await addCleanApproval(fresh,approvedNoticeAt);
    assert.equal((await transition({row:fresh,receipt:value,draft:preparedDraft,action:"refresh",actorId:actor},ports)).state,"SIGN_PENDING");
    assert.equal(sent,1);
    await addHistoricalInvalidation(before.faceHash);
    assert.equal(await evidence.hasAlerts(prisma,await processRow(),value.faceRestart),true);
  });

  await t.test("invalidación sin bloqueo previo, orden inválido, alerta extra o prueba técnica negativa no conceden el segundo proceso", async()=>{
    for (const flags of [{lone:true},{wrongOrder:true},{extra:true},{definitive:true}]) {
      const { before } = await setupInvalidatedCapture(flags);
      assert.equal((await mixedInspect()).available,false,JSON.stringify(flags));
      assert.deepEqual(await processRow(),before);
      assert.equal(calls.length,0);
    }
    const {before}=await setupInvalidatedCapture();
    let offer=await mixedInspect();
    assert.equal(offer.available,true);
    duringAuthorization=()=>addHistoricalInvalidation(before.faceHash);
    await assert.rejects(mixedRestart(offer.proof),/solicitud cambió/);
    assert.deepEqual(await processRow(),before);
    assert.equal(calls.length,0);
    await setupInvalidatedCapture();
    offer=await mixedInspect();
    duringAuthorization=()=>{invalidatedMixedProof=null;};
    await assert.rejects(mixedRestart(offer.proof),error=>error.code==="AUCO_FACE_RESTART_UNCERTAIN");
    assert.equal(calls.length,0);
    assert.equal(await evidence.aucoFaceLimitReached(prisma,id),true);
  });

  await t.test("Administración Central puede reemplazar una primera validación manual con fallos de coincidencia", async () => {
    const before = await setup({}, "BLOCKED");
    providerReady = false;
    historyFallback = true;
    mismatchProof = record.digest("consulta final anterior");
    const centralInspect = () => service.inspectAucoFaceRestart(id, actor, true);
    const centralRestart = (proof, phone) => service.restartAucoFace(id, actor, proof, phone, undefined, true, replacementReason);
    assert.equal((await inspect()).available, false);
    const offer = await centralInspect();
    assert.equal(offer.available, true);
    assert.equal(offer.suffix, receipt.phone.slice(-4));
    assert.equal(offer.allowAlternatePhone, true);
    await assert.rejects(restart(offer.proof), /solicitud cambió/);
    await assert.rejects(centralRestart(offer.proof, receipt.phone.slice(3)), /solicitud cambió/);
    assert.equal(calls.length, 0);
    expectedPhone = "+57" + alternatePhone;
    const results = await Promise.allSettled([centralRestart(offer.proof,alternatePhone),centralRestart(offer.proof,alternatePhone)]);
    assert.equal(results.filter(result=>result.status==="fulfilled").length,1);
    assert.equal(calls.length,1);
    assert.equal(calls[0].phone, expectedPhone);
    const after = await processRow();
    const value = record.openReceipt(after);
    assert.equal(after.state, "FACE_PENDING");
    assert.equal(after.docHash, null);
    assert.equal(after.processUuid, before.processUuid);
    assert.equal(value.identityAt, undefined);
    assert.equal(value.phone, receipt.phone);
    assert.deepEqual(value.snapshot, receipt.snapshot);
    assert.equal(value.destination.phone, expectedPhone);
    assert.equal(value.destination.changes.at(-1).analystId, actor);
    assert.equal(value.destination.changes.at(-1).previousPhone, receipt.phone);
    assert.equal(value.destination.changes.at(-1).previousFaceHash, before.faceHash);
    assert.equal(value.faceRestart.previousFaceHash, before.faceHash);
    assert.equal(value.faceRestart.previousSealed, before.sealed);
    assert.deepEqual(value.faceRestart.manualMismatch, {digest:mismatchProof,reason:replacementReason});
    assert.equal(await evidence.hasAlerts(prisma, after, value.faceRestart), false);
    await addManualNotice(before.faceHash);
    assert.equal(await evidence.hasAlerts(prisma, after, value.faceRestart), false);
    await addHistoricalInvalidation(before.faceHash);
    assert.equal(await evidence.hasAlerts(prisma, after, value.faceRestart), true);
    assert.equal((await centralInspect()).available, false);
  });

  await t.test("la reposición por coincidencia rechaza cambios de la prueba y del historial antes del envío", async () => {
    for (const scenario of ["provider changed","late invalidation","prior signature","wrong reviewer"]) {
      const before = await setup({}, "BLOCKED");
      providerReady = false;
      mismatchProof = record.digest("consulta final anterior");
      const offer = await service.inspectAucoFaceRestart(id, actor, true);
      assert.equal(offer.available, true);
      if (scenario==="provider changed") mismatchProof = record.digest("consulta posterior");
      if (scenario==="late invalidation") duringAuthorization = () => addHistoricalInvalidation(before.faceHash);
      if (scenario==="prior signature") await db.exec('UPDATE "AucoFactoryAudit" SET state=\'SIGN_RESERVED\' WHERE revision=1');
      const sender = scenario==="wrong reviewer" ? actor+1 : actor;
      await assert.rejects(service.restartAucoFace(id,sender,offer.proof,undefined,undefined,true,replacementReason), /solicitud cambió/, scenario);
      assert.equal(calls.length,0);
      assert.deepEqual(await processRow(),before);
    }
  });

  async function setupExpired(reason = "UNUSED", snapshot = receipt.snapshot) {
    const contactAt = Date.now() - 25 * 60 * 60 * 1000;
    const row = await setup({startedAt:contactAt,contactAuthorizedAt:contactAt,snapshot},
      reason==="INCOMPLETE" ? "REVIEW" : "BLOCKED");
    let eventKey;
    let noticeAt;
    if (reason==="TECHNICAL_BLOCK") {
      eventKey = await block();
      noticeAt = contactAt + 1200;
      await db.query('UPDATE "AucoWebhookInbox" SET "receivedAt"=$1 WHERE "eventKey"=$2',[new Date(noticeAt),eventKey]);
    }
    if (reason==="INCOMPLETE") {
      await db.exec('DELETE FROM "AucoWebhookInbox"');
      noticeAt = contactAt + 1200;
      eventKey = await addCleanApproval(row,noticeAt);
    }
    expectedExpired = { reason, reference:row.processUuid, contactAt, noticeAt };
    return { row, eventKey, noticeAt };
  }

  await t.test("la primera invitación vencida admite una sola recaptura para el mismo destinatario", async () => {
    for (const reason of ["UNUSED", "TECHNICAL_BLOCK", "INCOMPLETE"]) {
      const { row:before,eventKey,noticeAt } = await setupExpired(reason);
      const offer = await inspect();
      assert.equal(offer.available,true,reason);
      assert.equal(offer.allowAlternatePhone,undefined);
      assert.equal(offer.suffix,receipt.phone.slice(-4));
      await assert.rejects(restartAlternate(offer.proof), /solicitud cambió/);
      assert.equal(calls.length,0);
      const results = await Promise.allSettled([restart(offer.proof),restart(offer.proof)]);
      assert.equal(results.filter(result=>result.status==="fulfilled").length,1);
      assert.equal(calls.length,1);
      assert.equal(calls[0].phone,receipt.phone);
      assert.notEqual(calls[0].reference,before.processUuid);
      const row = await processRow();
      const updated = record.openReceipt(row);
      assert.equal(row.state,"FACE_PENDING");
      assert.equal(row.docHash,null);
      assert.equal(row.processUuid,before.processUuid);
      assert.equal(updated.identityAt,undefined);
      assert.deepEqual(updated.snapshot,receipt.snapshot);
      assert.equal(updated.faceRestart.previousSealed,before.sealed);
      assert.deepEqual(updated.faceRestart.expiredRenewal, {reason,...(eventKey?{eventKey}:{}),
        ...(noticeAt?{noticeAt}:{})});
      assert.equal((await inspect()).available,false);
      assert.equal(await evidence.hasAlerts(prisma,row,updated.faceRestart),false);
      await addHistoricalInvalidation(before.faceHash);
      assert.equal(await evidence.hasAlerts(prisma,row,updated.faceRestart),true);
      assert.ok(expiredReads>=3);
    }
  });

  await t.test("las alertas, la falta de evidencia y una reserva anterior impiden renovar un intento vencido", async () => {
    for (const scenario of ["provider", "late", "closed", "prior folio", "missing history"]) {
      const {row} = await setupExpired();
      const offer = await inspect();
      assert.equal(offer.available,true);
      if (scenario==="provider") expiredProviderReady = false;
      if (scenario==="late") duringAuthorization = () => addHistoricalInvalidation(row.faceHash);
      if (scenario==="closed") await db.exec('UPDATE "CreditoBorrador" SET "closedReason"=\'ANULADA\', "closedAt"=now()');
      if (scenario==="prior folio") await db.exec('UPDATE "AucoFactoryAudit" SET state=\'SIGN_RESERVED\' WHERE revision=1');
      if (scenario==="missing history") await db.exec('DELETE FROM "AucoFactoryAudit" WHERE revision=1');
      await assert.rejects(restart(offer.proof), /solicitud cambió/, scenario);
      assert.deepEqual(await processRow(),row);
      assert.equal(calls.length,0);
    }
  });

  await t.test("la renovación confirma únicamente la nueva fecha de pago si el sello cambió", async () => {
    const {row:before} = await setupExpired();
    const draftBefore = await draftRow();
    const previous = receipt.snapshot.fechaPrimerPago;
    recomputeTerms(1, {valorVenta:draft.payload.valorEquipoTotal + 1000});
    assert.equal((await inspect()).available,false);
    const next = recomputeTerms(1);
    const offer = await inspect();
    assert.equal(offer.available,true);
    assert.deepEqual({...offer.firstPaymentChange},{previous,next});
    await assert.rejects(restart(offer.proof), /solicitud cambió/);
    await assert.rejects(restartWithDate(offer.proof,previous), /solicitud cambió/);
    assert.deepEqual(await processRow(),before);
    assert.equal(calls.length,0);
    assert.equal((await restartWithDate(offer.proof,next)).state,"FACE_PENDING");
    const renewed = record.openReceipt(await processRow());
    const updatedDraft = await draftRow();
    assert.deepEqual(updatedDraft.payload,{...draftBefore.payload,fechaPrimerPago:next});
    assert.equal(renewed.fingerprint,record.fingerprint(updatedDraft));
    assert.equal(renewed.faceRestart.previousSealed,before.sealed);
    assert.deepEqual(renewed.faceRestart.expiredRenewal.firstPaymentChange,{previous,next,
      priorChecksum:receipt.snapshot.financialTermsSeal.checksum,
      newChecksum:currentPrepared.snapshot.financialTermsSeal.checksum});
    assert.equal(calls.length,1);
  });

  await t.test("renovar la fecha conserva las autorizaciones por valor y bloquea todo cambio, alta o pérdida", async () => {
    const checklist = createCreditAuthorizationChecklist({
      tratamientoDatos: true, centralesRiesgo: true, gestionCartera: true,
      whatsappCredito: true, comunicacionesComerciales: false,
    });
    const modified = createCreditAuthorizationChecklist({ ...checklist.choices, whatsappCredito: false });
    const previous = receipt.snapshot.fechaPrimerPago;
    const financialTermsSeal = sealFor(new Date(previous + "T12:00:00Z"), {}, checklist);
    const snapshot = { ...receipt.snapshot, financialTermsSeal };
    const { row: before } = await setupExpired("UNUSED", snapshot);
    const draftBefore = await draftRow();
    const next = recomputeTerms(1, {}, structuredClone(checklist));
    const offer = await inspect();
    assert.equal(offer.available, true);
    assert.deepEqual({ ...offer.firstPaymentChange }, { previous, next });
    await assert.rejects(restart(offer.proof), /solicitud cambió/);
    for (const changed of [modified, undefined]) {
      recomputeTerms(1, {}, changed);
      assert.equal((await inspect()).available, false);
      await assert.rejects(restartWithDate(offer.proof, next), /solicitud cambió/);
      assert.deepEqual(await processRow(), before);
      assert.deepEqual(await draftRow(), draftBefore);
      assert.equal(calls.length, 0);
    }
    recomputeTerms(1, {}, structuredClone(checklist));
    assert.equal((await restartWithDate(offer.proof, next)).state, "FACE_PENDING");
    const renewed = record.openReceipt(await processRow());
    assert.deepEqual(renewed.snapshot.financialTermsSeal.snapshot.autorizacionesTitular, checklist);
    assert.equal(renewed.faceRestart.previousSealed, before.sealed);
    assert.equal(calls.length, 1);

    const legacy = await setupExpired();
    recomputeTerms(1, {}, checklist);
    assert.equal((await inspect()).available, false);
    assert.deepEqual(await processRow(), legacy.row);
    assert.equal(calls.length, 0);
  });

  await t.test("la aprobación final recupera una revisión previa al folio tras una lectura de AUCO", async t => {
    const { resumeFinalFaceReview } = compile("final-face-recovery", {
      "server-only": {}, "@/lib/prisma": { default: prisma }, "@/lib/credit-amortization-contract": contract,
      "./record": record, "./evidence": evidence,
    });
    const approvalDigest = record.digest("aprobación final sintética de AUCO");
    let reads = 0;
    async function pendingReview() {
      reads = 0;
      const row = await setup();
      const data = record.openReceipt(row);
      const approvedAt = data.contactAuthorizedAt + 1000;
      const noticeAt = data.contactAuthorizedAt + 2500;
      await db.exec('DELETE FROM "AucoWebhookInbox"');
      await addCleanApproval(row, noticeAt);
      return { row, data, approvedAt, noticeAt };
    }
    const approve = (fixture, { terms = prepared, check } = {}) => resumeFinalFaceReview(fixture.row, fixture.data, terms, {
      async inspectFinalFaceApproval(input, contactAt, noticeAt) {
        reads++;
        assert.equal(input.code, fixture.data.face);
        assert.equal(input.reference, fixture.data.destination?.reference ?? fixture.row.processUuid);
        assert.equal(input.phone, fixture.data.destination?.phone ?? fixture.data.phone);
        assert.equal(input.channel, "whatsapp");
        assert.equal(input.name, fixture.data.fullName);
        assert.equal(input.documentNumber, fixture.data.documentNumber);
        assert.equal(contactAt, fixture.data.contactAuthorizedAt);
        assert.equal(noticeAt, fixture.noticeAt);
        const proof = { digest: approvalDigest, approvedAt: fixture.approvedAt };
        return check ? check(proof) : proof;
      },
      async createFace() { assert.fail("Recuperar la aprobación no envía una nueva captura"); },
      async uploadDocument() { assert.fail("Recuperar la aprobación no envía el folio"); },
    });

    await t.test("sella la aprobación y deja el folio para el flujo normal", async () => {
      const fixture = await pendingReview();
      finalFaceProof = { digest: approvalDigest, approvedAt: fixture.approvedAt };
      const restartOffer = await inspect();
      assert.equal(restartOffer.available, false);
      assert.match(restartOffer.reason, /Revalidar con AUCO/);
      assert.deepEqual(calls, []);
      assert.equal((await approve(fixture))?.row.state, "FACE_APPROVED");
      assert.equal(reads, 1);
      const saved = await processRow();
      assert.equal(saved.faceHash, fixture.row.faceHash);
      assert.equal(saved.docHash, null);
      assert.equal(saved.revision, fixture.row.revision + 1);
      const sealed = record.openReceipt(saved);
      assert.equal(sealed.identityAt, fixture.approvedAt);
      assert.deepEqual(sealed.finalFace, { digest: approvalDigest, approvedAt: fixture.approvedAt, noticeAt: fixture.noticeAt });
      assert.equal(sealed.manualFace, undefined);
      assert.equal(sealed.portalFace, undefined);
      assert.equal(sealed.signature, undefined);
      assert.equal(sealed.original, undefined);
      assert.equal(sealed.recheckedBy, undefined);
      assert.deepEqual(sealed.snapshot, fixture.data.snapshot);
      const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
      assert.deepEqual(audit.map(item => item.state), ["FACE_RESERVED", "FACE_PENDING", "REVIEW", "FACE_APPROVED"]);
      assert.equal(await approve(fixture), null);
      assert.deepEqual(await processRow(), saved);
    });

    await t.test("rechaza un aviso incierto, un historial de firma o un borrador alterado", async () => {
      for (const [label, change] of [
        ["sin aviso", () => db.exec('DELETE FROM "AucoWebhookInbox"')],
        ["aviso señalado", () => db.exec('UPDATE "AucoWebhookInbox" SET "needsReview"=true')],
        ["aviso no final", () => db.exec('UPDATE "AucoWebhookInbox" SET finished=false')],
        ["aviso previo al contacto", fixture => db.query('UPDATE "AucoWebhookInbox" SET "receivedAt"=$1',
          [new Date(fixture.data.contactAuthorizedAt - 1)])],
        ["alerta adicional", fixture => addHistoricalInvalidation(fixture.row.faceHash)],
        ["historial incompleto", fixture => db.query('DELETE FROM "AucoFactoryAudit" WHERE revision=$1', [fixture.row.revision - 1])],
        ["folio previo", fixture => db.query('UPDATE "AucoFactoryAudit" SET state=$1 WHERE revision=$2',
          ["SIGN_PENDING", fixture.row.revision - 1])],
        ["borrador distinto", () => db.exec(`UPDATE "CreditoBorrador" SET payload=payload || '{"clienteTelefono":"3100000008"}'::jsonb`)],
        ["borrador cerrado", () => db.exec('UPDATE "CreditoBorrador" SET "closedAt"=now()')],
      ]) {
        const fixture = await pendingReview();
        await change(fixture);
        assert.equal(await approve(fixture), null, label);
        assert.deepEqual(await processRow(), fixture.row, label);
      }
      const fixture = await pendingReview();
      const financialTermsSeal = { ...prepared.snapshot.financialTermsSeal, checksum: record.digest("otro sello") };
      assert.equal(await approve(fixture, { terms: { ...prepared, snapshot: { ...prepared.snapshot, financialTermsSeal } } }), null);
      assert.equal(reads, 0);

      const pending = await setup({}, "FACE_PENDING");
      let row = await evidence.writeReceipt(prisma, pending, "FACE_APPROVED", { ...receipt, identityAt: receipt.contactAuthorizedAt + 1000 });
      const bytes = Buffer.from("%PDF-folio-sintético");
      const folio = { ...record.openReceipt(row), original: { folio: receipt.snapshot.aucoFolio, name: "folio.pdf",
        sha: record.digest(bytes), bytes: bytes.toString("base64") } };
      row = await evidence.writeReceipt(prisma, row, "SIGN_RESERVED", folio);
      row = await evidence.writeReceipt(prisma, row, "SIGN_PENDING", { ...folio, signature: { code: "E".repeat(10), signerId: "01" } });
      row = await evidence.writeReceipt(prisma, row, "SIGNED", { ...record.openReceipt(row), signed: {
        at: Date.now(), sha: record.digest(bytes), bytes: bytes.toString("base64"),
      } });
      assert.equal(await approve({ ...fixture, row, data: record.openReceipt(row) }), null);
      assert.equal(reads, 0);
      assert.deepEqual(await processRow(), row);
    });

    await t.test("no consolida evidencia incierta ni cambios que llegan durante la lectura", async () => {
      for (const [label, check] of [
        ["respuesta sin evidencia", async () => null],
        ["aprobación anterior al contacto", async (fixture, proof) => ({ ...proof, approvedAt: fixture.data.contactAuthorizedAt - 1 })],
        ["alerta concurrente", async (fixture, proof) => { await addHistoricalInvalidation(fixture.row.faceHash); return proof; }],
        ["aviso sustituido", async (_fixture, proof) => {
          await db.query('UPDATE "AucoWebhookInbox" SET "eventKey"=$1', [record.digest("otra aprobación final")]);
          return proof;
        }],
        ["borrador modificado durante la comprobación", async (_fixture, proof) => {
          await db.exec('UPDATE "CreditoBorrador" SET "updatedAt"=clock_timestamp()');
          return proof;
        }],
        ["revisión simultánea", async (fixture, proof) => {
          const revision = fixture.row.revision + 1;
          const sealed = record.sealReceipt({ ...fixture.row, revision }, fixture.data);
          await db.query('UPDATE "AucoFactoryProcess" SET revision=$1, sealed=$2', [revision, sealed]);
          await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)', [id, revision, "REVIEW"]);
          return proof;
        }],
      ]) {
        const fixture = await pendingReview();
        assert.equal(await approve(fixture, { check: proof => check(fixture, proof) }), null, label);
        assert.equal(reads, 1, label);
        const row = await processRow();
        assert.equal(row.state, "REVIEW", label);
        assert.equal(record.openReceipt(row).identityAt, undefined, label);
      }
    });
  });

  function recomputeTerms(periods, changes, autorizacionesTitular) {
    const previousDate = prepared.snapshot.fechaPrimerPago;
    const previous = new Date(previousDate + "T12:00:00Z");
    const earlier = new Date(Date.UTC(previous.getUTCFullYear(), previous.getUTCMonth() - (previous.getUTCDate() === 2 ? 1 : 0),
      previous.getUTCDate() === 2 ? 17 : 2, 12));
    const date = periods < 0 ? earlier : addPaymentFrequency(previous, prepared.snapshot.frecuenciaPago, periods);
    const financialTermsSeal = sealFor(date, changes, autorizacionesTitular);
    reservationDate = financialTermsSeal.snapshot.fechaPrimerPago;
    currentPrepared = { ...prepared, snapshot: { ...prepared.snapshot, fechaPrimerPago: reservationDate, financialTermsSeal } };
    return reservationDate;
  }

  async function setupAdditionalCapture() {
    const first = await setup();
    expectedSource = "CAPTURE_HISTORY";
    ocrMismatch = true;
    await db.exec('DELETE FROM "AucoWebhookInbox"');
    const technical = record.digest("finser.auco.capture-block.v1:" + first.faceHash + ":1");
    const manual = record.digest("finser.auco.manual-face.v1:" + first.faceHash);
    await db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview","receivedAt") VALUES
      ($1,'veriface',$3,'BLOCKED',true,true,now()-interval '2 seconds'),
      ($2,'veriface',$3,'VALIDATED',true,true,now()-interval '1 second')`, [technical, manual, first.faceHash]);
    const offer = await inspect();
    assert.equal(offer.available, true);
    assert.equal((await restart(offer.proof)).state, "FACE_PENDING");
    assert.equal(calls.length, 1);
    const pending = await processRow();
    const prior = record.openReceipt(pending);
    assert.equal(prior.faceRestart.ocrManualKey, manual);
    const approvedAt = Date.now();
    const approvedKey = await addCleanApproval(pending, approvedAt);
    const incomplete = await evidence.writeReceipt(prisma, pending, "REVIEW", prior);
    expectedIncomplete = { ...prior, approvedNoticeAt: approvedAt };
    providerCode = "D".repeat(16);
    calls.length = 0;
    return { first, incomplete, prior, approvedKey, technical, manual };
  }

  await t.test("agotadas dos reservas, una captura aprobada incompleta conserva el expediente y no ofrece un tercer proceso", async () => {
    const { incomplete, prior, approvedKey, technical, manual } = await setupAdditionalCapture();
    const originalDraft = await draftRow();
    const history = await db.query('SELECT * FROM "AucoFactoryAudit" ORDER BY revision');
    assert.equal(history.rows.filter(row => row.state === "FACE_RESERVED").length, 2);
    const assertExhausted = async () => {
      const offer = await inspect();
      assert.equal(offer.available, false);
      assert.equal(offer.reason, evidence.aucoFaceLimitMessage);
      assert.equal(offer.proof, undefined);
      assert.equal(calls.length, 0);
      assert.deepEqual(await processRow(), incomplete);
      assert.deepEqual(await draftRow(), originalDraft);
      assert.deepEqual((await db.query('SELECT * FROM "AucoFactoryAudit" ORDER BY revision')).rows, history.rows);
      assert.deepEqual(record.openReceipt(incomplete), prior);
    };
    await assertExhausted();
    clockOffset = 25 * 60 * 60 * 1000;
    recomputeTerms(1);
    await assertExhausted();
    const forgedProof = String(Date.now() + 60_000) + "." + "a".repeat(64);
    await assert.rejects(restart(forgedProof), /solicitud cambió/);
    await assert.rejects(restartAlternate(forgedProof), /solicitud cambió/);
    const notices = await db.query('SELECT "eventKey" FROM "AucoWebhookInbox" ORDER BY "receivedAt"');
    assert.deepEqual(notices.rows.map(row => row.eventKey), [technical, manual, approvedKey]);
    await assertExhausted();
  });

  await t.test("la reserva vuelve a comprobar el límite después de una oferta anterior", async () => {
    const before = await setup();
    const offer = await inspect();
    assert.equal(offer.available, true);
    duringAuthorization = () => db.query(
      'INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)',
      [id, before.revision + 1, "FACE_RESERVED"]);
    await assert.rejects(restart(offer.proof), /solicitud cambió/);
    assert.equal(calls.length, 0);
    assert.deepEqual(await processRow(), before);
    assert.equal((await inspect()).reason, evidence.aucoFaceLimitMessage);
  });

  await t.test("la recaptura ordinaria rechaza una fecha distinta y no cambia la venta", async () => {
    const ordinary = await setup();
    const offer = await inspect();
    await assert.rejects(restartWithDate(offer.proof, prepared.snapshot.fechaPrimerPago), /solicitud cambió/);
    const next = recomputeTerms(1);
    await assert.rejects(restartWithDate(offer.proof, next), /solicitud cambió/);
    assert.equal((await inspect()).available, false);
    assert.equal(calls.length, 0);
    assert.deepEqual(await processRow(), ordinary);
  });

  // Restore a synthetic third invitation created before the new limit. This
  // exercises the historical evidence paths without dispatching a new process.
  async function setupHistoricalAdditionalCapture(withNewDate = false) {
    const { incomplete, prior, approvedKey } = await setupAdditionalCapture();
    const at = Date.now();
    const nextDate = withNewDate ? recomputeTerms(1) : undefined;
    let change;
    if (nextDate) {
      const originalDraft = await draftRow();
      await db.query('UPDATE "CreditoBorrador" SET payload=$1 WHERE id=$2',
        [{ ...originalDraft.payload, fechaPrimerPago: nextDate }, id]);
      change = { previous: prior.snapshot.fechaPrimerPago, next: nextDate,
        priorChecksum: prior.snapshot.financialTermsSeal.checksum,
        newChecksum: currentPrepared.snapshot.financialTermsSeal.checksum };
    }
    const captured = {
      actorId: prior.actorId, channel: "whatsapp", startedAt: at, contactAuthorizedAt: at,
      fingerprint: record.fingerprint(await draftRow()),
      snapshot: nextDate ? currentPrepared.snapshot : prior.snapshot,
      phone: prior.phone, email: prior.email, fullName: prior.fullName, documentNumber: prior.documentNumber,
      destination: { ...prior.destination, reference: crypto.randomUUID() },
      faceRestart: { ...prior.faceRestart, additionalCapture: {
        actorId: actor, at, previousFaceHash: incomplete.faceHash, previousReference: prior.destination.reference,
        previousRevision: incomplete.revision, previousSealed: incomplete.sealed, approvedEventKey: approvedKey,
        ...(change ? { firstPaymentChange: change } : {}),
      } },
    };
    const revision = incomplete.revision + 1;
    const sealed = record.sealReceipt({ ...incomplete, state: "FACE_RESERVED", revision }, captured);
    await db.query('UPDATE "AucoFactoryProcess" SET state=$1, revision=$2, sealed=$3, "faceHash"=NULL WHERE "draftId"=$4',
      ["FACE_RESERVED", revision, sealed, id]);
    await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)', [id, revision, "FACE_RESERVED"]);
    const pending = await evidence.writeReceipt(prisma, await processRow(), "FACE_PENDING", { ...captured, face: "D".repeat(16) });
    assert.equal(calls.length, 0);
    return { incomplete, pending, nextDate };
  }

  await t.test("la decisión manual del nuevo intento exige ambas capturas anteriores sin alertas nuevas", async () => {
    const hooks = await load("auco/production-webhook");
    const { resumeManualFace } = compile("manual-face", {
      "server-only": {}, "node:util": await import("node:util"), "@/lib/prisma": { default: prisma },
      "@/lib/credit-amortization-contract": contract,
      "./record": record, "./evidence": evidence, "./production-webhook": hooks,
    });
    for (const [withAlert, withNewDate] of [[false, false], [true, false], [false, true]]) {
      const { incomplete, pending: row, nextDate: next } = await setupHistoricalAdditionalCapture(withNewDate);
      const value = record.openReceipt(row);
      const key = hooks.manualFaceKey(row.faceHash);
      await db.query(`INSERT INTO "AucoWebhookInbox"
        ("eventKey","kind","processHash","status","finished","needsReview")
        VALUES ($1,'veriface',$2,'VALIDATED',true,true)`, [key, row.faceHash]);
      const decision = { digest: record.digest("validación manual de la tercera captura"),
        firstAttemptAt: value.contactAuthorizedAt, lastAttemptAt: value.contactAuthorizedAt };
      const verifiedDraft = { ...currentPrepared, fingerprint: record.fingerprint(await draftRow()) };
      const result = await resumeManualFace(row, value, verifiedDraft, {
        inspectManualFace: async input => {
          assert.equal(input.code, value.face);
          assert.equal(input.reference, value.destination.reference);
          assert.equal(input.phone, value.destination.phone);
          return decision;
        },
      }, async () => { if (withAlert) await addHistoricalInvalidation(incomplete.faceHash); }, key);
      const [notice] = (await db.query('SELECT "needsReview" FROM "AucoWebhookInbox" WHERE "eventKey"=$1', [key])).rows;
      if (withAlert) {
        assert.equal(result, null);
        assert.deepEqual(await processRow(), row);
        assert.equal(notice.needsReview, true);
      } else {
        assert.equal(result.row.state, "FACE_APPROVED");
        assert.equal(result.receipt.manualFace.eventKey, key);
        assert.equal(result.receipt.manualFace.digest, decision.digest);
        assert.deepEqual(result.receipt.faceRestart, value.faceRestart);
        assert.equal(notice.needsReview, false);
        if (next) {
          assert.equal(verifiedDraft.snapshot.fechaPrimerPago, next);
          const { transition } = await load("auco/flow");
          const pdf = Buffer.from("%PDF-TEST-" + next);
          let uploads = 0;
          const advanced = await transition({ ...result, action: "refresh", actorId: actor,
            draft: { ...verifiedDraft, render: async () => ({
              bytes: pdf, sha256: record.digest(pdf), fileName: "folio-de-prueba.pdf",
              folio: verifiedDraft.snapshot.aucoFolio, position: [],
            }) },
          }, {
            api: { inspectManualFace: async () => decision, uploadDocument: async input => {
              uploads++;
              assert.deepEqual(input.pdf, pdf);
              assert.equal(input.phone, value.destination.phone);
              return { code: "E".repeat(10), signerId: "11" };
            } },
            whatsapp: true, authorize: async () => {},
            save: (target, state, data) => evidence.writeReceipt(prisma, target, state, data),
            alerted: target => evidence.hasAlerts(prisma, target, value.faceRestart),
            verify: async () => assert.fail("El cliente todavía no ha firmado"),
          });
          assert.equal(advanced.state, "SIGN_PENDING");
          assert.equal(uploads, 1);
          assert.equal(record.openReceipt(await processRow()).snapshot.fechaPrimerPago, next);
        }
      }
      assert.equal(calls.length, 0);
    }
  });

  for (const byEmail of [false,true]) await t.test("la revisión del portal reserva un solo folio por " + (byEmail ? "correo" : "WhatsApp"), async () => {
    const { incomplete, pending } = await setupHistoricalAdditionalCapture();
    const captured = record.openReceipt(pending);
    if (byEmail) captured.signatureDelivery = {
      channel: "email", actorId: captured.actorId, authorizedAt: captured.contactAuthorizedAt,
      sourceRevision: 0, email: captured.email, registeredPhone: captured.phone,
      proof: record.emailSignatureOfferProof({ ...pending, revision: 0 },captured.phone,captured.email),
    };
    const at = Date.now();
    const eventKey = await addCleanApproval(pending, at);
    const held = await evidence.writeReceipt(prisma, pending, "REVIEW", captured);
    const providerProof = { digest: record.digest("prueba del portal"), firstAttemptAt: captured.contactAuthorizedAt,
      lastAttemptAt: Math.max(captured.contactAuthorizedAt + 1, at) };
    let evidenceNow = providerProof;
    let alertBeforeApproval = false;
    let sends = 0;
    const pdf = Buffer.from("%PDF-TEST");
    const { transition } = await load("auco/flow");
    const api = {
      inspectPortalApprovedFace: async (input, contactAt, noticeAt) => {
        assert.equal(input.code, captured.face);
        assert.equal(input.reference, captured.destination.reference);
        assert.equal(input.phone, captured.destination.phone);
        assert.equal(contactAt, captured.contactAuthorizedAt);
        assert.equal(noticeAt, at);
        return evidenceNow;
      },
      uploadDocument: async input => {
        assert.equal((await processRow()).state, "SIGN_RESERVED");
        assert.equal(input.phone, captured.destination.phone);
        assert.equal(input.signatureChannel, byEmail ? "email" : undefined);
        assert.deepEqual(input.pdf, pdf);
        sends++;
        return { code: "E".repeat(10), signerId: "11" };
      },
    };
    const portal = compile("portal-evidence", {
      "server-only": {}, "node:crypto": crypto, "node:util": await import("node:util"),
      "@/lib/prisma": { default: prisma }, "@/lib/credit-amortization-contract": contract,
      "@/lib/credit-approval-errors": errors,
      "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
        if (locked) return null;
        locked = true;
        return { release: async () => { locked = false; } };
      } },
      "./client": { createAucoCreditClient: () => api },
      "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
      "./draft": { prepare: async () => ({ ...currentPrepared, fingerprint: record.fingerprint(await draftRow()) }) },
      "./evidence": evidence, "./record": record,
      "./server": { confirmOrganization: async () => {
        if (alertBeforeApproval) await addHistoricalInvalidation(incomplete.faceHash);
      }, recheckAucoReview: async (draftId, reviewer) => {
        assert.equal(draftId, id);
        assert.equal(reviewer, actor);
        const row = await processRow();
        const approved = record.openReceipt(row);
        assert.equal(row.state, "FACE_APPROVED");
        assert.equal(approved.portalFace.actorId, actor);
        assert.equal(approved.portalFace.eventKey, eventKey);
        assert.equal(approved.portalFace.sourceRevision, held.revision);
        assert.equal(approved.portalFace.approvedNoticeAt, at);
        assert.deepEqual(approved.faceRestart, captured.faceRestart);
        assert.equal(await evidence.hasPortalFaceNotice(prisma,row,approved.portalFace),true);
        return transition({ row, receipt: approved, actorId: actor, action: "refresh",
          draft: { ...currentPrepared, fingerprint: record.fingerprint(await draftRow()), render: async () => ({
            bytes: pdf, sha256: record.digest(pdf), fileName: "folio.pdf", folio: currentPrepared.snapshot.aucoFolio, position: [],
          }) } }, {
          api, whatsapp: true, authorize: async () => {},
          save: (item, state, data) => evidence.writeReceipt(prisma,item,state,data),
          alerted: item => evidence.hasAlerts(prisma,item,approved.faceRestart),
          verify: async () => assert.fail("Todavía no existe firma"),
        });
      } },
    }, { process, Error, Date });
    const offer = await portal.inspectAucoPortalEvidence(id,actor);
    assert.equal(offer.available,true);
    assert.equal(offer.suffix, captured.destination.phone.slice(-4));
    assert.equal(offer.signatureChannel, byEmail ? "email" : undefined);
    assert.equal(JSON.stringify(offer).includes(captured.email),false);
    await assert.rejects(portal.confirmAucoPortalEvidence(id,actor,offer.proof,oldFace), /código o la evidencia/);
    await assert.rejects(portal.confirmAucoPortalEvidence(id,actor+1,offer.proof,captured.face), /código o la evidencia/);
    evidenceNow={ ...providerProof,digest:record.digest("cambio posterior") };
    await assert.rejects(portal.confirmAucoPortalEvidence(id,actor,offer.proof,captured.face), /código o la evidencia/);
    evidenceNow=providerProof;
    alertBeforeApproval=true;
    await assert.rejects(portal.confirmAucoPortalEvidence(id,actor,offer.proof,captured.face), /código o la evidencia/);
    assert.equal((await processRow()).state,"REVIEW");
    assert.equal(sends,0);
    await db.query(`DELETE FROM "AucoWebhookInbox" WHERE status='INVALIDATED' AND "processHash"=$1`,[incomplete.faceHash]);
    alertBeforeApproval=false;
    const fresh=await portal.inspectAucoPortalEvidence(id,actor);
    const result=await portal.confirmAucoPortalEvidence(id,actor,fresh.proof,captured.face);
    assert.equal(result.state,"SIGN_PENDING");
    assert.equal(sends,1);
    await assert.rejects(portal.confirmAucoPortalEvidence(id,actor,fresh.proof,captured.face));
    assert.equal(sends,1);
    assert.equal((await portal.inspectAucoPortalEvidence(id,actor)).available,false);
  });

  await t.test("la invitación sin capturas y la vencida admiten un único envío con la misma solicitud", async () => {
    for (const phase of ["FACE_PENDING", "BLOCKED"]) {
      await setup({}, phase);
      const view = await inspect();
      assert.equal(view.available, true);
      assert.match(view.reason, /capturas/);
      const sent = phase === "FACE_PENDING"
        ? await service.restartAucoFace(id, actor, view.proof, undefined, undefined, true, replacementReason)
        : await restart(view.proof);
      assert.equal(sent.state, "FACE_PENDING");
      const again = await inspect();
      assert.equal(again.available, false);
      assert.equal(again.reason,evidence.aucoFaceLimitMessage);
      await assert.rejects(restart(view.proof));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].phone, receipt.phone);
    }
  });

  await t.test("la captura iniciada con error técnico se reemplaza una vez sin cambiar la venta y sin heredar una aprobación", async () => {
    const prior = await setup({}, "FACE_PENDING");
    const send = (proof, reason = replacementReason) => service.restartAucoFace(id, actor, proof, alternatePhone, undefined, true, reason);
    for (const kind of ["UNKNOWN", "IN_PROGRESS", "INVALIDATED", "COMPLETED", "MISMATCH"]) {
      invitation = { kind };
      const status = await inspect();
      assert.equal(status.available, false);
      assert.equal(status.proof, undefined);
      if (kind === "IN_PROGRESS") assert.match(status.reason, /mensaje original/);
    }
    invitation = { kind: "TECHNICAL", digest: record.digest("intento interrumpido") };
    const view = await inspect();
    assert.equal(view.review, "REPLACEMENT");
    assert.equal(view.allowAlternatePhone, true);
    assert.match(view.reason, /mensaje original/);
    assert.equal(JSON.stringify(view).includes(invitation.digest), false);
    await assert.rejects(send(view.proof, "corto"));
    await assert.rejects(restartAlternate(view.proof));
    const initial = invitation;
    invitation = { kind: "COMPLETED" };
    await assert.rejects(send(view.proof));
    invitation = { kind: "TECHNICAL", digest: record.digest("otra captura") };
    await assert.rejects(send(view.proof));
    assert.equal(calls.length, 0);
    invitation = initial;
    expectedPhone = "+57" + alternatePhone;
    const results = await Promise.allSettled([send(view.proof), send(view.proof)]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const after = await processRow();
    const replacement = record.openReceipt(after);
    assert.equal(after.state, "FACE_PENDING");
    assert.equal(replacement.faceRestart.previousSealed, prior.sealed);
    assert.equal(replacement.faceRestart.previousFaceHash, prior.faceHash);
    assert.equal(replacement.faceRestart.actorId, actor);
    assert.equal(replacement.faceRestart.invitation.reason, replacementReason);
    assert.equal(replacement.faceRestart.invitation.kind, "TECHNICAL");
    assert.equal(replacement.destination.phone, expectedPhone);
    assert.equal(replacement.phone, receipt.phone);
    assert.equal(replacement.identityAt, undefined);
    assert.notEqual(replacement.destination.reference, prior.processUuid);
    assert.equal(await evidence.hasAlerts(prisma, after, replacement.faceRestart), false);
    await addHistoricalInvalidation(prior.faceHash);
    assert.equal(await evidence.hasAlerts(prisma, after, replacement.faceRestart), true);
    assert.equal((await inspect()).reason, evidence.aucoFaceLimitMessage);
    assert.equal(calls.length, 1);
  });

  await t.test("si AUCO cambia durante la reserva se conserva la reserva y no se repite el envío", async () => {
    await setup({}, "FACE_PENDING");
    const offer = await inspect();
    duringAuthorization = () => { invitation = {kind: "COMPLETED"}; };
    await assert.rejects(service.restartAucoFace(id, actor, offer.proof, undefined, undefined, true, replacementReason),
      error => error.code === "AUCO_FACE_RESTART_UNCERTAIN");
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal((await inspect()).reason, evidence.aucoFaceLimitMessage);
    assert.equal(calls.length, 0);
  });

  await t.test("solo admite eventos técnicos conocidos y comprueba las alertas al reservar", async () => {
    for (const finished of [true, false]) {
      await setup({}, "BLOCKED");
      expectedSource = "CAPTURE_BLOCK";
      await block(finished);
      const view = await inspect();
      assert.equal(view.available, true);
      assert.match(view.reason, /errores de captura/);
      assert.equal((await restart(view.proof)).state, "FACE_PENDING");
      assert.equal(calls.length, 1);
    }
    await setup({}, "BLOCKED");
    await block(true, record.digest("histórico ambiguo"));
    assert.equal((await inspect()).available, false);
    await block(true);
    assert.equal((await inspect()).available, false);
    await setup();
    await block(true);
    assert.equal((await inspect()).available, false, "Un bloqueo y una aprobación no habilitan el reinicio");
    for (const phase of ["BLOCKED", "FACE_PENDING"]) {
      await setup({}, phase);
      if (phase === "BLOCKED") {
        expectedSource = "CAPTURE_BLOCK";
        await block(true);
      }
      const view = await inspect();
      alertBeforeReservation = true;
      await assert.rejects(phase === "FACE_PENDING"
        ? service.restartAucoFace(id, actor, view.proof, undefined, undefined, true, replacementReason)
        : restart(view.proof), /solicitud cambió/);
      assert.equal(calls.length, 0);
      assert.equal((await processRow()).state, phase);
    }
  });

  await t.test("un bloqueo técnico final permite elegir entre el WhatsApp actual y uno del mismo cliente", async () => {
    const destination = compile("analyst-destination", {
      "server-only": {}, "node:crypto": crypto, "@/lib/prisma": { default: prisma },
      "@/lib/firmaseguro-storage": {}, "./record": record, "./evidence": evidence,
      "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
      "./draft": {}, "./server": {}, "./client": {},
    }, { process, Error });
    async function checkPreviousCapture(before, eventKey) {
      const after = await processRow();
      const { faceRestart } = record.openReceipt(after);
      assert.equal(faceRestart.technicalBlockKey, eventKey);
      assert.equal(faceRestart.previousSealed, before.sealed);
      assert.equal(faceRestart.previousFaceHash, before.faceHash);
      const contact = await destination.analystDestination(id, actor);
      assert.equal(contact.canSend, false);
      assert.equal(contact.proof, "");
      assert.equal(await evidence.hasAlerts(prisma, after, faceRestart), false);
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
        VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`, [record.digest("invalidación del proceso anterior"), before.faceHash]);
      assert.equal(await evidence.hasAlerts(prisma, after, faceRestart), true);
    }
    for (const phase of ["BLOCKED", "REVIEW"]) {
      const before = await setup({}, phase);
      if (phase === "REVIEW") await db.exec('DELETE FROM "AucoWebhookInbox"');
      expectedSource = "CAPTURE_BLOCK";
      const eventKey = await block();
      const view = await inspect();
      assert.equal(view.available, true);
      assert.equal(view.allowAlternatePhone, true);
      assert.equal(view.suffix, receipt.phone.slice(-4));
      assert.equal(finalBlockChecks, 1);
      assert.equal(calls.length, 0);

      if (phase === "BLOCKED") {
        assert.equal((await restart(view.proof)).state, "FACE_PENDING");
        assert.equal(calls.length, 1);
        assert.equal(calls[0].phone, receipt.phone);
        await assert.rejects(restartAlternate(view.proof));
        assert.equal(calls.length, 1);
        await checkPreviousCapture(before, eventKey);
        continue;
      }

      expectedPhone = "+57" + alternatePhone;
      await assert.rejects(restartAlternate(view.proof, { actor: actor + 1 }));
      await assert.rejects(restartAlternate(view.proof, { phone: receipt.phone.slice(3) }));
      await assert.rejects(restartAlternate(view.proof, { phone: expectedPhone }));
      assert.equal(calls.length, 0);

      const attempts = await Promise.allSettled([restartAlternate(view.proof), restartAlternate(view.proof)]);
      assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].phone, expectedPhone);

      const after = await processRow();
      const saved = record.openReceipt(after);
      assert.equal(after.state, "FACE_PENDING");
      assert.equal(after.processUuid, before.processUuid);
      assert.equal(after.faceHash, record.digest("veriface:" + newFace));
      assert.equal(after.docHash, null);
      assert.equal(saved.phone, receipt.phone);
      assert.equal(saved.documentNumber, receipt.documentNumber);
      assert.deepEqual(saved.snapshot, receipt.snapshot);
      assert.equal(saved.fingerprint, receipt.fingerprint);
      assert.equal(saved.identityAt, undefined);
      assert.equal(saved.signature, undefined);
      assert.equal(saved.destination.phone, expectedPhone);
      assert.equal(saved.destination.reference, calls[0].reference);
      assert.equal(saved.destination.changes.length, 1);
      assert.equal(saved.destination.changes[0].analystId, actor);
      assert.equal(saved.destination.changes[0].previousPhone, receipt.phone);
      assert.equal(saved.destination.changes[0].previousReference, before.processUuid);
      assert.equal(saved.destination.changes[0].previousFaceHash, before.faceHash);
      const [unchanged] = (await db.query('SELECT payload FROM "CreditoBorrador"')).rows;
      assert.deepEqual(unchanged.payload, draft.payload);
      assert.equal((await db.query('SELECT COUNT(*)::int AS total FROM "CreditoBorrador"')).rows[0].total, 1);
      assert.equal((await inspect()).available, false);
      await assert.rejects(restart(view.proof));
      assert.equal(calls.length, 1);

      await checkPreviousCapture(before, eventKey);
    }
  });

  await t.test("impide redirigir con un aviso provisional, un cambio posterior o un envío de resultado incierto", async () => {
    await setup({}, "BLOCKED");
    expectedSource = "CAPTURE_BLOCK";
    await block(false);
    let view = await inspect();
    assert.equal(view.available, true);
    assert.notEqual(view.allowAlternatePhone, true);
    await assert.rejects(restartAlternate(view.proof));
    assert.equal(calls.length, 0);

    for (const failure of ["proveedor", "aviso", "envío"]) {
      const before = await setup({}, "BLOCKED");
      expectedSource = "CAPTURE_BLOCK";
      expectedPhone = "+57" + alternatePhone;
      await block();
      view = await inspect();
      assert.equal(view.allowAlternatePhone, true);
      if (failure === "proveedor") finalProviderReady = false;
      if (failure === "aviso") alertBeforeReservation = true;
      if (failure === "envío") providerFailure = true;

      await assert.rejects(restartAlternate(view.proof));
      const after = await processRow();
      if (failure === "envío") {
        assert.equal(calls.length, 1);
        assert.equal(after.faceHash, null);
        assert.equal((await inspect()).available, false);
        await assert.rejects(restartAlternate(view.proof));
        assert.equal(calls.length, 1);
      } else {
        assert.equal(calls.length, 0);
        assert.equal(after.revision, before.revision);
        assert.equal(after.faceHash, before.faceHash);
      }
      assert.equal(after.docHash, null);
    }
  });

  await t.test("mantiene condiciones financieras, historial e invalida reservas repetidas", async () => {
    const old = await setup();
    const view = await inspect();
    assert.equal(view.available, true);
    assert.equal(view.suffix, receipt.phone.slice(-4));
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(calls.length, 0);
    await assert.rejects(restart(view.proof, actor + 1));
    const results = await Promise.allSettled([restart(view.proof), restart(view.proof)]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(calls.length, 1);
    const current = await processRow();
    assert.equal(current.state, "FACE_PENDING");
    assert.equal(current.processUuid, old.processUuid);
    assert.equal(current.faceHash, record.digest("veriface:" + newFace));
    assert.equal(current.docHash, null);
    const actual = record.openReceipt(current);
    assert.deepEqual(actual.snapshot, receipt.snapshot);
    assert.equal(actual.fingerprint, receipt.fingerprint);
    assert.equal(actual.identityAt, undefined);
    assert.equal(actual.signature, undefined);
    assert.equal(actual.faceRestart.actorId, actor);
    assert.equal(actual.faceRestart.previousRevision, old.revision);
    assert.equal(actual.faceRestart.previousReference, old.processUuid);
    assert.equal(actual.faceRestart.previousFaceHash, old.faceHash);
    assert.equal(actual.faceRestart.previousSealed, old.sealed);
    const audit = await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision');
    assert.deepEqual(audit.rows.map(row => row.state), ["FACE_RESERVED", "FACE_PENDING", "REVIEW", "FACE_RESERVED", "FACE_PENDING"]);
    assert.equal((await db.query('SELECT COUNT(*)::int AS total FROM "CreditoBorrador"')).rows[0].total, 1);
    await assert.rejects(restart(view.proof));
    assert.equal(calls.length, 1);
  });

  await t.test("un bloqueo técnico con decisión manual admite otra captura, sin mover datos ni habilitar firma", async () => {
    const add = (p, status, eventKey, finished = true) => db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview") VALUES ($1,'veriface',$2,$3,$4,true)`,
    [eventKey, p.faceHash, status, finished]);
    for (const history of ["without-notices","manual-notice", "capture-then-legacy-manual"]) {
      const p = await setup({}, history === "capture-then-legacy-manual" ? "REVIEW" : "BLOCKED");
      if (history === "capture-then-legacy-manual") await db.query('DELETE FROM "AucoWebhookInbox"');
      const legacy = record.digest(JSON.stringify(["auco-v1","veriface",p.faceHash,"VALIDATED",true,"",true]));
      if (history === "without-notices") historyFallback = true;
      if (history === "manual-notice") {
        expectedSource = "CAPTURE_HISTORY";
        await add(p,"VALIDATED",record.digest("finser.auco.manual-face.v1:"+p.faceHash));
      }
      if (history === "capture-then-legacy-manual") {
        expectedSource = "CAPTURE_HISTORY";
        await add(p,"BLOCKED",record.digest("finser.auco.capture-block.v1:"+p.faceHash+":1"));
        await add(p,"VALIDATED",legacy);
      }
      const view = await inspect();
      assert.equal(view.available,true);
      assert.match(view.reason,/fallaron las fotos/);
      assert.equal(sources.at(-1),"CAPTURE_HISTORY");
      assert.equal((await restart(view.proof)).state,"FACE_PENDING");
      const after = await processRow();
      assert.equal(after.docHash,null);
      assert.equal(record.openReceipt(after).identityAt,undefined);
      assert.equal(record.openReceipt(after).faceRestart.previousSealed,p.sealed);
      assert.equal(calls.length,1);
    }
    for (const anomaly of ["INVALIDATED","APPROVED","BLOCKED","VALIDATED"]) {
      const p = await setup({}, "BLOCKED");
      expectedSource = "CAPTURE_HISTORY";
      await add(p,"BLOCKED",record.digest("finser.auco.capture-block.v1:"+p.faceHash+":1"));
      await add(p,"VALIDATED",record.digest("finser.auco.manual-face.v1:"+p.faceHash));
      const view = await inspect();
      await add(p,anomaly,record.digest("aviso no técnico "+anomaly));
      assert.equal((await inspect()).available,false);
      await assert.rejects(restart(view.proof));
      assert.equal(calls.length,0);
    }
  });

  await t.test("una lectura intermedia distinta solo permite una captura nueva tras bloqueo técnico y validación manual", async () => {
    const before = await setup();
    expectedSource = "CAPTURE_HISTORY";
    ocrMismatch = true;
    await db.exec('DELETE FROM "AucoWebhookInbox"');
    assert.equal((await inspect()).available, false, "REVIEW sin avisos no acredita el bloqueo ni la revisión manual");
    const capture = record.digest("finser.auco.capture-block.v1:" + before.faceHash + ":1");
    const manual = record.digest(JSON.stringify(["auco-v1", "veriface", before.faceHash, "VALIDATED", true, "", true]));
    const addNotices = (manualKey = manual, secondsBefore = 1, finished = true) => db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview","receivedAt") VALUES
      ($1,'veriface',$3,'BLOCKED',$5,true,now()-$4::int*interval '1 second'),
      ($2,'veriface',$3,'VALIDATED',true,true,now())`, [
      finished ? capture : record.digest("finser.auco.capture-block.v1:" + before.faceHash + ":0"),
      manualKey, before.faceHash, secondsBefore, finished,
    ]);
    for (const [secondsBefore, finished] of [[-1, true], [0, true], [1, false]]) {
      await addNotices(manual, secondsBefore, finished);
      assert.equal((await inspect()).available, false, "El bloqueo técnico final debe preceder a la revisión manual");
      await db.exec('DELETE FROM "AucoWebhookInbox"');
    }
    await addNotices(record.digest("finser.auco.manual-face.v1:" + before.faceHash));
    assert.equal((await inspect()).available, true);
    await db.exec(`DELETE FROM "AucoWebhookInbox" WHERE status='BLOCKED'`);
    assert.equal((await inspect()).available, false, "Un aviso manual aislado no basta");
    await db.exec('DELETE FROM "AucoWebhookInbox"');
    await addNotices();
    sources.length = 0;
    const view = await inspect();
    assert.equal(view.available, true);
    assert.equal(view.suffix, receipt.phone.slice(-4));
    assert.deepEqual(sources, ["CAPTURE_HISTORY", "OCR_RECAPTURE"]);
    providerReady = false;
    await assert.rejects(restart(view.proof), /solicitud cambió/);
    providerReady = true;
    ocrMismatch = false;
    await assert.rejects(restart(view.proof), /solicitud cambió/, "La autorización no vale para otro tipo de recuperación");
    ocrMismatch = true;
    removeNoticesBeforeReservation = true;
    await assert.rejects(restart(view.proof), /solicitud cambió/);
    assert.equal((await processRow()).revision, before.revision);
    assert.equal(calls.length, 0);

    removeNoticesBeforeReservation = false;
    await addNotices();
    const { proof } = await inspect();
    assert.equal((await restart(proof)).state, "FACE_PENDING");
    await assert.rejects(restart(proof));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].phone, receipt.phone);
    const after = await processRow();
    assert.equal(after.docHash, null);
    assert.equal(after.faceHash, record.digest("veriface:" + newFace));
    const saved = record.openReceipt(after);
    assert.equal(saved.faceRestart.previousSealed, before.sealed);
    assert.equal(saved.faceRestart.previousFaceHash, before.faceHash);
    assert.equal(saved.identityAt, undefined);
    assert.equal(saved.signature, undefined);
    assert.equal(saved.manualFace, undefined);
    assert.deepEqual(saved.snapshot, receipt.snapshot);
    const notices = await db.query(`SELECT "eventKey" FROM "AucoWebhookInbox"
      WHERE "processHash"=$1 AND "needsReview" ORDER BY "receivedAt"`, [before.faceHash]);
    assert.deepEqual(notices.rows.map(row => row.eventKey), [capture, manual]);
    assert.equal(saved.faceRestart.ocrManualKey, manual);
    const destination = compile("analyst-destination", {
      "server-only": {}, "node:crypto": crypto, "@/lib/prisma": { default: prisma },
      "@/lib/firmaseguro-storage": {}, "./record": record, "./evidence": evidence,
      "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
      "./draft": {}, "./server": {}, "./client": {},
    }, { process, Error });
    const contact = await destination.analystDestination(id, actor);
    assert.equal(contact.canSend, false, "La segunda invitación no se puede cambiar de WhatsApp");
    assert.equal(contact.proof, "");
    assert.equal(await evidence.hasAlerts(prisma, after, saved.faceRestart), false);
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`, [record.digest("late invalidation"), before.faceHash]);
    assert.equal(await evidence.hasAlerts(prisma, after, saved.faceRestart), true);
  });

  await t.test("una cédula distinta se explica al analista y bloquea el envío", async () => {
    const before = await setup({}, "BLOCKED");
    const view = await inspect();
    ocrMismatch = true;
    const blocked = await inspect();
    assert.equal(blocked.available,false);
    assert.match(blocked.reason,/número de cédula distinto/);
    await assert.rejects(restart(view.proof));
    assert.equal((await processRow()).revision,before.revision);
    assert.equal(calls.length,0);
  });

  await t.test("no se envía con firma previa, alertas, cambio de identidad o vencimiento", async () => {
    for (const change of [
      { identityAt: Date.now() }, { signature: { code: "D".repeat(10) } },
      { fingerprint: "distinto" }, { startedAt: Date.now() - 86401000 },
    ]) {
      await setup(change);
      assert.equal((await inspect()).available, false);
      assert.equal(calls.length, 0);
    }
    for (const sql of [
      'UPDATE "AucoWebhookInbox" SET "needsReview"=true',
      'UPDATE "CreditoBorrador" SET "currentStep"=3',
      'UPDATE "CreditoBorrador" SET "expiresAt"=now()-interval \'1 minute\'',
      'UPDATE "AucoFactoryAudit" SET state=\'SIGN_RESERVED\' WHERE revision=1',
    ]) {
      await setup();
      const { proof } = await inspect();
      await db.exec(sql);
      await assert.rejects(restart(proof));
      assert.equal(calls.length, 0);
    }
    await setup();
    const { proof } = await inspect();
    providerReady = false;
    await assert.rejects(restart(proof));
    providerReady = true;
    closeBeforeReservation = true;
    await assert.rejects(restart(proof));
    assert.equal(calls.length, 0);
    assert.equal((await processRow()).state, "REVIEW");
  });

  await t.test("una respuesta ambigua o un código reutilizado impiden cualquier segundo envío", async () => {
    for (const ambiguous of [true, false]) {
      await setup();
      const { proof } = await inspect();
      providerFailure = ambiguous;
      if (!ambiguous) providerCode = oldFace;
      await assert.rejects(restart(proof));
      assert.equal(calls.length, 1);
      const after = await processRow();
      assert.equal(after.faceHash, null);
      assert.equal(after.docHash, null);
      assert.equal((await inspect()).available, false);
      await assert.rejects(restart(proof));
      assert.equal(calls.length, 1);
    }
  });
});
