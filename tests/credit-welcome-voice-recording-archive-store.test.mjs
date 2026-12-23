import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { installCreditWelcomeRecordingArchiveSchema } from "../scripts/credit-welcome-recording-archive-schema.mjs";

const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{fsCache:false,alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {createCreditWelcomeRecordingArchiveStore,listCreditWelcomeRecordingArchives,loadCreditWelcomeRecordingArchive}=await jiti.import("../lib/credit-welcome-recording-archive-store.ts");
const { runCreditWelcomeRecordingImport } = await jiti.import("../lib/credit-welcome-recording-import.ts");
const START=new Date("2099-01-01T10:00:00.000Z");
const hash=value=>createHash("sha256").update(value).digest("hex");
function wav(){
  const bytes=Buffer.alloc(1644);bytes.write("RIFF",0);bytes.writeUInt32LE(bytes.length-8,4);bytes.write("WAVEfmt ",8);
  bytes.writeUInt32LE(16,16);bytes.writeUInt16LE(1,20);bytes.writeUInt16LE(1,22);bytes.writeUInt32LE(8000,24);
  bytes.writeUInt32LE(16000,28);bytes.writeUInt16LE(2,32);bytes.writeUInt16LE(16,34);bytes.write("data",36);bytes.writeUInt32LE(1600,40);
  return {bytes,mimeType:"audio/wav",fileName:"bienvenida.wav",sha256:hash(bytes)};
}
async function fixture(t,{install=true}={}){
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE "Credito"(id integer PRIMARY KEY,"clienteNombre" text,"clienteDocumento" text,"clienteTelefono" text);
    CREATE TABLE "CreditWelcomeVoiceEvent"(id uuid PRIMARY KEY,"creditoId" integer REFERENCES "Credito"(id),"providerCallId" text,
      "resultHash" text,snapshot jsonb,"createdAt" timestamptz,status text,source text,"identityVerifiedAt" timestamptz,
      "resultCode" text,"communicationOutcome" text,"updatedAt" timestamptz);`);
  const queries=[];let clock=new Date(+START+300000),onQuery;
  const wrap=connection=>({$queryRawUnsafe:async(sql,...values)=>{
    queries.push(sql);const result=await connection.query(sql,values);await onQuery?.(sql);return result.rows;
  },$executeRawUnsafe:async(sql,...values)=>{queries.push(sql);const result=await connection.query(sql,values);await onQuery?.(sql);return result.affectedRows??result.rows.length;}});
  const database={...wrap(pg),$transaction:run=>pg.transaction(tx=>run(wrap(tx)))};
  const installSchema=()=>installCreditWelcomeRecordingArchiveSchema({query:sql=>pg.query(sql)});
  if(install)await installSchema();
  const store=createCreditWelcomeRecordingArchiveStore(database,{now:()=>clock});
  const add=async({creditId=1,...patch}={})=>{
    const event={id:randomUUID(),creditoId:creditId,providerCallId:`call_${randomUUID()}`,resultHash:hash(randomUUID()),createdAt:START,
      status:"COMPLETED",source:"NORMAL",identityVerifiedAt:START,resultCode:"TERMS_REVIEWED",communicationOutcome:"HUMAN_CONTACT",
      snapshot:{name:"ana lopez",document:String(1000000000+creditId),phone:"573001234567",calendar:["2099-02-02"]},...patch};
    await pg.query('INSERT INTO "Credito" VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING',[creditId,"ANA LOPEZ",String(1000000000+creditId),"3001234567"]);
    await pg.query(`INSERT INTO "CreditWelcomeVoiceEvent"(id,"creditoId","providerCallId","resultHash",snapshot,"createdAt",status,source,"identityVerifiedAt","resultCode","communicationOutcome")
      VALUES($1::uuid,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11)`,
      [event.id,event.creditoId,event.providerCallId,event.resultHash,JSON.stringify(event.snapshot),event.createdAt,event.status,event.source,event.identityVerifiedAt,event.resultCode,event.communicationOutcome]);
    return event;
  };
  return {pg,database,queries,store,add,installSchema,now:()=>clock,setTime:at=>{clock=new Date(at);},advance:ms=>{clock=new Date(+clock+ms);},
    onQuery:fn=>{onQuery=fn;},claim:(startAt=START)=>store.claim({startAt,now:clock}),
    read:async id=>(await pg.query('SELECT * FROM "CreditWelcomeRecordingArchive" WHERE "eventId"=$1::uuid',[id])).rows[0]};
}

test("claims preserve event scope and admit exact cutoff only; missing or invalid data never imports",async t=>{
  const f=await fixture(t);
  for(const patch of [{source:"CONTROLLED_TEST"},{status:"ACCEPTED"},{status:"UNKNOWN"},{identityVerifiedAt:null},{resultHash:null},
    {providerCallId:null},{resultCode:null},{resultCode:"VOICEMAIL"},{resultCode:"CUSTOMER_DISCREPANCY"},
    {communicationOutcome:"OPT_OUT"},{communicationOutcome:"NO_ANSWER"},{snapshot:null},{createdAt:new Date(+START-1)},{createdAt:new Date(+f.now()+1)}])await f.add(patch);
  assert.equal(await f.claim(),null);
  for(const startAt of [undefined,null,"", "2099-01-01", "2099-02-31T10:00:00Z","2099-01-01T10:00:00+00:00",new Date(NaN)]){
    const before=f.queries.length;assert.equal(await f.store.claim({startAt,now:f.now()}),null);assert.equal(f.queries.length,before);
  }
  const event=await f.add({communicationOutcome:"UNCERTAIN"});const claim=await f.claim();
  assert.equal(claim.eventId,event.id);assert.equal(claim.sourceResultHash,event.resultHash);assert.equal(claim.creditId,1);
  assert.equal(+claim.createdAt,+START);assert.equal(claim.attempts,1);
});

test("a completed call with customer questions is archived only after Dapta approves it", async t => {
  const f = await fixture(t);
  const event = await f.add({ resultCode: "CUSTOMER_QUESTIONS", source: "OPERATOR_REQUEST" });
  const agentId = randomUUID();
  let status = "not_approved";
  const operations = [];
  const provider = {
    status: () => ({ configured: true }),
    async readCall({ providerCallId }) {
      assert.equal(providerCallId, event.providerCallId);
      operations.push("read");
      return { status };
    },
    async download({ providerCallId }) {
      assert.equal(providerCallId, event.providerCallId);
      operations.push("download");
      return wav();
    },
  };
  const run = () => runCreditWelcomeRecordingImport({
    env: {
      DAPTA_WELCOME_RECORDINGS_ENABLED: "true",
      DAPTA_WELCOME_RECORDINGS_START_AT: START.toISOString(),
      DAPTA_WELCOME_VOICE_AGENT_ID: agentId,
    },
    now: f.now,
    provider,
    store: f.store,
  });

  assert.equal(await run(), "deferred");
  assert.deepEqual(operations, ["read"]);
  assert.equal((await f.read(event.id)).reason, "GOAL_NOT_APPROVED");
  assert.equal((await f.read(event.id)).bytes, null);

  f.advance(5 * 60_000);
  status = "approved";
  assert.equal(await run(), "archived");
  assert.deepEqual(operations, ["read", "read", "download", "read"]);
  const archived = await loadCreditWelcomeRecordingArchive(f.database, event.creditoId, event.id);
  assert.deepEqual(archived.bytes, wav().bytes);
});

test("global minute fence survives separate runners and restart without holding locks over network",async t=>{
  const f=await fixture(t);await f.add();await f.add({creditId:2});
  const other=createCreditWelcomeRecordingArchiveStore(f.database,{now:f.now});
  const claims=await Promise.all([f.claim(),other.claim({startAt:START,now:f.now()})]);
  const first=claims.find(Boolean);assert.equal(claims.filter(Boolean).length,1);
  assert.ok(f.queries.some(sql=>/pg_advisory_xact_lock.*::text/.test(sql)));
  await f.store.reschedule(first,{nextAttemptAt:new Date(+f.now()+900000),code:"NETWORK"});
  f.advance(59999);assert.equal(await other.claim({startAt:START,now:f.now()}),null);
  f.advance(1);assert.ok(await other.claim({startAt:START,now:f.now()}));
});

test("authentication, configuration and rate pauses defer all candidates until their bounded retry",async t=>{
  for(const code of ["AUTHENTICATION","CONFIGURATION","RATE_LIMITED"]){
    const f=await fixture(t);await f.add();await f.add({creditId:2});const claim=await f.claim();
    const retry=new Date(+f.now()+3600000);assert.equal(await f.store.reschedule(claim,{nextAttemptAt:retry,code}),true);
    f.advance(60000);assert.equal(await f.claim(),null);f.setTime(retry);assert.ok(await f.claim());
  }
});

test("expired GET lease can be reclaimed but stale workers cannot save or reschedule",async t=>{
  const f=await fixture(t);const event=await f.add();const old=await f.claim();f.advance(120000);
  assert.equal(await f.store.stop(old,"NETWORK"),false);const fresh=await f.claim();assert.equal(fresh.attempts,2);
  assert.notEqual(fresh.leaseToken,old.leaseToken);assert.equal(await f.store.archive(old,wav()),false);
  assert.equal(await f.store.reschedule(old,{nextAttemptAt:new Date(+f.now()+900000),code:"NETWORK"}),false);
  assert.equal(await f.store.archive(fresh,wav()),true);
  const before=await f.read(event.id);assert.equal(await f.store.archive(fresh,wav()),false);
  await f.installSchema();const after=await f.read(event.id);assert.deepEqual(after,before);
  const loaded=await loadCreditWelcomeRecordingArchive(f.database,1,event.id);
  assert.deepEqual(loaded.bytes,wav().bytes);assert.equal(loaded.sha256,hash(loaded.bytes));assert.equal(+new Date(loaded.importedAt),+f.now());
  assert.equal(await loadCreditWelcomeRecordingArchive(f.database,2,event.id),null);
  const metadata=await listCreditWelcomeRecordingArchives(f.database,1);assert.equal(metadata.length,1);assert.equal("bytes" in metadata[0],false);
  assert.equal(metadata[0].eventId,event.id);assert.equal(await f.claim(),null);
});

test("final persistence rejects changed event association, snapshot, result, optout and registered identity",async t=>{
  for(const change of ["result","snapshot","call","source","status","optout","name","document","phone"]){
    const f=await fixture(t),event=await f.add(),claim=await f.claim();
    if(change==="result")await f.pg.query('UPDATE "CreditWelcomeVoiceEvent" SET "resultHash"=$2 WHERE id=$1',[event.id,hash("different")]);
    if(change==="snapshot")await f.pg.query(`UPDATE "CreditWelcomeVoiceEvent" SET snapshot=jsonb_set(snapshot,'{calendar}','["2099-03-02"]') WHERE id=$1`,[event.id]);
    if(change==="call")await f.pg.query('UPDATE "CreditWelcomeVoiceEvent" SET "providerCallId"=$2 WHERE id=$1',[event.id,"call_other"]);
    if(change==="source")await f.pg.query(`UPDATE "CreditWelcomeVoiceEvent" SET source='CONTROLLED_TEST' WHERE id=$1`,[event.id]);
    if(change==="status")await f.pg.query(`UPDATE "CreditWelcomeVoiceEvent" SET status='UNKNOWN' WHERE id=$1`,[event.id]);
    if(change==="optout")await f.pg.query(`UPDATE "CreditWelcomeVoiceEvent" SET "communicationOutcome"='OPT_OUT' WHERE id=$1`,[event.id]);
    if(change==="name")await f.pg.query(`UPDATE "Credito" SET "clienteNombre"='OTRA PERSONA' WHERE id=1`);
    if(change==="document")await f.pg.query(`UPDATE "Credito" SET "clienteDocumento"='1000000099' WHERE id=1`);
    if(change==="phone")await f.pg.query(`UPDATE "Credito" SET "clienteTelefono"='3007654321' WHERE id=1`);
    assert.equal(await f.store.archive(claim,wav()),false,change);
    const row=await f.read(event.id);assert.equal(row.status,"STOPPED");assert.equal(row.bytes,null);
  }
});

test("invalid media or supplied hash never reaches persistence; lease is checked again after source reads",async t=>{
  const f=await fixture(t),event=await f.add(),claim=await f.claim();
  for(const file of [{...wav(),bytes:Buffer.from("not an audio")},{...wav(),mimeType:"audio/mpeg"},{...wav(),sha256:hash("wrong")},{...wav(),fileName:"unsafe\n.wav"},
    {...wav(),bytes:Buffer.alloc(10485761)}])await assert.rejects(f.store.archive(claim,file),/INVALID_ARCHIVE_FILE/);
  assert.equal((await f.read(event.id)).bytes,null);
  f.onQuery(sql=>{if(sql.includes('FROM "Credito" WHERE id=$1 FOR SHARE'))f.advance(120000);});
  assert.equal(await f.store.archive(claim,wav()),false);assert.equal((await f.read(event.id)).bytes,null);
});

test("twelve attempts and original forty-eight-hour horizon stop retries without changing source history",async t=>{
  const f=await fixture(t),event=await f.add();
  for(let attempt=1;attempt<=12;attempt++){
    const claim=await f.claim();assert.equal(claim.attempts,attempt);
    assert.equal(await f.store.reschedule(claim,{nextAttemptAt:new Date(+f.now()+300000),code:"GOAL_NOT_APPROVED"}),true);f.advance(300000);
  }
  assert.equal((await f.read(event.id)).reason,"ARCHIVE_ATTEMPTS_EXHAUSTED");assert.equal(await f.claim(),null);
  const second=await f.add({creditId:2});f.setTime(+START+48*3600000-90000);const claim=await f.claim();
  assert.equal(claim.eventId,second.id);await f.store.reschedule(claim,{nextAttemptAt:new Date(+f.now()+120000),code:"RECORDING_NOT_READY"});
  assert.equal((await f.read(second.id)).status,"PENDING");assert.equal(+new Date((await f.read(second.id)).nextAttemptAt),+START+48*3600000-60000);
  f.advance(180000);assert.equal(await f.claim(),null);assert.equal((await f.read(second.id)).status,"STOPPED");
  assert.equal((await f.pg.query('SELECT status FROM "CreditWelcomeVoiceEvent" WHERE id=$1',[event.id])).rows[0].status,"COMPLETED");
});

test("malformed oldest snapshots and legacy duplicate calls do not block later valid events",async t=>{
  const f=await fixture(t);
  await f.add({providerCallId:"invalid call id"});
  const malformed=await f.add({snapshot:{padding:"x".repeat(200001)},createdAt:START});
  const good=await f.add({creditId:2,createdAt:new Date(+START+1000)});
  const claim=await f.claim();assert.equal(claim.eventId,good.id);
  assert.equal((await f.read(malformed.id)).status,"STOPPED");assert.equal((await f.read(malformed.id)).reason,"INVALID_ARCHIVE_SNAPSHOT");
  assert.equal(await f.store.archive(claim,wav()),true);const archived=await f.read(good.id);
  const duplicate=await f.add({creditId:3,providerCallId:good.providerCallId,createdAt:START});
  const next=await f.add({creditId:4,createdAt:new Date(+START+2000)});f.advance(60000);
  assert.equal((await f.claim()).eventId,next.id);assert.equal(await f.read(duplicate.id),undefined);
  assert.deepEqual(await f.read(good.id),archived);
});

test("long correction delays reserve a final check before forty-eight hours",async t=>{
  const f=await fixture(t),event=await f.add();f.setTime(+START+40*3600000);
  const claim=await f.claim();await f.store.reschedule(claim,{nextAttemptAt:new Date(+f.now()+12*3600000),code:"GOAL_NOT_APPROVED"});
  const row=await f.read(event.id);assert.equal(row.status,"PENDING");assert.equal(+new Date(row.nextAttemptAt),+START+48*3600000-60000);
  f.setTime(row.nextAttemptAt);assert.ok(await f.claim());
});

test("provider Retry-After remains global even when the source job reaches its horizon",async t=>{
  const f=await fixture(t);const event=await f.add();f.setTime(+START+48*3600000-30000);
  const claim=await f.claim(),retry=new Date(+f.now()+600000);
  await f.store.reschedule(claim,{nextAttemptAt:retry,code:"RATE_LIMITED"});
  assert.equal((await f.read(event.id)).status,"STOPPED");assert.equal(+new Date((await f.read(event.id)).providerPauseUntil),+retry);
  await f.add({creditId:2,createdAt:new Date(+f.now()-60000)});f.advance(60000);assert.equal(await f.claim(),null);
  f.setTime(retry);assert.ok(await f.claim());
});

test("archive and automatic-call stop are atomic and never cancel explicit calls",async t=>{
  const f=await fixture(t),event=await f.add();
  const automatic=await f.add({status:"PENDING",source:"AUTOMATIC_RETRY"}),manual=await f.add({status:"PENDING",source:"OPERATOR_REQUEST"});
  const claim=await f.claim();assert.equal(claim.eventId,event.id);
  f.onQuery(sql=>{if(sql.includes("CALL_RECORDING_SAVED"))throw new Error("synthetic stop rollback");});
  await assert.rejects(f.store.archive(claim,wav()),/synthetic stop rollback/);
  assert.equal((await f.read(event.id)).status,"FETCHING");assert.equal((await f.read(event.id)).bytes,null);
  assert.equal((await f.pg.query('SELECT status FROM "CreditWelcomeVoiceEvent" WHERE id=$1',[automatic.id])).rows[0].status,"PENDING");
  f.onQuery(undefined);assert.equal(await f.store.archive(claim,wav()),true);
  assert.equal((await f.pg.query('SELECT status FROM "CreditWelcomeVoiceEvent" WHERE id=$1',[automatic.id])).rows[0].status,"CANCELLED");
  assert.equal((await f.pg.query('SELECT status FROM "CreditWelcomeVoiceEvent" WHERE id=$1',[manual.id])).rows[0].status,"PENDING");
});

test("optional reads need no runtime schema and SQL constraints reject incomplete archive and detached sources",async t=>{
  const f=await fixture(t,{install:false}),event=await f.add();
  assert.equal(await loadCreditWelcomeRecordingArchive(f.database,1,event.id),null);
  assert.deepEqual(await listCreditWelcomeRecordingArchives(f.database,1),[]);
  assert.equal(f.queries.some(sql=>/CREATE|ALTER/.test(sql)),false);await f.installSchema();const claim=await f.claim();
  await assert.rejects(f.pg.query(`UPDATE "CreditWelcomeRecordingArchive" SET status='ARCHIVED',"leaseToken"=NULL,"leaseUntil"=NULL WHERE "eventId"=$1`,[claim.eventId]),{code:"23514"});
  await assert.rejects(f.pg.query('DELETE FROM "CreditWelcomeVoiceEvent" WHERE id=$1',[event.id]),{code:"23503"});
  assert.equal((await f.read(event.id)).status,"FETCHING");
});

test("schema installation rolls back instead of leaving partial DDL",async t=>{
  const f=await fixture(t,{install:false});
  await assert.rejects(installCreditWelcomeRecordingArchiveSchema({query:sql=>{
    if(sql.startsWith("CREATE INDEX"))throw new Error("synthetic installer failure");return f.pg.query(sql);
  }}),/synthetic/);
  assert.equal((await f.pg.query(`SELECT to_regclass('public."CreditWelcomeRecordingArchive"') AS ready`)).rows[0].ready,null);
});
