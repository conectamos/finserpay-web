import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  actor, createDocumentContinuityFixture, loadDocumentContinuityModule, pdf, png,
} from "./credit-approval-call-document-fixture.mjs";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
const tone = readFileSync(new URL("fixtures/approval-call/tone.wav", import.meta.url));
const invalid = { code: "23514" };
const signedBytes = uuid => Buffer.from(Buffer.from(pdf, "base64").toString("ascii").replace("%%EOF", `% QA ${uuid}\n%%EOF`));

// The only provider boundary here is a synthetic, already verified PDF. Select it from
// this transaction's actual signed AUCO chain. The review hash, upload, approval,
// event history and call-recording decisions all run through the application and SQL.
const provider = {
  async readAucoCreditDocument(credit, tx) {
    const [signed] = await tx.$queryRawUnsafe(`
      WITH versions AS (
        SELECT "draftId","processUuid","completedAt" FROM "AucoFactoryProcess"
          WHERE "creditoId"=$1 AND "state"='SIGNED'
        UNION ALL
        SELECT "draftId","processUuid","completedAt" FROM "AucoApprovalReissue"
          WHERE "creditoId"=$1 AND "state"='SIGNED'
      )
      SELECT * FROM versions v WHERE NOT EXISTS (
        SELECT 1 FROM "AucoApprovalReissue" successor
          WHERE successor."previousProcessUuid"=v."processUuid" AND successor."state"='SIGNED'
      )`, credit.id);
    assert.ok(signed);
    return { provider: "AUCO", id: signed.draftId, processUuid: signed.processUuid,
      completedAt: signed.completedAt, status: "SIGNED",
      signedDocumentBase64: signedBytes(signed.processUuid).toString("base64"), signedDocumentFileName: "folio.pdf" };
  },
};
const approval = loadDocumentContinuityModule("lib/credit-approval.ts", { "@/lib/auco/credit-close": provider });
const calls = loadDocumentContinuityModule("lib/credit-approval-call-store.ts", {
  "@/lib/credit-approval": approval,
});

