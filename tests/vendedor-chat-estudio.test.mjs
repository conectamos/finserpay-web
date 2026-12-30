import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const policy = await jiti.import("../lib/datacredito/policy.ts");
const bound = await jiti.import("../lib/datacredito/draft-approval.ts");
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
    "getDataCreditoAssessmentById", "getApprovedDataCreditoAssessmentForCredit", "getDataCreditoAssessmentDocumentState"];
  const code = methods.map(name => {
    const declaration = tree.statements.find(item => ts.isFunctionDeclaration(item) && item.name?.text === name);
    assert.ok(declaration, name);
    return declaration.getText(tree);
  }).join("\n");
  const ensureDataCreditoSchema = async () => {};
  const storage = { ensureDataCreditoSchema, ...load(code, {}, {
    prisma, ...bound, DATACREDITO_MAX_SCORE: policy.DATACREDITO_MAX_SCORE, ensureDataCreditoSchema, createHmac,
    process: { env: { DATACREDITO_AUDIT_HMAC_SECRET: randomBytes(32).toString("hex") } },
  }) };
  const modules = {
    "server-only": {}, "@/lib/prisma": { default: prisma },
    "@/lib/document-blacklist": { assertDocumentNotBlacklisted: documento => assertDocumentAllowed(documento, prisma) },
    "@/lib/datacredito/storage": storage, "@/lib/datacredito/policy": policy, "node:crypto": { randomUUID },
  };
  const manual = { authority: null };
  const risk = load(source("datacredito/risk-exception"), {
    ...modules, "./storage": storage, "./policy": policy, "@/lib/credit-current-origination-terms": {},
    "./manual-sale-authorization": { getActiveManualSaleAuthorizationForDraft: async () => manual.authority },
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
const document = "9001234567";
const offer = {
  initialPaymentPercentage: 27.5, maxFinancedAmount: 1800000, suretyPercentage: 75, policyVersion: 4,
  installmentCount: 12, maxInstallmentAmount: null,
  financialSettings: { calculoVersion: "FRANCES_V1", tasaInteresEa: 20, seguroCuotaPorcentaje: 0.1,
    frecuenciaPago: "QUINCENAL", fianzaCuotaPorcentaje: 1 },
};

test("seller chat reads the authorized historical offer and projects only the owner's locator", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  const calls = [];
  let beforeCap;
  const { consultarEstudio, storage, manual } = repositories({
    async $queryRawUnsafe(sql, ...parameters) {
      calls.push(sql);
      if (beforeCap && sql.includes('FROM "DataCreditoManualCreditLimit"')) await beforeCap();
      return (await pg.query(sql, parameters)).rows;
    },
  });
  const assessment = randomUUID();
  const { documentHash, surnameHash } = storage.buildDataCreditoIdentityHashes({ documentNumber: document, firstSurname: "PRUEBA" });
  await pg.exec(`
    CREATE TABLE "ListaNegraDocumento" (documento text, activa boolean);
    CREATE TABLE "Aliado" (id int, nombre text, activo boolean);
    CREATE TABLE "Sede" (id int, "aliadoId" int, nombre text, activa boolean);
    CREATE TABLE "Vendedor" (id int, nombre text, activo boolean);
    CREATE TABLE "Credito" (id int, estado text, "montoCredito" float);
    CREATE TABLE "CreditoAbono" ("creditoId" int, valor float, estado text);
    CREATE TABLE "CreditoBorrador" (id int, "usuarioId" int, "sedeId" int, "vendedorId" int, "clienteDocumento" text,
      plataforma text, "dataCreditoAssessmentId" uuid, payload jsonb, estado text DEFAULT 'ABIERTO', "closedReason" text,
      "creditoId" int, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz,
      "identitySigningReachedAt" timestamptz, "manualSaleAuthorizationId" uuid, "creditRiskExceptionId" uuid);
    CREATE TABLE "DataCreditoAssessment" (id uuid, "documentHash" text, "surnameHash" text, "documentLast4" text,
      platform text, "providerEnvironment" text, "userId" int, "sellerId" int, "sedeId" int, "aliadoId" int,
      status text, score int, "policyVersion" int, offer jsonb, "expiresAt" timestamptz, "retainedUntil" timestamptz,
      "consumedAt" timestamptz, "creditId" int, "claimTokenHash" text, "claimExpiresAt" timestamptz, "reusedFromAssessmentId" uuid);
    CREATE TABLE "DataCreditoManualCreditLimit" (id uuid, "documentHash" text, "documentLast4" text,
      "maxFinancedAmount" int, reason text, active boolean, version int, "createdAt" timestamptz, "updatedAt" timestamptz);
    INSERT INTO "Aliado" VALUES (1,'Aliado Alfa',true),(2,'Aliado Beta',true);
    INSERT INTO "Sede" VALUES (3,1,'Tienda Norte',true),(4,2,'Tienda Sur',true);
    INSERT INTO "Vendedor" VALUES (5,'Asesor Alfa',true),(6,'Asesor Beta',true);
  `);
  await pg.query(`INSERT INTO "CreditoBorrador" (id,"usuarioId","sedeId","vendedorId","clienteDocumento",plataforma,"dataCreditoAssessmentId",payload)
    VALUES (10,7,3,5,$1,'ANDROID',$2,$3)`, [document, assessment,
    { clienteDocumento: document, clientePrimerApellido: "Prueba", cuotaInicial: 90, maxFinancedAmount: 9999999 }]);
  await pg.query(`INSERT INTO "DataCreditoAssessment"
    VALUES ($1,$2,$3,'4567','ANDROID','lab',7,5,3,1,'APROBADO',600,4,$4,now()-interval '1 day',now()+interval '20 days')`,
    [assessment, documentHash, surnameHash, offer]);
  const read = async (intent = "condiciones", who = actor, number = document) =>
    JSON.parse(JSON.stringify(await consultarEstudio(who, number, intent)));
  const blocked = await read("condiciones", actor, "9001234568");
  assert.equal(blocked.status, "blocked");
  assert.deepEqual(Object.keys(blocked).sort(), ["status", "text"]);
  async function scenario(name, run) {
    await t.test(name, async () => {
      await pg.exec("BEGIN");
      calls.length = 0;
      try {
        await run();
        assert.ok(calls.every(sql => /^\s*(WITH|SELECT)\s/i.test(sql) && !/\b(DELETE|UPDATE|INSERT|ALTER|CREATE|TRUNCATE)\b/i.test(sql)));
      } finally {
        manual.authority = null;
        beforeCap = undefined;
        await pg.exec("ROLLBACK");
      }
    });
  }

  await scenario("an open server-bound draft retains its original offer after the inquiry reuse window", async () => {
    const result = await read();
    assert.equal(result.status, "ok");
    assert.deepEqual(result.fields, [{ label: "Inicial", value: "27,5%" }, { label: "Cupo máximo", value: "$1.800.000" }]);
    assert.doesNotMatch(JSON.stringify(result), /9001234567|Prueba|score|4567|Aliado|600|@/i);
  });
  await scenario("an active manual cap overrides the normal amount, but never an internal authorization", async () => {
    await pg.query(`INSERT INTO "DataCreditoManualCreditLimit" VALUES ($1,$2,'4567',1350000,'laboratorio',true,1,now(),now())`,
      [randomUUID(), documentHash]);
    assert.equal((await read()).fields?.[1].value, "$1.350.000");
    const id = randomUUID();
    await pg.query('UPDATE "CreditoBorrador" SET "manualSaleAuthorizationId"=$1', [id]);
    assert.deepEqual(await read(), blocked, "a stale manual reference cannot fall back to the policy");
    manual.authority = { id, assessmentId: assessment, authorizationKind: "MANUAL_SALE", policyVersion: 4,
      expiresAt: new Date(Date.now() + 60_000), offer: { ...offer, initialPaymentPercentage: 0, maxFinancedAmount: 1100000 } };
    calls.length = 0;
    assert.deepEqual((await read()).fields?.map(field => field.value), ["0%", "$1.100.000"]);
    assert.ok(!calls.some(sql => sql.includes("DataCreditoManualCreditLimit")));
  });
  await scenario("a different seller or ally can only locate the request, without reading the assessment", async () => {
    await pg.exec('UPDATE "CreditoBorrador" SET "sedeId"=4,"vendedorId"=6');
    assert.deepEqual(await read(), blocked);
    const location = await read("ubicacion");
    assert.deepEqual(location.fields, [
      { label: "Aliado", value: "Aliado Beta" }, { label: "Sede", value: "Tienda Sur" }, { label: "Vendedor titular", value: "Asesor Beta" },
    ]);
    assert.doesNotMatch(JSON.stringify(location), /9001234567|Prueba|@|27,5%|1\.800\.000/);
    assert.ok(!calls.some(sql => sql.includes('"DataCreditoAssessment"')));
    await pg.exec(`UPDATE "Vendedor" SET nombre='Asesor +57 300 000 0000'`);
    assert.deepEqual(await read("ubicacion"), blocked);
  });
  await scenario("a disabled profile, wrong branch, pending PIN or malformed input never touches the database", async () => {
    for (const delta of [{ id: 0 }, { activo: false }, { sedeId: 100 }, { debeCambiarPin: true }, { tipoPerfil: "SUPERVISOR" }]) {
      assert.deepEqual(await read("ubicacion", { ...actor, seller: { ...actor.seller, ...delta } }), blocked);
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
  await scenario("an ambiguous, withdrawn, expired, finalized or blocked request yields no data in either mode", async () => {
    for (const change of [
      'INSERT INTO "CreditoBorrador" SELECT * FROM "CreditoBorrador"',
      'UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()',
      'UPDATE "CreditoBorrador" SET "expiresAt"=now()',
      'UPDATE "CreditoBorrador" SET "creditoId"=21',
      `UPDATE "CreditoBorrador" SET estado='CERRADO'`,
      `INSERT INTO "ListaNegraDocumento" VALUES ('9001234567',true)`,
    ]) {
      await pg.exec("SAVEPOINT one;" + change);
      assert.deepEqual(await read(), blocked, change);
      assert.deepEqual(await read("ubicacion"), blocked, change);
      await pg.exec("ROLLBACK TO one");
    }
  });
  await scenario("scope, identity, financial snapshot, consumption and in-progress checks cannot be bypassed", async () => {
    for (const change of [
      '"userId"=8', '"sellerId"=6', '"sedeId"=4', '"aliadoId"=2', `"documentHash"='other'`, `"surnameHash"='other'`,
      `"providerEnvironment"='other'`, `platform='IPHONE'`, `status='RECHAZADO'`, '"retainedUntil"=now()', '"consumedAt"=now()',
      `"claimTokenHash"='busy',"claimExpiresAt"=now()+interval '5 minutes'`,
      `offer=offer-'financialSettings'`, `offer=offer||'{"initialPaymentPercentage":101}'`, `offer=offer||'{"maxFinancedAmount":0}'`,
    ]) {
      await pg.exec('SAVEPOINT one;UPDATE "DataCreditoAssessment" SET ' + change);
      assert.deepEqual(await read(), blocked, change);
      await pg.exec("ROLLBACK TO one");
    }
  });
  await scenario("a withdrawal during the lookup prevents a late disclosure", async () => {
    beforeCap = () => pg.exec('UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now()');
    assert.deepEqual(await read(), blocked);
  });
});
