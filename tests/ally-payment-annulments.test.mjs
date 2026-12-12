import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import * as paymentCore from "../lib/ally-payments-core.ts";

function loadService() {
  const source = readFileSync(
    new URL("../lib/ally-payment-annulments.ts", import.meta.url),
    "utf8"
  );
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(
    compiled,
    {
      module: loaded,
      exports: loaded.exports,
      Date,
      Number,
      String,
      Error,
      require(name) {
        if (name === "@/lib/aliados") return { ALIADO_FINSER_PAY: { codigo: "FINSERPAY" } };
        if (name === "@/lib/ally-payments-core") return paymentCore;
        assert.equal(name, "server-only");
        return {};
      },
    },
    { filename: "lib/ally-payment-annulments.ts" }
  );
  return loaded.exports;
}

const service = loadService();

test("la cola de conciliación muestra solo anulaciones históricas auditadas sin liquidación", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE FUNCTION public."try_parse_ally_payment_annulment_timestamp"(candidate TEXT)
      RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE AS $$
      BEGIN
        RETURN candidate::timestamptz;
      EXCEPTION WHEN OTHERS THEN
        RETURN NULL;
      END;
      $$;
    CREATE TABLE "Aliado" ("id" int PRIMARY KEY, "nombre" text, "codigo" text);
    CREATE TABLE "Sede" ("id" int PRIMARY KEY, "nombre" text, "aliadoId" int);
    CREATE TABLE "Credito" (
      "id" int PRIMARY KEY, "folio" text, "clienteDocumento" text, "sedeId" int,
      "contratoSnapshot" jsonb, "equipoMarca" text, "estado" text,
      "fechaCredito" timestamp, "observacionAdmin" text
    );
    CREATE TABLE "LiquidacionAliadoCredito" ("creditoId" int PRIMARY KEY);
    CREATE TABLE "AjusteAnulacionCreditoAliado" ("creditoId" int PRIMARY KEY);
    INSERT INTO "Aliado" VALUES (1, 'Aliado A', 'A'), (2, 'Aliado B', 'B'), (3, 'FINSER', 'FINSERPAY');
    INSERT INTO "Sede" VALUES (11, 'Sede A', 1), (12, 'Sede B', 2), (13, 'Sede central', 3);
    INSERT INTO "Credito"
      SELECT id, 'F-' || id, '000000000' || id, "sedeId", NULL::jsonb, 'Apple', estado, apertura::timestamp, nota
      FROM (VALUES
        (1, 11, 'ANULADO', '2026-09-01 04:59:59', '[2026-11-18T04:15:00.000Z] ANULACION: Reserva anterior
[2026-12-12T03:15:00.000Z] ANULACION: Motivo interno'),
        (2, 11, 'ANULADO', '2026-09-01 05:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Solicitud'),
        (3, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Solicitud'),
        (4, 12, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:14:00.000Z] ANULACION: Solicitud'),
        (5, 11, 'ANULADO', '2026-08-21 10:00:00', 'Anulación sin fecha de auditoría'),
        (6, 13, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Solicitud'),
        (7, 11, 'ACTIVO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Solicitud'),
        (8, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-91-12T03:15:00.000Z] ANULACION: Fecha inválida'),
        (9, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Ya conciliada')
      ) AS datos(id, "sedeId", estado, apertura, nota);
    INSERT INTO "LiquidacionAliadoCredito" VALUES (3);
    INSERT INTO "AjusteAnulacionCreditoAliado" VALUES (9);
  `);
  const database = {
    async $queryRawUnsafe(query, ...parameters) {
      assert.match(query, /^\s*SELECT\b/);
      return (await db.query(query, parameters)).rows;
    },
  };

  const actual = await service.loadLegacyAllyPaymentAnnulmentsToReconcile(
    database,
    { allyId: 1 }
  );
  assert.deepEqual(JSON.parse(JSON.stringify(actual)), [{
    creditoId: 1,
    folio: "F-1",
    clienteDocumento: "0000000001",
    fechaAnulacion: "2026-12-12T03:15:00.000Z",
    aliadoId: 1,
    aliadoNombre: "Aliado A",
    sedeId: 11,
    sedeNombre: "Sede A",
    plataforma: "IPHONE",
  }]);
  const all = await service.loadLegacyAllyPaymentAnnulmentsToReconcile(database, { allyId: null });
  assert.equal(all.map(item => item.creditoId).join(","), "1,4");
});

test("los ajustes pendientes se arrastran sin limite inferior y se bloquean al confirmar", async () => {
  const calls = [];
  const database = {
    async $queryRawUnsafe(sql, ...values) {
      calls.push({ sql, values });
      return [
        {
          id: 91,
          creditoId: 91_001,
          aliadoId: 7,
          aliadoNombre: "Aliado QA",
          fechaAnulacion: new Date("2026-10-09T16:00:00.000Z"),
          fechaAnulacionFuente: "OBSERVACION_ADMIN",
          folio: "QA-ANULADO-001",
          clienteNombre: "Cliente QA",
          clienteDocumento: "0012345678",
          imei: "000000000000001",
          equipo: "Equipo QA",
          plataforma: "IPHONE",
          sedeId: 4,
          sedeNombre: "Sede QA",
          liquidacionOrigenId: 22,
          valorDescuento: "1125000.00",
          motivo: "Anulacion solicitada",
        },
      ];
    },
  };

  const result = await service.loadPendingAllyPaymentAnnulmentAdjustments(
    database,
    {
      allyId: 7,
      start: new Date("2026-10-09T05:00:00.000Z"),
      endExclusive: new Date("2026-10-11T05:00:00.000Z"),
      lock: true,
    }
  );

  assert.deepEqual(calls[0].values, [
    7,
    new Date("2026-10-11T05:00:00.000Z"),
  ]);
  assert.doesNotMatch(calls[0].sql, /"fechaAnulacion"\s*>=/);
  assert.match(calls[0].sql, /application\."id" IS NULL/);
  assert.match(calls[0].sql, /FOR UPDATE OF adjustment/);
  assert.equal(result[0].id, 91);
  assert.equal(result[0].ajusteId, 91);
  assert.equal(result[0].creditoId, 91_001);
  assert.equal(result[0].valorDescuento, 1_125_000);
  assert.equal(result[0].estado, "PENDIENTE_DESCUENTO");
  assert.deepEqual(JSON.parse(JSON.stringify(result[0].aliado)), {
    id: 7,
    nombre: "Aliado QA",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result[0].sede)), {
    id: 4,
    nombre: "Sede QA",
  });
});

test("la anulacion congela exactamente el valor historico pagado", async () => {
  const calls = [];
  const database = {
    async $queryRawUnsafe(sql, ...values) {
      calls.push({ sql, values });
      if (sql.includes('FROM public."LiquidacionAliadoCredito"')) {
        return [
          {
            liquidacionCreditoOrigenId: 31,
            creditoId: 91_001,
            aliadoId: 7,
            aliadoNombre: "Aliado QA",
            liquidacionOrigenId: 22,
            estadoLiquidacion: "PAGADA",
            estadoCreditoPagado: "PAGADO",
            folio: "QA-ANULADO-001",
            clienteNombre: "Cliente QA",
            clienteDocumento: "0012345678",
            imei: "000000000000001",
            equipo: "Equipo QA",
            plataforma: "IPHONE",
            sedeId: 4,
            sedeNombre: "Sede QA",
            valorPagar: "1125000.00",
          },
        ];
      }
      if (sql.includes('INSERT INTO public."AjusteAnulacionCreditoAliado"')) {
        return [{ id: 91 }];
      }
      assert.fail("Consulta inesperada");
    },
  };

  const created = await service.registerPaidCreditAnnulmentAdjustment(database, {
    creditoId: 91_001,
    aliadoId: 7,
    fechaAnulacion: new Date("2026-10-09T16:00:00.000Z"),
    fechaAnulacionFuente: "OPERACION_EN_LINEA",
    motivo: "Anulacion solicitada",
    creadoPorUsuarioId: 3,
    creadoPorNombre: "Administrador QA",
  });

  assert.deepEqual(JSON.parse(JSON.stringify(created)), { id: 91 });
  const insert = calls.find(call =>
    call.sql.includes('INSERT INTO public."AjusteAnulacionCreditoAliado"')
  );
  assert.ok(insert);
  assert.equal(insert.values[15], "1125000.00");
  assert.equal(insert.values[16], "Anulacion solicitada");
  assert.match(insert.sql, /ON CONFLICT \("creditoId"\) DO NOTHING/);
});

test("no registra descuento si el snapshot de origen no esta pagado", async () => {
  let inserts = 0;
  const database = {
    async $queryRawUnsafe(sql) {
      if (sql.includes('FROM public."LiquidacionAliadoCredito"')) {
        return [
          {
            liquidacionCreditoOrigenId: 31,
            creditoId: 55,
            aliadoId: 7,
            aliadoNombre: "Aliado QA",
            liquidacionOrigenId: 22,
            estadoLiquidacion: "PAGADA",
            estadoCreditoPagado: "ANULADO",
            valorPagar: "1125000.00",
          },
        ];
      }
      inserts += 1;
      return [];
    },
  };

  const result = await service.registerPaidCreditAnnulmentAdjustment(database, {
    creditoId: 55,
    aliadoId: 7,
    fechaAnulacion: new Date(),
    motivo: "QA",
    creadoPorUsuarioId: 3,
    creadoPorNombre: "Administrador QA",
  });
  assert.equal(result, null);
  assert.equal(inserts, 0);
});

test("el desembolso histórico autorizado genera un solo ajuste por el valor neto y conserva el historial", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const { applyAuthorizedHistoricalAnnulment } = await import("../scripts/register-authorized-historical-annulment.mjs");
  const schema = readFileSync(new URL("../scripts/ensure-ally-payments-schema.mjs", import.meta.url), "utf8");
  const statementsStart = schema.indexOf("const statements = ") + "const statements = ".length;
  const statementsEnd = schema.indexOf("\n];", statementsStart);
  const statements = runInNewContext(`(${schema.slice(statementsStart, statementsEnd + 2)})`);
  const requiredStatements = [
    'CREATE TABLE IF NOT EXISTS public."AjusteAnulacionCreditoAliado"',
    'ADD COLUMN IF NOT EXISTS "referenciaPagoExterno"',
    'ADD CONSTRAINT "AjusteAnulacionCreditoAliado_origen_check"',
    'CREATE TABLE IF NOT EXISTS public."LiquidacionAliadoAjusteAnulacion"',
    'CREATE OR REPLACE FUNCTION public."try_parse_ally_payment_annulment_timestamp"',
    'CREATE OR REPLACE FUNCTION public."prevent_ajuste_anulacion_credito_aliado_mutation"',
  ];
  for (const marker of requiredStatements) {
    const statement = statements.find(candidate => candidate.includes(marker));
    assert.ok(statement, marker);
    await db.exec(statement);
  }

  await db.exec(`
    CREATE TABLE public."Aliado" ("id" int PRIMARY KEY, "nombre" text NOT NULL, "codigo" text NOT NULL);
    CREATE TABLE public."Sede" ("id" int PRIMARY KEY, "nombre" text NOT NULL, "aliadoId" int NOT NULL);
    CREATE TABLE public."Credito" (
      "id" int PRIMARY KEY, "folio" text UNIQUE, "clienteNombre" text, "clienteDocumento" text,
      "sedeId" int, "contratoSnapshot" jsonb, "equipoMarca" text, "equipoModelo" text,
      "imei" text, "deviceUid" text, "referenciaEquipo" text, "estado" text, "fechaCredito" timestamp,
      "observacionAdmin" text, "saldoBaseFinanciado" numeric(20,2), "montoCredito" numeric(20,2)
    );
    CREATE TABLE public."CreditSadminRegistration" (
      "creditoId" int PRIMARY KEY, "numeroCredito" text, "numeroCreditoConfirmado" boolean NOT NULL
    );
    CREATE TABLE public."LiquidacionAliado" ("id" int PRIMARY KEY, "aliadoId" int, "estado" text, "totalPagar" numeric(20,2));
    CREATE TABLE public."LiquidacionAliadoCredito" ("id" int PRIMARY KEY, "creditoId" int, "liquidacionId" int, "estado" text, "valorPagar" numeric(20,2));
    INSERT INTO public."Aliado" VALUES (7, 'Aliado QA', 'QA'), (8, 'Otro aliado QA', 'QB');
    INSERT INTO public."Sede" VALUES (11, 'Sede QA', 7), (12, 'Otra sede QA', 8);
    INSERT INTO public."Credito"
      SELECT id, 'FC-QA-' || id, 'Cliente QA', '00000000' || id, sede,
        '{"equipo":{"plataforma":"IPHONE"}}'::jsonb, 'Apple', 'QA', '000000000000001',
        'dispositivo-qa', 'Equipo QA', estado, apertura::timestamp, marca, base, 5208800
      FROM (VALUES
        (1001, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-11-19T04:00:00.000Z] ANULACION: Versión anterior
[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1002, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1003, 12, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1004, 11, 'ACTIVO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1005, 11, 'ANULADO', '2026-08-21 10:00:00', 'Anulación sin fecha auditada', 2793000),
        (1006, 11, 'ANULADO', '2026-09-01 05:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1007, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2792999),
        (1008, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000),
        (1010, 11, 'ANULADO', '2026-08-21 10:00:00', '[2026-12-12T03:15:00.000Z] ANULACION: Motivo QA', 2793000)
      ) AS target(id, sede, estado, apertura, marca, base);
    INSERT INTO public."CreditSadminRegistration"
      SELECT "id", '00009000' || "id", "id" <> 1008 FROM public."Credito";
    INSERT INTO public."LiquidacionAliado" VALUES (8201, 7, 'PAGADA', 1750000);
    INSERT INTO public."LiquidacionAliadoCredito" VALUES
      (8301, 1002, 8201, 'PAGADO', 1750000), (8302, 1010, 8201, 'PAGADO', 1400000);
    INSERT INTO public."AjusteAnulacionCreditoAliado" (
      "creditoId", "liquidacionCreditoOrigenId", "aliadoId", "aliadoNombre",
      "fechaAnulacion", "fechaAnulacionFuente", "folio", "clienteNombre", "clienteDocumento",
      "imei", "equipo", "plataforma", "sedeId", "sedeNombre", "liquidacionOrigenId",
      "valorDescuento", "motivo", "creadoPorNombre"
    ) VALUES (
      1002, 8301, 7, 'Aliado QA', '2026-12-12T03:15:00.000Z', 'OBSERVACION_ADMIN',
      'FC-QA-1002', 'Cliente QA', '000000001002', '000000000000001', 'Equipo QA',
      'IPHONE', 11, 'Sede QA', 8201, 1750000, 'Motivo QA', 'Operador QA'
    );
  `);
  const calls = [];
  const client = {
    async query(statement, parameters) {
      calls.push({ statement, parameters });
      return db.query(statement, parameters);
    },
  };
  const readDatabase = {
    async $queryRawUnsafe(statement, ...parameters) {
      return (await db.query(statement, parameters)).rows;
    },
  };
  const asTarget = (id, overrides = {}) => ({
    folio: `FC-QA-${id}`,
    allyId: 7,
    allyName: "ALIADO QA",
    sadminNumber: `9000${id}`,
    financedAmount: 2_793_000,
    deductionAmount: 2_513_700,
    ...overrides,
  });
  const ledgerSnapshot = async () => JSON.stringify((await db.query(`
    SELECT jsonb_build_object(
      'creditos', (SELECT jsonb_agg(to_jsonb(credit) ORDER BY credit."id") FROM public."Credito" credit),
      'liquidaciones', (SELECT jsonb_agg(to_jsonb(settlement) ORDER BY settlement."id") FROM public."LiquidacionAliado" settlement),
      'creditosLiquidados', (SELECT jsonb_agg(to_jsonb(paid) ORDER BY paid."id") FROM public."LiquidacionAliadoCredito" paid)
    ) AS snapshot
  `)).rows[0]);
  const before = await ledgerSnapshot();
  const existing = () => db.query(`
    SELECT "creditoId", "aliadoId", "liquidacionOrigenId", "liquidacionCreditoOrigenId",
      "referenciaPagoExterno", "valorDescuento"::text AS importe,
      to_char("fechaAnulacion", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "fechaAnulacion"
    FROM public."AjusteAnulacionCreditoAliado" ORDER BY "creditoId"
  `);

  assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(1001, { sadminNumber: "90000999" })), "not-applicable");
  assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(1001, { allyName: "OTRO ALIADO QA" })), "not-applicable");
  for (const id of [1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010]) {
    assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(id)), "not-applicable", `Crédito QA ${id}`);
  }
  const baseline = (await existing()).rows;
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].creditoId, 1002);
  assert.ok((await service.loadLegacyAllyPaymentAnnulmentsToReconcile(readDatabase, { allyId: 7 }))
    .some(item => item.creditoId === 1001));

  calls.length = 0;
  assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(1001)), "registered");
  const allyLock = calls.findIndex(call => /pg_advisory_xact_lock/.test(call.statement));
  const rowLock = calls.findIndex(call => /FOR UPDATE/.test(call.statement));
  assert.ok(allyLock >= 0 && rowLock > allyLock, "Bloquea el aliado antes del crédito.");
  assert.deepEqual(calls[allyLock].parameters, ["ALLY_PAYMENT_ALLY:7"]);
  const [entry, nativeEntry] = (await existing()).rows;
  assert.equal(entry.creditoId, 1001);
  assert.equal(entry.aliadoId, 7);
  assert.equal(entry.importe, "2513700.00");
  assert.equal(entry.liquidacionOrigenId, null);
  assert.equal(entry.liquidacionCreditoOrigenId, null);
  assert.match(entry.referenciaPagoExterno, /efectivo/i);
  assert.match(entry.referenciaPagoExterno, /correo/i);
  assert.equal(entry.fechaAnulacion, "2026-12-12T03:15:00.000Z");
  assert.deepEqual(nativeEntry, baseline[0]);

  assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(1001)), "already-recorded");
  assert.equal(await applyAuthorizedHistoricalAnnulment(client, asTarget(1001, { deductionAmount: 2_793_000 })), "not-applicable");
  assert.deepEqual((await existing()).rows, [entry, nativeEntry]);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM public."LiquidacionAliadoAjusteAnulacion"')).rows[0].count, 0);
  assert.equal(await ledgerSnapshot(), before);
  assert.ok(!(await service.loadLegacyAllyPaymentAnnulmentsToReconcile(readDatabase, { allyId: 7 }))
    .some(item => item.creditoId === 1001));
  const pending = await service.loadPendingAllyPaymentAnnulmentAdjustments(readDatabase, { allyId: 7 });
  const external = pending.find(item => item.creditoId === 1001);
  assert.equal(external.valorDescuento, 2_513_700);
  assert.equal(external.origenExterno, true);
  assert.equal(external.liquidacionOrigenId, null);
  assert.equal(pending.find(item => item.creditoId === 1002).origenExterno, undefined);
  await assert.rejects(db.query(
    'DELETE FROM public."AjusteAnulacionCreditoAliado" WHERE "creditoId" = 1001'
  ), /append-only/);
});
