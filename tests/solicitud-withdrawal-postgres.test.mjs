import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import { solicitudWithdrawalSchemaStatements } from "../scripts/solicitud-withdrawal-schema.mjs";
import { canAuthorizeProtectedWithdrawal } from "../lib/solicitudes.ts";

const storageSource = readFileSync(new URL("../lib/solicitudes-storage.ts", import.meta.url), "utf8");
const ast = ts.createSourceFile("solicitudes-storage.ts", storageSource, ts.ScriptTarget.Latest, true);
const storageFunctions = [
  "SolicitudWithdrawalError", "lockProtectedWithdrawalTarget", "recordProtectedWithdrawal",
  "assertProtectedClosureNotInFlight", "requestProtectedSolicitudWithdrawal", "authorizeProtectedSolicitudWithdrawal",
  "getSolicitudDetail", "readAucoWithdrawalStatus",
];
const program = storageFunctions.map(name => {
  const declaration = ast.statements.find(node => node.name?.text === name);
  assert.ok(declaration, name);
  return declaration.getText(ast);
}).join("\n");

async function install(database) {
  for (const statement of solicitudWithdrawalSchemaStatements) await database.exec(statement);
}

async function fixture(t) {
  const database = new PGlite();
  t.after(() => database.close());
  await database.exec(`
    CREATE TABLE "CreditoBorrador" (
      "id" INTEGER PRIMARY KEY, "estado" TEXT NOT NULL DEFAULT 'ABIERTO',
      "currentStep" INTEGER NOT NULL DEFAULT 1, "creditoId" INTEGER, "closedReason" TEXT,
      "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "closedAt" TIMESTAMPTZ, "usuarioId" INTEGER DEFAULT 7, "vendedorId" INTEGER, "sedeId" INTEGER DEFAULT 2,
      "clienteDocumento" TEXT DEFAULT '12345678', "dataCreditoStatus" TEXT, "dataCreditoAssessmentId" UUID,
      "desistedByUserId" INTEGER, "desistedBySellerId" INTEGER,
      "expiresAt" TIMESTAMPTZ, "percentageContext" JSONB, "payload" JSONB NOT NULL DEFAULT '{}'::jsonb
    );
    CREATE TABLE "AucoFactoryProcess" ("draftId" INTEGER PRIMARY KEY, "state" TEXT,
      "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "faceHash" TEXT, "docHash" TEXT);
    CREATE TABLE "AucoFactoryAudit" ("draftId" INTEGER, "state" TEXT);
    CREATE TABLE "AucoWebhookInbox" ("processHash" TEXT, "kind" TEXT, "status" TEXT, "finished" BOOLEAN);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" INTEGER, "status" TEXT, "dispatchedAt" TIMESTAMPTZ);
    CREATE TABLE "Rol" ("id" INTEGER PRIMARY KEY, "nombre" TEXT);
    CREATE TABLE "Aliado" ("id" INTEGER PRIMARY KEY, "codigo" TEXT, "activo" BOOLEAN);
    CREATE TABLE "Sede" ("id" INTEGER PRIMARY KEY, "aliadoId" INTEGER, "activa" BOOLEAN);
    CREATE TABLE "Usuario" ("id" INTEGER PRIMARY KEY, "rolId" INTEGER, "sedeId" INTEGER, "activo" BOOLEAN, "nombre" TEXT);
    INSERT INTO "Rol" VALUES (1, 'ADMIN'),(2, 'ANALISTA_APROBACION');
    INSERT INTO "Aliado" VALUES (12, 'FINSERPAY', TRUE), (14, 'ALIADO', TRUE);
    INSERT INTO "Sede" VALUES (2, 14, TRUE),(3, 12, TRUE);
    INSERT INTO "Usuario" VALUES (7,1,2,TRUE,'Asesor de prueba'),(8,1,3,TRUE,'Admin de prueba'),(9,2,3,TRUE,'Analista de prueba');
  `);
  const adapter = db => ({
    $queryRawUnsafe: async (sql, ...values) => (await db.query(sql, values)).rows,
    $executeRawUnsafe: async (sql, ...values) => (await db.query(sql, values)).affectedRows,
  });
  const exports = {};
  runInNewContext(ts.transpileModule(program, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports,
    prisma: { ...adapter(database), $transaction: callback => database.transaction(tx => callback(adapter(tx))) },
    ensureSolicitudSchema: async () => {},
    ensureSecondCreditAuthorizationSchema: async () => {},
    ensureDataCreditoSchema: async () => {},
    ensureVeriffSchema: async () => {},
    ensureFirmaSeguroSchema: async () => {},
    expireStaleSolicitudes: async () => {},
    parseCompositeId: () => ({ source: "DRAFT" }),
    scopeOnlyFilters: filters => filters,
    readDraftRows: async (_viewer, filters) => (await database.query(
      'SELECT id AS "entityId", \'DRAFT\' AS source, "identitySigningReachedAt" IS NOT NULL AS "withdrawalProtected" FROM "CreditoBorrador" WHERE id = $1',
      [Number(filters.id.slice(2))],
    )).rows,
    serializeSolicitudRow: row => row,
    toIso: date => date.toISOString(),
    lockSolicitudOperationMutation: async () => {},
    lockIdentity: async () => {},
    canAuthorizeProtectedWithdrawal,
    canRequestProtectedSolicitudWithdrawal: (viewer, target) =>
      viewer.aliadoId === target.aliadoId && viewer.userId === target.usuarioId,
    findBlockingSolicitudByDocument: async () => null,
    SOLICITUD_WITHDRAWAL_REASON_MAX: 500,
  });
  return { database, ...exports };
}

