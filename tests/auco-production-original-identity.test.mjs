import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

const env = {
  DATACREDITO_RECORD_ENCRYPTION_KEYS_JSON: JSON.stringify({ test: crypto.randomBytes(32).toString("base64") }),
  DATACREDITO_RECORD_ENCRYPTION_ACTIVE_KEY_ID: "test",
};
function load(module, deps = {}) {
  const source = readFileSync(new URL("../lib/" + module + ".ts", import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText;
  const dependencies = { "server-only": {}, "node:crypto": crypto, ...deps };
  const exports = {};
  runInNewContext(code, { exports, process: { env }, Object, JSON, Buffer, Uint8Array,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; } });
  return exports;
}

const assessmentId = crypto.randomUUID();
const correlationId = crypto.randomUUID();
const expected = { documentNumber: "12345678", fullName: "ANA MARÍA MUÑOZ DÍAZ", registeredSurname: "MUÑOZ DÍAZ", assessmentId };
const payload = (changes = {}) => ({
  status: "ACCEPTED", content: {
    infoTransaccion: { apellidoDigitado: "MUÑOZ", numeroIdDigitado: expected.documentNumber },
    respuesta: { validacion: { conInformacion: true, datosBasicos: {
      conInformacion: true, estadoDocumento: "Vigente", tipoDocumento: "CC",
      numeroDocumento: "0012345678", nombreCompleto: "Ana María Muñoz Díaz", ...changes,
    } } },
  },
});
const secure = load("datacredito/secure-record");
const config = { enabled: true, productionReady: true, environment: "production" };
const prisma = {};
const { matchesOriginalIdentity, originalIdentityProof } = load("auco/original-identity", {
  "@/lib/prisma": { default: prisma },
  "@/lib/datacredito/draft-approval": load("datacredito/draft-approval"),
  "@/lib/datacredito/config": { getDataCreditoPublicConfig: () => config },
  "@/lib/datacredito/identity": load("datacredito/identity"),
  "@/lib/datacredito/secure-record": secure,
  "@/lib/datacredito/storage": { buildDataCreditoIdentityHashes: ({ firstSurname, documentNumber }) => ({
    surnameHash: "surname-" + firstSurname, documentHash: "document-" + documentNumber,
  }) },
});

test("solo acredita la identidad original completa, estructurada o de nombre íntegro", () => {
  assert.equal(matchesOriginalIdentity(payload(), expected), true);
  const fields = { primerNombre: "Ana", segundoNombre: "María", primerApellido: "Muñoz", segundoApellido: "Díaz" };
  assert.equal(matchesOriginalIdentity(payload({ ...fields, tipoDocumento: 1, numeroDocumento: 12345678 }), expected), true);
  assert.equal(matchesOriginalIdentity(payload({ ...fields, nombreCompleto: null }), expected), true);
  assert.equal(matchesOriginalIdentity(payload({ primerNombre: "Ana", primerApellido: "Muñoz", nombreCompleto: null }),
    { ...expected, fullName: "Ana Muñoz", registeredSurname: "Muñoz" }), false);
  for (const changes of [
    { conInformacion: false }, { estadoDocumento: null }, { estadoDocumento: "Cancelada" }, { estadoDocumento: "No vigente" },
    { tipoDocumento: undefined }, { tipoDocumento: "CE" }, { numeroDocumento: null }, { numeroDocumento: "12345679" },
    { nombreCompleto: undefined }, { nombreCompleto: "ANA MARÍA MUNOZ DÍAZ" }, { nombreCompleto: "ANA MARÍA MUÑOZ" },
    { ...fields, primerApellido: "Muños" }, { ...fields, nombreCompleto: "Ana Muñoz Díaz" },
    { primerNombre: "Ana Luz" }, { segundoApellido: "Otro" }, { primerApellido: 12 },
    { segundoNombre: "Ana María" }, { segundoApellido: "Muñoz Díaz" },
  ]) assert.equal(matchesOriginalIdentity(payload(changes), expected), false, JSON.stringify(changes));
  const invalid = payload();
  invalid.content.respuesta.validacion.conInformacion = false;
  assert.equal(matchesOriginalIdentity(invalid, expected), false);
  assert.equal(matchesOriginalIdentity({ ...payload(), status: "ERROR" }, expected), false);
  assert.equal(matchesOriginalIdentity(payload(), { ...expected, registeredSurname: "DÍAS" }), false);
});

test("la prueba se vincula al expediente cifrado aprobado de la solicitud sin admitir correcciones ni excepciones", async t => {
  const db = new PGlite();
  t.after(async () => db.close());
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  prisma.$queryRawUnsafe = async (sql, ...args) => (await db.query(sql, args)).rows;
  await db.exec(`
    CREATE TABLE "Sede" (id integer, "aliadoId" integer);
    CREATE TABLE "CreditoBorrador" (id integer, estado text, "creditoId" integer, "expiresAt" timestamptz,
      "createdAt" timestamptz DEFAULT now(), "currentStep" int, "dataCreditoAssessmentId" uuid, payload jsonb,
      "creditRiskExceptionId" uuid, "clienteDocumento" text, plataforma text, "usuarioId" int, "vendedorId" int, "sedeId" int);
    CREATE TABLE "DataCreditoAssessment" (id uuid PRIMARY KEY, "providerEnvironment" text, "reusedFromAssessmentId" uuid,
      "correlationId" uuid, "documentHash" text, "surnameHash" text, "documentLast4" text, platform text, status text,
      "userId" int, "sellerId" int, "sedeId" int, "aliadoId" int, "retainedUntil" timestamptz, "consumedAt" timestamptz,
      "creditId" int, offer jsonb, "providerStatus" text, "errorCode" text, "claimTokenHash" text);
    CREATE TABLE "DataCreditoAssessmentSecurePayload" ("assessmentId" uuid, algorithm text, "keyId" text, "aadVersion" int,
      "plaintextVersion" int, nonce bytea, "authTag" bytea, ciphertext bytea, "plaintextBytes" int);
    CREATE TABLE "DataCreditoIdentityCorrection" ("assessmentId" uuid);
    INSERT INTO "Sede" VALUES (8, 200);
  `);
  await db.query(`INSERT INTO "CreditoBorrador" VALUES (17,'ABIERTO',NULL,NULL,now(),4,$1,$2,NULL,$3,'IPHONE',11,12,8)`,
    [assessmentId, { dataCreditoAssessmentId: assessmentId, clienteDocumento: expected.documentNumber }, expected.documentNumber]);
  await db.query(`INSERT INTO "DataCreditoAssessment" VALUES ($1,'production',NULL,$2,'document-12345678','surname-MUÑOZ',
    '5678','IPHONE','APROBADO',11,12,8,200,now()+interval '1 day',NULL,NULL,'{}','ACCEPTED',NULL,NULL)`, [assessmentId, correlationId]);
  const sealed = secure.encryptDataCreditoSecureRecord({ assessmentId, correlationId, documentNumber: expected.documentNumber,
    firstSurname: "MUÑOZ", providerPayload: payload() });
  await db.query('INSERT INTO "DataCreditoAssessmentSecurePayload" VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [assessmentId, sealed.algorithm, sealed.keyId, sealed.aadVersion, sealed.plaintextVersion,
      sealed.nonce, sealed.authTag, sealed.ciphertext, sealed.plaintextBytes]);
  const proof = () => originalIdentityProof(17, expected);
  const initial = await proof();
  assert.match(initial, /^[a-f0-9]{64}$/);
  assert.equal(await proof(), initial);
  assert.equal(await originalIdentityProof(18, expected), null);
  assert.equal(await originalIdentityProof(17, { ...expected, fullName: "INÉS MUÑOZ DÍAZ" }), null);
  for (const mutate of [
    `INSERT INTO "DataCreditoIdentityCorrection" SELECT id FROM "DataCreditoAssessment"`,
    `UPDATE "CreditoBorrador" SET "creditRiskExceptionId"=gen_random_uuid()`,
    `UPDATE "CreditoBorrador" SET payload=payload || '{"creditAuthorizationSource":"INTERNAL_EXCEPTION"}'`,
    `UPDATE "CreditoBorrador" SET "expiresAt"=now()`,
    `UPDATE "CreditoBorrador" SET "vendedorId"=5`,
    `UPDATE "Sede" SET "aliadoId"=5`,
    `UPDATE "CreditoBorrador" SET "currentStep"=3`,
    `UPDATE "CreditoBorrador" SET "estado"='CERRADO'`,
    `UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=gen_random_uuid()`,
    `UPDATE "DataCreditoAssessment" SET "status"='RECHAZADO'`,
    `UPDATE "DataCreditoAssessment" SET "providerEnvironment"='stage'`,
    `UPDATE "DataCreditoAssessment" SET "retainedUntil"=now()`,
    `UPDATE "DataCreditoAssessment" SET "consumedAt"=now()`,
    `UPDATE "DataCreditoAssessment" SET "claimTokenHash"='en uso'`,
    `UPDATE "DataCreditoAssessment" SET "documentHash"='otro'`,
    `UPDATE "DataCreditoAssessment" SET "surnameHash"='otro'`,
    `UPDATE "DataCreditoAssessment" SET "correlationId"=gen_random_uuid()`,
    `UPDATE "DataCreditoAssessmentSecurePayload" SET "authTag"=decode(repeat('00',16),'hex')`,
    `DELETE FROM "DataCreditoAssessmentSecurePayload"`,
  ]) {
    await db.exec("BEGIN");
    try { await db.exec(mutate); assert.equal(await proof(), null, mutate); }
    finally { await db.exec("ROLLBACK"); }
  }
  assert.equal(await proof(), initial);
  await t.test("si se reutilizó una evaluación, exige el original del mismo titular sin correcciones", async () => {
    const reused = crypto.randomUUID();
    const check = () => originalIdentityProof(17, { ...expected, assessmentId: reused });
    await db.query(`INSERT INTO "DataCreditoAssessment" VALUES ($1,'production',$2,gen_random_uuid(),'document-12345678',
      'surname-MUÑOZ','5678','IPHONE','APROBADO',11,12,8,200,now()+interval '1 day',NULL,NULL,'{}','ACCEPTED',NULL,NULL)`,
      [reused, assessmentId]);
    await db.query(`UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=$1, payload=$2`,
      [reused, { dataCreditoAssessmentId: reused, clienteDocumento: expected.documentNumber }]);
    const digest = await check();
    assert.match(digest, /^[a-f0-9]{64}$/);
    assert.notEqual(digest, initial);
    assert.equal(await proof(), null);
    await db.query('INSERT INTO "DataCreditoIdentityCorrection" VALUES ($1)', [assessmentId]);
    assert.equal(await check(), null);
    await db.exec('DELETE FROM "DataCreditoIdentityCorrection"');
    await db.query('UPDATE "DataCreditoAssessment" SET "documentHash"=$1 WHERE id=$2', ["ajeno", assessmentId]);
    assert.equal(await check(), null);
  });
});
