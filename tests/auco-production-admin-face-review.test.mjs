import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const record = await jiti.import("../lib/auco/record.ts");
const evidence = await jiti.import("../lib/auco/evidence.ts");
const hooks = await jiti.import("../lib/auco/production-webhook.ts");
const errors = await jiti.import("../lib/credit-approval-errors.ts");

test("la revisión administrativa vincula la decisión actual a un único folio sin fabricar avisos", async t => {
  const previousKey = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = crypto.randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (previousKey === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = previousKey;
    await db.close();
  });
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.waitReady;
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, estado text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      imei text, payload jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz,
      "closedReason" text, "closedAt" timestamptz, "updatedAt" timestamptz DEFAULT now(), "withdrawalRequestedAt" timestamptz);
    CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
    CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
    CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
  `);
  for (const filename of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + filename, import.meta.url), "utf8"));
  }
  const adapter = db => ({ async $queryRawUnsafe(sql, ...params) { return (await db.query(sql, params)).rows; } });
  const prisma = { ...adapter(db), $transaction: fn => db.transaction(tx => fn(adapter(tx))) };
  const current = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const actor = 22, id = 17, code = "B".repeat(16), old = "A".repeat(16), faceHash = record.digest("veriface:" + code);
  const previousFaceHash = record.digest("veriface:" + old), providerDigest = record.digest("decisión actual"), pastDigest = record.digest("decisión previa");
  const documentNumber = "1000000000", fullName = "CLIENTE DE PRUEBA", phone = "+573000000000", email = "synthetic@example.com";
  const reason = "Revisión presencial del resultado manual";
  const payload = { clienteDocumento: documentNumber, clienteNombre: fullName, clienteTelefono: phone.slice(3) };
  const seal = { checksum: record.digest("condiciones"), snapshot: { documento: documentNumber, folio: "MOCK-FOLIO" } };
  let receipt, locked = false, currentProof, duringAuthorization, rechecks = 0;
  const notices = () => db.query('SELECT * FROM "AucoWebhookInbox" ORDER BY "eventKey"');
  function insertNotice(hash, status, eventKey, needsReview = true) {
    return db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
      VALUES ($1,'veriface',$2,$3,true,$4)`, [eventKey, hash, status, needsReview]);
  }
  async function setup(state = "BLOCKED", elapsed = 10000, firstInvitation = false, alternate = false) {
    await db.exec('TRUNCATE "CreditoBorrador","AucoFactoryProcess","AucoFactoryAudit","AucoWebhookInbox"');
    locked = false; currentProof = providerDigest; duringAuthorization = undefined; rechecks = 0;
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId",estado,"currentStep","clienteDocumento",imei,payload)
      VALUES ($1,1,1,'ABIERTO',4,$2,'123456789012345',$3)`, [id, documentNumber, payload]);
    const draft = (await db.query('SELECT * FROM "CreditoBorrador"')).rows[0];
    const [base] = (await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1) RETURNING *',[id])).rows;
    const startedAt = Date.now() - elapsed;
    const baseReceipt = { actorId: 1, channel: "whatsapp", startedAt, contactAuthorizedAt: startedAt,
      fingerprint: record.fingerprint(draft), snapshot: { ...payload, financialTermsSeal: seal, aucoFolio: "MOCK-FOLIO" },
      documentNumber, fullName, phone, email };
    receipt = { ...baseReceipt, face: code };
    if (firstInvitation && alternate) {
      const authorizedPhone = "+573000000009";
      receipt.destination = { phone: authorizedPhone, reference: base.processUuid, changes: [],
        initialAuthorization: { actorId: baseReceipt.actorId, at: startedAt, registeredPhone: phone,
          authorizedPhone, sameCustomer: true, destinationProof: record.digest("prueba del destino inicial") } };
    }
    if (!firstInvitation) {
      const prior = record.sealReceipt({ ...base, state: "BLOCKED", revision: 3 }, { ...baseReceipt, face: old });
      receipt = { ...receipt, destination: { phone, reference: crypto.randomUUID(), changes: [] },
        faceRestart: { manualMismatch: { digest: pastDigest }, actorId: actor, at: startedAt,
          previousRevision: 3, previousReference: base.processUuid, previousFaceHash, previousSealed: prior } };
    }
    const revision = firstInvitation ? 3 : 6;
    const row = { ...base, state, revision, faceHash };
    await db.query('UPDATE "AucoFactoryProcess" SET state=$1,revision=$2,"faceHash"=$3,sealed=$4', [state, revision, faceHash, record.sealReceipt(row, receipt)]);
    const states = firstInvitation ? ["FACE_RESERVED","FACE_PENDING",state]
      : ["FACE_RESERVED","FACE_PENDING","BLOCKED","FACE_RESERVED","FACE_PENDING",state];
    for (const [index, phase] of states.entries()) {
      await db.query('INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,$2,$3)', [id,index+1,phase]);
    }
  }

  const api = { async inspectManualMismatchRestart(input, contactAt) {
    assert.equal(input.code, code);
    assert.equal(input.documentNumber, documentNumber);
    assert.equal(input.name, fullName);
    assert.equal(input.reference, receipt.destination?.reference ?? (await current()).processUuid);
    assert.equal(input.phone, receipt.destination?.phone ?? receipt.phone);
    assert.equal(contactAt, receipt.contactAuthorizedAt);
    return currentProof;
  } };
  const dependencies = {
    "server-only": {}, "node:crypto": crypto, "node:util": { isDeepStrictEqual },
    "@/lib/prisma": { default: prisma }, "@/lib/credit-amortization-contract": { readFinancingTermsSeal: input => input },
    "@/lib/credit-approval-errors": errors, "@/lib/firmaseguro-storage": { async tryAcquireSolicitudOperationLock() {
      if (locked) return null;
      locked = true;
      return { async release() { locked = false; } };
    } },
    "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
    "./draft": { async prepare() { return { snapshot: receipt.snapshot, fingerprint: receipt.fingerprint,
      signer: { phone, identification: documentNumber, name: fullName, email } }; } },
    "./evidence": evidence, "./record": record, "./production-webhook": hooks,
    "./server": { async confirmOrganization() { await duringAuthorization?.(); },
      async recheckAucoReview(draftId, reviewer) {
        assert.equal(draftId,id); assert.equal(reviewer,actor); assert.equal(locked,false);
        const row = await current(), value = record.openReceipt(row);
        assert.equal(row.state,"FACE_APPROVED");
        assert.equal(value.administrativeFace.actorId,actor);
        assert.equal(value.administrativeFace.reason,reason);
        assert.equal(value.administrativeFace.digest,providerDigest);
        assert.equal(value.administrativeFace.sourceRevision,receipt.faceRestart ? 6 : 3);
        assert.equal(value.identityAt,value.administrativeFace.reviewedAt);
        assert.equal(record.matchesAdministrativeFace(row,value,providerDigest),true);
        rechecks++;
        return { state:"FACE_APPROVED" };
      } },
  };
  const output = {};
  const source = readFileSync(new URL("../lib/auco/admin-face-review.ts",import.meta.url),"utf8");
  const js = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  runInNewContext(js,{ exports:output,process,Buffer,Date,Error,require(name) {
    assert.ok(Object.hasOwn(dependencies,name),name); return dependencies[name];
  } });
  const inspect = () => output.inspectAucoAdministrativeReview(id,actor);
  const confirm = (proof, reviewedCode = code, reviewer = actor, why = reason) =>
    output.confirmAucoAdministrativeReview(id,reviewer,proof,reviewedCode,why);

  for (const state of ["BLOCKED","REVIEW"]) {
    await setup(state);
    const offer = await inspect();
    assert.equal(offer.available,true); assert.equal(offer.suffix,phone.slice(-4));
    await assert.rejects(confirm(offer.proof,old),/evidencia cambió/);
    await assert.rejects(confirm(offer.proof,code,actor+1),/evidencia cambió/);
    await assert.rejects(confirm(offer.proof,code,actor,"Corto"),/evidencia cambió/);
    currentProof = record.digest("respuesta diferente");
    await assert.rejects(confirm(offer.proof),/evidencia cambió/);
    currentProof = providerDigest;
    assert.equal((await current()).state,state);
    assert.equal(rechecks,0);
    assert.equal((await confirm(offer.proof)).state,"FACE_APPROVED");
    assert.equal(rechecks,1);
    assert.equal((await notices()).rows.length,0);
    assert.equal((await current()).revision,7);
    assert.equal((await inspect()).available,false);
    await assert.rejects(confirm(offer.proof),/evidencia cambió/);
    assert.equal(rechecks,1);
  }
  await setup("BLOCKED",10000,true,true);
  const alternateOffer = await inspect();
  assert.equal(alternateOffer.available,true);
  assert.equal(alternateOffer.suffix,"0009");
  await confirm(alternateOffer.proof);
  const alternateRow = await current(), alternateReceipt = record.openReceipt(alternateRow);
  assert.equal(record.matchesAdministrativeFace(alternateRow,alternateReceipt,providerDigest),true);
  assert.equal(alternateReceipt.phone,phone);
  assert.equal(record.matchesAdministrativeFace(alternateRow,{...alternateReceipt,destination:{...alternateReceipt.destination,
    initialAuthorization:{...alternateReceipt.destination.initialAuthorization,actorId:99}}},providerDigest),false);

  await setup();
  await insertNotice(faceHash,"VALIDATED",hooks.manualFaceKey(faceHash));
  const offer = await inspect();
  assert.equal(offer.available,true);
  await confirm(offer.proof);
  assert.equal((await notices()).rows.length,1);
  assert.equal((await notices()).rows[0].needsReview,false);

  for (const state of ["BLOCKED","REVIEW"]) {
    await setup(state,10000,true);
    if (state === "REVIEW") await insertNotice(faceHash,"VALIDATED",hooks.manualFaceKey(faceHash));
    const first = await inspect();
    assert.equal(first.available,true);
    await confirm(first.proof);
    assert.equal((await current()).revision,4);
    assert.equal(rechecks,1);
    assert.equal((await notices()).rows.length,state === "REVIEW" ? 1 : 0);
    assert.ok((await notices()).rows.every(item => !item.needsReview));
    assert.equal((await inspect()).available,false);
  }
  await setup("BLOCKED",10000,true);
  await insertNotice(faceHash,"INVALIDATED",record.digest("invalidación primera invitación"));
  assert.equal((await inspect()).available,false);

  for (const hash of [faceHash, previousFaceHash]) {
    await setup();
    const offer = await inspect();
    duringAuthorization = () => insertNotice(hash,"INVALIDATED",record.digest("alerta tardía:"+hash));
    await assert.rejects(confirm(offer.proof),/evidencia cambió/);
    assert.equal((await current()).state,"BLOCKED");
    assert.equal(rechecks,0);
    assert.equal((await inspect()).available,false);
  }
  await setup();
  await insertNotice(faceHash,"VALIDATED",record.digest("aviso no canónico"));
  assert.equal((await inspect()).available,false);
  await setup();
  currentProof = null;
  assert.equal((await inspect()).available,false);
  await setup("BLOCKED",86_400_001);
  assert.equal((await inspect()).available,false);
});
