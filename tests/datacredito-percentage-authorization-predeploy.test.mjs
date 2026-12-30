import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ensureDataCreditoPercentageAuthorizationSchema, percentageControlSql, verifyDataCreditoPercentageAuthorizationRelease } from "../scripts/ensure-datacredito-percentage-authorization-schema.mjs";
import { ensureDataCreditoEarlyRequerySchema, earlyRequeryControlSql, earlyRequeryProtectionSql, upgradeDataCreditoEarlyRequeryProtection } from "../scripts/ensure-datacredito-early-requery-schema.mjs";

const sha = "a".repeat(40);
const env = { DATABASE_URL: "postgresql://runtime:isolated@db.example:5432/example" };

function isolatedPredeploy(t) {
  const dir = mkdtempSync(join(tmpdir(), "percentage-predeploy-"));
  mkdirSync(join(dir, "movil-ai-mfin"));
  const files = {
    "movil-ai-mfin/install-collections-live.mjs": `console.log('sara imported');
      export async function upgradeSaraNaturalConversation() {
        console.log('sara selected');
      }
      export async function upgradeSaraDaptaDialogue() {
        console.log('dialogue selected');
      }
      export async function upgradeSaraOpaqueBirthyearRelease() {
        console.log('opaque identity selected');
      }
      export async function upgradeSaraPaymentProofRelease() {
        console.log('payment proof selected');
      }`,
    "verify-fianza-registry-release.mjs": `console.log('claims imported');
      export async function verifyClaimsRelease(_env, _client, options) {
        if (process.env.FAIL_CLAIMS) throw Error('claims failed');
        if (options?.verifyInitialBatch !== false) throw Error('expected claims schema verification only');
        console.log('claims verified');
      }`,
    "verify-auco-admin-review-release.mjs": `console.log('auco imported');
      export async function verifyAucoAdminReviewRelease() {
        if (process.env.FAIL_AUCO) throw Error('auco failed');
        console.log('auco verified');
      }`,
    "ensure-datacredito-percentage-authorization-schema.mjs": `console.log('percentage imported');
      export async function ensureDataCreditoPercentageAuthorizationSchema() {
        if (process.env.FAIL_SCHEMA) throw Error('percentage failed');
        console.log('percentage prepared');
      }
      export async function verifyDataCreditoPercentageAuthorizationRelease() {
        if (process.env.FAIL_SCHEMA) throw Error('percentage failed');
        console.log('percentage verified');
      }`,
    "ensure-datacredito-early-requery-schema.mjs": `console.log('requery imported');
      export async function ensureDataCreditoEarlyRequerySchema() {
        if (process.env.FAIL_REQUERY) throw Error('requery failed');
        console.log('requery prepared');
      }
      export async function upgradeDataCreditoEarlyRequeryProtection() {
        if (process.env.FAIL_REQUERY) throw Error('requery failed');
        console.log('requery protection upgraded');
      }`,
    "ensure-aliado-redescuento-schema.mjs": "throw Error('unexpected financial hook');",
    "ensure-datacredito-schema.mjs": "throw Error('unexpected full DataCredito migration');",
    "register-authorized-historical-annulment.mjs": "throw Error('unexpected historical financial hook');",
    "ensure-credit-holder-authorization-schema.mjs": `if (process.env.FAIL_HOLDER_SCHEMA) throw Error('holder schema failed');
      console.log('holder schema prepared');`,
  };
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  const filename = join(dir, "railway-predeploy.mjs");
  copyFileSync(new URL("../scripts/railway-predeploy.mjs", import.meta.url), filename);
  t.after(() => {
    for (const name of Object.keys(files)) unlinkSync(join(dir, name));
    rmdirSync(join(dir, "movil-ai-mfin"));
    unlinkSync(filename);
    rmdirSync(dir);
  });
  return overrides => spawnSync(process.execPath, [filename], { encoding: "utf8", env: {
    FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: sha,
    FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "b".repeat(40),
    FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "c".repeat(40),
    FINSERPAY_APPLY_HISTORICAL_ANNULMENT_20261211: "1",
    RAILWAY_GIT_COMMIT_SHA: sha,
    ...overrides,
  } });
}

