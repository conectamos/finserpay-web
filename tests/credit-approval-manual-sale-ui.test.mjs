import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import ts from "typescript";

const label = "Venta manual autorizada por Central";
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
function load(path, dependencies = {}, globals = {}) {
  const { outputText } = ts.transpileModule(read(path), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const exports = {};
  runInNewContext(outputText, { exports, ...globals, require(name) {
    if (name === "react") return React;
    if (name === "react/jsx-runtime") return jsxRuntime;
    if (name === "lucide-react") return icons;
    if (name.endsWith(".module.css")) return { default: {} };
    if (name in dependencies) return dependencies[name];
    // Keep document viewers, history and editors offline during rendering.
    if (name.startsWith(".") || name.startsWith("@/app/")) return { default: () => null };
    throw new Error("Dependencia inesperada " + name);
  } }, { filename: path });
  return exports;
}

const dependencies = {
  "@/app/_components/finser-ui": load("app/_components/finser-ui.tsx"),
  "@/app/_components/finser-side-panel": { default: ({ children }) => children },
  "@/lib/credit-display-number": { creditDisplayNumber: item => item.folio },
  "@/lib/credit-factory": { PAYMENT_FREQUENCY_OPTIONS: [] },
  "next/link": { default: () => null },
};
for (const [layout, path] of [
  ["nominal", "app/dashboard/aprobaciones/approval-evidence-workspace.tsx"],
  ["compartida", "app/revision-creditos/shared-approval-workspace.tsx"],
]) {
  const Workspace = load(path, dependencies).default;
  const render = (manualSaleAuthorized, selectedId = 1) => renderToStaticMarkup(React.createElement(Workspace, {
    query: "", items: [], selectedId, view: "pending",
    detail: {
      id: 1, folio: "QA-1", manualSaleAuthorized, score: null, scoreLabel: "Sin información",
      review: { status: "PENDING", required: true }, capabilities: {}, document: { available: false },
      canApprove: false, blockingReasons: ["Falta la firma"],
    },
    approvalPanel: React.createElement("button", { disabled: true }, "Falta la firma"),
  }));

  test("la vista " + layout + " distingue la autorización de Central del OK y conserva los bloqueos", () => {
    const html = render(true);
    assert.ok(html.includes(label));
    assert.match(html, /Pendiente/);
    assert.match(html, /<dt>Score<\/dt><dd>Sin información<\/dd>/);
    assert.match(html, /<button disabled="">Falta la firma<\/button>/);
    assert.doesNotMatch(html, /Aprobación vigente|DataCrédito aprobado/i);
    for (const flag of [false, undefined, "true"]) assert.ok(!render(flag).includes(label));
    assert.ok(!render(true, 2).includes(label), "el distintivo no pertenece al siguiente expediente");
  });
}

test("la confirmación de liquidación no envía una autorización desde el cliente", async () => {
  let body;
  const client = load("app/dashboard/aprobaciones/approval-client.ts", {}, {
    fetch: async (_, options) => {
      body = JSON.parse(options.body);
      return Response.json({ ok: true });
    },
  });
  await client.approveCreditReview(1, 3, "hash", "grabacion");
  assert.deepEqual(body, { revision: 3, reviewHash: "hash", recordingId: "grabacion" });
});
