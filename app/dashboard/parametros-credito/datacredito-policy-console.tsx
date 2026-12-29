"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Link2,
  Server,
  ChevronDown,
  Plus,
  RotateCw,
  Save,
  Search,
  Settings2,
  Smartphone,
  Trash2,
} from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { applyPolicyBandRemoval, getPolicyBandRemovalPlan } from "@/lib/datacredito/policy-band-removal";
import ManualCreditCapConsole from "@/app/dashboard/parametros-credito/manual-credit-cap-console";
import SecondCreditAuthorizationConsole from "@/app/dashboard/parametros-credito/second-credit-authorization-console";
import IndividualCreditAuthorizationConsole from "@/app/dashboard/parametros-credito/individual-credit-authorization-console";
import {
  DATACREDITO_LEGACY_MAX_SCORE,
  DATACREDITO_MAX_SCORE,
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT,
  DATACREDITO_MAX_INSTALLMENT_COUNT,
  DATACREDITO_MIN_SCORE,
  DATACREDITO_NO_INFORMATION_SCORE,
  DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT,
  DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT,
  DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT,
  DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS,
  type DataCreditoAresPolicyFinancialSettings,
  type DataCreditoPolicyFinancialSettings,
  type DataCreditoPolicyPriorityRules,
} from "@/lib/datacredito/policy";
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Input,
  LoadingState,
  ProgressBar,
  Select,
  StatusPill,
  Tabs,
} from "@/app/_components/finser-ui";

import { ParameterDisclosure, ParameterHelp } from "./credit-parameters-ui";
import styles from "./credit-parameters.module.css";
import allyStyles from "./credit-parameter-allies.module.css";

export type DataCreditoPolicyPlatform = "ANDROID" | "IPHONE";
export type DataCreditoPolicyDecision = "APROBADO" | "RECHAZADO";

export type DataCreditoPolicyBand = {
  id: string;
  platform: DataCreditoPolicyPlatform;
  scoreMin: number;
  scoreMax: number;
  decision: DataCreditoPolicyDecision;
  initialPaymentPercentage: number;
  suretyPercentage: number;
  maxFinancedAmount: number;
  installmentCount: number;
  maxInstallmentAmount: number | null;
};

export type DataCreditoPolicyProfile = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  version: number;
  bands: DataCreditoPolicyBand[];
  financialSettings: DataCreditoPolicyFinancialSettings | null;
  priorityRules: DataCreditoPolicyPriorityRules | null;
  createdAt: string | null;
  updatedAt: string | null;
  revisionCreatedAt: string | null;
  assignedAlliesCount: number;
};

export type DataCreditoPolicyAlly = {
  id: number;
  name: string;
  code: string | null;
  active: boolean;
  policyId: string;
  policyName: string;
  dailyQueryLimit: number | null;
  dailyQueriesUsed: number;
  dailyQueriesRemaining: number | null;
  dailyQuotaResetsAt: string;
  branchQuotaEnabled: boolean;
  branches: {
    id: number; name: string; active: boolean; dailyQueryLimit: number | null;
    usedToday: number; remainingToday: number;
  }[];
};

type BranchQuotaDraft = {
  enabled: boolean;
  limits: Record<string, string>;
  reason: string;
  dirty: boolean;
};

type PendingBranchQuotaSave = {
  allyId: number;
  allyName: string;
  snapshot: string;
  body: {
    action: "SET_BRANCH_DAILY_QUOTAS";
    allyId: number;
    enabled: boolean;
    expectedEnabled: boolean;
    expectedDailyQueryLimit: number | null;
    branches: { branchId: number; dailyLimit: number | null; expectedDailyLimit: number | null }[];
    reason?: string;
  };
  description: string;
};

type PolicyCatalogSnapshot = {
  defaultPolicyId: string | null;
  financialDefaults: DataCreditoAresPolicyFinancialSettings;
  profiles: DataCreditoPolicyProfile[];
  allies: DataCreditoPolicyAlly[];
  provider: {
    enabled: boolean;
    configured: boolean;
    environment: string | null;
    productionReady: boolean;
  };
};

type EditableBand = {
  id: string;
  platform: DataCreditoPolicyPlatform;
  scoreMin: string;
  scoreMax: string;
  decision: DataCreditoPolicyDecision | "";
  initialPaymentPercentage: string;
  suretyPercentage: string;
  maxFinancedAmount: string;
  installmentCount: string;
  maxInstallmentAmount: string;
};

type PendingBandRemoval = {
  bandId: string;
  targetBandId: string;
  snapshot: string;
};

type EditableFinancialSettings = {
  tasaInteresEa: string;
  fianzaTotalPorcentaje: string;
  seguroCuotaPorcentaje: string;
  frecuenciaPago: DataCreditoPolicyFinancialSettings["frecuenciaPago"];
};

type EditablePriorityRules = {
  telcoDelinquency: {
    enabled: boolean;
    rejectAboveCopByPlatform: Record<DataCreditoPolicyPlatform, string>;
  };
  totalDelinquency: {
    enabled: boolean;
    rejectAboveCopByPlatform: Record<DataCreditoPolicyPlatform, string>;
  };
};

type FinancialValidationResult = {
  valid: boolean;
  issues: string[];
  canonical: DataCreditoAresPolicyFinancialSettings | null;
};

type PriorityRulesValidationResult = {
  valid: boolean;
  issues: string[];
  canonical: DataCreditoPolicyPriorityRules | null;
};

type ValidationResult = {
  valid: boolean;
  rowErrors: Record<string, string[]>;
  platformErrors: Record<DataCreditoPolicyPlatform, string[]>;
  canonicalBands: DataCreditoPolicyBand[];
};

type AssignmentChange = {
  ally: DataCreditoPolicyAlly;
  policyId: string;
  dailyQueryLimit: number | null;
  policyChanged: boolean;
  dailyQueryLimitChanged: boolean;
};

type DailyQueryLimitDraftValidation = {
  value: number | null;
  error: string | null;
};

type JsonRecord = Record<string, unknown>;

class PolicyRequestError extends Error {
  correlationId: string | null;

  constructor(message: string, correlationId: string | null = null) {
    super(message);
    this.name = "PolicyRequestError";
    this.correlationId = correlationId;
  }
}

const PLATFORMS: DataCreditoPolicyPlatform[] = ["ANDROID", "IPHONE"];
const MIN_NUMERIC_SCORE = DATACREDITO_MIN_SCORE;
const MAX_NUMERIC_SCORE = DATACREDITO_MAX_SCORE;
const MAX_FINANCED_AMOUNT_COP = DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT;
const MAX_INSTALLMENT_AMOUNT_COP = DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT;
const MAX_PRIORITY_REJECTION_AMOUNT_COP =
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT;
const MAX_ALLY_DAILY_QUERY_LIMIT = 10_000;
const MAX_INSTALLMENT_COUNT = DATACREDITO_MAX_INSTALLMENT_COUNT;
const DEFAULT_PRIORITY_REJECTION_AMOUNT_COP = 2_000_000;
const DEFAULT_ANDROID_INSTALLMENT_COUNT =
  DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT;
const DEFAULT_IPHONE_INSTALLMENT_COUNT =
  DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT;
const DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT =
  DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT;
const DEFAULT_FINANCIAL_SETTINGS: DataCreditoAresPolicyFinancialSettings = {
  ...DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS,
  redondeoComercial: {
    ...DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS.redondeoComercial,
  },
};
const DEFAULT_PRIORITY_RULES: DataCreditoPolicyPriorityRules = {
  telcoDelinquency: {
    enabled: true,
    rejectAboveCopByPlatform: {
      ANDROID: DEFAULT_PRIORITY_REJECTION_AMOUNT_COP,
      IPHONE: DEFAULT_PRIORITY_REJECTION_AMOUNT_COP,
    },
  },
};
let draftSequence = 0;

function isNoInformationBand(
  band: Pick<DataCreditoPolicyBand, "scoreMin" | "scoreMax"> | EditableBand
) {
  const scoreMin =
    typeof band.scoreMin === "number"
      ? band.scoreMin
      : parseInteger(band.scoreMin);
  const scoreMax =
    typeof band.scoreMax === "number"
      ? band.scoreMax
      : parseInteger(band.scoreMax);

  return (
    scoreMin === DATACREDITO_NO_INFORMATION_SCORE &&
    scoreMax === DATACREDITO_NO_INFORMATION_SCORE
  );
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readFiniteNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;

  const parsed = Number(value.replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function getCorrelationId(payload: unknown, response?: Response) {
  const body = isRecord(payload) ? payload : null;
  const nestedError = body && isRecord(body.error) ? body.error : null;

  return (
    readString(body?.correlationId) ||
    readString(nestedError?.correlationId) ||
    response?.headers.get("x-correlation-id") ||
    response?.headers.get("x-request-id") ||
    null
  );
}

async function readJson(response: Response): Promise<JsonRecord> {
  const payload = (await response.json().catch(() => null)) as unknown;
  return isRecord(payload) ? payload : {};
}

function parseBand(value: unknown, index: number): DataCreditoPolicyBand {
  if (!isRecord(value)) {
    throw new PolicyRequestError(`Banda ${index + 1} inválida.`);
  }

  const id = readString(value.id);
  const platform = String(value.platform || "").toUpperCase();
  const decision = String(value.decision || "").toUpperCase();
  const scoreMin = readFiniteNumber(value.scoreMin);
  const scoreMax = readFiniteNumber(value.scoreMax);
  const initialPaymentPercentage = readFiniteNumber(
    value.initialPaymentPercentage
  );
  const suretyPercentage = readFiniteNumber(value.suretyPercentage);
  const maxFinancedAmount = readFiniteNumber(value.maxFinancedAmount);
  const installmentCount =
    value.installmentCount === undefined || value.installmentCount === null
      ? platform === "IPHONE"
        ? DEFAULT_IPHONE_INSTALLMENT_COUNT
        : DEFAULT_ANDROID_INSTALLMENT_COUNT
      : readFiniteNumber(value.installmentCount);
  const maxInstallmentAmount =
    platform === "IPHONE"
      ? value.maxInstallmentAmount === undefined ||
        value.maxInstallmentAmount === null
        ? DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT
        : readFiniteNumber(value.maxInstallmentAmount)
      : null;

  if (
    !id ||
    !PLATFORMS.includes(platform as DataCreditoPolicyPlatform) ||
    !["APROBADO", "RECHAZADO"].includes(decision) ||
    scoreMin === null ||
    scoreMax === null ||
    initialPaymentPercentage === null ||
    suretyPercentage === null ||
    maxFinancedAmount === null ||
    installmentCount === null ||
    (platform === "IPHONE" && maxInstallmentAmount === null)
  ) {
    throw new PolicyRequestError(`Banda ${index + 1} incompleta.`);
  }

  if (
    !Number.isInteger(maxFinancedAmount) ||
    maxFinancedAmount <= 0 ||
    maxFinancedAmount > MAX_FINANCED_AMOUNT_COP
  ) {
    throw new PolicyRequestError(
      `Banda ${index + 1} con crédito máximo inválido.`
    );
  }

  if (
    !Number.isInteger(installmentCount) ||
    installmentCount < 1 ||
    installmentCount > MAX_INSTALLMENT_COUNT
  ) {
    throw new PolicyRequestError(
      `Banda ${index + 1} con plazo de financiación inválido.`
    );
  }

  if (
    platform === "IPHONE" &&
    (maxInstallmentAmount === null ||
      !Number.isInteger(maxInstallmentAmount) ||
      maxInstallmentAmount <= 0 ||
      maxInstallmentAmount > MAX_INSTALLMENT_AMOUNT_COP)
  ) {
    throw new PolicyRequestError(
      `Banda ${index + 1} con tope de cuota iPhone inválido.`
    );
  }

  return {
    id,
    platform: platform as DataCreditoPolicyPlatform,
    scoreMin,
    scoreMax,
    decision: decision as DataCreditoPolicyDecision,
    initialPaymentPercentage,
    suretyPercentage,
    maxFinancedAmount,
    installmentCount,
    maxInstallmentAmount,
  };
}

function parseFinancialSettings(
  value: unknown,
  label: string
): DataCreditoPolicyFinancialSettings {
  if (!isRecord(value)) {
    throw new PolicyRequestError(`${label} no incluye parametros financieros.`);
  }
  const calculoVersion = String(value.calculoVersion || "").toUpperCase();
  const tasaInteresEa = readFiniteNumber(value.tasaInteresEa);
  const seguroCuotaPorcentaje = readFiniteNumber(
    value.seguroCuotaPorcentaje
  );
  const frecuenciaPago = String(value.frecuenciaPago || "").toUpperCase();
  if (
    !["FRANCES_V1", "ARES_FRANCES_V1", "ARES_FRANCES_V2"].includes(calculoVersion) ||
    tasaInteresEa === null ||
    tasaInteresEa < 0 ||
    tasaInteresEa > 100 ||
    seguroCuotaPorcentaje === null ||
    seguroCuotaPorcentaje < 0 ||
    seguroCuotaPorcentaje > 100 ||
    !["SEMANAL", "QUINCENAL", "MENSUAL"].includes(frecuenciaPago)
  ) {
    throw new PolicyRequestError(`${label} tiene parametros financieros invalidos.`);
  }
  if (calculoVersion === "FRANCES_V1") {
    const fianzaCuotaPorcentaje = readFiniteNumber(
      value.fianzaCuotaPorcentaje
    );
    if (
      fianzaCuotaPorcentaje === null ||
      fianzaCuotaPorcentaje < 0 ||
      fianzaCuotaPorcentaje > 100
    ) {
      throw new PolicyRequestError(`${label} tiene fianza legada invalida.`);
    }
    return {
      calculoVersion: "FRANCES_V1",
      tasaInteresEa,
      fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje,
      frecuenciaPago:
        frecuenciaPago as DataCreditoPolicyFinancialSettings["frecuenciaPago"],
    };
  }

  const fianzaTotalPorcentaje = readFiniteNumber(
    value.fianzaTotalPorcentaje
  );
  const tasaPeriodoDecimales = readFiniteNumber(value.tasaPeriodoDecimales);
  const redondeo = isRecord(value.redondeoComercial)
    ? value.redondeoComercial
    : null;
  if (
    fianzaTotalPorcentaje === null ||
    fianzaTotalPorcentaje < 0 ||
    fianzaTotalPorcentaje > 100 ||
    tasaPeriodoDecimales !== 6 ||
    String(redondeo?.modo || "").toUpperCase() !== "PISO" ||
    readFiniteNumber(redondeo?.multiplo) !== 50
  ) {
    throw new PolicyRequestError(`${label} no cumple la regla ARES.`);
  }
  return {
    calculoVersion: calculoVersion as DataCreditoAresPolicyFinancialSettings["calculoVersion"],
    tasaInteresEa,
    fianzaTotalPorcentaje,
    seguroCuotaPorcentaje,
    frecuenciaPago:
      frecuenciaPago as DataCreditoPolicyFinancialSettings["frecuenciaPago"],
    tasaPeriodoDecimales: 6,
    redondeoComercial: {
      modo: "PISO",
      multiplo: 50,
    },
  };
}

function toEditableFinancialSettings(
  settings: DataCreditoPolicyFinancialSettings,
  aresDefaults: DataCreditoAresPolicyFinancialSettings =
    DEFAULT_FINANCIAL_SETTINGS
): EditableFinancialSettings {
  return {
    tasaInteresEa: String(settings.tasaInteresEa),
    fianzaTotalPorcentaje: String(
      settings.calculoVersion !== "FRANCES_V1"
        ? settings.fianzaTotalPorcentaje
        : aresDefaults.fianzaTotalPorcentaje
    ),
    seguroCuotaPorcentaje: String(settings.seguroCuotaPorcentaje),
    frecuenciaPago: settings.frecuenciaPago,
  };
}

function validateFinancialSettings(
  settings: EditableFinancialSettings
): FinancialValidationResult {
  const tasaInteresEa = readFiniteNumber(settings.tasaInteresEa);
  const fianzaTotalPorcentaje = readFiniteNumber(
    settings.fianzaTotalPorcentaje
  );
  const seguroCuotaPorcentaje = readFiniteNumber(
    settings.seguroCuotaPorcentaje
  );
  const issues: string[] = [];
  if (tasaInteresEa === null || tasaInteresEa < 0 || tasaInteresEa > 100) {
    issues.push("El interes E.A. debe estar entre 0 % y 100 %.");
  }
  if (
    fianzaTotalPorcentaje === null ||
    fianzaTotalPorcentaje < 0 ||
    fianzaTotalPorcentaje > 100
  ) {
    issues.push("La fianza total ARES debe estar entre 0 % y 100 %.");
  }
  if (
    seguroCuotaPorcentaje === null ||
    seguroCuotaPorcentaje < 0 ||
    seguroCuotaPorcentaje > 100
  ) {
    issues.push("El seguro por cuota debe estar entre 0 % y 100 %.");
  }
  return {
    valid: issues.length === 0,
    issues,
    canonical:
      issues.length === 0
        ? {
            calculoVersion: "ARES_FRANCES_V2",
            tasaInteresEa: tasaInteresEa!,
            fianzaTotalPorcentaje: fianzaTotalPorcentaje!,
            seguroCuotaPorcentaje: seguroCuotaPorcentaje!,
            frecuenciaPago: settings.frecuenciaPago,
            tasaPeriodoDecimales: 6,
            redondeoComercial: {
              modo: "PISO",
              multiplo: 50,
            },
          }
        : null,
  };
}

function parsePriorityRules(
  value: unknown,
  label: string
): DataCreditoPolicyPriorityRules | null {
  if (value === null || value === undefined) return null;
  const priorityRules = isRecord(value) ? value : null;
  const telcoDelinquency =
    priorityRules && isRecord(priorityRules.telcoDelinquency)
      ? priorityRules.telcoDelinquency
      : null;
  const hasPlatformThresholds =
    telcoDelinquency !== null &&
    Object.prototype.hasOwnProperty.call(
      telcoDelinquency,
      "rejectAboveCopByPlatform"
    );
  const hasLegacyThreshold =
    telcoDelinquency !== null &&
    Object.prototype.hasOwnProperty.call(telcoDelinquency, "rejectAboveCop");
  const configuredThresholds =
    telcoDelinquency && isRecord(telcoDelinquency.rejectAboveCopByPlatform)
      ? telcoDelinquency.rejectAboveCopByPlatform
      : null;
  const legacyRejectAboveCop =
    !hasPlatformThresholds && hasLegacyThreshold
      ? readFiniteNumber(telcoDelinquency?.rejectAboveCop)
      : null;
  const androidRejectAboveCop = readFiniteNumber(
    configuredThresholds?.ANDROID ?? legacyRejectAboveCop
  );
  const iphoneRejectAboveCop = readFiniteNumber(
    configuredThresholds?.IPHONE ?? legacyRejectAboveCop
  );
  const hasTotalDelinquency =
    priorityRules !== null &&
    Object.prototype.hasOwnProperty.call(priorityRules, "totalDelinquency");
  const totalDelinquency =
    priorityRules && isRecord(priorityRules.totalDelinquency)
      ? priorityRules.totalDelinquency
      : null;
  const totalThresholds =
    totalDelinquency &&
    isRecord(totalDelinquency.rejectAboveCopByPlatform)
      ? totalDelinquency.rejectAboveCopByPlatform
      : null;
  const totalAndroidRejectAboveCop = readFiniteNumber(
    totalThresholds?.ANDROID
  );
  const totalIphoneRejectAboveCop = readFiniteNumber(totalThresholds?.IPHONE);

  if (
    !telcoDelinquency ||
    telcoDelinquency.enabled !== true ||
    hasPlatformThresholds === hasLegacyThreshold ||
    (hasPlatformThresholds && !configuredThresholds) ||
    !Number.isSafeInteger(androidRejectAboveCop) ||
    androidRejectAboveCop! <= 0 ||
    androidRejectAboveCop! > MAX_PRIORITY_REJECTION_AMOUNT_COP ||
    !Number.isSafeInteger(iphoneRejectAboveCop) ||
    iphoneRejectAboveCop! <= 0 ||
    iphoneRejectAboveCop! > MAX_PRIORITY_REJECTION_AMOUNT_COP
  ) {
    throw new PolicyRequestError(
      `${label} tiene una regla prioritaria de mora vigente TELCOS inválida.`
    );
  }
  if (
    hasTotalDelinquency &&
    (!totalDelinquency ||
      totalDelinquency.enabled !== true ||
      !totalThresholds ||
      !Number.isSafeInteger(totalAndroidRejectAboveCop) ||
      totalAndroidRejectAboveCop! <= 0 ||
      totalAndroidRejectAboveCop! > MAX_PRIORITY_REJECTION_AMOUNT_COP ||
      !Number.isSafeInteger(totalIphoneRejectAboveCop) ||
      totalIphoneRejectAboveCop! <= 0 ||
      totalIphoneRejectAboveCop! > MAX_PRIORITY_REJECTION_AMOUNT_COP)
  ) {
    throw new PolicyRequestError(
      `${label} tiene una regla prioritaria de mora vigente total inválida.`
    );
  }

  return {
    telcoDelinquency: {
      enabled: telcoDelinquency.enabled,
      rejectAboveCopByPlatform: {
        ANDROID: androidRejectAboveCop!,
        IPHONE: iphoneRejectAboveCop!,
      },
    },
    ...(hasTotalDelinquency
      ? {
          totalDelinquency: {
            enabled: true,
            rejectAboveCopByPlatform: {
              ANDROID: totalAndroidRejectAboveCop!,
              IPHONE: totalIphoneRejectAboveCop!,
            },
          },
        }
      : {}),
  };
}

function toEditablePriorityRules(
  rules: DataCreditoPolicyPriorityRules
): EditablePriorityRules {
  const totalDelinquency = rules.totalDelinquency;
  return {
    telcoDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: String(
          rules.telcoDelinquency.rejectAboveCopByPlatform.ANDROID
        ),
        IPHONE: String(
          rules.telcoDelinquency.rejectAboveCopByPlatform.IPHONE
        ),
      },
    },
    totalDelinquency: {
      enabled: true,
      rejectAboveCopByPlatform: {
        ANDROID: totalDelinquency
          ? String(totalDelinquency.rejectAboveCopByPlatform.ANDROID)
          : "",
        IPHONE: totalDelinquency
          ? String(totalDelinquency.rejectAboveCopByPlatform.IPHONE)
          : "",
      },
    },
  };
}

