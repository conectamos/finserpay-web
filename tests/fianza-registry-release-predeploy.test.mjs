import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { claimsReleaseDatabaseUrl, verifyClaimsRelease } from "../scripts/verify-fianza-registry-release.mjs";

const env = {
  FINSER_CLAIMS_ADMIN_RELEASE: "1", FINSER_CLAIMS_ADMIN_BATCH_ID: "SYNTHETIC-LOT",
  FINSER_CLAIMS_ADMIN_ORIGIN: "https://finserpay.example",
  DATABASE_URL: "postgresql://owner:isolated@db.example:5432/example",
  FINSER_CLAIMS_DATABASE_URL: "postgresql://finser_claims_runtime:isolated@db.example:5432/example",
};

test("predeploy stops before general hooks for a malformed or unmatched commit flag", () => {
  const filename = fileURLToPath(new URL("../scripts/railway-predeploy.mjs", import.meta.url));
  for (const commit of ["bad-commit", "b".repeat(40)]) {
    const result = spawnSync(process.execPath, [filename], { encoding: "utf8", env: {
      FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: commit, RAILWAY_GIT_COMMIT_SHA: "a".repeat(40),
    } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /commit autorizado/);
  }
  const matched = spawnSync(process.execPath, [filename], { encoding: "utf8", env: {
    FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT: "a".repeat(40), RAILWAY_GIT_COMMIT_SHA: "a".repeat(40),
  } });
  assert.notEqual(matched.status, 0);
  assert.match(matched.stderr, /Configuración de publicación administrativa incompleta/);
});

test("the release verifier refuses the principal role, another database and ambiguous connection arguments", () => {
  assert.equal(claimsReleaseDatabaseUrl(env), env.FINSER_CLAIMS_DATABASE_URL);
  for (const url of [undefined, env.DATABASE_URL, env.FINSER_CLAIMS_DATABASE_URL + "?host=another.example",
    env.FINSER_CLAIMS_DATABASE_URL.replace("/example", "/other")]) {
    assert.throws(() => claimsReleaseDatabaseUrl({ ...env, FINSER_CLAIMS_DATABASE_URL: url }), /conexión administrativa/i);
  }
});

function syntheticClient({ badWrites = false, excluded = 1 } = {}) {
  const calls = [];
  const names = ["fianza_claim_registry", "fianza_claim_event", "fianza_claim_credit_identity", "fianza_claim_portfolio_cross"];
  const triggers = ["fianza_claim_event_protect_changes", "fianza_claim_event_protect_truncate",
    "fianza_claim_credit_protect_changes", "fianza_claim_credit_protect_truncate",
    "fianza_claim_cross_protect_changes", "fianza_claim_cross_protect_truncate",
    "fianza_claim_registry_protect", "fianza_claim_registry_protect_truncate"];
  const responses = [[], [], [{ rolname: "finser_claims_runtime" }], names.map((relname, index) => ({ relname,
    owner: "owner", can_read: true, can_insert: index === 1, forbidden_table: false, can_update: index === 0,
  })), ["version", "projection_text"].map(attname => ({ relname: names[0], attname })), [{ total: badWrites ? 1 : 0 }],
  triggers.map(tgname => ({ tgname, tgenabled: "O" })), [{ total: 1 }], [], [{ version: 1, loaded_version: 1, load_kind: "IMPORT",
    pending: 43, excluded, lines: 44, identities: 44, bound_lines: 44, events: 2, initial_events: 2, crosses: 1,
    excluded_settled: true }], []];
  return { calls, create: () => ({ connect: async () => undefined,
    end: async () => { calls.push("end"); },
    query: async sql => { calls.push(sql); return { rows: responses.shift() ?? [] }; },
  }) };
}

test("the initial batch and write restrictions are verified read-only before deployment", async () => {
  const valid = syntheticClient();
  assert.deepEqual(await verifyClaimsRelease(env, valid.create), { pending: 43, excluded: 1, identities: 44, crosses: 1 });
  assert.match(valid.calls[0], /READ ONLY/);
  assert.deepEqual(valid.calls.slice(-2), ["COMMIT", "end"]);
  for (const options of [{ badWrites: true }, { excluded: 0 }]) {
    const fixture = syntheticClient(options);
    await assert.rejects(verifyClaimsRelease(env, fixture.create), /permisos de escritura|lote inicial/i);
    assert.deepEqual(fixture.calls.slice(-2), ["ROLLBACK", "end"]);
  }
});

test("schema-only verification retains claims write protections and does not require the initial commercial batch", async () => {
  const changed = syntheticClient({ excluded: 0 });
  const result = await verifyClaimsRelease(env, changed.create, { verifyInitialBatch: false });
  assert.deepEqual(result, { schemaVerified: true });
  assert.match(changed.calls[0], /READ ONLY/);
  assert.ok(changed.calls.some(sql => sql.includes("pg_auth_members")));
  assert.ok(changed.calls.some(sql => sql.includes("pg_trigger")));
  assert.ok(changed.calls.some(sql => sql.includes("pg_constraint")));
  assert.ok(changed.calls.some(sql => sql.includes("Usuario")));
  assert.ok(changed.calls.every(sql => !sql.includes("excluded_settled")));
  assert.deepEqual(changed.calls.slice(-2), ["COMMIT", "end"]);

  const restricted = syntheticClient({ badWrites: true });
  await assert.rejects(verifyClaimsRelease(env, restricted.create, { verifyInitialBatch: false }), /permisos de escritura/i);
  assert.deepEqual(restricted.calls.slice(-2), ["ROLLBACK", "end"]);
  const defaultMode = syntheticClient({ excluded: 0 });
  await assert.rejects(verifyClaimsRelease(env, defaultMode.create), /lote inicial/i);
  assert.ok(defaultMode.calls.some(sql => sql.includes("excluded_settled")));
});
