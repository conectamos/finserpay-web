import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const source = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
function load(file) {
  const compiled = ts.transpileModule(source(file), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  runInNewContext(compiled, {
    module: testModule, exports: testModule.exports, Intl,
    require(name) {
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "@/app/_components/finser-ui") return load("app/_components/finser-ui.tsx");
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      assert.fail(`Dependencia de ejecución inesperada: ${name}`);
    },
  });
  return testModule.exports;
}
const Component = load("app/dashboard/creditos/credit-informative-balance-panel.tsx").default;
const render = breakdown => renderToStaticMarkup(createElement(Component, { breakdown }));
const normalized = value => value.replace(/\s+/g, " ").trim();
const plain = html => normalized(html.replace(/<[^>]*>/g, " "));
const fixture = () => ({
  balances: { saldoCapital: 2546316.67, saldoFianza: 1909737.50, saldoIntereses: 725328.87, saldoSeguro: 36666.96 },
  ratesReference: { tasaInteresEa: 29.24, fianzaTotalPorcentaje: 75, seguroCuotaPorcentaje: 0.03 },
  source: "ESTIMADO", sourceLabel: "Distribución estimada de cargos legados", estimated: true,
  note: "Los componentes no quedaron individualizados en el registro original.",
  originalComponents: { capital: 2842400, fianza: 2131800, intereses: 809668.32, seguro: 40931.68, total: 5824800, cuota: 121350, numeroCuotas: 48 },
});
function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}

test("presenta los cuatro saldos con centavos y suma el saldo actual, distinto del total original", () => {
  const breakdown = freeze(fixture());
  const before = structuredClone(breakdown);
  const html = render(breakdown);
  const text = plain(html);
  for (const [label, value] of [
    ["Saldo de capital", "2.546.316,67"], ["Saldo de fianza", "1.909.737,50"],
    ["Saldo de intereses", "725.328,87"], ["Saldo de seguro", "36.666,96"],
  ]) assert.match(text, new RegExp(`${label} \\$ ${value.replace(/[.,]/g, "\\$&")}`));
  assert.match(text, /Saldo actual Suma del desglose \$ 5\.218\.050,00/);
  assert.match(text, /Total original de referencia \$ 5\.824\.800,00 48 cuotas × \$ 121\.350,00/);
  assert.deepEqual(breakdown, before, "La presentación no modifica los datos suministrados");
});

test("distingue estimación, fuente y tasas de referencia sin reemplazar las condiciones aceptadas", () => {
  const text = plain(render(fixture()));
  assert.match(text, /Desglose informativo/);
  assert.match(text, /Informativo\. No cambia el saldo ni las cuotas\./);
  assert.match(text, /Estimado/);
  assert.match(text, /Fuente Distribución estimada de cargos legados/);
  assert.match(text, /Los componentes no quedaron individualizados/);
  assert.match(text, /Tasas de referencia Interés E\.A\. 29,24 % Fianza total 75 % Seguro por cuota 0,03 %/);
  assert.doesNotMatch(text, /tasa pactada|condiciones originales aceptadas|saldo exigible|liquidación/i);
});

test("un desglose documentado no se rotula estimado ni inventa un total original ausente", () => {
  const breakdown = fixture();
  delete breakdown.originalComponents;
  Object.assign(breakdown, { source: "AMORTIZACION_DOCUMENTADA", sourceLabel: "Amortización documentada", estimated: false, note: null });
  const text = plain(render(breakdown));
  assert.match(text, /Fuente Amortización documentada/);
  assert.doesNotMatch(text, /Estimado|Total original de referencia|cuotas ×/);
  assert.match(text, /Saldo actual Suma del desglose \$ 5\.218\.050,00/);
});

test("el panel suma centavos sin residuos y mantiene lectura estricta y texto escapado", () => {
  const breakdown = fixture();
  breakdown.balances = { saldoCapital: 0.1, saldoFianza: 0.2, saldoIntereses: 0.3, saldoSeguro: 0.4 };
  breakdown.note = '<script>alert("dato")</script>';
  const html = render(breakdown);
  assert.match(plain(html), /Saldo actual Suma del desglose \$ 1,00/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<(?:button|input|select|textarea|form|script)\b/i);
  assert.doesNotMatch(source("app/dashboard/creditos/credit-informative-balance-panel.tsx"), /\bon(?:Click|Change|Submit)\s*=|\bfetch\s*\(|\buseState\s*\(/);
});

test("la consola agrega un bloque separado solo para admin central sin cambiar el resumen contractual", () => {
  const consoleSource = source("app/dashboard/creditos/credit-factory-console.tsx");
  assert.match(consoleSource, /desgloseInformativo\?: CreditInformativeBalanceResult/);
  assert.match(consoleSource, /canSeeInternalPricing\s*=\s*canAdmin && esAliadoFinserPay\(initialSession\.aliadoAccesoCodigo\)/);
  assert.match(consoleSource, /<\/section>\s*\{canSeeInternalPricing && selectedCredit\.desgloseInformativo \? \(\s*<CreditInformativeBalancePanel breakdown=\{selectedCredit\.desgloseInformativo\}/);
  assert.match(consoleSource, /Equipo y condiciones originales aceptadas al crear este crédito/);
  assert.match(consoleSource, /selectedFactoryUsesContractSnapshot\s*=\s*selectedCreditFactoryStepTwo\?\.origen\s*===\s*"CONTRATO"/);
  const derivations = consoleSource.slice(consoleSource.indexOf("const selectedCreditFactoryStepTwo"), consoleSource.indexOf("const selectedFactoryInitialPaymentPercentage"));
  assert.doesNotMatch(derivations, /desgloseInformativo/);
});
