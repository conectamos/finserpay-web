import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_FIANZA_CREDITS, fianzaBlock, fianzaDeviceReview, fianzaIndicators, fianzaMoraProjection, parseFianzaAmount, parseFianzaSelection, quoteFianza,
  fianzaReviewReport, fianzaFundReview, simulateFianza, simulateFianzaRecovery, startFianzaScenario,
} from "../lib/fianzas-simulation.ts";

const at = "2026-12-01T12:00:00.000Z";
const reason = "Revisión de saldos del lote";
let sequence = 0;
function operation(state) {
  return { actorId: 9, at, operationId: "prueba-operacion-" + ++sequence,
    expectedVersion: state.history.length, asOf: state.asOf, verifiedAt: at };
}
const ids = Array.from({ length: 10 }, (_, i) => i + 1);
function credit(id) {
  return {
    id, clientKey: Math.ceil(id / 2), number: "TEST-" + id, daysOverdue: 34, overdue: 20_000_000,
    balance: 369_500_001, reportedCapital: 200_000_000,
    components: { capital: 200_000_000, interest: 12_000_001, surety: 150_000_000, insurance: 7_000_000, other: 500_000 },
    openWarranty: false, source: "Documentado", reasons: [],
  };
}
function cut() {
  return {
    fundReview: { paymentHold: 0, allyHold: 0, paymentCredits: 0, allyCredits: 0 },
    asOf: at, realCollections: 105_000_000_000, paidCapital: 48_000_000_000, estimatedPaidCapital: 2_000_000_000,
    documentedSurety: 39_123_456_789, estimatedSurety: 8_000_000_000, unclassifiedCollections: 1_000_000,
    credits: [...ids.map(credit), {
      ...credit(11), balance: 30_000_000_000, reportedCapital: 22_123_456_789, components: null, reasons: ["Pendiente de revisión"],
    }],
  };
}

test("10 créditos por 20 millones cubren el 100 % del capital con la fianza contractual del 75 %", () => {
  const snapshot = cut();
  const before = structuredClone(snapshot);
  const initial = startFianzaScenario(snapshot);
  assert.equal(initial.ordinaryCapital, 24_123_456_789);
  assert.equal(fianzaIndicators(snapshot, initial).projectedCapital, 50_000_000_000);
  const quote = quoteFianza(snapshot, initial, ids);
  assert.equal(quote.credits.length, 10);
  assert.deepEqual(quote.total, {
    capital: 2_000_000_000, interest: 120_000_010, surety: 1_500_000_000, insurance: 70_000_000, other: 5_000_000,
  });
  assert.equal(quote.forgiven, 1_695_000_010);
  const covered = simulateFianza(snapshot, initial, ids, reason, operation(initial));
  assert.equal(covered.fund, 37_123_456_789);
  assert.equal(covered.ordinaryCapital, 22_123_456_789);
  assert.equal(covered.ordinaryBalance, 30_000_000_000);
  assert.equal(covered.waived, quote.forgiven);
  assert.equal(covered.history[0].reason, reason);
  assert.deepEqual(covered.history[0].ids, ids);
  const totals = fianzaIndicators(snapshot, covered);
  assert.equal(totals.projectedCapital, 52_000_000_000);
  assert.equal(totals.pending, 2_000_000_000);
  assert.equal(totals.clients, 5);
  assert.equal(totals.projectedCollections, snapshot.realCollections);
  assert.equal(totals.estimatedProfitChange, 0);
  assert.equal(totals.historicalSurety, snapshot.documentedSurety + snapshot.estimatedSurety);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(initial, startFianzaScenario(snapshot));
});

