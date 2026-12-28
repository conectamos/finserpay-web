"use client";
import AucoDraftPanel from "./auco-draft-panel";
import CreditAuthorizationChecklist from "./credit-authorization-checklist";
import {
  CREDIT_AUTHORIZATION_VERSION,
  hasRequiredCreditAuthorizations,
  readCreditAuthorizationChoices,
  type CreditAuthorizationChoices,
} from "@/lib/credit-authorizations";
import { AucoReadError, readProvider, recoverAucoRead, useAucoProcess } from "./use-auco-process";
import { hasStartedAucoProcess, type AucoSummary } from "@/lib/auco/summary";
import {resolveSelectedPaymentAmount} from "@/lib/manual-payment-amount";
import { creditReportSadmin, creditReportDocument } from "@/lib/credit-report-identifiers";
import { creditDisplayNumber } from "@/lib/credit-display-number";
import {
  creditClientFieldDisplay,
  creditClientNamePartDisplay,
  isCreditClientFieldRedacted,
  type CreditClientRedactedField,
} from "@/lib/credit-client-data-visibility";

import Link from "next/link";
import CustomerDetailsForm from "./customer-details-form";
import SellerSessionRecoveryDialog, { type SellerSessionRecoveryContext } from "./seller-session-recovery-dialog";
import { Input } from "@/app/_components/finser-ui";
import customerDetailsStyles from "./customer-details-form.module.css";
import NextImage from "next/image";
import { usePathname } from "next/navigation";
import QRCode from "qrcode";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Banknote,
  BadgeCheck,
  Building2,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  CreditCard,
  Clock3,
  Download,
  FileText,
  History,
  IdCard,
  Info,
  LoaderCircle,
  LockKeyhole,
  Menu,
  MoreHorizontal,
  PieChart,
  QrCode,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  ScanFace,
  Search,
  Save,
  ShieldCheck,
  Settings,
  SquarePen,
  ShoppingCart,
  Smartphone,
  UserRound,
  UserSearch,
  X,
  XCircle,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import FinserBrand from "@/app/_components/finser-brand";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import CreditPrincipalPaymentPanel from "@/app/dashboard/creditos/credit-principal-payment-panel";
import CreditHistoricalPlanCorrectionPanel from "@/app/dashboard/creditos/credit-historical-plan-correction-panel";
import CreditInformativeBalancePanel from "./credit-informative-balance-panel";
import ClientPhoneEditor from "@/app/dashboard/clientes/client-phone-editor";
import ClientAdditionalWhatsApp from "@/app/dashboard/clientes/client-additional-whatsapp";
import ClientWarrantyPanel from "@/app/dashboard/clientes/client-warranty-panel";
import type { CreditInformativeBalanceResult } from "@/lib/credit-informative-balance";
import {
  Button,
  Card,
  LoadingState,
  ProgressBar,
  StatusPill,
  Tabs,
} from "@/app/_components/finser-ui";
import FinserNavigation from "@/app/dashboard/_components/finser-navigation";
import {PAYMENT_METHOD_OPTIONS, paymentMethodLabel} from "@/lib/payment-methods";
import "./register-payment.css";
import FinserSupportLink from "@/app/_components/finser-support-link";
import DatacreditoPrequalificationGate, {
  type DataCreditoApprovedResult,
} from "@/app/dashboard/creditos/datacredito-prequalification-gate";
import ClientValidationHeader from "./client-validation-header";
import CreditFinancingProposal from "./credit-financing-proposal";
import EquipmentVisual from "./equipment-visual";
import ImeiConfirmationDialog from "./imei-confirmation-dialog";
import IdentitySignatureOverview from "./identity-signature-overview";
import PendingSignatureRecovery from "./pending-signature-recovery";
import VeriffIdentityDialog from "./veriff-identity-dialog";
import equipmentSignatureStyles from "./equipment-signature.module.css";
import aucoSignatureStyles from "./auco-signature-workspace.module.css";
import { useCreditProcessLiveStatus } from "./use-credit-process-live-status";
import { useFirmaSeguroIdentityReadiness } from "./use-firma-seguro-identity-readiness";
import FirmaSeguroIdentityReview from "./firma-seguro-identity-review";
import clientValidationStyles from "./client-validation-shell.module.css";
import {
  calculateFinancedBalance,
  DEFAULT_CREDIT_INSTALLMENTS,
  DEFAULT_FIANCO_SURETY_PERCENTAGE,
  DEFAULT_INITIAL_PAYMENT_PERCENTAGE,
  DEFAULT_LEGAL_CONSUMER_RATE_EA,
  DEFAULT_LEGAL_RATE_REFERENCE,
  DEFAULT_MAX_CREDIT_INSTALLMENTS,
  DEFAULT_PAYMENT_FREQUENCY,
  DEFAULT_SIMULATOR_INITIAL_PAYMENT_PERCENTAGE,
  generatePagareNumber,
  getCreditClosureReadiness,
  getDefaultFirstPaymentDate,
  getCreditInstallmentOptions,
  getPaymentFrequencyLabel,
  IPHONE_DEFAULT_CREDIT_INSTALLMENTS,
  IPHONE_INITIAL_PAYMENT_PERCENTAGE,
  IPHONE_MAX_CREDIT_INSTALLMENTS,
  IPHONE_MAX_FINANCED_AMOUNT,
  IPHONE_MAX_INSTALLMENT_VALUE,
  isEquipmentCatalogItemAllowedForPlatform,
  MAX_CREDIT_INSTALLMENTS,
  MAX_DEVICE_FINANCING_BASE,
  normalizeMoneyLimit,
  normalizeCreditInstallmentLimit,
  normalizeCreditInstallments,
  normalizePaymentFrequency,
  parseCreditInstallmentSelection,
  PAYMENT_FREQUENCY_OPTIONS,
  resolveRequiredInitialPaymentByPlatform,
  resolveInitialPaymentAfterMinimumRefresh,
  shouldPreserveIphoneFactoryInstallments,
  SIMULATOR_INITIAL_PAYMENT_PERCENTAGES,
  type SimulatorInitialPaymentPercentage,
  validateIphoneInstallmentLimit,
} from "@/lib/credit-factory";
import {
  validateCreditClientForm,
  type CreditClientField,
} from "@/lib/credit-client-validation";
import {
  composeCreditClientName,
  hasAuditedCreditIdentityCorrection,
  splitStoredCreditClientName,
} from "@/lib/credit-client-name";
import {
  readAnalystDraftDataSnapshot,
  resolveAnalystDraftDataUpdate,
  readAnalystDraftFinancialSnapshot,
  readAnalystDraftEvidenceSnapshot,
  resolveAnalystDraftFinancialUpdate,
  resolveAnalystDraftEvidenceUpdate,
  hasPendingAnalystDraftEvidence,
  startVisibleDraftDataPolling,
  type AnalystDraftDataSnapshot,
  type AnalystDraftCorrectionSnapshot,
} from "@/lib/analyst-draft-data-sync";
import {
  calculateFrenchAmortization,
  DEFAULT_INSTALLMENT_INSURANCE_PERCENTAGE,
  DEFAULT_INSTALLMENT_SURETY_PERCENTAGE,
} from "@/lib/credit-amortization";
import {
  COLOMBIA_DEPARTMENT_OPTIONS,
  getColombiaCityOptions,
  getColombiaDepartmentLabel,
} from "@/lib/colombia-locations";
import {
  COLOMBIA_TIME_ZONE,
  parseColombiaDate,
} from "@/lib/colombia-date";
import { resolveCreditPolicyFinancialSettings } from "@/lib/credit-policy-financial-settings";
import { CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE, hasCurrentCreditOriginationTerms } from "@/lib/credit-current-origination-terms";
import {
  firmaSeguroCorrectionReviewKey,
  hasFirmaSeguroCorrectionViewChanges,
  pendingDraftSignatureMessage,
  readPendingDraftSignatureDispatch,
  resolveFirmaSeguroDraftForSubmission,
  type DraftSignatureStateLookupResult,
} from "@/lib/firmaseguro-draft-submit";
import type { DraftSignatureDispatchSummary } from "@/lib/firmaseguro-draft-dispatch-summary";
import CreditAmortizationTable from "@/app/dashboard/creditos/credit-amortization-table";
import CreditEvidenceGallery from "@/app/dashboard/creditos/credit-evidence-gallery";
import CreditRemissionNote from "@/app/dashboard/creditos/credit-remission-note";
import CreditEnrollmentRequest from "./credit-enrollment-request";
import type { CreditRemissionClosureData } from "@/lib/credit-remission";
import stepFourStyles from "@/app/dashboard/creditos/step-four-delivery.module.css";
import {
  findCreditCreatedAfterConnectionLoss,
  isCreditCreationNetworkError,
} from "@/lib/credit-create-recovery";
import {
  isValidCreditContactPhone,
  normalizeCreditContactPhoneInput,
  validateCreditContactPhones,
} from "@/lib/credit-contact-phones";
import { buildCreditPaymentHref } from "@/lib/credit-payment-navigation";
import {
  compareStrictIdentityDocuments,
  veriffIdentityMatchesExpectedDocument,
} from "@/lib/veriff-identity";
import {
  formatFirmaSeguroApiFailure,
  formatFirmaSeguroProcessIssue,
  isFirmaSeguroSuccessfulProcess,
  resolveFirmaSeguroProcessUiState,
  sanitizeFirmaSeguroVisibleText,
} from "@/app/dashboard/creditos/firmaseguro-ui";
import {
  runCedulaValidation,
  type CedulaValidationCheck,
  type CedulaValidationResult,
} from "@/lib/cedula-ocr";

type SessionUser = {
  id: number;
  nombre: string;
  usuario: string;
  activo: boolean;
  sedeId: number;
  sedeNombre: string;
  aliadoId?: number | null;
  aliadoNombre?: string | null;
  aliadoCodigo?: string | null;
  sedeAccesoId?: number | null;
  sedeAccesoNombre?: string | null;
  aliadoAccesoId?: number | null;
  aliadoAccesoNombre?: string | null;
  aliadoAccesoCodigo?: string | null;
  rolId: number;
  rolNombre: string;
};

type SellerSessionProfile = {
  id: number;
  nombre: string;
  documento: string | null;
  telefono: string | null;
  email: string | null;
  debeCambiarPin: boolean;
  tipoPerfil: "VENDEDOR" | "SUPERVISOR";
  accesoSedeId?: number;
  accesoSedeNombre?: string;
  sedeId?: number;
  sedeNombre?: string;
} | null;

type FamilyReference = {
  nombre: string;
  parentesco: string;
  telefono: string;
};

type CreditFactoryStepTwoSummary = {
  origen: "CONTRATO" | "ACTUAL";
  plataformaDispositivo: string | null;
  equipoMarca: string | null;
  equipoModelo: string | null;
  equipoReferencia: string | null;
  imei: string | null;
  valorEquipoTotal: number | null;
  cuotaInicial: number | null;
  saldoBaseFinanciado: number | null;
  montoCredito: number | null;
  tasaInteresEa: number | null;
  valorInteres: number | null;
  fianzaPorcentaje: number | null;
  valorFianza: number | null;
  valorCuota: number | null;
  valorCuotaComercial: number | null;
  numeroCuotas: number | null;
  frecuenciaPago: string | null;
  fechaPrimerPago: string | null;
  seguroCuotaPorcentaje: number | null;
  valorSeguro: number | null;
  cargosIncorporados: number | null;
};

type EvidenceAudit = {
  capturedAt: string;
  source: "camera" | "upload" | "CORRECCION_ANALISTA_SOLICITUD";
  durationSeconds?: number;
};

function restoredEvidenceAuditSource(value: unknown): EvidenceAudit["source"] {
  return value === "CORRECCION_ANALISTA_SOLICITUD" ? value : value === "upload" ? "upload" : "camera";
}

type DeliveryStatus = {
  detail: string;
  label: string;
  ready: boolean;
  tone: "amber" | "emerald" | "red" | "sky" | "slate";
} | null;

type DeliveryValidationState = {
  checkedAt: string;
  deviceState: string | null;
  remoteStatusCode: number | null;
  resultMessage: string | null;
  serviceDetails: string | null;
  status: DeliveryStatus;
};

type AndroidEnrollmentState = {
  status: "idle" | "enrolling" | "enrolled" | "error";
  message: string;
  checkedAt: string | null;
};

type IphoneEnrollmentReviewState = {
  id: string;
  decision: "APROBADO";
  analystName: string;
  approvedAt: string;
};

type IphoneEnrollmentStatusResponse = {
  ok?: boolean;
  review?: IphoneEnrollmentReviewState | null;
  error?: string;
};

type DevicePlatform = "android" | "iphone";

type CedulaValidationState = {
  status: "idle" | "processing" | "valid" | "invalid";
  summary: string;
  checkedAt: string | null;
  checks: CedulaValidationCheck[];
};

type VeriffMode = "off" | "required" | "soft";

type VeriffIdentityDataState = {
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  documentNumber: string | null;
  documentType: string | null;
  documentCountry: string | null;
  dateOfBirth: string | null;
  issueDate: string | null;
  validUntil: string | null;
  gender: string | null;
  nationality: string | null;
  placeOfBirth: string | null;
};

type VeriffValidationState = {
  id: number;
  draftId: number | null;
  status:
    | "ABANDONED"
    | "APPROVED"
    | "DECLINED"
    | "ERROR"
    | "EXPIRED"
    | "PENDING"
    | "RESUBMISSION"
    | "REVIEW";
  decision: string | null;
  approved: boolean;
  technicalApproved?: boolean;
  trusted?: boolean;
  pending: boolean;
  veriffSessionId: string | null;
  sessionUrl: string | null;
  identityData: VeriffIdentityDataState | null;
  identityDataAvailable?: boolean;
  identityDocumentNumber?: string | null;
  identityDocumentStatus?:
    | "match"
    | "missing"
    | "invalid-format"
    | "conflict"
    | "mismatch"
    | "invalid-document-type"
    | "invalid-document-country";
  code: string | null;
  reason: string | null;
  lastError: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  submittedAt: string | null;
  decidedAt: string | null;
};

function veriffIdentityHasAutofillData(
  validation: VeriffValidationState | null | undefined
) {
  const identity = validation?.identityData;

  if (!identity) {
    return false;
  }

  return Boolean(
    String(identity.fullName || "").trim() ||
      String(identity.firstName || "").trim() ||
      String(identity.lastName || "").trim() ||
      String(identity.documentNumber || "").replace(/\D/g, "") ||
      String(identity.dateOfBirth || "").trim() ||
      String(identity.issueDate || "").trim() ||
      String(identity.gender || "").trim()
  );
}

function veriffApprovalCanUnlockClient(
  validation: VeriffValidationState | null | undefined,
  expectedDraftId?: number | null,
  expectedDocumentNumber?: string | null
) {
  if (
    !validation?.approved ||
    !validation.decidedAt ||
    validation.trusted === false
  ) {
    return false;
  }

  if (expectedDraftId !== undefined) {
    if (!expectedDraftId || validation.draftId !== expectedDraftId) {
      return false;
    }
  }

  if (typeof expectedDocumentNumber === "string") {
    if (
      validation.identityDocumentStatus !== "match" ||
      (!validation.identityDataAvailable &&
        !compareStrictIdentityDocuments(
          validation.identityDocumentNumber,
          expectedDocumentNumber
        ).ok)
    ) {
      return false;
    }
    return true;
  } else if (
    !veriffIdentityMatchesExpectedDocument(
      validation.identityData?.documentNumber,
      expectedDocumentNumber
    )
  ) {
    return false;
  }

  return (
    veriffIdentityHasAutofillData(validation) ||
    validation.identityDataAvailable === true
  );
}

function getDataCreditoVeriffDocumentRejectionMessage(
  validation: VeriffValidationState | null | undefined,
  expectedDocumentNumber: string | null | undefined
) {
  if (!validation?.approved || !validation.decidedAt) {
    return "";
  }
  if (validation.identityDocumentStatus === "conflict") {
    return "";
  }
  if (validation.identityDocumentStatus === "mismatch") {
    return "La cédula de la validación facial no coincide con la cédula consultada en DataCrédito. El crédito fue rechazado.";
  }
  if (validation.identityDocumentStatus === "invalid-document-type") {
    return "La validación facial no corresponde a una cédula de ciudadanía. El crédito fue rechazado.";
  }
  if (validation.identityDocumentStatus === "invalid-document-country") {
    return "La validación facial no corresponde a un documento colombiano. El crédito fue rechazado.";
  }
  if (validation.identityDocumentStatus === "missing") {
    return "";
  }
  if (validation.identityDocumentStatus !== "match") {
    return "La validación facial no devolvió una cédula válida para comparar. El crédito fue rechazado.";
  }
  if (validation.identityDataAvailable && !validation.identityDocumentNumber) {
    return "";
  }

  const comparison = compareStrictIdentityDocuments(
    validation.identityDocumentNumber,
    expectedDocumentNumber
  );
  if (comparison.ok) {
    return "";
  }
  if (comparison.status === "mismatch") {
    return "La cédula de la validación facial no coincide con la cédula consultada en DataCrédito. El crédito fue rechazado.";
  }
  if (comparison.field === "expected" || comparison.field === "both") {
    return "No se pudo verificar la cédula consultada en DataCrédito. El crédito fue rechazado.";
  }
  return "La validación facial no devolvió una cédula válida para comparar. El crédito fue rechazado.";
}

type VeriffConfigState = {
  apiKeyFingerprint?: string | null;
  apiKeyHint?: string | null;
  configured: boolean;
  mode: VeriffMode;
  environment?: "live" | "test";
  decisionsTrusted?: boolean;
  baseUrl?: string | null;
};

type VeriffRetryPolicyState = {
  applicationRejected: boolean;
  declinedAttempts: number;
  maxAttempts: number;
  remainingAttempts: number;
  retryAllowed: boolean;
};

const EMPTY_VERIFF_RETRY_POLICY: VeriffRetryPolicyState = {
  applicationRejected: false,
  declinedAttempts: 0,
  maxAttempts: 1,
  remainingAttempts: 1,
  retryAllowed: false,
};

const VERIFF_IDENTITY_CONFLICT_MESSAGE =
  "Veriff devolvió datos de identidad contradictorios. La solicitud no fue rechazada y conserva la consulta DataCrédito.";
const VERIFF_IDENTITY_MISSING_MESSAGE =
  "Veriff no devolvió evidencia suficiente para comparar la cédula. La solicitud no fue rechazada y conserva la consulta DataCrédito.";

const EMPTY_ANDROID_ENROLLMENT_STATE: AndroidEnrollmentState = {
  status: "idle",
  message: "Preparando la inscripcion automatica en Zero Touch.",
  checkedAt: null,
};

type VeriffResponse = {
  ok?: boolean;
  error?: string;
  remotePayload?: unknown;
  remoteStatus?: number;
  validation?: VeriffValidationState | null;
  veriff?: VeriffConfigState;
  retryPolicy?: VeriffRetryPolicyState;
};

type VeriffMediaState = {
  context: string;
  downloadUrl: string;
  duration: number | null;
  id: string;
  kind: "image" | "video";
  mimetype: string;
  name: string;
  size: number | null;
};

type VeriffMediaResponse = {
  ok?: boolean;
  error?: string;
  images?: VeriffMediaState[];
  videos?: VeriffMediaState[];
};

type MobileCaptureSession = {
  token: string;
  estado: string;
  expiresAt: string;
  expired: boolean;
  mobileUrl: string;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  evidence: {
    selfieReady: boolean;
    cedulaFrenteReady: boolean;
    cedulaRespaldoReady: boolean;
    videoReady: boolean;
    selfieDataUrl: string | null;
    selfieCapturedAt: string | null;
    selfieSource: string | null;
    cedulaFrenteDataUrl: string | null;
    cedulaFrenteCapturedAt: string | null;
    cedulaFrenteSource: string | null;
    cedulaRespaldoDataUrl: string | null;
    cedulaRespaldoCapturedAt: string | null;
    cedulaRespaldoSource: string | null;
    videoAprobacionDataUrl: string | null;
    videoAprobacionCapturedAt: string | null;
    videoAprobacionSource: string | null;
    videoAprobacionDuration: number | null;
  };
};

type MobileCaptureSessionResponse = {
  ok?: boolean;
  error?: string;
  session?: MobileCaptureSession;
};

type WhatsAppOtpResponse = {
  ok?: boolean;
  code?: string;
  details?: string | null;
  error?: string;
  messageId?: string | null;
  mode?: "template" | "text";
  recipient?: string;
};

type CreditItem = {
  id: number;
  folio: string;
  numeroSadmin?: string | null;
  numeroCreditoVisible?: string;
  clienteNombre: string;
  clientePrimerNombre?: string | null;
  clientePrimerApellido?: string | null;
  clienteSegundoApellido?: string | null;
  dataCreditoIdentityNameMode?: "FULL_NAME_ONLY" | null;
  redactedClientFields?: CreditClientRedactedField[];
  clienteTipoDocumento?: string | null;
  clienteDireccion: string | null;
  clienteDocumento: string | null;
  clienteFechaNacimiento: string | null;
  clienteFechaExpedicion: string | null;
  clienteTelefono: string | null;
  clienteCorreo?: string | null;
  clienteDepartamento?: string | null;
  clienteCiudad?: string | null;
  clienteGenero?: string | null;
  clienteEstadoCivil?: string | null;
  clienteEstrato?: string | null;
  imei: string;
  deviceUid: string;
  referenciaEquipo: string | null;
  equipoMarca: string | null;
  equipoModelo: string | null;
  plataformaDispositivo?: string | null;
  resumenFabrica?: {
    paso2: CreditFactoryStepTwoSummary;
  } | null;
  desgloseInformativo?: CreditInformativeBalanceResult;
  valorEquipoTotal: number;
  saldoBaseFinanciado: number;
  montoCredito: number;
  cuotaInicial: number;
  plazoMeses: number | null;
  frecuenciaPago: string | null;
  tasaInteresEa: number;
  valorInteres: number;
  fianzaPorcentaje: number;
  valorFianza: number;
  valorSeguro?: number;
  seguroCuotaPorcentaje?: number;
  valorCuota: number;
  valorCuotaComercial?: number | null;
  fechaCredito: string;
  fechaPrimerPago: string | null;
  fechaProximoPago: string | null;
  referenciaPago: string | null;
  estado: string;
  deliverableLabel: string | null;
  deliverableReady: boolean;
  equalityState: string | null;
  equalityService: string | null;
  equalityPayload: Record<string, unknown> | null;
  equalityLastCheckAt: string | null;
  graceUntil: string | null;
  warrantyUntil: string | null;
  bloqueoRobo: boolean;
  bloqueoRoboAt: string | null;
  bloqueoMora?: boolean;
  bloqueoMoraAt?: string | null;
  pazYSalvoEmitidoAt: string | null;
  observacionAdmin: string | null;
  contratoAceptadoAt: string | null;
  pagareAceptadoAt: string | null;
  contratoIp: string | null;
  contratoFotoDataUrl?: string | null;
  contratoSelfieDataUrl?: string | null;
  contratoListo: boolean;
  contratoSelfieLista: boolean;
  contratoCedulaLista: boolean;
  contratoOtpCanal: string | null;
  contratoOtpDestino: string | null;
  contratoOtpVerificadoAt: string | null;
  referenciasFamiliares: FamilyReference[];
  totalAbonado: number;
  saldoPendiente: number;
  totalRecaudado: number;
  porcentajeRecaudado: number;
  estadoPago?: "PAGADO" | "AL_DIA" | "MORA";
  cuotasPagadas?: number;
  cuotasPendientes?: number;
  cuotasEnMora?: number;
  liquidacionAnticipada?: EarlyPayoffSummary;
  abonosCount: number;
  ultimoAbonoAt: string | null;
  createdAt: string;
  updatedAt: string;
  usuario: {
    id: number;
    nombre: string;
    usuario: string;
  };
  vendedor?: {
    id: number;
    nombre: string;
    documento: string | null;
  } | null;
  sede: {
    id: number;
    nombre: string;
  };
};

type CreditListResponse = {
  canAdmin: boolean;
  scope: string;
  search?: string;
  items: CreditItem[];
};

type CreditDraftPayload = Record<string, unknown>;

type CreditDraftAnalystDataResponse = {
  ok?: boolean;
  item?: { id: number; payload: CreditDraftPayload };
  error?: string;
};

type CreditDraftItem = {
  id: number;
  estado: string;
  currentStep: number;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  imei: string | null;
  payload: CreditDraftPayload;
  createdAt: string | null;
  updatedAt: string | null;
  closedAt: string | null;
  usuario: {
    id: number;
    nombre: string;
    usuario: string;
  };
  vendedor: {
    id: number;
    nombre: string;
    documento: string | null;
  } | null;
  sede: {
    id: number;
    nombre: string;
  };
};

type CreditDraftSingleResponse = {
  ok?: boolean;
  item?: CreditDraftItem | null;
  code?: string;
  error?: string;
  resumeSolicitudId?: number | null;
};

type EquipmentCatalogItem = {
  id: number;
  marca: string;
  modelo: string;
  precioBaseVenta: number;
  activo: boolean;
};

type EquipmentCatalogResponse = {
  ok: boolean;
  items: EquipmentCatalogItem[];
  error?: string;
};

type CreditSettings = {
  calculoVersion?: "FRANCES_V1" | "ARES_FRANCES_V1" | "ARES_FRANCES_V2";
  fianzaTotalPorcentaje?: number;
  tasaPeriodoDecimales?: number;
  redondeoComercialModo?: "REDONDEO" | "PISO";
  redondeoComercialMultiplo?: number;
  tasaInteresEa: number;
  fianzaPorcentaje: number;
  fianzaCuotaPorcentaje: number;
  seguroCuotaPorcentaje: number;
  cuotaInicialPorcentaje: number;
  iphoneCuotaInicialPorcentaje: number;
  plazoCuotas: number;
  plazoMaximoCuotas: number;
  iphonePlazoCuotas: number;
  iphonePlazoMaximoCuotas: number;
  iphoneTopeFinanciado: number;
  iphoneTopeCuota: number;
  frecuenciaPago: string;
  updatedAt: string | null;
};

type CreditSettingsResponse = {
  ok?: boolean;
  settings?: CreditSettings;
  globalSettings?: CreditSettings;
  error?: string;
};

type ManualCreditLimitLookupResponse = {
  ok?: boolean;
  manualCreditLimit?: {
    id: string;
    documentLast4: string;
    maxFinancedAmount: number;
    version: number;
  } | null;
  error?: string;
};

type LoadedManualCreditLimit = NonNullable<
  ManualCreditLimitLookupResponse["manualCreditLimit"]
> & {
  documentNumber: string;
};

type DataCreditoPolicySimulation = {
  kind: "GENERAL_CREDIT_SETTINGS";
  simulationOnly: true;
  platform: "ANDROID" | "IPHONE";
  settings: CreditSettings;
  globalSettings: CreditSettings;
};

type DataCreditoPolicySimulationResponse = {
  ok?: boolean;
  enabled?: boolean;
  configured?: boolean;
  simulation?: DataCreditoPolicySimulation | null;
  error?: string;
};

type DataCreditoSimulationStatus =
  | "idle"
  | "loading"
  | "ready"
  | "rejected"
  | "unavailable"
  | "error";

type CreateCreditResponse = {
  ok: boolean;
  code?: string;
  error?: string;
  recovered?: boolean;
  warning?: string;
  item: CreditItem;
  deliveryStatus: DeliveryStatus | null;
  solicitud?: {
    id: number;
    estado: "CERRADO";
    creditoId: number;
  } | null;
  identityValidation?: {
    id?: number | null;
    estado?: string | null;
    sessionId?: string | null;
  } | null;
};

type CompletedCreditState = {
  item: CreditItem;
  recovered: boolean;
  solicitudId: number | null;
};

type CommandResponse = {
  ok: boolean;
  message: string;
  item: CreditItem;
  remote: {
    deliveryStatus: DeliveryStatus;
    resultCode: string | null;
    resultMessage: string | null;
  } | null;
};

type ManualPushPreset = "custom" | "efecty" | "internet" | "mora";

type ManualPushResponse = {
  ok?: boolean;
  summary?: {
    checked: number;
    failed: number;
    noToken: number;
    sent: number;
    targetCredits: number;
    wouldSend: number;
  };
  error?: string;
};

type FirmaSeguroResponse = {
  ok?: boolean;
  message?: string;
  error?: string;
  code?: string;
  detail?: unknown;
  documentUrl?: string | null;
  previousImei?: string | null;
  imei?: string | null;
  reissueRequired?: boolean;
  enrollmentReapprovalRequired?: boolean;
  supersededEnrollmentReviewId?: string | null;
  currentStep?: number;
  process?: {
    id?: number;
    creditoId?: number | null;
    draftId?: number | null;
    draftFolio?: string | null;
    processUuid?: string | null;
    draftImei?: string | null;
    status?: string | null;
    hasSignedDocument?: boolean;
    signedDocumentFileName?: string | null;
    lastError?: string | null;
    createdAt?: string | null;
    updatedAt?: string | null;
    completedAt?: string | null;
    firstPaymentDate?: string | null;
    canonicalFirstPaymentDate?: string | null;
    requiresFirstPaymentDateReissue?: boolean;
    financialTermsChecksum?: string | null;
    financialCorrectionReissue?: boolean;
    frozenCorrectionReissue?: boolean;
    remission?: CreditRemissionClosureData | null;
  } | null;
};

type FirmaSeguroProcess = NonNullable<FirmaSeguroResponse["process"]>;

type FirmaSeguroFinancialCorrectionResponse = {
  ok?: boolean;
  correction?: {
    afterFinancial?: {
      valorEquipoTotal?: number;
      cuotaInicial?: number;
      plazoMeses?: number;
    };
  };
  error?: string;
};

type CreditPaymentItem = {
  id: number;
  creditoId: number;
  valor: number;
  metodoPago: string;
  observacion: string | null;
  estado?: string;
  anuladoAt?: string | null;
  anulacionMotivo?: string | null;
  fechaAbono: string;
  createdAt: string;
  usuario: {
    id: number;
    nombre: string;
    usuario: string;
  };
  sede: {
    id: number;
    nombre: string;
  };
};

type PaymentPlanInstallment = {
  numero: number;
  fechaVencimiento: string;
  valorProgramado: number;
  valorAbonado: number;
  saldoPendiente: number;
  estado: "PAGO" | "PENDIENTE";
  estaEnMora?: boolean;
};

type EarlyPayoffSummary = {
  capitalPendiente: number;
  condonacion: number;
  disponible: boolean;
  motivo?: string | null;
  saldoObligacion: number;
};

type CreditPaymentsResponse = {
  ok: boolean;
  credito: {
    id: number;
    folio: string;
    numeroCreditoVisible?: string;
    clienteNombre: string;
    clienteDocumento: string | null;
    clienteTelefono: string | null;
    montoCredito: number;
    cuotaInicial: number;
    fechaProximoPago: string | null;
    referenciaPago: string | null;
    estado: string;
    totalAbonado: number;
    saldoPendiente: number;
    totalRecaudado: number;
    porcentajeRecaudado: number;
    estadoPago?: "PAGADO" | "AL_DIA" | "MORA";
    nextInstallment?: PaymentPlanInstallment | null;
    overdueCount?: number;
    paidCount?: number;
    pendingCount?: number;
    plan?: PaymentPlanInstallment[];
    planCapitalVigente?: unknown;
    liquidacionAnticipada?: EarlyPayoffSummary;
    abonosCount: number;
    ultimoAbonoAt: string | null;
  };
  items: CreditPaymentItem[];
};

type RegisterPaymentResponse = {
  ok: boolean;
  message: string;
  item: CreditPaymentItem;
  summary: {
    totalAbonado: number;
    saldoPendiente: number;
    totalRecaudado: number;
    porcentajeRecaudado: number;
    estadoPago?: "PAGADO" | "AL_DIA" | "MORA";
    nextInstallment?: PaymentPlanInstallment | null;
    overdueCount?: number;
    paidCount?: number;
    pendingCount?: number;
    plan?: PaymentPlanInstallment[];
    liquidacionAnticipada?: EarlyPayoffSummary;
    abonosCount: number;
    ultimoAbonoAt: string | null;
  };
};

type NoticeTone = "amber" | "emerald" | "red" | "slate";
type PaymentRegisterMode = "INSTALLMENTS" | "PAYOFF";

type Notice = {
  text: string;
  tone: NoticeTone;
};

type CaptureSlot =
  | "selfie"
  | "selfie-cedula"
  | "cedula-frente"
  | "cedula-respaldo"
  | "foto-entrega"
  | "foto-remision"
  | "video-aprobacion";
type EvidenceProcessingMode = "default" | "document" | "delivery" | "remission";

type CreditAdminCommand =
  | "consult-device"
  | "payment-reference"
  | "toggle-stolen-lock"
  | "toggle-mora-lock"
  | "update-due-date"
  | "update-plan"
  | "extend-1h"
  | "extend-24h"
  | "extend-48h"
  | "warranty-15d"
  | "warranty-20d"
  | "remove-lock";

const DOCUMENT_TYPE_OPTIONS = [
  { value: "CEDULA_DE_CIUDADANIA", label: "Cedula de Ciudadania" },
  { value: "CEDULA_DE_EXTRANJERIA", label: "Cedula de Extranjeria" },
  { value: "PASAPORTE", label: "Pasaporte" },
  { value: "PPT", label: "Permiso por Proteccion Temporal" },
];

const GENDER_OPTIONS = [
  { value: "MASCULINO", label: "Masculino" },
  { value: "FEMENINO", label: "Femenino" },
  { value: "OTRO", label: "Otro" },
  { value: "PREFIERO_NO_DECIR", label: "Prefiero no decirlo" },
];

const MARITAL_STATUS_OPTIONS = [
  { value: "SOLTERO", label: "Soltero(a)" },
  { value: "CASADO", label: "Casado(a)" },
  { value: "UNION_LIBRE", label: "Union libre" },
  { value: "SEPARADO", label: "Separado(a)" },
  { value: "DIVORCIADO", label: "Divorciado(a)" },
  { value: "VIUDO", label: "Viudo(a)" },
];

const SOCIOECONOMIC_STRATUM_OPTIONS = ["1", "2", "3", "4", "5", "6"];

const FLEXIBLE_WIZARD_FOR_TESTING = false;

const copCurrencyFormatter = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const copExactCurrencyFormatter = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function currency(value: number) {
  return copCurrencyFormatter.format(Math.round(Number(value || 0)));
}

const paymentDisplayFormatter=new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",minimumFractionDigits:0,maximumFractionDigits:20});
function paymentDisplayCurrency(value:number){return paymentDisplayFormatter.format(Number(value||0));}
function paymentDueDate(value:string | null | undefined){if(!value)return "—";const date=parseColombiaDate(value)||new Date(value);return Number.isNaN(date.getTime())?"—":new Intl.DateTimeFormat("es-CO",{day:"2-digit",month:"2-digit",year:"numeric",timeZone:"America/Bogota"}).format(date);}

function exactCurrency(value: number) {
  return copExactCurrencyFormatter.format(Number(value || 0));
}

function currencyInputValue(value: string | number) {
  const normalized = String(value ?? "").replace(/\D/g, "");

  if (!normalized) {
    return "";
  }

  return copCurrencyFormatter.format(Number(normalized));
}

function equipmentCatalogKey(value: unknown) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
}

function deliveryEvidenceDeviceIdentity(options: {
  platform: DevicePlatform;
  brand: unknown;
  model: unknown;
  imei: unknown;
}) {
  return [
    options.platform,
    equipmentCatalogKey(options.brand),
    equipmentCatalogKey(options.model),
    String(options.imei || "").replace(/\D/g, "").slice(0, 15),
  ].join("|");
}

function identityEvidenceClientIdentity(options: {
  document: unknown;
  firstName: unknown;
  lastName: unknown;
  secondSurname: unknown;
  birthDate: unknown;
  issueDate: unknown;
}) {
  return [
    equipmentCatalogKey(options.document),
    equipmentCatalogKey(options.firstName),
    equipmentCatalogKey(options.lastName),
    equipmentCatalogKey(options.secondSurname),
    String(options.birthDate || "").trim(),
    String(options.issueDate || "").trim(),
  ].join("|");
}

function parseDisplayDate(value: string | null | undefined) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    return null;
  }

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function dateTime(value: string | null | undefined) {
  const parsed = parseDisplayDate(value);

  if (!parsed) {
    return "-";
  }

  return parsed.toLocaleString("es-CO");
}

function dateOnly(value: string | null | undefined) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    return "";
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    return normalized;
  }

  const parsed = parseDisplayDate(normalized);
  return parsed ? parsed.toISOString().slice(0, 10) : "";
}

function valueOrDash(value: unknown) {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized || "-";
}

function humanizeConstant(value: unknown) {
  const normalized = valueOrDash(value);

  if (normalized === "-") {
    return normalized;
  }

  return normalized.replace(/_/g, " ");
}

function formatPercent(value: number | null | undefined) {
  const numeric = Number(value || 0);
  return `${Math.max(0, Math.min(100, Math.round(numeric)))}%`;
}

function dossierText(value: unknown) {
  const normalized = String(value ?? "").replace(/\s+/g, " ").trim();
  return normalized || "No registrado";
}

function dossierOptionLabel(
  options: ReadonlyArray<{ value: string; label: string }>,
  value: unknown
) {
  const normalized = String(value ?? "").trim();

  if (!normalized) {
    return "No registrado";
  }

  return (
    options.find((option) => option.value === normalized)?.label ||
    humanizeConstant(normalized)
  );
}

function dossierDate(value: string | null | undefined) {
  const calendarKey = dateOnly(value);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(calendarKey)) {
    return "No registrado";
  }

  const parsed = parseColombiaDate(calendarKey);

  if (Number.isNaN(parsed.getTime())) {
    return "No registrado";
  }

  return parsed.toLocaleDateString("es-CO", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: COLOMBIA_TIME_ZONE,
  });
}

function dossierPercentage(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) {
    return "No registrado";
  }

  return `${new Intl.NumberFormat("es-CO", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number(value))}%`;
}

function dossierCurrency(value: number | null | undefined) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? "No registrado"
    : currency(Number(value));
}

function dossierAmountWithPercentage(
  amount: number | null | undefined,
  percentage: number | null | undefined
) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return "No registrado";
  }

  const percentageLabel = dossierPercentage(percentage);
  return percentageLabel === "No registrado"
    ? dossierCurrency(amount)
    : dossierCurrency(amount) + " · " + percentageLabel;
}

function DossierInfoField({
  label,
  value,
  className = "",
}: {
  label: string;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`min-w-0 border-b border-[var(--fp-border)] py-3 ${className}`.trim()}
    >
      <dt className="text-xs font-bold uppercase tracking-[0.08em] text-[var(--fp-muted)]">
        {label}
      </dt>
      <dd className="mt-1 break-words text-sm font-bold leading-5 text-[var(--fp-graphite)]">
        {value}
      </dd>
    </div>
  );
}

function noticeClasses(tone: NoticeTone) {
  switch (tone) {
    case "emerald":
      return "border-emerald-200 bg-emerald-50 text-emerald-800";
    case "amber":
      return "border-amber-200 bg-amber-50 text-amber-800";
    case "red":
      return "border-red-200 bg-red-50 text-red-800";
    default:
      return "border-slate-200 bg-slate-50 text-slate-700";
  }
}

function deliveryClasses(ready: boolean) {
  return ready
    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
    : "border-amber-200 bg-amber-50 text-amber-900";
}

function stateBadgeClasses(estado: string) {
  const normalized = String(estado || "").toUpperCase();

  if (normalized === "ANULADO") {
    return "border-red-200 bg-red-50 text-red-700";
  }

  if (normalized === "ENTREGABLE") {
    return "border-emerald-200 bg-emerald-50 text-emerald-700";
  }

  if (normalized === "ROBO_BLOQUEADO") {
    return "border-red-200 bg-red-50 text-red-700";
  }

  if (normalized === "PAZ_Y_SALVO") {
    return "border-sky-200 bg-sky-50 text-sky-700";
  }

  if (normalized === "INSCRITO") {
    return "border-amber-200 bg-amber-50 text-amber-700";
  }

  return "border-slate-200 bg-slate-50 text-slate-700";
}

function isCreditAnnulled(estado: string | null | undefined) {
  return String(estado || "").trim().toUpperCase() === "ANULADO";
}

type TileTone = "slate" | "emerald" | "amber" | "sky" | "red" | "white";

function tileClasses(tone: TileTone) {
  switch (tone) {
    case "emerald":
      return "border-emerald-200 bg-emerald-50 text-emerald-950";
    case "amber":
      return "border-amber-200 bg-amber-50 text-amber-950";
    case "sky":
      return "border-sky-200 bg-sky-50 text-sky-950";
    case "red":
      return "border-red-200 bg-red-50 text-red-950";
    case "white":
      return "border-[#dbe5ec] bg-white text-slate-950";
    default:
      return "border-slate-200 bg-slate-50 text-slate-950";
  }
}

function tileLabelClasses(tone: TileTone) {
  switch (tone) {
    case "emerald":
      return "text-emerald-700";
    case "amber":
      return "text-amber-700";
    case "sky":
      return "text-sky-700";
    case "red":
      return "text-red-700";
    default:
      return "text-slate-500";
  }
}

function InfoTile({
  label,
  value,
  detail,
  tone = "slate",
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  tone?: TileTone;
}) {
  return (
    <div className={["rounded-2xl border px-4 py-4", tileClasses(tone)].join(" ")}>
      <p className={["text-[11px] font-semibold uppercase", tileLabelClasses(tone)].join(" ")}>
        {label}
      </p>
      <div className="mt-2 break-words text-lg font-black leading-snug">{value}</div>
      {detail ? (
        <div className="mt-1 break-words text-sm font-medium text-slate-600">
          {detail}
        </div>
      ) : null}
    </div>
  );
}

function DetailRow({
  label,
  value,
  detail,
}: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <div className="border-b border-slate-200 py-3 last:border-b-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-500">
        {label}
      </p>
      <div className="mt-1 break-words text-sm font-black leading-snug text-slate-950">
        {value}
      </div>
      {detail ? (
        <div className="mt-1 break-words text-xs leading-5 text-slate-500">
          {detail}
        </div>
      ) : null}
    </div>
  );
}

type RequestJsonInit = RequestInit & {
  timeoutMs?: number;
};

const REQUEST_JSON_DEFAULT_TIMEOUT_MS = 45_000;
const REQUEST_JSON_UPLOAD_TIMEOUT_MS = 180_000;
const VERIFF_REQUEST_TIMEOUT_MS = 15_000;
const DRAFT_REQUIRES_DATACREDITO_CODE =
  "SOLICITUD_REQUIERE_CONSULTA_DATACREDITO";
const ACTIVE_SOLICITUD_CONFLICT_CODE = "SOLICITUD_ACTIVA_EXISTENTE";
const ACTIVE_SOLICITUD_RESUME_MESSAGE =
  "Retomando la solicitud activa del cliente...";
const VERIFF_POLL_BACKOFF_MS = [4_000, 6_000, 10_000, 15_000, 30_000] as const;
const VERIFF_POLL_MAX_ATTEMPTS = 12;

async function requestJson<T>(url: string, init: RequestJsonInit = {}) {
  const { timeoutMs, signal: callerSignal, ...requestInit } = init;
  const requestController = new AbortController();
  const isFileUpload =
    typeof FormData !== "undefined" && requestInit.body instanceof FormData;
  const effectiveTimeoutMs =
    timeoutMs ??
    (isFileUpload
      ? REQUEST_JSON_UPLOAD_TIMEOUT_MS
      : REQUEST_JSON_DEFAULT_TIMEOUT_MS);
  let timedOut = false;
  const relayCallerAbort = () => requestController.abort(callerSignal?.reason);

  if (callerSignal?.aborted) {
    relayCallerAbort();
  } else {
    callerSignal?.addEventListener("abort", relayCallerAbort, { once: true });
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    requestController.abort();
  }, effectiveTimeoutMs);

  try {
    const response = await fetch(url, {
      cache: "no-store",
      ...requestInit,
      signal: requestController.signal,
    });

    const data = (await response.json().catch(() => null)) as T & {
      code?: string;
      error?: string;
      warning?: string;
    };

    return {
      ok: response.ok,
      status: response.status,
      data,
    };
  } catch (error) {
    if (timedOut) {
      throw new Error(
        "La operación tardó demasiado. Revisa la conexión e intenta de nuevo."
      );
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    callerSignal?.removeEventListener("abort", relayCallerAbort);
  }
}

const CREDIT_CREATE_RECOVERY_DELAYS_MS = [600, 1_200, 2_400, 4_000];

async function waitForCreditRecovery(delayMs: number) {
  await new Promise((resolve) => window.setTimeout(resolve, delayMs));
}

async function recoverCreatedCreditAfterConnectionLoss(input: {
  documentNumber: string;
  imei: string;
  requestedAt: number;
}) {
  const lookup = input.imei || input.documentNumber;
  if (!lookup) return null;

  for (const delayMs of CREDIT_CREATE_RECOVERY_DELAYS_MS) {
    await waitForCreditRecovery(delayMs);

    try {
      const params = new URLSearchParams({
        search: lookup,
        take: "10",
      });
      const result = await requestJson<CreditListResponse>(
        "/api/creditos?" + params.toString()
      );

      if (!result.ok || !Array.isArray(result.data?.items)) continue;

      const recovered = findCreditCreatedAfterConnectionLoss(
        result.data.items,
        input
      );
      if (recovered) return recovered;
    } catch {
      // The connection may still be recovering. Continue with the next check.
    }
  }

  return null;
}

async function readFileAsDataUrl(file: File) {
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("No se pudo leer la imagen"));
    reader.readAsDataURL(file);
  });
}

const MAX_IMAGE_DATA_URL_LENGTH = 2_500_000;
const MAX_DELIVERY_EVIDENCE_DATA_URL_LENGTH = 1_600_000;

async function normalizeImageFile(file: File) {
  const fileType = String(file.type || "").toLowerCase();
  const fileName = String(file.name || "");

  if (!/(heic|heif)/i.test(fileType) && !/\.(heic|heif)$/i.test(fileName)) {
    return file;
  }

  const { default: heic2any } = await import("heic2any");
  const converted = await heic2any({
    blob: file,
    toType: "image/jpeg",
    quality: 0.92,
  });
  const blob = Array.isArray(converted) ? converted[0] : converted;

  if (!(blob instanceof Blob)) {
    throw new Error("No se pudo convertir la foto HEIC del iPhone.");
  }

  const safeName = (fileName || "captura").replace(/\.(heic|heif)$/i, "");
  return new File([blob], safeName + ".jpg", {
    type: "image/jpeg",
  });
}

async function readVideoDuration(file: File) {
  return await new Promise<number>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement("video");

    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      URL.revokeObjectURL(objectUrl);
      resolve(duration);
    };
    video.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("No se pudo leer la duracion del video."));
    };
    video.src = objectUrl;
  });
}

function inferVideoMimeType(file: File) {
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();

  if (/^video\/(webm|mp4|ogg|quicktime|x-m4v)$/i.test(type)) {
    return type;
  }

  if (/\.webm$/i.test(name)) {
    return "video/webm";
  }

  if (/\.mp4$/i.test(name)) {
    return "video/mp4";
  }

  if (/\.ogg$/i.test(name)) {
    return "video/ogg";
  }

  if (/\.(mov|qt)$/i.test(name)) {
    return "video/quicktime";
  }

  if (/\.m4v$/i.test(name)) {
    return "video/x-m4v";
  }

  return "";
}

function ensureVideoDataUrl(value: string, file?: File) {
  let normalized = String(value || "").trim();
  const inferredMimeType = file ? inferVideoMimeType(file) : "";

  if (
    inferredMimeType &&
    /^data:(application\/octet-stream)?;base64,/i.test(normalized)
  ) {
    normalized = normalized.replace(
      /^data:(application\/octet-stream)?;base64,/i,
      `data:${inferredMimeType};base64,`
    );
  }

  if (!/^data:video\/(webm|mp4|ogg|quicktime|mov|x-m4v);base64,/i.test(normalized)) {
    throw new Error("El video debe guardarse en formato WebM, MP4, OGG o MOV.");
  }

  if (normalized.length > 10_000_000) {
    throw new Error("El video es demasiado pesado. Vuelve a grabarlo con menor peso.");
  }

  return normalized;
}

function getVideoMimeTypeFromDataUrl(value: string) {
  const match = /^data:([^;,]+)[;,]/i.exec(String(value || "").trim());
  return String(match?.[1] || "").toLowerCase();
}

function isBrowserPlayableVideoDataUrl(value: string) {
  const mimeType = getVideoMimeTypeFromDataUrl(value);
  return /^video\/(webm|mp4|ogg)$/i.test(mimeType);
}

function getVideoEvidenceFormatLabel(value: string) {
  const mimeType = getVideoMimeTypeFromDataUrl(value);

  if (mimeType === "video/quicktime" || mimeType === "video/mov") {
    return "QuickTime/MOV";
  }

  if (mimeType === "video/x-m4v") {
    return "M4V";
  }

  if (mimeType === "video/mp4") {
    return "MP4";
  }

  if (mimeType === "video/webm") {
    return "WEBM";
  }

  if (mimeType === "video/ogg") {
    return "OGG";
  }

  return "video";
}

function getVideoEvidenceDownloadName(value: string) {
  const mimeType = getVideoMimeTypeFromDataUrl(value);

  if (mimeType === "video/quicktime" || mimeType === "video/mov") {
    return "video-aprobacion.mov";
  }

  if (mimeType === "video/x-m4v") {
    return "video-aprobacion.m4v";
  }

  if (mimeType === "video/mp4") {
    return "video-aprobacion.mp4";
  }

  if (mimeType === "video/ogg") {
    return "video-aprobacion.ogg";
  }

  return "video-aprobacion.webm";
}

async function compressImageDataUrl(
  dataUrl: string,
  maxSide = 960,
  quality = 0.78
) {
  return await new Promise<string>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      const width = Math.max(1, Math.round(image.width * scale));
      const height = Math.max(1, Math.round(image.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");

      if (!context) {
        reject(new Error("No se pudo preparar la foto"));
        return;
      }

      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    image.onerror = () => reject(new Error("La foto seleccionada no es valida"));
    image.src = dataUrl;
  });
}

function getDocumentCaptureCrop(width: number, height: number) {
  const aspectRatio = 1.586;
  const maxFrameWidth = width * 0.82;
  const maxFrameHeight = height * 0.58;
  let cropWidth = maxFrameWidth;
  let cropHeight = cropWidth / aspectRatio;

  if (cropHeight > maxFrameHeight) {
    cropHeight = maxFrameHeight;
    cropWidth = cropHeight * aspectRatio;
  }

  const x = Math.max(0, Math.round((width - cropWidth) / 2));
  const y = Math.max(0, Math.round((height - cropHeight) / 2 + height * 0.04));

  return {
    x,
    y: Math.min(y, Math.max(0, height - Math.round(cropHeight))),
    width: Math.round(cropWidth),
    height: Math.round(cropHeight),
  };
}

function SignaturePad({
  onChange,
  padKey,
}: {
  onChange: (value: string) => void;
  padKey: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return;
    }

    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * ratio));
    canvas.height = Math.max(1, Math.floor(190 * ratio));

    const context = canvas.getContext("2d");

    if (!context) {
      return;
    }

    context.scale(ratio, ratio);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, rect.width, 190);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = "#0f172a";
    context.lineWidth = 2.4;
    onChange("");
  }, [onChange, padKey]);

  const resolvePoint = (event: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return { x: 0, y: 0 };
    }

    const rect = canvas.getBoundingClientRect();

    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  };

  const beginStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");

    if (!canvas || !context) {
      return;
    }

    const point = resolvePoint(event);
    drawingRef.current = true;
    lastPointRef.current = point;

    context.beginPath();
    context.arc(point.x, point.y, 1.2, 0, Math.PI * 2);
    context.fillStyle = "#0f172a";
    context.fill();
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const moveStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) {
      return;
    }

    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");

    if (!canvas || !context) {
      return;
    }

    const nextPoint = resolvePoint(event);
    context.beginPath();
    context.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    context.lineTo(nextPoint.x, nextPoint.y);
    context.stroke();
    lastPointRef.current = nextPoint;
  };

  const endStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) {
      return;
    }

    drawingRef.current = false;
    event.currentTarget.releasePointerCapture(event.pointerId);
    onChange(canvasRef.current?.toDataURL("image/png") || "");
  };

  return (
    <canvas
      key={padKey}
      ref={canvasRef}
      className="h-[190px] w-full touch-none rounded-[24px] border border-dashed border-[#d8c9b1] bg-white"
      onPointerDown={beginStroke}
      onPointerMove={moveStroke}
      onPointerUp={endStroke}
      onPointerLeave={endStroke}
    />
  );
}

function CameraCaptureModal({
  open,
  slot,
  onClose,
  onCapture,
}: {
  open: boolean;
  slot: CaptureSlot | null;
  onClose: () => void;
  onCapture: (
    value: string,
    slot: CaptureSlot,
    audit?: Partial<EvidenceAudit>
  ) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const countdownRef = useRef<number | null>(null);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const selfieWithDocumentSlot = slot === "selfie-cedula";
  const documentSlot =
    slot === "cedula-frente" || slot === "cedula-respaldo";
  const deliveryEvidenceSlot =
    slot === "foto-entrega" || slot === "foto-remision";
  const videoSlot = slot === "video-aprobacion";

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusFrame = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        recorderRef.current?.state !== "recording"
      ) {
        event.preventDefault();
        onCloseRef.current();
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", handleKeyDown);
      previousFocusRef.current?.focus();
      previousFocusRef.current = null;
    };
  }, [open]);

  const stopActiveStream = () => {
    if (countdownRef.current) {
      window.clearInterval(countdownRef.current);
      countdownRef.current = null;
    }

    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!open || !slot) {
      stopActiveStream();
      setRecording(false);
      setRecordingSeconds(0);
      return;
    }

    let active = true;

    const startCamera = async () => {
      try {
        setStarting(true);
        setError("");

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Este navegador no permite abrir la camara.");
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          audio: videoSlot,
          video: {
            facingMode:
              slot === "selfie" || selfieWithDocumentSlot || videoSlot
                ? "user"
                : "environment",
            width: {
              ideal:
                documentSlot || deliveryEvidenceSlot ? 1920 : videoSlot ? 960 : 1280,
            },
            height: {
              ideal:
                documentSlot || deliveryEvidenceSlot ? 1080 : videoSlot ? 540 : 720,
            },
          },
        });

        if (!active) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => null);
        }
      } catch (cameraError) {
        setError(
          cameraError instanceof Error
            ? cameraError.message
            : "No se pudo iniciar la camara"
        );
      } finally {
        setStarting(false);
      }
    };

    void startCamera();

    return () => {
      active = false;
      stopActiveStream();
      setRecording(false);
    };
  }, [deliveryEvidenceSlot, documentSlot, open, selfieWithDocumentSlot, slot, videoSlot]);

  if (!open || !slot) {
    return null;
  }

  const captureLabelClean =
    slot === "selfie-cedula"
      ? "selfie con la cedula en la mano"
      : slot === "selfie"
      ? "selfie del cliente"
      : slot === "cedula-frente"
        ? "frente de la cedula"
        : slot === "cedula-respaldo"
          ? "respaldo de la cedula"
          : slot === "foto-entrega"
            ? "foto de entrega"
            : slot === "foto-remision"
              ? "foto de remision"
              : "video de aprobacion";

  const finishVideoCapture = (durationSeconds: number) => {
    const slotValue = slot;
    const chunks = [...recordedChunksRef.current];
    recordedChunksRef.current = [];
    setRecording(false);
    setRecordingSeconds(0);

    if (!slotValue || slotValue !== "video-aprobacion") {
      return;
    }

    if (!chunks.length) {
      setError("No se pudo capturar el video. Intenta grabarlo nuevamente.");
      return;
    }

    const mimeType =
      recorderRef.current?.mimeType || "video/webm;codecs=vp8,opus";
    const blob = new Blob(chunks, { type: mimeType });
    const reader = new FileReader();

    reader.onload = () => {
      onCapture(String(reader.result || ""), slotValue, {
        capturedAt: new Date().toISOString(),
        source: "camera",
        durationSeconds,
      });
      onClose();
    };
    reader.onerror = () => {
      setError("No se pudo procesar el video grabado.");
    };
    reader.readAsDataURL(blob);
  };

  const takePicture = () => {
    const video = videoRef.current;

    if (!video) {
      setError("La camara aun no esta lista.");
      return;
    }

    const width = Math.max(1, video.videoWidth || 1280);
    const height = Math.max(1, video.videoHeight || 720);
    const canvas = document.createElement("canvas");

    if (documentSlot) {
      const crop = getDocumentCaptureCrop(width, height);
      const documentMaxWidth = 2200;
      const scale = Math.min(2.6, documentMaxWidth / Math.max(1, crop.width));
      canvas.width = Math.max(1, Math.round(crop.width * scale));
      canvas.height = Math.max(1, Math.round(crop.height * scale));
      const context = canvas.getContext("2d");

      if (!context) {
        setError("No se pudo preparar la captura.");
        return;
      }

      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(
        video,
        crop.x,
        crop.y,
        crop.width,
        crop.height,
        0,
        0,
        canvas.width,
        canvas.height
      );
      onCapture(canvas.toDataURL("image/jpeg", 0.95), slot);
      onClose();
      return;
    }

    const maxSide = slot === "foto-remision" ? 1600 : 1280;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d");

    if (!context) {
      setError("No se pudo preparar la captura.");
      return;
    }

    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    onCapture(
      canvas.toDataURL(
        "image/jpeg",
        slot === "foto-remision" ? 0.9 : slot === "foto-entrega" ? 0.84 : 0.82
      ),
      slot
    );
    onClose();
  };

  const startVideoRecording = () => {
    const stream = streamRef.current;

    if (!stream) {
      setError("La camara aun no esta lista.");
      return;
    }

    if (typeof MediaRecorder === "undefined") {
      setError("Este navegador no permite grabar video desde la camara.");
      return;
    }

    const mimeType = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ].find((candidate) =>
      typeof MediaRecorder.isTypeSupported === "function"
        ? MediaRecorder.isTypeSupported(candidate)
        : candidate === "video/webm"
    );

    try {
      recordedChunksRef.current = [];
      setRecording(true);
      setError("");
      setRecordingSeconds(0);

      const startedAt = Date.now();
      const recorder = mimeType
        ? new MediaRecorder(stream, {
            mimeType,
            videoBitsPerSecond: 850_000,
            audioBitsPerSecond: 96_000,
          })
        : new MediaRecorder(stream);

      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };
      recorder.onstop = () => {
        const elapsedSeconds = Math.max(
          1,
          Math.round((Date.now() - startedAt) / 1000)
        );
        finishVideoCapture(elapsedSeconds);
      };
      recorder.start(250);

      countdownRef.current = window.setInterval(() => {
        setRecordingSeconds((current) => current + 1);
      }, 1000);
    } catch (recordError) {
      setRecording(false);
      setRecordingSeconds(0);
      setError(
        recordError instanceof Error
          ? recordError.message
          : "No se pudo iniciar la grabacion de video."
      );
    }
  };

  const stopVideoRecording = () => {
    if (countdownRef.current) {
      window.clearInterval(countdownRef.current);
      countdownRef.current = null;
    }

    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="camera-capture-title"
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/75 px-4 py-4 sm:items-center sm:py-6"
    >
      <div className="max-h-[calc(100dvh-2rem)] w-full max-w-3xl overflow-y-auto overscroll-contain rounded-[28px] border border-white/10 bg-[#0f172a] p-5 text-white shadow-[0_25px_80px_rgba(15,23,42,0.5)]">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-[#f1d19c]">
              Captura guiada
            </p>
            <h3
              id="camera-capture-title"
              className="mt-2 text-2xl font-black tracking-tight"
            >
              Tomar {captureLabelClean}
            </h3>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300">
              {videoSlot
                ? "Graba el video donde el cliente diga: YO [NOMBRE] APRUEBO LA COMPRA CON FINSERPAY."
                : selfieWithDocumentSlot
                  ? "Usa la camara frontal. Deben verse claramente el rostro del cliente y la cedula sostenida en su mano."
                : deliveryEvidenceSlot
                  ? "Usa la camara posterior y procura que la evidencia quede completa, enfocada y legible."
                  : "Se abre la camara del computador para capturar la evidencia y anexarla al contrato digital."}
            </p>
          </div>

          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            className="rounded-2xl border border-white/15 bg-white/10 px-4 py-2 text-sm font-semibold text-white transition hover:bg-white/16"
          >
            Cerrar
          </button>
        </div>

        <div className="mt-5 rounded-[24px] border border-white/10 bg-black/50 p-3">
          <div className="relative">
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className={[
                "h-[38dvh] min-h-[160px] max-h-[420px] w-full rounded-[18px] bg-black sm:h-[52dvh]",
                documentSlot ? "object-contain" : "object-cover",
              ].join(" ")}
            />
            {documentSlot && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-[220px] w-[350px] max-w-[82%] rounded-[26px] border-[3px] border-dashed border-[#f1d19c] shadow-[0_0_0_999px_rgba(15,23,42,0.38)]">
                  <div className="absolute -top-10 left-1/2 w-max -translate-x-1/2 rounded-full bg-slate-950/75 px-3 py-1 text-[11px] font-semibold tracking-[0.14em] text-[#f8dfb9]">
                    Acerca solo la cedula al marco
                  </div>
                  <div className="absolute -bottom-12 left-1/2 w-max max-w-[92vw] -translate-x-1/2 rounded-2xl bg-slate-950/75 px-4 py-2 text-center text-xs text-slate-100">
                    La selfie ya va aparte. Aqui debe verse solo el documento, centrado y legible.
                  </div>
                </div>
              </div>
            )}
            {videoSlot && (
              <div className="pointer-events-none absolute inset-0 flex items-end justify-center pb-6">
                <div className="rounded-2xl bg-slate-950/75 px-4 py-3 text-center text-xs font-medium text-slate-100">
                  Mira al frente y di claramente:
                  <span className="mt-1 block text-sm font-semibold text-[#f8dfb9]">
                    YO APRUEBO LA COMPRA CON FINSERPAY
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {(starting || error) && (
          <div
            className={[
              "mt-4 rounded-2xl border px-4 py-3 text-sm",
              error
                ? "border-red-200/30 bg-red-500/10 text-red-100"
                : "border-sky-200/30 bg-sky-500/10 text-sky-100",
            ].join(" ")}
          >
            {error || "Abriendo camara... autoriza el acceso para continuar."}
          </div>
        )}

        <div className="mt-5 flex flex-wrap gap-3">
          {videoSlot ? (
            <button
              type="button"
              onClick={recording ? stopVideoRecording : startVideoRecording}
              disabled={starting || Boolean(error)}
              className="rounded-2xl bg-[#1f8f65] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#18724f] disabled:opacity-70"
            >
              {recording
                ? `Detener grabacion (${recordingSeconds}s)`
                : "Grabar video"}
            </button>
          ) : (
            <button
              type="button"
              onClick={takePicture}
              disabled={starting || Boolean(error)}
              className="rounded-2xl bg-[#1f8f65] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#18724f] disabled:opacity-70"
            >
              Capturar ahora
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            disabled={recording}
            className="rounded-2xl border border-white/15 bg-white/5 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}

function VideoEvidenceCard({
  title,
  description,
  metaLabel,
  value,
  onOpenCamera,
  onRemove,
  onFileChange,
}: {
  title: string;
  description: string;
  metaLabel?: string;
  value: string;
  onOpenCamera: () => void;
  onRemove: () => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <div className="fp-evidence-card rounded-[24px] border border-[#cbe4e8] bg-[#f6fcfd] p-4">
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
        {title}
      </p>
      <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>

      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={onOpenCamera}
          className="rounded-2xl bg-[#145a5a] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a]"
        >
          Grabar video
        </button>

        <label className="inline-flex cursor-pointer items-center rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50">
          Cargar video
          <input
            type="file"
            accept="video/webm,video/mp4,video/ogg,video/quicktime,.mov,video/*"
            onChange={onFileChange}
            className="hidden"
          />
        </label>

        <button
          type="button"
          onClick={onRemove}
          disabled={!value}
          className="rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
        >
          Borrar y grabar de nuevo
        </button>
      </div>

      <div className="fp-evidence-preview mt-4 rounded-[22px] border border-dashed border-[#d8c9b1] bg-white p-3">
        <VideoEvidencePreview
          value={value}
          emptyLabel="Aun no hay video registrado."
          heightClassName="h-52"
          roundedClassName="rounded-[16px]"
        />
      </div>

      {metaLabel ? (
        <p className="mt-3 text-xs font-medium leading-5 text-slate-500">{metaLabel}</p>
      ) : null}
    </div>
  );
}

function VideoEvidencePreview({
  value,
  emptyLabel,
  heightClassName,
  roundedClassName = "rounded-2xl",
}: {
  value: string;
  emptyLabel: string;
  heightClassName: string;
  roundedClassName?: string;
}) {
  const [failedPreviewValue, setFailedPreviewValue] = useState<string | null>(null);

  if (!value) {
    return (
      <div
        className={[
          "flex items-center justify-center bg-slate-50 text-sm text-slate-500",
          heightClassName,
          roundedClassName,
        ].join(" ")}
      >
        {emptyLabel}
      </div>
    );
  }

  const previewFailed = failedPreviewValue === value;
  const showPlayer = isBrowserPlayableVideoDataUrl(value) && !previewFailed;
  const formatLabel = getVideoEvidenceFormatLabel(value);
  const downloadName = getVideoEvidenceDownloadName(value);

  if (!showPlayer) {
    return (
      <div
        className={[
          "flex flex-col items-center justify-center gap-3 bg-slate-50 px-5 text-center",
          heightClassName,
          roundedClassName,
        ].join(" ")}
      >
        <div>
          <p className="text-sm font-bold text-slate-900">Video guardado</p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Formato {formatLabel}. Si no se reproduce en este navegador, abre o descarga el archivo.
          </p>
        </div>
        <a
          href={value}
          download={downloadName}
          className="rounded-2xl bg-[#145a5a] px-4 py-2 text-xs font-bold text-white transition hover:bg-[#0f4a4a]"
        >
          Abrir / descargar video
        </a>
      </div>
    );
  }

  return (
    <div>
      <video
        src={value}
        controls
        preload="metadata"
        onError={() => setFailedPreviewValue(value)}
        onLoadedMetadata={(event) => {
          const duration = event.currentTarget.duration;
          if (!Number.isFinite(duration) || duration <= 0) {
            setFailedPreviewValue(value);
          }
        }}
        className={[
          "w-full bg-slate-950 object-contain",
          heightClassName,
          roundedClassName,
        ].join(" ")}
      />
      <a
        href={value}
        download={downloadName}
        className="mt-3 inline-flex rounded-2xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50"
      >
        Descargar video
      </a>
    </div>
  );
}

function EvidenceCaptureCard({
  title,
  description,
  metaLabel,
  value,
  tone = "teal",
  previewFit = "cover",
  onOpenCamera,
  onRemove,
  onFileChange,
}: {
  title: string;
  description: string;
  metaLabel?: string;
  value: string;
  tone?: "teal" | "amber" | "slate";
  previewFit?: "cover" | "contain";
  onOpenCamera: () => void;
  onRemove: () => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toneClasses =
    tone === "amber"
      ? "border-[#ead7b8] bg-[#fffaf2]"
      : tone === "slate"
        ? "border-slate-200 bg-slate-50"
        : "border-[#cbe4e8] bg-[#f6fcfd]";

  return (
    <div className={["fp-evidence-card rounded-[24px] border p-4", toneClasses].join(" ")}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
        {title}
      </p>
      <p className="mt-2 text-sm leading-6 text-slate-600">{description}</p>

      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          onClick={onOpenCamera}
          aria-label={`Tomar foto para ${title.toLowerCase()}`}
          className="rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
        >
          Tomar foto
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          aria-label={`Cargar archivo para ${title.toLowerCase()}`}
          className="inline-flex items-center rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
        >
          Cargar archivo
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
          aria-label={`Cargar archivo para ${title.toLowerCase()}`}
          onChange={onFileChange}
          className="hidden"
        />

        <button
          type="button"
          onClick={onRemove}
          aria-label={`Borrar foto de ${title.toLowerCase()}`}
          disabled={!value}
          className="rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
        >
          Borrar y tomar otra
        </button>
      </div>

      <div className="fp-evidence-preview mt-4 rounded-[22px] border border-dashed border-[#d8c9b1] bg-white p-3">
        {value ? (
          <img
            src={value}
            alt={title}
            className={[
              "h-52 w-full rounded-[16px]",
              previewFit === "contain" ? "object-contain" : "object-cover",
            ].join(" ")}
          />
        ) : (
          <div className="flex h-52 items-center justify-center rounded-[16px] bg-slate-50 text-sm text-slate-500">
            Aun no hay captura.
          </div>
        )}
      </div>

      {metaLabel ? (
        <p className="mt-3 text-xs font-medium leading-5 text-slate-500">{metaLabel}</p>
      ) : null}
    </div>
  );
}

function evidenceFingerprintPart(value: string) {
  const normalized = String(value || "").trim();

  if (!normalized) return "0";

  return [
    normalized.length,
    normalized.slice(0, 32),
    normalized.slice(-32),
  ].join(":");
}

function iphoneClosureFingerprint(options: {
  enrollmentVerified: boolean;
  enrollmentConfirmedAt: string;
  cedulaFrenteDataUrl: string;
  cedulaRespaldoDataUrl: string;
  selfieCedulaDataUrl: string;
  fotoEntregaDataUrl: string;
  fotoRemisionDataUrl: string;
}) {
  return [
    options.enrollmentVerified ? "1" : "0",
    options.enrollmentConfirmedAt,
    evidenceFingerprintPart(options.cedulaFrenteDataUrl),
    evidenceFingerprintPart(options.cedulaRespaldoDataUrl),
    evidenceFingerprintPart(options.selfieCedulaDataUrl),
    evidenceFingerprintPart(options.fotoEntregaDataUrl),
    evidenceFingerprintPart(options.fotoRemisionDataUrl),
  ].join("|");
}

function DeliveryEvidenceCard({
  index,
  title,
  value,
  previewFit = "cover",
  disabled = false,
  persisted = false,
  onRemove,
  onFileChange,
}: {
  index: number;
  title: string;
  description?: string;
  metaLabel?: string;
  value: string;
  tone?: "teal" | "amber" | "slate";
  previewFit?: "cover" | "contain";
  disabled?: boolean;
  persisted?: boolean;
  onOpenCamera?: () => void;
  onRemove: () => void;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const selectFile = () => {
    if (disabled || !fileInputRef.current) return;
    fileInputRef.current.value = "";
    fileInputRef.current.click();
    setMenuOpen(false);
  };

  return (
    <article
      className={[
        "relative min-h-[250px] rounded-lg border bg-white p-3 transition",
        disabled
          ? "border-slate-200 bg-slate-50 opacity-55"
          : value
            ? persisted
              ? "border-[#9bd321]"
              : "border-slate-300"
            : "border-slate-200",
      ].join(" ")}
      data-disabled={disabled || undefined}
    >
      <div className="flex min-h-8 items-start justify-between gap-2">
        <h5 className="text-sm font-semibold text-slate-950">
          {index}. {title}
        </h5>
        {value ? (
          <div className="relative flex items-center gap-2">
            <span
              className={[
                "inline-flex h-7 w-7 items-center justify-center rounded-full",
                persisted
                  ? "bg-[#2f9f4f] text-white"
                  : "border border-slate-300 bg-white text-slate-500",
              ].join(" ")}
              aria-label={persisted ? "Evidencia guardada" : "Guardando evidencia"}
            >
              {persisted ? (
                <Check className="h-4 w-4" strokeWidth={2.5} />
              ) : (
                <LoaderCircle className="h-4 w-4 animate-spin" strokeWidth={2} />
              )}
            </span>
            <button
              type="button"
              aria-label={`Opciones de ${title.toLowerCase()}`}
              aria-expanded={menuOpen && !disabled}
              disabled={disabled}
              onClick={() => setMenuOpen((current) => !current)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <MoreHorizontal className="h-4 w-4" strokeWidth={2} />
            </button>
            {menuOpen && !disabled ? (
              <div className="absolute right-0 top-10 z-10 w-36 rounded-md border border-slate-200 bg-white p-1 shadow-lg">
                <button type="button" onClick={selectFile} className="flex min-h-10 w-full items-center rounded px-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50">
                  Reemplazar
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onRemove();
                    setMenuOpen(false);
                  }}
                  className="flex min-h-10 w-full items-center rounded px-3 text-left text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  Eliminar
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <span className="h-7 w-7 rounded-full border border-slate-300" aria-hidden="true" />
        )}
      </div>

      <div className="mt-3 flex h-36 items-center justify-center overflow-hidden rounded-md bg-[#f5f5f2]">
        {value ? (
          <img
            src={value}
            alt={title}
            className={[
              "h-full w-full",
              previewFit === "contain" ? "object-contain" : "object-cover",
            ].join(" ")}
          />
        ) : (
          <Camera className="h-14 w-14 text-slate-800" strokeWidth={1.35} aria-hidden="true" />
        )}
      </div>

      {!value ? (
        <button
          type="button"
          onClick={selectFile}
          disabled={disabled}
          className="mt-3 min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-xs font-bold uppercase text-slate-950 hover:border-slate-950 disabled:cursor-not-allowed"
        >
          Agregar foto
        </button>
      ) : null}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        aria-label={`Agregar foto de ${title.toLowerCase()}`}
        disabled={disabled}
        onChange={onFileChange}
        className="hidden"
      />
    </article>
  );
}

function esAliadoFinserPay(codigo: string | null | undefined) {
  return String(codigo || "").trim().toUpperCase() === "FINSERPAY";
}

function IdentityValidationDialog({
  open,
  onClose,
  dismissible = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  dismissible?: boolean;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) {
      return;
    }

    const previousActiveElement = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    const backgroundElements = Array.from(document.body.children)
      .filter((element): element is HTMLElement =>
        element instanceof HTMLElement && element !== backdropRef.current
      )
      .map((element) => ({
        element,
        ariaHidden: element.getAttribute("aria-hidden"),
        inert: element.hasAttribute("inert"),
      }));

    backgroundElements.forEach(({ element }) => {
      element.setAttribute("aria-hidden", "true");
      element.setAttribute("inert", "");
    });
    document.body.style.overflow = "hidden";
    const focusFrame = window.requestAnimationFrame(() => {
      if (dismissible) {
        closeButtonRef.current?.focus();
        return;
      }
      dialogRef.current?.focus();
    });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (dismissible) {
          onCloseRef.current();
        }
        return;
      }

      if (event.key !== "Tab") {
        return;
      }

      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        ) || []
      ).filter((element) => element.getClientRects().length > 0);

      if (!focusable.length) {
        event.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (document.activeElement === dialogRef.current) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      backgroundElements.forEach(({ element, ariaHidden, inert }) => {
        if (ariaHidden === null) {
          element.removeAttribute("aria-hidden");
        } else {
          element.setAttribute("aria-hidden", ariaHidden);
        }
        if (!inert) {
          element.removeAttribute("inert");
        }
      });
      previousActiveElement?.focus();
    };
  }, [dismissible, open]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      ref={backdropRef}
      className="fp-identity-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (dismissible && event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        ref={dialogRef}
        className="fp-identity-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fp-identity-modal-title"
        aria-describedby="fp-identity-modal-description"
        tabIndex={-1}
      >
        <p id="fp-identity-modal-description" className="sr-only">
          Validación segura de identidad del cliente mediante Veriff.
        </p>
        {dismissible ? (
          <button
            ref={closeButtonRef}
            type="button"
            className="fp-identity-modal-close"
            onClick={onClose}
            aria-label="Cerrar ventana de validacion"
          >
            <X className="h-5 w-5" strokeWidth={1.8} aria-hidden="true" />
          </button>
        ) : null}
        {children}
      </section>
    </div>,
    document.body
  );
}

function getDataCreditoClientDisplayName(approval: DataCreditoApprovedResult | null, currentFullName = "") {
  const identity = approval?.identity;
  const recovered = identity?.effective.fullName || identity?.original.fullName || "";
  return identity?.effective.nameMode === "FULL_NAME_ONLY" ? recovered : currentFullName || recovered;
}

function DataCreditoClientNameBar({ fullName, canEditComponents, editing, givenNames, secondSurname,
  onGivenNamesChange, onSecondSurnameChange, givenNamesInputProps, givenNamesError }: {
  fullName: string;
  canEditComponents: boolean;
  editing: boolean;
  givenNames: string;
  secondSurname: string;
  onGivenNamesChange: (value: string) => void;
  onSecondSurnameChange: (value: string) => void;
  givenNamesInputProps: { id: string; onBlur?: () => void; "aria-invalid"?: boolean; "aria-describedby"?: string };
  givenNamesError: ReactNode;
}) {
  return (
    <div className="md:col-span-2">
      <label htmlFor="clienteNombre" className="mb-2 block text-sm font-semibold text-slate-700">Nombres y apellidos</label>
      <input id="clienteNombre" value={fullName} readOnly autoComplete="off" className="w-full rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-surface)] px-4 py-3 text-base text-[var(--fp-graphite)] outline-none focus:border-[var(--fp-graphite)] focus:ring-2 focus:ring-[var(--fp-lime-soft)]" />
      {canEditComponents && editing ? (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor={givenNamesInputProps.id} className="mb-2 block text-sm font-semibold text-slate-700">Nombre(s)</label>
            <input {...givenNamesInputProps} value={givenNames} onChange={(event) => onGivenNamesChange(event.target.value)} className="w-full rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-surface)] px-4 py-3 text-base text-[var(--fp-graphite)] outline-none focus:border-[var(--fp-graphite)] focus:ring-2 focus:ring-[var(--fp-lime-soft)]" />
            {givenNamesError}
          </div>
          <div>
            <label htmlFor="clienteSegundoApellido" className="mb-2 block text-sm font-semibold text-slate-700">Segundo apellido (si aplica)</label>
            <input id="clienteSegundoApellido" value={secondSurname} onChange={(event) => onSecondSurnameChange(event.target.value)} maxLength={90} className="w-full rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-surface)] px-4 py-3 text-base text-[var(--fp-graphite)] outline-none focus:border-[var(--fp-graphite)] focus:ring-2 focus:ring-[var(--fp-lime-soft)]" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function serializeCreditDraftSaveRequest(input: { draftId: number | null; currentStep: number; payload: CreditDraftPayload; payloadScope?: "FULL" | "DELIVERY_EVIDENCE"; action?: "ADVANCE_CLIENT" }) {
  return JSON.stringify({ id: input.draftId, currentStep: input.currentStep,
    ...(input.action ? { action: input.action } : {}),
    payloadScope: input.payloadScope || "FULL", payload: { ...input.payload, wizardStep: input.currentStep } });
}

function creditAuthorizationHolderKey(documentType: string, document: string, phone: string) {
  return `${documentType}:${document.replace(/[.\s]/g, "")}:${normalizeCreditContactPhoneInput(phone)}`;
}

function isDataCreditoClientIdentityReady(
  approval: DataCreditoApprovedResult | null,
  documentNumber: string,
  documentType: string
) {
  if (!approval) return true;
  const identity = approval.identity;
  if (!identity) return false;
  if (identity.effective.nameMode !== "FULL_NAME_ONLY") {
    return Boolean(identity.effective.firstSurname && identity.effective.documentNumber && identity.effective.documentType);
  }
  const queryDocument = approval.documentNumber.replace(/[.\s]/g, "");
  if (!getDataCreditoClientDisplayName(approval).trim() || !/^\d{5,15}$/.test(queryDocument) ||
      documentNumber.replace(/[.\s]/g, "") !== queryDocument || documentType !== "CEDULA_DE_CIUDADANIA") return false;
  return [identity.original, identity.effective].every((value) =>
    (!value.documentNumber || value.documentNumber.replace(/[.\s]/g, "") === queryDocument) &&
    (!value.documentType || value.documentType === "CEDULA_DE_CIUDADANIA")
  );
}

function formatCreditDraftSaveError(
  data: { error?: string; code?: string } | null | undefined,
  fallback = "No se pudo guardar el borrador"
) {
  if (data?.code === "IMEI_CONFIRMATION_REQUIRED") return "Revisa el IMEI en Equipo y plan y pulsa Continuar para confirmarlo.";
  const message = typeof data?.error === "string" && data.error.trim() ? data.error.trim() : fallback;
  const code = typeof data?.code === "string" && /^[A-Z][A-Z0-9_]{2,79}$/.test(data.code) ? data.code : null;
  return code ? `${message} Código: ${code}.` : message;
}

function VeriffDraftPreparationFailure({ message, onRetry, onBack }: { message: string; onRetry: () => void; onBack: () => void }) {
  return <div className="fp-identity-modal-content is-result">
    <p className="fp-identity-modal-kicker is-rejected">Solicitud pendiente de guardar</p>
    <h2 id="fp-identity-modal-title">Guarda la solicitud para continuar</h2>
    <p className="fp-identity-modal-lead" role="alert">{message}</p>
    <p className="fp-identity-modal-result-copy">La validación de identidad todavía no se ha iniciado. Revisa la solicitud y vuelve a guardar.</p>
    <button type="button" className="fp-identity-modal-primary" onClick={onRetry}>Reintentar guardado</button>
    <button type="button" className="fp-identity-modal-cancel" onClick={onBack}>Volver al cliente</button>
  </div>;
}

export default function CreditFactoryConsole({
  initialSession,
  initialSeller = null,
  view = "factory",
  initialSearch = "",
  initialSelectedId = null,
  initialDraftId = null,
  entryMode = "default",
  devicePlatform = null,
  chooseDevicePlatform = false,
  embeddedLookup = false,
}: {
  initialSession: SessionUser;
  initialSeller?: SellerSessionProfile;
  view?: "factory" | "payments" | "lookup";
  initialSearch?: string;
  initialSelectedId?: number | null;
  initialDraftId?: number | null;
  entryMode?: "default" | "create-client" | "delivery" | "simulator";
  devicePlatform?: DevicePlatform | null;
  chooseDevicePlatform?: boolean;
  embeddedLookup?: boolean;
}) {
  const canAdmin = String(initialSession.rolNombre || "").toUpperCase() === "ADMIN";
  const canSeeInternalPricing =
    canAdmin && esAliadoFinserPay(initialSession.aliadoAccesoCodigo);
  const canSupervisor = !canAdmin && initialSeller?.tipoPerfil === "SUPERVISOR";
  const canViewSavedCredits = canAdmin || canSupervisor;
  const paymentsView = view === "payments";
  const lookupView = view === "lookup";
  const createClientMode = !paymentsView && !lookupView && entryMode === "create-client";
  const deliveryMode = !paymentsView && !lookupView && entryMode === "delivery";
  const simulatorMode = !paymentsView && !lookupView && entryMode === "simulator";
  const canSeeEquipmentBasePrice = canSeeInternalPricing || (canAdmin && simulatorMode);
  const lookupMode = (lookupView && canViewSavedCredits) || deliveryMode;
  const dataCreditoCreditCreationMode =
    !paymentsView && !lookupMode && !simulatorMode;
  const clientLookupMode = lookupView && canViewSavedCredits;
  const embeddedClientLookup = clientLookupMode && embeddedLookup;
  const canAdminMoveFreelyInFactory = canSeeInternalPricing && createClientMode;
  const pathname = usePathname();
  const normalizedInitialSearch = initialSearch.trim();
  const [draftDevicePlatform, setDraftDevicePlatform] =
    useState<DevicePlatform | null>(devicePlatform);
  const currentDevicePlatform: DevicePlatform =
    draftDevicePlatform || devicePlatform || "android";
  const iphoneFactory = currentDevicePlatform === "iphone";
  const dataCreditoPlatform = iphoneFactory ? "IPHONE" : "ANDROID";
  const shouldShowDeviceChoice =
    chooseDevicePlatform && createClientMode && !initialDraftId;
  const buildCreditPlatformHref = (platform: DevicePlatform) => {
    const params = new URLSearchParams();
    params.set("mode", "create-client");
    params.set("platform", platform);

    if (normalizedInitialSearch) {
      params.set("search", normalizedInitialSearch);
    }

    if (initialSelectedId) {
      params.set("selected", String(initialSelectedId));
    }

    return `${pathname}?${params.toString()}`;
  };
  const [credits, setCredits] = useState<CreditItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedId);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<HTMLDivElement | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingPayments, setLoadingPayments] = useState(false);
  const [creating, setCreating] = useState(false);
  const [completedCredit, setCompletedCredit] =
    useState<CompletedCreditState | null>(null);
  const [registeringPayment, setRegisteringPayment] = useState(false);
  const [runningCommand, setRunningCommand] = useState<CreditAdminCommand | null>(null);
  const [searchTerm, setSearchTerm] = useState(normalizedInitialSearch);
  const [activeSearch, setActiveSearch] = useState(normalizedInitialSearch);
  const [draftId, setDraftId] = useState<number | null>(initialDraftId);
  const [sellerRecoveryContext, setSellerRecoveryContext] = useState<SellerSessionRecoveryContext | null>(null);
  const sellerRecoveryFlightRef = useRef<{
    context: SellerSessionRecoveryContext;
    promise: Promise<boolean>;
    resolve: (recovered: boolean) => void;
  } | null>(null);
  const finishSellerSessionRecovery = useCallback((recovered: boolean) => {
    const pending = sellerRecoveryFlightRef.current;
    sellerRecoveryFlightRef.current = null;
    setSellerRecoveryContext(null);
    pending?.resolve(recovered);
  }, []);
  const requestSellerSessionRecovery = useCallback((currentDraftId: number | null) => {
    if (!currentDraftId || !initialSeller || canAdmin) return Promise.resolve(false);
    const context = {
      draftId: currentDraftId, userId: initialSession.id,
      sellerId: initialSeller.id, sellerName: initialSeller.nombre,
      siteId: initialSession.sedeId, siteName: initialSession.sedeNombre,
    };
    const active = sellerRecoveryFlightRef.current;
    if (active && active.context.draftId === context.draftId && active.context.userId === context.userId
      && active.context.sellerId === context.sellerId && active.context.siteId === context.siteId) return active.promise;
    active?.resolve(false);
    let resolve!: (recovered: boolean) => void;
    const promise = new Promise<boolean>(done => { resolve = done; });
    sellerRecoveryFlightRef.current = { context, promise, resolve };
    setSellerRecoveryContext(context);
    return promise;
  }, [canAdmin, initialSeller, initialSession.id, initialSession.sedeId, initialSession.sedeNombre]);
  useEffect(() => {
    const active = sellerRecoveryFlightRef.current;
    if (active && (active.context.draftId !== draftId || active.context.userId !== initialSession.id
      || active.context.sellerId !== initialSeller?.id || active.context.siteId !== initialSession.sedeId)) {
      finishSellerSessionRecovery(false);
    }
  }, [draftId, initialSession.id, initialSeller?.id, initialSession.sedeId, finishSellerSessionRecovery]);
  useEffect(() => () => {
    sellerRecoveryFlightRef.current?.resolve(false);
    sellerRecoveryFlightRef.current = null;
  }, []);
  const recoverDraftRequest = useCallback(async <T,>(currentDraftId: number | null, retry: () => Promise<T>, isCurrent: () => boolean) => {
    if (!isCurrent()) throw new Error("La solicitud cambió. Revisa los datos actuales antes de guardar.");
    if (!await requestSellerSessionRecovery(currentDraftId)) {
      throw new Error("Confirma tu perfil para guardar. Los cambios pendientes permanecen en esta pantalla.");
    }
    // A cancelled autosave or changed case must never write its old payload
    // after the PIN has been entered, even if the session was restored.
    if (!isCurrent()) throw new Error("La solicitud cambió. Revisa los datos actuales antes de guardar.");
    return retry();
  }, [requestSellerSessionRecovery]);
  const [analystDataRevision, setAnalystDataRevision] = useState(0);
  const analystDataSnapshotRef = useRef<AnalystDraftDataSnapshot | null>(null);
  const [analystFinancialRevision, setAnalystFinancialRevision] = useState(0);
  const [analystEvidenceRevision, setAnalystEvidenceRevision] = useState(0);
  const analystFinancialSnapshotRef = useRef<AnalystDraftCorrectionSnapshot | null>(null);
  const analystEvidenceSnapshotRef = useRef<AnalystDraftCorrectionSnapshot | null>(null);
  const [draftStatus, setDraftStatus] = useState<
    "idle" | "loading" | "saving" | "saved" | "error"
  >(initialDraftId ? "loading" : "idle");
  const [draftResumeHydrating, setDraftResumeHydrating] = useState(
    Boolean(initialDraftId)
  );
  const draftResumeHydrationRef = useRef(Boolean(initialDraftId));
  const updateDraftResumeHydration = useCallback((active: boolean) => {
    draftResumeHydrationRef.current = active;
    setDraftResumeHydrating(active);
  }, []);
  const [draftErrorMessage, setDraftErrorMessage] = useState("");
  const draftSaveConflictFingerprintRef = useRef<string | null>(null);
  const wizardStepTransitionInFlightRef = useRef(false);
  const [wizardStepTransitioning, setWizardStepTransitioning] = useState(false);
  const [draftResumeLoadFailed, setDraftResumeLoadFailed] = useState(false);
  const [draftLoadRetryKey, setDraftLoadRetryKey] = useState(0);
  const [showPaymentResults, setShowPaymentResults] = useState(false);
  const [paymentsTab, setPaymentsTab] = useState<"pay" | "history">("pay");
  const [showPaymentConfirmation, setShowPaymentConfirmation] = useState(false);
  const [clientDossierTab, setClientDossierTab] = useState<
    "summary" | "credits" | "documents" | "history"
  >("summary");
  const [showSearchResults, setShowSearchResults] = useState(true);
  const [showLookupDetail, setShowLookupDetail] = useState(false);
  const [showCreditManagement, setShowCreditManagement] = useState(false);
  const creditManagementRef = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (showCreditManagement) creditManagementRef.current?.showModal();
    else creditManagementRef.current?.close();
  }, [showCreditManagement]);
  const [documentRenderDate, setDocumentRenderDate] = useState("");
  const [documentRenderDateTime, setDocumentRenderDateTime] = useState("");
  const selectedCreditPanelRef = useRef<HTMLDivElement | null>(null);
  const lookupDetailPanelRef = useRef<HTMLDivElement | null>(null);
  const historySectionRef = useRef<HTMLDivElement | null>(null);
  const registeringPaymentRef = useRef(false);
  const factoryClosingOperationInFlightRef = useRef(false);
  const [wizardStep, setWizardStep] = useState(simulatorMode ? 2 : 1);
  const provider = useAucoProcess(createClientMode && !simulatorMode ? draftId : null, wizardStep === 4,
    requestSellerSessionRecovery, draftResumeHydrating || draftResumeLoadFailed);
  const auco = provider.process;
  const legacyAllowed = !auco && !provider.waiting;
  const aucoSigned = Boolean(!provider.waiting && auco?.signed && auco.identityApproved && auco.remission);
  const aucoStarted = hasStartedAucoProcess(auco);
  const [enrollmentRequestBusy, setEnrollmentRequestBusy] = useState(false);
  const deliveryWorkspace = createClientMode && wizardStep === 5;
  const equipmentSignatureWorkspace = createClientMode && !simulatorMode && (wizardStep === 2 || wizardStep === 4);
  const aucoSignatureWorkspace = equipmentSignatureWorkspace && wizardStep === 4 && !provider.waiting && Boolean(auco && draftId);
  const compactSaleWorkspace = deliveryWorkspace || equipmentSignatureWorkspace;
  const canSearchCreditsInCurrentView = paymentsView || lookupMode;
  const showSearchSection = paymentsView || lookupMode;
  const [clienteNombre, setClienteNombre] = useState("");
  const [clientePrimerNombre, setClientePrimerNombre] = useState("");
  const [clientePrimerApellido, setClientePrimerApellido] = useState("");
  const [clienteSegundoApellido, setClienteSegundoApellido] = useState("");
  const [editingDataCreditoNames, setEditingDataCreditoNames] = useState(false);
  const [missingIdentitySurname, setMissingIdentitySurname] = useState("");
  const [completingMissingIdentity, setCompletingMissingIdentity] = useState(false);
  const [missingIdentityReviewError, setMissingIdentityReviewError] = useState("");
  const preservedCanonicalClientNameRef = useRef<{
    firstNames: string;
    firstSurname: string;
    secondSurname: string;
    fullName: string;
  } | null>(null);
  const [clienteTipoDocumento, setClienteTipoDocumento] = useState(
    DOCUMENT_TYPE_OPTIONS[0].value
  );
  const [clienteDireccion, setClienteDireccion] = useState("");
  const [clienteDocumento, setClienteDocumento] = useState("");
  const [clienteFechaNacimiento, setClienteFechaNacimiento] = useState("");
  const [clienteFechaExpedicion, setClienteFechaExpedicion] = useState("");
  const [clienteTelefono, setClienteTelefono] = useState("");
  const [clienteCorreo, setClienteCorreo] = useState("");
  const [clienteDepartamento, setClienteDepartamento] = useState("");
  const [clienteCiudad, setClienteCiudad] = useState("");
  const [clienteGenero, setClienteGenero] = useState("");
  const [clienteEstadoCivil, setClienteEstadoCivil] = useState("");
  const [clienteEstrato, setClienteEstrato] = useState("");
  const [dataCreditoAssessmentId, setDataCreditoAssessmentId] = useState<
    string | null
  >(null);
  const [dataCreditoResumeErrorCode, setDataCreditoResumeErrorCode] =
    useState<string | null>(null);
  const [dataCreditoApproval, setDataCreditoApproval] = useState<
    DataCreditoApprovedResult | null
  >(null);
  const dataCreditoInternalException = dataCreditoApproval?.creditAuthorizationSource === "INTERNAL_EXCEPTION";
  const dataCreditoFullNameOnly = dataCreditoApproval?.identity?.effective.nameMode === "FULL_NAME_ONLY";
  const dataCreditoCanEditNameComponents = Boolean(dataCreditoApproval?.identity?.effective.firstSurname && !dataCreditoFullNameOnly);
  const [dataCreditoSimulation, setDataCreditoSimulation] =
    useState<DataCreditoPolicySimulation | null>(null);
  const [dataCreditoSimulationStatus, setDataCreditoSimulationStatus] =
    useState<DataCreditoSimulationStatus>("idle");
  const [dataCreditoSimulationMessage, setDataCreditoSimulationMessage] =
    useState("");
  const [dataCreditoBypassed, setDataCreditoBypassed] = useState(false);
  const [referenciaFamiliar1Nombre, setReferenciaFamiliar1Nombre] = useState("");
  const [referenciaFamiliar1Parentesco, setReferenciaFamiliar1Parentesco] =
    useState("");
  const [referenciaFamiliar1Telefono, setReferenciaFamiliar1Telefono] =
    useState("");
  const [referenciaFamiliar2Nombre, setReferenciaFamiliar2Nombre] = useState("");
  const [referenciaFamiliar2Parentesco, setReferenciaFamiliar2Parentesco] =
    useState("");
  const [referenciaFamiliar2Telefono, setReferenciaFamiliar2Telefono] =
    useState("");
  const [clientValidationAttempted, setClientValidationAttempted] = useState(false);
  const [customerFormRevision, setCustomerFormRevision] = useState(0);
  const [customerExitIntent, setCustomerExitIntent] = useState<"cancel" | "clear" | null>(null);
  const [customerExitBusy, setCustomerExitBusy] = useState(false);
  const [clientTouchedFields, setClientTouchedFields] = useState<
    Partial<Record<CreditClientField, boolean>>
  >({});
  const [equipoMarca, setEquipoMarca] = useState("");
  const [equipoModelo, setEquipoModelo] = useState("");
  const [restoredEquipmentCatalogId, setRestoredEquipmentCatalogId] = useState<
    number | null
  >(null);
  const [equipmentCatalog, setEquipmentCatalog] = useState<EquipmentCatalogItem[]>([]);
  const [loadedCreditSettings, setCreditSettings] = useState<CreditSettings>({
    tasaInteresEa: DEFAULT_LEGAL_CONSUMER_RATE_EA,
    fianzaPorcentaje: DEFAULT_FIANCO_SURETY_PERCENTAGE,
    fianzaCuotaPorcentaje: DEFAULT_INSTALLMENT_SURETY_PERCENTAGE,
    seguroCuotaPorcentaje: DEFAULT_INSTALLMENT_INSURANCE_PERCENTAGE,
    cuotaInicialPorcentaje: DEFAULT_INITIAL_PAYMENT_PERCENTAGE,
    iphoneCuotaInicialPorcentaje: IPHONE_INITIAL_PAYMENT_PERCENTAGE,
    plazoCuotas: DEFAULT_CREDIT_INSTALLMENTS,
    plazoMaximoCuotas: DEFAULT_MAX_CREDIT_INSTALLMENTS,
    iphonePlazoCuotas: IPHONE_DEFAULT_CREDIT_INSTALLMENTS,
    iphonePlazoMaximoCuotas: IPHONE_MAX_CREDIT_INSTALLMENTS,
    iphoneTopeFinanciado: IPHONE_MAX_FINANCED_AMOUNT,
    iphoneTopeCuota: IPHONE_MAX_INSTALLMENT_VALUE,
    frecuenciaPago: DEFAULT_PAYMENT_FREQUENCY,
    updatedAt: null,
  });
  const [loadedGlobalCreditSettings, setGlobalCreditSettings] =
    useState<CreditSettings>({
      tasaInteresEa: DEFAULT_LEGAL_CONSUMER_RATE_EA,
      fianzaPorcentaje: DEFAULT_FIANCO_SURETY_PERCENTAGE,
      fianzaCuotaPorcentaje: DEFAULT_INSTALLMENT_SURETY_PERCENTAGE,
      seguroCuotaPorcentaje: DEFAULT_INSTALLMENT_INSURANCE_PERCENTAGE,
      cuotaInicialPorcentaje: DEFAULT_INITIAL_PAYMENT_PERCENTAGE,
      iphoneCuotaInicialPorcentaje: IPHONE_INITIAL_PAYMENT_PERCENTAGE,
      plazoCuotas: DEFAULT_CREDIT_INSTALLMENTS,
      plazoMaximoCuotas: DEFAULT_MAX_CREDIT_INSTALLMENTS,
      iphonePlazoCuotas: IPHONE_DEFAULT_CREDIT_INSTALLMENTS,
      iphonePlazoMaximoCuotas: IPHONE_MAX_CREDIT_INSTALLMENTS,
      iphoneTopeFinanciado: IPHONE_MAX_FINANCED_AMOUNT,
      iphoneTopeCuota: IPHONE_MAX_INSTALLMENT_VALUE,
      frecuenciaPago: DEFAULT_PAYMENT_FREQUENCY,
      updatedAt: null,
    });
  const simulatorGeneralSettings = simulatorMode &&
    dataCreditoSimulationStatus === "ready" &&
    dataCreditoSimulation?.platform === dataCreditoPlatform &&
    dataCreditoSimulation.kind === "GENERAL_CREDIT_SETTINGS"
      ? dataCreditoSimulation
      : null;
  const creditSettings = simulatorGeneralSettings?.settings ?? loadedCreditSettings;
  const globalCreditSettings = simulatorGeneralSettings?.globalSettings ?? loadedGlobalCreditSettings;
  const [creditSettingsDocument, setCreditSettingsDocument] = useState("");
  const [dataCreditoManualCreditLimit, setDataCreditoManualCreditLimit] =
    useState<LoadedManualCreditLimit | null>(null);
  const [imei, setImei] = useState("");
  const [valorEquipoTotal, setValorEquipoTotal] = useState("");
  const [cuotaInicial, setCuotaInicial] = useState("");
  const [stepTwoClearConfirmOpen, setStepTwoClearConfirmOpen] = useState(false);
  const [imeiConfirmationTargetStep, setImeiConfirmationTargetStep] = useState<number | null>(null);
  const [imeiConfirmationBusy, setImeiConfirmationBusy] = useState(false);
  const imeiConfirmationInFlightRef = useRef(false);
  const imeiConfirmationOpeningRef = useRef(false);
  const [equipmentImeiConfirmation, setEquipmentImeiConfirmation] = useState<{ draftId: number; imei: string } | null>(null);
  const equipmentImeiConfirmationRef = useRef<{ draftId: number; imei: string } | null>(null);
  const currentEquipmentDraftIdRef = useRef<number | null>(null);
  const currentEquipmentImeiRef = useRef("");
  const currentDraftDocumentRef = useRef("");
  const [stepTwoContinuing, setStepTwoContinuing] = useState(false);
  const [simulatorInitialPaymentPercentage, setSimulatorInitialPaymentPercentage] =
    useState<SimulatorInitialPaymentPercentage>(DEFAULT_SIMULATOR_INITIAL_PAYMENT_PERCENTAGE);
  const [simulatorPlanResetGeneration, setSimulatorPlanResetGeneration] = useState(0);
  const [plazoMeses, setPlazoMeses] = useState(String(DEFAULT_CREDIT_INSTALLMENTS));
  const [tasaInteresEa, setTasaInteresEa] = useState(
    String(DEFAULT_LEGAL_CONSUMER_RATE_EA)
  );
  const [fianzaPorcentaje, setFianzaPorcentaje] = useState(
    String(DEFAULT_FIANCO_SURETY_PERCENTAGE)
  );
  const [fechaPrimerPago, setFechaPrimerPago] = useState(
    getDefaultFirstPaymentDate(new Date(), DEFAULT_PAYMENT_FREQUENCY)
  );
  const [contratoAceptado, setContratoAceptado] = useState(false);
  const [contratoFotoDataUrl, setContratoFotoDataUrl] = useState("");
  const [contratoCedulaFrenteDataUrl, setContratoCedulaFrenteDataUrl] = useState("");
  const [contratoCedulaRespaldoDataUrl, setContratoCedulaRespaldoDataUrl] =
    useState("");
  const [iphoneSelfieCedulaDataUrl, setIphoneSelfieCedulaDataUrl] = useState("");
  const [iphoneSelfieCedulaAudit, setIphoneSelfieCedulaAudit] =
    useState<EvidenceAudit | null>(null);
  const [contratoFotoAudit, setContratoFotoAudit] = useState<EvidenceAudit | null>(null);
  const [contratoCedulaFrenteAudit, setContratoCedulaFrenteAudit] =
    useState<EvidenceAudit | null>(null);
  const [contratoCedulaRespaldoAudit, setContratoCedulaRespaldoAudit] =
    useState<EvidenceAudit | null>(null);
  const [fotoEntregaDataUrl, setFotoEntregaDataUrl] = useState("");
  const [fotoRemisionDataUrl, setFotoRemisionDataUrl] = useState("");
  const [fotoEntregaAudit, setFotoEntregaAudit] =
    useState<EvidenceAudit | null>(null);
  const [fotoRemisionAudit, setFotoRemisionAudit] =
    useState<EvidenceAudit | null>(null);
  const [contratoVideoAprobacionDataUrl, setContratoVideoAprobacionDataUrl] =
    useState("");
  const [contratoVideoAprobacionAudit, setContratoVideoAprobacionAudit] =
    useState<EvidenceAudit | null>(null);
  const [contratoFirmaDataUrl, setContratoFirmaDataUrl] = useState("");
  const [signaturePadKey, setSignaturePadKey] = useState(0);
  const [otpCodeGenerated, setOtpCodeGenerated] = useState("");
  const [otpCodeTyped, setOtpCodeTyped] = useState("");
  const [otpVerifiedAt, setOtpVerifiedAt] = useState("");
  const [sendingOtp, setSendingOtp] = useState(false);
  const [pagareAceptado, setPagareAceptado] = useState(false);
  const [cartaAceptada, setCartaAceptada] = useState(false);
  const [autorizacionDatosAceptada, setAutorizacionDatosAceptada] =
    useState(false);
  const [holderAuthorizationDraft, setHolderAuthorizationDraft] = useState<{
    draftId: number | null;
    holderKey: string;
    choices: CreditAuthorizationChoices;
  } | null>(null);
  const authorizationHolderKey = creditAuthorizationHolderKey(clienteTipoDocumento, clienteDocumento, clienteTelefono);
  const autorizacionesTitular = holderAuthorizationDraft && holderAuthorizationDraft.draftId === draftId &&
    holderAuthorizationDraft.holderKey === authorizationHolderKey
    ? holderAuthorizationDraft.choices
    : null;
  const holderAuthorizationsReady = hasRequiredCreditAuthorizations(autorizacionesTitular);
  const holderDataAccepted = holderAuthorizationDraft ? Boolean(autorizacionesTitular?.tratamientoDatos) : autorizacionDatosAceptada;
  const updateHolderAuthorizations = (choices: CreditAuthorizationChoices) => {
    setHolderAuthorizationDraft({ draftId, holderKey: authorizationHolderKey, choices });
    setAutorizacionDatosAceptada(choices.tratamientoDatos);
  };
  const [cameraSlot, setCameraSlot] = useState<CaptureSlot | null>(null);
  const [mobileCaptureSession, setMobileCaptureSession] =
    useState<MobileCaptureSession | null>(null);
  const [mobileCaptureQrDataUrl, setMobileCaptureQrDataUrl] = useState("");
  const [creatingMobileCapture, setCreatingMobileCapture] = useState(false);
  const [observacionAdmin, setObservacionAdmin] = useState("");
  const [nextDueDate, setNextDueDate] = useState("");
  const [planInstallments, setPlanInstallments] = useState("");
  const [planFrequency, setPlanFrequency] = useState(DEFAULT_PAYMENT_FREQUENCY);
  const [planFirstPaymentDate, setPlanFirstPaymentDate] = useState("");
  const [planAdjustmentReason, setPlanAdjustmentReason] = useState("");
  const planAdjustmentReasonControl = canSeeInternalPricing ? (
    <label className="mt-3 grid gap-2 text-sm font-semibold text-[var(--fp-muted)]">
      Motivo del ajuste (mínimo 10 caracteres)
      <textarea
        value={planAdjustmentReason}
        onChange={(event) => setPlanAdjustmentReason(event.target.value)}
        minLength={10}
        maxLength={1000}
        rows={3}
        placeholder="Describe la corrección que necesita este crédito"
        className="fp-ui-input min-h-20 resize-y py-3"
      />
    </label>
  ) : null;
  const [updatingPlan, setUpdatingPlan] = useState(false);
  const [manualPushPreset, setManualPushPreset] =
    useState<ManualPushPreset>("internet");
  const [manualPushTitle, setManualPushTitle] = useState("FINSER PAY");
  const [manualPushBody, setManualPushBody] = useState("");
  const [sendingManualPush, setSendingManualPush] = useState(false);
  const [firmaSeguroSubmitting, setFirmaSeguroSubmitting] = useState(false);
  const [firmaSeguroIdentityReviewDraftId, setFirmaSeguroIdentityReviewDraftId] = useState<number | null>(null);
  const [firmaSeguroRefreshing, setFirmaSeguroRefreshing] = useState(false);
  const [firmaSeguroImeiCorrecting, setFirmaSeguroImeiCorrecting] =
    useState(false);
  const [firmaSeguroImeiCorrectionValue, setFirmaSeguroImeiCorrectionValue] =
    useState("");
  const [firmaSeguroImeiCorrectionReason, setFirmaSeguroImeiCorrectionReason] =
    useState("");
  const [firmaSeguroDraftCorrectionPending, setFirmaSeguroDraftCorrectionPending] =
    useState(false);
  const [firmaSeguroSignedCorrectionFrequency, setFirmaSeguroSignedCorrectionFrequency] =
    useState<string | null>(null);
  const [signedTermsCorrectionBusy, setSignedTermsCorrectionBusy] =
    useState(false);
  const [signedTermsCorrectionSale, setSignedTermsCorrectionSale] =
    useState("");
  const [signedTermsCorrectionInitial, setSignedTermsCorrectionInitial] =
    useState("");
  const [signedTermsCorrectionInstallments, setSignedTermsCorrectionInstallments] =
    useState("");
  const [signedTermsCorrectionReason, setSignedTermsCorrectionReason] =
    useState("");
  const [firmaSeguroFinancialCorrectionPending, setFirmaSeguroFinancialCorrectionPending] =
    useState(false);
  const [firmaSeguroIdentityCorrectionPending, setFirmaSeguroIdentityCorrectionPending] =
    useState(false);
  const auditedIdentityCorrectionRef = useRef(false);
  const [firmaSeguroDraftProcess, setFirmaSeguroDraftProcess] =
    useState<FirmaSeguroProcess | null>(null);
  const [firmaSeguroDispatchSnapshot, setFirmaSeguroDispatchSnapshot] =
    useState<{ draftId: number; dispatch: DraftSignatureDispatchSummary | null } | null>(null);
  const pendingFirmaSeguroDispatch = firmaSeguroDispatchSnapshot?.draftId === draftId
    ? firmaSeguroDispatchSnapshot.dispatch : null;
  // A null process is not evidence of an unsigned draft until its GET succeeds.
  const [firmaSeguroPendingDraftId, setFirmaSeguroPendingDraftId] =
    useState<number | null>(initialDraftId);
  const [paymentValue, setPaymentValue] = useState("");
  const [receivedPaymentValue, setReceivedPaymentValue] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("EFECTIVO");
  const [paymentOperation,setPaymentOperation]=useState<"installments"|"principal"|"payoff">("installments");
  const [showAllPaymentInstallments,setShowAllPaymentInstallments]=useState(false);
  useEffect(()=>{setPaymentOperation("installments");setShowAllPaymentInstallments(false);},[selectedId]);
  const [paymentObservation, setPaymentObservation] = useState("");
  const [paymentRegisterMode, setPaymentRegisterMode] =
    useState<PaymentRegisterMode>("INSTALLMENTS");
  const [selectedInstallmentNumbers, setSelectedInstallmentNumbers] = useState<string[]>([]);
  const [payments, setPayments] = useState<CreditPaymentItem[]>([]);
  const [paymentSummary, setPaymentSummary] = useState<CreditPaymentsResponse["credito"] | null>(null);
  const [principalPaymentBusy, setPrincipalPaymentBusy] = useState(false);
  const [deliveryValidation, setDeliveryValidation] =
    useState<DeliveryValidationState | null>(null);
  const [androidEnrollment, setAndroidEnrollment] =
    useState<AndroidEnrollmentState>(EMPTY_ANDROID_ENROLLMENT_STATE);
  const [iphoneEnrollmentVerified, setIphoneEnrollmentVerified] =
    useState(false);
  const [iphoneEnrollmentConfirmedAt, setIphoneEnrollmentConfirmedAt] =
    useState("");
  const [iphoneEnrollmentReview, setIphoneEnrollmentReview] =
    useState<IphoneEnrollmentReviewState | null>(null);
  const [persistedIphoneClosureFingerprint, setPersistedIphoneClosureFingerprint] =
    useState("");
  const [veriffConfig, setVeriffConfig] = useState<VeriffConfigState>({
    configured: false,
    mode: "soft",
  });
  const [veriffConfigLoaded, setVeriffConfigLoaded] = useState(false);
  const [veriffConfigLoadFailed, setVeriffConfigLoadFailed] = useState(false);
  const [veriffValidation, setVeriffValidation] =
    useState<VeriffValidationState | null>(null);
  const [veriffRetryPolicy, setVeriffRetryPolicy] =
    useState<VeriffRetryPolicyState>(EMPTY_VERIFF_RETRY_POLICY);
  const [identityValidationModalOpen, setIdentityValidationModalOpen] =
    useState(false);
  const [identityValidationQrVisible, setIdentityValidationQrVisible] = useState(false);
  const [identityValidationHandoffRequired, setIdentityValidationHandoffRequired] = useState(false);
  const identityValidationEntryRef = useRef<string | null>(null);
  const signatureManagementRef = useRef<HTMLElement | null>(null);
  const [veriffRegenerationConfirmOpen, setVeriffRegenerationConfirmOpen] =
    useState(false);
  const [veriffRegenerationValidationId, setVeriffRegenerationValidationId] =
    useState<number | null>(null);
  const [identityClientDetailsOpen, setIdentityClientDetailsOpen] =
    useState(false);
  const [veriffQrDataUrl, setVeriffQrDataUrl] = useState("");
  const [veriffInlineMessage, setVeriffInlineMessage] = useState("");
  const [veriffPreparationError, setVeriffPreparationError] = useState<string | null>(null);
  const [veriffRestoreFailure, setVeriffRestoreFailure] = useState<{
    validationId: number;
    draftId: number;
    documentNumber: string;
    targetStep: number;
  } | null>(null);
  const [veriffSubmitting, setVeriffSubmitting] = useState(false);
  const [veriffRefreshing, setVeriffRefreshing] = useState(false);
  const [veriffMediaItems, setVeriffMediaItems] = useState<VeriffMediaState[]>([]);
  const [veriffMediaLoading, setVeriffMediaLoading] = useState(false);
  const veriffMediaRequestedKeyRef = useRef("");
  const [veriffMediaError, setVeriffMediaError] = useState("");
  const [enrollingDelivery, setEnrollingDelivery] = useState(false);
  const [validatingDelivery, setValidatingDelivery] = useState(false);
  const mobileCaptureAppliedRef = useRef<string>("");
  const applyingVeriffIdentityRef = useRef(false);
  const veriffClientFormUnlockedRef = useRef(false);
  const veriffAutoSessionRef = useRef(false);
  const veriffRequestInFlightRef = useRef(false);
  const firmaSeguroRequestInFlightRef = useRef(false);
  const firmaSeguroCorrectionReviewKeyRef = useRef<string | null>(null);
  const veriffRefreshGenerationRef = useRef(0);
  const firmaSeguroRefreshGenerationRef = useRef(0);
  const firmaSeguroRefreshFlightRef = useRef<AbortController | null>(null);
  const firmaSeguroRefreshBindingRef = useRef({ draftId, processUuid: firmaSeguroDraftProcess?.processUuid });
  firmaSeguroRefreshBindingRef.current = { draftId, processUuid: firmaSeguroDraftProcess?.processUuid };
  useEffect(() => {
    setFirmaSeguroRefreshing(false);
    return () => {
      firmaSeguroRefreshGenerationRef.current += 1;
      firmaSeguroRefreshFlightRef.current?.abort();
      firmaSeguroRefreshFlightRef.current = null;
    };
  }, [draftId, firmaSeguroDraftProcess?.processUuid]);
  const signedTermsCorrectionRequestRef = useRef<{
    fingerprint: string;
    idempotencyKey: string;
  } | null>(null);
  const veriffRefreshFlightRef = useRef<{
    generation: number;
    validationId: number;
    promise: Promise<VeriffValidationState | null>;
  } | null>(null);
  const [cedulaValidation, setCedulaValidation] = useState<CedulaValidationState>({
    status: "idle",
    summary:
      "Carga frente y respaldo de la cedula y valida que coincidan con los datos ingresados.",
    checkedAt: null,
    checks: [],
  });
  const draftSaveTimerRef = useRef<number | null>(null);
  const draftSaveGenerationRef = useRef(0);
  const draftExplicitSaveGenerationRef = useRef(0);
  const draftSaveAbortControllerRef = useRef<AbortController | null>(null);
  const stepTwoContinueInFlightRef = useRef(false);
  const activeSolicitudRedirectingRef = useRef(false);
  const pendingDraftFinancialTermsRef = useRef<{
    documento: string;
    plazoMeses: string;
    fechaPrimerPago: string;
    frecuenciaPago: string;
    fianzaPorcentaje: string;
    policyControlled?: boolean;
    restoringDraft?: boolean;
  } | null>(null);
  const restoredDraftSnapshotRef = useRef<{
    draftId: number;
    auco: AucoSummary | null;
    assessmentId: string | null;
    veriffValidationId: number | null;
    wizardStep: number;
    plazoMeses: string;
    fechaPrimerPago: string;
    frecuenciaPago: string;
    fianzaPorcentaje: string;
  } | null>(null);
  const creditSettingsRequestGenerationRef = useRef(0);
  const applyingDraftRef = useRef(false);
  const cancelPendingDraftAutosave = useCallback((invalidateExplicitSaves = false) => {
    if (draftSaveTimerRef.current) {
      window.clearTimeout(draftSaveTimerRef.current);
      draftSaveTimerRef.current = null;
    }

    draftSaveGenerationRef.current += 1;
    if (invalidateExplicitSaves) draftExplicitSaveGenerationRef.current += 1;
    draftSaveAbortControllerRef.current?.abort();
    draftSaveAbortControllerRef.current = null;
  }, []);
  useEffect(() => () => cancelPendingDraftAutosave(true), [cancelPendingDraftAutosave]);
  const deliveryEvidenceDeviceIdentityRef = useRef(
    deliveryEvidenceDeviceIdentity({
      platform: currentDevicePlatform,
      brand: equipoMarca,
      model: equipoModelo,
      imei,
    })
  );
  const androidAutoEnrollmentKeyRef = useRef("");
  const iphoneEnrollmentReviewIdRef = useRef("");
  const identityEvidenceClientIdentityRef = useRef(
    identityEvidenceClientIdentity({
      document: clienteDocumento,
      firstName: clientePrimerNombre,
      lastName: clientePrimerApellido,
      secondSurname: clienteSegundoApellido,
      birthDate: clienteFechaNacimiento,
      issueDate: clienteFechaExpedicion,
    })
  );
  const veriffExpectedDraftId = createClientMode ? draftId : undefined;
  const dataCreditoFinancialTermsRecovery =
    dataCreditoResumeErrorCode === CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE;
  const dataCreditoFlowReady =
    !dataCreditoCreditCreationMode ||
    (!dataCreditoFinancialTermsRecovery && (dataCreditoBypassed || Boolean(dataCreditoApproval)));
  const dataCreditoGatePending =
    dataCreditoCreditCreationMode && !dataCreditoFlowReady;
  const showDataCreditoGate =
    dataCreditoGatePending &&
    (draftResumeHydrating ||
      dataCreditoFinancialTermsRecovery ||
      !canAdminMoveFreelyInFactory ||
      wizardStep === 1);
  const dataCreditoDraftLoading =
    dataCreditoGatePending && Boolean(initialDraftId) && draftStatus === "loading";
  const dataCreditoDraftLoadFailed =
    dataCreditoGatePending && Boolean(initialDraftId) && draftResumeLoadFailed;

  const selectedCredit = useMemo(
    () => credits.find((item) => item.id === selectedId) || null,
    [credits, selectedId]
  );
  const dossierClientField = (field: CreditClientRedactedField, formattedValue: string) =>
    creditClientFieldDisplay(selectedCredit, field, formattedValue);
  const selectedCreditCommercialInstallment = Number(
    selectedCredit?.valorCuotaComercial ?? selectedCredit?.valorCuota ?? 0
  );
  useEffect(() => {
    const document = String(selectedCredit?.clienteDocumento || "").trim();
    if (!clientLookupMode || !document) return;
    let cancelled = false;
    const params = new URLSearchParams({ search: document, take: "50" });
    void requestJson<CreditListResponse>("/api/creditos?" + params.toString()).then(result => {
      if (cancelled) return;
      if (!result.ok) { setNotice({ tone: "red", text: result.data?.error || "No se pudieron consultar los otros créditos del cliente." }); return; }
      const items = result.data.items.filter(item => creditReportDocument(item.clienteDocumento) === creditReportDocument(document));
      setCredits(previous => [...new Map([...items, ...previous].map(item => [item.id, item])).values()]);
    }).catch(error => { if (!cancelled) setNotice({ tone: "red", text: error instanceof Error ? error.message : "No se pudieron cargar los créditos del cliente." }); });
    return () => { cancelled = true; };
  }, [clientLookupMode, selectedCredit?.clienteDocumento, activeSearch]);
  const sameClientCredits = useMemo(() => {
    if (!selectedCredit) {
      return [];
    }

    const selectedDocument = String(selectedCredit.clienteDocumento || "")
      .trim()
      .toUpperCase();
    const selectedPhone = String(selectedCredit.clienteTelefono || "").trim();
    const selectedName = String(selectedCredit.clienteNombre || "")
      .trim()
      .toUpperCase();

    return [...credits]
      .filter((item) => {
        const itemDocument = String(item.clienteDocumento || "")
          .trim()
          .toUpperCase();
        const itemPhone = String(item.clienteTelefono || "").trim();
        const itemName = String(item.clienteNombre || "")
          .trim()
          .toUpperCase();

        if (selectedDocument && itemDocument) {
          return selectedDocument === itemDocument;
        }

        if (selectedPhone && itemPhone) {
          return selectedPhone === itemPhone;
        }

        return selectedName && itemName === selectedName;
      })
      .sort(
        (left, right) =>
          new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
      );
  }, [credits, selectedCredit]);
  const selectedClientSearchValue = selectedCredit
    ? selectedCredit.clienteDocumento ||
      selectedCredit.clienteTelefono ||
      selectedCredit.folio
    : "";
  const clientInitialTotal = sameClientCredits.reduce(
    (total, item) => total + item.cuotaInicial,
    0
  );
  const clientPaymentsTotal = sameClientCredits.reduce(
    (total, item) => total + item.totalAbonado,
    0
  );
  const clientPrimaryStatus = selectedCredit?.estado === "ANULADO" ? "Anulado" : selectedCredit?.estadoPago === "MORA" ? "En mora" : selectedCredit?.estadoPago === "PAGADO" ? "Pagado" : "Al día";
  const accessProfileLabel = canSeeInternalPricing
    ? "Admin central"
    : canAdmin
      ? "Admin aliado"
      : canSupervisor
        ? "Supervisor de sede"
        : initialSeller
          ? "Vendedor"
          : "Sede";
  const accessScopeLabel = canSeeInternalPricing
    ? "Global: todos los aliados"
    : canAdmin
      ? `Aliado ${initialSession.aliadoAccesoNombre || initialSession.aliadoNombre || initialSession.sedeNombre}`
      : canSupervisor
        ? `Sede ${initialSeller?.sedeNombre || initialSession.sedeNombre}`
        : initialSeller
          ? `Sede ${initialSeller.sedeNombre}`
          : `Sede ${initialSession.sedeNombre}`;
  const selectedCreditDocumentTypeLabel = selectedCredit
    ? dossierOptionLabel(
        DOCUMENT_TYPE_OPTIONS,
        selectedCredit.clienteTipoDocumento
      )
    : "-";
  const selectedCreditDocumentLabel = selectedCredit
    ? `${humanizeConstant(selectedCredit.clienteTipoDocumento || "CC")} ${
        creditReportDocument(selectedCredit.clienteDocumento) || "Sin documento"
      }`
    : "-";
  const selectedCreditGenderLabel = selectedCredit
    ? dossierOptionLabel(GENDER_OPTIONS, selectedCredit.clienteGenero)
    : "No registrado";
  const selectedCreditMaritalStatusLabel = selectedCredit
    ? dossierOptionLabel(
        MARITAL_STATUS_OPTIONS,
        selectedCredit.clienteEstadoCivil
      )
    : "No registrado";
  const selectedCreditDepartmentLabel = selectedCredit
    ? dossierText(
        getColombiaDepartmentLabel(selectedCredit.clienteDepartamento)
      )
    : "No registrado";
  const selectedCreditFactoryStepTwo = selectedCredit?.resumenFabrica?.paso2;
  const selectedFactoryUsesContractSnapshot =
    selectedCreditFactoryStepTwo?.origen === "CONTRATO";
  const selectedFactoryPlatform =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.plataformaDispositivo ?? null
      : selectedCredit?.plataformaDispositivo ?? null;
  const selectedFactoryEquipmentBrand =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.equipoMarca ?? null
      : selectedCredit?.equipoMarca ?? null;
  const selectedFactoryEquipmentModel =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.equipoModelo ?? null
      : selectedCredit?.equipoModelo ?? null;
  const selectedFactoryImei =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.imei ?? null
      : selectedCredit?.imei ?? selectedCredit?.deviceUid ?? null;
  const selectedFactoryEquipmentReference =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.equipoReferencia ?? null
      : selectedCredit?.referenciaEquipo ||
        [selectedCredit?.equipoMarca, selectedCredit?.equipoModelo]
          .filter(Boolean)
          .join(" ") ||
        null;
  const selectedFactoryEquipmentValue =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.valorEquipoTotal ?? null
      : selectedCredit?.valorEquipoTotal ?? null;
  const selectedFactoryInitialPayment =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.cuotaInicial ?? null
      : selectedCredit?.cuotaInicial ?? null;
  const selectedFactoryFinancedBalance =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.saldoBaseFinanciado ?? null
      : selectedCredit?.saldoBaseFinanciado ?? null;
  const selectedFactoryTotalObligation =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.montoCredito ?? null
      : selectedCredit?.montoCredito ?? null;
  const selectedFactoryInterestRate =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.tasaInteresEa ?? null
      : selectedCredit?.tasaInteresEa ?? null;
  const selectedFactoryInterestValue =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.valorInteres ?? null
      : selectedCredit?.valorInteres ?? null;
  const selectedFactorySuretyPercentage =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.fianzaPorcentaje ?? null
      : selectedCredit?.fianzaPorcentaje ?? null;
  const selectedFactorySuretyValue =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.valorFianza ?? null
      : selectedCredit?.valorFianza ?? null;
  const selectedFactoryInstallmentCount =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.numeroCuotas ?? null
      : selectedCredit?.plazoMeses ?? null;
  const selectedFactoryPaymentFrequency =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.frecuenciaPago ?? null
      : selectedCredit?.frecuenciaPago ?? null;
  const selectedFactoryInstallmentValue =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.valorCuotaComercial ??
        selectedCreditFactoryStepTwo?.valorCuota ??
        null
      : selectedCreditCommercialInstallment;
  const selectedFactoryFirstPaymentDate =
    selectedFactoryUsesContractSnapshot
      ? selectedCreditFactoryStepTwo?.fechaPrimerPago ?? null
      : selectedCredit?.fechaPrimerPago ?? null;
  const selectedFactoryInsurancePercentage = selectedFactoryUsesContractSnapshot
    ? selectedCreditFactoryStepTwo?.seguroCuotaPorcentaje ?? null
    : null;
  const selectedFactoryInsuranceValue = selectedFactoryUsesContractSnapshot
    ? selectedCreditFactoryStepTwo?.valorSeguro ?? null
    : null;
  const selectedFactoryLegacyCharges = selectedFactoryUsesContractSnapshot
    ? selectedCreditFactoryStepTwo?.cargosIncorporados ?? null
    : null;
  const selectedFactoryInitialPaymentPercentage =
    Number(selectedFactoryEquipmentValue) > 0
      ? (Number(selectedFactoryInitialPayment) /
          Number(selectedFactoryEquipmentValue)) *
        100
      : null;
  const selectedCreditLocationLine = selectedCredit
    ? [
        selectedCredit.clienteDireccion,
        selectedCredit.clienteCiudad,
        getColombiaDepartmentLabel(selectedCredit.clienteDepartamento),
      ]
        .filter(Boolean)
        .join(" | ") || "-"
    : "-";
  const selectedCreditEquipmentLabel = selectedCredit
    ? selectedCredit.referenciaEquipo ||
      [selectedCredit.equipoMarca, selectedCredit.equipoModelo].filter(Boolean).join(" ") ||
      "Equipo sin referencia"
    : "-";
  const selectedCreditImei = selectedCredit
    ? valueOrDash(selectedCredit.imei || selectedCredit.deviceUid)
    : "-";
  const selectedCreditAdvisorLabel = selectedCredit
    ? selectedCredit.vendedor?.nombre || selectedCredit.usuario.nombre
    : "-";
  const selectedCreditPaymentStatusLabel =
    selectedCredit?.estadoPago === "MORA"
      ? "En mora"
      : selectedCredit?.estadoPago === "PAGADO"
        ? "Pagado"
        : "Al dia";
  const selectedCreditDocumentsStatus = selectedCredit?.contratoListo
    ? "Expediente completo"
    : selectedCredit?.contratoAceptadoAt || selectedCredit?.pagareAceptadoAt
      ? "Expediente parcial"
      : "Sin firma completa";
  const selectedCreditEvidenceStatus = selectedCredit
    ? [
        selectedCredit.contratoSelfieLista ? "Selfie lista" : "Selfie pendiente",
        selectedCredit.contratoCedulaLista ? "Cedula lista" : "Cedula pendiente",
        selectedCredit.contratoOtpVerificadoAt ? "OTP verificado" : "OTP pendiente",
      ].join(" | ")
    : "-";
  const selectedCreditLockStatus = selectedCredit?.bloqueoRobo
    ? "Bloqueo por robo activo"
    : selectedCredit?.bloqueoMora
      ? "Bloqueo por mora activo"
      : "Sin bloqueo manual activo";
  const selectedCreditLockCommand: CreditAdminCommand =
    selectedCredit?.bloqueoRobo ? "toggle-stolen-lock" : "toggle-mora-lock";
  const selectedCreditLockButtonLabel = selectedCredit?.bloqueoRobo
    ? "Desbloquear robo"
    : selectedCredit?.bloqueoMora
      ? "Desbloquear mora"
      : "Bloquear mora";
  const selectedCreditPaymentProgress = selectedCredit
    ? `${selectedCredit.cuotasPagadas || 0} pagas / ${
        selectedCredit.cuotasPendientes || 0
      } pendientes / ${selectedCredit.cuotasEnMora || 0} en mora`
    : "-";
  const selectedCreditPaidPercent = selectedCredit
    ? Math.max(0, Number(selectedCredit.porcentajeRecaudado || 0))
    : 0;
  const selectedCreditInstallmentTotal = selectedCredit
    ? Math.max(
        1,
        Number(selectedCredit.plazoMeses || 0),
        Number(selectedCredit.cuotasPagadas || 0) +
          Number(selectedCredit.cuotasPendientes || 0)
      )
    : 1;
  const selectedCreditIsPaidOff = selectedCredit
    ? selectedCredit.saldoPendiente <= 0 || selectedCredit.estadoPago === "PAGADO"
    : false;
  const selectedCreditIsCurrent = selectedCredit
    ? selectedCredit.estadoPago !== "MORA" && (selectedCredit.cuotasEnMora || 0) <= 0
    : false;
  const selectedCreditCanCreateNewCredit = selectedCredit
    ? selectedCreditIsPaidOff ||
      (selectedCreditIsCurrent && selectedCreditPaidPercent >= 50)
    : false;
  const selectedCreditNewCreditTitle = selectedCreditCanCreateNewCredit
    ? "Crear nuevo credito con los datos de este cliente"
    : "Disponible cuando el credito este al dia y tenga al menos el 50% pagado";
  const selectedCreditCreatedLabel = selectedCredit
    ? `Creado ${dateTime(selectedCredit.createdAt)} | Actualizado ${dateTime(
        selectedCredit.updatedAt
      )}`
    : "-";
  const valorTotalEquipoNumero = Math.max(0, Number(valorEquipoTotal || 0));
  const activeEquipmentCatalog = useMemo(
    () => equipmentCatalog.filter((item) => item.activo),
    [equipmentCatalog]
  );
  const platformEquipmentCatalog = useMemo(
    () =>
      activeEquipmentCatalog.filter((item) =>
        isEquipmentCatalogItemAllowedForPlatform(item, currentDevicePlatform)
      ),
    [activeEquipmentCatalog, currentDevicePlatform]
  );
  const equipmentBrandOptions = useMemo(() => {
    const brands = new Map<string, string>();

    for (const item of platformEquipmentCatalog) {
      const key = equipmentCatalogKey(item.marca);
      if (key && !brands.has(key)) {
        brands.set(key, item.marca);
      }
    }

    return Array.from(brands.values());
  }, [platformEquipmentCatalog]);
  const equipmentModelOptions = useMemo(() => {
    const selectedBrandKey = equipmentCatalogKey(equipoMarca);

    return platformEquipmentCatalog.filter((item) => {
      if (!selectedBrandKey) {
        return false;
      }

      return equipmentCatalogKey(item.marca) === selectedBrandKey;
    });
  }, [platformEquipmentCatalog, equipoMarca]);
  const selectedEquipmentCatalogItem = useMemo(() => {
    const restoredItem = restoredEquipmentCatalogId
      ? equipmentCatalog.find((item) => item.id === restoredEquipmentCatalogId) || null
      : null;

    if (
      restoredItem &&
      isEquipmentCatalogItemAllowedForPlatform(restoredItem, currentDevicePlatform)
    ) {
      return restoredItem;
    }

    const selectedBrandKey = equipmentCatalogKey(equipoMarca);
    const selectedModelKey = equipmentCatalogKey(equipoModelo);

    if (!selectedBrandKey || !selectedModelKey) {
      return null;
    }

    return (
      platformEquipmentCatalog.find(
        (item) =>
          equipmentCatalogKey(item.marca) === selectedBrandKey &&
          equipmentCatalogKey(item.modelo) === selectedModelKey
      ) || null
    );
  }, [
    currentDevicePlatform,
    equipmentCatalog,
    equipoMarca,
    equipoModelo,
    platformEquipmentCatalog,
    restoredEquipmentCatalogId,
  ]);
  const effectiveEquipmentCatalogId =
    restoredEquipmentCatalogId || selectedEquipmentCatalogItem?.id || null;
  const precioBaseVentaCatalogo = selectedEquipmentCatalogItem?.precioBaseVenta || 0;
  const activeDataCreditoOffer =
    dataCreditoCreditCreationMode && dataCreditoApproval
      ? dataCreditoApproval.offer
      : null;
  const activeDataCreditoPlatform =
    dataCreditoCreditCreationMode && dataCreditoApproval
      ? dataCreditoApproval.platform
      : null;
  const simulationPolicyReady =
    !simulatorMode || Boolean(simulatorGeneralSettings);
  const dataCreditoPolicyMaxFinancedAmount =
    activeDataCreditoOffer
      ? normalizeMoneyLimit(activeDataCreditoOffer.maxFinancedAmount, 0)
      : 0;
  const normalizedCurrentClientDocument = clienteDocumento.replace(/\D/g, "");
  const activeDataCreditoManualCreditLimit =
    !simulatorMode &&
    dataCreditoCreditCreationMode &&
    !dataCreditoInternalException &&
    activeDataCreditoOffer &&
    dataCreditoManualCreditLimit?.documentNumber ===
      normalizedCurrentClientDocument &&
    dataCreditoManualCreditLimit.maxFinancedAmount > 0
      ? dataCreditoManualCreditLimit
      : null;
  const dataCreditoMaxFinancedAmount = activeDataCreditoOffer
    ? activeDataCreditoManualCreditLimit?.maxFinancedAmount ||
      dataCreditoPolicyMaxFinancedAmount
    : 0;
  const dataCreditoInstallmentCount =
    activeDataCreditoOffer
      ? normalizeCreditInstallments(
          activeDataCreditoOffer.installmentCount,
          DEFAULT_CREDIT_INSTALLMENTS,
          MAX_CREDIT_INSTALLMENTS
        )
      : 0;
  const excedentePrecioBase =
    precioBaseVentaCatalogo > 0
      ? Math.max(0, valorTotalEquipoNumero - precioBaseVentaCatalogo)
      : Math.max(0, valorTotalEquipoNumero - MAX_DEVICE_FINANCING_BASE);
  const iphoneMaxFinancedAmount = normalizeMoneyLimit(
    creditSettings.iphoneTopeFinanciado,
    IPHONE_MAX_FINANCED_AMOUNT
  );
  const dataCreditoEffectiveMaxFinancedAmount =
    simulatorMode && iphoneFactory ? iphoneMaxFinancedAmount : dataCreditoMaxFinancedAmount;
  const iphoneMaxInstallmentValue = normalizeMoneyLimit(
    activeDataCreditoPlatform === "IPHONE" &&
      activeDataCreditoOffer?.maxInstallmentAmount
      ? activeDataCreditoOffer.maxInstallmentAmount
      : creditSettings.iphoneTopeCuota,
    IPHONE_MAX_INSTALLMENT_VALUE
  );
  const policySummaryMaxInstallmentValue =
    simulatorMode && iphoneFactory
      ? iphoneMaxInstallmentValue
      : normalizeMoneyLimit(
          activeDataCreditoOffer?.maxInstallmentAmount,
          0
        );
  const configuredInitialPaymentPercentage = iphoneFactory
    ? creditSettings.iphoneCuotaInicialPorcentaje ??
      IPHONE_INITIAL_PAYMENT_PERCENTAGE
    : creditSettings.cuotaInicialPorcentaje ??
      DEFAULT_INITIAL_PAYMENT_PERCENTAGE;
  const initialPaymentPercentage = simulatorMode
    ? simulatorInitialPaymentPercentage
    : activeDataCreditoOffer
      ? activeDataCreditoOffer.initialPaymentPercentage
      : configuredInitialPaymentPercentage;
  const initialPaymentBreakdown = resolveRequiredInitialPaymentByPlatform({
    valorTotalEquipo: valorTotalEquipoNumero,
    precioBaseVenta:
      precioBaseVentaCatalogo > 0 ? precioBaseVentaCatalogo : undefined,
    initialPaymentPercentage,
    platform: activeDataCreditoPlatform || currentDevicePlatform,
    iphoneMaxFinancedAmount: simulatorMode && activeDataCreditoOffer
      ? dataCreditoMaxFinancedAmount
      : iphoneMaxFinancedAmount,
    maxFinancedAmount:
      activeDataCreditoOffer
        ? dataCreditoMaxFinancedAmount
        : undefined,
  });
  const cuotaInicialMinimaNumero = initialPaymentBreakdown.requiredInitialPayment;
  const dataCreditoFinancingExcess =
    activeDataCreditoOffer
      ? initialPaymentBreakdown.dataCreditoInitialPaymentAdjustment
      : 0;
  const percentageInitialPayment =
    Math.round(
      ((valorTotalEquipoNumero * initialPaymentPercentage) / 100) * 100
    ) / 100;
  const platformInitialPaymentAdjustment = Math.max(
    0,
    initialPaymentBreakdown.platformInitialPayment - percentageInitialPayment
  );
  // La remisión procede del sello que el servidor verificó para este borrador.
  const aucoIphonePlanLocked = dataCreditoCreditCreationMode && iphoneFactory && aucoStarted;
  const signedIphoneRemission =
    aucoIphonePlanLocked && aucoSigned && auco?.financialTermsChecksum && auco.remission &&
    auco.remission.valorVenta === valorTotalEquipoNumero &&
    Number.isFinite(auco.remission.valorInicial) && auco.remission.valorInicial >= 0 &&
    auco.remission.valorInicial < valorTotalEquipoNumero &&
    Number.isFinite(auco.remission.valorCuota) && auco.remission.valorCuota > 0 &&
    parseCreditInstallmentSelection(auco.remission.numeroCuotas, MAX_CREDIT_INSTALLMENTS) &&
    auco.remission.fechaPrimerPago && auco.remission.frecuenciaPago
      ? auco.remission
      : null;
  const cuotaInicialNumero = signedIphoneRemission?.valorInicial ?? Math.max(0, Number(cuotaInicial || 0));
  const cuotaInicialValida =
    valorTotalEquipoNumero > 0 &&
    (Boolean(signedIphoneRemission) || cuotaInicialNumero >= cuotaInicialMinimaNumero) &&
    cuotaInicialNumero <= valorTotalEquipoNumero;
  const plazoMaximoCuotas = normalizeCreditInstallmentLimit(
    dataCreditoInstallmentCount ||
      (iphoneFactory
        ? creditSettings.iphonePlazoMaximoCuotas
        : creditSettings.plazoMaximoCuotas),
    iphoneFactory
      ? IPHONE_MAX_CREDIT_INSTALLMENTS
      : DEFAULT_MAX_CREDIT_INSTALLMENTS
  );
  // Una oferta recargada no puede reescribir el plazo de un proceso en curso.
  const lockedIphoneInstallments = aucoIphonePlanLocked
    ? parseCreditInstallmentSelection(signedIphoneRemission?.numeroCuotas ?? plazoMeses, MAX_CREDIT_INSTALLMENTS)
    : null;
  const policyInstallmentOptions = useMemo(() => {
    if (aucoIphonePlanLocked) {
      return lockedIphoneInstallments ? [String(lockedIphoneInstallments)] : [];
    }
    return getCreditInstallmentOptions(plazoMaximoCuotas);
  }, [aucoIphonePlanLocked, lockedIphoneInstallments, plazoMaximoCuotas]);
  const plazoMesesNumero = lockedIphoneInstallments ?? normalizeCreditInstallments(
    plazoMeses,
    dataCreditoInstallmentCount ||
      (iphoneFactory
        ? creditSettings.iphonePlazoCuotas
        : creditSettings.plazoCuotas) ||
      DEFAULT_CREDIT_INSTALLMENTS,
    plazoMaximoCuotas
  );
  const firmaSeguroProcessUiState = resolveFirmaSeguroProcessUiState(
    firmaSeguroDraftProcess
  );
  const firmaSeguroRequiresFirstPaymentDateReissue = Boolean(
    firmaSeguroDraftProcess?.requiresFirstPaymentDateReissue
  );
  const firmaSeguroProcessResolutionPending =
    draftResumeHydrating ||
    provider.waiting || Boolean(!auco && draftId && firmaSeguroPendingDraftId === draftId);
  const serverFirstPaymentDate =
    (firmaSeguroRequiresFirstPaymentDateReissue
      ? firmaSeguroDraftProcess?.canonicalFirstPaymentDate
      : firmaSeguroDraftProcess?.firstPaymentDate) || null;

  useEffect(() => {
    if (!serverFirstPaymentDate || firmaSeguroDraftCorrectionPending ||
        firmaSeguroDraftProcess?.frozenCorrectionReissue) return;
    setFechaPrimerPago((current) =>
      current === serverFirstPaymentDate ? current : serverFirstPaymentDate
    );
  }, [serverFirstPaymentDate, firmaSeguroDraftCorrectionPending,
    firmaSeguroDraftProcess?.frozenCorrectionReissue]);

  const iphoneFactorySignaturePending = dataCreditoCreditCreationMode && iphoneFactory && (
    firmaSeguroProcessResolutionPending ||
    (aucoIphonePlanLocked && (!lockedIphoneInstallments || (auco?.signed === true && !signedIphoneRemission)))
  );
  const iphoneFactoryTermsLocked = shouldPreserveIphoneFactoryInstallments({
    platform: currentDevicePlatform,
    isFactoryMode: dataCreditoCreditCreationMode,
    signatureLoading: iphoneFactorySignaturePending,
    signatureState: firmaSeguroProcessUiState,
    aucoStarted,
  });
  const iphoneFactoryRangeActive =
    dataCreditoCreditCreationMode && iphoneFactory && !iphoneFactoryTermsLocked;
  // Una carga de configuración puede haber empezado antes de conocer el proveedor.
  const iphonePlanDefaultsLockedRef = useRef(false);
  useEffect(() => {
    iphonePlanDefaultsLockedRef.current = aucoIphonePlanLocked || iphoneFactorySignaturePending;
  }, [aucoIphonePlanLocked, iphoneFactorySignaturePending]);
  const creditInstallmentOptions = useMemo(() => {
    if (iphoneFactoryTermsLocked) return policyInstallmentOptions;
    if (
      !iphoneFactory ||
      !simulationPolicyReady ||
      (!simulatorMode && !activeDataCreditoOffer) ||
      valorTotalEquipoNumero <= 0 ||
      cuotaInicialNumero >= valorTotalEquipoNumero ||
      !fechaPrimerPago ||
      iphoneMaxInstallmentValue <= 0
    ) {
      return iphoneFactoryRangeActive ? [] : policyInstallmentOptions;
    }

    return policyInstallmentOptions.filter((option) => {
      try {
        const candidateInstallments = normalizeCreditInstallments(
          option,
          dataCreditoInstallmentCount || IPHONE_DEFAULT_CREDIT_INSTALLMENTS,
          plazoMaximoCuotas
        );
        const candidateFinancialSettings =
          resolveCreditPolicyFinancialSettings({
            globalSettings: simulatorMode ? creditSettings : globalCreditSettings,
            policyFinancialSettings: activeDataCreditoOffer?.financialSettings,
            legacyOfferSuretyPercentage:
              activeDataCreditoOffer?.suretyPercentage ?? null,
            numeroCuotas: candidateInstallments,
          });
        const candidatePlan = calculateFrenchAmortization({
          calculoVersion: candidateFinancialSettings.calculoVersion,
          tasaPeriodoDecimales:
            candidateFinancialSettings.tasaPeriodoDecimales,
          redondeoComercial: candidateFinancialSettings.redondeoComercial,
          valorVenta: valorTotalEquipoNumero,
          cuotaInicial: cuotaInicialNumero,
          numeroCuotas: candidateInstallments,
          tasaInteresEa: Math.max(
            0,
            candidateFinancialSettings.tasaInteresEa
          ),
          fianzaCuotaPorcentaje: Math.max(
            0,
            candidateFinancialSettings.fianzaCuotaPorcentaje
          ),
          seguroCuotaPorcentaje: Math.max(
            0,
            candidateFinancialSettings.seguroCuotaPorcentaje
          ),
          frecuenciaPago: candidateFinancialSettings.frecuenciaPago,
          fechaPrimerPago,
        });

        return !validateIphoneInstallmentLimit({
          platform: "IPHONE",
          valorCuota: candidatePlan.cuotaCobro,
          enforceFactoryRange: iphoneFactoryRangeActive,
          iphoneMaxInstallmentValue,
        }).outsideRange;
      } catch {
        return false;
      }
    });
  }, [
    activeDataCreditoOffer,
    simulatorMode,
    creditSettings,
    cuotaInicialNumero,
    dataCreditoInstallmentCount,
    fechaPrimerPago,
    globalCreditSettings,
    iphoneFactory,
    iphoneFactoryTermsLocked,
    iphoneFactoryRangeActive,
    iphoneMaxInstallmentValue,
    plazoMaximoCuotas,
    policyInstallmentOptions,
    simulationPolicyReady,
    valorTotalEquipoNumero,
  ]);
  const resolvedPolicyFinancialSettings =
    resolveCreditPolicyFinancialSettings({
      globalSettings: simulatorMode ? creditSettings : globalCreditSettings,
      policyFinancialSettings: activeDataCreditoOffer?.financialSettings,
      legacyOfferSuretyPercentage:
        activeDataCreditoOffer?.suretyPercentage ?? null,
      numeroCuotas: plazoMesesNumero,
    });
  const tasaInteresEaNumero = Math.max(
    0,
    resolvedPolicyFinancialSettings.tasaInteresEa
  );
  const effectiveFianzaCuotaPorcentaje =
    resolvedPolicyFinancialSettings.fianzaCuotaPorcentaje;
  const frecuenciaPagoCredito =
    signedIphoneRemission
      ? normalizePaymentFrequency(signedIphoneRemission.frecuenciaPago)
      : firmaSeguroDraftCorrectionPending && firmaSeguroSignedCorrectionFrequency
        ? normalizePaymentFrequency(firmaSeguroSignedCorrectionFrequency)
        : resolvedPolicyFinancialSettings.frecuenciaPago;

  useEffect(() => {
    const syncFirstPaymentDate = () => {
      if (
        aucoIphonePlanLocked ||
        iphoneFactorySignaturePending ||
        firmaSeguroDraftCorrectionPending ||
        firmaSeguroDraftProcess?.frozenCorrectionReissue
      ) {
        return;
      }
      const canonicalFirstPaymentDate = getDefaultFirstPaymentDate(
        new Date(),
        frecuenciaPagoCredito
      );
      setFechaPrimerPago((current) =>
        current === canonicalFirstPaymentDate
          ? current
          : canonicalFirstPaymentDate
      );
      setFirmaSeguroDraftProcess((current) => {
        if (!current) return current;

        const requiresFirstPaymentDateReissue =
          Boolean(current.requiresFirstPaymentDateReissue) ||
          current.firstPaymentDate !== canonicalFirstPaymentDate;
        if (
          current.canonicalFirstPaymentDate === canonicalFirstPaymentDate &&
          current.requiresFirstPaymentDateReissue ===
            requiresFirstPaymentDateReissue
        ) {
          return current;
        }

        return {
          ...current,
          canonicalFirstPaymentDate,
          requiresFirstPaymentDateReissue,
        };
      });
    };
    const syncWhenVisible = () => {
      if (document.visibilityState === "visible") {
        syncFirstPaymentDate();
      }
    };

    syncFirstPaymentDate();
    const intervalId = window.setInterval(syncFirstPaymentDate, 60_000);
    window.addEventListener("focus", syncFirstPaymentDate);
    document.addEventListener("visibilitychange", syncWhenVisible);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", syncFirstPaymentDate);
      document.removeEventListener("visibilitychange", syncWhenVisible);
    };
  }, [
    aucoIphonePlanLocked,
    iphoneFactorySignaturePending,
    firmaSeguroDraftCorrectionPending,
    firmaSeguroDraftProcess?.frozenCorrectionReissue,
    frecuenciaPagoCredito,
  ]);

  const saldoBaseFinanciado = calculateFinancedBalance(
    valorTotalEquipoNumero,
    cuotaInicialNumero
  );
  const amortizationPlan = useMemo(() => {
    if (
      !simulationPolicyReady ||
      valorTotalEquipoNumero <= 0 ||
      cuotaInicialNumero < 0 ||
      cuotaInicialNumero >= valorTotalEquipoNumero ||
      !fechaPrimerPago
    ) {
      return null;
    }

    try {
      return calculateFrenchAmortization({
        calculoVersion: resolvedPolicyFinancialSettings.calculoVersion,
        tasaPeriodoDecimales:
          resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
        redondeoComercial:
          resolvedPolicyFinancialSettings.redondeoComercial,
        valorVenta: valorTotalEquipoNumero,
        cuotaInicial: cuotaInicialNumero,
        numeroCuotas: plazoMesesNumero,
        tasaInteresEa: tasaInteresEaNumero,
        fianzaCuotaPorcentaje: Math.max(0, effectiveFianzaCuotaPorcentaje),
        seguroCuotaPorcentaje: Math.max(
          0,
          Number(resolvedPolicyFinancialSettings.seguroCuotaPorcentaje)
        ),
        frecuenciaPago: frecuenciaPagoCredito,
        fechaPrimerPago,
      });
    } catch {
      // Al editar hay importes transitorios que no admiten una cuota válida.
      // Sin plan no se habilita el avance; el motor conserva sus validaciones.
      return null;
    }
  }, [
    simulationPolicyReady,
    valorTotalEquipoNumero,
    cuotaInicialNumero,
    plazoMesesNumero,
    tasaInteresEaNumero,
    effectiveFianzaCuotaPorcentaje,
    frecuenciaPagoCredito,
    fechaPrimerPago,
    resolvedPolicyFinancialSettings.calculoVersion,
    resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
    resolvedPolicyFinancialSettings.redondeoComercial,
    resolvedPolicyFinancialSettings.seguroCuotaPorcentaje,
  ]);
  const financialPlan = {
    saldoBaseFinanciado,
    montoCreditoTotal: amortizationPlan?.montoTotal ?? 0,
    valorCuota: amortizationPlan?.version === "ARES_FRANCES_V2"
      ? amortizationPlan.cuotaCobro
      : amortizationPlan?.cuotaComercial ?? 0,
    tasaInteresEa: amortizationPlan?.tasaInteresEa ?? tasaInteresEaNumero,
    valorInteres: amortizationPlan?.valorInteresTotal ?? 0,
    fianzaPorcentaje: amortizationPlan
      ? amortizationPlan.fianzaCuotaPorcentaje * amortizationPlan.numeroCuotas
      : 0,
  };
  const saldoFinanciado = financialPlan.montoCreditoTotal;
  const valorCuota = signedIphoneRemission?.valorCuota ?? financialPlan.valorCuota;
  const valorCuotaExacta = amortizationPlan?.cuotaTotal ?? valorCuota;
  const comercialEsCuotaPactada = amortizationPlan?.version === "ARES_FRANCES_V2";
  const valorCuotaPactada = signedIphoneRemission?.valorCuota ?? amortizationPlan?.cuotaCobro ?? valorCuotaExacta;
  const cuotaPactadaLabel = comercialEsCuotaPactada ? "Valor de cada cuota" : "Valor exacto por cuota";
  const cuotaInternaLabel = comercialEsCuotaPactada ? "Referencia matemática (no se cobra)" : "Cuota exacta para recaudo";
  const iphoneInstallmentLimit = validateIphoneInstallmentLimit({
    platform: currentDevicePlatform,
    valorCuota: valorCuotaPactada,
    enforceFactoryRange: iphoneFactoryRangeActive,
    iphoneMaxInstallmentValue,
  });
  const iphoneInstallmentLimitExceeded = !signedIphoneRemission && Boolean(amortizationPlan) &&
    iphoneInstallmentLimit.outsideRange;
  const iphoneInstallmentLimitMessage = iphoneInstallmentLimit.message;
  const visibleIphoneInstallmentLimitMessage = canSeeInternalPricing
    ? iphoneInstallmentLimitMessage
    : iphoneFactoryRangeActive
      ? `Elige un plazo cuya cuota esté entre ${currency(iphoneInstallmentLimit.minInstallment)} y ${currency(iphoneInstallmentLimit.maxInstallment)}, sin superar el máximo de cuotas autorizado.`
      : "La cuota supera el limite permitido para iPhone. Aumenta la inicial o ajusta el plazo para continuar.";
  const frecuenciaPagoLabel = getPaymentFrequencyLabel(frecuenciaPagoCredito);
  const creditSettingsScopeLabel = activeDataCreditoManualCreditLimit
    ? "Cupo manual por cédula"
    : activeDataCreditoOffer
    ? "Política DataCrédito"
    : "Política no disponible";
  const referenciaEquipo = [equipoMarca.trim(), equipoModelo.trim()]
    .filter(Boolean)
    .join(" ");
  const displayEquipmentName = equipoModelo.trim().toLocaleLowerCase().startsWith(equipoMarca.trim().toLocaleLowerCase())
    ? equipoModelo.trim() || equipoMarca.trim()
    : referenciaEquipo;
  const imeiDigits = imei.replace(/\D/g, "");
  currentEquipmentImeiRef.current = imeiDigits;
  currentEquipmentDraftIdRef.current = draftId;
  currentDraftDocumentRef.current = JSON.stringify([clienteTipoDocumento, clienteDocumento]);
  const equipmentImeiConfirmed = equipmentImeiConfirmation?.draftId === draftId &&
    equipmentImeiConfirmation.imei === imeiDigits && /^\d{15}$/.test(imeiDigits);
  const updateEquipmentImeiConfirmation = useCallback((binding: { draftId: number; imei: string } | null) => {
    equipmentImeiConfirmationRef.current = binding;
    setEquipmentImeiConfirmation((current) => current?.draftId === binding?.draftId && current?.imei === binding?.imei ? current : binding);
  }, []);
  const synchronizeEquipmentImeiConfirmation = useCallback((draft: Pick<CreditDraftItem, "id" | "imei" | "payload">) => {
    const required = draft.payload?.imeiConfirmationRequired;
    if (typeof required !== "boolean") return;
    const savedImei = draft.imei || (typeof draft.payload.imei === "string" ? draft.payload.imei : "");
    updateEquipmentImeiConfirmation(!required && /^\d{15}$/.test(savedImei) ? { draftId: draft.id, imei: savedImei } : null);
  }, [updateEquipmentImeiConfirmation]);
  const resolvePersistedDraftStep = (requestedStep: number) => {
    const binding = equipmentImeiConfirmationRef.current;
    return binding?.draftId === draftId && binding.imei === imeiDigits && /^\d{15}$/.test(imeiDigits)
      ? requestedStep : Math.min(requestedStep, 2);
  };
  const recoverEquipmentImeiConfirmation = (currentDraftId: number | null) => {
    if (currentDraftId !== currentEquipmentDraftIdRef.current) return;
    cancelPendingDraftAutosave(true);
    updateEquipmentImeiConfirmation(null);
    draftSaveConflictFingerprintRef.current = null;
    setDraftStatus("idle");
    setDraftErrorMessage("");
    setImeiConfirmationTargetStep(null);
    setIdentityValidationModalOpen(false);
    setWizardStep(2);
    setNotice({ text: "Revisa el IMEI en Equipo y plan y pulsa Continuar para confirmarlo.", tone: "amber" });
  };
  useEffect(() => {
    setImeiConfirmationTargetStep(null);
    const binding = equipmentImeiConfirmationRef.current;
    if (binding && (binding.draftId !== draftId || binding.imei !== imeiDigits)) updateEquipmentImeiConfirmation(null);
  }, [imeiDigits, draftId, updateEquipmentImeiConfirmation]);
  const factoryDraftPayload = useMemo(
    () => ({
      wizardStep,
      analystDataRevision,
      analystFinancialRevision,
      analystEvidenceRevision,
      clienteNombre,
      clientePrimerNombre,
      clientePrimerApellido,
      clienteSegundoApellido,
      clienteTipoDocumento,
      clienteDireccion,
      clienteDocumento,
      clienteFechaNacimiento,
      clienteFechaExpedicion,
      clienteTelefono,
      clienteCorreo,
      clienteDepartamento,
      clienteCiudad,
      clienteGenero,
      clienteEstadoCivil,
      clienteEstrato,
      referenciaFamiliar1Nombre,
      referenciaFamiliar1Parentesco,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Nombre,
      referenciaFamiliar2Parentesco,
      referenciaFamiliar2Telefono,
      equipoMarca,
      equipoModelo,
      equipoCatalogoId: effectiveEquipmentCatalogId,
      imei: imeiDigits,
      plataformaDispositivo: iphoneFactory ? "IPHONE" : "ANDROID",
      iphoneSelfieCedulaDataUrl,
      iphoneSelfieCedulaCapturedAt: iphoneSelfieCedulaAudit?.capturedAt || null,
      iphoneSelfieCedulaSource: iphoneSelfieCedulaAudit?.source || null,
      fotoEntregaDataUrl,
      fotoEntregaCapturedAt: fotoEntregaAudit?.capturedAt || null,
      fotoEntregaSource: fotoEntregaAudit?.source || null,
      fotoRemisionDataUrl,
      fotoRemisionCapturedAt: fotoRemisionAudit?.capturedAt || null,
      fotoRemisionSource: fotoRemisionAudit?.source || null,
      valorEquipoTotal,
      cuotaInicial,
      plazoMeses,
      frecuenciaPago: frecuenciaPagoCredito,
      tasaInteresEa: financialPlan.tasaInteresEa,
      fianzaPorcentaje: financialPlan.fianzaPorcentaje,
      fianzaCuotaPorcentaje:
        amortizationPlan?.fianzaCuotaPorcentaje ??
        creditSettings.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje:
        amortizationPlan?.seguroCuotaPorcentaje ??
        creditSettings.seguroCuotaPorcentaje,
      metodoCalculo: amortizationPlan?.metodo || null,
      calculoVersion: amortizationPlan?.version || null,
      cuotaExacta: amortizationPlan?.cuotaTotal ?? 0,
      cuotaComercial: amortizationPlan?.cuotaComercial ?? 0,
      fechaPrimerPago,
      contratoAceptado,
      contratoSelfieDataUrl: contratoFotoDataUrl,
      contratoSelfieCapturedAt: contratoFotoAudit?.capturedAt || null,
      contratoSelfieSource: contratoFotoAudit?.source || null,
      contratoFotoCapturedAt: contratoFotoAudit?.capturedAt || null,
      contratoFotoSource: contratoFotoAudit?.source || null,
      contratoCedulaFrenteDataUrl,
      contratoCedulaFrenteCapturedAt:
        contratoCedulaFrenteAudit?.capturedAt || null,
      contratoCedulaFrenteSource: contratoCedulaFrenteAudit?.source || null,
      contratoCedulaRespaldoDataUrl,
      contratoCedulaRespaldoCapturedAt:
        contratoCedulaRespaldoAudit?.capturedAt || null,
      contratoCedulaRespaldoSource: contratoCedulaRespaldoAudit?.source || null,
      dataCreditoAssessmentId,
      creditRiskExceptionId: dataCreditoApproval?.creditRiskExceptionId || null,
      creditAuthorizationSource: dataCreditoApproval?.creditAuthorizationSource || null,
      creditAuthorizationKind: dataCreditoApproval?.creditAuthorizationKind || null,
      veriffValidationId: veriffValidation?.id || null,
      pagareAceptado,
      cartaAceptada,
      autorizacionDatosAceptada: holderDataAccepted,
      autorizacionesTitular: autorizacionesTitular
        ? { ...autorizacionesTitular, version: CREDIT_AUTHORIZATION_VERSION }
        : null,
    }),
    [
      analystDataRevision,
      analystFinancialRevision,
      analystEvidenceRevision,
      holderDataAccepted,
      autorizacionesTitular,
      cartaAceptada,
      clienteCiudad,
      clienteCorreo,
      clienteDepartamento,
      clienteDireccion,
      clienteDocumento,
      clienteFechaExpedicion,
      clienteFechaNacimiento,
      clienteGenero,
      clienteEstadoCivil,
      clienteEstrato,
      clienteNombre,
      clientePrimerApellido,
      clientePrimerNombre,
      clienteSegundoApellido,
      clienteTelefono,
      clienteTipoDocumento,
      contratoAceptado,
      contratoCedulaFrenteAudit?.capturedAt,
      contratoCedulaFrenteAudit?.source,
      contratoCedulaFrenteDataUrl,
      contratoCedulaRespaldoAudit?.capturedAt,
      contratoCedulaRespaldoAudit?.source,
      contratoCedulaRespaldoDataUrl,
      iphoneSelfieCedulaAudit?.capturedAt,
      iphoneSelfieCedulaAudit?.source,
      iphoneSelfieCedulaDataUrl,
      contratoFotoAudit?.capturedAt,
      contratoFotoAudit?.source,
      contratoFotoDataUrl,
      cuotaInicial,
      dataCreditoApproval?.creditRiskExceptionId,
      dataCreditoApproval?.creditAuthorizationSource,
      dataCreditoApproval?.creditAuthorizationKind,
      dataCreditoAssessmentId,
      equipoMarca,
      equipoModelo,
      fechaPrimerPago,
      fotoEntregaAudit?.capturedAt,
      fotoEntregaAudit?.source,
      fotoEntregaDataUrl,
      fotoRemisionAudit?.capturedAt,
      fotoRemisionAudit?.source,
      fotoRemisionDataUrl,
      frecuenciaPagoCredito,
      financialPlan.fianzaPorcentaje,
      financialPlan.tasaInteresEa,
      amortizationPlan?.cuotaComercial,
      amortizationPlan?.cuotaTotal,
      amortizationPlan?.fianzaCuotaPorcentaje,
      amortizationPlan?.metodo,
      amortizationPlan?.seguroCuotaPorcentaje,
      amortizationPlan?.version,
      creditSettings.fianzaCuotaPorcentaje,
      creditSettings.seguroCuotaPorcentaje,
      imeiDigits,
      iphoneFactory,
      pagareAceptado,
      plazoMeses,
      referenciaFamiliar1Nombre,
      referenciaFamiliar1Parentesco,
      referenciaFamiliar1Telefono,
      referenciaFamiliar2Nombre,
      referenciaFamiliar2Parentesco,
      referenciaFamiliar2Telefono,
      effectiveEquipmentCatalogId,
      valorEquipoTotal,
      veriffValidation?.id,
      wizardStep,
    ]
  );
  const synchronizeAnalystDraftData = useCallback((draft: Pick<CreditDraftItem, "id" | "payload">) => {
    const previous = analystDataSnapshotRef.current;
    if (!previous || previous.draftId !== draft.id) return;
    const payload = draft.payload || {};
    const update = resolveAnalystDraftDataUpdate(previous, draft.id, payload);
    const financialPrevious = analystFinancialSnapshotRef.current;
    const evidencePrevious = analystEvidenceSnapshotRef.current;
    const financialUpdate = financialPrevious
      ? resolveAnalystDraftFinancialUpdate(financialPrevious, draft.id, payload) : null;
    const evidenceUpdate = evidencePrevious
      ? resolveAnalystDraftEvidenceUpdate(evidencePrevious, draft.id, payload,
        Object.prototype.hasOwnProperty.call(payload, "wizardStep") || payload.__analystEvidenceLoaded === true) : null;
    if (!update && !financialUpdate && !evidenceUpdate) return;
    cancelPendingDraftAutosave(true);
    if (hasAuditedCreditIdentityCorrection(payload)) auditedIdentityCorrectionRef.current = true;
    if (update) {
      analystDataSnapshotRef.current = update.snapshot;
      setAnalystDataRevision(update.snapshot.revision);
    }
    const values = update?.values || {};
    if (values.clientePrimerNombre !== undefined || values.clienteSegundoApellido !== undefined) {
      preservedCanonicalClientNameRef.current = null;
    }
    if (values.clientePrimerNombre !== undefined || values.clienteSegundoApellido !== undefined ||
        values.clienteFechaNacimiento !== undefined) {
      // A single poll can contain the corrected identity and evidence uploaded
      // for that identity afterwards. Advance the invalidation fingerprint
      // before applying both so the identity effect cannot erase those new files.
      identityEvidenceClientIdentityRef.current = identityEvidenceClientIdentity({
        document: clienteDocumento,
        firstName: values.clientePrimerNombre ?? clientePrimerNombre,
        lastName: clientePrimerApellido,
        secondSurname: values.clienteSegundoApellido ?? clienteSegundoApellido,
        birthDate: values.clienteFechaNacimiento ?? clienteFechaNacimiento,
        issueDate: clienteFechaExpedicion,
      });
      if ((payload.analystDataCorrection as Record<string, unknown> | undefined)?.preserveIdentityEvidence !== true) {
        setContratoFotoDataUrl("");
        setContratoFotoAudit(null);
        setIphoneSelfieCedulaDataUrl("");
        setIphoneSelfieCedulaAudit(null);
        setContratoCedulaFrenteDataUrl("");
        setContratoCedulaFrenteAudit(null);
        setContratoCedulaRespaldoDataUrl("");
        setContratoCedulaRespaldoAudit(null);
      }
    }
    if (values.clientePrimerNombre !== undefined) setClientePrimerNombre(values.clientePrimerNombre);
    if (values.clienteSegundoApellido !== undefined) setClienteSegundoApellido(values.clienteSegundoApellido);
    if (values.clienteNombre !== undefined) setClienteNombre(values.clienteNombre);
    if (values.clienteFechaNacimiento !== undefined) setClienteFechaNacimiento(values.clienteFechaNacimiento);
    if (values.clienteTelefono !== undefined) setClienteTelefono(values.clienteTelefono);
    if (values.clienteCorreo !== undefined) setClienteCorreo(values.clienteCorreo);
    if (values.clienteDireccion !== undefined) setClienteDireccion(values.clienteDireccion);
    if (values.clienteDepartamento !== undefined) setClienteDepartamento(values.clienteDepartamento);
    if (values.clienteCiudad !== undefined) setClienteCiudad(values.clienteCiudad);
    if (update && payload.firmaSeguroClientCorrectionPending === true) {
      // Never let an old browser tab continue with the replaced signed contract.
      firmaSeguroRefreshGenerationRef.current += 1;
      setFirmaSeguroDraftProcess((payload.__analystFirmaSeguroProcess as FirmaSeguroProcess | null | undefined) || null);
      setWizardStep(4);
      setDeliveryValidation(null);
      setPersistedIphoneClosureFingerprint("");
    }
    if (financialUpdate) {
      analystFinancialSnapshotRef.current = financialUpdate.snapshot;
      setAnalystFinancialRevision(financialUpdate.snapshot.revision);
      const changed = financialUpdate.values;
      const financialValue = (field: string) => changed[field] == null ? "" : String(changed[field]);
      if (changed.valorEquipoTotal !== undefined) setValorEquipoTotal(financialValue("valorEquipoTotal"));
      if (changed.cuotaInicial !== undefined) setCuotaInicial(financialValue("cuotaInicial"));
      if (changed.plazoMeses !== undefined) setPlazoMeses(financialValue("plazoMeses"));
      if (changed.fechaPrimerPago !== undefined) setFechaPrimerPago(financialValue("fechaPrimerPago"));
      if (changed.tasaInteresEa !== undefined) setTasaInteresEa(financialValue("tasaInteresEa"));
      if (changed.fianzaPorcentaje !== undefined) setFianzaPorcentaje(financialValue("fianzaPorcentaje"));
      setFotoRemisionDataUrl("");
      setFotoRemisionAudit(null);
      setDeliveryValidation(null);
      setPersistedIphoneClosureFingerprint("");
      // The existing amortization engine recalculates these source values with
      // the same authorized policy. No editable rate or custom installment is introduced.
    }
    if (evidenceUpdate) {
      analystEvidenceSnapshotRef.current = evidenceUpdate.snapshot;
      setAnalystEvidenceRevision(evidenceUpdate.snapshot.revision);
      const changed = evidenceUpdate.values;
      const evidenceValue = (field: string) => typeof changed[field] === "string" ? changed[field] : "";
      const audit = (prefix: string): EvidenceAudit | null => {
        const capturedAt = evidenceValue(`${prefix}CapturedAt`);
        if (!capturedAt) return null;
        const source = evidenceValue(`${prefix}Source`);
        return { capturedAt, source: source === "CORRECCION_ANALISTA_SOLICITUD"
          ? source : source === "upload" ? "upload" : "camera" };
      };
      if (changed.contratoCedulaFrenteDataUrl !== undefined) {
        setContratoCedulaFrenteDataUrl(evidenceValue("contratoCedulaFrenteDataUrl"));
        setContratoCedulaFrenteAudit(audit("contratoCedulaFrente"));
      }
      if (changed.contratoCedulaRespaldoDataUrl !== undefined) {
        setContratoCedulaRespaldoDataUrl(evidenceValue("contratoCedulaRespaldoDataUrl"));
        setContratoCedulaRespaldoAudit(audit("contratoCedulaRespaldo"));
      }
      if (changed.iphoneSelfieCedulaDataUrl !== undefined) {
        setIphoneSelfieCedulaDataUrl(evidenceValue("iphoneSelfieCedulaDataUrl"));
        setIphoneSelfieCedulaAudit(audit("iphoneSelfieCedula"));
      }
      if (changed.fotoEntregaDataUrl !== undefined) {
        setFotoEntregaDataUrl(evidenceValue("fotoEntregaDataUrl"));
        setFotoEntregaAudit(audit("fotoEntrega"));
      }
      if (changed.fotoRemisionDataUrl !== undefined) {
        setFotoRemisionDataUrl(evidenceValue("fotoRemisionDataUrl"));
        setFotoRemisionAudit(audit("fotoRemision"));
      }
      setDeliveryValidation(null);
      setPersistedIphoneClosureFingerprint("");
    }
    setDraftErrorMessage("");
    setDraftStatus("idle");
    setNotice({
      text: "El analista actualizó los datos de esta solicitud.",
      tone: "emerald",
    });
  }, [cancelPendingDraftAutosave, clienteDocumento, clientePrimerNombre, clientePrimerApellido,
    clienteSegundoApellido, clienteFechaNacimiento, clienteFechaExpedicion]);
  const currentIphoneClosureFingerprint = useMemo(
    () =>
      iphoneClosureFingerprint({
        enrollmentVerified: iphoneEnrollmentVerified,
        enrollmentConfirmedAt: iphoneEnrollmentConfirmedAt,
        cedulaFrenteDataUrl: contratoCedulaFrenteDataUrl,
        cedulaRespaldoDataUrl: contratoCedulaRespaldoDataUrl,
        selfieCedulaDataUrl: iphoneSelfieCedulaDataUrl,
        fotoEntregaDataUrl,
        fotoRemisionDataUrl,
      }),
    [
      contratoCedulaFrenteDataUrl,
      contratoCedulaRespaldoDataUrl,
      fotoEntregaDataUrl,
      fotoRemisionDataUrl,
      iphoneEnrollmentConfirmedAt,
      iphoneEnrollmentVerified,
      iphoneSelfieCedulaDataUrl,
    ]
  );
  const draftHasMeaningfulData = useMemo(() => {
    return Boolean(
      clienteDocumento.trim() ||
        clienteNombre.trim() ||
        clienteTelefono.trim() ||
        clientePrimerNombre.trim() ||
        clientePrimerApellido.trim() ||
        equipoMarca.trim() ||
        equipoModelo.trim() ||
        imeiDigits ||
        Number(valorEquipoTotal || 0) > 0
    );
  }, [
    clienteDocumento,
    clienteNombre,
    clientePrimerApellido,
    clientePrimerNombre,
    clienteTelefono,
    equipoMarca,
    equipoModelo,
    imeiDigits,
    valorEquipoTotal,
  ]);
  const cityOptions = useMemo(
    () => getColombiaCityOptions(clienteDepartamento, clienteCiudad),
    [clienteDepartamento, clienteCiudad]
  );
  const replaceDraftInUrl = (nextDraftId: number | null) => {
    if (!createClientMode || typeof window === "undefined") {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    if (nextDraftId) {
      params.set("draft", String(nextDraftId));
    } else {
      params.delete("draft");
    }

    const query = params.toString();
    window.history.replaceState(
      null,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}`
    );
  };
  const resumeActiveSolicitudFromConflict = useCallback(
    (
      result: {
        status: number;
        data: CreditDraftSingleResponse | null;
      },
      attemptedDraftId: number | null
    ) => {
      const resumeSolicitudId = Math.trunc(
        Number(result.data?.resumeSolicitudId || 0)
      );
      const attemptedId = Math.trunc(Number(attemptedDraftId || 0));
      if (
        typeof window === "undefined" ||
        result.status !== 409 ||
        result.data?.code !== ACTIVE_SOLICITUD_CONFLICT_CODE ||
        !Number.isSafeInteger(resumeSolicitudId) ||
        resumeSolicitudId <= 0 ||
        resumeSolicitudId === attemptedId
      ) {
        return false;
      }
      if (activeSolicitudRedirectingRef.current) return true;

      activeSolicitudRedirectingRef.current = true;
      cancelPendingDraftAutosave(true);
      setDraftStatus("loading");
      setDraftErrorMessage("");
      setNotice({
        text: ACTIVE_SOLICITUD_RESUME_MESSAGE,
        tone: "slate",
      });

      const params = new URLSearchParams(window.location.search);
      params.set("draft", String(resumeSolicitudId));
      const query = params.toString();
      window.location.replace(
        `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`
      );
      return true;
    },
    [cancelPendingDraftAutosave]
  );
  const clienteTipoDocumentoLabel =
    DOCUMENT_TYPE_OPTIONS.find((option) => option.value === clienteTipoDocumento)?.label ||
    clienteTipoDocumento ||
    "{{TIPO_DOCUMENTO}}";
  const parsedFechaPrimerPago = fechaPrimerPago
    ? parseColombiaDate(fechaPrimerPago)
    : null;
  const fechaPrimerPagoLabel =
    parsedFechaPrimerPago && !Number.isNaN(parsedFechaPrimerPago.getTime())
      ? parsedFechaPrimerPago.toLocaleDateString("es-CO", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          timeZone: COLOMBIA_TIME_ZONE,
        })
      : "{{FECHA_PRIMER_PAGO}}";
  const pagarePreviewNumber = generatePagareNumber(
    `${clienteDocumento || "CLIENTE"}${imei || referenciaEquipo || "PREVIO"}`
  );
  const pagarePreviewNode = (
    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
        Pagare digital
      </p>
      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
        <p className="font-black text-slate-950">PAGARE No. {pagarePreviewNumber}</p>
        <p className="mt-2">
          Yo,{" "}
          <span className="font-semibold">
            {clienteNombre || "{{NOMBRE_CLIENTE}}"}
          </span>
          , identificado con{" "}
          <span className="font-semibold">{clienteTipoDocumentoLabel}</span> No.{" "}
          <span className="font-semibold">
            {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </span>
          , actuando en calidad de <span className="font-semibold">DEUDOR</span>,
          por medio del presente titulo valor me obligo de manera{" "}
          <span className="font-semibold">clara, expresa e incondicional</span> a
          pagar a la orden de:
        </p>

        <div className="mt-4">
          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
          <p>NIT 902052909-4</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">
            {exactCurrency(saldoFinanciado)} (PESOS COLOMBIANOS)
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">1. FORMA DE PAGO</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Numero de cuotas: {plazoMesesNumero || "{{NUM_CUOTAS}}"}</li>
            <li>Frecuencia de pago: {frecuenciaPagoLabel}</li>
            <li>{cuotaPactadaLabel}: {exactCurrency(valorCuotaPactada)}</li>
            <li>Fecha de inicio: {fechaPrimerPagoLabel}</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">2. VENCIMIENTO ANTICIPADO</p>
          <p className="mt-2">
            El incumplimiento en el pago de una sola cuota dara derecho al
            ACREEDOR a declarar vencido el plazo y exigir el pago inmediato del
            saldo total de la obligacion.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">3. INTERESES</p>
          <p className="mt-2">
            En caso de mora, se causaran intereses moratorios a la maxima tasa
            legal permitida en Colombia.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">4. MERITO EJECUTIVO</p>
          <p className="mt-2">
            El presente pagare presta merito ejecutivo conforme a la ley, siendo
            exigible judicialmente sin necesidad de requerimientos adicionales.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">5. RENUNCIA A REQUERIMIENTOS</p>
          <p className="mt-2">
            El DEUDOR renuncia expresamente a requerimientos judiciales y
            extrajudiciales para la constitucion en mora.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">6. GASTOS DE COBRANZA</p>
          <p className="mt-2">
            El DEUDOR asumira todos los gastos de cobranza judicial y
            extrajudicial en caso de incumplimiento.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">7. FIRMA ELECTRONICA</p>
          <p className="mt-2">
            El DEUDOR acepta que este pagare es suscrito mediante mecanismos
            electronicos validos, incluyendo:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Direccion IP</li>
            <li>Correo electronico</li>
            <li>Evidencia fotografica</li>
          </ul>
          <p className="mt-2">de conformidad con la Ley 527 de 1999.</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">8. LUGAR DE CUMPLIMIENTO</p>
          <p className="mt-2">
            El pago debera realizarse en la ciudad de{" "}
            <span className="font-semibold">Ibague - Tolima</span>.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">9. FECHA DE EMISION</p>
          <p className="mt-2">{documentRenderDate || "Pendiente"}</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">EL DEUDOR</p>
          <p className="mt-2">{clienteNombre || "{{NOMBRE_CLIENTE}}"}</p>
          <p>
            {clienteTipoDocumentoLabel}{" "}
            {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
          <p>NIT 902052909-4</p>
        </div>
      </div>
    </div>
  );
  const cartaInstructionsPreviewNode = (
    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
        Carta de instrucciones
      </p>
      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
        <p className="font-black text-slate-950">
          CARTA DE INSTRUCCIONES PARA DILIGENCIAMIENTO DE PAGARE
        </p>
        <p className="mt-4">
          Yo,{" "}
          <span className="font-semibold">
            {clienteNombre || "{{NOMBRE_CLIENTE}}"}
          </span>
          , identificado con <span className="font-semibold">{clienteTipoDocumentoLabel}</span>{" "}
          No. <span className="font-semibold">{clienteDocumento || "{{NUMERO_DOCUMENTO}}"}</span>,
          en calidad de <span className="font-semibold">DEUDOR</span>, autorizo de
          manera expresa, irrevocable y permanente a:
        </p>

        <div className="mt-4">
          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
          <p>NIT 902052909-4</p>
        </div>

        <p className="mt-4">
          para diligenciar el pagare suscrito por mi con base en las siguientes
          instrucciones:
        </p>

        <div className="mt-5">
          <p className="font-black text-slate-950">1. VALOR</p>
          <p className="mt-2">
            El ACREEDOR podra llenar el pagare por el valor total de la obligacion,
            incluyendo:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Capital</li>
            <li>Intereses corrientes</li>
            <li>Intereses de mora</li>
            <li>Gastos de cobranza</li>
            <li>Costas judiciales</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">2. FECHAS</p>
          <p className="mt-2">Podra establecer:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Fecha de exigibilidad</li>
            <li>Fechas de vencimiento</li>
            <li>Fecha de mora</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">3. VENCIMIENTO ANTICIPADO</p>
          <p className="mt-2">
            En caso de incumplimiento, el ACREEDOR podra declarar vencido el plazo
            y exigir la totalidad de la obligacion.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">4. ESPACIOS EN BLANCO</p>
          <p className="mt-2">
            El DEUDOR autoriza el diligenciamiento de cualquier espacio en blanco
            del pagare conforme a las condiciones del credito otorgado.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">5. USO JUDICIAL</p>
          <p className="mt-2">
            El pagare podra ser utilizado para iniciar procesos ejecutivos sin
            requerimientos adicionales.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">6. IRREVOCABILIDAD</p>
          <p className="mt-2">
            La presente autorizacion es irrevocable y se mantendra vigente hasta la
            cancelacion total de la obligacion.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">7. ACEPTACION ELECTRONICA</p>
          <p className="mt-2">
            Esta carta se entiende aceptada mediante mecanismos electronicos
            validos:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>IP</li>
            <li>Correo</li>
            <li>Evidencia digital</li>
          </ul>
          <p className="mt-2">conforme a la Ley 527 de 1999.</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">8. FECHA</p>
          <p className="mt-2">{documentRenderDate || "Pendiente"}</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">EL DEUDOR</p>
          <p className="mt-2">{clienteNombre || "{{NOMBRE_CLIENTE}}"}</p>
          <p>
            {clienteTipoDocumentoLabel}{" "}
            {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
        </div>
      </div>
    </div>
  );
  const dataAuthorizationPreviewNode = (
    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
        Autorizacion de datos personales
      </p>
      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
        <p className="font-black text-slate-950">
          AUTORIZACION PARA EL TRATAMIENTO DE DATOS PERSONALES
        </p>
        <p>(Ley 1581 de 2012 y Decreto 1377 de 2013)</p>

        <div className="mt-4">
          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
          <p>NIT: 902052909-4</p>
          <p>Domicilio: Ibague - Tolima</p>
        </div>

        <p className="mt-4">
          En calidad de titular de la informacion, yo,{" "}
          <span className="font-semibold">
            {clienteNombre || "{{NOMBRE_CLIENTE}}"}
          </span>
          , identificado con <span className="font-semibold">{clienteTipoDocumentoLabel}</span>{" "}
          No. <span className="font-semibold">{clienteDocumento || "{{NUMERO_DOCUMENTO}}"}</span>,
          autorizo de manera <span className="font-semibold">previa, expresa e informada</span>{" "}
          a FINSER PAY S.A.S. para recolectar, almacenar, usar, circular,
          actualizar y suprimir mis datos personales conforme a las siguientes
          condiciones:
        </p>

        <div className="mt-5">
          <p className="font-black text-slate-950">1. FINALIDAD DEL TRATAMIENTO</p>
          <p className="mt-2">Mis datos seran utilizados para:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Evaluacion y aprobacion de solicitudes de credito</li>
            <li>Gestion de cobranza judicial y extrajudicial</li>
            <li>Consulta, reporte y actualizacion en centrales de riesgo</li>
            <li>Verificacion de identidad</li>
            <li>Prevencion de fraude</li>
            <li>Gestion y contacto relacionados con el credito por los canales autorizados</li>
            <li>Cumplimiento de obligaciones contractuales</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">2. DATOS TRATADOS</p>
          <p className="mt-2">Autorizo el tratamiento de:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Datos personales basicos (nombre, cedula, telefono, direccion)</li>
            <li>Datos financieros y crediticios</li>
            <li>Informacion de contacto</li>
            <li>Datos biometricos (fotografia, selfie y firma)</li>
            <li>Datos tecnicos (direccion IP, dispositivo, geolocalizacion)</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">3. CENTRALES DE RIESGO</p>
          <p className="mt-2">
            Autorizo de manera expresa a FINSER PAY S.A.S. para:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Consultar mi informacion en centrales de riesgo</li>
            <li>Reportar mi comportamiento de pago</li>
            <li>Actualizar y compartir dicha informacion con terceros autorizados</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">4. DERECHOS DEL TITULAR</p>
          <p className="mt-2">Como titular de los datos, tengo derecho a:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Conocer, actualizar y rectificar mis datos</li>
            <li>Solicitar prueba de esta autorizacion</li>
            <li>Ser informado del uso de mis datos</li>
            <li>Revocar la autorizacion y/o solicitar la supresion</li>
            <li>Acceder gratuitamente a mis datos</li>
          </ul>
          <p className="mt-2">
            Podre ejercer estos derechos a traves de los canales dispuestos por
            FINSER PAY S.A.S.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">5. MEDIDAS DE SEGURIDAD</p>
          <p className="mt-2">
            FINSER PAY S.A.S. implementara medidas de seguridad para proteger la
            informacion contra acceso no autorizado, perdida o alteracion.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">6. TRANSFERENCIA Y TRANSMISION</p>
          <p className="mt-2">Autorizo que mis datos puedan ser compartidos con:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Aliados comerciales</li>
            <li>Plataformas tecnologicas</li>
            <li>Entidades de cobranza</li>
            <li>Operadores de verificacion</li>
          </ul>
          <p className="mt-2">
            unicamente para las finalidades aqui descritas.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">7. VIGENCIA</p>
          <p className="mt-2">
            La presente autorizacion permanecera vigente durante la relacion
            contractual y hasta por el tiempo necesario para el cumplimiento de
            obligaciones legales.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">8. ACEPTACION ELECTRONICA</p>
          <p className="mt-2">
            Acepto que esta autorizacion se otorga mediante mecanismos electronicos
            validos, tales como:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Direccion IP</li>
            <li>Correo electronico</li>
            <li>Evidencia digital</li>
          </ul>
          <p className="mt-2">de conformidad con la Ley 527 de 1999.</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">9. FECHA DE AUTORIZACION</p>
          <p className="mt-2">{documentRenderDate || "Pendiente"}</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">EL TITULAR</p>
          <p className="mt-2">{clienteNombre || "{{NOMBRE_CLIENTE}}"}</p>
          <p>
            {clienteTipoDocumentoLabel}{" "}
            {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
        </div>
      </div>
    </div>
  );
  useEffect(() => {
    setCedulaValidation((current) =>
      current.status === "processing"
        ? current
        : {
            status: "idle",
            summary:
              "Carga frente y respaldo de la cedula y valida que coincidan con los datos ingresados.",
            checkedAt: null,
            checks: [],
          }
    );
    if (draftResumeHydrationRef.current) {
      return;
    }
    if (applyingVeriffIdentityRef.current) {
      applyingVeriffIdentityRef.current = false;
      return;
    }
    if (veriffClientFormUnlockedRef.current) {
      return;
    }
    veriffRefreshGenerationRef.current += 1;
    veriffRefreshFlightRef.current = null;
    setVeriffRefreshing(false);
    setVeriffValidation(null);
    setVeriffRetryPolicy(EMPTY_VERIFF_RETRY_POLICY);
    setIdentityValidationModalOpen(false);
    setIdentityClientDetailsOpen(false);
    setVeriffQrDataUrl("");
    setVeriffInlineMessage("");
    setVeriffPreparationError(null);
    setVeriffMediaItems([]);
    setVeriffMediaError("");
    veriffAutoSessionRef.current = false;
  }, [
    contratoCedulaFrenteDataUrl,
    contratoCedulaRespaldoDataUrl,
    clienteDocumento,
    clientePrimerNombre,
    clientePrimerApellido,
    clienteFechaNacimiento,
    clienteFechaExpedicion,
  ]);
  useEffect(() => {
    if (!dataCreditoApproval) {
      return;
    }

    const currentDocument = clienteDocumento.replace(/\D/g, "");
    const currentSurname = clientePrimerApellido
      .normalize("NFKC")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleUpperCase("es-CO");
    const approvedSurname = (dataCreditoApproval.identity?.effective.firstSurname || "")
      .normalize("NFKC")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleUpperCase("es-CO");

    if (
      currentDocument === dataCreditoApproval.documentNumber.replace(/\D/g, "") &&
      currentSurname === approvedSurname &&
      clienteTipoDocumento === "CEDULA_DE_CIUDADANIA" &&
      dataCreditoPlatform === dataCreditoApproval.platform
    ) {
      return;
    }

    setDataCreditoApproval(null);
    setDataCreditoAssessmentId(null);
    if (currentDocument !== dataCreditoApproval.documentNumber.replace(/\D/g, "")) {
      preservedCanonicalClientNameRef.current = null;
      setClientePrimerNombre(""); setClientePrimerApellido(""); setClienteSegundoApellido("");
      setEditingDataCreditoNames(false);
      setMissingIdentitySurname("");
      setMissingIdentityReviewError("");
    }
    setDataCreditoResumeErrorCode(null);
    setFianzaPorcentaje(
      String(
        creditSettings.fianzaPorcentaje ?? DEFAULT_FIANCO_SURETY_PERCENTAGE
      )
    );
    veriffClientFormUnlockedRef.current = false;
    veriffRefreshGenerationRef.current += 1;
    veriffRefreshFlightRef.current = null;
    setVeriffRefreshing(false);
    setVeriffValidation(null);
    setVeriffRetryPolicy(EMPTY_VERIFF_RETRY_POLICY);
    setIdentityValidationModalOpen(false);
    setIdentityClientDetailsOpen(false);
    setVeriffQrDataUrl("");
    setVeriffInlineMessage("");
    setVeriffPreparationError(null);
    setVeriffMediaItems([]);
    setVeriffMediaError("");
    veriffAutoSessionRef.current = false;
  }, [
    clienteDocumento,
    clientePrimerApellido,
    clienteTipoDocumento,
    creditSettings.fianzaPorcentaje,
    dataCreditoApproval,
    dataCreditoPlatform,
  ]);
  useEffect(() => {
    if (!dataCreditoApproval) {
      return;
    }

    let active = true;
    const expiresAt = Date.parse(dataCreditoApproval.expiresAt);
    const invalidateExpiredAssessment = () => {
      if (!active) return;

      setDataCreditoApproval(null);
      setFianzaPorcentaje(
        String(
          creditSettings.fianzaPorcentaje ?? DEFAULT_FIANCO_SURETY_PERCENTAGE
        )
      );
      veriffClientFormUnlockedRef.current = false;
      veriffRefreshGenerationRef.current += 1;
      veriffRefreshFlightRef.current = null;
      setVeriffRefreshing(false);
      setVeriffValidation(null);
      setVeriffRetryPolicy(EMPTY_VERIFF_RETRY_POLICY);
      setIdentityValidationModalOpen(false);
      setIdentityClientDetailsOpen(false);
      setVeriffQrDataUrl('');
      setVeriffInlineMessage('');
      setVeriffPreparationError(null);
      setVeriffMediaItems([]);
      setVeriffMediaError('');
      veriffAutoSessionRef.current = false;
      setWizardStep(1);
      setNotice({
        text: dataCreditoApproval.creditAuthorizationSource === "INTERNAL_EXCEPTION"
          ? "La autorización interna excepcional venció. Solicita una revisión administrativa antes de continuar."
          : "La precalificación venció. Realiza una nueva evaluación antes de continuar; esto no corresponde a un rechazo.",
        tone: "amber",
      });
      window.requestAnimationFrame(() => noticeRef.current?.focus());
    };
    const delay = Number.isFinite(expiresAt)
      ? Math.max(0, expiresAt - Date.now() + 250)
      : 0;
    const timer = window.setTimeout(invalidateExpiredAssessment, delay);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [creditSettings.fianzaPorcentaje, dataCreditoApproval]);
  useEffect(() => {
    const now = new Date();
    setDocumentRenderDate(now.toLocaleDateString("es-CO"));
    setDocumentRenderDateTime(now.toLocaleString("es-CO"));
  }, []);
  useEffect(() => {
    if (!mobileCaptureSession?.mobileUrl) {
      setMobileCaptureQrDataUrl("");
      return;
    }

    let active = true;

    void QRCode.toDataURL(mobileCaptureSession.mobileUrl, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 320,
      color: {
        dark: "#0f172a",
        light: "#ffffff",
      },
    })
      .then((value: string) => {
        if (active) {
          setMobileCaptureQrDataUrl(value);
        }
      })
      .catch(() => {
        if (active) {
          setMobileCaptureQrDataUrl("");
        }
      });

    return () => {
      active = false;
    };
  }, [mobileCaptureSession?.mobileUrl]);
  useEffect(() => {
    if (
      !veriffValidation?.sessionUrl ||
      veriffApprovalCanUnlockClient(
        veriffValidation,
        veriffExpectedDraftId,
        dataCreditoApproval?.documentNumber
      )
    ) {
      setVeriffQrDataUrl("");
      return;
    }

    let active = true;

    void QRCode.toDataURL(veriffValidation.sessionUrl, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 320,
      color: {
        dark: "#111827",
        light: "#ffffff",
      },
    })
      .then((value: string) => {
        if (active) {
          setVeriffQrDataUrl(value);
        }
      })
      .catch(() => {
        if (active) {
          setVeriffQrDataUrl("");
        }
      });

    return () => {
      active = false;
    };
  }, [
    dataCreditoApproval?.documentNumber,
    veriffExpectedDraftId,
    veriffValidation,
  ]);
  useEffect(() => {
    if (
      wizardStep !== 3 ||
      !mobileCaptureSession?.token ||
      mobileCaptureSession.expired ||
      mobileCaptureSession.estado === "EXPIRADA"
    ) {
      return;
    }

    const syncOnce = () => {
      void syncMobileCaptureSession(mobileCaptureSession.token, true).catch(() => null);
    };

    syncOnce();
    const pollId = window.setInterval(syncOnce, 4000);

    return () => {
      window.clearInterval(pollId);
    };
  }, [
    mobileCaptureSession?.estado,
    mobileCaptureSession?.expired,
    mobileCaptureSession?.token,
    wizardStep,
  ]);
  const imeiValido = imeiDigits.length === 15;
  const contactPhoneValidation = validateCreditContactPhones({
    clienteTelefono,
    referenciaFamiliar1Telefono,
    referenciaFamiliar2Telefono,
  });
  const clienteTelefonoValido = isValidCreditContactPhone(clienteTelefono);
  const referenciaFamiliar1TelefonoValido = isValidCreditContactPhone(
    referenciaFamiliar1Telefono
  );
  const referenciaFamiliar2TelefonoValido = isValidCreditContactPhone(
    referenciaFamiliar2Telefono
  );
  const clienteTelefonoRepetido =
    clienteTelefonoValido &&
    (clienteTelefono === referenciaFamiliar1Telefono ||
      clienteTelefono === referenciaFamiliar2Telefono);
  const referenciaFamiliar1TelefonoRepetido =
    referenciaFamiliar1TelefonoValido &&
    (referenciaFamiliar1Telefono === clienteTelefono ||
      referenciaFamiliar1Telefono === referenciaFamiliar2Telefono);
  const referenciaFamiliar2TelefonoRepetido =
    referenciaFamiliar2TelefonoValido &&
    (referenciaFamiliar2Telefono === clienteTelefono ||
      referenciaFamiliar2Telefono === referenciaFamiliar1Telefono);
  const clientFormValidation = useMemo(
    () =>
      validateCreditClientForm({
        clientePrimerNombre,
        clientePrimerApellido,
        clienteTipoDocumento,
        clienteDocumento,
        clienteFechaExpedicion,
        clienteFechaNacimiento,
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
      }, undefined, { verifiedFullName: dataCreditoFullNameOnly ? getDataCreditoClientDisplayName(dataCreditoApproval, clienteNombre) : undefined }),
    [
      clienteCiudad, clienteCorreo, clienteDepartamento, clienteDireccion,
      clienteDocumento, clienteEstadoCivil, clienteEstrato, clienteFechaExpedicion,
      clienteFechaNacimiento, clienteGenero, clientePrimerApellido,
      clientePrimerNombre, clienteTelefono, clienteTipoDocumento,
      clienteNombre, dataCreditoApproval, dataCreditoFullNameOnly,
      referenciaFamiliar1Nombre, referenciaFamiliar1Parentesco,
      referenciaFamiliar1Telefono, referenciaFamiliar2Nombre,
      referenciaFamiliar2Parentesco, referenciaFamiliar2Telefono,
    ]
  );
  const stepClienteReady =
    dataCreditoFlowReady &&
    isDataCreditoClientIdentityReady(dataCreditoApproval, clienteDocumento, clienteTipoDocumento) &&
    clientFormValidation.complete &&
    contactPhoneValidation.ok;
  const markClientFieldTouched = useCallback((field: CreditClientField) => {
    setClientTouchedFields((current) => ({ ...current, [field]: true }));
  }, []);
  const clientFieldError = useCallback(
    (field: CreditClientField) =>
      clientValidationAttempted || clientTouchedFields[field]
        ? clientFormValidation.errors[field] || ""
        : "",
    [clientFormValidation.errors, clientTouchedFields, clientValidationAttempted]
  );
  const clientFieldInputProps = useCallback(
    (field: CreditClientField) => {
      const error = clientFieldError(field);

      return {
        id: field,
        onBlur: () => markClientFieldTouched(field),
        "aria-invalid": error ? true : undefined,
        "aria-describedby": error ? `${field}-error` : undefined,
      };
    },
    [clientFieldError, markClientFieldTouched]
  );
  const renderClientFieldError = useCallback(
    (field: CreditClientField) => {
      const error = clientFieldError(field);
      return error ? (
        <p id={`${field}-error`} className="mt-1.5 text-xs font-semibold text-red-600" role="alert">
          {error}
        </p>
      ) : null;
    },
    [clientFieldError]
  );
  const focusFirstInvalidClientField = useCallback(() => {
    setClientValidationAttempted(true);
    setCustomerFormRevision(value => value + 1);
    const field = clientFormValidation.firstInvalidField;

    if (!field) {
      return;
    }

    window.requestAnimationFrame(() => {
      const element = document.getElementById(field);
      element?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (element instanceof HTMLElement) {
        element.focus({ preventScroll: true });
      }
    });
  }, [clientFormValidation.firstInvalidField]);

  const otpReady = Boolean(otpVerifiedAt);
  const identityEvidenceReady =
    Boolean(contratoFotoDataUrl) &&
    Boolean(contratoCedulaFrenteDataUrl) &&
    Boolean(contratoCedulaRespaldoDataUrl);
  const dataCreditoRequiresVeriff =
    dataCreditoCreditCreationMode && Boolean(dataCreditoApproval);
  const veriffUnavailableForDataCredito =
    legacyAllowed && dataCreditoRequiresVeriff &&
    veriffConfigLoaded &&
    (!veriffConfig.configured || veriffConfig.mode === "off");
  const veriffRequired = legacyAllowed && (
    dataCreditoRequiresVeriff ||
    (veriffConfig.configured && veriffConfig.mode === "required"));
  const veriffApproved = veriffApprovalCanUnlockClient(
    veriffValidation,
    veriffExpectedDraftId,
    dataCreditoApproval?.documentNumber
  );
  const dataCreditoVeriffDocumentRejectionMessage = dataCreditoRequiresVeriff
    ? getDataCreditoVeriffDocumentRejectionMessage(
        veriffValidation,
        dataCreditoApproval?.documentNumber
      )
    : "";
  const dataCreditoVeriffDocumentRejected = Boolean(
    dataCreditoVeriffDocumentRejectionMessage
  );
  const veriffIdentityEvidenceConflict = Boolean(
    dataCreditoRequiresVeriff &&
      veriffValidation?.approved &&
      veriffValidation?.decidedAt &&
      veriffValidation.identityDocumentStatus === "conflict"
  );
  const veriffIdentityEvidenceMissing = Boolean(
    dataCreditoRequiresVeriff &&
      veriffValidation?.approved &&
      veriffValidation?.decidedAt &&
      veriffValidation.identityDocumentStatus === "missing"
  );
  const veriffIdentityEvidencePending = Boolean(veriffIdentityEvidenceMissing);
  const veriffTechnicalRetryRequired =
    veriffIdentityEvidenceConflict || veriffIdentityEvidenceMissing;
  const veriffRejected = Boolean(
    dataCreditoVeriffDocumentRejected ||
      veriffValidation?.status === "DECLINED" ||
      veriffValidation?.status === "ERROR" ||
      veriffValidation?.status === "EXPIRED" ||
      veriffValidation?.status === "ABANDONED"
  );
  const veriffHasFinalDecision = Boolean(
    veriffTechnicalRetryRequired ||
      (veriffValidation?.approved && !veriffIdentityEvidencePending) ||
      veriffValidation?.status === "DECLINED" ||
      veriffValidation?.status === "ERROR" ||
      veriffValidation?.status === "EXPIRED" ||
      veriffValidation?.status === "ABANDONED"
  );
  const veriffConnectionError = Boolean(
    veriffValidation?.status === "ERROR" ||
      (veriffInlineMessage && !veriffValidation?.sessionUrl && !veriffSubmitting)
  );
  const veriffVisualState = veriffSubmitting
    ? "generating"
    : veriffApproved
      ? "approved"
      : veriffIdentityEvidenceConflict
        ? "conflict"
      : veriffIdentityEvidenceMissing
        ? "incomplete"
      : veriffValidation?.status === "EXPIRED" ||
          veriffValidation?.status === "ABANDONED"
        ? "expired"
        : dataCreditoVeriffDocumentRejected ||
            veriffValidation?.status === "DECLINED"
          ? "rejected"
          : veriffPreparationError || veriffConnectionError
            ? "error"
            : veriffRefreshing ||
                veriffIdentityEvidencePending ||
                veriffValidation?.status === "REVIEW" ||
                veriffValidation?.status === "RESUBMISSION" ||
                Boolean(veriffValidation?.submittedAt)
              ? "processing"
              : veriffValidation?.sessionUrl
                ? "ready"
                : "pending";
  const veriffVisualLabel =
    veriffVisualState === "generating"
      ? "Generando codigo"
      : veriffVisualState === "approved"
        ? "Aprobada"
        : veriffVisualState === "conflict"
          ? "Repetir validación"
        : veriffVisualState === "incomplete"
          ? "Evidencia incompleta"
        : veriffVisualState === "expired"
          ? "Codigo vencido"
          : veriffVisualState === "rejected"
            ? "Rechazada"
            : veriffVisualState === "error"
              ? veriffPreparationError ? "Solicitud sin guardar" : "Error de conexion"
              : veriffVisualState === "processing"
                ? "Validacion en proceso"
                : veriffVisualState === "ready"
                  ? "QR generado"
                  : "Pendiente";
  const veriffCanGenerateNewQr =
    !veriffSubmitting &&
    veriffConfig.configured &&
    !veriffUnavailableForDataCredito &&
    !veriffApproved &&
    !dataCreditoVeriffDocumentRejected &&
    !veriffRetryPolicy.applicationRejected &&
    (!veriffValidation?.sessionUrl || veriffHasFinalDecision || veriffConnectionError);
  const veriffCanRegenerateQr = Boolean(
    veriffValidation?.id &&
      !veriffSubmitting &&
      !veriffApproved &&
      !dataCreditoVeriffDocumentRejected &&
      !veriffRetryPolicy.applicationRejected
  );
  const veriffQrGenerated = Boolean(veriffValidation?.sessionUrl);
  const veriffClientValidated = Boolean(
    veriffValidation?.submittedAt ||
      veriffValidation?.decidedAt ||
      veriffValidation?.status === "REVIEW" ||
      veriffValidation?.status === "RESUBMISSION" ||
      veriffValidation?.status === "APPROVED" ||
      veriffValidation?.status === "DECLINED"
  );
  const veriffQrValidityLabel = veriffValidation?.createdAt
    ? `Generado ${dateTime(veriffValidation.createdAt)}. La vigencia se actualiza con el estado de Veriff.`
    : "La vigencia del codigo se controla con el estado real de Veriff.";
  const veriffIdentityFlowEnabled = legacyAllowed && (
    dataCreditoRequiresVeriff ||
    (veriffConfig.configured && veriffConfig.mode !== "off"));
  const hideIdentityWizardStep = !legacyAllowed || veriffIdentityFlowEnabled;
  const clienteFormUnlocked = dataCreditoFlowReady;
  const showIdentityClientForm = clienteFormUnlocked;
  const identityStepReady = auco ? auco.identityApproved && !provider.waiting : legacyAllowed && (identityEvidenceReady || veriffApproved);
  const contractEvidenceReady = identityStepReady;
  const stepContratoReady =
    identityStepReady && (!veriffRequired || veriffApproved);

  useEffect(() => {
    veriffClientFormUnlockedRef.current = Boolean(
      veriffIdentityFlowEnabled && veriffApproved
    );
  }, [veriffApproved, veriffIdentityFlowEnabled]);

  useEffect(() => {
    if (veriffApproved) {
      setVeriffRegenerationConfirmOpen(false);
      setVeriffRegenerationValidationId(null);
      if (createClientMode) return;
      const reduceMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)"
      ).matches;
      const closeTimer = window.setTimeout(
        () => setIdentityValidationModalOpen(false),
        reduceMotion ? 0 : 420
      );
      return () => window.clearTimeout(closeTimer);
    }

    setIdentityClientDetailsOpen(false);
  }, [createClientMode, veriffApproved]);

  useEffect(() => {
    if (!createClientMode) return;
    if (wizardStep !== 4 || simulatorMode || deliveryMode || !legacyAllowed) {
      identityValidationEntryRef.current = null;
      setIdentityValidationModalOpen(false);
      setIdentityValidationQrVisible(false);
      setIdentityValidationHandoffRequired(false);
      return;
    }
    if (draftResumeHydrating || draftResumeLoadFailed || !veriffConfigLoaded || !draftId || !equipmentImeiConfirmed) return;
    const entryKey = String(draftId);
    if (identityValidationEntryRef.current === entryKey) return;
    identityValidationEntryRef.current = entryKey;
    setIdentityValidationQrVisible(false);
    setIdentityValidationHandoffRequired(veriffIdentityFlowEnabled && !veriffApproved);
    setIdentityValidationModalOpen(veriffIdentityFlowEnabled && !veriffApproved);
  }, [createClientMode, deliveryMode, draftId, draftResumeHydrating, draftResumeLoadFailed, legacyAllowed,
    equipmentImeiConfirmed, simulatorMode, veriffApproved, veriffConfigLoaded, veriffIdentityFlowEnabled, wizardStep]);

  const identitySignatureManagementReady = veriffApproved && (!createClientMode || (equipmentImeiConfirmed && !identityValidationHandoffRequired));

  useEffect(() => {
    if (
      createClientMode ||
      wizardStep !== 4 ||
      veriffApproved ||
      veriffRegenerationConfirmOpen ||
      draftResumeHydrating ||
      !veriffConfigLoaded
    ) {
      return;
    }

    setIdentityValidationModalOpen(true);
  }, [
    createClientMode,
    draftResumeHydrating,
    veriffApproved,
    veriffConfigLoaded,
    veriffRegenerationConfirmOpen,
    wizardStep,
  ]);

  const financialPreviewReady =
    simulationPolicyReady &&
    cuotaInicialValida &&
    saldoFinanciado > 0 &&
    plazoMesesNumero > 0 &&
    !iphoneFactorySignaturePending &&
    (!iphoneFactoryRangeActive || creditInstallmentOptions.includes(plazoMeses)) &&
    !iphoneInstallmentLimitExceeded;
  const stepEquipoReady =
    financialPreviewReady &&
    Boolean(equipoMarca.trim()) &&
    Boolean(equipoModelo.trim()) &&
    (simulatorMode || imeiValido);
  const stepTwoEquipmentFieldChecks = [
    Boolean(equipoMarca.trim()),
    Boolean(equipoModelo.trim()),
    simulatorMode || imeiValido,
    valorTotalEquipoNumero > 0,
  ];
  const stepTwoEquipmentValidCount = stepTwoEquipmentFieldChecks.filter(Boolean).length;
  const stepTwoEquipmentReady = stepTwoEquipmentValidCount === 4;
  const stepTwoPlanEquipmentReady =
    Boolean(equipoMarca.trim()) &&
    Boolean(equipoModelo.trim()) &&
    valorTotalEquipoNumero > 0;
  const stepTwoPolicyAvailable = simulatorMode
    ? simulationPolicyReady
    : !dataCreditoCreditCreationMode ||
      dataCreditoBypassed ||
      Boolean(activeDataCreditoOffer);
  const firmaSeguroFinancialCorrectionReissue = Boolean(
    firmaSeguroDraftProcess?.financialCorrectionReissue,
  );
  const signedContractEditLocked = aucoStarted ||
    !canSeeInternalPricing &&
    (firmaSeguroProcessUiState === "signed" ||
      firmaSeguroFinancialCorrectionPending ||
      firmaSeguroIdentityCorrectionPending ||
      firmaSeguroFinancialCorrectionReissue);
  const advisorSignedContractStep = aucoSigned ||
    firmaSeguroProcessUiState === "signed" &&
    !firmaSeguroRequiresFirstPaymentDateReissue &&
    !firmaSeguroIdentityCorrectionPending
      ? 5
      : 4;
  const stepTwoPlanLocked =
    !stepTwoPlanEquipmentReady ||
    !stepTwoPolicyAvailable ||
    signedContractEditLocked || firmaSeguroDraftCorrectionPending || Boolean(firmaSeguroDraftProcess?.processUuid);
  const stepTwoInitialMinimum = Math.max(
    0,
    Math.round(cuotaInicialMinimaNumero)
  );
  const stepTwoInitialMaximum = Math.max(
    0,
    Math.round(valorTotalEquipoNumero)
  );
  const stepTwoInitialRangeValue =
    stepTwoInitialMinimum <= stepTwoInitialMaximum
      ? Math.min(
          stepTwoInitialMaximum,
          Math.max(stepTwoInitialMinimum, Math.round(cuotaInicialNumero))
        )
      : stepTwoInitialMaximum;
  const stepTwoPlanSelectionValid =
    creditInstallmentOptions.length > 0 &&
    creditInstallmentOptions.includes(plazoMeses);
  const stepTwoComplete =
    stepEquipoReady &&
    stepTwoPolicyAvailable &&
    stepTwoPlanSelectionValid &&
    Boolean(fechaPrimerPago) &&
    Boolean(frecuenciaPagoCredito);
  const stepTwoOperationPending =
    creating ||
    firmaSeguroSubmitting ||
    iphoneFactorySignaturePending ||
    draftStatus === "loading" ||
    draftStatus === "saving" ||
    stepTwoContinuing;
  const stepTwoContinueDisabled =
    (firmaSeguroDraftCorrectionPending ? !/^\d{15}$/.test(imeiDigits) : !stepTwoComplete) || stepTwoOperationPending;
  const stepTwoProposalReady =
    stepTwoPlanEquipmentReady && stepTwoPolicyAvailable && financialPreviewReady;
  const contratoListo = stepClienteReady && stepContratoReady && stepEquipoReady;
  const firmaSeguroDocumentItems = [
    {
      label: "Autorización de datos",
      available: stepClienteReady && stepEquipoReady,
    },
    {
      label: "Contrato de financiación",
      available: stepClienteReady && stepEquipoReady,
    },
    {
      label: "Pagaré",
      available: stepClienteReady && stepEquipoReady,
    },
    {
      label: "Carta de instrucciones",
      available: stepClienteReady && stepEquipoReady,
    },
    {
      label: "Validación Veriff",
      available: veriffApproved,
    },
  ];
  const firmaSeguroDocumentsReady = firmaSeguroDocumentItems.every(
    (document) => document.available
  );
  const firmaSeguroProcessExists = auco ? aucoStarted : Boolean(
    firmaSeguroDraftProcess?.processUuid
  );
  const firmaSeguroProcessSigned = auco ? aucoSigned : legacyAllowed &&
    firmaSeguroProcessUiState === "signed" &&
    !firmaSeguroDraftCorrectionPending &&
    !firmaSeguroFinancialCorrectionPending &&
    !firmaSeguroIdentityCorrectionPending &&
    !firmaSeguroRequiresFirstPaymentDateReissue;
  const signedCorrectionAwaitingSignature =
    (firmaSeguroFinancialCorrectionPending ||
      firmaSeguroFinancialCorrectionReissue ||
      firmaSeguroIdentityCorrectionPending) &&
    !firmaSeguroProcessSigned;
  const signedCreditRemission = firmaSeguroProcessSigned
    ? auco?.remission || firmaSeguroDraftProcess?.remission || null
    : null;
  const creditRemissionData: CreditRemissionClosureData =
    signedCreditRemission || {
      clienteNombre,
      clienteDocumento,
      referenciaEquipo,
      valorVenta: valorTotalEquipoNumero,
      valorInicial: cuotaInicialNumero,
      numeroCuotas: amortizationPlan?.numeroCuotas ?? plazoMesesNumero,
      valorCuota: valorCuotaPactada,
      fechaPrimerPago,
      frecuenciaPago: frecuenciaPagoCredito,
    };
  const creditRemissionReady =
    !firmaSeguroProcessResolutionPending &&
    !signedCorrectionAwaitingSignature &&
    firmaSeguroProcessSigned &&
    Boolean(signedCreditRemission);
  const creditRemissionVersionKey = firmaSeguroProcessSigned
    ? [
        draftId,
        auco?.processUuid ?? firmaSeguroDraftProcess?.processUuid,
        auco?.financialTermsChecksum ?? firmaSeguroDraftProcess?.financialTermsChecksum,
      ]
        .filter(Boolean)
        .join(":")
    : "";
  const verifyCurrentRemissionVersion = async () => {
    if (draftId && auco && aucoSigned) {
      const current = await readProvider(draftId);
      if (!current?.signed || current.processUuid !== auco.processUuid ||
        current.financialTermsChecksum !== auco.financialTermsChecksum || current.revision !== auco.revision) {
        throw new Error("El contrato de AUCO cambió. Revisa la solicitud antes de imprimir.");
      }
      return;
    }
    if (!draftId || !firmaSeguroDraftProcess?.processUuid) {
      throw new Error("No hay una firma vigente para esta remisión. Actualiza la solicitud.");
    }
    const draftResult = await requestJson<CreditDraftSingleResponse>(
      `/api/creditos/borradores?id=${draftId}`,
      { timeoutMs: 20_000 },
    );
    if (!draftResult.ok || !draftResult.data?.item) {
      throw new Error("No se pudo verificar la solicitud vigente. Actualiza e intenta de nuevo.");
    }
    const currentPayload = draftResult.data.item.payload || {};
    const identityCorrectionPending =
      currentPayload.firmaSeguroIdentityCorrectionPending === true;
    setFirmaSeguroIdentityCorrectionPending(identityCorrectionPending);
    auditedIdentityCorrectionRef.current = hasAuditedCreditIdentityCorrection(currentPayload);
    if (
      identityCorrectionPending ||
      currentPayload.firmaSeguroCorrectionPending === true ||
      currentPayload.firmaSeguroClientCorrectionPending === true ||
      currentPayload.firmaSeguroFinancialCorrectionPending === true
    ) {
      setWizardStep(4);
      throw new Error("La remisión anterior fue reemplazada. Espera la nueva firma antes de imprimir.");
    }
    const signatureResult = await requestJson<FirmaSeguroResponse>(
      `/api/creditos/borradores/${draftId}/firma-seguro`,
      { timeoutMs: 20_000 },
    );
    if (!signatureResult.ok || !signatureResult.data?.ok) {
      throw new Error("No se pudo verificar la firma vigente. Actualiza e intenta de nuevo.");
    }
    const latestProcess = signatureResult.data.process || null;
    if (
      latestProcess?.processUuid !== firmaSeguroDraftProcess.processUuid ||
      resolveFirmaSeguroProcessUiState(latestProcess) !== "signed" ||
      latestProcess.requiresFirstPaymentDateReissue ||
      !latestProcess.remission
    ) {
      setFirmaSeguroDraftProcess(latestProcess);
      throw new Error("La versión de esta remisión cambió. Actualiza la solicitud antes de imprimir.");
    }
  };
  useEffect(() => {
    if (!canSeeInternalPricing || !signedCreditRemission) return;
    setSignedTermsCorrectionSale(String(signedCreditRemission.valorVenta));
    setSignedTermsCorrectionInitial(String(signedCreditRemission.valorInicial));
    setSignedTermsCorrectionInstallments(
      String(signedCreditRemission.numeroCuotas)
    );
    setSignedTermsCorrectionReason("");
  }, [
    canSeeInternalPricing,
    firmaSeguroDraftProcess?.processUuid,
    signedCreditRemission,
  ]);
  const signedTermsCorrectionInstallmentOptions = [
    ...new Set([
      ...creditInstallmentOptions.map(Number),
      Number(signedTermsCorrectionInstallments),
    ]),
  ]
    .filter((value) => Number.isSafeInteger(value) && value > 0)
    .sort((left, right) => left - right);
  const signedTermsCorrectionFinancedAmount = Math.max(
    0,
    Number(signedTermsCorrectionSale || 0) -
      Number(signedTermsCorrectionInitial || 0)
  );
  const canCorrectStepTwoInstallments = legacyAllowed &&
    createClientMode &&
    !simulatorMode &&
    canSeeInternalPricing &&
    Boolean(draftId) &&
    firmaSeguroProcessSigned &&
    Boolean(signedCreditRemission);
  const firmaSeguroProcessFailed =
    firmaSeguroProcessUiState === "error" &&
    !firmaSeguroRequiresFirstPaymentDateReissue;
  const firmaSeguroProcessSent = auco ? aucoStarted :
    !firmaSeguroRequiresFirstPaymentDateReissue &&
    (firmaSeguroProcessUiState === "waiting" || firmaSeguroProcessSigned);
  const legacyAuthorizationFrozen = Boolean(
    pendingFirmaSeguroDispatch || firmaSeguroProcessSent || firmaSeguroDraftCorrectionPending ||
      firmaSeguroFinancialCorrectionPending || firmaSeguroIdentityCorrectionPending
  );
  const legacyAuthorizationSelectionLocked = creating || firmaSeguroSubmitting || legacyAuthorizationFrozen;
  const legacyAuthorizationCanProceed = holderAuthorizationsReady || legacyAuthorizationFrozen;
  const firmaSeguroRequiresIdentityReadiness = Boolean(dataCreditoApproval || dataCreditoAssessmentId);
  const firmaSeguroIdentityReadiness = useFirmaSeguroIdentityReadiness({
    draftId, validationId: veriffValidation?.id || null, assessmentId: dataCreditoAssessmentId,
    fullName: getDataCreditoClientDisplayName(dataCreditoApproval, clienteNombre), documentNumber: clienteDocumento,
    enabled: legacyAllowed && firmaSeguroRequiresIdentityReadiness && identitySignatureManagementReady && wizardStep === 4 &&
      !firmaSeguroProcessSent && !draftResumeHydrating && !draftResumeLoadFailed,
  });
  const firmaSeguroSigningIdentityReady = !firmaSeguroRequiresIdentityReadiness || firmaSeguroProcessSent ||
    firmaSeguroIdentityReadiness.status === "ready";
  const firmaSeguroProcessIssue = firmaSeguroProcessFailed
    ? formatFirmaSeguroProcessIssue(firmaSeguroDraftProcess)
    : "";
  const stepDocumentosReady =
    firmaSeguroProcessSigned ||
    (contratoAceptado &&
      pagareAceptado &&
      cartaAceptada &&
      holderDataAccepted &&
      holderAuthorizationsReady);
  const stepSignatureReady = createClientMode
    ? firmaSeguroProcessSigned
    : stepDocumentosReady;
  const stepIdentityContractReady = !auco?.withdrawalPending && stepContratoReady && stepSignatureReady;
  const entregaSinVerificacionAutorizada = false;
  const iphoneSelfieWithDocumentReady = Boolean(iphoneSelfieCedulaDataUrl);
  const androidEnrollmentReady =
    androidEnrollment.status === "enrolled" ||
    entregaSinVerificacionAutorizada;
  const deliveryEnrollmentReady = iphoneFactory
    ? iphoneEnrollmentVerified || entregaSinVerificacionAutorizada
    : androidEnrollmentReady;
  const iphoneClosureReadiness = getCreditClosureReadiness({
    platform: currentDevicePlatform,
    enrollmentConfirmed: deliveryEnrollmentReady,
    cedulaFrenteDataUrl: contratoCedulaFrenteDataUrl,
    cedulaRespaldoDataUrl: contratoCedulaRespaldoDataUrl,
    selfieCedulaDataUrl: iphoneSelfieCedulaDataUrl,
    fotoEntregaDataUrl,
    fotoRemisionDataUrl,
  });
  const missingIphoneRequiredEvidence =
    iphoneClosureReadiness.missingEvidence;
  const iphoneDeliveryEvidenceReady =
    !missingIphoneRequiredEvidence.some(
      (key) => key === "fotoEntrega" || key === "fotoRemision"
    );
  const iphoneIdentityEvidenceReady =
    !missingIphoneRequiredEvidence.some(
      (key) =>
        key === "cedulaFrente" ||
        key === "cedulaRespaldo" ||
        key === "selfieCedula"
    );
  const iphoneRequiredEvidenceReady =
    iphoneClosureReadiness.evidenceComplete;
  const iphoneEvidenceCount = iphoneClosureReadiness.evidenceCount;
  const iphoneClosurePersisted =
    Boolean(persistedIphoneClosureFingerprint) &&
    persistedIphoneClosureFingerprint === currentIphoneClosureFingerprint;
  const iphoneEvidencePersistencePending =
    draftStatus === "saving" ||
    draftStatus === "loading" ||
    (iphoneEvidenceCount > 0 &&
      !iphoneClosurePersisted &&
      draftStatus !== "error");
  const iphoneEvidencePersistenceError = draftStatus === "error";
  const iphoneEnrollmentReady =
    iphoneFactory && iphoneClosureReadiness.enrollmentConfirmed;
  const evidenceFinalizationReady =
    iphoneRequiredEvidenceReady &&
    iphoneClosurePersisted &&
    !iphoneEvidencePersistencePending &&
    !iphoneEvidencePersistenceError;
  const iphoneFinalizationReady =
    iphoneFactory &&
    iphoneClosureReadiness.complete &&
    evidenceFinalizationReady;
  const androidFinalizationReady =
    !iphoneFactory &&
    androidEnrollmentReady &&
    Boolean(
      deliveryValidation?.status?.ready ||
        entregaSinVerificacionAutorizada
    ) &&
    evidenceFinalizationReady;
  const iphoneDeliveryVerified =
    iphoneFactory && iphoneEnrollmentReady && iphoneRequiredEvidenceReady;
  const entregaValidada = iphoneFactory
    ? iphoneFinalizationReady
    : androidFinalizationReady;
  const missingIphoneRequiredEvidenceLabels = missingIphoneRequiredEvidence.map((key) =>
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
  const missingIphoneRequiredEvidenceLabel =
    missingIphoneRequiredEvidenceLabels.length > 1
      ? `${missingIphoneRequiredEvidenceLabels.slice(0, -1).join(", ")} y ${missingIphoneRequiredEvidenceLabels[missingIphoneRequiredEvidenceLabels.length - 1]}`
      : missingIphoneRequiredEvidenceLabels[0] || "las evidencias obligatorias";
  const iphoneDeliveryPendingMessage = !iphoneEnrollmentReady
    ? "Espera la confirmacion ENROLADO CORRECTAMENTE del especialista. Despues se habilitaran las cinco fotos obligatorias."
    : !iphoneRequiredEvidenceReady
      ? "Adjunta " +
        missingIphoneRequiredEvidenceLabel +
        " antes de finalizar este credito."
      : iphoneEvidencePersistenceError
        ? "No se pudieron guardar las evidencias. Reintenta antes de finalizar este credito."
        : !iphoneClosurePersisted || iphoneEvidencePersistencePending
          ? "Espera a que las cinco evidencias queden guardadas."
          : "El enrolamiento y las evidencias estan listos.";
  const deliveryStatusLabel = iphoneFactory
    ? iphoneDeliveryVerified
      ? iphoneEnrollmentVerified
        ? "Enrolamiento y evidencias verificados"
        : "Entrega autorizada con evidencias"
      : !iphoneEnrollmentReady
        ? "Pendiente enrolamiento"
        : "Pendiente evidencias"
    : deliveryValidation?.status?.ready
      ? deliveryValidation.status.label
      : entregaSinVerificacionAutorizada
        ? "Entrega autorizada"
        : deliveryValidation?.status?.label || "Pendiente por validar";
  const deliveryStatusDetail = iphoneFactory
    ? iphoneDeliveryVerified
      ? iphoneEnrollmentVerified
        ? "El especialista confirmo ENROLADO CORRECTAMENTE y las cinco evidencias quedaron adjuntas."
        : "La excepcion administrativa autoriza el control y las cinco evidencias quedaron adjuntas."
      : !iphoneEnrollmentReady
        ? "El especialista debe terminar la prueba y confirmar ENROLADO CORRECTAMENTE. Las cinco fotos siguen siendo obligatorias."
        : "Adjunta " +
          missingIphoneRequiredEvidenceLabel +
          " para habilitar el cierre."
    : deliveryValidation?.status?.ready
      ? deliveryValidation.status.detail
      : entregaSinVerificacionAutorizada
        ? "Esta cedula tiene excepcion administrativa para entregar sin verificar dispositivo."
        : deliveryValidation?.status?.detail ||
          "Aun no se ha ejecutado la validacion final de entrega.";
  const androidDeliveryPendingMessage = !androidEnrollmentReady
    ? androidEnrollment.message
    : !deliveryValidation?.status?.ready
      ? "El equipo ya esta inscrito. Valida la entrega con Zero Touch para continuar."
      : !iphoneRequiredEvidenceReady
        ? "Adjunta " +
          missingIphoneRequiredEvidenceLabel +
          " antes de finalizar este credito."
        : iphoneEvidencePersistenceError
          ? "No se pudieron guardar las evidencias. Reintenta antes de finalizar este credito."
          : !iphoneClosurePersisted || iphoneEvidencePersistencePending
            ? "Espera a que las cinco evidencias queden guardadas."
            : "La entrega y las evidencias estan listas.";
  const deliveryPendingMessage = iphoneFactory
    ? iphoneDeliveryPendingMessage
    : androidDeliveryPendingMessage;
  const deliveryEvidenceUnlocked = iphoneFactory
    ? iphoneEnrollmentReady
    : androidEnrollmentReady;
  const deliveryRequirementReady =
    FLEXIBLE_WIZARD_FOR_TESTING ||
    (iphoneFactory ? iphoneFinalizationReady : androidFinalizationReady);
  const ventaLista =
    stepClienteReady &&
    stepEquipoReady &&
    stepIdentityContractReady &&
    deliveryRequirementReady;
  const creditClosureReady =
    ventaLista &&
    (!firmaSeguroProcessExists || firmaSeguroProcessSigned) &&
    creditRemissionReady;
  const creditClosurePendingMessage = veriffRequired && !veriffApproved
      ? "Veriff debe aprobar la identidad antes de finalizar el crédito."
      : firmaSeguroProcessResolutionPending
        ? "Espera mientras se validan la firma y los datos de cierre de la remisión."
      : signedCorrectionAwaitingSignature
        ? "Firma la nueva versión del contrato antes de generar la remisión corregida."
      : firmaSeguroProcessSigned && !signedCreditRemission
        ? "No fue posible validar los datos firmados de la remisión. Actualiza el expediente antes de finalizar."
      : !firmaSeguroProcessSigned
        ? "El contrato debe estar firmado antes de generar la remisión y finalizar el crédito."
      : deliveryPendingMessage;
  const creditClosurePendingSummary = signedCorrectionAwaitingSignature
    ? "Pendiente: firma de la nueva versión del contrato."
    : veriffRequired && !veriffApproved
      ? "Pendiente: aprobación de identidad."
      : !firmaSeguroProcessSigned
        ? "Pendiente: contrato vigente firmado."
        : !creditRemissionReady
          ? "Pendiente: validar la remisión vigente."
          : !deliveryEnrollmentReady
            ? "Pendiente: enrolamiento y evidencias."
            : iphoneEvidencePersistenceError
              ? "No se pudieron guardar las evidencias. Reintenta."
              : !evidenceFinalizationReady
                ? "Pendiente: guardar las cinco evidencias."
                : "Pendiente: validación final de entrega.";
  const paymentOverview = paymentSummary ||
    (selectedCredit
      ? {
          id: selectedCredit.id,
          folio: selectedCredit.folio,
          numeroCreditoVisible: selectedCredit.numeroCreditoVisible,
          clienteNombre: selectedCredit.clienteNombre,
          clienteDocumento: selectedCredit.clienteDocumento,
          clienteTelefono: selectedCredit.clienteTelefono,
          montoCredito: selectedCredit.montoCredito,
          cuotaInicial: selectedCredit.cuotaInicial,
          fechaProximoPago: selectedCredit.fechaProximoPago,
          referenciaPago: selectedCredit.referenciaPago,
          estado: selectedCredit.estado,
          totalAbonado: selectedCredit.totalAbonado,
          saldoPendiente: selectedCredit.saldoPendiente,
          totalRecaudado: selectedCredit.totalRecaudado,
          porcentajeRecaudado: selectedCredit.porcentajeRecaudado,
          estadoPago: selectedCredit.estadoPago,
          nextInstallment: null,
          overdueCount: selectedCredit.cuotasEnMora || 0,
          paidCount: selectedCredit.cuotasPagadas || 0,
          pendingCount: selectedCredit.cuotasPendientes || 0,
          plan: [],
          liquidacionAnticipada: selectedCredit.liquidacionAnticipada,
          abonosCount: selectedCredit.abonosCount,
          ultimoAbonoAt: selectedCredit.ultimoAbonoAt,
        }
      : null);
  const earlyPayoffSummary =
    paymentOverview?.liquidacionAnticipada ||
    selectedCredit?.liquidacionAnticipada ||
    null;
  const earlyPayoffAvailable = Boolean(earlyPayoffSummary?.disponible);
  const isEarlyPayoffMode = paymentRegisterMode === "PAYOFF";
  const payableInstallments = (paymentOverview?.plan || []).filter(
    (item) => item.saldoPendiente > 0
  );
  const paymentBlockedByAnnulment = isCreditAnnulled(
    paymentOverview?.estado || selectedCredit?.estado
  );
  const earlyPayoffUnavailableReason = paymentBlockedByAnnulment
    ? "Crédito anulado"
    : earlyPayoffSummary?.motivo || "Liquidación no disponible";
  const selectedInstallmentSet = new Set(selectedInstallmentNumbers);
  const selectedInstallmentsData = payableInstallments.filter((item) =>
    selectedInstallmentSet.has(String(item.numero))
  );
  const selectedInstallmentTotal = selectedInstallmentNumbers.reduce((sum, numero) => {
    const installment = payableInstallments.find(
      (item) => String(item.numero) === String(numero)
    );

    return sum + Math.max(0, Number(installment?.saldoPendiente || 0));
  }, 0);
  const selectedInstallmentRoundedTotal = Math.round(selectedInstallmentTotal);
  const creditPendingRoundedTotal = Math.round(
    Number(paymentOverview?.saldoPendiente ?? selectedCredit?.saldoPendiente ?? 0)
  );
  const earlyPayoffRoundedTotal = Math.round(
    Number(earlyPayoffSummary?.capitalPendiente || 0)
  );
  const paymentTargetRoundedTotal = isEarlyPayoffMode
    ? earlyPayoffRoundedTotal
    : creditPendingRoundedTotal;
  const paymentAmountToApply = Number(String(paymentValue || "").replace(/\D/g, "") || 0);
  const displayAppliedPaymentAmount=isEarlyPayoffMode?Number(earlyPayoffSummary?.capitalPendiente||0):selectedInstallmentNumbers.length?resolveSelectedPaymentAmount(paymentAmountToApply,selectedInstallmentTotal):paymentAmountToApply;
  const receivedPaymentAmount = Number(
    String(receivedPaymentValue || "").replace(/\D/g, "") || 0
  );
  const selectedInstallmentCoverageShortfall =
    selectedInstallmentNumbers.length > 0
      ? Math.max(0, selectedInstallmentRoundedTotal - paymentAmountToApply)
      : 0;
  const isPartialInstallmentPayment =
    !isEarlyPayoffMode && paymentAmountToApply > 0 && selectedInstallmentCoverageShortfall > 0;
  const paymentOverCreditAmount =
    paymentAmountToApply > 0
      ? Math.max(0, paymentAmountToApply - paymentTargetRoundedTotal)
      : 0;
  const paymentAdvanceAmount =
    selectedInstallmentNumbers.length > 0 && selectedInstallmentCoverageShortfall <= 0
      ? Math.max(
          0,
          Math.min(
            paymentAmountToApply,
            creditPendingRoundedTotal
          ) - selectedInstallmentRoundedTotal
        )
      : 0;
  const paymentChangeAmount =
    paymentAmountToApply > 0
      ? Math.max(0, receivedPaymentAmount - paymentAmountToApply)
      : 0;
  const paymentShortfallAmount =
    paymentAmountToApply > 0
      ? Math.max(0, paymentAmountToApply - receivedPaymentAmount)
      : 0;
  const paymentSubmitBlocked =
    paymentAmountToApply <= 0 ||
    (isEarlyPayoffMode && !earlyPayoffAvailable) ||
    paymentShortfallAmount > 0 ||
    paymentOverCreditAmount > 0;
  const selectedOverdueTotal = selectedInstallmentsData.reduce(
    (sum, item) =>
      sum + (item.estaEnMora ? Math.max(0, Number(item.saldoPendiente || 0)) : 0),
    0
  );
  const allPayableInstallmentsSelected =
    payableInstallments.length > 0 &&
    payableInstallments.every((item) => selectedInstallmentSet.has(String(item.numero)));
  const latestActivePayment = payments.find(
    (payment) => String(payment.estado || "").toUpperCase() !== "ANULADO"
  );
  const toggleAllPayableInstallments = (checked: boolean) => {
    if (paymentRegisterMode !== "INSTALLMENTS") {
      setPaymentRegisterMode("INSTALLMENTS");
    }

    setSelectedInstallmentNumbers(
      checked ? payableInstallments.map((item) => String(item.numero)) : []
    );
  };
  const updateSelectedInstallments = (numero: number, checked: boolean) => {
    if (paymentRegisterMode !== "INSTALLMENTS") {
      setPaymentRegisterMode("INSTALLMENTS");
    }

    const orderedNumbers = payableInstallments.map((item) => item.numero);
    const nextNumbers = checked
      ? orderedNumbers.filter((item) => item <= numero)
      : orderedNumbers.filter(
          (item) => item < numero && selectedInstallmentSet.has(String(item))
        );

    setSelectedInstallmentNumbers(nextNumbers.map(String));
  };

  const selectEarlyPayoffPayment = () => {
    if (!earlyPayoffSummary?.disponible) {
      setNotice({
        text: earlyPayoffUnavailableReason,
        tone: "red",
      });
      return;
    }

    const payoffValue = String(Math.round(earlyPayoffSummary.capitalPendiente || 0));
    setPaymentRegisterMode("PAYOFF");
    setSelectedInstallmentNumbers([]);
    setPaymentValue(payoffValue);
    setReceivedPaymentValue(payoffValue);
    setPaymentObservation("Liquidacion anticipada");
    setNotice(null);
  };

  useEffect(() => {
    if (paymentRegisterMode === "PAYOFF") {
      return;
    }

    if (!selectedInstallmentNumbers.length) {
      setPaymentValue("");
      setReceivedPaymentValue("");
      setPaymentObservation("");
      return;
    }

    const roundedSelectionTotal = String(Math.round(selectedInstallmentTotal));
    setPaymentValue(roundedSelectionTotal);
    setReceivedPaymentValue(roundedSelectionTotal);
    setPaymentObservation(
      selectedInstallmentNumbers.length === 1
        ? `Cuota ${selectedInstallmentNumbers[0]}`
        : `Cuotas ${selectedInstallmentNumbers.join(", ")}`
    );
  }, [paymentRegisterMode, selectedInstallmentNumbers, selectedInstallmentTotal]);

  const evidenceAuditTime = (value: string | null | undefined) =>
    value ? new Date(value).toLocaleString("es-CO") : "Pendiente";
  const documentDateLabel = documentRenderDate || "Pendiente";
  const documentDateTimeLabel = documentRenderDateTime || "Pendiente";
  const focusSelectedCreditPanel = () => {
    window.setTimeout(() => {
      const target = selectedCreditPanelRef.current;

      if (!target) {
        return;
      }

      const top = target.getBoundingClientRect().top + window.scrollY - 110;
      window.scrollTo({
        top: Math.max(0, top),
        behavior: "smooth",
      });
    }, 80);
  };
  const focusLookupDetailPanel = () => {
    window.setTimeout(() => {
      const target = lookupDetailPanelRef.current;

      if (!target) {
        return;
      }

      const top = target.getBoundingClientRect().top + window.scrollY - 110;
      window.scrollTo({
        top: Math.max(0, top),
        behavior: "smooth",
      });
    }, 120);
  };
  const heroEyebrow = paymentsView
    ? "Abonos y recaudo"
    : deliveryMode
      ? "Validacion de entrega"
    : simulatorMode
      ? "Simulador"
    : lookupMode
      ? "Clientes y expedientes"
      : "Fabrica de creditos";
  const heroTitle = paymentsView
    ? "Recibe cuotas y consulta cartera"
    : deliveryMode
      ? "Consulta si el equipo esta entregable"
    : simulatorMode
      ? "Simula equipo, inicial y cuotas"
    : lookupMode
      ? "Buscar cliente"
    : createClientMode
      ? "Nueva venta"
      : "Genera, inscribe y valida entrega";
  const heroDescription = paymentsView
    ? "Esta vista queda enfocada en buscar clientes, revisar saldo pendiente, registrar abonos y consultar historial de pagos sin mezclar la creacion del credito."
    : deliveryMode
      ? "Escribe numero de cedula o IMEI, consulta el credito y revisa si ya esta listo para entregar."
    : simulatorMode
      ? "Selecciona marca, modelo, precio e inicial para revisar cuotas antes de iniciar la venta."
    : lookupMode
      ? "Consulta por cédula, teléfono, número de crédito, IMEI o nombre y abre el expediente del crédito seleccionado."
    : createClientMode
      ? `${initialSeller?.nombre || "Asesor"} | ${initialSession.sedeNombre}`
      : "Genera el credito, inscribe el equipo y confirma si el dispositivo se puede entregar.";
  const searchDescription = paymentsView
    ? "Busca por cédula, teléfono, nombre, número de crédito, IMEI o deviceUid para ubicar el caso y recibir el pago de las cuotas desde esta vista separada."
    : deliveryMode
      ? "Escribe la cedula del cliente o el IMEI del equipo. Al consultar se mostrara si el credito ya esta en estado entregable."
    : lookupMode
      ? "Cédula, teléfono, nombre, número de crédito o IMEI."
      : "Busca por cédula, teléfono, nombre, número de crédito, IMEI o deviceUid para ubicar créditos existentes y revisar su estado sin salir de la fábrica.";
  const factorySteps = [
    {
      id: 1,
      label: "Cliente",
      detail: dataCreditoCreditCreationMode
        ? "DataCrédito y datos"
        : "Datos personales",
      ready: stepClienteReady,
      action: "Consulta y datos",
    },
    {
      id: 2,
      label: "Equipo",
      detail: "Seleccionar plan",
      ready: stepEquipoReady,
      action: "Equipo y cuotas",
    },
    {
      id: 3,
      label: "Identidad",
      detail: "Evidencias",
      ready: stepContratoReady,
      action: "QR y evidencias",
    },
    {
      id: 4,
      label: "Identidad y firma",
      detail: auco ? "Identidad y firma con AUCO" : provider.waiting ? "Consultando identidad y firma" : "Veriff y contrato",
      ready: stepIdentityContractReady,
      action: "Validar y firmar",
    },
    {
      id: 5,
      label: "Enrolamiento y entrega",
      detail: iphoneFactory
        ? "Analista y 5 fotos"
        : entregaSinVerificacionAutorizada
          ? "Excepcion"
          : "Zero Touch y 5 fotos",
      ready: entregaValidada,
      action: iphoneFactory
        ? "Esperar enrolamiento"
        : entregaSinVerificacionAutorizada
          ? "Entrega autorizada"
          : "Validar entrega",
    },
  ];
  const visibleFactorySteps = hideIdentityWizardStep
    ? factorySteps.filter((step) => step.id !== 3)
    : factorySteps;
  const completedFactorySteps = visibleFactorySteps.filter((step) => step.ready).length;
  const factoryProgress = Math.round((completedFactorySteps / visibleFactorySteps.length) * 100);
  const activeFactoryStep =
    visibleFactorySteps.find((step) => step.id === wizardStep) ||
    (hideIdentityWizardStep && wizardStep === 3
      ? visibleFactorySteps.find((step) => step.id === 4)
      : null) ||
    visibleFactorySteps[0];
  const activeFactoryStepNumber =
    Math.max(
      0,
      visibleFactorySteps.findIndex((step) => step.id === activeFactoryStep.id)
    ) + 1;
  const draftStatusLabel =
    draftStatus === "loading"
      ? "Cargando solicitud"
      : draftStatus === "saving"
        ? "Guardando solicitud…"
      : draftStatus === "error"
        ? draftErrorMessage || "No se pudo guardar"
        : "Completa los pasos para finalizar la venta";
  const stepTwoDraftStatusLabel =
    draftStatus === "saved"
      ? "Borrador guardado"
      : draftStatus === "saving"
        ? "Guardando borrador…"
        : draftStatus === "loading"
          ? "Cargando borrador…"
          : draftStatus === "error"
            ? draftErrorMessage || "No se pudo guardar el borrador"
            : "Cambios pendientes";
  const nextFactoryStep =
    visibleFactorySteps.find((step) => !step.ready) ||
    visibleFactorySteps[visibleFactorySteps.length - 1];
  const factoryStepRequirements: Record<
    number,
    Array<{ label: string; ready: boolean }>
  > = {
    1: [
      ...(dataCreditoApproval ? [{ label: "Nombres y apellidos", ready: Boolean(getDataCreditoClientDisplayName(dataCreditoApproval, clienteNombre).trim()) }] : [
        { label: "Nombre", ready: Boolean(clientePrimerNombre.trim()) },
        { label: "Apellido", ready: Boolean(clientePrimerApellido.trim()) },
      ]),
      { label: "Documento", ready: Boolean(clienteDocumento.trim()) },
      {
        label: "Celular (10 digitos)",
        ready: clienteTelefonoValido && !clienteTelefonoRepetido,
      },
      { label: "Correo", ready: Boolean(clienteCorreo.trim()) },
      { label: "Ubicacion", ready: Boolean(clienteDepartamento.trim() && clienteCiudad.trim()) },
      { label: "Direccion", ready: Boolean(clienteDireccion.trim()) },
      {
        label: "Referencias",
        ready: Boolean(
          referenciaFamiliar1Nombre.trim() &&
            referenciaFamiliar1Parentesco.trim() &&
            referenciaFamiliar1TelefonoValido &&
            !referenciaFamiliar1TelefonoRepetido &&
            referenciaFamiliar2Nombre.trim() &&
            referenciaFamiliar2Parentesco.trim() &&
            referenciaFamiliar2TelefonoValido &&
            !referenciaFamiliar2TelefonoRepetido
        ),
      },
    ],
    2: [
      { label: "Marca", ready: Boolean(equipoMarca.trim()) },
      { label: "Modelo", ready: Boolean(equipoModelo.trim()) },
      { label: "IMEI", ready: imeiValido },
      { label: "Precio", ready: Number(valorEquipoTotal || 0) > 0 },
      { label: "Plazo", ready: plazoMesesNumero > 0 },
      { label: "Saldo", ready: saldoFinanciado > 0 },
      ...(iphoneFactory
        ? [{ label: "Cuota iPhone", ready: !iphoneInstallmentLimitExceeded }]
        : []),
    ],
    3: [
      { label: "Selfie", ready: Boolean(contratoFotoDataUrl) },
      { label: "Cedula frente", ready: Boolean(contratoCedulaFrenteDataUrl) },
      { label: "Cedula respaldo", ready: Boolean(contratoCedulaRespaldoDataUrl) },
    ],
    4: [
      { label: auco ? "Identidad AUCO" : "Identidad Veriff", ready: auco ? identityStepReady : veriffApproved },
      { label: auco ? "Firma AUCO" : "FirmaSeguro", ready: firmaSeguroProcessSigned },
    ],
    5: [
      { label: "Cliente", ready: stepClienteReady },
      { label: "Equipo", ready: stepEquipoReady },
      ...(!hideIdentityWizardStep
        ? [{ label: "Identidad", ready: stepContratoReady }]
        : []),
      { label: "Identidad y firma", ready: stepIdentityContractReady },
      ...(iphoneFactory
        ? [
            { label: "Enrolamiento", ready: iphoneEnrollmentReady },
            { label: "CC frente", ready: Boolean(contratoCedulaFrenteDataUrl) },
            { label: "CC posterior", ready: Boolean(contratoCedulaRespaldoDataUrl) },
            { label: "Selfie con CC", ready: iphoneSelfieWithDocumentReady },
            { label: "Foto entrega", ready: Boolean(fotoEntregaDataUrl) },
            { label: "Foto remision", ready: Boolean(fotoRemisionDataUrl) },
          ]
        : [{ label: "Entrega", ready: entregaValidada }]),
    ],
  };
  const activeRequirements = factoryStepRequirements[wizardStep] || [];
  const activeCompletedCount = activeRequirements.filter((item) => item.ready).length;
  const activeCompletionPercent = activeRequirements.length
    ? Math.round((activeCompletedCount / activeRequirements.length) * 100)
    : 0;
  const activeMissingRequirements = activeRequirements.filter((item) => !item.ready);
  const showResultsPanel = paymentsView
    ? !selectedCredit || showPaymentResults
    : clientLookupMode
      ? false
    : lookupMode;
  const showCompactSearchSection = paymentsView ? showResultsPanel : showSearchSection;
  const legalDocumentationStepContent = (
    <>
      <div className="rounded-[24px] border border-[#dbe4ea] bg-[#f8fbfd] px-5 py-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
          Paquete contractual
        </p>
        <p className="mt-2 text-sm leading-6 text-slate-700">
          Estos documentos hacen parte del cierre contractual del credito:
          pagaré y carta de instrucciones.
        </p>
      </div>
      {pagarePreviewNode}
      {cartaInstructionsPreviewNode}

      <div className="rounded-[24px] border border-[#eadfcb] bg-[#fffaf2] px-5 py-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8a5a21]">
          Autorizacion independiente
        </p>
        <p className="mt-2 text-sm leading-6 text-slate-700">
          La autorizacion de tratamiento de datos personales queda separada del
          contrato, del pagare y de la carta de instrucciones.
        </p>
      </div>
      {dataAuthorizationPreviewNode}
      {false && (
      <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
          Pagare digital
        </p>
        <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
          <p className="font-black text-slate-950">PAGARE No. {pagarePreviewNumber}</p>
          <p className="mt-2">
            Yo, <span className="font-semibold">{clienteNombre || "{{nombre}}"}</span>,
            mayor de edad, identificado con cedula de ciudadania No.{" "}
            <span className="font-semibold">{clienteDocumento || "{{cedula}}"}</span>,
            actuando en nombre propio, me obligo de manera incondicional a pagar a
            la orden de:
          </p>
          <div className="mt-4">
            <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
            <p>NIT: 902052909-4</p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">
              {exactCurrency(saldoFinanciado)} (PESOS COLOMBIANOS)
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">PRIMERA – FORMA DE PAGO</p>
            <p className="mt-2">
              La obligacion sera pagada en {plazoMesesNumero || "{{cuotas}}"} cuotas{" "}
              {comercialEsCuotaPactada ? "de" : "con valor exacto de referencia de"} {exactCurrency(valorCuotaPactada)}, con
              frecuencia {frecuenciaPagoLabel.toLowerCase()}, conforme al plan pactado.
              {!comercialEsCuotaPactada ? " La ultima cuota podra ajustarse por centavos." : null}
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEGUNDA – VENCIMIENTO ANTICIPADO</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>Exigibilidad inmediata del total de la deuda.</li>
              <li>Cobro de intereses moratorios.</li>
            </ul>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">TERCERA – INTERESES</p>
            <p className="mt-2">
              Se causaran intereses de mora a la tasa maxima legal vigente.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">CUARTA – GASTOS DE COBRANZA</p>
            <p className="mt-2">
              El deudor asumira todos los gastos derivados de cobro, incluyendo
              honorarios juridicos.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">QUINTA – AUTORIZACION</p>
            <p className="mt-2">El deudor autoriza el reporte a centrales de riesgo.</p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEXTA – ESPACIOS EN BLANCO</p>
            <p className="mt-2">
              El deudor autoriza expresa e irrevocablemente a FINSER PAY S.A.S.
              para llenar los espacios en blanco del presente pagare conforme a
              las condiciones del credito otorgado.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEPTIMA – MERITO EJECUTIVO</p>
            <p className="mt-2">El presente pagare presta merito ejecutivo.</p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">LUGAR Y FECHA</p>
          <p className="mt-2">Ibague, {documentDateTimeLabel}</p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">FIRMA DEL DEUDOR</p>
            <p className="mt-2">
              Firma: {contratoFirmaDataUrl ? "Registrada" : "_________________________"}
            </p>
            <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
            <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
          </div>
        </div>
      </div>
      )}

      {false && (
      <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
          Carta de instrucciones
        </p>
        <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
          <p className="font-black text-slate-950">
            CARTA DE INSTRUCCIONES PARA DILIGENCIAMIENTO DE PAGARE EN BLANCO
          </p>
          <div className="mt-4">
            <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
            <p>NIT: 902052909-4</p>
            <p>Domicilio: Ibague - Tolima</p>
          </div>
          <p className="mt-4">
            Yo, <span className="font-semibold">{clienteNombre || "{{nombre}}"}</span>,
            identificado con cedula de ciudadania No.{" "}
            <span className="font-semibold">{clienteDocumento || "{{cedula}}"}</span>,
            actuando en nombre propio, por medio del presente documento autorizo
            expresa, previa e irrevocablemente a{" "}
            <span className="font-semibold">FINSER PAY S.A.S.</span>, para que
            diligencie el pagare firmado por mi.
          </p>
          <div className="mt-5">
            <p className="font-black text-slate-950">PRIMERA - OBJETO</p>
            <p className="mt-2">
              El pagare respalda todas las obligaciones derivadas del contrato de
              financiacion de equipo movil suscrito con FINSER PAY S.A.S.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEGUNDA - DILIGENCIAMIENTO</p>
            <p className="mt-2">
              Autorizo a FINSER PAY S.A.S. para llenar los espacios en blanco del
              pagare, incluyendo valor total, fechas, cuotas, intereses y numero
              del pagare.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">TERCERA - VALOR</p>
            <p className="mt-2">
              El valor a diligenciar correspondera al total de la obligacion
              adquirida, incluyendo capital, intereses corrientes, intereses de mora
              y gastos de cobranza.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">CUARTA - VENCIMIENTO</p>
            <p className="mt-2">
              El pagare podra ser llenado con vencimiento inmediato en caso de mora
              o incumplimiento de cualquiera de las condiciones del contrato.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">QUINTA - EXIGIBILIDAD</p>
            <p className="mt-2">
              Autorizo expresamente que, en caso de incumplimiento, el pagare sea
              exigible de manera inmediata en su totalidad.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEXTA - CESION</p>
            <p className="mt-2">
              FINSER PAY S.A.S. podra ceder el pagare a terceros sin necesidad de
              autorizacion adicional del deudor.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">SEPTIMA - COBRO</p>
            <p className="mt-2">
              Autorizo el inicio de procesos de cobro prejuridico y juridico,
              asumiendo todos los costos derivados.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">OCTAVA - ACEPTACION</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>He firmado el pagare de manera libre y voluntaria.</li>
              <li>Conozco y acepto el contenido de esta carta de instrucciones.</li>
              <li>Entiendo las consecuencias legales del incumplimiento.</li>
            </ul>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">NOVENA - VALIDEZ DIGITAL</p>
            <p className="mt-2">
              El presente documento se firma mediante mecanismos electronicos, con
              plena validez juridica conforme a la legislacion colombiana.
            </p>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">DECIMA - PRUEBA</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>Firma digital</li>
              <li>Registro fotografico</li>
              <li>Datos tecnicos (fecha, hora, IP, dispositivo)</li>
            </ul>
          </div>
          <div className="mt-5">
            <p className="font-black text-slate-950">FIRMA DEL DEUDOR</p>
            <p className="mt-2">
              Firma: {contratoFirmaDataUrl ? "Registrada" : "{{firma_digital}}"}
            </p>
            <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
            <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
          <p>Fecha: {documentDateTimeLabel}</p>
          </div>
        </div>
      </div>
      )}

      <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
          Checklist legal
        </p>
        <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {[
            { label: "Cliente", ready: stepClienteReady },
            { label: "Equipo", ready: stepEquipoReady },
            { label: "Contrato", ready: stepContratoReady },
            { label: "Pagare", ready: pagareAceptado },
          ].map(({ label, ready }) => (
            <div
              key={label}
              className={[
                "rounded-2xl border px-4 py-4 text-sm font-semibold",
                ready
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                  : "border-amber-200 bg-amber-50 text-amber-700",
              ].join(" ")}
            >
              {label}: {ready ? "OK" : "Pendiente"}
            </div>
          ))}
        </div>
        <div className="mt-5 flex items-start gap-3 rounded-[20px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-3">
          <input
            id="pagare-aceptado-wizard"
            type="checkbox"
            checked={pagareAceptado}
            onChange={(event) => setPagareAceptado(event.target.checked)}
            className="mt-1 h-4 w-4 rounded border-slate-300 text-slate-950 focus:ring-slate-300"
          />
          <label
            htmlFor="pagare-aceptado-wizard"
            className="text-sm leading-6 text-slate-700"
          >
            Confirmo que el cliente acepto el pagare digital y la carta de instrucciones.
          </label>
        </div>
      </div>
    </>
  );

  const loadEquipmentCatalog = async () => {
    try {
      const params = canAdmin ? "?includeInactive=true" : "";
      const result = await requestJson<EquipmentCatalogResponse>(
        `/api/creditos/catalogo-equipos${params}`
      );

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudo cargar el catalogo de equipos");
      }

      setEquipmentCatalog(result.data.items || []);
    } catch (error) {
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo cargar el catalogo de equipos",
        tone: "red",
      });
    }
  };

  const applyCreditSettings = (
    nextSettingsInput: CreditSettings,
    nextGlobalSettingsInput: CreditSettings | null,
    documentValue: string,
    preservedTerms?: {
      plazoMeses: string;
      fechaPrimerPago: string;
      frecuenciaPago: string;
      fianzaPorcentaje: string;
      policyControlled?: boolean;
      restoringDraft?: boolean;
    } | null
  ) => {
    if (preservedTerms?.restoringDraft) {
      cancelPendingDraftAutosave(true);
      applyingDraftRef.current = true;
    }

    const nextMaxInstallments = normalizeCreditInstallmentLimit(
      nextSettingsInput.plazoMaximoCuotas
    );
    const nextIphoneMaxInstallments = normalizeCreditInstallmentLimit(
      nextSettingsInput.iphonePlazoMaximoCuotas ?? IPHONE_MAX_CREDIT_INSTALLMENTS,
      IPHONE_MAX_CREDIT_INSTALLMENTS
    );
    const configuredFrequency = normalizePaymentFrequency(
      nextSettingsInput.frecuenciaPago
    );
    const nextFrequency = preservedTerms?.frecuenciaPago
      ? normalizePaymentFrequency(preservedTerms.frecuenciaPago)
      : configuredFrequency;
    const nextSettings = {
      ...nextSettingsInput,
      fianzaCuotaPorcentaje:
        nextSettingsInput.fianzaCuotaPorcentaje ??
        DEFAULT_INSTALLMENT_SURETY_PERCENTAGE,
      seguroCuotaPorcentaje:
        nextSettingsInput.seguroCuotaPorcentaje ??
        DEFAULT_INSTALLMENT_INSURANCE_PERCENTAGE,
      iphoneCuotaInicialPorcentaje:
        nextSettingsInput.iphoneCuotaInicialPorcentaje ??
        IPHONE_INITIAL_PAYMENT_PERCENTAGE,
      plazoMaximoCuotas: nextMaxInstallments,
      plazoCuotas: normalizeCreditInstallments(
        nextSettingsInput.plazoCuotas,
        DEFAULT_CREDIT_INSTALLMENTS,
        nextMaxInstallments
      ),
      iphonePlazoMaximoCuotas: nextIphoneMaxInstallments,
      iphonePlazoCuotas: normalizeCreditInstallments(
        nextSettingsInput.iphonePlazoCuotas ?? nextSettingsInput.plazoCuotas,
        IPHONE_DEFAULT_CREDIT_INSTALLMENTS,
        nextIphoneMaxInstallments
      ),
      iphoneTopeFinanciado: normalizeMoneyLimit(
        nextSettingsInput.iphoneTopeFinanciado,
        IPHONE_MAX_FINANCED_AMOUNT
      ),
      iphoneTopeCuota: normalizeMoneyLimit(
        nextSettingsInput.iphoneTopeCuota,
        IPHONE_MAX_INSTALLMENT_VALUE
      ),
      frecuenciaPago: nextFrequency,
    };

    setCreditSettings(nextSettings);
    setGlobalCreditSettings(nextGlobalSettingsInput || nextSettingsInput);
    setCreditSettingsDocument(documentValue);
    setTasaInteresEa(String(nextSettings.tasaInteresEa));
    setFianzaPorcentaje(
      preservedTerms?.fianzaPorcentaje || String(nextSettings.fianzaPorcentaje)
    );
    if (!simulatorMode && !iphonePlanDefaultsLockedRef.current) {
      const restoredInstallments = preservedTerms?.plazoMeses
        ? normalizeCreditInstallments(
            preservedTerms.plazoMeses,
            nextSettings.plazoCuotas,
            preservedTerms.policyControlled
              ? MAX_CREDIT_INSTALLMENTS
              : iphoneFactory
                ? nextIphoneMaxInstallments
                : nextMaxInstallments
          )
        : iphoneFactory
          ? nextSettings.iphonePlazoCuotas
          : nextSettings.plazoCuotas;
      setPlazoMeses(String(restoredInstallments));
      setFechaPrimerPago(
        preservedTerms?.fechaPrimerPago || getDefaultFirstPaymentDate(new Date(), nextFrequency)
      );
    }
  };

  const loadCreditSettings = async (documentValue = "") => {
    const requestGeneration = ++creditSettingsRequestGenerationRef.current;
    try {
      const normalizedDocument = documentValue.replace(/\D/g, "");
      setDataCreditoManualCreditLimit(null);
      const params = new URLSearchParams({
        platform: iphoneFactory ? "IPHONE" : "ANDROID",
      });

      const endpoint = `/api/creditos/configuracion?${params.toString()}`;
      const manualCreditLimitRequest =
        !simulatorMode && normalizedDocument
          ? requestJson<ManualCreditLimitLookupResponse>(
              "/api/creditos/configuracion/cupo-manual",
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  documentNumber: normalizedDocument,
                }),
              }
            )
          : Promise.resolve(null);
      const [result, manualCreditLimitResult] = await Promise.all([
        requestJson<CreditSettingsResponse>(endpoint),
        manualCreditLimitRequest,
      ]);

      if (requestGeneration !== creditSettingsRequestGenerationRef.current) {
        return;
      }

      if (!result.ok || !result.data.settings) {
        throw new Error(
          result.data?.error || "No se pudo cargar la configuracion del credito"
        );
      }

      if (manualCreditLimitResult && !manualCreditLimitResult.ok) {
        throw new Error(
          manualCreditLimitResult.data?.error ||
            "No se pudo consultar el cupo manual"
        );
      }

      const manualCreditLimit =
        manualCreditLimitResult?.data.manualCreditLimit;
      setDataCreditoManualCreditLimit(
        !simulatorMode &&
          normalizedDocument &&
          manualCreditLimit &&
          Number.isSafeInteger(manualCreditLimit.maxFinancedAmount) &&
          manualCreditLimit.maxFinancedAmount > 0
          ? {
              ...manualCreditLimit,
              documentNumber: normalizedDocument,
            }
          : null
      );

      const pendingDraftTerms =
        pendingDraftFinancialTermsRef.current?.documento === normalizedDocument
          ? pendingDraftFinancialTermsRef.current
          : null;
      const baseSettings = result.data.globalSettings || result.data.settings;
      applyCreditSettings(
        baseSettings,
        baseSettings,
        normalizedDocument,
        pendingDraftTerms
      );
      if (pendingDraftTerms) {
        pendingDraftFinancialTermsRef.current = null;
      }
    } catch (error) {
      if (requestGeneration !== creditSettingsRequestGenerationRef.current) {
        return;
      }
      setDataCreditoManualCreditLimit(null);
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo cargar la configuracion del credito",
        tone: "red",
      });
    }
  };

  const applyEquipmentCatalogItem = (item: EquipmentCatalogItem) => {
    if (!isEquipmentCatalogItemAllowedForPlatform(item, currentDevicePlatform)) {
      setNotice({
        text: iphoneFactory
          ? "En iPhone solo puedes seleccionar equipos de marca IPHONE."
          : "En Android no puedes seleccionar equipos de marca IPHONE.",
        tone: "red",
      });
      return;
    }

    const previousCatalogBase = selectedEquipmentCatalogItem?.precioBaseVenta || 0;
    const currentEquipmentValue = Number(valorEquipoTotal || 0);

    setEquipoMarca(item.marca);
    setEquipoModelo(item.modelo);
    setRestoredEquipmentCatalogId(item.id);

    if (simulatorMode && canAdmin) {
      setValorEquipoTotal(item.precioBaseVenta > 0 ? String(Math.round(item.precioBaseVenta)) : "");
      return;
    }

    if (
      previousCatalogBase > 0 &&
      currentEquipmentValue === Math.round(previousCatalogBase)
    ) {
      setValorEquipoTotal("");
    }
  };

  const handleCuotaInicialBlur = () => {
    if (!valorTotalEquipoNumero) {
      setCuotaInicial("");
      return;
    }

    const normalizedInitial = Math.max(
      cuotaInicialMinimaNumero,
      Math.min(cuotaInicialNumero, valorTotalEquipoNumero)
    );

    setCuotaInicial(String(Math.round(normalizedInitial)));
  };

  const handleSimulatorInitialPaymentPercentageChange = (percentage: number) => {
    const nextPercentage = SIMULATOR_INITIAL_PAYMENT_PERCENTAGES.find((value) => value === percentage);
    if (nextPercentage === undefined || nextPercentage === simulatorInitialPaymentPercentage) return;
    setSimulatorInitialPaymentPercentage(nextPercentage);
    setCuotaInicial("");
    setSimulatorPlanResetGeneration((current) => current + 1);
  };

  const loadCredits = async (
    preserveSelected = true,
    searchValue = activeSearch,
    creditIdFromLink: number | null = null,
  ) => {
    try {
      setLoadingList(true);
      const trimmedSearch = searchValue.trim();
      const preferredCreditId = creditIdFromLink ?? (preserveSelected ? selectedId : null);
      const exactDossierLookup = embeddedClientLookup && !trimmedSearch;
      const requestedCreditId = paymentsView || exactDossierLookup ? preferredCreditId : null;

      if (!canSearchCreditsInCurrentView) {
        setActiveSearch("");
        setCredits([]);
        setSelectedId(null);
        setShowLookupDetail(false);
        return;
      }

      if (lookupMode && !trimmedSearch && !requestedCreditId) {
        setActiveSearch("");
        setCredits([]);
        setSelectedId(null);
        setShowSearchResults(true);
        setShowLookupDetail(false);
        return;
      }

      if (paymentsView && !trimmedSearch && !requestedCreditId) {
        setActiveSearch("");
        setCredits([]);
        setShowPaymentResults(true);
        return;
      }

      const params = new URLSearchParams({
        take: paymentsView ? "50" : "24",
      });

      if (paymentsView) {
        params.set("mode", "payments");
      }

      if (trimmedSearch) {
        params.set("search", trimmedSearch);
      }

      if (requestedCreditId) {
        params.set("id", String(requestedCreditId));
      }

      const result = await requestJson<CreditListResponse>(`/api/creditos?${params.toString()}`);

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudieron cargar los creditos");
      }

      setActiveSearch(trimmedSearch);
      setCredits(result.data.items);
      let nextSelectedId: number | null = null;

      if (
        preferredCreditId &&
        result.data.items.some((item) => item.id === preferredCreditId)
      ) {
        nextSelectedId = preferredCreditId;
      } else if (paymentsView) {
        nextSelectedId =
          trimmedSearch && result.data.items.length === 1
            ? result.data.items[0]?.id || null
            : null;
      } else if (lookupMode) {
        nextSelectedId =
          trimmedSearch && result.data.items.length === 1
            ? result.data.items[0]?.id || null
            : null;
      } else {
        nextSelectedId = result.data.items[0]?.id || null;
      }

      setSelectedId(nextSelectedId);

      if (paymentsView) {
        setShowPaymentResults(nextSelectedId === null);
      }

      if (lookupMode) {
        setShowSearchResults(nextSelectedId === null);
        setShowLookupDetail(clientLookupMode ? false : nextSelectedId !== null);
        if (nextSelectedId !== null) {
          focusSelectedCreditPanel();
        }
        if (requestedCreditId && !nextSelectedId) {
          setNotice({ text: "No pudimos abrir el expediente solicitado.", tone: "red" });
        }
      }
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudieron cargar los creditos",
        tone: "red",
      });
    } finally {
      setLoadingList(false);
    }
  };

  const loadVeriffConfig = useCallback(async () => {
    setVeriffConfigLoaded(false);
    setVeriffConfigLoadFailed(false);

    try {
      const result = await requestJson<VeriffResponse>("/api/creditos/veriff");
      if (!result.ok || !result.data?.veriff) {
        throw new Error(result.data?.error || "No se pudo consultar Veriff");
      }
      setVeriffConfig(result.data.veriff);
    } catch {
      setVeriffConfigLoadFailed(true);
    } finally {
      setVeriffConfigLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadEquipmentCatalog();
    void loadCreditSettings();
    void loadVeriffConfig();
  }, [loadVeriffConfig]);

  useEffect(() => {
    if (!simulatorMode) {
      setDataCreditoSimulation(null);
      setDataCreditoSimulationStatus("idle");
      setDataCreditoSimulationMessage("");
      return;
    }

    const controller = new AbortController();
    setDataCreditoSimulation(null);
    setDataCreditoSimulationStatus("loading");
    setDataCreditoSimulationMessage("");

    const loadDataCreditoSimulation = async () => {
      try {
        const params = new URLSearchParams();
        params.set("purpose", "simulation");
        params.set("platform", dataCreditoPlatform);
        const result = await requestJson<DataCreditoPolicySimulationResponse>(
          `/api/creditos/datacredito/politica?${params.toString()}`,
          { signal: controller.signal }
        );
        if (controller.signal.aborted) return;

        if (!result.ok) {
          throw new Error(
            result.data?.error || "No se pudieron consultar los parámetros generales."
          );
        }

        const simulation = result.data?.simulation;
        if (
          !simulation ||
          simulation.simulationOnly !== true ||
          simulation.platform !== dataCreditoPlatform ||
          simulation.kind !== "GENERAL_CREDIT_SETTINGS" ||
          !simulation.settings || !simulation.globalSettings
        ) {
          setDataCreditoSimulationStatus("unavailable");
          setDataCreditoSimulationMessage(
            "La simulación no está configurada para esta plataforma."
          );
          return;
        }

        setDataCreditoSimulation(simulation);
        setDataCreditoSimulationStatus("ready");
      } catch (error) {
        if (controller.signal.aborted || (error as { name?: string })?.name === "AbortError") {
          return;
        }
        setDataCreditoSimulation(null);
        setDataCreditoSimulationStatus("error");
        setDataCreditoSimulationMessage(
          "No se pudo cargar la configuración del simulador."
        );
      }
    };

    void loadDataCreditoSimulation();
    return () => controller.abort();
  }, [dataCreditoPlatform, simulatorMode]);

  useEffect(() => {
    if (!simulatorGeneralSettings) {
      return;
    }

    const installmentCount = normalizeCreditInstallments(
      simulatorGeneralSettings.settings.plazoCuotas,
      DEFAULT_CREDIT_INSTALLMENTS,
      simulatorGeneralSettings.settings.plazoMaximoCuotas
    );
    setPlazoMeses(String(installmentCount));
  }, [simulatorGeneralSettings, simulatorPlanResetGeneration]);

  useEffect(() => {
    if (
      !stepTwoPlanEquipmentReady ||
      !iphoneFactory ||
      iphoneFactoryTermsLocked ||
      creditInstallmentOptions.length === 0 ||
      (!simulatorMode && !activeDataCreditoOffer) ||
      creditInstallmentOptions.includes(plazoMeses)
    ) {
      return;
    }

    setPlazoMeses(creditInstallmentOptions[0]);
  }, [
    creditInstallmentOptions,
    activeDataCreditoOffer,
    iphoneFactory,
    iphoneFactoryTermsLocked,
    plazoMeses,
    simulatorMode,
    stepTwoPlanEquipmentReady,
  ]);

  useEffect(() => {
    if (!activeEquipmentCatalog.length || !equipoMarca.trim()) {
      return;
    }

    if (
      isEquipmentCatalogItemAllowedForPlatform(
        { marca: equipoMarca },
        currentDevicePlatform
      )
    ) {
      return;
    }

    setEquipoMarca("");
    setEquipoModelo("");
    setRestoredEquipmentCatalogId(null);
  }, [activeEquipmentCatalog.length, currentDevicePlatform, equipoMarca]);

  useEffect(() => {
    const normalizedDocument = clienteDocumento.replace(/\D/g, "");
    const targetDocument = normalizedDocument.length >= 5 ? normalizedDocument : "";

    if (targetDocument === creditSettingsDocument) {
      return;
    }

    const timer = window.setTimeout(() => {
      void loadCreditSettings(targetDocument);
    }, 250);

    return () => window.clearTimeout(timer);
  }, [clienteDocumento, creditSettingsDocument]);

  useEffect(() => {
    const normalizedDocument = clienteDocumento.replace(/\D/g, "");
    const targetDocument = normalizedDocument.length >= 5 ? normalizedDocument : "";

    void loadCreditSettings(targetDocument);
  }, [iphoneFactory]);

  useEffect(() => {
    if (simulatorMode) {
      setWizardStep(2);
    }
  }, [simulatorMode]);

  useEffect(() => {
    if (hideIdentityWizardStep && wizardStep === 3) {
      setWizardStep(4);
    }
  }, [hideIdentityWizardStep, wizardStep]);

  useEffect(() => {
    if (!canSearchCreditsInCurrentView) {
      setLoadingList(false);
      return;
    }

    void loadCredits(Boolean(initialSelectedId), normalizedInitialSearch, initialSelectedId);
  }, [
    canSearchCreditsInCurrentView,
    initialSelectedId,
    normalizedInitialSearch,
  ]);

  useEffect(() => {
    if (!selectedCredit) {
      setPayments([]);
      setPaymentSummary(null);
      return;
    }

    if (clientLookupMode) {
      setClientDossierTab("summary");
      setShowCreditManagement(false);
    }

    setNextDueDate(dateOnly(selectedCredit.fechaProximoPago));
    setPlanAdjustmentReason("");
    setPlanInstallments(String(selectedCredit.plazoMeses || DEFAULT_CREDIT_INSTALLMENTS));
    setPlanFrequency(selectedCredit.frecuenciaPago || DEFAULT_PAYMENT_FREQUENCY);
    setPlanFirstPaymentDate(
      dateOnly(selectedCredit.fechaPrimerPago || selectedCredit.fechaProximoPago)
    );
    setObservacionAdmin(selectedCredit.observacionAdmin || "");
  }, [clientLookupMode, selectedCredit?.id]);

  useEffect(() => {
    if (dataCreditoFullNameOnly) {
      setClienteNombre(getDataCreditoClientDisplayName(dataCreditoApproval));
      return;
    }
    const preserved = preservedCanonicalClientNameRef.current;
    if (
      preserved &&
      preserved.firstNames === clientePrimerNombre &&
      preserved.firstSurname === clientePrimerApellido &&
      preserved.secondSurname === clienteSegundoApellido
    ) {
      setClienteNombre(preserved.fullName);
      return;
    }
    preservedCanonicalClientNameRef.current = null;
    const nextFullName = composeCreditClientName({
      firstNames: clientePrimerNombre,
      firstSurname: clientePrimerApellido,
      secondSurname: clienteSegundoApellido,
    });

    setClienteNombre(nextFullName);
  }, [clientePrimerNombre, clientePrimerApellido, clienteSegundoApellido, dataCreditoApproval, dataCreditoFullNameOnly]);

  useEffect(() => {
    if (simulatorMode && !simulationPolicyReady) return;
    setCuotaInicial((currentValue) => {
      if (!valorTotalEquipoNumero && currentValue) {
        return currentValue;
      }

      return resolveInitialPaymentAfterMinimumRefresh({
        currentValue,
        totalValue: valorEquipoTotal,
        minimumValue: cuotaInicialMinimaNumero,
        preserveCurrent: draftResumeHydrating || firmaSeguroProcessExists || iphoneFactorySignaturePending,
      });
    });
  }, [
    cuotaInicialMinimaNumero,
    draftResumeHydrating,
    firmaSeguroProcessExists,
    iphoneFactorySignaturePending,
    simulationPolicyReady,
    simulatorPlanResetGeneration,
    simulatorMode,
    valorEquipoTotal,
  ]);

  useEffect(() => {
    if (!paymentsView) {
      return;
    }

    if (!selectedCredit) {
      setShowPaymentResults(true);
      setPaymentsTab("pay");
      setPaymentRegisterMode("INSTALLMENTS");
      return;
    }

    setShowPaymentResults(false);
    setPaymentsTab("pay");
    setPaymentRegisterMode("INSTALLMENTS");
  }, [paymentsView, selectedCredit?.id]);

  useEffect(() => {
    if (!lookupMode) {
      return;
    }

    if (!selectedCredit) {
      setShowSearchResults(true);
    }
  }, [lookupMode, selectedCredit?.id]);

  useEffect(() => {
    const nextIdentity = deliveryEvidenceDeviceIdentity({
      platform: currentDevicePlatform,
      brand: equipoMarca,
      model: equipoModelo,
      imei,
    });

    if (deliveryEvidenceDeviceIdentityRef.current === nextIdentity) {
      return;
    }

    deliveryEvidenceDeviceIdentityRef.current = nextIdentity;
    cancelPendingDraftAutosave(true);

    if (applyingDraftRef.current) {
      return;
    }

    setDeliveryValidation(null);
    setAndroidEnrollment(EMPTY_ANDROID_ENROLLMENT_STATE);
    androidAutoEnrollmentKeyRef.current = "";
    setIphoneEnrollmentVerified(false);
    setIphoneEnrollmentConfirmedAt("");
    setIphoneEnrollmentReview(null);
    iphoneEnrollmentReviewIdRef.current = "";
    setPersistedIphoneClosureFingerprint("");
    setFotoEntregaDataUrl("");
    setFotoEntregaAudit(null);
    setFotoRemisionDataUrl("");
    setFotoRemisionAudit(null);
  }, [
    cancelPendingDraftAutosave,
    currentDevicePlatform,
    equipoMarca,
    equipoModelo,
    imei,
  ]);

  useEffect(() => {
    const nextIdentity = identityEvidenceClientIdentity({
      document: clienteDocumento,
      firstName: clientePrimerNombre,
      lastName: clientePrimerApellido,
      secondSurname: clienteSegundoApellido,
      birthDate: clienteFechaNacimiento,
      issueDate: clienteFechaExpedicion,
    });

    if (identityEvidenceClientIdentityRef.current === nextIdentity) {
      return;
    }

    identityEvidenceClientIdentityRef.current = nextIdentity;
    cancelPendingDraftAutosave();

    if (applyingDraftRef.current) {
      return;
    }

    setContratoFotoDataUrl("");
    setContratoFotoAudit(null);
    setIphoneSelfieCedulaDataUrl("");
    setIphoneSelfieCedulaAudit(null);
    setContratoCedulaFrenteDataUrl("");
    setContratoCedulaFrenteAudit(null);
    setContratoCedulaRespaldoDataUrl("");
    setContratoCedulaRespaldoAudit(null);
  }, [
    cancelPendingDraftAutosave,
    clienteDocumento,
    clienteFechaExpedicion,
    clienteFechaNacimiento,
    clientePrimerApellido,
    clientePrimerNombre,
    clienteSegundoApellido,
  ]);

  const loadPayments = async (creditId: number) => {
    try {
      setLoadingPayments(true);
      const result = await requestJson<CreditPaymentsResponse>(
        `/api/creditos/${creditId}/abonos`
      );

      if (!result.ok) {
        throw new Error(
          result.data?.error || "No se pudieron cargar los abonos del credito"
        );
      }

      setPayments(result.data.items);
      setPaymentSummary(result.data.credito);
      setPaymentRegisterMode("INSTALLMENTS");
      if (isCreditAnnulled(result.data.credito.estado)) {
        setSelectedInstallmentNumbers([]);
        setPaymentValue("");
        setReceivedPaymentValue("");
        return;
      }

      const nextInstallment = result.data.credito.nextInstallment;
      if (nextInstallment?.saldoPendiente && nextInstallment.saldoPendiente > 0) {
        const nextInstallmentValue = String(Math.round(nextInstallment.saldoPendiente));
        setSelectedInstallmentNumbers([String(nextInstallment.numero)]);
        setPaymentValue(nextInstallmentValue);
        setReceivedPaymentValue(nextInstallmentValue);
      } else {
        setSelectedInstallmentNumbers([]);
        setPaymentValue("");
        setReceivedPaymentValue("");
      }
    } catch (error) {
      setPayments([]);
      setPaymentSummary(null);
      setPaymentRegisterMode("INSTALLMENTS");
      setSelectedInstallmentNumbers([]);
      setPaymentValue("");
      setReceivedPaymentValue("");
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudieron cargar los abonos del credito",
        tone: "red",
      });
    } finally {
      setLoadingPayments(false);
    }
  };

  useEffect(() => {
    if (!selectedCredit?.id) {
      return;
    }

    void loadPayments(selectedCredit.id);
  }, [selectedCredit?.id]);

  const processEvidenceDataUrl = async (
    originalDataUrl: string,
    onSuccess: (value: string) => void,
    successMessage: string,
    onAudit?: (value: EvidenceAudit | null) => void,
    source: EvidenceAudit["source"] = "upload",
    mode: EvidenceProcessingMode = "default"
  ) => {
    try {
      const deliveryEvidenceMode =
        mode === "delivery" || mode === "remission";
      const maxDataUrlLength = deliveryEvidenceMode
        ? MAX_DELIVERY_EVIDENCE_DATA_URL_LENGTH
        : MAX_IMAGE_DATA_URL_LENGTH;
      let compressedDataUrl =
        mode === "document"
          ? await compressImageDataUrl(originalDataUrl, 2200, 0.94)
          : mode === "remission"
            ? await compressImageDataUrl(originalDataUrl, 1600, 0.86)
            : mode === "delivery"
              ? await compressImageDataUrl(originalDataUrl, 1280, 0.82)
              : await compressImageDataUrl(originalDataUrl, 960, 0.78);

      if (deliveryEvidenceMode && compressedDataUrl.length > maxDataUrlLength) {
        compressedDataUrl = await compressImageDataUrl(
          originalDataUrl,
          mode === "remission" ? 1400 : 1080,
          mode === "remission" ? 0.78 : 0.72
        );
      }

      if (compressedDataUrl.length > maxDataUrlLength) {
        throw new Error(
          "La imagen sigue siendo demasiado pesada. Usa una foto de menor resolucion."
        );
      }

      onSuccess(compressedDataUrl);
      onAudit?.({
        capturedAt: new Date().toISOString(),
        source,
      });
      setNotice({
        text: successMessage,
        tone: "emerald",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo procesar la foto",
        tone: "red",
      });
    }
  };

  const captureContractPhoto = async (
    event: ChangeEvent<HTMLInputElement>,
    onSuccess: (value: string) => void = setContratoFotoDataUrl,
    successMessage = "Foto del cliente cargada para el contrato.",
    onAudit?: (value: EvidenceAudit | null) => void,
    mode: EvidenceProcessingMode = "default"
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    try {
      const normalizedFile = await normalizeImageFile(file);
      const normalizedType = String(normalizedFile.type || "").toLowerCase();

      if (
        normalizedType &&
        !/^image\/(jpe?g|png|webp)$/i.test(normalizedType)
      ) {
        throw new Error("Selecciona una imagen JPG, PNG, WEBP, HEIC o HEIF.");
      }

      const originalDataUrl = await readFileAsDataUrl(normalizedFile);
      await processEvidenceDataUrl(
        originalDataUrl,
        onSuccess,
        successMessage,
        onAudit,
        "upload",
        mode
      );
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo leer la imagen",
        tone: "red",
      });
    }
  };

  const captureApprovalVideo = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";

    if (!file) {
      return;
    }

    try {
      let durationSeconds: number | undefined;

      try {
        const measuredDuration = await readVideoDuration(file);
        if (Number.isFinite(measuredDuration) && measuredDuration > 0) {
          durationSeconds = Math.max(1, Math.round(measuredDuration));
        }
      } catch {
        durationSeconds = undefined;
      }

      const dataUrl = ensureVideoDataUrl(await readFileAsDataUrl(file), file);
      setContratoVideoAprobacionDataUrl(dataUrl);
      setContratoVideoAprobacionAudit({
        capturedAt: new Date().toISOString(),
        source: "upload",
        durationSeconds,
      });
      setNotice({
        text: "Video de aprobacion cargado correctamente.",
        tone: "emerald",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo cargar el video.",
        tone: "red",
      });
    }
  };

  const handleCameraCaptureWithAudit = async (
    value: string,
    slot: CaptureSlot,
    audit?: Partial<EvidenceAudit>
  ) => {
    if (slot === "video-aprobacion") {
      try {
        setContratoVideoAprobacionDataUrl(ensureVideoDataUrl(value));
        setContratoVideoAprobacionAudit({
          capturedAt: audit?.capturedAt || new Date().toISOString(),
          source: audit?.source === "upload" ? "upload" : "camera",
          durationSeconds:
            audit?.durationSeconds && audit.durationSeconds > 0
              ? audit.durationSeconds
              : undefined,
        });
        setNotice({
          text: "Video de aprobacion capturado correctamente.",
          tone: "emerald",
        });
      } catch (error) {
        setNotice({
          text: error instanceof Error ? error.message : "No se pudo procesar el video.",
          tone: "red",
        });
      }
      return;
    }

    if (slot === "selfie" || slot === "selfie-cedula") {
      await processEvidenceDataUrl(
        value,
        slot === "selfie-cedula" ? setIphoneSelfieCedulaDataUrl : setContratoFotoDataUrl,
        slot === "selfie-cedula"
          ? "Selfie con la cedula en mano capturada correctamente."
          : "Selfie del cliente anexada al contrato.",
        slot === "selfie-cedula" ? setIphoneSelfieCedulaAudit : setContratoFotoAudit,
        "camera",
        "default"
      );
      return;
    }

    if (slot === "foto-entrega") {
      await processEvidenceDataUrl(
        value,
        setFotoEntregaDataUrl,
        "Foto de entrega capturada correctamente.",
        setFotoEntregaAudit,
        "camera",
        "delivery"
      );
      return;
    }

    if (slot === "foto-remision") {
      await processEvidenceDataUrl(
        value,
        setFotoRemisionDataUrl,
        "Foto de remision capturada correctamente.",
        setFotoRemisionAudit,
        "camera",
        "remission"
      );
      return;
    }

    if (slot === "cedula-frente") {
      await processEvidenceDataUrl(
        value,
        setContratoCedulaFrenteDataUrl,
        "Frente de la cedula capturado correctamente.",
        setContratoCedulaFrenteAudit,
        "camera",
        "document"
      );
      return;
    }

    await processEvidenceDataUrl(
      value,
      setContratoCedulaRespaldoDataUrl,
      "Respaldo de la cedula capturado correctamente.",
      setContratoCedulaRespaldoAudit,
      "camera",
      "document"
    );
  };

  const applyMobileCaptureEvidence = (
    session: MobileCaptureSession,
    showSuccessNotice = false
  ) => {
    const updateMarker = session.updatedAt || `${Date.now()}`;

    if (mobileCaptureAppliedRef.current === updateMarker) {
      return;
    }

    let importedCount = 0;

    if (session.evidence.selfieDataUrl) {
      setContratoFotoDataUrl(session.evidence.selfieDataUrl);
      setContratoFotoAudit({
        capturedAt:
          session.evidence.selfieCapturedAt || new Date().toISOString(),
        source: session.evidence.selfieSource === "upload" ? "upload" : "camera",
      });
      importedCount += 1;
    }

    if (session.evidence.cedulaFrenteDataUrl) {
      setContratoCedulaFrenteDataUrl(session.evidence.cedulaFrenteDataUrl);
      setContratoCedulaFrenteAudit({
        capturedAt:
          session.evidence.cedulaFrenteCapturedAt || new Date().toISOString(),
        source:
          session.evidence.cedulaFrenteSource === "upload" ? "upload" : "camera",
      });
      importedCount += 1;
    }

    if (session.evidence.cedulaRespaldoDataUrl) {
      setContratoCedulaRespaldoDataUrl(session.evidence.cedulaRespaldoDataUrl);
      setContratoCedulaRespaldoAudit({
        capturedAt:
          session.evidence.cedulaRespaldoCapturedAt || new Date().toISOString(),
        source:
          session.evidence.cedulaRespaldoSource === "upload" ? "upload" : "camera",
      });
      importedCount += 1;
    }

    if (session.evidence.videoAprobacionDataUrl) {
      setContratoVideoAprobacionDataUrl(session.evidence.videoAprobacionDataUrl);
      setContratoVideoAprobacionAudit({
        capturedAt:
          session.evidence.videoAprobacionCapturedAt || new Date().toISOString(),
        source:
          session.evidence.videoAprobacionSource === "upload" ? "upload" : "camera",
        durationSeconds:
          session.evidence.videoAprobacionDuration &&
          session.evidence.videoAprobacionDuration > 0
            ? session.evidence.videoAprobacionDuration
            : undefined,
      });
      importedCount += 1;
    }

    mobileCaptureAppliedRef.current = updateMarker;

    if (showSuccessNotice && importedCount > 0) {
      setNotice({
        text: `Se cargaron ${importedCount} evidencias desde el celular.`,
        tone: "emerald",
      });
    }
  };

  const syncMobileCaptureSession = async (
    token: string,
    showSuccessNotice = false
  ) => {
    const result = await requestJson<MobileCaptureSessionResponse>(
      `/api/creditos/captura-session/${token}`
    );

    if (!result.ok || !result.data?.session) {
      throw new Error(
        result.data?.error || "No se pudo sincronizar la captura del celular."
      );
    }

    setMobileCaptureSession(result.data.session);
    applyMobileCaptureEvidence(result.data.session, showSuccessNotice);
    return result.data.session;
  };

  const createMobileCaptureSession = async () => {
    try {
      setCreatingMobileCapture(true);
      const result = await requestJson<MobileCaptureSessionResponse>(
        "/api/creditos/captura-session",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            clienteNombre,
            clienteDocumento,
            clienteTelefono,
          }),
        }
      );

      if (!result.ok || !result.data?.session) {
        throw new Error(result.data?.error || "No se pudo generar el QR.");
      }

      mobileCaptureAppliedRef.current = "";
      setMobileCaptureSession(result.data.session);
      setNotice({
        text:
          "QR listo. Abre el enlace desde el celular para tomar selfie y cédula.",
        tone: "emerald",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo generar el QR.",
        tone: "red",
      });
    } finally {
      setCreatingMobileCapture(false);
    }
  };

  const validateCedulaAgainstForm = async () => {
    if (!contratoCedulaFrenteDataUrl || !contratoCedulaRespaldoDataUrl) {
      setNotice({
        text: "Debes cargar la cedula por ambos lados antes de validarla.",
        tone: "amber",
      });
      return false;
    }

    if (
      !clienteDocumento.trim() ||
      !clientePrimerNombre.trim() ||
      !clientePrimerApellido.trim() ||
      !clienteFechaNacimiento ||
      !clienteFechaExpedicion
    ) {
      setNotice({
        text: "Completa documento, nombre, apellido y fechas antes de validar la cedula.",
        tone: "amber",
      });
      return false;
    }

    setCedulaValidation({
      status: "processing",
      summary: "Leyendo la cedula y comparando la informacion del formulario...",
      checkedAt: null,
      checks: [],
    });

    try {
      const result: CedulaValidationResult = await runCedulaValidation({
        frontImage: contratoCedulaFrenteDataUrl,
        backImage: contratoCedulaRespaldoDataUrl,
        firstName: clientePrimerNombre,
        lastName: clientePrimerApellido,
        documentNumber: clienteDocumento,
        birthDate: clienteFechaNacimiento,
        issueDate: clienteFechaExpedicion,
      });

      setCedulaValidation(result);
      setNotice({
        text: result.summary,
        tone: result.status === "valid" ? "emerald" : "red",
      });

      return result.status === "valid";
    } catch (error) {
      setCedulaValidation({
        status: "invalid",
        summary:
          "No se pudo leer la cedula. Toma fotos mas claras o carga imagenes mas nitidas antes de continuar.",
        checkedAt: new Date().toISOString(),
        checks: [],
      });
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo validar la cedula contra los datos de la venta.",
        tone: "red",
      });
      return false;
    }
  };

  const veriffStatusLabel = (validation: VeriffValidationState | null) => {
    if (!validation) {
      return veriffConfig.configured ? "Pendiente" : "Sin configurar";
    }

    if (
      dataCreditoRequiresVeriff &&
      getDataCreditoVeriffDocumentRejectionMessage(
        validation,
        dataCreditoApproval?.documentNumber
      )
    ) {
      return "Rechazada";
    }

    if (
      veriffApprovalCanUnlockClient(
        validation,
        veriffExpectedDraftId,
        dataCreditoApproval?.documentNumber
      )
    ) {
      return "Aprobada";
    }

    if (validation.approved) {
      return "Sin datos";
    }

    if (validation.status === "DECLINED") {
      return "Rechazada";
    }

    if (validation.status === "EXPIRED" || validation.status === "ABANDONED") {
      return "Vencida";
    }

    if (validation.status === "ERROR") {
      return "Error";
    }

    if (validation.technicalApproved && !validation.trusted) {
      return "Prueba";
    }

    if (validation.status === "RESUBMISSION") {
      return "Nueva captura";
    }

    if (validation.sessionUrl) {
      return "QR listo";
    }

    return "En revision";
  };

  const normalizeVeriffDocumentType = (value: string | null | undefined) => {
    const normalized = String(value || "").toUpperCase();
    if (normalized.includes("PASSPORT")) {
      return "PASAPORTE";
    }
    if (normalized.includes("RESIDENCE") || normalized.includes("FOREIGN")) {
      return "CEDULA_DE_EXTRANJERIA";
    }
    return DOCUMENT_TYPE_OPTIONS[0].value;
  };

  const normalizeVeriffGender = (value: string | null | undefined) => {
    const normalized = String(value || "").trim().toUpperCase();
    if (["M", "MALE", "MASCULINO", "HOMBRE"].includes(normalized)) {
      return "MASCULINO";
    }
    if (["F", "FEMALE", "FEMENINO", "MUJER"].includes(normalized)) {
      return "FEMENINO";
    }
    return "";
  };

  const applyVeriffIdentityData = (
    validation: VeriffValidationState | null,
    expectedDraftId: number | null | undefined = veriffExpectedDraftId,
    options: {
      expectedDocumentNumber?: string | null;
      lockDataCreditoIdentity?: boolean;
    } = {}
  ) => {
    const identity = validation?.identityData;
    const expectedDocumentNumber =
      options.expectedDocumentNumber !== undefined
        ? options.expectedDocumentNumber
        : dataCreditoApproval?.documentNumber;
    if (
      !veriffApprovalCanUnlockClient(
        validation,
        expectedDraftId,
        expectedDocumentNumber
      )
    ) {
      return false;
    }
    if (!identity && validation?.identityDataAvailable) {
      return true;
    }
    if (!identity) return false;
    const dataCreditoIdentityLocked =
      Boolean(options.lockDataCreditoIdentity) ||
      Boolean(dataCreditoApproval) ||
      Boolean(dataCreditoAssessmentId);

    const fullNameParts = dataCreditoIdentityLocked
      ? []
      : String(identity.fullName || "")
          .replace(/\s+/g, " ")
          .trim()
          .split(" ")
          .filter(Boolean);
    const firstName = dataCreditoIdentityLocked
      ? ""
      : String(identity.firstName || fullNameParts[0] || "")
          .replace(/\s+/g, " ")
          .trim();
    const lastName = dataCreditoIdentityLocked
      ? ""
      : String(
          identity.lastName ||
            (fullNameParts.length > 1 ? fullNameParts[fullNameParts.length - 1] : "")
        )
          .replace(/\s+/g, " ")
          .trim();
    const documentNumber = String(identity.documentNumber || "").replace(/\D/g, "");
    const birthDate = dateOnly(identity.dateOfBirth);
    const gender = normalizeVeriffGender(identity.gender);

    let copiedFields = 0;

    if (firstName && !dataCreditoIdentityLocked && !auditedIdentityCorrectionRef.current) {
      copiedFields += 1;
      setClientePrimerNombre(firstName);
    }
    if (lastName && !dataCreditoIdentityLocked && !auditedIdentityCorrectionRef.current) {
      copiedFields += 1;
      setClientePrimerApellido(lastName);
    }
    if (documentNumber && !dataCreditoIdentityLocked) {
      copiedFields += 1;
      setClienteDocumento(documentNumber);
    }
    if (identity.documentType && !dataCreditoIdentityLocked) {
      copiedFields += 1;
      setClienteTipoDocumento(normalizeVeriffDocumentType(identity.documentType));
    }
    if (birthDate && !auditedIdentityCorrectionRef.current) {
      copiedFields += 1;
      setClienteFechaNacimiento(birthDate);
    }
    if (gender) {
      copiedFields += 1;
      setClienteGenero(gender);
    }

    if (copiedFields <= 0) {
      return false;
    }

    applyingVeriffIdentityRef.current = true;
    return true;
  };

  const veriffMissingIdentityMessage =
    "Aprobada sin datos para autocompletar.";
  const veriffRejectedMessage = "Validacion rechazada por Veriff.";

  const veriffMediaLabel = (item: VeriffMediaState) => {
    const context = `${item.context || item.name}`.toLowerCase();

    if (context.includes("document-and-face")) {
      return "Documento y rostro";
    }
    if (context.includes("document-front")) {
      return "Cedula frente";
    }
    if (context.includes("document-back")) {
      return "Cedula respaldo";
    }
    if (context.includes("face") || context.includes("self")) {
      return "Selfie";
    }
    return item.kind === "video" ? "Video Veriff" : "Foto Veriff";
  };

  const refreshVeriffMedia = useCallback(async (
    validation: VeriffValidationState | null
  ) => {
    if (
      !canAdminMoveFreelyInFactory ||
      !validation?.id ||
      !validation.veriffSessionId
    ) {
      setVeriffMediaItems([]);
      setVeriffMediaError("");
      return;
    }

    try {
      setVeriffMediaLoading(true);
      setVeriffMediaError("");
      const result = await requestJson<VeriffMediaResponse>(
        `/api/creditos/veriff/${validation.id}/media`,
        { timeoutMs: VERIFF_REQUEST_TIMEOUT_MS }
      );

      if (!result.ok) {
        throw new Error(
          result.data?.error || "No se pudo consultar la evidencia Veriff"
        );
      }

      setVeriffMediaItems([
        ...(result.data.images || []),
        ...(result.data.videos || []),
      ]);
    } catch (error) {
      setVeriffMediaItems([]);
      setVeriffMediaError(
        error instanceof Error
          ? error.message
          : "No se pudo consultar la evidencia Veriff"
      );
    } finally {
      setVeriffMediaLoading(false);
    }
  }, [canAdminMoveFreelyInFactory]);

  useEffect(() => {
    if (!canAdminMoveFreelyInFactory) {
      veriffMediaRequestedKeyRef.current = "";
      setVeriffMediaItems([]);
      setVeriffMediaError("");
      return;
    }

    if (
      !veriffHasFinalDecision ||
      !veriffValidation?.id ||
      !veriffValidation.veriffSessionId
    ) {
      return;
    }

    const mediaKey = `${veriffValidation.id}:${veriffValidation.veriffSessionId}:${veriffValidation.status}`;
    if (veriffMediaRequestedKeyRef.current === mediaKey) return;
    veriffMediaRequestedKeyRef.current = mediaKey;
    void refreshVeriffMedia(veriffValidation);
  }, [
    canAdminMoveFreelyInFactory,
    refreshVeriffMedia,
    veriffHasFinalDecision,
    veriffValidation,
  ]);

  const saveDraftPayloadForVeriff = async (
    payload: CreditDraftPayload,
    currentStepOverride = wizardStep,
    currentDraftId = draftId,
    payloadScope: "FULL" | "DELIVERY_EVIDENCE" = "FULL",
    action?: "ADVANCE_CLIENT"
  ) => {
    if (currentStepOverride >= 3 && resolvePersistedDraftStep(currentStepOverride) < 3) {
      recoverEquipmentImeiConfirmation(currentDraftId);
      throw Object.assign(new Error("Revisa el IMEI en Equipo y plan y pulsa Continuar para confirmarlo."), { code: "IMEI_CONFIRMATION_REQUIRED" });
    }
    cancelPendingDraftAutosave();
    // Identity progress can re-render and reschedule autosave without changing
    // this request. Bind explicit saves to the case and authoritative revisions,
    // independently of the background timer's generation.
    const saveGeneration = ++draftExplicitSaveGenerationRef.current;
    const saveBinding = {
      draftId: currentEquipmentDraftIdRef.current,
      document: currentDraftDocumentRef.current,
      imei: currentEquipmentImeiRef.current,
      analystDataRevision: analystDataSnapshotRef.current?.revision,
      analystFinancialRevision: analystFinancialSnapshotRef.current?.revision,
      analystEvidenceRevision: analystEvidenceSnapshotRef.current?.revision,
    };
    if (saveBinding.draftId !== currentDraftId) {
      throw new Error("La solicitud cambió durante el guardado. Vuelve a intentarlo en la solicitud actual.");
    }
    const requestBody = serializeCreditDraftSaveRequest({ draftId: currentDraftId, currentStep: currentStepOverride, payloadScope, payload, action });
    let result = await requestJson<CreditDraftSingleResponse>(
      "/api/creditos/borradores",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: requestBody,
      }
    );

    if (currentDraftId && ((!canAdmin && result.status === 401) || (result.status === 403 && result.data?.code === "SELLER_SESSION_REQUIRED"))) {
      result = await recoverDraftRequest(currentDraftId,
        () => requestJson<CreditDraftSingleResponse>("/api/creditos/borradores", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: requestBody,
        }),
        () => draftExplicitSaveGenerationRef.current === saveGeneration
          && currentEquipmentDraftIdRef.current === saveBinding.draftId
          && currentDraftDocumentRef.current === saveBinding.document
          && currentEquipmentImeiRef.current === saveBinding.imei
          && analystDataSnapshotRef.current?.revision === saveBinding.analystDataRevision
          && analystFinancialSnapshotRef.current?.revision === saveBinding.analystFinancialRevision
          && analystEvidenceSnapshotRef.current?.revision === saveBinding.analystEvidenceRevision,
      );
    }

    if (
      draftExplicitSaveGenerationRef.current !== saveGeneration ||
      currentEquipmentDraftIdRef.current !== saveBinding.draftId ||
      currentDraftDocumentRef.current !== saveBinding.document ||
      currentEquipmentImeiRef.current !== saveBinding.imei ||
      analystDataSnapshotRef.current?.revision !== saveBinding.analystDataRevision ||
      analystFinancialSnapshotRef.current?.revision !== saveBinding.analystFinancialRevision ||
      analystEvidenceSnapshotRef.current?.revision !== saveBinding.analystEvidenceRevision ||
      (currentDraftId !== null && result.data?.item && result.data.item.id !== currentDraftId)
    ) {
      throw new Error("La solicitud cambió durante el guardado. Vuelve a intentarlo en la solicitud actual.");
    }
    if (resumeActiveSolicitudFromConflict(result, currentDraftId)) {
      throw new Error(ACTIVE_SOLICITUD_RESUME_MESSAGE);
    }
    if (!result.ok || !result.data?.item) {
      if (result.data?.code === "IMEI_CONFIRMATION_REQUIRED") {
        recoverEquipmentImeiConfirmation(currentDraftId);
        throw Object.assign(new Error(formatCreditDraftSaveError(result.data)), { code: result.data.code });
      }
      if (result.status === 409) draftSaveConflictFingerprintRef.current = requestBody;
      throw Object.assign(new Error(formatCreditDraftSaveError(result.data)), { code: result.data?.code });
    }

    draftSaveConflictFingerprintRef.current = null;
    currentEquipmentDraftIdRef.current = result.data.item.id;
    setDraftId(result.data.item.id);
    synchronizeEquipmentImeiConfirmation(result.data.item);
    setDraftStatus("saved");
    setDraftErrorMessage("");
    replaceDraftInUrl(result.data.item.id);
    if (!analystDataSnapshotRef.current) {
      analystDataSnapshotRef.current = readAnalystDraftDataSnapshot(result.data.item.id, {});
    }
    if (!analystFinancialSnapshotRef.current || analystFinancialSnapshotRef.current.draftId !== result.data.item.id) {
      analystFinancialSnapshotRef.current = readAnalystDraftFinancialSnapshot(result.data.item.id, {});
      analystEvidenceSnapshotRef.current = readAnalystDraftEvidenceSnapshot(result.data.item.id, {});
    }
    synchronizeAnalystDraftData(result.data.item);

    return result.data.item;
  };

  const refreshVeriffValidation = (
    validationId = veriffValidation?.id || null,
    options: {
      expectedDraftId?: number | null;
      expectedDocumentNumber?: string | null;
      lockDataCreditoIdentity?: boolean;
      silent?: boolean;
    } = {}
  ) => {
    if (!validationId) {
      if (!options.silent) {
        setNotice({
          text: "Primero genera la validacion de identidad.",
          tone: "amber",
        });
      }
      return Promise.resolve(null);
    }

    const activeFlight = veriffRefreshFlightRef.current;
    if (activeFlight?.validationId === validationId) {
      return activeFlight.promise;
    }

    const refreshGeneration = veriffRefreshGenerationRef.current + 1;
    veriffRefreshGenerationRef.current = refreshGeneration;
    const refreshPromise = (async () => {
      try {
      setVeriffRefreshing(true);
      const result = await requestJson<VeriffResponse>(
        createClientMode && (options.expectedDraftId || draftId)
          ? `/api/creditos/borradores/${options.expectedDraftId || draftId}/estado-proceso`
          : `/api/creditos/veriff/${validationId}`,
        { timeoutMs: VERIFF_REQUEST_TIMEOUT_MS }
      );

      if (veriffRefreshGenerationRef.current !== refreshGeneration) {
        return null;
      }

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudo consultar la validacion");
      }

      if (result.data.veriff) {
        setVeriffConfig(result.data.veriff);
      }

      if (result.data.retryPolicy) {
        setVeriffRetryPolicy(result.data.retryPolicy);
      }

      const validation = result.data.validation || null;
      setVeriffValidation((currentValidation) =>
        validation
          ? {
              ...validation,
              veriffSessionId:
                validation.veriffSessionId ||
                (currentValidation?.id === validation.id
                  ? currentValidation.veriffSessionId
                  : null),
              sessionUrl:
                validation.sessionUrl ||
                (currentValidation?.id === validation.id
                  ? currentValidation.sessionUrl
                  : null),
              identityData: validation.identityData || null,
            }
          : null
      );
      if (validation) {
        setVeriffInlineMessage("");
        setVeriffRestoreFailure(null);
      }
      const expectedDraftId =
        options.expectedDraftId !== undefined
          ? options.expectedDraftId
          : veriffExpectedDraftId;
      const expectedDocumentNumber =
        options.expectedDocumentNumber !== undefined
          ? options.expectedDocumentNumber
          : dataCreditoApproval?.documentNumber;
      const usableApproval = veriffApprovalCanUnlockClient(
        validation,
        expectedDraftId,
        expectedDocumentNumber
      );
      const documentRejectionMessage = dataCreditoRequiresVeriff
        ? getDataCreditoVeriffDocumentRejectionMessage(
            validation,
            expectedDocumentNumber
          )
        : "";
      const identityEvidenceConflict = Boolean(
        dataCreditoRequiresVeriff &&
          validation?.approved &&
          validation.decidedAt &&
          validation.identityDocumentStatus === "conflict"
      );
      const identityEvidenceMissing = Boolean(
        dataCreditoRequiresVeriff &&
          validation?.approved &&
          validation.decidedAt &&
          validation.identityDocumentStatus === "missing"
      );
      const identityEvidenceRetryMessage = identityEvidenceConflict
        ? VERIFF_IDENTITY_CONFLICT_MESSAGE
        : identityEvidenceMissing
          ? VERIFF_IDENTITY_MISSING_MESSAGE
          : "";
      const filledClientData = applyVeriffIdentityData(
        validation,
        expectedDraftId,
        {
          expectedDocumentNumber,
          lockDataCreditoIdentity: options.lockDataCreditoIdentity,
        }
      );
      setVeriffInlineMessage(
        identityEvidenceRetryMessage
          ? identityEvidenceRetryMessage
          : documentRejectionMessage
          ? documentRejectionMessage
          : validation?.status === "DECLINED"
          ? veriffRejectedMessage
          : validation?.approved && !usableApproval
            ? veriffMissingIdentityMessage
            : ""
      );
      const isTestApproval =
        Boolean(validation?.technicalApproved) && validation?.trusted === false;
      const shouldNotify =
        !options.silent ||
        usableApproval ||
        identityEvidenceConflict ||
        identityEvidenceMissing ||
        Boolean(validation?.approved && !usableApproval) ||
        validation?.status === "DECLINED" ||
        validation?.status === "ERROR" ||
        validation?.status === "EXPIRED" ||
        validation?.status === "ABANDONED";

      if (shouldNotify) {
        setNotice({
          text: identityEvidenceRetryMessage
            ? identityEvidenceRetryMessage
            : documentRejectionMessage
            ? documentRejectionMessage
            : validation?.status === "DECLINED"
            ? "Validacion rechazada por Veriff."
            : usableApproval
            ? filledClientData
              ? "Identidad aprobada. Datos copiados."
              : "Identidad aprobada."
            : validation?.approved
              ? "Identidad aprobada sin datos para autocompletar. Reintenta la validacion."
            : isTestApproval
              ? "Aprobacion de prueba."
              : validation
                ? `${veriffStatusLabel(validation)}.`
                : "Sin resultado.",
          tone: documentRejectionMessage ||
                validation?.status === "DECLINED" ||
                validation?.status === "ERROR"
              ? "red"
              : usableApproval
                ? "emerald"
                : "amber",
        });
      }

      if (!canAdminMoveFreelyInFactory) {
        setVeriffMediaItems([]);
        setVeriffMediaError("");
      }

      return validation;
      } catch (error) {
        if (veriffRefreshGenerationRef.current !== refreshGeneration) {
          return null;
        }
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo consultar la validacion.",
        tone: "red",
      });
      return null;
      } finally {
        if (veriffRefreshGenerationRef.current === refreshGeneration) {
          setVeriffRefreshing(false);
        }
        if (
          veriffRefreshFlightRef.current?.generation === refreshGeneration
        ) {
          veriffRefreshFlightRef.current = null;
        }
      }
    })();

    veriffRefreshFlightRef.current = {
      generation: refreshGeneration,
      validationId,
      promise: refreshPromise,
    };
    return refreshPromise;
  };

  const validateIdentityWithVeriff = async (
    options: {
      regenerate?: boolean;
      expectedValidationId?: number | null;
    } = {}
  ) => {
    if (!legacyAllowed || veriffRequestInFlightRef.current) {
      return null;
    }

    if (!veriffConfig.configured) {
      setNotice({
        text:
          "Configura VERIFF_BASE_URL, VERIFF_API_KEY y VERIFF_SHARED_SECRET antes de validar con Veriff.",
        tone: "amber",
      });
      return null;
    }

    let preparingDraft = false;
    try {
      veriffRequestInFlightRef.current = true;
      veriffRefreshGenerationRef.current += 1;
      veriffRefreshFlightRef.current = null;
      setVeriffRefreshing(false);
      setVeriffSubmitting(true);
      setVeriffInlineMessage("");
      setVeriffPreparationError(null);
      setVeriffMediaItems([]);
      setVeriffMediaError("");
      setNotice({
        text: "Preparando validacion de identidad...",
        tone: "slate",
      });

      let currentDraftId = draftId;
      let identityDraftPayload: CreditDraftPayload = factoryDraftPayload;
      if (createClientMode && !simulatorMode && !deliveryMode) {
        setDraftStatus("saving");
        preparingDraft = true;
        const savedDraft = await saveDraftPayloadForVeriff(
          factoryDraftPayload,
          wizardStep,
          currentDraftId
        );
        preparingDraft = false;
        currentDraftId = savedDraft.id;
        identityDraftPayload = savedDraft.payload;
      }

      const result = await requestJson<VeriffResponse>("/api/creditos/veriff", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          captureToken: mobileCaptureSession?.token || null,
          draftId: currentDraftId,
          clienteDocumento: identityDraftPayload.clienteDocumento,
          clientePrimerNombre: identityDraftPayload.clientePrimerNombre,
          clientePrimerApellido: identityDraftPayload.clientePrimerApellido,
          clienteTipoDocumento: identityDraftPayload.clienteTipoDocumento,
          regenerate: options.regenerate === true,
          currentValidationId: options.expectedValidationId || null,
        }),
      });

      if (result.data?.retryPolicy) {
        setVeriffRetryPolicy(result.data.retryPolicy);
      }

      const responseValidation = result.data?.validation || null;
      if (responseValidation) {
        setVeriffValidation(responseValidation);
        if (!result.ok && responseValidation.id && currentDraftId) {
          try {
            await saveDraftPayloadForVeriff(
              {
                ...identityDraftPayload,
                veriffValidationId: responseValidation.id,
              },
              wizardStep,
              currentDraftId
            );
          } catch {
            // Keep the provider response visible even if this best-effort save fails.
          }
        }
      }

      if (!result.ok) {
        const remotePayload = result.data?.remotePayload;
        const remoteMessage =
          remotePayload && typeof remotePayload === "object"
            ? String(
                (remotePayload as Record<string, unknown>).message ||
                  (remotePayload as Record<string, unknown>).error ||
                  ""
              )
            : "";
        throw new Error(
          [result.data?.error, remoteMessage].filter(Boolean).join(" | ") ||
            "No se pudo generar el QR de identidad"
        );
      }

      if (result.data.veriff) {
        setVeriffConfig(result.data.veriff);
      }

      const validation = responseValidation;
      if (validation?.id && currentDraftId) {
        await saveDraftPayloadForVeriff(
          {
            ...identityDraftPayload,
            veriffValidationId: validation.id,
          },
          wizardStep,
          currentDraftId
        );
      }
      if (!validation?.sessionUrl) {
        setVeriffInlineMessage(
          "Se creo la sesion, pero no retorno un enlace para generar el QR."
        );
      }
      const expectedDraftId = createClientMode ? currentDraftId : undefined;
      const usableApproval = veriffApprovalCanUnlockClient(
        validation,
        expectedDraftId,
        dataCreditoApproval?.documentNumber
      );
      const documentRejectionMessage = dataCreditoRequiresVeriff
        ? getDataCreditoVeriffDocumentRejectionMessage(
            validation,
            dataCreditoApproval?.documentNumber
          )
        : "";
      const identityEvidenceConflict = Boolean(
        dataCreditoRequiresVeriff &&
          validation?.approved &&
          validation.decidedAt &&
          validation.identityDocumentStatus === "conflict"
      );
      const identityEvidenceMissing = Boolean(
        dataCreditoRequiresVeriff &&
          validation?.approved &&
          validation.decidedAt &&
          validation.identityDocumentStatus === "missing"
      );
      const identityEvidenceRetryMessage = identityEvidenceConflict
        ? VERIFF_IDENTITY_CONFLICT_MESSAGE
        : identityEvidenceMissing
          ? VERIFF_IDENTITY_MISSING_MESSAGE
          : "";
      const filledClientData = applyVeriffIdentityData(
        validation,
        expectedDraftId
      );
      setVeriffInlineMessage(
        identityEvidenceRetryMessage
          ? identityEvidenceRetryMessage
          : documentRejectionMessage
          ? documentRejectionMessage
          : validation?.status === "DECLINED"
          ? veriffRejectedMessage
          : validation?.approved && !usableApproval
            ? veriffMissingIdentityMessage
            : ""
      );
      setNotice({
        text: identityEvidenceRetryMessage
          ? identityEvidenceRetryMessage
          : documentRejectionMessage
          ? documentRejectionMessage
          : validation?.status === "DECLINED"
          ? "Validacion rechazada por Veriff."
          : usableApproval
          ? filledClientData
            ? "Identidad aprobada. Datos copiados."
            : "Identidad aprobada."
          : validation?.approved
            ? "Identidad aprobada sin datos para autocompletar. Reintenta la validacion."
          : "QR de validacion listo.",
        tone: documentRejectionMessage || validation?.status === "DECLINED"
            ? "red"
            : usableApproval
              ? "emerald"
              : "amber",
      });

      return validation;
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "IMEI_CONFIRMATION_REQUIRED") return null;
      const message = error instanceof Error ? error.message : "No se pudo validar identidad.";
      setNotice({ text: message, tone: "red" });
      if (preparingDraft) {
        setDraftStatus("error");
        setDraftErrorMessage(message);
        setVeriffPreparationError(message);
      } else {
        setVeriffInlineMessage(message);
      }
      return null;
    } finally {
      veriffRequestInFlightRef.current = false;
      setVeriffSubmitting(false);
    }
  };

  const requestVeriffQrRegeneration = () => {
    if (!veriffCanRegenerateQr || !veriffValidation?.id) {
      return;
    }

    setVeriffRegenerationValidationId(veriffValidation.id);
    if (!createClientMode) setIdentityValidationModalOpen(false);
    setVeriffRegenerationConfirmOpen(true);
  };

  const cancelVeriffQrRegeneration = () => {
    setVeriffRegenerationConfirmOpen(false);
    setIdentityValidationModalOpen(true);
  };

  const confirmVeriffQrRegeneration = () => {
    const expectedValidationId = veriffRegenerationValidationId;
    if (!expectedValidationId || veriffSubmitting) {
      return;
    }

    setVeriffRegenerationConfirmOpen(false);
    setIdentityValidationModalOpen(true);
    setIdentityValidationQrVisible(true);
    veriffAutoSessionRef.current = true;
    void validateIdentityWithVeriff({
      regenerate: true,
      expectedValidationId,
    });
  };

  const openIdentityValidationQr = () => {
    if (veriffApproved || veriffSubmitting) return;
    setIdentityValidationQrVisible(true);
    if (veriffValidation?.sessionUrl && !veriffHasFinalDecision) return;
    if (!veriffCanGenerateNewQr) return;
    veriffAutoSessionRef.current = true;
    void validateIdentityWithVeriff();
  };

  const resumeIdentityValidation = () => {
    if (createClientMode && !equipmentImeiConfirmed) {
      void advanceToStep(2);
      return;
    }
    setIdentityValidationModalOpen(true);
  };

  const continueIdentityToSignature = () => {
    if (!veriffApproved) return;
    setIdentityValidationHandoffRequired(false);
    setIdentityValidationModalOpen(false);
    window.requestAnimationFrame(() => signatureManagementRef.current?.focus());
  };

  const refreshVeriffValidationRef = useRef(refreshVeriffValidation);

  const processLiveStatus = useCreditProcessLiveStatus<VeriffValidationState, FirmaSeguroProcess>({
    draftId,
    validationId: veriffValidation?.id,
    processUuid: firmaSeguroDraftProcess?.processUuid,
    enabled: legacyAllowed && createClientMode && !simulatorMode && wizardStep === 4 && Boolean(draftId) &&
      !draftResumeHydrating && !draftResumeLoadFailed && !veriffSubmitting && !firmaSeguroSubmitting &&
      !firmaSeguroImeiCorrecting && !signedTermsCorrectionBusy,
    pending: Boolean((veriffValidation?.id && !veriffHasFinalDecision) ||
      pendingFirmaSeguroDispatch || (firmaSeguroProcessSent && !firmaSeguroProcessSigned && !firmaSeguroProcessFailed)),
    onSnapshot: (snapshot) => {
      const validation = snapshot.validation;
      setVeriffValidation((current) => validation ? {
        ...validation,
        sessionUrl: validation.sessionUrl || (current?.id === validation.id ? current.sessionUrl : null),
        veriffSessionId: validation.veriffSessionId || (current?.id === validation.id ? current.veriffSessionId : null),
      } : null);
      if (snapshot.retryPolicy) setVeriffRetryPolicy(snapshot.retryPolicy);
      if (validation) {
        setVeriffInlineMessage("");
        applyVeriffIdentityData(validation, snapshot.draftId, {
          expectedDocumentNumber: dataCreditoApproval?.documentNumber || clienteDocumento,
          lockDataCreditoIdentity: true,
        });
        setVeriffRestoreFailure(null);
        if (validation.approved) setNotice((current) => current?.text === "La validación facial guardada aún no está aprobada. Complétala en el paso 3 antes de firmar." ? null : current);
      }
      setFirmaSeguroDraftProcess(snapshot.process);
      setFirmaSeguroDispatchSnapshot({ draftId: snapshot.draftId, dispatch: snapshot.signatureDispatch || null });
      setFirmaSeguroDraftCorrectionPending(snapshot.imeiCorrectionPending);
      setFirmaSeguroIdentityCorrectionPending(snapshot.identityCorrectionPending);
      setFirmaSeguroFinancialCorrectionPending(snapshot.financialCorrectionPending);
      setFirmaSeguroPendingDraftId((current) => current === snapshot.draftId ? null : current);
    },
  });

  useEffect(() => {
    refreshVeriffValidationRef.current = refreshVeriffValidation;
  });

  useEffect(() => {
    if (
      createClientMode ||
      !veriffIdentityFlowEnabled ||
      !veriffValidation?.id ||
      veriffHasFinalDecision
    ) {
      return;
    }

    let cancelled = false;
    let attempts = 0;
    let pollTimer: number | null = null;

    const clearPollTimer = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
    };

    const scheduleNextPoll = (delayMs?: number) => {
      clearPollTimer();
      if (
        cancelled ||
        document.hidden ||
        attempts >= VERIFF_POLL_MAX_ATTEMPTS
      ) {
        return;
      }

      const backoffIndex = Math.min(
        attempts,
        VERIFF_POLL_BACKOFF_MS.length - 1
      );
      pollTimer = window.setTimeout(
        syncStatus,
        delayMs ?? VERIFF_POLL_BACKOFF_MS[backoffIndex]
      );
    };

    const syncStatus = async () => {
      pollTimer = null;
      if (
        cancelled ||
        document.hidden ||
        attempts >= VERIFF_POLL_MAX_ATTEMPTS
      ) {
        return;
      }

      attempts += 1;
      await refreshVeriffValidationRef.current(veriffValidation.id, {
          expectedDraftId: veriffExpectedDraftId,
          silent: true,
        });

      if (!cancelled) {
        scheduleNextPoll();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearPollTimer();
        return;
      }
      scheduleNextPoll(250);
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    scheduleNextPoll();

    return () => {
      cancelled = true;
      clearPollTimer();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    createClientMode,
    veriffHasFinalDecision,
    veriffIdentityFlowEnabled,
    veriffValidation?.id,
    veriffExpectedDraftId,
  ]);

  const clampWizardStep = (targetStep: number) => {
    const clamped = Math.min(5, Math.max(1, targetStep));
    return hideIdentityWizardStep && clamped === 3 ? 4 : clamped;
  };

  const nextVisibleWizardStep = (currentStep: number) =>
    visibleFactorySteps.find((step) => step.id > currentStep)?.id || currentStep;

  const previousVisibleWizardStep = (currentStep: number) =>
    [...visibleFactorySteps].reverse().find((step) => step.id < currentStep)?.id || 1;

  const retryRestoredVeriffValidation = async () => {
    const failure = veriffRestoreFailure;
    if (!failure) {
      return;
    }

    const validation = await refreshVeriffValidation(failure.validationId, {
      expectedDraftId: failure.draftId,
      expectedDocumentNumber: failure.documentNumber,
      lockDataCreditoIdentity: true,
      silent: false,
    });

    if (!validation) {
      setWizardStep(
        clampWizardStep(failure.targetStep >= 4 ? 4 : failure.targetStep)
      );
      setVeriffInlineMessage(
        "No se pudo restaurar la validación facial guardada. Reintenta antes de continuar."
      );
      return;
    }

    setVeriffRestoreFailure(null);
    const approvalRecovered = veriffApprovalCanUnlockClient(
      validation,
      failure.draftId,
      failure.documentNumber
    );
    setWizardStep(
      approvalRecovered
        ? clampWizardStep(failure.targetStep)
        : clampWizardStep(failure.targetStep >= 4 ? 4 : failure.targetStep)
    );

    if (!approvalRecovered) {
      setNotice({
        text:
          "La validación facial fue restaurada, pero aún no está aprobada. Completa este paso antes de continuar.",
        tone: "amber",
      });
    }
  };

  const persistWizardStep = async (targetStep: number) => {
    if (enrollmentRequestBusy) return false;
    const nextStep = clampWizardStep(targetStep);
    if (nextStep === wizardStep) return true;
    if (wizardStepTransitionInFlightRef.current) return false;
    if (!createClientMode || simulatorMode || deliveryMode) {
      setWizardStep(nextStep);
      return true;
    }
    if (draftResumeHydrationRef.current || draftResumeHydrating || draftResumeLoadFailed || applyingDraftRef.current) {
      setNotice({ text: "Espera a que termine de cargar la solicitud antes de cambiar de paso.", tone: "amber" });
      return false;
    }
    if (firmaSeguroDraftCorrectionPending || (firmaSeguroProcessSent && !firmaSeguroProcessSigned)) {
      setNotice({ text: "Espera a que termine la firma o la revisión del contrato antes de cambiar de paso.", tone: "amber" });
      return false;
    }
    const persistedWizardStep = resolvePersistedDraftStep(canAdminMoveFreelyInFactory
      ? Math.min(nextFactoryStep.id, Math.max(2, nextStep))
      : nextStep);
    wizardStepTransitionInFlightRef.current = true;
    setWizardStepTransitioning(true);
    cancelPendingDraftAutosave();
    setDraftStatus("saving");
    setDraftErrorMessage("");
    try {
      await saveCurrentDraft(persistedWizardStep, wizardStep === 1 && nextStep > 1 && stepClienteReady);
      setWizardStep(nextStep);
      return true;
    } catch (error) {
      if (activeSolicitudRedirectingRef.current) return false;
      if ((error as { code?: string } | null)?.code === "IMEI_CONFIRMATION_REQUIRED") return false;
      const message = error instanceof Error ? error.message : "No se pudo guardar la solicitud antes de cambiar de paso.";
      setDraftStatus("error");
      setDraftErrorMessage(message);
      setNotice({ text: message, tone: "red" });
      return false;
    } finally {
      wizardStepTransitionInFlightRef.current = false;
      setWizardStepTransitioning(false);
    }
  };

  const goToStep = async (targetStep: number) => {
    if (auco?.withdrawalPending && targetStep > wizardStep) {
      setNotice({ text: "La solicitud está pausada por desistimiento.", tone: "amber" });
      return;
    }
    if (
      signedContractEditLocked &&
      targetStep !== advisorSignedContractStep
    ) {
      setNotice({
        text: "El contrato ya fue firmado. Solo el administrador central puede habilitar una corrección y emitir una nueva versión.",
        tone: "amber",
      });
      return;
    }

    if (targetStep > 1 && dataCreditoVeriffDocumentRejected) {
      setNotice({
        text: dataCreditoVeriffDocumentRejectionMessage,
        tone: "red",
      });
      return;
    }

    if (targetStep > wizardStep && wizardStep === 2 && !stepEquipoReady && !firmaSeguroDraftCorrectionPending) {
      setNotice({
        text: iphoneInstallmentLimitExceeded
          ? visibleIphoneInstallmentLimitMessage
          : "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de continuar.",
        tone: "amber",
      });
      return;
    }

    if (createClientMode && !simulatorMode && wizardStep === 2 && targetStep > 2) {
      await requestEquipmentImeiConfirmation(targetStep);
      return;
    }

    if (canAdminMoveFreelyInFactory) {
      await persistWizardStep(targetStep);
      return;
    }

    if (
      targetStep > wizardStep &&
      wizardStep === 2 &&
      iphoneInstallmentLimitExceeded
    ) {
      setNotice({
        text: visibleIphoneInstallmentLimitMessage,
        tone: "red",
      });
      return;
    }

    if (FLEXIBLE_WIZARD_FOR_TESTING) {
      await persistWizardStep(targetStep);
      return;
    }

    if (targetStep <= wizardStep) {
      await persistWizardStep(targetStep);
      return;
    }

    if (targetStep > nextVisibleWizardStep(wizardStep)) {
      setNotice({
        text: "Completa el paso actual antes de avanzar al siguiente.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 1 && !contactPhoneValidation.ok) {
      setNotice({
        text: contactPhoneValidation.message,
        tone: "red",
      });
      return;
    }

    if (wizardStep === 1 && !stepClienteReady) {
      focusFirstInvalidClientField();
      setNotice({
        text: "Completa los datos del cliente antes de avanzar al equipo.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 2 && !stepEquipoReady) {
      setNotice({
        text:
          hideIdentityWizardStep
            ? "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de avanzar a identidad y firma."
            : "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de avanzar a identidad.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 3 && !stepContratoReady) {
      setNotice({
        text:
          veriffIdentityFlowEnabled && !veriffApproved
            ? "Veriff debe aprobar la identidad antes de avanzar a los contratos."
            : "Completa selfie y cedula por ambos lados antes de avanzar a los contratos.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 2 && !stepEquipoReady) {
      setNotice({
        text:
          "Captura selfie, cédula por ambos lados y firma antes de avanzar al equipo.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 3 && !stepContratoReady) {
      setNotice({
        text:
          "Completa la selección del equipo y la estructura financiera antes de finalizar.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 4 && !stepIdentityContractReady) {
      setNotice({
        text:
          !identityStepReady
            ? "Completa la validación de identidad antes de continuar."
            : "Espera la confirmación de la firma antes de pasar a enrolamiento y entrega.",
        tone: "amber",
      });
      return;
    }

    await persistWizardStep(targetStep);
  };

  const advanceToStep = async (targetStep: number) => {
    if (auco?.withdrawalPending && targetStep > wizardStep) {
      setNotice({ text: "La solicitud está pausada por desistimiento.", tone: "amber" });
      return;
    }
    if (wizardStep === 1 && targetStep > 1 && !stepClienteReady && !canAdminMoveFreelyInFactory) {
      focusFirstInvalidClientField();
      setNotice({ text: "Completa los datos del cliente antes de avanzar al equipo.", tone: "amber" });
      return;
    }
    if (
      signedContractEditLocked &&
      targetStep !== advisorSignedContractStep
    ) {
      setNotice({
        text: "El contrato ya fue firmado. Solo el administrador central puede habilitar una corrección y emitir una nueva versión.",
        tone: "amber",
      });
      return;
    }

    if (targetStep > 1 && dataCreditoVeriffDocumentRejected) {
      setNotice({
        text: dataCreditoVeriffDocumentRejectionMessage,
        tone: "red",
      });
      return;
    }

    if (targetStep > wizardStep && wizardStep === 2 && !stepEquipoReady && !firmaSeguroDraftCorrectionPending) {
      setNotice({
        text: iphoneInstallmentLimitExceeded
          ? visibleIphoneInstallmentLimitMessage
          : "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de continuar.",
        tone: "amber",
      });
      return;
    }

    if (createClientMode && !simulatorMode && wizardStep === 2 && targetStep > 2) {
      await requestEquipmentImeiConfirmation(targetStep);
      return;
    }

    if (canAdminMoveFreelyInFactory) {
      await persistWizardStep(targetStep);
      return;
    }

    if (
      targetStep > wizardStep &&
      wizardStep === 2 &&
      iphoneInstallmentLimitExceeded
    ) {
      setNotice({
        text: visibleIphoneInstallmentLimitMessage,
        tone: "red",
      });
      return;
    }

    if (FLEXIBLE_WIZARD_FOR_TESTING) {
      await persistWizardStep(targetStep);
      return;
    }

    if (targetStep <= wizardStep) {
      await persistWizardStep(targetStep);
      return;
    }

    if (targetStep > nextVisibleWizardStep(wizardStep)) {
      setNotice({
        text: "Completa el paso actual antes de avanzar al siguiente.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 1 && !contactPhoneValidation.ok) {
      setNotice({
        text: contactPhoneValidation.message,
        tone: "red",
      });
      return;
    }

    if (wizardStep === 1 && !stepClienteReady) {
      focusFirstInvalidClientField();
      setNotice({
        text: "Completa los datos del cliente antes de avanzar al equipo.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 2 && !stepEquipoReady) {
      setNotice({
        text:
          hideIdentityWizardStep
            ? "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de avanzar a identidad y firma."
            : "Completa el equipo, usa un IMEI de 15 numeros y revisa el plan financiero antes de avanzar a identidad.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 3) {
      if (!identityStepReady) {
        setNotice({
          text:
            "Aprueba la identidad con Veriff antes de pasar a los contratos.",
          tone: "amber",
        });
        return;
      }

      if (veriffRequired && !veriffApproved) {
        setNotice({
          text: "Veriff debe aprobar la identidad antes de pasar a los contratos.",
          tone: "amber",
        });
        return;
      }

      await persistWizardStep(targetStep);
      return;
    }

    if (wizardStep === 2 && !stepEquipoReady) {
      setNotice({
        text:
          "Completa el equipo, usa un IMEI de 15 numeros y revisa la estructura financiera antes de avanzar al contrato.",
        tone: "amber",
      });
      return;
    }

    if (wizardStep === 3) {
      if (!contractEvidenceReady || !pagareAceptado) {
        setNotice({
          text: "Completa contrato, pagare y carta antes de pasar a la validacion final.",
          tone: "amber",
        });
        return;
      }

    }

    if (wizardStep === 4 && !stepIdentityContractReady) {
      setNotice({
        text:
          !identityStepReady
            ? "Completa la validación de identidad antes de continuar."
            : "Espera la confirmación de la firma antes de pasar a enrolamiento y entrega.",
        tone: "amber",
      });
      return;
    }

    await persistWizardStep(targetStep);
  };

  const requestEquipmentImeiConfirmation = async (targetStep: number) => {
    if ((!stepTwoComplete && !firmaSeguroDraftCorrectionPending) || imeiConfirmationInFlightRef.current || imeiConfirmationOpeningRef.current) return;
    imeiConfirmationOpeningRef.current = true;
    cancelPendingDraftAutosave();
    try {
      // La corrección ya fue guardada y congelada por el servidor. Reconfirmar
      // su IMEI no reconstruye los términos firmados con la política actual.
      if (!firmaSeguroDraftCorrectionPending) await saveCurrentDraft(2);
      setImeiConfirmationTargetStep(Math.min(targetStep, nextVisibleWizardStep(2)));
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "No se pudo guardar el equipo. Reintenta.", tone: "red" });
    } finally {
      imeiConfirmationOpeningRef.current = false;
    }
  };

  const confirmEquipmentImei = async (confirmedImei: string) => {
    if (!draftId || imeiConfirmationTargetStep === null || imeiConfirmationInFlightRef.current) return;
    imeiConfirmationInFlightRef.current = true;
    setImeiConfirmationBusy(true);
    const targetStep = imeiConfirmationTargetStep;
    const currentDraftId = draftId;
    try {
      let result = await requestJson<{ok: boolean; error?: string; confirmation?: {imei: string}}>(
        `/api/creditos/borradores/${currentDraftId}/confirmar-imei`,
        { method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({imei: confirmedImei}) },
      );
      if ((!canAdmin && result.status === 401) || (result.status === 403 && result.data?.code === "SELLER_SESSION_REQUIRED")) {
        result = await recoverDraftRequest(currentDraftId,
          () => requestJson<{ok: boolean; error?: string; confirmation?: {imei: string}}>(
            `/api/creditos/borradores/${currentDraftId}/confirmar-imei`,
            { method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({imei: confirmedImei}) },
          ),
          () => currentEquipmentDraftIdRef.current === currentDraftId && currentEquipmentImeiRef.current === confirmedImei,
        );
      }
      if (!result.ok || !result.data?.ok || result.data.confirmation?.imei !== confirmedImei) {
        throw new Error(result.data?.error || "No se pudo confirmar el IMEI vigente. Revisa el equipo e inténtalo nuevamente.");
      }
      if (currentEquipmentDraftIdRef.current !== currentDraftId || currentEquipmentImeiRef.current !== confirmedImei) throw new Error("La solicitud o el IMEI cambió. Revisa el equipo y confirma nuevamente.");
      updateEquipmentImeiConfirmation({ draftId: currentDraftId, imei: confirmedImei });
      setDraftErrorMessage("");
      setNotice((current) => current?.text.includes("IMEI_CONFIRMATION_REQUIRED") || current?.text === "Revisa el IMEI en Equipo y plan y pulsa Continuar para confirmarlo." ? null : current);
      if (firmaSeguroDraftCorrectionPending) {
        // El borrador de corrección ya pertenece a Identidad y firma; sólo
        // faltaba la confirmación del identificador, persistida por este POST.
        setWizardStep(4);
      } else if (!await persistWizardStep(targetStep)) throw new Error("El IMEI fue confirmado, pero no se pudo guardar el avance. Reintenta.");
      setImeiConfirmationTargetStep(null);
    } finally {
      imeiConfirmationInFlightRef.current = false;
      setImeiConfirmationBusy(false);
    }
  };

  const handleStepTwoContinue = async () => {
    if (
      stepTwoContinueInFlightRef.current ||
      stepTwoContinueDisabled
    ) {
      return;
    }

    stepTwoContinueInFlightRef.current = true;
    setStepTwoContinuing(true);

    try {
      await advanceToStep(nextVisibleWizardStep(wizardStep));
    } finally {
      stepTwoContinueInFlightRef.current = false;
      setStepTwoContinuing(false);
    }
  };

  const createWhatsAppOtp = async () => {
    if (!clienteTelefonoValido) {
      setNotice({
        text: "El número de WhatsApp debe tener exactamente 10 dígitos.",
        tone: "red",
      });
      return;
    }

    setSendingOtp(true);
    setNotice({
      text: "Enviando OTP por WhatsApp API...",
      tone: "slate",
    });

    try {
      const result = await requestJson<WhatsAppOtpResponse>(
        "/api/creditos/otp-whatsapp",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            telefono: clienteTelefono,
            clienteNombre: clienteNombre || clientePrimerNombre,
          }),
        }
      );

      if (!result.ok || !result.data?.code) {
        throw new Error(
          [result.data?.error, result.data?.details].filter(Boolean).join(" - ") ||
            "No se pudo enviar el OTP por WhatsApp"
        );
      }

      setOtpCodeGenerated(result.data.code);
      setOtpCodeTyped("");
      setOtpVerifiedAt("");
      setNotice({
        text:
          result.data.mode === "template"
            ? "OTP enviado por WhatsApp API. Pide al cliente el codigo recibido para validarlo aqui."
            : "OTP enviado por WhatsApp API como mensaje directo. Si Meta lo rechaza, crea una plantilla de autenticacion.",
        tone: "emerald",
      });
    } catch (error) {
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo enviar el OTP por WhatsApp",
        tone: "red",
      });
    } finally {
      setSendingOtp(false);
    }
  };

  const verifyOtp = () => {
    if (!otpCodeGenerated) {
      setNotice({
        text: "Primero genera el OTP desde WhatsApp.",
        tone: "amber",
      });
      return;
    }

    if (otpCodeTyped.trim() !== otpCodeGenerated) {
      setNotice({
        text: "El codigo OTP no coincide. Revisa el valor confirmado por el cliente.",
        tone: "red",
      });
      return;
    }

    const now = new Date().toISOString();
    setOtpVerifiedAt(now);
    setNotice({
      text: "OTP validado correctamente como evidencia adicional del contrato.",
      tone: "emerald",
    });
  };

  const ensureDeliveryReadyToRequest = (actionLabel: string) => {
    if (!imeiValido) {
      setNotice({
        text: `El IMEI debe tener exactamente 15 numeros antes de ${actionLabel}.`,
        tone: "red",
      });
      return false;
    }

    if (
      !stepClienteReady ||
      !stepEquipoReady ||
      !stepContratoReady ||
      !stepDocumentosReady
    ) {
      setNotice({
        text:
          `Completa cliente, equipo, identidad y envia FirmaSeguro antes de ${actionLabel}.`,
        tone: "amber",
      });
      return false;
    }

    return true;
  };

  const requestDeliveryAction = async (action: "enroll" | "query") => {
    if (!draftId) {
      throw new Error("Guarda la solicitud antes de operar el equipo en Zero Touch");
    }
    const result = await requestJson<{
      ok?: boolean;
      error?: string;
      remoteStatusCode?: number | null;
      resultMessage?: string | null;
      serviceDetails?: string | null;
      deviceState?: string | null;
      deliveryStatus?: DeliveryStatus;
    }>("/api/equality", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action,
        draftId,
        deviceUid: imeiDigits,
      }),
    });

    if (!result.ok || result.data?.ok === false) {
      throw new Error(
        result.data?.error ||
          (action === "enroll"
            ? "No se pudo inscribir el equipo en Zero Touch"
            : "No se pudo validar la entrega del dispositivo")
      );
    }

    return result.data;
  };

  const enrollDeviceBeforeFinalize = async (
    options: { automatic?: boolean } = {}
  ) => {
    if (iphoneFactory) {
      return false;
    }

    if (!ensureDeliveryReadyToRequest("inscribir el equipo")) {
      return false;
    }

    try {
      setEnrollingDelivery(true);
      setNotice(null);
      setDeliveryValidation(null);
      setAndroidEnrollment({
        status: "enrolling",
        message: options.automatic
          ? "Inscribiendo automaticamente el dispositivo en Zero Touch..."
          : "Reintentando la inscripcion del dispositivo en Zero Touch...",
        checkedAt: null,
      });

      const result = await requestDeliveryAction("enroll");

      setAndroidEnrollment({
        status: "enrolled",
        message:
          result.resultMessage ||
          "Equipo inscrito correctamente. Ya puedes validar la entrega.",
        checkedAt: new Date().toISOString(),
      });

      setNotice({
        text:
          result.resultMessage ||
          "Equipo inscrito correctamente. Ya puedes validar la entrega.",
        tone: "emerald",
      });
      return true;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "No se pudo inscribir el equipo en Zero Touch";
      setAndroidEnrollment({
        status: "error",
        message,
        checkedAt: new Date().toISOString(),
      });
      setNotice({
        text: message,
        tone: "red",
      });
      return false;
    } finally {
      setEnrollingDelivery(false);
    }
  };

  const validateDeliveryBeforeFinalize = async () => {
    if (!iphoneFactory && !androidEnrollmentReady) {
      setNotice({
        text: "Espera a que finalice la inscripcion automatica antes de validar la entrega.",
        tone: "amber",
      });
      return;
    }

    if (!ensureDeliveryReadyToRequest("validar la entrega")) {
      return;
    }

    try {
      setValidatingDelivery(true);
      setNotice(null);

      const result = await requestDeliveryAction("query");

      const nextValidation: DeliveryValidationState = {
        checkedAt: new Date().toISOString(),
        deviceState: result.deviceState || null,
        remoteStatusCode: result.remoteStatusCode || null,
        resultMessage: result.resultMessage || null,
        serviceDetails: result.serviceDetails || null,
        status: result.deliveryStatus || null,
      };

      setDeliveryValidation(nextValidation);

      if (result.deliveryStatus?.ready) {
        setNotice({
          text:
            result.deliveryStatus.detail ||
            "Zero Touch confirmo que el equipo esta 100% entregable.",
          tone: "emerald",
        });
        return;
      }

      setNotice({
        text:
          result.deliveryStatus?.detail ||
          result.resultMessage ||
          "Zero Touch aun no confirma que el equipo este entregable.",
        tone: "amber",
      });
    } catch (error) {
      setDeliveryValidation(null);
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo validar la entrega del dispositivo",
        tone: "red",
      });
    } finally {
      setValidatingDelivery(false);
    }
  };

  useEffect(() => {
    if (
      wizardStep !== 5 ||
      iphoneFactory ||
      entregaSinVerificacionAutorizada ||
      !imeiValido ||
      !stepClienteReady ||
      !stepEquipoReady ||
      !stepContratoReady ||
      !stepDocumentosReady ||
      androidEnrollment.status !== "idle" ||
      enrollingDelivery ||
      validatingDelivery
    ) {
      return;
    }

    const enrollmentKey = `${draftId ?? "new"}:${imeiDigits}`;

    if (androidAutoEnrollmentKeyRef.current === enrollmentKey) {
      return;
    }

    androidAutoEnrollmentKeyRef.current = enrollmentKey;
    void enrollDeviceBeforeFinalize({ automatic: true });
  }, [
    androidEnrollment.status,
    draftId,
    enrollingDelivery,
    entregaSinVerificacionAutorizada,
    imeiDigits,
    imeiValido,
    iphoneFactory,
    stepClienteReady,
    stepContratoReady,
    stepDocumentosReady,
    stepEquipoReady,
    validatingDelivery,
    wizardStep,
  ]);

  const clearStepTwoFields = () => {
    if (firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending) {
      setStepTwoClearConfirmOpen(false);
      setNotice({
        text: "El equipo está protegido porque el contrato ya fue enviado a firma.",
        tone: "amber",
      });
      return;
    }

    setRestoredEquipmentCatalogId(null);
    setEquipoMarca("");
    setEquipoModelo("");
    setImei("");
    setValorEquipoTotal("");
    setCuotaInicial("");
    setPlazoMeses("");
    setSimulatorInitialPaymentPercentage(DEFAULT_SIMULATOR_INITIAL_PAYMENT_PERCENTAGE);
    if (simulatorMode) {
      setSimulatorPlanResetGeneration((current) => current + 1);
    }
    setStepTwoClearConfirmOpen(false);
    setDraftStatus("idle");
    setDraftErrorMessage("");
    setNotice({
      text: "Se limpiaron únicamente los datos editables de equipo y plan.",
      tone: "emerald",
    });
  };

  const resetForm = () => {
    setCustomerFormRevision(value => value + 1);
    setMissingIdentitySurname("");
    setMissingIdentityReviewError("");
    setClientTouchedFields({});
    setClientValidationAttempted(false);
    cancelPendingDraftAutosave(true);
    applyingDraftRef.current = false;
    deliveryEvidenceDeviceIdentityRef.current = deliveryEvidenceDeviceIdentity({
      platform: devicePlatform || "android",
      brand: "",
      model: "",
      imei: "",
    });

    setWizardStep(1);
    setDraftId(null);
    analystDataSnapshotRef.current = null;
    setAnalystDataRevision(0);
    analystFinancialSnapshotRef.current = null;
    analystEvidenceSnapshotRef.current = null;
    setAnalystFinancialRevision(0);
    setAnalystEvidenceRevision(0);
    setFirmaSeguroPendingDraftId(null);
    setDraftStatus("idle");
    updateDraftResumeHydration(false);
    restoredDraftSnapshotRef.current = null;
    setDraftErrorMessage("");
    setClienteNombre("");
    setClientePrimerNombre("");
    setClientePrimerApellido("");
    setClienteSegundoApellido("");
    preservedCanonicalClientNameRef.current = null;
    setClienteTipoDocumento(DOCUMENT_TYPE_OPTIONS[0].value);
    setClienteDireccion("");
    setClienteDocumento("");
    setClienteFechaNacimiento("");
    setClienteFechaExpedicion("");
    setClienteTelefono("");
    setClienteCorreo("");
    setClienteDepartamento("");
    setClienteCiudad("");
    setClienteGenero("");
    setClienteEstadoCivil("");
    setClienteEstrato("");
    setDataCreditoAssessmentId(null);
    setDataCreditoResumeErrorCode(null);
    setDataCreditoApproval(null);
    setDataCreditoBypassed(false);
    setReferenciaFamiliar1Nombre("");
    setReferenciaFamiliar1Parentesco("");
    setReferenciaFamiliar1Telefono("");
    setReferenciaFamiliar2Nombre("");
    setReferenciaFamiliar2Parentesco("");
    setReferenciaFamiliar2Telefono("");
    setEquipoMarca("");
    setEquipoModelo("");
    setRestoredEquipmentCatalogId(null);
    setImei("");
    setFirmaSeguroImeiCorrectionValue("");
    setFirmaSeguroImeiCorrectionReason("");
    setFirmaSeguroDraftCorrectionPending(false);
    setFirmaSeguroFinancialCorrectionPending(false);
    setFirmaSeguroIdentityCorrectionPending(false);
    auditedIdentityCorrectionRef.current = false;
    setValorEquipoTotal("");
    setCuotaInicial("");
    setPlazoMeses(
      String(
        normalizeCreditInstallments(
          creditSettings.plazoCuotas,
          DEFAULT_CREDIT_INSTALLMENTS,
          creditSettings.plazoMaximoCuotas
        )
      )
    );
    setTasaInteresEa(String(creditSettings.tasaInteresEa));
    setFianzaPorcentaje(
      String(
        creditSettings.fianzaPorcentaje ?? DEFAULT_FIANCO_SURETY_PERCENTAGE
      )
    );
    setFechaPrimerPago(
      getDefaultFirstPaymentDate(new Date(), frecuenciaPagoCredito)
    );
    setContratoAceptado(false);
    setContratoFotoDataUrl("");
    setContratoFotoAudit(null);
    setIphoneSelfieCedulaDataUrl("");
    setIphoneSelfieCedulaAudit(null);
    setContratoCedulaFrenteDataUrl("");
    setContratoCedulaFrenteAudit(null);
    setContratoCedulaRespaldoDataUrl("");
    setContratoCedulaRespaldoAudit(null);
    setFotoEntregaDataUrl("");
    setFotoEntregaAudit(null);
    setFotoRemisionDataUrl("");
    setFotoRemisionAudit(null);
    setContratoVideoAprobacionDataUrl("");
    setContratoVideoAprobacionAudit(null);
    setContratoFirmaDataUrl("");
    setOtpCodeGenerated("");
    setOtpCodeTyped("");
    setOtpVerifiedAt("");
    setPagareAceptado(false);
    setCartaAceptada(false);
    setAutorizacionDatosAceptada(false);
    setHolderAuthorizationDraft(null);
    setFirmaSeguroDraftProcess(null);
    setDeliveryValidation(null);
    setAndroidEnrollment(EMPTY_ANDROID_ENROLLMENT_STATE);
    androidAutoEnrollmentKeyRef.current = "";
    setIphoneEnrollmentVerified(false);
    setIphoneEnrollmentConfirmedAt("");
    setIphoneEnrollmentReview(null);
    iphoneEnrollmentReviewIdRef.current = "";
    setPersistedIphoneClosureFingerprint("");
    setDraftDevicePlatform(devicePlatform);
    veriffClientFormUnlockedRef.current = false;
    veriffRefreshGenerationRef.current += 1;
    veriffRefreshFlightRef.current = null;
    setVeriffRefreshing(false);
    setVeriffValidation(null);
    setVeriffRetryPolicy(EMPTY_VERIFF_RETRY_POLICY);
    setIdentityValidationModalOpen(false);
    setIdentityClientDetailsOpen(false);
    setVeriffQrDataUrl("");
    setVeriffInlineMessage("");
    setVeriffPreparationError(null);
    setVeriffMediaItems([]);
    setVeriffMediaError("");
    veriffAutoSessionRef.current = false;
    setCameraSlot(null);
    setMobileCaptureSession(null);
    setMobileCaptureQrDataUrl("");
    mobileCaptureAppliedRef.current = "";
    setSignaturePadKey((current) => current + 1);
    replaceDraftInUrl(null);
    void loadCreditSettings();
  };

  const upsertCredit = (item: CreditItem) => {
    setCredits((current) => {
      const next = current.some((credit) => credit.id === item.id)
        ? current.map((credit) => (credit.id === item.id ? item : credit))
        : [item, ...current];

      return next.sort((a, b) => {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
    });
    setSelectedId(item.id);
  };

  const saveCurrentDraft = async (
    currentStepOverride = resolvePersistedDraftStep(canAdminMoveFreelyInFactory
      ? Math.min(nextFactoryStep.id, Math.max(2, wizardStep))
      : wizardStep),
    advanceClient = false,
    options: { verifyHolderAuthorizations?: boolean } = {}
  ) => {
    const expectedAuthorizations = options.verifyHolderAuthorizations
      ? readCreditAuthorizationChoices(factoryDraftPayload.autorizacionesTitular)
      : null;
    if (options.verifyHolderAuthorizations && !hasRequiredCreditAuthorizations(expectedAuthorizations)) {
      throw new Error("Completa las autorizaciones necesarias con el titular.");
    }
    const closureFingerprintAtSave = currentIphoneClosureFingerprint;
    const item = await saveDraftPayloadForVeriff(
      factoryDraftPayload,
      currentStepOverride,
      draftId,
      firmaSeguroProcessSigned && currentStepOverride >= 5 ? "DELIVERY_EVIDENCE" : "FULL",
      advanceClient ? "ADVANCE_CLIENT" : undefined
    );
    if (options.verifyHolderAuthorizations) {
      const storedAuthorizations = readCreditAuthorizationChoices(item.payload?.autorizacionesTitular);
      const storedHolderKey = creditAuthorizationHolderKey(
        String(item.payload?.clienteTipoDocumento ?? ""),
        String(item.payload?.clienteDocumento ?? item.clienteDocumento ?? ""),
        String(item.payload?.clienteTelefono ?? item.clienteTelefono ?? ""),
      );
      if (storedHolderKey !== authorizationHolderKey || JSON.stringify(storedAuthorizations) !== JSON.stringify(expectedAuthorizations)) {
        throw new Error("Las autorizaciones guardadas cambiaron. Revisa la solicitud antes de enviarla a firma.");
      }
      if (draftId === null && storedAuthorizations) {
        setHolderAuthorizationDraft({ draftId: item.id, holderKey: storedHolderKey, choices: storedAuthorizations });
      }
    }
    setPersistedIphoneClosureFingerprint(closureFingerprintAtSave);
    return item.id;
  };

  const retryStepTwoDraftSave = async () => {
    if (!draftId || draftStatus === "saving") {
      return;
    }

    cancelPendingDraftAutosave();
    setDraftStatus("saving");
    setDraftErrorMessage("");

    try {
      await saveCurrentDraft(2);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "No se pudo guardar el borrador";
      setDraftStatus("error");
      setDraftErrorMessage(message);
      setNotice({ text: message, tone: "red" });
    }
  };

  const submitFirmaSeguroDraft = async (currentDraftId: number, originalDispatchId?: string) => {
    if (resolvePersistedDraftStep(4) < 3) {
      recoverEquipmentImeiConfirmation(currentDraftId);
      throw Object.assign(new Error("Revisa el IMEI en Equipo y plan y pulsa Continuar para confirmarlo."), { code: "IMEI_CONFIRMATION_REQUIRED" });
    }
    const result = await requestJson<FirmaSeguroResponse>(
      `/api/creditos/borradores/${currentDraftId}/firma-seguro`,
      {
        method: "POST",
        ...(originalDispatchId ? { headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idempotencyKey: originalDispatchId }) } : {}),
      }
    );

    if (!result.ok || !result.data?.ok) {
      const code = result.data?.code;
      if (code === "IMEI_CONFIRMATION_REQUIRED") {
        recoverEquipmentImeiConfirmation(currentDraftId);
        throw Object.assign(new Error(formatCreditDraftSaveError(result.data)), { code });
      }
      setFirmaSeguroIdentityReviewDraftId(code === "FIRMASEGURO_IDENTITY_COMPONENTS_REQUIRED" ? currentDraftId : null);
      if (code === CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE) {
        handleDataCreditoFinancialTermsOutdated();
      }
      const safeCode = typeof code === "string" && /^[A-Z][A-Z0-9_]{2,79}$/.test(code) ? code : null;
      const failure = new Error(formatFirmaSeguroApiFailure(result.data, "No se pudo enviar el expediente a FirmaSeguro") + (safeCode ? ` Código: ${safeCode}.` : ""));
      Object.assign(failure, { code: safeCode });
      throw failure;
    }

    setFirmaSeguroIdentityReviewDraftId(null);
    setFirmaSeguroDraftProcess(result.data.process || null);
    setFirmaSeguroDispatchSnapshot({ draftId: currentDraftId, dispatch: null });
    setFirmaSeguroPendingDraftId((pending) => pending === currentDraftId ? null : pending);
    return result.data;
  };

  const readFirmaSeguroDispatchState = async (currentDraftId: number, signal?: AbortSignal): Promise<DraftSignatureStateLookupResult> => {
    const result = await requestJson<DraftSignatureStateLookupResult>(
      `/api/creditos/borradores/${currentDraftId}/estado-proceso`,
      { method: "GET", cache: "no-store", timeoutMs: 20_000, signal },
    );
    if (!result.ok || !result.data?.ok || result.data.draftId !== currentDraftId ||
      !Object.prototype.hasOwnProperty.call(result.data, "signatureDispatch")) {
      return { ok: false, error: result.data?.error || "No se pudo comprobar el envío de firma. Consulta el estado antes de continuar." };
    }
    const dispatch = readPendingDraftSignatureDispatch(result.data.signatureDispatch);
    if (currentEquipmentDraftIdRef.current !== currentDraftId || signal?.aborted) {
      throw new Error("La solicitud cambió durante la consulta. Actualiza el caso vigente.");
    }
    setFirmaSeguroDispatchSnapshot({ draftId: currentDraftId, dispatch });
    return { ok: true, draftId: currentDraftId, signatureDispatch: dispatch };
  };

  const refreshFirmaSeguroDraftProcess = async () => {
    if (firmaSeguroRefreshFlightRef.current) return null;
    if (!draftId) {
      setNotice({
        text: "Guarda o envia primero el borrador a FirmaSeguro.",
        tone: "amber",
      });
      return null;
    }

    const refreshGeneration = firmaSeguroRefreshGenerationRef.current + 1;
    firmaSeguroRefreshGenerationRef.current = refreshGeneration;
    const controller = new AbortController();
    firmaSeguroRefreshFlightRef.current = controller;
    const expectedProcessUuid = firmaSeguroDraftProcess?.processUuid;
    const isCurrentRefresh = () => !controller.signal.aborted &&
      firmaSeguroRefreshGenerationRef.current === refreshGeneration &&
      firmaSeguroRefreshBindingRef.current.draftId === draftId &&
      firmaSeguroRefreshBindingRef.current.processUuid === expectedProcessUuid;

    try {
      setFirmaSeguroRefreshing(true);
      setNotice(null);

      const result = await requestJson<FirmaSeguroResponse>(
        `/api/creditos/borradores/${draftId}/firma-seguro?refresh=1`,
        { method: "GET", signal: controller.signal },
      );

      if (!isCurrentRefresh()) {
        return null;
      }

      if (!result.ok || !result.data?.ok) {
        throw new Error(
          formatFirmaSeguroApiFailure(
            result.data,
            "No se pudo actualizar el estado de FirmaSeguro"
          )
        );
      }

      const process = result.data.process || null;
      if (expectedProcessUuid && process?.processUuid !== expectedProcessUuid) {
        processLiveStatus.retry();
        throw new Error("La versión de firma cambió. Consulta nuevamente el estado de la solicitud actual.");
      }
      const processUiState = resolveFirmaSeguroProcessUiState(process);
      const draftResult = await requestJson<CreditDraftSingleResponse>(
        `/api/creditos/borradores?id=${draftId}`,
        { timeoutMs: 20_000, signal: controller.signal },
      );
      if (!isCurrentRefresh()) {
        return null;
      }
      if (!draftResult.ok || !draftResult.data?.item) {
        throw new Error("No se pudo verificar la solicitud vigente después de consultar FirmaSeguro.");
      }
      const currentPayload = draftResult.data.item.payload || {};
      const dispatchState = await readFirmaSeguroDispatchState(draftId, controller.signal);
      if (!isCurrentRefresh()) return null;
      if (!dispatchState.ok) throw new Error(dispatchState.error);
      const unresolvedDispatch = readPendingDraftSignatureDispatch(dispatchState.signatureDispatch);
      const identityCorrectionPending =
        currentPayload.firmaSeguroIdentityCorrectionPending === true;
      setFirmaSeguroIdentityCorrectionPending(identityCorrectionPending);
      auditedIdentityCorrectionRef.current = hasAuditedCreditIdentityCorrection(currentPayload);
      setFirmaSeguroDraftProcess(process);
      setFirmaSeguroPendingDraftId((pending) => pending === draftId ? null : pending);
      if (createClientMode) processLiveStatus.retry();

      if (unresolvedDispatch) {
        setNotice({ text: pendingDraftSignatureMessage(unresolvedDispatch), tone: "amber" });
      } else if (identityCorrectionPending) {
        setWizardStep(4);
        setNotice({
          text: "La identidad fue corregida. Espera la nueva firma antes de generar la remisión.",
          tone: "amber",
        });
      } else if (processUiState === "signed") {
        setNotice({
          text: iphoneFactory
            ? "FirmaSeguro reporto firma exitosa. Espera la aprobacion del analista de enrolamiento para finalizar el credito."
            : "FirmaSeguro reporto firma exitosa. Ahora valida la entrega y finaliza el credito.",
          tone: "emerald",
        });
      } else if (processUiState === "error") {
        setNotice({
          text: `FirmaSeguro reportó un error: ${formatFirmaSeguroProcessIssue(
            process
          )}`,
          tone: "red",
        });
      } else {
        setNotice({
          text: "FirmaSeguro aun no reporta firma exitosa.",
          tone: "amber",
        });
      }

      return process;
    } catch (error) {
      if (!isCurrentRefresh()) {
        return null;
      }
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo consultar FirmaSeguro",
        tone: "red",
      });
      return null;
    } finally {
      if (firmaSeguroRefreshFlightRef.current === controller) firmaSeguroRefreshFlightRef.current = null;
      if (firmaSeguroRefreshGenerationRef.current === refreshGeneration) {
        setFirmaSeguroRefreshing(false);
      }
    }
  };

  const correctFirmaSeguroImei = async () => {
    if (factoryClosingOperationInFlightRef.current) return;
    const correctedImei = firmaSeguroImeiCorrectionValue.trim();
    const expectedCurrentImei = String(
      firmaSeguroDraftProcess?.draftImei || imeiDigits
    ).replace(/\D/g, "");
    const hadApprovedEnrollment = Boolean(iphoneEnrollmentReview);
    const previousProcessWasSigned = firmaSeguroProcessSigned;
    const expectedProcessUuid = String(
      firmaSeguroDraftProcess?.processUuid || ""
    ).trim();
    const reason = firmaSeguroImeiCorrectionReason.trim();

    if (!canSeeInternalPricing || !draftId) {
      setNotice({
        text: "Solo el administrador central puede corregir el IMEI de un proceso de FirmaSeguro.",
        tone: "red",
      });
      return;
    }
    if (!/^\d{15}$/.test(correctedImei)) {
      setNotice({
        text: "El IMEI corregido debe tener exactamente 15 numeros.",
        tone: "amber",
      });
      return;
    }
    if (correctedImei === expectedCurrentImei) {
      setNotice({
        text: "Ingresa un IMEI diferente al que ya tiene la solicitud.",
        tone: "amber",
      });
      return;
    }
    if (reason.length < 5) {
      setNotice({
        text: "Escribe el motivo de la correccion para dejar la trazabilidad administrativa.",
        tone: "amber",
      });
      return;
    }
    if (
      (!firmaSeguroProcessSigned && !firmaSeguroProcessFailed) ||
      !expectedProcessUuid
    ) {
      setNotice({
        text: "Actualiza FirmaSeguro: solo se puede reemplazar un proceso firmado o fallido.",
        tone: "amber",
      });
      return;
    }

    const correctionConfirmed = window.confirm(
      [
        "Confirma la correccion del IMEI:",
        `${previousProcessWasSigned ? "IMEI firmado actual" : "IMEI del intento fallido"}: ${expectedCurrentImei}`,
        `IMEI nuevo: ${correctedImei}`,
        previousProcessWasSigned
          ? "El contrato firmado quedara como historico y el cliente debera firmar uno nuevo."
          : "El intento fallido quedara como historico y deberas enviar un contrato nuevo.",
        ...(hadApprovedEnrollment
          ? [
              "El enrolamiento aprobado quedara reemplazado y se conservara como historico.",
              "El especialista debera aprobar nuevamente el enrolamiento para el IMEI corregido.",
              "Las fotos activas de entrega y remision se archivaran y deberan cargarse de nuevo.",
            ]
          : []),
      ].join("\n")
    );
    if (!correctionConfirmed) {
      return;
    }

    factoryClosingOperationInFlightRef.current = true;
    try {
      cancelPendingDraftAutosave(true);
      firmaSeguroRefreshGenerationRef.current += 1;
      setFirmaSeguroRefreshing(false);
      setFirmaSeguroImeiCorrecting(true);
      setNotice(null);
      const result = await requestJson<FirmaSeguroResponse>(
        `/api/creditos/borradores/${draftId}/firma-seguro`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "CORREGIR_IMEI",
            imei: correctedImei,
            reason,
            expectedCurrentImei,
            expectedProcessUuid,
            expectedEnrollmentReviewId: iphoneEnrollmentReview?.id || null,
          }),
        }
      );

      if (!result.ok || !result.data?.ok) {
        throw new Error(
          result.data?.error || "No se pudo corregir el IMEI de la solicitud"
        );
      }
      const enrollmentWasSuperseded =
        hadApprovedEnrollment ||
        Boolean(result.data.enrollmentReapprovalRequired);

      setImei(correctedImei);
      setFirmaSeguroImeiCorrectionValue(correctedImei);
      setFirmaSeguroImeiCorrectionReason("");
      setFirmaSeguroSignedCorrectionFrequency(signedCreditRemission?.frecuenciaPago || frecuenciaPagoCredito);
      setFirmaSeguroDraftCorrectionPending(true);
      setFirmaSeguroFinancialCorrectionPending(false);
      setFirmaSeguroDraftProcess(null);
      setDeliveryValidation(null);
      setAndroidEnrollment(EMPTY_ANDROID_ENROLLMENT_STATE);
      androidAutoEnrollmentKeyRef.current = "";
      setIphoneEnrollmentVerified(false);
      setIphoneEnrollmentConfirmedAt("");
      setIphoneEnrollmentReview(null);
      iphoneEnrollmentReviewIdRef.current = "";
      setPersistedIphoneClosureFingerprint("");
      setFotoEntregaDataUrl("");
      setFotoEntregaAudit(null);
      setFotoRemisionDataUrl("");
      setFotoRemisionAudit(null);
      setWizardStep(2);
      setDraftStatus("saved");
      setNotice({
        text: enrollmentWasSuperseded
          ? "IMEI corregido. Confirma nuevamente sus 15 dígitos para preparar la nueva firma. La firma, el enrolamiento y las fotos anteriores se conservan como históricos; el equipo requiere un nuevo enrolamiento después de firmar."
          : "IMEI corregido. Confirma nuevamente sus 15 dígitos antes de enviar la nueva firma. El expediente anterior se conserva como histórico.",
        tone: "amber",
      });
    } catch (error) {
      let correctionWasCommitted = false;

      try {
        const params = new URLSearchParams({ id: String(draftId) });
        const draftResult = await requestJson<CreditDraftSingleResponse>(
          `/api/creditos/borradores?${params.toString()}`,
          { timeoutMs: 20_000 }
        );
        const authoritativeDraft = draftResult.data?.item || null;
        const authoritativeImei = String(
          authoritativeDraft?.imei ||
            authoritativeDraft?.payload?.imei ||
            authoritativeDraft?.payload?.deviceUid ||
            ""
        ).replace(/\D/g, "");

        if (
          draftResult.ok &&
          authoritativeDraft &&
          authoritativeImei === correctedImei
        ) {
          applyDraftPayload(authoritativeDraft);
          const processResult = await requestJson<FirmaSeguroResponse>(
            `/api/creditos/borradores/${draftId}/firma-seguro`
          );
          setFirmaSeguroDraftProcess(
            processResult.ok && processResult.data?.ok
              ? processResult.data.process || null
              : null
          );
          if (processResult.ok && processResult.data?.ok) {
            setFirmaSeguroPendingDraftId((pending) => pending === draftId ? null : pending);
          }
          setFirmaSeguroImeiCorrectionValue(correctedImei);
          setFirmaSeguroImeiCorrectionReason("");
          correctionWasCommitted = true;
        }
      } catch {
        // Conserva el error original si tampoco fue posible reconciliar.
      }

      if (correctionWasCommitted) {
        setNotice({
          text:
            "La conexion se interrumpio, pero confirmamos que el IMEI si fue corregido. Envia el expediente nuevo a FirmaSeguro.",
          tone: "amber",
        });
        return;
      }
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudo corregir el IMEI de la solicitud",
        tone: "red",
      });
    } finally {
      factoryClosingOperationInFlightRef.current = false;
      setFirmaSeguroImeiCorrecting(false);
    }
  };

  const correctSignedFinancialTerms = async (
    options: { installmentsOnly?: boolean } = {}
  ) => {
    if (factoryClosingOperationInFlightRef.current) return;
    const expectedProcessUuid = String(
      firmaSeguroDraftProcess?.processUuid || ""
    ).trim();
    const expectedFinancialTermsChecksum = String(
      firmaSeguroDraftProcess?.financialTermsChecksum || ""
    ).trim();
    const isCurrentCorrectionRequest = () =>
      firmaSeguroRefreshBindingRef.current.draftId === draftId &&
      firmaSeguroRefreshBindingRef.current.processUuid === expectedProcessUuid;
    // A term-only correction must use the signed amounts, even if another
    // administration form has unsubmitted changes to price or down payment.
    const valorEquipoTotal = options.installmentsOnly
      ? Number(signedCreditRemission?.valorVenta)
      : Number(signedTermsCorrectionSale.replace(/\D/g, ""));
    const cuotaInicial = options.installmentsOnly
      ? Number(signedCreditRemission?.valorInicial)
      : Number(signedTermsCorrectionInitial.replace(/\D/g, ""));
    const plazoMeses = Number(
      signedTermsCorrectionInstallments.replace(/\D/g, "")
    );
    const reason = signedTermsCorrectionReason.trim();

    if (!canSeeInternalPricing || !draftId) {
      setNotice({
        text: "Solo el administrador central puede corregir valores después de la firma.",
        tone: "red",
      });
      return;
    }
    if (
      options.installmentsOnly &&
      (!canCorrectStepTwoInstallments || wizardStep !== 2)
    ) {
      setNotice({
        text: "Actualiza el contrato firmado vigente antes de corregir las cuotas.",
        tone: "amber",
      });
      return;
    }
    if (
      !expectedProcessUuid ||
      !expectedFinancialTermsChecksum ||
      !firmaSeguroProcessSigned
    ) {
      setNotice({
        text: "Actualiza la firma vigente antes de corregir los valores.",
        tone: "amber",
      });
      return;
    }
    if (
      !Number.isSafeInteger(valorEquipoTotal) ||
      valorEquipoTotal <= 0 ||
      !Number.isSafeInteger(cuotaInicial) ||
      cuotaInicial < 0 ||
      cuotaInicial >= valorEquipoTotal ||
      !Number.isSafeInteger(plazoMeses) ||
      plazoMeses <= 0
    ) {
      setNotice({
        text: "Revisa el valor de venta, la inicial y el plazo antes de continuar.",
        tone: "red",
      });
      return;
    }
    if (reason.length < 5) {
      setNotice({
        text: "Escribe el motivo de la corrección de valores.",
        tone: "amber",
      });
      return;
    }
    if (
      options.installmentsOnly &&
      !creditInstallmentOptions.includes(String(plazoMeses))
    ) {
      setNotice({
        text: "Selecciona un número de cuotas dentro de las condiciones autorizadas.",
        tone: "red",
      });
      return;
    }
    if (
      options.installmentsOnly &&
      plazoMeses === signedCreditRemission?.numeroCuotas
    ) {
      setNotice({
        text: "Selecciona un número de cuotas diferente al del contrato actual.",
        tone: "amber",
      });
      return;
    }

    const confirmed = window.confirm(
      [
        "Confirma la corrección de los valores firmados:",
        `Valor de venta: ${currency(valorEquipoTotal)}`,
        `Inicial: ${currency(cuotaInicial)}`,
        `Plazo: ${plazoMeses} cuotas`,
        "El contrato actual quedará como histórico y el cliente deberá firmar una nueva versión.",
        "La foto de remisión anterior se archivará y deberá cargarse de nuevo.",
      ].join("\n")
    );
    if (!confirmed) return;

    const requestFingerprint = JSON.stringify({
      draftId,
      expectedProcessUuid,
      expectedFinancialTermsChecksum,
      reason,
      valorEquipoTotal,
      cuotaInicial,
      plazoMeses,
    });
    const previousRequest = signedTermsCorrectionRequestRef.current;
    const idempotencyKey =
      previousRequest?.fingerprint === requestFingerprint
        ? previousRequest.idempotencyKey
        : window.crypto.randomUUID();
    signedTermsCorrectionRequestRef.current = {
      fingerprint: requestFingerprint,
      idempotencyKey,
    };

    factoryClosingOperationInFlightRef.current = true;
    try {
      cancelPendingDraftAutosave(true);
      firmaSeguroRefreshGenerationRef.current += 1;
      setFirmaSeguroRefreshing(false);
      setSignedTermsCorrectionBusy(true);
      setNotice(null);
      const result = await requestJson<FirmaSeguroFinancialCorrectionResponse>(
        `/api/creditos/borradores/${draftId}/terminos-firmados`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            idempotencyKey,
            expectedProcessUuid,
            expectedFinancialTermsChecksum,
            reason,
            valorEquipoTotal,
            cuotaInicial,
            plazoMeses,
          }),
        }
      );
      if (!isCurrentCorrectionRequest()) return;
      if (!result.ok || !result.data?.ok) {
        throw new Error(
          result.data?.error || "No se pudieron corregir los valores firmados"
        );
      }

      setValorEquipoTotal(String(valorEquipoTotal));
      setCuotaInicial(String(cuotaInicial));
      setPlazoMeses(String(plazoMeses));
      setFirmaSeguroFinancialCorrectionPending(true);
      setFirmaSeguroDraftProcess(null);
      setFirmaSeguroPendingDraftId(null);
      setFotoRemisionDataUrl("");
      setFotoRemisionAudit(null);
      setPersistedIphoneClosureFingerprint("");
      setWizardStep(4);
      setDraftStatus("saved");
      setSignedTermsCorrectionReason("");
      signedTermsCorrectionRequestRef.current = null;
      setNotice({
        text: "Valores corregidos. El contrato anterior quedó en el historial; envía la nueva versión a FirmaSeguro. La remisión se generará con los valores de la nueva firma.",
        tone: "amber",
      });
    } catch (error) {
      if (!isCurrentCorrectionRequest()) return;
      let correctionWasCommitted = false;

      try {
        const params = new URLSearchParams({ id: String(draftId) });
        const draftResult = await requestJson<CreditDraftSingleResponse>(
          `/api/creditos/borradores?${params.toString()}`,
          { timeoutMs: 20_000 }
        );
        const authoritativeDraft = draftResult.data?.item || null;
        const authoritativePayload = authoritativeDraft?.payload || {};

        if (!isCurrentCorrectionRequest()) return;
        if (
          draftResult.ok &&
          authoritativeDraft &&
          authoritativeDraft.id === draftId &&
          authoritativePayload.firmaSeguroFinancialCorrectionPending === true &&
          String(
            authoritativePayload.firmaSeguroFinancialCorrectionId || ""
          ).trim() === idempotencyKey
        ) {
          const processResult = await requestJson<FirmaSeguroResponse>(
            `/api/creditos/borradores/${draftId}/firma-seguro`
          );
          if (!isCurrentCorrectionRequest()) return;
          applyDraftPayload(authoritativeDraft);
          setFirmaSeguroDraftProcess(
            processResult.ok && processResult.data?.ok
              ? processResult.data.process || null
              : null
          );
          setFirmaSeguroPendingDraftId(null);
          setFirmaSeguroFinancialCorrectionPending(true);
          setFotoRemisionDataUrl("");
          setFotoRemisionAudit(null);
          setPersistedIphoneClosureFingerprint("");
          setWizardStep(4);
          setDraftStatus("saved");
          setSignedTermsCorrectionReason("");
          signedTermsCorrectionRequestRef.current = null;
          correctionWasCommitted = true;
        }
      } catch {
        // Conserva el error original y la clave para reintentar la misma operación.
      }

      if (correctionWasCommitted) {
        setNotice({
          text: "La conexión se interrumpió, pero confirmamos que los valores sí fueron corregidos. Envía la nueva versión a FirmaSeguro.",
          tone: "amber",
        });
        return;
      }
      setNotice({
        text:
          error instanceof Error
            ? error.message
            : "No se pudieron corregir los valores firmados",
        tone: "red",
      });
    } finally {
      factoryClosingOperationInFlightRef.current = false;
      setSignedTermsCorrectionBusy(false);
    }
  };

  const createCredit = async (
    options: {
      allowPendingDelivery?: boolean;
      firmaSeguroPasoContratos?: boolean;
      firmaSeguroProcessUuid?: string;
    } = {}
  ) => {
    if (provider.waiting || (auco && !aucoSigned)) {
      setNotice({ text: "Confirma la identidad y el folio firmado antes del cierre.", tone: "amber" });
      return null;
    }
    const acceptsByFirmaSeguro = !auco && Boolean(options.firmaSeguroPasoContratos);
    if (factoryClosingOperationInFlightRef.current) return null;
    const documentsReadyForCreate = acceptsByFirmaSeguro
      ? firmaSeguroProcessSigned
      : stepDocumentosReady;
    const requiredEvidenceReadyForCreate = iphoneRequiredEvidenceReady;
    const deliveryReadyForCreate =
      (Boolean(options.allowPendingDelivery) || deliveryRequirementReady) &&
      requiredEvidenceReadyForCreate;
    const readyToCreate =
      dataCreditoFlowReady &&
      stepClienteReady &&
      stepEquipoReady &&
      stepContratoReady &&
      documentsReadyForCreate &&
      deliveryReadyForCreate;

    if (iphoneInstallmentLimitExceeded) {
      setNotice({
        text: visibleIphoneInstallmentLimitMessage,
        tone: "red",
      });
      return null;
    }

    if (dataCreditoVeriffDocumentRejected) {
      setNotice({
        text: dataCreditoVeriffDocumentRejectionMessage,
        tone: "red",
      });
      return null;
    }

    if (!dataCreditoFlowReady) {
      setNotice({
        text: "Debes obtener una precalificación aprobada antes de finalizar el crédito.",
        tone: "red",
      });
      return null;
    }

    if (veriffUnavailableForDataCredito) {
      setNotice({
        text:
          "La validación de identidad está temporalmente no disponible. Esto no corresponde a un rechazo crediticio.",
        tone: "amber",
      });
      return null;
    }

    if (!iphoneRequiredEvidenceReady) {
      setNotice({
        text: deliveryPendingMessage,
        tone: "amber",
      });
      return null;
    }

    if (!contactPhoneValidation.ok) {
      setNotice({
        text: contactPhoneValidation.message,
        tone: "red",
      });
      return null;
    }

    if (!readyToCreate) {
      setNotice({
        text: acceptsByFirmaSeguro
          ? veriffRequired && !veriffApproved
            ? "Veriff debe aprobar la identidad antes de finalizar el credito."
            : iphoneFactory
              ? "FirmaSeguro debe reportar firma exitosa y debes completar el control iPhone antes de finalizar el credito."
              : "FirmaSeguro debe reportar firma exitosa y debes validar la entrega antes de finalizar el credito."
          : veriffRequired && !veriffApproved
            ? "Veriff debe aprobar la identidad antes de finalizar la venta."
            : iphoneFactory
              ? "Completa cliente, equipo, identidad, contratos, control iPhone y evidencias antes de finalizar la venta."
              : "Completa el flujo de cliente, equipo, identidad, contratos y valida el equipo antes de finalizar la venta.",
        tone: "red",
      });
      return null;
    }

    const creditCreateStartedAt = Date.now();

    factoryClosingOperationInFlightRef.current = true;
    try {
      setCreating(true);
      setNotice(null);

      const result = await requestJson<CreateCreditResponse>("/api/creditos", {
        method: "POST",
        timeoutMs: 120_000,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          clientePrimerNombre,
          clientePrimerApellido,
          clienteSegundoApellido,
          clienteTipoDocumento,
          clienteDireccion,
          clienteNombre,
          clienteDocumento,
          clienteFechaNacimiento,
          clienteFechaExpedicion,
          clienteTelefono,
          clienteCorreo,
          clienteDepartamento,
          clienteCiudad,
          clienteGenero,
          clienteEstadoCivil,
          clienteEstrato,
          solicitudId: draftId,
          dataCreditoAssessmentId: dataCreditoCreditCreationMode
            ? dataCreditoAssessmentId
            : null,
          creditRiskExceptionId: dataCreditoApproval?.creditRiskExceptionId || null,
          creditAuthorizationSource: dataCreditoApproval?.creditAuthorizationSource || null,
          creditAuthorizationKind: dataCreditoApproval?.creditAuthorizationKind || null,
          referenciaFamiliar1Nombre,
          referenciaFamiliar1Parentesco,
          referenciaFamiliar1Telefono,
          referenciaFamiliar2Nombre,
          referenciaFamiliar2Parentesco,
          referenciaFamiliar2Telefono,
          referenciaEquipo,
          equipoMarca,
          equipoModelo,
          equipoCatalogoId: effectiveEquipmentCatalogId,
          imei: imeiDigits,
          plataformaDispositivo: iphoneFactory ? "IPHONE" : "ANDROID",
          iphoneSelfieCedulaDataUrl,
          iphoneSelfieCedulaCapturedAt: iphoneSelfieCedulaAudit?.capturedAt || null,
          iphoneSelfieCedulaSource: iphoneSelfieCedulaAudit?.source || null,
          fotoEntregaDataUrl,
          fotoEntregaCapturedAt: fotoEntregaAudit?.capturedAt || null,
          fotoEntregaSource: fotoEntregaAudit?.source || null,
          fotoRemisionDataUrl,
          fotoRemisionCapturedAt: fotoRemisionAudit?.capturedAt || null,
          fotoRemisionSource: fotoRemisionAudit?.source || null,
          valorEquipoTotal,
          cuotaInicial,
          plazoMeses,
          frecuenciaPago: frecuenciaPagoCredito,
          tasaInteresEa: financialPlan.tasaInteresEa,
          fianzaPorcentaje: financialPlan.fianzaPorcentaje,
          aucoProcessUuid: aucoSigned ? auco?.processUuid : undefined,
          firmaSeguroPasoContratos: acceptsByFirmaSeguro,
          firmaSeguroProcessUuid: auco ? null :
            options.firmaSeguroProcessUuid ||
            firmaSeguroDraftProcess?.processUuid ||
            null,
          contratoAceptado: acceptsByFirmaSeguro || contratoAceptado,
          contratoFirmaDataUrl,
          contratoFotoDataUrl,
          contratoSelfieDataUrl: contratoFotoDataUrl,
          contratoSelfieCapturedAt: contratoFotoAudit?.capturedAt || null,
          contratoSelfieSource: contratoFotoAudit?.source || null,
          contratoCedulaFrenteDataUrl,
          contratoCedulaFrenteCapturedAt:
            contratoCedulaFrenteAudit?.capturedAt || null,
          contratoCedulaFrenteSource: contratoCedulaFrenteAudit?.source || null,
          contratoCedulaRespaldoDataUrl,
          contratoCedulaRespaldoCapturedAt:
            contratoCedulaRespaldoAudit?.capturedAt || null,
          contratoCedulaRespaldoSource:
            contratoCedulaRespaldoAudit?.source || null,
          contratoOtpCanal: "",
          contratoOtpDestino: "",
          contratoOtpVerificadoAt: null,
          veriffValidationId: auco ? null : veriffValidation?.id || null,
          pagareAceptado: acceptsByFirmaSeguro || pagareAceptado,
          cartaAceptada: acceptsByFirmaSeguro || cartaAceptada,
          autorizacionDatosAceptada:
            acceptsByFirmaSeguro || holderDataAccepted,
          autorizacionesTitular: autorizacionesTitular
            ? { ...autorizacionesTitular, version: CREDIT_AUTHORIZATION_VERSION }
            : null,
        }),
      });

      if (!result.ok) {
        if (result.data?.code === CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE) {
          handleDataCreditoFinancialTermsOutdated();
          return null;
        }
        if (
          result.data?.code === "FIRMASEGURO_FIRST_PAYMENT_DATE_STALE"
        ) {
          await refreshFirmaSeguroDraftProcess();
          setWizardStep(3);
          setNotice({
            text:
              "La fecha automatica del primer pago cambio antes de activar el credito. Reenvia el contrato actualizado para que el cliente lo firme.",
            tone: "amber",
          });
          return null;
        }
        if (
          result.data?.code === "DATACREDITO_ASSESSMENT_INVALID" ||
          result.data?.code === "DATACREDITO_ASSESSMENT_REQUIRED"
        ) {
          handleDataCreditoAssessmentInvalidated();
          setWizardStep(1);
          setNotice({
            text:
              "La precalificación venció o ya fue utilizada. Realiza una nueva evaluación para continuar; esto no corresponde a un rechazo.",
            tone: "amber",
          });
          return null;
        }

        throw new Error(result.data?.error || "No se pudo crear el credito");
      }

      const createdCredit = result.data.item;
      const closureConfirmed =
        result.data.recovered === true ||
        (result.data.solicitud?.estado === "CERRADO" &&
          result.data.solicitud.creditoId === createdCredit.id);

      if (!closureConfirmed) {
        throw new Error(
          "El credito fue procesado, pero el servidor no confirmo el cierre de la solicitud."
        );
      }

      upsertCredit(createdCredit);
      resetForm();
      setCompletedCredit({
        item: createdCredit,
        recovered: Boolean(result.data.recovered),
        solicitudId: result.data.solicitud?.id ?? draftId,
      });

      if (result.data.deliveryStatus?.ready) {
        setNotice({
          text: `${creditDisplayNumber(createdCredit)} quedo inscrito y 100% entregable.`,
          tone: "emerald",
        });
      } else if (result.data.warning) {
        setNotice({
          text: result.data.warning,
          tone: "amber",
        });
      } else {
        setNotice({
          text:
            result.data.deliveryStatus?.detail ||
            "Credito generado. Revisa la verificacion antes de entregar el equipo.",
          tone: "amber",
        });
      }

      return createdCredit;
    } catch (error) {
      if (isCreditCreationNetworkError(error)) {
        setNotice({
          text: "La conexion se interrumpio. Estamos confirmando si el credito ya quedo creado.",
          tone: "amber",
        });

        const recoveredCredit = await recoverCreatedCreditAfterConnectionLoss({
          documentNumber: clienteDocumento,
          imei: imeiDigits,
          requestedAt: creditCreateStartedAt,
        });

        if (recoveredCredit) {
          upsertCredit(recoveredCredit);
          resetForm();
          setCompletedCredit({
            item: recoveredCredit,
            recovered: true,
            solicitudId: draftId,
          });
          setNotice({
            text: creditDisplayNumber(recoveredCredit) + " quedo creado correctamente.",
            tone: "emerald",
          });
          return recoveredCredit;
        }

        setNotice({
          text: "No pudimos confirmar el cierre por la conexion. Consulta el IMEI en Creditos antes de volver a finalizar.",
          tone: "red",
        });
        return null;
      }

      setNotice({
        text: error instanceof Error ? error.message : "No se pudo crear el credito",
        tone: "red",
      });
      return null;
    } finally {
      factoryClosingOperationInFlightRef.current = false;
      setCreating(false);
    }
  };

  const handleFirmaSeguroStepReady = async () => {
    if (firmaSeguroRequestInFlightRef.current || firmaSeguroProcessSent) {
      return;
    }
    if (!firmaSeguroSigningIdentityReady) {
      setNotice({ text: firmaSeguroIdentityReadiness.message || "Completa la comprobación de los datos del cliente para firma.", tone: "amber" });
      return;
    }

    const preflightNotice = iphoneInstallmentLimitExceeded
      ? { text: visibleIphoneInstallmentLimitMessage, tone: "red" as const }
      : veriffRequired && !veriffApproved
        ? {
            text: "Aprueba primero la identidad con Veriff antes de enviar el contrato a FirmaSeguro.",
            tone: "amber" as const,
          }
        : !contratoListo || !firmaSeguroDocumentsReady
          ? {
              text: "Completa cliente, equipo e identidad antes de enviar el expediente a FirmaSeguro.",
              tone: "amber" as const,
            }
          : null;
    try {
      firmaSeguroRequestInFlightRef.current = true;
      setFirmaSeguroSubmitting(true);
      setNotice(null);
      cancelPendingDraftAutosave();

      const { draftId: currentDraftId, correctionDraft, signatureDispatch, dispatchDraft } =
        await resolveFirmaSeguroDraftForSubmission<CreditDraftItem>({
          draftId,
          loadDraft: async (id) => {
            const params = new URLSearchParams({ id: String(id) });
            const result = await requestJson<CreditDraftSingleResponse>(
              `/api/creditos/borradores?${params.toString()}`,
              { timeoutMs: 20_000 }
            );
            return {
              ok: result.ok && result.data?.ok === true,
              item: result.data?.item,
              error: result.data?.error,
            };
          },
          loadSignatureState: readFirmaSeguroDispatchState,
          saveDraft: () => {
            if (preflightNotice) {
              throw new Error(preflightNotice.text);
            }
            return saveCurrentDraft(4, false, { verifyHolderAuthorizations: true });
          },
        });

      if (signatureDispatch) {
        if (!signatureDispatch.canResume) {
          setNotice({ text: pendingDraftSignatureMessage(signatureDispatch), tone: "amber" });
          return;
        }
        if (!dispatchDraft) throw new Error("No se pudo recuperar el contrato preparado. Consulta el estado.");
        const reviewKey = `dispatch:${signatureDispatch.id}:${firmaSeguroCorrectionReviewKey(dispatchDraft)}`;
        if (hasFirmaSeguroCorrectionViewChanges(factoryDraftPayload, dispatchDraft.payload || {}) &&
          firmaSeguroCorrectionReviewKeyRef.current !== reviewKey) {
          firmaSeguroCorrectionReviewKeyRef.current = reviewKey;
          applyDraftPayload(dispatchDraft);
          setNotice({ text: "Se cargaron los datos guardados del contrato preparado. Revísalos y pulsa Continuar el mismo envío para enviarlo.", tone: "amber" });
          return;
        }
      }

      if (correctionDraft) {
        setFirmaSeguroDraftCorrectionPending(true);
        setFirmaSeguroSignedCorrectionFrequency(
          typeof correctionDraft.payload.frecuenciaPago === "string"
            ? correctionDraft.payload.frecuenciaPago
            : null
        );
        const reviewKey = firmaSeguroCorrectionReviewKey(correctionDraft);
        if (hasFirmaSeguroCorrectionViewChanges(
          factoryDraftPayload,
          correctionDraft.payload
        ) && firmaSeguroCorrectionReviewKeyRef.current !== reviewKey) {
          firmaSeguroCorrectionReviewKeyRef.current = reviewKey;
          applyDraftPayload(correctionDraft);
          setNotice({
            text: "Se cargaron los datos vigentes del contrato. Revisa cliente, equipo y plan antes de volver a enviar la firma.",
            tone: "amber",
          });
          return;
        }
      }

      const signature = await submitFirmaSeguroDraft(currentDraftId, signatureDispatch?.id);
      firmaSeguroCorrectionReviewKeyRef.current = null;
      if (correctionDraft) {
        setFirmaSeguroDraftCorrectionPending(false);
        setFirmaSeguroSignedCorrectionFrequency(null);
        setFirmaSeguroIdentityCorrectionPending(false);
        setFirmaSeguroFinancialCorrectionPending(false);
      }
      const process = signature.process || null;
      const uuid = process?.processUuid;
      const processUiState = resolveFirmaSeguroProcessUiState(process);
      const signed = processUiState === "signed";
      const failed = processUiState === "error";

      if (signed && !createClientMode) {
        cancelPendingDraftAutosave();
        if (!correctionDraft) {
          await saveDraftPayloadForVeriff(
            factoryDraftPayload,
            5,
            currentDraftId,
            "DELIVERY_EVIDENCE"
          );
        }
        setWizardStep(5);
      }

      setNotice({
        text: failed
          ? `FirmaSeguro reportó un error: ${formatFirmaSeguroProcessIssue(
              process
            )}`
          : signed
            ? iphoneFactory
              ? "FirmaSeguro reporto firma exitosa. Espera que el especialista confirme ENROLADO CORRECTAMENTE para continuar con las fotos."
              : "FirmaSeguro reporto firma exitosa. Valida la entrega para finalizar el credito."
            : uuid
              ? `Expediente enviado a FirmaSeguro. Proceso: ${sanitizeFirmaSeguroVisibleText(
                  uuid,
                  100
                )}. Espera la firma exitosa para continuar.`
              : signature.message ||
                "Expediente enviado a FirmaSeguro. Espera la firma exitosa para continuar.",
        tone: failed ? "red" : signed ? "emerald" : "amber",
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "IMEI_CONFIRMATION_REQUIRED") return;
      if ((error as { code?: string } | null)?.code === "FIRMASEGURO_IDENTITY_COMPONENTS_REQUIRED") {
        firmaSeguroIdentityReadiness.retry();
        setNotice({ text: "Revisa los nombres y apellidos del cliente para preparar la firma.", tone: "amber" });
        return;
      }
      if ([
        "SOLICITUD_ENVIO_FIRMA_PENDIENTE",
        "DRAFT_DISPATCH_UNRESOLVED",
        "DRAFT_DISPATCH_UNCERTAIN",
        "DRAFT_DISPATCH_ACK_PERSISTENCE_FAILED",
        "DRAFT_DISPATCH_PERSISTENCE_FAILED",
      ].includes(String((error as { code?: string } | null)?.code))) {
        if (draftId) {
          try {
            const state = await readFirmaSeguroDispatchState(draftId);
            const dispatch = state.ok ? readPendingDraftSignatureDispatch(state.signatureDispatch) : null;
            if (dispatch) { setNotice({ text: pendingDraftSignatureMessage(dispatch), tone: "amber" }); return; }
          } catch { /* Preserve the pending explanation even if the follow-up read fails. */ }
        }
        setNotice({ text: "Hay un envío de firma pendiente de confirmar. Consulta su estado antes de volver a enviar.", tone: "amber" });
        return;
      }
      setNotice({
        text:
          preflightNotice && error instanceof Error &&
          error.message === preflightNotice.text
            ? preflightNotice.text
            : "No se pudo enviar a FirmaSeguro: " +
              (error instanceof Error ? error.message : "error desconocido"),
        tone:
          preflightNotice && error instanceof Error &&
          error.message === preflightNotice.text
            ? preflightNotice.tone
            : "red",
      });
    } finally {
      firmaSeguroRequestInFlightRef.current = false;
      setFirmaSeguroSubmitting(false);
    }
  };

  const finalizeFirmaSeguroDelivery = async () => {
    if (auco || provider.waiting) {
      if (!aucoSigned || !deliveryRequirementReady) {
        setNotice({text: !aucoSigned ? "Falta confirmar la firma de AUCO." : deliveryPendingMessage, tone:"amber"});
        return;
      }
      await createCredit();
      return;
    }
    if (firmaSeguroProcessSent || firmaSeguroDraftProcess) {
      if (!firmaSeguroProcessSigned) {
        setNotice({
          text:
            "FirmaSeguro debe reportar firma exitosa antes de finalizar el credito.",
          tone: "amber",
        });
        return;
      }

      if (!deliveryRequirementReady) {
        setNotice({
          text: deliveryPendingMessage,
          tone: "amber",
        });
        return;
      }

      await createCredit({
        firmaSeguroPasoContratos: true,
        firmaSeguroProcessUuid: firmaSeguroDraftProcess?.processUuid || undefined,
      });
      return;
    }

    if (!stepDocumentosReady) {
      setNotice({
        text:
          "Completa primero los contratos o envia el expediente por FirmaSeguro.",
        tone: "amber",
      });
      return;
    }

    if (!deliveryRequirementReady) {
      setNotice({
        text: deliveryPendingMessage,
        tone: "amber",
      });
      return;
    }

    await createCredit();
  };

  const registerPayment = async () => {
    if (registeringPaymentRef.current || principalPaymentBusy) {
      return;
    }

    if (!selectedCredit) {
      setNotice({
        text: "Selecciona primero un credito para registrar el abono.",
        tone: "red",
      });
      return;
    }

    if (isCreditAnnulled(selectedCredit.estado) || paymentBlockedByAnnulment) {
      setNotice({
        text: "Este credito esta anulado y no permite registrar recaudos.",
        tone: "red",
      });
      return;
    }

    if (paymentAmountToApply <= 0) {
      setNotice({
        text: "Indica el abono que se va a aplicar al credito.",
        tone: "red",
      });
      return;
    }

    if (isEarlyPayoffMode && !earlyPayoffAvailable) {
      setNotice({
        text: earlyPayoffUnavailableReason,
        tone: "red",
      });
      return;
    }

    if (paymentOverCreditAmount > 0) {
      setNotice({
        text: `El abono supera el valor permitido. Ajusta el abono a ${currency(paymentTargetRoundedTotal)}.`,
        tone: "red",
      });
      return;
    }

    if (paymentShortfallAmount > 0) {
      setNotice({
        text: `El valor recibido esta incompleto. Faltan ${currency(paymentShortfallAmount)}.`,
        tone: "red",
      });
      return;
    }

    registeringPaymentRef.current = true;

    try {
      setRegisteringPayment(true);
      setNotice(null);
      const valueToRegister = String(
        isEarlyPayoffMode ? earlyPayoffRoundedTotal : paymentAmountToApply
      );
      const paymentAdvanceObservation =
        !isEarlyPayoffMode && paymentAdvanceAmount > 0
          ? `Abono adicional a proximas cuotas ${currency(paymentAdvanceAmount)}`
          : "";
      const paymentChangeObservation =
        paymentChangeAmount > 0
          ? `Recibido ${currency(receivedPaymentAmount)} - devolver ${currency(paymentChangeAmount)}`
          : "";

      const result = await requestJson<RegisterPaymentResponse>(
        `/api/creditos/${selectedCredit.id}/abonos`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            cuotaNumeros: isEarlyPayoffMode ? [] : selectedInstallmentNumbers,
            liquidacionAnticipada: isEarlyPayoffMode,
            tipoAbono: isEarlyPayoffMode ? "LIQUIDACION_ANTICIPADA" : "CUOTAS",
            valor: valueToRegister,
            totalAbonadoEsperado: Number(paymentOverview?.totalAbonado || 0),
            metodoPago: paymentMethod,
            observacion: [
              paymentObservation,
              paymentAdvanceObservation,
              paymentChangeObservation,
            ]
              .filter(Boolean)
              .join(" - "),
          }),
        }
      );

      if (!result.ok) {
        if (result.status === 409 && result.data?.code === "PAYMENT_PLAN_CHANGED") {
          await loadPayments(selectedCredit.id);
          setSelectedInstallmentNumbers([]);
          setPaymentValue("");
          setReceivedPaymentValue("");
          setPaymentObservation("");
          throw new Error("Los pagos del crédito cambiaron. Se actualizó el plan; revisa el saldo antes de confirmar otro abono.");
        }
        throw new Error(result.data?.error || "No se pudo registrar el abono");
      }

      setPaymentValue("");
      setReceivedPaymentValue("");
      setPaymentObservation("");
      setPaymentRegisterMode("INSTALLMENTS");
      setPaymentOperation("installments");
      setSelectedInstallmentNumbers([]);
      await loadPayments(selectedCredit.id);
      await loadCredits(true, activeSearch);

      const receiptCreditLookup = encodeURIComponent(
        String(selectedCredit.folio || selectedCredit.id)
      );
      window.open(
        `/api/creditos/${receiptCreditLookup}/abonos/${result.data.item.id}/recibo`,
        "_blank"
      );

      setNotice({
        text: `${result.data.message}. Recibo generado.`,
        tone: result.data.summary.saldoPendiente <= 0 ? "emerald" : "amber",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo registrar el abono",
        tone: "red",
      });
    } finally {
      registeringPaymentRef.current = false;
      setRegisteringPayment(false);
    }
  };

  const runCommand = async (command: CreditAdminCommand) => {
    if (!canAdmin && command === "update-due-date") {
      setNotice({
        text: "Solo el administrador puede actualizar la fecha de pago.",
        tone: "red",
      });
      return;
    }

    if (!selectedCredit) {
      setNotice({
        text: "Selecciona un credito antes de ejecutar comandos.",
        tone: "red",
      });
      return;
    }

    try {
      setRunningCommand(command);
      setNotice(null);

      const result = await requestJson<CommandResponse>(
        `/api/creditos/${selectedCredit.id}/command`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            command,
            fechaProximoPago: nextDueDate || null,
            observacionAdmin,
          }),
        }
      );

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudo ejecutar el comando");
      }

      upsertCredit(result.data.item);
      setNotice({
        text: result.data.message,
        tone: result.data.item.deliverableReady ? "emerald" : "amber",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo ejecutar el comando",
        tone: "red",
      });
    } finally {
      setRunningCommand(null);
    }
  };

  const updateCreditPlan = async () => {
    if (updatingPlan || runningCommand !== null) return;
    if (!canAdmin) {
      setNotice({
        text: "Solo el administrador puede ajustar el plan de pagos.",
        tone: "red",
      });
      return;
    }

    if (!selectedCredit) {
      setNotice({
        text: "Selecciona un credito antes de ajustar el plan.",
        tone: "red",
      });
      return;
    }

    const normalizedInstallments = Math.trunc(Number(planInstallments || 0));

    if (!Number.isFinite(normalizedInstallments) || normalizedInstallments < 1) {
      setNotice({
        text: "Indica un numero de cuotas valido.",
        tone: "red",
      });
      return;
    }

    if (canSeeInternalPricing && planAdjustmentReason.trim().length < 10) {
      setNotice({ text: "Indica el motivo del ajuste del plan (mínimo 10 caracteres).", tone: "red" });
      return;
    }

    const calendarOnly =
      normalizedInstallments === Math.max(1, selectedCredit.plazoMeses || 1) &&
      normalizePaymentFrequency(planFrequency) ===
        normalizePaymentFrequency(selectedCredit.frecuenciaPago);
    const confirmed = window.confirm(
      calendarOnly
        ? "Vas a actualizar la fecha del primer pago y su calendario. La cuota y el total del credito se conservaran."
        : `Vas a recalcular este credito a ${normalizedInstallments} cuotas ${getPaymentFrequencyLabel(planFrequency).toLowerCase()}. Esto actualiza cuota, total del credito y plan de pagos.`
    );

    if (!confirmed) {
      return;
    }

    try {
      setUpdatingPlan(true);
      setRunningCommand("update-plan");
      setNotice(null);

      const result = await requestJson<CommandResponse>(
        `/api/creditos/${selectedCredit.id}/command`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            command: "update-plan",
            plazoMeses: normalizedInstallments,
            frecuenciaPago: planFrequency,
            fechaPrimerPago: planFirstPaymentDate || null,
            expectedUpdatedAt: selectedCredit.updatedAt,
            observacionAdmin: canSeeInternalPricing ? planAdjustmentReason.trim() : calendarOnly
              ? "Correccion de fecha del primer pago"
              : "Correccion de plazo/frecuencia",
          }),
        }
      );

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudo ajustar el plan");
      }

      if (!result.data?.item) {
        throw new Error("El servidor no devolvio el credito actualizado");
      }

      upsertCredit(result.data.item);
      setPlanAdjustmentReason("");
      setPlanInstallments(String(result.data.item.plazoMeses));
      setPlanFrequency(result.data.item.frecuenciaPago || DEFAULT_PAYMENT_FREQUENCY);
      setPlanFirstPaymentDate(dateOnly(result.data.item.fechaPrimerPago));
      setNextDueDate(dateOnly(result.data.item.fechaProximoPago));
      await loadPayments(result.data.item.id);
      setNotice({
        text: result.data.message,
        tone: "emerald",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo ajustar el plan",
        tone: "red",
      });
    } finally {
      setUpdatingPlan(false);
      setRunningCommand(null);
    }
  };

  const sendManualPush = async () => {
    if (!selectedCredit) {
      setNotice({
        text: "Selecciona un credito antes de enviar push.",
        tone: "red",
      });
      return;
    }

    if (manualPushPreset === "custom" && !manualPushBody.trim()) {
      setNotice({
        text: "Escribe el mensaje personalizado antes de enviarlo.",
        tone: "red",
      });
      return;
    }

    try {
      setSendingManualPush(true);
      setNotice(null);

      const result = await requestJson<ManualPushResponse>(
        "/api/creditos/push-manual",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            body: manualPushBody,
            creditoId: selectedCredit.id,
            mode: "credit",
            preset: manualPushPreset,
            title: manualPushTitle,
          }),
        }
      );

      if (!result.ok) {
        throw new Error(result.data?.error || "No se pudo enviar el push");
      }

      const summary = result.data?.summary;
      setNotice({
        text: summary
          ? `Push enviado: ${summary.sent}. Sin app: ${summary.noToken}. Fallidos: ${summary.failed}.`
          : "Push enviado.",
        tone: summary?.failed ? "red" : summary?.sent ? "emerald" : "amber",
      });
    } catch (error) {
      setNotice({
        text: error instanceof Error ? error.message : "No se pudo enviar el push",
        tone: "red",
      });
    } finally {
      setSendingManualPush(false);
    }
  };

  const downloadPazYSalvo = (creditId?: number | null) => {
    const credit =
      typeof creditId === "number"
        ? credits.find((item) => item.id === creditId) || null
        : selectedCredit;

    if (!credit) {
      setNotice({
        text: "Selecciona un credito antes de descargar el paz y salvo.",
        tone: "red",
      });
      return;
    }

    if (credit.saldoPendiente > 0) {
      setNotice({
        text: "El paz y salvo solo se puede emitir cuando el saldo pendiente este en $0.",
        tone: "amber",
      });
      return;
    }

    const creditLookup = encodeURIComponent(String(credit.folio || credit.id));
    window.open(`/api/creditos/${creditLookup}/paz-y-salvo`, "_blank");
  };

  const downloadPlanPagos = (creditId?: number | null) => {
    const credit =
      typeof creditId === "number"
        ? credits.find((item) => item.id === creditId) || null
        : selectedCredit;

    if (!credit) {
      setNotice({
        text: "Selecciona un credito antes de descargar el plan de pagos.",
        tone: "red",
      });
      return;
    }

    const planLookup = encodeURIComponent(String(credit.folio || credit.id));
    window.open(`/api/creditos/${planLookup}/plan-pagos`, "_blank");
  };

  const downloadPaymentReceipt = (payment: CreditPaymentItem) => {
    const credit =
      selectedCredit?.id === payment.creditoId
        ? selectedCredit
        : credits.find((item) => item.id === payment.creditoId) || null;

    if (!credit) {
      setNotice({
        text: "Selecciona el credito antes de reimprimir el recibo.",
        tone: "red",
      });
      return;
    }

    const creditLookup = encodeURIComponent(String(credit.folio || credit.id));
    window.open(`/api/creditos/${creditLookup}/abonos/${payment.id}/recibo`, "_blank");
  };

  const signedPdfDetail = (value: unknown, maxLength: number) => {
    const text = sanitizeFirmaSeguroVisibleText(value, maxLength);
    return /firma[\s-]*seguro|veriff/i.test(text) ? "" : text;
  };

  const downloadExpedientePdf = async (creditId?: number | null) => {
    const credit =
      typeof creditId === "number"
        ? credits.find((item) => item.id === creditId) || null
        : selectedCredit;

    if (!credit) {
      setNotice({
        text: "Selecciona un crédito antes de descargar el expediente.",
        tone: "red",
      });
      return;
    }

    const creditLookup = encodeURIComponent(String(credit.folio || credit.id));

    try {
      setFirmaSeguroRefreshing(true);
      setNotice(null);

      const result = await requestJson<FirmaSeguroResponse>(
        `/api/creditos/${creditLookup}/firma-seguro?refresh=1`
      );

      if (!result.ok || !result.data?.ok) {
        throw new Error(
          formatFirmaSeguroApiFailure(
            result.data,
            "No se pudo consultar el expediente firmado"
          )
        );
      }

      if (result.data.documentUrl || result.data.process?.hasSignedDocument) {
        window.open(
          result.data.documentUrl ||
            `/api/creditos/${creditLookup}/firma-seguro/documento?refresh=1`,
          "_blank"
        );
        return;
      }

      const process = result.data.process || null;
      const processStatus =
        signedPdfDetail(process?.status, 80) || "pendiente";
      const lastError = signedPdfDetail(process?.lastError, 420);

      setNotice({
        text: process
          ? isFirmaSeguroSuccessfulProcess(process)
            ? `La firma se confirmó, pero el PDF firmado aún no está disponible. ${
                lastError ? `Detalle: ${lastError}. ` : ""
              }Estado: ${processStatus}.`
            : `El expediente estará disponible cuando se confirme la firma. Estado: ${processStatus}${lastError ? `. Último error: ${lastError}` : ""}.`
          : "Este crédito aún no tiene un expediente firmado disponible.",
        tone: process
          ? isFirmaSeguroSuccessfulProcess(process)
            ? "amber"
            : "slate"
          : "amber",
      });
    } catch (error) {
      setNotice({
        text:
          (error instanceof Error && signedPdfDetail(error.message, 540)) ||
          "No se pudo consultar el expediente firmado.",
        tone: "red",
      });
    } finally {
      setFirmaSeguroRefreshing(false);
    }
  };

  const openFirmaSeguroSignedDocument = async (creditId?: number | null) => {
    const credit =
      typeof creditId === "number"
        ? credits.find((item) => item.id === creditId) || null
        : selectedCredit;

    if (!credit) {
      setNotice({
        text: "Selecciona un crédito antes de consultar el PDF firmado.",
        tone: "red",
      });
      return;
    }

    try {
      setFirmaSeguroRefreshing(true);
      setNotice(null);

      const creditLookup = encodeURIComponent(String(credit.folio || credit.id));
      const result = await requestJson<FirmaSeguroResponse>(
        `/api/creditos/${creditLookup}/firma-seguro?refresh=1`
      );

      if (!result.ok || !result.data?.ok) {
        throw new Error(
          formatFirmaSeguroApiFailure(
            result.data,
            "No se pudo consultar el PDF firmado"
          )
        );
      }

      if (result.data.documentUrl || result.data.process?.hasSignedDocument) {
        window.open(
          result.data.documentUrl ||
            `/api/creditos/${creditLookup}/firma-seguro/documento?refresh=1`,
          "_blank"
        );
        return;
      }

      const process = result.data.process || null;
      const processStatus =
        signedPdfDetail(process?.status, 80) || "pendiente";
      const lastError = signedPdfDetail(process?.lastError, 420);
      const signedWithoutPdf = isFirmaSeguroSuccessfulProcess(process);
      setNotice({
        text: process
          ? signedWithoutPdf
            ? `La firma se confirmó, pero el PDF firmado aún no está disponible. ${
                lastError ? `Detalle: ${lastError}. ` : ""
              }Estado: ${processStatus}.`
            : `La firma aún no se ha confirmado. Estado: ${processStatus}${lastError ? `. Último error: ${lastError}` : ""}.`
          : "Este crédito aún no tiene un PDF firmado disponible.",
        tone: process ? "amber" : "slate",
      });
    } catch (error) {
      setNotice({
        text:
          (error instanceof Error && signedPdfDetail(error.message, 540)) ||
          "No se pudo consultar el PDF firmado.",
        tone: "red",
      });
    } finally {
      setFirmaSeguroRefreshing(false);
    }
  };

  const focusHistory = () => {
    setPaymentsTab("history");
    window.setTimeout(() => {
      const target = historySectionRef.current;

      if (!target) {
        return;
      }

      const top = target.getBoundingClientRect().top + window.scrollY - 110;
      window.scrollTo({
        top: Math.max(0, top),
        behavior: "smooth",
      });
    }, 80);
  };

  const searchCredits = async () => {
    if (paymentsView) {
      setShowPaymentResults(true);
      setSelectedId(null);
    }
    if (lookupMode) {
      setShowSearchResults(true);
      setShowLookupDetail(false);
    }
    await loadCredits(false, searchTerm);
  };

  const clearSearch = async () => {
    setSearchTerm("");
    if (paymentsView) {
      setShowPaymentResults(true);
      setSelectedId(null);
    }
    if (lookupMode) {
      setShowSearchResults(true);
      setSelectedId(null);
      setShowLookupDetail(false);
    }
    await loadCredits(false, "");
  };

  const applyClientDataFromCredit = (credit: CreditItem) => {
    const parsedName = credit.dataCreditoIdentityNameMode === "FULL_NAME_ONLY"
      ? null
      : splitStoredCreditClientName({
          fullName: credit.clienteNombre,
          firstSurname: credit.clientePrimerApellido,
        });
    const firstNames = parsedName?.firstNames || credit.clientePrimerNombre || "";
    const firstSurname = credit.clientePrimerApellido || "";
    const secondSurname = credit.clienteSegundoApellido ?? parsedName?.secondSurname ?? "";
    const canonicalName = credit.clienteNombre || "";
    preservedCanonicalClientNameRef.current =
      canonicalName &&
      composeCreditClientName({ firstNames, firstSurname, secondSurname }) !== canonicalName
        ? { firstNames, firstSurname, secondSurname, fullName: canonicalName }
        : null;
    setClientePrimerNombre(firstNames);
    setClientePrimerApellido(firstSurname);
    setClienteSegundoApellido(secondSurname);
    setClienteTipoDocumento(credit.clienteTipoDocumento || DOCUMENT_TYPE_OPTIONS[0].value);
    setClienteDireccion(credit.clienteDireccion || "");
    setClienteNombre(credit.clienteNombre || "");
    setClienteDocumento(credit.clienteDocumento || "");
    setClienteFechaNacimiento(dateOnly(credit.clienteFechaNacimiento));
    setClienteFechaExpedicion(dateOnly(credit.clienteFechaExpedicion));
    setClienteTelefono(credit.clienteTelefono || "");
    setClienteCorreo(credit.clienteCorreo || "");
    setClienteDepartamento(credit.clienteDepartamento || "");
    setClienteCiudad(credit.clienteCiudad || "");
    setClienteGenero(credit.clienteGenero || "");
    setClienteEstadoCivil("");
    setClienteEstrato("");
    const familyReferences = credit.referenciasFamiliares || [];
    setReferenciaFamiliar1Nombre(familyReferences[0]?.nombre || "");
    setReferenciaFamiliar1Parentesco(familyReferences[0]?.parentesco || "");
    setReferenciaFamiliar1Telefono(familyReferences[0]?.telefono || "");
    setReferenciaFamiliar2Nombre(familyReferences[1]?.nombre || "");
    setReferenciaFamiliar2Parentesco(familyReferences[1]?.parentesco || "");
    setReferenciaFamiliar2Telefono(familyReferences[1]?.telefono || "");
    setWizardStep(1);
  };

  const applyDraftPayload = (draft: CreditDraftItem, assigned: AucoSummary | null = null) => {
    setCustomerFormRevision(value => value + 1);
    setClientTouchedFields({});
    setClientValidationAttempted(false);
    cancelPendingDraftAutosave(true);
    updateDraftResumeHydration(true);
    setFirmaSeguroPendingDraftId(draft.id);
    setDraftResumeLoadFailed(false);
    setVeriffRestoreFailure(null);
    const payload = draft.payload || {};
    synchronizeEquipmentImeiConfirmation(draft);
    const analystDataSnapshot = readAnalystDraftDataSnapshot(draft.id, payload);
    analystDataSnapshotRef.current = analystDataSnapshot;
    setAnalystDataRevision(analystDataSnapshot.revision);
    analystFinancialSnapshotRef.current = readAnalystDraftFinancialSnapshot(draft.id, payload);
    analystEvidenceSnapshotRef.current = readAnalystDraftEvidenceSnapshot(draft.id, payload, true);
    setAnalystFinancialRevision(analystFinancialSnapshotRef.current.revision);
    setAnalystEvidenceRevision(analystEvidenceSnapshotRef.current.revision);
    const value = (key: string) => {
      const current = payload[key];

      if (typeof current === "number") {
        return String(current);
      }

      return typeof current === "string" ? current : "";
    };
    const checked = (key: string) => payload[key] === true;
    const storedFirstNames = value("clientePrimerNombre");
    const storedFirstSurname = value("clientePrimerApellido");
    const storedSecondSurname = value("clienteSegundoApellido");
    const storedFullName = value("clienteNombre");
    preservedCanonicalClientNameRef.current =
      storedFullName &&
      composeCreditClientName({
        firstNames: storedFirstNames,
        firstSurname: storedFirstSurname,
        secondSurname: storedSecondSurname,
      }) !== storedFullName
        ? {
            firstNames: storedFirstNames,
            firstSurname: storedFirstSurname,
            secondSurname: storedSecondSurname,
            fullName: storedFullName,
          }
        : null;
    setFirmaSeguroFinancialCorrectionPending(
      checked("firmaSeguroFinancialCorrectionPending")
    );
    setFirmaSeguroIdentityCorrectionPending(
      checked("firmaSeguroIdentityCorrectionPending")
    );
    setFirmaSeguroDraftCorrectionPending(checked("firmaSeguroCorrectionPending"));
    auditedIdentityCorrectionRef.current = hasAuditedCreditIdentityCorrection(payload);
    const restoredAssessmentId = value("dataCreditoAssessmentId") || null;
    const restoredDataCreditoErrorCode =
      value("dataCreditoErrorCode").trim().toUpperCase() || null;
    const savedVeriffValidationId = Number(value("veriffValidationId") || 0);
    const restoredVeriffValidationId =
      Number.isInteger(savedVeriffValidationId) &&
      savedVeriffValidationId > 0
        ? savedVeriffValidationId
        : null;
    const savedStep = clampWizardStep(
      Math.max(Number(payload.wizardStep || 1), Number(draft.currentStep || 1))
    );
    const restoredWizardStep = assigned && savedStep >= 4
      ? assigned.signed && assigned.identityApproved && assigned.remission && savedStep >= 5 ? 5 : 4
      : savedStep;
    const payloadPlatform = value("plataformaDispositivo").trim().toUpperCase();
    const restoredDevicePlatform: DevicePlatform =
      payloadPlatform === "IPHONE" || payloadPlatform === "IOS"
        ? "iphone"
        : payloadPlatform === "ANDROID"
          ? "android"
          : devicePlatform || "android";
    const restoringAucoIphone = restoredDevicePlatform === "iphone" && hasStartedAucoProcess(assigned);
    const signedPlan = restoringAucoIphone && assigned?.signed && assigned.identityApproved &&
      assigned.financialTermsChecksum ? assigned.remission : null;
    const restoredInstallments = signedPlan ? String(signedPlan.numeroCuotas)
      : value("plazoMeses") || (restoringAucoIphone ? "" : plazoMeses);
    if (restoringAucoIphone) {
      iphonePlanDefaultsLockedRef.current = true;
      if (!parseCreditInstallmentSelection(restoredInstallments, MAX_CREDIT_INSTALLMENTS) ||
          (assigned?.signed && (!signedPlan || signedPlan.valorVenta !== Number(value("valorEquipoTotal"))))) {
        throw new Error("No se pudo verificar el plan de AUCO. Vuelve a cargar la solicitud antes de continuar.");
      }
    }
    const restoredFirstPaymentDate =
      signedPlan?.fechaPrimerPago || value("fechaPrimerPago") || fechaPrimerPago;
    const restoredPaymentFrequency = signedPlan?.frecuenciaPago || value("frecuenciaPago");
    setFirmaSeguroSignedCorrectionFrequency(
      checked("firmaSeguroCorrectionPending") ? restoredPaymentFrequency : null
    );
    const restoredSuretyPercentage =
      value("fianzaPorcentaje") || String(creditSettings.fianzaPorcentaje);

    applyingDraftRef.current = true;
    restoredDraftSnapshotRef.current = {
      draftId: draft.id,
      auco: assigned,
      assessmentId: restoredAssessmentId,
      veriffValidationId: restoredVeriffValidationId,
      wizardStep: restoredWizardStep,
      plazoMeses: restoredInstallments,
      fechaPrimerPago: restoredFirstPaymentDate,
      frecuenciaPago: restoredPaymentFrequency,
      fianzaPorcentaje: restoredSuretyPercentage,
    };
    pendingDraftFinancialTermsRef.current = {
      documento: value("clienteDocumento").replace(/\D/g, ""),
      plazoMeses: restoredInstallments,
      fechaPrimerPago: restoredFirstPaymentDate,
      frecuenciaPago: restoredPaymentFrequency,
      fianzaPorcentaje: restoredSuretyPercentage,
      policyControlled: Boolean(restoredAssessmentId),
      restoringDraft: true,
    };
    setDraftId(draft.id);
    setDraftStatus("saved");
    setDraftErrorMessage("");
    setClientePrimerNombre(storedFirstNames);
    setClientePrimerApellido(storedFirstSurname);
    setClienteSegundoApellido(storedSecondSurname);
    setClienteTipoDocumento(value("clienteTipoDocumento") || DOCUMENT_TYPE_OPTIONS[0].value);
    setClienteDireccion(value("clienteDireccion"));
    setClienteNombre(storedFullName);
    setClienteDocumento(value("clienteDocumento"));
    setClienteFechaNacimiento(value("clienteFechaNacimiento"));
    setClienteFechaExpedicion(value("clienteFechaExpedicion"));
    setClienteTelefono(value("clienteTelefono"));
    setClienteCorreo(value("clienteCorreo"));
    setClienteDepartamento(value("clienteDepartamento"));
    setClienteCiudad(value("clienteCiudad"));
    setClienteGenero(value("clienteGenero"));
    setClienteEstadoCivil(value("clienteEstadoCivil"));
    setClienteEstrato(value("clienteEstrato"));
    setDataCreditoAssessmentId(restoredAssessmentId);
    setDataCreditoResumeErrorCode(restoredDataCreditoErrorCode);
    setDataCreditoApproval(null);
    setDataCreditoBypassed(false);
    setReferenciaFamiliar1Nombre(value("referenciaFamiliar1Nombre"));
    setReferenciaFamiliar1Parentesco(value("referenciaFamiliar1Parentesco"));
    setReferenciaFamiliar1Telefono(value("referenciaFamiliar1Telefono"));
    setReferenciaFamiliar2Nombre(value("referenciaFamiliar2Nombre"));
    setReferenciaFamiliar2Parentesco(value("referenciaFamiliar2Parentesco"));
    setReferenciaFamiliar2Telefono(value("referenciaFamiliar2Telefono"));
    const restoredEquipoMarca = value("equipoMarca");
    const restoredEquipoModelo = value("equipoModelo");
    const restoredCatalogId = Number(value("equipoCatalogoId") || 0);
    const restoredImei = value("imei");
    deliveryEvidenceDeviceIdentityRef.current = deliveryEvidenceDeviceIdentity({
      platform: restoredDevicePlatform,
      brand: restoredEquipoMarca,
      model: restoredEquipoModelo,
      imei: restoredImei,
    });
    setEquipoMarca(restoredEquipoMarca);
    setEquipoModelo(restoredEquipoModelo);
    setRestoredEquipmentCatalogId(
      Number.isInteger(restoredCatalogId) && restoredCatalogId > 0
        ? restoredCatalogId
        : null
    );
    setImei(restoredImei);
    setFirmaSeguroImeiCorrectionValue(restoredImei);
    setFirmaSeguroImeiCorrectionReason("");
    setDraftDevicePlatform(restoredDevicePlatform);
    // La aprobación iPhone ya no se restaura desde el payload editable del
    // asesor. El polling autoritativo la carga desde IphoneEnrollmentReview.
    const restoredEnrollmentVerified = false;
    const restoredEnrollmentConfirmedAt = "";
    setIphoneEnrollmentVerified(false);
    setIphoneEnrollmentConfirmedAt("");
    setIphoneEnrollmentReview(null);
    iphoneEnrollmentReviewIdRef.current = "";
    setIphoneSelfieCedulaDataUrl(value("iphoneSelfieCedulaDataUrl"));
    setIphoneSelfieCedulaAudit(
      value("iphoneSelfieCedulaCapturedAt") || value("iphoneSelfieCedulaSource")
        ? {
            capturedAt:
              value("iphoneSelfieCedulaCapturedAt") || new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("iphoneSelfieCedulaSource")),
          }
        : null
    );
    setFotoEntregaDataUrl(value("fotoEntregaDataUrl"));
    setFotoEntregaAudit(
      value("fotoEntregaCapturedAt") || value("fotoEntregaSource")
        ? {
            capturedAt:
              value("fotoEntregaCapturedAt") || new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("fotoEntregaSource")),
          }
        : null
    );
    setFotoRemisionDataUrl(value("fotoRemisionDataUrl"));
    setFotoRemisionAudit(
      value("fotoRemisionCapturedAt") || value("fotoRemisionSource")
        ? {
            capturedAt:
              value("fotoRemisionCapturedAt") || new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("fotoRemisionSource")),
          }
        : null
    );
    setPersistedIphoneClosureFingerprint(
      iphoneClosureFingerprint({
        enrollmentVerified: restoredEnrollmentVerified,
        enrollmentConfirmedAt: restoredEnrollmentConfirmedAt,
        cedulaFrenteDataUrl: value("contratoCedulaFrenteDataUrl"),
        cedulaRespaldoDataUrl: value("contratoCedulaRespaldoDataUrl"),
        selfieCedulaDataUrl: value("iphoneSelfieCedulaDataUrl"),
        fotoEntregaDataUrl: value("fotoEntregaDataUrl"),
        fotoRemisionDataUrl: value("fotoRemisionDataUrl"),
      })
    );
    setValorEquipoTotal(value("valorEquipoTotal"));
    setCuotaInicial(signedPlan ? String(signedPlan.valorInicial) : value("cuotaInicial"));
    setPlazoMeses(restoredInstallments);
    setTasaInteresEa(String(creditSettings.tasaInteresEa));
    setFianzaPorcentaje(restoredSuretyPercentage);
    setFechaPrimerPago(restoredFirstPaymentDate);
    setContratoAceptado(checked("contratoAceptado"));
    setContratoFotoDataUrl(
      value("contratoSelfieDataUrl") || value("contratoFotoDataUrl")
    );
    setContratoFotoAudit(
      value("contratoSelfieCapturedAt") ||
        value("contratoFotoCapturedAt") ||
        value("contratoSelfieSource") ||
        value("contratoFotoSource")
        ? {
            capturedAt:
              value("contratoSelfieCapturedAt") ||
              value("contratoFotoCapturedAt") ||
              new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("contratoSelfieSource") || value("contratoFotoSource")),
          }
        : null
    );
    setContratoCedulaFrenteDataUrl(
      value("contratoCedulaFrenteDataUrl") || value("cedulaFrenteDataUrl")
    );
    setContratoCedulaFrenteAudit(
      value("contratoCedulaFrenteCapturedAt") ||
        value("contratoCedulaFrenteSource")
        ? {
            capturedAt:
              value("contratoCedulaFrenteCapturedAt") || new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("contratoCedulaFrenteSource")),
          }
        : null
    );
    setContratoCedulaRespaldoDataUrl(
      value("contratoCedulaRespaldoDataUrl") || value("cedulaRespaldoDataUrl")
    );
    setContratoCedulaRespaldoAudit(
      value("contratoCedulaRespaldoCapturedAt") ||
        value("contratoCedulaRespaldoSource")
        ? {
            capturedAt:
              value("contratoCedulaRespaldoCapturedAt") ||
              new Date().toISOString(),
            source: restoredEvidenceAuditSource(value("contratoCedulaRespaldoSource")),
          }
        : null
    );
    setPagareAceptado(checked("pagareAceptado"));
    setCartaAceptada(checked("cartaAceptada"));
    setAutorizacionDatosAceptada(checked("autorizacionDatosAceptada"));
    const restoredAuthorizations = readCreditAuthorizationChoices(payload.autorizacionesTitular);
    setHolderAuthorizationDraft(restoredAuthorizations ? {
      draftId: draft.id,
      holderKey: creditAuthorizationHolderKey(
        value("clienteTipoDocumento") || DOCUMENT_TYPE_OPTIONS[0].value,
        value("clienteDocumento"),
        value("clienteTelefono"),
      ),
      choices: restoredAuthorizations,
    } : null);
    setFirmaSeguroDraftProcess(null);
    setDeliveryValidation(null);
    setAndroidEnrollment(EMPTY_ANDROID_ENROLLMENT_STATE);
    androidAutoEnrollmentKeyRef.current = "";
    veriffClientFormUnlockedRef.current = false;
    veriffRefreshGenerationRef.current += 1;
    veriffRefreshFlightRef.current = null;
    setVeriffRefreshing(false);
    setVeriffValidation(null);
    setVeriffRetryPolicy(EMPTY_VERIFF_RETRY_POLICY);
    setIdentityValidationModalOpen(false);
    setIdentityClientDetailsOpen(false);
    if (restoredVeriffValidationId) {
      veriffAutoSessionRef.current = true;
    } else {
      veriffAutoSessionRef.current = false;
    }
    setWizardStep(restoredWizardStep);

  };

  const createNewSaleFromClient = (creditId?: number | null) => {
    const credit =
      typeof creditId === "number"
        ? credits.find((item) => item.id === creditId) || null
        : selectedCredit;

    if (!credit) {
      return;
    }

    window.sessionStorage.setItem("finserpay-client-prefill", JSON.stringify(credit));
    window.location.assign("/dashboard/creditos");
  };

  useEffect(() => {
    if (!createClientMode || initialDraftId) {
      return;
    }

    const raw = window.sessionStorage.getItem("finserpay-client-prefill");

    if (!raw) {
      return;
    }

    try {
      const credit = JSON.parse(raw) as CreditItem;
      applyClientDataFromCredit(credit);
      setNotice({
        text:
          "Datos del cliente cargados desde su registro anterior. Completa equipo, identidad y contratos para la nueva venta.",
        tone: "emerald",
      });
    } catch {
      setNotice({
        text: "No se pudieron cargar los datos anteriores del cliente.",
        tone: "red",
      });
    } finally {
      window.sessionStorage.removeItem("finserpay-client-prefill");
    }
  }, [createClientMode, initialDraftId]);

  useEffect(() => {
    if (!createClientMode || !initialDraftId) {
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const loadDraft = async () => {
      try {
        updateDraftResumeHydration(true);
        setDraftResumeLoadFailed(false);
        setDraftErrorMessage("");
        setDraftStatus("loading");
        const params = new URLSearchParams({ id: String(initialDraftId) });
        let recoveringProfile = false;
        const { result, assigned } = await recoverAucoRead(async () => {
          const result = await requestJson<CreditDraftSingleResponse>(
            `/api/creditos/borradores?${params.toString()}`,
            { timeoutMs: 20_000, signal: controller.signal }
          ).catch(error => {
            if (controller.signal.aborted) throw error;
            throw new AucoReadError(null);
          });
          if (result.status === 404 && !recoveringProfile) return { result, assigned: null };
          if (!result.ok) throw new AucoReadError(result.status, result.data?.code, result.data?.error);
          if (!result.data?.item || result.data.item.id !== initialDraftId) {
            throw new Error("No se pudo confirmar el borrador solicitado.");
          }
          const assigned = await readProvider(result.data.item.id, controller.signal);
          return { result, assigned };
        }, {
          signal: controller.signal,
          recoverSession: () => requestSellerSessionRecovery(initialDraftId),
          onSessionRequired: () => { recoveringProfile = true; },
          retryDelays: [1000, 2000],
        });

        if (cancelled) {
          return;
        }

        if (result.status === 404) {
          cancelPendingDraftAutosave(true);
          setDraftId(null);
          analystDataSnapshotRef.current = null;
          setAnalystDataRevision(0);
          analystFinancialSnapshotRef.current = null;
          analystEvidenceSnapshotRef.current = null;
          setAnalystFinancialRevision(0);
          setAnalystEvidenceRevision(0);
          setDraftStatus("idle");
          setDraftErrorMessage("");
          replaceDraftInUrl(null);
          updateDraftResumeHydration(false);
          setNotice({
            text: "La solicitud anterior ya no está disponible. Puedes iniciar una nueva validación.",
            tone: "amber",
          });
          return;
        }

        if (!result.ok || !result.data?.item) {
          throw new Error(result.data?.error || "No se encontro el borrador");
        }

        const restoredDraftId = result.data.item.id;
        if (cancelled) return;
        applyDraftPayload(result.data.item, assigned);
        if (assigned) {
          setFirmaSeguroPendingDraftId(null);
          setFirmaSeguroDraftProcess(null);
          setNotice({ text: "Solicitud de AUCO recuperada.", tone: "emerald" });
          return;
        }
        let firmaSeguroLoadIssue = "";

        try {
          const firmaSeguroResult = await requestJson<FirmaSeguroResponse>(
            `/api/creditos/borradores/${result.data.item.id}/firma-seguro`
          );

          if (!firmaSeguroResult.ok || !firmaSeguroResult.data?.ok) {
            firmaSeguroLoadIssue = formatFirmaSeguroApiFailure(
              firmaSeguroResult.data,
              "No se pudo consultar el estado de FirmaSeguro"
            );
          } else if (!cancelled) {
            const process = firmaSeguroResult.data.process || null;
            // El GET de FirmaSeguro puede confirmar la nueva versión y limpiar
            // el marcador de corrección. Relee el borrador antes de publicar
            // su estado en pantalla para no dejar bloqueada la remisión.
            const reconciledDraft = await requestJson<CreditDraftSingleResponse>(
              `/api/creditos/borradores?id=${restoredDraftId}`,
              { timeoutMs: 20_000 },
            );
            if (!reconciledDraft.ok || !reconciledDraft.data?.item) {
              throw new Error("No se pudo sincronizar la solicitud después de consultar FirmaSeguro.");
            }
            if (cancelled) return;
            const reconciledPayload = reconciledDraft.data.item.payload || {};
            synchronizeEquipmentImeiConfirmation(reconciledDraft.data.item);
            const identityCorrectionPending =
              reconciledPayload.firmaSeguroIdentityCorrectionPending === true;
            setFirmaSeguroIdentityCorrectionPending(identityCorrectionPending);
            auditedIdentityCorrectionRef.current =
              hasAuditedCreditIdentityCorrection(reconciledPayload);
            setFirmaSeguroDraftProcess(process);
            setFirmaSeguroPendingDraftId((pending) =>
              pending === restoredDraftId ? null : pending
            );

            if (identityCorrectionPending) {
              setWizardStep(4);
            } else if (
              resolveFirmaSeguroProcessUiState(process) === "signed" &&
              !process?.requiresFirstPaymentDateReissue
            ) {
              if (Number(reconciledDraft.data.item.currentStep || reconciledPayload.wizardStep || 2) >= 5) setWizardStep(5);
            }
            if (resolveFirmaSeguroProcessUiState(process) === "error") {
              firmaSeguroLoadIssue = formatFirmaSeguroProcessIssue(process);
            }
          }
        } catch (firmaSeguroError) {
          firmaSeguroLoadIssue = sanitizeFirmaSeguroVisibleText(
            firmaSeguroError instanceof Error
              ? firmaSeguroError.message
              : "No se pudo consultar el estado de FirmaSeguro"
          );
        }

        if (cancelled) {
          return;
        }

        setNotice({
          text: firmaSeguroLoadIssue
            ? `Borrador cargado, pero FirmaSeguro requiere atención: ${firmaSeguroLoadIssue}`
            : "Borrador cargado. Puedes continuar o corregir el proceso del asesor.",
          tone: firmaSeguroLoadIssue ? "red" : "emerald",
        });
      } catch (error) {
        if (cancelled) {
          return;
        }

        const message =
          error instanceof Error ? error.message : "No se pudo abrir el borrador";
        setDraftResumeLoadFailed(true);
        setDraftStatus("error");
        setDraftErrorMessage(message);
        updateDraftResumeHydration(false);
        setNotice({
          text: message,
          tone: "red",
        });
      }
    };

    void loadDraft();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [createClientMode, draftLoadRetryKey, initialDraftId, requestSellerSessionRecovery]);

  useEffect(() => {
    if (!createClientMode || !draftId || !iphoneFactory) {
      return;
    }

    let cancelled = false;
    const syncEnrollmentReview = async () => {
      try {
        const result = await requestJson<IphoneEnrollmentStatusResponse>(
          `/api/creditos/borradores/${draftId}/iphone-enrollment`
        );
        if (cancelled) {
          return;
        }
        if (!result.ok || !result.data?.ok) {
          iphoneEnrollmentReviewIdRef.current = "";
          setIphoneEnrollmentReview(null);
          setIphoneEnrollmentVerified(false);
          setIphoneEnrollmentConfirmedAt("");
          return;
        }

        const review = result.data.review || null;
        const nextReviewId = review?.id || "";
        if (iphoneEnrollmentReviewIdRef.current === nextReviewId) {
          return;
        }
        iphoneEnrollmentReviewIdRef.current = nextReviewId;
        setIphoneEnrollmentReview(review);
        setIphoneEnrollmentVerified(Boolean(review));
        setIphoneEnrollmentConfirmedAt(review?.approvedAt || "");
        setPersistedIphoneClosureFingerprint("");
      } catch {
        // Ante una lectura no confiable, la interfaz tambien falla de forma
        // conservadora. Una consulta posterior puede restaurar la aprobacion.
        iphoneEnrollmentReviewIdRef.current = "";
        setIphoneEnrollmentReview(null);
        setIphoneEnrollmentVerified(false);
        setIphoneEnrollmentConfirmedAt("");
      }
    };

    void syncEnrollmentReview();
    const intervalId = window.setInterval(() => {
      void syncEnrollmentReview();
    }, 8_000);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [createClientMode, draftId, iphoneFactory]);

  const canSynchronizeAnalystData = createClientMode && !simulatorMode && !deliveryMode &&
    !draftResumeHydrating && !draftResumeLoadFailed && !creating && !completedCredit &&
    draftStatus !== "loading";
  useEffect(() => {
    if (!canSynchronizeAnalystData || !draftId) return;
    const currentDraftId = draftId;
    if (!analystDataSnapshotRef.current) {
      analystDataSnapshotRef.current = readAnalystDraftDataSnapshot(currentDraftId, {});
    }
    if (!analystFinancialSnapshotRef.current || analystFinancialSnapshotRef.current.draftId !== currentDraftId) {
      analystFinancialSnapshotRef.current = readAnalystDraftFinancialSnapshot(currentDraftId, {});
      analystEvidenceSnapshotRef.current = readAnalystDraftEvidenceSnapshot(currentDraftId, {});
    }
    const polling = startVisibleDraftDataPolling({
      load: async (signal) => {
        const result = await requestJson<CreditDraftAnalystDataResponse>(
          `/api/creditos/borradores?id=${currentDraftId}&datosAnalista=1`,
          { signal, cache: "no-store", timeoutMs: 10_000 },
        );
        let draft = result.ok && result.data?.item?.id === currentDraftId ? result.data.item : null;
        if (!draft) return null;
        const clientSnapshot = analystDataSnapshotRef.current;
        if (draft.payload?.firmaSeguroClientCorrectionId && clientSnapshot &&
          Number(draft.payload.analystDataRevision || 0) > clientSnapshot.revision) {
          const signature = await requestJson<FirmaSeguroResponse>(
            `/api/creditos/borradores/${currentDraftId}/firma-seguro`,
            { signal, cache: "no-store", timeoutMs: 20_000 },
          );
          draft = { ...draft, payload: { ...draft.payload,
            __analystFirmaSeguroProcess: signature.ok ? signature.data?.process || null : null } };
        }
        const evidenceSnapshot = analystEvidenceSnapshotRef.current;
        if (evidenceSnapshot && hasPendingAnalystDraftEvidence(evidenceSnapshot, currentDraftId, draft.payload || {})) {
          // Attachment bytes are downloaded once for a new analyst revision,
          // under the same authenticated scope and abort controller as the poll.
          const full = await requestJson<CreditDraftSingleResponse>(
            `/api/creditos/borradores?id=${currentDraftId}`,
            { signal, cache: "no-store", timeoutMs: 20_000 },
          );
          return full.ok && full.data?.item?.id === currentDraftId
            ? { ...full.data.item, payload: { ...full.data.item.payload, __analystEvidenceLoaded: true,
              __analystFirmaSeguroProcess: full.data.item.payload?.analystDataRevision === draft.payload?.analystDataRevision
                ? draft.payload?.__analystFirmaSeguroProcess : undefined } } : draft;
        }
        return draft;
      },
      apply: (draft) => {
        if (draft) synchronizeAnalystDraftData(draft);
      },
      isVisible: () => document.visibilityState === "visible",
      schedule: (callback, delay) => window.setTimeout(callback, delay),
      cancel: (timer) => window.clearTimeout(timer as number),
    });
    window.addEventListener("focus", polling.refresh);
    document.addEventListener("visibilitychange", polling.refresh);
    return () => {
      polling.stop();
      window.removeEventListener("focus", polling.refresh);
      document.removeEventListener("visibilitychange", polling.refresh);
    };
  }, [canSynchronizeAnalystData, draftId, synchronizeAnalystDraftData]);

  useEffect(() => {
    if (wizardStepTransitionInFlightRef.current) return;
    if (draftResumeHydrationRef.current) {
      cancelPendingDraftAutosave();
      return;
    }
    if (
      !createClientMode ||
      simulatorMode ||
      deliveryMode ||
      dataCreditoFinancialTermsRecovery ||
      draftResumeHydrating ||
      draftResumeLoadFailed ||
      firmaSeguroDraftCorrectionPending ||
      firmaSeguroSubmitting ||
      pendingFirmaSeguroDispatch ||
      (firmaSeguroProcessSent && !firmaSeguroProcessSigned) ||
      !draftId ||
      !draftHasMeaningfulData
    ) {
      cancelPendingDraftAutosave();
      return;
    }

    if (applyingDraftRef.current) {
      return;
    }

    // Guardar datos no equivale a confirmar el IMEI ni a solicitar el avance.
    const persistedWizardStep = resolvePersistedDraftStep(canAdminMoveFreelyInFactory
      ? Math.min(nextFactoryStep.id, Math.max(2, wizardStep))
      : wizardStep);
    const requestBody = serializeCreditDraftSaveRequest({ draftId, currentStep: persistedWizardStep,
      payloadScope: firmaSeguroProcessSigned && persistedWizardStep >= 5 ? "DELIVERY_EVIDENCE" : "FULL", payload: factoryDraftPayload });
    if (draftSaveConflictFingerprintRef.current === requestBody) {
      cancelPendingDraftAutosave();
      return;
    }

    cancelPendingDraftAutosave();
    setDraftStatus("idle");
    setDraftErrorMessage("");
    const saveGeneration = draftSaveGenerationRef.current;
    const closureFingerprintAtSchedule = currentIphoneClosureFingerprint;
    let requestController: AbortController | null = null;
    const timerId = window.setTimeout(() => {
      draftSaveTimerRef.current = null;
      const canonicalDraftId = draftId;
      if (!canonicalDraftId || draftSaveConflictFingerprintRef.current === requestBody) {
        return;
      }
      requestController = new AbortController();
      draftSaveAbortControllerRef.current = requestController;

      const saveDraft = async () => {
        try {
          setDraftStatus("saving");
          setDraftErrorMessage("");
          let result = await requestJson<CreditDraftSingleResponse>(
            "/api/creditos/borradores",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              signal: requestController?.signal,
              body: requestBody,
            }
          );

          if ((!canAdmin && result.status === 401) || (result.status === 403 && result.data?.code === "SELLER_SESSION_REQUIRED")) {
            result = await recoverDraftRequest(canonicalDraftId,
              () => requestJson<CreditDraftSingleResponse>("/api/creditos/borradores", {
                method: "POST", headers: { "Content-Type": "application/json" },
                signal: requestController?.signal, body: requestBody,
              }),
              () => !requestController?.signal.aborted && draftSaveGenerationRef.current === saveGeneration
                && currentEquipmentDraftIdRef.current === canonicalDraftId,
            );
          }

          if (
            requestController?.signal.aborted ||
            draftSaveGenerationRef.current !== saveGeneration
          ) {
            return;
          }

          if (resumeActiveSolicitudFromConflict(result, canonicalDraftId)) {
            return;
          }

          if (result.data?.code === "IMEI_CONFIRMATION_REQUIRED") {
            recoverEquipmentImeiConfirmation(canonicalDraftId);
            return;
          }

          if (result.status === 409) draftSaveConflictFingerprintRef.current = requestBody;
          if (
            result.status === 409 &&
            result.data?.code === DRAFT_REQUIRES_DATACREDITO_CODE
          ) {
            setDraftStatus("idle");
            setDraftErrorMessage("");
            return;
          }

          if (!result.ok || !result.data?.item) {
            throw new Error(formatCreditDraftSaveError(result.data));
          }

          draftSaveConflictFingerprintRef.current = null;
          setDraftId(result.data.item.id);
          synchronizeEquipmentImeiConfirmation(result.data.item);
          setDraftStatus("saved");
          setDraftErrorMessage("");
          setPersistedIphoneClosureFingerprint(closureFingerprintAtSchedule);
          synchronizeAnalystDraftData(result.data.item);
        } catch (error) {
          if (
            requestController?.signal.aborted ||
            draftSaveGenerationRef.current !== saveGeneration
          ) {
            return;
          }

          const message =
            error instanceof Error
              ? error.message
              : "No se pudo guardar el borrador";

          setDraftStatus("error");
          setDraftErrorMessage(message);
          setNotice({
            text: message,
            tone: "red",
          });
        } finally {
          if (draftSaveAbortControllerRef.current === requestController) {
            draftSaveAbortControllerRef.current = null;
          }
        }
      };

      void saveDraft();
    }, 1200);

    draftSaveTimerRef.current = timerId;

    return () => {
      if (draftSaveTimerRef.current === timerId) {
        window.clearTimeout(timerId);
        draftSaveTimerRef.current = null;
      }

      requestController?.abort();
      if (draftSaveAbortControllerRef.current === requestController) {
        draftSaveAbortControllerRef.current = null;
      }
      if (draftSaveGenerationRef.current === saveGeneration) {
        draftSaveGenerationRef.current += 1;
      }
    };
  }, [
    cancelPendingDraftAutosave,
    canAdmin,
    canAdminMoveFreelyInFactory,
    equipmentImeiConfirmed,
    createClientMode,
    deliveryMode,
    dataCreditoFinancialTermsRecovery,
    draftHasMeaningfulData,
    draftId,
    draftResumeLoadFailed,
    draftResumeHydrating,
    factoryDraftPayload,
    firmaSeguroDraftCorrectionPending,
    firmaSeguroSubmitting,
    pendingFirmaSeguroDispatch,
    firmaSeguroProcessSent,
    firmaSeguroProcessSigned,
    currentIphoneClosureFingerprint,
    nextFactoryStep.id,
    recoverDraftRequest,
    resumeActiveSolicitudFromConflict,
    simulatorMode,
    synchronizeAnalystDraftData,
    wizardStep,
    wizardStepTransitioning,
  ]);

  useEffect(() => {
    if (applyingDraftRef.current) {
      applyingDraftRef.current = false;
    }
  });

  const completeMissingPrimaryIdentity = async () => {
    const approval = dataCreditoApproval;
    if (!canSeeInternalPricing || !draftId || !approval?.creditRiskExceptionId ||
        approval.creditAuthorizationSource !== "INTERNAL_EXCEPTION" || !approval.identity || completingMissingIdentity) return;
    const effective = approval.identity.effective;
    const input = {
      draftId, creditRiskExceptionId: approval.creditRiskExceptionId,
      ...(!effective.firstSurname ? { firstSurname: missingIdentitySurname.normalize("NFC").trim() } : {}),
      ...(!effective.documentNumber ? { documentNumber: approval.documentNumber } : {}),
      ...(!effective.documentType ? { documentType: "CEDULA_DE_CIUDADANIA" } : {}),
    };
    if (!effective.firstSurname && !String(input.firstSurname || "").trim()) {
      setMissingIdentityReviewError("Confirma el primer apellido real del documento. Este dato no fue verificado por DataCrédito.");
      return;
    }
    setCompletingMissingIdentity(true);
    setMissingIdentityReviewError("");
    try {
      const response = await requestJson<{ ok?: boolean; error?: string }>(
        `/api/creditos/datacredito/evaluaciones/${encodeURIComponent(approval.assessmentId)}`, {
          method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
        });
      if (!response.ok || !response.data?.ok) throw new Error(response.data?.error || "No se pudo registrar la revisión de identidad.");
      cancelPendingDraftAutosave(true);
      setMissingIdentitySurname("");
      setDataCreditoApproval(null);
      setDataCreditoBypassed(false);
      setNotice({ text: "Identidad completada mediante revisión administrativa registrada. Confirma los nombres antes de continuar.", tone: "emerald" });
    } catch (error) {
      setMissingIdentityReviewError(error instanceof Error ? error.message : "No se pudo registrar la revisión de identidad.");
    } finally { setCompletingMissingIdentity(false); }
  };

  const handleDataCreditoBypass = () => {
    setDataCreditoAssessmentId(null);
    setDataCreditoResumeErrorCode(null);
    setDataCreditoApproval(null);
    setDataCreditoBypassed(true);
    updateDraftResumeHydration(false);
  };

  const handleDataCreditoAssessmentInvalidated = () => {
    setDataCreditoApproval(null);
    setDataCreditoBypassed(false);
    setFianzaPorcentaje(String(creditSettings.fianzaPorcentaje));
  };

  const handleDataCreditoFinancialTermsOutdated = () => {
    const signatureState = resolveFirmaSeguroProcessUiState(firmaSeguroDraftProcess);
    if (signatureState === "waiting" || signatureState === "signed") return false;
    cancelPendingDraftAutosave(true);
    setDataCreditoResumeErrorCode(CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE);
    setDataCreditoBypassed(false);
    updateDraftResumeHydration(false);
    setWizardStep(1);
    setNotice({
      text: "La oferta conserva condiciones anteriores. Renueva la oferta con la consulta vigente, sin una nueva consulta ni cobro. Se conservan el equipo, la inicial y la validación facial.",
      tone: "amber",
    });
    return true;
  };

  const handleDataCreditoApproved = async (
    result: DataCreditoApprovedResult
  ) => {
    const restoredDraftSnapshot = restoredDraftSnapshotRef.current;
    const restoredDraftId = result.solicitudId || draftId;
    const restoringDraftAssessment = Boolean(
      restoredDraftSnapshot &&
        restoredDraftSnapshot.draftId === restoredDraftId &&
        restoredDraftSnapshot.assessmentId === result.assessmentId
    );
    // A stale recovery marker must not turn rehydration of the linked approval into a renewal.
    const refreshingFinancialTerms = dataCreditoFinancialTermsRecovery && !restoringDraftAssessment;
    if (refreshingFinancialTerms && !hasCurrentCreditOriginationTerms(result.offer.financialSettings)) {
      setNotice({ text: "La política aún conserva condiciones anteriores. El administrador debe actualizarla antes de renovar la oferta. No se hizo una nueva consulta.", tone: "amber" });
      return;
    }

    if (restoringDraftAssessment) {
      cancelPendingDraftAutosave(true);
      applyingDraftRef.current = true;
    } else if (result.solicitudId) {
      cancelPendingDraftAutosave(true);
      if (analystDataSnapshotRef.current?.draftId !== result.solicitudId) {
        analystDataSnapshotRef.current = readAnalystDraftDataSnapshot(result.solicitudId, {});
        setAnalystDataRevision(0);
        analystFinancialSnapshotRef.current = readAnalystDraftFinancialSnapshot(result.solicitudId, {});
        analystEvidenceSnapshotRef.current = readAnalystDraftEvidenceSnapshot(result.solicitudId, {});
        setAnalystFinancialRevision(0);
        setAnalystEvidenceRevision(0);
      }
      setDraftId(result.solicitudId);
      setDraftStatus("saved");
      setDraftErrorMessage("");
      replaceDraftInUrl(result.solicitudId);
    }

    const maxInstallmentCount = normalizeCreditInstallments(
      result.offer.installmentCount,
      DEFAULT_CREDIT_INSTALLMENTS,
      MAX_CREDIT_INSTALLMENTS
    );
    const sameAssessment = dataCreditoAssessmentId === result.assessmentId;
    const preserveAucoTerm = result.platform === "IPHONE" && (
      restoringDraftAssessment
        ? hasStartedAucoProcess(restoredDraftSnapshot?.auco)
        : sameAssessment && restoredDraftId === draftId && aucoIphonePlanLocked
    );
    const selectionLimit = preserveAucoTerm ? MAX_CREDIT_INSTALLMENTS : maxInstallmentCount;
    const restoredInstallmentCount =
      restoringDraftAssessment && restoredDraftSnapshot
        ? parseCreditInstallmentSelection(
            restoredDraftSnapshot.plazoMeses,
            selectionLimit
          )
        : sameAssessment || refreshingFinancialTerms
          ? parseCreditInstallmentSelection(plazoMeses, selectionLimit)
          : null;
    if (preserveAucoTerm && restoredInstallmentCount === null) {
      setDraftResumeLoadFailed(true);
      updateDraftResumeHydration(false);
      setNotice({ text: "No se pudo verificar el plazo guardado de AUCO. Revisa la solicitud antes de continuar.", tone: "red" });
      return;
    }
    const installmentCount = restoredInstallmentCount ?? maxInstallmentCount;
    const financialSettings = resolveCreditPolicyFinancialSettings({
      globalSettings: globalCreditSettings,
      policyFinancialSettings: result.offer.financialSettings,
      legacyOfferSuretyPercentage: result.offer.suretyPercentage,
      numeroCuotas: installmentCount,
    });
    const policyFrequency = normalizePaymentFrequency(
      financialSettings.frecuenciaPago
    );
    const restoredFrequency =
      result.creditAuthorizationSource === "INTERNAL_EXCEPTION"
        ? policyFrequency
        : restoringDraftAssessment && restoredDraftSnapshot
        ? normalizePaymentFrequency(restoredDraftSnapshot.frecuenciaPago)
        : sameAssessment || refreshingFinancialTerms
          ? normalizePaymentFrequency(frecuenciaPagoCredito)
          : policyFrequency;
    const firstPaymentDate =
      restoringDraftAssessment && restoredDraftSnapshot
        ? restoredDraftSnapshot.fechaPrimerPago
        : (sameAssessment || refreshingFinancialTerms) && fechaPrimerPago
          ? fechaPrimerPago
          : getDefaultFirstPaymentDate(new Date(), restoredFrequency);
    const restoredSuretyNumber = Number(
      restoredDraftSnapshot?.fianzaPorcentaje
    );
    const restoredSuretyPercentage =
      result.creditAuthorizationSource === "INTERNAL_EXCEPTION"
        ? result.offer.suretyPercentage
        : restoringDraftAssessment && Number.isFinite(restoredSuretyNumber)
        ? restoredSuretyNumber
        : result.offer.suretyPercentage;
    const resultFinancialSettings = result.offer.financialSettings;
    const approvedResult = restoringDraftAssessment && result.creditAuthorizationSource !== "INTERNAL_EXCEPTION"
      ? {
          ...result,
          offer: {
            ...result.offer,
            suretyPercentage: restoredSuretyPercentage,
            ...(resultFinancialSettings &&
            typeof resultFinancialSettings === "object" &&
            !Array.isArray(resultFinancialSettings)
              ? {
                  financialSettings: {
                    ...resultFinancialSettings,
                    frecuenciaPago: restoredFrequency,
                  },
                }
              : {}),
          },
        }
      : result;
    pendingDraftFinancialTermsRef.current = {
      documento: result.documentNumber.replace(/\D/g, ""),
      plazoMeses: String(installmentCount),
      fechaPrimerPago: firstPaymentDate,
      frecuenciaPago: restoredFrequency,
      fianzaPorcentaje: String(restoredSuretyPercentage),
      policyControlled: true,
      restoringDraft: restoringDraftAssessment,
    };
    setDataCreditoAssessmentId(result.assessmentId);
    setDataCreditoResumeErrorCode(null);
    setDataCreditoApproval(approvedResult);
    setDataCreditoBypassed(false);
    setClienteTipoDocumento("CEDULA_DE_CIUDADANIA");
    setClienteDocumento(result.documentNumber);
    const recoveredIdentity = result.identity?.effective;
    if (recoveredIdentity?.nameMode === "FULL_NAME_ONLY") setClienteNombre(getDataCreditoClientDisplayName(result));
    setClientePrimerApellido(recoveredIdentity?.firstSurname || "");
    if (!auditedIdentityCorrectionRef.current && (!sameAssessment || !editingDataCreditoNames)) {
      preservedCanonicalClientNameRef.current = null;
      setClientePrimerNombre(recoveredIdentity?.names || "");
      setClienteSegundoApellido(recoveredIdentity?.secondSurname || "");
    }
    setEditingDataCreditoNames(false);
    setFianzaPorcentaje(String(restoredSuretyPercentage));
    setPlazoMeses(String(installmentCount));
    setFechaPrimerPago(firstPaymentDate);

    if (refreshingFinancialTerms) {
      restoredDraftSnapshotRef.current = null;
      updateDraftResumeHydration(false);
      setWizardStep(2);
      setNotice({ text: "Oferta renovada con la consulta vigente, sin nueva consulta ni cobro. Revisa la cuota antes de enviar nuevamente a firma; se conservaron el equipo, la inicial y la validación facial.", tone: "emerald" });
    } else if (restoringDraftAssessment && restoredDraftSnapshot) {
      setWizardStep(restoredDraftSnapshot.wizardStep);
      try {
        if (restoredDraftSnapshot.auco) {
          setVeriffRestoreFailure(null);
          setVeriffInlineMessage("");
        } else if (restoredDraftSnapshot.veriffValidationId) {
          const restoredValidation = await refreshVeriffValidation(
            restoredDraftSnapshot.veriffValidationId,
            {
              expectedDraftId: restoredDraftSnapshot.draftId,
              expectedDocumentNumber: result.documentNumber,
              lockDataCreditoIdentity: true,
              silent: true,
            }
          );
          if (!restoredValidation) {
            setWizardStep(
              clampWizardStep(
                restoredDraftSnapshot.wizardStep >= 4
                  ? 4
                  : restoredDraftSnapshot.wizardStep
              )
            );
            setVeriffRestoreFailure({
              validationId: restoredDraftSnapshot.veriffValidationId,
              draftId: restoredDraftSnapshot.draftId,
              documentNumber: result.documentNumber,
              targetStep: restoredDraftSnapshot.wizardStep,
            });
            setVeriffInlineMessage(
              "No se pudo restaurar la validación facial guardada. Reintenta antes de continuar."
            );
            setNotice({
              text:
                "La solicitud fue cargada, pero no se pudo recuperar la validación facial. Reintenta desde el paso 3: identidad y firma.",
              tone: "red",
            });
          } else if (
            dataCreditoCreditCreationMode &&
            !veriffApprovalCanUnlockClient(
              restoredValidation,
              restoredDraftSnapshot.draftId,
              result.documentNumber
            )
          ) {
            setWizardStep(
              clampWizardStep(
                restoredDraftSnapshot.wizardStep >= 4
                  ? 4
                  : restoredDraftSnapshot.wizardStep
              )
            );
            setNotice({
              text:
                "La validación facial guardada aún no está aprobada. Complétala en el paso 3 antes de firmar.",
              tone: "amber",
            });
          } else {
            setVeriffRestoreFailure(null);
          }
        } else if (
          dataCreditoCreditCreationMode &&
          restoredDraftSnapshot.wizardStep >= 4
        ) {
          setWizardStep(4);
          setVeriffInlineMessage(
            "La solicitud no tiene una validación facial guardada. Genera el código y completa la identidad antes de continuar."
          );
          setNotice({
            text:
              "Falta la validación facial. La solicitud quedó en el paso 3 para completarla antes de firmar.",
            tone: "amber",
          });
        }
      } finally {
        restoredDraftSnapshotRef.current = null;
        updateDraftResumeHydration(false);
      }
    } else if (wizardStep !== 1) {
      setWizardStep(1);
      updateDraftResumeHydration(false);
    } else {
      updateDraftResumeHydration(false);
    }
  };

  const openLookupCredit = (creditId: number) => {
    if (!lookupMode) {
      setSelectedId(creditId);
      return;
    }

    const params = new URLSearchParams();
    const nextSearch = activeSearch || searchTerm.trim();

    if (nextSearch) {
      params.set("search", nextSearch);
    }

    if (deliveryMode) {
      params.set("mode", "delivery");
    }

    params.set("selected", String(creditId));
    const href = params.toString() ? `${pathname}?${params.toString()}` : pathname;
    window.location.assign(href);
  };

  const openLookupDetail = (creditId: number) => {
    if (!lookupMode) {
      setSelectedId(creditId);
      return;
    }

    setSelectedId(creditId);
    setShowSearchResults(false);
    setShowLookupDetail(true);
    focusSelectedCreditPanel();
    focusLookupDetailPanel();
  };

  const contractPreviewNode = (
    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] p-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
        Contrato de financiacion de equipo movil, tratamiento de datos y herramientas tecnologicas
      </p>
      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
        <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
        <p>NIT: 902052909-4</p>
        <p>Domicilio: Ibague - Tolima</p>

        <div className="mt-5">
          <p className="font-black text-slate-950">
            CONTRATO DE FINANCIACION DE EQUIPO MOVIL, AUTORIZACION DE TRATAMIENTO DE DATOS Y USO DE HERRAMIENTAS TECNOLOGICAS
          </p>
          <p className="mt-2">Entre los suscritos a saber:</p>
          <p className="mt-3">
            <span className="font-semibold text-slate-950">EL ACREEDOR:</span> FINSER PAY S.A.S.
          </p>
          <p>
            <span className="font-semibold text-slate-950">EL DEUDOR:</span>{" "}
            {clienteNombre || "{{NOMBRE_CLIENTE}}"}, identificado con {clienteTipoDocumentoLabel} No.{" "}
            {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
          <p className="mt-3">
            Se celebra el presente contrato de financiacion, el cual se regira por las siguientes clausulas:
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">1. OBJETO</p>
          <p className="mt-2">
            El ACREEDOR financia al DEUDOR la adquisicion del equipo movil descrito a continuacion:
          </p>
          <p className="mt-2">Equipo: {referenciaEquipo || "{{EQUIPO}}"}</p>
          <p>IMEI: {imei || "{{IMEI}}"}</p>
          <p>Valor total: {currency(valorTotalEquipoNumero)}</p>
          <p>Cuota inicial: {currency(cuotaInicialNumero)}</p>
          <p>Valor financiado: {currency(financialPlan.saldoBaseFinanciado)}</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">2. CONDICIONES DEL CREDITO</p>
          <p className="mt-2">El DEUDOR se obliga a pagar:</p>
          <p className="mt-2">Total a pagar: {exactCurrency(saldoFinanciado)}</p>
          <p>Numero de cuotas: {plazoMesesNumero || "{{NUM_CUOTAS}}"}</p>
          <p>Frecuencia de pago: {frecuenciaPagoLabel}</p>
          <p>{cuotaPactadaLabel}: {exactCurrency(valorCuotaPactada)}</p>
          <p>Fecha primer pago: {fechaPrimerPagoLabel}</p>
          <p className="mt-2">El incumplimiento de una o mas cuotas dara lugar a:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Exigibilidad inmediata de la obligacion</li>
            <li>Cobro de intereses de mora conforme a la ley</li>
            <li>Gastos de cobranza</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">3. NATURALEZA DEL CONTRATO</p>
          <p className="mt-2">
            El presente contrato es de caracter comercial y privado, no constituye actividad financiera vigilada por la Superintendencia Financiera, sino una financiacion directa entre particulares.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">4. AUTORIZACION DE TRATAMIENTO DE DATOS</p>
          <p className="mt-2">
            El DEUDOR autoriza de manera libre, previa, expresa e informada a FINSER PAY S.A.S. para:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Consultar, reportar y actualizar informacion en centrales de riesgo</li>
            <li>Verificar identidad y comportamiento crediticio</li>
            <li>Usar sus datos para gestion de cobro</li>
          </ul>
          <p className="mt-2">En cumplimiento de la Ley 1581 de 2012 y normas concordantes.</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">5. AUTORIZACION DE HERRAMIENTAS TECNOLOGICAS</p>
          <p className="mt-2">
            El DEUDOR declara conocer y aceptar que el equipo financiado podra contar con herramientas tecnologicas de gestion, tales como:
          </p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Restricciones de uso</li>
            <li>Configuraciones de seguridad</li>
            <li>Limitaciones operativas en caso de incumplimiento</li>
          </ul>
          <p className="mt-2">
            Estas herramientas son aceptadas como mecanismo de gestion del riesgo y garantia del credito, y no constituyen sancion, coaccion ni vulneracion de derechos fundamentales.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">6. DECLARACIONES DEL DEUDOR</p>
          <p className="mt-2">El DEUDOR manifiesta que:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Ha leido y comprendido el contrato</li>
            <li>Acepta voluntariamente las condiciones</li>
            <li>Recibe el equipo en perfecto estado</li>
            <li>La informacion suministrada es veraz</li>
          </ul>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">7. MERITO EJECUTIVO</p>
          <p className="mt-2">
            El presente contrato presta merito ejecutivo conforme a la ley, junto con el pagare suscrito.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">8. FIRMA ELECTRONICA</p>
          <p className="mt-2">El DEUDOR acepta que la firma realizada mediante:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Registro de IP</li>
            <li>Correo electronico</li>
            <li>Evidencia fotografica</li>
          </ul>
          <p className="mt-2">constituye firma valida conforme a la Ley 527 de 1999.</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">9. JURISDICCION</p>
          <p className="mt-2">
            Para todos los efectos legales, las partes fijan como domicilio la ciudad de Ibague - Tolima.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">10. ACEPTACION</p>
          <p className="mt-2">
          El presente contrato se entiende aceptado electronicamente por el DEUDOR en la fecha {documentDateTimeLabel}, quedando registro digital verificable.
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
          <p>NIT: 902052909-4</p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">EL DEUDOR</p>
          <p>{clienteNombre || "{{NOMBRE_CLIENTE}}"}</p>
          <p>
            {clienteTipoDocumentoLabel} {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">EVIDENCIA FOTOGRAFICA</p>
          <div className="mt-3 rounded-[20px] border border-dashed border-[#d8c9b1] bg-[#fcfaf6] p-3">
            {contratoFotoDataUrl ? (
              <img
                src={contratoFotoDataUrl}
                alt="Foto del cliente"
                className="h-40 w-full rounded-[16px] object-cover"
              />
            ) : (
              <div className="flex h-40 items-center justify-center rounded-[16px] bg-white text-sm text-slate-500">
                [ FOTO DEL CLIENTE ]
              </div>
            )}
          </div>
        </div>

        <div className="mt-5">
          <p className="font-black text-slate-950">FIRMA DIGITAL</p>
          <div className="mt-3 rounded-[20px] border border-dashed border-[#d8c9b1] bg-[#fcfaf6] p-3">
            {contratoFirmaDataUrl ? (
              <img
                src={contratoFirmaDataUrl}
                alt="Firma digital"
                className="h-24 w-full rounded-[16px] object-contain"
              />
            ) : (
              <div className="flex h-24 items-center justify-center rounded-[16px] bg-white text-sm text-slate-500">
                {"{{firma_digital}}"}
              </div>
            )}
          </div>
          <p className="mt-3">Nombre: {clienteNombre || "{{NOMBRE_CLIENTE}}"}</p>
          <p>
            {clienteTipoDocumentoLabel} {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
          </p>
          <p>Fecha: {documentDateTimeLabel}</p>
        </div>
      </div>
    </div>
  );

  if (shouldShowDeviceChoice) {
    return (
      <main className="min-h-screen bg-[#eef3f7] px-4 py-8 text-slate-950">
        <section className="mx-auto max-w-5xl rounded-[28px] border border-slate-200 bg-white p-6 shadow-[0_24px_80px_rgba(15,23,42,0.10)]">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div>
              <FinserBrand compact showTagline={false} />
              <p className="mt-6 inline-flex rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-black uppercase tracking-[0.2em] text-emerald-700">
                Nueva venta
              </p>
              <h1 className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">
                VAMOS POR ESA VENTA
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
                Elige el tipo de equipo para abrir el flujo correcto de credito,
                firma y validacion.
              </p>
            </div>
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-black text-slate-700 transition hover:bg-slate-50"
            >
              Volver al dashboard
            </Link>
          </div>
        </section>

        <section className="mx-auto mt-6 grid max-w-5xl gap-5 md:grid-cols-2">
          <Link
            href={buildCreditPlatformHref("android")}
            className="group overflow-hidden rounded-[28px] border border-emerald-300 bg-slate-950 shadow-[0_24px_80px_rgba(15,23,42,0.16)] transition hover:-translate-y-1 hover:shadow-[0_28px_90px_rgba(15,23,42,0.24)]"
          >
            <NextImage
              src="/assets/creditos/android-choice.png"
              alt="Android"
              width={1536}
              height={1024}
              priority
              className="aspect-[3/2] w-full object-cover transition duration-300 group-hover:scale-[1.02]"
            />
            <div className="flex items-center justify-between gap-4 p-5 text-white">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.2em] text-emerald-300">
                  Fabrica actual
                </p>
                <h2 className="mt-2 text-3xl font-black">ANDROID</h2>
                <p className="mt-1 text-sm text-slate-300">
                  Trustonic / Zero Touch
                </p>
              </div>
              <span className="rounded-2xl bg-emerald-400 px-4 py-3 text-sm font-black text-slate-950">
                Abrir
              </span>
            </div>
          </Link>

          <Link
            href={buildCreditPlatformHref("iphone")}
            className="group overflow-hidden rounded-[28px] border border-slate-400 bg-slate-950 shadow-[0_24px_80px_rgba(15,23,42,0.16)] transition hover:-translate-y-1 hover:shadow-[0_28px_90px_rgba(15,23,42,0.24)]"
          >
            <NextImage
              src="/assets/creditos/iphone-choice.png"
              alt="Iphone"
              width={1536}
              height={1024}
              priority
              className="aspect-[3/2] w-full object-cover transition duration-300 group-hover:scale-[1.02]"
            />
            <div className="flex items-center justify-between gap-4 p-5 text-white">
              <div>
                <p className="text-[11px] font-black uppercase tracking-[0.2em] text-slate-300">
                  Nueva fabrica
                </p>
                <h2 className="mt-2 text-3xl font-black">IPHONE</h2>
                <p className="mt-1 text-sm text-slate-300">
                  Aprobacion especializada de enrolamiento
                </p>
              </div>
              <span className="rounded-2xl bg-white px-4 py-3 text-sm font-black text-slate-950">
                Abrir
              </span>
            </div>
          </Link>
        </section>
      </main>
    );
  }

  return (
    <div
      className={
        paymentsView
          ? "fp-payments-workspace fp-register-payment min-h-screen"
          : [
              "fp-shell text-slate-950",
              simulatorMode ? "fp-simulator-app" : "",
              embeddedClientLookup ? "fp-client-lookup-embedded" : "min-h-screen px-4 py-6",
              clientLookupMode ? "fp-client-lookup" : "fp-seller-app",
              createClientMode || simulatorMode ? "fp-credit-factory" : "",
              showDataCreditoGate ? clientValidationStyles.shell : "",
              deliveryWorkspace ? stepFourStyles.shell : "",
              equipmentSignatureWorkspace || simulatorMode ? equipmentSignatureStyles.shell : "",
              simulatorMode ? equipmentSignatureStyles.simulatorShell : "",
              equipmentSignatureWorkspace && wizardStep === 4 && !aucoSignatureWorkspace ? equipmentSignatureStyles.signatureShell : "",
              aucoSignatureWorkspace ? aucoSignatureStyles.shell : "",
            ].join(" ")
      }
    >
      {sellerRecoveryContext ? <SellerSessionRecoveryDialog open context={sellerRecoveryContext}
        onRecovered={() => finishSellerSessionRecovery(true)} onCancel={() => finishSellerSessionRecovery(false)} /> : null}
      {completedCredit ? (
        <div
          className="fixed inset-0 z-[140] grid place-items-center overflow-y-auto bg-[#0d1112]/70 px-4 py-6 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="credit-close-title"
        >
          <section className="w-full max-w-[560px] rounded-lg border border-[#d8ddd9] bg-[#fffefa] p-6 shadow-2xl sm:p-8">
            <div className="flex flex-col items-center text-center">
              <span className="grid h-16 w-16 place-items-center rounded-full bg-[#eef8dc] text-[#5d8b14]">
                <BadgeCheck aria-hidden="true" size={36} strokeWidth={1.8} />
              </span>
              <p className="mt-5 text-xs font-black uppercase tracking-[0.16em] text-[#5d8b14]">
                Cierre confirmado
              </p>
              <h2
                id="credit-close-title"
                className="mt-2 text-2xl font-black text-[#111514] sm:text-3xl"
              >
                Credito cerrado correctamente
              </h2>
              <p className="mt-3 max-w-[440px] text-sm leading-6 text-[#59615e]">
                La solicitud quedo cerrada y el credito fue guardado. Ya no volvera
                a aparecer como una venta pendiente.
              </p>
            </div>

            <dl className="mt-7 divide-y divide-[#e2e5e1] border-y border-[#e2e5e1]">
              <div className="grid gap-1 py-4 sm:grid-cols-[140px_1fr] sm:items-center">
                <dt className="text-xs font-bold uppercase text-[#737b77]">Número de crédito</dt>
                <dd className="break-all font-black text-[#111514]">
                  {creditDisplayNumber(completedCredit.item)}
                </dd>
              </div>
              <div className="grid gap-1 py-4 sm:grid-cols-[140px_1fr] sm:items-center">
                <dt className="text-xs font-bold uppercase text-[#737b77]">Cliente</dt>
                <dd className="font-bold text-[#111514]">
                  {completedCredit.item.clienteNombre}
                </dd>
              </div>
              <div className="grid gap-1 py-4 sm:grid-cols-[140px_1fr] sm:items-center">
                <dt className="text-xs font-bold uppercase text-[#737b77]">Equipo</dt>
                <dd className="font-bold text-[#111514]">
                  {completedCredit.item.referenciaEquipo ||
                    [
                      completedCredit.item.equipoMarca,
                      completedCredit.item.equipoModelo,
                    ]
                      .filter(Boolean)
                      .join(" ") ||
                    "Equipo registrado"}
                </dd>
              </div>
              {completedCredit.solicitudId ? (
                <div className="grid gap-1 py-4 sm:grid-cols-[140px_1fr] sm:items-center">
                  <dt className="text-xs font-bold uppercase text-[#737b77]">
                    Solicitud
                  </dt>
                  <dd className="font-bold text-[#111514]">
                    #{completedCredit.solicitudId} cerrada
                  </dd>
                </div>
              ) : null}
            </dl>

            {completedCredit.recovered ? (
              <p className="mt-4 rounded-md border border-[#dce8c8] bg-[#f7fbe9] px-4 py-3 text-sm text-[#445625]">
                La conexion se interrumpio, pero confirmamos que el credito si quedo
                creado y la solicitud cerrada.
              </p>
            ) : null}

            <div className="mt-7 grid gap-3 sm:grid-cols-2">
              <a
                href={`/api/creditos/${encodeURIComponent(
                  String(completedCredit.item.folio || completedCredit.item.id)
                )}/plan-pagos`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md border border-[#cfd5d1] bg-white px-4 text-sm font-black text-[#111514] transition hover:border-[#9ca59f] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#7da819]"
              >
                <FileText aria-hidden="true" size={18} />
                Plan de pagos
              </a>
              <Link
                href="/dashboard"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#111514] px-4 text-sm font-black text-white transition hover:bg-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9bd321]"
              >
                Volver al panel
                <ArrowRight aria-hidden="true" size={18} />
              </Link>
            </div>
          </section>
        </div>
      ) : null}
      {paymentsView ? <FinserNavigation variant="requests" admin={canAdmin} adminCentral={canSeeInternalPricing} isSupervisor={!canAdmin} nombreUsuario={initialSession.nombre} rolUsuario={initialSession.rolNombre}/> : null}
      <div
        className={
          paymentsView
            ? "fp-payments-content mx-auto w-full min-w-0 max-w-[1400px] px-4 py-5 sm:px-6 lg:px-7 xl:px-8"
            : clientLookupMode
              ? embeddedClientLookup
                ? "w-full"
                : "mx-auto max-w-[1180px]"
              : createClientMode || simulatorMode
                ? "fp-credit-factory-frame mx-auto"
                : "mx-auto max-w-7xl"
        }
      >
        {paymentsView ? (
          <header className="fp-payment-page-heading">
            <h1>Registrar pago</h1>
            <p>Selecciona las cuotas y confirma el valor recibido.</p>
          </header>
        ) : embeddedClientLookup ? null : (
          <section
            className={
              clientLookupMode
                ? "fp-client-lookup-hero"
                : simulatorMode || (createClientMode && (showDataCreditoGate || compactSaleWorkspace))
                  ? ["fp-new-sale-header", aucoSignatureWorkspace ? aucoSignatureStyles.header : ""].join(" ")
                : [
                    "fp-seller-hero rounded-[24px] border border-[#d9e6ea] bg-white px-5 py-5 shadow-sm sm:px-6",
                    simulatorMode ? "fp-tool-hero fp-simulator-hero" : deliveryMode ? "fp-tool-hero" : "",
                    createClientMode ? "fp-new-sale-header" : "",
                  ].join(" ")
            }
          >
            {simulatorMode || (createClientMode && (showDataCreditoGate || compactSaleWorkspace)) ? (
              <ClientValidationHeader
                nombre={initialSeller?.nombre || initialSession.nombre}
                rol={initialSession.rolNombre}
                canViewPayments={canViewSavedCredits}
                title={simulatorMode ? "Simulador de crédito" : "Nueva venta"}
              />
            ) : createClientMode ? (
              <div className="fp-new-sale-header-inner">
                <Link
                  href="/dashboard"
                  className="fp-new-sale-wordmark"
                  aria-label="FINSER PAY, ir al panel"
                >
                  <span>FINSER</span> <span>PAY</span>
                </Link>

                <h1 className="fp-new-sale-title">Nueva venta</h1>

                <div className="fp-new-sale-controls">
                  <span className="fp-new-sale-profile" aria-label={`Perfil: ${initialSeller?.nombre || initialSession.nombre}, ${initialSession.rolNombre}`}>
                    <span aria-hidden="true">
                      {String(initialSeller?.nombre || initialSession.nombre || "FP")
                        .trim()
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((part) => part.charAt(0).toUpperCase())
                        .join("")}
                    </span>
                    <span>
                      <strong>{initialSeller?.nombre || initialSession.nombre}</strong>
                      <small>{initialSession.rolNombre}</small>
                    </span>
                    <ChevronDown aria-hidden="true" />
                  </span>

                  <details className="fp-new-sale-menu">
                    <summary aria-label="Abrir menú de Nueva venta">
                      <Menu aria-hidden="true" />
                    </summary>
                    <nav aria-label="Menú de Nueva venta">
                      <Link href="/dashboard">Dashboard</Link>
                      {canViewSavedCredits ? (
                        <Link href="/dashboard/abonos">Abonos</Link>
                      ) : null}
                    </nav>
                  </details>
                </div>
              </div>
            ) : simulatorMode || deliveryMode ? (
              <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
                  <FinserBrand compact dark={simulatorMode} showTagline={false} />
                  <div className="hidden h-10 w-px bg-[#e8decb] sm:block" />
                  <div>
                    <div className="inline-flex rounded-full border border-[#e6d6bd] bg-[#faf7ef] px-3 py-1 text-[10px] font-semibold uppercase tracking-[0.22em] text-[#7a5c20]">
                      {deliveryMode ? "Entrega" : "Simulador"}
                    </div>
                    <h1 className="mt-2 text-2xl font-black tracking-tight text-slate-950 sm:text-3xl">
                      {deliveryMode ? "Validar entrega" : "Simulador de cuotas"}
                    </h1>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 md:justify-end">
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                    {initialSession.sedeNombre}
                  </span>
                  {simulatorMode ? (
                    <>
                      <span className="rounded-full border border-[#c9df91] bg-[#f4f9e8] px-3 py-2 text-[11px] font-black uppercase tracking-[0.18em] text-[#527405]">
                        {iphoneFactory ? "iPhone" : "Android"}
                      </span>
                      <Link
                        href="/dashboard/creditos?mode=simulator"
                        className="inline-flex justify-center rounded-[16px] border border-[#c9df91] bg-white px-4 py-2.5 text-sm font-semibold text-[#527405] transition hover:bg-[#f4f9e8]"
                      >
                        Cambiar plataforma
                      </Link>
                    </>
                  ) : null}
                  <Link
                    href="/dashboard"
                    className="inline-flex justify-center rounded-[16px] border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                  >
                    Volver
                  </Link>
                </div>
              </div>
            ) : clientLookupMode ? (
              <div className="space-y-8">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <FinserBrand compact showTagline={false} />

                  <div className="flex flex-col gap-2 sm:items-end">
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href="/dashboard"
                        className="inline-flex justify-center rounded-full border border-slate-300 bg-white/86 px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
                      >
                        Dashboard
                      </Link>
                      <Link
                        href="/dashboard/abonos"
                        className="inline-flex justify-center rounded-full border border-[#d7c79d] bg-white/86 px-4 py-2 text-sm font-semibold text-[#6f551f] transition hover:border-slate-950 hover:bg-white hover:text-slate-950"
                      >
                        Ir a abonos
                      </Link>
                    </div>
                    <p className="text-xs font-semibold text-slate-500 sm:text-right">
                      {initialSession.sedeNombre} | {initialSession.rolNombre} | {accessProfileLabel}
                      {initialSeller ? ` | ${initialSeller.nombre}` : ""}
                    </p>
                  </div>
                </div>

                <div className="max-w-3xl">
                  <p className="text-sm font-black uppercase tracking-[0.18em] text-[#8a6a24]">
                    Clientes y expedientes
                  </p>
                  <h1 className="mt-3 max-w-2xl text-4xl font-black leading-[1.02] tracking-normal text-slate-950 sm:text-5xl">
                    Buscar cliente
                  </h1>
                  <p className="mt-4 max-w-2xl text-base leading-7 text-slate-600">
                    Ubica al cliente, confirma el credito activo y abre su expediente sin entrar al flujo de venta.
                  </p>
                </div>
              </div>
            ) : (
              <div
                className={
                  lookupMode
                    ? "flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between"
                    : "flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between"
                }
              >
                <div className={lookupMode || createClientMode ? "max-w-2xl" : "max-w-3xl"}>
                  <FinserBrand
                    compact={lookupMode || createClientMode}
                    dark={createClientMode}
                    showTagline={!lookupMode && !createClientMode}
                  />
                  {!lookupMode ? (
                    <div className="fp-factory-context mt-4 inline-flex rounded-full border border-[#c7dbe0] bg-[#f7fbfa] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#145a5a]">
                      {createClientMode
                        ? `Fabrica ${iphoneFactory ? "iPhone" : "Android"}`
                        : heroEyebrow}
                    </div>
                  ) : null}
                  <h1
                    className={
                      lookupMode
                        ? "mt-3 text-2xl font-black tracking-tight text-slate-950 sm:text-3xl"
                        : createClientMode
                          ? "mt-3 text-2xl font-black tracking-tight text-slate-950 sm:text-3xl"
                          : "mt-3 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl"
                    }
                  >
                    {heroTitle}
                  </h1>
                  <p
                    className={
                      lookupMode || createClientMode
                        ? "mt-1 max-w-xl text-xs font-semibold leading-5 text-slate-500"
                        : "mt-2 max-w-2xl text-sm leading-6 text-slate-600"
                    }
                  >
                    {heroDescription}
                  </p>
                </div>

                <div className="fp-factory-hero-actions flex flex-col gap-3 lg:items-end">
                  <div className="flex flex-wrap gap-2">
                    <Link
                      href="/dashboard"
                      className={lookupMode ? "inline-flex justify-center rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50" : "inline-flex min-w-[160px] justify-center rounded-[16px] border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"}
                    >
                      {lookupMode || createClientMode ? "Dashboard" : "Volver al dashboard"}
                    </Link>
                    {canViewSavedCredits && !lookupMode && !createClientMode ? (
                        <Link
                          href="/dashboard/integraciones"
                          className="inline-flex min-w-[160px] justify-center rounded-[16px] border border-[#c7dbe0] bg-[#f7fbfa] px-4 py-2.5 text-sm font-semibold text-[#145a5a] transition hover:bg-[#eef8f6]"
                        >
                          Ver integraciones
                        </Link>
                    ) : null}
                    {canViewSavedCredits && (
                        <Link
                          href={
                            paymentsView
                              ? "/dashboard/creditos"
                              : lookupMode
                                ? "/dashboard/abonos"
                                : "/dashboard/abonos"
                          }
                          className={lookupMode ? "inline-flex justify-center rounded-[14px] border border-[#c7dbe0] bg-[#f7fbfa] px-4 py-2 text-sm font-semibold text-[#145a5a] transition hover:bg-[#eef8f6]" : "inline-flex min-w-[160px] justify-center rounded-[16px] border border-[#c7dbe0] bg-[#f7fbfa] px-4 py-2.5 text-sm font-semibold text-[#145a5a] transition hover:bg-[#eef8f6]"}
                        >
                          {paymentsView ? "Crear cliente" : createClientMode ? "Abonos" : "Ir a abonos"}
                        </Link>
                    )}
                  </div>

                  {lookupMode ? (
                    <p className="max-w-xl text-xs font-semibold text-slate-500 lg:text-right">
                      {initialSession.sedeNombre} | {initialSession.rolNombre} | {accessProfileLabel}
                      {initialSeller ? ` | ${initialSeller.nombre}` : ""}
                    </p>
                  ) : createClientMode ? null : (
                  <div className="flex flex-wrap gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1">
                      {initialSession.sedeNombre}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1">
                      {initialSession.rolNombre}
                    </span>
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1">
                      {accessProfileLabel}
                    </span>
                    {initialSeller ? (
                      <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1">
                        {initialSeller.nombre}
                      </span>
                    ) : null}
                  </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {simulatorMode ? (
          <nav className={equipmentSignatureStyles.simulatorActions} aria-label="Navegación del simulador">
            <Link href="/dashboard"><ArrowLeft aria-hidden="true" />Volver</Link>
            <Link href="/dashboard/creditos?mode=simulator">Cambiar plataforma<ChevronDown aria-hidden="true" /></Link>
          </nav>
        ) : null}

        {notice && !(createClientMode && notice.text === "Identidad aprobada. Datos copiados.")
          && !(aucoSignatureWorkspace && notice.text === "Solicitud de AUCO recuperada.") && (
          <div
            ref={noticeRef}
            tabIndex={-1}
            role="status"
            aria-live="polite"
            className={[
              "mt-6 rounded-[24px] border px-5 py-4 text-sm font-medium shadow-sm",
              noticeClasses(notice.tone),
            ].join(" ")}
          >
            {notice.text}
          </div>
        )}

        {showCompactSearchSection && (
        <section
          className={
            paymentsView
              ? "mt-5 overflow-hidden rounded-lg border border-[#d9e1e7] bg-white p-4 shadow-[0_5px_18px_rgba(16,24,40,0.04)] sm:p-5"
              : deliveryMode
                ? "fp-surface mt-6 rounded-[28px] p-5"
              : clientLookupMode
                ? embeddedClientLookup
                  ? "fp-client-lookup-search fp-client-lookup-search-embedded"
                  : "fp-client-lookup-search"
                : "fp-surface mt-6 rounded-[28px] p-6"
          }
        >
          {clientLookupMode ? <h1 className="fp-client-page-title">Expediente del cliente</h1> : null}
          {!clientLookupMode ? (
            <div
              className={[
                "inline-flex rounded-lg border px-3 py-1 text-[11px] font-semibold uppercase",
                paymentsView ? "border-[#c9df91] bg-[#f2f9df] text-[#5c7a13]" : "fp-kicker",
              ].join(" ")}
            >
              {deliveryMode
                ? "Validar entrega"
                  : "Buscar cliente"}
            </div>
          ) : null}
          <h2
            className={[
              "font-black text-slate-950",
              paymentsView
                ? "mt-3 text-2xl"
                : clientLookupMode
                  ? "text-sm uppercase tracking-[0.16em] text-[#8a6a24]"
                    : "mt-4 text-3xl",
            ].join(" ")}
          >
            {paymentsView
              ? "Buscar credito"
              : deliveryMode
                ? "Busca el credito"
                : clientLookupMode
                  ? "Buscar expediente"
                : "Encuentra al cliente y su credito"}
          </h2>
          <p
            className={[
              "max-w-3xl text-sm leading-6 text-slate-600",
              paymentsView || clientLookupMode ? "mt-1" : "mt-3",
            ].join(" ")}
          >
            {paymentsView
              ? "Cédula, teléfono, número de crédito o IMEI."
              : deliveryMode
                ? "Ingresa cedula o IMEI para saber si el equipo se puede entregar."
                : searchDescription}
          </p>

          <div
            className={
              deliveryMode
                ? "mt-5 flex flex-col gap-3 lg:flex-row"
                : clientLookupMode
                  ? "fp-client-lookup-command mt-4 flex flex-col gap-2 lg:flex-row"
                  : "mt-6 flex flex-col gap-3 lg:flex-row"
            }
          >
            <div className="relative min-w-0 flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-400"
                strokeWidth={1.8}
              />
              <input
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    void searchCredits();
                  }
                }}
                aria-label="Buscar cliente o expediente"
                placeholder={
                  deliveryMode
                    ? "Cedula o IMEI"
                    : paymentsView
                      ? "Cédula, teléfono, número de crédito o IMEI"
                      : "Cédula, nombre, crédito Sadmin o IMEI"
                }
                className={[
                  "w-full border bg-white py-3 pl-11 pr-4 text-base text-slate-900 outline-none transition focus:border-[#7ca613] focus:ring-4 focus:ring-[#b7e63d]/20",
                  paymentsView
                    ? "h-12 rounded-lg border-[#d0d5dd]"
                    : clientLookupMode
                      ? "rounded-md border-transparent bg-transparent focus:border-transparent focus:ring-0"
                      : "rounded-[18px] border-emerald-950/14",
                ].join(" ")}
              />
            </div>

            <button
              type="button"
              onClick={() => void searchCredits()}
              disabled={loadingList}
              className={
                clientLookupMode || paymentsView
                  ? "inline-flex h-12 items-center justify-center gap-2 rounded-lg bg-[#151a21] px-6 text-sm font-bold text-white transition hover:bg-[#272e38] disabled:opacity-70"
                  : "fp-action rounded-[18px] px-5 py-3 text-sm font-semibold text-white transition hover:scale-[1.01] disabled:opacity-70"
              }
            >
              {clientLookupMode || paymentsView ? <Search className="h-4 w-4" strokeWidth={2} /> : null}
              {loadingList
                ? "Buscando..."
                : deliveryMode
                  ? "Consultar"
                  : paymentsView || clientLookupMode
                    ? "Buscar"
                    : "Buscar cliente"}
            </button>

            <button
              type="button"
              onClick={() => void clearSearch()}
              disabled={loadingList && !activeSearch}
              className={
                clientLookupMode || paymentsView
                  ? "inline-flex h-12 items-center justify-center gap-2 rounded-lg border border-[#d0d5dd] bg-white px-5 text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb] disabled:opacity-70"
                  : "rounded-[18px] border border-emerald-950/14 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-emerald-50 disabled:opacity-70"
              }
            >
              {clientLookupMode ? <RotateCcw className="h-4 w-4" strokeWidth={1.9} /> : null}
              {paymentsView ? "Nueva busqueda" : "Limpiar"}
            </button>
          </div>

          {clientLookupMode && !activeSearch && !selectedCredit ? (
            <div className="mt-5 flex min-h-44 flex-col items-center justify-center border-t border-slate-200 px-4 pt-5 text-center">
              <span className="grid h-11 w-11 place-items-center rounded-lg bg-[#f2f9df] text-[#5c7a13]">
                <UserSearch className="h-5 w-5" strokeWidth={1.8} />
              </span>
              <p className="mt-3 text-sm font-bold text-slate-700">Sin consulta activa</p>
              <p className="mt-1 text-sm text-slate-500">Ingresa un dato para ver las coincidencias.</p>
            </div>
          ) : null}

          {clientLookupMode && activeSearch && !selectedCredit ? (
            <div className="mt-5 overflow-hidden border-t border-slate-200 pt-5">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-slate-900">Resultados</p>
                  <p className="mt-0.5 text-xs text-slate-500">Coincidencias para &quot;{activeSearch}&quot;</p>
                </div>
                {!loadingList ? (
                  <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-bold text-slate-600">
                    {credits.length} {credits.length === 1 ? "registro" : "registros"}
                  </span>
                ) : null}
              </div>

              {loadingList ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                  Buscando coincidencias...
                </div>
              ) : !credits.length ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
                  No encontramos clientes o creditos con ese criterio.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <div className="hidden min-w-[920px] grid-cols-[1.35fr_1fr_1.2fr_0.75fr_0.8fr_40px] gap-4 bg-[#101820] px-4 py-3 text-[11px] font-bold uppercase text-white md:grid">
                    <span>Cliente</span>
                    <span>Credito</span>
                    <span>Equipo</span>
                    <span>Sede</span>
                    <span>Saldo</span>
                    <span aria-hidden="true" />
                  </div>
                  <div className="min-w-0 divide-y divide-slate-200 md:min-w-[920px]">
                    {credits.map((credit) => (
                      <button
                        key={`lookup-inline-${credit.id}`}
                        type="button"
                        onClick={() => openLookupCredit(credit.id)}
                        className="grid w-full gap-3 bg-white px-4 py-4 text-left transition hover:bg-[#f1f8f7] md:grid-cols-[1.35fr_1fr_1.2fr_0.75fr_0.8fr_40px] md:items-center md:gap-4"
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-bold text-slate-950">
                            {credit.clienteNombre}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-slate-500">
                            {credit.clienteDocumento || credit.clienteTelefono || "Sin dato principal"}
                          </span>
                        </span>
                        <span className="min-w-0 text-sm font-semibold text-slate-700">
                          <span className="block truncate">{creditDisplayNumber(credit)}</span>
                          <span className="mt-0.5 block text-xs font-normal text-slate-500">{credit.estado}</span>
                        </span>
                        <span className="min-w-0 text-sm text-slate-600">
                          <span className="block truncate">{credit.referenciaEquipo || "Sin referencia"}</span>
                          <span className="mt-0.5 block truncate text-xs text-slate-500">{credit.imei || "Sin IMEI"}</span>
                        </span>
                        <span className="text-sm font-semibold text-slate-600">{credit.sede.nombre}</span>
                        <span className="text-sm font-bold text-slate-950">{currency(credit.saldoPendiente)}</span>
                        <span className="hidden h-8 w-8 place-items-center rounded-md border border-slate-200 bg-white text-[#5c7a13] md:grid">
                          <ArrowRight className="h-4 w-4" strokeWidth={2} />
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {paymentsView ? (
            <div className="mt-5 border-t border-[#e4e7ec] pt-4">
              {activeSearch && credits.length > 1 ? (
                <div className="grid gap-2 md:grid-cols-[1fr_auto] md:items-center">
                  <label className="text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                    Selecciona el credito
                    <select
                      value={selectedId || ""}
                      onChange={(event) => {
                        const nextId = Number(event.target.value || 0);
                        setSelectedId(Number.isInteger(nextId) && nextId > 0 ? nextId : null);
                        setShowPaymentResults(!(Number.isInteger(nextId) && nextId > 0));
                        setPaymentsTab("pay");
                      }}
                      className="mt-2 block h-12 w-full rounded-lg border border-[#d0d5dd] bg-white px-4 text-sm font-semibold normal-case text-slate-900 outline-none transition focus:border-[#7ca613] focus:ring-4 focus:ring-[#b7e63d]/20"
                    >
                      <option value="">Elige el credito a recaudar</option>
                      {credits.map((credit) => (
                        <option key={credit.id} value={credit.id}>
                          {creditDisplayNumber(credit)} - {credit.clienteNombre} - {credit.clienteDocumento || credit.clienteTelefono || "Sin documento"} - {credit.referenciaEquipo || credit.imei} - saldo {currency(credit.saldoPendiente)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="rounded-lg border border-[#c9df91] bg-[#f2f9df] px-3 py-1 text-xs font-bold text-[#4f6f0c]">
                    {credits.length} resultados
                  </span>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-3">
                  {[
                    ["1", activeSearch && loadingList ? "Buscando" : "Buscar"],
                    ["2", activeSearch && credits.length === 1 ? "Credito listo" : "Confirmar"],
                    ["3", selectedCredit ? "Recaudar" : "Cobrar"],
                  ].map(([number, label]) => (
                    <div
                      key={number}
                      className="flex items-center gap-3 rounded-lg border border-[#e4e7ec] bg-[#f9fafb] px-4 py-3"
                    >
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#151a21] text-xs font-black text-white">
                        {number}
                      </span>
                      <span className="text-sm font-black text-slate-800">
                        {activeSearch && !loadingList && !credits.length && number === "2"
                          ? "Sin resultado"
                          : label}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : deliveryMode || clientLookupMode ? null : (
            <div className="mt-4 flex flex-wrap gap-2">
              <span className="rounded-full border border-[#c7dbe0] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                Alcance: {accessScopeLabel}
              </span>
              <span className="rounded-full border border-[#c7dbe0] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                Resultados: {credits.length}
              </span>
              {activeSearch && (
                <span className="rounded-full border border-[#c7dbe0] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                  Filtro: {activeSearch}
                </span>
              )}
            </div>
          )}
        </section>
        )}

        <section
          className={
            paymentsView
              ? "hidden"
              : createClientMode
                ? "fp-seller-workbench mt-6"
                : lookupMode
                  ? "mt-6"
                  : simulatorMode
                    ? "fp-seller-workbench fp-simulator-workbench mt-6"
                  : "fp-seller-workbench mt-6 grid gap-6 xl:grid-cols-[1.1fr_0.9fr]"
          }
        >
          <div
              className={[
                "fp-surface fp-seller-panel rounded-[24px] p-4 sm:p-5",
              simulatorMode ? "fp-simulator-panel" : "",
              lookupMode ? "hidden" : "",
            ].join(" ")}
          >
            <div
              className={[
                "fp-flow-header fp-seller-flow-intro relative overflow-hidden rounded-[24px] border border-[#cfe5e2] bg-white/72 p-4 sm:p-5",
                createClientMode ? "fp-sale-summary hidden" : "",
                simulatorMode ? "hidden" : "",
              ].join(" ")}
            >
              {createClientMode ? (
                <div className="fp-sale-summary-inner">
                  <span className="fp-sale-summary-icon" aria-hidden="true">
                    <ShoppingCart className="h-5 w-5" strokeWidth={1.8} />
                  </span>
                  <div className="fp-sale-summary-copy">
                    <h2>Venta en curso</h2>
                    <p>{draftStatusLabel}</p>
                  </div>
                  <div className="fp-sale-summary-progress">
                    <div>
                      <strong>
                        Paso {activeFactoryStepNumber} de {visibleFactorySteps.length}
                      </strong>
                      <span>{factoryProgress}% completado</span>
                    </div>
                    <div className="fp-sale-progress-track" aria-hidden="true">
                      <span style={{ width: `${factoryProgress}%` }} />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#0f766e]">
                      {simulatorMode ? "Calculo rapido" : "Flujo de venta"}
                    </p>
                    <h2 className="mt-2 text-2xl font-black tracking-tight text-slate-950">
                      {simulatorMode ? "Equipo e inicial" : "Venta en curso"}
                    </h2>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      {simulatorMode ? "Elige modelo, inicial y plazo." : `Paso actual: ${activeFactoryStep.label}`}
                    </p>
                  </div>

                  <div
                    className={[
                      "fp-factory-progress min-w-[260px] rounded-[20px] border border-[#d8e6e5] bg-white/88 px-4 py-3",
                      simulatorMode ? "hidden" : "",
                    ].join(" ")}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-sm font-semibold text-slate-700">Avance general</p>
                      <p className="text-xl font-black tracking-tight text-slate-950">
                        {factoryProgress}%
                      </p>
                    </div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="fp-flow-progress h-full rounded-full"
                        style={{ width: `${factoryProgress}%` }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div
              className={
                simulatorMode
                  ? "mt-0"
                  : "fp-credit-factory-layout mt-4 grid gap-4 xl:grid-cols-[220px_1fr] xl:items-start"
              }
            >
              {!simulatorMode ? <nav
                aria-label="Pasos de la nueva venta"
                className={aucoSignatureWorkspace ? aucoSignatureStyles.stepper : [
                  "fp-step-rail fp-stepper-horizontal rounded-[22px] border border-[#d8e6e5] bg-white/88 p-2.5 shadow-[0_12px_28px_rgba(15,23,42,0.05)]",
                  createClientMode ? "fp-new-sale-stepper" : "",
                ].join(" ")}
              >
                {visibleFactorySteps.map((step, stepIndex) => {
                  const active = step.id === activeFactoryStep.id;
                  const futureStepLocked =
                    (signedContractEditLocked &&
                      step.id !== advisorSignedContractStep) ||
                    (!canAdminMoveFreelyInFactory &&
                      step.id > nextVisibleWizardStep(wizardStep));

                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => {
                        void advanceToStep(step.id);
                      }}
                      disabled={futureStepLocked || wizardStepTransitioning}
                      aria-current={active ? "step" : undefined}
                      aria-disabled={futureStepLocked || wizardStepTransitioning || undefined}
                      className={aucoSignatureWorkspace ? aucoSignatureStyles.step : [
                        "fp-seller-step-button group mb-2 flex w-full items-center gap-3 rounded-[22px] border px-3 py-3 text-left transition last:mb-0 disabled:cursor-not-allowed disabled:opacity-55",
                        active
                          ? "fp-step-active border-[#145a5a] bg-[#123f3e] text-white"
                          : step.ready
                            ? "fp-step-ready border-transparent bg-transparent text-slate-700"
                            : "border-transparent bg-transparent text-slate-700 hover:border-[#cde2df] hover:bg-[#f5fbfa]",
                      ].join(" ")}
                    >
                      {aucoSignatureWorkspace ? (
                        <span className={aucoSignatureStyles.stepLabel}>
                          {step.label}
                          {!active && step.ready ? <>
                            <Check size={16} strokeWidth={2.6} aria-hidden="true" />
                            <span className="sr-only"> Completado</span>
                          </> : null}
                        </span>
                      ) : <>
                      <span
                        className={[
                          "grid h-10 w-10 shrink-0 place-items-center rounded-2xl border text-sm font-black transition",
                          active
                            ? "border-white/25 bg-white/12 text-white"
                            : step.ready
                              ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                              : "border-slate-200 bg-white text-slate-500 group-hover:border-[#8fd8cf]",
                        ].join(" ")}
                      >
                        {step.ready ? (
                          <Check className="h-4 w-4" strokeWidth={2.7} />
                        ) : (
                          stepIndex + 1
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-black tracking-tight">
                          {step.label}
                        </span>
                        <span
                          className={[
                            "mt-0.5 block text-xs",
                            active ? "text-white/72" : "text-slate-500",
                          ].join(" ")}
                        >
                          {step.detail}
                        </span>
                      </span>
                      </>}
                    </button>
                  );
                })}
              </nav> : null}

              <div>
                <div
                  className={[
                    "fp-active-step-summary mb-4 rounded-[22px] border border-[#d8e6e5] bg-white px-4 py-4 shadow-[0_10px_22px_rgba(15,23,42,0.04)]",
                    createClientMode || simulatorMode ? "hidden" : "",
                  ].join(" ")}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#0f766e]">
                        Paso {activeFactoryStepNumber} en curso
                      </p>
                      <p className="mt-1 text-xl font-black tracking-tight text-slate-950">
                        {activeFactoryStep.label}
                      </p>
                      <p className="mt-1 text-sm leading-6 text-slate-600">
                        {activeFactoryStep.action}
                      </p>
                    </div>
                    <span
                      className={[
                        "inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em]",
                        activeFactoryStep.ready
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-amber-200 bg-amber-50 text-amber-700",
                      ].join(" ")}
                    >
                      {activeFactoryStep.ready ? "Listo" : "En progreso"}
                    </span>
                  </div>
                  <div className="fp-active-step-meter mt-4 rounded-[20px] border border-[#e1efec] bg-[#f8fdfb] px-4 py-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-sm font-semibold text-slate-700">
                        Formulario: {activeCompletedCount}/{activeRequirements.length} listo
                      </p>
                      <p className="text-sm font-black text-[#145a5a]">
                        {activeCompletionPercent}%
                      </p>
                    </div>
                    <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="fp-form-meter h-full rounded-full transition-all duration-300"
                        style={{ width: `${activeCompletionPercent}%` }}
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {activeMissingRequirements.slice(0, 4).map((item) => (
                        <span
                          key={item.label}
                          className="rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-amber-700"
                        >
                          Falta {item.label}
                        </span>
                      ))}
                      {activeMissingRequirements.length > 4 && (
                        <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                          +{activeMissingRequirements.length - 4} pendientes
                        </span>
                      )}
                      {activeMissingRequirements.length === 0 && (
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-emerald-700">
                          Paso completo
                        </span>
                      )}
                    </div>
                  </div>
                </div>

            <div
              className={[
                createClientMode && wizardStep === 1 && !showDataCreditoGate ? customerDetailsStyles.stage : "fp-step-stage fp-form-redesign fp-seller-form-card rounded-[24px] border border-[#d6e4e1] bg-white p-5 shadow-[0_12px_28px_rgba(15,23,42,0.05)]",
                simulatorMode ? "fp-simulator-stage" : "",
                createClientMode && wizardStep === 1 && showDataCreditoGate ? "fp-identity-workspace" : "",
                createClientMode && wizardStep === 2 ? "fp-step2-stage" : "",
                showDataCreditoGate ? "fp-prequalification-stage" : "",
              ].join(" ")}
            >
              {showDataCreditoGate ? (
                <div className="mx-auto w-full max-w-none py-0">
                  {dataCreditoDraftLoadFailed ? (
                    <div
                      className="rounded-[var(--fp-radius-lg)] border border-red-200 bg-red-50 p-6 text-slate-900 shadow-[var(--fp-shadow-sm)]"
                      role="alert"
                      aria-live="assertive"
                    >
                      <div className="flex items-start gap-3">
                        <AlertCircle
                          className="mt-0.5 h-5 w-5 shrink-0 text-red-700"
                          strokeWidth={2}
                        />
                        <div>
                          <h2 className="text-lg font-black">
                            No se pudo cargar la solicitud
                          </h2>
                          <p className="mt-2 text-sm leading-6 text-slate-700">
                            {draftErrorMessage ||
                              "La información guardada no está disponible en este momento."}
                          </p>
                          <p className="mt-1 text-sm leading-6 text-slate-600">
                            Reintenta la carga de la solicitud. Esta acción no realiza una
                            nueva consulta a DataCrédito.
                          </p>
                          <button
                            type="button"
                            onClick={() =>
                              setDraftLoadRetryKey((current) => current + 1)
                            }
                            className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md bg-[#161a1b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-black"
                          >
                            <RefreshCw className="h-4 w-4" strokeWidth={2} />
                            Reintentar carga de solicitud
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : dataCreditoDraftLoading ? (
                    <div
                      className="rounded-[var(--fp-radius-lg)] border border-[var(--fp-border)] bg-[var(--fp-bg)] p-6"
                      role="status"
                      aria-live="polite"
                    >
                      <LoadingState label="Cargando la precalificación guardada..." />
                    </div>
                  ) : (
                    <DatacreditoPrequalificationGate
                      platform={dataCreditoPlatform}
                      initialAssessmentId={dataCreditoAssessmentId}
                      initialSolicitudId={draftId}
                      initialDocumentNumber={clienteDocumento}
                      initialFirstSurname={clientePrimerApellido}
                      initialErrorCode={dataCreditoResumeErrorCode}
                      onBypass={handleDataCreditoBypass}
                      onApproved={handleDataCreditoApproved}
                      onAssessmentInvalidated={
                        handleDataCreditoAssessmentInvalidated
                      }
                    />
                  )}
                </div>
              ) : (
                <>
              {(wizardStep === 1 || identityValidationModalOpen) && (
                <div className={wizardStep === 1 ? "fp-identity-stage" : "hidden"}>
                  {wizardStep !== 1 && veriffRestoreFailure ? (
                    <div
                      className="mb-5 rounded-[20px] border border-amber-200 bg-amber-50 px-4 py-4 text-slate-900"
                      role="alert"
                      aria-live="assertive"
                    >
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex items-start gap-3">
                          <AlertCircle
                            className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
                            strokeWidth={2}
                          />
                          <div>
                            <p className="text-sm font-black">
                              Validación facial pendiente de recuperar
                            </p>
                            <p className="mt-1 text-sm leading-6 text-slate-700">
                              No avanzaremos con información incompleta. Reintenta la
                              restauración del resultado guardado de Veriff.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void retryRestoredVeriffValidation()}
                          disabled={veriffRefreshing}
                          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md bg-[#161a1b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          <RefreshCw
                            className={`h-4 w-4 ${veriffRefreshing ? "animate-spin" : ""}`}
                            strokeWidth={2}
                          />
                          {veriffRefreshing
                            ? "Recuperando validación..."
                            : "Reintentar validación facial"}
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {dataCreditoApproval && wizardStep !== 1 ? (
                    <div
                      className="mb-5 flex flex-col gap-3 rounded-[22px] border border-[#c9df91] bg-[#f4f9e8] px-4 py-4 text-slate-900 sm:flex-row sm:items-center sm:justify-between"
                      role="status"
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-[#151a21] text-[#b7e63d]"
                          aria-hidden="true"
                        >
                          <BadgeCheck className="h-5 w-5" strokeWidth={2} />
                        </span>
                        <div>
                          <p className="text-sm font-black">
                            {dataCreditoInternalException ? "Autorización interna excepcional" : "Consulta DataCrédito aprobada"}
                          </p>
                          <p className="mt-1 text-sm leading-6 text-slate-600">
                            {dataCreditoInternalException ? "DataCrédito conserva su resultado original. La validación de identidad, la firma y la entrega son obligatorias." : "Completa y confirma la información del cliente."}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs font-black uppercase tracking-[0.12em]">
                        <span className="rounded-full border border-[#c9df91] bg-white px-3 py-2">
                          Inicial {formatPercent(dataCreditoApproval.offer.initialPaymentPercentage)}
                        </span>
                        <span className="rounded-full border border-[#c9df91] bg-white px-3 py-2">
                          Crédito máximo {currency(dataCreditoApproval.offer.maxFinancedAmount)}
                        </span>
                        <span className="rounded-full border border-[#c9df91] bg-white px-3 py-2">
                          Plazo máximo {dataCreditoApproval.offer.installmentCount} cuotas
                        </span>
                        {dataCreditoApproval.offer.maxInstallmentAmount ? (
                          <span className="rounded-full border border-[#c9df91] bg-white px-3 py-2">
                            Tope cuota {currency(dataCreditoApproval.offer.maxInstallmentAmount)}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                  {dataCreditoVeriffDocumentRejected ? (
                    <div
                      className="mb-5 flex items-start gap-3 rounded-[22px] border border-red-200 bg-red-50 px-4 py-4 text-red-900"
                      role="alert"
                    >
                      <span
                        className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-red-100 text-red-700"
                        aria-hidden="true"
                      >
                        <XCircle className="h-5 w-5" strokeWidth={2} />
                      </span>
                      <div>
                        <p className="text-sm font-black">Crédito rechazado</p>
                        <p className="mt-1 text-sm leading-6 text-red-800">
                          {dataCreditoVeriffDocumentRejectionMessage}
                        </p>
                      </div>
                    </div>
                  ) : null}
                  {wizardStep !== 1 && (veriffApproved ? (
                    <button
                      type="button"
                      className="fp-identity-approved-phone"
                      onClick={() =>
                        setIdentityClientDetailsOpen((current) => !current)
                      }
                      aria-expanded={identityClientDetailsOpen}
                      aria-controls="fp-identity-client-details"
                    >
                      <span className="fp-identity-approved-phone-icon" aria-hidden="true">
                        <Smartphone className="h-7 w-7" strokeWidth={1.7} />
                        <BadgeCheck className="h-5 w-5" strokeWidth={2.2} />
                      </span>
                      <span>
                        <strong>Telefono aprobado</strong>
                        <small>
                          Identidad verificada.{" "}
                          {identityClientDetailsOpen
                            ? "Ocultar datos del cliente"
                            : "Continuar con los datos del cliente"}
                        </small>
                      </span>
                      <ChevronRight
                        className={identityClientDetailsOpen ? "is-open" : ""}
                        strokeWidth={1.8}
                        aria-hidden="true"
                      />
                    </button>
                  ) : (
                    <section
                      className="fp-identity-entry"
                      aria-labelledby="fp-identity-entry-title"
                    >
                      <div className="fp-identity-entry-copy">
                        <p className="fp-identity-kicker">
                          Paso {activeFactoryStepNumber}
                        </p>
                        <h3 id="fp-identity-entry-title">
                          Validacion de identidad
                        </h3>
                        <p>
                          Genera un codigo QR para que el cliente valide su
                          identidad desde el celular.
                        </p>
                      </div>

                      {dataCreditoRequiresVeriff && !veriffConfigLoaded ? (
                        <div
                          className="fp-identity-entry-alert"
                          role="status"
                          aria-live="polite"
                        >
                          <LoaderCircle
                            className="h-5 w-5 animate-spin"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          Verificando disponibilidad...
                        </div>
                      ) : veriffUnavailableForDataCredito ? (
                        <div className="fp-identity-entry-alert is-error" role="alert">
                          <AlertCircle
                            className="h-5 w-5"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <span>
                            La validacion no esta disponible. Esto no corresponde
                            a un rechazo crediticio.
                          </span>
                          {veriffConfigLoadFailed ? (
                            <button
                              type="button"
                              onClick={() => void loadVeriffConfig()}
                            >
                              Reintentar
                            </button>
                          ) : null}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="fp-identity-open-modal"
                          onClick={() => setIdentityValidationModalOpen(true)}
                          disabled={!veriffConfig.configured}
                          aria-haspopup="dialog"
                          aria-busy={veriffSubmitting}
                        >
                          <span aria-hidden="true">
                            {veriffSubmitting ? (
                              <LoaderCircle
                                className="h-5 w-5 animate-spin"
                                strokeWidth={2}
                              />
                            ) : veriffTechnicalRetryRequired ? (
                              <AlertCircle className="h-5 w-5" strokeWidth={2} />
                            ) : dataCreditoVeriffDocumentRejected ||
                              veriffRetryPolicy.applicationRejected ||
                              veriffValidation?.status === "DECLINED" ? (
                              <XCircle className="h-5 w-5" strokeWidth={2} />
                            ) : (
                              <QrCode className="h-5 w-5" strokeWidth={2} />
                            )}
                          </span>
                          {veriffSubmitting
                            ? "Generando codigo QR"
                            : veriffTechnicalRetryRequired
                              ? "Repetir validación"
                            : dataCreditoVeriffDocumentRejected
                              ? "Ver rechazo del crédito"
                            : veriffRetryPolicy.applicationRejected
                              ? "Ver rechazo de la solicitud"
                              : veriffValidation?.status === "DECLINED"
                                ? "Ver resultado de la validacion"
                                : veriffValidation?.sessionUrl &&
                                    !veriffHasFinalDecision
                                  ? "Ver codigo QR"
                                  : veriffHasFinalDecision ||
                                      veriffConnectionError
                                    ? "Resolver validacion"
                                    : "Generar codigo QR"}
                          <ArrowRight
                            className="h-5 w-5"
                            strokeWidth={1.8}
                            aria-hidden="true"
                          />
                        </button>
                      )}
                    </section>
                  ))}

                  <IdentityValidationDialog
                    open={!createClientMode && identityValidationModalOpen}
                    onClose={() => setIdentityValidationModalOpen(false)}
                    dismissible={true}
                  >
                    {veriffApproved ? (
                      <div className="fp-identity-modal-content is-approved-transition">
                        <div className="fp-identity-modal-shield" aria-hidden="true">
                          <BadgeCheck className="h-10 w-10" strokeWidth={1.7} />
                        </div>
                        <p className="fp-identity-modal-kicker">
                          VALIDACIÓN DE IDENTIDAD
                        </p>
                        <h2 id="fp-identity-modal-title">Identidad aprobada</h2>
                        <p className="fp-identity-modal-lead">
                          El cliente completó correctamente la validación.
                        </p>
                        <div
                          className="fp-identity-modal-progress"
                          role="list"
                          aria-label="Validación de identidad completada"
                        >
                          {["QR generado", "Cliente valida", "Aprobación"].map(
                            (label) => (
                              <div
                                key={label}
                                className="is-complete"
                                role="listitem"
                              >
                                <span aria-hidden="true">
                                  <Check
                                    className="h-4 w-4"
                                    strokeWidth={2.4}
                                  />
                                </span>
                                <strong>{label}</strong>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    ) : veriffTechnicalRetryRequired ? (
                      <div className="fp-identity-modal-content is-result">
                        <p className="fp-identity-modal-kicker is-conflict">
                          {veriffIdentityEvidenceConflict
                            ? "Conflicto técnico"
                            : "Evidencia incompleta"}
                        </p>
                        <h2 id="fp-identity-modal-title">
                          Repite la validación de identidad
                        </h2>
                        <p className="fp-identity-modal-lead">
                          {veriffIdentityEvidenceConflict
                            ? VERIFF_IDENTITY_CONFLICT_MESSAGE
                            : VERIFF_IDENTITY_MISSING_MESSAGE}
                        </p>
                        <div
                          className="fp-identity-modal-illustration is-conflict"
                          aria-hidden="true"
                        >
                          <AlertCircle className="h-20 w-20" strokeWidth={1.35} />
                        </div>
                        <p className="fp-identity-modal-result-copy">
                          Este resultado no consume una nueva consulta a
                          DataCrédito. El cliente debe realizar otra captura
                          facial y documental.
                        </p>
                        <button
                          type="button"
                          className="fp-identity-modal-primary is-conflict"
                          disabled={!veriffCanGenerateNewQr}
                          onClick={() => {
                            veriffAutoSessionRef.current = true;
                            void validateIdentityWithVeriff();
                          }}
                        >
                          <RefreshCw
                            className="h-5 w-5"
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          Repetir validación
                        </button>
                      </div>
                    ) : dataCreditoVeriffDocumentRejected ? (
                      <div className="fp-identity-modal-content is-result">
                        <p className="fp-identity-modal-kicker is-rejected">
                          Cédula no verificada
                        </p>
                        <h2 id="fp-identity-modal-title">
                          Crédito rechazado
                        </h2>
                        <p className="fp-identity-modal-lead">
                          {dataCreditoVeriffDocumentRejectionMessage}
                        </p>
                        <div
                          className="fp-identity-modal-status-icon is-rejected"
                          aria-hidden="true"
                        >
                          <XCircle className="h-12 w-12" strokeWidth={1.7} />
                        </div>
                        <p className="fp-identity-modal-result-copy">
                          La consulta DataCrédito y la validación facial deben
                          corresponder al mismo cliente. Esta solicitud no puede
                          continuar.
                        </p>
                        <button
                          type="button"
                          className="fp-identity-modal-primary"
                          onClick={() => setIdentityValidationModalOpen(false)}
                        >
                          Cerrar
                        </button>
                      </div>
                    ) : veriffRetryPolicy.applicationRejected ? (
                      <div className="fp-identity-modal-content is-result">
                        <p className="fp-identity-modal-kicker is-rejected">
                          Validacion no completada
                        </p>
                        <h2 id="fp-identity-modal-title">
                          Solicitud rechazada
                        </h2>
                        <p className="fp-identity-modal-lead">
                          Veriff devolvió el resultado RECHAZADA para esta
                          validación.
                        </p>
                        <div
                          className="fp-identity-modal-status-icon is-rejected"
                          aria-hidden="true"
                        >
                          <XCircle className="h-12 w-12" strokeWidth={1.7} />
                        </div>
                        <p className="fp-identity-modal-result-copy">
                          La solicitud se cerro y no permite nuevos intentos de
                          validacion.
                        </p>
                        <button
                          type="button"
                          className="fp-identity-modal-primary"
                          onClick={() => setIdentityValidationModalOpen(false)}
                        >
                          Cerrar
                        </button>
                      </div>
                    ) : veriffValidation?.status === "DECLINED" ? (
                      <div className="fp-identity-modal-content is-result">
                        <p className="fp-identity-modal-kicker is-rejected">
                          Decisión de Veriff
                        </p>
                        <h2 id="fp-identity-modal-title">
                          No pudimos validar la identidad
                        </h2>
                        <p className="fp-identity-modal-lead">
                          Veriff devolvió el resultado RECHAZADA para esta validación.
                        </p>
                        <div
                          className="fp-identity-modal-status-icon is-rejected"
                          aria-hidden="true"
                        >
                          <XCircle className="h-12 w-12" strokeWidth={1.7} />
                        </div>
                        <p className="fp-identity-modal-result-copy">
                          Verifique los datos del cliente. Puede usar el intento
                          restante permitido por la política vigente.
                        </p>
                        <button
                          type="button"
                          className="fp-identity-modal-primary"
                          disabled={!veriffCanRegenerateQr}
                          onClick={requestVeriffQrRegeneration}
                        >
                          <RefreshCw
                            className="h-5 w-5"
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          Reintentar validación
                        </button>
                      </div>
                    ) : veriffPreparationError ? (
                      <VeriffDraftPreparationFailure message={veriffPreparationError}
                        onRetry={() => void validateIdentityWithVeriff()}
                        onBack={() => { setIdentityValidationModalOpen(false); void advanceToStep(1); }} />
                    ) : veriffVisualState === "expired" ||
                      veriffVisualState === "error" ? (
                      <div className="fp-identity-modal-content is-result">
                        <p className="fp-identity-modal-kicker is-rejected">
                          {veriffVisualState === "expired"
                            ? "Codigo vencido"
                            : "Conexion interrumpida"}
                        </p>
                        <h2 id="fp-identity-modal-title">
                          {veriffVisualState === "expired"
                            ? "Genera un nuevo codigo QR"
                            : "No pudimos consultar la validacion"}
                        </h2>
                        <div
                          className="fp-identity-modal-illustration is-neutral"
                          aria-hidden="true"
                        >
                          {veriffVisualState === "expired" ? (
                            <Clock3 className="h-20 w-20" strokeWidth={1.35} />
                          ) : (
                            <AlertCircle className="h-20 w-20" strokeWidth={1.35} />
                          )}
                        </div>
                        <p className="fp-identity-modal-result-copy">
                          Este evento no consume un intento de validacion.
                        </p>
                        <button
                          type="button"
                          className="fp-identity-modal-primary"
                          disabled={
                            !veriffCanRegenerateQr && !veriffCanGenerateNewQr
                          }
                          onClick={() => {
                            if (veriffCanRegenerateQr) {
                              requestVeriffQrRegeneration();
                              return;
                            }
                            if (veriffCanGenerateNewQr) {
                              veriffAutoSessionRef.current = true;
                              void validateIdentityWithVeriff();
                            }
                          }}
                        >
                          <RefreshCw
                            className="h-5 w-5"
                            strokeWidth={1.9}
                            aria-hidden="true"
                          />
                          Regenerar QR
                        </button>
                      </div>
                    ) : (
                      <div className="fp-identity-modal-content is-validation">
                        <div className="fp-identity-modal-shield" aria-hidden="true">
                          <ShieldCheck className="h-10 w-10" strokeWidth={1.5} />
                        </div>
                        <p className="fp-identity-modal-kicker">
                          VALIDACIÓN DE IDENTIDAD
                        </p>
                        <h2 id="fp-identity-modal-title">
                          Valida la identidad del cliente
                        </h2>
                        <p className="fp-identity-modal-lead">
                          Genera el código QR y solicita al cliente escanearlo desde
                          su celular.
                        </p>

                        {veriffSubmitting || veriffQrDataUrl ? (
                          <div
                            className="fp-identity-modal-qr"
                            aria-live="polite"
                            aria-busy={veriffSubmitting || veriffRefreshing}
                          >
                            {veriffQrDataUrl ? (
                              <img
                                src={veriffQrDataUrl}
                                alt="QR para validar la identidad del cliente"
                              />
                            ) : (
                              <span>
                                <LoaderCircle
                                  className="h-10 w-10 animate-spin"
                                  strokeWidth={1.6}
                                />
                                Generando QR…
                              </span>
                            )}
                          </div>
                        ) : null}

                        {veriffValidation?.sessionUrl ? (
                          <p className="fp-identity-modal-waiting">
                            <span aria-hidden="true" />
                            Esperando validación
                          </p>
                        ) : null}

                        {veriffInlineMessage ? (
                          <p className="fp-identity-modal-error" role="alert">
                            <AlertCircle
                              className="h-4 w-4"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                            {veriffInlineMessage}
                          </p>
                        ) : null}

                        <p className="fp-identity-modal-helper">
                          La firma del contrato se habilitará cuando la identidad
                          sea aprobada.
                        </p>

                        <button
                          type="button"
                          className="fp-identity-modal-primary"
                          disabled={!veriffCanGenerateNewQr || veriffQrGenerated}
                          aria-busy={veriffSubmitting}
                          onClick={() => {
                            veriffAutoSessionRef.current = true;
                            void validateIdentityWithVeriff();
                          }}
                        >
                          {veriffSubmitting ? (
                            <LoaderCircle
                              className="h-5 w-5 animate-spin"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                          ) : (
                            <QrCode
                              className="h-5 w-5"
                              strokeWidth={1.9}
                              aria-hidden="true"
                            />
                          )}
                          {veriffSubmitting
                            ? "Generando QR…"
                            : "GENERAR CÓDIGO QR"}
                        </button>

                        <div
                          className="fp-identity-modal-progress"
                          role="list"
                          aria-label="Progreso de la validación de identidad"
                        >
                          {[
                            {
                              label: "QR generado",
                              complete: veriffQrGenerated,
                              active: !veriffQrGenerated,
                            },
                            {
                              label: "Cliente valida",
                              complete: veriffClientValidated,
                              active:
                                veriffQrGenerated && !veriffClientValidated,
                            },
                            {
                              label: "Aprobación",
                              complete: veriffApproved,
                              active:
                                veriffClientValidated && !veriffApproved,
                            },
                          ].map((stage, index) => (
                            <div
                              key={stage.label}
                              className={
                                stage.complete
                                  ? "is-complete"
                                  : stage.active
                                    ? "is-active"
                                    : "is-pending"
                              }
                              role="listitem"
                              aria-current={stage.active ? "step" : undefined}
                            >
                              <span aria-hidden="true">
                                {stage.complete ? (
                                  <Check
                                    className="h-4 w-4"
                                    strokeWidth={2.4}
                                  />
                                ) : (
                                  index + 1
                                )}
                              </span>
                              <strong>{stage.label}</strong>
                            </div>
                          ))}
                        </div>

                        <button
                          type="button"
                          className="fp-identity-modal-cancel"
                          onClick={() => {
                            setIdentityValidationModalOpen(false);
                            void advanceToStep(previousVisibleWizardStep(wizardStep));
                          }}
                        >
                          Cancelar y volver
                        </button>
                      </div>
                    )}
                  </IdentityValidationDialog>

                  {false && (
                  <div className="fp-identity-layout">
                    <section className="fp-identity-main">
                      <p className="fp-identity-kicker">Paso {activeFactoryStepNumber}</p>
                      <h3>Validacion de identidad</h3>
                      <p className="fp-identity-description">
                        Genera el codigo QR para que el cliente complete la validacion desde su celular.
                      </p>

                      {dataCreditoRequiresVeriff && !veriffConfigLoaded ? (
                        <div
                          className="mt-5 flex items-center gap-3 rounded-[20px] border border-slate-200 bg-slate-50 px-4 py-4 text-slate-700"
                          role="status"
                          aria-live="polite"
                        >
                          <LoaderCircle
                            className="h-5 w-5 shrink-0 animate-spin"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <p className="text-sm font-semibold">
                            Verificando la disponibilidad de la validación de identidad...
                          </p>
                        </div>
                      ) : veriffUnavailableForDataCredito ? (
                        <div
                          className="mt-5 flex items-start gap-3 rounded-[20px] border border-amber-300 bg-amber-50 px-4 py-4 text-amber-950"
                          role="alert"
                        >
                          <AlertCircle
                            className="mt-0.5 h-5 w-5 shrink-0"
                            strokeWidth={2}
                            aria-hidden="true"
                          />
                          <div>
                            <p className="text-sm font-black">
                              Validación de identidad no disponible
                            </p>
                            <p className="mt-1 text-sm leading-6 text-amber-900">
                              {veriffConfigLoadFailed
                                ? "No pudimos verificar la configuración de Veriff. Esto no corresponde a un rechazo crediticio."
                                : "La configuración técnica de Veriff no permite continuar en este momento. Esto no corresponde a un rechazo crediticio."}
                            </p>
                            {veriffConfigLoadFailed ? (
                              <Button
                                className="mt-3"
                                variant="secondary"
                                onClick={() => void loadVeriffConfig()}
                              >
                                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                                Reintentar verificación
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      ) : null}

                      <div className="fp-identity-moments" aria-label="Como funciona la validacion">
                        {[
                          {
                            icon: <QrCode className="h-5 w-5" strokeWidth={1.8} />,
                            title: "1. Genera el QR",
                            detail: "Inicia la validacion y genera el codigo.",
                          },
                          {
                            icon: <IdCard className="h-5 w-5" strokeWidth={1.8} />,
                            title: "2. El cliente valida",
                            detail: "Escanea el QR y completa el proceso desde su celular.",
                          },
                          {
                            icon: <ShieldCheck className="h-5 w-5" strokeWidth={1.8} />,
                            title: "3. Recibimos el resultado",
                            detail: "Verificamos la identidad y actualizamos el estado.",
                          },
                        ].map((moment) => (
                          <div key={moment.title}>
                            <span aria-hidden="true">{moment.icon}</span>
                            <div>
                              <strong>{moment.title}</strong>
                              <p>{moment.detail}</p>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="fp-identity-launch-panel">
                        <span className="fp-identity-qr-icon" aria-hidden="true">
                          <QrCode className="h-10 w-10" strokeWidth={1.6} />
                        </span>
                        <div className="fp-identity-launch-copy">
                          <h4>Iniciar validacion</h4>
                          <p>{veriffQrValidityLabel}</p>
                          <button
                            type="button"
                            onClick={() => {
                              veriffAutoSessionRef.current = true;
                              void validateIdentityWithVeriff();
                            }}
                            disabled={!veriffCanGenerateNewQr}
                            aria-busy={veriffSubmitting}
                          >
                            {veriffSubmitting ? (
                              <LoaderCircle className="h-5 w-5 animate-spin" strokeWidth={2} />
                            ) : (
                              <QrCode className="h-5 w-5" strokeWidth={2} />
                            )}
                            {veriffSubmitting
                              ? "Generando codigo QR"
                              : veriffApproved
                                ? "Identidad aprobada"
                                : veriffValidation?.sessionUrl && !veriffHasFinalDecision
                                  ? "Codigo QR generado"
                                  : veriffHasFinalDecision || veriffConnectionError
                                    ? "Generar nuevo codigo QR"
                                    : "Generar codigo QR"}
                          </button>
                        </div>
                      </div>

                      <p className="fp-identity-security-note">
                        <LockKeyhole className="h-4 w-4" strokeWidth={1.8} />
                        Proceso cifrado y verificacion biometrica
                      </p>
                    </section>

                    <aside className="fp-identity-status" aria-live="polite">
                      <h4>Estado de la validacion</h4>
                      <span className={`fp-veriff-status is-${veriffVisualState}`}>
                        {veriffVisualState === "generating" ? (
                          <LoaderCircle className="h-4 w-4 animate-spin" strokeWidth={2} />
                        ) : veriffVisualState === "approved" ? (
                          <BadgeCheck className="h-4 w-4" strokeWidth={2} />
                        ) : veriffVisualState === "expired" ? (
                          <Clock3 className="h-4 w-4" strokeWidth={2} />
                        ) : veriffVisualState === "rejected" ? (
                          <XCircle className="h-4 w-4" strokeWidth={2} />
                        ) : veriffVisualState === "error" ? (
                          <AlertCircle className="h-4 w-4" strokeWidth={2} />
                        ) : veriffVisualState === "ready" ? (
                          <QrCode className="h-4 w-4" strokeWidth={2} />
                        ) : (
                          <Clock3 className="h-4 w-4" strokeWidth={2} />
                        )}
                        {veriffVisualLabel}
                      </span>

                      <div className={`fp-identity-qr-area is-${veriffVisualState}`}>
                        {veriffApproved ? (
                          <div className="fp-identity-result approved">
                            <BadgeCheck className="h-12 w-12" strokeWidth={1.6} />
                            <strong>Identidad aprobada</strong>
                            <p>Los datos verificados fueron vinculados a esta solicitud.</p>
                          </div>
                        ) : veriffQrDataUrl ? (
                          <img
                            src={veriffQrDataUrl}
                            alt="QR de validacion de identidad"
                            className="fp-veriff-qr-image"
                          />
                        ) : (
                          <div className="fp-identity-result">
                            {veriffVisualState === "expired" ? (
                              <Clock3 className="h-11 w-11" strokeWidth={1.5} />
                            ) : veriffVisualState === "rejected" ? (
                              <XCircle className="h-11 w-11" strokeWidth={1.5} />
                            ) : veriffVisualState === "error" ? (
                              <AlertCircle className="h-11 w-11" strokeWidth={1.5} />
                            ) : (
                              <QrCode className="h-11 w-11" strokeWidth={1.5} />
                            )}
                            <strong>
                              {veriffVisualState === "expired"
                                ? "El codigo QR vencio"
                                : veriffVisualState === "rejected"
                                  ? "La validacion fue rechazada"
                                  : veriffVisualState === "error"
                                    ? "No fue posible conectar"
                                    : "El codigo QR aparecera aqui"}
                            </strong>
                            <p>
                              {veriffVisualState === "expired" || veriffVisualState === "error"
                                ? "Genera un nuevo codigo para volver a intentarlo."
                                : "Inicia la validacion cuando el cliente este listo."}
                            </p>
                          </div>
                        )}
                      </div>

                      <p className="fp-identity-document-note">
                        <IdCard className="h-5 w-5" strokeWidth={1.7} />
                        Pide al cliente que tenga su documento de identidad a la mano.
                      </p>

                      <div className="fp-identity-support-row">
                        <FinserSupportLink>
                          <CircleHelp className="h-4 w-4" strokeWidth={1.9} />
                          Problemas con la validacion
                        </FinserSupportLink>
                        {processLiveStatus.connection === "reconnecting" ? (
                          <button
                            type="button"
                            onClick={processLiveStatus.retry}
                          >
                            Reintentar conexión
                          </button>
                        ) : null}
                      </div>

                      {veriffValidation?.sessionUrl ? (
                        <a
                          href={veriffValidation?.sessionUrl || undefined}
                          target="_blank"
                          rel="noreferrer"
                          className="fp-identity-open-link"
                        >
                          Abrir validacion en otra ventana
                          <ArrowRight className="h-4 w-4" strokeWidth={1.9} />
                        </a>
                      ) : null}

                      {veriffInlineMessage ? (
                        <p className="fp-identity-inline-error">
                          <AlertCircle className="h-4 w-4" strokeWidth={2} />
                          {veriffInlineMessage}
                        </p>
                      ) : null}
                    </aside>
                  </div>
                  )}

                  {showIdentityClientForm ? (
                    <CustomerDetailsForm
                      key={customerFormRevision}
                      values={factoryDraftPayload}
                      validation={clientFormValidation}
                      approval={dataCreditoApproval}
                      identityReview={dataCreditoInternalException && dataCreditoApproval?.identity &&
                        (!dataCreditoApproval.identity.effective.firstSurname || !dataCreditoApproval.identity.effective.documentNumber || !dataCreditoApproval.identity.effective.documentType) ? (
                        <section className="my-4 rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-surface)] p-4" aria-labelledby="missing-primary-identity-title">
                          <h3 id="missing-primary-identity-title" className="font-semibold text-[var(--fp-graphite)]">Identidad pendiente de revisión autorizada</h3>
                          <p className="mt-2 text-sm text-[var(--fp-muted)]">DataCrédito no entregó todos los datos primarios. Los valores completados se registran como ingreso manual; Veriff debe aprobar el mismo documento antes de firmar.</p>
                          {canSeeInternalPricing ? <>
                            {!dataCreditoApproval.identity.effective.firstSurname ? <div className="mt-3">
                              <label htmlFor="missing-primary-surname" className="mb-2 block text-sm font-semibold">Primer apellido según el documento</label>
                              <Input id="missing-primary-surname" value={missingIdentitySurname} onChange={event => setMissingIdentitySurname(event.target.value)} maxLength={90} disabled={completingMissingIdentity} autoComplete="off" />
                            </div> : null}
                            <p className="mt-2 text-sm">Cédula consultada: {dataCreditoApproval.documentNumber}</p>
                            <Button variant="secondary" className="mt-3" onClick={() => void completeMissingPrimaryIdentity()} disabled={completingMissingIdentity}>
                              {completingMissingIdentity ? "Registrando revisión..." : "Registrar revisión administrativa"}
                            </Button>
                            {missingIdentityReviewError ? <p className="mt-2 text-sm text-[var(--fp-danger)]" role="alert">{missingIdentityReviewError}</p> : null}
                          </> : <p className="mt-2 text-sm font-semibold">Solicita al administrador central completar los datos faltantes.</p>}
                        </section>
                      ) : undefined}
                      canEdit={dataCreditoCanEditNameComponents}
                      editing={editingDataCreditoNames}
                      onEdit={() => setEditingDataCreditoNames(value => !value)}
                      fieldProps={clientFieldInputProps}
                      fieldError={clientFieldError}
                      documentOptions={DOCUMENT_TYPE_OPTIONS}
                      departmentOptions={COLOMBIA_DEPARTMENT_OPTIONS}
                      genderOptions={GENDER_OPTIONS}
                      maritalOptions={MARITAL_STATUS_OPTIONS}
                      strata={SOCIOECONOMIC_STRATUM_OPTIONS}
                      cities={cityOptions}
                      onChange={(field, value) => {
                        const setters = { clientePrimerNombre: setClientePrimerNombre, clientePrimerApellido: setClientePrimerApellido, clienteTipoDocumento: setClienteTipoDocumento, clienteDocumento: setClienteDocumento, clienteFechaExpedicion: setClienteFechaExpedicion, clienteFechaNacimiento: setClienteFechaNacimiento, clienteTelefono: setClienteTelefono, clienteCorreo: setClienteCorreo, clienteDepartamento: setClienteDepartamento, clienteCiudad: setClienteCiudad, clienteGenero: setClienteGenero, clienteEstadoCivil: setClienteEstadoCivil, clienteEstrato: setClienteEstrato, clienteDireccion: setClienteDireccion, referenciaFamiliar1Nombre: setReferenciaFamiliar1Nombre, referenciaFamiliar1Parentesco: setReferenciaFamiliar1Parentesco, referenciaFamiliar1Telefono: setReferenciaFamiliar1Telefono, referenciaFamiliar2Nombre: setReferenciaFamiliar2Nombre, referenciaFamiliar2Parentesco: setReferenciaFamiliar2Parentesco, referenciaFamiliar2Telefono: setReferenciaFamiliar2Telefono };
                        setters[field](field === "clienteDocumento" ? value.replace(/\D/g, "") : value);
                        if (field === "clienteDepartamento" && value !== clienteDepartamento) setClienteCiudad("");
                      }}
                      nameFields={dataCreditoApproval ? (
                        <DataCreditoClientNameBar fullName={getDataCreditoClientDisplayName(dataCreditoApproval, clienteNombre)} canEditComponents={dataCreditoCanEditNameComponents} editing={editingDataCreditoNames} givenNames={clientePrimerNombre} secondSurname={clienteSegundoApellido} onGivenNamesChange={setClientePrimerNombre} onSecondSurnameChange={setClienteSegundoApellido} givenNamesInputProps={clientFieldInputProps("clientePrimerNombre")} givenNamesError={renderClientFieldError("clientePrimerNombre")} />
                      ) : (
                        <div className="grid gap-4 md:grid-cols-3">
                          <div><label htmlFor="clientePrimerNombre">Nombre(s)</label><Input {...clientFieldInputProps("clientePrimerNombre")} value={clientePrimerNombre} onChange={event => setClientePrimerNombre(event.target.value)} />{renderClientFieldError("clientePrimerNombre")}</div>
                          <div><label htmlFor="clientePrimerApellido">Primer apellido</label><Input {...clientFieldInputProps("clientePrimerApellido")} value={clientePrimerApellido} onChange={event => setClientePrimerApellido(event.target.value)} />{renderClientFieldError("clientePrimerApellido")}</div>
                          <div><label htmlFor="clienteSegundoApellido">Segundo apellido (si aplica)</label><Input id="clienteSegundoApellido" value={clienteSegundoApellido} maxLength={90} onChange={event => setClienteSegundoApellido(event.target.value)} /></div>
                        </div>
                      )}
                    />
                  ) : null}
                </div>
              )}

              {false && wizardStep === 3 && (
                <div>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="inline-flex rounded-full border border-[#e6d6bd] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#8a5a21]">
                        Paso 3
                      </div>
                      <h3 className="mt-3 text-2xl font-black tracking-tight text-slate-950">
                        Contrato y documentos
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-slate-600">
                        Aqui queda el paquete contractual del credito y, por
                        separado, la autorizacion de tratamiento de datos
                        personales como documento independiente.
                      </p>
                    </div>
                    <div
                      className={[
                        "inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em]",
                        stepDocumentosReady
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-amber-200 bg-amber-50 text-amber-700",
                      ].join(" ")}
                    >
                      {stepDocumentosReady ? "Documentos listos" : "Faltan documentos"}
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4 xl:grid-cols-[1.05fr_0.95fr]">
                    <div className="space-y-4">
                      <EvidenceCaptureCard
                        title="Selfie del cliente"
                        description="Usa la camara del computador o carga una imagen si ese equipo no tiene camara."
                        metaLabel={
                          contratoFotoAudit
                            ? `Capturada: ${evidenceAuditTime(
                                contratoFotoAudit?.capturedAt
                              )} | Origen: ${
                                contratoFotoAudit?.source === "camera"
                                  ? "Camara"
                                  : "Archivo"
                              } | IP: se registra al finalizar`
                            : undefined
                        }
                        value={contratoFotoDataUrl}
                        onOpenCamera={() => setCameraSlot("selfie")}
                        onRemove={() => {
                          setContratoFotoDataUrl("");
                          setContratoFotoAudit(null);
                        }}
                        onFileChange={(event) =>
                          void captureContractPhoto(
                            event,
                            setContratoFotoDataUrl,
                            "Selfie del cliente cargada para el contrato.",
                            setContratoFotoAudit
                          )
                        }
                      />

                      <div className="grid gap-4 md:grid-cols-2">
                        <EvidenceCaptureCard
                          title="Cedula frente"
                          description="Debe quedar legible y centrada."
                          metaLabel={
                            contratoCedulaFrenteAudit
                              ? `Capturada: ${evidenceAuditTime(
                                  contratoCedulaFrenteAudit?.capturedAt
                                )} | Origen: ${
                                  contratoCedulaFrenteAudit?.source === "camera"
                                    ? "Camara"
                                    : "Archivo"
                                } | IP: se registra al finalizar`
                              : undefined
                          }
                          value={contratoCedulaFrenteDataUrl}
                          tone="amber"
                          onOpenCamera={() => setCameraSlot("cedula-frente")}
                          onRemove={() => {
                            setContratoCedulaFrenteDataUrl("");
                            setContratoCedulaFrenteAudit(null);
                          }}
                          onFileChange={(event) =>
                            void captureContractPhoto(
                              event,
                              setContratoCedulaFrenteDataUrl,
                              "Frente de la cedula cargado.",
                              setContratoCedulaFrenteAudit,
                              "document"
                            )
                          }
                        />

                        <EvidenceCaptureCard
                          title="Cedula respaldo"
                          description="Adjunta tambien el reverso del documento."
                          metaLabel={
                            contratoCedulaRespaldoAudit
                              ? `Capturada: ${evidenceAuditTime(
                                  contratoCedulaRespaldoAudit?.capturedAt
                                )} | Origen: ${
                                  contratoCedulaRespaldoAudit?.source === "camera"
                                    ? "Camara"
                                    : "Archivo"
                                } | IP: se registra al finalizar`
                              : undefined
                          }
                          value={contratoCedulaRespaldoDataUrl}
                          tone="amber"
                          onOpenCamera={() => setCameraSlot("cedula-respaldo")}
                          onRemove={() => {
                            setContratoCedulaRespaldoDataUrl("");
                            setContratoCedulaRespaldoAudit(null);
                          }}
                          onFileChange={(event) =>
                            void captureContractPhoto(
                              event,
                              setContratoCedulaRespaldoDataUrl,
                              "Respaldo de la cedula cargado.",
                              setContratoCedulaRespaldoAudit,
                              "document"
                            )
                          }
                        />
                      </div>
                    </div>

                    <div className="space-y-4">
                      <div className="hidden rounded-[24px] border border-[#d9e6ea] bg-[#f8fdff] px-4 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                          OTP por WhatsApp
                        </p>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          Envia un codigo al WhatsApp del cliente usando la API oficial de Meta.
                        </p>

                        <div className="mt-4 flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={createWhatsAppOtp}
                            disabled={sendingOtp}
                            className="rounded-2xl bg-[#145a5a] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a]"
                          >
                            {sendingOtp ? "Enviando..." : "Enviar OTP por WhatsApp"}
                          </button>

                          {otpReady && (
                            <span className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">
                              OTP validado
                            </span>
                          )}
                        </div>

                        {otpCodeGenerated && (
                          <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto]">
                            <input
                              value={otpCodeTyped}
                              onChange={(event) => setOtpCodeTyped(event.target.value)}
                              placeholder="Codigo confirmado por el cliente"
                              className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                            />
                            <button
                              type="button"
                              onClick={verifyOtp}
                              className="rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                            >
                              Validar codigo
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] p-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
                        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
                          Contrato digital vigente
                        </p>
                        <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
                          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
                          <p>NIT: 902052909-4</p>
                          <p>Domicilio: Ibague - Tolima</p>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              CONTRATO DE FINANCIACION, AUTORIZACION DE CONTROL TECNOLOGICO Y TRATAMIENTO DE DATOS
                            </p>
                            <p className="mt-2">
                              Entre los suscritos a saber, de una parte{" "}
                              <span className="font-semibold">FINSER PAY S.A.S.</span>, en
                              adelante <span className="font-semibold">EL FINANCIADOR</span>, y
                              de la otra:
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">EL CLIENTE</p>
                            <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
                            <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
                            <p>Telefono: {clienteTelefono || "{{telefono}}"}</p>
                            <p>Direccion: {clienteDireccion || "{{direccion}}"}</p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              REFERENCIAS FAMILIARES
                            </p>
                            <p className="mt-2">
                              Referencia 1:{" "}
                              {referenciaFamiliar1Nombre || "{{referencia_1_nombre}}"} |{" "}
                              {referenciaFamiliar1Parentesco ||
                                "{{referencia_1_parentesco}}"} |{" "}
                              {referenciaFamiliar1Telefono ||
                                "{{referencia_1_telefono}}"}
                            </p>
                            <p>
                              Referencia 2:{" "}
                              {referenciaFamiliar2Nombre || "{{referencia_2_nombre}}"} |{" "}
                              {referenciaFamiliar2Parentesco ||
                                "{{referencia_2_parentesco}}"} |{" "}
                              {referenciaFamiliar2Telefono ||
                                "{{referencia_2_telefono}}"}
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">PRIMERA – OBJETO</p>
                            <p className="mt-2">
                              EL FINANCIADOR entrega al CLIENTE, bajo modalidad de financiacion,
                              un dispositivo movil cuyas caracteristicas son:
                            </p>
                            <p className="mt-2">Marca: {equipoMarca || "{{marca}}"}</p>
                            <p>Modelo: {equipoModelo || "{{modelo}}"}</p>
                            <p>IMEI: {imei || "{{imei}}"}</p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              SEGUNDA – VALOR Y CONDICIONES
                            </p>
                            <p className="mt-2">
                              Valor total del equipo: {currency(valorTotalEquipoNumero)}
                            </p>
                            <p>Cuota inicial: {currency(cuotaInicialNumero)}</p>
                            <p>
                              Credito autorizado:{" "}
                              {currency(financialPlan.saldoBaseFinanciado)}
                            </p>
                            <p>Interes estimado: {currency(financialPlan.valorInteres)}</p>
                            <p>Valor total a pagar: {exactCurrency(saldoFinanciado)}</p>
                            <p>Numero de cuotas: {plazoMesesNumero || "{{cuotas}}"}</p>
                            <p>
                              {cuotaPactadaLabel}: {exactCurrency(valorCuotaPactada)}
                            </p>
                            <p className="mt-2">
                              El CLIENTE se obliga a pagar en las fechas acordadas.
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">TERCERA – MORA</p>
                            <ol className="mt-2 list-decimal space-y-1 pl-5">
                              <li>Exigibilidad inmediata de la totalidad de la obligacion.</li>
                              <li>Intereses moratorios a la tasa maxima legal permitida.</li>
                              <li>Inicio de gestion de cobro prejuridico y juridico.</li>
                            </ol>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              CUARTA – AUTORIZACION DE CONTROL DEL DISPOSITIVO
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-5">
                              <li>
                                El dispositivo podra ser bloqueado, restringido o limitado en
                                caso de mora.
                              </li>
                              <li>Podran implementarse medidas tecnologicas de control remoto.</li>
                              <li>
                                Dichas medidas permaneceran hasta la normalizacion de la
                                obligacion.
                              </li>
                            </ul>
                            <p className="mt-2">
                              Esta autorizacion constituye aceptacion libre de mecanismos de
                              garantia tecnologica.
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              QUINTA – PROPIEDAD Y GARANTIA
                            </p>
                            <p className="mt-2">
                              El dispositivo permanecera como garantia de la obligacion hasta el
                              pago total.
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              SEXTA – AUTORIZACION DE HABEAS DATA
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-5">
                              <li>
                                Consultar, reportar, procesar y actualizar informacion en
                                centrales de riesgo.
                              </li>
                              <li>
                                Compartir informacion con entidades aliadas para gestion de
                                cobranza.
                              </li>
                            </ul>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              SEPTIMA – DECLARACIONES DEL CLIENTE
                            </p>
                            <ul className="mt-2 list-disc space-y-1 pl-5">
                              <li>Que la informacion suministrada es veraz.</li>
                              <li>Que recibe el equipo en perfecto estado.</li>
                              <li>
                                Que comprende plenamente las condiciones del contrato.
                              </li>
                            </ul>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">
                              OCTAVA – MERITO EJECUTIVO
                            </p>
                            <p className="mt-2">
                              El presente contrato presta merito ejecutivo y constituye titulo
                              idoneo para exigir judicialmente el pago de la obligacion.
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">NOVENA – VALIDEZ DIGITAL</p>
                            <p className="mt-2">
                              El presente contrato se firma por medios electronicos, teniendo
                              plena validez juridica conforme a la legislacion colombiana.
                            </p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">DECIMA – PRUEBA</p>
                            <ul className="mt-2 list-disc space-y-1 pl-5">
                              <li>Firma digital</li>
                              <li>Registro fotografico del cliente</li>
                              <li>Datos tecnicos (fecha, hora, IP, dispositivo)</li>
                            </ul>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">EVIDENCIA FOTOGRAFICA</p>
                            <p className="mt-2">
                              Selfie: {contratoFotoDataUrl ? "Lista" : "[ FOTO DEL CLIENTE ]"}
                            </p>
                            <p>
                              Selfie capturada:{" "}
                              {evidenceAuditTime(contratoFotoAudit?.capturedAt)}
                            </p>
                            <p>
                              Cedula frente:{" "}
                              {contratoCedulaFrenteDataUrl ? "Lista" : "Pendiente"}
                            </p>
                            <p>
                              Cedula frente capturada:{" "}
                              {evidenceAuditTime(contratoCedulaFrenteAudit?.capturedAt)}
                            </p>
                            <p>
                              Cedula respaldo:{" "}
                              {contratoCedulaRespaldoDataUrl ? "Lista" : "Pendiente"}
                            </p>
                            <p>
                              Cedula respaldo capturada:{" "}
                              {evidenceAuditTime(contratoCedulaRespaldoAudit?.capturedAt)}
                            </p>
                            <p>IP del proceso: se registra automaticamente al finalizar el credito.</p>
                          </div>

                          <div className="mt-5">
                            <p className="font-black text-slate-950">FIRMA DIGITAL</p>
                            <p className="mt-2">
                              Firma:{" "}
                              {contratoFirmaDataUrl ? "Registrada" : "{{firma_digital}}"}
                            </p>
                            <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
                            <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
                          <p>Fecha: {documentDateTimeLabel}</p>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4 xl:grid-cols-2">
                    {legalDocumentationStepContent}
                  </div>
                </div>
              )}

              {wizardStep === 2 && (
                <div className="fp-step2">
                  <header className="fp-step2-heading">
                    <div>
                      <p>{simulatorMode ? "Simular crédito" : "Paso 2"}</p>
                      <h3>
                        {simulatorMode
                          ? "Simulador de crédito"
                          : "Equipo y plan"}
                      </h3>
                      <span>
                        {simulatorMode
                          ? "Elige el equipo y compara la cuota estimada."
                          : "Configura el equipo y revisa la propuesta antes de continuar."}
                      </span>
                    </div>
                    <div
                      className={[
                        "fp-step2-status",
                        stepTwoComplete ? "is-complete" : "is-pending",
                      ].join(" ")}
                      role="status"
                      aria-live="polite"
                    >
                      {stepTwoComplete ? (
                        <Check aria-hidden="true" />
                      ) : (
                        <AlertCircle aria-hidden="true" />
                      )}
                      {simulatorMode
                        ? "Solo consulta"
                        : stepTwoComplete
                          ? "Plan listo"
                          : "Falta información"}
                    </div>
                  </header>

                  {simulatorMode &&
                  dataCreditoSimulationStatus === "loading" ? (
                    <div className="fp-step2-inline-status" role="status" aria-live="polite">
                      <LoadingState label="Cargando configuración del simulador..." />
                    </div>
                  ) : null}

                 {simulatorMode &&
                  dataCreditoSimulationStatus !== "idle" &&
                  dataCreditoSimulationStatus !== "loading" &&
                  dataCreditoSimulationStatus !== "ready" ? (
                    <div className="fp-step2-inline-alert" role="alert">
                      <strong>Simulación no disponible</strong>
                      <span>
                        {dataCreditoSimulationMessage ||
                          "No se pudieron cargar los parámetros generales. Recarga la página para intentarlo de nuevo."}
                      </span>
                    </div>
                  ) : null}

                  <div className="fp-step2-card">
                    <section
                      className="fp-step2-pane fp-step2-equipment"
                      aria-labelledby="fp-step2-equipment-title"
                    >
                      <div className="fp-step2-section-heading">
                        <span className="fp-step2-section-number" aria-hidden="true">
                          <Smartphone strokeWidth={2} />
                        </span>
                        <div>
                          <h4 id="fp-step2-equipment-title">Equipo</h4>
                          <p>Selecciona la marca y el modelo, e ingresa el IMEI y el precio.</p>
                        </div>
                        <span
                          className={[
                            "fp-step2-counter",
                            stepTwoEquipmentReady ? "is-complete" : "",
                          ].join(" ")}
                          aria-label={
                            stepTwoEquipmentValidCount +
                            " de 4 datos del equipo válidos"
                          }
                        >
                          {stepTwoEquipmentValidCount} de 4
                        </span>
                      </div>

                      <div className="fp-step2-equipment-fields">
                       <label htmlFor="step-two-brand">
                          <span>Marca</span>
                          {activeEquipmentCatalog.length ? (
                            <select
                              id="step-two-brand"
                              value={equipoMarca}
                              onChange={(event) => {
                                setRestoredEquipmentCatalogId(null);
                                setEquipoMarca(event.target.value);
                                setEquipoModelo("");
                              }}
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked || !equipmentBrandOptions.length}
                              aria-invalid={Boolean(
                                !equipoMarca.trim() &&
                                  (equipoModelo.trim() ||
                                    imeiDigits.length ||
                                    valorTotalEquipoNumero > 0)
                              )}
                              className="fp-step2-control"
                            >
                              <option value="">
                                {equipmentBrandOptions.length
                                  ? "Selecciona marca"
                                  : iphoneFactory
                                    ? "No hay marcas IPHONE en catálogo"
                                    : "No hay marcas Android en catálogo"}
                              </option>
                              {equipmentBrandOptions.map((brand) => (
                                <option key={equipmentCatalogKey(brand)} value={brand}>
                                  {brand}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id="step-two-brand"
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked}
                              value={equipoMarca}
                              onChange={(event) => {
                                setRestoredEquipmentCatalogId(null);
                                setEquipoMarca(event.target.value);
                              }}
                              placeholder="Ingresa la marca"
                              aria-invalid={Boolean(
                                !equipoMarca.trim() &&
                                  (equipoModelo.trim() ||
                                    imeiDigits.length ||
                                    valorTotalEquipoNumero > 0)
                              )}
                              className="fp-step2-control"
                            />
                          )}
                          {!equipoMarca.trim() &&
                          (equipoModelo.trim() ||
                            imeiDigits.length ||
                            valorTotalEquipoNumero > 0) ? (
                            <small className="is-error">
                              Selecciona una marca.
                            </small>
                          ) : null}
                        </label>

                        <label htmlFor="step-two-model">
                          <span>Modelo</span>
                          {activeEquipmentCatalog.length ? (
                            <select
                             id="step-two-model"
                              value={selectedEquipmentCatalogItem?.id || ""}
                              onChange={(event) => {
                                const selected = equipmentModelOptions.find(
                                  (item) => item.id === Number(event.target.value)
                                );

                                if (selected) {
                                  applyEquipmentCatalogItem(selected);
                                } else {
                                  setRestoredEquipmentCatalogId(null);
                                  setEquipoModelo("");
                                }
                              }}
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked || !equipoMarca || !equipmentModelOptions.length}
                              aria-invalid={Boolean(
                                equipoMarca.trim() && !equipoModelo.trim()
                              )}
                              className="fp-step2-control"
                            >
                              <option value="">
                                {equipoMarca
                                  ? equipmentModelOptions.length
                                    ? "Selecciona un modelo"
                                    : "No hay modelos para esta marca"
                                  : "Selecciona primero una marca"}
                              </option>
                              {equipmentModelOptions.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.modelo}{canSeeEquipmentBasePrice && item.precioBaseVenta > 0 ? ` · ${currency(item.precioBaseVenta)}` : ""}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              id="step-two-model"
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked}
                              value={equipoModelo}
                              onChange={(event) => {
                                setRestoredEquipmentCatalogId(null);
                                setEquipoModelo(event.target.value);
                              }}
                              placeholder="Ingresa el modelo"
                              aria-invalid={Boolean(
                                equipoMarca.trim() && !equipoModelo.trim()
                              )}
                              className="fp-step2-control"
                            />
                          )}
                          {equipoMarca.trim() && !equipoModelo.trim() ? (
                            <small className="is-error">
                              Selecciona un modelo.
                            </small>
                          ) : null}
                        </label>
                          <label htmlFor="step-two-price">
                            <span>Precio del equipo</span>
                            <input
                              id="step-two-price"
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked}
                              value={currencyInputValue(valorEquipoTotal)}
                              onChange={(event) =>
                                setValorEquipoTotal(
                                  event.target.value.replace(/\D/g, "")
                                )
                              }
                              inputMode="numeric"
                              placeholder="$ 0"
                              aria-invalid={Boolean(
                                valorEquipoTotal && valorTotalEquipoNumero <= 0
                              )}
                              className="fp-step2-control"
                            />
                            <small
                              className={
                                valorEquipoTotal && valorTotalEquipoNumero <= 0
                                  ? "is-error"
                                  : ""
                              }
                            >
                              {valorEquipoTotal && valorTotalEquipoNumero <= 0
                                ? "El precio debe ser mayor que cero."
                                : canSeeEquipmentBasePrice &&
                              precioBaseVentaCatalogo > 0
                                ? "Precio base: " +
                                  currency(precioBaseVentaCatalogo) +
                                  "." +
                                  (excedentePrecioBase > 0
                                    ? " Ajuste sobre base: " +
                                      currency(excedentePrecioBase) +
                                      "."
                                    : "")
                                : "Ingresa el valor de venta acordado con el cliente."}
                            </small>
                          </label>
                      </div>

                      {!simulatorMode ? <div className="fp-step2-equipment-lower">
                        <div className="fp-step2-device-preview" aria-live="polite">
                          <div className="fp-step2-device-illustration" aria-hidden="true">
                            {firmaSeguroProcessExists || signedContractEditLocked ? <LockKeyhole aria-hidden="true" /> : <EquipmentVisual reference={displayEquipmentName} platform={currentDevicePlatform} />}
                          </div>
                          <strong>
                            {displayEquipmentName || "Sin equipo seleccionado"}
                          </strong>
                          <p>
                            {referenciaEquipo
                              ? "Equipo seleccionado para esta propuesta."
                              : "Selecciona una marca y modelo para ver los detalles del equipo."}
                          </p>
                        </div>

                        <div className="fp-step2-equipment-details">
                          <label
                            htmlFor="step-two-imei"
                            className={simulatorMode ? "hidden" : ""}
                          >
                            <span>IMEI / deviceUId</span>
                            <input
                              id="step-two-imei"
                              type="text"
                              value={imei}
                              onChange={(event) =>
                                setImei(
                                  event.target.value.replace(/\D/g, "").slice(0, 15)
                                )
                              }
                              inputMode="numeric"
                              autoComplete="off"
                              minLength={15}
                              maxLength={15}
                              pattern="[0-9]{15}"
                              placeholder="15 números del IMEI"
                              disabled={firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending || signedContractEditLocked}
                              aria-invalid={Boolean(
                                imeiDigits.length > 0 && !imeiValido
                              )}
                              aria-describedby="step-two-imei-help"
                              className="fp-step2-control"
                            />
                            <small
                             id="step-two-imei-help"
                              className={
                                imeiDigits.length > 0 && !imeiValido
                                  ? "is-error"
                                  : ""
                              }
                            >
                              {imeiDigits.length > 0 && !imeiValido
                                  ? imeiDigits.length + "/15 dígitos"
                                  : ""}
                            </small>
                          </label>
                          {(firmaSeguroProcessExists || signedContractEditLocked) ? <span className="fp-step2-imei-protection"><LockKeyhole aria-hidden="true" />Protegido por firma</span> : null}
                        </div>
                      </div> : null}
                    </section>

                   <section
                      className={[
                        "fp-step2-pane fp-step2-plan",
                        stepTwoPlanLocked ? "is-locked" : "",
                      ].join(" ")}
                      aria-labelledby="fp-step2-plan-title"
                    >
                      <div className="fp-step2-section-heading">
                        <span className="fp-step2-section-number" aria-hidden="true">
                          <FileText strokeWidth={2} />
                        </span>
                        <div>
                          <h4 id="fp-step2-plan-title">Plan</h4>
                          <p>Define la cuota inicial, el plazo y revisa la propuesta.</p>
                        </div>
                        <details className="fp-step2-conditions">
                          <summary>Ver condiciones<ChevronRight aria-hidden="true" /></summary>
                          <div>
                            {!stepTwoPolicyAvailable ? <p>Las condiciones estarán disponibles cuando se cargue la política aplicable.</p> : null}
                            {stepTwoPolicyAvailable && !simulatorMode ? (
                              <div className="fp-step2-policy-note">
                                <strong>{activeDataCreditoManualCreditLimit ? `Cupo manual · CC ***${activeDataCreditoManualCreditLimit.documentLast4}` : activeDataCreditoOffer ? creditSettingsScopeLabel : "Política general"}</strong>
                                <span>Inicial mínima {formatPercent(initialPaymentPercentage)}
                                  {activeDataCreditoOffer ? <> · Cupo aprobado {currency(dataCreditoEffectiveMaxFinancedAmount)}</> : null}
                                  {" · "}Hasta {plazoMaximoCuotas} cuotas
                                  {policySummaryMaxInstallmentValue > 0 ? " · Tope por cuota " + currency(policySummaryMaxInstallmentValue) : ""}
                                </span>
                              </div>
                            ) : null}
                            {simulatorMode && stepTwoPolicyAvailable ? <div className="fp-step2-policy-note">
                              <strong>Parámetros generales</strong>
                              <span>Inicial mínima {formatPercent(initialPaymentPercentage)}
                                {dataCreditoEffectiveMaxFinancedAmount > 0 ? " · Monto máximo financiado " + currency(dataCreditoEffectiveMaxFinancedAmount) : ""}
                                {" · "}Hasta {plazoMaximoCuotas} cuotas
                                {policySummaryMaxInstallmentValue > 0 ? " · Tope por cuota " + currency(policySummaryMaxInstallmentValue) : ""}
                              </span>
                            </div> : null}
                          </div>
                        </details>
                      </div>

                      <div
                        id="step-two-plan-availability"
                        className={[
                          "fp-step2-plan-availability",
                          !stepTwoPolicyAvailable
                            ? "is-unavailable"
                           : stepTwoPlanLocked
                              ? "is-locked"
                              : "is-ready",
                        ].join(" ")}
                        role="status"
                        aria-live="polite"
                      >
                        {!stepTwoPolicyAvailable ? (
                          <AlertCircle aria-hidden="true" />
                        ) : stepTwoPlanLocked ? (
                          <LockKeyhole aria-hidden="true" />
                        ) : (
                          <Check aria-hidden="true" />
                        )}
                        <span>
                          {!stepTwoPolicyAvailable
                            ? simulatorMode ? "Parámetros no disponibles" : "Política no disponible"
                            : firmaSeguroProcessExists || signedContractEditLocked
                              ? firmaSeguroProcessSigned ? "Contrato firmado · Edición restringida" : "Contrato enviado · Edición restringida"
                           : stepTwoPlanLocked
                              ? "Completa la marca, el modelo y el precio para configurar el plan."
                              : simulatorMode ? "Compara la inicial y el plazo." : "Configura el plan; ingresa el IMEI antes de continuar."}
                        </span>
                      </div>

                      <fieldset
                        disabled={stepTwoPlanLocked}
                        aria-describedby="step-two-plan-availability"
                        className="fp-step2-plan-fields"
                      >
                        {simulatorMode ? (
                          <div className="fp-step2-percentage">
                            <span>Porcentaje de cuota inicial</span>
                            <div role="radiogroup" aria-label="Porcentaje de cuota inicial">
                              {SIMULATOR_INITIAL_PAYMENT_PERCENTAGES.map(
                                (percentage) => {
                                  const selected = simulatorInitialPaymentPercentage === percentage;
                                  return (
                                    <label key={percentage}>
                                      <input
                                        type="radio"
                                        name="simulator-initial-payment-percentage"
                                        value={percentage}
                                        checked={selected}
                                        onChange={() =>
                                          handleSimulatorInitialPaymentPercentageChange(
                                            percentage
                                         )
                                        }
                                      />
                                      <span>{percentage} %</span>
                                    </label>
                                  );
                                }
                              )}
                            </div>
                          </div>
                        ) : null}

                        <div className="fp-step2-initial">
                          <label htmlFor="step-two-initial">
                            <span>Cuota inicial</span>
                            <input
                              id="step-two-initial"
                              value={currencyInputValue(cuotaInicial)}
                              onChange={(event) =>
                                setCuotaInicial(
                                  event.target.value.replace(/\D/g, "")
                                )
                              }
                              onBlur={handleCuotaInicialBlur}
                              inputMode="numeric"
                              placeholder="$ 0"
                              aria-invalid={Boolean(
                                cuotaInicial && !cuotaInicialValida
                              )}
                              className="fp-step2-control"
                            />
                          </label>
                          {!stepTwoPlanLocked ? <><input
                            className="fp-step2-range"
                            type="range"
                            min={stepTwoInitialMinimum}
                            max={stepTwoInitialMaximum}
                            value={stepTwoInitialRangeValue}
                            onChange={(event) =>
                              setCuotaInicial(event.target.value)
                            }
                            disabled={
                              stepTwoPlanLocked ||
                              stepTwoInitialMaximum <= 0 ||
                              stepTwoInitialMinimum > stepTwoInitialMaximum
                           }
                            aria-label="Ajustar cuota inicial"
                            aria-valuetext={currency(stepTwoInitialRangeValue)}
                          />
                          <div className="fp-step2-range-limits" aria-hidden="true">
                            <span>
                              Mínimo: {currency(stepTwoInitialMinimum)}
                            </span>
                            <span>
                              Máximo: {currency(stepTwoInitialMaximum)}
                            </span>
                          </div>
                          </> : null}
                          {cuotaInicial && !cuotaInicialValida ? (
                            <p className="fp-step2-field-error" role="alert">
                              La inicial debe estar entre el mínimo autorizado y
                              el valor del equipo.
                            </p>
                          ) : null}
                        </div>

                        <div className="fp-step2-installments">
                          <span>Número de cuotas</span>
                          {creditInstallmentOptions.length > 0 ? (
                            !(equipmentSignatureWorkspace || simulatorMode) && creditInstallmentOptions.length <= 6 ? (
                              <div
                                className="fp-step2-installment-chips"
                                role="radiogroup"
                                aria-label="Número de cuotas"
                              >
                                {creditInstallmentOptions.map((option) => (
                                  <label key={option}>
                                    <input
                                      type="radio"
                                      name="step-two-installments"
                                      value={option}
                                      checked={plazoMeses === option}
                                      onChange={(event) =>
                                        setPlazoMeses(event.target.value)
                                      }
                                    />
                                    <span>{option} cuotas</span>
                                  </label>
                                ))}
                              </div>
                            ) : (
                             <select
                                id="step-two-installments"
                                value={plazoMeses}
                                onChange={(event) =>
                                  setPlazoMeses(event.target.value)
                                }
                                className="fp-step2-control"
                                aria-label="Número de cuotas"
                              >
                                <option value="">Selecciona el plazo</option>
                                {creditInstallmentOptions.map((option) => (
                                  <option key={option} value={option}>
                                    {option} cuotas
                                  </option>
                                ))}
                              </select>
                            )
                          ) : (
                            <div className="fp-step2-empty-options" role="status">
                              {iphoneFactoryRangeActive && amortizationPlan
                                ? "No hay plazos dentro del rango autorizado."
                                : "Completa los datos para consultar los plazos autorizados."}
                            </div>
                          )}
                          {!simulatorMode && dataCreditoInstallmentCount ? (
                            <small>
                              Puedes elegir hasta {plazoMaximoCuotas} cuotas. No
                              puedes superar el máximo autorizado por la política
                              DataCrédito.
                            </small>
                          ) : null}
                          {iphoneFactoryRangeActive &&
                          amortizationPlan &&
                          creditInstallmentOptions.length === 0 ? (
                            <p className="fp-step2-field-error" role="alert">
                              No hay plazos disponibles para este precio e inicial
                              dentro del rango autorizado.
                            </p>
                          ) : null}
                          {iphoneFactorySignaturePending ? (
                            <p className="fp-step2-field-note" role="status">
                              Verificando las condiciones guardadas del borrador.
                            </p>
                          ) : null}
                        </div>

                        <div className="fp-step2-plan-meta">
                         <div>
                            <CalendarDays aria-hidden="true" />
                            <span>
                              <small>Frecuencia</small>
                              <strong>{frecuenciaPagoLabel}</strong>
                            </span>
                          </div>
                          <div>
                            <CalendarDays aria-hidden="true" />
                            <span>
                              <small>Primer pago</small>
                              <strong>
                                {fechaPrimerPago ? fechaPrimerPagoLabel : "—"}
                              </strong>
                            </span>
                          </div>
                        </div>
                      </fieldset>
                      {canCorrectStepTwoInstallments ? (
                        <details
                          className={`${stepFourStyles.adminOption} mt-4`}
                          data-testid="step-two-signed-installment-correction"
                        >
                          <summary>
                            <SquarePen aria-hidden="true" />
                            <span><strong>Editar cuotas</strong><small>Solo administrador central · Requiere nueva firma</small></span>
                            <ChevronRight className={stepFourStyles.disclosureArrow} aria-hidden="true" />
                          </summary>
                          <div className={stepFourStyles.correctionForm}>
                            <p className={stepFourStyles.correctionNotice}>
                              El contrato actual se conserva en el historial. Se mantienen el valor del equipo y la inicial; el cliente debe firmar la nueva versión y se deberá cargar nuevamente la foto de remisión.
                            </p>
                            <fieldset disabled={signedTermsCorrectionBusy || creating || firmaSeguroImeiCorrecting || firmaSeguroSubmitting || firmaSeguroRefreshing} className="grid min-w-0 gap-4 md:grid-cols-2">
                              <label className="grid gap-2 text-sm font-semibold">
                                <span>Nuevo número de cuotas</span>
                                <select
                                  id="step-two-corrected-installments"
                                  value={signedTermsCorrectionInstallments}
                                  onChange={(event) => setSignedTermsCorrectionInstallments(event.target.value)}
                                  className="fp-step2-control"
                                >
                                  {signedTermsCorrectionInstallmentOptions.map((option) => (
                                    <option key={option} value={option}>{option} cuotas</option>
                                  ))}
                                </select>
                              </label>
                              <label className="grid gap-2 text-sm font-semibold">
                                <span>Motivo de la corrección de cuotas</span>
                                <input
                                  value={signedTermsCorrectionReason}
                                  onChange={(event) => setSignedTermsCorrectionReason(event.target.value.slice(0, 500))}
                                  minLength={5}
                                  maxLength={500}
                                  placeholder="Motivo del cambio de plazo"
                                  className="fp-step2-control"
                                />
                              </label>
                              <p className="text-sm text-[var(--fp-muted)] md:col-span-2">
                                La cuota se recalcula con las reglas vigentes al confirmar. No se envía el contrato automáticamente.
                              </p>
                              <Button
                                type="button"
                                onClick={() => void correctSignedFinancialTerms({ installmentsOnly: true })}
                                disabled={signedTermsCorrectionInstallments === String(signedCreditRemission?.numeroCuotas) || signedTermsCorrectionReason.trim().length < 5 || !creditInstallmentOptions.includes(signedTermsCorrectionInstallments)}
                                className="md:col-span-2"
                              >
                                {signedTermsCorrectionBusy ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />}
                                {signedTermsCorrectionBusy ? "Corrigiendo..." : "Corregir y exigir nueva firma"}
                              </Button>
                            </fieldset>
                          </div>
                        </details>
                      ) : null}
                    </section>
                  </div>

                  <CreditFinancingProposal
                    deviceName={displayEquipmentName || "Sin equipo seleccionado"}
                    deviceBrand={equipoMarca.trim()}
                    platform={currentDevicePlatform}
                    ready={stepTwoProposalReady}
                    installmentLabel={`Cuota ${frecuenciaPagoLabel.toLowerCase()}`}
                    installmentValue={valorCuota}
                    price={valorTotalEquipoNumero}
                    initial={cuotaInicialValida ? cuotaInicialNumero : null}
                    financed={cuotaInicialValida && saldoBaseFinanciado > 0 ? saldoBaseFinanciado : null}
                    term={stepTwoPlanEquipmentReady && stepTwoPlanSelectionValid ? plazoMesesNumero : null}
                  />

                  {iphoneInstallmentLimitExceeded ? (
                    <div className="fp-step2-inline-alert" role="alert">
                      <AlertCircle aria-hidden="true" />
                      <span>{visibleIphoneInstallmentLimitMessage}</span>
                    </div>
                  ) : null}

                  {canSeeInternalPricing && stepTwoProposalReady && amortizationPlan ? (
                    <CreditAmortizationTable plan={amortizationPlan} defaultOpen={false} compact />
                  ) : null}
                </div>
              )}
              {!hideIdentityWizardStep && wizardStep === 3 && (
                <div>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="inline-flex rounded-full border border-[#e6d6bd] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#8a5a21]">
                        Paso 3
                      </div>
                      <h3 className="mt-3 text-2xl font-black tracking-tight text-slate-950">
                        Identidad del cliente
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-slate-600">
                        {veriffIdentityFlowEnabled
                          ? "Aqui validas la identidad con Veriff; si aprueba, no debes capturar cedula ni selfie otra vez."
                          : "Captura selfie y cedula por ambos lados para anexar la evidencia interna."}
                      </p>
                    </div>
                    <div
                      className={[
                        "inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em]",
                        stepContratoReady
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-amber-200 bg-amber-50 text-amber-700",
                      ].join(" ")}
                    >
                      {stepContratoReady
                        ? "Identidad validada"
                        : veriffIdentityFlowEnabled && !veriffApproved
                          ? "Falta Veriff"
                          : "Faltan validaciones"}
                    </div>
                  </div>

                  {!veriffIdentityFlowEnabled ? (
                  <div className="mt-6 rounded-[28px] border border-[#d9e6ea] bg-[#f8fdff] px-5 py-5">
                    <div className="flex flex-col gap-5 xl:flex-row xl:items-start xl:justify-between">
                      <div className="max-w-2xl">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                          Captura desde celular
                        </p>
                        <h4 className="mt-3 text-xl font-black text-slate-950">
                          Escanea un QR y toma la cédula desde el teléfono
                        </h4>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          Si la cámara del computador no logra leer bien la cédula, genera este QR y abre el flujo móvil. La selfie y la cédula por ambos lados se cargarán automáticamente en esta venta.
                        </p>

                        <div className="mt-4 flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              void createMobileCaptureSession();
                            }}
                            disabled={creatingMobileCapture}
                            className="rounded-2xl bg-[#0f172a] px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-70"
                          >
                            {creatingMobileCapture ? "Generando QR..." : mobileCaptureSession ? "Generar QR nuevo" : "Generar QR para celular"}
                          </button>

                          {mobileCaptureSession?.mobileUrl ? (
                            <a
                              href={mobileCaptureSession.mobileUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                            >
                              Abrir enlace móvil
                            </a>
                          ) : null}
                        </div>

                        {mobileCaptureSession ? (
                          <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                            {[
                              {
                                label: "Selfie",
                                ready: mobileCaptureSession.evidence.selfieReady,
                              },
                              {
                                label: "Cédula frente",
                                ready: mobileCaptureSession.evidence.cedulaFrenteReady,
                              },
                              {
                                label: "Cédula respaldo",
                                ready: mobileCaptureSession.evidence.cedulaRespaldoReady,
                              },
                            ].map((item) => (
                              <div
                                key={item.label}
                                className={[
                                  "rounded-2xl border px-4 py-3 text-sm font-semibold",
                                  item.ready
                                    ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                    : "border-amber-200 bg-amber-50 text-amber-700",
                                ].join(" ")}
                              >
                                {item.label}: {item.ready ? "Sincronizado" : "Pendiente"}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="w-full max-w-[320px] rounded-[24px] border border-[#d6dee8] bg-white p-4 shadow-[0_14px_34px_rgba(15,23,42,0.06)]">
                        {mobileCaptureQrDataUrl ? (
                          <>
                            <img
                              src={mobileCaptureQrDataUrl}
                              alt="QR para captura móvil"
                              className="mx-auto h-64 w-64 rounded-[20px] border border-slate-200 bg-white object-contain p-2"
                            />
                            <p className="mt-4 text-center text-xs font-medium leading-5 text-slate-500">
                              Escanea este QR desde el celular del cliente o desde el equipo del asesor conectado a la misma red.
                            </p>
                          </>
                        ) : (
                          <div className="flex h-[288px] items-center justify-center rounded-[20px] border border-dashed border-slate-200 bg-[#f8fafc] text-center text-sm leading-6 text-slate-500">
                            Genera el QR para habilitar la captura móvil.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  ) : null}

                  <div
                    className={[
                      "mt-6 grid gap-4",
                      veriffIdentityFlowEnabled
                        ? "xl:grid-cols-1"
                        : "xl:grid-cols-[1.05fr_0.95fr]",
                    ].join(" ")}
                  >
                    {!veriffIdentityFlowEnabled ? (
                    <div className="space-y-4">
                      <EvidenceCaptureCard
                        title="Selfie del cliente"
                        description="Usa la camara del computador o carga una imagen si ese equipo no tiene camara."
                        metaLabel={
                          contratoFotoAudit
                            ? `Capturada: ${evidenceAuditTime(
                                contratoFotoAudit.capturedAt
                              )} | Origen: ${
                                contratoFotoAudit.source === "camera"
                                  ? "Camara"
                                  : "Archivo"
                              } | IP: se registra al finalizar`
                            : undefined
                        }
                        value={contratoFotoDataUrl}
                        onOpenCamera={() => setCameraSlot("selfie")}
                        onRemove={() => {
                          setContratoFotoDataUrl("");
                          setContratoFotoAudit(null);
                        }}
                        onFileChange={(event) =>
                          void captureContractPhoto(
                            event,
                            setContratoFotoDataUrl,
                            "Selfie del cliente cargada para la validacion.",
                            setContratoFotoAudit
                          )
                        }
                      />

                      <div className="grid gap-4 md:grid-cols-2">
                        <EvidenceCaptureCard
                          title="Cedula frente"
                          description="Debe quedar legible y centrada."
                          metaLabel={
                            contratoCedulaFrenteAudit
                              ? `Capturada: ${evidenceAuditTime(
                                  contratoCedulaFrenteAudit.capturedAt
                                )} | Origen: ${
                                  contratoCedulaFrenteAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo"
                                } | IP: se registra al finalizar`
                              : undefined
                          }
                          value={contratoCedulaFrenteDataUrl}
                          tone="amber"
                          onOpenCamera={() => setCameraSlot("cedula-frente")}
                          onRemove={() => {
                            setContratoCedulaFrenteDataUrl("");
                            setContratoCedulaFrenteAudit(null);
                          }}
                          onFileChange={(event) =>
                            void captureContractPhoto(
                              event,
                              setContratoCedulaFrenteDataUrl,
                              "Frente de la cedula cargado.",
                              setContratoCedulaFrenteAudit,
                              "document"
                            )
                          }
                        />

                        <EvidenceCaptureCard
                          title="Cedula respaldo"
                          description="Adjunta tambien el reverso del documento."
                          metaLabel={
                            contratoCedulaRespaldoAudit
                              ? `Capturada: ${evidenceAuditTime(
                                  contratoCedulaRespaldoAudit.capturedAt
                                )} | Origen: ${
                                  contratoCedulaRespaldoAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo"
                                } | IP: se registra al finalizar`
                              : undefined
                          }
                          value={contratoCedulaRespaldoDataUrl}
                          tone="amber"
                          onOpenCamera={() => setCameraSlot("cedula-respaldo")}
                          onRemove={() => {
                            setContratoCedulaRespaldoDataUrl("");
                            setContratoCedulaRespaldoAudit(null);
                          }}
                          onFileChange={(event) =>
                            void captureContractPhoto(
                              event,
                              setContratoCedulaRespaldoDataUrl,
                              "Respaldo de la cedula cargado.",
                              setContratoCedulaRespaldoAudit,
                              "document"
                            )
                          }
                        />
                      </div>

                    </div>
                    ) : null}

                    <div
                      className={
                        veriffIdentityFlowEnabled
                          ? "grid gap-4 xl:grid-cols-[1.15fr_0.85fr] xl:items-start"
                          : "space-y-4"
                      }
                    >
                      <div className="hidden rounded-[24px] border border-[#d9e6ea] bg-[#f8fdff] px-4 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                          OTP por WhatsApp
                        </p>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          Envia un codigo al WhatsApp del cliente usando la API oficial de Meta.
                        </p>

                        <div className="mt-4 flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={createWhatsAppOtp}
                            disabled={sendingOtp}
                            className="rounded-2xl bg-[#145a5a] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a]"
                          >
                            {sendingOtp ? "Enviando..." : "Enviar OTP por WhatsApp"}
                          </button>

                          {otpReady && (
                            <span className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-700">
                              OTP validado
                            </span>
                          )}
                        </div>

                        {otpCodeGenerated && (
                          <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto]">
                            <input
                              value={otpCodeTyped}
                              onChange={(event) => setOtpCodeTyped(event.target.value)}
                              placeholder="Codigo confirmado por el cliente"
                              className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                            />
                            <button
                              type="button"
                              onClick={verifyOtp}
                              className="rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                            >
                              Validar codigo
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="rounded-[24px] border border-[#d9e7ea] bg-white px-5 py-5 shadow-[0_14px_34px_rgba(15,23,42,0.05)]">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                          <div>
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                              Veriff
                            </p>
                          <h4 className="mt-2 text-lg font-black text-slate-950">
                              QR de validacion Veriff
                            </h4>
                            <p className="mt-2 text-sm leading-6 text-slate-600">
                              {veriffValidation?.status === "DECLINED"
                                ? "Validacion rechazada por Veriff."
                                : veriffConfig.configured
                                ? veriffConfig.decisionsTrusted === false
                                  ? "Modo prueba: genera un QR para validar el flujo; no confirma identidad real."
                                  : veriffRequired
                                    ? "Disponible despues de la aprobacion crediticia; requerida para finalizar."
                                    : "Genera un QR para que Veriff capture y valide la identidad."
                                : "Pendiente configurar variables de entorno."}
                            </p>
                            {veriffConfig.configured ? (
                              <p className="mt-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-500">
                                Entorno: {veriffConfig.environment || "-"} · API key:{" "}
                                {veriffConfig.apiKeyHint || "-"}
                              </p>
                            ) : null}
                          </div>
                          <span
                            className={[
                              "rounded-2xl border px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em]",
                              veriffApproved
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : veriffRejected
                                  ? "border-red-200 bg-red-50 text-red-700"
                                  : veriffConfig.configured
                                    ? "border-amber-200 bg-amber-50 text-amber-700"
                                    : "border-slate-200 bg-slate-50 text-slate-600",
                            ].join(" ")}
                          >
                            {veriffStatusLabel(veriffValidation)}
                          </span>
                        </div>

                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                          <button
                            type="button"
                            onClick={() => void validateIdentityWithVeriff()}
                            disabled={
                              veriffSubmitting ||
                              !veriffConfig.configured
                            }
                            className="rounded-2xl bg-[#0f172a] px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
                          >
                            {veriffSubmitting
                              ? "Generando QR..."
                              : veriffValidation
                                ? "Generar nuevo QR"
                                : "Generar QR Veriff"}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void refreshVeriffValidation(undefined, {
                                expectedDraftId: veriffExpectedDraftId,
                              })
                            }
                            disabled={veriffRefreshing || !veriffValidation?.id}
                            className="rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
                          >
                            Actualizar estado
                          </button>
                        </div>

                        {veriffValidation ? (
                          <div className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs leading-5 text-slate-600">
                            {veriffQrDataUrl ? (
                              <div className="mb-4 flex flex-col gap-4 sm:flex-row sm:items-center">
                                <img
                                  src={veriffQrDataUrl}
                                  alt="QR Veriff"
                                  className="h-64 w-64 rounded-2xl border border-white bg-white p-2 shadow-sm"
                                />
                                <div className="space-y-2 text-sm leading-6 text-slate-600">
                                  <p className="font-semibold text-slate-900">
                                    Escanea este QR para hacer la validacion en Veriff.
                                  </p>
                                  {veriffValidation.sessionUrl ? (
                                    <a
                                      href={veriffValidation.sessionUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex rounded-2xl border border-teal-200 bg-white px-4 py-2 text-xs font-semibold text-teal-700 transition hover:bg-teal-50"
                                    >
                                      Abrir enlace Veriff
                                    </a>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                            <p>
                              Sesion:{" "}
                              <span className="font-semibold text-slate-900">
                                {veriffValidation.veriffSessionId || "-"}
                              </span>
                            </p>
                            <p>
                              Ultima revision:{" "}
                              {dateTime(
                                veriffValidation.decidedAt ||
                                  veriffValidation.updatedAt ||
                                  veriffValidation.submittedAt
                              )}
                            </p>
                            {veriffValidation.reason || veriffValidation.lastError ? (
                              <p>
                                Detalle:{" "}
                                {veriffValidation.reason ||
                                  veriffValidation.lastError}
                              </p>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      {veriffIdentityFlowEnabled && canAdminMoveFreelyInFactory ? (
                        <div className="rounded-[24px] border border-[#d9e7ea] bg-white px-5 py-5 shadow-[0_14px_34px_rgba(15,23,42,0.05)]">
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                                Evidencia Veriff
                              </p>
                              <h4 className="mt-2 text-lg font-black text-slate-950">
                                Fotos de la validacion
                              </h4>
                            </div>
                            {veriffMediaLoading ? (
                              <span className="rounded-2xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-amber-700">
                                Cargando
                              </span>
                            ) : veriffMediaItems.length ? (
                              <span className="rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-emerald-700">
                                {veriffMediaItems.length} archivos
                              </span>
                            ) : (
                              <span className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-[0.14em] text-slate-600">
                                Sin fotos
                              </span>
                            )}
                          </div>

                          {veriffMediaError ? (
                            <p className="mt-4 rounded-2xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold leading-6 text-red-700">
                              {veriffMediaError}
                            </p>
                          ) : null}

                          {!veriffMediaLoading &&
                          !veriffMediaError &&
                          !veriffMediaItems.length ? (
                            <p className="mt-4 rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-sm font-semibold leading-6 text-slate-500">
                              Disponible despues de actualizar una sesion Veriff con media.
                            </p>
                          ) : null}

                          {veriffMediaItems.length ? (
                            <div className="mt-4 grid gap-3 sm:grid-cols-2">
                              {veriffMediaItems.map((item) => (
                                <figure
                                  key={item.id}
                                  className="overflow-hidden rounded-2xl border border-slate-200 bg-slate-50"
                                >
                                  {item.kind === "video" ? (
                                    <video
                                      controls
                                      src={item.downloadUrl}
                                      className="h-52 w-full bg-black object-contain"
                                    />
                                  ) : (
                                    <img
                                      src={item.downloadUrl}
                                      alt={veriffMediaLabel(item)}
                                      className="h-52 w-full bg-white object-contain"
                                    />
                                  )}
                                  <figcaption className="border-t border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-600">
                                    {veriffMediaLabel(item)}
                                  </figcaption>
                                </figure>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ) : null}

                      <div className="rounded-[24px] border border-[#d9e7ea] bg-[#f8fbfd] px-5 py-5">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Checklist de identidad
                        </p>
                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                          {(veriffIdentityFlowEnabled
                            ? [
                                {
                                  label: "QR Veriff generado",
                                  ready: Boolean(veriffValidation?.sessionUrl),
                                },
                                {
                                  label: "Aprobacion real Veriff",
                                  ready: veriffApproved,
                                },
                              ]
                            : [
                                {
                                  label: "Selfie interna",
                                  ready: Boolean(contratoFotoDataUrl),
                                },
                                {
                                  label: "Cedula frente",
                                  ready: Boolean(contratoCedulaFrenteDataUrl),
                                },
                                {
                                  label: "Cedula respaldo",
                                  ready: Boolean(contratoCedulaRespaldoDataUrl),
                                },
                              ]).map(({ label, ready }) => (
                            <div
                              key={label}
                              className={[
                                "rounded-2xl border px-4 py-3 text-sm font-semibold",
                                ready
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700",
                              ].join(" ")}
                            >
                              {label}: {ready ? "OK" : "Pendiente"}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {(wizardStep === 4 || (wizardStep === 5 && provider.error)) && provider.waiting && (
                <div role="status" className="fp-factory-stage">
                  {provider.error ? (
                    <>
                      <p>{provider.error}</p>
                      <Button variant="secondary" className="mt-3" onClick={provider.retry}>
                        Consultar nuevamente
                      </Button>
                    </>
                  ) : "Comprobando el estado de identidad y firma…"}
                </div>
              )}
              {wizardStep === 4 && !provider.waiting && auco && draftId && (
                <div className={aucoSignatureStyles.content}>
                  <h1 className={aucoSignatureStyles.title}>Identidad y firma</h1>
                  <AucoDraftPanel key={draftId} draftId={draftId} summary={auco} registeredEmail={clienteCorreo} onChange={provider.update}
                    authorizations={autorizacionesTitular}
                    registeredPhone={clienteTelefono}
                    onAuthorizationsChange={updateHolderAuthorizations}
                    prepareAuthorizations={async () => {
                      const savedDraftId = await saveCurrentDraft(4, false, { verifyHolderAuthorizations: true });
                      if (savedDraftId !== draftId) throw new Error("La solicitud cambió. Revisa antes de enviar.");
                    }} />
                </div>
              )}
              {wizardStep === 4 && legacyAllowed && (
                <div className={`fp-factory-stage fp-firma-stage ${equipmentSignatureStyles.signature}`}>
                  <NextImage className={equipmentSignatureStyles.mascot} src={stepIdentityContractReady ? "/assets/creditos/identity-signature-confirmed-mascot.png" : "/assets/creditos/client-validation-peek-mascot.png"} width={260} height={190} alt="" />
                  <div className="fp-stage-heading flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h3 className="text-2xl font-black tracking-tight text-slate-950">
                        Identidad y firma
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-slate-600">
                        {veriffApproved
                          ? pendingFirmaSeguroDispatch ? "Consulta el envío preparado del contrato para continuar." : firmaSeguroProcessSigned ? "Contrato firmado. Revisa los estados y continúa a entrega." : "La identidad fue aprobada. Envía el contrato para continuar."
                          : "Valida la identidad del cliente para continuar con la firma."}
                      </p>
                    </div>
                    <div
                      className={[
                        "fp-stage-status fp-step3-header-status inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.12em]",
                        veriffApproved
                          ? "is-success border-[#b8d277] bg-[#f4f9e8] text-[#557812]"
                          : veriffValidation?.status === "DECLINED" ||
                              veriffRetryPolicy.applicationRejected ||
                              dataCreditoVeriffDocumentRejected
                            ? "is-error border-red-200 bg-red-50 text-red-700"
                            : "is-pending border-amber-200 bg-amber-50 text-amber-700",
                      ].join(" ")}
                      role="status"
                      aria-live="polite"
                    >
                      {veriffApproved ? (
                        <BadgeCheck className="h-[18px] w-[18px]" strokeWidth={2} />
                      ) : veriffValidation?.status === "DECLINED" ||
                        veriffRetryPolicy.applicationRejected ||
                        dataCreditoVeriffDocumentRejected ? (
                        <XCircle className="h-[18px] w-[18px]" strokeWidth={2} />
                      ) : veriffRefreshing || veriffSubmitting ? (
                        <LoaderCircle
                          className="h-[18px] w-[18px] animate-spin"
                          strokeWidth={2}
                        />
                      ) : (
                        <Clock3 className="h-[18px] w-[18px]" strokeWidth={2} />
                      )}
                      {veriffApproved
                        ? "IDENTIDAD APROBADA"
                        : veriffValidation?.status === "DECLINED" ||
                            veriffRetryPolicy.applicationRejected ||
                            dataCreditoVeriffDocumentRejected
                          ? "IDENTIDAD RECHAZADA"
                          : veriffRefreshing || veriffSubmitting
                            ? "VALIDANDO IDENTIDAD"
                            : "IDENTIDAD PENDIENTE"}
                    </div>
                  </div>

                  <div className={equipmentSignatureStyles.connection} data-state={processLiveStatus.connection} role="status" aria-live="polite">
                    <span aria-hidden="true" />
                    <span>{processLiveStatus.connection === "reconnecting" ? "Reconectando…" : processLiveStatus.connection === "connected" ? "Actualización automática" : "Verificando estado…"}</span>
                    {processLiveStatus.connection === "reconnecting" ? <button type="button" onClick={processLiveStatus.retry}>Reintentar</button> : null}
                    {processLiveStatus.error ? <span>{processLiveStatus.error}</span> : null}
                  </div>

                  <CreditAuthorizationChecklist choices={autorizacionesTitular} registeredPhone={clienteTelefono}
                    locked={legacyAuthorizationSelectionLocked} historical={legacyAuthorizationFrozen} signed={firmaSeguroProcessSigned}
                    onChange={updateHolderAuthorizations} />

                  {pendingFirmaSeguroDispatch ? <section className="rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-amber-soft)] p-5" role="status" aria-label="Estado del envío de firma">
                    <h4 className="flex items-center gap-2 font-bold"><Clock3 className="h-5 w-5" aria-hidden="true" />{pendingFirmaSeguroDispatch.failureReason === "PROVIDER_INSUFFICIENT_BALANCE" ? "FirmaSeguro sin saldo" : pendingFirmaSeguroDispatch.status === "PREPARING" ? "Contrato preparado" : "Envío de firma por confirmar"}</h4>
                    <p className="mt-2 text-sm leading-6">{pendingDraftSignatureMessage(pendingFirmaSeguroDispatch)}</p>
                    <Button type="button" variant="secondary" className="mt-4" onClick={() => void refreshFirmaSeguroDraftProcess()}
                      disabled={firmaSeguroRefreshing || firmaSeguroSubmitting} aria-busy={firmaSeguroRefreshing}>
                      <RefreshCw className={`h-4 w-4${firmaSeguroRefreshing ? " animate-spin" : ""}`} aria-hidden="true" />Consultar estado
                    </Button>
                  </section> : null}

                  {draftId && pendingFirmaSeguroDispatch ? <PendingSignatureRecovery
                    key={`${draftId}:${pendingFirmaSeguroDispatch.id}`}
                    draftId={draftId} dispatchId={pendingFirmaSeguroDispatch.id}
                    canRecover={canSeeInternalPricing && pendingFirmaSeguroDispatch.status === "UNCERTAIN"
                      && pendingFirmaSeguroDispatch.failureStage === "provider_dispatch"
                      && !pendingFirmaSeguroDispatch.hasReceipt && pendingFirmaSeguroDispatch.hasProviderLocator === false}
                    onRecovered={() => { processLiveStatus.retry(); void refreshFirmaSeguroDraftProcess(); }}
                  /> : null}

                  {veriffApproved && !pendingFirmaSeguroDispatch ? <IdentitySignatureOverview identityApproved={veriffApproved} identityRejected={veriffRejected || dataCreditoVeriffDocumentRejected}
                    identityLabel={veriffVisualLabel} signed={firmaSeguroProcessSigned} sent={firmaSeguroProcessSent}
                    failed={firmaSeguroProcessFailed} reissueRequired={firmaSeguroRequiresFirstPaymentDateReissue || firmaSeguroDraftCorrectionPending || firmaSeguroIdentityCorrectionPending || firmaSeguroFinancialCorrectionPending}
                    ready={stepIdentityContractReady} /> : null}

                  {!identitySignatureManagementReady ? (
                    <div className={equipmentSignatureStyles.identityResume}>
                      <p>{createClientMode && !equipmentImeiConfirmed ? "Completa Equipo y plan para continuar." : veriffApproved ? "Identidad aprobada. Continúa a la gestión de firma." : "La validación de identidad está pendiente."}</p>
                      <button type="button" onClick={resumeIdentityValidation} aria-haspopup={equipmentImeiConfirmed ? "dialog" : undefined}>
                        <QrCode className="h-[18px] w-[18px]" aria-hidden="true" />
                        {createClientMode && !equipmentImeiConfirmed ? "Revisar equipo" : "Continuar validación"}
                      </button>
                    </div>
                  ) : !equipmentSignatureWorkspace ? (
                    <section
                      className="fp-step3-identity-approved"
                      aria-labelledby="fp-step3-approved-title"
                    >
                      <span aria-hidden="true">
                        <Check className="h-7 w-7" strokeWidth={2.4} />
                      </span>
                      <div>
                        <h4 id="fp-step3-approved-title">Identidad validada</h4>
                        <p>El cliente completó correctamente la validación.</p>
                      </div>
                      <div
                        className="fp-step3-veriff-complete"
                        role="list"
                        aria-label="Validación de identidad completada"
                      >
                        {["QR generado", "Cliente validado", "Aprobación recibida"].map(
                          (label) => (
                            <div key={label} role="listitem">
                              <span aria-hidden="true">
                                <Check className="h-4 w-4" strokeWidth={2.4} />
                              </span>
                              <strong>{label}</strong>
                            </div>
                          )
                        )}
                      </div>
                    </section>
                  ) : null}

                  <div
                    className="fp-step3-progress"
                    role="list"
                    aria-label="Progreso de identidad y firma"
                  >
                    {[
                      {
                        number: 1,
                        label: "Identidad",
                        active: !veriffApproved,
                        complete: veriffApproved,
                      },
                      {
                        number: 2,
                        label: pendingFirmaSeguroDispatch?.failureReason === "PROVIDER_INSUFFICIENT_BALANCE" ? "FirmaSeguro sin saldo" : pendingFirmaSeguroDispatch ? "Envío pendiente" : "Expediente preparado",
                        active: veriffApproved && !firmaSeguroProcessSent,
                        complete: firmaSeguroProcessSent,
                      },
                      {
                        number: 3,
                        label: "Cliente firma",
                        active: firmaSeguroProcessSent && !firmaSeguroProcessSigned,
                        complete: firmaSeguroProcessSigned,
                      },
                      {
                        number: 4,
                        label: "Firma confirmada",
                        active: false,
                        complete: firmaSeguroProcessSigned,
                      },
                    ].map((stage) => (
                      <div
                        key={stage.label}
                        className={[
                          "fp-step3-progress-item",
                          stage.complete
                            ? "is-complete"
                            : stage.active
                              ? "is-active"
                              : "is-pending",
                        ].join(" ")}
                        role="listitem"
                        aria-current={stage.active ? "step" : undefined}
                      >
                        <span aria-hidden="true">
                          {stage.complete ? (
                            <Check className="h-[18px] w-[18px]" strokeWidth={2.4} />
                          ) : (
                            stage.number
                          )}
                        </span>
                        <strong>{stage.label}</strong>
                      </div>
                    ))}
                  </div>

                  {stepIdentityContractReady ? <div className={equipmentSignatureStyles.signatureNext}><span aria-hidden="true"><ArrowRight /></span><p><strong>Siguiente paso:</strong> enrolamiento y entrega</p></div> : null}

                  {identitySignatureManagementReady && !stepIdentityContractReady ? (
                    <section
                      className="fp-step3-firma"
                      aria-label="FirmaSeguro"
                      ref={signatureManagementRef}
                      tabIndex={-1}
                    >
                      <div className="fp-step3-firma-compact">
                        <div className="fp-step3-firma-heading-actions">
                          <span
                            className={[
                              "fp-step3-firma-status",
                              firmaSeguroProcessSigned
                                ? "is-success"
                                : firmaSeguroProcessFailed
                                  ? "is-error"
                                  : "is-pending",
                            ].join(" ")}
                            role="status"
                            aria-live="polite"
                          >
                            {firmaSeguroRequiresFirstPaymentDateReissue ? (
                              <History
                                className="h-[18px] w-[18px]"
                                strokeWidth={2}
                              />
                            ) : firmaSeguroProcessSigned ? (
                              <BadgeCheck
                                className="h-[18px] w-[18px]"
                                strokeWidth={2}
                              />
                            ) : firmaSeguroProcessFailed ? (
                              <XCircle
                                className="h-[18px] w-[18px]"
                                strokeWidth={2}
                              />
                            ) : pendingFirmaSeguroDispatch || firmaSeguroProcessSent || !firmaSeguroSigningIdentityReady ? (
                              <Clock3
                                className="h-[18px] w-[18px]"
                                strokeWidth={2}
                              />
                            ) : (
                              <Check
                                className="h-[18px] w-[18px]"
                                strokeWidth={2.2}
                              />
                            )}
                            {pendingFirmaSeguroDispatch
                              ? pendingFirmaSeguroDispatch.failureReason === "PROVIDER_INSUFFICIENT_BALANCE" ? "FirmaSeguro sin saldo" : pendingFirmaSeguroDispatch.status === "PREPARING" ? "Contrato preparado" : "Envío por confirmar"
                              : firmaSeguroRequiresFirstPaymentDateReissue
                              ? "Nueva firma requerida"
                              : firmaSeguroProcessSigned
                                ? "Contrato firmado"
                                : firmaSeguroProcessFailed
                                ? "Error de firma"
                                : firmaSeguroProcessSent
                                  ? "Cliente firmando"
                                  : !firmaSeguroSigningIdentityReady
                                    ? firmaSeguroIdentityReadiness.status === "loading" || firmaSeguroIdentityReadiness.status === "idle"
                                      ? "Comprobando datos para firma"
                                      : "Datos para firma pendientes"
                                  : contratoListo && firmaSeguroDocumentsReady
                                    ? "Expediente listo"
                                    : "Expediente incompleto"}
                          </span>
                          {firmaSeguroProcessExists ? (
                            <button
                              type="button"
                              className="fp-step3-firma-refresh"
                              onClick={() => void refreshFirmaSeguroDraftProcess()}
                              disabled={firmaSeguroRefreshing || firmaSeguroSubmitting || firmaSeguroImeiCorrecting || signedTermsCorrectionBusy}
                              aria-label="Actualizar estado de firma"
                              title="Actualizar estado de firma"
                              aria-busy={firmaSeguroRefreshing}
                            >
                              <RefreshCw className={`h-[18px] w-[18px]${firmaSeguroRefreshing ? " animate-spin" : ""}`} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>

                        <button
                          type="button"
                          className="fp-step3-firma-primary"
                          onClick={() => void (pendingFirmaSeguroDispatch && !pendingFirmaSeguroDispatch.canResume ? refreshFirmaSeguroDraftProcess() : handleFirmaSeguroStepReady())}
                          disabled={
                            (!(pendingFirmaSeguroDispatch && !pendingFirmaSeguroDispatch.canResume) && ((!draftId &&
                              (!contratoListo || !firmaSeguroDocumentsReady)) ||
                            firmaSeguroProcessSent ||
                            !firmaSeguroSigningIdentityReady ||
                            !legacyAuthorizationCanProceed ||
                            firmaSeguroImeiCorrecting)) || creating || firmaSeguroSubmitting || firmaSeguroRefreshing
                          }
                          aria-busy={creating || firmaSeguroSubmitting}
                        >
                          {creating || firmaSeguroSubmitting ? (
                            <LoaderCircle
                              className="h-[18px] w-[18px] animate-spin"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          ) : (
                            <FileText
                              className="h-[18px] w-[18px]"
                              strokeWidth={2}
                              aria-hidden="true"
                            />
                          )}
                          {creating || firmaSeguroSubmitting
                            ? "Enviando…"
                            : pendingFirmaSeguroDispatch
                              ? pendingFirmaSeguroDispatch.canResume ? "Continuar el mismo envío" : "Consultar estado del envío"
                              : firmaSeguroRequiresFirstPaymentDateReissue
                              ? "REENVIAR CON FECHA ACTUALIZADA"
                              : firmaSeguroProcessSigned
                                ? "FIRMA CONFIRMADA"
                              : firmaSeguroProcessFailed
                                ? "REINTENTAR ENVÍO"
                                : firmaSeguroProcessSent
                                  ? "EXPEDIENTE ENVIADO"
                                  : "ENVIAR CONTRATO A FIRMASEGURO"}
                        </button>
                      </div>

                      {dataCreditoFullNameOnly && draftId && !firmaSeguroSigningIdentityReady &&
                      (firmaSeguroIdentityReadiness.status === "review" || firmaSeguroIdentityReviewDraftId === draftId) ? (
                        <FirmaSeguroIdentityReview key={`${draftId}:${dataCreditoAssessmentId}:${veriffValidation?.id}`}
                          canAdmin={canSeeInternalPricing} draftId={draftId} fullName={getDataCreditoClientDisplayName(dataCreditoApproval)}
                          documentNumber={clienteDocumento} validationId={veriffValidation?.id || 0} veriffApproved={veriffApproved}
                          onSaved={(message) => {
                            setFirmaSeguroIdentityReviewDraftId(null);
                            setNotice({ text: message, tone: "emerald" });
                            firmaSeguroIdentityReadiness.retry();
                          }} />
                      ) : firmaSeguroRequiresIdentityReadiness && !firmaSeguroSigningIdentityReady ? (
                        <div className="fp-step3-firma-message is-pending" role="status">
                          <p>{firmaSeguroIdentityReadiness.message || "Comprobando la identidad verificada para firma…"}</p>
                          {firmaSeguroIdentityReadiness.status === "error" || firmaSeguroIdentityReadiness.status === "blocked" ? (
                            <Button type="button" variant="secondary" onClick={firmaSeguroIdentityReadiness.retry}>Reintentar comprobación</Button>
                          ) : null}
                        </div>
                      ) : null}

                      {pendingFirmaSeguroDispatch ? null : firmaSeguroRequiresFirstPaymentDateReissue ? (
                        <p
                          className="fp-step3-firma-message is-pending"
                          role="status"
                        >
                          El calendario cambio antes de activar el credito. El
                          documento anterior se conservara y el cliente debe
                          firmar uno nuevo con primer pago el{" "}
                          {fechaPrimerPagoLabel}.
                        </p>
                      ) : firmaSeguroProcessSigned ? (
                        <p
                          className="fp-step3-firma-message is-success"
                          role="status"
                        >
                          Firma confirmada.
                        </p>
                      ) : firmaSeguroProcessFailed ? (
                        <p
                          className="fp-step3-firma-message is-error"
                          role="alert"
                        >
                          {firmaSeguroProcessIssue}
                        </p>
                      ) : firmaSeguroProcessSent ? (
                        <p
                          className="fp-step3-firma-message is-pending"
                          role="status"
                        >
                          Esperando la confirmación de FirmaSeguro.
                        </p>
                      ) : null}
                    </section>
                  ) : null}

                  {canSeeInternalPricing &&
                  iphoneFactory &&
                  draftId &&
                  firmaSeguroProcessFailed ? (
                    <section
                      className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-5 py-5"
                      data-testid="firmaseguro-failed-imei-correction"
                    >
                      <div className="flex items-start gap-3">
                        <span
                          className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-amber-200 bg-white text-amber-700"
                          aria-hidden="true"
                        >
                          <History className="h-5 w-5" strokeWidth={1.8} />
                        </span>
                        <div>
                          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-800">
                            Control exclusivo FINSER PAY
                          </p>
                          <h4 className="mt-1 text-lg font-black text-slate-950">
                            Corregir IMEI y preparar contrato nuevo
                          </h4>
                          <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-700">
                            FirmaSeguro no completó el intento actual. Si el IMEI fue
                            digitado mal, esta acción conserva el proceso fallido como
                            histórico, corrige la solicitud y permite enviar un contrato
                            nuevo. Los procesos que aún estén activos no se pueden reemplazar.
                          </p>
                        </div>
                      </div>

                      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(220px,0.65fr)_minmax(320px,1.35fr)_auto] lg:items-end">
                        <div>
                          <label className="mb-2 block text-sm font-semibold text-slate-800">
                            IMEI correcto
                          </label>
                          <input
                            value={firmaSeguroImeiCorrectionValue}
                            onChange={(event) =>
                              setFirmaSeguroImeiCorrectionValue(event.target.value)
                            }
                            inputMode="numeric"
                            placeholder="15 números"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </div>
                        <div>
                          <label className="mb-2 block text-sm font-semibold text-slate-800">
                            Motivo de la corrección
                          </label>
                          <input
                            value={firmaSeguroImeiCorrectionReason}
                            onChange={(event) =>
                              setFirmaSeguroImeiCorrectionReason(event.target.value.slice(0, 240))
                            }
                            minLength={5}
                            maxLength={240}
                            placeholder="Ej. IMEI digitado incorrectamente antes del envío"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void correctFirmaSeguroImei()}
                          disabled={
                            firmaSeguroImeiCorrecting ||
                            firmaSeguroSubmitting ||
                            firmaSeguroRefreshing
                          }
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#161a1b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {firmaSeguroImeiCorrecting ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" strokeWidth={2} />
                          ) : (
                            <RotateCcw className="h-4 w-4" strokeWidth={2} />
                          )}
                          {firmaSeguroImeiCorrecting
                            ? "Corrigiendo..."
                            : "Corregir y preparar contrato"}
                        </button>
                      </div>
                    </section>
                  ) : null}

                  <div className="hidden">
                    <div className="space-y-4">
                      <div className="rounded-[24px] border border-[#d9e7ea] bg-[#f8fbfd] px-5 py-5">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Evidencia anexada desde identidad
                        </p>
                        <div className="mt-4 grid gap-3 sm:grid-cols-2">
                          <div className="rounded-[18px] border border-slate-200 bg-white p-3">
                            {contratoFotoDataUrl ? (
                              <img
                                src={contratoFotoDataUrl}
                                alt="Selfie del cliente"
                                className="h-36 w-full rounded-2xl object-cover"
                              />
                            ) : (
                              <div className="flex h-36 items-center justify-center rounded-2xl bg-slate-50 text-sm text-slate-500">
                                Selfie pendiente
                              </div>
                            )}
                            <p className="mt-3 text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                              Selfie
                            </p>
                          </div>

                          <div className="rounded-[18px] border border-slate-200 bg-white p-3">
                            {contratoFirmaDataUrl ? (
                              <img
                                src={contratoFirmaDataUrl}
                                alt="Firma digital"
                                className="h-36 w-full rounded-2xl object-contain"
                              />
                            ) : (
                              <div className="flex h-36 items-center justify-center rounded-2xl bg-slate-50 text-sm text-slate-500">
                                Firma pendiente
                              </div>
                            )}
                            <p className="mt-3 text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                              Firma
                            </p>
                          </div>

                          <div className="rounded-[18px] border border-slate-200 bg-white p-3">
                            {contratoCedulaFrenteDataUrl ? (
                              <img
                                src={contratoCedulaFrenteDataUrl}
                                alt="Cedula frente"
                                className="h-36 w-full rounded-2xl object-contain"
                              />
                            ) : (
                              <div className="flex h-36 items-center justify-center rounded-2xl bg-slate-50 text-sm text-slate-500">
                                Frente pendiente
                              </div>
                            )}
                            <p className="mt-3 text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                              Cedula frente
                            </p>
                          </div>

                          <div className="rounded-[18px] border border-slate-200 bg-white p-3">
                            {contratoCedulaRespaldoDataUrl ? (
                              <img
                                src={contratoCedulaRespaldoDataUrl}
                                alt="Cedula respaldo"
                                className="h-36 w-full rounded-2xl object-contain"
                              />
                            ) : (
                              <div className="flex h-36 items-center justify-center rounded-2xl bg-slate-50 text-sm text-slate-500">
                                Respaldo pendiente
                              </div>
                            )}
                            <p className="mt-3 text-xs font-semibold uppercase tracking-[0.16em] text-slate-500">
                              Cedula respaldo
                            </p>
                          </div>

                        </div>
                      </div>

                      <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Checklist documental
                        </p>
                        <div className="mt-4 space-y-3">
                          {[
                            {
                              id: "contrato-aceptado-step4",
                              checked: contratoAceptado,
                              onChange: setContratoAceptado,
                              label: "Contrato principal aceptado",
                            },
                            {
                              id: "pagare-aceptado-step4",
                              checked: pagareAceptado,
                              onChange: setPagareAceptado,
                              label: "Pagare aceptado",
                            },
                            {
                              id: "carta-aceptada-step4",
                              checked: cartaAceptada,
                              onChange: setCartaAceptada,
                              label: "Carta de instrucciones aceptada",
                            },
                          ].map((item) => (
                            <label
                              key={item.id}
                              htmlFor={item.id}
                              className="flex items-start gap-3 rounded-[20px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-3 text-sm leading-6 text-slate-700"
                            >
                              <input
                                id={item.id}
                                type="checkbox"
                                checked={item.checked}
                                onChange={(event) => item.onChange(event.target.checked)}
                                className="mt-1 h-4 w-4 rounded border-slate-300 text-slate-950 focus:ring-slate-300"
                              />
                              <span>{item.label}</span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <div className="rounded-[24px] border border-emerald-200 bg-[#f2fbf7] px-5 py-5">
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#0f766e]">
                              FirmaSeguro
                            </p>
                            <h4 className="mt-2 text-xl font-black tracking-tight text-slate-950">
                              Expediente digital
                            </h4>
                          </div>
                          <button
                            type="button"
                            onClick={() => void (pendingFirmaSeguroDispatch && !pendingFirmaSeguroDispatch.canResume ? refreshFirmaSeguroDraftProcess() : handleFirmaSeguroStepReady())}
                            disabled={
                              !stepDocumentosReady ||
                              !legacyAuthorizationCanProceed ||
                              creating ||
                              firmaSeguroSubmitting
                            }
                            className="rounded-2xl bg-[#145a5a] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a] disabled:cursor-not-allowed disabled:opacity-70"
                          >
                            {pendingFirmaSeguroDispatch
                              ? pendingFirmaSeguroDispatch.canResume ? "Continuar el mismo envío" : "Consultar estado del envío"
                              : firmaSeguroProcessSent
                              ? "FirmaSeguro enviado"
                              : firmaSeguroProcessFailed
                                ? "Reintentar FirmaSeguro"
                              : "Listo, enviar FirmaSeguro"}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-4">
                      {contractPreviewNode}
                      <div className="grid gap-4">{legalDocumentationStepContent}</div>
                    </div>
                  </div>
                </div>
              )}

              {wizardStep === 5 && (
                <div
                  className={[
                    "fp-factory-stage fp-delivery-stage",
                    stepFourStyles.stage,
                  ].join(" ")}
                >
                  <Card className={stepFourStyles.mainCard}>
                  <div className={stepFourStyles.heading}>
                    <div className={stepFourStyles.headingCopy}>
                      <h3>Entrega del equipo</h3>
                      <p>Completa los pasos para finalizar el crédito.</p>
                    </div>
                    <div className={stepFourStyles.statusGroup}>
                      <span className={[stepFourStyles.contractStatus, !firmaSeguroProcessSigned ? stepFourStyles.contractPending : ""].join(" ")} role="status">
                        <span aria-hidden="true" />
                        <span>
                          <strong>{firmaSeguroProcessSigned ? "Contrato firmado" : "Contrato pendiente de firma"}</strong>
                          {firmaSeguroProcessSigned && !deliveryEnrollmentReady ? iphoneFactory ? " · Esperando confirmación del analista" : " · Esperando confirmación del enrolamiento" : null}
                        </span>
                      </span>
                    <StatusPill
                      className={stepFourStyles.headerStatus}
                      tone={
                        creditClosureReady
                          ? "positive"
                          : iphoneEvidencePersistenceError
                            ? "danger"
                            : "warning"
                      }
                      role="status"
                      aria-live="polite"
                      title={creditClosureReady ? undefined : creditClosurePendingMessage}
                    >
                      {creditClosureReady
                        ? "Listo para finalizar"
                        : !deliveryEvidenceUnlocked
                          ? "Pendiente de enrolamiento"
                          : iphoneEvidencePersistenceError
                            ? "Error al guardar"
                            : iphoneEvidencePersistencePending
                              ? "Guardando evidencias"
                              : !evidenceFinalizationReady
                                ? "Pendiente de evidencias"
                                : "Pendiente de validación"}
                    </StatusPill>
                    </div>
                  </div>

                    <section
                      className={stepFourStyles.saleSummary}
                      aria-label="Resumen de la venta"
                    >
                      <span className={stepFourStyles.deviceIcon} aria-hidden="true">
                        <NextImage
                          src={iphoneFactory ? "/assets/dashboard/apple.svg" : "/assets/dashboard/android.svg"}
                          width={34}
                          height={34}
                          alt=""
                        />
                      </span>
                      <div className={stepFourStyles.saleData}>
                        <div>
                          <strong>{creditRemissionData.referenciaEquipo || "Equipo sin seleccionar"}</strong>
                        </div>
                        <div>
                          <span>Cliente</span>
                          <strong>{creditRemissionData.clienteNombre || "Cliente sin registrar"}</strong>
                        </div>
                        <div>
                          <span>Número de solicitud</span>
                          <strong>
                            {draftId
                              ? `SOL-${String(draftId).padStart(6, "0")}`
                              : "En guardado"}
                          </strong>
                        </div>
                      </div>
                      <details className={stepFourStyles.details}>
                        <summary>
                          Ver detalles
                          <ArrowRight aria-hidden="true" />
                        </summary>
                        <div className={stepFourStyles.detailsPanel}>
                          <div>
                            <span>Cédula</span>
                            <strong>
                              {String(creditRemissionData.clienteDocumento || "").replace(/\D/g, "") || "Sin registrar"}
                            </strong>
                          </div>
                          <div>
                            <span>IMEI</span>
                            <strong>{String(imei || "").replace(/\D/g, "") || "Sin registrar"}</strong>
                          </div>
                          <div><span>Teléfono</span><strong>{clienteTelefono || "Sin registrar"}</strong></div>
                          <div><span>Correo</span><strong>{clienteCorreo || "Sin registrar"}</strong></div>
                          <div><span>Valor de venta</span><strong>{currency(creditRemissionData.valorVenta)}</strong></div>
                          <div><span>Cuota inicial</span><strong>{currency(creditRemissionData.valorInicial)}</strong></div>
                          <div><span>Número de cuotas</span><strong>{creditRemissionData.numeroCuotas}</strong></div>
                          <div>
                            <span>Valor cuota</span>
                            <strong>{currency(creditRemissionData.valorCuota)}</strong>
                          </div>
                        </div>
                      </details>
                    </section>

                    <div
                      className={[
                        stepFourStyles.workflow,
                        deliveryEvidenceUnlocked ? stepFourStyles.workflowUnlocked : "",
                      ].join(" ")}
                      aria-label="Flujo de enrolamiento y entrega"
                    >
                      <div className={stepFourStyles.workflowItem}>
                        <span
                          className={[
                            stepFourStyles.stepMarker,
                          ].join(" ")}
                          aria-hidden="true"
                        >
                          1
                        </span>
                        <CreditRemissionNote
                          clienteNombre={creditRemissionData.clienteNombre}
                          clienteDocumento={creditRemissionData.clienteDocumento}
                          referenciaEquipo={creditRemissionData.referenciaEquipo}
                          valorVenta={creditRemissionData.valorVenta}
                          valorInicial={creditRemissionData.valorInicial}
                          numeroCuotas={creditRemissionData.numeroCuotas}
                          valorCuota={creditRemissionData.valorCuota}
                          fechaPrimerPago={creditRemissionData.fechaPrimerPago}
                          frecuenciaPago={creditRemissionData.frecuenciaPago}
                          versionKey={creditRemissionVersionKey}
                          autoOpen={false}
                          ready={creditRemissionReady}
                          verifyCurrentVersion={verifyCurrentRemissionVersion}
                        />
                      </div>

                      <div className={stepFourStyles.workflowItem}>
                        <span
                          className={[
                            stepFourStyles.stepMarker,
                            deliveryEnrollmentReady
                              ? stepFourStyles.stepMarkerComplete
                              : stepFourStyles.stepMarkerActive,
                          ].join(" ")}
                          aria-hidden="true"
                        >
                          {deliveryEnrollmentReady ? (
                            <Check strokeWidth={2.5} />
                          ) : (
                            2
                          )}
                        </span>
                        <article
                          className={[
                            stepFourStyles.flowCard,
                            deliveryEnrollmentReady
                              ? stepFourStyles.flowCardComplete
                              : stepFourStyles.flowCardActive,
                          ].join(" ")}
                          role="status"
                          aria-live="polite"
                        >
                          <div className={stepFourStyles.flowCardHeading}>
                            <span className={stepFourStyles.flowIcon} aria-hidden="true">
                              {deliveryEnrollmentReady ? (
                                <ShieldCheck strokeWidth={1.8} />
                              ) : (
                                <Clock3 strokeWidth={1.8} />
                              )}
                            </span>
                            <div>
                              <h4>2. Enrolamiento</h4>
                              <p>
                                {iphoneFactory
                                  ? deliveryEnrollmentReady
                                    ? "Enrolamiento confirmado por el analista."
                                    : "Esperando confirmación del analista."
                                  : androidEnrollmentReady
                                    ? "Enrolamiento automático completado."
                                    : androidEnrollment.message ||
                                      "Preparando el enrolamiento automático."}
                              </p>
                              {iphoneFactory && iphoneEnrollmentReview ? (
                                <p>
                                  {iphoneEnrollmentReview.analystName} ·{" "}
                                  {dateTime(iphoneEnrollmentReview.approvedAt)}
                                </p>
                              ) : null}
                            </div>
                          </div>

                          {iphoneFactory ? (
                            <>
                            <span
                              className={[
                                stepFourStyles.statePill,
                                deliveryEnrollmentReady
                                  ? stepFourStyles.statePillComplete
                                  : stepFourStyles.statePillProgress,
                              ].join(" ")}
                            >
                              {deliveryEnrollmentReady ? (
                                <Check aria-hidden="true" />
                              ) : (
                                <Clock3 aria-hidden="true" />
                              )}
                              {deliveryEnrollmentReady ? "Completado" : "En proceso"}
                            </span>
                            {createClientMode && (canSeeInternalPricing || (!canAdmin && initialSeller)) && <CreditEnrollmentRequest
                              key={`${canSeeInternalPricing ? "central" : initialSeller?.id}:${initialSession.id}:${draftId}:${clienteDocumento}:${imeiDigits}`}
                              draftId={draftId}
                              contextKey={`${initialSession.id}:${initialSeller?.id || "central"}:${initialSession.sedeId}:${draftId}:${clienteDocumento}:${imeiDigits}`}
                              mode={canSeeInternalPricing ? "attention" : "seller"}
                              ready={stepIdentityContractReady && firmaSeguroProcessSigned && equipmentImeiConfirmed}
                              approved={deliveryEnrollmentReady}
                              disabled={draftResumeHydrating || draftResumeLoadFailed || draftStatus === "loading" || draftStatus === "saving" || creating || Boolean(completedCredit) || firmaSeguroSubmitting || signedTermsCorrectionBusy || wizardStepTransitioning}
                              onBusyChange={setEnrollmentRequestBusy}
                              beforeCreate={async () => {
                                const expectedId = draftId;
                                const expectedDocument = currentDraftDocumentRef.current;
                                const expectedImei = currentEquipmentImeiRef.current;
                                if (!expectedId || !stepIdentityContractReady || !firmaSeguroProcessSigned || !equipmentImeiConfirmed || draftResumeHydrating || draftResumeLoadFailed || creating || completedCredit) {
                                  throw new Error("Completa y guarda este crédito antes de solicitar el enrolamiento.");
                                }
                                setDraftStatus("saving");
                                try {
                                  const savedId = await saveCurrentDraft(5);
                                  if (savedId !== expectedId || currentEquipmentDraftIdRef.current !== expectedId || currentDraftDocumentRef.current !== expectedDocument || currentEquipmentImeiRef.current !== expectedImei) {
                                    throw new Error("La solicitud, la cédula o el IMEI cambiaron durante el guardado. Revisa el crédito actual.");
                                  }
                                  return savedId;
                                } catch (failure) {
                                  setDraftStatus("error");
                                  setDraftErrorMessage(failure instanceof Error ? failure.message : "No se pudo guardar la solicitud.");
                                  throw failure;
                                }
                              }}
                            />}
                            </>
                          ) : (
                            <div className={stepFourStyles.androidActions}>
                              {androidEnrollment.status === "error" ? (
                                <button
                                  type="button"
                                  onClick={() => void enrollDeviceBeforeFinalize()}
                                  disabled={enrollingDelivery || validatingDelivery}
                                >
                                  Reintentar enrolamiento
                                </button>
                              ) : null}
                              <button
                                type="button"
                                onClick={() => void validateDeliveryBeforeFinalize()}
                                disabled={
                                  !androidEnrollmentReady ||
                                  validatingDelivery ||
                                  enrollingDelivery ||
                                  entregaSinVerificacionAutorizada
                                }
                              >
                                {entregaSinVerificacionAutorizada
                                  ? "Validación no requerida"
                                  : validatingDelivery
                                    ? "Validando entrega…"
                                    : "Validar entrega"}
                              </button>
                              <details className={stepFourStyles.androidDetail}>
                                <summary>{deliveryStatusLabel}</summary>
                                <p>{deliveryStatusDetail}</p>
                                                        </details>
                            </div>
                          )}
                        </article>
                      </div>

                      <div className={stepFourStyles.workflowItem}>
                        <span
                          className={[
                            stepFourStyles.stepMarker,
                            evidenceFinalizationReady
                              ? stepFourStyles.stepMarkerComplete
                              : deliveryEvidenceUnlocked
                                ? stepFourStyles.stepMarkerActive
                                : "",
                          ].join(" ")}
                          aria-hidden="true"
                        >
                          {evidenceFinalizationReady ? (
                            <Check strokeWidth={2.5} />
                          ) : (
                            3
                          )}
                        </span>
                        <article
                          className={[
                            stepFourStyles.flowCard,
                            !deliveryEvidenceUnlocked
                              ? stepFourStyles.flowCardLocked
                              : evidenceFinalizationReady
                                ? stepFourStyles.flowCardComplete
                                : stepFourStyles.flowCardActive,
                          ].join(" ")}
                          aria-disabled={!deliveryEvidenceUnlocked || undefined}
                        >
                          <div className={stepFourStyles.flowCardHeading}>
                            <span className={stepFourStyles.flowIcon} aria-hidden="true">
                              {deliveryEvidenceUnlocked ? (
                                <Camera strokeWidth={1.8} />
                              ) : (
                                <LockKeyhole strokeWidth={1.8} />
                              )}
                            </span>
                            <div>
                              <h4>3. Evidencias</h4>
                              <p>5 fotografías obligatorias.</p>
                              {!deliveryEvidenceUnlocked ? <p>Se habilitan después del enrolamiento.</p> : null}
                            </div>
                          </div>
                          <span
                            className={[
                              stepFourStyles.statePill,
                              evidenceFinalizationReady
                                ? stepFourStyles.statePillComplete
                                : deliveryEvidenceUnlocked
                                  ? stepFourStyles.statePillProgress
                                  : "",
                            ].join(" ")}
                          >
                            {!deliveryEvidenceUnlocked ? (
                              <LockKeyhole aria-hidden="true" />
                            ) : evidenceFinalizationReady ? (
                              <Check aria-hidden="true" />
                            ) : iphoneEvidencePersistenceError ? (
                              <AlertCircle aria-hidden="true" />
                            ) : (
                              <Camera aria-hidden="true" />
                            )}
                            {!deliveryEvidenceUnlocked
                              ? "Bloqueado"
                              : evidenceFinalizationReady
                                ? "COMPLETADO"
                                : iphoneEvidencePersistenceError
                                  ? "ERROR AL GUARDAR"
                                  : iphoneEvidencePersistencePending &&
                                      iphoneEvidenceCount > 0
                                    ? "GUARDANDO"
                                    : `${iphoneEvidenceCount} DE 5`}
                          </span>
                        </article>
                      </div>
                    </div>

                    {deliveryEvidenceUnlocked ? (
                      <section id="delivery-evidence-upload" className={stepFourStyles.evidencePanel}>
                        <div className={stepFourStyles.evidenceHeader}>
                          <div>
                            <h4 className="mt-2 text-xl font-black text-slate-950">
                              Carga las cinco evidencias
                            </h4>
                          </div>
                          <span
                            className={[
                              "inline-flex rounded-full border px-3 py-2 text-xs font-semibold",
                              evidenceFinalizationReady
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : iphoneEvidencePersistenceError
                                  ? "border-red-200 bg-red-50 text-red-700"
                                  : "border-amber-200 bg-amber-50 text-amber-700",
                            ].join(" ")}
                          >
                            {iphoneEvidencePersistencePending && iphoneEvidenceCount > 0
                              ? `${iphoneEvidenceCount} de 5 seleccionadas · Guardando`
                              : iphoneEvidencePersistenceError
                                ? `${iphoneEvidenceCount} de 5 · Error al guardar`
                                : iphoneClosurePersisted
                                  ? `${iphoneEvidenceCount} de 5 cargadas`
                                  : `${iphoneEvidenceCount} de 5 seleccionadas`}
                          </span>
                        </div>

                        {!deliveryEvidenceUnlocked ? (
                          <div className="mt-4 flex items-center gap-2 rounded-md border border-slate-200 bg-[#f7f7f4] px-4 py-3 text-sm text-slate-600">
                            <LockKeyhole className="h-4 w-4" strokeWidth={1.8} />
                            {iphoneFactory
                              ? "El especialista debe confirmar ENROLADO CORRECTAMENTE para habilitar las evidencias."
                              : "Espera a que termine la inscripcion automatica para habilitar las evidencias."}
                          </div>
                        ) : null}

                        <div className={stepFourStyles.evidenceGrid}>
                          <DeliveryEvidenceCard
                            index={1}
                            disabled={!deliveryEvidenceUnlocked}
                            persisted={iphoneClosurePersisted}
                            title="Cédula frontal"
                            description="La cara frontal debe quedar completa, enfocada y con los datos legibles."
                            metaLabel={
                              contratoCedulaFrenteAudit
                                ? "Capturada: " +
                                  evidenceAuditTime(contratoCedulaFrenteAudit.capturedAt) +
                                  " | Origen: " +
                                  (contratoCedulaFrenteAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo")
                                : `Obligatoria para cerrar el credito ${iphoneFactory ? "iPhone" : "Android"}.`
                            }
                            value={contratoCedulaFrenteDataUrl}
                            tone="amber"
                            previewFit="contain"
                            onOpenCamera={() => setCameraSlot("cedula-frente")}
                            onRemove={() => {
                              setContratoCedulaFrenteDataUrl("");
                              setContratoCedulaFrenteAudit(null);
                            }}
                            onFileChange={(event) =>
                              void captureContractPhoto(
                                event,
                                setContratoCedulaFrenteDataUrl,
                                "Frente de la cedula cargado correctamente.",
                                setContratoCedulaFrenteAudit,
                                "document"
                              )
                            }
                          />
                          <DeliveryEvidenceCard
                            index={2}
                            disabled={!deliveryEvidenceUnlocked}
                            persisted={iphoneClosurePersisted}
                            title="Cédula posterior"
                            description="La cara posterior debe quedar completa, enfocada y con los datos legibles."
                            metaLabel={
                              contratoCedulaRespaldoAudit
                                ? "Capturada: " +
                                  evidenceAuditTime(contratoCedulaRespaldoAudit.capturedAt) +
                                  " | Origen: " +
                                  (contratoCedulaRespaldoAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo")
                                : `Obligatoria para cerrar el credito ${iphoneFactory ? "iPhone" : "Android"}.`
                            }
                            value={contratoCedulaRespaldoDataUrl}
                            tone="amber"
                            previewFit="contain"
                            onOpenCamera={() => setCameraSlot("cedula-respaldo")}
                            onRemove={() => {
                              setContratoCedulaRespaldoDataUrl("");
                              setContratoCedulaRespaldoAudit(null);
                            }}
                            onFileChange={(event) =>
                              void captureContractPhoto(
                                event,
                                setContratoCedulaRespaldoDataUrl,
                                "Posterior de la cedula cargado correctamente.",
                                setContratoCedulaRespaldoAudit,
                                "document"
                              )
                            }
                          />
                          <DeliveryEvidenceCard
                            index={3}
                            disabled={!deliveryEvidenceUnlocked}
                            persisted={iphoneClosurePersisted}
                            title="Selfie con cédula"
                            description="Deben verse claramente el rostro del cliente y la cedula sostenida en su mano."
                            metaLabel={
                              iphoneSelfieCedulaAudit
                                ? "Capturada: " +
                                  evidenceAuditTime(iphoneSelfieCedulaAudit.capturedAt) +
                                  " | Origen: " +
                                  (iphoneSelfieCedulaAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo")
                                : `Obligatoria para cerrar el credito ${iphoneFactory ? "iPhone" : "Android"}.`
                            }
                            value={iphoneSelfieCedulaDataUrl}
                            tone="slate"
                            previewFit="contain"
                            onOpenCamera={() => setCameraSlot("selfie-cedula")}
                            onRemove={() => {
                              setIphoneSelfieCedulaDataUrl("");
                              setIphoneSelfieCedulaAudit(null);
                            }}
                            onFileChange={(event) =>
                              void captureContractPhoto(
                                event,
                                setIphoneSelfieCedulaDataUrl,
                                "Selfie con la cedula en mano cargada correctamente.",
                                setIphoneSelfieCedulaAudit,
                                "default"
                              )
                            }
                          />
                          <DeliveryEvidenceCard
                            index={4}
                            disabled={!deliveryEvidenceUnlocked}
                            persisted={iphoneClosurePersisted}
                            title="Foto de entrega"
                            description={`Debe mostrar el ${iphoneFactory ? "iPhone" : "equipo Android"} entregado al cliente y permitir identificar el equipo.`}
                            metaLabel={
                              fotoEntregaAudit
                                ? "Capturada: " +
                                  evidenceAuditTime(fotoEntregaAudit.capturedAt) +
                                  " | Origen: " +
                                  (fotoEntregaAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo")
                                : `Obligatoria para cerrar el credito ${iphoneFactory ? "iPhone" : "Android"}.`
                            }
                            value={fotoEntregaDataUrl}
                            tone="slate"
                            onOpenCamera={() => setCameraSlot("foto-entrega")}
                            onRemove={() => {
                              setFotoEntregaDataUrl("");
                              setFotoEntregaAudit(null);
                            }}
                            onFileChange={(event) =>
                              void captureContractPhoto(
                                event,
                                setFotoEntregaDataUrl,
                                "Foto de entrega cargada correctamente.",
                                setFotoEntregaAudit,
                                "delivery"
                              )
                            }
                          />
                          <DeliveryEvidenceCard
                            index={5}
                            disabled={!deliveryEvidenceUnlocked}
                            persisted={iphoneClosurePersisted}
                            title="Foto de remisión"
                            description="La remision debe verse completa, enfocada y con sus datos legibles."
                            metaLabel={
                              fotoRemisionAudit
                                ? "Capturada: " +
                                  evidenceAuditTime(fotoRemisionAudit.capturedAt) +
                                  " | Origen: " +
                                  (fotoRemisionAudit.source === "camera"
                                    ? "Camara"
                                    : "Archivo")
                                : `Obligatoria para cerrar el credito ${iphoneFactory ? "iPhone" : "Android"}.`
                            }
                            value={fotoRemisionDataUrl}
                            tone="amber"
                            previewFit="contain"
                            onOpenCamera={() => setCameraSlot("foto-remision")}
                            onRemove={() => {
                              setFotoRemisionDataUrl("");
                              setFotoRemisionAudit(null);
                            }}
                            onFileChange={(event) =>
                              void captureContractPhoto(
                                event,
                                setFotoRemisionDataUrl,
                                "Foto de remision cargada correctamente.",
                                setFotoRemisionAudit,
                                "remission"
                              )
                            }
                          />
                        </div>
                      </section>
                    ) : null}
                  {legacyAllowed && canSeeInternalPricing && draftId && firmaSeguroProcessSigned ? (
                    <details className={stepFourStyles.adminTools} open>
                      <summary>
                        <Settings aria-hidden="true" />
                        <strong>Herramientas de administración</strong>
                        <span className={stepFourStyles.adminBadge}>Solo FINSER PAY</span>
                        <ChevronDown className={stepFourStyles.disclosureArrow} aria-hidden="true" />
                      </summary>
                      <div className={stepFourStyles.adminOptions}>
                  {canSeeInternalPricing &&
                  draftId &&
                  firmaSeguroProcessSigned ? (
                    <details className={stepFourStyles.adminOption} data-testid="signed-financial-correction">
                      <summary>
                        <SquarePen aria-hidden="true" />
                        <span><strong>Corregir valores del cierre</strong><small>Valor de venta, inicial y plazo.</small></span>
                        <ChevronRight className={stepFourStyles.disclosureArrow} aria-hidden="true" />
                      </summary>
                      <div className={stepFourStyles.correctionForm}>
                        <p className={stepFourStyles.correctionNotice}>El contrato firmado se conserva en el historial. La corrección exige una nueva firma y archiva la remisión anterior.</p>
                      <div className="mt-4 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                        <label className="block text-sm font-semibold text-slate-800">
                          <span className="mb-2 block">Valor de venta</span>
                          <input
                            value={currencyInputValue(signedTermsCorrectionSale)}
                            onChange={(event) =>
                              setSignedTermsCorrectionSale(
                                event.target.value.replace(/\D/g, "")
                              )
                            }
                            inputMode="numeric"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </label>
                        <label className="block text-sm font-semibold text-slate-800">
                          <span className="mb-2 block">Cuota inicial</span>
                          <input
                            value={currencyInputValue(signedTermsCorrectionInitial)}
                            onChange={(event) =>
                              setSignedTermsCorrectionInitial(
                                event.target.value.replace(/\D/g, "")
                              )
                            }
                            inputMode="numeric"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </label>
                        <label className="block text-sm font-semibold text-slate-800">
                          <span className="mb-2 block">Número de cuotas</span>
                          <select
                            value={signedTermsCorrectionInstallments}
                            onChange={(event) =>
                              setSignedTermsCorrectionInstallments(event.target.value)
                            }
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          >
                            {signedTermsCorrectionInstallmentOptions.map((option) => (
                              <option key={option} value={option}>
                                {option} cuotas
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className={stepFourStyles.calculatedCredit}>
                          <span className="block text-xs font-semibold text-slate-500">
                            Crédito calculado
                          </span>
                          <strong className="mt-1 block text-base text-slate-950">
                            {currency(signedTermsCorrectionFinancedAmount)}
                          </strong>
                          <small className="mt-1 block text-slate-500">
                            La política vigente valida la inicial y el plazo. La cuota y el primer
                            pago se recalculan en el servidor.
                          </small>
                        </div>
                      </div>

                      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(320px,1fr)_auto] lg:items-end">
                        <label className="block text-sm font-semibold text-slate-800">
                          <span className="mb-2 block">Motivo de la corrección</span>
                          <input
                            value={signedTermsCorrectionReason}
                            onChange={(event) =>
                              setSignedTermsCorrectionReason(
                                event.target.value.slice(0, 500)
                              )
                            }
                            minLength={5}
                            maxLength={500}
                            placeholder="Ej. Ajuste solicitado por el asesor antes del cierre"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => void correctSignedFinancialTerms()}
                          disabled={
                            signedTermsCorrectionBusy ||
                            creating ||
                            firmaSeguroImeiCorrecting ||
                            firmaSeguroSubmitting ||
                            firmaSeguroRefreshing
                          }
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#161a1b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {signedTermsCorrectionBusy ? (
                            <LoaderCircle
                              className="h-4 w-4 animate-spin"
                              strokeWidth={2}
                            />
                          ) : (
                            <RotateCcw className="h-4 w-4" strokeWidth={2} />
                          )}
                          {signedTermsCorrectionBusy
                            ? "Corrigiendo..."
                            : "Corregir y exigir nueva firma"}
                        </button>
                      </div>
                      </div>
                    </details>
                  ) : null}

                  {canSeeInternalPricing &&
                  iphoneFactory &&
                  draftId &&
                  firmaSeguroProcessSigned ? (
                    <details className={stepFourStyles.adminOption} data-testid="signed-imei-correction">
                      <summary>
                        <Smartphone aria-hidden="true" />
                        <span><strong>Corregir IMEI y volver a firmar</strong><small>Corrección del equipo.</small></span>
                        <ChevronRight className={stepFourStyles.disclosureArrow} aria-hidden="true" />
                      </summary>
                      <div className={stepFourStyles.correctionForm}>
                          <p className={stepFourStyles.correctionNotice}>
                            {iphoneEnrollmentReview ? (
                              <>
                                Esta solicitud ya tiene un enrolamiento aprobado. Al corregir el IMEI, la
                                firma y el enrolamiento actuales quedarán reemplazados y se conservarán como
                                históricos. La venta regresará a Identidad y firma; el cliente deberá firmar
                                un expediente nuevo, el especialista deberá aprobar nuevamente el
                                enrolamiento y las fotos activas de entrega y remisión se archivarán y limpiarán.
                              </>
                            ) : (
                              <>
                                Úsalo únicamente si el IMEI fue digitado mal. El PDF ya firmado no se modifica:
                                queda como histórico, la venta regresa a Identidad y firma y el cliente debe
                                firmar un expediente nuevo antes del enrolamiento.
                              </>
                            )}
                          </p>
                      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(220px,0.65fr)_minmax(320px,1.35fr)_auto] lg:items-end">
                        <div>
                          <label htmlFor="delivery-correct-imei" className="mb-2 block text-sm font-semibold text-slate-800">
                            IMEI correcto
                          </label>
                          <input
                            id="delivery-correct-imei"
                            value={firmaSeguroImeiCorrectionValue}
                            onChange={(event) =>
                              setFirmaSeguroImeiCorrectionValue(event.target.value.replace(/\D/g, ""))
                            }
                            inputMode="numeric"
                            pattern="[0-9]{15}"
                            aria-label="IMEI correcto"
                            aria-invalid={Boolean(firmaSeguroImeiCorrectionValue) && !/^\d{15}$/.test(firmaSeguroImeiCorrectionValue)}
                            placeholder="15 números"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </div>
                        <div>
                          <label htmlFor="delivery-correct-imei-reason" className="mb-2 block text-sm font-semibold text-slate-800">
                            Motivo de la corrección
                          </label>
                          <input
                            id="delivery-correct-imei-reason"
                            value={firmaSeguroImeiCorrectionReason}
                            onChange={(event) =>
                              setFirmaSeguroImeiCorrectionReason(event.target.value.slice(0, 240))
                            }
                            minLength={5}
                            maxLength={240}
                            placeholder="Ej. IMEI digitado incorrectamente antes de la firma"
                            className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-4 py-3 text-sm text-slate-950 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void correctFirmaSeguroImei()}
                          disabled={
                            firmaSeguroImeiCorrecting ||
                            creating ||
                            signedTermsCorrectionBusy ||
                            firmaSeguroSubmitting ||
                            firmaSeguroRefreshing
                          }
                          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#161a1b] px-5 py-3 text-sm font-semibold text-white transition hover:bg-black disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {firmaSeguroImeiCorrecting ? (
                            <LoaderCircle className="h-4 w-4 animate-spin" strokeWidth={2} />
                          ) : (
                            <RotateCcw className="h-4 w-4" strokeWidth={2} />
                          )}
                          {firmaSeguroImeiCorrecting
                            ? "Corrigiendo..."
                            : "Corregir y exigir nueva firma"}
                        </button>
                      </div>
                      </div>
                    </details>
                  ) : null}
                      </div>
                      <p className={stepFourStyles.adminHint}><Info aria-hidden="true" />Las correcciones requieren una nueva firma; se conserva el historial.</p>
                    </details>
                  ) : null}
                  </Card>
                </div>
              )}


              {false && wizardStep === 4 && (
                <div>
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="inline-flex rounded-full border border-[#e6d6bd] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#8a5a21]">
                        Paso 4
                      </div>
                      <h3 className="mt-3 text-2xl font-black tracking-tight text-slate-950">
                        Finalizar venta
                      </h3>
                      <p className="mt-2 text-sm leading-6 text-slate-600">
                        El cierre queda reservado para validar la entregabilidad del dispositivo con Zero Touch antes de crear el credito.
                      </p>
                    </div>
                    <div
                      className={[
                        "inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em]",
                        entregaValidada
                          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                          : "border-amber-200 bg-amber-50 text-amber-700",
                      ].join(" ")}
                    >
                      {entregaValidada ? "Lista para cierre" : "Pendiente validacion"}
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4 xl:grid-cols-2">
                    <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Resumen listo para validar
                      </p>
                      <div className="mt-4 space-y-2 text-sm text-slate-700">
                        <p><span className="font-semibold text-slate-950">Cliente:</span> {clienteNombre || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Documento:</span> {clienteDocumento || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Equipo:</span> {referenciaEquipo || "-"}</p>
                        <p><span className="font-semibold text-slate-950">IMEI:</span> {imei || "-"}</p>
                        {canSeeInternalPricing ? (
                          <p><span className="font-semibold text-slate-950">Total financiado:</span> {currency(saldoFinanciado)}</p>
                        ) : null}
                        <p><span className="font-semibold text-slate-950">{comercialEsCuotaPactada ? "Cuota pactada:" : "Cuota comercial:"}</span> {currency(valorCuota)}</p>
                        {canSeeInternalPricing ? (
                          <p><span className="font-semibold text-slate-950">{cuotaInternaLabel}:</span> {exactCurrency(valorCuotaExacta)}</p>
                        ) : null}
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#d9e6ea] bg-[#f8fdff] px-5 py-5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                        Validacion de entrega
                      </p>
                      <div className="mt-4 space-y-3 text-sm text-slate-700">
                        <p>
                          Primero inscribe el equipo en Zero Touch. Luego valida la entrega para confirmar si el dispositivo ya permite cerrar el credito.
                        </p>
                        <div
                          className={[
                            "rounded-2xl border px-4 py-4",
                            entregaValidada
                              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                              : deliveryValidation
                                ? "border-amber-200 bg-amber-50 text-amber-800"
                                : "border-slate-200 bg-white text-slate-600",
                          ].join(" ")}
                        >
                          <p className="text-[11px] font-semibold uppercase tracking-[0.18em]">
                            Estado actual
                          </p>
                          <p className="mt-2 text-xl font-black">
                            {deliveryStatusLabel}
                          </p>
                          <p className="mt-2 leading-6">
                            {deliveryStatusDetail}
                          </p>
                          {deliveryValidation && (
                            <div className="mt-3 space-y-1 text-xs">
                              <p>Estado remoto: {deliveryValidation?.deviceState || "-"}</p>
                              <p>Servicio: {deliveryValidation?.serviceDetails || "-"}</p>
                              <p>
                                Ultima revision: {dateTime(deliveryValidation?.checkedAt ?? null)}
                              </p>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap gap-3">
                          <button
                            type="button"
                            onClick={() => void enrollDeviceBeforeFinalize()}
                            disabled={
                              enrollingDelivery ||
                              validatingDelivery ||
                              entregaSinVerificacionAutorizada
                            }
                            className="rounded-2xl bg-[#145a5a] px-5 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a] disabled:opacity-70"
                          >
                            {entregaSinVerificacionAutorizada
                              ? "Inscripcion no requerida"
                              : enrollingDelivery
                                ? "Inscribiendo..."
                                : "Inscribir equipo"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void validateDeliveryBeforeFinalize()}
                            disabled={
                              validatingDelivery ||
                              enrollingDelivery ||
                              entregaSinVerificacionAutorizada
                            }
                            className="rounded-2xl border border-[#145a5a]/25 bg-white px-5 py-3 text-sm font-semibold text-[#145a5a] transition hover:bg-[#e9f7f4] disabled:opacity-70"
                          >
                            {entregaSinVerificacionAutorizada
                              ? "Verificacion no requerida"
                              : validatingDelivery
                                ? "Validando..."
                                : "Validar entrega"}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5 xl:col-span-2">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Flujo de cierre
                      </p>
                      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        {[
                          { label: "Cliente", ready: stepClienteReady },
                          { label: "Equipo", ready: stepEquipoReady },
                          { label: "Documentos", ready: stepDocumentosReady },
                          { label: "Entregable", ready: entregaValidada },
                        ].map(({ label, ready }) => (
                          <div
                            key={label}
                            className={[
                              "rounded-2xl border px-4 py-4 text-sm font-semibold",
                              ready
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : "border-amber-200 bg-amber-50 text-amber-700",
                            ].join(" ")}
                          >
                            {label}: {ready ? "OK" : "Pendiente"}
                          </div>
                        ))}
                      </div>

                      {!entregaValidada && !FLEXIBLE_WIZARD_FOR_TESTING && (
                        <div className="mt-5 rounded-[20px] border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-700">
                          El credito solo se puede finalizar cuando Zero Touch confirme que el equipo esta entregable.
                        </div>
                      )}
                    </div>

                    <div className="hidden xl:col-span-2">
                    <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Resumen del cliente
                      </p>
                      <div className="mt-4 space-y-2 text-sm text-slate-700">
                        <p><span className="font-semibold text-slate-950">Nombre:</span> {clienteNombre || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Cedula:</span> {clienteDocumento || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Telefono:</span> {clienteTelefono || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Direccion:</span> {clienteDireccion || "-"}</p>
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        {canSeeInternalPricing ? "Resumen financiero" : "Resumen comercial"}
                      </p>
                      <div className="mt-4 space-y-2 text-sm text-slate-700">
                        <p><span className="font-semibold text-slate-950">Equipo:</span> {referenciaEquipo || "-"}</p>
                        <p><span className="font-semibold text-slate-950">IMEI:</span> {imei || "-"}</p>
                        <p><span className="font-semibold text-slate-950">Total equipo:</span> {currency(valorTotalEquipoNumero)}</p>
                        <p><span className="font-semibold text-slate-950">Inicial:</span> {currency(cuotaInicialNumero)}</p>
                        {canSeeInternalPricing ? (
                          <p><span className="font-semibold text-slate-950">Total financiado:</span> {currency(saldoFinanciado)}</p>
                        ) : null}
                        <p><span className="font-semibold text-slate-950">{comercialEsCuotaPactada ? "Cuota pactada:" : "Cuota comercial:"}</span> {currency(valorCuota)}</p>
                        {canSeeInternalPricing ? (
                          <p><span className="font-semibold text-slate-950">{cuotaInternaLabel}:</span> {exactCurrency(valorCuotaExacta)}</p>
                        ) : null}
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)] xl:col-span-2">
                      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
                        Pagare digital
                      </p>
                      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
                        <p className="font-black text-slate-950">
                          PAGARE No. {pagarePreviewNumber}
                        </p>
                        <p className="mt-2">
                          Yo, <span className="font-semibold">{clienteNombre || "{{nombre}}"}</span>,
                          mayor de edad, identificado con cedula de ciudadania No.{" "}
                          <span className="font-semibold">
                            {clienteDocumento || "{{cedula}}"}
                          </span>
                          , actuando en nombre propio, me obligo de manera incondicional a
                          pagar a la orden de:
                        </p>

                        <div className="mt-4">
                          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
                          <p>NIT: 902052909-4</p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            {exactCurrency(saldoFinanciado)} (PESOS COLOMBIANOS)
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">PRIMERA – FORMA DE PAGO</p>
                          <p className="mt-2">
                            La obligacion sera pagada en {plazoMesesNumero || "{{cuotas}}"} cuotas{" "}
                            {comercialEsCuotaPactada ? "de" : "con valor exacto de referencia de"} {exactCurrency(valorCuotaPactada)}, con
                            frecuencia {frecuenciaPagoLabel.toLowerCase()}, conforme al plan pactado.
                            {!comercialEsCuotaPactada ? " La ultima cuota podra ajustarse por centavos." : null}
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            SEGUNDA – VENCIMIENTO ANTICIPADO
                          </p>
                          <ul className="mt-2 list-disc space-y-1 pl-5">
                            <li>Exigibilidad inmediata del total de la deuda.</li>
                            <li>Cobro de intereses moratorios.</li>
                          </ul>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">TERCERA – INTERESES</p>
                          <p className="mt-2">
                            Se causaran intereses de mora a la tasa maxima legal vigente.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            CUARTA – GASTOS DE COBRANZA
                          </p>
                          <p className="mt-2">
                            El deudor asumira todos los gastos derivados de cobro, incluyendo
                            honorarios juridicos.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">QUINTA – AUTORIZACION</p>
                          <p className="mt-2">
                            El deudor autoriza el reporte a centrales de riesgo.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            SEXTA – ESPACIOS EN BLANCO
                          </p>
                          <p className="mt-2">
                            El deudor autoriza expresa e irrevocablemente a FINSER PAY S.A.S.
                            para llenar los espacios en blanco del presente pagare conforme a
                            las condiciones del credito otorgado.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            SEPTIMA – MERITO EJECUTIVO
                          </p>
                          <p className="mt-2">El presente pagare presta merito ejecutivo.</p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">LUGAR Y FECHA</p>
                          <p className="mt-2">
                            Ibague, {documentDateTimeLabel}
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">FIRMA DEL DEUDOR</p>
                          <p className="mt-2">
                            Firma: {contratoFirmaDataUrl ? "Registrada" : "_________________________"}
                          </p>
                          <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
                          <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] px-5 py-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)] xl:col-span-2">
                      <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
                        Carta de instrucciones
                      </p>
                      <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
                        <p className="font-black text-slate-950">
                          CARTA DE INSTRUCCIONES PARA DILIGENCIAMIENTO DE PAGARE EN BLANCO
                        </p>
                        <div className="mt-4">
                          <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
                          <p>NIT: 902052909-4</p>
                          <p>Domicilio: Ibague - Tolima</p>
                        </div>

                        <p className="mt-4">
                          Yo, <span className="font-semibold">{clienteNombre || "{{nombre}}"}</span>,
                          identificado con cedula de ciudadania No.{" "}
                          <span className="font-semibold">
                            {clienteDocumento || "{{cedula}}"}
                          </span>
                          , actuando en nombre propio, por medio del presente documento
                          autorizo expresa, previa e irrevocablemente a{" "}
                          <span className="font-semibold">FINSER PAY S.A.S.</span>, para que
                          diligencie el pagare firmado por mi, conforme a las siguientes
                          instrucciones:
                        </p>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">PRIMERA - OBJETO</p>
                          <p className="mt-2">
                            El pagare respalda todas las obligaciones derivadas del contrato de
                            financiacion de equipo movil suscrito con FINSER PAY S.A.S.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">
                            SEGUNDA - DILIGENCIAMIENTO
                          </p>
                          <p className="mt-2">
                            Autorizo a FINSER PAY S.A.S. para llenar los espacios en blanco del
                            pagare, incluyendo pero sin limitarse a:
                          </p>
                          <ul className="mt-2 list-disc space-y-1 pl-5">
                            <li>Valor total de la obligacion</li>
                            <li>Fecha de creacion</li>
                            <li>Fecha de vencimiento</li>
                            <li>Numero de cuotas</li>
                            <li>Intereses</li>
                            <li>Numero del pagare</li>
                          </ul>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">TERCERA - VALOR</p>
                          <p className="mt-2">
                            El valor a diligenciar correspondera al total de la obligacion
                            adquirida, incluyendo capital, intereses corrientes, intereses de
                            mora y gastos de cobranza.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">CUARTA - VENCIMIENTO</p>
                          <p className="mt-2">
                            El pagare podra ser llenado con vencimiento inmediato en caso de
                            incumplimiento en el pago de una o mas cuotas, mora en la
                            obligacion o incumplimiento de cualquiera de las condiciones del
                            contrato.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">QUINTA - EXIGIBILIDAD</p>
                          <p className="mt-2">
                            Autorizo expresamente que, en caso de incumplimiento, el pagare sea
                            exigible de manera inmediata en su totalidad.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">SEXTA - CESION</p>
                          <p className="mt-2">
                            FINSER PAY S.A.S. podra ceder el pagare a terceros sin necesidad de
                            autorizacion adicional del deudor.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">SEPTIMA - COBRO</p>
                          <p className="mt-2">
                            Autorizo el inicio de procesos de cobro prejuridico y cobro
                            juridico, asumiendo todos los costos derivados, incluyendo
                            honorarios de abogados.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">OCTAVA - ACEPTACION</p>
                          <ul className="mt-2 list-disc space-y-1 pl-5">
                            <li>He firmado el pagare de manera libre y voluntaria.</li>
                            <li>Conozco y acepto el contenido de esta carta de instrucciones.</li>
                            <li>Entiendo las consecuencias legales del incumplimiento.</li>
                          </ul>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">NOVENA - VALIDEZ DIGITAL</p>
                          <p className="mt-2">
                            El presente documento se firma mediante mecanismos electronicos,
                            teniendo plena validez juridica conforme a la legislacion
                            colombiana.
                          </p>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">DECIMA - PRUEBA</p>
                          <ul className="mt-2 list-disc space-y-1 pl-5">
                            <li>Firma digital</li>
                            <li>Registro fotografico</li>
                            <li>Datos tecnicos (fecha, hora, IP, dispositivo)</li>
                          </ul>
                        </div>

                        <div className="mt-5">
                          <p className="font-black text-slate-950">FIRMA DEL DEUDOR</p>
                          <p className="mt-2">
                            Firma: {contratoFirmaDataUrl ? "Registrada" : "{{firma_digital}}"}
                          </p>
                          <p>Nombre: {clienteNombre || "{{nombre}}"}</p>
                          <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
                          <p>Fecha: {documentDateTimeLabel}</p>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-5 py-5 xl:col-span-2">
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Checklist final
                      </p>
                      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        {[
                          { label: "Cliente", ready: stepClienteReady },
                          { label: "Equipo", ready: stepEquipoReady },
                          { label: "Contrato", ready: stepContratoReady },
                        ].map(({ label, ready }) => (
                          <div
                            key={label}
                            className={[
                              "rounded-2xl border px-4 py-4 text-sm font-semibold",
                              ready
                                ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                : "border-amber-200 bg-amber-50 text-amber-700",
                            ].join(" ")}
                          >
                            {label}: {ready ? "OK" : "Pendiente"}
                          </div>
                        ))}
                      </div>

                      <div className="mt-5 flex items-start gap-3 rounded-[20px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-3">
                        <input
                          id="pagare-aceptado-wizard"
                          type="checkbox"
                          checked={pagareAceptado}
                          onChange={(event) => setPagareAceptado(event.target.checked)}
                          className="mt-1 h-4 w-4 rounded border-slate-300 text-slate-950 focus:ring-slate-300"
                        />
                        <label
                          htmlFor="pagare-aceptado-wizard"
                          className="text-sm leading-6 text-slate-700"
                        >
                          Confirmo que el cliente acepto el pagare digital y la carta de instrucciones, y que la venta puede pasar a inscripcion y validacion final.
                        </label>
                      </div>
                    </div>
                    </div>
                  </div>
                </div>
              )}
                </>
              )}
            </div>

            {!simulatorMode && !showDataCreditoGate && (
              <div
                className={[
                  aucoSignatureWorkspace ? aucoSignatureStyles.footer : createClientMode && wizardStep === 1 ? customerDetailsStyles.actions : wizardStep === 5
                    ? stepFourStyles.footer
                    : "fp-flow-actions sticky bottom-4 z-20 mt-5 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white/95 px-4 py-4 shadow-[0_10px_28px_rgba(15,23,42,0.09)] backdrop-blur",

                  createClientMode && wizardStep === 2 ? "fp-step2-actions" : "",
                ].join(" ")}
              >
                {createClientMode && wizardStep === 1 ? (
                  <>
                    <button type="button" className={customerDetailsStyles.cancel} onClick={() => setCustomerExitIntent("cancel")} disabled={wizardStepTransitioning || customerExitBusy}>
                      <ArrowLeft className="h-4 w-4" strokeWidth={1.9} />
                      Cancelar
                    </button>

                    {draftStatus === "error" || draftStatus === "loading" ? (
                      <span
                        className={[
                          "fp-identity-autosave",
                          draftStatus === "error" ? "is-error" : "is-saving",
                        ].join(" ")}
                        role="status"
                      >
                        <Save className="h-4 w-4" strokeWidth={1.8} />
                        {draftStatusLabel}
                      </span>
                    ) : null}

                    <div className={customerDetailsStyles.actionButtons}>
                      <button
                        type="button"
                        onClick={() => setCustomerExitIntent("clear")}
                        disabled={creating || veriffSubmitting || wizardStepTransitioning}
                      >
                        Limpiar
                      </button>
                      <button
                        type="button"
                        disabled={
                          creating ||
                          veriffSubmitting ||
                          wizardStepTransitioning ||
                          !stepClienteReady
                        }
                        onClick={() => {
                          void advanceToStep(nextVisibleWizardStep(wizardStep));
                        }}
                        className={customerDetailsStyles.continue}
                        aria-busy={wizardStepTransitioning}
                      >
                        {wizardStepTransitioning ? "Guardando…" : "Continuar"}
                        <ArrowRight className="h-4 w-4" strokeWidth={2} />
                      </button>
                    </div>
                  </>
                ) : wizardStep === 2 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void advanceToStep(previousVisibleWizardStep(wizardStep))}
                      disabled={wizardStepTransitioning}
                      className="fp-step2-back"
                    >
                      <ArrowLeft aria-hidden="true" />
                      Anterior
                    </button>

                    <div
                      className={[
                        "fp-step2-save-status",
                        draftStatus === "saved" ? "is-saved" : "",
                        draftStatus === "error" ? "is-error" : "",
                        draftStatus === "saving" || draftStatus === "loading"
                          ? "is-pending"
                          : "",
                      ].join(" ")}
                      role="status"
                      aria-live="polite"
                    >
                      {draftStatus === "saving" || draftStatus === "loading" ? (
                        <LoaderCircle className="is-spinning" aria-hidden="true" />
                      ) : draftStatus === "error" ? (
                        <AlertCircle aria-hidden="true" />
                      ) : (
                        <Save aria-hidden="true" />
                      )}
                      <span>{stepTwoDraftStatusLabel}</span>
                      {draftStatus === "error" && draftId ? (
                        <button
                          type="button"
                          onClick={() => void retryStepTwoDraftSave()}
                        >
                          Reintentar
                        </button>
                      ) : null}
                    </div>

                    <div className="fp-step2-action-buttons">
                      <button
                        type="button"
                        onClick={() => setStepTwoClearConfirmOpen(true)}
                        disabled={stepTwoOperationPending || firmaSeguroProcessExists || firmaSeguroDraftCorrectionPending}
                        className="fp-step2-clear"
                      >
                        <RotateCcw aria-hidden="true" />
                        Limpiar
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleStepTwoContinue()}
                        disabled={stepTwoContinueDisabled}
                        aria-disabled={stepTwoContinueDisabled}
                        aria-busy={
                          stepTwoContinuing || draftStatus === "saving"
                        }
                        className="fp-step2-continue"
                      >
                        {draftStatus === "saving"
                          ? "Guardando…"
                          : stepTwoContinuing
                            ? "Continuando…"
                            : "Continuar"}
                        <ArrowRight aria-hidden="true" />
                      </button>
                    </div>
                  </>
                ) : wizardStep === 4 && equipmentSignatureWorkspace ? (
                  <div className={aucoSignatureWorkspace ? aucoSignatureStyles.actions : equipmentSignatureStyles.signatureActions}>
                    <button type="button" onClick={() => void advanceToStep(previousVisibleWizardStep(wizardStep))} disabled={signedContractEditLocked || wizardStepTransitioning || firmaSeguroSubmitting} title={signedContractEditLocked ? "El contrato firmado requiere una corrección autorizada para volver a editar." : undefined}><ArrowLeft aria-hidden="true" />Anterior</button>
                    <button type="button" onClick={() => void advanceToStep(5)}
                      disabled={wizardStepTransitioning || !stepIdentityContractReady || (legacyAllowed && processLiveStatus.connection !== "connected")}
                      aria-describedby={aucoSignatureWorkspace && !stepIdentityContractReady ? "auco-entrega-pendiente" : undefined}
                      aria-busy={wizardStepTransitioning}>{wizardStepTransitioning ? "Guardando…" : "Continuar a entrega"}<ArrowRight aria-hidden="true" /></button>
                    {aucoSignatureWorkspace && !stepIdentityContractReady && (
                      <p className={aucoSignatureStyles.pending} id="auco-entrega-pendiente">
                        {auco?.withdrawalPending
                          ? "Pendiente de revisión por un analista o Administración Central."
                          : "Disponible al completar la validación facial y la firma."}
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                {wizardStep > 1 && !signedContractEditLocked && (
                  <button
                    type="button"
                    onClick={() => void advanceToStep(previousVisibleWizardStep(wizardStep))}
                    disabled={wizardStepTransitioning}
                    aria-busy={wizardStepTransitioning}
                    className={wizardStep === 5 ? stepFourStyles.backButton : "rounded-2xl border border-[#cbdedc] bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-[#f4fbfa]"}
                  >
                    Anterior
                  </button>
                )}

                {wizardStep < 5 && (
                  <button
                    type="button"
                    disabled={
                      creating ||
                      firmaSeguroSubmitting ||
                      wizardStepTransitioning ||
                      (wizardStep === 4 && !stepIdentityContractReady)
                    }
                    onClick={() => {
                      void advanceToStep(nextVisibleWizardStep(wizardStep));
                    }}
                    className="fp-action rounded-2xl px-5 py-3 text-sm font-semibold text-white transition hover:scale-[1.01] disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    Siguiente paso
                  </button>
                )}

                {wizardStep === 5 && (
                  <div className={stepFourStyles.finalizeGroup}>
                    <button
                      type="button"
                      onClick={() => void finalizeFirmaSeguroDelivery()}
                      disabled={
                        creating ||
                        firmaSeguroSubmitting ||
                        firmaSeguroImeiCorrecting ||
                        signedTermsCorrectionBusy ||
                        !creditClosureReady
                      }
                      className={stepFourStyles.finalizeButton}
                    >
                      {creating || firmaSeguroSubmitting
                        ? "Finalizando crédito…"
                        : "Finalizar crédito"}
                    </button>
                    {!creditClosureReady ||
                    firmaSeguroImeiCorrecting ||
                    signedTermsCorrectionBusy ? (
                      <span
                        className={stepFourStyles.finalizeHelp}
                        title={creditClosurePendingMessage}
                      >
                        {firmaSeguroImeiCorrecting || signedTermsCorrectionBusy
                          ? "Aplicando corrección; espera la nueva firma."
                          : creditClosurePendingSummary}
                      </span>
                    ) : null}
                  </div>
                )}

                {wizardStep !== 5 ? (
                <button
                  type="button"
                  onClick={() => resetForm()}
                  disabled={creating}
                  className="rounded-2xl border border-[#cbdedc] bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-[#f4fbfa] disabled:opacity-70"
                >
                  Limpiar
                </button>
                ) : null}

                {createClientMode &&
                draftHasMeaningfulData &&
                (draftStatus === "error" || draftStatus === "loading") ? (
                  <span
                    className={[
                      "rounded-2xl border px-4 py-2 text-xs font-semibold",
                      draftStatus === "error"
                        ? "border-red-200 bg-red-50 text-red-700"
                        : "border-amber-200 bg-amber-50 text-amber-700",
                      wizardStep === 5 ? "sm:mx-auto" : "",
                    ].join(" ")}
                  >
                    {draftStatus === "error"
                      ? draftErrorMessage || "Borrador no guardado"
                      : "Cargando borrador..."}
                  </span>
                ) : null}

                {FLEXIBLE_WIZARD_FOR_TESTING && (
                  <span className="rounded-2xl border border-[#c9df91] bg-[#f2f9df] px-4 py-2 text-xs font-medium text-[#4f6f0c]">
                    Modo pruebas: puedes saltar entre pasos y cerrar sin la validacion final de entrega.
                  </span>
                )}

                  </>
                )}
              </div>
            )}
              </div>
            </div>

            <div className="hidden">

            <div className="mt-6 grid gap-4 md:grid-cols-2">
              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Cliente
                </label>
                <input
                  value={clienteNombre}
                  onChange={(event) => setClienteNombre(event.target.value)}
                  placeholder="Nombre completo"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Documento
                </label>
                <input
                  value={clienteDocumento}
                  onChange={(event) => setClienteDocumento(event.target.value)}
                  placeholder="Cedula del cliente"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Telefono
                </label>
                <input
                  value={clienteTelefono}
                  onChange={(event) => setClienteTelefono(event.target.value)}
                  placeholder="Numero del cliente"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div className="md:col-span-2">
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Direccion
                </label>
                <input
                  value={clienteDireccion}
                  onChange={(event) => setClienteDireccion(event.target.value)}
                  placeholder="Direccion completa del cliente"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Marca
                </label>
                <input
                  value={equipoMarca}
                  onChange={(event) => {
                    setRestoredEquipmentCatalogId(null);
                    setEquipoMarca(event.target.value);
                  }}
                  placeholder="Infinix, Samsung, Xiaomi..."
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Modelo
                </label>
                <input
                  value={equipoModelo}
                  onChange={(event) => {
                    setRestoredEquipmentCatalogId(null);
                    setEquipoModelo(event.target.value);
                  }}
                  placeholder="Modelo comercial"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  IMEI / deviceUid
                </label>
                <input
                  value={imei}
                  onChange={(event) =>
                    setImei(event.target.value.replace(/\D/g, "").slice(0, 15))
                  }
                  inputMode="numeric"
                  maxLength={15}
                  placeholder="15 numeros del IMEI"
                  disabled={firmaSeguroProcessExists}
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
                />
                <p
                  className={[
                    "mt-2 text-xs font-medium",
                    imeiDigits.length > 0 && !imeiValido ? "text-red-600" : "text-slate-500",
                  ].join(" ")}
                >
                  {firmaSeguroProcessExists
                    ? canSeeInternalPricing
                      ? "El IMEI está protegido por el proceso de firma. Usa la corrección controlada para cambiarlo."
                      : "El IMEI está protegido porque el contrato ya fue enviado a firma."
                    : imeiDigits.length > 0
                    ? `${imeiDigits.length}/15 digitos`
                    : "Debe tener exactamente 15 numeros."}
                </p>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Precio Equipo
                </label>
                <input
                  value={currencyInputValue(valorEquipoTotal)}
                  onChange={(event) => setValorEquipoTotal(event.target.value.replace(/\D/g, ""))}
                  inputMode="numeric"
                  placeholder="$ 850.000"
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
                {canSeeInternalPricing ? (
                  <p className="mt-2 text-xs font-medium text-slate-500">
                    {dataCreditoApproval
                      ? `Cupo aprobado DataCrédito: ${currency(dataCreditoMaxFinancedAmount)}. ${dataCreditoFinancingExcess > 0 ? `Ajuste adicional por cupo: ${currency(dataCreditoFinancingExcess)}.` : "El saldo proyectado está dentro del cupo aprobado."}`
                      : iphoneFactory
                        ? `Tope financiado iPhone: ${currency(iphoneMaxFinancedAmount)}. La inicial solo se ajusta si el saldo supera el tope.`
                        : `Base financiable máxima: ${currency(MAX_DEVICE_FINANCING_BASE)}. El valor que supere esta base se cobra en la inicial.`}
                  </p>
                ) : (
                  <p className="mt-2 text-xs font-medium text-slate-500">
                    Ingresa manualmente el valor de venta acordado con el cliente.
                  </p>
                )}
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Cuota inicial
                </label>
                <input
                  value={currencyInputValue(cuotaInicial)}
                  onChange={(event) => setCuotaInicial(event.target.value.replace(/\D/g, ""))}
                  onBlur={handleCuotaInicialBlur}
                  inputMode="numeric"
                  placeholder="$ 0"
                  className={[
                    "w-full rounded-2xl border bg-white px-4 py-3 text-base font-semibold text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200",
                    cuotaInicial || !valorTotalEquipoNumero
                      ? cuotaInicialValida || !valorTotalEquipoNumero
                        ? "border-slate-300"
                        : "border-red-300"
                      : "border-slate-300",
                  ].join(" ")}
                />
                <p
                  className={[
                    "mt-2 text-xs font-medium",
                    cuotaInicial && !cuotaInicialValida ? "text-red-600" : "text-slate-500",
                  ].join(" ")}
                >
                  Minimo: {currency(cuotaInicialMinimaNumero)}. Puedes subirla si el cliente da mas.
                  {dataCreditoFinancingExcess > 0
                    ? ` Ajuste adicional por cupo aprobado: ${currency(dataCreditoFinancingExcess)}.`
                    : platformInitialPaymentAdjustment > 0
                      ? ` Ajuste adicional por tope del equipo: ${currency(platformInitialPaymentAdjustment)}.`
                      : ""}
                </p>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Numero de cuotas
                </label>
                <select
                  value={plazoMeses}
                  onChange={(event) => setPlazoMeses(event.target.value)}
                  disabled={iphoneFactoryRangeActive && creditInstallmentOptions.length === 0}
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                >
                  {iphoneFactoryRangeActive && creditInstallmentOptions.length === 0 ? (
                    <option value={plazoMeses}>Sin plazos dentro del rango</option>
                  ) : null}
                  {creditInstallmentOptions.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Frecuencia
                </label>
                <div className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-base font-semibold text-slate-900">
                  {frecuenciaPagoLabel}
                </div>
              </div>

              <div>
                <label className="mb-2 block text-sm font-semibold text-slate-700">
                  Primer pago
                </label>
                <input
                  type="date"
                  value={fechaPrimerPago}
                  readOnly
                  className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                />
                <p className="mt-2 text-xs font-medium text-slate-500">
                  Fecha automática según la fecha del crédito y la frecuencia{" "}
                  {frecuenciaPagoLabel.toLowerCase()} definida por la política.
                </p>
              </div>
            </div>

            <div className={["mt-6 grid gap-3", canSeeInternalPricing ? "md:grid-cols-3" : "md:grid-cols-2"].join(" ")}>
              {canSeeInternalPricing ? (
                <div className="rounded-[22px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-4">
                  <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                    Saldo financiado
                  </p>
                  <p className="mt-2 text-xl font-black text-slate-950">
                    {currency(saldoFinanciado)}
                  </p>
                </div>
              ) : null}

              <div className="rounded-[22px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                  {comercialEsCuotaPactada ? "Cuota pactada" : "Cuota comercial"}
                </p>
                <p className="mt-2 text-2xl font-black text-slate-950">
                  {currency(valorCuota)}
                </p>
                {canSeeInternalPricing ? (
                  <p className="mt-1 text-xs font-semibold text-slate-500">
                    {cuotaInternaLabel}: {exactCurrency(valorCuotaExacta)}
                  </p>
                ) : null}
                {canSeeInternalPricing && iphoneFactory ? (
                  <p
                    className={[
                      "mt-1 text-xs font-bold",
                      iphoneInstallmentLimitExceeded ? "text-red-600" : "text-slate-500",
                    ].join(" ")}
                  >
                    Tope iPhone {currency(iphoneMaxInstallmentValue)}
                  </p>
                ) : null}
              </div>

              <div className="rounded-[22px] border border-[#e6dece] bg-[#fcfaf6] px-4 py-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                  Referencia comercial
                </p>
                <p className="mt-2 text-lg font-black text-slate-950">
                  {referenciaEquipo || "Pendiente"}
                </p>
              </div>
            </div>

            {iphoneInstallmentLimitExceeded ? (
              <div className="mt-4 rounded-[20px] border border-red-200 bg-red-50 px-4 py-3 text-sm font-semibold leading-6 text-red-700">
                {visibleIphoneInstallmentLimitMessage}
              </div>
            ) : null}

            <div className="mt-8 rounded-[28px] border border-[#dbcdb8] bg-[linear-gradient(180deg,#fffdf8_0%,#f8f3ea_100%)] p-5 shadow-[0_18px_40px_rgba(15,23,42,0.06)]">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="inline-flex rounded-full border border-[#e6d6bd] bg-white px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[#8a5a21]">
                    Contrato digital
                  </div>
                  <h3 className="mt-3 text-2xl font-black tracking-tight text-slate-950">
                    Completa la evidencia antes de crear el credito
                  </h3>
                  <p className="mt-2 text-sm leading-6 text-slate-600">
                    El contrato se genera con los datos de este formulario y se firma digitalmente.
                  </p>
                </div>

                <div
                  className={[
                    "inline-flex rounded-full border px-4 py-2 text-xs font-semibold uppercase tracking-[0.18em]",
                    contratoListo
                      ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                      : "border-amber-200 bg-amber-50 text-amber-700",
                  ].join(" ")}
                >
                  {contratoListo ? "Contrato listo para guardar" : "Falta evidencia contractual"}
                </div>
              </div>

              <div className="mt-6 grid gap-6 xl:grid-cols-[0.9fr_1.1fr]">
                <div className="space-y-5">
                  <div className="rounded-[24px] border border-[#e2d6c5] bg-white px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                      Evidencia fotografica
                    </p>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      Toma una foto del cliente aceptando el contrato. Puedes usar camara o cargarla desde el dispositivo.
                    </p>

                    <div className="mt-4 flex flex-wrap gap-3">
                      <label className="inline-flex cursor-pointer items-center rounded-2xl bg-[#145a5a] px-4 py-3 text-sm font-semibold text-white transition hover:bg-[#0f4a4a]">
                        Tomar / cargar foto
                        <input
                          type="file"
                          accept="image/*"
                          capture="user"
                          onChange={captureContractPhoto}
                          className="hidden"
                        />
                      </label>

                      <button
                        type="button"
                        onClick={() => setContratoFotoDataUrl("")}
                        disabled={!contratoFotoDataUrl}
                        className="rounded-2xl border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-60"
                      >
                        Quitar foto
                      </button>
                    </div>

                    <div className="mt-4 rounded-[22px] border border-dashed border-[#d8c9b1] bg-[#fcfaf6] p-3">
                      {contratoFotoDataUrl ? (
                        <img
                          src={contratoFotoDataUrl}
                          alt="Foto del cliente"
                          className="h-56 w-full rounded-[18px] object-cover"
                        />
                      ) : (
                        <div className="flex h-56 items-center justify-center rounded-[18px] bg-white text-sm text-slate-500">
                          Aun no hay foto del cliente.
                        </div>
                      )}
                    </div>
                  </div>

                </div>

                {contractPreviewNode}
                {false && (
                <div className="rounded-[24px] border border-[#0f172a] bg-[#fffdfa] p-5 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
                  <p className="text-xs font-semibold uppercase tracking-[0.24em] text-slate-500">
                    Contrato de financiacion de equipo movil, tratamiento de datos y herramientas tecnologicas
                  </p>
                  <div className="mt-4 border-t border-dashed border-slate-300 pt-4 text-sm leading-7 text-slate-700">
                    <p className="font-black text-slate-950">FINSER PAY S.A.S.</p>
                    <p>NIT: 902052909-4</p>
                    <p>Domicilio: Ibague - Tolima</p>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        CONTRATO DE FINANCIACION DE EQUIPO MOVIL, AUTORIZACION DE TRATAMIENTO DE DATOS Y USO DE HERRAMIENTAS TECNOLOGICAS
                      </p>
                      <p className="mt-2">Entre los suscritos a saber:</p>
                      <p className="mt-3">
                        <span className="font-semibold text-slate-950">EL ACREEDOR:</span> FINSER PAY S.A.S.
                      </p>
                      <p>
                        <span className="font-semibold text-slate-950">EL DEUDOR:</span>{" "}
                        {clienteNombre || "{{NOMBRE_CLIENTE}}"}, identificado con {clienteTipoDocumentoLabel} No.{" "}
                        {clienteDocumento || "{{NUMERO_DOCUMENTO}}"}
                      </p>
                      <p className="mt-3">
                        Se celebra el presente contrato de financiacion, el cual se regira por las siguientes clausulas:
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">PRIMERA – OBJETO</p>
                      <p className="mt-2">
                        EL FINANCIADOR entrega al CLIENTE, bajo modalidad de financiacion, un dispositivo movil cuyas caracteristicas son:
                      </p>
                      <p className="mt-2">Marca: {equipoMarca || "{{marca}}"}</p>
                      <p>Modelo: {equipoModelo || "{{modelo}}"}</p>
                      <p>IMEI: {imei || "{{imei}}"}</p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        SEGUNDA – VALOR Y CONDICIONES
                      </p>
                      <p className="mt-2">
                        Valor total del equipo: {currency(valorTotalEquipoNumero)}
                      </p>
                      <p>Cuota inicial: {currency(cuotaInicialNumero)}</p>
                      <p>
                        Credito autorizado: {currency(financialPlan.saldoBaseFinanciado)}
                      </p>
                      <p>Interes estimado: {currency(financialPlan.valorInteres)}</p>
                      <p>Valor total a pagar: {exactCurrency(saldoFinanciado)}</p>
                      <p>Numero de cuotas: {plazoMesesNumero || "{{cuotas}}"}</p>
                      <p>{cuotaPactadaLabel}: {exactCurrency(valorCuotaPactada)}</p>
                      <p className="mt-2">
                        El CLIENTE se obliga a pagar en las fechas acordadas.
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">TERCERA – MORA</p>
                      <ol className="mt-2 list-decimal space-y-1 pl-5">
                        <li>Exigibilidad inmediata de la totalidad de la obligacion.</li>
                        <li>Intereses moratorios a la tasa maxima legal permitida.</li>
                        <li>Inicio de gestion de cobro prejuridico y juridico.</li>
                      </ol>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        CUARTA – AUTORIZACION DE CONTROL DEL DISPOSITIVO
                      </p>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>El dispositivo podra ser bloqueado, restringido o limitado en caso de mora.</li>
                        <li>Podran implementarse medidas tecnologicas de control remoto.</li>
                        <li>Dichas medidas permaneceran hasta la normalizacion de la obligacion.</li>
                      </ul>
                      <p className="mt-2">
                        Esta autorizacion constituye aceptacion libre de mecanismos de garantia tecnologica.
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        QUINTA – PROPIEDAD Y GARANTIA
                      </p>
                      <p className="mt-2">
                        El dispositivo permanecera como garantia de la obligacion hasta el pago total.
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        SEXTA – AUTORIZACION DE HABEAS DATA
                      </p>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>Consultar, reportar, procesar y actualizar informacion en centrales de riesgo.</li>
                        <li>Compartir informacion con entidades aliadas para gestion de cobranza.</li>
                      </ul>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        SEPTIMA – DECLARACIONES DEL CLIENTE
                      </p>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>Que la informacion suministrada es veraz.</li>
                        <li>Que recibe el equipo en perfecto estado.</li>
                        <li>Que comprende plenamente las condiciones del contrato.</li>
                      </ul>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">OCTAVA – MERITO EJECUTIVO</p>
                      <p className="mt-2">
                        El presente contrato presta merito ejecutivo y constituye titulo idoneo para exigir judicialmente el pago de la obligacion.
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">NOVENA – VALIDEZ DIGITAL</p>
                      <p className="mt-2">
                        El presente contrato se firma por medios electronicos, teniendo plena validez juridica conforme a la legislacion colombiana.
                      </p>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">
                        DECIMA – PRUEBA
                      </p>
                      <ul className="mt-2 list-disc space-y-1 pl-5">
                        <li>Firma digital</li>
                        <li>Registro fotografico del cliente</li>
                        <li>Datos tecnicos (fecha, hora, IP, dispositivo)</li>
                      </ul>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">EVIDENCIA FOTOGRAFICA</p>
                      <div className="mt-3 rounded-[20px] border border-dashed border-[#d8c9b1] bg-[#fcfaf6] p-3">
                        {contratoFotoDataUrl ? (
                          <img
                            src={contratoFotoDataUrl}
                            alt="Foto del cliente"
                            className="h-40 w-full rounded-[16px] object-cover"
                          />
                        ) : (
                          <div className="flex h-40 items-center justify-center rounded-[16px] bg-white text-sm text-slate-500">
                            [ FOTO DEL CLIENTE ]
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="mt-5">
                      <p className="font-black text-slate-950">FIRMA DIGITAL</p>
                      <div className="mt-3 rounded-[20px] border border-dashed border-[#d8c9b1] bg-[#fcfaf6] p-3">
                        {contratoFirmaDataUrl ? (
                          <img
                            src={contratoFirmaDataUrl}
                            alt="Firma digital"
                            className="h-24 w-full rounded-[16px] object-contain"
                          />
                        ) : (
                          <div className="flex h-24 items-center justify-center rounded-[16px] bg-white text-sm text-slate-500">
                            {"{{firma_digital}}"}
                          </div>
                        )}
                      </div>
                      <p className="mt-3">Nombre: {clienteNombre || "{{nombre}}"}</p>
                      <p>Cedula: {clienteDocumento || "{{cedula}}"}</p>
                          <p>Fecha: {documentDateTimeLabel}</p>
                    </div>
                  </div>
                </div>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void createCredit()}
                disabled={creating || !contratoListo}
                className="rounded-2xl bg-slate-950 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-70"
              >
                {creating ? "Guardando contrato..." : "Generar credito, firmar e inscribir"}
              </button>

              <button
                type="button"
                onClick={() => resetForm()}
                disabled={creating}
                className="rounded-2xl border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
              >
                Limpiar
              </button>

              {!contratoListo && (
                <span className="text-sm font-medium text-amber-700">
                  Completa contrato, foto y firma para habilitar el alta.
                </span>
              )}
            </div>
            </div>
          </div>

          <div
            ref={lookupMode ? selectedCreditPanelRef : null}
            className={[
              clientLookupMode
                ? "fp-client-lookup-result"
                : "rounded-[30px] border border-[#e7ddcd] bg-[linear-gradient(180deg,#ffffff_0%,#fbf8f2_100%)] shadow-[0_18px_50px_rgba(15,23,42,0.07)]",
              deliveryMode ? "p-5" : clientLookupMode ? "" : "p-6",
              clientLookupMode && !selectedCredit ? "hidden" : "",
              createClientMode || simulatorMode || (deliveryMode && !selectedCredit) ? "hidden" : "",
            ].join(" ")}
          >
            <div className={clientLookupMode ? "hidden" : "inline-flex rounded-full border border-[#e7dccb] bg-[#faf7f1] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-600"}>
              {deliveryMode ? "Validacion de entrega" : lookupMode ? "Expediente del cliente" : "Entrega"}
            </div>
            {!clientLookupMode ? (
              <h2 className={deliveryMode ? "mt-3 text-2xl font-black tracking-tight text-slate-950" : "mt-4 text-3xl font-black tracking-tight text-slate-950"}>
                {deliveryMode ? "Resultado de consulta" : "Validacion operativa"}
              </h2>
            ) : null}

            {!selectedCredit ? (
              <div className="mt-6 rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                {loadingList
                  ? "Buscando coincidencias..."
                  : lookupMode
                    ? activeSearch
                      ? deliveryMode
                        ? "La consulta encontro varias coincidencias. Selecciona una para validar la entrega."
                        : "La busqueda devolvio varias coincidencias. Selecciona una para ver solo ese expediente."
                      : deliveryMode
                        ? "Escribe numero de cedula o IMEI y consulta si el equipo esta entregable."
                        : "Escribe un dato del cliente o del credito para abrir un expediente puntual."
                    : "Genera o selecciona un credito para ver si el equipo ya se puede entregar."}
              </div>
            ) : (
              <div className={clientLookupMode ? "mt-5 space-y-4" : "mt-6 space-y-4"}>
                {clientLookupMode && (
                  <>
                    <div className="fp-client-dossier-hero">
                      <div className="fp-client-dossier-top grid gap-6 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start">
                        <div className="fp-client-dossier-person grid min-w-0 gap-4 md:grid-cols-[84px_minmax(0,1fr)] md:items-center">
                          <div className="fp-client-dossier-photo mx-auto flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border text-2xl font-black md:mx-0">
                            {selectedCredit.contratoSelfieDataUrl ||
                            selectedCredit.contratoFotoDataUrl ? (
                              <img
                                src={
                                  selectedCredit.contratoSelfieDataUrl ||
                                  selectedCredit.contratoFotoDataUrl ||
                                  ""
                                }
                                alt={`Selfie de ${selectedCredit.clienteNombre}`}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              selectedCredit.clienteNombre.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join("").toUpperCase()
                            )}
                          </div>

                          <div className="min-w-0">

                            <div className="flex flex-wrap items-center gap-3">
                              <h3 className="mt-2 max-w-3xl break-words text-2xl font-black leading-tight tracking-normal text-slate-950 sm:text-3xl">
                                {selectedCredit.clienteNombre}
                              </h3>
                              <span className={`fp-client-dossier-status ${selectedCredit.estadoPago === "MORA" || selectedCredit.estado === "ANULADO" ? "is-danger" : ""}`}>
                                {clientPrimaryStatus}
                              </span>
                            </div>
                            <div className="fp-client-contact-grid mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-slate-500">
                              <span>{selectedCreditDocumentLabel}</span>
                              <span aria-hidden="true">·</span>
                              <span>{selectedCredit.clienteTelefono || "Sin teléfono"}</span>
                              {embeddedClientLookup && canSeeInternalPricing && !isCreditAnnulled(selectedCredit.estado) && (
                                <ClientAdditionalWhatsApp key={selectedCredit.id} creditId={selectedCredit.id} folio={selectedCredit.folio}
                                  clientName={selectedCredit.clienteNombre} primaryPhone={selectedCredit.clienteTelefono} />
                              )}
                              {embeddedClientLookup && canSeeInternalPricing && !isCreditAnnulled(selectedCredit.estado) && (
                                <ClientPhoneEditor
                                  key={selectedCredit.id}
                                  creditId={selectedCredit.id}
                                  clientName={selectedCredit.clienteNombre}
                                  currentPhone={selectedCredit.clienteTelefono}
                                  onPhoneConfirmed={(phone, creditIds) => {
                                    const updatedIds = new Set(creditIds);
                                    setCredits((items) => items.map((item) => updatedIds.has(item.id)
                                      ? { ...item, clienteTelefono: phone }
                                      : item));
                                  }}
                                />
                              )}
                              <span aria-hidden="true">·</span>
                              <span>{selectedCredit.clienteCorreo || "Sin correo"}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <Link
                            href={buildCreditPaymentHref(selectedCredit)}
                            className="fp-client-action-primary rounded-lg px-6 py-3 text-sm font-black"
                          >
                            <CreditCard className="h-4 w-4" strokeWidth={2} />
                            Registrar abono
                          </Link>
                          <details className="fp-client-options relative">
                            <summary
                              className="grid h-11 w-11 cursor-pointer list-none place-items-center rounded-lg border border-[#d8dee5] bg-white text-[#344054] [&::-webkit-details-marker]:hidden"
                              aria-label="Gestionar crédito"
                            >
                              Gestionar crédito <ChevronDown className="h-5 w-5" strokeWidth={2} />
                            </summary>
                            <div className="absolute right-0 z-20 mt-2 w-64 rounded-lg border border-[#d8dee5] bg-white p-2 shadow-[0_16px_40px_rgba(16,24,40,0.14)]">
                              {(canAdmin || canSupervisor) ? <button type="button" onClick={(event) => { event.currentTarget.closest("details")?.removeAttribute("open"); setShowCreditManagement(true); }}>Fechas, plan y bloqueo</button> : null}
                              <button type="button" onClick={() => createNewSaleFromClient()} disabled={!selectedCreditCanCreateNewCredit} title={selectedCreditNewCreditTitle}>
                                Crear nuevo credito
                              </button>
                              <button type="button" onClick={() => downloadPazYSalvo()} disabled={selectedCredit.saldoPendiente > 0}>
                                Descargar paz y salvo
                              </button>
                              {(canAdmin || canSupervisor) ? (
                                <div className="mt-2 border-t border-red-100 pt-2">
                                  <button
                                    type="button"
                                    className="is-danger"
                                    onClick={() => {
                                      if (window.confirm(`Confirma la accion: ${selectedCreditLockButtonLabel.toLowerCase()}.`)) {
                                        void runCommand(selectedCreditLockCommand);
                                      }
                                    }}
                                    disabled={runningCommand !== null}
                                  >
                                    {selectedCreditLockButtonLabel}
                                  </button>
                                </div>
                              ) : null}
                            </div>
                          </details>
                        </div>
                      </div>

                      <div className="fp-client-dossier-summary mt-6 grid lg:grid-cols-[1fr_1fr_1fr_1.35fr]">
                        <div className="border-b border-slate-200 px-4 py-3 sm:border-b-0 sm:border-r">
                          <p className="text-[11px] font-semibold uppercase text-slate-500">Saldo del crédito</p>
                          <p className="mt-1 break-words text-base font-black text-slate-950">{paymentDisplayCurrency(selectedCredit.saldoPendiente)}</p>
                          <p className="mt-1 text-xs text-slate-500">{selectedCreditPaymentStatusLabel}</p>
                        </div>

                        <div className="border-b border-slate-200 px-4 py-3 sm:border-b-0 sm:border-r">
                          <p className="text-[11px] font-semibold uppercase text-slate-500">Próxima cuota</p>
                          <p className="mt-1 break-words text-base font-black text-slate-950">{paymentDisplayCurrency(selectedCreditCommercialInstallment)}</p>
                          <p className="mt-1 text-xs text-slate-500">{paymentDueDate(selectedCredit.fechaProximoPago)}</p>
                        </div>
                        <div className="border-b border-slate-200 px-4 py-3 sm:border-b-0 sm:border-r">
                          <p className="text-[11px] font-semibold uppercase text-slate-500">Cuotas pagadas</p>
                          <p className="mt-1 break-words text-base font-black text-slate-950">{selectedCredit.cuotasPagadas || 0} de {selectedCreditInstallmentTotal}</p>
                          <p className="mt-1 text-xs text-slate-500">{selectedCredit.cuotasPendientes || 0} pendientes</p>
                        </div>
                        <div className="px-4 py-3">
                          <p className="text-[11px] font-semibold uppercase text-slate-500">Equipo / ref / IMEI</p>
                          <p className="mt-1 break-words text-base font-black text-slate-950">{selectedCreditEquipmentLabel}</p>
                          <p className="mt-1 text-xs text-slate-500">
                            IMEI {selectedCreditImei}
                          </p>
                        </div>
                      </div>

                    </div>
                  </>
                )}

                {embeddedClientLookup && (
                  <ClientWarrantyPanel key={selectedCredit.id} creditId={selectedCredit.id} canOpen={!isCreditAnnulled(selectedCredit.estado)} />
                )}

                {clientLookupMode ? (
                  <div className="fp-client-dossier-workspace">
                    <Tabs aria-label="Secciones del expediente">
                      {[
                        ["summary", "Resumen"],
                        ["credits", "Créditos"],
                        ["documents", "Documentos"],
                        ["history", "Historial"],
                      ].map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          role="tab"
                          aria-selected={clientDossierTab === value}
                          onClick={() =>
                            setClientDossierTab(
                              value as "summary" | "credits" | "documents" | "history"
                            )
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </Tabs>

                    {clientDossierTab === "summary" ? (
                      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(300px,0.72fr)]">
                        <section className="fp-client-credit-summary rounded-lg border border-[#d8dee5] bg-white p-5 shadow-[0_4px_14px_rgba(16,24,40,0.05)]">
                          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h4 className="text-xl font-black text-[#151a21]">
                                  {creditReportSadmin(selectedCredit) ? "Sadmin: " + creditReportSadmin(selectedCredit) : "Crédito"}
                                </h4>
                                {!creditReportSadmin(selectedCredit) ? <span className="fp-client-sadmin-pending">PENDIENTE SADMIN</span> : null}
                                <span className="fp-ui-status is-positive">
                                  {selectedCredit.estado}
                                </span>
                              </div>
                              <p className="mt-1 text-sm font-semibold text-[#667085]">
                                Folio interno: {selectedCredit.folio}
                              </p>
                            </div>
                            <span className="text-sm font-bold text-[#667085]">
                              {selectedCredit.cuotasPagadas || 0} de {selectedCreditInstallmentTotal} cuotas pagadas
                            </span>
                          </div>

                          <ProgressBar value={100 * Number(selectedCredit.cuotasPagadas || 0) / selectedCreditInstallmentTotal} label="Cuotas pagadas" className="fp-client-single-progress mt-6" />
                          <div className="fp-client-progress-counts"><span>{selectedCredit.cuotasPagadas || 0} cuotas pagadas</span><span>{selectedCredit.cuotasPendientes || 0} pendientes</span></div>

                          <div className="mt-5 grid gap-3 border-t border-[#e5e9ee] pt-5 sm:grid-cols-3">
                            <div className="flex items-start gap-3">
                              <CalendarDays className="mt-0.5 h-5 w-5 text-[#667085]" strokeWidth={1.8} />
                              <div>
                                <p className="text-xs font-semibold text-[#667085]">Apertura</p>
                                <p className="mt-1 text-sm font-black text-[#151a21]">{paymentDueDate(selectedCredit.fechaCredito)}</p>
                              </div>
                            </div>
                            <div className="flex items-start gap-3">
                              <Clock3 className="mt-0.5 h-5 w-5 text-[#667085]" strokeWidth={1.8} />
                              <div>
                                <p className="text-xs font-semibold text-[#667085]">Próximo pago</p>
                                <p className="mt-1 text-sm font-black text-[#151a21]">{paymentDueDate(selectedCredit.fechaProximoPago)}</p>
                              </div>
                            </div>
                            <div className="flex items-start gap-3">
                              <ShieldCheck className="mt-0.5 h-5 w-5 text-[#5c7a13]" strokeWidth={1.8} />
                              <div>
                                <p className="text-xs font-semibold text-[#667085]">Documentación</p>
                                <p className="mt-1 text-sm font-black text-[#4f6f0c]">{selectedCreditDocumentsStatus}</p>
                              </div>
                            </div>
                          </div>

                          <div className="mt-5 flex flex-wrap gap-2">
                            <button type="button" onClick={() => openLookupDetail(selectedCredit.id)} className="fp-ui-button is-primary">
                              <FileText className="h-4 w-4" strokeWidth={1.8} />
                              Ver crédito
                            </button>
                            <button type="button" onClick={() => downloadPlanPagos()} className="fp-ui-button is-secondary">
                              <CalendarDays className="h-4 w-4" strokeWidth={1.8} />
                              Plan de pagos
                            </button>

                          </div>

                          <details
                            key={`client-factory-summary-${selectedCredit.id}`}
                            open={showLookupDetail}
                            onToggle={(event) => { if (event.currentTarget.open !== showLookupDetail) setShowLookupDetail(event.currentTarget.open); }}
                            className="fp-client-consolidated-detail group/factory-summary mt-5"
                          >
                            <summary className="fp-ui-button is-secondary w-fit cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                              <FileText className="h-4 w-4" strokeWidth={1.8} aria-hidden="true" />
                              RESUMEN
                              <ChevronDown className="h-4 w-4 transition-transform group-open/factory-summary:rotate-180" strokeWidth={1.8} aria-hidden="true" />
                            </summary>
                            <div
                              data-client-factory-summary
                              className="mt-6 border-t border-[var(--fp-border)] pt-6"
                            >
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                              <div>
                                <p className="text-[11px] font-black uppercase tracking-[0.16em] text-[#5c7a13]">
                                  Información consolidada
                                </p>
                                <h5 className="mt-1 text-lg font-black text-[var(--fp-graphite)]">
                                  Resumen de Fábrica
                                </h5>
                                <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--fp-muted)]">
                                  Datos registrados en este crédito durante los pasos 1 y 2. Esta sección es únicamente informativa.
                                </p>
                              </div>
                              <span className="inline-flex w-fit items-center gap-2 rounded-full border border-[#c9df91] bg-[var(--fp-lime-soft)] px-3 py-1.5 text-xs font-black text-[#4f6f0c]">
                                <Info className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                                Solo lectura
                              </span>
                            </div>

                            <section
                              data-factory-step="1"
                              aria-labelledby="client-factory-step-one-title"
                              className="mt-6"
                            >
                              <div className="flex items-start gap-3">
                                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[var(--fp-lime-soft)] text-[#5c7a13]">
                                  <UserRound className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                                </span>
                                <div>
                                  <h6 id="client-factory-step-one-title" className="text-base font-black text-[var(--fp-graphite)]">
                                    Paso 1 · Cliente
                                  </h6>
                                  <p className="mt-1 text-sm text-[var(--fp-muted)]">
                                    Identificación, contacto, residencia y referencias registradas.
                                  </p>
                                </div>
                              </div>

                              <dl className="mt-4 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
                                <DossierInfoField label="Nombre completo" value={dossierText(selectedCredit.clienteNombre)} />
                                <DossierInfoField label="Primer nombre" value={creditClientNamePartDisplay(selectedCredit.clientePrimerNombre, selectedCredit.dataCreditoIdentityNameMode)} />
                                <DossierInfoField label="Primer apellido" value={creditClientNamePartDisplay(selectedCredit.clientePrimerApellido, selectedCredit.dataCreditoIdentityNameMode)} />
                                <DossierInfoField label="Tipo de documento" value={selectedCreditDocumentTypeLabel} />
                                <DossierInfoField label="Número de documento" value={dossierText(selectedCredit.clienteDocumento)} />
                                <DossierInfoField label="Fecha de expedición" value={dossierClientField("clienteFechaExpedicion", dossierDate(selectedCredit.clienteFechaExpedicion))} />
                                <DossierInfoField label="Fecha de nacimiento" value={dossierClientField("clienteFechaNacimiento", dossierDate(selectedCredit.clienteFechaNacimiento))} />
                                <DossierInfoField label="Género" value={dossierClientField("clienteGenero", selectedCreditGenderLabel)} />
                                <DossierInfoField label="Estado civil" value={dossierClientField("clienteEstadoCivil", selectedCreditMaritalStatusLabel)} />
                                <DossierInfoField label="Estrato" value={dossierClientField("clienteEstrato", selectedCredit.clienteEstrato ? `Estrato ${selectedCredit.clienteEstrato}` : "No registrado")} />
                                <DossierInfoField label="Celular / WhatsApp" value={selectedCredit.clienteTelefono ? `+57 ${selectedCredit.clienteTelefono}` : "No registrado"} />
                                <DossierInfoField label="Correo electrónico" value={dossierClientField("clienteCorreo", dossierText(selectedCredit.clienteCorreo))} />
                                <DossierInfoField label="Departamento de residencia" value={selectedCreditDepartmentLabel} />
                                <DossierInfoField label="Ciudad de residencia" value={dossierText(selectedCredit.clienteCiudad)} />
                                <DossierInfoField label="Dirección completa" value={dossierClientField("clienteDireccion", dossierText(selectedCredit.clienteDireccion))} className="sm:col-span-2 lg:col-span-3" />
                              </dl>

                              <div className="mt-5">
                                <div className="flex items-center gap-2">
                                  <IdCard className="h-5 w-5 text-[#5c7a13]" strokeWidth={1.8} aria-hidden="true" />
                                  <h6 className="text-sm font-black text-[var(--fp-graphite)]">
                                    Referencias familiares
                                  </h6>
                                </div>
                                {isCreditClientFieldRedacted(selectedCredit, "referenciasFamiliares") ? (
                                  <p className="mt-3 text-sm text-[var(--fp-muted)]">
                                    Referencias no visibles para este perfil
                                  </p>
                                ) : selectedCredit.referenciasFamiliares.length > 0 ? (
                                  <div role="list" className="mt-3 grid gap-5 md:grid-cols-2">
                                    {selectedCredit.referenciasFamiliares.map((reference, index) => (
                                      <div
                                        role="listitem"
                                        key={`${reference.nombre}-${reference.telefono}-${index}`}
                                        className="border-l-2 border-[#a6d51f] pl-4"
                                      >
                                        <p className="text-xs font-black uppercase tracking-[0.1em] text-[var(--fp-muted)]">
                                          Referencia {index + 1}
                                        </p>
                                        <dl className="mt-1 grid gap-x-4 sm:grid-cols-2">
                                          <DossierInfoField label="Nombre" value={dossierText(reference.nombre)} className="sm:col-span-2" />
                                          <DossierInfoField label="Parentesco" value={dossierText(reference.parentesco)} />
                                          <DossierInfoField label="Teléfono" value={reference.telefono ? `+57 ${reference.telefono}` : "No registrado"} />
                                        </dl>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <p className="mt-3 rounded-lg border border-dashed border-[var(--fp-border)] px-4 py-3 text-sm text-[var(--fp-muted)]">
                                    No hay referencias registradas en este crédito.
                                  </p>
                                )}
                              </div>
                            </section>

                            <section
                              data-factory-step="2"
                              aria-labelledby="client-factory-step-two-title"
                              className="mt-7 border-t border-[var(--fp-border)] pt-6"
                            >
                              <div className="flex items-start gap-3">
                                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-[var(--fp-lime-soft)] text-[#5c7a13]">
                                  <Smartphone className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
                                </span>
                                <div>
                                  <h6 id="client-factory-step-two-title" className="text-base font-black text-[var(--fp-graphite)]">
                                    Paso 2 · Equipo y financiación
                                  </h6>
                                  <p className="mt-1 text-sm text-[var(--fp-muted)]">
                                    {selectedFactoryUsesContractSnapshot
                                      ? "Equipo y condiciones originales aceptadas al crear este crédito."
                                      : "Expediente legado sin resumen contractual: se muestran los datos operativos disponibles."}
                                  </p>
                                </div>
                              </div>

                              <dl className="mt-4 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
                                <DossierInfoField label="Plataforma" value={selectedFactoryPlatform ? humanizeConstant(selectedFactoryPlatform) : "No registrado"} />
                                <DossierInfoField label="Marca" value={dossierText(selectedFactoryEquipmentBrand)} />
                                <DossierInfoField label="Modelo" value={dossierText(selectedFactoryEquipmentModel)} />
                                <DossierInfoField label="Referencia del equipo" value={dossierText(selectedFactoryEquipmentReference)} />
                                <DossierInfoField label="IMEI / deviceUid" value={dossierText(selectedFactoryImei)} className="sm:col-span-2" />
                                <DossierInfoField label="Precio de venta acordado" value={dossierCurrency(selectedFactoryEquipmentValue)} />
                                <DossierInfoField label="Cuota inicial" value={dossierAmountWithPercentage(selectedFactoryInitialPayment, selectedFactoryInitialPaymentPercentage)} />
                                <DossierInfoField label="Saldo base financiado" value={dossierCurrency(selectedFactoryFinancedBalance)} />
                                <DossierInfoField label="Intereses" value={dossierCurrency(selectedFactoryInterestValue)} />
                                <DossierInfoField label="Tasa de interés E.A." value={dossierPercentage(selectedFactoryInterestRate)} />
                                <DossierInfoField label="Fianza" value={dossierAmountWithPercentage(selectedFactorySuretyValue, selectedFactorySuretyPercentage)} />
                                <DossierInfoField label="Seguro" value={dossierAmountWithPercentage(selectedFactoryInsuranceValue, selectedFactoryInsurancePercentage)} />
                                {selectedFactoryLegacyCharges !== null ? (
                                  <DossierInfoField label="Cargos incorporados (legado)" value={dossierCurrency(selectedFactoryLegacyCharges)} />
                                ) : null}
                                <DossierInfoField label="Obligación total" value={dossierCurrency(selectedFactoryTotalObligation)} />
                                <DossierInfoField label="Número de cuotas" value={selectedFactoryInstallmentCount ? `${selectedFactoryInstallmentCount} cuotas` : "No registrado"} />
                                <DossierInfoField label="Frecuencia" value={selectedFactoryPaymentFrequency ? getPaymentFrequencyLabel(selectedFactoryPaymentFrequency) : "No registrado"} />
                                <DossierInfoField label="Valor de la cuota" value={dossierCurrency(selectedFactoryInstallmentValue)} />
                                <DossierInfoField label="Primer pago" value={dossierDate(selectedFactoryFirstPaymentDate)} />
                                <DossierInfoField label="Asesor" value={dossierText(selectedCreditAdvisorLabel)} />
                                <DossierInfoField label="Sede" value={dossierText(selectedCredit.sede.nombre)} />
                                <DossierInfoField label="Fecha de creación" value={dateTime(selectedCredit.createdAt)} className="sm:col-span-2 lg:col-span-3" />
                              </dl>
                            </section>
                            {canSeeInternalPricing && selectedCredit.desgloseInformativo ? (
                              <CreditInformativeBalancePanel breakdown={selectedCredit.desgloseInformativo} />
                            ) : null}
                            </div>
                          </details>
                        </section>

                        <aside className="rounded-lg border border-[#d8dee5] bg-white p-5 shadow-[0_4px_14px_rgba(16,24,40,0.05)]">
                          <h4 className="text-base font-black text-[#151a21]">Documentos y consultas</h4>
                          <div className="fp-client-quick-actions mt-4 space-y-2">
                            <button type="button" onClick={() => downloadPlanPagos()}>
                              <CalendarDays className="h-4 w-4" strokeWidth={1.8} />
                              Generar plan de pagos
                              <ChevronRight className="ml-auto h-4 w-4" strokeWidth={1.8} />
                            </button>
                            <button type="button" onClick={() => downloadExpedientePdf()}>
                              <Download className="h-4 w-4" strokeWidth={1.8} />
                              Descargar expediente PDF
                              <ChevronRight className="ml-auto h-4 w-4" strokeWidth={1.8} />
                            </button>
                            <button type="button" onClick={() => void openFirmaSeguroSignedDocument()} disabled={firmaSeguroRefreshing}>
                              <ShieldCheck className="h-4 w-4" strokeWidth={1.8} />
                              {firmaSeguroRefreshing ? "Consultando PDF..." : "Ver PDF firmado"}
                              <ChevronRight className="ml-auto h-4 w-4" strokeWidth={1.8} />
                            </button>
                          </div>
                          <div className="mt-5 border-t border-[#e5e9ee] pt-5">
                            <div className="flex items-start gap-3 rounded-lg border border-[#c9df91] bg-[#f7fbe9] p-4">
                              <ShieldCheck className="h-6 w-6 shrink-0 text-[#5c7a13]" strokeWidth={1.8} />
                              <div>
                                <p className="text-sm font-black text-[#4f6f0c]">Firma digital</p>
                                <p className="mt-1 text-xs leading-5 text-[#667085]">{selectedCreditDocumentsStatus}</p>
                              </div>
                            </div>
                          </div>
                        </aside>
                      </div>
                    ) : null}

                    {clientDossierTab === "credits" ? (
                      <section className="mt-4 space-y-3">
                        {sameClientCredits.map((credit) => (
                          <article key={`client-credit-${credit.id}`} className="flex flex-col gap-4 rounded-lg border border-[#d8dee5] bg-white p-5 shadow-[0_4px_14px_rgba(16,24,40,0.04)] sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <h4 className="font-black text-[#151a21]">{creditReportSadmin(credit) ? `Sadmin: ${creditReportSadmin(credit)}` : "PENDIENTE SADMIN"}</h4><p className="text-sm text-[#667085]">Folio interno: {credit.folio}</p>
                              <p className="mt-1 text-sm text-[#667085]">{credit.referenciaEquipo || "Equipo sin referencia"} · Saldo {paymentDisplayCurrency(credit.saldoPendiente)}</p>
                            </div>
                            <button type="button" onClick={() => { setSelectedId(credit.id); setShowLookupDetail(false); setClientDossierTab("summary"); }} className="fp-ui-button is-secondary">
                              Ver expediente
                            </button>
                          </article>
                        ))}
                      </section>
                    ) : null}

                    {clientDossierTab === "documents" ? (
                      <section className="mt-4 space-y-5">
                        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                        {[
                          ["Expediente PDF", () => downloadExpedientePdf()],
                          ["Plan de pagos", () => downloadPlanPagos()],
                          ["Ver PDF firmado", () => void openFirmaSeguroSignedDocument()],
                          ["Paz y salvo", () => downloadPazYSalvo()],
                        ].map(([label, action], index) => (
                          <button
                            key={String(label)}
                            type="button"
                            onClick={action as () => void}
                            disabled={(index === 2 && firmaSeguroRefreshing) || (index === 3 && selectedCredit.saldoPendiente > 0)}
                            className="flex min-h-28 flex-col items-start justify-between rounded-lg border border-[#d8dee5] bg-white p-4 text-left font-black text-[#151a21] shadow-[0_4px_14px_rgba(16,24,40,0.04)] transition hover:border-[#aab4bf] disabled:opacity-50"
                          >
                            <FileText className="h-5 w-5 text-[#5c7a13]" strokeWidth={1.8} />
                            {String(label)}
                          </button>
                        ))}
                        </div>
                        <CreditEvidenceGallery
                          creditId={selectedCredit.id}
                          clientName={selectedCredit.clienteNombre}
                        />
                      </section>
                    ) : null}

                    {clientDossierTab === "history" ? (
                      <details className="group mt-4 rounded-lg border border-[#d8dee5] bg-white shadow-[0_4px_14px_rgba(16,24,40,0.04)]">
                        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-5 font-black text-[#151a21] [&::-webkit-details-marker]:hidden">
                          <History className="h-5 w-5" strokeWidth={1.8} />
                          Historial de creditos ({sameClientCredits.length})
                          <ChevronRight className="ml-auto h-5 w-5 transition group-open:rotate-90" strokeWidth={1.8} />
                        </summary>
                        <div className="divide-y divide-[#e5e9ee] border-t border-[#e5e9ee]">
                          {sameClientCredits.map((credit) => (
                            <div key={`client-history-${credit.id}`} className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                              <div>
                                <p className="font-bold text-[#151a21]">{creditDisplayNumber(credit)} · {credit.estado}</p>
                                <p className="mt-1 text-sm text-[#667085]">Abierto {paymentDueDate(credit.fechaCredito)} · {paymentDisplayCurrency(credit.saldoPendiente)} pendiente</p>
                              </div>
                              <button type="button" onClick={() => openLookupDetail(credit.id)} className="fp-ui-button is-ghost">
                                Abrir
                                <ChevronRight className="h-4 w-4" strokeWidth={1.8} />
                              </button>
                            </div>
                          ))}
                        </div>
                      </details>
                    ) : null}
                  </div>
                ) : null}

                {clientLookupMode && showCreditManagement && (canAdmin || canSupervisor) ? <dialog ref={creditManagementRef} className="fp-client-management-dialog" aria-labelledby="credit-management-title" onCancel={() => setShowCreditManagement(false)} onClose={() => setShowCreditManagement(false)}>
                  <header><div><h2 id="credit-management-title">Gestionar crédito</h2><p>{creditReportSadmin(selectedCredit) ? "Sadmin: " + creditReportSadmin(selectedCredit) : "PENDIENTE SADMIN"} · {selectedCredit.clienteNombre}</p></div><button type="button" autoFocus onClick={() => setShowCreditManagement(false)} aria-label="Cerrar gestión">Cerrar</button></header>
                  {notice ? <p role="status" className={notice.tone === "red" ? "fp-client-management-error" : "fp-client-management-notice"}>{notice.text}</p> : null}
                  <div className="fp-client-management-controls">                            {(canAdmin || canSupervisor) ? (
                              <button
                                type="button"
                                onClick={() => {
                                  const actionLabel = selectedCredit.bloqueoMora
                                    ? "desbloquear mora"
                                    : "bloquear por mora";

                                  if (window.confirm(`Confirma la accion: ${actionLabel}.`)) {
                                    void runCommand("toggle-mora-lock");
                                  }
                                }}
                                disabled={runningCommand !== null}
                                aria-busy={runningCommand === "toggle-mora-lock"}
                              >
                                <LockKeyhole className="h-4 w-4" strokeWidth={1.8} />
                                {runningCommand === "toggle-mora-lock"
                                  ? selectedCredit.bloqueoMora
                                    ? "Desbloqueando mora..."
                                    : "Bloqueando por mora..."
                                  : selectedCredit.bloqueoMora
                                    ? "Desbloquear mora"
                                    : "Bloquear por mora"}
                                <ChevronRight className="ml-auto h-4 w-4" strokeWidth={1.8} />
                              </button>
                            ) : null}
                          {canAdmin ? (
                            <div className="mt-4 space-y-4 rounded-lg border border-[#d8dee5] bg-[#f8fafb] p-4">
                              <div>
                                <p className="text-xs font-black uppercase tracking-[0.14em] text-[#5c7a13]">
                                  Fechas de pago
                                </p>
                                <label className="mt-3 grid gap-2 text-xs font-bold text-[#475467]">
                                  Proximo pago
                                  <input
                                    type="date"
                                    value={nextDueDate}
                                    onChange={(event) => setNextDueDate(event.target.value)}
                                    className="h-11 rounded-lg border border-[#ccd7dd] bg-white px-3 text-sm font-bold text-[#151a21] outline-none transition focus:border-[#a6d51f] focus:ring-4 focus:ring-[#a6d51f]/15"
                                  />
                                </label>
                                <button
                                  type="button"
                                  onClick={() => { if (window.confirm("¿Confirmas actualizar la fecha de pago de este crédito?")) void runCommand("update-due-date"); }}
                                  disabled={!nextDueDate || runningCommand !== null}
                                  className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#111820] bg-[#111820] px-4 text-sm font-black text-white transition hover:bg-[#05070a] disabled:cursor-not-allowed disabled:border-[#d0d5dd] disabled:bg-[#e5e9ee] disabled:text-[#8a95a3]"
                                >
                                  <CalendarDays className="h-4 w-4" strokeWidth={1.8} />
                                  {runningCommand === "update-due-date"
                                    ? "Actualizando fecha..."
                                    : "Actualizar fecha de pago"}
                                </button>
                              </div>

                              <div className="border-t border-[#e5e9ee] pt-4">
                                <p className="text-xs font-black uppercase tracking-[0.14em] text-[#5c7a13]">
                                  Plan de pagos
                                </p>
                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                  <label className="grid gap-2 text-xs font-bold text-[#475467]">
                                    Cuotas
                                    <select
                                      value={planInstallments}
                                      onChange={(event) => setPlanInstallments(event.target.value)}
                                      className="h-11 rounded-lg border border-[#ccd7dd] bg-white px-3 text-sm font-bold text-[#151a21] outline-none transition focus:border-[#a6d51f] focus:ring-4 focus:ring-[#a6d51f]/15"
                                    >
                                      {Array.from(
                                        { length: MAX_CREDIT_INSTALLMENTS },
                                        (_, index) => String(index + 1)
                                      ).map((option) => (
                                        <option key={`client-plan-${option}`} value={option}>
                                          {option}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label className="grid gap-2 text-xs font-bold text-[#475467]">
                                    Frecuencia
                                    <select
                                      value={planFrequency}
                                      onChange={(event) => setPlanFrequency(event.target.value)}
                                      className="h-11 rounded-lg border border-[#ccd7dd] bg-white px-3 text-sm font-bold text-[#151a21] outline-none transition focus:border-[#a6d51f] focus:ring-4 focus:ring-[#a6d51f]/15"
                                    >
                                      {PAYMENT_FREQUENCY_OPTIONS.map((option) => (
                                        <option key={`client-plan-${option.value}`} value={option.value}>
                                          {option.label}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                </div>
                                <label className="mt-3 grid gap-2 text-xs font-bold text-[#475467]">
                                  Primer pago
                                  <input
                                    type="date"
                                    value={planFirstPaymentDate}
                                    onChange={(event) => setPlanFirstPaymentDate(event.target.value)}
                                    className="h-11 rounded-lg border border-[#ccd7dd] bg-white px-3 text-sm font-bold text-[#151a21] outline-none transition focus:border-[#a6d51f] focus:ring-4 focus:ring-[#a6d51f]/15"
                                  />
                                </label>
                                {planAdjustmentReasonControl}
                                <button
                                  type="button"
                                  onClick={() => void updateCreditPlan()}
                                  disabled={updatingPlan || runningCommand !== null || (canSeeInternalPricing && planAdjustmentReason.trim().length < 10)}
                                  className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-[#5c7a13] bg-[#a6d51f] px-4 text-sm font-black text-[#111820] transition hover:bg-[#b8eb24] disabled:cursor-not-allowed disabled:border-[#d0d5dd] disabled:bg-[#e5e9ee] disabled:text-[#8a95a3]"
                                >
                                  <CalendarDays className="h-4 w-4" strokeWidth={1.8} />
                                  {updatingPlan ? "Guardando plan..." : "Ajustar plan de pagos"}
                                </button>
                              </div>
                              {canSeeInternalPricing ? <CreditHistoricalPlanCorrectionPanel
                                key={`historical-plan-${selectedCredit.id}`}
                                creditId={selectedCredit.id}
                                revisionKey={JSON.stringify([selectedCredit.updatedAt, selectedCredit.totalAbonado, selectedCredit.ultimoAbonoAt])}
                                disabled={updatingPlan || runningCommand !== null || registeringPayment || loadingPayments || paymentBlockedByAnnulment}
                                onBusyChange={setPrincipalPaymentBusy}
                                onApplied={async () => {
                                  await loadCredits(true, activeSearch);
                                  await loadPayments(selectedCredit.id);
                                  setNotice({ tone: "emerald", text: "Plan histórico corregido. Los recibos y movimientos de caja se conservaron." });
                                }}
                              /> : null}
                            </div>
                          ) : null}
</div>
                </dialog> : null}

                {lookupMode && (!showLookupDetail || clientLookupMode) ? (
                  clientLookupMode ? null : (
                  <div className="flex flex-col gap-3 border-t border-slate-200 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-sm text-slate-600">
                      El detalle completo queda contraido para mantener esta vista limpia.
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowSearchResults(true)}
                      className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                    >
                      Cambiar credito
                    </button>
                  </div>
                  )
                ) : lookupMode && !deliveryMode && !clientLookupMode ? (
                  <div ref={lookupDetailPanelRef} className="fp-client-dossier-detail space-y-6">
                    <div className="fp-client-dossier-statusbar flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#8a6a24]">
                          Expediente operativo
                        </p>
                        <h3 className="mt-2 text-2xl font-black tracking-tight text-slate-950">
                          {selectedCredit.deliverableReady ? "Listo para entregar" : "No entregar todavia"}
                        </h3>
                        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
                          {selectedCredit.deliverableLabel ||
                            "Aun no hay una verificacion comercial disponible."}
                          {selectedCredit.equalityState
                            ? ` Estado remoto: ${selectedCredit.equalityState}.`
                            : ""}
                        </p>
                        <p className="mt-2 text-xs font-semibold text-slate-500">
                          Ultima revision: {dateTime(selectedCredit.equalityLastCheckAt)} | {selectedCreditLockStatus} | Ventana: {dateTime(selectedCredit.graceUntil)}
                        </p>
                      </div>

                      <div className="fp-client-detail-actions flex flex-wrap gap-2 lg:justify-end">
                        <button
                          type="button"
                          onClick={() => setShowLookupDetail(false)}
                          className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          Ocultar detalle
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSearchResults(true)}
                          className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          Cambiar credito
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadExpedientePdf()}
                          disabled={!selectedCredit}
                          className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          Expediente PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadPlanPagos()}
                          disabled={!selectedCredit}
                          className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          Plan de pagos
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadPazYSalvo()}
                          disabled={!selectedCredit || selectedCredit.saldoPendiente > 0}
                          className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          Paz y salvo
                        </button>
                        {canAdmin || canSupervisor ? (
                          <button
                            type="button"
                            onClick={() => void runCommand(selectedCreditLockCommand)}
                            disabled={!selectedCredit || runningCommand !== null}
                            className="rounded-[14px] border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                          >
                            {selectedCreditLockButtonLabel}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-3">
                      <section>
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Credito
                        </h4>
                        <div className="mt-2 border-y border-slate-200">
                          <DetailRow
                            label="Número de crédito y estado"
                            value={creditDisplayNumber(selectedCredit)}
                            detail={`${selectedCredit.estado} | ${selectedCreditPaymentStatusLabel}${creditDisplayNumber(selectedCredit) !== selectedCredit.folio ? ` | Folio interno: ${selectedCredit.folio}` : ""}`}
                          />
                          <DetailRow
                            label="Responsable"
                            value={selectedCreditAdvisorLabel}
                            detail={`Sede: ${selectedCredit.sede.nombre}`}
                          />
                          <DetailRow
                            label="Equipo"
                            value={selectedCreditEquipmentLabel}
                            detail={`IMEI: ${selectedCredit.imei || selectedCredit.deviceUid || "-"}`}
                          />
                          <DetailRow
                            label="Referencia pago"
                            value={selectedCredit.referenciaPago || "-"}
                            detail="Dato para recaudo y conciliacion"
                          />
                        </div>
                      </section>

                      <section>
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Cliente
                        </h4>
                        <div className="mt-2 border-y border-slate-200">
                          <DetailRow
                            label="Documento"
                            value={selectedCreditDocumentLabel}
                            detail={`Expedido: ${dateTime(selectedCredit.clienteFechaExpedicion)}`}
                          />
                          <DetailRow
                            label="Telefono y correo"
                            value={selectedCredit.clienteTelefono || "-"}
                            detail={selectedCredit.clienteCorreo || "Sin correo"}
                          />
                          <DetailRow
                            label="Nacimiento"
                            value={dateTime(selectedCredit.clienteFechaNacimiento)}
                            detail={`Genero: ${humanizeConstant(selectedCredit.clienteGenero)}`}
                          />
                          <DetailRow
                            label="Ubicacion"
                            value={
                              [
                                selectedCredit.clienteCiudad,
                                getColombiaDepartmentLabel(
                                  selectedCredit.clienteDepartamento
                                ),
                              ]
                                .filter(Boolean)
                                .join(", ") || "-"
                            }
                            detail={selectedCredit.clienteDireccion || "Sin direccion"}
                          />
                        </div>
                      </section>

                      <section>
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Cartera
                        </h4>
                        <div className="mt-2 border-y border-slate-200">
                          <DetailRow
                            label="Saldo pendiente"
                            value={currency(selectedCredit.saldoPendiente)}
                            detail={selectedCreditPaymentProgress}
                          />
                          <DetailRow
                            label="Monto y cuota"
                            value={currency(selectedCredit.montoCredito)}
                            detail={`Cuota comercial: ${currency(selectedCreditCommercialInstallment)} | ${selectedCredit.plazoMeses || "-"} cuotas`}
                          />
                          <DetailRow
                            label="Proximo pago"
                            value={dateTime(selectedCredit.fechaProximoPago)}
                            detail={`Primer pago: ${dateTime(selectedCredit.fechaPrimerPago)}`}
                          />
                          <DetailRow
                            label="Recaudo"
                            value={formatPercent(selectedCredit.porcentajeRecaudado)}
                            detail={`${selectedCredit.abonosCount} abono(s) | Ultimo: ${dateTime(selectedCredit.ultimoAbonoAt)}`}
                          />
                        </div>
                      </section>
                    </div>

                    <div className="grid gap-x-8 gap-y-6 border-t border-slate-200 pt-5 lg:grid-cols-2">
                      <section>
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Firma y documentos
                        </h4>
                        <div className="mt-2 border-y border-slate-200">
                          <DetailRow
                            label="Auditoria"
                            value={selectedCreditDocumentsStatus}
                            detail={selectedCreditCreatedLabel}
                          />
                          <DetailRow
                            label="Evidencia"
                            value={selectedCredit.contratoListo ? "Completa" : "Pendiente"}
                            detail={selectedCreditEvidenceStatus}
                          />
                          <DetailRow
                            label="OTP contrato"
                            value={selectedCredit.contratoOtpVerificadoAt ? "Verificado" : "Pendiente"}
                            detail={
                              [
                                selectedCredit.contratoOtpCanal,
                                selectedCredit.contratoOtpDestino,
                              ]
                                .filter(Boolean)
                                .join(" | ") || "Sin canal registrado"
                            }
                          />
                          <DetailRow
                            label="Firma"
                            value={selectedCreditDocumentsStatus}
                            detail={`Contrato: ${dateTime(selectedCredit.contratoAceptadoAt)} | Pagare: ${dateTime(selectedCredit.pagareAceptadoAt)}`}
                          />
                        </div>
                      </section>

                      <section>
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Referencias
                        </h4>
                        <div className="mt-2 border-y border-slate-200">
                          {selectedCredit.referenciasFamiliares?.length ? (
                            selectedCredit.referenciasFamiliares.map((reference, index) => (
                              <DetailRow
                                key={`${reference.nombre}-${index}`}
                                label={`Referencia familiar ${index + 1}`}
                                value={reference.nombre}
                                detail={`${reference.parentesco} | ${reference.telefono}`}
                              />
                            ))
                          ) : (
                            <p className="py-3 text-sm text-slate-500">
                              Este credito no tiene referencias familiares visibles.
                            </p>
                          )}
                        </div>
                      </section>
                    </div>

                    {sameClientCredits.length > 1 ? (
                      <section className="border-t border-slate-200 pt-5">
                        <h4 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                          Historial dentro de tu alcance
                        </h4>
                        <div className="mt-2 divide-y divide-slate-200 border-y border-slate-200">
                          {sameClientCredits.map((credit) => (
                            <div
                              key={`history-flat-${credit.id}`}
                              className="grid gap-2 py-3 text-sm md:grid-cols-[1.2fr_1fr_1fr_auto] md:items-center"
                            >
                              <div>
                                <p className="font-black text-slate-950">{creditDisplayNumber(credit)}</p>
                                <p className="text-xs text-slate-500">{credit.estado}</p>
                              </div>
                              <p className="text-slate-600">{credit.referenciaEquipo || credit.imei}</p>
                              <p className="font-semibold text-slate-700">{currency(credit.saldoPendiente)}</p>
                              <button
                                type="button"
                                onClick={() => openLookupDetail(credit.id)}
                                className="rounded-[14px] border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                              >
                                Abrir
                              </button>
                            </div>
                          ))}
                        </div>
                      </section>
                    ) : null}

                    {canAdmin && !clientLookupMode ? (
                      <section className="border-t border-slate-200 pt-5">
                        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
                          <div className="lg:w-56">
                            <p className="text-sm font-black uppercase tracking-[0.14em] text-slate-700">
                              Ajuste admin
                            </p>
                            <p className="mt-1 text-xs leading-5 text-slate-500">
                              Corregir plan de pagos.
                            </p>
                          </div>
                          <label className="grid gap-2 text-sm font-semibold text-slate-700">
                            Cuotas
                            <select
                              value={planInstallments}
                              onChange={(event) => setPlanInstallments(event.target.value)}
                              className="h-11 rounded-[14px] border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                            >
                              {Array.from(
                                { length: MAX_CREDIT_INSTALLMENTS },
                                (_, index) => String(index + 1)
                              ).map((option) => (
                                <option key={`lookup-plan-${option}`} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="grid gap-2 text-sm font-semibold text-slate-700">
                            Frecuencia
                            <select
                              value={planFrequency}
                              onChange={(event) => setPlanFrequency(event.target.value)}
                              className="h-11 rounded-[14px] border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                            >
                              {PAYMENT_FREQUENCY_OPTIONS.map((option) => (
                                <option key={`lookup-${option.value}`} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="grid gap-2 text-sm font-semibold text-slate-700">
                            Primer pago
                            <input
                              type="date"
                              value={planFirstPaymentDate}
                              onChange={(event) => setPlanFirstPaymentDate(event.target.value)}
                              className="h-11 rounded-[14px] border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                            />
                          </label>
                          {planAdjustmentReasonControl}
                          <button
                            type="button"
                            onClick={() => void updateCreditPlan()}
                            disabled={updatingPlan || runningCommand !== null || (canSeeInternalPricing && planAdjustmentReason.trim().length < 10)}
                            className="fp-ui-button is-primary"
                          >
                            {updatingPlan ? "Guardando..." : "Guardar plan"}
                          </button>
                        </div>
                      </section>
                    ) : null}
                  </div>
                ) : (
                  <div ref={lookupMode ? lookupDetailPanelRef : null} className="space-y-4">
                <div
                  className={[
                    "rounded-[24px] border px-5 py-5 shadow-sm",
                    deliveryClasses(selectedCredit.deliverableReady),
                  ].join(" ")}
                >
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <p className="text-xs font-semibold uppercase">
                        Estado operativo y entrega
                      </p>
                      <p className="mt-2 text-2xl font-black leading-tight">
                        {selectedCredit.deliverableReady
                          ? "Listo para entregar"
                          : "No entregar todavia"}
                      </p>
                      <p className="mt-3 max-w-3xl text-sm leading-6">
                        {selectedCredit.deliverableLabel ||
                          "Aun no hay una verificacion comercial disponible."}
                        {selectedCredit.equalityState
                          ? ` Estado remoto: ${selectedCredit.equalityState}.`
                          : ""}
                      </p>
                    </div>

                    <div className="grid gap-2 text-sm font-semibold lg:min-w-[260px]">
                      <span>Ultima revision: {dateTime(selectedCredit.equalityLastCheckAt)}</span>
                      <span>{selectedCreditLockStatus}</span>
                      <span>Ventana: {dateTime(selectedCredit.graceUntil)}</span>
                    </div>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <InfoTile
                    label="Número de crédito y estado"
                    value={creditDisplayNumber(selectedCredit)}
                    detail={
                      <span
                        className={[
                          "inline-flex rounded-full border px-3 py-1 text-xs font-semibold uppercase",
                          stateBadgeClasses(selectedCredit.estado),
                        ].join(" ")}
                      >
                        {selectedCredit.estado}
                      </span>
                    }
                    tone="white"
                  />
                  <InfoTile
                    label="Responsable"
                    value={selectedCreditAdvisorLabel}
                    detail={`Sede: ${selectedCredit.sede.nombre}`}
                    tone="slate"
                  />
                  <InfoTile
                    label="Equipo financiado"
                    value={selectedCreditEquipmentLabel}
                    detail={`Marca/modelo: ${
                      [selectedCredit.equipoMarca, selectedCredit.equipoModelo]
                        .filter(Boolean)
                        .join(" ") || "-"
                    } | IMEI: ${selectedCredit.imei || selectedCredit.deviceUid || "-"}`}
                    tone="sky"
                  />
                  <InfoTile
                    label="Auditoria"
                    value={selectedCreditDocumentsStatus}
                    detail={selectedCreditCreatedLabel}
                    tone={selectedCredit.contratoListo ? "emerald" : "amber"}
                  />
                </div>

                <div
                  className={[
                    "rounded-[24px] border border-[#e6dece] bg-white px-5 py-5",
                    deliveryMode ? "hidden" : "",
                  ].join(" ")}
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Ficha del cliente
                      </p>
                      <h3 className="mt-2 text-xl font-black tracking-tight text-slate-950">
                        Datos personales, contacto y referencias
                      </h3>
                    </div>

                    {canViewSavedCredits && (
                      <div className="flex flex-wrap gap-2">
                        {lookupMode && (
                          <button
                            type="button"
                            onClick={() => setShowLookupDetail(false)}
                            className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            Ocultar detalle
                          </button>
                        )}
                        {lookupMode && (
                          <button
                            type="button"
                            onClick={() => setShowSearchResults(true)}
                            className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                          >
                            Cambiar credito
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => downloadExpedientePdf()}
                          disabled={!selectedCredit}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          Expediente PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadPlanPagos()}
                          disabled={!selectedCredit}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                          >
                            Plan de pagos
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadPazYSalvo()}
                          disabled={!selectedCredit || selectedCredit.saldoPendiente > 0}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          Emitir paz y salvo
                        </button>
                        {canAdmin || canSupervisor ? (
                          <button
                            type="button"
                            onClick={() => void runCommand(selectedCreditLockCommand)}
                            disabled={!selectedCredit || runningCommand !== null}
                            className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                          >
                            {selectedCreditLockButtonLabel}
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    <InfoTile
                      label="Documento"
                      value={selectedCreditDocumentLabel}
                      detail={`Expedido: ${dateTime(selectedCredit.clienteFechaExpedicion)}`}
                      tone="white"
                    />
                    <InfoTile
                      label="Telefono"
                      value={selectedCredit.clienteTelefono || "-"}
                      detail={selectedCredit.clienteCorreo || "Sin correo"}
                      tone="white"
                    />
                    <InfoTile
                      label="Nacimiento"
                      value={dateTime(selectedCredit.clienteFechaNacimiento)}
                      detail={`Genero: ${humanizeConstant(selectedCredit.clienteGenero)}`}
                      tone="slate"
                    />
                    <InfoTile
                      label="Ubicacion"
                      value={
                        [
                          selectedCredit.clienteCiudad,
                          getColombiaDepartmentLabel(selectedCredit.clienteDepartamento),
                        ]
                          .filter(Boolean)
                          .join(", ") || "-"
                      }
                      detail={selectedCredit.clienteDireccion || "Sin direccion"}
                      tone="slate"
                    />
                    <InfoTile
                      label="Evidencia"
                      value={selectedCredit.contratoListo ? "Completa" : "Pendiente"}
                      detail={selectedCreditEvidenceStatus}
                      tone={selectedCredit.contratoListo ? "emerald" : "amber"}
                    />
                    <InfoTile
                      label="OTP contrato"
                      value={selectedCredit.contratoOtpVerificadoAt ? "Verificado" : "Pendiente"}
                      detail={[
                        selectedCredit.contratoOtpCanal,
                        selectedCredit.contratoOtpDestino,
                      ]
                        .filter(Boolean)
                        .join(" | ") || "Sin canal registrado"}
                      tone={selectedCredit.contratoOtpVerificadoAt ? "emerald" : "slate"}
                    />
                    <InfoTile
                      label="Firma"
                      value={selectedCreditDocumentsStatus}
                      detail={`Contrato: ${dateTime(selectedCredit.contratoAceptadoAt)} | Pagare: ${dateTime(
                        selectedCredit.pagareAceptadoAt
                      )}`}
                      tone={selectedCredit.contratoListo ? "emerald" : "amber"}
                    />
                    <InfoTile
                      label="IP firma"
                      value={selectedCredit.contratoIp || "-"}
                      detail={selectedCreditCreatedLabel}
                      tone="slate"
                    />
                  </div>

                  <div className="mt-4 grid gap-3 md:grid-cols-2">
                    {selectedCredit.referenciasFamiliares?.length ? (
                      selectedCredit.referenciasFamiliares.map((reference, index) => (
                        <div
                          key={`${reference.nombre}-${index}`}
                          className="rounded-2xl border border-[#d9e7ea] bg-[#f8fdff] px-4 py-4"
                        >
                          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                            Referencia familiar {index + 1}
                          </p>
                          <p className="mt-2 text-base font-black text-slate-950">
                            {reference.nombre}
                          </p>
                          <p className="mt-1 text-sm text-slate-600">
                            {reference.parentesco} | {reference.telefono}
                          </p>
                        </div>
                      ))
                    ) : (
                      <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-500 md:col-span-2">
                        Este credito no tiene referencias familiares visibles en el expediente.
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className={[
                    "grid gap-3 md:grid-cols-2 xl:grid-cols-4",
                    deliveryMode ? "hidden" : "",
                  ].join(" ")}
                >
                  <InfoTile
                    label="Referencia pago"
                    value={selectedCredit.referenciaPago || "-"}
                    detail="Dato para recaudo y conciliacion"
                    tone="white"
                  />
                  <InfoTile
                    label="Monto credito"
                    value={currency(selectedCredit.montoCredito)}
                    detail={`Valor equipo: ${currency(selectedCredit.valorEquipoTotal)}`}
                    tone="white"
                  />
                  <InfoTile
                    label="Cuota comercial"
                    value={currency(selectedCreditCommercialInstallment)}
                    detail={`${selectedCredit.plazoMeses || "-"} cuotas | ${getPaymentFrequencyLabel(
                      selectedCredit.frecuenciaPago
                    )}`}
                    tone="sky"
                  />
                  <InfoTile
                    label="Proximo pago"
                    value={dateTime(selectedCredit.fechaProximoPago)}
                    detail={`Primer pago: ${dateTime(selectedCredit.fechaPrimerPago)}`}
                    tone="amber"
                  />
                  <InfoTile
                    label="Base financiada"
                    value={currency(selectedCredit.saldoBaseFinanciado)}
                    detail={`Interes: ${currency(selectedCredit.valorInteres)}`}
                    tone="slate"
                  />
                  <InfoTile
                    label="Fianza"
                    value={currency(selectedCredit.valorFianza)}
                    detail={`Porcentaje: ${formatPercent(selectedCredit.fianzaPorcentaje)}`}
                    tone="slate"
                  />
                  {Number(selectedCredit.valorSeguro || 0) > 0 && (
                    <InfoTile
                      label="Seguro"
                      value={currency(Number(selectedCredit.valorSeguro || 0))}
                      detail={`Por cuota: ${formatPercent(selectedCredit.seguroCuotaPorcentaje)}`}
                      tone="slate"
                    />
                  )}
                  <InfoTile
                    label="Revision remota"
                    value={dateTime(selectedCredit.equalityLastCheckAt)}
                    detail={`Servicio: ${selectedCredit.equalityService || "-"}`}
                    tone="slate"
                  />
                  <InfoTile
                    label="Garantia"
                    value={dateTime(selectedCredit.warrantyUntil)}
                    detail={`Ventana temporal: ${dateTime(selectedCredit.graceUntil)}`}
                    tone="slate"
                  />
                </div>

                <div
                  className={[
                    "grid gap-3 md:grid-cols-2 xl:grid-cols-4",
                    deliveryMode ? "hidden" : "",
                  ].join(" ")}
                >
                  <InfoTile
                    label="Cuota inicial"
                    value={currency(selectedCredit.cuotaInicial)}
                    detail={`Inicial acumulada cliente: ${currency(clientInitialTotal)}`}
                    tone="emerald"
                  />
                  <InfoTile
                    label="Saldo pendiente"
                    value={currency(selectedCredit.saldoPendiente)}
                    detail={selectedCreditPaymentProgress}
                    tone={selectedCredit.saldoPendiente > 0 ? "amber" : "emerald"}
                  />
                  <InfoTile
                    label="Abonos recibidos"
                    value={currency(selectedCredit.totalAbonado)}
                    detail={`Acumulado cliente: ${currency(clientPaymentsTotal)}`}
                    tone="sky"
                  />
                  <InfoTile
                    label="Recaudo"
                    value={formatPercent(selectedCredit.porcentajeRecaudado)}
                    detail={`${selectedCredit.abonosCount} abono(s) | Ultimo: ${dateTime(
                      selectedCredit.ultimoAbonoAt
                    )}`}
                    tone="slate"
                  />
                </div>

                {canAdmin && !deliveryMode ? (
                  <div className="rounded-[24px] border border-[#d9e7ea] bg-white px-5 py-5 shadow-sm">
                    <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Ajuste admin
                        </p>
                        <h3 className="mt-2 text-xl font-black tracking-tight text-slate-950">
                          Corregir plan de pagos
                        </h3>
                      </div>

                      <div className="grid w-full gap-3 md:grid-cols-4 xl:max-w-4xl">
                        <label className="grid gap-2 text-sm font-semibold text-slate-700">
                          Cuotas
                          <select
                            value={planInstallments}
                            onChange={(event) => setPlanInstallments(event.target.value)}
                            className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                          >
                            {Array.from(
                              { length: MAX_CREDIT_INSTALLMENTS },
                              (_, index) => String(index + 1)
                            ).map((option) => (
                              <option key={`plan-${option}`} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="grid gap-2 text-sm font-semibold text-slate-700">
                          Frecuencia
                          <select
                            value={planFrequency}
                            onChange={(event) => setPlanFrequency(event.target.value)}
                            className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                          >
                            {PAYMENT_FREQUENCY_OPTIONS.map((option) => (
                              <option key={option.value} value={option.value}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="grid gap-2 text-sm font-semibold text-slate-700">
                          Primer pago
                          <input
                            type="date"
                            value={planFirstPaymentDate}
                            onChange={(event) => setPlanFirstPaymentDate(event.target.value)}
                            className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                          />
                        </label>

                        {planAdjustmentReasonControl}
                        <button
                          type="button"
                          onClick={() => void updateCreditPlan()}
                          disabled={updatingPlan || runningCommand !== null || (canSeeInternalPricing && planAdjustmentReason.trim().length < 10)}
                          className="fp-ui-button is-primary self-end"
                        >
                          {updatingPlan ? "Guardando..." : "Guardar plan"}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
                  </div>
                )}

                {lookupMode && !deliveryMode && !clientLookupMode && (
                  <div
                    ref={historySectionRef}
                    className="fp-client-history rounded-[24px] border border-[#dbe5ec] bg-white px-5 py-5 shadow-sm"
                  >
                    <div className="fp-client-history-heading flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Historial del cliente
                        </p>
                        <h3 className="mt-2 text-2xl font-black tracking-tight text-slate-950">
                          Creditos, documentos y acciones
                        </h3>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          Se muestran los creditos del mismo documento, telefono o nombre que estan dentro de tu alcance.
                        </p>
                      </div>

                      <div className="fp-client-history-actions flex flex-wrap gap-2">
                        <Link
                          href={buildCreditPaymentHref(selectedCredit)}
                          className="inline-flex items-center justify-center rounded-2xl border border-[#145a5a] bg-[#145a5a] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#0f4a4a]"
                        >
                          Abrir abonos
                        </Link>
                        <button
                          type="button"
                          onClick={() => downloadExpedientePdf()}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          Expediente PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => void openFirmaSeguroSignedDocument()}
                          disabled={firmaSeguroRefreshing}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                        >
                          {firmaSeguroRefreshing ? "Consultando PDF..." : "Ver PDF firmado"}
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadPlanPagos()}
                          className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50"
                        >
                          Plan de pagos
                        </button>
                      </div>
                    </div>

                    <div className="mt-5 space-y-3">
                      {sameClientCredits.map((credit) => (
                        <div
                          key={`history-${credit.id}`}
                          className={[
                            "fp-client-credit-item rounded-[24px] border px-4 py-4 transition",
                            credit.id === selectedCredit.id
                              ? "is-selected border-slate-950 bg-slate-950 text-white shadow-[0_18px_40px_rgba(15,23,42,0.18)]"
                              : "border-[#e6dece] bg-[#fcfaf6]",
                          ].join(" ")}
                        >
                          <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <p className="text-lg font-black tracking-tight">
                                  Credito #{creditDisplayNumber(credit)}
                                </p>
                                <span
                                  className={[
                                    "inline-flex rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em]",
                                    credit.id === selectedCredit.id
                                      ? "border-white/20 bg-white/10 text-white"
                                      : stateBadgeClasses(credit.estado),
                                  ].join(" ")}
                                >
                                  {credit.estado}
                                </span>
                              </div>
                              <p
                                className={[
                                  "mt-2 text-sm",
                                  credit.id === selectedCredit.id
                                    ? "text-slate-300"
                                    : "text-slate-600",
                                ].join(" ")}
                              >
                                Aperturado: {dateTime(credit.fechaCredito)}
                              </p>
                              <p
                                className={[
                                  "mt-1 text-sm",
                                  credit.id === selectedCredit.id
                                    ? "text-slate-300"
                                    : "text-slate-600",
                                ].join(" ")}
                              >
                                Equipo: {credit.referenciaEquipo || credit.imei}
                              </p>
                              <p
                                className={[
                                  "mt-1 text-sm",
                                  credit.id === selectedCredit.id
                                    ? "text-slate-300"
                                    : "text-slate-600",
                                ].join(" ")}
                              >
                                Sede: {credit.sede.nombre} | Asesor:{" "}
                                {credit.vendedor?.nombre || credit.usuario.nombre}
                              </p>
                            </div>

                            <div className="grid gap-2 text-sm xl:text-right">
                              <p className={credit.id === selectedCredit.id ? "text-slate-300" : "text-slate-600"}>
                                Valor: <span className="font-bold">{currency(credit.montoCredito)}</span>
                              </p>
                              <p className={credit.id === selectedCredit.id ? "text-slate-300" : "text-slate-600"}>
                                Inicial: <span className="font-bold">{currency(credit.cuotaInicial)}</span>
                              </p>
                              <p className={credit.id === selectedCredit.id ? "text-slate-300" : "text-slate-600"}>
                                Pendiente: <span className="font-bold">{currency(credit.saldoPendiente)}</span>
                              </p>
                              <p className={credit.id === selectedCredit.id ? "text-slate-300" : "text-slate-600"}>
                                Proximo pago: <span className="font-bold">{dateTime(credit.fechaProximoPago)}</span>
                              </p>
                              <p className={credit.id === selectedCredit.id ? "text-slate-300" : "text-slate-600"}>
                                Docs: <span className="font-bold">{credit.contratoListo ? "Completos" : "Pendientes"}</span>
                              </p>
                            </div>
                          </div>

                          <div className="mt-4 flex flex-wrap gap-2">
                            <Link
                              href={buildCreditPaymentHref(credit)}
                              className={[
                                "inline-flex items-center justify-center rounded-2xl px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border border-white/15 bg-white/10 text-white hover:bg-white/16"
                                  : "border border-[#145a5a] bg-[#145a5a] text-white hover:bg-[#0f4a4a]",
                              ].join(" ")}
                            >
                              Abono
                            </Link>
                            <button
                              type="button"
                              onClick={() => openLookupDetail(credit.id)}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
                              ].join(" ")}
                            >
                              Ver detalle
                            </button>
                            <button
                              type="button"
                              onClick={() => createNewSaleFromClient(credit.id)}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
                              ].join(" ")}
                            >
                              Nueva venta
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadExpedientePdf(credit.id)}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
                              ].join(" ")}
                            >
                              Expediente PDF
                            </button>
                            <button
                              type="button"
                              onClick={() => void openFirmaSeguroSignedDocument(credit.id)}
                              disabled={firmaSeguroRefreshing}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16 disabled:opacity-40"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50",
                              ].join(" ")}
                            >
                              Ver PDF firmado
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadPlanPagos(credit.id)}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
                              ].join(" ")}
                            >
                              Plan de pagos
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadPazYSalvo(credit.id)}
                              disabled={credit.saldoPendiente > 0}
                              className={[
                                "rounded-2xl border px-4 py-2.5 text-sm font-semibold transition",
                                credit.id === selectedCredit.id
                                  ? "border-white/15 bg-white/10 text-white hover:bg-white/16 disabled:opacity-40"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50",
                              ].join(" ")}
                            >
                              Emitir paz y salvo
                            </button>
                            {credit.id === selectedCredit.id ? (
                              <button
                                type="button"
                                onClick={() => void runCommand(selectedCreditLockCommand)}
                                disabled={runningCommand !== null}
                                className="rounded-2xl border border-white/15 bg-white/10 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-white/16 disabled:opacity-50"
                              >
                                {selectedCreditLockButtonLabel}
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <section
          className={
            paymentsView
              ? selectedCredit
                ? "mt-6"
                : "hidden"
              : lookupMode && showResultsPanel
                ? deliveryMode
                  ? activeSearch && !selectedCredit
                    ? "mt-6"
                    : "hidden"
                  : "mt-8"
                : "hidden"
          }
        >
          {showResultsPanel && !paymentsView && (
          <div className="rounded-[30px] border border-[#e7ddcd] bg-[linear-gradient(180deg,#ffffff_0%,#fbf8f2_100%)] p-6 shadow-[0_18px_50px_rgba(15,23,42,0.07)]">
            <div className="flex items-end justify-between gap-4">
              <div>
                <div className="inline-flex rounded-full border border-[#e7dccb] bg-[#faf7f1] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-600">
                  {paymentsView
                    ? "Seleccion de cliente"
                    : deliveryMode
                      ? "Estado de entrega"
                      : "Clientes / creditos"}
                </div>
                <h2 className="mt-4 text-2xl font-black tracking-tight text-slate-950">
                  {paymentsView
                    ? "Credito encontrado"
                    : deliveryMode
                      ? "Resultado de la consulta"
                      : "Resultados de busqueda"}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => {
                  void loadCredits(true, activeSearch);
                }}
                disabled={loadingList}
                className="rounded-2xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
              >
                {loadingList ? "Actualizando..." : "Recargar"}
              </button>
            </div>

            <p className="mt-3 text-sm leading-6 text-slate-600">
              {paymentsView
                ? activeSearch
                  ? `Mostrando coincidencias para "${activeSearch}".`
                  : "Selecciona un cliente para abrir la vista de recaudo."
                : activeSearch
                  ? `Mostrando coincidencias para "${activeSearch}".`
                  : lookupMode
                    ? deliveryMode
                      ? "Sin filtro activo. Ingresa cedula o IMEI para validar la entrega."
                      : "Sin filtro activo. La vista queda vacia hasta que busques un cliente o credito."
                    : "Sin filtro activo. Se muestran los creditos mas recientes dentro de tu alcance."}
            </p>

            <div className="mt-5 space-y-3">
              {!credits.length && !loadingList ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                  {deliveryMode
                    ? "No encontramos un credito con esa cedula o IMEI."
                    : "No encontramos clientes o creditos con ese criterio de busqueda."}
                </div>
              ) : (
                <>
                {credits.map((credit) => (
                  <button
                    key={credit.id}
                    type="button"
                    onClick={() => {
                      if (lookupMode) {
                        openLookupCredit(credit.id);
                        return;
                      }
                      setSelectedId(credit.id);
                      if (paymentsView) {
                        setShowPaymentResults(false);
                      }
                    }}
                    className={[
                      "w-full rounded-[24px] border px-4 py-4 text-left transition",
                      selectedId === credit.id
                        ? "border-slate-950 bg-slate-950 text-white shadow-[0_18px_40px_rgba(15,23,42,0.18)]"
                        : "border-[#e6dece] bg-white hover:-translate-y-0.5 hover:shadow-sm",
                    ].join(" ")}
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p
                          className={[
                            "text-[11px] font-semibold uppercase tracking-[0.18em]",
                            selectedId === credit.id ? "text-slate-300" : "text-slate-500",
                          ].join(" ")}
                        >
                          {creditDisplayNumber(credit)}
                        </p>
                        <p className="mt-2 text-lg font-black tracking-tight">
                          {credit.clienteNombre}
                        </p>
                        <p
                          className={[
                            "mt-1 text-sm",
                            selectedId === credit.id ? "text-slate-300" : "text-slate-500",
                          ].join(" ")}
                        >
                          {credit.clienteDocumento || credit.clienteTelefono || "Sin dato principal"}
                        </p>
                        <p
                          className={[
                            "mt-1 text-sm",
                            selectedId === credit.id ? "text-slate-400" : "text-slate-400",
                          ].join(" ")}
                        >
                          {credit.referenciaEquipo || credit.imei}
                        </p>
                      </div>

                      <div className="text-right">
                        <span
                          className={[
                            "rounded-full border px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.18em]",
                            selectedId === credit.id
                              ? "border-white/20 bg-white/10 text-white"
                              : stateBadgeClasses(credit.estado),
                          ].join(" ")}
                        >
                          {credit.deliverableReady ? "Entregable" : credit.estado}
                        </span>
                        <p
                          className={[
                            "mt-3 text-sm font-semibold",
                            selectedId === credit.id ? "text-slate-200" : "text-slate-700",
                          ].join(" ")}
                        >
                          Saldo: {currency(credit.saldoPendiente)}
                        </p>
                      </div>
                    </div>
                  </button>
                ))}
                </>
              )}
            </div>
          </div>
          )}

          {paymentsView && selectedCredit && (
          <div className="mt-5 space-y-5">
            {selectedCredit ? (
              <section className="fp-payment-client-bar">
                <div className="flex min-w-0 items-center gap-4">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#f2f9df] text-[#4f6f0c]">
                    <UserRound className="h-6 w-6" strokeWidth={1.8} />
                  </span>
                  <div className="min-w-0">
                    <h2 className="truncate text-xl font-black text-[#151a21] sm:text-2xl">
                      {selectedCredit.clienteNombre}
                    </h2>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold text-[#667085]">
                      <span>CC {String(selectedCredit.clienteDocumento || "").replace(/[.\s]/g, "") || "Sin identificación"}</span>
                      <span className="hidden h-5 w-px bg-[#d8dee5] sm:block" aria-hidden="true" />
                      <span data-payment-state={paymentOverview?.estadoPago}
                        className={
                          paymentOverview?.estadoPago === "MORA"
                            ? "text-[#b42318]"
                            : paymentOverview?.estadoPago === "PAGADO"
                              ? "text-[#475467]"
                              : "text-[#4f6f0c]"
                        }
                      >
                        {paymentOverview?.estadoPago === "MORA"
                          ? "En mora"
                          : paymentOverview?.estadoPago === "PAGADO"
                            ? "Pagado"
                            : "Al dia"}
                      </span>
                      <span className="hidden h-5 w-px bg-[#d8dee5] sm:block" aria-hidden="true" />
                      <span>{paymentOverview?.paidCount || 0} pagadas</span><span aria-hidden="true">·</span>
                      <span>{paymentOverview?.pendingCount || 0} pendientes</span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <button
                    type="button"
                    onClick={() => setShowPaymentResults(true)}
                    disabled={principalPaymentBusy || registeringPayment}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[#d0d5dd] bg-white px-4 text-sm font-bold text-[#344054] transition hover:bg-[#f9fafb]"
                  >
                    <UserSearch className="h-4 w-4" strokeWidth={1.8} />
                    Cambiar cliente
                  </button>
                  <button
                    type="button"
                    onClick={() => paymentsTab === "history" ? setPaymentsTab("pay") : focusHistory()}
                    disabled={principalPaymentBusy || registeringPayment}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[#98a2b3] bg-white px-4 text-sm font-bold text-[#344054] transition hover:bg-[#f9fafb]"
                  >
                    <History className="h-4 w-4" strokeWidth={1.8} />
                    {paymentsTab === "history" ? "Volver al pago" : "Historial"}
                  </button>
                </div>
              </section>
            ) : null}

            {!selectedCredit ? null : (
              <>
                {false && (
                <div className="mt-6 grid gap-3 md:grid-cols-2">
                  <div className="rounded-2xl border border-[#e6dece] bg-white px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                      Cliente
                    </p>
                    <p className="mt-2 text-lg font-black text-slate-950">
                      {selectedCredit?.clienteNombre}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {selectedCredit?.clienteDocumento || selectedCredit?.clienteTelefono || "Sin identificacion"}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-[#e6dece] bg-white px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                      Referencia de pago
                    </p>
                    <p className="mt-2 text-lg font-black text-slate-950">
                      {selectedCredit?.referenciaPago || "-"}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-emerald-700">
                      Inicial
                    </p>
                    <p className="mt-2 text-lg font-black text-emerald-900">
                      {paymentDisplayCurrency(paymentOverview?.cuotaInicial || 0)}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-amber-700">
                      Saldo pendiente
                    </p>
                    <p className="mt-2 text-lg font-black text-amber-900">
                      {paymentDisplayCurrency(paymentOverview?.saldoPendiente || 0)}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-sky-200 bg-sky-50 px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-sky-700">
                      Abonos recibidos
                    </p>
                    <p className="mt-2 text-lg font-black text-sky-900">
                      {paymentDisplayCurrency(paymentOverview?.totalAbonado || 0)}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-slate-50 px-4 py-4">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                      Estado de cartera
                    </p>
                    <p className="mt-2 text-lg font-black text-slate-950">
                      {paymentOverview?.estadoPago === "MORA"
                        ? "En mora"
                        : paymentOverview?.estadoPago === "PAGADO"
                          ? "Pagado"
                          : "Al dia"}
                    </p>
                    <p className="mt-1 text-sm text-slate-500">
                      {paymentOverview?.paidCount || 0} pagadas ·{" "}
                      {paymentOverview?.pendingCount || 0} pendientes ·{" "}
                      {paymentOverview?.overdueCount || 0} en mora
                    </p>
                  </div>
                </div>
                )}

                {false && (
                <div className="mt-6 rounded-[24px] border border-[#d9e6ea] bg-white px-5 py-5 shadow-[0_12px_24px_rgba(15,23,42,0.05)]">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                        Cliente
                      </p>
                      <h3 className="mt-2 text-2xl font-black tracking-tight text-slate-950">
                        {selectedCredit?.clienteNombre}
                      </h3>
                      <p className="mt-1 text-sm text-slate-600">
                        {selectedCredit?.clienteDocumento || selectedCredit?.clienteTelefono || "Sin identificacion"}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      <span className="inline-flex rounded-full bg-[#ff7a30] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-white">
                        {paymentOverview?.estadoPago === "MORA"
                          ? "Mora"
                          : paymentOverview?.estadoPago === "PAGADO"
                            ? "Pagado"
                            : "Al dia"}
                      </span>
                      <span className="inline-flex rounded-full bg-[#111111] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-white">
                        {paymentOverview?.overdueCount || 0} en mora
                      </span>
                      <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-700">
                        {paymentOverview?.paidCount || 0} pagadas
                      </span>
                      <span className="inline-flex rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-700">
                        {paymentOverview?.pendingCount || 0} pendientes
                      </span>
                    </div>
                  </div>
                </div>
                )}

                {paymentsTab === "pay" ? (
                <>
                {paymentBlockedByAnnulment ? (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-5 py-5 text-red-800">
                    <p className="text-[11px] font-black uppercase tracking-[0.18em]">
                      Recaudo bloqueado
                    </p>
                    <h3 className="mt-2 text-2xl font-black text-red-900">
                      Credito anulado
                    </h3>
                    <p className="mt-2 text-sm font-semibold leading-6">
                      Este credito fue anulado. No se pueden registrar cuotas,
                      pagos por Wompi ni movimientos nuevos sobre esta venta.
                    </p>
                  </div>
                ) : null}
                <div className="fp-payment-operation-tabs" role="tablist" aria-label="Operación del pago">
                  <button type="button" role="tab" id="payment-installments-tab" aria-controls="payment-checkout-panel" aria-selected={paymentOperation==="installments"} disabled={registeringPayment||principalPaymentBusy} onClick={()=>{setPaymentOperation("installments");setPaymentRegisterMode("INSTALLMENTS");}}><FileText aria-hidden="true"/>Pago de cuotas</button>
                  <button type="button" role="tab" id="payment-principal-tab" aria-controls="payment-principal-panel" aria-selected={paymentOperation==="principal"} disabled={!canSeeInternalPricing||registeringPayment||principalPaymentBusy||loadingPayments||paymentBlockedByAnnulment} title={!canSeeInternalPricing?"Operación no habilitada para este perfil":undefined} onClick={()=>{setPaymentOperation("principal");setPaymentRegisterMode("INSTALLMENTS");}}><PieChart aria-hidden="true"/>Abono a capital</button>
                  <button
                    type="button"
                    role="tab"
                    id="payment-payoff-tab"
                    aria-controls="payment-checkout-panel"
                    aria-selected={paymentOperation === "payoff"}
                    disabled={registeringPayment || principalPaymentBusy || loadingPayments || paymentBlockedByAnnulment || !earlyPayoffAvailable}
                    onClick={() => {
                      setPaymentOperation("payoff");
                      selectEarlyPayoffPayment();
                    }}
                  >
                    <LockKeyhole aria-hidden="true" />
                    <span>
                      Liquidación anticipada
                      {(!earlyPayoffAvailable || paymentBlockedByAnnulment) &&
                        <small>{loadingPayments ? "Consultando saldo…" : earlyPayoffUnavailableReason}</small>}
                    </span>
                  </button>
                </div>
                {paymentOperation === "principal" && canSeeInternalPricing && paymentSummary?.id === selectedCredit.id && (
                  <div id="payment-principal-panel" role="tabpanel" aria-labelledby="payment-principal-tab"><CreditPrincipalPaymentPanel
                    key={selectedCredit.id}
                    initiallyExpanded
                    credit={{
                      id: selectedCredit.id,
                      cuotaHabitual: Number(selectedCredit.valorCuota || 0),
                      numeroProximaCuota: paymentSummary.nextInstallment?.numero ?? null,
                      planCapitalVigente: paymentSummary.planCapitalVigente,
                      revisionKey: JSON.stringify([
                        paymentSummary.totalAbonado,
                        paymentSummary.saldoPendiente,
                        paymentSummary.ultimoAbonoAt,
                        paymentSummary.planCapitalVigente,
                      ]),
                    }}
                    disabled={registeringPayment || loadingPayments || paymentBlockedByAnnulment || paymentOverview?.estadoPago === "PAGADO"}
                    onBusyChange={setPrincipalPaymentBusy}
                    onApplied={async () => {
                      await loadPayments(selectedCredit.id);
                      await loadCredits(true, activeSearch);
                    }}
                  />
                  </div>
                )}
                <div className="fp-payment-checkout" id="payment-checkout-panel" role="tabpanel" aria-labelledby={paymentOperation==="payoff"?"payment-payoff-tab":"payment-installments-tab"} hidden={paymentOperation==="principal"}>
                <section className="fp-payment-plan fp-payment-summary rounded-lg border border-[#d9e1e7] bg-white p-5 shadow-[0_5px_18px_rgba(16,24,40,0.04)]">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-xl font-black text-slate-950">Resumen del pago</h3>
                    <span className="inline-flex rounded-lg border border-[#c9df91] bg-[#f7fbe9] px-3 py-1.5 text-xs font-bold text-[#4f6f0c]">
                      {isEarlyPayoffMode
                        ? "Liquidacion total"
                        : `${selectedInstallmentNumbers.length} ${selectedInstallmentNumbers.length === 1 ? "cuota seleccionada" : "cuotas seleccionadas"}`}
                    </span>
                  </div>

                  <div className="fp-payment-summary-fields mt-5 grid gap-4">
                    <div className="fp-payment-selected-summary text-[#151a21]">
                      <p className="text-sm font-semibold text-[#667085]">Total a aplicar</p>
                      <p className="mt-1 text-4xl font-black text-[#151a21]">
                        {paymentDisplayCurrency(displayAppliedPaymentAmount)}
                      </p>
                      {isEarlyPayoffMode && earlyPayoffSummary ? (
                        <p className="mt-3 text-xs font-semibold text-[#667085]">
                          Saldo anterior {paymentDisplayCurrency(earlyPayoffSummary.saldoObligacion)}.
                          Condonacion: {paymentDisplayCurrency(earlyPayoffSummary.condonacion)}.
                        </p>
                      ) : null}
                      {!isEarlyPayoffMode && selectedInstallmentNumbers.length ? (
                        <p className="mt-2 text-xs font-semibold text-[#667085]">
                          Cuotas {selectedInstallmentNumbers.join(", ")}
                        </p>
                      ) : null}
                    </div>

                    <div className="fp-payment-cash-fields">
                      <div className="grid gap-4">
                        <details className="fp-payment-adjust-amount"><summary>Abono parcial u otro valor</summary>
                          <label htmlFor="payment-amount-to-apply" className="mb-2 block text-sm font-semibold text-slate-700">Monto a abonar</label>
                          <input
                            id="payment-amount-to-apply"
                            value={currencyInputValue(paymentValue)}
                            onChange={(event) =>
                              setPaymentValue(String(event.target.value || "").replace(/\D/g, ""))
                            }
                            aria-label="Total a aplicar"
                            inputMode="numeric"
                            placeholder="$ 50.000"
                            disabled={paymentBlockedByAnnulment || isEarlyPayoffMode}
                            className="h-12 w-full rounded-lg border border-[#d0d5dd] bg-white px-4 text-lg font-black text-slate-950 outline-none transition focus:border-[#7ca613] focus:ring-4 focus:ring-[#b7e63d]/20"
                          />
                          {selectedOverdueTotal>0&&<p className="mt-2 text-sm text-slate-600">Mora en la selección: {paymentDisplayCurrency(selectedOverdueTotal)}</p>}
                        </details>

                        <div>
                          <label className="mb-2 block text-sm font-black text-[#151a21]">
                            Valor recibido
                          </label>
                          <input
                            value={currencyInputValue(receivedPaymentValue)}
                            onChange={(event) =>
                              setReceivedPaymentValue(String(event.target.value || "").replace(/\D/g, ""))
                            }
                            aria-label="Valor recibido"
                            inputMode="numeric"
                            placeholder="$ 0"
                            disabled={paymentBlockedByAnnulment}
                            className="h-12 w-full rounded-lg border border-[#98a2b3] bg-white px-4 text-lg font-black text-slate-950 outline-none transition focus:border-[#7ca613] focus:ring-4 focus:ring-[#b7e63d]/20"
                          />
                        </div>
                      </div>
                      {selectedInstallmentNumbers.length > 0 || isEarlyPayoffMode ? (
                        <div
                          className={[
                            "mt-4 rounded-lg border px-4 py-3",
                            paymentOverCreditAmount > 0 ||
                            paymentShortfallAmount > 0
                              ? "border-red-200 bg-red-50 text-red-800"
                              : isPartialInstallmentPayment
                                ? "border-amber-200 bg-amber-50 text-amber-800"
                              : paymentChangeAmount > 0
                                ? "border-[#c9df91] bg-[#f7fbe9] text-[#4f6f0c]"
                                : paymentAdvanceAmount > 0
                              ? "border-[#c9df91] bg-[#f2f9df] text-[#4f6f0c]"
                                  : "border-slate-200 bg-slate-50 text-slate-700",
                          ].join(" ")}
                        >
                          <p className="text-[11px] font-black uppercase tracking-[0.16em]">
                            {isEarlyPayoffMode && paymentChangeAmount <= 0 && paymentOverCreditAmount <= 0
                              ? "Liquidacion lista"
                              : paymentOverCreditAmount > 0
                              ? "Supera saldo pendiente"
                              : paymentShortfallAmount > 0
                                ? "Falta por recibir"
                                : isPartialInstallmentPayment
                                  ? "Saldo pendiente de la selección"
                                : paymentChangeAmount > 0
                                  ? "Cambio para entregar"
                                  : paymentAdvanceAmount > 0
                                    ? "Abono a proximas cuotas"
                                    : "Cambio"}
                          </p>
                          <p className="mt-1 text-2xl font-black">
                            {isEarlyPayoffMode && paymentChangeAmount <= 0 && paymentOverCreditAmount <= 0
                              ? paymentDisplayCurrency(earlyPayoffRoundedTotal)
                              : paymentOverCreditAmount > 0
                              ? paymentDisplayCurrency(paymentOverCreditAmount)
                              : paymentShortfallAmount > 0
                                  ? paymentDisplayCurrency(paymentShortfallAmount)
                                  : isPartialInstallmentPayment
                                    ? paymentDisplayCurrency(selectedInstallmentCoverageShortfall)
                                  : paymentChangeAmount > 0
                                    ? paymentDisplayCurrency(paymentChangeAmount)
                                    : paymentAdvanceAmount > 0
                                      ? paymentDisplayCurrency(paymentAdvanceAmount)
                                      : "$ 0"}
                          </p>
                          {isPartialInstallmentPayment && paymentShortfallAmount <= 0 && paymentOverCreditAmount <= 0 ? (
                            <p className="mt-1 text-xs font-semibold">
                              Se registrará un abono parcial. El saldo pendiente conserva su vencimiento.
                            </p>
                          ) : null}
                          {paymentChangeAmount > 0 ? (
                            <p className="mt-1 text-xs font-semibold">
                              El cliente entrega {paymentDisplayCurrency(receivedPaymentAmount)} y el abono aplicado es {paymentDisplayCurrency(paymentAmountToApply)}.
                            </p>
                          ) : null}
                          {isEarlyPayoffMode && paymentChangeAmount <= 0 ? (
                            <p className="mt-1 text-xs font-semibold">
                              Se aplicara el capital pendiente y el sistema cerrara el credito.
                            </p>
                          ) : null}
                          {paymentAdvanceAmount > 0 ? (
                            <p className="mt-1 text-xs font-semibold">
                              Despues de cubrir la seleccion, {paymentDisplayCurrency(paymentAdvanceAmount)} se aplica a proximas cuotas.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <div>
                      <label className="mb-2 block text-sm font-semibold text-slate-700">
                        Metodo de pago
                      </label>
                      <div className="fp-payment-method-select"><Banknote aria-hidden="true"/><select aria-label="Método de pago" value={paymentMethod} onChange={event=>setPaymentMethod(event.target.value)} disabled={paymentBlockedByAnnulment||registeringPayment}>{PAYMENT_METHOD_OPTIONS.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select></div>
                    </div>
                  </div>

                  <div className="mt-4">
                    <label className="mb-2 block text-sm font-semibold text-slate-700">
                      Observacion (opcional)
                    </label>
                    <input
                      value={paymentObservation}
                      onChange={(event) => setPaymentObservation(event.target.value)}
                      placeholder="Escribe una observacion..."
                      maxLength={200}
                      disabled={paymentBlockedByAnnulment}
                      className="h-12 w-full rounded-lg border border-[#d0d5dd] bg-white px-4 text-base text-slate-900 outline-none transition focus:border-[#7ca613] focus:ring-4 focus:ring-[#b7e63d]/20"
                    />
                  </div>

                  <div className="mt-5">
                    <button
                      type="button"
                      onClick={() => setShowPaymentConfirmation(true)}
                      disabled={
                        registeringPayment ||
                        principalPaymentBusy ||
                        loadingPayments ||
                        paymentBlockedByAnnulment ||
                        paymentSubmitBlocked
                      }
                      className="inline-flex min-h-12 w-full items-center justify-center gap-3 rounded-lg bg-[#151a21] px-8 py-3 text-base font-black text-white shadow-[0_10px_22px_rgba(16,24,40,0.12)] transition hover:bg-[#272e38] disabled:opacity-50"
                    >
                      {paymentBlockedByAnnulment
                        ? "Credito anulado"
                          : registeringPayment
                            ? "Registrando..."
                          : isEarlyPayoffMode
                            ? `Liquidar ${paymentDisplayCurrency(earlyPayoffRoundedTotal)}`
                          : paymentAmountToApply > 0
                            ? `Registrar pago · ${paymentDisplayCurrency(displayAppliedPaymentAmount)}`
                            : "Registrar pago"}
                      <ArrowRight className="h-5 w-5 text-[#b7e63d]" strokeWidth={2} />
                    </button>


                    <p className="mt-5 flex items-center justify-center gap-2 text-xs font-semibold text-[#667085]">
                      <LockKeyhole className="h-4 w-4" strokeWidth={1.8} />
                      Se generara un comprobante automaticamente
                    </p>
                  </div>
                </section>

                <section className="fp-payment-installments rounded-lg border border-[#d9e1e7] bg-white p-5 shadow-[0_5px_18px_rgba(16,24,40,0.04)]">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                    <div>
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#6d8c19]">
                        Plan de pagos
                      </p>
                      <h3 className="mt-2 text-xl font-black text-slate-950">
                        Plan de pagos
                      </h3>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">

                      <button
                        type="button"
                        onClick={() => downloadPlanPagos()}
                        className="fp-payment-plan-download inline-flex items-center gap-2 rounded-lg border border-[#d0d5dd] bg-white px-4 py-2.5 text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb]"
                      >
                        <Download className="h-4 w-4" strokeWidth={1.8} />
                        Descargar plan
                      </button>
                    </div>
                  </div>

                      <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-bold text-[#344054]">
                        <input
                          type="checkbox"
                          checked={allPayableInstallmentsSelected}
                          onChange={(event) => toggleAllPayableInstallments(event.target.checked)}
                          disabled={!payableInstallments.length || registeringPayment || isEarlyPayoffMode}
                          className="h-4 w-4 rounded border-slate-300 accent-[#7ca613]"
                        />
                        Seleccionar todas
                      </label>
                  <div className="fp-payment-plan-table mt-4 overflow-x-auto rounded-lg border border-[#d9e1e7] bg-white">
                    <table className="w-full min-w-[620px] table-fixed text-left text-sm">
                      <thead className="bg-white text-xs font-bold text-[#475467]">
                        <tr>
                          <th className="px-4 py-3">Cuota</th>
                          <th className="px-4 py-3">Vencimiento</th>
                          <th className="px-4 py-3">Estado</th>
                          <th className="px-4 py-3 text-right">Valor</th>
                        </tr>
                      </thead>
                      <tbody className="space-y-2">
                        {(showAllPaymentInstallments?(paymentOverview?.plan||[]):payableInstallments.slice(0,7)).map((item) => (
                          <tr
                            key={item.numero}
                            className={[
                              "fp-payment-installment-row",
                              selectedInstallmentSet.has(String(item.numero)) ? "is-selected" : "",
                            ].join(" ")}
                          >
                            <td className="px-4 py-3 font-bold text-slate-950">
                              <label className="flex cursor-pointer items-center gap-3">
                                <input
                                  type="checkbox"
                                  checked={selectedInstallmentSet.has(String(item.numero))}
                                  disabled={
                                    item.saldoPendiente <= 0 ||
                                    registeringPayment ||
                                    paymentBlockedByAnnulment ||
                                    isEarlyPayoffMode
                                  }
                                  onChange={(event) =>
                                    updateSelectedInstallments(
                                      item.numero,
                                      event.target.checked
                                    )
                                  }
                                  className="h-4 w-4 rounded border-slate-300 accent-[#7ca613] focus:ring-[#b7e63d]"
                                />
                                <span>Cuota {item.numero}</span>
                              </label>
                            </td>
                            <td className="px-4 py-3 text-slate-600">
                              {paymentDueDate(item.fechaVencimiento)}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={[
                                  "inline-flex rounded-lg border px-2.5 py-1 text-[11px] font-bold uppercase",
                                  item.saldoPendiente <= 0
                                    ? "border-[#d3e8b5] bg-[#f1f8e5] text-[#427908]"
                                    : item.estaEnMora
                                    ? "border-red-200 bg-red-50 text-red-700"
                                    : item.numero === payableInstallments[0]?.numero
                                      ? "border-[#d6e4fb] bg-[#eef4ff] text-[#2e5d9f]"
                                      : "border-amber-200 bg-amber-50 text-amber-700",
                                ].join(" ")}
                              >
                                {item.saldoPendiente <= 0 ? "Pagada" : item.estaEnMora ? "Vencida" : item.numero === payableInstallments[0]?.numero ? "Próxima" : "Pendiente"}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right font-black text-slate-950">
                              {paymentDisplayCurrency(item.saldoPendiente<=0?item.valorProgramado:item.saldoPendiente)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!payableInstallments.length ? (
                      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm text-slate-500">
                        {loadingPayments
                          ? "Cargando cuotas pendientes..."
                          : paymentOverview?.plan?.length
                            ? "Este credito no tiene cuotas pendientes."
                            : "El plan se cargara al consultar los abonos del credito."}
                      </div>
                    ) : null}
                  </div>
                  <footer className="fp-payment-plan-footer"><button type="button" onClick={()=>setShowAllPaymentInstallments(value=>!value)}><ChevronDown aria-hidden="true"/>{showAllPaymentInstallments?"Ver menos cuotas":"Ver todas las cuotas"}</button><button type="button" disabled={registeringPayment} onClick={()=>{setSelectedInstallmentNumbers([]);setPaymentValue("");setReceivedPaymentValue("");setPaymentObservation("");setPaymentMethod("EFECTIVO");setPaymentRegisterMode("INSTALLMENTS");setPaymentOperation("installments");}}><RotateCcw aria-hidden="true"/>Limpiar selección</button></footer>
                </section>
                </div>

                {latestActivePayment ? (
                  <section className="fp-payment-last-receipt">
                    <span className="grid h-10 w-10 place-items-center rounded-lg bg-[#f2f9df] text-[#5c7a13]">
                      <ReceiptText className="h-5 w-5" strokeWidth={1.8} />
                    </span>
                    <div>
                      <p className="text-xs font-bold text-[#667085]">Ultimo pago</p>
                      <p className="mt-1 text-sm font-black text-[#151a21]">
                        {dateTime(latestActivePayment.fechaAbono)} · {paymentMethodLabel(latestActivePayment.metodoPago)} · {paymentDisplayCurrency(latestActivePayment.valor)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => downloadPaymentReceipt(latestActivePayment)}
                      className="ml-auto inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d8dee5] bg-white px-4 text-sm font-bold text-[#344054]"
                    >
                      Ver comprobante
                      <ChevronRight className="h-4 w-4" strokeWidth={1.8} />
                    </button>
                  </section>
                ) : null}

                <ConfirmDialog
                  open={showPaymentConfirmation}
                  title="Confirmar registro del pago"
                  description={`Se aplicaran ${paymentDisplayCurrency(displayAppliedPaymentAmount)} al credito de ${selectedCredit.clienteNombre} por ${paymentMethodLabel(paymentMethod)}.${isPartialInstallmentPayment ? ` Quedarán ${paymentDisplayCurrency(selectedInstallmentCoverageShortfall)} pendientes en las cuotas seleccionadas, conservando su vencimiento.` : ""} El comprobante se generara automaticamente.`}
                  confirmLabel="Confirmar pago"
                  busy={registeringPayment}
                  onCancel={() => setShowPaymentConfirmation(false)}
                  onConfirm={() => {
                    setShowPaymentConfirmation(false);
                    void registerPayment();
                  }}
                />
                </>
                ) : (

                <div ref={historySectionRef} className="grid gap-5 xl:grid-cols-[0.82fr_1.18fr]">
                  <section className="rounded-lg border border-[#d9e1e7] bg-white p-5 shadow-[0_5px_18px_rgba(16,24,40,0.04)]">
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#1d5b63]">
                      Certificados y documentos
                    </p>
                    <h3 className="mt-2 text-xl font-black text-slate-950">
                      Documentos del credito
                    </h3>
                    <p className="mt-2 text-sm leading-6 text-slate-600">
                      Aqui puede consultar el contrato, el plan de pagos y el paz y salvo cuando el credito ya no tenga saldo pendiente.
                    </p>

                    <div className="mt-5 space-y-3">
                      <button
                        type="button"
                        onClick={() => downloadExpedientePdf()}
                        className="flex w-full items-center justify-between rounded-lg border border-[#d0d5dd] bg-white px-4 py-3 text-left text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb]"
                      >
                        <span>Contrato y documentos firmados</span>
                        <span className="text-xs uppercase tracking-[0.14em] text-slate-400">
                          PDF
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void openFirmaSeguroSignedDocument()}
                        disabled={firmaSeguroRefreshing}
                        className="flex w-full items-center justify-between rounded-lg border border-[#d0d5dd] bg-white px-4 py-3 text-left text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb] disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        <span>
                          {firmaSeguroRefreshing
                            ? "Consultando PDF..."
                            : "Ver PDF firmado"}
                        </span>
                        <span className="text-xs uppercase tracking-[0.14em] text-slate-400">
                          PDF
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadPlanPagos()}
                        className="flex w-full items-center justify-between rounded-lg border border-[#d0d5dd] bg-white px-4 py-3 text-left text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb]"
                      >
                        <span>Plan de pagos</span>
                        <span className="text-xs uppercase tracking-[0.14em] text-slate-400">
                          PDF
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadPazYSalvo()}
                        disabled={(paymentOverview?.saldoPendiente ?? selectedCredit.saldoPendiente) > 0}
                        className="flex w-full items-center justify-between rounded-lg border border-[#d0d5dd] bg-white px-4 py-3 text-left text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <span>Paz y salvo</span>
                        <span className="text-xs uppercase tracking-[0.14em] text-slate-400">
                          PDF
                        </span>
                      </button>
                    </div>

                    <p className="mt-4 text-xs font-medium text-slate-500">
                      {(paymentOverview?.saldoPendiente ?? selectedCredit.saldoPendiente) > 0
                        ? "El paz y salvo se habilita cuando el saldo pendiente sea cero."
                        : "El paz y salvo ya esta disponible para este credito."}
                    </p>
                  </section>

                  <section className="rounded-lg border border-[#d9e1e7] bg-white p-5 shadow-[0_5px_18px_rgba(16,24,40,0.04)]">
                    <div className="flex items-end justify-between gap-4">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                          Historial de abonos
                        </p>
                        <h3 className="mt-2 text-xl font-black text-slate-950">
                          Pagos realizados
                        </h3>
                      </div>

                      <button
                        type="button"
                        onClick={() => selectedCredit && void loadPayments(selectedCredit.id)}
                        disabled={!selectedCredit || loadingPayments}
                        className="rounded-lg border border-[#d0d5dd] bg-white px-4 py-2.5 text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb] disabled:opacity-70"
                      >
                        {loadingPayments ? "Actualizando..." : "Recargar"}
                      </button>
                    </div>

                    <div className="mt-4 space-y-3">
                      {!payments.length && !loadingPayments ? (
                          <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-sm text-slate-500">
                          Aun no hay abonos registrados para este credito.
                        </div>
                      ) : (
                        payments.map((payment) => {
                          const paymentAnnulled =
                            String(payment.estado || "").toUpperCase() === "ANULADO";

                          return (
                            <div
                              key={payment.id}
                              className={[
                                "rounded-lg border px-4 py-4",
                                paymentAnnulled
                                  ? "border-red-200 bg-red-50/60"
                                  : "border-[#e6dece] bg-[#fcfaf6]",
                              ].join(" ")}
                            >
                              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-slate-500">
                                      {dateTime(payment.fechaAbono)}
                                    </p>
                                    {paymentAnnulled ? (
                                      <span className="rounded-full border border-red-200 bg-white px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.14em] text-red-600">
                                        Anulado
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="mt-2 text-lg font-black text-slate-950">
                                    {paymentDisplayCurrency(payment.valor)}
                                  </p>
                                  <p className="mt-1 text-sm text-slate-500">
                                    Metodo: {paymentMethodLabel(payment.metodoPago)}
                                  </p>
                                  <p className="mt-1 text-sm text-slate-500">
                                    Recibido por {payment.usuario.nombre}
                                  </p>
                                  {paymentAnnulled && payment.anulacionMotivo ? (
                                    <p className="mt-1 text-sm font-semibold text-red-600">
                                      Motivo: {payment.anulacionMotivo}
                                    </p>
                                  ) : null}
                                </div>

                                <div className="flex w-full max-w-sm flex-col gap-2">
                                  <div className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-600">
                                    {payment.observacion || "Sin observacion"}
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => downloadPaymentReceipt(payment)}
                                    className="rounded-lg border border-[#d0d5dd] bg-white px-4 py-2.5 text-sm font-semibold text-[#475467] transition hover:bg-[#f9fafb]"
                                  >
                                    Reimprimir recibo
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </section>
                </div>
                )}
              </>
            )}
          </div>
          )}
        </section>

        <section
          className={[
            "mt-8 rounded-[30px] border border-[#e7ddcd] bg-[linear-gradient(180deg,#ffffff_0%,#fbf8f2_100%)] p-6 shadow-[0_18px_50px_rgba(15,23,42,0.07)]",
            paymentsView || createClientMode || lookupMode || simulatorMode ? "hidden" : "",
          ].join(" ")}
        >
          <div className="inline-flex rounded-full border border-[#e7dccb] bg-[#faf7f1] px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-slate-600">
            {canAdmin ? "Comandos administrativos" : "Alcance vendedor"}
          </div>
          <h2 className="mt-4 text-3xl font-black tracking-tight text-slate-950">
            {canAdmin ? "Panel operativo del credito" : "Inscripcion, busqueda y recaudo"}
          </h2>

          {canAdmin ? (
            <>
              <p className="mt-3 max-w-3xl text-sm leading-6 text-slate-600">
                Estos comandos son internos de la fabrica de creditos. Sirven para operar la vida comercial del caso y combinarlo con el estado remoto del equipo en Equality.
              </p>

              <div className="mt-6 grid gap-4 md:grid-cols-[0.8fr_1.2fr]">
                <div>
                  <label className="mb-2 block text-sm font-semibold text-slate-700">
                    Nueva fecha de pago
                  </label>
                  <input
                    type="date"
                    value={nextDueDate}
                    onChange={(event) => setNextDueDate(event.target.value)}
                    className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                  />
                </div>

                <div>
                  <label className="mb-2 block text-sm font-semibold text-slate-700">
                    Observacion administrativa
                  </label>
                  <input
                    value={observacionAdmin}
                    onChange={(event) => setObservacionAdmin(event.target.value)}
                    placeholder="Detalle interno del caso"
                    className="w-full rounded-2xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none transition focus:border-slate-900 focus:ring-2 focus:ring-slate-200"
                  />
                </div>
              </div>

              <div className="mt-6 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => void runCommand("consult-device")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  {runningCommand === "consult-device" ? "Consultando..." : "Consultar Celular"}
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("payment-reference")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Referencia de Pago
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("toggle-stolen-lock")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Des/Bloquear Robo
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("update-due-date")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Actualizar Fecha
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("extend-1h")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  1 Hora
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("extend-24h")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  24 Horas
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("extend-48h")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  48 Horas
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("warranty-15d")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Garantia 15D
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("warranty-20d")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Garantia 20D
                </button>

                <button
                  type="button"
                  onClick={() => void runCommand("remove-lock")}
                  disabled={!selectedCredit || runningCommand !== null}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Quitar Candado
                </button>

                <button
                  type="button"
                  onClick={() => downloadPazYSalvo()}
                  disabled={!selectedCredit}
                  className="rounded-full border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-70"
                >
                  Descargar Paz y Salvo
                </button>
              </div>

              <div className="mt-6 rounded-[24px] border border-[#d9e7ea] bg-white px-5 py-5">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[#0f766e]">
                      Push app clientes
                    </p>
                    <h3 className="mt-2 text-xl font-black tracking-tight text-slate-950">
                      Enviar notificacion individual
                    </h3>
                    <p className="mt-1 text-sm leading-6 text-slate-500">
                      Llega solo si el cliente ya abrio la app nueva y tiene token activo.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => void sendManualPush()}
                    disabled={!selectedCredit || sendingManualPush}
                    className="rounded-2xl border border-[#145a5a] bg-[#145a5a] px-5 py-3 text-sm font-black text-white transition hover:bg-[#0f4a4a] disabled:opacity-70"
                  >
                    {sendingManualPush ? "Enviando..." : "Enviar push"}
                  </button>
                </div>

                <div className="mt-4 grid gap-3 lg:grid-cols-[0.7fr_0.9fr_1.4fr]">
                  <label className="grid gap-2 text-sm font-semibold text-slate-700">
                    Tipo
                    <select
                      value={manualPushPreset}
                      onChange={(event) =>
                        setManualPushPreset(event.target.value as ManualPushPreset)
                      }
                      className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                    >
                      <option value="internet">Mantener internet</option>
                      <option value="mora">Cuota vencida</option>
                      <option value="efecty">Pago EFECTY</option>
                      <option value="custom">Personalizado</option>
                    </select>
                  </label>

                  <label className="grid gap-2 text-sm font-semibold text-slate-700">
                    Titulo
                    <input
                      value={manualPushTitle}
                      onChange={(event) => setManualPushTitle(event.target.value)}
                      placeholder="FINSER PAY"
                      className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                    />
                  </label>

                  <label className="grid gap-2 text-sm font-semibold text-slate-700">
                    Mensaje personalizado
                    <input
                      value={manualPushBody}
                      onChange={(event) => setManualPushBody(event.target.value)}
                      placeholder="Solo se usa cuando eliges Personalizado"
                      className="h-12 rounded-2xl border border-[#ccd7dd] bg-white px-4 text-sm font-semibold text-slate-950 outline-none transition focus:border-[#13bfa6] focus:ring-4 focus:ring-[#13bfa6]/10"
                    />
                  </label>
                </div>
              </div>
            </>
          ) : (
            <div className="mt-6 rounded-[24px] border border-amber-200 bg-amber-50 px-5 py-5 text-sm leading-6 text-amber-900">
              Tu vista queda limitada a buscar clientes, registrar abonos, generar el credito, inscribir el equipo y confirmar si ya esta 100% entregable. Los comandos administrativos solo aparecen para el rol `ADMIN`.
            </div>
          )}
        </section>
        <ConfirmDialog
          open={customerExitIntent !== null}
          title={customerExitIntent === "clear" ? "¿Limpiar esta venta?" : "¿Salir de esta venta?"}
          description={customerExitIntent === "clear" ? "Se limpiará el formulario actual. El borrador guardado se conservará para recuperarlo." : "Guardaremos los datos ingresados como borrador antes de salir."}
          confirmLabel={customerExitIntent === "clear" ? "Limpiar" : "Guardar y salir"}
          busy={customerExitBusy}
          onCancel={() => setCustomerExitIntent(null)}
          onConfirm={() => {
            if (customerExitBusy) return;
            if (customerExitIntent === "clear") { resetForm(); setCustomerExitIntent(null); return; }
            setCustomerExitBusy(true);
            cancelPendingDraftAutosave();
            void saveCurrentDraft(1).then(() => {
              window.location.assign("/dashboard/creditos");
            }).catch(error => {
              setNotice({ text: error instanceof Error ? error.message : "No se pudo guardar el borrador", tone: "red" });
            }).finally(() => setCustomerExitBusy(false));
          }}
        />
        <ImeiConfirmationDialog
          open={imeiConfirmationTargetStep !== null && wizardStep === 2}
          expectedImei={imeiDigits}
          busy={imeiConfirmationBusy}
          onCancel={() => { if (!imeiConfirmationBusy) setImeiConfirmationTargetStep(null); }}
          onConfirm={confirmEquipmentImei}
        />
        <ConfirmDialog
          open={stepTwoClearConfirmOpen}
          title="Limpiar equipo y plan"
          description="Se borrarán únicamente la marca, el modelo, el IMEI, el precio, la inicial y el plazo de este paso. Los datos del cliente, la oferta y los demás pasos se conservarán."
          confirmLabel="Limpiar paso 2"
          onCancel={() => setStepTwoClearConfirmOpen(false)}
          onConfirm={clearStepTwoFields}
        />
        <VeriffIdentityDialog
          open={createClientMode && identityValidationModalOpen && wizardStep === 4 && equipmentImeiConfirmed && !draftResumeHydrating && !draftResumeLoadFailed}
          status={veriffUnavailableForDataCredito ? "unavailable" : veriffApproved ? "approved" :
            veriffRejected || dataCreditoVeriffDocumentRejected || veriffRetryPolicy.applicationRejected ?
              veriffVisualState === "expired" ? "expired" : veriffVisualState === "error" ? "error" : "rejected" :
              veriffPreparationError || veriffTechnicalRetryRequired ? "error" :
                veriffVisualState === "generating" || veriffVisualState === "processing" ? "processing" : "pending"}
          statusLabel={veriffApproved ? "Identidad aprobada" : veriffVisualLabel}
          message={veriffUnavailableForDataCredito ? "La validación de identidad no está disponible. Reintenta la conexión." :
            dataCreditoVeriffDocumentRejectionMessage ||
            (veriffRetryPolicy.applicationRejected ? "La solicitud fue rechazada y no permite nuevos intentos de validación." : "") ||
            (veriffIdentityEvidenceConflict ? VERIFF_IDENTITY_CONFLICT_MESSAGE : veriffIdentityEvidenceMissing ? VERIFF_IDENTITY_MISSING_MESSAGE : "") ||
            veriffPreparationError || veriffInlineMessage || null}
          busy={veriffSubmitting}
          dismissible={true}
          qrVisible={identityValidationQrVisible}
          qrDataUrl={veriffQrDataUrl}
          canOpenQr={!veriffRegenerationConfirmOpen && !veriffHasFinalDecision && !veriffUnavailableForDataCredito &&
            !veriffConnectionError && (Boolean(veriffValidation?.sessionUrl) || veriffCanGenerateNewQr)}
          canRetry={!veriffRegenerationConfirmOpen && !veriffApproved && !dataCreditoVeriffDocumentRejected &&
            !veriffRetryPolicy.applicationRejected && (Boolean(veriffRestoreFailure) || veriffUnavailableForDataCredito ||
              veriffTechnicalRetryRequired || veriffRejected || Boolean(veriffPreparationError) || veriffConnectionError) &&
            (Boolean(veriffRestoreFailure) || veriffUnavailableForDataCredito || veriffCanRegenerateQr || veriffCanGenerateNewQr)}
          retryLabel={veriffUnavailableForDataCredito ? "Reintentar conexión" : veriffTechnicalRetryRequired ? "Repetir validación" : "Reintentar validación"}
          canContinue={veriffApproved}
          connectionLabel={processLiveStatus.connection === "reconnecting" ? "Reconectando…" :
            processLiveStatus.connection === "connected" ? "Actualización automática" : "Verificando estado…"}
          connectionError={processLiveStatus.connection === "reconnecting" ? processLiveStatus.error || "Reconectando…" : processLiveStatus.error}
          onRetryConnection={processLiveStatus.connection === "reconnecting" ? processLiveStatus.retry : undefined}
          onOpenQr={openIdentityValidationQr}
          onClose={() => setIdentityValidationModalOpen(false)}
          onContinue={continueIdentityToSignature}
          onRetry={() => {
            if (veriffSubmitting) return;
            if (veriffUnavailableForDataCredito) { void loadVeriffConfig(); return; }
            if (veriffRestoreFailure) { void retryRestoredVeriffValidation(); return; }
            if (veriffTechnicalRetryRequired && veriffCanGenerateNewQr) {
              setIdentityValidationQrVisible(true);
              veriffAutoSessionRef.current = true;
              void validateIdentityWithVeriff();
              return;
            }
            if (veriffCanRegenerateQr) { requestVeriffQrRegeneration(); return; }
            if (veriffCanGenerateNewQr) openIdentityValidationQr();
          }}
        >
          {veriffRegenerationConfirmOpen ? (
            <section aria-labelledby="veriff-inline-regeneration-title">
              <h3 id="veriff-inline-regeneration-title">Regenerar código QR</h3>
              <p>El código actual dejará de ser el vigente. La validación seguirá asociada a esta misma solicitud y no se realizará otra consulta a DataCrédito.</p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button variant="secondary" disabled={veriffSubmitting} onClick={cancelVeriffQrRegeneration}>Cancelar</Button>
                <Button disabled={veriffSubmitting} onClick={confirmVeriffQrRegeneration}>Regenerar QR</Button>
              </div>
            </section>
          ) : null}
        </VeriffIdentityDialog>
        <ConfirmDialog
          open={!createClientMode && veriffRegenerationConfirmOpen}
          title="Regenerar código QR"
          description="El código actual dejará de ser el vigente. La validación seguirá asociada a esta misma solicitud y no se realizará otra consulta a DataCrédito."
          confirmLabel="Regenerar QR"
          busy={veriffSubmitting}
          onCancel={cancelVeriffQrRegeneration}
          onConfirm={confirmVeriffQrRegeneration}
        />
        <CameraCaptureModal
          open={cameraSlot !== null}
          slot={cameraSlot}
          onClose={() => setCameraSlot(null)}
          onCapture={(value, slot, audit) =>
            void handleCameraCaptureWithAudit(value, slot, audit)
          }
        />
      </div>
    </div>
  );
}
