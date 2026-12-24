import type { FianzaHistoricalRow, FianzaHistorical } from "./fianzas-historical";

// A receipt comparison is a local assertion. It never replaces the collection ledger.
export type FianzaEvidence = {
  creditId: number;
  paymentId: number;
  day: string;
  reference: string;
  capital: number;
  interest: number;
  surety: number;
  insurance: number;
  other: number;
  settlement: string | null;
};

function parseCOP(raw: string) {
  if (!/^(0|[1-9]\d{0,13})([.,]\d{1,2})?$/.test(raw)) return NaN;
  const [pesos, cents = ""] = raw.split(/[.,]/);
  return Number(pesos) * 100 + Number(cents.padEnd(2, "0"));
}

function parseId(raw: string) {
  return /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : NaN;
}

function validCode(value: string) {
  return /^[A-Z0-9][A-Z0-9._/-]{1,47}$/.test(value);
}

// Accept tab-separated rows from a spreadsheet or semicolon-separated text.
// One operation per receipt. A single settlement may cover multiple receipts.
export function compareFianzaReceipts(history: FianzaHistorical, previous: readonly FianzaEvidence[],
  input: string, onlyCredit?: number): FianzaEvidence[] {
  if (!input.trim() || input.length > 500_000) throw new Error("Ingresa un lote de hasta 500.000 caracteres.");
  const lines = input.trimEnd().split(/\r?\n/);
  if (lines.length > 2000) throw new Error("Compara como máximo 2.000 abonos por lote.");
  const payments = new Map(history.rows.flatMap(c => c.payments.map(p => [p.id, { id: c.id, p }] as const)));
  const receipts = new Map(previous.map(item => [item.paymentId, item]));
  const references = new Map(previous.map(item => [item.reference, item.paymentId]));
  const result = [...previous];
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    const error = (message: string) => new Error("Fila " + (i + 1) + " · " + message);
    const fields = line.split(line.includes("\t") ? "\t" : ";").map(x => x.trim());
    if (fields.length !== 9 && fields.length !== 11) throw error("Se esperan 9 campos o 11 con el cruce de aliado.");
    const [credit, payment, day, code, ...parts] = fields;
    const creditId = parseId(credit);
    const paymentId = parseId(payment);
    const found = payments.get(paymentId);
    if (!found || found.id !== creditId || (onlyCredit !== undefined && onlyCredit !== creditId)) {
      throw error("Verifica los ID del crédito y del abono en este corte.");
    }
    if (!found.p.day || day !== found.p.day) throw error("La fecha no coincide con la del abono en Bogotá.");
    const reference = code.toUpperCase();
    if (!validCode(reference) || (references.has(reference) && references.get(reference) !== paymentId)) {
      throw error("Usa un código de recibo único de 2 a 48 caracteres, sin espacios.");
    }
    const amounts = parts.slice(0, 5).map(parseCOP);
    const total = amounts.reduce((n, v) => n + v, 0);
    if (!Number.isSafeInteger(total) || total <= 0 || total !== found.p.amount) {
      throw error("Los cinco conceptos deben sumar el abono al centavo. Escribe pesos sin miles y hasta dos decimales.");
    }
    const [capital, interest, surety, insurance, other] = amounts;
    const settlement = parts[5]?.toUpperCase() || null;
    if (fields.length === 11 && (!settlement || !validCode(settlement) || !found.p.allyPending ||
        parseCOP(parts[6]) !== found.p.amount)) {
      throw error("Verifica la referencia y el importe del cruce. Solo aplica a abonos pendientes de aliado.");
    }
    const current = { creditId, paymentId, day, reference, capital, interest, surety, insurance, other, settlement };
    const prior = receipts.get(paymentId);
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(current)) throw error("Ya existe una comparación distinta para este abono.");
      continue;
    }
    receipts.set(paymentId, current);
    references.set(reference, paymentId);
    result.push(current);
  }
  return result;
}

export function comparisonForCredit(row: FianzaHistoricalRow, items: readonly FianzaEvidence[]) {
  const sum = items.reduce((n, e) => n + e.surety, 0);
  const complete = !!items.length && items.length === row.payments.length;
  return {
    complete, sum,
    count: items.length,
    settlements: items.filter(e => e.settlement).length,
    difference: complete ? sum - row.documented - row.estimated : null,
  };
}
