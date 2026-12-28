import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { selectsAucoCaptureRecoveryRelease, verifyAucoCaptureRecoveryPrerequisites } from "../scripts/verify-auco-admin-review-release.mjs";

const commit = "a".repeat(40);
const holder = "bf8d0d6d3b360fa7a4704fb955291b1fba6fc221";
const env = { FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT: commit, RAILWAY_GIT_COMMIT_SHA: commit,
  FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: holder, WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE: "finser_bienvenida_plan_v4",
  DATABASE_URL: "postgresql://runtime:isolated@db.example:5432/example" };

test("AUCO capture correction is exact, preserves old pins and rejects competing operations", () => {
  assert.equal(selectsAucoCaptureRecoveryRelease(env), true);
  assert.equal(selectsAucoCaptureRecoveryRelease({ ...env, FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT: "" }), false);
  assert.equal(selectsAucoCaptureRecoveryRelease({ ...env, RAILWAY_GIT_COMMIT_SHA: holder }), false);
  for (const patch of [
    { RAILWAY_GIT_COMMIT_SHA: "b".repeat(40) }, { FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT: "bad" },
    { FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: "b".repeat(40) },
    { FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: undefined },
    { FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT: commit }, { FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT: commit },
    { FINSER_MOVIL_COLLECTIONS_LIVE_INSTALL_ENABLED: "true" }, { FINSER_MFIN_DELIVERY_STATUS_STEP5_UPGRADE_ENABLED: "true" },
    { FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED: "true" }, { FINSER_MFIN_ORIGINATION_ACTIVATION_COMMIT: commit },
  ]) assert.throws(() => selectsAucoCaptureRecoveryRelease({ ...env, ...patch }), /AUCO_CAPTURE_RECOVERY_/);
  const source = readFileSync(new URL("../scripts/railway-predeploy.mjs", import.meta.url), "utf8");
  const isolated = source.slice(source.indexOf("if (process.env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT) {"),
    source.indexOf("if (holderAuthorizationReleaseCommit !== undefined)"));
  assert.match(isolated, /verifyClaimsRelease\(process.env, undefined, \{ verifyInitialBatch: false \}\)/);
  for (const check of ["verifyAucoAdminReviewRelease()", "verifyDataCreditoPercentageAuthorizationRelease()",
    "verifyAucoCaptureRecoveryPrerequisites()", "process.exit(0)"]) assert.ok(isolated.includes(check), check);
  assert.doesNotMatch(isolated, /ensure-credit-holder-authorization-schema|installWelcomeV3Templates/);
});

function syntheticClient(holder = { immutable: true, restricted: true, validated: true }, welcome = { ready: true, indexed: true }) {
  const calls = [];
  return { calls, create: () => ({ connect: async () => undefined, end: async () => { calls.push("end"); },
    query: async sql => {
      calls.push(sql);
      return { rows: sql.includes("AS immutable") ? [holder] : sql.includes("AS indexed") ? [welcome] : [] };
    } }) };
}

test("holder and welcome metadata are verified read-only and failed verification rolls back", async () => {
  const proof = syntheticClient();
  await verifyAucoCaptureRecoveryPrerequisites(env, proof.create);
  assert.match(proof.calls[0], /READ ONLY/);
  assert.ok(proof.calls.slice(2, -2).every(sql => /^SELECT/.test(sql) && !/\b(ALTER|INSERT|UPDATE|DELETE|TRUNCATE|CREATE|DROP)\b/.test(sql)));
  assert.match(proof.calls[2], /pg_trigger/);
  assert.match(proof.calls[3], /pg_index/);
  assert.deepEqual(proof.calls.slice(-2), ["COMMIT", "end"]);
  for (const fixture of [syntheticClient({ immutable: false }), syntheticClient(undefined, { ready: false, indexed: true }),
    syntheticClient(undefined, { ready: true, indexed: false })]) {
    await assert.rejects(verifyAucoCaptureRecoveryPrerequisites(env, fixture.create), /modo lectura/);
    assert.deepEqual(fixture.calls.slice(-2), ["ROLLBACK", "end"]);
  }
});
