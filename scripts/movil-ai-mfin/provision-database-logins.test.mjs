import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createScramVerifier, installDedicatedLogins, readDedicatedLoginPlan } from "./provision-database-logins.mjs";

const owner = "postgresql://owner:owner-only@postgres.railway.internal:5432/railway";
const scopes = [
  ["FINSER_MFIN_RUNTIME", "finser_mfin_runtime_login", "finser_movil_capture_runtime"],
  ["FINSER_MFIN_WRITER", "finser_mfin_writer_login", "finser_movil_institutional_writer"],
  ["FINSER_MFIN_PRINCIPAL_PROVISIONER", "finser_mfin_provisioner_login", "finser_movil_principal_provisioner"],
  ["FINSER_MFIN_PROVIDER_RECEIPT_WRITER", "finser_mfin_receipt_writer_login", "finser_movil_provider_receipt_writer"],
];
const environment = () => {
  const e = { FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED: "true" };
  for (const [prefix, login] of scopes) {
    e[prefix + "_LOGIN_ROLE"] = login;
    e[prefix + "_DATABASE_URL"] =
      `postgresql://${login}:${randomBytes(32).toString("base64url")}@postgres.railway.internal:5432/railway`;
  }
  return e;
};

test("credentials are independent and pinned to the same database; no plaintext in plan", () => {
  const env = environment();
  const plan = readDedicatedLoginPlan(env, owner);
  assert.equal(plan.length, 4);
  for (const entry of plan) {
    assert.match(entry.verifier, /^SCRAM-SHA-256\$4096:/);
    assert.equal("password" in entry, false);
  }
  assert.throws(() => readDedicatedLoginPlan({ ...env, FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED: "false" }, owner));
  assert.throws(() => readDedicatedLoginPlan({
    ...env, FINSER_MFIN_RUNTIME_DATABASE_URL: env.FINSER_MFIN_RUNTIME_DATABASE_URL.replace("postgres.railway.internal", "other.example"),
  }, owner));
  assert.throws(() => createScramVerifier("weak"));
});

test("creates only restricted login roles and does not recreate or rotate existing roles", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  for (const [, , group] of scopes) await db.exec(`CREATE ROLE "${group}" NOLOGIN`);
  const plan = readDedicatedLoginPlan(environment(), owner);
  const apply = () => db.transaction(tx => installDedicatedLogins(tx, plan));
  assert.deepEqual(await apply(), { created: 4, dedicatedRoles: 4, verified: true });
  assert.deepEqual(await apply(), { created: 0, dedicatedRoles: 4, verified: true });
  const row = await db.query("SELECT rolinherit,rolsuper,rolbypassrls FROM pg_roles WHERE rolname='finser_mfin_runtime_login'");
  assert.deepEqual(row.rows[0], { rolinherit: false, rolsuper: false, rolbypassrls: false });
});
