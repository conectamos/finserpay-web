import type { DataCreditoIdentity } from "@/lib/datacredito/identity";
import { getColombiaDepartmentLabel } from "@/lib/colombia-locations";
import type { VerifiedAucoContract } from "@/lib/auco/credit-close";
import { CREDIT_CLIENT_REDACTED_FIELDS, type CreditClientRedactedField } from "@/lib/credit-client-data-visibility";
import type { CreditRiskAuthorization } from "@/lib/datacredito/risk-exception";
import { FirmaSeguroFullNameIdentityError, readFirmaSeguroFullNameIdentity } from "@/lib/datacredito/firmaseguro-identity";
import { requireDraftImeiConfirmation } from "@/lib/credit-imei-confirmation-storage";
import { ImeiConfirmationError } from "@/lib/credit-imei-confirmation";
import { firmaSeguroFullNameIdentityFromValidation } from "@/lib/datacredito/firmaseguro-identity-server";
import { getScopedDataCreditoQueryIdentity, getDataCreditoCustomerIdentityForDisplay, enforceDataCreditoCustomerIdentity } from "@/lib/datacredito/customer-identity";
import { createHash } from "node:crypto";
import { resolveCreditSellerDisplay } from "@/lib/credit-assigned-seller";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import {
  assertSecondCreditEligibility,
  ensureSecondCreditAuthorizationSchema,
  SecondCreditAuthorizationError,
} from "@/lib/second-credit-authorization";
import { after, NextResponse } from "next/server";
import { readMassCreditComponents } from "@/lib/mass-credit-financial-components";
import type { Prisma } from "@/app/generated/prisma/client";
import { getSessionUser } from "@/lib/auth";
import { getSellerSessionUser } from "@/lib/seller-auth";
import prisma from "@/lib/prisma";
import { sendDaptaWelcome } from "@/lib/dapta-welcome";
import { enqueueCreditWelcomeVoice, ensureCreditWelcomeVoiceSchema } from "@/lib/credit-welcome-voice-store";
import { creditNumberSearchWhere, getCreditDisplayNumbers, withCreditDisplayNumber } from "@/lib/credit-display-number-server";
import {
  calculateFinancedBalance,
  DEFAULT_CREDIT_INSTALLMENTS,
  extendDays,
  generateCreditFolio,
  generatePagareNumber,
  generatePaymentReference,
  getCreditClosureReadiness,
  resolveActivationFirstPaymentDate,
  hasDuplicateEvidenceValues,
  normalizeCreditDevicePlatform,
  resolveCreditEquipmentPlatform,
  normalizeCreditInstallmentLimit,
  normalizeCreditInstallments,
  normalizePaymentFrequency,
  parseCreditInstallmentSelection,
  resolveCreditPaymentSummary,
  resolveCreditState,
  resolveRequiredInitialPaymentByPlatform,
  sanitizeDeviceValue,
  sanitizeImageDataUrl,
  sanitizeSearch,
  sanitizeText,
  sanitizeVideoDataUrl,
  toNullableDate,
  toNumber,
  validateIphoneInstallmentLimit,
} from "@/lib/credit-factory";
import { validateCreditContactPhones } from "@/lib/credit-contact-phones";
import { composeCreditClientName } from "@/lib/credit-client-name";
import { extractCreditFactorySnapshotDetails } from "@/lib/credit-factory-snapshot";
import {
  ARES_COMMERCIAL_AMORTIZATION_VERSION,
  calculateFrenchAmortization,
} from "@/lib/credit-amortization";
import {
  CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE,
  CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_MESSAGE,
  hasCurrentCreditOriginationTerms,
} from "@/lib/credit-current-origination-terms";
import { validateCreditClientForm } from "@/lib/credit-client-validation";
import {
  resolveCreditPolicyFinancialSettings,
  type ResolvedCreditPolicyFinancialSettings,
} from "@/lib/credit-policy-financial-settings";
import {
  createFinancingTermsSeal,
  readFinancingTermsSeal,
  type FinancingTermsSeal,
} from "@/lib/credit-amortization-contract";
import { readSignedCreditAuthorizationChecklist } from "@/lib/credit-authorizations";
import { buildCreditAuthorizationEvidence, persistCreditHolderAuthorization, type CreditAuthorizationEvidence } from "@/lib/credit-authorizations-storage";
import {
  buildSignedCreditClosePayload,
  resolveSignedCreditPolicyFinancialSettings,
} from "@/lib/signed-credit-close";
import {
  ensureCreditAmortizationSchema,
  persistCreditAmortization,
  type CreditAmortizationDbClient,
} from "@/lib/credit-amortization-storage";
import {
  getEqualityDeviceMeta,
  getPayloadSummary,
  type EqualityDeliveryStatus,
} from "@/lib/equality-device-meta";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { calculateCreditEarlyPayoff } from "@/lib/credit-early-payoff";
import {
  activateEqualityFinancingService,
  isEqualityApiError,
  isEqualityConfigured,
  queryEqualityDevices,
  uploadEqualityInventoryDevice,
} from "@/lib/equality-zero-touch";
import { getEffectiveCreditSettings } from "@/lib/credit-settings";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { sanitizeIphoneDeliveryEvidenceDataUrl } from "@/lib/iphone-delivery-evidence";
import {
  findEquipmentCatalogItem,
  findEquipmentCatalogItemById,
} from "@/lib/equipment-catalog";
import { isAdminRole } from "@/lib/roles";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { buildCreditAccessWhere } from "@/lib/credit-route-lookup";
import {
  getFirmaSeguroProcessByUuid,
  getLatestFirmaSeguroProcessByDraft,
  hasFirmaSeguroDraftWorkflowStarted,
  tryAcquireSolicitudOperationLock,
} from "@/lib/firmaseguro-storage";
import {
  linkFirmaSeguroProcessForCredit,
  markCreditoFirmaSeguroCompleted,
  refreshFirmaSeguroProcess,
} from "@/lib/firmaseguro-credit";
import {
  buildVeriffSnapshot,
  getVeriffValidationById,
  isVeriffApproved,
  linkVeriffValidationToCredit,
  lockVeriffDraftAttempts,
  type VeriffValidationRow,
} from "@/lib/veriff-storage";
import { canAccessVeriffValidation } from "@/lib/veriff-access";
import {
  extractVeriffIdentityData,
  extractVeriffIdentityDocumentEvidence,
  getVeriffPublicSummary,
  isVeriffRequired,
} from "@/lib/veriff";
import {
  compareDataCreditoVeriffIdentityEvidence,
  getDataCreditoVeriffIdentityRejectionCode,
} from "@/lib/veriff-identity";
import { rejectVeriffDraftForIdentityFailure } from "@/lib/veriff-retry-policy";
import {
  allowsDataCreditoNonProductionProvider,
  getDataCreditoPublicConfig,
} from "@/lib/datacredito";
import {
  classifyDataCreditoAssessmentForCredit,
  claimDataCreditoAssessment,
  consumeDataCreditoAssessment,
  getApprovedDataCreditoAssessmentForCredit,
  isDataCreditoAuditConfigured,
  releaseDataCreditoAssessment,
  type DataCreditoAssessmentMatchInput,
  type DataCreditoAssessmentRow,
} from "@/lib/datacredito/storage";
import {
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT,
  resolveDataCreditoOfferFinancingTerms,
} from "@/lib/datacredito/policy";
import { resolveDataCreditoManualCreditLimit } from "@/lib/datacredito/manual-credit-limits";
import {
  ActiveSolicitudConflictError,
  completeSolicitudForCredit,
  ensureSolicitudSchema,
  getActiveSolicitudCreditContext,
  reserveSolicitudForIdentity,
  SolicitudWithdrawalError,
} from "@/lib/solicitudes-storage";
import {
  CreditDeviceReplacementError,
  ensureCreditDeviceReplacementSchema,
  lockCreditDeviceReplacementImeiForCreditCreation,
} from "@/lib/credit-device-replacement-storage";
import {
  canOperateSolicitud as canOperateSolicitudContext,
  canActAsAllySalesAdmin,
  canOriginateSolicitud,
} from "@/lib/solicitud-operation-access";
import { getIphoneEnrollmentReviewForSolicitud } from "@/lib/iphone-enrollment-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOW_TEST_CREDIT_CLOSE_WITHOUT_DELIVERY_VALIDATION = false;

class VeriffValidationSupersededError extends Error {
  readonly code = "DATACREDITO_VERIFF_ATTEMPT_SUPERSEDED";
  readonly status = 409;

  constructor() {
    super(
      "Esta validación facial fue reemplazada por un intento más reciente. Retoma la validación vigente antes de finalizar."
    );
    this.name = "VeriffValidationSupersededError";
  }
}

class VeriffValidationFinalizationError extends Error {
  readonly status = 409;

  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean
  ) {
    super(message);
    this.name = "VeriffValidationFinalizationError";
  }
}

class AucoFinalizationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "AucoFinalizationError";
  }
}

class FirmaSeguroFinalizationError extends Error {
  readonly status = 409;

  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "FirmaSeguroFinalizationError";
  }
}

type FinalizedSolicitudCreditContext = {
  id: number;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  aliadoId: number | null;
  clienteDocumento: string | null;
  imei: string | null;
  plataforma: string | null;
  dataCreditoAssessmentId: string | null;
  creditoId: number;
};

async function getFinalizedSolicitudCreditContext(solicitudId: number) {
  await ensureSolicitudSchema();
  const rows = await prisma.$queryRawUnsafe<FinalizedSolicitudCreditContext[]>(
    `
      SELECT draft."id", draft."usuarioId", draft."vendedorId", draft."sedeId",
        sede."aliadoId", draft."clienteDocumento", draft."imei",
        COALESCE(
          NULLIF(draft."plataforma", ''),
          NULLIF(draft."payload"->>'plataformaDispositivo', '')
        ) AS "plataforma",
        COALESCE(
          draft."dataCreditoAssessmentId"::text,
          NULLIF(draft."payload"->>'dataCreditoAssessmentId', '')
        ) AS "dataCreditoAssessmentId",
        draft."creditoId"
      FROM "CreditoBorrador" draft
      LEFT JOIN "Sede" sede ON sede."id" = draft."sedeId"
      WHERE draft."id" = $1
        AND draft."estado" = 'CERRADO'
        AND draft."closedReason" = 'FINALIZADA'
        AND draft."creditoId" IS NOT NULL
      LIMIT 1
    `,
    solicitudId
  );

  return rows[0] || null;
}

function hashImageDataUrl(value: string) {
  if (!value) {
    return null;
  }

  const payload = value.slice(value.indexOf(",") + 1);

  return createHash("sha256")
    .update(Buffer.from(payload, "base64"))
    .digest("hex");
}

function roundCurrency(value: number) {
  return Math.round(Number(value || 0) * 100) / 100;
}

const CONTRACT_TEMPLATE_TITLE =
  "CONTRATO DE FINANCIACION DE EQUIPO MOVIL, AUTORIZACION DE TRATAMIENTO DE DATOS Y USO DE HERRAMIENTAS TECNOLOGICAS";
const CONTRACT_CLAUSE_LABELS = [
  "1. OBJETO",
  "2. CONDICIONES DEL CREDITO",
  "3. NATURALEZA DEL CONTRATO",
  "4. AUTORIZACION DE TRATAMIENTO DE DATOS",
  "5. AUTORIZACION DE HERRAMIENTAS TECNOLOGICAS",
  "6. DECLARACIONES DEL DEUDOR",
  "7. MERITO EJECUTIVO",
  "8. FIRMA ELECTRONICA",
  "9. JURISDICCION",
  "10. ACEPTACION",
];
const PAGARE_TEMPLATE_TITLE = "PAGARE";
const PAGARE_CLAUSE_LABELS = [
  "1. FORMA DE PAGO",
  "2. VENCIMIENTO ANTICIPADO",
  "3. INTERESES",
  "4. MERITO EJECUTIVO",
  "5. RENUNCIA A REQUERIMIENTOS",
  "6. GASTOS DE COBRANZA",
  "7. FIRMA ELECTRONICA",
  "8. LUGAR DE CUMPLIMIENTO",
  "9. FECHA DE EMISION",
];
const INSTRUCTION_LETTER_TITLE = "CARTA DE INSTRUCCIONES PARA DILIGENCIAMIENTO DE PAGARE";
const INSTRUCTION_LETTER_CLAUSE_LABELS = [
  "1. VALOR",
  "2. FECHAS",
  "3. VENCIMIENTO ANTICIPADO",
  "4. ESPACIOS EN BLANCO",
  "5. USO JUDICIAL",
  "6. IRREVOCABILIDAD",
  "7. ACEPTACION ELECTRONICA",
  "8. FECHA",
];
const DATA_AUTHORIZATION_TITLE =
  "AUTORIZACION PARA EL TRATAMIENTO DE DATOS PERSONALES";
const DATA_AUTHORIZATION_CLAUSE_LABELS = [
  "1. FINALIDAD DEL TRATAMIENTO",
  "2. DATOS TRATADOS",
  "3. CENTRALES DE RIESGO",
  "4. DERECHOS DEL TITULAR",
  "5. MEDIDAS DE SEGURIDAD",
  "6. TRANSFERENCIA Y TRANSMISION",
  "7. VIGENCIA",
  "8. ACEPTACION ELECTRONICA",
  "9. FECHA DE AUTORIZACION",
];

function documentDigits(value: unknown) {
  return sanitizeText(value).replace(/\D/g, "");
}

function documentKey(value: unknown) {
  return sanitizeText(value)
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase();
}

function documentValuesMatch(left: unknown, right: unknown) {
  const leftKey = documentKey(left);
  const rightKey = documentKey(right);

  if (!leftKey || !rightKey) {
    return false;
  }

  if (leftKey === rightKey) {
    return true;
  }

  const leftDigits = documentDigits(left);
  const rightDigits = documentDigits(right);

  return Boolean(leftDigits && rightDigits && leftDigits === rightDigits);
}

type CreditCreateBody = {
  clienteCiudad?: string;
  clienteCorreo?: string;
  clienteDepartamento?: string;
  clienteDireccion?: string;
  clienteDocumento?: string;
  clienteFechaExpedicion?: string;
  clienteFechaNacimiento?: string;
  clienteGenero?: string;
  clienteEstadoCivil?: string;
  clienteEstrato?: string;
  clienteNombre?: string;
  clientePrimerApellido?: string;
  clientePrimerNombre?: string;
  clienteSegundoApellido?: string;
  clienteTelefono?: string;
  clienteTipoDocumento?: string;
  referenciaFamiliar1Nombre?: string;
  referenciaFamiliar1Parentesco?: string;
  referenciaFamiliar1Telefono?: string;
  referenciaFamiliar2Nombre?: string;
  referenciaFamiliar2Parentesco?: string;
  referenciaFamiliar2Telefono?: string;
  autorizacionDatosAceptada?: boolean;
  autorizacionesTitular?: unknown;
  cartaAceptada?: boolean;
  contratoAceptado?: boolean;
  contratoCedulaFrenteCapturedAt?: string;
  contratoCedulaFrenteDataUrl?: string;
  contratoCedulaFrenteSource?: string;
  contratoCedulaRespaldoCapturedAt?: string;
  contratoCedulaRespaldoDataUrl?: string;
  contratoCedulaRespaldoSource?: string;
  contratoFirmaDataUrl?: string;
  contratoFotoDataUrl?: string;
  contratoOtpCanal?: string;
  contratoOtpDestino?: string;
  contratoOtpVerificadoAt?: string;
  contratoSelfieCapturedAt?: string;
  contratoSelfieDataUrl?: string;
  contratoSelfieSource?: string;
  iphoneSelfieCedulaCapturedAt?: string;
  iphoneSelfieCedulaDataUrl?: string;
  iphoneSelfieCedulaSource?: string;
  contratoVideoAprobacionCapturedAt?: string;
  contratoVideoAprobacionDataUrl?: string;
  contratoVideoAprobacionDurationSeconds?: number | string;
  contratoVideoAprobacionSource?: string;
  fotoEntregaCapturedAt?: string;
  fotoEntregaDataUrl?: string;
  fotoEntregaSource?: string;
  fotoRemisionCapturedAt?: string;
  fotoRemisionDataUrl?: string;
  fotoRemisionSource?: string;
  cuotaInicial?: number | string;
  dataCreditoAssessmentId?: string | null;
  creditRiskExceptionId?: string | null;
  solicitudId?: number | string | null;
  deviceUid?: string;
  equipoMarca?: string;
  equipoModelo?: string;
  equipoCatalogoId?: number | string;
  fianzaPorcentaje?: number | string;
  fechaPrimerPago?: string;
  frecuenciaPago?: string;
  firmaSeguroPasoContratos?: boolean;
  firmaSeguroProcessUuid?: string;
  aucoProcessUuid?: string;
  imei?: string;
  montoCredito?: number | string;
  pagareAceptado?: boolean;
  plataformaDispositivo?: string;
  plazoMeses?: number | string;
  referenciaEquipo?: string;
  tasaInteresEa?: number | string;
  valorEquipoTotal?: number | string;
  veriffValidationId?: number | string | null;
};

type PaymentAggregate = {
  abonosCount: number;
  totalAbonado: number;
  ultimoAbonoAt: Date | null;
};

function safeIsoDate(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }

  const parsed = new Date(String(value || ""));

  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

const creditListInclude = {
  usuario: {
    select: {
      id: true,
      nombre: true,
      usuario: true,
    },
  },
  vendedor: {
    select: {
      id: true,
      nombre: true,
      documento: true,
    },
  },
  sede: {
    select: {
      id: true,
      nombre: true,
    },
  },
  amortizacion: {
    select: {
      calculoVersion: true,
      valorFinanciado: true,
      totalInteres: true,
      totalFianza: true,
      totalSeguro: true,
      tasaInteresEaPorcentaje: true,
      fianzaCuotaPorcentaje: true,
      seguroCuotaPorcentaje: true,
      cuotaComercial: true,
      numeroCuotas: true,
      frecuenciaPago: true,
      totalPagar: true,
    },
  },
} satisfies Prisma.CreditoInclude;

const creditListOmit = {
  iphoneSelfieCedulaDataUrl: true,
  fotoEntregaDataUrl: true,
  fotoRemisionDataUrl: true,
} satisfies Prisma.CreditoOmit;

type CreditListItem = Prisma.CreditoGetPayload<{
  include: typeof creditListInclude;
  omit: typeof creditListOmit;
}>;

function extractFamilyReferences(snapshot: unknown) {
  if (typeof snapshot !== "object" || snapshot === null) {
    return [];
  }

  const root = snapshot as Record<string, unknown>;
  const cliente =
    typeof root.cliente === "object" && root.cliente !== null
      ? (root.cliente as Record<string, unknown>)
      : null;
  const references = Array.isArray(cliente?.referenciasFamiliares)
    ? cliente.referenciasFamiliares
    : [];

  return references
    .map((item) => {
      if (typeof item !== "object" || item === null) {
        return null;
      }

      const record = item as Record<string, unknown>;

      return {
        nombre: typeof record.nombre === "string" ? record.nombre : "",
        parentesco:
          typeof record.parentesco === "string" ? record.parentesco : "",
        telefono: typeof record.telefono === "string" ? record.telefono : "",
      };
    })
    .filter(
      (item): item is { nombre: string; parentesco: string; telefono: string } =>
        Boolean(item?.nombre || item?.parentesco || item?.telefono)
    );
}

function readCommercialInstallmentFromSnapshot(snapshot: unknown) {
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    Array.isArray(snapshot)
  ) {
    return null;
  }

  const financiero = (snapshot as Record<string, unknown>).financiero;

  if (
    typeof financiero !== "object" ||
    financiero === null ||
    Array.isArray(financiero)
  ) {
    return null;
  }

  const cuotaComercial = Number(
    (financiero as Record<string, unknown>).cuotaComercial
  );

  return Number.isFinite(cuotaComercial) && cuotaComercial > 0
    ? cuotaComercial
    : null;
}

function resolveCommercialInstallment(item: CreditListItem) {
  // Administrative revisions keep the signed amortization intact. The
  // operational installment must reflect the revised term rather than it.
  if (item.amortizacion && (
    item.amortizacion.numeroCuotas !== item.plazoMeses ||
    item.amortizacion.frecuenciaPago !== item.frecuenciaPago ||
    Math.abs(Number(item.amortizacion.totalPagar) - Number(item.montoCredito)) > 0.01
  )) return Number(item.valorCuota || 0);
  const persistedCommercialInstallment = Number(
    item.amortizacion?.cuotaComercial
  );

  if (
    Number.isFinite(persistedCommercialInstallment) &&
    persistedCommercialInstallment > 0
  ) {
    return persistedCommercialInstallment;
  }

  return (
    readCommercialInstallmentFromSnapshot(item.contratoSnapshot) ??
    Number(item.valorCuota || 0)
  );
}

