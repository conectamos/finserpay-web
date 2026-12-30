import { getColombiaDepartmentLabel } from "@/lib/colombia-locations";
import { readIndividualCredit, type IndividualFields } from "@/lib/mass-credit-individual";
import { readImportCustomer } from "@/lib/mass-credit-customer";
import { parseMassCreditMoney as parseMoney } from "@/lib/mass-credit-money";
import { sendDaptaWelcome } from "@/lib/dapta-welcome";
import { enqueueCreditWelcomeVoice, ensureCreditWelcomeVoiceSchema } from "@/lib/credit-welcome-voice-store";
import {
  ensureSecondCreditAuthorizationSchema,
  getSecondCreditEligibility,
  secondCreditCreationAuthorization,
  SecondCreditAuthorizationError,
} from "@/lib/second-credit-authorization";
import { createHash } from "node:crypto";
import { readImportImei } from "@/lib/mass-credit-imei";
import type { AllyPaymentPlatform } from "@/lib/ally-payments-core";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { DocumentBlacklistError } from "@/lib/document-blacklist-core";
import {
  importDocument,
  importSadminNumber,
  readImportSadminMode,
  validateImportIdentities,
  requireImportConfirmation,
  registerImportedSadminCredit,
  type ImportSadminMode,
} from "@/lib/mass-credit-sadmin";
import { after, NextResponse } from "next/server";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  generateCreditFolio,
  getQuincenalFirstPaymentDateObject,
  generatePaymentReference,
  MAX_CREDIT_INSTALLMENTS,
  sanitizeText,
} from "@/lib/credit-factory";
import {
  buildMassCreditObservation,
  MASS_CREDIT_SOURCE,
} from "@/lib/credit-import-flags";
import { getSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import prisma from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import {
  CreditDeviceReplacementError,
  ensureCreditDeviceReplacementSchema,
  lockCreditDeviceReplacementImeiForCreditCreation,
} from "@/lib/credit-device-replacement-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_IMPORT_ROWS = 250;
const ALLOWED_FREQUENCIES = new Set(["QUINCENAL", "CATORCENAL", "MENSUAL"]);

type MassCreditInputRow = Partial<Record<keyof IndividualFields, unknown>> & {
  aliado?: unknown;
  cedula?: unknown;
  numeroCreditoSadmin?: unknown;
  cliente?: unknown;
  direccion?: unknown;
  correo?: unknown;
  fechaNacimiento?: unknown;
  sexo?: unknown;
  cuota?: unknown;
  fecha?: unknown;
  fechaPago?: unknown;
  frecuencia?: unknown;
  imei?: unknown;
  inicial?: unknown;
  plataforma?: unknown;
  plazo?: unknown;
  referencia?: unknown;
  sede?: unknown;
  telefono?: unknown;
  valorCredito?: unknown;
  vendedor?: unknown;
};

type MassCreditBody = {
  commit?: boolean;
  inputMode?: unknown;
  welcomeOnCreate?: unknown;
  sadminMode?: unknown;
  sadminConfirmed?: unknown;
  temporaryImeiConfirmed?: unknown;
  requestId?: unknown;
  rows?: MassCreditInputRow[];
};

type LookupAliado = {
  activo: boolean;
  codigo: string | null;
  id: number;
  nombre: string;
};

type LookupSede = {
  activa: boolean;
  aliadoId: number | null;
  codigo: string | null;
  id: number;
  nombre: string;
};

type LookupSellerAssignment = {
  sedeId: number;
  vendedor: {
    activo: boolean;
    documento: string | null;
    id: number;
    nombre: string;
  };
};

type PreparedCreditRow = {
  individual: ReturnType<typeof readIndividualCredit> | null;
  aliadoId: number;
  aliadoNombre: string;
  cedula: string;
  numeroCreditoSadmin: string;
  cliente: string;
  direccion: string;
  correo: string;
  fechaNacimiento: Date;
  sexo: string;
  cuota: number;
  fecha: Date;
  fechaPago: Date;
  frecuencia: "QUINCENAL" | "CATORCENAL" | "MENSUAL";
  imei: string;
  inicial: number;
  plataforma: AllyPaymentPlatform | null;
  plazo: number;
  referencia: string;
  rowNumber: number;
  sedeId: number;
  sedeNombre: string;
  telefono: string;
  valorCredito: number;
  vendedorId: number;
  vendedorNombre: string;
};

type ValidationRow = {
  createdCreditoId?: number;
  createdFolio?: string;
  errors: string[];
  normalized: {
    aliado: string;
    cedula: string;
    numeroCreditoSadmin: string;
    estadoSadmin: "PENDIENTE_CREACION" | "CREADO_SADMIN";
    cliente: string;
    direccion: string;
    correo: string;
    fechaNacimiento: string | null;
    sexo: string;
    cuota: number;
    fecha: string | null;
    fechaPago: string | null;
    frecuencia: string;
    imei: string;
    inicial: number;
    plataforma: AllyPaymentPlatform | null;
    plazo: number;
    referencia: string;
    sede: string;
    telefono: string;
    valorCredito: number;
    vendedor: string;
  };
  ok: boolean;
  rowNumber: number;
  warnings: string[];
};

function normalizeLookup(value: unknown) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function normalizeCompact(value: unknown) {
  return normalizeLookup(value).replace(/\s+/g, "");
}

function digitsOnly(value: unknown) {
  return String(value || "").replace(/\D/g, "");
}

function normalizePhone(value: unknown) {
  return String(value || "").replace(/[^\d+]/g, "").trim();
}

function normalizeFrequency(value: unknown) {
  const normalized = normalizeLookup(value);

  if (normalized === "14" || normalized === "CADA 14 DIAS") {
    return "CATORCENAL";
  }

  if (normalized === "30" || normalized === "CADA 30 DIAS") {
    return "MENSUAL";
  }

  return normalized;
}

function readImportPlatform(value: unknown): AllyPaymentPlatform | null {
  const normalized = typeof value === "string" ? value.trim().toUpperCase() : null;
  return normalized === "ANDROID" || normalized === "IPHONE" ? normalized : null;
}

function roundMoney(value: number) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function calculateCollectibleTotal(row: Pick<PreparedCreditRow, "cuota" | "plazo">) {
  return roundMoney(row.cuota * Math.max(1, row.plazo));
}

function calculateEmbeddedCharges(
  row: Pick<PreparedCreditRow, "cuota" | "plazo" | "valorCredito">
) {
  return roundMoney(Math.max(0, calculateCollectibleTotal(row) - row.valorCredito));
}

function parseInteger(value: unknown) {
  const parsed = Math.trunc(parseMoney(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function dateAtNoon(year: number, month: number, day: number) {
  const date = new Date(year, month - 1, day, 12, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseDate(value: unknown) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : new Date(value);
  }

  const raw = String(value ?? "").trim();

  if (!raw) {
    return null;
  }

  if (/^\d{5}$/.test(raw)) {
    const serial = Number(raw);

    if (serial > 20_000 && serial < 90_000) {
      const date = new Date(1899, 11, 30 + serial, 12, 0, 0, 0);
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }

  const ymd = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);

  if (ymd) {
    return dateAtNoon(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  }

  const dmy = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);

  if (dmy) {
    const year = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
    return dateAtNoon(year, Number(dmy[2]), Number(dmy[1]));
  }

  const parsed = new Date(raw);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  parsed.setHours(12, 0, 0, 0);
  return parsed;
}

function dateOnly(value: Date | null) {
  if (!value) {
    return null;
  }

  return value.toISOString().slice(0, 10);
}

function addLookup<T>(
  map: Map<string, T>,
  value: unknown,
  item: T
) {
  const normalized = normalizeLookup(value);
  const compact = normalizeCompact(value);

  if (normalized) {
    map.set(normalized, item);
  }

  if (compact) {
    map.set(compact, item);
  }
}

async function requireCentralAdmin() {
  const user = await getSessionUser();

  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "No autenticado" }, { status: 401 }),
    };
  }

  if (!isAdminRole(user.rolNombre) || !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { error: "Solo admin central FINSER PAY puede crear creditos masivos" },
        { status: 403 }
      ),
    };
  }

  return { ok: true as const, user };
}

