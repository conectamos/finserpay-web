import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { loadApprovalModule } from "./credit-approval-test-loader.mjs";
import { solicitudWithdrawalSchemaStatements } from "../scripts/solicitud-withdrawal-schema.mjs";

const root=fileURLToPath(new URL("..",import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js",import.meta.url))}});
const upgrade=readFileSync(new URL("../scripts/setup-vendedor-chat-desistir.sql",import.meta.url),"utf8");
const actor={
  user:{id:10,sedeId:1,sedeAccesoId:1,rolId:1,rolNombre:"VENDEDOR",activo:true,aliadoId:10,aliadoAccesoId:10,sedeAccesoActiva:true,aliadoAccesoActivo:true},
  seller:{id:100,sedeId:1,accesoSedeId:1,activo:true,tipoPerfil:"VENDEDOR",debeCambiarPin:false},
};
const other={...actor,seller:{...actor.seller,id:101}};

async function fixture(t) {
  const db=new PGlite();
  t.after(()=>db.close());
  for(const [name,value] of Object.entries({FINSER_VENDEDOR_CHAT_ENABLED:"true",DATACREDITO_AUDIT_HMAC_SECRET:randomBytes(32).toString("hex")})){
    const old=process.env[name];
    process.env[name]=value;
    t.after(()=>{if(old===undefined)delete process.env[name];else process.env[name]=old;});
  }
  await db.exec(`
    CREATE TABLE "Rol"(id int PRIMARY KEY,nombre text);
    CREATE TABLE "Usuario"(id int PRIMARY KEY,"sedeId" int,"rolId" int,activo boolean);
    CREATE TABLE "Sede"(id int PRIMARY KEY,"aliadoId" int,activa boolean);
    CREATE TABLE "Aliado"(id int PRIMARY KEY,activo boolean,codigo text);
    CREATE TABLE "SedeVendedor"("sedeId" int,"vendedorId" int,activo boolean);
    CREATE TABLE "Vendedor"(id int PRIMARY KEY,activo boolean,"debeCambiarPin" boolean,"tipoPerfil" text);
    INSERT INTO "Rol" VALUES (1,'VENDEDOR'),(2,'ADMIN');
    INSERT INTO "Usuario" VALUES (10,1,1,true),(20,2,1,true);
    INSERT INTO "Sede" VALUES (1,10,true),(2,20,true);
    INSERT INTO "Aliado" VALUES (10,true,'VENTAS'),(20,true,'OTRO');
    INSERT INTO "Vendedor" VALUES (100,true,false,'VENDEDOR'),(101,true,false,'VENDEDOR'),(200,true,false,'VENDEDOR');
    INSERT INTO "SedeVendedor" VALUES (1,100,true),(1,101,true),(2,200,true);
    CREATE TABLE "CreditoBorrador"(
      id int PRIMARY KEY,estado text NOT NULL DEFAULT 'ABIERTO',"currentStep" int NOT NULL DEFAULT 1,
      "creditoId" int,"createdAt" timestamptz NOT NULL,"updatedAt" timestamptz DEFAULT now(),"closedAt" timestamptz,
      "expiresAt" timestamptz DEFAULT now()+interval '9 days',"closedReason" text,"desistedBySellerId" int,
      "desistedByUserId" int,"clienteDocumento" text,"dataCreditoAssessmentId" uuid,"dataCreditoStatus" text,
      "usuarioId" int DEFAULT 20,"vendedorId" int DEFAULT 200,"sedeId" int DEFAULT 2,plataforma text DEFAULT 'ANDROID',
      payload jsonb NOT NULL DEFAULT '{}',"percentageContext" jsonb
    );
    CREATE TABLE "AucoFactoryProcess"("draftId" int PRIMARY KEY,"creditoId" int,state text,revision int DEFAULT 0,
      "faceHash" text,"docHash" text,"completedAt" timestamptz,"updatedAt" timestamptz DEFAULT now());
    CREATE TABLE "AucoFactoryAudit"("draftId" int,state text);
    CREATE TABLE "FirmaSeguroProcess"("draftId" int,"createdAt" timestamp);
    CREATE TABLE "FirmaSeguroDraftDispatch"("draftId" int);
    CREATE TABLE "DataCreditoAssessment"(id uuid PRIMARY KEY,"documentHash" text,"documentLast4" text,
      "claimedAt" timestamp,"claimTokenHash" text,"claimExpiresAt" timestamp,"consumedAt" timestamp,"creditId" int,
      status text DEFAULT 'APROBADO',"userId" int DEFAULT 20,"sellerId" int DEFAULT 200,"sedeId" int DEFAULT 2,
      "aliadoId" int DEFAULT 20,platform text DEFAULT 'ANDROID',"retainedUntil" timestamp DEFAULT now()+interval '90 days');
  `);
  for(const sql of solicitudWithdrawalSchemaStatements)await db.exec(sql);
  const adapter=client=>({
    $queryRawUnsafe:async(sql,...values)=>(await client.query(sql,values)).rows,
    $executeRawUnsafe:async(sql,...values)=>(await client.query(sql,values)).affectedRows,
  });
  // Only the database connection is replaced. Both operational locks, draft
  // binding and local HMAC come from the FINSER implementation.
  const prisma={$transaction:run=>db.transaction(client=>run(adapter(client)))};
  const local=await jiti.import("../lib/datacredito/storage.ts");
  const {gestionarDesistimiento:run}=loadApprovalModule("lib/vendedor-chat/desistir.ts",{
    "@/lib/prisma":{default:prisma},
    "@/lib/datacredito/storage":local,
    "@/lib/datacredito/draft-approval":await jiti.import("../lib/datacredito/draft-approval.ts"),
    "@/lib/firmaseguro-storage":await jiti.import("../lib/firmaseguro-storage.ts"),
    "@/lib/solicitudes-storage":await jiti.import("../lib/solicitudes-storage.ts"),
    "./permission":await jiti.import("../lib/vendedor-chat/permission.ts"),
    "./dialogue":await jiti.import("../lib/vendedor-chat/dialogue.ts"),
  });
  const q=adapter(db).$queryRawUnsafe;
  const seed=async(id,{age=144,doc=String(990000000+id),approved=true}={})=>{
    const assessment=approved?randomUUID():null;
    if(assessment)await q(`INSERT INTO "DataCreditoAssessment"(id,"documentHash","documentLast4") VALUES ($1,$2,$3)`,
      assessment,local.hmacDataCreditoValue("document",doc),doc.slice(-4));
    await q(`INSERT INTO "CreditoBorrador"(id,"clienteDocumento","createdAt","dataCreditoStatus","dataCreditoAssessmentId",payload)
      VALUES ($1,$2,clock_timestamp()-$3::int*interval '1 hour',$4,$5,$6::jsonb)`,id,doc,age,approved?"APROBADO":"NO_EVALUADO",
      assessment,JSON.stringify({clienteDocumento:doc,solicitudOrigen:"DATACREDITO",dataCreditoAssessmentId:assessment}));
    return doc;
  };
  const preview=async(doc,who=actor)=>{
    const result=await run(who,doc);
    assert.equal(result.status,"confirm",result.text);
    assert.equal(result.choices.length,1);
    assert.equal(result.choices[0].label,"Confirmar desistimiento");
    assert.match(result.choices[0].key,/^[0-9a-f]{64}$/);
    assert.ok(!JSON.stringify(result).includes(doc));
    return result.choices[0].key;
  };
  return {db,q,seed,preview,run};
}

test("desistimiento por vendedor restringido al historial completo del primer paso",{timeout:150000},async t=>{
  const {db,q,seed,preview,run}=await fixture(t);
  const deny=async(doc,key,who=actor)=>assert.equal((await run(who,doc,key)).status,"blocked");
  const legacy=await seed(1);
  await deny(legacy);
  await db.exec(upgrade);
  await db.exec(upgrade);
  await t.test("los borradores anteriores no adquieren evidencia por una actualización",async()=>{
    await q(`UPDATE "CreditoBorrador" SET "sellerChatStepOneOnly"=true,"updatedAt"="createdAt" WHERE id=1`);
    await deny(legacy);
    await deny("0000000");
    await deny("990000000");
  });
  await t.test("solo más de 120 horas, una sola solicitud, sin firma ni crédito",async()=>{
    await deny(await seed(2,{age:119}));
    const expired=await seed(3);
    await q('UPDATE "CreditoBorrador" SET "expiresAt"=now() WHERE id=3');
    await deny(expired);
    const duplicate=await seed(4);
    await seed(5,{doc:duplicate});
    await deny(duplicate);
    const claimed=await seed(6);
    await q('UPDATE "DataCreditoAssessment" SET "claimedAt"=now() WHERE id=(SELECT "dataCreditoAssessmentId" FROM "CreditoBorrador" WHERE id=6)');
    await deny(claimed);
    const consumed=await seed(7);
    await q('UPDATE "CreditoBorrador" SET "creditoId"=1 WHERE id=7');
    await deny(consumed);
    const auco=await seed(8);
    await q(`INSERT INTO "AucoFactoryProcess"("draftId",state) VALUES (8,'FACE_PENDING')`);
    await deny(auco);
    const signing=await seed(9);
    await q('INSERT INTO "FirmaSeguroDraftDispatch" VALUES (9)');
    await deny(signing);
  });
  await t.test("ni el paso registrado ni el asistente del formulario permiten borrar el avance",async()=>{
    for(const [id,advance] of [[10,'"currentStep"=2'],[11,`payload='{"wizardStep":2}'::jsonb || payload`]]){
      const doc=await seed(id),key=await preview(doc);
      await q(`UPDATE "CreditoBorrador" SET ${advance} WHERE id=$1`,id);
      await q(`UPDATE "CreditoBorrador" SET "currentStep"=1,payload=payload-'wizardStep',"sellerChatStepOneOnly"=true WHERE id=$1`,id);
      await deny(doc);
      await deny(doc,key);
    }
  });
  await t.test("confirmación vinculada a versión, vendedor, documento y asignación vigentes",async()=>{
    const doc=await seed(12),key=await preview(doc);
    await deny(doc,key,other);
    await deny(await seed(13),key);
    await deny(doc,key,{...actor,seller:{...actor.seller,tipoPerfil:"SUPERVISOR"}});
    await deny(doc,key,{...actor,user:{...actor.user,rolNombre:"ADMIN"}});
    await q('UPDATE "SedeVendedor" SET activo=false WHERE "vendedorId"=100');
    await deny(doc,key);
    await q('UPDATE "SedeVendedor" SET activo=true WHERE "vendedorId"=100');
    await q('UPDATE "CreditoBorrador" SET "updatedAt"=clock_timestamp() WHERE id=12');
    await deny(doc,key);
    const newer=await preview(doc);
    assert.notEqual(key,newer);
    await q('UPDATE "DataCreditoAssessment" SET "sellerId"=201 WHERE id=(SELECT "dataCreditoAssessmentId" FROM "CreditoBorrador" WHERE id=12)');
    await deny(doc,newer);
    assert.equal((await q('SELECT * FROM "SolicitudWithdrawalAudit"')).length,0);
  });
  await t.test("el permiso central entre aliados se revalida al confirmar, aunque la sesión conserve el código anterior",async()=>{
    const doc=await seed(16);
    const central={user:{...actor.user,sedeId:2,aliadoId:20,aliadoAccesoCodigo:"FINSERPAY"},
      seller:{...actor.seller,sedeId:2}};
    await deny(doc,undefined,central);
    await q(`UPDATE "Aliado" SET codigo='FINSERPAY' WHERE id=10`);
    const key=await preview(doc,central);
    await q(`UPDATE "Aliado" SET codigo='VENTAS' WHERE id=10`);
    await deny(doc,key,central);
    assert.equal((await q('SELECT estado FROM "CreditoBorrador" WHERE id=16'))[0].estado,"ABIERTO");
    assert.equal((await q('SELECT * FROM "SolicitudWithdrawalAudit" WHERE "draftId"=16')).length,0);
    await q(`UPDATE "Aliado" SET codigo='FINSERPAY' WHERE id=10`);
    const fresh=await preview(doc,central);
    assert.equal((await run(central,doc,fresh)).status,"ok");
    await q(`UPDATE "Aliado" SET codigo='VENTAS' WHERE id=10`);
  });
  await t.test("una confirmación entre dos vendedores, sin suplantar al creador ni repetir la operación",async()=>{
    const doc=await seed(14);
    await q(`INSERT INTO "AucoFactoryProcess"("draftId",state) VALUES (14,'READY')`);
    const key=await preview(doc),otherKey=await preview(doc,other);
    const results=await Promise.all([run(actor,doc,key),run(other,doc,otherKey)]);
    assert.deepEqual(results.map(x=>x.status).sort(),["blocked","ok"]);
    await deny(doc,key);
    const [row]=await q(`SELECT d.estado,d."closedReason",d."vendedorId",d."desistedByUserId",d."desistedBySellerId",
      w.action,w."actorId",w.reason,w."aucoState",w."createdAt"=d."closedAt" AS simultaneous
      FROM "CreditoBorrador" d JOIN "SolicitudWithdrawalAudit" w ON w."draftId"=d.id WHERE d.id=14`);
    assert.equal(row.estado,"CERRADO");
    assert.equal(row.closedReason,"DESISTIDA");
    assert.equal(row.vendedorId,200);
    assert.equal(row.desistedBySellerId,results[0].status==="ok"?100:101);
    assert.equal(row.actorId,10);
    assert.equal(row.desistedByUserId,10);
    assert.equal(row.action,"WITHDRAWN");
    assert.equal(row.aucoState,"READY");
    assert.equal(row.simultaneous,true);
    assert.ok(!row.reason.includes(doc));
    await assert.rejects(q('DELETE FROM "SolicitudWithdrawalAudit" WHERE "draftId"=14'),/AUDITORIA_INMUTABLE/);
  });
  await t.test("sin auditoría o con una guarda desactivada no se permite el cierre",async()=>{
    const doc=await seed(15,{approved:false});
    const key=await preview(doc);
    await q('ALTER TABLE "CreditoBorrador" DISABLE TRIGGER "zz_CreditoBorrador_seller_chat_step_one"');
    await deny(doc,key);
    await q('ALTER TABLE "CreditoBorrador" ENABLE TRIGGER "zz_CreditoBorrador_seller_chat_step_one"');
    await q('ALTER TABLE "SolicitudWithdrawalAudit" ADD CONSTRAINT simulated_failure CHECK ("draftId"<>15)');
    await assert.rejects(run(actor,doc,key),/simulated_failure/);
    assert.equal((await q('SELECT estado FROM "CreditoBorrador" WHERE id=15'))[0].estado,"ABIERTO");
    assert.equal((await q('SELECT * FROM "SolicitudWithdrawalAudit" WHERE "draftId"=15')).length,0);
  });
});
