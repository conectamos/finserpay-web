import "server-only";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { PAYMENT_FREQUENCY_OPTIONS } from "@/lib/credit-factory";
import { resolveCarteraDaysPastDue } from "@/lib/cartera-due-days";
import { type DateValue } from "@/lib/colombia-date";
import { COLLECTION_MESSAGE_RESUME_AFTER_DAYS, normalizeCollectionMessagePauseDocument } from "@/lib/collection-message-pause-core";
import { isCollectionMessagePauseListed, type CollectionMessagePauseReadDb } from "@/lib/collection-message-pause-store";

export const COLLECTION_MESSAGE_PAUSE_REASON = "Los mensajes de cobro de este cliente están pausados hasta que alcance 5 días de mora.";

/** Raw financial fields: Prisma decimals are converted before the shared plan builder. */
export type CollectionMessagePauseCredit = {
  clienteDocumento?: unknown; estado?: unknown; pazYSalvoEmitidoAt?: unknown;
  planCapitalVigente?: unknown; montoCredito?: unknown; valorCuota?: unknown; plazoMeses?: unknown;
  frecuenciaPago?: string | null; fechaPrimerPago?: Date | string | null; fechaProximoPago?: Date | string | null;
  abonos?: ReadonlyArray<{ valor?: unknown; fechaAbono?: Date | string | null; estado?: unknown }> | null;
};
function registeredDate(value: DateValue): boolean {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (typeof value !== "string") return false;
  const day = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(value.trim())?.[1];
  return !!day && Number.isFinite(new Date(value).getTime()) &&
    new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day;
}

/** Exactly Excel AD, never a persisted status label or the credit's creation date. */
export function collectionMessageDaysPastDue(credit: CollectionMessagePauseCredit, today: DateValue): number | null {
  try {
    if (!registeredDate(today)) return null;
    const first = registeredDate(credit.fechaPrimerPago) ? credit.fechaPrimerPago : undefined;
    const next = registeredDate(credit.fechaProximoPago) ? credit.fechaProximoPago : undefined;
    if (!first && !next && credit.planCapitalVigente == null) return null;
    const amount = Number(credit.montoCredito);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const quota = Number(credit.valorCuota), count = Number(credit.plazoMeses);
    if (credit.planCapitalVigente == null && (!Number.isFinite(quota) || quota <= 0 || !Number.isSafeInteger(count) || count < 1 ||
      !PAYMENT_FREQUENCY_OPTIONS.some(option => option.value === String(credit.frecuenciaPago || "").trim().toUpperCase()))) return null;
    const abonos = (credit.abonos || []).filter(abono => String(abono.estado || "").trim().toUpperCase() !== "ANULADO")
      .map(abono => ({ valor: Number(abono.valor), fechaAbono: abono.fechaAbono }));
    if (abonos.some(abono => !Number.isFinite(abono.valor) || abono.valor < 0)) return null;
    const plan = buildCreditPaymentPlan({
      planCapitalVigente: credit.planCapitalVigente, montoCredito: amount,
      valorCuota: quota, plazoMeses: count, frecuenciaPago: credit.frecuenciaPago,
      fechaPrimerPago: first || next, fechaProximoPago: next,
      abonos,
      today, settled: !!credit.pazYSalvoEmitidoAt,
    });
    return resolveCarteraDaysPastDue(plan, today);
  } catch { return null; }
}

/** A fresh lookup on the caller's transaction, without schema changes or cached policy. */
export async function isCollectionMessagePaused(credit: CollectionMessagePauseCredit | null | undefined, today: DateValue,
  options: { database?: CollectionMessagePauseReadDb; isListed?: (document: string) => Promise<boolean> } = {}): Promise<boolean> {
  const document = normalizeCollectionMessagePauseDocument(credit?.clienteDocumento);
  // A missing identifier cannot match an administratively registered document.
  if (!document || !await (options.isListed ? options.isListed(document) : isCollectionMessagePauseListed(document, options.database))) return false;
  const days = collectionMessageDaysPastDue(credit!, today);
  return days === null || days < COLLECTION_MESSAGE_RESUME_AFTER_DAYS;
}

/** Raw-SQL adapter for senders whose transaction has no Prisma delegate. */
export async function isCollectionMessagePausedForCredit(database: CollectionMessagePauseReadDb, creditId: number, today: DateValue): Promise<boolean> {
  const [identity] = await database.$queryRawUnsafe<Array<{ clienteDocumento: string | null }>>(
    `SELECT "clienteDocumento" FROM "Credito" WHERE id=$1`, creditId);
  if (!identity) return true;
  const document = normalizeCollectionMessagePauseDocument(identity.clienteDocumento);
  if (!document || !await isCollectionMessagePauseListed(document, database)) return false;
  const [row] = await database.$queryRawUnsafe<Array<{ credit: CollectionMessagePauseCredit }>>(`SELECT
    jsonb_build_object('clienteDocumento',c."clienteDocumento",'estado',c.estado,'pazYSalvoEmitidoAt',c."pazYSalvoEmitidoAt",
      'planCapitalVigente',c."planCapitalVigente",'montoCredito',c."montoCredito",'valorCuota',c."valorCuota",
      'plazoMeses',c."plazoMeses",'frecuenciaPago',c."frecuenciaPago",'fechaPrimerPago',c."fechaPrimerPago",'fechaProximoPago',c."fechaProximoPago",
      'abonos',COALESCE((SELECT jsonb_agg(jsonb_build_object('valor',a.valor,'fechaAbono',a."fechaAbono",'estado',a.estado))
        FROM "CreditoAbono" a WHERE a."creditoId"=c.id AND a.estado<>'ANULADO'),'[]'::jsonb)) AS credit
    FROM "Credito" c WHERE c.id=$1`, creditId);
  return !row || await isCollectionMessagePaused(row.credit, today, { database });
}
