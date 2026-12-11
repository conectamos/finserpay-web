import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(import.meta.dirname, "..") } });
const { resolveCreditInformativeBalance, CREDIT_INFORMATIVE_REFERENCE_RATES } = await jiti.import("../lib/credit-informative-balance.ts");
const { calculateMassCreditComponents } = await jiti.import("../lib/mass-credit-financial-components.ts");
const { calculateFrenchAmortization } = await jiti.import("../lib/credit-amortization.ts");
const { buildCreditPaymentPlan } = await jiti.import("../lib/credit-payment-plan.ts");
const { splitOutstandingBalance } = await jiti.import("../lib/credit-outstanding-balance.ts");

const cents = amount => Math.round(amount * 100);
const case629 = overrides => ({
  saldoBaseFinanciado: 2_842_400, valorEquipoTotal: 2_842_400, cuotaInicial: 0,
  montoCredito: 5_824_800, valorCuota: 121_350, plazoMeses: 48, frecuenciaPago: "QUINCENAL",
  valorFianza: 0, valorInteres: 0, saldoPendiente: 5_218_050,
  totalAbonado: 606_750, contratoSnapshot: null, planCapitalVigente: null, ...overrides,
});
function conserved(result, pending) {
  assert.deepEqual(Object.keys(result.balances).sort(), ["saldoCapital", "saldoFianza", "saldoIntereses", "saldoSeguro"]);
  assert.equal(Object.values(result.balances).reduce((sum, value) => sum + cents(value), 0), cents(pending));
  assert(Object.values(result.balances).every(value => Number.isFinite(value) && value >= 0 && Math.round(value * 100) / 100 === value));
}
function freeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function policy(input) {
  return calculateFrenchAmortization({ calculoVersion: "ARES_FRANCES_V2", valorVenta: input.saldoBaseFinanciado,
    cuotaInicial: 0, numeroCuotas: input.plazoMeses, tasaInteresEa: 29.24,
    fianzaCuotaPorcentaje: 75 / input.plazoMeses, seguroCuotaPorcentaje: 0.03,
    frecuenciaPago: input.frecuenciaPago, fechaPrimerPago: "2030-01-02" });
}
function amortizationFrom(plan) {
  return { calculoVersion: plan.version, frecuenciaPago: plan.frecuenciaPago, numeroCuotas: plan.numeroCuotas,
    valorFinanciado: plan.valorFinanciado, totalPagar: plan.montoTotal, totalInteres: plan.valorInteresTotal,
    totalFianza: plan.valorFianzaTotal, totalSeguro: plan.valorSeguroTotal, cuotaComercial: plan.cuotaComercial };
}
function massCredit() {
  const components = calculateMassCreditComponents({ capital: 2_800_000, cuota: 119_350, numeroCuotas: 48,
    fianzaPorcentaje: 75, seguroCuotaPorcentaje: 0.03 });
  return { ...case629(), montoCredito: components.total, saldoBaseFinanciado: components.capital,
    valorEquipoTotal: components.capital, valorCuota: components.cuota, plazoMeses: components.numeroCuotas,
    valorFianza: components.fianza, valorInteres: components.intereses,
    saldoPendiente: components.total - 119_350, totalAbonado: 119_350,
    contratoSnapshot: { financiero: { componentesMasivos: components } } };
}
function legacyEmbeddedCredit() {
  // Synthetic terms, with the exact snapshot shape written by the old importer.
  const capital = 2_800_000, cuota = 119_550, plazo = 48, total = cuota * plazo;
  return { saldoBaseFinanciado: capital, valorEquipoTotal: capital, cuotaInicial: 0,
    montoCredito: total, valorCuota: cuota, plazoMeses: plazo, frecuenciaPago: "QUINCENAL",
    tasaInteresEa: 0, fianzaPorcentaje: 0, valorFianza: 0, valorInteres: total - capital,
    saldoPendiente: cuota * 43, totalAbonado: cuota * 5, planCapitalVigente: null, amortizacion: null,
    contratoSnapshot: {
      origen: { tipo: "IMPORTACION_MASIVA", batchId: "synthetic-batch", creadoAt: "2030-01-01T15:00:00.000Z",
        creadoPorUsuarioId: 1, creadoPor: "Importación de prueba", sinBloqueo: true,
        sinValidacionEntrega: true, sinFirmaDigital: true },
      financiero: { cuotaInicial: 0, saldoBaseFinanciado: capital, montoCredito: total,
        cargosIncorporados: total - capital, valorCuota: cuota, plazo, frecuenciaPago: "QUINCENAL",
        fechaCredito: "2030-01-01T15:00:00.000Z", fechaPrimerPago: "2030-01-17T05:00:00.000Z" },
    } };
}
function capitalPlan() {
  return { version: "CAPITAL_REDUCCION_PLAZO_V1", revision: 1, numeroCuotasOriginal: 3,
    totalAbonadoAlCorte: 250, abonosAlCorte: [{ id: 10, valor: 80 }, { id: 11, valor: 170 }], saldoCapitalAlCorte: 250,
    parametros: { capitalPendiente: 250, tasaPeriodo: 0, cuotaCredito: 100, fianzaCuota: 20,
      seguroCuota: 3, numeroProximaCuota: 1, fuente: "Conciliación sintética documentada" },
    cuotas: [
      { numero: 1, fechaVencimiento: "2030-01-02", valorProgramado: 115, valorAbonadoAlCorte: 80,
        eliminada: false, capital: 80, interes: 12, fianza: 20, seguro: 3, saldoCapital: 220,
        componentesAbonadosAlCorte: { capital: 50, interes: 12, fianza: 15, seguro: 3 } },
      { numero: 2, fechaVencimiento: "2030-01-17", valorProgramado: 133, valorAbonadoAlCorte: 0,
        eliminada: false, capital: 100, interes: 10, fianza: 20, seguro: 3, saldoCapital: 120 },
      { numero: 3, fechaVencimiento: "2030-02-02", valorProgramado: 151, valorAbonadoAlCorte: 0,
        eliminada: false, capital: 120, interes: 8, fianza: 20, seguro: 3, saldoCapital: 0 },
    ] };
}

