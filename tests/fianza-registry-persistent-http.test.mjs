import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { registryPostgres } = await jiti.import("../lib/fianza-registry-postgres.ts");
const { claimRegistryPortfolioAccess, claimRegistryPrismaDatabase, claimRegistryPgDatabase } = await jiti.import("../lib/fianza-registry-portfolio.ts");
const { createPersistentClaimHandler } = await jiti.import("../lib/fianza-registry-persistent-http.ts");
const { createRegistry, applyClaimCommand } = await jiti.import("../lib/fianza-registry.ts");
const schema = await readFile(new URL("../docs/fianzas/reclamaciones-schema.sql", import.meta.url), "utf8");

const origin = "https://preproduccion.finser.test";
const actor = "usuario-9";
const cutoff = "2025-12-01";
const archivedAt = "2025-12-02T16:00:00Z";
const seed = {
  id: "PRUEBA-INTEGRACION", asOf: cutoff, source: "Lote ficticio",
  lines: [
    { row: 2, credit: "012345678", daysOverdue: 205, overdue: 28_000, balance: 45_000 },
    { row: 3, credit: "FC-123-TEST", daysOverdue: 182, overdue: 43_000, balance: 70_000 },
    { row: 4, credit: "98765", daysOverdue: 130, overdue: 15_000, balance: 40_000 },
  ],
};
const filing = { kind: "file", expectedVersion: 1, creditIds: [seed.lines[0].credit, seed.lines[1].credit],
  reference: "RAD-0001", date: cutoff, support: "Radicado ficticio",
  amounts: { [seed.lines[0].credit]: 35_000, [seed.lines[1].credit]: 60_000 } };
const saveKey = "operation-testing-0001";

