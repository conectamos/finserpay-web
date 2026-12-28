import { createHash } from "node:crypto";
import { readSignedCreditAuthorizationChecklist, type CreditAuthorizationChecklist } from "@/lib/credit-authorizations";
import {
  ARES_COMMERCIAL_AMORTIZATION_VERSION,
  type FrenchAmortizationResult,
} from "@/lib/credit-amortization";

export const FINANCING_TERMS_SEAL_VERSION = "FINANCIACION_FIRMADA_V2";

export type FinancingTermsSnapshot = {
  folio: string;
  documento: string;
  tipoDocumento: string;
  clienteNombre: string;
  clienteTelefono: string;
  clienteCorreo: string;
  clienteDireccion: string;
  equipoMarca: string;
  equipoModelo: string;
  referenciaEquipo: string;
  imei: string;
  calculoVersion: string;
  valorVenta: string;
  cuotaInicial: string;
  valorFinanciado: string;
  numeroCuotas: number;
  frecuenciaPago: string;
  fechaPrimerPago: string;
  tasaInteresEa: string;
  tasaPeriodo: string;
  fianzaCuotaPorcentaje: string;
  fianzaTotalPorcentaje: string;
  fianzaModalidad: "TOTAL_CREDITO" | "POR_CUOTA";
  fianzaFuente: string;
  seguroCuotaPorcentaje: string;
  tasaPeriodoDecimales: number;
  redondeoComercialModo: "REDONDEO" | "PISO";
  redondeoComercialMultiplo: number;
  policyVersion: number | null;
  policyRevisionId: string;
  cuotaCreditoExacta: string;
  cuotaFianzaExacta: string;
  cuotaSeguroExacta: string;
  cuotaTotalExacta: string;
  cuotaComercial: string;
  totalPagar: string;
  /** Solo V2: no incorporar estas llaves a snapshots historicos V1. */
  cuotaPactada?: string;
  totalPagarExacto?: string;
  descuentoRedondeo?: string;
  /** Absent on historical signed folios issued before the versioned checklist. */
  autorizacionesTitular?: CreditAuthorizationChecklist;
};

export type FinancingTermsSeal = {
  version: typeof FINANCING_TERMS_SEAL_VERSION;
  checksum: string;
  snapshot: FinancingTermsSnapshot;
};

function money(value: number) {
  return Number(value).toFixed(6);
}

function rate(value: number) {
  return Number(value).toFixed(12);
}

function normalizedDocument(value: unknown) {
  return String(value ?? "").replace(/\s+/g, "").toUpperCase();
}

function normalizedText(value: unknown) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
}

function normalizedEmail(value: unknown) {
  return String(value ?? "").trim().toLowerCase();
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }

  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function checksum(snapshot: FinancingTermsSnapshot) {
  return createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
}