test("el caso histórico 629 completa componentes sin cambiar capital, cuota, plazo, deuda ni pagos", () => {
  const input = freeze(case629());
  const before = structuredClone(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(policy(input).cuotaComercial, input.valorCuota);
  assert.equal(result.source, "RECONSTRUIDO");
  assert.equal(result.estimated, false);
  assert.deepEqual(result.ratesReference, { tasaInteresEa: 29.24, fianzaTotalPorcentaje: 75, seguroCuotaPorcentaje: 0.03 });
  assert.deepEqual(result.originalComponents, { capital: 2_842_400, fianza: 2_131_800,
    intereses: 809_669.44, seguro: 40_930.56, total: 5_824_800, cuota: 121_350, numeroCuotas: 48 });
  assert.deepEqual(result.balances, { saldoCapital: 2_546_316.67, saldoFianza: 1_909_737.50,
    saldoIntereses: 725_328.87, saldoSeguro: 36_666.96 });
  assert.match(result.note, /informativa/i);
  assert.match(result.note, /no modifica/i);
  conserved(result, input.saldoPendiente);
  assert.deepEqual(input, before);
});

test("el reparto conserva cada centavo de saldos completos, parciales y mínimos", () => {
  for (const pending of [5_824_800, 5_218_050, 5_218_049.99, 43.57, 1, 0.03, 0.02, 0.01, 0]) {
    const input = case629({ saldoPendiente: pending });
    const result = resolveCreditInformativeBalance(input);
    conserved(result, pending);
    assert.equal(result.source, pending ? "RECONSTRUIDO" : "SALDADO");
  }
});

test("las fuentes válidas del plan de capital mantienen su distribución real y prioridad", () => {
  const input = case629({ planCapitalVigente: capitalPlan(), totalAbonado: 265, saldoPendiente: 304,
    contratoSnapshot: massCredit().contratoSnapshot, amortizacion: { totalPagar: -1 } });
  const before = structuredClone(input);
  freeze(input);
  const expected = splitOutstandingBalance(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "CAPITAL_CONCILIADO");
  assert.deepEqual(result.balances, expected);
  assert.deepEqual(result.balances, { saldoCapital: 240, saldoFianza: 40, saldoIntereses: 18, saldoSeguro: 6 });
  assert.equal(result.note, null);
  conserved(result, 304);
  assert.deepEqual(input, before);
});

test("un plan de capital inválido o desactualizado no se reemplaza por reconstrucción", () => {
  for (const patch of [{ planCapitalVigente: { version: "OTRA" } },
    { planCapitalVigente: capitalPlan(), saldoPendiente: 318, totalAbonado: 250 },
    { planCapitalVigente: capitalPlan(), saldoPendiente: 319, totalAbonado: 249 }]) {
    const input = freeze(case629(patch));
    const result = resolveCreditInformativeBalance(input);
    assert.equal(result.source, "REQUIERE_CONCILIACION");
    assert.equal(result.originalComponents, undefined);
    conserved(result, input.saldoPendiente);
  }
});

test("los componentes masivos válidos se preservan sin nuevas tasas ni nuevas cuotas", () => {
  const input = massCredit();
  const before = structuredClone(input);
  freeze(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "MASIVO_DOCUMENTADO");
  assert.deepEqual(result.balances, splitOutstandingBalance(input));
  assert.equal(result.originalComponents.capital, 2_800_000);
  assert.equal(result.originalComponents.seguro, 40_320);
  assert(!Object.hasOwn(result.originalComponents, "version"));
  assert(!Object.hasOwn(result.originalComponents, "componentesMasivos"));
  conserved(result, input.saldoPendiente);
  assert.deepEqual(input, before);
});

test("un marcador masivo no conciliado no habilita una estimación que lo reemplace", () => {
  const input = massCredit();
  input.contratoSnapshot.financiero.componentesMasivos.seguro++;
  const result = resolveCreditInformativeBalance(freeze(input));
  assert.equal(result.source, "REQUIERE_CONCILIACION");
  assert.equal(result.originalComponents, undefined);
  conserved(result, input.saldoPendiente);
});

test("la amortización documentada conserva seguro y mantiene descontado el redondeo comercial", () => {
  const input = case629();
  const calculated = policy(input);
  input.amortizacion = Object.fromEntries(Object.entries(amortizationFrom(calculated)).map(([key, value]) =>
    [key, typeof value === "number" ? { toString: () => String(value) } : value]));
  // Prisma decimals are numeric objects; the installment count is an integer column.
  input.amortizacion.numeroCuotas = calculated.numeroCuotas;
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "AMORTIZACION_DOCUMENTADA");
  assert.equal(result.originalComponents.capital, input.saldoBaseFinanciado);
  assert.equal(result.originalComponents.seguro, 40_930.56);
  assert.equal(result.originalComponents.intereses, 809_669.44);
  assert(calculated.valorInteresTotal > result.originalComponents.intereses);
  assert.deepEqual(result.balances, resolveCreditInformativeBalance(case629()).balances);
  conserved(result, input.saldoPendiente);
});