function serializeCredit(
  item: CreditListItem,
  paymentMap?: Map<number, PaymentAggregate>,
  allowOverdue = false
) {
  const payment = paymentMap?.get(item.id) || {
    abonosCount: 0,
    totalAbonado: 0,
    ultimoAbonoAt: null,
  };
  const paymentSummary = resolveCreditPaymentSummary({
    montoCredito: item.montoCredito,
    cuotaInicial: item.cuotaInicial,
    totalAbonado: payment.totalAbonado,
    abonosCount: payment.abonosCount,
  });
  const paymentPlan = buildCreditPaymentPlan({
    planCapitalVigente: item.planCapitalVigente,
    montoCredito: Number(item.montoCredito || 0),
    valorCuota: Number(item.valorCuota || 0),
    plazoMeses: Number(item.plazoMeses || 1),
    frecuenciaPago: item.frecuenciaPago,
    fechaPrimerPago: item.fechaPrimerPago || item.fechaProximoPago,
    fechaProximoPago: item.fechaProximoPago,
    abonos: payment.totalAbonado > 0 ? [{ valor: payment.totalAbonado }] : [],
    settled: Boolean(item.pazYSalvoEmitidoAt),
  });
  const earlyPayoff = calculateCreditEarlyPayoff({
    allowOverdue,
    contratoSnapshot: item.contratoSnapshot,
    settled: Boolean(item.pazYSalvoEmitidoAt),
    planCapitalVigente: item.planCapitalVigente,
    saldoBaseFinanciado: Number(item.saldoBaseFinanciado || 0),
    montoCredito: Number(item.montoCredito || 0),
    valorInteres: Number(item.valorInteres || 0),
    valorFianza: Number(item.valorFianza || 0),
    valorCuota: Number(item.valorCuota || 0),
    plazoMeses: Number(item.plazoMeses || 1),
    frecuenciaPago: item.frecuenciaPago,
    fechaPrimerPago: item.fechaPrimerPago || item.fechaProximoPago,
    fechaProximoPago: item.fechaProximoPago,
    abonos: payment.totalAbonado > 0 ? [{ valor: payment.totalAbonado }] : [],
  });
  const valorCuotaComercial = resolveCommercialInstallment(item);
  const factorySnapshotDetails = extractCreditFactorySnapshotDetails(
    item.contratoSnapshot,
    { imei: item.imei, deviceUid: item.deviceUid }
  );

  const massComponents = readMassCreditComponents(item.contratoSnapshot, item);
  const identitySnapshot = item.contratoSnapshot && typeof item.contratoSnapshot === "object" && !Array.isArray(item.contratoSnapshot)
    ? item.contratoSnapshot as { dataCreditoIdentity?: { effective?: Partial<DataCreditoIdentity> }; cliente?: { segundoApellido?: unknown } }
    : null;
  const savedIdentity = identitySnapshot?.dataCreditoIdentity?.effective;
  const savedSecondSurname = savedIdentity?.secondSurname ?? identitySnapshot?.cliente?.segundoApellido;


  return {
    ...(massComponents ? { valorSeguro: massComponents.seguro, seguroCuotaPorcentaje: massComponents.seguroCuotaPorcentaje } : {}),
    id: item.id,
    folio: item.folio,
    clienteNombre: item.clienteNombre,
    clientePrimerNombre: item.clientePrimerNombre,
    clientePrimerApellido: item.clientePrimerApellido,
    clienteSegundoApellido: typeof savedSecondSurname === "string" ? savedSecondSurname : null,
    dataCreditoIdentityNameMode: savedIdentity?.nameMode === "FULL_NAME_ONLY" ? "FULL_NAME_ONLY" : null,
    redactedClientFields: [] as CreditClientRedactedField[],
    clienteTipoDocumento: item.clienteTipoDocumento,
    clienteDireccion: item.clienteDireccion,
    clienteDocumento: item.clienteDocumento,
    clienteFechaNacimiento: item.clienteFechaNacimiento?.toISOString() || null,
    clienteFechaExpedicion: item.clienteFechaExpedicion?.toISOString() || null,
    clienteTelefono: item.clienteTelefono,
    clienteCorreo: item.clienteCorreo,
    clienteDepartamento: item.clienteDepartamento,
    clienteCiudad: item.clienteCiudad,
    clienteGenero: item.clienteGenero,
    clienteEstadoCivil: factorySnapshotDetails.clienteEstadoCivil,
    clienteEstrato: factorySnapshotDetails.clienteEstrato,
    imei: item.imei,
    deviceUid: item.deviceUid,
    referenciaEquipo: item.referenciaEquipo,
    equipoMarca: item.equipoMarca,
    equipoModelo: item.equipoModelo,
    plataformaDispositivo:
      factorySnapshotDetails.paso2.plataformaDispositivo,
    resumenFabrica: {
      paso2: factorySnapshotDetails.paso2,
    },
    valorEquipoTotal: item.valorEquipoTotal,
    saldoBaseFinanciado: item.saldoBaseFinanciado,
    montoCredito: item.montoCredito,
    cuotaInicial: item.cuotaInicial,
    plazoMeses: item.plazoMeses,
    frecuenciaPago: item.frecuenciaPago,
    tasaInteresEa: item.tasaInteresEa,
    valorInteres: item.valorInteres,
    fianzaPorcentaje: item.fianzaPorcentaje,
    valorFianza: item.valorFianza,
    valorCuota: item.valorCuota,
    valorCuotaComercial,
    fechaCredito: safeIsoDate(item.fechaCredito) || safeIsoDate(item.createdAt) || "",
    fechaPrimerPago: safeIsoDate(item.fechaPrimerPago),
    fechaProximoPago: safeIsoDate(item.fechaProximoPago),
    referenciaPago: item.referenciaPago,
    estado: item.estado,
    deliverableLabel: item.deliverableLabel,
    deliverableReady: item.deliverableReady,
    equalityState: item.equalityState,
    equalityService: item.equalityService,
    equalityPayload: item.equalityPayload,
    equalityLastCheckAt: safeIsoDate(item.equalityLastCheckAt),
    graceUntil: safeIsoDate(item.graceUntil),
    warrantyUntil: safeIsoDate(item.warrantyUntil),
    bloqueoRobo: item.bloqueoRobo,
    bloqueoRoboAt: safeIsoDate(item.bloqueoRoboAt),
    bloqueoMora: item.bloqueoMora,
    bloqueoMoraAt: safeIsoDate(item.bloqueoMoraAt),
    pazYSalvoEmitidoAt: safeIsoDate(item.pazYSalvoEmitidoAt),
    observacionAdmin: item.observacionAdmin,
    contratoAceptadoAt: safeIsoDate(item.contratoAceptadoAt),
    pagareAceptadoAt: safeIsoDate(item.pagareAceptadoAt),
    contratoIp: item.contratoIp,
    contratoFotoDataUrl: item.contratoFotoDataUrl,
    contratoSelfieDataUrl: item.contratoSelfieDataUrl,
    contratoListo: Boolean(
      item.contratoAceptadoAt &&
        item.contratoFirmaDataUrl &&
        (item.contratoSelfieDataUrl || item.contratoFotoDataUrl) &&
        item.contratoCedulaFrenteDataUrl &&
        item.contratoCedulaRespaldoDataUrl
    ),
    contratoSelfieLista: Boolean(item.contratoSelfieDataUrl || item.contratoFotoDataUrl),
    contratoCedulaLista: Boolean(
      item.contratoCedulaFrenteDataUrl && item.contratoCedulaRespaldoDataUrl
    ),
    contratoOtpCanal: item.contratoOtpCanal,
    contratoOtpDestino: item.contratoOtpDestino,
    contratoOtpVerificadoAt: safeIsoDate(item.contratoOtpVerificadoAt),
    referenciasFamiliares: extractFamilyReferences(item.contratoSnapshot),
    totalAbonado: paymentSummary.totalAbonado,
    saldoPendiente: paymentSummary.saldoPendiente,
    totalRecaudado: paymentSummary.totalRecaudado,
    porcentajeRecaudado: paymentSummary.porcentajeRecaudado,
    estadoPago: paymentPlan.estadoPago,
    liquidacionAnticipada: {
      disponible: earlyPayoff.eligible,
      motivo: earlyPayoff.reason,
      capitalPendiente: earlyPayoff.capitalPendiente,
      condonacion: earlyPayoff.interesFianzaCondonado,
      saldoObligacion: earlyPayoff.saldoObligacion,
    },
    cuotasPagadas: paymentPlan.paidCount,
    cuotasPendientes: paymentPlan.pendingCount,
    cuotasEnMora: paymentPlan.overdueCount,
    abonosCount: paymentSummary.abonosCount,
    ultimoAbonoAt: safeIsoDate(payment.ultimoAbonoAt),
    createdAt: safeIsoDate(item.createdAt) || "",
    updatedAt: safeIsoDate(item.updatedAt) || "",
    usuario: resolveCreditSellerDisplay(item),
    vendedor: item.vendedor
      ? {
          id: item.vendedor.id,
          nombre: item.vendedor.nombre,
          documento: item.vendedor.documento,
        }
      : null,
    sede: {
      id: item.sede?.id || 0,
      nombre: item.sede?.nombre || "Sin sede",
    },
  };
}

function redactCreditForNonAdmin(item: ReturnType<typeof serializeCredit>) {
  return {
    ...item,
    redactedClientFields: [...CREDIT_CLIENT_REDACTED_FIELDS],
    clienteDireccion: null,
    clienteFechaNacimiento: null,
    clienteFechaExpedicion: null,
    clienteCorreo: null,
    clienteGenero: null,
    clienteEstadoCivil: null,
    clienteEstrato: null,
    equalityPayload: null,
    observacionAdmin: null,
    contratoIp: null,
    contratoFotoDataUrl: null,
    contratoSelfieDataUrl: null,
    contratoOtpDestino: null,
    referenciasFamiliares: [],
    usuario: {
      ...item.usuario,
      usuario: "",
    },
    vendedor: item.vendedor
      ? {
          ...item.vendedor,
          documento: "",
        }
      : null,
  };
}

function parseTake(value: string | null) {
  const numeric = Number(value || 15);

  if (!Number.isFinite(numeric)) {
    return 15;
  }

  return Math.max(1, Math.min(50, Math.trunc(numeric)));
}

function parseId(value: string | null) {
  const numeric = Number(value || 0);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

function extractRequestIp(req: Request) {
  const forwarded = req.headers.get("x-forwarded-for");

  if (forwarded) {
    const first = forwarded
      .split(",")
      .map((item) => item.trim())
      .find(Boolean);

    if (first) {
      return first;
    }
  }

  return req.headers.get("x-real-ip") || "No disponible";
}

async function buildPaymentSummaryMap(creditIds: number[]) {
  const map = new Map<number, PaymentAggregate>();
  await ensureCreditAbonoAuditColumns();

  if (!creditIds.length) {
    return map;
  }

  const grouped = await prisma.creditoAbono.groupBy({
    by: ["creditoId"],
    where: {
      creditoId: {
        in: creditIds,
      },
      estado: {
        not: "ANULADO",
      },
    },
    _count: {
      _all: true,
    },
    _sum: {
      valor: true,
    },
    _max: {
      fechaAbono: true,
    },
  });

  for (const item of grouped) {
    map.set(item.creditoId, {
      abonosCount: item._count._all,
      totalAbonado: Number(item._sum.valor || 0),
      ultimoAbonoAt: item._max.fechaAbono || null,
    });
  }

  return map;
}

async function runBusinessSafe<T>(work: () => Promise<T>) {
  try {
    return await work();
  } catch (error) {
    if (isEqualityApiError(error) && [400, 404, 409, 422].includes(error.status)) {
      return error.payload as T;
    }

    throw error;
  }
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const take = parseTake(searchParams.get("take"));
    const admin = isAdminRole(user.rolNombre);
    const adminCentral = admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const sellerSession = admin ? null : await getSellerSessionUser(user);

    const search = sanitizeSearch(searchParams.get("search"));
    const searchDigits = search.replace(/\D/g, "");
    const requestedId = parseId(searchParams.get("id"));
    const requestMode = String(searchParams.get("mode") || "").trim().toLowerCase();
    const paymentsMode = requestMode === "payments" || requestMode === "abonos";
    const supervisor = sellerSession?.tipoPerfil === "SUPERVISOR";
    const supervisorLookupMode = !admin && supervisor && Boolean(search || requestedId);

    if (!admin && !sellerSession) {
      return NextResponse.json(
        { error: "Debes abrir primero el perfil del vendedor" },
        { status: 403 }
      );
    }

    if (paymentsMode && !admin && sellerSession?.tipoPerfil !== "SUPERVISOR") {
      return NextResponse.json(
        { error: "Solo el supervisor o administrador puede buscar creditos para recaudo" },
        { status: 403 }
      );
    }

    if (paymentsMode && !search && !requestedId) {
      return NextResponse.json({
        canAdmin: admin,
        scope: adminCentral ? "global" : "aliado",
        search,
        items: [],
      });
    }

    if (!admin && !supervisor && !search && !requestedId) {
      return NextResponse.json({
        canAdmin: false,
        scope: "vendedor",
        search,
        items: [],
      });
    }

    const scopeWhere: Prisma.CreditoWhereInput =
      admin || paymentsMode || supervisorLookupMode
        ? buildCreditAccessWhere({
            admin,
            adminCentral,
            aliadoId: user.aliadoAccesoId,
            sedeId: user.sedeId,
            sellerSedeId: sellerSession?.sedeId,
            supervisor: paymentsMode || supervisorLookupMode,
          })
        : {
            sedeId: sellerSession!.sedeId,
            vendedorId: sellerSession!.id,
          };
    const searchOr: Prisma.CreditoWhereInput[] = search
      ? [
          { clienteNombre: { contains: search, mode: "insensitive" } },
          { clienteDocumento: { contains: search, mode: "insensitive" } },
          { clienteTelefono: { contains: search, mode: "insensitive" } },
          { clienteDireccion: { contains: search, mode: "insensitive" } },
          creditNumberSearchWhere(search),
          { imei: { contains: search, mode: "insensitive" } },
          { deviceUid: { contains: search, mode: "insensitive" } },
          { referenciaEquipo: { contains: search, mode: "insensitive" } },
          { equipoMarca: { contains: search, mode: "insensitive" } },
          { equipoModelo: { contains: search, mode: "insensitive" } },
          { vendedor: { nombre: { contains: search, mode: "insensitive" } } },
        ]
      : [];

    if (searchDigits.length >= 3 && searchDigits !== search) {
      searchOr.push(
        { clienteDocumento: { contains: searchDigits, mode: "insensitive" } },
        { clienteTelefono: { contains: searchDigits, mode: "insensitive" } },
        { imei: { contains: searchDigits, mode: "insensitive" } },
        { deviceUid: { contains: searchDigits, mode: "insensitive" } }
      );
    }
    const where: Prisma.CreditoWhereInput = requestedId
      ? {
          AND: [
            scopeWhere,
            {
              id: requestedId,
            },
          ],
        }
      : search
        ? {
            AND: [
              scopeWhere,
              {
                OR: searchOr,
              },
            ],
          }
        : scopeWhere;

    const items = await prisma.credito.findMany({
      where,
      include: creditListInclude,
      omit: creditListOmit,
      orderBy: {
        createdAt: "desc",
      },
      take,
    });
    const [paymentMap, displayNumbers] = await Promise.all([
      buildPaymentSummaryMap(items.map((item) => item.id)),
      getCreditDisplayNumbers(items.map((item) => item.id)),
    ]);
    // This projection is attached only to central read responses. Operational
    // serializers, signed terms, commands and payoff calculations remain separate.
    const informativeBalance = adminCentral
      ? (await import("@/lib/credit-informative-balance")).resolveCreditInformativeBalance
      : null;

    return NextResponse.json({
      canAdmin: admin,
      scope: adminCentral
        ? "global"
        : admin || paymentsMode || supervisorLookupMode
          ? "aliado"
          : "vendedor",
      search,
      items: items.map((item) => {
        const canCollect = !/^(ANULAD[OA]|CANCELAD[OA])$/i.test(String(item.estado).trim());
        const serialized = {
          ...withCreditDisplayNumber(serializeCredit(item, paymentMap, adminCentral && paymentsMode && canCollect), displayNumbers),
          numeroSadmin: displayNumbers.get(item.id) || null,
        };
        if (informativeBalance && canCollect) {
          const totalPaid = paymentMap.get(item.id)?.totalAbonado || 0;
          const plan = buildCreditPaymentPlan({
            planCapitalVigente: item.planCapitalVigente,
            montoCredito: Number(item.montoCredito || 0), valorCuota: Number(item.valorCuota || 0),
            plazoMeses: Number(item.plazoMeses || 1), frecuenciaPago: item.frecuenciaPago,
            fechaPrimerPago: item.fechaPrimerPago || item.fechaProximoPago, fechaProximoPago: item.fechaProximoPago,
            abonos: totalPaid > 0 ? [{ valor: totalPaid }] : [], settled: Boolean(item.pazYSalvoEmitidoAt),
          });
          return { ...serialized, desgloseInformativo: informativeBalance({
            contratoSnapshot: item.contratoSnapshot, planCapitalVigente: item.planCapitalVigente,
            montoCredito: Number(item.montoCredito || 0), valorCuota: Number(item.valorCuota || 0), plazoMeses: item.plazoMeses,
            frecuenciaPago: item.frecuenciaPago, saldoBaseFinanciado: Number(item.saldoBaseFinanciado || 0),
            valorEquipoTotal: Number(item.valorEquipoTotal || 0), cuotaInicial: Number(item.cuotaInicial || 0),
            valorFianza: Number(item.valorFianza || 0), valorInteres: Number(item.valorInteres || 0),
            tasaInteresEa: Number(item.tasaInteresEa || 0), fianzaPorcentaje: Number(item.fianzaPorcentaje || 0),
            saldoPendiente: plan.saldoPendiente, totalAbonado: totalPaid,
            amortizacion: item.amortizacion, settled: Boolean(item.pazYSalvoEmitidoAt),
          }) };
        }
        return admin ? serialized : redactCreditForNonAdmin(serialized);
      }),
    });
  } catch (error) {
    console.error("ERROR LISTANDO CREDITOS:", error);
    return NextResponse.json(
      { error: "No se pudieron cargar los creditos" },
      { status: 500 }
    );
  }
}

function dataCreditoRecoveredCreditResponse(
  item: CreditListItem,
  canViewSensitive: boolean,
  warning =
    "El crédito ya había sido creado con esta precalificación. No realices una nueva consulta."
) {
  const serialized = serializeCredit(item);
  return NextResponse.json({
    ok: true,
    recovered: true,
    warning,
    item: canViewSensitive ? serialized : redactCreditForNonAdmin(serialized),
    deliveryStatus: null,
    identityValidation: null,
    equality: null,
  });
}

function finalizedSolicitudRecoveredCreditResponse(
  item: CreditListItem,
  solicitudId: number,
  canViewSensitive: boolean
) {
  const serialized = serializeCredit(item);
  return NextResponse.json({
    ok: true,
    recovered: true,
    warning:
      "El crédito ya había sido finalizado correctamente. No se ejecutaron nuevamente validaciones ni integraciones externas.",
    item: canViewSensitive ? serialized : redactCreditForNonAdmin(serialized),
    deliveryStatus: null,
    solicitud: {
      id: solicitudId,
      estado: "CERRADO",
      creditoId: item.id,
    },
    identityValidation: null,
    equality: null,
  });
}

async function recoverDataCreditoCredit(
  input: DataCreditoAssessmentMatchInput,
  solicitudId: number | null,
  canViewSensitive: boolean
) {
  if (!solicitudId) return null;

  const classification =
    await classifyDataCreditoAssessmentForCredit(input);

  if (classification.status === 'CONSUMED') {
    const created = await prisma.credito.findFirst({
      where: {
        id: classification.creditId,
        usuarioId: input.userId,
        vendedorId: input.sellerId,
        sedeId: input.sedeId,
      },
      include: creditListInclude,
      omit: creditListOmit,
    });

    if (created) {
      await ensureSolicitudSchema();
      const linkedSolicitudId = await prisma.$transaction((transaction) =>
        completeSolicitudForCredit(
          {
            solicitudId,
            assessmentId: input.assessmentId,
            clienteDocumento: input.documentNumber,
            imei: created.imei,
            plataforma: input.platform,
            usuarioId: input.userId,
            vendedorId: input.sellerId,
            sedeId: input.sedeId,
            creditoId: created.id,
          },
          transaction
        )
      );
      if (linkedSolicitudId !== solicitudId) {
        const finalized = await getFinalizedSolicitudCreditContext(solicitudId);
        if (!finalized || finalized.creditoId !== created.id) {
          return null;
        }
      }
      return dataCreditoRecoveredCreditResponse(created, canViewSensitive);
    }
  }

  if (classification.status === 'CONSUMED_ELSEWHERE') {
    return NextResponse.json(
      {
        ok: false,
        code: 'DATACREDITO_ASSESSMENT_CONSUMED_ELSEWHERE',
        error:
          'La consulta vigente ya fue utilizada en otra solicitud. No se realizo una nueva consulta y no se exponen datos del otro credito.',
      },
      { status: 409 }
    );
  }

  if (classification.status === 'IN_PROGRESS') {
    return NextResponse.json(
      {
        ok: false,
        code: 'DATACREDITO_ASSESSMENT_IN_PROGRESS',
        error:
          'La solicitud ya se esta procesando. Espera un momento antes de intentar nuevamente.',
      },
      { status: 409 }
    );
  }

  return null;
}

