export const SOLICITUD_EXPIRATION_DAYS = 15;

export const SOLICITUD_STATES = [
  "PROCESO",
  "APROBADA",
  "RECHAZADA",
  "CANCELADA",
  "ERROR_TECNICO",
] as const;

export type SolicitudState = (typeof SOLICITUD_STATES)[number];

export const SOLICITUD_STAGE_STATES = [
  "CONSULTA_PENDIENTE",
  "VALIDACION_FACIAL",
  "CONTRATOS",
  "LISTA_PARA_ENTREGA",
  "ENTREGADA",
] as const;

export type SolicitudStage = (typeof SOLICITUD_STAGE_STATES)[number];
export type SolicitudFilterState = SolicitudState | SolicitudStage;

export const SOLICITUD_FILTER_STATES = [
  ...SOLICITUD_STATES,
  ...SOLICITUD_STAGE_STATES,
] as const;

export const SOLICITUD_STATE_LABELS: Record<
  SolicitudState | SolicitudStage,
  string
> = {
  PROCESO: "Proceso",
  CONSULTA_PENDIENTE: "Consulta pendiente",
  APROBADA: "Aprobada",
  RECHAZADA: "Rechazada",
  VALIDACION_FACIAL: "Validación facial",
  CONTRATOS: "Contratos",
  LISTA_PARA_ENTREGA: "Lista para entrega",
  ENTREGADA: "Entregada",
  CANCELADA: "Cancelada",
  ERROR_TECNICO: "Error técnico",
};

export function isSolicitudVisibleOnWall(
  state: SolicitudState | SolicitudStage,
  requestedState: SolicitudFilterState | "" = ""
) {
  return state !== "CANCELADA" || requestedState === "CANCELADA";
}

export type SolicitudViewer = {
  kind: "CENTRAL_ADMIN" | "APPROVAL_ANALYST" | "ALLY_ADMIN" | "SUPERVISOR" | "SELLER";
  userId: number;
  aliadoId: number | null;
  sedeId: number | null;
  vendedorId: number | null;
};

export type SolicitudOwnership = {
  aliadoId: number | null;
  sedeId: number | null;
  vendedorId: number | null;
  usuarioId?: number | null;
};

export type SolicitudSignals = {
  source: "DRAFT" | "CREDIT";
  draftState?: string | null;
  closedReason?: string | null;
  currentStep?: number | null;
  dataCreditoStatus?: string | null;
  dataCreditoErrorCode?: string | null;
  creditRiskExceptionAuthorized?: boolean;
  creditRejectedCaseAuthorized?: boolean;
  manualSaleAuthorized?: boolean;
  manualSaleAuthorizationId?: string | null;
  solicitudId?: number;
  dataCreditoAssessmentId?: string | null;
  aucoPhase?: string | null;
  veriffStatus?: string | null;
  firmaStatus?: string | null;
  firmaLastError?: string | null;
  creditState?: string | null;
};

export type SolicitudAction =
  | "VER_DETALLE"
  | "ABRIR_SOLICITUD"
  | "ABRIR_FABRICA"
  | "CAMBIO_GARANTIA"
  | SolicitudWithdrawalAction;

export type SolicitudWithdrawalAction =
  | "DESISTIR"
  | "SOLICITAR_DESISTIMIENTO"
  | "DESISTIR_EXCEPCIONAL";

export type SolicitudWithdrawalAuditEntry = {
  action: "REQUESTED" | "WITHDRAWN";
  actorId: number;
  actorName: string | null;
  reason: string;
  createdAt: string | null;
  aucoState: string;
  billableConsumption: "NO_KNOWN_CREATION" | "PROVIDER_PROCESS_EXISTS" | "PENDING_RECONCILIATION";
};

export const SOLICITUD_WITHDRAWAL_REASON_MAX = 500;

export const SOLICITUD_WITHDRAWAL_LABELS = {
  DESISTIR: "Desistir solicitud",
  SOLICITAR_DESISTIMIENTO: "Solicitar desistimiento",
  DESISTIR_EXCEPCIONAL: "Desistir por excepción",
} satisfies Record<SolicitudWithdrawalAction, string>;

export function isSolicitudWithdrawalAction(action: string): action is SolicitudWithdrawalAction {
  return Object.hasOwn(SOLICITUD_WITHDRAWAL_LABELS, action);
}

