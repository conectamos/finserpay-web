import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import ts from "typescript";
import * as controls from "../lib/auco/operations-control.ts";
import * as roles from "../lib/roles.ts";
import { isFinserPayCentralAlly } from "../lib/aliados.ts";

// Use the actual planner and projection. No database, network, credentials or write methods.
function compile(path) {
  const source = readFileSync(new URL("../" + path + ".ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const script = new Script(outputText, { filename: path });
  return dependencies => {
    const exports = {};
    script.runInNewContext({ exports, Response, URL, Error, AbortSignal, require(name) {
      assert.ok(Object.hasOwn(dependencies, name), "Dependencia inesperada " + name);
      return dependencies[name];
    } });
    return exports;
  };
}
const preview = compile("lib/auco/operations-preview");
const route = compile("app/api/aprobaciones/centro/auco/[id]/acciones/route");
const id = 32;
const digest = value => "private-hash-" + value;
const original = { sha: "private-sha", bytes: "private-pdf" };
const signature = { code: "private-doc", signerId: "AA" };
const face = "private-face";
const privateData = { secret: "private-token", photo: "https://private.invalid/avatar" };
const binding = { clienteDocumento: "111222333", clienteNombre: "NOMBRE PRUEBA" };
const fingerprint = row => "private-" + row.clienteDocumento;
const proof = "b".repeat(64);
const offer = (patch = {}) => ({ available: true, suffix: "8888", proof: (Date.now() + 120000) + "." + proof, ...privateData, ...patch });
const mismatch = new Error("AUCO_MISMATCH");
const failure = new Error("private-provider-detail");

function fixture({ code = "FACE_PENDING", phase = "FACE_PENDING", central = true, nominalReview = true,
  reservations = 1, hasDocument = false, rowPatch, receiptPatch, status = "INPROGRESS", contact = "MATCH",
  signerStatus, offers = {}, current = true, abortAt, guardianCandidate = false } = {}) {
  const actor = { id: 7, central, nominalReview };
  const stop = new AbortController();
  const row = { draftId: id, state: phase, revision: 3, step: 4, clienteDocumento: binding.clienteDocumento,
    faceHash: digest("veriface:" + face), docHash: hasDocument ? digest("document:" + signature.code) : null,
    withdrawalPending: false, reservations, documentFinished: false, processUuid: "private-reference", ...rowPatch };
  const receipt = phase === "READY" ? undefined : { face, channel: "whatsapp", fingerprint: fingerprint(row),
    documentNumber: binding.clienteDocumento, fullName: binding.clienteNombre, snapshot: binding,
    phone: "+573000000000", email: "private@example.invalid", ...(hasDocument ? { original, signature, identityAt: 123 } : {}),
    ...receiptPatch };
  const control = controls.projectAucoControl(row, receipt, code, code === "FACE_PROOF_REVIEW", 2, central, guardianCandidate);
  const reads = [], probes = [], clients = [];
  function recordRead(kind, input) {
    reads.push({ kind, ...input });
    if (abortAt === "provider") stop.abort();
    if (status instanceof Error) throw status;
    return { status, signerStatus, attempts: 2, contact, ...privateData };
  }
  const api = { previewFace: input => recordRead("face", input), getDocument: input => recordRead("doc", input) };
  const inspect = tool => async (...args) => {
    probes.push({ tool, args });
    if (abortAt === tool) stop.abort();
    const answer = offers[tool];
    if (answer instanceof Error) throw answer;
    return answer ?? { available: false };
  };
  const { previewAucoOperations } = preview({
    "server-only": {}, "./config": { productionKeys: () => privateData },
    "./operations-control": controls, "./record": { digest, fingerprint },
    "./operations-diagnosis": {
      readAucoOperationsContext(draft, db, isCentral) {
        assert.deepEqual([draft, db, isCentral], [id, undefined, actor.central]);
        return { row, receipt, diagnosis: { code, control } };
      },
      sameAucoOperationsContext(candidate) {
        assert.equal(candidate, row);
        if (abortAt === "version") stop.abort();
        return current;
      },
    },
    "./client": { createAucoCreditClient(keys, options) {
      assert.equal(keys, privateData);
      assert.equal(options.preview,true);
      assert.equal(options.signal,stop.signal);
      clients.push(api);
      return api;
    } },
    "./admin-face-review": { inspectAucoAdministrativeReview: inspect("manual") },
    "./analyst-destination": { analystDestination: inspect("initial") },
    "./analyst-surname": { inspectAnalystSurname: inspect("surname") },
    "./approved-contact": { inspectAucoApprovedContact: inspect("contact") },
    "./face-restart": { inspectAucoFaceRestart: inspect("capture") },
    "./folio-redirect": { inspectAucoFolioRedirect: inspect("redirect") },
    "./historical-email-signature": { inspectAucoHistoricalEmail: inspect("email") },
    "./portal-evidence": { inspectAucoPortalEvidence: inspect("portal") },
    "./signature-reactivation": { inspectAucoReactivation: inspect("reactivate") },
    "./signature-reminder": { inspectAucoSignatureReminder: inspect("remind") },
  });
  const run = async () => {
    if (abortAt === "start") stop.abort();
    const view = await previewAucoOperations(id, actor, stop.signal);
    for (const { tool, args } of probes) {
      assert.deepEqual(args.slice(0, 2), [id, actor.id]);
      if (tool === "initial") assert.equal(args[2], true);
      else assert.equal(args.at(-1), api);
      if (tool === "capture") assert.equal(args[2], nominalReview);
    }
    if (!view) return null;
    assert.ok(controls.validAucoPreview(view, control, code));
    assert.deepEqual(Object.keys(view).sort(),
      ["alternate", "attempts", "code", "contact", "draftId", "partial", "reason", "revision", "status", "tools"]);
    assert.doesNotMatch(JSON.stringify(view), /private-|https?:|@|NOMBRE PRUEBA|111222333|8888|[a-f0-9]{64}|\d{10}/);
    return { ...view, tools: [...view.tools] };
  };
  return { run, reads, clients, inspected: () => probes.map(({ tool }) => tool), control };
}

test("la primera invitación exige permiso de envío y prueba local sin iniciar AUCO", async () => {
  for (const [patch, tools] of [[{ canSend: true, proof }, ["initial"]], [{ canSend: false, proof }, []],
    [{ canSend: true, proof: "" }, []], [{ canSend: true, proof, suffix: "" }, []]]) {
    const f = fixture({ code: "FACE_NOT_STARTED", phase: "READY", reservations: 0, rowPatch: { faceHash: null },
      offers: { initial: offer(patch) } });
    const result = await f.run();
    assert.equal(result.status, "LOCAL");
    assert.deepEqual(result.tools, tools);
    assert.deepEqual([f.clients, f.reads], [[], []]);
  }
});

test("el vínculo exige el expediente, la captura y el documento exactos antes de cualquier consulta", async () => {
  for (const patch of [
    ...[{ step: 3 }, { ticketHash: "foreign" }, { mobileHash: "foreign" }, { faceHash: "wrong" },
      { clienteDocumento: "99999999" }].map(rowPatch => ({ rowPatch })),
    ...[{ face: "" }, { fingerprint: "other" }, { snapshot: { ...binding, clienteNombre: "otro" } },
      { phone: "3000000000" }].map(receiptPatch => ({ receiptPatch })),
    { hasDocument: true, code: "SIGN_PENDING", phase: "SIGN_PENDING", rowPatch: { docHash: "wrong" } },
    { hasDocument: true, code: "SIGNATURE_REVIEW", phase: "REVIEW", rowPatch: { documentFinished: true, docHash: "wrong" } },
  ]) {
    const f = fixture(patch);
    const view = await f.run();
    assert.deepEqual(f.reads, []);
    assert.deepEqual(f.inspected(), []);
    assert.ok(!view || (view.partial && view.tools.length === 0));
  }
  const destination = { reference: "private-current", phone: "+573001234567" };
  const f = fixture({ receiptPatch: { destination }, offers: { capture: offer({ allowAlternatePhone: true }) } });
  const result = await f.run();
  assert.deepEqual([result.tools, result.alternate, result.attempts], [["capture"], true, 2]);
  assert.deepEqual(f.reads, [{ kind: "face", code: face, name: binding.clienteNombre, documentNumber: binding.clienteDocumento,
    phone: destination.phone, reference: destination.reference, channel: "whatsapp" }]);
});

test("las capturas ya aprobadas priorizan la conciliación y no ofrecen otro consumo", async () => {
  const base = { phase: "REVIEW", code: "FACE_PROOF_REVIEW", status: "APPROVED" };
  const offers = { contact: offer(), portal: offer(), surname: offer(), capture: offer() };
  for (const [patch, tools] of [
    [{}, ["surname"]], [{ central: false }, ["surname"]], [{ contact: "DIFFERENT" }, ["contact"]],
    [{ contact: "DIFFERENT", central: false }, []], [{ contact: "UNKNOWN" }, []],
    [{ contact: "DIFFERENT", rowPatch: { revision: 6 } }, []],
  ]) {
    const f = fixture({ ...base, ...patch, offers });
    assert.deepEqual((await f.run()).tools, tools);
    assert.deepEqual(f.inspected(), tools);
  }
  const f = fixture({ ...base, receiptPatch: { faceRestart: { additionalCapture: true } },
    offers: { portal: offer(), capture: offer() } });
  assert.deepEqual((await f.run()).tools, ["portal"]);
  assert.ok(!f.inspected().includes("capture"));
});

test("VALIDATED con otro WhatsApp solo ofrece confirmar el contacto tras inspección nominal de la misma captura", async () => {
  const base = { phase:"REVIEW", status:"VALIDATED", contact:"DIFFERENT", code:"AUCO_ALERT", rowPatch:{issue:"ALERT"},
    offers:{ contact:offer({manualValidation:true}), manual:offer(), capture:offer() } };
  for (const patch of [{}, {guardianCandidate:true}, {code:"MANUAL_FACE",rowPatch:{issue:"MANUAL_FACE"}},
    {code:"AUCO_FACE_CONTACT_MISMATCH",rowPatch:{}}, {code:"FACE_REVIEW",rowPatch:{}}]) {
    const f=fixture({...base,...patch});
    const view=await f.run();
    assert.deepEqual(view.tools,["contact"]);
    assert.deepEqual(f.inspected(),["contact"]);
    assert.equal(f.reads.length,1);
    assert.equal(view.partial,false);
    const plan=controls.planAucoOperations(f.control,view.code);
    assert.deepEqual(controls.toolsForAucoPreview(plan,f.control,view),["contact"]);
  }
  for (const patch of [{central:false},{nominalReview:false},{phase:"BLOCKED"},{reservations:2},
    {rowPatch:{issue:"ALERT",revision:4}},{rowPatch:{withdrawalPending:true}},
    {receiptPatch:{signatureDelivery:{channel:"email"}}},{hasDocument:true},
    {code:"IDENTITY_INVALIDATION",rowPatch:{issue:"INVALIDATION"}},{code:"IDENTITY_REJECTED"},
    {status:"INVALIDATED"},{status:"BLOCKED"},{status:"UNKNOWN"}]) {
    const f=fixture({...base,...patch});
    assert.deepEqual((await f.run())?.tools??[],[],JSON.stringify(patch));
    assert.ok(!f.inspected().includes("contact"));
  }
  for (const contact of [{available:false},offer(),offer({manualValidation:"true"}),
    offer({manualValidation:true,signatureChannel:"email"}),offer({manualValidation:true,proof:""}),failure]) {
    const f=fixture({...base,offers:{...base.offers,contact}});
    assert.deepEqual((await f.run()).tools,[]);
    assert.deepEqual(f.inspected(),["contact"]);
  }
  const automatic=fixture({...base,status:"APPROVED",code:"FACE_PROOF_REVIEW",rowPatch:{}});
  assert.deepEqual((await automatic.run()).tools,[]);
});

test("la revisión nominal distingue Guardián de aprobación manual con una sola consulta", async () => {
  const base = { code: "MANUAL_FACE", phase: "REVIEW", status: "VALIDATED", rowPatch: { issue: "MANUAL_FACE" } };
  for (const guardianReview of [true, false]) {
    const f = fixture({ ...base, offers: { manual: offer({ guardianReview }), capture: offer() } });
    assert.deepEqual((await f.run()).tools, [guardianReview ? "guardian" : "manual"]);
    assert.deepEqual(f.inspected(), ["manual"]);
  }
  const analyst = fixture({ ...base, central: false, offers: { manual: offer() } });
  assert.deepEqual((await analyst.run()).tools, []);
  assert.ok(!analyst.inspected().includes("manual"));
});

test("la invalidación técnica exige revisión mixta central, sin tercera reserva ni omisión del rechazo definitivo", async () => {
  const base = { code: "IDENTITY_INVALIDATION", phase: "BLOCKED", status: "INVALIDATED", rowPatch: { issue: "INVALIDATION" } };
  const offers = { capture: offer({ review: "MIXED_CAPTURE" }) };
  for (const [patch, tools] of [[{}, ["capture"]], [{ central: false }, []], [{ reservations: 2 }, []],
    [{ offers: { capture: offer({ review: "REPLACEMENT" }) } }, []], [{ contact: "UNKNOWN" }, []]]) {
    const f = fixture({ ...base, offers, ...patch });
    assert.deepEqual((await f.run()).tools, tools);
  }
  for (const code of ["WITHDRAWAL_PENDING", "IDENTITY_REJECTED", "SIGN_DISPATCH_UNCONFIRMED", "SIGNED"]) {
    const f = fixture({ ...base, code, offers });
    assert.equal(await f.run(), null);
    assert.deepEqual([f.clients, f.reads, f.inspected()], [[], [], []]);
  }
});

test("distingue la falta de disponibilidad de los fallos y descarta respuestas vencidas o sensibles", async () => {
  for (const capture of [failure, offer({ proof: "" }), offer({ proof: "1000000000000." + proof }),
    offer({ suffix: "12345" })]) {
    const result = await fixture({ offers: { capture } }).run();
    assert.deepEqual([result.partial, result.tools], [true, []]);
  }
  for (const reason of ["Teléfono 300 123 4567", "prueba@example.invalid", "https://private.invalid", proof]) {
    const response = await fixture({ offers: { capture: { available: false, reason } } }).run();
    assert.deepEqual([response.partial, response.reason, response.tools], [false, null, []]);
  }
  const safe = "AUCO confirmó que la invitación ya se usó.";
  assert.equal((await fixture({ offers: { capture: { available: false, reason: safe } } }).run()).reason, safe);
  const unavailable = fixture({ status: failure, offers: { capture: offer() } });
  const result = await unavailable.run();
  assert.deepEqual([result.status, result.partial, result.tools, unavailable.inspected()], ["UNKNOWN", true, [], []]);
  const failedReview = fixture({phase:"REVIEW",code:"FACE_PROOF_REVIEW",status:"APPROVED",offers:{surname:failure,capture:offer()}});
  assert.equal((await failedReview.run()).partial,true);
  assert.deepEqual(failedReview.inspected(),["surname"]);
});

test("no devuelve ofertas de una revisión anterior ni continúa tras cancelar", async () => {
  for (const patch of [{ current: false }, { abortAt: "start" }, { abortAt: "provider" }, { abortAt: "capture" }, { abortAt: "version" }]) {
    const f = fixture({ ...patch, offers: { capture: offer() } });
    assert.equal(await f.run(), null);
    if (patch.abortAt === "start" || patch.abortAt === "provider") assert.deepEqual(f.inspected(), []);
  }
});

const signing = { hasDocument: true, phase: "SIGN_PENDING", code: "SIGN_PENDING", status: "CREATED" };
test("la firma pendiente distingue recordatorio, cambio de destino y correo con comprobaciones independientes", async () => {
  const offers = { remind: offer(), redirect: offer() };
  for (const [patch, expected] of [
    [{}, ["remind", "redirect"]], [{ reservations: 2 }, ["remind"]],
    [{ offers: { ...offers, redirect: failure } }, ["remind"]],
    [{ offers: { ...offers, remind: failure } }, []],
    [{ receiptPatch: { signatureDelivery: { channel: "email" } } }, []],
    [{ status: "FINISH" }, []], [{ signerStatus: "BLOCK" }, []], [{ signerStatus: "REJECT" }, []],
  ]) {
    const f = fixture({ ...signing, offers, ...patch });
    const result = await f.run();
    assert.deepEqual(result.tools, expected);
    assert.equal(result.partial, !!patch.offers);
    assert.equal(f.reads[0].originalSha256, original.sha);
    assert.equal(f.reads[0].code, signature.code);
    assert.equal(f.reads[0].signatureChannel, patch.receiptPatch ? "email" : undefined);
    assert.equal(f.reads.length, 1);
  }
});

test("la firma ya registrada no ofrece recordatorios, cambios de destino o reactivación mientras se genera el PDF", async () => {
  for (const patch of [{}, {phase:"REVIEW",code:"SIGN_REJECTED",status:"REJECTED"}]) {
    const f=fixture({...signing,...patch,signerStatus:"FINISH",offers:{remind:offer(),redirect:offer(),reactivate:offer()}});
    const result=await f.run();
    assert.equal(result.status,"SIGN_RECORDED");
    assert.deepEqual(result.tools,[]);
    assert.deepEqual(f.inspected(),[]);
  }
});

test("el aviso de finalización impide reactivar el folio incluso ante rechazo anterior", async () => {
  for (const status of ["REJECTED", "EXPIRED"]) {
    const base = { ...signing, phase: "REVIEW", status, code: "SIGN_" + status, offers: { reactivate: offer() } };
    assert.deepEqual((await fixture(base).run()).tools, ["reactivate"]);
    for (const patch of [{ status: "FINISH" }, { rowPatch: { documentFinished: true } }, { code: "FINISH_REVIEW" }]) {
      const f = fixture({ ...base, ...patch });
      assert.deepEqual((await f.run()).tools, []);
      assert.deepEqual(f.inspected(), []);
    }
  }
});

test("la conciliación de un cambio externo a correo requiere finalización, oferta válida y Administración Central", async () => {
  const base = { ...signing, phase: "REVIEW", code: "SIGN_TRAIL_REVIEW", rowPatch: { documentFinished: true },
    status: mismatch, offers: { email: offer({ emailMasked: "p***@example.invalid" }) } };
  const result = await fixture(base).run();
  assert.deepEqual([result.tools, result.partial, result.status, result.reason], [["email"], false, "FINISH", null]);
  for (const patch of [{ central: false }, { rowPatch: { documentFinished: false } }, { offers: { email: offer() } }]) {
    assert.deepEqual((await fixture({ ...base, ...patch }).run()).tools, []);
  }
});

test("GET acciones valida cuenta nominal, origen, alcance, rol y vigencia sin publicar credenciales", async () => {
  const origin = "https://workspace.invalid";
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  const user = { id: 7, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
  let session = user, shared = false, stale = false;
  const calls = [];
  class CreditApprovalError extends Error {
    constructor(code, message, status) { super(message); this.code = code; this.status = status; }
  }
  const handlers = route({
    "@/lib/aliados": { isFinserPayCentralAlly }, "@/lib/roles": roles,
    "@/lib/credit-approval-errors": { CreditApprovalError },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: () => session },
    "@/lib/auco/config": { origin },
    "@/lib/analyst-center-http": {
      analystCenterPrivateHeaders: headers,
      requireAnalystCenterActor() {
        if (shared) throw new CreditApprovalError("SHARED_ACCESS", "Denegado", 403);
        return { id: 7 };
      },
      analystCenterErrorResponse(error) { return Response.json({ code: error.code }, { status: error.status, headers }); },
    },
    "@/lib/auco/operations-preview": { async previewAucoOperations(draft, actor, signal) {
      calls.push({ draft, ...actor });
      assert.ok(signal instanceof AbortSignal);
      return stale ? null : fixture({ ...actor, offers: { capture: offer() } }).run();
    } },
  });
  assert.equal(handlers.POST, undefined);
  assert.equal(handlers.dynamic, "force-dynamic");
  const read = (value = "32", extra = "", headers = {}) => handlers.GET(
    new Request(origin + "/api/aprobaciones/centro/auco/" + value + "/acciones" + extra, { headers }),
    { params: Promise.resolve({ id: value }) });
  for (const value of ["0", "-1", "12.5", "032", "2147483648"]) assert.equal((await read(value)).status, 400);
  assert.equal((await read("32", "?central=true")).status, 400);
  assert.equal((await read("32", "", { origin: "https://other.invalid" })).status, 403);
  assert.equal((await read("32", "", { "sec-fetch-site": "cross-site" })).status, 403);
  shared = true;
  assert.equal((await read()).status, 403);
  shared = false;
  for (session of [null, { ...user, id: 8 }]) assert.equal((await read()).status, 401);
  assert.deepEqual(calls, []);
  for (const [role, central] of [["ADMIN", true], ["ANALISTA_APROBACION", false]]) {
    session = { ...user, rolNombre: role };
    const response = await read("32", "", { origin, "sec-fetch-site": "same-origin" });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    assert.equal(response.headers.get("vary"), "Cookie");
    assert.deepEqual((await response.json()).tools, ["capture"]);
    assert.deepEqual(calls.at(-1), { draft: id, id: 7, central, nominalReview: true });
  }
  stale = true;
  const conflict = await read();
  assert.equal(conflict.status, 409);
  assert.equal(await conflict.json(), null);
});
