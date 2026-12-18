// The caller must load the authorized, frozen credit and draft on the server.
// The adapter neither fetches customer data nor contacts a signature service.
import { createHash } from "node:crypto";
import { isValidCreditContactPhone } from "@/lib/credit-contact-phones";
import { projectFirmaSeguroContractIdentity } from "@/lib/firmaseguro-contract-identity";
import type { CreditForFirmaSeguroPdf } from "@/lib/firmaseguro-credit-pdf";
import { buildFirmaSeguroCreditPdf, buildFirmaSeguroFolioFileName } from "@/lib/firmaseguro-folio-pdf";

export type AucoDraft = {
  id: number;
  estado: string;
  creditoId: number | null;
  currentStep: number;
  clienteDocumento: string | null;
  createdAt: Date | string;
  expiresAt: Date | string | null;
  payload: unknown;
};

function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("AUCO_DRAFT");
  return value as Record<string, unknown>;
}

function canonical(value: unknown) {
  return typeof value === "string" ? value.normalize("NFC").replace(/\s+/g, " ").trim().toUpperCase() : "";
}

function isCitizenId(value: unknown) {
  return value === "CEDULA_DE_CIUDADANIA" || value === "CC";
}

/** Keep the identity request and the signer tied to the same stored draft. */
export function aucoSigner(row: AucoDraft, credit: CreditForFirmaSeguroPdf) {
  if (typeof window !== "undefined") throw Error("AUCO_DISABLED");
  const created = new Date(row.createdAt).getTime();
  const expires = row.expiresAt === null ? created + 15 * 86_400_000 : new Date(row.expiresAt).getTime();
  const now = Date.now();
  if (!Number.isSafeInteger(row.id) || row.id <= 0 || row.estado !== "ABIERTO" ||
      row.creditoId !== null || ![3, 4].includes(row.currentStep) ||
      !(created > 0 && created <= now && expires > now) ||
      fields(credit.contratoSnapshot).borradorId !== row.id) throw Error("AUCO_DRAFT");

  const payload = fields(row.payload);
  const { clienteNombre: name, clienteDocumento: identification, clienteCorreo: email,
    clienteTelefono: phone } = projectFirmaSeguroContractIdentity(credit);
  if (!isCitizenId(payload.clienteTipoDocumento) || !isCitizenId(credit.clienteTipoDocumento) ||
      typeof identification !== "string" || !/^[1-9]\d{5,9}$/.test(identification) ||
      row.clienteDocumento !== identification || payload.clienteDocumento !== identification ||
      !canonical(name) || canonical(name) !== canonical(payload.clienteNombre)) {
    throw Error("AUCO_IDENTITY_MISMATCH");
  }
  if (typeof email !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ||
      payload.clienteCorreo !== email || typeof phone !== "string" || !isValidCreditContactPhone(phone) ||
      payload.clienteTelefono !== phone) throw Error("AUCO_CONTACT_MISMATCH");
  return { name, identification, type: "CC" as const, country: "CO" as const, email, phone: "+57" + phone };
}

// One signer, one submission. Every sheet has its own 235 pt signature line,
// drawn by drawSignature at x=36, 82 pt above the bottom of the page.
const signatureLabels = [
  "FIRMA DEL CLIENTE", "FIRMA DEL DEUDOR", "FIRMA DEL DEUDOR",
  "FIRMA DEL CLIENTE", "FIRMA DEL DEUDOR", "FIRMA DIGITAL DEL CLIENTE",
];

