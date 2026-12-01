import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { parseCapitalPlanSnapshot } from "@/lib/credit-principal-payment";
import type { CutAnalysisPriority, CutAutomaticAnalysis, CutBaselineInstallment, CutCredit, CutFilters, CutMaturityMetric, CutPayment, CutRiskMetric, CutRow, CutSnapshot, CutSummary } from "@/lib/cut-collection-types";

export class CutCollectionError extends Error {
  constructor(message: string) { super(message); this.name = "CutCollectionError"; }
}

function cents(value: number) {
  if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 100))) {
    throw new CutCollectionError("Existe un importe de recaudo inválido. Se requiere conciliación.");
  }
  return Math.round(value * 100);
}
function money(value: number) { return value / 100; }
function active(payment: CutPayment) {
  return !["ANULADO", "REVERSADO", "REVERTIDO"].includes(payment.state.trim().toUpperCase());
}
function paymentsById(payments: CutPayment[]) {
  const result = new Map<number, CutPayment>();
  for (const payment of payments) {
    if (!Number.isSafeInteger(payment.id) || payment.id <= 0) throw new CutCollectionError("Identificador de recaudo inválido.");
    cents(payment.value);
    const previous = result.get(payment.id);
    if (previous && (cents(previous.value) !== cents(payment.value) || previous.state !== payment.state)) {
      throw new CutCollectionError(`El recaudo ${payment.id} aparece con valores o estados distintos. Se requiere conciliación.`);
    }
    if (!previous) result.set(payment.id, payment);
  }
  return result;
}
function calendar(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) !== value) {
    throw new CutCollectionError("La fecha del corte es inválida.");
  }
  return value;
}
function requireCreditDate(credit: CutCredit, capitalFirstDate?: string) {
  const value = credit.plan.fechaPrimerPago || credit.plan.fechaProximoPago || capitalFirstDate;
  if (!value || !Number.isFinite(new Date(value).getTime())) {
    throw new CutCollectionError(`El crédito ${credit.folio} no tiene un primer vencimiento válido. Se requiere conciliación.`);
  }
  return value;
}

/** The platform applies active receipts FIFO. Selection labels are not a payment ledger. */
function allocation(credit: CutCredit, today: string) {
  const payments = paymentsById(credit.payments);
  const capital = parseCapitalPlanSnapshot(credit.plan.planCapitalVigente);
  const firstDueDate = requireCreditDate(credit, capital?.cuotas[0]?.fechaVencimiento);
  const seedIds = new Set<number>();
  const seed = new Map<number, number>();
  if (capital) {
    for (const entry of capital.abonosAlCorte) {
      const payment = payments.get(entry.id);
      if (!payment || !active(payment) || cents(payment.value) !== cents(entry.valor)) {
        throw new CutCollectionError(`El crédito ${credit.folio} cambió un recaudo incluido en su conciliación de capital. Se requiere conciliación antes de consultar el corte.`);
      }
      seedIds.add(entry.id);
    }
    for (const row of capital.cuotas) seed.set(row.numero, cents(row.valorAbonadoAlCorte));
  }
  const activePayments = [...payments.values()].filter(active);
  const plan = buildCreditPaymentPlan({
    ...credit.plan,
    fechaPrimerPago: firstDueDate,
    // A settlement can waive charges. It must never create cash collections.
    settled: false,
    abonos: activePayments.map(payment => ({ valor: money(cents(payment.value)), fechaAbono: payment.paidAt })),
    today,
  });
  const assigned = new Map<number, Map<number, number>>(plan.installments.map(row => [row.numero, new Map()]));
  const room = new Map(plan.installments.map(row => [row.numero, cents(row.valorProgramado) - (seed.get(row.numero) || 0)]));
  // Match the platform's official receipt ordering. Identity, not this date,
  // determines whether a receipt was already known at projection time.
  const ordered = activePayments.filter(payment => !seedIds.has(payment.id)).sort((a, b) =>
    a.paidAt.localeCompare(b.paidAt) || a.id - b.id);
  let unallocated = 0;
  for (const payment of ordered) {
    let remaining = cents(payment.value);
    for (const row of plan.installments) {
      if (!remaining) break;
      const available = Math.max(0, room.get(row.numero) || 0);
      const amount = Math.min(remaining, available);
      if (amount) {
        assigned.get(row.numero)!.set(payment.id, amount);
        room.set(row.numero, available - amount);
        remaining -= amount;
      }
    }
    unallocated += remaining;
  }
  return { plan, payments, assigned, seed, capital, unallocated };
}