function validatePriorityRules(
  rules: EditablePriorityRules | null
): PriorityRulesValidationResult {
  if (!rules) {
    return {
      valid: false,
      issues: [
        "La revisión vigente no incluye la regla prioritaria de mora vigente TELCOS. Prepárala y publica una nueva revisión.",
      ],
      canonical: null,
    };
  }

  const telcoRejectAboveCopByPlatform = {
    ANDROID: parseInteger(
      rules.telcoDelinquency.rejectAboveCopByPlatform.ANDROID
    ),
    IPHONE: parseInteger(
      rules.telcoDelinquency.rejectAboveCopByPlatform.IPHONE
    ),
  };
  const totalRejectAboveCopByPlatform = {
    ANDROID: parseInteger(
      rules.totalDelinquency.rejectAboveCopByPlatform.ANDROID
    ),
    IPHONE: parseInteger(
      rules.totalDelinquency.rejectAboveCopByPlatform.IPHONE
    ),
  };
  const issues: string[] = [];
  if (!rules.telcoDelinquency.enabled) {
    issues.push("La regla prioritaria de mora vigente TELCOS debe permanecer activa.");
  }
  if (!rules.totalDelinquency.enabled) {
    issues.push("La regla prioritaria de mora vigente total debe permanecer activa.");
  }
  for (const [ruleLabel, thresholds] of [
    ["TELCOS", telcoRejectAboveCopByPlatform],
    ["total", totalRejectAboveCopByPlatform],
  ] as const) {
    for (const platform of PLATFORMS) {
      const rejectAboveCop = thresholds[platform];
      const platformLabel = platform === "ANDROID" ? "Android" : "iPhone";
      if (
        rejectAboveCop === null ||
        rejectAboveCop <= 0 ||
        rejectAboveCop > MAX_PRIORITY_REJECTION_AMOUNT_COP
      ) {
        issues.push(
          `El umbral de mora vigente ${ruleLabel} para ${platformLabel} debe ser un entero en COP entre $1 y $${new Intl.NumberFormat(
            "es-CO"
          ).format(MAX_PRIORITY_REJECTION_AMOUNT_COP)}.`
        );
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
    canonical:
      issues.length === 0
        ? {
            telcoDelinquency: {
              enabled: true,
              rejectAboveCopByPlatform: {
                ANDROID: telcoRejectAboveCopByPlatform.ANDROID!,
                IPHONE: telcoRejectAboveCopByPlatform.IPHONE!,
              },
            },
            totalDelinquency: {
              enabled: true,
              rejectAboveCopByPlatform: {
                ANDROID: totalRejectAboveCopByPlatform.ANDROID!,
                IPHONE: totalRejectAboveCopByPlatform.IPHONE!,
              },
            },
          }
        : null,
  };
}

function parsePolicyProfile(
  value: unknown,
  index: number
): DataCreditoPolicyProfile {
  if (!isRecord(value)) {
    throw new PolicyRequestError(`Política ${index + 1} inválida.`);
  }

  const id = readString(value.id);
  const name = readString(value.name);
  const version = readFiniteNumber(value.version);
  const assignedAlliesCount = readFiniteNumber(value.assignedAlliesCount);

  if (
    !id ||
    !name ||
    typeof value.active !== "boolean" ||
    version === null ||
    !Number.isInteger(version) ||
    version < 1 ||
    assignedAlliesCount === null ||
    !Number.isInteger(assignedAlliesCount) ||
    assignedAlliesCount < 0 ||
    !Array.isArray(value.bands)
  ) {
    throw new PolicyRequestError(`Política ${index + 1} incompleta.`);
  }

  return {
    id,
    name,
    description: readString(value.description),
    active: value.active,
    version,
    bands: value.bands.map(parseBand),
    financialSettings:
      value.financialSettings === null ||
      value.financialSettings === undefined
        ? null
        : parseFinancialSettings(value.financialSettings, `Politica ${index + 1}`),
    priorityRules: parsePriorityRules(value.priorityRules, `Política ${index + 1}`),
    createdAt: readString(value.createdAt),
    updatedAt: readString(value.updatedAt),
    revisionCreatedAt: readString(value.revisionCreatedAt),
    assignedAlliesCount,
  };
}

function parsePolicyAlly(value: unknown, index: number): DataCreditoPolicyAlly {
  if (!isRecord(value)) {
    throw new PolicyRequestError(`Aliado ${index + 1} inválido.`);
  }

  const id = readFiniteNumber(value.id);
  const name = readString(value.name);
  const code = readString(value.code);
  const policyId = readString(value.policyId);
  const policyName = readString(value.policyName);
  const dailyQueryLimit =
    value.dailyQueryLimit === null
      ? null
      : readFiniteNumber(value.dailyQueryLimit);
  const dailyQueriesUsed = readFiniteNumber(value.dailyQueriesUsed);
  const dailyQueriesRemaining =
    value.dailyQueriesRemaining === null
      ? null
      : readFiniteNumber(value.dailyQueriesRemaining);
  const dailyQuotaResetsAt = readString(value.dailyQuotaResetsAt);
  if (value.branchQuotaEnabled !== undefined && typeof value.branchQuotaEnabled !== "boolean") {
    throw new PolicyRequestError(`El modo de cupos por sede del aliado ${index + 1} no es válido.`);
  }
  if (value.branches !== undefined && !Array.isArray(value.branches)) {
    throw new PolicyRequestError(`Las sedes del aliado ${index + 1} no son válidas.`);
  }
  const branchIds = new Set<number>();
  const branches = (Array.isArray(value.branches) ? value.branches : []).map((entry) => {
    if (!isRecord(entry)) throw new PolicyRequestError(`Una sede del aliado ${index + 1} no es válida.`);
    const branchId = readFiniteNumber(entry.id);
    const branchName = readString(entry.name);
    const limit = entry.dailyQueryLimit === null ? null : readFiniteNumber(entry.dailyQueryLimit);
    const used = readFiniteNumber(entry.usedToday);
    const remaining = readFiniteNumber(entry.remainingToday);
    if (branchId === null || !Number.isSafeInteger(branchId) || branchId <= 0 || branchIds.has(branchId) || !branchName ||
      typeof entry.active !== "boolean" ||
      (entry.dailyQueryLimit !== null && (limit === null || !Number.isSafeInteger(limit) || limit < 0 || limit > MAX_ALLY_DAILY_QUERY_LIMIT)) ||
      used === null || !Number.isSafeInteger(used) || used < 0 || remaining === null || !Number.isSafeInteger(remaining) || remaining < 0) {
      throw new PolicyRequestError(`Una sede del aliado ${index + 1} está incompleta.`);
    }
    branchIds.add(branchId);
    return { id: branchId, name: branchName, active: entry.active, dailyQueryLimit: limit, usedToday: used, remainingToday: remaining };
  });

  if (
    id === null ||
    !Number.isInteger(id) ||
    id < 1 ||
    !name ||
    !policyId ||
    !policyName ||
    typeof value.active !== "boolean" ||
    (value.dailyQueryLimit !== null &&
      (dailyQueryLimit === null ||
        !Number.isInteger(dailyQueryLimit) ||
        dailyQueryLimit < 0 ||
        dailyQueryLimit > MAX_ALLY_DAILY_QUERY_LIMIT)) ||
    dailyQueriesUsed === null ||
    !Number.isInteger(dailyQueriesUsed) ||
    dailyQueriesUsed < 0 ||
    (value.dailyQueriesRemaining !== null &&
      (dailyQueriesRemaining === null ||
        !Number.isInteger(dailyQueriesRemaining) ||
        dailyQueriesRemaining < 0)) ||
    (dailyQueryLimit === null) !== (dailyQueriesRemaining === null) ||
    !dailyQuotaResetsAt
  ) {
    throw new PolicyRequestError(`Aliado ${index + 1} incompleto.`);
  }

  return {
    id,
    name,
    code,
    active: value.active,
    policyId,
    policyName,
    dailyQueryLimit,
    dailyQueriesUsed,
    dailyQueriesRemaining,
    dailyQuotaResetsAt,
    branchQuotaEnabled: value.branchQuotaEnabled === true,
    branches,
  };
}

function parseCatalog(
  payload: JsonRecord,
  response?: Response
): PolicyCatalogSnapshot {
  if (payload.ok === false) {
    throw new PolicyRequestError(
      readString(payload.error) || "La API rechazó la solicitud.",
      getCorrelationId(payload, response)
    );
  }

  const provider = isRecord(payload.provider) ? payload.provider : null;
  if (
    !provider ||
    typeof provider.enabled !== "boolean" ||
    typeof provider.configured !== "boolean" ||
    typeof provider.productionReady !== "boolean" ||
    !Array.isArray(payload.profiles) ||
    !Array.isArray(payload.allies)
  ) {
    throw new PolicyRequestError(
      "La respuesta no incluye el catálogo administrativo completo.",
      getCorrelationId(payload, response)
    );
  }

  const financialDefaults = parseFinancialSettings(
    payload.financialDefaults,
    "La configuracion base"
  );
  if (financialDefaults.calculoVersion === "FRANCES_V1") {
    throw new PolicyRequestError(
      "La configuracion base no usa el motor ARES."
    );
  }

  return {
    defaultPolicyId: readString(payload.defaultPolicyId),
    financialDefaults,
    profiles: payload.profiles.map(parsePolicyProfile),
    allies: payload.allies.map(parsePolicyAlly),
    provider: {
      enabled: provider.enabled,
      configured: provider.configured,
      environment: readString(provider.environment),
      productionReady: provider.productionReady,
    },
  };
}

async function requestCatalog(signal?: AbortSignal) {
  const response = await fetch("/api/creditos/datacredito/politicas", {
    cache: "no-store",
    headers: { Accept: "application/json" },
    signal,
  });
  const payload = await readJson(response);

  if (!response.ok) {
    throw new PolicyRequestError(
      readString(payload.error) || "No se pudo cargar el catálogo de políticas.",
      getCorrelationId(payload, response)
    );
  }

  return parseCatalog(payload, response);
}

function toEditableBand(band: DataCreditoPolicyBand): EditableBand {
  return {
    id: band.id,
    platform: band.platform,
    scoreMin: String(band.scoreMin),
    scoreMax: String(band.scoreMax),
    decision: band.decision,
    initialPaymentPercentage: String(band.initialPaymentPercentage),
    suretyPercentage: String(band.suretyPercentage),
    maxFinancedAmount: String(band.maxFinancedAmount),
    installmentCount: String(band.installmentCount),
    maxInstallmentAmount:
      band.maxInstallmentAmount === null
        ? ""
        : String(band.maxInstallmentAmount),
  };
}

function createDraftBand(platform: DataCreditoPolicyPlatform, suretyPercentage: string): EditableBand {
  draftSequence += 1;
  const id =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `draft-${Date.now()}-${draftSequence}`;

  return {
    id,
    platform,
    scoreMin: "",
    scoreMax: "",
    decision: "",
    initialPaymentPercentage: "",
    suretyPercentage,
    maxFinancedAmount: "",
    installmentCount: String(
      platform === "IPHONE"
        ? DEFAULT_IPHONE_INSTALLMENT_COUNT
        : DEFAULT_ANDROID_INSTALLMENT_COUNT
    ),
    maxInstallmentAmount:
      platform === "IPHONE"
        ? String(DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT)
        : "",
  };
}

function createNoInformationDraftBand(
  platform: DataCreditoPolicyPlatform,
  suretyPercentage: string
): EditableBand {
  return {
    ...createDraftBand(platform, suretyPercentage),
    scoreMin: String(DATACREDITO_NO_INFORMATION_SCORE),
    scoreMax: String(DATACREDITO_NO_INFORMATION_SCORE),
  };
}

function addRowError(
  errors: Record<string, string[]>,
  bandId: string,
  message: string
) {
  errors[bandId] = [...(errors[bandId] || []), message];
}

function parseInteger(value: string) {
  if (!/^-?\d+$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function hasLegacyNumericCoverage(bands: EditableBand[], platform: DataCreditoPolicyPlatform) {
  const ranges = bands
    .filter((band) => band.platform === platform && !isNoInformationBand(band))
    .map((band) => ({
      min: parseInteger(band.scoreMin),
      max: parseInteger(band.scoreMax),
    }))
    .sort((left, right) => (left.min ?? -1) - (right.min ?? -1));

  return ranges[0]?.min === MIN_NUMERIC_SCORE &&
    ranges.at(-1)?.max === DATACREDITO_LEGACY_MAX_SCORE &&
    ranges.every((range, index) =>
      range.min !== null && range.max !== null &&
      range.min >= MIN_NUMERIC_SCORE && range.max <= DATACREDITO_LEGACY_MAX_SCORE &&
      range.min <= range.max &&
      (index === 0 || range.min === (ranges[index - 1].max ?? -2) + 1)
    );
}

function validateDraftBands(bands: EditableBand[]): ValidationResult {
  const rowErrors: Record<string, string[]> = {};
  const platformErrors: Record<DataCreditoPolicyPlatform, string[]> = {
    ANDROID: [],
    IPHONE: [],
  };
  const canonicalBands: DataCreditoPolicyBand[] = [];
  const ids = new Set<string>();

  for (const band of bands) {
    const scoreMin = parseInteger(band.scoreMin);
    const scoreMax = parseInteger(band.scoreMax);
    const noInformation =
      scoreMin === DATACREDITO_NO_INFORMATION_SCORE &&
      scoreMax === DATACREDITO_NO_INFORMATION_SCORE;
    const initialPaymentPercentage = readFiniteNumber(
      band.initialPaymentPercentage
    );
    const suretyPercentage = readFiniteNumber(band.suretyPercentage);
    const maxFinancedAmount = parseInteger(band.maxFinancedAmount);
    const installmentCount = parseInteger(band.installmentCount);
    const maxInstallmentAmount =
      band.platform === "IPHONE"
        ? parseInteger(band.maxInstallmentAmount)
        : null;

    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(band.id)) {
      addRowError(
        rowErrors,
        band.id,
        "La banda no tiene un identificador estable válido."
      );
    } else if (ids.has(band.id)) {
      addRowError(rowErrors, band.id, "El identificador de la banda está repetido.");
    }
    ids.add(band.id);

    if (!noInformation) {
      if (
        (scoreMin !== null && scoreMin < MIN_NUMERIC_SCORE) ||
        (scoreMax !== null && scoreMax < MIN_NUMERIC_SCORE)
      ) {
        addRowError(
          rowErrors,
          band.id,
          `Los rangos solo admiten puntajes de ${MIN_NUMERIC_SCORE} a ${MAX_NUMERIC_SCORE}. La regla Sin información no sustituye un puntaje inválido.`
        );
      } else {
        if (
          scoreMin === null ||
          scoreMin < MIN_NUMERIC_SCORE ||
          scoreMin > MAX_NUMERIC_SCORE
        ) {
          addRowError(
            rowErrors,
            band.id,
            `El puntaje mínimo debe ser un entero entre ${MIN_NUMERIC_SCORE} y ${MAX_NUMERIC_SCORE}.`
          );
        }

        if (
          scoreMax === null ||
          scoreMax < MIN_NUMERIC_SCORE ||
          scoreMax > MAX_NUMERIC_SCORE
        ) {
          addRowError(
            rowErrors,
            band.id,
            `El puntaje máximo debe ser un entero entre ${MIN_NUMERIC_SCORE} y ${MAX_NUMERIC_SCORE}.`
          );
        }
      }

      if (scoreMin !== null && scoreMax !== null && scoreMin > scoreMax) {
        addRowError(
          rowErrors,
          band.id,
          "El puntaje mínimo no puede superar el máximo."
        );
      }
    }

    if (!band.decision) {
      addRowError(rowErrors, band.id, "Selecciona una decisión.");
    }

    if (
      initialPaymentPercentage === null ||
      initialPaymentPercentage < 0 ||
      initialPaymentPercentage > 100
    ) {
      addRowError(
        rowErrors,
        band.id,
        "La inicial debe estar entre 0 % y 100 %."
      );
    }

    if (
      suretyPercentage === null ||
      suretyPercentage < 0 ||
      suretyPercentage > 100
    ) {
      addRowError(
        rowErrors,
        band.id,
        "La fianza debe estar entre 0 % y 100 %."
      );
    }

    if (
      maxFinancedAmount === null ||
      maxFinancedAmount <= 0 ||
      maxFinancedAmount > MAX_FINANCED_AMOUNT_COP
    ) {
      addRowError(
        rowErrors,
        band.id,
        "El crédito máximo debe ser un entero entre $1 y $100.000.000 COP."
      );
    }

    if (
      installmentCount === null ||
      installmentCount < 1 ||
      installmentCount > MAX_INSTALLMENT_COUNT
    ) {
      addRowError(
        rowErrors,
        band.id,
        `El plazo debe ser un entero entre 1 y ${MAX_INSTALLMENT_COUNT} cuotas.`
      );
    }

    if (
      band.platform === "IPHONE" &&
      (maxInstallmentAmount === null ||
        maxInstallmentAmount <= 0 ||
        maxInstallmentAmount > MAX_INSTALLMENT_AMOUNT_COP)
    ) {
      addRowError(
        rowErrors,
        band.id,
        "El tope de cuota iPhone debe ser un entero entre $1 y $100.000.000 COP."
      );
    }

    if (!rowErrors[band.id]?.length) {
      canonicalBands.push({
        id: band.id,
        platform: band.platform,
        scoreMin: scoreMin as number,
        scoreMax: scoreMax as number,
        decision: band.decision as DataCreditoPolicyDecision,
        initialPaymentPercentage: initialPaymentPercentage as number,
        suretyPercentage: suretyPercentage as number,
        maxFinancedAmount: maxFinancedAmount as number,
        installmentCount: installmentCount as number,
        maxInstallmentAmount:
          band.platform === "IPHONE"
            ? (maxInstallmentAmount as number)
            : null,
      });
    }
  }

  for (const platform of PLATFORMS) {
    const platformDrafts = bands.filter((band) => band.platform === platform);

    if (!platformDrafts.length) {
      platformErrors[platform].push(
        `Agrega al menos una banda para ${platform === "ANDROID" ? "Android" : "iPhone"}.`
      );
      continue;
    }

    const noInformationDrafts = platformDrafts.filter(isNoInformationBand);
    if (noInformationDrafts.length === 0) {
      platformErrors[platform].push(
        `Agrega la regla Sin información para ${platformLabel(platform)}.`
      );
    } else if (noInformationDrafts.length > 1) {
      const message = `Debe existir una sola regla Sin información para ${platformLabel(platform)}.`;
      platformErrors[platform].push(message);
      for (const band of noInformationDrafts) {
        addRowError(rowErrors, band.id, message);
      }
    }

    if (platformDrafts.some((band) => rowErrors[band.id]?.length)) {
      platformErrors[platform].push(
        "Corrige las bandas incompletas antes de validar la cobertura."
      );
      continue;
    }

    const sorted = canonicalBands
      .filter(
        (band) => band.platform === platform && !isNoInformationBand(band)
      )
      .sort((left, right) => left.scoreMin - right.scoreMin);

    if (sorted[0]?.scoreMin !== MIN_NUMERIC_SCORE) {
      platformErrors[platform].push("La cobertura debe comenzar en 0.");
    }

    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1];
      const current = sorted[index];

      if (current.scoreMin <= previous.scoreMax) {
        const message = `Se solapa con la banda ${previous.scoreMin}–${previous.scoreMax}.`;
        addRowError(rowErrors, current.id, message);
        platformErrors[platform].push(
          `Hay un solapamiento desde el puntaje ${current.scoreMin}.`
        );
      } else if (current.scoreMin !== previous.scoreMax + 1) {
        platformErrors[platform].push(
          `Hay un hueco entre ${previous.scoreMax} y ${current.scoreMin}.`
        );
      }
    }

    if (sorted.at(-1)?.scoreMax !== MAX_NUMERIC_SCORE) {
      platformErrors[platform].push(
        hasLegacyNumericCoverage(bands, platform)
          ? `Agrega una banda de ${DATACREDITO_LEGACY_MAX_SCORE + 1} a ${MAX_NUMERIC_SCORE} con su propia decisión y condiciones.`
          : `La cobertura debe terminar en ${MAX_NUMERIC_SCORE}.`
      );
    }
  }

  const valid =
    Object.values(rowErrors).every((errors) => errors.length === 0) &&
    PLATFORMS.every((platform) => platformErrors[platform].length === 0);

  return {
    valid,
    rowErrors,
    platformErrors,
    canonicalBands: valid
      ? canonicalBands.sort((left, right) => {
          const platformOrder =
            PLATFORMS.indexOf(left.platform) - PLATFORMS.indexOf(right.platform);
          return platformOrder || left.scoreMin - right.scoreMin;
        })
      : [],
  };
}

function formatDate(value: string | null) {
  if (!value) return "Sin fecha de publicación";
  const date = new Date(value);

  return Number.isNaN(date.getTime())
    ? "Fecha no disponible"
    : new Intl.DateTimeFormat("es-CO", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function parseDailyQueryLimitDraft(
  value: string
): DailyQueryLimitDraftValidation {
  const normalized = value.trim();
  if (!normalized) {
    return { value: null, error: null };
  }

  const parsed = Number(normalized);
  if (
    !/^\d+$/.test(normalized) ||
    !Number.isInteger(parsed) ||
    parsed < 0 ||
    parsed > MAX_ALLY_DAILY_QUERY_LIMIT
  ) {
    return {
      value: null,
      error: `Ingresa un entero entre 0 y ${MAX_ALLY_DAILY_QUERY_LIMIT.toLocaleString(
        "es-CO"
      )}, o deja el campo vacío para no limitar.`,
    };
  }

  return { value: parsed, error: null };
}

function dailyQueryLimitDraftValue(ally: DataCreditoPolicyAlly) {
  return ally.dailyQueryLimit === null ? "" : String(ally.dailyQueryLimit);
}

function branchQuotaDraftValue(ally: DataCreditoPolicyAlly): BranchQuotaDraft {
  return {
    enabled: ally.branchQuotaEnabled,
    limits: Object.fromEntries(ally.branches.filter((branch) => branch.active)
      .map((branch) => [String(branch.id), String(branch.dailyQueryLimit ?? 0)])),
    reason: "", dirty: false,
  };
}

function branchQuotaDraftChanged(ally: DataCreditoPolicyAlly, draft: BranchQuotaDraft) {
  return draft.enabled !== ally.branchQuotaEnabled || draft.reason.trim().length > 0 ||
    ally.branches.some((branch) => branch.active && (draft.limits[String(branch.id)] ?? "0").trim() !== String(branch.dailyQueryLimit ?? 0));
}

function validateBranchQuotaDraft(ally: DataCreditoPolicyAlly, draft: BranchQuotaDraft, parentQuotaDirty: boolean) {
  const activeBranches = ally.branches.filter((branch) => branch.active);
  const issues: string[] = [];
  const limits = activeBranches.map((branch) => ({ branch,
    value: parseInteger(draft.limits[String(branch.id)] ?? "0") }));
  const allocated = limits.reduce((sum, item) => sum + (item.value !== null && item.value >= 0 ? item.value : 0), 0);
  if (parentQuotaDirty) issues.push("Guarda primero el cupo diario del aliado antes de distribuirlo por sedes.");
  if (limits.some((item) => item.value === null || item.value < 0 || item.value > MAX_ALLY_DAILY_QUERY_LIMIT)) {
    issues.push("Cada sede debe tener un número entero de consultas igual o mayor que 0.");
  }
  if (draft.enabled) {
    if (ally.dailyQueryLimit === null) issues.push("Define y guarda un cupo diario total para este aliado antes de distribuirlo por sedes.");
    if (!activeBranches.length) issues.push("Este aliado necesita al menos una sede activa para distribuir el cupo.");
    if (ally.dailyQueryLimit !== null && allocated > ally.dailyQueryLimit) {
      issues.push(`La distribución suma ${allocated.toLocaleString("es-CO")} y supera el cupo total de ${ally.dailyQueryLimit.toLocaleString("es-CO")}.`);
    }
  }
  if (draft.reason.length > 240) issues.push("El motivo puede tener hasta 240 caracteres.");
  return { valid: issues.length === 0, issues, allocated,
    unallocated: ally.dailyQueryLimit === null ? null : Math.max(0, ally.dailyQueryLimit - allocated),
    limits };
}

function formatDailyQuotaReset(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "al iniciar el siguiente día";
  }

  return new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Bogota",
  }).format(date);
}

