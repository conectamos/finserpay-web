import "server-only";
import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { getDataCreditoPublicConfig } from "@/lib/datacredito/config";
import { boundDataCreditoDraftExpirySql, dataCreditoApprovalDraftId } from "@/lib/datacredito/draft-approval";
import { extractDataCreditoIdentity } from "@/lib/datacredito/identity";
import { decryptDataCreditoSecureRecord, type DecryptDataCreditoSecureRecordInput } from "@/lib/datacredito/secure-record";
import { buildDataCreditoIdentityHashes } from "@/lib/datacredito/storage";

type Expected = { documentNumber: string; fullName: string; registeredSurname: string };
type Evidence = DecryptDataCreditoSecureRecordInput & { documentHash: string; surnameHash: string };

const positive = new Set<unknown>([true, 1, "1", "true", "S", "SI", "si", "sí"]);
const canonical = (value: unknown) => typeof value === "string"
  ? value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() : "";
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value)
  ? value as Record<string, unknown> : {};

// Only the returned identity is evidence. Neither the inquiry, a draft nor a
// manually corrected identity can fill missing fields for this comparison.
export function matchesOriginalIdentity(providerPayload: unknown, expected: Expected): boolean {
  const payload = record(providerPayload);
  const validation = record(record(record(payload.content).respuesta).validacion);
  const basics = record(validation.datosBasicos);
  if (payload.status !== "ACCEPTED" || !positive.has(validation.conInformacion) ||
      canonical(basics.estadoDocumento) !== "VIGENTE" || !/^[1-9]\d{2,12}$/.test(expected.documentNumber)) return false;
  const full = canonical(expected.fullName);
  const surname = canonical(expected.registeredSurname);
  if (!surname || !full.endsWith(" " + surname)) return false;
  const fields = ["nombreCompleto", "primerNombre", "segundoNombre", "primerApellido", "segundoApellido"];
  if (fields.some(k => basics[k] != null && typeof basics[k] !== "string")) return false;

  let identity;
  try { identity = extractDataCreditoIdentity(providerPayload, expected.documentNumber); }
  catch { return false; }
  if (identity.documentNumber !== expected.documentNumber || identity.documentType !== "CEDULA_DE_CIUDADANIA") return false;
  const returnedFull = canonical(identity.fullName);
  const names = canonical(identity.names);
  const surnames = canonical([identity.firstSurname, identity.secondSurname].filter(Boolean).join(" "));
  if (returnedFull && returnedFull !== full) return false;
  if (names && (!canonical(basics.primerNombre) || names + " " + surname !== full)) return false;
  if (surnames && (!identity.firstSurname || surnames !== surname)) return false;
  // A whole name must match as a whole. Never guess a name/surname split.
  if (identity.nameMode === "FULL_NAME_ONLY") return returnedFull === full;
  if (!returnedFull && !identity.secondSurname) return false;
  return !!names && !!surnames && names + " " + surnames === full;
}

export async function originalIdentityProof(draftId: number, expected: Expected & { assessmentId: string }): Promise<string | null> {
  const config = getDataCreditoPublicConfig();
  if (!config.enabled || !config.productionReady || !dataCreditoApprovalDraftId(draftId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(expected.assessmentId) ||
      !/^[1-9]\d{2,12}$/.test(expected.documentNumber)) return null;
  // A reused assessment references the original encrypted response. Require the
  // approved draft binding and the same uncorrected identity on both records.
  try {
    const rows = await prisma.$queryRawUnsafe<Evidence[]>(`
      SELECT secure.*, root."correlationId", root."documentHash", root."surnameHash"
      FROM public."DataCreditoAssessment" assessment
      JOIN public."DataCreditoAssessment" root ON root.id=COALESCE(assessment."reusedFromAssessmentId", assessment.id)
      JOIN public."DataCreditoAssessmentSecurePayload" secure ON secure."assessmentId"=root.id
      JOIN public."CreditoBorrador" draft ON draft.id=$3::integer
      WHERE assessment.id=$1::uuid AND assessment."providerEnvironment"=$2
        AND ${boundDataCreditoDraftExpirySql("assessment", "$3", "$4")} > clock_timestamp()
        AND draft."currentStep"=4 AND draft."creditRiskExceptionId" IS NULL
        AND COALESCE(draft.payload->>'creditRiskExceptionId','')=''
        AND COALESCE(draft.payload->>'manualSaleAuthorizationId','')=''
        AND COALESCE(draft.payload->>'creditAuthorizationSource','') <> 'INTERNAL_EXCEPTION'
        AND assessment."offer" IS NOT NULL AND assessment."providerStatus"='ACCEPTED'
        AND assessment."errorCode" IS NULL AND assessment."claimTokenHash" IS NULL
        AND root."reusedFromAssessmentId" IS NULL AND root."status"='APROBADO'
        AND root."providerEnvironment"=assessment."providerEnvironment"
        AND root."documentHash"=assessment."documentHash" AND root."surnameHash"=assessment."surnameHash"
        AND root."providerStatus"='ACCEPTED' AND root."errorCode" IS NULL AND root."claimTokenHash" IS NULL
        AND root."retainedUntil">clock_timestamp() AND root."consumedAt" IS NULL AND root."creditId" IS NULL
        AND NOT EXISTS (SELECT 1 FROM public."DataCreditoIdentityCorrection" c
          WHERE c."assessmentId" IN (assessment.id, root.id))`,
      expected.assessmentId, config.environment, draftId, expected.documentNumber);
    if (rows.length !== 1) return null;
    const [row] = rows;
    const source = decryptDataCreditoSecureRecord(row);
    const hashes = buildDataCreditoIdentityHashes(source);
    if (source.documentNumber !== expected.documentNumber || hashes.documentHash !== row.documentHash ||
        hashes.surnameHash !== row.surnameHash || !matchesOriginalIdentity(source.providerPayload, expected)) return null;
    return createHash("sha256").update(JSON.stringify([
      "finser.auco.original-identity.v1", draftId, expected.assessmentId, row.assessmentId, row.correlationId,
      row.documentHash, canonical(expected.fullName), canonical(expected.registeredSurname),
    ])).update(row.authTag).digest("hex");
  } catch {
    // Unavailable or unauthenticated evidence leaves the ordinary review intact.
    return null;
  }
}
