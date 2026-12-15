import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import { getDataCreditoPublicConfig } from "@/lib/datacredito/config";
import { parseChange } from "@/lib/datacredito/percentage-control";
import { changeSettings, ControlError, getSettings, percentageReport } from "@/lib/datacredito/percentage-control-report";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ allyId: string }> };
const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "private, no-store, max-age=0" },
});

async function handle(request: Request, context: Context, write: boolean) {
  const access = await getDataCreditoCentralAdmin();
  if (!access.ok) return json({ error: "Acceso reservado a administración central." }, access.status);
  const raw = (await context.params).allyId;
  if (!/^[1-9]\d{0,9}$/.test(raw) || Number(raw) > 2147483647) return json({ error: "Aliado inválido." }, 400);
  const id = Number(raw);
  const paused = process.env.DATACREDITO_PERCENTAGE_PAUSED === "true";
  try {
    if (write) {
      if (request.headers.get("sec-fetch-site") === "cross-site" ||
          request.headers.get("content-type")?.split(";")[0] !== "application/json") {
        return json({ error: "Petición no admitida." }, 403);
      }
      const change = parseChange(await request.json().catch(() => null));
      if (!change) return json({ error: "Revisa el porcentaje, la tarifa, la confirmación y el motivo." }, 400);
      if (paused && change.enabled) return json({ error: "El control está suspendido globalmente." }, 409);
      const settings = await prisma.$transaction(tx => changeSettings(tx, id, access.user.id, change));
      return json({ settings, paused });
    }
    const query = new URL(request.url).searchParams;
    const settings = await getSettings(prisma, id);
    const stats = await percentageReport(prisma, id, getDataCreditoPublicConfig().environment,
      query.get("from") ?? "", query.get("to") ?? "");
    return json({ settings, stats, paused });
  } catch (error) {
    if (error instanceof ControlError) return json({ error: error.message }, error.status);
    return json({ error: "No se pudo verificar el control. Recarga antes de volver a guardar." }, 503);
  }
}

export function GET(request: Request, context: Context) { return handle(request, context, false); }
export function PATCH(request: Request, context: Context) { return handle(request, context, true); }
