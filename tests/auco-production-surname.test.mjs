import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const record = await load("auco/record");
const contract = await load("credit-amortization-contract");
const evidence = await load("auco/evidence");
const flow = await load("auco/flow");
const { calculateFrenchAmortization } = await load("credit-amortization");
function compileAuco(name) {
  const source = readFileSync(new URL("../lib/auco/" + name + ".ts", import.meta.url), "utf8");
  return ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
}

function fixture(fullName = "ANA BEATRIZ VEGA PRUEBA") {
  const { row, credit } = aucoFolioFixture();
  row.payload.clienteCorreo = credit.clienteCorreo = "cliente@demo.local";
  row.payload.clienteNombre = row.clienteNombre = credit.clienteNombre = fullName;
  row.payload.dataCreditoAssessmentId = "11456912-d05f-45b2-830c-1bce7202df39";
  const draft = { ...row, imei: row.payload.imei, currentStep: 4 };
  const financialTermsSeal = contract.createFinancingTermsSeal({
    folio: credit.folio, documento: row.clienteDocumento,
    contrato: { ...row.payload, tipoDocumento: row.payload.clienteTipoDocumento },
    amortizacion: calculateFrenchAmortization({
      calculoVersion: credit.calculoVersion, valorVenta: credit.valorEquipoTotal, cuotaInicial: credit.cuotaInicial,
      numeroCuotas: credit.plazoMeses, frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: credit.fechaPrimerPago,
      tasaInteresEa: credit.tasaInteresEa, fianzaCuotaPorcentaje: credit.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: credit.seguroCuotaPorcentaje,
    }),
    parametros: { fianzaTotalPorcentaje: 75, fianzaModalidad: "TOTAL_CREDITO", fianzaFuente: "TEST",
      tasaPeriodoDecimales: 12, redondeoComercial: { modo: "PISO", multiplo: 50 } },
  });
  const startedAt = Date.now() - 10000;
  const initial = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel: "whatsapp",
    fingerprint: record.fingerprint(draft), face: "B".repeat(16), documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, credit, initial };
}

