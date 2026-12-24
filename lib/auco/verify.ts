import { spawn } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { join } from "node:path";
import type { PdfReview } from "./record";

const MB = 1024 * 1024;
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const POLICY = "six-photo-v2";
type Signer = { name: string; identification: string };

// Public distribution points only. No URLs from certificates or PDF content.
// The two HTTP-only lists are authenticated by the issuer's CRL signatures.
// The offline validator independently checks DER pins, both chains and dates.
const trustUrls = [
  "https://certs2.gse.com.co/CA_ROOT.crt",
  "https://certs2.gse.com.co/CA_SUB01.crt",
  "https://crl2.gse.com.co/CA_ROOT.crl",
  "https://crl2.gse.com.co/CA_SUB01.crl",
  "https://pki.aped.gov.gr/ca/APEDRoot.crt",
  "https://pki.aped.gov.gr/ca/APEDTSA.crt",
  "http://crl.aped.gov.gr/ca/APEDRoot.crl",
  "http://crl.aped.gov.gr/APEDTSA/LatestCRL.crl",
] as const;

async function download(location: URL, limit: number) {
  const response = await fetch(location, {
    method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    throw Error("AUCO_EVIDENCE_UNAVAILABLE");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error("AUCO_EVIDENCE_SIZE");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!size) throw Error("AUCO_EVIDENCE_EMPTY");
  return Buffer.concat(chunks);
}

function frame(data: Buffer) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  return [header, data];
}

function check(program: "auco-pki.py" | "auco-visible.mjs", inputs: Buffer[]) {
  const file = join(process.cwd(), "scripts", program);
  const pki = program === "auco-pki.py";
  return new Promise<Record<string, unknown> | null>((resolve) => {
    // Pass neither server credentials nor any personal data in arguments or logs.
    const child = spawn(pki ? "/opt/auco/bin/python" : process.execPath,
      pki ? ["-I", "-B", file] : ["--max-old-space-size=256", file], {
        cwd: process.cwd(), env: { NODE_ENV: "production", LANG: "C.UTF-8", TZ: "UTC" },
        windowsHide: true, stdio: ["pipe", "pipe", "ignore"], timeout: 25000, killSignal: "SIGKILL",
      });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (output.length <= 2048) output += chunk;
      if (output.length > 2048) child.kill("SIGKILL");
    });
    child.stdout.on("error", () => resolve(null));
    child.stdin.on("error", () => resolve(null));
    child.on("error", () => resolve(null));
    child.on("close", status => {
      if (status !== 0 || output.length > 2048) return resolve(null);
      try { resolve(JSON.parse(output)); } catch { resolve(null); }
    });
    child.stdin.end(Buffer.concat(inputs.flatMap(frame)));
  });
}

export async function verifyAucoPdf(
  url: string, original: Buffer, code: string,
  policy?: typeof POLICY, signer?: Signer, onReview?: (reason: PdfReview) => void, expectedEmail?: string, expectedPhone?: string,
): Promise<Buffer | null> {
  let review: PdfReview | undefined = "INTEGRITY";
  try {
    if (policy !== POLICY || !signer || !/^[1-9]\d{5,9}$/.test(signer.identification) ||
        !signer.name.trim() || signer.name.length > 200 || !/^[a-zA-Z0-9_-]{9,10}$/.test(code) ||
        !Buffer.isBuffer(original) || original.length > 10 * MB ||
        original.subarray(0, 5).toString("ascii") !== "%PDF-" ||
        (expectedEmail !== undefined && (typeof expectedEmail !== "string" || expectedEmail.length > 254 || expectedEmail.trim() !== expectedEmail ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expectedEmail))) ||
        (expectedPhone !== undefined && (expectedEmail!==undefined || typeof expectedPhone!=="string" ||
          !/^\+573\d{9}$/.test(expectedPhone))) ||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") return null;
    const location = new URL(url);
    if (location.origin !== "https://documents.auco.ai" || location.protocol !== "https:" ||
        location.username || location.password || location.hash) return null;
    review = "DOWNLOAD";
    const signed = await download(location, 24 * MB);
    review = "INTEGRITY";
    if (!signed.subarray(0, 5).equals(Buffer.from("%PDF-"))) return null;
    const trust = await Promise.all(trustUrls.map(async address => {
      const bytes = await download(new URL(address), 5 * MB);
      return address.endsWith(".crt") ? new X509Certificate(bytes).raw : bytes;
    }));
    const proof = await check("auco-pki.py", [original, signed, ...trust]);
    if (proof?.integrity !== "VERIFIED" || proof.coverage !== "ENTIRE_FILE" ||
        proof.revocationChecked !== true || proof.timestampChecked !== true ||
        proof.operatorChecked !== true || proof.originalSha256 !== hash(original) ||
        proof.signedSha256 !== hash(signed)) return null;

    // Validate layout and identity only after establishing the signed envelope.
    review = "CERTIFICATE_LAYOUT";
    const metadata = Buffer.from(JSON.stringify({ code, name: signer.name, identification: signer.identification,
      ...(expectedEmail === undefined ? {} : { expectedEmail }),
      ...(expectedPhone === undefined ? {} : { expectedPhone }) }));
    const marks = await check("auco-visible.mjs", [original, signed, metadata]);
    if (!(marks?.policy === POLICY && marks.markedPages === 6 && marks.stampedPages === 6 &&
      marks.certificatePages === 1 && marks.certificatePhoto === true && marks.signerMatched === true &&
      (expectedEmail === undefined || marks.emailAuthenticated === true) &&
      (expectedPhone === undefined || marks.phoneAuthenticated === true) &&
      marks.originalSha256 === proof.originalSha256 && marks.signedSha256 === proof.signedSha256)) return null;
    review = undefined;
    return signed;
  } catch {
    return null;
  } finally {
    if (review) onReview?.(review);
  }
}
