import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actor, createDocumentContinuityFixture, png, service } from "./credit-approval-call-document-fixture.mjs";

const ddl = readFileSync(new URL("../scripts/setup-manual-sale-authorization.sql", import.meta.url), "utf8");
const policy = randomUUID();
const baseline = { maxFinancedAmount: 500000, initialPaymentPercentage: 40, policyVersion: 1 };
const offer = { ...baseline, maxFinancedAmount: 900000, initialPaymentPercentage: 20 };

async function fixture(t) {
  const f = await createDocumentContinuityFixture(t);
  const pg = f.database;
  // Expand the in-memory document workflow with the real, immutable authorization tables.
  await pg.exec(`
    ALTER TABLE "Credito" ADD COLUMN "usuarioId" int DEFAULT 8, ADD COLUMN "vendedorId" int;
    CREATE TABLE "CreditoBorrador" ("id" int PRIMARY KEY,"creditoId" int,"dataCreditoAssessmentId" uuid,
      "estado" text DEFAULT 'CERRADO',"closedReason" text DEFAULT 'FINALIZADA',"creditRiskExceptionId" uuid,
      "usuarioId" int DEFAULT 8,"sedeId" int DEFAULT 10,"vendedorId" int,"plataforma" text DEFAULT 'IPHONE',
      "clienteDocumento" text DEFAULT '100000001');
    ALTER TABLE "DataCreditoAssessment" ALTER COLUMN "id" TYPE uuid USING "id"::uuid,
      ADD COLUMN "documentHash" text DEFAULT 'test-hash', ADD COLUMN "surnameHash" text DEFAULT 'test-surname',
      ADD COLUMN "documentLast4" text DEFAULT '0001', ADD COLUMN "userId" int DEFAULT 8, ADD COLUMN "sellerId" int,
      ADD COLUMN "sedeId" int DEFAULT 10, ADD COLUMN "aliadoId" int DEFAULT 10, ADD COLUMN "platform" text DEFAULT 'IPHONE',
      ADD COLUMN "providerEnvironment" text DEFAULT 'test', ADD COLUMN "providerStatus" text DEFAULT 'ACCEPTED',
      ADD COLUMN "policyVersion" int DEFAULT 1, ADD COLUMN "policyRevisionId" uuid DEFAULT '${policy}',
      ADD COLUMN "decision" text, ADD COLUMN "transactionCode" text, ADD COLUMN "errorCode" text,
      ADD COLUMN "reusedFromAssessmentId" uuid, ADD COLUMN "claimTokenHash" text;
  `);
  await pg.exec(ddl);
  return f;
}