/** Stores all known receipt IDs, including annulled ones, and a private deep copy. */
export function captureCutSnapshot(credits: CutCredit[], cutDate: string, capturedAt: string): CutSnapshot {
  calendar(cutDate);
  if (!Number.isFinite(new Date(capturedAt).getTime())) throw new CutCollectionError("La fecha de proyección es inválida.");
  const unique = new Set<number>();
  const schedule: CutBaselineInstallment[] = [];
  const included = credits.filter(credit => {
    if (unique.has(credit.id)) throw new CutCollectionError(`El crédito ${credit.folio} está duplicado.`);
    unique.add(credit.id);
    if (["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"].includes(credit.state.toUpperCase())) return false;
    // Records without any schedule (e.g. unfinished drafts) have no due installment.
    // Never synthesize a first due date from the reporting date.
    if (!credit.plan.planCapitalVigente && ((!credit.plan.fechaPrimerPago && !credit.plan.fechaProximoPago) || !(Number(credit.plan.montoCredito) > 0))) return false;
    const current = allocation(credit, capturedAt);
    const included = current.plan.installments.some(row => !row.eliminada && row.fechaVencimiento === cutDate);
    if (included) schedule.push(...current.plan.installments.map(row => ({
      creditId: credit.id, numero: row.numero, fechaVencimiento: row.fechaVencimiento,
      valorProgramado: row.valorProgramado, valorAbonado: row.valorAbonado,
      saldoPendiente: credit.plan.settled ? 0 : row.saldoPendiente, eliminada: Boolean(row.eliminada),
      applied: [...(current.assigned.get(row.numero) || [])].map(([id, value]) => ({ id, value: money(value) })),
    })));
    return included;
  });
  return JSON.parse(JSON.stringify({ version: 1, cutDate, capturedAt, credits: included, schedule })) as CutSnapshot;
}