export function solicitudWithdrawalAction(actions: SolicitudAction[]) {
  return actions.find(isSolicitudWithdrawalAction);
}

export type SolicitudFilters = {
  q: string;
  desde: string;
  hasta: string;
  aliadoId: number | null;
  sedeId: number | null;
  asesorId: number | null;
  plataforma: string;
  estado: SolicitudFilterState | "";
  page: number;
  pageSize: number;
  id: string;
};

type FilterSource = URLSearchParams | Record<string, unknown>;

function readFilter(source: FilterSource, key: string) {
  const value = source instanceof URLSearchParams ? source.get(key) : source[key];
  return Array.isArray(value) ? value[0] : value;
}

function compactText(value: unknown, maxLength: number) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export type SolicitudCanonicalMutationCode =
  | "SOLICITUD_DOCUMENTO_INMUTABLE"
  | "SOLICITUD_APELLIDO_INMUTABLE"
  | "SOLICITUD_DATACREDITO_INMUTABLE"
  | "SOLICITUD_IMEI_INMUTABLE"
  | "SOLICITUD_CORRECCION_IDENTIDAD_PENDIENTE"
  | "SOLICITUD_CORRECCION_FINANCIERA_PENDIENTE"
  | "SOLICITUD_FIRMA_IMEI_PENDIENTE"
  | "SOLICITUD_EVIDENCIA_IMEI_ANTERIOR"
  | "SOLICITUD_ENVIO_FIRMA_PENDIENTE"
  | "SOLICITUD_TERMINOS_FIRMADOS_INMUTABLE";

export class SolicitudCanonicalMutationError extends Error {
  readonly status = 409;
  readonly code: SolicitudCanonicalMutationCode;

  constructor(code: SolicitudCanonicalMutationCode) {
    super(
      code === "SOLICITUD_DOCUMENTO_INMUTABLE"
        ? "La cedula de una solicitud consultada no se puede cambiar."
        : code === "SOLICITUD_APELLIDO_INMUTABLE"
          ? "El primer apellido usado en la consulta de DataCredito no se puede cambiar."
          : code === "SOLICITUD_DATACREDITO_INMUTABLE"
            ? "La consulta de DataCredito asociada a la solicitud no se puede cambiar."
            : code === "SOLICITUD_IMEI_INMUTABLE"
              ? "El IMEI no se puede cambiar después de iniciar la firma del contrato."
              : code === "SOLICITUD_CORRECCION_IDENTIDAD_PENDIENTE"
                ? "Existe una corrección de identidad pendiente de nueva firma. Actualiza la solicitud antes de continuar."
              : code === "SOLICITUD_CORRECCION_FINANCIERA_PENDIENTE"
                ? "Existe una corrección de valores pendiente de nueva firma. Actualiza la solicitud antes de continuar."
              : code === "SOLICITUD_FIRMA_IMEI_PENDIENTE"
                ? "La nueva firma del contrato con el IMEI corregido sigue pendiente. Espera su aprobación antes de cargar la remisión y las fotos de entrega."
              : code === "SOLICITUD_EVIDENCIA_IMEI_ANTERIOR"
                ? "La remisión o la foto de entrega pertenece a una versión anterior. Vuelve a cargar las fotos del equipo corregido."
              : code === "SOLICITUD_ENVIO_FIRMA_PENDIENTE"
                ? "Existe un envío de firma pendiente de confirmación. Consulta su estado sin cambiar los datos ni crear otro envío."
              : "Los datos incluidos en el contrato no se pueden cambiar después de enviarlo a firma."
    );
    this.code = code;
    this.name = "SolicitudCanonicalMutationError";
  }
}

/** The draft IMEI becomes immutable only after a contract dispatch was started. */
export function isSolicitudImeiChangeBlocked(input: {
  storedImei: string;
  incomingImeis: string[];
  signatureStarted: boolean;
}) {
  if (!input.signatureStarted || !/^\d{15}$/.test(input.storedImei)) {
    return false;
  }
  return input.incomingImeis.some(
    (candidate) => /^\d{15}$/.test(candidate) && candidate !== input.storedImei,
  );
}

const SOLICITUD_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonicalSolicitudUuid(value: unknown) {
  const uuid = compactText(value, 80);
  return SOLICITUD_UUID_PATTERN.test(uuid) ? uuid : null;
}

