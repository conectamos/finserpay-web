import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { applyClaimCommand, createRegistry } from "../lib/fianza-registry.ts";

const jiti = createJiti(import.meta.url, { fsCache: false });
const {
  registryPostgres, PostgresRegistryAccessDenied, PostgresRegistryConflict, PostgresRegistryInputError,
  PostgresRegistryIntegrityError, PostgresRegistryNotFound,
} = await jiti.import("../lib/fianza-registry-postgres.ts");

const schema = readFileSync(new URL("../docs/fianzas/reclamaciones-schema.sql", import.meta.url), "utf8");
const adminActor = "usuario-9";
const otherAdmin = "usuario-13";
const date = "2020-01-02";
const sourceDate = "2020-01-01";
const oldTime = "2020-01-02T12:00:00.000Z";

let db;
let nextId = 100;
before(async () => {
  // The schema exists only inside this embedded PostgreSQL process. No credentials,
  // production tables, environment-derived connection strings or migrations are used.
  db = await PGlite.create("memory://");
  await db.exec(schema);
});
after(async () => { await db?.close(); });

function makeSeed(batchId) {
  const credits = [String(++nextId).padStart(8, "0"), "FC-SYNTHETIC-" + ++nextId];
  return {
    id: batchId, source: "Reporte ficticio", asOf: sourceDate,
    lines: credits.map((credit, i) => ({
      row: i + 2, credit, daysOverdue: 150 - i * 15, overdue: 50_000, balance: 100_001,
    })),
  };
}

function fixtureAccess(seed, override = {}) {
  const ids = Object.fromEntries(seed.lines.map(line => [line.credit, ++nextId]));
  return {
    authorize: async (_tx, _action, actor) => actor === adminActor || actor === otherAdmin,
    resolveCreditIds: async () => ids,
    ...override,
  };
}

function operation(kind, expectedVersion, amounts, overrides = {}) {
  return {
    kind, expectedVersion, creditIds: Object.keys(amounts), amounts, reference: "REF-" + expectedVersion,
    date, support: "Soporte ficticio", ...overrides,
  };
}

function key(value) {
  return "ENSAYO-OPERACION-" + value;
}

async function createFixture(batchId, accessOverrides = {}) {
  const seed = makeSeed(batchId);
  const access = fixtureAccess(seed, accessOverrides);
  const store = registryPostgres(db, batchId, access);
  const initial = await store.initialize(seed, adminActor);
  return { seed, store, initial, access, first: seed.lines[0].credit, second: seed.lines[1].credit };
}

async function countEvents(batchId) {
  const result = await db.query("SELECT count(*)::int AS total FROM fianza_claim_event WHERE batch_id=$1", [batchId]);
  return result.rows[0].total;
}

test("la autorización nominal antecede a cada consulta y la identidad es obligatoria", async () => {
  const seed = makeSeed("ACCESS");
  const sequence = [];
  const observed = {
    transaction: run => db.transaction(tx => run({
      query: (statement, params) => {
        sequence.push("sql");
        return tx.query(statement, params);
      },
    })),
  };
  const nominal = fixtureAccess(seed, {
    authorize: async (_tx, action, actor) => {
      sequence.push(action);
      return actor === adminActor;
    },
  });
  const store = registryPostgres(observed, seed.id, nominal);
  const imported = createRegistry(seed, adminActor, oldTime);
  for (const [action, run] of [
    ["read", () => store.read(otherAdmin)],
    ["initialize", () => store.initialize(seed, otherAdmin, key("DENIED-INIT"))],
    ["import", () => store.importRegistry(imported, otherAdmin, key("DENIED-IMPORT"))],
    ["update", () => store.update(operation("file", 0, { [seed.lines[0].credit]: 1 }), otherAdmin, key("DENIED-WRITE"))],
  ]) {
    sequence.length = 0;
    await assert.rejects(run(), PostgresRegistryAccessDenied);
    assert.deepEqual(sequence, [action]);
  }

  await assert.rejects(store.read(adminActor), PostgresRegistryNotFound);
  const noIds = registryPostgres(db, "ACCESS", fixtureAccess(seed, { resolveCreditIds: async () => ({}) }));
  await assert.rejects(noIds.initialize(seed, adminActor), PostgresRegistryInputError);
  assert.equal(await countEvents(seed.id), 0);
  const missingAccess = registryPostgres(db, seed.id, null);
  await assert.rejects(missingAccess.initialize(seed, adminActor), PostgresRegistryAccessDenied);
  const initial = await store.initialize(seed, adminActor);
  assert.deepEqual(await store.read(adminActor), initial);
  assert.equal(initial.history[0].actor, adminActor);
  const readOnly = {
    transaction: run => db.transaction(async tx => {
      await tx.exec("SET TRANSACTION READ ONLY");
      return run(tx);
    }),
  };
  const observer = registryPostgres(readOnly, seed.id, nominal);
  assert.deepEqual(await observer.read(adminActor), initial);
});

