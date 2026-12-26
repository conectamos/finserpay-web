import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false,
});
const record = await jiti.import("../lib/auco/record.ts");
const evidence = await jiti.import("../lib/auco/evidence.ts");

function fixture() {
  const startedAt = Date.now() - 20_000;
  const face = "B".repeat(16);
  const faceHash = record.digest("veriface:" + face);
  const row = {
    draftId: 17, processUuid: "a0a9a8a7-06b5-4312-8a99-c0c1c2c3c4c5",
    creditoId: null, revision: 4, state: "FACE_APPROVED", faceHash, docHash: null,
    ticketHash: null, mobileHash: null, completedAt: null, sealed: null,
  };
  const reviewedAt = startedAt + 15_000;
  const proof = record.digest("guardian provider proof");
  const guardianReview = {
    blockedEventKey: record.digest("finser.auco.blocked-face-alert.v1:" + faceHash + ":1"),
    validatedEventKey: record.digest("finser.auco.manual-face-alert.v1:" + faceHash),
    blockedAt: startedAt + 2_000,
    validatedAt: startedAt + 12_000,
  };
  const decision = {
    sourceRevision: 3, actorId: 42, reviewedAt, attributed: true, digest: proof,
    reason: "Revisión atribuida de identidad y contacto en AUCO", guardianReview,
  };
  const receipt = {
    actorId: 11, channel: "whatsapp", recheckedBy: decision.actorId, startedAt,
    contactAuthorizedAt: startedAt, identityAt: reviewedAt, face,
    phone: "+573000000000", administrativeFace: decision,
  };
  return { row, receipt, guardianReview, proof };
}

test("el recibo de Guardián enlaza la revisión nominal y los dos avisos originales", () => {
  const { row, receipt, guardianReview, proof } = fixture();
  const decision = receipt.administrativeFace;
  const match = (patch) => record.matchesAdministrativeFace(row, {
    ...receipt, administrativeFace: { ...decision, ...patch },
  }, proof);
  assert.equal(record.matchesAdministrativeFace(row, receipt, proof), true);
  assert.equal(record.matchesAdministrativeFace({...row,revision:6,state:"SIGNED"},
    {...receipt,recheckedBy:99},proof),true,"el analista que sincroniza después no reemplaza la decisión original");
  assert.equal(record.matchesAdministrativeFace(row, receipt, record.digest("cambio")), false);
  for (const patch of [
    { actorId: 43 }, { attributed: undefined }, { sourceRevision: 2 },
    { guardianReview: null },
    { guardianReview: { ...guardianReview, blockedEventKey: guardianReview.validatedEventKey } },
    { guardianReview: { ...guardianReview, validatedAt: guardianReview.blockedAt } },
    { guardianReview: { ...guardianReview, blockedAt: receipt.startedAt - 1 } },
    { guardianReview: { ...guardianReview, validatedAt: decision.reviewedAt + 1 } },
  ]) assert.equal(match(patch), false);
  assert.equal(record.matchesAdministrativeFace(row, { ...receipt, identityRejection: true }, proof), false);
  assert.equal(record.matchesAdministrativeFace(row, { ...receipt, faceRestart: {} }, proof), false);
  assert.equal(record.matchesAdministrativeFace(row, { ...receipt, face: "A".repeat(16) }, proof), false);
});

