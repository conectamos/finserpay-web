import { createHash, timingSafeEqual } from "node:crypto";

export const AUCO_WEBHOOK_URL = "https://finserpay.com/api/auco/webhook";
const LIMIT = 1024 * 1024;
const FACE = new Set(["APPROVED", "BLOCKED", "VALIDATED", "INVALIDATED"]);
const DOCUMENT = new Set(["CREATE", "NOTIFICATION", "FINISH", "REJECT", "REJECTED", "BLOCKED", "EXPIRED"]);
const NO_CODE = new Set(["BLOCKED", "REJECTED", "REJECT"]);
const RECEIVED = new Set(["CREATE", "NOTIFICATION", "FINISH", "APPROVED"]);
const reviewableGuardianSignals = new Set(["ALERT_FACE","ALERT_EMAIL_CHANGED","ALERT_PHONE_CHANGED","ALERT_EMAIL",
  "ALERT_PHONE","ALERT_DEVICE","ALERT_IP","ALERT_LOCATION"]);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const captureFailures = new Map([
  ["ERROR_IDENTIFICATION_NOT_DOCUMENT", ["ID_FRONT", "ID_BACK"]],
  ["ERROR_IDENTIFICATION_NOT_IDENTIFICATION", ["ID_FRONT"]],
  ["ERROR_PHOTO_NOT_FACE", ["FACE"]],
  ["ERROR_FACE_NOT_FOUND", ["FACE"]],
  ["ERROR_MULTIPLE_FACES", ["FACE"]],
]);

// A technical lock must remain a review. Give it a distinct idempotency key
// so a subsequent Guardian alert is never deduplicated as the same event.
export function captureBlockKey(hash: string, finished: boolean) {
  return sha("finser.auco.capture-block.v1:" + hash + ":" + (finished ? "1" : "0"));
}
export function manualFaceKey(hash: string) {
  return sha("finser.auco.manual-face.v1:" + hash);
}
export function guardianManualFaceKey(hash: string) {
  return sha("finser.auco.manual-face-alert.v1:" + hash);
}
type Json = Record<string, unknown>;
type Settings = Record<string, string | undefined>;

export type AucoNotice = {
  eventKey: string;
  kind: "veriface" | "document";
  processHash: string | null;
  status: string;
  finished: boolean | null;
  needsReview: boolean;
};

function isMap(item: unknown): item is Json {
  return !!item && typeof item === "object" && !Array.isArray(item);
}

const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);

function isCaptureError(value: unknown) {
  if (!isMap(value) || typeof value.key !== "string" || typeof value.error !== "string" ||
      Object.keys(value).some(key => key !== "key" && key !== "error")) return false;
  return captureFailures.get(value.error.toUpperCase())?.includes(value.key) === true;
}

function active(env: Settings) {
  return env.NODE_ENV === "production" && env.RAILWAY_ENVIRONMENT_NAME === "production" &&
    env.RAILWAY_SERVICE_NAME === "finserpay-web" && env.AUCO_STAGE_ENABLED !== "true" &&
    env.AUCO_PRODUCTION_ENABLED === "true" && env.AUCO_PRODUCTION_WEBHOOKS_ENABLED === "true" &&
    env.AUCO_PRODUCTION_WEBHOOK_URL === AUCO_WEBHOOK_URL;
}

function auth(header: string | null, secret: string) {
  if (!header || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(secret));
}

async function boundedBody(body: ReadableStream<Uint8Array> | null): Promise<string | null> {
  if (!body) throw Error("BODY");
  const reader = body.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > LIMIT) {
        void reader.cancel().catch(() => {});
        return null;
      }
      parts.push(Buffer.from(next.value));
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts));
  } finally {
    reader.releaseLock();
  }
}

