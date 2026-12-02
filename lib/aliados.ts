import type { AppPrismaClient } from "@/lib/prisma";

export const ALIADO_CONECTAMOS = {
  nombre: "CONECTAMOS",
  codigo: "CONECTAMOS",
} as const;

export const ALIADO_FINSER_PAY = {
  nombre: "FINSER PAY",
  codigo: "FINSERPAY",
} as const;

export const DEFAULT_REDESCUENTO_PERCENTAGE = 10;

type AliadoClient = Pick<AppPrismaClient, "aliado">;
type AliadoBootstrapClient = Pick<AppPrismaClient, "aliado" | "sede">;
type AliadoSchemaClient = Pick<AppPrismaClient, "$executeRawUnsafe">;
type CentralAdminClient = Pick<AppPrismaClient, "aliado" | "sede" | "usuario">;

let aliadoSchemaPromise: Promise<void> | null = null;
const centralAdminBootstrapPromises = new WeakMap<
  object,
  Promise<{ id: number }>
>();

async function runAliadoSchemaSetup(prisma: AliadoSchemaClient) {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS "Aliado" (
      "id" SERIAL PRIMARY KEY,
      "nombre" TEXT NOT NULL,
      "codigo" TEXT,
      "activo" BOOLEAN NOT NULL DEFAULT true,
      "redescuentoPorcentaje" DOUBLE PRECISION NOT NULL DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE},
      "redescuentoAndroidPorcentaje" DOUBLE PRECISION NOT NULL DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE},
      "redescuentoIphonePorcentaje" DOUBLE PRECISION NOT NULL DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE},
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Aliado"
      ADD COLUMN IF NOT EXISTS "email" TEXT,
      ADD COLUMN IF NOT EXISTS "telefonoWhatsapp" TEXT
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Aliado"
      ADD COLUMN IF NOT EXISTS "redescuentoPorcentaje" DOUBLE PRECISION NOT NULL DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE}
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Aliado"
      ADD COLUMN IF NOT EXISTS "redescuentoAndroidPorcentaje" DOUBLE PRECISION,
      ADD COLUMN IF NOT EXISTS "redescuentoIphonePorcentaje" DOUBLE PRECISION
  `);

  await prisma.$executeRawUnsafe(`
    UPDATE "Aliado"
    SET
      "redescuentoAndroidPorcentaje" = COALESCE(
        "redescuentoAndroidPorcentaje",
        "redescuentoPorcentaje",
        ${DEFAULT_REDESCUENTO_PERCENTAGE}
      ),
      "redescuentoIphonePorcentaje" = COALESCE(
        "redescuentoIphonePorcentaje",
        "redescuentoPorcentaje",
        ${DEFAULT_REDESCUENTO_PERCENTAGE}
      )
    WHERE
      "redescuentoAndroidPorcentaje" IS NULL
      OR "redescuentoIphonePorcentaje" IS NULL
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Aliado"
      ALTER COLUMN "redescuentoAndroidPorcentaje"
        SET DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE},
      ALTER COLUMN "redescuentoAndroidPorcentaje" SET NOT NULL,
      ALTER COLUMN "redescuentoIphonePorcentaje"
        SET DEFAULT ${DEFAULT_REDESCUENTO_PERCENTAGE},
      ALTER COLUMN "redescuentoIphonePorcentaje" SET NOT NULL
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "Aliado_nombre_key"
      ON "Aliado" ("nombre")
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "Aliado_codigo_key"
      ON "Aliado" ("codigo")
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "Aliado_activo_idx"
      ON "Aliado" ("activo")
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Sede"
      ADD COLUMN IF NOT EXISTS "aliadoId" INTEGER
  `);

  await prisma.$executeRawUnsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'Sede_aliadoId_fkey'
      ) THEN
        ALTER TABLE "Sede"
          ADD CONSTRAINT "Sede_aliadoId_fkey"
          FOREIGN KEY ("aliadoId") REFERENCES "Aliado"("id")
          ON DELETE SET NULL ON UPDATE CASCADE;
      END IF;
    END
    $$
  `);

  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS "Sede_aliadoId_idx"
      ON "Sede" ("aliadoId")
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Sede" DROP CONSTRAINT IF EXISTS "Sede_nombre_key"
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "Sede" DROP CONSTRAINT IF EXISTS "Sede_codigo_key"
  `);

  await prisma.$executeRawUnsafe(`
    DROP INDEX IF EXISTS "Sede_nombre_key"
  `);

  await prisma.$executeRawUnsafe(`
    DROP INDEX IF EXISTS "Sede_codigo_key"
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "Sede_aliadoId_nombre_key"
      ON "Sede" ("aliadoId", "nombre")
  `);

  await prisma.$executeRawUnsafe(`
    CREATE UNIQUE INDEX IF NOT EXISTS "Sede_aliadoId_codigo_key"
      ON "Sede" ("aliadoId", "codigo")
  `);
}

export async function ensureAliadoSchema(prisma: AliadoSchemaClient) {
  if (!aliadoSchemaPromise) {
    aliadoSchemaPromise = runAliadoSchemaSetup(prisma).catch((error) => {
      aliadoSchemaPromise = null;
      throw error;
    });
  }

  await aliadoSchemaPromise;
}

export async function ensureAliadoConectamos(prisma: AliadoBootstrapClient) {
  const aliado = await prisma.aliado.upsert({
    where: {
      nombre: ALIADO_CONECTAMOS.nombre,
    },
    update: {
      codigo: ALIADO_CONECTAMOS.codigo,
    },
    create: {
      nombre: ALIADO_CONECTAMOS.nombre,
      codigo: ALIADO_CONECTAMOS.codigo,
      activo: true,
    },
    select: {
      id: true,
      nombre: true,
      codigo: true,
      activo: true,
    },
  });

  if (!aliado.activo) return aliado;

  await prisma.sede.updateMany({
    where: {
      aliadoId: null,
      nombre: {
        notIn: ["ADMIN FINSER PAY", "RECAUDO DIGITAL FINSER PAY"],
      },
      OR: [
        { codigo: null },
        { codigo: { notIn: ["ADMIN-FINSERPAY", "RECAUDO_DIGITAL"] } },
      ],
    },
    data: {
      aliadoId: aliado.id,
    },
  });

  return aliado;
}

export async function ensureAliadoFinserPay(prisma: AliadoClient) {
  return prisma.aliado.upsert({
    where: {
      nombre: ALIADO_FINSER_PAY.nombre,
    },
    update: {
      codigo: ALIADO_FINSER_PAY.codigo,
      activo: true,
    },
    create: {
      nombre: ALIADO_FINSER_PAY.nombre,
      codigo: ALIADO_FINSER_PAY.codigo,
      activo: true,
    },
    select: {
      id: true,
      nombre: true,
      codigo: true,
      activo: true,
    },
  });
}

async function runFinserPayCentralAdminBootstrap(prisma: CentralAdminClient) {
  const aliado = await ensureAliadoFinserPay(prisma);

  const existing = await prisma.sede.findFirst({
    where: {
      OR: [
        { nombre: "ADMIN FINSER PAY" },
        { codigo: "ADMIN-FINSERPAY" },
      ],
    },
    select: {
      id: true,
    },
    orderBy: {
      id: "asc",
    },
  });

  const sede = existing
    ? await prisma.sede.update({
        where: {
          id: existing.id,
        },
        data: {
          aliadoId: aliado.id,
          codigo: "ADMIN-FINSERPAY",
          nombre: "ADMIN FINSER PAY",
          activa: true,
        },
        select: {
          id: true,
        },
      })
    : await prisma.sede.create({
        data: {
          nombre: "ADMIN FINSER PAY",
          codigo: "ADMIN-FINSERPAY",
          aliadoId: aliado.id,
          activa: true,
        },
        select: {
          id: true,
        },
      });

  // This is a one-time migration of the legacy administrator. Once central
  // accounts exist, their identity and active state belong to user management.
  // Include inactive accounts so a restart cannot undo a deliberate deactivation
  // or promote another ally's account that subsequently takes the login "admin".
  const centralAdmin = await prisma.usuario.findFirst({
    where: { rol: { nombre: "ADMIN" }, sede: { aliadoId: aliado.id } },
    select: { id: true },
  });
  if (centralAdmin) return sede;

  await prisma.usuario.updateMany({
    where: {
      usuario: "admin",
      activo: true,
      rol: {
        nombre: "ADMIN",
      },
    },
    data: {
      sedeId: sede.id,
    },
  });

  return sede;
}

export function ensureFinserPayCentralAdmin(prisma: CentralAdminClient) {
  const cacheKey = prisma as object;
  const cached = centralAdminBootstrapPromises.get(cacheKey);

  if (cached) {
    return cached;
  }

  const bootstrap = runFinserPayCentralAdminBootstrap(prisma).catch((error) => {
    if (centralAdminBootstrapPromises.get(cacheKey) === bootstrap) {
      centralAdminBootstrapPromises.delete(cacheKey);
    }
    throw error;
  });
  centralAdminBootstrapPromises.set(cacheKey, bootstrap);

  return bootstrap;
}

export function isFinserPayCentralAlly(codigo: string | null | undefined) {
  return String(codigo || "").trim().toUpperCase() === ALIADO_FINSER_PAY.codigo;
}

export function normalizeRedescuentoPercentage(value: unknown) {
  const normalized =
    typeof value === "string" ? value.replace(",", ".").trim() : value;
  const parsed = Number(normalized);

  if (!Number.isFinite(parsed)) {
    return DEFAULT_REDESCUENTO_PERCENTAGE;
  }

  return Math.max(0, Math.min(100, Math.round(parsed * 100) / 100));
}

export function resolveRedescuentoPercentageByPlatform(
  settings: {
    redescuentoAndroidPorcentaje?: unknown;
    redescuentoIphonePorcentaje?: unknown;
    redescuentoPorcentaje?: unknown;
  },
  platform: unknown
) {
  const normalizedPlatform = String(platform || "").trim().toUpperCase();
  const platformValue =
    normalizedPlatform === "IPHONE"
      ? settings.redescuentoIphonePorcentaje
      : normalizedPlatform === "ANDROID"
        ? settings.redescuentoAndroidPorcentaje
        : settings.redescuentoPorcentaje;

  return normalizeRedescuentoPercentage(
    platformValue ?? settings.redescuentoPorcentaje
  );
}

export function normalizeAllyName(value: unknown) {
  return String(value || "").replace(/\s+/g, " ").trim().toUpperCase();
}

export function normalizeAllyCode(value: unknown) {
  const normalized = String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toUpperCase();

  return normalized || null;
}