function formatCop(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "Valor no válido";

  return new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(value);
}

function platformLabel(platform: DataCreditoPolicyPlatform) {
  return platform === "ANDROID" ? "Android" : "iPhone";
}

function focusPolicyBandEditor(bandId: string) {
  window.requestAnimationFrame(() => {
    const editor = document.getElementById(`datacredito-policy-band-${bandId}`);
    let container: HTMLElement | null = editor;
    while (container) {
      if (container.tagName === "DETAILS") (container as HTMLDetailsElement).open = true;
      container = container.parentElement;
    }
    editor?.focus();
  });
}

function PolicyBandRow({
  band,
  index,
  bandNumber,
  errors,
  disabled,
  onChange,
  onRemove,
}: {
  band: EditableBand;
  index: number;
  bandNumber: number | null;
  errors: string[];
  disabled: boolean;
  onChange: (bandId: string, field: keyof EditableBand, value: string) => void;
  onRemove: (bandId: string) => void;
}) {
  const idPrefix = `datacredito-${band.platform.toLowerCase()}-${index}`;
  const errorId = `${idPrefix}-errors`;
  const rangeDescriptionId = `${idPrefix}-range-description`;
  const maxFinancedDescriptionId = `${idPrefix}-max-financed-description`;
  const maxInstallmentDescriptionId =
    `${idPrefix}-max-installment-description`;
  const invalid = errors.length > 0;
  const [expanded, setExpanded] = useState(invalid);
  useEffect(() => {
    if (!invalid) return;
    const editor = document.getElementById(`datacredito-policy-band-${band.id}`);
    if (editor?.tagName === "DETAILS") (editor as HTMLDetailsElement).open = true;
  }, [band.id, invalid]);
  const noInformation = isNoInformationBand(band);
  const rowLabel = noInformation
    ? "Sin información"
    : `Banda ${bandNumber ?? index + 1}`;
  const rangeDescriptionIds = [
    noInformation ? rangeDescriptionId : null,
    invalid ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ") || undefined;
  const maxFinancedDescriptionIds = [
    maxFinancedDescriptionId,
    invalid ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ");
  const maxInstallmentDescriptionIds = [
    maxInstallmentDescriptionId,
    invalid ? errorId : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <details
      id={`datacredito-policy-band-${band.id}`}
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
      className={`rounded-[var(--fp-radius-md)] border focus:outline-none focus:ring-2 focus:ring-[var(--fp-lime)] focus:ring-offset-2 ${
        invalid
          ? "border-[var(--fp-danger)] bg-[var(--fp-danger-soft)]"
          : "border-[var(--fp-border)] bg-[var(--fp-surface)]"
      }`}
      tabIndex={-1}
      role="group"
      aria-label={`${rowLabel} para ${platformLabel(band.platform)}`}
    >
      <summary className={styles.bandSummary}>
        <span><strong>{noInformation ? rowLabel : `${band.scoreMin || "…"}–${band.scoreMax || "…"}`}</strong>
          <small>{band.decision === "APROBADO" ? "Aprobado" : band.decision === "RECHAZADO" ? "Rechazado" : "Decisión pendiente"}
            {" · "}{band.suretyPercentage ? `Fianza ${band.suretyPercentage} %` : "Fianza pendiente"}</small></span>
        <span><strong>{band.initialPaymentPercentage || "0"} % de inicial</strong>
          <small>Hasta {formatCop(readFiniteNumber(band.maxFinancedAmount))} · {band.installmentCount || "…"} cuotas</small></span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className={styles.bandDetails}>
      <div className="mb-4 flex items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="text-sm text-[var(--fp-graphite)]">
            {rowLabel}
          </strong>
          {noInformation ? <Badge>Regla especial</Badge> : null}
          {band.decision ? (
            <StatusPill tone={band.decision === "APROBADO" ? "positive" : "danger"}>
              {band.decision}
            </StatusPill>
          ) : (
            <StatusPill>Sin decisión</StatusPill>
          )}
        </div>
        <Button
          variant="ghost"
          onClick={() => onRemove(band.id)}
          disabled={disabled}
          aria-label={`Quitar ${rowLabel.toLowerCase()} de ${platformLabel(band.platform)}`}
        >
          <Trash2 className="h-4 w-4" aria-hidden="true" />
          <span className="hidden sm:inline">Quitar</span>
        </Button>
      </div>

      {noInformation ? (
        <p
          id={rangeDescriptionId}
          className="mb-4 text-sm leading-6 text-[var(--fp-muted)]"
        >
          Se aplica únicamente cuando Experian responde explícitamente que no
          hay información para el titular. No cubre puntajes inválidos ni
          respuestas técnicas incompletas.
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-7">
        {noInformation ? (
          <>
            <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
              Puntaje mínimo
              <Input
                id={`${idPrefix}-min`}
                type="text"
                value="No aplica"
                readOnly
                disabled={disabled}
                className="bg-[var(--fp-bg)] text-[var(--fp-muted)]"
                aria-readonly="true"
                aria-describedby={rangeDescriptionIds}
              />
            </label>

            <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
              Puntaje máximo
              <Input
                id={`${idPrefix}-max`}
                type="text"
                value="No aplica"
                readOnly
                disabled={disabled}
                className="bg-[var(--fp-bg)] text-[var(--fp-muted)]"
                aria-readonly="true"
                aria-describedby={rangeDescriptionIds}
              />
            </label>
          </>
        ) : (
          <>
            <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
              Puntaje mínimo
              <Input
                id={`${idPrefix}-min`}
                type="number"
                inputMode="numeric"
                min={MIN_NUMERIC_SCORE}
                max={MAX_NUMERIC_SCORE}
                step={1}
                value={band.scoreMin}
                onChange={(event) =>
                  onChange(band.id, "scoreMin", event.target.value)
                }
                disabled={disabled}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
              />
            </label>

            <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
              Puntaje máximo
              <Input
                id={`${idPrefix}-max`}
                type="number"
                inputMode="numeric"
                min={MIN_NUMERIC_SCORE}
                max={MAX_NUMERIC_SCORE}
                step={1}
                value={band.scoreMax}
                onChange={(event) =>
                  onChange(band.id, "scoreMax", event.target.value)
                }
                disabled={disabled}
                aria-invalid={invalid}
                aria-describedby={invalid ? errorId : undefined}
              />
            </label>
          </>
        )}

        <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
          Decisión
          <Select
            id={`${idPrefix}-decision`}
            value={band.decision}
            onChange={(event) =>
              onChange(band.id, "decision", event.target.value)
            }
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
          >
            <option value="">Seleccionar</option>
            <option value="APROBADO">Aprobado</option>
            <option value="RECHAZADO">Rechazado</option>
          </Select>
        </label>

        <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
          Inicial (%)
          <Input
            id={`${idPrefix}-initial`}
            type="number"
            inputMode="decimal"
            min={0}
            max={100}
            step="0.01"
            value={band.initialPaymentPercentage}
            onChange={(event) =>
              onChange(
                band.id,
                "initialPaymentPercentage",
                event.target.value
              )
            }
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
          />
        </label>

        <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
          Plazo máximo (cuotas)
          <Input
            id={`${idPrefix}-installments`}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_INSTALLMENT_COUNT}
            step={1}
            value={band.installmentCount}
            onChange={(event) =>
              onChange(band.id, "installmentCount", event.target.value)
            }
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? errorId : undefined}
          />
        </label>

        <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
          Monto máximo a financiar
          <Input
            id={`${idPrefix}-max-financed`}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_FINANCED_AMOUNT_COP}
            step={1}
            value={band.maxFinancedAmount}
            onChange={(event) =>
              onChange(band.id, "maxFinancedAmount", event.target.value)
            }
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={maxFinancedDescriptionIds}
          />
          <span
            id={maxFinancedDescriptionId}
            className="text-xs font-normal leading-5 text-[var(--fp-muted)]"
          >
            Valor entero en COP, hasta $100.000.000.
          </span>
        </label>

        {band.platform === "IPHONE" ? (
          <label className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]">
            Tope de cuota iPhone
            <Input
              id={`${idPrefix}-max-installment`}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_INSTALLMENT_AMOUNT_COP}
              step={1}
              value={band.maxInstallmentAmount}
              onChange={(event) =>
                onChange(
                  band.id,
                  "maxInstallmentAmount",
                  event.target.value
                )
              }
              disabled={disabled}
              aria-invalid={invalid}
              aria-describedby={maxInstallmentDescriptionIds}
            />
            <span
              id={maxInstallmentDescriptionId}
              className="text-xs font-normal leading-5 text-[var(--fp-muted)]"
            >
              Valor máximo permitido por cuota, en pesos colombianos.
            </span>
          </label>
        ) : null}
      </div>

      {invalid ? (
        <ul
          id={errorId}
          className="mt-4 list-disc space-y-1 pl-5 text-sm font-semibold text-[var(--fp-danger)]"
          role="alert"
        >
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}
      </div>
    </details>
  );
}

function PlatformEditor({
  platform,
  bands,
  errors,
  rowErrors,
  disabled,
  onAdd,
  onAddNoInformation,
  onChange,
  onRemove,
}: {
  platform: DataCreditoPolicyPlatform;
  bands: EditableBand[];
  errors: string[];
  rowErrors: Record<string, string[]>;
  disabled: boolean;
  onAdd: (platform: DataCreditoPolicyPlatform) => void;
  onAddNoInformation: (platform: DataCreditoPolicyPlatform) => void;
  onChange: (bandId: string, field: keyof EditableBand, value: string) => void;
  onRemove: (bandId: string) => void;
}) {
  const titleId = `datacredito-${platform.toLowerCase()}-policy-title`;
  const noInformationBand = bands.find(isNoInformationBand);
  const hasUpperBandGap = hasLegacyNumericCoverage(bands, platform);
  const hasNoInformation = Boolean(noInformationBand);
  const noInformationPending = Boolean(
    noInformationBand && rowErrors[noInformationBand.id]?.length
  );

  return (
    <Card className="p-5 sm:p-6" aria-labelledby={titleId}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <span
            className="grid h-10 w-10 shrink-0 place-items-center rounded-[var(--fp-radius-md)] bg-[var(--fp-navy)] text-white"
            aria-hidden="true"
          >
            <Smartphone className="h-5 w-5" />
          </span>
          <div>
            <h2
              id={titleId}
              className="text-xl font-black text-[var(--fp-graphite)]"
            >
              Bandas {platformLabel(platform)}
            </h2>
            <ParameterHelp title="Cobertura de puntajes">
              Rangos inclusivos con cobertura continua de {MIN_NUMERIC_SCORE} a {MAX_NUMERIC_SCORE}. Debe existir
              una regla adicional para Sin información.
            </ParameterHelp>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasNoInformation ? (
            <StatusPill tone={noInformationPending ? "neutral" : "positive"}>
              {noInformationPending
                ? "Sin información pendiente"
                : "Sin información configurada"}
            </StatusPill>
          ) : (
            <Button
              variant="secondary"
              onClick={() => onAddNoInformation(platform)}
              disabled={disabled}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Agregar Sin información
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => onAdd(platform)}
            disabled={disabled}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {hasUpperBandGap
              ? `Agregar banda ${DATACREDITO_LEGACY_MAX_SCORE + 1}–${MAX_NUMERIC_SCORE}`
              : "Agregar banda"}
          </Button>
        </div>
      </div>

      {errors.length ? (
        <ul
          className="mt-5 list-disc space-y-1 rounded-[var(--fp-radius-md)] border border-[var(--fp-amber)] bg-[var(--fp-amber-soft)] px-5 py-4 text-sm font-semibold text-[var(--fp-amber)]"
          role="alert"
        >
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      ) : null}

      <div className="mt-5 space-y-4">
        {bands.length ? (
          bands.map((band, index) => (
            <PolicyBandRow
              key={band.id}
              band={band}
              index={index}
              bandNumber={
                isNoInformationBand(band)
                  ? null
                  : bands
                      .slice(0, index + 1)
                      .filter((candidate) => !isNoInformationBand(candidate))
                      .length
              }
              errors={rowErrors[band.id] || []}
              disabled={disabled}
              onChange={onChange}
              onRemove={onRemove}
            />
          ))
        ) : (
          <EmptyState
            title={`Sin bandas para ${platformLabel(platform)}`}
            description="Agrega los rangos manualmente. No se aplican umbrales ni porcentajes predeterminados."
            action={
              <Button
                variant="secondary"
                onClick={() => onAdd(platform)}
                disabled={disabled}
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                Crear primera banda
              </Button>
            }
          />
        )}
      </div>
    </Card>
  );
}

type PolicyConsoleTab = "POLICIES" | "ASSIGNMENTS" | "DOCUMENT_LIMITS" | "SECOND_CREDIT" | "INDIVIDUAL_AUTHORIZATIONS";

function PriorityRuleEditor({
  rules,
  validation,
  disabled,
  idPrefix,
  onThresholdChange,
}: {
  rules: EditablePriorityRules;
  validation: PriorityRulesValidationResult;
  disabled: boolean;
  idPrefix: string;
  onThresholdChange: (
    rule: keyof EditablePriorityRules,
    platform: DataCreditoPolicyPlatform,
    rejectAboveCop: string
  ) => void;
}) {
  const errorId = `${idPrefix}-error`;
  const ruleDefinitions = [
    {
      key: "telcoDelinquency" as const,
      title: "Mora vigente TELCOS",
      description:
        "Usa exclusivamente el agregado del sector TELCOS informado por MiDecisor.",
      priority: 1,
    },
    {
      key: "totalDelinquency" as const,
      title: "Mora vigente total",
      description:
        "Usa el total general de mora vigente informado por MiDecisor, sin volver a sumar los sectores.",
      priority: 2,
    },
  ];

  return (
    <div className={styles.ruleGrid}>
      {ruleDefinitions.map((definition) => {
        const rule = rules[definition.key];
        const ruleComplete = PLATFORMS.every((platform) => {
          const threshold = parseInteger(rule.rejectAboveCopByPlatform[platform]);
          return threshold !== null && threshold > 0 && threshold <= MAX_PRIORITY_REJECTION_AMOUNT_COP;
        });
        return (
          <ParameterDisclosure key={definition.key}
            title={definition.key === "telcoDelinquency" ? "Mora TELCOS" : "Mora total"}
            number={definition.priority === 1 ? "01" : "02"}
            badge={<StatusPill tone={!rule.enabled ? "neutral" : ruleComplete ? "positive" : "warning"}>
              {!rule.enabled ? "Inactiva" : ruleComplete ? "Activa" : "Configuración pendiente"}
            </StatusPill>}>
            <fieldset>
              <legend className="sr-only">{definition.title}</legend>
              <ParameterHelp title="Cómo se evalúa esta regla">
                {definition.description} Las reglas de mora se evalúan antes del puntaje y usan el umbral de la plataforma consultada.
                Solo rechaza cuando la mora es mayor; el valor exacto continúa a la siguiente regla.
                <div className={styles.actions}><span>1 · Mora TELCOS</span><span>2 · Mora total</span><span>3 · Bandas de puntaje</span></div>
                Rechaza únicamente la solicitud de la plataforma cuyo umbral fue superado. <StatusPill tone="danger">RECHAZADO</StatusPill>
              </ParameterHelp>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {PLATFORMS.map((platform) => {
                const platformLabel =
                  platform === "ANDROID" ? "Android" : "iPhone";
                const platformKey = platform.toLocaleLowerCase("es-CO");
                const ruleKey =
                  definition.key === "telcoDelinquency" ? "telcos" : "total";
                const previewId = `${idPrefix}-${ruleKey}-${platformKey}-preview`;
                const rejectAboveCop =
                  rule.rejectAboveCopByPlatform[platform];
                const parsedThreshold = parseInteger(rejectAboveCop);
                const thresholdValid =
                  parsedThreshold !== null &&
                  parsedThreshold > 0 &&
                  parsedThreshold <= MAX_PRIORITY_REJECTION_AMOUNT_COP;
                const describedBy =
                  !thresholdValid && validation.issues.length
                    ? `${previewId} ${errorId}`
                    : previewId;

                return (
                  <label
                    key={platform}
                    className="grid gap-2 text-sm font-bold text-[var(--fp-graphite)]"
                  >
                    {definition.title} {platformLabel} superior a (COP)
                    <Input
                      id={`${idPrefix}-${ruleKey}-${platformKey}-threshold`}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={MAX_PRIORITY_REJECTION_AMOUNT_COP}
                      step={1}
                      value={rejectAboveCop}
                      onChange={(event) =>
                        onThresholdChange(
                          definition.key,
                          platform,
                          event.target.value
                        )
                      }
                      disabled={disabled}
                      aria-invalid={!thresholdValid}
                      aria-describedby={describedBy}
                    />
                    <span
                      id={previewId}
                      className="text-xs font-normal leading-5 text-[var(--fp-muted)]"
                    >
                      Umbral {platformLabel}: {formatCop(parsedThreshold)}.
                    </span>
                  </label>
                );
              })}
            </div>
            </fieldset>
          </ParameterDisclosure>
        );
      })}
      {validation.issues.length ? <ul id={errorId} className={styles.error} role="alert">
        {validation.issues.map((issue) => <li key={issue}>{issue}</li>)}
      </ul> : null}
    </div>
  );
}

function allyDraftKey(allyId: number) {
  return String(allyId);
}

