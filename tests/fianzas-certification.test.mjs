import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  approveCertification, assessCertification, certificationReport, evidenceLabels,
  prepareCertification, validEvidenceCode,
} from "../lib/fianzas-certification.ts";

const cut = Object.freeze({
  actorId: 12, asOf: "2033-01-01T04:59:59.999Z",
  historical: 100_123_450, held: 1_000_001, estimated: 11_111_111, base: 88_012_338,
});
const references = Object.freeze(Object.fromEntries(Object.keys(evidenceLabels).map((key, i) => [key, "SOP-00" + i])));
const draft = Object.freeze({ ownership: "PROPIO", amount: cut.base, supportDate: "2032-12-31", references });
const id = "expediente-local-fianza-01";
const start = "2033-01-01T05:00:05Z";
const end = "2033-01-01T05:00:10Z";

test("se compara al centavo en la fecha de Bogotá y sin añadir retenciones ni estimaciones", () => {
  const review = assessCertification(cut, draft);
  assert.deepEqual(review.issues, []);
  assert.equal(review.date, "2032-12-31");
  assert.equal(review.difference, 0);
  assert.equal(review.own, cut.base);
  assert.equal(review.thirdParty, 0);
  assert.equal(review.unassigned, 0);
  for (const delta of [-1, 1, cut.held, cut.estimated]) {
    const change = { ...draft, amount: cut.base + delta };
    assert.equal(assessCertification(cut, change).difference, delta);
    assert.throws(() => prepareCertification(cut, change, id, start));
  }
  for (const supportDate of ["", "2033-01-01", "2032-12-30"]) {
    assert.throws(() => prepareCertification(cut, { ...draft, supportDate }, id, start));
  }
});

test("un saldo de terceros o de titularidad desconocida nunca habilita la preparación interna", () => {
  for (const ownership of ["TERCEROS", "PENDIENTE", "INVALIDA"]) {
    const change = { ...draft, ownership };
    const report = certificationReport(cut, change, null);
    assert.equal(report.review.own, 0);
    assert.equal(report.review.thirdParty + report.review.unassigned, cut.base);
    assert.equal(report.review.difference, 0);
    assert.equal(report.status, "BORRADOR");
    assert.equal(report.executable, false);
    assert.throws(() => prepareCertification(cut, change, id, start));
  }
});

test("todo soporte exigible tiene referencia y solo se exportan los códigos admitidos", () => {
  for (const key of Object.keys(references)) {
    const change = { ...draft, references: { ...references, [key]: "" } };
    assert.throws(() => prepareCertification(cut, change, id, start));
    assert.deepEqual(assessCertification(cut, change).missing, [key]);
  }
  for (const code of ["", "A", "123456789", "DOC-1234567", "persona@example.test", "https://archivo", "Nombre Apellido"]) {
    assert.equal(validEvidenceCode(code), false);
  }
  const unsafe = { ...draft, notes: "Privado", references: { ...references, other: "Privado", contract: "Privado X" } };
  assert.doesNotMatch(JSON.stringify(certificationReport(cut, unsafe, null)), /Privado/);
  const simple = { ...cut, held: 0, estimated: 0, historical: cut.base };
  assert.deepEqual(assessCertification(simple, { ...draft, references: { ...references, exclusions: "" } }).issues, []);
});

test("se rechazan cortes inconsistentes, importes inválidos o saldos sin base positiva", () => {
  for (const invalid of [{ actorId: 0 }, { asOf: "2033-02-31T00:00:00Z" }, { held: -1 },
    { historical: cut.historical + 1 }, { base: Number.MAX_SAFE_INTEGER + 1 }, { estimated: 0.1 }]) {
    assert.throws(() => assessCertification({ ...cut, ...invalid }, draft));
  }
  for (const amount of [null, NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1, 1.1]) {
    assert.equal(assessCertification(cut, { ...draft, amount }).amount, null);
    assert.throws(() => prepareCertification(cut, { ...draft, amount }, id, start));
  }
  const zero = { ...cut, base: 0, historical: cut.estimated + cut.held };
  assert.throws(() => prepareCertification(zero, { ...draft, amount: 0 }, id, start));
});

test("la aprobación local conserva un solo actor y produce un informe sin valor de certificación", () => {
  const initial = prepareCertification(cut, draft, id, start);
  const approved = approveCertification(cut, draft, initial, end);
  const report = certificationReport(cut, draft, approved);
  assert.equal(certificationReport(cut, draft, initial).status, "PREPARADO");
  assert.equal(report.id, id);
  assert.deepEqual(report.events, [
    { actorId: 12, action: "PREPARACION", at: start },
    { actorId: 12, action: "APROBACION_SIMULADA", at: end },
  ]);
  assert.equal(report.status, "APROBACION_SIMULADA");
  assert.equal(report.mode, "SIMULATION");
  assert.equal(report.certified, false);
  assert.equal(report.executable, false);
  assert.equal(report.authorizedAmount, 0);
  assert.throws(() => approveCertification(cut, draft, approved, end));
  assert.throws(() => approveCertification(cut, draft, initial, cut.asOf));
});

test("un cambio de referencia, corte, actor o eventos invalida la aprobación y su exportación", () => {
  const initial = prepareCertification(cut, draft, id, start);
  const approved = approveCertification(cut, draft, initial, end);
  for (const [now, inputs] of [
    [cut, { ...draft, references: { ...references, contract: "CONV-2026" } }],
    [{ ...cut, asOf: "2033-01-01T04:59:55Z" }, draft],
    [{ ...cut, actorId: 22 }, draft],
    [{ ...cut, held: cut.held + 1, estimated: cut.estimated - 1 }, draft],
  ]) {
    assert.throws(() => approveCertification(now, inputs, initial, end));
    assert.throws(() => certificationReport(now, inputs, approved));
  }
  const changed = structuredClone(approved);
  changed.events[1].actorId += 1;
  assert.throws(() => certificationReport(cut, draft, changed));
  assert.throws(() => certificationReport(cut, draft, { ...approved, executable: true }));
});

test("los recibos pendientes bloquean la preparación y un cambio de lote invalida lo aprobado", () => {
  const first = { ...cut, receiptCount: 1, unresolvedCredits: 0, revision: 1 };
  assert.throws(() => prepareCertification({ ...first, unresolvedCredits: 1 }, draft, id, start));
  assert.throws(() => prepareCertification(first, draft, id, "2032-12-31T20:00:00Z"));
  const prepared = prepareCertification(first, draft, id, start);
  const approved = approveCertification(first, draft, prepared, end);
  assert.throws(() => certificationReport({ ...first, revision: 2 }, draft, approved));
});

test("el expediente no abre conexiones ni guarda soportes o saldos en el navegador", () => {
  for (const path of ["../app/(simulacion)/dashboard/fianzas/certification.tsx", "../lib/fianzas-certification.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(path, import.meta.url), "utf8"),
      /localStorage|sessionStorage|indexedDB|document\.cookie|fetch\(|XMLHttpRequest|navigator\.sendBeacon|\/api\/|type="file"|process\.env|prisma/);
  }
});
