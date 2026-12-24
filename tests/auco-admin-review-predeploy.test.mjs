import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { verifyAucoAdminReviewRelease } from "../scripts/verify-auco-admin-review-release.mjs";

const sha = "a".repeat(40);
const claimsSha = "b".repeat(40);
const env = { DATABASE_URL: "postgresql://runtime:isolated@db.example:5432/example" };

function isolatedPredeploy(t) {
  const dir = mkdtempSync(join(tmpdir(), "auco-predeploy-"));
  const files = {
    "verify-fianza-registry-release.mjs": `console.log('claims imported');
      export async function verifyClaimsRelease() {
        if (process.env.FAIL_CLAIMS) throw Error('claims failed');
        console.log('claims verified');
      }`,
    "verify-auco-admin-review-release.mjs": `console.log('auco imported');
      export async function verifyAucoAdminReviewRelease() { console.log('auco verified'); }`,
    "ensure-aliado-redescuento-schema.mjs": "throw Error('unexpected financial hook');",
  };
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  const filename = join(dir, "railway-predeploy.mjs");
  copyFileSync(new URL("../scripts/railway-predeploy.mjs", import.meta.url), filename);
  t.after(() => {
    for (const name of Object.keys(files)) unlinkSync(join(dir, name));
    unlinkSync(filename);
    rmdirSync(dir);
  });
  return overrides => spawnSync(process.execPath, [filename], { encoding: "utf8", env: {
    FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: sha,
    FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: claimsSha,
    RAILWAY_GIT_COMMIT_SHA: sha,
    ...overrides,
  } });
}

test("an AUCO release flag fails closed before importing any verifier or financial hook", t => {
  const run = isolatedPredeploy(t);
  for (const overrides of [
    { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "c".repeat(40) },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "" },
    { RAILWAY_GIT_COMMIT_SHA: "" },
  ]) {
    const result = run(overrides);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /commit autorizado/);
    assert.equal(result.stdout, "");
  }
});

test("the exact AUCO SHA verifies the configured claims release first, then AUCO, and stops before general hooks", t => {
  const run = isolatedPredeploy(t);
  const result = run({});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/).slice(0, 4), [
    "claims imported", "claims verified", "auco imported", "auco verified",
  ]);
  assert.match(result.stdout, /Ejecuciones financieras bloqueadas/);
  const claimsFailed = run({ FAIL_CLAIMS: "1" });
  assert.notEqual(claimsFailed.status, 0);
  assert.match(claimsFailed.stderr, /claims failed/);
  assert.equal(claimsFailed.stdout.trim(), "claims imported");
});

function syntheticClient({ permissions = true, missingTable = false } = {}) {
  const calls = [];
  return { calls, create: config => {
    assert.equal(config.connectionString, env.DATABASE_URL);
    return {
      connect: async () => undefined,
      end: async () => { calls.push("end"); },
      query: async sql => {
        calls.push(sql);
        if (missingTable && sql.includes('FROM public."AucoFactoryAudit"')) throw Error("missing table");
        return { rows: sql.includes("AS ready") ? [{ ready: permissions }] : [] };
      },
    };
  } };
}

test("AUCO checks installed columns and privileges under a read-only transaction without reading customer rows", async () => {
  const fixture = syntheticClient();
  await verifyAucoAdminReviewRelease(env, fixture.create);
  assert.match(fixture.calls[0], /READ ONLY/);
  const checks = fixture.calls.slice(2, -2);
  assert.ok(checks.slice(0, -1).every(query => /^SELECT .* LIMIT 0$/.test(query)));
  for (const table of ["AucoFactoryProcess", "AucoFactoryAudit", "AucoWebhookInbox", "CreditoBorrador",
    "AucoApprovalReissue", "AucoApprovalReissueAudit", "AucoApprovalCallSeal", "AucoApprovalCallContinuation"]) {
    assert.ok(checks.some(query => query.includes(`public."${table}"`)), table);
  }
  assert.match(checks.at(-1), /has_column_privilege/);
  assert.deepEqual(fixture.calls.slice(-2), ["COMMIT", "end"]);
  for (const options of [{ permissions: false }, { missingTable: true }]) {
    const invalid = syntheticClient(options);
    await assert.rejects(verifyAucoAdminReviewRelease(env, invalid.create), /modo lectura/);
    assert.deepEqual(invalid.calls.slice(-2), ["ROLLBACK", "end"]);
  }
  await assert.rejects(verifyAucoAdminReviewRelease({}, () => assert.fail("must not create client")), /incompleta/);
});
