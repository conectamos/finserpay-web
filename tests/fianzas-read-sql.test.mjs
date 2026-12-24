import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

// Every source is a synthetic SELECT in the same read-only transaction.
const access = `
  "Usuario"(id, activo, "rolId", "sedeId") AS (VALUES
    (1, true, 1, 1), (2, true, 2, 1), (3, true, 1, 2), (4, false, 1, 1)),
  "Rol"(id, nombre) AS (VALUES (1, 'ADMIN'), (2, 'VENDEDOR')),
  "Sede"(id, activa, "aliadoId") AS (VALUES (1, true, 1), (2, true, 2)),
  "Aliado"(id, activo, codigo) AS (VALUES (1, true, 'FINSERPAY'), (2, true, 'OTRO'))`;

const credits = `
  "Credito" AS (
    SELECT id, 'GENERADO' AS estado, 'TEST-' || id AS folio,
      (ARRAY['12.34','1234','','','555','666','777','888'])[id] AS "clienteDocumento",
      100 AS "montoCredito", 60 AS "saldoBaseFinanciado", 60 AS "valorEquipoTotal", 0 AS "cuotaInicial",
      30 AS "valorFianza", 10 AS "valorInteres", 0 AS "tasaInteresEa", 50 AS "fianzaPorcentaje",
      null AS "planCapitalVigente", 'MENSUAL' AS "frecuenciaPago", 1 AS "plazoMeses", 100 AS "valorCuota",
      current_date AS "fechaPrimerPago", null AS "fechaProximoPago", null AS "pazYSalvoEmitidoAt",
      id=1 AS "bloqueoMora", id=2 AS "bloqueoRobo", now() AS "contratoAceptadoAt",
      CASE WHEN id<>5 THEN now() END AS "pagareAceptadoAt",
      null AS "observacionAdmin", null AS "equalityService", 'REF-' || id AS "referenciaPago",
      CASE WHEN id = 2 THEN '{"testMode":true}'::jsonb
        ELSE '{"financiero":{"selloFinanciero":{"snapshot":{"folio":"TEST-1","documento":"1234"}}}}'::jsonb END AS "contratoSnapshot"
    FROM generate_series(1,8) id
  ),
  "CreditSadminRegistration"("creditoId", "numeroCreditoConfirmado", "numeroCredito") AS
    (VALUES (1, true, '0001'), (2, false, '0002')),
  "FirmaSeguroProcess"("creditoId","supersededAt","completedAt","signedDocumentBase64") AS
    (VALUES (1,null,now(),'test'), (2,now(),now(),'test'), (3,null,null,'test'),
      (4,null,now(),''), (5,null,now(),'test'), (6,null,now(),null), (7,null,now()+interval '1 day','test')),
  "CreditPaymentPlanRevision"("creditoId") AS (VALUES (5)),
  "CreditHistoricalPlanCorrection"("creditoId") AS (VALUES (6)),
  "CreditPrincipalPaymentRevision"("creditoId") AS (VALUES (7)),
  "CreditWarrantyCase"("creditId","closedAt") AS (VALUES
    (1, null::timestamptz), (2, now()), (3, now()), (3, null), (4, null), (4, null)),
  "ExcepcionBloqueoMora"(documento, activa, "fechaFin") AS (VALUES ('555', true, null::timestamp)),
  "CreditMoraExceptionRequest"("creditoId", status, "expiresOn") AS
    (VALUES (2,'APPROVED',current_date+10), (6,'PENDING',null), (7,'APPROVED',current_date-5)),
  "WompiPaymentIntent"("creditoId", status, "processedAbonoId") AS (VALUES (7, 'PENDING', null)),
  "EfectyPayoffIntent"("creditoId","consumedAt","expiresAt") AS (VALUES (8, null, now()+interval '1 day')),
  "EfectyRecaudoImport"("creditoId","abonoId",status,referencia,"clienteDocumento") AS
    (VALUES (null::int,null,'REVISION_REQUERIDA','REF-3',null))`;

