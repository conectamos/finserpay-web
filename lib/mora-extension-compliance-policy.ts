import type { MoraProrrogaCompliance } from "./mora-exception-types";

export const EMPTY_MORA_COMPLIANCE: MoraProrrogaCompliance = {
  phase: "NONE", requestId: null, breachedOn: null, promiseAmount: null, enabledOn: null,
  remainingDays: 0, toleranceEndsOn: null, canRelease: false,
};

export function moraComplianceMessage(compliance: MoraProrrogaCompliance) {
  if (compliance.paymentDateReview) return "El pago está pendiente de verificar su fecha efectiva. No se declarará incumplimiento mientras se revisa; las nuevas prórrogas y excepciones no están disponibles.";
  return compliance.phase === "TOLERANCE"
    ? `El cliente está en tolerancia de cumplimiento hasta el ${compliance.toleranceEndsOn}. Durante este período no puede recibir nuevas prórrogas ni excepciones.`
    : `CLIENTE RESTRINGIDO POR INCUMPLIMIENTO DE PRÓRROGA. Podrá solicitar de nuevo a partir del ${compliance.enabledOn}.`;
}