export function buildCutRows(snapshot: CutSnapshot, currentCredits: CutCredit[]) {
  if (snapshot.version !== 1) throw new CutCollectionError("Versión de proyección no reconocida.");
  calendar(snapshot.cutDate);
  if (!Array.isArray(snapshot.schedule)) throw new CutCollectionError("La proyección no conserva los valores originales de sus cuotas. Se requiere conciliación.");
  const currentById = new Map(currentCredits.map(credit => [credit.id, credit]));
  if (currentById.size !== currentCredits.length) throw new CutCollectionError("Hay créditos duplicados en la consulta.");
  const scheduleByCredit = new Map<number, CutBaselineInstallment[]>();
  for (const installment of snapshot.schedule) {
    const installments = scheduleByCredit.get(installment.creditId) || [];
    installments.push(installment);
    scheduleByCredit.set(installment.creditId, installments);
  }
  const rows: CutRow[] = [];
  const warnings: string[] = [];
  let previousRecovery = 0;
  let futureAdvances = 0;
  for (const saved of snapshot.credits) {
    // Monetary baselines are persisted values, never recomputed by a newer allocator.
    const baseline = { payments: paymentsById(saved.payments), capital: parseCapitalPlanSnapshot(saved.plan.planCapitalVigente) };
    const savedSchedule = scheduleByCredit.get(saved.id) || [];
    const currentCredit = currentById.get(saved.id);
    // A physically deleted credit keeps its projection, with its former receipts reversed.
    const current = currentCredit ? allocation(currentCredit, snapshot.capturedAt) : null;
    if (current && JSON.stringify(current.capital) !== JSON.stringify(baseline.capital)) {
      throw new CutCollectionError(`El crédito ${saved.folio} cambió su plan de capital después de guardar la proyección. Falta una distribución histórica conciliada para comparar este corte.`);
    }
    const notes: string[] = [];
    if (!currentCredit) notes.push("El crédito ya no existe; la proyección conserva su esperado y los recaudos eliminados dejan de contar.");
    if (currentCredit && currentCredit.state.toUpperCase().includes("ANULAD")) notes.push("El crédito fue anulado; el esperado histórico se conserva y solo se cuentan recaudos vigentes.");
    if (currentCredit?.plan.settled) notes.push("Crédito finalizado: la condonación o el cierre no se cuenta como recaudo.");
    if (current && JSON.stringify(current.plan.installments.map(row => [row.numero, row.fechaVencimiento, row.valorProgramado, Boolean(row.eliminada)])) !==
      JSON.stringify(savedSchedule.map(row => [row.numero, row.fechaVencimiento, row.valorProgramado, Boolean(row.eliminada)]))) {
      notes.push("El cronograma cambió: se conserva el vencimiento y esperado guardados, y se compara el efectivo aplicado a los mismos números de cuota.");
    }
    if (current?.unallocated) notes.push(`Hay ${money(current.unallocated)} de recaudos sin cupo en el cronograma; no se incluyen en el cumplimiento.`);
    const savedIds = new Set(baseline.payments.keys());
    const newAmount = (number: number) => [...(current?.assigned.get(number) || [])]
      .reduce((sum, [id, amount]) => sum + (savedIds.has(id) ? 0 : amount), 0);
    let creditPrevious = 0;
    let creditFuture = 0;
    const baselineDates = new Map(savedSchedule.map(row => [row.numero, row.fechaVencimiento]));
    for (const row of current?.plan.installments || []) {
      // Cohorts retain the schedule that was saved, even if a due date is edited later.
      const date = baselineDates.get(row.numero) || row.fechaVencimiento;
      if (date < snapshot.cutDate) creditPrevious += newAmount(row.numero);
      if (date > snapshot.cutDate) creditFuture += newAmount(row.numero);
    }
    previousRecovery += creditPrevious;
    futureAdvances += creditFuture;
    for (const installment of savedSchedule) {
      if (installment.eliminada || installment.fechaVencimiento !== snapshot.cutDate) continue;
      const before = new Map(installment.applied.map(item => [item.id, cents(item.value)]));
      const now = current?.assigned.get(installment.numero) || new Map<number, number>();
      const priorPayments = cents(installment.valorAbonado);
      const expected = cents(installment.saldoPendiente);
      const currentPrior = (current?.seed.get(installment.numero) || 0) + [...now]
        .reduce((sum, [id, value]) => sum + (savedIds.has(id) ? value : 0), 0);
      const received = newAmount(installment.numero);
      const priorReversals = priorPayments - currentPrior;
      const pending = Math.max(0, expected - received + priorReversals);
      const payments = [...new Set([...before.keys(), ...now.keys()])].map(id => {
        const original = baseline.payments.get(id);
        const payment = current?.payments.get(id) || original!;
        return { id, paidAt: payment.paidAt, createdAt: payment.createdAt, method: payment.method,
          state: current?.payments.has(id) ? payment.state : "ELIMINADO",
          amount: payment.value, appliedBefore: money(before.get(id) || 0), appliedNow: money(now.get(id) || 0),
          received: savedIds.has(id) ? 0 : money(now.get(id) || 0), previous: savedIds.has(id) };
      });
      const capitalPrior = baseline.capital?.cuotas.find(row => row.numero === installment.numero)?.valorAbonadoAlCorte || 0;
      // A reconciled capital snapshot preserves an aggregate per installment,
      // not a receipt-to-installment ledger. Expose its source receipts without
      // pretending the entire receipt (or a guessed portion) belongs to this row.
      const sourcePayments = capitalPrior > 0 ? (baseline.capital?.abonosAlCorte || []).map(({ id }) => {
        const payment = current?.payments.get(id) || baseline.payments.get(id)!;
        return { id, paidAt: payment.paidAt, createdAt: payment.createdAt, method: payment.method,
          state: current?.payments.has(id) ? payment.state : "ELIMINADO", amount: payment.value };
      }) : [];
      const rowNotes = [...notes];
      if (sourcePayments.length) rowNotes.push("Los anticipos del plan de capital están conciliados por cuota; sus recaudos fuente no conservan una distribución individual. La fecha del último pago solo considera recaudos con atribución a esta cuota.");
      const lastPaymentAt = payments.filter(payment => payment.appliedNow > 0)
        .map(payment => payment.paidAt).sort().at(-1) || null;
      rows.push({ key: `${saved.id}:${installment.numero}`, creditId: saved.id, installment: installment.numero,
        clientName: saved.clientName, document: saved.document, folio: saved.folio,
        aliadoId: saved.aliadoId, aliado: saved.aliado, sedeId: saved.sedeId, sede: saved.sede,
        dueDate: installment.fechaVencimiento, installmentAmount: installment.valorProgramado,
        priorPayments: money(priorPayments), expected: money(expected), received: money(received), pending: money(pending),
        priorReversals: money(priorReversals), lastPaymentAt,
        status: pending <= 0 ? "pagado" : currentPrior + received > 0 ? "parcial" : "pendiente",
        warning: rowNotes.length ? rowNotes.join(" ") : null, payments, sourcePayments,
        previousRecovery: money(creditPrevious), futureAdvances: money(creditFuture) });
    }
    warnings.push(...notes.map(note => `${saved.folio}: ${note}`));
  }
  return { rows, previousRecovery: money(previousRecovery), futureAdvances: money(futureAdvances), warnings: [...new Set(warnings)] };
}

