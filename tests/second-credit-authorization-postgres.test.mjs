import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID, randomInt } from "node:crypto";
import pg from "pg";
import { secondCreditAuthorizationSchemaStatements } from "../scripts/second-credit-authorization-schema.mjs";
import { store, core } from "./second-credit-authorization-fixture.mjs";

const connectionString = process.env.SECOND_CREDIT_TEST_DATABASE_URL;

test("PostgreSQL aislado: permisos, saldo, auditoría inmutable y carreras de segundo crédito", { skip: !connectionString }, async (t) => {
  const url = new URL(connectionString);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Las pruebas solamente admiten PostgreSQL local.");
  assert.match(url.pathname, /^\/second_credit_test(?:_[a-z0-9]+)?$/, "Se requiere una base aislada second_credit_test.");
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 10000, max: 8 });
  const actor = { id: randomInt(500000, 900000), nombre: "ADMIN sintético de integración" };
  const document = () => `9${String(randomInt(0, 1_000_000_000)).padStart(12, "0")}`;
  const database = (client) => ({
    $queryRawUnsafe: async (sql, ...args) => (await client.query(sql, args)).rows,
    $executeRawUnsafe: async (sql, ...args) => (await client.query(sql, args)).rowCount,
  });
  async function transaction(work) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      const result = await work(database(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  const mutation = (documentNumber, changes = {}) => core.parseSecondCreditMutation({
    documentNumber, action: "AUTHORIZE", reason: "Autorización sintética verificada por central",
    mutationId: randomUUID(), expectedVersion: 0, ...changes,
  });
  const insertCredit = async (db, doc, money = 1000) => (await db.$queryRawUnsafe(
    `INSERT INTO public."Credito" ("folio","clienteDocumento","montoCredito","cuotaInicial","estado")
     VALUES ($1,$2,$3,100,'GENERADO') RETURNING "id"`, `TEST-${randomUUID()}`, doc, money,
  ))[0].id;
  const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
  const read = database(pool);
  const legacyDocument = document();
  const legacyId = randomUUID();
  try {
    await transaction(async (db) => {
      await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext('second-credit-test-schema-setup'))");
      await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS public."Usuario" ("id" INTEGER PRIMARY KEY)');
      await db.$executeRawUnsafe('INSERT INTO public."Usuario" ("id") VALUES ($1) ON CONFLICT DO NOTHING', actor.id);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public."Credito" (
        "id" SERIAL PRIMARY KEY, "folio" TEXT NOT NULL UNIQUE, "clienteDocumento" TEXT,
        "montoCredito" FLOAT8 NOT NULL, "cuotaInicial" FLOAT8 NOT NULL, "estado" TEXT NOT NULL
      )`);
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public."CreditoAbono" (
        "id" SERIAL PRIMARY KEY, "creditoId" INTEGER NOT NULL REFERENCES public."Credito"("id"),
        "valor" FLOAT8 NOT NULL, "estado" TEXT NOT NULL
      )`);
      // Seed the old schema on a fresh test database. Repeated runs also check
      // the default for writers that do not provide a limit.
      await db.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS public."SecondCreditAuthorization" (
        "id" UUID PRIMARY KEY, "documento" VARCHAR(13) NOT NULL UNIQUE CHECK ("documento" ~ '^[1-9][0-9]{2,12}$'),
        "active" BOOLEAN NOT NULL DEFAULT false, "reason" TEXT NOT NULL CHECK (char_length(btrim("reason")) BETWEEN 5 AND 500),
        "version" INTEGER NOT NULL DEFAULT 1 CHECK ("version">0),
        "createdByUserId" INTEGER NOT NULL REFERENCES public."Usuario"("id") ON DELETE RESTRICT, "createdByName" TEXT NOT NULL,
        "updatedByUserId" INTEGER NOT NULL REFERENCES public."Usuario"("id") ON DELETE RESTRICT, "updatedByName" TEXT NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      await db.$executeRawUnsafe(`INSERT INTO public."SecondCreditAuthorization"
        ("id","documento","active","reason","version","createdByUserId","createdByName","updatedByUserId","updatedByName")
        VALUES ($1,$2,true,'Permiso anterior',3,$3,$4,$3,$4)`, legacyId, legacyDocument, actor.id, actor.nombre);
      for (let run = 0; run < 2; run++) for (const statement of secondCreditAuthorizationSchemaStatements) await db.$executeRawUnsafe(statement);
    });

    await t.test("la migración conserva la autorización de dos sin aumentar su cupo ni cambiar su versión", async () => {
      const item = (await store.getSecondCreditEligibility(read, [legacyDocument])).get(legacyDocument);
      assert.equal(item.maxActiveCredits, 2);
      assert.equal(item.authorization.id, legacyId);
      assert.equal(item.authorization.version, 3);
      assert.equal(item.authorization.maxActiveCredits, 2);
      assert.equal(item.authorization.reason, "Permiso anterior");
      for (const limit of [1, 6]) {
        await assert.rejects(pool.query(
          'UPDATE public."SecondCreditAuthorization" SET "maxActiveCredits"=$1 WHERE "id"=$2', [limit, legacyId],
        ), { code: "23514" });
      }
    });

    await t.test("el máximo de cinco es por cédula y dos ventas simultáneas solo crean un quinto crédito", async () => {
      const doc = document();
      const grant = input => transaction(db => store.mutateSecondCreditAuthorization(db, input, actor));
      const eligibility = async () => (await store.getSecondCreditEligibility(read, [doc])).get(doc);
      const createInTransaction = async db => {
        const audit = await store.assertSecondCreditEligibility(db, doc, { lock: true });
        const id = await insertCredit(db, doc);
        return { id, audit };
      };
      const create = () => transaction(createInTransaction);
      const ids = [await transaction(db => insertCredit(db, doc))];
      const original = await grant(mutation(doc));
      assert.equal(original.maxActiveCredits, 2);
      ids.push((await create()).id);
      await assert.rejects(create(), { code: "SECOND_CREDIT_LIMIT_REACHED" });

      const increase = mutation(doc, { maxActiveCredits: 5, expectedVersion: 1 });
      const expanded = await grant(increase);
      assert.equal(expanded.authorization.id, original.authorization.id);
      assert.equal(expanded.maxActiveCredits, 5);
      assert.equal(expanded.canCreate, true);
      assert.equal((await grant(increase)).idempotent, true);
      await assert.rejects(grant({ ...increase, maxActiveCredits: 4 }), { code: "MUTATION_CONFLICT" });
      const unrelated = (await store.getSecondCreditEligibility(read, [legacyDocument])).get(legacyDocument);
      assert.equal(unrelated.maxActiveCredits, 2);
      for (const ordinal of [3, 4]) {
        const { audit, id } = await create();
        assert.equal(audit.maxActiveCredits, 5);
        assert.equal(audit.version, 2);
        assert.equal(audit.activeCreditIds.length, ordinal - 1);
        assert.deepEqual([...audit.activeCreditIds], ids);
        ids.push(id);
      }
      // Both transactions must be open before either attempts the last slot.
      const ready = deferred();
      let entered = 0;
      const compete = () => transaction(async db => {
        if (++entered === 2) ready.resolve();
        await ready.promise;
        return createInTransaction(db);
      }).finally(ready.resolve);
      const competing = await Promise.allSettled([compete(), compete()]);
      const fulfilled = competing.filter(result => result.status === "fulfilled");
      assert.equal(fulfilled.length, 1);
      assert.equal(competing.find(result => result.status === "rejected").reason.code, "SECOND_CREDIT_LIMIT_REACHED");
      assert.deepEqual([...fulfilled[0].value.audit.activeCreditIds], ids);
      ids.push(fulfilled[0].value.id);
      await assert.rejects(create(), { code: "SECOND_CREDIT_LIMIT_REACHED" });
      const full = await eligibility();
      assert.equal(full.activeCredits, 5);
      assert.equal(full.canCreate, false);

      const reduced = await grant(mutation(doc, { maxActiveCredits: 3, expectedVersion: 2 }));
      assert.equal(reduced.maxActiveCredits, 3);
      assert.equal(reduced.canCreate, false);
      await assert.rejects(create(), { code: "SECOND_CREDIT_LIMIT_REACHED" });
      const revoked = await grant(mutation(doc, { action: "REVOKE", expectedVersion: 3 }));
      assert.equal(revoked.maxActiveCredits, 1);
      assert.equal(revoked.canCreate, false);
      assert.equal(revoked.authorization.active, false);
      assert.equal((await grant(increase)).maxActiveCredits, 1);
      assert.deepEqual([...(await eligibility()).activeCreditIds], ids);
      const events = await pool.query(`SELECT "action", "before", "after" FROM public."SecondCreditAuthorizationEvent"
        WHERE "authorizationId"=$1 ORDER BY ("after"->>'version')::int`, [original.authorization.id]);
      assert.deepEqual(events.rows.map(event => event.action), ["AUTHORIZE", "AUTHORIZE", "AUTHORIZE", "REVOKE"]);
      assert.deepEqual(events.rows.map(event => event.after.version), [1, 2, 3, 4]);
      assert.deepEqual(events.rows.slice(1).map(event => event.before.maxActiveCredits), [2, 5, 3]);
      assert.deepEqual(events.rows.slice(0, 3).map(event => event.after.maxActiveCredits), [2, 5, 3]);
      assert.equal(events.rows[3].after.active, false);
    });

    await t.test("los créditos existentes cuentan para el nuevo límite y solo los vigentes consumen cupo", async () => {
      const doc = document();
      const ids = [];
      for (let i = 0; i < 3; i++) ids.push(await transaction(db => insertCredit(db, doc)));
      const setLimit = (maxActiveCredits, expectedVersion) => transaction(db =>
        store.mutateSecondCreditAuthorization(db, mutation(doc, { maxActiveCredits, expectedVersion }), actor));
      const expanded = await setLimit(5, 0);
      assert.equal(expanded.activeCredits, 3);
      assert.equal(expanded.maxActiveCredits, 5);
      assert.equal(expanded.canCreate, true);
      assert.equal((await setLimit(2, 1)).canCreate, false);
      await pool.query('UPDATE public."Credito" SET "estado"=\'ANULADO\' WHERE "id"=$1', [ids[0]]);
      await assert.rejects(store.assertSecondCreditEligibility(read, doc), { code: "SECOND_CREDIT_LIMIT_REACHED" });
      await pool.query('INSERT INTO public."CreditoAbono" ("creditoId","valor","estado") VALUES ($1,1000,\'ACTIVO\')', [ids[1]]);
      const audit = await store.assertSecondCreditEligibility(read, doc);
      assert.equal(audit.maxActiveCredits, 2);
      assert.deepEqual([...audit.activeCreditIds], [ids[2]]);
    });

    await t.test("esquema no crea autorizaciones y documento normalizado identifica crédito histórico", async () => {
      const doc = document();
      await transaction((db) => insertCredit(db, `CC-${doc}`));
      const item = (await store.getSecondCreditEligibility(read, [doc])).get(doc);
      assert.equal(item.authorization, null);
      assert.equal(item.maxActiveCredits, 1);
      assert.equal(item.activeCredits, 1);
      assert.equal(item.canCreate, false);
      await assert.rejects(transaction((db) => store.assertSecondCreditEligibility(db, doc, { lock: true })), { code: "ACTIVE_CREDIT_EXISTS" });
    });

    await t.test("abonos anulados no cierran crédito; pago total sí libera la cédula sin autorización", async () => {
      const doc = document();
      const id = await transaction((db) => insertCredit(db, doc));
      await pool.query('INSERT INTO public."CreditoAbono" ("creditoId","valor","estado") VALUES ($1,1000,\'ANULADO\')', [id]);
      await assert.rejects(transaction((db) => store.assertSecondCreditEligibility(db, doc, { lock: true })), { code: "ACTIVE_CREDIT_EXISTS" });
      await pool.query('INSERT INTO public."CreditoAbono" ("creditoId","valor","estado") VALUES ($1,1000,\'ACTIVO\')', [id]);
      assert.equal(await transaction((db) => store.assertSecondCreditEligibility(db, doc, { lock: true })), null);
    });

    await t.test("alta, replay, revocación, versión y evento append-only reales", async () => {
      const doc = document();
      await transaction((db) => insertCredit(db, doc));
      const input = mutation(doc);
      const grant = await transaction((db) => store.mutateSecondCreditAuthorization(db, input, actor));
      assert.equal(grant.authorization.active, true);
      assert.equal((await transaction((db) => store.mutateSecondCreditAuthorization(db, input, actor))).idempotent, true);
      assert.equal((await store.assertSecondCreditEligibility(read, doc)).documento, doc);
      await assert.rejects(transaction((db) => store.mutateSecondCreditAuthorization(db, mutation(doc), actor)), { code: "VERSION_CONFLICT" });
      const revoke = mutation(doc, { action: "REVOKE", expectedVersion: 1 });
      await transaction((db) => store.mutateSecondCreditAuthorization(db, revoke, actor));
      await assert.rejects(store.assertSecondCreditEligibility(read, doc), { code: "ACTIVE_CREDIT_EXISTS" });
      assert.equal((await transaction((db) => store.mutateSecondCreditAuthorization(db, input, actor))).authorization.active, false);
      const rows = await pool.query('SELECT "actorUserId","before","after" FROM public."SecondCreditAuthorizationEvent" WHERE "authorizationId"=$1 ORDER BY "createdAt"', [grant.authorization.id]);
      assert.equal(rows.rowCount, 2);
      assert.equal(rows.rows[0].actorUserId, actor.id);
      assert.equal(rows.rows[0].before, null);
      assert.equal(rows.rows[1].before.version, 1);
      assert.equal(rows.rows[1].after.active, false);
      await assert.rejects(pool.query('UPDATE public."SecondCreditAuthorizationEvent" SET "reason"=\'Cambio indebido\' WHERE "authorizationId"=$1', [grant.authorization.id]), /append-only/);
      await assert.rejects(pool.query('DELETE FROM public."SecondCreditAuthorizationEvent" WHERE "authorizationId"=$1', [grant.authorization.id]), /append-only/);
    });

    await t.test("dos solicitudes simultáneas comparten lock y solo una crea el segundo", async () => {
      const doc = document();
      await transaction((db) => insertCredit(db, doc));
      await transaction((db) => store.mutateSecondCreditAuthorization(db, mutation(doc), actor));
      const locked = deferred();
      const release = deferred();
      const first = transaction(async (db) => {
        const audit = await store.assertSecondCreditEligibility(db, doc, { lock: true });
        assert.equal(audit.activeCreditIds.length, 1);
        locked.resolve();
        await release.promise;
        return insertCredit(db, doc);
      });
      await locked.promise;
      const second = transaction(async (db) => {
        await store.assertSecondCreditEligibility(db, doc, { lock: true });
        return insertCredit(db, doc);
      });
      release.resolve();
      const results = await Promise.allSettled([first, second]);
      assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
      assert.equal(results.find((result) => result.status === "rejected").reason.code, "SECOND_CREDIT_LIMIT_REACHED");
      assert.equal((await store.getSecondCreditEligibility(read, [doc])).get(doc).activeCredits, 2);
    });

    await t.test("revocación que gana el lock bloquea la venta que esperaba", async () => {
      const doc = document();
      await transaction((db) => insertCredit(db, doc));
      await transaction((db) => store.mutateSecondCreditAuthorization(db, mutation(doc), actor));
      const locked = deferred();
      const release = deferred();
      const revoke = transaction(async (db) => {
        await store.lockSecondCreditDocument(db, doc);
        locked.resolve();
        await release.promise;
        return store.mutateSecondCreditAuthorization(db, mutation(doc, { action: "REVOKE", expectedVersion: 1 }), actor);
      });
      await locked.promise;
      const creation = transaction(async (db) => {
        await store.assertSecondCreditEligibility(db, doc, { lock: true });
        return insertCredit(db, doc);
      });
      release.resolve();
      const results = await Promise.allSettled([revoke, creation]);
      assert.equal(results[0].status, "fulfilled");
      assert.equal(results[1].status, "rejected");
      assert.equal(results[1].reason.code, "ACTIVE_CREDIT_EXISTS");
      assert.equal((await store.getSecondCreditEligibility(read, [doc])).get(doc).activeCredits, 1);
    });

    await t.test("fallo al guardar auditoría revierte una autorización sin registro parcial", async () => {
      const doc = document();
      const input = mutation(doc);
      await assert.rejects(transaction((db) => store.mutateSecondCreditAuthorization({
        ...db,
        $executeRawUnsafe(sql, ...args) {
          if (sql.includes('INSERT INTO public."SecondCreditAuthorizationEvent"')) throw new Error("Fallo de auditoría sintético");
          return db.$executeRawUnsafe(sql, ...args);
        },
      }, input, actor)), /Fallo de auditoría/);
      assert.equal((await store.getSecondCreditEligibility(read, [doc])).get(doc).authorization, null);
    });
  } finally { await pool.end(); }
});
