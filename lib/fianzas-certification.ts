// Rehearsal only. This module never grants authority over funds or verifies files.
export type CertificationCut = {
  asOf: string;
  actorId: number;
  base: number;
  held: number;
  estimated: number;
  historical: number;
  receiptCount?: number;
  unresolvedCredits?: number;
  revision?: number;
};

export const evidenceLabels = {
  contract: "Convenio y anexos vigentes",
  title: "Titularidad y destino de los recursos",
  custody: "Custodia al instante del corte",
  transfers: "Giros y liquidaciones conciliados",
  tax: "Comisión e IVA desglosados",
  recovery: "Facultad de cobro y reparto del recobro",
  exclusions: "Retenciones y estimaciones segregadas",
} as const;

export type EvidenceKey = keyof typeof evidenceLabels;
type Ownership = "PENDIENTE" | "PROPIO" | "TERCEROS";

export type CertificationDraft = {
  ownership: Ownership;
  supportDate: string;
  amount: number | null;
  references: Partial<Record<EvidenceKey, string>>;
};

const colombia = new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/Bogota",
});

function time(iso: string) {
  if (typeof iso !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(iso)
    || !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0, 19) !== iso.slice(0, 19)) {
    throw new Error("La fecha del registro no es válida.");
  }
  return Date.parse(iso);
}

function cents(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validEvidenceCode(value: string) {
  // Use short, anonymous aliases. No names, identifiers, emails, URLs or account numbers.
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{2,31}$/.test(value) && !/\d{7}/.test(value);
}

export function assessCertification(cut: CertificationCut, draft: CertificationDraft) {
  const { asOf, actorId, base, held, estimated, historical, receiptCount = 0, unresolvedCredits = 0, revision = 0 } = cut;
  if (![base, held, estimated, historical, receiptCount, unresolvedCredits, revision].every(cents) ||
    unresolvedCredits > receiptCount || base + held + estimated !== historical ||
    !Number.isSafeInteger(actorId) || actorId <= 0) throw new Error("El administrador o los saldos del corte no son válidos.");
  const date = colombia.format(time(asOf));
  const ownership = draft.ownership === "PROPIO" || draft.ownership === "TERCEROS" ? draft.ownership : "PENDIENTE";
  const amount = draft.amount !== null && cents(draft.amount) ? draft.amount : null;
  const difference = amount === null ? null : amount - base;
  const supportDate = typeof draft.supportDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(draft.supportDate)
    ? draft.supportDate : null;
  const issues: string[] = [];
  if (unresolvedCredits) issues.push("Hay comparaciones de recibos incompletas o con diferencias. Revísalas en Conciliación histórica.");
  if (ownership === "TERCEROS") issues.push("La garantía externa requiere reclamación y verificación del derecho de recobro.");
  if (ownership === "PENDIENTE") issues.push("Identifica la titularidad del fondo.");
  if (supportDate !== date) issues.push("El soporte debe corresponder a la fecha del corte en Bogotá.");
  if (amount === null) issues.push("Ingresa el saldo del soporte en pesos con hasta dos decimales.");
  else if (difference !== 0) issues.push("Resuelve la diferencia entre el soporte y la base prudente.");
  if (!base) issues.push("No hay base prudente positiva para revisar.");
  const required = (Object.keys(evidenceLabels) as EvidenceKey[])
    .filter(key => key !== "exclusions" || held > 0 || estimated > 0);
  const references: CertificationDraft["references"] = {};
  for (const key of required) {
    const code = draft.references[key];
    if (code && validEvidenceCode(code)) references[key] = code;
  }
  const missing = required.filter(key => !references[key]);
  if (missing.length) issues.push(missing.length === 1 ? "Falta un soporte válido." : "Faltan " + missing.length + " soportes válidos.");
  return {
    cut: { asOf, actorId, base, held, estimated, historical, receiptCount, unresolvedCredits, revision },
    date, ownership, supportDate, amount,
    own: ownership === "PROPIO" ? amount : 0,
    thirdParty: ownership === "TERCEROS" ? amount : 0,
    unassigned: ownership === "PENDIENTE" ? amount : 0,
    difference, references, required, missing, issues,
  };
}

type Review = ReturnType<typeof assessCertification>;
type Event = { actorId: number; at: string; action: "PREPARACION" | "APROBACION_SIMULADA" };
export type LocalReview = { id: string; review: Review; events: readonly Event[] };

export function prepareCertification(cut: CertificationCut, draft: CertificationDraft, id: string, at: string): LocalReview {
  const review = assessCertification(cut, draft);
  if (time(at) < time(cut.asOf)) throw new Error("La preparación es anterior al corte.");
  if (review.issues.length || typeof id !== "string" || !/^[a-z0-9_-]{16,80}$/i.test(id)) {
    throw new Error("Revisa el expediente antes de prepararlo.");
  }
  return { id, review, events: [{ action: "PREPARACION", actorId: cut.actorId, at }] };
}

export function approveCertification(cut: CertificationCut, draft: CertificationDraft, prepared: LocalReview, at: string): LocalReview {
  const initial = prepareCertification(cut, draft, prepared.id, prepared.events[0]?.at);
  if (JSON.stringify(initial) !== JSON.stringify(prepared) || time(at) < time(initial.events[0].at)) {
    throw new Error("La preparación cambió o ya se aprobó. Vuelve a revisar el expediente.");
  }
  return { ...initial, events: [...initial.events, { action: "APROBACION_SIMULADA", actorId: cut.actorId, at }] };
}

// Export only a rebuilt, minimal report. The host labels even a successful rehearsal as blocked.
export function certificationReport(cut: CertificationCut, draft: CertificationDraft, record: LocalReview | null) {
  let checked: LocalReview | null = null;
  if (record) {
    checked = prepareCertification(cut, draft, record.id, record.events[0]?.at);
    if (record.events.length === 2) checked = approveCertification(cut, draft, checked, record.events[1].at);
    if (JSON.stringify(checked) !== JSON.stringify(record)) throw new Error("El expediente cambió. Repite la revisión.");
  }
  return {
    version: 1, mode: "SIMULATION", currency: "COP", unit: "centavos", timeZone: "America/Bogota",
    certified: false, executable: false, authorizedAmount: 0,
    notice: "Ensayo local sin firma, validación de archivos ni segundo aprobador. Ejecución real bloqueada.",
    status: checked?.events.length === 2 ? "APROBACION_SIMULADA" : checked ? "PREPARADO" : "BORRADOR",
    id: checked?.id ?? null, review: checked?.review ?? assessCertification(cut, draft), events: checked?.events ?? [],
  };
}
