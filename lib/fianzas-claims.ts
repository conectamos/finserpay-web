import { fianzaBlock, isFianzaCreditId, type FianzaSnapshot } from "./fianzas-simulation";

// Independent exercise for third-party guarantees. There is no account, credit
// mutation or internal-fund destination in this model. Amounts are COP cents.
export const claimEvidence = {
  registration: "Registro ante el garante",
  acceptance: "Aceptación de la garantía",
  note: "Pagaré y endoso aplicable",
  statement: "Estado de cuenta al corte",
} as const;

export const refusalReasons = {
  evidence: "Soportes incompletos",
  coverage: "Fuera de cobertura",
  conditions: "Condiciones sin cumplir",
} as const;

export type ClaimAction =
  | { kind: "submit"; amount: number; evidence: Record<keyof typeof claimEvidence, boolean> }
  | { kind: "recognize"; amount: number }
  | { kind: "reject"; reason: keyof typeof refusalReasons }
  | { kind: "payment"; amount: number }
  | { kind: "recovery"; amount: number; holderConfirmed: boolean; channel: "direct" | "agency"; mandateConfirmed: boolean };

export type ClaimEvent = {
  creditId: number;
  actorId: number;
  reference: string;
  at: string;
  asOf: string;
  version: number;
  action: ClaimAction;
};

export type ClaimPosition = {
  principal: number;
  requested: number;
  recognized: number;
  paid: number;
  recovered: number;
  rejected: boolean;
};

export type ClaimBook = {
  asOf: string;
  positions: ReadonlyMap<number, ClaimPosition>;
  history: readonly (ClaimEvent & { before: ClaimPosition; after: ClaimPosition })[];
};

function time(value: string) {
  const parsed = Date.parse(value);
  if (typeof value !== "string" || !Number.isFinite(parsed) ||
    new Date(parsed).toISOString() !== value.replace(/(:\d\d)Z$/, "$1.000Z")) {
    throw new Error("La fecha del ensayo no es válida.");
  }
  return parsed;
}

export function startClaimBook(snapshot: FianzaSnapshot): ClaimBook {
  time(snapshot.asOf);
  return { asOf: snapshot.asOf, positions: new Map(), history: [] };
}

export function claimStatus(p: ClaimPosition | undefined) {
  if (!p) return "Sin radicar";
  if (p.rejected) return "Rechazada";
  if (!p.recognized) return "Radicada";
  if (!p.paid) return "Reconocida";
  if (p.paid < p.recognized) return "Pago parcial";
  return p.paid === p.recovered ? "Recobro completo" : "Pago completo";
}

function checkAmount(value: number, ceiling: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > ceiling) {
    throw new Error("El valor debe ser positivo y no superar el saldo de esta etapa.");
  }
}

function advance(before: ClaimPosition, action: ClaimAction): ClaimPosition {
  if (before.rejected) throw new Error("El expediente rechazado está cerrado.");
  if (action.kind === "submit") {
    if (before.requested) throw new Error("Este crédito ya tiene un expediente.");
    for (const key of Object.keys(claimEvidence) as (keyof typeof claimEvidence)[]) {
      if (action.evidence?.[key] !== true) throw new Error("Falta verificar un soporte de la reclamación.");
    }
    checkAmount(action.amount, before.principal);
    return { ...before, requested: action.amount };
  }
  if (!before.requested) throw new Error("Primero radica la reclamación simulada.");
  if (action.kind === "recognize" || action.kind === "reject") {
    if (before.recognized) throw new Error("Ya se registró la respuesta del garante.");
    if (action.kind === "reject") {
      if (!Object.hasOwn(refusalReasons, action.reason)) throw new Error("Indica el motivo del rechazo.");
      return { ...before, rejected: true };
    }
    checkAmount(action.amount, before.requested);
    return { ...before, recognized: action.amount };
  }
  if (action.kind === "payment") {
    checkAmount(action.amount, before.recognized - before.paid);
    return { ...before, paid: before.paid + action.amount };
  }
  if (action.kind === "recovery") {
    if (action.holderConfirmed !== true || !(
      (action.channel === "direct" && action.mandateConfirmed === false) ||
      (action.channel === "agency" && action.mandateConfirmed === true)
    )) throw new Error("Verifica la titularidad del garante y el mandato cuando corresponda.");
    checkAmount(action.amount, before.paid - before.recovered);
    return { ...before, recovered: before.recovered + action.amount };
  }
  throw new Error("El movimiento no corresponde a este ensayo.");
}

export function recordClaim(snapshot: FianzaSnapshot, book: ClaimBook, event: ClaimEvent): ClaimBook {
  const { actorId, creditId, version, at, asOf } = event;
  if (book.asOf !== snapshot.asOf || asOf !== book.asOf || !isFianzaCreditId(actorId) ||
    !isFianzaCreditId(creditId) || book.history.length !== version) {
    throw new Error("Verifica el corte, el responsable y la versión del expediente.");
  }
  const instant = time(at);
  if (instant < time(book.history.at(-1)?.at ?? asOf) || instant > Date.now()) {
    throw new Error("La fecha está fuera de la secuencia del ensayo.");
  }
  const reference = event.reference.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(reference)) {
    throw new Error("Usa una referencia de prueba corta con letras, números o guiones.");
  }
  if (book.history.some(h => h.reference === reference)) {
    throw new Error("Esta referencia ya figura en el ensayo.");
  }
  const matches = snapshot.credits.filter(c => c.id === creditId);
  const credit = matches[0];
  if (matches.length !== 1 || fianzaBlock(credit) || !credit.components) {
    throw new Error("El crédito no es elegible para el ensayo.");
  }
  const principal = credit.components.capital;
  const before = book.positions.get(creditId) ?? {
    principal, requested: 0, recognized: 0, paid: 0, recovered: 0, rejected: false,
  };
  if (before.principal !== principal) throw new Error("Cambió el capital del expediente.");
  const action = structuredClone(event.action);
  const after = advance(before, action);
  const entry = { actorId, creditId, at, asOf, reference, version, action, before, after };
  return { asOf, positions: new Map(book.positions).set(creditId, after), history: [...book.history, entry] };
}
