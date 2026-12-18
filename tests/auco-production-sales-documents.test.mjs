import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function source(path) {
  return readFileSync(new URL("../" + path, import.meta.url), "utf8");
}

function section(text, start, end) {
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return text.slice(from, to);
}

function evaluate(code, context = {}) {
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, Error, Date, ...context });
  return exports;
}

const consoleSource = source("app/dashboard/creditos/credit-factory-console.tsx");
const helpers = evaluate(source("lib/firmaseguro-status.ts"));
const ui = evaluate(source("app/dashboard/creditos/firmaseguro-ui.ts"), {
  require(name) {
    assert.equal(name, "@/lib/firmaseguro-status");
    return helpers;
  },
});

async function consult(action, result, id = 7) {
  const urls = [];
  const opened = [];
  const notices = [];
  const refreshing = [];
  const credit = { id: 7, folio: "PRUEBA/7" };
  const actions = evaluate(
    section(consoleSource, "  const signedPdfDetail =", "  const focusHistory =") +
    "\nexport { openFirmaSeguroSignedDocument, downloadExpedientePdf };", {
      ...ui,
      selectedCredit: credit,
      credits: [credit],
      requestJson: async url => {
        urls.push(url);
        if (result instanceof Error) throw result;
        return result;
      },
      setNotice: notice => notices.push(notice),
      setFirmaSeguroRefreshing: value => refreshing.push(value),
      window: { open: (...args) => opened.push(args) },
    });
  await actions[action](id);
  assert.deepEqual(refreshing, urls.length ? [true, false] : []);
  return { urls, opened, notice: notices.at(-1) };
}

test("las acciones del historial de ventas no atribuyen a FirmaSeguro los folios de otros proveedores", () => {
  assert.doesNotMatch(consoleSource, /Ver FirmaSeguro|Ver PDF firmado en FirmaSeguro|Documento FirmaSeguro|Consultando FirmaSeguro/);
  const actions = [...consoleSource.matchAll(/onClick=\{\(\) => void openFirmaSeguroSignedDocument\([^)]*\)\}[^]*?<\/button>/g)];
  assert.ok(actions.length >= 4);
  for (const [action] of actions) assert.match(action, /Ver PDF firmado/);
  assert.match(consoleSource, /\["Ver PDF firmado", \(\) => void openFirmaSeguroSignedDocument\(\)\]/);
});

for (const action of ["openFirmaSeguroSignedDocument", "downloadExpedientePdf"]) {
  test(action + " respeta la URL de AUCO y conserva la ruta histórica de descarga", async () => {
    const documentUrl = "/api/creditos/7/firma-seguro/documento";
    const process = { status: "SIGNED", hasSignedDocument: true };
    const auco = await consult(action, { ok: true, data: { ok: true, provider: "AUCO", process, documentUrl } });
    assert.deepEqual(auco.urls, ["/api/creditos/PRUEBA%2F7/firma-seguro?refresh=1"]);
    assert.deepEqual(auco.opened, [[documentUrl, "_blank"]]);
    assert.equal(auco.notice, null);
    const legacy = await consult(action, { ok: true, data: { ok: true, process } }, null);
    assert.deepEqual(legacy.opened, [["/api/creditos/PRUEBA%2F7/firma-seguro/documento?refresh=1", "_blank"]]);
  });

  test(action + " conserva el aviso de AUCO y evita atribuciones incorrectas en errores y pendientes", async () => {
    const missing = await consult(action, null, 99);
    assert.deepEqual(missing.urls, []);
    assert.match(missing.notice.text, /Selecciona un crédito/);
    assert.doesNotMatch(missing.notice.text, /FirmaSeguro/);
    for (const [result, expected] of [
      [{ ok: false, data: { error: "El folio de AUCO requiere verificación." } }, /AUCO requiere verificación/],
      [{ ok: false, data: {} }, /No se pudo consultar/],
      [new Error("Consulta de FirmaSeguro fallida"), /No se pudo consultar/],
      [{ ok: true, data: { ok: true } }, /aún no tiene/],
      [{ ok: true, data: { ok: true, process: { status: "PENDING", lastError: "Veriff pendiente" } } }, /PENDING/],
      [{ ok: true, data: { ok: true, process: { status: "SIGNED" } } }, /PDF firmado aún no está disponible/],
    ]) {
      const { opened, notice } = await consult(action, result);
      assert.deepEqual(opened, []);
      assert.match(notice.text, expected);
      assert.doesNotMatch(notice.text, /FirmaSeguro|Veriff/);
    }
  });
}

function identityFields(identidad) {
  const route = source("app/api/creditos/[id]/documentos/route.ts");
  let grid;
  evaluate([
    section(route, "function formatDate(", "function ensureSpace("),
    section(route, "function getSnapshotRoot(", "function getSnapshotAuthenticity("),
    section(route, "function getSnapshotIdentityValidation(", "function dataUrlToBuffer("),
    "const identityValidation = getSnapshotIdentityValidation(snapshot);",
    section(route, "    if (identityValidation) {", "    addParagraph("),
  ].join("\n"), {
    doc: {}, fonts: {}, snapshot: { evidencia: { identidad } },
    addFieldGrid: (_, fields) => { grid = Object.fromEntries(fields.map(({ label, value }) => [label, value])); },
  });
  return grid;
}

test("el resumen de crédito lee proceso, estado y fecha de aprobación de la identidad AUCO", () => {
  const approvedAt = "2026-01-01T17:00:00.000Z";
  const processUuid = "11111111-1111-4111-8111-111111111111";
  const fields = identityFields({ provider: "AUCO", status: "APPROVED", processUuid, approvedAt,
    proveedor: "Veriff", sessionId: "anterior", estado: "DECLINED", reason: "anterior" });
  assert.equal(fields["Validacion de identidad"], "AUCO | APPROVED");
  assert.equal(fields["Proceso AUCO"], processUuid);
  assert.equal(fields["Fecha aprobacion"], new Date(approvedAt).toLocaleString("es-CO"));
  assert.doesNotMatch(JSON.stringify(fields), /Veriff|anterior|DECLINED/);
  const partial = identityFields({ provider: "AUCO" });
  assert.equal(partial["Proceso AUCO"], "-");
  assert.equal(partial["Fecha aprobacion"], "-");
  assert.equal(partial["Validacion de identidad"], "AUCO | -");
});

test("el resumen conserva la sesión Veriff documentada y no infiere proveedor sin evidencia", () => {
  const fields = identityFields({ proveedor: "Veriff", estado: "APPROVED", sessionId: "sesion-prueba", code: 100, reason: "OK" });
  assert.equal(fields["Sesion Veriff"], "sesion-prueba");
  assert.equal(fields["Validacion de identidad"], "Veriff | APPROVED");
  assert.equal(fields.Resultado, "100 | OK");
  assert.doesNotMatch(JSON.stringify(identityFields({})), /AUCO|Veriff/);
  assert.equal(identityFields(null), undefined);
});