export async function signatureLayout(bytes: Buffer, expectedSigner?: string) {
  const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages !== signatureLabels.length) throw Error("AUCO_FOLIO_PAGES");
    // The provider text matrix uses (x * width, y * height) as the
    // baseline in PDF coordinates. Guard the full row, including descenders.
    const left = 40, baseline = 103, w = 227, h = 50;
    const bottom = baseline - 18, top = baseline + h;
    const position = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { width, height } = page.getViewport({ scale: 1 });
      const text = await page.getTextContent();
      if (page.rotate !== 0 || Math.abs(width - 595.28) > 0.1 || Math.abs(height - 841.89) > 0.1 ||
          !text.items.some(item => "str" in item && item.str === signatureLabels[n - 1] &&
            item.transform[4] === 36 && Math.abs(item.transform[5] - 56) < 3)) {
        throw Error("AUCO_FOLIO_LAYOUT");
      }
      // Check new folios against the same name band as scripts/auco-visible.mjs
      // before uploading. Reissues use the original, already verified bytes.
      if (expectedSigner !== undefined) {
        const printed = text.items.flatMap(item =>
          "str" in item && item.transform[5] >= 61 && item.transform[5] <= 74 ? [item.str] : []
        ).join(" ");
        if (!canonical(expectedSigner) || canonical(printed) !== canonical(expectedSigner)) {
          throw Error("AUCO_FOLIO_SIGNER");
        }
      }
      const overlap = text.items.some(item => {
        if (!("str" in item) || !item.str.trim()) return false;
        const [, , , , x, y] = item.transform;
        return x + item.width > left && x < width - 36 &&
          y + item.height > bottom && y - item.height < top;
      });
      if (overlap) throw Error("AUCO_FOLIO_OVERLAP");

      // PDFKit draws paths and the header image with a top-left origin.
      // Refuse a displaced line, an unexpected image or a rule crossing the stamp.
      const { fnArray, argsArray } = await page.getOperatorList();
      const image = fnArray.indexOf(OPS.paintImageXObject);
      const logo = argsArray[fnArray.lastIndexOf(OPS.transform, image)];
      if (image < 0 || image !== fnArray.lastIndexOf(OPS.paintImageXObject) ||
          !logo || logo[5] > 104 || logo[3] >= 0) throw Error("AUCO_FOLIO_LAYOUT");
      let line = false;
      for (let i = 0; i < fnArray.length; i++) {
        if (fnArray[i] !== OPS.constructPath || !argsArray[i][2]) continue;
        const [x1, y1, x2, y2] = argsArray[i][2];
        if (x1 === 36 && x2 === 271 && y1 === y2 && Math.abs(height - y1 - 82) < 0.1) line = true;
        if (x2 > left && x1 < width - 36 && height - y1 > bottom && height - y2 < top) {
          throw Error("AUCO_FOLIO_OVERLAP");
        }
      }
      if (!line) throw Error("AUCO_FOLIO_LAYOUT");
      position.push({ page: n, x: left / width, y: baseline / height, w, h });
    }
    return { pages: pdf.numPages, position };
  } finally {
    await task.destroy();
  }
}

export async function buildAucoFolio(row: AucoDraft, credit: CreditForFirmaSeguroPdf) {
  const signer = aucoSigner(row, credit);
  const payload = fields(row.payload);
  const { folio } = credit;
  const imei = credit.imei || credit.deviceUid;
  if (!folio?.trim() || (payload.firmaSeguroDraftFolio && payload.firmaSeguroDraftFolio !== folio) ||
      !imei || !/^\d{15}$/.test(imei) || (payload.imei || payload.deviceUid) !== imei ||
      Number(payload.valorEquipoTotal) !== credit.valorEquipoTotal ||
      Number(payload.plazoMeses) !== credit.plazoMeses || Number(payload.cuotaInicial) !== credit.cuotaInicial ||
      payload.frecuenciaPago !== credit.frecuenciaPago) throw Error("AUCO_FOLIO_MISMATCH");

  // Use the draft dispatch renderer with the AUCO logo variant and correct provider.
  // Store these exact bytes with the digest. PDFKit timestamps change on regeneration.
  const bytes = await buildFirmaSeguroCreditPdf(credit, { provider: "AUCO" });
  return {
    bytes, sha256: createHash("sha256").update(bytes).digest("hex"),
    draftId: row.id, folio, fileName: buildFirmaSeguroFolioFileName(folio), signer,
    ...await signatureLayout(bytes, signer.name),
  };
}
