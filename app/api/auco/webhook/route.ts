import { receiveAucoWebhook } from "@/lib/auco/production-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return receiveAucoWebhook(request, process.env, async event => {
    const { default: prisma } = await import("@/lib/prisma");
    await prisma.$executeRaw`
      INSERT INTO public."AucoWebhookInbox"
        ("eventKey", "kind", "processHash", "status", "finished", "needsReview")
      VALUES
        (${event.eventKey}, ${event.kind}, ${event.processHash}, ${event.status}, ${event.finished}, ${event.needsReview})
      ON CONFLICT ("eventKey") DO NOTHING
    `;
  });
}
