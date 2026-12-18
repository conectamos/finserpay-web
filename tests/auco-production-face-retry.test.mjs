import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { approvedSelfieRetry } = await createJiti(import.meta.url, { fsCache: false }).import("../lib/auco/face-retry.ts");
const input = {
  documentNumber: "123456789", name: "ANA MARÍA PEÑA RÍOS", phone: "+573000000000", channel: "whatsapp",
  reference: "11111111-2222-4333-8444-555555555555", code: "X".repeat(16),
};
const image = key => "https://synthetic.s3.amazonaws.com/" + key + "?temporary";
function sample() {
  const ocr = { givenNames: "ANA MARÍA", surname: "PEÑA RÍOS", name: input.name, fullName: "PEÑA RÍOS ANA MARÍA",
    documentNumber: "123.456.789", documentType: "Id Card", issuingStateName: "Colombia", placeOfIssue: "FICTICIO" };
  const failed = i => ({ photo: image("failed-" + i), date: "2026-01-01T10:0" + i + ":00.000Z", successful: false,
    errorMessages: [{ key: "FACE", error: "error_photo_not_face" }] });
  return {
    platform: "whatsapp", country: "CO", identificationType: "CC", identificationNumber: input.documentNumber,
    phone: input.phone, email: "owner@example.invalid", status: "APPROVED", finish: true, hash: "a".repeat(64),
    createdAt: "2026-01-01T10:00:00Z", custom: { reference: input.reference }, name: input.name,
    ocrData: { ...ocr, habeasData: {} },
    attempts: [
      { ...failed(1), identificationCardFront: image("front"), identificationCardBack: image("back"), identificationCardData: ocr },
      failed(2),
      { photo: image("final"), date: "2026-01-01T10:03:00.000Z", successful: true, similarity: 98.6 },
    ],
  };
}

test("solo reintentos de selfie antes de la aprobación con una misma cédula y dos lecturas concordantes", () => {
  const data = sample();
  const result = approvedSelfieRetry(data, input);
  assert.deepEqual(Object.keys(result).sort(), ["approvedAt", "digest", "registeredSurname"]);
  assert.match(result.digest, /^[a-f0-9]{64}$/);
  assert.equal(result.approvedAt, Date.parse(data.attempts[2].date));
  assert.equal(result.registeredSurname, "PEÑA RÍOS");
  data.attempts.forEach(a => { a.photo += "renewed"; });
  data.attempts[0].identificationCardFront += "renewed";
  assert.deepEqual(approvedSelfieRetry(data, input), result);
  data.attempts.splice(1, 1);
  const single = approvedSelfieRetry(data, input);
  assert.equal(single.approvedAt, result.approvedAt);
  assert.notEqual(single.digest, result.digest);
});

test("sin trazabilidad, con avisos, intervención manual u otro tipo de error se conserva la revisión", () => {
  const invalid = [
    d => { d.status = "INPROGRESS"; }, d => { d.finish = false; }, d => { d.hash = "x"; },
    d => { d.phone = "+573000000001"; }, d => { d.custom.reference = "otra"; }, d => { d.code = "otro"; },
    d => { d.platform = "web"; }, d => { d.emailValidated = "owner@example.invalid"; }, d => { d.manual = true; },
    d => { d.signals = [{ severity: "WARN" }]; }, d => { d.attempts[2].signals = [{ severity: "REPORT" }]; },
    d => { d.attempts[1].errorMessages.push({ key: "OCR", error: "unknown" }); },
    d => { d.attempts[0].errorMessages[0].key = "CARD"; }, d => { d.attempts[1].errorMessages[0].error = "liveness"; },
    d => { d.attempts[0].successful = true; }, d => { d.attempts[2].successful = false; },
    d => { d.attempts[2].errorMessages = ["REJECT"]; }, d => { d.attempts[1].errorMessages = []; },
    d => { d.attempts.reverse(); }, d => { d.attempts.push(d.attempts[2]); }, d => { d.attempts.shift(); },
    d => { d.attempts[2].date = d.attempts[1].date; }, d => { d.createdAt = d.attempts[2].date; },
    d => { d.attempts[0].date = "2026-02-30T00:00:00Z"; }, d => { d.attempts[1].date = null; },
    ...[null, undefined, NaN, "98.6", -1, 0, Infinity, 101].map(s => d => { d.attempts[2].similarity = s; }),
  ];
  for (const mutate of invalid) {
    const data = sample();
    mutate(data);
    assert.equal(approvedSelfieRetry(data, input), null, String(mutate));
  }
});

test("no admite documentos mezclados, errores de nombres o números, ni imágenes incompletas", () => {
  for (const key of ["identificationCardFront", "identificationCardBack", "identificationCardData"]) {
    for (const index of [1, 2]) {
      const data = sample();
      data.attempts[index][key] = data.attempts[0][key];
      assert.equal(approvedSelfieRetry(data, input), null);
    }
    const data = sample();
    delete data.attempts[0][key];
    assert.equal(approvedSelfieRetry(data, input), null);
  }
  for (const patch of [
    { documentType: "Passport" }, { issuingStateName: "otro" }, { documentNumber: "123456788" },
    { givenNames: "ANA" }, { surname: "PEÑA" }, { name: "ANA MARÍA PENA RÍOS" },
    { fullName: "ANA MARÍA RÍOS PEÑA" }, { fullName: undefined }, { documentNumber: "123-456-789" },
  ]) {
    const data = sample();
    Object.assign(data.ocrData, patch);
    Object.assign(data.attempts[0].identificationCardData, patch);
    assert.equal(approvedSelfieRetry(data, input), null);
  }
  const data = sample();
  data.ocrData.placeOfIssue = "OTRO";
  assert.equal(approvedSelfieRetry(data, input), null);
  for (const source of [undefined, "http://a.s3.amazonaws.com/p", "https://bad.invalid/p",
    "https://token@a.s3.amazonaws.com/p", "https://a.s3.amazonaws.com/p#secret", image("front") + "renewed"]) {
    for (const index of [0, 1, 2]) {
      const invalid = sample();
      invalid.attempts[index].photo = source;
      assert.equal(approvedSelfieRetry(invalid, input), null);
    }
  }
});

test("la huella cambia si cambia el trámite o la evidencia estable", () => {
  const proof = approvedSelfieRetry(sample(), input);
  for (const mutate of [
    d => { d.hash = "b".repeat(64); }, d => { d.attempts[1].date = "2026-01-01T10:02:01Z"; },
    d => { d.attempts[2].similarity = 96.2; }, d => { d.email = "other@example.invalid"; },
    d => { d.ocrData.placeOfIssue = d.attempts[0].identificationCardData.placeOfIssue = "OTRO"; },
    (d, i) => { d.custom.reference = i.reference = "99999999-2222-4333-8444-555555555555"; },
    (d, i) => { d.phone = i.phone = "+573000000001"; },
    (d, i) => { i.code = "Y".repeat(16); },
  ]) {
    const data = sample(), query = { ...input };
    mutate(data, query);
    const changed = approvedSelfieRetry(data, query);
    assert.ok(changed);
    assert.notEqual(changed.digest, proof.digest);
  }
});
