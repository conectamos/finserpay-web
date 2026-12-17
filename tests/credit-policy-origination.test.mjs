import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root } });
const factory = await jiti.import("../lib/credit-factory.ts");
const amortization = await jiti.import("../lib/credit-amortization.ts");
const phones = await jiti.import("../lib/credit-contact-phones.ts");
const policy = await jiti.import("../lib/datacredito/policy.ts");
const currentTerms = await jiti.import("../lib/credit-current-origination-terms.ts");
const financial = await jiti.import("../lib/credit-policy-financial-settings.ts");
const { createFinancingTermsSeal } = await jiti.import("../lib/credit-amortization-contract.ts");
const { buildSignedCreditClosePayload, resolveSignedCreditPolicyFinancialSettings } =
  await jiti.import("../lib/signed-credit-close.ts");

// Compile the complete server modules, replacing only their external services.
// Financial resolution, policy decisions, guards and amortization are real.
function serverModule(relativePath, dependencies) {
  const source = readFileSync(path.join(root, relativePath), "utf8")
    .replace(/^import\b[^;]*;\r?\n/gm, "");
  const code = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const testModule = { exports: {} };
  runInNewContext(code, { module: testModule, exports: testModule.exports, Error, Date,
    process: { env: { NODE_ENV: "test" } }, ...dependencies });
  return testModule.exports;
}

const { buildInternalExceptionOffer } = serverModule("lib/datacredito/risk-exception.ts", {
  ...policy, ...currentTerms,
});
const policyFinancialSettings = {
  calculoVersion: "ARES_FRANCES_V2", tasaInteresEa: 29.24,
  fianzaTotalPorcentaje: 75, seguroCuotaPorcentaje: 0.03,
  frecuenciaPago: "QUINCENAL", tasaPeriodoDecimales: 6,
  redondeoComercial: { modo: "PISO", multiplo: 50 },
};
function approvedPolicy(platform, bandSurety, settings = policyFinancialSettings, exception = false) {
  return { version: 8, financialSettings: settings, bands: [{
    id: "approved", platform, scoreMin: exception ? -1 : 0, scoreMax: exception ? -1 : 950,
    decision: "APROBADO", initialPaymentPercentage: 30, suretyPercentage: bandSurety,
    maxFinancedAmount: 3_500_000, installmentCount: 40,
    maxInstallmentAmount: platform === "IPHONE" ? 160_000 : null,
  }] };
}

