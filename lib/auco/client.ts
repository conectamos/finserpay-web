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
type FacePreview = {
  status: "INPROGRESS" | "APPROVED" | "VALIDATED" | "BLOCKED" | "INVALIDATED" | "EXPIRED" | "UNKNOWN";
  attempts: number | null;
  contact: "MATCH" | "DIFFERENT" | "UNKNOWN";
};
export type AucoNameParts = {
  given: readonly [string, string];
  surnames: readonly [string, string];
  inferredFromFullName?: true;
};
export type AucoSurnameReview = {
  reason?: "SELFIE_RETRY" | "GIVEN_NAME_OCR" | "SINGLE_NAME_OCR";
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
  requireRoadmapPhone?: true;
  // Ephemeral, backend only. Never persist or expose these URLs to a client.
  url?: string;
  certificateUrl?: string;
  hash?: string;
};
export type HistoricalEmailSignatureProof = {
  digest: string; notifiedAt: number; whatsappReadAt: number; remindedAt: number | null;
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
  emailSignature = false) {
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
      (options.otpCode !== undefined && options.otpCode !== (emailSignature?"email":"phone")) ||
      (options.whatsapp !== undefined && options.whatsapp !== !emailSignature) ||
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

function readFinalApprovalName(ocr: Json, input: FaceQuery, processName: unknown) {
  const fields = [ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
  if (fields.some(field => field != null && (typeof field !== "string" || !field.trim()))) return null;
  const [given, surname, name, fullName] = fields.map(field => typeof field === "string" ? canonicalName(field) : undefined);
  const grouped = given && surname ? given + " " + surname : undefined;
  const value = grouped ?? name ?? fullName;
  if (value && ((name && name !== value) || (given && value !== given && !value.startsWith(given + " ")) ||
      (surname && value !== surname && !value.endsWith(" " + surname)) ||
      (fullName && fullName !== value && (!grouped || fullName !== surname + " " + given)))) {
    // AUCO can render Ñ as N only in its grouped OCR fields. Require the
    // independently exact full name and the bound document before normalizing.
    if (!given || !verifiedOcrAliases(ocr, input.name, input.documentNumber, processName)) return null;
    const exact = canonicalName(input.name);
    return { value: exact, given, surname: exact.slice(given.length + 1) };
  }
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

const noFaceIssues = (value: unknown) => value == null || (Array.isArray(value) && !value.length);
function quietFaceEvidence(value: Json) {
  return value.alert == null && noFaceIssues(value.alerts) &&
    (value.signals == null || (Array.isArray(value.signals) && value.signals.every(signal => {
      if (!signal || typeof signal !== "object" || Array.isArray(signal)) return false;
      const data = object(signal);
      return data.severity === "INFO" && typeof data.code === "string" && !!data.code &&
        data.code.trim() === data.code && data.alert == null && noFaceIssues(data.alerts) &&
        noFaceIssues(data.errorMessages) && noFaceIssues(data.signals);
    })));
}

function independentFaceReading(value: Json, input: FaceQuery, processName: unknown) {
  const named = (field: unknown) => typeof field === "string" && !!field.trim();
  return quietFaceEvidence(value) && noFaceIssues(value.errorMessages) &&
    matchesOcrNumber(value.documentNumber, input.documentNumber) &&
    (named(value.name) || named(value.fullName) || (named(value.givenNames) && named(value.surname))) &&
    matchesOcrName(value, input.name, input.documentNumber, processName);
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
  if (!approved || attempts.length > 3 || !noFaceIssues(approved.errorMessages) ||
      !noFaceIssues(data.errorMessages) || (data.finish !== undefined && data.finish !== true) ||
      (data.finished !== undefined && data.finished !== true) ||
      [data, ...attempts].some(item => !quietFaceEvidence(item) ||
        [item.ocrData, item.identificationCardData].some(value => value != null &&
          (!quietFaceEvidence(object(value)) || !noFaceIssues(object(value).errorMessages))))) return "REVIEW";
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

function oneLetterEdit(expected: string, observed: string, minimumLength: number) {
  const [short, long] = [Array.from(expected), Array.from(observed)].sort((a, b) => a.length - b.length);
  if (short.length < minimumLength || long.length - short.length > 1 || expected === observed) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  // Skip one substitution or one extra character. Reordering is not an edit here.
  return short.slice(i + (short.length === long.length ? 1 : 0)).join("") === long.slice(i + 1).join("");
}

// This only proposes a comparison with the authenticated original DataCrédito
// identity. Never infer a missing name, or use the launch form as an OCR read.
function singleNameOcrCandidate(data: Json, input: FaceQuery): AucoSurnameReview | null {
  const registered = canonicalName(input.name).split(" ");
  if (registered.length !== 3 || input.channel !== "whatsapp" || data.platform !== "whatsapp" ||
      !matchesName(data.name, input.name) || (data.code !== undefined && data.code !== input.code) ||
      (data.finish ?? data.finished) !== true || !Array.isArray(data.attempts) || data.attempts.length !== 1) return null;
  const evidence = faceEvidence(data, input.documentNumber);
  if (typeof evidence === "string") return null;
  const [root, card] = evidence.readings.map(ocr => readFinalApprovalName(ocr, input, data.name));
  if (!root?.given || !root.surname || root.given.includes(" ") || root.surname.split(" ").length !== 2 ||
      !card?.given || !card.surname || !finalApprovalNamesAgree(root, card)) return null;
  const observed = [root.given, ...root.surname.split(" ")];
  if (![...registered, ...observed].every(word => /^\p{Script=Latin}{2,50}$/u.test(word) &&
      /^\p{L}+$/u.test(word) && !nameParticles.has(word))) return null;
  const same = registered.filter((word, i) => word === observed[i]);
  const changed = registered.findIndex((word, i) => word !== observed[i]);
  if (same.length !== 2 || new Set(same).size !== 2 || !oneLetterEdit(registered[changed], observed[changed], 2)) return null;
  const attempt = object(data.attempts[0]);
  for (const extra of [data.identificationCardData, attempt.ocrData]) {
    if (extra == null) continue;
    const ocr = object(extra);
    const parsed = readFinalApprovalName(ocr, input, data.name);
    if (!parsed || !finalApprovalNamesAgree(root, parsed) ||
        (ocr.documentNumber != null && !matchesOcrNumber(ocr.documentNumber, input.documentNumber))) return null;
  }
  const refs = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo].map(value => {
    const url = new URL(String(value));
    return url.origin + url.pathname;
  });
  if (new Set(refs).size !== 3) return null;
  const digest = createHash("sha256").update(JSON.stringify([
    "finser.auco.single-name-ocr.v1", data.email, input.reference, input.code, input.phone,
    input.documentNumber, registered, data.hash, evidence.approvedAt, observed, refs,
  ])).digest("hex");
  return { reason: "SINGLE_NAME_OCR", registeredSurname: registered.slice(1).join(" "),
    readSurname: root.surname, digest, approvedAt: evidence.approvedAt };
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

export function createAucoCreditClient({ puk, prk, creator }: Keys, options?: { preview: true; signal?:AbortSignal }) {
  requireProduction();
  if (!matches(puk, /^puk_[a-zA-Z0-9_-]{16,400}$/) || !matches(prk, /^prk_[a-zA-Z0-9_-]{16,400}$/) ||
      !matches(creator, mail) || creator.length > 254) throw Error("AUCO_KEY");

  // One preview instance per diagnostic request. Keep the serialized response
  // for this request only, including a failed read, and parse it per inspector.
  // The regular client always goes back to AUCO before committing an action.
  const reads = options?.preview === true ? new Map<string, Promise<string>>() : null;
  type Path = "/veriface" | "/document/upload" | "/document" | "/document/roadmap" |
    "/document/reminder" | "/document/reactivate" | "/document/cancel";
  async function request(path: Path, input: string | Json) {
    requireProduction();
    if (!reads) return send(path, input);
    if (options?.signal?.aborted) throw Error("AUCO_UNAVAILABLE");
    if (typeof input !== "string" || !["/veriface", "/document", "/document/roadmap"].includes(path)) {
      throw Error("AUCO_PREVIEW_READ_ONLY");
    }
    const key = path + ":" + input;
    let result = reads.get(key);
    if (!result) {
      result = send(path, input).then(value => JSON.stringify(value));
      reads.set(key, result);
    }
    return object(JSON.parse(await result));
  }

  async function send(path: Path, input: string | Json) {
    const url = new URL(base + path);
    const read = typeof input === "string";
    if (read) url.searchParams.set("code", input);
    // No retries. A timeout or unreadable response after a POST may represent a created process.
    let response: Response;
    try {
      response = await fetch(url, {
        method: read ? "GET" : path === "/document/reactivate" ? "PUT" : "POST",
        redirect: "error", cache: "no-store", credentials: "omit",
        signal: options?.signal ? AbortSignal.any([options.signal,AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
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

  // Display metadata only. Neither a provider status nor a matching contact
  // authenticates a person or replaces the approval checks in readFace.
  async function previewFace(input: FaceQuery): Promise<FacePreview> {
    if (!reads) throw Error("AUCO_PREVIEW_REQUIRED");
    const data = await readBoundFace(input);
    const phone = input.channel === "whatsapp" ? explicitColombianWhatsapp(data.phone) : null;
    const { status, attempts } = data;
    return {
      status: status === "INPROGRESS" || status === "APPROVED" || status === "VALIDATED" ||
        status === "BLOCKED" || status === "INVALIDATED" || status === "EXPIRED" ? status : "UNKNOWN",
      attempts: Array.isArray(attempts) && attempts.length <= 3 &&
        attempts.every(item => item && typeof item === "object" && !Array.isArray(item)) ? attempts.length : null,
      contact: !phone ? "UNKNOWN" : phone === input.phone ? "MATCH" : "DIFFERENT",
    };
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
    if (key === "FACE" && (error === "error_photo_not_face" || error === "error_multiple_faces" || error === "error_face_not_found")) return key;
    return null;
  }

  // Only these Guardian associations can be cleared by the provider's manual
  // decision. A block-list match or civil-registry conflict remains a stop.
  const clearableGuardianSignals = new Set([
    "ALERT_FACE", "ALERT_EMAIL_CHANGED", "ALERT_PHONE_CHANGED", "ALERT_EMAIL",
    "ALERT_PHONE", "ALERT_DEVICE", "ALERT_IP", "ALERT_LOCATION",
  ]);
  function providerSignals(value: unknown): [string, string][] | null {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 100) return null;
    const signals: [string, string][] = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const signal = object(item);
      if (!matches(signal.code, /^[A-Z][A-Z0-9_]{0,79}$/) ||
          !matches(signal.severity, /^(?:INFO|ALERT|REPORT)$/) ||
          signal.alert != null || !noFaceIssues(signal.alerts) ||
          !noFaceIssues(signal.signals) || !noFaceIssues(signal.errorMessages)) return null;
      signals.push([signal.code, signal.severity]);
    }
    return signals.sort();
  }

  function providerSignalCleared([code, severity]: [string, string]) {
    if (severity === "REPORT" || /REPORT|FRAUD|DECEASED|IDENTITY_MISMATCH|IDENTIFICATION_NOT_FOUND|FACE_MISMATCH/.test(code)) return false;
    return severity === "INFO" || (severity === "ALERT" && clearableGuardianSignals.has(code));
  }

  function providerErrors(value: unknown, requireCleared: boolean) {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 100) return null;
    const errors: [string, string, [string, string][]][] = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const error = object(item);
      const signals = providerSignals(error.signals);
      if (!matches(error.key, /^[A-Z][A-Z0-9_]{0,79}$/) ||
          !matches(error.error, /^[a-z][a-z0-9_]{0,119}$/) ||
          signals === null || error.alert != null || !noFaceIssues(error.alerts) ||
          !noFaceIssues(error.errorMessages)) return null;
      if (requireCleared && (!signals.every(providerSignalCleared) ||
          (!captureError(error) && !(error.key === "FACE" && /^(?:flow_error_not_similarity|error_not_similarity)$/.test(error.error))))) return null;
      errors.push([error.key, error.error, signals]);
    }
    return errors.sort();
  }

  function providerReadingNameMatches(name: FinalApprovalName, expected: string, nameParts?: AucoNameParts) {
    const actual = name.value ?? [name.given, name.surname].filter(Boolean).join(" ");
    const registered = canonicalName(expected);
    if (actual === registered) return true;
    const words = nameParts ? [...nameParts.given, ...nameParts.surnames].map(canonicalName) : registered.split(" ");
    const simple = (word: string) => Array.from(word).length > 1 && !nameParticles.has(word) &&
      /^[\p{Script=Latin}\p{M}]+$/u.test(word);
    const readWords = actual.split(" ");
    if (words.length !== 4 || words.join(" ") !== registered || !words.every(simple) ||
        readWords.length > 4 || !readWords.every(simple)) return false;
    return new Set(words.filter(word => readWords.includes(word))).size >= 2;
  }

  // A prior card corroborates spelling only. No prior capture is considered
  // accepted and no image is used to replace the final provider decision.
  function corroboratedContactName(input: FaceQuery, root: unknown, attempts: { attempt: Json }[]) {
    const words = canonicalName(input.name).split(" ");
    const simple = (word: string) => /^\p{Script=Latin}{2,50}$/u.test(word) && /^\p{L}+$/u.test(word) && !nameParticles.has(word);
    if (attempts.length < 2 || words.length !== 3 || !words.every(simple)) return null;
    const [given, first, second] = words;
    const family = first + " " + second;
    const read = (value: unknown, previous: boolean) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return null;
      const card = object(value);
      if (!matchesOcrNumber(card.documentNumber, input.documentNumber)) return null;
      const grouped = card.givenNames != null || card.surname != null;
      if (!grouped && (!previous || card.fullName == null)) return null;
      if (grouped && (typeof card.givenNames !== "string" || !matchesName(card.surname, family))) return null;
      const name = typeof card.givenNames === "string" ? canonicalName(card.givenNames) : given;
      if (!simple(name) || (previous ? name !== given : !oneLetterEdit(given, name, 4))) return null;
      const full = name + " " + family;
      if ((card.name != null && !matchesName(card.name, full)) ||
          (card.fullName != null && !matchesName(card.fullName, full) && !matchesName(card.fullName, family + " " + name))) return null;
      return full;
    };
    const variant = read(root, false);
    if (!variant || read(attempts.at(-1)?.attempt.identificationCardData, false) !== variant) return null;
    return attempts.slice(0, -1).some(({ attempt }) => read(attempt.identificationCardData, true)) ? variant : null;
  }

  // A final, authenticated GET is authoritative for the provider's manual
  // decision. It does not establish individual photo acceptance or attribute
  // the decision to anyone when AUCO omits emailValidated.
  async function inspectProviderValidatedFace(input: FaceQuery, contactAt: number, observedAt: number,
    nameParts?: AucoNameParts, requireKnownGuardianSignal = false, reconciledContact = false): Promise<string | null> {
    if (reconciledContact && (requireKnownGuardianSignal || input.channel !== "whatsapp")) return null;
    if (!Number.isSafeInteger(contactAt) || contactAt <= 0 ||
        !Number.isSafeInteger(observedAt) || observedAt < contactAt || observedAt > Date.now() + 60_000) return null;
    const data = await readFace(input);
    return providerValidatedEvidence(data, input, contactAt, observedAt, nameParts,
      requireKnownGuardianSignal ? "guardian" : reconciledContact ? "changed-contact" : "standard");
  }

  // Only a candidate for a separate, authenticated contact confirmation.
  // Never trust a new phone from the caller or relax the ordinary readFace binding.
  async function inspectValidatedContactMismatch(input: FaceQuery, contactAt: number, observedAt: number,
    nameParts?: AucoNameParts) {
    if (!validFinalFaceWindow(input, contactAt, observedAt)) return null;
    const data = await readBoundFace(input);
    const phone = explicitColombianWhatsapp(data.phone);
    if (!phone || phone === input.phone) return null;
    const digest = providerValidatedEvidence(data, { ...input, phone }, contactAt, observedAt, nameParts, "changed-contact");
    return digest ? { phone, digest } : null;
  }

  function providerValidatedEvidence(data: Json, input: FaceQuery, contactAt: number, observedAt: number,
    nameParts: AucoNameParts | undefined, mode: "standard" | "guardian" | "changed-contact"): string | null {
    if (data.status !== "VALIDATED" ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        typeof data.hash !== "string" || !data.hash.trim() || data.hash.length > 512 ||
        (data.emailValidated != null && data.emailValidated !== "" &&
          (!matches(data.emailValidated, mail) || data.emailValidated.length > 254))) return null;
    const createdAt = data.createdAt == null ? null : attemptTime(data.createdAt);
    if (createdAt !== null && (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 ||
        createdAt > observedAt + 60_000)) return null;
    if (data.attempts != null && (!Array.isArray(data.attempts) || data.attempts.length > 3)) return null;
    const attempts = (Array.isArray(data.attempts) ? data.attempts.map(item => {
      const attempt = object(item);
      return { attempt, at: attemptTime(attempt.date) };
    }) : []).sort((a, b) => a.at - b.at);
    if (attempts.some(({ attempt, at }, index) => !Number.isSafeInteger(at) || at < contactAt ||
        at > observedAt + 60_000 || (createdAt !== null && at < createdAt) ||
        (index > 0 && at <= attempts[index - 1].at) ||
        (attempt.successful != null && typeof attempt.successful !== "boolean") ||
        (attempt.similarity != null && (typeof attempt.similarity !== "number" ||
          !Number.isFinite(attempt.similarity) || attempt.similarity < 0 || attempt.similarity > 100)))) return null;

    const contactVariant = mode === "changed-contact" ? corroboratedContactName(input, data.ocrData, attempts) : null;
    const finalNames: FinalApprovalName[] = [];
    let finalDocumentRead = false;
    let hasKnownGuardianSignal = false;
    const metadata = (value: Json) => {
      const signals = providerSignals(value.signals);
      const errors = providerErrors(value.errorMessages, true);
      if (signals === null || errors === null || value.alert != null ||
          !noFaceIssues(value.alerts) || !signals.every(providerSignalCleared)) return null;
      if ([...signals,...errors.flatMap(error=>error[2])].some(([code,severity])=>
        severity==="ALERT" && clearableGuardianSignals.has(code))) hasKnownGuardianSignal=true;
      return [signals, errors];
    };
    const reading = (value: unknown, final: boolean) => {
      if (value == null) return null;
      if (typeof value !== "object" || Array.isArray(value)) return false;
      const ocr = object(value);
      const meta = metadata(ocr);
      if (!meta) return false;
      const number = ocr.documentNumber;
      const identified = matchesOcrNumber(number, input.documentNumber);
      if (number != null && number !== "" && !identified) return false;
      if (final && identified) finalDocumentRead = true;
      const hasName = [ocr.name, ocr.fullName, ocr.givenNames, ocr.surname].some(field => field != null);
      const parsed = readFinalApprovalName(ocr, input, data.name);
      if (final && hasName) {
        if (!parsed || (!providerReadingNameMatches(parsed, input.name, nameParts) && (!contactVariant || parsed.value !== contactVariant)) ||
            finalNames.some(previous => !finalApprovalNamesAgree(previous, parsed))) return false;
        finalNames.push(parsed);
      }
      // Earlier failed OCR cannot establish identity. Its nonempty document
      // number must still agree, and only bounded, normalized fields are bound.
      const fields = [ocr.name, ocr.fullName, ocr.givenNames, ocr.surname].map(field =>
        typeof field === "string" && field.length <= 120 ? canonicalName(field) : null);
      return [identified ? input.documentNumber : null, fields, meta];
    };
    const processMeta = metadata(data);
    const rootReadings = [reading(data.ocrData, true), reading(data.identificationCardData, true)];
    if (!processMeta || rootReadings.includes(false)) return null;
    const history = [];
    for (const [index, { attempt, at }] of attempts.entries()) {
      const meta = metadata(attempt);
      const final = index === attempts.length - 1;
      const ocr = [reading(attempt.ocrData, final), reading(attempt.identificationCardData, final)];
      if (!meta || ocr.includes(false)) return null;
      history.push([at, attempt.successful ?? null, attempt.similarity ?? null, ocr, meta]);
    }
    if (!finalDocumentRead || !finalNames.length || (mode === "guardian" && !hasKnownGuardianSignal) ||
        (mode === "changed-contact" && hasKnownGuardianSignal)) return null;
    return createHash("sha256").update(JSON.stringify([
      "finser.auco.provider-validated-face.v1", creator, input.reference, input.code, input.channel ?? "web",
      input.phone ?? null, input.documentNumber, canonicalName(input.name), contactAt, createdAt,
      data.hash, data.emailValidated || null, rootReadings, processMeta, history,
    ])).digest("hex");
  }

  // Read-only source for an authorized capture viewer. Provider URLs never
  // leave the backend and must be fetched only by the bounded image proxy.
  async function readFaceCaptures(input: FaceQuery) {
    const data = await readFace(input);
    if (!matches(data.status, /^(?:INPROGRESS|BLOCKED|APPROVED|VALIDATED|INVALIDATED|EXPIRED)$/) ||
        (data.attempts != null && (!Array.isArray(data.attempts) || data.attempts.length > 3))) return null;
    const raw = (Array.isArray(data.attempts) ? data.attempts.map(object) : []);
    raw.sort((left, right) => {
      const a = attemptTime(left.date), b = attemptTime(right.date);
      return Number.isFinite(a) && Number.isFinite(b) ? a - b : 0;
    });
    const attempts = raw.map((attempt, index) => {
      const at = attemptTime(attempt.date);
      const signals = providerSignals(attempt.signals) ?? [];
      const errors = providerErrors(attempt.errorMessages, false) ?? [];
      const images: { front?: string; back?: string; selfie?: string } = {};
      for (const [role, value] of [["front", attempt.identificationCardFront], ["back", attempt.identificationCardBack],
        ["selfie", attempt.photo]] as const) {
        if (typeof value === "string" && hasFaceImage(value)) images[role] = value;
      }
      return {
        number: index + 1, date: Number.isFinite(at) ? new Date(at).toISOString() : null,
        successful: typeof attempt.successful === "boolean" ? attempt.successful : null,
        similarity: typeof attempt.similarity === "number" && Number.isFinite(attempt.similarity) &&
          attempt.similarity >= 0 && attempt.similarity <= 100 ? attempt.similarity : null,
        errorCodes: [...new Set(errors.map(([, error]) => error))],
        signalCodes: [...new Set([...signals, ...errors.flatMap(([, , nested]) => nested)]
          .map(([code]) => code))], images,
      };
    });
    const providerFingerprint = createHash("sha256").update(JSON.stringify([
      "finser.auco.capture-manifest.v1", creator, input.reference, input.code, input.documentNumber,
      canonicalName(input.name), input.channel ?? "web", input.phone ?? null, data.status, data.hash ?? null,
      attempts.map(({ images, ...attempt }) => [attempt, Object.entries(images).map(([role, value]) => {
        const url = new URL(value);
        return [role, url.origin + url.pathname];
      })]),
    ])).digest("hex");
    return { status: data.status, providerFingerprint, attempts };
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

  // Some approved processes retain the document when AUCO asks the holder
  // to retry only the selfie. This path requires the original accepted
  // document, a final approval and a fresh successful selfie in the same
  // bound process; the history must contain exclusively facial capture errors.
  function accumulatedSelfieEvidence(data: Json, input: FaceQuery, contactAt: number, noticeAt: number,
    attempts: { attempt: Json; at: number }[]) {
    if (input.channel !== "whatsapp" || (data.finish !== true && data.finished !== true) ||
        attempts.length < 2) return null;
    const [first, ...recaptures] = attempts;
    const success = recaptures.at(-1)!;
    const createdAt = data.createdAt == null ? contactAt : attemptTime(data.createdAt);
    if (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 || createdAt > first.at ||
        typeof success.attempt.similarity !== "number" || !Number.isFinite(success.attempt.similarity) ||
        success.attempt.similarity <= 0 || success.attempt.similarity > 100) return null;

    if (recaptures.some(({ attempt }) => [attempt.identificationCardFront, attempt.identificationCardBack,
      attempt.identificationCardData, attempt.ocrData].some(value => value != null))) return null;
    const refs = [first.attempt.identificationCardFront, first.attempt.identificationCardBack,
      ...attempts.map(({ attempt }) => attempt.photo)];
    if (!refs.every(hasFaceImage)) return null;
    const paths = refs.map(value => { const url = new URL(String(value)); return url.origin + url.pathname; });
    if (new Set(paths).size !== paths.length) return null;

    const history: [number, string][] = [];
    for (const { attempt, at } of attempts.slice(0, -1)) {
      const errors = attempt.errorMessages;
      if (attempt.successful !== false || !Array.isArray(errors) || errors.length !== 1) return null;
      const error = object(errors[0]);
      if (error.key !== "FACE" || !quietFaceEvidence(error) || !noFaceIssues(error.errorMessages) ||
          (error.error !== "error_not_similarity" && captureError(error) !== "FACE")) return null;
      history.push([at, String(error.error)]);
    }

    const readings = [data.ocrData, first.attempt.identificationCardData];
    if (readings.some(value => value == null)) return null;
    const exact = canonicalName(input.name);
    const parsed = [...readings, data.identificationCardData, first.attempt.ocrData]
      .filter(value => value != null).map(value => {
        const reading = object(value);
        return independentFaceReading(reading, input, data.name) && readFinalApprovalName(reading, input, data.name);
      });
    const [primary, ...corroborating] = parsed;
    if (!primary || primary.value !== exact || corroborating.some(reading =>
      !reading || reading.value !== exact || !finalApprovalNamesAgree(primary, reading))) return null;

    return { digest: createHash("sha256").update(JSON.stringify([
      "finser.auco.accumulated-selfie-approval.v1", creator, input.reference, input.code, input.phone,
      input.documentNumber, exact, contactAt, noticeAt, createdAt, data.hash, parsed, history,
      success.at, success.attempt.similarity, paths,
    ])).digest("hex"), approvedAt: success.at };
  }

  function finalFaceEvidence(data: Json, input: FaceQuery, contactAt: number, noticeAt: number, nameParts?: AucoNameParts, requireCompleteCapture = false, confirmedContact = false) {
    const latest = Date.now() + 60_000;
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const quiet = quietFaceEvidence;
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
    if (!requireCompleteCapture && !confirmedContact) {
      const accumulated = accumulatedSelfieEvidence(data, input, contactAt, noticeAt, attempts);
      if (accumulated) return accumulated;
    }
    let captureRefs: string[] | undefined;
    // A contact reconciliation is a separate, authenticated action. AUCO can
    // request just a new front and selfie. The earlier reverse is bound to
    // the history, never substituted into the successful attempt as OCR.
    const prior = attempts.length === 2 ? attempts[0].attempt : null;
    const priorErrors = prior?.errorMessages;
    // An unchanged WhatsApp uses the usual bound GET. A changed WhatsApp
    // additionally requires the nominal reconciliation; mixed-risk restarts
    // always require all three images on the successful attempt.
    const unreadPrior = prior?.identificationCardData != null && object(prior.identificationCardData).documentNumber == null;
    const recapturedPair = (requireCompleteCapture ? confirmedContact : unreadPrior) && input.channel === "whatsapp" &&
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
    } else if (requireCompleteCapture || recapturedPair) {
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
            return quiet(error) && empty(error.errorMessages) && captureError(error) !== null;
          })) return null;
      history.push([at, errors.map(value => {
        const error = object(value);
        return [error.key, error.error];
      }).sort()]);
    }

    const finalReadings = [data.ocrData, success.attempt.identificationCardData];
    if (finalReadings.some(reading => reading == null)) return null;
    const [globalOcr, lastOcr] = finalReadings.map(object);
    const first = readFinalApprovalName(globalOcr, input, data.name);
    const last = readFinalApprovalName(lastOcr, input, data.name);
    if (!first || !last || !finalApprovalNamesAgree(first, last) ||
        !matchesFinalApprovalName(first, input.name, nameParts) || !matchesFinalApprovalName(last, input.name, nameParts) ||
        [globalOcr, lastOcr].some(ocr => !matchesOcrNumber(ocr.documentNumber, input.documentNumber))) return null;

    if (recapturedPair && (first.value !== canonicalName(input.name) || last.value !== canonicalName(input.name))) return null;
    const corroboratesFinal = (value: unknown) => {
      if (value == null) return true;
      const reading = object(value);
      const ocr = readFinalApprovalName(reading, input, data.name);
      return quiet(reading) && empty(reading.errorMessages) && !!ocr &&
        (reading.documentNumber == null || matchesOcrNumber(reading.documentNumber, input.documentNumber)) &&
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
        if (!quiet(reading) || !empty(reading.errorMessages) ||
            (!unreadFront && !matchesOcrNumber(reading.documentNumber, input.documentNumber))) return null;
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
    const quiet = quietFaceEvidence;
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
    if (!readGiven || !readSurnames || !matchesFinalApprovalName({
      given: readGiven.join(" "), surname: readSurnames.join(" "),
    }, input.name, nameParts)) return null;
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
    const quiet = quietFaceEvidence;
    if (data.status !== "VALIDATED" || (data.finish !== true && data.finished !== true) ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (!omittedReviewerNotice && (!matches(data.emailValidated, mail) || data.emailValidated.length > 254)) ||
        typeof data.hash !== "string" || !data.hash.trim() || !quiet(data) || !empty(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length < 1 || data.attempts.length > 3) return null;

    let completeReading = false;
    function reading(value: unknown) {
      if (value == null) return null;
      if (!record(value) || !quiet(value) || !empty(value.errorMessages) ||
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

  // Evidence for a specifically authorized administrative review of Guardian.
  // This never changes getFace: ordinary approval must continue to hold alerts.
  // The caller must have independently checked the authenticated inbox and
  // recorded a named administrator's confirmation of the associations present.
  async function inspectGuardianManualFace(input: FaceQuery, contactAt: number, noticeAt: number,
    blockedAlertKey: string, validatedAlertKey: string): Promise<string | null> {
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 ||
        !Number.isSafeInteger(noticeAt) || noticeAt < contactAt || noticeAt > Date.now() ||
        noticeAt >= contactAt + 86_400_000) return null;
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const faceHash = hash("veriface:" + input.code);
    if (blockedAlertKey !== hash("finser.auco.blocked-face-alert.v1:" + faceHash + ":1") ||
        validatedAlertKey !== hash("finser.auco.manual-face-alert.v1:" + faceHash)) return null;
    const data = await readFace(input);
    const reviewer = data.emailValidated;
    if (data.status !== "VALIDATED" || (data.finish !== true && data.finished !== true) ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (Object.hasOwn(data, "emailValidated") && (!matches(reviewer, mail) || reviewer.length > 254)) ||
        typeof data.hash !== "string" || !data.hash.trim() ||
        !quietFaceEvidence(data) || !noFaceIssues(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length !== 1) return null;

    const attempt = object(data.attempts[0]);
    const at = attemptTime(attempt.date);
    const createdAt = data.createdAt === undefined ? null : attemptTime(data.createdAt);
    if (!Number.isSafeInteger(at) || at < contactAt || at > noticeAt + 60_000 ||
        (createdAt !== null && (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 || at < createdAt)) ||
        attempt.successful !== true || !noFaceIssues(attempt.errorMessages) ||
        attempt.alert != null || !noFaceIssues(attempt.alerts) ||
        typeof attempt.similarity !== "number" || !Number.isFinite(attempt.similarity) ||
        attempt.similarity <= 0 || attempt.similarity > 100 ||
        !Array.isArray(attempt.signals) || attempt.signals.length < 1 || attempt.signals.length > 2) return null;
    const signals = attempt.signals.map(object);
    if (!signals.every(signal => signal.severity === "ALERT" &&
        (signal.code === "ALERT_FACE" || signal.code === "ALERT_PHONE") &&
        Object.keys(signal).every(key => key === "code" || key === "severity"))) return null;
    const codes = signals.map(signal => String(signal.code)).sort();
    if (new Set(codes).size !== codes.length) return null;

    const reading = (value: unknown) => {
      if (value == null) return null;
      const ocr = object(value);
      if (!independentFaceReading(ocr, input, data.name)) return false;
      return [ocr.documentNumber, ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
    };
    const rootOcr = reading(data.ocrData);
    const rootCard = reading(data.identificationCardData);
    const attemptOcr = reading(attempt.ocrData);
    const attemptCard = reading(attempt.identificationCardData);
    if (!rootOcr || !attemptCard || rootCard === false || attemptOcr === false) return null;
    const images = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo];
    if (!images.every(hasFaceImage)) return null;
    const paths = images.map(value => {
      const image = new URL(String(value));
      return image.origin + image.pathname;
    });
    if (new Set(paths).size !== paths.length) return null;

    // Bind the individual review to the exact identity evidence and alert
    // codes, not to temporary image URLs, and never expose raw OCR or images.
    return hash(JSON.stringify([
      "finser.auco.guardian-manual-face.v1", creator, input.reference, input.code, input.phone,
      input.documentNumber, canonicalName(input.name), data.hash, reviewer ?? null,
      contactAt, noticeAt, blockedAlertKey, validatedAlertKey, createdAt, at,
      rootOcr, rootCard, attemptOcr, attemptCard, paths, attempt.similarity, codes,
    ]));
  }

  async function confirmInvalidatedFace(input: FaceQuery, contactAt = 0) {
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt < 0) return false;
    const data = await readFace(input);
    // Unknown, mixed or technical reasons stay blocked for review. Never infer
    // a terminal biometric failure from the absence of a known capture code.
    if (data.status !== "INVALIDATED" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (data.code !== undefined && data.code !== input.code) ||
        (data.emailValidated != null && data.emailValidated !== "" && !matches(data.emailValidated, mail)) ||
        typeof data.hash !== "string" || !data.hash.trim() || !quietFaceEvidence(data) || !noFaceIssues(data.errorMessages) ||
        !data.ocrData || !independentFaceReading(object(data.ocrData), input, data.name) ||
        !Array.isArray(data.attempts) || data.attempts.length !== 3) return false;
    const attempts = data.attempts.map(object).sort((a,b) => attemptTime(a.date) - attemptTime(b.date));
    const expected = ["error_not_similarity", "error_not_similarity", "flow_error_not_similarity"];
    const latest = Date.now() + 60_000;
    const createdAt = data.createdAt == null ? contactAt : attemptTime(data.createdAt);
    if (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 ||
        [data,...attempts].some(item => [item.ocrData, item.identificationCardData].some(value =>
          value != null && !independentFaceReading(object(value), input, data.name)))) return false;
    return attempts.every((attempt, index) => {
      const at = attemptTime(attempt.date);
      const errors = attempt.errorMessages;
      if (attempt.successful !== false || !quietFaceEvidence(attempt) || !Number.isSafeInteger(at) ||
          at < Math.max(contactAt, createdAt) || at > latest || (index && at <= attemptTime(attempts[index-1].date)) ||
          !Array.isArray(errors) || errors.length !== 1) return false;
      const error = object(errors[0]);
      return quietFaceEvidence(error) && noFaceIssues(error.errorMessages) &&
        error.key === "FACE" && error.error === expected[index];
    });
  }

  async function inspectSurname(input: FaceQuery, automatic = false, allowGivenNameOcr = automatic): Promise<AucoSurnameReview | null> {
    if (input.channel !== "whatsapp") return null;
    const data = await readFace(input);
    const surname = (automatic && allowGivenNameOcr ? singleNameOcrCandidate(data, input) : null) ??
      surnameCandidate(data, input) ??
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

  // Inspect a pending invitation without opening any images. A recorded attempt is
  // never "unused". Only explicit, technical failures permit a reviewed replacement.
  function emptyInvitation(data: Json) {
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const expired = data.status === "EXPIRED";
    return (expired || data.status === "INPROGRESS") && Array.isArray(data.attempts) && data.attempts.length === 0 &&
      (data.emailValidated == null || data.emailValidated === "") && data.alert == null &&
      empty(data.alerts) && empty(data.signals) && empty(data.errorMessages) &&
      data.ocrData == null && data.identificationCardData == null && data.photo == null &&
      data.identificationCardFront == null && data.identificationCardBack == null &&
      (expired || data.hash == null) && (data.finish === undefined || data.finish === expired) &&
      (data.finished === undefined || data.finished === expired);
  }

  async function inspectFaceInvitation(input: FaceQuery, contactAt: number) {
    const unknown = { kind: "UNKNOWN" } as const;
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 || contactAt > Date.now()) return unknown;
    const data = await readFace(input);
    if (data.status === "INVALIDATED") return { kind: "INVALIDATED" } as const;
    if (data.status === "APPROVED" || data.status === "VALIDATED") return { kind: "COMPLETED" } as const;
    if (data.status === "BLOCKED") return { kind: "BLOCKED" } as const;
    if (data.status !== "INPROGRESS" && data.status !== "EXPIRED") return unknown;
    const empty = (value: unknown) => value == null || (Array.isArray(value) && value.length === 0);
    const quiet = (value: Json) => value.alert == null && empty(value.alerts) && empty(value.signals);
    const createdAt = data.createdAt == null ? null : attemptTime(data.createdAt);
    const latest = Math.min(contactAt + 86_400_000, Date.now() + 60_000);
    if ((createdAt !== null && (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 || createdAt > latest)) ||
        !quiet(data) || !empty(data.errorMessages) || !Array.isArray(data.attempts)) return unknown;
    const proof = (kind: "UNUSED" | "EXPIRED" | "TECHNICAL", history: unknown[]) => ({
      kind,
      digest: createHash("sha256").update(JSON.stringify([
        "finser.auco.face-invitation.v1", creator, input.reference, input.code, input.phone, input.documentNumber,
        canonicalName(input.name), contactAt, createdAt, data.status, kind, history,
      ])).digest("hex"),
    });
    if (emptyInvitation(data)) return proof(data.status === "EXPIRED" ? "EXPIRED" : "UNUSED", []);
    if (data.status !== "INPROGRESS" || data.hash != null || (data.emailValidated != null && data.emailValidated !== "") ||
        (data.finish !== undefined && data.finish !== false) || (data.finished !== undefined && data.finished !== false) ||
        data.attempts.length < 1 || data.attempts.length > 3) return unknown;
    const reading = (value: unknown) => {
      if (value == null) return null;
      const ocr = object(value);
      if (!quiet(ocr) || !empty(ocr.errorMessages) || !matchesOcrNumber(ocr.documentNumber, input.documentNumber) ||
          !matchesOcrName(ocr, input.name, input.documentNumber, data.name)) return false;
      return [ocr.documentNumber, ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
    };
    const rootOcr = reading(data.ocrData), rootCard = reading(data.identificationCardData);
    if (rootOcr === false || rootCard === false) return { kind: "MISMATCH" } as const;
    const history: unknown[] = [rootOcr, rootCard];
    let previousAt = contactAt - 1;
    const attempts = data.attempts.map(object).sort((a,b) => attemptTime(a.date) - attemptTime(b.date));
    for (const attempt of attempts) {
      const errors = attempt.errorMessages, at = attemptTime(attempt.date);
      if (!quiet(attempt)) return unknown;
      const ocr = reading(attempt.ocrData), card = reading(attempt.identificationCardData);
      if (ocr === false || card === false) return { kind: "MISMATCH" } as const;
      if (attempt.successful !== false || empty(errors)) return { kind: "IN_PROGRESS" } as const;
      if (!Number.isSafeInteger(at) || at <= previousAt || at > latest || (createdAt !== null && at < createdAt) ||
          !Array.isArray(errors) || !errors.every(value => {
            const error = object(value);
            return quiet(error) && (captureError(error) !== null || (error.key === "FACE" && error.error === "error_face_not_found"));
          })) return unknown;
      const paths = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo];
      if (paths.some(value => value != null && !hasFaceImage(value))) return unknown;
      history.push([at, errors.map(value => [value.key, value.error]), ocr, card, paths.map(value => {
        if (value == null) return null;
        const url = new URL(String(value));
        return url.origin + url.pathname;
      })]);
      previousAt = at;
    }
    return proof("TECHNICAL", history);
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
      return source !== "REVIEW" && source !== "CAPTURE_BLOCK" && source !== "CAPTURE_HISTORY" &&
        (source !== "BLOCKED" || data.status === "EXPIRED") && emptyInvitation(data);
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
      if ((requireFinalBlock || source === "CAPTURE_BLOCK" || source === "CAPTURE_HISTORY") && (!quiet(attempt) ||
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
      return eligibleStatus && quiet(data) &&
        (data.ocrData == null || (quiet(object(data.ocrData)) && matchesFullReading(data.ocrData))) &&
        (data.identificationCardData == null ||
          (quiet(object(data.identificationCardData)) && matchesFullReading(data.identificationCardData))) &&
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
  async function inspectManualMismatchRestart(input: FaceQuery, contactAt: number, attributed = false): Promise<string | null> {
    const latest = Math.min(Date.now() + 60_000, contactAt + 86_400_000);
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 || contactAt > Date.now()) return null;
    const data = await readFace(input);
    const empty = (value: unknown) => value == null || (Array.isArray(value) && !value.length);
    const quiet = quietFaceEvidence;
    // An unattributed result can only prove why a capture was archived.
    // A new administrative approval requires AUCO to identify its reviewer.
    const reviewer = attributed && matches(data.emailValidated, mail) && data.emailValidated.length <= 254
      ? data.emailValidated : undefined;
    if (data.status !== "VALIDATED" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (attributed ? !reviewer : (data.emailValidated != null && data.emailValidated !== "")) || typeof data.hash !== "string" ||
        !data.hash.trim() || !quiet(data) || !empty(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length !== 3) return null;

    const reading = (value: unknown) => {
      if (value == null) return null;
      const ocr = object(value);
      if (!independentFaceReading(ocr, input, data.name)) return false;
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
      ...(reviewer ? ["finser.auco.manual-mismatch-attributed.v2", reviewer] : ["finser.auco.manual-mismatch-restart.v1"]),
      creator, input.reference, input.code, input.phone,
      input.documentNumber, canonicalName(input.name), data.hash, contactAt, createdAt, rootOcr, rootCard, attempts,
    ])).digest("hex");
  }

  // The API does not establish that captures from distinct attempts were
  // accepted together. This proof is only for a nominal Central portal review
  // that explicitly confirms the accepted front, back and selfie of this code.
  async function inspectGuardianPortalFace(input: FaceQuery, contactAt: number, noticeAt: number,
    blockedAlertKey: string, validatedAlertKey: string): Promise<string | null> {
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 ||
        !Number.isSafeInteger(noticeAt) || noticeAt < contactAt || noticeAt > Date.now() ||
        noticeAt >= contactAt + 86_400_000) return null;
    const hash = (value: string) => createHash("sha256").update(value).digest("hex");
    const faceHash = hash("veriface:" + input.code);
    if (blockedAlertKey !== hash("finser.auco.blocked-face-alert.v1:" + faceHash + ":1") ||
        validatedAlertKey !== hash("finser.auco.manual-face-alert.v1:" + faceHash)) return null;
    const data = await readFace(input);
    const reviewer = data.emailValidated;
    if (data.status !== "VALIDATED" || (data.finish !== true && data.finished !== true) ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (Object.hasOwn(data, "emailValidated") && (!matches(reviewer, mail) || reviewer.length > 254)) ||
        typeof data.hash !== "string" || !data.hash.trim() ||
        !quietFaceEvidence(data) || !noFaceIssues(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length < 1 || data.attempts.length > 3) return null;

    const registered = new Set(canonicalName(input.name).split(" ").filter(token =>
      Array.from(token).length > 1 && !nameParticles.has(token)));
    const reading = (value: unknown, exact: boolean) => {
      if (value == null) return null;
      if (typeof value !== "object" || Array.isArray(value)) return false;
      const ocr = object(value);
      if (!quietFaceEvidence(ocr) || !noFaceIssues(ocr.errorMessages)) return false;
      const fields = [ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
      if (exact) {
        if (!independentFaceReading(ocr, input, data.name)) return false;
      } else {
        // A technical capture failure can have incomplete or imperfect OCR.
        // Contradictory identification or insufficient name overlap is never
        // accepted as evidence from an earlier capture.
        if (ocr.documentNumber != null && !matchesOcrNumber(ocr.documentNumber, input.documentNumber)) return false;
        const names = fields.filter(field => field != null);
        if (names.some(field => typeof field !== "string" || !field.trim())) return false;
        const matched = new Set(names.flatMap(field => canonicalName(String(field)).split(" "))
          .filter(token => registered.has(token)));
        if (names.length > 0 && matched.size < 2) return false;
      }
      return [ocr.documentNumber, ...fields];
    };
    const rootOcr = reading(data.ocrData, true);
    const rootCard = reading(data.identificationCardData, true);
    if (!rootOcr || rootCard === false) return null;
    const createdAt = data.createdAt === undefined ? null : attemptTime(data.createdAt);
    if (createdAt !== null && (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000)) return null;

    const roles = ["ID_FRONT", "ID_BACK", "FACE"] as const;
    const pathsSeen = new Set<string>();
    const accepted = new Map<string, string>();
    const attempts = [];
    const ordered = data.attempts.map(object).sort((left, right) => attemptTime(left.date) - attemptTime(right.date));
    const signalCodes = (value: unknown) => Array.isArray(value)
      ? value.map(signal => [object(signal).code, object(signal).severity]).sort() : [];
    let previousAt = contactAt - 1;
    for (const [index, attempt] of ordered.entries()) {
      const last = index === ordered.length - 1;
      const at = attemptTime(attempt.date);
      if (!Number.isSafeInteger(at) || at <= previousAt || at > noticeAt + 60_000 ||
          (createdAt !== null && at < createdAt) || attempt.successful !== last ||
          attempt.alert != null || !noFaceIssues(attempt.alerts)) return null;
      previousAt = at;
      const score = attempt.similarity;
      if (score != null && (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 100)) return null;
      const failedRoles = new Set<string>();
      const errors: unknown[] = [];
      if (last) {
        if (!noFaceIssues(attempt.errorMessages) || !Array.isArray(attempt.signals) ||
            attempt.signals.length < 1 || attempt.signals.length > 3) return null;
        const signals = attempt.signals.map(object);
        if (!signals.every(signal => signal.severity === "ALERT" &&
            ["ALERT_DEVICE", "ALERT_FACE", "ALERT_PHONE"].includes(String(signal.code)) &&
            typeof signal.code === "string" &&
            Object.keys(signal).every(key => key === "code" || key === "severity")) ||
            new Set(signals.map(signal => signal.code)).size !== signals.length) return null;
      } else {
        if (!quietFaceEvidence(attempt) || !Array.isArray(attempt.errorMessages) || !attempt.errorMessages.length) return null;
        for (const item of attempt.errorMessages) {
          const error = object(item);
          const role = captureError(error);
          if (!role || !quietFaceEvidence(error) || !noFaceIssues(error.errorMessages)) return null;
          failedRoles.add(String(role));
          accepted.delete(String(role));
          errors.push([error.key, error.error, signalCodes(error.signals)]);
        }
      }
      const ocr = reading(attempt.ocrData, last);
      const card = reading(attempt.identificationCardData, last);
      if (ocr === false || card === false || (last && !card)) return null;
      const images = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo];
      if (images.some(value => value != null && !hasFaceImage(value))) return null;
      const paths = images.map(value => {
        if (value == null) return null;
        const url = new URL(String(value));
        return url.origin + url.pathname;
      });
      if (last && paths.every(path => path === null)) return null;
      for (const [roleIndex, path] of paths.entries()) {
        if (path === null) continue;
        if (pathsSeen.has(path)) return null;
        pathsSeen.add(path);
        const role = roles[roleIndex];
        if (failedRoles.has(role)) continue;
        if (role === "FACE" && (typeof score !== "number" || score <= 0)) return null;
        accepted.set(role, path);
      }
      attempts.push([at, last, score ?? null, ocr, card, paths, errors, signalCodes(attempt.signals)]);
    }
    if (!roles.every(role => accepted.has(role))) return null;
    // Preserve all capture evidence and the last error-free candidate of each
    // role. This identifies the review result but does not attest acceptance.
    return hash(JSON.stringify([
      "finser.auco.guardian-portal-face.v1", creator, input.reference, input.code, input.phone,
      input.documentNumber, canonicalName(input.name), data.hash, reviewer ?? null,
      contactAt, noticeAt, blockedAlertKey, validatedAlertKey, createdAt,
      rootOcr, rootCard, signalCodes(data.signals), attempts, roles.map(role => accepted.get(role)),
    ]));
  }

  // This proof identifies the exact portal result for a new, nominal Central
  // review. It does not identify an AUCO reviewer or approve the identity.
  async function inspectCentralPortalValidatedMismatch(input: FaceQuery, contactAt: number): Promise<string | null> {
    const proof = await inspectManualMismatchRestart(input, contactAt, false);
    if (!proof || !/^[a-f0-9]{64}$/.test(proof)) return null;
    return createHash("sha256").update(JSON.stringify([
      "finser.auco.central-portal-validated-mismatch.v1", proof,
    ])).digest("hex");
  }

  // This exact mixed failure sequence may be archived by a named reviewer to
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

  // A final INVALIDATED result following a technical BLOCKED notice is not a
  // definitive biometric mismatch when every comparison used an invalid front
  // and back capture. This proof permits only a fresh nominally authorized
  // validation of the same identity and contact, never an approval or folio.
  async function inspectInvalidatedMixedCaptureRestart(input: FaceQuery, contactAt: number, noticeAt: number, blockAt: number): Promise<string | null> {
    const now = Date.now();
    if (input.channel !== "whatsapp" || !Number.isSafeInteger(contactAt) || contactAt <= 0 ||
        !Number.isSafeInteger(blockAt) || !Number.isSafeInteger(noticeAt) || blockAt < contactAt ||
        noticeAt <= blockAt || noticeAt > now || noticeAt >= contactAt + 86_400_000) return null;
    const data = await readFace(input);
    const quiet = (value: Json) => value.alert == null && noFaceIssues(value.alerts) && noFaceIssues(value.signals);
    if (data.status !== "INVALIDATED" || (data.finish ?? data.finished) !== true ||
        (data.finish !== undefined && data.finish !== true) || (data.finished !== undefined && data.finished !== true) ||
        (data.emailValidated != null && data.emailValidated !== "") || !quiet(data) || !noFaceIssues(data.errorMessages) ||
        !Array.isArray(data.attempts) || data.attempts.length !== 3 || typeof data.hash !== "string" || !data.hash.trim()) return null;
    const reading = (value: unknown) => {
      if (value == null) return null;
      if (typeof value !== "object" || Array.isArray(value)) return false;
      const ocr = object(value);
      if (!quiet(ocr) || !noFaceIssues(ocr.errorMessages) || !matchesOcrNumber(ocr.documentNumber, input.documentNumber) ||
          ![ocr.givenNames, ocr.surname, ocr.name, ocr.fullName].every(field => typeof field === "string" && !!field.trim()) ||
          !matchesOcrName(ocr, input.name, input.documentNumber, data.name)) return false;
      return [ocr.documentNumber, ocr.givenNames, ocr.surname, ocr.name, ocr.fullName];
    };
    const rootOcr = reading(data.ocrData), rootCard = reading(data.identificationCardData);
    if (!rootOcr || rootCard === false) return null;
    const createdAt = attemptTime(data.createdAt);
    if (!Number.isSafeInteger(createdAt) || createdAt < contactAt - 60_000 || createdAt > blockAt) return null;
    const latest = Math.min(blockAt + 60_000, noticeAt, contactAt + 86_400_000);
    const requiredErrors = ["FACE:error_not_similarity", "ID_BACK:error_identification_not_document", "ID_FRONT:error_identification_not_document"];
    const ordered = data.attempts.map(object).sort((a,b) => attemptTime(a.date) - attemptTime(b.date));
    const history = [];
    let previousAt = contactAt - 1;
    for (const attempt of ordered) {
      const at = attemptTime(attempt.date), errors = attempt.errorMessages, similarity = attempt.similarity;
      if (!Number.isSafeInteger(at) || at <= previousAt || at > latest || at < createdAt || attempt.successful !== false ||
          !quiet(attempt) || !Array.isArray(errors) || errors.length !== requiredErrors.length ||
          typeof similarity !== "number" || !Number.isFinite(similarity) || similarity < 0 || similarity > 100) return null;
      const actualErrors = errors.map(value => {
        const error = object(value);
        return quiet(error) && noFaceIssues(error.errorMessages) && typeof error.key === "string" && typeof error.error === "string"
          ? `${error.key}:${error.error}` : "";
      }).sort();
      if (!requiredErrors.every((error, index) => actualErrors[index] === error)) return null;
      const ocr = reading(attempt.ocrData), card = reading(attempt.identificationCardData);
      const photos = [attempt.identificationCardFront, attempt.identificationCardBack, attempt.photo];
      if (ocr === false || !card || !photos.every(hasFaceImage)) return null;
      const paths = photos.map(value => { const url = new URL(String(value)); return url.origin + url.pathname; });
      if (new Set(paths).size !== 3) return null;
      history.push([at, actualErrors, similarity, ocr, card, paths]);
      previousAt = at;
    }
    return createHash("sha256").update(JSON.stringify(["finser.auco.invalidated-mixed-capture-restart.v1", creator,
      input.reference, input.code, input.phone, input.documentNumber, canonicalName(input.name), contactAt, blockAt, noticeAt,
      createdAt, data.hash, rootOcr, rootCard, history])).digest("hex");
  }

  async function getFace(input: FaceQuery & { surnameReviewDigest?: string; selfieRetry?: boolean; givenNameOcr?: boolean; singleNameOcr?: boolean;
    partialNameParts?: AucoNameParts; directCheck?: { contactAt: number; observedAt?: number; nameParts?: AucoNameParts } }) {
    const { documentNumber, name, surnameReviewDigest, givenNameOcr, selfieRetry } = input;
    const data = await readFace(input);
    if ((givenNameOcr || input.singleNameOcr) && (selfieRetry || surnameReviewDigest === undefined ||
        (givenNameOcr && input.singleNameOcr))) return { status: "REVIEW" } as const;
    if (input.directCheck && data.status === "APPROVED") {
      const { contactAt, observedAt = Date.now(), nameParts } = input.directCheck;
      // A GET must attest finalization itself. Bind the actual observation time
      // separately from a webhook and never assemble photos from failed attempts.
      if (input.channel !== "whatsapp" || surnameReviewDigest !== undefined ||
          !Number.isSafeInteger(contactAt) || !Number.isSafeInteger(observedAt) || contactAt <= 0 ||
          observedAt < contactAt || observedAt > Date.now() + 60_000 || observedAt >= contactAt + 86_400_000 ||
          (data.finish !== true && data.finished !== true)) return { status: "REVIEW" } as const;
      const proof = finalFaceEvidence(data, input, contactAt, observedAt, nameParts, true);
      if (!proof) return { status: "REVIEW" } as const;
      const digest = createHash("sha256").update("finser.auco.direct-face.v1:" + proof.digest).digest("hex");
      return { status: "APPROVED", approvedAt: proof.approvedAt, directFace: { digest, observedAt } } as const;
    }
    if (surnameReviewDigest !== undefined) {
      // Only the backend may supply the analyst decision from the sealed receipt.
      // If evidence has changed, never fall through to automatic acceptance.
      const candidate = input.singleNameOcr ? singleNameOcrCandidate(data, input) : selfieRetry ? approvedSelfieRetry(data, input) :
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
      const unused = emptyInvitation(data);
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
      ...(emailSignature ? {
        subject: "Firma de tu folio de FINSER PAY",
        message: "Revisa y firma el folio de tu solicitud de crédito en FINSER PAY. No compartas tu código de verificación.",
      } : {}),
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
    if (requireWhatsappPhone && !unassigned &&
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
    if (whatsapp || input.forReactivation || input.signatureChannel==="email") {
      const emailSignature=input.signatureChannel==="email";
      if (!whatsapp || (emailSignature && input.forReactivation) || !quietReactivationEvidence(data) ||
          (Array.isArray(data.signProfile) && data.signProfile.length && !quietReactivationEvidence(only(data.signProfile))) ||
          (nested && (!quietReactivationEvidence(nested) || (nested.status != null && nested.status!==status) ||
            (Array.isArray(nested.signProfile) && nested.signProfile.length && !quietReactivationEvidence(only(nested.signProfile))))) ||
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
    // Some email responses omit the secondary phone. A contradiction was
    // rejected by checkSigner. Require the same phone in the audit trail if
    // neither bound profile attests to it. This alone cannot approve a PDF.
    if (input.signatureChannel==="email" && signer.id && only(data.signProfile).phone==null &&
        (nested?.signProfile===undefined || only(nested.signProfile).phone==null)) {
      result.requireRoadmapPhone=true;
    }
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

  // Nothing about a terminal document alone identifies an accidental rejection.
  // Check the original contract, author and complete recipient history as well.
  async function inspectDocumentReactivation(input: DocumentQuery, identityAt: number) {
    if (input.channel !== "whatsapp" || input.signatureChannel || !Number.isSafeInteger(identityAt) || identityAt <= 0) return null;
    const { data, nested, signer } = await readBoundDocument(input, true);
    const status = data.status;
    if ((status !== "REJECTED" && status !== "EXPIRED") ||
        (status === "REJECTED" ? signer.status !== "REJECT" : !["NOTIFICATION","PENDING"].includes(String(signer.status))) ||
        (nested?.status != null && nested.status !== status)) return null;
    const profile = only(data.signProfile);
    const unsigned = (record: Json) => quietReactivationEvidence(record) &&
      (record.signFinish == null || record.signFinish === false) && record.signedAt == null && record.certificateUrl == null;
    if (!unsigned(data) || !unsigned(profile) || profile.camera !== true || profile.otpCode !== true ||
        object(profile.options).whatsapp !== true || object(profile.options).otpCode !== "phone" ||
        (nested && (!unsigned(nested) || (nested.signProfile != null && !unsigned(only(nested.signProfile)))))) return null;
    const trail = await readDocumentRoadmap(input.code);
    const participant = trail.signer;
    if (object(trail.data.author).email !== creator || !unsigned(trail.data) ||
        (trail.data.status != null && trail.data.status !== status) || !unsigned(participant) ||
        participant.id !== signer.id || !signerRole(participant.role) || !matchesPhone(participant.phone, input.phone) ||
        (participant.email != null && !matchesSignerEmail(participant.email, input.email, true)) ||
        (participant.name != null && !matchesName(participant.name, input.name)) ||
        (participant.status != null && participant.status !== signer.status) ||
        (status === "REJECTED" ? ![2,3].includes(trail.events.length) : trail.events.length !== 1)) return null;
    const times = trail.events.map(event => attemptTime(event.timestamp));
    if (trail.events.some((event,i) => !unsigned(event) ||
        event.action !== (i ? "PARTICIPANT_REJECT" : "NOTIFICATION_SIGN") || event.platform !== "WHATSAPP" ||
        event.participant !== signer.id || !matchesPhone(event.by, input.phone) || !Number.isSafeInteger(times[i]) ||
        times[i] <= (i ? times[i-1] : identityAt) || times[i] > Date.now()+60_000)) return null;
    return { status, signerId: signer.id, notifiedAt: times[0], rejections: times.slice(1) } as const;
  }

  // PUT already notifies the signer. Do not follow it with a reminder or retry.
  async function reactivateDocument(input: DocumentQuery) {
    requireDocument(input.code, input.signerId);
    if (!isWhatsApp(input.channel,input.phone) || input.signatureChannel) throw Error("AUCO_INPUT");
    const result = await request("/document/reactivate", {code:input.code,email:creator});
    if (result.notifications !== 1 || !Array.isArray(result.users) || result.users.length !== 1 ||
        !matchesName(result.users[0],input.name) || !quietReactivationEvidence(result) ||
        (result.code !== undefined && result.code !== input.code)) throw Error("AUCO_UNCONFIRMED");
  }

  // Reduce a verified, chronological history to its milestones. Check every
  // actor and every alert before folding redundant reads and reminders.
  function emailTimeline(events:Json[], signerId:string, email:string, identityAt:number, priorPhone?:string) {
    const latest=Date.now()+60_000;
    let last=identityAt, previous:unknown;
    let notifiedAt=0, whatsappReadAt=0, updatedAt=0, signerUpdatedAt=0, readAt=0, signedAt=0;
    let remindedAt:number|null=null, finished=false;
    for (const event of events) {
      const action=event.action==="READ_PARTICIPANT" ? "PARTICIPANT_READ" : event.action;
      const timestamp=attemptTime(event.timestamp);
      const viaPhone=priorPhone!==undefined && !updatedAt && action!=="UPDATE_SIGN";
      const redundant=(action==="PARTICIPANT_READ" || action==="REMINDER_SIGN") && previous===action;
      if (finished || !quietReactivationEvidence(event) || event.participant!==signerId ||
          (viaPhone ? event.platform!=="WHATSAPP" || !matchesPhone(event.by,priorPhone) :
            event.platform!=="EMAIL" || !matchesSignerEmail(event.by,email,true)) ||
          !Number.isSafeInteger(timestamp) || timestamp>latest || timestamp<last ||
          (timestamp===last && !redundant)) return null;
      last=timestamp;
      previous=action;
      if (!notifiedAt) {
        if (action!=="NOTIFICATION_SIGN") return null;
        notifiedAt=timestamp;
      } else if (viaPhone) {
        if (action==="PARTICIPANT_READ") whatsappReadAt ||= timestamp;
        else if (action==="REMINDER_SIGN") remindedAt ??= timestamp;
        else return null;
      } else if (priorPhone && !updatedAt) {
        if (action!=="UPDATE_SIGN" || !whatsappReadAt) return null;
        updatedAt=timestamp;
      } else if (priorPhone && !signerUpdatedAt) {
        if (action!=="UPDATE_SIGNER") return null;
        signerUpdatedAt=timestamp;
      } else if (signedAt) {
        if (action!=="NOTIFICATION_FINISH") return null;
        finished=true;
      } else if (action==="PARTICIPANT_READ") readAt ||= timestamp;
      else if (action==="PARTICIPANT_SIGN" && readAt) signedAt=timestamp;
      else if (action!=="REMINDER_SIGN") return null;
    }
    return {notifiedAt,whatsappReadAt,remindedAt,updatedAt,signerUpdatedAt,readAt,signedAt};
  }

  // A completed document originally issued for WhatsApp may have been changed
  // to email in AUCO. This read alone never changes the local decision.
  async function inspectHistoricalEmailSignature(input:DocumentQuery,identityAt:number):
      Promise<(HistoricalEmailSignatureProof & {url:string})|null> {
    if (!isWhatsApp(input.channel,input.phone) || !Number.isSafeInteger(identityAt) || identityAt<=0 ||
        !matches(input.email,mail) || placeholder.test(input.email)) return null;
    requireDocument(input.code,input.signerId);
    const {data,nested,signer}=await readBoundDocument(input,false,true);
    if (data.status!=="FINISH" || signer.status!=="FINISH" || !quietReactivationEvidence(data) ||
        !quietReactivationEvidence(only(data.signProfile)) ||
        (nested && (!quietReactivationEvidence(nested) || (nested.status!=null && nested.status!=="FINISH") ||
          (nested.signProfile!==undefined && !quietReactivationEvidence(only(nested.signProfile))))) ||
        (data.hash!=null && !matches(data.hash,/^[a-zA-Z0-9_+/=-]{1,256}$/))) return null;
    const url=evidenceUrl(data.url);
    if (!url) return null;
    const roadmap=await readDocumentRoadmap(input.code);
    if (roadmap.signer.id!==input.signerId || !signerRole(roadmap.signer.role) ||
        !matchesPhone(roadmap.signer.phone,input.phone) ||
        (roadmap.signer.email!==undefined && !matchesSignerEmail(roadmap.signer.email,input.email,true)) ||
        (roadmap.signer.status!=null && roadmap.signer.status!=="FINISH") ||
        (roadmap.data.status!=null && roadmap.data.status!=="FINISH") ||
        !quietReactivationEvidence(roadmap.data) || !quietReactivationEvidence(roadmap.signer)) return null;
    const timeline=emailTimeline(roadmap.events,input.signerId,input.email,identityAt,input.phone);
    if (!timeline?.signedAt || !timeline.signerUpdatedAt) return null;
    // Keep the canonical v1 proof for existing seven-event receipts.
    const times=[timeline.notifiedAt,timeline.whatsappReadAt,timeline.remindedAt,timeline.updatedAt,
      timeline.signerUpdatedAt,timeline.readAt,timeline.signedAt];
    const digest=createHash("sha256").update(JSON.stringify(["finser.auco.historical-email.v1",input.reference,
      input.code,input.signerId,input.documentNumber,input.name,input.email,input.phone,input.originalSha256,identityAt,times])).digest("hex");
    return {digest,...timeline,url};
  }

  async function getRoadmap({ code, signerId, channel, phone, identityAt,signatureChannel,email,requireRoadmapPhone,reactivation }:
      DocumentRef & WithPhone & {identityAt?:number;signatureChannel?:"email";email?:string;requireRoadmapPhone?:true;
        reactivation?:"REJECTED"|"EXPIRED"}) {
    requireDocument(code, signerId);
    const whatsapp = isWhatsApp(channel, phone);
    if (signatureChannel!==undefined && (signatureChannel!=="email" || !whatsapp || !matches(email,mail) ||
        placeholder.test(email) || !identityAt || identityAt<0 || !Number.isSafeInteger(identityAt))) throw Error("AUCO_INPUT");
    const { data, signer, events } = await readDocumentRoadmap(code);
    if (whatsapp && (!quietReactivationEvidence(data) || !quietReactivationEvidence(signer) ||
        events.some(event=>!quietReactivationEvidence(event)))) return {signed:false,review:true};
    if (signer.id === undefined && !events.length && signerRole(signer.role)) return { signed: false, review: false };
    if (signer.id !== signerId || !signerRole(signer.role)) throw Error("AUCO_MISMATCH");
    if (signatureChannel==="email" && email && identityAt) {
      const timeline=emailTimeline(events,signerId,email,identityAt);
      const signed=!!timeline?.signedAt;
      const statuses=signed?["FINISH"]:["CREATED","PENDING","NOTIFICATION"];
      if (!timeline || ((requireRoadmapPhone || signer.phone!=null) && (!phone || !matchesPhone(signer.phone,phone))) ||
          (signer.email!==undefined && !matchesSignerEmail(signer.email,email,true)) ||
          (data.status!=null && data.status!==(signed?"FINISH":"CREATED")) ||
          (signer.status!=null && !statuses.includes(String(signer.status)))) {
        return {signed:false,review:true};
      }
      const {notifiedAt,readAt,signedAt}=timeline;
      return signed ? {signed:true,review:false,emailSignature:{notifiedAt,readAt,signedAt}} :
        {signed:false,review:false};
    }
    const signatures = events.filter(e => e.action === "PARTICIPANT_SIGN");
    // A rejection alone is final for this check. A later, affirmative signature
    // must follow a fresh read by this same signer on this exact document.
    if (events.some(e => e.action === "PARTICIPANT_REJECT" || e.action === "REACTIVATION_SIGN")) {
      if (events.some(e => e.action === "REACTIVATION_SIGN")) {
        const reactivated=events.findIndex(e=>e.action==="REACTIVATION_SIGN");
        const notified=reactivated+1, read=reactivated+2, signed=reactivated+3;
        const expired = reactivated===1;
        const sequence = ["NOTIFICATION_SIGN", ...Array(expired?0:reactivated===3?2:1).fill("PARTICIPANT_REJECT"),
          "REACTIVATION_SIGN", events[notified]?.action==="REMINDER_SIGN"?"REMINDER_SIGN":"NOTIFICATION_SIGN",
          "PARTICIPANT_READ","PARTICIPANT_SIGN"];
        const times = events.map(e => attemptTime(e.timestamp));
        const creatorEvent = (event: Json) =>
          event.platform === "ARCHIVE" && event.participant === "ARCHIVE" && event.by === creator;
        if (!identityAt || !Number.isSafeInteger(identityAt) || identityAt <= 0 || !whatsapp || !phone ||
            !matchesPhone(signer.phone, phone) || (signer.status != null && signer.status !== "FINISH") ||
            (data.status != null && data.status !== "FINISH") ||
            !quietReactivationEvidence(data) || !quietReactivationEvidence(signer) || ![1,2,3].includes(reactivated) ||
            (expired && reactivation!=="EXPIRED") || (reactivation && object(data.author).email !== creator) ||
            events.length !== sequence.length || events.some((e,i) =>
              e.action !== sequence[i] || !quietReactivationEvidence(e) ||
              (i === reactivated ? !creatorEvent(e) :
                e.platform !== "WHATSAPP" || e.participant !== signerId || !matchesPhone(e.by, phone)) ||
              !Number.isSafeInteger(times[i]) || times[i] <= (i ? times[i-1] : identityAt) ||
              times[i] > Date.now()+60_000)) return {signed:false,review:true};
        if (expired) return {signed:true,review:false,afterExpiry:true,reactivatedAt:times[1],
          notifiedAt:times[notified],readAt:times[read],signedAt:times[signed]};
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
    let providerSignedAt:number|undefined;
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
      if (signatures.length) {
        if ((data.status!=null && data.status!=="FINISH") || (signer.status!=null && signer.status!=="FINISH")) {
          return { signed:false, review:true };
        }
        // Older trails may omit timestamps. Never substitute verification
        // time for a missing provider time, or accept contradictory dates.
        let previous=identityAt ?? 0;
        const latest=Date.now()+60_000;
        for (const event of events) {
          if (event.timestamp==null) continue;
          const at=attemptTime(event.timestamp);
          if (!Number.isSafeInteger(at) || at>latest || at<previous || (identityAt && at<=identityAt)) {
            return { signed:false, review:true };
          }
          previous=at;
          if (event.action==="PARTICIPANT_SIGN") providerSignedAt=at;
        }
      }
      canRemind = signatures.length === 0 && (notification >= 0 || failed >= 0) &&
        (data.status == null || data.status === "CREATED") &&
        (signer.status == null || signer.status === "PENDING" || signer.status === "NOTIFICATION") &&
        !events.some(e => e.action === "NOTIFICATION_FINISH");
    }
    const review = signatures.length > 1 || events.some(e => e.participant !== signerId ||
      typeof e.action !== "string" || !allowed.includes(e.action));
    return { signed: !review && signatures.length === 1, review,
      ...(!review && providerSignedAt ? {signedAt:providerSignedAt} : {}),
      ...(!review && canRemind ? { canRemind: true } : {}) };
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
    if (reads) throw Error("AUCO_PREVIEW_READ_ONLY");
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

  return { createFace, getFace, confirmInvalidatedFace, inspectSurname, inspectFaceRestart, inspectFaceInvitation, inspectIncompleteApprovedFace, inspectManualFace, inspectGuardianManualFace, inspectGuardianPortalFace,
    inspectPortalApprovedFace, inspectFinalFaceApproval, inspectApprovedContactMismatch, inspectExpiredFaceRestart, inspectManualMismatchRestart, inspectCentralPortalValidatedMismatch, inspectMixedCaptureRestart, inspectInvalidatedMixedCaptureRestart, uploadDocument, getDocument, getRoadmap, inspectHistoricalEmailSignature, remindDocument,
    inspectDocumentReactivation, reactivateDocument,
    inspectUnsignedCancellationTarget, cancelUnsignedDocument, confirmCancellation,
    inspectProviderValidatedFace, inspectValidatedContactMismatch, readFaceCaptures, previewFace };
}

export type AucoCreditClient = ReturnType<typeof createAucoCreditClient>;
