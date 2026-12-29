import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";
import { EXPORT_FIXTURE_SQL } from "./helpers/solicitudes-export-fixture.mjs";
import { solicitudWithdrawalSchemaStatements } from "../scripts/solicitud-withdrawal-schema.mjs";

const jiti = createJiti(import.meta.url);
const { normalizeExportFilters } = await jiti.import("../lib/solicitudes-export-core.ts");
const { countExportRows, iterateExportRows } = await jiti.import("../lib/solicitudes-export-data.ts");
const core = loadReissueModule("lib/solicitudes.ts", {}, { URLSearchParams });
const central = { kind: "CENTRAL_ADMIN", userId: 1, aliadoId: null, sedeId: null, vendedorId: null };
const ally = { ...central, kind: "ALLY_ADMIN", aliadoId: 1 };
const supervisor = { ...ally, kind: "SUPERVISOR", sedeId: 10 };
const seller = { ...supervisor, kind: "SELLER", vendedorId: 100 };
const filters = (values = {}) => core.normalizeSolicitudFilters(new URLSearchParams({ pageSize: "100", ...values }));
let pg;
let storage;
let actionCalls = 0;
const statements = [];
const db = {
  $transaction: (run, options) => {
    assert.equal(options.isolationLevel, "RepeatableRead");
    return pg.transaction((tx) => run({
      $queryRawUnsafe: async (sql, ...values) => {
        statements.push({ sql, values });
        return (await tx.query(sql, values)).rows;
      },
    }));
  },
  $queryRawUnsafe: async (sql, ...values) => {
    statements.push({ sql, values });
    return (await pg.query(sql, values)).rows;
  },
  aliado: { findMany: async () => [] },
  sede: { findMany: async () => [] },
  vendedor: { findMany: async () => [] },
};
const ids = (items) => Array.from(items, (item) => item.id);
const list = (day, viewer = central, extra = {}) => storage.listSolicitudes({ viewer, filters: filters({ desde: day, hasta: day, ...extra }) });
async function exported(day, viewer = central, changes = {}) {
  const selection = normalizeExportFilters({ period: "range", desde: day, hasta: day, ...changes });
  const rows = [];
  for await (const row of iterateExportRows(viewer, selection, db, 2)) rows.push(row);
  assert.equal(await countExportRows(viewer, selection, db), rows.length);
  return rows;
}