async function loadCatalogs(db: typeof prisma | Prisma.TransactionClient = prisma) {
  const aliados = await db.aliado.findMany({
    where: {
      activo: true,
      codigo: {
        not: "FINSERPAY",
      },
    },
    select: {
      activo: true,
      codigo: true,
      id: true,
      nombre: true,
    },
    orderBy: {
      nombre: "asc",
    },
  });
  const aliadoIds = aliados.map((item) => item.id);
  const sedes = await db.sede.findMany({
    where: {
      activa: true,
      aliadoId: {
        in: aliadoIds,
      },
    },
    select: {
      activa: true,
      aliadoId: true,
      codigo: true,
      id: true,
      nombre: true,
    },
    orderBy: [
      {
        aliadoId: "asc",
      },
      {
        nombre: "asc",
      },
    ],
  });
  const assignments = await db.sedeVendedor.findMany({
    where: {
      activo: true,
      sedeId: {
        in: sedes.map((item) => item.id),
      },
      vendedor: {
        activo: true,
      },
    },
    select: {
      sedeId: true,
      vendedor: {
        select: {
          activo: true,
          documento: true,
          id: true,
          nombre: true,
        },
      },
    },
    orderBy: [
      {
        sedeId: "asc",
      },
      {
        vendedor: {
          nombre: "asc",
        },
      },
    ],
  });

  return { aliados, sedes, assignments };
}

