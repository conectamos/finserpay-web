import "server-only";

import { OperationalCaseReadError } from "@/lib/approval-operations-read";
import prisma from "@/lib/prisma";
import { AUCO_FACE_RESERVATION_LIMIT } from "./evidence";
import type { Phase } from "./record";

type Database = Pick<typeof prisma, "$queryRawUnsafe">;
type Source = "local" | "veriface" | "document";
type HistoryRow = {
  faceReservations: number;
  signReservations: number;
  total: number;
  source: Source | null;
  occurred: Date | null;
  state: string | null;
  finished: boolean | null;
};

export type AucoHistoryResult = {
  faceReservations: number;
  faceLimit: number;
  signReservations: number;
  total: number;
  events: Array<{ at: string; source: "FINSER PAY" | "AUCO"; label: string }>;
};

const local: Record<Phase, string> = {
  READY: "Solicitud preparada",
  SHARED: "Acceso móvil generado",
  FACE_RESERVED: "Reserva de validación facial",
  FACE_PENDING: "Validación facial pendiente",
  FACE_APPROVED: "Validación facial verificada",
  SIGN_RESERVED: "Reserva de envío del folio",
  SIGN_PENDING: "Folio pendiente de firma",
  SIGNED: "Firma registrada en el expediente",
  REVIEW: "Proceso en revisión",
  BLOCKED: "Proceso bloqueado",
};

const notices = {
  veriface: {
    APPROVED: "Aviso de aprobación de identidad",
    VALIDATED: "Aviso de validación manual",
    INVALIDATED: "Aviso de invalidación de identidad",
    BLOCKED: "Aviso de bloqueo de la validación",
  },
  document: {
    CREATE: "Creación del folio",
    NOTIFICATION: "Notificación sobre el folio",
    FINISH: "Aviso de finalización del folio",
    REJECT: "Aviso de rechazo del folio",
    REJECTED: "Aviso de rechazo del folio",
    BLOCKED: "Aviso de bloqueo del folio",
    EXPIRED: "Aviso de vencimiento del folio",
  },
};

function labelFor(source: Source, state: string, finished: boolean | null) {
  if (source === "veriface" && finished !== true) return "Aviso de validación sin resultado final";
  const labels: Record<string, string> = source === "local" ? local : notices[source];
  return Object.hasOwn(labels, state) ? labels[state] : "Actualización del proceso";
}

export async function readAucoOperationsHistory(id: number, db: Database = prisma): Promise<AucoHistoryResult> {
  // Same scope as the operational draft detail. Do not open the receipt, draft
  // payload or signed PDF to render history. Only current hashes bind notices.
  // Count across the full audit in the same snapshot, before limiting the list.
  const rows = await db.$queryRawUnsafe<HistoryRow[]>(`
    SELECT count(*) FILTER (WHERE e.source='local' AND e.state='FACE_RESERVED') OVER ()::int AS "faceReservations",
      count(*) FILTER (WHERE e.source='local' AND e.state='SIGN_RESERVED') OVER ()::int AS "signReservations",
      count(e.source) OVER ()::int AS total, e.source, e.occurred, e.state, e.finished
    FROM public."AucoFactoryProcess" p
    JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    LEFT JOIN LATERAL (
      SELECT 'local'::text AS source, a."createdAt" AS occurred, a.state, NULL::boolean AS finished,
        a.revision, NULL::text AS tie
      FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
      UNION ALL
      SELECT w.kind, w."receivedAt", w.status, w.finished, NULL::integer, w."eventKey"
      FROM public."AucoWebhookInbox" w WHERE (w.kind='veriface' AND w."processHash"=p."faceHash")
        OR (w.kind='document' AND w."processHash"=p."docHash")
    ) e ON TRUE
    WHERE p."draftId"=$1 AND p."creditoId" IS NULL AND d."creditoId" IS NULL AND d.estado='ABIERTO'
      AND d."currentStep" IN (3,4,5) AND COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days')>CURRENT_TIMESTAMP
    ORDER BY e.occurred DESC, e.revision DESC NULLS LAST, e.tie DESC LIMIT 60`, id);
  if (!rows.length) throw new OperationalCaseReadError("CASE_NOT_FOUND", "Expediente AUCO no encontrado.", 404);
  const { faceReservations, signReservations, total } = rows[0];
  const events: AucoHistoryResult["events"] = [];
  for (const { source, occurred, state, finished } of rows) {
    if (source && occurred && state) events.push({
      at: occurred.toISOString(),
      source: source === "local" ? "FINSER PAY" : "AUCO",
      label: labelFor(source, state, finished),
    });
  }
  return { faceReservations, faceLimit: AUCO_FACE_RESERVATION_LIMIT, signReservations, total, events };
}
