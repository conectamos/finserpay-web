import assert from "node:assert/strict";
import test from "node:test";
import {
  aucoTools, controlLabels, isAucoControl, planAucoOperations, projectAucoControl,
} from "../lib/auco/operations-control.ts";

// Son propuestas de consulta de elegibilidad. Ninguna prueba llama al proveedor.
const face = { draftId: 27, revision: 3, reservations: 1, withdrawalPending: false,
  faceHash: "private-face", docHash: null, state: "REVIEW", issue: null };
const doc = { ...face, revision: 6, state: "SIGN_PENDING", docHash: "private-document" };
const capture = { channel: "whatsapp", face: "private-face-code" };
const signing = { ...capture, identityAt: 12, original: { bytes: "private-pdf" },
  signature: { code: "private-document-code", signerId: "private-signer" } };
const project = (row, receipt, code, central = false, approved = false, guardianCandidate = false) =>
  projectAucoControl(row, receipt, code, approved, 2, central, guardianCandidate);
const plan = (control, code, checked = false) => planAucoOperations(Object.freeze(control), code, checked);
const roles = [false, true];
const protectedTools = ["contact", "manual", "guardian", "portal", "email"];
const faceCodes = ["FACE_NOT_STARTED", "FACE_PENDING", "FACE_REVIEW", "FACE_APPROVED", "FACE_BLOCKED",
  "TECHNICAL_CAPTURE_BLOCK", "FACE_INVITATION_EXPIRED", "MANUAL_FACE", "FACE_PROOF_REVIEW", "NAME_REVIEW",
  "AUCO_FACE_CONTACT_MISMATCH", "AUCO_ALERT", "IDENTITY_INVALIDATION", "PROVIDER_DATA_REVIEW"];
const signCodes = ["SIGN_PENDING", "SIGN_EXPIRED", "SIGN_REJECTED", "SIGN_BLOCKED", "REACTIVATED",
  "VERIFY_EXISTING_PDF", "SIGNATURE_REVIEW", "SIGN_TRAIL_REVIEW", "PDF_DOWNLOAD_REVIEW", "PDF_INTEGRITY_REVIEW",
  "PDF_CERTIFICATE_REVIEW", "CANCELLATION_UNCONFIRMED", "REMINDER_UNCONFIRMED", "REACTIVATION_UNCONFIRMED"];
const holds = ["WITHDRAWAL_PENDING", "IDENTITY_REJECTED", "RECEIPT_UNAVAILABLE", "DRAFT_EVIDENCE_REVIEW",
  "PRIOR_EVIDENCE_REVIEW", "DRAFT_CHANGED", "SIGNED_EVIDENCE_REVIEW", "CONTRACT_BINDING_REVIEW",
  "FACE_DISPATCH_UNCONFIRMED", "SIGN_DISPATCH_UNCONFIRMED", "SIGNED"];

test("la proyección es mínima, serializable y no expone datos, motivos privados ni enlaces", () => {
  const row = { ...doc, clienteDocumento: "1000000001", sealed: "private-sealed", payload: { phone: "3000000000" } };
  const receipt = { ...signing, fullName: "Persona Sintética", email: "destino@example.invalid",
    photo: "https://example.invalid/photo", destination: { phone: "3000000000" },
    snapshot: { contrato: "private-contract" }, reviewCause: { detail: "private-cause" } };
  const control = project(row, receipt, "SIGN_PENDING");
  assert.deepEqual(control, { draftId: 27, revision: 6, reservations: 1, limit: 2, central: false,
    paused: false, hasDocument: true, phase: "SIGN_PENDING", identity: "RECORDED", signature: "WAIT", channel: "WHATSAPP" });
  const encoded = JSON.stringify([control, plan(control, "SIGN_PENDING")]);
  assert.doesNotMatch(encoded, /private-|Persona Sintética|1000000001|3000000000|https?:|example.invalid|@/);
  assert.ok(isAucoControl(JSON.parse(encoded)[0], 27));
});

test("el lector rechaza otro borrador, datos inesperados, claves heredadas y tipos ambiguos", () => {
  const current = project(face, capture, "FACE_REVIEW");
  assert.equal(isAucoControl(current, 28), false);
  for (const id of [0, -1, 1.25, 2147483648]) assert.equal(isAucoControl({ ...current, draftId: id }, id), false, String(id));
  for (const key of Object.keys(current)) {
    const missing = { ...current };
    delete missing[key];
    assert.equal(isAucoControl(missing, 27), false, key);
  }
  for (const change of [{ paused: 0 }, { central: "false" }, { hasDocument: 1 }, { limit: 0 }, { reservations: -1 },
    { revision: 0.5 }, { phase: "constructor" }, { identity: "__proto__" }, { signature: "SIGNED" },
    { channel: "sms" }, { phone: "3000000000" }, { receipt: signing }]) {
    assert.equal(isAucoControl({ ...current, ...change }, 27), false, Object.keys(change)[0]);
  }
});

