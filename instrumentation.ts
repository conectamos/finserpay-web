export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { claimsPreproductionConfig, claimsPreproductionRequested } = await import("./lib/fianza-preproduction");
  if (claimsPreproductionRequested()) {
    if (!claimsPreproductionConfig()) {
      throw new Error("La preproducción de reclamaciones requiere una base y un origen locales aislados.");
    }
    // Never start background workers or external integrations in this rehearsal.
    return;
  }

  if (process.env.NEXT_PHASE === "phase-production-build") {
    return;
  }

  const { startInternalCron } = await import("./lib/internal-cron");
  startInternalCron();
  const { startSolicitudExportWorker } = await import("./lib/solicitudes-export-jobs");
  startSolicitudExportWorker();
  const { startSettlementDeliveryWorker } = await import("./lib/ally-settlement-delivery-service");
  startSettlementDeliveryWorker();
  const { startAttentionPushWorker } = await import("./lib/atencion-push-worker");
  startAttentionPushWorker();
  const { startAttentionDaptaEventWorker } = await import("./lib/atencion-dapta-event-runtime");
  startAttentionDaptaEventWorker();
  const { startAttentionPaymentReceiptWorker } = await import("./lib/atencion-payment-receipt-runtime");
  startAttentionPaymentReceiptWorker();
  const { startPaymentAppliedReceiptWorker } = await import("./lib/payment-applied-receipt-runtime");
  startPaymentAppliedReceiptWorker();
  const { startCollectionsResidentWorker } = await import("./lib/integraciones/movil-ai/collections-live/resident");
  startCollectionsResidentWorker();
  const { startCreditWelcomePlanWorker } = await import("./lib/credit-welcome-plan-runtime");
  startCreditWelcomePlanWorker();
}
