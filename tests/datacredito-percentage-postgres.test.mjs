import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, mkdtemp } from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import test from "node:test";
import { stripTypeScriptTypes } from "node:module";
import { createJiti } from "jiti";
import { Pool, Client } from "pg";
import { syncDataCreditoBranchDailyQuotaUsage } from "../lib/datacredito/branch-quota.ts";

const load = createJiti(import.meta.url, { fsCache: false });
const { readPercentageIntake, capturePercentageSettings, assignPercentageSlot, linkPercentageAttempt, findPercentageRejection } =
  load("../lib/datacredito/percentage-control-storage.ts");
const { getSettings, changeSettings, percentageReport } = load("../lib/datacredito/percentage-control-report.ts");
const read = file => readFile(new URL("../" + file, import.meta.url), "utf8");
const source = await read("lib/datacredito/storage.ts");
const setup = await read("scripts/setup-datacredito.sql");
const migration = setup.slice(setup.indexOf("-- BEGIN PERCENTAGE CONTROL"), setup.indexOf("-- END PERCENTAGE CONTROL"));
const quota = source.slice(source.indexOf("async function reserveDataCreditoDailyQuota"), source.indexOf("async function insertPendingDataCreditoAssessment"));
const reserveQuota = new Function("syncDataCreditoBranchDailyQuotaUsage",
  stripTypeScriptTypes(quota) + ";return reserveDataCreditoDailyQuota")(syncDataCreditoBranchDailyQuotaUsage);
const drafts = await read("lib/solicitudes-storage.ts");
const locks = await read("lib/firmaseguro-storage.ts");
function isolate(source, start, end, dependencies, exports) {
  const first = source.indexOf(start);
  const last = source.indexOf(end,first+start.length);
  assert.ok(first >= 0 && last > first, start);
  const code = stripTypeScriptTypes(source.slice(first,last).replaceAll("export async function","async function"));
  return new Function(...Object.keys(dependencies), code + "\nreturn {" + exports + "};")(...Object.values(dependencies));
}
const base = `
  CREATE TABLE "Aliado"(id int PRIMARY KEY,codigo text,"dataCreditoDailyQueryLimit" int,"dataCreditoBranchQuotaEnabled" boolean DEFAULT false);
  INSERT INTO "Aliado" VALUES(1,'A',500),(2,'B',500),(3,'C',500),(4,'FINSERPAY',500),(5,'D',500);
  CREATE TABLE "Sede"(id int PRIMARY KEY,"aliadoId" int,activa boolean DEFAULT true,"dataCreditoDailyQueryLimit" int);
  INSERT INTO "Sede"(id,"aliadoId") VALUES (10,1),(11,1),(20,2),(30,3),(50,5);
  CREATE TABLE "CreditoBorrador"(id serial PRIMARY KEY, "usuarioId" int DEFAULT 9,"vendedorId" int DEFAULT 5,"sedeId" int,
    "clienteDocumento" text, "imei" text, "plataforma" text, estado text DEFAULT 'ABIERTO', "closedReason" text,"creditoId" int, "dataCreditoAssessmentId" uuid,
    "currentStep" int DEFAULT 1,"createdAt" timestamptz DEFAULT now(),"expiresAt" timestamptz,
    "closedAt" timestamptz,"updatedAt" timestamptz,"dataCreditoStatus" text DEFAULT 'PENDING',
    "dataCreditoErrorCode" text,payload jsonb DEFAULT '{"solicitudOrigen":"DATACREDITO","dataCreditoStatus":"PENDING"}');
  CREATE TABLE "Credito"(id int PRIMARY KEY,estado text,"clienteDocumento" text,"createdAt" timestamptz);
  CREATE TABLE "DataCreditoAssessment"(id uuid PRIMARY KEY,"aliadoId" int,"sedeId" int,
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
    pool = new Pool({ host:"127.0.0.1", user, port, database:"postgres", max:24, ssl:false, password:"",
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
    await upgrade.query(setup.replace(migration,""));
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
      await upgrade.query(setup);
      assert.deepEqual(await legacy(),previous.map(row => ({...row,
        percentageSolicitudId:null,percentageUnitPriceCop:null,percentageTracked:null,
      })));
      for (const table of ["Control","ControlAudit","Sequence","Decision","Attempt"]) {
        assert.equal((await upgrade.query('SELECT count(*) FROM "DataCreditoPercentage'+table+'"')).rows[0].count,"0");
      }
    }
  } finally { await upgrade.end(); }
  await query(base);
  await query(migration);
  await query(migration);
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

  const draft = (ally=1,branch=ally*10) => tx(async client => {
    const [{ id }] = await client.$queryRawUnsafe('INSERT INTO "CreditoBorrador"("sedeId") VALUES($1) RETURNING id',branch);
    const input = { aliadoId:ally,sedeId:branch,userId:9,sellerId:5,solicitudId:id,providerEnvironment:"test",
      documentHash:randomUUID(),actorUserId:77 };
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
      "percentageSolicitudId","percentageTracked") VALUES($1,$2,$3,$4,'PENDING',$5,$6)`,
      id,input.aliadoId,input.sedeId,quota.businessDate,input.solicitudId,input.percentageControlled);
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
      capturePercentageSettings, findPercentageRejection,
    },"reserveSolicitudForIdentity");
  const replay = await reserveSolicitudForIdentity({percentageIdentity:race,usuarioId:9,vendedorId:5,sedeId:30,
    clienteDocumento:document,clientePrimerApellido:"PRUEBA",plataforma:"ANDROID"});
  assert.deepEqual(replay,{ id:race.solicitudId, reused:true, percentageRejected:true });
  assert.equal((await summary(3)).received,2);
  const { attachDataCreditoToSolicitud,markSolicitudDataCreditoTechnicalError,markSolicitudDataCreditoRecoverablePending } =
    isolate(drafts,"export async function attachDataCreditoToSolicitud","export async function desistSolicitud",{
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
});