function draftFixture(platform, { bandSurety = 60, settings = policyFinancialSettings, exception = false,
  approvalAvailable = true, globalSettings = {}, manualSale = false } = {}) {
  const revision = approvedPolicy(platform, bandSurety, settings, exception);
  if (manualSale) revision.bands[0].maxFinancedAmount = 3_000_000;
  const offer = exception ? buildInternalExceptionOffer(revision, platform)
    : policy.resolveDataCreditoDecision(revision, platform, 700).offer;
  const authorizedOffer = manualSale ? { ...offer, initialPaymentPercentage: 20, maxFinancedAmount: 2_500_000 } : offer;
  const internalAuthority = exception || manualSale;
  const assessment = { id: "assessment-policy", status: manualSale ? "RECHAZADO" : "APROBADO", policyVersion: 8, policyRevisionId: "revision-policy", offer };
  let calculationCalls = 0;
  let authorizationCalls = 0;
  const checkScope = input => {
    assert.equal(input.platform, platform);
    assert.equal(input.userId, 23); assert.equal(input.sellerId, 45);
    assert.equal(input.sedeId, 1); assert.equal(input.aliadoId, 7);
    assert.equal(input.documentNumber, "123456789");
    assert.equal(input.solicitudId, 530, "La aprobación debe verificarse contra el borrador servidor");
  };
  const operations = serverModule("lib/firmaseguro-draft-credit-builder.ts", {
    ...factory, ...amortization, ...phones, ...policy, ...currentTerms, ...financial,
    calculateFrenchAmortization: input => { calculationCalls++; return amortization.calculateFrenchAmortization(input); },
    enforceDataCreditoCustomerIdentity: async () => null,
    getDataCreditoPublicConfig: () => ({ enabled: true, configured: true, environment: "test" }),
    isDataCreditoAuditConfigured: () => true,
    getApprovedDataCreditoAssessmentForCredit: async input => {
      assert.equal(internalAuthority, false); checkScope(input); authorizationCalls++; return approvalAvailable ? assessment : null;
    },
    require: name => {
      assert.equal(name, "@/lib/datacredito/risk-exception");
      return { getCreditRiskAuthorizationForDraft: async input => {
        assert.equal(internalAuthority, true); checkScope(input); assert.equal(input.solicitudId, 530);
        authorizationCalls++;
        return { source: "INTERNAL_EXCEPTION", exceptionId: "exception-authorized", assessment,
          ...(manualSale ? { authorizationKind: "MANUAL_SALE" } : {}),
          offer: authorizedOffer, policyVersion: 8, policyRevisionId: "revision-policy" };
      } };
    },
    resolveDataCreditoManualCreditLimit: async input => ({ source: "POLICY",
      maxFinancedAmount: input.policyMaxFinancedAmount, manualLimit: null }),
    getEffectiveCreditSettings: async (document, actualPlatform) => {
      assert.equal(document, undefined); assert.equal(actualPlatform, platform);
      return { globalSettings: {
        calculoVersion: "FRANCES_V1", tasaInteresEa: 10, fianzaTotalPorcentaje: 20,
        fianzaCuotaPorcentaje: 0, seguroCuotaPorcentaje: 0.5, frecuenciaPago: "MENSUAL",
        cuotaInicialPorcentaje: 20, iphoneTopeFinanciado: 3_500_000, iphoneTopeCuota: 160_000,
        plazoCuotas: 12, plazoMaximoCuotas: 48,
        ...globalSettings,
      } };
    },
    findEquipmentCatalogItem: async identity => ({ ...identity, activo: true, precioBaseVenta: 2_600_000 }),
    findEquipmentCatalogItemById: async () => null,
  });
  const row = { id: 530, estado: "ABIERTO", usuarioId: 23, vendedorId: 45, sedeId: 1, sedeAliadoId: 7,
    clienteDocumento: "123456789", currentStep: 4, payload: {
      clienteNombre: "Cliente Prueba", clientePrimerNombre: "Cliente", clientePrimerApellido: "Prueba",
      clienteDocumento: "123456789", clienteTipoDocumento: "CEDULA_DE_CIUDADANIA",
      clienteTelefono: "3001234567", clienteCorreo: "cliente@example.com", clienteDireccion: "Calle 1",
      referenciaFamiliar1Telefono: "3101234567", referenciaFamiliar2Telefono: "3201234567",
      equipoMarca: platform === "IPHONE" ? "Apple" : "Samsung",
      equipoModelo: platform === "IPHONE" ? "iPhone 15" : "Galaxy A55",
      plataformaDispositivo: platform, imei: "123456789012345", firmaSeguroDraftFolio: "FP-POLICY-TEST",
      valorEquipoTotal: "2600000", cuotaInicial: "780000", plazoMeses: "40",
      dataCreditoAssessmentId: assessment.id,
      ...(internalAuthority ? { creditRiskExceptionId: "exception-authorized" } : {}),
      fianzaPorcentaje: 0, fianzaCuotaPorcentaje: 0, fianzaTotalPorcentaje: 0,
      tasaInteresEa: 0, seguroCuotaPorcentaje: 0, calculoVersion: "FRANCES_V1",
      frecuenciaPago: "MENSUAL", valorCuota: 1, montoCredito: 1,
      financialSettings: { ...policyFinancialSettings, fianzaTotalPorcentaje: 0 },
    } };
  return { ...operations, row, offer, assessment, authorizedOffer, calculationCalls: () => calculationCalls,
    authorizationCalls: () => authorizationCalls };
}

function assertPolicyPlan(built) {
  const { credit, amortizationPlan: plan, financingParameters: parameters } = built;
  assert.equal(plan.version, "ARES_FRANCES_V2");
  assert.equal(plan.tasaInteresEa, 29.24); assert.equal(plan.seguroCuotaPorcentaje, 0.03);
  assert.equal(plan.fianzaCuotaPorcentaje, 75 / 40);
  assert.equal(plan.valorFianzaTotal, 1_365_000);
  assert.equal(plan.cuotaCobro, 90_850); assert.equal(plan.montoTotal, 3_634_000);
  assert.equal(credit.fianzaTotalPorcentaje, 75); assert.equal(credit.tasaInteresEa, 29.24);
  assert.equal(credit.seguroCuotaPorcentaje, 0.03); assert.equal(credit.frecuenciaPago, "QUINCENAL");
  assert.equal(parameters.fianzaFuente, "POLITICA"); assert.equal(parameters.fianzaTotalPorcentaje, 75);
  assert.equal(parameters.policyVersion, 8); assert.equal(parameters.policyRevisionId, "revision-policy");
}

