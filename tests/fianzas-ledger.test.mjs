import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { simulateFianza, simulateFianzaRecovery, startFianzaScenario } from "../lib/fianzas-simulation.ts";

// Ensayo aislado de las restricciones propuestas en docs/fianzas/PERSISTENCIA.md.
// PGlite tiene una sesión. Dos propuestas parten de la misma versión y se
// confirman en serie para probar conflictos optimistas sin simular dos conexiones.
const at = "2026-12-01T12:00:00.000Z";
const cut = {
  asOf: at, realCollections: 20_000_000_000, paidCapital: 8_000_000_000, estimatedPaidCapital: 0,
  documentedSurety: 8_000_000_001, estimatedSurety: 0, unclassifiedCollections: 0,
  fundReview: { paymentHold: 0, paymentCredits: 0, allyHold: 0, allyCredits: 0 },
  credits: [2_000_000_001, 3_000_000_000, 3_000_000_000].map((capital, index) => ({
    id: index + 1, clientKey: index + 1, number: "TEST-" + index, daysOverdue: 45,
    components: { capital, interest: 200, surety: 750, insurance: 50, other: 0 },
    balance: capital + 1000, reportedCapital: capital, overdue: 1000, openWarranty: false,
    reasons: [], source: "Documentado",
  })),
};
const initial = startFianzaScenario(cut);
function operation(state, key) {
  return { actorId: 9, at, operationId: "ensayo-contable-" + key, expectedVersion: state.history.length,
    asOf: at, verifiedAt: at };
}
const cover = (state, ids, key) => simulateFianza(cut, state, ids, "Prueba de cobertura", operation(state, key));
const pay = (state, amount, key, receipt, id = 1) =>
  simulateFianzaRecovery(cut, state, id, amount, { ...operation(state, key), verifiedAt: null }, receipt);

let db;
before(async () => {
  db = await PGlite.create("memory://");
  await db.exec(`
    CREATE TEMP TABLE fund (
      singleton boolean PRIMARY KEY CHECK (singleton), balance bigint NOT NULL CHECK (balance >= 0),
      version int NOT NULL, certified boolean NOT NULL
    );
    CREATE TEMP TABLE permit (actor int PRIMARY KEY, active boolean NOT NULL);
    CREATE TEMP TABLE movement (
      id text PRIMARY KEY, version int UNIQUE NOT NULL, payload jsonb NOT NULL,
      previous bigint NOT NULL, delta bigint NOT NULL, result bigint NOT NULL,
      CHECK (result = previous + delta AND result >= 0),
      CHECK (CASE payload->>'kind' WHEN 'coverage' THEN delta < 0 ELSE delta > 0 END)
    );
    CREATE TEMP TABLE coverage (
      credit int PRIMARY KEY, entry text NOT NULL REFERENCES movement, capital bigint NOT NULL CHECK (capital > 0)
    );
    CREATE TEMP TABLE recovery (
      credit int PRIMARY KEY REFERENCES coverage, balance bigint NOT NULL CHECK (balance >= 0), version int NOT NULL,
      status text GENERATED ALWAYS AS (CASE WHEN balance = 0 THEN 'RECUPERADO_FIANZA' ELSE 'MORA_FIANZA' END) STORED
    );
    CREATE TEMP TABLE receipt (
      id int PRIMARY KEY, code text UNIQUE NOT NULL, credit int NOT NULL, amount bigint NOT NULL CHECK (amount > 0),
      UNIQUE (id, credit, amount)
    );
    CREATE TEMP TABLE reimbursement (
      entry text PRIMARY KEY REFERENCES movement, receipt int UNIQUE NOT NULL, credit int NOT NULL REFERENCES recovery,
      amount bigint NOT NULL, version int NOT NULL, UNIQUE (credit, version), UNIQUE (entry, credit),
      FOREIGN KEY (receipt, credit, amount) REFERENCES receipt (id, credit, amount)
    );
    CREATE TEMP TABLE release_request (
      credit int PRIMARY KEY REFERENCES recovery, entry text UNIQUE NOT NULL,
      FOREIGN KEY (entry, credit) REFERENCES reimbursement (entry, credit)
    );
    INSERT INTO receipt VALUES (41, 'TEST-41', 1, 1), (42, 'TEST-42', 1, 2000000000),
      (43, 'TEST-43', 2, 1), (44, 'TEST-44', 1, 1);
  `);
});
after(async () => db?.close());
beforeEach(async () => {
  await db.exec(`
    TRUNCATE fund, permit, movement, coverage, recovery, reimbursement, release_request;
    INSERT INTO permit VALUES (9, true);
  `);
  await db.query("INSERT INTO fund VALUES (true, $1, 0, true)", [initial.fund]);
});