test("PostgreSQL conserva el orden de texto, el origen, las operaciones y las cinco transiciones del motor", async () => {
  const { seed, store, initial, first, second } = await createFixture("MOVEMENTS");
  assert.deepEqual(await store.initialize(seed, adminActor, key("NO-SECOND-LOAD")), initial);
  await assert.rejects(store.initialize({ ...seed, source: "Otro corte" }, adminActor), PostgresRegistryConflict);
  const filing = operation("file", 0, { [first]: 9_999, [second]: 5_000 });
  const filed = await store.update(filing, adminActor, key("FILE"));
  assert.equal(filed.version, 1);
  assert.equal(filed.batch.lines[0].filed.amount, 9_999);
  assert.deepEqual(await store.read(adminActor), filed);

  const sameFiling = { ...filing, creditIds: [second, first], reference: "ref-0" };
  assert.deepEqual(await store.update(sameFiling, adminActor, key("FILE")), filed);
  const recognized = await store.update(operation("decide", 1, { [first]: 9_111, [second]: 0 }), adminActor, key("DECIDE"));
  const paid = await store.update(operation("payment", 2, { [first]: 6_000 }), adminActor, key("PAY-1"));
  assert.deepEqual(await store.update(filing, adminActor, key("FILE")), paid);
  assert.equal(paid.batch.lines[0].status, "PAGO_PARCIAL");
  assert.equal(paid.batch.lines[1].status, "RECHAZADO");
  await assert.rejects(store.update(filing, otherAdmin, key("FILE")), PostgresRegistryConflict);
  await assert.rejects(store.update({ ...filing, amounts: { [first]: 9_998, [second]: 5_000 } }, adminActor, key("FILE")), PostgresRegistryConflict);
  await assert.rejects(store.update(operation("payment", 2, { [first]: 1 }), adminActor, key("STALE")), PostgresRegistryConflict);
  await assert.rejects(store.update(operation("payment", 3, { [first]: 3_112 }), adminActor, key("ONE-CENT-OVER")), PostgresRegistryInputError);
  await assert.rejects(store.update(operation("payment", 3, { [first]: 1 }, { reference: "REF-2" }), adminActor, key("DUP-RECEIPT")), PostgresRegistryInputError);
  assert.equal(await countEvents(seed.id), 4);
  assert.deepEqual(await store.read(adminActor), paid);
  const complete = await store.update(operation("payment", 3, { [first]: 3_111 }), adminActor, key("PAY-2"));
  assert.equal(complete.batch.lines[0].status, "PAGO_CONFIRMADO");
  assert.equal(complete.batch.lines[0].payment.amount, 9_111);
  assert.equal(complete.history[2].changes[0].after.decision.amount, recognized.batch.lines[0].decision.amount);
  assert.equal(complete.history.at(-1).changes[0].before.payment.amount, 6_000);
  assert.deepEqual(complete.batch.lines.map(line => line.balance), initial.batch.lines.map(line => line.balance));
  assert.deepEqual(await store.read(adminActor), complete);
  assert.equal(await countEvents(seed.id), 5);
});

test("no puede duplicarse la misma identidad canónica aun con folios diferentes o en otros lotes", async () => {
  const { seed, access, initial, store } = await createFixture("CREDIT-IDENTITY");
  const originalIds = await access.resolveCreditIds(null, seed.lines.map(line => line.credit));
  const [existingId] = Object.values(originalIds);

  const alias = makeSeed("CREDIT-ALIAS");
  const duplicate = registryPostgres(db, alias.id, fixtureAccess(alias, {
    resolveCreditIds: async () => ({ [alias.lines[0].credit]: ++nextId, [alias.lines[1].credit]: existingId }),
  }));
  await assert.rejects(duplicate.initialize(alias, adminActor), PostgresRegistryConflict);
  await assert.rejects(duplicate.read(adminActor), PostgresRegistryNotFound);
  assert.equal(await countEvents(alias.id), 0);
  const duplicateWithin = registryPostgres(db, alias.id, fixtureAccess(alias, {
    resolveCreditIds: async () => ({ [alias.lines[0].credit]: 1, [alias.lines[1].credit]: 1 }),
  }));
  await assert.rejects(duplicateWithin.initialize(alias, adminActor), PostgresRegistryInputError);
  assert.deepEqual(await store.read(adminActor), initial);
  const reassigned = registryPostgres(db, seed.id, fixtureAccess(seed));
  await assert.rejects(reassigned.initialize(seed, adminActor), PostgresRegistryConflict);
});