test("holder authorization release requires the exact SHA and never enters prior pinned release branches", t => {
  const run = isolatedPredeploy(t);
  const prior = { FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT: "b".repeat(40),
    FINSER_MFIN_ORIGINATION_SCHEMA_INSTALL_COMMIT: "c".repeat(40) };
  const expected = { ...prior, FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: sha };
  const result = run(expected);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ["holder schema prepared",
    "Esquema de autorizaciones del titular preparado. Ejecuciones financieras bloqueadas."]);
  for (const commit of ["", "bad-sha", "d".repeat(40)]) {
    const invalid = run({ ...expected, FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: commit });
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /commit autorizado/);
  }
  const failed = run({ ...expected, FAIL_HOLDER_SCHEMA: "1" });
  assert.notEqual(failed.status, 0);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /holder schema failed/);
});

test("percentage release fails closed on a missing, malformed or unrelated SHA and invalid prior pins", t => {
  const run = isolatedPredeploy(t);
  for (const overrides of [
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "d".repeat(40) },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "" },
    { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "" },
    { RAILWAY_GIT_COMMIT_SHA: "" },
  ]) {
    const result = run(overrides);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /commit autorizado/);
    assert.equal(result.stdout, "");
  }
});

test("the exact commit prepares percentage only after claims and AUCO in order, with fail-closed verification", t => {
  const run = isolatedPredeploy(t);
  const result = run({});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/).slice(0, 6), [
    "claims imported", "claims verified", "auco imported", "auco verified", "percentage imported", "percentage prepared",
  ]);
  assert.match(result.stdout, /Ejecuciones financieras bloqueadas/);

  for (const [flag, lastLine] of [["FAIL_CLAIMS", "claims imported"], ["FAIL_AUCO", "auco imported"], ["FAIL_SCHEMA", "percentage imported"]]) {
    const failed = run({ [flag]: "1" });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout.trim().split(/\r?\n/).at(-1), lastLine);
    assert.doesNotMatch(failed.stdout, /Ejecuciones financieras bloqueadas/);
  }
});

test("AUCO contact release checks all three installed schemas and never installs percentage or runs financial hooks", t => {
  const run = isolatedPredeploy(t);
  const aucoCommit = "d".repeat(40);
  const settings = { RAILWAY_GIT_COMMIT_SHA: aucoCommit, FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: aucoCommit };
  const result = run(settings);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/).slice(0, 6), [
    "claims imported", "claims verified", "auco imported", "auco verified", "percentage imported", "percentage verified",
  ]);
  assert.match(result.stdout, /Ejecuciones financieras bloqueadas/);
  assert.doesNotMatch(result.stdout, /percentage prepared/);

  for (const [flag, lastLine] of [["FAIL_CLAIMS", "claims imported"], ["FAIL_AUCO", "auco imported"], ["FAIL_SCHEMA", "percentage imported"]]) {
    const failed = run({ ...settings, [flag]: "1" });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout.trim().split(/\r?\n/).at(-1), lastLine);
    assert.doesNotMatch(failed.stdout, /Ejecuciones financieras bloqueadas|percentage prepared/);
  }

  for (const override of [
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "" },
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "e".repeat(40) },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "" },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: aucoCommit },
    { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "bad-sha" },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "" },
    { RAILWAY_GIT_COMMIT_SHA: "f".repeat(40) },
  ]) {
    const invalid = run({ ...settings, ...override });
    assert.notEqual(invalid.status, 0);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /publicación de contacto AUCO/);
  }
});

test("a stale valid AUCO contact pin preserves an independently authorized existing percentage release", t => {
  const run = isolatedPredeploy(t);
  const existingRelease = run({ FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "e".repeat(40) });
  assert.equal(existingRelease.status, 0, existingRelease.stderr);
  assert.match(existingRelease.stdout, /percentage prepared/);
  assert.doesNotMatch(existingRelease.stdout, /percentage verified/);
  const invalid = run({ FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "bad-sha" });
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, "");
});

