import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "pg";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { installImport } from "../scripts/fianza-registry-install-import.mjs";
import { createRegistry, applyClaimCommand } from "../lib/fianza-registry.ts";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { validateHistoricalClaimPackage } = await jiti.import("../lib/fianza-registry-historical-import.ts");
const { claimRegistryPortfolioAccess } = await jiti.import("../lib/fianza-registry-portfolio.ts");
const { registryPostgres } = await jiti.import("../lib/fianza-registry-postgres.ts");
const date = "2020-01-02";
const seed = { id: "AFIANZAMOS-SYNTHETIC", source: "Prueba", asOf: "2020-01-01",
  lines: Array.from({ length: 44 }, (_, i) => ({ row: i + 2,
    credit: i < 2 ? `FC-SYNTHETIC-${i + 1}` : String(i + 1).padStart(6, "0"),
    daysOverdue: 80, balance: 15000, overdue: 9000 })) };
const excluded = seed.lines.at(-1).credit;
const initial = createRegistry(seed, "Carga de prueba", date + "T08:00:00.000Z");
const registry = applyClaimCommand(initial, { kind: "exclude", expectedVersion: 0, creditIds: [excluded], amounts: { [excluded]: 0 },
  reference: "CARTERA-SYNTHETIC-ID144", date, support: "Saldado en corte ficticio" }, "Operador local", date + "T10:00:00.000Z");
const cross = { batchId: seed.id, asOf: date + "T09:00:00.000Z", rows: seed.lines.map((line, i) => ({
  credit: line.credit, linked: true, number: i < 2 ? null : String(i + 1), portfolioDays: i === 43 ? 0 : 100,
  portfolioBalance: i === 43 ? 0 : 20000, portfolioOverdue: i === 43 ? 0 : 10000,
  verifiedCapital: i === 43 ? 0 : i < 27 ? 12000 : null, informativeCapital: i === 43 ? 0 : 12000,
  status: "Prueba", notes: [],
})) };
const selection = { batchId: seed.id, asOf: date + "T11:00:00.000Z", rollback: "ROLLBACK", selected: seed.lines.slice(0,40).map(line => line.credit),
  rows: seed.lines.slice(0,43).map((line, i) => ({ credit: line.credit, creditId: i + 101, row: line.row, number: cross.rows[i].number,
    portfolioDays: cross.rows[i].portfolioDays, portfolioBalance: cross.rows[i].portfolioBalance, portfolioOverdue: cross.rows[i].portfolioOverdue })) };
const bundle = { validated: validateHistoricalClaimPackage({ seed, registry, cross, selection }),
  sha256: {}, importOperation: "import-synthetic-0001", crossOperation: "cross-synthetic-00001" };
let db;
let settings;
let nativeConnection;