test("los reintegros parciales y el último centavo solo reponen el fondo y aumentan el recaudo", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  const covered = simulateFianza(snapshot, initial, [1, 2], reason, operation(initial));
  const partial = simulateFianzaRecovery(snapshot, covered, 1, 199_999_999, operation(covered));
  assert.equal(covered.pending.get(1), 200_000_000);
  assert.equal(partial.pending.get(1), 1);
  assert.equal(partial.fund, covered.fund + 199_999_999);
  for (const payment of [0, -1, 2, 1.5, Infinity, NaN]) {
    assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, payment, operation(partial)));
  }
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 3, 1, operation(partial)));
  const oneLeft = simulateFianzaRecovery(snapshot, partial, 1, 1, operation(partial));
  assert.equal(oneLeft.pending.get(1), 0);
  assert.equal(fianzaIndicators(snapshot, oneLeft).clients, 1);
  assert.throws(() => simulateFianzaRecovery(snapshot, oneLeft, 1, 1, operation(oneLeft)));
  const recovered = simulateFianzaRecovery(snapshot, oneLeft, 2, 200_000_000, operation(oneLeft));
  const final = fianzaIndicators(snapshot, recovered);
  assert.equal(final.pending, 0);
  assert.equal(final.clients, 0);
  assert.equal(recovered.fund, initial.fund);
  assert.equal(final.projectedCollections, snapshot.realCollections + 400_000_000);
  assert.equal(final.estimatedProfitChange, 400_000_000);
  assert.equal(final.projectedCapital, fianzaIndicators(snapshot, covered).projectedCapital);
  assert.equal(recovered.ordinaryCapital, covered.ordinaryCapital);
  assert.equal(recovered.history.length, 4);
  for (const state of [covered, partial, oneLeft, recovered]) {
    assert.throws(() => simulateFianza(snapshot, state, [3, 1], reason, operation(state)), /ya tiene cobertura/);
    assert.equal(state.pending.has(3), false);
  }
  assert.throws(() => fianzaIndicators(snapshot, { ...partial, fund: partial.fund + 1 }));
});

test("la cobertura reclasifica únicamente la mora central y mantiene el indicador de clientes en mora de los aliados", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  // Simulate an already authorized ally scope with two clients, one with two credits.
  const scope = snapshot.credits.filter(c => [1, 2, 3].includes(c.id));
  const project = state => fianzaMoraProjection(scope, state.pending);
  assert.equal(project(initial).operationalClients, 2);
  const covered = simulateFianza(snapshot, initial, [1, 3], reason, operation(initial));
  const projection = project(covered);
  assert.deepEqual(projection.central.ordinary.map(c => c.id), [2]);
  assert.deepEqual(projection.central.pending.map(c => c.id), [1, 3]);
  assert.equal(projection.ordinaryClients, 1);
  assert.equal(projection.coveredClients, 2);
  assert.equal(projection.operationalClients, 2);
  const partial = simulateFianzaRecovery(snapshot, covered, 1, 199_999_999, operation(covered));
  assert.equal(project(partial).operationalClients, 2);
  const oneClosed = simulateFianzaRecovery(snapshot, partial, 1, 1, operation(partial));
  assert.deepEqual(project(oneClosed).central.recovered.map(c => c.id), [1]);
  assert.equal(project(oneClosed).operationalClients, 2);
  assert.equal(fianzaMoraProjection(scope.filter(c => c.id === 1), oneClosed.pending).operationalClients, 0);
  assert.equal(fianzaMoraProjection(scope.filter(c => c.id === 2), oneClosed.pending).operationalClients, 1);
  const bothClosed = simulateFianzaRecovery(snapshot, oneClosed, 3, 200_000_000, operation(oneClosed));
  assert.equal(project(bothClosed).coveredClients, 0);
  assert.equal(project(bothClosed).ordinaryClients, 1);
  assert.equal(project(bothClosed).operationalClients, 1);
  const last = simulateFianza(snapshot, bothClosed, [2], reason, operation(bothClosed));
  assert.equal(project(last).ordinaryClients, 0);
  assert.equal(project(last).operationalClients, 1);
  const final = simulateFianzaRecovery(snapshot, last, 2, 200_000_000, operation(last));
  assert.equal(project(final).operationalClients, 0);
});