export function canonicalSolicitudDocumentKey(value: unknown) {
  const text = compactText(value, 80);
  const digits = text.replace(/\D/g, "").slice(0, 40);
  return digits || text.toUpperCase();
}

const SOLICITUD_RELEASE_REASONS = new Set([
  "DESISTIDA",
  "DESISTIDO",
  "EXPIRADA_15_DIAS",
  "EXPIRADA",
  "DUPLICADA",
]);

const CANCELLED_CREDIT_STATES = new Set([
  "ANULADO",
  "ANULADA",
  "CANCELADO",
  "CANCELADA",
]);

export function isSolicitudIdentityReleased(input: {
  source: "DRAFT" | "CREDIT";
  draftState?: string | null;
  closedReason?: string | null;
}) {
  if (input.source !== "DRAFT") return false;
  const draftState = compactText(input.draftState, 40).toUpperCase();
  const closedReason = compactText(input.closedReason, 80).toUpperCase();
  return draftState === "CERRADO" && SOLICITUD_RELEASE_REASONS.has(closedReason);
}

export type SolicitudCanonicalCandidate = {
  source: "DRAFT" | "CREDIT";
  entityId: number;
  clienteDocumento?: string | null;
  currentStep?: number | null;
  createdAt?: Date | string | null;
  finalizedAt?: Date | string | null;
  canonicalCreditCreatedAt?: Date | string | null;
  rawState?: string | null;
  closedReason?: string | null;
};

