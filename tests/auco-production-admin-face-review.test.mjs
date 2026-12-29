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
  const documentNumber = "1000000000", fullName = "CLIENTE DE PRUEBA", phone = "+573000000000", email = "synthetic@demo.local";
  const reason = "Revisión presencial del resultado manual";
  const payload = { clienteDocumento: documentNumber, clienteNombre: fullName, clienteTelefono: phone.slice(3) };
  const seal = { checksum: record.digest("condiciones"), snapshot: { documento: documentNumber, folio: "MOCK-FOLIO" } };
  let receipt, locked = false, currentProof, portalProof, portalReads = 0, guardianPortalProof, guardianPortalReads = 0,
    duringAuthorization, rechecks = 0;
  const notices = () => db.query('SELECT * FROM "AucoWebhookInbox" ORDER BY "eventKey"');
  function insertNotice(hash, status, eventKey, needsReview = true) {
    return db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
      VALUES ($1,'veriface',$2,$3,true,$4)`, [eventKey, hash, status, needsReview]);
  }
  async function setup(state = "BLOCKED", elapsed = 10000, firstInvitation = false, alternate = false, byEmail = false) {
    await db.exec('TRUNCATE "CreditoBorrador","AucoFactoryProcess","AucoFactoryAudit","AucoWebhookInbox"');
    locked = false; currentProof = providerDigest; portalProof = null; portalReads = 0; duringAuthorization = undefined; rechecks = 0;
    guardianPortalProof = null; guardianPortalReads = 0;
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId",estado,"currentStep","clienteDocumento",imei,payload)
      VALUES ($1,1,1,'ABIERTO',4,$2,'123456789012345',$3)`, [id, documentNumber, payload]);
    const draft = (await db.query('SELECT * FROM "CreditoBorrador"')).rows[0];
    const [base] = (await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1) RETURNING *',[id])).rows;
    const startedAt = Date.now() - elapsed;
    const baseReceipt = { actorId: 1, channel: "whatsapp", startedAt, contactAuthorizedAt: startedAt,
      fingerprint: record.fingerprint(draft), snapshot: { ...payload, financialTermsSeal: seal, aucoFolio: "MOCK-FOLIO" },
      documentNumber, fullName, phone, email };
    if (byEmail) baseReceipt.signatureDelivery = {
      channel: "email", actorId: baseReceipt.actorId, authorizedAt: startedAt,
      sourceRevision: base.revision, email, registeredPhone: phone, proof: record.emailSignatureOfferProof(base,phone,email),
    };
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

  const api = { async inspectManualMismatchRestart(input, contactAt, attributed) {
    assert.equal(attributed, true);
    assert.equal(input.code, code);
    assert.equal(input.documentNumber, documentNumber);
    assert.equal(input.name, fullName);
    assert.equal(input.reference, receipt.destination?.reference ?? (await current()).processUuid);
    assert.equal(input.phone, receipt.destination?.phone ?? receipt.phone);
    assert.equal(contactAt, receipt.contactAuthorizedAt);
    return currentProof;
  }, async inspectCentralPortalValidatedMismatch(input, contactAt) {
    portalReads++;
    assert.equal(input.code, code);
    assert.equal(input.documentNumber, documentNumber);
    assert.equal(input.name, fullName);
    assert.equal(input.reference, receipt.destination?.reference ?? (await current()).processUuid);
    assert.equal(input.phone, receipt.destination?.phone ?? receipt.phone);
    assert.equal(contactAt, receipt.contactAuthorizedAt);
    assert.equal(receipt.faceRestart, undefined);
    return portalProof;
  }, async inspectGuardianManualFace(input, contactAt, noticeAt, blockedKey, validatedKey) {
    assert.equal(input.code, code);
    assert.equal(input.documentNumber, documentNumber);
    assert.equal(contactAt, receipt.contactAuthorizedAt);
    assert.ok(noticeAt >= contactAt);
    assert.equal(blockedKey, record.digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"));
    assert.equal(validatedKey, record.digest("finser.auco.manual-face-alert.v1:"+faceHash));
    return currentProof;
  }, async inspectGuardianPortalFace(input, contactAt, noticeAt, blockedKey, validatedKey) {
    guardianPortalReads++;
    assert.equal(input.code, code);
    assert.equal(input.documentNumber, documentNumber);
    assert.equal(input.name, fullName);
    assert.equal(input.phone, receipt.destination?.phone ?? receipt.phone);
    assert.equal(input.reference, receipt.destination?.reference ?? (await current()).processUuid);
    assert.equal(contactAt, receipt.contactAuthorizedAt);
    assert.ok(noticeAt >= contactAt);
    assert.equal(blockedKey, record.digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"));
    assert.equal(validatedKey, record.digest("finser.auco.manual-face-alert.v1:"+faceHash));
    return guardianPortalProof;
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
        const namedPortal = currentProof === null && portalProof !== null;
        assert.equal(value.administrativeFace.attributed,namedPortal ? undefined : true);
        assert.equal(value.administrativeFace.centralPortalReview,namedPortal ? true : undefined);
        assert.equal(value.administrativeFace.guardianPortalReview,
          currentProof === null && guardianPortalProof !== null ? true : undefined);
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
  await setup("REVIEW",10000,true,false,true);
  const emailOffer = await inspect();
  assert.equal(emailOffer.signatureChannel,"email");
  assert.equal(JSON.stringify(emailOffer).includes(email),false);
  await confirm(emailOffer.proof);
  assert.equal(record.matchesEmailSignatureDelivery(await current(),record.openReceipt(await current())),true);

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

  // A previous Guardian block followed by a current manual validation only
  // offers a decision after an independent live biometric proof. Central must
  // explicitly acknowledge the two checked signals.
  async function guardianSetup() {
    await setup("REVIEW",10000,true);
    await insertNotice(faceHash,"BLOCKED",record.digest("finser.auco.blocked-face-alert.v1:"+faceHash+":1"));
    await insertNotice(faceHash,"VALIDATED",record.digest("finser.auco.manual-face-alert.v1:"+faceHash));
    await db.query(`UPDATE "AucoWebhookInbox" SET "receivedAt"=CASE WHEN status='BLOCKED' THEN now()-interval '2 seconds' ELSE now()-interval '1 second' END`);
  }
  await guardianSetup();
  const guardianOffer = await inspect();
  assert.equal(guardianOffer.guardianReview,true);
  await assert.rejects(confirm(guardianOffer.proof),/evidencia cambió/);
  await assert.rejects(output.confirmAucoAdministrativeReview(id,actor,guardianOffer.proof,code,reason,true,true),/evidencia cambió/);
  assert.equal(rechecks,0);
  assert.ok((await notices()).rows.every(item=>item.needsReview));
  assert.equal((await output.confirmAucoAdministrativeReview(id,actor,guardianOffer.proof,code,reason,true)).state,"FACE_APPROVED");
  assert.equal(rechecks,1);
  assert.equal((await notices()).rows.length,2);
  assert.ok((await notices()).rows.every(item=>!item.needsReview));
  const reviewed = record.openReceipt(await current());
  assert.equal(reviewed.administrativeFace.guardianReview.validatedEventKey,record.digest("finser.auco.manual-face-alert.v1:"+faceHash));
  await guardianSetup();
  const staleGuardian = await inspect();
  await insertNotice(faceHash,"INVALIDATED",record.digest("invalidación después de decisión"));
  await assert.rejects(output.confirmAucoAdministrativeReview(id,actor,staleGuardian.proof,code,reason,true),/evidencia cambió/);
  assert.equal(rechecks,0);
  // AUCO is the source of a current, successfully validated manual decision.
  // No local reviewer is attributed when the authenticated notice triggers it.
  await guardianSetup();
  const pending = await current();
  const eventKey = hooks.guardianManualFaceKey(faceHash);
  assert.equal(await output.resumeGuardianFromAuco(pending,record.digest("otro evento")),null);
  const automatic = await output.resumeGuardianFromAuco(pending,eventKey);
  assert.equal(automatic.row.state,"FACE_APPROVED");
  assert.equal(automatic.row.sealed,(await current()).sealed);
  assert.equal(automatic.receipt.administrativeFace.source,"AUCO");
  assert.equal(automatic.receipt.administrativeFace.actorId,undefined);
  assert.equal(automatic.receipt.administrativeFace.attributed,undefined);
  assert.ok((await notices()).rows.every(item=>!item.needsReview));
  assert.equal(await evidence.hasAlerts(prisma,automatic.row,undefined,undefined,automatic.receipt.administrativeFace),false);
  assert.equal(await output.resumeGuardianFromAuco(pending,eventKey),null);

  // Distributed photos and the reviewed Guardian device association require
  // distinct, explicit confirmation of portal acceptance. Neither an automatic
  // retry nor an acknowledgement intended for simpler Guardian cases suffices.
  async function guardianPortalSetup() {
    await guardianSetup();
    currentProof = null;
    guardianPortalProof = providerDigest;
  }
  await guardianPortalSetup();
  const heldGuardian = await current();
  assert.equal(await output.resumeGuardianFromAuco(heldGuardian,eventKey),null);
  assert.equal(guardianPortalReads,0);
  const portalGuardianOffer = await inspect();
  assert.equal(portalGuardianOffer.available,true);
  assert.equal(portalGuardianOffer.guardianReview,true);
  assert.equal(portalGuardianOffer.guardianPortalReview,true);
  assert.equal(portalGuardianOffer.centralPortalReview,undefined);
  assert.equal(guardianPortalReads,1);
  assert.equal(await output.resumeGuardianFromAuco(heldGuardian,eventKey),null);
  assert.equal(guardianPortalReads,1);
  const confirmGuardianPortal = (proof, reviewedCode=code, reviewer=actor, alertAck=true, portalAck=true) =>
    output.confirmAucoAdministrativeReview(id,reviewer,proof,reviewedCode,reason,alertAck,portalAck);
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof,code,actor,false,true),/evidencia cambió/);
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof,code,actor,true,false),/evidencia cambió/);
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof,old),/evidencia cambió/);
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof,code,actor+1),/evidencia cambió/);
  currentProof = providerDigest;
  // Even identical digests are not interchangeable between proof modes.
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof,code,actor,true,false),/evidencia cambió/);
  currentProof = null;
  guardianPortalProof = record.digest("nuevo resultado Guardian");
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof),/evidencia cambió/);
  guardianPortalProof = providerDigest;
  assert.equal((await confirmGuardianPortal(portalGuardianOffer.proof)).state,"FACE_APPROVED");
  const guardianPortalRow = await current(), guardianPortalReceipt = record.openReceipt(guardianPortalRow);
  assert.equal(guardianPortalReceipt.administrativeFace.guardianPortalReview,true);
  assert.equal(guardianPortalReceipt.administrativeFace.actorId,actor);
  assert.equal(guardianPortalReceipt.administrativeFace.attributed,true);
  assert.equal(guardianPortalReceipt.administrativeFace.source,undefined);
  assert.equal(guardianPortalReceipt.administrativeFace.guardianReview.validatedEventKey,eventKey);
  assert.equal(guardianPortalRow.revision,4);
  assert.equal((await notices()).rows.length,2);
  assert.ok((await notices()).rows.every(item=>!item.needsReview));
  assert.equal(rechecks,1);
  assert.equal(await output.resumeGuardianFromAuco(heldGuardian,eventKey),null);
  await assert.rejects(confirmGuardianPortal(portalGuardianOffer.proof),/evidencia cambió/);

  await guardianPortalSetup();
  const stalePortalGuardian = await inspect();
  await insertNotice(faceHash,"INVALIDATED",record.digest("invalidación durante revisión de capturas"));
  await assert.rejects(confirmGuardianPortal(stalePortalGuardian.proof),/evidencia cambió/);
  assert.equal(rechecks,0);
  assert.equal((await inspect()).available,false);

  await guardianPortalSetup();
  const racingPortalGuardian = await inspect();
  duringAuthorization = () => insertNotice(faceHash,"INVALIDATED",record.digest("invalidación antes de guardar capturas"));
  await assert.rejects(confirmGuardianPortal(racingPortalGuardian.proof),/evidencia cambió/);
  assert.equal((await current()).state,"REVIEW");
  assert.equal(rechecks,0);
  assert.ok((await notices()).rows.every(item=>item.needsReview));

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

  // If AUCO omits both its manual webhook and reviewer, only a named Central
  // review of the original invitation may record the exact live portal proof.
  async function portalSetup(elapsed = 10000, firstInvitation = true) {
    await setup("BLOCKED",elapsed,firstInvitation);
    currentProof = null;
    portalProof = providerDigest;
  }
  await portalSetup();
  const portalOffer = await inspect();
  assert.equal(portalOffer.available,true);
  assert.equal(portalOffer.centralPortalReview,true);
  assert.equal(portalOffer.guardianReview,undefined);
  assert.equal(portalReads,1);
  assert.equal(await output.resumeGuardianFromAuco(await current()),null);
  assert.equal(portalReads,1);
  await assert.rejects(confirm(portalOffer.proof,old),/evidencia cambió/);
  await assert.rejects(confirm(portalOffer.proof,code,actor+1),/evidencia cambió/);
  await assert.rejects(confirm("0000000000000."+portalOffer.proof.split(".")[1]),/evidencia cambió/);
  // The proof binds the specific review mode, even if the digest coincides.
  currentProof = providerDigest;
  await assert.rejects(confirm(portalOffer.proof),/evidencia cambió/);
  currentProof = null;
  portalProof = record.digest("otra respuesta del proveedor");
  await assert.rejects(confirm(portalOffer.proof),/evidencia cambió/);
  portalProof = providerDigest;
  assert.equal((await confirm(portalOffer.proof)).state,"FACE_APPROVED");
  const portalRow = await current(), portalReceipt = record.openReceipt(portalRow);
  assert.equal(portalRow.revision,4);
  assert.equal(portalReceipt.administrativeFace.centralPortalReview,true);
  assert.equal(portalReceipt.administrativeFace.attributed,undefined);
  assert.equal(portalReceipt.administrativeFace.actorId,actor);
  assert.equal(portalReceipt.administrativeFace.reason,reason);
  assert.equal((await notices()).rows.length,0);
  assert.equal(rechecks,1);
  await assert.rejects(confirm(portalOffer.proof),/evidencia cambió/);

  await portalSetup();
  const latePortalOffer = await inspect();
  await insertNotice(faceHash,"VALIDATED",hooks.manualFaceKey(faceHash));
  await assert.rejects(confirm(latePortalOffer.proof),/evidencia cambió/);
  assert.equal((await inspect()).available,false);
  assert.equal(rechecks,0);

  await portalSetup();
  const racePortalOffer = await inspect();
  duringAuthorization = () => insertNotice(faceHash,"INVALIDATED",record.digest("aviso durante revisión en portal"));
  await assert.rejects(confirm(racePortalOffer.proof),/evidencia cambió/);
  assert.equal((await current()).state,"BLOCKED");
  assert.equal(rechecks,0);

  await portalSetup(86_400_001);
  assert.equal((await inspect()).available,false);
  assert.equal(portalReads,0);
  await portalSetup(10000,false);
  assert.equal((await inspect()).available,false);
  assert.equal(portalReads,0);

  // A separate nominal action confirms a reported contact without replacing
  // the approved invitation, creating a second face, or inventing its date.
  const actualPhone="+573000000009";
  const contactDigest=record.digest("prueba de aprobación del contacto activo");
  let reportedPhone=actualPhone, contactProof=contactDigest, contactReads=0, contactRechecks=0, manualContactAt;
  async function setupContact(byEmail = false) {
    await setup("REVIEW",10_000,true,false,byEmail);
    const row=await current();
    const event=record.digest(JSON.stringify(["auco-v1","veriface",row.faceHash,"APPROVED",true,"",false]));
    await insertNotice(row.faceHash,"APPROVED",event,false);
    reportedPhone=actualPhone; contactProof=contactDigest; contactReads=0; contactRechecks=0;
    return {row,prior:record.openReceipt(row)};
  }
  const contactDependencies={...dependencies,"./client":{createAucoCreditClient:()=>({
    async inspectValidatedContactMismatch(input,contactAt,noticeAt,nameParts) {
      contactReads++;
      assert.equal(input.code,code);
      assert.equal(input.reference,(await current()).processUuid);
      assert.equal(input.phone,phone);
      assert.equal(input.documentNumber,documentNumber);
      assert.equal(input.name,fullName);
      assert.equal(input.channel,"whatsapp");
      assert.equal(contactAt,receipt.contactAuthorizedAt);
      assert.equal(noticeAt,manualContactAt);
      assert.deepEqual(nameParts,record.finalFaceNameParts(receipt.snapshot,fullName));
      return {phone:reportedPhone,digest:contactProof};
    },
    async inspectApprovedContactMismatch(input,contactAt,noticeAt) {
      assert.equal(manualContactAt,undefined);
      contactReads++;
      assert.equal(input.code,code);
      assert.equal(input.reference,(await current()).processUuid);
      assert.equal(input.phone,phone);
      assert.equal(input.documentNumber,documentNumber);
      assert.equal(contactAt,receipt.contactAuthorizedAt);
      assert.equal(noticeAt,await evidence.finalFaceNoticeAt(prisma,await current()));
      return {phone:reportedPhone,digest:contactProof,approvedAt:contactAt+1000};
    },
    createFace(){assert.fail("No se crea otra validación")},
  })},"./server":{
    async confirmOrganization(){await duringAuthorization?.()},
    async recheckAucoReview(draftId,reviewer){
      assert.equal(draftId,id); assert.equal(reviewer,actor); assert.equal(locked,false);
      const row=await current(), value=record.openReceipt(row);
      assert.equal(row.state,"FACE_APPROVED");
      assert.equal(row.docHash,null);
      assert.equal(value.identityAt,manualContactAt??value.contactAuthorizedAt+1000);
      assert.equal(value.contactAuthorizedAt,receipt.contactAuthorizedAt);
      assert.equal(value.phone,phone);
      assert.equal(value.destination.phone,actualPhone);
      assert.equal(value.destination.reference,row.processUuid);
      assert.equal(value.destination.approvedReconciliation.actorId,actor);
      assert.equal(value.destination.approvedReconciliation.reason,reason);
      assert.equal(value.destination.approvedReconciliation.previousPhone,phone);
      assert.ok(value.destination.approvedReconciliation.at>=value.identityAt);
      if (manualContactAt!==undefined) {
        assert.equal(value.destination.approvedReconciliation.manualValidation,true);
        assert.equal(value.finalFace,undefined);
        assert.equal(value.administrativeFace.source,"AUCO_VALIDATED");
        assert.equal(value.administrativeFace.reviewedAt,manualContactAt);
        assert.equal(record.matchesAdministrativeFace(row,value,contactDigest),true);
        assert.equal(await evidence.hasAlerts(prisma,row,undefined,undefined,value.administrativeFace),false);
      } else {
        assert.equal(value.destination.approvedReconciliation.manualValidation,undefined);
        assert.equal(record.matchesFinalFace(row,value,value.finalFace),true);
      }
      contactRechecks++;
      return {state:"FACE_APPROVED",message:"Identidad aprobada"};
    }
  }};
  const contactOutput={};
  const contactJs=ts.transpileModule(readFileSync(new URL("../lib/auco/approved-contact.ts",import.meta.url),"utf8"),
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  runInNewContext(contactJs,{exports:contactOutput,process,Buffer,Date,Error,require(name){
    assert.ok(Object.hasOwn(contactDependencies,name),name); return contactDependencies[name];
  }});
  const contactInspect=()=>contactOutput.inspectAucoApprovedContact(id,actor);
  const contactConfirm=(proof,number=actualPhone.slice(3),reviewer=actor)=>contactOutput.confirmAucoApprovedContact(id,reviewer,proof,number,reason);

  await setupContact(true);
  const emailContact=await contactInspect();
  assert.equal(emailContact.signatureChannel,"email");
  assert.equal(JSON.stringify(emailContact).includes(email),false);
  await contactConfirm(emailContact.proof);
  assert.equal(record.matchesEmailSignatureDelivery(await current(),record.openReceipt(await current())),true);

  const {row:before,prior}=await setupContact();
  const contactOffer=await contactInspect();
  assert.equal(contactOffer.available,true);
  assert.equal(contactOffer.signatureChannel,undefined);
  assert.equal(contactOffer.suffix,"0009");
  assert.equal(contactOffer.registeredSuffix,"0000");
  assert.equal(JSON.stringify(contactOffer).includes(actualPhone),false);
  assert.equal(JSON.stringify(contactOffer).includes(contactDigest),false);
  await assert.rejects(contactConfirm(contactOffer.proof,"3000000008"),/cambió/);
  await assert.rejects(contactConfirm(contactOffer.proof,actualPhone.slice(3),actor+1),/cambió/);
  reportedPhone="+573000000008";
  await assert.rejects(contactConfirm(contactOffer.proof),/cambió/);
  reportedPhone=actualPhone; contactProof=record.digest("aprobación modificada");
  await assert.rejects(contactConfirm(contactOffer.proof),/cambió/);
  contactProof=contactDigest;
  assert.deepEqual(await current(),before);
  const confirmed=await Promise.allSettled([contactConfirm(contactOffer.proof),contactConfirm(contactOffer.proof)]);
  assert.equal(confirmed.filter(result=>result.status==="fulfilled").length,1);
  assert.equal(contactRechecks,1);
  const reconciledRow=await current(), reconciled=record.openReceipt(reconciledRow);
  assert.equal(reconciled.destination.approvedReconciliation.previousSealed,before.sealed);
  assert.deepEqual(reconciled.snapshot,prior.snapshot);
  assert.equal(reconciled.fingerprint,prior.fingerprint);
  assert.equal(reconciledRow.faceHash,before.faceHash);
  assert.deepEqual((await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows.map(r=>r.state),
    ["FACE_RESERVED","FACE_PENDING","REVIEW","FACE_APPROVED"]);
  assert.equal((await notices()).rows.length,1);
  assert.equal((await contactInspect()).available,false);
  await assert.rejects(contactConfirm(contactOffer.proof),/cambió/);
  assert.equal(contactRechecks,1);
  const invalidDecision={...reconciled,destination:{...reconciled.destination,
    approvedReconciliation:{...reconciled.destination.approvedReconciliation,at:reconciled.identityAt-1}}};
  assert.equal(record.matchesFinalFace(reconciledRow,invalidDecision,reconciled.finalFace),false);

  const late=await setupContact();
  const lateOffer=await contactInspect();
  duringAuthorization=()=>insertNotice(faceHash,"INVALIDATED",record.digest("invalidación posterior al contacto"));
  await assert.rejects(contactConfirm(lateOffer.proof),/cambió/);
  assert.deepEqual(await current(),late.row);
  assert.equal(contactRechecks,0);
  assert.equal((await contactInspect()).available,false);
  assert.ok(contactReads>0);

  // One initial invitation, a generic block and a subsequent manual decision.
  // Set both delivery times explicitly so PostgreSQL never ties their order.
  async function setupValidatedContact({byEmail=false,elapsed=10_000}={}) {
    await setup("REVIEW",elapsed,true,false,byEmail);
    const row=await current();
    reportedPhone=actualPhone; contactProof=contactDigest; contactReads=0; contactRechecks=0;
    const keys=evidence.providerValidatedNoticeKeys(row);
    manualContactAt=receipt.contactAuthorizedAt+3000;
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview","receivedAt") VALUES
      ($1,'veriface',$3,'BLOCKED',true,true,$4),($2,'veriface',$3,'VALIDATED',true,true,$5)`,
      [keys[1],keys[3],faceHash,new Date(manualContactAt-1000),new Date(manualContactAt)]);
    return {row,prior:record.openReceipt(row),events:(await notices()).rows};
  }

  await setupValidatedContact({byEmail:true});
  assert.equal((await contactInspect()).available,false);
  await setupValidatedContact({elapsed:86_400_001});
  assert.equal((await contactInspect()).available,false);
  for (const change of [
    `DELETE FROM "AucoWebhookInbox" WHERE status='BLOCKED'`,
    `UPDATE "AucoWebhookInbox" SET "receivedAt"="receivedAt"-interval '2 seconds' WHERE status='VALIDATED'`,
    `UPDATE "AucoWebhookInbox" SET finished=false WHERE status='BLOCKED'`,
    `UPDATE "AucoWebhookInbox" SET "needsReview"=false WHERE status='VALIDATED'`,
    `UPDATE "AucoWebhookInbox" SET "eventKey"=repeat('f',64) WHERE status='BLOCKED'`,
  ]) {
    await setupValidatedContact();
    await db.exec(change);
    assert.equal((await contactInspect()).available,false,change);
  }
  await setupValidatedContact();
  await insertNotice(faceHash,"BLOCKED",record.digest("alerta adicional"));
  assert.equal((await contactInspect()).available,false);
  assert.equal(contactRechecks,0);

  const racing=await setupValidatedContact();
  const racingOffer=await contactInspect();
  assert.equal(racingOffer.manualValidation,true);
  duringAuthorization=()=>insertNotice(faceHash,"INVALIDATED",record.digest("alerta posterior a la revisión manual"));
  await assert.rejects(contactConfirm(racingOffer.proof),/cambió/);
  assert.deepEqual(await current(),racing.row);
  assert.equal(contactRechecks,0);
  assert.equal((await notices()).rows.filter(event=>event.needsReview).length,3);

  const original=await setupValidatedContact();
  const manualContact=await contactInspect();
  assert.equal(manualContact.available,true);
  assert.equal(manualContact.manualValidation,true);
  assert.equal(manualContact.suffix,actualPhone.slice(-4));
  assert.equal(manualContact.registeredSuffix,phone.slice(-4));
  assert.equal(JSON.stringify(manualContact).includes(actualPhone),false);
  assert.equal(JSON.stringify(manualContact).includes(contactDigest),false);
  await assert.rejects(contactConfirm(manualContact.proof,"3000000008"),/cambió/);
  await assert.rejects(contactConfirm(manualContact.proof,actualPhone.slice(3),actor+1),/cambió/);
  reportedPhone="+573000000008";
  await assert.rejects(contactConfirm(manualContact.proof),/cambió/);
  reportedPhone=actualPhone; contactProof=pastDigest;
  await assert.rejects(contactConfirm(manualContact.proof),/cambió/);
  contactProof=contactDigest;
  assert.deepEqual(await current(),original.row);
  assert.deepEqual((await notices()).rows,original.events);
  assert.equal(contactRechecks,0);
  const unrelated=record.digest("otro proceso");
  await insertNotice(unrelated,"BLOCKED",record.digest("bloqueo de otro proceso"));
  const competing=await Promise.allSettled([contactConfirm(manualContact.proof),contactConfirm(manualContact.proof)]);
  if (competing.every(result=>result.status==="rejected")) throw competing[0].reason;
  assert.equal(competing.filter(result=>result.status==="fulfilled").length,1);
  await assert.rejects(contactConfirm(manualContact.proof),/cambió/);
  assert.equal((await contactInspect()).available,false);
  assert.equal(contactRechecks,1);
  const approvedRow=await current(), approvedReceipt=record.openReceipt(approvedRow);
  const decision=approvedReceipt.destination.approvedReconciliation;
  assert.equal(decision.previousSealed,original.row.sealed);
  assert.equal(decision.noticeAt,manualContactAt);
  assert.equal(decision.confirmedPhone,actualPhone);
  assert.equal(decision.sameCustomer,true);
  assert.equal(decision.evidenceDigest,contactDigest);
  assert.equal(approvedReceipt.fingerprint,original.prior.fingerprint);
  assert.deepEqual(approvedReceipt.snapshot,original.prior.snapshot);
  assert.equal(approvedReceipt.face,original.prior.face);
  assert.equal(approvedRow.processUuid,original.row.processUuid);
  assert.equal(approvedRow.faceHash,faceHash);
  assert.deepEqual((await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows.map(r=>r.state),
    ["FACE_RESERVED","FACE_PENDING","REVIEW","FACE_APPROVED"]);
  const resolved=(await notices()).rows;
  assert.deepEqual(resolved.filter(event=>event.processHash===faceHash),original.events.map(event=>({...event,needsReview:false})));
  assert.equal(resolved.find(event=>event.processHash===unrelated).needsReview,true);
  assert.equal(await evidence.providerValidatedNoticesClear(prisma,approvedRow),true);
  assert.equal(record.matchesAdministrativeFace(approvedRow,approvedReceipt,pastDigest),false);
  for (const patch of [{manualValidation:false},{confirmedPhone:phone},{evidenceDigest:pastDigest},
    {actorId:actor+1},{reason:"Otro motivo no registrado"},{sameCustomer:false},{noticeAt:manualContactAt+1},
    {previousSealed:approvedRow.sealed}]) {
    const tampered={...approvedReceipt,destination:{...approvedReceipt.destination,approvedReconciliation:{...decision,...patch}}};
    assert.equal(record.matchesAdministrativeFace(approvedRow,tampered,contactDigest),false,Object.keys(patch)[0]);
  }
  await insertNotice(faceHash,"INVALIDATED",record.digest("invalidación posterior al comprobante"));
  assert.equal(await evidence.hasAlerts(prisma,approvedRow,undefined,undefined,approvedReceipt.administrativeFace),true);
});
