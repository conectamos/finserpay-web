import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  FIRMASEGURO_DISPATCH_LOCK_NAMESPACE, SOLICITUD_OPERATION_LOCK_NAMESPACE,
} from "@/lib/firmaseguro-storage";
import { canOperateSolicitud } from "@/lib/solicitud-operation-access";
import { lockVeriffDraftAttempts } from "@/lib/veriff-storage";
import { productionAucoEnabled, productionKeys } from "./config";
import type { readActor } from "./draft";
import { assignNewDraft, isAucoAssigned } from "./evidence";

type Tx = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
type Actor = Awaited<ReturnType<typeof readActor>>;
type Owner = { usuarioId: number; vendedorId: number | null; aliadoId: number };

// A missing assignment used to mean Veriff even for untouched drafts. Keep the
// original provider if any attempt, dispatch or document is already bound.
export async function hasLegacyActivity(tx: Pick<Tx, "$queryRawUnsafe">, draftId: number) {
  const [record] = await tx.$queryRawUnsafe<{ used: boolean }[]>(`
    SELECT (
      EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" WHERE "draftId"=$1) OR
      EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" WHERE "draftId"=$1) OR
      EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" WHERE "draftId"=$1) OR
      EXISTS (SELECT 1 FROM jsonb_each_text(d.payload) f
              WHERE f.key ~* '^(veriff|firmaSeguro|auco)' AND f.value NOT IN ('','false'))
    ) AS used
    FROM public."CreditoBorrador" d WHERE d.id=$1 AND jsonb_typeof(d.payload)='object'`, draftId);
  if (typeof record?.used !== "boolean") throw Error("AUCO_DRAFT");
  return record.used;
}

// Use an interactive transaction and match the legacy dispatch lock order.
// No external I/O or DataCrédito evaluation belongs in this path.
export async function resumeLegacyDraft(tx: Tx, draftId: number, actor: Actor): Promise<"AUCO" | "LEGACY"> {
  if (!Number.isSafeInteger(draftId) || draftId < 1 || draftId > 2147483647) throw Error("AUCO_INPUT");
  for (const namespace of [FIRMASEGURO_DISPATCH_LOCK_NAMESPACE, SOLICITUD_OPERATION_LOCK_NAMESPACE]) {
    const [lock] = await tx.$queryRawUnsafe<{ locked: boolean }[]>(
      "SELECT pg_try_advisory_xact_lock($1::integer, $2::integer) AS locked", namespace, draftId,
    );
    if (lock?.locked !== true) throw Error("AUCO_BUSY");
  }
  const [owner] = await tx.$queryRawUnsafe<Owner[]>(`
    SELECT d."usuarioId", d."vendedorId", s."aliadoId"
    FROM public."CreditoBorrador" d
    JOIN public."Sede" s ON s.id=d."sedeId" AND s.activa
    JOIN public."Aliado" a ON a.id=s."aliadoId" AND a.activo
    WHERE d.id=$1 AND d.estado='ABIERTO' AND d."creditoId" IS NULL
      AND d."closedAt" IS NULL AND d."closedReason" IS NULL AND d."withdrawalRequestedAt" IS NULL
      AND d."currentStep" BETWEEN 1 AND 4
      AND COALESCE(d."expiresAt", d."createdAt"+interval '15 days') > clock_timestamp()
    FOR UPDATE OF d`, draftId);
  if (!owner || !canOperateSolicitud({ ...actor, owner })) throw Error("AUCO_FORBIDDEN");
  if (await isAucoAssigned(draftId, tx)) return "AUCO";
  if (process.env.AUCO_PRODUCTION_ENABLED !== "true") return "LEGACY";
  if (!productionAucoEnabled()) throw Error("AUCO_DISABLED");
  await lockVeriffDraftAttempts(tx, draftId);
  if (await hasLegacyActivity(tx, draftId)) return "LEGACY";
  if (!productionKeys().whatsapp) throw Error("AUCO_DISABLED");

  // Only create the local READY row. Preserve the original risk result, terms,
  // expiry and step. Sending requires the usual step 3 controls.
  await assignNewDraft(tx, draftId);
  return "AUCO";
}
