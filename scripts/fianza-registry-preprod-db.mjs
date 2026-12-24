import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { createJiti } from "jiti";

const host = "127.0.0.1";
const bin = "C:\\Program Files\\PostgreSQL\\18\\bin";
const envNames = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE",
  "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "SYSTEMDRIVE", "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS", "HOME", "LANG", "LC_ALL"]);

function isolatedEnvironment(dir) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => envNames.has(key.toUpperCase()))),
    TEMP: dir, TMP: dir, TMPDIR: dir, NO_COLOR: "1", CHECKPOINT_DISABLE: "1",
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
  };
}

function contains(directory, destination) {
  const rel = relative(directory, destination);
  return rel.length > 0 && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../");
}

function getWorktree() {
  let current = dirname(fileURLToPath(import.meta.url));
  while (dirname(current) !== current) {
    if (current.toLowerCase().endsWith("\\.worktrees\\fianzas-sim")) return realpathSync(current);
    current = dirname(current);
  }
  throw new Error("El ensayo debe permanecer dentro del worktree de fianzas.");
}

async function freePort() {
  return new Promise((accept, reject) => {
    const probe = createServer();
    probe.on("error", reject).listen(0, host, () => {
      const { port } = probe.address();
      probe.close(error => error ? reject(error) : accept(port));
    });
  });
}

function uuidHex() {
  return randomBytes(12).toString("hex");
}

