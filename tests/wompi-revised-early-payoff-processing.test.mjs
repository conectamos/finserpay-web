import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot } });
const paymentPlans = await jiti.import("../lib/credit-payment-plan.ts");
const principalPlans = await jiti.import("../lib/credit-principal-payment.ts");
const earlyPayoffs = await jiti.import("../lib/credit-early-payoff.ts");
const massFinancial = await jiti.import("../lib/mass-credit-financial-components.ts");
const payoffIntents = await jiti.import("../lib/wompi-early-payoff-intent.ts");
const effectivePaymentDates = await jiti.import("../lib/wompi-effective-payment-date.ts");
const nextPaymentDate = await jiti.import("../lib/credit-next-payment-date.ts");
const factory = await jiti.import("../lib/credit-factory.ts");
const { WompiNequiUnconfirmedError } = await jiti.import("../lib/wompi.ts");
const source = readFileSync(new URL("../lib/wompi-payment-processing.ts", import.meta.url), "utf8");
const output = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const clone = (value) => structuredClone(value);
const snapshot = (value) => JSON.parse(JSON.stringify(value));

function fixture() {
  const terms = {
    montoCredito: 149_700 * 48, valorCuota: 149_700, plazoMeses: 48,
    frecuenciaPago: "QUINCENAL", fechaPrimerPago: "2030-09-17", today: "2026-09-26",
  };
  const prior = [
    { id: 1, valor: 150_000, fechaAbono: new Date("2026-09-17T12:00:00Z"), observacion: "Cuota ordinaria de prueba" },
    { id: 2, valor: 300_000, fechaAbono: new Date("2026-09-20T12:00:00Z"), observacion: "Cuotas ordinarias de prueba" },
  ];
  const quote = principalPlans.createPrincipalPaymentQuote({
    plan: paymentPlans.buildCreditPaymentPlan({ ...terms, abonos: prior }),
    valor: 700_000, capitalOriginal: 3_500_000, cuotaHabitual: 149_700, abonos: prior,
    conciliacion: { capitalPendiente: 3_347_264, tasaPeriodo: 0.010881, cuotaCredito: 94_470,
      fianzaCuota: 54_180, seguroCuota: 1_050, numeroProximaCuota: 4,
      fuente: "Plan de origen verificado al corte de la prueba" },
  });
  const principalPayment = { id: 3, valor: 700_000, fechaAbono: new Date("2026-09-26T12:00:00Z"), observacion: "ABONO EXTRAORDINARIO A CAPITAL - REDUCCIÓN DE PLAZO" };
  const planCapitalVigente = principalPlans.parseCapitalPlanSnapshot({
    ...quote.planCapitalVigente,
    abonosAlCorte: [...quote.planCapitalVigente.abonosAlCorte, { id: 3, valor: 700_000 }],
  });
  const credit = {
    ...terms, id: 7, folio: "TEST-LIQUIDACION-7", clienteNombre: "Cliente sintético", clienteDocumento: "12345678",
    usuarioId: 9, vendedorId: null, sedeId: 10, deviceUid: "DEVICE-TEST-7", estado: "GENERADO",
    montoCredito: quote.montoCreditoActualizado, saldoBaseFinanciado: 3_500_000,
    valorInteres: 1_034_560, valorFianza: 2_600_640, fechaProximoPago: null, observacionAdmin: "Auditoría previa de prueba",
    pazYSalvoEmitidoAt: null, bloqueoMora: false, bloqueoMoraAt: null, planCapitalVigente,
  };
  const payments = [...prior, principalPayment];
  const payoff = earlyPayoffs.calculateCreditEarlyPayoff({ ...credit, abonos: payments });
  const intent = {
    id: 81, creditoId: credit.id, reference: "FP-7-LIQUIDACION-TEST", amount: 2_647_264,
    amountInCents: 264_726_400, currency: "COP", status: "PENDING", processedAbonoId: null,
    transactionId: null, paymentMethodType: "NEQUI", processedAt: null, payload: null,
    cuotaNumeros: earlyPayoffs.buildEarlyPayoffIntentMeta(payoff),
  };
  return { credit, payments, payoff, intent };
}