test("integrates nominal HTTP authorization, identity resolution and history in isolated PostgreSQL", async () => {
  const db = await PGlite.create("memory://");
  try {
    // Synthetic projections of the existing portfolio tables, with no Prisma
    // migration and no connection to any application database.
    await db.exec(`
      CREATE TABLE "Rol"(id int PRIMARY KEY, nombre text);
      CREATE TABLE "Aliado"(id int PRIMARY KEY, codigo text, activo boolean);
      CREATE TABLE "Sede"(id int PRIMARY KEY, "aliadoId" int, activa boolean);
      CREATE TABLE "Usuario"(id int PRIMARY KEY, "rolId" int, "sedeId" int, activo boolean);
      CREATE TABLE "Credito"(id int PRIMARY KEY, folio text);
      CREATE TABLE "CreditSadminRegistration"("creditoId" int PRIMARY KEY, "numeroCredito" text, "numeroCreditoConfirmado" boolean);
      INSERT INTO "Rol" VALUES (1,'ADMIN'),(2,'VENDEDOR');
      INSERT INTO "Aliado" VALUES (1,'FINSERPAY',true),(2,'OTRO',true);
      INSERT INTO "Sede" VALUES (1,1,true),(2,2,true);
      INSERT INTO "Usuario" VALUES (9,1,1,true),(10,2,1,true),(11,1,2,true);
      INSERT INTO "Credito" VALUES (21,'FC-321-TEST'),(22,'FC-123-TEST'),(23,'98765');
      INSERT INTO "CreditSadminRegistration" VALUES (21,'0012345678',true),(22,'001',false);
    `);
    await db.exec(schema);
    const database = { transaction: work => db.transaction(tx => work({
      query: (sql, params) => tx.query(sql, params ?? []),
    })) };
    const identities = { "012345678": 21, "FC-123-TEST": 22, "98765": 23 };
    const repository = registryPostgres(database, seed.id, claimRegistryPortfolioAccess(identities));
    let currentUser = 9;
    let authCalls = 0;
    const options = {
      canonicalOrigin: origin, enabled: true, repository,
      getNominalAdminId: async () => { authCalls++; return currentUser; },
    };
    const handler = createPersistentClaimHandler(options);
    const read = (headers = {}) => handler(new Request(origin + "/api/reclamaciones", { headers }));
    const submit = (command, { key = saveKey, requestOrigin = origin, extra = {} } = {}) =>
      handler(new Request(origin + "/api/reclamaciones", { method: "POST", headers: {
        origin: requestOrigin, "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}), ...extra,
      }, body: JSON.stringify(command) }));

    const disabled = createPersistentClaimHandler({ ...options, enabled: false });
    assert.equal((await disabled(new Request(origin + "/api/reclamaciones"))).status, 404);
    assert.equal(authCalls, 0);
    assert.equal((await read()).status, 404);
    const initial = createRegistry(seed, "local/equipo", archivedAt);
    const historic = applyClaimCommand(initial, {
      kind: "exclude", expectedVersion: 0, creditIds: ["98765"], date: cutoff,
      amounts: { "98765": 0 }, reference: "SALDADO", support: "Crédito saldado en el ensayo",
    }, "local/equipo", archivedAt);
    const imported = await repository.importRegistry(historic, actor, "import-testing-0001");
    assert.deepEqual(imported, historic);
    const snapshot = {
      batchId: seed.id, asOf: archivedAt,
      rows: seed.lines.map((line, i) => ({ credit: line.credit, linked: true, number: null,
        portfolioDays: line.daysOverdue, portfolioBalance: i === 2 ? 0 : line.balance,
        portfolioOverdue: i === 2 ? 0 : line.overdue, verifiedCapital: null,
        informativeCapital: i === 2 ? 0 : Math.floor(line.balance / 2), status: "Corte sintético",
        notes: ["Corte de prueba"] })),
    };
    const recorded = await repository.recordCross(snapshot, actor, "cross-testing-0001");
    const readOnlyDatabase = { transaction: work => db.transaction(async tx => {
      await tx.exec("SET TRANSACTION READ ONLY");
      return work({ query: (sql, params) => tx.query(sql, params ?? []) });
    }) };
    const readOnly = registryPostgres(readOnlyDatabase, seed.id, claimRegistryPortfolioAccess());
    assert.deepEqual(await readOnly.read(actor), historic);
    assert.deepEqual(await readOnly.readCross(actor), recorded);
    const good = await read();
    assert.equal(good.status, 200);
    assert.match(good.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await good.json(), historic);
    assert.equal((await submit(filing, { key: null })).status, 400);
    assert.equal((await submit(filing, { requestOrigin: "https://externo.test" })).status, 403);

    // Reject a session that appears nominal in the HTTP layer but has been
    // revoked or belongs to a noncentral user by the time the transaction starts.
    for (const denied of [null, 10, 11]) {
      currentUser = denied;
      assert.equal((await read()).status, 403);
      assert.equal((await submit(filing)).status, 403);
    }
    currentUser = 9;
    await db.query('UPDATE "Usuario" SET activo=false WHERE id=9');
    assert.equal((await submit(filing)).status, 403);
    await db.query('UPDATE "Usuario" SET activo=true WHERE id=9');
    assert.equal((await read()).status, 200);
    assert.equal((await submit({ ...filing, expectedVersion: 0 })).status, 409);
    assert.equal((await submit({ ...filing, amounts: { "012345678": 99_999, "FC-123-TEST": 60_000 } })).status, 400);

    const filed = await submit(filing);
    assert.equal(filed.status, 200);
    const result = await filed.json();
    assert.equal(result.version, 2);
    assert.deepEqual(result.batch.lines.map(line => line.status), ["RADICADO", "RADICADO", "EXCLUIDO"]);
    assert.equal((await (await submit(filing)).json()).version, 2);
    assert.equal((await submit({ ...filing, reference: "OTRO-001" })).status, 409);
    const decision = { ...filing, kind: "decide", reference: "RESP-01",
      expectedVersion: 2, amounts: { "012345678": 30_000, "FC-123-TEST": 0 } };
    assert.equal((await submit(decision, { key: "operation-testing-0002" })).status, 200);
    const payment = { ...filing, kind: "payment", reference: "GIRO-001",
      expectedVersion: 3, creditIds: ["012345678"], amounts: { "012345678": 30_000 } };
    assert.equal((await submit(payment, { key: "operation-testing-0003" })).status, 200);
    const recovered = await (await read()).json();
    assert.deepEqual(recovered.batch.lines.map(line => line.status), ["PAGO_CONFIRMADO", "RECHAZADO", "EXCLUIDO"]);
    assert.deepEqual(recovered.batch.lines.map(({ credit, overdue, balance }) => ({ credit, overdue, balance })),
      seed.lines.map(({ credit, overdue, balance }) => ({ credit, overdue, balance })));
    assert.equal(recovered.history.length, 5);
    const count = (await db.query("SELECT count(*)::int AS n FROM fianza_claim_event")).rows[0].n;
    assert.equal(count, 5);
    // A different displayed folio for the same internal credit cannot open a second claim.
    const aliasSeed = { ...seed, id: "OTRO-LOTE", lines: [{ ...seed.lines[0], credit: "0012345678" }] };
    const alias = registryPostgres(database, aliasSeed.id, claimRegistryPortfolioAccess());
    await assert.rejects(alias.initialize(aliasSeed, actor));
    assert.equal((await db.query("SELECT count(*)::int AS n FROM fianza_claim_registry")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});

test("Prisma bridge parameterizes both query and no-returning mutations inside the provided transaction", async () => {
  const calls = [];
  const db = claimRegistryPrismaDatabase({
    $transaction: async (run, options) => {
      calls.push(options);
      return run({
        $queryRawUnsafe: async (sql, ...params) => { calls.push([sql, params]); return [{ id: 1 }]; },
        $executeRawUnsafe: async (sql, ...params) => { calls.push([sql, params]); return 1; },
      });
    },
  });
  await db.transaction(async tx => {
    assert.deepEqual(await tx.query("SELECT $1", ["value"]), { rows: [{ id: 1 }] });
    assert.deepEqual(await tx.query("INSERT INTO history VALUES ($1)", ["value'"]), { rows: [] });
    assert.deepEqual(await tx.query("UPDATE history SET value=$1 RETURNING id", ["other"]), { rows: [{ id: 1 }] });
  });
  assert.deepEqual(calls, [
    { isolationLevel: "ReadCommitted", timeout: 30_000 },
    ["SELECT $1", ["value"]], ["INSERT INTO history VALUES ($1)", ["value'"]],
    ["UPDATE history SET value=$1 RETURNING id", ["other"]],
  ]);
  const conflict = claimRegistryPrismaDatabase({
    $transaction: async () => { throw Object.assign(new Error("Raw failure"), { code: "P2010", meta: { code: "23505" } }); },
  });
  await assert.rejects(conflict.transaction(() => {}), { code: "23505" });
});

test("the release bridge is serializable and the restricted actor cannot initialize the ledger", async () => {
  const calls = [];
  const db = claimRegistryPgDatabase({ connect: async () => ({
    query: async (sql, params) => {
      calls.push([sql, params]);
      return { rows: /^SELECT u.id/.test(sql.trim()) ? [{ id: 41 }] : [] };
    }, release: discard => calls.push(["release", discard]),
  }) });
  const port = claimRegistryPortfolioAccess(undefined, { runtimeOnly: true, lockRows: false });
  await db.transaction(async tx => {
    assert.equal(await port.authorize(tx, "initialize", "usuario-41"), false);
    assert.equal(await port.authorize(tx, "import", "usuario-41"), false);
    assert.equal(await port.authorize(tx, "recordCross", "usuario-41"), false);
    assert.equal(await port.authorize(tx, "update", "usuario-41"), true);
  });
  assert.equal(calls[0][0], "BEGIN ISOLATION LEVEL SERIALIZABLE");
  assert.doesNotMatch(calls[3][0], /FOR SHARE/);
  assert.deepEqual(calls[3][1], [41]);
  assert.deepEqual(calls.slice(-2), [["COMMIT", undefined], ["release", false]]);
  await assert.rejects(db.transaction(async () => { throw new Error("Test failure"); }), /Test failure/);
  assert.deepEqual(calls.slice(-2), [["ROLLBACK", undefined], ["release", false]]);
});
