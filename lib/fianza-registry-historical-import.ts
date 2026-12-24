import { createRegistry, validateRegistry, type ClaimSeed } from "./fianza-registry";
import { checkClaimPortfolioCross } from "./fianza-registry-cross";

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validCreditId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function totalCents(values: (number | null)[]) {
  const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  requireValid(Number.isSafeInteger(total), "El total de la cartera supera la precisión disponible.");
  return total;
}

export type HistoricalClaimsInput = { seed: unknown; registry: unknown; cross: unknown; selection: unknown };
export type HistoricalClaimIdentityMap = Readonly<Record<string, number>>;

// The package is the original frozen 44-credit cut. Its administrative
// history is replayed, and the later selection is used as historical evidence.
export function validateHistoricalClaimPackage(input: HistoricalClaimsInput) {
  const registry = validateRegistry(input.registry);
  const first = registry.history[0];
  const seed = createRegistry(input.seed as ClaimSeed, first.actor, first.at);
  const original = createRegistry(registry.batch, first.actor, first.at);
  requireValid(JSON.stringify(seed) === JSON.stringify(original), "El archivo de origen difiere del registro histórico.");

  const pending = registry.batch.lines.filter(line => line.status === "PENDIENTE_RADICACION");
  const excluded = registry.batch.lines.filter(line => line.status === "EXCLUIDO");
  requireValid(registry.batch.lines.length === 44 && pending.length === 43 && excluded.length === 1 &&
    registry.version === 1 && registry.history.length === 2 && registry.history[1].kind === "exclude",
    "El lote histórico debe conservar 43 pendientes y una exclusión registrada, sin radicaciones.");

  const cross = checkClaimPortfolioCross(input.cross, registry.batch.id, registry.batch.lines.map(line => line.credit));
  const normalizedCut = new Date(cross.asOf).toISOString();
  requireValid(cross.asOf === normalizedCut || cross.asOf === normalizedCut.replace(".000Z", "Z"),
    "La fecha de corte de Cartera es inválida.");
  const crossByFolio = new Map(cross.rows.map(row => [row.credit, row]));
  const fc = cross.rows.filter(row => row.credit.startsWith("FC-"));
  requireValid(fc.length === 2 && fc.every(row => row.linked && row.number === null) && cross.rows.every(row =>
    row.linked && (row.credit.startsWith("FC-") || row.number !== null &&
      row.credit.replace(/^0+/, "") === row.number.replace(/^0+/, ""))),
    "Los vínculos históricos de Cartera y SADMIN requieren revisión.");

  const excludedCross = crossByFolio.get(excluded[0].credit)!;
  requireValid(excludedCross.portfolioDays === 0 && excludedCross.portfolioBalance === 0 &&
    excludedCross.portfolioOverdue === 0 && excludedCross.verifiedCapital === 0,
    "El crédito excluido no concilia con el corte saldado.");
  const activeCross = pending.map(line => crossByFolio.get(line.credit)!);
  requireValid(activeCross.every(row => (row.portfolioDays ?? 0) > 0 && (row.portfolioBalance ?? 0) > 0 &&
    (row.portfolioOverdue ?? 0) > 0 && (row.verifiedCapital === null || row.verifiedCapital > 0)),
    "Hay créditos pendientes con saldo, mora o capital histórico incompatible.");

  const selection = input.selection;
  requireValid(record(selection) && selection.batchId === registry.batch.id && typeof selection.asOf === "string" &&
    Number.isFinite(Date.parse(selection.asOf)) && Date.parse(selection.asOf) >= Date.parse(cross.asOf) &&
    selection.rollback === "ROLLBACK" && Array.isArray(selection.rows) && selection.rows.length === pending.length &&
    Array.isArray(selection.selected) && selection.selected.length === 40 && new Set(selection.selected).size === 40,
    "La selección histórica no concilia con el lote pendiente y su corte de solo lectura.");
  const activeByFolio = new Map(pending.map(line => [line.credit, line]));
  const historicalIds = new Map<string, number>();
  for (const row of selection.rows) {
    requireValid(record(row) && typeof row.credit === "string" && validCreditId(row.creditId) && !historicalIds.has(row.credit),
      "La selección contiene identidades históricas inválidas o repetidas.");
    const line = activeByFolio.get(row.credit);
    const match = crossByFolio.get(row.credit);
    requireValid(line && match && line.row === row.row && row.number === match.number && row.portfolioDays === match.portfolioDays &&
      row.portfolioBalance === match.portfolioBalance && row.portfolioOverdue === match.portfolioOverdue,
      "La selección difiere de las observaciones de Cartera del corte histórico.");
    historicalIds.set(row.credit, row.creditId);
  }
  requireValid(selection.selected.every(folio => typeof folio === "string" && historicalIds.has(folio)),
    "La selección de 40 incluye créditos que no están pendientes.");
  const excludedId = Number(/(?:^|-)ID([1-9]\d*)$/.exec(excluded[0].exclusion?.reference ?? "")?.[1]);
  requireValid(validCreditId(excludedId), "La referencia histórica de exclusión requiere revisión.");
  historicalIds.set(excluded[0].credit, excludedId);
  requireValid(historicalIds.size === 44 && new Set(historicalIds.values()).size === 44,
    "Los identificadores históricos no corresponden a 44 créditos únicos.");

  return {
    registry,
    cross: { ...cross, asOf: normalizedCut, rows: registry.batch.lines.map(line => crossByFolio.get(line.credit)!) },
    historicalIds: Object.freeze(Object.fromEntries(historicalIds)) as HistoricalClaimIdentityMap,
    metadata: {
      batchId: registry.batch.id, originalCut: seed.batch.asOf, crossCut: normalizedCut, selectionCut: selection.asOf,
      version: registry.version, total: 44, pending: pending.length, excluded: excluded.length,
      linked: cross.rows.length, contractualFolios: fc.length, selected: selection.selected.length,
      historicalIdentityCandidates: historicalIds.size, verifiedIdentities: 0,
      capitalVerifiedCount: activeCross.filter(row => row.verifiedCapital !== null).length,
      capitalUnverifiedCount: activeCross.filter(row => row.verifiedCapital === null).length,
      capitalVerifiedCents: totalCents(activeCross.map(row => row.verifiedCapital)),
      portfolioBalanceCents: totalCents(activeCross.map(row => row.portfolioBalance)),
      portfolioOverdueCents: totalCents(activeCross.map(row => row.portfolioOverdue)),
    },
  };
}

// A separate authorized portfolio check must supply these identities. Matching
// the historical candidates alone does not certify current production data.
export function checkVerifiedHistoricalClaimIdentities(
  packageValue: ReturnType<typeof validateHistoricalClaimPackage>, confirmed: unknown,
): HistoricalClaimIdentityMap {
  requireValid(record(confirmed) && Object.keys(confirmed).length === packageValue.registry.batch.lines.length,
    "El mapa verificado debe cubrir todos los créditos del lote.");
  const verified = packageValue.registry.batch.lines.map(({ credit }) => {
    requireValid(Object.hasOwn(confirmed, credit) && validCreditId(confirmed[credit]) &&
      confirmed[credit] === packageValue.historicalIds[credit], "La identidad vigente difiere del cruce histórico.");
    return [credit, confirmed[credit]] as const;
  });
  return Object.freeze(Object.fromEntries(verified));
}
