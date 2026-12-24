import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { makeNativeCapitalFixture } from "./fixtures/credit-principal-payment-native.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(import.meta.dirname, "..") } });
const { reconcileFianzaSnapshot } = await jiti.import("../lib/fianzas-reconciliation.ts");
const { fianzaBlock, startFianzaScenario } = await jiti.import("../lib/fianzas-simulation.ts");
const { summarizeFianzaHistorical } = await jiti.import("../lib/fianzas-historical.ts");
const asOf = new Date("2031-06-01T20:00:00Z");

function native(options = {}) {
  const { credit, abonos } = makeNativeCapitalFixture({ paidInstallments: 1, signed: true, ...options });
  return {
    ...credit, estado: "MORA_BLOQUEADO", number: "TEST-23", clientKey: 1,
    valorEquipoTotal: 2600000, cuotaInicial: 780000, valorFianza: 0, valorInteres: 0,
    fechaPrimerPago: new Date("2030-10-02T00:00:00Z"), fechaProximoPago: null,
    imported: false, revised: false, testOrDuplicate: false, protected: false, paymentPending: false,
    missingDocument: false, sealMatchesCredit: true, openWarranty: false, signed: true, deviceLocked: true, theftLocked: false,
    abonos: abonos.map(p => ({ ...p, creditoId: credit.id, fechaAbono: new Date("2030-10-02T14:00:00Z"),
      reconciled: true, allyPending: false })),
  };
}

function cut(credit, date = asOf) {
  const evidence = new Map([[credit.id, { schedule: credit.amortizacion?.cuotas }]]);
  return reconcileFianzaSnapshot(date, [credit], evidence);
}

const noHolds = { paymentHold: 0, allyHold: 0, paymentCredits: 0, allyCredits: 0 };

test("el corte reconoce la mora en Colombia y usa el saldo inicial de la cuota sin revivir el descuento comercial", () => {
  const credit = native();
  const before = structuredClone(credit);
  const snapshot = cut(credit);
  const [row] = snapshot.credits;
  assert.deepEqual(row.reasons, []);
  assert.equal(row.openWarranty, false);
  assert.deepEqual(snapshot.fundReview, noHolds);
  assert.equal(snapshot.realCollections, 9_085_000);
  assert.equal(snapshot.paidCapital, 3_666_064);
  assert.equal(snapshot.documentedSurety, 3_412_500);
  assert.equal(snapshot.estimatedPaidCapital + snapshot.estimatedSurety + snapshot.unclassifiedCollections, 0);
  assert.equal(row.reportedCapital, 177_450_000);
  assert.equal(row.daysOverdue, 227);
  assert.equal(row.overdue, 136_275_000);
  assert.deepEqual(row.components, {
    capital: 178_333_936, interest: 40_764_164, surety: 133_087_500, insurance: 2_129_400, other: 0,
  });
  assert.equal(row.components.capital + snapshot.paidCapital, credit.saldoBaseFinanciado * 100);
  assert.equal(Object.values(row.components).reduce((a, b) => a + b), row.balance);
  assert.equal(row.balance + snapshot.realCollections, credit.montoCredito * 100);
  assert.deepEqual(credit, before);
  assert.doesNotMatch(JSON.stringify(snapshot), /abonos|documento|contratoSnapshot|selloFinanciero|checksum|clienteNombre/i);
  assert.equal(row.clientKey, 1);
  const unpaid = native({ paidInstallments: 0 });
  assert.equal(cut(unpaid, new Date("2030-10-03T04:59:59Z")).credits.length, 0);
  const [firstDay] = cut(unpaid, new Date("2030-10-03T05:00:00Z")).credits;
  assert.equal(firstDay.daysOverdue, 1);
  assert.equal(firstDay.components.capital, 182_000_000);
});