test("el paso persistido y el historial de AUCO protegen aunque la solicitud retroceda", async t => {
  const { database } = await fixture(t);
  await database.exec(`
    INSERT INTO "CreditoBorrador" ("id", "currentStep") VALUES (1, 3), (2, 4), (3, 2), (4, 2);
    INSERT INTO "AucoFactoryProcess" ("draftId", "state") VALUES (1, 'READY'), (3, 'FACE_PENDING');
  `);
  await install(database);
  const flags = async () => (await database.query(
    'SELECT "identitySigningReachedAt" IS NOT NULL AS protected FROM "CreditoBorrador" ORDER BY id'
  )).rows.map(row => row.protected);
  assert.deepEqual(await flags(), [false, true, true, false]);
  await database.exec(`
    UPDATE "CreditoBorrador" SET "currentStep" = 4 WHERE id = 4;
    UPDATE "CreditoBorrador" SET "currentStep" = 2, "identitySigningReachedAt" = NULL WHERE id IN (2, 4);
  `);
  assert.deepEqual(await flags(), [false, true, true, true]);
  for (const reason of ["DESISTIDA", "DESISTIDO", "EXPIRADA_15_DIAS", "DUPLICADA", "RECHAZADA"]) {
    await assert.rejects(database.query(
      'UPDATE "CreditoBorrador" SET estado = \'CERRADO\', "closedReason" = $1 WHERE id = 4',
      [reason],
    ), { code: "23514" });
  }
  await assert.rejects(database.exec('DELETE FROM "CreditoBorrador" WHERE id = 4'), { code: "23514" });
  await install(database);
  assert.deepEqual(await flags(), [false, true, true, true]);
});

