import "server-only";
import prisma from "@/lib/prisma";
import { resolveAllyPaymentPlatform } from "@/lib/ally-payments-core";
import { getReplacementRemission } from "@/lib/credit-device-replacement-remission";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { isFirmaSeguroPortalResendEnabled } from "@/lib/firmaseguro-portal-rollout";
import { isVerifiedPendingSignatureStatus, isVerifiedTerminalDraftImeiRetry,
  isVerifiedTerminalSignatureFailure, supportsPendingSignatureRecipientDelivery } from "@/lib/approval-operations-core";
import {
  isFirmaSeguroFailedStatus,
  isFirmaSeguroSuccessfulStatus,
} from "@/lib/firmaseguro-status";
import type {
  OperationalCaseDetail,
  OperationalCaseKind,
  OperationalCaseSummary,
  OperationalSignature,
  OperationalTimelineEvent,
} from "@/lib/approval-operations-types";

type Database = Pick<typeof prisma, "$queryRawUnsafe">;
type CreditRow = {
  id: number;
  folio: string;
  visibleNumber: string | null;
  clienteNombre: string;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  clienteCorreo: string | null;
  estado: string;
  imei: string;
  referenciaEquipo: string | null;
  equipoMarca: string | null;
  equipoModelo: string | null;
  contratoSnapshot?: unknown;
  hasAllySettlement?: boolean;
  hasFinishedDraft?: boolean;
  hasApprovalReview?: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
};
type DraftRow = {
  id: number;
  aucoPhase: string | null;
  aucoUpdatedAt?: Date | string;
  withdrawalPending?: boolean;
  hasDocument: boolean;
  aucoIssue: OperationalCaseDetail["signature"]["aucoIssue"];
  estado: string;
  currentStep: number;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  clienteCorreo: string | null;
  imei: string | null;
  plataforma: string | null;
  payload: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
  expiresAt: Date | string | null;
};
type SignatureRow = {
  id: number;
  processUuid: string;
  status: string;
  draftPayload: unknown;
  requestPayload: unknown;
  lastError: string | null;
  hasSignedDocument: boolean;
  createdAt: Date | string;
  completedAt: Date | string | null;
  supersededAt: Date | string | null;
};
type ReplacementRow = {
  id: string;
  status: string;
  previousImei: string;
  newImei: string;
  reason: string;
  createdAt: Date | string;
};
type ReplacementEventRow = {
  id: string;
  eventType: string;
  actorName: string | null;
  createdAt: Date | string;
};
type ReplacementRemissionEventRow = {
  id: string;
  eventType: string;
  actorName: string | null;
  note: string | null;
  createdAt: Date | string;
};
type DraftImeiEventRow = {
  id: string;
  eventType: string;
  actorName: string | null;
  reason: string | null;
  createdAt: Date | string;
};
type RecipientDeliveryContactRow = {
  afterContact: unknown;
  resentAt: Date | string | null;
  resentContact?: unknown;
};
type PendingRecipientDeliveryRow = {
  id: string;
  status: string;
  processUuid: string;
  afterContact: unknown;
  beforeContact: unknown;
  reason: string;
  actorName: string;
};
type RecipientDeliveryEventRow = {
  id: string;
  status: string;
  actorName: string;
  reason: string;
  beforeContact: unknown;
  afterContact: unknown;
  createdAt: Date | string;
};
type EnrollmentReviewRow = { id: string };
type OperationalActionRow = {
  id: string;
  eventType: string;
  actorName: string | null;
  reason: string | null;
  status: string | null;
  evidenceSha256: string | null;
  previousImei: string | null;
  newImei: string | null;
  createdAt: Date | string;
};
type ContractVersionRow = {
  id: string;
  version: number;
  status: string;
  replacementId: string | null;
  previousProcessUuid: string;
  supersededProcessUuid?: string | null;
  actorName: string;
  reason: string;
  previousImei: string;
  newImei: string;
  newProcessUuid: string | null;
  hasRequestPayload?: boolean;
  sentPhone: string | null;
  sentEmail: string | null;
  requestedAt: Date | string;
  lastCheckedAt: Date | string | null;
  completedAt: Date | string | null;
};
type InitialSignatureRow = {
  id: string;
  status: string;
  reason: string;
  actorName: string;
  requestedAt: Date | string;
  completedAt: Date | string | null;
};

