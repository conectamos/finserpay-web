import type { FianzaHistorical, FianzaHistoricalRow } from "./fianzas-historical";

// Only hypothetical operations. All amounts are integer COP cents.
export const MAX_FIANZA_CREDITS = 250;

export function isFianzaCreditId(id: number) {
  return Number.isInteger(id) && id > 0 && id <= 2147483647;
}

export function isFianzaTimestamp(iso: string) {
  return typeof iso === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(iso)
    && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 19) === iso.slice(0, 19);
}

// Device flags describe the cut only. Even the final payment cannot authorize
// a release, prove the remote status or remove an independent restriction.
export function fianzaDeviceReview(row: Pick<FianzaHistoricalRow, "deviceLocked" | "theftLocked"> | undefined,
  pending?: number) {
  const mora = row?.deviceLocked ?? null;
  const theft = row?.theftLocked ?? null;
  const action = theft === true ? "CONSERVAR_BLOQUEO_ROBO" :
    mora !== true || theft !== false ? "VERIFICAR_DISPOSITIVO" :
    pending === 0 ? "REVISAR_LIBERACION" : "CONSERVAR_RESTRICCIONES";
  return { mora, theft, action, releaseAuthorized: false } as const;
}

export type FianzaComponents = {
  capital: number;
  interest: number;
  surety: number;
  insurance: number;
  other: number;
};

export type FianzaCredit = {
  id: number;
  number: string;
  clientKey: number;
  daysOverdue: number;
  overdue: number;
  balance: number;
  reportedCapital: number;
  openWarranty: boolean;
  components: FianzaComponents | null;
  reasons: string[];
  source: string;
};

export type FianzaSnapshot = {
  asOf: string;
  historical?: FianzaHistorical;
  realCollections: number;
  paidCapital: number;
  estimatedPaidCapital: number;
  documentedSurety: number;
  fundReview: {
    paymentHold: number;
    allyHold: number;
    paymentCredits: number;
    allyCredits: number;
  };
  estimatedSurety: number;
  unclassifiedCollections: number;
  credits: FianzaCredit[];
};

export type FianzaSelection = { ids: number[]; error: string | null };

export function parseFianzaSelection(value?: string | string[]): FianzaSelection {
  if (value === undefined) return { ids: [], error: null };
  const invalid = { ids: [], error: "La selección recibida no es válida. Vuelve a seleccionar los créditos." };
  if (typeof value !== "string" || value.length > MAX_FIANZA_CREDITS * 11 || !/^[1-9]\d{0,9}(,[1-9]\d{0,9})*$/.test(value)) {
    return invalid;
  }
  const ids = value.split(",").map(Number);
  if (ids.length > MAX_FIANZA_CREDITS || ids.some(id => !isFianzaCreditId(id)) || new Set(ids).size !== ids.length) return invalid;
  return { ids, error: null };
}