function canonicalCandidateTimestamp(value: Date | string | null | undefined) {
  if (!value) return Number.NEGATIVE_INFINITY;
  const timestamp = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

export function compareActiveSolicitudDraftPriority(
  left: SolicitudCanonicalCandidate,
  right: SolicitudCanonicalCandidate
) {
  const leftStep = Math.max(1, Number(left.currentStep) || 1);
  const rightStep = Math.max(1, Number(right.currentStep) || 1);
  if (leftStep !== rightStep) return leftStep - rightStep;

  const leftTimestamp = canonicalCandidateTimestamp(left.createdAt);
  const rightTimestamp = canonicalCandidateTimestamp(right.createdAt);
  if (leftTimestamp !== rightTimestamp) return leftTimestamp > rightTimestamp ? 1 : -1;
  return left.entityId - right.entityId;
}

function canonicalCandidateRank(
  item: SolicitudCanonicalCandidate,
  latestCreditCreatedAt = Number.NEGATIVE_INFINITY
) {
  if (item.source === "CREDIT") {
    return CANCELLED_CREDIT_STATES.has(normalized(item.rawState)) ? 1 : 3;
  }
  // A later sale has its own request, even when the wall also contains a
  // historical credit for the same customer. Never revive an older draft.
  const createdAt = canonicalCandidateTimestamp(item.createdAt);
  const released = isSolicitudIdentityReleased({
    source: item.source,
    draftState: item.rawState,
    closedReason: item.closedReason,
  });
  if (
    !released &&
    Number.isFinite(latestCreditCreatedAt) &&
    Number.isFinite(createdAt) &&
    createdAt > latestCreditCreatedAt
  ) {
    return 4;
  }
  return released ? 1 : 2;
}

function isNewerCanonicalCandidate(
  candidate: SolicitudCanonicalCandidate,
  current: SolicitudCanonicalCandidate,
  latestCreditCreatedAt = Number.NEGATIVE_INFINITY
) {
  const candidateRank = canonicalCandidateRank(candidate, latestCreditCreatedAt);
  const currentRank = canonicalCandidateRank(current, latestCreditCreatedAt);
  if (candidateRank !== currentRank) return candidateRank > currentRank;
  if (
    candidate.source === "DRAFT" &&
    current.source === "DRAFT" &&
    normalized(candidate.rawState) === "ABIERTO" &&
    normalized(current.rawState) === "ABIERTO"
  ) {
    const priorityDifference = compareActiveSolicitudDraftPriority(
      candidate,
      current
    );
    if (priorityDifference !== 0) return priorityDifference > 0;
  }
  const candidateTimestamp = canonicalCandidateTimestamp(candidate.createdAt);
  const currentTimestamp = canonicalCandidateTimestamp(current.createdAt);
  if (candidateTimestamp !== currentTimestamp) return candidateTimestamp > currentTimestamp;
  return candidate.entityId > current.entityId;
}

export function selectCanonicalSolicitudesByDocument<
  T extends SolicitudCanonicalCandidate,
>(items: readonly T[]) {
  const selected = new Map<string, T>();
  const latestCreditByDocument = new Map<string, number>();
  for (const item of items) {
    if (
      item.source !== "CREDIT" ||
      CANCELLED_CREDIT_STATES.has(normalized(item.rawState))
    ) continue;
    const documentKey = canonicalSolicitudDocumentKey(item.clienteDocumento);
    // The wall preserves the original request date and the commercial date.
    // Neither is necessarily the instant when the resulting credit was saved.
    const storedCreditTimestamp = canonicalCandidateTimestamp(item.canonicalCreditCreatedAt);
    const timestamp = Number.isFinite(storedCreditTimestamp)
      ? storedCreditTimestamp
      : canonicalCandidateTimestamp(item.createdAt);
    if (!documentKey || !Number.isFinite(timestamp)) continue;
    latestCreditByDocument.set(
      documentKey,
      Math.max(
        latestCreditByDocument.get(documentKey) ?? Number.NEGATIVE_INFINITY,
        timestamp
      )
    );
  }

  for (const item of items) {
    const documentKey = canonicalSolicitudDocumentKey(item.clienteDocumento);
    const key = documentKey || `${item.source}:${item.entityId}`;
    const current = selected.get(key);
    if (
      !current ||
      isNewerCanonicalCandidate(item, current, latestCreditByDocument.get(documentKey))
    ) {
      selected.set(key, item);
    }
  }

  return [...selected.values()];
}

function canonicalSolicitudSurnameKey(value: unknown) {
  return compactText(value, 90).normalize("NFKC").toLocaleUpperCase("es-CO");
}

export function resolveSolicitudDraftCanonicalIdentity(input: {
  materialized: boolean;
  storedDocument?: unknown;
  storedPayloadDocument?: unknown;
  storedPayloadFirstSurname?: unknown;
  storedAssessmentId?: unknown;
  storedPayloadAssessmentId?: unknown;
  incomingDocument?: unknown;
  incomingFirstSurname?: unknown;
  incomingAssessmentId?: unknown;
  payload: Record<string, unknown>;
}) {
  const storedDocument =
    compactText(input.storedDocument, 80) ||
    compactText(input.storedPayloadDocument, 80) ||
    null;
  const incomingDocument = compactText(input.incomingDocument, 80) || null;
  const storedFirstSurname =
    compactText(input.storedPayloadFirstSurname, 90) || null;
  const incomingFirstSurname =
    compactText(input.incomingFirstSurname, 90) || null;
  const storedAssessmentId =
    canonicalSolicitudUuid(input.storedAssessmentId) ||
    canonicalSolicitudUuid(input.storedPayloadAssessmentId);
  const incomingAssessmentText = compactText(input.incomingAssessmentId, 80);
  const incomingAssessmentId = canonicalSolicitudUuid(incomingAssessmentText);

  if (!input.materialized) {
    return {
      clienteDocumento: incomingDocument,
      clientePrimerApellido: incomingFirstSurname,
      dataCreditoAssessmentId: incomingAssessmentId,
      payload: { ...input.payload },
    };
  }

  if (
    incomingDocument &&
    (!storedDocument ||
      canonicalSolicitudDocumentKey(incomingDocument) !==
        canonicalSolicitudDocumentKey(storedDocument))
  ) {
    throw new SolicitudCanonicalMutationError("SOLICITUD_DOCUMENTO_INMUTABLE");
  }

  if (
    incomingAssessmentText &&
    (!incomingAssessmentId ||
      !storedAssessmentId ||
      incomingAssessmentId.toLowerCase() !== storedAssessmentId.toLowerCase())
  ) {
    throw new SolicitudCanonicalMutationError("SOLICITUD_DATACREDITO_INMUTABLE");
  }

  if (
    incomingFirstSurname &&
    (!storedFirstSurname ||
      canonicalSolicitudSurnameKey(incomingFirstSurname) !==
        canonicalSolicitudSurnameKey(storedFirstSurname))
  ) {
    throw new SolicitudCanonicalMutationError("SOLICITUD_APELLIDO_INMUTABLE");
  }

  const payload = { ...input.payload };
  if (storedDocument) payload.clienteDocumento = storedDocument;
  else delete payload.clienteDocumento;
  if (storedFirstSurname) payload.clientePrimerApellido = storedFirstSurname;
  else delete payload.clientePrimerApellido;
  if (storedAssessmentId) payload.dataCreditoAssessmentId = storedAssessmentId;
  else delete payload.dataCreditoAssessmentId;

  return {
    clienteDocumento: storedDocument,
    clientePrimerApellido: storedFirstSurname,
    dataCreditoAssessmentId: storedAssessmentId,
    payload,
  };
}

function positiveInteger(value: unknown) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function validDateFilter(value: unknown) {
  const text = compactText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const date = new Date(`${text}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text
    ? ""
    : text;
}

export function normalizeSolicitudFilters(source: FilterSource): SolicitudFilters {
  const requestedState = compactText(readFilter(source, "estado"), 40).toUpperCase();
  const requestedPage = positiveInteger(readFilter(source, "page")) ?? 1;
  const requestedPageSize = positiveInteger(readFilter(source, "pageSize")) ?? 25;

  return {
    q: compactText(readFilter(source, "q"), 120),
    desde: validDateFilter(readFilter(source, "desde")),
    hasta: validDateFilter(readFilter(source, "hasta")),
    aliadoId: positiveInteger(readFilter(source, "aliadoId")),
    sedeId: positiveInteger(readFilter(source, "sedeId")),
    asesorId: positiveInteger(readFilter(source, "asesorId")),
    plataforma: compactText(readFilter(source, "plataforma"), 60).toUpperCase(),
    estado: SOLICITUD_FILTER_STATES.includes(
      requestedState as SolicitudFilterState
    )
      ? (requestedState as SolicitudFilterState)
      : "",
    page: Math.min(requestedPage, 10_000),
    pageSize: Math.min(requestedPageSize, 100),
    id: compactText(readFilter(source, "id"), 80),
  };
}

export function canViewSolicitud(
  viewer: SolicitudViewer,
  ownership: SolicitudOwnership
) {
  if (viewer.kind === "CENTRAL_ADMIN" || viewer.kind === "APPROVAL_ANALYST") return true;
  if (!viewer.aliadoId || viewer.aliadoId !== ownership.aliadoId) return false;
  if (viewer.kind === "ALLY_ADMIN") return true;
  if (viewer.kind === "SELLER") {
    return Boolean(
      viewer.vendedorId && viewer.vendedorId === ownership.vendedorId
    );
  }
  if (!viewer.sedeId || viewer.sedeId !== ownership.sedeId) return false;
  return viewer.kind === "SUPERVISOR";
}

export function canSeeSensitiveSolicitudData(viewer: SolicitudViewer) {
  return ["CENTRAL_ADMIN", "APPROVAL_ANALYST", "ALLY_ADMIN"].includes(viewer.kind);
}

export function isSolicitudExpired(
  createdAt: Date | string | number,
  now: Date | string | number = new Date()
) {
  const createdTime = new Date(createdAt).getTime();
  const nowTime = new Date(now).getTime();
  if (!Number.isFinite(createdTime) || !Number.isFinite(nowTime)) return false;
  return nowTime >= createdTime + SOLICITUD_EXPIRATION_DAYS * 24 * 60 * 60 * 1_000;
}

function normalized(value: unknown) {
  return compactText(value, 80).toUpperCase();
}

function hasPaidCreditCaseAuthority(signals: SolicitudSignals) {
  // Keep this dependency-free read model bound to the same single grant. The
  // server derives the flag from activePaidCreditCaseSql, never request input.
  return signals.creditRejectedCaseAuthorized === true && signals.draftState === "ABIERTO" &&
    signals.solicitudId === 7909 &&
    signals.dataCreditoAssessmentId === "27d9c5c1-ed96-40c5-8a3c-bd409159c990";
}
function hasManualSaleAuthority(signals: SolicitudSignals) {
  // The flag is computed by the server's active grant projection. Require the
  // corresponding request, assessment and grant identifiers in this read model.
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  return signals.manualSaleAuthorized === true && signals.draftState === "ABIERTO" &&
    Number.isSafeInteger(signals.solicitudId) && Number(signals.solicitudId) > 0 &&
    uuid.test(signals.dataCreditoAssessmentId || "") && uuid.test(signals.manualSaleAuthorizationId || "") &&
    ["APROBADO", "RECHAZADO", "NO_EVALUADO"].includes(normalized(signals.dataCreditoStatus));
}

export function resolveSolicitudStage(signals: SolicitudSignals): SolicitudState {
  const creditState = normalized(signals.creditState);
  const draftState = normalized(signals.draftState);
  const closedReason = normalized(signals.closedReason);
  const dataCreditoStatus = normalized(signals.dataCreditoStatus);
  const dataCreditoError = normalized(signals.dataCreditoErrorCode);
  const veriffStatus = normalized(signals.veriffStatus);

  if (signals.source === "CREDIT") {
    return CANCELLED_CREDIT_STATES.has(creditState)
      ? "CANCELADA"
      : "APROBADA";
  }

  if (
    draftState === "CERRADO" &&
    [
      "DESISTIDA",
      "DESISTIDO",
      "EXPIRADA_15_DIAS",
      "EXPIRADA",
      "DUPLICADA",
    ].includes(closedReason)
  ) {
    return "CANCELADA";
  }

  // A final AUCO identity decision closes the draft without rewriting the
  // assessment. Its webhook can still project REVIEW instead of BLOCKED.
  if ((closedReason === "RECHAZADA" || dataCreditoStatus === "RECHAZADO") && !hasPaidCreditCaseAuthority(signals) && !hasManualSaleAuthority(signals)) {
    return "RECHAZADA";
  }

  if (
    (dataCreditoStatus === "NO_EVALUADO" && Boolean(dataCreditoError) && !signals.creditRiskExceptionAuthorized && !hasManualSaleAuthority(signals)) ||
    (signals.aucoPhase
      ? ["REVIEW", "BLOCKED"].includes(normalized(signals.aucoPhase))
      : veriffStatus === "ERROR" || Boolean(compactText(signals.firmaLastError, 200)))
  ) {
    return "ERROR_TECNICO";
  }

  return "PROCESO";
}

export function resolveSolicitudProcessStage(
  signals: SolicitudSignals
): Exclude<SolicitudStage, "ENTREGADA"> | null {
  if (signals.source !== "DRAFT" || resolveSolicitudStage(signals) !== "PROCESO") {
    return null;
  }

  const dataCreditoStatus = normalized(signals.dataCreditoStatus);
  const veriffStatus = normalized(signals.veriffStatus);
  const firmaStatus = normalized(signals.firmaStatus);
  const currentStep = Number(signals.currentStep || 0);

  if (!dataCreditoStatus || dataCreditoStatus === "PENDING") {
    return "CONSULTA_PENDIENTE";
  }
  if (dataCreditoStatus !== "APROBADO" && !signals.creditRiskExceptionAuthorized && !hasPaidCreditCaseAuthority(signals) && !hasManualSaleAuthority(signals)) return "CONSULTA_PENDIENTE";
  const phase = normalized(signals.aucoPhase);
  if (phase) {
    if (phase === "SIGNED") return "LISTA_PARA_ENTREGA";
    if (["FACE_APPROVED", "SIGN_RESERVED", "SIGN_PENDING"].includes(phase)) return "CONTRATOS";
    return phase === "READY" && currentStep < 3 ? null : "VALIDACION_FACIAL";
  }
  if (
    ["SIGNED", "COMPLETED", "COMPLETADO", "FIRMADO"].includes(firmaStatus) ||
    currentStep >= 5
  ) {
    return "LISTA_PARA_ENTREGA";
  }
  if (veriffStatus && veriffStatus !== "APPROVED") {
    return "VALIDACION_FACIAL";
  }
  if (veriffStatus === "APPROVED" || currentStep >= 4) return "CONTRATOS";
  if (currentStep >= 3) return "VALIDACION_FACIAL";
  return null;
}

export function resolveSolicitudDeliveryStage(input: {
  creditState?: string | null;
  deliverableReady?: boolean | null;
  deliveredAt?: Date | string | null;
  hasDeliveryEvidence?: boolean | null;
}): Extract<SolicitudStage, "LISTA_PARA_ENTREGA" | "ENTREGADA"> | null {
  const creditState = normalized(input.creditState);
  if (
    input.deliveredAt ||
    input.hasDeliveryEvidence ||
    ["ENTREGADO", "ENTREGADA"].includes(creditState)
  ) {
    return "ENTREGADA";
  }
  if (input.deliverableReady || creditState === "ENTREGABLE") {
    return "LISTA_PARA_ENTREGA";
  }
  return null;
}

function ownsSolicitud(viewer: SolicitudViewer, ownership: SolicitudOwnership) {
  return Boolean(
    ((viewer.kind === "SELLER" || viewer.kind === "SUPERVISOR") &&
      viewer.vendedorId &&
      viewer.vendedorId === ownership.vendedorId) ||
    (viewer.kind === "ALLY_ADMIN" &&
      viewer.userId > 0 &&
      viewer.userId === ownership.usuarioId &&
      ownership.vendedorId === null)
  );
}

export function canRequestProtectedSolicitudWithdrawal(
  viewer: SolicitudViewer,
  ownership: SolicitudOwnership
) {
  return canViewSolicitud(viewer, ownership) &&
    (viewer.kind === "APPROVAL_ANALYST" || ownsSolicitud(viewer, ownership));
}

export type ProtectedWithdrawalApprover = Extract<SolicitudViewer["kind"], "CENTRAL_ADMIN" | "APPROVAL_ANALYST">;

export function canAuthorizeProtectedWithdrawal(kind: SolicitudViewer["kind"]): kind is ProtectedWithdrawalApprover {
  return kind === "CENTRAL_ADMIN" || kind === "APPROVAL_ANALYST";
}

export function getSolicitudActions(input: {
  internallyClosed?: boolean;
  viewer: SolicitudViewer;
  ownership: SolicitudOwnership;
  source: "DRAFT" | "CREDIT";
  state: SolicitudState;
  draftState?: string | null;
  platform?: string | null;
  withdrawalProtected?: boolean;
  withdrawalPending?: boolean;
}): SolicitudAction[] {
  if (!canViewSolicitud(input.viewer, input.ownership)) return [];

  const actions: SolicitudAction[] = ["VER_DETALLE"];
  if (input.internallyClosed) return actions;
  const isOpen = normalized(input.draftState) === "ABIERTO";
  const isActive = isOpen && !["RECHAZADA", "CANCELADA"].includes(input.state);
  const isOwner = ownsSolicitud(input.viewer, input.ownership);
  const isCentralAdmin = input.viewer.kind === "CENTRAL_ADMIN";
  if (input.source === "DRAFT" && (input.withdrawalProtected || input.withdrawalPending)) {
    if (!isOpen || input.state === "CANCELADA") return actions;
    const canAuthorize = canAuthorizeProtectedWithdrawal(input.viewer.kind);
    if (canAuthorize) actions.push("DESISTIR_EXCEPCIONAL");
    if (input.withdrawalPending) return actions;
    if (isActive && input.viewer.kind === "APPROVAL_ANALYST") {
      actions.push("ABRIR_SOLICITUD");
    } else if (isActive && (isCentralAdmin || isOwner)) {
      actions.push("ABRIR_FABRICA");
    }
    if (!canAuthorize && canRequestProtectedSolicitudWithdrawal(input.viewer, input.ownership)) {
      actions.push("SOLICITAR_DESISTIMIENTO");
    }
    return actions;
  }
  if (input.viewer.kind === "APPROVAL_ANALYST") {
    actions.push("ABRIR_SOLICITUD");
    if (input.source === "DRAFT" && input.state !== "CANCELADA") {
      actions.push("DESISTIR");
    }
    return actions;
  }
  if (input.source === "CREDIT") {
    if (input.viewer.kind === "CENTRAL_ADMIN" && input.state === "APROBADA") {
      actions.push("ABRIR_FABRICA");
      if (normalized(input.platform) === "IPHONE") {
        actions.push("CAMBIO_GARANTIA");
      }
    }
    return actions;
  }

  const canOpenFactory = isCentralAdmin || isOwner;
  const canDesist = input.source === "DRAFT" && input.state !== "CANCELADA";

  if (isActive && canOpenFactory) {
    actions.push("ABRIR_FABRICA");
  }
  if (canDesist && (isOwner || isCentralAdmin)) {
    actions.push("DESISTIR");
  }
  return actions;
}

export function maskDocument(value?: string | null) {
  const text = compactText(value, 80);
  if (text.length <= 4) return text;
  return `${"•".repeat(Math.max(2, text.length - 4))}${text.slice(-4)}`;
}

export function maskImei(value?: string | null) {
  const text = compactText(value, 80);
  if (text.length <= 4) return text;
  return `${text.slice(0, 3)}${"•".repeat(Math.max(4, text.length - 7))}${text.slice(-4)}`;
}