test("consulta mínima de desistimiento AUCO sin escrituras y con resolución por auditoría", async t => {
  const { database, readAucoWithdrawalStatus, requestProtectedSolicitudWithdrawal,
    authorizeProtectedSolicitudWithdrawal } = await fixture(t);
  await install(database);
  await database.exec(`
    ALTER TABLE "CreditoBorrador" ALTER COLUMN "closedAt" TYPE timestamptz(3);
    INSERT INTO "CreditoBorrador" ("id", "currentStep") VALUES (1, 4), (2, 3), (3, 4), (4, 4);
    UPDATE "CreditoBorrador" SET "currentStep" = 3, "expiresAt" = now() - interval '1 day' WHERE id=1;
    UPDATE "CreditoBorrador" SET "estado" = 'CERRADO', "creditoId" = 99, "closedReason" = 'FINALIZADA' WHERE id=4;
    INSERT INTO "AucoFactoryProcess" ("draftId", "state") VALUES (1, 'FACE_PENDING'), (2, 'READY'), (4, 'SIGNED');
  `);
  const analyst = {kind: "APPROVAL_ANALYST", userId: 9};
  const admin = {kind: "CENTRAL_ADMIN", userId: 8};
  const check = () => readAucoWithdrawalStatus(analyst, 1);
  await database.exec("BEGIN READ ONLY");
  try {
    assert.equal(await check(), "OPEN");
    for (const id of [2,3,4,5]) assert.equal(await readAucoWithdrawalStatus(admin, id), null);
    assert.equal(await readAucoWithdrawalStatus({kind:"ALLY_ADMIN",userId:7}, 1), null);
    assert.equal(await readAucoWithdrawalStatus({kind:"APPROVAL_ANALYST",userId:0}, 1), null);
  } finally {
    await database.exec("ROLLBACK");
  }
  await requestProtectedSolicitudWithdrawal({
    solicitudId: 1, userId: 7, viewer: {kind: "ALLY_ADMIN", userId: 7, aliadoId: 14},
  });
  assert.equal(await check(), "PAUSED");
  await authorizeProtectedSolicitudWithdrawal({
    solicitudId: 1, userId: 9, actorKind: analyst.kind, reason: "El cliente desistió de la venta.",
  });
  assert.equal(await check(), "WITHDRAWN");
  assert.equal(await readAucoWithdrawalStatus(admin, 1), "WITHDRAWN");
  assert.equal((await database.query('SELECT COUNT(*)::int n FROM "SolicitudWithdrawalAudit"')).rows[0].n, 2);
});

