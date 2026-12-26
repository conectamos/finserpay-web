import assert from "node:assert/strict";
import { test } from "node:test";
import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { installMfinSchema, verifySchemaInstallEnvironment, verifyDatabaseTls } from "./install-schema.mjs";

const commit = "a".repeat(40);
const fixture = `
CREATE TABLE public."Aliado" (id integer PRIMARY KEY,nombre text,codigo text,activo boolean,"dataCreditoPolicyId" uuid);
CREATE TABLE public."Sede" (id integer PRIMARY KEY,nombre text,codigo text,"aliadoId" integer,activa boolean);
CREATE TABLE public."Rol" (id integer PRIMARY KEY,nombre text);
CREATE TABLE public."Usuario" (id integer PRIMARY KEY,activo boolean,"sedeId" integer,"rolId" integer,"claveHash" text);
CREATE TABLE public."Vendedor" (id integer PRIMARY KEY,nombre text,activo boolean,"tipoPerfil" text,"debeCambiarPin" boolean,"pinHash" text);
CREATE TABLE public."SedeVendedor" ("sedeId" integer,"vendedorId" integer,activo boolean, PRIMARY KEY("sedeId","vendedorId"));
CREATE TABLE public."DataCreditoPolicyProfile" (id uuid PRIMARY KEY,active boolean);
CREATE TABLE public."DataCreditoPolicyRevision" (id uuid PRIMARY KEY,"profileId" uuid,version integer,policy jsonb);
CREATE TABLE public."DataCreditoAssessment" (id uuid PRIMARY KEY,"documentHash" char(64),"surnameHash" char(64),platform text,"providerEnvironment" text,status text,decision text,offer jsonb,"policyVersion" integer,"policyRevisionId" uuid,"reusedFromAssessmentId" uuid,"consentVersion" text,"consentHash" char(64),"consentAt" timestamp(3),"userId" int,"sellerId" int,"sedeId" int,"aliadoId" int,"expiresAt" timestamp(3),"updatedAt" timestamp(3),"claimedAt" timestamp(3),"consumedAt" timestamp(3),"creditId" int,score int,"documentLast4" text,"retainedUntil" timestamp(3));
CREATE TABLE public."CreditoBorrador" (id int PRIMARY KEY,"dataCreditoAssessmentId" uuid,"usuarioId" int,"vendedorId" int,"sedeId" int,estado text,"currentStep" int,"identitySigningReachedAt" timestamptz,"withdrawalRequestedAt" timestamptz,"creditoId" int,"closedAt" timestamptz,"expiresAt" timestamptz,plataforma text,payload jsonb,"clienteDocumento" text,"clienteTelefono" text,"updatedAt" timestamptz);
`;

test("installation is restricted to the authorized release and disabled institutional channel", () => {
  const env = {
    FINSER_MFIN_SCHEMA_INSTALL_COMMIT: commit, RAILWAY_GIT_COMMIT_SHA: commit,
    RAILWAY_PROJECT_ID: "553ba125-2eaa-426a-9dba-f410db05d70c",
    RAILWAY_ENVIRONMENT_ID: "80287179-736d-4d4e-85c1-69630c0ee732",
    RAILWAY_SERVICE_ID: "1c3af6e8-656e-4746-b097-9f046de1303e",
  };
  assert.equal(verifySchemaInstallEnvironment(env), commit);
  assert.throws(() => verifySchemaInstallEnvironment({ ...env, FINSER_MFIN_CAPTURE_ENABLED: "true" }));
  assert.throws(() => verifySchemaInstallEnvironment({ ...env, RAILWAY_GIT_COMMIT_SHA: "b".repeat(40) }));
  assert.throws(() => verifySchemaInstallEnvironment({ ...env, RAILWAY_SERVICE_ID: "other" }));
});

test("all candidate migrations install in order, without source writes, and rerun idempotently", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fixture);
  const run = () => db.transaction(tx => installMfinSchema(tx, commit));
  const first = await run();
  assert.equal(first.installed, true);
  assert.equal(first.verified, true);
  const second = await run();
  assert.deepEqual(second, { ...first, installed: false });
  const result = await db.query('SELECT count(*)::int AS count FROM public."DataCreditoAssessment"');
  assert.equal(result.rows[0].count, 0);
});

test("unknown or partial institutional schema is rejected", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fixture);
  await db.exec("CREATE SCHEMA finser_movil_capture");
  await assert.rejects(db.transaction(tx => installMfinSchema(tx, commit)));
});

test("database TLS must match the private hostname and pass a separate verified SQL connection", async () => {
  const pem = await readFile(new URL("./tls-fixture.pem", import.meta.url), "utf8");
  const sourceFor = certificate => ({ query: async () => ({ rows: [{ database: "railway", role: "owner", ssl: "on", certificate }] }) });
  const source = sourceFor("Certificate chain\n" + pem + "\nsubject=CN=postgres.railway.internal\n");
  const url = "postgresql://owner:fixture@postgres.railway.internal:5432/railway?sslmode=disable";
  let ended = false;
  const checked = await verifyDatabaseTls(source, url, config => {
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.equal(new X509Certificate(config.ssl.ca).fingerprint256, new X509Certificate(pem).fingerprint256);
    assert.equal(config.host, "postgres.railway.internal");
    assert.equal("connectionString" in config, false);
    return {
      connect: async () => {},
      query: async () => ({ rows: [{ database: "railway", role: "owner", encrypted: true }] }),
      end: async () => { ended = true; },
    };
  });
  assert.ok(checked.hostnameVerified && checked.encrypted && ended);
  await assert.rejects(verifyDatabaseTls(source, url.replace("postgres.railway.internal", "elsewhere.railway.internal"), () => {
    throw Error("No probe on wrong hostname");
  }));
  await assert.rejects(verifyDatabaseTls(source, url, () => ({
    connect: async () => {},
    query: async () => ({ rows: [{ database: "railway", role: "owner", encrypted: false }] }),
    end: async () => {},
  })));
  for (const malformed of [
    "No certificate",
    pem + "\n-----BEGIN PRIVATE KEY-----\nfixture\n-----END PRIVATE KEY-----",
    pem + "\n-----BEGIN OTHER-----\nfixture\n-----END OTHER-----",
  ]) {
    await assert.rejects(verifyDatabaseTls(sourceFor(malformed), url, () => {
      throw Error("No probe on invalid PEM");
    }));
  }
});