async function fixture(t) {
  const f = await createDocumentContinuityFixture(t);
  await f.database.exec('CREATE TABLE "CreditoBorrador" ("id" serial PRIMARY KEY)');
  for (const file of ["webhook", "factory", "reissue", "call"]) {
    await f.database.exec(read(`scripts/setup-auco-${file}.sql`));
  }
  const first = async (sql, ...args) => (await f.db.$queryRawUnsafe(sql, ...args))[0];
  const detail = (id, tx = f.db) => approval.getCreditApprovalDetail(tx, id, actor);
  const approve = (id, review, recordingId) => f.transaction(tx => approval.approveCredit(tx, id,
    { revision: review.revision, reviewHash: review.reviewHash, recordingId }, actor));
  const review = id => first('SELECT * FROM "CreditApprovalReview" WHERE "creditoId"=$1', id);
  const history = id => f.db.$queryRawUnsafe(`SELECT "revision","reviewHash","callRecordingId"
    FROM "CreditApprovalEvent" WHERE "creditoId"=$1 AND "eventType"='APPROVED' ORDER BY "revision"`, id);
  const effective = async (id, revision, reviewHash) => (await first(
    'SELECT public.credit_approval_effective_call_recording($1,$2,$3) AS id', id, revision, reviewHash)).id;

  async function sale({ audio = true } = {}) {
    const { id: draftId } = await first('INSERT INTO "CreditoBorrador" DEFAULT VALUES RETURNING "id"');
    const processUuid = randomUUID();
    const terms = {
      clienteNombre: "Cliente sintético", documento: "100000001", imei: "000000000000001",
      equipoMarca: "Apple", equipoModelo: "Sintético", valorVenta: 1000000, cuotaInicial: 200000,
      valorFinanciado: 800000, totalPagar: 800000,
    };
    const snapshot = {
      equipo: { plataforma: "IPHONE", imei: terms.imei },
      financiero: { dataCredito: { assessmentId: "qa-" + draftId },
        selloFinanciero: { checksum: hash(JSON.stringify(terms)), snapshot: terms } },
      firma: { proveedorDigital: "AUCO", borradorId: draftId, procesoUuid: processUuid,
        revision: 6, sha256: hash(signedBytes(processUuid)) },
    };
    const { id } = await first(`INSERT INTO "Credito" ("contratoSnapshot", "contratoCedulaFrenteDataUrl",
        "contratoCedulaRespaldoDataUrl","iphoneSelfieCedulaDataUrl","fotoEntregaDataUrl","fotoRemisionDataUrl")
      VALUES ($1::jsonb,$2,$2,$2,$2,$2) RETURNING "id"`, JSON.stringify(snapshot), png);
    await f.db.$executeRawUnsafe(`INSERT INTO "DataCreditoAssessment"
      ("id","creditId","score","offer","status","consumedAt","retainedUntil")
      VALUES ($1,$2,750,'{"initialPaymentPercentage":20}','APROBADO',CURRENT_TIMESTAMP,'2199-01-01')`, "qa-" + draftId, id);
    await f.db.$executeRawUnsafe(`INSERT INTO "AucoFactoryProcess"
      ("draftId","creditoId","processUuid","state","revision","sealed","faceHash","docHash","completedAt")
      VALUES ($1,$2,$3::uuid,'SIGNED',6,'synthetic',$4,$5,now())`,
    draftId, id, processUuid, hash("face-" + id), hash("doc-" + id));
    const before = await detail(id);
    assert.equal(before.document.provider, "AUCO");
    assert.equal(before.callRecording.required, true);
    assert.equal(before.callRecording.recording, null);
    const { revision, reviewHash } = before.review;
    const recordingId = audio ? (await f.transaction(tx => calls.saveCreditApprovalCall(tx, id, {
      revision, reviewHash, idempotencyKey: randomUUID(), fileName: "tono.wav", mimeType: "audio/wav",
      bytes: tone, sizeBytes: tone.length, sha256: hash(tone),
    }, actor))).state.recording.id : null;
    return { id, draftId, processUuid, recordingId, revision, reviewHash };
  }

  const capture = (tx, processUuid, source) => tx.$queryRawUnsafe(
    'SELECT public.auco_capture_call($1::uuid,$2::uuid,$3::integer,$4::text) AS linked',
    processUuid, source.recordingId, source.revision, source.reviewHash);
  const reserve = (source, overrides = {}, skip = false) => f.transaction(async tx => {
    const [row] = await tx.$queryRawUnsafe(`INSERT INTO "AucoApprovalReissue"
      ("creditoId","draftId","previousProcessUuid","requestedByUserId","reason","sourceHash")
      VALUES ($1,$2,$3::uuid,$4,'Corregir trazo del cliente',$5) RETURNING *`,
    source.id, source.draftId, source.processUuid, actor.id, hash("unsigned-" + source.id));
    if (!skip && source.recordingId) {
      const [result] = await capture(tx, row.processUuid, { ...source, ...overrides });
      assert.equal(result.linked, true);
    }
    return row;
  });
  async function step(tx, row, state) {
    const [next] = await tx.$queryRawUnsafe(`UPDATE "AucoApprovalReissue" SET
      "revision"="revision"+1,"state"=$2,"sealed"='synthetic',
      "faceHash"=CASE WHEN $2='FACE_PENDING' THEN $3 ELSE "faceHash" END,
      "docHash"=CASE WHEN $2='SIGN_PENDING' THEN $4 ELSE "docHash" END,
      "completedAt"=CASE WHEN $2='SIGNED' THEN now() ELSE NULL END
      WHERE "processUuid"=$1::uuid AND "revision"=$5 RETURNING *`,
    row.processUuid, state, hash("face-" + row.processUuid), hash("doc-" + row.processUuid), row.revision);
    assert.equal(next.state, state);
    return next;
  }
  const complete = async (tx, uuid, targetHash) => (await tx.$queryRawUnsafe(
    'SELECT public.auco_complete_call($1::uuid,$2::text) AS linked', uuid, targetHash))[0].linked;
  async function sign(row, { skip = false, targetHash } = {}) {
    for (const state of ["FACE_RESERVED", "FACE_PENDING", "FACE_APPROVED", "SIGN_RESERVED", "SIGN_PENDING"]) {
      row = await step(f.db, row, state);
    }
    return f.transaction(async tx => {
      const previous = await provider.readAucoCreditDocument({ id: row.creditoId }, tx);
      assert.equal(previous.processUuid, row.previousProcessUuid);
      const [source] = await tx.$queryRawUnsafe(`SELECT "sourceRevision","sourceReviewHash"
        FROM "AucoApprovalCallSeal" WHERE "processUuid"=$1::uuid`, row.processUuid);
      const signed = await step(tx, row, "SIGNED");
      const current = await detail(signed.creditoId, tx);
      assert.equal(current.document.processUuid, signed.processUuid);
      const derived = source ? await approval.aucoCallTargetHash(tx, row.creditoId, previous, row.processUuid, source) : null;
      if (derived) assert.equal(derived, current.review.reviewHash);
      if (!skip && !derived) {
        // The database must also reject a forced link when the application declines continuity.
        assert.equal(await complete(tx, row.processUuid, current.review.reviewHash), false);
      }
      const linked = !skip && !!derived && await complete(tx, row.processUuid, targetHash ?? derived);
      return { linked, derived, previous, ...current.review };
    });
  }
  return { ...f, first, detail, approve, review, history, effective, sale, capture, reserve, complete, sign };
}

