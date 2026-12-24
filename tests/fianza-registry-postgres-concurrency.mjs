// Ensayo aislado en PostgreSQL 18 para Windows. Los únicos datos y tablas de
// este proceso pertenecen a un nuevo clúster temporal con credenciales efímeras.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

assert.equal(process.platform, "win32");
const bin = "C:\\Program Files\\PostgreSQL\\18\\bin";
for (const command of ["initdb", "pg_ctl"]) assert.ok(existsSync(join(bin, command + ".exe")));
for (const key of Object.keys(process.env)) if (/^PG/i.test(key)) delete process.env[key];
const { Client } = await import("pg");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registryPostgres, PostgresRegistryConflict } = await jiti.import("../lib/fianza-registry-postgres.ts");

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const tmp = join(root, "tmp");
const createdTmp = !existsSync(tmp);
if (createdTmp) mkdirSync(tmp);
assert.equal(realpathSync(tmp), tmp);
const dir = mkdtempSync(join(tmp, "reclamaciones-pg-"));
assert.equal(realpathSync(dir), dir);
assert.equal(dirname(dir), tmp);
const pgData = join(dir, "db");
const pidFile = join(pgData, "postmaster.pid");
const user = "ensayo_" + randomBytes(12).toString("hex");
const password = randomBytes(32).toString("hex");
const host = "127.0.0.1";
const clients = [];

function run(tool, args) {
  execFileSync(join(bin, tool + ".exe"), args, {
    cwd: dir, windowsHide: true, stdio: "ignore", timeout: 45_000,
    env: { ...process.env, TEMP: dir, TMP: dir },
  });
}

function barrier(participants) {
  let observed = 0;
  let resolveReady, rejectReady;
  const ready = new Promise((accept, reject) => {
    resolveReady = accept;
    rejectReady = reject;
  });
  const timeout = setTimeout(() => rejectReady(new Error("No llegaron todas las transacciones del ensayo.")), 8000);
  return async () => {
    if (++observed === participants) {
      clearTimeout(timeout);
      resolveReady();
    }
    await ready;
  };
}