before(async () => {
  pg = new PGlite();
  await pg.exec(EXPORT_FIXTURE_SQL + `
    ALTER TABLE "CreditoBorrador" ADD COLUMN IF NOT EXISTS "manualSaleAuthorizationId" uuid;
    ALTER TABLE "CreditoBorrador" ADD COLUMN IF NOT EXISTS "creditRiskExceptionId" uuid;
    TRUNCATE "Credito", "CreditoBorrador", "DataCreditoAssessment", "VeriffIdentityValidation", "FirmaSeguroProcess", "CreditSadminRegistration";
    CREATE TABLE "Usuario" (id integer PRIMARY KEY, nombre text);
    INSERT INTO "Usuario" VALUES (1,'Usuario de prueba');
    ALTER TABLE "Credito" ADD COLUMN "usuarioId" integer DEFAULT 1, ADD COLUMN "updatedAt" timestamp DEFAULT '2026-10-22';
    ALTER TABLE "CreditoBorrador" ADD COLUMN "usuarioId" integer DEFAULT 1,
      ADD COLUMN "updatedAt" timestamptz DEFAULT '2026-10-22', ADD COLUMN "closedAt" timestamptz,
      ADD COLUMN "dataCreditoStatus" text, ADD COLUMN "dataCreditoErrorCode" text,
      ADD COLUMN "desistedByUserId" integer, ADD COLUMN "desistedBySellerId" integer;
    ALTER TABLE "VeriffIdentityValidation" ADD COLUMN "creditoId" integer;
    ALTER TABLE "FirmaSeguroProcess" ADD COLUMN "creditoId" integer, ADD COLUMN "supersededAt" timestamptz, ADD COLUMN "createdAt" timestamp;
    -- Tests use one connection; no lock contention is simulated.
    CREATE FUNCTION pg_try_advisory_xact_lock(integer,integer) RETURNS boolean LANGUAGE sql AS 'SELECT true';
    INSERT INTO "Credito" (id,"sedeId","vendedorId",folio,"createdAt","fechaCredito",estado,"clienteNombre","clienteDocumento") VALUES
      (101,10,100,'TEST-101','2026-10-18 00:17:39','2026-10-18 00:17:39','GENERADO','Cliente 101','10001'),
      (102,10,100,'TEST-102','2026-10-17 04:59:59.999','2026-10-17 04:59:59.999','GENERADO','Cliente 102','10002'),
      (103,10,100,'TEST-103','2026-10-17 05:00:00','2026-10-17 05:00:00','GENERADO','Cliente 103','10003'),
      (104,10,100,'TEST-104','2026-10-18 04:59:59.999','2026-10-18 04:59:59.999','GENERADO','Cliente 104','10004'),
      (105,10,100,'TEST-105','2026-10-18 05:00:00','2026-10-18 05:00:00','GENERADO','Cliente 105','10005'),
      (106,10,100,'TEST-106','2026-10-22 15:00:00','2026-10-17 15:00:00','GENERADO','Importado después','10006'),
      (107,20,200,'TEST-107','2026-10-17 16:00:00','2026-10-17 16:00:00','GENERADO','Otro aliado','10007'),
      (108,11,101,'TEST-108','2026-10-17 17:00:00','2026-10-17 17:00:00','GENERADO','Otra sede','10008'),
      (109,10,100,'TEST-109','2026-10-13 16:00:00','2026-10-13 16:00:00','GENERADO','Crédito anterior','10009');
    INSERT INTO "CreditoBorrador" (id,"sedeId","vendedorId","creditoId","createdAt",estado,"closedReason","expiresAt","currentStep","clienteNombre","clienteDocumento","dataCreditoStatus") VALUES
      (201,10,100,101,'2026-10-13 14:00:00+00','CERRADO','FINALIZADA','2099-01-01',5,'Cliente 101','10001','APROBADO'),
      (202,10,100,null,'2026-10-13 14:00:00+00','ABIERTO',null,'2099-01-01',5,'Aprobado sin crédito','20002','APROBADO'),
      (203,10,100,null,'2026-10-17 14:00:00+00','ABIERTO',null,'2099-01-01',1,'Consulta actual','20003','PENDING');
    SET TIME ZONE 'America/Los_Angeles';
  `);
  for (const statement of solicitudWithdrawalSchemaStatements) await pg.exec(statement);
  const noSchemaChange = async () => {};
  storage = loadReissueModule("lib/solicitudes-storage.ts", {
    "@/lib/second-credit-authorization": {},
    "@/scripts/solicitud-withdrawal-schema.mjs": { solicitudWithdrawalSchemaStatements },
    "@/lib/auco/evidence": { assignNewDraft: () => assert.fail("lectura sin asignación"), aucoPhase: () => assert.fail("el muro consulta en lote") },
    "@/lib/auco/solicitud-state": loadReissueModule("lib/auco/solicitud-state.ts"),
    "@/lib/datacredito/percentage-control-storage": {},
    "@/lib/datacredito/risk-exception-display-sql": { activeRiskExceptionSql: () => "false" },
    "@/lib/datacredito/paid-credit-case-display-sql": { activePaidCreditCaseSql: () => "false" },
    "@/lib/datacredito/manual-sale-authorization-display-sql": { activeManualSaleAuthorizationSql: () => "false" },
    "@/lib/prisma": { default: db },
    "@/lib/document-blacklist": {},
    "@/lib/solicitud-blacklist-locks": {},
    "@/lib/datacredito/storage": { ensureDataCreditoSchema: noSchemaChange },
    "@/lib/firmaseguro-status": loadReissueModule("lib/firmaseguro-status.ts"),
    "@/lib/firmaseguro-storage": { ensureFirmaSeguroSchema: noSchemaChange, SOLICITUD_OPERATION_LOCK_NAMESPACE: 1 },
    "@/lib/delivery-evidence-draft": {},
    "@/lib/veriff-storage": { ensureVeriffSchema: noSchemaChange },
    "@/lib/firmaseguro-draft-dispatch-ledger": {},
    "@/lib/approval-request-correction-core": {},
    "@/lib/approval-request-financial-correction-core": {},
    "@/lib/approval-request-evidence-correction-core": {},
    "@/lib/credit-imei-confirmation": {},
    "@/lib/solicitudes": { ...core, getSolicitudActions(input) {
      actionCalls++;
      return core.getSolicitudActions(input);
    } },
  }, { process: { env: { NODE_ENV: "production" } } });
});
after(async () => { await pg?.close(); });

