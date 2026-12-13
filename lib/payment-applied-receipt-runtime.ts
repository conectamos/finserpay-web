import "server-only";
import { createHash } from "node:crypto";
import type { AttentionDatabase } from "./atencion-storage";
import { buildClientPaymentReceiptPdf } from "./client-payment-receipt-pdf";
import { createPaymentAppliedReceiptProvider, PaymentAppliedReceiptProviderError } from "./payment-applied-receipt-provider";
import { createPaymentAppliedReceiptStore } from "./payment-applied-receipt-store";
import type { readPaymentAppliedReceiptData } from "./payment-applied-receipt-data";
import { snapshotPaymentAppliedReceiptChat, finalizePaymentAppliedReceiptChats } from "./payment-applied-receipt-close";

export function createPaymentAppliedReceiptRunner(deps: {
  database: AttentionDatabase; env?: NodeJS.ProcessEnv; provider?: ReturnType<typeof createPaymentAppliedReceiptProvider>;
  read?: typeof readPaymentAppliedReceiptData; now?: () => Date; render?: typeof buildClientPaymentReceiptPdf;
  snapshot?: typeof snapshotPaymentAppliedReceiptChat; finalize?: typeof finalizePaymentAppliedReceiptChats;
}) {
  const env = deps.env ?? process.env;
  const provider = deps.provider ?? createPaymentAppliedReceiptProvider({ env, database: deps.database, now: deps.now });
  const store = createPaymentAppliedReceiptStore(deps.database, { now: deps.now, read: deps.read, env });
  return async ({ limit = 2 }: { limit?: number } = {}) => {
    const report = { enabled: env.PAYMENT_APPLIED_RECEIPT_ENABLED === "true", claimed: 0, accepted: 0, held: 0 };
    if (!report.enabled) return report;
    const finalize = deps.finalize ?? finalizePaymentAppliedReceiptChats;
    await finalize(deps.database, { limit: 10, now: deps.now });
    if (!provider.status().canSend) return report;
    const claims = await store.claim(limit); report.claimed = claims.length;
    for (const claim of claims) {
      try {
        const data = await store.data(claim);
        if (data.status !== "ready") { await store.block(claim, data.reason); report.held++; continue; }
        // Capture only the chat that already exists, outside the payment job's
        // transaction. The finalizer later uses conversation -> job -> credit.
        const chat = await deps.database.$transaction(db => (deps.snapshot ?? snapshotPaymentAppliedReceiptChat)(db, { phone: data.phone, creditId: data.creditId }),
          { isolationLevel: "ReadCommitted", timeout: 15000, maxWait: 10000 });
        const pdf = new Uint8Array(await (deps.render ?? buildClientPaymentReceiptPdf)(data.pdf));
        const media = await provider.prepare({ pdf, fileName: data.fileName });
        if (!await store.begin(claim, data, { ...media, attachment: { kind: "document", mimeType: "application/pdf", fileName: data.fileName,
          mediaId: media.mediaId, size: pdf.length, sha256: createHash("sha256").update(pdf).digest("hex") } }, chat)) { report.held++; continue; }
        const sent = await store.send(claim, (fresh, row, beforePost) => provider.send({ recipient: fresh.phone, attemptId: row.id,
          mediaId: row.mediaId!, fileName: row.fileName!, name: fresh.name }, beforePost));
        if (sent) report.accepted++; else report.held++;
      } catch (error) {
        await store.defer(claim, error instanceof PaymentAppliedReceiptProviderError ? error.code : "RECEIPT_PREPARATION_PENDING",
          error instanceof PaymentAppliedReceiptProviderError ? error.retryAt : undefined);
        report.held++;
      }
    }
    await finalize(deps.database, { limit: 10, now: deps.now });
    return report;
  };
}

type Worker = { timer?: ReturnType<typeof setInterval>; running: boolean; run?: ReturnType<typeof createPaymentAppliedReceiptRunner> };
const globals = globalThis as typeof globalThis & { paymentAppliedReceiptWorker?: Worker };
export function startPaymentAppliedReceiptWorker() {
  if (process.env.PAYMENT_APPLIED_RECEIPT_ENABLED !== "true") return;
  const worker = globals.paymentAppliedReceiptWorker ??= { running: false };
  if (worker.timer) return;
  const tick = async () => {
    if (worker.running) return;
    worker.running = true;
    try {
      const { default: prisma } = await import("./prisma");
      worker.run ??= createPaymentAppliedReceiptRunner({ database: prisma as unknown as AttentionDatabase });
      await worker.run();
    } catch { console.warn("[payment-applied-receipt] worker pending"); }
    finally { worker.running = false; }
  };
  worker.timer = setInterval(() => { void tick(); }, 5000); worker.timer.unref?.();
  void tick();
}