test("dos propuestas de la misma versión solo pueden guardar un evento; reintentar la ganadora es idempotente", async () => {
  const { seed, store, first, second } = await createFixture("CONCURRENT");
  const commandA = operation("file", 0, { [first]: 5_000 });
  const commandB = operation("exclude", 0, { [second]: 0 }, { support: "Crédito saldado" });
  const outcomes = await Promise.allSettled([
    store.update(commandA, adminActor, key("RACE-A")),
    store.update(commandB, adminActor, key("RACE-B")),
  ]);
  assert.equal(outcomes.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(result => result.status === "rejected").length, 1);
  assert.ok(outcomes.find(result => result.status === "rejected").reason instanceof PostgresRegistryConflict);
  const winner = outcomes[0].status === "fulfilled" ? 0 : 1;
  const state = await store.read(adminActor);
  assert.equal(state.version, 1);
  const repeated = await store.update(winner ? commandB : commandA, adminActor, key(winner ? "RACE-B" : "RACE-A"));
  assert.deepEqual(repeated, state);
  assert.equal(await countEvents(seed.id), 2);

  const retryCmd = winner ? commandA : commandB;
  const replay = { ...retryCmd, expectedVersion: 1 };
  const result = await store.update(replay, adminActor, key("RACE-NEXT"));
  assert.equal(result.version, 2);
  assert.equal(await countEvents(seed.id), 3);
});

test("un fallo entre el evento y la proyección revierte ambos, incluida la clave idempotente", async () => {
  const { seed, store, initial, access, first } = await createFixture("ROLLBACK");
  const broken = {
    transaction: run => db.transaction(tx => run({
      query: async (statement, params) => {
        if (/^UPDATE fianza_claim_registry/.test(statement)) throw new Error("Fallo inyectado");
        return tx.query(statement, params);
      },
    })),
  };
  const failing = registryPostgres(broken, seed.id, access);
  const command = operation("file", 0, { [first]: 5000 });
  await assert.rejects(failing.update(command, adminActor, key("ROLLBACK")), /Fallo inyectado/);
  assert.equal(await countEvents(seed.id), 1);
  assert.deepEqual(await store.read(adminActor), initial);
  const result = await store.update(command, adminActor, key("ROLLBACK"));
  assert.equal(result.version, 1);
  assert.equal(await countEvents(seed.id), 2);
});

test("la carga de un historial existente conserva exclusiones, actores y versiones sin reaplicar sus eventos", async () => {
  const seed = makeSeed("HISTORICAL");
  const legacy = createRegistry(seed, "operador-local", oldTime);
  const [first, second] = seed.lines.map(line => line.credit);
  const excluded = applyClaimCommand(legacy, operation("exclude", 0, { [first]: 0 }, { support: "Crédito saldado" }),
    "operador-local", oldTime);
  const store = registryPostgres(db, seed.id, fixtureAccess(seed));
  await assert.rejects(store.importRegistry({ ...excluded, version: 2 }, adminActor, key("INVALID")), PostgresRegistryInputError);
  const restored = await store.importRegistry(excluded, adminActor, key("IMPORT-HISTORY"));
  assert.deepEqual(restored, excluded);
  assert.equal(restored.batch.lines[0].status, "EXCLUIDO");
  const provenance = await db.query("SELECT load_actor, load_operation FROM fianza_claim_registry WHERE batch_id=$1", [seed.id]);
  assert.equal(provenance.rows[0].load_actor, adminActor);
  assert.equal(provenance.rows[0].load_operation, key("IMPORT-HISTORY"));
  await assert.rejects(store.update(operation("file", 1, { [first]: 1 }), adminActor, key("EXCLUDED")), PostgresRegistryInputError);
  const next = await store.update(operation("file", 1, { [second]: 1234 }), adminActor, key("NEXT"));
  assert.deepEqual(await store.importRegistry(excluded, adminActor, key("IMPORT-HISTORY")), next);
  await assert.rejects(store.importRegistry(legacy, adminActor, key("IMPORT-HISTORY")), PostgresRegistryConflict);
  await assert.rejects(store.importRegistry(next, adminActor, key("IMPORT-HISTORY")), PostgresRegistryConflict);
  await assert.rejects(store.importRegistry(excluded, otherAdmin, key("IMPORT-HISTORY")), PostgresRegistryConflict);
  assert.equal(await countEvents(seed.id), 3);
  assert.equal((await store.read(adminActor)).batch.lines[0].exclusion.support, "Crédito saldado");
});

