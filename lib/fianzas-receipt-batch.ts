import { compareFianzaReceipts, type FianzaEvidence } from "@/lib/fianzas-evidence";
import type { FianzaHistorical, FianzaHistoricalRow } from "./fianzas-historical";

const header = ["Credito", "Abono", "Fecha", "ValorCOP", "Referencia", "Capital", "Interes",
  "Fianza", "Seguro", "Otros", "Cruce", "ValorCruce"];
const batchLimit = 2_000;

function pesos(cents: number) {
  const digits = String(cents).padStart(3, "0");
  return digits.slice(0, -2) + "," + digits.slice(-2);
}

// Copy only the facts needed to locate a receipt. Never suggest its breakdown
// from the amounts being audited, or copy free text from the source.
export function receiptTemplate(rows: readonly FianzaHistoricalRow[], receipts: readonly FianzaEvidence[]) {
  const done = new Set(receipts.map(item => item.paymentId));
  const lines = [header.join("\t")];
  let pending = 0, unavailable = 0;
  for (const row of rows) {
    for (const p of row.payments) {
      if (done.has(p.id)) continue;
      if (!Number.isSafeInteger(row.id) || row.id <= 0 || !Number.isSafeInteger(p.id) || p.id <= 0 ||
          !Number.isSafeInteger(p.amount) || p.amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(p.day)) {
        unavailable++;
        continue;
      }
      pending++;
      if (pending <= batchLimit) lines.push([row.id, p.id, p.day, pesos(p.amount)].join("\t") + "\t".repeat(8));
    }
  }
  return { pending, unavailable, count: lines.length - 1, tsv: pending ? lines.join("\r\n") : "" };
}

// The extra amount column is a cross-check, never a source for any component.
// Accept the original 9/11-column format as well as the headed template.
export function compareReceiptBatch(history: FianzaHistorical, previous: readonly FianzaEvidence[],
  input: string, onlyCredit?: number) {
  if (input.length > 500_000) throw new Error("Compara hasta 500.000 caracteres por lote.");
  if (!/^\uFEFF?Credito\t/i.test(input)) return compareFianzaReceipts(history, previous, input, onlyCredit);
  const [first, ...rows] = input.replace(/^\uFEFF/, "").split(/\r?\n/);
  while (rows.at(-1) === "") rows.pop();
  if (first !== header.join("\t") && first !== header.slice(0, 10).join("\t")) {
    throw new Error("Fila 1 · Conserva el encabezado y el orden original de la plantilla.");
  }
  if (!rows.length || rows.length > batchLimit) throw new Error("Incluye de 1 a 2.000 abonos debajo del encabezado.");
  const expected = new Map(history.rows.flatMap(row => row.payments.map(p => [p.id, p.amount] as const)));
  const normalized = rows.map((row, i) => {
    const fields = row.split("\t").map(field => field.trim());
    const prefix = "Fila " + (i + 2) + " · ";
    if (fields.length !== 10 && fields.length !== 12) throw new Error(prefix + "Verifica las columnas de la plantilla.");
    const [credit, payment, day, value, ...details] = fields;
    const amount = expected.get(Number(payment));
    if (!amount || !/^(0|[1-9]\d{0,13})([.,]\d{1,2})?$/.test(value)) {
      throw new Error(prefix + "Verifica el abono y su valor en pesos sin separadores de miles.");
    }
    const [integer, decimal = ""] = value.split(/[.,]/);
    if (integer + "," + decimal.padEnd(2, "0") !== pesos(amount)) {
      throw new Error(prefix + "El valor del abono difiere del corte.");
    }
    if (!details[6] && !details[7]) details.length = 6;
    else if (!details[6] || !details[7]) throw new Error(prefix + "Completa el código y el importe del cruce de aliado.");
    return [credit, payment, day, ...details].join("\t");
  });
  try {
    return compareFianzaReceipts(history, previous, normalized.join("\n"), onlyCredit);
  } catch (error) {
    // Account for the spreadsheet header in the original parser's row numbers.
    if (!error || typeof error !== "object" || !("message" in error) || typeof error.message !== "string") throw error;
    throw new Error(error.message.replace(/^Fila (\d+) · /, (_, n) => "Fila " + (Number(n) + 1) + " · "));
  }
}
