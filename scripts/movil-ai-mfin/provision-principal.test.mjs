import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import { applyPrincipalApproval, principalApprovalBytes, readPrincipalApproval } from "./provision-principal.mjs";

const approver = generateKeyPairSync("ed25519");
const now = new Date("2026-12-26T16:00:00.000Z");
const settings = {
  enabled: true,
  approverPem: approver.publicKey.export({ type: "spki", format: "pem" }),
  continuationKeyId: "fixture-continuation",
  continuationKeyFingerprint: "b".repeat(64),
};
const grant = {
  operation: "register",
  revision: "e2367aa4a73669339538b9bff38c9115738452f5",
  issuedAt: "2026-12-26T15:59:00.000Z",
  principalRef: "MFIN-O-" + "c".repeat(32),
  authorizationDigest: "a".repeat(64),
  caseRef: "MFIN-" + "d".repeat(32),
  scope: { allyId: 1, sedeId: 2, userId: 3, sellerId: 4 },
  accessSedeId: 2,
  keyId: settings.continuationKeyId,
  fingerprint: settings.continuationKeyFingerprint,
  validFrom: "2026-12-26T15:58:00.000Z",
  validUntil: "2026-12-26T17:00:00.000Z",
  authorizedUntil: "2026-12-26T18:00:00.000Z",
};
const signed = value => ({
  grant: value,
  signature: sign(null, principalApprovalBytes(value), approver.privateKey).toString("base64url"),
});

test("a signed approval writes only the scoped principal through the restricted SQL function", async () => {
  const approved = readPrincipalApproval(signed(grant), "register", settings, now);
  assert.ok(Object.isFrozen(approved) && Object.isFrozen(approved.scope));
  const calls = [];
  const write = (sql, params) => {
    calls.push({ sql, params });
    return { rows: [calls.length === 1 ? { member: true, limited: true } : { changed: true }] };
  };
  assert.equal(await applyPrincipalApproval(write, approved), true);
  assert.match(calls[1].sql, /register_institutional_principal/);
  assert.deepEqual(calls[1].params.slice(0, 9), [
    grant.principalRef, grant.keyId, grant.fingerprint, grant.caseRef, 1, 2, 3, 4, 2,
  ]);
  await assert.rejects(applyPrincipalApproval(write, { ...approved }));
  assert.equal(calls.length, 2);
});

test("tampering, stale approval, other key, overrunning scope and privileged DB roles are rejected", async () => {
  const envelope = signed(grant);
  assert.throws(() => readPrincipalApproval({ ...envelope, grant: { ...grant, caseRef: "MFIN-" + "e".repeat(32) } }, "register", settings, now));
  for (const patch of [
    { issuedAt: "2026-12-26T15:00:00.000Z" },
    { fingerprint: "e".repeat(64) },
    { validUntil: "2026-12-26T20:00:00.000Z" },
  ]) {
    assert.throws(() => readPrincipalApproval(signed({ ...grant, ...patch }), "register", settings, now));
  }
  const approved = readPrincipalApproval(envelope, "register", settings, now);
  let writes = 0;
  await assert.rejects(applyPrincipalApproval(() => {
    writes++;
    return { rows: [{ member: true, limited: false }] };
  }, approved));
  assert.equal(writes, 1);
});

test("revocation has its own signed approval and writes no case or credential", async () => {
  const revoked = readPrincipalApproval(signed({
    operation: "revoke", revision: grant.revision, issuedAt: grant.issuedAt,
    principalRef: grant.principalRef, authorizationDigest: grant.authorizationDigest,
  }), "revoke", settings, now);
  assert.equal(await applyPrincipalApproval((sql, params) => {
    if (!params) return { rows: [{ member: true, limited: true }] };
    assert.match(sql, /revoke_institutional_principal/);
    assert.deepEqual(params, [grant.principalRef, grant.authorizationDigest]);
    return { rows: [{ changed: true }] };
  }, revoked), true);
});