const payments = `
  "Credito"(id,estado) AS (SELECT id,CASE WHEN id>7 THEN 'ANULADO' ELSE 'GENERADO' END FROM generate_series(1,9) id),
  channels(id,method,note) AS (VALUES
    (10,'NEQUI','Transferencia manual'), (11,'NEQUI','Pago NEQUI automatico REF-11'),
    (12,' nequi ','Pago NEQUI automatico REF-12'), (13,'EFECTIVO',null),
    (14,'EFECTY',null), (15,'WOMPI',null), (16,'NEQUI',null), (17,'WOMPI',null),
    (18,'EFECTY',null), (19,'WOMPI',null), (20,' wompi ',null), (21,'',null),
    (22,'OTRO','Pago Nequi automático REF-22'), (23,'EFECTY','Pago WOMPI automatico REF-23')),
  "CreditoAbono" AS (
    SELECT id, id AS "creditoId", 100 AS valor, current_timestamp AS "fechaAbono", null::text AS observacion,
      1 AS "sedeId", true AS "fechaEfectivaPagoVerificada", null AS "anuladoAt",
      CASE WHEN id = 8 THEN 'ANULADO' ELSE 'ACTIVO' END AS estado,
      CASE WHEN id IN (4,5) THEN 'WOMPI' WHEN id = 6 THEN 'EFECTY' ELSE 'EFECTIVO' END AS "metodoPago"
    FROM generate_series(1,9) id
    UNION ALL
    SELECT id, 1, 100, current_timestamp, note, 1, true, null, 'ACTIVO', method FROM channels
  ),
  "CajaMovimiento" AS (
    SELECT 'INGRESO' AS tipo, 1 AS "sedeId", 100 AS valor, 'ABONO_CREDITO_ID:' || id AS descripcion
    FROM (SELECT unnest(ARRAY[1,2,3,4,5,6,7,7]) AS id UNION ALL SELECT id FROM channels) cash
  ),
  "CreditoAbonoAtribucionAliado" AS (
    SELECT id AS "abonoId", CASE WHEN id IN (2,3) THEN 'ALIADO' ELSE 'FINSER_PAY' END AS "titularTipo",
      2 AS "aliadoId" FROM generate_series(1,7) id
  ),
  "LiquidacionAliadoRecaudo"("abonoId","creditoId","liquidacionId",estado,valor) AS
    (VALUES (2,2,1,'DESCONTADO',100)),
  "LiquidacionAliado"(id,"aliadoId",estado) AS (VALUES (1,2,'PAGADA')),
  "WompiPaymentIntent"("processedAbonoId","creditoId","amountInCents",status,currency,"transactionId","paymentMethodType") AS
    (VALUES (4,4,10000,'APPROVED','COP','A',null), (5,5,9999,'APPROVED','COP','B','PSE'),
      (12,1,10000,'APPROVED','COP','C',' nequi '), (13,1,10000,'APPROVED','COP','D','PSE'),
      (14,1,10000,'APPROVED','COP','E','PSE'), (16,1,10000,'APPROVED','COP','F','PSE'),
      (17,1,10000,'APPROVED','COP','G','NEQUI'), (18,1,10000,'APPROVED','COP','H','PSE'),
      (19,1,10000,'APPROVED','COP',' ','PSE')),
  "EfectyRecaudoImport"("abonoId","creditoId",valor,status) AS (VALUES (6,6,100,'APLICADO'),
    (15,1,100,'APLICADO'), (18,1,100,'APLICADO'), (23,1,100,'APLICADO'))`;