function harness(initial = fixture(), options = {}) {
  const state = { ...clone(initial), caja: [], creditWrites: [], receiptWrites: [], receiptRequests: [], locks: [], unlocks: new Map(), dispatches: 0 };
  const intentRead = () => ({ ...clone(state.intent), credito: clone(state.credit) });
  const tx = {
    $queryRaw: async (parts) => { state.locks.push(parts.join("?")); return [{ id: 7 }]; },
    credito: {
      findUnique: async () => clone(state.credit),
      update: async (args) => {
        state.creditWrites.push(clone(args));
        Object.assign(state.credit, clone(args.data));
        return clone(state.credit);
      },
    },
    creditoAbono: {
      findMany: async () => clone(state.payments),
      findFirst: async (args) => state.payments.find((payment) => payment.observacion?.includes(args.where.observacion.contains)) || null,
      create: async (args) => {
        const payment = { id: 4 + state.receiptWrites.length, fechaAbono: new Date("2026-09-26T18:00:00Z"), ...clone(args.data) };
        state.receiptWrites.push(clone(payment));
        state.payments.push(payment);
        return clone(payment);
      },
      updateMany: async ({ where, data }) => {
        const payment = state.payments.find(item => item.id === where.id && item.creditoId === where.creditoId
          && item.valor === where.valor && item.fechaEfectivaPagoVerificada === false
          && (item.estado || "ACTIVO") === "ACTIVO" && !item.anuladoAt);
        if (!payment) return { count: 0 };
        Object.assign(payment, clone(data));
        return { count: 1 };
      },
      update: async (args) => {
        const payment = state.payments.find((item) => item.id === args.where.id);
        Object.assign(payment, clone(args.data));
        return clone(payment);
      },
    },
    cajaMovimiento: { create: async (args) => { state.caja.push(clone(args.data)); return { id: state.caja.length }; } },
    wompiPaymentIntent: {
      findUnique: async () => intentRead(),
      update: async (args) => { Object.assign(state.intent, clone(args.data)); return intentRead(); },
      updateMany: async (args) => {
        if (state.intent.processedAbonoId && args.where.processedAbonoId === null) return { count: 0 };
        if (typeof args.where.status === "string" && state.intent.status !== args.where.status) return { count: 0 };
        if ("transactionId" in args.where && state.intent.transactionId !== args.where.transactionId) return { count: 0 };
        Object.assign(state.intent, clone(args.data));
        return { count: 1 };
      },
    },
  };
  const prisma = {
    ...tx,
    $transaction: async (work) => {
      const before = clone({ credit: state.credit, payments: state.payments, caja: state.caja,
        creditWrites: state.creditWrites, receiptWrites: state.receiptWrites, receiptRequests: state.receiptRequests, intent: state.intent });
      try { return await work(tx); }
      catch (error) { Object.assign(state, before); throw error; }
    },
  };
  const enqueue = async ({ commandKey }) => {
    if (!state.unlocks.has(commandKey)) state.unlocks.set(commandKey, { id: "UNLOCK-TEST-1", status: options.queued ? "PENDING" : "CONFIRMED" });
    return state.unlocks.get(commandKey);
  };
  const dependencies = {
    "@/lib/payment-applied-receipt-queue": { enqueuePaymentAppliedReceipt: async (client, request) => {
      assert.equal(client, tx);
      state.receiptRequests.push(clone(request));
      return true;
    } },
    "@/lib/prisma": { default: prisma },
    "@/lib/credit-payment-plan": paymentPlans,
    "@/lib/credit-next-payment-date": nextPaymentDate,
    "@/lib/credit-early-payoff": earlyPayoffs,
    "@/lib/mass-credit-financial-components": massFinancial,
    "@/lib/wompi-early-payoff-intent": payoffIntents,
    "@/lib/wompi-effective-payment-date": effectivePaymentDates,
    "@/lib/wompi": {
      fetchWompiTransactionsByReference: async (reference, { signal }) => {
        assert.equal(reference, state.intent.reference);
        assert.ok(signal instanceof AbortSignal);
        if (!options.attempts) throw new Error("Provider unavailable");
        return clone(options.attempts);
      },
      fetchWompiTransaction: async () => {
      if (!options.providerTransaction) throw new Error("Fecha de proveedor no disponible en la prueba");
      return clone(options.providerTransaction);
    } },
    "@/lib/credit-factory": factory,
    "@/lib/digital-collection-sede": { DIGITAL_COLLECTION_CAJA_CONCEPT: "RECAUDO_DIGITAL", ensureDigitalCollectionSede: async () => ({ id: 77, nombre: "Digital prueba" }) },
    "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/device-unlock-queue": {
      ensureDeviceUnlockCommandTable: async () => {}, enqueueDeviceUnlockCommand: enqueue,
      enqueueUnlockForCurrentCredit: enqueue, processDeviceUnlockCommand: async () => {
        state.dispatches++;
        return { status: "CONFIRMED" };
      },
    },
  };
  const loaded = { exports: {} };
  runInNewContext(output, {
    module: loaded, exports: loaded.exports, Date, Number, AbortSignal,
    console: { warn() {}, error() {} },
    require(name) { assert.ok(name in dependencies, "Dependencia no simulada: " + name); return dependencies[name]; },
  }, { filename: "lib/wompi-payment-processing.ts" });
  async function process(overrides = {}, payloadOverrides = {}) {
    const transaction = { id: "WOMPI-TRANSACTION-TEST-1", reference: state.intent.reference,
      status: "APPROVED", amount_in_cents: state.intent.amountInCents, currency: "COP", payment_method_type: "NEQUI", ...overrides };
    return loaded.exports.processApprovedWompiPayment(transaction, { data: { transaction }, event: "transaction.updated", ...payloadOverrides }, { deferUnlock: options.deferUnlock });
  }
  return { state, initial, process, repair: () => loaded.exports.repairProcessedWompiEarlyPayoffIntent(state.intent.id),
    recoverDate: transaction => loaded.exports.repairProcessedWompiEffectivePaymentDate(state.intent.id, transaction) };
}

function retryScenario(previous = "DECLINED", overrides = {}) {
  const initial = fixture();
  const intent = initial.intent;
  intent.transactionId = "FIRST";
  intent.status = previous;
  const common = { reference: intent.reference, currency: "COP", amount_in_cents: intent.amountInCents };
  const first = { ...common, id: "FIRST", status: previous, payment_method_type: "NEQUI" };
  const second = { ...common, id: "SECOND", status: "APPROVED", payment_method_type: "PSE", ...overrides };
  return { initial, first, second };
}

test("un reintento confirmado con otro ID y otro método aplica un abono, una caja y una orden", async () => {
  for (const prior of ["DECLINED", "ERROR", "VOIDED"]) {
    const { initial, first, second } = retryScenario(prior);
    const flow = harness(initial, { attempts: [second, first], queued: true, deferUnlock: true });
    const result = await flow.process(second);
    assert.equal(result.applied, true);
    assert.equal(flow.state.intent.status, "APPROVED");
    assert.equal(flow.state.intent.transactionId, second.id);
    assert.equal(flow.state.intent.paymentMethodType, "PSE");
    assert.equal(flow.state.intent.payload.previousTransactionId, first.id);
    assert.equal((await flow.process(second)).alreadyProcessed, true);
    assert.equal(flow.state.receiptWrites.length, 1);
    assert.equal(flow.state.caja.length, 1);
    assert.equal(flow.state.unlocks.size, 1);
    assert.equal(flow.state.dispatches, 0);
  }
});

test("dos aprobaciones compitiendo por el mismo reintento conservan una sola aplicación", async () => {
  const { initial, first, second } = retryScenario();
  const flow = harness(initial, { attempts: [first, second], deferUnlock: true });
  const results = await Promise.all([flow.process(second), flow.process(second)]);
  assert.equal(results.filter(result => result.applied).length, 1);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.equal(flow.state.unlocks.size, 1);
});