test("las tablas preservan la bitácora, la identificación y el corte y el lector detecta proyecciones divergentes", async () => {
  const { seed, store, initial, first } = await createFixture("TAMPERING");
  await assert.rejects(db.query("DELETE FROM fianza_claim_event WHERE batch_id=$1", [seed.id]));
  await assert.rejects(db.query("UPDATE fianza_claim_event SET event_text=$2 WHERE batch_id=$1",
    [seed.id, JSON.stringify(initial.history[0])]));
  await assert.rejects(db.query("UPDATE fianza_claim_credit_identity SET credit_id=$2 WHERE batch_id=$1", [seed.id, ++nextId]));
  await assert.rejects(db.query("UPDATE fianza_claim_registry SET origin_text=$2 WHERE batch_id=$1",
    [seed.id, JSON.stringify({ ...initial.batch, source: "Origen alterado" })]));
  await assert.rejects(db.query("DELETE FROM fianza_claim_registry WHERE batch_id=$1", [seed.id]));
  await assert.rejects(db.exec("TRUNCATE fianza_claim_event"));
  assert.deepEqual(await store.read(adminActor), initial);

  // Even a writer capable of inserting forged events cannot present a divergent projection as valid.
  const forged = applyClaimCommand(initial, operation("file", 0, { [first]: 5_000 }), adminActor, initial.history[0].at);
  await db.transaction(async tx => {
    const wrongEvent = { ...forged.history[1], actor: otherAdmin };
    await tx.query("INSERT INTO fianza_claim_event VALUES ($1,$2,$3,$4)",
      [seed.id, 1, key("FORGED"), JSON.stringify(wrongEvent)]);
    await tx.query("UPDATE fianza_claim_registry SET version=1, projection_text=$2 WHERE batch_id=$1",
      [seed.id, JSON.stringify(forged)]);
  });
  await assert.rejects(store.read(adminActor), PostgresRegistryIntegrityError);
  await assert.rejects(store.update(operation("file", 1, { [first]: 1 }), adminActor, key("CORRUPTED")),
    PostgresRegistryIntegrityError);
});

function crossFixture(seed, asOf = "2020-01-02T12:00:00Z") {
  return {
    batchId: seed.id, asOf,
    rows: seed.lines.map(line => ({
      credit: line.credit, linked: true, number: "00055", portfolioDays: line.daysOverdue + 1,
      portfolioBalance: 98_765, portfolioOverdue: 50_001, verifiedCapital: 70_000,
      informativeCapital: null, status: "En mora", notes: ["Cruce ficticio"],
    })),
  };
}

