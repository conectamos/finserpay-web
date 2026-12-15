import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(import.meta.dirname, "..") } });
const { resolveOrdinaryPortfolioCollections } = await jiti.import("../lib/portfolio-ordinary-collections.ts");

const empty = { capital: 0, interest: 0, surety: 0, insurance: 0, other: 0 };
const sum = parts => Object.values(parts).reduce((total, value) => total + value, 0);

const ordinary = {
  credit: {
    montoCredito: 300, valorCuota: 100, plazoMeses: 3, saldoBaseFinanciado: 206,
    valorEquipoTotal: 206, cuotaInicial: 0, valorFianza: 34, valorInteres: 54,
    amortizacion: { calculoVersion: "ARES_FRANCES_V2" },
  },
  plannedInstallments: [1, 2, 3].map(numero => ({ numero, valorProgramado: 100 })),
  amortizationRows: [
    { numero: 1, abonoCapital: "60.000000", interes: "30.000000", fianza: "12.000000", seguro: "2.000000", cuotaCobro: "100.00" },
    { numero: 2, abonoCapital: 70, interes: 18, fianza: 12, seguro: 2, cuotaCobro: 100 },
    { numero: 3, abonoCapital: 76, interes: 12, fianza: 10, seguro: 2, cuotaCobro: 100 },
  ],
};

test("cuotas ordinarias completas siguen el plan comercial y la cuota parcial queda estimada", () => {
  const result = resolveOrdinaryPortfolioCollections({ ...ordinary, collectedCents: 12_500 });
  assert.deepEqual(result.confirmed, { capital: 6_000, interest: 2_600, surety: 1_200, insurance: 200, other: 0 });
  assert.deepEqual(result.estimated, { capital: 1_750, interest: 400, surety: 300, insurance: 50, other: 0 });
  assert.equal(sum(result.confirmed) + sum(result.estimated), 12_500);
});

test("el exceso queda disponible para conciliar aun si existe una tabla completa", () => {
  const result = resolveOrdinaryPortfolioCollections({ ...ordinary, collectedCents: 30_001 });
  assert.deepEqual(result.confirmed, { capital: 20_600, interest: 5_400, surety: 3_400, insurance: 600, other: 0 });
  assert.deepEqual(result.estimated, empty);
  assert.equal(30_001 - sum(result.confirmed), 1);
});

test("una fila incompatible conserva las cuotas completas previas y deja pendiente el resto", () => {
  const [first, second, third] = ordinary.amortizationRows;
  const result = resolveOrdinaryPortfolioCollections({
    ...ordinary,
    amortizationRows: [first, { ...second, abonoCapital: 99 }, third],
    collectedCents: 25_000,
  });
  assert.deepEqual(result.confirmed, { capital: 6_000, interest: 2_600, surety: 1_200, insurance: 200, other: 0 });
  assert.deepEqual(result.estimated, empty);
  assert.equal(25_000 - sum(result.confirmed), 15_000);
});

test("el redondeo comercial no permite incorporar intereses mayores que los documentados", () => {
  const [first, second, third] = ordinary.amortizationRows;
  const result = resolveOrdinaryPortfolioCollections({
    ...ordinary,
    amortizationRows: [{ ...first, interes: 20 }, second, third],
    collectedCents: 10_000,
  });
  assert.deepEqual(result, { confirmed: empty, estimated: empty });
});

test("sin cuotas documentadas el contrato conciliado solo sirve como base para estimar", () => {
  const credit = Object.freeze({
    montoCredito: 400, valorCuota: 100, plazoMeses: 4, saldoBaseFinanciado: 200,
    valorEquipoTotal: 250, cuotaInicial: 50, valorFianza: 150, valorInteres: 45, settled: true,
    contratoSnapshot: { financiero: { saldoBaseFinanciado: 200, valorFianza: 150, valorInteres: 45,
      valorSeguro: 5, montoCredito: 400, valorCuota: 100, numeroCuotas: 4 } },
  });
  const result = resolveOrdinaryPortfolioCollections({ credit, plannedInstallments: [], collectedCents: 20_000 });
  assert.deepEqual(result.confirmed, empty);
  assert.deepEqual(result.estimated, { capital: 10_000, interest: 2_250, surety: 7_500, insurance: 250, other: 0 });
  const incompatible = resolveOrdinaryPortfolioCollections({ credit: { ...credit, valorFianza: 124 }, plannedInstallments: [], collectedCents: 20_000 });
  assert.deepEqual(incompatible, { confirmed: empty, estimated: empty });
});

test("créditos legados sin desglose usan la política informativa solo dentro de los importes registrados", () => {
  const credit = {
    saldoBaseFinanciado: 2_842_400, valorEquipoTotal: 2_842_400, cuotaInicial: 0,
    montoCredito: 5_824_800, valorCuota: 121_350, plazoMeses: 48, frecuenciaPago: "QUINCENAL",
    valorFianza: 0, valorInteres: 0,
  };
  const collectedCents = 60_675_001;
  const result = resolveOrdinaryPortfolioCollections({ credit, plannedInstallments: [], collectedCents });
  assert.deepEqual(result.confirmed, empty);
  assert.equal(sum(result.estimated), collectedCents);
  assert(result.estimated.capital > 0);
  assert(result.estimated.interest > 0);
  assert(result.estimated.surety > 0);
  assert(result.estimated.insurance > 0);
  const missing = resolveOrdinaryPortfolioCollections({ credit: { ...credit, plazoMeses: null }, plannedInstallments: [], collectedCents });
  assert.deepEqual(missing, { confirmed: empty, estimated: empty });
});
