import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { estimatePortfolioCollectionByPolicy } = await jiti.import("../lib/portfolio-collection-policy.ts");
const { calculatePortfolioCollections } = await jiti.import("../lib/portfolio-collections.ts");
const { sumCollectionComponents } = await jiti.import("../lib/portfolio-collection-money.ts");

test("el plazo original y la frecuencia convierten la tasa anual en proporciones sobre el efectivo", () => {
  const cash = 100_000_000;
  const credit = { plazoMeses: 24, frecuenciaPago: "QUINCENAL" };
  const quincenal = estimatePortfolioCollectionByPolicy(credit, cash);
  const mensual = estimatePortfolioCollectionByPolicy({ ...credit, frecuenciaPago: "MENSUAL" }, cash);
  assert.equal(sumCollectionComponents(quincenal), cash);
  assert.equal(sumCollectionComponents(mensual), cash);
  assert.ok(mensual.interest > quincenal.interest);
  assert.ok(Math.abs(quincenal.surety - quincenal.capital * 0.75) <= 1);
  assert.ok(Math.abs(quincenal.insurance - quincenal.capital * 0.0003 * 24) <= 1);
  assert.equal(quincenal.other, 0);
});

test("infiere cuotas cuando falta el plazo y conserva centavos de redondeo", () => {
  const credit = { montoCredito: 200_000.01, valorCuota: 100_000, frecuenciaPago: "MENSUAL" };
  const withTerm = estimatePortfolioCollectionByPolicy({ ...credit, plazoMeses: 2 }, 9_123_456);
  assert.deepEqual(estimatePortfolioCollectionByPolicy(credit, 9_123_456), withTerm);
  assert.equal(sumCollectionComponents(estimatePortfolioCollectionByPolicy(credit, 1)), 1);
  assert.equal(sumCollectionComponents(estimatePortfolioCollectionByPolicy({ ...credit, planCapitalVigente: {} }, 105)), 0);
  assert.equal(sumCollectionComponents(estimatePortfolioCollectionByPolicy({ ...credit, frecuenciaPago: null }, 105)), 0);
});

test("estima solo el remanente después de los conceptos documentados y del capital extraordinario", () => {
  const date = new Date("2026-12-01T17:00:00Z");
  const credit = {
    id: 2, totalPaid: 150.19, settled: false,
    credit: { montoCredito: 700, valorCuota: 299, plazoMeses: 2,
      frecuenciaPago: "QUINCENAL", saldoBaseFinanciado: 450, valorEquipoTotal: 450, cuotaInicial: 0, valorFianza: 0, valorInteres: 0 },
    plannedInstallments: [{ numero: 1, valorProgramado: 100 }, { numero: 2, valorProgramado: 299 }],
    payments: [{ id: 7, valor: 130.19, fechaAbono: date }, { id: 8, valor: 20, fechaAbono: date }],
  };
  const evidence = new Map([[2, {
    principalPayments: [{ abonoId: 8, capital: 20 }],
    schedule: [{ numero: 1, abonoCapital: 65, interes: 16, fianza: 17, seguro: 2, cuotaCobro: 100 }],
  }]]);
  const before = structuredClone(credit);
  const result = calculatePortfolioCollections([credit], evidence);
  assert.equal(result.total, 150.19);
  assert.equal(result.policyEstimated, 30.19);
  assert.equal(result.unclassified, 0);
  assert.equal(Object.values(result.components).reduce((sum, amount) => sum + Math.round(amount * 100), 0), 15_019);
  assert.deepEqual(Object.fromEntries(Object.entries(result.components).map(([key, amount]) =>
    [key, Math.round((amount - result.estimated[key]) * 100) / 100])),
  { capital: 85, interest: 16, surety: 17, insurance: 2, other: 0 });
  assert.deepEqual(credit, before);
});