function buildLookupMaps(
  aliados: LookupAliado[],
  sedes: LookupSede[],
  assignments: LookupSellerAssignment[]
) {
  const aliadoMap = new Map<string, LookupAliado>();
  const sedeMap = new Map<string, LookupSede>();
  const vendedorMap = new Map<string, LookupSellerAssignment>();

  for (const aliado of aliados) {
    addLookup(aliadoMap, aliado.nombre, aliado);
    addLookup(aliadoMap, aliado.codigo, aliado);
  }

  for (const sede of sedes) {
    const names = [sede.nombre, sede.codigo].filter(Boolean);

    for (const name of names) {
      const key = `${sede.aliadoId || 0}:${normalizeLookup(name)}`;
      const compactKey = `${sede.aliadoId || 0}:${normalizeCompact(name)}`;
      sedeMap.set(key, sede);
      sedeMap.set(compactKey, sede);
    }
  }

  for (const assignment of assignments) {
    const names = [
      assignment.vendedor.nombre,
      assignment.vendedor.documento,
      digitsOnly(assignment.vendedor.documento),
    ].filter(Boolean);

    for (const name of names) {
      const key = `${assignment.sedeId}:${normalizeLookup(name)}`;
      const compactKey = `${assignment.sedeId}:${normalizeCompact(name)}`;
      vendedorMap.set(key, assignment);
      vendedorMap.set(compactKey, assignment);
    }
  }

  return { aliadoMap, sedeMap, vendedorMap };
}

function getRowValue(row: MassCreditInputRow, key: keyof MassCreditInputRow) {
  return row[key];
}