async function verifyConnection(conn, expected) {
  const info = (await conn.query(`SELECT current_setting('data_directory') AS dir,
      current_user AS actor, current_database() AS database, host(inet_server_addr()) AS host,
      inet_server_port() AS port, r.rolsuper AS privileged FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
  assert.deepEqual({ ...info, dir: realpathSync(info.dir) }, expected);
}

async function seedFixture(app, sourceRoot) {
  const jiti = createJiti(import.meta.url, { fsCache: false });
  const { hashPassword } = await jiti.import(join(sourceRoot, "lib", "password.ts"));
  const { createRegistry, applyClaimCommand } = await jiti.import(join(sourceRoot, "lib", "fianza-registry.ts"));
  const { registryPostgres } = await jiti.import(join(sourceRoot, "lib", "fianza-registry-postgres.ts"));
  const { claimRegistryPortfolioAccess } = await jiti.import(join(sourceRoot, "lib", "fianza-registry-portfolio.ts"));
  const users = Object.fromEntries(["central", "aliado", "vendedor", "inactivo", "sede_inactiva", "analista"]
    .map(usuario => [usuario, { usuario, clave: randomBytes(24).toString("hex") }]));
  await app.query(`INSERT INTO "Rol" (id,nombre,"updatedAt") VALUES
    (1,'ADMIN',now()),(2,'VENDEDOR',now()),(3,'ANALISTA_APROBACION',now());
    INSERT INTO "DataCreditoPolicyProfile" (id,name,"updatedAt")
      VALUES ('00000000-0000-4000-8000-000000000001','Perfil de ensayo',now());
    INSERT INTO "Aliado" (id,nombre,codigo,"updatedAt") VALUES
      (1,'FINSER PAY','FINSERPAY',now()),(2,'Aliado de ensayo','ALIADO-ENSAYO',now());
    INSERT INTO "Sede" (id,nombre,codigo,"aliadoId",activa,"updatedAt") VALUES
      (1,'ADMIN FINSER PAY','ADMIN-FINSERPAY',1,true,now()),
      (2,'Sede de ensayo externa','EXTERNA',2,true,now()),
      (3,'Sede de ensayo inactiva','INACTIVA',1,false,now())`);
  const actors = [
    [9, "central", 1, 1, true],
    [10, "aliado", 1, 2, true],
    [11, "vendedor", 2, 1, true],
    [12, "inactivo", 1, 1, false],
    [13, "sede_inactiva", 1, 3, true],
    [14, "analista", 3, 1, true],
  ];
  for (const [id, name, role, sede, active] of actors) {
    await app.query(`INSERT INTO "Usuario" (id,nombre,usuario,"claveHash","rolId","sedeId",activo,"updatedAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
    [id, "Usuario sintético " + name, name, hashPassword(users[name].clave), role, sede, active]);
  }
  await app.query(`INSERT INTO "Credito" (id,folio,"clienteNombre",imei,"deviceUid","montoCredito",
      "saldoBaseFinanciado","valorEquipoTotal","valorCuota","plazoMeses","frecuenciaPago",
      "fechaPrimerPago","fechaProximoPago",estado,"pazYSalvoEmitidoAt","usuarioId","sedeId","updatedAt")
    VALUES
    (21,'FC-PREPROD-21','Cliente ficticio A','PREPROD-21','PREPROD-DEVICE-21',450,450,450,150,3,'MENSUAL','2025-02-01','2025-02-01','GENERADO',null,9,1,now()),
    (22,'FC-123-TEST','Cliente ficticio B','PREPROD-22','PREPROD-DEVICE-22',700,700,700,175,4,'MENSUAL','2025-02-01','2025-02-01','GENERADO',null,9,1,now()),
    (23,'98765','Cliente ficticio C','PREPROD-23','PREPROD-DEVICE-23',400,400,400,100,4,'MENSUAL','2025-02-01','2025-02-01','PAZ_Y_SALVO','2025-12-02',9,1,now());
    INSERT INTO "CreditSadminRegistration" ("creditoId","numeroCredito","numeroCreditoConfirmado")
      VALUES (21,'0012345678',true)`);
  // Explicit IDs are part of the deterministic test fixture. Keep sequences
  // aligned so automatic fixture-only bootstrap inserts never collide.
  for (const table of ["Rol", "Aliado", "Sede", "Usuario", "Credito"]) {
    await app.query(`SELECT setval(pg_get_serial_sequence('"%%TABLE%%"','id'),max(id)) FROM "%%TABLE%%"`.replaceAll("%%TABLE%%", table));
  }

  const seed = {
    id: "PREPROD-RECLAMACIONES", source: "Lote completamente sintético", asOf: "2025-12-01T15:00:00.000Z",
    lines: [
      { row: 2, credit: "0012345678", daysOverdue: 205, overdue: 28_000, balance: 45_000 },
      { row: 3, credit: "FC-123-TEST", daysOverdue: 182, overdue: 43_000, balance: 70_000 },
      { row: 4, credit: "98765", daysOverdue: 130, overdue: 15_000, balance: 40_000 },
    ],
  };
  const archivedAt = "2025-12-02T16:00:00.000Z";
  const excluded = seed.lines[2].credit;
  const actorCentral = "usuario-9";
  const original = createRegistry(seed, "local/ensayo", archivedAt);
  const historical = applyClaimCommand(original, {
    kind: "exclude", expectedVersion: 0, creditIds: [excluded], date: "2025-12-02",
    amounts: { [excluded]: 0 }, reference: "SALDADO-PREPROD", support: "Exclusión de ensayo",
  }, "local/ensayo", archivedAt);
  const identities = { [seed.lines[0].credit]: 21, [seed.lines[1].credit]: 22, [excluded]: 23 };
  const database = {
    async transaction(work) {
      await app.query("BEGIN");
      try {
        const result = await work({ query: (sql, params = []) => app.query(sql, params) });
        await app.query("COMMIT");
        return result;
      } catch (error) {
        await app.query("ROLLBACK");
        throw error;
      }
    },
  };
  const repo = registryPostgres(database, seed.id, claimRegistryPortfolioAccess(identities));
  const state = await repo.importRegistry(historical, actorCentral, "IMPORT-PREPROD-0001");
  assert.deepEqual(state, historical);
  const cross = await repo.recordCross({
    batchId: seed.id, asOf: archivedAt,
    rows: seed.lines.map((line, index) => ({
      credit: line.credit, linked: true, number: index === 0 ? line.credit : index === 2 ? line.credit : null,
      portfolioDays: index === 2 ? 0 : line.daysOverdue, portfolioBalance: index === 2 ? 0 : line.balance,
      portfolioOverdue: index === 2 ? 0 : line.overdue, verifiedCapital: index === 2 ? 0 : null,
      informativeCapital: null, status: index === 2 ? "SALDADO" : "MORA", notes: ["Ensayo sintético"],
    })),
  }, actorCentral, "CROSS-PREPROD-0001");
  assert.deepEqual(await repo.read(actorCentral), state);
  assert.deepEqual(await repo.readCross(actorCentral), cross);
  return { batchId: seed.id, users, expected: { seed, state, cross, excluded, actorCentral, identities } };
}

/** Build a database exclusively inside a new disposable PostgreSQL 18 cluster.
 * The app role is separate from the cluster owner and cannot alter the registry
 * ledger. This does not run any migration or contact an existing database. */
export async function createPreprodDatabase({ sourceRoot, runDir }) {
  assert.equal(process.platform, "win32", "El ensayo local usa PostgreSQL de Windows.");
  const worktree = getWorktree();
  sourceRoot = realpathSync(sourceRoot);
  runDir = realpathSync(runDir);
  const tmp = realpathSync(join(worktree, "tmp"));
  assert.ok(sourceRoot === worktree || contains(worktree, sourceRoot), "Fuente fuera del worktree.");
  assert.ok(contains(tmp, runDir), "Directorio de ensayo fuera de tmp.");
  for (const file of [".env", ".env.local", ".env.production", ".env.production.local", ".env.test", ".env.test.local"]) {
    assert.ok(!existsSync(join(sourceRoot, file)), "La fuente contiene archivos de entorno no aislados.");
  }
  for (const tool of ["initdb", "pg_ctl"]) assert.ok(existsSync(join(bin, tool + ".exe")));
  assert.ok(existsSync(join(sourceRoot, "node_modules", "prisma", "build", "index.js")));
  const dir = realpathSync(mkdtempSync(join(runDir, "pg-preprod-")));
  assert.equal(dirname(dir), runDir);
  const ownerUser = "ensayo_" + uuidHex();
  const ownerPassword = randomBytes(32).toString("hex");
  const username = "ensayo_" + uuidHex();
  const password = randomBytes(32).toString("hex");
  const database = "finser_claims_preprod_" + uuidHex();
  const pgData = join(dir, "db");
  const pidFile = join(pgData, "postmaster.pid");
  const env = isolatedEnvironment(dir);
  let port;
  let owner, provision, app;
  let stopped = false;
  const runPg = (tool, args) => execFileSync(join(bin, tool + ".exe"), args, {
    cwd: dir, env, windowsHide: true, stdio: "ignore", timeout: 45_000,
  });
  function verifyCluster() {
    const lines = readFileSync(pidFile, "utf8").split(/\r?\n/);
    assert.equal(realpathSync(lines[1]), pgData);
    assert.equal(Number(lines[3]), port);
    assert.equal(lines[5], host);
  }
  const connect = async (actor, secret, databaseName, privileged) => {
    const conn = new Client({ host, port, user: actor, password: secret, database: databaseName, ssl: false,
      connectionTimeoutMillis: 4000, statement_timeout: 30_000 });
    try {
      await conn.connect();
      await verifyConnection(conn, { dir: pgData, actor, database: databaseName, host, port, privileged });
      return conn;
    } catch (error) {
      await conn.end().catch(() => {});
      throw error;
    }
  };
  const stop = async () => {
    if (stopped) return;
    for (const conn of [app, provision, owner]) await conn?.end().catch(() => {});
    if (existsSync(pidFile)) {
      verifyCluster();
      runPg("pg_ctl", ["-D", "db", "-w", "-t", "20", "-m", "fast", "stop"]);
    }
    assert.ok(!existsSync(pidFile), "El clúster temporal sigue activo.");
    assert.equal(realpathSync(dir), dir);
    assert.equal(dirname(dir), runDir);
    await rm(dir, { recursive: true, force: false, maxRetries: 6, retryDelay: 250 });
    stopped = true;
  };

  let stage = "initdb";
  try {
    const pwfile = join(dir, "init.pw");
    writeFileSync(pwfile, ownerPassword + "\n", { mode: 0o600, flag: "wx" });
    try {
      runPg("initdb", ["-D", "db", "-U", ownerUser, "--auth=scram-sha-256", "--pwfile=init.pw",
        "-E", "UTF8", "--no-locale", "--no-sync"]);
    } finally {
      unlinkSync(pwfile);
    }
    stage = "start";
    port = await freePort();
    runPg("pg_ctl", ["-D", "db", "-l", "postgres.log", "-o", `-h ${host} -p ${port}`, "-w", "-t", "20", "start"]);
    verifyCluster();
    stage = "roles";
    owner = await connect(ownerUser, ownerPassword, "postgres", true);
    // Generated role, database and password are restricted to alphanumerics.
    await owner.query(`CREATE ROLE "${username}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    await owner.query(`CREATE DATABASE "${database}"`);
    await owner.query(`REVOKE CONNECT,TEMPORARY ON DATABASE "${database}" FROM PUBLIC`);
    await owner.query(`GRANT CONNECT,TEMPORARY,CREATE ON DATABASE "${database}" TO "${username}"`);
    // The role needs the read-only data_directory setting for the isolation proof.
    await owner.query(`GRANT pg_read_all_settings TO "${username}"`);
    provision = await connect(ownerUser, ownerPassword, database, true);
    await provision.query(`GRANT USAGE,CREATE ON SCHEMA public TO "${username}"`);
    app = await connect(username, password, database, false);
    const databaseUrl = `postgresql://${username}:${password}@${host}:${port}/${database}`;
    stage = "ddl";
    const schema = join(sourceRoot, "prisma", "schema.prisma");
    const ddl = execFileSync(process.execPath, [
      join(sourceRoot, "node_modules", "prisma", "build", "index.js"),
      "migrate", "diff", "--from-empty", "--to-schema", schema, "--script",
    ], { cwd: sourceRoot, env: { ...env, DATABASE_URL: databaseUrl }, encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
      windowsHide: true, timeout: 90_000 });
    assert.match(ddl, /CREATE TABLE "Credito"/);
    assert.match(ddl, /CREATE TABLE "Usuario"/);
    await verifyConnection(app, { dir: pgData, actor: username, database, host, port, privileged: false });
    await app.query(ddl);
    await owner.query(`REVOKE CREATE ON DATABASE "${database}" FROM "${username}"`);
    await verifyConnection(provision, { dir: pgData, actor: ownerUser, database, host, port, privileged: true });
    stage = "registry";
    await provision.query(readFileSync(join(sourceRoot, "docs", "fianzas", "reclamaciones-schema.sql"), "utf8"));
    await provision.query(`ALTER TABLE fianza_claim_credit_identity
      ADD CONSTRAINT fianza_claim_credit_identity_credit_fk FOREIGN KEY (credit_id) REFERENCES "Credito"(id) ON DELETE RESTRICT`);
    await provision.query(`GRANT SELECT,INSERT ON fianza_claim_registry, fianza_claim_event,
      fianza_claim_credit_identity, fianza_claim_portfolio_cross TO "${username}";
      GRANT UPDATE(version,projection_text) ON fianza_claim_registry TO "${username}"`);
    stage = "seed";
    const fixture = await seedFixture(app, sourceRoot);
    const rights = (await app.query(`SELECT has_table_privilege(current_user,'fianza_claim_event','UPDATE') AS event_update,
      has_table_privilege(current_user,'fianza_claim_portfolio_cross','DELETE') AS cross_delete,
      has_table_privilege(current_user,'fianza_claim_credit_identity','TRUNCATE') AS identity_truncate,
      has_column_privilege(current_user,'fianza_claim_registry','version','UPDATE') AS projection_update,
      has_column_privilege(current_user,'fianza_claim_registry','origin_text','UPDATE') AS origin_update`)).rows[0];
    assert.deepEqual(rights, { event_update: false, cross_delete: false, identity_truncate: false,
      projection_update: true, origin_update: false });
    await provision.end();
    provision = undefined;
    await owner.end();
    owner = undefined;
    return { databaseUrl, username, database, host, port, ...fixture, rights,
      query: (sql, params = []) => app.query(sql, params), stop };
  } catch (error) {
    // Redact subprocess output and all credentials while still providing a safe
    // reason category to the caller. A local failure never retries elsewhere.
    const code = typeof error?.code === "string" && /^[A-Z0-9_-]{1,32}$/i.test(error.code) ? error.code : null;
    await stop();
    throw new Error("No se pudo preparar la base aislada, etapa " + stage + (code ? " (" + code + ")." : "."));
  }
}
