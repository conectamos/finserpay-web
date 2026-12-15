// This is the one request expressly authorized by the central administrator.
// It does not turn manual limits into approvals or enable other rejected cases.
export const PAID_CREDIT_CASE_SOLICITUD_ID = 7908;
export const PAID_CREDIT_CASE_ASSESSMENT_ID = "2881164d-e84c-4811-9db0-08c89113cd1a";
export const PAID_CREDIT_CASE_MAX_FINANCED_AMOUNT = 1_500_000;

export function isPaidCreditCaseScope(input: {
  solicitudId?: unknown;
  draftId?: unknown;
  assessmentId?: unknown;
}) {
  const solicitudId = input.solicitudId ?? input.draftId;
  return solicitudId === PAID_CREDIT_CASE_SOLICITUD_ID &&
    input.assessmentId === PAID_CREDIT_CASE_ASSESSMENT_ID;
}