async function validateRows(
  rows: MassCreditInputRow[],
  db: typeof prisma | Prisma.TransactionClient = prisma,
  temporaryImeiConfirmed = false,
  sadminMode: ImportSadminMode = "EXISTING",
  requirePlatform = false,
  individualMode = false
) {
  const identityErrors = await validateImportIdentities(db, rows, sadminMode);
  const catalogs = await loadCatalogs(db);
  const { aliadoMap, sedeMap, vendedorMap } = buildLookupMaps(
    catalogs.aliados,
    catalogs.sedes,
    catalogs.assignments
  );
  const imeiResults = rows.map((row) => readImportImei(getRowValue(row, "imei"), { allowTemporaryImei: temporaryImeiConfirmed }));
  const normalizedImeis = imeiResults.map((result) => result.value);
  const duplicateImeis = new Set<string>();
  const seenImeis = new Set<string>();

  for (const { value: imei, error } of imeiResults) {
    if (error) {
      continue;
    }

    if (seenImeis.has(imei)) {
      duplicateImeis.add(imei);
    }

    seenImeis.add(imei);
  }

  const existingDevices = normalizedImeis.length
    ? await db.credito.findMany({
        where: {
          estado: {
            not: "ANULADO",
          },
          OR: [
            {
              imei: {
                in: [...seenImeis],
              },
            },
            {
              deviceUid: {
                in: [...seenImeis],
              },
            },
          ],
        },
        select: {
          deviceUid: true,
          folio: true,
          imei: true,
        },
      })
    : [];
  const existingDeviceMap = new Map<string, string>();

  for (const device of existingDevices) {
    if (device.imei) {
      existingDeviceMap.set(device.imei, device.folio);
    }

    if (device.deviceUid) {
      existingDeviceMap.set(device.deviceUid, device.folio);
    }
  }

  const prepared: PreparedCreditRow[] = [];
  const resultRows: ValidationRow[] = rows.map((row, index) => {
    const rowNumber = index + 1;
    const errors: string[] = [...identityErrors[index]];
    const warnings: string[] = [];
    if (sadminMode === "PENDING") {
      warnings.push("Pendiente de creación en SADMIN: registra y confirma el número desde Aprobaciones cuando exista en SADMIN");
    }
    const aliadoInput = sanitizeText(getRowValue(row, "aliado"));
    const sedeInput = sanitizeText(getRowValue(row, "sede"));
    const vendedorInput = sanitizeText(getRowValue(row, "vendedor"));
    const individual = individualMode ? readIndividualCredit(row) : null;
    if (individual) errors.push(...Object.values(individual.errors));
    const cliente = individual?.nombre ?? sanitizeText(getRowValue(row, "cliente"));
    const customer = readImportCustomer(row);
    errors.push(...customer.errors);
    const cedula = importDocument(getRowValue(row, "cedula"));
    const numeroCreditoSadmin = importSadminNumber(row.numeroCreditoSadmin);
    const telefono = individual?.values.clienteTelefono ?? normalizePhone(getRowValue(row, "telefono"));
    const referencia = individual?.referencia ?? sanitizeText(getRowValue(row, "referencia"));
    const plataforma = readImportPlatform(row.plataforma);
    const platformProvided = row.plataforma != null &&
      (typeof row.plataforma !== "string" || row.plataforma.trim() !== "");
    const imei = normalizedImeis[index] || "";
    const inicial = parseMoney(getRowValue(row, "inicial"));
    const valorCredito = parseMoney(getRowValue(row, "valorCredito"));
    const cuota = parseMoney(getRowValue(row, "cuota"));
    const plazo = parseInteger(getRowValue(row, "plazo"));
    const frecuencia = normalizeFrequency(getRowValue(row, "frecuencia"));
    const fecha = parseDate(getRowValue(row, "fecha"));
    const fechaPago = parseDate(getRowValue(row, "fechaPago"));
    const aliado = aliadoMap.get(normalizeLookup(aliadoInput)) ||
      aliadoMap.get(normalizeCompact(aliadoInput));
    const sede = aliado
      ? sedeMap.get(`${aliado.id}:${normalizeLookup(sedeInput)}`) ||
        sedeMap.get(`${aliado.id}:${normalizeCompact(sedeInput)}`)
      : null;
    const seller = sede
      ? vendedorMap.get(`${sede.id}:${normalizeLookup(vendedorInput)}`) ||
        vendedorMap.get(`${sede.id}:${normalizeCompact(vendedorInput)}`) ||
        vendedorMap.get(`${sede.id}:${digitsOnly(vendedorInput)}`)
      : null;

    if (!fecha) errors.push("FECHA invalida");
    if (!fechaPago) errors.push("FECHA DE PAGO invalida");
    if (!cedula || cedula.length < 5) errors.push("CEDULA obligatoria");
    if (!cliente) errors.push("CLIENTE obligatorio");
    if (!telefono || digitsOnly(telefono).length < 7) errors.push("TELEFONO invalido");
    if (!referencia) errors.push("REFERENCIA obligatoria");
    if (!plataforma && (requirePlatform || platformProvided)) {
      errors.push("PLATAFORMA debe ser ANDROID o IPHONE");
    }
    if (imeiResults[index].error) errors.push(imeiResults[index].error);
    if (temporaryImeiConfirmed && !imeiResults[index].error) {
      warnings.push("IMEI temporal pendiente de corrección con el IMEI original del equipo");
    }
    if (imei && duplicateImeis.has(imei)) errors.push("IMEI repetido en la carga");

    const existingFolio = existingDeviceMap.get(imei);

    if (existingFolio) {
      errors.push(`IMEI ya existe en el credito ${existingFolio}`);
    }

    if (!aliado) errors.push("ALIADO no encontrado o inactivo");
    if (aliado && !sede) errors.push("SEDE no encontrada para el aliado");
    if (sede && !seller) errors.push("VENDEDOR no asignado a la sede");
    if (inicial < 0) errors.push("INICIAL no puede ser negativa");
    if (valorCredito <= 0) errors.push("VALOR DEL CREDITO debe ser mayor a 0");
    if (cuota <= 0) errors.push("CUOTA debe ser mayor a 0");
    if (plazo <= 0 || plazo > MAX_CREDIT_INSTALLMENTS) {
      errors.push(`PLAZO debe estar entre 1 y ${MAX_CREDIT_INSTALLMENTS}`);
    }

    if (!ALLOWED_FREQUENCIES.has(frecuencia)) {
      errors.push("FRECUENCIA debe ser QUINCENAL (días 02 y 17), CATORCENAL (cada 14 días) o MENSUAL");
    }

    if (frecuencia === "QUINCENAL" && fecha && fechaPago) {
      const expectedFirstPayment = getQuincenalFirstPaymentDateObject(dateOnly(fecha)!).toISOString().slice(0, 10);
      if (dateOnly(fechaPago) !== expectedFirstPayment) {
        errors.push("FECHA DE PAGO debe ser " + expectedFirstPayment + " según la fecha del crédito; QUINCENAL paga los días 02 y 17 de cada mes");
      }
    }

    if (fecha && fechaPago && fechaPago.getTime() < fecha.getTime()) {
      warnings.push("FECHA DE PAGO es anterior a FECHA");
    }

    if (
      !errors.length &&
      aliado &&
      sede &&
      seller &&
      fecha &&
      fechaPago &&
      customer.fechaNacimiento &&
      ALLOWED_FREQUENCIES.has(frecuencia)
    ) {
      prepared.push({
        individual,
        aliadoId: aliado.id,
        aliadoNombre: aliado.nombre,
        cedula,
        numeroCreditoSadmin,
        cliente,
        direccion: customer.direccion,
        correo: customer.correo,
        fechaNacimiento: customer.fechaNacimiento,
        sexo: customer.sexo,
        cuota,
        fecha,
        fechaPago,
        frecuencia: frecuencia as "QUINCENAL" | "CATORCENAL" | "MENSUAL",
        imei,
        inicial,
        plataforma,
        plazo,
        referencia,
        rowNumber,
        sedeId: sede.id,
        sedeNombre: sede.nombre,
        telefono,
        valorCredito,
        vendedorId: seller.vendedor.id,
        vendedorNombre: seller.vendedor.nombre,
      });
    }

    return {
      errors,
      normalized: {
        aliado: aliado?.nombre || aliadoInput,
        cedula,
        numeroCreditoSadmin,
        estadoSadmin: sadminMode === "PENDING" ? "PENDIENTE_CREACION" : "CREADO_SADMIN",
        cliente,
        direccion: customer.direccion,
        correo: customer.correo,
        fechaNacimiento: dateOnly(customer.fechaNacimiento),
        sexo: customer.sexo,
        cuota,
        fecha: dateOnly(fecha),
        fechaPago: dateOnly(fechaPago),
        frecuencia,
        imei,
        inicial,
        plataforma,
        plazo,
        referencia,
        sede: sede?.nombre || sedeInput,
        telefono,
        valorCredito,
        vendedor: seller?.vendedor.nombre || vendedorInput,
      },
      ok: errors.length === 0,
      rowNumber,
      warnings,
    };
  });

  for (const row of resultRows) {
    if (!row.normalized.cedula) continue;
    try {
      await assertDocumentNotBlacklisted(row.normalized.cedula, db === prisma ? undefined : db as Prisma.TransactionClient);
    } catch (error) {
      if (!(error instanceof DocumentBlacklistError) || error.code === "DOCUMENT_BLACKLIST_UNAVAILABLE") throw error;
      row.errors.push(error.message);
      row.ok = false;
    }
  }

  return {
    catalogs,
    prepared: prepared.filter(row => resultRows[row.rowNumber - 1].ok),
    rows: resultRows,
    summary: {
      invalid: resultRows.filter((item) => !item.ok).length,
      total: resultRows.length,
      valid: resultRows.filter((item) => item.ok).length,
      warnings: resultRows.reduce((sum, item) => sum + item.warnings.length, 0),
    },
  };
}