test("el lector exige administrador central, corte repetible y de solo lectura, y cruces por pago", async () => {
  const db = await PGlite.create();
  try {
    const calls = [];
    let journal = "absent";
    const tx = {
      async $executeRaw([sql]) {
        assert.equal(sql, "SET TRANSACTION READ ONLY");
        calls.push("readonly");
        await db.exec(sql);
      },
      async $queryRaw(strings, ...params) {
        const sql = strings.join("$1").trim();
        assert.match(sql, /^(SELECT|WITH) /);
        if (sql.includes("to_regclass")) {
          calls.push("registry");
          assert.match(sql, /to_regclass\('public\."CommissionCreditSource"'\)/);
          // Use an existing catalogue relation as the presence signal. No DDL.
          const query = journal === "absent" ? sql : sql.replace('public."CommissionCreditSource"', "pg_catalog.pg_class");
          return (await db.query(query)).rows;
        }
        if (sql.includes('"CommissionCreditSource"')) {
          calls.push("testFlags");
          assert.notEqual(journal, "absent");
          if (journal === "unavailable") throw new Error("Lectura denegada");
          const rows = '"CommissionCreditSource"("creditId","isTest") AS (VALUES (1,true), (2,false), (3,false), (5,true))';
          return (await db.query(`WITH ${rows} ${sql.replace('public."CommissionCreditSource"', '"CommissionCreditSource"')}`)).rows;
        }
        const kind = sql.includes('"Usuario"') ? "access" : sql.includes('"CreditoAbono"') ? "payments" : "credits";
        calls.push(kind);
        const fixture = { access, payments, credits }[kind];
        return (await db.query(`WITH ${fixture} ${sql.replace(/^WITH /, ", ")}`, params)).rows;
      },
      creditoAmortizacion: { async findMany() { calls.push("headers"); return []; } },
    };
    const prisma = {
      async $transaction(run, options) {
        assert.equal(options.isolationLevel, "RepeatableRead");
        await db.exec("BEGIN ISOLATION LEVEL REPEATABLE READ");
        try { return await run(tx); } finally { await db.exec("ROLLBACK"); }
      },
    };
    const source = readFileSync(new URL("../lib/fianzas-read.ts", import.meta.url), "utf8");
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
    const exports = {};
    runInNewContext(compiled, { exports, require(name) {
      if (name === "server-only") return {};
      if (name === "@/lib/prisma") return { default: prisma };
      if (name === "@/lib/portfolio-collection-evidence") return {
        getPortfolioCollectionEvidence(_credits, reader) { assert.equal(reader, tx); calls.push("evidence"); },
      };
      assert.equal(name, "@/lib/fianzas-reconciliation");
      return { reconcileFianzaSnapshot: (asOf, credits, _evidence, excluded) => ({ asOf, credits, excluded }) };
    } });
    await assert.rejects(exports.loadFianzaSnapshot(0), /Corte no disponible/);
    assert.deepEqual(calls, []);
    for (const id of [2, 3, 4, 99]) {
      await assert.rejects(exports.loadFianzaSnapshot(id), /Corte no disponible/);
      assert.deepEqual(calls.splice(0), ["readonly", "access"]);
    }
    const result = await exports.loadFianzaSnapshot(1);
    assert.deepEqual(calls.splice(0), ["readonly", "access", "credits", "registry", "payments", "headers", "evidence"]);
    assert.ok(result.asOf instanceof Date);
    const rows = [...result.credits].sort((a, b) => a.id - b.id);
    const idsWith = predicate => rows.filter(predicate).map(row => row.id);
    assert.equal(rows[0].number, "0001");
    assert.equal(rows[1].number, "TEST-2");
    assert.equal(rows[0].clientKey, rows[1].clientKey);
    assert.notEqual(rows[2].clientKey, rows[3].clientKey);
    assert.deepEqual(idsWith(c => c.missingDocument), [3, 4]);
    assert.deepEqual(idsWith(c => c.sealMatchesCredit), [1]);
    assert.deepEqual(idsWith(c => c.testOrDuplicate), [2]);
    assert.deepEqual(idsWith(c => c.revised), [5, 6, 7]);
    assert.equal(rows.length, 8);
    assert.deepEqual(idsWith(c => c.signed), [1]);
    assert.deepEqual(idsWith(c => c.deviceLocked), [1]);
    assert.deepEqual(idsWith(c => c.theftLocked), [2]);
    assert.deepEqual([...result.excluded].map(p => p.id), [9]);
    assert.deepEqual(idsWith(c => c.openWarranty), [1, 3, 4]);
    assert.equal(rows[1].openWarranty, false);
    assert.deepEqual(idsWith(c => c.protected), [2, 5, 6]);
    assert.deepEqual(idsWith(c => c.paymentPending), [3, 7, 8]);
    assert.deepEqual(idsWith(c => c.abonos[0]?.reconciled), [1, 2, 3, 4, 6]);
    assert.deepEqual(idsWith(c => c.abonos[0]?.allyPending), [3]);
    const channels = [...rows[0].abonos].filter(p => p.id >= 10);
    assert.equal(channels.length, 14);
    // NEQUI can be manual (10) or backed by an approved matching intent (12).
    // Reject missing/duplicate evidence, crossed channels and empty references.
    assert.deepEqual(channels.filter(p => p.reconciled).map(p => p.id), [10, 12]);
    assert.equal(rows[7].abonos.length, 0);

    journal = "present";
    const flagged = await exports.loadFianzaSnapshot(1);
    assert.deepEqual(calls.splice(0), ["readonly", "access", "credits", "registry", "testFlags", "payments", "headers", "evidence"]);
    assert.deepEqual([...flagged.credits].filter(c => c.testOrDuplicate).map(c => c.id).sort(), [1, 2, 5]);

    journal = "unavailable";
    await assert.rejects(exports.loadFianzaSnapshot(1), /Lectura denegada/);
    assert.deepEqual(calls, ["readonly", "access", "credits", "registry", "testFlags"]);
  } finally {
    await db.close();
  }
});