export function summarizeCutRows(rows: CutRow[], previousRecovery = 0, futureAdvances = 0): CutSummary {
  const sum = (field: "expected" | "received" | "pending" | "priorPayments" | "priorReversals") =>
    rows.reduce((total, row) => total + Math.round(row[field] * 100), 0);
  const expected = sum("expected");
  const received = sum("received");
  const visibleCredits = new Map(rows.map(row => [row.creditId, row]));
  const hasOtherAmounts = rows.some(row => row.previousRecovery !== undefined || row.futureAdvances !== undefined);
  return { expected: money(expected), received: money(received), pending: money(sum("pending")),
    creditsCount: visibleCredits.size,
    unclassifiedReceived: money(rows.reduce((total, row) => total + Math.round((row.unclassifiedReceived || 0) * 100), 0)),
    completion: expected > 0 ? Math.round(received / expected * 10000) / 100 : null,
    pendingClients: new Set(rows.filter(row => row.pending > 0).map(row => row.document.replace(/[.\s-]/g, "").toUpperCase() || `credit:${row.creditId}`)).size,
    priorPayments: money(sum("priorPayments")), priorReversals: money(sum("priorReversals")),
    previousRecovery: hasOtherAmounts ? money([...visibleCredits.values()].reduce((total, row) => total + Math.round((row.previousRecovery || 0) * 100), 0)) : previousRecovery,
    futureAdvances: hasOtherAmounts ? money([...visibleCredits.values()].reduce((total, row) => total + Math.round((row.futureAdvances || 0) * 100), 0)) : futureAdvances };
}

/** A read-only cohort: scheduled installments versus all cash actually applied.
 * fechaProximoPago is a moving collection cursor, not a replacement for past due
 * dates. In particular, paying a November 2 installment must not remove it from
 * that cut when the cursor advances to November 17.
 */
export function measureEarlyRisk(credits: CutCredit[], cutDate: string, asOf: string) {
  const rules = [
    { label: "DPF 3", days: 3, months: 0, requiredInstallments: 1 },
    { label: "DPF 7", days: 7, months: 0, requiredInstallments: 1 },
    { label: "DPF 15", days: 15, months: 0, requiredInstallments: 1 },
    { label: "40/60", days: 0, months: 3, requiredInstallments: 6 },
    { label: "FPD MADURO", days: 0, months: 5, requiredInstallments: 10 },
  ] as const;
  const bogotaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" });
  const cohort = credits.filter(credit => credit.plan.fechaPrimerPago === cutDate &&
    Number(credit.plan.montoCredito) > 0 && !/^(ANULAD[OA]|CANCELAD[OA])$/i.test(credit.state.trim()));
  return rules.map(({ days, months, requiredInstallments, label }) => {
    const metric = { label, cases: 0, eligible: 0, pending: 0, unavailable: 0 };
    for (const credit of cohort) {
      const origin = credit.originatedAt ? new Date(credit.originatedAt) : null;
      if (months > 0 && (!origin || !Number.isFinite(+origin))) { metric.unavailable++; continue; }
      let end: number;
      if (months > 0) {
        // Maturity windows share the Bogota origination date and clamp
        // missing month-end days before closing that entire local day.
        const [year, month, day] = bogotaDay.format(origin!).split("-").map(Number);
        const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
        const deadline = new Date(Date.UTC(year, month + months - 1, Math.min(day, lastDay))).toISOString().slice(0, 10);
        end = Date.parse(`${deadline}T00:00:00-05:00`) + 86400000;
      } else {
        end = Date.parse(`${cutDate}T00:00:00-05:00`) + (days + 1) * 86400000;
      }
      if (Date.parse(asOf) < end) { metric.pending++; continue; }
      // The current capital schedule cannot reliably reconstruct the original installments.
      if (credit.plan.planCapitalVigente) { metric.unavailable++; continue; }
      const payments = credit.payments.filter(payment => Date.parse(payment.paidAt) < end &&
        (payment.annulledAt ? Date.parse(payment.annulledAt) >= end : active(payment)));
      const current = allocation({ ...credit, payments: payments.map(payment => ({ ...payment, state: "ACTIVO" })),
        plan: { ...credit.plan, fechaProximoPago: null } }, new Date(end - 1).toISOString());
      const installments = current.plan.installments.filter(row => !row.eliminada && row.valorProgramado > 0);
      if (installments.length < requiredInstallments) { metric.unavailable++; continue; }
      metric.eligible++;
      const complete = installments.filter(row => cents(row.valorAbonado) >= cents(row.valorProgramado)).length;
      if (months > 0 ? complete < requiredInstallments : cents(installments[0].valorAbonado) < cents(installments[0].valorProgramado)) metric.cases++;
    }
    return metric;
  });
}