test("extracts exactly the marked percentage block and refuses ambiguous or empty markers", () => {
  const block = "-- BEGIN PERCENTAGE CONTROL\nCREATE TABLE example (id int);\n-- END PERCENTAGE CONTROL";
  assert.equal(percentageControlSql("BEGIN;\nUPDATE unrelated SET id=9;\n" + block + "\nCOMMIT;"), "CREATE TABLE example (id int);");
  assert.equal(percentageControlSql(block.replaceAll("\n", "\r\n")), "CREATE TABLE example (id int);");
  for (const invalid of ["", block + "\n" + block, "-- END PERCENTAGE CONTROL\n-- BEGIN PERCENTAGE CONTROL\nSELECT 1;",
    "-- BEGIN PERCENTAGE CONTROL\n-- END PERCENTAGE CONTROL", "-- BEGIN PERCENTAGE CONTROL\nSELECT 1;"]) {
    assert.throws(() => percentageControlSql(invalid), /inequívoco/);
  }
});

function syntheticClient({ ready = true, failMigration = false } = {}) {
  const calls = [];
  return { calls, create: config => {
    assert.equal(config.connectionString, env.DATABASE_URL);
    return {
      connect: async () => undefined,
      end: async () => { calls.push("end"); },
      query: async sql => {
        calls.push(sql);
        if (failMigration && sql.includes('CREATE TABLE IF NOT EXISTS "DataCreditoPercentageAuthorization"')) throw Error("DDL failed");
        return { rows: sql.includes("WITH required_tables") ? [{ ready }] : [] };
      },
    };
  } };
}

test("applies only the percentage schema, under timeouts and one transaction, checks the catalog and rolls back errors", async () => {
  const source = readFileSync(new URL("../scripts/setup-datacredito.sql", import.meta.url), "utf8");
  const valid = syntheticClient();
  await ensureDataCreditoPercentageAuthorizationSchema(env, valid.create);
  assert.deepEqual(valid.calls.slice(0, 4), ["BEGIN", "SET LOCAL search_path = public", "SET LOCAL lock_timeout = '10s'", "SET LOCAL statement_timeout = '120s'"]);
  assert.equal(valid.calls[4], percentageControlSql(source));
  assert.match(valid.calls[4], /CREATE TABLE IF NOT EXISTS "DataCreditoPercentageAuthorization"/);
  assert.match(valid.calls[5], /FROM public\."DataCreditoPercentageAuthorization" LIMIT 0$/);
  assert.match(valid.calls[6], /tgenabled IN \('O','A'\)/);
  for (const required of ["authorizationSourceSolicitudId", "PercentageAuthorization_protect", "PercentageAttempt_consume_authorization",
    "PercentageDecision_protect", "PercentageAttempt_finish", "PercentageControlAudit_protect", "sourceSolicitudId", "mutationId", "targetSolicitudId", "assessmentId"]) {
    assert.ok(valid.calls[6].includes(required), required);
  }
  assert.deepEqual(valid.calls.slice(-2), ["COMMIT", "end"]);
  for (const options of [{ ready: false }, { failMigration: true }]) {
    const invalid = syntheticClient(options);
    await assert.rejects(ensureDataCreditoPercentageAuthorizationSchema(env, invalid.create), /No fue posible preparar y verificar/);
    assert.deepEqual(invalid.calls.slice(-2), ["ROLLBACK", "end"]);
  }
  await assert.rejects(ensureDataCreditoPercentageAuthorizationSchema({}, () => assert.fail("must not create client")), /incompleta/);
});

test("the early requery release verifies previous pins, uses only the scoped schema and refuses invalid commits", t => {
  const run = isolatedPredeploy(t);
  const configured = { FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: sha,
    FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "d".repeat(40), FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "e".repeat(40) };
  const success = run(configured);
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(success.stdout.trim().split(/\r?\n/).slice(0, 8), [
    "claims imported", "claims verified", "auco imported", "auco verified", "percentage imported", "percentage verified", "requery imported", "requery prepared",
  ]);
  assert.match(success.stdout, /Ejecuciones financieras bloqueadas/);
  assert.doesNotMatch(success.stdout, /percentage prepared/);
  for (const invalid of [
    { FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: "" }, { RAILWAY_GIT_COMMIT_SHA: "f".repeat(40) },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "" }, { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "bad" },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "bad" }, { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "" },
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "bad" }, { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: sha },
  ]) {
    const failed = run({ ...configured, ...invalid });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /commit(?:s)? autorizado(?:s)?/);
    assert.equal(failed.stdout, "");
  }
  for (const [flag, lastLine] of [["FAIL_CLAIMS", "claims imported"], ["FAIL_AUCO", "auco imported"], ["FAIL_SCHEMA", "percentage imported"], ["FAIL_REQUERY", "requery imported"]]) {
    const failed = run({ ...configured, [flag]: "1" });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout.trim().split(/\r?\n/).at(-1), lastLine);
    assert.doesNotMatch(failed.stdout, /Ejecuciones financieras bloqueadas/);
  }
});

