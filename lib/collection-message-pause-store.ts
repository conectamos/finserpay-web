import "server-only";
import { randomUUID } from "node:crypto";
import {
  CollectionMessagePauseError, normalizeCollectionMessagePauseDocument,
  parseCollectionMessagePauseAdd, parseCollectionMessagePauseFilters, parseCollectionMessagePauseRemove,
  type CollectionMessagePauseActor, type CollectionMessagePauseFilters, type CollectionMessagePauseItem,
} from "./collection-message-pause-core";

export type CollectionMessagePauseReadDb = { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> };
export type CollectionMessagePauseDatabase = CollectionMessagePauseReadDb & {
  $transaction<T>(run: (db: CollectionMessagePauseReadDb) => Promise<T>, options?: {
    isolationLevel?: "ReadCommitted" | "RepeatableRead"; timeout?: number; maxWait?: number;
  }): Promise<T>;
};
type Row = Omit<CollectionMessagePauseItem, "createdAt" | "updatedAt"> & {
  active: boolean; createdAt: Date | string; updatedAt: Date | string;
};
const columns = `id::text,document,reason,active,version,"createdAt","updatedAt","createdByName"`;
const txOptions = { isolationLevel: "ReadCommitted" as const, timeout: 30000, maxWait: 10000 };
const dto = (row: Row): CollectionMessagePauseItem => ({ id: row.id, document: row.document, reason: row.reason,
  version: row.version, createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(), createdByName: row.createdByName });

async function actorInDatabase(db: CollectionMessagePauseReadDb, actor: CollectionMessagePauseActor) {
  if (!actor?.centralAdmin || !Number.isSafeInteger(actor.id) || actor.id < 1 || actor.id > 2147483647)
    throw new CollectionMessagePauseError("FORBIDDEN", "Solo el administrador central puede administrar esta lista.", 403);
  const [current] = await db.$queryRawUnsafe<{ id: number; name: string }[]>(`SELECT u.id,u.nombre AS name
    FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId" JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo=TRUE AND s.activa=TRUE AND a.activo=TRUE
      AND UPPER(BTRIM(r.nombre))='ADMIN' AND UPPER(BTRIM(a.codigo))='FINSERPAY' FOR SHARE OF u,r,s,a`, actor.id);
  if (!current) throw new CollectionMessagePauseError("FORBIDDEN", "Tu cuenta ya no tiene permiso para esta gestión.", 403);
  return current;
}

/** Fresh read, including when called with a sender's existing transaction. No runtime DDL or cache. */
export async function isCollectionMessagePauseListed(document: unknown, database?: CollectionMessagePauseReadDb): Promise<boolean> {
  const key = normalizeCollectionMessagePauseDocument(document);
  if (!key) throw new CollectionMessagePauseError("INVALID_DOCUMENT", "La cédula no es válida.");
  const db = database ?? (await import("./prisma")).default;
  // A sender's transaction retains this shared fence through its final HTTP.
  // Administrative writes use the exclusive form of the same key, so a newly
  // confirmed pause cannot slip between this read and the guarded send.
  await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock_shared(hashtextextended('finserpay:collection-message-pause:write',0))::text`);
  const rows = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "CollectionMessagePause" WHERE document=$1 AND active=TRUE LIMIT 1`, key);
  return rows.length > 0;
}

