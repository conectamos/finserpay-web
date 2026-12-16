import { handleWompiWebhook } from "@/lib/wompi-webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getConectamosWebhookUrl() {
  try {
    const url = new URL((process.env.WOMPI_CONECTAMOS_WEBHOOK_URL || "").trim());
    if (
      url.protocol !== "https:" || url.username || url.password ||
      url.search || url.hash || url.pathname !== "/api/payments/wompi/events"
    ) return null;
    return url.toString();
  } catch {
    return null;
  }
}

async function forwardToConectamos(body: string, checksum: string) {
  const target = "conectamos";
  const url = getConectamosWebhookUrl();
  if (!url) return Response.json({ ok: false, target }, { status: 503 });

  try {
    const response = await fetch(url, {
      body,
      headers: { "Content-Type": "application/json", "X-Event-Checksum": checksum },
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      console.error("[wompi] Receptor externo rechazó el evento", { target, status: response.status });
      return Response.json({ ok: false, target }, { status: 502 });
    }
    return Response.json({ ok: true, target });
  } catch (error) {
    const timeout = error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
    const status = timeout ? 504 : 502;
    console.error("[wompi] Error de envío externo", { target, status });
    return Response.json({ ok: false, target }, { status });
  }
}

export async function POST(req: Request) {
  return handleWompiWebhook(req, forwardToConectamos);
}