async function nativeTestDatabase() {
  const bin = "C:\\Program Files\\PostgreSQL\\18\\bin";
  const temp = fileURLToPath(new URL("../tmp/", import.meta.url));
  await mkdir(temp,{ recursive: true });
  const directory = await mkdtemp(join(temp,"fianza-import-native-"));
  const root = await realpath(temp);
  assert.equal(dirname(await realpath(directory)),root);
  const data = join(directory,"pgdata");
  const passwordFile = join(directory,"password.txt");
  const password = randomBytes(32).toString("hex");
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => ["PATH","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","USERPROFILE","LOCALAPPDATA","APPDATA","PROGRAMFILES","PROGRAMFILES(X86)","TEMP","TMP"].includes(key.toUpperCase())));
  const run = (name,args) => execFileSync(join(bin,name),args,{ cwd:directory, env:environment, stdio:"ignore", windowsHide:true, timeout:45_000 });
  const port = await new Promise((resolve,reject) => {
    const server = createServer();
    server.on("error",reject); server.listen(0,"127.0.0.1",() => { const candidate=server.address().port; server.close(error=>error?reject(error):resolve(candidate)); });
  });
  let started=false;
  let conn;
  async function close() {
    if (conn) await conn.end();
    const pidFile=join(data,"postmaster.pid");
    if (started || existsSync(pidFile)) {
      if (existsSync(pidFile)) {
        const lines=readFileSync(pidFile,"utf8").split(/\r?\n/);
        assert.equal(await realpath(lines[1]),await realpath(data));
        assert.equal(Number(lines[3]),port);
        assert.equal(lines[5],"127.0.0.1");
      }
      run("pg_ctl.exe",["-D",data,"-m","fast","-w","-t","20","stop"]);
    }
    assert.equal(dirname(await realpath(directory)),root);
    await rm(directory,{ recursive:true, force:true, maxRetries:6, retryDelay:250 });
  }
  try {
    await writeFile(passwordFile,password+"\n",{mode:0o600});
    run("initdb.exe",["-D",data,"-U","postgres","-A","scram-sha-256","--pwfile",passwordFile,"--no-locale","-E","UTF8"]);
    await unlink(passwordFile);
    run("pg_ctl.exe",["-D",data,"-l",join(directory,"postgres.log"),"-o",`-h 127.0.0.1 -p ${port}`,"-w","-t","20","start"]);
    started=true;
    nativeConnection = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
    conn = new Client({connectionString:nativeConnection}); await conn.connect();
    const { rows:[identity] } = await conn.query("SELECT current_database() AS db,host(inet_server_addr()) AS host,inet_server_port() AS port,current_setting('data_directory') AS dir");
    assert.deepEqual({ ...identity, dir:await realpath(identity.dir) },{ db:"postgres",host:"127.0.0.1",port,dir:await realpath(data) });
    const api = { exec:sql=>conn.query(sql), query:(sql,args)=>conn.query(sql,args) };
    return { ...api, close, transaction:async work=>{
      await conn.query("BEGIN");
      try { const result=await work(api); await conn.query("COMMIT"); return result; }
      catch(error) { await conn.query("ROLLBACK"); throw error; }
    } };
  } catch(error) { await close(); throw error; }
}
before(async () => {
  db = process.env.FINSER_CLAIMS_NATIVE_TEST === "1" ? await nativeTestDatabase() : await PGlite.create("memory://");
  const { rows: [identity] } = await db.query("SELECT current_user AS owner, current_database() AS database");
  settings = { ...identity, actor: "usuario-9", runtime: "finser_claims_runtime", password: "synthetic-not-a-real-password-123456789" };
  await db.exec(`CREATE TABLE "Rol" (id integer PRIMARY KEY,nombre text);
    CREATE TABLE "Aliado" (id integer PRIMARY KEY,codigo text,activo boolean);
    CREATE TABLE "Sede" (id integer PRIMARY KEY,"aliadoId" integer,activa boolean);
    CREATE TABLE "Usuario" (id integer PRIMARY KEY,"rolId" integer,"sedeId" integer,activo boolean,clave text);
    CREATE TABLE "Credito" (id integer PRIMARY KEY,folio text,estado text,"montoCredito" double precision,
      "valorCuota" double precision,"plazoMeses" integer,"frecuenciaPago" text,"planCapitalVigente" jsonb,
      "fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp);
    CREATE TABLE "CreditSadminRegistration" ("creditoId" integer PRIMARY KEY,"numeroCredito" text,"numeroCreditoConfirmado" boolean);
    CREATE TABLE "CreditoAbono" (id integer PRIMARY KEY,"creditoId" integer,valor double precision,"fechaAbono" timestamp,estado text);
    CREATE TABLE "CajaMovimiento" (id integer PRIMARY KEY,valor double precision);
    INSERT INTO "Rol" VALUES (1,'ADMIN'); INSERT INTO "Aliado" VALUES(1,'FINSERPAY',true);
    INSERT INTO "Sede" VALUES(1,1,true); INSERT INTO "Usuario" VALUES(9,1,1,true,'private');`);
  for (const [index,line] of seed.lines.entries()) {
    const id = index + 101;
    await db.query(`INSERT INTO "Credito" VALUES ($1,$2,$3,200,100,2,'MENSUAL',NULL,'2020-01-01','2020-01-01',$4)`,
      [id, index < 2 ? line.credit : "FC-UNIQUE-" + id, index === 43 ? "PAZ_Y_SALVO" : "GENERADO", index === 43 ? "2020-01-02" : null]);
    if (index >= 2) await db.query('INSERT INTO "CreditSadminRegistration" VALUES ($1,$2,true)', [id, String(index+1)]);
  }
});
after(async () => { await db?.close(); });