test("una respuesta parcial, un importe diferente o dos aprobaciones no sustituyen un pago sin verificar", async () => {
  const { initial, first, second } = retryScenario();
  for (const attempts of [
    [first], [second], [first, { ...second, reference: "FP-OTHER" }],
    [first, { ...second, currency: "USD" }], [first, { ...second, amount_in_cents: 1 }],
    [{ ...first, status: "PENDING" }, second], [{ ...first, status: "APPROVED" }, second],
  ]) {
    const flow = harness(initial, { attempts });
    const outcome = await flow.process(second);
    assert.equal(outcome.applied, false);
    assert.equal(flow.state.intent.transactionId, first.id);
    if (attempts[0].id === first.id && attempts[0].status === "APPROVED") {
      assert.equal(flow.state.intent.status, "APPROVED_DUPLICATE_REVIEW_REQUIRED");
    }
    assertNoFinancialWrite(flow);
    assert.equal(flow.state.unlocks.size, 0);
  }
  const offline = harness(initial);
  await assert.rejects(offline.process(second), /Provider unavailable/);
  assertNoFinancialWrite(offline);
});

test("webhook repetido conserva un abono, una caja, una orden y no espera al equipo", async () => {
  const flow = harness(fixture(), { queued: true, deferUnlock: true });
  assert.equal((await flow.process()).applied, true);
  assert.equal((await flow.process()).alreadyProcessed, true);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.equal(flow.state.unlocks.size, 1);
  assert.equal(flow.state.dispatches, 0);
  const immediate = harness(fixture(), { queued: true });
  assert.equal((await immediate.process()).applied, true);
  assert.equal(immediate.state.dispatches, 1);
});

function assertNoFinancialWrite(flow) {
  assert.equal(flow.state.receiptWrites.length, 0);
  assert.equal(flow.state.caja.length, 0);
  assert.equal(flow.state.creditWrites.length, 0);
  assert.equal(flow.state.credit.pazYSalvoEmitidoAt, null);
  assert.deepEqual(snapshot(flow.state.credit.planCapitalVigente), snapshot(flow.initial.credit.planCapitalVigente));
}

test("la aprobación liquida exactamente el capital revisado sin modificar la auditoría ni reactivar cuotas", async () => {
  const flow = harness();
  assert.equal(flow.initial.payoff.capitalPendiente, 2_647_264);
  assert.equal(flow.initial.payoff.eligible, true);
  const result = await flow.process();
  assert.equal(result.applied, true);
  assert.equal(result.status, "APPROVED");
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.receiptWrites[0].valor, 2_647_264);
  assert.equal(flow.state.receiptWrites[0].metodoPago, "NEQUI");
  assert.equal(flow.state.receiptWrites[0].sedeId, 77);
  assert.match(flow.state.receiptWrites[0].observacion, /Liquidacion anticipada/);
  assert.equal(flow.state.caja.length, 1);
  assert.equal(flow.state.caja[0].valor, 2_647_264);
  assert.equal(flow.state.credit.montoCredito, 3_797_264);
  assert.equal(flow.state.credit.valorInteres, flow.initial.payoff.valorInteresReconocido);
  assert.equal(flow.state.credit.valorFianza, flow.initial.payoff.valorFianzaReconocida);
  assert.ok(flow.state.credit.pazYSalvoEmitidoAt);
  assert.equal(flow.state.credit.fechaProximoPago, null);
  assert.equal(flow.state.credit.bloqueoMora, false);
  assert.match(flow.state.credit.observacionAdmin, /Auditoría previa de prueba/);
  assert.deepEqual(snapshot(flow.state.credit.planCapitalVigente), snapshot(flow.initial.credit.planCapitalVigente));
  assert.deepEqual(snapshot(flow.state.intent.cuotaNumeros), snapshot(flow.initial.intent.cuotaNumeros));
  assert.equal(flow.state.intent.processedAbonoId, result.abonoId);
  assert.equal(flow.state.unlocks.size, 1);
  assert.ok(flow.state.locks.some((query) => query.includes('FROM "Credito"')));
  const settled = paymentPlans.buildCreditPaymentPlan({ ...flow.state.credit, abonos: flow.state.payments, settled: true });
  assert.equal(settled.saldoPendiente, 0);
  assert.equal(settled.saldoCapitalPendiente, 0);
  assert.equal(settled.estadoPago, "PAGADO");
  assert.equal(settled.paidCount, 37);
  assert.equal(settled.installments.filter((item) => item.eliminada).length, 11);
  assert.ok(settled.installments.filter((item) => item.eliminada).every((item) => item.valorProgramado === 0));
});