test("a stale valid requery pin keeps the independently authorized AUCO contact release and its read-only checks", t => {
  const run = isolatedPredeploy(t);
  const aucoCommit = "d".repeat(40);
  const result = run({ FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: "e".repeat(40),
    FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: aucoCommit, RAILWAY_GIT_COMMIT_SHA: aucoCommit });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /percentage verified/);
  assert.doesNotMatch(result.stdout, /percentage prepared|requery imported/);
  const invalid = run({ FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: "bad-sha",
    FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: aucoCommit, RAILWAY_GIT_COMMIT_SHA: aucoCommit });
  assert.notEqual(invalid.status, 0);
  assert.equal(invalid.stdout, "");
});

test("requery deployment verifies the previous percentage controls and executes only the marked requery block atomically", async () => {
  const source = readFileSync(new URL("../scripts/setup-datacredito.sql", import.meta.url), "utf8");
  const block = earlyRequeryControlSql(source);
  assert.match(block, /CREATE TABLE IF NOT EXISTS "DataCreditoEarlyRequeryAuthorization"/);
  assert.doesNotMatch(block, /CREATE TABLE IF NOT EXISTS "DataCreditoPercentageAuthorization"/);
  for (const invalid of ["", "-- BEGIN INDIVIDUAL EARLY REQUERY\n-- END INDIVIDUAL EARLY REQUERY", source + "\n" + source]) {
    assert.throws(() => earlyRequeryControlSql(invalid), /inequívoco/);
  }
  function client(failure) {
    const calls = [];
    return { calls, create: config => {
      assert.equal(config.connectionString, env.DATABASE_URL);
      return {
        connect: async () => undefined,
        end: async () => { calls.push("end"); },
        query: async sql => {
          calls.push(sql);
          if (failure === "ddl" && sql === block) throw Error("DDL failed");
          if (sql.includes("WITH required_tables")) return { rows: [{ ready: failure !== "percentage" }] };
          if (sql.includes("WITH required_triggers")) return { rows: [{ ready: failure !== "requery" }] };
          return { rows: [] };
        },
      };
    } };
  }
  const valid = client();
  await ensureDataCreditoEarlyRequerySchema(env, valid.create);
  assert.deepEqual(valid.calls.slice(0, 4), ["BEGIN", "SET LOCAL search_path = public", "SET LOCAL lock_timeout = '10s'", "SET LOCAL statement_timeout = '120s'"]);
  assert.match(valid.calls[4], /SELECT .*"sourceSolicitudId"/);
  assert.match(valid.calls[5], /PercentageAuthorization_protect/);
  assert.match(valid.calls[6], /SELECT "percentageSolicitudId", "retainedUntil"/);
  assert.equal(valid.calls[7], block);
  assert.match(valid.calls[8], /FROM public\."DataCreditoEarlyRequeryAuthorization" LIMIT 0$/);
  assert.match(valid.calls[9], /EarlyRequeryAuthorization_consume/);
  assert.match(valid.calls[9], /EarlyRequeryAuthorization_protect/);
  assert.deepEqual(valid.calls.slice(-2), ["COMMIT", "end"]);
  for (const failure of ["percentage", "ddl", "requery"]) {
    const invalid = client(failure);
    await assert.rejects(ensureDataCreditoEarlyRequerySchema(env, invalid.create), /No fue posible preparar y verificar/);
    assert.deepEqual(invalid.calls.slice(-2), ["ROLLBACK", "end"]);
    if (failure === "percentage") assert.ok(!invalid.calls.includes(block));
  }
  await assert.rejects(ensureDataCreditoEarlyRequerySchema({}, () => assert.fail("must not create client")), /incompleta/);
});

