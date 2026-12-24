import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import test from "node:test";
import { createRequire, stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import { Pool, Client } from "pg";
import ts from "typescript";
import { syncDataCreditoBranchDailyQuotaUsage } from "../lib/datacredito/branch-quota.ts";
import { ensureDataCreditoPercentageAuthorizationSchema } from "../scripts/ensure-datacredito-percentage-authorization-schema.mjs";

const load = createJiti(import.meta.url, { fsCache: false });
const { readPercentageIntake, capturePercentageSettings, assignPercentageSlot, linkPercentageAttempt, findPercentageRejection,
  findPercentageAuthorization, bindPercentageAuthorization } =
  load("../lib/datacredito/percentage-control-storage.ts");
const { getSettings, changeSettings, percentageReport } = load("../lib/datacredito/percentage-control-report.ts");
const read = file => readFile(new URL("../" + file, import.meta.url), "utf8");
const source = await read("lib/datacredito/storage.ts");
const setup = await read("scripts/setup-datacredito.sql");
const migration = setup.slice(setup.indexOf("-- BEGIN PERCENTAGE CONTROL"), setup.indexOf("-- END PERCENTAGE CONTROL"));
const earlyRequeryMigration = setup.slice(setup.indexOf("-- BEGIN INDIVIDUAL EARLY REQUERY"), setup.indexOf("-- END INDIVIDUAL EARLY REQUERY"));
const quota = source.slice(source.indexOf("async function reserveDataCreditoDailyQuota"), source.indexOf("async function insertPendingDataCreditoAssessment"));
const reserveQuota = new Function("syncDataCreditoBranchDailyQuotaUsage",
  stripTypeScriptTypes(quota) + ";return reserveDataCreditoDailyQuota")(syncDataCreditoBranchDailyQuotaUsage);
const drafts = await read("lib/solicitudes-storage.ts");
const locks = await read("lib/firmaseguro-storage.ts");
const authorizationSource = await read("lib/datacredito/percentage-authorization-storage.ts");
const require = createRequire(import.meta.url);
function isolate(source, start, end, dependencies, exports) {
  const first = source.indexOf(start);
  const last = source.indexOf(end,first+start.length);
  assert.ok(first >= 0 && last > first, start);
  const code = stripTypeScriptTypes(source.slice(first,last).replaceAll("export async function","async function"),{mode:"transform"});
  return new Function(...Object.keys(dependencies), code + "\nreturn {" + exports + "};")(...Object.values(dependencies));
}
const base = `
  CREATE TABLE "Aliado"(id int PRIMARY KEY,codigo text,"dataCreditoDailyQueryLimit" int,"dataCreditoBranchQuotaEnabled" boolean DEFAULT false,activo boolean DEFAULT true);
  INSERT INTO "Aliado" VALUES(1,'A',500),(2,'B',500),(3,'C',500),(4,'FINSERPAY',500),(5,'D',500);
  CREATE TABLE "Sede"(id int PRIMARY KEY,"aliadoId" int,activa boolean DEFAULT true,"dataCreditoDailyQueryLimit" int);
  INSERT INTO "Sede"(id,"aliadoId") VALUES (10,1),(11,1),(20,2),(30,3),(40,4),(50,5);
  CREATE TABLE "Rol"(id int PRIMARY KEY,nombre text);
  INSERT INTO "Rol" VALUES (1,'ADMIN'),(2,'USUARIO');
  CREATE TABLE "Usuario"(id int PRIMARY KEY,"rolId" int,"sedeId" int,activo boolean);
  INSERT INTO "Usuario" VALUES (77,1,40,true),(9,2,10,true),(78,1,10,true),(79,1,40,false);
  CREATE TABLE "CreditoBorrador"(id serial PRIMARY KEY, "usuarioId" int DEFAULT 9,"vendedorId" int DEFAULT 5,"sedeId" int,
    "clienteDocumento" text, "imei" text, "plataforma" text, estado text DEFAULT 'ABIERTO', "closedReason" text,"creditoId" int, "dataCreditoAssessmentId" uuid,
    "currentStep" int DEFAULT 1,"createdAt" timestamptz DEFAULT now(),"expiresAt" timestamptz,
    "closedAt" timestamptz,"updatedAt" timestamptz,"withdrawalRequestedAt" timestamptz,"identitySigningReachedAt" timestamptz,"dataCreditoStatus" text DEFAULT 'PENDING',
    "dataCreditoErrorCode" text,payload jsonb DEFAULT '{"solicitudOrigen":"DATACREDITO","dataCreditoStatus":"PENDING"}');
  CREATE TABLE "Credito"(id int PRIMARY KEY,estado text,"clienteDocumento" text,"createdAt" timestamptz);
  CREATE TABLE "DataCreditoAssessment"(id uuid PRIMARY KEY,"aliadoId" int,"sedeId" int,"documentHash" text,
    "providerEnvironment" text DEFAULT 'test', "retainedUntil" timestamp DEFAULT now()+interval '90 days',
    "reusedFromAssessmentId" uuid,"createdAt" timestamp DEFAULT now(),"dailyQuotaBusinessDate" date,
    "expiresAt" timestamp DEFAULT now()+interval '15 days', "durationMs" int,"providerStatus" text,"transactionCode" text,"errorCode" text,status text,offer jsonb);
  CREATE TABLE "DataCreditoAdminAccessAudit"("assessmentId" uuid,action text,outcome text,"retainedUntil" timestamp DEFAULT now()+interval '90 days');
  CREATE TABLE "DataCreditoDailyQuotaUsage"("allyId" int,"businessDate" date,"usedCount" int,
    "createdAt" timestamp,"updatedAt" timestamp,PRIMARY KEY("allyId","businessDate"));
  CREATE TABLE "DataCreditoBranchDailyQuotaUsage"("allyId" int,"branchId" int,"businessDate" date,"usedCount" int,
    "createdAt" timestamp,"updatedAt" timestamp,PRIMARY KEY("allyId","branchId","businessDate"));
`;

async function isolatedPostgres() {
  const directory = await mkdtemp(path.resolve("tmp-percentage-"));
  const data = path.join(directory,"data");
  const bin = process.env.DATACREDITO_BRANCH_NATIVE_PG_BIN || "C:/Program Files/PostgreSQL/18/bin";
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG|^DATABASE_URL$/.test(key)));
  const run = (name, args) => new Promise((resolve,reject) => {
    const child = spawn(path.join(bin,name+(process.platform === "win32" ? ".exe" : "")), args,
      { cwd: directory, env, windowsHide: true, stdio: ["ignore","pipe","pipe"] });
    let output = "";
    for (const stream of [child.stdout,child.stderr]) stream.on("data", chunk => output += chunk);
    child.on("error",reject);
    child.on("exit",code => {
      child.stdout.destroy(); child.stderr.destroy();
      if (code === 0) resolve(); else reject(new Error(output));
    });
  });
  const server = net.createServer();
  await new Promise((resolve,reject) => { server.once("error",reject); server.listen(0,"127.0.0.1",resolve); });
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const user = "control_test";
  await run("initdb",["-D",data,"--username="+user,"--auth=trust","--no-locale","--encoding=UTF8"]);
  let pool;
  const start = async () => {
    await run("pg_ctl",["-D",data,"-l",path.join(directory,"server.log"),"-w","-o","-h 127.0.0.1 -p "+port,"start"]);
    pool = new Pool({ host:"127.0.0.1", user, port, database:"postgres", max:12, ssl:false, password:"",
      connectionTimeoutMillis:15000, options:"-c statement_timeout=30000 -c lock_timeout=20000" });
  };
  const stop = async () => {
    await pool.end();
    await run("pg_ctl",["-D",data,"-w","-m","fast","stop"]);
  };
  await start();
  return { port, stop, restart:async () => { await stop(); await start(); }, get pool(){return pool;} };
}

