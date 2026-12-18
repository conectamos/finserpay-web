// Node-only adapter. The caller owns authorization, durable reservations and reconciliation.
import "server-only";
import { productionAucoEnabled } from "./config";
import { Buffer } from "node:buffer";
import { createHash, createHmac } from "node:crypto";

type Json = Record<string, unknown>;
type Keys = { puk: string; prk: string; creator: string };
type Person = { reference: string; documentNumber: string; name: string };
type Contact = { email: string; phone: string };
type DocumentRef = { code: string; signerId: string };
type DocumentQuery = Person & Contact & DocumentRef & { originalSha256: string };
type Position = { page: number; x: number; y: number; w: number; h: number };
type Upload = Person & Contact & {
  documentName: string;
  pdf: Uint8Array;
  position: readonly Position[];
};
type DocumentResult = {
  status: "CREATED" | "FINISH" | "REJECTED" | "EXPIRED" | "REVIEW";
  signerStatus: "NOTIFICATION" | "REJECT" | "FINISH" | "BLOCK" | "PENDING" | "REVIEW";
  // Ephemeral, backend only. Never persist or expose these URLs to a client.
  url?: string;
  certificateUrl?: string;
  hash?: string;
};

const base = "https://api.auco.ai/v1.5/ext";
const checks = ["photo", "identification", "identificationBack"];
const faceCode = /^[a-zA-Z0-9_-]{16}$/;
const docCode = /^[a-zA-Z0-9_-]{10}$/;
const signerCode = /^[a-zA-Z0-9_-]{2}$/;
const mail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const placeholder = /@(?:[^@]+\.)?(?:example\.(?:com|net|org)|invalid|example|test|localhost)$/i;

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

