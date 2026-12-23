import { getFirmaSeguroFullNameIdentityForDraft } from "@/lib/datacredito/firmaseguro-identity-server";
import { FirmaSeguroFullNameIdentityError } from "@/lib/datacredito/firmaseguro-identity";
import { enforceDataCreditoCustomerIdentity } from "@/lib/datacredito/customer-identity";
import "server-only";

import {
  allowsDataCreditoNonProductionProvider,
  getDataCreditoPublicConfig,
} from "@/lib/datacredito";
import {
  getApprovedDataCreditoAssessmentForCredit,
  isDataCreditoAuditConfigured,
} from "@/lib/datacredito/storage";
import {
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT,
  resolveDataCreditoOfferFinancingTerms,
  type DataCreditoPolicyFinancialSettings,
} from "@/lib/datacredito/policy";
import { resolveDataCreditoManualCreditLimit } from "@/lib/datacredito/manual-credit-limits";
import {
  DEFAULT_CREDIT_INSTALLMENTS,
  generateCreditFolio,
  generatePaymentReference,
  resolveActivationFirstPaymentDate,
  resolveCreditEquipmentPlatform,
  normalizeCreditInstallmentLimit,
  normalizeCreditInstallments,
  normalizePaymentFrequency,
  parseCreditInstallmentSelection,
  resolveRequiredInitialPaymentByPlatform,
  sanitizeDeviceValue,
  sanitizeImageDataUrl,
  sanitizeText,
  toNumber,
  validateIphoneInstallmentLimit,
} from "@/lib/credit-factory";
import { validateCreditContactPhones } from "@/lib/credit-contact-phones";
import {
  ARES_COMMERCIAL_AMORTIZATION_VERSION,
  calculateFrenchAmortization,
} from "@/lib/credit-amortization";
import {
  CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE,
  CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_MESSAGE,
  hasCurrentCreditOriginationTerms,
} from "@/lib/credit-current-origination-terms";
import type { createFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { resolveCreditPolicyFinancialSettings } from "@/lib/credit-policy-financial-settings";
import { getEffectiveCreditSettings } from "@/lib/credit-settings";
import {
  findEquipmentCatalogItem,
  findEquipmentCatalogItemById,
} from "@/lib/equipment-catalog";
import type { CreditForFirmaSeguroPdf } from "@/lib/firmaseguro-credit-pdf";

export type DraftPayload = Record<string, unknown>;

export type DraftRow = {
  withdrawalRequestedAt?: Date | null;
  id: number;
  clienteDocumento: string | null;
  estado: string;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  currentStep: number;
  payload: unknown;
  usuarioNombre: string | null;
  usuarioLogin: string | null;
  vendedorNombre: string | null;
  vendedorDocumento: string | null;
  vendedorTelefono: string | null;
  vendedorEmail: string | null;
  sedeNombre: string | null;
  sedeCodigo: string | null;
  sedeAliadoId: number | null;
};

export type DraftDataCreditoOffer = {
  assessmentId: string;
  providerAssessmentStatus: "APROBADO" | "RECHAZADO" | "NO_EVALUADO" | "PENDING";
  authorizationSource?: "DATACREDITO" | "INTERNAL_EXCEPTION";
  authorizationKind?: "MANUAL_SALE";
  creditRiskExceptionId?: string | null;
  policyVersion: number;
  policyRevisionId: string;
  initialPaymentPercentage: number;
  suretyPercentage: number;
  maxFinancedAmount: number;
  installmentCount: number;
  maxInstallmentAmount: number | null;
  usedLegacyFinancingTermsFallback: boolean;
  financialSettings: DataCreditoPolicyFinancialSettings | null;
};

export type BuiltDraftCredit = {
  credit: CreditForFirmaSeguroPdf;
  amortizationPlan: ReturnType<typeof calculateFrenchAmortization>;
  financingParameters: Parameters<
    typeof createFinancingTermsSeal
  >[0]["parametros"];
  firstPaymentDateKey: string;
};

export class CreditValidationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    message: string,
    status = 400,
    code = "FIRMASEGURO_CREDIT_INVALID"
  ) {
    super(message);
    this.name = "CreditValidationError";
    this.status = status;
    this.code = code;
  }
}

