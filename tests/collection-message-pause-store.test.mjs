import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installCollectionMessagePauseSchema } from "../scripts/collection-message-pause-schema.mjs";

const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const core=await jiti.import("../lib/collection-message-pause-core.ts");
const {createCollectionMessagePauseStore,isCollectionMessagePauseListed}=await jiti.import("../lib/collection-message-pause-store.ts");
const actor={id:1,name:"Nombre del navegador no confiable",centralAdmin:true};
const plain=value=>JSON.parse(JSON.stringify(value));

async function fixture(t){
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE "Rol"(id INTEGER PRIMARY KEY,nombre TEXT);
    CREATE TABLE "Aliado"(id INTEGER PRIMARY KEY,codigo TEXT,activo BOOLEAN);
    CREATE TABLE "Sede"(id INTEGER PRIMARY KEY,"aliadoId" INTEGER,activa BOOLEAN);
    CREATE TABLE "Usuario"(id INTEGER PRIMARY KEY,nombre TEXT,"rolId" INTEGER,"sedeId" INTEGER,activo BOOLEAN);
    INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'ANALISTA_APROBACION');
    INSERT INTO "Aliado" VALUES(1,'FINSERPAY',TRUE),(2,'OTRO',TRUE);
    INSERT INTO "Sede" VALUES(1,1,TRUE),(2,2,TRUE);
    INSERT INTO "Usuario" VALUES(1,'Administración vigente',1,1,TRUE),(2,'Analista',2,1,TRUE),(3,'Aliado',1,2,TRUE);`);
  const schema={query:(sql,values=[])=>pg.query(sql,values)};
  await installCollectionMessagePauseSchema(schema);
  let failAuditAt=0,audits=0;
  const queries=[];
  const adapter=connection=>({async $queryRawUnsafe(sql,...values){
    queries.push(sql);
    // Prisma's raw reader cannot deserialize PostgreSQL void (PGlite itself can).
    if(sql.includes("pg_advisory_xact_lock"))assert.match(sql,/pg_advisory_xact_lock(?:_shared)?\(.+\)::text/);
    if(sql.includes('INSERT INTO "CollectionMessagePauseEvent"') && ++audits===failAuditAt)throw new Error("Injected audit failure");
    return (await connection.query(sql,values)).rows;
  }});
  const db={...adapter(pg),$transaction:callback=>pg.transaction(connection=>callback(adapter(connection)))};
  return {pg,db,queries,store:createCollectionMessagePauseStore(db),schema,failAuditAt:value=>{audits=0;failAuditAt=value;}};
}

test("normaliza separadores y ceros sin aceptar letras, arbitrarios o documentos inválidos",()=>{
  assert.equal(core.COLLECTION_MESSAGE_RESUME_AFTER_DAYS,5);
  assert.equal(core.normalizeCollectionMessagePauseDocument(" 00.123-456 "),"00123456");
  for(const value of [null,123456,"00000","1234","1234567890123456","12x345","12/345","12+345","- . ","-9000012345","--9000012345","90..00012345","90000\n12345","90000.-12345","9000012345-"])
    assert.equal(core.normalizeCollectionMessagePauseDocument(value),null);
  const parsed=core.parseCollectionMessagePauseAdd({documents:"00.123-456,00123456;76543",reason:"  Revisión administrativa  "});
  assert.deepEqual(plain(parsed),{documents:["00123456","76543"],reason:"Revisión administrativa"});
  for(const input of [{documents:"12345,inválida"},{documents:"00000"},{documents:"12345",active:true},{documents:"12345",reason:"x".repeat(501)},
    {documents:Array.from({length:201},(_,i)=>String(90000+i)).join(",")}])assert.throws(()=>core.parseCollectionMessagePauseAdd(input));
});

test("alta, repetición, retiro y reactivación conservan fila y auditoría nominal verificada",async t=>{
  const f=await fixture(t);
  assert.deepEqual(plain(await f.store.add({documents:"00123,76543,00.123"},actor)),{added:2,reactivated:0,unchanged:0});
  assert.equal(await f.store.isCollectionMessagePauseListed("00.123"),true);
  const page=await f.store.list({q:"00123",page:1,pageSize:25},actor),row=page.items[0];
  assert.equal(page.total,1);assert.equal(row.document,"00123");assert.equal(row.createdByName,"Administración vigente");
  assert.equal(row.version,1);assert.ok(!("active" in row));assert.ok(!("createdByUserId" in row));
  assert.deepEqual(plain(await f.store.add({documents:"00123",reason:"No reemplazar el motivo existente"},actor)),{added:0,reactivated:0,unchanged:1});
  assert.deepEqual(plain(await f.store.remove({id:row.id,version:1},actor)),{removed:true});
  assert.equal(await isCollectionMessagePauseListed("00123",f.db),false);
  assert.equal(await f.store.isCollectionMessagePauseListed("76543"),true);
  assert.deepEqual(plain(await f.store.add({documents:"00123",reason:"Motivo de reactivación"},actor)),{added:0,reactivated:1,unchanged:0});
  const restored=(await f.store.list({q:"00123",page:1,pageSize:25},actor)).items[0];
  assert.equal(restored.id,row.id);assert.equal(restored.createdAt,row.createdAt);assert.equal(restored.version,3);
  assert.equal(restored.reason,"Motivo de reactivación");assert.equal(await f.store.isCollectionMessagePauseListed("00123"),true);
  const events=(await f.pg.query('SELECT action,"actorUserId","actorName","before","after" FROM "CollectionMessagePauseEvent" WHERE "pauseId"=$1 ORDER BY "createdAt",id',[row.id])).rows;
  assert.equal(events.length,3);assert.deepEqual(new Set(events.map(e=>e.action)),new Set(["ADDED","REMOVED","REACTIVATED"]));
  assert.ok(events.every(e=>e.actorUserId===1&&e.actorName==="Administración vigente"));
  assert.equal(events.find(e=>e.action==="REMOVED").before.active,true);
  assert.equal(events.find(e=>e.action==="REMOVED").after.active,false);
  assert.ok(f.queries.filter(sql=>sql.includes("pg_advisory_xact_lock")).length>=3);
});

test("versiones obsoletas y retiros concurrentes sólo producen una transición",async t=>{
  const f=await fixture(t);await f.store.add({documents:"88001"},actor);
  const [row]=(await f.store.list({q:"",page:1,pageSize:25},actor)).items;
  const result=await Promise.allSettled([f.store.remove({id:row.id,version:1},actor),f.store.remove({id:row.id,version:1},actor)]);
  assert.equal(result.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(result.find(r=>r.status==="rejected").reason.code,"STALE_VERSION");
  await f.store.add({documents:"88001"},actor);
  await assert.rejects(f.store.remove({id:row.id,version:1},actor),{code:"STALE_VERSION",status:409});
  assert.equal(await f.store.isCollectionMessagePauseListed("88001"),true);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePauseEvent"')).rows[0].count),3);
});

test("el lote es atómico incluso si falla la auditoría después de la primera fila",async t=>{
  const f=await fixture(t);f.failAuditAt(2);
  await assert.rejects(f.store.add({documents:"88001,88002"},actor),/Injected audit failure/);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePause"')).rows[0].count),0);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePauseEvent"')).rows[0].count),0);
  f.failAuditAt(0);
  await assert.rejects(f.store.add({documents:"88001,abc"},actor),{code:"INVALID_DOCUMENTS"});
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePause"')).rows[0].count),0);
});

test("consultas administrativas y mutaciones revalidan rol, usuario, sede y aliado actuales",async t=>{
  const f=await fixture(t);
  for(const id of [2,3])await assert.rejects(f.store.add({documents:"88001"},{...actor,id}),{status:403});
  for(const sql of ['UPDATE "Usuario" SET activo=FALSE WHERE id=1','UPDATE "Sede" SET activa=FALSE WHERE id=1','UPDATE "Aliado" SET activo=FALSE WHERE id=1','UPDATE "Usuario" SET "rolId"=2 WHERE id=1']){
    await f.pg.exec(sql);
    await assert.rejects(f.store.list({q:"",page:1,pageSize:25},actor),{status:403});
    await assert.rejects(f.store.add({documents:"88001"},actor),{status:403});
    await f.pg.exec('UPDATE "Usuario" SET activo=TRUE,"rolId"=1 WHERE id=1;UPDATE "Sede" SET activa=TRUE;UPDATE "Aliado" SET activo=TRUE');
  }
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePause"')).rows[0].count),0);
});

test("paginación y búsqueda sólo muestran activos y mantienen ceros iniciales",async t=>{
  const f=await fixture(t);await f.store.add({documents:"00123,00124,77123,88123"},actor);
  const page=await f.store.list({q:"001",page:2,pageSize:1},actor);
  assert.equal(page.total,2);assert.equal(page.items.length,1);assert.equal(page.page,2);assert.equal(page.pageSize,1);
  assert.ok(page.items[0].document.startsWith("001"));
  for(const query of ["q=%25","page=0","pageSize=101","q=1&q=2","page=1.5","all=true"])
    assert.throws(()=>core.parseCollectionMessagePauseFilters(new URLSearchParams(query)));
});

test("lector no guarda caché y propaga fallos SQL sin convertirlos en permiso de envío",async t=>{
  const f=await fixture(t);assert.equal(await isCollectionMessagePauseListed("88001",f.db),false);
  await f.store.add({documents:"88001"},actor);assert.equal(await isCollectionMessagePauseListed("88001",f.db),true);
  const [row]=(await f.store.list({q:"",page:1,pageSize:25},actor)).items;
  await f.store.remove({id:row.id,version:row.version},actor);assert.equal(await isCollectionMessagePauseListed("88001",f.db),false);
  await assert.rejects(isCollectionMessagePauseListed("88001",{$queryRawUnsafe:async()=>{throw new Error("Database unavailable");}}),/Database unavailable/);
  await assert.rejects(isCollectionMessagePauseListed("00000",f.db),{code:"INVALID_DOCUMENT"});
  const absent=new PGlite();t.after(()=>absent.close());
  await assert.rejects(isCollectionMessagePauseListed("88001",{$queryRawUnsafe:async(sql,...params)=>(await absent.query(sql,params)).rows}),{code:"42P01"});
});

test("el lector comparte la valla de escritores sin DDL ni locks financieros y falla cerrado si no puede adquirirla",async t=>{
  const f=await fixture(t);await f.store.add({documents:"88001"},actor);
  const writer=f.queries.find(sql=>sql.includes("pg_advisory_xact_lock("));
  const start=f.queries.length;
  assert.equal(await isCollectionMessagePauseListed("88001",f.db),true);
  const reads=f.queries.slice(start);
  assert.equal(reads.length,2);
  assert.match(reads[0],/SELECT pg_advisory_xact_lock_shared\(hashtextextended\('finserpay:collection-message-pause:write',0\)\)::text/);
  assert.equal(reads[0].replace("pg_advisory_xact_lock_shared","pg_advisory_xact_lock"),writer);
  assert.match(reads[1],/FROM "CollectionMessagePause" WHERE document=\$1 AND active=TRUE/);
  assert.doesNotMatch(reads.join("\n"),/CREATE|ALTER|Credito|Abono|FOR UPDATE/i);
  let calls=0;
  await assert.rejects(isCollectionMessagePauseListed("88001",{$queryRawUnsafe:async()=>{calls++;throw new Error("Lock unavailable");}}),/Lock unavailable/);
  assert.equal(calls,1,"a failed fence must prevent even the eligibility read");
});

test("esquema se reinstala sin alterar datos y la bitácora rechaza update, delete y truncate",async t=>{
  const f=await fixture(t);await f.store.add({documents:"88001"},actor);
  await installCollectionMessagePauseSchema(f.schema);
  assert.equal(await f.store.isCollectionMessagePauseListed("88001"),true);
  for(const sql of ['UPDATE "CollectionMessagePauseEvent" SET reason=\'otro\'','DELETE FROM "CollectionMessagePauseEvent"','TRUNCATE "CollectionMessagePauseEvent"'])
    await assert.rejects(f.pg.exec(sql),/append-only/);
  assert.equal(Number((await f.pg.query('SELECT count(*) AS count FROM "CollectionMessagePauseEvent"')).rows[0].count),1);
});
