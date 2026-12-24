import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

function compile(name, dependencies, globals = {}) {
  const file = new URL("../lib/auco/" + name + ".ts", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  runInNewContext(outputText, {
    exports, Buffer, URL, AbortSignal, TextDecoder, process,
    require(key) {
      assert.ok(Object.hasOwn(dependencies, key), "Dependencia inesperada: " + key);
      return dependencies[key];
    },
    ...globals,
  }, { filename: fileURLToPath(file) });
  return exports;
}

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false });
const load = name => jiti.import("../lib/" + name + ".ts");
const record = await load("auco/record");
const evidence = await load("auco/evidence");
const errors = await load("credit-approval-errors");
const contract = await load("credit-amortization-contract");
const { calculateFrenchAmortization } = await load("credit-amortization");
const keys = { creator: "owner@demo.local", puk: "puk_" + "q".repeat(32), prk: "prk_" + "p".repeat(32), whatsapp: true };
const config = { productionAucoEnabled: () => true, productionKeys: () => keys };
const reference = "12345678-aaaa-42cd-b001-123456789abc";
const phone = "+573000000019";
const signerId = "01";
const code = "D".repeat(10);
const face = "B".repeat(16);
const channel = "whatsapp";
const event = (action, timestamp) => ({ action, platform: "WHATSAPP", participant: signerId, by: phone, timestamp });
const roadmap = (...activityLog) => ({ documentCode: code, participants: [{ id: signerId, phone, role: "SIGNER" }], activityLog });

function clientWith(fetch) {
  return compile("client", {
    "server-only": {}, "./config": config, "./face-retry": compile("face-retry", { "node:crypto": crypto }),
    "node:crypto": crypto, "node:buffer": { Buffer },
  }, { fetch });
}

test("el fallo de entrega requiere recordatorio posterior al mismo WhatsApp y firma posterior inequívoca", async () => {
  const identityAt = Date.now() - 100_000;
  const failure = event("NOTIFICATION_FAILED_SIGN", identityAt + 1000);
  const reminder = event("REMINDER_SIGN", identityAt + 2000);
  const signature = event("PARTICIPANT_SIGN", identityAt + 3000);
  let log = roadmap(failure);
  const client = clientWith(async () => Response.json(log)).createAucoCreditClient(keys);
  const query = { code, signerId, phone, channel, identityAt };
  const read = () => client.getRoadmap(query);
  assert.equal((await read()).canRemind, true);
  log = roadmap(failure, reminder, signature);
  assert.equal((await read()).signed, true);
  delete log.participants[0].phone;
  assert.equal((await read()).signed, true);
  log.activityLog[1] = { ...reminder, by: undefined };
  assert.equal((await read()).review, true);
  log = roadmap(failure, reminder, signature);
  assert.equal((await client.getRoadmap({ ...query, identityAt: undefined })).review, true);
  for (const entries of [
    [failure, signature], [reminder, failure, signature], [failure, signature, reminder],
    [failure, { ...reminder, timestamp: failure.timestamp }, signature],
    [failure, { ...reminder, by: "+573000000018" }, signature],
    [failure, { ...reminder, participant: "02" }, signature],
    [failure, reminder, { ...signature, platform: "EMAIL" }],
    [failure, reminder, event("PARTICIPANT_REJECT", identityAt + 2500), signature],
    [failure, reminder, signature, signature],
  ]) {
    log = roadmap(...entries);
    const result = await read();
    assert.ok(result.review && !result.signed && !result.canRemind);
  }
  for (const update of [{ signerId: "" }, { channel: "web" }, { code: "invalid" }, { phone: "1234" }]) {
    await assert.rejects(client.remindDocument({ ...query, ...update }), /AUCO_INPUT/);
  }
});