test("la pausa detiene el cierre y un administrador central audita el desistimiento exacto", async t => {
  const { database, requestProtectedSolicitudWithdrawal, authorizeProtectedSolicitudWithdrawal, getSolicitudDetail } = await fixture(t);
  await install(database);
  await database.exec(`
    INSERT INTO "CreditoBorrador" ("id", "currentStep") VALUES (1, 4), (2, 4);
    INSERT INTO "AucoFactoryProcess" ("draftId","state","faceHash") VALUES (1,'FACE_PENDING','simulated');
    INSERT INTO "FirmaSeguroDraftDispatch" VALUES (1,'DISPATCHING',CURRENT_TIMESTAMP);
  `);
  const request = { solicitudId: 1, userId: 7, viewer: { kind: "ALLY_ADMIN", userId: 7, aliadoId: 14 } };
  await assert.rejects(requestProtectedSolicitudWithdrawal({ ...request, viewer: { ...request.viewer, aliadoId: 13 } }), { status: 403 });
  assert.equal((await requestProtectedSolicitudWithdrawal(request)).changed, true);
  assert.equal((await requestProtectedSolicitudWithdrawal(request)).changed, false);
  await assert.rejects(database.exec('UPDATE "CreditoBorrador" SET "currentStep" = 3 WHERE id = 1'), {
    code: "23514", message: "SOLICITUD_DESISTIMIENTO_PENDIENTE",
  });
  await assert.rejects(database.exec(`
    UPDATE "CreditoBorrador" SET "withdrawalRequestedAt" = NULL,
      "estado" = 'CERRADO', "closedReason" = 'FINALIZADA', "creditoId" = 123 WHERE id = 1
  `), { code: "23514" });
  const closure = { solicitudId: 1, userId: 8, actorKind: "CENTRAL_ADMIN", reason: "El cliente solicitó detener el crédito." };
  await assert.rejects(authorizeProtectedSolicitudWithdrawal({ ...closure, reason: " " }), { status: 400 });
  await assert.rejects(authorizeProtectedSolicitudWithdrawal({ ...closure, userId: 7 }), { status: 403 });
  await assert.rejects(authorizeProtectedSolicitudWithdrawal(closure), { code: "SOLICITUD_ENVIO_FIRMA_PENDIENTE" });
  await database.exec(`UPDATE "FirmaSeguroDraftDispatch" SET "dispatchedAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute'`);
  assert.equal((await authorizeProtectedSolicitudWithdrawal(closure)).changed, true);
  assert.equal((await authorizeProtectedSolicitudWithdrawal(closure)).changed, false);
  const drafts = (await database.query('SELECT id, estado, "closedReason" FROM "CreditoBorrador" ORDER BY id')).rows;
  assert.deepEqual(drafts, [
    { id: 1, estado: "CERRADO", closedReason: "DESISTIDA" }, { id: 2, estado: "ABIERTO", closedReason: null },
  ]);
  const [requested, withdrawn] = (await database.query('SELECT * FROM "SolicitudWithdrawalAudit" ORDER BY "action"')).rows;
  assert.equal(requested.actorId, 7);
  assert.equal(withdrawn.actorId, 8);
  assert.equal(withdrawn.reason, closure.reason);
  assert.equal(withdrawn.aucoState, "FACE_PENDING");
  assert.equal(withdrawn.billableConsumption, "PROVIDER_PROCESS_EXISTS");
  assert.ok(withdrawn.createdAt);
  const central = await getSolicitudDetail({ viewer: { kind: "CENTRAL_ADMIN" }, filters: { id: "D-1" } });
  assert.equal(central.withdrawalAudit.length, 2);
  assert.equal(central.withdrawalAudit[1].actorName, "Admin de prueba");
  assert.equal(central.withdrawalAudit[1].reason, closure.reason);
  assert.equal(central.withdrawalAudit[1].createdAt, withdrawn.createdAt.toISOString());
  const ally = await getSolicitudDetail({ viewer: { kind: "ALLY_ADMIN" }, filters: { id: "D-1" } });
  assert.equal(Object.hasOwn(ally, "withdrawalAudit"), false);
  await assert.rejects(database.exec('DELETE FROM "SolicitudWithdrawalAudit"'), { code: "23514" });
});