test("la página mantiene el orden, las fechas y el alcance sin preparar acciones fuera de ella", async () => {
  for (const viewer of [central, ally, supervisor, seller]) {
    const full = await list("2026-10-17", viewer);
    assert.ok(full.total > 1);
    actionCalls = 0;
    const second = await list("2026-10-17", viewer, { pageSize: "1", page: "2" });
    assert.equal(actionCalls, 1);
    assert.equal(second.total, full.total);
    assert.equal(second.page, 2);
    assert.deepEqual(second.items[0], full.items[1]);
  }
});

test("consulta del 13 finalizada el 17: operación y finalización del crédito, inicio histórico intacto", async () => {
  const response = await list("2026-10-17");
  const credit = response.items.find((item) => item.id === "C-101");
  assert.ok(credit);
  assert.equal(credit.operationAt, "2026-10-18T00:17:39.000Z");
  assert.equal(credit.finalizedAt, credit.operationAt);
  assert.equal(credit.createdAt, "2026-10-13T14:00:00.000Z");
  assert.equal(credit.timeline.find((event) => event.key === "CREADA").at, credit.createdAt);
  assert.equal(credit.timeline.find((event) => event.key === "CREDITO").at, credit.operationAt);
  assert.equal((await list("2026-10-13")).items.some((item) => item.id === "C-101"), false);
  const detail = await storage.getSolicitudDetail({ viewer: central, filters: filters({ id: "C-101" }), readOnly: true });
  assert.equal(detail.operationAt, credit.operationAt);
  assert.equal(detail.createdAt, credit.createdAt);
  const original = (await pg.query(`SELECT "createdAt" FROM "CreditoBorrador" WHERE id=201`)).rows[0];
  assert.equal(original.createdAt.toISOString(), "2026-10-13T14:00:00.000Z");
});

test("Bogotá incluye exactamente el día operativo y ordena por operación, no por creación o actualización", async () => {
  const response = await list("2026-10-17");
  assert.deepEqual(ids(response.items), ["C-104", "C-101", "C-108", "C-107", "C-106", "D-203", "C-103"]);
  assert.equal(response.total, 7);
  assert.deepEqual(ids((await list("2026-10-16")).items), ["C-102"]);
  assert.deepEqual(ids((await list("2026-10-18")).items), ["C-105"]);
  assert.equal((await list("2026-10-22")).total, 0, "la importación posterior no cambia el periodo del crédito");
  const first = await list("2026-10-17", central, { pageSize: "2" });
  const before = statements.length;
  const second = await list("2026-10-17", central, { pageSize: "2", page: "2" });
  const pageQueries = statements.slice(before).filter(({ sql }) => sql.includes('AS "entityId"'));
  assert.equal(pageQueries.length, 3, "dos lecturas de selección y solo un detalle para créditos");
  for (const { sql } of pageQueries.slice(0, 2)) {
    assert.doesNotMatch(sql, /FirmaSeguroProcess|VeriffIdentityValidation|contratoSnapshot|clienteNombre|CreditSadminRegistration/);
  }
  assert.match(pageQueries[2].sql, /c\."id" = ANY/);
  assert.deepEqual(Array.from(pageQueries[2].values.at(-1)), [108, 107]);
  assert.equal(first.total, 7);
  assert.deepEqual(ids(first.items), ["C-104", "C-101"]);
  assert.deepEqual(ids(second.items), ["C-108", "C-107"]);
});