/** Internal approval measurement; the exported risk series keeps its own rules. */
export function measureMaturityApproval(credits: CutCredit[], cutDate: string, asOf: string): CutMaturityMetric[] {
  calendar(cutDate);
  const instant = Date.parse(asOf);
  if (!Number.isFinite(instant)) throw new CutCollectionError("La fecha de consulta es inválida.");
  const rules = [
    { label: "FPD INICIAL", days: 75, installments: 4 },
    { label: "FPD PRE MADURO", days: 105, installments: 6 },
    { label: "FPD MADURO", days: 165, installments: 10 },
  ] as const;
  const bogotaDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit",
  });
  const clients = new Map<string, CutCredit[]>();
  const creditIds = new Set<number>();
  for (const credit of credits) {
    if (creditIds.has(credit.id)) throw new CutCollectionError(`El crédito ${credit.folio} está duplicado.`);
    creditIds.add(credit.id);
    if (credit.plan.fechaPrimerPago !== cutDate || !(Number(credit.plan.montoCredito) > 0) ||
        /^(ANULAD[OA]|CANCELAD[OA])$/i.test(credit.state.trim())) continue;
    const document = credit.document.trim().toUpperCase().replace(/[\s.-]/g, "");
    const key = document ? `document:${document}` : `credit:${credit.id}`;
    const group = clients.get(key) ?? [];
    group.push(credit);
    clients.set(key, group);
  }
  return rules.map(rule => {
    const metric: CutMaturityMetric = { label: rule.label, approved: 0, eligible: 0, pending: 0, unavailable: 0 };
    for (const group of clients.values()) {
      let pending = false;
      let unavailable = false;
      let approved = true;
      for (const credit of group) {
        const origin = credit.originatedAt ? new Date(credit.originatedAt) : null;
        if (!origin || !Number.isFinite(+origin)) { unavailable = true; continue; }
        const [year, month, day] = bogotaDay.format(origin).split("-").map(Number);
        // Fixed calendar days, closing the whole anniversary day in Colombia.
        const deadline = new Date(Date.UTC(year, month - 1, day + rule.days)).toISOString().slice(0, 10);
        const end = Date.parse(`${deadline}T00:00:00-05:00`) + 86400000;
        if (instant < end) { pending = true; continue; }
        if (credit.plan.planCapitalVigente) { unavailable = true; continue; }
        if (credit.payments.some(payment => Date.parse(payment.paidAt) < end && !active(payment) &&
            (!payment.annulledAt || !Number.isFinite(Date.parse(payment.annulledAt))))) {
          // Without the reversal date, its historical effect cannot be certified.
          unavailable = true; continue;
        }
        const payments = credit.payments.filter(payment => Date.parse(payment.paidAt) < end &&
          (payment.annulledAt ? Date.parse(payment.annulledAt) >= end : active(payment)));
        const current = allocation({ ...credit,
          payments: payments.map(payment => ({ ...payment, state: "ACTIVO" })),
          plan: { ...credit.plan, fechaProximoPago: null },
        }, new Date(end - 1).toISOString());
        const installments = current.plan.installments.filter(row => !row.eliminada && row.valorProgramado > 0);
        if (installments.length < rule.installments) { unavailable = true; continue; }
        if (installments.filter(row => cents(row.valorAbonado) >= cents(row.valorProgramado)).length < rule.installments) approved = false;
      }
      // A customer is evaluated once, only after every loan in this cut can be compared.
      // Installments from separate loans never combine to certify a customer.
      if (unavailable) metric.unavailable++;
      else if (pending) metric.pending++;
      else { metric.eligible++; if (approved) metric.approved++; }
    }
    return metric;
  });
}

