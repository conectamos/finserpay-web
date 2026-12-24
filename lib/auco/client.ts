// Node-only adapter. The caller owns authorization, durable reservations and reconciliation.
import "server-only";
import { productionAucoEnabled } from "./config";
import { approvedSelfieRetry } from "./face-retry";
import { Buffer } from "node:buffer";
import { createHash, createHmac } from "node:crypto";

type Json = Record<string, unknown>;
type Keys = { puk: string; prk: string; creator: string };
type Delivery = { channel?: "web" | "whatsapp" };
type WithPhone = Delivery & { phone?: string };
type Person = { reference: string; documentNumber: string; name: string };
type FaceQuery = Person & WithPhone & { code: string };
export type AucoNameParts = {
  given: readonly [string, string];
  surnames: readonly [string, string];
  inferredFromFullName?: true;
};
export type AucoSurnameReview = {
  reason?: "SELFIE_RETRY" | "GIVEN_NAME_OCR";
  registeredSurname: string;
  readSurname: string;
  digest: string;
  approvedAt: number;
};
type Contact = { email: string; phone: string };
type DocumentDelivery = Delivery & { signatureChannel?: "email" };
type DocumentRef = { code: string; signerId: string };
type DocumentQuery = Person & Contact & DocumentDelivery & DocumentRef & { originalSha256: string };
type Position = { page: number; x: number; y: number; w: number; h: number };
type Upload = Person & Contact & DocumentDelivery & {
  documentName: string;
  pdf: Uint8Array;
  position: readonly Position[];
};
type DocumentResult = {
  status: "CREATED" | "FINISH" | "REJECTED" | "EXPIRED" | "REVIEW";
  signerStatus: "NOTIFICATION" | "REJECT" | "FINISH" | "BLOCK" | "PENDING" | "REVIEW";
  signerId?: string;
  // Ephemeral, backend only. Never persist or expose these URLs to a client.
  url?: string;
  certificateUrl?: string;
  hash?: string;
};
export type HistoricalEmailSignatureProof = {
  digest: string; notifiedAt: number; whatsappReadAt: number; remindedAt: number;
  updatedAt: number; signerUpdatedAt: number; readAt: number; signedAt: number;
};
export type EmailSignatureProof = {
  digest: string; notifiedAt: number; readAt: number; signedAt: number;
};

const base = "https://api.auco.ai/v1.5/ext";
const checks = ["photo", "identification", "identificationBack"];
const faceCode = /^[a-zA-Z0-9_-]{16}$/;
const docCode = /^[a-zA-Z0-9_-]{10}$/;
const signerCode = /^[a-zA-Z0-9_-]{2}$/;
const mail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const placeholder = /@(?:[^@]+\.)?(?:example\.(?:com|net|org)|invalid|example|test|localhost)$/i;
const nameParticles = new Set(["DE", "DEL", "LA", "LAS", "LOS", "EL", "Y", "SAN", "SANTA"]);

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function object(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("AUCO_SCHEMA");
  return value as Json;
}

function only(value: unknown) {
  if (!Array.isArray(value) || value.length !== 1) throw Error("AUCO_MISMATCH");
  return object(value[0]);
}

function requirePerson(reference: string, documentNumber: string) {
  if (!matches(reference, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i) ||
      !matches(documentNumber, /^[1-9]\d{5,9}$/)) throw Error("AUCO_INPUT");
}

function requireName(name: string) {
  if (!matches(name, /^[\p{L}\p{M} .'-]{3,120}$/u) || !/\p{L}/u.test(name)) throw Error("AUCO_INPUT");
}

function isWhatsApp(channel: Delivery["channel"], phone?: string) {
  if (channel === undefined || channel === "web") return false;
  if (channel !== "whatsapp" || !matches(phone, /^\+573\d{9}$/)) throw Error("AUCO_INPUT");
  return true;
}

function matchesPhone(value: unknown, phone: string) {
  return value === phone || value === phone.slice(1);
}

function explicitColombianWhatsapp(value: unknown) {
  return typeof value === "string" && /^\+?573\d{9}$/.test(value) ? (value.startsWith("+") ? value : "+" + value) : null;
}

function requireDocument(code: string, signerId: string) {
  if (!matches(code, docCode) || !matches(signerId, signerCode)) {
    throw Error("AUCO_INPUT");
  }
}

function signaturePosition(input: Position) {
  if (!input) throw Error("AUCO_INPUT");
  const { page, x, y, w, h } = input;
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1 ||
      ![x, y, w, h].every(n => typeof n === "number" && Number.isFinite(n) && n > 0) ||
      x > 1 || y > 1) throw Error("AUCO_INPUT");
  return { page, x, y, w, h };
}

function signerRole(role: unknown) {
  return role === "SIGNER" || role === "SIGN";
}

function canonicalName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase();
}

function matchesName(value: unknown, expected: string) {
  return typeof value === "string" && canonicalName(value) === canonicalName(expected);
}

// AUCO can return the WhatsApp participant's address in lowercase. Keep the
// submitted address intact for the document binding and the sealed receipt.
function matchesSignerEmail(value: unknown, expected: string, whatsapp: boolean) {
  if (typeof value !== "string" || !matches(expected, mail)) return false;
  if (value === expected) return true;
  return whatsapp && /^[\x21-\x7e]+$/.test(value) && /^[\x21-\x7e]+$/.test(expected) &&
    value.toLowerCase() === expected.toLowerCase();
}

function checkSigner(profile: unknown, expected: Person & Contact & Delivery, primaryId?: string, pending = false,
  historicalEmail = false) {
  const signer = only(profile);
  const whatsapp = expected.channel === "whatsapp";
  // When AUCO sends the invitation it can assign the id after the POST.
  const id = signer.id === undefined ? (primaryId ?? "") : signer.id;
  if (!(whatsapp && pending && id === "") && !matches(id, signerCode)) throw Error("AUCO_MISMATCH");
  if ((primaryId === undefined && (signer.name == null || signer.email == null)) ||
      (signer.role !== undefined && !signerRole(signer.role)) ||
      (signer.name !== undefined && !matchesName(signer.name, expected.name)) ||
      (signer.email !== undefined && !matchesSignerEmail(signer.email, expected.email, whatsapp)) ||
      (signer.phone != null && !matchesPhone(signer.phone, expected.phone)) ||
      (signer.identification !== undefined && signer.identification !== expected.documentNumber)) {
    throw Error("AUCO_MISMATCH");
  }
  const options = signer.options == null ? {} : object(signer.options);
  if (whatsapp && (
      (signer.notification !== undefined && signer.notification !== true) ||
      (signer.otpCode !== undefined && signer.otpCode !== true) ||
      (options.otpCode !== undefined && options.otpCode !== (historicalEmail?"email":"phone")) ||
      (options.whatsapp !== undefined && options.whatsapp !== !historicalEmail) ||
      (options.both !== undefined && options.both !== false))) throw Error("AUCO_SIGNER_CONFIG");
  if ((signer.camera != null && signer.camera !== true) || (options.camera != null && options.camera !== "photo") ||
      (signer.identificationType != null && signer.identificationType !== "CC") ||
      (signer.country != null && signer.country !== "CO")) throw Error("AUCO_SIGNER_CONFIG");
  return { id, status: signer.status };
}

function attemptTime(value: unknown) {
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    if (value >= 1e9 && value < 1e10) return value * 1000;
    if (value >= 1e12 && value < 1e13) return value;
  }
  if (matches(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/)) {
    return Date.parse(value);
  }
  return NaN;
}

function matchesOcrNumber(value: unknown, expected: string) {
  // Permit only Colombian thousands grouping, never stripping arbitrary characters.
  return value === expected || (matches(value, /^\d{1,3}([. ])\d{3}(?:\1\d{3})*$/) &&
    value.replace(/[. ]/g, "") === expected);
}

// Some OCR aliases transliterate Ñ to N. Only accept that rendering
// when the process and the full OCR name independently preserve the exact Ñ.
// Derive the order from the explicit given/surname boundary, never a word bag.
function verifiedOcrAliases(ocr: Json, expected: string, documentNumber: string, processName: unknown) {
  const { givenNames, surname, name, fullName } = ocr;
  if (typeof givenNames !== "string" || typeof surname !== "string" ||
      !givenNames.trim() || !surname.trim() || typeof name !== "string" ||
      !matchesName(processName, expected) || !matchesOcrNumber(ocr.documentNumber, documentNumber)) return false;
  const exact = canonicalName(expected);
  const given = canonicalName(givenNames);
  if (!exact.startsWith(given + " ")) return false;
  const family = exact.slice(given.length + 1);
  if (!family.includes("\u00d1") ||
      !(matchesName(fullName, exact) || matchesName(fullName, family + " " + given))) return false;
  const alias = family.replaceAll("\u00d1", "N");
  return matchesName(surname, alias) && matchesName(name, given + " " + alias);
}

function matchesOcrName(ocr: Json, expected: string, documentNumber: string, processName: unknown) {
  if (verifiedOcrAliases(ocr, expected, documentNumber, processName)) return true;
  // OCR sometimes prints surnames first. Do not guess order from unordered words.
  const { givenNames, surname, name, fullName } = ocr;
  if (name != null && !matchesName(name, expected)) return false;
  if (typeof givenNames === "string" && typeof surname === "string" && givenNames.trim() && surname.trim()) {
    if (!matchesName(givenNames + " " + surname, expected)) return false;
    if (matchesName(fullName, surname + " " + givenNames)) return true;
  }
  const canonical = canonicalName(expected);
  if (givenNames != null && (typeof givenNames !== "string" ||
      !canonical.startsWith(canonicalName(givenNames) + " "))) return false;
  if (surname != null && (typeof surname !== "string" ||
      !canonical.endsWith(" " + canonicalName(surname)))) return false;
  return fullName == null || matchesName(fullName, expected);
}