function draftFixture() {
  const { row, credit } = aucoFolioFixture();
  row.payload.clienteCorreo = "firmante@demo.local";
  const draft = { ...row, imei: row.payload.imei };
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
  const source = Buffer.from("%PDF-synthetic");
  const startedAt = Date.now() - 60_000;
  const receipt = {
    startedAt, actorId: row.usuarioId, contactAuthorizedAt: startedAt, channel,
    fingerprint: record.fingerprint(draft), face, documentNumber: draft.clienteDocumento,
    fullName: credit.clienteNombre, email: row.payload.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
    destination: { phone, reference, changes: [] }, identityAt: startedAt + 2000,
    original: { folio: credit.folio, name: "folio.pdf", sha: record.digest(source), bytes: source.toString("base64") },
    signature: { code, signerId: "" },
  };
  const prepared = {
    fingerprint: receipt.fingerprint, snapshot: receipt.snapshot,
    signer: { phone: receipt.phone, identification: receipt.documentNumber, name: receipt.fullName, email: receipt.email },
    render: async () => assert.fail("El recordatorio no genera otro folio"),
  };
  return { draft, receipt, prepared };
}

function responses({ identityAt, documentNumber, fullName: name, email, original }) {
  const signerBinding = crypto.createHmac("sha256", keys.prk).update(JSON.stringify([
    "finser.auco.production.six-photo.whatsapp-phone-otp.v1", keys.creator, reference,
    documentNumber, name, email, phone, original.sha,
  ])).digest("hex");
  const ocr = { name, fullName: name, documentNumber };
  return {
    "/veriface": {
      custom: { reference }, code: face, country: "CO", identificationType: "CC", identificationNumber: documentNumber,
      name, phone, email: keys.creator, platform: channel, status: "APPROVED", finish: true, hash: "a".repeat(64),
      ocrData: ocr, attempts: [{ successful: true, date: identityAt, identificationCardData: ocr,
        identificationCardFront: "https://synthetic.invalid/front", identificationCardBack: "https://synthetic.invalid/back",
        photo: "https://synthetic.invalid/photo" }],
    },
    "/document": {
      code, status: "CREATED", custom: { reference, signerBinding }, signProfile: [{
        id: signerId, phone, name, email, role: "SIGNER", status: "NOTIFICATION", notification: true, otpCode: true,
        camera: true, options: { whatsapp: true, both: false, otpCode: "phone", camera: "photo" },
      }],
    },
    "/document/roadmap": roadmap(event("NOTIFICATION_SIGN", identityAt + 1000)),
    "/document/reminder": { message: "OK" },
  };
}

