import { type ClaimCommand, type ClaimSeed, type Registry, applyClaimCommand, createRegistry, validateRegistry } from "./fianza-registry";
import { type ClaimPortfolioCross, checkClaimPortfolioCross } from "./fianza-registry-cross";

// This adapter deliberately receives an already authorized, transactional database port.
// It neither connects to production nor uses the application's payment or collection services.
export type ClaimRegistryTransaction = {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

export type ClaimRegistryDatabase = {
  transaction<T>(work: (tx: ClaimRegistryTransaction) => Promise<T>): Promise<T>;
};

export type ClaimRegistryAccess = {
  authorize(
    tx: ClaimRegistryTransaction, action: "read" | "initialize" | "import" | "update" | "recordCross", actor: string,
  ): Promise<boolean>;
  // Resolve the credit identity from the authoritative portfolio using the same transaction.
  // The future SQL adapter must verify a single active Credito.id for each supplied folio.
  resolveCreditIds(tx: ClaimRegistryTransaction, folios: readonly string[]): Promise<Record<string, number>>;
};

export class PostgresRegistryAccessDenied extends Error {}
export class PostgresRegistryConflict extends Error {}
export class PostgresRegistryInputError extends Error {}
export class PostgresRegistryNotFound extends Error {}
export class PostgresRegistryIntegrityError extends Error {}

type SavedRegistry = {
  current: Registry;
  origin: string;
  loadOperation: string;
  loadActor: string;
  loadKind: "INITIAL" | "IMPORT";
  loadedVersion: number;
  eventKeys: Map<string, number>;
  identities: Record<string, number>;
};

type SavedCross = {
  snapshot: ClaimPortfolioCross;
  actor: string;
  at: string;
  operationId: string;
};

function checkBatchId(id: string) {
  if (typeof id !== "string" || !/^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(id)) {
    throw new PostgresRegistryInputError("Identificación de lote inválida.");
  }
}

function checkOperationId(id: string) {
  if (typeof id !== "string" || !/^[A-Z0-9_-]{16,80}$/i.test(id)) {
    throw new PostgresRegistryInputError("Identificación de la operación inválida.");
  }
}

function checkActor(actor: string) {
  if (typeof actor !== "string" || actor.trim().length === 0 || actor.length > 80 ||
      [...actor].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
    throw new PostgresRegistryInputError("Responsable inválido.");
  }
  return actor.trim();
}

function inputError(error: unknown): PostgresRegistryInputError {
  return new PostgresRegistryInputError(error instanceof Error ? error.message : "Revisa los datos de la reclamación.");
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function normalizedCross(value: unknown, registry: Registry): ClaimPortfolioCross {
  // The same instant and folio order yield the same stored projection even if
  // an idempotent request used a different order or omitted zero milliseconds.
  const folios = registry.batch.lines.map(line => line.credit);
  const checked = checkClaimPortfolioCross(value, registry.batch.id, folios);
  if (checked.rows.some(row => row.number !== null && typeof row.number !== "string")) {
    throw new Error("El número de crédito del cruce debe conservarse como texto.");
  }
  const asOf = new Date(checked.asOf).toISOString();
  if (asOf !== checked.asOf && asOf.replace(".000Z", "Z") !== checked.asOf) {
    throw new Error("La fecha de corte del cruce no es válida.");
  }
  const rowsByFolio = new Map(checked.rows.map(row => [row.credit, row]));
  return { batchId: checked.batchId, asOf, rows: folios.map(folio => rowsByFolio.get(folio)!) };
}

function canonicalOrigin(registry: Registry) {
  const first = registry.history[0];
  return JSON.stringify(createRegistry(registry.batch, first.actor, first.at).batch);
}

function registryAtVersion(registry: Registry, version: number) {
  const first = registry.history[0];
  let reconstructed = createRegistry(registry.batch, first.actor, first.at);
  for (const event of registry.history.slice(1, version + 1)) {
    if (event.kind === "import") throw new PostgresRegistryIntegrityError("La bitácora contiene una carga duplicada.");
    reconstructed = applyClaimCommand(reconstructed, event.command, event.actor, event.at);
  }
  return reconstructed;
}

async function databaseTime(tx: ClaimRegistryTransaction): Promise<string> {
  const result = await tx.query(
    `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at`,
  );
  const recordedAt = result.rows[0]?.recorded_at;
  if (typeof recordedAt !== "string" || !Number.isFinite(Date.parse(recordedAt))) {
    throw new PostgresRegistryIntegrityError("No se pudo verificar la hora del registro.");
  }
  return recordedAt;
}

async function loadRegistry(tx: ClaimRegistryTransaction, batchId: string, write: boolean): Promise<SavedRegistry | null> {
  // Mutations obtain the row lock before taking a fresh statement snapshot. Reads
  // gather the projection, events and identities atomically without a write lock.
  if (write) {
    const locked = await tx.query(
      "SELECT version FROM fianza_claim_registry WHERE batch_id = $1 FOR UPDATE", [batchId],
    );
    if (!locked.rows.length) return null;
  }
  const result = await tx.query(
    `SELECT version, origin_text, projection_text, load_operation, load_actor, load_kind, loaded_version,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('version', e.version, 'operation_id', e.operation_id,
           'event_text', e.event_text) ORDER BY e.version)
         FROM fianza_claim_event e WHERE e.batch_id = r.batch_id
       ), '[]'::jsonb) AS events,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('folio', i.folio, 'credit_id', i.credit_id))
         FROM fianza_claim_credit_identity i WHERE i.batch_id = r.batch_id
       ), '[]'::jsonb) AS bindings
       FROM fianza_claim_registry r WHERE r.batch_id = $1`, [batchId],
  );
  if (!result.rows.length) return null;
  const row = result.rows[0];

  try {
    if (typeof row.projection_text !== "string" || typeof row.origin_text !== "string" ||
        typeof row.load_operation !== "string" || typeof row.load_actor !== "string" ||
        (row.load_kind !== "INITIAL" && row.load_kind !== "IMPORT") ||
        typeof row.loaded_version !== "number" || !Number.isInteger(row.loaded_version) || row.loaded_version < 0 ||
        !Array.isArray(row.events) || !Array.isArray(row.bindings)) {
      throw new Error();
    }
    const current = validateRegistry(JSON.parse(row.projection_text));
    if (current.batch.id !== batchId || row.version !== current.version ||
        row.origin_text !== canonicalOrigin(current) || row.events.length !== current.history.length ||
        row.loaded_version > current.version || (row.load_kind === "INITIAL" && row.loaded_version !== 0)) {
      throw new Error();
    }

    const eventKeys = new Map<string, number>();
    row.events.forEach((event, index) => {
      if (event.version !== index || typeof event.operation_id !== "string" ||
          typeof event.event_text !== "string" || eventKeys.has(event.operation_id) ||
          event.event_text !== JSON.stringify(current.history[index]) ||
          (index <= (row.loaded_version as number) ? event.operation_id !== "@historical:" + index :
            !/^[A-Z0-9_-]{16,80}$/i.test(event.operation_id))) {
        throw new Error();
      }
      eventKeys.set(event.operation_id, index);
    });
    if (row.bindings.length !== current.batch.lines.length) throw new Error();
    const rawIdentities = Object.fromEntries(row.bindings.map(binding => [binding.folio, binding.credit_id]));
    const identities = normalizeIdentities(current, rawIdentities);
    return {
      current, origin: row.origin_text, loadOperation: row.load_operation, loadActor: row.load_actor,
      loadKind: row.load_kind, loadedVersion: row.loaded_version, eventKeys, identities,
    };
  } catch {
    throw new PostgresRegistryIntegrityError("La proyección no concilia con la bitácora persistente.");
  }
}

async function requireRegistry(tx: ClaimRegistryTransaction, batchId: string, write: boolean): Promise<SavedRegistry> {
  const saved = await loadRegistry(tx, batchId, write);
  if (!saved) throw new PostgresRegistryNotFound("El lote todavía no se ha registrado.");
  return saved;
}

async function loadCrossHistory(tx: ClaimRegistryTransaction, saved: SavedRegistry): Promise<SavedCross[]> {
  const result = await tx.query(
    `SELECT operation_id, recorded_by, snapshot_text,
       to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded_at,
       to_char(cut_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS cut_at
     FROM fianza_claim_portfolio_cross WHERE batch_id = $1 ORDER BY cut_at`,
    [saved.current.batch.id],
  );
  try {
    const operations = new Set<string>();
    let previousCut = "";
    let previousRecorded = "";
    return result.rows.map(row => {
      if (typeof row.recorded_by !== "string" || typeof row.operation_id !== "string" ||
          typeof row.recorded_at !== "string" || typeof row.cut_at !== "string" ||
          typeof row.snapshot_text !== "string" || !Number.isFinite(Date.parse(row.recorded_at)) ||
          checkActor(row.recorded_by) !== row.recorded_by || operations.has(row.operation_id) ||
          row.operation_id === saved.loadOperation || saved.eventKeys.has(row.operation_id)) {
        throw new Error();
      }
      checkOperationId(row.operation_id);
      operations.add(row.operation_id);
      const snapshot = normalizedCross(JSON.parse(row.snapshot_text), saved.current);
      if (snapshot.asOf !== row.cut_at || snapshot.asOf > row.recorded_at || snapshot.asOf <= previousCut ||
          row.recorded_at < previousRecorded || row.snapshot_text !== JSON.stringify(snapshot)) {
        throw new Error();
      }
      previousCut = snapshot.asOf;
      previousRecorded = row.recorded_at;
      return { snapshot, actor: row.recorded_by, at: row.recorded_at, operationId: row.operation_id };
    });
  } catch {
    throw new PostgresRegistryIntegrityError("El historial de cruces no concilia con la evidencia registrada.");
  }
}

async function appendEvent(
  tx: ClaimRegistryTransaction, batchId: string, operationId: string, entry: Registry["history"][number],
) {
  await tx.query(
    `INSERT INTO fianza_claim_event (batch_id, version, operation_id, event_text)
     VALUES ($1, $2, $3, $4)`,
    [batchId, entry.version, operationId, JSON.stringify(entry)],
  );
}

async function insertRegistry(
  tx: ClaimRegistryTransaction, registry: Registry, identities: Record<string, number>,
  actor: string, operationId: string, at: string, loadKind: SavedRegistry["loadKind"],
) {
  const result = await tx.query(
    `INSERT INTO fianza_claim_registry
       (batch_id, version, origin_text, projection_text, load_actor, load_operation, loaded_at, load_kind, loaded_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $2)
     ON CONFLICT (batch_id) DO NOTHING RETURNING version`,
    [registry.batch.id, registry.version, canonicalOrigin(registry), JSON.stringify(registry), actor, operationId, at, loadKind],
  );
  if (!result.rows.length) return false;
  for (const [folio, creditId] of Object.entries(identities)) {
    await tx.query(
      "INSERT INTO fianza_claim_credit_identity (batch_id, folio, credit_id) VALUES ($1, $2, $3)",
      [registry.batch.id, folio, creditId],
    );
  }
  // Historical events retain their original actors, timestamps and versions. The separate
  // provenance fields identify the administrator who loaded them into PostgreSQL.
  for (const entry of registry.history) {
    await appendEvent(tx, registry.batch.id, "@historical:" + entry.version, entry);
  }
  return true;
}

function hasHistoryPrefix(current: Registry, imported: Registry) {
  return current.version >= imported.version &&
    sameJson(current.history.slice(0, imported.history.length), imported.history);
}

function normalizeIdentities(registry: Registry, source: Record<string, unknown>): Record<string, number> {
  const folios = registry.batch.lines.map(line => line.credit);
  const ids = new Set<number>();
  if (!source || typeof source !== "object" || Array.isArray(source) || Object.keys(source).length !== folios.length) {
    throw new PostgresRegistryInputError("Falta verificar la identidad de algún crédito del lote.");
  }
  const pairs = folios.map(folio => {
    const id = Object.hasOwn(source, folio) ? source[folio] : null;
    if (typeof id !== "number" || !Number.isInteger(id) || id < 1 || id > 2147483647 || ids.has(id)) {
      throw new PostgresRegistryInputError("Hay créditos sin identidad única o repetidos en el lote.");
    }
    ids.add(id);
    return [folio, id] as const;
  });
  return Object.fromEntries(pairs);
}

async function transact<T>(db: ClaimRegistryDatabase, operation: (tx: ClaimRegistryTransaction) => Promise<T>) {
  try {
    return await db.transaction(operation);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code && ["40001", "40P01", "23505", "P2034"].includes(code)) {
      throw new PostgresRegistryConflict("Otra operación modificó el registro. Consulta la versión actual.");
    }
    throw error;
  }
}

export function registryPostgres(db: ClaimRegistryDatabase, batchId: string, access: ClaimRegistryAccess) {
  checkBatchId(batchId);

  const authorized = <T>(
    action: Parameters<ClaimRegistryAccess["authorize"]>[1], actor: string, operation: (tx: ClaimRegistryTransaction) => Promise<T>,
  ) => transact(db, async tx => {
    if (!access || await access.authorize(tx, action, actor) !== true) {
      throw new PostgresRegistryAccessDenied("El registro requiere un administrador central vigente.");
    }
    return operation(tx);
  });
  const resolveIdentities = async (tx: ClaimRegistryTransaction, registry: Registry) =>
    normalizeIdentities(registry, await access.resolveCreditIds(tx, registry.batch.lines.map(line => line.credit)));

  return {
    read(actor: string): Promise<Registry> {
      return authorized("read", checkActor(actor), async tx => (await requireRegistry(tx, batchId, false)).current);
    },

    readCross(actor: string): Promise<ClaimPortfolioCross | null> {
      return authorized("read", checkActor(actor), async tx => {
        const saved = await requireRegistry(tx, batchId, false);
        const crosses = await loadCrossHistory(tx, saved);
        return crosses.at(-1)?.snapshot ?? null;
      });
    },

    recordCross(value: unknown, actor: string, operationId: string): Promise<ClaimPortfolioCross> {
      actor = checkActor(actor);
      checkOperationId(operationId);
      return authorized("recordCross", actor, async tx => {
        const saved = await requireRegistry(tx, batchId, true);
        const history = await loadCrossHistory(tx, saved);
        if (operationId === saved.loadOperation || saved.eventKeys.has(operationId)) {
          throw new PostgresRegistryConflict("La identificación pertenece a otra operación del registro.");
        }
        let snapshot: ClaimPortfolioCross;
        try {
          snapshot = normalizedCross(value, saved.current);
        } catch (error) {
          throw inputError(error);
        }
        const prior = history.find(entry => entry.operationId === operationId);
        const latest = history.at(-1);
        if (prior) {
          if (prior.actor !== actor || !sameJson(prior.snapshot, snapshot)) {
            throw new PostgresRegistryConflict("La identificación corresponde a otro cruce.");
          }
          return latest!.snapshot;
        }
        if (latest && snapshot.asOf <= latest.snapshot.asOf) {
          throw new PostgresRegistryConflict("El corte del cruce debe ser posterior al registrado.");
        }
        const at = await databaseTime(tx);
        if (snapshot.asOf > at || (latest && at < latest.at)) {
          throw new PostgresRegistryInputError("La hora del cruce no concilia con la hora del registro.");
        }
        await tx.query(
          `INSERT INTO fianza_claim_portfolio_cross
             (batch_id, cut_at, recorded_at, recorded_by, operation_id, snapshot_text)
           VALUES ($1, $2::timestamptz, $3::timestamptz, $4, $5, $6)`,
          [batchId, snapshot.asOf, at, actor, operationId, JSON.stringify(snapshot)],
        );
        return snapshot;
      });
    },

    initialize(seed: ClaimSeed, actor: string, operationId = "initialize-v0001"): Promise<Registry> {
      actor = checkActor(actor);
      checkOperationId(operationId);
      return authorized("initialize", actor, async tx => {
        const at = await databaseTime(tx);
        let initial: Registry;
        try {
          initial = createRegistry(seed, actor, at);
        } catch (error) {
          throw inputError(error);
        }
        if (initial.batch.id !== batchId) throw new PostgresRegistryInputError("El corte no corresponde al lote.");
        const identities = await resolveIdentities(tx, initial);
        if (await insertRegistry(tx, initial, identities, actor, operationId, at, "INITIAL")) return initial;
        const saved = await requireRegistry(tx, batchId, true);
        if (saved.origin !== canonicalOrigin(initial) || !sameJson(saved.identities, identities)) {
          throw new PostgresRegistryConflict("El lote ya existe con un corte u origen distinto.");
        }
        // Initialization is also the open-by-seed operation. An existing identical
        // origin is returned without creating a new event or operation key.
        return saved.current;
      });
    },

    importRegistry(existing: Registry, actor: string, operationId: string): Promise<Registry> {
      actor = checkActor(actor);
      checkOperationId(operationId);
      return authorized("import", actor, async tx => {
        const at = await databaseTime(tx);
        let imported: Registry;
        try {
          imported = validateRegistry(existing);
        } catch (error) {
          throw inputError(error);
        }
        if (imported.batch.id !== batchId || imported.history.at(-1)!.at > at) {
          throw new PostgresRegistryInputError("El historial no corresponde al lote o contiene una fecha posterior al registro.");
        }
        const identities = await resolveIdentities(tx, imported);
        if (await insertRegistry(tx, imported, identities, actor, operationId, at, "IMPORT")) return imported;
        const saved = await requireRegistry(tx, batchId, true);
        if (saved.loadKind !== "IMPORT" || saved.loadedVersion !== imported.version ||
            saved.loadOperation !== operationId || saved.loadActor !== actor ||
            saved.origin !== canonicalOrigin(imported) || !sameJson(saved.identities, identities) ||
            !hasHistoryPrefix(saved.current, imported)) {
          throw new PostgresRegistryConflict("El lote ya existe. Revisa la carga y su identificación.");
        }
        return saved.current;
      });
    },

    update(command: unknown, actor: string, operationId: string): Promise<Registry> {
      actor = checkActor(actor);
      checkOperationId(operationId);
      return authorized("update", actor, async tx => {
        const saved = await requireRegistry(tx, batchId, true);
        if (saved.loadOperation === operationId) {
          throw new PostgresRegistryConflict("La identificación pertenece a la carga del lote.");
        }
        const crossOperation = await tx.query(
          "SELECT operation_id FROM fianza_claim_portfolio_cross WHERE batch_id=$1 AND operation_id=$2",
          [batchId, operationId],
        );
        if (crossOperation.rows.length) {
          throw new PostgresRegistryConflict("La identificación pertenece a un cruce de Cartera.");
        }

        const recordedVersion = saved.eventKeys.get(operationId);
        if (recordedVersion !== undefined) {
          // Repeat the original command against its recorded pre-operation state and clock.
          // This also accepts reordered credit selections normalized by the domain engine.
          const entry = saved.current.history[recordedVersion];
          let matches = false;
          if (entry.kind !== "import") {
            try {
              const before = registryAtVersion(saved.current, recordedVersion - 1);
              const repeated = applyClaimCommand(before, command as ClaimCommand, actor, entry.at);
              matches = sameJson(entry, repeated.history.at(-1));
            } catch { /* Invalid or different commands may not reuse this key. */ }
          }
          if (!matches) throw new PostgresRegistryConflict("La identificación corresponde a otra operación.");
          return saved.current;
        }

        const current = saved.current;
        if (command && typeof command === "object" && "expectedVersion" in command &&
            typeof command.expectedVersion === "number" && command.expectedVersion !== current.version) {
          throw new PostgresRegistryConflict("Otro registro cambió el lote. Consulta la versión actual.");
        }

        const at = await databaseTime(tx);
        let next: Registry;
        try {
          next = applyClaimCommand(current, command as ClaimCommand, actor, at);
        } catch (error) {
          throw inputError(error);
        }
        await appendEvent(tx, batchId, operationId, next.history.at(-1)!);
        const result = await tx.query(
          `UPDATE fianza_claim_registry SET version = $1, projection_text = $2
           WHERE batch_id = $3 AND version = $4 RETURNING version`,
          [next.version, JSON.stringify(next), batchId, current.version],
        );
        if (result.rows[0]?.version !== next.version) {
          throw new PostgresRegistryConflict("La versión del lote cambió antes de guardar.");
        }
        return next;
      });
    },
  };
}

