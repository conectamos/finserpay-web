import "server-only";
import type { AttentionDb } from "./atencion-storage";
import { attentionPhoneSql } from "./atencion-classification";
import { tryNativeCreditWelcome } from "./finser-native-welcome-authority";
import { FINSER_WELCOME_PLAN_V2_TEMPLATE, FINSER_WELCOME_PLAN_V3_TEMPLATE, isMetaAutomationConfigured, selectedWelcomePlanTemplate } from "./whatsapp-automation-meta-config";

type WelcomeDatabase = NonNullable<Parameters<typeof tryNativeCreditWelcome>[3]>;
type CandidateInput = { creditId?: number; afterId: number; limit: number };

/** The new persisted checklist is the recovery intent. A native reservation,
 * including an uncertain one, is never repeated or replaced. */
export async function listSignedCreditWelcomeCandidates(db: AttentionDb, input: CandidateInput) {
  return (await db.$queryRawUnsafe<{ id: number }[]>(`SELECT c.id FROM public."CreditHolderAuthorization" a
    JOIN public."Credito" c ON c.id=a."creditId"
    WHERE a.checklist#>'{choices,whatsappCredito}'='true'::jsonb
      AND c."pazYSalvoEmitidoAt" IS NULL AND c.estado='ENTREGABLE' AND c."deliverableReady"=true
      AND ${attentionPhoneSql("c")}=a."whatsappPhone"
      AND ($1::int IS NULL OR c.id=$1) AND c.id>$2
      AND NOT EXISTS(SELECT 1 FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."operationKey"='bienvenida:credito:'||c.id::text)
    ORDER BY c.id LIMIT $3`, input.creditId ?? null, input.afterId, input.limit)).map(row => row.id);
}

function configured(env: NodeJS.ProcessEnv) {
  const template = selectedWelcomePlanTemplate(env);
  return env.DAPTA_BIENVENIDA_ENABLED === "true" && !!env.DAPTA_ATTENTION_AGENT_CHANNEL_ID
    && (template === FINSER_WELCOME_PLAN_V2_TEMPLATE || template === FINSER_WELCOME_PLAN_V3_TEMPLATE)
    && isMetaAutomationConfigured(env, template)
    ? template : null;
}

export function createCreditWelcomePlanRunner(deps: {
  database: WelcomeDatabase; env?: NodeJS.ProcessEnv;
  list?: typeof listSignedCreditWelcomeCandidates; dispatch?: typeof tryNativeCreditWelcome;
}) {
  const env = { ...(deps.env ?? process.env) };
  let afterId = 0;
  return async (input: { creditId?: number; limit?: number } = {}) => {
    const template = configured(env);
    const report = { enabled: template !== null, accepted: 0, held: 0 };
    if (!template || (input.creditId !== undefined && (!Number.isSafeInteger(input.creditId) || input.creditId < 1))) return report;
    const limit = Number.isSafeInteger(input.limit) ? Math.max(1, Math.min(20, input.limit!)) : 5;
    const ids = await (deps.list ?? listSignedCreditWelcomeCandidates)(deps.database, { creditId: input.creditId, afterId: input.creditId ? 0 : afterId, limit });
    if (!input.creditId) afterId = ids.at(-1) ?? 0;
    for (const id of ids) {
      try {
        const status = await (deps.dispatch ?? tryNativeCreditWelcome)(id, env, undefined, deps.database, template, "signed-origination");
        if (status === "accepted") report.accepted++; else report.held++;
      } catch { report.held++; }
    }
    return report;
  };
}

type Worker = { timer?: ReturnType<typeof setInterval>; running: boolean; run?: ReturnType<typeof createCreditWelcomePlanRunner> };
const globals = globalThis as typeof globalThis & { creditWelcomePlanWorker?: Worker };
async function runner() {
  const worker = globals.creditWelcomePlanWorker ??= { running: false };
  if (!worker.run) {
    const { default: prisma } = await import("./prisma");
    worker.run = createCreditWelcomePlanRunner({ database: prisma });
  }
  return worker.run;
}
export async function dispatchCreditWelcomePlan(creditId: number) {
  if (!configured(process.env)) return;
  return (await runner())({ creditId, limit: 1 });
}

/** Resume pending signed credits without touching historical permission jobs. */
export function startCreditWelcomePlanWorker() {
  if (!configured(process.env)) return;
  const worker = globals.creditWelcomePlanWorker ??= { running: false };
  if (worker.timer) return;
  const tick = async () => {
    if (worker.running) return;
    worker.running = true;
    try { await (await runner())(); }
    catch { console.warn("[credit-welcome-plan] worker pending"); }
    finally { worker.running = false; }
  };
  worker.timer = setInterval(() => { void tick(); }, 30000);
  worker.timer.unref?.();
  void tick();
}
