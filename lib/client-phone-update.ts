import "server-only";

import { Prisma } from "@/app/generated/prisma/client";
import { isVerifiedTerminalSignatureFailure } from "@/lib/approval-operations-core";
import { ensureApprovalOperationalSchema } from "@/lib/approval-operations-schema";
import { recordClientPhoneUpdate, type CreditContactSnapshot, type OperationalActor } from "@/lib/approval-operations-write";
import { isFirmaSeguroCompletedStatus } from "@/lib/firmaseguro";
import { ensureFirmaSeguroSchema } from "@/lib/firmaseguro-storage";
import prisma from "@/lib/prisma";

type ClientPhoneCredit = CreditContactSnapshot & {
  id: number;
  estado: string;
  clienteDocumento: string | null;
  clienteTipoDocumento: string | null;
  selectedDocument: string | null;
  selectedDocumentType: string | null;
  selectedState: string;
  fechaPazYSalvo: Date | null;
  selectedFechaPazYSalvo: Date | null;
};

export class ClientPhoneUpdateError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
  }
}

function documentTypeKey(value: Prisma.Sql) {
  return Prisma.sql`CASE REGEXP_REPLACE(TRANSLATE(UPPER(COALESCE(${value}, '')), 'ÁÉÍÓÚ', 'AEIOU'), '[^A-Z0-9]', '', 'g')
    WHEN 'CC' THEN 'CC' WHEN 'CEDULADECIUDADANIA' THEN 'CC'
    WHEN 'CE' THEN 'CE' WHEN 'CEDULADEEXTRANJERIA' THEN 'CE'
    WHEN 'TI' THEN 'TI' WHEN 'TARJETADEIDENTIDAD' THEN 'TI'
    WHEN 'PA' THEN 'PASAPORTE' WHEN 'PP' THEN 'PASAPORTE' WHEN 'PASAPORTE' THEN 'PASAPORTE'
    WHEN 'PEP' THEN 'PEP' WHEN 'PPT' THEN 'PPT' WHEN 'NIT' THEN 'NIT'
  END`;
}

const liveSignature = Prisma.sql`status IN ('PREPARING','DISPATCHING','AWAITING_SIGNATURE','UNCERTAIN')`;
const protectionTables = [
  { table: "CreditApprovalInitialSignature", foreignKey: "creditoId", active: liveSignature },
  { table: "CreditApprovalReissue", foreignKey: "creditoId", active: liveSignature },
  { table: "AucoApprovalReissue", foreignKey: "creditoId", active: Prisma.sql`"state" <> 'SIGNED'` },
  { table: "ApprovalOperationalContractVersion", foreignKey: "creditoId", active: liveSignature },
  { table: "CreditDeviceReplacement", foreignKey: "creditId", active: Prisma.sql`status IN ('PENDING_ENROLLMENT','ENROLLMENT_APPROVED')` },
] as const;

