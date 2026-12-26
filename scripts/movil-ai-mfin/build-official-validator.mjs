import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";

const sourceUrl = new URL("../../lib/credit-client-validation.ts", import.meta.url);
const artifactUrl = new URL("./official-credit-client-validation.cjs", import.meta.url);
const source = readFileSync(sourceUrl, "utf8").replaceAll("\r\n", "\n");
const result = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
  fileName: "credit-client-validation.ts",
  reportDiagnostics: true,
});
assert.ok(!result.diagnostics?.some(item => item.category === ts.DiagnosticCategory.Error));

// The financial runtime loads only these standalone, hash-verified bytes.
const compilerModule = { exports: {} };
const compiled = compileFunction(result.outputText, ["exports", "module"], {
  filename: "official-credit-client-validation.cjs",
});
compiled(compilerModule.exports, compilerModule);
assert.equal(typeof compilerModule.exports.validateCreditClientForm, "function");

const artifact = Buffer.from(result.outputText, "utf8");
writeFileSync(artifactUrl, artifact);
console.log(JSON.stringify({
  sha256: createHash("sha256").update(artifact).digest("hex"),
  sourceSha256: createHash("sha256").update(source).digest("hex"),
  bytes: artifact.byteLength,
}));
