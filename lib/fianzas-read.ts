import "server-only";

import { reconcileFianzaSnapshot, type FianzaPayment, type FianzaSource } from "@/lib/fianzas-reconciliation";
import type { FianzaSnapshot } from "@/lib/fianzas-simulation";
import { getPortfolioCollectionEvidence } from "@/lib/portfolio-collection-evidence";
import prisma, { type AppPrismaClient } from "@/lib/prisma";

type Reader = Pick<AppPrismaClient, "$queryRaw" | "creditoAmortizacion" | "creditoAmortizacionCuota">;
type CreditRow = Omit<FianzaSource, "amortizacion" | "abonos">;

async function verifyAccess(tx: Reader, userId: number) {
  const [access] = await tx.$queryRaw<{ asOf: Date }[]>`
    SELECT now() AS "asOf"
    FROM "Usuario" u
    JOIN "Rol" r ON r.id = u."rolId"
    JOIN "Sede" s ON s.id = u."sedeId"
    JOIN "Aliado" a ON a.id = s."aliadoId"
    WHERE u.id = ${userId} AND u.activo AND s.activa AND a.activo
      AND upper(trim(r.nombre)) = 'ADMIN' AND upper(trim(a.codigo)) = 'FINSERPAY'
      AND current_setting('transaction_read_only') = 'on'
      AND current_setting('transaction_isolation') = 'repeatable read'
  `;
  if (!access) throw new Error("Corte no disponible.");
  return access.asOf;
}

