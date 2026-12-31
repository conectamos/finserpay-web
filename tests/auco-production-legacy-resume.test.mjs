import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const random = (length = 32) => randomBytes(length).toString("base64url");
const actor = {
  central: false, admin: false, userId: 1, viewerAllyId: 2, seller: { id: 3, tipoPerfil: "VENDEDOR" },
};
const dispatch = 1_179_865_178;
const operation = 1_179_865_177;
const veriff = 620_917;

// Run the real authorization, provider assignment and SQL on one ephemeral database.
// Keep the application connection pools and provider clients outside the test.
async function loadResume() {
  const imports = {
    "server-only": {},
    "@/lib/firmaseguro-storage": {
      FIRMASEGURO_DISPATCH_LOCK_NAMESPACE: dispatch, SOLICITUD_OPERATION_LOCK_NAMESPACE: operation,
    },
    "@/lib/veriff-storage": {
      lockVeriffDraftAttempts: (tx, id) => tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock($1, $2)", veriff, id),
    },
    "@/lib/solicitud-operation-access": await load("solicitud-operation-access"),
    "./config": await load("auco/config"),
    "./evidence": await load("auco/evidence"),
  };
  const { outputText } = ts.transpileModule(read("lib/auco/legacy-resume.ts"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, { exports, process, require(name) {
    assert.ok(Object.hasOwn(imports, name), name);
    return imports[name];
  } });
  return exports.resumeLegacyDraft;
}

test("retomar un borrador histórico solo asigna el proveedor de la siguiente validación", async t => {
  const db = new PGlite();
  const previous = process.env;
  t.after(async () => { process.env = previous; await db.close(); });
  t.mock.method(globalThis, "fetch", () => assert.fail("No deben salir consultas ni invitaciones"));
  process.env = {
    NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
    AUCO_PRODUCTION_ENABLED: "true", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true",
    AUCO_PRODUCTION_WHATSAPP_ENABLED: "true", AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook",
    AUCO_PRODUCTION_PUBLIC_KEY: "puk_" + random(24), AUCO_PRODUCTION_PRIVATE_KEY: "prk_" + random(24),
    AUCO_PRODUCTION_CREATOR: "issuer@example.invalid", AUCO_PRODUCTION_WEBHOOK_SECRET: random(),
    AUCO_PRODUCTION_STORAGE_KEY: random(), AUCO_PRODUCTION_COMPANY_SHA256: "a".repeat(64),
  };
  const resumeLegacyDraft = await loadResume();
  await db.waitReady;
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY, estado text, "montoCredito" integer);
    CREATE TABLE "Aliado" (id integer PRIMARY KEY, activo boolean);
    CREATE TABLE "Sede" (id integer PRIMARY KEY, activa boolean, "aliadoId" integer);
    CREATE TABLE "CreditoBorrador" (
      id serial PRIMARY KEY, "usuarioId" integer DEFAULT 1, "vendedorId" integer DEFAULT 3, "sedeId" integer DEFAULT 4,
      estado text DEFAULT 'ABIERTO', "currentStep" integer DEFAULT 4, "creditoId" integer, "clienteDocumento" text,
      payload jsonb NOT NULL, "createdAt" timestamptz DEFAULT now() - interval '10 days', "expiresAt" timestamptz,
      "withdrawalRequestedAt" timestamptz, "closedAt" timestamptz, "closedReason" text,
      "dataCreditoAssessmentId" uuid, "dataCreditoStatus" text
    );
    CREATE TABLE "DataCreditoAssessment" (id uuid PRIMARY KEY, status text, offer jsonb, "consumedAt" timestamptz);
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer, status text, "veriffSessionId" text);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer, status text);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer, status text);
    INSERT INTO "Credito" VALUES (88, 'ACTIVO', 450000);
    INSERT INTO "Aliado" VALUES (2, true), (5, false);
    INSERT INTO "Sede" VALUES (4, true, 2), (6, false, 2), (7, true, 5);
  `);
  await db.exec(read("scripts/setup-auco-webhook.sql"));
  await db.exec(read("scripts/setup-auco-factory.sql"));
  const query = async (sql, ...params) => (await db.query(sql, params)).rows;
  async function create(extra = {}, approved = true) {
    const assessment = approved ? randomUUID() : null;
    if (assessment) {
      await query(`INSERT INTO "DataCreditoAssessment" VALUES ($1, 'APROBADO', '{"installmentCount":12}', NULL)`, assessment);
    }
    const payload = { clienteDocumento: "55555555", cuotaInicial: "300000", plazoMeses: "12",
      ...(assessment ? { dataCreditoAssessmentId: assessment } : {}), ...extra };
    const [row] = await query(`INSERT INTO "CreditoBorrador"
      (payload, "clienteDocumento", "dataCreditoAssessmentId", "dataCreditoStatus")
      VALUES ($1::jsonb, $2, $3, $4) RETURNING id`, JSON.stringify(payload), payload.clienteDocumento,
      assessment, approved ? "APROBADO" : "PENDING");
    return row.id;
  }
  function resume(id, { viewer = actor, busy, locks = [] } = {}) {
    return db.transaction(tx => resumeLegacyDraft({
      async $queryRawUnsafe(sql, ...params) {
        if (sql.includes("pg_try_advisory_xact_lock")) {
          locks.push(params[0]);
          assert.equal(params[1], id);
          if (params[0] === busy) return [{ locked: false }];
        }
        return (await tx.query(sql, params)).rows;
      },
      async $executeRawUnsafe(sql, ...params) {
        if (sql.includes("pg_advisory_xact_lock")) locks.push(params[0]);
        return (await tx.query(sql, params)).affectedRows;
      },
    }, id, viewer));
  }
  const processFor = async id => (await query('SELECT * FROM "AucoFactoryProcess" WHERE "draftId"=$1', id))[0];
  const snapshot = () => query(`SELECT
    (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM "CreditoBorrador" d) AS drafts,
    (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM "DataCreditoAssessment" a) AS assessments,
    (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM "Credito" c) AS credits,
    (SELECT jsonb_agg(to_jsonb(v) ORDER BY v."draftId") FROM "VeriffIdentityValidation" v) AS veriff,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p."draftId") FROM "FirmaSeguroProcess" p) AS contracts,
    (SELECT jsonb_agg(to_jsonb(f) ORDER BY f."draftId") FROM "FirmaSeguroDraftDispatch" f) AS dispatches`);

  await t.test("conserva el estudio aprobado y no consulta el de un borrador pendiente", async () => {
    const approved = await create({ veriffValidationId: null, firmaSeguroProcessUuid: "", aucoPending: false });
    const pending = await create({}, false);
    await query('UPDATE "CreditoBorrador" SET "currentStep"=2 WHERE id=$1', pending);
    const before = await snapshot();
    const locks = [];
    assert.deepEqual(await Promise.all([resume(approved, { locks }), resume(approved)]), ["AUCO", "AUCO"]);
    assert.deepEqual(locks, [dispatch, operation, veriff]);
    assert.equal(await resume(pending), "AUCO");
    for (const id of [approved, pending]) {
      const assigned = await processFor(id);
      assert.equal(assigned.state, "READY");
      assert.equal(assigned.revision, 0);
      assert.equal(assigned.faceHash, null);
      assert.equal(assigned.docHash, null);
      assert.equal(assigned.sealed, null);
      assert.equal(await resume(id), "AUCO");
      assert.deepEqual(await processFor(id), assigned);
    }
    await query(`UPDATE "AucoFactoryProcess" SET state='FACE_PENDING', revision=2, sealed='synthetic',
      "faceHash"=repeat('b',64) WHERE "draftId"=$1`, approved);
    const active = await processFor(approved);
    assert.equal(await resume(approved), "AUCO");
    await assert.rejects(resume(approved, { viewer: { ...actor, seller: null } }), /AUCO_FORBIDDEN/);
    process.env.AUCO_PRODUCTION_ENABLED = "false";
    assert.equal(await resume(approved), "AUCO");
    process.env.AUCO_PRODUCTION_ENABLED = "true";
    assert.deepEqual(await processFor(approved), active);
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("mantiene el historial del proveedor de origen, incluso errores sin sesión", async () => {
    const ids = [];
    for (const [table, state] of [["VeriffIdentityValidation", "ERROR"], ["VeriffIdentityValidation", "APPROVED"],
      ["FirmaSeguroProcess", "SIGNED"], ["FirmaSeguroDraftDispatch", "PREPARING"]]) {
      const id = await create();
      await query('INSERT INTO "' + table + '" ("draftId",status) VALUES ($1,$2)', id, state);
      ids.push(id);
    }
    for (const field of [{ veriffValidationId: 25 }, { firmaSeguroProcessUuid: randomUUID() },
      { firmaSeguroDraftFolio: "SYNTHETIC-FOLIO" }, { VERIFFValidationId: "12" }, { aucoFolio: "A" }]) {
      ids.push(await create(field));
    }
    const before = await snapshot();
    for (const id of ids) {
      assert.equal(await resume(id), "LEGACY");
      assert.equal(await processFor(id), undefined);
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("impide cambiar solicitudes ajenas, retiradas, vencidas o con crédito", async () => {
    const ids = [];
    for (const update of [
      '"expiresAt"=now() - interval \'1 minute\'', '"createdAt"=now() - interval \'16 days\'',
      '"withdrawalRequestedAt"=now()', '"currentStep"=5', 'estado=\'CERRADO\'', '"closedAt"=now()',
      '"closedReason"=\'RECHAZADA\'', '"creditoId"=88', '"sedeId"=6', '"sedeId"=7', '"vendedorId"=98',
    ]) {
      const id = await create();
      await query('UPDATE "CreditoBorrador" SET ' + update + ' WHERE id=$1', id);
      ids.push(id);
    }
    const before = await snapshot();
    for (const id of [...ids, 99999]) {
      await assert.rejects(resume(id), /AUCO_FORBIDDEN/);
      assert.equal(await processFor(id), undefined);
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("si hay otra operación o configuración incompleta, no crea un proceso", async () => {
    const id = await create();
    const before = await snapshot();
    for (const busy of [dispatch, operation]) await assert.rejects(resume(id, { busy }), /AUCO_BUSY/);
    await assert.rejects(resume(id, { viewer: { ...actor, viewerAllyId: 9 } }), /AUCO_FORBIDDEN/);
    for (const invalid of [0, -1, 2147483648, 2.5]) await assert.rejects(resume(invalid), /AUCO_INPUT/);
    process.env.AUCO_PRODUCTION_ENABLED = "false";
    assert.equal(await resume(id), "LEGACY");
    process.env.AUCO_PRODUCTION_ENABLED = "true";
    process.env.AUCO_PRODUCTION_WHATSAPP_ENABLED = "false";
    await assert.rejects(resume(id), /AUCO_DISABLED|AUCO_SDK_SCOPE/);
    process.env.AUCO_PRODUCTION_WHATSAPP_ENABLED = "true";
    process.env.AUCO_PRODUCTION_WEBHOOKS_ENABLED = "false";
    await assert.rejects(resume(id), /AUCO_DISABLED/);
    assert.equal(await processFor(id), undefined);
    assert.deepEqual(await snapshot(), before);
  });

  assert.equal((await query('SELECT * FROM "AucoFactoryProcess"')).length, 2);
  assert.deepEqual(await query('SELECT * FROM "AucoFactoryAudit"'), []);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
});