test("PostgreSQL aislado · reparto real, bloqueo, reinicio, duplicados, cupos, versiones y estadísticas", {
  skip: process.env.DATACREDITO_PERCENTAGE_NATIVE !== "1" && "Activar DATACREDITO_PERCENTAGE_NATIVE=1 para crear un clúster temporal",
  timeout:180000,
}, async t => {
  const server = await isolatedPostgres();
  t.after(server.stop);
  const query = (sql,args) => server.pool.query(sql,args);
  const db = client => ({
    $queryRawUnsafe: async (sql,...args) => (await client.query(sql,args)).rows,
    $executeRawUnsafe: async (sql,...args) => (await client.query(sql,args)).rowCount,
  });
  const tx = async fn => {
    const client = await server.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(db(client));
      await client.query("COMMIT");
      return result;
    } catch (e) { await client.query("ROLLBACK"); throw e; }
    finally { client.release(); }
  };
  // Run the complete preflight against an existing installation before exercising
  // concurrent reservations with the intentionally smaller fixture below.
  await query("CREATE DATABASE upgrade_isolated");
  const upgrade = new Client({host:"127.0.0.1",port:server.port,user:"control_test",database:"upgrade_isolated",ssl:false,password:""});
  await upgrade.connect();
  try {
    await upgrade.query(`
      SET TIME ZONE 'UTC';
      CREATE TABLE "Aliado" (id integer PRIMARY KEY);
      CREATE TABLE "Sede" (id integer PRIMARY KEY);
      CREATE TABLE "Usuario" (id integer PRIMARY KEY);
      CREATE TABLE "Credito" (id integer PRIMARY KEY, estado text, "montoCredito" numeric);
      CREATE TABLE "CreditoAbono" (id integer PRIMARY KEY, "creditoId" integer, estado text, valor numeric);
      INSERT INTO "Aliado" VALUES (1);
      INSERT INTO "Sede" VALUES (1);
      INSERT INTO "Usuario" VALUES (1);
    `);
    await upgrade.query(setup.replace(migration,"").replace(earlyRequeryMigration,""));
    await upgrade.query(`
      INSERT INTO "DataCreditoAssessment" (id,"documentHash","documentLast4","surnameHash",platform,"providerEnvironment",
        status,score,decision,offer,"policyVersion","policyRevisionId","consentVersion","consentHash","consentAt",
        "userId","sedeId","aliadoId","correlationId","transactionCode","providerStatus","durationMs","expiresAt","retainedUntil")
      SELECT gen_random_uuid(), repeat('a',64),'0000',repeat('b',64),'IPHONE','test','APROBADO',658,'APROBADO',
        '{"approved":true}'::jsonb,version,id,'test-v1',repeat('c',64),now(),1,1,1,gen_random_uuid(),'01','ACCEPTED',
        150,now()+interval '15 days',now()+interval '90 days' FROM "DataCreditoPolicyRevision" LIMIT 1;
    `);
    const legacy = async () => (await upgrade.query('SELECT * FROM "DataCreditoAssessment"')).rows;
    const previous = await legacy();
    assert.equal(previous.length,1);
    for (let pass=0;pass<2;pass++) {
      await ensureDataCreditoPercentageAuthorizationSchema({
        DATABASE_URL: `postgresql://control_test@127.0.0.1:${server.port}/upgrade_isolated`,
      });
      assert.deepEqual(await legacy(),previous.map(row => ({...row,
        percentageSolicitudId:null,percentageUnitPriceCop:null,percentageTracked:null,
      })));
      await upgrade.query(setup);
      assert.deepEqual(await legacy(),previous.map(row => ({...row,
        percentageSolicitudId:null,percentageUnitPriceCop:null,percentageTracked:null,
      })));
      for (const table of ["Control","ControlAudit","Sequence","Decision","Attempt","Authorization"]) {
        assert.equal((await upgrade.query('SELECT count(*) FROM "DataCreditoPercentage'+table+'"')).rows[0].count,"0");
      }
    }
  } finally { await upgrade.end(); }
  await query(base);
  await query(migration);
  await query(migration);
  await query(earlyRequeryMigration);
  await query(earlyRequeryMigration);
  const configure = (ally,enabled,queryPercentage,expectedVersion,unitPriceCop=null,mutationId=randomUUID()) =>
    tx(client => changeSettings(client,ally,77,{ enabled, queryPercentage, expectedVersion, unitPriceCop, mutationId, reason:"Prueba aislada" }));
  // El panel actual omite el precio, incluso al desactivar o reintentar.
  await query(`INSERT INTO "Aliado" (id,codigo) VALUES (6,'DEMO')`);
  await configure(6,true,75,0,"1234.50");
  const edit = {enabled:true,queryPercentage:55,expectedVersion:1,mutationId:randomUUID(),reason:"Ajustar porcentaje"};
  const save = input => tx(client => changeSettings(client,6,77,input));
  const updated = await save(edit);
  assert.equal(updated.unitPriceCop,"1234.50");
  assert.equal(updated.version,2);
  assert.deepEqual(await save(edit),updated);
  await assert.rejects(save({...edit,unitPriceCop:null}),e=>e.status===409);
  const reset = await save({...edit,enabled:false,expectedVersion:2,mutationId:randomUUID()});
  assert.equal(reset.unitPriceCop,"1234.50");
  assert.equal(reset.enabled,false);
  await configure(6,false,55,3,"1350.00");
  assert.equal((await save(edit)).unitPriceCop,"1350.00");

  const draft = (ally=1,branch=ally*10,documentHash=randomUUID(),document=null) => tx(async client => {
    const [{ id }] = await client.$queryRawUnsafe('INSERT INTO "CreditoBorrador"("sedeId","clienteDocumento") VALUES($1,$2) RETURNING id',branch,document);
    const input = { aliadoId:ally,sedeId:branch,userId:9,sellerId:5,solicitudId:id,providerEnvironment:"test",
      documentHash,actorUserId:77 };
    const intake=await readPercentageIntake(client,input,90);
    await client.$executeRawUnsafe('UPDATE "CreditoBorrador" SET "percentageContext"=$2::jsonb WHERE id=$1',id,JSON.stringify(intake));
    await capturePercentageSettings(client,id,input,intake);
    return {...input,percentageControlled:intake.active};
  });
  const reserve = input => tx(async client => {
    let slot = "NORMAL";
    const quota = await reserveQuota(input.aliadoId,client,input.sedeId,input.percentageControlled ? async () => {
      slot = await assignPercentageSlot(client,input);
      return slot === "ALLOW";
    } : undefined);
    if (!quota) return slot;
    if (!quota.allowed) return "QUOTA";
    const id=randomUUID();
    await client.$executeRawUnsafe(`INSERT INTO "DataCreditoAssessment"(id,"aliadoId","sedeId","dailyQuotaBusinessDate",status,
      "percentageSolicitudId","percentageTracked","documentHash") VALUES($1,$2,$3,$4,'PENDING',$5,$6,$7)`,
      id,input.aliadoId,input.sedeId,quota.businessDate,input.solicitudId,input.percentageControlled,input.documentHash);
    if (input.percentageControlled) await linkPercentageAttempt(client,input.solicitudId,id);
    return slot;
  });
  const summary = ally => percentageReport(db(server.pool),ally,"test","2000-01-01","2100-01-01");
  const batch = async (size,ally) => {
    const inputs = await Promise.all(Array.from({length:size},(_,index)=>draft(ally,ally===1 ? 10+index%2 : 20)));
    const slots=await Promise.all(inputs.map(reserve));
    return { inputs,slots };
  };
  assert.equal((await getSettings(db(server.pool),3)).enabled,false);
  await assert.rejects(configure(4,true,0,0),e=>e.status===404);
  const old = await draft();
  const mutation = randomUUID();
  await configure(1,true,50,0,"1500.25",mutation);
  await configure(1,true,50,0,"1500.25",mutation);
  await assert.rejects(configure(1,true,90,0),e=>e.status===409);
  await configure(2,true,75,0);
  const [a,b] = await Promise.all([batch(20,1),batch(100,2)]);
  assert.equal(a.slots.filter(x=>x==="ALLOW").length,10);
  assert.equal(a.slots.filter(x=>x==="REJECT").length,10);
  assert.equal(b.slots.filter(x=>x==="ALLOW").length,75);
  assert.equal(b.slots.filter(x=>x==="REJECT").length,25);
  assert.deepEqual((await query('SELECT "allyId","usedCount" FROM "DataCreditoDailyQuotaUsage" ORDER BY 1')).rows.map(r=>r.usedCount),[10,75]);
  const rejected = a.inputs[a.slots.indexOf("REJECT")];
  const approved = a.inputs[a.slots.indexOf("ALLOW")];
  assert.equal(await reserve(rejected),"REJECT");
  assert.equal(await reserve(approved),"BLOCKED");
  assert.equal(await findPercentageRejection(db(server.pool),rejected),rejected.solicitudId);
  assert.equal(await findPercentageRejection(db(server.pool),{...rejected,aliadoId:2}),null);
  assert.equal((await query(`SELECT count(*) FROM "CreditoBorrador" WHERE estado='CERRADO' AND "closedReason"='RECHAZADA'
    AND "dataCreditoStatus" IS NULL AND "dataCreditoAssessmentId" IS NULL AND NOT payload ? 'dataCreditoStatus'`)).rows[0].count,"35");
  const { tryAcquireSolicitudSessionLock } = isolate(locks,"async function tryAcquireSolicitudSessionLock",
    "export async function tryAcquireSolicitudOperationLock", {
      Client:class extends Client {
        constructor() { super({host:"127.0.0.1",port:server.port,user:"control_test",database:"postgres",ssl:false,password:""}); }
      },
      process:{env:{}}, SOLICITUD_OPERATION_LOCK_NAMESPACE:991, assertSolicitudOperationLockId:()=>{},
    },"tryAcquireSolicitudSessionLock");
  const lock = await tryAcquireSolicitudSessionLock(approved.solicitudId,991);
  try {
    const [{assessmentId}] = (await query('SELECT "assessmentId" FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',
      [approved.solicitudId])).rows;
    await assert.rejects(lock.recordInquiryDispatch(randomUUID()),/INVALID_INQUIRY_DISPATCH/);
    await lock.recordInquiryDispatch(assessmentId);
    await assert.rejects(lock.recordInquiryDispatch(assessmentId),/INVALID_INQUIRY_DISPATCH/);
  } finally { await lock.release(); }
  await query(`UPDATE "DataCreditoPercentageAttempt" SET "dispatchAt"=now() WHERE "dispatchAt" IS NULL;
    UPDATE "DataCreditoAssessment" SET status='APROBADO',"providerStatus"='ACCEPTED',"transactionCode"='01'`);
  const metrics=await summary(1);
  assert.deepEqual([metrics.confirmed,metrics.sent,metrics.approved,metrics.excluded,metrics.received],[10,10,10,10,21]);
  assert.deepEqual([metrics.cost,metrics.saved,metrics.effectiveRate,metrics.evaluatedRate],["15002.50","15002.50",50,100]);
  assert.equal((await summary(2)).saved,null);
  assert.equal((await percentageReport(db(server.pool),1,"test","2001-02-03","2001-02-04")).received,0);
  await assert.rejects(query('UPDATE "DataCreditoPercentageDecision" SET decision=\'QUERY\' WHERE "solicitudId"=$1',[rejected.solicitudId]));
  await assert.rejects(query('DELETE FROM "DataCreditoPercentageControlAudit"'));
  await server.restart();
  assert.equal(await reserve(old),"NORMAL");
  assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',[old.solicitudId])).rows[0].count,"0");
  await configure(5,true,100,0);
  const retryable=await draft(5,50);
  assert.equal(await reserve(retryable),"ALLOW");
  // Local failure may retry its original decision; dispatch uncertainty requires explicit release.
  await query(`UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"errorCode"='LOCAL_FAILURE' WHERE status='PENDING'`);
  assert.equal(await reserve(retryable),"ALLOW");
  await query(`UPDATE "DataCreditoPercentageAttempt" SET "dispatchAt"=now() WHERE result='PENDING';
    UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"errorCode"='PROVIDER_OUTCOME_AMBIGUOUS' WHERE status='PENDING'`);
  assert.equal(await reserve(retryable),"BLOCKED");
  assert.equal((await summary(5)).uncertain,1);
  assert.equal((await summary(1)).confirmed,10);
  await query(`INSERT INTO "DataCreditoAdminAccessAudit" SELECT "assessmentId",'OPS_AMBIGUOUS_RETRY_AUTHORIZED','AUTHORIZED_WITH_RISK_ACK'
    FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1`,[retryable.solicitudId]);
  assert.equal(await reserve(retryable),"ALLOW");
  assert.equal(await reserve(approved),"BLOCKED");
  const same = await draft();
  const slots=await Promise.all(Array.from({length:20},()=>reserve(same)));
  assert.equal(slots.filter(s=>s==="ALLOW").length,1);
  assert.equal((await query('SELECT "position" FROM "DataCreditoPercentageSequence" WHERE "allyId"=1')).rows[0].position,"21");
  await configure(1,true,50,1,"1800.00");
  assert.equal(await reserve(await draft()),"REJECT");
  const waiting=await draft();
  await configure(1,true,0,2);
  assert.equal(await reserve(waiting),"ALLOW");
  assert.equal(await reserve(await draft()),"REJECT");
  await configure(1,false,0,3);
  assert.equal(await reserve(await draft()),"NORMAL");
  await configure(1,true,50,4);
  const rollback=await draft();
  await assert.rejects(tx(async client=>{await assignPercentageSlot(client,rollback); throw Error("ROLLBACK");}),/ROLLBACK/);
  await query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=0 WHERE id=1');
  assert.equal(await reserve(rollback),"QUOTA");
  await query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=500 WHERE id=1');
  assert.equal(await reserve(rollback),"ALLOW");
  assert.equal(await reserve(await draft()),"REJECT");
  assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageControlAudit" WHERE "allyId"=1')).rows[0].count,"5");
  const competing=await Promise.allSettled([configure(1,true,33,5),configure(1,true,87,5)]);
  assert.equal(competing.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(competing.filter(r=>r.status==="rejected" && r.reason.status===409).length,1);
  const normal=await draft(3,30);
  assert.equal(await reserve(normal),"NORMAL");
  assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageSequence" WHERE "allyId"=3')).rows[0].count,"0");

  // Exercise the real canonical reservation while the first draft becomes rejected
  // between the document check and the read of the active-draft index.
  await configure(3,true,0,0);
  const race = await draft(3,30);
  const document = "900000003";
  await query('UPDATE "CreditoBorrador" SET "clienteDocumento"=$1 WHERE id=$2',[document,race.solicitudId]);
  const noop = async () => {};
  const { findBlockingSolicitudByDocument } = isolate(drafts, "async function findBlockingSolicitudByDocument",
    "function solicitudConflictFromBlocker", {
      normalizeSecondCreditDocument:value=>value,
      getSecondCreditEligibility:async () => {
        assert.equal(await reserve(race),"REJECT");
        return new Map([[document,{canCreate:true}]]);
      },
    }, "findBlockingSolicitudByDocument");
  const { reserveSolicitudForIdentity } = isolate(drafts, "export async function reserveSolicitudForIdentity",
    "export async function saveSolicitudDraft", {
      prisma:{$transaction:tx}, ensureSolicitudSchema:noop, ensureSecondCreditAuthorizationSchema:noop,
      normalizeDigits:value=>value || "", normalizePlatform:value=>value, assertDocumentNotBlacklisted:noop,
      lockIdentity:noop, expireStaleWith:noop, findBlockingSolicitudByDocument,
      capturePercentageSettings, findPercentageRejection, findPercentageAuthorization, bindPercentageAuthorization,
    },"reserveSolicitudForIdentity");
  const replay = await reserveSolicitudForIdentity({percentageIdentity:race,usuarioId:9,vendedorId:5,sedeId:30,
    clienteDocumento:document,clientePrimerApellido:"PRUEBA",plataforma:"ANDROID"});
  assert.deepEqual(replay,{ id:race.solicitudId, reused:true, percentageRejected:true });
  assert.equal((await summary(3)).received,2);
  const { attachDataCreditoToSolicitud,markSolicitudDataCreditoTechnicalError,markSolicitudDataCreditoRecoverablePending } =
    isolate(drafts,"export async function attachDataCreditoToSolicitud","export class SolicitudWithdrawalError",{
      prisma:db(server.pool), ensureSolicitudSchema:noop, normalizePlatform:()=> "ANDROID",isUuid:()=>true,
      SolicitudDataCreditoLinkError:class extends Error {},
    },"attachDataCreditoToSolicitud,markSolicitudDataCreditoTechnicalError,markSolicitudDataCreditoRecoverablePending");
  const cached = await draft(3,30);
  await markSolicitudDataCreditoTechnicalError({...cached,errorCode:"LOCAL_ERROR"});
  assert.equal((await summary(3)).technical,1);
  await markSolicitudDataCreditoRecoverablePending({...cached,errorCode:"RECOVERABLE"});
  assert.equal((await summary(3)).technical,0);
  await attachDataCreditoToSolicitud({...cached,assessmentId:randomUUID(),status:"APROBADO"});
  await assert.rejects(attachDataCreditoToSolicitud({...race,assessmentId:randomUUID(),status:"APROBADO"}));
  const stats = await summary(3);
  assert.deepEqual([stats.reused,stats.approved,stats.excluded,stats.sent,stats.eligible],[1,1,1,0,2]);
  const tx07=await draft(5,50);
  assert.equal(await reserve(tx07),"ALLOW");
  // TX07 requires its own audited release, matching outcome and retired window.
  const originalId=(await query('SELECT "assessmentId" FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',
    [tx07.solicitudId])).rows[0].assessmentId;
  await query('UPDATE "DataCreditoPercentageAttempt" SET "dispatchAt"=now() WHERE "assessmentId"=$1',[originalId]);
  await query(`UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"errorCode"='NO_EVALUABLE_INFORMATION',
    "providerStatus"='ACCEPTED',"transactionCode"='07' WHERE id=$1`,[originalId]);
  assert.equal(await reserve(tx07),"BLOCKED");
  await query(`INSERT INTO "DataCreditoAdminAccessAudit" VALUES ($1,'OPS_NO_EVALUABLE_RETRY_AUTH','AUTHORIZED_WITH_RISK_ACK')`,[originalId]);
  assert.equal(await reserve(tx07),"BLOCKED");
  await query('UPDATE "DataCreditoAssessment" SET "expiresAt"=now() WHERE id=$1',[originalId]);
  assert.equal(await reserve(tx07),"ALLOW");
  assert.equal(await reserve(tx07),"BLOCKED");
  const beforePause = process.env.DATACREDITO_PERCENTAGE_PAUSED;
  const needsAudit = await draft(5,50);
  await query('ALTER TABLE "DataCreditoAssessment" DISABLE TRIGGER "PercentageAttempt_finish"');
  await assert.rejects(reserve(needsAudit),/PERCENTAGE_CONTROL_NOT_READY/);
  await query('ALTER TABLE "DataCreditoAssessment" ENABLE TRIGGER "PercentageAttempt_finish"');
  assert.equal(await reserve(needsAudit),"ALLOW");
  try {
    process.env.DATACREDITO_PERCENTAGE_PAUSED = "true";
    assert.equal(await reserve(await draft(3,30)),"NORMAL");
    assert.equal((await query('SELECT "position" FROM "DataCreditoPercentageSequence" WHERE "allyId"=3')).rows[0].position,"1");
  } finally {
    if (beforePause === undefined) delete process.env.DATACREDITO_PERCENTAGE_PAUSED;
    else process.env.DATACREDITO_PERCENTAGE_PAUSED = beforePause;
  }
  // Statement triggers also catch an UPDATE matching zero rows. Older, disabled
  // drafts must work even when percentage writes are unavailable after activation.
  await query(`
    CREATE FUNCTION fail_percentage_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'UNEXPECTED_PERCENTAGE_WRITE'; END $$;
    CREATE TRIGGER block_decision BEFORE INSERT OR UPDATE ON "DataCreditoPercentageDecision"
      FOR EACH STATEMENT EXECUTE FUNCTION fail_percentage_write();
    CREATE TRIGGER block_attempt BEFORE INSERT OR UPDATE ON "DataCreditoPercentageAttempt"
      FOR EACH STATEMENT EXECUTE FUNCTION fail_percentage_write();
  `);
  try {
    const [{id:assessmentId}]=(await query('SELECT id FROM "DataCreditoAssessment" WHERE "percentageSolicitudId"=$1',
      [normal.solicitudId])).rows;
    await markSolicitudDataCreditoTechnicalError({...normal,errorCode:"LOCAL_ERROR"});
    await markSolicitudDataCreditoRecoverablePending({...normal,errorCode:"RECOVERABLE"});
    await query(`UPDATE "DataCreditoAssessment" SET status='APROBADO',"providerStatus"='ACCEPTED',"transactionCode"='01'
      WHERE id=$1`,[assessmentId]);
    await attachDataCreditoToSolicitud({...normal,assessmentId,status:"APROBADO"});
    const inactiveStats=await summary(3);
    assert.deepEqual([inactiveStats.confirmed,inactiveStats.approved,inactiveStats.excluded],[1,2,1]);
    assert.equal((await query('SELECT * FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',
      [normal.solicitudId])).rowCount,0);
  } finally {
    await query(`DROP TRIGGER block_decision ON "DataCreditoPercentageDecision";
      DROP TRIGGER block_attempt ON "DataCreditoPercentageAttempt";
      DROP FUNCTION fail_percentage_write();`);
  }
  // Retention must cover controlled, uncontrolled and no-inquiry records without
  // removing newer decisions or releasing any counters.
  const { purgeExpiredDataCreditoAssessments } = isolate(source,"export async function purgeExpiredDataCreditoAssessments",
    "type ReusableDataCreditoAssessmentRow", {prisma:{$transaction:tx},ensureDataCreditoSchema:noop},
    "purgeExpiredDataCreditoAssessments");
  await assert.rejects(query('DELETE FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',[rejected.solicitudId]));
  await query(`INSERT INTO "DataCreditoPercentageDecision" ("solicitudId","allyId","sedeId","userId","actorUserId",environment,
    "documentHash",enabled,"queryPercentage",version,"sequenceVersion",position,decision,result,"receivedAt","decidedAt","retentionDays")
    VALUES (990001,1,10,9,77,'test','old-hash',true,0,40,40,1,'REJECT','RECHAZADO',now()-interval '16 days',now()-interval '16 days',15)`);
  await query(`UPDATE "DataCreditoAssessment" SET "retainedUntil"=(now() AT TIME ZONE 'UTC')-interval '1 day'
    WHERE "percentageSolicitudId" IN ($1,$2)`,[approved.solicitudId,normal.solicitudId]);
  await query(`UPDATE "CreditoBorrador" d SET "dataCreditoAssessmentId"=a.id FROM "DataCreditoAssessment" a
    WHERE a."percentageSolicitudId"=d.id AND d.id IN ($1,$2)`,[approved.solicitudId,normal.solicitudId]);
  const positions=async()=> (await query('SELECT * FROM "DataCreditoPercentageSequence" ORDER BY 1,2')).rows;
  const existing=await positions();
  assert.equal(await purgeExpiredDataCreditoAssessments(),2);
  assert.equal(await purgeExpiredDataCreditoAssessments(),0);
  assert.deepEqual(await positions(),existing);
  assert.equal((await query('SELECT * FROM "DataCreditoPercentageDecision" WHERE "solicitudId" IN ($1,990001)',[approved.solicitudId])).rowCount,0);
  assert.equal((await query('SELECT * FROM "DataCreditoPercentageAttempt" WHERE "solicitudId"=$1',[approved.solicitudId])).rowCount,0);
  assert.equal((await query('SELECT * FROM "CreditoBorrador" WHERE id IN ($1,$2) AND "percentageContext" IS NOT NULL',
    [approved.solicitudId,normal.solicitudId])).rowCount,0);
  assert.equal(await findPercentageRejection(db(server.pool),rejected),rejected.solicitudId);

  await t.test("Autorización individual · alcance, una reserva, concurrencia, cuotas y trazabilidad", async authorizationTest => {
    const testHash = (label,value) => createHash("sha256").update("isolated-" + label + ":" + value).digest("hex");
    let providerEnvironment = "test";
    let auditConfigured = true;
    const adminModule = { exports:{} };
    runInNewContext(ts.transpileModule(authorizationSource,{
      compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
    }).outputText,{
      module:adminModule,exports:adminModule.exports,
      require:name=>{
        if(name==="server-only") return {};
        if(name==="@/lib/prisma") return {default:{...db(server.pool),$transaction:tx}};
        if(name==="@/lib/document-blacklist") return {assertDocumentNotBlacklisted:noop};
        if(name==="./storage") return {ensureDataCreditoSchema:noop,hmacDataCreditoValue:testHash,
          isDataCreditoAuditConfigured:()=>auditConfigured};
        if(name==="./config") return {getDataCreditoPublicConfig:()=>({environment:providerEnvironment})};
        if(name==="./percentage-control-storage") return {findPercentageRejection,findPercentageAuthorization,bindPercentageAuthorization};
        return require(name);
      },Date,Number,String,Array,Object,Set,JSON,Buffer,Error,RegExp,console,
    });
    const {lookupPercentageAuthorization,createPercentageAuthorization} = adminModule.exports;
    await query(`INSERT INTO "Aliado"(id,codigo,"dataCreditoDailyQueryLimit") VALUES(7,'AUTORIZACION',10),(8,'OTRO',10);
      INSERT INTO "Sede"(id,"aliadoId") VALUES(70,7),(71,7),(80,8)`);
    await configure(7,true,0,0);
    const clientDocument = "900000071";
    const documentHash = testHash("document",clientDocument);
    const rejectedSource = await draft(7,70,documentHash,clientDocument);
    assert.equal(await reserve(rejectedSource),"REJECT");
    const sourceSnapshot = async () => (await query(`SELECT d.estado,d."closedReason",d."dataCreditoAssessmentId",d."creditoId",
      d.payload,p.decision,p.reason,p.position,p.result,p."decidedAt",p."assessmentId"
      FROM "CreditoBorrador" d JOIN "DataCreditoPercentageDecision" p ON p."solicitudId"=d.id WHERE d.id=$1`,
      [rejectedSource.solicitudId])).rows;
    const original = await sourceSnapshot();
    assert.equal(original[0].closedReason,"RECHAZADA");
    assert.equal(original[0].reason,"FINSER_PERCENTAGE_REJECTION");
    assert.equal(original[0].dataCreditoAssessmentId,null);

    // Use the production reservation and its document blocker with native locks.
    const blocker = isolate(drafts,"async function findBlockingSolicitudByDocument","function solicitudConflictFromBlocker",{
      normalizeSecondCreditDocument:value=>value,
      getSecondCreditEligibility:async (_db,documents)=>new Map(documents.map(document=>[document,{canCreate:true}])),
    },"findBlockingSolicitudByDocument").findBlockingSolicitudByDocument;
    class DraftConflict extends Error {}
    const canonical = isolate(drafts,"export async function reserveSolicitudForIdentity","export async function saveSolicitudDraft",{
      prisma:{$transaction:tx},ensureSolicitudSchema:noop,ensureSecondCreditAuthorizationSchema:noop,
      normalizeDigits:value=>String(value || "").replace(/\D/g,""),normalizePlatform:value=>value,
      assertDocumentNotBlacklisted:noop,expireStaleWith:noop,assignNewDraft:noop,
      lockIdentity:async (client,kind,value)=>client.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))",kind+":"+value),
      findBlockingSolicitudByDocument:blocker,solicitudConflictFromBlocker:()=>new DraftConflict("DRAFT_CONFLICT"),
      sameOwner:(row,input)=>row.vendedorId===input.vendedorId&&row.sedeId===input.sedeId,
      ActiveSolicitudConflictError:DraftConflict,pendingWithdrawalConflict:()=>new DraftConflict("PENDING_WITHDRAWAL"),
      getDataCreditoRetentionDays:()=>90,readPercentageIntake,capturePercentageSettings,findPercentageRejection,
      findPercentageAuthorization,bindPercentageAuthorization,
    },"reserveSolicitudForIdentity").reserveSolicitudForIdentity;
    const identity = {percentageIdentity:rejectedSource,usuarioId:9,vendedorId:5,sedeId:70,
      clienteDocumento:clientDocument,clientePrimerApellido:"PRUEBA",plataforma:"ANDROID"};
    const rejectedReplay={id:rejectedSource.solicitudId,reused:true,percentageRejected:true};
    assert.deepEqual(await canonical(identity),rejectedReplay);
    await configure(7,false,0,1);
    assert.deepEqual(await canonical(identity),rejectedReplay,"desactivar el filtro general no libera el rechazo");
    assert.equal((await query('SELECT count(*) FROM "CreditoBorrador" WHERE "clienteDocumento"=$1',[clientDocument])).rows[0].count,"1");

    const lookInput = {allyId:7,documentNumber:clientDocument,actorUserId:77};
    const grantInput = {...lookInput,sourceSolicitudId:rejectedSource.solicitudId,
      reason:"Revisión individual autorizada por Central en la prueba",mutationId:randomUUID()};
    const candidate=(await lookupPercentageAuthorization(lookInput)).candidate;
    assert.equal(candidate.sourceSolicitudId,rejectedSource.solicitudId);
    assert.equal(candidate.authorization,null);
    assert.equal(candidate.queryPercentage,0);
    assert.equal(new Date(candidate.expiresAt).getTime()-new Date(candidate.decidedAt).getTime(),15*86400000);
    for (const actorUserId of [9,78,79]) {
      const wrong={...lookInput,actorUserId};
      await assert.rejects(lookupPercentageAuthorization(wrong),/CENTRAL_ADMIN_REQUIRED/);
      await assert.rejects(createPercentageAuthorization({...grantInput,actorUserId}),/CENTRAL_ADMIN_REQUIRED/);
    }
    assert.equal((await lookupPercentageAuthorization({...lookInput,documentNumber:"900000072"})).candidate,null);
    assert.equal((await lookupPercentageAuthorization({...lookInput,allyId:8})).candidate,null);
    await assert.rejects(createPercentageAuthorization({...grantInput,allyId:8}));
    await assert.rejects(createPercentageAuthorization({...grantInput,documentNumber:"900000072"}));
    await assert.rejects(createPercentageAuthorization({...grantInput,sourceSolicitudId:999999}));
    await assert.rejects(createPercentageAuthorization({...grantInput,reason:"Corto"}),/REASON_INVALID|INPUT_INVALID/);
    providerEnvironment="production";
    assert.equal((await lookupPercentageAuthorization(lookInput)).candidate,null);
    await assert.rejects(createPercentageAuthorization(grantInput));
    providerEnvironment="test";
    auditConfigured=false;
    await assert.rejects(createPercentageAuthorization(grantInput));
    auditConfigured=true;

    // Retrying the exact mutation concurrently leaves one authorization and one audit record.
    const authorized = await Promise.all([createPercentageAuthorization(grantInput),createPercentageAuthorization(grantInput)]);
    for (const result of authorized) {
      assert.equal(result.candidate.authorization.status,"AVAILABLE");
      assert.equal(result.candidate.authorization.targetSolicitudId,null);
    }
    await assert.rejects(createPercentageAuthorization({...grantInput,reason:"Un motivo cambiado para la misma operación"}));
    const grants=async()=> (await query('SELECT * FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[rejectedSource.solicitudId])).rows;
    const [grant] = await grants();
    assert.equal((await grants()).length,1);
    assert.equal(grant.allyId,7);
    assert.equal(grant.environment,"test");
    assert.equal(grant.documentHash,documentHash);
    assert.equal(grant.actorUserId,77);
    assert.equal(grant.reason,grantInput.reason);
    assert.equal(grant.targetSolicitudId,null);
    assert.equal(grant.consumedAt,null);
    assert.equal(grant.assessmentId,null);
    assert.equal((await query(`SELECT "retainedUntil">="authorizedAt"+interval '90 days' AS valid
      FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1`,[rejectedSource.solicitudId])).rows[0].valid,true);
    assert.deepEqual(await sourceSnapshot(),original);
    assert.equal(await findPercentageAuthorization(db(server.pool),rejectedSource,rejectedSource.solicitudId+1000,null),null);
    assert.equal(await findPercentageAuthorization(db(server.pool),{...rejectedSource,aliadoId:8},rejectedSource.solicitudId,null),null);
    assert.equal(await findPercentageAuthorization(db(server.pool),{...rejectedSource,documentHash:testHash("document","900000072")},rejectedSource.solicitudId,null),null);
    assert.equal(await findPercentageAuthorization(db(server.pool),{...rejectedSource,providerEnvironment:"production"},rejectedSource.solicitudId,null),null);

    // Multiple simultaneous sales can create at most one new target for the source.
    const creations=await Promise.allSettled([canonical(identity),canonical(identity),canonical(identity)]);
    const created=creations.filter(result=>result.status==="fulfilled"&&!result.value.reused);
    assert.equal(created.length,1);
    const target=created[0].value.id;
    assert.notEqual(target,rejectedSource.solicitudId);
    assert.equal((await query('SELECT count(*) FROM "CreditoBorrador" WHERE "clienteDocumento"=$1',[clientDocument])).rows[0].count,"2");
    assert.equal((await grants())[0].targetSolicitudId,target);
    assert.equal((await lookupPercentageAuthorization(lookInput)).candidate.authorization.status,"ASSIGNED");
    assert.equal(await findPercentageAuthorization(db(server.pool),rejectedSource,rejectedSource.solicitudId,null),null);
    assert.equal(await findPercentageAuthorization(db(server.pool),rejectedSource,rejectedSource.solicitudId,target),rejectedSource.solicitudId);
    assert.equal((await canonical({...identity,solicitudId:target})).id,target);
    const targetInput={...rejectedSource,solicitudId:target,percentageControlled:true};
    const targetDecision=async()=> (await query('SELECT * FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',[target])).rows[0];
    assert.equal((await targetDecision()).decision,"WAITING");
    assert.equal((await targetDecision()).authorizationSourceSolicitudId,rejectedSource.solicitudId);
    assert.equal((await query(`SELECT g."retainedUntil">=p."receivedAt"+make_interval(days=>p."retentionDays") AS valid
      FROM "DataCreditoPercentageAuthorization" g JOIN "DataCreditoPercentageDecision" p ON p."solicitudId"=g."targetSolicitudId"
      WHERE g."sourceSolicitudId"=$1`,[rejectedSource.solicitudId])).rows[0].valid,true);

    // The exception still uses the standard quota and a failed reservation is atomic.
    await query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=0 WHERE id=7');
    assert.equal(await reserve(targetInput),"QUOTA");
    assert.equal((await grants())[0].consumedAt,null);
    assert.equal((await targetDecision()).decision,"WAITING");
    await query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=10 WHERE id=7');
    await assert.rejects(tx(async client=>{
      assert.equal(await assignPercentageSlot(client,targetInput),"ALLOW");
      throw Error("ROLLBACK_AUTHORIZATION");
    }),/ROLLBACK_AUTHORIZATION/);
    assert.equal((await grants())[0].consumedAt,null);
    assert.equal((await targetDecision()).decision,"WAITING");

    const beforeSequence=(await query('SELECT * FROM "DataCreditoPercentageSequence" WHERE "allyId"=7 ORDER BY "sequenceVersion"')).rows;
    const reservations=await Promise.all(Array.from({length:8},()=>reserve(targetInput)));
    assert.equal(reservations.filter(result=>result==="ALLOW").length,1);
    const decision=await targetDecision();
    assert.equal(decision.decision,"BYPASS");
    assert.equal(decision.reason,"FINSER_INDIVIDUAL_AUTHORIZATION");
    assert.equal(decision.position,null);
    assert.deepEqual((await query('SELECT * FROM "DataCreditoPercentageSequence" WHERE "allyId"=7 ORDER BY "sequenceVersion"')).rows,beforeSequence);
    const [consumed]=await grants();
    assert.ok(consumed.consumedAt);
    assert.equal(consumed.assessmentId,decision.assessmentId);
    assert.equal((await query(`SELECT g."retainedUntil">=(a."retainedUntil" AT TIME ZONE 'UTC') AS valid
      FROM "DataCreditoPercentageAuthorization" g JOIN "DataCreditoAssessment" a ON a.id=g."assessmentId"
      WHERE g."sourceSolicitudId"=$1`,[rejectedSource.solicitudId])).rows[0].valid,true);
    assert.equal(consumed.expiresAt.toISOString(),grant.expiresAt.toISOString(),"retener la evidencia no amplía la autorización");
    assert.equal((await query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage" WHERE "allyId"=7')).rows[0].usedCount,1);
    assert.equal((await lookupPercentageAuthorization(lookInput)).candidate.authorization.status,"USED");
    assert.equal(await reserve(targetInput),"BLOCKED");
    await assert.rejects(tx(client=>linkPercentageAttempt(client,target,randomUUID())),/Percentage authorization unavailable/);
    assert.equal((await targetDecision()).assessmentId,decision.assessmentId);
    assert.equal((await canonical({...identity,solicitudId:target})).id,target,"retomar la solicitud existente sigue permitido");

    // Even a technical failure reviewed by Central cannot generate another paid request.
    await query('UPDATE "DataCreditoPercentageAttempt" SET "dispatchAt"=now() WHERE "assessmentId"=$1',[decision.assessmentId]);
    await query(`UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"errorCode"='PROVIDER_OUTCOME_AMBIGUOUS' WHERE id=$1`,[decision.assessmentId]);
    await query(`INSERT INTO "DataCreditoAdminAccessAudit" VALUES ($1,'OPS_AMBIGUOUS_RETRY_AUTHORIZED','AUTHORIZED_WITH_RISK_ACK')`,[decision.assessmentId]);
    assert.equal(await reserve(targetInput),"BLOCKED");
    assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageAttempt" WHERE "solicitudId"=$1',[target])).rows[0].count,"1");
    assert.equal((await query('SELECT count(*) FROM "DataCreditoAssessment" WHERE "percentageSolicitudId"=$1',[target])).rows[0].count,"1");
    assert.equal(await findPercentageRejection(db(server.pool),rejectedSource),rejectedSource.solicitudId);
    assert.equal(await findPercentageAuthorization(db(server.pool),rejectedSource,rejectedSource.solicitudId,null),null);
    assert.equal((await grants())[0].assessmentId,decision.assessmentId);
    assert.deepEqual(await sourceSnapshot(),original,"el rechazo inicial queda íntegro");
    await assert.rejects(query('UPDATE "DataCreditoPercentageAuthorization" SET "targetSolicitudId"=NULL WHERE "sourceSolicitudId"=$1',[rejectedSource.solicitudId]));
    await assert.rejects(query(`UPDATE "DataCreditoPercentageAuthorization" SET "retainedUntil"="retainedUntil"+interval '1 day'
      WHERE "sourceSolicitudId"=$1`,[rejectedSource.solicitudId]),/Immutable percentage authorization retention/);
    await assert.rejects(query('DELETE FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[rejectedSource.solicitudId]));

    // A source carrying a bureau evaluation is not eligible, even if a separate
    // percentage-decision record still looks like a FINSER rejection.
    await configure(7,true,0,2);
    const invalidDocument="900000073";
    const invalidSource=await draft(7,70,testHash("document",invalidDocument),invalidDocument);
    assert.equal(await reserve(invalidSource),"REJECT");
    await query('UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=$2 WHERE id=$1',[invalidSource.solicitudId,randomUUID()]);
    assert.equal((await lookupPercentageAuthorization({...lookInput,documentNumber:invalidDocument})).candidate,null);
    await assert.rejects(createPercentageAuthorization({...grantInput,documentNumber:invalidDocument,
      sourceSolicitudId:invalidSource.solicitudId,mutationId:randomUUID()}));

    // A legacy rejection outside the 15-day window cannot receive an authorization.
    const expiredDocument="900000074";
    const expiredHash=testHash("document",expiredDocument);
    const [{id:expiredSource}]=(await query(`INSERT INTO "CreditoBorrador" ("sedeId","clienteDocumento",estado,"closedReason",
      "dataCreditoStatus",payload,"createdAt","closedAt") VALUES(70,$1,'CERRADO','RECHAZADA',NULL,'{"solicitudOrigen":"FINSER"}',
      now()-interval '16 days',now()-interval '16 days') RETURNING id`,[expiredDocument])).rows;
    await query(`INSERT INTO "DataCreditoPercentageDecision" ("solicitudId","allyId","sedeId","userId","actorUserId",environment,
      "documentHash",enabled,"queryPercentage",version,"sequenceVersion",position,decision,reason,result,"receivedAt","decidedAt","retentionDays")
      VALUES ($1,7,70,9,77,'test',$2,true,0,50,50,1,'REJECT','FINSER_PERCENTAGE_REJECTION','RECHAZADO',now()-interval '16 days',now()-interval '16 days',90)`,
      [expiredSource,expiredHash]);
    assert.equal((await lookupPercentageAuthorization({...lookInput,documentNumber:expiredDocument})).candidate,null);
    await assert.rejects(createPercentageAuthorization({...grantInput,documentNumber:expiredDocument,
      sourceSolicitudId:expiredSource,mutationId:randomUUID()}));
    assert.equal(await findPercentageRejection(db(server.pool),{...rejectedSource,documentHash:expiredHash}),null);

    // Simulate a grant assigned before its deadline. After expiry, the permanent marker
    // on the target must prevent the ordinary percentage sequence from being used.
    const expiredTarget=await tx(async client=>{
      const [{id}]=await client.$queryRawUnsafe('INSERT INTO "CreditoBorrador" ("sedeId","clienteDocumento") VALUES(70,$1) RETURNING id',expiredDocument);
      const input={...rejectedSource,documentHash:expiredHash,solicitudId:id,percentageControlled:true};
      const intake=await readPercentageIntake(client,input,90);
      await client.$executeRawUnsafe('UPDATE "CreditoBorrador" SET "percentageContext"=$2::jsonb WHERE id=$1',id,JSON.stringify(intake));
      await capturePercentageSettings(client,id,input,intake,expiredSource);
      await client.$executeRawUnsafe(`INSERT INTO "DataCreditoPercentageAuthorization" ("sourceSolicitudId","mutationId","allyId",environment,
        "documentHash","actorUserId",reason,"authorizedAt","expiresAt","retainedUntil","targetSolicitudId")
        VALUES ($1,$2,7,'test',$3,77,'Autorización histórica en prueba',now()-interval '15 days',now()-interval '1 day',now()+interval '74 days',$4)`,
        expiredSource,randomUUID(),expiredHash,id);
      return input;
    });
    const beforeExpired=(await query('SELECT * FROM "DataCreditoPercentageSequence" WHERE "allyId"=7 ORDER BY "sequenceVersion"')).rows;
    assert.equal(await findPercentageAuthorization(db(server.pool),expiredTarget,expiredSource,null),null);
    assert.equal(await reserve(expiredTarget),"BLOCKED");
    assert.equal((await query('SELECT decision FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',[expiredTarget.solicitudId])).rows[0].decision,"WAITING");
    assert.equal((await query('SELECT "consumedAt" FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[expiredSource])).rows[0].consumedAt,null);
    assert.deepEqual((await query('SELECT * FROM "DataCreditoPercentageSequence" WHERE "allyId"=7 ORDER BY "sequenceVersion"')).rows,beforeExpired);

    await authorizationTest.test("Aliado al 60 % activo · autorizar una consulta no consume una posición del reparto",async () => {
      await query(`INSERT INTO "Aliado"(id,codigo,"dataCreditoDailyQueryLimit") VALUES(9,'REPARTO60',20);
        INSERT INTO "Sede"(id,"aliadoId") VALUES(90,9)`);
      await configure(9,true,60,0);
      const configured=(await getSettings(db(server.pool),9));
      const normal60=async document=>draft(9,90,testHash("document",document),document);
      const decision60=async input=>(await query('SELECT * FROM "DataCreditoPercentageDecision" WHERE "solicitudId"=$1',[input.solicitudId])).rows[0];
      const sequence60=async ()=>(await query('SELECT * FROM "DataCreditoPercentageSequence" WHERE "allyId"=9 ORDER BY "sequenceVersion"')).rows;
      const initial60=[];
      for (const document of ["900000091","900000092","900000093"]) {
        const item=await normal60(document);
        initial60.push({input:item,result:await reserve(item)});
      }
      assert.deepEqual(initial60.map(item=>item.result),["ALLOW","ALLOW","REJECT"]);
      assert.deepEqual(await Promise.all(initial60.map(async item=>(await decision60(item.input)).position)),["1","2","3"]);
      const source60=initial60[2].input;
      const sourceState=await decision60(source60);
      const sequenceBeforeGrant=await sequence60();
      const recipient60={allyId:9,documentNumber:"900000093",actorUserId:77};
      const candidate60=(await lookupPercentageAuthorization(recipient60)).candidate;
      assert.equal(candidate60.sourceSolicitudId,source60.solicitudId);
      assert.equal(candidate60.queryPercentage,60);
      await createPercentageAuthorization({...recipient60,sourceSolicitudId:source60.solicitudId,
        reason:"Autorización individual con reparto activo del sesenta por ciento",mutationId:randomUUID()});
      const next60=await canonical({percentageIdentity:source60,usuarioId:9,vendedorId:5,sedeId:90,
        clienteDocumento:recipient60.documentNumber,clientePrimerApellido:"PRUEBA",plataforma:"ANDROID"});
      assert.notEqual(next60.id,source60.solicitudId);
      const target60={...source60,solicitudId:next60.id,percentageControlled:true};
      // The database cannot consume the grant using an assessment for a different document.
      await assert.rejects(tx(async client=>{
        assert.equal(await assignPercentageSlot(client,target60),"ALLOW");
        const wrongId=randomUUID();
        await client.$executeRawUnsafe(`INSERT INTO "DataCreditoAssessment" (id,"aliadoId","sedeId",status,
          "percentageSolicitudId","percentageTracked","documentHash") VALUES($1,9,90,'PENDING',$2,true,$3)`,
          wrongId,target60.solicitudId,testHash("document","900000099"));
        await linkPercentageAttempt(client,target60.solicitudId,wrongId);
      }),/Percentage authorization unavailable/);
      assert.equal((await decision60(target60)).decision,"WAITING");
      assert.equal(await reserve(target60),"ALLOW");
      const authorizedDecision=await decision60(target60);
      assert.equal(authorizedDecision.decision,"BYPASS");
      assert.equal(authorizedDecision.reason,"FINSER_INDIVIDUAL_AUTHORIZATION");
      assert.equal(authorizedDecision.position,null);
      assert.equal(authorizedDecision.enabled,true);
      assert.equal(authorizedDecision.queryPercentage,60);
      assert.equal(await reserve(target60),"BLOCKED");
      const grant60=(await query('SELECT * FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[source60.solicitudId])).rows[0];
      assert.equal(grant60.assessmentId,authorizedDecision.assessmentId);
      assert.equal(grant60.targetSolicitudId,target60.solicitudId);
      assert.ok(grant60.consumedAt);
      assert.deepEqual(await decision60(source60),sourceState);
      assert.deepEqual(await sequence60(),sequenceBeforeGrant);
      assert.deepEqual(await getSettings(db(server.pool),9),configured);

      const subsequent60=[];
      for (const document of ["900000094","900000095","900000096"]) {
        const item=await normal60(document);
        subsequent60.push({input:item,result:await reserve(item)});
      }
      assert.deepEqual(subsequent60.map(item=>item.result),["ALLOW","REJECT","ALLOW"]);
      assert.deepEqual(await Promise.all(subsequent60.map(async item=>(await decision60(item.input)).position)),["4","5","6"]);
      assert.equal((await sequence60())[0].position,"6");
      assert.equal((await query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage" WHERE "allyId"=9')).rows[0].usedCount,5);
      assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageAttempt" WHERE "solicitudId"=$1',[target60.solicitudId])).rows[0].count,"1");
      // The original source may have been purged by an older retention job.
      // A grant expires according to its own evidence, including its later target.
      const oldGrantSource=990001;
      await query(`INSERT INTO "DataCreditoPercentageAuthorization" ("sourceSolicitudId","mutationId","allyId",environment,
        "documentHash","actorUserId",reason,"authorizedAt","expiresAt","retainedUntil")
        VALUES($1,$2,9,'test',$3,77,'Autorización antigua de prueba',now()-interval '91 days',now()-interval '76 days',now()-interval '1 day')`,
        [oldGrantSource,randomUUID(),testHash("document","900000098")]);
      assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[oldGrantSource])).rows[0].count,"1");
      await purgeExpiredDataCreditoAssessments();
      assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[oldGrantSource])).rows[0].count,"0");
      assert.equal((await query('SELECT count(*) FROM "DataCreditoPercentageAuthorization" WHERE "sourceSolicitudId"=$1',[source60.solicitudId])).rows[0].count,"1");
    });
  });
});