// The optional commission journal retains test flags after a contract update.
// Its commercial eligibility and commission amounts do not apply to this fund.
async function readHistoricalTestIds(tx: Reader) {
  const [registry] = await tx.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass('public."CommissionCreditSource"') IS NOT NULL AS present
  `;
  if (!registry.present) return new Set<number>();
  const flagged = await tx.$queryRaw<{ creditId: number }[]>`
    SELECT "creditId" FROM public."CommissionCreditSource" WHERE "isTest" = TRUE
  `;
  return new Set(flagged.map(row => row.creditId));
}

// Group by normalized document inside PostgreSQL. The ordinal belongs only to
// this snapshot and never identifies the customer outside this projection.
async function readCredits(tx: Reader) {
  return tx.$queryRaw<CreditRow[]>`
    WITH source AS (
      SELECT c.*, nullif(regexp_replace(c."clienteDocumento", '[^0-9]', '', 'g'), '') AS doc
      FROM "Credito" c
      WHERE upper(trim(c.estado)) NOT IN ('ANULADO','ANULADA','CANCELADO','CANCELADA')
    )
    SELECT c.id, c.estado,
      CASE WHEN s."numeroCreditoConfirmado" AND s."numeroCredito" ~ '^[0-9]{1,20}$'
        THEN s."numeroCredito" ELSE c.folio END AS "number",
      (dense_rank() OVER (ORDER BY coalesce(c.doc, '#' || c.id::text)))::int AS "clientKey",
      c.doc IS NULL AS "missingDocument",
      coalesce(c."contratoSnapshot"#>>'{financiero,selloFinanciero,snapshot,folio}' = c.folio AND
        regexp_replace(c."contratoSnapshot"#>>'{financiero,selloFinanciero,snapshot,documento}', '[^0-9]', '', 'g') = c.doc,
        false) AS "sealMatchesCredit",
      c."montoCredito", c."saldoBaseFinanciado", c."valorEquipoTotal", c."cuotaInicial",
      c."valorFianza", c."valorInteres", c."tasaInteresEa", c."fianzaPorcentaje",
      c."planCapitalVigente", c."frecuenciaPago", c."plazoMeses", c."valorCuota",
      c."fechaPrimerPago", c."fechaProximoPago", c."pazYSalvoEmitidoAt", c."bloqueoMora" AS "deviceLocked",
      c."bloqueoRobo" AS "theftLocked",
      coalesce(c."contratoAceptadoAt" <= now() AT TIME ZONE 'UTC'
        AND c."pagareAceptadoAt" <= now() AT TIME ZONE 'UTC' AND
        EXISTS (SELECT 1 FROM "FirmaSeguroProcess" f WHERE f."creditoId" = c.id
          AND f."supersededAt" IS NULL AND f."completedAt" <= now() AT TIME ZONE 'UTC'
          AND octet_length(f."signedDocumentBase64") > 0), false) AS "signed",
      jsonb_build_object(
        'financiero', CASE WHEN jsonb_typeof(c."contratoSnapshot"->'financiero') = 'object'
          THEN c."contratoSnapshot"->'financiero' ELSE
          (SELECT jsonb_object_agg(key, value)
            FROM jsonb_each(CASE WHEN jsonb_typeof(c."contratoSnapshot") = 'object'
              THEN c."contratoSnapshot" ELSE '{}'::jsonb END)
            WHERE key IN ('saldoBaseFinanciado','valorFinanciado','valorFianza','valorInteres','valorSeguro',
              'montoCredito','saldoFinanciado','valorCuota','numeroCuotas','plazoMeses','plazo','cuotas',
              'componentesMasivos','frecuenciaPago')) END,
        'origen', jsonb_build_object('tipo', c."contratoSnapshot"#>'{origen,tipo}',
          'sinFirmaDigital', c."contratoSnapshot"#>'{origen,sinFirmaDigital}'),
        'firma', CASE WHEN coalesce(c."contratoSnapshot"->>'firma', c."contratoSnapshot"->>'firmaSeguro',
          c."contratoSnapshot"->>'firmaseguro', c."contratoSnapshot"->>'firmaDigital', c."contratoSnapshot"->>'signature',
          c."contratoSnapshot"->>'selloFinanciero', c."contratoSnapshot"->>'firmadoAt', c."contratoSnapshot"->>'signedAt',
          c."contratoSnapshot"#>>'{evidencia,autenticidad}') IS NOT NULL THEN true END
      ) AS "contratoSnapshot",
      strpos(upper(concat_ws(' ', c."observacionAdmin", c."equalityService",
        c."contratoSnapshot"->>'origen')), 'IMPORTACION_MASIVA') > 0 AS imported,
      (EXISTS (SELECT 1 FROM "CreditPaymentPlanRevision" r WHERE r."creditoId" = c.id)
        OR EXISTS (SELECT 1 FROM "CreditHistoricalPlanCorrection" r WHERE r."creditoId" = c.id)
        OR EXISTS (SELECT 1 FROM "CreditPrincipalPaymentRevision" r WHERE r."creditoId" = c.id)) AS revised,
      (coalesce('true' IN (c."contratoSnapshot"->>'isTest', c."contratoSnapshot"->>'testMode',
          c."contratoSnapshot"->>'modoPrueba', c."contratoSnapshot"#>>'{comisiones,isTest}'), false)
        OR c."contratoSnapshot"->>'duplicateOfCreditId' IS NOT NULL) AS "testOrDuplicate",
      EXISTS (SELECT 1 FROM "CreditWarrantyCase" w
        WHERE w."creditId" = c.id AND w."closedAt" IS NULL) AS "openWarranty",
      (EXISTS (SELECT 1 FROM "CreditMoraExceptionRequest" x WHERE x."creditoId" = c.id
          AND (x.status = 'PENDING' OR (x.status = 'APPROVED'
            AND (x."expiresOn" IS NULL OR x."expiresOn" >= (now() AT TIME ZONE 'America/Bogota')::date))))
        OR EXISTS (SELECT 1 FROM "ExcepcionBloqueoMora" x WHERE x.documento = left(c.doc, 20) AND x.activa
          AND (x."fechaFin" IS NULL OR x."fechaFin" >= now() AT TIME ZONE 'UTC'))) AS "protected",
      (EXISTS (SELECT 1 FROM "WompiPaymentIntent" w WHERE w."creditoId" = c.id
          AND (w.status IN ('APPROVED_DUPLICATE_REVIEW_REQUIRED','APPROVED_REVIEW_REQUIRED','AMOUNT_MISMATCH')
            OR (w."processedAbonoId" IS NULL AND w.status IN
              ('APPROVED','CHECKOUT_FALLBACK','CREATING_NEQUI','PENDING','PROCESSING_APPROVED'))))
        OR EXISTS (SELECT 1 FROM "EfectyPayoffIntent" e WHERE e."creditoId" = c.id
          AND e."consumedAt" IS NULL AND e."expiresAt" > now() AT TIME ZONE 'UTC')
        OR EXISTS (SELECT 1 FROM "EfectyRecaudoImport" e WHERE e."abonoId" IS NULL
          AND e.status IN ('PENDIENTE','REVISION_REQUERIDA','VALOR_SUPERA_SALDO','SIN_CREDITO','VALOR_INVALIDO')
          AND (e."creditoId" = c.id OR (e."creditoId" IS NULL AND
            (e.referencia = nullif(c."referenciaPago", '') OR
              regexp_replace(e."clienteDocumento", '[^0-9]', '', 'g') = c.doc))))) AS "paymentPending"
    FROM source c
    LEFT JOIN "CreditSadminRegistration" s ON s."creditoId" = c.id
  `;
}

// NEQUI is also a manual payment method. The automatic channel mirrors
// resolveAutomaticWompiPaymentMethod and must have its own matching intent.
async function readPayments(tx: Reader) {
  return tx.$queryRaw<Array<FianzaPayment & { excludedActive: boolean }>>`
    WITH receipts AS (
      SELECT substring(descripcion FROM 'ABONO_CREDITO_ID:([0-9]+)') AS marker,
        min("sedeId") AS site, sum(valor::numeric) AS total, count(*) AS entries
      FROM "CajaMovimiento" WHERE tipo = 'INGRESO' GROUP BY 1
    ), digital AS (
      SELECT "processedAbonoId" AS id, "creditoId", "amountInCents"::numeric / 100 AS amount,
        CASE WHEN upper(trim("paymentMethodType")) = 'NEQUI' THEN 'NEQUI' ELSE 'WOMPI' END AS method,
        (status = 'APPROVED' AND currency = 'COP' AND nullif(trim("transactionId"), '') IS NOT NULL) AS valid
      FROM "WompiPaymentIntent" WHERE "processedAbonoId" IS NOT NULL
      UNION ALL
      SELECT "abonoId", "creditoId", valor::numeric, 'EFECTY', status = 'APLICADO'
      FROM "EfectyRecaudoImport" WHERE "abonoId" IS NOT NULL
    ), verification AS (
      SELECT id, min("creditoId") AS credit, min(amount) AS amount, min(method) AS method,
        count(*) = 1 AND bool_and(valid) AS valid
      FROM digital GROUP BY id
    )
    SELECT p.id, p."creditoId", p.valor, p."fechaAbono",
      (p.estado = 'ACTIVO' AND p."anuladoAt" IS NULL AND
        upper(trim(c.estado)) IN ('ANULADO','ANULADA','CANCELADO','CANCELADA')) AS "excludedActive",
      substring(p.observacion FROM '(?:^| - )(Liquidacion anticipada - Capital pagado hoy [0-9.]+ - Saldo anterior [0-9.]+ - Condonado intereses/fianza [0-9.]+)(?: - |$)') AS observacion,
      coalesce(p.estado = 'ACTIVO' AND p."anuladoAt" IS NULL AND p."fechaEfectivaPagoVerificada"
        AND b.entries = 1 AND b.site = p."sedeId" AND b.total = p.valor::numeric
        AND CASE WHEN d.id IS NULL THEN channel.method NOT IN ('', 'EFECTY', 'WOMPI') AND channel.automatic IS NULL
          ELSE d.valid AND d.credit = p."creditoId" AND d.amount = p.valor::numeric AND d.method = channel.method
            AND (channel.automatic IS NULL OR (channel.automatic = 'EFECTY') = (d.method = 'EFECTY')) END,
        false) AS reconciled,
      NOT coalesce(a."titularTipo" = 'FINSER_PAY' OR
        (a."titularTipo" = 'ALIADO' AND a."aliadoId" = l."aliadoId" AND r."creditoId" = p."creditoId"
          AND r.estado = 'DESCONTADO' AND r.valor = p.valor::numeric AND l.estado = 'PAGADA'), false) AS "allyPending"
    FROM "CreditoAbono" p
    JOIN "Credito" c ON c.id = p."creditoId"
    CROSS JOIN LATERAL (
      SELECT upper(trim(p."metodoPago")) AS method,
        substring(upper(p.observacion) FROM
          '(?:^|[^A-Z])PAGO[[:space:]]+(WOMPI|NEQUI|EFECTY)[[:space:]]+AUTOM[AÁ]TICO(?:[[:space:]]|$)') AS automatic
    ) channel
    LEFT JOIN receipts b ON b.marker = p.id::text
    LEFT JOIN verification d ON d.id = p.id
    LEFT JOIN "CreditoAbonoAtribucionAliado" a ON a."abonoId" = p.id
    LEFT JOIN "LiquidacionAliadoRecaudo" r ON r."abonoId" = p.id
    LEFT JOIN "LiquidacionAliado" l ON l.id = r."liquidacionId"
    WHERE p.estado <> 'ANULADO'
    ORDER BY p."fechaAbono", p.id
  `;
}

export async function loadFianzaSnapshot(userId: number): Promise<FianzaSnapshot> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("Corte no disponible.");
  const snapshot = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const asOf = await verifyAccess(tx, userId);
    const rows = await readCredits(tx);
    const historicalTestIds = await readHistoricalTestIds(tx);
    const payments = await readPayments(tx);
    const headers = await tx.creditoAmortizacion.findMany({
      include: { cuotas: { orderBy: { numero: "asc" } } },
    });
    const byId = new Map(headers.map(header => [header.creditoId, header]));
    const credits: FianzaSource[] = rows.map(row => ({
      ...row,
      testOrDuplicate: row.testOrDuplicate || historicalTestIds.has(row.id),
      amortizacion: byId.get(row.id) ?? null, abonos: [],
    }));
    const index = new Map(credits.map(credit => [credit.id, credit]));
    const excluded: FianzaPayment[] = [];
    for (const payment of payments) {
      if (payment.excludedActive) excluded.push(payment);
      else index.get(payment.creditoId)?.abonos.push(payment);
    }
    const evidence = await getPortfolioCollectionEvidence(credits.map(credit => ({
      id: credit.id, hasPayments: credit.abonos.length > 0, hasAmortization: !!credit.amortizacion,
      revised: !!credit.planCapitalVigente, schedule: credit.amortizacion?.cuotas,
    })), tx);
    return { asOf, credits, evidence, excluded };
  }, { isolationLevel: "RepeatableRead", timeout: 30_000 });
  return reconcileFianzaSnapshot(snapshot.asOf, snapshot.credits, snapshot.evidence, snapshot.excluded);
}
