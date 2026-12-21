import "server-only";

import {
  createCreditWelcomeRecordingArchiveStore,
} from "./credit-welcome-recording-archive-store";
import {
  createDaptaWelcomeRecordingProvider,
  DaptaWelcomeRecordingProviderError,
} from "./dapta-welcome-recording-provider";

const MINUTE = 60_000;
const START_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const AGENT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Provider = ReturnType<typeof createDaptaWelcomeRecordingProvider>;
type Store = ReturnType<typeof createCreditWelcomeRecordingArchiveStore>;

type ImportOptions = {
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  provider?: Provider;
  store?: Store;
};

function startAtFromEnv(value: string | undefined): Date | null {
  if (!value || !START_DATE.test(value)) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;

  const normalized = value.includes(".") ? value : value.slice(0, -1) + ".000Z";
  return parsed.toISOString() === normalized ? parsed : null;
}

function correctionWait(attempts: number) {
  const minutes = [5, 15, 30, 60, 120, 240, 480, 720];
  return minutes[Math.min(Math.max(0, attempts - 1), minutes.length - 1)] * MINUTE;
}

function retryDelay(error: DaptaWelcomeRecordingProviderError, attempts: number, now: number) {
  switch (error.code) {
    case "AUTHENTICATION":
    case "CONFIGURATION":
      return 60 * MINUTE;
    case "RATE_LIMITED":
      return Math.max(5 * MINUTE, (error.retryAt ?? now) - now);
    case "CALL_NOT_FOUND":
    case "RECORDING_NOT_READY":
      return correctionWait(attempts);
    default:
      return Math.min(60, 2 ** Math.min(attempts, 6)) * MINUTE;
  }
}

/** Process one durable claim. The store coordinates the request budget across replicas. */
export async function runCreditWelcomeRecordingImport(options: ImportOptions = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? (() => new Date());
  if (env.DAPTA_WELCOME_RECORDINGS_ENABLED !== "true") return "disabled" as const;

  const startAt = startAtFromEnv(env.DAPTA_WELCOME_RECORDINGS_START_AT);
  const expectedAgentId = env.DAPTA_WELCOME_VOICE_AGENT_ID?.trim();
  if (!startAt || !expectedAgentId || !AGENT_UUID.test(expectedAgentId)) return "not_configured" as const;

  const provider = options.provider ?? createDaptaWelcomeRecordingProvider({ env, now: () => now().getTime() });
  if (!provider.status().configured) return "not_configured" as const;

  const store = options.store ?? createCreditWelcomeRecordingArchiveStore((await import("./prisma")).default, { now });
  const claim = await store.claim({ startAt, now: now() });
  if (!claim) return "idle" as const;
  const { eventId, creditId, providerCallId } = claim;
  const call = { eventId, creditId, providerCallId, expectedAgentId };
  const waitForApproval = async () => {
    await store.reschedule(claim, {
      nextAttemptAt: new Date(now().getTime() + correctionWait(claim.attempts)),
      code: "GOAL_NOT_APPROVED",
    });
    return "deferred" as const;
  };

  try {
    if ((await provider.readCall(call)).status !== "approved") return await waitForApproval();
    const file = await provider.download({ providerCallId });
    // Manual corrections can land after the first check and before the file arrives.
    if ((await provider.readCall(call)).status !== "approved") return await waitForApproval();
    const saved = await store.archive(claim, file);
    return saved ? "archived" as const : "stale_claim" as const;
  } catch (error) {
    if (!(error instanceof DaptaWelcomeRecordingProviderError)) throw error;
    if (error.code === "CORRELATION" || error.code === "INVALID_MEDIA" || error.code === "INVALID_RESPONSE") {
      await store.stop(claim, error.code);
      return "rejected" as const;
    }
    const observedAt = now().getTime();
    await store.reschedule(claim, {
      nextAttemptAt: new Date(observedAt + retryDelay(error, claim.attempts, observedAt)),
      code: error.code,
    });
    if (error.code === "AUTHENTICATION" || error.code === "CONFIGURATION") return "provider_auth_blocked" as const;
    return "deferred" as const;
  }
}