test("revisión nominal de apellido con PostgreSQL efímero y AUCO simulado", async t => {
  const old = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (old === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = old;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "estado" text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      "imei" text, "payload" jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz,
      "closedReason" text, "closedAt" timestamptz
      );
  `);
  for (const file of ["setup-auco-webhook.sql","setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const queries = connection => ({
    async $queryRawUnsafe(sql, ...values) { return (await connection.query(sql, values)).rows; },
  });
  const prisma = { ...queries(db), $transaction: operation => db.transaction(tx => operation(queries(tx))) };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  let { initial, draft, credit } = fixture();
  const id = draft.id;
  const actor = 72;
  const candidate = { registeredSurname: "VEGA PRUEBA", readSurname: "VEGA PRUEBO", approvedAt: initial.startedAt + 1000,
    digest: record.digest("VINCULO-SINTETICO") };
  const nameCandidate = { ...candidate, readSurname: candidate.registeredSurname,
    digest: record.digest("NOMBRE-SINTETICO"), reason: "GIVEN_NAME_OCR" };
  let locked = false, pushes, reads, invalid, lost, stale, conflict, directReads, directAnswers, nextReference;
  let nameReview, candidateRequests, directQueries;
  async function setup(change = {}, pending = false, payload = draft.payload) {
    pushes = reads = 0;
    directReads = 0;
    directAnswers = [];
    nextReference = undefined;
    nameReview = null;
    candidateRequests = [];
    directQueries = [];
    invalid = lost = stale = conflict = false;
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","estado","currentStep","clienteDocumento","imei","payload")
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    let row = await processRow();
    if (typeof change === "function") change = change(row);
    for (const phase of pending ? ["FACE_RESERVED","FACE_PENDING"] : ["FACE_RESERVED","FACE_PENDING","REVIEW"]) {
      row = await evidence.writeReceipt(prisma, row, phase, { ...initial, ...change });
    }
    await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,'APPROVED',true,false)`,[record.digest("aviso"),row.faceHash]);
    // This fixture exercises the legacy surname decision, without a canonical final approval.
    assert.equal(await evidence.finalFaceNoticeAt(prisma, row), null);
  }
  const bytes = Buffer.from("%PDF-synthetic");
  const prepareFixture = () => ({
    fingerprint: initial.fingerprint, snapshot: initial.snapshot,
    signer: { phone: initial.phone, identification: initial.documentNumber, name: initial.fullName, email: initial.email },
    render: async () => ({ folio: credit.folio, bytes, sha256: record.digest(bytes), fileName: "test.pdf", position: [] }),
  });
  let prepared = prepareFixture();
  const api = {
    async createFace() { assert.fail("La validación facial no se vuelve a crear"); },
    async inspectFinalFaceApproval() { assert.fail("Se esperaba un aviso antiguo"); },
    async inspectSurname(input, automatic, allowGivenNameOcr) {
      assert.equal(input.code, initial.face);
      assert.equal(input.phone, initial.phone);
      candidateRequests.push({ automatic, allowGivenNameOcr });
      if (nameReview) return allowGivenNameOcr || nameReview.unprompted ? nameReview.evidence : null;
      return invalid ? null : candidate;
    },
    async getFace(input) {
      if (!input.surnameReviewDigest) {
        directReads++;
        directQueries.push(input);
        assert.equal(input.channel, "whatsapp");
        assert.equal(input.phone, initial.phone);
        assert.equal(input.reference, nextReference ?? (await processRow()).processUuid);
        assert.equal(input.code, initial.face);
        assert.equal(input.name, initial.fullName);
        assert.equal(input.documentNumber, initial.documentNumber);
        return directAnswers.shift() ?? { status: "REVIEW" };
      }
      reads++;
      const expected = nameReview?.evidence ?? candidate;
      assert.equal(input.surnameReviewDigest, expected.digest);
      assert.equal(Boolean(input.givenNameOcr), Boolean(nameReview));
      return stale ? { status: "REVIEW" } : { status: "APPROVED", approvedAt: expected.approvedAt };
    },
    async uploadDocument(input) {
      pushes++;
      assert.equal((await processRow()).state, "SIGN_RESERVED");
      assert.equal(input.channel, "whatsapp");
      assert.equal(input.phone, initial.phone);
      assert.equal(input.email, initial.email);
      assert.equal(input.signatureChannel, record.openReceipt(await processRow()).signatureDelivery?.channel);
      assert.equal(input.name, initial.fullName);
      assert.equal(input.documentNumber, initial.documentNumber);
      if (lost) throw Error("Respuesta ambigua");
      return { code: "D".repeat(10), signerId: "AA" };
    },
    async getDocument() { return { status: "FINISH", signerStatus: "FINISH", signerId: "AA", url: "mock" }; },
    async getRoadmap() { return { signed: true, review: false }; },
  };
  const dependencies = {
    "server-only": {}, "node:crypto": await import("node:crypto"),
    "@/lib/credit-amortization-contract": contract, "@/lib/prisma": { default: prisma },
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      if (locked) return null;
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./evidence": evidence, "./flow": flow,
    "./client": { createAucoCreditClient: () => api },
    "./config": { productionAucoEnabled: () => true, productionKeys: () => ({ whatsapp: true }) },
    "./draft": { prepare: async () => prepared },
    "./server": { confirmOrganization: async () => {
      if (typeof conflict === "function") await conflict();
      else if (conflict) await db.query('UPDATE "CreditoBorrador" SET "estado"=$1', ["CERRADO"]);
    } },
    "./verify": { verifyAucoPdf: async () => assert.fail("La aprobación no completa la firma") },
  };
  const service = {};
  runInNewContext(compileAuco("analyst-surname"), { exports: service, require(name) {
    assert.ok(name in dependencies, name); return dependencies[name];
  }, Buffer, process });
  const inspect = () => service.inspectAnalystSurname(id, actor);
  const decision = async () => ({ proof: (await inspect()).proof, confirmed: true, surname: candidate.registeredSurname });
  const approve = (body, user = actor) => service.approveAnalystSurname(id, user, body);

  await t.test("solo permite una aprobación confirmada y del mismo actor y expediente", async () => {
    await setup();
    const view = await inspect();
    assert.equal(view.available, true);
    assert.deepEqual(Object.keys(view).sort(), ["available","expiresAt","proof","readSurname","registeredSurname","suffix"]);
    assert.equal(view.readSurname, candidate.readSurname);
    assert.equal((await processRow()).state, "REVIEW");
    const body = await decision();
    for (const change of [{ confirmed: false },{ surname: candidate.readSurname },{ proof: "0".repeat(78) },
      { proof: "1000000000000." + "f".repeat(64) }]) await assert.rejects(approve({ ...body, ...change }));
    await assert.rejects(approve(body, actor + 1));
    invalid = true;
    await assert.rejects(approve(body));
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(pushes, 0);
  });

  await t.test("alerta, vencimiento, cambio de estado, intento de firma o borrador diferente impiden retomar", async () => {
    for (const change of [{ startedAt: Date.now()-86401000 }, { signature: { code: "D".repeat(10) } },
      { identityAt: Date.now() }, { fingerprint: "distinto" }, { surnameReview: { actorId: actor } }]) {
      await setup(change);
      assert.equal((await inspect()).available, false);
    }
    for (const sql of [
      'UPDATE "CreditoBorrador" SET "currentStep"=3',
      'UPDATE "AucoWebhookInbox" SET "needsReview"=true',
      'DELETE FROM "AucoWebhookInbox"',
      `UPDATE "AucoFactoryAudit" SET state='SIGN_RESERVED' WHERE revision=1`,
    ]) {
      await setup();
      const body = await decision();
      await db.exec(sql);
      assert.equal((await inspect()).available, false);
      await assert.rejects(approve(body));
      assert.equal(pushes, 0);
    }
    await setup();
    const body = await decision();
    conflict = true;
    await assert.rejects(approve(body));
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(pushes, 0);
  });

  await t.test("competencia y repetición producen un solo folio, con revisión sellada y firma aún pendiente", async () => {
    await setup();
    const body = await decision();
    const results = await Promise.allSettled([approve(body),approve(body)]);
    assert.equal(results.filter(r=>r.status==="fulfilled"&&r.value.sent===true).length, 1);
    assert.equal(pushes, 1);
    assert.equal(reads, 2);
    await assert.rejects(approve(body));
    assert.equal(pushes, 1);
    const row = await processRow();
    assert.equal(row.state, "SIGN_PENDING");
    const receipt = record.openReceipt(row);
    assert.equal(receipt.surnameReview.actorId, actor);
    assert.equal(receipt.surnameReview.sourceRevision, 3);
    assert.equal(receipt.surnameReview.digest, candidate.digest);
    assert.equal(receipt.face, initial.face);
    assert.equal(receipt.identityAt, candidate.approvedAt);
    assert.equal(receipt.signed, undefined);
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
    assert.deepEqual(audit.map(r => r.state), ["FACE_RESERVED","FACE_PENDING","REVIEW","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING"]);
    const complete = async verify => flow.transition({ row, receipt, draft: prepared, actorId: 1, action: "refresh" },
      { api, whatsapp:true, alerted: () => evidence.hasAlerts(prisma,row), verify,
        save: (...args) => evidence.writeReceipt(prisma,...args), authorize: async () => {} });
    const done = await complete(async () => Buffer.from("%PDF-verified-synthetic"));
    assert.equal(done.state, "SIGNED");
    assert.equal(reads, 3);
    assert.equal(record.openReceipt(await processRow()).surnameReview.digest, candidate.digest);
  });

  await t.test("la revisión informa el canal de firma autorizado sin revelar el correo", async () => {
    await setup(row => ({ signatureDelivery: {
      channel: "email", actorId: initial.actorId, authorizedAt: initial.contactAuthorizedAt,
      sourceRevision: row.revision, email: initial.email, registeredPhone: initial.phone,
      proof: record.emailSignatureOfferProof(row,initial.phone,initial.email),
    } }));
    const view = await inspect();
    assert.equal(view.signatureChannel, "email");
    assert.equal(JSON.stringify(view).includes(initial.email), false);
    const result = await approve(await decision());
    assert.equal(result.sent, true);
    assert.match(result.message, /firma por correo/);
    assert.doesNotMatch(result.message, /WhatsApp|@/);
    assert.equal(pushes, 1);
    assert.equal((await processRow()).state, "SIGN_PENDING");
  });

  await t.test("una lectura cambiada o una respuesta perdida nunca vuelve a enviar", async () => {
    for (const interrupted of [false, true]) {
      await setup();
      const body = await decision();
      lost = interrupted; stale = !interrupted;
      assert.equal((await approve(body)).sent, false);
      assert.equal((await processRow()).state, "REVIEW");
      await assert.rejects(approve(body));
      assert.equal(pushes, interrupted ? 1 : 0);
    }
  });

  await t.test("la revalidación parcial puede retomar la misma invitación con el aviso aprobado", async () => {
    const nameFields = { clientePrimerNombre: "ANA BEATRIZ", clientePrimerApellido: "VEGA", clienteSegundoApellido: "PRUEBA" };
    const payload = { ...draft.payload, ...nameFields };
    const snapshot = { ...initial.snapshot, ...nameFields };
    const fingerprint = record.fingerprint({ ...draft, payload });
    const preparedDraft = { ...prepared, fingerprint, snapshot };
    const partial = {
      status: "APPROVED",
      approvedAt: candidate.approvedAt,
      partialNameDigest: record.digest("COINCIDENCIA-PARCIAL-SINTETICA"),
    };
    const noDataCredito = async () => assert.fail("El cruce parcial no consulta DataCrédito");
    const resume = row => service.resumeAutomaticSurname(row, preparedDraft, noDataCredito, actor);
    const start = async () => {
      await setup({ fingerprint, snapshot }, false, payload);
      invalid = true;
      directAnswers = [partial];
      return processRow();
    };

    const reviewed = await start();
    const resumed = await resume(reviewed);
    assert.equal(resumed.row.state, "FACE_PENDING");
    assert.equal(resumed.row.revision, reviewed.revision + 1);
    assert.equal(resumed.row.faceHash, reviewed.faceHash);
    assert.equal(resumed.row.docHash, null);
    const receipt = record.openReceipt(await processRow());
    assert.equal(receipt.face, initial.face);
    assert.equal(receipt.recheckedBy, actor);
    assert.equal(receipt.identityAt, undefined);
    assert.equal(receipt.surnameReview, undefined);
    assert.equal(receipt.signature, undefined);
    assert.equal(pushes, 0);
    assert.equal(directQueries.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(directQueries[0].partialNameParts)), {
      given: ["ANA", "BEATRIZ"], surnames: ["VEGA", "PRUEBA"],
    });
    assert.deepEqual(candidateRequests, []);
    const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
    assert.deepEqual(audit.map(row => row.state), ["FACE_RESERVED", "FACE_PENDING", "REVIEW", "FACE_PENDING"]);

    for (const change of ['DELETE FROM "AucoWebhookInbox"', 'UPDATE "AucoWebhookInbox" SET "needsReview"=true']) {
      const row = await start();
      await db.exec(change);
      assert.equal(await resume(row), null);
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(directReads, 0);
      assert.equal(pushes, 0);
    }
    const row = await start();
    conflict = () => db.exec('UPDATE "AucoWebhookInbox" SET "needsReview"=true');
    assert.equal(await resume(row), null);
    assert.equal((await processRow()).state, "REVIEW");
    assert.equal(pushes, 0);
  });

  await t.test("cruce automático bajo el bloqueo de la fábrica, sin suplir al analista ni crear otra biometría", async t => {
    const webhookSecret = randomBytes(32).toString("base64url");
    const original = record.digest("fuente-cifrada");
    const faceHash = record.digest("veriface:" + initial.face);
    const docHash = record.digest("document:" + "D".repeat(10));
    const origin = "https://finserpay.com";
    const webhook = origin + "/api/auco/webhook";
    const company = "organizacion-sintetica";
    const config = { origin, webhook, productionAucoEnabled: () => true,
      productionKeys: () => ({ whatsapp:true, company:record.digest(company) }) };
    let answers, checked, originalName;
    const start = async (pending = true, change = {}) => {
      await setup(change, pending);
      answers = [];
      checked = 0;
      originalName = initial.fullName;
    };
    const modules = {
      ...dependencies,
      "@/lib/prisma": { default: { ...prisma, $queryRaw: (parts,...params) => prisma.$queryRawUnsafe(
        parts.map((s,i)=>i ? "$"+i+s : s).join(""), ...params) } },
      "./config": config, "./analyst-surname": service, "./reissue": { reconcileReissue: async()=>{} },
      "./identity-rejection": { rejectInvalidatedIdentity: async () => null },
      "./provider-validated-face": { resumeProviderValidatedFace: async () => null },
      "./draft": { prepare: async()=>prepared, authorizeAdvisor: async()=>initial.actorId },
      "./verify": { verifyAucoPdf: async()=>Buffer.from("%PDF-checked-test") },
      "./original-identity": { originalIdentityProof: async (draftId, expected) => {
        assert.equal(locked,true);
        assert.equal(draftId,id);
        assert.deepEqual({...expected},{ documentNumber:initial.documentNumber, fullName:initial.fullName,
          registeredSurname:candidate.registeredSurname, assessmentId:initial.snapshot.dataCreditoAssessmentId });
        checked++;
        if (expected.fullName !== originalName) return null;
        return answers.length ? answers.shift() : original;
      } },
    };
    const server = {};
    runInNewContext(compileAuco("server"),{exports:server,require(name){assert.ok(name in modules,name);return modules[name];},
      process:{env:{AUCO_PRODUCTION_WEBHOOK_SECRET:webhookSecret}},Buffer,Response,URL,Request,AbortSignal,Error,setTimeout,
      fetch:async(url,options)=>{
        assert.equal(url,"https://api.auco.ai/v1.5/ext/company");
        assert.equal(options.method,"GET");
        return Response.json({name:"FINSER PAY",id:company,webhooks:[{url:webhook,id:"default",
          header:{key:"Authorization",value:"Bearer "+webhookSecret}}]});
      }});
    const notify = () => server.reconcileAuco(faceHash,"veriface");
    const recheck = () => server.recheckAucoReview(id, actor);
    const approved = { status: "APPROVED", approvedAt: candidate.approvedAt };
    const refresh = () => server.handleAuco(new Request(origin+"/api/creditos/borradores/"+id+"/auco",{
      method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify({action:"refresh"}),
    }),id);
    async function restarted(change = {}, priorChange = {}, unused = false) {
      await start(unused, {face:"C".repeat(16), startedAt:initial.startedAt-20000,
        contactAuthorizedAt:initial.startedAt-20000, ...priorChange});
      if (unused) await db.exec('DELETE FROM "AucoWebhookInbox"');
      const prior = await processRow();
      nextReference = "a80edd54-b93e-4deb-97ad-3b30159d0098";
      const current = { ...initial, destination:{phone:initial.phone, reference:nextReference, changes:[]},
        faceRestart: { actorId: actor, at:initial.startedAt, previousRevision:prior.revision,
          previousReference:prior.processUuid, previousFaceHash:prior.faceHash, previousSealed:prior.sealed, ...change } };
      const revision = prior.revision + 1;
      const sealed = record.sealReceipt({...prior, revision, state:"FACE_RESERVED"}, {...current,face:undefined});
      await db.query(`UPDATE "AucoFactoryProcess" SET "state"='FACE_RESERVED', "revision"=$2, "sealed"=$1, "faceHash"=NULL`, [sealed,revision]);
      await db.query(`INSERT INTO "AucoFactoryAudit" ("draftId","revision","state") VALUES ($1,$2,'FACE_RESERVED')`, [id,revision]);
      const pending = await evidence.writeReceipt(prisma, await processRow(), "FACE_PENDING", current);
      await evidence.writeReceipt(prisma, pending, "REVIEW", current);
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
        VALUES ($1,'veriface',$2,'APPROVED',true,false)`, [record.digest("nuevo-aviso"),faceHash]);
      invalid = true;
      directAnswers = [approved, approved, approved];
      return prior;
    }
    await t.test("sustituir una invitación sin capturas conserva la revisión normal de apellido", async()=>{
      await restarted({}, {}, true);
      invalid = false;
      assert.equal((await inspect()).available, true);
      assert.equal((await approve(await decision())).sent, true);
      assert.equal(directReads, 0);
      assert.equal(reads, 2);
      assert.equal(pushes, 1);
      const receipt = record.openReceipt(await processRow());
      assert.equal(receipt.surnameReview.actorId, actor);
      assert.equal(receipt.faceRestart.previousRevision, 2);
    });
    await t.test("segunda invitación aprobada con evidencia tardía conserva el reinicio y solo envía tras la relectura nominal", async()=>{
      const prior = await restarted();
      await notify();
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(directReads, 0);
      assert.equal((await recheck()).state, "SIGN_PENDING");
      assert.equal(directReads, 3);
      assert.equal(pushes, 1);
      const receipt = record.openReceipt(await processRow());
      assert.equal(receipt.faceRestart.previousSealed, prior.sealed);
      assert.equal(receipt.face, initial.face);
      assert.equal(receipt.recheckedBy, actor);
      assert.equal(receipt.surnameReview, undefined);
    });
    await t.test("sin secuencia exacta, comprobante previo íntegro o confirmación limpia, el reinicio sigue en revisión", async()=>{
      for (const [change, priorChange] of [
        [{previousSealed:"alterado"}], [{previousRevision:2}], [{previousFaceHash:faceHash}],
        [{previousReference:"otra"}], [{}, {original:{folio:"ya-enviado"}}], [{}, {faceRestart:{}}],
        [{}, {signature:{code:"D".repeat(10)}}], [{}, {phone:"+573000000001"}],
      ]) {
        await restarted(change, priorChange);
        assert.equal((await recheck()).state, "REVIEW");
        assert.equal(directReads, 0);
        assert.equal(pushes, 0);
      }
      for (const sql of [
        `UPDATE "AucoFactoryAudit" SET state='SIGN_RESERVED' WHERE revision=1`,
        `UPDATE "AucoFactoryAudit" SET state='FACE_PENDING' WHERE revision IN (3,4)`,
        `UPDATE "AucoFactoryAudit" SET state='FACE_RESERVED' WHERE revision=5`,
        `DELETE FROM "AucoFactoryAudit" WHERE revision=2`,
        `UPDATE "AucoWebhookInbox" SET "needsReview"=true WHERE "eventKey"='${record.digest("aviso")}'`,
        `DELETE FROM "AucoWebhookInbox" WHERE "eventKey"='${record.digest("nuevo-aviso")}'`,
      ]) {
        await restarted();
        await db.exec(sql);
        assert.equal((await recheck()).state, "REVIEW");
        assert.equal(directReads, 0);
        assert.equal(pushes, 0);
      }
      const prior = await restarted();
      conflict = () => db.query('UPDATE "AucoWebhookInbox" SET "needsReview"=true WHERE "processHash"=$1', [prior.faceHash]);
      await assert.rejects(recheck());
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(pushes, 0);
    });
    await t.test("solo el analista puede retomar la captura completa recuperada y el flujo ordinario la verifica dos veces", async()=>{
      await start(false);
      invalid = true;
      directAnswers = [approved, approved, approved];
      assert.equal((await inspect()).available, false);
      await notify();
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(directReads, 0);
      assert.equal((await recheck()).state, "SIGN_PENDING");
      assert.equal(directReads, 3);
      assert.equal(checked, 0);
      assert.equal(pushes, 1);
      const row = await processRow();
      const receipt = record.openReceipt(row);
      assert.equal(receipt.recheckedBy, actor);
      assert.equal(receipt.surnameReview, undefined);
      assert.equal(receipt.identityAt, approved.approvedAt);
      assert.equal(receipt.face, initial.face);
      assert.equal(receipt.actorId, initial.actorId);
      assert.equal(receipt.signed, undefined);
      const audit = (await db.query('SELECT state FROM "AucoFactoryAudit" ORDER BY revision')).rows;
      assert.deepEqual(audit.map(r => r.state), ["FACE_RESERVED","FACE_PENDING","REVIEW","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED","SIGN_PENDING"]);
    });
    await t.test("una relectura ambigua, vencida o con alertas no habilita el folio", async()=>{
      for (const answer of [
        {status:"REVIEW"}, {status:"BLOCKED"}, {status:"INVALIDATED"}, {status:"INPROGRESS"},
        {status:"APPROVED"}, {...approved,approvedAt:initial.startedAt-1}, {...approved,approvedAt:Date.now()+180000},
      ]) {
        await start(false);
        invalid = true;
        directAnswers = [answer, approved, approved];
        assert.equal((await recheck()).state, "REVIEW");
        assert.equal((await processRow()).revision, 3);
        assert.equal(pushes, 0);
      }
      for (const sql of ['UPDATE "AucoWebhookInbox" SET "needsReview"=true', 'DELETE FROM "AucoWebhookInbox"']) {
        await start(false);
        invalid = true;
        directAnswers = [approved, approved, approved];
        await db.exec(sql);
        assert.equal((await recheck()).state, "REVIEW");
        assert.equal(directReads, 0);
        assert.equal(pushes, 0);
      }
      await start(false);
      invalid = true;
      directAnswers = [approved, approved, {status:"REVIEW"}];
      assert.equal((await recheck()).state, "REVIEW");
      assert.equal(directReads, 3);
      assert.equal(pushes, 0);
    });
    await t.test("el analista no puede omitir el cruce de apellido ni los controles de la reserva", async()=>{
      await start(false);
      answers = [null];
      directAnswers = [approved, approved, approved];
      assert.equal((await recheck()).state, "REVIEW");
      assert.equal(checked, 1);
      assert.equal(directReads, 0);
      assert.equal(pushes, 0);
      await start(false);
      invalid = true;
      directAnswers = [approved, approved, approved];
      conflict = true;
      await assert.rejects(recheck());
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(pushes, 0);
    });
    await t.test("la diferencia de un nombre se verifica con DataCrédito desde el aviso o la revalidación", async()=>{
      for (const nominal of [false, true]) {
        await start(!nominal);
        nameReview = { evidence: nameCandidate };
        const prior = await processRow();
        if (nominal) assert.equal((await recheck()).state, "SIGN_PENDING");
        else await notify();
        assert.deepEqual(candidateRequests, [{ automatic:true, allowGivenNameOcr:true }]);
        assert.equal(checked, 2);
        assert.equal(reads, 2);
        assert.equal(pushes, 1);
        const row = await processRow();
        const receipt = record.openReceipt(row);
        assert.equal(row.state, "SIGN_PENDING");
        assert.equal(row.faceHash, prior.faceHash);
        assert.equal(receipt.face, initial.face);
        assert.equal(receipt.fullName, initial.fullName);
        assert.equal(receipt.recheckedBy, nominal ? actor : undefined);
        assert.equal(receipt.surnameReview.reason, "GIVEN_NAME_OCR");
        assert.equal(receipt.surnameReview.method, "DATACREDITO");
        assert.equal(receipt.surnameReview.originalProof, original);
        assert.equal(receipt.surnameReview.actorId, undefined);
        await server.reconcileAuco(docHash, "document");
        await notify();
        assert.equal((await processRow()).state, "SIGNED");
        assert.equal(pushes, 1);
      }
    });
    await t.test("un nombre y dos apellidos con una letra mal leída exigen el original de DataCrédito y conservan un solo folio", async t => {
      const saved = { initial, draft, credit, prepared };
      t.after(() => { ({ initial, draft, credit, prepared } = saved); });
      ({ initial, draft, credit } = fixture("BEATRIZ VEGA PRUEBA"));
      prepared = prepareFixture();
      let reading;
      const creator = "owner@demo.local";
      const clientModule = {};
      const imports = { ...dependencies, "node:buffer": { Buffer }, "./face-retry": await load("auco/face-retry") };
      const originalIdentity = {};
      const originalDeps = { ...dependencies, "@/lib/datacredito/identity": await load("datacredito/identity"),
        "@/lib/datacredito/config": {}, "@/lib/datacredito/draft-approval": {},
        "@/lib/datacredito/secure-record": {}, "@/lib/datacredito/storage": {} };
      runInNewContext(compileAuco("original-identity"), { exports: originalIdentity, require(name) {
        assert.ok(name in originalDeps, name); return originalDeps[name];
      } });
      t.mock.method(modules["./original-identity"], "originalIdentityProof", async (draftId, expected) => {
        assert.equal(locked, true);
        assert.equal(draftId, id);
        assert.equal(expected.assessmentId, initial.snapshot.dataCreditoAssessmentId);
        checked++;
        const payload = { status: "ACCEPTED", content: { respuesta: { validacion: { conInformacion: true, datosBasicos: {
          conInformacion: true, estadoDocumento: "VIGENTE", tipoDocumento: "CC",
          numeroDocumento: initial.documentNumber, nombreCompleto: originalName,
        } } } } };
        return originalIdentity.matchesOriginalIdentity(payload, expected) ? original : null;
      });
      const finalRecovery = {};
      runInNewContext(compileAuco("final-face-recovery"), { exports: finalRecovery, require(name) {
        assert.ok(name in dependencies, name); return dependencies[name];
      } });
      modules["./final-face-recovery"] = finalRecovery;
      runInNewContext(compileAuco("client"), {
        exports: clientModule, process: { env: {}, versions: { node: "test" } }, URL, Uint8Array, AbortSignal, TextDecoder,
        require(name) { assert.ok(name in imports, name); return imports[name]; },
        async fetch(url, options) {
          assert.equal(options.method, "GET");
          assert.equal(url.pathname, "/v1.5/ext/veriface");
          assert.equal(url.searchParams.get("code"), initial.face);
          return Response.json({
            country: "CO", identificationType: "CC", identificationNumber: initial.documentNumber,
            name: initial.fullName, code: initial.face, custom: { reference: (await processRow()).processUuid },
            email: creator, platform: "whatsapp", phone: initial.phone, status: "APPROVED", finish: true,
            hash: "synthetic-hash", ocrData: reading, attempts: [{
              successful: true, date: new Date(initial.startedAt + 1000).toISOString(), identificationCardData: reading,
              identificationCardFront: "https://evidence.invalid/front", identificationCardBack: "https://evidence.invalid/back",
              photo: "https://evidence.invalid/photo",
            }],
          });
        },
      });
      const client = clientModule.createAucoCreditClient({ creator, puk: "puk_" + "q".repeat(32), prk: "prk_" + "p".repeat(32) });
      for (const method of ["inspectSurname", "getFace", "inspectFinalFaceApproval"]) t.mock.method(api, method, client[method]);
      const eventKey = record.digest(JSON.stringify(["auco-v1", "veriface", faceHash, "APPROVED", true, "", false]));
      for (const [givenNames, surname, canonical] of [
        ["BEATRIS", "VEGA PRUEBA", false],
        ["BEATRIS", "VEGA PRUEBA", true],
        ["BEATRIZ", "VIGA PRUEBA", true],
        ["BEATRIZ", "VEGA PRUEBO", true],
      ]) {
        reading = { givenNames, surname, name: givenNames + " " + surname,
          fullName: surname + " " + givenNames, documentNumber: initial.documentNumber };
        await start();
        if (canonical) {
          await db.query('UPDATE "AucoWebhookInbox" SET "eventKey"=$1', [eventKey]);
          assert.ok(await evidence.finalFaceNoticeAt(prisma, await processRow()));
        } else {
          await notify();
          assert.equal((await processRow()).state, "REVIEW");
          assert.equal(checked, 0);
          assert.equal(pushes, 0);
          continue;
        }
        originalName = reading.name;
        await notify();
        assert.equal(checked, 1, reading.name);
        assert.equal((await processRow()).state, "REVIEW");
        assert.equal(pushes, 0);
        originalName = initial.fullName;
        assert.equal((await recheck()).state, "SIGN_PENDING", reading.name);
        assert.equal(checked, 3);
        const receipt = record.openReceipt(await processRow());
        assert.equal(receipt.surnameReview.reason, "SINGLE_NAME_OCR");
        assert.equal(receipt.surnameReview.method, "DATACREDITO");
        assert.equal(receipt.surnameReview.originalProof, original);
        assert.equal(receipt.surnameReview.registeredSurname, "VEGA PRUEBA");
        assert.equal(receipt.surnameReview.readSurname, surname);
        assert.equal(receipt.fullName, initial.fullName);
        assert.equal(receipt.face, initial.face);
        await notify();
        await server.reconcileAuco(docHash, "document");
        assert.equal((await processRow()).state, "SIGNED");
        assert.equal(pushes, 1);
      }
    });
    await t.test("la aprobación manual de apellido no puede resolver una diferencia de nombres", async()=>{
      await start(false);
      const oldDecision = await decision();
      nameReview = { evidence: nameCandidate, unprompted:true };
      candidateRequests = [];
      assert.equal((await inspect()).available, false);
      await assert.rejects(approve(oldDecision));
      assert.deepEqual(candidateRequests, [
        { automatic:false, allowGivenNameOcr:false },
        { automatic:false, allowGivenNameOcr:false },
      ]);
      assert.equal((await processRow()).state, "REVIEW");
      assert.equal(checked, 0);
      assert.equal(pushes, 0);
    });
    await t.test("la diferencia de un nombre queda en revisión con DataCrédito ausente o distinto", async()=>{
      for (const situation of ["sin-evidencia", "otro-nombre", "otro-apellido", "fuente-cambió"]) {
        await start(false);
        nameReview = { evidence: nameCandidate };
        if (situation === "sin-evidencia") answers = [null];
        if (situation === "otro-nombre") originalName = "ANA VEGA PRUEBA";
        if (situation === "otro-apellido") nameReview.evidence = { ...nameCandidate, readSurname: "VEGA PRUEBO" };
        if (situation === "fuente-cambió") answers = [original, record.digest("otra-fuente")];
        assert.equal((await recheck()).state, "REVIEW", situation);
        assert.equal(pushes, 0, situation);
        assert.equal(checked, situation === "otro-apellido" ? 0 : situation === "fuente-cambió" ? 2 : 1, situation);
      }
    });
    await t.test("AUCO aprobado y DataCrédito original coincidente dan un solo envío y cierre verificado", async()=>{
      await start();
      await notify();
      assert.equal((await processRow()).state,"SIGN_PENDING");
      assert.equal(checked,2);
      assert.equal(pushes,1);
      const decision = record.openReceipt(await processRow()).surnameReview;
      assert.equal(decision.method,"DATACREDITO");
      assert.equal(decision.actorId,undefined);
      assert.equal(decision.originalProof,original);
      assert.equal(decision.sourceRevision,3);
      await server.reconcileAuco(docHash,"document");
      assert.equal(checked,3);
      assert.equal((await processRow()).state,"SIGNED");
      await notify();
      assert.equal(pushes,1);
    });
    await t.test("carrera con el asesor y llegada posterior del aviso firmado", async()=>{
      await start();
      await db.exec('DELETE FROM "AucoWebhookInbox"');
      assert.equal((await (await refresh()).json()).state,"REVIEW");
      assert.equal(checked,0);
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
        VALUES ($1,'veriface',$2,'APPROVED',true,false)`,[record.digest("segundo"),faceHash]);
      assert.equal((await (await refresh()).json()).state,"REVIEW");
      assert.equal(pushes,0);
      await notify();
      assert.equal((await processRow()).state,"SIGN_PENDING");
      assert.equal(pushes,1);
    });
    await t.test("sin respaldo independiente queda disponible la revisión manual", async()=>{
      await start();
      answers=[null];
      await notify();
      assert.equal((await processRow()).state,"REVIEW");
      assert.equal((await inspect()).available,true);
      assert.equal(pushes,0);
      assert.equal(checked,1);
    });
    await t.test("un cambio previo al envío o al cierre invalida la decisión", async()=>{
      for (const duringSign of [false,true]) {
        await start();
        answers=[original,...(duringSign?[original]:[]),record.digest("otra-fuente")];
        await notify();
        if (duringSign) await server.reconcileAuco(docHash,"document");
        assert.equal((await processRow()).state,"REVIEW");
        assert.equal(pushes,duringSign?1:0);
        await notify();
        assert.equal(pushes,duringSign?1:0);
      }
    });
    await t.test("no hay reenvío tras un timeout ni automatización con aviso adverso",async()=>{
      await start();
      lost=true;
      await notify();
      await notify();
      assert.equal((await processRow()).state,"REVIEW");
      assert.equal(pushes,1);
      await start();
      await db.exec('UPDATE "AucoWebhookInbox" SET "needsReview"=true');
      await notify();
      assert.equal(checked,0);
      assert.equal(pushes,0);
    });
  });
});