test("AUCO y continuidad de grabación en PostgreSQL aislado", async t => {
  const f = await fixture(t);

  await t.test("preserva la grabación en n+2 y n+4, revoca el OK anterior y exige otro OK explícito", async () => {
    const original = await f.sale();
    const { id, recordingId } = original;
    const physical = await f.physical(recordingId);
    assert.ok(Buffer.from(physical.bytes).equals(tone));
    const approved = await f.approve(id, original, recordingId);
    assert.equal(approved.item.review.status, "APPROVED");
    let source = original;
    for (const cycle of [1, 2]) {
      const row = await f.reserve(source);
      const pending = await f.review(id);
      assert.equal(pending.revision, source.revision + 1);
      assert.equal(pending.status, "PENDING");
      assert.equal(pending.callRecordingId, null);
      assert.equal(await f.effective(id, pending.revision, source.reviewHash), null);
      assert.equal(await f.complete(f.db, row.processUuid, hash("too-early")), false);

      const target = await f.sign(row);
      assert.equal(target.linked, true);
      assert.equal(target.derived, target.reviewHash);
      assert.equal(await approval.aucoCallTargetHash(f.db, id, target.previous, row.processUuid, {
        sourceRevision: source.revision, sourceReviewHash: hash("wrong-source"),
      }), null);
      assert.equal(await approval.aucoCallTargetHash(f.db, id, target.previous, randomUUID(), {
        sourceRevision: source.revision, sourceReviewHash: source.reviewHash,
      }), null);
      assert.equal(target.revision, original.revision + 2 * cycle);
      assert.notEqual(target.reviewHash, source.reviewHash);
      assert.equal((await f.review(id)).status, "PENDING");
      assert.equal((await f.review(id)).callRecordingId, null);
      assert.equal((await f.history(id)).length, 1);
      assert.equal(await f.effective(id, target.revision, target.reviewHash), recordingId);
      assert.equal(await f.effective(id, target.revision, source.reviewHash), null);
      assert.equal(await f.effective(id, target.revision + 1, target.reviewHash), null);
      const detail = await f.detail(id);
      assert.equal(detail.callRecording.recording?.id, recordingId);
      assert.equal(detail.callRecording.recording.revision, original.revision);
      assert.equal(detail.callRecording.recording.reviewHash, original.reviewHash);
      assert.equal(detail.canApprove, true);
      source = { ...source, processUuid: row.processUuid, revision: target.revision, reviewHash: target.reviewHash };
    }
    await assert.rejects(f.approve(id, original, recordingId), { code: "REVIEW_CHANGED" });
    await assert.rejects(f.approve(id, source, randomUUID()), { code: "CALL_RECORDING_CHANGED" });
    const approvedAgain = await f.approve(id, source, recordingId);
    assert.equal(approvedAgain.unchanged, false);
    assert.equal(approvedAgain.item.review.status, "APPROVED");
    assert.equal((await f.approve(id, source, recordingId)).unchanged, true);
    assert.deepEqual(await f.history(id), [original, source].map(item => ({
      revision: item.revision, reviewHash: item.reviewHash, callRecordingId: recordingId,
    })));
    assert.equal((await f.first('SELECT count(*)::int AS n FROM "CreditApprovalCallRecording" WHERE "creditoId"=$1', id)).n, 1);
    assert.equal((await f.first('SELECT count(*)::int AS n FROM "AucoApprovalCallSeal" WHERE "creditoId"=$1 AND "recordingId"=$2', id, recordingId)).n, 2);
    assert.deepEqual(await f.physical(recordingId), physical);
    assert.ok((await f.bytes(id, recordingId)).bytes.equals(tone));
  });

  await t.test("rechaza grabaciones de otro crédito, revisiones o hashes ajenos y revierte la reserva completa", async () => {
    const a = await f.sale(), b = await f.sale();
    for (const override of [
      { recordingId: b.recordingId }, { recordingId: randomUUID() }, { recordingId: null },
      { revision: a.revision + 1 }, { reviewHash: b.reviewHash },
      { recordingId: b.recordingId, revision: b.revision, reviewHash: b.reviewHash },
    ]) {
      await assert.rejects(f.reserve(a, override), invalid);
      assert.equal((await f.review(a.id)).revision, a.revision);
    }
    assert.equal((await f.first('SELECT count(*)::int AS n FROM "AucoApprovalReissue" WHERE "creditoId"=$1', a.id)).n, 0);
    const target = await f.sign(await f.reserve(a));
    assert.equal(target.linked, true);
    assert.equal(await f.effective(b.id, target.revision, target.reviewHash), null);
    assert.equal(await f.effective(a.id, target.revision, b.reviewHash), null);
    await assert.rejects(f.bytes(b.id, a.recordingId), { code: "CALL_RECORDING_NOT_FOUND" });
    await assert.rejects(f.approve(a.id, target, b.recordingId), { code: "CALL_RECORDING_CHANGED" });
    assert.equal((await f.review(a.id)).status, "PENDING");
  });

  await t.test("sin llamada inicial se firma el folio, pero el analista sigue necesitando audio para dar el OK", async () => {
    const sale = await f.sale({ audio: false });
    const row = await f.reserve(sale);
    const target = await f.sign(row);
    assert.equal(target.linked, false);
    const item = await f.detail(sale.id);
    assert.equal(item.document.processUuid, row.processUuid);
    assert.equal(item.document.available, true);
    assert.equal(item.callRecording.required, true);
    assert.equal(item.callRecording.recording, null);
    assert.equal(item.canApprove, false);
    await assert.rejects(f.approve(sale.id, target, null), { code: "CALL_RECORDING_REQUIRED" });
    assert.equal((await f.history(sale.id)).length, 0);
  });

  await t.test("cambios de condiciones, identidad, evidencias o evaluación y alertas impiden trasladar el audio", async () => {
    for (const [label, change] of [
      ["saldo", id => f.db.$executeRawUnsafe('UPDATE "Credito" SET "saldoBaseFinanciado"="saldoBaseFinanciado"+1 WHERE "id"=$1', id)],
      ["identidad", id => f.db.$executeRawUnsafe('UPDATE "Credito" SET "clienteDocumento"=$2 WHERE "id"=$1', id, "000000002")],
      ["evaluación", id => f.db.$executeRawUnsafe('UPDATE "DataCreditoAssessment" SET "score"="score"-10 WHERE "creditId"=$1', id)],
      ["imagen corrupta", id => f.db.$executeRawUnsafe('UPDATE "Credito" SET "fotoEntregaDataUrl"=$2 WHERE "id"=$1', id, "data:image/png;base64,A")],
      ["tipo de imagen", id => f.db.$executeRawUnsafe('UPDATE "Credito" SET "fotoEntregaDataUrl"=$2 WHERE "id"=$1', id, png.replace("image/png", "image/jpeg"))],
      ["alerta", (id, row) => f.db.$executeRawUnsafe(`INSERT INTO "AucoWebhookInbox"
        ("eventKey","kind","processHash","status","needsReview") VALUES ($1,'document',$2,'REJECTED',true)`,
      hash("qa-alert-" + id), hash("doc-" + row.processUuid))],
    ]) {
      const sale = await f.sale();
      const row = await f.reserve(sale);
      const before = await f.first("SELECT public.auco_call_context($1::uuid) AS value", row.processUuid);
      await change(sale.id, row);
      if (label !== "alerta") {
        const after = await f.first("SELECT public.auco_call_context($1::uuid) AS value", row.processUuid);
        assert.notEqual(after.value, before.value, label);
      }
      const target = await f.sign(row);
      if (label === "evaluación") assert.equal(target.revision, sale.revision + 2, "el cambio no genera una revisión extra");
      if (label !== "alerta") assert.equal(target.derived, null, label);
      assert.equal(target.linked, false, label);
      assert.equal(await f.effective(sale.id, target.revision, target.reviewHash), null, label);
      assert.equal((await f.detail(sale.id)).document.processUuid, row.processUuid);
      assert.equal((await f.review(sale.id)).status, "PENDING");
      assert.equal((await f.physical(sale.recordingId)).sha256, hash(tone));
    }
  });

  await t.test("un cambio posterior del plan invalida el vínculo aunque se consulte la tupla anterior", async () => {
    const sale = await f.sale();
    const target = await f.sign(await f.reserve(sale));
    assert.ok(target.linked);
    await f.db.$executeRawUnsafe('INSERT INTO "CreditoAmortizacion" ("creditoId","cuotaComercial") VALUES ($1,99999)', sale.id);
    assert.equal(await f.effective(sale.id, target.revision, target.reviewHash), null);
    assert.equal((await f.detail(sale.id)).callRecording.recording, null);
    await assert.rejects(f.approve(sale.id, (await f.detail(sale.id)).review, sale.recordingId), { code: "CALL_RECORDING_REQUIRED" });
  });

  await t.test("la reserva y el cierre no admiten sellos tardíos ni el hash antiguo como destino", async () => {
    const a = await f.sale();
    const lateCapture = await f.reserve(a, {}, true);
    await assert.rejects(f.capture(f.db, lateCapture.processUuid, a), /AUCO_CALL_RESERVATION_INVALID/);
    assert.equal((await f.sign(lateCapture)).linked, false);
    const b = await f.sale();
    const lateCompletion = await f.reserve(b);
    const target = await f.sign(lateCompletion, { skip: true });
    assert.equal(await f.complete(f.db, lateCompletion.processUuid, target.reviewHash), false);
    assert.equal(await f.effective(b.id, target.revision, target.reviewHash), null);
    const c = await f.sale();
    const stale = await f.sign(await f.reserve(c), { targetHash: c.reviewHash });
    assert.equal(stale.linked, false);
    assert.equal(await f.effective(c.id, stale.revision, c.reviewHash), null);
  });

  await t.test("reinstalar conserva el historial e impide cambiar, borrar o duplicar sus vínculos", async () => {
    const sale = await f.sale();
    const row = await f.reserve(sale);
    const target = await f.sign(row);
    assert.ok(target.linked);
    await f.database.exec(read("scripts/setup-auco-call.sql"));
    const uuid = row.processUuid;
    for (const table of ["AucoApprovalCallSeal", "AucoApprovalCallContinuation"]) {
      for (const operation of [`UPDATE "${table}" SET "createdAt"=now()`, `DELETE FROM "${table}"`]) {
        await assert.rejects(f.db.$executeRawUnsafe(operation + ' WHERE "processUuid"=$1::uuid', uuid), /CREDIT_APPROVAL_HISTORY_IMMUTABLE/);
      }
    }
    assert.equal(await f.complete(f.db, uuid, target.reviewHash), false);
    assert.equal(await f.effective(sale.id, target.revision, target.reviewHash), sale.recordingId);
    const link = await f.first(`SELECT s."recordingId",s."sourceRevision",s."sourceReviewHash",c."targetRevision",c."targetReviewHash"
      FROM "AucoApprovalCallSeal" s JOIN "AucoApprovalCallContinuation" c USING ("processUuid")
      WHERE s."processUuid"=$1::uuid`, uuid);
    assert.deepEqual(link, { recordingId: sale.recordingId, sourceRevision: sale.revision, sourceReviewHash: sale.reviewHash,
      targetRevision: target.revision, targetReviewHash: target.reviewHash });
  });
});
