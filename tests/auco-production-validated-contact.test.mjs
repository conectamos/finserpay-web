import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = ts.transpileModule(readFileSync(new URL("../lib/auco/client.ts", import.meta.url), "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const keys = { puk: "puk_" + "s".repeat(32), prk: "prk_" + "s".repeat(32), creator: "owner@example.invalid" };
const input = {
  code: "Q".repeat(16), reference: "11111111-1111-4111-8111-111111111111", documentNumber: "1111111111",
  name: "PERSONA APELLIDO PRUEBA", channel: "whatsapp", phone: "+573000000000",
};
const changed = "+573000000001";
const start = Date.now() - 60_000;
const end = start + 20_000;
const ocr = { documentNumber: input.documentNumber, fullName: input.name };
const attempts = [1, 2, 3].map(i => ({
  date: start + i * 1000, successful: false, similarity: 50, identificationCardData: ocr,
  errorMessages: [{ key: "FACE", error: i === 3 ? "flow_error_not_similarity" : "error_not_similarity" }],
}));

function fixture() {
  const data = {
    code: input.code, custom: { reference: input.reference }, country: "CO", platform: "whatsapp",
    identificationType: "CC", identificationNumber: input.documentNumber, name: input.name,
    email: keys.creator, phone: changed.slice(1), createdAt: start, status: "VALIDATED", finish: true,
    hash: "synthetic", emailValidated: keys.creator, attempts, ocrData: ocr,
  };
  const calls = [];
  const exports = {};
  const deps = {
    "server-only": {}, "./config": { productionAucoEnabled: () => true }, "./face-retry": {},
    "node:crypto": crypto, "node:buffer": { Buffer },
  };
  runInNewContext(source, {
    exports, URL, AbortSignal, Uint8Array, TextDecoder, process: { versions: { node: "test" }, env: {} },
    require(name) { assert.ok(Object.hasOwn(deps, name)); return deps[name]; },
    async fetch(url, init) {
      calls.push(init.method);
      assert.equal(url.href, "https://api.auco.ai/v1.5/ext/veriface?code=" + input.code);
      assert.equal(init.method, "GET");
      return Response.json(data);
    },
  });
  const client = exports.createAucoCreditClient(keys);
  return { client, data, calls, inspect: () => client.inspectValidatedContactMismatch(input, start, end) };
}

test("VALIDATED con tres fallos de similitud y nombre completo en un campo conserva la prueba del teléfono confirmado", async () => {
  const { client, data, calls, inspect } = fixture();
  const proof = await inspect();
  assert.deepEqual(calls, ["GET"]);
  assert.deepEqual(Object.keys(proof).sort(), ["digest", "phone"]);
  assert.equal(proof.phone, changed);
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  assert.equal(await client.inspectProviderValidatedFace({ ...input, phone: changed }, start, end), proof.digest);
  await assert.rejects(client.inspectProviderValidatedFace(input, start, end), { code: "AUCO_FACE_CONTACT_MISMATCH" });
  data.phone = changed;
  assert.equal((await inspect()).digest, proof.digest);
  data.phone = "+573000000002";
  assert.notEqual((await inspect()).digest, proof.digest);
  data.phone = changed;
  data.hash = "changed";
  assert.notEqual((await inspect()).digest, proof.digest);
});

test("contacto manual exige otro móvil colombiano explícito, identidad vinculada y decisión final sin alertas", async () => {
  const { client, data, calls, inspect } = fixture();
  const original = { ...data };
  for (const phone of [input.phone, input.phone.slice(1), changed.slice(3), "+1" + changed.slice(3), null, 573000000001]) {
    data.phone = phone;
    assert.equal(await inspect(), null);
  }
  for (const patch of [
    ...["APPROVED", "INVALIDATED", "INPROGRESS", "BLOCKED"].map(status => ({ status })),
    { finish: false }, { finished: false }, { hash: "" }, { emailValidated: "invalid" },
    { ocrData: null, attempts: [] }, { ocrData: { ...ocr, fullName: "OTRA PERSONA" } },
    { attempts: [{ ...attempts[0], identificationCardData: { ...ocr, documentNumber: "1111111112" } }, ...attempts.slice(1)] },
    { signals: [{ severity: "ALERT", code: "ALERT_FACE" }] },
    { signals: [{ severity: "INFO", code: "FRAUD" }] },
    { attempts: [{ ...attempts[0], signals: [{ severity: "REPORT", code: "REPORT_IDENTITY" }] }] },
    { attempts: [{ ...attempts[0], errorMessages: [{ key: "FACE", error: "error_not_similarity",
      signals: [{ severity: "ALERT", code: "ALERT_PHONE" }] }] }] },
    { alert: true }, { attempts: [{ ...attempts[0], date: start - 100 }] },
  ]) {
    Object.assign(data, original, { signals: [], alert: null, finished: true }, patch);
    assert.equal(await inspect(), null, JSON.stringify(patch));
  }
  for (const patch of [{ name: "OTRA PERSONA" }, { identificationNumber: "1111111112" },
    { custom: { reference: "other" } }, { code: "Z".repeat(16) }, { platform: "web" }]) {
    Object.assign(data, original, patch);
    await assert.rejects(inspect(), /AUCO_MISMATCH/);
  }
  const before = calls.length;
  assert.equal(await client.inspectValidatedContactMismatch({ ...input, channel: "web" }, start, end), null);
  assert.equal(await client.inspectValidatedContactMismatch(input, end, start), null);
  assert.equal(calls.length, before);
});

function card(givenNames, surname = "APELLIDO PRUEBA") {
  return { givenNames, surname, name: givenNames + " " + surname, fullName: surname + " " + givenNames,
    documentNumber: input.documentNumber };
}

function spellingHistory(final, earlier = card("PERSONA")) {
  return [
    { ...attempts[0], identificationCardData: {} },
    { ...attempts[1], identificationCardData: earlier, errorMessages: [
      { key: "ID_FRONT", error: "error_identification_not_document" },
      { key: "FACE", error: "error_face_not_found" },
    ] },
    { ...attempts[2], identificationCardData: final },
  ];
}

test("solo el cambio manual puede corroborar una letra del único nombre con otra tarjeta del mismo proceso", async () => {
  const { client, data, inspect } = fixture();
  const bound = { ...input, phone: changed };
  for (const variant of ["PERSUNA", "PERSNA", "PERSOONA"]) {
    data.ocrData = card(variant);
    data.attempts = spellingHistory(card(variant)).reverse();
    const proof = await inspect();
    assert.equal(proof.phone, changed);
    assert.match(proof.digest, /^[a-f0-9]{64}$/);
    assert.equal(await client.inspectProviderValidatedFace(bound, start, end), null);
    assert.equal(await client.inspectProviderValidatedFace(bound, start, end, undefined, true, true), null);
    assert.equal(await client.inspectProviderValidatedFace(bound, start, end, undefined, false, true), proof.digest);
    for (const prior of [
      { documentNumber: input.documentNumber, fullName: "APELLIDO PRUEBA PERSONA" },
      { documentNumber: input.documentNumber, givenNames: "PERSONA", surname: "APELLIDO PRUEBA" },
    ]) {
      data.attempts = spellingHistory(card(variant), prior);
      const next = await inspect();
      assert.match(next.digest, /^[a-f0-9]{64}$/);
      assert.notEqual(next.digest, proof.digest);
    }
  }
});

test("una edición no permite cambiar apellidos, documentos, orden, alertas ni omitir la corroboración anterior", async () => {
  const { client, data, inspect } = fixture();
  const final = card("PERSUNA");
  const prior = card("PERSONA");
  const history = spellingHistory(final);
  for (const variant of [card("PARSUNA"), card("PEROSNA"), card("PERSUN1"),
    card("PERSUNA", "APELLIDO OTRO"), card("PERSUNA", "PRUEBA APELLIDO")]) {
    Object.assign(data, { ocrData: variant, attempts: spellingHistory(variant) });
    assert.equal(await inspect(), null);
  }
  for (const earlier of [null, {}, final, { ...prior, surname: "APELLIDO OTRO" },
    { ...prior, fullName: "PERSONA APELLIDO OTRO" }, { ...prior, documentNumber: "" },
    { ...prior, documentNumber: "1111111112" }, { ...prior, signals: [{ severity: "ALERT", code: "ALERT_FACE" }] }]) {
    Object.assign(data, { ocrData: final, attempts: spellingHistory(final, earlier) });
    assert.equal(await inspect(), null);
  }
  for (const [root, last] of [[null, final], [final, null], [final, card("PERSINA")],
    [{ ...final, documentNumber: "" }, final], [final, { ...final, documentNumber: null }],
    [final, { ...final, name: prior.name }], [{ ...final, fullName: prior.fullName }, final]]) {
    Object.assign(data, { ocrData: root, attempts: spellingHistory(last) });
    assert.equal(await inspect(), null);
  }
  Object.assign(data, { ocrData: final, attempts: [{ ...history[2], date: start + 500 }, history[1]] });
  assert.equal(await inspect(), null);
  Object.assign(data, { ocrData: final, attempts: history, status: "BLOCKED" });
  assert.equal(await inspect(), null);
  Object.assign(data, { name: "ANNA APELLIDO PRUEBA", status: "VALIDATED",
    ocrData: card("ANA"), attempts: spellingHistory(card("ANA"), card("ANNA")) });
  assert.equal(await client.inspectValidatedContactMismatch({ ...input, name: data.name }, start, end), null);
});