test("el abono nuevo conserva la fecha final validada aunque se concilie después", async () => {
  const flow = harness();
  const effective = "2026-09-26T17:00:00.000Z";
  assert.equal((await flow.process({ finalized_at: effective }, {
    signature: { checksum: "f".repeat(64), properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents", "transaction.finalized_at"] },
  })).applied, true);
  assert.equal(flow.state.receiptWrites[0].fechaAbono.toISOString(), effective);
  assert.equal(flow.state.receiptWrites[0].fechaEfectivaPagoVerificada, true);
  assert.deepEqual(flow.state.receiptRequests,[{paymentId:flow.state.receiptWrites[0].id, creditId:flow.state.credit.id, source:"WOMPI"}]);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.equal(flow.state.unlocks.size, 1);
});

test("finalized_at no firmado se confirma contra Wompi antes de registrar su fecha", async () => {
  const initial = fixture();
  const effective = "2026-09-26T17:00:00.000Z";
  const flow = harness(initial, { providerTransaction: {
    id: "WOMPI-TRANSACTION-TEST-1", reference: initial.intent.reference, status: "APPROVED",
    amount_in_cents: initial.intent.amountInCents, currency: "COP", finalized_at: effective,
  } });
  assert.equal((await flow.process({ finalized_at: "2026-01-01T00:00:00Z" })).applied, true);
  assert.equal(flow.state.receiptWrites[0].fechaAbono.toISOString(), effective);
});

test("sin fecha confiable conserva la fecha normal del abono y el procesamiento actual", async () => {
  const flow = harness();
  assert.equal((await flow.process({ finalized_at: "invalid" })).applied, true);
  assert.equal(flow.state.receiptWrites[0].fechaAbono.toISOString(), "2026-09-26T18:00:00.000Z");
  assert.equal(flow.state.receiptWrites[0].fechaEfectivaPagoVerificada, false);
  assert.deepEqual(flow.state.receiptRequests,[]);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.equal(flow.state.unlocks.size, 1);
});

test("al recibir evidencia posterior corrige solo fecha no verificada sin duplicar pago ni desbloqueo", async () => {
  const flow = harness();
  const first = await flow.process();
  const payment = flow.state.payments.find(row => row.id === first.abonoId);
  assert.equal(payment.fechaEfectivaPagoVerificada, false);
  const signed = { signature: { checksum: "f".repeat(64), properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents", "transaction.finalized_at"] } };
  const effective = "2026-09-26T17:00:00.000Z";
  const replay = await flow.process({ finalized_at: effective }, signed);
  assert.equal(replay.alreadyProcessed, true);
  assert.equal(flow.state.payments.find(row => row.id === first.abonoId).fechaAbono.toISOString(), effective);
  assert.equal(flow.state.payments.find(row => row.id === first.abonoId).fechaEfectivaPagoVerificada, true);
  await flow.process({ finalized_at: "2026-09-26T17:30:00.000Z" }, signed);
  assert.equal(flow.state.payments.find(row => row.id === first.abonoId).fechaAbono.toISOString(), effective);
  assert.equal(flow.state.receiptWrites.length, 1); assert.equal(flow.state.caja.length, 1); assert.equal(flow.state.unlocks.size, 1);
});

test("recuperación automática específica verifica fecha sin repetir operaciones financieras ni dispositivos", async () => {
  const flow = harness(), result = await flow.process();
  const before = { creditWrites: flow.state.creditWrites.length, receipts: flow.state.receiptWrites.length,
    caja: flow.state.caja.length, unlocks: flow.state.unlocks.size };
  const transaction = { id: flow.state.intent.transactionId, reference: flow.state.intent.reference,
    status: "APPROVED", amount_in_cents: flow.state.intent.amountInCents, currency: "COP", finalized_at: "2026-09-26T17:00:00.000Z" };
  assert.equal(await flow.recoverDate({ ...transaction, id: "other-payment" }), false);
  assert.equal(await flow.recoverDate(transaction), true);
  assert.equal(await flow.recoverDate(transaction), false);
  const payment = flow.state.payments.find(row => row.id === result.abonoId);
  assert.equal(payment.fechaEfectivaPagoVerificada, true);
  assert.equal(payment.fechaAbono.toISOString(), transaction.finalized_at);
  assert.deepEqual({ creditWrites: flow.state.creditWrites.length, receipts: flow.state.receiptWrites.length,
    caja: flow.state.caja.length, unlocks: flow.state.unlocks.size }, before);
});

test("el mismo pago aprobado repetido no duplica abono, caja, liquidación ni snapshot", async () => {
  const flow = harness();
  const first = await flow.process();
  assert.equal(first.applied, true);
  const closedCredit = snapshot(flow.state.credit);
  const second = await flow.process();
  assert.equal(second.applied, false);
  assert.equal(second.alreadyProcessed, true);
  assert.equal(second.abonoId, first.abonoId);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.deepEqual(snapshot(flow.state.credit), closedCredit);
  assert.deepEqual(snapshot(flow.state.credit.planCapitalVigente), snapshot(flow.initial.credit.planCapitalVigente));
});

test("otra transacción aprobada para la misma referencia se remite a revisión sin otro recaudo", async () => {
  const flow = harness();
  assert.equal((await flow.process()).applied, true);
  const closedCredit = snapshot(flow.state.credit);
  const duplicate = await flow.process({ id: "WOMPI-DUPLICATE-TEST-2" });
  assert.equal(duplicate.applied, false);
  assert.equal(duplicate.status, "APPROVED_DUPLICATE_REVIEW_REQUIRED");
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.caja.length, 1);
  assert.deepEqual(snapshot(flow.state.credit), closedCredit);
});

test("un abono posterior que reduce capital invalida el importe antiguo bajo el bloqueo", async () => {
  const flow = harness();
  flow.state.payments.push({ id: 4, valor: 148_800, fechaAbono: new Date("2026-09-26T13:00:00Z"), observacion: "Pago ordinario posterior de prueba" });
  const result = await flow.process();
  assert.equal(result.applied, false);
  assert.equal(result.status, "APPROVED_REVIEW_REQUIRED");
  assertNoFinancialWrite(flow);
});

test("el cliente en mora después de cotizar no se liquida automáticamente", async () => {
  const flow = harness();
  flow.state.credit.fechaProximoPago = new Date("2000-01-01T12:00:00Z");
  const result = await flow.process();
  assert.equal(result.applied, false);
  assert.equal(result.status, "APPROVED_REVIEW_REQUIRED");
  assertNoFinancialWrite(flow);
});

test("un importe aprobado distinto de la intención no cierra ni registra recaudos", async () => {
  const flow = harness();
  const result = await flow.process({ amount_in_cents: 264_726_401 });
  assert.equal(result.applied, false);
  assert.equal(result.status, "AMOUNT_MISMATCH");
  assertNoFinancialWrite(flow);
});

for (const status of ["PENDING", "DECLINED", "ERROR", "VOIDED"]) {
  test(`el estado ${status} no constituye confirmación y no puede cerrar el crédito`, async () => {
    const flow = harness();
    const result = await flow.process({ status });
    assert.equal(result.applied, false);
    assertNoFinancialWrite(flow);
  });
}
test("un recaudo posterior de cargos invalida la cotización aunque el capital no cambie", async () => {
  const flow = harness();
  flow.state.payments.push({ id: 4, valor: 5_000, fechaAbono: new Date("2026-09-26T13:00:00Z"), observacion: "Pago parcial posterior de prueba" });
  const updatedPayoff = earlyPayoffs.calculateCreditEarlyPayoff({ ...flow.state.credit, abonos: flow.state.payments });
  assert.equal(updatedPayoff.capitalPendiente, flow.initial.payoff.capitalPendiente);
  assert.equal(updatedPayoff.totalAbonado, flow.initial.payoff.totalAbonado + 5_000);
  const result = await flow.process();
  assert.equal(result.applied, false);
  assert.equal(result.status, "APPROVED_REVIEW_REQUIRED");
  assert.match(result.reason, /plan o los recaudos cambiaron/i);
  assertNoFinancialWrite(flow);
});

test("una revisión distinta invalida la cotización aunque conserve el importe de capital", async () => {
  const flow = harness();
  flow.state.credit.planCapitalVigente.revision += 1;
  const updatedPayoff = earlyPayoffs.calculateCreditEarlyPayoff({ ...flow.state.credit, abonos: flow.state.payments });
  assert.equal(updatedPayoff.capitalPendiente, flow.initial.payoff.capitalPendiente);
  assert.notEqual(updatedPayoff.planRevision, flow.initial.payoff.planRevision);
  const result = await flow.process();
  assert.equal(result.applied, false);
  assert.equal(result.status, "APPROVED_REVIEW_REQUIRED");
  assert.equal(flow.state.receiptWrites.length, 0);
  assert.equal(flow.state.caja.length, 0);
  assert.equal(flow.state.creditWrites.length, 0);
  assert.equal(flow.state.credit.pazYSalvoEmitidoAt, null);
});

test("una intención antigua sin revisión ni total al corte no liquida un snapshot revisado", async () => {
  const flow = harness();
  delete flow.state.intent.cuotaNumeros.planRevision;
  delete flow.state.intent.cuotaNumeros.totalAbonado;
  const result = await flow.process();
  assert.equal(result.applied, false);
  assert.equal(result.status, "APPROVED_REVIEW_REQUIRED");
  assertNoFinancialWrite(flow);
});
const checkoutSource = readFileSync(new URL("../app/api/clientes/wompi-checkout/route.ts", import.meta.url), "utf8");
const checkoutOutput = ts.transpileModule(checkoutSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
function checkoutHarness(changeLockedState = () => {}, beforeResponse = () => {}, onApproval, faults = {}) {
  const initial = fixture();
  const locked = { credit: clone(initial.credit), payments: clone(initial.payments) };
  changeLockedState(locked);
  const intents = [];
  const logs = [];
  const providerCalls = [];
  const scopedReads = [];
  const locks = [];
  const tx = {
    $queryRaw: async (parts) => { locks.push(parts.join("?")); return [{ id: 7 }]; },
    credito: { findUnique: async () => clone(locked.credit) },
    creditoAbono: { findMany: async () => clone(locked.payments) },
    wompiPaymentIntent: {
      findMany: async ({ where }) => clone(intents.filter(intent =>
        !intent.processedAbonoId && where.status.in.includes(intent.status))),
      create: async (args) => {
        const created = { id: 81 + intents.length, ...clone(args.data) };
        intents.push(created);
        return clone(created);
      },
    },
  };
  const prisma = {
    credito: { findFirst: async (args) => {
      scopedReads.push(snapshot(args.where));
      return { ...clone(initial.credit), abonos: clone(initial.payments) };
    } },
    wompiPaymentIntent: {
      findUnique: async ({ where }) => {
        faults.read?.();
        return clone(intents.find(item => item.id === where.id));
      },
      updateMany: async ({ where, data }) => {
        const intent = intents.find(item => item.id === where.id);
        faults.save?.(intent, data);
        assert.equal(where.processedAbonoId, null);
        assert.equal(where.status, "CREATING_NEQUI");
        if (intent.processedAbonoId || where.status !== intent.status ||
            (where.transactionId ?? null) !== (intent.transactionId ?? null)) return { count: 0 };
        Object.assign(intent, clone(data));
        faults.afterSave?.(intent);
        return { count: 1 };
      },
    },
    $transaction: async (work) => work(tx),
  };
  const dependencies = {
    "next/server": { NextResponse: { json: (body, options) => Response.json(body, options) } },
    "@/lib/prisma": { default: prisma },
    "@/lib/credit-payment-plan": paymentPlans,
    "@/lib/credit-early-payoff": earlyPayoffs,
    "@/lib/credit-factory": factory,
    "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/wompi-payment-processing": { processApprovedWompiPayment: async transaction => {
      if (!onApproval) throw new Error("El proveedor simulado devuelve PENDING");
      return onApproval(intents[0], transaction);
    } },
    "@/lib/wompi": {
      WompiNequiUnconfirmedError,
      isWompiConfigured: () => true, isWompiDirectApiConfigured: () => true,
      buildWompiCheckoutUrl: () => "https://checkout.example.test/",
      createWompiNequiTransaction: async (args) => {
        providerCalls.push(snapshot(args));
        const status = beforeResponse(intents[0]) || "PENDING";
        return { id: "WOMPI-PENDING-TEST-1", status, payment_method_type: "NEQUI", status_message: faults.message };
      },
    },
  };
  const loaded = { exports: {} };
  runInNewContext(checkoutOutput, {
    module: loaded, exports: loaded.exports, Date, Number, Request, Response, URL, Error,
    process: { env: {} }, console: { error: (...a) => logs.push(a.map(String)), warn: (...a) => logs.push(a.map(String)) },
    require(name) { assert.ok(name in dependencies, "Dependencia de checkout no simulada: " + name); return dependencies[name]; },
  }, { filename: "app/api/clientes/wompi-checkout/route.ts" });
  const post = (paymentMethod = "NEQUI", cuotaNumeros = []) => loaded.exports.POST(new Request("https://finser.test/api/clientes/wompi-checkout", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ creditoId: 7, documento: initial.credit.clienteDocumento,
      paymentMethod, paymentMode: cuotaNumeros.length ? "CUOTAS" : "LIQUIDACION_ANTICIPADA",
      nequiPhone: "3001234567", acceptWompiTerms: true, cuotaNumeros }),
  }));
  return { initial, locked, intents, providerCalls, scopedReads, logs, locks, post };
}

