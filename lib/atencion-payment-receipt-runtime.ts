import "server-only";
import { createHash } from "node:crypto";
import { createMetaAttentionAdapter, getMetaAttentionScope, type MetaScope } from "./atencion-meta";
import { buildClientPaymentReceiptPdf } from "./client-payment-receipt-pdf";
import { createAttentionPaymentReceiptStore } from "./atencion-payment-receipt-storage";
import { readAttentionPaymentReceiptData } from "./atencion-payment-receipt-data";
import type { AttentionDatabase } from "./atencion-storage";

/** One durable step at a time: no receipt bytes or publicly downloadable URL is persisted. */
export function createAttentionPaymentReceiptRunner(deps: {
  database: AttentionDatabase; adapter?: ReturnType<typeof createMetaAttentionAdapter>; env?: NodeJS.ProcessEnv;
  scope?: MetaScope; now?: () => Date; read?: typeof readAttentionPaymentReceiptData; render?: typeof buildClientPaymentReceiptPdf;
}) {
  const env = deps.env ?? process.env, now = deps.now ?? (() => new Date());
  const adapter = deps.adapter ?? createMetaAttentionAdapter({ env, now: () => +now(), timeoutMs: 8000 });
  const store = createAttentionPaymentReceiptStore(deps.database, { now, read: deps.read });
  return async ({ limit = 2 }: { limit?: number } = {}) => {
    const report = { enabled: env.ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED === "true", configured: false, claimed: 0, accepted: 0, held: 0 };
    const scope = deps.scope ?? getMetaAttentionScope(env);
    report.configured = !!scope && adapter.status().canSend === true;
    if (!report.enabled || !report.configured) return report;
    await store.reconcile();
    const jobs = await store.claim(limit); report.claimed = jobs.length;
    for (const claim of jobs) {
      if (claim.phoneNumberId !== scope!.phoneNumberId || claim.wabaId !== scope!.wabaId) { await store.defer(claim); report.held++; continue; }
      try {
        const prepared = await store.stage(claim);
        if (!prepared) { report.held++; continue; }
        const { outbox, data } = prepared;
        let media: { mediaId: string; attachment: Record<string, unknown> } | undefined;
        if (outbox.kind === "RECEIPT") {
          const receipt = data.receipts.find(document => document.paymentId === outbox.paymentId && document.creditId === outbox.creditId);
          if (!receipt) throw new Error("RECEIPT_SOURCE_CHANGED");
          const bytes = new Uint8Array(await (deps.render ?? buildClientPaymentReceiptPdf)(receipt.pdf));
          const uploaded = await adapter.uploadMedia({ bytes, mimeType: "application/pdf", fileName: receipt.fileName, kind: "document" });
          media = { mediaId: uploaded.mediaId, attachment: { kind: "document", mimeType: "application/pdf", fileName: receipt.fileName,
            mediaId: uploaded.mediaId, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") } };
        }
        if (!await store.begin(claim, outbox.id, media)) { report.held++; continue; }
        const accepted = await store.send(claim, outbox.id, async (fresh, current, beforePost) => {
          const input = { recipient: current.contactId, attemptId: current.id, cutoverConfirmed: true, lastInboundAt: fresh.inbound.sentAt };
          return current.kind === "RECEIPT"
            ? adapter.sendMedia({ ...input, mediaId: current.mediaId!, kind: "document", caption: current.text, fileName: String(current.attachment?.fileName || "") }, beforePost)
            : adapter.sendText({ ...input, text: current.text }, beforePost);
        });
        if (accepted) report.accepted++; else report.held++;
      } catch {
        await store.defer(claim); report.held++;
      }
    }
    return report;
  };
}

export async function runAttentionPaymentReceiptAutomation(options: { limit?: number } = {}) {
  if (process.env.ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED !== "true") return { enabled: false, claimed: 0 };
  const { default: prisma } = await import("./prisma");
  return createAttentionPaymentReceiptRunner({ database: prisma as unknown as AttentionDatabase })(options);
}
type WorkerState = { timer?: ReturnType<typeof setInterval>; running: boolean };
const globalWorker = globalThis as typeof globalThis & { attentionPaymentReceiptWorker?: WorkerState };
export function startAttentionPaymentReceiptWorker() {
  if (process.env.ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED !== "true") return;
  const worker = globalWorker.attentionPaymentReceiptWorker ??= { running: false };
  if (worker.timer) return;
  const tick = async () => {
    if (worker.running) return;
    worker.running = true;
    try { await runAttentionPaymentReceiptAutomation(); }
    catch { console.warn("[attention-payment-receipt] worker pending"); }
    finally { worker.running = false; }
  };
  worker.timer = setInterval(() => { void tick(); }, 5000); worker.timer.unref?.();
  void tick();
}