async function sale(f, { status = "RECHAZADO", manual = true, revoked = false, consumed = true,
  audit = true, late = false, reused = false, score = 550 } = {}) {
  const pg = f.database;
  const reference = randomUUID(), grant = randomUUID(), root = reused ? randomUUID() : reference;
  const missing = status === "NO_EVALUADO";
  const source = missing ? null : JSON.stringify(baseline);
  const terms = { assessmentId: reference, providerStatus: status, policyVersion: 1, policyRevisionId: policy };
  const auth = { ...terms, source: "INTERNAL_EXCEPTION", authorizationKind: "MANUAL_SALE", exceptionId: grant, offer };
  const financial = { ...terms, authorizationSource: auth.source, authorizationKind: auth.authorizationKind,
    creditRiskExceptionId: grant, maxFinancedAmount: offer.maxFinancedAmount, resolvedMaxFinancedAmount: offer.maxFinancedAmount };
  const fields = service.APPROVAL_EVIDENCE.map(({ field }) => '"' + field + '"').join(",");
  const snapshot = { equipo: { plataforma: "IPHONE" }, creditAuthorization: auth,
    cliente: { cedula: "100000001" }, comisiones: { solicitudId: 101, dataCreditoAssessmentId: reference },
    financiero: { dataCredito: financial, selloFinanciero: { snapshot: { documento: "100000001" } } } };
  const { id } = (await pg.query(`INSERT INTO "Credito" ("contratoSnapshot",${fields})
    VALUES ($1,$2,$2,$2,$2,$2) RETURNING id`, [JSON.stringify(snapshot), png])).rows[0];
  const processUuid = randomUUID();
  await pg.query(`INSERT INTO "FirmaSeguroProcess" ("creditoId","processUuid",status,"completedAt")
    VALUES ($1,$2,'COMPLETED',CURRENT_TIMESTAMP)`, [id, processUuid]);
  for (const key of new Set([root, reference])) {
    await pg.query(`INSERT INTO "DataCreditoAssessment" ("id","status","score","decision","offer","transactionCode",
      "errorCode","retainedUntil","reusedFromAssessmentId") VALUES ($1,$2,$3,$4,$5,$6,$7,'2199-01-01',$8)`,
    [key, status, missing ? null : score, missing ? null : status, source, missing ? "07" : "01",
      missing ? "NO_EVALUABLE_INFORMATION" : null, key === root ? null : root]);
  }
  if (!manual) return { id, processUuid, grant, reference };
  await pg.query(`INSERT INTO "CreditoBorrador" (id,"creditoId","dataCreditoAssessmentId","manualSaleAuthorizationId")
    VALUES (101,$1,$2,$3)`, [id, reference, grant]);
  // The sale was completed in time. The grant itself has since expired for new uses.
  await pg.query(`INSERT INTO "ManualSaleAuthorization" (
    id,"mutationId","requestHash","solicitudId","assessmentId","rootAssessmentId","documentHash","surnameHash",
    platform,"providerEnvironment","userId","sedeId","aliadoId","actorUserId",reason,"riskAcknowledged",
    "maxFinancedAmount","initialPaymentPercentage","policyVersion","policyRevisionId","sourcePolicyVersion",
    "sourcePolicyRevisionId","sourceStatus","termsSource","providerStatus","transactionCode","errorCode",
    "sourceOffer","baselineOffer",offer,"createdAt","expiresAt","consumedAt","creditId","revokedAt")
    VALUES ($1,$2,'synthetic',101,$3,$4,'test-hash','test-surname','IPHONE','test',8,10,10,42,'Prueba interna reservada',
      TRUE,900000,20,1,$5,1,$5,$6,$7,'ACCEPTED',$8,$9,$10,$11,$12,'2020-01-01','2020-01-05',$13,$14,$15)`,
  [grant, randomUUID(), reference, root, policy, status, missing ? "ASSIGNED_NO_INFORMATION_BAND" : "ASSESSMENT_OFFER",
    missing ? "07" : "01", missing ? "NO_EVALUABLE_INFORMATION" : null, source, JSON.stringify(baseline), JSON.stringify(offer),
    consumed ? (late ? "2020-01-06" : "2020-01-03") : null, consumed ? id : null, revoked ? "2020-01-02" : null]);
  await pg.query(`INSERT INTO "ManualSaleAuthorizationAudit"
    ("authorizationId",action,"actorUserId","solicitudId","assessmentId","documentHash",reason)
    VALUES ($1,'AUTHORIZED',42,101,$2,'test-hash','Prueba interna reservada')`, [grant, reference]);
  if (audit && consumed) await pg.query(`INSERT INTO "ManualSaleAuthorizationAudit"
    ("authorizationId",action,"solicitudId","assessmentId","documentHash")
    VALUES ($1,'CONSUMED',101,$2,'test-hash')`, [grant, reference]);
  return { id, processUuid, grant, reference, root };
}

const confirm = (f, detail) => f.transaction(tx => service.approveCredit(tx, detail.id, {
  revision: detail.review.revision, reviewHash: detail.review.reviewHash, recordingId: detail.callRecording.recording?.id,
}, actor));

test("Central permite revisar la venta, sin suplantar el resultado original ni el OK del analista", async t => {
  const f = await fixture(t);
  const { id, processUuid, grant } = await sale(f);
  const original = () => f.database.query('SELECT * FROM "DataCreditoAssessment"').then(r => r.rows);
  const before = await original();
  const initial = await f.read(id);
  assert.equal(initial.manualSaleAuthorized, true);
  assert.equal(initial.review.status, "PENDING");
  assert.equal(initial.canApprove, false);
  assert.ok(initial.blockingReasons.some(reason => reason.includes("FirmaSeguro")));
  assert.equal(initial.initialPaymentPercentage, 20);
  assert.equal(initial.approvedLimit, 900000);
  assert.equal(initial.score, 550);
  assert.doesNotMatch(JSON.stringify(initial), new RegExp(grant + "|test-hash|Prueba interna reservada"));
  const signed = await f.recoverPdf(id, processUuid);
  assert.equal(signed.canApprove, false);
  assert.equal(signed.callRecording.required, true);
  assert.ok(signed.blockingReasons.some(reason => reason.includes("grabación")));
  await f.upload(id);
  const ready = await f.read(id);
  assert.equal(ready.canApprove, true);
  assert.deepEqual(Array.from(ready.blockingReasons), []);
  assert.equal((await confirm(f, ready)).item.review.status, "APPROVED");
  assert.equal((await confirm(f, ready)).unchanged, true);
  assert.deepEqual(await original(), before);
  assert.equal((await f.database.query(`SELECT COUNT(*)::int AS n FROM "CreditApprovalEvent" WHERE "eventType"='APPROVED'`)).rows[0].n, 1);
  assert.equal((await f.database.query('SELECT * FROM "LiquidacionAliadoCredito"')).rows.length, 0);
});