export class OperationalCaseReadError extends Error {
  constructor(
    readonly code: "INVALID_SEARCH" | "INVALID_CASE" | "CASE_NOT_FOUND",
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "OperationalCaseReadError";
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function clean(value: unknown): string | null {
  const result = typeof value === "string" ? value.trim() : "";
  return result || null;
}
function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function equipment(reference: unknown, brand: unknown, model: unknown) {
  return clean(reference) || [clean(brand), clean(model)].filter(Boolean).join(" ") || "Equipo sin referencia";
}
function isIphone(value: unknown) {
  const normalized = String(value ?? "").trim().toUpperCase();
  return normalized === "IPHONE" || normalized === "APPLE";
}

export function operationalSearchTerm(value: unknown) {
  if (typeof value !== "string" || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new OperationalCaseReadError("INVALID_SEARCH", "Busca por cédula, crédito o IMEI con hasta 100 caracteres.", 400);
  }
  const term = value.trim();
  if (term.length < 3) {
    throw new OperationalCaseReadError("INVALID_SEARCH", "Escribe al menos tres caracteres de cédula, crédito o IMEI.", 400);
  }
  return { term, digits: term.replace(/\D/g, "") };
}

export function operationalCaseIdentity(kind: unknown, id: unknown): { kind: OperationalCaseKind; id: number } {
  const normalizedKind = String(kind || "").toUpperCase();
  const rawId = String(id || "");
  const parsedId = Number(rawId);
  if ((normalizedKind !== "CREDIT" && normalizedKind !== "DRAFT") ||
    !/^\d+$/.test(rawId) || !Number.isSafeInteger(parsedId) || parsedId < 1) {
    throw new OperationalCaseReadError("INVALID_CASE", "El expediente indicado no es válido.", 400);
  }
  return { kind: normalizedKind, id: parsedId };
}

function creditSummary(row: CreditRow): OperationalCaseSummary {
  return {
    kind: "CREDIT", id: row.id, number: clean(row.visibleNumber) || row.folio,
    clientName: clean(row.clienteNombre) || "Cliente", document: clean(row.clienteDocumento),
    phone: clean(row.clienteTelefono), email: clean(row.clienteCorreo),
    status: clean(row.estado) || "Sin estado",
    equipment: equipment(row.referenciaEquipo, row.equipoMarca, row.equipoModelo),
    imei: clean(row.imei) || "", updatedAt: iso(row.updatedAt) || "",
  };
}
function draftSummary(row: DraftRow): OperationalCaseSummary {
  const payload = record(row.payload);
  return {
    kind: "DRAFT", id: row.id, number: `SOL-${String(row.id).padStart(6, "0")}`,
    clientName: clean(row.clienteNombre) || clean(payload.clienteNombre) || "Cliente",
    document: clean(row.clienteDocumento) || clean(payload.clienteDocumento),
    phone: clean(row.clienteTelefono) || clean(payload.clienteTelefono),
    email: clean(row.clienteCorreo) || clean(payload.clienteCorreo),
    status: row.currentStep === 3 ? "Identidad y firma" : `Paso ${row.currentStep}`,
    equipment: equipment(payload.referenciaEquipo, payload.equipoMarca, payload.equipoModelo),
    imei: clean(row.imei) || clean(payload.imei) || "", updatedAt: iso(row.updatedAt) || "",
  };
}

const CREDIT_SEARCH = `SELECT credit."id",credit."folio",
  COALESCE(NULLIF(BTRIM(sadmin."numeroCredito"),''),credit."folio") AS "visibleNumber",
  credit."clienteNombre",credit."clienteDocumento",credit."clienteTelefono",credit."clienteCorreo",
  credit."estado",credit."imei",credit."referenciaEquipo",credit."equipoMarca",credit."equipoModelo",
  credit."createdAt",credit."updatedAt"
  FROM "Credito" credit
  LEFT JOIN "CreditSadminRegistration" sadmin ON sadmin."creditoId"=credit."id" AND sadmin."numeroCreditoConfirmado"
  WHERE strpos(lower(COALESCE(credit."clienteDocumento",'')),lower($1::text))>0
    OR strpos(lower(credit."folio"),lower($1::text))>0
    OR strpos(lower(COALESCE(sadmin."numeroCredito",'')),lower($1::text))>0
    OR strpos(COALESCE(credit."imei",''),$1::text)>0
    OR strpos(COALESCE(credit."deviceUid",''),$1::text)>0
    OR ($2::text<>'' AND strpos(regexp_replace(COALESCE(credit."clienteDocumento",''),'[^0-9]','','g'),$2::text)>0)
  ORDER BY credit."updatedAt" DESC,credit."id" DESC LIMIT 25`;

const DRAFT_SEARCH = `SELECT draft."id",draft."estado",draft."currentStep",draft."clienteNombre",
  draft."clienteDocumento",draft."clienteTelefono",draft."payload"->>'clienteCorreo' AS "clienteCorreo",
  draft."imei",draft."plataforma",draft."payload",draft."createdAt",draft."updatedAt",draft."expiresAt"
  FROM "CreditoBorrador" draft
  WHERE draft."estado"='ABIERTO' AND draft."creditoId" IS NULL AND draft."currentStep" IN (3,4,5)
    AND COALESCE(draft."expiresAt",draft."createdAt"+INTERVAL '15 days')>CURRENT_TIMESTAMP
    AND (strpos(lower(COALESCE(draft."clienteDocumento",'')),lower($1::text))>0
      OR strpos(lower(('SOL-'||LPAD(draft."id"::text,6,'0'))),lower($1::text))>0
      OR strpos(draft."id"::text,$1::text)>0
      OR strpos(COALESCE(draft."imei",''),$1::text)>0
      OR ($2::text<>'' AND strpos(regexp_replace(COALESCE(draft."clienteDocumento",''),'[^0-9]','','g'),$2::text)>0))
  ORDER BY draft."updatedAt" DESC,draft."id" DESC LIMIT 25`;

export async function searchOperationalCases(value: unknown, db: Database = prisma): Promise<OperationalCaseSummary[]> {
  const { term, digits } = operationalSearchTerm(value);
  const [credits, drafts] = await Promise.all([
    db.$queryRawUnsafe<CreditRow[]>(CREDIT_SEARCH, term, digits),
    db.$queryRawUnsafe<DraftRow[]>(DRAFT_SEARCH, term, digits),
  ]);
  return [...credits.map(creditSummary), ...drafts.map(draftSummary)]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 30)
    .map(item => ({
      ...item,
      document: item.document ? `•••• ${item.document.replace(/\s/g, "").slice(-4)}` : null,
      phone: null,
      email: null,
      imei: "",
    }));
}

function signatureContact(row: SignatureRow, fallback: { phone: string | null; email: string | null }) {
  const stored = record(row.requestPayload);
  const request = record(stored.payload ?? stored);
  const signer = Array.isArray(request.signers) ? record(request.signers[0]) : {};
  const signature = Array.isArray(request.signatures) ? record(request.signatures[0]) : {};
  const contact = record(signature.contactInformation);
  const draft = record(row.draftPayload);
  return {
    phone: clean(signer.number) || clean(record(contact.phone).number) || clean(draft.clienteTelefono) || fallback.phone,
    email: clean(signer.email) || clean(contact.email) || clean(draft.clienteCorreo) || fallback.email,
  };
}
function hasSingleSignatureRecipient(row: SignatureRow) {
  const stored = record(row.requestPayload);
  const request = record(stored.payload ?? stored);
  const lists = [request.signers, request.signatures].filter(value => value !== undefined && value !== null);
  return lists.length === 1 && Array.isArray(lists[0]) && lists[0].length === 1 &&
    Object.keys(record(lists[0][0])).length > 0;
}
export function operationalSignatureState(row: SignatureRow | null): OperationalSignature["status"] {
  if (!row) return "NOT_SENT";
  if (row.hasSignedDocument) return "SIGNED";
  if (row.completedAt || isFirmaSeguroSuccessfulStatus(row.status) ||
    row.lastError || isFirmaSeguroFailedStatus(row.status)) return "TECHNICAL_ERROR";
  return isVerifiedPendingSignatureStatus(row.status) ? "PENDING" : "TECHNICAL_ERROR";
}
function signatureDetail(rows: SignatureRow[], fallback: { phone: string | null; email: string | null }): OperationalSignature {
  const active = rows.find((row) => !row.supersededAt) || null;
  const status = operationalSignatureState(active);
  const contact = active ? signatureContact(active, fallback) : fallback;
  return {
    status, rawStatus: status === "TECHNICAL_ERROR" ? null : clean(active?.status),
    processUuid: clean(active?.processUuid), sentPhone: active ? contact.phone : null,
    sentEmail: active ? contact.email : null,
    sentAt: active ? iso(active.createdAt) : null,
    signedAt: active && status === "SIGNED" ? iso(active.completedAt) : null,
  };
}

function signatureTimeline(rows: SignatureRow[]): OperationalTimelineEvent[] {
  return rows.flatMap((row) => {
    const status = operationalSignatureState(row);
    const events: OperationalTimelineEvent[] = [];
    const sent = iso(row.createdAt);
    const signed = iso(row.completedAt);
    if (sent) events.push({ id: `firma:${row.id}:enviada`, at: sent, label: "Firma enviada", detail: null, actor: null });
    if (signed && status === "SIGNED") events.push({ id: `firma:${row.id}:firmada`, at: signed, label: "Firma firmada", detail: null, actor: null });
    else if (status === "TECHNICAL_ERROR" && (signed || sent)) events.push({
      id: `firma:${row.id}:error`, at: signed || sent!, label: "Error técnico: requiere revisión", detail: null, actor: null,
    });
    return events;
  });
}

function missingRelation(error: unknown) {
  const value = error && typeof error === "object" ? error as { code?: string; meta?: { code?: string } } : {};
  return value.code === "42P01" || value.meta?.code === "42P01";
}
async function optionalQuery<T>(db: Database, sql: string, ...params: unknown[]): Promise<T[]> {
  try { return await db.$queryRawUnsafe<T[]>(sql, ...params); }
  catch (error) { if (missingRelation(error)) return []; throw error; }
}
async function relationExists(db: Database, name: string) {
  const rows = await db.$queryRawUnsafe<Array<{ present: boolean }>>(
    'SELECT to_regclass($1::text) IS NOT NULL AS "present"', `public."${name}"`);
  return rows[0]?.present === true;
}

function creditCapabilities(row: CreditRow, signature: OperationalSignature, replacement: ReplacementRow | null,
  pendingVersion: ContractVersionRow | null, latestVersion: ContractVersionRow | null,
  signatures: SignatureRow[], versions: ContractVersionRow[], originalSourceSigned: boolean,
  remission: { status: string } | null, approvalReissuePending: boolean,
  initialSignaturePending: boolean, historicalSignedSource: boolean) {
  const platform = resolveAllyPaymentPlatform(row.contratoSnapshot, row.equipoMarca);
  const state = String(row.estado).trim().toUpperCase();
  const cancelled = ["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"].includes(state);
  // Historical credits without a closed origin draft remain eligible only when
  // their persisted state explicitly says the obligation was finalized.
  const eligible = !cancelled && (row.hasFinishedDraft === true ||
    ["FINALIZADO", "PAGADO", "PAZ_Y_SALVO"].includes(state));
  const settledToAlly = row.hasAllySettlement === true;
  const eligibleBeforeSettlement = !settledToAlly && row.hasFinishedDraft === true && row.hasApprovalReview === true;
  const preSettlementApprovalCreditId = !settledToAlly && !cancelled &&
    row.hasApprovalReview === true && ["SIGNED", "NOT_SENT"].includes(signature.status) ? row.id : null;
  if (record(record(row.contratoSnapshot).firma).proveedorDigital === "AUCO") {
    const reason = signature.status === "SIGNED"
      ? "El folio firmado en AUCO no admite reemisión ni cambios por FirmaSeguro."
      : "El folio de AUCO requiere verificación.";
    return { preSettlementApprovalCreditId, canChangeImei: false, canFinalizeImei: false,
      canConfirmReplacement: false, canDispatchSignatureWithImei: false, canUpdateContact: false,
      canSendSignature: false, canResendSignature: false, canRedirectPendingSignature: false,
      pendingSignatureRedirectReason: reason, reason, signatureReason: reason };
  }
  const eligibleImei = eligible && (settledToAlly || eligibleBeforeSettlement);
  const remissionVerified = remission === null || remission.status === "VERIFIED";
  const pendingReplacement = replacement && ["PENDING_ENROLLMENT", "ENROLLMENT_APPROVED"].includes(replacement.status);
  const versionPending = Boolean(pendingVersion);
  const terminalAnchor = versions.find((version) => version.status === "TECHNICAL_ERROR" &&
    version.newProcessUuid === signature.processUuid);
  const failedProcess = signatures.find((process) => process.processUuid === signature.processUuid &&
    !process.supersededAt);
  const retryFromTerminal = Boolean(terminalAnchor &&
    (latestVersion?.id === terminalAnchor.id ||
      (latestVersion?.status === "FAILED_SAFE" &&
        (latestVersion.supersededProcessUuid || latestVersion.previousProcessUuid) === signature.processUuid)));
  const terminalRetry = Boolean(retryFromTerminal &&
    terminalAnchor?.lastCheckedAt && failedProcess && !failedProcess.completedAt &&
    !failedProcess.hasSignedDocument && isVerifiedTerminalSignatureFailure(failedProcess.status) &&
    signature.status === "TECHNICAL_ERROR" &&
    originalSourceSigned && !versionPending);
  const canResumePreparation = Boolean(pendingVersion && ["PREPARING", "FAILED_SAFE"].includes(pendingVersion.status) &&
    replacement?.status === "COMPLETED" && pendingVersion.replacementId === replacement.id);
  const canFinalizeImei = Boolean(eligibleImei && platform === "IPHONE" && signature.status === "SIGNED" &&
    ((replacement?.status === "ENROLLMENT_APPROVED" && remissionVerified && !versionPending) || canResumePreparation));
  const canChangeImei = Boolean(eligibleImei && platform === "IPHONE" && !versionPending && signature.status === "SIGNED" && !pendingReplacement);
  const signedApproval = Boolean(!settledToAlly && row.hasApprovalReview === true &&
    platform === "IPHONE" && !cancelled && !versionPending && !pendingReplacement &&
    !approvalReissuePending && !initialSignaturePending);
  const settledSignature = Boolean(eligible && settledToAlly && platform === "IPHONE" && !versionPending &&
    !pendingReplacement && (signature.status === "SIGNED" || terminalRetry));
  const canUpdateContact = Boolean(settledSignature || (signedApproval &&
    (signature.status === "SIGNED" || signature.status === "NOT_SENT")));
  const canResendSignature = Boolean(settledSignature || (signedApproval && signature.status === "SIGNED"));
  const verifiedFinancialSeal = Boolean(readFinancingTermsSeal(
    record(record(row.contratoSnapshot).financiero).selloFinanciero));
  const canSendSignature = Boolean(signedApproval && signature.status === "NOT_SENT" &&
    signatures.length === 0 && !historicalSignedSource && verifiedFinancialSeal);
  const signatureReason = initialSignaturePending
    ? "El primer envío de FirmaSeguro está en curso. Consulta su estado antes de enviar otra."
    : approvalReissuePending
    ? "Hay una solicitud de FirmaSeguro en curso. Consulta su estado antes de enviar otra."
    : versionPending ? "Hay una nueva versión del contrato en curso. Consulta su estado antes de continuar."
    : pendingReplacement ? "Espera la aprobación del reemplazo y la nueva remisión firmada."
    : platform !== "IPHONE" ? "Esta gestión de FirmaSeguro está disponible por ahora para iPhone."
    : !settledToAlly && !row.hasApprovalReview ? "Este crédito todavía no tiene una revisión de Aprobaciones vigente."
    : signature.status === "PENDING" ? "La firma sigue en curso. Consulta su estado antes de enviar otra."
    : signature.status === "TECHNICAL_ERROR" ? "Error técnico: requiere revisión. La firma vigente no pudo verificarse."
    : historicalSignedSource && signature.status === "NOT_SENT"
      ? "Existe un contrato firmado anterior. Requiere revisión antes de enviar otra firma."
    : signatures.length > 0 && signature.status === "NOT_SENT"
      ? "Existe una firma anterior sin estado vigente. Requiere revisión técnica."
    : signature.status === "NOT_SENT" && !verifiedFinancialSeal
      ? "Error técnico: requiere revisión. No se pudo verificar el origen contractual."
    : !canSendSignature && signature.status === "NOT_SENT"
      ? "Todavía no se puede enviar una firma para este crédito."
      : null;
  const reason = !eligible ? "El cambio por garantía requiere un crédito finalizado y vigente."
    : platform !== "IPHONE" ? "El cambio de IMEI por garantía está disponible solo para iPhone."
    : !settledToAlly && !eligibleBeforeSettlement
      ? "El cambio antes de liquidar requiere una solicitud finalizada y una revisión vigente de Aprobaciones."
    : versionPending && !canResumePreparation ? pendingVersion?.status === "UNCERTAIN"
      ? "Error técnico: requiere revisión. No se pudo confirmar el envío de la nueva firma."
      : "Hay una nueva versión de contrato o firma en curso. Consulta su estado antes de continuar."
    : replacement?.status === "PENDING_ENROLLMENT" ? "Espera la nueva remisión firmada y la aprobación del enrolamiento del equipo."
    : replacement?.status === "ENROLLMENT_APPROVED" && !remissionVerified
      ? "Espera la nueva foto de remisión firmada y su verificación antes de aplicar el IMEI."
    : terminalRetry ? null
    : !signature.processUuid ? "No hay una firma vigente para regenerar el contrato. Requiere revisión."
    : signature.status === "TECHNICAL_ERROR" ? "Error técnico: requiere revisión. No hay un contrato firmado vigente verificable."
    : signature.status === "PENDING" ? "La firma vigente sigue en curso. Consulta su estado antes de continuar."
    : null;
  return { preSettlementApprovalCreditId, canChangeImei, canFinalizeImei, canConfirmReplacement: canFinalizeImei,
    canDispatchSignatureWithImei: false,
    canUpdateContact, canSendSignature, canResendSignature,
    canRedirectPendingSignature: false,
    pendingSignatureRedirectReason: "La redirección de una firma pendiente está disponible en solicitudes antes de crear el crédito.",
    reason, signatureReason };
}
function draftCapabilities(row: DraftRow, signature: OperationalSignature,
  signatures: SignatureRow[], unresolvedDispatch: boolean,
  pendingDelivery: OperationalCaseDetail["pendingRecipientDelivery"]) {
  if (signature.provider === "AUCO") {
    // The AUCO destination panel authorizes its own actions. None of these
    // FirmaSeguro capabilities can change the recipient or the signed draft.
    return { preSettlementApprovalCreditId: null, canChangeImei: false, canFinalizeImei: false,
      canConfirmReplacement: false, canDispatchSignatureWithImei: false, canUpdateContact: false,
      canSendSignature: false, canResendSignature: false, canRedirectPendingSignature: false,
      pendingSignatureRedirectReason: null, signatureReason: null,
      reason: "El cambio de IMEI no está disponible aquí para solicitudes de AUCO." };
  }
  const platform = clean(row.plataforma) || clean(record(row.payload).plataformaDispositivo);
  const payload = record(row.payload);
  const open = row.estado === "ABIERTO" && [3, 4].includes(row.currentStep) &&
    (!row.expiresAt || new Date(row.expiresAt).getTime() > Date.now());
  const supported = isIphone(platform);
  const correctionPending = payload.firmaSeguroCorrectionPending === true ||
    payload.firmaSeguroContactCorrectionPending === true;
  const identityCorrectionPending = payload.firmaSeguroIdentityCorrectionPending === true;
  const archivedSource = signatures.find((item) => item.supersededAt &&
    (item.completedAt || item.hasSignedDocument));
  const signedArchivedSource = Boolean(archivedSource?.hasSignedDocument &&
    record(archivedSource.draftPayload).financialTermsSeal);
  const activeProcess = signatures.find((item) => !item.supersededAt);
  const failedImeiRetry = Boolean(activeProcess &&
    isVerifiedTerminalDraftImeiRetry(payload, activeProcess));
  const failedIdentityRetry = Boolean(identityCorrectionPending && activeProcess &&
    signature.status === "TECHNICAL_ERROR" && !activeProcess.completedAt &&
    !activeProcess.hasSignedDocument &&
    (clean(activeProcess.lastError) || isFirmaSeguroFailedStatus(activeProcess.status)));
  const canChangeImei = open && supported && /^\d{15}$/.test(clean(row.imei) || "") &&
    signature.status === "SIGNED" && !unresolvedDispatch;
  const canUpdateContact = open && supported && !unresolvedDispatch &&
    (signature.status === "SIGNED" || (correctionPending && signature.status === "NOT_SENT" && signedArchivedSource));
  let canResendSignature = Boolean(open && supported &&
    ((correctionPending && (signature.status === "NOT_SENT" || failedIdentityRetry)) || failedImeiRetry) &&
    signedArchivedSource && !unresolvedDispatch);
  const activeSignatures = signatures.filter((item) => !item.supersededAt);
  const activeSignature = activeSignatures.length === 1 ? activeSignatures[0] : null;
  const frozenPendingSource = Boolean(activeSignature &&
    readFinancingTermsSeal(record(activeSignature.draftPayload).financialTermsSeal));
  const terminalFailedSource = Boolean(activeSignature && !activeSignature.hasSignedDocument
    && !activeSignature.completedAt && isVerifiedTerminalSignatureFailure(activeSignature.status));
  const clientCorrectionPending = payload.firmaSeguroClientCorrectionPending === true;
  canResendSignature ||= Boolean(open && supported && clientCorrectionPending &&
    terminalFailedSource && frozenPendingSource && !unresolvedDispatch);
  const redirectableSignature = signature.status === "PENDING";
  const singleRecipient = Boolean(activeSignature && hasSingleSignatureRecipient(activeSignature));
  const recipientDeliverySupported = supportsPendingSignatureRecipientDelivery(platform);
  const recipientDeliveryEnabled = pendingDelivery?.transport === "API" || isFirmaSeguroPortalResendEnabled(row.id);
  const canRedirectPendingSignature = Boolean(open && recipientDeliverySupported && !unresolvedDispatch &&
    redirectableSignature && signature.processUuid && activeSignatures.length === 1 && singleRecipient && recipientDeliveryEnabled);
  const pendingSignatureRedirectReason = canRedirectPendingSignature ? null
    : !open ? "La solicitud ya no está abierta en Identidad y firma."
    : !recipientDeliverySupported ? "La plataforma de esta solicitud no permite gestionar el destinatario de la firma."
    : unresolvedDispatch ? "Hay un envío de firma en curso o pendiente de conciliación."
    : signature.status === "SIGNED" ? "El cliente ya firmó esta solicitud."
    : signature.status === "TECHNICAL_ERROR"
      ? "La firma ya no está pendiente. Actualiza el expediente antes de reenviar el documento."
    : !redirectableSignature || !signature.processUuid
      ? "La solicitud no tiene una firma pendiente para redirigir."
    : activeSignatures.length !== 1
      ? "El expediente no tiene una única firma vigente. Requiere revisión técnica."
    : !singleRecipient ? "No se pudo identificar un único firmante para reenviar el mismo documento. Requiere revisión técnica."
    : !recipientDeliveryEnabled ? "La actualización de celular y el reenvío desde el portal aún no están habilitados para esta solicitud. Puedes consultar el estado de la firma."
    : "La firma pendiente no se puede redirigir en este momento.";
  const reason = !open ? "La solicitud ya no está abierta en Identidad y firma."
    : !supported ? "El cambio de IMEI con nueva firma está disponible solo para iPhone."
    : unresolvedDispatch ? "Hay un envío de firma en curso o pendiente de conciliación."
    : correctionPending && !signedArchivedSource ? "Error técnico: requiere revisión. No hay un contrato firmado verificable para regenerar."
    : canResendSignature ? null
    : signature.status === "TECHNICAL_ERROR" ? "Error técnico: requiere revisión. No hay un contrato firmado verificable para regenerar."
    : !signature.processUuid ? "La solicitud aún no tiene una firma para reemplazar."
    : signature.status === "PENDING" ? "La firma sigue en curso. Consulta su estado antes de cambiar el IMEI."
    : null;
  return { preSettlementApprovalCreditId: null, canChangeImei, canFinalizeImei: false, canConfirmReplacement: false,
    // Draft correction first moves the saved application back through its
    // signing gates. Correction alone is not evidence of provider dispatch.
    canDispatchSignatureWithImei: false,
    canUpdateContact, canSendSignature: false, canResendSignature,
    canRedirectPendingSignature, pendingSignatureRedirectReason, reason,
    signatureReason: !open ? "La solicitud ya no está abierta en Identidad y firma."
      : canRedirectPendingSignature ? null
      : !supported && redirectableSignature ? pendingSignatureRedirectReason
      : !supported ? "Esta gestión de FirmaSeguro está disponible por ahora para iPhone."
      : unresolvedDispatch ? "Hay un envío de firma en curso o pendiente de conciliación."
      : correctionPending && !signedArchivedSource
        ? "Error técnico: requiere revisión. No hay un contrato firmado verificable para regenerar."
      : canResendSignature ? null
      : signature.status === "TECHNICAL_ERROR" ? "Error técnico: requiere revisión. La firma vigente no pudo verificarse."
      : signature.status === "PENDING" ? "La firma sigue en curso. Consulta su estado antes de enviar otra."
      : null };
}

const CREDIT_DETAIL = `SELECT credit."id",credit."folio",
  COALESCE(NULLIF(BTRIM(sadmin."numeroCredito"),''),credit."folio") AS "visibleNumber",
  credit."clienteNombre",credit."clienteDocumento",credit."clienteTelefono",credit."clienteCorreo",
  credit."estado",credit."imei",credit."referenciaEquipo",credit."equipoMarca",credit."equipoModelo",
  credit."contratoSnapshot",credit."createdAt",credit."updatedAt",
  EXISTS (SELECT 1 FROM "LiquidacionAliadoCredito" paid WHERE paid."creditoId"=credit."id") AS "hasAllySettlement",
   EXISTS (SELECT 1 FROM "CreditoBorrador" draft WHERE draft."creditoId"=credit."id"
     AND draft."estado"='CERRADO' AND draft."closedReason"='FINALIZADA') AS "hasFinishedDraft",
  EXISTS (SELECT 1 FROM "CreditApprovalReview" review
    JOIN "CreditApprovalPolicy" policy ON policy."id"=1
    JOIN "Sede" site ON site."id"=credit."sedeId"
    JOIN "Aliado" ally ON ally."id"=site."aliadoId"
    WHERE review."creditoId"=credit."id" AND review."status" IN ('PENDING','APPROVED')
      AND credit."createdAt">=policy."activatedAt"
      AND UPPER(BTRIM(COALESCE(ally."codigo",'')))<>'FINSERPAY'
      AND NOT (COALESCE(credit."equalityService",'')='IMPORTACION_MASIVA'
        AND COALESCE(credit."contratoSnapshot" #>> '{origen,tipo}','')='IMPORTACION_MASIVA')) AS "hasApprovalReview"
  FROM "Credito" credit
  LEFT JOIN "CreditSadminRegistration" sadmin ON sadmin."creditoId"=credit."id" AND sadmin."numeroCreditoConfirmado"
  WHERE credit."id"=$1 LIMIT 1`;
async function readOperationalDraft(db: Database, id: number) {
  const { aucoRequestJoin, hasAucoRequests } = await import("@/lib/auco/solicitud-state");
  return db.$queryRawUnsafe<DraftRow[]>(`SELECT draft."id",draft."estado",draft."currentStep",draft."clienteNombre",
  draft."clienteDocumento",draft."clienteTelefono",draft."payload"->>'clienteCorreo' AS "clienteCorreo",
  draft."imei",draft."plataforma",draft."payload",draft."createdAt",draft."updatedAt",draft."expiresAt",
  auco.phase AS "aucoPhase", auco."hasDocument", auco.issue AS "aucoIssue",
  auco."updatedAt" AS "aucoUpdatedAt", (to_jsonb(draft)->>'withdrawalRequestedAt') IS NOT NULL AS "withdrawalPending"
  FROM "CreditoBorrador" draft
  ${aucoRequestJoin(await hasAucoRequests(db), "draft", true)}
  WHERE draft."id"=$1 AND draft."estado"='ABIERTO'
    AND draft."creditoId" IS NULL AND draft."currentStep" IN (3,4,5)
    AND COALESCE(draft."expiresAt",draft."createdAt"+INTERVAL '15 days')>CURRENT_TIMESTAMP LIMIT 1`, id);
}
const SIGNATURES = `SELECT "id","processUuid","status","draftPayload","requestPayload","lastError",
  (LEFT(COALESCE("signedDocumentBase64",''),7)='JVBERi0') AS "hasSignedDocument",
  "createdAt","completedAt","supersededAt"
  FROM "FirmaSeguroProcess" WHERE %KEY%=$1 %CREDIT_FILTER%
  ORDER BY "createdAt" DESC,"id" DESC LIMIT 12`;

export async function getOperationalCase(kindValue: unknown, idValue: unknown, db: Database = prisma): Promise<OperationalCaseDetail> {
  const { kind, id } = operationalCaseIdentity(kindValue, idValue);
  const rows = kind === "CREDIT"
    ? await db.$queryRawUnsafe<CreditRow[]>(CREDIT_DETAIL, id)
    : await readOperationalDraft(db, id);
  if (!rows[0]) throw new OperationalCaseReadError("CASE_NOT_FOUND", "Expediente no encontrado.", 404);
  const summary = kind === "CREDIT" ? creditSummary(rows[0] as CreditRow) : draftSummary(rows[0] as DraftRow);
  const aucoCredit = kind === "CREDIT" &&
    record(record((rows[0] as CreditRow).contratoSnapshot).firma).proveedorDigital === "AUCO"
    ? rows[0] as CreditRow : null;
  const draftPhase = kind === "DRAFT" ? (rows[0] as DraftRow).aucoPhase ?? null : null;
  const signatures = aucoCredit || draftPhase !== null ? [] : await db.$queryRawUnsafe<SignatureRow[]>(SIGNATURES
    .replace("%KEY%", kind === "CREDIT" ? '"creditoId"' : '"draftId"')
    .replace("%CREDIT_FILTER%", kind === "CREDIT" ? "" : 'AND "creditoId" IS NULL'), id);
  const signature = signatureDetail(signatures, summary);
  const timeline = signatureTimeline(signatures);
  if (draftPhase !== null) {
    signature.provider = "AUCO";
    signature.rawStatus = draftPhase;
    const draft = rows[0] as DraftRow;
    signature.aucoStage = draft.hasDocument || ["SIGN_RESERVED","SIGN_PENDING","SIGNED"].includes(draftPhase)
      ? "SIGNATURE" : "FACE";
    signature.aucoIssue = draft.aucoIssue ?? null;
    if (draft.withdrawalPending) signature.withdrawalPending=true;
    if (draft.aucoUpdatedAt) signature.aucoUpdatedAt=iso(draft.aucoUpdatedAt) ?? undefined;
    signature.status = ["READY", "SHARED", "FACE_RESERVED", "FACE_PENDING", "FACE_APPROVED",
      "SIGN_RESERVED", "SIGN_PENDING"].includes(draftPhase) ? "PENDING" : "TECHNICAL_ERROR";
    if (draftPhase === "SIGNED") {
      const { readRequestAucoSignature } = await import("@/lib/approval-request-auco-pdf");
      const verified = await readRequestAucoSignature(db, { source: "DRAFT", entityId: id }).catch(() => null);
      if (verified) {
        signature.status = "SIGNED";
        signature.signedAt = verified.signedAt.toISOString();
        timeline.push({ id: `auco:${id}:firmada`, at: signature.signedAt,
          label: "Folio firmado en AUCO", detail: null, actor: null, status: "SIGNED" });
      } else {
        signature.rawStatus = "REVIEW";
      }
    }
  }
  if (aucoCredit) {
    signature.provider = "AUCO";
    const { readAucoCreditDocument } = await import("@/lib/auco/credit-close");
    const document = await readAucoCreditDocument(aucoCredit, db);
    signature.status = document ? "SIGNED" : "TECHNICAL_ERROR";
    if (document) {
      signature.rawStatus = "SIGNED";
      signature.processUuid = document.processUuid;
      signature.signedAt = document.completedAt.toISOString();
      timeline.push({ id: `auco:${id}:firmada`, at: signature.signedAt,
        label: "Folio firmado en AUCO", detail: null, actor: null, status: "SIGNED" });
    }
  }
  let replacement: ReplacementRow | null = null;
  let enrollmentReviewId: string | null = null;
  let versions: ContractVersionRow[] = [];
  let originalSourceSigned = false;
  let approvalReissuePending = false;
  let initialSignaturePending = false;
  let historicalSignedSource = false;
  let unresolvedDraftDispatch = false;
  let pendingRecipientDelivery: OperationalCaseDetail["pendingRecipientDelivery"] = null;
  if (kind === "CREDIT") {
    const credit = rows[0] as CreditRow;
    if (credit.hasApprovalReview === true && credit.hasAllySettlement !== true) {
      // Missing approval infrastructure fails closed: a second provider request
      // must never race an unobserved pre-settlement reissue.
      approvalReissuePending = !(await relationExists(db, "CreditApprovalReissue"));
      if (!approvalReissuePending) {
        const activeReissue = await optionalQuery<{ blocked: boolean }>(db,
          `SELECT TRUE AS "blocked" FROM "CreditApprovalReissue" WHERE "creditoId"=$1
           AND "status" IN ('PREPARING','DISPATCHING','AWAITING_SIGNATURE','UNCERTAIN') LIMIT 1`, id);
        approvalReissuePending = activeReissue.length > 0;
      }
      if (await relationExists(db, "CreditApprovalInitialSignature")) {
        const initial = await optionalQuery<InitialSignatureRow>(db,
          `SELECT "id"::text,"status","reason","actorName","requestedAt","completedAt"
           FROM "CreditApprovalInitialSignature" WHERE "creditoId"=$1
           ORDER BY "requestedAt" DESC,"id" DESC LIMIT 10`, id);
        initialSignaturePending = initial.some((item) =>
          ["PREPARING","DISPATCHING","AWAITING_SIGNATURE","UNCERTAIN"].includes(item.status));
        for (const item of initial) {
          const at = iso(item.completedAt || item.requestedAt);
          if (!at) continue;
          timeline.push({ id: `firma-inicial:${item.id}`, at,
            label: item.status === "COMPLETED" ? "Primera firma confirmada"
              : ["FAILED_SAFE","UNCERTAIN","TECHNICAL_ERROR"].includes(item.status) ? "Error técnico: requiere revisión"
              : item.status === "AWAITING_SIGNATURE" ? "Primera firma enviada"
              : "Preparando primera firma",
            detail: clean(item.reason), actor: clean(item.actorName), status: item.status });
        }
      }
      if (signature.status === "NOT_SENT") {
        const historical = await optionalQuery<{ signed: boolean }>(db,
          `SELECT EXISTS (SELECT 1 FROM "FirmaSeguroProcess" process
            WHERE (process."creditoId"=$1 OR process."draftId" IN
              (SELECT draft."id" FROM "CreditoBorrador" draft WHERE draft."creditoId"=$1))
              AND LEFT(COALESCE(process."signedDocumentBase64",''),7)='JVBERi0') AS "signed"`, id);
        historicalSignedSource = historical[0]?.signed === true;
      }
    }
    if (await relationExists(db, "ApprovalOperationalContractVersion")) {
      versions = await optionalQuery<ContractVersionRow>(db,
        `SELECT "id"::text,"version","status","replacementId"::text,"previousProcessUuid",
          NULLIF(to_jsonb(versionRow)->>'supersededProcessUuid','') AS "supersededProcessUuid",
          "actorName","reason","previousImei","newImei",
          "newProcessUuid",("requestPayload" IS NOT NULL) AS "hasRequestPayload",
          "sentPhone","sentEmail","requestedAt","lastCheckedAt","completedAt"
         FROM "ApprovalOperationalContractVersion" versionRow WHERE "creditoId"=$1
         ORDER BY "version" DESC LIMIT 15`, id);
      if (versions.length && signature.status === "TECHNICAL_ERROR") {
        const source = await optionalQuery<{ signed: boolean }>(db,
          `SELECT EXISTS (
             SELECT 1 FROM "ApprovalOperationalContractVersion" originalVersion
             JOIN "FirmaSeguroProcess" original
               ON original."processUuid"=originalVersion."previousProcessUuid"
              AND original."creditoId"=originalVersion."creditoId"
             WHERE originalVersion."creditoId"=$1
               AND originalVersion."version"=(SELECT MIN("version") FROM "ApprovalOperationalContractVersion"
                 WHERE "creditoId"=$1)
               AND original."supersededAt" IS NOT NULL
               AND LEFT(COALESCE(original."signedDocumentBase64",''),7)='JVBERi0'
               AND (original."completedAt" IS NOT NULL OR original."status" IN ('SIGNED','COMPLETED'))
               AND original."draftPayload"->'financialTermsSeal' IS NOT NULL
           ) AS "signed"`, id);
        originalSourceSigned = source[0]?.signed === true;
      }
    }
    const activeVersion = versions.find((version) =>
      version.newProcessUuid && version.newProcessUuid === signature.processUuid);
    if (activeVersion) {
      signature.sentPhone = clean(activeVersion.sentPhone) || signature.sentPhone;
      signature.sentEmail = clean(activeVersion.sentEmail) || signature.sentEmail;
    }
    for (const version of versions) {
      const at = iso(version.requestedAt);
      const detail = `Versión ${version.version} · IMEI ${version.previousImei} → ${version.newImei}. ${version.reason}`;
      if (at) timeline.push({ id: `contrato:${version.id}`, at,
        label: ["FAILED_SAFE", "UNCERTAIN", "TECHNICAL_ERROR"].includes(version.status)
          ? "Error técnico: requiere revisión"
          : version.status === "PREPARING" ? "Preparando nueva versión del contrato"
          : version.status === "DISPATCHING" ? "Enviando nueva firma"
          : "Nueva versión de contrato solicitada",
        detail, actor: clean(version.actorName), status: version.status });
      const completedAt = iso(version.completedAt);
      if (completedAt) timeline.push({ id: `contrato:${version.id}:firmado`, at: completedAt,
        label: "Nueva versión firmada", detail: `Versión ${version.version}`,
        actor: null, status: "COMPLETED" });
    }
    const records = await optionalQuery<ReplacementRow>(db,
      `SELECT "id"::text,"status","previousImei","newImei","reason","createdAt"
       FROM "CreditDeviceReplacement" WHERE "creditId"=$1
       ORDER BY CASE WHEN "status" IN ('PENDING_ENROLLMENT','ENROLLMENT_APPROVED') THEN 0 ELSE 1 END,
       "createdAt" DESC LIMIT 1`, id);
    replacement = records[0] || null;
    const events = await optionalQuery<ReplacementEventRow>(db,
      `SELECT event."id"::text,event."eventType",event."actorName",event."createdAt"
       FROM "CreditDeviceReplacementEvent" event
       JOIN "CreditDeviceReplacement" replacement ON replacement."id"=event."replacementId"
       WHERE replacement."creditId"=$1 ORDER BY event."createdAt" DESC LIMIT 25`, id);
    const labels: Record<string, string> = {
      CREATED: "Cambio de IMEI solicitado", ENROLLMENT_APPROVED: "Enrolamiento aprobado",
      COMPLETED: "Cambio de IMEI aplicado", CANCELLED: "Cambio de IMEI cancelado",
    };
    for (const event of events) {
      const at = iso(event.createdAt);
      if (at) timeline.push({ id: `imei:${event.id}`, at,
        label: labels[event.eventType] || "Cambio de IMEI actualizado", detail: null, actor: clean(event.actorName) });
    }
    if (await relationExists(db, "CreditDeviceReplacementRemissionEvent")) {
      const remissionEvents = await optionalQuery<ReplacementRemissionEventRow>(db,
        `SELECT event."id"::text,event."eventType",event."actorName",event."note",event."createdAt"
         FROM "CreditDeviceReplacementRemissionEvent" event
         JOIN "CreditDeviceReplacementRemission" remission ON remission."id"=event."remissionId"
         JOIN "CreditDeviceReplacement" replacement ON replacement."id"=remission."replacementId"
         WHERE replacement."creditId"=$1 ORDER BY event."createdAt" DESC LIMIT 25`, id);
      const remissionLabels: Record<string, string> = {
        REQUESTED: "Nueva remisión firmada solicitada", UPLOADED: "Remisión firmada recibida",
        VERIFIED: "Remisión firmada verificada", REJECTED: "Remisión firmada devuelta",
      };
      for (const event of remissionEvents) {
        const at = iso(event.createdAt);
        if (at) timeline.push({ id: `remision:${event.id}`, at,
          label: remissionLabels[event.eventType] || "Remisión firmada actualizada",
          detail: clean(event.note), actor: clean(event.actorName) });
      }
    }
    const createdAt = iso((rows[0] as CreditRow).createdAt);
    if (createdAt) timeline.push({ id: `credit:${id}`, at: createdAt,
      label: "Crédito registrado", detail: null, actor: null });
  } else {
    if (draftPhase === null && await relationExists(db, "FirmaSeguroDraftDispatch")) {
      const dispatch = await optionalQuery<Array<{ id: string }>[number]>(db,
        `SELECT "id"::text FROM "FirmaSeguroDraftDispatch" WHERE "draftId"=$1
         AND "status" IN ('PREPARING','DISPATCHING','UNCERTAIN') LIMIT 1`, id);
      unresolvedDraftDispatch = dispatch.length > 0;
    }
    if (draftPhase === null && await relationExists(db, "FirmaSeguroRecipientDelivery")) {
      const pendingDeliveries = await optionalQuery<PendingRecipientDeliveryRow>(db,
        `SELECT "id"::text,"status","processUuid","afterContact","reason","actorName","beforeContact"
         FROM "FirmaSeguroRecipientDelivery" WHERE "draftId"=$1 AND "processUuid"=$2
           AND "status" NOT IN ('RESENT','FAILED_SAFE')
         ORDER BY "createdAt" DESC,"id" DESC LIMIT 1`, id, signature.processUuid);
      if (pendingDeliveries[0]) {
        const pending = pendingDeliveries[0];
        const contact = record(pending.afterContact);
        const contactSource = record(pending.beforeContact).source;
        const unverifiedPhoneEdit = ["EDITING", "EDIT_UNCERTAIN"].includes(pending.status)
          && contactSource !== undefined && !["PROVIDER_READBACK", "PORTAL_READBACK"].includes(String(contactSource));
        pendingRecipientDelivery = { id: pending.id, status: pending.status,
          transport: contact.transport === "PORTAL" ? "PORTAL" : "API",
          configuredNotificationChannel: contact.transport === "PORTAL" && contact.configuredNotificationChannel === "WHATSAPP" ? "WHATSAPP" : null,
          processUuid: pending.processUuid, phone: clean(contact.phone), email: clean(contact.email),
          reason: pending.reason, actorName: pending.actorName,
          retryable: !unverifiedPhoneEdit && pending.processUuid === signature.processUuid &&
            ["PREPARING", "EDITING", "RECIPIENT_UPDATED", "RESEND_FAILED", "EDIT_UNCERTAIN"].includes(pending.status) };
        // A notification with no delivery acknowledgement cannot invalidate a
        // completed signature or block a later authorized contract correction.
        unresolvedDraftDispatch ||= signature.status !== "SIGNED" && !pendingRecipientDelivery.retryable;
      }
      if (signature.processUuid) {
        const deliveries = await optionalQuery<RecipientDeliveryContactRow>(db,
          `SELECT delivery."afterContact",receipt."resentAt",receipt."afterContact" AS "resentContact"
           FROM "FirmaSeguroRecipientDelivery" delivery
           LEFT JOIN LATERAL (SELECT previous."resentAt",previous."afterContact"
             FROM "FirmaSeguroRecipientDelivery" previous
             WHERE previous."draftId"=$1 AND previous."processUuid"=$2
               AND previous."status"='RESENT' AND previous."resentAt" IS NOT NULL
             ORDER BY previous."resentAt" DESC,previous."id" DESC LIMIT 1) receipt ON TRUE
           WHERE delivery."draftId"=$1 AND delivery."processUuid"=$2 AND delivery."editedAt" IS NOT NULL
           ORDER BY delivery."editedAt" DESC,delivery."id" DESC LIMIT 1`, id, signature.processUuid);
        if (deliveries[0]) {
          const contact = record(deliveries[0].afterContact);
          signature.sentPhone = clean(contact.phone) || signature.sentPhone;
          signature.sentEmail = clean(contact.email) || signature.sentEmail;
          signature.sentAt = iso(deliveries[0].resentAt) || signature.sentAt;
          const acceptedAt = iso(deliveries[0].resentAt);
          const resentContact = record(deliveries[0].resentContact);
          if (acceptedAt && deliveries[0].resentContact) signature.lastResend = {
            acceptedAt, transport: resentContact.transport === "PORTAL" ? "PORTAL" : "API",
            channel: resentContact.transport === "PORTAL" ? "UNCONFIRMED" : "EMAIL",
            configuredNotificationChannel: resentContact.transport === "PORTAL" && resentContact.configuredNotificationChannel === "WHATSAPP" ? "WHATSAPP" : null,
            phone: clean(resentContact.phone), email: clean(resentContact.email), deliveryStatus: "UNCONFIRMED",
          };
        }
      }
      if (await relationExists(db, "FirmaSeguroRecipientDeliveryEvent")) {
        const deliveryEvents = await optionalQuery<RecipientDeliveryEventRow>(db,
          `SELECT event."id"::text,event."status",event."createdAt",delivery."actorName",delivery."reason",
            delivery."beforeContact",delivery."afterContact"
           FROM "FirmaSeguroRecipientDeliveryEvent" event
           JOIN "FirmaSeguroRecipientDelivery" delivery ON delivery."id"=event."deliveryId"
           WHERE delivery."draftId"=$1 ORDER BY event."createdAt" DESC,event."id" DESC LIMIT 25`, id);
        const deliveryLabels: Record<string, string> = {
          PREPARING: "Preparando reenvío del documento",
          EDITING: "Actualizando destinatario de FirmaSeguro",
          RECIPIENT_UPDATED: "Destinatario de FirmaSeguro actualizado",
          RESENDING: "Reenviando el mismo documento",
          RESENT: "Reenvío por correo aceptado; entrega sin confirmar",
          EDIT_UNCERTAIN: "Cambio de destinatario pendiente de conciliación",
          RESEND_FAILED: "No se pudo reenviar el documento",
          RESEND_UNCERTAIN: "Reenvío pendiente de conciliación",
          FAILED_SAFE: "Reenvío no realizado",
        };
        for (const event of deliveryEvents) {
          const at = iso(event.createdAt);
          if (!at) continue;
          const before = record(event.beforeContact);
          const after = record(event.afterContact);
          const portal = after.transport === "PORTAL";
          const changes = ["phone", "email"].flatMap(field =>
            clean(before[field]) !== clean(after[field])
              ? [`${field === "phone" ? "Celular" : "Correo"}: ${clean(before[field]) || "Sin registro"} → ${clean(after[field]) || "Sin registro"}`]
              : []);
          timeline.push({ id: `firma-destino:${event.id}`, at,
            label: event.status === "RESENT" && portal
              ? after.configuredNotificationChannel === "WHATSAPP"
                ? "Reenvío aceptado por el portal; configuración WhatsApp verificada, entrega sin confirmar"
                : "Reenvío solicitado desde el portal; canal y entrega sin confirmar"
              : (deliveryLabels[event.status] || "Reenvío de FirmaSeguro actualizado") + (portal ? " en el portal" : ""),
            detail: [clean(event.reason), ...changes].filter(Boolean).join(" · ") || null,
            actor: clean(event.actorName), status: event.status });
        }
      }
    }
    const reviews = await optionalQuery<EnrollmentReviewRow>(db,
      `SELECT "id"::text FROM "IphoneEnrollmentReview"
       WHERE "solicitudId"=$1 AND "supersededAt" IS NULL
       ORDER BY "createdAt" DESC,"id" DESC LIMIT 1`, id);
    enrollmentReviewId = reviews[0]?.id || null;
    const events = await optionalQuery<DraftImeiEventRow>(db,
      `SELECT "id"::text,"eventType","actorName","reason","createdAt"
       FROM "SolicitudImeiCorrectionAudit" WHERE "draftId"=$1
       ORDER BY "createdAt" DESC LIMIT 25`, id);
    for (const event of events) {
      const at = iso(event.createdAt);
      if (at) timeline.push({ id: `imei:${event.id}`, at,
        label: event.eventType === "REISSUED" ? "Nueva firma enviada" : "IMEI corregido",
        detail: clean(event.reason), actor: clean(event.actorName) });
    }
    if (await relationExists(db, "SolicitudNombreCorrectionAudit")) {
      const nameEvents = await optionalQuery<Array<{
        id: string; eventType: string; previousName: string; newName: string;
        reason: string; actorName: string; createdAt: Date | string;
      }>[number]>(db,
        `SELECT "id"::text,"eventType","previousName","newName","reason","actorName","createdAt"
         FROM "SolicitudNombreCorrectionAudit" WHERE "draftId"=$1
         ORDER BY "createdAt" DESC LIMIT 25`, id);
      for (const event of nameEvents) {
        const at = iso(event.createdAt);
        if (!at) continue;
        timeline.push({ id: `identidad:${event.id}`, at,
          label: event.eventType === "REISSUED"
            ? "Contrato corregido enviado para nueva firma"
            : "Identidad corregida; nueva firma requerida",
          detail: event.eventType === "CORRECTED"
            ? `${event.previousName} → ${event.newName} · ${event.reason}` : null,
          actor: clean(event.actorName) });
      }
    }
    const createdAt = iso((rows[0] as DraftRow).createdAt);
    if (createdAt) timeline.push({ id: `draft:${id}`, at: createdAt,
      label: "Solicitud registrada", detail: null, actor: null });
  }
  const operationalEvents = await relationExists(db, "ApprovalOperationalAction")
    ? await optionalQuery<OperationalActionRow>(db,
      `SELECT "id"::text,"eventType","actorName","reason","status","evidenceSha256",
         "previousImei","newImei","createdAt"
       FROM "ApprovalOperationalAction" WHERE "targetKind"=$1 AND "targetId"=$2
       ORDER BY "createdAt" DESC LIMIT 25`, kind, id)
    : [];
  for (const event of operationalEvents) {
    const at = iso(event.createdAt);
    if (!at) continue;
    const label = event.eventType === "CONTACT_UPDATED" ? event.status === "DATA_CORRECTED" ? "Datos corregidos"
      : event.status === "FINANCIAL_CORRECTED" ? "Condiciones corregidas"
      : event.status === "EVIDENCE_CORRECTED" ? "Evidencia corregida" : "Contacto actualizado"
      : event.eventType === "SIGNATURE_STATUS_CHECKED" ? "Consulta del estado de FirmaSeguro"
      : event.eventType === "SIGNATURE_REQUESTED" ? "Preparación de nueva firma"
      : event.eventType === "IMEI_APPLIED" ? "Cambio de IMEI aplicado"
      : event.eventType === "IMEI_CORRECTED" ? "IMEI corregido"
      : event.eventType === "IMEI_REQUESTED" ? "Cambio de IMEI solicitado"
      : "Gestión del expediente";
    const imeiChange = event.previousImei && event.newImei
      ? `IMEI ${event.previousImei} → ${event.newImei}` : null;
    timeline.push({ id: `operativo:${event.id}`, at, label,
      detail: [clean(event.reason), imeiChange].filter(Boolean).join(" · ") || null,
      actor: clean(event.actorName), status: clean(event.status),
      evidenceHref: event.evidenceSha256 ? `/api/aprobaciones/operativo/evidencia/${event.id}` : null });
  }
  timeline.sort((a, b) => b.at.localeCompare(a.at));
  const latestOperationalVersion = kind === "CREDIT" ? versions[0] : null;
  const pendingVersion = latestOperationalVersion && (
    ["PREPARING", "DISPATCHING", "AWAITING_SIGNATURE", "UNCERTAIN"].includes(latestOperationalVersion.status)
    || (latestOperationalVersion.status === "FAILED_SAFE" && latestOperationalVersion.replacementId
      && !latestOperationalVersion.newProcessUuid && !latestOperationalVersion.supersededProcessUuid
      && !latestOperationalVersion.hasRequestPayload)
  ) ? latestOperationalVersion : null;
  const remission = replacement ? await getReplacementRemission(replacement.id, db) : null;
  return {
    ...summary, signature, enrollmentReviewId,
    ...(kind === "DRAFT" ? { pendingRecipientDelivery } : {}),
    requiresEnrollmentReapproval: Boolean(enrollmentReviewId),
    pendingVersion: pendingVersion ? {
      id: pendingVersion.id, status: pendingVersion.status,
      replacementId: pendingVersion.replacementId,
      previousProcessUuid: pendingVersion.previousProcessUuid,
      newProcessUuid: pendingVersion.newProcessUuid,
    } : null,
    replacement: replacement ? { ...replacement, createdAt: iso(replacement.createdAt) || "" } : null,
    remission,
    timeline: timeline.slice(0, 30),
    capabilities: kind === "CREDIT"
      ? creditCapabilities(rows[0] as CreditRow, signature, replacement, pendingVersion,
          versions[0] || null, signatures, versions, originalSourceSigned, remission,
          approvalReissuePending, initialSignaturePending, historicalSignedSource)
      : draftCapabilities(rows[0] as DraftRow, signature, signatures, unresolvedDraftDispatch, pendingRecipientDelivery),
  };
}