test("manual sale: the complete signature builder and signed closing keep 20% and 2.5m instead of the source 30% and 3m", async () => {
  const f = draftFixture("IPHONE", { manualSale: true });
  f.row.payload.cuotaInicial = "0";
  const sourceBefore = JSON.stringify(f.assessment);
  const built = await f.buildDraftCredit(f.row);
  assert.equal(built.credit.cuotaInicial, 520_000);
  assert.equal(built.amortizationPlan.valorFinanciado, 2_080_000);
  assert.equal(built.credit.contratoSnapshot.dataCredito.maxFinancedAmount, 2_500_000);
  assert.equal(built.credit.contratoSnapshot.creditAuthorization.offer.initialPaymentPercentage, 20);
  assert.equal(built.credit.contratoSnapshot.creditAuthorization.authorizationKind, "MANUAL_SALE");
  assert.equal(built.credit.contratoSnapshot.creditAuthorization.providerStatus, "RECHAZADO");
  assert.equal(f.offer.initialPaymentPercentage, 30);
  assert.equal(f.offer.maxFinancedAmount, 3_000_000);
  assert.equal(JSON.stringify(f.assessment), sourceBefore);
  const seal = createFinancingTermsSeal({ folio: built.credit.folio, documento: built.credit.clienteDocumento,
    contrato: { ...built.credit, tipoDocumento: built.credit.clienteTipoDocumento },
    amortizacion: built.amortizationPlan, parametros: built.financingParameters });
  const closed = buildSignedCreditClosePayload(f.row.payload, { ...f.row.payload,
    cuotaInicial: 1, valorEquipoTotal: 1, plazoMeses: 1 }, seal.snapshot);
  assert.equal(Number(closed.cuotaInicial), 520_000);
  assert.equal(Number(closed.valorEquipoTotal), 2_600_000);
  assert.equal(Number(closed.plazoMeses), 40);
});

test("the final factory resolves initial payment and maximum financing from the manual server offer", async () => {
  const f = draftFixture("IPHONE", { manualSale: true });
  const source = readFileSync(path.join(root, "app/api/creditos/route.ts"), "utf8");
  const tree = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true);
  const names = ["dataCreditoOffer", "dataCreditoInitialPaymentPercentage", "dataCreditoSuretyPercentage",
    "dataCreditoPolicyMaxFinancedAmount", "dataCreditoCreditLimit", "dataCreditoMaxFinancedAmount",
    "creditSettings", "initialPaymentBreakdown", "cuotaInicialMinima", "cuotaInicialInput", "cuotaInicial"];
  const nodes = new Map();
  function collect(node) {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(tree))) nodes.set(node.name.getText(tree), node);
    ts.forEachChild(node, collect);
  }
  collect(tree); assert.equal(nodes.size, names.length);
  const loadedModule = { exports: {} };
  const code = ts.transpileModule(`exports.resolve=async price=>{ const valorEquipoTotalInput=price;
    const precioBaseVentaCatalogo=price; ${names.map(name => `const ${nodes.get(name).getText(tree)};`).join("\n")}
    return {cuotaInicial,maxFinancedAmount:dataCreditoMaxFinancedAmount}; };`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, ...factory, Number,
    creditRiskAuthorization: { source: "INTERNAL_EXCEPTION", authorizationKind: "MANUAL_SALE", offer: f.authorizedOffer },
    dataCreditoAssessment: f.assessment, plataformaDispositivo: "IPHONE", clienteDocumento: "123456789",
    effectiveCreditSettings: { globalSettings: { cuotaInicialPorcentaje: 50, iphoneTopeFinanciado: 3_500_000 } },
    signedTermsSnapshot: null, body: { cuotaInicial: 0, maxFinancedAmount: 9_000_000 }, toNumber: Number,
    resolveDataCreditoManualCreditLimit: async () => assert.fail("a general manual cap cannot replace this grant"),
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await loadedModule.exports.resolve(2_600_000))), { cuotaInicial: 520_000, maxFinancedAmount: 2_500_000 });
  assert.deepEqual(JSON.parse(JSON.stringify(await loadedModule.exports.resolve(3_500_000))), { cuotaInicial: 1_000_000, maxFinancedAmount: 2_500_000 });
  assert.equal(f.assessment.status, "RECHAZADO");
  assert.equal(f.assessment.offer.initialPaymentPercentage, 30);
});

