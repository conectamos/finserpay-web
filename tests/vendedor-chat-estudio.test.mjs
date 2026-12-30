import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)),
  "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)) } });
const policy = await jiti.import("../lib/datacredito/policy.ts");
const bound = await jiti.import("../lib/datacredito/draft-approval.ts");
const { encryptDataCreditoSecureRecord, decryptDataCreditoSecureRecord } = await jiti.import("../lib/datacredito/secure-record.ts");
const { answerSeller } = await jiti.import("../lib/vendedor-chat/service.ts");
const labKeys = {
  DATACREDITO_RECORD_ENCRYPTION_ACTIVE_KEY_ID: "synthetic",
  DATACREDITO_RECORD_ENCRYPTION_KEYS_JSON: JSON.stringify({ synthetic: randomBytes(32).toString("base64") }),
};
const { assertDocumentAllowed } = await jiti.import("../lib/document-blacklist-store.ts");
const source = path => readFileSync(new URL("../lib/" + path + ".ts", import.meta.url), "utf8");

// Load the application code with a closed list of dependencies. Every query
// goes to embedded PostgreSQL. There is no provider, real session or network.
function load(code, modules = {}, globals = {}) {
  const target = {};
  runInNewContext(ts.transpileModule(code, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText, {
    exports: target, Date, Buffer, ...globals,
    require(name) {
      assert.ok(Object.hasOwn(modules, name), "Unexpected dependency " + name);
      return modules[name];
    },
  });
  return target;
}

function repositories(prisma) {
  const tree = ts.createSourceFile("storage.ts", source("datacredito/storage"), ts.ScriptTarget.Latest, true);
  const methods = ["isUuid", "normalizeDataCreditoDocument", "normalizeDataCreditoSurname", "getAuditHmacSecret",
    "hmacDataCreditoValue", "buildDataCreditoIdentityHashes", "dataCreditoAssessmentMatchesScope", "assessmentMatchParams",
    "getDataCreditoAssessmentById", "getApprovedDataCreditoAssessmentForCredit", "getDataCreditoAssessmentDocumentState",
    "getDataCreditoAssessmentResumeIdentity"];
  const code = methods.map(name => {
    const declaration = tree.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name);
    assert.ok(declaration, name);
    return declaration.getText(tree);
  }).join("\n");
  const ensureDataCreditoSchema = async () => {};
  const storage = { ensureDataCreditoSchema, ...load(code, {}, {
    prisma, ...bound, DATACREDITO_MAX_SCORE: policy.DATACREDITO_MAX_SCORE, ensureDataCreditoSchema, createHmac,
    decryptDataCreditoSecureRecord: input => decryptDataCreditoSecureRecord(input, labKeys),
    process: { env: { DATACREDITO_AUDIT_HMAC_SECRET: randomBytes(32).toString("hex") } },
  }) };
  const modules = {
    "server-only": {}, "@/lib/prisma": { default: prisma },
    "@/lib/document-blacklist": { assertDocumentNotBlacklisted: documento => assertDocumentAllowed(documento, prisma) },
    "@/lib/datacredito/storage": storage, "@/lib/datacredito/policy": policy, "node:crypto": { randomUUID },
  };
  const manual = { authority: null, lookups: [], rechecked: undefined };
  const risk = load(source("datacredito/risk-exception"), {
    ...modules, "./storage": storage, "./policy": policy, "@/lib/credit-current-origination-terms": {},
    "./manual-sale-authorization": { getActiveManualSaleAuthorizationForDraft: async input => {
      manual.lookups.push(input);
      return manual.lookups.length > 1 && manual.rechecked !== undefined ? manual.rechecked : manual.authority;
    } },
  });
  const api = load(source("vendedor-chat/estudio"), {
    ...modules, "./permission": helpers.permission, "./dialogue": helpers.dialogue,
    "@/lib/solicitud-operation-access": helpers.access,
    "@/lib/datacredito/config": { getDataCreditoPublicConfig: () => ({ environment: "lab" }) },
    "@/lib/datacredito/manual-credit-limits": load(source("datacredito/manual-credit-limits"), modules),
    "@/lib/datacredito/risk-exception": risk,
  });
  return { ...api, storage, manual };
}

const helpers = {
  permission: await jiti.import("../lib/vendedor-chat/permission.ts"),
  dialogue: await jiti.import("../lib/vendedor-chat/dialogue.ts"),
  access: await jiti.import("../lib/solicitud-operation-access.ts"),
};
const actor = {
  user: { id: 7, activo: true, rolNombre: "USUARIO", sedeAccesoActiva: true, aliadoAccesoActivo: true,
    aliadoId: 1, aliadoAccesoId: 1, sedeId: 3, sedeAccesoId: 3 },
  seller: { id: 5, tipoPerfil: "VENDEDOR", activo: true, debeCambiarPin: false, sedeId: 3, accesoSedeId: 3 },
};
const otherSeller = { user: { ...actor.user, id: 9 }, seller: { ...actor.seller, id: 9 } };
const otherAlly = {
  user: { ...actor.user, id: 8, aliadoId: 2, aliadoAccesoId: 2, sedeId: 4, sedeAccesoId: 4 },
  seller: { ...actor.seller, id: 6, sedeId: 4, accesoSedeId: 4 },
};
const document = "9001234567";
const offer = {
  initialPaymentPercentage: 27.5, maxFinancedAmount: 1800000, suretyPercentage: 75, policyVersion: 4,
  installmentCount: 12, maxInstallmentAmount: null,
  financialSettings: { calculoVersion: "FRANCES_V1", tasaInteresEa: 20, seguroCuotaPorcentaje: 0.1,
    frecuenciaPago: "QUINCENAL", fianzaCuotaPorcentaje: 1 },
};