// Only retain enough to request an authoritative API read later. Neither a
// Bearer token nor a claimed APPROVED/FINISH status is a credit decision.
function notice(raw: string): AucoNotice | null {
  const body: unknown = JSON.parse(raw);
  if (!isMap(body) || typeof body.status !== "string") return null;
  const { status, code, signals } = body;
  const face = body.type === "veriface";
  if (!face && body.type !== undefined && body.type !== "document") return null;
  const kind = face ? "veriface" : "document";
  if (!(face ? FACE : DOCUMENT).has(status)) return null;
  if (face && typeof body.finish !== "boolean") return null;
  const finished = face ? body.finish as boolean : null;
  // Some blocked/rejected document notifications omit the code. Quarantine
  // these without linking them to a customer by name, email or phone.
  if (code === undefined && (face || !NO_CODE.has(status))) return null;
  if (code !== undefined && (typeof code !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(code))) return null;
  const processHash = typeof code === "string" ? sha(kind + ":" + code) : null;
  const informational = (value: unknown) => isMap(value) && value.severity === "INFO" &&
    (value.code === undefined || (typeof value.code === "string" && !!value.code && value.code.trim() === value.code)) &&
    value.alert == null && empty(value.alerts) && empty(value.errorMessages) && empty(value.signals);
  const flagged = body.alert != null || !empty(body.alerts) ||
    (signals != null && (!Array.isArray(signals) || !signals.every(informational))) ||
    (face && body.finished !== undefined && body.finished !== finished) ||
    (RECEIVED.has(status) && !empty(body.errorMessages));
  const needsReview = !processHash || flagged || !RECEIVED.has(status) || finished === false;
  const participant = isMap(body.signer) && typeof body.signer.id === "string" ? body.signer.id : "";
  const quiet = !flagged && empty(signals);
  const cleanSignals = !flagged && (signals == null || (Array.isArray(signals) &&
    signals.every(value => isMap(value) && typeof value.code === "string")));
  const captureOnly = face && status === "BLOCKED" && typeof body.message === "string" &&
    captureFailures.has(body.message.toUpperCase()) && quiet &&
    (body.errorMessages == null || (Array.isArray(body.errorMessages) && body.errorMessages.every(isCaptureError)));
  const blockedAlert = face && status === "BLOCKED" && (flagged || !empty(signals) ||
    (Array.isArray(body.errorMessages) && body.errorMessages.some(error=>isMap(error) &&
      (error.alert!=null || !empty(error.alerts) || !empty(error.signals)))));
  // Do not merge an explicit fraud-list hit, unknown signal, or malformed
  // alert into the ordinary Guardian notice that a manual decision may clear.
  const reviewableSignal = (value:unknown) => informational(value) || isMap(value) &&
    value.severity==="ALERT" && typeof value.code==="string" && reviewableGuardianSignals.has(value.code) &&
    Object.keys(value).every(key=>key==="code"||key==="severity");
  const adverseFace = face && (status==="BLOCKED"||status==="VALIDATED") && (body.alert!=null || !empty(body.alerts) ||
    (signals!=null && (!Array.isArray(signals)||!signals.every(reviewableSignal))) ||
    (body.finished!==undefined && body.finished!==finished) ||
    (status==="VALIDATED" && !empty(body.errorMessages)) ||
    (Array.isArray(body.errorMessages) && body.errorMessages.some(error => isMap(error) &&
      (error.alert!=null || !empty(error.alerts) || !empty(error.signals)))));
  let eventKey: string;
  if (adverseFace && processHash) {
    eventKey=sha("finser.auco.face-adverse.v1:"+processHash+":"+status+":"+(finished?"1":"0"));
  } else if (captureOnly && processHash && finished !== null) {
    eventKey = captureBlockKey(processHash, finished);
  } else if (blockedAlert && processHash) {
    // A later Guardian warning must not deduplicate against a prior generic
    // BLOCKED notice retained for an explicitly authorized fresh capture.
    eventKey = sha("finser.auco.blocked-face-alert.v1:"+processHash+":"+(finished?"1":"0"));
  } else if (face && status === "VALIDATED" && processHash) {
    // Preserve a distinct alert even when the manual decision was already received.
    const clean = finished === true && cleanSignals &&
      (body.message == null || body.message === "") && empty(body.errorMessages);
    eventKey = clean ? manualFaceKey(processHash) : guardianManualFaceKey(processHash);
  } else if (face && status === "INVALIDATED" && processHash &&
      (!cleanSignals || !empty(body.errorMessages) || (body.message != null && body.message !== ""))) {
    // A terminal status alone cannot explain a contradictory or unknown signal.
    eventKey = sha("finser.auco.invalidated-face-alert.v1:" + processHash);
  } else if (!face && processHash && status === "EXPIRED" && !flagged && !body.signer &&
      body.alert == null && empty(body.alerts) && empty(signals) && empty(body.errorMessages)) {
    // Legacy expiry keys did not distinguish alerts. Never treat them as clean.
    eventKey = sha("finser.auco.expired-document.v1:" + processHash);
  } else if (!face && processHash && (status === "REJECT" || status === "REJECTED") &&
      (flagged || body.alert != null || !empty(body.alerts) || !empty(signals) || !empty(body.errorMessages) ||
        (body.signer != null && (!isMap(body.signer) || !participant || body.signer.alert != null ||
          !empty(body.signer.alerts) || !empty(body.signer.signals) || !empty(body.signer.errorMessages))))) {
    // An adverse signal must survive deduplication against an earlier rejection.
    eventKey = sha(JSON.stringify(["finser.auco.rejected-document-alert.v1",processHash,status,participant]));
  } else {
    eventKey = sha(JSON.stringify(["auco-v1", kind, processHash ?? sha(raw), status, finished, participant, needsReview]));
  }
  return { eventKey, kind, processHash, status, finished, needsReview };
}

function reply(status: number) {
  return Response.json({ ok: status === 200 }, {
    status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export async function receiveAucoWebhook(
  request: Request, env: Settings, enqueue: (event: AucoNotice) => Promise<void>
) {
  if (!active(env)) return reply(404);
  if (request.method !== "POST") return reply(405);
  const secret = env.AUCO_PRODUCTION_WEBHOOK_SECRET;
  if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) || secret === env.AUCO_PRODUCTION_PRIVATE_KEY ||
    secret === env.AUCO_PRODUCTION_PUBLIC_KEY) return reply(503);
  if (!auth(request.headers.get("authorization"), secret)) return reply(401);
  if (new URL(request.url).search) return reply(400);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "") ||
      !["identity", ""].includes(request.headers.get("content-encoding") ?? "")) return reply(415);
  if (Number(request.headers.get("content-length")) > LIMIT) return reply(413);

  let event: AucoNotice | null;
  try {
    const raw = await boundedBody(request.body);
    if (raw === null) return reply(413);
    event = notice(raw);
  } catch { return reply(400); }
  if (!event) return reply(400);

  try {
    await enqueue(event);
    return reply(200);
  } catch {
    // No payload, token, database error or signed URL in logs or responses.
    return reply(503);
  }
}
