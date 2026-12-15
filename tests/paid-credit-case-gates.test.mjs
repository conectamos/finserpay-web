import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { isPaidCreditCaseScope, PAID_CREDIT_CASE_ASSESSMENT_ID as assessmentId,
  PAID_CREDIT_CASE_SOLICITUD_ID as solicitudId } from "../lib/datacredito/paid-credit-case-scope.ts";
import { activePaidCreditCaseSql } from "../lib/datacredito/paid-credit-case-display-sql.ts";
import { resolveSolicitudStage, resolveSolicitudProcessStage } from "../lib/solicitudes.ts";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const exceptionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const rootId = "27d9c5c1-ed96-40c5-8a3c-bd409159c990";
const policyRevisionId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const offer = { initialPaymentPercentage: 10, suretyPercentage: 60, maxFinancedAmount: 1_800_000,
  installmentCount: 16, maxInstallmentAmount: null, policyVersion: 14,
  decisionRule: "TOTAL_DELINQUENCY_THRESHOLD" };

test("the new read-model flag cannot enable another rejected request or the legacy exception flag", () => {
  const signals = { source: "DRAFT", draftState: "ABIERTO", dataCreditoStatus: "RECHAZADO", currentStep: 3,
    solicitudId, dataCreditoAssessmentId: assessmentId, creditRejectedCaseAuthorized: true };
  assert.equal(resolveSolicitudStage(signals), "PROCESO");
  assert.equal(resolveSolicitudProcessStage(signals), "VALIDACION_FACIAL");
  for (const variant of [{ solicitudId: solicitudId + 1 }, { dataCreditoAssessmentId: rootId },
    { creditRejectedCaseAuthorized: false }, { creditRejectedCaseAuthorized: false, creditRiskExceptionAuthorized: true },
    { draftState: "CERRADO", closedReason: "RECHAZADA" }]) {
    assert.equal(resolveSolicitudStage({ ...signals, ...variant }), "RECHAZADA");
    assert.equal(resolveSolicitudProcessStage({ ...signals, ...variant }), null);
  }
  assert.equal(resolveSolicitudStage({ ...signals, veriffStatus: "ERROR" }), "ERROR_TECNICO");
  assert.equal(resolveSolicitudStage({ ...signals, draftState: "CERRADO", closedReason: "DESISTIDA" }), "CANCELADA");
});

test("client normalization accepts only the exact rejected case with a bound, current independent authorization", () => {
  const source = read("app/dashboard/creditos/datacredito-prequalification-gate.tsx");
  const tree = ts.createSourceFile("gate.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ["isRecord", "readString", "readNumber", "readPlatform", "normalizeApprovedAssessment", "normalizeDecision"];
  const declarations = tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text)).map(node => node.getText(tree));
  assert.equal(declarations.length, names.length);
  const js = ts.transpileModule(`${declarations.join("\n")}\nexports.normalize=normalizeApprovedAssessment;exports.decision=normalizeDecision;`,
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  runInNewContext(js, { module: loaded, exports: loaded.exports, isPaidCreditCaseScope,
    DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT: 100_000_000, DATACREDITO_MAX_INSTALLMENT_COUNT: 120, Date });
  const payload = { status: "RECHAZADO", assessmentId, solicitudId, documentNumber: "123456789", firstSurname: "PRUEBA", platform: "ANDROID",
    expiresAt: "2099-12-30T00:00:00Z", offer,
    creditAuthorization: { source: "INTERNAL_EXCEPTION", exceptionId, solicitudId, assessmentId,
      expiresAt: "2099-12-30T00:00:00Z", offer: { ...offer, maxFinancedAmount: 1_500_000 } } };
  const fallback = { solicitudId, assessmentId, documentNumber: "123456789", platform: "ANDROID" };
  assert.equal(loaded.exports.decision(payload), "INTERNAL_EXCEPTION");
  const normalized = loaded.exports.normalize(payload, fallback);
  assert.equal(normalized.creditAuthorizationSource, "INTERNAL_EXCEPTION");
  assert.equal(normalized.offer.maxFinancedAmount, 1_500_000);
  assert.equal(payload.status, "RECHAZADO");
  for (const altered of [
    { ...payload, creditAuthorization: null },
    { ...payload, assessmentId: rootId },
    { ...payload, creditAuthorization: { ...payload.creditAuthorization, solicitudId: solicitudId + 1 } },
    { ...payload, creditAuthorization: { ...payload.creditAuthorization, assessmentId: rootId } },
    { ...payload, creditAuthorization: { ...payload.creditAuthorization, exceptionId: "forged" } },
    { ...payload, creditAuthorization: { ...payload.creditAuthorization, expiresAt: "2001-01-01T00:00:00Z" } },
  ]) assert.equal(loaded.exports.normalize(altered, fallback), null);
  assert.equal(loaded.exports.decision({ ...payload, creditAuthorization: null }), "RECHAZADO");
  assert.equal(loaded.exports.decision({ ...payload, creditAuthorization: { ...payload.creditAuthorization, solicitudId: solicitudId + 1 } }), "RECHAZADO");
});