test("los cruces se registran por fecha con autorización nominal e historial propio sin mover la versión", async () => {
  const { seed, store, initial, access, first } = await createFixture("CROSS-HISTORY");
  assert.equal(await store.readCross(adminActor), null);
  const original = crossFixture(seed);
  const blocked = [];
  const observerDB = {
    transaction: run => db.transaction(tx => run({
      query: (statement, params) => {
        blocked.push("sql");
        return tx.query(statement, params);
      },
    })),
  };
  const denied = registryPostgres(observerDB, seed.id, {
    ...access,
    authorize: async (_tx, action) => { blocked.push(action); return false; },
  });
  await assert.rejects(denied.readCross(adminActor), PostgresRegistryAccessDenied);
  assert.deepEqual(blocked.splice(0), ["read"]);
  await assert.rejects(denied.recordCross(original, adminActor, key("BLOCKED")), PostgresRegistryAccessDenied);
  assert.deepEqual(blocked, ["recordCross"]);

  for (const bad of [
    { ...original, batchId: "OTHER" },
    { ...original, asOf: "2020-02-30T12:00:00Z" },
    { ...original, asOf: "2999-01-01T00:00:00Z" },
    { ...original, rows: [original.rows[0], original.rows[0]] },
    { ...original, rows: [{ ...original.rows[0], number: 55 }, original.rows[1]] },
    { ...original, rows: [{ ...original.rows[0], verifiedCapital: 100_000 }, original.rows[1]] },
    { ...original, rows: [{ ...original.rows[0], linked: false }, original.rows[1]] },
  ]) {
    await assert.rejects(store.recordCross(bad, adminActor, key("BAD-CROSS")), PostgresRegistryInputError);
  }
  assert.equal(await store.readCross(adminActor), null);
  const firstCross = await store.recordCross(original, adminActor, key("CROSS-1"));
  assert.equal(firstCross.asOf, "2020-01-02T12:00:00.000Z");
  assert.deepEqual(await store.readCross(adminActor), firstCross);
  const reordered = { ...original, asOf: firstCross.asOf, rows: [...original.rows].reverse() };
  assert.deepEqual(await store.recordCross(reordered, adminActor, key("CROSS-1")), firstCross);

  await assert.rejects(store.recordCross(original, otherAdmin, key("CROSS-1")), PostgresRegistryConflict);
  await assert.rejects(store.recordCross(original, adminActor, key("SAME-DATE")), PostgresRegistryConflict);
  await assert.rejects(store.recordCross({ ...original, asOf: "2020-01-02T11:00:00Z" }, adminActor, key("OLDER")), PostgresRegistryConflict);
  await assert.rejects(store.recordCross({ ...original, rows: [{ ...original.rows[0], balance: 4,
    portfolioBalance: 75_000 }, original.rows[1]] }, adminActor, key("CROSS-1")), PostgresRegistryConflict);
  const newer = {
    ...original, asOf: "2020-01-03T12:00:00.000Z",
    rows: original.rows.map(row => ({ ...row, portfolioDays: row.portfolioDays + 1, verifiedCapital: 68_000 })),
  };
  const secondCross = await store.recordCross(newer, adminActor, key("CROSS-2"));
  assert.deepEqual(secondCross, newer);
  assert.deepEqual(await store.recordCross(original, adminActor, key("CROSS-1")), secondCross);
  assert.deepEqual(await store.read(adminActor), initial);
  assert.equal(await countEvents(seed.id), 1);
  const history = await db.query(
    "SELECT operation_id, recorded_by, snapshot_text FROM fianza_claim_portfolio_cross WHERE batch_id=$1 ORDER BY cut_at",
    [seed.id],
  );
  assert.deepEqual(history.rows.map(row => [row.operation_id, row.recorded_by, JSON.parse(row.snapshot_text)]),
    [[key("CROSS-1"), adminActor, firstCross], [key("CROSS-2"), adminActor, secondCross]]);

  // Cross reads are permitted in a transaction that cannot acquire a write lock.
  const readOnly = {
    transaction: run => db.transaction(async tx => {
      await tx.exec("SET TRANSACTION READ ONLY");
      return run(tx);
    }),
  };
  assert.deepEqual(await registryPostgres(readOnly, seed.id, access).readCross(adminActor), secondCross);
  await assert.rejects(store.update(operation("file", 0, { [first]: 1 }), adminActor, key("CROSS-2")), PostgresRegistryConflict);
  const filed = await store.update(operation("file", 0, { [first]: 1 }), adminActor, key("FILE-POST-CROSS"));
  assert.equal(filed.version, 1);
  await assert.rejects(store.recordCross({ ...newer, asOf: "2020-01-04T12:00:00Z" }, adminActor,
    key("FILE-POST-CROSS")), PostgresRegistryConflict);
  assert.deepEqual(await store.readCross(adminActor), secondCross);

  await assert.rejects(db.query("DELETE FROM fianza_claim_portfolio_cross WHERE batch_id=$1", [seed.id]));
  await assert.rejects(db.query("UPDATE fianza_claim_portfolio_cross SET recorded_by=$2 WHERE batch_id=$1", [seed.id, otherAdmin]));
  await assert.rejects(db.exec("TRUNCATE fianza_claim_portfolio_cross"));
  assert.deepEqual(await store.readCross(adminActor), secondCross);
});

test("un cruce corrupto o de otro lote no puede presentarse como evidencia válida", async () => {
  const { seed, store } = await createFixture("CROSS-CORRUPT");
  const original = crossFixture(seed);
  const first = await store.recordCross(original, adminActor, key("CROSS-FIRST"));
  const forged = { ...first, asOf: "2020-01-03T12:00:00.000Z", rows: [first.rows[0], first.rows[0]] };
  // Simulate a damaged service with permission to insert directly. Append-only
  // guards preserve existing cuts and the reader rejects the malformed addition.
  await db.query(
    `INSERT INTO fianza_claim_portfolio_cross
       (batch_id, cut_at, recorded_at, recorded_by, operation_id, snapshot_text)
     VALUES ($1,$2::timestamptz,clock_timestamp(),$3,$4,$5)`,
    [seed.id, forged.asOf, adminActor, key("FORGED-CROSS"), JSON.stringify(forged)],
  );
  await assert.rejects(store.readCross(adminActor), PostgresRegistryIntegrityError);
  assert.equal((await store.read(adminActor)).version, 0);
});