test("la decisión de Guardián acreditada por AUCO conserva su origen sin atribuir un revisor desconocido", () => {
  const { row, receipt, guardianReview, proof } = fixture();
  const decision = { ...receipt.administrativeFace, source: "AUCO", actorId: undefined, attributed: undefined };
  const approved = { ...receipt, administrativeFace: decision, recheckedBy: undefined };
  const match = (patch) => record.matchesAdministrativeFace(row, {
    ...approved, administrativeFace: { ...decision, ...patch },
  }, proof);
  assert.equal(record.matchesAdministrativeFace(row, approved, proof), true);
  assert.equal(record.matchesAdministrativeFace({...row,revision:6,state:"SIGNED"},
    {...approved,recheckedBy:99},proof),true);
  for (const patch of [
    { source: undefined }, { source: "OTRO" },
    { actorId:42 }, { attributed:true }, { sourceRevision:2 },
    { guardianReview: undefined }, { guardianReview:null },
    { guardianReview: {...guardianReview, blockedEventKey:record.digest("aviso distinto")} },
    { guardianReview: {...guardianReview, validatedAt:decision.reviewedAt+1} },
  ]) assert.equal(match(patch),false);
  assert.equal(record.matchesAdministrativeFace(row,{...approved,faceRestart:{}},proof),false);
  assert.equal(record.matchesAdministrativeFace(row,{...approved,identityRejection:{reason:"INVALIDATED"}},proof),false);
  assert.equal(record.matchesAdministrativeFace(row,approved,record.digest("cambio")),false);
});

test("la revisión nominal del portal exige el administrador original y no hereda otras autorizaciones", () => {
  const { row, receipt, guardianReview, proof } = fixture();
  const decision = { ...receipt.administrativeFace, centralPortalReview:true, attributed:undefined, guardianReview:undefined };
  const approved = { ...receipt, administrativeFace:decision };
  const match = patch => record.matchesAdministrativeFace(row,{ ...approved, administrativeFace:{ ...decision, ...patch } },proof);
  assert.equal(record.matchesAdministrativeFace(row,approved,proof),true);
  assert.equal(record.matchesAdministrativeFace({...row,revision:6,state:"SIGNED"},{...approved,recheckedBy:99},proof),true);
  assert.equal(record.matchesAdministrativeFace(row,{ ...approved,recheckedBy:99 },proof),false);
  assert.equal(record.matchesAdministrativeFace(row,{ ...approved,faceRestart:{} },proof),false);
  assert.equal(record.matchesAdministrativeFace(row,{ ...approved,identityRejection:{reason:"INVALIDATED"} },proof),false);
  assert.equal(record.matchesAdministrativeFace(row,approved,record.digest("cambio")),false);
  for (const patch of [
    { centralPortalReview:false }, { actorId:undefined }, { actorId:0 }, { actorId:43 },
    { attributed:true }, { guardianReview }, { source:"AUCO" }, { sourceRevision:2 },
  ]) assert.equal(match(patch),false);
});

test("la revisión nominal de Guardián en portal vincula ambos avisos y no equivale a una aprobación automática", () => {
  const { row, receipt, guardianReview, proof } = fixture();
  const decision = { ...receipt.administrativeFace,guardianPortalReview:true };
  const approved = { ...receipt,administrativeFace:decision };
  const match = patch => record.matchesAdministrativeFace(row,{ ...approved,administrativeFace:{ ...decision,...patch } },proof);
  assert.equal(record.matchesAdministrativeFace(row,approved,proof),true);
  assert.equal(record.matchesAdministrativeFace({...row,revision:6,state:"SIGNED"},{...approved,recheckedBy:99},proof),true);
  assert.equal(record.matchesAdministrativeFace(row,{ ...approved,recheckedBy:99 },proof),false);
  assert.equal(record.matchesAdministrativeFace(row,{ ...approved,faceRestart:{} },proof),false);
  assert.equal(record.matchesAdministrativeFace(row,approved,record.digest("cambio")),false);
  for (const patch of [
    { guardianPortalReview:false }, { actorId:undefined }, { actorId:43 }, { attributed:undefined },
    { guardianReview:undefined }, { centralPortalReview:true }, { source:"AUCO",actorId:undefined,attributed:undefined },
    { sourceRevision:2 }, { guardianReview:{...guardianReview,blockedEventKey:record.digest("aviso ajeno")} },
  ]) assert.equal(match(patch),false);
});