test("el corte distingue el bloqueo por robo del de mora sin alterar las retenciones del fondo", () => {
  const credit = native();
  const initial = cut(credit);
  const theft = cut({ ...credit, deviceLocked: false, theftLocked: true });
  const [row] = theft.historical.rows;
  assert.equal(row.deviceLocked, false);
  assert.equal(row.theftLocked, true);
  assert.equal(initial.historical.rows[0].theftLocked, false);
  assert.equal(summarizeFianzaHistorical(theft).base, summarizeFianzaHistorical(initial).base);
});

test("la garantía de equipo es una alerta independiente del desglose y de la fianza histórica", () => {
  const credit = native();
  const closed = cut(credit);
  const opened = cut({ ...credit, openWarranty: true });
  assert.deepEqual(opened.credits[0], { ...closed.credits[0], openWarranty: true });
  assert.deepEqual(opened.fundReview, noHolds);
  assert.equal(opened.documentedSurety, closed.documentedSurety);
  assert.equal(fianzaBlock(closed.credits[0]), null);
  assert.match(fianzaBlock(opened.credits[0]), /garantía/);
  assert.equal(startFianzaScenario(opened).fund, closed.documentedSurety);
});

test("la fianza documentada se retiene una única vez por crédito y la revisión del pago tiene prioridad", () => {
  const credit = native({ paidInstallments: 2 });
  const first = { ...credit.abonos[0], valor: credit.abonos[0].valor / 2, allyPending: true };
  credit.abonos = [first, { ...first, id: first.id + 1 }];
  const ally = cut(credit);
  assert.equal(ally.documentedSurety, 6_825_000);
  assert.deepEqual(ally.fundReview, { ...noHolds, allyHold: 6_825_000, allyCredits: 1 });
  credit.abonos[1].reconciled = false;
  const both = cut(credit);
  assert.deepEqual(both.fundReview, { ...noHolds, paymentHold: 6_825_000, paymentCredits: 1 });
  assert.equal(both.realCollections, ally.realCollections);
  assert.equal(both.documentedSurety, ally.documentedSurety);
  assert.equal(startFianzaScenario(both).fund, 0);
  assert.match(both.credits[0].reasons.join(" "), /aliado/);
  assert.match(both.credits[0].reasons.join(" "), /caja/);
  assert.deepEqual(cut({ ...credit, abonos: credit.abonos.toReversed() }).fundReview, both.fundReview);
});

test("los cruces se calculan sobre el fondo completo incluso sin créditos en mora", () => {
  const date = new Date("2030-10-03T16:00:00Z");
  const credits = Array.from({ length: 4 }, (_, i) => {
    const c = native();
    c.id += i;
    c.amortizacion.creditoId = c.id;
    c.abonos[0].creditoId = c.id;
    c.abonos[0].id += i;
    return c;
  });
  credits[0].pazYSalvoEmitidoAt = date;
  credits[0].abonos[0].allyPending = true;
  credits[1].paymentPending = true;
  credits[2].estado = "ANULADO";
  credits[2].testOrDuplicate = true;
  const evidence = new Map(credits.map(c => [c.id, { schedule: c.amortizacion.cuotas }]));
  const snapshot = reconcileFianzaSnapshot(date, credits, evidence);
  assert.deepEqual(snapshot.credits, []);
  assert.equal(snapshot.documentedSurety, 3 * 3_412_500);
  assert.deepEqual(snapshot.fundReview, {
    paymentHold: 3_412_500, paymentCredits: 1, allyHold: 3_412_500, allyCredits: 1,
  });
  assert.equal(startFianzaScenario(snapshot).fund, 3_412_500);
  assert.deepEqual(reconcileFianzaSnapshot(date, credits.toReversed(), evidence), snapshot);
});