function withdrawalPendingResponse() {
  return NextResponse.json({
    code: "SOLICITUD_DESISTIMIENTO_PENDIENTE",
    error: "La solicitud está pausada hasta que un analista o Administración Central revise el desistimiento.",
  }, { status: 409 });
}

export async function POST(req: Request) {
  let dataCreditoClaim: {
    assessmentId: string;
    claimToken: string;
  } | null = null;
  let dataCreditoAssessmentMatch: DataCreditoAssessmentMatchInput | null =
    null;
  let creditRiskExceptionClaim: {
    match: DataCreditoAssessmentMatchInput & { solicitudId: number; exceptionId: string; actorUserId: number };
    claimToken: string;
  } | null = null;
  let createdCreditId: number | null = null;
  let canViewSensitiveCredit = false;
  let solicitudOperationLock:
    | Awaited<ReturnType<typeof tryAcquireSolicitudOperationLock>>
    | null = null;

  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    const admin = isAdminRole(user.rolNombre);
    const adminCentral = admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    canViewSensitiveCredit = adminCentral;
    const allySalesAdmin = canActAsAllySalesAdmin(user);
    const sellerSession = admin ? null : await getSellerSessionUser(user);

    if (!canOriginateSolicitud({
      central: adminCentral, admin: allySalesAdmin, userId: user.id,
      viewerAllyId: user.aliadoId, seller: sellerSession,
    })) {
      return NextResponse.json(
        {
          code: "CREDIT_CLOSE_NOT_AUTHORIZED",
          error:
            "Solo el titular comercial de la solicitud o un administrador central de FINSER PAY puede finalizar el crédito.",
        },
        { status: 403 }
      );
    }

    let body: CreditCreateBody;

    try {
      body = (await req.json()) as CreditCreateBody;
    } catch (error) {
      console.error("ERROR LEYENDO EVIDENCIAS DEL CREDITO:", error);

      return NextResponse.json(
        {
          error:
            "Las evidencias del credito llegaron incompletas. Intenta finalizar de nuevo para reenviar las fotos y firma.",
        },
        { status: 413 }
      );
    }

    let authoritativeSignedTerms: FinancingTermsSeal | null = null;
    let hasAuthoritativeSignedIdentity = false;
    const preloadedSolicitudId = parseId(sanitizeText(body.solicitudId));
    const preloadedFirmaSeguroProcessUuid = sanitizeText(
      body.firmaSeguroProcessUuid
    );
    const requestedAucoProcess = sanitizeText(body.aucoProcessUuid);
    let aucoContract: VerifiedAucoContract | null = null;
    const activeDraft = preloadedSolicitudId
      ? await getActiveSolicitudCreditContext(preloadedSolicitudId, false, true)
      : null;
    if (activeDraft?.aucoAssigned) {
      if (!canOperateSolicitudContext({ central: adminCentral, admin: allySalesAdmin, userId: user.id,
        viewerAllyId: user.aliadoId, seller: sellerSession, owner: activeDraft })) {
        return NextResponse.json({ code: "SOLICITUD_NO_AUTORIZADA", error: "Solicitud no autorizada" }, { status: 403 });
      }
      if (!requestedAucoProcess || body.firmaSeguroPasoContratos || preloadedFirmaSeguroProcessUuid ||
          body.veriffValidationId || (body.clienteDocumento && !documentValuesMatch(activeDraft.clienteDocumento, sanitizeText(body.clienteDocumento)))) {
        throw new AucoFinalizationError("AUCO_CURRENT_PROCESS_REQUIRED", "Usa el proceso de AUCO vigente de esta solicitud.");
      }
      const { getAucoEvidenceForDraft } = await import("@/lib/auco/evidence");
      const { verifiedAucoContract } = await import("@/lib/auco/credit-close");
      const evidence = await getAucoEvidenceForDraft(activeDraft.id);
      aucoContract = verifiedAucoContract(evidence, { draftId: activeDraft.id, creditId: null,
        processUuid: requestedAucoProcess, document: activeDraft.clienteDocumento || "", imei: activeDraft.imei || "" });
      if (!evidence || !aucoContract) {
        throw new AucoFinalizationError("AUCO_VERIFIED_CONTRACT_REQUIRED",
          "La identidad y el folio firmado de esta solicitud deben quedar verificados en AUCO antes del cierre.");
      }
      authoritativeSignedTerms = aucoContract.seal;
      hasAuthoritativeSignedIdentity = true;
      body = buildSignedCreditClosePayload(evidence.draftPayload, body as unknown as Record<string, unknown>,
        aucoContract.seal.snapshot as unknown as Record<string, unknown>) as CreditCreateBody;
      // Never interpret a legacy key from the historical snapshot as proof.
      delete body.veriffValidationId;
      delete body.firmaSeguroPasoContratos;
      delete body.firmaSeguroProcessUuid;
      delete body.contratoFirmaDataUrl;
    } else if (requestedAucoProcess && (!preloadedSolicitudId || activeDraft)) {
      throw new AucoFinalizationError("AUCO_ASSIGNMENT_MISMATCH", "Esta solicitud no está vinculada a ese proceso de AUCO.");
    }
    if (
      Boolean(body.firmaSeguroPasoContratos) &&
      preloadedSolicitudId &&
      preloadedFirmaSeguroProcessUuid
    ) {
      const preloadedFirmaSeguroProcess = await getFirmaSeguroProcessByUuid(
        preloadedFirmaSeguroProcessUuid
      );
      const signedPayload =
        preloadedFirmaSeguroProcess?.draftPayload &&
        typeof preloadedFirmaSeguroProcess.draftPayload === "object" &&
        !Array.isArray(preloadedFirmaSeguroProcess.draftPayload)
          ? (preloadedFirmaSeguroProcess.draftPayload as Record<string, unknown>)
          : null;
      const signedSeal = readFinancingTermsSeal(
        signedPayload?.financialTermsSeal
      );
      const completedSignedPayload = Boolean(
        preloadedFirmaSeguroProcess &&
        preloadedFirmaSeguroProcess.draftId === preloadedSolicitudId &&
        !preloadedFirmaSeguroProcess.creditoId &&
        signedPayload &&
        (preloadedFirmaSeguroProcess.completedAt || preloadedFirmaSeguroProcess.signedDocumentBase64)
      );
      if (completedSignedPayload && signedPayload) {
        hasAuthoritativeSignedIdentity = true;
        body = buildSignedCreditClosePayload(
          signedPayload,
          body as unknown as Record<string, unknown>
        ) as CreditCreateBody;
      }
      if (
        preloadedFirmaSeguroProcess &&
        preloadedFirmaSeguroProcess.draftId === preloadedSolicitudId &&
        !preloadedFirmaSeguroProcess.creditoId &&
        signedPayload &&
        signedSeal
      ) {
        authoritativeSignedTerms = signedSeal;
        body = buildSignedCreditClosePayload(
          signedPayload,
          body as unknown as Record<string, unknown>,
          signedSeal.snapshot as unknown as Record<string, unknown>
        ) as CreditCreateBody;
      }
    }

    let clientePrimerNombre = sanitizeText(body.clientePrimerNombre);
    let clientePrimerApellido = sanitizeText(body.clientePrimerApellido);
    let clienteSegundoApellido = sanitizeText(body.clienteSegundoApellido);
    const clienteTipoDocumento = sanitizeText(body.clienteTipoDocumento);
    const clienteDireccion = sanitizeText(body.clienteDireccion);
    const clienteNombre = sanitizeText(body.clienteNombre);
    const clienteDocumento = sanitizeText(body.clienteDocumento);
    const clienteFechaNacimientoValue = sanitizeText(body.clienteFechaNacimiento);
    const clienteFechaExpedicionValue = sanitizeText(body.clienteFechaExpedicion);
    const clienteFechaNacimiento = toNullableDate(clienteFechaNacimientoValue);
    const clienteFechaExpedicion = toNullableDate(clienteFechaExpedicionValue);
    const clienteTelefono = sanitizeText(body.clienteTelefono);
    const clienteCorreo = sanitizeText(body.clienteCorreo);
    const clienteDepartamento = sanitizeText(body.clienteDepartamento);
    const clienteCiudad = sanitizeText(body.clienteCiudad);
    const clienteGenero = sanitizeText(body.clienteGenero);
    const clienteEstadoCivil = sanitizeText(body.clienteEstadoCivil);
    const clienteEstrato = sanitizeText(body.clienteEstrato);
    const requestedSolicitudIdValue = sanitizeText(body.solicitudId);
    const requestedSolicitudId = parseId(requestedSolicitudIdValue);
    if (requestedSolicitudIdValue && !requestedSolicitudId) {
      return NextResponse.json(
        {
          code: "SOLICITUD_INVALIDA",
          error: "El identificador de la solicitud es invalido.",
        },
        { status: 400 }
      );
    }

    if (!adminCentral && !requestedSolicitudId) {
      return NextResponse.json(
        {
          code: "SOLICITUD_REQUERIDA",
          error:
            "Debes continuar una solicitud activa del muro para finalizar el crédito.",
        },
        { status: 409 }
      );
    }

    const solicitudContext = activeDraft;
    if (requestedSolicitudId && !solicitudContext) {
      const finalizedSolicitud =
        await getFinalizedSolicitudCreditContext(requestedSolicitudId);

      if (finalizedSolicitud) {
        const canRecoverFinalizedSolicitud = canOperateSolicitudContext({
          central: adminCentral,
          admin: allySalesAdmin, userId: user.id,
          seller: sellerSession,
          viewerAllyId: user.aliadoId,
          owner: finalizedSolicitud,
        });

        if (!canRecoverFinalizedSolicitud) {
          return NextResponse.json(
            { code: "SOLICITUD_NO_AUTORIZADA", error: "Solicitud no autorizada" },
            { status: 403 }
          );
        }

        if (
          !documentValuesMatch(
            finalizedSolicitud.clienteDocumento,
            clienteDocumento
          )
        ) {
          return NextResponse.json(
            {
              code: "SOLICITUD_DOCUMENTO_DIFERENTE",
              error: "La cedula no corresponde a la solicitud autorizada.",
            },
            { status: 409 }
          );
        }

        const finalizedCredit = await prisma.credito.findUnique({
          where: { id: finalizedSolicitud.creditoId },
          include: creditListInclude,
          omit: creditListOmit,
        });

        if (finalizedCredit) {
          return finalizedSolicitudRecoveredCreditResponse(
            finalizedCredit,
            finalizedSolicitud.id,
            adminCentral
          );
        }
      }

      return NextResponse.json(
        {
          code: "SOLICITUD_NO_DISPONIBLE",
          error: "La solicitud ya no esta disponible para continuar.",
        },
        { status: 409 }
      );
    }
    const canOperateSolicitud =
      !solicitudContext ||
      canOperateSolicitudContext({
        central: adminCentral,
        admin: allySalesAdmin, userId: user.id,
        seller: sellerSession,
        viewerAllyId: user.aliadoId,
        owner: solicitudContext,
      });
    if (!canOperateSolicitud) {
      return NextResponse.json(
        { code: "SOLICITUD_NO_AUTORIZADA", error: "Solicitud no autorizada" },
        { status: 403 }
      );
    }
    if (
      solicitudContext &&
      !documentValuesMatch(solicitudContext.clienteDocumento, clienteDocumento)
    ) {
      return NextResponse.json(
        {
          code: "SOLICITUD_DOCUMENTO_DIFERENTE",
          error: "La cedula no corresponde a la solicitud autorizada.",
        },
        { status: 409 }
      );
    }
    await assertDocumentNotBlacklisted(clienteDocumento);
    const requestedAssessmentId = sanitizeText(body.dataCreditoAssessmentId);
    if (
      solicitudContext?.dataCreditoAssessmentId &&
      requestedAssessmentId &&
      solicitudContext.dataCreditoAssessmentId.toLowerCase() !==
        requestedAssessmentId.toLowerCase()
    ) {
      return NextResponse.json(
        {
          code: "SOLICITUD_DATACREDITO_DIFERENTE",
          error: "La consulta de DataCredito no corresponde a esta solicitud.",
        },
        { status: 409 }
      );
    }
    const creditOwner = solicitudContext
      ? {
          usuarioId: solicitudContext.usuarioId,
          vendedorId: solicitudContext.vendedorId,
          sedeId: solicitudContext.sedeId,
          aliadoId: solicitudContext.aliadoId,
        }
      : {
          usuarioId: user.id,
          vendedorId: sellerSession?.id || null,
          sedeId: user.sedeId,
          aliadoId: user.aliadoId || null,
        };
    const referenciaFamiliar1Nombre = sanitizeText(body.referenciaFamiliar1Nombre);
    const referenciaFamiliar1Parentesco = sanitizeText(
      body.referenciaFamiliar1Parentesco
    );
    const referenciaFamiliar1Telefono = sanitizeText(body.referenciaFamiliar1Telefono);
    const referenciaFamiliar2Nombre = sanitizeText(body.referenciaFamiliar2Nombre);
    const referenciaFamiliar2Parentesco = sanitizeText(
      body.referenciaFamiliar2Parentesco
    );
    const referenciaFamiliar2Telefono = sanitizeText(body.referenciaFamiliar2Telefono);
    const equipoMarca = sanitizeText(body.equipoMarca);
    const equipoModelo = sanitizeText(body.equipoModelo);
    const referenciaEquipo = sanitizeText(
      body.referenciaEquipo || [equipoMarca, equipoModelo].filter(Boolean).join(" ")
    );
    const imei = sanitizeDeviceValue(body.imei || body.deviceUid).replace(/\D/g, "");
    const deviceUid = sanitizeDeviceValue(body.deviceUid || body.imei)
      .replace(/\D/g, "");
    const solicitudImei = String(solicitudContext?.imei || "").replace(/\D/g, "");

    if (imei && deviceUid && imei !== deviceUid) {
      return NextResponse.json(
        {
          code: "IMEI_DEVICE_UID_DIFERENTES",
          error: "El IMEI y el deviceUid deben identificar el mismo equipo.",
        },
        { status: 409 }
      );
    }

    if (
      solicitudImei &&
      (solicitudImei !== imei || solicitudImei !== deviceUid)
    ) {
      return NextResponse.json(
        {
          code: "SOLICITUD_IMEI_DIFERENTE",
          error: "El IMEI no corresponde a la solicitud autorizada.",
        },
        { status: 409 }
      );
    }
    const rawEquipmentCatalogId = body.equipoCatalogoId;
    const hasEquipmentCatalogId =
      rawEquipmentCatalogId !== null &&
      rawEquipmentCatalogId !== undefined &&
      sanitizeText(rawEquipmentCatalogId) !== "";
    const parsedEquipmentCatalogId = Number(rawEquipmentCatalogId);
    const equipoCatalogoId =
      hasEquipmentCatalogId &&
      Number.isInteger(parsedEquipmentCatalogId) &&
      parsedEquipmentCatalogId > 0
        ? parsedEquipmentCatalogId
        : null;

    if (hasEquipmentCatalogId && !equipoCatalogoId) {
      return NextResponse.json(
        {
          code: "INVALID_EQUIPMENT_CATALOG_ID",
          error: "El identificador del equipo de catalogo es invalido.",
        },
        { status: 400 }
      );
    }

    const catalogItem = equipoCatalogoId
      ? await findEquipmentCatalogItemById(equipoCatalogoId)
      : equipoMarca && equipoModelo
        ? await findEquipmentCatalogItem({ marca: equipoMarca, modelo: equipoModelo })
        : null;
    const platformResolution = resolveCreditEquipmentPlatform({
      requestedPlatform: body.plataformaDispositivo,
      equipoMarca,
      equipoModelo,
      catalogItemId: equipoCatalogoId,
      catalogItem,
    });

    if (!platformResolution.ok) {
      return NextResponse.json(
        {
          code: platformResolution.code,
          error: platformResolution.message,
        },
        { status: 400 }
      );
    }

    const plataformaDispositivo = platformResolution.platform;
    const solicitudPlatform = normalizeCreditDevicePlatform(
      solicitudContext?.plataforma
    );

    if (
      solicitudContext?.plataforma &&
      (!solicitudPlatform || solicitudPlatform !== plataformaDispositivo)
    ) {
      return NextResponse.json(
        {
          code: "SOLICITUD_PLATAFORMA_DIFERENTE",
          error:
            "La plataforma del equipo no corresponde a la solicitud autorizada.",
        },
        { status: 409 }
      );
    }

    if (requestedSolicitudId) {
      solicitudOperationLock =
        await tryAcquireSolicitudOperationLock(requestedSolicitudId);
      if (!solicitudOperationLock) {
        return NextResponse.json(
          {
            code: "SOLICITUD_OPERACION_EN_PROCESO",
            error:
              "La solicitud ya se está procesando. Intenta nuevamente en unos segundos.",
            retryable: true,
          },
          { status: 409, headers: { "Retry-After": "2" } }
        );
      }

      const lockedSolicitud =
        await getActiveSolicitudCreditContext(requestedSolicitudId, false, true);
      if (
        !lockedSolicitud ||
        !canOperateSolicitudContext({
          central: adminCentral,
          admin: allySalesAdmin, userId: user.id,
          seller: sellerSession,
          viewerAllyId: user.aliadoId,
          owner: lockedSolicitud,
        })
      ) {
        return NextResponse.json(
          {
            code: "SOLICITUD_NO_DISPONIBLE",
            error: "La solicitud ya no está disponible para finalizar.",
          },
          { status: 409 }
        );
      }
      if (lockedSolicitud.withdrawalPending) {
        return withdrawalPendingResponse();
      }
      if (!documentValuesMatch(lockedSolicitud.clienteDocumento, clienteDocumento)) {
        return NextResponse.json(
          {
            code: "SOLICITUD_DOCUMENTO_DIFERENTE",
            error: "La cédula no corresponde a la solicitud autorizada.",
          },
          { status: 409 }
        );
      }
      const lockedAssessmentId = String(
        lockedSolicitud.dataCreditoAssessmentId || ""
      ).toLowerCase();
      if (
        lockedAssessmentId &&
        lockedAssessmentId !== requestedAssessmentId.toLowerCase()
      ) {
        return NextResponse.json(
          {
            code: "SOLICITUD_DATACREDITO_DIFERENTE",
            error: "La consulta de DataCrédito no corresponde a esta solicitud.",
          },
          { status: 409 }
        );
      }
      const lockedImei = String(lockedSolicitud.imei || "").replace(/\D/g, "");
      if (lockedImei && (lockedImei !== imei || lockedImei !== deviceUid)) {
        return NextResponse.json(
          {
            code: "SOLICITUD_IMEI_DIFERENTE",
            error: "El IMEI no corresponde a la solicitud autorizada.",
          },
          { status: 409 }
        );
      }
      const lockedPlatform = normalizeCreditDevicePlatform(
        lockedSolicitud.plataforma
      );
      if (lockedSolicitud.plataforma && lockedPlatform !== plataformaDispositivo) {
        return NextResponse.json(
          {
            code: "SOLICITUD_PLATAFORMA_DIFERENTE",
            error:
              "La plataforma del equipo no corresponde a la solicitud autorizada.",
          },
          { status: 409 }
        );
      }
      if (
        !solicitudContext ||
        lockedSolicitud.usuarioId !== creditOwner.usuarioId ||
        lockedSolicitud.vendedorId !== creditOwner.vendedorId ||
        lockedSolicitud.sedeId !== creditOwner.sedeId ||
        lockedSolicitud.aliadoId !== creditOwner.aliadoId
      ) {
        return NextResponse.json(
          {
            code: "SOLICITUD_TITULAR_CAMBIO",
            error:
              "La asignación de la solicitud cambió durante el cierre. Actualiza el expediente e intenta nuevamente.",
          },
          { status: 409 }
        );
      }

      await requireDraftImeiConfirmation(requestedSolicitudId);
      if (Boolean(lockedSolicitud.aucoAssigned) !== Boolean(aucoContract)) {
        throw new AucoFinalizationError("AUCO_ASSIGNMENT_CHANGED", "Actualiza la solicitud para comprobar su proveedor vigente.");
      }
      if (aucoContract) {
        const { getAucoEvidenceForDraft } = await import("@/lib/auco/evidence");
        const { verifiedAucoContract } = await import("@/lib/auco/credit-close");
        const locked = verifiedAucoContract(await getAucoEvidenceForDraft(requestedSolicitudId),
          { draftId: requestedSolicitudId, creditId: null, processUuid: aucoContract.processUuid,
            document: clienteDocumento, imei, signedHash: aucoContract.signedHash });
        if (!locked || locked.revision !== aucoContract.revision || locked.seal.checksum !== aucoContract.seal.checksum) {
          throw new AucoFinalizationError("AUCO_EVIDENCE_CHANGED", "La evidencia de AUCO cambió durante el cierre. Actualiza la solicitud.");
        }
      }
      const currentFirmaSeguroProcess =
        await getLatestFirmaSeguroProcessByDraft(requestedSolicitudId);
      const firmaSeguroWorkflowStarted = Boolean(
        currentFirmaSeguroProcess ||
          await hasFirmaSeguroDraftWorkflowStarted(requestedSolicitudId)
      );
      if (
        firmaSeguroWorkflowStarted &&
        (!currentFirmaSeguroProcess ||
          !Boolean(body.firmaSeguroPasoContratos) ||
          sanitizeText(body.firmaSeguroProcessUuid) !==
            currentFirmaSeguroProcess.processUuid)
      ) {
        return NextResponse.json(
          {
            code: "FIRMASEGURO_CURRENT_PROCESS_REQUIRED",
            error:
              "Debes finalizar con la firma vigente de esta solicitud. Actualiza el expediente y verifica su estado antes de continuar.",
          },
          { status: 409 }
        );
      }
    }

    const isIphoneCredit = plataformaDispositivo === "IPHONE";
    const requiresDeliveryEvidence =
      isIphoneCredit || plataformaDispositivo === "ANDROID";
    const dataCreditoPlatform = plataformaDispositivo;
    const dataCreditoProvider = getDataCreditoPublicConfig();
    const dataCreditoRequired = dataCreditoProvider.enabled;
    let dataCreditoAssessment: DataCreditoAssessmentRow | null = null;
    let creditRiskAuthorization: CreditRiskAuthorization | null = null;
    let recoveredCustomerIdentity: { original: DataCreditoIdentity; effective: DataCreditoIdentity; querySurname: string } | null = null;

    if (dataCreditoRequired) {
      if (!dataCreditoProvider.configured || !isDataCreditoAuditConfigured()) {
        return NextResponse.json(
          {
            error:
              "La precalificacion de DataCredito esta habilitada, pero su configuracion segura esta incompleta.",
          },
          { status: 503 }
        );
      }

      if (
        process.env.NODE_ENV === "production" &&
        !dataCreditoProvider.productionReady &&
        !allowsDataCreditoNonProductionProvider()
      ) {
        return NextResponse.json(
          {
            code: "DATACREDITO_NON_PRODUCTION_PROVIDER",
            error: "El ambiente de certificacion no puede autorizar ventas reales.",
          },
          { status: 503 }
        );
      }

      if (clienteTipoDocumento !== "CEDULA_DE_CIUDADANIA") {
        return NextResponse.json(
          {
            error:
              "La precalificacion actual de DataCredito solo admite cedula de ciudadania.",
          },
          { status: 409 }
        );
      }

      if (!/^\d{3,13}$/.test(clienteDocumento)) {
        return NextResponse.json(
          {
            error:
              "La cedula debe contener entre 3 y 13 digitos, sin puntos ni espacios.",
          },
          { status: 400 }
        );
      }

      const assessmentId = requestedAssessmentId;
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          assessmentId
        )
      ) {
        return NextResponse.json(
          {
            code: "DATACREDITO_ASSESSMENT_REQUIRED",
            error:
              "Debes obtener una precalificacion aprobada antes de continuar con el credito.",
          },
          { status: 409 }
        );
      }

      const identityScope = { userId: creditOwner.usuarioId, sellerId: creditOwner.vendedorId, sedeId: creditOwner.sedeId, aliadoId: creditOwner.aliadoId };
      let querySurname = "";
      if (hasAuthoritativeSignedIdentity) {
        const signedQueryIdentity = await getScopedDataCreditoQueryIdentity(assessmentId, identityScope, clienteDocumento, requestedSolicitudId || undefined, sanitizeText(body.creditRiskExceptionId));
        querySurname = signedQueryIdentity.querySurname;
        // Provider names are optional metadata here, never a new prerequisite
        // for delivery of a document whose identity is already signed.
        recoveredCustomerIdentity = await getDataCreditoCustomerIdentityForDisplay(signedQueryIdentity.assessment);
      } else {
        recoveredCustomerIdentity = await enforceDataCreditoCustomerIdentity(body as unknown as Record<string, unknown>, identityScope, false, undefined, requestedSolicitudId || undefined);
        querySurname = recoveredCustomerIdentity?.querySurname || "";
        if (recoveredCustomerIdentity?.effective.nameMode === "FULL_NAME_ONLY") {
          clientePrimerNombre = recoveredCustomerIdentity.effective.names;
          clientePrimerApellido = recoveredCustomerIdentity.effective.firstSurname;
          clienteSegundoApellido = recoveredCustomerIdentity.effective.secondSurname;
        }
      }
      dataCreditoAssessmentMatch = {
        assessmentId,
        solicitudId: solicitudContext?.id,
        documentNumber: clienteDocumento,
        firstSurname: querySurname || clientePrimerApellido,
        platform: dataCreditoPlatform,
        providerEnvironment: dataCreditoProvider.environment,
        userId: creditOwner.usuarioId,
        sellerId: creditOwner.vendedorId,
        sedeId: creditOwner.sedeId,
        aliadoId: creditOwner.aliadoId,
      };
      const requestedRiskExceptionId = sanitizeText(body.creditRiskExceptionId);
      if (requestedRiskExceptionId && requestedSolicitudId) {
        creditRiskAuthorization = await (await import("@/lib/datacredito/risk-exception")).getCreditRiskAuthorizationForDraft({
          ...dataCreditoAssessmentMatch, solicitudId: requestedSolicitudId,
        });
        dataCreditoAssessment = creditRiskAuthorization?.source === "INTERNAL_EXCEPTION" &&
          creditRiskAuthorization.exceptionId === requestedRiskExceptionId ? creditRiskAuthorization.assessment : null;
      } else {
        dataCreditoAssessment = requestedRiskExceptionId ? null : await getApprovedDataCreditoAssessmentForCredit(dataCreditoAssessmentMatch);
      }

      if (!dataCreditoAssessment) {
        const recovery = await recoverDataCreditoCredit(
          dataCreditoAssessmentMatch,
          requestedSolicitudId,
          adminCentral
        );
        if (recovery) {
          return recovery;
        }

        return NextResponse.json(
          {
            code: "DATACREDITO_ASSESSMENT_INVALID",
            error:
              "La precalificacion no esta aprobada, vencio o no corresponde al titular, asesor, sede y plataforma de este credito.",
          },
          { status: 409 }
        );
      }

      const linkedAssessmentId = String(
        solicitudContext?.dataCreditoAssessmentId || ""
      ).toLowerCase();
      if (!linkedAssessmentId || linkedAssessmentId !== dataCreditoAssessment.id.toLowerCase()) {
        return NextResponse.json(
          {
            code: "SOLICITUD_DATACREDITO_NO_VINCULADA",
            error:
              "La consulta de DataCredito no esta vinculada a esta solicitud. El credito fue rechazado.",
          },
          { status: 409 }
        );
      }
    }

    const dataCreditoOffer = creditRiskAuthorization?.offer || dataCreditoAssessment?.offer || null;
    const dataCreditoPolicyVersion = creditRiskAuthorization?.policyVersion ?? dataCreditoAssessment?.policyVersion ?? null;
    const dataCreditoPolicyRevisionId = creditRiskAuthorization?.policyRevisionId || dataCreditoAssessment?.policyRevisionId || null;
    const dataCreditoFullNameOnly = recoveredCustomerIdentity?.effective.nameMode === "FULL_NAME_ONLY";
    const verifiedFullName = hasAuthoritativeSignedIdentity && (!clientePrimerNombre || !clientePrimerApellido)
      ? clienteNombre
      : dataCreditoFullNameOnly ? recoveredCustomerIdentity!.effective.fullName : undefined;
    const clientValidation = validateCreditClientForm({
      clientePrimerNombre,
      clientePrimerApellido,
      clienteTipoDocumento,
      clienteDocumento,
      clienteFechaExpedicion: clienteFechaExpedicionValue,
      clienteFechaNacimiento: clienteFechaNacimientoValue,
      clienteTelefono,
      clienteCorreo,
      clienteDepartamento,
      clienteCiudad,
      clienteGenero,
      clienteEstadoCivil,
      clienteEstrato,
      clienteDireccion,
      referenciaFamiliar1Nombre,
      referenciaFamiliar1Parentesco,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Nombre,
      referenciaFamiliar2Parentesco,
      referenciaFamiliar2Telefono,
    }, new Date(), { verifiedFullName });

    if (!clientValidation.complete) {
      const firstError = clientValidation.firstInvalidField
        ? clientValidation.errors[clientValidation.firstInvalidField]
        : null;

      return NextResponse.json(
        {
          code: "CLIENTE_INCOMPLETO",
          error: firstError || "Completa todos los datos obligatorios del cliente.",
          fieldErrors: clientValidation.errors,
        },
        { status: 400 }
      );
    }
    const clienteNombreDesdePartes = composeCreditClientName({
      firstNames: clientePrimerNombre,
      firstSurname: clientePrimerApellido,
      secondSurname: clienteSegundoApellido,
    });
    const clienteNombreFinal = hasAuthoritativeSignedIdentity || authoritativeSignedTerms
      ? clienteNombre || clienteNombreDesdePartes
      : dataCreditoFullNameOnly
        ? recoveredCustomerIdentity!.effective.fullName
        : clienteNombreDesdePartes || clienteNombre;
    const signedTermsSnapshot = authoritativeSignedTerms?.snapshot || null;
    const valorEquipoTotalInput = signedTermsSnapshot
      ? Number(signedTermsSnapshot.valorVenta)
      : toNumber(body.valorEquipoTotal);

    const precioBaseVentaCatalogo = catalogItem?.activo
      ? catalogItem.precioBaseVenta
      : null;
    const effectiveCreditSettings = await getEffectiveCreditSettings(
      undefined,
      plataformaDispositivo
    );
    const dataCreditoInitialPaymentPercentage = Number(
      dataCreditoOffer?.initialPaymentPercentage
    );
    const dataCreditoSuretyPercentage = Number(
      dataCreditoOffer?.suretyPercentage
    );
    const dataCreditoPolicyMaxFinancedAmount = Number(
      dataCreditoOffer?.maxFinancedAmount
    );
    const dataCreditoFinancingTerms = dataCreditoAssessment
      ? resolveDataCreditoOfferFinancingTerms(
          plataformaDispositivo,
          dataCreditoOffer
        )
      : null;
    const hasValidDataCreditoOffer =
      !dataCreditoAssessment ||
      (Number.isFinite(dataCreditoInitialPaymentPercentage) &&
        dataCreditoInitialPaymentPercentage >= 0 &&
        dataCreditoInitialPaymentPercentage <= 100 &&
        Number.isFinite(dataCreditoSuretyPercentage) &&
        dataCreditoSuretyPercentage >= 0 &&
        dataCreditoSuretyPercentage <= 100 &&
        Number.isSafeInteger(dataCreditoPolicyMaxFinancedAmount) &&
        dataCreditoPolicyMaxFinancedAmount > 0 &&
        dataCreditoPolicyMaxFinancedAmount <=
          DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT &&
        Boolean(dataCreditoFinancingTerms));

    if (!hasValidDataCreditoOffer) {
      return NextResponse.json(
        {
          error:
            "La oferta de la precalificacion no es valida. Solicita revision de la politica de puntajes.",
        },
        { status: 503 }
      );
    }

    const dataCreditoCreditLimit = dataCreditoAssessment
      ? creditRiskAuthorization?.source === "INTERNAL_EXCEPTION"
        ? { source: "POLICY" as const, policyMaxFinancedAmount: dataCreditoPolicyMaxFinancedAmount,
            maxFinancedAmount: dataCreditoPolicyMaxFinancedAmount, manualLimit: null }
        : await resolveDataCreditoManualCreditLimit({
          documento: clienteDocumento,
          policyMaxFinancedAmount: dataCreditoPolicyMaxFinancedAmount,
        })
      : null;
    const dataCreditoMaxFinancedAmount =
      dataCreditoCreditLimit?.maxFinancedAmount || 0;

    const creditSettings = dataCreditoAssessment
      ? {
          ...effectiveCreditSettings.globalSettings,
          cuotaInicialPorcentaje: dataCreditoInitialPaymentPercentage,
          fianzaPorcentaje: dataCreditoSuretyPercentage,
        }
      : effectiveCreditSettings.globalSettings;
    const dataCreditoEffectiveMaxFinancedAmount = dataCreditoAssessment
      ? dataCreditoMaxFinancedAmount
      : 0;
    const initialPaymentBreakdown = resolveRequiredInitialPaymentByPlatform({
      valorTotalEquipo: valorEquipoTotalInput,
      precioBaseVenta: precioBaseVentaCatalogo,
      initialPaymentPercentage: creditSettings.cuotaInicialPorcentaje,
      platform: plataformaDispositivo,
      iphoneMaxFinancedAmount: creditSettings.iphoneTopeFinanciado,
      maxFinancedAmount: dataCreditoAssessment
        ? dataCreditoMaxFinancedAmount
        : undefined,
    });
    const cuotaInicialMinima =
      initialPaymentBreakdown.requiredInitialPayment;
    const cuotaInicialInput = signedTermsSnapshot
      ? Number(signedTermsSnapshot.cuotaInicial)
      : toNumber(body.cuotaInicial);
    const cuotaInicial = signedTermsSnapshot
      ? cuotaInicialInput
      : cuotaInicialInput > 0
        ? Math.max(cuotaInicialMinima, cuotaInicialInput)
        : cuotaInicialMinima;
    const selectedDataCreditoInstallmentCount = signedTermsSnapshot
      ? signedTermsSnapshot.numeroCuotas
      : dataCreditoFinancingTerms
        ? parseCreditInstallmentSelection(
            body.plazoMeses,
            dataCreditoFinancingTerms.installmentCount
          )
        : null;

    if (
      !signedTermsSnapshot &&
      dataCreditoFinancingTerms &&
      selectedDataCreditoInstallmentCount === null
    ) {
      return NextResponse.json(
        {
          error: `El número de cuotas debe ser un entero entre 1 y ${dataCreditoFinancingTerms.installmentCount}.`,
        },
        { status: 400 }
      );
    }

    const plazoMeses = signedTermsSnapshot
      ? signedTermsSnapshot.numeroCuotas
      : dataCreditoFinancingTerms
        ? selectedDataCreditoInstallmentCount!
        : normalizeCreditInstallments(
            Math.trunc(toNumber(body.plazoMeses)),
            creditSettings.plazoCuotas || DEFAULT_CREDIT_INSTALLMENTS,
            normalizeCreditInstallmentLimit(creditSettings.plazoMaximoCuotas)
          );
    const resolvedPolicyFinancialSettings: ResolvedCreditPolicyFinancialSettings =
      signedTermsSnapshot
        ? resolveSignedCreditPolicyFinancialSettings(signedTermsSnapshot)
        : resolveCreditPolicyFinancialSettings({
            globalSettings: effectiveCreditSettings.globalSettings,
            policyFinancialSettings:
              dataCreditoOffer?.financialSettings,
            legacyOfferSuretyPercentage: dataCreditoAssessment
              ? dataCreditoSuretyPercentage
              : null,
            numeroCuotas: plazoMeses,
          });
    // The approval reader and the locked solicitud context above establish the
    // server-side binding. POLITICA requires a complete validated snapshot;
    // an approval cannot be replaced by global/legacy fallback values.
    const hasApprovedDraftFinancialSnapshot = Boolean(
      solicitudContext &&
      dataCreditoAssessment &&
      creditRiskAuthorization?.source !== "INTERNAL_EXCEPTION" &&
      resolvedPolicyFinancialSettings.fianzaSource === "POLITICA"
    );
    if (!signedTermsSnapshot && solicitudContext && dataCreditoAssessment &&
        creditRiskAuthorization?.source !== "INTERNAL_EXCEPTION" && !hasApprovedDraftFinancialSnapshot) {
      return NextResponse.json({
        code: "DATACREDITO_FINANCIAL_SNAPSHOT_REQUIRED",
        error: "La aprobación no conserva todas las condiciones financieras originales. Solicita revisión de la oferta original antes de continuar.",
      }, { status: 409 });
    }
    if (
      !signedTermsSnapshot &&
      !hasApprovedDraftFinancialSnapshot &&
      !hasCurrentCreditOriginationTerms(resolvedPolicyFinancialSettings)
    ) {
      return NextResponse.json(
        {
          code: CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE,
          error: CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_MESSAGE,
        },
        { status: 409 }
      );
    }
    const frecuenciaPago = normalizePaymentFrequency(
      resolvedPolicyFinancialSettings.frecuenciaPago
    );
    const policyFinancialSettings =
      dataCreditoOffer?.financialSettings || null;
    const riskFinancialSource = creditRiskAuthorization?.source === "INTERNAL_EXCEPTION"
      ? "EXCEPCION_INTERNA" : "POLITICA_DATACREDITO";
    const financialParameterOrigins = signedTermsSnapshot
      ? {
          calculo: signedTermsSnapshot.calculoVersion,
          tasaInteresEa: "EXPEDIENTE_FIRMADO",
          fianzaModalidad: signedTermsSnapshot.fianzaModalidad,
          fianzaFuente: signedTermsSnapshot.fianzaFuente,
          seguro: "EXPEDIENTE_FIRMADO",
          frecuenciaPago: "EXPEDIENTE_FIRMADO",
        }
      : {
          calculo: resolvedPolicyFinancialSettings.calculoVersion,
          tasaInteresEa: policyFinancialSettings
            ? riskFinancialSource
            : "CONFIGURACION_GLOBAL",
          fianzaModalidad: resolvedPolicyFinancialSettings.fianzaModalidad,
          fianzaFuente: resolvedPolicyFinancialSettings.fianzaSource,
          seguro: policyFinancialSettings
            ? riskFinancialSource
            : "CONFIGURACION_GLOBAL",
          frecuenciaPago: policyFinancialSettings
            ? riskFinancialSource
            : "CONFIGURACION_GLOBAL",
        };
    const fechaCredito = new Date();
    const firstPaymentResolution = resolveActivationFirstPaymentDate({
      frequency: frecuenciaPago,
      activatedAt: fechaCredito,
      signedFirstPaymentDate: signedTermsSnapshot?.fechaPrimerPago,
    });
    if (signedTermsSnapshot && !firstPaymentResolution.signedDateMatches) {
      return NextResponse.json(
        {
          code: aucoContract ? "AUCO_FIRST_PAYMENT_DATE_STALE" : "FIRMASEGURO_FIRST_PAYMENT_DATE_STALE",
          error: aucoContract
            ? "La fecha del primer pago cambió. Se requiere un nuevo folio firmado en AUCO."
            :
            "La fecha del primer pago cambio antes de activar el credito. Conservamos el documento anterior y debes enviar uno nuevo a FirmaSeguro.",
          expectedFirstPaymentDate: firstPaymentResolution.dateKey,
          signedFirstPaymentDate: firstPaymentResolution.signedDateKey,
        },
        { status: 409 }
      );
    }
    const fechaPrimerPago = firstPaymentResolution.date;
    const firmaSeguroPasoContratos = Boolean(body.firmaSeguroPasoContratos);
    const hasSignedContract = Boolean(aucoContract) || firmaSeguroPasoContratos;
    if (!hasSignedContract) {
      return NextResponse.json({ code: "CREDIT_SIGNED_AUTHORIZATIONS_REQUIRED",
        error: "Finaliza la firma verificada del expediente del titular antes de crear el crédito." }, { status: 409 });
    }
    if (!aucoContract) {
      if (creditRiskAuthorization?.source === "INTERNAL_EXCEPTION" && !firmaSeguroPasoContratos) {
        return NextResponse.json({ code: "CREDIT_RISK_EXCEPTION_SIGNATURE_REQUIRED",
          error: "La autorización interna exige completar FirmaSeguro antes de cerrar este crédito." }, { status: 409 });
      }
    }
    const firmaSeguroProcessUuid = sanitizeText(body.firmaSeguroProcessUuid);
    let firmaSeguroProcess:
      | Awaited<ReturnType<typeof getFirmaSeguroProcessByUuid>>
      | null = null;

    if (firmaSeguroPasoContratos) {
      if (!firmaSeguroProcessUuid) {
        return NextResponse.json(
          {
            error:
              "Debes enviar primero el expediente a FirmaSeguro antes de finalizar el credito.",
          },
          { status: 400 }
        );
      }

      const storedFirmaSeguroProcess =
        await getFirmaSeguroProcessByUuid(firmaSeguroProcessUuid);

      if (!storedFirmaSeguroProcess) {
        return NextResponse.json(
          { error: "No se encontro el proceso de FirmaSeguro para este credito." },
          { status: 404 }
        );
      }

      if (
        !solicitudContext ||
        storedFirmaSeguroProcess.draftId !== solicitudContext.id
      ) {
        return NextResponse.json(
          {
            code: "FIRMASEGURO_DRAFT_MISMATCH",
            error:
              "El proceso de FirmaSeguro no corresponde a la solicitud autorizada.",
          },
          { status: 409 }
        );
      }

      if (storedFirmaSeguroProcess.creditoId) {
        return NextResponse.json(
          {
            error:
              "Este proceso de FirmaSeguro ya fue usado para crear otro credito.",
          },
          { status: 409 }
        );
      }

      const storedProcessCompleted = Boolean(
        storedFirmaSeguroProcess.completedAt ||
          storedFirmaSeguroProcess.signedDocumentBase64
      );
      const storedSeal = readFinancingTermsSeal(
        (storedFirmaSeguroProcess.draftPayload as { financialTermsSeal?: unknown } | null)?.financialTermsSeal);
      const requiresAuthorizationEvidence = Boolean(storedSeal?.snapshot.autorizacionesTitular);

      firmaSeguroProcess = storedProcessCompleted && (!requiresAuthorizationEvidence ||
        (storedFirmaSeguroProcess.completedAt && storedFirmaSeguroProcess.signedDocumentBase64))
        ? storedFirmaSeguroProcess
        : await refreshFirmaSeguroProcess(storedFirmaSeguroProcess);

      if (
        !firmaSeguroProcess?.completedAt &&
        !firmaSeguroProcess?.signedDocumentBase64
      ) {
        return NextResponse.json(
          {
            error:
              "FirmaSeguro aun no reporta firma exitosa. Actualiza el estado antes de finalizar el credito.",
          },
          { status: 409 }
        );
      }
    }

    const contratoAceptado =
      Boolean(body.contratoAceptado) || hasSignedContract;
    const contratoFirmaDataUrl = sanitizeImageDataUrl(body.contratoFirmaDataUrl);
    const contratoFotoDataUrl = isIphoneCredit
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(
          body.contratoSelfieDataUrl || body.contratoFotoDataUrl
        )
      : sanitizeImageDataUrl(body.contratoSelfieDataUrl || body.contratoFotoDataUrl);
    const contratoSelfieDataUrl = contratoFotoDataUrl;
    const contratoCedulaFrenteDataUrl = requiresDeliveryEvidence
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(
          body.contratoCedulaFrenteDataUrl
        )
      : sanitizeImageDataUrl(body.contratoCedulaFrenteDataUrl);
    const contratoCedulaRespaldoDataUrl = requiresDeliveryEvidence
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(
          body.contratoCedulaRespaldoDataUrl
        )
      : sanitizeImageDataUrl(body.contratoCedulaRespaldoDataUrl);
    const fotoEntregaDataUrl = requiresDeliveryEvidence
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(body.fotoEntregaDataUrl)
      : "";
    const fotoRemisionDataUrl = requiresDeliveryEvidence
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(body.fotoRemisionDataUrl)
      : "";
    const iphoneSelfieCedulaDataUrl = requiresDeliveryEvidence
      ? await sanitizeIphoneDeliveryEvidenceDataUrl(
          body.iphoneSelfieCedulaDataUrl
        )
      : "";
    const iphoneIdentityHashes = [
      hashImageDataUrl(contratoCedulaFrenteDataUrl),
      hashImageDataUrl(contratoCedulaRespaldoDataUrl),
      hashImageDataUrl(iphoneSelfieCedulaDataUrl),
    ].filter((value): value is string => Boolean(value));
    const fotoEntregaSha256 = hashImageDataUrl(fotoEntregaDataUrl);
    const fotoRemisionSha256 = hashImageDataUrl(fotoRemisionDataUrl);
    // AUCO verifies the OTP. Never trust a browser timestamp or infer that the
    // customer's sales phone was the effective signature destination.
    const contratoOtpCanal = aucoContract ? aucoContract.otpMethod?.toUpperCase() : sanitizeText(body.contratoOtpCanal);
    const contratoOtpDestino = aucoContract ? null : sanitizeText(body.contratoOtpDestino || clienteTelefono);
    const contratoOtpVerificadoAt = aucoContract ? null : toNullableDate(body.contratoOtpVerificadoAt);
    const contratoVideoAprobacionDataUrl = sanitizeVideoDataUrl(
      body.contratoVideoAprobacionDataUrl
    );
    const contratoVideoAprobacionDurationSeconds = Math.max(
      0,
      Math.round(toNumber(body.contratoVideoAprobacionDurationSeconds))
    );
    const pagareAceptado =
      Boolean(body.pagareAceptado) || hasSignedContract;
    const cartaAceptada =
      Boolean(body.cartaAceptada) || hasSignedContract;
    const autorizacionDatosAceptada =
      Boolean(body.autorizacionDatosAceptada) || hasSignedContract;
    const montoCreditoInput = toNumber(body.montoCredito);
    const saldoBaseFinanciado = calculateFinancedBalance(valorEquipoTotalInput, cuotaInicial);
    const valorVentaCalculo =
      valorEquipoTotalInput > 0
        ? valorEquipoTotalInput
        : (saldoBaseFinanciado > 0 ? saldoBaseFinanciado : montoCreditoInput) +
          cuotaInicial;
    const fianzaCuotaPorcentaje =
      resolvedPolicyFinancialSettings.fianzaCuotaPorcentaje;
    const amortizationPlan = calculateFrenchAmortization({
      calculoVersion: resolvedPolicyFinancialSettings.calculoVersion,
      tasaPeriodoDecimales:
        resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
      redondeoComercial:
        resolvedPolicyFinancialSettings.redondeoComercial,
      valorVenta: valorVentaCalculo,
      cuotaInicial,
      numeroCuotas: plazoMeses,
      tasaInteresEa: resolvedPolicyFinancialSettings.tasaInteresEa,
      fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje:
        resolvedPolicyFinancialSettings.seguroCuotaPorcentaje,
      frecuenciaPago,
      fechaPrimerPago,
    });
    const financialPlan = {
      saldoBaseFinanciado: amortizationPlan.valorFinanciado,
      montoCreditoTotal: roundCurrency(amortizationPlan.montoTotal),
      valorCuota: amortizationPlan.cuotaCobro,
      cuotaComercial: amortizationPlan.cuotaComercial,
      tasaInteresEa: amortizationPlan.tasaInteresEa,
      valorInteres: roundCurrency(amortizationPlan.valorInteresTotal),
      fianzaPorcentaje:
        amortizationPlan.fianzaCuotaPorcentaje * amortizationPlan.numeroCuotas,
      valorFianza: roundCurrency(amortizationPlan.valorFianzaTotal),
    };
    const montoCredito = financialPlan.montoCreditoTotal;
    const valorEquipoTotal = amortizationPlan.valorVenta;
    const valorCuota = financialPlan.valorCuota;
    const iphoneInstallmentLimit = validateIphoneInstallmentLimit({
      platform: plataformaDispositivo,
      valorCuota: amortizationPlan.cuotaCobro,
      enforceFactoryRange: !signedTermsSnapshot,
      iphoneMaxInstallmentValue: dataCreditoFinancingTerms
        ? dataCreditoFinancingTerms.maxInstallmentAmount
        : creditSettings.iphoneTopeCuota,
    });
    const firmaSeguroDraftFolio = firmaSeguroProcess?.draftFolio
      ? sanitizeText(firmaSeguroProcess.draftFolio)
      : "";
    const folio =
      signedTermsSnapshot?.folio ||
      firmaSeguroDraftFolio ||
      generateCreditFolio();
    const financingTermsSeal = createFinancingTermsSeal({
      folio,
      documento: clienteDocumento,
      autorizacionesTitular: signedTermsSnapshot?.autorizacionesTitular,
      contrato: {
        tipoDocumento: clienteTipoDocumento,
        clienteNombre: clienteNombreFinal,
        clienteTelefono,
        clienteCorreo,
        clienteDireccion,
        equipoMarca,
        equipoModelo,
        referenciaEquipo,
        imei,
      },
      amortizacion: amortizationPlan,
      parametros: {
        fianzaTotalPorcentaje:
          resolvedPolicyFinancialSettings.fianzaTotalPorcentaje,
        fianzaModalidad:
          resolvedPolicyFinancialSettings.fianzaModalidad,
        fianzaFuente: resolvedPolicyFinancialSettings.fianzaSource,
        tasaPeriodoDecimales:
          resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
        redondeoComercial:
          resolvedPolicyFinancialSettings.redondeoComercial,
        policyVersion: signedTermsSnapshot
          ? signedTermsSnapshot.policyVersion
          : dataCreditoPolicyVersion,
        policyRevisionId: signedTermsSnapshot
          ? signedTermsSnapshot.policyRevisionId
          : dataCreditoPolicyRevisionId,
      },
    });

    if (aucoContract && aucoContract.seal.checksum !== financingTermsSeal.checksum) {
      throw new AucoFinalizationError("AUCO_TERMS_MISMATCH", "Las condiciones del crédito no coinciden con el folio firmado en AUCO.");
    }
    if (firmaSeguroProcess) {
      const draftPayload =
        firmaSeguroProcess.draftPayload &&
        typeof firmaSeguroProcess.draftPayload === "object" &&
        !Array.isArray(firmaSeguroProcess.draftPayload)
          ? (firmaSeguroProcess.draftPayload as Record<string, unknown>)
          : null;

      const signedTerms = readFinancingTermsSeal(
        draftPayload?.financialTermsSeal
      );

      if (!signedTerms) {
        return NextResponse.json(
          {
            code: "FIRMASEGURO_RESIGN_REQUIRED",
            error:
              "Este proceso fue generado sin el sello financiero actual. Debes generar y firmar nuevamente los documentos antes de finalizar el credito.",
          },
          { status: 409 }
        );
      }

      if (signedTerms.checksum !== financingTermsSeal.checksum) {
        return NextResponse.json(
          {
            code: "FIRMASEGURO_TERMS_MISMATCH",
            error:
              "Las condiciones financieras cambiaron despues de enviar el documento a firma. Recalcula y genera un nuevo proceso de FirmaSeguro.",
          },
          { status: 409 }
        );
      }
    }
    // Only choices embedded in the provider's verified, signed folio qualify.
    // Ordinary form flags and old blanket authorizations never create this evidence.
    const signedAuthorizations = readSignedCreditAuthorizationChecklist(financingTermsSeal.snapshot.autorizacionesTitular);
    let holderAuthorizationEvidence: CreditAuthorizationEvidence | null = null;
    if (signedAuthorizations) {
      const signedBytes = firmaSeguroProcess?.signedDocumentBase64
        ? Buffer.from(firmaSeguroProcess.signedDocumentBase64, "base64") : null;
      const firmaSeguroSignedHash = signedBytes?.subarray(0, 5).toString() === "%PDF-"
        ? createHash("sha256").update(signedBytes).digest("hex") : "";
      holderAuthorizationEvidence = buildCreditAuthorizationEvidence({
        checklist: signedAuthorizations,
        documentType: financingTermsSeal.snapshot.tipoDocumento,
        documentNumber: financingTermsSeal.snapshot.documento,
        phone: financingTermsSeal.snapshot.clienteTelefono,
        acceptedAt: aucoContract?.providerSignedAt || aucoContract?.completedAt || firmaSeguroProcess?.completedAt || null,
        provider: aucoContract ? "AUCO" : "FIRMASEGURO",
        processUuid: aucoContract?.processUuid || firmaSeguroProcess?.processUuid || "",
        signedDocumentSha256: aucoContract?.signedHash || firmaSeguroSignedHash,
        signedDocumentFileName: aucoContract?.fileName || firmaSeguroProcess?.signedDocumentFileName || null,
        financingTermsChecksum: financingTermsSeal.checksum,
      });
      if (!holderAuthorizationEvidence) {
        return NextResponse.json({ code: "CREDIT_AUTHORIZATIONS_EVIDENCE_REQUIRED",
          error: "No se pudo verificar el PDF firmado y las autorizaciones del titular. Actualiza el estado del proveedor antes de finalizar." }, { status: 409 });
      }
    }
    const existingCreditWithFolio = await prisma.credito.findUnique({
      where: { folio },
      select: { id: true },
    });

    if (existingCreditWithFolio) {
      return NextResponse.json(
        {
          error:
            "Este expediente ya fue usado para crear un credito. Actualiza la busqueda antes de continuar.",
        },
        { status: 409 }
      );
    }

    const pagareNumero = generatePagareNumber(folio);
    const referenciaPago = generatePaymentReference(folio, clienteDocumento);
    const contratoAceptadoAt = aucoContract?.completedAt ?? new Date();
    const contratoIp = extractRequestIp(req);
    const iphoneSelfieCedulaCapturedAt = iphoneSelfieCedulaDataUrl
      ? toNullableDate(body.iphoneSelfieCedulaCapturedAt)?.toISOString() ||
        contratoAceptadoAt.toISOString()
      : null;
    const iphoneSelfieCedulaSource = iphoneSelfieCedulaDataUrl
      ? sanitizeText(body.iphoneSelfieCedulaSource).toLowerCase() === "camera"
        ? "camera"
        : "upload"
      : null;
    const contratoSelfieCapturedAt =
      toNullableDate(body.contratoSelfieCapturedAt)?.toISOString() ||
      contratoAceptadoAt.toISOString();
    const contratoSelfieSource =
      sanitizeText(body.contratoSelfieSource).toLowerCase() === "camera"
        ? "camera"
        : "upload";
    const contratoCedulaFrenteCapturedAt =
      toNullableDate(body.contratoCedulaFrenteCapturedAt)?.toISOString() ||
      contratoAceptadoAt.toISOString();
    const contratoCedulaFrenteSource =
      sanitizeText(body.contratoCedulaFrenteSource).toLowerCase() === "camera"
        ? "camera"
        : "upload";
    const contratoCedulaRespaldoCapturedAt =
      toNullableDate(body.contratoCedulaRespaldoCapturedAt)?.toISOString() ||
      contratoAceptadoAt.toISOString();
    const contratoCedulaRespaldoSource =
      sanitizeText(body.contratoCedulaRespaldoSource).toLowerCase() === "camera"
        ? "camera"
        : "upload";
    const fotoEntregaCapturedAt = fotoEntregaDataUrl
      ? toNullableDate(body.fotoEntregaCapturedAt)?.toISOString() ||
        contratoAceptadoAt.toISOString()
      : null;
    const fotoEntregaSource = fotoEntregaDataUrl
      ? sanitizeText(body.fotoEntregaSource).toLowerCase() === "camera"
        ? "camera"
        : "upload"
      : null;
    const fotoRemisionCapturedAt = fotoRemisionDataUrl
      ? toNullableDate(body.fotoRemisionCapturedAt)?.toISOString() ||
        contratoAceptadoAt.toISOString()
      : null;
    const fotoRemisionSource = fotoRemisionDataUrl
      ? sanitizeText(body.fotoRemisionSource).toLowerCase() === "camera"
        ? "camera"
        : "upload"
      : null;
    const contratoVideoAprobacionCapturedAt =
      toNullableDate(body.contratoVideoAprobacionCapturedAt)?.toISOString() ||
      contratoAceptadoAt.toISOString();
    const contratoVideoAprobacionSource =
      sanitizeText(body.contratoVideoAprobacionSource).toLowerCase() === "camera"
        ? "camera"
        : "upload";

    if (!admin && !sellerSession) {
      return NextResponse.json(
        { error: "Debes abrir primero el perfil del vendedor" },
        { status: 403 }
      );
    }

    if (!clientePrimerNombre && !verifiedFullName) {
      return NextResponse.json(
        { error: "Debes ingresar el primer nombre del cliente" },
        { status: 400 }
      );
    }

    if (!clientePrimerApellido && !verifiedFullName) {
      return NextResponse.json(
        { error: "Debes ingresar el primer apellido del cliente" },
        { status: 400 }
      );
    }

    if (!clienteNombreFinal) {
      return NextResponse.json(
        { error: "Debes ingresar el nombre del cliente" },
        { status: 400 }
      );
    }

    if (!clienteTipoDocumento) {
      return NextResponse.json(
        { error: "Debes seleccionar el tipo de documento" },
        { status: 400 }
      );
    }

    if (!clienteDocumento) {
      return NextResponse.json(
        { error: "Debes ingresar la cedula del cliente" },
        { status: 400 }
      );
    }

    if (!clienteTelefono) {
      return NextResponse.json(
        { error: "Debes ingresar el telefono del cliente" },
        { status: 400 }
      );
    }

    if (!clienteDireccion) {
      return NextResponse.json(
        { error: "Debes ingresar la direccion del cliente" },
        { status: 400 }
      );
    }

    if (!clienteFechaNacimiento) {
      return NextResponse.json(
        { error: "Debes ingresar la fecha de nacimiento del cliente" },
        { status: 400 }
      );
    }

    if (!clienteFechaExpedicion) {
      return NextResponse.json(
        { error: "Debes ingresar la fecha de expedicion de la cedula" },
        { status: 400 }
      );
    }

    if (!clienteCorreo) {
      return NextResponse.json(
        { error: "Debes ingresar el correo electronico del cliente" },
        { status: 400 }
      );
    }

    if (!clienteDepartamento) {
      return NextResponse.json(
        { error: "Debes seleccionar el departamento del cliente" },
        { status: 400 }
      );
    }

    if (!clienteCiudad) {
      return NextResponse.json(
        { error: "Debes seleccionar la ciudad del cliente" },
        { status: 400 }
      );
    }

    if (!clienteGenero) {
      return NextResponse.json(
        { error: "Debes seleccionar el genero del cliente" },
        { status: 400 }
      );
    }

    if (!referenciaFamiliar1Nombre || !referenciaFamiliar1Parentesco || !referenciaFamiliar1Telefono) {
      return NextResponse.json(
        { error: "Debes registrar la primera referencia familiar" },
        { status: 400 }
      );
    }

    if (!referenciaFamiliar2Nombre || !referenciaFamiliar2Parentesco || !referenciaFamiliar2Telefono) {
      return NextResponse.json(
        { error: "Debes registrar la segunda referencia familiar" },
        { status: 400 }
      );
    }

    const contactPhoneValidation = validateCreditContactPhones({
      clienteTelefono,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Telefono,
    });
    if (!contactPhoneValidation.ok) {
      return NextResponse.json(
        {
          code: contactPhoneValidation.code,
          error: contactPhoneValidation.message,
        },
        { status: 400 }
      );
    }

    if (clienteFechaNacimiento > new Date()) {
      return NextResponse.json(
        { error: "La fecha de nacimiento no puede estar en el futuro" },
        { status: 400 }
      );
    }

    if (clienteFechaExpedicion < clienteFechaNacimiento) {
      return NextResponse.json(
        {
          error:
            "La fecha de expedicion no puede ser anterior a la fecha de nacimiento",
        },
        { status: 400 }
      );
    }

    if (!imei || !deviceUid) {
      return NextResponse.json(
        { error: "Debes ingresar un IMEI o deviceUid valido" },
        { status: 400 }
      );
    }

    if (!/^\d{15}$/.test(imei) || !/^\d{15}$/.test(deviceUid)) {
      return NextResponse.json(
        { error: "El IMEI debe tener exactamente 15 numeros" },
        { status: 400 }
      );
    }

    const solicitudReservation = await reserveSolicitudForIdentity({
      solicitudId: solicitudContext?.id || null,
      usuarioId: creditOwner.usuarioId,
      vendedorId: creditOwner.vendedorId,
      sedeId: creditOwner.sedeId,
      clienteDocumento,
      clientePrimerApellido,
      imei,
      plataforma: plataformaDispositivo,
    });
    if (
      solicitudContext &&
      solicitudReservation.id !== solicitudContext.id
    ) {
      return NextResponse.json(
        {
          code: "SOLICITUD_ACTIVA_EXISTENTE",
          error:
            "Existe otra solicitud activa para esta cedula. Debe resolverse antes de continuar.",
        },
        { status: 409 }
      );
    }
    if (!solicitudOperationLock) {
      solicitudOperationLock = await tryAcquireSolicitudOperationLock(
        solicitudReservation.id
      );
      if (!solicitudOperationLock) {
        return NextResponse.json(
          {
            code: "SOLICITUD_OPERACION_EN_PROCESO",
            error:
              "La solicitud ya se está procesando. Intenta nuevamente en unos segundos.",
            retryable: true,
          },
          { status: 409, headers: { "Retry-After": "2" } }
        );
      }

      const lockedReservation = await getActiveSolicitudCreditContext(
        solicitudReservation.id, false, true
      );
      if (lockedReservation?.aucoAssigned) {
        throw new AucoFinalizationError("AUCO_CURRENT_PROCESS_REQUIRED", "Continúa la solicitud desde el proceso de AUCO asignado.");
      }
      const lockedReservationImei = String(lockedReservation?.imei || "").replace(
        /\D/g,
        ""
      );
      const lockedReservationPlatform = normalizeCreditDevicePlatform(
        lockedReservation?.plataforma
      );
      if (
        !lockedReservation ||
        !canOperateSolicitudContext({
          central: adminCentral,
          admin: allySalesAdmin, userId: user.id,
          seller: sellerSession,
          viewerAllyId: user.aliadoId,
          owner: lockedReservation,
        }) ||
        !documentValuesMatch(
          lockedReservation.clienteDocumento,
          clienteDocumento
        ) ||
        lockedReservationImei !== imei ||
        lockedReservationImei !== deviceUid ||
        lockedReservationPlatform !== plataformaDispositivo ||
        lockedReservation.usuarioId !== creditOwner.usuarioId ||
        lockedReservation.vendedorId !== creditOwner.vendedorId ||
        lockedReservation.sedeId !== creditOwner.sedeId ||
        lockedReservation.aliadoId !== creditOwner.aliadoId
      ) {
        return NextResponse.json(
          {
            code: "SOLICITUD_RESERVA_CAMBIO",
            error:
              "La reserva de la solicitud cambió durante el cierre. Actualiza el expediente e intenta nuevamente.",
          },
          { status: 409 }
        );
      }
      if (lockedReservation.withdrawalPending) {
        return withdrawalPendingResponse();
      }
    }
    await requireDraftImeiConfirmation(solicitudReservation.id);
    const iphoneAnalystEnrollmentReview = isIphoneCredit
      ? await getIphoneEnrollmentReviewForSolicitud({
          solicitudId: solicitudReservation.id,
          document: clienteDocumento.replace(/\D/g, ""),
          imei,
        })
      : null;
    const iphoneAnalystEnrollmentVerified = Boolean(
      iphoneAnalystEnrollmentReview
    );
    const iphoneEnrollmentConfirmedAt = iphoneAnalystEnrollmentReview
      ? toNullableDate(iphoneAnalystEnrollmentReview.approvedAt)
      : null;

    const soldDevice = await prisma.credito.findFirst({
      where: {
        estado: {
          not: "ANULADO",
        },
        OR: [{ imei }, { deviceUid }],
      },
      select: {
        id: true,
        folio: true,
        imei: true,
        deviceUid: true,
      },
    });

    if (soldDevice) {
      return NextResponse.json(
        {
          error: `Este IMEI/deviceUid ya fue vendido en el credito ${soldDevice.folio}. No se puede crear otra venta con el mismo equipo.`,
        },
        { status: 400 }
      );
    }

    // La autorización de un segundo crédito es independiente de las excepciones
    // históricas y no elimina las verificaciones de entrega ni de aprobación.
    const documentCanSkipDeliveryVerification = false;
    await ensureSecondCreditAuthorizationSchema();
    await assertSecondCreditEligibility(prisma, clienteDocumento);

    if (!equipoMarca || !equipoModelo) {
      return NextResponse.json(
        { error: "Debes ingresar la marca y el modelo del equipo" },
        { status: 400 }
      );
    }

    if (valorEquipoTotal <= 0) {
      return NextResponse.json(
        { error: "Debes ingresar el valor total del equipo" },
        { status: 400 }
      );
    }

    if (cuotaInicial < 0 || cuotaInicial > valorEquipoTotal) {
      return NextResponse.json(
        { error: "La cuota inicial no puede superar el valor total del equipo" },
        { status: 400 }
      );
    }

    if (
      !signedTermsSnapshot &&
      !isIphoneCredit &&
      cuotaInicialInput > 0 &&
      cuotaInicialInput < cuotaInicialMinima
    ) {
      return NextResponse.json(
        {
          error: `La cuota inicial minima es ${Math.round(cuotaInicialMinima).toLocaleString("es-CO")}`,
        },
        { status: 400 }
      );
    }

    if (!signedTermsSnapshot && iphoneInstallmentLimit.outsideRange) {
      return NextResponse.json(
        { error: iphoneInstallmentLimit.message },
        { status: 400 }
      );
    }

    if (montoCredito <= 0) {
      return NextResponse.json(
        { error: "El saldo financiado debe ser mayor a 0" },
        { status: 400 }
      );
    }

    if (plazoMeses <= 0) {
      return NextResponse.json(
        { error: "Debes indicar el numero de cuotas" },
        { status: 400 }
      );
    }

    const veriffValidationId = Math.trunc(toNumber(body.veriffValidationId));
    // The DataCredito prequalification flow always continues through the
    // existing identity validation before a credit can be created. Keeping
    // this conditional preserves the previous Veriff mode when the feature is
    // disabled.
    const veriffRequired = !aucoContract && (dataCreditoRequired || isVeriffRequired());
    const veriffSummary = getVeriffPublicSummary();
    let veriffValidation =
      veriffValidationId > 0
        ? await getVeriffValidationById(veriffValidationId)
        : null;

    if (veriffValidationId > 0 && !veriffValidation) {
      return NextResponse.json(
        { error: "La validacion Veriff indicada no existe." },
        { status: 404 }
      );
    }

    if (veriffValidation) {
      const decisionIdentity = extractVeriffIdentityData(
        veriffValidation.decisionPayload
      );
      const webhookIdentity = extractVeriffIdentityData(
        veriffValidation.webhookPayload
      );
      const decisionIdentityEvidence = extractVeriffIdentityDocumentEvidence(
        veriffValidation.decisionPayload
      );
      const webhookIdentityEvidence = extractVeriffIdentityDocumentEvidence(
        veriffValidation.webhookPayload
      );
      if (!canAccessVeriffValidation(user, veriffValidation, sellerSession)) {
        return NextResponse.json(
          {
            error:
              "La validacion Veriff no pertenece a la solicitud autorizada.",
          },
          { status: 403 }
        );
      }

      if (veriffValidation.draftId !== solicitudReservation.id) {
        return NextResponse.json(
          {
            code: "DATACREDITO_VERIFF_SOLICITUD_MISMATCH",
            error:
              "La validacion facial no corresponde a la solicitud autorizada. El credito fue rechazado.",
          },
          { status: 409 }
        );
      }

      if (dataCreditoAssessment) {
        if (veriffValidation.creditoId) {
          return NextResponse.json(
            {
              code: "DATACREDITO_VERIFF_ALREADY_LINKED",
              error:
                "La validacion facial ya esta asociada a otro credito. Este credito fue rechazado para evitar reutilizar la identidad.",
            },
            { status: 409 }
          );
        }

        const latestVeriffRows = await prisma.$queryRawUnsafe<
          Array<{ id: number }>
        >(
          `
            SELECT validation."id"
            FROM "VeriffIdentityValidation" validation
            WHERE validation."draftId" = $1
            ORDER BY validation."id" DESC
            LIMIT 1
          `,
          solicitudReservation.id
        );
        if (Number(latestVeriffRows[0]?.id || 0) !== veriffValidation.id) {
          return NextResponse.json(
            {
              code: "DATACREDITO_VERIFF_ATTEMPT_SUPERSEDED",
              error:
                "Esta validación facial fue reemplazada por un intento más reciente. Retoma la validación vigente antes de finalizar.",
              retryable: true,
            },
            { status: 409 }
          );
        }

        if (isVeriffApproved(veriffValidation)) {
          const identityComparison = compareDataCreditoVeriffIdentityEvidence(
            [decisionIdentityEvidence, webhookIdentityEvidence],
            clienteDocumento
          );

          if (!identityComparison.ok) {
            const rejectionCode = getDataCreditoVeriffIdentityRejectionCode(
              identityComparison.status
            );
            if (
              identityComparison.status === "conflict" ||
              identityComparison.status === "missing"
            ) {
              return NextResponse.json(
                {
                  code: rejectionCode,
                  error:
                    identityComparison.status === "conflict"
                      ? "Veriff devolvió datos de identidad contradictorios. La solicitud no fue rechazada: repite la validación facial."
                      : "Veriff todavía no devolvió una cédula verificable. La solicitud no fue rechazada: espera el resultado o repite la validación facial.",
                  retryable: true,
                },
                { status: 409 }
              );
            }
            const rejectionMessage =
              identityComparison.status === "invalid-format"
                ? "La validacion facial devolvio una cedula invalida. El credito fue rechazado."
                : identityComparison.status === "invalid-document-type"
                  ? "La validacion facial no corresponde a una cedula de ciudadania. El credito fue rechazado."
                  : identityComparison.status === "invalid-document-country"
                    ? "La validacion facial no corresponde a un documento colombiano. El credito fue rechazado."
                    : "La cedula de la validacion facial no coincide con la cedula consultada en DataCredito. El credito fue rechazado.";

            const applicationRejected = await rejectVeriffDraftForIdentityFailure(
              veriffValidation,
              rejectionCode,
              dataCreditoAssessment.id
            );
            if (!applicationRejected) {
              return NextResponse.json(
                {
                  code: "DATACREDITO_VERIFF_STATE_CHANGED",
                  error:
                    "La validación facial cambió antes de registrar el rechazo. Revisa el intento vigente y vuelve a intentarlo.",
                  retryable: true,
                },
                { status: 409 }
              );
            }
            return NextResponse.json(
              {
                code: rejectionCode,
                error: rejectionMessage,
              },
              { status: 409 }
            );
          }
        }
      } else {
        const verifiedIdentity = decisionIdentity || webhookIdentity;
        const verifiedDocument = sanitizeText(
          verifiedIdentity?.documentNumber || veriffValidation.clienteDocumento
        );
        const storedValidationDocument = sanitizeText(
          veriffValidation.clienteDocumento
        );
        const verifiedDocumentIsNumeric =
          documentDigits(verifiedDocument).length >= 5;
        const verifiedDocumentMatches = documentValuesMatch(
          verifiedDocument,
          clienteDocumento
        );
        const storedValidationDocumentMatches = documentValuesMatch(
          storedValidationDocument,
          clienteDocumento
        );
        const validationDocumentAvailable = Boolean(
          verifiedDocumentIsNumeric ||
            documentDigits(storedValidationDocument).length >= 5 ||
            verifiedDocumentMatches ||
            storedValidationDocumentMatches
        );

        if (
          (verifiedDocumentIsNumeric && !verifiedDocumentMatches) ||
          (!verifiedDocumentIsNumeric &&
            documentKey(verifiedDocument) &&
            !verifiedDocumentMatches &&
            !storedValidationDocumentMatches)
        ) {
          return NextResponse.json(
            {
              error:
                "La validacion Veriff no corresponde a la cedula de este credito.",
            },
            { status: 409 }
          );
        }

        if (
          veriffRequired &&
          isVeriffApproved(veriffValidation) &&
          !validationDocumentAvailable
        ) {
          return NextResponse.json(
            {
              error:
                "Veriff aprobo la identidad, pero no retorno un documento verificable para este credito.",
            },
            { status: 409 }
          );
        }
      }
    }

    if (veriffRequired && !veriffSummary.configured) {
      return NextResponse.json(
        {
          error:
            "Veriff esta requerido, pero no esta configurado en el servidor.",
        },
        { status: 503 }
      );
    }

    const veriffCannotFinalize = veriffValidation
      ? !isVeriffApproved(veriffValidation)
      : veriffRequired;

    if (veriffCannotFinalize) {
      return NextResponse.json(
        {
          code: "VERIFF_APPROVAL_REQUIRED",
          error:
            "Debes aprobar la validacion de identidad en Veriff antes de finalizar el credito.",
          retryable: true,
          identityValidation: veriffValidation
            ? {
                id: veriffValidation.id,
                status: veriffValidation.status,
                decision: veriffValidation.decision,
                lastError: veriffValidation.lastError,
              }
            : null,
        },
        { status: 409 }
      );
    }

    const veriffApprovedForEvidence = Boolean(
      veriffValidation && isVeriffApproved(veriffValidation)
    );
    const identityProvider = aucoContract ? "AUCO" : veriffApprovedForEvidence ? "Veriff" : null;

    if (!contratoAceptado) {
      return NextResponse.json(
        { error: "Debes confirmar la aceptacion del contrato digital" },
        { status: 400 }
      );
    }

    const creditClosureReadiness = getCreditClosureReadiness({
      platform: plataformaDispositivo,
      enrollmentConfirmed: isIphoneCredit
        ? iphoneAnalystEnrollmentVerified
        : true,
      cedulaFrenteDataUrl: contratoCedulaFrenteDataUrl,
      cedulaRespaldoDataUrl: contratoCedulaRespaldoDataUrl,
      selfieCedulaDataUrl: iphoneSelfieCedulaDataUrl,
      fotoEntregaDataUrl,
      fotoRemisionDataUrl,
    });
    const missingIphoneRequiredEvidence =
      creditClosureReadiness.missingEvidence;

    if (
      requiresDeliveryEvidence &&
      iphoneIdentityHashes.length === 3 &&
      hasDuplicateEvidenceValues(iphoneIdentityHashes)
    ) {
      return NextResponse.json(
        {
          code: isIphoneCredit
            ? "IPHONE_IDENTITY_EVIDENCE_DUPLICATED"
            : "ANDROID_IDENTITY_EVIDENCE_DUPLICATED",
          error: "Las fotos de la cedula y la selfie con cedula deben ser imagenes diferentes.",
        },
        { status: 400 }
      );
    }

    if (missingIphoneRequiredEvidence.length) {
      const labels = missingIphoneRequiredEvidence.map((key) =>
        key === "cedulaFrente"
          ? "la foto frontal de la cedula"
          : key === "cedulaRespaldo"
            ? "la foto posterior de la cedula"
            : key === "selfieCedula"
              ? "la selfie con la cedula en la mano"
              : key === "fotoEntrega"
                ? "la foto de entrega"
                : "la foto de remision"
      );
      const missingLabel =
        labels.length > 1
          ? `${labels.slice(0, -1).join(", ")} y ${labels[labels.length - 1]}`
          : labels[0];

      return NextResponse.json(
        {
          code: isIphoneCredit
            ? "IPHONE_CLOSURE_EVIDENCE_REQUIRED"
            : "ANDROID_CLOSURE_EVIDENCE_REQUIRED",
          error: `Debes cargar ${missingLabel} antes de finalizar el credito ${isIphoneCredit ? "iPhone" : "Android"}.`,
          missing: missingIphoneRequiredEvidence,
        },
        { status: 400 }
      );
    }

    if (!contratoFotoDataUrl && !identityProvider) {
      return NextResponse.json(
        { error: "Debes tomar la selfie del cliente para el contrato" },
        { status: 400 }
      );
    }

    if (
      (!contratoCedulaFrenteDataUrl || !contratoCedulaRespaldoDataUrl) &&
      !identityProvider
    ) {
      return NextResponse.json(
        { error: "Debes capturar la cedula por ambos lados" },
        { status: 400 }
      );
    }

    if (!contratoFirmaDataUrl && !hasSignedContract) {
      return NextResponse.json(
        { error: "Debes capturar la firma digital del cliente" },
        { status: 400 }
      );
    }

    if (!pagareAceptado) {
      return NextResponse.json(
        { error: "Debes validar el pagare digital antes de finalizar la venta" },
        { status: 400 }
      );
    }

    if (!cartaAceptada) {
      return NextResponse.json(
        { error: "Debes confirmar la carta de instrucciones antes de finalizar" },
        { status: 400 }
      );
    }

    if (!autorizacionDatosAceptada) {
      return NextResponse.json(
        { error: "Debes aceptar la autorizacion de tratamiento de datos" },
        { status: 400 }
      );
    }

    if (isIphoneCredit && !creditClosureReadiness.enrollmentConfirmed) {
      return NextResponse.json(
        {
          code: "IPHONE_ENROLLMENT_REQUIRED",
          error: "Debes confirmar el enrolamiento del iPhone antes de finalizar el credito.",
        },
        { status: 400 }
      );
    }

    const allowPendingDeliveryClose =
      ALLOW_TEST_CREDIT_CLOSE_WITHOUT_DELIVERY_VALIDATION ||
      documentCanSkipDeliveryVerification ||
      iphoneAnalystEnrollmentVerified;

    if (!isEqualityConfigured() && !allowPendingDeliveryClose) {
      return NextResponse.json(
        {
          error:
            "No se puede finalizar el credito porque Zero Touch no esta configurado.",
        },
        { status: 503 }
      );
    }

    if (creditRiskAuthorization?.source === "INTERNAL_EXCEPTION" && creditRiskAuthorization.exceptionId &&
        dataCreditoAssessmentMatch && requestedSolicitudId) {
      const match = { ...dataCreditoAssessmentMatch, solicitudId: requestedSolicitudId,
        exceptionId: creditRiskAuthorization.exceptionId, actorUserId: user.id };
      const claimed = await (await import("@/lib/datacredito/risk-exception")).claimCreditRiskException(match);
      if (!claimed) return NextResponse.json({ code: "CREDIT_RISK_EXCEPTION_INVALID",
        error: "La autorización interna ya fue utilizada, venció o está siendo procesada." }, { status: 409 });
      creditRiskExceptionClaim = { match, claimToken: claimed.claimToken };
    }
    if (dataCreditoAssessment && dataCreditoAssessmentMatch && creditRiskAuthorization?.source !== "INTERNAL_EXCEPTION") {
      const claimed = await claimDataCreditoAssessment(
        dataCreditoAssessmentMatch
      );

      if (!claimed) {
        const recovery = await recoverDataCreditoCredit(
          dataCreditoAssessmentMatch,
          requestedSolicitudId,
          adminCentral
        );
        if (recovery) {
          return recovery;
        }

        return NextResponse.json(
          {
            code: "DATACREDITO_ASSESSMENT_INVALID",
            error:
              "La precalificacion ya fue utilizada, vencio o esta siendo procesada en otra solicitud.",
          },
          { status: 409 }
        );
      }

      dataCreditoClaim = {
        assessmentId: claimed.assessment.id,
        claimToken: claimed.claimToken,
      };
    }


    let equalityUpload: unknown = null;
    let equalityActivate: unknown = null;
    let equalityQuery: unknown = null;
    let equalitySummary:
      | ReturnType<typeof getPayloadSummary>
      | null = null;
    let equalityMeta:
      | ReturnType<typeof getEqualityDeviceMeta>
      | null = null;

    if (
      isEqualityConfigured() &&
      !documentCanSkipDeliveryVerification &&
      !iphoneAnalystEnrollmentVerified
    ) {
      try {
        equalityUpload = await runBusinessSafe(() =>
          uploadEqualityInventoryDevice(deviceUid)
        );
        equalityActivate = await runBusinessSafe(() =>
          activateEqualityFinancingService(deviceUid)
        );
        equalityQuery = await runBusinessSafe(() => queryEqualityDevices(deviceUid));
        equalitySummary = getPayloadSummary(equalityQuery);
        equalityMeta = getEqualityDeviceMeta(equalityQuery);
      } catch (error) {
        console.error("ERROR VALIDANDO ENTREGABILIDAD EN ZERO TOUCH:", error);

        if (!allowPendingDeliveryClose) {
          if (isEqualityApiError(error)) {
            return NextResponse.json(
              {
                error: `Zero Touch no confirmo la entregabilidad: ${error.message}`,
                remoteStatus: error.status,
                remotePayload: error.payload,
              },
              { status: error.status >= 500 ? 502 : error.status }
            );
          }

          return NextResponse.json(
            {
              error:
                "No se pudo validar la entregabilidad del dispositivo antes de crear el credito.",
            },
            { status: 502 }
          );
        }
      }
    }

    if (!equalityMeta?.deliveryStatus?.ready && !allowPendingDeliveryClose) {
      return NextResponse.json(
        {
          error:
            equalityMeta?.deliveryStatus?.detail ||
            "Zero Touch no reporta el equipo como entregable.",
          deliveryStatus: equalityMeta?.deliveryStatus || null,
          equality: equalitySummary && equalityMeta
            ? {
                upload: equalityUpload,
                activate: equalityActivate,
                query: equalityQuery,
                ...equalitySummary,
                ...equalityMeta,
              }
            : null,
        },
        { status: 409 }
      );
    }
    const administrativeDeliveryStatus: EqualityDeliveryStatus | null =
      iphoneAnalystEnrollmentVerified && !equalityMeta?.deliveryStatus?.ready
        ? {
            label: "Enrolamiento iPhone verificado",
            detail:
              "Entrega permitida con aprobacion especializada de enrolamiento iPhone.",
            ready: true,
            tone: "emerald",
          }
        : documentCanSkipDeliveryVerification && !equalityMeta?.deliveryStatus?.ready
        ? {
            label: "Entrega autorizada",
            detail:
              "Entrega permitida sin verificar dispositivo por excepcion administrativa.",
            ready: true,
            tone: "emerald",
          }
        : null;
    const effectiveDeliveryStatus =
      administrativeDeliveryStatus || equalityMeta?.deliveryStatus || null;
    const pendingDeliveryWarning = administrativeDeliveryStatus
      ? iphoneAnalystEnrollmentVerified
        ? "Credito iPhone creado con aprobacion especializada de enrolamiento."
        : "Credito creado con excepcion administrativa: entrega permitida sin verificar dispositivo."
      : ALLOW_TEST_CREDIT_CLOSE_WITHOUT_DELIVERY_VALIDATION &&
          !equalityMeta?.deliveryStatus?.ready
        ? "Credito creado en modo prueba: la validacion final de entrega quedo pendiente."
        : undefined;

    const iphoneEnrollmentAudit = iphoneAnalystEnrollmentReview
      ? {
          confirmado: true,
          fuente: "ANALISTA_ENROLAMIENTO",
          reviewId: iphoneAnalystEnrollmentReview.id,
          decision: iphoneAnalystEnrollmentReview.decision,
          analista: iphoneAnalystEnrollmentReview.analystName,
          analistaId: iphoneAnalystEnrollmentReview.analystExternalId,
          identityKeyVersion:
            iphoneAnalystEnrollmentReview.identityKeyVersion,
          grantId: iphoneAnalystEnrollmentReview.grantId,
          grantEmitidoPor: iphoneAnalystEnrollmentReview.grantIssuedBy,
          checklistVersion: iphoneAnalystEnrollmentReview.checklistVersion,
          checklist: iphoneAnalystEnrollmentReview.checklist,
          checklistHash: iphoneAnalystEnrollmentReview.checklistHash,
          correlationId: iphoneAnalystEnrollmentReview.correlationId,
          confirmadoAt: iphoneEnrollmentConfirmedAt?.toISOString(),
          registradoAt: new Date().toISOString(),
          solicitudId: solicitudReservation.id,
          imei,
          deviceUid,
        }
      : null;
    const signedIdentityPayload = firmaSeguroProcess?.draftPayload &&
      typeof firmaSeguroProcess.draftPayload === "object" && !Array.isArray(firmaSeguroProcess.draftPayload)
        ? firmaSeguroProcess.draftPayload as Record<string, unknown> : null;
    // Reuse the identity metadata bound to the completed signature. Legacy signed
    // documents remain deliverable without introducing a new names prerequisite.
    const firmaSeguroIdentity = signedIdentityPayload?.firmaSeguroIdentity
      ? readFirmaSeguroFullNameIdentity(signedIdentityPayload.firmaSeguroIdentity,
          { fullName: clienteNombreFinal, documentNumber: clienteDocumento })
      : dataCreditoFullNameOnly && !hasAuthoritativeSignedIdentity && veriffValidation
        ? firmaSeguroFullNameIdentityFromValidation({ fullName: clienteNombreFinal,
            documentNumber: clienteDocumento, validation: veriffValidation,
            expectedDraftId: solicitudReservation.id })
        : null;
    const contratoSnapshot = {
      ...(holderAuthorizationEvidence ? { autorizacionesTitular: {
        ...holderAuthorizationEvidence.checklist,
        acceptedAt: holderAuthorizationEvidence.acceptedAt,
        provider: holderAuthorizationEvidence.provider,
        processUuid: holderAuthorizationEvidence.processUuid,
        signedDocumentSha256: holderAuthorizationEvidence.signedDocumentSha256,
        signedDocumentFileName: holderAuthorizationEvidence.signedDocumentFileName,
        whatsappPhone: holderAuthorizationEvidence.whatsappPhone,
        documentType: holderAuthorizationEvidence.documentType,
        documentNumber: holderAuthorizationEvidence.documentNumber,
        financingTermsChecksum: holderAuthorizationEvidence.financingTermsChecksum,
      } } : {}),
      ...(creditRiskAuthorization?.source === "INTERNAL_EXCEPTION" ? { creditAuthorization: {
        source: creditRiskAuthorization.source, exceptionId: creditRiskAuthorization.exceptionId,
        ...(creditRiskAuthorization.authorizationKind ? { authorizationKind: creditRiskAuthorization.authorizationKind } : {}),
        assessmentId: creditRiskAuthorization.assessment.id, providerStatus: creditRiskAuthorization.assessment.status,
        policyVersion: creditRiskAuthorization.policyVersion, policyRevisionId: creditRiskAuthorization.policyRevisionId,
        expiresAt: creditRiskAuthorization.expiresAt.toISOString(), offer: creditRiskAuthorization.offer,
      } } : {}),
      firmaSeguroIdentity,
      ...(firmaSeguroIdentity && signedIdentityPayload?.firmaSeguroContractNameVersion === 1
        ? { firmaSeguroContractNameVersion: 1 } : {}),
      // Provenance is set by the server; test provider credits earn no commission.
      comisiones: {
        version: 1,
        isTest: ALLOW_TEST_CREDIT_CLOSE_WITHOUT_DELIVERY_VALIDATION ||
          Boolean(dataCreditoAssessment && !["prod", "production"].includes(
            String(dataCreditoAssessment.providerEnvironment).toLowerCase()
          )),
        solicitudId: solicitudReservation.id,
        dataCreditoAssessmentId: dataCreditoAssessment?.id || null,
      },
      template: {
        codigo: "FINSER_CONTRATO_FINANCIACION_EQUIPO_DATOS_HERRAMIENTAS_V3",
        titulo: CONTRACT_TEMPLATE_TITLE,
        vigenteDesde: "2026-04-21",
      },
      dataCreditoIdentity: recoveredCustomerIdentity ? {
        ...recoveredCustomerIdentity,
        ...(dataCreditoFullNameOnly ? {
          queryContext: { source: "DATACREDITO_QUERY", documentNumber: clienteDocumento, documentType: clienteTipoDocumento },
        } : {}),
        effective: dataCreditoFullNameOnly ? { ...recoveredCustomerIdentity.effective } : { ...recoveredCustomerIdentity.effective,
          names: clientePrimerNombre, firstSurname: clientePrimerApellido,
          secondSurname: clienteSegundoApellido, documentType: clienteTipoDocumento,
          documentNumber: clienteDocumento, fullName: clienteNombreFinal, missing: [],
        },
      } : null,
      cliente: {
        segundoApellido: clienteSegundoApellido,
        nombre: clienteNombreFinal,
        primerNombre: clientePrimerNombre,
        primerApellido: clientePrimerApellido,
        tipoDocumento: clienteTipoDocumento,
        cedula: clienteDocumento,
        telefono: clienteTelefono,
        correo: clienteCorreo,
        direccion: clienteDireccion,
        departamento: getColombiaDepartmentLabel(clienteDepartamento),
        ciudad: clienteCiudad,
        genero: clienteGenero,
        estadoCivil: clienteEstadoCivil,
        estrato: clienteEstrato,
        fechaNacimiento: clienteFechaNacimiento.toISOString(),
        fechaExpedicion: clienteFechaExpedicion.toISOString(),
        referenciasFamiliares: [
          {
            nombre: referenciaFamiliar1Nombre,
            parentesco: referenciaFamiliar1Parentesco,
            telefono: referenciaFamiliar1Telefono,
          },
          {
            nombre: referenciaFamiliar2Nombre,
            parentesco: referenciaFamiliar2Parentesco,
            telefono: referenciaFamiliar2Telefono,
          },
        ],
      },
      equipo: {
        marca: equipoMarca,
        modelo: equipoModelo,
        imei,
        plataforma: isIphoneCredit ? "IPHONE" : "ANDROID",
        // Se conserva la llave historica para lectores anteriores, pero su
        // valor ya proviene exclusivamente de la revision del analista.
        enrolamientoManualVerificado: iphoneAnalystEnrollmentVerified,
        enrolamientoManualAuditoria: iphoneEnrollmentAudit,
        enrolamientoAnalistaVerificado: iphoneAnalystEnrollmentVerified,
        enrolamientoAnalistaAuditoria: iphoneEnrollmentAudit,
        catalogoId: catalogItem?.id || null,
        precioBaseVenta: precioBaseVentaCatalogo,
        excedentePrecioBase: precioBaseVentaCatalogo
          ? Math.max(0, valorEquipoTotal - precioBaseVentaCatalogo)
          : 0,
      },
      financiero: {
        cuotaInicial,
        saldoBaseFinanciado: financialPlan.saldoBaseFinanciado,
        saldoFinanciado: montoCredito,
        totalFianzaPagar: financialPlan.valorFianza,
        tasaInteresEa: financialPlan.tasaInteresEa,
        valorInteres: financialPlan.valorInteres,
        fianzaPorcentaje: financialPlan.fianzaPorcentaje,
        valorFianza: financialPlan.valorFianza,
        metodoCalculo: amortizationPlan.metodo,
        calculoVersion: amortizationPlan.version,
        tasaPeriodo: amortizationPlan.tasaPeriodo,
        periodosPorAno: amortizationPlan.periodosPorAno,
        fianzaCuotaPorcentaje: amortizationPlan.fianzaCuotaPorcentaje,
        fianzaTotalPorcentaje:
          resolvedPolicyFinancialSettings.fianzaTotalPorcentaje,
        fianzaModalidad: resolvedPolicyFinancialSettings.fianzaModalidad,
        seguroCuotaPorcentaje: amortizationPlan.seguroCuotaPorcentaje,
        tasaPeriodoDecimales:
          resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
        redondeoComercial:
          resolvedPolicyFinancialSettings.redondeoComercial,
        cuotaCreditoExacta: amortizationPlan.cuotaCredito,
        cuotaFianzaExacta: amortizationPlan.cuotaFianza,
        cuotaSeguroExacta: amortizationPlan.cuotaSeguro,
        cuotaTotalExacta: amortizationPlan.cuotaTotal,
        cuotaComercial: amortizationPlan.cuotaComercial,
        ...(amortizationPlan.version === ARES_COMMERCIAL_AMORTIZATION_VERSION
          ? {
              cuotaPactada: amortizationPlan.cuotaCobro,
              totalPagarExacto: amortizationPlan.montoTotalExacto,
              descuentoRedondeo: amortizationPlan.descuentoRedondeo,
            }
          : {}),
        valorSeguro: amortizationPlan.valorSeguroTotal,
        valorCuota,
        origenParametros: financialParameterOrigins,
        selloFinanciero: financingTermsSeal,
        dataCredito: dataCreditoAssessment
          ? {
              assessmentId: dataCreditoAssessment.id,
              ...(creditRiskAuthorization?.source === "INTERNAL_EXCEPTION" ? {
                authorizationSource: creditRiskAuthorization.source,
                creditRiskExceptionId: creditRiskAuthorization.exceptionId,
                ...(creditRiskAuthorization.authorizationKind ? { authorizationKind: creditRiskAuthorization.authorizationKind } : {}),
                providerStatus: dataCreditoAssessment.status,
              } : {}),
              policyVersion: dataCreditoPolicyVersion,
              policyRevisionId: dataCreditoPolicyRevisionId,
              policyMaxFinancedAmount: dataCreditoPolicyMaxFinancedAmount,
              manualMaxFinancedAmount:
                dataCreditoCreditLimit?.manualLimit?.maxFinancedAmount ?? null,
              resolvedMaxFinancedAmount: dataCreditoMaxFinancedAmount,
              maxFinancedAmount: dataCreditoMaxFinancedAmount,
              financingLimitSource:
                dataCreditoCreditLimit?.source || "POLICY",
              manualCreditLimitId:
                dataCreditoCreditLimit?.manualLimit?.id || null,
              manualCreditLimitVersion:
                dataCreditoCreditLimit?.manualLimit?.version || null,
              manualCreditLimitDocumentLast4:
                dataCreditoCreditLimit?.manualLimit?.documentLast4 || null,
              effectiveMaxFinancedAmount:
                dataCreditoEffectiveMaxFinancedAmount,
              initialPaymentCalculationVersion: "BALANCE_LIMIT_V2",
              platformInitialPayment:
                initialPaymentBreakdown.platformInitialPayment,
              dataCreditoInitialPayment:
                initialPaymentBreakdown.dataCreditoInitialPayment,
              dataCreditoInitialPaymentAdjustment:
                initialPaymentBreakdown.dataCreditoInitialPaymentAdjustment,
              installmentCount: dataCreditoFinancingTerms?.installmentCount,
              maxInstallmentCount: dataCreditoFinancingTerms?.installmentCount,
              selectedInstallmentCount: plazoMeses,
              maxInstallmentAmount:
                dataCreditoFinancingTerms?.maxInstallmentAmount,
              usedLegacyFinancingTermsFallback:
                dataCreditoFinancingTerms?.usedLegacyFallback,
              excessToInitial:
                initialPaymentBreakdown.dataCreditoInitialPaymentAdjustment,
            }
          : null,
        valorTotalEquipo: valorEquipoTotal,
        cuotas: plazoMeses,
        frecuenciaPago,
        fechaPrimerPago: fechaPrimerPago.toISOString(),
      },
      financiador: {
        domicilio: "Ibague - Tolima",
        nit: "902052909-4",
        razonSocial: "FINSER PAY S.A.S.",
      },
      firma: {
        fechaHora: contratoAceptadoAt.toISOString(),
        ...(aucoContract ? { ip: null, ipCierre: contratoIp } : { ip: contratoIp }),
        proveedorDigital: aucoContract ? "AUCO" : firmaSeguroPasoContratos ? "FirmaSeguro" : null,
        canalProveedorDigital: aucoContract ? aucoContract.signatureChannel?.toUpperCase() ?? null :
          firmaSeguroPasoContratos ? "WHATSAPP" : null,
        procesoUuid: aucoContract?.processUuid || firmaSeguroProcess?.processUuid || null,
        ...(aucoContract ? { sha256: aucoContract.signedHash, borradorId: solicitudReservation.id,
          canalInvitacion: aucoContract.invitationChannel?.toUpperCase() ?? null,
          canalOtp: aucoContract.otpMethod?.toUpperCase() ?? null,
          avisoFinalRecibidoAt: aucoContract.finishNoticeAt?.toISOString() ?? null,
          verificadoAtFinser: aucoContract.completedAt.toISOString(),
          revision: aucoContract.revision } : {}),
        firmadoAtProveedor: aucoContract ? aucoContract.providerSignedAt?.toISOString() ?? null :
          firmaSeguroProcess?.completedAt instanceof Date
            ? firmaSeguroProcess.completedAt.toISOString()
            : firmaSeguroProcess?.completedAt || null,
        documentoFirmado: aucoContract?.fileName || firmaSeguroProcess?.signedDocumentFileName || null,
      },
      evidencia: {
        selfieRegistrada: Boolean(
          contratoSelfieDataUrl || identityProvider
        ),
        cedulaFrenteRegistrada: Boolean(
          contratoCedulaFrenteDataUrl || identityProvider
        ),
        cedulaRespaldoRegistrada: Boolean(
          contratoCedulaRespaldoDataUrl || identityProvider
        ),
        autenticidad: {
          autenticadoCon: [
            ...(aucoContract ? ["AUCO Face"] : ["Correo electronico", "Direccion IP"]),
            "Fotografia",
            "Cedula frente",
            "Cedula respaldo",
            "Firma digital",
            ...(requiresDeliveryEvidence
              ? ["Foto de entrega", "Foto de remision"]
              : []),
            ...(veriffValidation ? ["Veriff"] : []),
          ],
          email: clienteCorreo,
          ...(aucoContract ? { ip: null, ipCierre: contratoIp } : { ip: contratoIp }),
          firmadoAt: aucoContract ? aucoContract.providerSignedAt?.toISOString() ?? null : contratoAceptadoAt.toISOString(),
          documento: clienteDocumento,
        },
        identidad: aucoContract ? { provider: "AUCO", status: aucoContract.identityStatus ?? null, approved: true,
          canal: aucoContract.channel?.toUpperCase() ?? null,
          approvedAt: aucoContract.identityApprovedAt.toISOString(), processUuid: aucoContract.processUuid }
          : buildVeriffSnapshot(veriffValidation),
        selfieConCedula: iphoneSelfieCedulaDataUrl
          ? {
              registrada: true,
              capturedAt: iphoneSelfieCedulaCapturedAt,
              source: iphoneSelfieCedulaSource,
              ip: contratoIp,
              email: clienteCorreo,
              sha256: hashImageDataUrl(iphoneSelfieCedulaDataUrl),
            }
          : null,
        selfie: {
          registrada: Boolean(contratoSelfieDataUrl || identityProvider),
          capturedAt: contratoSelfieCapturedAt,
          source:
            contratoSelfieSource || identityProvider,
          ip: contratoIp,
          email: clienteCorreo,
        },
        cedulaFrente: {
          registrada: Boolean(
            contratoCedulaFrenteDataUrl || identityProvider
          ),
          capturedAt: contratoCedulaFrenteCapturedAt,
          source:
            contratoCedulaFrenteSource ||
            identityProvider,
          ip: contratoIp,
          email: clienteCorreo,
        },
        cedulaRespaldo: {
          registrada: Boolean(
            contratoCedulaRespaldoDataUrl || identityProvider
          ),
          capturedAt: contratoCedulaRespaldoCapturedAt,
          source:
            contratoCedulaRespaldoSource ||
            identityProvider,
          ip: contratoIp,
          email: clienteCorreo,
        },
        fotoEntrega: fotoEntregaDataUrl
          ? {
              registrada: true,
              capturedAt: fotoEntregaCapturedAt,
              source: fotoEntregaSource,
              ip: contratoIp,
              email: clienteCorreo,
              sha256: fotoEntregaSha256,
            }
          : null,
        fotoRemision: fotoRemisionDataUrl
          ? {
              registrada: true,
              capturedAt: fotoRemisionCapturedAt,
              source: fotoRemisionSource,
              ip: contratoIp,
              email: clienteCorreo,
              sha256: fotoRemisionSha256,
            }
          : null,
        videoAprobacion: {
          registrado: Boolean(contratoVideoAprobacionDataUrl),
          capturedAt: contratoVideoAprobacionCapturedAt,
          source: contratoVideoAprobacionSource,
          durationSeconds: contratoVideoAprobacionDurationSeconds,
          ip: contratoIp,
          email: clienteCorreo,
          dataUrl: contratoVideoAprobacionDataUrl || null,
        },
      },
      otp: {
        canal: contratoOtpCanal || null,
        destino: contratoOtpDestino || null,
        verificadoAt: contratoOtpVerificadoAt?.toISOString() || null,
      },
      pagare: {
        numero: pagareNumero,
        titulo: PAGARE_TEMPLATE_TITLE,
        valorTotal: montoCredito,
        cuotas: plazoMeses,
        frecuenciaPago,
        valorCuota,
        fecha: contratoAceptadoAt.toISOString(),
        fechaPrimerPago: fechaPrimerPago.toISOString(),
        aceptadoAt: contratoAceptadoAt.toISOString(),
        tipoDocumento: clienteTipoDocumento,
        deudor: {
          nombre: clienteNombreFinal,
          documento: clienteDocumento,
        },
        acreedor: {
          nombre: "FINSER PAY S.A.S.",
          nit: "902052909-4",
          ciudadCumplimiento: "Ibague - Tolima",
        },
        clausulasLegacy: [
          "PRIMERA – FORMA DE PAGO",
          "SEGUNDA – VENCIMIENTO ANTICIPADO",
          "TERCERA – INTERESES",
          "CUARTA – GASTOS DE COBRANZA",
          "QUINTA – AUTORIZACION",
          "SEXTA – ESPACIOS EN BLANCO",
          "SEPTIMA – MERITO EJECUTIVO",
        ],
        clausulas: PAGARE_CLAUSE_LABELS,
      },
      cartaInstrucciones: {
        titulo: INSTRUCTION_LETTER_TITLE,
        fecha: contratoAceptadoAt.toISOString(),
        aceptadoAt: contratoAceptadoAt.toISOString(),
        confirmada: cartaAceptada,
        deudor: {
          nombre: clienteNombreFinal,
          primerNombre: clientePrimerNombre,
          primerApellido: clientePrimerApellido,
          cedula: clienteDocumento,
        },
        tipoDocumento: clienteTipoDocumento,
        pagareNumero,
        clausulas: [
          ...INSTRUCTION_LETTER_CLAUSE_LABELS,
        ],
      },
      autorizacionDatos: {
        titulo: DATA_AUTHORIZATION_TITLE,
        fecha: contratoAceptadoAt.toISOString(),
        aceptadoAt: contratoAceptadoAt.toISOString(),
        confirmada: autorizacionDatosAceptada,
        titular: {
          nombre: clienteNombreFinal,
          documento: clienteDocumento,
          tipoDocumento: clienteTipoDocumento,
        },
        clausulas: DATA_AUTHORIZATION_CLAUSE_LABELS,
      },
      clausulasLegacy: [
        "PRIMERA – OBJETO",
        "SEGUNDA – VALOR Y CONDICIONES",
        "TERCERA – MORA",
        "CUARTA – AUTORIZACION DE CONTROL DEL DISPOSITIVO",
        "QUINTA – PROPIEDAD Y GARANTIA",
        "SEXTA – AUTORIZACION DE HABEAS DATA",
        "SEPTIMA – DECLARACIONES DEL CLIENTE",
        "OCTAVA – MERITO EJECUTIVO",
        "NOVENA – VALIDEZ DIGITAL",
        "DECIMA – PRUEBA",
      ],
      clausulas: CONTRACT_CLAUSE_LABELS,
    };

    const amortizationPersistencePlan = {
      calculoVersion: amortizationPlan.version,
      frecuenciaPago: amortizationPlan.frecuenciaPago,
      periodosPorAnio: amortizationPlan.periodosPorAno,
      numeroCuotas: amortizationPlan.numeroCuotas,
      valorVenta: amortizationPlan.valorVenta,
      cuotaInicial: amortizationPlan.cuotaInicial,
      valorFinanciado: amortizationPlan.valorFinanciado,
      tasaInteresEaPorcentaje: amortizationPlan.tasaInteresEa,
      tasaPeriodo: amortizationPlan.tasaPeriodo,
      fianzaCuotaPorcentaje: amortizationPlan.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: amortizationPlan.seguroCuotaPorcentaje,
      cuotaCreditoExacta: amortizationPlan.cuotaCredito,
      cuotaFianzaExacta: amortizationPlan.cuotaFianza,
      cuotaSeguroExacta: amortizationPlan.cuotaSeguro,
      cuotaTotalExacta: amortizationPlan.cuotaTotal,
      cuotaComercial: amortizationPlan.cuotaComercial,
      totalInteres: amortizationPlan.valorInteresTotal,
      totalFianza: amortizationPlan.valorFianzaTotal,
      totalSeguro: amortizationPlan.valorSeguroTotal,
      totalPagar: amortizationPlan.montoTotal,
      aprobadoAt: contratoAceptadoAt,
      cuotas: amortizationPlan.cuotas,
    };
    const amortizationParametersSnapshot = {
      metodo: amortizationPlan.metodo,
      calculoVersion: amortizationPlan.version,
      ...(amortizationPlan.version === ARES_COMMERCIAL_AMORTIZATION_VERSION
        ? {
            cuotaPactada: amortizationPlan.cuotaCobro,
            totalPagarExacto: amortizationPlan.montoTotalExacto,
            descuentoRedondeo: amortizationPlan.descuentoRedondeo,
          }
        : {}),
      origenFianza: resolvedPolicyFinancialSettings.fianzaModalidad,
      fuenteFianza: resolvedPolicyFinancialSettings.fianzaSource,
      fianzaTotalPorcentaje:
        resolvedPolicyFinancialSettings.fianzaTotalPorcentaje,
      tasaPeriodoDecimales:
        resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
      redondeoComercial:
        resolvedPolicyFinancialSettings.redondeoComercial,
      origenParametros: financialParameterOrigins,
      dataCreditoAssessmentId: dataCreditoAssessment?.id || null,
      dataCreditoPolicyVersion,
      dataCreditoPolicyRevisionId:
        dataCreditoPolicyRevisionId,
      dataCreditoInstallmentCount:
        dataCreditoFinancingTerms?.installmentCount || null,
      dataCreditoMaxInstallmentCount:
        dataCreditoFinancingTerms?.installmentCount || null,
      dataCreditoSelectedInstallmentCount:
        dataCreditoAssessment ? plazoMeses : null,
      dataCreditoMaxInstallmentAmount:
        dataCreditoFinancingTerms?.maxInstallmentAmount ?? null,
      dataCreditoUsedLegacyFinancingTermsFallback:
        dataCreditoFinancingTerms?.usedLegacyFallback ?? null,
      documentExceptionId: null,
      fechaPrimerPago: fechaPrimerPago.toISOString(),
      financialTermsChecksum: financingTermsSeal.checksum,
    };

    await ensureCreditAmortizationSchema();
    await ensureSolicitudSchema();
    await ensureCreditDeviceReplacementSchema();
    if (process.env.DAPTA_WELCOME_VOICE_ENABLED === "true") await ensureCreditWelcomeVoiceSchema();

    const creditCreateArgs = {
      data: {
        folio,
        fechaCredito,
        clienteDireccion: clienteDireccion || null,
        clienteNombre: clienteNombreFinal,
        clientePrimerNombre: clientePrimerNombre || null,
        clientePrimerApellido: clientePrimerApellido || null,
        clienteTipoDocumento: clienteTipoDocumento || null,
        clienteDocumento: clienteDocumento || null,
        clienteFechaNacimiento,
        clienteFechaExpedicion,
        clienteTelefono: clienteTelefono || null,
        clienteCorreo: clienteCorreo || null,
        clienteDepartamento: clienteDepartamento || null,
        clienteCiudad: clienteCiudad || null,
        clienteGenero: clienteGenero || null,
        imei,
        deviceUid,
        referenciaEquipo: referenciaEquipo || null,
        equipoMarca: equipoMarca || null,
        equipoModelo: equipoModelo || null,
        valorEquipoTotal,
        saldoBaseFinanciado: financialPlan.saldoBaseFinanciado,
        montoCredito,
        cuotaInicial,
        plazoMeses: plazoMeses > 0 ? plazoMeses : null,
        frecuenciaPago,
        tasaInteresEa: financialPlan.tasaInteresEa,
        valorInteres: financialPlan.valorInteres,
        fianzaPorcentaje: financialPlan.fianzaPorcentaje,
        valorFianza: financialPlan.valorFianza,
        valorCuota,
        fechaPrimerPago,
        fechaProximoPago: fechaPrimerPago,
        referenciaPago,
        estado: resolveCreditState({
          deliverable: effectiveDeliveryStatus,
        }),
        deliverableLabel: effectiveDeliveryStatus?.label || null,
        deliverableReady: Boolean(effectiveDeliveryStatus?.ready),
        equalityState: equalityMeta?.deviceState || null,
        equalityService: equalityMeta?.serviceDetails || null,
        equalityPayload: equalityQuery as Prisma.InputJsonValue,
        equalityLastCheckAt: new Date(),
        warrantyUntil: extendDays(15, null),
        contratoAceptadoAt,
        pagareAceptadoAt: contratoAceptadoAt,
        contratoIp,
        contratoFirmaDataUrl,
        contratoFotoDataUrl,
        contratoSelfieDataUrl,
        contratoCedulaFrenteDataUrl,
        contratoCedulaRespaldoDataUrl,
        iphoneSelfieCedulaDataUrl,
        fotoEntregaDataUrl,
        fotoRemisionDataUrl,
        contratoOtpCanal: contratoOtpCanal || null,
        contratoOtpDestino: contratoOtpDestino || null,
        contratoOtpVerificadoAt,
        contratoSnapshot: contratoSnapshot as Prisma.InputJsonValue,
        usuarioId: creditOwner.usuarioId,
        vendedorId: creditOwner.vendedorId,
        sedeId: creditOwner.sedeId,
      },
      include: creditListInclude,
      omit: creditListOmit,
    } satisfies Prisma.CreditoCreateArgs;

    const createCreditWithAmortization = async (
      transaction: Prisma.TransactionClient
    ) => {
      // El guard de lista negra toma primero el lock compartido por cédula.
      // Se vuelve a comprobar el cupo bajo ese lock antes de crear el crédito.
      await assertDocumentNotBlacklisted(clienteDocumento, transaction);
      const secondCreditAuthorization = await assertSecondCreditEligibility(
        transaction,
        clienteDocumento
      );
      let transactionVeriffValidation = veriffValidation;

      await lockCreditDeviceReplacementImeiForCreditCreation(transaction, {
        imei,
        solicitudId: solicitudReservation.id,
      });

      if (veriffValidation) {
        await lockVeriffDraftAttempts(transaction, solicitudReservation.id);
        const latestVeriffRows = await transaction.$queryRawUnsafe<
          VeriffValidationRow[]
        >(
          `
            SELECT validation.*
            FROM "VeriffIdentityValidation" validation
            WHERE validation."draftId" = $1
            ORDER BY validation."id" DESC
            LIMIT 1
            FOR UPDATE
          `,
          solicitudReservation.id
        );
        const lockedVeriffValidation = latestVeriffRows[0] || null;

        if (
          !lockedVeriffValidation ||
          lockedVeriffValidation.id !== veriffValidation.id
        ) {
          throw new VeriffValidationSupersededError();
        }

        if (lockedVeriffValidation.creditoId) {
          throw new VeriffValidationFinalizationError(
            "DATACREDITO_VERIFF_ALREADY_LINKED",
            "La validación facial ya está vinculada a otro crédito. No se creó un crédito nuevo.",
            false
          );
        }

        if (!isVeriffApproved(lockedVeriffValidation)) {
          throw new VeriffValidationFinalizationError(
            "DATACREDITO_VERIFF_STATE_CHANGED",
            "La validación facial cambió antes del cierre. Revisa el estado vigente antes de intentar finalizar nuevamente.",
            true
          );
        }

        if (dataCreditoAssessment) {
          const lockedIdentityComparison =
            compareDataCreditoVeriffIdentityEvidence(
              [
                extractVeriffIdentityDocumentEvidence(
                  lockedVeriffValidation.decisionPayload
                ),
                extractVeriffIdentityDocumentEvidence(
                  lockedVeriffValidation.webhookPayload
                ),
              ],
              clienteDocumento
            );

          if (!lockedIdentityComparison.ok) {
            const retryable =
              lockedIdentityComparison.status === "conflict" ||
              lockedIdentityComparison.status === "missing";
            throw new VeriffValidationFinalizationError(
              getDataCreditoVeriffIdentityRejectionCode(
                lockedIdentityComparison.status
              ),
              retryable
                ? "La evidencia de identidad vigente está incompleta o es contradictoria. La solicitud no fue rechazada: repite la validación facial."
                : "La identidad facial vigente no cumple la coincidencia exigida. El crédito no fue creado.",
              retryable
            );
          }
        }

        transactionVeriffValidation = lockedVeriffValidation;
      }

      const transactionCreditCreateArgs =
        transactionVeriffValidation || secondCreditAuthorization
          ? {
              ...creditCreateArgs,
              data: {
                ...creditCreateArgs.data,
                contratoSnapshot: {
                  ...contratoSnapshot,
                  ...(secondCreditAuthorization
                    ? { segundoCreditoAutorizacion: secondCreditAuthorization }
                    : {}),
                  ...(transactionVeriffValidation
                    ? {
                        evidencia: {
                          ...contratoSnapshot.evidencia,
                          identidad: buildVeriffSnapshot(transactionVeriffValidation),
                        },
                      }
                    : {}),
                } as Prisma.InputJsonValue,
              },
            }
          : creditCreateArgs;
      const credit = await transaction.credito.create(
        transactionCreditCreateArgs
      );
      if (holderAuthorizationEvidence) {
        await persistCreditHolderAuthorization(transaction, credit.id, holderAuthorizationEvidence);
      }
      let persistedCredit = credit;

      if (aucoContract) {
        const { linkAucoEvidence } = await import("@/lib/auco/evidence");
        if (!await linkAucoEvidence(transaction, solicitudReservation.id, credit.id,
          aucoContract.processUuid, aucoContract.revision)) {
          throw new AucoFinalizationError("AUCO_LINK_CONFLICT",
            "La evidencia de AUCO cambió o ya tiene un crédito. Se canceló el cierre.");
        }
      }

      if (firmaSeguroProcess) {
        const linkedFirmaSeguroProcess =
          await linkFirmaSeguroProcessForCredit(
            firmaSeguroProcess.processUuid,
            credit.id,
            solicitudReservation.id,
            transaction
          );

        if (!linkedFirmaSeguroProcess) {
          throw new FirmaSeguroFinalizationError(
            "FIRMASEGURO_LINK_CONFLICT",
            "El proceso de FirmaSeguro cambió durante el cierre. El crédito no fue creado; revisa la solicitud e intenta nuevamente."
          );
        }

        const markedFirmaSeguroCredit =
          await markCreditoFirmaSeguroCompleted(
            credit.id,
            {
              processUuid: firmaSeguroProcess.processUuid,
              status: firmaSeguroProcess.status,
              signedDocumentFileName:
                firmaSeguroProcess.signedDocumentFileName,
              completedAt: firmaSeguroProcess.completedAt || new Date(),
            },
            transaction
          );

        if (!markedFirmaSeguroCredit) {
          throw new FirmaSeguroFinalizationError(
            "FIRMASEGURO_CREDIT_UPDATE_CONFLICT",
            "No se pudo vincular la evidencia firmada al crédito. El crédito no fue creado; intenta nuevamente."
          );
        }

        const refreshedCredit = await transaction.credito.findUnique({
          where: { id: credit.id },
          include: creditListInclude,
          omit: creditListOmit,
        });

        if (!refreshedCredit) {
          throw new FirmaSeguroFinalizationError(
            "FIRMASEGURO_CREDIT_NOT_FOUND",
            "No se pudo confirmar el crédito firmado. El cierre fue cancelado de forma segura."
          );
        }

        persistedCredit = refreshedCredit;
      }

      await persistCreditAmortization(
        transaction as unknown as CreditAmortizationDbClient,
        credit.id,
        amortizationPersistencePlan,
        amortizationParametersSnapshot
      );
      let linkedVeriffValidation = transactionVeriffValidation;
      if (transactionVeriffValidation) {
        linkedVeriffValidation =
          await linkVeriffValidationToCredit(
            transactionVeriffValidation.id,
            credit.id,
            transaction
          );
        if (!linkedVeriffValidation) {
          throw new VeriffValidationFinalizationError(
            "DATACREDITO_VERIFF_LINK_CONFLICT",
            "La validación facial cambió durante el cierre. El crédito no fue creado; intenta nuevamente.",
            true
          );
        }
      }
      // Consume the separate authority in the same transaction, while its
      // authoritative draft is still open. Any later failure rolls it back.
      if (creditRiskExceptionClaim) {
        const consumed = await (await import("@/lib/datacredito/risk-exception")).consumeCreditRiskException({
          ...creditRiskExceptionClaim.match, claimToken: creditRiskExceptionClaim.claimToken, creditId: credit.id,
        }, transaction);
        if (!consumed) throw new Error("CREDIT_RISK_EXCEPTION_CONSUME_CONFLICT");
      }
      const linkedSolicitudId = await completeSolicitudForCredit(
        {
          solicitudId: solicitudReservation.id,
          assessmentId: dataCreditoAssessment?.id || null,
          clienteDocumento,
          imei,
          plataforma: plataformaDispositivo,
          usuarioId: creditOwner.usuarioId,
          vendedorId: creditOwner.vendedorId,
          sedeId: creditOwner.sedeId,
          creditoId: credit.id,
        },
        transaction
      );
      if (!linkedSolicitudId) {
        throw new Error("SOLICITUD_COMPLETION_CONFLICT");
      }
      const voiceWelcome = await enqueueCreditWelcomeVoice(transaction, { creditId: credit.id, source: "NORMAL" });
      return {
        credit: persistedCredit,
        veriffValidation: linkedVeriffValidation,
        voiceWelcomeEnqueued: Boolean(voiceWelcome?.eventId),
      };
    };

    let creationResult;
    if (dataCreditoClaim) {
      const claimedAssessment = dataCreditoClaim;

      creationResult = await prisma.$transaction(async (transaction) => {
        const result = await createCreditWithAmortization(transaction);
        const consumed = await consumeDataCreditoAssessment(
          {
            assessmentId: claimedAssessment.assessmentId,
            claimToken: claimedAssessment.claimToken,
            creditId: result.credit.id,
            solicitudId: requestedSolicitudId || undefined,
            documentNumber: dataCreditoAssessmentMatch?.documentNumber,
          },
          transaction
        );

        if (!consumed) {
          throw new Error("DATACREDITO_ASSESSMENT_CONSUME_CONFLICT");
        }

        return result;
      });
      dataCreditoClaim = null;
    } else {
      creationResult = await prisma.$transaction((transaction) =>
        createCreditWithAmortization(transaction)
      );
      creditRiskExceptionClaim = null;
    }
    // Only a committed outbox event wakes voice. The cron remains the durable fallback.
    if (creationResult.voiceWelcomeEnqueued && process.env.DAPTA_WELCOME_VOICE_ENABLED === "true") {
      try {
        after(async () => {
          try {
            const { dispatchCreditWelcomeVoice } = await import("@/lib/credit-welcome-voice-dispatch");
            await dispatchCreditWelcomeVoice({ limit: 5 });
          } catch {
            console.error("[dapta-welcome-voice] Post-commit wakeup failed; the durable queue remains pending.");
          }
        });
      } catch {
        console.error("[dapta-welcome-voice] Could not schedule post-commit wakeup; the cron will process the queue.");
      }
    }
    const created = creationResult.credit;
    veriffValidation = creationResult.veriffValidation;
    createdCreditId = created.id;
    const serializedCreated = serializeCredit(created);

    // The signed authorization persisted with the credit is the recoverable
    // intent. The worker verifies activation and the original destination.
    if (holderAuthorizationEvidence?.checklist.choices.whatsappCredito && process.env.DAPTA_BIENVENIDA_ENABLED === "true") {
      try {
        after(async () => {
          try {
            const { dispatchCreditWelcomePlan } = await import("@/lib/credit-welcome-plan-runtime");
            await dispatchCreditWelcomePlan(created.id);
          } catch {
            console.warn("[credit-welcome-plan] Post-commit wakeup pending.");
          }
        });
      } catch {
        console.warn("[credit-welcome-plan] Worker will recover the committed intent.");
      }
    } else if (!holderAuthorizationEvidence) {
      // Historical signed folios without this checklist keep the current native
      // explicit permission flow. No signature or blanket consent is inferred.
      const welcomeResult = await sendDaptaWelcome({
        creditId: created.id,
        phone: created.clienteTelefono,
        name: created.clienteNombre,
      });
      if (welcomeResult === "pending_authority") {
        console.info("[finser-welcome-plan] Welcome pending verification.", { creditId: created.id, reason: welcomeResult });
      } else if (welcomeResult === "failed" || welcomeResult === "invalid_contact") {
        console.error("[dapta-welcome] Credit welcome could not be sent.", {
          creditId: created.id,
          reason: welcomeResult,
        });
      }
    }

    return NextResponse.json({
      ok: true,
      warning: pendingDeliveryWarning,
      item: canViewSensitiveCredit
        ? serializedCreated
        : redactCreditForNonAdmin(serializedCreated),
      deliveryStatus: effectiveDeliveryStatus,
      solicitud: {
        id: solicitudReservation.id,
        estado: "CERRADO",
        creditoId: created.id,
      },
      identityValidation: canViewSensitiveCredit
        ? aucoContract ? contratoSnapshot.evidencia.identidad : buildVeriffSnapshot(veriffValidation)
        : null,
      equality: canViewSensitiveCredit && equalitySummary
        ? {
            upload: equalityUpload,
            activate: equalityActivate,
            query: equalityQuery,
            ...equalitySummary,
            ...equalityMeta,
          }
        : null,
    });
  } catch (error) {
    if (error instanceof ImeiConfirmationError) return NextResponse.json({ ok: false, code: error.code, error: error.message }, { status: error.status });
    if (error instanceof FirmaSeguroFullNameIdentityError) return NextResponse.json({ code: error.code, error: error.message }, { status: error.status });
    if (error instanceof Error && error.message.startsWith("DATACREDITO_IDENTITY_")) return NextResponse.json({ code: error.message, error: "Guarda y verifica la identidad de DataCrédito antes de continuar." }, { status: 409 });
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    if (error instanceof SecondCreditAuthorizationError) {
      return NextResponse.json(
        { code: error.code, error: error.message },
        { status: error.status }
      );
    }
    if (error instanceof ActiveSolicitudConflictError || error instanceof SolicitudWithdrawalError) {
      return NextResponse.json(
        {
          code: error.code,
          error: error.message,
        },
        { status: error.status }
      );
    }

    if (error instanceof CreditDeviceReplacementError) {
      return NextResponse.json(
        {
          code: error.code,
          error: error.message,
        },
        { status: error.status }
      );
    }

    if (error instanceof VeriffValidationSupersededError) {
      return NextResponse.json(
        {
          code: error.code,
          error: error.message,
          retryable: true,
        },
        { status: error.status }
      );
    }

    if (error instanceof VeriffValidationFinalizationError) {
      return NextResponse.json(
        {
          code: error.code,
          error: error.message,
          retryable: error.retryable,
        },
        { status: error.status }
      );
    }

    if (error instanceof AucoFinalizationError) {
      return NextResponse.json({ code: error.code, error: error.message }, { status: 409 });
    }
    if (error instanceof FirmaSeguroFinalizationError) {
      return NextResponse.json(
        {
          code: error.code,
          error: error.message,
          retryable: true,
        },
        { status: error.status }
      );
    }

    const rawErrorCode =
      error && typeof error === "object" && "code" in error
        ? String((error as { code?: unknown }).code || "")
        : "";
    console.error("ERROR CREANDO CREDITO:", {
      errorType: error instanceof Error ? error.name : "UnknownError",
      safeCode: /^[A-Z0-9_]{1,64}$/.test(rawErrorCode) ? rawErrorCode : null,
      postCommit: Boolean(createdCreditId),
    });

    if (createdCreditId) {
      const recovered = await prisma.credito
        .findUnique({
          where: { id: createdCreditId },
          include: creditListInclude,
          omit: creditListOmit,
        })
        .catch(() => null);

      if (recovered) {
        return dataCreditoRecoveredCreditResponse(
          recovered,
          canViewSensitiveCredit,
          "El crédito se creó correctamente, pero una vinculación posterior quedó pendiente. No repitas la consulta; revisa el expediente."
        );
      }
    }

    return NextResponse.json(
      { error: "No se pudo crear el credito" },
      { status: 500 }
    );
  } finally {
    if (creditRiskExceptionClaim && !createdCreditId) {
      await (await import("@/lib/datacredito/risk-exception")).releaseCreditRiskException({
        ...creditRiskExceptionClaim.match, claimToken: creditRiskExceptionClaim.claimToken,
      }).catch(() => undefined);
      creditRiskExceptionClaim = null;
    }
    if (dataCreditoClaim && !createdCreditId) {
      await releaseDataCreditoAssessment(dataCreditoClaim).catch(() => undefined);
      dataCreditoClaim = null;
    }
    await solicitudOperationLock?.release();
  }
}