test("una aprobación sin crédito conserva la fecha de consulta; ediciones o recuperación posteriores no la sustituyen", async () => {
  const pending = (await list("2026-10-13")).items.find((item) => item.id === "D-202");
  assert.ok(pending);
  assert.equal(pending.source, "DRAFT");
  assert.equal(pending.estado, "PROCESO");
  assert.equal(pending.operationAt, "2026-10-13T14:00:00.000Z");
  assert.equal(pending.finalizedAt, null);
  assert.equal(pending.timeline.some((event) => event.key === "CREDITO"), false);
  const beforeIds = ids((await list("2026-10-17")).items);
  await pg.exec(`UPDATE "Credito" SET "updatedAt"='2026-12-01' WHERE id=101;
    UPDATE "CreditoBorrador" SET "updatedAt"='2026-12-01' WHERE id=201;`);
  const after = await list("2026-10-17");
  assert.deepEqual(ids(after.items), beforeIds);
  assert.equal(after.items.find((item) => item.id === "C-101").operationAt, "2026-10-18T00:17:39.000Z");
});

test("lista y detalle mantienen restricciones de aliado, sede y asesor al usar fecha operativa", async () => {
  assert.deepEqual(ids((await list("2026-10-17", ally)).items), ["C-104", "C-101", "C-108", "C-106", "D-203", "C-103"]);
  for (const viewer of [supervisor, seller]) {
    assert.deepEqual(ids((await list("2026-10-17", viewer)).items), ["C-104", "C-101", "C-106", "D-203", "C-103"]);
    assert.equal((await list("2026-10-17", viewer, { sedeId: "20" })).total, 0);
    assert.equal(await storage.getSolicitudDetail({ viewer, filters: filters({ id: "C-107" }), readOnly: true }), null);
  }
});

test("rechazo sin consulta permanece visible sin atribuirlo al proveedor en el muro ni crear evaluación", async () => {
  await pg.exec(`INSERT INTO "CreditoBorrador"(id,"sedeId","vendedorId","createdAt",estado,"closedReason","currentStep","clienteDocumento")
    VALUES(204,10,100,'2026-10-24 15:00:00+00','CERRADO','RECHAZADA',1,'20004')`);
  // A historical closure alone or a different scope must not add a row.
  const visible = async () => [
    (await list("2026-10-24", seller)).items.some(r => r.id === "D-204"),
    (await exported("2026-10-24")).some(r => r.entityId === 204),
  ];
  assert.deepEqual(await visible(),[false,false]);
  await pg.exec(`INSERT INTO "DataCreditoPercentageDecision" VALUES (204,'REJECT',2,10,1,100)`);
  assert.deepEqual(await visible(),[false,false]);
  await pg.exec(`UPDATE "DataCreditoPercentageDecision" SET "allyId"=1,"sellerId"=101`);
  assert.deepEqual(await visible(),[false,false]);
  await pg.exec(`UPDATE "DataCreditoPercentageDecision" SET "sellerId"=100,decision='QUERY'`);
  assert.deepEqual(await visible(),[false,false]);
  await pg.exec(`UPDATE "DataCreditoPercentageDecision" SET decision='REJECT'`);
  assert.deepEqual(await visible(),[true,true]);
  const request = (await list("2026-10-24", seller)).items.find(r => r.id === "D-204");
  assert.equal(request.estado, "RECHAZADA");
  assert.ok(!request.timeline.some(entry => entry.key === "DATACREDITO"));
  assert.deepEqual(Array.from(request.actions), ["VER_DETALLE"]);
  assert.equal(request.retomarHref, null);
  const exportedRequest = (await exported("2026-10-24")).find(r => r.entityId === 204);
  assert.equal(exportedRequest.estado, "Rechazada");
});