test("verifies the percentage authorization schema in a read-only transaction without running DDL", async () => {
  const valid = syntheticClient();
  await verifyDataCreditoPercentageAuthorizationRelease(env, valid.create);
  assert.equal(valid.calls.length, 6);
  assert.deepEqual(valid.calls.slice(0, 2), ["BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "SET LOCAL statement_timeout = '20s'"]);
  assert.match(valid.calls[2], /^SELECT .*\n[\s\S]*FROM public\."DataCreditoPercentageAuthorization" LIMIT 0$/);
  assert.match(valid.calls[3], /WITH required_tables\(name\).*\n[\s\S]*tgenabled IN \('O','A'\)/);
  assert.deepEqual(valid.calls.slice(-2), ["COMMIT", "end"]);
  const invalid = syntheticClient({ ready: false });
  await assert.rejects(verifyDataCreditoPercentageAuthorizationRelease(env, invalid.create), /modo lectura/);
  assert.deepEqual(invalid.calls.slice(-2), ["ROLLBACK", "end"]);
  await assert.rejects(verifyDataCreditoPercentageAuthorizationRelease({}, () => assert.fail("must not create client")), /incompleta/);
});

test("score range release supersedes prior exact installers and fails closed on invalid pins", t => {
  const run = isolatedPredeploy(t);
  const configured = {
    FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT: sha,
    FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "d".repeat(40),
    FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "e".repeat(40),
    FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: "f".repeat(40),
  };
  for (const sara of [
    {},
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: "" },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: "1".repeat(40) },
    { FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT: "2".repeat(40),
      FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT: "3".repeat(40),
      FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT: "4".repeat(40) },
  ]) {
    const result = run({ ...configured, ...sara });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/).slice(0, 6), [
      "claims imported", "claims verified", "auco imported", "auco verified", "requery imported", "requery protection upgraded",
    ]);
    assert.match(result.stdout, /Políticas y ejecuciones financieras bloqueadas/);
  }
  for (const invalid of [
    { FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT: "" }, { RAILWAY_GIT_COMMIT_SHA: "2".repeat(40) },
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "bad" }, { FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: sha },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: sha },
    { FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT: sha },
    { FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT: sha },
    { FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT: sha },
    { FINSER_SARA_RECOVERY_RELEASE_COMMIT: sha },
    { FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT: sha },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: "bad" },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: " " },
    { FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "" },
    { FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT: "" },
    { FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "" },
    { FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT: "" },
    { FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT: "" },
  ]) {
    const failed = run({ ...configured, ...invalid });
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /commit autorizado/);
    assert.equal(failed.stdout, "");
  }
  for (const [flag, lastLine] of [["FAIL_CLAIMS", "claims imported"], ["FAIL_AUCO", "auco imported"], ["FAIL_REQUERY", "requery imported"]]) {
    const failed = run({ ...configured, [flag]: "1" });
    assert.notEqual(failed.status, 0);
    assert.equal(failed.stdout.trim().split(/\r?\n/).at(-1), lastLine);
  }
});

test("a historical score pin leaves the exact Sara release in control without any financial imports", t => {
  const run = isolatedPredeploy(t);
  const result = run({
    FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT: "d".repeat(40),
    FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT: "e".repeat(40),
    FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: sha,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/), ["sara imported", "sara selected"]);
});

test("exact Sara dialogue phases precede historical selectors and reject simultaneous releases",t=>{
  const run=isolatedPredeploy(t);
  const configured={FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT:"d".repeat(40),FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:"e".repeat(40),
    FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:sha};
  for(const phase of ["false","true"]){
    const result=run({...configured,FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:phase});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/),["sara imported","dialogue selected"]);
  }
  for(const key of ["FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT","FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT","FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT"]){
    const result=run({...configured,[key]:sha});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/FINSER_SARA_DAPTA_DIALOGUE_COMPETING_RELEASE/);
    assert.equal(result.stdout,"");
  }
});