test("el analista nominal puede cerrar una pausa o una solicitud protegida sin QR y con retroceso", async t => {
  const { database, requestProtectedSolicitudWithdrawal, authorizeProtectedSolicitudWithdrawal, getSolicitudDetail } = await fixture(t);
  await install(database);
  await database.exec(`
    INSERT INTO "CreditoBorrador" (id,"currentStep") VALUES (1,4), (2,4), (3,3), (4,4), (5,4);
    UPDATE "CreditoBorrador" SET "currentStep" = 2 WHERE id = 1;
    UPDATE "CreditoBorrador" SET "estado" = 'CERRADO', "creditoId" = 55, "closedReason" = 'FINALIZADA' WHERE id = 4;
    INSERT INTO "AucoFactoryProcess" ("draftId","state","faceHash") VALUES (2,'FACE_RESERVED','simulated');
    INSERT INTO "Usuario" VALUES (10,2,2,TRUE,'Analista aliado'),(11,2,3,FALSE,'Inactivo');
  `);
  const closure = { solicitudId: 1, userId: 9, actorKind: "APPROVAL_ANALYST", reason: "  Retiro solicitado por el cliente  " };
  for (const invalid of [{ userId: 8 }, { userId: 10 }, { userId: 11 }, { actorKind: "CENTRAL_ADMIN" }, { actorKind: "SELLER" }]) {
    await assert.rejects(authorizeProtectedSolicitudWithdrawal({ ...closure, ...invalid }), { status: 403 });
  }
  for (const reason of [null, "  ", "x".repeat(501)]) {
    await assert.rejects(authorizeProtectedSolicitudWithdrawal({ ...closure, reason }), { status: 400 });
  }
  for (const solicitudId of [3, 4]) {
    assert.equal((await authorizeProtectedSolicitudWithdrawal({ ...closure, solicitudId })).changed, false);
  }
  await requestProtectedSolicitudWithdrawal({
    solicitudId: 2, userId: 7, viewer: { kind: "ALLY_ADMIN", userId: 7, aliadoId: 14 },
  });
  for (const solicitudId of [1, 2]) {
    assert.equal((await authorizeProtectedSolicitudWithdrawal({ ...closure, solicitudId })).changed, true);
    assert.equal((await authorizeProtectedSolicitudWithdrawal({ ...closure, solicitudId })).changed, false);
    const detail = await getSolicitudDetail({ viewer: { kind: "APPROVAL_ANALYST", userId: 9 }, filters: { id: "D-" + solicitudId } });
    assert.equal(detail.withdrawalAudit.length, solicitudId);
    const audit = detail.withdrawalAudit.at(-1);
    assert.equal(audit.reason, closure.reason.trim());
    assert.equal(audit.actorId, closure.userId);
    assert.equal(audit.actorName, "Analista de prueba");
    assert.equal(audit.aucoState, solicitudId === 1 ? "UNASSIGNED" : "FACE_RESERVED");
    assert.equal(audit.billableConsumption, solicitudId === 1 ? "NO_KNOWN_CREATION" : "PENDING_RECONCILIATION");
    const [row] = (await database.query('SELECT "closedAt", "desistedByUserId" FROM "CreditoBorrador" WHERE id = $1', [solicitudId])).rows;
    assert.equal(audit.createdAt, row.closedAt.toISOString());
    assert.equal(row.desistedByUserId, closure.userId);
  }
  assert.deepEqual((await database.query('SELECT id, "closedReason" FROM "CreditoBorrador" WHERE id >= 3 ORDER BY id')).rows, [
    { id: 3, closedReason: null }, { id: 4, closedReason: "FINALIZADA" }, { id: 5, closedReason: null },
  ]);
  assert.equal((await database.query('SELECT * FROM "SolicitudWithdrawalAudit"')).rows.length, 3);
});

test("se conserva un rechazo definitivo de AUCO respaldado por el evento de la validación", async t => {
  const { database } = await fixture(t);
  await install(database);
  await database.exec(`
    INSERT INTO "CreditoBorrador" ("id", "currentStep") VALUES (1, 4);
    INSERT INTO "AucoFactoryProcess" ("draftId","state","faceHash") VALUES (1,'FACE_PENDING','simulated');
    INSERT INTO "AucoWebhookInbox" VALUES ('simulated','veriface','INVALIDATED',TRUE);
  `);
  await database.transaction(async tx => {
    await tx.exec(`UPDATE "AucoFactoryProcess" SET "state" = 'BLOCKED' WHERE "draftId" = 1`);
    await tx.exec(`UPDATE "CreditoBorrador" SET estado = 'CERRADO', "closedReason" = 'RECHAZADA' WHERE id = 1`);
  });
  const [draft] = (await database.query('SELECT "closedReason" FROM "CreditoBorrador" WHERE id = 1')).rows;
  assert.equal(draft.closedReason, "RECHAZADA");
});