test("la amortización histórica consistente no se repricia a la política de referencia", () => {
  const calculated = calculateFrenchAmortization({ calculoVersion: "ARES_FRANCES_V1", valorVenta: 2_600_000,
    cuotaInicial: 0, numeroCuotas: 36, tasaInteresEa: 25, fianzaCuotaPorcentaje: 60 / 36,
    seguroCuotaPorcentaje: 0.05, frecuenciaPago: "QUINCENAL", fechaPrimerPago: "2030-01-02" });
  const input = case629({ saldoBaseFinanciado: 2_600_000, valorEquipoTotal: 2_600_000,
    montoCredito: Math.round(calculated.montoTotal * 100) / 100, valorCuota: Math.round(calculated.cuotaCobro * 100) / 100,
    plazoMeses: 36, saldoPendiente: 2_000_000, amortizacion: amortizationFrom(calculated) });
  const result = resolveCreditInformativeBalance(freeze(input));
  assert.equal(result.source, "AMORTIZACION_DOCUMENTADA");
  assert.equal(result.originalComponents.fianza, 1_560_000);
  assert.equal(result.originalComponents.seguro, 46_800);
  assert.equal(result.estimated, false);
  conserved(result, input.saldoPendiente);
});

test("la amortización de otro capital, plazo, frecuencia o deuda requiere conciliación", () => {
  const header = amortizationFrom(policy(case629()));
  for (const patch of [{ valorFinanciado: 2_000_000 }, { numeroCuotas: 47 }, { frecuenciaPago: "CATORCENAL" },
    { cuotaComercial: 121_400 }, { totalPagar: header.totalPagar + 1 }, { totalSeguro: -1 },
    { totalInteres: header.totalInteres + 10_000 }, { calculoVersion: "OTRA" }]) {
    const input = freeze(case629({ amortizacion: { ...header, ...patch } }));
    const result = resolveCreditInformativeBalance(input);
    assert.equal(result.source, "REQUIERE_CONCILIACION", JSON.stringify(patch));
    conserved(result, input.saldoPendiente);
  }
});

