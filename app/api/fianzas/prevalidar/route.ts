import { cookies } from "next/headers";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { buildFianzaPreflight, validFianzaBatch } from "@/lib/fianzas-preflight";
import { loadFianzaSnapshot } from "@/lib/fianzas-read";
import { isAdminRole } from "@/lib/roles";
import { APPROVAL_SHARED_COOKIE_NAME } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4096;
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  Vary: "Cookie, Origin",
};

function failure(status: number, error: string) {
  return Response.json({ error }, { status, headers });
}

function sameOrigin(request: Request, url: URL) {
  if (![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) return false;
  // The reverse proxy may preserve Host while Next uses its internal listener
  // for request.url. Never use a client-supplied forwarded host as authority.
  const host = request.headers.get("host") ?? url.host;
  const protocol = request.headers.get("x-forwarded-proto") ?? url.protocol.slice(0, -1);
  if (!host || /[\s,\/\\?#@%]/.test(host) || !["http", "https"].includes(protocol)) return false;
  if (url.protocol === "https:" && protocol !== "https") return false;
  return request.headers.get("origin") === protocol + "://" + host.toLowerCase();
}

async function readIds(request: Request): Promise<number[] | Response> {
  const invalid = () => failure(400, "Envía únicamente los identificadores de créditos del lote.");
  const tooLarge = () => failure(413, "La solicitud supera el tamaño permitido.");
  const length = request.headers.get("content-length");
  if (length !== null && !/^\d+$/.test(length)) return invalid();
  if (Number(length) > MAX_BODY_BYTES) return tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return invalid();
  const buffer = new Uint8Array(MAX_BODY_BYTES);
  let offset = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (offset + part.value.byteLength > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        return tooLarge();
      }
      buffer.set(part.value, offset);
      offset += part.value.byteLength;
    }
    if (length !== null && Number(length) !== offset) return invalid();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, offset));
    const ids: unknown = JSON.parse(text)?.ids;
    // Only the integer ID array belongs on the wire. A canonical comparison
    // also rejects duplicate keys and tokens that JS would silently round.
    if (!validFianzaBatch(ids) || text.replace(/[ \r\n\t]/g, "") !== JSON.stringify({ ids })) return invalid();
    return ids;
  } catch {
    return invalid();
  } finally {
    reader.releaseLock();
  }
}

// Read-only preflight. The only source of financial inputs is the server's
// repeatable-read cut, which independently checks the administrator again.
export async function POST(request: Request) {
  try {
    const url = new URL(request.url);
    if (!sameOrigin(request, url)) return failure(403, "Origen no permitido.");
    if (url.search) return failure(400, "La verificación no admite parámetros en la URL.");
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return failure(415, "Envía la selección en formato JSON.");
    }
    const session = await getSessionUser({ readOnly: true });
    if (!session) return failure(401, "Inicia sesión para verificar el lote.");
    if (!isAdminRole(session.rolNombre) || !isFinserPayCentralAlly(session.aliadoAccesoCodigo)
        || !session.sedeAccesoActiva || !session.aliadoAccesoActivo
        || (await cookies()).get(APPROVAL_SHARED_COOKIE_NAME)?.value) {
      return failure(403, "No tienes acceso a la verificación de fianzas.");
    }
    const ids = await readIds(request);
    if (!Array.isArray(ids)) return ids;
    const snapshot = await loadFianzaSnapshot(session.id);
    try {
      return Response.json(buildFianzaPreflight(snapshot, ids), { headers });
    } catch {
      return failure(409, "El corte actual no permite simular este lote. Actualiza el corte y revisa la selección y el fondo.");
    }
  } catch {
    return failure(503, "No fue posible verificar el corte de cartera.");
  }
}
