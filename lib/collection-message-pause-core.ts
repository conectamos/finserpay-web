/** Browser-safe contract. The list affects collection messages, never calls. */
export const COLLECTION_MESSAGE_RESUME_AFTER_DAYS = 5;
export const COLLECTION_MESSAGE_PAUSE_MAX_BATCH = 200;

export type CollectionMessagePauseItem = {
  id: string;
  document: string;
  reason: string;
  createdAt: string;
  updatedAt: string;
  createdByName: string;
  version: number;
};
export type CollectionMessagePauseActor = { id: number; name: string; centralAdmin: boolean };
export type CollectionMessagePauseFilters = { q: string; page: number; pageSize: number };
export type CollectionMessagePauseAdd = { documents: string[]; reason: string };
export type CollectionMessagePauseRemove = { id: string; version: number };

export class CollectionMessagePauseError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
    this.name = "CollectionMessagePauseError";
  }
}

export function normalizeCollectionMessagePauseDocument(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 100) return null;
  const input=value.trim();
  if(!/^\d+(?:(?:[.-]|[ \t\u00a0]+)\d+)*$/.test(input))return null;
  const document = input.replace(/[.\- \t\u00a0]/g, "");
  return /^\d{5,15}$/.test(document) && !/^0+$/.test(document) ? document : null;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new CollectionMessagePauseError("INVALID_REQUEST", "La solicitud no es válida.");
  return value as Record<string, unknown>;
}
function fields(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some(key => !allowed.includes(key)))
    throw new CollectionMessagePauseError("INVALID_REQUEST", "La solicitud contiene campos no permitidos.");
}

export function parseCollectionMessagePauseAdd(value: unknown): CollectionMessagePauseAdd {
  const body = object(value);
  fields(body, ["documents", "reason"]);
  if (typeof body.documents !== "string" || body.documents.length > 20000)
    throw new CollectionMessagePauseError("INVALID_DOCUMENTS", "Ingresa hasta 200 cédulas separadas por comas o saltos de línea.");
  const entries = body.documents.split(/[,;\r\n]+/).map(value => value.trim()).filter(Boolean);
  if (!entries.length || entries.length > COLLECTION_MESSAGE_PAUSE_MAX_BATCH)
    throw new CollectionMessagePauseError("INVALID_DOCUMENTS", "Ingresa entre 1 y 200 cédulas.");
  const normalized = entries.map(normalizeCollectionMessagePauseDocument);
  if (normalized.some(value => value === null))
    throw new CollectionMessagePauseError("INVALID_DOCUMENTS", "Cada cédula debe tener entre 5 y 15 dígitos; solo admite puntos, guiones y espacios como separadores.");
  if (body.reason !== undefined && typeof body.reason !== "string")
    throw new CollectionMessagePauseError("INVALID_REASON", "El motivo debe ser texto.");
  const rawReason = body.reason as string | undefined;
  if (rawReason && (rawReason.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(rawReason)))
    throw new CollectionMessagePauseError("INVALID_REASON", "El motivo debe tener hasta 500 caracteres válidos.");
  const reason = rawReason?.replace(/\s+/g, " ").trim() || "Pausa de mensajes de cobro hasta cuatro días de mora.";
  if (reason.length > 500) throw new CollectionMessagePauseError("INVALID_REASON", "El motivo debe tener hasta 500 caracteres.");
  return { documents: [...new Set(normalized as string[])].sort(), reason };
}

export function parseCollectionMessagePauseRemove(value: unknown): CollectionMessagePauseRemove {
  const body = object(value);
  fields(body, ["id", "version"]);
  if (typeof body.id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.id)
    || !Number.isSafeInteger(body.version) || Number(body.version) < 1 || Number(body.version) > 2147483646)
    throw new CollectionMessagePauseError("INVALID_REQUEST", "Actualiza la lista y selecciona un registro válido.");
  return { id: body.id, version: Number(body.version) };
}

export function parseCollectionMessagePauseFilters(search: URLSearchParams): CollectionMessagePauseFilters {
  if ([...search.keys()].some(key => !["q", "page", "pageSize"].includes(key))
    || ["q", "page", "pageSize"].some(key => search.getAll(key).length > 1))
    throw new CollectionMessagePauseError("INVALID_FILTERS", "Los filtros no son válidos.");
  const raw = search.get("q")?.trim() || "";
  if (raw.length > 100 || (raw && !/^\d+(?:(?:[.-]|[ \t\u00a0]+)\d+)*$/.test(raw)))
    throw new CollectionMessagePauseError("INVALID_FILTERS", "Busca por cédula.");
  const q = raw.replace(/[.\- \t\u00a0]/g, "");
  if (q.length > 15) throw new CollectionMessagePauseError("INVALID_FILTERS", "Busca por una cédula de hasta 15 dígitos.");
  const integer = (key: string, fallback: number, max: number) => {
    const value = search.get(key);
    if (value === null) return fallback;
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > max)
      throw new CollectionMessagePauseError("INVALID_FILTERS", "La paginación no es válida.");
    return Number(value);
  };
  return { q, page: integer("page", 1, 1000000), pageSize: integer("pageSize", 25, 100) };
}