test("una notificación aún no es una aprobación registrada, ni una firma registrada un PDF verificado", () => {
  assert.equal(project({ ...face, state: "FACE_PENDING" }, capture, "FACE_PENDING").identity, "PENDING");
  assert.equal(project(face, capture, "FACE_PROOF_REVIEW", false, true).identity, "NOTICE");
  assert.equal(project({ ...face, issue: "MANUAL_FACE" }, capture, "MANUAL_FACE").identity, "NOTICE");
  const approved = project({ ...face, state: "FACE_APPROVED" }, { ...capture, identityAt: 12 }, "FACE_APPROVED");
  assert.equal(approved.identity, "RECORDED");
  assert.equal(plan(approved, "FACE_APPROVED").check, "face");
  assert.deepEqual(plan(approved, "FACE_APPROVED").tools, []);
  const signed = { ...doc, state: "SIGNED" };
  assert.notEqual(project(signed, signing, "SIGNED_EVIDENCE_REVIEW").signature, "VERIFIED");
  assert.equal(project(signed, { ...signing, signed: { bytes: "private" } }, "SIGNED").signature, "VERIFIED");
  const denied = project(face, { ...capture, identityRejection: { reason: "INVALIDATED" } }, "IDENTITY_REJECTED", true, true);
  assert.equal(denied.identity, "INVALIDATED");
});

test("primera invitación solo antes de una reserva y fuera del canal web", () => {
  const row = { ...face, state: "READY", revision: 0, faceHash: null, reservations: 0 };
  const first = project(row, undefined, "FACE_NOT_STARTED");
  assert.deepEqual(plan(first, "FACE_NOT_STARTED").tools, ["initial"]);
  for (const entry of [{ reservations: 1 }, { channel: "WEB" }, { phase: "SHARED" }, { hasDocument: true }]) {
    assert.deepEqual(plan({ ...first, ...entry }, "FACE_NOT_STARTED").tools, [], JSON.stringify(entry));
  }
});

test("la pausa, la invalidación y los envíos inciertos prevalecen sobre el diagnóstico anterior", () => {
  for (const central of roles) for (const control of [project(face, capture, "FACE_REVIEW", central), project(doc, signing, "SIGN_PENDING", central)]) {
    for (const code of holds) {
      const result = plan(control, code, true);
      assert.deepEqual([result.check, result.tools], [null, []], code);
    }
    for (const code of [...faceCodes, ...signCodes]) {
      for (const patch of [{ paused: true }, { identity: "INVALIDATED" }, { phase: "FACE_RESERVED" },
        { phase: "SIGN_RESERVED" }, { phase: "SIGNED" }, { channel: "WEB" }, { channel: "UNKNOWN" }]) {
        const result = plan({ ...control, ...patch }, code, true);
        assert.deepEqual([result.check, result.tools], [null, []], code + JSON.stringify(patch));
      }
    }
  }
});

test("matriz de roles y consumos sin tercera captura, nuevo folio ni acciones de otra etapa", () => {
  const permitted = ["initial", "capture", "contact", "manual", "guardian", "portal", "surname", "remind", "redirect", "reactivate", "email"];
  assert.deepEqual(Object.keys(aucoTools).sort(), permitted.sort());
  for (const central of roles) for (const reservations of [0, 1, 2, 3]) {
    for (const phase of Object.keys(controlLabels.phase)) for (const hasDocument of [false, true]) {
      const base = hasDocument ? project(doc, signing, "SIGN_PENDING", central) : project(face, capture, "FACE_REVIEW", central);
      for (const code of [...faceCodes, ...signCodes]) {
        const { tools } = plan({ ...base, phase, reservations }, code, true);
        const context = [central, reservations, phase, hasDocument, code, tools].join("/");
        assert.equal(new Set(tools).size, tools.length, context);
        for (const tool of tools) {
          assert.ok(permitted.includes(tool), context);
          if (!central) assert.ok(!protectedTools.includes(tool), context);
          if (tool === "initial") assert.equal(reservations, 0, context);
          if (["capture", "redirect"].includes(tool)) assert.equal(reservations, 1, context);
          assert.equal(["remind", "redirect", "reactivate", "email"].includes(tool), hasDocument, context);
        }
      }
    }
  }
});