export function buildDirectCutRows(credits: CutCredit[], cutDate: string, asOf: string) {
  calendar(cutDate);
  const start = new Date(`${cutDate}T00:00:00.000-05:00`).getTime();
  const instant = new Date(asOf).getTime();
  if (!Number.isFinite(instant)) throw new CutCollectionError("La fecha de consulta es inválida.");
  const ids = new Set<number>();
  const rows: CutRow[] = [];
  const warnings = new Set<string>();
  for (const credit of credits) {
    if (ids.has(credit.id)) throw new CutCollectionError(`El crédito ${credit.folio} está duplicado.`);
    ids.add(credit.id);
    if (["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"].includes(credit.state.toUpperCase())) continue;
    if (credit.settledAt && new Date(credit.settledAt).getTime() < start) continue;
    if (!credit.plan.planCapitalVigente && ((!credit.plan.fechaPrimerPago && !credit.plan.fechaProximoPago) || !(Number(credit.plan.montoCredito) > 0))) continue;
    const current = allocation({ ...credit, plan: {
      ...credit.plan, fechaProximoPago: null,
      fechaPrimerPago: credit.plan.fechaPrimerPago || credit.plan.fechaProximoPago,
    } }, asOf);
    const due = current.plan.installments.filter(row => !row.eliminada && row.valorProgramado > 0 && row.fechaVencimiento === cutDate);
    if (!due.length) continue;
    const notes: string[] = [];
    if (credit.plan.settled) notes.push("Crédito finalizado: se muestra solo efectivo recibido; una condonación no se cuenta como recaudo ni la diferencia como saldo exigible.");
    if (current.unallocated) notes.push(`Hay ${money(current.unallocated)} de recaudos sin cupo en el cronograma; no se incluyen en el cumplimiento.`);
    const seedSources = (current.capital?.abonosAlCorte || []).map(entry => current.payments.get(entry.id)!);
    const beforeCut = (payment: CutPayment) => new Date(payment.paidAt).getTime() < start;
    for (const payment of current.payments.values()) {
      if (!Number.isFinite(new Date(payment.paidAt).getTime())) throw new CutCollectionError(`El crédito ${credit.folio} tiene un recaudo sin fecha válida.`);
    }
    const seedAllBefore = seedSources.length > 0 && seedSources.every(beforeCut);
    const seedAllAfter = seedSources.length > 0 && seedSources.every(payment => !beforeCut(payment));
    // Other cohorts only describe receipts since this cut began, never their
    // all-time collection. A mixed-date capital aggregate cannot be dated by ID.
    const afterAmount = (numero: number) => {
      const assigned = [...(current.assigned.get(numero) || [])].reduce((sum, [id, value]) => sum + (beforeCut(current.payments.get(id)!) ? 0 : value), 0);
      return assigned + (seedAllAfter ? current.seed.get(numero) || 0 : 0);
    };
    let previous = 0;
    let future = 0;
    for (const installment of current.plan.installments) {
      if (installment.eliminada) continue;
      if (installment.fechaVencimiento < cutDate) previous += afterAmount(installment.numero);
      if (installment.fechaVencimiento > cutDate) future += afterAmount(installment.numero);
    }
    for (const installment of due) {
      const assigned = current.assigned.get(installment.numero) || new Map<number, number>();
      const seed = current.seed.get(installment.numero) || 0;
      const expected = cents(installment.valorProgramado);
      const received = seed + [...assigned.values()].reduce((sum, value) => sum + value, 0);
      if (received !== cents(installment.valorAbonado) || received > expected) throw new CutCollectionError(`El recaudo del crédito ${credit.folio} no concilia con su cuota.`);
      const pending = Math.max(0, expected - received);
      const prior = (seedAllBefore ? seed : 0) + [...assigned].reduce((sum, [id, value]) => sum + (beforeCut(current.payments.get(id)!) ? value : 0), 0);
      const unclassified = !seedAllBefore && !seedAllAfter ? seed : 0;
      const payments = [...assigned].map(([id, value]) => {
        const payment = current.payments.get(id)!;
        return { id, paidAt: payment.paidAt, createdAt: payment.createdAt, method: payment.method,
          state: payment.state, amount: payment.value, appliedBefore: beforeCut(payment) ? money(value) : 0,
          appliedNow: money(value), received: money(value), previous: beforeCut(payment) };
      });
      const sourcePayments = seed ? seedSources.map(payment => ({ id: payment.id, paidAt: payment.paidAt,
        createdAt: payment.createdAt, method: payment.method, state: payment.state, amount: payment.value })) : [];
      const rowNotes = [...notes];
      if (seed) rowNotes.push("El plan de capital conserva efectivo conciliado por cuota; los recibos fuente no tienen una distribución individual y no se suman nuevamente.");
      if (unclassified) rowNotes.push("Parte del recibido está conciliado por cuota, pero mezcla fechas anteriores y posteriores al corte sin distribución individual; no se clasifica como anticipo.");
      rows.push({ key: `${credit.id}:${installment.numero}`, creditId: credit.id, installment: installment.numero,
        clientName: credit.clientName, document: credit.document, folio: credit.folio,
        aliadoId: credit.aliadoId, aliado: credit.aliado, sedeId: credit.sedeId, sede: credit.sede,
        dueDate: cutDate, installmentAmount: money(expected), expected: money(expected), received: money(received),
        pending: money(pending), priorPayments: money(prior), priorReversals: 0, unclassifiedReceived: money(unclassified), reconciledReceived: money(seed),
        lastPaymentAt: payments.map(payment => payment.paidAt).sort().at(-1) || null,
        status: pending === 0 ? "pagado" : received > 0 ? "parcial" : "pendiente",
        payments, sourcePayments, warning: rowNotes.length ? rowNotes.join(" ") : null,
        previousRecovery: money(previous), futureAdvances: money(future) });
      for (const note of rowNotes) warnings.add(`${credit.folio}: ${note}`);
    }
  }
  const summary = summarizeCutRows(rows);
  return { rows, previousRecovery: summary.previousRecovery, futureAdvances: summary.futureAdvances, warnings: [...warnings] };
}