test("la retención por pago cubre origen, fecha, revisión digital y duplicados, excluyendo estimaciones", () => {
  for (const change of [
    c => { c.paymentPending = true; },
    c => { c.testOrDuplicate = true; },
    c => { c.abonos[0].reconciled = false; },
    c => { c.abonos[0].fechaAbono = new Date("2032-01-01"); },
    c => { c.abonos[0].fechaAbono = new Date(NaN); },
    c => { c.abonos[0].valor += 0.001; },
    c => { c.abonos[0].creditoId++; },
  ]) {
    const credit = native({ partial: 1000 });
    change(credit);
    const snapshot = cut(credit);
    assert.ok(snapshot.estimatedSurety > 0);
    assert.deepEqual(snapshot.fundReview, { ...noHolds, paymentHold: 3_412_500, paymentCredits: 1 });
    assert.equal(startFianzaScenario(snapshot).fund, 0);
    assert.deepEqual(cut({ ...credit, amortizacion: null }).fundReview, noHolds);
  }
  assert.deepEqual(cut({ ...native({ paidInstallments: 0 }), paymentPending: true }).fundReview, noHolds);
});

test("una diferencia real de un centavo entre capital abonado y saldo inicial bloquea la simulación", () => {
  const credit = native({ paidInstallments: 5 });
  const snapshot = cut(credit);
  const pending = Math.round(Number(credit.amortizacion.cuotas[5].saldoInicial) * 100);
  assert.equal(Math.abs(credit.saldoBaseFinanciado * 100 - pending - snapshot.paidCapital), 1);
  assert.equal(snapshot.credits[0].components, null);
  assert.match(snapshot.credits[0].reasons.join(" "), /centavo/);
  const delta = snapshot.historical.rows[0].rounding;
  assert.equal(Math.abs(delta.capital), 1);
  assert.equal(delta.explained, true);
  assert.ok(fianzaBlock(snapshot.credits[0]));
  credit.amortizacion.totalFianza = Number(credit.amortizacion.totalFianza) + 0.01;
  const inconsistency = cut(credit).historical.rows[0].rounding;
  assert.equal(inconsistency.surety, -1);
  assert.equal(inconsistency.explained, false);
});

test("las cuotas parciales o sin evidencia se separan del recaudo documentado y quedan bloqueadas", () => {
  const credit = native({ partial: 1000 });
  const mixed = cut(credit);
  assert.equal(mixed.historical.rows[0].estimate, "partial");
  assert.equal(mixed.realCollections, 9_185_000);
  assert.equal(mixed.paidCapital, 3_666_064);
  assert.equal(mixed.documentedSurety, 3_412_500);
  assert.ok(mixed.estimatedPaidCapital > 0 && mixed.estimatedSurety > 0);
  assert.equal(mixed.credits[0].components, null);
  assert.match(mixed.credits[0].reasons.join(" "), /estimada/);
  const absent = cut({ ...credit, amortizacion: null });
  assert.equal(absent.historical.rows[0].estimate, "noSchedule");
  assert.equal(absent.paidCapital + absent.documentedSurety, 0);
  assert.ok(absent.estimatedPaidCapital > 0 && absent.estimatedSurety > 0);
  assert.match(absent.credits[0].reasons.join(" "), /amortización/);
});

test("una firma faltante retiene únicamente la fianza documentada libre y conserva la evidencia mínima", () => {
  const c = native({ partial: 1000 });
  c.abonos[0].observacion = "DATO-PRIVADO";
  const original = cut(c);
  const unsigned = cut({ ...c, signed: false });
  assert.match(fianzaBlock(unsigned.credits[0]), /documento final firmado/);
  assert.equal(unsigned.estimatedSurety, original.estimatedSurety);
  assert.deepEqual(unsigned.fundReview, noHolds);
  const summary = summarizeFianzaHistorical(unsigned);
  assert.equal(summary.supportCredits, 1);
  assert.equal(summary.supportHold, original.documentedSurety);
  assert.equal(summary.base, 0);
  assert.equal(startFianzaScenario(unsigned).fund, 0);
  const [row] = unsigned.historical.rows;
  assert.equal(row.deviceLocked, true);
  assert.equal(row.hold, "support");
  assert.deepEqual(row.payments, [{ id: 101, amount: 9_185_000, day: "2030-10-02", allyPending: false, reconciled: true }]);
  assert.doesNotMatch(JSON.stringify(row), /DATO-PRIVADO|documento|contrato|cliente|observacion|TEST-/i);
  const both = cut({ ...c, signed: false, paymentPending: true });
  assert.equal(both.historical.rows[0].hold, "payment");
  assert.equal(summarizeFianzaHistorical(both).supportHold, 0);
});

