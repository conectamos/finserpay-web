import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { join, raw, sqltag as sql } from "@prisma/client/runtime/client";
import ts from "typescript";

// Use Prisma's SQL renderer against synthetic rows in an in-memory database.
// No application connections, provider clients or external services are loaded.
function loadPhoneService(pg) {
  const source = readFileSync(new URL("../lib/client-phone-update.ts", import.meta.url), "utf8");
  const loaded = { exports: {} };
  const prisma = {
    $transaction: fn => pg.transaction(tx => fn({
      async $queryRaw(parts, ...args) {
        const query = sql(parts, ...args);
        return (await tx.query(query.text, query.values)).rows;
      },
      credito: { update: ({ where, data }) =>
        tx.query('UPDATE "Credito" SET "clienteTelefono"=$1 WHERE id=$2', [data.clienteTelefono, where.id]) },
      audit: id => tx.query('INSERT INTO "Audit" VALUES ($1)', [id]),
    })),
  };
  const deps = {
    "server-only": {},
    "@/app/generated/prisma/client": { Prisma: { join, raw, sql } },
    "@/lib/approval-operations-core": { isVerifiedTerminalSignatureFailure: status => status === "FAILED" },
    "@/lib/approval-operations-schema": { ensureApprovalOperationalSchema: async () => {} },
    "@/lib/approval-operations-write": { recordClientPhoneUpdate: (tx, credit) => tx.audit(credit.id) },
    "@/lib/firmaseguro": { isFirmaSeguroCompletedStatus: status => status === "SIGNED" },
    "@/lib/firmaseguro-storage": { ensureFirmaSeguroSchema: async () => {} },
    "@/lib/prisma": { default: prisma },
  };
  runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { module: loaded, exports: loaded.exports,
    require(name) { assert.ok(name in deps, name); return deps[name]; } });
  return loaded.exports.updateClientPhone;
}

test("Clientes excluye los créditos con reemisión pendiente sin cambiar las reglas de otros créditos del titular", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY, estado text DEFAULT 'ACTIVO',
      "clienteDocumento" text DEFAULT '100000001', "clienteTipoDocumento" text DEFAULT 'CC',
      "clienteTelefono" text DEFAULT '3000000000', "pazYSalvoEmitidoAt" timestamp,
      "clienteNombre" text, "clienteCorreo" text, "clienteDepartamento" text, "clienteCiudad" text,
      "clienteDireccion" text, "referenciaEquipo" text);
    CREATE TABLE "FirmaSeguroProcess" ("creditoId" integer, status text, "completedAt" timestamp, "supersededAt" timestamp);
    CREATE TABLE "CreditApprovalReissue" ("creditoId" integer, status text);
    CREATE TABLE "Audit" (id integer);
    INSERT INTO "Credito" (id) VALUES (1), (2), (3), (4), (5);
    INSERT INTO "FirmaSeguroProcess" VALUES (4,'PENDING',NULL,NULL);
    INSERT INTO "CreditApprovalReissue" VALUES (5,'AWAITING_SIGNATURE');
  `);
  const update = loadPhoneService(pg);
  const change = (creditId, expectedPhone, phone) => update({ creditId, expectedPhone, phone }, { id: 7, nombre: "Pruebas" });
  const audit = async () => (await pg.query('SELECT id FROM "Audit" ORDER BY id')).rows.map(row => row.id);
  const phones = async () => (await pg.query('SELECT "clienteTelefono" AS phone FROM "Credito" ORDER BY id')).rows.map(row => row.phone);
  const a = "3000000000", b = "3110000000", c = "3220000000";
  await change(1, a, b);
  assert.deepEqual(await phones(), [b,b,b,a,a]);
  await pg.exec(`CREATE TABLE "AucoApprovalReissue" ("creditoId" integer, "state" text);
    INSERT INTO "AucoApprovalReissue" VALUES (2,'SIGNED'), (2,'READY'), (3,'SIGNED');`);
  for (const phase of ["READY","FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING","REVIEW","BLOCKED"]) {
    await pg.query('UPDATE "AucoApprovalReissue" SET "state"=$1 WHERE "creditoId"=2 AND "state"<>$2', [phase, "SIGNED"]);
    await assert.rejects(change(2, b, c), { code: "SIGNATURE_PENDING" });
    assert.deepEqual(await phones(), [b,b,b,a,a]);
  }
  assert.deepEqual(await audit(), [1,2,3]);
  assert.deepEqual(Array.from((await change(1,b,c)).creditIds), [1,3]);
  assert.deepEqual(await phones(), [c,b,c,a,a]);
  assert.deepEqual(await audit(), [1,1,2,3,3]);
  await pg.exec(`UPDATE "AucoApprovalReissue" SET "state"='SIGNED' WHERE "creditoId"=2`);
  await change(2,b,c);
  assert.deepEqual(await phones(), [c,c,c,a,a]);
  assert.deepEqual(await audit(), [1,1,2,2,3,3]);
});
