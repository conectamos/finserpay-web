import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { verifySellerRelease, prepareSellerSchema } from "../scripts/install-vendedor-chat.mjs";
import { solicitudWithdrawalSchemaStatements } from "../scripts/solicitud-withdrawal-schema.mjs";

const env = {
  FINSER_VENDEDOR_CHAT_RELEASE_COMMIT:"c".repeat(40), RAILWAY_GIT_COMMIT_SHA:"c".repeat(40),
  RAILWAY_PROJECT_ID:"553ba125-2eaa-426a-9dba-f410db05d70c", RAILWAY_ENVIRONMENT_ID:"80287179-736d-4d4e-85c1-69630c0ee732",
  RAILWAY_SERVICE_ID:"1c3af6e8-656e-4746-b097-9f046de1303e", FINSER_VENDEDOR_CHAT_ENABLED:"true",
  SESSION_SECRET:"local-qa", DATACREDITO_AUDIT_HMAC_SECRET:"x".repeat(32),
};
test("instalación exclusiva en el servicio y la revisión previstos",()=>{
  verifySellerRelease(env);
  for (const key of Object.keys(env)) assert.throws(()=>verifySellerRelease({...env,[key]:""}), /MISMATCH/);
  assert.throws(()=>verifySellerRelease({...env,FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:env.RAILWAY_GIT_COMMIT_SHA}),/MISMATCH/);
  assert.throws(()=>verifySellerRelease({...env,RAILWAY_GIT_COMMIT_SHA:"a".repeat(40)}),/MISMATCH/);
});

test("la instalación revierte ambos cambios si falla y una repetición conserva historial", async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const client={query:sql=>sql.includes(";")?db.exec(sql):db.query(sql)};
  const fixture=readFileSync(new URL("./vendedor-chat-desistir.test.mjs",import.meta.url),"utf8")
    .split("await db.exec(`")[1].split("`);")[0];
  assert.match(fixture,/CREATE TABLE "CreditoBorrador"/);
  await db.exec(fixture);
  const add=id=>db.query(`INSERT INTO "CreditoBorrador"(id,"clienteDocumento","createdAt") VALUES($1,'990000001',now())`,[id]);
  await add(1);
  await assert.rejects(prepareSellerSchema(client));
  for (const sql of solicitudWithdrawalSchemaStatements) await db.exec(sql);
  await assert.rejects(prepareSellerSchema({query:async sql=>{
    if(sql.includes("AS ready") && sql.includes("sellerChatStepOneOnly")) throw Error("simulated rollback");
    return client.query(sql);
  }}),/simulated rollback/);
  assert.equal((await db.query(`SELECT to_regclass('public."VendedorChatEvento"') IS NULL AS clean`)).rows[0].clean,true);
  await prepareSellerSchema(client);
  await add(2);await add(3);
  await db.exec(`UPDATE "CreditoBorrador" SET "currentStep"=2 WHERE id=2;
    UPDATE "CreditoBorrador" SET "currentStep"=1,"sellerChatStepOneOnly"=true WHERE id=2;`);
  await prepareSellerSchema(client);
  assert.deepEqual((await db.query(`SELECT "sellerChatStepOneOnly" AS flag FROM "CreditoBorrador" ORDER BY id`)).rows.map(r=>r.flag),[null,false,true]);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM "VendedorChatEvento"`)).rows[0].n,0);
});
