export const CREDIT_AUTHORIZATION_VERSION = "1";

export const CREDIT_AUTHORIZATION_ITEMS = [
  {
    key: "tratamientoDatos",
    label: "Tratamiento de datos personales",
    text: "Autorizo el tratamiento de mis datos personales para la solicitud, contratación y administración del crédito, según la política de tratamiento de datos de FINSER PAY S.A.S.",
    required: true,
  },
  {
    key: "centralesRiesgo",
    label: "Consultas y reportes a centrales de riesgo",
    text: "Autorizo las consultas y reportes de mi información financiera, crediticia y comportamiento de pago a las centrales de riesgo y operadores autorizados.",
    required: true,
  },
  {
    key: "gestionCartera",
    label: "Gestión de cartera y cobranza",
    text: "Autorizo las gestiones de administración de cartera y cobranza relacionadas con mi crédito por los canales autorizados.",
    required: true,
  },
  {
    key: "whatsappCredito",
    label: "Información del crédito por WhatsApp (opcional)",
    text: "Autorizo el envío de información de mi crédito, plan de pagos, recibos y notificaciones al número de WhatsApp registrado. Mi elección de este canal no condiciona el crédito.",
    required: false,
  },
  {
    key: "comunicacionesComerciales",
    label: "Comunicaciones comerciales (opcional)",
    text: "Autorizo de manera independiente el envío de ofertas, promociones y otras comunicaciones comerciales de FINSER PAY S.A.S. al número de WhatsApp registrado. Mi decisión no condiciona el crédito.",
    required: false,
  },
] as const;

export type CreditAuthorizationKey = (typeof CREDIT_AUTHORIZATION_ITEMS)[number]["key"];
export type CreditAuthorizationChoices = Record<CreditAuthorizationKey, boolean>;

export type CreditAuthorizationChecklist = {
  version: typeof CREDIT_AUTHORIZATION_VERSION;
  choices: CreditAuthorizationChoices;
  statements: Array<{ key: CreditAuthorizationKey; text: string; required: boolean }>;
};

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function createEmptyCreditAuthorizationChoices(): CreditAuthorizationChoices {
  return {
    tratamientoDatos: false,
    centralesRiesgo: false,
    gestionCartera: false,
    whatsappCredito: false,
    comunicacionesComerciales: false,
  };
}

export function readCreditAuthorizationChoices(value: unknown): CreditAuthorizationChoices | null {
  const input = record(value);
  if (!input || (input.version !== undefined && input.version !== CREDIT_AUTHORIZATION_VERSION)) return null;
  const choices = createEmptyCreditAuthorizationChoices();
  for (const item of CREDIT_AUTHORIZATION_ITEMS) {
    if (typeof input[item.key] !== "boolean") return null;
    choices[item.key] = input[item.key] as boolean;
  }
  return choices;
}

export function hasRequiredCreditAuthorizations(value: unknown) {
  const choices = readCreditAuthorizationChoices(value);
  return Boolean(choices && CREDIT_AUTHORIZATION_ITEMS.every(item => !item.required || choices[item.key]));
}

/** Server-generated text and version that are rendered in the document the holder signs. */
export function createCreditAuthorizationChecklist(value: unknown): CreditAuthorizationChecklist | null {
  const choices = readCreditAuthorizationChoices(value);
  if (!choices || !hasRequiredCreditAuthorizations(choices)) return null;
  return {
    version: CREDIT_AUTHORIZATION_VERSION,
    choices,
    statements: CREDIT_AUTHORIZATION_ITEMS.map(({ key, text, required }) => ({ key, text, required })),
  };
}

/** The signed document must contain the exact known version and wording. */
export function readSignedCreditAuthorizationChecklist(value: unknown): CreditAuthorizationChecklist | null {
  const input = record(value);
  if (!input || input.version !== CREDIT_AUTHORIZATION_VERSION || !Array.isArray(input.statements)) return null;
  const canonical = createCreditAuthorizationChecklist(input.choices);
  if (!canonical || input.statements.length !== canonical.statements.length) return null;
  return canonical.statements.every((statement, index) => {
    const found = record((input.statements as unknown[])[index]);
    return found?.key === statement.key && found.text === statement.text && found.required === statement.required;
  }) ? canonical : null;
}
