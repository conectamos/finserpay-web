import type { MoraProrrogaCompliance } from "./mora-exception-types";

export const EMPTY_MORA_COMPLIANCE: MoraProrrogaCompliance = {
  phase: "NONE", requestId: null, breachedOn: null, promiseAmount: null, enabledOn: null,
  remainingDays: 0, toleranceEndsOn: null, canRelease: false,
};

const noticeClock = new Intl.DateTimeFormat("en-US", { timeZone: "America/Bogota", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
function noticeParts(at: Date) {
  if (!Number.isFinite(at.getTime())) throw new Error("INVALID_MORA_COMPLIANCE_SCHEDULE_TIME");
  const parts = noticeClock.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(value => value.type === type)?.value);
  return { year: part("year"), month: part("month"), day: part("day"), hour: part("hour") };
}

/** The cron may recover during the 10 a.m. hour, but never dispatch outside it. */
export function isMoraComplianceWhatsAppWindow(at: Date): boolean {
  return Number.isFinite(at.getTime()) && noticeParts(at).hour === 10;
}

/** Earliest allowed attempt: now during the window, otherwise the next 10 a.m. in Bogotá. */
export function nextMoraComplianceWhatsAppAttempt(at: Date): string {
  const parts = noticeParts(at);
  if (parts.hour === 10) return at.toISOString();
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day + (parts.hour > 10 ? 1 : 0), 15)).toISOString();
}

export function moraComplianceMessage(compliance: MoraProrrogaCompliance) {
  if (compliance.paymentDateReview) return "El pago está pendiente de verificar su fecha efectiva. No se declarará incumplimiento mientras se revisa; las nuevas prórrogas y excepciones no están disponibles.";
  return compliance.phase === "TOLERANCE"
    ? `El cliente está en tolerancia de cumplimiento hasta el ${compliance.toleranceEndsOn}. Durante este período no puede recibir nuevas prórrogas ni excepciones.`
    : `CLIENTE RESTRINGIDO POR INCUMPLIMIENTO DE PRÓRROGA. Podrá solicitar de nuevo a partir del ${compliance.enabledOn}.`;
}
