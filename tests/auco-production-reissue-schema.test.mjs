import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { installCreditApprovalSchema } from "../scripts/credit-approval-schema.mjs";
import { installCreditApprovalReissueSchema } from "../scripts/credit-approval-reissue-schema.mjs";
import { runnerPackagesFile } from "./helpers/dockerfile-packaging.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const reissue = read("scripts/setup-auco-reissue.sql");
const hash = value => createHash("sha256").update(value).digest("hex");

test("El predeploy de Railway instala las tablas de aprobación y fábrica antes de las reemisiones de AUCO", () => {
  const predeploy = read("scripts/railway-predeploy.mjs");
  assert.match(predeploy, /ensure-credit-approval-schema\.mjs[\s\S]*ensure-auco-factory\.mjs/);
  const install = read("scripts/ensure-auco-factory.mjs");
  assert.match(install, /setup-auco-webhook\.sql[\s\S]*setup-auco-factory\.sql[\s\S]*setup-auco-reissue\.sql/);
  assert.ok(runnerPackagesFile(read("Dockerfile"), "scripts/setup-auco-reissue.sql"));
  assert.match(install, /setup-auco-reissue\.sql[\s\S]*setup-auco-call\.sql/);
  assert.ok(runnerPackagesFile(read("Dockerfile"), "scripts/setup-auco-call.sql"));
});

async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Usuario" ("id" integer PRIMARY KEY);
    INSERT INTO "Usuario" VALUES (1),(2);
    CREATE TABLE "Aliado" ("id" integer PRIMARY KEY,"codigo" text);
    INSERT INTO "Aliado" VALUES (1,'CLIENTE'),(2,' FinserPay ');
    CREATE TABLE "Sede" ("id" integer PRIMARY KEY,"aliadoId" integer);
    INSERT INTO "Sede" VALUES (1,1),(2,2);
    CREATE TABLE "Credito" (
      "id" serial PRIMARY KEY, "createdAt" timestamp, "estado" text, "sedeId" integer,
      "equalityService" text, "contratoSnapshot" jsonb, "clienteNombre" text, "clienteDocumento" text,
      "clienteCorreo" text, "clienteTelefono" text, "clienteDepartamento" text, "clienteCiudad" text,
      "clienteDireccion" text, "referenciaEquipo" text, "valorEquipoTotal" numeric, "cuotaInicial" numeric,
      "saldoBaseFinanciado" numeric, "montoCredito" numeric, "imei" text, "equipoMarca" text,
      "equipoModelo" text, "contratoCedulaFrenteDataUrl" text, "contratoCedulaRespaldoDataUrl" text,
      "iphoneSelfieCedulaDataUrl" text, "fotoEntregaDataUrl" text, "fotoRemisionDataUrl" text
    );
    CREATE TABLE "CreditoBorrador" ("id" serial PRIMARY KEY);
    CREATE TABLE "LiquidacionAliadoCredito" ("creditoId" integer UNIQUE REFERENCES "Credito"("id"));
  `);
  // Run the project's approval functions and settlement guards, not mocked replacements.
  await installCreditApprovalSchema(db);
  await installCreditApprovalReissueSchema(db);
  await db.exec(read("scripts/setup-auco-webhook.sql"));
  await db.exec(read("scripts/setup-auco-factory.sql"));
  await db.exec(reissue);
  const query = async (sql, args = []) => (await db.query(sql, args)).rows;
  const first = async (...args) => (await query(...args))[0];

  async function sale({ branch = 1, state = "ACTIVO", date = "2099-01-01", imported = false, linked = true } = {}) {
    const { id } = await first(`INSERT INTO "Credito" ("sedeId","estado","createdAt","equalityService","contratoSnapshot")
      VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING "id"`, [branch, state, date, imported ? "IMPORTACION_MASIVA" : null,
      JSON.stringify(imported ? { origen: { tipo: "IMPORTACION_MASIVA" } } : {})]);
    const draft = await first('INSERT INTO "CreditoBorrador" DEFAULT VALUES RETURNING "id"');
    const original = await first(`INSERT INTO "AucoFactoryProcess"
      ("draftId","creditoId","state","revision","sealed","faceHash","docHash","completedAt")
      VALUES ($1,$2,'SIGNED',6,'original',$3,$4,now()) RETURNING *`,
    [draft.id, linked ? id : null, hash("face-" + id), hash("doc-" + id)]);
    return { ...original, creditoId: id };
  }
  const request = (source, changes = {}) => {
    const args = { previous: source.processUuid, draft: source.draftId, credit: source.creditoId,
      reason: "Nueva firma solicitada", user: 1, sha: hash("unsigned-" + source.creditoId), ...changes };
    return first(`INSERT INTO "AucoApprovalReissue"
      ("draftId","creditoId","previousProcessUuid","requestedByUserId","reason","sourceHash")
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [args.draft, args.credit, args.previous, args.user, args.reason, args.sha]);
  };
  const step = (row, phase, extra = {}) => first(`UPDATE "AucoApprovalReissue"
    SET "revision"="revision"+1,"state"=$2,"sealed"=$3,"faceHash"=$4,"docHash"=$5,
        "completedAt"=CASE WHEN $2='SIGNED' THEN now() ELSE NULL END
    WHERE "processUuid"=$1 AND "revision"=$6 RETURNING *`, [row.processUuid, phase, "sealed-" + (row.revision + 1),
    extra.faceHash ?? row.faceHash, extra.docHash ?? row.docHash, row.revision]);
  const approve = id => query(`UPDATE "CreditApprovalReview" SET "status"='APPROVED',"approvedRevision"="revision",
    "approvedByUserId"=2,"approvedByName"='Analista',"approvedAt"=now(),"approvedHashVersion"="reviewHashVersion",
    "reviewHash"=$2 WHERE "creditoId"=$1`, [id, hash("approved-" + id)]);
  const settle = id => query('INSERT INTO "LiquidacionAliadoCredito" ("creditoId") VALUES ($1)', [id]);
  const review = id => first('SELECT * FROM "CreditApprovalReview" WHERE "creditoId"=$1', [id]);
  return { db, query, first, sale, request, step, approve, settle, review };
}

