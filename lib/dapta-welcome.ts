import { isMetaAutomationConfigured, sendMetaAutomation, whatsAppAutomationProvider, type MetaAutomationSender } from "./whatsapp-automation-provider";
import { FINSER_WELCOME_PLAN_V2_TEMPLATE, selectedWelcomePlanTemplate } from "./whatsapp-automation-meta-config";

type CreditWelcome = {
  creditId: number;
  phone: string | null | undefined;
  name: string;
};

type WelcomeResult = "disabled" | "invalid_contact" | "pending_authority" | "permission_requested" | "accepted" | "failed" | "unknown";

function hasDaptaExecutionError(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasDaptaExecutionError);
  const record = value as Record<string, unknown>;
  const error = record.error;
  if (
    (typeof error === "string" && error.trim() !== "") ||
    error === true ||
    (error && typeof error === "object" && Object.keys(error).length > 0)
  ) return true;
  return Object.values(record).some(hasDaptaExecutionError);
}

export function normalizeColombianMobile(value: string | null | undefined) {
  const digits = String(value || "").replace(/\D/g, "");
  const phone = digits.length === 10 && digits.startsWith("3") ? `57${digits}` : digits;
  return /^573\d{9}$/.test(phone) ? phone : null;
}

export async function sendDaptaWelcome(
  credit: CreditWelcome,
  options: {
    enabled?: boolean;
    webhookUrl?: string;
    fetcher?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    sendMeta?: MetaAutomationSender;
  } = {},
): Promise<WelcomeResult> {
  const env = { ...(options.env ?? process.env) };
  const provider = whatsAppAutomationProvider(env);
  const enabled = options.enabled ?? env.DAPTA_BIENVENIDA_ENABLED === "true";
  const webhookUrl = options.webhookUrl ?? env.DAPTA_BIENVENIDA_WEBHOOK_URL;
  if (!enabled || !provider || (provider === "dapta" && !webhookUrl)) return "disabled";
  const planTemplate = selectedWelcomePlanTemplate(env);
  if (!planTemplate || (planTemplate === FINSER_WELCOME_PLAN_V2_TEMPLATE && provider !== "meta")) return "disabled";

  const phone = normalizeColombianMobile(credit.phone);
  const name = credit.name.trim().slice(0, 100);
  if (!phone || !name || !Number.isSafeInteger(credit.creditId) || credit.creditId < 1) return "invalid_contact";
  if (provider === "meta") {
    if (!isMetaAutomationConfigured(env, "bienvenida")) return "disabled";
    try {
      // Both normal credit origination and the individual-import entrypoint
      // already call this function only after a successful credit commit.
      if (planTemplate === FINSER_WELCOME_PLAN_V2_TEMPLATE && !isMetaAutomationConfigured(env, planTemplate)) return "disabled";
      if ((!options.sendMeta || planTemplate === FINSER_WELCOME_PLAN_V2_TEMPLATE) && isMetaAutomationConfigured(env, planTemplate)) {
        const { tryNativeCreditWelcome } = await import("./finser-native-welcome-authority");
        const planned = await tryNativeCreditWelcome(credit.creditId, env, options.fetcher, undefined, planTemplate);
        if (planned !== "unavailable") return planned;
        if (planTemplate === FINSER_WELCOME_PLAN_V2_TEMPLATE) return "pending_authority";
      }
      const result = await (options.sendMeta ?? sendMetaAutomation)({
        operationKey: `bienvenida:credito:${credit.creditId}`, template: "bienvenida", phone, body: [name],
      }, { env, fetcher: options.fetcher });
      return result.status;
    } catch {
      // The durable native outbox owns reconciliation. Never try Dapta after an
      // uncertain Meta call, nor turn an uncertain outcome into a fresh intent.
      return "unknown";
    }
  }

  // The URL contains Dapta's webhook credential. Never include it in logs.
  let url: URL;
  try {
    url = new URL(webhookUrl!);
  } catch {
    return "failed";
  }
  if (url.protocol !== "https:" || url.hostname !== "api.dapta.ai") return "failed";

  try {
    const response = await (options.fetcher ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credito_id: String(credit.creditId),
        telefono: phone,
        nombre: name,
      }),
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!response.ok) return "failed";
    // Dapta can return HTTP 200 even when a flow node failed. Keep response
    // contents private; acceptance by the webhook is not delivery by WhatsApp.
    const payload: unknown = await response.json().catch(() => null);
    return hasDaptaExecutionError(payload) ? "failed" : "accepted";
  } catch {
    return "failed";
  }
}