test("exact opaque Meta identity release ignores historical pins and rejects simultaneous installers",t=>{
  const run=isolatedPredeploy(t);
  const cfg={FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT:'d'.repeat(40),FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:'e'.repeat(40),
    FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:sha};
  const result=run(cfg);assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/),['sara imported','opaque identity selected']);
  for(const key of ['FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT','FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT','FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT']){
    const conflict=run({...cfg,[key]:sha});assert.notEqual(conflict.status,0);
    assert.match(conflict.stderr,/FINSER_SARA_BIRTHYEAR_OPAQUE_COMPETING_RELEASE/);assert.equal(conflict.stdout,'');
  }
});

test("exact Sara payment-proof release bypasses historical selectors and rejects simultaneous installers",t=>{
  const run=isolatedPredeploy(t);
  const cfg={FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT:'d'.repeat(40),FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:'e'.repeat(40),
    FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:sha};
  const result=run(cfg);assert.equal(result.status,0,result.stderr);
  assert.deepEqual(result.stdout.trim().split(/\r?\n/),['sara imported','payment proof selected']);
  for(const key of ['FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT','FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT','FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT']){
    const conflict=run({...cfg,[key]:sha});assert.notEqual(conflict.status,0);
    assert.match(conflict.stderr,/FINSER_SARA_PAYMENT_PROOF_COMPETING_RELEASE/);assert.equal(conflict.stdout,'');
  }
});

test("score range migration replaces only the existing protector and verifies its installed body", async () => {
  const source = readFileSync(new URL("../scripts/setup-datacredito.sql", import.meta.url), "utf8");
  const protection = earlyRequeryProtectionSql(source);
  assert.match(protection.sql, /^CREATE OR REPLACE FUNCTION "FinserProtectEarlyRequeryAuthorization"/);
  assert.match(protection.body, /POLICY_SCORE_BAND_UNCONFIGURED/);
  assert.doesNotMatch(protection.sql, /CREATE TABLE|DROP TRIGGER|CREATE TRIGGER|UPDATE "DataCreditoAssessment" family/);
  assert.throws(() => earlyRequeryProtectionSql(earlyRequeryControlSql(source)), /inequívoco/);
  function client(failure) {
    const calls = [];
    return { calls, create: config => {
      assert.equal(config.connectionString, env.DATABASE_URL);
      return { connect: async () => undefined, end: async () => { calls.push("end"); }, query: async sql => {
        calls.push(sql);
        if (failure === "ddl" && sql === protection.sql) throw Error("DDL failed");
        if (sql.includes("WITH required_tables")) return { rows: [{ ready: failure !== "percentage" }] };
        if (sql.includes("WITH required_triggers")) return { rows: [{ ready: failure !== "requery" }] };
        if (sql.includes("SELECT prosrc AS body")) return { rows: [{ body: failure === "body" ? "unexpected" : protection.body }] };
        return { rows: [] };
      } };
    } };
  }
  const valid = client();
  await upgradeDataCreditoEarlyRequeryProtection(env, valid.create);
  assert.deepEqual(valid.calls.slice(0, 4), ["BEGIN", "SET LOCAL search_path = public", "SET LOCAL lock_timeout = '10s'", "SET LOCAL statement_timeout = '120s'"]);
  assert.match(valid.calls[7], /EarlyRequeryAuthorization_protect/);
  assert.equal(valid.calls[8], protection.sql);
  assert.match(valid.calls[10], /EarlyRequeryAuthorization_consume/);
  assert.match(valid.calls[11], /SELECT prosrc AS body/);
  assert.deepEqual(valid.calls.slice(-2), ["COMMIT", "end"]);
  for (const failure of ["percentage", "requery", "ddl", "body"]) {
    const invalid = client(failure);
    await assert.rejects(upgradeDataCreditoEarlyRequeryProtection(env, invalid.create), /No fue posible preparar y verificar/);
    assert.deepEqual(invalid.calls.slice(-2), ["ROLLBACK", "end"]);
    if (["percentage", "requery"].includes(failure)) assert.ok(!invalid.calls.includes(protection.sql));
  }
});
