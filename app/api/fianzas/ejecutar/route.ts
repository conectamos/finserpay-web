// No database, flag, certificate payload or role can enable a real debit in this release.
// This endpoint intentionally has no operational dependencies or request parser.
export function POST() {
  return Response.json({
    error: "La ejecución real está bloqueada. El fondo está pendiente de certificación.",
    code: "FIANZAS_BLOQUEADAS",
  }, { status: 423, headers: { "Cache-Control": "private, no-store" } });
}