test("el bloqueo mixto y la invalidación en revisión permiten únicamente consultas de recuperación elegibles", () => {
  for (const central of roles) {
    const alert = project({ ...face, issue: "ALERT" }, capture, "AUCO_ALERT", central);
    const mixed = plan(alert, "AUCO_ALERT");
    assert.deepEqual([mixed.check, mixed.mixedOnly, mixed.tools], [null, true, central ? ["guardian", "capture"] : ["capture"]]);
    for (const patch of [{ reservations: 2 }, { hasDocument: true }, { identity: "RECORDED" }, { phase: "FACE_PENDING" }]) {
      assert.deepEqual(plan({ ...alert, ...patch }, "AUCO_ALERT").tools, [], JSON.stringify(patch));
    }
    assert.ok(!plan({ ...alert, channel: "EMAIL" }, "AUCO_ALERT").tools.includes("guardian"));
    const invalidation = project({ ...face, state: "BLOCKED", issue: "INVALIDATION" }, capture, "IDENTITY_INVALIDATION", central);
    const expected = ["face", central, central ? ["capture"] : []];
    for (const phase of ["REVIEW", "BLOCKED"]) {
      const offer = plan({ ...invalidation, phase }, "IDENTITY_INVALIDATION");
      assert.deepEqual([offer.check, offer.mixedOnly, offer.tools], expected);
    }
    // A chosen email signature delivery leaves facial validation on WhatsApp.
    assert.deepEqual(plan({ ...invalidation, channel: "EMAIL" }, "IDENTITY_INVALIDATION").tools, central ? ["capture"] : []);
    for (const patch of [{ revision: 2 }, { revision: 4 }, { reservations: 0 }, { reservations: 2 },
      { limit: 1 }, { hasDocument: true }, { signature: "DISPATCH" }, { identity: "RECORDED" },
      { identity: "NOTICE" }, { identity: "INVALIDATED" }, { phase: "FACE_PENDING" },
      { channel: "WEB" }, { channel: "UNKNOWN" }, { paused: true }]) {
      const unavailable = plan({ ...invalidation, ...patch }, "IDENTITY_INVALIDATION");
      assert.deepEqual([unavailable.mixedOnly, unavailable.tools], [false, []], JSON.stringify(patch));
    }
    assert.deepEqual(plan(invalidation, "IDENTITY_REJECTED").tools, []);
    assert.equal(plan({ ...invalidation, hasDocument: true }, "IDENTITY_INVALIDATION").check, null);
  }
});

test("un aviso manual de Guardián habilita revalidar la misma captura y conserva la revisión central", () => {
  for (const central of roles) {
    const control = project({ ...face, issue: "ALERT" }, capture, "AUCO_ALERT", central, false, true);
    assert.equal(control.identity, "NOTICE");
    const recheck = plan(control, "AUCO_ALERT");
    assert.deepEqual([recheck.check, recheck.mixedOnly, recheck.tools], ["face", false, central ? ["guardian"] : []]);
    for (const patch of [{ revision: 4 }, { reservations: 2 }, { hasDocument: true }, { phase: "FACE_PENDING" },
      { paused: true }, { identity: "INVALIDATED" }, { signature: "DISPATCH" }, { channel: "EMAIL" }]) {
      const unavailable = plan({ ...control, ...patch }, "AUCO_ALERT");
      assert.deepEqual([unavailable.check, unavailable.tools], [null, []], JSON.stringify(patch));
    }
  }
});

test("el contacto discrepante conserva las fotos y la revisión manual exige consultar el resultado primero", () => {
  for (const central of roles) {
    const mismatch = "AUCO_FACE_CONTACT_MISMATCH";
    const control = project(face, capture, mismatch, central, true);
    assert.deepEqual(plan(control, mismatch).tools, central ? ["contact"] : []);
    const manual = project({ ...face, issue: "MANUAL_FACE", state: "BLOCKED" }, capture, "MANUAL_FACE", central);
    assert.ok(!plan(manual, "MANUAL_FACE").tools.includes("capture"));
    assert.ok(plan(manual, "MANUAL_FACE", true).tools.includes("capture"));
    assert.ok(!plan({ ...manual, reservations: 2 }, "MANUAL_FACE", true).tools.includes("capture"));
    assert.ok(plan(control, "NAME_REVIEW").tools.includes("surname"));
    assert.ok(plan(control, "TECHNICAL_CAPTURE_BLOCK").tools.includes("capture"));
  }
});

test("WhatsApp y correo no cambian la identidad ni habilitan la entrega de un PDF pendiente", () => {
  for (const central of roles) {
    const whatsapp = project(doc, signing, "SIGN_PENDING", central);
    assert.deepEqual(plan(whatsapp, "SIGN_PENDING").tools, ["remind", "redirect"]);
    assert.deepEqual(plan({ ...whatsapp, reservations: 2 }, "SIGN_PENDING").tools, ["remind"]);
    const review = project({ ...doc, state: "REVIEW" }, signing, "SIGN_TRAIL_REVIEW", central);
    assert.deepEqual(plan(review, "SIGN_TRAIL_REVIEW").tools, central ? ["email"] : []);
    for (const patch of [{ signatureDelivery: { channel: "email" } }, { historicalEmailSignature: { email: "a@example.invalid" } }]) {
      const email = project(doc, { ...signing, ...patch }, "SIGN_PENDING", central);
      assert.deepEqual([email.identity, email.channel, email.signature], ["RECORDED", "EMAIL", "WAIT"]);
      for (const code of signCodes) {
        const operator = plan(email, code);
        assert.deepEqual([operator.check, operator.tools], ["pdf", []], code);
      }
    }
  }
});