function databasePort(client, isolation, before = async () => {}, injectFailure = false) {
  assert.ok(["READ COMMITTED", "SERIALIZABLE"].includes(isolation));
  return {
    async transaction(work) {
      await client.query("BEGIN ISOLATION LEVEL " + isolation);
      try {
        await before(client);
        const result = await work({
          async query(sql, params = []) {
            if (injectFailure && /^UPDATE fianza_claim_registry\b/.test(sql.trim())) {
              const event = await client.query("SELECT count(*)::int AS count FROM fianza_claim_event WHERE batch_id=$1",
                ["RACE-CLAIMS"]);
              assert.equal(event.rows[0].count, 4); // El evento ya se insertó dentro de la transacción.
              return client.query("SELECT 1 / 0"); // Fallo real del motor SQL.
            }
            return client.query(sql, params);
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    },
  };
}

const actor = "usuario-ensayo";
const first = "00000001";
const second = "00000002";
const seed = {
  id: "RACE-CLAIMS", source: "Datos ficticios", asOf: "2020-01-01",
  lines: [
    { row: 2, credit: first, daysOverdue: 150, overdue: 50_000, balance: 110_000 },
    { row: 3, credit: second, daysOverdue: 120, overdue: 50_000, balance: 100_000 },
  ],
};
const access = {
  authorize: async (_tx, _action, identity) => identity === actor,
  resolveCreditIds: async (_tx, credits) => Object.fromEntries(credits.map(credit =>
    [credit, credit === first ? 101 : credit === second ? 102 : 0])),
};

function command(kind, version, amounts, options = {}) {
  return {
    kind, expectedVersion: version, creditIds: Object.keys(amounts), amounts,
    date: "2020-01-02", reference: "REF-" + version, support: "Soporte ficticio", ...options,
  };
}
function key(name) {
  return "ENSAYO-OPERACION-" + name;
}
async function countEvents(client) {
  return (await client.query("SELECT count(*)::int AS count FROM fianza_claim_event WHERE batch_id=$1",
    [seed.id])).rows[0].count;
}
async function snapshot(reader) {
  const row = (await reader.query(`SELECT version, origin_text, projection_text, load_actor, load_operation
    FROM fianza_claim_registry WHERE batch_id=$1`, [seed.id])).rows[0];
  const events = (await reader.query(`SELECT version,operation_id,event_text
    FROM fianza_claim_event WHERE batch_id=$1 ORDER BY version`, [seed.id])).rows;
  const bindings = (await reader.query(`SELECT folio,credit_id
    FROM fianza_claim_credit_identity WHERE batch_id=$1 ORDER BY folio`, [seed.id])).rows;
  return { row, events, bindings };
}

try {
  const passwordFile = join(dir, "init.pw");
  writeFileSync(passwordFile, password + "\n", { mode: 0o600, flag: "wx" });
  run("initdb", ["-D", "db", "-U", user, "--auth=scram-sha-256", "--pwfile=init.pw", "-E", "UTF8", "--no-locale", "--no-sync"]);
  unlinkSync(passwordFile);
  const port = await new Promise((accept, reject) => {
    const probe = createServer();
    probe.on("error", reject).listen(0, host, () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : accept(port));
    });
  });
  run("pg_ctl", ["-D", "db", "-l", "postgres.log", "-o", `-h ${host} -p ${port}`, "-w", "-t", "20", "start"]);
  const lines = readFileSync(pidFile, "utf8").split(/\r?\n/);
  assert.equal(realpathSync(lines[1]), pgData);
  assert.equal(Number(lines[3]), port);
  assert.equal(lines[5], host);

  for (let i = 0; i < 2; i++) {
    const client = new Client({ host, port, user, password, database: "postgres", ssl: false,
      connectionTimeoutMillis: 3000, statement_timeout: 10_000 });
    clients.push(client);
    await client.connect();
    const identity = (await client.query(`SELECT current_setting('data_directory') AS dir,
      current_user AS actor, current_database() AS database, host(inet_server_addr()) AS host,
      inet_server_port() AS port`)).rows[0];
    assert.deepEqual({ ...identity, dir: realpathSync(identity.dir) },
      { dir: pgData, actor: user, database: "postgres", host, port });
  }
  assert.notEqual(clients[0].processID, clients[1].processID);
  const [a, b] = clients;
  // El borrador existe únicamente dentro del clúster recién verificado.
  await a.query(readFileSync(new URL("../docs/fianzas/reclamaciones-schema.sql", import.meta.url), "utf8"));
  const reader = registryPostgres(databasePort(b, "READ COMMITTED"), seed.id, access);
  const writer = registryPostgres(databasePort(a, "READ COMMITTED"), seed.id, access);
  const state0 = await writer.initialize(seed, actor, key("INITIAL"));
  assert.equal(state0.version, 0);
  assert.deepEqual(await reader.read(actor), state0);

  async function concurrentPair(version, proposals) {
    const bothRead = barrier(clients.length);
    const stores = clients.map(client => registryPostgres(databasePort(client, "READ COMMITTED", async conn => {
      const result = await conn.query("SELECT version FROM fianza_claim_registry WHERE batch_id=$1", [seed.id]);
      assert.equal(result.rows[0].version, version);
      await bothRead();
    }), seed.id, access));
    return Promise.allSettled(stores.map((store, index) => store.update(proposals[index].cmd, actor, proposals[index].id)));
  }

  const proposed = [
    { cmd: command("file", 0, { [first]: 10_000 }), id: key("RACE-A") },
    { cmd: command("exclude", 0, { [second]: 0 }, { support: "Exclusión ficticia" }), id: key("RACE-B") },
  ];
  const outcomes = await concurrentPair(0, proposed);
  const winners = outcomes.map((result, index) => ({ result, index })).filter(item => item.result.status === "fulfilled");
  const failed = outcomes.filter(result => result.status === "rejected");
  assert.equal(winners.length, 1);
  assert.equal(failed.length, 1);
  assert.ok(failed[0].reason instanceof PostgresRegistryConflict);
  const winning = proposed[winners[0].index];
  const loser = proposed[1 - winners[0].index];
  const afterRace = await reader.read(actor);
  const afterRaceRows = await snapshot(b);
  assert.equal(afterRace.version, 1);
  assert.equal(afterRaceRows.events.length, 2);
  assert.equal(afterRaceRows.events[1].operation_id, winning.id);
  assert.deepEqual(afterRace, winners[0].result.value);

  const sameReplay = await writer.update(winning.cmd, actor, winning.id);
  assert.deepEqual(sameReplay, afterRace);
  assert.deepEqual(await snapshot(b), afterRaceRows);
  await assert.rejects(writer.update({ ...winning.cmd, support: "Otro folio" }, actor, winning.id), PostgresRegistryConflict);
  assert.deepEqual(await snapshot(b), afterRaceRows);

  const bothApplied = await reader.update({ ...loser.cmd, expectedVersion: afterRace.version }, actor, loser.id);
  assert.equal(bothApplied.version, 2);
  assert.deepEqual(bothApplied.batch.lines.map(row => row.status), ["RADICADO", "EXCLUIDO"]);
  assert.equal(await countEvents(b), 3);
  console.log("Concurrencia entre conexiones: confirmación única, conflicto y reintento idempotente comprobados.");

  const toDecide = command("decide", 2, { [first]: 6000 });
  const beforeRollback = await snapshot(b);
  const failingWriter = registryPostgres(databasePort(a, "READ COMMITTED", async () => {}, true), seed.id, access);
  await assert.rejects(failingWriter.update(toDecide, actor, key("FAIL-ATOMIC")), { code: "22012" });
  assert.deepEqual(await snapshot(b), beforeRollback);
  assert.deepEqual(await reader.read(actor), bothApplied);
  const recognized = await writer.update(toDecide, actor, key("FAIL-ATOMIC"));
  assert.equal(recognized.version, 3);
  assert.equal(recognized.batch.lines[0].status, "RECONOCIDO");
  assert.equal(await countEvents(b), 4);
  console.log("Fallo SQL después del evento: proyección, historial y clave revertidos.");

  const payment = { cmd: command("payment", 3, { [first]: 4000 }), id: key("SAME-PAYMENT") };
  const duplicate = await concurrentPair(3, [payment, payment]);
  for (const result of duplicate) assert.equal(result.status, "fulfilled");
  assert.deepEqual(duplicate[0].value, duplicate[1].value);
  const final = await reader.read(actor);
  assert.equal(final.version, 4);
  assert.equal(await countEvents(b), 5);
  assert.equal(final.batch.lines[0].status, "PAGO_PARCIAL");
  assert.equal(final.batch.lines[0].payment.amount, 4000);
  assert.deepEqual(final.batch.lines.map(({ balance, overdue }) => [balance, overdue]),
    state0.batch.lines.map(({ balance, overdue }) => [balance, overdue]));
  assert.deepEqual(final.batch.lines.map(row => row.credit), seed.lines.map(row => row.credit));
  assert.deepEqual(await a.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`)
    .then(result => result.rows.map(row => row.tablename)),
    ["fianza_claim_credit_identity", "fianza_claim_event", "fianza_claim_portfolio_cross", "fianza_claim_registry"]);
  assert.equal((await b.query("SELECT count(*)::int AS count FROM fianza_claim_portfolio_cross")).rows[0].count, 0);
  console.log("Registro duplicado simultáneo: un solo evento administrativo, importes de cartera intactos.");
} finally {
  await Promise.allSettled(clients.map(client => client.end()));
  if (existsSync(pidFile)) {
    // Si arranque fallara, solo se detiene el directorio del clúster creado arriba.
    const lines = readFileSync(pidFile, "utf8").split(/\r?\n/);
    assert.equal(realpathSync(lines[1]), pgData);
    run("pg_ctl", ["-D", "db", "-w", "-t", "20", "-m", "fast", "stop"]);
  }
  assert.ok(!existsSync(pidFile));
  assert.equal(realpathSync(dir), dir);
  assert.equal(dirname(dir), join(root, "tmp"));
  await rm(dir, { recursive: true, maxRetries: 6, retryDelay: 250 });
  console.log("Clúster temporal cerrado y eliminado.");
}

