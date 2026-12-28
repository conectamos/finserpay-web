import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function compile(name) {
  return ts.transpileModule(readFileSync(new URL(`../lib/auco/${name}.ts`, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const keys = { puk: "puk_" + "q".repeat(32), prk: "prk_" + "p".repeat(32), creator: "owner@demo.local" };
const person = { reference: "12345678-aaaa-42cd-b001-123456789abc", documentNumber: "123456789",
  name: "ANA MARIA PEREZ LOPEZ", code: "F".repeat(16), channel: "whatsapp", phone: "+573000000000" };
const reading = { givenNames: "ANA MARIA", surname: "PEREZ LOPEZ", name: person.name,
  fullName: "PEREZ LOPEZ ANA MARIA", documentNumber: "123.456.789" };
const captureErrors = [
  { key: "ID_FRONT", error: "error_identification_not_document" },
  { key: "ID_BACK", error: "error_identification_not_document" },
  { key: "FACE", error: "error_not_similarity" },
];

function fixture() {
  const contactAt = Date.now() - 180_000, blockAt = contactAt + 10_000, noticeAt = contactAt + 100_000;
  const attempts = Array.from({ length: 3 }, (_, index) => ({
    successful: false, date: contactAt + 1000 * (index + 1), similarity: [54, 13, 67][index],
    identificationCardData: reading, identificationCardFront: `https://evidence.invalid/a${index}/front?token`,
    identificationCardBack: `https://evidence.invalid/a${index}/back?token`, photo: `https://evidence.invalid/a${index}/selfie?token`,
    errorMessages: captureErrors,
  }));
  const original = { country: "CO", platform: "whatsapp", identificationType: "CC", identificationNumber: person.documentNumber,
    code: person.code, email: keys.creator, name: person.name, phone: person.phone, custom: { reference: person.reference },
    status: "INVALIDATED", finish: true, hash: "synthetic-final-hash", createdAt: contactAt,
    ocrData: reading, attempts };
  let response = original;
  const config = {}, retries = {}, exports = {}, calls = [];
  const process = { env: { NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
    AUCO_PRODUCTION_ENABLED: "true", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true", AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook" }, versions: { node: "test" } };
  runInNewContext(compile("config"), { exports: config, process });
  runInNewContext(compile("face-retry"), { exports: retries, URL, require(name) { assert.equal(name, "node:crypto"); return crypto; } });
  runInNewContext(compile("client"), { exports, process, URL, Uint8Array, AbortSignal, TextDecoder,
    require(name) {
      if (name === "node:crypto") return crypto;
      if (name === "node:buffer") return { Buffer };
      if (name === "server-only") return {};
      if (name === "./config") return config;
      if (name === "./face-retry") return retries;
      throw Error("Unexpected dependency");
    },
    fetch(address, init) {
      assert.equal(init.method, "GET");
      assert.equal(address.pathname, "/v1.5/ext/veriface");
      assert.equal(address.searchParams.get("code"), person.code);
      assert.equal(init.headers.Authorization, keys.puk);
      calls.push(address.href);
      return Promise.resolve(Response.json(response));
    },
  });
  const client = exports.createAucoCreditClient(keys);
  const inspect = (patch = {}, dateOverrides = {}) => {
    response = { ...original, ...patch };
    return client.inspectInvalidatedMixedCaptureRestart(person, dateOverrides.contactAt ?? contactAt,
      dateOverrides.noticeAt ?? noticeAt, dateOverrides.blockAt ?? blockAt);
  };
  return { client, inspect, original, attempts, contactAt, blockAt, noticeAt, calls };
}

test("solo permite comprobar para una nueva captura la invalidación mixta técnica exacta", async () => {
  const { client, inspect, attempts, original, contactAt, noticeAt, blockAt } = fixture();
  const proof = await inspect();
  assert.match(proof, /^[a-f0-9]{64}$/);
  assert.equal(await client.confirmInvalidatedFace(person, contactAt), false);
  assert.equal(await client.inspectMixedCaptureRestart(person, contactAt, noticeAt), null);
  assert.equal(await inspect({ attempts: [...attempts].reverse().map(attempt => ({ ...attempt, errorMessages: [...captureErrors].reverse(),
    photo: attempt.photo + "-renewed" })) }), proof);
  assert.notEqual(await inspect({ hash: original.hash + "-changed" }), proof);
  assert.notEqual(await inspect({}, { blockAt: blockAt + 1 }), proof);
  assert.notEqual(await inspect({}, { noticeAt: noticeAt + 1 }), proof);
  assert.notEqual(await inspect({ attempts: [{ ...attempts[0], photo: "https://evidence.invalid/new/selfie" }, ...attempts.slice(1)] }), proof);
});

test("bloquea rechazo biométrico aislado, señales, datos incoherentes, e historial incompleto", async () => {
  const { client, inspect, attempts, contactAt, blockAt, noticeAt } = fixture();
  const changeAttempt = patch => ({ attempts: [attempts[0], { ...attempts[1], ...patch }, attempts[2]] });
  for (const patch of [
    { status: "BLOCKED" }, { status: "APPROVED" }, { status: "VALIDATED" }, { finish: false }, { finished: false },
    { hash: "" }, { emailValidated: keys.creator }, { alert: "GUARDIAN" }, { signals: [{ severity: "INFO" }] },
    { errorMessages: [{ key: "FACE", error: "error_not_similarity" }] }, { ocrData: null },
    { ocrData: { ...reading, documentNumber: "987654321" } },
    { ocrData: { ...reading, fullName: "OTRA PERSONA" } }, { identificationCardData: { ...reading, alerts: ["GUARDIAN"] } },
    { createdAt: undefined }, { createdAt: blockAt + 1 }, { attempts: attempts.slice(0, 2) },
    changeAttempt({ successful: true }), changeAttempt({ date: attempts[0].date }), changeAttempt({ date: blockAt + 60_001 }),
    changeAttempt({ errorMessages: [captureErrors[2]] }), changeAttempt({ errorMessages: [captureErrors[0], captureErrors[2]] }),
    changeAttempt({ errorMessages: [captureErrors[0], captureErrors[0], captureErrors[2]] }),
    changeAttempt({ errorMessages: [captureErrors[0], captureErrors[1], { ...captureErrors[2], signals: [{ severity: "ALERT" }] }] }),
    changeAttempt({ errorMessages: [captureErrors[0], captureErrors[1], { ...captureErrors[2], errorMessages: [{}] }] }),
    changeAttempt({ alerts: ["GUARDIAN"] }), changeAttempt({ similarity: -1 }), changeAttempt({ identificationCardData: null }),
    changeAttempt({ identificationCardData: { ...reading, documentNumber: "987654321" } }),
    changeAttempt({ ocrData: { ...reading, name: "OTRA PERSONA" } }), changeAttempt({ photo: null }),
    changeAttempt({ identificationCardBack: attempts[1].identificationCardFront + "-same-path" }),
  ]) assert.equal(await inspect(patch), null);
  for (const dates of [{ blockAt: contactAt - 1 }, { noticeAt: blockAt }, { noticeAt: Date.now() + 1_000 },
    { contactAt: noticeAt }, { contactAt: noticeAt - 86_400_000 }, { blockAt: noticeAt + 1 }]) assert.equal(await inspect({}, dates), null);
  await assert.rejects(inspect({ phone: "+573000000001" }), /AUCO_MISMATCH/);
  await assert.rejects(inspect({ identificationNumber: "987654321" }), /AUCO_MISMATCH/);
  await assert.rejects(inspect({ custom: { reference: "33333333-3333-4333-b333-333333333333" } }), /AUCO_MISMATCH/);
  // Isolated facial mismatches continue to be terminal through the existing path.
  const definitiveAttempts = attempts.map((attempt, index) => ({ ...attempt,
    errorMessages: [{ key: "FACE", error: index === 2 ? "flow_error_not_similarity" : "error_not_similarity" }] }));
  assert.equal(await inspect({ attempts: definitiveAttempts }), null);
  assert.equal(await client.confirmInvalidatedFace(person, contactAt), true);
});