const internalMessage = "QA_PRIVATE_DIAGNOSTIC";
for (const state of ["APPROVED", "PENDING"]) {
  for (const phase of ["save", "afterSave"]) {
    test(`Nequi ${state} conserva una sola referencia si falla ${phase} al persistir`, async () => {
      let failed = false;
      let processed = 0;
      const flow = checkoutHarness(undefined, () => state, () => { processed++; }, {
        [phase]() {
          if (!failed) { failed = true; throw new Error(internalMessage); }
        },
        message: internalMessage,
      });
      const first = await flow.post();
      const data = await first.json();
      assert.equal(failed, true);
      assert.equal(first.status, 200);
      assert.equal(data.paymentMode, "NEQUI_DIRECT");
      assert.equal(data.status, state);
      assert.equal(processed, Number(state === "APPROVED"));
      assert.equal(flow.intents[0].status, state);
      const second = await (await flow.post()).json();
      assert.equal(second.reference, data.reference);
      assert.equal(flow.providerCalls.length, 1);
      assert.equal(flow.intents.length, 1);
      assert.ok(!JSON.stringify([data, second, flow.logs]).includes(internalMessage));
    });
  }
}

test("si la base sigue sin responder tras el envío, queda la reserva y se puede consultar la referencia", async () => {
  const unavailable = () => { throw new Error(internalMessage); };
  const flow = checkoutHarness(undefined, () => "APPROVED", undefined, { save: unavailable, read: unavailable });
  const initial = await flow.post();
  const first = await initial.json();
  assert.equal(initial.status, 200);
  assert.equal(first.status, "PENDING");
  assert.equal(first.paymentMode, "NEQUI_DIRECT");
  assert.equal(flow.intents[0].status, "CREATING_NEQUI");
  assert.equal(flow.intents[0].paymentMethodType, "NEQUI");
  const retry = await (await flow.post()).json();
  assert.equal(first.reference, retry.reference);
  assert.equal(flow.providerCalls.length, 1);
  assert.ok(!JSON.stringify([first, retry, flow.logs]).includes(internalMessage));
});