function payloadObject(value: unknown): DraftPayload {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as DraftPayload)
    : {};
}

export async function getDraftDataCreditoOffer(
  row: DraftRow,
  payload: DraftPayload,
  platform: "ANDROID" | "IPHONE"
): Promise<DraftDataCreditoOffer | null> {
  const dataCreditoProvider = getDataCreditoPublicConfig();

  if (!dataCreditoProvider.enabled) {
    return null;
  }

  if (!dataCreditoProvider.configured || !isDataCreditoAuditConfigured()) {
    throw new CreditValidationError(
      "La precalificacion de DataCredito esta habilitada, pero su configuracion segura esta incompleta.",
      503
    );
  }

  if (
    process.env.NODE_ENV === "production" &&
    !dataCreditoProvider.productionReady &&
    !allowsDataCreditoNonProductionProvider()
  ) {
    throw new CreditValidationError(
      "El ambiente de certificacion no puede autorizar ventas reales.",
      503
    );
  }

  if (sanitizeText(payload.clienteTipoDocumento) !== "CEDULA_DE_CIUDADANIA") {
    throw new CreditValidationError(
      "La precalificacion actual de DataCredito solo admite cedula de ciudadania.",
      409
    );
  }

  const documentNumber = sanitizeText(payload.clienteDocumento);
  if (!/^\d{3,13}$/.test(documentNumber)) {
    throw new CreditValidationError(
      "La cedula debe contener entre 3 y 13 digitos, sin puntos ni espacios."
    );
  }

  const identity = await enforceDataCreditoCustomerIdentity(payload, { userId: row.usuarioId, sellerId: row.vendedorId, sedeId: row.sedeId, aliadoId: row.sedeAliadoId }, false, undefined, row.id);
  const assessmentMatch = {
    assessmentId: sanitizeText(payload.dataCreditoAssessmentId),
    solicitudId: row.id,
    documentNumber,
    firstSurname: identity?.querySurname || sanitizeText(payload.clientePrimerApellido),
    platform,
    providerEnvironment: dataCreditoProvider.environment,
    userId: row.usuarioId,
    sellerId: row.vendedorId,
    sedeId: row.sedeId,
    aliadoId: row.sedeAliadoId,
  };
  const exceptionId = sanitizeText(payload.creditRiskExceptionId);
  const riskAuthorization = exceptionId
    ? await (await import("@/lib/datacredito/risk-exception")).getCreditRiskAuthorizationForDraft({ ...assessmentMatch, solicitudId: row.id })
    : null;
  const assessment = exceptionId
    ? riskAuthorization?.source === "INTERNAL_EXCEPTION" && riskAuthorization.exceptionId === exceptionId ? riskAuthorization.assessment : null
    : await getApprovedDataCreditoAssessmentForCredit(assessmentMatch);
  const offer = riskAuthorization?.offer || assessment?.offer;

  if (!assessment) {
    throw new CreditValidationError(
      "La precalificacion no esta aprobada, vencio o no coincide con la cedula y el primer apellido consultados para este credito.",
      409,
      "DATACREDITO_ASSESSMENT_INVALID"
    );
  }

  const initialPaymentPercentage = Number(
    offer?.initialPaymentPercentage
  );
  const suretyPercentage = Number(offer?.suretyPercentage);
  const maxFinancedAmount = Number(offer?.maxFinancedAmount);
  const financingTerms = resolveDataCreditoOfferFinancingTerms(
    platform,
    offer
  );
  const validOffer =
    Number.isFinite(initialPaymentPercentage) &&
    initialPaymentPercentage >= 0 &&
    initialPaymentPercentage <= 100 &&
    Number.isFinite(suretyPercentage) &&
    suretyPercentage >= 0 &&
    suretyPercentage <= 100 &&
    Number.isSafeInteger(maxFinancedAmount) &&
    maxFinancedAmount > 0 &&
    maxFinancedAmount <= DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT &&
    Boolean(financingTerms);

  if (!validOffer || !financingTerms) {
    throw new CreditValidationError(
      "La oferta de la precalificacion no es valida. Solicita revision de la politica de puntajes.",
      503
    );
  }

  return {
    assessmentId: assessment.id,
    providerAssessmentStatus: assessment.status,
    ...(riskAuthorization?.source === "INTERNAL_EXCEPTION" ? {
      authorizationSource: "INTERNAL_EXCEPTION" as const,
      ...(riskAuthorization.authorizationKind ? { authorizationKind: riskAuthorization.authorizationKind } : {}),
      creditRiskExceptionId: riskAuthorization.exceptionId,
    } : {}),
    policyVersion: riskAuthorization?.policyVersion ?? assessment.policyVersion,
    policyRevisionId: riskAuthorization?.policyRevisionId || assessment.policyRevisionId,
    initialPaymentPercentage,
    suretyPercentage,
    maxFinancedAmount,
    installmentCount: financingTerms.installmentCount,
    maxInstallmentAmount: financingTerms.maxInstallmentAmount,
    usedLegacyFinancingTermsFallback: financingTerms.usedLegacyFallback,
    financialSettings: offer?.financialSettings || null,
  };
}

