import { guardianManualFaceKey, manualFaceKey, receiveAucoWebhook } from "@/lib/auco/production-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return receiveAucoWebhook(request, process.env, async event => {
    const { default: prisma } = await import("@/lib/prisma");
    // Serialize only the insert and the final local decision for this process.
    // No advisory lock is held while calling AUCO.
    const inserted = await prisma.$executeRaw`
      INSERT INTO public."AucoWebhookInbox"
        ("eventKey", "kind", "processHash", "status", "finished", "needsReview")
      SELECT ${event.eventKey}, ${event.kind}, ${event.processHash}, ${event.status}, ${event.finished}, ${event.needsReview}
      FROM pg_advisory_xact_lock(hashtextextended('auco:notice:' || ${event.processHash ?? event.eventKey}::text, 0))
      ON CONFLICT ("eventKey") DO NOTHING
    `;
    const hash=event.processHash;
    const retryInvalidation=inserted===0 && event.kind==="veriface" && event.status==="INVALIDATED" && event.finished===true;
    if ((inserted===1 || retryInvalidation) && hash && process.env.NEXT_RUNTIME==="nodejs") {
      const { after }=await import("next/server");
      after(async()=>{
        try {
          const { reconcileAuco }=await import("@/lib/auco/server");
          // Only the first arrival of a final manual decision wakes this path.
          // A Guardian decision also requires the prior block and a live proof.
          if (inserted===1 && event.kind==="veriface" && event.status==="VALIDATED" &&
              event.finished===true && (event.eventKey===manualFaceKey(hash) || event.eventKey===guardianManualFaceKey(hash))) {
            await reconcileAuco(hash,event.kind,false,event.eventKey);
          } else await reconcileAuco(hash,event.kind,retryInvalidation);
        } catch {
          // The inbox is durable. The mobile session or advisor can retry the read.
          console.warn("AUCO_RECONCILIATION_PENDING");
        }
      });
    }
  });
}
