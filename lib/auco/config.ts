type Settings = Record<string, string | undefined>;
export const origin = "https://finserpay.com";
export const webhook = origin + "/api/auco/webhook";

export function productionAucoEnabled(env: Settings = process.env) {
  return typeof window === "undefined" && env.NODE_ENV === "production" &&
    env.RAILWAY_ENVIRONMENT_NAME === "production" && env.RAILWAY_SERVICE_NAME === "finserpay-web" &&
    env.AUCO_STAGE_ENABLED !== "true" && env.AUCO_PRODUCTION_ENABLED === "true" &&
    env.AUCO_PRODUCTION_WEBHOOKS_ENABLED === "true" && env.AUCO_PRODUCTION_WEBHOOK_URL === webhook;
}

export function productionKeys(env: Settings = process.env) {
  const { AUCO_PRODUCTION_PRIVATE_KEY: prk, AUCO_PRODUCTION_PUBLIC_KEY: puk,
    AUCO_PRODUCTION_CREATOR: creator, AUCO_PRODUCTION_WEBHOOK_SECRET: secret,
    AUCO_PRODUCTION_STORAGE_KEY: storage, AUCO_PRODUCTION_COMPANY_SHA256: company } = env;
  if (!productionAucoEnabled(env) || !puk || !prk || !creator || !secret || !storage || !company ||
      !/^puk_[A-Za-z0-9_-]{16,400}$/.test(puk) || !/^prk_[A-Za-z0-9_-]{16,400}$/.test(prk) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(creator) || !/^[a-f0-9]{64}$/.test(company) ||
      !/^[A-Za-z0-9_-]{43}$/.test(secret) || !/^[A-Za-z0-9_-]{43}$/.test(storage) || storage === secret ||
      Buffer.from(storage,"base64url").toString("base64url") !== storage ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error("AUCO_CONFIGURATION");
  // SDK credentials leave the backend. The organization read key must never
  // reach a customer phone, even if someone accidentally copies it here.
  const sdk=env.AUCO_PRODUCTION_SDK_PUBLIC_KEY;
  const whatsapp=env.AUCO_PRODUCTION_WHATSAPP_ENABLED==="true";
  if (sdk && (sdk===puk || !/^puk_[A-Za-z0-9_-]{32}$/.test(sdk))) throw Error("AUCO_SDK_SCOPE");
  if (!sdk && !whatsapp) throw Error("AUCO_SDK_SCOPE");
  return { puk, prk, creator, company, sdk, whatsapp };
}
