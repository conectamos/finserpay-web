import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { earlyRequeryProtectionSql } from "../scripts/ensure-datacredito-early-requery-schema.mjs";
import { selectsCarteraPerformanceRelease, verifyCarteraPerformanceRelease } from "../scripts/verify-cartera-performance-release.mjs";

const cartera = "a".repeat(40);
const voice = "b".repeat(40);
const score = "c".repeat(40);
const env = {
  FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT: cartera,
  FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT: voice,
  FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT: score,
  RAILWAY_GIT_COMMIT_SHA: cartera,
  DATABASE_URL: "postgresql://fixture@127.0.0.1/test",
};

const setupSql = readFileSync(new URL("../scripts/setup-datacredito.sql", import.meta.url), "utf8");
const protection = earlyRequeryProtectionSql(setupSql).body;

test("Cartera exige su commit exacto y conserva los selectores anteriores", () => {
  assert.equal(selectsCarteraPerformanceRelease({}), false);
  assert.equal(selectsCarteraPerformanceRelease(env), true);
  assert.equal(selectsCarteraPerformanceRelease({ ...env, FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT: voice }), true);
  assert.throws(() => selectsCarteraPerformanceRelease({ ...env, FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT: cartera }), /COMPETING_RELEASE/);
  assert.throws(() => selectsCarteraPerformanceRelease({ ...env, FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT: cartera }), /COMPETING_RELEASE/);
  assert.equal(selectsCarteraPerformanceRelease({ ...env, RAILWAY_GIT_COMMIT_SHA: voice }), false);
  assert.equal(selectsCarteraPerformanceRelease({ ...env, RAILWAY_GIT_COMMIT_SHA: score }), false);
  assert.throws(() => selectsCarteraPerformanceRelease({ ...env, RAILWAY_GIT_COMMIT_SHA: "d".repeat(40) }), /RELEASE_COMMIT/);
  assert.throws(() => selectsCarteraPerformanceRelease({ ...env, FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT: "invalid" }), /RELEASE_COMMIT/);
  assert.throws(() => selectsCarteraPerformanceRelease({ ...env, FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT: cartera }), /COMPETING_RELEASE/);
});

test("la verificación de Cartera es exclusivamente de lectura y falla ante cambios de la protección", async () => {
  for (const valid of [true, false]) {
    const statements = [];
    let disconnected = false;
    const createClient = () => ({
      connect: async () => {},
      end: async () => { disconnected = true; },
      query: async statement => {
        statements.push(statement);
        if (statement.includes("SELECT prosrc")) return { rows: [{ body: valid ? protection : "changed" }] };
        if (statement.includes("AS ready")) return { rows: [{ ready: true }] };
        return { rows: [] };
      },
    });
    if (valid) await verifyCarteraPerformanceRelease(env, createClient);
    else await assert.rejects(verifyCarteraPerformanceRelease(env, createClient), /modo lectura/);
    assert.equal(statements[0], "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    assert.equal(statements.at(-1), valid ? "COMMIT" : "ROLLBACK");
    assert.ok(disconnected);
    assert.ok(statements.every(sql => /^(BEGIN|SET LOCAL|SELECT|WITH|COMMIT|ROLLBACK)\b/i.test(sql.trim())));
    if (valid) {
      assert.ok(statements.some(sql => sql.includes('FROM public."Credito" LIMIT 0')));
      assert.ok(statements.some(sql => sql.includes('FROM public."GastoCartera" LIMIT 0')));
    }
    assert.ok(!statements.some(sql => /^\s*(CREATE|ALTER|GRANT|INSERT|UPDATE|DELETE)\b/i.test(sql)));
  }
});

test("el predeploy exacto de Cartera solo llama verificaciones y termina antes de voz y DataCredito", t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cartera-predeploy-test-"));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith("cartera-predeploy-test-"));
    rmSync(root, { recursive: true, force: true });
  });
  const entry = path.join(root, "railway-predeploy.mjs");
  copyFileSync(new URL("../scripts/railway-predeploy.mjs", import.meta.url), entry);
  writeFileSync(path.join(root, "verify-cartera-performance-release.mjs"), `
    export function selectsCarteraPerformanceRelease(){return true}
    export async function verifyCarteraPerformanceRelease(){console.log("cartera checked")}
  `);
  writeFileSync(path.join(root, "verify-fianza-registry-release.mjs"), 'export async function verifyClaimsRelease(){console.log("claims checked")}');
  writeFileSync(path.join(root, "verify-auco-admin-review-release.mjs"), 'export async function verifyAucoAdminReviewRelease(){console.log("auco checked")}');
  // The voice and other installation modules are deliberately absent.
  const output = execFileSync(process.execPath, [entry], {
    env: { ...env, FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT: voice,
      FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT: "e".repeat(40), FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE: "activate" },
    encoding: "utf8",
  });
  assert.match(output, /claims checked\r?\nauco checked\r?\ncartera checked/);
});