test("solo se reconoce la autorización consumida y verificada del mismo expediente", async t => {
  const f = await fixture(t);
  const pg = f.database;
  // Roll each case back so the same in-memory instance can also test the unique draft link.
  async function check(name, options, assertion) {
    await t.test(name, async () => {
      await pg.exec("BEGIN");
      try { await assertion(await sale(f, options)); }
      finally { await pg.exec("ROLLBACK"); }
    });
  }
  async function blocked({ id }) {
    const detail = await f.read(id);
    assert.equal(detail.canApprove, false);
    assert.notEqual(detail.manualSaleAuthorized, true);
    assert.ok(detail.blockingReasons.some(reason => reason.includes("autorización de venta manual")));
  }

  for (const status of ["APROBADO", "NO_EVALUADO"]) {
    await check("conserva " + status + " y la oferta de Central", { status }, async ({ id }) => {
      const detail = await f.read(id);
      assert.equal(detail.manualSaleAuthorized, true);
      assert.equal(detail.score, status === "NO_EVALUADO" ? null : 550);
      assert.equal(detail.initialPaymentPercentage, 20);
      assert.equal(detail.approvedLimit, 900000);
      assert.equal(detail.canApprove, false);
    });
  }
  for (const [name, options] of [
    ["solo hay datos en el contrato", { manual: false }],
    ["autorización sin consumir", { consumed: false }],
    ["autorización revocada", { revoked: true }],
    ["consumo posterior al vencimiento", { late: true }],
    ["sin auditoría de consumo", { audit: false }],
    ["puntaje fuera de rango", { score: 1001 }],
  ]) await check(name, options, blocked);

  await check("reconoce una autorización con puntaje original de la nueva banda", { status: "APROBADO", score: 1000 }, async ({ id }) => {
    const detail = await f.read(id);
    assert.equal(detail.manualSaleAuthorized, true);
    assert.equal(detail.score, 1000);
  });

  await check("una evaluación ordinaria no sustituye la autorización ausente", { manual: false, status: "APROBADO" }, async row => {
    await pg.query('UPDATE "DataCreditoAssessment" SET "creditId"=$1, "consumedAt"=CURRENT_TIMESTAMP', [row.id]);
    await blocked(row);
  });
  const changes = [
    ["otra solicitud", `UPDATE "CreditoBorrador" SET "creditoId"=999`],
    ["otro titular", `UPDATE "CreditoBorrador" SET "clienteDocumento"='12340001'`],
    ["documento diferente con la misma terminación", `UPDATE "CreditoBorrador" SET "clienteDocumento"='12340001';
      UPDATE "Credito" SET "clienteDocumento"='12340001'`],
    ["documento del sello distinto", `UPDATE "Credito" SET "contratoSnapshot"=jsonb_set("contratoSnapshot",'{financiero,selloFinanciero,snapshot,documento}','"12340001"')`],
    ["otra sede", `UPDATE "CreditoBorrador" SET "sedeId"=55`],
    ["otra plataforma", `UPDATE "CreditoBorrador" SET "plataforma"='ANDROID'`],
    ["otra autorización", `UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=gen_random_uuid()`],
    ["otra fuente", `UPDATE "DataCreditoAssessment" SET "documentHash"='other'`],
    ["consulta caducada para revisión", `UPDATE "DataCreditoAssessment" SET "retainedUntil"='2019-01-01'`],
    ["estado de origen alterado", `UPDATE "DataCreditoAssessment" SET status='APROBADO'`],
    ["fuente usada en otro crédito", `UPDATE "DataCreditoAssessment" SET "creditId"=123, "consumedAt"=CURRENT_TIMESTAMP`],
    ["cupo excedido", `UPDATE "Credito" SET "saldoBaseFinanciado"=950000`],
    ["inicial inferior a la autorizada", `UPDATE "Credito" SET "cuotaInicial"=100000`],
    ["otra modalidad de excepción", `UPDATE "Credito" SET "contratoSnapshot"=jsonb_set("contratoSnapshot",'{creditAuthorization,authorizationKind}','"PAID_CREDIT_CASE"')`],
    ["términos de Central alterados", `UPDATE "Credito" SET "contratoSnapshot"=jsonb_set("contratoSnapshot",'{creditAuthorization,offer,initialPaymentPercentage}','0')`],
    ["referencia financiera distinta", `UPDATE "Credito" SET "contratoSnapshot"=jsonb_set("contratoSnapshot",'{financiero,dataCredito,assessmentId}',to_jsonb(gen_random_uuid()))`],
  ];
  for (const [name, sql] of changes) {
    await check(name, {}, async row => {
      await pg.exec(sql);
      await blocked(row);
    });
  }
  for (const [control, sql, reason] of [
    ["foto de entrega", `UPDATE "Credito" SET "fotoEntregaDataUrl"=NULL`, /Falta evidencia válida: Foto de entrega/],
    ["crédito anulado", `UPDATE "Credito" SET estado='ANULADO'`, /anulado o cancelado/],
    ["equipo en reemplazo", `INSERT INTO "CreditDeviceReplacement" ("id","creditId","source","status") SELECT 'replacement-1',id,'APPROVAL_OPERATIONS','PENDING_ENROLLMENT' FROM "Credito"`, /remisión, el enrolamiento/],
  ]) {
    await check(control, {}, async row => {
      await pg.exec(sql);
      const detail = await f.read(row.id);
      assert.equal(detail.manualSaleAuthorized, true);
      assert.equal(detail.canApprove, false);
      assert.ok(detail.blockingReasons.some(message => reason.test(message)));
    });
  }
  await check("la reutilización exige una fuente original conservada", { reused: true }, async row => {
    assert.equal((await f.read(row.id)).manualSaleAuthorized, true);
    await pg.query('UPDATE "DataCreditoAssessment" SET "retainedUntil"=$1 WHERE id=$2', ["2019-01-01", row.root]);
    await blocked(row);
  });
});