export async function buildDraftCredit(
  row: DraftRow,
  options: { requireFirmaSeguroIdentity?: boolean } = {}
): Promise<BuiltDraftCredit> {
  // Identity recovery may fill canonical fields. Keep the persisted source
  // immutable: the dispatch ledger compares it with the locked database row.
  const payload = { ...payloadObject(row.payload) };
  const dataCreditoIdentity = await enforceDataCreditoCustomerIdentity(payload, { userId: row.usuarioId, sellerId: row.vendedorId, sedeId: row.sedeId, aliadoId: row.sedeAliadoId }, false, undefined, row.id);
  let firmaSeguroIdentity: Awaited<ReturnType<typeof getFirmaSeguroFullNameIdentityForDraft>> | null = null;
  if (options.requireFirmaSeguroIdentity && dataCreditoIdentity) {
    try {
      firmaSeguroIdentity = await getFirmaSeguroFullNameIdentityForDraft({
        fullName: dataCreditoIdentity.effective.fullName,
        documentNumber: sanitizeText(payload.clienteDocumento),
        validationId: Number(payload.veriffValidationId), draftId: row.id,
      });
    } catch (error) {
      if (error instanceof FirmaSeguroFullNameIdentityError) throw new CreditValidationError(error.message, error.status, error.code);
      throw error;
    }
  }
  const clientePrimerNombre = sanitizeText(payload.clientePrimerNombre);
  const clientePrimerApellido = sanitizeText(payload.clientePrimerApellido);
  const clienteNombre =
    sanitizeText(payload.clienteNombre) ||
    [clientePrimerNombre, clientePrimerApellido].filter(Boolean).join(" ");
  const clienteDocumento = sanitizeText(payload.clienteDocumento);
  const clienteTelefono = sanitizeText(payload.clienteTelefono);
  const referenciaFamiliar1Telefono = sanitizeText(
    payload.referenciaFamiliar1Telefono
  );
  const referenciaFamiliar2Telefono = sanitizeText(
    payload.referenciaFamiliar2Telefono
  );
  const clienteCorreo = sanitizeText(payload.clienteCorreo);
  const clienteDireccion = sanitizeText(payload.clienteDireccion);
  const equipoMarca = sanitizeText(payload.equipoMarca);
  const equipoModelo = sanitizeText(payload.equipoModelo);
  const contactPhoneValidation = validateCreditContactPhones({
    clienteTelefono,
    referenciaFamiliar1Telefono,
    referenciaFamiliar2Telefono,
  });
  if (!contactPhoneValidation.ok) {
    throw new CreditValidationError(contactPhoneValidation.message);
  }
  const contratoFotoDataUrl = sanitizeImageDataUrl(
    payload.contratoSelfieDataUrl || payload.contratoFotoDataUrl
  );
  const contratoCedulaFrenteDataUrl = sanitizeImageDataUrl(
    payload.contratoCedulaFrenteDataUrl || payload.cedulaFrenteDataUrl
  );
  const contratoCedulaRespaldoDataUrl = sanitizeImageDataUrl(
    payload.contratoCedulaRespaldoDataUrl || payload.cedulaRespaldoDataUrl
  );
  const referenciaEquipo =
    sanitizeText(payload.referenciaEquipo) ||
    [equipoMarca, equipoModelo].filter(Boolean).join(" ");
  const imei = sanitizeDeviceValue(payload.imei || payload.deviceUid)
    .replace(/\D/g, "");
  if (!/^\d{15}$/.test(imei)) {
    throw new CreditValidationError(
      "El IMEI debe tener exactamente 15 numeros antes de enviar a FirmaSeguro.",
      400,
      "FIRMASEGURO_IMEI_INVALID"
    );
  }
  const rawEquipmentCatalogId = payload.equipoCatalogoId;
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
    throw new CreditValidationError(
      "El identificador del equipo de catalogo es invalido."
    );
  }

  const catalogItem = equipoCatalogoId
    ? await findEquipmentCatalogItemById(equipoCatalogoId)
    : equipoMarca && equipoModelo
      ? await findEquipmentCatalogItem({ marca: equipoMarca, modelo: equipoModelo })
      : null;
  const platformResolution = resolveCreditEquipmentPlatform({
    requestedPlatform: payload.plataformaDispositivo,
    equipoMarca,
    equipoModelo,
    catalogItemId: equipoCatalogoId,
    catalogItem,
  });

  if (!platformResolution.ok) {
    throw new CreditValidationError(platformResolution.message);
  }

  const plataformaDispositivo = platformResolution.platform;
  const valorEquipoTotalInput = toNumber(payload.valorEquipoTotal);
  const precioBaseVentaCatalogo = catalogItem?.activo
    ? catalogItem.precioBaseVenta
    : null;
  const effectiveCreditSettings = await getEffectiveCreditSettings(
    undefined,
    plataformaDispositivo
  );
  const dataCreditoOffer = await getDraftDataCreditoOffer(
    row,
    payload,
    plataformaDispositivo
  );
  const dataCreditoCreditLimit = dataCreditoOffer
    ? dataCreditoOffer.authorizationSource === "INTERNAL_EXCEPTION"
      ? { source: "POLICY" as const, policyMaxFinancedAmount: dataCreditoOffer.maxFinancedAmount,
          maxFinancedAmount: dataCreditoOffer.maxFinancedAmount, manualLimit: null }
      : await resolveDataCreditoManualCreditLimit({
        documento: clienteDocumento,
        policyMaxFinancedAmount: dataCreditoOffer.maxFinancedAmount,
      })
    : null;
  const dataCreditoMaxFinancedAmount =
    dataCreditoCreditLimit?.maxFinancedAmount || 0;
  const creditSettings = dataCreditoOffer
    ? {
        ...effectiveCreditSettings.globalSettings,
        cuotaInicialPorcentaje: dataCreditoOffer.initialPaymentPercentage,
        fianzaPorcentaje: dataCreditoOffer.suretyPercentage,
      }
    : effectiveCreditSettings.globalSettings;
  const initialPaymentBreakdown = resolveRequiredInitialPaymentByPlatform({
    valorTotalEquipo: valorEquipoTotalInput,
    precioBaseVenta: precioBaseVentaCatalogo,
    initialPaymentPercentage: creditSettings.cuotaInicialPorcentaje,
    platform: plataformaDispositivo,
    iphoneMaxFinancedAmount: creditSettings.iphoneTopeFinanciado,
    maxFinancedAmount: dataCreditoOffer
      ? dataCreditoMaxFinancedAmount
      : undefined,
  });
  const cuotaInicialMinima =
    initialPaymentBreakdown.requiredInitialPayment;
  const cuotaInicialInput = toNumber(payload.cuotaInicial);
  const cuotaInicial =
    cuotaInicialInput > 0
      ? Math.max(cuotaInicialMinima, cuotaInicialInput)
      : cuotaInicialMinima;
  const selectedDataCreditoInstallmentCount = dataCreditoOffer
    ? parseCreditInstallmentSelection(
        payload.plazoMeses,
        dataCreditoOffer.installmentCount
      )
    : null;
  if (dataCreditoOffer && selectedDataCreditoInstallmentCount === null) {
    throw new CreditValidationError(
      `El número de cuotas debe ser un entero entre 1 y ${dataCreditoOffer.installmentCount}.`
    );
  }
  const plazoMeses = dataCreditoOffer
    ? selectedDataCreditoInstallmentCount!
    : normalizeCreditInstallments(
        toNumber(payload.plazoMeses),
        creditSettings.plazoCuotas || DEFAULT_CREDIT_INSTALLMENTS,
        normalizeCreditInstallmentLimit(creditSettings.plazoMaximoCuotas)
      );
  const resolvedPolicyFinancialSettings =
    resolveCreditPolicyFinancialSettings({
      globalSettings: effectiveCreditSettings.globalSettings,
      policyFinancialSettings: dataCreditoOffer?.financialSettings,
      legacyOfferSuretyPercentage:
        dataCreditoOffer?.suretyPercentage ?? null,
      numeroCuotas: plazoMeses,
    });
  // getApprovedDataCreditoAssessmentForCredit verifies this draft's persisted
  // binding, identity, ownership, validity and unused approval. POLITICA is only
  // returned after validating its complete server-stored financial snapshot.
  const hasApprovedDraftFinancialSnapshot = Boolean(
    dataCreditoOffer &&
    dataCreditoOffer.authorizationSource !== "INTERNAL_EXCEPTION" &&
    resolvedPolicyFinancialSettings.fianzaSource === "POLITICA"
  );
  if (dataCreditoOffer && dataCreditoOffer.authorizationSource !== "INTERNAL_EXCEPTION" &&
      !hasApprovedDraftFinancialSnapshot) {
    throw new CreditValidationError(
      "La aprobación no conserva todas las condiciones financieras originales. Solicita revisión de la oferta original antes de continuar.",
      409,
      "DATACREDITO_FINANCIAL_SNAPSHOT_REQUIRED"
    );
  }
  if (!hasApprovedDraftFinancialSnapshot && !hasCurrentCreditOriginationTerms(resolvedPolicyFinancialSettings)) {
    throw new CreditValidationError(
      CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_MESSAGE,
      409,
      CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE
    );
  }
  const frecuenciaPago = normalizePaymentFrequency(
    resolvedPolicyFinancialSettings.frecuenciaPago
  );
  const fechaCredito = new Date();
  const firstPaymentResolution = resolveActivationFirstPaymentDate({
    frequency: frecuenciaPago,
    activatedAt: fechaCredito,
  });
  const fechaPrimerPago = firstPaymentResolution.date;
  const amortizationPlan = calculateFrenchAmortization({
    calculoVersion: resolvedPolicyFinancialSettings.calculoVersion,
    tasaPeriodoDecimales:
      resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
    redondeoComercial:
      resolvedPolicyFinancialSettings.redondeoComercial,
    valorVenta: valorEquipoTotalInput,
    cuotaInicial,
    numeroCuotas: plazoMeses,
    tasaInteresEa: resolvedPolicyFinancialSettings.tasaInteresEa,
    fianzaCuotaPorcentaje:
      resolvedPolicyFinancialSettings.fianzaCuotaPorcentaje,
    seguroCuotaPorcentaje:
      resolvedPolicyFinancialSettings.seguroCuotaPorcentaje,
    frecuenciaPago,
    fechaPrimerPago,
  });
  const financialPlan = {
    montoCreditoTotal:
      Math.round(amortizationPlan.montoTotal * 100) / 100,
    valorCuota: amortizationPlan.cuotaCobro,
    cuotaComercial: amortizationPlan.cuotaComercial,
    valorFianza:
      Math.round(amortizationPlan.valorFianzaTotal * 100) / 100,
  };
  const financingParameters: BuiltDraftCredit["financingParameters"] = {
    fianzaTotalPorcentaje:
      resolvedPolicyFinancialSettings.fianzaTotalPorcentaje,
    fianzaModalidad:
      resolvedPolicyFinancialSettings.fianzaModalidad,
    fianzaFuente: resolvedPolicyFinancialSettings.fianzaSource,
    tasaPeriodoDecimales:
      resolvedPolicyFinancialSettings.tasaPeriodoDecimales,
    redondeoComercial:
      resolvedPolicyFinancialSettings.redondeoComercial,
    policyVersion: dataCreditoOffer?.policyVersion || null,
    policyRevisionId:
      dataCreditoOffer?.policyRevisionId || null,
  };
  const iphoneInstallmentLimit = validateIphoneInstallmentLimit({
    platform: plataformaDispositivo,
    valorCuota: amortizationPlan.cuotaCobro,
    enforceFactoryRange: true,
    iphoneMaxInstallmentValue: dataCreditoOffer
      ? dataCreditoOffer.maxInstallmentAmount
      : creditSettings.iphoneTopeCuota,
  });

  if (iphoneInstallmentLimit.outsideRange) {
    throw new CreditValidationError(iphoneInstallmentLimit.message);
  }

  const folio = sanitizeText(payload.firmaSeguroDraftFolio) || generateCreditFolio();
  const referenciaPago = generatePaymentReference(folio, clienteDocumento);

  return {
    credit: {
      folio,
    contratoSnapshot: {
      borradorId: row.id,
      origen: "BORRADOR_FIRMASEGURO",
      ...(dataCreditoOffer?.authorizationSource === "INTERNAL_EXCEPTION" ? { creditAuthorization: {
        source: "INTERNAL_EXCEPTION", exceptionId: dataCreditoOffer.creditRiskExceptionId,
        ...(dataCreditoOffer.authorizationKind ? { authorizationKind: dataCreditoOffer.authorizationKind } : {}),
        assessmentId: dataCreditoOffer.assessmentId, providerStatus: dataCreditoOffer.providerAssessmentStatus,
        policyVersion: dataCreditoOffer.policyVersion, policyRevisionId: dataCreditoOffer.policyRevisionId,
        offer: dataCreditoOffer,
      } } : {}),
      dataCreditoIdentity,
      ...(firmaSeguroIdentity ? { firmaSeguroIdentity, firmaSeguroContractNameVersion: 1 } : {}),
      ...(amortizationPlan.version === ARES_COMMERCIAL_AMORTIZATION_VERSION
        ? {
            financiero: {
              calculoVersion: amortizationPlan.version,
              cuotaPactada: amortizationPlan.cuotaCobro,
              cuotaTotalExacta: amortizationPlan.cuotaTotal,
              cuotaComercial: amortizationPlan.cuotaComercial,
              totalPagarExacto: amortizationPlan.montoTotalExacto,
              descuentoRedondeo: amortizationPlan.descuentoRedondeo,
            },
          }
        : {}),
      dataCredito: dataCreditoOffer
        ? {
            assessmentId: dataCreditoOffer.assessmentId,
            ...(dataCreditoOffer.authorizationSource === "INTERNAL_EXCEPTION" ? {
              authorizationSource: "INTERNAL_EXCEPTION", creditRiskExceptionId: dataCreditoOffer.creditRiskExceptionId,
              ...(dataCreditoOffer.authorizationKind ? { authorizationKind: dataCreditoOffer.authorizationKind } : {}),
              providerStatus: dataCreditoOffer.providerAssessmentStatus,
            } : {}),
            policyVersion: dataCreditoOffer.policyVersion,
            policyRevisionId: dataCreditoOffer.policyRevisionId,
            policyMaxFinancedAmount: dataCreditoOffer.maxFinancedAmount,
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
              dataCreditoMaxFinancedAmount,
            initialPaymentCalculationVersion: "BALANCE_LIMIT_V2",
            platformInitialPayment:
              initialPaymentBreakdown.platformInitialPayment,
            dataCreditoInitialPayment:
              initialPaymentBreakdown.dataCreditoInitialPayment,
            dataCreditoInitialPaymentAdjustment:
              initialPaymentBreakdown.dataCreditoInitialPaymentAdjustment,
            installmentCount: dataCreditoOffer.installmentCount,
            maxInstallmentCount: dataCreditoOffer.installmentCount,
            selectedInstallmentCount: plazoMeses,
            maxInstallmentAmount: dataCreditoOffer.maxInstallmentAmount,
            usedLegacyFinancingTermsFallback:
              dataCreditoOffer.usedLegacyFinancingTermsFallback,
            documentExceptionId: null,
          }
        : null,
    },
    clienteTipoDocumento: sanitizeText(payload.clienteTipoDocumento) || null,
    clienteNombre,
    clientePrimerNombre,
    clientePrimerApellido,
    clienteDocumento,
    clienteTelefono,
    clienteCorreo,
    clienteDireccion,
    referenciaEquipo,
    equipoMarca,
    equipoModelo,
    imei,
    deviceUid: imei,
    valorEquipoTotal: valorEquipoTotalInput,
    montoCredito: financialPlan.montoCreditoTotal,
    cuotaInicial,
    valorCuota: financialPlan.valorCuota,
    valorCuotaComercial: financialPlan.cuotaComercial,
    calculoVersion: amortizationPlan.version,
    cuotaTotalExacta: amortizationPlan.cuotaTotal,
    ...(amortizationPlan.version === ARES_COMMERCIAL_AMORTIZATION_VERSION
      ? { descuentoRedondeo: amortizationPlan.descuentoRedondeo }
      : {}),
    tasaInteresEa: amortizationPlan.tasaInteresEa,
    tasaPeriodo: amortizationPlan.tasaPeriodo,
    fianzaCuotaPorcentaje: amortizationPlan.fianzaCuotaPorcentaje,
    fianzaTotalPorcentaje:
      resolvedPolicyFinancialSettings.fianzaTotalPorcentaje,
    fianzaModalidad:
      resolvedPolicyFinancialSettings.fianzaModalidad,
    seguroCuotaPorcentaje: amortizationPlan.seguroCuotaPorcentaje,
    redondeoComercialModo:
      resolvedPolicyFinancialSettings.redondeoComercial.modo,
    redondeoComercialMultiplo:
      resolvedPolicyFinancialSettings.redondeoComercial.multiplo,
    valorSeguro: amortizationPlan.valorSeguroTotal,
    plazoMeses,
    frecuenciaPago,
    fechaPrimerPago,
    fechaCredito,
    referenciaPago,
    valorFianza: financialPlan.valorFianza,
    contratoIp: sanitizeText(payload.contratoIp) || null,
    contratoFotoDataUrl,
    contratoSelfieDataUrl: contratoFotoDataUrl,
    contratoCedulaFrenteDataUrl,
    contratoCedulaRespaldoDataUrl,
    usuario: {
      nombre: row.usuarioNombre || "Usuario FINSER PAY",
      usuario: row.usuarioLogin || null,
    },
    vendedor: row.vendedorId
      ? {
          nombre: row.vendedorNombre,
          documento: row.vendedorDocumento,
          telefono: row.vendedorTelefono,
          email: row.vendedorEmail,
        }
      : null,
      sede: {
        nombre: row.sedeNombre || "Sede",
        codigo: row.sedeCodigo,
        aliadoId: row.sedeAliadoId,
      },
    },
    amortizationPlan,
    financingParameters,
    firstPaymentDateKey: firstPaymentResolution.dateKey,
  };
}