test("la aprobación simultánea prevalece si falla el primer guardado local de Nequi", async () => {
  let failed = false;
  const flow = checkoutHarness(undefined, () => "PENDING", undefined, {
    save(intent) {
      if (failed) return;
      failed = true;
      Object.assign(intent, { status: "APPROVED", transactionId: "QA-APPROVED", processedAbonoId: 81 });
      throw new Error(internalMessage);
    },
  });
  const data = await (await flow.post()).json();
  assert.equal(data.status, "APPROVED");
  assert.equal(data.transactionId, "QA-APPROVED");
  assert.equal(flow.intents[0].processedAbonoId, 81);
  assert.ok(!JSON.stringify([data, flow.logs]).includes(internalMessage));
});

test("un fallo de aplicación posterior a la aprobación no habilita otro cobro", async () => {
  const flow = checkoutHarness(undefined, () => "APPROVED", () => { throw new Error(internalMessage); });
  const data = await (await flow.post()).json();
  const retry = await (await flow.post()).json();
  assert.equal(flow.intents[0].status, "APPROVED");
  assert.equal(data.reference, retry.reference);
  assert.equal(flow.providerCalls.length, 1);
  assert.ok(!JSON.stringify([data, retry, flow.logs]).includes(internalMessage));
});

test("un error previo al cobro no expone el mensaje técnico ni impide una nueva solicitud", async () => {
  const flow = checkoutHarness(undefined, () => { throw new Error(internalMessage); });
  const response = await flow.post();
  const data = await response.json();
  assert.equal(response.status, 502);
  assert.ok(data.error && data.reference);
  assert.equal(flow.intents[0].status, "NEQUI_DIRECT_FAILED");
  assert.ok(!JSON.stringify([data, flow.logs, flow.intents]).includes(internalMessage));
  await flow.post();
  assert.equal(flow.intents.length, 2);
});

test("cambiar de medio no habilita otro cobro mientras Nequi sigue pendiente o en revisión", async () => {
  const flow = checkoutHarness();
  const first = await (await flow.post()).json();
  for (const status of ["PENDING","CREATING_NEQUI","PROCESSING_APPROVED","APPROVED","APPROVED_REVIEW_REQUIRED","AMOUNT_MISMATCH","APPROVED_DUPLICATE_REVIEW_REQUIRED"]) {
    flow.intents[0].status = status;
    const other = await flow.post("CHECKOUT");
    assert.equal(other.status, 409, status);
    assert.equal((await other.json()).reference, first.reference);
    assert.equal(flow.intents.length, 1);
  }
  assert.equal(flow.providerCalls.length, 1);
});

test("una cuota ordinaria conserva su reserva si fallan tanto la red como el registro de la incertidumbre", async () => {
  const flow = checkoutHarness(undefined, () => { throw new WompiNequiUnconfirmedError(internalMessage); },
    undefined, { save() { throw new Error(internalMessage); } });
  const ordinary = () => flow.post("NEQUI", [4]);
  const first = await (await ordinary()).json();
  const repeated = await (await ordinary()).json();
  assert.equal(first.status, "PENDING");
  assert.equal(first.reference, repeated.reference);
  assert.equal(repeated.reused, true);
  assert.equal(flow.providerCalls.length, 1);
  assert.deepEqual(snapshot(flow.intents[0].cuotaNumeros), [4]);
  assert.ok(!JSON.stringify([first, repeated, flow.logs]).includes(internalMessage));
});