test("seller chat projects only the effective terms of an unsold application to authenticated sellers", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const calls = [];
  let beforeCap, afterDocumentState;
  const { consultarEstudio, storage, manual } = repositories({
    async $queryRawUnsafe(sql, ...parameters) {
      calls.push(sql);
      if (beforeCap && sql.includes('FROM "DataCreditoManualCreditLimit"')) await beforeCap();
      const { rows } = await pg.query(sql, parameters);
      if (afterDocumentState && sql.includes('AS "consumedElsewhere"')) await afterDocumentState();
      return rows;
    },
  });
  const assessment = randomUUID();
  const deadline = new Date();
  deadline.setUTCDate(deadline.getUTCDate() + 5);
  deadline.setUTCHours(2, 17, 39, 0); // 21:17 the previous day in Colombia.
  const { documentHash, surnameHash } = storage.buildDataCreditoIdentityHashes({ documentNumber: document, firstSurname: "PRUEBA" });
  await pg.exec(`
    CREATE TABLE "ListaNegraDocumento" (documento text, activa boolean);
    CREATE TABLE "Aliado" (id int, nombre text, activo boolean);
    CREATE TABLE "Sede" (id int, "aliadoId" int, nombre text, activa boolean);
    CREATE TABLE "Vendedor" (id int, nombre text, activo boolean);
    CREATE TABLE "Credito" (id int, estado text, "montoCredito" float);
    CREATE TABLE "CreditoAbono" ("creditoId" int, valor float, estado text);
    CREATE TABLE "CreditoBorrador" (id int, "usuarioId" int, "sedeId" int, "vendedorId" int, "clienteDocumento" text,
      plataforma text, "dataCreditoAssessmentId" uuid, payload jsonb, estado text DEFAULT 'ABIERTO', "closedReason" text, "closedAt" timestamptz,
      "creditoId" int, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz,
      "identitySigningReachedAt" timestamptz, "manualSaleAuthorizationId" uuid, "creditRiskExceptionId" uuid);
    CREATE TABLE "DataCreditoAssessment" (id uuid, "documentHash" text, "surnameHash" text, "documentLast4" text,
      platform text, "providerEnvironment" text, "userId" int, "sellerId" int, "sedeId" int, "aliadoId" int,
      status text, score int, "policyVersion" int, offer jsonb, "expiresAt" timestamptz, "retainedUntil" timestamptz,
      "consumedAt" timestamptz, "creditId" int, "claimTokenHash" text, "claimExpiresAt" timestamptz, "reusedFromAssessmentId" uuid,
      "correlationId" uuid);
    CREATE TABLE "DataCreditoAssessmentSecurePayload" ("assessmentId" uuid, algorithm text, "keyId" text, "aadVersion" int,
      "plaintextVersion" int, nonce bytea, "authTag" bytea, ciphertext bytea, "plaintextBytes" int);
    CREATE TABLE "DataCreditoManualCreditLimit" (id uuid, "documentHash" text, "documentLast4" text,
      "maxFinancedAmount" int, reason text, active boolean, version int, "createdAt" timestamptz, "updatedAt" timestamptz);
    INSERT INTO "Aliado" VALUES (1,'Aliado Alfa',true),(2,'Aliado Beta',true);
    INSERT INTO "Sede" VALUES (3,1,'Tienda Norte',true),(4,2,'Tienda Sur',true);
    INSERT INTO "Vendedor" VALUES (5,'Asesor Alfa',true),(6,'Asesor Beta',true),(9,'Asesor Gamma',true);
  `);
  await pg.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",plataforma,"dataCreditoAssessmentId",payload,"expiresAt")
    VALUES (10,7,3,5,$1,'ANDROID',$2,$3,$4)`, [document, assessment,
    { clienteDocumento: document, clientePrimerApellido: "Prueba", cuotaInicial: 90, maxFinancedAmount: 9999999 }, deadline]);
  await pg.query(`INSERT INTO "DataCreditoAssessment"
    VALUES ($1,$2,$3,'4567','ANDROID','lab',7,5,3,1,'APROBADO',600,4,$4,now()-interval '1 day',now()+interval '20 days')`,
    [assessment, documentHash, surnameHash, offer]);
  const read = async (intent = "condiciones", who = actor, number = document) =>
    JSON.parse(JSON.stringify(await consultarEstudio(who, number, intent)));
  function termsOnly(reply, { until = deadline, initial = "27,5%", cap = "$1.800.000" } = {}) {
    const local = new Date(until.getTime() - 5 * 60 * 60 * 1000).toISOString();
    const date = local.slice(0, 10).split("-").reverse().join("/");
    assert.equal(reply.status, "ok");
    assert.deepEqual(Object.keys(reply).sort(), ["fields", "status", "text"]);
    assert.deepEqual(reply.fields, [
      { label: "Inicial", value: initial },
      { label: "Cupo máximo", value: cap },
      { label: "Vigencia", value: date + ", " + local.slice(11, 16) + " (hora Colombia)" },
    ]);
    assert.doesNotMatch(reply.text, /\d|@|Prueba|score|puntaje|Alfa|Beta|Tienda|aliado|sede|vendedor titular|Android|private/i);
  }
  const blocked = await read("condiciones", actor, "9001234568");
  assert.equal(blocked.status, "blocked");
  assert.deepEqual(Object.keys(blocked).sort(), ["status", "text"]);
  assert.match(blocked.text, /No encontré.+Comprueba/);
  function noFields(reply, expected = /Solicitudes/) {
    assert.deepEqual(Object.keys(reply).sort(), ["status", "text"]);
    assert.equal(reply.status, "blocked");
    assert.match(reply.text, expected);
    assert.doesNotMatch(reply.text, /9001234567|\bPrueba\b|score|4567|600|@|27,5%|1\.800\.000|hora Colombia|Asesor Alfa|Tienda Norte/i);
  }
  async function secureSource(number = document, surname = "PRUEBA") {
    const correlationId = randomUUID();
    const record = encryptDataCreditoSecureRecord({ assessmentId: assessment, correlationId, documentNumber: number,
      firstSurname: surname, providerPayload: { private: "not for chat" } }, labKeys);
    await pg.query('UPDATE "DataCreditoAssessment" SET "correlationId"=$1', [correlationId]);
    await pg.query('INSERT INTO "DataCreditoAssessmentSecurePayload" VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [assessment, record.algorithm, record.keyId, record.aadVersion, record.plaintextVersion, record.nonce,
        record.authTag, record.ciphertext, record.plaintextBytes]);
  }
  async function scenario(name, run) {
    await t.test(name, async () => {
      await pg.exec("BEGIN");
      calls.length = 0;
      try {
        await run();
        assert.ok(calls.every(sql => /^\s*(WITH|SELECT)\s/i.test(sql) && !/\b(DELETE|UPDATE|INSERT|ALTER|CREATE|TRUNCATE)\b/i.test(sql)));
      } finally {
        manual.authority = null;
        manual.lookups.length = 0;
        manual.rechecked = undefined;
        beforeCap = undefined;
        afterDocumentState = undefined;
        await pg.exec("ROLLBACK");
      }
    });
  }

  await scenario("the owner, another seller and another ally get the same three fields under the origin's authority", async () => {
    for (const viewer of [actor, otherSeller, otherAlly]) {
      manual.lookups.length = 0;
      termsOnly(await read("condiciones", viewer));
      assert.ok(manual.lookups.length);
      for (const scope of manual.lookups) {
        assert.equal(scope.solicitudId, 10);
        assert.equal(scope.assessmentId, assessment);
        assert.deepEqual([scope.userId, scope.sellerId, scope.sedeId, scope.aliadoId], [7, 5, 3, 1]);
      }
    }
  });
  await scenario("a cross-ally read is recorded under the viewer and never returns an operation token", async () => {
    const events = [];
    const reply = await answerSeller({
      actor: otherAlly, session: "lab", secret: randomBytes(32).toString("hex"),
      query: { intent: "condiciones", documento: document },
      operations: { condiciones: (viewer, number) => consultarEstudio(viewer, number, "condiciones") },
      journal: {
        begin: async event => { events.push(event); return "accepted"; },
        end: async (id, status) => events.push({ id, status }),
      },
    });
    termsOnly(JSON.parse(JSON.stringify(reply)));
    assert.equal(events[0].actor, otherAlly);
    assert.equal(events[0].intent, "condiciones");
    assert.equal(events[0].parent, null);
    assert.match(events[0].fingerprint, /^[0-9a-f]{64}$/);
    assert.deepEqual(events[1], { id: events[0].id, status: "ok" });
    assert.equal(events.length, 2);
  });
  await scenario("validity uses the live draft after the reuse window and never exceeds retention", async () => {
    const retained = new Date(deadline);
    retained.setUTCDate(deadline.getUTCDate() - 1);
    retained.setUTCHours(5, 3, 58, 0); // Midnight hour must be 00:03, never 24:03.
    await pg.query('UPDATE "DataCreditoAssessment" SET "retainedUntil"=$1', [retained]);
    for (const viewer of [actor, otherAlly]) termsOnly(await read("condiciones", viewer), { until: retained });
    const earlier = new Date(retained.getTime() - 60 * 60 * 1000);
    await pg.query('UPDATE "CreditoBorrador" SET "expiresAt"=$1', [earlier]);
    termsOnly(await read("condiciones", otherAlly), { until: earlier });
  });
  await scenario("an active manual cap overrides the normal amount, but never an internal authorization", async () => {
    await pg.query(`INSERT INTO "DataCreditoManualCreditLimit" VALUES ($1,$2,'4567',1350000,'laboratorio',true,1,now(),now())`,
      [randomUUID(), documentHash]);
    for (const viewer of [actor, otherAlly]) termsOnly(await read("condiciones", viewer), { cap: "$1.350.000" });
    const id = randomUUID();
    await pg.query('UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=$1', [id]);
    noFields(await read(), /oferta vigente/);
    const until = new Date(deadline.getTime() - 24 * 60 * 60 * 1000);
    manual.authority = { id, assessmentId: assessment, authorizationKind: "MANUAL_SALE", policyVersion: 4,
      expiresAt: until, offer: { ...offer, initialPaymentPercentage: 0, maxFinancedAmount: 1100000 } };
    calls.length = 0;
    for (const viewer of [actor, otherAlly]) {
      termsOnly(await read("condiciones", viewer), { initial: "0%", cap: "$1.100.000", until });
    }
    assert.ok(!calls.some(sql => sql.includes("DataCreditoManualCreditLimit")));
    manual.authority.expiresAt = new Date(0);
    noFields(await read("condiciones", otherAlly));
  });
  await scenario("a consumed, reserved, revoked or replaced internal authorization is caught on the last read", async () => {
    const id = randomUUID();
    await pg.query('UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=$1', [id]);
    manual.authority = { id, assessmentId: assessment, authorizationKind: "MANUAL_SALE", policyVersion: 4,
      expiresAt: deadline, offer };
    for (const change of [
      null, { consumedAt: new Date() }, { creditId: 21 }, { revokedAt: new Date() },
      { claimTokenHash: "busy", claimExpiresAt: deadline }, { claimTokenHash: "incomplete" },
      { id: randomUUID() }, { assessmentId: randomUUID() }, { authorizationKind: "RISK_EXCEPTION" },
      { expiresAt: new Date(deadline.getTime() - 60_000) },
      { offer: { ...offer, initialPaymentPercentage: 20 } }, { offer: { ...offer, maxFinancedAmount: 1400000 } },
    ]) {
      manual.lookups.length = 0;
      manual.rechecked = change ? { ...manual.authority, ...change } : null;
      noFields(await read("condiciones", otherAlly));
      assert.ok(manual.lookups.length >= 2);
    }
  });
  await scenario("location remains independent from financial terms and never loads the assessment", async () => {
    const location = await read("ubicacion", otherAlly);
    assert.equal(location.status, "ok");
    assert.deepEqual(location.fields, [
      { label: "Aliado", value: "Aliado Alfa" }, { label: "Sede", value: "Tienda Norte" }, { label: "Vendedor titular", value: "Asesor Alfa" },
    ]);
    assert.doesNotMatch(JSON.stringify(location), /9001234567|Prueba|@|27,5%|1\.800\.000|Vigencia/);
    await pg.exec(`UPDATE "Vendedor" SET nombre='Asesor +57 300 000 0000'`);
    assert.deepEqual(await read("ubicacion", otherAlly), blocked);
    assert.ok(!calls.some(sql => sql.includes('"DataCreditoAssessment"') || sql.includes('"DataCreditoAssessmentSecurePayload"')));
    termsOnly(await read("condiciones", otherAlly));
  });
  await scenario("a disabled profile, wrong branch, pending PIN or malformed input never touches the database", async () => {
    for (const delta of [{ id: 0 }, { activo: false }, { sedeId: 100 }, { debeCambiarPin: true }, { tipoPerfil: "SUPERVISOR" }]) {
      const viewer = { ...otherAlly, seller: { ...otherAlly.seller, ...delta } };
      for (const intent of ["ubicacion", "condiciones"]) assert.deepEqual(await read(intent, viewer), blocked);
    }
    for (const delta of [{ id: 0 }, { activo: false }, { aliadoId: 1 }, { aliadoAccesoActivo: false },
      { sedeAccesoActiva: false }, { rolNombre: "ADMIN" }]) {
      const viewer = { ...otherAlly, user: { ...otherAlly.user, ...delta } };
      assert.deepEqual(await read("condiciones", viewer), blocked);
    }
    for (const invalid of ["", "0", "000000", "123 or 1=1", "123%", "9001234567 1234"]) {
      assert.deepEqual(await read("condiciones", actor, invalid), blocked);
    }
    assert.equal(calls.length, 0);
  });
  await scenario("an unbound draft cannot expose a directory entry or an unrelated prior approval", async () => {
    await pg.exec('UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=NULL');
    assert.deepEqual(await read("ubicacion"), blocked);
    assert.deepEqual(await read(), blocked);
  });
  await scenario("a current approval without a draft is not discoverable by document alone", async () => {
    await pg.exec(`DELETE FROM "CreditoBorrador"; UPDATE "DataCreditoAssessment" SET "expiresAt"=now()+interval '1 day'`);
    const result = await read();
    assert.deepEqual(result, blocked);
    assert.doesNotMatch(result.text, /de tu perfil/);
    assert.deepEqual(await read("condiciones", otherAlly), blocked);
    assert.deepEqual(await read("ubicacion"), blocked);
    // The fallback can check conversion by the last application's exact
    // assessment id. Never search an unbound assessment by holder or scope.
    assert.ok(!calls.some(sql => /DataCreditoAssessmentSecurePayload|documentHash|surnameHash/.test(sql)));
    for (const sql of calls.filter(text => text.includes('"DataCreditoAssessment"'))) {
      assert.match(sql, /a\.id\s*=\s*r\.assessment_id/);
      assert.match(sql, /"closedReason"\s*=\s*'RECHAZADA'/);
      assert.doesNotMatch(sql, /a\."?(score|offer|status)"?\b/);
    }
  });
  const rejection = { status: "blocked", text: "La solicitud se encuentra rechazada y no se puede continuar." };
  const rejectDraft = `UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='RECHAZADA',"closedAt"=clock_timestamp()`;
  const rejectPercentage = `${rejectDraft}, "dataCreditoAssessmentId"=NULL,
    payload=jsonb_build_object('clienteDocumento',"clienteDocumento",'solicitudOrigen','FINSER');
    DELETE FROM "DataCreditoAssessment"`;
  await scenario("only the rejection notice is public to enabled sellers, independent of the reason or assessment", async () => {
    for (const close of [
      rejectPercentage,
      `${rejectDraft}, payload=payload||'{"dataCreditoStatus":"RECHAZADO","solicitudOrigen":"DATACREDITO"}';
        UPDATE "DataCreditoAssessment" SET status='RECHAZADO'`,
      `${rejectDraft}, payload=payload||'{"administrativeRejectionSource":"FINSER_ADMIN","administrativeRejectionReason":"private"}';
        UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',score=NULL,offer=NULL`,
      // The final identity decision leaves the original approved assessment intact.
      `${rejectDraft}, "identitySigningReachedAt"=now()`,
    ]) {
      await pg.exec("SAVEPOINT rejected;" + close);
      for (const viewer of [actor, otherSeller, otherAlly]) {
        assert.deepEqual(await read("condiciones", viewer), rejection);
        assert.deepEqual(await read("ubicacion", viewer), blocked);
      }
      await pg.exec("ROLLBACK TO rejected");
    }
    assert.equal(manual.lookups.length, 0);
    assert.ok(!calls.some(sql => /DataCreditoAssessmentSecurePayload|DataCreditoManualCreditLimit/.test(sql)));
  });
  await scenario("rejection still requires a valid viewer, a matching application and an allowed document", async () => {
    await pg.exec(rejectPercentage);
    assert.deepEqual(await read("condiciones", { ...actor, seller: { ...actor.seller, activo: false } }), blocked);
    assert.equal(calls.length, 0);
    assert.deepEqual(await read("condiciones", otherAlly, "9001234568"), blocked);
    for (const change of [
      `UPDATE "CreditoBorrador" SET "creditoId"=21`,
      `UPDATE "CreditoBorrador" SET payload=payload||'{"clienteDocumento":"9001234568"}'`,
      `INSERT INTO "ListaNegraDocumento" VALUES ('9001234567',true)`,
    ]) {
      await pg.exec("SAVEPOINT hidden;" + change);
      assert.deepEqual(await read("condiciones", otherAlly), blocked);
      await pg.exec("ROLLBACK TO hidden");
    }
  });
  await scenario("a rejected draft with an assessment converted into a sale is no longer reported as rejected", async () => {
    await pg.exec(rejectDraft);
    await pg.exec(`UPDATE "CreditoBorrador" SET payload=payload||jsonb_build_object('dataCreditoAssessmentId',gen_random_uuid())`);
    assert.deepEqual(await read("condiciones", otherAlly), blocked);
    await pg.exec(`UPDATE "CreditoBorrador" SET payload=payload||jsonb_build_object('dataCreditoAssessmentId',"dataCreditoAssessmentId")`);
    assert.deepEqual(await read("condiciones", otherAlly), rejection);
    for (const marker of ['"creditId"=21', '"consumedAt"=now()']) {
      await pg.exec('SAVEPOINT converted;UPDATE "DataCreditoAssessment" SET ' + marker);
      for (const viewer of [actor, otherAlly]) assert.deepEqual(await read("condiciones", viewer), blocked);
      await pg.exec('UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=NULL');
      assert.deepEqual(await read("condiciones", otherAlly), blocked);
      await pg.exec("ROLLBACK TO converted");
    }
  });
  await scenario("the most recent materialized closure takes precedence over older records and blank autosaves", async () => {
    await pg.exec(rejectPercentage);
    await pg.exec(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",estado,
      "closedReason","createdAt","closedAt",payload,"creditoId") SELECT 11,8,4,6,"clienteDocumento",'CERRADO','FINALIZADA',
      now()-interval '2 days',now()-interval '1 day','{}',21 FROM "CreditoBorrador";
      INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",payload)
      SELECT 12,8,4,6,"clienteDocumento",'{}' FROM "CreditoBorrador" WHERE id=10`);
    assert.deepEqual(await read("condiciones", otherAlly), rejection);
    // With equal creation times the newer application id breaks the tie.
    await pg.exec(`UPDATE "CreditoBorrador" SET "createdAt"=(SELECT "createdAt" FROM "CreditoBorrador" WHERE id=10),
      "closedAt"=clock_timestamp() WHERE id=11`);
    assert.deepEqual(await read("condiciones", otherAlly), blocked);
  });
  await scenario("a previous rejection never replaces a newer active application, conflict, withdrawal, expiry or sale", async () => {
    await pg.exec(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",estado,
      "closedReason","createdAt","closedAt",payload) SELECT 9,8,4,6,"clienteDocumento",'CERRADO','RECHAZADA',
      now()-interval '3 days',now()-interval '2 days','{"solicitudOrigen":"FINSER"}' FROM "CreditoBorrador"`);
    termsOnly(await read("condiciones", otherAlly));
    assert.equal((await read("ubicacion", otherAlly)).fields[2].value, "Asesor Alfa");
    for (const mutation of [
      'INSERT INTO "CreditoBorrador" SELECT * FROM "CreditoBorrador" WHERE id=10',
      'UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now() WHERE id=10',
      'UPDATE "CreditoBorrador" SET "expiresAt"=now() WHERE id=10',
      `UPDATE "CreditoBorrador" SET estado='CERRADO',"closedAt"=now(),"closedReason"='EXPIRADA_15_DIAS' WHERE id=10`,
      `UPDATE "CreditoBorrador" SET estado='CERRADO',"closedAt"=now(),"closedReason"='DESISTIDA' WHERE id=10`,
      `UPDATE "CreditoBorrador" SET estado='CERRADO',"closedAt"=now(),"closedReason"='FINALIZADA',"creditoId"=21 WHERE id=10`,
    ]) {
      await pg.exec("SAVEPOINT newer;" + mutation);
      for (const viewer of [actor, otherAlly]) noFields(await read("condiciones", viewer));
      await pg.exec("ROLLBACK TO newer");
    }
  });
  await scenario("an open application with a valid manual override is not rejected by the original assessment", async () => {
    const id = randomUUID();
    await pg.exec(`UPDATE "DataCreditoAssessment" SET status='RECHAZADO',"expiresAt"=now()+interval '6 days'`);
    await pg.query(`UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=$1,
      payload=payload||'{"dataCreditoStatus":"RECHAZADO","creditAuthorizationSource":"INTERNAL_EXCEPTION"}'`, [id]);
    manual.authority = { id, assessmentId: assessment, authorizationKind: "MANUAL_SALE", policyVersion: 4,
      expiresAt: deadline, offer };
    termsOnly(await read("condiciones", otherAlly));
  });
  await scenario("an open draft needs a matching retained, unconsumed rejection, never a payload marker alone", async () => {
    await pg.exec(`UPDATE "CreditoBorrador" SET payload=payload||'{"dataCreditoStatus":"RECHAZADO"}';
      UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',offer=NULL,score=NULL`);
    noFields(await read("condiciones", otherAlly));
    await pg.exec(`UPDATE "DataCreditoAssessment" SET status='RECHAZADO',score=200`);
    for (const viewer of [actor, otherAlly]) assert.deepEqual(await read("condiciones", viewer), rejection);
    assert.equal((await read("ubicacion", otherAlly)).fields[2].value, "Asesor Alfa");
    for (const change of [
      '"sellerId"=6', '"aliadoId"=2', `"documentHash"='other'`, `"surnameHash"='other'`,
      '"consumedAt"=now()', '"creditId"=21', '"retainedUntil"=now()',
      `"claimTokenHash"='busy',"claimExpiresAt"=NULL`,
      `"claimTokenHash"='busy',"claimExpiresAt"=now()+interval '1 minute'`,
    ]) {
      await pg.exec('SAVEPOINT unmatched;UPDATE "DataCreditoAssessment" SET ' + change);
      noFields(await read("condiciones", otherAlly));
      await pg.exec("ROLLBACK TO unmatched");
    }
    await pg.exec('DELETE FROM "CreditoBorrador"');
    assert.deepEqual(await read("condiciones", otherAlly), blocked);
  });
  await scenario("an ambiguous, withdrawn, expired, finalized or blocked request yields no data in either mode", async () => {
    for (const [change, expected] of [
      ['INSERT INTO "CreditoBorrador" SELECT * FROM "CreditoBorrador"', /una sola solicitud/],
      ['UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()', /desistimiento pendiente/],
      ['UPDATE "CreditoBorrador" SET "expiresAt"=now()', /venció/],
      [`UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='EXPIRADA_15_DIAS'`, /venció/],
      ['UPDATE "CreditoBorrador" SET "creditoId"=21', /No encontré/],
      [`UPDATE "CreditoBorrador" SET estado='CERRADO'`, /No encontré/],
      [`INSERT INTO "ListaNegraDocumento" VALUES ('9001234567',true)`, /No encontré/],
    ]) {
      await pg.exec("SAVEPOINT one;" + change);
      noFields(await read(), expected);
      noFields(await read("ubicacion"), expected);
      noFields(await read("condiciones", otherAlly));
      await pg.exec("ROLLBACK TO one");
    }
  });
  await scenario("scope, identity, financial snapshot, consumption and in-progress checks cannot be bypassed", async () => {
    for (const change of [
      '"userId"=8', '"sellerId"=6', '"sedeId"=4', '"aliadoId"=2', `"documentHash"='other'`, `"surnameHash"='other'`,
      `"providerEnvironment"='other'`, `platform='IPHONE'`, `status='NO_EVALUADO'`, '"retainedUntil"=now()', '"consumedAt"=now()',
      `"claimTokenHash"='busy',"claimExpiresAt"=NULL`,
      `"claimTokenHash"='busy',"claimExpiresAt"=now()+interval '5 minutes'`,
      `offer=offer-'financialSettings'`, `offer=offer||'{"initialPaymentPercentage":101}'`, `offer=offer||'{"maxFinancedAmount":0}'`,
    ]) {
      await pg.exec('SAVEPOINT one;UPDATE "DataCreditoAssessment" SET ' + change);
      noFields(await read(), change.includes("busy") ? /procesando/ : /oferta vigente/);
      noFields(await read("condiciones", otherAlly));
      await pg.exec("ROLLBACK TO one");
    }
  });
  await scenario("a viewer matching the assessment cannot bypass a conflicting application owner", async () => {
    await pg.exec(`UPDATE "DataCreditoAssessment" SET "userId"=8,"sellerId"=6,"sedeId"=4,"aliadoId"=2`);
    noFields(await read("condiciones", otherAlly));
    noFields(await read());
    assert.equal(manual.lookups.length, 0);
  });
  const sold = `UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='FINALIZADA',"closedAt"=now(),"creditoId"=21;
    UPDATE "DataCreditoAssessment" SET "consumedAt"=now(),"creditId"=21`;
  // Another record in the same inquiry family can be consumed without
  // changing the original application's row or assessment revision.
  const soldReuse = `INSERT INTO "DataCreditoAssessment"
      (id,"documentHash","surnameHash","documentLast4",platform,"providerEnvironment","userId","sellerId","sedeId",
        "aliadoId",status,score,"policyVersion",offer,"expiresAt","retainedUntil","consumedAt","creditId","reusedFromAssessmentId")
    SELECT gen_random_uuid(),"documentHash","surnameHash","documentLast4",platform,"providerEnvironment",8,6,4,
      2,status,score,"policyVersion",offer,"expiresAt","retainedUntil",now(),21,id FROM "DataCreditoAssessment"`;
  await scenario("a sibling sale or reservation overrides an open rejection, as do late changes before the reply", async () => {
    await pg.exec(`UPDATE "DataCreditoAssessment" SET status='RECHAZADO'`);
    assert.deepEqual(await read("condiciones", otherAlly), rejection);
    await pg.exec("SAVEPOINT sibling;" + soldReuse);
    noFields(await read("condiciones", otherAlly));
    await pg.exec(`UPDATE "DataCreditoAssessment" SET status='APROBADO',"consumedAt"=NULL,"creditId"=NULL,
      "claimTokenHash"='pending',"claimExpiresAt"=now()+interval '5 minutes' WHERE "reusedFromAssessmentId" IS NOT NULL`);
    noFields(await read("condiciones", otherAlly));
    await pg.exec("ROLLBACK TO sibling");
    for (const change of [sold, `UPDATE "DataCreditoAssessment" SET status='APROBADO'`,
      `UPDATE "DataCreditoAssessment" SET "claimTokenHash"='busy',"claimExpiresAt"=now()+interval '1 minute'`,
      `INSERT INTO "ListaNegraDocumento" VALUES ('9001234567',true)`]) {
      await pg.exec("SAVEPOINT late");
      let changed = false;
      afterDocumentState = async () => { await pg.exec(change); changed = true; };
      noFields(await read("condiciones", otherAlly));
      assert.equal(changed, true);
      await pg.exec("ROLLBACK TO late");
    }
  });
  const sales = [sold, soldReuse, 'UPDATE "CreditoBorrador" SET "creditoId"=21',
    'UPDATE "CreditoBorrador" SET "closedAt"=now()', `UPDATE "CreditoBorrador" SET "closedReason"='FINALIZADA'`,
    `UPDATE "CreditoBorrador" SET estado='CERRADO'`, 'UPDATE "DataCreditoAssessment" SET "consumedAt"=now()',
    'UPDATE "DataCreditoAssessment" SET "creditId"=21'];
  await scenario("a sale or an isolated conversion marker suppresses terms for every seller, even on a settled credit", async () => {
    await pg.exec(`INSERT INTO "Credito" VALUES (21,'ACTIVO',1200000);
      INSERT INTO "CreditoAbono" VALUES (21,1200000,'APLICADO')`);
    for (const change of sales) {
      await pg.exec("SAVEPOINT sale;" + change);
      for (const viewer of [actor, otherAlly]) noFields(await read("condiciones", viewer));
      await pg.exec("ROLLBACK TO sale");
    }
  });
  await scenario("a different completed sale on the document does not displace a valid new application", async () => {
    await pg.exec(`INSERT INTO "Credito" VALUES (21,'ACTIVO',1200000);
      INSERT INTO "CreditoAbono" VALUES (21,1200000,'APLICADO');
      INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",estado,"closedReason","closedAt","creditoId")
      SELECT 11,8,4,6,"clienteDocumento",'CERRADO','FINALIZADA',now(),21 FROM "CreditoBorrador";` + soldReuse);
    await pg.exec('UPDATE "DataCreditoAssessment" SET "reusedFromAssessmentId"=NULL WHERE "creditId"=21');
    termsOnly(await read("condiciones", otherAlly));
  });
  await scenario("a conversion while the cap is being read cancels the response, including sibling consumption", async () => {
    for (const change of sales) {
      await pg.exec("SAVEPOINT late_sale");
      let changed = false;
      beforeCap = async () => { await pg.exec(change); changed = true; };
      noFields(await read("condiciones", otherAlly));
      assert.equal(changed, true);
      await pg.exec("ROLLBACK TO late_sale");
    }
  });
  await scenario("a sibling reservation appearing while the cap is being read withholds the offer", async () => {
    let changed = false;
    beforeCap = async () => {
      await pg.exec(`INSERT INTO "DataCreditoAssessment"
          (id,"documentHash","surnameHash","documentLast4",platform,"providerEnvironment","userId","sellerId","sedeId",
            "aliadoId",status,score,"policyVersion",offer,"expiresAt","retainedUntil","claimTokenHash","claimExpiresAt","reusedFromAssessmentId")
        SELECT gen_random_uuid(),"documentHash","surnameHash","documentLast4",platform,"providerEnvironment",8,6,4,
          2,status,score,"policyVersion",offer,now()+interval '1 day',"retainedUntil",'busy',now()+interval '5 minutes',id
          FROM "DataCreditoAssessment"`);
      changed = true;
    };
    noFields(await read("condiciones", otherAlly));
    assert.equal(changed, true);
  });
  await scenario("the last binding check still rejects a draft closed after reading the document state", async () => {
    let changed = false;
    afterDocumentState = async () => {
      await pg.exec(`UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='FINALIZADA',"closedAt"=now(),"creditoId"=21`);
      changed = true;
    };
    noFields(await read("condiciones", otherAlly));
    assert.equal(changed, true);
  });
  await scenario("a withdrawal during the lookup prevents a late disclosure", async () => {
    beforeCap = () => pg.exec('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()');
    assert.deepEqual(await read(), blocked);
  });
  await scenario("a reassignment, blacklist, conflicting assessment or changed offer during review withholds all amounts", async () => {
    for (const change of [
      'UPDATE "CreditoBorrador" SET "vendedorId"=6',
      'UPDATE "Vendedor" SET activo=false WHERE id=5',
      `INSERT INTO "ListaNegraDocumento" VALUES ('9001234567',true)`,
      `UPDATE "CreditoBorrador" SET payload=payload||jsonb_build_object('dataCreditoAssessmentId',gen_random_uuid())`,
      `UPDATE "DataCreditoAssessment" SET offer=offer||'{"maxFinancedAmount":1400000}'`,
      `UPDATE "DataCreditoAssessment" SET "claimTokenHash"='busy',"claimExpiresAt"=now()+interval '5 minutes'`,
    ]) {
      await pg.exec("SAVEPOINT late");
      let changed = false;
      beforeCap = async () => { await pg.exec(change); changed = true; };
      noFields(await read());
      assert.equal(changed, true);
      await pg.exec("ROLLBACK TO late");
    }
  });
  await scenario("only materialized applications count, and a signature past the offer deadline is location-only", async () => {
    await pg.query(`INSERT INTO "CreditoBorrador"(id,"usuarioId","sedeId","vendedorId","clienteDocumento",payload)
      VALUES(20,8,4,6,$1,'{}')`, [document]);
    termsOnly(await read());
    termsOnly(await read("condiciones", otherAlly));
    assert.equal((await read("ubicacion")).fields[1].value, "Tienda Norte");
    await pg.exec(`UPDATE "CreditoBorrador" SET "identitySigningReachedAt"=now(), "expiresAt"=now() WHERE id=10`);
    noFields(await read(), /sigue en firma/);
    noFields(await read("condiciones", otherAlly));
    assert.equal((await read("ubicacion")).status, "ok");
  });
  await scenario("other sellers' expired, pending withdrawal and ambiguous drafts reveal no history", async () => {
    for (const mutation of ['UPDATE "CreditoBorrador" SET "expiresAt"=now()',
      'UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()',
      'INSERT INTO "CreditoBorrador" SELECT * FROM "CreditoBorrador"']) {
      await pg.exec('SAVEPOINT hidden;' + mutation);
      assert.deepEqual(await read("condiciones", otherAlly), blocked);
      assert.deepEqual(await read("ubicacion", otherAlly), blocked);
      await pg.exec('ROLLBACK TO hidden');
    }
  });
  await scenario("the original encrypted query fills an absent or corrected surname on the same authorized application", async () => {
    await secureSource();
    for (const payload of [{ clienteDocumento: document }, { clienteDocumento: document, clientePrimerApellido: "Actualizado" }]) {
      await pg.query('UPDATE "CreditoBorrador" SET payload=$1',[payload]);
      for (const viewer of [actor, otherAlly]) {
        const response = await read("condiciones", viewer);
        termsOnly(response);
        assert.doesNotMatch(JSON.stringify(response), /Prueba|Actualizado|private|not for chat|9001234567/i);
      }
    }
    assert.equal(calls.filter(sql => sql.includes('"DataCreditoAssessmentSecurePayload"')).length, 4);
    await pg.exec(`UPDATE "DataCreditoAssessment" SET "sellerId"=6`);
    calls.length = 0;
    noFields(await read());
    assert.ok(!calls.some(sql => sql.includes('"DataCreditoAssessmentSecurePayload"')));
  });
  await scenario("an unrelated encrypted record or missing assessment never supplies terms", async () => {
    await secureSource("9001234568");
    await pg.exec(`UPDATE "CreditoBorrador" SET payload=payload-'clientePrimerApellido'`);
    noFields(await read());
    await pg.exec(`UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=NULL,
      payload=payload||'{"solicitudOrigen":"DATACREDITO","dataCreditoStatus":"PENDING"}'::jsonb`);
    noFields(await read(), /estudio vinculado/);
  });
  await scenario("a database failure is journalled as an error and never misreported as a missing application", async () => {
    beforeCap = () => { throw Error("private 9001234567 SQL"); };
    const events = [];
    const reply = await answerSeller({actor,session:"lab",secret:randomBytes(32).toString("hex"),query:{intent:"condiciones",documento:document},
      operations:{condiciones:(who, number)=>consultarEstudio(who,number,"condiciones")},
      journal:{begin:async()=>"accepted",end:async(_,status)=>events.push(status)}});
    assert.deepEqual(events, ["error"]);
    noFields(reply, /en este momento/);
  });
});
