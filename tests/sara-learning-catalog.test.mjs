import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const catalog = JSON.parse(readFileSync(new URL("../lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json", import.meta.url), "utf8"));

test("daily learning only selects a fixed catalog of public conversation styles", () => {
  const expectedKinds = new Map([
    ["greeting", "greeting"],
    ["clarification", "clarification"],
    ["document-request", "request-document"],
    ["payment-methods", "payment-help"],
    ["extension-info", "clarification"],
  ]);
  assert.deepEqual(new Set(catalog.map(item => item.topic)), new Set(expectedKinds.keys()));
  const texts = catalog.flatMap(item => [item.baseline, item.alternative]);
  assert.equal(new Set(texts).size, texts.length);
  for (const item of catalog) {
    assert.equal(item.kind, expectedKinds.get(item.topic));
    assert.notEqual(item.baseline, item.alternative);
    assert.ok(item.alternative.length <= 1500);
    assert.doesNotMatch(item.alternative, /prórroga (?:otorgada|aprobada)|confirmo (?:el pago|tu prórroga)|recibo adjunto|saldo a capital/i);
    if (item.topic !== "payment-methods") assert.doesNotMatch(item.alternative, /\d{5,}|https?:\/\//);
  }
});

test("all adaptive payment messages preserve Bre-B first and every official payment channel", () => {
  const item = catalog.find(entry => entry.topic === "payment-methods");
  const channels = [
    "💚 *Bre-B:* llave 902052909 · FINSER PAY",
    "🏦 *Bancolombia (ahorros):* 06800016173",
    "🏪 *Efecty:* convenio 113950 · referencia: cédula del titular",
    "🌐 *Portal:* https://finserpay.com/clientes",
  ];
  for (const text of [item.baseline, item.alternative]) {
    assert.deepEqual(text.split("\n").filter(line => channels.includes(line)), channels);
    assert.match(text.split("\n")[0], /Bre-B/);
  }
});

test("adaptive extension and identification language cannot imply approval or change the first greeting", () => {
  const extension = catalog.find(item => item.topic === "extension-info");
  for (const text of [extension.baseline, extension.alternative]) {
    assert.match(text, /uno o dos días/);
    assert.match(text, /vencimiento original/);
    assert.match(text, /crédito cumpla las condiciones|crédito cumple las condiciones/);
  }
  const document = catalog.find(item => item.topic === "document-request");
  assert.match(document.alternative, /número de cédula/);
  for (const item of catalog.filter(item => item.topic === "greeting")) {
    assert.equal(item.baseline.split("!")[0], item.alternative.split("!")[0]);
    assert.equal(item.baseline.includes("Soy Sara, del equipo de FINSER PAY."), item.alternative.includes("Soy Sara, del equipo de FINSER PAY."));
  }
});