test("Reemisiones de aprobación AUCO en PostgreSQL aislado", async t => {
  const { db, query, first, sale, request, step, approve, settle, review } = await fixture(t);
  const invalid = { code: "23514" };

  await t.test("solo admite el proceso AUCO firmado y vinculado al crédito elegible antes de liquidación", async () => {
    for (const options of [{ branch: 2 }, { date: "2000-01-01" }, { state: " CANCELADO " }, { state: "ANULADA" }, { imported: true }]) {
      await assert.rejects(request(await sale(options)), /REISSUE_CREDIT_NOT_ELIGIBLE/);
    }
    await assert.rejects(request(await sale({ linked: false })), /REISSUE_SOURCE_MISMATCH/);
    const a = await sale(), b = await sale();
    for (const patch of [{ previous: randomUUID() }, { credit: b.creditoId }, { draft: b.draftId },
      { previous: b.processUuid }, { previous: b.processUuid, draft: b.draftId }]) {
      await assert.rejects(request(a, patch), /REISSUE_SOURCE_MISMATCH/);
    }
    await assert.rejects(request(a, { user: 999 }), { code: "23503" });
    await assert.rejects(request(a, { reason: "  \n  " }), invalid);
    await assert.rejects(request(a, { reason: "a".repeat(501) }), { code: "22001" });
    await assert.rejects(request(a, { sha: "invalid" }), invalid);
    await assert.rejects(query(`INSERT INTO "AucoApprovalReissue"
      ("draftId","creditoId","previousProcessUuid","requestedByUserId","reason","sourceHash","state","revision","sealed")
      VALUES ($1,$2,$3,1,'Solicitud de prueba',$4,'SIGN_RESERVED',1,'forged')`,
    [a.draftId, a.creditoId, a.processUuid, hash("original")]), /REISSUE_INVALID_TRANSITION/);
    assert.equal((await review(a.creditoId)).revision, 1);
    await approve(a.creditoId);
    await settle(a.creditoId);
    await assert.rejects(request(a), /REISSUE_CREDIT_NOT_ELIGIBLE/);
    assert.equal((await review(a.creditoId)).status, "APPROVED");
  });

  await t.test("una solicitud invalida el OK y solo una firma completa permite volver a aprobar y liquidar", async () => {
    const original = await sale();
    const { creditoId: id } = original;
    await approve(id);
    let row = await request(original);
    assert.equal(row.state, "READY");
    assert.equal(row.revision, 0);
    assert.equal(row.sealed, null);
    assert.equal(row.completedAt, null);
    assert.equal((await review(id)).status, "PENDING");
    assert.equal((await review(id)).revision, 2);
    await assert.rejects(request(original), { code: "23505" });
    await assert.rejects(request(row), /REISSUE_SOURCE_MISMATCH/);
    await assert.rejects(approve(id), /SIGNATURE_REISSUE_PENDING/);
    await assert.rejects(settle(id), /SIGNATURE_REISSUE_PENDING/);
    await assert.rejects(query('INSERT INTO "AucoApprovalReissueAudit" ("processUuid","revision","state") VALUES ($1,1,$2)',
      [row.processUuid, "SIGNED"]), /REISSUE_AUDIT_MISMATCH/);
    await assert.rejects(step(row, "SIGNED", { docHash: hash("forged") }), /REISSUE_INVALID_TRANSITION/);
    for (const assignment of ['"revision"=2', '"revision"=0', '"revision"=1,"sealed"=\'forged\'',
      '"revision"=1,"ticketHash"=repeat(\'a\',64)', '"revision"=1,"mobileHash"=repeat(\'a\',64)']) {
      await assert.rejects(query('UPDATE "AucoApprovalReissue" SET ' + assignment + ' WHERE "processUuid"=$1', [row.processUuid]), invalid);
    }
    for (const assignment of ['"reason"=\'Otra razón\'', '"requestedByUserId"=2', '"draftId"=999', '"creditoId"=999',
      '"previousProcessUuid"=gen_random_uuid()', '"processUuid"=gen_random_uuid()', '"createdAt"=now()+interval \'1 day\'',
      '"sourceHash"=repeat(\'b\',64)']) {
      await assert.rejects(query('UPDATE "AucoApprovalReissue" SET "revision"=1,' + assignment + ' WHERE "processUuid"=$1',
        [row.processUuid]), /REISSUE_HISTORY_IMMUTABLE/);
    }
    row = await step(row, "FACE_RESERVED");
    await assert.rejects(step(row, "FACE_PENDING"), invalid);
    await assert.rejects(step(row, "FACE_PENDING", { faceHash: original.faceHash }), /REISSUE_INVALID_EVIDENCE/);
    row = await step(row, "FACE_PENDING", { faceHash: hash("fresh-face") });
    await assert.rejects(step(row, "SIGN_RESERVED"), /REISSUE_INVALID_TRANSITION/);
    await assert.rejects(step(row, "FACE_APPROVED", { faceHash: hash("swapped") }), /REISSUE_HISTORY_IMMUTABLE/);
    row = await step(row, "FACE_APPROVED");
    row = await step(row, "SIGN_RESERVED");
    await assert.rejects(step(row, "SIGN_PENDING"), invalid);
    await assert.rejects(step(row, "SIGN_PENDING", { docHash: original.docHash }), /REISSUE_INVALID_EVIDENCE/);
    row = await step(row, "SIGN_PENDING", { docHash: hash("fresh-doc") });
    row = await step(row, "SIGN_PENDING");
    await db.exec(reissue);
    await assert.rejects(approve(id), /SIGNATURE_REISSUE_PENDING/);
    await assert.rejects(settle(id), /SIGNATURE_REISSUE_PENDING/);
    await assert.rejects(step(row, "SIGNED", { docHash: hash("swapped") }), /REISSUE_HISTORY_IMMUTABLE/);
    row = await step(row, "SIGNED");
    assert.equal(row.revision, 7);
    assert.ok(row.completedAt);
    assert.equal((await review(id)).revision, 3);
    assert.deepEqual(await query('SELECT "reason" FROM "CreditApprovalEvent" WHERE "creditoId"=$1 ORDER BY "revision"', [id]),
      [{ reason: "SIGNATURE_REISSUE_REQUESTED" }, { reason: "SIGNED_DOCUMENT_CHANGED" }]);
    const history = await query('SELECT "state" FROM "AucoApprovalReissueAudit" WHERE "processUuid"=$1 ORDER BY "revision"', [row.processUuid]);
    assert.deepEqual(history.map(r => r.state), ["READY","FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING","SIGN_PENDING","SIGNED"]);
    assert.deepEqual(await first('SELECT * FROM "AucoFactoryProcess" WHERE "draftId"=$1', [original.draftId]), original);
    await assert.rejects(query('UPDATE "AucoFactoryProcess" SET "sealed"=$1 WHERE "draftId"=$2', ["changed", original.draftId]), /REISSUE_ORIGINAL_IMMUTABLE/);
    await assert.rejects(query('DELETE FROM "AucoFactoryProcess" WHERE "draftId"=$1', [original.draftId]), /REISSUE_ORIGINAL_IMMUTABLE/);
    await assert.rejects(step(row, "SIGNED"), /REISSUE_HISTORY_IMMUTABLE/);
    await assert.rejects(query('DELETE FROM "AucoApprovalReissue" WHERE "processUuid"=$1', [row.processUuid]), /REISSUE_HISTORY_IMMUTABLE/);
    for (const statement of ['DELETE FROM "AucoApprovalReissueAudit"', 'UPDATE "AucoApprovalReissueAudit" SET "revision"=999',
      'TRUNCATE "AucoApprovalReissueAudit"', 'TRUNCATE "AucoApprovalReissue" CASCADE']) {
      await assert.rejects(query(statement), /CREDIT_APPROVAL_HISTORY_IMMUTABLE/);
    }
    await assert.rejects(settle(id), /CREDIT_APPROVAL_REQUIRED/);
    await approve(id);
    await settle(id);
    await assert.rejects(request(row), /REISSUE_CREDIT_NOT_ELIGIBLE/);
  });

  await t.test("cada reemisión exige nueva validación facial y firma sin reutilizar ni sustituir evidencias", async () => {
    const original = await sale();
    let row = await request(original);
    await assert.rejects(step(row, "SIGN_RESERVED"), /REISSUE_INVALID_TRANSITION/);
    await assert.rejects(step(row, "SIGN_RESERVED", { faceHash: hash("injected") }), /REISSUE_INVALID_TRANSITION/);
    row = await step(row, "FACE_RESERVED");
    await assert.rejects(step(row, "SIGN_RESERVED"), /REISSUE_INVALID_TRANSITION/);
    row = await step(row, "FACE_PENDING", { faceHash: hash("face-first-reissue") });
    row = await step(row, "FACE_APPROVED");
    await assert.rejects(step(row, "SIGN_RESERVED", { faceHash: hash("changed-face") }), /REISSUE_HISTORY_IMMUTABLE/);
    row = await step(row, "SIGN_RESERVED");
    assert.equal(row.faceHash, hash("face-first-reissue"));
    row = await step(row, "SIGN_PENDING", { docHash: hash("doc-first-reissue") });
    for (const field of ['"faceHash"', '"docHash"']) {
      await assert.rejects(query('UPDATE "AucoApprovalReissue" SET "revision"="revision"+1,' + field +
        '=NULL WHERE "processUuid"=$1', [row.processUuid]), /REISSUE_HISTORY_IMMUTABLE/);
    }
    await assert.rejects(step(row, "SIGNED", { faceHash: hash("swapped-face") }), /REISSUE_HISTORY_IMMUTABLE/);
    row = await step(row, "SIGNED");
    assert.equal(row.faceHash, hash("face-first-reissue"));
    assert.equal(row.docHash, hash("doc-first-reissue"));
    await assert.rejects(request(original), { code: "23505" });
    await assert.rejects(request(row, { sha: hash("changed-source") }), /REISSUE_SOURCE_MISMATCH/);
    let next = await request(row);
    assert.equal(next.previousProcessUuid, row.processUuid);
    await assert.rejects(step(next, "SIGN_RESERVED"), /REISSUE_INVALID_TRANSITION/);
    next = await step(next, "FACE_RESERVED");
    await assert.rejects(step(next, "FACE_PENDING", { faceHash: row.faceHash }), { code: "23505" });
    next = await step(next, "FACE_PENDING", { faceHash: hash("new-face") });
    const other = await step(await request(await sale()), "FACE_RESERVED");
    await assert.rejects(step(other, "FACE_PENDING", { faceHash: next.faceHash }), { code: "23505" });
    next = await step(next, "FACE_APPROVED");
    next = await step(next, "SIGN_RESERVED");
    await assert.rejects(step(next, "SIGN_PENDING", { docHash: row.docHash }), { code: "23505" });
    await assert.rejects(approve(row.creditoId), /SIGNATURE_REISSUE_PENDING/);
  });

  await t.test("bloqueo y revisión son terminales y mantienen suspendidas la aprobación y la liquidación", async () => {
    for (const phase of ["BLOCKED","REVIEW"]) {
      const source = await sale();
      const row = await step(await request(source), phase);
      await assert.rejects(step(row, "FACE_RESERVED"), /REISSUE_HISTORY_IMMUTABLE/);
      await assert.rejects(step(row, "SIGN_RESERVED"), /REISSUE_HISTORY_IMMUTABLE/);
      await assert.rejects(step(row, "SIGNED"), /REISSUE_HISTORY_IMMUTABLE/);
      await assert.rejects(request(source), { code: "23505" });
      await assert.rejects(approve(row.creditoId), /SIGNATURE_REISSUE_PENDING/);
      await assert.rejects(settle(row.creditoId), /SIGNATURE_REISSUE_PENDING/);
    }
  });
});