test("el despliegue respeta créditos finalizados y borradores ya vencidos o archivados", async t => {
  const { database } = await fixture(t);
  await database.exec(`
    INSERT INTO "CreditoBorrador" (id, "currentStep", estado, "closedReason", "creditoId", "expiresAt") VALUES
      (1, 5, 'CERRADO', 'FINALIZADA', 101, NULL),
      (2, 4, 'CERRADO', 'RECHAZADA', NULL, NULL),
      (3, 4, 'ABIERTO', NULL, NULL, CURRENT_TIMESTAMP - INTERVAL '1 day'),
      (4, 2, 'ABIERTO', NULL, NULL, CURRENT_TIMESTAMP - INTERVAL '1 day');
    INSERT INTO "AucoFactoryProcess" ("draftId", "state") VALUES (1, 'SIGNED'), (4, 'FACE_PENDING');
    CREATE TABLE "FirmaSeguroProcess" ("draftId" INTEGER, "createdAt" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO "FirmaSeguroProcess" ("draftId") VALUES (2), (3);
  `);
  await install(database);
  const markers = () => database.query(`
    SELECT id, "identitySigningReachedAt" IS NOT NULL AS protected FROM "CreditoBorrador" ORDER BY id
  `);
  assert.deepEqual((await markers()).rows.map(row => row.protected), [false, false, false, false]);
  await database.exec(`
    UPDATE "CreditoBorrador" SET "closedAt" = CURRENT_TIMESTAMP WHERE id = 1;
    UPDATE "CreditoBorrador" SET estado = 'ABIERTO', "closedReason" = NULL, "closedAt" = NULL WHERE id = 2;
    UPDATE "CreditoBorrador" SET estado = 'CERRADO', "closedReason" = 'EXPIRADA_15_DIAS' WHERE id IN (3, 4);
  `);
  assert.deepEqual((await markers()).rows.map(row => row.protected), [false, true, false, false]);
  await assert.rejects(database.exec(`
    UPDATE "CreditoBorrador" SET estado = 'CERRADO', "closedReason" = 'DESISTIDA' WHERE id = 2
  `), { code: "23514" });
  const [credit] = (await database.query('SELECT "creditoId", "closedReason" FROM "CreditoBorrador" WHERE id = 1')).rows;
  assert.deepEqual(credit, { creditoId: 101, closedReason: "FINALIZADA" });
  const expired = (await database.query(`SELECT id FROM "CreditoBorrador" WHERE "closedReason" = 'EXPIRADA_15_DIAS' ORDER BY id`)).rows;
  assert.deepEqual(expired.map(row => row.id), [3, 4]);
});

test("la retención puede limpiar el contexto de cupo sin editar solicitudes pausadas, desistidas ni su auditoría", async t => {
  const { database, requestProtectedSolicitudWithdrawal, authorizeProtectedSolicitudWithdrawal } = await fixture(t);
  await install(database);
  await database.exec(`
    INSERT INTO "CreditoBorrador" (id, "currentStep", "percentageContext") VALUES
      (1, 4, '{"active":true}'), (2, 4, '{"active":true}');
  `);
  const viewer = { kind: "ALLY_ADMIN", userId: 7, aliadoId: 14 };
  for (const solicitudId of [1, 2]) {
    assert.equal((await requestProtectedSolicitudWithdrawal({ solicitudId, userId: 7, viewer })).changed, true);
  }
  assert.equal((await authorizeProtectedSolicitudWithdrawal({
    solicitudId: 2, userId: 8, actorKind: "CENTRAL_ADMIN", reason: "El cliente solicitó detener el crédito.",
  })).changed, true);
  await assert.rejects(database.exec(`
    UPDATE "CreditoBorrador" SET "percentageContext" = NULL, "clienteDocumento" = '456' WHERE id = 1
  `), { code: "23514", message: "SOLICITUD_DESISTIMIENTO_PENDIENTE" });
  await assert.rejects(database.exec(`
    UPDATE "CreditoBorrador" SET "percentageContext" = '{"active":false}' WHERE id = 2
  `), { code: "23514", message: "SOLICITUD_DESISTIMIENTO_PENDIENTE" });
  const auditRows = async () => (await database.query(`
    SELECT * FROM "SolicitudWithdrawalAudit" ORDER BY "draftId", "action"
  `)).rows;
  const before = await auditRows();
  assert.equal(before.length, 3);
  await database.exec(`
    UPDATE "CreditoBorrador" SET "percentageContext" = NULL, "updatedAt" = CURRENT_TIMESTAMP WHERE id IN (1, 2)
  `);
  assert.deepEqual(await auditRows(), before);
  assert.deepEqual((await database.query(`
    SELECT estado, "closedReason", "percentageContext" FROM "CreditoBorrador" ORDER BY id
  `)).rows, [
    { estado: "ABIERTO", closedReason: null, percentageContext: null },
    { estado: "CERRADO", closedReason: "DESISTIDA", percentageContext: null },
  ]);
});

