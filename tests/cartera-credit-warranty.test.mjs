import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { dayInColombia, parseWarrantyDay, warrantyAlertAt, warrantyAlertCutoff, warrantyDaysOpen } = await jiti.import("../lib/credit-warranty.ts");

test("el aviso cambia del día 29 al 30 a medianoche de Colombia", () => {
  const received = parseWarrantyDay("2026-11-13");
  const before = new Date("2026-12-13T04:59:59.999Z");
  const due = new Date("2026-12-13T05:00:00.000Z");
  const after = new Date("2026-12-14T05:00:00.000Z");
  assert.equal(warrantyDaysOpen(received, before), 29);
  assert.equal(warrantyDaysOpen(received, due), 30);
  assert.equal(warrantyDaysOpen(received, after), 31);
  assert.ok(received > warrantyAlertCutoff(before));
  assert.deepEqual(received, warrantyAlertCutoff(due));
  assert.ok(received < warrantyAlertCutoff(after));
  assert.deepEqual(warrantyAlertAt(received, new Date("2026-11-13T21:00:00.000Z")), due);
  assert.deepEqual(warrantyAlertAt(received, after), after);
  assert.equal(dayInColombia(before).toISOString().slice(0, 10), "2026-12-12");
  assert.equal(parseWarrantyDay("2026-11-31"), null);
  assert.equal(parseWarrantyDay("2026-02-29"), null);
  assert.ok(parseWarrantyDay("2028-02-29"));
});

test("el esquema conserva ciclos, impide garantías simultáneas y registra una lectura por usuario", async () => {
  const db = await PGlite.create();
  const sql = await readFile(new URL("../scripts/setup-credit-warranty.sql", import.meta.url), "utf8");
  const first = "8e3d6a50-6405-4e81-9205-f1e409de26f7";
  const second = "f504ceab-c343-4093-a8ea-66b0966a17bf";
  try {
    await db.exec('CREATE TABLE "Credito" ("id" INTEGER PRIMARY KEY, "valorCuota" NUMERIC); INSERT INTO "Credito" VALUES (1,155600)');
    await db.exec(sql);
    await db.exec(sql);
    const open = id => db.query(`INSERT INTO "CreditWarrantyCase" ("id","creditId","receivedOn","openedAt","openedByActorKey")
      VALUES ($1,1,'2026-11-13','2026-11-14T05:00:00Z','user:1')`, [id]);
    await open(first);
    await assert.rejects(open(second), { code: "23505" });
    const read = actor => db.query(`INSERT INTO "CreditWarrantyAlertRead" ("caseId","actorKey") VALUES ($1,$2)
      ON CONFLICT DO NOTHING`, [first, actor]);
    assert.equal((await read("user:1")).affectedRows, 1);
    assert.equal((await read("user:1")).affectedRows, 0);
    assert.equal((await read("seller:1")).affectedRows, 1);
    await assert.rejects(db.query('UPDATE "CreditWarrantyCase" SET "closedAt" = CURRENT_TIMESTAMP WHERE id = $1', [first]), { code: "23514" });
    await db.query(`UPDATE "CreditWarrantyCase" SET "closedAt" = '2026-12-01T05:00:00Z', "closedByActorKey" = 'user:1' WHERE id = $1`, [first]);
    await open(second);
    const active = await db.query('SELECT id FROM "CreditWarrantyCase" WHERE "closedAt" IS NULL');
    assert.deepEqual(active.rows, [{ id: second }]);
    const credit = await db.query('SELECT id, "valorCuota"::text FROM "Credito"');
    assert.deepEqual(credit.rows, [{ id: 1, valorCuota: "155600" }]);
  } finally {
    await db.close();
  }
});