async function generateUniqueFolio(usedFolios: Set<string>, db: Prisma.TransactionClient) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const folio = generateCreditFolio();

    if (usedFolios.has(folio)) {
      continue;
    }

    const existing = await db.credito.findUnique({
      where: {
        folio,
      },
      select: {
        id: true,
      },
    });

    if (!existing) {
      usedFolios.add(folio);
      return folio;
    }
  }

  const fallback = `FC-MASIVO-${Date.now()}-${usedFolios.size + 1}`;
  usedFolios.add(fallback);
  return fallback;
}

function buildContractSnapshot(
  row: PreparedCreditRow,
  options: {
    batchId: string;
    createdAt: Date;
    createdByUserId: number;
    createdByUserName: string;
  }
) {
  const totalCobrable = calculateCollectibleTotal(row);
  const cargosIncorporados = calculateEmbeddedCharges(row);
  const customer = row.individual?.values;

  return {
    origen: {
      tipo: MASS_CREDIT_SOURCE,
      batchId: options.batchId,
      creadoAt: options.createdAt.toISOString(),
      creadoPorUsuarioId: options.createdByUserId,
      creadoPor: options.createdByUserName,
      sinBloqueo: true,
      sinValidacionEntrega: true,
      sinFirmaDigital: true,
    },
    cliente: {
      nombre: row.cliente,
      cedula: row.cedula,
      telefono: row.telefono,
      direccion: row.direccion,
      correo: row.correo,
      fechaNacimiento: row.fechaNacimiento.toISOString(),
      genero: row.sexo,
      ...(customer && row.individual ? {
        primerNombre: customer.clientePrimerNombre,
        primerApellido: customer.clientePrimerApellido,
        segundoApellido: row.individual.segundoApellido,
        tipoDocumento: customer.clienteTipoDocumento,
        fechaExpedicion: new Date(`${customer.clienteFechaExpedicion}T12:00:00.000Z`).toISOString(),
        departamento: getColombiaDepartmentLabel(customer.clienteDepartamento),
        ciudad: customer.clienteCiudad,
        estadoCivil: customer.clienteEstadoCivil,
        estrato: customer.clienteEstrato,
        referenciasFamiliares: [
          {
            nombre: customer.referenciaFamiliar1Nombre,
            parentesco: customer.referenciaFamiliar1Parentesco,
            telefono: customer.referenciaFamiliar1Telefono,
          },
          {
            nombre: customer.referenciaFamiliar2Nombre,
            parentesco: customer.referenciaFamiliar2Parentesco,
            telefono: customer.referenciaFamiliar2Telefono,
          },
        ],
      } : {}),
    },
    equipo: {
      ...(row.individual ? { marca: row.individual.marca, modelo: row.individual.modelo } : {}),
      referencia: row.referencia,
      imei: row.imei,
      ...(row.plataforma ? { plataforma: row.plataforma } : {}),
    },
    financiero: {
      cuotaInicial: row.inicial,
      saldoBaseFinanciado: row.valorCredito,
      montoCredito: totalCobrable,
      cargosIncorporados,
      valorCuota: row.cuota,
      plazo: row.plazo,
      frecuenciaPago: row.frecuencia,
      fechaCredito: row.fecha.toISOString(),
      fechaPrimerPago: row.fechaPago.toISOString(),
    },
    asignacion: {
      aliadoId: row.aliadoId,
      aliado: row.aliadoNombre,
      sedeId: row.sedeId,
      sede: row.sedeNombre,
      vendedorId: row.vendedorId,
      vendedor: row.vendedorNombre,
    },
  };
}

