export type MoraExceptionType = "EXCEPCION" | "PRORROGA";
export type MoraProrrogaCompliance = {
  phase: "NONE" | "TOLERANCE" | "RESTRICTED";
  requestId: string | null;
  breachedOn: string | null;
  promiseAmount: number | null;
  enabledOn: string | null;
  remainingDays: number;
  toleranceEndsOn: string | null;
  canRelease: boolean;
  canAuthorize?: boolean;
  paymentDateReview?: boolean;
};
export type MoraExtensionActions = {
  canEdit: boolean;
  canCancel: boolean;
  centralAdmin: boolean;
  minExpiresOn: string | null;
  maxExpiresOn: string | null;
  editBlockedReason: string | null;
};
export type MoraExceptionStatus = "PENDING" | "APPROVED" | "REJECTED" | "EXPIRED" | "REPLACED" | "CANCELLED";
export type MoraPromiseConditionStatus = "NOT_APPLICABLE" | "PENDING" | "FULFILLED" | "BREACHED";
export type MoraCreditProduct = "ANDROID" | "IPHONE" | null;

export type MoraExtensionWhatsApp = {
  status: "PENDING" | "SENT" | "FAILED";
  activatedAt: string;
  approvedDays: number | null;
  expiresAt: string | null;
  authorizedByName: string;
  sentAt: string | null;
  error: string | null;
  canRetry: boolean;
  attempts: number;
};

export type MoraExceptionRequestItem = {
  id: string;
  creditoId: number;
  type: MoraExceptionType;
  status: MoraExceptionStatus;
  version: number;
  source: "ANALYST_REQUEST" | "CENTRAL_DIRECT" | "SYSTEM_DIANA" | "SYSTEM_DIANA_REQUEST";
  centralDirect: boolean;
  installmentNumber: number | null;
  installmentDueDate: string | null;
  expiresOn: string | null;
  promiseAmount: number | null;
  promiseDate: string | null;
  reason: string;
  observation: string;
  createdByUserId: number | null;
  createdBySystemKey: "SYSTEM_DIANA" | null;
  createdByName: string;
  submittedAt: string;
  decidedByUserId: number | null;
  decidedBySystemKey: "SYSTEM_DIANA" | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  cooldownBypassed: boolean;
  cooldownBypassReason: string | null;
  createdAt: string;
  updatedAt: string;
  credit?: { folio: string; numeroSadmin: string | null; clienteNombre?: string; clienteDocumento?: string | null;
    clienteTelefono?: string | null; equipo?: string; producto?: MoraCreditProduct; imei?: string | null; aliadoId?: number; aliadoNombre?: string };
  paidTowardPromise: number;
  conditionStatus: MoraPromiseConditionStatus;
  compliance?: MoraProrrogaCompliance;
};

export type MoraExceptionCreditSummary = {
  id: number;
  folio: string;
  numeroCreditoVisible: string;
  numeroSadmin?: string | null;
  clienteNombre: string;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  aliadoId: number;
  aliadoNombre: string;
  equipo: string;
  producto: MoraCreditProduct;
  imei: string | null;
  valorVencido: number;
  diasMora: number;
  ultimoPago: string | null;
  fechaCredito: string;
  enMora: boolean;
};

export type MoraExceptionEligibility = {
  compliance?: MoraProrrogaCompliance;
  regularInstallment: { number: number; dueDate: string; balance: number } | null;
  minExpiresOn?: string | null;
  maxExpiresOn: string | null;
  prorroga: { canRequest: boolean; blockedReason: string | null };
  excepcion: { canRequest: boolean; blockedReason: string | null; cooldownEnabledOn: string | null };
  canBypassCooldown: boolean;
  promise: { amount: number; date: string };
};

export type MoraExceptionEvent = {
  id: string;
  requestId: string;
  creditoId: number;
  version: number;
  action: "SUBMITTED" | "APPROVED" | "REJECTED" | "EXPIRED" | "OBSERVED" | "REPLACED" | "EDITED" | "CANCELLED";
  fromStatus: MoraExceptionStatus | null;
  toStatus: MoraExceptionStatus;
  payload: unknown;
  actorUserId: number | null;
  actorSystemKey: "SYSTEM_DIANA" | null;
  actorName: string;
  createdAt: string;
};

export type MoraExceptionPermissionUser = {
  id: number;
  nombre: string;
};

export type MoraExceptionPermissionGrant = {
  userId: number;
  active: boolean;
  reason: string;
  grantedByName: string;
  updatedAt: string;
};

export type MoraExceptionPermissionEvent = {
  id: string;
  userId: number;
  permissionKey: "MORA_COOLDOWN_BYPASS";
  active: boolean;
  reason: string;
  actorUserId: number;
  actorName: string;
  createdAt: string;
};
