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
