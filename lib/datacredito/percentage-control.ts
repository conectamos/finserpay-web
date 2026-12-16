/** The nth slot is granted exactly when ceil(n * p / 100) increases.
 * Taking n modulo 100 first also works beyond Number.MAX_SAFE_INTEGER. */
export function permitsInquiry(position: bigint, percent: number) {
  if (position < BigInt(1) || !Number.isInteger(percent) || percent < 0 || percent > 100) {
    throw new RangeError("INVALID_PERCENTAGE_SLOT");
  }
  const prior = Number((position - BigInt(1)) % BigInt(100));
  return Math.ceil((prior + 1) * percent / 100) > Math.ceil(prior * percent / 100);
}

export type ControlSettings = {
  enabled: boolean;
  queryPercentage: number;
  unitPriceCop: string | null;
  version: number;
  sequenceVersion: number;
};

export type PercentageChange = Pick<ControlSettings, "enabled" | "queryPercentage"> & {
  // El panel omite este campo. Los clientes anteriores pueden enviarlo explícitamente.
  unitPriceCop?: string | null;
  expectedVersion: number;
  mutationId: string;
  reason: string;
};

export function parseChange(value: unknown): PercentageChange | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { enabled, queryPercentage, unitPriceCop, expectedVersion, mutationId, reason, confirmZero } =
    value as Record<string, unknown>;
  if (typeof enabled !== "boolean" || typeof queryPercentage !== "number" ||
      !Number.isInteger(queryPercentage) || queryPercentage < 0 || queryPercentage > 100 ||
      (enabled && !queryPercentage && confirmZero !== true) ||
      typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0 ||
      typeof mutationId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(mutationId) ||
      typeof reason !== "string" || !reason.trim() || reason.length > 240 ||
      (unitPriceCop !== undefined && unitPriceCop !== null && (typeof unitPriceCop !== "string" || !/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(unitPriceCop)))) return null;
  const change: PercentageChange = { enabled, queryPercentage, expectedVersion, mutationId, reason: reason.trim() };
  if (unitPriceCop !== undefined) change.unitPriceCop = unitPriceCop === null ? null : Number(unitPriceCop).toFixed(2);
  return change;
}

export function nextSettings(current: ControlSettings, change: PercentageChange): ControlSettings {
  const restart = current.enabled !== change.enabled || current.queryPercentage !== change.queryPercentage;
  const unitPriceCop = change.unitPriceCop === undefined ? current.unitPriceCop : change.unitPriceCop;
  if (!restart && current.unitPriceCop === unitPriceCop) return current;
  return { enabled: change.enabled, queryPercentage: change.queryPercentage, unitPriceCop,
    version: current.version + 1, sequenceVersion: restart ? current.version + 1 : current.sequenceVersion };
}