test("the SQL projection proves the specific authority, original terms and a truly paid prior credit", async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Sede" ("id" int, "aliadoId" int);
    CREATE TABLE "CreditoBorrador" ("id" int, "creditRiskExceptionId" uuid, "dataCreditoAssessmentId" uuid,
      "usuarioId" int, "vendedorId" int, "sedeId" int, "plataforma" text, "payload" jsonb,
      "estado" text, "creditoId" int, "expiresAt" timestamptz, "createdAt" timestamptz, "clienteDocumento" text, "closedReason" text);
    CREATE TABLE "DataCreditoAssessment" ("id" uuid, "documentHash" text, "surnameHash" text,
      "platform" text, "providerEnvironment" text, "userId" int, "sellerId" int, "sedeId" int,
      "aliadoId" int, "status" text, "errorCode" text, "providerStatus" text, "transactionCode" text,
      "score" int, "decision" text, "offer" jsonb, "reusedFromAssessmentId" uuid,
      "consumedAt" timestamptz, "creditId" int, "expiresAt" timestamptz, "retainedUntil" timestamptz,
      "policyVersion" int, "policyRevisionId" uuid, "claimTokenHash" text);
    CREATE TABLE "Credito" ("id" int, "estado" text, "clienteDocumento" text, "montoCredito" numeric);
    CREATE TABLE "CreditoAbono" ("creditoId" int, "estado" text, "valor" numeric);
    INSERT INTO "Sede" VALUES (65,65588);
    INSERT INTO "CreditoBorrador" VALUES (${solicitudId},'${exceptionId}', '${assessmentId}',
      20,61,65,'ANDROID','{}','ABIERTO',NULL,NOW()+INTERVAL '2 days',NOW(),'123456789',NULL);
    INSERT INTO "Credito" VALUES (124,'PAZ_Y_SALVO','123456789',1000000);
    INSERT INTO "CreditoAbono" VALUES (124,'PAGADO',1000000);
  `);
  await db.exec(read("scripts/setup-paid-credit-case-authorization.sql"));
  await db.query(`INSERT INTO "DataCreditoAssessment" VALUES ($1,'test-document-hash','test-surname-hash',
    'ANDROID','production',20,61,65,65588,'RECHAZADO',NULL,'ACCEPTED','01',611,'RECHAZADO',$2,$3,NULL,NULL,
    NOW()+INTERVAL '2 days',NOW()+INTERVAL '15 days',14,$4,NULL)`, [assessmentId, JSON.stringify(offer), rootId, policyRevisionId]);
  await db.query(`INSERT INTO "DataCreditoAssessment" SELECT $1,"documentHash","surnameHash","platform","providerEnvironment",
    "userId","sellerId","sedeId","aliadoId","status","errorCode","providerStatus","transactionCode","score","decision","offer",NULL,
    NULL,NULL,NOW()+INTERVAL '2 days',"retainedUntil","policyVersion","policyRevisionId",NULL FROM "DataCreditoAssessment" WHERE "id"=$2`, [rootId, assessmentId]);
  await db.query(`INSERT INTO "PaidCreditCaseAuthorization" ("id","mutationId","requestHash","solicitudId","assessmentId","rootAssessmentId",
    "documentHash","surnameHash","platform","providerEnvironment","userId","sellerId","sedeId","aliadoId",
    "actorUserId","reason","riskAcknowledged","paidCreditId","maxFinancedAmount","policyVersion","policyRevisionId","offer",
    "sourceDecisionRule","providerStatus","transactionCode","expiresAt") VALUES
    ($1,'dddddddd-dddd-4ddd-8ddd-dddddddddddd','request-hash',$2,$3,$4,'test-document-hash','test-surname-hash',
    'ANDROID','production',20,61,65,65588,1,'Central administrator expressly authorized this one request',TRUE,
    124,1500000,14,$5,$6,'TOTAL_DELINQUENCY_THRESHOLD','ACCEPTED','01',NOW()+INTERVAL '1 day')`,
    [exceptionId, solicitudId, assessmentId, rootId, policyRevisionId, JSON.stringify({ ...offer, maxFinancedAmount: 1_500_000 })]);
  const query = `SELECT ${activePaidCreditCaseSql({ draft: "d", assessment: "dc", allyId: 's."aliadoId"' })} AS authorized
    FROM "CreditoBorrador" d JOIN "DataCreditoAssessment" dc ON dc."id"=d."dataCreditoAssessmentId" JOIN "Sede" s ON s."id"=d."sedeId"`;
  assert.equal((await db.query(query)).rows[0].authorized, true);
  const changes = {
    "another draft": `UPDATE "CreditoBorrador" SET "id"=7909`,
    "changed root": `UPDATE "DataCreditoAssessment" SET "reusedFromAssessmentId"='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'`,
    "changed owner": `UPDATE "DataCreditoAssessment" SET "userId"=21`,
    "changed environment": `UPDATE "DataCreditoAssessment" SET "providerEnvironment"='demo'`,
    "changed name identity": `UPDATE "DataCreditoAssessment" SET "surnameHash"='other'`,
    "changed platform": `UPDATE "CreditoBorrador" SET "plataforma"='IPHONE'`,
    "different source rule": `UPDATE "DataCreditoAssessment" SET "offer"=jsonb_set("offer",'{decisionRule}','"SCORE_BAND"')`,
    "financial terms changed": `UPDATE "DataCreditoAssessment" SET "offer"=jsonb_set("offer",'{suretyPercentage}','0')`,
    "offer below authorized cap": `UPDATE "DataCreditoAssessment" SET "offer"=jsonb_set("offer",'{maxFinancedAmount}','1000000')`,
    "changed policy": `UPDATE "DataCreditoAssessment" SET "policyVersion"=15`,
    "request closed": `UPDATE "CreditoBorrador" SET "estado"='CERRADO'`,
    "source inquiry expired": `UPDATE "DataCreditoAssessment" SET "expiresAt"=NOW()-INTERVAL '1 day'`,
    "root source changed": `UPDATE "DataCreditoAssessment" SET "providerStatus"='ERROR' WHERE "id"='${rootId}'`,
    "root has a conflicting claim": `UPDATE "DataCreditoAssessment" SET "claimTokenHash"='another-claim' WHERE "id"='${rootId}'`,
    "linked assessment has a conflicting claim": `UPDATE "DataCreditoAssessment" SET "claimTokenHash"='another-claim' WHERE "id"='${assessmentId}'`,
    "root expired": `UPDATE "DataCreditoAssessment" SET "expiresAt"=NOW()-INTERVAL '1 day' WHERE "id"='${rootId}'`,
    "prior payment annulled": `UPDATE "CreditoAbono" SET "estado"='ANULADO'`,
    "prior payment incomplete": `UPDATE "CreditoAbono" SET "valor"=999999`,
    "other debtor's paid credit": `UPDATE "Credito" SET "clienteDocumento"='987654321'`,
    "revoked authority": `UPDATE "PaidCreditCaseAuthorization" SET "revokedAt"=NOW()`,
  };
  for (const [name, sql] of Object.entries(changes)) await t.test(name, async () => {
    await db.exec("BEGIN");
    try { await db.exec(sql); assert.equal((await db.query(query)).rows[0].authorized, false); }
    finally { await db.exec("ROLLBACK"); }
  });
});
