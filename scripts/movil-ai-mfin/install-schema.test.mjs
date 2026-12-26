import assert from "node:assert/strict";
import { test } from "node:test";
import { installPreexistingReuseSchema } from "./install-preexisting-reuse-schema.mjs";
import { installConsentArchiveSchema, readArchiveLoginPlan, archiveLogin } from "./install-consent-archive-schema.mjs";
import { PGlite } from "@electric-sql/pglite";
import { installMfinSchema, verifySchemaInstallEnvironment } from "./install-schema.mjs";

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
CREATE TABLE public."DataCreditoAssessment" (id uuid PRIMARY KEY,"documentHash" char(64),"surnameHash" char(64),platform text,"providerEnvironment" text,status text,decision text,offer jsonb,"policyVersion" integer,"policyRevisionId" uuid,"reusedFromAssessmentId" uuid,"consentVersion" text,"consentHash" char(64),"consentAt" timestamp(3),"createdAt" timestamp(3),"userId" int,"sellerId" int,"sedeId" int,"aliadoId" int,"expiresAt" timestamp(3),"updatedAt" timestamp(3),"claimedAt" timestamp(3),"consumedAt" timestamp(3),"creditId" int,score int,"documentLast4" text,"retainedUntil" timestamp(3));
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

test("reuse migration keeps the credit capture act strictly risk-only", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fixture);
  await db.transaction(tx => installMfinSchema(tx, commit));
  // Railway's original Linux artifact hashes are fixed independently; the Windows fixture may
  // encode checkout line endings differently. Emulate the actual verified manifest only here.
  await db.query("UPDATE finser_movil_capture.install_manifest SET manifest_sha256=$1 WHERE id=1", ['a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9']);
  const manifestBefore = await db.query('SELECT manifest_sha256 FROM finser_movil_capture.install_manifest');
  const first = await db.transaction(tx => installPreexistingReuseSchema(tx, commit));
  assert.equal(first.installed, true);
  const repeat = await db.transaction(tx => installPreexistingReuseSchema(tx, commit));
  assert.deepEqual(repeat, {...first, installed:false});
  const manifestAfter = await db.query('SELECT manifest_sha256 FROM finser_movil_capture.install_manifest');
  assert.deepEqual(manifestAfter.rows, manifestBefore.rows);
  const event = { eventRef: 'MFIN-E-' + 'a'.repeat(32), caseRef: 'MFIN-' + 'b'.repeat(32), consentRef: 'MFIN-C-' + 'c'.repeat(32), consentVersion: 'reuse-finser-v1', decision: 'granted', occurredAt: '2026-12-26T17:00:00.000Z', actDigest: 'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128', authorizationDigest: 'd'.repeat(64) };
  const risk = {...event,consentVersion:'risk-finser-v1',actDigest:'f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7'};
  const check = async value => (await db.query('SELECT finser_movil_capture.valid_consent($1::jsonb) AS capture,finser_movil_capture.valid_institutional_consent($1::jsonb) AS authority',[JSON.stringify(value)])).rows[0];
  assert.deepEqual(await check(event), {capture:false,authority:true});
  assert.deepEqual(await check(risk), {capture:true,authority:true});
  assert.deepEqual(await check({...event,actDigest:risk.actDigest}), {capture:false,authority:false});
  assert.deepEqual(await check({...event,authorizationDigest:null}), {capture:false,authority:false});
  const receiptKind = await db.query("SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conrelid='finser_movil_capture.provider_proof_receipt'::regclass AND conname='provider_proof_receipt_kind_check'");
  assert.match(receiptKind.rows[0].value, /historical-assessment-consent/);
  const count = await db.query('SELECT count(*)::int AS value FROM finser_movil_capture.capture_case');
  assert.equal(count.rows[0].value,0);
});

test('archive upgrade coexists with the full historical institutional schemas and denies privileged functions',async t=>{
  const db=new PGlite();t.after(()=>db.close());await db.exec(fixture);
  await db.transaction(tx=>installMfinSchema(tx,commit));
  await db.query('UPDATE finser_movil_capture.install_manifest SET manifest_sha256=$1 WHERE id=1',['a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9']);
  await db.transaction(tx=>installPreexistingReuseSchema(tx,commit));
  await db.query('UPDATE finser_movil_capture.reuse_consent_install_manifest SET manifest_sha256=$1 WHERE id=1',['0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2']);
  const owner='postgresql://owner:fixture@postgres.railway.internal/railway';
  const plan=readArchiveLoginPlan({FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false',FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'false',
    FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:archiveLogin,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://${archiveLogin}:${'q'.repeat(43)}@postgres.railway.internal/railway`},owner);
  const result=await db.transaction(tx=>installConsentArchiveSchema(tx,commit,plan));
  assert.equal(result.installed,true);
  await db.exec('CREATE FUNCTION finser_movil_capture.unsafe_fixture() RETURNS integer LANGUAGE sql SECURITY DEFINER AS $$ SELECT 1 $$');
  await assert.rejects(db.transaction(tx=>installConsentArchiveSchema(tx,commit,plan)));
});
