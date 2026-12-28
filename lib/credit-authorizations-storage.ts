import "server-only";

import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { readSignedCreditAuthorizationChecklist, type CreditAuthorizationChecklist } from "@/lib/credit-authorizations";
import { normalizeCreditContactPhoneInput, isValidCreditContactPhone } from "@/lib/credit-contact-phones";

type AuthorizationDatabase = {
  $queryRawUnsafe<T>(sql: string, ...args: unknown[]): Promise<T>;
};

export type CreditAuthorizationEvidence = {
  checklist: CreditAuthorizationChecklist;
  version: string;
  documentType: string;
  documentNumber: string;
  whatsappPhone: string;
  acceptedAt: string;
  provider: "AUCO" | "FIRMASEGURO";
  processUuid: string;
  signedDocumentSha256: string;
  signedDocumentFileName: string | null;
  financingTermsChecksum: string;
};

/** Construct the immutable record only from the verified signature and sealed terms. */
export function buildCreditAuthorizationEvidence(input: {
  checklist: unknown;
  documentType: string;
  documentNumber: string;
  phone: string;
  acceptedAt: Date | null;
  provider: CreditAuthorizationEvidence["provider"];
  processUuid: string;
  signedDocumentSha256: string;
  signedDocumentFileName?: string | null;
  financingTermsChecksum: string;
}): CreditAuthorizationEvidence | null {
  const checklist = readSignedCreditAuthorizationChecklist(input.checklist);
  const phone = normalizeCreditContactPhoneInput(input.phone);
  if (!checklist || !input.documentType.trim() || !input.documentNumber.trim() || !isValidCreditContactPhone(phone) ||
      !input.acceptedAt || !Number.isFinite(input.acceptedAt.getTime()) ||
      !input.processUuid.trim() || !/^[a-f0-9]{64}$/.test(input.signedDocumentSha256) ||
      !/^[a-f0-9]{64}$/.test(input.financingTermsChecksum)) return null;
  return {
    checklist, version: checklist.version,
    documentType: input.documentType,
    documentNumber: input.documentNumber,
    whatsappPhone: `+57${phone}`,
    acceptedAt: input.acceptedAt.toISOString(),
    provider: input.provider,
    processUuid: input.processUuid,
    signedDocumentSha256: input.signedDocumentSha256,
    signedDocumentFileName: input.signedDocumentFileName || null,
    financingTermsChecksum: input.financingTermsChecksum,
  };
}

/** In the same transaction as credit creation; uniqueness prevents process reuse. */
export async function persistCreditHolderAuthorization(
  transaction: Prisma.TransactionClient,
  creditId: number,
  evidence: CreditAuthorizationEvidence,
) {
  await transaction.$executeRaw`
    INSERT INTO public."CreditHolderAuthorization" (
      "creditId", "version", "acceptedAt", "documentType", "documentNumber", "whatsappPhone",
      "provider", "processUuid", "signedDocumentSha256", "signedDocumentFileName",
      "financingTermsChecksum", "checklist"
    ) VALUES (
      ${creditId}, ${evidence.version}, ${new Date(evidence.acceptedAt)}, ${evidence.documentType}, ${evidence.documentNumber},
      ${evidence.whatsappPhone}, ${evidence.provider}, ${evidence.processUuid},
      ${evidence.signedDocumentSha256}, ${evidence.signedDocumentFileName},
      ${evidence.financingTermsChecksum}, ${JSON.stringify(evidence.checklist)}::jsonb
    )`;
}

type AuthorizationRow = Omit<CreditAuthorizationEvidence, "checklist" | "acceptedAt"> & {
  checklist: unknown;
  acceptedAt: Date;
};

/** Retain the actual verified evidence even if another process updates the credit snapshot. */
export async function readVerifiedCreditHolderAuthorization(
  creditId: number,
  db: AuthorizationDatabase = prisma,
): Promise<CreditAuthorizationEvidence | null> {
  if (!Number.isSafeInteger(creditId) || creditId <= 0) return null;
  const [row] = await db.$queryRawUnsafe<AuthorizationRow[]>(`
    SELECT "checklist", "version", "documentType", "documentNumber", "acceptedAt", "whatsappPhone", "provider",
      "processUuid", "signedDocumentSha256", "signedDocumentFileName", "financingTermsChecksum"
    FROM public."CreditHolderAuthorization"
    WHERE "creditId" = $1`, creditId);
  if (!row) return null;
  if (!["AUCO", "FIRMASEGURO"].includes(row.provider)) throw new Error("CREDIT_AUTHORIZATION_EVIDENCE_INVALID");
  const evidence = buildCreditAuthorizationEvidence({ ...row, phone: row.whatsappPhone });
  if (!evidence || evidence.version !== row.version || evidence.whatsappPhone !== row.whatsappPhone) {
    throw new Error("CREDIT_AUTHORIZATION_EVIDENCE_INVALID");
  }
  return evidence;
}

/** Historical and unsigned drafts have no record and therefore no reusable authorization. */
export async function readVerifiedCreditWhatsAppAuthorization(
  creditId: number,
  db: AuthorizationDatabase = prisma,
) {
  const evidence = await readVerifiedCreditHolderAuthorization(creditId, db);
  if (!evidence?.checklist.choices.whatsappCredito) return null;
  return { authorized: true as const, phone: evidence.whatsappPhone, acceptedAt: evidence.acceptedAt, version: evidence.version,
    documentType: evidence.documentType, documentNumber: evidence.documentNumber };
}