test("el capital conciliado sustituye el prorrateo de cada lote una vez, incluso si el ajuste es negativo", () => {
  const snapshot = cut();
  snapshot.credits[0].reportedCapital -= 16_501_248;
  snapshot.credits[1].reportedCapital += 100;
  const initial = startFianzaScenario(snapshot);
  const quote = quoteFianza(snapshot, initial, [1]);
  assert.equal(quote.difference, 16_501_248);
  assert.equal(quote.comparableBefore - quote.ordinaryAfter, quote.total.capital);
  const next = simulateFianza(snapshot, initial, [1], reason, operation(initial));
  assert.equal(next.ordinaryCapital, quote.ordinaryAfter);
  const second = quoteFianza(snapshot, next, [2]);
  assert.equal(second.difference, -100);
  assert.equal(second.ordinaryAfter, quoteFianza(snapshot, initial, [1, 2]).ordinaryAfter);
});

test("un centavo de faltante bloquea todo el lote aunque existan recaudos estimados", () => {
  const snapshot = { ...cut(), documentedSurety: 399_999_999 };
  const initial = startFianzaScenario(snapshot);
  const quote = quoteFianza(snapshot, initial, [1, 2]);
  assert.equal(quote.fundAfter, null);
  assert.equal(quote.shortfall, 1);
  assert.throws(() => simulateFianza(snapshot, initial, [1, 2], reason, operation(initial)), /no alcanza/);
  assert.deepEqual(initial, startFianzaScenario(snapshot));
  snapshot.documentedSurety++;
  const funded = simulateFianza(snapshot, startFianzaScenario(snapshot), [1, 2], reason, operation(startFianzaScenario(snapshot)));
  assert.equal(funded.fund, 0);
  assert.throws(() => simulateFianza(snapshot, funded, [3], reason, operation(funded)));
});

test("lotes vacíos, desconocidos, repetidos, con diferencias o sin motivo no alteran el escenario", () => {
  const snapshot = cut();
  const state = startFianzaScenario(snapshot);
  for (const list of [[], [1, 1], [1, 99], [1, 11], Array(MAX_FIANZA_CREDITS + 1).fill(1)]) {
    assert.throws(() => simulateFianza(snapshot, state, list, reason, operation(state)));
  }
  for (const invalid of ["", "  ", "x".repeat(301)]) {
    assert.throws(() => simulateFianza(snapshot, state, [1], invalid, operation(state)));
  }
  for (const change of [{ balance: credit(1).balance - 1 }, { daysOverdue: 0 }, { components: null },
    { overdue: 0 }, { reportedCapital: NaN }, { reasons: ["Falta de cruce"] }, { id: -1 }]) {
    const c = { ...credit(1), ...change };
    assert.ok(fianzaBlock(c));
    assert.throws(() => quoteFianza({ ...snapshot, credits: [c] }, state, [1]));
  }
  assert.deepEqual(state, startFianzaScenario(snapshot));
  assert.throws(() => startFianzaScenario({ ...snapshot, credits: [credit(1), credit(1)] }));
  assert.throws(() => startFianzaScenario({ ...snapshot, documentedSurety: -1 }));
});

test("solo admite IDs íntegros y válidos y pagos exactos en formato colombiano", () => {
  assert.deepEqual(parseFianzaSelection(), { ids: [], error: null });
  assert.deepEqual(parseFianzaSelection("1,2,2147483647").ids, [1, 2, 2147483647]);
  for (const query of ["", "01", "1,2,1", "0", "1,", "-1", "2.5", "2147483648", ["1", "2"], "1,2&saldo=9",
    Array.from({ length: 251 }, (_, i) => i + 1).join(",")]) {
    assert.ok(parseFianzaSelection(query).error);
    assert.deepEqual(parseFianzaSelection(query).ids, []);
  }
  for (const [value, cents] of [["1.234.567,89", 123456789], ["0,01", 1], ["128.5", 12850], ["125.000", 12500000]]) {
    assert.equal(parseFianzaAmount(value), cents);
  }
  for (const value of ["-1", "0", "0.001", "1,001", "1e2", "0.00", "1,2.3", "Infinity", "9".repeat(20)]) {
    assert.equal(parseFianzaAmount(value), null);
  }
});