/** Current collection totals are not historical snapshots. Payment deletion and
 * schedule changes prevent certifying the same historical age for every loan. */
export function buildCutAutomaticAnalysis(credits: CutCredit[], filters: CutFilters, asOf: string): CutAutomaticAnalysis {
  const cutDate = calendar(`${filters.year}-${String(filters.month).padStart(2, "0")}-${String(filters.day).padStart(2, "0")}`);
  if (![2, 17].includes(filters.day)) throw new CutCollectionError("El corte debe ser 02 o 17.");
  const instant = new Date(asOf);
  if (!Number.isFinite(+instant)) throw new CutCollectionError("La fecha de consulta es inválida.");
  if (new Set(credits.map(credit => credit.id)).size !== credits.length) throw new CutCollectionError("Hay créditos duplicados en la consulta.");
  const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit" }).format(instant);
  const age = (date: string) => Math.round((Date.parse(`${localDay}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000);
  const dates = [cutDate];
  while (dates.length < 3) {
    const [year, month, day] = dates.at(-1)!.split("-").map(Number);
    dates.push(new Date(Date.UTC(year, month - (day === 2 ? 2 : 1), day === 2 ? 17 : 2)).toISOString().slice(0, 10));
  }
  const warnings = new Set<string>();
  const currentRows = new Map<number, CutRow[]>();
  const currentFpd3 = new Map<number, CutRiskMetric>();
  const riskFailures = new Set<number>();
  let hasSettlement = false;
  const cuts = dates.map(date => {
    const rows: CutRow[] = [];
    const earlyRisk = measureEarlyRisk([], date, asOf);
    let unavailableCredits = 0;
    for (const credit of credits) {
      try {
        const calculated = buildDirectCutRows([credit], date, asOf);
        rows.push(...calculated.rows);
        if (date === cutDate) {
          currentRows.set(credit.id, calculated.rows);
          if (calculated.rows.length && (credit.plan.settled || credit.settledAt)) hasSettlement = true;
        }
      } catch {
        // Do not present the sum of only the reconcilable loans as a full total.
        unavailableCredits++;
      }
      let metrics: CutRiskMetric[];
      try { metrics = measureEarlyRisk([credit], date, asOf); }
      catch {
        riskFailures.add(credit.id);
        metrics = earlyRisk.map(metric => ({ label: metric.label, cases: 0, eligible: 0, pending: 0, unavailable: 1 }));
      }
      for (const [index, metric] of metrics.entries()) {
        for (const field of ["cases", "eligible", "pending", "unavailable"] as const) earlyRisk[index][field] += metric[field];
      }
      if (date === cutDate) currentFpd3.set(credit.id, metrics[0]);
    }
    if (unavailableCredits) warnings.add(`Corte ${date}: no fue posible conciliar ${unavailableCredits} crédito(s). No se presenta un total parcial como recaudo completo.`);
    return { cutDate: date, ageDays: age(date), summary: unavailableCredits ? null : summarizeCutRows(rows), earlyRisk, unavailableCredits };
  });
  if (riskFailures.size) warnings.add(`No fue posible reconstruir el riesgo de ${riskFailures.size} crédito(s); se informan como no disponibles, sin convertirlos en riesgo cero.`);
  if (hasSettlement) warnings.add("La diferencia de recaudo de créditos con paz y salvo permanece en el corte, pero no se incluye en el saldo en créditos sin paz y salvo.");
  const priorities: CutAutomaticAnalysis["priorities"] = { allies: [], sites: [] };
  if (cuts[0].unavailableCredits) {
    warnings.add("La priorización por saldo está deshabilitada porque el corte consultado tiene créditos sin conciliar.");
  } else {
    type Group = { identity: Pick<CutAnalysisPriority, "id" | "name" | "aliadoId" | "aliado">; rows: CutRow[]; openRows: CutRow[]; fpd3: CutRiskMetric };
    const allies = new Map<number | null, Group>();
    const sites = new Map<number, Group>();
    const group = <K extends number | null>(groups: Map<K, Group>, id: K, identity: Group["identity"]) => {
      let value = groups.get(id);
      if (!value) {
        value = { identity, rows: [], openRows: [], fpd3: { label: "DPF 3", cases: 0, eligible: 0, pending: 0, unavailable: 0 } };
        groups.set(id, value);
      }
      return value;
    };
    for (const credit of credits) {
      const rows = currentRows.get(credit.id) || [];
      const fpd3 = currentFpd3.get(credit.id)!;
      if (!rows.length && !(fpd3.eligible || fpd3.pending || fpd3.unavailable)) continue;
      for (const target of [
        group(allies, credit.aliadoId, { id: credit.aliadoId, name: credit.aliado }),
        group(sites, credit.sedeId, { id: credit.sedeId, name: credit.sede, aliadoId: credit.aliadoId, aliado: credit.aliado }),
      ]) {
        target.rows.push(...rows);
        if (!credit.plan.settled && !credit.settledAt) target.openRows.push(...rows);
        for (const field of ["cases", "eligible", "pending", "unavailable"] as const) target.fpd3[field] += fpd3[field];
      }
    }
    const rank = (groups: Iterable<Group>): CutAnalysisPriority[] => [...groups].map(({ identity, rows, openRows, fpd3 }) => {
      const summary = summarizeCutRows(rows);
      return { ...identity, expected: summary.expected, received: summary.received, pending: summary.pending,
        collectiblePending: summarizeCutRows(openRows).pending, creditsCount: summary.creditsCount, pendingClients: summary.pendingClients,
        fpd3, fpd3Rate: fpd3.eligible ? fpd3.cases / fpd3.eligible * 100 : null };
    }).sort((a, b) => b.collectiblePending - a.collectiblePending || b.fpd3.cases - a.fpd3.cases || a.name.localeCompare(b.name, "es") || (a.id ?? 0) - (b.id ?? 0));
    priorities.allies = rank(allies.values());
    priorities.sites = rank(sites.values());
  }
  return { ok: true, cutDate, asOf, filters: { ...filters, status: "todos" },
    collectionBasis: { mode: "current_accumulated", sameAgeAvailable: false, referenceAgeDays: age(cutDate) >= 0 ? age(cutDate) : null, reason: "NO_COMPLETE_HISTORICAL_LEDGER" },
    cuts, priorities, warnings: [...warnings] };
}
