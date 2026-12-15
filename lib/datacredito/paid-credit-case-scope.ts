// This is the one request expressly authorized by the central administrator.
// It does not turn manual limits into approvals or enable other rejected cases.
export const PAID_CREDIT_CASE_SOLICITUD_ID = 7909;
export const PAID_CREDIT_CASE_ASSESSMENT_ID = "27d9c5c1-ed96-40c5-8a3c-bd409159c990";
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
