import { handleWompiWebhook } from "@/lib/wompi-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  return handleWompiWebhook(req);
}
