import { receiveAucoWebhook } from "@/lib/auco/production-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return receiveAucoWebhook(request, process.env, async event => {
    const { default: prisma } = await import("@/lib/prisma");
    const inserted = await prisma.$executeRaw`
      INSERT INTO public."AucoWebhookInbox"
        ("eventKey", "kind", "processHash", "status", "finished", "needsReview")
      VALUES
        (${event.eventKey}, ${event.kind}, ${event.processHash}, ${event.status}, ${event.finished}, ${event.needsReview})
      ON CONFLICT ("eventKey") DO NOTHING
    `;
    const hash=event.processHash;
    if (inserted===1 && hash && process.env.NEXT_RUNTIME==="nodejs") {
      const { after }=await import("next/server");
      after(async()=>{
        try {
          const { reconcileAuco }=await import("@/lib/auco/server");
          await reconcileAuco(hash,event.kind);
        } catch {
          // The inbox is durable. The mobile session or advisor can retry the read.
          console.warn("AUCO_RECONCILIATION_PENDING");
        }
      });
    }
  });
}