test("la fecha de cambio de liquidaciones es medianoche de Bogotá e incluye el primer segundo", () => {
  const c = { ...native(), signed: false };
  const first = { ...c.abonos[0], valor: c.abonos[0].valor / 2, allyPending: true };
  c.abonos = [
    { ...first, fechaAbono: new Date("2026-09-01T04:59:59.999Z") },
    { ...first, id: first.id + 1, fechaAbono: new Date("2026-09-01T05:00:00Z") },
  ];
  const snapshot = cut(c);
  const [row] = snapshot.historical.rows;
  assert.equal(row.hold, "ally");
  assert.equal(row.countBefore, 1);
  assert.equal(row.countAfter, 1);
  assert.equal(row.allyBefore, 4_542_500);
  assert.equal(row.allyAfter, 4_542_500);
  assert.equal(summarizeFianzaHistorical(snapshot).supportHold, 0);
  assert.equal(snapshot.fundReview.allyHold, 3_412_500);
});

test("las inconsistencias documentales y operativas nunca habilitan un crédito para la selección", () => {
  for (const [change, expected] of [
    [c => { c.amortizacion.totalFianza = Number(c.amortizacion.totalFianza) + 0.01; }, /centavo/],
    [c => { c.amortizacion.totalSeguro = Number(c.amortizacion.totalSeguro) + 0.01; }, /centavo/],
    [c => { c.amortizacion.totalInteres = Number(c.amortizacion.totalInteres) + 0.01; }, /centavo/],
    [c => { c.contratoSnapshot.financiero.selloFinanciero.snapshot.valorVenta = "0"; }, /concilian/],
    [c => { c.contratoSnapshot = {}; }, /sello/],
    [c => { c.sealMatchesCredit = false; }, /sello/],
    [c => { c.missingDocument = true; }, /documento/],
    [c => { c.revised = true; }, /revisión/],
    [c => { c.imported = true; }, /importado/],
    [c => { c.protected = true; }, /prórroga/],
    [c => { c.paymentPending = true; }, /electrónico/],
    [c => { c.testOrDuplicate = true; }, /duplicado/],
    [c => { c.abonos[0].allyPending = true; }, /aliado/],
    [c => { c.abonos[0].reconciled = false; }, /caja/],
    [c => { c.abonos[0].fechaAbono = new Date("2032-01-01"); }, /fecha/],
  ]) {
    const credit = native();
    change(credit);
    assert.match(cut(credit).credits[0].reasons.join(" "), expected);
  }
});

test("el recaudo incluye la cartera al día y saldada, excluye anulados y no repite créditos", () => {
  const credit = native();
  const punctual = cut(credit, new Date("2030-10-03T16:00:00Z"));
  const settled = cut({ ...credit, pazYSalvoEmitidoAt: asOf });
  for (const result of [punctual, settled]) {
    assert.equal(result.credits.length, 0);
    assert.equal(result.realCollections, 9_085_000);
  }
  for (const estado of ["ANULADO", "CANCELADA"]) {
    assert.equal(cut({ ...credit, estado }).realCollections, 0);
  }
  for (const estado of ["MORA_FIANZA", "RECUPERADO FIANZA"]) {
    assert.equal(cut({ ...credit, estado }).credits.length, 0);
  }
  assert.throws(() => reconcileFianzaSnapshot(asOf, [credit, credit], new Map()), /duplicado/);
});