async function perform(apply, options = settings) {
  return db.transaction(async tx => {
    await tx.exec(apply ? "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE" : "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const port = { query: (sql, args) => args ? tx.query(sql,args) : sql.includes(";") ? tx.exec(sql).then(() => ({ rows: [] })) : tx.query(sql) };
    return installImport(port, bundle, options, apply);
  });
}

test("check is read-only; apply creates the targeted tables, verifies permissions and imports the 44-line history once", async () => {
  const before = await db.query('SELECT * FROM "Credito" ORDER BY id');
  assert.equal((await perform(false)).verifiedIdentities,44);
  assert.equal((await db.query("SELECT to_regclass('public.fianza_claim_registry') AS object")).rows[0].object,null);
  await assert.rejects(perform(true,{ ...settings, actor:"usuario-99" }),/administrador central/);
  assert.equal((await db.query("SELECT to_regclass('public.fianza_claim_registry') AS object")).rows[0].object,null);
  const result = await perform(true);
  assert.equal(result.currentPending,43); assert.equal(result.currentExcluded,1); assert.equal(result.persistedVersion,1);
  const repeat = await perform(true);
  assert.equal(repeat.alreadyInstalled,true); assert.equal(repeat.currentPending,43);
  const counts = await db.query(`SELECT (SELECT count(*)::int FROM fianza_claim_event) AS events,
    (SELECT count(*)::int FROM fianza_claim_credit_identity) AS identities, (SELECT count(*)::int FROM fianza_claim_portfolio_cross) AS crosses`);
  assert.deepEqual(counts.rows,[{ events:2, identities:44, crosses:1 }]);
  assert.deepEqual((await db.query('SELECT * FROM "Credito" ORDER BY id')).rows,before.rows);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM "CreditoAbono"')).rows[0].count,0);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM "CajaMovimiento"')).rows[0].count,0);
  if (nativeConnection) {
    const connection = new URL(nativeConnection); connection.username=settings.runtime; connection.password=settings.password;
    const runtime = new Client({connectionString:connection.href});
    await runtime.connect();
    try {
      assert.equal((await runtime.query("SELECT current_user AS principal")).rows[0].principal,settings.runtime);
      assert.equal((await runtime.query("SELECT version FROM fianza_claim_registry")).rows[0].version,1);
    } finally { await runtime.end(); }
    const { verifyClaimsRelease } = await import("../scripts/verify-fianza-registry-release.mjs");
    await verifyClaimsRelease({ NODE_ENV:"production", FINSER_CLAIMS_ADMIN_RELEASE:"1", FINSER_CLAIMS_ADMIN_BATCH_ID:seed.id,
      FINSER_CLAIMS_ADMIN_ORIGIN:"https://example.test", DATABASE_URL:nativeConnection, FINSER_CLAIMS_DATABASE_URL:connection.href });
  }
  await db.exec("SET ROLE finser_claims_runtime");
  try {
    assert.equal((await db.query("SELECT version FROM fianza_claim_registry")).rows[0].version,1);
    await assert.rejects(db.query('SELECT clave FROM "Usuario"'));
    await assert.rejects(db.query('UPDATE "Credito" SET estado=\'ANULADO\' WHERE id=101'));
    await assert.rejects(db.query("DELETE FROM fianza_claim_event"));
    const repository = registryPostgres({ transaction: fn => db.transaction(async tx => {
      await tx.exec("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
      return fn(tx);
    }) }, seed.id, claimRegistryPortfolioAccess(undefined,{ lockRows:false, runtimeOnly:true }));
    assert.equal((await repository.read(settings.actor)).version,1);
    const filed = await repository.update({ kind:"file", expectedVersion:1, creditIds:[seed.lines[0].credit],
      amounts:{ [seed.lines[0].credit]:1000 }, reference:"R-SYNTHETIC", date, support:"Soporte ficticio" }, settings.actor, "runtime-file-00001");
    assert.equal(filed.version,2);
    assert.equal(filed.batch.lines[0].status,"RADICADO");
    await assert.rejects(repository.recordCross(cross, settings.actor, "runtime-cross-00001"));
  } finally { await db.exec("RESET ROLE"); }
  assert.equal((await perform(true)).persistedVersion,2);
});