test("si falta capital se estima explícitamente sin convertir el importe en capital documentado", () => {
  const input = freeze(case629({ saldoBaseFinanciado: 0, valorEquipoTotal: 0 }));
  const before = structuredClone(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "ESTIMADO");
  assert.equal(result.estimated, true);
  assert.match(result.sourceLabel, /estimado/i);
  assert.match(result.note, /no es capital original documentado/i);
  assert(result.originalComponents.capital > 2_841_900 && result.originalComponents.capital < 2_842_000);
  assert.equal(result.originalComponents.total, input.valorCuota * input.plazoMeses);
  assert.equal(result.originalComponents.cuota, input.valorCuota);
  assert.equal(result.originalComponents.numeroCuotas, input.plazoMeses);
  conserved(result, input.saldoPendiente);
  assert.deepEqual(input, before);
});

test("una tabla de amortización desactualizada no reemplaza cargos positivos revisados", () => {
  const header = amortizationFrom(policy(case629()));
  for (const patch of [{ valorFianza: 1_000_000 }, { valorInteres: 123_000 }]) {
    const input = case629({ ...patch, amortizacion: header });
    const result = resolveCreditInformativeBalance(freeze(input));
    assert.equal(result.source, "REQUIERE_CONCILIACION");
    assert.deepEqual(result.balances, { ...splitOutstandingBalance(input), saldoSeguro: 0 });
    conserved(result, input.saldoPendiente);
  }
});

test("el capital de venta menos inicial se conserva como fuente anterior a cualquier estimación", () => {
  const input = case629({ saldoBaseFinanciado: 0, valorEquipoTotal: 3_342_400, cuotaInicial: 500_000 });
  const result = resolveCreditInformativeBalance(freeze(input));
  assert.equal(result.source, "RECONSTRUIDO");
  assert.equal(result.originalComponents.capital, 2_842_400);
  conserved(result, input.saldoPendiente);
});

test("los cargos positivos registrados no se sobrescriben con la política informativa", () => {
  for (const patch of [{ valorFianza: 2_842_400 * 0.5 }, { valorInteres: 2_982_400 },
    { valorFianza: 2_131_800, valorInteres: 809_669.45 }]) {
    const input = freeze(case629(patch));
    const result = resolveCreditInformativeBalance(input);
    assert.equal(result.source, "REQUIERE_CONCILIACION");
    assert.deepEqual(result.balances, { ...splitOutstandingBalance(input), saldoSeguro: 0 });
    assert.equal(result.originalComponents, undefined);
    conserved(result, input.saldoPendiente);
  }
  for (const interest of [809_669.44, 850_600]) {
    const result = resolveCreditInformativeBalance(case629({ valorFianza: 2_131_800, valorInteres: interest }));
    assert.equal(result.source, "RECONSTRUIDO", "un interés registrado puede incluir el seguro legado");
    assert.equal(result.originalComponents.seguro, 40_930.56);
  }
});