function checkSigner(profile: unknown, expected: Person & Contact, primaryId?: string) {
  const signer = only(profile);
  // Only the duplicate in data.signProfile may omit id. The primary profile must
  // always have its own identifier, and the caller checks it against the receipt.
  const id = signer.id === undefined ? primaryId : signer.id;
  if (!matches(id, signerCode) ||
      (!primaryId && (signer.name == null || signer.email == null)) ||
      (signer.role !== undefined && !signerRole(signer.role)) ||
      (signer.name !== undefined && !matchesName(signer.name, expected.name)) ||
      (signer.email !== undefined && signer.email !== expected.email) ||
      (signer.phone != null && signer.phone !== expected.phone && signer.phone !== expected.phone.slice(1)) ||
      (signer.identification !== undefined && signer.identification !== expected.documentNumber)) {
    throw Error("AUCO_MISMATCH");
  }
  const camera = signer.options == null ? undefined : object(signer.options).camera;
  if ((signer.camera != null && signer.camera !== true) || (camera != null && camera !== "photo") ||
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

function faceStatus(data: Json, documentNumber: string, name: string): "APPROVED" | "INPROGRESS" | "INVALIDATED" | "BLOCKED" | "EXPIRED" | "REVIEW" {
  switch (data.status) {
    case "INPROGRESS": case "INVALIDATED": case "BLOCKED": case "EXPIRED": return data.status;
    case "APPROVED": break;
    default: return "REVIEW";
  }
  const types = data.validationTypes;
  if ((data.emailValidated != null && data.emailValidated !== "") || !Array.isArray(types) || types.length !== checks.length ||
      !checks.every(type => types.includes(type)) || !Array.isArray(data.attempts) ||
      !data.attempts.length || typeof data.hash !== "string" || !data.hash.trim()) return "REVIEW";

  const attempts = data.attempts.map(object);
  const approved = attempts.find(a => a.successful === true);
  if (!approved || (approved.errorMessages != null &&
      (!Array.isArray(approved.errorMessages) || approved.errorMessages.length)) ||
      [data, ...attempts].some(({ signals }) => signals != null &&
        (!Array.isArray(signals) || signals.some(s => object(s).severity !== "INFO")))) return "REVIEW";

  // The order of attempts isn't guaranteed. Require one unambiguous latest success.
  const time = attemptTime(approved.date);
  if (!Number.isFinite(time) || attempts.some(a => a !== approved && (a.successful !== false || !(attemptTime(a.date) < time)))) {
    return "REVIEW";
  }
  // Never accept a number typed into the launch form as OCR evidence.
  const evidence = [data.ocrData, approved.identificationCardData];
  if (evidence.some(item => item == null)) return "REVIEW";
  const readings = evidence.map(object);
  if (readings.some(ocr => !matchesOcrNumber(ocr.documentNumber, documentNumber) ||
      !matchesOcrName(ocr, name, documentNumber, data.name))) return "REVIEW";
  return readings.some(ocr => ocr.fullName || ocr.name || (ocr.givenNames && ocr.surname))
    ? "APPROVED" : "REVIEW";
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

  async function request(path: "/veriface" | "/document/upload" | "/document" | "/document/roadmap", input: string | Json) {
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
  function binding(reference: string, documentNumber: string, name: string, email: string, phone: string, originalSha256: string) {
    requirePerson(reference, documentNumber);
    if (!matches(originalSha256, /^[a-f0-9]{64}$/) || !matches(email, mail) || email.length > 254 ||
        placeholder.test(email) || !matches(phone, /^\+573\d{9}$/)) {
      throw Error("AUCO_INPUT");
    }
    return createHmac("sha256", prk)
      .update(JSON.stringify(["finser.auco.production.six-photo.v1", creator, reference,
        documentNumber, canonicalName(name), email, phone, originalSha256]))
      .digest("hex");
  }

  async function createFace({ reference, documentNumber, name }: Person) {
    requirePerson(reference, documentNumber);
    requireName(name);
    const { code } = await request("/veriface", {
      email: creator, name, platform: "web", country: "CO", type: "CC",
      identification: documentNumber, validationTypes: checks, custom: { reference },
    });
    if (!matches(code, faceCode)) throw Error("AUCO_CREATION_SCHEMA");
    return { code };
  }

  async function getFace({ reference, documentNumber, name, code }: Person & { code: string }) {
    requireName(name);
    requirePerson(reference, documentNumber);
    if (!matches(code, faceCode)) throw Error("AUCO_INPUT");
    const data = await request("/veriface", code);
    if (object(data.custom).reference !== reference || (data.code !== undefined && data.code !== code) ||
        data.email !== creator || data.platform !== "web" || data.country !== "CO" || data.identificationType !== "CC" ||
        data.identificationNumber !== documentNumber) throw Error("AUCO_MISMATCH");
    if (!matchesName(data.name, name)) throw Error("AUCO_MISMATCH");
    const status = faceStatus(data, documentNumber, name);
    if (status !== "APPROVED") return { status } as const;
    // faceStatus has already required exactly one successful attempt with a valid timestamp.
    const successful = (data.attempts as Json[]).find(attempt => attempt.successful === true)!;
    return { status, approvedAt: attemptTime(successful.date) } as const;
  }

  async function uploadDocument({ reference, documentNumber, email, phone, name, documentName, pdf, position }: Upload) {
    requireName(name);
    if (typeof documentName !== "string" || !documentName.trim() || documentName.length > 200 ||
        !(pdf instanceof Uint8Array) || pdf.byteLength > 10 * 1024 * 1024 ||
        !Buffer.from(pdf.subarray(0, 5)).equals(Buffer.from("%PDF-")) ||
        !Array.isArray(position) || position.length !== 6) throw Error("AUCO_INPUT");
    const marks = Array.from(position, signaturePosition);
    if (marks.some((p, index) => p.page !== index + 1)) throw Error("AUCO_INPUT");
    const source = Buffer.from(pdf);
    const signerBinding = binding(reference, documentNumber, name, email, phone, createHash("sha256").update(source).digest("hex"));
    const data = await request("/document/upload", {
      email: creator, name: documentName, file: source.toString("base64"),
      notification: false, custom: { reference, signerBinding },
      signProfile: [{ name, email, phone, role: "SIGNER", notification: false,
        camera: true, otpCode: false, options: { camera: "photo" }, position: marks }],
    });
    if (!matches(data.document, docCode)) throw Error("AUCO_CREATION_SCHEMA");
    const signer = checkSigner(data.signProfile, { reference, name, email, phone, documentNumber });
    return { code: data.document, signerId: signer.id };
  }

  async function getDocument(input: DocumentQuery): Promise<DocumentResult> {
    const { reference, documentNumber, name, email, phone, code, signerId, originalSha256 } = input;
    requireName(name);
    requireDocument(code, signerId);
    const expectedSigner = { reference, documentNumber, email, phone, name };
    const expected = binding(reference, documentNumber, name, email, phone, originalSha256);
    const data = await request("/document", code);
    const custom = object(data.custom);
    const signer = checkSigner(data.signProfile, expectedSigner);
    if (data.code !== code || signer.id !== signerId || custom.reference !== reference || custom.signerBinding !== expected) {
      throw Error("AUCO_MISMATCH");
    }
    if (data.data !== undefined) {
      const nested = object(data.data);
      if (nested.code !== undefined && nested.code !== code) throw Error("AUCO_MISMATCH");
      if (nested.signProfile !== undefined) {
        const copy = checkSigner(nested.signProfile, expectedSigner, signer.id);
        if (copy.id !== signer.id || (copy.status !== undefined && copy.status !== signer.status)) {
          throw Error("AUCO_MISMATCH");
        }
      }
    }
    const status = data.status, participant = signer.status;
    const result: DocumentResult = {
      status: status === "CREATED" || status === "FINISH" || status === "REJECTED" || status === "EXPIRED" ? status : "REVIEW",
      signerStatus: participant === "NOTIFICATION" || participant === "REJECT" || participant === "FINISH" ||
        participant === "BLOCK" || participant === "PENDING" ? participant : "REVIEW",
    };
    if (result.status === "FINISH" && result.signerStatus === "FINISH") {
      result.url = evidenceUrl(data.url);
      result.certificateUrl = evidenceUrl(data.certificateUrl);
      if (matches(data.hash, /^[a-zA-Z0-9_+/=-]{1,256}$/)) result.hash = data.hash;
    }
    return result;
  }

  async function getRoadmap({ code, signerId }: DocumentRef) {
    requireDocument(code, signerId);
    const data = await request("/document/roadmap", code);
    if (data.documentCode !== code) throw Error("AUCO_MISMATCH");
    const author = data.author == null ? undefined : object(data.author);
    if (author?.email !== undefined && author.email !== creator) throw Error("AUCO_MISMATCH");
    const signer = only(data.participants);
    if (!Array.isArray(data.activityLog)) throw Error("AUCO_SCHEMA");
    const events = data.activityLog.map(object);
    if (signer.id === undefined && !events.length && signerRole(signer.role)) return { signed: false, review: false };
    if (signer.id !== signerId || !signerRole(signer.role)) throw Error("AUCO_MISMATCH");
    const signatures = events.filter(e => e.action === "PARTICIPANT_SIGN");
    const review = signatures.length > 1 || events.some(e => e.participant !== signerId ||
      typeof e.action !== "string" || !["PARTICIPANT_SIGN", "PARTICIPANT_READ", "READ_PARTICIPANT", "NOTIFICATION_FINISH"].includes(e.action));
    return { signed: !review && signatures.length === 1, review };
  }

  return { createFace, getFace, uploadDocument, getDocument, getRoadmap };
}

export type AucoCreditClient = ReturnType<typeof createAucoCreditClient>;
