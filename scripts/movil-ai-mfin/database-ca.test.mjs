import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { normalizeCaFingerprint, openVerifiedDatabaseTls, verifyConfiguredTlsMaterial } from "./database-ca.mjs";

const rootPem = await readFile(new URL("tls-ca-root-fixture.pem", import.meta.url), "utf8");
const leafPem = await readFile(new URL("tls-ca-leaf-fixture.pem", import.meta.url), "utf8");
const unrelatedPem = await readFile(new URL("tls-fixture.pem", import.meta.url), "utf8");
const root = new X509Certificate(rootPem);
const leaf = new X509Certificate(leafPem);
const hostname = "postgres.railway.internal";
const uri = `postgresql://owner:fixture@${hostname}:5432/railway?sslmode=disable`;
const source = {
  database: "railway",
  role: "owner",
  ssl: "on",
  certificate: `Certificate details\n${leafPem}`,
  ca_certificate: `CA details\n${rootPem}`,
};
const pin = root.fingerprint256;
const bootstrap = (row = source) => ({
  query: async sql => {
    assert.ok(sql.startsWith("SELECT "));
    assert.match(sql, /current_setting\('ssl_ca_file'\)/);
    assert.ok(!sql.includes("ssl_key_file"));
    return { rows: [row] };
  },
});

test("pinned CA validates the configured issuer and returns only that root as TLS trust", () => {
  const verified = verifyConfiguredTlsMaterial(source, hostname, pin);
  assert.equal(verified.caFingerprint, normalizeCaFingerprint(pin));
  assert.equal(verified.leafFingerprint, normalizeCaFingerprint(leaf.fingerprint256));
  assert.equal(new X509Certificate(verified.caPem).fingerprint256, pin);
  assert.equal(verifyConfiguredTlsMaterial(source, hostname, normalizedPin()).caFingerprint, normalizedPin());
});

function normalizedPin() {
  return pin.replaceAll(":", "").toLowerCase();
}

test("requires an independent pin and rejects wrong, untrusted, expired or non-public material", () => {
  for (const invalid of [undefined, "", "a".repeat(63), "!" + normalizedPin()]) {
    assert.throws(() => verifyConfiguredTlsMaterial(source, hostname, invalid), /ca_pin_required/);
  }
  assert.throws(() => verifyConfiguredTlsMaterial(source, hostname, "0".repeat(64)), /ca_pin_mismatch/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, ca_certificate: leafPem }, hostname, leaf.fingerprint256), /ca_pin_mismatch/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, certificate: unrelatedPem }, hostname, pin), /certificate_chain_invalid/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, ca_certificate: undefined }, hostname, pin), /pem_unavailable/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, ca_certificate: rootPem + "\n-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----" }, hostname, pin), /pem_unavailable/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, ca_certificate: rootPem + "\n-----BEGIN OTHER-----\nfixture\n-----END OTHER-----" }, hostname, pin), /pem_invalid/);
  assert.throws(() => verifyConfiguredTlsMaterial(source, "other.railway.internal", pin), /hostname_or_validity/);
  assert.throws(() => verifyConfiguredTlsMaterial(source, hostname, pin, Date.parse(root.validTo) + 1), /ca_pin_mismatch/);
  assert.throws(() => verifyConfiguredTlsMaterial({ ...source, ssl: "off" }, hostname, pin), /ssl_disabled/);
});

test("verified session pins the leaf and official root, then stays open for the caller's transaction", async () => {
  let ended = false;
  const expectedClient = {
    connect: async () => {},
    query: async sql => {
      assert.ok(sql.startsWith("SELECT "));
      assert.match(sql, /pg_stat_ssl/);
      return { rows: [{ database: "railway", role: "owner", encrypted: true }] };
    },
    end: async () => { ended = true; },
  };
  const verified = await openVerifiedDatabaseTls(bootstrap(), uri, config => {
    assert.equal(config.host, hostname);
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.equal(new X509Certificate(config.ssl.ca).fingerprint256, pin);
    assert.equal("connectionString" in config, false);
    expectedClient.connect = async () => {
      assert.equal(config.ssl.checkServerIdentity(hostname, leaf.toLegacyObject()), undefined);
    };
    return expectedClient;
  }, pin);
  assert.ok(verified.encrypted && verified.hostnameVerified);
  assert.equal(verified.client, expectedClient);
  assert.equal(ended, false);
  await verified.client.end();
  assert.equal(ended, true);
});

test("no session is returned if the exact TLS peer or verified SQL identity cannot be established", async () => {
  let closed = 0;
  for (const scenario of ["no-peer", "wrong-peer", "wrong-name", "wrong-role", "not-encrypted", "handshake-error"]) {
    await assert.rejects(openVerifiedDatabaseTls(bootstrap(), uri, config => ({
      connect: async () => {
        if (scenario === "no-peer") return;
        if (scenario === "handshake-error") throw Object.assign(new Error("sensitive internal details"), { code: "SELF_SIGNED_CERT_IN_CHAIN" });
        const verifiedName = scenario !== "wrong-name" ? hostname : "other.railway.internal";
        const actualLeaf = scenario !== "wrong-peer" ? leaf : new X509Certificate(unrelatedPem);
        const error = config.ssl.checkServerIdentity(verifiedName, actualLeaf.toLegacyObject());
        if (error) throw error;
      },
      query: async () => ({ rows: [{
        database: "railway", role: scenario === "wrong-role" ? "other" : "owner",
        encrypted: scenario !== "not-encrypted",
      }] }),
      end: async () => { closed++; },
    }), pin), error => {
      assert.ok(error.message.includes("no acreditada"));
      assert.ok(!error.message.includes("sensitive internal details"));
      return true;
    });
  }
  assert.equal(closed, 6);
});

test("missing trust pin fails before bootstrap and a mismatched SQL identity never reaches TLS probe", async () => {
  const doNotRead = { query: async () => { throw Error("unexpected bootstrap"); } };
  const doNotProbe = () => { throw Error("unexpected probe"); };
  await assert.rejects(openVerifiedDatabaseTls(doNotRead, uri, doNotProbe, null), /ca_pin_required/);
  await assert.rejects(openVerifiedDatabaseTls(bootstrap({ ...source, role: "other" }), uri, doNotProbe, pin), /sql_identity_mismatch/);
  await assert.rejects(openVerifiedDatabaseTls(doNotRead, uri.replace(hostname, "example.com"), doNotProbe, pin), /private_target_invalid/);
});