test("los cargos legados agrupados de una importación sin firma se reconstruyen solo en la presentación", () => {
  const input = freeze(legacyEmbeddedCredit());
  const before = structuredClone(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(policy(input).cuotaComercial, input.valorCuota);
  assert.equal(result.source, "RECONSTRUIDO");
  assert.equal(result.estimated, false);
  assert.deepEqual(result.originalComponents, { capital: 2_800_000, fianza: 2_100_000,
    intereses: 798_080, seguro: 40_320, total: 5_738_400, cuota: 119_550, numeroCuotas: 48 });
  assert.deepEqual(result.balances, { saldoCapital: 2_508_333.33, saldoFianza: 1_881_250,
    saldoIntereses: 714_946.67, saldoSeguro: 36_120 });
  assert.match(result.note, /cargos legados agrupados/i);
  assert.match(result.note, /reconstrucción informativa/i);
  assert.match(result.note, /no modifica la deuda, las cuotas ni los pagos/i);
  conserved(result, input.saldoPendiente);
  assert.deepEqual(input, before);
});

test("el agregado importado mantiene los centavos existentes en pagos parciales y cierres", () => {
  for (const pending of [5_738_400, 5_140_650, 5_140_649.99, 123.45, 0.03, 0.02, 0.01, 0]) {
    const input = legacyEmbeddedCredit();
    input.saldoPendiente = pending;
    const before = structuredClone(input);
    const result = resolveCreditInformativeBalance(freeze(input));
    assert.equal(result.source, pending ? "RECONSTRUIDO" : "SALDADO");
    conserved(result, pending);
    assert.deepEqual(input, before);
  }
});

test("el agregado requiere el marcador exacto y no reemplaza firma, tasas, sellos ni componentes explícitos", () => {
  const changes = [
    ["sin origen", input => delete input.contratoSnapshot.origen],
    ["otro marcador", input => { input.contratoSnapshot.origen.tipo = "OTRA_IMPORTACION"; }],
    ["marcador parcial", input => { input.contratoSnapshot.origen.tipo = "IMPORTACION_MASIVA_OTRA"; }],
    ["sin indicador de firma", input => delete input.contratoSnapshot.origen.sinFirmaDigital],
    ["firma habilitada", input => { input.contratoSnapshot.origen.sinFirmaDigital = false; }],
    ...["firma", "firmaSeguro", "firmaseguro", "firmaDigital", "signature", "selloFinanciero", "firmadoAt", "signedAt"]
      .map(field => [field, input => { input.contratoSnapshot[field] = { firmadoAt: "2030-01-01" }; }]),
    ["autenticidad firmada", input => { input.contratoSnapshot.evidencia = { autenticidad: { firmadoAt: "2030-01-01" } }; }],
    ...["valorFianza", "valorInteres", "valorSeguro", "tasaInteresEa", "tasaInteresEaPorcentaje", "fianzaPorcentaje",
      "seguroCuotaPorcentaje", "selloFinanciero", "componentesMasivos"]
      .map(field => ["financiero " + field, input => { input.contratoSnapshot.financiero[field] = 0; }]),
    ["tasa directa positiva", input => { input.tasaInteresEa = 25; }],
    ["fianza directa positiva", input => { input.fianzaPorcentaje = 50; }],
    ["tasa directa positiva de alta precisión", input => { input.tasaInteresEa = 0.001; }],
    ["fianza directa positiva de alta precisión", input => { input.fianzaPorcentaje = 0.001; }],
    ["amortización con tasa explícita", input => { input.amortizacion = { tasaInteresEaPorcentaje: 25 }; }],
    ["fianza real positiva", input => { input.valorFianza = 0.01; }],
  ];
  for (const [label, change] of changes) {
    const input = legacyEmbeddedCredit(); change(input);
    const before = structuredClone(input);
    const result = resolveCreditInformativeBalance(freeze(input));
    assert.equal(result.source, "REQUIERE_CONCILIACION", label);
    assert.equal(result.originalComponents, undefined, label);
    assert.deepEqual(result.balances, { ...splitOutstandingBalance(input), saldoSeguro: 0 }, label);
    conserved(result, input.saldoPendiente);
    assert.deepEqual(input, before, label);
  }
});

test("el agregado importado concilia capital, total, cuota, plazo, frecuencia y cargos al centavo", () => {
  const changes = [
    ["capital", input => { input.contratoSnapshot.financiero.saldoBaseFinanciado += 0.01; }],
    ["total", input => { input.contratoSnapshot.financiero.montoCredito += 0.01; }],
    ["cuota", input => { input.contratoSnapshot.financiero.valorCuota += 0.01; }],
    ["plazo", input => { input.contratoSnapshot.financiero.plazo--; }],
    ["frecuencia", input => { input.contratoSnapshot.financiero.frecuenciaPago = "CATORCENAL"; }],
    ["frecuencia ausente", input => delete input.contratoSnapshot.financiero.frecuenciaPago],
    ["inicial", input => { input.contratoSnapshot.financiero.cuotaInicial += 0.01; }],
    ["cargos snapshot", input => { input.contratoSnapshot.financiero.cargosIncorporados += 0.01; }],
    ["cargos actuales", input => { input.valorInteres += 0.01; }],
    ["capital actual", input => { input.saldoBaseFinanciado += 0.01; }],
    ["capital desconocido", input => { input.saldoBaseFinanciado = input.valorEquipoTotal = 0; }],
  ];
  for (const [label, change] of changes) {
    const input = legacyEmbeddedCredit(); change(input);
    const before = structuredClone(input);
    const result = resolveCreditInformativeBalance(freeze(input));
    assert.equal(result.source, "REQUIERE_CONCILIACION", label);
    assert.equal(result.originalComponents, undefined, label);
    conserved(result, input.saldoPendiente);
    assert.deepEqual(input, before, label);
  }
});

test("la excepción del agregado no cambia fuentes documentadas ni otras reconstrucciones", () => {
  const documented = massCredit();
  documented.contratoSnapshot.origen = legacyEmbeddedCredit().contratoSnapshot.origen;
  documented.contratoSnapshot.financiero.cargosIncorporados = documented.montoCredito - documented.saldoBaseFinanciado;
  documented.tasaInteresEa = 25;
  const result = resolveCreditInformativeBalance(freeze(documented));
  assert.equal(result.source, "MASIVO_DOCUMENTADO");
  assert.equal(result.note, null);
  conserved(result, documented.saldoPendiente);
  const ordinary = resolveCreditInformativeBalance(freeze(case629({ tasaInteresEa: 25, fianzaPorcentaje: 50 })));
  assert.equal(ordinary.source, "RECONSTRUIDO");
  assert.doesNotMatch(ordinary.note, /legados agrupados/i);
});

test("un snapshot financiero explícito conciliado conserva su desglose aunque tenga otras tasas", () => {
  const financial = { saldoBaseFinanciado: 1_000, valorFianza: 500, valorInteres: 450,
    valorSeguro: 50, montoCredito: 2_000, valorCuota: 100, plazo: 20 };
  const input = case629({ saldoBaseFinanciado: 1_000, valorEquipoTotal: 1_000, valorFianza: 500,
    valorInteres: 450, montoCredito: 2_000, valorCuota: 100, plazoMeses: 20,
    saldoPendiente: 1_000, contratoSnapshot: { financiero: financial } });
  const result = resolveCreditInformativeBalance(freeze(input));
  assert.equal(result.source, "COMPONENTES_DOCUMENTADOS");
  assert.deepEqual(result.balances, { saldoCapital: 500, saldoFianza: 250, saldoIntereses: 225, saldoSeguro: 25 });
  assert.equal(result.estimated, false);
  conserved(result, 1_000);
  const invalid = case629({ ...input, contratoSnapshot: { financiero: { ...financial, valorSeguro: 49 } } });
  assert.equal(resolveCreditInformativeBalance(invalid).source, "REQUIERE_CONCILIACION");
});

test("una cuota ajena a la tasa de referencia conserva capital conocido y advierte la discrepancia", () => {
  const input = freeze(case629({ valorCuota: 130_000, montoCredito: 130_000 * 48, saldoPendiente: 130_000 * 43 }));
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "ESTIMADO");
  assert.equal(result.originalComponents.capital, input.saldoBaseFinanciado);
  assert.match(result.note, /se conserva el capital registrado/i);
  assert.match(result.note, /no permiten certificar/i);
  conserved(result, input.saldoPendiente);
});

