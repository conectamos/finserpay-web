import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { principalApprovalBytes } from "./provision-principal.mjs";
import { readInstallPrincipalGrant, verifyAndRegisterInstallPrincipal } from "./register-principal-on-install.mjs";
import { verifySchemaInstallEnvironment } from "./install-schema.mjs";

const now = new Date("2026-12-26T16:00:00.000Z");
const ownerUrl = "postgresql://owner:fixture@postgres.railway.internal:5432/railway";
const ca = "synthetic pinned public CA";
const approver = generateKeyPairSync("ed25519");
const testGrant = {
  operation: "register",
  revision: "e2367aa4a73669339538b9bff38c9115738452f5",
  issuedAt: "2026-12-26T15:59:00.000Z",
  principalRef: "MFIN-O-" + "c".repeat(32),
  authorizationDigest: "a".repeat(64),
  caseRef: "MFIN-" + "d".repeat(32),
  scope: { allyId: 10, sedeId: 20, userId: 30, sellerId: 40 },
  accessSedeId: 50,
  keyId: "fixture-continuation",
  fingerprint: "b".repeat(64),
  validFrom: "2026-12-26T15:58:00.000Z",
  validUntil: "2026-12-26T17:00:00.000Z",
  authorizedUntil: "2026-12-26T18:00:00.000Z",
};

const signed = grant => ({
  grant,
  signature: sign(null, principalApprovalBytes(grant), approver.privateKey).toString("base64url"),
});
const provisioner = "finser_mfin_provisioner_login";
const runtime = "finser_mfin_runtime_login";
const url = login => `postgresql://${login}:fixture@postgres.railway.internal:5432/railway`;
const fixtureEnv = {
  FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED: "true",
  FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED: "true",
  FINSER_MFIN_INSTALL_APPROVER_PUBLIC_KEY_PEM: approver.publicKey.export({ type: "spki", format: "pem" }),
  FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_ID: testGrant.keyId,
  FINSER_MFIN_PROVISIONED_CONTINUATION_KEY_SHA256: testGrant.fingerprint,
  FINSER_MFIN_SCHEMA_PRINCIPAL_GRANT_JSON: JSON.stringify(signed(testGrant)),
  FINSER_MFIN_PRINCIPAL_PROVISIONER_LOGIN_ROLE: provisioner,
  FINSER_MFIN_PRINCIPAL_PROVISIONER_DATABASE_URL: url(provisioner),
  FINSER_MFIN_RUNTIME_LOGIN_ROLE: runtime,
  FINSER_MFIN_RUNTIME_DATABASE_URL: url(runtime),
};
const verified = () => readInstallPrincipalGrant(fixtureEnv, now);
const expectedPrincipal = {
  actorRef: testGrant.principalRef,
  scope: { ...testGrant.scope, role: "seller" },
  fingerprint: testGrant.fingerprint,
  validUntil: testGrant.validUntil,
};

function fixtureClient(options = {}) {
  const clients = [];
  const createClient = config => {
    const connection = { config, calls: [], closed: false };
    clients.push(connection);
    return {
      async connect() {
        if (options.connectError === config.user) throw new Error("synthetic handshake failure");
      },
      async query(sql, params) {
        connection.calls.push({ sql, params });
        if (sql.includes("pg_stat_ssl")) {
          return { rows: [{
            login: config.user,
            database: "railway",
            encrypted: true,
            ...options.identity?.[config.user],
          }] };
        }
        if (sql.startsWith("SET ROLE ")) return { rows: [] };
        if (sql.includes("pg_has_role")) {
          return { rows: [{ role: "finser_movil_principal_provisioner", member: true, limited: true, ...options.role }] };
        }
        if (sql.includes("register_institutional_principal")) {
          return { rows: [{ changed: options.changed ?? true }] };
        }
        if (sql.includes("current_institutional_principal")) {
          return { rows: [{ value: Object.hasOwn(options, "principal") ? options.principal : expectedPrincipal }] };
        }
        assert.fail("Unexpected SQL: " + sql);
      },
      async end() { connection.closed = true; },
    };
  };
  return { clients, createClient };
}

function run(fixture, overrides = {}) {
  return verifyAndRegisterInstallPrincipal({
    env: fixtureEnv, ownerUrl, ca, grant: verified(),
    createClient: fixture.createClient, clock: () => now, ...overrides,
  });
}

