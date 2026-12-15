export type CollectionComponents = {
  capital: number;
  interest: number;
  surety: number;
  insurance: number;
  other: number;
};

export const COLLECTION_COMPONENT_KEYS = ["capital", "interest", "surety", "insurance", "other"] as const;

export function emptyCollectionComponents(): CollectionComponents {
  return { capital: 0, interest: 0, surety: 0, insurance: 0, other: 0 };
}

export function collectionCents(value: unknown): number {
  if (value == null || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return NaN;
  const amount = Number(value);
  const cents = Math.round(amount * 100);
  return amount >= 0 && Number.isSafeInteger(cents) ? cents : NaN;
}

export function addCollectionComponents(target: CollectionComponents, addition: CollectionComponents): void {
  for (const key of COLLECTION_COMPONENT_KEYS) target[key] += addition[key];
}

export function sumCollectionComponents(parts: CollectionComponents): number {
  return COLLECTION_COMPONENT_KEYS.reduce((sum, key) => sum + parts[key], 0);
}

export function allocateCollectionCents(amountCents: number, weights: CollectionComponents): CollectionComponents {
  const total = sumCollectionComponents(weights);
  if (!Number.isSafeInteger(amountCents) || amountCents < 0 || amountCents > total ||
      !COLLECTION_COMPONENT_KEYS.every(key => Number.isSafeInteger(weights[key]) && weights[key] >= 0)) {
    throw new RangeError("El monto no concilia con la base del recaudo.");
  }
  const result = emptyCollectionComponents();
  if (!amountCents) return result;

  const denominator = BigInt(total);
  const ranked = COLLECTION_COMPONENT_KEYS.map(key => {
    const numerator = BigInt(amountCents) * BigInt(weights[key]);
    result[key] = Number(numerator / denominator);
    return { key, remainder: numerator % denominator };
  }).sort((left, right) => left.remainder > right.remainder ? -1 : left.remainder < right.remainder ? 1 : 0);
  const missing = amountCents - sumCollectionComponents(result);
  for (const { key } of ranked.slice(0, missing)) result[key] += 1;
  return result;
}
