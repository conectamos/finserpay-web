import { COLOMBIA_DEPARTMENT_OPTIONS } from "@/lib/colombia-locations";
import { composeCreditClientName } from "@/lib/credit-client-name";
import {
  DOCUMENT_TYPE_OPTIONS,
  MARITAL_STATUS_OPTIONS,
  SOCIOECONOMIC_STRATUM_OPTIONS,
} from "@/lib/credit-client-options";
import { validateCreditClientForm, type CreditClientField } from "@/lib/credit-client-validation";
import { normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";

// These fields belong only to the individual form. CSV columns stay independent.
export const INDIVIDUAL_DEFAULTS = {
  nombres: "",
  primerApellido: "",
  segundoApellido: "",
  tipoDocumento: "CEDULA_DE_CIUDADANIA",
  fechaExpedicion: "",
  departamento: "",
  ciudad: "",
  estadoCivil: "",
  estrato: "",
  referenciaFamiliar1Nombre: "",
  referenciaFamiliar1Parentesco: "",
  referenciaFamiliar1Telefono: "",
  referenciaFamiliar2Nombre: "",
  referenciaFamiliar2Parentesco: "",
  referenciaFamiliar2Telefono: "",
  marca: "",
};

export type IndividualFields = typeof INDIVIDUAL_DEFAULTS;
type IndividualInput = Partial<Record<
  keyof IndividualFields | "cedula" | "fechaNacimiento" | "telefono" | "correo" | "sexo" | "direccion" | "referencia",
  unknown
>>;
export type IndividualErrors = Partial<Record<
  CreditClientField | "clienteSegundoApellido" | "marca" | "referencia", string
>>;

function text(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

// Both the client preview and transactional revalidation use the factory's
// manual-entry rules. No name or document is treated as externally verified.
export function readIndividualCredit(row: IndividualInput) {
  const values = {
    clientePrimerNombre: text(row.nombres),
    clientePrimerApellido: text(row.primerApellido),
    clienteTipoDocumento: text(row.tipoDocumento),
    clienteDocumento: text(row.cedula),
    clienteFechaExpedicion: text(row.fechaExpedicion),
    clienteFechaNacimiento: text(row.fechaNacimiento),
    clienteTelefono: normalizeCreditContactPhoneInput(text(row.telefono)),
    clienteCorreo: text(row.correo),
    clienteDepartamento: text(row.departamento),
    clienteCiudad: text(row.ciudad),
    clienteGenero: text(row.sexo),
    clienteEstadoCivil: text(row.estadoCivil),
    clienteEstrato: text(row.estrato),
    clienteDireccion: text(row.direccion),
    referenciaFamiliar1Nombre: text(row.referenciaFamiliar1Nombre),
    referenciaFamiliar1Parentesco: text(row.referenciaFamiliar1Parentesco),
    referenciaFamiliar1Telefono: normalizeCreditContactPhoneInput(text(row.referenciaFamiliar1Telefono)),
    referenciaFamiliar2Nombre: text(row.referenciaFamiliar2Nombre),
    referenciaFamiliar2Parentesco: text(row.referenciaFamiliar2Parentesco),
    referenciaFamiliar2Telefono: normalizeCreditContactPhoneInput(text(row.referenciaFamiliar2Telefono)),
  };
  const segundoApellido = text(row.segundoApellido);
  const nombre = composeCreditClientName({
    firstNames: values.clientePrimerNombre,
    firstSurname: values.clientePrimerApellido,
    secondSurname: segundoApellido,
  });
  const errors: IndividualErrors = validateCreditClientForm(values).errors;
  if (!DOCUMENT_TYPE_OPTIONS.some(option => option.value === values.clienteTipoDocumento)) {
    errors.clienteTipoDocumento = "Selecciona el tipo de documento.";
  }
  if (!/^\d{5,15}$/.test(values.clienteDocumento)) {
    errors.clienteDocumento = "Ingresa de 5 a 15 dígitos, sin puntos ni espacios.";
  }
  if (!COLOMBIA_DEPARTMENT_OPTIONS.some(option => option.value === values.clienteDepartamento)) {
    errors.clienteDepartamento = "Selecciona el departamento.";
  }
  if (!MARITAL_STATUS_OPTIONS.some(option => option.value === values.clienteEstadoCivil)) {
    errors.clienteEstadoCivil = "Selecciona el estado civil.";
  }
  if (!SOCIOECONOMIC_STRATUM_OPTIONS.includes(values.clienteEstrato)) {
    errors.clienteEstrato = "Selecciona el estrato.";
  }
  if (values.clientePrimerNombre.length > 90) errors.clientePrimerNombre = "Los nombres admiten hasta 90 caracteres.";
  if (values.clientePrimerApellido.length > 90) errors.clientePrimerApellido = "El primer apellido admite hasta 90 caracteres.";
  if (segundoApellido.length > 90) errors.clienteSegundoApellido = "El segundo apellido admite hasta 90 caracteres.";

  const marca = text(row.marca);
  const modelo = text(row.referencia);
  if (!marca) errors.marca = "Ingresa la marca del equipo.";
  if (!modelo) errors.referencia = "Ingresa el modelo o la referencia.";
  const referencia = modelo.toUpperCase().startsWith(marca.toUpperCase() + " ")
    ? modelo
    : [marca, modelo].filter(Boolean).join(" ");
  return { values, nombre, segundoApellido, marca, modelo, referencia, errors };
}