export function parseFianzaAmount(value: string): number | null {
  // Allow ungrouped decimals (dot or comma) and grouped Colombian amounts.
  const text = value.trim();
  if (!/^(?:\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(text) && !/^\d+\.\d{1,2}$/.test(text)) return null;
  const normalized = /\.\d{1,2}$/.test(text) && !text.includes(",") ? text : text.replaceAll(".", "").replace(",", ".");
  const [pesos, fraction = ""] = normalized.split(".");
  const amount = Number(pesos) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

function amount(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Hay un importe sin conciliar. Revisa el corte.");
  return value;
}

function sum(...values: number[]) {
  return values.reduce((total, value) => amount(total + amount(value)), 0);
}

export function waived(parts: FianzaComponents) {
  return sum(parts.interest, parts.surety, parts.insurance, parts.other);
}

// The reconciliation classifies an entire credit once. Partial releases of
// its hold would require per-payment allocation evidence.
export function fianzaFundReview(snapshot: FianzaSnapshot) {
  const review = snapshot.fundReview;
  if (!review) throw new Error("Falta verificar los recaudos del fondo.");
  // A payment or ally hold takes precedence over a missing document.
  // Older synthetic cuts have no historical records and cannot enter certification.
  const support = snapshot.historical?.rows.filter(row => row.hold === "support") ?? [];
  const supportHold = support.reduce((n, row) => sum(n, row.documented), 0);
  const held = sum(review.paymentHold, review.allyHold, supportHold);
  if ((amount(review.paymentCredits) === 0) !== (review.paymentHold === 0) ||
      (amount(review.allyCredits) === 0) !== (review.allyHold === 0) ||
      held > amount(snapshot.documentedSurety)) {
    throw new Error("Las retenciones no concilian con el fondo documentado.");
  }
  return { ...review, supportHold, supportCredits: support.length, held, base: snapshot.documentedSurety - held };
}

export function fianzaBlock(credit: FianzaCredit): string | null {
  if (credit.openWarranty !== false) {
    const note = credit.openWarranty ? "Equipo en garantía. Requiere revisión operativa." : "Falta verificar la garantía del equipo.";
    return [note, ...credit.reasons].join(" · ");
  }
  if (credit.reasons.length) return credit.reasons.join(" · ");
  const c = credit.components;
  if (!isFianzaCreditId(credit.id) || !c || !Number.isInteger(credit.daysOverdue) || credit.daysOverdue <= 0 || credit.overdue <= 0 ||
      credit.overdue > credit.balance || c.capital <= 0 || credit.reportedCapital > credit.balance ||
      ![credit.balance, credit.overdue, credit.reportedCapital, c.capital, c.interest, c.surety, c.insurance, c.other]
        .every(value => Number.isSafeInteger(value) && value >= 0) ||
      c.capital + waived(c) !== credit.balance) {
    return "El saldo o sus componentes requieren conciliación.";
  }
  return null;
}

export type FianzaOperation = {
  operationId: string;
  actorId: number;
  asOf: string;
  expectedVersion: number;
  at: string;
  verifiedAt: string | null;
};

type Balances = {
  fund: number;
  ordinaryCapital: number;
  ordinaryBalance: number;
  covered: number;
  pendingCapital: number;
  waived: number;
  returned: number;
  projectedCollections: number;
  projectedCapital: number;
};

type Movement =
  | { kind: "coverage"; ids: number[]; reason: string; total: FianzaComponents; adjustment: number }
  | { kind: "recovery"; id: number; payment: number; previousPending: number; pending: number; receipt: string | null };

export type FianzaEvent = FianzaOperation & Movement & { before: Balances; after: Balances };

export type FianzaScenario = {
  asOf: string;
  fund: number;
  covered: number;
  returned: number;
  ordinaryCapital: number;
  ordinaryBalance: number;
  waived: number;
  // Presence prevents a second coverage even after full recovery.
  pending: ReadonlyMap<number, number>;
  history: readonly FianzaEvent[];
};

export function startFianzaScenario(snapshot: FianzaSnapshot): FianzaScenario {
  const unique = new Set(snapshot.credits.map(c => c.id));
  if (unique.size !== snapshot.credits.length) throw new Error("El corte tiene créditos duplicados.");
  return {
    asOf: snapshot.asOf, fund: fianzaFundReview(snapshot).base, covered: 0, returned: 0, waived: 0,
    ordinaryCapital: snapshot.credits.reduce((n, c) => sum(n, c.reportedCapital), 0),
    ordinaryBalance: snapshot.credits.reduce((n, c) => sum(n, c.balance), 0),
    pending: new Map(), history: [],
  };
}

// The covered/recovered tabs belong to central administration. Calculate the
// operational delinquency count over the same already-authorized credit cohort:
// a customer remains in arrears until all of their overdue credits are cleared.
export function fianzaMoraProjection(credits: readonly FianzaCredit[], recovery: ReadonlyMap<number, number>) {
  const central: Record<"ordinary" | "pending" | "recovered", FianzaCredit[]> = {
    ordinary: [], pending: [], recovered: [],
  };
  for (const credit of credits) {
    const balance = recovery.get(credit.id);
    central[balance === undefined ? "ordinary" : balance > 0 ? "pending" : "recovered"].push(credit);
  }
  const countClients = (rows: readonly FianzaCredit[]) => new Set(rows.map(credit => credit.clientKey)).size;
  return {
    central,
    ordinaryClients: countClients(central.ordinary),
    coveredClients: countClients(central.pending),
    operationalClients: countClients([...central.ordinary, ...central.pending]),
  };
}

export function fianzaIndicators(snapshot: FianzaSnapshot, state: FianzaScenario) {
  const projection = fianzaMoraProjection(snapshot.credits, state.pending);
  const paid = sum(snapshot.paidCapital, snapshot.estimatedPaidCapital);
  const pending = amount(state.covered - state.returned);
  if (state.asOf !== snapshot.asOf || sum(state.fund, pending) !== fianzaFundReview(snapshot).base ||
      [...state.pending.values()].reduce((n, v) => sum(n, v), 0) !== pending) {
    throw new Error("El fondo y el saldo de recuperación no concilian.");
  }
  return {
    pending, clients: projection.coveredClients, paid,
    historicalSurety: sum(snapshot.documentedSurety, snapshot.estimatedSurety),
    projectedCollections: sum(snapshot.realCollections, state.returned),
    projectedCapital: sum(paid, state.covered),
    // Cartera uses only healthy receivables in estimated profit. Delinquent
    // charges were already excluded and coverage is not a collection.
    estimatedProfitChange: state.returned,
  };
}

export function quoteFianza(snapshot: FianzaSnapshot, state: FianzaScenario, ids: readonly number[]) {
  if (!ids.length) throw new Error("Selecciona al menos un crédito conciliado.");
  if (ids.length > MAX_FIANZA_CREDITS) throw new Error("El lote supera el máximo de 250 créditos.");
  if (new Set(ids).size !== ids.length) throw new Error("Hay créditos repetidos en la selección.");
  const index = new Map(snapshot.credits.map(credit => [credit.id, credit]));
  const total: FianzaComponents = { capital: 0, interest: 0, surety: 0, insurance: 0, other: 0 };
  let reported = 0;
  const credits = ids.map(id => {
    if (state.pending.has(id)) throw new Error("El crédito ya tiene cobertura en este escenario.");
    const credit = index.get(id);
    if (!credit) throw new Error("Un crédito ya no figura en la mora de este corte.");
    if (fianzaBlock(credit) || !credit.components) throw new Error("Hay créditos pendientes de revisión en el lote.");
    for (const field of Object.keys(total) as (keyof FianzaComponents)[]) {
      total[field] = sum(total[field], credit.components[field]);
    }
    reported = sum(reported, credit.reportedCapital);
    return { id, capital: credit.components.capital };
  });
  const forgiven = waived(total);
  const difference = total.capital - reported;
  return {
    total, credits, forgiven, difference,
    shortfall: Math.max(0, total.capital - state.fund),
    fundAfter: total.capital <= state.fund ? state.fund - total.capital : null,
    // The current dashboard prorates capital. Normalize the selected cohort
    // first, then remove precisely the principal covered. Leave other rows intact.
    comparableBefore: amount(state.ordinaryCapital + difference),
    ordinaryAfter: amount(state.ordinaryCapital - reported),
    balanceAfter: amount(state.ordinaryBalance - sum(total.capital, forgiven)),
  };
}

function balances(snapshot: FianzaSnapshot, state: FianzaScenario): Balances {
  const indicators = fianzaIndicators(snapshot, state);
  const { fund, ordinaryCapital, ordinaryBalance, covered, waived, returned } = state;
  return { fund, ordinaryCapital, ordinaryBalance, covered, waived, returned, pendingCapital: indicators.pending,
    projectedCollections: indicators.projectedCollections, projectedCapital: indicators.projectedCapital };
}

// A retry returns the current state, even when later movements already exist.
// Reuse with a different actor, cut or payload is never a retry.
function isReplay(snapshot: FianzaSnapshot, state: FianzaScenario, op: FianzaOperation,
  matches: (event: FianzaEvent) => boolean) {
  if (state.asOf !== snapshot.asOf || op.asOf !== snapshot.asOf ||
      !isFianzaTimestamp(op.asOf) || !isFianzaTimestamp(op.at) || Date.parse(op.at) < Date.parse(op.asOf) ||
      (op.verifiedAt !== null && (!isFianzaTimestamp(op.verifiedAt) ||
        Date.parse(op.verifiedAt) < Date.parse(op.asOf) || Date.parse(op.verifiedAt) > Date.parse(op.at))) ||
      !isFianzaCreditId(op.actorId) || typeof op.operationId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(op.operationId)) {
    throw new Error("La operación o su corte no son válidos.");
  }
  const prior = state.history.find(event => event.operationId === op.operationId);
  if (prior) {
    if (prior.actorId !== op.actorId || prior.expectedVersion !== op.expectedVersion || !matches(prior)) {
      throw new Error("El identificador ya corresponde a otra operación.");
    }
    return true;
  }
  if (op.expectedVersion !== state.history.length) throw new Error("El escenario cambió. Vuelve a revisar los saldos.");
  const last = state.history.at(-1);
  if (last && Date.parse(op.at) < Date.parse(last.at)) throw new Error("La fecha es anterior al último movimiento.");
  return false;
}

function appendMovement(snapshot: FianzaSnapshot, state: FianzaScenario, next: FianzaScenario,
  op: FianzaOperation, movement: Movement): FianzaScenario {
  const before = balances(snapshot, state);
  const after = balances(snapshot, next);
  const { actorId, at, operationId, expectedVersion, asOf, verifiedAt } = op;
  const entry: FianzaEvent = { actorId, at, operationId, expectedVersion, asOf, verifiedAt, ...movement, before, after };
  return { ...next, history: [...state.history, entry] };
}

export function simulateFianza(snapshot: FianzaSnapshot, state: FianzaScenario, ids: readonly number[],
  reason: string, op: FianzaOperation): FianzaScenario {
  const ordered = [...ids].sort((a, b) => a - b);
  if (!op.verifiedAt) throw new Error("Falta la verificación del lote.");
  const motive = reason.trim();
  if (isReplay(snapshot, state, op, event => event.kind === "coverage" && event.reason === motive &&
      event.ids.length === ordered.length && event.ids.every((id, index) => id === ordered[index]))) return state;
  const quote = quoteFianza(snapshot, state, ordered);
  if (quote.fundAfter === null) throw new Error("La base conciliada no alcanza para cubrir el lote.");
  if (!motive || motive.length > 300) throw new Error("Escribe un motivo de hasta 300 caracteres.");
  const pending = new Map(state.pending);
  for (const credit of quote.credits) pending.set(credit.id, credit.capital);
  const next = {
    ...state, pending,
    covered: sum(state.covered, quote.total.capital),
    waived: sum(state.waived, quote.forgiven),
    fund: quote.fundAfter,
    ordinaryCapital: quote.ordinaryAfter,
    ordinaryBalance: quote.balanceAfter,
  };
  return appendMovement(snapshot, state, next, op, {
    kind: "coverage", ids: ordered, reason: motive, total: quote.total, adjustment: quote.difference,
  });
}

export function validFianzaReceipt(value: string) {
  return /^[A-Z][A-Z0-9_-]{2,31}$/i.test(value) && !/\d{7}/.test(value);
}

export function simulateFianzaRecovery(snapshot: FianzaSnapshot, state: FianzaScenario,
  id: number, payment: number, op: FianzaOperation, reference?: string | null): FianzaScenario {
  const receipt = reference?.trim().toUpperCase() || null;
  if (receipt && !validFianzaReceipt(receipt)) throw new Error("Revisa el código de recibo de prueba.");
  if (isReplay(snapshot, state, op, event => event.kind === "recovery" && event.id === id &&
      event.payment === payment && event.receipt === receipt)) return state;
  if (receipt && state.history.some(event => event.kind === "recovery" && event.receipt === receipt)) {
    throw new Error("Este recibo ya se usó en el escenario.");
  }
  const before = state.pending.get(id);
  if (!before) throw new Error("El crédito no tiene saldo en recuperación.");
  if (!Number.isSafeInteger(payment) || payment <= 0 || payment > before) throw new Error("El pago debe ser positivo y no superar el saldo.");
  const pending = new Map(state.pending);
  pending.set(id, before - payment);
  const next = { ...state, pending, fund: sum(state.fund, payment), returned: sum(state.returned, payment) };
  return appendMovement(snapshot, state, next, op, {
    kind: "recovery", id, payment, receipt, previousPending: before, pending: before - payment,
  });
}

// No journal is stored on the server. The operator may download this local
// simulation for review. Replaying it must reproduce every recorded balance.
export function fianzaReviewReport(snapshot: FianzaSnapshot, scenario: FianzaScenario) {
  let replay = startFianzaScenario(snapshot);
  for (const event of scenario.history) {
    const { actorId, at, operationId, expectedVersion, asOf, verifiedAt } = event;
    const op = { actorId, at, operationId, expectedVersion, asOf, verifiedAt };
    replay = event.kind === "coverage"
      ? simulateFianza(snapshot, replay, event.ids, event.reason, op)
      : simulateFianzaRecovery(snapshot, replay, event.id, event.payment, op, event.receipt);
  }
  if (JSON.stringify(replay.history) !== JSON.stringify(scenario.history) ||
      JSON.stringify(balances(snapshot, replay)) !== JSON.stringify(balances(snapshot, scenario)) ||
      replay.pending.size !== scenario.pending.size ||
      [...replay.pending].some(([id, value]) => scenario.pending.get(id) !== value)) {
    throw new Error("El historial no concilia con el escenario.");
  }
  const records = new Map(snapshot.historical?.rows.map(row => [row.id, row]));
  const delinquency = fianzaMoraProjection(snapshot.credits, replay.pending);
  return {
    mode: "SIMULACION", realExecutionAllowed: false, certifiedFund: null, currency: "COP", unit: "CENTAVOS",
    asOf: snapshot.asOf, documentedSurety: snapshot.documentedSurety, excludedEstimate: snapshot.estimatedSurety,
    fundReview: fianzaFundReview(snapshot), actualCollections: snapshot.realCollections,
    documentedPaidCapital: snapshot.paidCapital, estimatedPaidCapital: snapshot.estimatedPaidCapital,
    delinquencyProjection: {
      centralOrdinaryClients: delinquency.ordinaryClients,
      centralMoraFianzaClients: delinquency.coveredClients,
      operationalDelinquentClientsInCut: delinquency.operationalClients,
    },
    credits: snapshot.credits.filter(c => replay.pending.has(c.id)).map(c => ({
      id: c.id, number: c.number, daysOverdue: c.daysOverdue, reportedCapital: c.reportedCapital,
      contractualBefore: c.balance, contractualAfter: 0, components: c.components,
      device: fianzaDeviceReview(records.get(c.id), replay.pending.get(c.id)), newCharges: 0,
      recoveryBalance: replay.pending.get(c.id), state: replay.pending.get(c.id) === 0 ? "RECUPERADO_FIANZA" : "MORA_FIANZA",
    })),
    history: replay.history,
  };
}