test("capital conocido incompatible no se reemplaza ni genera intereses negativos o deuda nueva", () => {
  const input = freeze(case629({ saldoBaseFinanciado: 1_000, valorEquipoTotal: 1_000,
    valorCuota: 10, plazoMeses: 24, montoCredito: 240, saldoPendiente: 240, valorFianza: 0, valorInteres: 0 }));
  const before = structuredClone(input);
  const result = resolveCreditInformativeBalance(input);
  assert.equal(result.source, "REQUIERE_CONCILIACION");
  assert.equal(result.originalComponents, undefined);
  assert.deepEqual(result.balances, { saldoCapital: 240, saldoFianza: 0, saldoIntereses: 0, saldoSeguro: 0 });
  conserved(result, 240);
  assert.deepEqual(input, before);
});

test("la frecuencia real conserva sus periodos por año al reconstruir o estimar", () => {
  for (const frequency of ["SEMANAL", "CATORCENAL", "QUINCENAL", "MENSUAL"]) {
    const seed = case629({ frecuenciaPago: frequency });
    const calculated = policy(seed);
    const input = case629({ frecuenciaPago: frequency, valorCuota: calculated.cuotaComercial,
      montoCredito: calculated.cuotaComercial * 48 });
    const result = resolveCreditInformativeBalance(freeze(input));
    assert.equal(result.source, "RECONSTRUIDO", frequency);
    assert.equal(result.originalComponents.capital, 2_842_400);
    conserved(result, input.saldoPendiente);
  }
  const missingCapital = case629({ saldoBaseFinanciado: 0, valorEquipoTotal: 0 });
  assert.notEqual(resolveCreditInformativeBalance({ ...missingCapital, frecuenciaPago: "CATORCENAL" }).originalComponents.capital,
    resolveCreditInformativeBalance({ ...missingCapital, frecuenciaPago: "QUINCENAL" }).originalComponents.capital);
});