test("una autorización válida no permite aprobar con novedades pendientes", async t => {
  const f = await fixture(t);
  const { id, processUuid } = await sale(f);
  await f.recoverPdf(id, processUuid);
  await f.upload(id);
  const ready = await f.read(id);
  assert.equal(ready.canApprove, true);
  await f.reportNovelty(id);
  const blocked = await f.read(id);
  assert.equal(blocked.manualSaleAuthorized, true);
  assert.equal(blocked.canApprove, false);
  assert.ok(blocked.blockingReasons.some(reason => reason.includes("novedades")));
  await assert.rejects(confirm(f, ready), error => error.code === "NOVELTY_PENDING");
});

test("el audio de una revisión sin evaluación se conserva, pero no habilita una autorización recién verificada", async t => {
  const f = await fixture(t);
  const { id, processUuid, reference } = await sale(f);
  await f.recoverPdf(id, processUuid);
  // Simulate the former assessment:null review without changing the signed contract.
  const retention = date => f.database.query('UPDATE "DataCreditoAssessment" SET "retainedUntil"=$1 WHERE id=$2', [date, reference]);
  await retention("2019-01-01");
  await f.upload(id, "previa");
  const previous = await f.read(id);
  const original = previous.callRecording.recording;
  assert.ok(original);
  await retention("2199-01-01");
  const current = await f.read(id);
  assert.equal(current.manualSaleAuthorized, true);
  assert.notEqual(current.review.reviewHash, previous.review.reviewHash);
  assert.equal(current.callRecording.recording, null);
  assert.equal(current.canApprove, false);
  assert.ok(current.blockingReasons.some(reason => reason.includes("grabación")));
  await assert.rejects(confirm(f, previous), error => error.code === "REVIEW_CHANGED");
  await f.upload(id, "actual");
  const updated = await f.read(id);
  assert.equal(updated.canApprove, true);
  assert.notEqual(updated.callRecording.recording.id, original.id);
  assert.equal((await f.physical(original.id)).sha256, original.sha256);
});

test("al confirmar se vuelve a verificar la fuente y se rechaza la revisión desactualizada", async t => {
  const f = await fixture(t);
  const { id, processUuid, reference } = await sale(f);
  await f.recoverPdf(id, processUuid);
  await f.upload(id);
  const detail = await f.read(id);
  assert.equal(detail.canApprove, true);
  await f.database.query('UPDATE "DataCreditoAssessment" SET "retainedUntil"=$1 WHERE id=$2', ["2019-01-01", reference]);
  await assert.rejects(confirm(f, detail), error => error.code === "REVIEW_CHANGED");
  const stale = await f.read(id);
  assert.equal(stale.canApprove, false);
  assert.equal(stale.review.status, "PENDING");
  assert.notEqual(stale.review.reviewHash, detail.review.reviewHash);
  assert.equal(stale.callRecording.recording, null);
  assert.equal((await f.physical(detail.callRecording.recording.id)).sha256, detail.callRecording.recording.sha256);
  assert.equal((await f.database.query(`SELECT * FROM "CreditApprovalEvent" WHERE "eventType"='APPROVED'`)).rows.length, 0);
});