test("el analista recuerda una firma pendiente sin reemplazar el folio, el contacto ni la validación", async t => {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY = crypto.randomBytes(32).toString("base64url");
  const db = new PGlite();
  t.after(async () => {
    if (key === undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY = key;
    await db.close();
  });
  await db.waitReady;
  t.mock.method(globalThis, "fetch", () => assert.fail("No se permite tráfico externo"));
  await db.exec(`
    CREATE TABLE "Credito" (id integer PRIMARY KEY);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "estado" text, "creditoId" integer, "currentStep" integer, "clienteDocumento" text,
      "imei" text, "payload" jsonb, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz
      );
  `);
  for (const file of ["setup-auco-webhook.sql", "setup-auco-factory.sql"]) {
    await db.exec(readFileSync(new URL("../scripts/" + file, import.meta.url), "utf8"));
  }
  const transactionQueries = [];
  const prisma = {
    async $queryRawUnsafe(sql, ...values) { return (await db.query(sql, values)).rows; },
    $transaction: run => db.transaction(tx => run({
      async $queryRawUnsafe(sql, ...values) {
        transactionQueries.push({ sql, values });
        return (await tx.query(sql, values)).rows;
      },
    })),
  };
  const processRow = async () => (await db.query('SELECT * FROM "AucoFactoryProcess"')).rows[0];
  const current = async () => record.openReceipt(await processRow());
  const { draft, receipt, prepared } = draftFixture();
  const { id } = draft;
  const actor = 72;
  const calls = [];
  let locked = false, now, provider, beforeReserve;
  async function setup(change = {}, phase = "SIGN_PENDING") {
    calls.length = 0;
    transactionQueries.length = 0;
    now = Date.now();
    beforeReserve = undefined;
    provider = responses(receipt);
    await db.exec('TRUNCATE "CreditoBorrador", "AucoFactoryAudit", "AucoFactoryProcess", "AucoWebhookInbox"');
    await db.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","estado","currentStep","clienteDocumento","imei","payload")
      VALUES ($1,$2,$3,'ABIERTO',4,$4,$5,$6)`, [id,draft.usuarioId,draft.sedeId,draft.clienteDocumento,draft.imei,draft.payload]);
    await db.query('INSERT INTO "AucoFactoryProcess" ("draftId") VALUES ($1)', [id]);
    return evidence.writeReceipt(prisma, await processRow(), phase, { ...receipt, ...change });
  }
  const client = clientWith(async (url, options) => {
    const path = url.pathname.slice("/v1.5/ext".length);
    assert.equal(url.origin, "https://api.auco.ai");
    if (options.method === "PUT") {
      calls.push(path);
      assert.equal(path,"/document/reactivate");
      assert.equal(options.headers.Authorization,keys.prk);
      assert.equal(options.redirect,"error");
      assert.deepEqual(JSON.parse(options.body),{code,email:keys.creator});
      assert.equal((await current()).reactivationRequest.status,"RESERVED");
      assert.equal(locked,true);
      if (!provider[path]) throw Error("Respuesta perdida");
    } else if (options.method === "POST") {
      calls.push(path);
      assert.equal(path, "/document/reminder");
      assert.equal(url.search, "");
      assert.deepEqual(JSON.parse(options.body), { code: code + signerId });
      assert.equal(options.headers.Authorization, keys.prk);
      assert.equal(options.redirect, "error");
      assert.equal((await current()).signatureReminder.status, "RESERVED");
      assert.equal(locked, true);
      if (!provider[path]) throw Error("Conexión interrumpida");
    } else {
      assert.equal(options.method, "GET");
      assert.equal(url.searchParams.get("code"), path === "/veriface" ? face : code);
      assert.equal(options.headers.Authorization, keys.puk);
    }
    return Response.json(provider[path]);
  });
  const dependencies = {
    "server-only": {}, "node:crypto": crypto, "@/lib/prisma": { default: prisma },
    "@/lib/credit-amortization-contract": contract, "@/lib/credit-approval-errors": errors,
    "@/lib/firmaseguro-storage": { tryAcquireSolicitudOperationLock: async () => {
      if (locked) return null;
      locked = true;
      return { release: async () => { locked = false; } };
    } },
    "./record": record, "./evidence": evidence, "./client": client, "./config": config,
    "./original-identity": { originalIdentityProof: async () => null },
    "./draft": { prepare: async () => prepared },
    "./server": { confirmOrganization: async () => beforeReserve?.() },
  };
  const service = compile("signature-reminder", dependencies, { Date: class extends Date { static now() { return now; } } });
  const recovery = compile("signature-reactivation", {...dependencies,"./signature-reminder":service});
  const inspect = () => service.inspectAucoSignatureReminder(id, actor);
  const send = (proof, user = actor) => service.sendAucoSignatureReminder(id, user, proof);

  await t.test("reactiva únicamente el mismo folio con rechazo accidental o vencimiento confirmado",async()=>{
    await db.exec(`
      CREATE TABLE "Usuario" (id int,"rolId" int,"sedeId" int,activo boolean);
      CREATE TABLE "Rol" (id int,nombre text);
      CREATE TABLE "Sede" (id int,"aliadoId" int,activa boolean);
      CREATE TABLE "Aliado" (id int,codigo text,activo boolean);
      INSERT INTO "Usuario" VALUES (72,1,3,true);
      INSERT INTO "Rol" VALUES (1,'ANALISTA_APROBACION');
      INSERT INTO "Sede" VALUES (3,4,true);
      INSERT INTO "Aliado" VALUES (4,'FINSERPAY',true);`);
    const hold=async(status="REJECTED")=>{
      const first=await setup();
      const row=await evidence.writeReceipt(prisma,first,"BLOCKED",receipt);
      const key=status==="EXPIRED" ? record.digest("finser.auco.expired-document.v1:"+row.docHash) :
        record.digest(JSON.stringify(["auco-v1","document",row.docHash,status,null,signerId,true]));
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview","receivedAt")
        VALUES ($1,'document',$2,$3,NULL,true,$4),($5,'veriface',$6,'APPROVED',true,false,$4)`,
        [key,row.docHash,status,new Date(receipt.identityAt+2500),record.digest("face"),row.faceHash]);
      provider["/document"].status=status;
      const trace=provider["/document/roadmap"];
      trace.author={email:keys.creator};
      if (status==="REJECTED") {
        provider["/document"].signProfile[0].status="REJECT";
        trace.activityLog.push(event("PARTICIPANT_REJECT",receipt.identityAt+2000));
      }
      provider["/document/reactivate"]={notifications:1,users:[receipt.fullName]};
      return row;
    };
    const offer=()=>recovery.inspectAucoReactivation(id,actor);
    const reason="El cliente autorizó el mismo folio.";
    const confirm=(proof,patch={},user=actor)=>recovery.reactivateAucoSignature(id,user,
      {proof,reason,confirm:true,sameCustomer:true,suffix:phone.slice(-4),...patch});
    for (const status of ["REJECTED","EXPIRED"]) {
      const row=await hold(status);
      const view=await offer();
      assert.equal(view.outcome,status);
      assert.deepEqual(Object.keys(view).sort(),["available","outcome","proof","suffix"]);
      await assert.rejects(confirm(view.proof,{},actor+1));
      for (const patch of [{suffix:"0000"},{reason:" "},{sameCustomer:false},{confirm:false}]) {
        await assert.rejects(confirm(view.proof,patch));
      }
      assert.deepEqual(calls,[]);
      const results=await Promise.allSettled([confirm(view.proof),confirm(view.proof)]);
      assert.equal(results.filter(r=>r.status==="fulfilled").length,1,results[0].reason?.stack);
      await assert.rejects(confirm(view.proof));
      assert.equal((await offer()).available,false);
      assert.deepEqual(calls,["/document/reactivate"]);
      const saved=await processRow(), value=record.openReceipt(saved);
      assert.equal(saved.state,"BLOCKED");
      assert.equal(saved.revision,row.revision+2);
      assert.equal(saved.docHash,row.docHash);
      assert.equal(saved.faceHash,row.faceHash);
      assert.equal(value.reactivationRequest.actorId,actor);
      assert.equal(value.reactivationRequest.reason,reason);
      assert.equal(value.reactivationRequest.status,"ACCEPTED");
      assert.equal(record.matchesReactivationRequest(saved.revision,value,value.reactivationRequest.notices),true);
      assert.deepEqual(value.original,receipt.original);
    }
    for (const mutate of [
      ()=>delete provider["/document/roadmap"].author,
      ()=>provider["/document/roadmap"].author.email="other@demo.local",
      ()=>provider["/document/roadmap"].activityLog.push(event("PARTICIPANT_SIGN",receipt.identityAt+3000)),
      ()=>provider["/document/roadmap"].activityLog[1].platform="EMAIL",
      ()=>provider["/document/roadmap"].activityLog[1].by="+573000000020",
      ()=>provider["/document/roadmap"].activityLog[1].signals=[{severity:"ALERT"}],
      ()=>provider["/document"].signProfile[0].status="FINISH",
      ()=>provider["/document"].signProfile[0].camera=false,
      ()=>provider["/document"].status="FINISH",
      ()=>provider["/veriface"].status="INVALIDATED",
    ]) {
      const row=await hold();
      const view=await offer();
      mutate();
      await assert.rejects(confirm(view.proof));
      assert.deepEqual(calls,[]);
      assert.deepEqual(await processRow(),row);
    }
    for (const mutate of [
      row=>db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,"needsReview")
        VALUES ($1,'document',$2,'FINISH',false)`,[record.digest("finish"),row.docHash]),
      row=>db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,"needsReview")
        VALUES ($1,'document',$2,'REJECT',true)`,[record.digest("alert"),row.docHash]),
      ()=>db.exec(`UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()`),
      ()=>db.exec(`UPDATE "Rol" SET nombre='ASESOR'`),
    ]) {
      const row=await hold();
      const view=await offer();
      beforeReserve=()=>mutate(row);
      await assert.rejects(confirm(view.proof));
      assert.deepEqual(calls,[]);
      assert.deepEqual(await processRow(),row);
    }
    await db.exec(`UPDATE "Rol" SET nombre='ADMIN'`);
    for (const response of [null,{notifications:2,users:[receipt.fullName]},{notifications:1,users:["Otro firmante"]}]) {
      await hold();
      provider["/document/reactivate"]=response;
      const {proof}=await offer();
      await assert.rejects(confirm(proof),error=>error.code==="AUCO_REACTIVATION_UNCERTAIN");
      await assert.rejects(confirm(proof));
      assert.equal((await current()).reactivationRequest.status,"UNCERTAIN");
      assert.deepEqual(calls,["/document/reactivate"]);
    }
  });

  await t.test("un folio asignado al correo no ofrece recordatorio por WhatsApp", async () => {
    const before = await setup({ signatureDelivery: { channel: "email" } });
    const offer = await inspect();
    assert.equal(offer.available, false);
    assert.match(offer.reason, /correo electrónico registrado/);
    await assert.rejects(send(`${Date.now()+60000}.${"a".repeat(64)}`));
    assert.equal(calls.length, 0);
    assert.deepEqual(await processRow(), before);
  });

  await t.test("reserva antes del POST, rechaza la repetición, limita a tres y espera cinco minutos", async () => {
    const start = await setup();
    const view = await inspect();
    assert.equal(view.available, true);
    assert.equal(view.suffix, phone.slice(-4));
    assert.match(view.proof, /^\d{13}\.[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(view).sort(), ["available", "proof", "suffix"]);
    await assert.rejects(send(view.proof, actor + 1));
    assert.equal(calls.length, 0);
    const results = await Promise.allSettled([send(view.proof), send(view.proof)]);
    assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
    assert.equal(results.find(item => item.status === "fulfilled").value.state, "SIGN_PENDING");
    await assert.rejects(send(view.proof));
    assert.deepEqual(calls, ["/document/reminder"]);
    const row = await processRow();
    assert.equal(row.state, "SIGN_PENDING");
    assert.equal(row.faceHash, start.faceHash);
    assert.equal(row.docHash, start.docHash);
    assert.deepEqual(await current(), { ...receipt, signature: { code, signerId },
      signatureReminder: { actorId: actor, count: 1, status: "ACCEPTED", at: now } });
    for (let n = 2; n <= 3; n++) {
      now += 299_999;
      assert.equal((await inspect()).available, false);
      now++;
      await send((await inspect()).proof);
      assert.equal((await current()).signatureReminder.count, n);
    }
    now += 300_000;
    assert.equal((await inspect()).available, false);
    assert.equal(calls.length, 3);
  });

  await t.test("un error de entrega admite recordatorio y una respuesta ambigua nunca repite el envío", async () => {
    for (const reply of [null, { message: "OK", error: true }]) {
      await setup();
      provider["/document/roadmap"] = roadmap(event("NOTIFICATION_FAILED_SIGN", receipt.identityAt + 1000));
      provider["/document/reminder"] = reply;
      const view = await inspect();
      assert.equal(view.available, true);
      await assert.rejects(send(view.proof), error => error.code === "AUCO_SIGNATURE_REMINDER_UNCERTAIN");
      assert.equal((await current()).signatureReminder.status, "UNCERTAIN");
      now += 600_000;
      assert.equal((await inspect()).available, false);
      assert.equal(calls.length, 1);
    }
  });

  await t.test("descarta autorización expirada, revisión distinta y cierres o firmas concurrentes", async () => {
    const row = await setup();
    const stale = await inspect();
    await evidence.writeReceipt(prisma, row, "SIGN_PENDING", receipt);
    await assert.rejects(send(stale.proof));
    const expired = await inspect();
    now += 300_001;
    await assert.rejects(send(expired.proof));
    assert.equal(calls.length, 0);
    for (const status of ["CLOSED", "NOTIFICATION", "FINISH", "BLOCKED"]) {
      const row = await setup();
      beforeReserve = () => status === "CLOSED" ?
        db.query('UPDATE "CreditoBorrador" SET "estado"=$1', ["CERRADO"]) :
        db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey","kind","processHash","status","finished","needsReview")
          VALUES ($1,'document',$2,$3,NULL,$4)`, [record.digest(status), row.docHash, status, status === "BLOCKED"]);
      await assert.rejects(send((await inspect()).proof));
      assert.equal((await inspect()).available, false);
      assert.equal(calls.length, 0);
    }
  });

  await t.test("bloquea un aviso tardío de la invitación anterior al reservar el recordatorio", async () => {
    const previousFaceHash = record.digest("veriface:" + "OLD_FACE");
    const technicalBlockKey = record.digest("finser.auco.capture-block.v1:" + previousFaceHash + ":1");
    const faceRestart = { technicalBlockKey, previousFaceHash, actorId: actor,
      at: receipt.startedAt, previousReference: reference, previousRevision: 1, previousSealed: "fixture" };
    const addNotice = (key, status) => db.query(`INSERT INTO "AucoWebhookInbox"
      ("eventKey","kind","processHash","status","finished","needsReview")
      VALUES ($1,'veriface',$2,$3,true,true)`, [key, previousFaceHash, status]);

    await setup({ faceRestart });
    assert.equal((await inspect()).available, false);
    await addNotice(technicalBlockKey, "BLOCKED");
    await send((await inspect()).proof);
    assert.deepEqual(calls, ["/document/reminder"]);

    const row = await setup({ faceRestart });
    await addNotice(technicalBlockKey, "BLOCKED");
    const view = await inspect();
    assert.equal(view.available, true);
    beforeReserve = () => addNotice(record.digest("late invalidation"), "INVALIDATED");
    await assert.rejects(send(view.proof), error => error.code === "AUCO_SIGNATURE_REMINDER_CONFLICT");
    assert.equal(calls.length, 0);
    assert.equal((await processRow()).revision, row.revision);
    assert.deepEqual(transactionQueries.slice(0, 3).map(({ sql, values }) => {
      assert.match(sql, /pg_advisory_xact_lock/);
      return values[0];
    }), [row.faceHash, row.docHash, previousFaceHash].sort());
    assert.match(transactionQueries[3].sql, /UPDATE public\."AucoFactoryProcess"/);
  });

  await t.test("bloquea cambios de identidad, documento, firmante, canal o estado", async () => {
    for (const change of [
      { identityRejection: { reason: "INVALIDATED", at: Date.now() } }, { channel: "web" },
      { contactAuthorizedAt: undefined }, { identityAt: receipt.identityAt + 1 }, { verifyingSince: Date.now() },
      { original: { ...receipt.original, bytes: "ZmFsc28=" } },
      { signatureReminder: { status: "RESERVED", actorId: actor, at: Date.now() - 900_000, count: 1 } },
    ]) {
      await setup(change);
      assert.equal((await inspect()).available, false);
    }
    for (const phase of ["REVIEW", "BLOCKED", "SIGN_RESERVED"]) {
      await setup({}, phase);
      assert.equal((await inspect()).available, false);
    }
    await setup();
    const view = await inspect();
    for (const status of ["REJECTED", "FINISH", "EXPIRED"]) {
      provider["/document"].status = status;
      await assert.rejects(send(view.proof));
    }
    provider = responses(receipt);
    provider["/document"].signProfile[0].phone = receipt.phone;
    await assert.rejects(send(view.proof), /AUCO_MISMATCH/);
    provider = responses(receipt);
    provider["/document"].custom.signerBinding = "a".repeat(64);
    await assert.rejects(send(view.proof), /AUCO_MISMATCH/);
    provider = responses(receipt);
    provider["/veriface"].signals = [{ severity: "ALERT" }];
    await assert.rejects(send(view.proof));
    assert.equal(calls.length, 0);
  });
});