export function createCollectionMessagePauseStore(database: CollectionMessagePauseDatabase) {
  async function audit(db: CollectionMessagePauseReadDb, row: Row, action: "ADDED" | "REACTIVATED" | "REMOVED",
    actor: { id: number; name: string }, before: Row | null) {
    await db.$queryRawUnsafe(`INSERT INTO "CollectionMessagePauseEvent"
      (id,"pauseId",action,"actorUserId","actorName",reason,"before","after")
      VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::jsonb,$8::jsonb) RETURNING id`,
    randomUUID(),row.id,action,actor.id,actor.name,row.reason,before ? JSON.stringify({ ...dto(before), active: before.active }) : null,
    JSON.stringify({ ...dto(row), active: row.active }));
  }
  return {
    isCollectionMessagePauseListed: (document: unknown) => isCollectionMessagePauseListed(document, database),
    async list(filters: CollectionMessagePauseFilters, actor: CollectionMessagePauseActor) {
      const parsed = parseCollectionMessagePauseFilters(new URLSearchParams({ q: filters.q, page: String(filters.page), pageSize: String(filters.pageSize) }));
      return database.$transaction(async db => {
        await actorInDatabase(db, actor);
        const [count] = await db.$queryRawUnsafe<{ total: number | string }[]>(`SELECT count(*) AS total FROM "CollectionMessagePause"
          WHERE active=TRUE AND document LIKE $1`, `%${parsed.q}%`);
        const items = await db.$queryRawUnsafe<Row[]>(`SELECT ${columns} FROM "CollectionMessagePause"
          WHERE active=TRUE AND document LIKE $1 ORDER BY "createdAt" DESC,id DESC LIMIT $2 OFFSET $3`,
        `%${parsed.q}%`, parsed.pageSize, (parsed.page-1)*parsed.pageSize);
        return { items: items.map(dto), total: Number(count.total), page: parsed.page, pageSize: parsed.pageSize };
      }, { ...txOptions, isolationLevel: "RepeatableRead" });
    },
    async add(input: { documents: string; reason?: string }, actor: CollectionMessagePauseActor) {
      const parsed = parseCollectionMessagePauseAdd(input);
      return database.$transaction(async db => {
        const current = await actorInDatabase(db, actor);
        // A bounded batch shares one writer lock; no credit/payment locks are acquired.
        await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended('finserpay:collection-message-pause:write',0))::text`);
        const result = { added: 0, reactivated: 0, unchanged: 0 };
        for (const document of parsed.documents) {
          const [before] = await db.$queryRawUnsafe<Row[]>(`SELECT ${columns} FROM "CollectionMessagePause" WHERE document=$1 FOR UPDATE`, document);
          if (before?.active) { result.unchanged++; continue; }
          const [row] = before
            ? await db.$queryRawUnsafe<Row[]>(`UPDATE "CollectionMessagePause" SET active=TRUE,reason=$2,version=version+1,
                "updatedByUserId"=$3,"updatedByName"=$4,"updatedAt"=CURRENT_TIMESTAMP WHERE id=$1::uuid RETURNING ${columns}`,
              before.id,parsed.reason,current.id,current.name)
            : await db.$queryRawUnsafe<Row[]>(`INSERT INTO "CollectionMessagePause"
                (id,document,reason,"createdByUserId","createdByName","updatedByUserId","updatedByName")
                VALUES($1::uuid,$2,$3,$4,$5,$4,$5) RETURNING ${columns}`, randomUUID(),document,parsed.reason,current.id,current.name);
          await audit(db,row,before ? "REACTIVATED" : "ADDED",current,before || null);
          result[before ? "reactivated" : "added"]++;
        }
        return result;
      }, txOptions);
    },
    async remove(input: unknown, actor: CollectionMessagePauseActor) {
      const parsed = parseCollectionMessagePauseRemove(input);
      return database.$transaction(async db => {
        const current = await actorInDatabase(db, actor);
        await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended('finserpay:collection-message-pause:write',0))::text`);
        const [before] = await db.$queryRawUnsafe<Row[]>(`SELECT ${columns} FROM "CollectionMessagePause" WHERE id=$1::uuid FOR UPDATE`,parsed.id);
        if (!before) throw new CollectionMessagePauseError("NOT_FOUND", "El registro no existe.",404);
        if (!before.active || before.version !== parsed.version)
          throw new CollectionMessagePauseError("STALE_VERSION", "La lista cambió. Actualízala antes de retirar esta cédula.",409);
        const [row] = await db.$queryRawUnsafe<Row[]>(`UPDATE "CollectionMessagePause" SET active=FALSE,version=version+1,
          "updatedByUserId"=$2,"updatedByName"=$3,"updatedAt"=CURRENT_TIMESTAMP WHERE id=$1::uuid RETURNING ${columns}`,before.id,current.id,current.name);
        await audit(db,row,"REMOVED",current,before);
        return { removed: true as const };
      },txOptions);
    },
  };
}
