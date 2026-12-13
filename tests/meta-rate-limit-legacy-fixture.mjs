// Existing transport suites isolate their previous Graph contracts. Durable
// cooldown behavior is exercised separately with the real database-backed guard.
export const unrestrictedMetaRateLimitFixture = Object.freeze({
  assertAllowed: async () => undefined,
  observe: async () => ({ limited: false, retryAt: null }),
});