test("el rechazo legítimo de Veriff conserva el intento vigente y no reemplaza AUCO ni la pausa", async t => {
  const { database, requestProtectedSolicitudWithdrawal } = await fixture(t);
  await install(database);
  await database.exec(`
    CREATE TABLE "VeriffIdentityValidation" (id INTEGER PRIMARY KEY, "draftId" INTEGER,
      "creditoId" INTEGER, "usuarioId" INTEGER NOT NULL DEFAULT 7, "vendedorId" INTEGER, "sedeId" INTEGER NOT NULL DEFAULT 2,
      "status" TEXT NOT NULL, "decisionPayload" JSONB, "webhookPayload" JSONB);
    INSERT INTO "CreditoBorrador" (id, "currentStep", "dataCreditoAssessmentId") VALUES
      (1, 4, NULL), (2, 4, NULL), (3, 4, '00000000-0000-4000-8000-000000000001'),
      (4, 4, NULL), (5, 4, NULL);
    INSERT INTO "AucoFactoryProcess" ("draftId", "state") VALUES (2, 'READY');
    INSERT INTO "VeriffIdentityValidation" (id, "draftId", status, "decisionPayload") VALUES
      (100, 1, 'DECLINED', NULL), (200, 2, 'DECLINED', NULL),
      (300, 3, 'APPROVED', '{"verification":{"person":{"idNumber":"11111"}}}'),
      (400, 4, 'DECLINED', NULL), (401, 4, 'PENDING', NULL), (500, 5, 'DECLINED', NULL);
  `);
  const viewer = { kind: "ALLY_ADMIN", userId: 7, aliadoId: 14 };
  assert.equal((await requestProtectedSolicitudWithdrawal({ solicitudId: 5, userId: 7, viewer })).changed, true);
  const decline = (id, status = "DECLINED") => database.query(`
    UPDATE "CreditoBorrador" SET estado = 'CERRADO', "closedReason" = 'RECHAZADA',
      "payload" = jsonb_build_object('veriffStatus', $2::text, 'veriffDeclinedAttempts', 1,
        'veriffRejectedAt', CURRENT_TIMESTAMP)
    WHERE id = $1
  `, [id, status]);
  await decline(1);
  for (const id of [2, 4, 5]) await assert.rejects(decline(id), { code: "23514" });
  const identityFailure = (attemptId, code) => database.query(`
    UPDATE "CreditoBorrador" SET estado = 'CERRADO', "closedReason" = 'RECHAZADA',
      "payload" = jsonb_build_object('veriffStatus', 'IDENTITY_DOCUMENT_REJECTED',
        'veriffValidationId', $1::integer, 'dataCreditoErrorCode', $2::text, 'veriffIdentityRejectionCode', $2::text,
        'veriffRejectedAt', CURRENT_TIMESTAMP)
    WHERE id = 3
  `, [attemptId, code]);
  await assert.rejects(identityFailure(100, "DATACREDITO_VERIFF_DOCUMENT_MISMATCH"), { code: "23514" });
  await assert.rejects(identityFailure(300, "DATACREDITO_VERIFF_DOCUMENT_CONFLICT"), { code: "23514" });
  await identityFailure(300, "DATACREDITO_VERIFF_DOCUMENT_MISMATCH");
  const rejected = (await database.query(`SELECT id FROM "CreditoBorrador" WHERE "closedReason" = 'RECHAZADA' ORDER BY id`)).rows;
  assert.deepEqual(rejected.map(row => row.id), [1, 3]);
});
