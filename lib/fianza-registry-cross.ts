export type ClaimPortfolioCross = {
  batchId: string;
  asOf: string;
  rows: {
    credit: string;
    linked: boolean;
    number: string | null;
    portfolioDays: number | null;
    portfolioBalance: number | null;
    portfolioOverdue: number | null;
    verifiedCapital: number | null;
    informativeCapital: number | null;
    status: string;
    notes: string[];
  }[];
};

function nonNegative(value: unknown) {
  return value === null || typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function checkClaimPortfolioCross(value: unknown, batchId: string, credits: readonly string[]): ClaimPortfolioCross {
  const cross = value as Partial<ClaimPortfolioCross> | null;
  if (!cross || cross.batchId !== batchId || typeof cross.asOf !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(cross.asOf) ||
      !Number.isFinite(Date.parse(cross.asOf)) || !Array.isArray(cross.rows) || cross.rows.length !== credits.length) {
    throw new Error("El cruce no corresponde al lote o al corte.");
  }
  const remaining = new Set(credits);
  const rows = cross.rows.map(row => {
    if (!row || !remaining.delete(row.credit) || typeof row.linked !== "boolean" ||
        (row.number !== null && !/^\d{1,20}$/.test(row.number)) ||
        ![row.portfolioDays, row.portfolioBalance, row.portfolioOverdue, row.verifiedCapital, row.informativeCapital].every(nonNegative) ||
        (!row.linked && [row.number, row.portfolioDays, row.portfolioBalance, row.verifiedCapital, row.informativeCapital, row.portfolioOverdue]
          .some(v => v !== null)) ||
        (row.verifiedCapital !== null && (row.portfolioBalance === null || row.verifiedCapital > row.portfolioBalance)) ||
        typeof row.status !== "string" || row.status.length > 120 || !Array.isArray(row.notes) || row.notes.length > 16 ||
        row.notes.some(note => typeof note !== "string" || note.length > 300)) {
      throw new Error("Hay observaciones de Cartera que no concilian con el lote.");
    }
    const { credit, linked, number, portfolioDays, portfolioBalance, portfolioOverdue, verifiedCapital, informativeCapital, status, notes } = row;
    return { credit, linked, number, portfolioDays, portfolioBalance, portfolioOverdue, verifiedCapital, informativeCapital, status, notes };
  });
  return { batchId, asOf: cross.asOf, rows };
}
