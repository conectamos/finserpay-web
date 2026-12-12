import pg from "pg";

const authorization = Object.freeze({
  folio: "FC-20260925215927-SXYO",
  allyId: 65588,
  allyName: "JG COMPANY",
  sadminNumber: "300000165",
  financedAmount: 2_793_000,
  deductionAmount: 2_513_700,
});
const externalReference = "Autorización administrativa del 11/12/2026. Pago en efectivo y soporte por correo informados por administración.";
const adjustmentReason = "Anulación de crédito histórico. Importe neto autorizado por administración después de intermediación.";

export async function applyAuthorizedHistoricalAnnulment(client, target) {
  if (!Number.isSafeInteger(target.deductionAmount) || target.deductionAmount <= 0 ||
      !Number.isSafeInteger(target.financedAmount) || target.deductionAmount > target.financedAmount) {
    throw new Error("Importe del ajuste histórico inválido.");
  }

  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    // Match the production lock order: ally before the credit and its adjustment.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["ALLY_PAYMENT_ALLY:" + target.allyId]);
    const inserted = await client.query(
      String.raw`
        WITH target_credit AS (
          SELECT credit."id", credit."folio", credit."clienteNombre", credit."clienteDocumento",
            credit."imei", credit."referenciaEquipo", credit."equipoMarca", credit."equipoModelo",
            credit."contratoSnapshot", site."id" AS "sedeId", site."nombre" AS "sedeNombre",
            ally."id" AS "aliadoId", ally."nombre" AS "aliadoNombre", cancellation."fechaAnulacion"
          FROM public."Credito" credit
          JOIN public."Sede" site ON site."id" = credit."sedeId"
          JOIN public."Aliado" ally ON ally."id" = site."aliadoId"
          JOIN public."CreditSadminRegistration" sadmin ON sadmin."creditoId" = credit."id"
          JOIN LATERAL (
            SELECT public."try_parse_ally_payment_annulment_timestamp"(
              (entry.matches)[1]
            ) AT TIME ZONE 'UTC' AS "fechaAnulacion"
            FROM regexp_matches(
              credit."observacionAdmin",
              '\[([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z)\][[:blank:]]+ANULACION:',
              'g'
            ) WITH ORDINALITY AS entry(matches, ordinal)
            ORDER BY entry.ordinal DESC
            LIMIT 1
          ) cancellation ON cancellation."fechaAnulacion" IS NOT NULL
          WHERE credit."folio" = $1 AND ally."id" = $2 AND UPPER(BTRIM(ally."nombre")) = UPPER(BTRIM($3))
            AND sadmin."numeroCreditoConfirmado"
            AND LTRIM(BTRIM(sadmin."numeroCredito"), '0') = $4
            AND credit."saldoBaseFinanciado" = $5
            AND credit."fechaCredito" < TIMESTAMP '2026-09-01 05:00:00'
            AND UPPER(BTRIM(credit."estado")) IN ('ANULADO', 'ANULADA', 'CANCELADO', 'CANCELADA')
            AND NOT EXISTS (
              SELECT 1 FROM public."LiquidacionAliadoCredito" original
              WHERE original."creditoId" = credit."id"
            )
          FOR UPDATE OF credit
        )
        INSERT INTO public."AjusteAnulacionCreditoAliado" (
          "creditoId", "aliadoId", "aliadoNombre", "fechaAnulacion", "fechaAnulacionFuente",
          "folio", "clienteNombre", "clienteDocumento", "imei", "equipo", "plataforma", "sedeId",
          "sedeNombre", "valorDescuento", "motivo", "creadoPorNombre", "referenciaPagoExterno"
        )
        SELECT "id", "aliadoId", LEFT("aliadoNombre", 180), "fechaAnulacion", 'OBSERVACION_ADMIN',
          LEFT("folio", 80), LEFT(COALESCE(NULLIF(BTRIM("clienteNombre"), ''), 'Cliente'), 180),
          LEFT(COALESCE(NULLIF(BTRIM("clienteDocumento"), ''), 'Sin documento'), 80),
          LEFT(COALESCE(NULLIF(BTRIM("imei"), ''), 'Sin IMEI'), 80),
          LEFT(COALESCE(NULLIF(BTRIM("referenciaEquipo"), ''),
            NULLIF(BTRIM(CONCAT_WS(' ', "equipoMarca", "equipoModelo")), ''), 'Sin referencia'), 180),
          CASE WHEN UPPER(BTRIM("contratoSnapshot" #>> '{equipo,plataforma}')) = 'IPHONE'
            OR UPPER(BTRIM("equipoMarca")) IN ('APPLE', 'IPHONE') THEN 'IPHONE' ELSE 'ANDROID' END,
          "sedeId", LEFT(COALESCE(NULLIF(BTRIM("sedeNombre"), ''), 'Sede'), 180),
          $6, $7, 'Administración central FINSER PAY', $8
        FROM target_credit
        ON CONFLICT ("creditoId") DO NOTHING
        RETURNING "id"
      `,
      [target.folio, target.allyId, target.allyName, target.sadminNumber, target.financedAmount,
        target.deductionAmount, adjustmentReason, externalReference]
    );
    let outcome = "registered";
    if (!inserted.rows.length) {
      const existing = await client.query(
        String.raw`
          SELECT 1
          FROM public."AjusteAnulacionCreditoAliado" adjustment
          JOIN public."Credito" credit ON credit."id" = adjustment."creditoId"
          WHERE credit."folio" = $1 AND adjustment."aliadoId" = $2
            AND adjustment."valorDescuento" = $3 AND adjustment."referenciaPagoExterno" = $4
        `,
        [target.folio, target.allyId, target.deductionAmount, externalReference]
      );
      outcome = existing.rows.length ? "already-recorded" : "not-applicable";
    }
    await client.query("COMMIT");
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function registerAuthorizedHistoricalAnnulment() {
  const connectionString = String(process.env.DATABASE_URL || "").trim();
  if (!connectionString) throw new Error("DATABASE_URL no configurada para registrar el ajuste histórico.");
  const client = new pg.Client({ connectionString, application_name: "finserpay-authorized-annulment" });
  await client.connect();
  try {
    const result = await applyAuthorizedHistoricalAnnulment(client, authorization);
    if (result === "not-applicable") throw new Error("La anulación autorizada no coincide con el crédito o su ajuste vigente.");
    console.log("Ajuste histórico autorizado por anulación:", result);
  } finally {
    await client.end();
  }
}