// Validate the presence of the short-lived references only. Never fetch or return them.
function hasFaceImage(value: unknown) {
  if (typeof value !== "string" || value.length > 8192 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password && !url.hash && url.pathname !== "/";
}

function splitTwoNames(value: unknown): readonly [string, string] | null {
  if (typeof value !== "string") return null;
  const words = canonicalName(value).split(" ");
  if (words.length !== 2 || !words.every(word =>
    /^\p{L}[\p{L}\p{M}]*(?:['-]\p{L}[\p{L}\p{M}]*)*$/u.test(word) &&
    /^[\p{Script=Latin}\p{M}'-]+$/u.test(word))) return null;
  return [words[0], words[1]];
}

function readFinalApprovalName(ocr: Json) {
  const fields = [ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
  if (fields.some(field => field != null && (typeof field !== "string" || !field.trim()))) return null;
  const [given, surname, name, fullName] = fields.map(field => typeof field === "string" ? canonicalName(field) : undefined);
  const grouped = given && surname ? given + " " + surname : undefined;
  const value = grouped ?? name ?? fullName;
  if (value && ((name && name !== value) || (given && value !== given && !value.startsWith(given + " ")) ||
      (surname && value !== surname && !value.endsWith(" " + surname)) ||
      (fullName && fullName !== value && (!grouped || fullName !== surname + " " + given)))) return null;
  return { value: value === given || value === surname ? undefined : value, given, surname };
}

function matchesFinalApprovalName(ocr: { value?: string; given?: string; surname?: string }, name: string, nameParts?: AucoNameParts) {
  if (ocr.value === canonicalName(name)) return true;
  if (!nameParts) return false;
  const given = ocr.given?.split(" ") ?? [];
  const surnames = ocr.surname?.split(" ") ?? [];
  const registeredGiven = nameParts.given.map(canonicalName);
  const registeredSurnames = nameParts.surnames.map(canonicalName);
  const simple = (word: string) => Array.from(word).length > 1 && !nameParticles.has(word) &&
    /^[\p{Script=Latin}\p{M}]+$/u.test(word);
  if (given.length > 2 || surnames.length > 2 ||
      (nameParts.inferredFromFullName && (given.length !== 2 || surnames.length !== 2)) ||
      !matchesName([...registeredGiven, ...registeredSurnames].join(" "), name) ||
      ![...given, ...surnames, ...registeredGiven, ...registeredSurnames].every(simple)) return false;
  const matched = new Set([
    ...registeredGiven.filter(word => given.includes(word)),
    ...registeredSurnames.filter(word => surnames.includes(word)),
  ]);
  return matched.size >= 2;
}

type FinalApprovalName = NonNullable<ReturnType<typeof readFinalApprovalName>>;
function finalApprovalNamesAgree(first: FinalApprovalName, last: FinalApprovalName) {
  const agrees = (left: string | undefined, right: string | undefined) => !left || !right || left === right;
  const fullAgrees = (name: string | undefined, parts: FinalApprovalName) => !name ||
    ((!parts.given || name.startsWith(parts.given + " ")) && (!parts.surname || name.endsWith(" " + parts.surname)));
  return agrees(first.value, last.value) && agrees(first.given, last.given) && agrees(first.surname, last.surname) &&
    fullAgrees(first.value, last) && fullAgrees(last.value, first);
}

// The standard and analyst paths share the entire verification up to the OCR name.
function faceEvidence(data: Json, documentNumber: string) {
  switch (data.status) {
    case "INPROGRESS": case "INVALIDATED": case "BLOCKED": case "EXPIRED": return data.status;
    case "APPROVED": break;
    default: return "REVIEW";
  }
  const types = data.validationTypes;
  const whatsapp = data.platform === "whatsapp";
  if (!whatsapp && (!Array.isArray(types) || types.length !== checks.length ||
      !checks.every(type => types.includes(type)))) return "REVIEW";
  if ((data.emailValidated != null && data.emailValidated !== "") || !Array.isArray(data.attempts) ||
      !data.attempts.length || typeof data.hash !== "string" || !data.hash.trim()) return "REVIEW";

  const attempts = data.attempts.map(object);
  const approved = attempts.find(a => a.successful === true);
  if (!approved || (approved.errorMessages != null &&
      (!Array.isArray(approved.errorMessages) || approved.errorMessages.length)) ||
      [data, ...attempts].some(({ signals }) => signals != null &&
        (!Array.isArray(signals) || signals.some(s => object(s).severity !== "INFO")))) return "REVIEW";
  // validationTypes is web-only. All three images must belong to the successful attempt.
  if (whatsapp && ![approved.identificationCardFront, approved.identificationCardBack, approved.photo]
    .every(hasFaceImage)) return "REVIEW";

  // The order of attempts isn't guaranteed. Require one unambiguous latest success.
  const time = attemptTime(approved.date);
  if (!Number.isFinite(time) || attempts.some(a => a !== approved && (a.successful !== false || !(attemptTime(a.date) < time)))) {
    return "REVIEW";
  }
  // Never accept a number typed into the launch form as OCR evidence.
  const evidence = [data.ocrData, approved.identificationCardData];
  if (evidence.some(item => item == null)) return "REVIEW";
  const readings = evidence.map(object);
  if (readings.some(ocr => !matchesOcrNumber(ocr.documentNumber, documentNumber))) return "REVIEW";
  return { readings, approvedAt: time };
}

function faceStatus(data: Json, documentNumber: string, name: string): "APPROVED" | "INPROGRESS" | "INVALIDATED" | "BLOCKED" | "EXPIRED" | "REVIEW" {
  const evidence = faceEvidence(data, documentNumber);
  if (typeof evidence === "string") return evidence;
  const { readings } = evidence;
  if (readings.some(ocr => !matchesOcrName(ocr, name, documentNumber, data.name))) return "REVIEW";
  return readings.some(ocr => ocr.fullName || ocr.name || (ocr.givenNames && ocr.surname))
    ? "APPROVED" : "REVIEW";
}

function surnameCandidate(data: Json, input: FaceQuery): AucoSurnameReview | null {
  if (input.channel !== "whatsapp" || data.platform !== "whatsapp" ||
      !Array.isArray(data.attempts) || data.attempts.length !== 1) return null;
  const evidence = faceEvidence(data, input.documentNumber);
  if (typeof evidence === "string") return null;
  const [first, second] = evidence.readings;
  const { givenNames, surname, fullName } = first;
  if (typeof givenNames !== "string" || typeof surname !== "string" || typeof fullName !== "string") return null;
  const given = canonicalName(givenNames);
  const registered = canonicalName(input.name);
  if (!given || !registered.startsWith(given + " ")) return null;
  const registeredSurname = registered.slice(given.length + 1);
  const readSurname = canonicalName(surname);
  const readName = given + " " + readSurname;
  if (!matchesName(first.name, readName) || !matchesName(second.name, readName) ||
      !matchesName(second.givenNames, given) || !matchesName(second.surname, readSurname) ||
      !matchesName(second.fullName, fullName) ||
      !(matchesName(fullName, readName) || matchesName(fullName, readSurname + " " + given))) return null;

  // Exactly one letter substituted in the surname. No word reordering,
  // insertions, deletions, punctuation changes or changes in the given names.
  const expected = Array.from(registeredSurname);
  const actual = Array.from(readSurname);
  if (actual.length !== expected.length) return null;
  const changes = expected.flatMap((char, i) => char === actual[i] ? [] : [i]);
  if (changes.length !== 1) return null;
  const index = changes[0];
  if (![expected[index], actual[index]].every(c => /^\p{L}$/u.test(c) && /^\p{Script=Latin}$/u.test(c))) return null;

  // Temporary evidence URLs rotate. Bind the decision to the provider's hash
  // and validated attempt and retain no image references or raw OCR response.
  const digest = createHash("sha256").update(JSON.stringify([
    "finser.auco.whatsapp-surname.v1", data.email, input.reference, input.code, input.phone,
    input.documentNumber, registered, data.hash, evidence.approvedAt, given, readSurname, canonicalName(fullName),
  ])).digest("hex");
  return { registeredSurname, readSurname, digest, approvedAt: evidence.approvedAt };
}

function givenNameOcrCandidate(data: Json, input: FaceQuery): AucoSurnameReview | null {
  if (input.channel !== "whatsapp" || data.platform !== "whatsapp" ||
      !Array.isArray(data.attempts) || data.attempts.length !== 1 || !matchesName(data.name, input.name) ||
      (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
      (data.errorMessages != null && (!Array.isArray(data.errorMessages) || data.errorMessages.length))) return null;
  const evidence = faceEvidence(data, input.documentNumber);
  if (typeof evidence === "string") return null;
  const [first, second] = evidence.readings;
  if (typeof first.givenNames !== "string" || typeof first.surname !== "string" ||
      typeof first.fullName !== "string") return null;

  const registeredName = canonicalName(input.name);
  const registeredWords = registeredName.split(" ");
  const readGiven = canonicalName(first.givenNames);
  const readGivenWords = readGiven.split(" ");
  const validWord = (word: string) => /^\p{L}[\p{L}\p{M}]*(?:['-]\p{L}[\p{L}\p{M}]*)*$/u.test(word) &&
    /^[\p{Script=Latin}\p{M}'-]+$/u.test(word);
  if (registeredWords.length !== 4 || readGivenWords.length !== 2 ||
      ![...registeredWords, ...readGivenWords].every(validWord)) return null;
  const firstMatches = registeredWords[0] === readGivenWords[0];
  const secondMatches = registeredWords[1] === readGivenWords[1];
  // The general path covers an exact match. This recovery covers one given
  // name in its original position only when both surnames agree exactly.
  if (firstMatches === secondMatches) return null;

  const registeredSurname = registeredWords.slice(2).join(" ");
  const readName = readGiven + " " + registeredSurname;
  const readFullName = canonicalName(first.fullName);
  if (!matchesName(first.surname, registeredSurname) || !matchesName(second.surname, registeredSurname) ||
      !matchesName(second.givenNames, readGiven) || !matchesName(second.fullName, readFullName) ||
      !matchesName(first.name, readName) || !matchesName(second.name, readName) ||
      (readFullName !== readName && readFullName !== registeredSurname + " " + readGiven)) return null;

  // Use the process receipt, provider hash and approved attempt. Temporary
  // image URLs are checked for completeness by faceEvidence and never retained.
  const digest = createHash("sha256").update(JSON.stringify([
    "finser.auco.whatsapp-given-name-ocr.v1", data.email, input.reference, input.code,
    input.phone, input.documentNumber, registeredName, data.hash, evidence.approvedAt,
    readGiven, registeredSurname, readFullName,
  ])).digest("hex");
  return { reason: "GIVEN_NAME_OCR", registeredSurname, readSurname: registeredSurname,
    digest, approvedAt: evidence.approvedAt };
}

function evidenceUrl(value: unknown) {
  if (value == null) return undefined;
  if (typeof value !== "string" || value.length > 8192 || !URL.canParse(value)) throw Error("AUCO_URL");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.host !== "documents.auco.ai" || url.username || url.password || url.hash) {
    throw Error("AUCO_URL");
  }
  return url.href;
}

function requireProduction() {
  if (typeof window !== "undefined" || !process.versions.node || !productionAucoEnabled() ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error("AUCO_DISABLED");
}

export function createAucoCreditClient({ puk, prk, creator }: Keys) {
  requireProduction();
  if (!matches(puk, /^puk_[a-zA-Z0-9_-]{16,400}$/) || !matches(prk, /^prk_[a-zA-Z0-9_-]{16,400}$/) ||
      !matches(creator, mail) || creator.length > 254) throw Error("AUCO_KEY");

  async function request(path: "/veriface" | "/document/upload" | "/document" | "/document/roadmap" |
    "/document/reminder" | "/document/cancel", input: string | Json) {
    requireProduction();
    const url = new URL(base + path);
    const read = typeof input === "string";
    if (read) url.searchParams.set("code", input);
    // No retries. A timeout or unreadable response after a POST may represent a created process.
    let response: Response;
    try {
      response = await fetch(url, {
        method: read ? "GET" : "POST", redirect: "error", cache: "no-store", credentials: "omit",
        signal: AbortSignal.timeout(20000),
        headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: read ? puk : prk },
        body: read ? undefined : JSON.stringify(input),
      });
    } catch {
      throw Error("AUCO_UNAVAILABLE");
    }
    if (!response.ok || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel().catch(() => {});
      throw Error(response.ok ? "AUCO_SCHEMA" : "AUCO_HTTP_" + response.status);
    }
    const reader = response.body.getReader();
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024 * 1024) throw Error();
        chunks.push(value);
      }
      return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))));
    } catch {
      throw Error("AUCO_SCHEMA");
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  // Bind the exact source bytes and the signer to this production request.
  // The provider echoes custom untouched. The binding does not certify a signed PDF.
  function binding(reference: string, documentNumber: string, name: string, email: string, phone: string, originalSha256: string, whatsapp: boolean,
    emailSignature=false) {
    requirePerson(reference, documentNumber);
    if (!matches(originalSha256, /^[a-f0-9]{64}$/) || !matches(email, mail) || email.length > 254 ||
        placeholder.test(email) || !matches(phone, /^\+573\d{9}$/)) {
      throw Error("AUCO_INPUT");
    }
    const context = emailSignature ? "finser.auco.production.six-photo.email-otp.v1" :
      whatsapp ? "finser.auco.production.six-photo.whatsapp-phone-otp.v1" : "finser.auco.production.six-photo.v1";
    return createHmac("sha256", prk)
      .update(JSON.stringify([context, creator, reference,
        documentNumber, canonicalName(name), email, phone, originalSha256]))
      .digest("hex");
  }

  async function createFace({ reference, documentNumber, name, channel, phone }: Person & WithPhone) {
    requirePerson(reference, documentNumber);
    requireName(name);
    const whatsapp = isWhatsApp(channel, phone);
    const { code } = await request("/veriface", {
      email: creator, name, country: "CO", type: "CC",
      identification: documentNumber, custom: { reference },
      ...(whatsapp ? { platform: "whatsapp", phone } : { platform: "web", validationTypes: checks }),
    });
    if (!matches(code, faceCode)) throw Error("AUCO_CREATION_SCHEMA");
    return { code };
  }

  async function readBoundFace({ reference, documentNumber, name, code, channel, phone }: FaceQuery) {
    requireName(name);
    requirePerson(reference, documentNumber);
    const whatsapp = isWhatsApp(channel, phone);
    if (!matches(code, faceCode)) throw Error("AUCO_INPUT");
    const data = await request("/veriface", code);
    if (object(data.custom).reference !== reference || (data.code !== undefined && data.code !== code) ||
        data.email !== creator || data.platform !== (whatsapp ? "whatsapp" : "web") ||
        data.country !== "CO" || data.identificationType !== "CC" ||
        data.identificationNumber !== documentNumber) throw Error("AUCO_MISMATCH");
    if (!matchesName(data.name, name)) throw Error("AUCO_MISMATCH");
    return data;
  }

  async function readFace(input: FaceQuery) {
    const data = await readBoundFace(input);
    if (input.channel === "whatsapp" && (!input.phone || !matchesPhone(data.phone, input.phone))) {
      const reported = explicitColombianWhatsapp(data.phone);
      if (reported && reported !== input.phone) {
        throw Object.assign(Error("AUCO_MISMATCH"), { code: "AUCO_FACE_CONTACT_MISMATCH" });
      }
      throw Error("AUCO_MISMATCH");
    }
    return data;
  }

  function captureError(value: unknown) {
    const { key, error } = object(value);
    if (key === "ID_FRONT" && error === "error_identification_not_identification") return key;
    if ((key === "ID_FRONT" || key === "ID_BACK") && error === "error_identification_not_document") return key;
    if (key === "FACE" && (error === "error_photo_not_face" || error === "error_multiple_faces")) return key;
    return null;
  }

  async function inspectFinalFaceApproval(input: FaceQuery, contactAt: number, noticeAt: number, nameParts?: AucoNameParts, requireCompleteCapture = false, confirmedContact = false):
    Promise<{ digest: string; approvedAt: number } | null> {
    if (!validFinalFaceWindow(input,contactAt,noticeAt)) return null;
    return finalFaceEvidence(await readFace(input),input,contactAt,noticeAt,nameParts,requireCompleteCapture,confirmedContact);
  }

  // The only reader permitted to observe a different WhatsApp. It still binds
  // every other invitation field and the ordinary final-approval evidence.
  // This is inspection only and grants no authority to dispatch a document.
  async function inspectApprovedContactMismatch(input: FaceQuery, contactAt: number, noticeAt: number, nameParts?: AucoNameParts) {
    if (!validFinalFaceWindow(input,contactAt,noticeAt)) return null;
    const data = await readBoundFace(input);
    const phone = explicitColombianWhatsapp(data.phone);
    if (!phone || phone === input.phone) return null;
    const proof = finalFaceEvidence(data,{...input,phone},contactAt,noticeAt,nameParts,true,true);
    return proof ? { phone, ...proof } : null;
  }

  function validFinalFaceWindow(input: FaceQuery, contactAt: number, noticeAt: number) {
    return input.channel === "whatsapp" && Number.isSafeInteger(contactAt) && contactAt > 0 &&
      Number.isSafeInteger(noticeAt) && noticeAt >= contactAt && noticeAt <= Date.now() + 60_000;
  }

  function finalFaceEvidence(data: Json, input: FaceQuery, contactAt: number, noticeAt: number, nameParts?: AucoNameParts, requireCompleteCapture = false, confirmedContact = false) {
    const latest = Date.now() + 60_000;
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const informational = (value: unknown) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const { severity, code, alert, alerts } = object(value);
      return severity === "INFO" && typeof code === "string" && !!code && code.trim() === code &&
        alert == null && empty(alerts);
    };
    const quiet = (value: Json) => empty(value.alerts) && value.alert == null &&
      (value.signals == null || (Array.isArray(value.signals) && value.signals.every(informational)));
    if (data.status !== "APPROVED" || (data.finish !== undefined && data.finish !== true) ||
        (data.finished !== undefined && data.finished !== true) ||
        (data.emailValidated != null && data.emailValidated !== "") || !quiet(data) || !empty(data.errorMessages) ||
        typeof data.hash !== "string" || !data.hash.trim() || !Array.isArray(data.attempts) ||
        data.attempts.length < 1 || data.attempts.length > 3) return null;

    const attempts = data.attempts.map(value => {
      const attempt = object(value);
      return { attempt, at: attemptTime(attempt.date) };
    }).sort((a, b) => a.at - b.at);
    const success = attempts.at(-1)!;
    if (success.attempt.successful !== true || success.at > Math.min(latest, noticeAt + 60_000) ||
        !empty(success.attempt.errorMessages) || attempts.some(({ attempt, at }, index) =>
          !quiet(attempt) || !Number.isSafeInteger(at) || at < contactAt || (index > 0 && at <= attempts[index - 1].at))) return null;
    let captureRefs: string[] | undefined;
    // A contact reconciliation is a separate, authenticated action. AUCO can
    // request just a new front and selfie. The earlier reverse is bound to
    // the history, never substituted into the successful attempt as OCR.
    const prior = attempts.length === 2 ? attempts[0].attempt : null;
    const priorErrors = prior?.errorMessages;
    const recapturedPair = requireCompleteCapture && confirmedContact && input.channel === "whatsapp" &&
      (data.finish === true || data.finished === true) && prior?.successful === false &&
      Array.isArray(priorErrors) && priorErrors.length === 2 &&
      priorErrors.some(e => object(e).key === "ID_FRONT" && object(e).error === "error_identification_not_document") &&
      priorErrors.some(e => object(e).key === "FACE" && object(e).error === "error_face_not_found");
    if (recapturedPair && success.attempt.identificationCardBack == null) {
      const refs = [success.attempt.identificationCardFront, success.attempt.photo, prior.identificationCardBack];
      if (!refs.every(hasFaceImage)) return null;
      const paths = refs.map(value => { const url = new URL(String(value)); return url.origin + url.pathname; });
      if (new Set(paths).size !== paths.length) return null;
      captureRefs = ["contact-recapture-v1", ...paths];
    } else if (requireCompleteCapture) {
      const complete = faceEvidence(data,input.documentNumber);
      const photos = [success.attempt.identificationCardFront,success.attempt.identificationCardBack,success.attempt.photo];
      if ((data.code!==undefined && data.code!==input.code) || typeof complete === "string" || complete.approvedAt !== success.at || !photos.every(hasFaceImage)) return null;
      captureRefs = photos.map(value => { const url = new URL(String(value)); return url.origin + url.pathname; });
      if (new Set(captureRefs).size !== 3) return null;
    }
    const history = [];
    for (const { attempt, at } of attempts.slice(0, -1)) {
      const errors = attempt.errorMessages;
      if (attempt.successful !== false || !Array.isArray(errors) || !errors.length ||
          !errors.every(value => {
            const error = object(value);
            return quiet(error) && (captureError(error) !== null ||
              (error.key === "FACE" && error.error === "error_face_not_found"));
          })) return null;
      history.push([at, errors.map(value => {
        const error = object(value);
        return [error.key, error.error];
      }).sort()]);
    }

    const finalReadings = [data.ocrData, success.attempt.identificationCardData];
    if (finalReadings.some(reading => reading == null)) return null;
    const [globalOcr, lastOcr] = finalReadings.map(object);
    const first = readFinalApprovalName(globalOcr);
    const last = readFinalApprovalName(lastOcr);
    if (!first || !last || !finalApprovalNamesAgree(first, last) ||
        !matchesFinalApprovalName(first, input.name, nameParts) || !matchesFinalApprovalName(last, input.name, nameParts) ||
        [globalOcr, lastOcr].some(ocr => !matchesOcrNumber(ocr.documentNumber, input.documentNumber))) return null;

    if (recapturedPair && (first.value !== canonicalName(input.name) || last.value !== canonicalName(input.name))) return null;
    const corroboratesFinal = (value: unknown) => {
      if (value == null) return true;
      const reading = object(value);
      const ocr = readFinalApprovalName(reading);
      return quiet(reading) && !!ocr && (reading.documentNumber == null || matchesOcrNumber(reading.documentNumber, input.documentNumber)) &&
        finalApprovalNamesAgree(first, ocr) && finalApprovalNamesAgree(last, ocr);
    };
    if (![...finalReadings, data.identificationCardData, success.attempt.ocrData].every(corroboratesFinal)) return null;
    for (const { attempt } of attempts.slice(0, -1)) {
      const errors = attempt.errorMessages;
      const failedCapture = Array.isArray(errors) && errors.length === 1 ? object(errors[0]) : null;
      for (const field of ["identificationCardData", "ocrData"] as const) {
        const value = attempt[field];
        if (value == null) continue;
        // Names read during a failed capture cannot qualify the final result.
        const reading = object(value);
        const unreadFront = field === "identificationCardData" && reading.documentNumber == null &&
          (recapturedPair || (failedCapture?.key === "ID_FRONT" && failedCapture.error === "error_identification_not_document"));
        if (!quiet(reading) || (!unreadFront && !matchesOcrNumber(reading.documentNumber, input.documentNumber))) return null;
      }
    }

    const digest = createHash("sha256").update(JSON.stringify([
      "finser.auco.final-face-approval.v1", creator, input.reference, input.code, input.phone, input.documentNumber,
      canonicalName(input.name), contactAt, noticeAt, data.hash, first, last, history, success.at,
      ...(captureRefs ? [captureRefs] : []),
    ])).digest("hex");
    return { digest, approvedAt: success.at };
  }

  function partialNameEvidence(data: Json, input: FaceQuery, nameParts: AucoNameParts) {
    if (input.channel !== "whatsapp" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) ||
        (data.finished !== undefined && data.finished !== true)) return null;
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const quiet = (value: Json) => empty(value.signals) && empty(value.alerts) && value.alert == null;
    const given = splitTwoNames(nameParts.given.join(" "));
    const surnames = splitTwoNames(nameParts.surnames.join(" "));
    if (!given || !surnames || !matchesName([...given, ...surnames].join(" "), input.name) ||
        !quiet(data) || !empty(data.errorMessages)) return null;
    const evidence = faceEvidence(data, input.documentNumber);
    if (typeof evidence === "string") return null;
    const attempts = (data.attempts as Json[]).slice().sort((a, b) => attemptTime(a.date) - attemptTime(b.date));
    const approved = attempts.at(-1);
    if (!approved || approved.successful !== true || !quiet(approved)) return null;
    const refs = [approved.identificationCardFront, approved.identificationCardBack, approved.photo].map(value => {
      // The common evidence check already confirmed all three URLs. Ignore rotating credentials.
      const url = new URL(String(value));
      return url.origin + url.pathname;
    });
    if (new Set(refs).size !== 3) return null;
    for (const attempt of attempts.slice(0, -1)) {
      const errors = attempt.errorMessages;
      if (!quiet(attempt) || !Array.isArray(errors) || !errors.length ||
          !errors.every(error => quiet(object(error)) && captureError(error))) return null;
      for (const value of [attempt.identificationCardData, attempt.ocrData]) {
        if (value == null) continue;
        const reading = object(value);
        if (!quiet(reading) || (reading.documentNumber != null &&
            !matchesOcrNumber(reading.documentNumber, input.documentNumber))) return null;
      }
    }
    const [global] = evidence.readings;
    const readGiven = splitTwoNames(global.givenNames);
    const readSurnames = splitTwoNames(global.surname);
    const hasName = (registered: readonly string[], read: readonly string[]) =>
      registered.some(name => name.length > 1 && !nameParticles.has(name) && read.includes(name));
    if (!readGiven || !readSurnames ||
        !hasName(given, readGiven) || !hasName(surnames, readSurnames)) return null;
    const ocrName = [...readGiven, ...readSurnames].join(" ");
    const ocrSurnameFirst = [...readSurnames, ...readGiven].join(" ");
    for (const reading of [...evidence.readings, ...(approved.ocrData == null ? [] : [object(approved.ocrData)])]) {
      if (!quiet(reading) || !matchesOcrNumber(reading.documentNumber, input.documentNumber) ||
          !matchesName(reading.givenNames, readGiven.join(" ")) || !matchesName(reading.surname, readSurnames.join(" ")) ||
          !matchesName(reading.name, ocrName) ||
          (!matchesName(reading.fullName, ocrName) && !matchesName(reading.fullName, ocrSurnameFirst))) return null;
    }

    const digest = createHash("sha256").update(JSON.stringify([
      "finser.auco.partial-name.v1", data.email, input.reference, input.code, input.phone,
      input.documentNumber, given, surnames, data.hash, evidence.approvedAt, readGiven, readSurnames, refs,
      attempts.slice(0, -1).map(attempt => [attemptTime(attempt.date), (attempt.errorMessages as Json[]).map(e => [e.key, e.error])]),
    ])).digest("hex");
    return { status: "APPROVED" as const, approvedAt: evidence.approvedAt, partialNameDigest: digest };
  }

  // A manual review is a separate decision. The caller must also check its
  // authenticated notice, the active invitation and the time window.
  async function inspectManualFace(input: FaceQuery, notice?: { eventKey: string; captureBlockKey: string }) {
    if (input.channel !== "whatsapp") return null;
    const data = await readFace(input);
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const faceHash = hash("veriface:" + input.code);
    // The caller supplies these keys only after verifying both notices in the
    // inbox, or from the sealed decision that was based on them.
    const omittedReviewerNotice = !Object.hasOwn(data, "emailValidated") && notice &&
      notice.eventKey === hash("finser.auco.manual-face.v1:" + faceHash) &&
      notice.captureBlockKey === hash("finser.auco.capture-block.v1:" + faceHash + ":1") ? notice : undefined;
    const record = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const quiet = (item: Json) => empty(item.signals) && empty(item.alerts) && item.alert == null;
    if (data.status !== "VALIDATED" || (data.finish !== true && data.finished !== true) ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (!omittedReviewerNotice && (!matches(data.emailValidated, mail) || data.emailValidated.length > 254)) ||
        typeof data.hash !== "string" || !data.hash.trim() || !quiet(data) || !empty(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length < 1 || data.attempts.length > 3) return null;

    let completeReading = false;
    function reading(value: unknown) {
      if (value == null) return null;
      if (!record(value) || !quiet(value) ||
          (value.documentNumber != null && !matchesOcrNumber(value.documentNumber, input.documentNumber)) ||
          !matchesOcrName(value, input.name, input.documentNumber, data.name)) return false;
      const fields = [value.givenNames, value.surname, value.name, value.fullName];
      if (matchesOcrNumber(value.documentNumber, input.documentNumber) &&
          fields.every(field => typeof field === "string" && field.trim())) completeReading = true;
      return [value.documentNumber, ...fields];
    }
    const readings = [reading(data.ocrData), reading(data.identificationCardData)];
    if (readings.includes(false)) return null;
    const timestamp = (value: unknown) => {
      const at = attemptTime(value);
      if (typeof value === "string" && Number.isFinite(at)) {
        const day = value.slice(0, 10);
        if (!new Date(day + "T00:00:00Z").toISOString().startsWith(day)) return NaN;
      }
      return at;
    };
    const createdAt = data.createdAt === undefined ? null : timestamp(data.createdAt);
    if (createdAt !== null && !Number.isSafeInteger(createdAt)) return null;
    let completeCapture = false;
    const attempts = [];
    for (const attempt of data.attempts) {
      if (!record(attempt) || !quiet(attempt) || typeof attempt.successful !== "boolean") return null;
      const at = timestamp(attempt.date);
      if (!Number.isSafeInteger(at) || (createdAt !== null && at < createdAt)) return null;
      const errors = attempt.errorMessages;
      if (attempt.successful) {
        if (!empty(errors) || !attempt.photo) return null;
      } else if (!Array.isArray(errors) || !errors.length ||
          !errors.every(item => record(item) && quiet(item) && captureError(item))) return null;
      const score = attempt.similarity;
      if (score != null && (typeof score !== "number" || !Number.isFinite(score) ||
          score < 0 || score > 100 || (attempt.successful && !score))) return null;
      const ocr = [reading(attempt.identificationCardData), reading(attempt.ocrData)];
      if (ocr.includes(false)) return null;
      const images = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo];
      if (images.some(value => value != null && !hasFaceImage(value))) return null;
      // Hash stable image identities only. Temporary query strings rotate and
      // neither image addresses nor OCR data leave this adapter.
      const paths = images.map(value => {
        if (value == null) return null;
        const url = new URL(String(value));
        return url.origin + url.pathname;
      });
      const present = paths.filter(Boolean);
      if (new Set(present).size !== present.length) return null;
      if (present.length === 3) completeCapture = true;
      attempts.push({ at, successful: attempt.successful, ocr, paths, similarity: score,
        errors: Array.isArray(errors) ? errors.map(item => [item.key, item.error]) : [] });
    }
    if (!completeReading || !completeCapture) return null;
    attempts.sort((a, b) => a.at - b.at);
    const last = attempts.length - 1;
    if (attempts.some((attempt, i, all) => i < last && (attempt.successful || attempt.at === all[i + 1].at))) return null;
    const reviewer = omittedReviewerNotice
      ? ["authenticated-manual-notice", omittedReviewerNotice.eventKey, omittedReviewerNotice.captureBlockKey]
      : data.emailValidated;
    const digest = createHash("sha256").update(JSON.stringify([
      "finser.auco.manual-face-proof.v1", data.email, reviewer, input.reference, input.code,
      input.phone, input.documentNumber, canonicalName(input.name), data.hash, createdAt, readings, attempts,
    ])).digest("hex");
    return { digest, firstAttemptAt: attempts[0].at, lastAttemptAt: attempts[last].at,
      ...(omittedReviewerNotice ? { captureBlockKey: omittedReviewerNotice.captureBlockKey } : {}) };
  }

  async function confirmInvalidatedFace(input: FaceQuery) {
    if (input.channel !== "whatsapp") return false;
    const data = await readFace(input);
    if (data.status !== "INVALIDATED" || (data.finish !== undefined && data.finish !== true) ||
        (data.finished !== undefined && data.finished !== true) ||
        !Array.isArray(data.attempts) || !data.attempts.length) return false;
    const attempts = data.attempts.map(object);
    if (attempts.some(attempt => attempt.successful !== false)) return false;
    // With capture errors alone, require the manual decision as well. A
    // conflicting INVALIDATED remains on hold and cannot start a new capture.
    const capturesOnly = attempts.every(({ errorMessages }) => Array.isArray(errorMessages) &&
      errorMessages.length > 0 && errorMessages.every(captureError));
    return !capturesOnly || matches(data.emailValidated, mail);
  }

  async function inspectSurname(input: FaceQuery, automatic = false, allowGivenNameOcr = automatic): Promise<AucoSurnameReview | null> {
    if (input.channel !== "whatsapp") return null;
    const data = await readFace(input);
    const surname = surnameCandidate(data, input) ??
      (allowGivenNameOcr ? givenNameOcrCandidate(data, input) : null);
    if (surname || !automatic) return surname;
    const retry = approvedSelfieRetry(data, input);
    return retry ? { ...retry, readSurname: retry.registeredSurname, reason: "SELFIE_RETRY" } : null;
  }

  async function readIncompleteApprovedFace(input: FaceQuery, contactAt: number, approvedNoticeAt: number) {
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 ||
        !Number.isSafeInteger(approvedNoticeAt) || approvedNoticeAt < contactAt ||
        approvedNoticeAt > Date.now() + 60_000) return null;
    const data = await readFace(input);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const quiet = (value: Json) => empty(value.signals) && empty(value.alerts) && value.alert == null;
    if (data.status !== "APPROVED" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (data.emailValidated != null && data.emailValidated !== "") || !quiet(data) || !empty(data.errorMessages) ||
        typeof data.hash !== "string" || !data.hash.trim() || !Array.isArray(data.attempts) || data.attempts.length !== 2) return null;

    const [failed, approved] = data.attempts.map(object).sort((a, b) => attemptTime(a.date) - attemptTime(b.date));
    const failedAt = attemptTime(failed.date);
    const approvedAt = attemptTime(approved.date);
    const errors = failed.errorMessages;
    if (failed.successful !== false || approved.successful !== true || !quiet(failed) || !quiet(approved) ||
        !Number.isSafeInteger(failedAt) || !Number.isSafeInteger(approvedAt) ||
        failedAt < contactAt || approvedAt <= failedAt || approvedAt > approvedNoticeAt + 60_000 ||
        !Array.isArray(errors) || !errors.length || !errors.every(error => quiet(object(error)) && captureError(error)) ||
        !empty(approved.errorMessages)) return null;

    if (!hasFaceImage(approved.identificationCardFront) || approved.identificationCardBack != null || approved.photo != null ||
        ![failed.identificationCardBack, failed.photo].every(hasFaceImage) ||
        (failed.identificationCardFront != null && !hasFaceImage(failed.identificationCardFront))) return null;

    const exactReading = (value: unknown) => {
      if (value == null) return false;
      const reading = object(value);
      return quiet(reading) && matchesOcrNumber(reading.documentNumber, input.documentNumber) &&
        matchesName(reading.name, input.name) &&
        [reading.givenNames, reading.surname, reading.fullName].every(field => typeof field === "string" && field.trim()) &&
        matchesOcrName(reading, input.name, input.documentNumber, data.name);
    };
    if (!exactReading(data.ocrData) || !exactReading(approved.identificationCardData) ||
        ![data.identificationCardData, failed.identificationCardData, failed.ocrData, approved.ocrData]
          .every(reading => reading == null || exactReading(reading))) return null;
    return { hash: data.hash, failed, approved, failedAt, approvedAt, errors };
  }

  async function inspectIncompleteApprovedFace(input: FaceQuery, contactAt: number, approvedNoticeAt: number): Promise<boolean> {
    const result = await readIncompleteApprovedFace(input, contactAt, approvedNoticeAt);
    // This result can only authorize a new capture.
    return !!result && hasFaceImage(result.failed.identificationCardFront);
  }

  async function inspectPortalApprovedFace(input: FaceQuery, contactAt: number, approvedNoticeAt: number):
    Promise<{ digest: string; firstAttemptAt: number; lastAttemptAt: number } | null> {
    const result = await readIncompleteApprovedFace(input, contactAt, approvedNoticeAt);
    if (!result) return null;
    const { hash, failed, approved, failedAt, approvedAt, errors } = result;
    if (errors.length !== 1 || captureError(errors[0]) !== "ID_FRONT" ||
        (failed.identificationCardData == null && failed.ocrData == null)) return null;
    const paths = [failed.identificationCardFront, failed.identificationCardBack, failed.photo, approved.identificationCardFront]
      .map(value => {
        if (value == null) return null;
        const url = new URL(String(value));
        return url.origin + url.pathname;
      });
    const present = paths.filter(path => path !== null);
    if (new Set(present).size !== present.length) return null;

    // This fingerprint identifies the provider's evidence for the reviewer.
    // The API does not confirm whether AUCO accepted photos across attempts.
    const digest = createHash("sha256").update(JSON.stringify([
      "finser.auco.portal-approved-face.v1", creator, input.reference, input.code, input.phone,
      input.documentNumber, canonicalName(input.name), hash, contactAt, approvedNoticeAt,
      [failedAt, object(errors[0]).error, ...paths.slice(0, 3)], [approvedAt, paths[3]],
    ])).digest("hex");
    return { digest, firstAttemptAt: failedAt, lastAttemptAt: approvedAt };
  }

  async function inspectFaceRestart(
    input: FaceQuery,
    source?: "FACE_PENDING" | "REVIEW" | "BLOCKED" | "CAPTURE_BLOCK" | "CAPTURE_HISTORY" | "OCR_RECAPTURE",
    reportOcrMismatch = false,
    requireFinalBlock = false,
    captureWindow?: { contactAt: number; noticeAt: number },
  ): Promise<boolean> {
    if (input.channel !== "whatsapp") return false;
    const data = await readFace(input);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && !value.length);
    const quiet = (value: Json) => empty(value.signals) && empty(value.alerts) && value.alert == null;
    const manualDecision = data.emailValidated != null && data.emailValidated !== "";
    if (requireFinalBlock && (source !== "CAPTURE_BLOCK" || data.status !== "BLOCKED" ||
        (data.finish ?? data.finished) !== true || (data.finish !== undefined && data.finish !== true) ||
        (data.finished !== undefined && data.finished !== true) || manualDecision || !quiet(data))) return false;
    if (manualDecision && ((source !== "CAPTURE_HISTORY" && source !== "OCR_RECAPTURE") || data.status !== "VALIDATED" ||
        !matches(data.emailValidated, mail) || data.emailValidated.length > 254)) return false;
    if (!Array.isArray(data.attempts) || !empty(data.errorMessages)) return false;
    // A contradictory OCR reading can never prove identity. Only offer a fresh
    // capture when the mismatch is isolated to the failed middle document scan.
    if (source === "OCR_RECAPTURE") {
      const quiet = (item: Json) => empty(item.signals) && empty(item.alerts) && item.alert == null;
      const reading = (value: unknown, intermediate: boolean) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return false;
        const ocr = object(value);
        const number = ocr.documentNumber;
        if (!quiet(ocr) || !matches(number, /^[1-9]\d{5,9}$/) ||
            (number === input.documentNumber) === intermediate) return false;
        return [ocr.givenNames, ocr.surname, ocr.name, ocr.fullName].every(field =>
          typeof field === "string" && field.trim()) && matchesOcrName(ocr, input.name, number, data.name);
      };
      if (data.status !== "VALIDATED" || !quiet(data) || data.attempts.length !== 3 ||
          (data.finish ?? data.finished) !== true || (data.finish !== undefined && data.finish !== true) ||
          (data.finished !== undefined && data.finished !== true) || !reading(data.ocrData, false) ||
          (data.identificationCardData != null && !reading(data.identificationCardData, false))) return false;
      const ordered = data.attempts.map(object).sort((a, b) => attemptTime(a.date) - attemptTime(b.date));
      return ordered.every((attempt, index) => {
        const at = attemptTime(attempt.date);
        const errors = attempt.errorMessages;
        return Number.isSafeInteger(at) && (!index || at > attemptTime(ordered[index - 1].date)) &&
          attempt.successful === false && quiet(attempt) && reading(attempt.identificationCardData, index === 1) &&
          (attempt.ocrData == null || (reading(attempt.ocrData, index === 1) &&
            object(attempt.ocrData).documentNumber === object(attempt.identificationCardData).documentNumber)) &&
          Array.isArray(errors) && errors.length === 1 && quiet(object(errors[0])) && captureError(errors[0]) === "ID_FRONT";
      });
    }
    if (data.status === "INPROGRESS" || data.status === "EXPIRED") {
      if (source === "REVIEW" || source === "CAPTURE_BLOCK" || source === "CAPTURE_HISTORY" || data.attempts.length ||
          data.ocrData != null || !empty(data.signals)) return false;
      if (data.status === "EXPIRED") return data.finish === undefined || data.finish === true;
      return source !== "BLOCKED" && data.hash == null && (data.finish === undefined || data.finish === false);
    }
    if (data.attempts.length < 1 || data.attempts.length > 3) return false;
    const attempts = data.attempts.map(object);
    if (requireFinalBlock && new Set(attempts.map(attempt => attemptTime(attempt.date))).size !== attempts.length) return false;
    if (captureWindow && attempts.some(attempt => {
      const at = attemptTime(attempt.date);
      return !Number.isSafeInteger(at) || at < captureWindow.contactAt || at > captureWindow.noticeAt + 60_000;
    })) return false;
    const matchesFullReading = (value: unknown) => {
      const ocr = object(value);
      if (reportOcrMismatch && typeof ocr.documentNumber === "string" &&
          /^\d+(?:[. ]\d+)*$/.test(ocr.documentNumber) &&
          !matchesOcrNumber(ocr.documentNumber, input.documentNumber)) {
        throw Error("AUCO_CAPTURE_OCR_MISMATCH");
      }
      return typeof ocr.fullName === "string" && !!ocr.fullName.trim() && typeof ocr.name === "string" &&
        typeof ocr.givenNames === "string" && !!ocr.givenNames.trim() && typeof ocr.surname === "string" && !!ocr.surname.trim() &&
        matchesOcrNumber(ocr.documentNumber, input.documentNumber) &&
        matchesOcrName(ocr, input.name, input.documentNumber, data.name);
    };

    const captureFailures = (attempt: Json) => {
      const errors = attempt.errorMessages;
      if (attempt.successful !== false || !Number.isFinite(attemptTime(attempt.date)) ||
          !Array.isArray(errors) || !errors.length) return null;
      if (attempt.identificationCardData != null && !matchesFullReading(attempt.identificationCardData)) return null;
      if (requireFinalBlock && (!quiet(attempt) ||
          (attempt.ocrData != null && (!quiet(object(attempt.ocrData)) || !matchesFullReading(attempt.ocrData))) ||
          (attempt.identificationCardData != null && !quiet(object(attempt.identificationCardData))) ||
          !errors.every(error => quiet(object(error))))) return null;
      const fields = errors.map(captureError);
      return fields.every(Boolean) ? fields : null;
    };
    if (source === "CAPTURE_BLOCK" || source === "CAPTURE_HISTORY") {
      // History-based recovery accepts a manual validation only as an
      // invitation to capture new evidence, never as biometric approval.
      const closedCaptureHistory = (data.status === "BLOCKED" || data.status === "VALIDATED") &&
        (data.finish === true || data.finished === true) &&
        (data.finish === undefined || data.finish === true) &&
        (data.finished === undefined || data.finished === true);
      const eligibleStatus = source === "CAPTURE_BLOCK" ? data.status === "BLOCKED" : closedCaptureHistory;
      return eligibleStatus && empty(data.signals) &&
        (data.ocrData == null || matchesFullReading(data.ocrData)) &&
        (!requireFinalBlock || ((data.ocrData == null || quiet(object(data.ocrData))) &&
          (data.identificationCardData == null ||
            (quiet(object(data.identificationCardData)) && matchesFullReading(data.identificationCardData))))) &&
        attempts.every(attempt => empty(attempt.signals) && captureFailures(attempt));
    }
    const captureFailure = (attempt: Json) => {
      const fields = captureFailures(attempt);
      return fields?.length === 1 ? fields[0] : null;
    };
    if ((source && source !== "REVIEW") || data.status !== "APPROVED" || data.finish !== true ||
        typeof data.hash !== "string" || !data.hash.trim()) return false;
    const approved = attempts.find(attempt => attempt.successful === true);
    const approvedAt = attemptTime(approved?.date);
    if (!approved || !Number.isFinite(approvedAt) || !empty(approved.errorMessages) ||
        [data, ...attempts].some(({ signals }) => signals != null &&
          (!Array.isArray(signals) || signals.some(signal => object(signal).severity !== "INFO")))) return false;
    const failed = attempts.filter(attempt => attempt !== approved);
    if (failed.some(attempt => !(attemptTime(attempt.date) < approvedAt) || !captureFailure(attempt))) return false;
    const { identificationCardFront, identificationCardBack, identificationCardData, photo } = approved;
    // The provider can return just a new selfie after a camera error. Only a
    // fresh full capture is allowed here; this never authorizes a signature.
    if (identificationCardFront == null && identificationCardBack == null && identificationCardData == null) {
      const [first, second] = attempts;
      if (attempts.length !== 2 || approved !== second || captureFailure(first) !== "FACE" ||
          !matchesFullReading(data.ocrData) || !matchesFullReading(first.identificationCardData)) return false;
      const captures = [first.identificationCardFront, first.identificationCardBack, first.photo, second.photo];
      if (!captures.every(hasFaceImage)) return false;
      return new Set(captures.map(value => {
        const url = new URL(String(value));
        return url.origin + url.pathname;
      })).size === captures.length;
    }
    const photos = [identificationCardFront, identificationCardBack, photo].filter(value => value != null);
    return photos.length > 0 && photos.length < 3 && photos.every(hasFaceImage) &&
      [data.ocrData, identificationCardData].every(matchesFullReading);
  }

  async function inspectExpiredFaceRestart(
    input: FaceQuery, reason: "UNUSED" | "TECHNICAL_BLOCK" | "INCOMPLETE", contactAt: number, noticeAt?: number,
  ) {
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0) return false;
    if (reason !== "UNUSED" && (noticeAt === undefined || !Number.isSafeInteger(noticeAt) ||
        noticeAt < contactAt || noticeAt >= contactAt + 86_400_000 || noticeAt > Date.now() + 60_000)) return false;
    if (reason === "TECHNICAL_BLOCK" && noticeAt !== undefined) {
      return inspectFaceRestart(input,"CAPTURE_BLOCK",false,true,{ contactAt, noticeAt });
    }

    const data = await readFace(input);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && !value.length);
    const quiet = (value: Json) => value.alert == null && empty(value.alerts) &&
      (value.signals == null || (Array.isArray(value.signals) && value.signals.every(signal => {
        const { code, severity, alert, alerts } = object(signal);
        return typeof code === "string" && !!code && code.trim() === code && severity === "INFO" &&
          alert == null && empty(alerts);
      })));
    if (!quiet(data) || !empty(data.errorMessages) ||
        (data.emailValidated != null && data.emailValidated !== "") || !Array.isArray(data.attempts) ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true)) return false;
    if (reason === "UNUSED") {
      return data.status === "EXPIRED" && data.attempts.length === 0 &&
        data.ocrData == null && data.identificationCardData == null && empty(data.signals) &&
        data.identificationCardFront == null && data.identificationCardBack == null && data.photo == null;
    }
    if (noticeAt === undefined || data.status !== "APPROVED" || typeof data.hash !== "string" || !data.hash.trim() ||
        data.attempts.length < 1 || data.attempts.length > 3) return false;
    const attempts = data.attempts.map(object).sort((a,b) => attemptTime(a.date) - attemptTime(b.date));
    const approved = attempts.at(-1)!;
    const exactDocument = (value: unknown) => value != null && quiet(object(value)) &&
      matchesOcrNumber(object(value).documentNumber,input.documentNumber);
    if (approved.successful !== true || !empty(approved.errorMessages) ||
        !exactDocument(data.ocrData) || !exactDocument(approved.identificationCardData) ||
        (data.identificationCardData != null && !exactDocument(data.identificationCardData)) ||
        attempts.some((attempt,index) => {
          const at = attemptTime(attempt.date);
          return !quiet(attempt) || !Number.isSafeInteger(at) || at < contactAt || at > noticeAt + 60_000 ||
            (index > 0 && at <= attemptTime(attempts[index-1].date)) ||
            [attempt.identificationCardData, attempt.ocrData].some(reading => reading != null && !exactDocument(reading));
        })) return false;
    if (attempts.slice(0,-1).some(attempt => attempt.successful !== false || !Array.isArray(attempt.errorMessages) ||
        !attempt.errorMessages.length || !attempt.errorMessages.every(error => quiet(object(error)) && captureError(error)))) return false;
    const photos = [approved.identificationCardFront,approved.identificationCardBack,approved.photo].filter(value => value != null);
    return photos.length > 0 && photos.length < 3 && photos.every(hasFaceImage);
  }

  // A finished facial mismatch can only be archived for a new capture.
  // This digest identifies the retired result and is never an approval.
  async function inspectManualMismatchRestart(input: FaceQuery, contactAt: number): Promise<string | null> {
    const latest = Math.min(Date.now() + 60_000, contactAt + 86_400_000);
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 || contactAt > Date.now()) return null;
    const data = await readFace(input);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && !value.length);
    const quiet = (value: Json) => value.alert == null && empty(value.alerts) && empty(value.signals);
    if (data.status !== "VALIDATED" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (data.emailValidated != null && data.emailValidated !== "") || typeof data.hash !== "string" ||
        !data.hash.trim() || !quiet(data) || !empty(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length !== 3) return null;

    const reading = (value: unknown) => {
      if (value == null) return null;
      const ocr = object(value);
      if (!quiet(ocr) || !matchesOcrNumber(ocr.documentNumber, input.documentNumber) ||
          !matchesOcrName(ocr, input.name, input.documentNumber, data.name)) return false;
      return [ocr.documentNumber, ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
    };
    const rootOcr = reading(data.ocrData);
    const rootCard = reading(data.identificationCardData);
    const createdAt = attemptTime(data.createdAt);
    if (!rootOcr || rootCard === false || !Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000) return null;

    const attempts = [];
    const ordered = data.attempts.map(object).sort((a, b) => attemptTime(a.date) - attemptTime(b.date));
    const expectedErrors = ["error_not_similarity", "error_not_similarity", "flow_error_not_similarity"];
    let previousAt = contactAt - 1;
    for (const [index, attempt] of ordered.entries()) {
      const at = attemptTime(attempt.date);
      const errors = attempt.errorMessages;
      const similarity = attempt.similarity;
      if (!Number.isSafeInteger(at) || at < createdAt || at <= previousAt || at >= latest ||
          typeof similarity !== "number" || !Number.isFinite(similarity) || similarity < 0 || similarity > 100 ||
          attempt.successful !== false || !quiet(attempt) || !Array.isArray(errors) || errors.length !== 1) return null;
      const error = object(errors[0]);
      if (!quiet(error) || error.key !== "FACE" || error.error !== expectedErrors[index]) return null;
      const ocr = reading(attempt.ocrData);
      const card = reading(attempt.identificationCardData);
      if (ocr === false || card === false || !hasFaceImage(attempt.photo) ||
          (index === 0 && (!card || !hasFaceImage(attempt.identificationCardFront) || !hasFaceImage(attempt.identificationCardBack)))) return null;
      const images = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo].filter(value => value != null);
      if (!images.every(hasFaceImage)) return null;
      const paths = images.map(value => {
        const url = new URL(String(value));
        return url.origin + url.pathname;
      });
      if (new Set(paths).size !== paths.length) return null;
      attempts.push([at, error.error, similarity, ocr, card, paths]);
      previousAt = at;
    }
    return createHash("sha256").update(JSON.stringify([
      "finser.auco.manual-mismatch-restart.v1", creator, input.reference, input.code, input.phone,
      input.documentNumber, canonicalName(input.name), data.hash, contactAt, createdAt, rootOcr, rootCard, attempts,
    ])).digest("hex");
  }

  // This exact mixed failure sequence may be archived by Central only to
  // request a fresh invitation. It cannot authorize any identity or signature.
  async function inspectMixedCaptureRestart(input: FaceQuery, contactAt: number, noticeAt: number): Promise<string | null> {
    const latest = Math.min(Date.now()+60_000,noticeAt+60_000,contactAt+86_400_000);
    if (input.channel!=="whatsapp" || !Number.isSafeInteger(contactAt) || contactAt<=0 ||
        !Number.isSafeInteger(noticeAt) || noticeAt<contactAt || noticeAt> Date.now() || noticeAt>=contactAt+86_400_000) return null;
    const data=await readFace(input);
    const empty=(value:unknown)=>value==null || (Array.isArray(value) && !value.length);
    const quiet=(value:Json)=>value.alert==null && empty(value.alerts) && empty(value.signals);
    if (data.status!=="BLOCKED" || (data.finish??data.finished)!==true ||
        (data.finish!==undefined && data.finish!==true) || (data.finished!==undefined && data.finished!==true) ||
        (data.emailValidated!=null && data.emailValidated!=="") || !quiet(data) || !empty(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length!==3 || typeof data.hash!=="string" || !data.hash.trim()) return null;
    const reading=(value:unknown)=>{
      if(value==null) return null;
      if(typeof value!=="object" || Array.isArray(value)) return false;
      const ocr=object(value);
      if(!quiet(ocr) || !matchesOcrNumber(ocr.documentNumber,input.documentNumber) ||
          ![ocr.givenNames,ocr.surname,ocr.name,ocr.fullName].every(field=>typeof field==="string"&&field.trim()) ||
          !matchesOcrName(ocr,input.name,input.documentNumber,data.name)) return false;
      return [ocr.documentNumber,ocr.givenNames,ocr.surname,ocr.name,ocr.fullName];
    };
    const rootOcr=reading(data.ocrData),rootCard=reading(data.identificationCardData);
    if(!rootOcr||rootCard===false) return null;
    const createdAt=data.createdAt==null?null:attemptTime(data.createdAt);
    if(createdAt!==null && (!Number.isSafeInteger(createdAt)||createdAt<contactAt-60_000||createdAt>noticeAt)) return null;
    const ordered=data.attempts.map(object).sort((a,b)=>attemptTime(a.date)-attemptTime(b.date));
    const expected=["error_face_not_found","error_face_not_found","flow_error_not_similarity"];
    const history=[];
    let previousAt=contactAt-1;
    for(const [index,attempt] of ordered.entries()) {
      const at=attemptTime(attempt.date),errors=attempt.errorMessages,similarity=attempt.similarity;
      if(!Number.isSafeInteger(at)||at<=previousAt||at>latest||(createdAt!==null&&at<createdAt)||attempt.successful!==false||
          !quiet(attempt)||!Array.isArray(errors)||errors.length!==1||
          typeof similarity!=="number"||!Number.isFinite(similarity)||similarity<0||similarity>100) return null;
      const error=object(errors[0]);
      if(error.key!=="FACE"||error.error!==expected[index]||!quiet(error)) return null;
      const ocr=reading(attempt.ocrData),card=reading(attempt.identificationCardData);
      if(ocr===false||!card||!hasFaceImage(attempt.identificationCardFront)||!hasFaceImage(attempt.photo)||
          (index===0&&!hasFaceImage(attempt.identificationCardBack))) return null;
      const images=[attempt.identificationCardFront,attempt.identificationCardBack,attempt.photo].filter(value=>value!=null);
      if(!images.every(hasFaceImage)) return null;
      const paths=images.map(value=>{const url=new URL(String(value));return url.origin+url.pathname});
      if(new Set(paths).size!==paths.length) return null;
      history.push([at,error.error,similarity??null,ocr,card,paths]);
      previousAt=at;
    }
    return createHash("sha256").update(JSON.stringify(["finser.auco.mixed-capture-restart.v1",creator,input.reference,input.code,
      input.phone,input.documentNumber,canonicalName(input.name),contactAt,noticeAt,createdAt,data.hash??null,rootOcr,rootCard,history])).digest("hex");
  }

  async function getFace(input: FaceQuery & { surnameReviewDigest?: string; selfieRetry?: boolean; givenNameOcr?: boolean;
    partialNameParts?: AucoNameParts }) {
    const { documentNumber, name, surnameReviewDigest, givenNameOcr, selfieRetry } = input;
    const data = await readFace(input);
    if (givenNameOcr && (selfieRetry || surnameReviewDigest === undefined)) return { status: "REVIEW" } as const;
    if (surnameReviewDigest !== undefined) {
      // Only the backend may supply the analyst decision from the sealed receipt.
      // If evidence has changed, never fall through to automatic acceptance.
      const candidate = selfieRetry ? approvedSelfieRetry(data, input) :
        givenNameOcr ? givenNameOcrCandidate(data, input) : surnameCandidate(data, input);
      if (!candidate || candidate.digest !== surnameReviewDigest) return { status: "REVIEW" } as const;
      return { status: "APPROVED", approvedAt: candidate.approvedAt } as const;
    }
    const status = faceStatus(data, documentNumber, name);
    if (status === "REVIEW" && input.partialNameParts) {
      const partial = partialNameEvidence(data, input, input.partialNameParts);
      if (partial) return partial;
    }
    // The analyst may replace only an untouched invitation. Missing evidence is not consent to restart.
    if (status === "INPROGRESS" && input.channel === "whatsapp") {
      const unused = Array.isArray(data.attempts) && data.attempts.length === 0 &&
        !data.emailValidated && (data.signals == null || (Array.isArray(data.signals) && !data.signals.length));
      return { status, unused } as const;
    }
    if (status !== "APPROVED") return { status } as const;
    // faceStatus has already required exactly one successful attempt with a valid timestamp.
    const successful = (data.attempts as Json[]).find(attempt => attempt.successful === true)!;
    return { status, approvedAt: attemptTime(successful.date) } as const;
  }

  async function uploadDocument({ reference, documentNumber, email, phone, name, documentName, pdf, position, channel,signatureChannel }: Upload) {
    requireName(name);
    const whatsapp = isWhatsApp(channel, phone);
    const emailSignature=signatureChannel==="email";
    if (signatureChannel!==undefined && (!emailSignature || !whatsapp)) throw Error("AUCO_INPUT");
    if (typeof documentName !== "string" || !documentName.trim() || documentName.length > 200 ||
        !(pdf instanceof Uint8Array) || pdf.byteLength > 10 * 1024 * 1024 ||
        !Buffer.from(pdf.subarray(0, 5)).equals(Buffer.from("%PDF-")) ||
        !Array.isArray(position) || position.length !== 6) throw Error("AUCO_INPUT");
    const marks = Array.from(position, signaturePosition);
    if (marks.some((p, index) => p.page !== index + 1)) throw Error("AUCO_INPUT");
    const source = Buffer.from(pdf);
    const signerBinding = binding(reference, documentNumber, name, email, phone, createHash("sha256").update(source).digest("hex"), whatsapp,emailSignature);
    // Individual options override global options in full. AUCO handles the OTP.
    const options = whatsapp ? { camera: "photo", whatsapp: !emailSignature, both: false, otpCode: emailSignature?"email":"phone" } : { camera: "photo" };
    const data = await request("/document/upload", {
      email: creator, name: documentName, file: source.toString("base64"),
      notification: whatsapp, custom: { reference, signerBinding },
      signProfile: [{ name, email, phone, role: "SIGNER", notification: whatsapp,
        camera: true, otpCode: whatsapp, options, position: marks }],
    });
    if (!matches(data.document, docCode)) throw Error("AUCO_CREATION_SCHEMA");
    if (whatsapp && (data.signProfile === undefined || (Array.isArray(data.signProfile) && !data.signProfile.length))) {
      return { code: data.document, signerId: "" };
    }
    const signer = checkSigner(data.signProfile, { reference, name, email, phone, documentNumber, channel }, undefined, whatsapp,emailSignature);
    return { code: data.document, signerId: signer.id };
  }

  async function readBoundDocument(input: DocumentQuery, requireWhatsappPhone = false, historicalEmail = false) {
    const { reference, documentNumber, name, email, phone, code, signerId, originalSha256, channel,signatureChannel } = input;
    requireName(name);
    const whatsapp = isWhatsApp(channel, phone);
    const emailSignature=signatureChannel==="email";
    if (signatureChannel!==undefined && (!emailSignature || !whatsapp || historicalEmail)) throw Error("AUCO_INPUT");
    const awaitingId = whatsapp && signerId === "";
    if (!awaitingId) requireDocument(code, signerId);
    else if (!matches(code, docCode)) throw Error("AUCO_INPUT");
    const expectedSigner = { reference, documentNumber, email, phone, name, channel };
    const expected = binding(reference, documentNumber, name, email, phone, originalSha256, whatsapp,emailSignature);
    const data = await request("/document", code);
    const custom = object(data.custom);
    const pending = awaitingId && data.status === "CREATED";
    const unassigned=emailSignature && pending &&
      (data.signProfile===undefined || Array.isArray(data.signProfile) && data.signProfile.length===0);
    const signer = unassigned ? {id:"",status:"PENDING"} :
      checkSigner(data.signProfile, expectedSigner, undefined, pending, historicalEmail||emailSignature);
    if ((requireWhatsappPhone || emailSignature) && !unassigned &&
        (!whatsapp || !matchesPhone(only(data.signProfile).phone, phone))) {
      throw Error("AUCO_MISMATCH");
    }
    if (data.code !== code || (!awaitingId && signer.id !== signerId) ||
        custom.reference !== reference || custom.signerBinding !== expected ||
        (!signer.id && signer.status !== "PENDING" && signer.status !== "NOTIFICATION")) {
      throw Error("AUCO_MISMATCH");
    }
    const nested = data.data === undefined ? undefined : object(data.data);
    if (nested) {
      if (nested.code !== undefined && nested.code !== code) throw Error("AUCO_MISMATCH");
      if (nested.signProfile !== undefined && !(unassigned && Array.isArray(nested.signProfile) && !nested.signProfile.length)) {
        const copy = checkSigner(nested.signProfile, expectedSigner, signer.id, pending, historicalEmail||emailSignature);
        if (copy.id !== signer.id || (copy.status !== undefined && copy.status !== signer.status)) {
          throw Error("AUCO_MISMATCH");
        }
      }
    }
    return { data, nested, signer, whatsapp };
  }

  const quietReactivationEvidence=(value:Json)=>value.alert==null &&
    [value.alerts,value.signals,value.errorMessages].every(items=>items==null ||
      (Array.isArray(items) && items.length===0));

  async function getDocument(input: DocumentQuery & { forReminder?: boolean; forReactivation?: boolean }): Promise<DocumentResult> {
    const { data, nested, signer, whatsapp } = await readBoundDocument(input, input.forReminder || input.forReactivation);
    const status = data.status, participant = signer.status;
    if (input.forReactivation || input.signatureChannel==="email") {
      const emailSignature=input.signatureChannel==="email";
      if (!whatsapp || (emailSignature && input.forReactivation) || !quietReactivationEvidence(data) ||
          (signer.id && !quietReactivationEvidence(only(data.signProfile))) ||
          (nested && (!quietReactivationEvidence(nested) || (nested.status != null && nested.status!==status) ||
            (nested.signProfile !== undefined && signer.id && !quietReactivationEvidence(only(nested.signProfile))))) ||
          (data.hash != null && !matches(data.hash,/^[a-zA-Z0-9_+/=-]{1,256}$/))) {
        throw Error("AUCO_MISMATCH");
      }
    }
    const result: DocumentResult = {
      status: status === "CREATED" || status === "FINISH" || status === "REJECTED" || status === "EXPIRED" ? status : "REVIEW",
      signerStatus: participant === "NOTIFICATION" || participant === "REJECT" || participant === "FINISH" ||
        participant === "BLOCK" || participant === "PENDING" ? participant : "REVIEW",
    };
    if (whatsapp && signer.id) result.signerId = signer.id;
    if (result.status === "FINISH" && (result.signerStatus === "FINISH" ||
        (input.forReactivation && result.signerStatus === "REJECT"))) {
      result.url = evidenceUrl(data.url);
      result.certificateUrl = evidenceUrl(data.certificateUrl);
      if (matches(data.hash, /^[a-zA-Z0-9_+/=-]{1,256}$/)) result.hash = data.hash;
    }
    return result;
  }

  async function readDocumentRoadmap(code: string) {
    const data = await request("/document/roadmap", code);
    if (data.documentCode !== code) throw Error("AUCO_MISMATCH");
    const author = data.author == null ? undefined : object(data.author);
    if (author?.email !== undefined && author.email !== creator) throw Error("AUCO_MISMATCH");
    const signer = only(data.participants);
    if (!Array.isArray(data.activityLog)) throw Error("AUCO_SCHEMA");
    return { data, signer, events: data.activityLog.map(object) };
  }

  // A completed document originally issued for WhatsApp may have been changed
  // to email in AUCO. This read alone never changes the local decision.
  async function inspectHistoricalEmailSignature(input:DocumentQuery,identityAt:number):
      Promise<(HistoricalEmailSignatureProof & {url:string})|null> {
    if (!isWhatsApp(input.channel,input.phone) || !Number.isSafeInteger(identityAt) || identityAt<=0 ||
        !matches(input.email,mail) || placeholder.test(input.email)) return null;
    requireDocument(input.code,input.signerId);
    const {data,nested,signer}=await readBoundDocument(input,true,true);
    if (data.status!=="FINISH" || signer.status!=="FINISH" || !quietReactivationEvidence(data) ||
        !quietReactivationEvidence(only(data.signProfile)) ||
        (nested && (!quietReactivationEvidence(nested) || (nested.status!=null && nested.status!=="FINISH") ||
          (nested.signProfile!==undefined && !quietReactivationEvidence(only(nested.signProfile))))) ||
        (data.hash!=null && !matches(data.hash,/^[a-zA-Z0-9_+/=-]{1,256}$/))) return null;
    const url=evidenceUrl(data.url);
    if (!url) return null;
    const roadmap=await readDocumentRoadmap(input.code);
    const actions=["NOTIFICATION_SIGN","PARTICIPANT_READ","REMINDER_SIGN","UPDATE_SIGN",
      "UPDATE_SIGNER","PARTICIPANT_READ","PARTICIPANT_SIGN"];
    const times=roadmap.events.map(event=>attemptTime(event.timestamp));
    if (roadmap.signer.id!==input.signerId || !signerRole(roadmap.signer.role) ||
        !matchesPhone(roadmap.signer.phone,input.phone) ||
        (roadmap.signer.email!==undefined && !matchesSignerEmail(roadmap.signer.email,input.email,true)) ||
        (roadmap.signer.status!=null && roadmap.signer.status!=="FINISH") ||
        (roadmap.data.status!=null && roadmap.data.status!=="FINISH") ||
        !quietReactivationEvidence(roadmap.data) || !quietReactivationEvidence(roadmap.signer) ||
        roadmap.events.length!==actions.length || roadmap.events.some((event,i)=>
          event.action!==actions[i] || !quietReactivationEvidence(event) || event.participant!==input.signerId ||
          (i<3 ? event.platform!=="WHATSAPP" || !matchesPhone(event.by,input.phone) :
            event.platform!=="EMAIL" || !matchesSignerEmail(event.by,input.email,true)) ||
          !Number.isSafeInteger(times[i]) || times[i]<=(i?times[i-1]:identityAt) || times[i]>Date.now()+60_000)) return null;
    const digest=createHash("sha256").update(JSON.stringify(["finser.auco.historical-email.v1",input.reference,
      input.code,input.signerId,input.documentNumber,input.name,input.email,input.phone,input.originalSha256,identityAt,times])).digest("hex");
    return {digest,notifiedAt:times[0],whatsappReadAt:times[1],remindedAt:times[2],
      updatedAt:times[3],signerUpdatedAt:times[4],readAt:times[5],signedAt:times[6],url};
  }

  async function getRoadmap({ code, signerId, channel, phone, identityAt,signatureChannel,email }:
      DocumentRef & WithPhone & {identityAt?:number;signatureChannel?:"email";email?:string}) {
    requireDocument(code, signerId);
    const whatsapp = isWhatsApp(channel, phone);
    if (signatureChannel!==undefined && (signatureChannel!=="email" || !whatsapp || !matches(email,mail) ||
        placeholder.test(email) || !identityAt || !Number.isSafeInteger(identityAt))) throw Error("AUCO_INPUT");
    const { data, signer, events } = await readDocumentRoadmap(code);
    if (signer.id === undefined && !events.length && signerRole(signer.role)) return { signed: false, review: false };
    if (signer.id !== signerId || !signerRole(signer.role)) throw Error("AUCO_MISMATCH");
    if (signatureChannel==="email" && email && identityAt) {
      const sequence=["NOTIFICATION_SIGN","PARTICIPANT_READ","PARTICIPANT_SIGN","NOTIFICATION_FINISH"];
      const times=events.map(event=>attemptTime(event.timestamp));
      const signed=events.length>=3;
      const statuses=signed?["FINISH"]:["CREATED","PENDING","NOTIFICATION"];
      if ((signer.phone!==undefined && (!phone || !matchesPhone(signer.phone,phone))) ||
          (signer.email!==undefined && !matchesSignerEmail(signer.email,email,true)) ||
          (data.status!=null && data.status!==(signed?"FINISH":"CREATED")) ||
          (signer.status!=null && !statuses.includes(String(signer.status))) ||
          !quietReactivationEvidence(data) || !quietReactivationEvidence(signer) || events.length>sequence.length ||
          events.some((event,i)=>(event.action!==sequence[i] && !(i===1 && event.action==="READ_PARTICIPANT")) ||
            event.platform!=="EMAIL" || event.participant!==signerId ||
            !matchesSignerEmail(event.by,email,true) || !quietReactivationEvidence(event) ||
            !Number.isSafeInteger(times[i]) || times[i]<=(i?times[i-1]:identityAt) || times[i]>Date.now()+60_000)) {
        return {signed:false,review:true};
      }
      return signed ? {signed:true,review:false,emailSignature:{notifiedAt:times[0],readAt:times[1],signedAt:times[2]}} :
        {signed:false,review:false};
    }
    const signatures = events.filter(e => e.action === "PARTICIPANT_SIGN");
    // A rejection alone is final for this check. A later, affirmative signature
    // must follow a fresh read by this same signer on this exact document.
    if (events.some(e => e.action === "PARTICIPANT_REJECT")) {
      if (events.some(e => e.action === "REACTIVATION_SIGN")) {
        const reactivated=events.findIndex(e=>e.action==="REACTIVATION_SIGN");
        const notified=reactivated+1, read=reactivated+2, signed=reactivated+3;
        const sequence = ["NOTIFICATION_SIGN", ...Array(reactivated===3?2:1).fill("PARTICIPANT_REJECT"),
          "REACTIVATION_SIGN", events[notified]?.action==="REMINDER_SIGN"?"REMINDER_SIGN":"NOTIFICATION_SIGN",
          "PARTICIPANT_READ","PARTICIPANT_SIGN"];
        const times = events.map(e => attemptTime(e.timestamp));
        const creatorEvent = (event: Json) =>
          event.platform === "ARCHIVE" && event.participant === "ARCHIVE" && event.by === creator;
        if (!identityAt || !Number.isSafeInteger(identityAt) || identityAt <= 0 || !whatsapp || !phone ||
            !matchesPhone(signer.phone, phone) || (signer.status != null && signer.status !== "FINISH") ||
            (data.status != null && data.status !== "FINISH") ||
            !quietReactivationEvidence(data) || !quietReactivationEvidence(signer) || ![2,3].includes(reactivated) ||
            events.length !== sequence.length || events.some((e,i) =>
              e.action !== sequence[i] || !quietReactivationEvidence(e) ||
              (i === reactivated ? !creatorEvent(e) :
                e.platform !== "WHATSAPP" || e.participant !== signerId || !matchesPhone(e.by, phone)) ||
              !Number.isSafeInteger(times[i]) || times[i] <= (i ? times[i-1] : identityAt) ||
              times[i] > Date.now()+60_000)) return {signed:false,review:true};
        return {signed:true,review:false,priorRejection:true,rejectedAt:times[1],
          lastRejectedAt:times[reactivated-1],reactivatedAt:times[reactivated],notifiedAt:times[notified],
          readAt:times[read],signedAt:times[signed]};
      }
      const sequence = ["NOTIFICATION_SIGN", "PARTICIPANT_REJECT", "PARTICIPANT_READ", "PARTICIPANT_SIGN"];
      const times = events.map(e => attemptTime(e.timestamp));
      if (!identityAt || !Number.isSafeInteger(identityAt) || identityAt <= 0 || !whatsapp || !phone ||
          !matchesPhone(signer.phone, phone) || (signer.status != null && signer.status !== "FINISH") ||
          data.status != null && data.status !== "FINISH" ||
          events.length !== sequence.length || events.some((e,i) =>
            e.action !== sequence[i] || e.platform !== "WHATSAPP" || e.participant !== signerId ||
            !matchesPhone(e.by, phone) || !Number.isSafeInteger(times[i]) ||
            times[i] <= (i ? times[i-1] : identityAt) || times[i] > Date.now()+60000)) {
        return { signed: false, review: true };
      }
      return { signed:true, review:false, priorRejection:true, rejectedAt:times[1], readAt:times[2], signedAt:times[3] };
    }
    const allowed = ["PARTICIPANT_SIGN", "PARTICIPANT_READ", "READ_PARTICIPANT", "NOTIFICATION_FINISH"];
    let canRemind = false;
    if (whatsapp && phone) {
      allowed.push("NOTIFICATION_SIGN", "NOTIFICATION_FAILED_SIGN", "REMINDER_SIGN");
      // The WhatsApp audit trail is chronological. Bind the invitation and
      // signature to this participant without reading WhatsApp messages.
      const failed = events.findLastIndex(e => e.action === "NOTIFICATION_FAILED_SIGN");
      let notification = events.findIndex(e => e.action === "NOTIFICATION_SIGN");
      if (failed >= 0 && signatures.length) {
        // An unsuccessful invitation cannot establish delivery. Require a
        // subsequent reminder on the same WhatsApp before the signature.
        notification = events.findIndex((e, index) => index > failed && e.action === "REMINDER_SIGN");
        const failureAt = attemptTime(events[failed].timestamp);
        const reminderAt = attemptTime(events[notification]?.timestamp);
        const signedAt = attemptTime(signatures[0].timestamp);
        if (!identityAt || !Number.isSafeInteger(identityAt) || identityAt <= 0 ||
            !(identityAt < failureAt && failureAt < reminderAt && reminderAt < signedAt) ||
            signedAt > Date.now() + 60_000 || (signer.phone === undefined &&
              [events[failed], events[notification], signatures[0]].some(e => !matchesPhone(e.by, phone))) ||
            (data.status != null && data.status !== "FINISH") || (signer.status != null && signer.status !== "FINISH")) {
          return { signed: false, review: true };
        }
      }
      if ((signer.phone !== undefined && !matchesPhone(signer.phone, phone)) ||
          events.some(e => e.platform !== "WHATSAPP" || (e.by !== undefined && !matchesPhone(e.by, phone))) ||
          (signatures.length && (notification < 0 || notification >= events.indexOf(signatures[0]) ||
            (signer.phone === undefined && signatures[0].by === undefined)))) {
        return { signed: false, review: true };
      }
      canRemind = signatures.length === 0 && (notification >= 0 || failed >= 0) &&
        (data.status == null || data.status === "CREATED") &&
        (signer.status == null || signer.status === "PENDING" || signer.status === "NOTIFICATION") &&
        !events.some(e => e.action === "NOTIFICATION_FINISH");
    }
    const review = signatures.length > 1 || events.some(e => e.participant !== signerId ||
      typeof e.action !== "string" || !allowed.includes(e.action));
    return { signed: !review && signatures.length === 1, review, ...(!review && canRemind ? { canRemind: true } : {}) };
  }

  async function remindDocument({ code, signerId, channel, phone }: DocumentRef & WithPhone) {
    requireDocument(code, signerId);
    if (!isWhatsApp(channel, phone)) throw Error("AUCO_INPUT");
    const reply = await request("/document/reminder", { code: code + signerId });
    if (reply.message !== "OK" || Object.keys(reply).length !== 1) throw Error("AUCO_REMINDER_UNCERTAIN");
  }

  async function checkCancellation(input: DocumentQuery, cancelled: boolean, requestedAt?: number, authenticatedAck = false) {
    if (!isWhatsApp(input.channel, input.phone)) return false;
    const { data, nested, signer } = await readBoundDocument(input, true);
    const status = cancelled ? "REJECTED" : "CREATED";
    const pendingSigner = (value: unknown) => value === "NOTIFICATION" || value === "PENDING";
    const unsignedSigner = (value: unknown) => pendingSigner(value) || (cancelled && value === "REJECT");
    if (data.status !== status || !signer.id || !unsignedSigner(signer.status) ||
        (nested?.status != null && nested.status !== status) ||
        (data.signFinish != null && data.signFinish !== false) ||
        (nested?.signFinish != null && nested.signFinish !== false)) return false;

    const trail = await readDocumentRoadmap(input.code);
    if (trail.signer.id !== signer.id || !signerRole(trail.signer.role) ||
        (trail.signer.phone !== undefined && !matchesPhone(trail.signer.phone, input.phone)) ||
        (trail.signer.status != null && !unsignedSigner(trail.signer.status)) ||
        (trail.data.status != null && trail.data.status !== status)) return false;
    const allowed = new Set(["NOTIFICATION_SIGN", "NOTIFICATION_FAILED_SIGN", "REMINDER_SIGN",
      "PARTICIPANT_READ", "READ_PARTICIPANT"]);
    const lastEvent = trail.events.at(-1);
    const terminal = cancelled && lastEvent?.action === "CANCEL_SIGN" ? lastEvent : undefined;
    const activity = terminal ? trail.events.slice(0, -1) : trail.events;
    const now = Date.now();
    let previous = 0;
    for (const event of activity) {
      const time = attemptTime(event.timestamp);
      if (typeof event.action !== "string" || !allowed.has(event.action) || event.participant !== signer.id ||
          event.platform !== "WHATSAPP" || (event.by !== undefined && !matchesPhone(event.by, input.phone)) ||
          !Number.isSafeInteger(time) || time < previous || time > now + 60000) return false;
      previous = time;
    }
    if (!cancelled) return true;
    // The API can acknowledge cancellation without adding an Archive event.
    // Reuse this evidence only when the caller has the authenticated write acknowledgment.
    if (!terminal) return authenticatedAck === true && requestedAt !== undefined && signer.status === "NOTIFICATION" &&
      (trail.signer.status == null || trail.signer.status === "NOTIFICATION");
    const cancelledAt = attemptTime(terminal?.timestamp);
    return terminal?.action === "CANCEL_SIGN" && terminal.platform === "ARCHIVE" &&
      terminal.participant === "ARCHIVE" && terminal.by === creator && Number.isSafeInteger(cancelledAt) &&
      cancelledAt >= Math.max(previous, requestedAt ?? 0) && cancelledAt <= now + 60000;
  }

  async function inspectUnsignedCancellationTarget(input: DocumentQuery): Promise<boolean> {
    return checkCancellation(input, false);
  }

  async function confirmCancellation(input: DocumentQuery, requestedAt?: number, authenticatedAck = false): Promise<boolean> {
    if (requestedAt !== undefined && (!Number.isSafeInteger(requestedAt) || requestedAt <= 0)) throw Error("AUCO_INPUT");
    if (requestedAt !== undefined && requestedAt > Date.now()) return false;
    return checkCancellation(input, true, requestedAt, authenticatedAck);
  }

  async function cancelUnsignedDocument(input: DocumentQuery): Promise<true> {
    if (!await inspectUnsignedCancellationTarget(input)) throw Error("AUCO_CANCEL_CONFLICT");
    const requestedAt = Date.now();
    const reply = await request("/document/cancel", {
      codes: [input.code],
      email: creator,
      message: "FINSER PAY canceló esta solicitud de firma. Usa únicamente el nuevo enlace cuando lo recibas.",
    });
    const errors = object(reply.errors);
    if (reply.success !== 1 || errors.cant !== 0 ||
        (errors.documents != null && (!Array.isArray(errors.documents) || errors.documents.length !== 0)) ||
        !await confirmCancellation(input, requestedAt, true)) throw Error("AUCO_CANCEL_UNCERTAIN");
    return true;
  }

  return { createFace, getFace, confirmInvalidatedFace, inspectSurname, inspectFaceRestart, inspectIncompleteApprovedFace, inspectManualFace,
    inspectPortalApprovedFace, inspectFinalFaceApproval, inspectApprovedContactMismatch, inspectExpiredFaceRestart, inspectManualMismatchRestart, inspectMixedCaptureRestart, uploadDocument, getDocument, getRoadmap, inspectHistoricalEmailSignature, remindDocument,
    inspectUnsignedCancellationTarget, cancelUnsignedDocument, confirmCancellation };
}

export type AucoCreditClient = ReturnType<typeof createAucoCreditClient>;
