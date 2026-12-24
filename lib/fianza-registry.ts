export type ClaimSourceLine = {
  row: number;
  credit: string;
  daysOverdue: number;
  overdue: number;
  balance: number;
};

type RecordedDocument = {
  reference: string;
  date: string;
  amount: number;
  support: string;
};

export type ClaimLine = ClaimSourceLine & {
  status: "PENDIENTE_RADICACION" | "EXCLUIDO" | "RADICADO" | "RECONOCIDO" | "RECHAZADO" | "PAGO_PARCIAL" | "PAGO_CONFIRMADO";
  filed?: RecordedDocument;
  decision?: RecordedDocument;
  payment?: RecordedDocument;
  exclusion?: RecordedDocument;
};

export type ClaimSeed = {
  id: string;
  source: string;
  asOf: string;
  lines: ClaimSourceLine[];
};

export type ClaimBatch = Omit<ClaimSeed, "lines"> & { lines: ClaimLine[] };

export type ClaimCommand = {
  kind: "file" | "decide" | "payment" | "exclude";
  expectedVersion: number;
  creditIds: string[];
  reference: string;
  date: string;
  amounts: Record<string, number>;
  support: string;
};

type AuditChange = { credit: string; before: ClaimLine; after: ClaimLine };

type ImportEntry = {
  kind: "import";
  actor: string;
  at: string;
  version: 0;
  reference?: never;
  date?: never;
  support?: never;
  changes: [];
};

type ActivityEntry = {
  kind: ClaimCommand["kind"];
  actor: string;
  at: string;
  version: number;
  reference: string;
  date: string;
  support: string;
  command: ClaimCommand;
  changes: AuditChange[];
};

export type Registry = {
  version: number;
  batch: ClaimBatch;
  history: Array<ImportEntry | ActivityEntry>;
};

const claimDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota", dateStyle: "short" });

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function plain(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max &&
    ![...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

function validDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function validTime(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    validDay(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function validCredit(value: unknown): value is string {
  return typeof value === "string" && /^(?:[0-9]{1,20}|FC-[A-Z0-9]{1,24}(?:-[A-Z0-9]{1,12})?)$/.test(value);
}

function validCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function reportDay(asOf: string) {
  return validDay(asOf) ? asOf : claimDay.format(new Date(asOf));
}

function auditIdentity(actor: string, at: string) {
  requireValid(plain(actor, 80) && validTime(at), "El responsable o la fecha del registro son inválidos.");
  return { actor: actor.trim(), at: new Date(at).toISOString() };
}

export function createRegistry(seed: ClaimSeed, actor: string, at: string): Registry {
  const identity = auditIdentity(actor, at);
  requireValid(record(seed) && typeof seed.id === "string" && /^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(seed.id) &&
    plain(seed.source, 180) && (validDay(seed.asOf) || validTime(seed.asOf)) && Array.isArray(seed.lines) &&
    seed.lines.length > 0 && seed.lines.length <= 250, "Revisa la identificación y el corte del lote.");
  requireValid(validDay(seed.asOf) ? seed.asOf <= claimDay.format(new Date(identity.at)) :
    Date.parse(seed.asOf) <= Date.parse(identity.at),
    "El registro no puede ser anterior al corte de la cartera.");

  const credits = new Set<string>();
  const rows = new Set<number>();
  let totalBalance = 0;
  const lines = seed.lines.map((line): ClaimLine => {
    requireValid(record(line) && validCredit(line.credit) && Number.isSafeInteger(line.row) && line.row > 1 &&
      Number.isSafeInteger(line.daysOverdue) && line.daysOverdue > 0,
    "Hay un crédito con folio, fila o mora inválida.");
    requireValid(!credits.has(line.credit) && !rows.has(line.row), "El lote tiene créditos o filas repetidas.");
    requireValid(validCents(line.balance) && validCents(line.overdue) && line.overdue > 0 && line.overdue <= line.balance,
      "El valor vencido y el saldo de un crédito no concilian.");
    totalBalance += line.balance;
    requireValid(Number.isSafeInteger(totalBalance), "El total del lote supera la precisión disponible.");
    credits.add(line.credit);
    rows.add(line.row);
    return { row: line.row, credit: line.credit, daysOverdue: line.daysOverdue, overdue: line.overdue,
      balance: line.balance, status: "PENDIENTE_RADICACION" };
  });
  return { version: 0, batch: { id: seed.id, source: seed.source.trim(), asOf: seed.asOf, lines },
    history: [{ kind: "import", version: 0, ...identity, changes: [] }] };
}

function normalizedCommand(state: Registry, cmd: ClaimCommand, at: string): ClaimCommand {
  requireValid(record(cmd) && (cmd.kind === "file" || cmd.kind === "decide" || cmd.kind === "payment" || cmd.kind === "exclude") &&
    cmd.expectedVersion === state.version, "El registro cambió. Consulta la versión actual.");
  requireValid(plain(cmd.reference, 80) && /^[A-Z0-9][A-Z0-9._/-]{0,79}$/i.test(cmd.reference.trim()) &&
    plain(cmd.support, 120), cmd.kind === "exclude" ? "Indica una referencia y el motivo de la exclusión." :
    "Indica una referencia y el identificador del soporte.");
  requireValid(validDay(cmd.date) && cmd.date >= reportDay(state.batch.asOf) &&
    cmd.date <= claimDay.format(new Date(at)), "La fecha debe estar entre el corte y el día de registro.");
  requireValid(Array.isArray(cmd.creditIds) && cmd.creditIds.length > 0 && cmd.creditIds.length <= state.batch.lines.length &&
    cmd.creditIds.every(validCredit) && new Set(cmd.creditIds).size === cmd.creditIds.length &&
    record(cmd.amounts) && Object.keys(cmd.amounts).length === cmd.creditIds.length &&
    cmd.creditIds.every(key => Object.hasOwn(cmd.amounts, key) && validCents(cmd.amounts[key])),
    "Selecciona créditos únicos e indica el importe de cada uno.");

  const selection = new Set(cmd.creditIds);
  const creditIds = state.batch.lines.map(line => line.credit).filter(credit => selection.has(credit));
  requireValid(creditIds.length === cmd.creditIds.length, "Algún crédito no pertenece al lote.");
  return {
    kind: cmd.kind, expectedVersion: cmd.expectedVersion, reference: cmd.reference.trim().toUpperCase(),
    date: cmd.date, support: cmd.support.trim(),
    creditIds, amounts: Object.fromEntries(creditIds.map(credit => [credit, cmd.amounts[credit]])),
  };
}

function advance(line: ClaimLine, cmd: ClaimCommand): ClaimLine {
  const { reference, date, support } = cmd;
  const amount = cmd.amounts[line.credit];
  const document = { reference, date, amount, support };
  if (cmd.kind === "exclude") {
    requireValid(line.status === "PENDIENTE_RADICACION", "Solo se pueden excluir créditos pendientes de radicación.");
    requireValid(amount === 0, "La exclusión se registra con importe cero.");
    return { ...line, status: "EXCLUIDO", exclusion: document };
  }
  requireValid(line.status !== "EXCLUIDO", "El crédito quedó excluido de la reclamación.");
  if (cmd.kind === "file") {
    requireValid(line.status === "PENDIENTE_RADICACION", "Un crédito seleccionado ya tiene radicado.");
    requireValid(amount > 0 && amount <= line.balance,
      "Ingresa el importe solicitado. Debe ser positivo y no superar el saldo del corte.");
    return { ...line, status: "RADICADO", filed: document };
  }
  if (cmd.kind === "decide") {
    requireValid(line.status === "RADICADO" && line.filed && date >= line.filed.date,
      "La respuesta debe ser posterior o simultánea a la radicación registrada.");
    requireValid(amount <= line.filed.amount, "El importe reconocido no puede superar el solicitado.");
    return { ...line, status: amount > 0 ? "RECONOCIDO" : "RECHAZADO", decision: document };
  }
  requireValid((line.status === "RECONOCIDO" || line.status === "PAGO_PARCIAL") &&
    line.decision && date >= (line.payment?.date ?? line.decision.date),
  "El giro exige una respuesta reconocida y una fecha igual o posterior al último movimiento del crédito.");
  const accumulated = (line.payment?.amount ?? 0) + amount;
  requireValid(amount > 0 && Number.isSafeInteger(accumulated) && accumulated <= line.decision.amount,
    "El giro debe ser positivo y no superar el valor reconocido pendiente.");
  return { ...line, status: accumulated === line.decision.amount ? "PAGO_CONFIRMADO" : "PAGO_PARCIAL",
    payment: { ...document, amount: accumulated } };
}

export function applyClaimCommand(state: Registry, command: ClaimCommand, actor: string, at: string): Registry {
  const identity = auditIdentity(actor, at);
  const last = state.history.at(-1);
  requireValid(last && identity.at >= last.at, "La fecha es anterior al último registro.");
  const cmd = normalizedCommand(state, command, identity.at);
  if (cmd.kind === "payment") {
    requireValid(!state.history.some(entry => entry.kind === "payment" && entry.reference === cmd.reference),
      "Ya se registró un giro con esta referencia.");
  }
  const ids = new Set(cmd.creditIds);
  const changes: AuditChange[] = [];
  const lines = state.batch.lines.map(line => {
    if (!ids.has(line.credit)) return line;
    const after = advance(line, cmd);
    changes.push({ credit: line.credit, before: line, after });
    return after;
  });
  const { kind, reference, date, support } = cmd;
  const version = state.version + 1;
  return {
    version, batch: { ...state.batch, lines },
    history: [...state.history, { kind, ...identity, version, reference, date, support, command: cmd, changes }],
  };
}

// A stored projection must match the history when each administrative event
// is replayed. Replaying an event here never calls a payment or a credit service.
export function validateRegistry(value: unknown): Registry {
  requireValid(record(value) && record(value.batch) && Array.isArray(value.history) &&
    value.history.length > 0 && Array.isArray(value.batch.lines), "El registro guardado está incompleto.");
  const saved = value as Registry;
  const [first, ...later] = saved.history;
  requireValid(record(first) && first.kind === "import", "Falta el evento de carga del lote.");
  let registry = createRegistry(saved.batch, first.actor, first.at);
  for (const entry of later) {
    requireValid(record(entry) && entry.kind !== "import", "El historial tiene un tipo de evento inválido.");
    registry = applyClaimCommand(registry, entry.command, entry.actor, entry.at);
  }
  requireValid(JSON.stringify(registry) === JSON.stringify(saved), "El historial local y el estado del lote difieren.");
  return registry;
}