test("principal registration requires an explicit bootstrap stage and all operational gates remain off", async () => {
  for (const disabled of [undefined, "false", "TRUE"]) {
    const env = { ...fixtureEnv, FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED: disabled };
    assert.equal(readInstallPrincipalGrant(env, now), null);
    const fixture = fixtureClient();
    assert.equal(await run(fixture, { grant: null, env }), null);
    assert.equal(fixture.clients.length, 0);
  }
  assert.throws(() => readInstallPrincipalGrant({ ...fixtureEnv, FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED: "false" }, now));
  assert.throws(() => readInstallPrincipalGrant({ ...fixtureEnv, FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED: "true" }, now));
  const commit = "a".repeat(40);
  const install = {
    ...fixtureEnv,
    FINSER_MFIN_SCHEMA_INSTALL_COMMIT: commit,
    RAILWAY_GIT_COMMIT_SHA: commit,
    RAILWAY_PROJECT_ID: "553ba125-2eaa-426a-9dba-f410db05d70c",
    RAILWAY_ENVIRONMENT_ID: "80287179-736d-4d4e-85c1-69630c0ee732",
    RAILWAY_SERVICE_ID: "1c3af6e8-656e-4746-b097-9f046de1303e",
  };
  assert.equal(verifySchemaInstallEnvironment(install), commit);
  for (const gate of [
    "FINSER_MFIN_CAPTURE_ENABLED", "FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED",
    "FINSER_MFIN_VERIFIED_RESULTS_ENABLED", "FINSER_MFIN_CALLBACKS_ENABLED",
    "FINSER_MFIN_OUTBOX_POLL_ENABLED", "FINSER_MOVIL_CONTINUATION_ENABLED",
    "FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED", "FINSER_MFIN_PREEXISTING_RETURN_ENABLED",
    "FINSER_MFIN_PREEXISTING_QUOTE_ENABLED", "FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED",
  ]) assert.throws(() => verifySchemaInstallEnvironment({ ...install, [gate]: "true" }), gate);
});

test("signed grant is bound to approved continuation credential, scope, and expiry", () => {
  const grant = verified();
  assert.deepEqual(grant, testGrant);
  assert.ok(Object.isFrozen(grant) && Object.isFrozen(grant.scope));
  const tampered = signed(testGrant);
  tampered.grant = { ...testGrant, scope: { ...testGrant.scope, sellerId: 999 } };
  for (const json of [
    JSON.stringify(tampered),
    JSON.stringify(signed({ ...testGrant, issuedAt: "2026-12-26T15:40:00.000Z" })),
    JSON.stringify(signed({ ...testGrant, validUntil: now.toISOString() })),
    JSON.stringify(signed({ ...testGrant, validUntil: "2026-12-26T19:00:00.000Z" })),
    JSON.stringify(signed({ ...testGrant, keyId: "wrong-key" })),
    JSON.stringify(signed({ ...testGrant, fingerprint: "0".repeat(64) })),
    JSON.stringify(signed({ ...testGrant, scope: { ...testGrant.scope, sellerId: 0 } })),
    "x".repeat(8193),
  ]) assert.throws(() => readInstallPrincipalGrant({ ...fixtureEnv, FINSER_MFIN_SCHEMA_PRINCIPAL_GRANT_JSON: json }, now));
});

test("both dedicated clients verify TLS and SQL identity and read back the exact current principal", async () => {
  const fixture = fixtureClient();
  assert.deepEqual(await run(fixture), { principalRegistered: true, currentVerified: true, scopeVerified: true });
  assert.equal(fixture.clients.length, 2);
  for (const client of fixture.clients) {
    assert.deepEqual(client.config.ssl, { ca, rejectUnauthorized: true });
    assert.equal(client.config.host, "postgres.railway.internal");
    assert.equal(client.config.port, 5432);
    assert.equal(client.config.database, "railway");
    assert.equal(client.config.password, "fixture");
    assert.equal(Object.hasOwn(client.config, "connectionString"), false);
    assert.match(client.calls[0].sql, /pg_stat_ssl/);
    assert.equal(client.closed, true);
  }
  const [writer, reader] = fixture.clients;
  assert.equal(writer.config.user, provisioner);
  assert.equal(reader.config.user, runtime);
  assert.equal(writer.calls[1].sql, "SET ROLE finser_movil_principal_provisioner");
  assert.equal(reader.calls[1].sql, "SET ROLE finser_movil_capture_runtime");
  assert.equal(writer.calls.length, 4);
  assert.equal(reader.calls.length, 3);
  assert.match(writer.calls[2].sql, /pg_has_role/);
  assert.match(writer.calls[3].sql, /register_institutional_principal/);
  assert.deepEqual(writer.calls[3].params, [
    testGrant.principalRef, testGrant.keyId, testGrant.fingerprint, testGrant.caseRef,
    10, 20, 30, 40, 50,
    testGrant.validFrom, testGrant.validUntil, testGrant.authorizedUntil, testGrant.authorizationDigest,
  ]);
  assert.match(reader.calls[2].sql, /current_institutional_principal/);
  assert.deepEqual(reader.calls[2].params, [testGrant.principalRef, testGrant.keyId, testGrant.caseRef, now.toISOString()]);
});