test("rechazo o vencimiento de firma solo propone reactivar el mismo folio una vez", () => {
  for (const [issue, code, state] of [["SIGN_REJECT", "SIGN_REJECTED", "REJECTED"], ["SIGN_EXPIRED", "SIGN_EXPIRED", "EXPIRED"]]) {
    const row = { ...doc, state: "REVIEW", issue };
    for (const central of roles) {
      const control = project(row, signing, code, central);
      assert.deepEqual([control.identity, control.signature], ["RECORDED", state]);
      assert.deepEqual(plan(control, code).tools, ["reactivate"]);
      for (const status of ["RESERVED", "UNCERTAIN", "ACCEPTED"]) {
        const next = status === "ACCEPTED" ? "REACTIVATED" : "REACTIVATION_UNCONFIRMED";
        const active = project(row, { ...signing, reactivationRequest: { status } }, next, central);
        const result = plan(active, next);
        assert.equal(active.signature, status === "ACCEPTED" ? "WAIT" : "DISPATCH");
        assert.deepEqual([result.check, result.tools], ["pdf", []]);
        assert.ok(!plan(active, code).tools.includes("reactivate"), "Un aviso anterior no reactiva el folio dos veces");
      }
    }
  }
});

test("un recordatorio incierto, una cancelación o una revisión de PDF solo consultan el folio existente", () => {
  for (const [code, patch] of [
    ["REMINDER_UNCONFIRMED", { signatureReminder: { status: "UNCERTAIN" } }],
    ["CANCELLATION_UNCONFIRMED", { folioRedirect: { status: "RESERVED" } }],
    ["PDF_DOWNLOAD_REVIEW", { pdfReview: "DOWNLOAD" }],
    ["PDF_INTEGRITY_REVIEW", { pdfReview: "INTEGRITY" }],
    ["PDF_CERTIFICATE_REVIEW", { pdfReview: "CERTIFICATE_LAYOUT" }],
  ]) {
    const control = project(doc, { ...signing, ...patch }, code, true);
    if (patch.pdfReview) assert.equal(control.signature, "VERIFY");
    const result = plan(control, code);
    assert.deepEqual([result.check, result.tools], ["pdf", []], code);
  }
});

test("un diagnóstico desconocido, ilegible o de firma sin documento no ofrece capturas ni autorizaciones", () => {
  for (const central of roles) for (const code of ["UNSUPPORTED_SIGNAL", "PROVIDER_FORMAT_REVIEW", ...signCodes]) {
    const result = plan(project(face, capture, code, central), code, true);
    assert.deepEqual(result.tools, [], code);
  }
});

test("el expediente no confunde el envío en curso con una nueva oportunidad de captura o de firma", () => {
  const code = "SIGN_DISPATCH_UNCONFIRMED";
  const pending = project(face, { ...capture, identityAt: 12, original: signing.original }, code, true);
  assert.deepEqual([pending.hasDocument, pending.signature, pending.identity], [false, "DISPATCH", "RECORDED"]);
  for (const old of [code, "FACE_REVIEW", "NAME_REVIEW", "AUCO_ALERT"]) {
    const stale = plan(pending, old, true);
    assert.deepEqual([stale.check, stale.tools], [null, []], old);
  }
  const verifying = project(doc, { ...signing, verifyingSince: 1 }, "SIGNATURE_REVIEW");
  assert.equal(verifying.signature, "VERIFY");
  assert.deepEqual(plan(verifying, "SIGN_PENDING").tools, []);
});

test("elegir firma por correo no adelanta la biometría ni cambia su opción de recuperación", () => {
  const row = { ...face, state: "FACE_PENDING", revision: 2 };
  const delivery = { ...capture, signatureDelivery: { channel: "email", email: "persona@example.invalid" } };
  const waiting = project(row, delivery, "FACE_PENDING");
  assert.equal(waiting.identity, "PENDING");
  assert.equal(waiting.signature, "NONE");
  assert.equal(waiting.channel, "EMAIL");
  assert.deepEqual(plan(waiting, "FACE_PENDING"), plan(project(row, capture, "FACE_PENDING"), "FACE_PENDING"));
  const checked = plan(waiting, "FACE_PENDING");
  assert.equal(checked.check, "face");
  assert.deepEqual(checked.tools, ["capture"]);
  assert.deepEqual(plan({ ...waiting, reservations: 2 }, "FACE_PENDING").tools, []);
});