test("los parámetros insuficientes o la obligación discrepante conservan el saldo existente", () => {
  for (const patch of [{ valorCuota: 0 }, { valorCuota: NaN }, { plazoMeses: 0 }, { plazoMeses: 4.5 },
    { plazoMeses: 601 }, { montoCredito: 5_824_799 },
    { frecuenciaPago: "DIARIO", saldoBaseFinanciado: 0, valorEquipoTotal: 0 }]) {
    const input = freeze(case629(patch));
    const result = resolveCreditInformativeBalance(input);
    assert.equal(result.source, "REQUIERE_CONCILIACION", JSON.stringify(patch));
    conserved(result, input.saldoPendiente);
  }
  for (const pending of [NaN, Infinity, -1]) assert.throws(() => resolveCreditInformativeBalance(case629({ saldoPendiente: pending })), /saldo informativo/i);
});

test("un crédito saldado permanece en cero y las tasas de referencia no alteran el contrato", () => {
  for (const input of [case629({ saldoPendiente: 0 }), case629({ settled: true })]) {
    freeze(input);
    const result = resolveCreditInformativeBalance(input);
    assert.equal(result.source, "SALDADO");
    assert.deepEqual(result.balances, { saldoCapital: 0, saldoFianza: 0, saldoIntereses: 0, saldoSeguro: 0 });
    assert.equal(result.originalComponents, undefined);
  }
  assert(Object.isFrozen(CREDIT_INFORMATIVE_REFERENCE_RATES));
});

test("consultar el desglose no cambia el cronograma ni la distribución de pagos ordinarios", () => {
  const input = freeze(case629());
  const build = () => buildCreditPaymentPlan({ ...input, fechaPrimerPago: "2030-01-02", today: "2030-03-18",
    abonos: [{ valor: 606_750, fechaAbono: "2030-03-02" }] });
  const before = build();
  resolveCreditInformativeBalance(input);
  const after = build();
  assert.deepEqual(after, before);
  assert.equal(after.saldoPendiente, 5_218_050);
  assert.equal(after.paidCount, 5);
});