test("el checkout alojado conserva su enlace y la misma referencia si todavía no se ha enviado un cobro", async () => {
  const flow = checkoutHarness();
  const first = await (await flow.post("CHECKOUT")).json();
  const second = await (await flow.post("CHECKOUT")).json();
  assert.equal(first.paymentMode, "CHECKOUT");
  assert.equal(first.checkoutUrl, "https://checkout.example.test/");
  assert.equal(second.reference, first.reference);
  assert.equal(flow.intents.length, 1);
  assert.equal(flow.providerCalls.length, 0);
});

test("un error al guardar la aprobación y dos avisos posteriores dejan un abono, un ingreso y una orden", async () => {
  let writes = 0;
  let accounting;
  const flow = checkoutHarness(undefined, () => "APPROVED", async (intent, transaction) => {
    const initial = fixture();
    Object.assign(initial.intent, clone(intent));
    accounting = harness(initial, { queued: true, deferUnlock: true });
    return accounting.process(transaction, { event: "transaction.direct_create" });
  }, { save() { if (++writes === 1) throw new Error(internalMessage); } });
  const response = await (await flow.post()).json();
  assert.equal(response.status, "APPROVED");
  assert.equal(writes, 2);
  assert.equal(flow.providerCalls.length, 1);
  for (let i = 0; i < 2; i++) {
    const replay = await accounting.process({ id: response.transactionId });
    assert.equal(replay.alreadyProcessed, true);
  }
  assert.equal(accounting.state.receiptWrites.length, 1);
  assert.equal(accounting.state.caja.length, 1);
  assert.equal(accounting.state.unlocks.size, 1);
  assert.equal(accounting.state.dispatches, 0);
});

test("un rechazo definitivo permite un nuevo pago con una nueva referencia", async () => {
  const flow = checkoutHarness(undefined, () => "DECLINED");
  await flow.post();
  await flow.post();
  assert.equal(flow.providerCalls.length, 2);
  assert.equal(flow.intents.length, 2);
});

test("la respuesta incierta de Nequi conserva la referencia y un segundo clic no repite el cobro", async () => {
  const flow = checkoutHarness(undefined, () => { throw new WompiNequiUnconfirmedError("timeout"); });
  const first = await (await flow.post()).json();
  assert.equal(first.status, "PENDING");
  assert.equal(flow.intents[0].paymentMethodType, "NEQUI");
  assert.equal(flow.intents[0].payload.awaitingVerification, true);
  assert.ok(!flow.intents[0].processedAbonoId);
  const second = await (await flow.post()).json();
  assert.equal(second.reference, first.reference);
  assert.equal(second.reused, true);
  assert.equal(flow.intents.length, 1);
  assert.equal(flow.providerCalls.length, 1);
});

test("una aprobación por aviso prevalece sobre una respuesta incierta de Nequi", async () => {
  const flow = checkoutHarness(undefined, intent => {
    Object.assign(intent, { status: "APPROVED", transactionId: "qa-approved", processedAbonoId: 88 });
    throw new WompiNequiUnconfirmedError("timeout");
  });
  const result = await (await flow.post()).json();
  assert.equal(result.status, "APPROVED");
  assert.equal(result.transactionId, "qa-approved");
  assert.equal(flow.intents[0].processedAbonoId, 88);
});

test("la aprobación directa se procesa si antes llegó una notificación pendiente", async () => {
  let processed = 0;
  const flow = checkoutHarness(undefined, intent => {
    Object.assign(intent, { status: "PENDING", transactionId: "WOMPI-PENDING-TEST-1" });
    return "APPROVED";
  }, (intent, transaction) => {
    assert.equal(transaction.id, intent.transactionId);
    processed++;
    Object.assign(intent, { status: "APPROVED", processedAbonoId: 88 });
  });
  const response = await flow.post();
  assert.equal((await response.json()).status, "APPROVED");
  assert.equal(flow.intents[0].processedAbonoId, 88);
  assert.equal(processed, 1);
});

test("Nequi no revierte un pago confirmado si llega tarde la respuesta inicial o falla la conexión", async () => {
  for (const fails of [false, true]) {
    const flow = checkoutHarness(undefined, intent => {
      Object.assign(intent, { status: "APPROVED", transactionId: "test-approved", processedAbonoId: 91 });
      if (fails) throw new Error("synthetic timeout");
    });
    const response = await flow.post();
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.status, "APPROVED");
    assert.equal(data.transactionId, "test-approved");
    assert.equal(flow.intents[0].status, "APPROVED");
    assert.equal(flow.intents[0].processedAbonoId, 91);
    assert.equal(flow.providerCalls.length, 1);
  }
});

test("checkout crea una intención por capital real revisado y guarda revisión y recaudo cotizados", async () => {
  const flow = checkoutHarness();
  const result = await flow.post();
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.amount, 2_647_264);
  assert.equal(data.amountInCents, 264_726_400);
  assert.equal(data.paymentMode, "NEQUI_DIRECT");
  assert.equal(data.status, "PENDING");
  assert.equal(flow.intents.length, 1);
  assert.deepEqual(snapshot(flow.intents[0].cuotaNumeros), snapshot(earlyPayoffs.buildEarlyPayoffIntentMeta(flow.initial.payoff)));
  assert.equal(flow.intents[0].cuotaNumeros.planRevision, 1);
  assert.equal(flow.intents[0].cuotaNumeros.totalAbonado, 1_150_000);
  assert.equal(flow.providerCalls.length, 1);
  assert.equal(flow.providerCalls[0].amountInCents, 264_726_400);
  assert.deepEqual(flow.scopedReads[0], { id: 7, clienteDocumento: "12345678", estado: { not: "ANULADO" } });
  assert.ok(flow.locks.some((query) => query.includes('FROM "Credito"')));
});

