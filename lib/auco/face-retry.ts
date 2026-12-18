import { createHash } from "node:crypto";

type Json = Record<string, unknown>;
type Input = { documentNumber: string; name: string; phone?: string; reference: string; code: string; channel?: string };
type SelfieRetry = { digest: string; approvedAt: number; registeredSurname: string };

const processFields = [
  "phone", "email", "status", "finish", "identificationNumber", "identificationType", "country", "name", "platform",
  "custom", "createdAt", "attempts", "hash", "ocrData", "code", "signals", "emailValidated",
];
const commonFields = ["photo", "date", "ip", "device", "location", "successful", "signals"];
const cardFields = ["identificationCardFront", "identificationCardBack", "identificationCardData"];
const ocrFields = [
  "fullName", "givenNames", "surname", "documentNumber", "issuingStateName", "documentType", "name",
  "placeOfBirth", "placeOfIssue", "bloodGroup", "dateOfBirth", "firstIssueDate", "height", "sex",
];
const record = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const only = (value: Json, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const quiet = (value: Json) => value.signals === undefined || (Array.isArray(value.signals) && value.signals.length === 0);
const canonical = (value: unknown) => typeof value === "string"
  ? value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() : "";

function timestamp(value: unknown) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const day = new Date(value.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) return NaN;
  return Date.parse(value);
}

// Evidence URLs rotate. Check for distinct references only in this call.
function image(value: unknown, seen: Set<string>) {
  if (typeof value !== "string" || value.length > 8192 || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname.endsWith(".amazonaws.com") || url.port ||
      url.username || url.password || url.hash || url.pathname === "/") return false;
  const key = url.origin + url.pathname;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function sameCard(root: unknown, first: unknown, input: Input) {
  if (!record(root) || !record(first) || !only(root, [...ocrFields, "habeasData"]) || !only(first, ocrFields)) return null;
  if (canonical(root.documentType) !== "ID CARD" || canonical(root.issuingStateName) !== "COLOMBIA" ||
      (root.habeasData !== undefined && !record(root.habeasData))) return null;
  // A second card, a missing field or a conflicting OCR alias requires review.
  if (ocrFields.some(key => first[key] !== root[key] || (root[key] != null &&
      typeof root[key] !== "string" && typeof root[key] !== "number"))) return null;
  const number = root.documentNumber;
  if (number !== input.documentNumber && !(typeof number === "string" &&
      /^\d{1,3}([. ])\d{3}(?:\1\d{3})*$/.test(number) && number.replace(/[. ]/g, "") === input.documentNumber)) return null;
  const given = canonical(root.givenNames);
  const surname = canonical(root.surname);
  const expected = canonical(input.name);
  if (!given || surname.split(" ").length < 2 || given + " " + surname !== expected ||
      canonical(root.name) !== expected || ![expected, surname + " " + given].includes(canonical(root.fullName))) return null;
  return surname;
}

// Called only after readFace has authenticated and checked the process against
// the sealed invitation. A successful selfie can complete the first card only
// if all previous failures concerned the selfie and no further card was read.
export function approvedSelfieRetry(data: Json, input: Input): SelfieRetry | null {
  if (!record(data) || !only(data, processFields) || !quiet(data) || data.emailValidated != null ||
      data.status !== "APPROVED" || data.finish !== true || data.platform !== "whatsapp" || input.channel !== "whatsapp" ||
      typeof data.hash !== "string" || !/^[a-f0-9]{64}$/i.test(data.hash) ||
      typeof data.email !== "string" || !data.email.trim() || !record(data.custom) ||
      data.custom.reference !== input.reference || (data.code !== undefined && data.code !== input.code) ||
      data.country !== "CO" || data.identificationType !== "CC" || data.identificationNumber !== input.documentNumber ||
      !input.phone || (data.phone !== input.phone && data.phone !== input.phone.slice(1)) ||
      canonical(data.name) !== canonical(input.name)) return null;
  const attempts = data.attempts;
  if (!Array.isArray(attempts) || ![2, 3].includes(attempts.length)) return null;
  const createdAt = timestamp(data.createdAt);
  if (!Number.isFinite(createdAt)) return null;
  const seen = new Set<string>();
  const dates: number[] = [];
  const last = attempts.length - 1;
  for (let i = 0; i <= last; i++) {
    const attempt: unknown = attempts[i];
    if (!record(attempt) || !quiet(attempt) || !image(attempt.photo, seen)) return null;
    const at = timestamp(attempt.date);
    if (!Number.isFinite(at) || at < createdAt || (i > 0 && at <= dates[i - 1])) return null;
    dates.push(at);
    if (i === last) {
      if (!only(attempt, [...commonFields, "similarity"]) || attempt.successful !== true ||
          typeof attempt.similarity !== "number" || !Number.isFinite(attempt.similarity) ||
          attempt.similarity <= 0 || attempt.similarity > 100) return null;
    } else {
      const errors = attempt.errorMessages;
      if (!only(attempt, [...commonFields, "errorMessages", ...(i === 0 ? cardFields : [])]) ||
          attempt.successful !== false || !Array.isArray(errors) || errors.length !== 1 ||
          !record(errors[0]) || !only(errors[0], ["key", "error"]) ||
          errors[0].key !== "FACE" || errors[0].error !== "error_photo_not_face") return null;
    }
  }
  const first = attempts[0];
  if (!image(first.identificationCardFront, seen) || !image(first.identificationCardBack, seen)) return null;
  const ocr = data.ocrData;
  if (!record(ocr)) return null;
  const registeredSurname = sameCard(ocr, first.identificationCardData, input);
  if (!registeredSurname) return null;
  const digest = createHash("sha256").update(JSON.stringify([
    "finser.auco.selfie-retry.v1", data.email, input.reference, input.code, input.phone,
    input.documentNumber, canonical(input.name), data.hash, createdAt, dates, attempts[last].similarity,
    ocrFields.map(key => ocr[key]),
  ])).digest("hex");
  return { digest, approvedAt: dates[last], registeredSurname };
}