async function findProtectedPhoneUpdates(tx: Prisma.TransactionClient, creditIds: number[]) {
  const targetIds = Prisma.join(creditIds);
  const processes = await tx.$queryRaw<Array<{ creditoId: number; status: string | null; completedAt: Date | null }>>`
    SELECT "creditoId", status, "completedAt" FROM "FirmaSeguroProcess"
    WHERE "creditoId" IN (${targetIds}) AND "supersededAt" IS NULL
  `;
  const protectedIds = new Set(processes.filter((process) =>
    !process.completedAt && !isFirmaSeguroCompletedStatus(process.status)
      && !isVerifiedTerminalSignatureFailure(process.status)
  ).map((process) => process.creditoId));

  for (const { table, foreignKey, active } of protectionTables) {
    const [relation] = await tx.$queryRaw<Array<{ present: boolean }>>`
      SELECT to_regclass(${'public."' + table + '"'}) IS NOT NULL AS present
    `;
    if (!relation?.present) continue;
    // Identifier fragments come from the fixed table list above.
    const creditColumn = Prisma.raw(`"${foreignKey}"`);
    const blocked = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT DISTINCT ${creditColumn} AS id FROM ${Prisma.raw(`"${table}"`)}
      WHERE ${creditColumn} IN (${targetIds}) AND ${active}
    `;
    for (const { id } of blocked) protectedIds.add(id);
  }
  return protectedIds;
}

export async function updateClientPhone(
  { creditId, expectedPhone, phone }: { creditId: number; expectedPhone: string | null; phone: string },
  actor: OperationalActor,
) {
  await ensureApprovalOperationalSchema();
  await ensureFirmaSeguroSchema();

  return prisma.$transaction(async (tx) => {
    // All edits for the same customer lock the matching credits in ID order.
    // Only a known type and an exact normalized document may relate records.
    const credits = await tx.$queryRaw<ClientPhoneCredit[]>`
      WITH selected AS MATERIALIZED (
        SELECT id, "clienteDocumento", "clienteTipoDocumento", "pazYSalvoEmitidoAt", estado,
          UPPER(REGEXP_REPLACE(COALESCE("clienteDocumento", ''), '[[:space:].-]', '', 'g')) AS document_key,
          ${documentTypeKey(Prisma.sql`"clienteTipoDocumento"`)} AS document_type
        FROM "Credito" WHERE id = ${creditId}
      )
      SELECT credit.id, credit.estado, credit."clienteDocumento", credit."clienteTipoDocumento",
        credit."clienteNombre", credit."clienteTelefono", credit."clienteCorreo", credit."clienteDepartamento",
        credit."clienteCiudad", credit."clienteDireccion", credit."referenciaEquipo",
        selected."clienteDocumento" AS "selectedDocument", selected."clienteTipoDocumento" AS "selectedDocumentType",
        selected.estado AS "selectedState", selected."pazYSalvoEmitidoAt" AS "selectedFechaPazYSalvo",
        credit."pazYSalvoEmitidoAt" AS "fechaPazYSalvo"
      FROM "Credito" credit CROSS JOIN selected
      WHERE credit.id = selected.id OR (
        selected.estado NOT IN ('ANULADO', 'PAGADO') AND selected."pazYSalvoEmitidoAt" IS NULL
        AND credit.estado NOT IN ('ANULADO', 'PAGADO') AND credit."pazYSalvoEmitidoAt" IS NULL
        AND selected.document_key ~ '^[0-9A-Z]{5,20}$' AND selected.document_key !~ '^0+$'
        AND ${documentTypeKey(Prisma.sql`credit."clienteTipoDocumento"`)} = selected.document_type
        AND UPPER(REGEXP_REPLACE(COALESCE(credit."clienteDocumento", ''), '[[:space:].-]', '', 'g')) = selected.document_key
      )
      ORDER BY credit.id FOR UPDATE OF credit
    `;
    const current = credits.find(({ id }) => id === creditId);
    if (!current) throw new ClientPhoneUpdateError("CREDIT_NOT_FOUND", "Crédito no encontrado.", 404);
    if (current.estado === "ANULADO") {
      throw new ClientPhoneUpdateError("CREDIT_NOT_EDITABLE", "Abre un crédito activo o pagado para editar el celular.");
    }
    if (current.clienteDocumento !== current.selectedDocument ||
        current.clienteTipoDocumento !== current.selectedDocumentType ||
        current.estado !== current.selectedState ||
        current.fechaPazYSalvo?.getTime() !== current.selectedFechaPazYSalvo?.getTime()) {
      throw new ClientPhoneUpdateError("CREDIT_CHANGED", "El expediente cambió. Actualízalo e intenta nuevamente.");
    }
    if (current.clienteTelefono === phone) {
      return { phone, creditIds: credits.filter((credit) => credit.clienteTelefono === phone).map(({ id }) => id) };
    }
    if (current.clienteTelefono !== expectedPhone) {
      throw new ClientPhoneUpdateError("PHONE_CHANGED", "El celular cambió. Actualiza el expediente e intenta nuevamente.");
    }

    const changedIds = credits.filter((credit) => credit.clienteTelefono !== phone).map(({ id }) => id);
    const protectedIds = await findProtectedPhoneUpdates(tx, changedIds);
    if (protectedIds.has(creditId)) {
      throw new ClientPhoneUpdateError("SIGNATURE_PENDING", "Hay una firma o cambio de equipo en curso para este crédito. Espera a que termine para editar el celular.");
    }

    const eligible = credits.filter(({ id }) => !protectedIds.has(id));
    for (const credit of eligible) {
      if (credit.clienteTelefono === phone) continue;
      await tx.credito.update({ where: { id: credit.id }, data: { clienteTelefono: phone }, select: { id: true } });
      await recordClientPhoneUpdate(tx, credit, phone, actor);
    }
    return { phone, creditIds: eligible.map(({ id }) => id) };
  });
}
