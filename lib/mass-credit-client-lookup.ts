import "server-only";
import type { Credito } from "@/app/generated/prisma/client";
import { COLOMBIA_DEPARTMENT_OPTIONS } from "@/lib/colombia-locations";
import { composeCreditClientName, splitStoredCreditClientName } from "@/lib/credit-client-name";
import { normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";
import { isMassImportedCredit } from "@/lib/credit-import-flags";
import prisma from "@/lib/prisma";

type ClientCredit = Pick<Credito,
  "clienteNombre" | "clientePrimerNombre" | "clientePrimerApellido" | "clienteTelefono" |
  "clienteCorreo" | "clienteDireccion" | "clienteDepartamento" | "clienteCiudad" |
  "clienteFechaNacimiento" | "clienteFechaExpedicion" | "clienteGenero" | "equalityService"
> & {
  cliente: unknown;
  origen: string | null;
  nameMode: string | null;
  secondSurname: string | null;
};

// Same aliases as the customer phone editor. Never assume a missing document type is CC.
const documentKeys: Record<string, string[]> = {
  CEDULA_DE_CIUDADANIA: ["CC", "CEDULADECIUDADANIA"],
  CEDULA_DE_EXTRANJERIA: ["CE", "CEDULADEEXTRANJERIA"],
  PASAPORTE: ["PA", "PP", "PASAPORTE"],
  PPT: ["PPT"],
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

function nameParts(credit: ClientCredit, cliente: Record<string, unknown>) {
  const fullName = text(credit.clienteNombre);
  const unstructured = { nombres: "", primerApellido: "", segundoApellido: "" };
  // Old CSV imports put the first token in one column and the rest in another.
  // Only the new individual import stores explicit parts in the customer snapshot.
  const imported = isMassImportedCredit({
    equalityService: credit.equalityService, contratoSnapshot: { origen: credit.origen },
  });
  if (credit.nameMode === "FULL_NAME_ONLY" ||
      (imported && (!text(cliente.primerNombre) || !text(cliente.primerApellido)))) return unstructured;

  const firstSurname = text(credit.clientePrimerApellido) || text(cliente.primerApellido);
  if (!firstSurname) return unstructured;
  const firstNames = text(credit.clientePrimerNombre) || text(cliente.primerNombre);
  const secondSurname = text(credit.secondSurname ?? cliente.segundoApellido);
  const composed = composeCreditClientName({ firstNames, firstSurname, secondSurname });
  if (firstNames && composed.toUpperCase() === fullName.toUpperCase()) {
    return { nombres: firstNames, primerApellido: firstSurname, segundoApellido: secondSurname };
  }
  const parsed = splitStoredCreditClientName({ fullName, firstSurname });
  return parsed
    ? { nombres: parsed.firstNames, primerApellido: firstSurname, segundoApellido: parsed.secondSurname }
    : unstructured;
}

export async function lookupMassCreditClient(cedula: string, tipoDocumento: string) {
  const keys = documentKeys[tipoDocumento];
  // Select a single credit, including paid credits, with the same ordering as Clientes.
  // Do not fetch the rest of the contract, evidence, device or financial data.
  const [credit] = await prisma.$queryRaw<ClientCredit[]>`
    SELECT "clienteNombre", "clientePrimerNombre", "clientePrimerApellido", "clienteTelefono",
      "clienteCorreo", "clienteDireccion", "clienteDepartamento", "clienteCiudad", "clienteGenero",
      "clienteFechaNacimiento", "clienteFechaExpedicion", "equalityService",
      "contratoSnapshot"->'cliente' AS cliente, "contratoSnapshot"#>>'{origen,tipo}' AS origen,
      "contratoSnapshot"#>>'{dataCreditoIdentity,effective,nameMode}' AS "nameMode",
      "contratoSnapshot"#>>'{dataCreditoIdentity,effective,secondSurname}' AS "secondSurname"
    FROM "Credito"
    WHERE "clienteDocumento" = ${cedula} AND estado <> 'ANULADO'
      AND regexp_replace(translate(upper("clienteTipoDocumento"), 'ÁÉÍÓÚ', 'AEIOU'), '[[:space:]_.-]', '', 'g')
        = ANY(string_to_array(${keys.join(",")}, ','))
    ORDER BY "createdAt" DESC, id DESC LIMIT 1
  `;
  if (!credit) return null;

  const cliente = record(credit.cliente);
  if (cliente.cedula != null && String(cliente.cedula) !== cedula) return null;
  if (cliente.tipoDocumento != null) {
    const key = text(cliente.tipoDocumento).normalize("NFD").replace(/[\u0300-\u036f\s_.-]/g, "").toUpperCase();
    if (!keys.includes(key)) return null;
  }
  const references = Array.isArray(cliente.referenciasFamiliares) ? cliente.referenciasFamiliares : [];
  const first = record(references[0]);
  const second = record(references[1]);
  const department = text(credit.clienteDepartamento || cliente.departamento).toUpperCase();
  return {
    cedula, tipoDocumento, nombreCompleto: text(credit.clienteNombre),
    ...nameParts(credit, cliente),
    fechaExpedicion: credit.clienteFechaExpedicion?.toISOString().slice(0, 10) ?? "",
    fechaNacimiento: credit.clienteFechaNacimiento?.toISOString().slice(0, 10) ?? "",
    telefono: normalizeCreditContactPhoneInput(credit.clienteTelefono),
    correo: text(credit.clienteCorreo),
    direccion: text(credit.clienteDireccion),
    departamento: COLOMBIA_DEPARTMENT_OPTIONS.find(item => item.value === department || item.label === department)?.value ?? "",
    ciudad: text(credit.clienteCiudad),
    sexo: text(credit.clienteGenero),
    estadoCivil: text(cliente.estadoCivil),
    estrato: text(cliente.estrato),
    referenciaFamiliar1Nombre: text(first.nombre),
    referenciaFamiliar1Parentesco: text(first.parentesco),
    referenciaFamiliar1Telefono: normalizeCreditContactPhoneInput(text(first.telefono)),
    referenciaFamiliar2Nombre: text(second.nombre),
    referenciaFamiliar2Parentesco: text(second.parentesco),
    referenciaFamiliar2Telefono: normalizeCreditContactPhoneInput(text(second.telefono)),
  };
}