test("missing CA, stale verified grant or unsigned grant cannot write", async () => {
  for (const overrides of [
    { ca: undefined },
    { clock: () => new Date("2026-12-26T16:15:01.000Z") },
    { clock: () => new Date(testGrant.validUntil) },
    { grant: { ...verified() } },
  ]) {
    const fixture = fixtureClient();
    await assert.rejects(run(fixture, overrides));
    assert.equal(fixture.clients.flatMap(client => client.calls).filter(call => call.sql.includes("register_institutional_principal")).length, 0);
  }
});

test("wrong role, credential, host, database or URL TLS override is rejected", async () => {
  const key = "FINSER_MFIN_PRINCIPAL_PROVISIONER_DATABASE_URL";
  for (const patch of [
    { FINSER_MFIN_PRINCIPAL_PROVISIONER_LOGIN_ROLE: runtime },
    { [key]: url(runtime) },
    { [key]: url(provisioner).replace(":fixture@", "@") },
    { [key]: url(provisioner).replace("postgres.railway.internal", "another.railway.internal") },
    { [key]: url(provisioner).replace("postgres.railway.internal", "example.invalid") },
    { [key]: url(provisioner).replace(":5432/", ":5431/") },
    { [key]: url(provisioner).replace("/railway", "/other") },
    { [key]: url(provisioner) + "?sslmode=disable" },
    { [key]: url(provisioner) + "#override" },
  ]) {
    const fixture = fixtureClient();
    await assert.rejects(run(fixture, { env: { ...fixtureEnv, ...patch } }));
    assert.equal(fixture.clients.length, 0);
  }
});

test("failed TLS or unexpected database identity and privileged provisioner never register", async () => {
  for (const settings of [
    { connectError: provisioner },
    { identity: { [provisioner]: { encrypted: false } } },
    { identity: { [provisioner]: { login: runtime } } },
    { identity: { [provisioner]: { database: "other" } } },
    { role: { limited: false } },
    { role: { member: false } },
  ]) {
    const fixture = fixtureClient(settings);
    await assert.rejects(run(fixture));
    assert.equal(fixture.clients.length, 1);
    assert.equal(fixture.clients[0].closed, true);
    assert.equal(fixture.clients[0].calls.some(call => call.sql.includes("register_institutional_principal")), false);
  }
});

test("the result stays unverified for missing, wrong, or expired principal and failed runtime TLS", async () => {
  for (const settings of [
    { principal: null },
    { principal: { ...expectedPrincipal, actorRef: "MFIN-O-" + "0".repeat(32) } },
    { principal: { ...expectedPrincipal, fingerprint: "0".repeat(64) } },
    { principal: { ...expectedPrincipal, scope: { ...expectedPrincipal.scope, role: "admin" } } },
    { principal: { ...expectedPrincipal, scope: { ...expectedPrincipal.scope, allyId: 999 } } },
    { principal: { ...expectedPrincipal, scope: { ...expectedPrincipal.scope, sedeId: 999 } } },
    { principal: { ...expectedPrincipal, scope: { ...expectedPrincipal.scope, userId: 999 } } },
    { principal: { ...expectedPrincipal, scope: { ...expectedPrincipal.scope, sellerId: 999 } } },
    { principal: { ...expectedPrincipal, validUntil: "2026-12-26T15:59:00.000Z" } },
    { principal: { ...expectedPrincipal, validUntil: "2026-12-26T17:00:01.000Z" } },
    { principal: { ...expectedPrincipal, validUntil: "invalid" } },
    { identity: { [runtime]: { encrypted: false } } },
    { connectError: runtime },
  ]) {
    const fixture = fixtureClient(settings);
    await assert.rejects(run(fixture));
    assert.equal(fixture.clients.length, 2);
    assert.ok(fixture.clients.every(client => client.closed));
  }
});

test("an idempotent repeat still requires current proof after a no-change registration", async () => {
  const success = fixtureClient({ changed: false });
  assert.deepEqual(await run(success), { principalRegistered: true, currentVerified: true, scopeVerified: true });
  const missing = fixtureClient({ changed: false, principal: null });
  await assert.rejects(run(missing));
});