test("solo los dos avisos exactos resueltos de Guardián permiten avanzar; nuevos avisos bloquean", async t => {
  const { row, receipt, guardianReview } = fixture();
  const db = new PGlite();
  t.after(() => db.close());
  await db.waitReady;
  await db.exec(readFileSync(new URL("../scripts/setup-auco-webhook.sql", import.meta.url), "utf8"));
  const adapter = { async $queryRawUnsafe(sql, ...params) { return (await db.query(sql,params)).rows; } };
  const decision = receipt.administrativeFace;
  const blocked = () => evidence.hasAlerts(adapter,row,undefined,undefined,decision);
  const insert = (eventKey,status,at,hash=row.faceHash,needsReview=false,kind="veriface",finished=true) => db.query(
    `INSERT INTO public."AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview","receivedAt")
      VALUES ($1,$2,$3,$4,$5,$6,$7)`,[eventKey,kind,hash,status,finished,needsReview,new Date(at)]);
  const change = (key,needsReview) => db.query(
    'UPDATE public."AucoWebhookInbox" SET "needsReview"=$2 WHERE "eventKey"=$1',[key,needsReview]);

  assert.equal(await blocked(),true,"sin avisos");
  await insert(guardianReview.blockedEventKey,"BLOCKED",guardianReview.blockedAt,row.faceHash,true);
  await insert(guardianReview.validatedEventKey,"VALIDATED",guardianReview.validatedAt,row.faceHash,true);
  assert.equal(await blocked(),true,"pendientes de resolución");
  await change(guardianReview.blockedEventKey,false);
  assert.equal(await blocked(),true,"solo uno resuelto");
  await change(guardianReview.validatedEventKey,false);
  assert.equal(await blocked(),false);
  const providerDecision = { ...decision, source:"AUCO", actorId:undefined, attributed:undefined };
  const portalDecision = { ...decision, guardianPortalReview:true };
  assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,portalDecision),false);
  for (const patch of [
    { actorId:undefined }, { attributed:undefined }, { guardianReview:undefined }, { guardianPortalReview:false },
    { centralPortalReview:true }, { source:"AUCO",actorId:undefined,attributed:undefined },
  ]) assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,{...portalDecision,...patch}),true);
  assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,providerDecision),false);
  for (const patch of [
    { actorId:42 }, { attributed:true }, { guardianReview:undefined }, { guardianReview:null },
    { source:"OTRO" },
  ]) assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,{...providerDecision,...patch}),true);

  const unknown = record.digest("otro aviso");
  await insert(unknown,"APPROVED",guardianReview.validatedAt+1);
  assert.equal(await blocked(),true,"un aviso adicional bloquea aunque no requiera revisión");
  assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,providerDecision),true);
  assert.equal(await evidence.hasAlerts(adapter,row,undefined,undefined,portalDecision),true);
  await db.query('DELETE FROM public."AucoWebhookInbox" WHERE "eventKey"=$1',[unknown]);
  assert.equal(await blocked(),false);
  await db.query('UPDATE public."AucoWebhookInbox" SET "receivedAt"="receivedAt"+interval \'1 millisecond\' WHERE "eventKey"=$1',[guardianReview.validatedEventKey]);
  assert.equal(await blocked(),true,"cambió la marca temporal del aviso");
  await db.query('UPDATE public."AucoWebhookInbox" SET "receivedAt"=$2 WHERE "eventKey"=$1',[guardianReview.validatedEventKey,new Date(guardianReview.validatedAt)]);
  assert.equal(await blocked(),false);
  const docHash = record.digest("document:TEST-ONLY");
  const docRow = {...row,docHash};
  await insert(unknown,"BLOCKED",guardianReview.validatedAt+1,docHash,true,"document",null);
  assert.equal(await evidence.hasAlerts(adapter,docRow,undefined,undefined,decision),true,"alerta de documento");
  assert.equal(await evidence.hasAlerts(adapter,docRow,undefined,undefined,providerDecision),true);
});
