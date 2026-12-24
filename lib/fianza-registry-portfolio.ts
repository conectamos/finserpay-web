import type { AppPrismaClient } from "./prisma";
import type { Pool } from "pg";
import { PostgresRegistryConflict, type ClaimRegistryAccess, type ClaimRegistryDatabase } from "./fianza-registry-postgres";

/**
 * The future persistence service uses the application database already owned
 * by its caller. Construction and import alone never open a connection.
 */
export function claimRegistryPrismaDatabase(client: Pick<AppPrismaClient, "$transaction">): ClaimRegistryDatabase {
  return {
    async transaction(work) {
      try {
        return await client.$transaction(tx => work({
          async query(sql, params = []) {
            // No user text is interpolated into statement syntax by the repository.
            // PostgreSQL returns rows from SELECT or DML with RETURNING.
            if (/^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
              const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(sql, ...params);
              return { rows };
            }
            await tx.$executeRawUnsafe(sql, ...params);
            return { rows: [] };
          },
        }), { isolationLevel: "ReadCommitted", timeout: 30_000 });
      } catch (error) {
        const wrapped = error as { code?: string; meta?: { code?: string } } | null;
        // Prisma raw statements may wrap a PostgreSQL SQLSTATE in P2010.
        // Preserve known concurrency conflicts for the repository to classify.
        if (wrapped?.code === "P2010" && ["40001", "40P01", "23505"].includes(wrapped.meta?.code ?? "")) {
          throw Object.assign(new Error("Conflicto de persistencia", { cause: error }), { code: wrapped.meta!.code });
        }
        throw error;
      }
    },
  };
}

/** A separate, restricted role owns only the administrative write permissions. */
export function claimRegistryPgDatabase(pool: Pick<Pool, "connect">): ClaimRegistryDatabase {
  return {
    async transaction(work) {
      const connection = await pool.connect();
      let discard = false;
      try {
        await connection.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
        await connection.query("SET LOCAL statement_timeout = '15s'");
        await connection.query("SET LOCAL lock_timeout = '5s'");
        const result = await work({ query: async (sql, params = []) => ({
          rows: (await connection.query(sql, params)).rows,
        }) });
        await connection.query("COMMIT");
        return result;
      } catch (error) {
        try { await connection.query("ROLLBACK"); } catch { discard = true; }
        throw error;
      } finally {
        connection.release(discard);
      }
    },
  };
}

/**
 * Authorization and credit identity resolution happen inside the same
 * transaction as the administrative registry operation. The optional
 * expected identities come from a separately verified import cut.
 */
export function claimRegistryPortfolioAccess(expected?: Readonly<Record<string, number>>, options: { lockRows?: boolean; runtimeOnly?: boolean } = {}): ClaimRegistryAccess {
  return {
    async authorize(tx, action, actor) {
      if (options.runtimeOnly && action !== "read" && action !== "update") return false;
      const match = /^usuario-([1-9]\d{0,9})$/.exec(actor);
      if (!match || Number(match[1]) > 2147483647) return false;
      const lock = action === "read" || options.lockRows === false ? "" : "FOR SHARE OF u, r, s, a";
      const { rows } = await tx.query(
        `SELECT u.id
           FROM "Usuario" u
           JOIN "Rol" r ON r.id = u."rolId"
           JOIN "Sede" s ON s.id = u."sedeId"
           JOIN "Aliado" a ON a.id = s."aliadoId"
          WHERE u.id = $1 AND u.activo AND s.activa AND a.activo
            AND upper(trim(r.nombre)) = 'ADMIN' AND upper(trim(a.codigo)) = 'FINSERPAY'
          ${lock}`,
        [Number(match[1])],
      );
      return rows.length === 1;
    },
    async resolveCreditIds(tx, folios) {
      const { rows } = await tx.query(
        `WITH requested AS (SELECT jsonb_array_elements_text($1::jsonb) AS folio)
         SELECT q.folio, c.id
           FROM requested q
           JOIN "Credito" c ON true
           LEFT JOIN "CreditSadminRegistration" s ON s."creditoId" = c.id
          WHERE upper(trim(c.folio)) = upper(q.folio)
             OR (q.folio ~ '^[0-9]+$' AND s."numeroCreditoConfirmado"
                 AND trim(s."numeroCredito") ~ '^[0-9]+$'
                 AND ltrim(trim(s."numeroCredito"), '0') = ltrim(q.folio, '0'))
          ORDER BY q.folio, c.id
          ${options.lockRows === false ? "" : "FOR SHARE OF c"}`,
        [JSON.stringify(folios)],
      );
      const identities = new Map<string, number>();
      const used = new Set<number>();
      for (const { folio, id } of rows) {
        if (typeof folio !== "string" || typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 ||
            identities.has(folio) || used.has(id) || (expected && expected[folio] !== id)) {
          throw new PostgresRegistryConflict("La identidad de los créditos requiere un cruce actualizado.");
        }
        identities.set(folio, id);
        used.add(id);
      }
      if (folios.some(folio => !identities.has(folio))) {
        throw new PostgresRegistryConflict("Hay créditos sin vinculación confirmada en Cartera.");
      }
      return Object.fromEntries(identities);
    },
  };
}