for (const scenario of [
  { name: "capital reducido por otro pago", change: (locked) => locked.payments.push({ id: 4, valor: 148_800, fechaAbono: new Date("2026-09-26T13:00:00Z") }) },
  { name: "pago parcial sin cambio de capital", change: (locked) => locked.payments.push({ id: 4, valor: 5_000, fechaAbono: new Date("2026-09-26T13:00:00Z") }) },
  { name: "revisión distinta con igual capital", change: (locked) => { locked.credit.planCapitalVigente.revision += 1; } },
  { name: "paz y salvo emitido concurrentemente", change: (locked) => { locked.credit.pazYSalvoEmitidoAt = new Date("2026-09-26T13:00:00Z"); } },
]) {
  test(`checkout rechaza ${scenario.name} entre lectura y bloqueo sin crear ni enviar intención`, async () => {
    const flow = checkoutHarness(scenario.change);
    const result = await flow.post();
    assert.equal(result.status, 409);
    assert.equal(flow.intents.length, 0);
    assert.equal(flow.providerCalls.length, 0);
    assert.ok(flow.locks.some((query) => query.includes('FROM "Credito"')));
  });
}

function markedMassFixture() {
  const initial = fixture();
  const marker = massFinancial.calculateMassCreditComponents({
    capital: 2800000, cuota: 119350, numeroCuotas: 48,
    fianzaPorcentaje: 75, seguroCuotaPorcentaje: 0.03,
  });
  initial.credit = {
    ...initial.credit, montoCredito: marker.total, valorCuota: marker.cuota,
    saldoBaseFinanciado: marker.capital, plazoMeses: marker.numeroCuotas,
    valorInteres: marker.intereses, valorFianza: marker.fianza,
    planCapitalVigente: null, fechaPrimerPago: new Date("2030-09-17T12:00:00Z"),
    contratoSnapshot: { origen: { tipo: "IMPORTACION_MASIVA", audit: "authorized synthetic correction" },
      financiero: { componentesMasivos: { ...marker, audit: "keep" } } },
  };
  initial.payments = [{ id: 1, valor: marker.cuota, fechaAbono: new Date("2026-09-20T12:00:00Z"), observacion: "Synthetic receipt" }];
  initial.payoff = earlyPayoffs.calculateCreditEarlyPayoff({ ...initial.credit, abonos: initial.payments });
  initial.intent = { ...initial.intent, amount: initial.payoff.capitalPendiente,
    amountInCents: Math.round(initial.payoff.capitalPendiente * 100),
    cuotaNumeros: earlyPayoffs.buildEarlyPayoffIntentMeta(initial.payoff) };
  return initial;
}

function assertClosedMassMarker(flow) {
  const marker = massFinancial.readMassCreditComponents(flow.state.credit.contratoSnapshot, flow.state.credit);
  assert.ok(marker, "closed financial marker must match every persisted component");
  assert.equal(marker.liquidacionAnticipada, true);
  assert.equal(marker.seguro, flow.initial.payoff.valorSeguroReconocido);
  assert.ok(marker.seguro > 0);
  assert.equal(marker.cuota, 119350);
  assert.equal(marker.numeroCuotas, 48);
  assert.equal(marker.total, flow.initial.payoff.montoCreditoLiquidado);
  assert.equal(Math.round((marker.capital + marker.fianza + marker.intereses + marker.seguro) * 100), Math.round(marker.total * 100));
  assert.equal(flow.state.credit.contratoSnapshot.financiero.componentesMasivos.audit, "keep");
  assert.deepEqual(snapshot(flow.state.credit.contratoSnapshot.origen), snapshot(flow.initial.credit.contratoSnapshot.origen));
  assert.equal(flow.state.credit.valorCuota, 119350);
  assert.equal(flow.state.credit.plazoMeses, 48);
  assert.deepEqual(flow.state.credit.fechaPrimerPago, flow.initial.credit.fechaPrimerPago);
}

test("approved Wompi closes a marked imported credit preserving insurance, quota, term and audit", async () => {
  const flow = harness(markedMassFixture());
  const result = await flow.process();
  assert.equal(result.applied, true);
  assert.equal(flow.state.receiptWrites.length, 1);
  assert.equal(flow.state.receiptWrites[0].valor, flow.initial.payoff.capitalPendiente);
  assert.equal(flow.state.caja[0].valor, flow.initial.payoff.capitalPendiente);
  assert.equal(flow.state.creditWrites.length, 1);
  assertClosedMassMarker(flow);
  const before = snapshot(flow.state.credit);
  const duplicate = await flow.process();
  assert.equal(duplicate.alreadyProcessed, true);
  assert.deepEqual(snapshot(flow.state.credit), before);
  assert.equal(flow.state.receiptWrites.length, 1);
});

test("repairing an already processed Wompi payoff retains the marked insurance without registering cash twice", async () => {
  const initial = markedMassFixture();
  initial.payments.push({ id: 5, valor: initial.payoff.capitalPendiente,
    fechaAbono: new Date("2026-09-26T12:00:00Z"), observacion: "Wompi payoff captured but not yet finalized" });
  initial.intent = { ...initial.intent, status: "APPROVED", processedAbonoId: 5, transactionId: "WOMPI-TRANSACTION-TEST-1" };
  const flow = harness(initial);
  const result = await flow.repair();
  assert.equal(result.action, "REPAIRED");
  assert.equal(flow.state.creditWrites.length, 1);
  assert.equal(flow.state.receiptWrites.length, 0);
  assert.equal(flow.state.caja.length, 0);
  assertClosedMassMarker(flow);
});

for (const status of ["PENDING", "DECLINED", "ERROR"]) {
  test(`a marked credit with provider status ${status} retains its original components`, async () => {
    const flow = harness(markedMassFixture());
    const before = snapshot(flow.state.credit);
    const result = await flow.process({ status });
    assert.equal(result.applied, false);
    assert.equal(flow.state.creditWrites.length, 0);
    assert.equal(flow.state.receiptWrites.length, 0);
    assert.deepEqual(snapshot(flow.state.credit), before);
  });
}
