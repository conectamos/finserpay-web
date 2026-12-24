// Ensayo optativo y aislado para Windows con PostgreSQL 18 local.
// No acepta URL, ruta de datos ni puerto suministrados por el operador.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

assert.equal(process.platform, "win32");
for (const key of Object.keys(process.env)) if (/^PG/i.test(key)) delete process.env[key];
const { Client } = await import("pg");
const bin = "C:\\Program Files\\PostgreSQL\\18\\bin";
const host = "127.0.0.1";
const user = "ensayo_" + randomBytes(10).toString("hex");
const password = randomBytes(32).toString("hex");
const port = await new Promise((res, rej) => {
  const probe = createServer();
  probe.on("error", rej).listen(0, host, () => {
    const { port } = probe.address();
    probe.close(() => res(port));
  });
});
const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const tmp = join(root, "tmp");
const created = !existsSync(tmp);
if (created) mkdirSync(tmp);
assert.equal(realpathSync(tmp), tmp);
const dir = mkdtempSync(join(tmp, "fianzas-pg-"));
const pid = join(dir, "db", "postmaster.pid");
const clients = [];
function run(tool, args) {
  execFileSync(join(bin, tool + ".exe"), args, {
    cwd: dir, windowsHide: true, stdio: "ignore", timeout: 45_000,
    env: { ...process.env, TEMP: dir, TMP: dir },
  });
}

async function compete(version, change, detail) {
  // Ambas transacciones ya observaron la misma versión antes de intentar el débito o reintegro.
  await Promise.all(clients.map(async client => {
    await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
    const view = await client.query("SELECT version FROM fund");
    assert.equal(view.rows[0].version, version);
  }));
  const attempts = await Promise.allSettled(clients.map(async (client, index) => {
    try {
      const result = await client.query(`UPDATE fund SET balance = balance + $1, version = version + 1
        WHERE version = $2 AND balance + $1 >= 0 RETURNING version`, [change, version]);
      assert.equal(result.rowCount, 1);
      await detail(client, index);
      await client.query("COMMIT");
      return index;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }));
  const wins = attempts.filter(a => a.status === "fulfilled");
  const failures = attempts.filter(a => a.status === "rejected");
  assert.equal(wins.length, 1);
  assert.deepEqual(failures.map(a => a.reason.code), ["40001"]);
  return wins[0].value;
}

try {
  const pwfile = join(dir, "init.pw");
  writeFileSync(pwfile, password + "\n", { mode: 0o600, flag: "wx" });
  run("initdb", ["-D", "db", "-U", user, "--auth=scram-sha-256", "--pwfile=init.pw", "-E", "UTF8",
    "--no-locale", "--no-sync"]);
  rmSync(pwfile);
  run("pg_ctl", ["-D", "db", "-l", "postgres.log", "-o", `-h ${host} -p ${port}`, "-w", "-t", "20", "start"]);
  const lines = readFileSync(pid, "utf8").split(/\r?\n/);
  assert.equal(realpathSync(lines[1]), resolve(dir, "db"));
  assert.equal(Number(lines[3]), port);
  assert.equal(lines[5], host);
  for (let i = 0; i < 2; i++) {
    const client = new Client({ host, port, user, password, database: "postgres", ssl: false,
      connectionTimeoutMillis: 3000, statement_timeout: 5000 });
    await client.connect();
    clients.push(client);
    const identity = (await client.query(`SELECT current_setting('data_directory') AS dir,
      current_user AS actor, host(inet_server_addr()) AS host, inet_server_port() AS port`)).rows[0];
    assert.deepEqual({ ...identity, dir: realpathSync(identity.dir) }, { dir: join(dir, "db"), actor: user, host, port });
  }
  assert.notEqual(clients[0].processID, clients[1].processID);
  const db = clients[0];
  // Las tablas compartidas existen únicamente en este clúster desechable.
  await db.query(`
    CREATE UNLOGGED TABLE fund (balance bigint CHECK (balance >= 0), version int UNIQUE);
    INSERT INTO fund VALUES (500000000, 0);
    CREATE UNLOGGED TABLE coverage (credit int PRIMARY KEY, balance bigint CHECK (balance >= 0));
    CREATE UNLOGGED TABLE payment (receipt int PRIMARY KEY, credit int REFERENCES coverage, amount bigint CHECK (amount > 0));
    CREATE UNLOGGED TABLE release_request (credit int PRIMARY KEY REFERENCES coverage, receipt int UNIQUE REFERENCES payment);
  `);
  const batches = [[1, 2], [2, 3]];
  const winner = await compete(0, -400_000_000, (client, i) => client.query(
    "INSERT INTO coverage SELECT id, 200000000 FROM unnest($1::int[]) id", [batches[i]]));
  assert.deepEqual((await db.query("SELECT * FROM fund")).rows, [{ balance: "100000000", version: 1 }]);
  assert.deepEqual((await db.query("SELECT credit FROM coverage ORDER BY credit")).rows.map(r => r.credit), batches[winner]);
  assert.equal((await db.query("SELECT * FROM payment")).rowCount, 0);
  console.log("Lotes superpuestos comprobados. Una confirmación y una reversión 40001.");
  await compete(1, 200_000_000, async client => {
    const applied = await client.query("UPDATE coverage SET balance = 0 WHERE credit = 2 AND balance = 200000000");
    assert.equal(applied.rowCount, 1);
    await client.query("INSERT INTO payment VALUES (41, 2, 200000000)");
    await client.query("INSERT INTO release_request VALUES (2, 41)");
  });
  assert.deepEqual((await db.query("SELECT * FROM fund")).rows, [{ balance: "300000000", version: 2 }]);
  assert.deepEqual((await db.query("SELECT * FROM payment")).rows, [{ receipt: 41, credit: 2, amount: "200000000" }]);
  assert.deepEqual((await db.query("SELECT * FROM release_request")).rows, [{ credit: 2, receipt: 41 }]);
  assert.equal((await db.query("SELECT sum(balance)::int AS pending FROM coverage")).rows[0].pending, 200_000_000);
  console.log("Doble abono comprobado. Una reversión 40001, un reintegro y una solicitud de liberación.");
} finally {
  await Promise.allSettled(clients.map(c => c.end()));
  if (existsSync(pid)) run("pg_ctl", ["-D", "db", "-w", "-t", "20", "-m", "fast", "stop"]);
  assert.ok(!existsSync(pid));
  assert.equal(realpathSync(dir), dir);
  assert.equal(dirname(dir), join(root, "tmp"));
  await rm(dir, { recursive: true, maxRetries: 6, retryDelay: 250 });
  if (created) rmdirSync(tmp);
  console.log("Entorno temporal cerrado y eliminado.");
}