for (const platform of ["ANDROID", "IPHONE"]) {
  test(`${platform}: firma real usa la politica aunque banda, globales y borrador discrepen`, async () => {
    for (const bandSurety of [0, 60, 100]) {
      const f = draftFixture(platform, { bandSurety });
      const before = JSON.stringify({ row: f.row, offer: f.offer });
      const built = await f.buildDraftCredit(f.row);
      assertPolicyPlan(built);
      assert.equal(f.authorizationCalls(), 1); assert.equal(f.calculationCalls(), 1);
      assert.equal(JSON.stringify({ row: f.row, offer: f.offer }), before);
      assert.equal(f.offer.suretyPercentage, bandSurety, "No se reescribe la evaluacion historica");
    }
  });

  test(`${platform}: cierre firmado conserva plan y checksum pese a nuevos importes del navegador`, async () => {
    const f = draftFixture(platform);
    const built = await f.buildDraftCredit(f.row);
    const seal = createFinancingTermsSeal({ folio: built.credit.folio, documento: built.credit.clienteDocumento,
      contrato: { ...built.credit, tipoDocumento: built.credit.clienteTipoDocumento },
      amortizacion: built.amortizationPlan, parametros: built.financingParameters });
    const closed = buildSignedCreditClosePayload(f.row.payload, {
      ...f.row.payload, valorEquipoTotal: 1, cuotaInicial: 0, plazoMeses: 1,
      fianzaPorcentaje: 99, tasaInteresEa: 99, seguroCuotaPorcentaje: 99,
      financialSettings: { ...policyFinancialSettings, fianzaTotalPorcentaje: 99 },
    }, seal.snapshot);
    const resolved = resolveSignedCreditPolicyFinancialSettings(seal.snapshot);
    assert.equal(currentTerms.hasCurrentCreditOriginationTerms(resolved), true);
    const activated = amortization.calculateFrenchAmortization({ ...resolved,
      valorVenta: Number(closed.valorEquipoTotal), cuotaInicial: Number(closed.cuotaInicial),
      numeroCuotas: Number(closed.plazoMeses), fechaPrimerPago: closed.fechaPrimerPago,
    });
    const restored = createFinancingTermsSeal({ folio: seal.snapshot.folio, documento: seal.snapshot.documento,
      contrato: seal.snapshot, amortizacion: activated, parametros: {
        ...resolved, fianzaFuente: resolved.fianzaSource,
        policyVersion: seal.snapshot.policyVersion, policyRevisionId: seal.snapshot.policyRevisionId,
      } });
    assert.deepEqual(activated, built.amortizationPlan);
    assert.equal(restored.checksum, seal.checksum);
  });

  test(`${platform}: conserva el snapshot histórico aprobado aunque los valores actuales y del cliente difieran`, async () => {
    for (const settings of [
      { ...policyFinancialSettings, fianzaTotalPorcentaje: 60 },
      { ...policyFinancialSettings, tasaInteresEa: 29.66 },
      { ...policyFinancialSettings, seguroCuotaPorcentaje: 0.04 },
      { ...policyFinancialSettings, calculoVersion: "ARES_FRANCES_V1", tasaInteresEa: 29.66 },
      { calculoVersion: "FRANCES_V1", tasaInteresEa: 20, fianzaCuotaPorcentaje: 1.5,
        seguroCuotaPorcentaje: 0.03, frecuenciaPago: "QUINCENAL" },
    ]) {
      const f = draftFixture(platform, { settings });
      Object.assign(f.row.payload, policyFinancialSettings, { financialSettings: policyFinancialSettings });
      f.row.payload.plazoMeses = "30";
      const before = JSON.stringify(f.offer);
      const built = await f.buildDraftCredit(f.row);
      assert.equal(built.amortizationPlan.version, settings.calculoVersion);
      assert.equal(built.credit.tasaInteresEa, settings.tasaInteresEa);
      assert.equal(built.credit.seguroCuotaPorcentaje, settings.seguroCuotaPorcentaje);
      assert.equal(built.credit.frecuenciaPago, settings.frecuenciaPago);
      assert.equal(built.credit.fianzaCuotaPorcentaje,
        settings.calculoVersion === "FRANCES_V1" ? settings.fianzaCuotaPorcentaje : settings.fianzaTotalPorcentaje / 30);
      assert.equal(built.financingParameters.policyRevisionId, "revision-policy");
      assert.equal(built.financingParameters.policyVersion, 8);
      assert.equal(built.financingParameters.fianzaFuente, "POLITICA");
      assert.equal(JSON.stringify(f.offer), before, "La aprobación original permanece intacta");
      assert.equal(f.authorizationCalls(), 1); assert.equal(f.calculationCalls(), 1);
    }
  });

  test(`${platform}: el payload no reemplaza un snapshot ausente ni una aprobación no autorizada`, async () => {
    const missing = draftFixture(platform, { settings: null });
    Object.assign(missing.row.payload, policyFinancialSettings, { financialSettings: policyFinancialSettings });
    await assert.rejects(missing.buildDraftCredit(missing.row), error => error.status === 409 &&
      error.code === "DATACREDITO_FINANCIAL_SNAPSHOT_REQUIRED");
    assert.equal(missing.calculationCalls(), 0);
    const unavailable = draftFixture(platform, {
      settings: { ...policyFinancialSettings, tasaInteresEa: 29.66 }, approvalAvailable: false,
    });
    await assert.rejects(unavailable.buildDraftCredit(unavailable.row), error => error.status === 409 &&
      error.code === "DATACREDITO_ASSESSMENT_INVALID");
    assert.equal(unavailable.calculationCalls(), 0);
  });

  test(`${platform}: aprobación sin snapshot no adopta los globales aunque ya sean los vigentes`, async () => {
    const f = draftFixture(platform, { settings: null, bandSurety: 75, globalSettings: policyFinancialSettings });
    Object.assign(f.row.payload, policyFinancialSettings, { financialSettings: policyFinancialSettings });
    const fallback = financial.resolveCreditPolicyFinancialSettings({
      globalSettings: policyFinancialSettings, legacyOfferSuretyPercentage: 75, numeroCuotas: 40,
    });
    assert.equal(currentTerms.hasCurrentCreditOriginationTerms(fallback), true,
      "El caso reproduce un fallback que antes superaba el guard de vigencia");
    await assert.rejects(f.buildDraftCredit(f.row), error => error.status === 409 &&
      error.code === "DATACREDITO_FINANCIAL_SNAPSHOT_REQUIRED" && /oferta original/.test(error.message));
    assert.equal(f.calculationCalls(), 0);
  });

  test(`${platform}: un snapshot servidor incompleto o inválido no produce plan histórico`, async () => {
    for (const invalid of [{}, { ...policyFinancialSettings, tasaInteresEa: -1 },
      { ...policyFinancialSettings, frecuenciaPago: "DIARIA" },
      { ...policyFinancialSettings, redondeoComercial: { modo: "PISO", multiplo: 100 } }]) {
      const f = draftFixture(platform);
      f.offer.financialSettings = invalid;
      await assert.rejects(f.buildDraftCredit(f.row), error => error.name === "DataCreditoPolicyValidationError");
      assert.equal(f.calculationCalls(), 0);
    }
  });

  test(`${platform}: excepcion autorizada conserva la misma politica financiera y guard vigente`, async () => {
    const f = draftFixture(platform, { exception: true, bandSurety: 0 });
    const built = await f.buildDraftCredit(f.row);
    assertPolicyPlan(built);
    assert.equal(f.authorizationCalls(), 1);
    assert.equal(built.credit.contratoSnapshot.creditAuthorization.source, "INTERNAL_EXCEPTION");
    assert.equal(built.credit.contratoSnapshot.creditAuthorization.exceptionId, "exception-authorized");
    assert.throws(() => buildInternalExceptionOffer(approvedPolicy(platform, 75,
      { ...policyFinancialSettings, fianzaTotalPorcentaje: 60 }, true), platform),
    error => error.code === "RISK_EXCEPTION_INVALID_TERMS");
  });
}