test("exportación y conteo usan el mismo día Bogotá de la lista y conservan createdAt original", async () => {
  for (const day of ["2026-10-13", "2026-10-16", "2026-10-17", "2026-10-18", "2026-10-22"]) {
    const rows = await exported(day);
    const listIds = ids((await list(day)).items).sort();
    assert.deepEqual(rows.map((row) => `${row.source === "CREDIT" ? "C" : "D"}-${row.entityId}`).sort(), listIds, day);
  }
  const credit = (await exported("2026-10-17")).find((row) => row.entityId === 101);
  assert.equal(credit.createdAt.toISOString(), "2026-10-13T14:00:00.000Z");
  assert.equal(credit.operationAt.toISOString(), "2026-10-18T00:17:39.000Z");
  const restricted = await exported("2026-10-17", ally);
  assert(restricted.every((row) => row.aliadoId === 1));
  await assert.rejects(exported("2026-10-17", ally, { sedeIds: [20] }), { status: 403 });
  assert(statements.some(({ sql }) => /"operationAt" >=/.test(sql)), "el filtro de export se aplica en SQL");
});

test("AUCO gobierna el muro y la descarga aunque el paso sea posterior, incluso con alertas", async () => {
  await pg.exec(`CREATE TABLE "AucoFactoryProcess" ("draftId" integer PRIMARY KEY, "creditoId" integer UNIQUE,
    "state" text, "updatedAt" timestamptz DEFAULT now(), "completedAt" timestamptz, "faceHash" text, "docHash" text);
    CREATE TABLE "AucoWebhookInbox" ("processHash" text, "needsReview" boolean, "kind" text, "status" text,
      "finished" boolean, "receivedAt" timestamptz DEFAULT now(), "eventKey" text NOT NULL DEFAULT 'synthetic');
    INSERT INTO "AucoFactoryProcess" ("draftId","state","faceHash","docHash") VALUES (202,'FACE_PENDING','test-face','test-sign');
    INSERT INTO "AucoFactoryProcess" ("draftId","creditoId","state","completedAt") VALUES (201,101,'SIGNED',now())`);
  try {
    for (const [phase, expected] of [
      ["READY","VALIDACION_FACIAL"], ["SHARED","VALIDACION_FACIAL"], ["FACE_RESERVED","VALIDACION_FACIAL"],
      ["FACE_PENDING","VALIDACION_FACIAL"], ["FACE_APPROVED","CONTRATOS"], ["SIGN_RESERVED","CONTRATOS"],
      ["SIGN_PENDING","CONTRATOS"], ["REVIEW",null], ["BLOCKED",null], ["SIGNED","LISTA_PARA_ENTREGA"],
    ]) {
      await pg.query(`UPDATE "AucoFactoryProcess" SET "state"=$1, "completedAt"=CASE WHEN $1='SIGNED' THEN now() END WHERE "draftId"=202`,[phase]);
      const draft=(await list("2026-10-13")).items.find(r=>r.id==="D-202");
      assert.equal(draft.processStage, expected, phase);
      assert.equal(draft.estado, expected ? "PROCESO" : "ERROR_TECNICO", phase);
      assert.deepEqual(Array.from(draft.timeline.filter(e=>e.key.startsWith("AUCO")),e=>e.key),["AUCO_FACE","AUCO_SIGNATURE"]);
      const rows=await exported("2026-10-13",central,{ estado:expected || "ERROR_TECNICO" });
      assert.equal(rows.find(r=>r.entityId===202)?.processStage,expected,phase);
      assert.doesNotMatch(JSON.stringify([draft,rows]), /test-face|test-sign|faceHash|docHash|sealed/);
    }
    await pg.exec(`INSERT INTO "AucoWebhookInbox" VALUES ('test-sign',true,'document','NOTIFICATION',false)`);
    const pending=(await list("2026-10-13")).items.find(r=>r.id==="D-202");
    assert.equal(pending.estado,"ERROR_TECNICO");
    assert.equal(pending.timeline.find(e=>e.key==="AUCO_FACE").status,"Validación registrada");
    assert.equal(pending.timeline.find(e=>e.key==="AUCO_SIGNATURE").status,"Requiere revisión");
    assert.equal(pending.timeline.some(e=>e.status==="SIGNED"),false);
    assert.equal((await exported("2026-10-13",central,{estado:"LISTA_PARA_ENTREGA"})).some(r=>r.entityId===202),false);
    const credit=(await list("2026-10-17")).items.find(r=>r.id==="C-101");
    assert.equal(credit.timeline.find(e=>e.key==="AUCO_SIGNATURE").status,"SIGNED");
    await pg.exec(`INSERT INTO "AucoWebhookInbox" VALUES ('test-face',true,'veriface','INVALIDATED',true);
      UPDATE "AucoFactoryProcess" SET "state"='BLOCKED',"docHash"=NULL,"completedAt"=NULL WHERE "draftId"=202;
      UPDATE "CreditoBorrador" SET "estado"='CERRADO',"closedReason"='RECHAZADA' WHERE id=202`);
    const rejected = (await list("2026-10-13")).items.find(r=>r.id==="D-202");
    assert.equal(rejected.estado,"RECHAZADA");
    assert.equal(rejected.timeline.find(e=>e.key==="AUCO_FACE").status,"Rechazada");
    assert.equal(rejected.timeline.find(e=>e.key==="AUCO_SIGNATURE").status,"No enviada");
  } finally {
    await pg.exec('DROP TABLE "AucoFactoryProcess","AucoWebhookInbox"');
  }
});

