import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../", import.meta.url)) },
});
const { resolveRevisedPortfolioCollections } = await jiti.import("../lib/portfolio-revised-collections.ts");
const { historicalSnapshot, validateHistoricalSource } = await jiti.import("../lib/credit-historical-reconciliation.ts");

const payment = (id, valor, date) => ({ id, valor, fechaAbono: new Date(date + "T12:00:00Z") });
const baselinePayments = [payment(1, 100, "2026-01-02"), payment(2, 50, "2026-01-03")];
const baseline = {
  version: "CAPITAL_REDUCCION_PLAZO_V1",
  revision: 1,
  totalAbonadoAlCorte: 150,
  abonosAlCorte: [{ id: 1, valor: 100 }, { id: 2, valor: 50 }],
  saldoCapitalAlCorte: 180,
  numeroCuotasOriginal: 2,
  parametros: {
    capitalPendiente: 180, tasaPeriodo: 0.01, cuotaCredito: 195, fianzaCuota: 3, seguroCuota: 2,
    numeroProximaCuota: 2, fuente: "Conciliación documental sintética",
  },
  cuotas: [
    { numero: 1, fechaVencimiento: "2026-01-02", valorProgramado: 100, valorAbonadoAlCorte: 100,
      eliminada: false, capital: 60, interes: 25, fianza: 10, seguro: 5, saldoCapital: 180 },
    { numero: 2, fechaVencimiento: "2026-01-17", valorProgramado: 200, valorAbonadoAlCorte: 0,
      eliminada: false, capital: 180, interes: 15, fianza: 3, seguro: 2, saldoCapital: 0 },
  ],
};

function resolve(overrides) {
  return resolveRevisedPortfolioCollections({
    snapshot: baseline, payments: baselinePayments, collectedCents: 15000,
    directCapitalByPayment: new Map([[2, 5000]]), ...overrides,
  }).confirmed;
}

test("el plan revisado conserva componentes y aplica el abono parcial sin volver a distribuir el capital extraordinario", () => {
  const components = resolve({
    payments: [...baselinePayments, payment(3, 40, "2026-01-17")], collectedCents: 19000,
  });
  assert.deepEqual(components, { capital: 13000, interest: 4000, surety: 1300, insurance: 700, other: 0 });
});

test("una liquidación de capital posterior al corte y el exceso sobre la cuota no vuelven a entrar al cronograma", () => {
  const components = resolve({
    payments: [...baselinePayments, payment(3, 40, "2026-01-15"), payment(4, 210, "2026-01-16")],
    collectedCents: 40000, directCapitalByPayment: new Map([[2, 5000], [3, 4000]]),
  });
  assert.deepEqual(components, { capital: 33000, interest: 4000, surety: 1300, insurance: 700, other: 0 });
  assert.equal(40000 - Object.values(components).reduce((total, amount) => total + amount, 0), 1000);
});

test("un abono del corte revertido o cambiado conserva solo el capital demostrado", () => {
  const components = resolve({
    payments: [payment(1, 90, "2026-01-02"), baselinePayments[1]], collectedCents: 14000,
  });
  assert.deepEqual(components, { capital: 5000, interest: 0, surety: 0, insurance: 0, other: 0 });
});

test("un abono histórico que pagó una cuota sin datos financieros queda pendiente", () => {
  const revised = structuredClone(baseline);
  const { numero, fechaVencimiento, valorProgramado, valorAbonadoAlCorte, eliminada } = revised.cuotas[0];
  revised.cuotas[0] = { numero, fechaVencimiento, valorProgramado, valorAbonadoAlCorte, eliminada };
  assert.deepEqual(resolve({ snapshot: revised }), { capital: 5000, interest: 0, surety: 0, insurance: 0, other: 0 });
});

test("los recibos ARES documentados separan mora y otros cargos sin duplicar el corte", () => {
  const audit = {
    abonoId: 1, sourceReceipt: "REC-1", snapshotAfter: baseline,
    allocations: { receipts: [
      { document: "REC-1", date: "2026-01-02", received: 100, ordinaryInstallment: 100,
        extraordinaryPrincipal: 0, additionalInterest: 0, lateFee: 0, otherCharges: 0,
        sourceType: "CUOTA", sourceComponents: { capital: 55, interes: 20, mora: 0, otros: 20, seguro: 5 } },
      { document: "REC-2", date: "2026-01-03", received: 50, ordinaryInstallment: 0,
        extraordinaryPrincipal: 40, additionalInterest: 5, lateFee: 3, otherCharges: 2,
        sourceType: "MIXTO", sourceComponents: { capital: 40, interes: 5, mora: 3, otros: 2, seguro: 0 } },
    ] },
  };
  const payments = [...baselinePayments, payment(3, 20, "2026-01-17")];
  assert.deepEqual(resolve({ payments, collectedCents: 17000, audits: [audit], directCapitalByPayment: new Map() }),
    { capital: 9500, interest: 4000, surety: 300, insurance: 700, other: 2500 });
  const ambiguous = structuredClone(audit);
  ambiguous.allocations.receipts[0].date = "2026-01-01";
  assert.deepEqual(resolve({ payments, collectedCents: 17000, audits: [ambiguous], directCapitalByPayment: new Map() }),
    { capital: 0, interest: 1500, surety: 300, insurance: 200, other: 0 });
});

test("la conciliación histórica usa los conceptos del recibo y la asignación incremental del plan", () => {
  const source = validateHistoricalSource({
    documento: "100001", folioFinser: "SINTETICO-1", fuente: "Recibo histórico de prueba",
    capitalInicial: 100, tasaPeriodo: 0.01, capitalExtraordinario: 20, numeroUltimaCuotaPagada: 1,
    saldoCapitalTrasUltimoAbono: 40,
    cuotas: [
      { numero: 1, fechaVencimiento: "2026-01-02", capital: 40, interes: 10, otros: 10, seguro: 2, totalCuota: 62, saldoCapital: 60 },
      { numero: 2, fechaVencimiento: "2026-01-17", capital: 40, interes: 5, otros: 3, seguro: 1, totalCuota: 49, saldoCapital: 0 },
    ],
    abonos: [
      { fecha: "2026-01-02", total: 62, capital: 40, interes: 10, mora: 0, otros: 10, seguro: 2, saldoCapital: 60, documento: "H-1" },
      { fecha: "2026-01-03", total: 22, capital: 20, interes: 0, mora: 0, otros: 2, seguro: 0, saldoCapital: 40, documento: "H-2" },
    ],
  });
  const payments = [payment(1, 62, "2026-01-02"), payment(2, 22, "2026-01-03"), payment(3, 9, "2026-01-17")];
  const snapshot = historicalSnapshot(source, [{ id: 1, valor: 62 }, { id: 2, valor: 22 }]);
  const revision = { source, paymentIds: [1, 2], snapshotAfter: snapshot };
  const opts = { snapshot, payments, collectedCents: 9300, historicalRevisions: [revision], directCapitalByPayment: new Map() };
  assert.deepEqual(resolve(opts), { capital: 6000, interest: 1500, surety: 0, insurance: 300, other: 1500 });
  assert.deepEqual(resolve({ ...opts, historicalRevisions: [{ ...revision, paymentIds: [2, 1] }] }),
    { capital: 0, interest: 500, surety: 0, insurance: 100, other: 0 });
});
