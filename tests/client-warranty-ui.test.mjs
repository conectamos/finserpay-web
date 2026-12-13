import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const consoleSource = readFileSync(new URL("../app/dashboard/creditos/credit-factory-console.tsx", import.meta.url), "utf8");
const loaderStart = consoleSource.indexOf("const loadCredits = async (");
const loaderEnd = consoleSource.indexOf("const loadVeriffConfig =", loaderStart);
const loader = ts.transpileModule(`${consoleSource.slice(loaderStart, loaderEnd)}; loadCredits;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function setupCreditLookup(items) {
  const calls = [];
  const state = { selected: 12 };
  const load = runInNewContext(loader, {
    URLSearchParams, canSearchCreditsInCurrentView: true, lookupMode: true, clientLookupMode: true,
    embeddedClientLookup: true, paymentsView: false, selectedId: 12,
    setLoadingList() {}, setActiveSearch() {}, setCredits() {}, setShowSearchResults() {}, setShowLookupDetail() {},
    setSelectedId: (value) => { state.selected = value; },
    setNotice: (notice) => { state.notice = notice; },
    focusSelectedCreditPanel: () => { state.focused = true; },
    requestJson: async (url) => {
      calls.push(new URL(url, "https://finserpay.test"));
      return { ok: true, data: { items } };
    },
  });
  return { calls, state, load };
}

test("una alerta abre el crédito exacto en Clientes sin requerir una búsqueda", async () => {
  const { calls, state, load } = setupCreditLookup([{ id: 37 }]);
  await load(true, "", 37);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pathname, "/api/creditos");
  assert.equal(calls[0].searchParams.get("id"), "37");
  assert.equal(state.selected, 37);
  assert.equal(state.focused, true);
  assert.match(consoleSource, /embeddedClientLookup\s*&&\s*\(\s*<ClientWarrantyPanel key=\{selectedCredit\.id\} creditId=\{selectedCredit\.id\}/);
});

test("una búsqueda nueva no reutiliza el crédito de la alerta", async () => {
  const { calls, state, load } = setupCreditLookup([{ id: 45 }]);
  await load(false, "prueba");
  assert.equal(calls[0].searchParams.get("id"), null);
  assert.equal(calls[0].searchParams.get("search"), "prueba");
  assert.equal(state.selected, 45);
});

test("un enlace fuera del alcance no abre otro expediente", async () => {
  const { calls, state, load } = setupCreditLookup([]);
  await load(true, "", 51);
  assert.equal(calls[0].searchParams.get("id"), "51");
  assert.equal(state.selected, null);
  assert.equal(state.notice?.tone, "red");
});