function renderPolicyBandSummary(bands: EditableBand[]) {
  return <div className={styles.reviewTableWrap}>
    <table className={styles.reviewTable}>
      <caption className="sr-only">Condiciones de las bandas de Android e iPhone</caption>
      <thead><tr><th scope="col">Plataforma</th><th scope="col">Puntaje</th><th scope="col">Decisión</th><th scope="col">Inicial</th><th scope="col">Fianza</th><th scope="col">Monto máximo</th><th scope="col">Plazo máximo</th><th scope="col">Tope por cuota</th></tr></thead>
      <tbody>{bands.map((band) => <tr key={band.id}>
        <th scope="row">{platformLabel(band.platform)}</th>
        <td>{isNoInformationBand(band) ? "Sin información" : `${band.scoreMin}–${band.scoreMax}`}</td>
        <td>{band.decision === "APROBADO" ? "Aprobado" : band.decision === "RECHAZADO" ? "Rechazado" : "Pendiente"}</td>
        <td>{band.initialPaymentPercentage} %</td><td>{band.suretyPercentage} %</td>
        <td>{formatCop(readFiniteNumber(band.maxFinancedAmount))}</td>
        <td>{band.installmentCount} cuotas</td>
        <td>{band.platform === "IPHONE" ? formatCop(readFiniteNumber(band.maxInstallmentAmount)) : "—"}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export default function DatacreditoPolicyConsole() {
  const [enabled, setEnabled] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [productionReady, setProductionReady] = useState(false);
  const [connectionKnown, setConnectionKnown] = useState(false);
  const [providerEnvironment, setProviderEnvironment] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<DataCreditoPolicyProfile[]>([]);
  const [allies, setAllies] = useState<DataCreditoPolicyAlly[]>([]);
  const [defaultPolicyId, setDefaultPolicyId] = useState<string | null>(null);
  const [financialDefaults, setFinancialDefaults] =
    useState<DataCreditoAresPolicyFinancialSettings>(
      DEFAULT_FINANCIAL_SETTINGS
    );
  const [selectedPolicyId, setSelectedPolicyId] = useState<string | null>(null);
  const [version, setVersion] = useState<number | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [bands, setBands] = useState<EditableBand[]>([]);
  const [pendingBandRemoval, setPendingBandRemoval] = useState<PendingBandRemoval | null>(null);
  const [bandRemovalConfirmOpen, setBandRemovalConfirmOpen] = useState(false);
  const [financialSettings, setFinancialSettings] =
    useState<EditableFinancialSettings>(
      toEditableFinancialSettings(DEFAULT_FINANCIAL_SETTINGS)
    );
  const [priorityRules, setPriorityRules] =
    useState<EditablePriorityRules | null>(null);
  const [assignmentDrafts, setAssignmentDrafts] = useState<Record<string, string>>({});
  const [dailyQueryLimitDrafts, setDailyQueryLimitDrafts] = useState<
    Record<string, string>
  >({});
  const [branchQuotaDrafts, setBranchQuotaDrafts] = useState<Record<string, BranchQuotaDraft>>({});
  const [branchQuotaAllyId, setBranchQuotaAllyId] = useState<number | null>(null);
  const [pendingBranchQuotaSave, setPendingBranchQuotaSave] = useState<PendingBranchQuotaSave | null>(null);
  const [savingBranchQuotas, setSavingBranchQuotas] = useState(false);
  const [branchQuotaError, setBranchQuotaError] = useState<string | null>(null);
  const [branchQuotaNotice, setBranchQuotaNotice] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<PolicyConsoleTab>("POLICIES");
  const [visitedTabs, setVisitedTabs] = useState<PolicyConsoleTab[]>(["POLICIES"]);
  const mutationBusyRef = useRef(false);
  const applyTab = (tab: PolicyConsoleTab) => {
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    setVisitedTabs((current) => current.includes(tab) ? current : [...current, tab]);
    setActiveTab(tab);
  };
  const [assignmentQuery, setAssignmentQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingAssignments, setSavingAssignments] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [assignmentConfirmOpen, setAssignmentConfirmOpen] = useState(false);
  const [reloadConfirmOpen, setReloadConfirmOpen] = useState(false);
  const [switchConfirmOpen, setSwitchConfirmOpen] = useState(false);
  const [pendingPolicyId, setPendingPolicyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [policyEditing, setPolicyEditing] = useState(false);
  const [policyDetailOpen, setPolicyDetailOpen] = useState(false);
  const [editDiscardConfirmOpen, setEditDiscardConfirmOpen] = useState(false);
  const [createStep, setCreateStep] = useState<1 | 2 | 3 | 4>(1);
  const [newPolicyExpandedPlatform, setNewPolicyExpandedPlatform] = useState<DataCreditoPolicyPlatform | null>("ANDROID");
  const [newPolicyFinancialOpen, setNewPolicyFinancialOpen] = useState(false);
  const [createdPolicyForAssignment, setCreatedPolicyForAssignment] = useState<{ id: string; name: string } | null>(null);
  const [assignmentTargetPolicyId, setAssignmentTargetPolicyId] = useState<string | null>(null);
  const [newPolicySource, setNewPolicySource] = useState<{
    id: string; name: string; version: number; bandIds: string[];
  } | null>(null);
  const [newPolicyBands, setNewPolicyBands] = useState<EditableBand[]>([]);
  const [copyDiscardConfirmOpen, setCopyDiscardConfirmOpen] = useState(false);
  const [pendingCopyTab, setPendingCopyTab] = useState<PolicyConsoleTab | null>(null);
  const [newPolicyName, setNewPolicyName] = useState("");
  const [newPolicyDescription, setNewPolicyDescription] = useState("");
  const [newPolicyFinancialSettings, setNewPolicyFinancialSettings] =
    useState<EditableFinancialSettings>(
      toEditableFinancialSettings(DEFAULT_FINANCIAL_SETTINGS)
    );
  const [newPolicyPriorityRules, setNewPolicyPriorityRules] =
    useState<EditablePriorityRules>(
      toEditablePriorityRules(DEFAULT_PRIORITY_RULES)
    );
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [correlationId, setCorrelationId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [catalogRecovery, setCatalogRecovery] = useState<{
    preferredPolicyId: string | null;
    preservePolicyDraft: boolean;
    preserveAssignmentDrafts: boolean;
    confirmedBranchAllyIds?: number[];
    message: string;
  } | null>(null);
  const catalogRecoveryRef = useRef(catalogRecovery);
  catalogRecoveryRef.current = catalogRecovery;

  const recordCommittedMutation = (
    payload: JsonRecord,
    response: Response,
    recovery: NonNullable<typeof catalogRecovery>
  ) => {
    if (payload.operationCommitted !== true || payload.catalogReloadRequired !== true) return false;
    catalogRecoveryRef.current = recovery;
    setCatalogRecovery(recovery);
    setConfirmOpen(false);
    setAssignmentConfirmOpen(false);
    setDeleteConfirmOpen(false);
    setPendingBranchQuotaSave(null);
    setError(null);
    setNotice(null);
    setCorrelationId(getCorrelationId(payload, response));
    return true;
  };

  const validation = useMemo(() => validateDraftBands(bands), [bands]);
  const newPolicyBandValidation = useMemo(() => validateDraftBands(newPolicyBands), [newPolicyBands]);
  const editableBands = createOpen ? newPolicyBands : bands;
  const editableBandValidation = createOpen ? newPolicyBandValidation : validation;
  const currentSurety = readFiniteNumber(
    createOpen ? newPolicyFinancialSettings.fianzaTotalPorcentaje : financialSettings.fianzaTotalPorcentaje
  );
  const validCurrentSurety = currentSurety !== null && currentSurety >= 0 && currentSurety <= 100;
  const draftSuretyPercentage = validCurrentSurety ? String(currentSurety) : "";
  const bandsHaveCurrentSurety = validCurrentSurety && editableBands.every(
    (band) => readFiniteNumber(band.suretyPercentage) === currentSurety
  );
  const financialValidation = useMemo(
    () => validateFinancialSettings(financialSettings),
    [financialSettings]
  );
  const priorityRulesValidation = useMemo(
    () => validatePriorityRules(priorityRules),
    [priorityRules]
  );
  const newPolicyFinancialValidation = useMemo(
    () => validateFinancialSettings(newPolicyFinancialSettings),
    [newPolicyFinancialSettings]
  );
  const newPolicyPriorityRulesValidation = useMemo(
    () => validatePriorityRules(newPolicyPriorityRules),
    [newPolicyPriorityRules]
  );
  const newPolicyNameValid = newPolicyName.trim().length >= 3;
  const createStageValid = createStep === 1 ? newPolicyNameValid
    : createStep === 2 ? newPolicyPriorityRulesValidation.valid
    : createStep === 3 ? newPolicyBandValidation.valid && newPolicyFinancialValidation.valid && !pendingBandRemoval
    : newPolicyNameValid && newPolicyPriorityRulesValidation.valid && newPolicyBandValidation.valid && newPolicyFinancialValidation.valid && !pendingBandRemoval;
  useEffect(() => {
    if (!createOpen) return;
    let cancelled = false;
    window.requestAnimationFrame(() => {
      if (cancelled) return;
      const heading = document.getElementById("policy-create-step-title");
      heading?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      heading?.focus({ preventScroll: true });
    });
    return () => { cancelled = true; };
  }, [createOpen, createStep]);
  const selectedProfile = useMemo(
    () => profiles.find((profile) => profile.id === selectedPolicyId) || null,
    [profiles, selectedPolicyId]
  );
  const bandRemovalSnapshot = JSON.stringify({
    selectedPolicyId: createOpen ? newPolicySource?.id : selectedPolicyId,
    version: createOpen ? newPolicySource?.version : version,
    creatingPolicy: createOpen,
    bands: editableBands,
  });
  const bandRemovalPlan = pendingBandRemoval
    ? getPolicyBandRemovalPlan(editableBands, pendingBandRemoval.bandId)
    : null;
  const bandRemovalSource = editableBands.find((band) => band.id === pendingBandRemoval?.bandId);
  const bandRemovalTarget = editableBands.find((band) => band.id === pendingBandRemoval?.targetBandId);
  const bandRemovalOption = bandRemovalPlan?.kind === "MERGE"
    ? bandRemovalPlan.options.find((option) => option.targetBandId === pendingBandRemoval?.targetBandId)
    : null;
  const bandRemovalReady = Boolean(pendingBandRemoval && bandRemovalOption && bandRemovalTarget &&
    pendingBandRemoval.snapshot === bandRemovalSnapshot &&
    !editableBandValidation.rowErrors[bandRemovalTarget.id]?.length);
  const latestBandRemovalRef = useRef({ snapshot: bandRemovalSnapshot, pending: pendingBandRemoval });
  latestBandRemovalRef.current = { snapshot: bandRemovalSnapshot, pending: pendingBandRemoval };
  const pendingRemovalBandId = pendingBandRemoval?.bandId;
  useEffect(() => {
    if (!pendingRemovalBandId) return;
    let cancelled = false;
    window.requestAnimationFrame(() => {
      if (cancelled) return;
      const selector = document.getElementById("policy-band-removal-target");
      selector?.scrollIntoView({ block: "center", behavior: "smooth" });
      selector?.focus({ preventScroll: true });
    });
    return () => { cancelled = true; };
  }, [pendingRemovalBandId]);
  const dailyQueryLimitValidations = useMemo(
    () =>
      Object.fromEntries(
        allies.map((ally) => {
          const key = allyDraftKey(ally.id);
          return [
            key,
            parseDailyQueryLimitDraft(
              dailyQueryLimitDrafts[key] ?? dailyQueryLimitDraftValue(ally)
            ),
          ];
        })
      ) as Record<string, DailyQueryLimitDraftValidation>,
    [allies, dailyQueryLimitDrafts]
  );
  const dailyQueryLimitsValid = useMemo(
    () =>
      Object.values(dailyQueryLimitValidations).every(
        (validationResult) => !validationResult.error
      ),
    [dailyQueryLimitValidations]
  );
  const hasDailyQueryLimitDraftChanges = useMemo(
    () =>
      allies.some((ally) => {
        const key = allyDraftKey(ally.id);
        const draft =
          dailyQueryLimitDrafts[key] ?? dailyQueryLimitDraftValue(ally);
        const validationResult = dailyQueryLimitValidations[key];
        return validationResult?.error
          ? draft.trim() !== dailyQueryLimitDraftValue(ally)
          : validationResult?.value !== ally.dailyQueryLimit;
      }),
    [allies, dailyQueryLimitDrafts, dailyQueryLimitValidations]
  );
  const assignmentChanges = useMemo<AssignmentChange[]>(
    () =>
      allies.flatMap((ally) => {
        const key = allyDraftKey(ally.id);
        const policyId = assignmentDrafts[key] || ally.policyId;
        const dailyLimitValidation = dailyQueryLimitValidations[key];
        if (!dailyLimitValidation || dailyLimitValidation.error) return [];

        const dailyQueryLimit = dailyLimitValidation.value;
        const policyChanged = policyId !== ally.policyId;
        const dailyQueryLimitChanged =
          dailyQueryLimit !== ally.dailyQueryLimit;

        return policyChanged || dailyQueryLimitChanged
          ? [
              {
                ally,
                policyId,
                dailyQueryLimit,
                policyChanged,
                dailyQueryLimitChanged,
              },
            ]
          : [];
      }),
    [allies, assignmentDrafts, dailyQueryLimitValidations]
  );
  const policyAssignmentChangeCount = assignmentChanges.filter(
    (change) => change.policyChanged
  ).length;
  const dailyQueryLimitChangeCount = assignmentChanges.filter(
    (change) => change.dailyQueryLimitChanged
  ).length;
  const branchQuotaAlly = allies.find((ally) => ally.id === branchQuotaAllyId) || null;
  const branchQuotaDraft = branchQuotaAlly
    ? branchQuotaDrafts[allyDraftKey(branchQuotaAlly.id)] || branchQuotaDraftValue(branchQuotaAlly)
    : null;
  const branchQuotaParentDirty = branchQuotaAlly
    ? dailyQueryLimitValidations[allyDraftKey(branchQuotaAlly.id)]?.value !== branchQuotaAlly.dailyQueryLimit ||
      Boolean(dailyQueryLimitValidations[allyDraftKey(branchQuotaAlly.id)]?.error)
    : false;
  const branchQuotaValidation = branchQuotaAlly && branchQuotaDraft
    ? validateBranchQuotaDraft(branchQuotaAlly, branchQuotaDraft, branchQuotaParentDirty)
    : null;
  const branchQuotaHasChanges = Boolean(branchQuotaAlly && branchQuotaDraft && branchQuotaDraftChanged(branchQuotaAlly, branchQuotaDraft));
  const hasBranchQuotaDraftChanges = allies.some((ally) => {
    const draft = branchQuotaDrafts[allyDraftKey(ally.id)];
    return Boolean(draft && branchQuotaDraftChanged(ally, draft));
  });
  const branchQuotaSnapshot = JSON.stringify(branchQuotaAlly && branchQuotaDraft ? {
    allyId: branchQuotaAlly.id, enabled: branchQuotaAlly.branchQuotaEnabled, parentLimit: branchQuotaAlly.dailyQueryLimit,
    branches: branchQuotaAlly.branches.filter((branch) => branch.active).map((branch) => ({ id: branch.id, limit: branch.dailyQueryLimit })),
    draft: branchQuotaDraft,
  } : null);
  const latestBranchQuotaRef = useRef({ snapshot: branchQuotaSnapshot, pending: pendingBranchQuotaSave });
  latestBranchQuotaRef.current = { snapshot: branchQuotaSnapshot, pending: pendingBranchQuotaSave };
  useEffect(() => {
    if (branchQuotaAllyId === null) return;
    let cancelled = false;
    window.requestAnimationFrame(() => {
      if (cancelled) return;
      const heading = document.getElementById("branch-quota-editor-title");
      heading?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      heading?.focus({ preventScroll: true });
    });
    return () => { cancelled = true; };
  }, [branchQuotaAllyId]);
  const hasPendingChanges =
    createOpen ||
    hasUnsavedChanges ||
    assignmentChanges.length > 0 ||
    hasDailyQueryLimitDraftChanges ||
    hasBranchQuotaDraftChanges;
  const filteredAllies = useMemo(() => {
    const query = assignmentQuery.trim().toLocaleLowerCase("es-CO");
    if (!query) return allies;

    return allies.filter((ally) =>
      [ally.name, ally.code || "", ally.policyName].some((value) =>
        value.toLocaleLowerCase("es-CO").includes(query)
      )
    );
  }, [allies, assignmentQuery]);

  const applyProfile = useCallback(
    (
      profile: DataCreditoPolicyProfile | null,
      defaults: DataCreditoAresPolicyFinancialSettings
    ) => {
      setPendingBandRemoval(null);
      setBandRemovalConfirmOpen(false);
      setSelectedPolicyId(profile?.id || null);
      setVersion(profile?.version ?? null);
      setUpdatedAt(profile?.revisionCreatedAt ?? profile?.updatedAt ?? null);
      setBands((profile?.bands || []).map(toEditableBand));
      setFinancialSettings(
        toEditableFinancialSettings(
          profile?.financialSettings || defaults,
          defaults
        )
      );
      setPriorityRules(
        profile?.priorityRules?.telcoDelinquency.enabled
          ? toEditablePriorityRules(profile.priorityRules)
          : null
      );
      setPolicyEditing(false);
      setHasUnsavedChanges(false);
    },
    []
  );

  const applyCatalog = useCallback(
    (
      catalog: PolicyCatalogSnapshot,
      preferredPolicyId?: string | null,
      preservePolicyDraft = false,
      preserveAssignmentDrafts = false,
      confirmedAllyIds: number[] = [],
      confirmedBranchAllyIds: number[] = []
    ) => {
      setEnabled(catalog.provider.enabled);
      setConfigured(catalog.provider.configured);
      setProductionReady(catalog.provider.productionReady);
      setConnectionKnown(true);
      setProviderEnvironment(catalog.provider.environment);
      setProfiles(catalog.profiles);
      setAllies(catalog.allies);
      setDefaultPolicyId(catalog.defaultPolicyId);
      setFinancialDefaults(catalog.financialDefaults);
      const freshAssignmentDrafts = Object.fromEntries(
        catalog.allies.map((ally) => [allyDraftKey(ally.id), ally.policyId])
      );
      const freshDailyQueryLimitDrafts = Object.fromEntries(
        catalog.allies.map((ally) => [
          allyDraftKey(ally.id),
          dailyQueryLimitDraftValue(ally),
        ])
      );
      const availablePolicyIds = new Set(
        catalog.profiles.map((profile) => profile.id)
      );
      const confirmedAllyIdSet = new Set(confirmedAllyIds);
      setAssignmentDrafts((current) => {
        if (!preserveAssignmentDrafts) return freshAssignmentDrafts;

        const next = { ...freshAssignmentDrafts };
        for (const ally of catalog.allies) {
          if (confirmedAllyIdSet.has(ally.id)) continue;
          const key = allyDraftKey(ally.id);
          const pendingPolicyId = current[key];
          if (pendingPolicyId && availablePolicyIds.has(pendingPolicyId)) {
            next[key] = pendingPolicyId;
          }
        }
        return next;
      });
      setDailyQueryLimitDrafts((current) => {
        if (!preserveAssignmentDrafts) return freshDailyQueryLimitDrafts;

        const next = { ...freshDailyQueryLimitDrafts };
        for (const ally of catalog.allies) {
          if (confirmedAllyIdSet.has(ally.id)) continue;
          const key = allyDraftKey(ally.id);
          if (key in current) {
            next[key] = current[key];
          }
        }
        return next;
      });
      setBranchQuotaDrafts((current) => {
        const confirmed = new Set(confirmedBranchAllyIds);
        return Object.fromEntries(catalog.allies.map((ally) => {
          const key = allyDraftKey(ally.id), fresh = branchQuotaDraftValue(ally), previous = current[key];
          return [key, preserveAssignmentDrafts && !confirmed.has(ally.id) && previous?.dirty
            ? { ...previous, limits: Object.fromEntries(ally.branches.filter((branch) => branch.active)
                .map((branch) => [String(branch.id), previous.limits[String(branch.id)] ?? fresh.limits[String(branch.id)]])) }
            : fresh];
        }));
      });

      const nextProfile =
        catalog.profiles.find((profile) => profile.id === preferredPolicyId) ||
        catalog.profiles.find((profile) => profile.id === catalog.defaultPolicyId) ||
        catalog.profiles[0] ||
        null;

      if (!preservePolicyDraft || !nextProfile) {
        applyProfile(nextProfile, catalog.financialDefaults);
      }
    },
    [applyProfile]
  );

  const loadCatalog = useCallback(
    async (signal?: AbortSignal, preferredPolicyId?: string | null) => {
      setLoading(true);
      setError(null);
      setCorrelationId(null);
      setNotice(null);

      try {
        const catalog = await requestCatalog(signal);
        if (signal?.aborted) return;
        const recovery = catalogRecoveryRef.current;
        applyCatalog(
          catalog,
          recovery?.preferredPolicyId || preferredPolicyId,
          recovery?.preservePolicyDraft || false,
          recovery?.preserveAssignmentDrafts || false,
          [],
          recovery?.confirmedBranchAllyIds || []
        );
        if (recovery) {
          setCreateOpen(false);
          setPolicyDetailOpen(false);
          setNewPolicySource(null);
          setNewPolicyBands([]);
          setNewPolicyName("");
          setNewPolicyDescription("");
          catalogRecoveryRef.current = null;
          setCatalogRecovery(null);
          setNotice(`${recovery.message} El catálogo ya está actualizado.`);
        }
      } catch (requestError) {
        if (requestError instanceof DOMException && requestError.name === "AbortError") {
          return;
        }

        setConnectionKnown(false);
        setError(
          requestError instanceof PolicyRequestError
            ? requestError.message
            : "No se pudo cargar el catálogo de políticas de DataCrédito."
        );
        setCorrelationId(
          requestError instanceof PolicyRequestError ? requestError.correlationId : null
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [applyCatalog]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(controller.signal);
    return () => controller.abort();
  }, [loadCatalog]);

  useEffect(() => {
    if (!hasPendingChanges) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasPendingChanges]);

  const discardNewPolicyDraft = () => {
    setCreateOpen(false);
    setNewPolicySource(null);
    setNewPolicyBands([]);
    setNewPolicyName("");
    setNewPolicyDescription("");
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    setCreateStep(1);
  };

  const goToCreateStep = (step: 1 | 2 | 3 | 4) => {
    if (!createOpen || loading || mutationBusyRef.current || catalogRecoveryRef.current || step > createStep) return;
    setError(null);
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    setCreateStep(step);
  };

  const continueNewPolicy = () => {
    if (!createOpen || loading || mutationBusyRef.current || catalogRecoveryRef.current || createStep >= 4) return;
    if (!createStageValid) {
      setError(createStep === 1 ? "Escribe un nombre de al menos 3 caracteres."
        : createStep === 2 ? "Completa los umbrales de mora de ambas plataformas."
        : "Corrige las condiciones marcadas antes de revisar la política.");
      return;
    }
    setError(null);
    setCreateStep((current) => Math.min(4, current + 1) as 1 | 2 | 3 | 4);
  };

  const startPolicyEditing = (profile: DataCreditoPolicyProfile) => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || createOpen || !profile.active) return;
    if (profile.id !== selectedPolicyId) selectProfile(profile.id);
    setError(null);
    setNotice(null);
    setPolicyDetailOpen(false);
    setPolicyEditing(true);
  };

  const switchTab = (tab: PolicyConsoleTab) => {
    if (tab === activeTab || mutationBusyRef.current || catalogRecoveryRef.current || loading) return;
    if (createOpen) {
      setPendingCopyTab(tab);
      setCopyDiscardConfirmOpen(true);
      return;
    }
    applyTab(tab);
  };

  const selectProfile = (policyId: string) => {
    const profile = profiles.find((candidate) => candidate.id === policyId);
    if (!profile) return;
    setNotice(null);
    setError(null);
    discardNewPolicyDraft();
    applyProfile(profile, financialDefaults);
  };

  const requestProfileSelection = (policyId: string) => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    if (policyId === selectedPolicyId) return;
    if (hasUnsavedChanges || createOpen) {
      setPendingPolicyId(policyId);
      setSwitchConfirmOpen(true);
      return;
    }

    selectProfile(policyId);
  };

  const requestReload = () => {
    if (loading || mutationBusyRef.current) return;
    if (catalogRecoveryRef.current) {
      void loadCatalog();
      return;
    }
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    if (hasPendingChanges) {
      setReloadConfirmOpen(true);
      return;
    }

    void loadCatalog(undefined, selectedPolicyId);
  };

  const setEditableBands = (
    value: EditableBand[] | ((current: EditableBand[]) => EditableBand[])
  ) => {
    if (catalogRecoveryRef.current) return;
    if (!createOpen && !policyEditing) return;
    if (createOpen) {
      setNewPolicyBands(value);
    } else {
      setHasUnsavedChanges(true);
      setBands(value);
    }
  };

  const addBand = (platform: DataCreditoPolicyPlatform) => {
    const hasUpperBandGap = hasLegacyNumericCoverage(editableBands, platform);
    const draft = createDraftBand(platform, draftSuretyPercentage);
    const nextBand = hasUpperBandGap
      ? {
          ...draft,
          scoreMin: String(DATACREDITO_LEGACY_MAX_SCORE + 1),
          scoreMax: String(MAX_NUMERIC_SCORE),
          installmentCount: "",
          maxInstallmentAmount: "",
        }
      : draft;
    setNotice(hasUpperBandGap
      ? `Nueva banda ${DATACREDITO_LEGACY_MAX_SCORE + 1}–${MAX_NUMERIC_SCORE} agregada para ${platformLabel(platform)}. Completa su decisión y condiciones financieras.`
      : `Nueva banda agregada para ${platformLabel(platform)}.`);
    setEditableBands((current) => [...current, nextBand]);
    focusPolicyBandEditor(nextBand.id);
  };

  const addNoInformationBand = (platform: DataCreditoPolicyPlatform) => {
    if (
      editableBands.some(
        (band) => band.platform === platform && isNoInformationBand(band)
      )
    ) {
      return;
    }

    const nextBand = createNoInformationDraftBand(platform, draftSuretyPercentage);
    setNotice(
      `Regla Sin información agregada para ${platformLabel(platform)}. Completa la decisión y las condiciones financieras.`
    );
    setEditableBands((current) => {
      if (
        current.some(
          (band) => band.platform === platform && isNoInformationBand(band)
        )
      ) {
        return current;
      }

      return [...current, nextBand];
    });
    focusPolicyBandEditor(nextBand.id);
  };

  const updateBand = (
    bandId: string,
    field: keyof EditableBand,
    value: string
  ) => {
    setNotice(null);
    setEditableBands((current) =>
      current.map((band) =>
        band.id === bandId ? { ...band, [field]: value } : band
      )
    );
  };

  const applySuretyToAllBands = () => {
    if (mutationBusyRef.current || catalogRecoveryRef.current || loading || pendingBandRemoval ||
      (!createOpen && !policyEditing) || !validCurrentSurety || bandsHaveCurrentSurety) return;
    setEditableBands((current) => current.map((band) => ({
      ...band,
      suretyPercentage: draftSuretyPercentage,
    })));
    setNotice(`Fianza total de ${draftSuretyPercentage} % aplicada a todas las bandas del borrador.`);
  };

  const applySuretyButton = (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <Button
        variant="secondary"
        onClick={applySuretyToAllBands}
        disabled={!validCurrentSurety || bandsHaveCurrentSurety || !editableBands.length || loading || saving ||
          savingAssignments || creating || deleting || Boolean(pendingBandRemoval) || Boolean(catalogRecovery)}
      >
        Aplicar fianza total a todas las bandas
      </Button>
      <p className="text-sm text-[var(--fp-muted)]">
        {!validCurrentSurety
          ? "Ingresa una fianza total válida entre 0 % y 100 %."
          : bandsHaveCurrentSurety
            ? `Todas las bandas tienen una fianza de ${draftSuretyPercentage} %.`
            : `Aplica ${draftSuretyPercentage} % a las bandas Android, iPhone y Sin información de este borrador.`}
      </p>
    </div>
  );

  const updateFinancialSetting = (
    field: keyof EditableFinancialSettings,
    value: string
  ) => {
    if (!policyEditing || createOpen || catalogRecoveryRef.current) return;
    setNotice(null);
    setHasUnsavedChanges(true);
    setFinancialSettings((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const updateNewPolicyFinancialSetting = (
    field: keyof EditableFinancialSettings,
    value: string
  ) => {
    setNewPolicyFinancialSettings((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const preparePriorityRules = () => {
    if (!policyEditing || createOpen || catalogRecoveryRef.current) return;
    setNotice(null);
    setPriorityRules(toEditablePriorityRules(DEFAULT_PRIORITY_RULES));
    setHasUnsavedChanges(true);
  };

  const updatePriorityRuleThreshold = (
    rule: keyof EditablePriorityRules,
    platform: DataCreditoPolicyPlatform,
    rejectAboveCop: string
  ) => {
    if (!policyEditing || createOpen || catalogRecoveryRef.current) return;
    setNotice(null);
    setHasUnsavedChanges(true);
    setPriorityRules((current) => {
      const editable =
        current || toEditablePriorityRules(DEFAULT_PRIORITY_RULES);
      return {
        ...editable,
        [rule]: {
          ...editable[rule],
          rejectAboveCopByPlatform: {
            ...editable[rule].rejectAboveCopByPlatform,
            [platform]: rejectAboveCop,
          },
        },
      };
    });
  };

  const updateNewPolicyPriorityRuleThreshold = (
    rule: keyof EditablePriorityRules,
    platform: DataCreditoPolicyPlatform,
    rejectAboveCop: string
  ) => {
    setNewPolicyPriorityRules((current) => ({
      ...current,
      [rule]: {
        ...current[rule],
        rejectAboveCopByPlatform: {
          ...current[rule].rejectAboveCopByPlatform,
          [platform]: rejectAboveCop,
        },
      },
    }));
  };
  const removeBand = (bandId: string) => {
    if (!createOpen && !policyEditing) return;
    if (loading || mutationBusyRef.current || saving || savingAssignments || creating || deleting ||
      confirmOpen || assignmentConfirmOpen || deleteConfirmOpen || reloadConfirmOpen || switchConfirmOpen || copyDiscardConfirmOpen ||
      bandRemovalConfirmOpen || latestBandRemovalRef.current.pending) return;
    setNotice(null);
    setError(null);
    const options = { isNewBand: createOpen
      ? !newPolicySource?.bandIds.includes(bandId)
      : !selectedProfile?.bands.some((band) => band.id === bandId) };
    const plan = getPolicyBandRemovalPlan(editableBands, bandId, options);
    if (plan.kind === "BLOCKED") {
      setNotice(plan.message);
      return;
    }
    if (plan.kind === "DIRECT") {
      setEditableBands(applyPolicyBandRemoval(editableBands, bandId, undefined, options));
      setNotice("Banda nueva retirada del borrador.");
      return;
    }
    setPendingBandRemoval({ bandId, targetBandId: "", snapshot: bandRemovalSnapshot });
  };

  const confirmBandRemoval = () => {
    if (loading || mutationBusyRef.current || saving || savingAssignments || creating || deleting) return;
    if (!latestBandRemovalRef.current.pending) return;
    if (!pendingBandRemoval || latestBandRemovalRef.current.pending !== pendingBandRemoval ||
      latestBandRemovalRef.current.snapshot !== pendingBandRemoval.snapshot ||
      !bandRemovalReady || !bandRemovalSource || !bandRemovalTarget || !bandRemovalOption) {
      setError("Las bandas cambiaron. Revisa el rango y vuelve a preparar la eliminación.");
      setPendingBandRemoval(null);
      setBandRemovalConfirmOpen(false);
      return;
    }
    try {
      const next = applyPolicyBandRemoval(editableBands, pendingBandRemoval.bandId, pendingBandRemoval.targetBandId);
      latestBandRemovalRef.current = { snapshot: bandRemovalSnapshot, pending: null };
      setEditableBands(next);
      setNotice(`Banda retirada del borrador. El rango ${bandRemovalOption.scoreMin}–${bandRemovalOption.scoreMax} usará las condiciones elegidas al ${createOpen ? "crear la nueva política" : "publicar la nueva revisión"}.`);
      setPendingBandRemoval(null);
      setBandRemovalConfirmOpen(false);
      focusPolicyBandEditor(bandRemovalTarget.id);
    } catch (removalError) {
      setError(removalError instanceof Error ? removalError.message : "Revisa las bandas antes de eliminarlas.");
      setBandRemovalConfirmOpen(false);
    }
  };

  const cancelBandRemoval = () => {
    const sourceBandId = pendingBandRemoval?.bandId;
    setPendingBandRemoval(null);
    setBandRemovalConfirmOpen(false);
    if (sourceBandId) focusPolicyBandEditor(sourceBandId);
  };

  const openSaveConfirmation = () => {
    if (createOpen || !policyEditing) return;
    if (latestBandRemovalRef.current.pending) {
      setNotice("Confirma o cancela la eliminación de la banda antes de publicar.");
      return;
    }
    setNotice(null);
    setError(null);

    if (
      !validation.valid ||
      !financialValidation.valid ||
      !priorityRulesValidation.valid ||
      !selectedProfile
    ) {
      return;
    }
    if (!hasUnsavedChanges) {
      setNotice("No hay cambios pendientes por publicar.");
      return;
    }
    setConfirmOpen(true);
  };

  const savePolicy = async () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || createOpen || !policyEditing) return;
    if (
      !validation.valid ||
      !financialValidation.valid ||
      !financialValidation.canonical ||
      !priorityRulesValidation.valid ||
      !priorityRulesValidation.canonical ||
      !selectedProfile ||
      version === null ||
      saving
    ) {
      return;
    }

    mutationBusyRef.current = true;
    setSaving(true);
    setError(null);
    setCorrelationId(null);

    try {
      const response = await fetch("/api/creditos/datacredito/politicas", {
        method: "PATCH",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "SAVE_REVISION",
          policyId: selectedProfile.id,
          expectedVersion: version,
          bands: validation.canonicalBands,
          financialSettings: financialValidation.canonical,
          priorityRules: priorityRulesValidation.canonical,
        }),
      });
      const payload = await readJson(response);

      if (!response.ok || payload.ok === false) {
        const code = String(payload.code || "").trim().toUpperCase();
        if (code === "POLICY_VERSION_CONFLICT") {
          const currentVersion = readFiniteNumber(payload.currentVersion);
          throw new PolicyRequestError(
            currentVersion === null
              ? "Otra persona publicó una revisión. Recarga antes de volver a guardar."
              : `Otra persona ya publicó la versión ${currentVersion}. Recarga antes de volver a guardar.`,
            getCorrelationId(payload, response)
          );
        }

        throw new PolicyRequestError(
          readString(payload.error) || "No se pudo publicar la nueva versión.",
          getCorrelationId(payload, response)
        );
      }

      if (recordCommittedMutation(payload, response, {
        preferredPolicyId: selectedProfile.id, preservePolicyDraft: false, preserveAssignmentDrafts: true,
        message: `La revisión de “${selectedProfile.name}” quedó publicada.`,
      })) return;
      const catalog = parseCatalog(payload, response);
      const updatedProfile = catalog.profiles.find(
        (profile) => profile.id === selectedProfile.id
      );
      applyCatalog(catalog, selectedProfile.id, false, true);
      setConfirmOpen(false);
      setNotice(
        `Nueva revisión publicada${
          updatedProfile ? `: versión ${updatedProfile.version}` : ""
        }. Solo se aplicará a consultas futuras.`
      );
    } catch (requestError) {
      setConfirmOpen(false);
      setError(
        requestError instanceof PolicyRequestError
          ? requestError.message
          : "No se pudo publicar la política de DataCrédito."
      );
      setCorrelationId(
        requestError instanceof PolicyRequestError
          ? requestError.correlationId
          : null
      );
    } finally {
      mutationBusyRef.current = false;
      setSaving(false);
    }
  };

  const openCreatePolicy = () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || createOpen) return;
    if (latestBandRemovalRef.current.pending) return;
    if (!selectedProfile) return;
    if (hasUnsavedChanges) {
      setNotice(
        "Publica los cambios o recarga para descartarlos antes de duplicar la última versión publicada."
      );
      return;
    }
    setNewPolicyName(`Copia de ${selectedProfile.name}`.slice(0, 80));
    setNewPolicyDescription("");
    setNewPolicySource({
      id: selectedProfile.id, name: selectedProfile.name, version: selectedProfile.version,
      bandIds: selectedProfile.bands.map((band) => band.id),
    });
    setNewPolicyBands(selectedProfile.bands.map(toEditableBand));
    setCreateStep(1);
    setNewPolicyExpandedPlatform("ANDROID");
    setNewPolicyFinancialOpen(false);
    setPolicyEditing(false);
    setPolicyDetailOpen(false);
    setCreatedPolicyForAssignment(null);
    setNewPolicyFinancialSettings(
      toEditableFinancialSettings(
        selectedProfile.financialSettings || financialDefaults,
        financialDefaults
      )
    );
    setNewPolicyPriorityRules(
      toEditablePriorityRules(
        selectedProfile.priorityRules || DEFAULT_PRIORITY_RULES
      )
    );
    setCreateOpen(true);
    setError(null);
    setNotice(null);
  };

  const createPolicy = async () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
    if (!newPolicySource || !createOpen || createStep !== 4 || creating || pendingBandRemoval) return;
    if (hasUnsavedChanges) {
      setError(
        "Publica o descarta el borrador antes de duplicar la última versión publicada."
      );
      return;
    }

    const name = newPolicyName.trim();
    const description = newPolicyDescription.trim();
    if (name.length < 3) {
      setCreateStep(1);
      setError("Escribe un nombre de al menos 3 caracteres para la política.");
      return;
    }
    if (
      !newPolicyBandValidation.valid ||
      !newPolicyFinancialValidation.valid ||
      !newPolicyFinancialValidation.canonical ||
      !newPolicyPriorityRulesValidation.valid ||
      !newPolicyPriorityRulesValidation.canonical
    ) {
      setCreateStep(!newPolicyPriorityRulesValidation.valid ? 2 : 3);
      if (!newPolicyFinancialValidation.valid) setNewPolicyFinancialOpen(true);
      setError(
        (!newPolicyBandValidation.valid ? "Completa las bandas de Android e iPhone sin huecos ni solapamientos." : null) ||
          newPolicyFinancialValidation.issues[0] ||
          newPolicyPriorityRulesValidation.issues[0] ||
          "Revisa los parámetros de la nueva política."
      );
      return;
    }

    mutationBusyRef.current = true;
    setCreating(true);
    setError(null);
    setCorrelationId(null);

    try {
      const response = await fetch("/api/creditos/datacredito/politicas", {
        method: "POST",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name,
          description: description || undefined,
          bands: newPolicyBandValidation.canonicalBands,
          financialSettings: newPolicyFinancialValidation.canonical,
          priorityRules: newPolicyPriorityRulesValidation.canonical,
        }),
      });
      const payload = await readJson(response);

      if (!response.ok || payload.ok === false) {
        const code = readString(payload.code);
        const responseMessage = readString(payload.error) || "";
        if (code === "POLICY_NAME_CONFLICT" || /nombre/i.test(responseMessage)) setCreateStep(1);
        else if (code === "POLICY_VALIDATION_ERROR") {
          const priorityIssue = /telcos|mora|prioritari/i.test(responseMessage);
          setCreateStep(priorityIssue ? 2 : 3);
          if (!priorityIssue) setNewPolicyFinancialOpen(true);
        }
        throw new PolicyRequestError(
          readString(payload.error) || "No se pudo crear la política.",
          getCorrelationId(payload, response)
        );
      }

      if (recordCommittedMutation(payload, response, {
        preferredPolicyId: readString(payload.createdPolicyId), preservePolicyDraft: false, preserveAssignmentDrafts: true,
        message: `La política “${name}” quedó creada.`,
      })) {
        const committedId = readString(payload.createdPolicyId);
        if (committedId) setCreatedPolicyForAssignment({ id: committedId, name });
        return;
      }
      const catalog = parseCatalog(payload, response);
      const createdPolicyId =
        readString(payload.createdPolicyId) ||
        catalog.profiles.find(
          (profile) =>
            profile.name.toLocaleLowerCase("es-CO") ===
            name.toLocaleLowerCase("es-CO")
        )?.id ||
        null;

      if (!createdPolicyId || !catalog.profiles.some((profile) => profile.id === createdPolicyId)) {
        throw new PolicyRequestError("La creación respondió sin identificar la nueva política. Recarga el catálogo antes de reintentar.", getCorrelationId(payload, response));
      }
      applyCatalog(catalog, createdPolicyId, false, true);
      discardNewPolicyDraft();
      setCreatedPolicyForAssignment({ id: createdPolicyId, name });
      setNewPolicyFinancialSettings(
        toEditableFinancialSettings(financialDefaults)
      );
      setNewPolicyPriorityRules(
        toEditablePriorityRules(DEFAULT_PRIORITY_RULES)
      );
      setNotice(
        `Política “${name}” creada como versión 1 a partir de “${newPolicySource.name}” v${newPolicySource.version}. Ya puedes editarla y publicar sus siguientes versiones. Aún no cambia ningún aliado.`
      );
    } catch (requestError) {
      setError(
        requestError instanceof PolicyRequestError
          ? requestError.message
          : "No se pudo crear la política de DataCrédito."
      );
      setCorrelationId(
        requestError instanceof PolicyRequestError
          ? requestError.correlationId
          : null
      );
    } finally {
      mutationBusyRef.current = false;
      setCreating(false);
    }
  };

  const retirePolicy = async () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
    if (
      !selectedProfile ||
      selectedProfile.id === defaultPolicyId ||
      selectedProfile.assignedAlliesCount > 0 ||
      !selectedProfile.active ||
      deleting
    ) {
      return;
    }
    mutationBusyRef.current = true;
    setDeleting(true);
    setError(null);
    setCorrelationId(null);
    try {
      const response = await fetch("/api/creditos/datacredito/politicas", {
        method: "DELETE",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          policyId: selectedProfile.id,
          expectedVersion: selectedProfile.version,
        }),
      });
      const payload = await readJson(response);
      if (!response.ok || payload.ok === false) {
        const assignedAlliesCount = readFiniteNumber(
          payload.assignedAlliesCount
        );
        throw new PolicyRequestError(
          assignedAlliesCount && assignedAlliesCount > 0
            ? `Reasigna primero ${assignedAlliesCount} aliado(s) antes de retirar esta politica.`
            : readString(payload.error) || "No se pudo retirar la politica.",
          getCorrelationId(payload, response)
        );
      }
      if (recordCommittedMutation(payload, response, {
        preferredPolicyId: defaultPolicyId, preservePolicyDraft: false, preserveAssignmentDrafts: true,
        message: `La política “${selectedProfile.name}” quedó retirada.`,
      })) return;
      const catalog = parseCatalog(payload, response);
      applyCatalog(catalog, catalog.defaultPolicyId, false, true);
      setDeleteConfirmOpen(false);
      setPolicyDetailOpen(false);
      setNotice(
        `Politica "${selectedProfile.name}" retirada. Sus revisiones, evaluaciones y auditoria historica se conservaron.`
      );
    } catch (requestError) {
      setDeleteConfirmOpen(false);
      setError(
        requestError instanceof PolicyRequestError
          ? requestError.message
          : "No se pudo retirar la politica de DataCredito."
      );
      setCorrelationId(
        requestError instanceof PolicyRequestError
          ? requestError.correlationId
          : null
      );
    } finally {
      mutationBusyRef.current = false;
      setDeleting(false);
    }
  };

  const updateDailyQueryLimitDraft = (allyId: number, value: string) => {
    if (loading) return;
    setNotice(null);
    setError(null);
    setDailyQueryLimitDrafts((current) => ({
      ...current,
      [allyDraftKey(allyId)]: value,
    }));
  };

  const openAssignmentConfirmation = () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || pendingBranchQuotaSave) return;
    if (latestBandRemovalRef.current.pending) return;
    setNotice(null);
    setError(null);
    if (!dailyQueryLimitsValid) {
      setError(
        `Corrige los cupos diarios: deben ser enteros entre 0 y ${MAX_ALLY_DAILY_QUERY_LIMIT.toLocaleString(
          "es-CO"
        )}, o quedar vacíos para no limitar.`
      );
      return;
    }
    if (!assignmentChanges.length) {
      setNotice("No hay cambios de política o cupo pendientes por guardar.");
      return;
    }
    setAssignmentConfirmOpen(true);
  };

  const saveAssignments = async () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
    if (
      !assignmentChanges.length ||
      savingAssignments ||
      !dailyQueryLimitsValid
    ) {
      return;
    }

    mutationBusyRef.current = true;
    setSavingAssignments(true);
    setError(null);
    setCorrelationId(null);
    let completed = 0;
    const completedAllyIds: number[] = [];
    let latestCatalog: PolicyCatalogSnapshot | null = null;

    try {
      for (const change of assignmentChanges) {
        if (change.policyChanged) {
          const response = await fetch("/api/creditos/datacredito/politicas", {
            method: "PATCH",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              action: "ASSIGN_ALLY",
              allyId: change.ally.id,
              policyId: change.policyId,
              expectedPolicyId: change.ally.policyId,
            }),
          });
          const payload = await readJson(response);

          if (!response.ok || payload.ok === false) {
            const code = String(payload.code || "").trim().toUpperCase();
            if (code === "POLICY_ASSIGNMENT_CONFLICT") {
              throw new PolicyRequestError(
                `La asignación de ${change.ally.name} cambió en otra sesión. Recarga y revisa antes de intentarlo de nuevo.`,
                getCorrelationId(payload, response)
              );
            }

            throw new PolicyRequestError(
              readString(payload.error) ||
                `No se pudo reasignar a ${change.ally.name}.`,
              getCorrelationId(payload, response)
            );
          }

          if (payload.operationCommitted === true && payload.catalogReloadRequired === true) {
            if (latestCatalog) applyCatalog(latestCatalog, selectedPolicyId, hasUnsavedChanges, true, completedAllyIds);
            setAllies((current) => current.map((ally) => ally.id === change.ally.id
              ? { ...ally, policyId: change.policyId,
                  policyName: profiles.find((profile) => profile.id === change.policyId)?.name || ally.policyName }
              : ally));
            recordCommittedMutation(payload, response, {
              preferredPolicyId: selectedPolicyId, preservePolicyDraft: hasUnsavedChanges, preserveAssignmentDrafts: true,
              message: `La política de ${change.ally.name} quedó asignada. Los cambios restantes se conservan pendientes.`,
            });
            return;
          }
          latestCatalog = parseCatalog(payload, response);
        }

        if (change.dailyQueryLimitChanged) {
          const response = await fetch("/api/creditos/datacredito/politicas", {
            method: "PATCH",
            cache: "no-store",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              action: "SET_ALLY_DAILY_QUOTA",
              allyId: change.ally.id,
              dailyQueryLimit: change.dailyQueryLimit,
              expectedDailyQueryLimit: change.ally.dailyQueryLimit,
            }),
          });
          const payload = await readJson(response);

          if (!response.ok || payload.ok === false) {
            const code = String(payload.code || "").trim().toUpperCase();
            if (code === "ALLY_DAILY_QUERY_LIMIT_CONFLICT") {
              throw new PolicyRequestError(
                `El cupo diario de ${change.ally.name} cambió en otra sesión. Recarga y revisa antes de intentarlo de nuevo.`,
                getCorrelationId(payload, response)
              );
            }

            throw new PolicyRequestError(
              readString(payload.error) ||
                `No se pudo actualizar el cupo diario de ${change.ally.name}.`,
              getCorrelationId(payload, response)
            );
          }

          if (payload.operationCommitted === true && payload.catalogReloadRequired === true) {
            if (latestCatalog) applyCatalog(latestCatalog, selectedPolicyId, hasUnsavedChanges, true, completedAllyIds);
            setAllies((current) => current.map((ally) => ally.id === change.ally.id
              ? { ...ally, dailyQueryLimit: change.dailyQueryLimit,
                  dailyQueriesRemaining: change.dailyQueryLimit === null ? null : Math.max(0, change.dailyQueryLimit - ally.dailyQueriesUsed) }
              : ally));
            recordCommittedMutation(payload, response, {
              preferredPolicyId: selectedPolicyId, preservePolicyDraft: hasUnsavedChanges, preserveAssignmentDrafts: true,
              message: `El cupo diario de ${change.ally.name} quedó guardado. Los cambios restantes se conservan pendientes.`,
            });
            return;
          }
          latestCatalog = parseCatalog(payload, response);
        }

        completed += 1;
        completedAllyIds.push(change.ally.id);
      }

      if (latestCatalog) {
        applyCatalog(
          latestCatalog,
          selectedPolicyId,
          hasUnsavedChanges,
          true,
          completedAllyIds
        );
      }
      setAssignmentConfirmOpen(false);
      const savedParts = [
        policyAssignmentChangeCount
          ? `${policyAssignmentChangeCount} ${
              policyAssignmentChangeCount === 1
                ? "política reasignada"
                : "políticas reasignadas"
            }`
          : null,
        dailyQueryLimitChangeCount
          ? `${dailyQueryLimitChangeCount} ${
              dailyQueryLimitChangeCount === 1
                ? "cupo diario actualizado"
                : "cupos diarios actualizados"
            }`
          : null,
      ].filter(Boolean);
      setNotice(
        `${savedParts.join(" y ")}. Los cambios se aplicarán únicamente a consultas futuras.`
      );
    } catch (requestError) {
      setAssignmentConfirmOpen(false);
      if (latestCatalog) {
        applyCatalog(
          latestCatalog,
          selectedPolicyId,
          hasUnsavedChanges,
          true,
          completedAllyIds
        );
      }
      setError(
        `${completed ? `${completed} aliado(s) sí se actualizaron. ` : ""}${
          requestError instanceof PolicyRequestError
            ? requestError.message
            : "No se pudieron guardar las políticas y los cupos diarios."
        }`
      );
      setCorrelationId(
        requestError instanceof PolicyRequestError
          ? requestError.correlationId
          : null
      );
    } finally {
      mutationBusyRef.current = false;
      setSavingAssignments(false);
    }
  };

  const openBranchQuotaEditor = (allyId: number) => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || pendingBranchQuotaSave) return;
    const ally = allies.find((item) => item.id === allyId);
    if (!ally) return;
    setBranchQuotaDrafts((current) => ({ ...current,
      [allyDraftKey(ally.id)]: current[allyDraftKey(ally.id)] || branchQuotaDraftValue(ally) }));
    setBranchQuotaAllyId(ally.id);
    setBranchQuotaError(null);
    setBranchQuotaNotice(null);
    setNotice(null);
    setError(null);
    setCorrelationId(null);
  };

  const updateBranchQuotaDraft = (update: (current: BranchQuotaDraft) => BranchQuotaDraft) => {
    if (!branchQuotaAlly || loading || mutationBusyRef.current || catalogRecoveryRef.current || pendingBranchQuotaSave) return;
    const key = allyDraftKey(branchQuotaAlly.id);
    setBranchQuotaDrafts((current) => ({ ...current,
      [key]: { ...update(current[key] || branchQuotaDraftValue(branchQuotaAlly)), dirty: true } }));
    setBranchQuotaError(null);
    setBranchQuotaNotice(null);
  };

  const openBranchQuotaConfirmation = () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || !branchQuotaAlly || !branchQuotaDraft ||
      !branchQuotaValidation || !branchQuotaHasChanges || pendingBranchQuotaSave) return;
    if (!branchQuotaValidation.valid) {
      setBranchQuotaError(branchQuotaValidation.issues[0]);
      return;
    }
    const description = branchQuotaDraft.enabled
      ? `Se distribuirá el cupo diario de ${branchQuotaAlly.name} (${branchQuotaAlly.dailyQueryLimit} consultas): ${branchQuotaValidation.limits.map(({ branch, value }) => `${branch.name}: ${value}`).join("; ")}. Quedarán ${branchQuotaValidation.unallocated} consultas sin asignar. Cada sede y el aliado conservarán su uso de hoy.`
      : `Las sedes de ${branchQuotaAlly.name} volverán a compartir el cupo diario del aliado (${branchQuotaAlly.dailyQueryLimit === null ? "sin límite" : branchQuotaAlly.dailyQueryLimit + " consultas"}). El uso de hoy se conserva.`;
    setPendingBranchQuotaSave({
      allyId: branchQuotaAlly.id, allyName: branchQuotaAlly.name, snapshot: branchQuotaSnapshot, description,
      body: {
        action: "SET_BRANCH_DAILY_QUOTAS", allyId: branchQuotaAlly.id, enabled: branchQuotaDraft.enabled,
        expectedEnabled: branchQuotaAlly.branchQuotaEnabled, expectedDailyQueryLimit: branchQuotaAlly.dailyQueryLimit,
        branches: branchQuotaValidation.limits.map(({ branch, value }) => ({
          branchId: branch.id, dailyLimit: value, expectedDailyLimit: branch.dailyQueryLimit,
        })),
        ...(branchQuotaDraft.reason.trim() ? { reason: branchQuotaDraft.reason.trim() } : {}),
      },
    });
  };

  const saveBranchQuotas = async () => {
    if (loading || mutationBusyRef.current || catalogRecoveryRef.current || !pendingBranchQuotaSave) return;
    if (latestBranchQuotaRef.current.pending !== pendingBranchQuotaSave ||
      latestBranchQuotaRef.current.snapshot !== pendingBranchQuotaSave.snapshot) {
      setPendingBranchQuotaSave(null);
      setBranchQuotaError("Los datos de las sedes cambiaron. Revisa la distribución y confirma de nuevo.");
      return;
    }
    mutationBusyRef.current = true;
    setSavingBranchQuotas(true);
    setBranchQuotaError(null);
    setBranchQuotaNotice(null);
    setError(null);
    setNotice(null);
    setCorrelationId(null);
    try {
      const response = await fetch("/api/creditos/datacredito/politicas", {
        method: "PATCH", cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(pendingBranchQuotaSave.body),
      });
      const payload = await readJson(response);
      if (!response.ok || payload.ok === false) {
        const conflict = readString(payload.code) === "BRANCH_DAILY_QUOTA_CONFLICT";
        throw new PolicyRequestError(conflict
          ? "El cupo del aliado o de sus sedes cambió en otra sesión. Actualiza el listado y revisa la distribución antes de guardarla de nuevo."
          : readString(payload.error) || "No se pudo guardar la distribución por sedes.", getCorrelationId(payload, response));
      }
      const message = pendingBranchQuotaSave.body.enabled
        ? `La distribución por sedes de ${pendingBranchQuotaSave.allyName} quedó guardada.`
        : `${pendingBranchQuotaSave.allyName} volvió al cupo compartido entre sus sedes.`;
      if (recordCommittedMutation(payload, response, {
        preferredPolicyId: selectedPolicyId, preservePolicyDraft: hasUnsavedChanges, preserveAssignmentDrafts: true,
        confirmedBranchAllyIds: [pendingBranchQuotaSave.allyId], message,
      })) return;
      const catalog = parseCatalog(payload, response);
      applyCatalog(catalog, selectedPolicyId, hasUnsavedChanges, true, [], [pendingBranchQuotaSave.allyId]);
      setPendingBranchQuotaSave(null);
      setBranchQuotaNotice(message);
    } catch (requestError) {
      setPendingBranchQuotaSave(null);
      setBranchQuotaError(requestError instanceof PolicyRequestError ? requestError.message : "No se pudo guardar la distribución por sedes.");
      setCorrelationId(requestError instanceof PolicyRequestError ? requestError.correlationId : null);
    } finally {
      mutationBusyRef.current = false;
      setSavingBranchQuotas(false);
    }
  };

  const androidBands = bands.filter((band) => band.platform === "ANDROID");
  const iphoneBands = bands.filter((band) => band.platform === "IPHONE");
  const selectedProfileVersion = selectedProfile?.version ?? version;
  const bandRemovalPanel = pendingBandRemoval && bandRemovalSource ? (
                <div id="policy-band-removal" className="mb-5 rounded-[var(--fp-radius-md)] border border-[var(--fp-amber)] bg-[var(--fp-amber-soft)] p-4" role="region" aria-labelledby="policy-band-removal-title">
                  <h4 id="policy-band-removal-title" className="font-bold">Quitar banda de {platformLabel(bandRemovalSource.platform)}</h4>
                  <p className="mt-2 text-sm">Elige qué banda cubrirá los puntajes {bandRemovalSource.scoreMin}–{bandRemovalSource.scoreMax}.</p>
                  <label className="mt-4 grid gap-2 text-sm font-bold" htmlFor="policy-band-removal-target">
                    Condiciones que recibirán esos puntajes
                    <Select id="policy-band-removal-target" value={pendingBandRemoval.targetBandId}
                      disabled={loading || saving || savingAssignments || creating || deleting || bandRemovalConfirmOpen}
                      onChange={(event) => {
                        setBandRemovalConfirmOpen(false);
                        setPendingBandRemoval((current) => current ? { ...current, targetBandId: event.target.value } : null);
                      }}>
                      <option value="">Seleccionar banda vecina</option>
                      {bandRemovalPlan?.kind === "MERGE" ? bandRemovalPlan.options.map((option) => {
                        const target = editableBands.find((band) => band.id === option.targetBandId)!;
                        return <option key={target.id} value={target.id}>{target.scoreMin}–{target.scoreMax} · {target.decision} · Inicial {target.initialPaymentPercentage} % · Máximo {formatCop(readFiniteNumber(target.maxFinancedAmount))}</option>;
                      }) : null}
                    </Select>
                  </label>
                  {bandRemovalTarget && bandRemovalOption ? (
                    <p id="policy-band-removal-preview" className="mt-3 text-sm leading-6" aria-live="polite">
                      Los puntajes {bandRemovalSource.scoreMin}–{bandRemovalSource.scoreMax} pasarán a {bandRemovalTarget.decision}, con inicial {bandRemovalTarget.initialPaymentPercentage} %, cupo máximo {formatCop(readFiniteNumber(bandRemovalTarget.maxFinancedAmount))}, plazo máximo {bandRemovalTarget.installmentCount} cuotas{bandRemovalTarget.platform === "IPHONE" ? ` y tope por cuota de ${formatCop(readFiniteNumber(bandRemovalTarget.maxInstallmentAmount))}` : ""}. El rango resultante será {bandRemovalOption.scoreMin}–{bandRemovalOption.scoreMax}.
                    </p>
                  ) : null}
                  {pendingBandRemoval.snapshot !== bandRemovalSnapshot ? <p role="alert" className="mt-3 text-sm font-bold text-[var(--fp-danger)]">Las bandas cambiaron. Cancela y vuelve a preparar la eliminación.</p> : null}
                  {bandRemovalTarget && editableBandValidation.rowErrors[bandRemovalTarget.id]?.length ? <p role="alert" className="mt-3 text-sm font-bold text-[var(--fp-danger)]">Completa las condiciones de la banda vecina antes de continuar.</p> : null}
                  <p className="mt-3 text-sm">{createOpen ? "Después de confirmar, crea la nueva política para guardar estas bandas en la copia." : "Después de confirmar, publica una nueva revisión para aplicar el cambio a las consultas futuras."}</p>
                  <div className="mt-4 flex flex-wrap gap-3">
                    <Button variant="secondary" disabled={bandRemovalConfirmOpen} onClick={cancelBandRemoval}>Cancelar eliminación</Button>
                    <Button disabled={!bandRemovalReady || loading || saving || savingAssignments || creating || deleting || bandRemovalConfirmOpen}
                      onClick={() => { if (bandRemovalReady) setBandRemovalConfirmOpen(true); }}>Revisar eliminación</Button>
                  </div>
                </div>
              ) : null;


  const catalogFeedback = (
    <>
      {notice ? <div className={styles.notice} role="status" aria-live="polite">{notice}</div> : null}
      {error ? <div className={styles.error} role="alert">
        <strong>{error}</strong>
        {correlationId ? <span className="mt-1 block break-all text-xs">
          Código de seguimiento: <code>{correlationId}</code>
        </span> : null}
        {!profiles.length ? <div className="mt-3"><Button variant="secondary" onClick={requestReload}>Intentar de nuevo</Button></div> : null}
      </div> : null}
    </>
  );
  const catalogRecoveryPanel = catalogRecovery ? <Card className="p-4" role="status" aria-live="polite">
    <strong>{catalogRecovery.message}</strong>
    <p className="mt-2 text-sm text-[var(--fp-muted)]">Actualiza el listado para continuar. El guardado ya fue confirmado.</p>
    {correlationId ? <p className="mt-2 text-xs text-[var(--fp-muted)]">Código de seguimiento: <code>{correlationId}</code></p> : null}
    <Button className="mt-4" onClick={requestReload} disabled={loading}>Actualizar listado</Button>
  </Card> : null;
  const assignmentSaveActions = (
    <>
      {branchQuotaAlly ? catalogFeedback : null}
      <div className={allyStyles.saveActions}>
        <p id="datacredito-assignment-save-help" className={allyStyles.hint}>
          {!dailyQueryLimitsValid ? "Hay cupos por corregir."
            : assignmentChanges.length ? "Los cambios se aplicarán a las consultas futuras."
              : "Política y cupo al día."}
        </p>
        <Button onClick={openAssignmentConfirmation}
          disabled={loading || savingAssignments || savingBranchQuotas || !assignmentChanges.length || !dailyQueryLimitsValid}
          aria-describedby="datacredito-assignment-save-help">
          <Save size={16} aria-hidden="true" />
          {savingAssignments ? "Guardando..." : assignmentChanges.length > 1
            ? `Guardar ${assignmentChanges.length} aliados` : "Guardar política y cupo"}
        </Button>
      </div>
    </>
  );
  const branchQuotaConfirmation = (
    <ConfirmDialog
        open={Boolean(pendingBranchQuotaSave)}
        title="Guardar cupos por sede"
        description={pendingBranchQuotaSave?.description || "Revisa la distribución del cupo diario del aliado."}
        confirmLabel="Confirmar distribución"
        busy={savingBranchQuotas}
        onCancel={() => { if (!savingBranchQuotas && !mutationBusyRef.current) setPendingBranchQuotaSave(null); }}
        onConfirm={() => void saveBranchQuotas()}
      />
  );
  const assignmentConfirmation = (
    <ConfirmDialog
        open={assignmentConfirmOpen}
        title="Guardar políticas y cupos diarios"
        description={`Se guardarán ${policyAssignmentChangeCount} cambio(s) de política y ${dailyQueryLimitChangeCount} cambio(s) de cupo en ${assignmentChanges.length} ${
          assignmentChanges.length === 1 ? "aliado" : "aliados"
        }. ${assignmentChanges.filter((change) => change.policyChanged).map((change) => `${change.ally.name}: ${change.ally.policyName} → ${profiles.find((profile) => profile.id === change.policyId)?.name || "política seleccionada"}`).join(". ")}${policyAssignmentChangeCount ? ". " : ""}El campo vacío significa sin límite y 0 bloquea nuevas consultas. Las consultas y ofertas ya emitidas conservarán sus condiciones.`}
        confirmLabel="Guardar cambios"
        busy={savingAssignments}
        onCancel={() => { if (!mutationBusyRef.current) setAssignmentConfirmOpen(false); }}
        onConfirm={() => void saveAssignments()}
      />
  );

  const connectionAvailable = connectionKnown && enabled && configured;
  const connectionLabel = !connectionKnown
    ? loading ? "Verificando conexión" : "Estado de conexión no disponible"
    : !enabled ? "Conexión deshabilitada"
      : !configured ? "Conexión sin configurar"
        : productionReady ? "Conexión disponible"
          : providerEnvironment?.toUpperCase() === "SANDBOX" ? "Conexión de pruebas" : "Conexión pendiente para producción";
  const catalogInAllyPanel = activeTab === "ASSIGNMENTS" && branchQuotaAlly !== null;
  const catalogInPolicyPanel = activeTab === "POLICIES" && policyDetailOpen && Boolean(selectedProfile);
  const policyActionDisabled = loading || saving || savingAssignments || creating || deleting || Boolean(catalogRecovery);

  return (
    <section
      className={styles.console}
      aria-labelledby="datacredito-policy-title"
      aria-busy={loading || savingBranchQuotas}
    >
      <header className={styles.pageHeader}>
        <h1 id="datacredito-policy-title" className={styles.pageTitle}>Parámetros de crédito</h1>
        <div className={styles.headerActions}>
          <details className={styles.connection}>
            <summary>
              <span className={styles.connectionDot} data-available={connectionAvailable && productionReady} aria-hidden="true" />
              {connectionLabel}
              <ChevronDown size={15} aria-hidden="true" />
            </summary>
            <div className={styles.connectionBody}>
              <p><Link2 size={16} aria-hidden="true" /> Integración: {connectionKnown ? enabled ? "Activa" : "Deshabilitada" : "Por verificar"}</p>
              <p><Server size={16} aria-hidden="true" /> Proveedor: {connectionKnown ? configured ? providerEnvironment?.toUpperCase() === "PRODUCTION" ? "Producción" : providerEnvironment?.toUpperCase() === "SANDBOX" ? "Pruebas" : providerEnvironment || "Configurado" : "Sin configurar" : "Por verificar"}</p>
              {connectionKnown && !productionReady ? <p>Revisa la configuración antes de iniciar consultas de producción.</p> : null}
            </div>
          </details>
          <Button variant="secondary" className={styles.iconButton} onClick={requestReload}
            disabled={loading || saving || savingAssignments || creating || deleting} aria-label="Actualizar políticas" title="Actualizar">
            <RotateCw size={18} aria-hidden="true" />
          </Button>
        </div>
      </header>
      {!catalogInAllyPanel && !catalogInPolicyPanel ? catalogRecoveryPanel : null}

      <fieldset disabled={Boolean(catalogRecovery)} className="m-0 min-w-0 border-0 p-0" aria-label="Configuración de políticas">
      <Tabs className={styles.tabs} aria-label="Vistas de parámetros de crédito" onKeyDown={event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const current = tabs.indexOf(event.target as HTMLButtonElement);
        if (current < 0) return;
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
        event.preventDefault(); tabs[next]?.click(); tabs[next]?.focus();
      }}>
        <button
          id="datacredito-policies-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "POLICIES"}
          tabIndex={activeTab === "POLICIES" ? 0 : -1}
          aria-controls="datacredito-policies-panel"
          onClick={() => switchTab("POLICIES")}
        >
          Políticas
        </button>
        <button
          id="datacredito-assignments-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "ASSIGNMENTS"}
          tabIndex={activeTab === "ASSIGNMENTS" ? 0 : -1}
          aria-controls="datacredito-assignments-panel"
          onClick={() => switchTab("ASSIGNMENTS")}
        >
          Aliados
          {assignmentChanges.length ? (
            <Badge tone="warning" className="ml-2">
              {assignmentChanges.length}
            </Badge>
          ) : null}
        </button>
        <button
          id="datacredito-document-limits-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "DOCUMENT_LIMITS"}
          tabIndex={activeTab === "DOCUMENT_LIMITS" ? 0 : -1}
          aria-controls="datacredito-document-limits-panel"
          onClick={() => switchTab("DOCUMENT_LIMITS")}
        >
          Cupos por cédula
        </button>
        <button
          id="datacredito-second-credit-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "SECOND_CREDIT"}
          tabIndex={activeTab === "SECOND_CREDIT" ? 0 : -1}
          aria-controls="datacredito-second-credit-panel"
          onClick={() => switchTab("SECOND_CREDIT")}
        >
          Segundo crédito
        </button>
        <button
          id="datacredito-individual-authorizations-tab"
          type="button"
          role="tab"
          aria-selected={activeTab === "INDIVIDUAL_AUTHORIZATIONS"}
          tabIndex={activeTab === "INDIVIDUAL_AUTHORIZATIONS" ? 0 : -1}
          aria-controls="datacredito-individual-authorizations-panel"
          onClick={() => switchTab("INDIVIDUAL_AUTHORIZATIONS")}
        >
          Autorizaciones de venta
        </button>
      </Tabs>
      {!catalogInAllyPanel && !catalogInPolicyPanel && (activeTab !== "POLICIES" || (!policyEditing && !createOpen)) ? catalogFeedback : null}

      {visitedTabs.includes("POLICIES") ? (
        <div
          id="datacredito-policies-panel"
          hidden={activeTab !== "POLICIES"}
          role="tabpanel"
          aria-labelledby="datacredito-policies-tab"
          className={styles.tabContent}
        >
          {createdPolicyForAssignment && createdPolicyForAssignment.id === selectedPolicyId && !createOpen ? <div className={styles.successAction}>
            <div><strong>{createdPolicyForAssignment.name} ya está creada</strong><p>Elige los aliados que usarán esta política. Cada asignación se revisa antes de guardarse.</p></div>
            <Button disabled={loading || Boolean(catalogRecovery)} onClick={() => {
              if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
              setAssignmentTargetPolicyId(createdPolicyForAssignment.id);
              applyTab("ASSIGNMENTS");
            }}>Asignar a aliado</Button>
          </div> : null}
          {!createOpen && !policyEditing ? <Card className={styles.policyCatalog}>
            <div className={styles.catalogToolbar}>
              <div className={styles.catalogCaption}>
                <h2 className={styles.heading}>Políticas de crédito</h2>
                <span className={styles.catalogCount}>{profiles.length} {profiles.length === 1 ? "política" : "políticas"}</span>
              </div>
              <Button onClick={openCreatePolicy} disabled={!selectedProfile || policyActionDisabled || hasUnsavedChanges}>
                <Plus size={18} aria-hidden="true" />Nueva política
              </Button>
            </div>
            {profiles.length > 0 ? (
              <table role="table" className={styles.policyTable} aria-label="Políticas de crédito">
                <thead role="rowgroup"><tr role="row">
                  <th scope="col" role="columnheader">Política</th>
                  <th scope="col" role="columnheader">Estado</th>
                  <th scope="col" role="columnheader">Versión vigente</th>
                  <th scope="col" role="columnheader" className={styles.policyActionsHeading}>Acciones</th>
                </tr></thead>
                <tbody role="rowgroup">{profiles.map((profile) => (
                  <tr role="row" key={profile.id}>
                    <th scope="row" role="rowheader">
                      <strong>{profile.name}</strong>
                      {profile.id === defaultPolicyId ? <span className={styles.policyDefault}>Predeterminada</span> : null}
                    </th>
                    <td role="cell">
                      <span className={styles.mobileTableLabel} aria-hidden="true">Estado</span>
                      <StatusPill tone={profile.active ? "positive" : "neutral"}>{profile.active ? "Activa" : "Inactiva"}</StatusPill>
                    </td>
                    <td role="cell" className={styles.policyVersion}>
                      <span className={styles.mobileTableLabel} aria-hidden="true">Versión vigente</span>
                      v{profile.version}
                    </td>
                    <td role="cell" className={styles.policyActionsCell}>
                      <div className={styles.policyRowActions}>
                        <Button variant="ghost" onClick={() => {
                          requestProfileSelection(profile.id);
                          setPolicyDetailOpen(true);
                        }} disabled={policyActionDisabled}>Ver detalle</Button>
                        <Button variant="ghost" onClick={() => startPolicyEditing(profile)}
                          disabled={policyActionDisabled || !profile.active}>Editar política</Button>
                      </div>
                    </td>
                  </tr>
                ))}</tbody>
              </table>
            ) : <div className="px-5 py-4">
              {loading ? <LoadingState label="Cargando catálogo de políticas de DataCrédito..." /> : !error ? <EmptyState title="No hay políticas publicadas" /> : null}
            </div>}
            <div className={styles.catalogFooter}>
              <ParameterHelp title="Versiones y asignaciones">
                Puedes crear políticas independientes, publicar revisiones y asignar una política por aliado.
                Cada revisión se aplica a consultas futuras. Las evaluaciones y ofertas emitidas conservan sus condiciones.
              </ParameterHelp>
            </div>
          </Card> : null}

          {!createOpen && policyEditing && selectedProfile ? <Card className={styles.section}>
            <div className={styles.panelHeading}>
              <div>
                <h2 className={styles.heading}>Editar {selectedProfile.name}</h2>
                <p className={styles.muted}>Versión vigente {selectedProfileVersion}</p>
              </div>
              <div className={styles.actions}>
                <Button variant="secondary" disabled={policyActionDisabled} onClick={() => {
                  if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
                  if (hasUnsavedChanges) setEditDiscardConfirmOpen(true); else setPolicyEditing(false);
                }}>Cancelar edición</Button>
                <Button variant="secondary" onClick={openCreatePolicy}
                  disabled={policyActionDisabled || hasUnsavedChanges || Boolean(pendingBandRemoval)}>
                  <Plus size={17} aria-hidden="true" />Nueva política
                </Button>
              </div>
            </div>
            <label className={styles.editPolicySelector}>
              Política seleccionada
              <Select value={selectedPolicyId || ""} onChange={(event) => requestProfileSelection(event.target.value)} disabled={policyActionDisabled}>
                {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
              </Select>
            </label>
          </Card> : null}

          {createOpen && newPolicySource ? (
            <Card className={styles.workflow} aria-labelledby="new-policy-title">
              <header className={styles.workflowHeader}>
                <div><Badge>Nueva política</Badge><h2 id="new-policy-title">Crear política</h2>
                  <p>Base: <strong>{newPolicySource.name}</strong> · versión {newPolicySource.version}. Los cambios se guardarán en una política independiente.</p></div>
                <span className={styles.contextMeta}>Paso {createStep} de 4</span>
              </header>
              <ol className={styles.workflowSteps} aria-label="Etapas de creación">
                {([
                  { number: 1, label: "Datos", hint: "Nombre y descripción" },
                  { number: 2, label: "Evaluación", hint: "Reglas de mora" },
                  { number: 3, label: "Condiciones", hint: "Bandas y cuota" },
                  { number: 4, label: "Revisar", hint: "Confirmar y crear" },
                ] as const).map((step) => <li key={step.number}>
                  <button type="button" className={`${styles.workflowStepButton} ${createStep === step.number ? styles.workflowCurrent : ""}`}
                    aria-current={createStep === step.number ? "step" : undefined}
                    disabled={step.number >= createStep || creating}
                    onClick={() => goToCreateStep(step.number)}>
                    <span>{step.number}</span><div><strong>{step.label}</strong><small>{step.hint}</small></div>
                  </button>
                </li>)}
              </ol>

              <section className={styles.workflowPanel} aria-labelledby="policy-create-step-title">
                <h3 id="policy-create-step-title" className={styles.stepTitle} tabIndex={-1}>
                  {createStep === 1 ? "Datos de la política" : createStep === 2 ? "Reglas de evaluación" : createStep === 3 ? "Condiciones del crédito" : "Revisar nueva política"}
                </h3>
                <p className={styles.stepHint}>
                  {createStep === 1 ? "Elige un nombre que permita identificar sus condiciones al asignarla a un aliado."
                    : createStep === 2 ? "Define los límites de mora de Android e iPhone. Se aplicarán antes de evaluar el puntaje."
                    : createStep === 3 ? "Revisa las bandas de cada plataforma y los valores que determinan la cuota."
                    : "Confirma los datos. Crear la política guardará su versión 1; después podrás asignarla a los aliados que elijas."}
                </p>

                {createStep === 1 ? <div className={styles.reviewGrid}>
                  <label className="grid gap-2 text-sm font-bold">Nombre de la nueva política
                    <Input id="new-policy-name" value={newPolicyName} onChange={(event) => setNewPolicyName(event.target.value)}
                      maxLength={80} disabled={creating} aria-invalid={!newPolicyNameValid} aria-describedby="new-policy-name-help" />
                    <span id="new-policy-name-help" className={styles.muted}>Entre 3 y 80 caracteres. Ejemplo: RECUPERAR.</span>
                  </label>
                  <label className="grid gap-2 text-sm font-bold">Descripción opcional
                    <Input id="new-policy-description" value={newPolicyDescription} onChange={(event) => setNewPolicyDescription(event.target.value)}
                      maxLength={240} disabled={creating} placeholder="¿Cuándo se usará esta política?" />
                  </label>
                </div> : null}

                {createStep === 2 ? <PriorityRuleEditor rules={newPolicyPriorityRules} validation={newPolicyPriorityRulesValidation}
                  disabled={creating} idPrefix="new-policy-priority" onThresholdChange={updateNewPolicyPriorityRuleThreshold} /> : null}

                {createStep === 3 ? <div className={styles.editorSummary}>
                  {bandRemovalPanel}
                  {(["ANDROID", "IPHONE"] as const).map((platform) => <details key={platform}
                    open={newPolicyExpandedPlatform === platform}
                    onToggle={(event) => {
                      if (event.currentTarget.open) setNewPolicyExpandedPlatform(platform);
                      else setNewPolicyExpandedPlatform((current) => current === platform ? null : current);
                    }}>
                    <summary><strong>{platformLabel(platform)}</strong>
                      <span>{newPolicyBands.filter((band) => band.platform === platform).length} bandas
                        {newPolicyBandValidation.platformErrors[platform].length || newPolicyBands.some((band) => band.platform === platform && newPolicyBandValidation.rowErrors[band.id]?.length)
                          ? " · Requiere revisión" : " · Cobertura completa"}</span>
                    </summary>
                    <PlatformEditor platform={platform} bands={newPolicyBands.filter((band) => band.platform === platform)}
                      errors={newPolicyBandValidation.platformErrors[platform]} rowErrors={newPolicyBandValidation.rowErrors}
                      disabled={loading || creating || Boolean(pendingBandRemoval)}
                      onAdd={addBand} onAddNoInformation={addNoInformationBand} onChange={updateBand} onRemove={removeBand} />
                  </details>)}
                  <details open={newPolicyFinancialOpen} onToggle={(event) => setNewPolicyFinancialOpen(event.currentTarget.open)}>
                    <summary><strong>Parámetros de la cuota</strong>
                      <span>Interés {newPolicyFinancialSettings.tasaInteresEa} % E.A. · Fianza {newPolicyFinancialSettings.fianzaTotalPorcentaje} % · {newPolicyFinancialSettings.frecuenciaPago.toLocaleLowerCase("es-CO")}</span>
                    </summary>
                    <div className={styles.reviewGrid}>
                      {([
                        { field: "tasaInteresEa", label: "Interés E.A. (%)" },
                        { field: "fianzaTotalPorcentaje", label: "Aval / fianza total (%)" },
                        { field: "seguroCuotaPorcentaje", label: "Seguro por cuota (%)" },
                      ] as const).map(({ field, label }) => <label key={field} className="grid gap-2 text-sm font-bold">{label}
                        <Input id={`new-policy-${field}`} type="number" inputMode="decimal" min={0} max={100} step="0.000001"
                          value={newPolicyFinancialSettings[field]} onChange={(event) => updateNewPolicyFinancialSetting(field, event.target.value)} disabled={creating} />
                      </label>)}
                      <label className="grid gap-2 text-sm font-bold">Frecuencia de pago
                        <Select id="new-policy-frequency" value={newPolicyFinancialSettings.frecuenciaPago}
                          onChange={(event) => updateNewPolicyFinancialSetting("frecuenciaPago", event.target.value)} disabled={creating}>
                          <option value="SEMANAL">Semanal</option><option value="QUINCENAL">Quincenal</option><option value="MENSUAL">Mensual</option>
                        </Select>
                      </label>
                    </div>
                    {applySuretyButton}
                    {newPolicyFinancialValidation.issues.length ? <ul className={styles.error} role="alert">
                      {newPolicyFinancialValidation.issues.map((issue) => <li key={issue}>{issue}</li>)}
                    </ul> : null}
                  </details>
                </div> : null}

                {createStep === 4 ? <div id="new-policy-review" className={styles.review}>
                  <dl className={styles.reviewGrid}>
                    <div><dt>Nombre</dt><dd>{newPolicyName.trim()}</dd></div>
                    <div><dt>Descripción</dt><dd>{newPolicyDescription.trim() || "Sin descripción"}</dd></div>
                    <div><dt>Política base</dt><dd>{newPolicySource.name} · versión {newPolicySource.version}</dd></div>
                    <div><dt>Se creará</dt><dd>Nueva política · versión 1</dd></div>
                  </dl>
                  <h4>Reglas de evaluación</h4>
                  <dl className={styles.reviewGrid}>
                    {(["ANDROID", "IPHONE"] as const).map((platform) => <div key={platform}>
                      <dt>{platformLabel(platform)}</dt><dd>Mora TELCOS superior a {formatCop(readFiniteNumber(newPolicyPriorityRules.telcoDelinquency.rejectAboveCopByPlatform[platform]))}</dd>
                      <dd>Mora total superior a {formatCop(readFiniteNumber(newPolicyPriorityRules.totalDelinquency.rejectAboveCopByPlatform[platform]))}</dd>
                    </div>)}
                  </dl>
                  <h4>Condiciones por plataforma</h4>
                  {renderPolicyBandSummary(newPolicyBands)}
                  <h4>Parámetros de la cuota</h4>
                  <dl className={styles.reviewGrid}>
                    <div><dt>Interés E.A.</dt><dd>{newPolicyFinancialSettings.tasaInteresEa} %</dd></div>
                    <div><dt>Aval / fianza total</dt><dd>{newPolicyFinancialSettings.fianzaTotalPorcentaje} %</dd></div>
                    <div><dt>Seguro por cuota</dt><dd>{newPolicyFinancialSettings.seguroCuotaPorcentaje} %</dd></div>
                    <div><dt>Frecuencia</dt><dd>{newPolicyFinancialSettings.frecuenciaPago.toLocaleLowerCase("es-CO")}</dd></div>
                  </dl>
                </div> : null}
              </section>

              <div className={styles.workflowFeedback}>{catalogFeedback}</div>
              <footer className={styles.workflowActions}>
                <Button variant="secondary" onClick={() => { setPendingCopyTab(null); setCopyDiscardConfirmOpen(true); }} disabled={creating}>Cancelar</Button>
                <div className={styles.contextActions}>
                  {createStep > 1 ? <Button id="new-policy-back" variant="secondary" disabled={creating}
                    onClick={() => goToCreateStep((createStep - 1) as 1 | 2 | 3)}>Anterior</Button> : null}
                  {createStep < 4 ? <Button id="new-policy-continue" onClick={continueNewPolicy} disabled={creating || !createStageValid}>Continuar</Button>
                    : <Button id="new-policy-submit" onClick={() => void createPolicy()} disabled={creating || !createStageValid || hasUnsavedChanges}>
                        {creating ? "Creando..." : "Crear política"}
                      </Button>}
                </div>
                {!createStageValid ? <p className={styles.stepHint} role="status">
                  {createStep === 1 ? "Escribe un nombre de al menos 3 caracteres para continuar."
                    : createStep === 2 ? "Completa los límites de mora de Android e iPhone para continuar."
                    : pendingBandRemoval ? "Confirma o cancela la eliminación de la banda para continuar."
                    : "Revisa los campos marcados en las condiciones de la política para continuar."}
                </p> : null}
              </footer>
            </Card>
          ) : null}

          {selectedProfile && !createOpen && policyEditing ? (
            <>
              <Card className={styles.section} aria-labelledby="policy-priority-title">
                <div className={styles.sectionHeader}>
                  <h3 id="policy-priority-title" className={styles.heading}>Reglas de evaluación</h3>
                  <Badge>3 etapas</Badge>
                </div>
                {priorityRules ? (
                  <PriorityRuleEditor rules={priorityRules} validation={priorityRulesValidation} disabled={loading || saving || savingAssignments || creating || deleting}
                    idPrefix="policy-priority" onThresholdChange={updatePriorityRuleThreshold} />
                ) : (
                  <>
                    <ParameterDisclosure title="Mora TELCOS" number="01" badge={<StatusPill tone="warning">Sin reglas publicadas</StatusPill>}>
                      <p className={styles.warning}>Esta revisión no contiene reglas prioritarias de mora. No se activarán de forma silenciosa.</p>
                      <ParameterHelp title="Preparar reglas de mora">Prepara los umbrales TELCOS, completa expresamente los dos topes de mora total y publica una nueva revisión. Solo aplicará a consultas futuras.</ParameterHelp>
                      <Button variant="secondary" onClick={preparePriorityRules} disabled={loading || saving || savingAssignments || creating || deleting}>
                        <Plus className="h-4 w-4" aria-hidden="true" />Preparar regla TELCOS por {formatCop(DEFAULT_PRIORITY_REJECTION_AMOUNT_COP)}
                      </Button>
                    </ParameterDisclosure>
                    <ParameterDisclosure title="Mora total" number="02" badge={<StatusPill tone="warning">Sin reglas publicadas</StatusPill>}>
                      <p className={styles.muted}>Prepara las reglas desde Mora TELCOS y define expresamente los topes de ambas plataformas.</p>
                    </ParameterDisclosure>
                  </>
                )}
                <ParameterDisclosure title="Bandas de puntaje" number="03" badge={<Badge>{bands.length} bandas</Badge>}>
              {bandRemovalPanel}
              <PlatformEditor
                platform="ANDROID"
                bands={androidBands}
                errors={validation.platformErrors.ANDROID}
                rowErrors={validation.rowErrors}
                disabled={loading || saving || savingAssignments || creating || deleting || Boolean(pendingBandRemoval)}
                onAdd={addBand}
                onAddNoInformation={addNoInformationBand}
                onChange={updateBand}
                onRemove={removeBand}
              />

              <PlatformEditor
                platform="IPHONE"
                bands={iphoneBands}
                errors={validation.platformErrors.IPHONE}
                rowErrors={validation.rowErrors}
                disabled={loading || saving || savingAssignments || creating || deleting || Boolean(pendingBandRemoval)}
                onAdd={addBand}
                onAddNoInformation={addNoInformationBand}
                onChange={updateBand}
                onRemove={removeBand}
              />

                </ParameterDisclosure>
              </Card>
              <Card className={styles.section}>
                <ParameterDisclosure title="Parámetros financieros" badge={<Badge>Cuota fija</Badge>}>
                  <ParameterHelp title="Cálculo de la cuota">Estos valores quedan congelados en cada evaluación y alimentan la cuota fija por sistema francés junto con las condiciones de la banda DataCrédito aplicable.</ParameterHelp>
                {selectedProfile.financialSettings?.calculoVersion !==
                "ARES_FRANCES_V2" ? (
                  <div className="mt-4 rounded-[var(--fp-radius-md)] border border-[var(--fp-amber)] bg-[var(--fp-amber-soft)] px-4 py-3 text-sm font-semibold text-[var(--fp-graphite)]">
                    La revisión publicada usa el cálculo legado. Al publicar,
                    se creará una nueva revisión ARES de cuota pactada sin modificar evaluaciones
                    ni créditos anteriores.
                  </div>
                ) : null}

                <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                  <label className="grid gap-2 text-sm font-bold">
                    Interés E.A. (%)
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="0.000001"
                      value={financialSettings.tasaInteresEa}
                      onChange={(event) =>
                        updateFinancialSetting(
                          "tasaInteresEa",
                          event.target.value
                        )
                      }
                      disabled={loading || saving || savingAssignments || creating || deleting}
                    />
                  </label>
                  <label className="grid gap-2 text-sm font-bold">
                    Aval/fianza total del crédito (%)
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="0.000001"
                      value={financialSettings.fianzaTotalPorcentaje}
                      onChange={(event) =>
                        updateFinancialSetting(
                          "fianzaTotalPorcentaje",
                          event.target.value
                        )
                      }
                      disabled={loading || saving || savingAssignments || creating || deleting}
                    />
                  </label>
                  <label className="grid gap-2 text-sm font-bold">
                    Seguro por cuota (%)
                    <Input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100}
                      step="0.000001"
                      value={financialSettings.seguroCuotaPorcentaje}
                      onChange={(event) =>
                        updateFinancialSetting(
                          "seguroCuotaPorcentaje",
                          event.target.value
                        )
                      }
                      disabled={loading || saving || savingAssignments || creating || deleting}
                    />
                  </label>
                  <label className="grid gap-2 text-sm font-bold">
                    Frecuencia de pago
                    <Select
                      value={financialSettings.frecuenciaPago}
                      onChange={(event) =>
                        updateFinancialSetting(
                          "frecuenciaPago",
                          event.target.value
                        )
                      }
                      disabled={loading || saving || savingAssignments || creating || deleting}
                    >
                      <option value="SEMANAL">Semanal · 52 periodos/año</option>
                      <option value="QUINCENAL">Quincenal · 24 periodos/año</option>
                      <option value="MENSUAL">Mensual · 12 periodos/año</option>
                    </Select>
                  </label>
                </div>

                {applySuretyButton}
                {financialValidation.issues.length ? (
                  <ul className="mt-4 list-disc space-y-1 rounded-[var(--fp-radius-md)] border border-[var(--fp-danger)] bg-[var(--fp-danger-soft)] px-5 py-4 text-sm font-semibold text-[var(--fp-danger)]">
                    {financialValidation.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                ) : (
                  <ParameterHelp title="Fianza y redondeo">
                    ARES divide este porcentaje total entre el número de cuotas.
                    La tasa periódica usa 6 decimales y la cuota comercial baja
                    al múltiplo de $50 inmediatamente anterior.
                  </ParameterHelp>
                )}
                </ParameterDisclosure>
              </Card>

              <Card className={styles.section}>
                {catalogFeedback}
                <div className={styles.saveBar}>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        tone={
                          validation.valid &&
                          financialValidation.valid &&
                          priorityRulesValidation.valid
                            ? "positive"
                            : "warning"
                        }
                      >
                        {validation.valid &&
                        financialValidation.valid &&
                        priorityRulesValidation.valid
                          ? "Cobertura completa"
                          : "Política incompleta"}
                      </Badge>
                      <span className="text-sm font-semibold text-[var(--fp-muted)]">
                        {bands.length} {bands.length === 1 ? "banda" : "bandas"}
                        {" · "}
                        {priorityRulesValidation.valid
                          ? "2 reglas prioritarias: TELCOS y mora total"
                          : "reglas prioritarias de mora pendientes"}
                      </span>
                    </div>
                    <p
                      id="datacredito-policy-save-help"
                      className="mt-3 max-w-2xl text-sm leading-6 text-[var(--fp-muted)]"
                    >
                      {!validation.valid ||
                      !financialValidation.valid ||
                      !priorityRulesValidation.valid
                        ? "Completa los umbrales TELCOS y de mora vigente total, los parámetros financieros y ambas plataformas. Publicar permanecerá deshabilitado mientras falte un tope o existan valores inválidos, huecos, solapamientos o reglas Sin información ausentes o duplicadas."
                        : hasUnsavedChanges
                          ? `Publicar guardará “${selectedProfile.name}” como versión ${(version || 0) + 1}. Las revisiones históricas se conservarán.`
                          : "No hay cambios pendientes por publicar."}
                    </p>
                  </div>
                  <Button
                    onClick={openSaveConfirmation}
                    disabled={
                      saving ||
                      !selectedProfile.active ||
                      !validation.valid ||
                      !hasUnsavedChanges ||
                      !financialValidation.valid ||
                      !priorityRulesValidation.valid
                    }
                    aria-describedby="datacredito-policy-save-help"
                  >
                    <Save className="h-4 w-4" aria-hidden="true" />
                    {saving ? "Publicando..." : "Publicar nueva versión"}
                  </Button>
                </div>
              </Card>
            </>
          ) : null}
        </div>
      ) : null}
      {visitedTabs.includes("ASSIGNMENTS") ? (
        <div
          id="datacredito-assignments-panel"
          hidden={activeTab !== "ASSIGNMENTS"}
          role="tabpanel"
          aria-labelledby="datacredito-assignments-tab"
          className={styles.tabContent}
        >
          <Card className={allyStyles.alliesCard}>
            {assignmentTargetPolicyId ? <div className={allyStyles.targetPolicy} role="status">
              <strong>Asignar {profiles.find((profile) => profile.id === assignmentTargetPolicyId)?.name || "la política creada"}</strong>
              <p>Busca el aliado, selecciona Configurar y elige la política. Revisa la confirmación para guardar.</p>
            </div> : null}
            <div className={allyStyles.alliesHeader}>
              <div className={allyStyles.headingGroup}>
                <h3 className={styles.heading}>Políticas y cupos por aliado</h3>
                <p className={allyStyles.alliesCount} aria-live="polite">
                  {assignmentQuery.trim() ? `${filteredAllies.length} de ` : null}
                  {allies.length} {allies.length === 1 ? "aliado" : "aliados"}
                </p>
              </div>
              <label className={allyStyles.search}>
                <span className="sr-only">Buscar aliado</span>
                <Search size={18} aria-hidden="true" />
                <Input id="policy-assignment-search" type="search" value={assignmentQuery}
                  onChange={(event) => setAssignmentQuery(event.target.value)} placeholder="Buscar aliado" />
              </label>
            </div>

            {filteredAllies.length ? (
              <DataTable className={`${styles.table} ${allyStyles.alliesTable}`}>
                <table role="table" aria-label="Políticas y cupos por aliado">
                  <thead role="rowgroup">
                    <tr role="row">
                      <th scope="col">Aliado</th>
                      <th scope="col">Política vigente</th>
                      <th scope="col">Cupo diario</th>
                      <th scope="col">Uso hoy</th>
                      <th scope="col"><span className="sr-only">Acciones</span></th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {filteredAllies.map((ally) => {
                      const savedProfile = profiles.find((profile) => profile.id === ally.policyId);
                      const allyKey = allyDraftKey(ally.id);
                      const branchDraft = branchQuotaDrafts[allyKey];
                      const limitDraft = dailyQueryLimitDrafts[allyKey] ?? dailyQueryLimitDraftValue(ally);
                      const pending =
                        (assignmentDrafts[allyKey] || ally.policyId) !== ally.policyId ||
                        (dailyQueryLimitValidations[allyKey]?.error
                          ? limitDraft.trim() !== dailyQueryLimitDraftValue(ally)
                          : dailyQueryLimitValidations[allyKey]?.value !== ally.dailyQueryLimit) ||
                        Boolean(branchDraft && branchQuotaDraftChanged(ally, branchDraft));
                      return (
                        <tr key={ally.id} role="row">
                          <th scope="row" role="rowheader">
                            <strong>{ally.name}</strong>
                            {!ally.active ? <small>Inactivo</small> : null}
                            {ally.branchQuotaEnabled ? <small>Distribución por sedes activa</small> : null}
                            {pending ? <small className={allyStyles.pending}>Cambios pendientes</small> : null}
                          </th>
                          <td role="cell" data-label="Política vigente">
                            {ally.policyName}{savedProfile ? ` / v${savedProfile.version}` : null}
                          </td>
                          <td role="cell" data-label="Cupo diario">
                            {ally.dailyQueryLimit === null ? "Sin límite" : ally.dailyQueryLimit === 0
                              ? <span className={allyStyles.blocked}>Consultas bloqueadas</span>
                              : ally.dailyQueryLimit.toLocaleString("es-CO")}
                          </td>
                          <td role="cell" data-label="Uso hoy">
                            {ally.dailyQueriesUsed.toLocaleString("es-CO")} usadas
                            {ally.dailyQueryLimit !== null && ally.dailyQueryLimit > 0 ? (
                              <ProgressBar value={(ally.dailyQueriesUsed / ally.dailyQueryLimit) * 100}
                                className={allyStyles.quotaProgress}
                                label={`${ally.dailyQueriesUsed} de ${ally.dailyQueryLimit} consultas usadas hoy`} />
                            ) : null}
                          </td>
                          <td role="cell" className={allyStyles.rowAction}>
                            <Button variant="ghost" className={allyStyles.configure} aria-label={`Configurar ${ally.name}`}
                              disabled={loading || savingAssignments || savingBranchQuotas || creating || saving || deleting || Boolean(pendingBranchQuotaSave)}
                              onClick={() => openBranchQuotaEditor(ally.id)}>
                              Configurar <ArrowRight size={17} aria-hidden="true" />
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTable>
            ) : (
              <EmptyState className={allyStyles.empty} title={allies.length ? "Sin coincidencias" : "No hay aliados"}
                description={allies.length ? "Prueba con otro nombre, código o política." : undefined} />
            )}

            {!branchQuotaAlly && (assignmentChanges.length > 0 || !dailyQueryLimitsValid) ? assignmentSaveActions : null}
            <footer className={allyStyles.alliesFooter}>
              <ParameterHelp title="Cómo funcionan los cupos">
                Cada aliado debe conservar exactamente una política. Un cambio de política o cupo solo afecta las nuevas
                consultas después de guardarlo. Deja el cupo vacío para permitir consultas sin límite e ingresa 0 para bloquearlas.
              </ParameterHelp>
              <p>Reinicio a medianoche · Bogotá</p>
            </footer>
          </Card>
        </div>
      ) : null}
      {visitedTabs.includes("DOCUMENT_LIMITS") ? (
        <div
          id="datacredito-document-limits-panel"
          hidden={activeTab !== "DOCUMENT_LIMITS"}
          role="tabpanel"
          aria-labelledby="datacredito-document-limits-tab"
          className={styles.tabContent}
        >
          <ManualCreditCapConsole />
        </div>
      ) : null}
      {visitedTabs.includes("SECOND_CREDIT") ? (
        <div
          id="datacredito-second-credit-panel"
          hidden={activeTab !== "SECOND_CREDIT"}
          role="tabpanel"
          aria-labelledby="datacredito-second-credit-tab"
          className={styles.tabContent}
        >
          <SecondCreditAuthorizationConsole />
        </div>
      ) : null}
      {visitedTabs.includes("INDIVIDUAL_AUTHORIZATIONS") ? (
        <div
          id="datacredito-individual-authorizations-panel"
          hidden={activeTab !== "INDIVIDUAL_AUTHORIZATIONS"}
          role="tabpanel"
          aria-labelledby="datacredito-individual-authorizations-tab"
          className={styles.tabContent}
        >
          <IndividualCreditAuthorizationConsole />
        </div>
      ) : null}

      </fieldset>

      {catalogInPolicyPanel && selectedProfile && !createOpen && !policyEditing ? (
        <FinserSidePanel open title="Detalle de política" closeLabel="Cerrar detalle de política"
          busy={deleting} onClose={() => setPolicyDetailOpen(false)}>
          <div className={styles.policyDrawer}>
            <div className={styles.panelHeading}>
              <div>
                <h3 className={styles.heading}>{selectedProfile.name}</h3>
                <p className={styles.muted}>Versión {selectedProfile.version} · {formatDate(updatedAt)}</p>
              </div>
              <StatusPill tone={selectedProfile.active ? "positive" : "neutral"}>{selectedProfile.active ? "Activa" : "Inactiva"}</StatusPill>
            </div>
            {selectedProfile.description ? <p className={styles.muted}>{selectedProfile.description}</p> : null}
            <dl className={styles.policyDetailFacts}>
              <div><dt>Aliados asignados</dt><dd>{selectedProfile.assignedAlliesCount}</dd></div>
              <div><dt>Interés E.A.</dt><dd>{selectedProfile.financialSettings ? `${selectedProfile.financialSettings.tasaInteresEa} %` : "Sin configurar"}</dd></div>
              <div><dt>Frecuencia</dt><dd>{selectedProfile.financialSettings?.frecuenciaPago.toLocaleLowerCase("es-CO") || "Sin configurar"}</dd></div>
            </dl>
            <ParameterDisclosure title="Consultar reglas de mora">
              {(["ANDROID", "IPHONE"] as const).map((platform) => <p key={platform}>{platformLabel(platform)}. TELCOS superior a {formatCop(selectedProfile.priorityRules?.telcoDelinquency.rejectAboveCopByPlatform[platform] ?? null)} · Mora total superior a {formatCop(selectedProfile.priorityRules?.totalDelinquency?.rejectAboveCopByPlatform[platform] ?? null)}</p>)}
            </ParameterDisclosure>
            <ParameterDisclosure title="Consultar condiciones por banda" badge={<Badge>{bands.length} bandas</Badge>}>
              {renderPolicyBandSummary(bands)}
            </ParameterDisclosure>
            {catalogFeedback}
            {catalogRecoveryPanel}
            <div className={styles.policyDetailActions}>
              <Button variant="secondary" disabled={policyActionDisabled || hasUnsavedChanges} onClick={openCreatePolicy}>Duplicar como nueva</Button>
              <Button disabled={policyActionDisabled || !selectedProfile.active} onClick={() => startPolicyEditing(selectedProfile)}>
                <Settings2 size={17} aria-hidden="true" />Editar política
              </Button>
            </div>
            {selectedProfile.id === defaultPolicyId ? <p className={styles.muted}>La política predeterminada queda disponible para asignaciones.</p>
              : selectedProfile.assignedAlliesCount > 0 ? <p className={styles.muted}>Reasigna {selectedProfile.assignedAlliesCount} aliado(s) en Aliados para poder retirarla.</p>
              : selectedProfile.active ? <div>
                <Button variant="ghost" className={styles.retirePolicy} aria-label="Retirar política"
                  disabled={policyActionDisabled || hasUnsavedChanges || Boolean(pendingBandRemoval)}
                  onClick={() => { if (!latestBandRemovalRef.current.pending) setDeleteConfirmOpen(true); }}>
                  <Trash2 size={16} aria-hidden="true" />Retirar política
                </Button>
              </div> : null}
            <ConfirmDialog
              open={deleteConfirmOpen}
              title="Retirar política"
              description="La política dejará de estar disponible para usos futuros. Se conservarán sus revisiones, evaluaciones, ofertas y auditoría histórica."
              confirmLabel="Retirar política"
              busy={deleting}
              danger
              onCancel={() => setDeleteConfirmOpen(false)}
              onConfirm={() => void retirePolicy()}
            />
          </div>
        </FinserSidePanel>
      ) : null}

      {branchQuotaAlly && activeTab === "ASSIGNMENTS" ? (
        <FinserSidePanel open title={`Configurar ${branchQuotaAlly.name}`}
          closeLabel="Cerrar configuración"
          busy={loading || savingAssignments || savingBranchQuotas || assignmentConfirmOpen || Boolean(pendingBranchQuotaSave)}
          onClose={() => setBranchQuotaAllyId(null)}>
          <div className={allyStyles.drawer}>
            <p className={allyStyles.drawerIdentity}>
              {[branchQuotaAlly.code || "Sin código", branchQuotaAlly.active ? "Activo" : "Inactivo",
                branchQuotaAlly.branchQuotaEnabled ? "Distribución por sedes activa" : null].filter(Boolean).join(" · ")}
            </p>
            {catalogRecoveryPanel}
            <fieldset className={allyStyles.drawerFields} disabled={Boolean(catalogRecovery)}>
              {(() => {
                const ally = branchQuotaAlly;
                const allyKey = allyDraftKey(ally.id);
                const draftPolicyId = assignmentDrafts[allyKey] || ally.policyId;
                const dailyQueryLimitError = dailyQueryLimitValidations[allyKey]?.error;
                const dailyInputId = `datacredito-daily-limit-${ally.id}`;
                const busy = loading || savingAssignments || savingBranchQuotas || Boolean(pendingBranchQuotaSave);
                return (
                  <section aria-labelledby="branch-quota-editor-title" className={allyStyles.allySettings}>
                    <h3 id="branch-quota-editor-title" className={allyStyles.drawerHeading} tabIndex={-1}>Política y cupo diario</h3>
                    <label className={allyStyles.fullField}>Política vigente
                      <Select aria-label={`Política para ${ally.name}`} value={draftPolicyId} disabled={busy}
                        onChange={(event) => {
                          if (loading || mutationBusyRef.current || catalogRecoveryRef.current) return;
                          setNotice(null);
                          setError(null);
                          setAssignmentDrafts((current) => ({ ...current, [allyKey]: event.target.value }));
                        }}>
                        {profiles.filter((profile) => profile.active || profile.id === draftPolicyId).map((profile) => (
                          <option key={profile.id} value={profile.id}>{profile.name} / v{profile.version}</option>
                        ))}
                      </Select>
                    </label>

                    <div className={allyStyles.dailySettings}>
                      <label className={allyStyles.fullField} htmlFor={dailyInputId}>Cupo diario
                        <Input id={dailyInputId} aria-label={`Cupo diario para ${ally.name}`}
                          aria-invalid={Boolean(dailyQueryLimitError)}
                          aria-describedby={`${dailyInputId}-help${dailyQueryLimitError ? ` ${dailyInputId}-error` : ""}`}
                          type="number" inputMode="numeric" min={0} max={MAX_ALLY_DAILY_QUERY_LIMIT} step={1}
                          value={dailyQueryLimitDrafts[allyKey] ?? dailyQueryLimitDraftValue(ally)}
                          onChange={(event) => updateDailyQueryLimitDraft(ally.id, event.target.value)}
                          placeholder="Sin límite" disabled={busy} />
                      </label>
                      <dl className={allyStyles.today}>
                        <dt>Uso hoy</dt>
                        <dd>{ally.dailyQueriesUsed.toLocaleString("es-CO")} usadas</dd>
                      </dl>
                    </div>
                    <p id={`${dailyInputId}-help`} className={allyStyles.hint}>Vacío: sin límite · 0: consultas bloqueadas</p>
                    <p className={allyStyles.hint}>Reinicia {formatDailyQuotaReset(ally.dailyQuotaResetsAt)} (hora de Bogotá).</p>
                    {dailyQueryLimitError ? <p id={`${dailyInputId}-error`} className={styles.error} role="alert">{dailyQueryLimitError}</p> : null}
                    {assignmentSaveActions}
                  </section>
                );
              })()}
            {branchQuotaAlly && branchQuotaDraft && branchQuotaValidation ? <section className={allyStyles.branchEditor}
              aria-labelledby="branch-quota-distribution-title" aria-busy={savingBranchQuotas}>
              <h3 id="branch-quota-distribution-title" className={allyStyles.drawerHeading}>Distribución por sedes</h3>
              <div className={allyStyles.branchTotals}>
                <div><span>Total diario del aliado</span><strong>{branchQuotaAlly.dailyQueryLimit === null ? "Sin límite" : branchQuotaAlly.dailyQueryLimit}</strong></div>
                <div><span>Usadas hoy</span><strong>{branchQuotaAlly.dailyQueriesUsed}</strong></div>
                <div><span>Disponibles del total hoy</span><strong>{branchQuotaAlly.dailyQueriesRemaining === null ? "Sin límite" : branchQuotaAlly.dailyQueriesRemaining}</strong></div>
                <div><span>Repartidas entre sedes</span><strong>{branchQuotaDraft.enabled ? branchQuotaValidation.allocated : "Cupo compartido"}</strong></div>
                <div><span>Sin asignar</span><strong>{branchQuotaDraft.enabled ? branchQuotaValidation.unallocated ?? "—" : "—"}</strong></div>
              </div>
              <label className={styles.branchQuotaToggle}>
                <input id="branch-quota-enabled" type="checkbox" checked={branchQuotaDraft.enabled}
                  disabled={loading || savingBranchQuotas || Boolean(pendingBranchQuotaSave) ||
                    (!branchQuotaDraft.enabled && (branchQuotaAlly.dailyQueryLimit === null || branchQuotaParentDirty || !branchQuotaAlly.branches.some((branch) => branch.active)))}
                  onChange={(event) => updateBranchQuotaDraft((current) => ({ ...current, enabled: event.target.checked,
                    limits: event.target.checked ? current.limits : Object.fromEntries(branchQuotaAlly.branches.filter((branch) => branch.active).map((branch) => {
                      const value = current.limits[String(branch.id)] ?? "0", parsed = parseInteger(value);
                      return [String(branch.id), parsed !== null && parsed >= 0 && parsed <= MAX_ALLY_DAILY_QUERY_LIMIT ? value : String(branch.dailyQueryLimit ?? 0)];
                    })),
                  }))} />
                <span><strong>Distribuir por sedes</strong>
                  <small>{branchQuotaDraft.enabled ? "Cada sede tendrá su propio cupo, dentro del total del aliado."
                    : "Las sedes comparten el cupo diario del aliado."}</small></span>
              </label>
              {branchQuotaAlly.dailyQueryLimit === null ? <p id="branch-quota-parent-help" className={styles.warning}>
                Define y guarda primero un cupo diario total para este aliado. Después podrás distribuirlo por sedes.
              </p> : branchQuotaParentDirty ? <p className={styles.warning}>Guarda primero el cambio del cupo diario del aliado; luego distribuye el total actualizado.</p> : null}
              {!branchQuotaAlly.branches.some((branch) => branch.active) ? <p className={styles.muted}>Este aliado no tiene sedes activas para distribuir el cupo.</p> : null}
              {branchQuotaAlly.branches.length ? <div className={allyStyles.branchTable}>
                <table role="table">
                  <caption className="sr-only">Cupos de las sedes de {branchQuotaAlly.name}</caption>
                  <thead role="rowgroup"><tr role="row"><th scope="col">Sede</th><th scope="col">Cupo diario</th><th scope="col">Usadas hoy</th><th scope="col">Disponibles hoy</th></tr></thead>
                  <tbody role="rowgroup">{branchQuotaAlly.branches.map((branch) => {
                    const draftValue = branchQuotaDraft.limits[String(branch.id)] ?? String(branch.dailyQueryLimit ?? 0);
                    const value = parseInteger(draftValue);
                    const invalid = branch.active && branchQuotaDraft.enabled && (value === null || value < 0 || value > MAX_ALLY_DAILY_QUERY_LIMIT);
                    return <tr key={branch.id} role="row">
                      <th scope="row">{branch.name}{!branch.active ? <small className={styles.muted}> · Inactiva</small> : null}</th>
                      <td role="cell" data-label="Cupo diario"><label className="sr-only" htmlFor={`branch-quota-limit-${branch.id}`}>Cupo diario de {branch.name}</label>
                        <Input id={`branch-quota-limit-${branch.id}`} type="number" inputMode="numeric" min={0} max={MAX_ALLY_DAILY_QUERY_LIMIT} step={1}
                          value={draftValue} aria-invalid={invalid}
                          disabled={!branch.active || !branchQuotaDraft.enabled || loading || savingBranchQuotas || Boolean(pendingBranchQuotaSave)}
                          onChange={(event) => updateBranchQuotaDraft((current) => ({ ...current,
                            limits: { ...current.limits, [String(branch.id)]: event.target.value } }))} />
                        {invalid ? <span className={styles.error} role="alert">Ingresa un entero igual o mayor que 0.</span> : null}
                      </td>
                      <td role="cell" data-label="Usadas hoy">{branch.usedToday}</td><td role="cell" data-label="Disponibles hoy">{branchQuotaAlly.branchQuotaEnabled ? branch.remainingToday : "Compartido"}</td>
                    </tr>;
                  })}</tbody>
                </table>
              </div> : null}
              <ParameterHelp title="Cómo se reparte el cupo por sedes">
                Las sedes activas pueden recibir parte del total diario. El cupo 0 bloquea nuevas consultas de esa sede. El uso de hoy se conserva al guardar.
              </ParameterHelp>
              <label className={styles.branchQuotaReason}>Motivo del cambio (opcional)
                <Input id="branch-quota-reason" value={branchQuotaDraft.reason} maxLength={240}
                  disabled={loading || savingBranchQuotas || Boolean(pendingBranchQuotaSave)}
                  onChange={(event) => updateBranchQuotaDraft((current) => ({ ...current, reason: event.target.value }))}
                  placeholder="Ej. Distribución del cupo diario entre sedes" />
              </label>
              {branchQuotaValidation.issues.length ? <ul className={styles.error} role="alert">
                {branchQuotaValidation.issues.map((issue) => <li key={issue}>{issue}</li>)}
              </ul> : null}
              {branchQuotaError ? <p className={styles.error} role="alert">{branchQuotaError}
                {correlationId ? <small className="block">Código de seguimiento: {correlationId}</small> : null}
              </p> : null}
              {branchQuotaNotice ? <p className={styles.notice} role="status">{branchQuotaNotice}</p> : null}
              <div className={styles.saveBar}>
                <p className={styles.muted}>{branchQuotaHasChanges ? "Distribución pendiente de guardar." : "La distribución coincide con lo guardado."}</p>
                <Button id="branch-quota-save" onClick={openBranchQuotaConfirmation}
                  disabled={loading || savingBranchQuotas || !branchQuotaHasChanges || !branchQuotaValidation.valid || Boolean(pendingBranchQuotaSave)}>
                  {savingBranchQuotas ? "Guardando..." : "Guardar cupos por sede"}
                </Button>
              </div>
            </section> : null}

            </fieldset>
            {branchQuotaConfirmation}
            {assignmentConfirmation}
          </div>
        </FinserSidePanel>
      ) : assignmentConfirmation}


      <ConfirmDialog
        open={bandRemovalConfirmOpen}
        title="Confirmar eliminación de banda"
        description={bandRemovalSource && bandRemovalTarget && bandRemovalOption
          ? `Los puntajes ${bandRemovalSource.scoreMin}–${bandRemovalSource.scoreMax} de ${platformLabel(bandRemovalSource.platform)} pasarán a ${bandRemovalTarget.decision}, con inicial ${bandRemovalTarget.initialPaymentPercentage} %, cupo máximo ${formatCop(readFiniteNumber(bandRemovalTarget.maxFinancedAmount))} y plazo máximo de ${bandRemovalTarget.installmentCount} cuotas${bandRemovalTarget.platform === "IPHONE" ? `, con tope por cuota de ${formatCop(readFiniteNumber(bandRemovalTarget.maxInstallmentAmount))}` : ""}. El rango resultante será ${bandRemovalOption.scoreMin}–${bandRemovalOption.scoreMax}. El cambio quedará preparado en el borrador para su publicación.`
          : "Revisa las bandas y elige qué condiciones recibirán los puntajes antes de confirmar."}
        confirmLabel="Quitar y ampliar banda elegida"
        busy={loading || saving || savingAssignments || creating || deleting}
        danger
        onCancel={() => setBandRemovalConfirmOpen(false)}
        onConfirm={confirmBandRemoval}
      />

      <ConfirmDialog
        open={confirmOpen}
        title="Publicar nueva revisión"
        description={`Se publicará la versión ${(version || 0) + 1} de “${
          selectedProfile?.name || "la política"
        }” con ${validation.canonicalBands.length} bandas. Mora TELCOS: Android superior a ${formatCop(
          priorityRulesValidation.canonical?.telcoDelinquency
            .rejectAboveCopByPlatform.ANDROID ?? null
        )} e iPhone superior a ${formatCop(
          priorityRulesValidation.canonical?.telcoDelinquency
            .rejectAboveCopByPlatform.IPHONE ?? null
        )}. Mora vigente total: Android superior a ${formatCop(
          priorityRulesValidation.canonical?.totalDelinquency
            ?.rejectAboveCopByPlatform.ANDROID ?? null
        )} e iPhone superior a ${formatCop(
          priorityRulesValidation.canonical?.totalDelinquency
            ?.rejectAboveCopByPlatform.IPHONE ?? null
        )}. La usarán ${
          selectedProfile?.assignedAlliesCount || 0
        } aliado(s) únicamente en consultas futuras.`}
        confirmLabel="Publicar versión"
        busy={saving}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void savePolicy()}
      />



      <ConfirmDialog
        open={editDiscardConfirmOpen}
        title="Descartar edición de política"
        description={`Se descartarán los cambios pendientes de “${selectedProfile?.name || "la política"}”. La versión publicada y las reasignaciones de aliados pendientes se conservarán.`}
        confirmLabel="Descartar edición"
        busy={loading || saving || creating}
        onCancel={() => setEditDiscardConfirmOpen(false)}
        onConfirm={() => {
          if (loading || mutationBusyRef.current || catalogRecoveryRef.current || !selectedProfile) return;
          applyProfile(selectedProfile, financialDefaults);
          setEditDiscardConfirmOpen(false);
        }}
      />

      <ConfirmDialog
        open={copyDiscardConfirmOpen}
        title="Descartar la nueva política"
        description={`Se descartará el borrador de “${newPolicyName.trim() || "la nueva política"}”, preparado desde “${newPolicySource?.name || "la política origen"}” v${newPolicySource?.version || 1}. La política origen conservará su versión publicada.`}
        confirmLabel={pendingCopyTab ? "Descartar y cambiar de pestaña" : "Descartar copia"}
        busy={loading || creating}
        danger
        onCancel={() => { setCopyDiscardConfirmOpen(false); setPendingCopyTab(null); }}
        onConfirm={() => {
          if (loading || mutationBusyRef.current) return;
          discardNewPolicyDraft();
          if (pendingCopyTab) applyTab(pendingCopyTab);
          setCopyDiscardConfirmOpen(false);
          setPendingCopyTab(null);
        }}
      />

      <ConfirmDialog
        open={switchConfirmOpen}
        title="Descartar borrador y cambiar de política"
        description="La política seleccionada reemplazará las reglas prioritarias, los parámetros financieros y las bandas editadas en este borrador. Las revisiones ya publicadas no se modifican."
        confirmLabel="Descartar y cambiar"
        busy={loading || creating || saving}
        onCancel={() => {
          setSwitchConfirmOpen(false);
          setPendingPolicyId(null);
        }}
        onConfirm={() => {
          if (loading || mutationBusyRef.current) return;
          if (pendingPolicyId) selectProfile(pendingPolicyId);
          setSwitchConfirmOpen(false);
          setPendingPolicyId(null);
        }}
      />

      <ConfirmDialog
        open={reloadConfirmOpen}
        title="Descartar cambios y recargar"
        description="El catálogo vigente reemplazará las reglas prioritarias, los parámetros financieros, las bandas, las reasignaciones y las distribuciones por sede pendientes. Esta acción no afecta cambios que ya se hayan publicado."
        confirmLabel="Descartar y recargar"
        busy={loading || creating || saving}
        onCancel={() => setReloadConfirmOpen(false)}
        onConfirm={() => {
          if (loading || mutationBusyRef.current) return;
          setReloadConfirmOpen(false);
          discardNewPolicyDraft();
          void loadCatalog(undefined, selectedPolicyId);
        }}
      />
    </section>
  );
}