test("se apartan los dos grupos de recaudos antes de verificar el lote y se conserva el histórico", () => {
  const snapshot = cut();
  const review = snapshot.fundReview = {
    paymentCredits: 1, paymentHold: 100_000_000, allyCredits: 2, allyHold: snapshot.documentedSurety - 300_000_000,
  };
  const state = startFianzaScenario(snapshot);
  assert.equal(state.fund, 200_000_000);
  assert.equal(fianzaFundReview(snapshot).held, snapshot.documentedSurety - state.fund);
  const next = simulateFianza(snapshot, state, [1], reason, operation(state));
  assert.equal(next.fund, 0);
  assert.equal(fianzaIndicators(snapshot, next).historicalSurety, 47_123_456_789);
  assert.throws(() => simulateFianza(snapshot, next, [2], reason, operation(next)), /no alcanza/);
  assert.equal(simulateFianzaRecovery(snapshot, next, 1, 1, operation(next)).fund, 1);
  for (const wrong of [null, {}, { ...review, paymentHold: -1 }, { ...review, allyHold: 0 },
    { ...review, allyCredits: 0 }, { ...review, paymentHold: 300_000_001 }]) {
    assert.throws(() => startFianzaScenario({ ...snapshot, fundReview: wrong }));
  }
});

test("la garantía abierta o sin comprobar detiene el lote entero sin borrar los demás motivos", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  snapshot.credits[1].reasons = ["Alerta de recaudo"];
  for (const openWarranty of [true, undefined]) {
    snapshot.credits[1].openWarranty = openWarranty;
    assert.match(fianzaBlock(snapshot.credits[1]), /garantía.*Alerta de recaudo/);
    assert.throws(() => simulateFianza(snapshot, initial, [1, 2], reason, operation(initial)), /revisión/);
    assert.equal(initial.history.length, 0);
  }
});

test("las operaciones repetidas son idempotentes y las confirmaciones desactualizadas fallan", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  const first = operation(initial);
  const covered = simulateFianza(snapshot, initial, [2, 1], reason, first);
  assert.equal(simulateFianza(snapshot, covered, [1, 2], reason, first), covered);
  assert.throws(() => simulateFianza(snapshot, covered, [3], reason, first), /identificador/);
  assert.throws(() => simulateFianza(snapshot, covered, [1, 2], "Otro motivo", first), /identificador/);
  assert.throws(() => simulateFianza(snapshot, covered, [3], reason, operation(initial)), /escenario cambió/);
  const paid = operation(covered);
  const partial = simulateFianzaRecovery(snapshot, covered, 1, 50_001, paid);
  assert.equal(simulateFianzaRecovery(snapshot, partial, 1, 50_001, paid), partial);
  assert.equal(simulateFianza(snapshot, partial, [2, 1], reason, first), partial);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, 50_002, paid), /identificador/);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 2, 50_001, paid), /identificador/);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, 50_001, { ...paid, actorId: 8 }), /identificador/);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, 50_001, operation(covered)), /escenario cambió/);
  assert.equal(partial.history.length, 2);
  for (const fields of [{ asOf: "2020-10-25" }, { actorId: 0 }, { operationId: "" }, { verifiedAt: "1998-01-01" }, { verifiedAt: null }]) {
    assert.throws(() => simulateFianza(snapshot, initial, [1], reason, { ...first, ...fields }));
  }
});

