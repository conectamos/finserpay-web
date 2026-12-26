import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const load = createJiti(import.meta.url, { alias: { "@":fileURLToPath(new URL("../",import.meta.url)) },fsCache:false }).import;
const evidence = await load("../lib/auco/evidence.ts");
const record = await load("../lib/auco/record.ts");
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

function evaluate(name, dependencies) {
  const source = ts.transpileModule(read("lib/auco/" + name + ".ts"), {
    compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  runInNewContext(source, { exports, Buffer, Error,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), name);
      return dependencies[name];
    },
  });
  return exports;
}

test("el barrido de Guardián retoma únicamente avisos autenticados de nuevas solicitudes", async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, estado text DEFAULT 'ABIERTO',
      "currentStep" integer DEFAULT 4, "creditoId" integer, "withdrawalRequestedAt" timestamptz,
      "expiresAt" timestamptz, "createdAt" timestamptz DEFAULT now());
    INSERT INTO "CreditoBorrador" (id) VALUES (1),(2);`);
  await db.exec(read("scripts/setup-auco-webhook.sql"));
  await db.exec(read("scripts/setup-auco-factory.sql"));
  const hash = record.digest("veriface:"+"A".repeat(16));
  const key = record.digest("finser.auco.manual-face-alert.v1:"+hash);
  const block = record.digest("finser.auco.blocked-face-alert.v1:"+hash+":1");
  const other = record.digest("veriface:"+"B".repeat(16));
  const start = new Date(Date.now()-60000).toISOString();
  await db.query(`UPDATE "CreditoBorrador" SET "createdAt"=now()-interval '2 days' WHERE id=2`);
  for (const [id,faceHash] of [[1,hash],[2,other]]) {
    await db.query(`INSERT INTO "AucoFactoryProcess" ("draftId",state,revision,"faceHash",sealed,"updatedAt")
      VALUES ($1,'REVIEW',3,$2,'mock',now()-interval '40 seconds')`,[id,faceHash]);
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview","receivedAt")
      VALUES ($1,'veriface',$2,'BLOCKED',true,true,now()-interval '45 seconds'),
             ($3,'veriface',$2,'VALIDATED',true,true,now()-interval '40 seconds')`,
      [record.digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"),faceHash,record.digest("finser.auco.manual-face-alert.v1:"+faceHash)]);
  }
  const calls=[], providerPolls=[];
  let providerBucket=1;
  const prisma={$queryRawUnsafe:async (q,...v)=>(await db.query(
    q.includes('"hasDecision"')?q.replace("mod(floor(extract(epoch FROM now())/30)::bigint,4)",String(providerBucket)):q,v)).rows};
  const {runAucoWebhookRecovery:run}=evaluate("webhook-recovery",{
    "server-only":{},"@/lib/prisma":{default:prisma},
    "./config":{productionAucoEnabled:()=>true,productionKeys:()=>({whatsapp:true})},
    "./server":{recoverAucoNotice:async()=>assert.fail("No mezclar decisiones"),reconcileAuco:async (...args)=>calls.push(args),
      recoverProviderValidatedFace:async(...args)=>{providerPolls.push(args);return true;}}
  });
  assert.equal((await run(start)).selected,0);
  assert.equal((await run(start,start)).selected,1);
  assert.deepEqual(calls,[[hash,"veriface",false,key]]);
  await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`,[record.digest("alerta nueva"),hash]);
  assert.equal((await run(start,start)).selected,0);
  await db.query(`DELETE FROM "AucoWebhookInbox" WHERE "processHash"=$1 AND "eventKey" NOT IN ($2,$3)`,[hash,key,block]);
  await db.query(`UPDATE "AucoWebhookInbox" SET "needsReview"=false WHERE "processHash"=$1`,[hash]);
  await db.query(`UPDATE "AucoFactoryProcess" SET state='FACE_APPROVED',revision=4 WHERE "draftId"=1`);
  assert.equal((await run(start,start)).selected,1);
  assert.equal(providerPolls.length,0);
  // The independent release cutoff includes a current validation with no
  // callback, but cannot enroll an old inactive invitation or a new invalidation.
  await db.query(`UPDATE "AucoFactoryProcess" SET state='REVIEW',revision=3 WHERE "draftId"=1`);
  await db.query('DELETE FROM "AucoWebhookInbox" WHERE "processHash"=$1',[hash]);
  assert.deepEqual({...await run(undefined,undefined,start)},{selected:1,advanced:1,pending:0});
  assert.equal(providerPolls.length,1);
  assert.deepEqual({...providerPolls[0][0]},{draftId:1,revision:3,hash});
  assert.equal(providerPolls[0][1],start);
  await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview","receivedAt")
    VALUES ($1,'veriface',$2,'VALIDATED',true,true,now()-interval '40 seconds')`,[record.digest("finser.auco.manual-face.v1:"+hash),hash]);
  assert.equal((await run(undefined,undefined,start)).selected,1);
  await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`,[record.digest("invalidación tardía"),hash]);
  assert.equal((await run(undefined,undefined,start)).selected,0);
  // A previously created draft can have a fresh active invitation.
  providerBucket=2;
  assert.equal((await run(undefined,undefined,start)).selected,1);
  assert.equal(providerPolls.at(-1)[0].draftId,2);
  await db.query(`UPDATE "AucoFactoryProcess" SET "updatedAt"=now()-interval '2 days' WHERE "draftId"=2`);
  assert.equal((await run(undefined,undefined,start)).selected,0);
  assert.equal((await run(undefined,undefined,new Date(Date.now()+86400000).toISOString())).selected,0);
});

test("el barrido solo delega un FINISH reactivado con autorización vigente, sin enviar nada", async t => {
  t.mock.method(globalThis, "fetch", () => assert.fail("No acceder a la red"));
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "estado" text DEFAULT 'ABIERTO',
      "currentStep" integer DEFAULT 4, "creditoId" integer, "withdrawalRequestedAt" timestamptz,
      "expiresAt" timestamptz, "createdAt" timestamptz DEFAULT now());
    INSERT INTO "CreditoBorrador" (id) VALUES (1);`);
  await db.exec(read("scripts/setup-auco-webhook.sql"));
  await db.exec(read("scripts/setup-auco-factory.sql"));
  const prisma = {
    $queryRawUnsafe: async (query,...values) => (await db.query(query,values)).rows,
    $queryRaw: (chunks,...values) => prisma.$queryRawUnsafe(chunks.map((text,i) => i ? "$"+i+text : text).join(""),...values),
  };
  let receipt;
  const checks = [], writes = [];
  const deps = {
    "server-only":{}, "node:crypto":crypto, "@/lib/prisma":{default:prisma},
    "@/lib/firmaseguro-storage":{ tryAcquireSolicitudOperationLock:async()=>({release:async()=>{}}) },
    "./config":{ productionAucoEnabled:()=>true, productionKeys:()=>({whatsapp:true}) },
    "./record":{...record,openReceipt:()=>receipt}, "./evidence":evidence,
    "./flow":{transition:async()=>writes.push("transition")}, "./verify":{},
    "./client":{ createAucoCreditClient:()=>({}) }, "./draft":{ prepare:async()=>({}) },
    "./document-recovery":{ recoverSignedDocument:async row=>{checks.push(row.state);return {revision:row.revision+1};} },
  };
  const server = evaluate("server",deps);
  const { runAucoWebhookRecovery: run } = evaluate("webhook-recovery",{...deps,"./server":server});
  const releasedAt = new Date(Date.now()-60_000).toISOString();
  const tick = () => run(releasedAt);
  const face="F".repeat(16), code="D".repeat(10);
  const faceHash=record.digest("veriface:"+face), docHash=record.digest("document:"+code);
  const finish=record.digest(JSON.stringify(["auco-v1","document",docHash,"FINISH",null,"",false]));
  const now=Date.now();
  await db.query(`INSERT INTO "AucoFactoryProcess" ("draftId",state,revision,"faceHash","docHash",sealed,"updatedAt")
    VALUES (1,'BLOCKED',8,$1,$2,'mock',now()-interval '45 seconds')`,[faceHash,docHash]);
  async function setup(state,status) {
    await db.exec('TRUNCATE "AucoWebhookInbox"');
    await db.query('UPDATE "AucoFactoryProcess" SET state=$1',[state]);
    const key=status==="EXPIRED" ? record.digest("finser.auco.expired-document.v1:"+docHash)
      :record.digest(JSON.stringify(["auco-v1","document",docHash,status,null,"AA",true]));
    const noticeAt=now-120000;
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview","receivedAt")
      VALUES ($1,'document',$2,$3,NULL,true,$4),($5,'document',$2,'FINISH',NULL,false,$6)`,
      [key,docHash,status,new Date(noticeAt),finish,new Date(now-40000)]);
    receipt={actorId:3,channel:"whatsapp",face,identityAt:now-130000,startedAt:now-145000,contactAuthorizedAt:now-140000,
      original:{},signature:{code,signerId:"AA"},reactivationRequest:{
        outcome:status==="EXPIRED"?"EXPIRED":"REJECTED",sourceRevision:6,actorId:7,sameCustomer:true,
        reason:"El cliente solicitó reanudar la firma",status:"ACCEPTED",at:now-90000,
        notices:[{eventKey:key,status,noticeAt}],
      }};
  }
  await setup("REVIEW","REJECT");
  for (const invalid of [undefined, "", "true", "2026-02-30T10:00:00.000Z", new Date(now+86400000).toISOString()]) {
    assert.equal((await run(invalid)).selected,0);
  }
  await db.exec(`UPDATE "AucoFactoryProcess" SET "createdAt"=now()-interval '1 day'`);
  assert.equal((await tick()).selected,0);
  await db.exec(`UPDATE "AucoFactoryProcess" SET "createdAt"=now()`);
  assert.deepEqual(checks,[]);
  for (const state of ["BLOCKED","REVIEW"]) {
    for (const status of ["EXPIRED","REJECT","REJECTED"]) {
      await setup(state,status);
      assert.deepEqual({...await tick()},{selected:1,advanced:1,pending:0});
      assert.equal(checks.pop(),state);
      receipt.reactivationRequest.sameCustomer=false;
      assert.equal((await tick()).advanced,0);
      receipt.reactivationRequest.sameCustomer=true;
      receipt.reactivationRequest.at=now-1000;
      assert.equal((await tick()).advanced,0);
      delete receipt.reactivationRequest;
      assert.equal((await tick()).advanced,0);
      assert.deepEqual(checks,[]);
    }
  }
  await setup("BLOCKED","REJECT");
  await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
    VALUES ($1,'veriface',$2,'INVALIDATED',true,true)`, [record.digest("alerta"),faceHash]);
  assert.equal((await tick()).selected,0);
  await setup("REVIEW","EXPIRED");
  await db.query(`UPDATE "AucoWebhookInbox" SET "eventKey"=$1 WHERE status='EXPIRED'`,[record.digest("alerta de vencimiento")]);
  assert.equal((await tick()).advanced,0);
  assert.deepEqual(checks,[]);
  assert.deepEqual(writes,[]);
});