export async function GET() {
  try {
    const access = await requireCentralAdmin();

    if (!access.ok) {
      return access.response;
    }

    const catalogs = await loadCatalogs();

    return NextResponse.json({
      ok: true,
      aliados: catalogs.aliados,
      sedes: catalogs.sedes,
      vendedores: catalogs.assignments.map((item) => ({
        id: item.vendedor.id,
        nombre: item.vendedor.nombre,
        documento: item.vendedor.documento,
        sedeId: item.sedeId,
      })),
    });
  } catch (error) {
    console.error("ERROR CARGANDO CREDITOS MASIVOS:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la configuracion de creditos masivos" },
      { status: 500 }
    );
  }
}

type ImportReceipt = { id: number; folio: string; row: ValidationRow; requestHash: string; batchId: string };
function committedResponse(receipts: ImportReceipt[]) {
  const rows = receipts.map(receipt => ({ ...receipt.row, createdCreditoId: receipt.id, createdFolio: receipt.folio }));
  return { ok: true, commit: true, created: rows.length, batchId: receipts[0].batchId, rows,
    summary: { created: rows.length, invalid: 0, total: rows.length, valid: rows.length,
      warnings: rows.reduce((count, row) => count + row.warnings.length, 0) } };
}

export async function POST(req: Request) {
  try {
    const access = await requireCentralAdmin();

    if (!access.ok) {
      return access.response;
    }

    const body = (await req.json()) as MassCreditBody;
    const sadminMode = readImportSadminMode(body.sadminMode);
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const commit = body.commit === true;
    const welcomeOnCreate = body.welcomeOnCreate === true && rows.length === 1;
    const requirePlatform = body.inputMode === "single" || welcomeOnCreate;
    const temporaryImeiConfirmed = body.temporaryImeiConfirmed === true;
    if (rows.some(row => !row || typeof row !== "object" || Array.isArray(row))) {
      return NextResponse.json({ error: "Cada fila debe contener los campos de un crédito" }, { status: 400 });
    }

    if (!rows.length) {
      return NextResponse.json(
        { error: "Debes cargar al menos una fila" },
        { status: 400 }
      );
    }

    if (rows.length > MAX_IMPORT_ROWS) {
      return NextResponse.json(
        { error: `Solo puedes cargar hasta ${MAX_IMPORT_ROWS} creditos por lote` },
        { status: 400 }
      );
    }
    if (body.welcomeOnCreate === true && rows.length !== 1) {
      return NextResponse.json(
        { error: "La bienvenida automática aplica al formulario de crédito individual.", code: "WELCOME_INDIVIDUAL_ONLY" },
        { status: 400 }
      );
    }
    if (body.inputMode !== undefined && body.inputMode !== "single" && body.inputMode !== "bulk") {
      return NextResponse.json({ error: "Modalidad de carga inválida", code: "INVALID_IMPORT_MODE" }, { status: 400 });
    }
    if (body.inputMode === "single" && rows.length !== 1) {
      return NextResponse.json({ error: "El formulario individual admite un solo crédito", code: "INDIVIDUAL_IMPORT_ONLY" }, { status: 400 });
    }

    if (temporaryImeiConfirmed && rows.length < 2) {
      return NextResponse.json(
        { error: "El IMEI temporal solo se permite en una carga histórica de al menos dos créditos.", code: "TEMPORARY_IMEI_BULK_ONLY" },
        { status: 400 }
      );
    }

    await ensureSecondCreditAuthorizationSchema();
    if (!commit) {
      const validation = await validateRows(rows, prisma, temporaryImeiConfirmed, sadminMode, requirePlatform, body.inputMode === "single");
      return NextResponse.json({ ok: validation.summary.invalid === 0, commit: false, rows: validation.rows, summary: validation.summary });
    }
    const requestId = requireImportConfirmation(body, sadminMode);
    const requestHash = createHash("sha256").update(JSON.stringify({
      rows, userId: access.user.id,
      ...(body.inputMode ? { inputMode: body.inputMode } : {}),
      ...(temporaryImeiConfirmed ? { temporaryImeiConfirmed: true } : {}),
      ...(sadminMode === "PENDING" ? { sadminMode: "PENDING" } : {}),
      ...(welcomeOnCreate ? { welcomeOnCreate: true } : {}),
    })).digest("hex");
    await ensureCreditDeviceReplacementSchema();
    if (welcomeOnCreate && process.env.DAPTA_WELCOME_VOICE_ENABLED === "true") await ensureCreditWelcomeVoiceSchema();
    const outcome = await prisma.$transaction(async (tx) => {
      // Replaying a confirmed request returns its original receipt, even after a
      // lost HTTP response. The lock also serializes concurrent double clicks.
      await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", `MASS_CREDIT_IMPORT:${requestId}`);
      const previous = await tx.$queryRawUnsafe<ImportReceipt[]>(`
        SELECT "id","folio", "contratoSnapshot"#>'{origen,importReceipt}' AS row,
          "contratoSnapshot"#>>'{origen,requestHash}' AS "requestHash",
          "contratoSnapshot"#>>'{origen,batchId}' AS "batchId"
        FROM "Credito" WHERE "contratoSnapshot"#>>'{origen,requestId}'=$1 ORDER BY "id"`, requestId);
      if (previous.length) {
        if (previous.length !== rows.length || previous.some(item => item.requestHash !== requestHash)) {
          throw new CreditApprovalError("IMPORT_REQUEST_CONFLICT", "Esta operación ya se usó con otros datos. Valida una nueva carga.", 409);
        }
        return { response: committedResponse(previous), welcome: null, voiceWelcomeEnqueued: false };
      }
      // Same document lock used by ordinary credit creation and the blacklist.
      const documents = [...new Set(rows.map(row => importDocument(row.cedula)).filter(Boolean))].sort();
      for (const document of documents) {
        await tx.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", `DOCUMENT_BLACKLIST:${document}`);
      }
      const validation = await validateRows(rows, tx, temporaryImeiConfirmed, sadminMode, requirePlatform, body.inputMode === "single");
      if (validation.summary.invalid > 0) {
        return { response: { ok: false, commit: false, rows: validation.rows, summary: validation.summary }, welcome: null, voiceWelcomeEnqueued: false };
      }
      const secondCreditEligibility = await getSecondCreditEligibility(tx, documents);
      const createdAt = new Date();
      const batchId = requestId;
      const usedFolios = new Set<string>();
      const foliosByRowNumber = new Map<number, string>();
      for (const row of validation.prepared) {
        foliosByRowNumber.set(row.rowNumber, await generateUniqueFolio(usedFolios, tx));
      }
      const created: ImportReceipt[] = [];
      const rowsByImei = [...validation.prepared].sort((left, right) =>
        left.imei.localeCompare(right.imei)
      );
      for (const row of rowsByImei) {
        await lockCreditDeviceReplacementImeiForCreditCreation(tx, {
          imei: row.imei,
          solicitudId: null,
          temporaryImportImei: temporaryImeiConfirmed,
        });
      }

      for (const row of validation.prepared) {
        const folio = foliosByRowNumber.get(row.rowNumber) || generateCreditFolio();
        const referenciaPago = generatePaymentReference(folio, row.cedula);
        const eligibility = secondCreditEligibility.get(row.cedula);
        const authorization = eligibility ? secondCreditCreationAuthorization(eligibility) : null;
        const totalCobrable = calculateCollectibleTotal(row);
        const cargosIncorporados = calculateEmbeddedCharges(row);
        const observation = buildMassCreditObservation({
          batchId,
          createdBy: access.user.nombre,
          rowNumber: row.rowNumber,
        });
        const snapshot = buildContractSnapshot(row, {
          batchId,
          createdAt,
          createdByUserId: access.user.id,
          createdByUserName: access.user.nombre,
        });
        Object.assign(snapshot.origen, {
          ...(authorization ? { segundoCreditoAutorizacion: authorization } : {}),
          requestId, requestHash, numeroCreditoSadmin: sadminMode === "PENDING" ? null : row.numeroCreditoSadmin,
          ...(temporaryImeiConfirmed ? { imeiTemporalPendienteCorreccion: true } : {}),
          sadminConfirmation: sadminMode === "PENDING" ? "PENDING_SADMIN" : "ADMIN_EXISTING_SADMIN",
          ...(sadminMode === "EXISTING" ? { sadminConfirmedAt: createdAt.toISOString() } : {}),
          importReceipt: validation.rows[row.rowNumber - 1],
        });
        if (temporaryImeiConfirmed) Object.assign(snapshot.equipo, { imeiTemporal: true });
        const customer = row.individual?.values;
        const credit = await tx.credito.create({
          data: {
            folio,
            clienteNombre: row.cliente,
            clientePrimerNombre: customer?.clientePrimerNombre ?? (row.cliente.split(/\s+/)[0] || row.cliente),
            clientePrimerApellido: customer?.clientePrimerApellido ?? (row.cliente.split(/\s+/).slice(1).join(" ") || null),
            clienteTipoDocumento: customer?.clienteTipoDocumento ?? "CC",
            ...(customer && row.individual ? {
              clienteFechaExpedicion: new Date(`${customer.clienteFechaExpedicion}T12:00:00.000Z`),
              clienteDepartamento: customer.clienteDepartamento,
              clienteCiudad: customer.clienteCiudad,
              equipoMarca: row.individual.marca,
              equipoModelo: row.individual.modelo,
            } : {}),
            clienteDocumento: row.cedula,
            clienteTelefono: row.telefono,
            clienteDireccion: row.direccion,
            clienteCorreo: row.correo,
            clienteFechaNacimiento: row.fechaNacimiento,
            clienteGenero: row.sexo,
            imei: row.imei,
            deviceUid: row.imei,
            referenciaEquipo: row.referencia,
            valorEquipoTotal: row.valorCredito + row.inicial,
            saldoBaseFinanciado: row.valorCredito,
            montoCredito: totalCobrable,
            cuotaInicial: row.inicial,
            plazoMeses: row.plazo,
            frecuenciaPago: row.frecuencia,
            tasaInteresEa: 0,
            valorInteres: cargosIncorporados,
            fianzaPorcentaje: 0,
            valorFianza: 0,
            valorCuota: row.cuota,
            fechaCredito: row.fecha,
            fechaPrimerPago: row.fechaPago,
            fechaProximoPago: row.fechaPago,
            referenciaPago,
            estado: "GENERADO",
            deliverableLabel: "Credito historico importado",
            deliverableReady: false,
            equalityService: MASS_CREDIT_SOURCE,
            equalityLastCheckAt: null,
            observacionAdmin: observation,
            contratoSnapshot: snapshot as Prisma.InputJsonValue,
            usuarioId: access.user.id,
            vendedorId: row.vendedorId,
            sedeId: row.sedeId,
          },
          select: {
            folio: true,
            id: true,
          },
        });

        const sadminRegistration = {
          creditoId: credit.id, actor: access.user, requestId, rowNumber: row.rowNumber, cedula: row.cedula,
        };
        if (sadminMode === "PENDING") {
          await registerImportedSadminCredit(tx, { ...sadminRegistration, sadminMode, createdAt });
        } else {
          await registerImportedSadminCredit(tx, {
            ...sadminRegistration, sadminMode, numeroCredito: row.numeroCreditoSadmin, confirmedAt: createdAt,
          });
        }
        created.push({
          folio: credit.folio,
          id: credit.id,
          row: validation.rows[row.rowNumber - 1], requestHash, batchId,
        });
      }

      const first = created[0];
      const voiceWelcome = welcomeOnCreate ? await enqueueCreditWelcomeVoice(tx, { creditId: first.id, source: "INDIVIDUAL_IMPORT" }) : null;
      return {
        response: committedResponse(created),
        voiceWelcomeEnqueued: Boolean(voiceWelcome?.eventId),
        welcome: welcomeOnCreate ? {
          creditId: first.id,
          phone: first.row.normalized.telefono,
          name: first.row.normalized.cliente,
        } : null,
      };
    }, { timeout: 60_000 });
    // A replay, preview or rollback never wakes voice; only its committed outbox does.
    if (outcome.voiceWelcomeEnqueued && process.env.DAPTA_WELCOME_VOICE_ENABLED === "true") {
      try {
        after(async () => {
          try {
            const { dispatchCreditWelcomeVoice } = await import("@/lib/credit-welcome-voice-dispatch");
            await dispatchCreditWelcomeVoice({ limit: 5 });
          } catch {
            console.error("[dapta-welcome-voice] Post-commit wakeup failed; the durable queue remains pending.");
          }
        });
      } catch {
        console.error("[dapta-welcome-voice] Could not schedule post-commit wakeup; the cron will process the queue.");
      }
    }
    // Replayed confirmations return a receipt without a welcome payload.
    // Only a newly committed individual credit requests a welcome.
    if (outcome.welcome) {
      const welcomeResult = await sendDaptaWelcome(outcome.welcome);
      console.info("[dapta-welcome] Individual import welcome result.", {
        creditId: outcome.welcome.creditId,
        result: welcomeResult,
      });
    }
    return NextResponse.json(outcome.response);
  } catch (error) {
    if (error instanceof SecondCreditAuthorizationError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    if (error instanceof CreditApprovalError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    }
    const duplicate = error as { code?: string; meta?: { code?: string } };
    if (duplicate.code === "P2002" || duplicate.code === "23505" || duplicate.meta?.code === "23505") {
      return NextResponse.json({ error: "Otro registro ya usa este número SADMIN o identificador. No se creó el lote. Valida nuevamente para revisar los errores por fila.", code: "IMPORT_DUPLICATE" }, { status: 409 });
    }
    const blacklistResponse = documentBlacklistErrorResponse(error);
    if (blacklistResponse) return blacklistResponse;
    if (error instanceof CreditDeviceReplacementError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    console.error("ERROR CREANDO CREDITOS MASIVOS:", error);
    return NextResponse.json(
      { error: "No se pudo confirmar el guardado del crédito y su registro SADMIN. Reintenta la misma operación para recuperar el resultado sin duplicar créditos.", code: "IMPORT_SAVE_FAILED" },
      { status: 500 }
    );
  }
}