test("el informe reconstruye cada operación con importes previos y posteriores y detecta alteraciones", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  const covered = simulateFianza(snapshot, initial, [1, 2], reason, operation(initial));
  const state = simulateFianzaRecovery(snapshot, covered, 1, 200_000_000, operation(covered));
  const report = fianzaReviewReport(snapshot, state);
  assert.equal(report.mode, "SIMULACION");
  assert.equal(report.certifiedFund, null);
  assert.equal(report.realExecutionAllowed, false);
  assert.deepEqual(report.credits.map(c => c.state), ["RECUPERADO_FIANZA", "MORA_FIANZA"]);
  assert.deepEqual(report.delinquencyProjection, {
    centralOrdinaryClients: 5, centralMoraFianzaClients: 1, operationalDelinquentClientsInCut: 6,
  });
  assert.equal(report.history[0].actorId, 9);
  assert.equal(report.history[0].before.fund, initial.fund);
  assert.deepEqual(report.history[0].after, report.history[1].before);
  assert.equal(report.history[1].after.fund, state.fund);
  assert.equal(report.history[1].after.projectedCapital, report.history[0].after.projectedCapital);
  assert.equal(report.history[1].after.projectedCollections, snapshot.realCollections + 200_000_000);
  assert.equal(JSON.stringify(report).includes("TEST-11"), false);
  const broken = structuredClone(state);
  broken.history[0].after.ordinaryCapital += 1;
  assert.throws(() => fianzaReviewReport(snapshot, broken), /concilia/);
  assert.throws(() => fianzaReviewReport(snapshot, { ...state, covered: state.covered + 1 }));
});

test("los movimientos respetan la hora del corte, la verificación y la última operación sin impedir reintentos", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  const early = "2026-12-01T11:59:59Z";
  const later = "2026-12-01T12:01:00Z";
  for (const fields of [{ at: early }, { verifiedAt: later }, { at: "2027-02-30T12:00:00Z" },
    { at: "2026-12-01T18:00:00" }, { verifiedAt: early }]) {
    assert.throws(() => simulateFianza(snapshot, initial, [1], reason, { ...operation(initial), ...fields }));
  }
  const op = operation(initial);
  const covered = simulateFianza(snapshot, initial, [1], reason, op);
  const partial = simulateFianzaRecovery(snapshot, covered, 1, 1, { ...operation(covered), at: later });
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, 1, operation(partial)), /anterior/);
  assert.equal(simulateFianza(snapshot, partial, [1], reason, op), partial);
  const invalid = structuredClone(partial);
  invalid.history[1].at = early;
  assert.throws(() => fianzaReviewReport(snapshot, invalid));
});

test("un código de recibo es único en el escenario incluso entre créditos y otra clave de operación", () => {
  const snapshot = cut();
  const initial = startFianzaScenario(snapshot);
  const covered = simulateFianza(snapshot, initial, [1, 2], reason, operation(initial));
  const op = { ...operation(covered), verifiedAt: null };
  const partial = simulateFianzaRecovery(snapshot, covered, 1, 1, op, " ens-01 ");
  assert.equal(simulateFianzaRecovery(snapshot, partial, 1, 1, op, "ENS-01"), partial);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 1, 1, op, "ENS-02"), /identificador/);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 2, 1, operation(partial), "ens-01"), /recibo/);
  assert.throws(() => simulateFianzaRecovery(snapshot, partial, 2, 1, operation(partial), "https://example.test"), /recibo/);
  assert.equal(fianzaReviewReport(snapshot, partial).history[1].receipt, "ENS-01");
});

test("el cierre limita la liberación a una revisión y preserva las restricciones independientes", () => {
  const row = { deviceLocked: true, theftLocked: false };
  assert.equal(fianzaDeviceReview(row, 1).action, "CONSERVAR_RESTRICCIONES");
  assert.equal(fianzaDeviceReview(row, 0).action, "REVISAR_LIBERACION");
  for (const flags of [undefined, { deviceLocked: true }, { ...row, deviceLocked: false }]) {
    assert.equal(fianzaDeviceReview(flags, 0).action, "VERIFICAR_DISPOSITIVO");
  }
  for (const pending of [undefined, 1, 0]) {
    for (const theftLocked of [true, false]) {
      const review = fianzaDeviceReview({ ...row, theftLocked }, pending);
      if (theftLocked) assert.equal(review.action, "CONSERVAR_BLOQUEO_ROBO");
      assert.equal(review.releaseAuthorized, false);
    }
  }
});