// El motor genera la propuesta. El ensayo vuelve a contrastarla dentro de la
// transacción y usa los recibos ficticios únicamente para los reintegros.
function record(state) {
  const event = state.history.at(-1);
  const { actorId, expectedVersion, operationId, before, after } = event;
  const payload = JSON.stringify(event);
  return db.transaction(async tx => {
    await tx.exec("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
    const [fund] = (await tx.query("SELECT certified FROM fund FOR UPDATE")).rows;
    const [permit] = (await tx.query("SELECT active FROM permit WHERE actor = $1 FOR UPDATE", [actorId])).rows;
    if (!permit?.active) throw new Error("Permiso revocado");
    // La hora de un reintento puede cambiar. El asiento original se conserva completo.
    const [prior] = (await tx.query(`SELECT (payload - 'at' - 'verifiedAt') =
      ($2::jsonb - 'at' - 'verifiedAt') AS same, result FROM movement WHERE id = $1`,
      [operationId, payload])).rows;
    if (prior) {
      if (!prior.same) throw new Error("Clave reutilizada");
      return prior.result;
    }
    if (event.kind === "coverage" && !fund.certified) throw new Error("Fondo suspendido");
    const delta = event.kind === "coverage" ? -event.total.capital : event.payment;
    const [updated] = (await tx.query(`UPDATE fund SET balance = balance + $1, version = version + 1
      WHERE version = $2 AND balance + $1 >= 0 AND balance = $3 RETURNING balance, version`,
    [delta, expectedVersion, before.fund])).rows;
    if (!updated) throw new Error("Versión o saldo insuficiente");
    assert.equal(updated.balance, after.fund);
    await tx.query("INSERT INTO movement VALUES ($1, $2, $3, $4, $5, $6)",
      [operationId, updated.version, payload, before.fund, delta, after.fund]);
    if (event.kind === "coverage") {
      let total = 0;
      for (const id of event.ids) {
        const { capital } = cut.credits.find(c => c.id === id).components;
        await tx.query("INSERT INTO coverage VALUES ($1, $2, $3)", [id, operationId, capital]);
        await tx.query("INSERT INTO recovery (credit, balance, version) VALUES ($1, $2, 0)", [id, capital]);
        total += capital;
      }
      assert.equal(total, -delta);
    } else {
      const [row] = (await tx.query(`UPDATE recovery SET balance = balance - $1, version = version + 1
        WHERE credit = $2 AND balance = $3 AND balance >= $1 RETURNING version, balance`,
      [delta, event.id, event.previousPending])).rows;
      assert.equal(row?.balance, event.pending);
      await tx.query("INSERT INTO reimbursement VALUES ($1, (SELECT id FROM receipt WHERE code = $2), $3, $4, $5)",
        [operationId, event.receipt, event.id, delta, row.version]);
      if (row.balance === 0) await tx.query("INSERT INTO release_request VALUES ($1, $2)", [event.id, operationId]);
    }
    return updated.balance;
  });
}

async function snapshot() {
  const tables = ["fund", "movement", "coverage", "recovery", "receipt", "reimbursement", "release_request"];
  const rows = await db.exec(tables.map(table => `SELECT * FROM ${table} ORDER BY 1`).join(";"));
  return Object.fromEntries(tables.map((name, i) => [name, rows[i].rows]));
}

test("dos lotes con la misma versión compiten por el saldo y solo el primero deja asiento", async () => {
  const winner = cover(initial, [2, 1], "A");
  const stale = cover(initial, [2, 3], "B");
  await record(winner);
  const saved = await snapshot();
  assert.deepEqual(saved.fund, [{ singleton: true, balance: winner.fund, version: 1, certified: true }]);
  assert.deepEqual(saved.movement.map(row => row.payload), winner.history);
  assert.deepEqual(saved.coverage.map(row => row.credit), [1, 2]);
  assert.deepEqual(saved.reimbursement, []);
  await assert.rejects(record(stale), /Versión/);
  const retry = simulateFianza(cut, initial, [1, 2], "Prueba de cobertura", {
    ...operation(initial, "A"), at: "2026-12-01T12:01:00.000Z",
  });
  assert.equal(await record(retry), winner.fund);
  await assert.rejects(record(cover(initial, [3], "A")), /Clave reutilizada/);
  assert.deepEqual(await snapshot(), saved);
});

test("una segunda cobertura en mitad de un lote revierte el asiento, el primer crédito y el saldo", async () => {
  await record(cover(initial, [2], "A"));
  const saved = await snapshot();
  // Mismo saldo y versión, distinta composición. El crédito 2 ya tiene cobertura.
  const other = cover(initial, [3], "B");
  await assert.rejects(record(cover(other, [1, 2], "C")), { code: "23505", constraint: "coverage_pkey" });
  assert.deepEqual(await snapshot(), saved);
});

test("un centavo de faltante, la revocación o la suspensión impiden el débito completo", async () => {
  const full = cover(initial, [1, 2, 3], "A");
  await db.exec("UPDATE fund SET balance = balance - 1");
  const short = await snapshot();
  await assert.rejects(record(full), /saldo insuficiente/);
  assert.deepEqual(await snapshot(), short);
  await db.exec("UPDATE fund SET balance = balance + 1; UPDATE permit SET active = false");
  await assert.rejects(record(full), /Permiso revocado/);
  await db.exec("UPDATE permit SET active = true; UPDATE fund SET certified = false");
  await assert.rejects(record(full), /Fondo suspendido/);
  await db.exec("UPDATE fund SET certified = true");
  assert.equal(await record(full), 0);
});

test("el reintegro exige un recibo único del crédito, conserva el capital y solicita una sola liberación", async () => {
  const covered = cover(initial, [1], "A");
  const partial = pay(covered, 1, "B", "TEST-41");
  const closed = pay(partial, 2_000_000_000, "C", "TEST-42");
  await record(covered);
  await db.exec("UPDATE fund SET certified = false");
  const before = await snapshot();
  await assert.rejects(record(pay(covered, 1, "B", "TEST-43")), { code: "23503" });
  await assert.rejects(record(pay(covered, 1, "B", "TEST-42")), { code: "23503" });
  await assert.rejects(record(pay(covered, 1, "B", "TEST-99")), { code: "23502" });
  assert.deepEqual(await snapshot(), before);
  await record(partial);
  const saved = await snapshot();
  assert.equal(saved.recovery[0].status, "MORA_FIANZA");
  assert.deepEqual(saved.release_request, []);
  assert.throws(() => pay(partial, 1, "D", "TEST-41"), /recibo/);
  const other = pay(covered, 1, "B", "TEST-44");
  await assert.rejects(record(other), /Clave reutilizada/);
  await assert.rejects(record(pay(other, 1, "D", "TEST-41")), { code: "23505", constraint: "reimbursement_receipt_key" });
  assert.deepEqual(await snapshot(), saved);
  assert.equal(await record(closed), initial.fund);
  const final = await snapshot();
  assert.deepEqual(final.recovery, [{ credit: 1, balance: 0, version: 2, status: "RECUPERADO_FIANZA" }]);
  assert.deepEqual(final.release_request, [{ credit: 1, entry: closed.history.at(-1).operationId }]);
  assert.deepEqual(final.receipt, before.receipt);
  assert.equal(final.reimbursement.length, 2);
  assert.equal(final.movement.length, 3);
  const totals = closed.history.at(-1).after;
  assert.equal(totals.projectedCapital, covered.history[0].after.projectedCapital);
  assert.equal(totals.projectedCollections, cut.realCollections + 2_000_000_001);
  assert.equal(await record(closed), initial.fund);
  assert.equal(await record(partial), partial.fund);
  assert.deepEqual(await snapshot(), final);
  // Una propuesta con saldo y versión vigentes no reabre un crédito ya recuperado.
  await db.exec("UPDATE fund SET certified = true");
  const resumed = await snapshot();
  const branch = pay(cover(initial, [2], "E"), 1, "F", "TEST-43", 2);
  const recovered = pay(branch, 2_999_999_999, "G", "TEST-45", 2);
  await assert.rejects(record(cover(recovered, [1], "H")), { code: "23505", constraint: "coverage_pkey" });
  assert.deepEqual(await snapshot(), resumed);
});