export function createFinancingTermsSeal(input: {
  folio: string;
  documento: string;
  autorizacionesTitular?: CreditAuthorizationChecklist;
  contrato: {
    tipoDocumento: string;
    clienteNombre: string;
    clienteTelefono: string;
    clienteCorreo: string;
    clienteDireccion: string;
    equipoMarca: string;
    equipoModelo: string;
    referenciaEquipo: string;
    imei: string;
  };
  amortizacion: FrenchAmortizationResult;
  parametros: {
    fianzaTotalPorcentaje: number | null;
    fianzaModalidad: "TOTAL_CREDITO" | "POR_CUOTA";
    fianzaFuente: string;
    tasaPeriodoDecimales: number;
    redondeoComercial: {
      modo: "REDONDEO" | "PISO";
      multiplo: number;
    };
    policyVersion?: number | null;
    policyRevisionId?: string | null;
  };
}): FinancingTermsSeal {
  const plan = input.amortizacion;
  const authorizations = readSignedCreditAuthorizationChecklist(input.autorizacionesTitular);
  if (input.autorizacionesTitular !== undefined && !authorizations) {
    throw new Error("CREDIT_AUTHORIZATIONS_INVALID");
  }
  const snapshot: FinancingTermsSnapshot = {
    folio: String(input.folio || "").trim(),
    documento: normalizedDocument(input.documento),
    tipoDocumento: normalizedText(input.contrato.tipoDocumento),
    clienteNombre: normalizedText(input.contrato.clienteNombre),
    clienteTelefono: normalizedDocument(input.contrato.clienteTelefono),
    clienteCorreo: normalizedEmail(input.contrato.clienteCorreo),
    clienteDireccion: normalizedText(input.contrato.clienteDireccion),
    equipoMarca: normalizedText(input.contrato.equipoMarca),
    equipoModelo: normalizedText(input.contrato.equipoModelo),
    referenciaEquipo: normalizedText(input.contrato.referenciaEquipo),
    imei: normalizedDocument(input.contrato.imei),
    calculoVersion: plan.version,
    valorVenta: money(plan.valorVenta),
    cuotaInicial: money(plan.cuotaInicial),
    valorFinanciado: money(plan.valorFinanciado),
    numeroCuotas: plan.numeroCuotas,
    frecuenciaPago: plan.frecuenciaPago,
    fechaPrimerPago: plan.cuotas[0]?.fechaVencimiento || "",
    tasaInteresEa: rate(plan.tasaInteresEa),
    tasaPeriodo: rate(plan.tasaPeriodo),
    fianzaCuotaPorcentaje: rate(plan.fianzaCuotaPorcentaje),
    fianzaTotalPorcentaje: rate(
      input.parametros.fianzaTotalPorcentaje ??
        plan.fianzaCuotaPorcentaje * plan.numeroCuotas
    ),
    fianzaModalidad: input.parametros.fianzaModalidad,
    fianzaFuente: normalizedText(input.parametros.fianzaFuente),
    seguroCuotaPorcentaje: rate(plan.seguroCuotaPorcentaje),
    tasaPeriodoDecimales: input.parametros.tasaPeriodoDecimales,
    redondeoComercialModo: input.parametros.redondeoComercial.modo,
    redondeoComercialMultiplo:
      input.parametros.redondeoComercial.multiplo,
    policyVersion: input.parametros.policyVersion ?? null,
    policyRevisionId: String(
      input.parametros.policyRevisionId || ""
    ).trim(),
    cuotaCreditoExacta: money(plan.cuotaCredito),
    cuotaFianzaExacta: money(plan.cuotaFianza),
    cuotaSeguroExacta: money(plan.cuotaSeguro),
    cuotaTotalExacta: money(plan.cuotaTotal),
    cuotaComercial: money(plan.cuotaComercial),
    totalPagar: money(plan.montoTotal),
    ...(authorizations ? { autorizacionesTitular: authorizations } : {}),
    ...(plan.version === ARES_COMMERCIAL_AMORTIZATION_VERSION
      ? {
          cuotaPactada: money(plan.cuotaCobro),
          totalPagarExacto: money(plan.montoTotalExacto),
          descuentoRedondeo: money(plan.descuentoRedondeo),
        }
      : {}),
  };

  return {
    version: FINANCING_TERMS_SEAL_VERSION,
    checksum: checksum(snapshot),
    snapshot,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function readFinancingTermsSeal(value: unknown): FinancingTermsSeal | null {
  if (!isRecord(value) || value.version !== FINANCING_TERMS_SEAL_VERSION) {
    return null;
  }

  if (typeof value.checksum !== "string" || !isRecord(value.snapshot)) {
    return null;
  }

  const snapshot = value.snapshot as FinancingTermsSnapshot;
  if (checksum(snapshot) !== value.checksum) {
    return null;
  }
  if (snapshot.autorizacionesTitular !== undefined &&
      !readSignedCreditAuthorizationChecklist(snapshot.autorizacionesTitular)) return null;

  return value as FinancingTermsSeal;
}

/** Keep every signed financial field while updating only contract identity fields. */
export function resealFinancingTermsIdentity(
  source: FinancingTermsSeal,
  changes: Pick<FinancingTermsSnapshot,
    "folio" | "clienteTelefono" | "clienteCorreo" | "imei"> &
    Partial<Pick<FinancingTermsSnapshot, "clienteNombre" | "clienteDireccion">>
): FinancingTermsSeal {
  const trusted = readFinancingTermsSeal(source);
  if (!trusted) throw new Error("FIRMASEGURO_SOURCE_SEAL_INVALID");
  const snapshot: FinancingTermsSnapshot = {
    ...trusted.snapshot,
    folio: String(changes.folio || "").trim(),
    clienteNombre: changes.clienteNombre === undefined
      ? trusted.snapshot.clienteNombre
      : normalizedText(changes.clienteNombre),
    clienteTelefono: normalizedDocument(changes.clienteTelefono),
    clienteCorreo: normalizedEmail(changes.clienteCorreo),
    clienteDireccion: changes.clienteDireccion === undefined
      ? trusted.snapshot.clienteDireccion
      : normalizedText(changes.clienteDireccion),
    imei: normalizedDocument(changes.imei),
  };
  return { version: FINANCING_TERMS_SEAL_VERSION, checksum: checksum(snapshot), snapshot };
}

export function financingTermsSealsMatch(
  storedValue: unknown,
  current: FinancingTermsSeal
) {
  const stored = readFinancingTermsSeal(storedValue);
  return Boolean(stored && stored.checksum === current.checksum);
}