test("el analista y Central ven primero la solicitud pausada aunque haya otra prioritaria del mismo cliente", async () => {
  await pg.exec(`
    INSERT INTO "CreditoBorrador" (id,"sedeId","vendedorId","createdAt",estado,"expiresAt","currentStep","clienteDocumento","dataCreditoStatus")
    VALUES (205,10,100,'2026-11-01 14:00:00+00','ABIERTO','2099-01-01',4,'20005','APROBADO'),
           (206,10,100,'2026-11-01 15:00:00+00','ABIERTO','2099-01-01',5,'20005','APROBADO');
    UPDATE "CreditoBorrador" SET "currentStep"=2 WHERE id=205;
    INSERT INTO "SolicitudWithdrawalAudit" ("draftId","action","actorId",reason,"aucoState","billableConsumption")
    VALUES (205,'REQUESTED',1,'Pausa solicitada','UNASSIGNED','NO_KNOWN_CREATION');
    UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=CURRENT_TIMESTAMP WHERE id=205;
  `);
  for (const viewer of [central, { ...central, kind: "APPROVAL_ANALYST" }]) {
    const rows = (await list("2026-11-01", viewer)).items;
    assert.deepEqual(ids(rows), ["D-205", "D-206"]);
    assert.deepEqual(Array.from(rows[0].actions), ["VER_DETALLE", "DESISTIR_EXCEPCIONAL"]);
    assert.equal(rows[0].retomarHref, null);
    const detail = await storage.getSolicitudDetail({ viewer, filters: filters({ id: "D-205" }) });
    assert.equal(detail.withdrawalAudit[0].reason, "Pausa solicitada");
  }
  const restricted = await storage.getSolicitudDetail({ viewer: seller, filters: filters({ id: "D-205" }) });
  assert.deepEqual(Array.from(restricted.actions), ["VER_DETALLE"]);
  assert.equal(Object.hasOwn(restricted, "withdrawalAudit"), false);
});
