import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

test("las evidencias solo consultan los créditos pagados del alcance y enlazan los IDs como texto", async () => {
  const db = await PGlite.create();
  try {
    await db.exec(`CREATE TABLE "CreditPrincipalPaymentRevision" (
      "creditoId" INT, "abonoId" INT, "idempotencyKey" TEXT, resultado JSONB, conciliacion JSONB, "snapshotAfter" JSONB, revision INT
    );
    CREATE TABLE "CreditAresReconciliation" (
      "creditoId" INT, "abonoId" INT, "sourceReceipt" TEXT, allocations JSONB, "snapshotAfter" JSONB
    );
    INSERT INTO "CreditPrincipalPaymentRevision" VALUES
      (4, 10, 'CAPITAL', '{"quote":{"abonoCapital":300}}', NULL, NULL, 1),
      (5, 11, 'CAPITAL', '{"quote":{"abonoCapital":400}}', NULL, NULL, 1),
      (6, 12, 'CAPITAL', '{"quote":{"abonoCapital":500}}', NULL, NULL, 1);
    INSERT INTO "CreditAresReconciliation" VALUES (4, 10, 'DOC-A', '{}', '{}'), (6, 12, 'DOC-C', '{}', '{}');`);

    const prisma = {
      $queryRaw: async (strings, ...params) => {
        assert.ok(params.every(value => typeof value === "string"), "El adaptador recibe parámetros escalares");
        const query = strings.reduce((sql, value, index) => sql + (index ? `$${index}` : "") + value, "");
        return (await db.query(query, params)).rows;
      },
    };
    const source = readFileSync(new URL("../lib/portfolio-collection-evidence.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    runInNewContext(compiled, { exports, require(name) {
      if (name === "server-only") return {};
      assert.equal(name, "@/lib/prisma");
      return { default: prisma };
    } });
    const result = await exports.getPortfolioCollectionEvidence([
      { id: 4, revised: true, hasPayments: true, hasAmortization: false },
      { id: 5, revised: false, hasPayments: false, hasAmortization: false },
    ]);
    assert.deepEqual([...result.keys()], [4]);
    assert.equal(result.get(4).principalPayments[0].capital, 300);
    assert.equal(result.get(4).audits[0].sourceReceipt, "DOC-A");
  } finally {
    await db.close();
  }
});
