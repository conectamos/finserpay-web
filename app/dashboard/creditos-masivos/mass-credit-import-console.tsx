"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
  type DragEvent,
  type HTMLInputTypeAttribute,
  type ReactNode,
} from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleCheck,
  Download,
  FileCheck2,
  FileSpreadsheet,
  Info,
  LoaderCircle,
  RefreshCw,
  Trash2,
  UploadCloud,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  DataTable,
  Input,
  PageHeader,
  Select,
  Tabs,
} from "@/app/_components/finser-ui";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { getQuincenalFirstPaymentDateObject } from "@/lib/credit-factory";
import { parseMassCreditMoney } from "@/lib/mass-credit-money";
import { COLOMBIA_DEPARTMENT_OPTIONS, getColombiaCityOptions } from "@/lib/colombia-locations";
import {
  DOCUMENT_TYPE_OPTIONS,
  GENDER_OPTIONS,
  MARITAL_STATUS_OPTIONS,
  SOCIOECONOMIC_STRATUM_OPTIONS,
} from "@/lib/credit-client-options";
import {
  INDIVIDUAL_DEFAULTS,
  readIndividualCredit,
  type IndividualErrors,
  type IndividualFields,
} from "@/lib/mass-credit-individual";
import styles from "./mass-credit-import.module.css";
import singleStyles from "./mass-credit-single.module.css";

type MassCreditInputRow = {
  aliado: string;
  cedula: string;
  numeroCreditoSadmin: string;
  cliente: string;
  cuota: string;
  fecha: string;
  fechaPago: string;
  frecuencia: string;
  imei: string;
  inicial: string;
  plazo: string;
  plataforma?: string;
  referencia: string;
  sede: string;
  telefono: string;
  valorCredito: string;
  vendedor: string;
  direccion: string;
  correo: string;
  fechaNacimiento: string;
  sexo: string;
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
    cuota: number;
    fecha: string | null;
    fechaPago: string | null;
    frecuencia: string;
    imei: string;
    inicial: number;
    plazo: number;
    plataforma?: "ANDROID" | "IPHONE" | null;
    referencia: string;
    sede: string;
    telefono: string;
    valorCredito: number;
    vendedor: string;
    direccion: string;
    correo: string;
    fechaNacimiento: string | null;
    sexo: string;
  };
  ok: boolean;
  rowNumber: number;
  warnings: string[];
};

type ValidationResponse = {
  batchId?: string;
  commit: boolean;
  created?: number;
  error?: string;
  ok: boolean;
  rows: ValidationRow[];
  summary: {
    created?: number;
    invalid: number;
    total: number;
    valid: number;
    warnings: number;
  };
};

type CatalogResponse = {
  aliados?: Array<{ id: number; nombre: string; codigo: string | null }>;
  ok?: boolean;
  sedes?: Array<{ aliadoId: number | null; id: number; nombre: string }>;
  vendedores?: Array<{
    documento: string | null;
    id: number;
    nombre: string;
    sedeId: number;
  }>;
};

type CatalogSede = NonNullable<CatalogResponse["sedes"]>[number];
type ManualRow = MassCreditInputRow & IndividualFields;

// Only customer fields may come from a previous credit. Never copy its
// SADMIN number, device, assignments, dates of sale, or financial conditions.
const CUSTOMER_FIELDS = [
  "nombres", "primerApellido", "segundoApellido", "fechaExpedicion", "fechaNacimiento",
  "telefono", "correo", "direccion", "sexo", "estadoCivil", "estrato", "departamento", "ciudad",
  "referenciaFamiliar1Nombre", "referenciaFamiliar1Parentesco", "referenciaFamiliar1Telefono",
  "referenciaFamiliar2Nombre", "referenciaFamiliar2Parentesco", "referenciaFamiliar2Telefono",
] as const satisfies readonly (keyof ManualRow)[];

type CustomerLookup =
  | { status: "idle" | "searching" | "missing" | "error" }
  | { status: "found"; fullName: string };

type PendingLookup = {
  controller: AbortController;
  edited: Set<keyof ManualRow>;
};
type FieldKey = keyof MassCreditInputRow;
type InputMode = "bulk" | "single";
type SadminMode = "EXISTING" | "PENDING";
type PreviewFilter = "all" | "errors" | "valid";
type AssignmentDefaults = Pick<MassCreditInputRow, "aliado" | "sede" | "vendedor">;
type LoadedFile = { name: string; selectedAt: Date; size: number };

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 250;

const FIELD_ORDER: FieldKey[] = [
  "fecha",
  "cedula",
  "cliente",
  "telefono",
  "referencia",
  "imei",
  "aliado",
  "sede",
  "vendedor",
  "inicial",
  "valorCredito",
  "cuota",
  "plazo",
  "frecuencia",
  "fechaPago",
  "numeroCreditoSadmin",
  "direccion",
  "correo",
  "fechaNacimiento",
  "sexo",
];

const FIELD_LABELS: Record<FieldKey, string> = {
  aliado: "ALIADO",
  cedula: "CEDULA",
  numeroCreditoSadmin: "Número de crédito en SADMIN",
  cliente: "CLIENTE",
  cuota: "CUOTA",
  fecha: "FECHA",
  fechaPago: "FECHA DE PAGO",
  frecuencia: "FRECUENCIA",
  imei: "IMEI",
  inicial: "INICIAL",
  plazo: "PLAZO",
  plataforma: "PRODUCTO",
  referencia: "REFERENCIA",
  sede: "SEDE",
  telefono: "TELEFONO",
  valorCredito: "VALOR DEL CREDITO",
  vendedor: "VENDEDOR",
  direccion: "DIRECCION",
  correo: "CORREO",
  fechaNacimiento: "FECHA DE NACIMIENTO",
  sexo: "SEXO",
};

const TEMPLATE_HEADER = FIELD_ORDER.map((key) => FIELD_LABELS[key]).join("\t");
const TEMPLATE_EXAMPLE_ROW = [
  "2026-06-27",
  "1234567890",
  "NOMBRE CLIENTE",
  "3001234567",
  "Samsung A15",
  "490154203237518",
  "CONECTAMOS",
  "SEDE CENTRO",
  "VENDEDOR UNO",
  "100000",
  "600000",
  "50000",
  "12",
  "QUINCENAL",
  "2026-07-17",
  "00012345",
  "Calle 10 # 20-30",
  "cliente@example.com",
  "1990-05-20",
  "FEMENINO",
];
const TEMPLATE_ROWS = [TEMPLATE_HEADER, TEMPLATE_EXAMPLE_ROW.join("\t")].join("\n");
const TEMPLATE_CSV = [
  FIELD_ORDER.map((key) => FIELD_LABELS[key]).join(";"),
  TEMPLATE_EXAMPLE_ROW.join(";"),
].join("\n");

const HEADER_ALIASES: Record<string, FieldKey> = {
  aliado: "aliado",
  cedula: "cedula",
  ccdocumento: "cedula",
  numerodecreditoensadmin: "numeroCreditoSadmin",
  numerocreditosadmin: "numeroCreditoSadmin",
  numerocreditoensadmin: "numeroCreditoSadmin",
  cliente: "cliente",
  cuota: "cuota",
  fecha: "fecha",
  fechadepago: "fechaPago",
  fechapago: "fechaPago",
  frecuencia: "frecuencia",
  imei: "imei",
  inicial: "inicial",
  plazo: "plazo",
  plataforma: "plataforma",
  producto: "plataforma",
  referencia: "referencia",
  sede: "sede",
  tel: "telefono",
  telefono: "telefono",
  valorcredito: "valorCredito",
  valordelcredito: "valorCredito",
  vendedor: "vendedor",
  direccion: "direccion",
  direccioncliente: "direccion",
  correoelectronico: "correo",
  correo: "correo",
  email: "correo",
  fechanacimiento: "fechaNacimiento",
  fechadenacimiento: "fechaNacimiento",
  sexo: "sexo",
  genero: "sexo",
};

const STRATUM_OPTIONS = SOCIOECONOMIC_STRATUM_OPTIONS.map(value => ({ label: value, value }));

const PRODUCT_OPTIONS = [
  { value: "ANDROID", label: "Android" },
  { value: "IPHONE", label: "iPhone" },
];

function normalizeHeader(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "")
    .toLowerCase();
}

function normalizeOption(value: unknown) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function detectDelimiter(line: string) {
  if (line.includes("\t")) return "\t";
  if (line.includes(";")) return ";";
  return ",";
}

function parseDelimitedLine(line: string, delimiter: string) {
  if (delimiter === "\t") {
    return line.split("\t").map((cell) => cell.trim());
  }

  const cells: string[] = [];
  let current = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"' && quoted && next === '"') {
      current += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  cells.push(current.trim());
  return cells;
}

function emptyRow(): MassCreditInputRow {
  return {
    aliado: "",
    cedula: "",
    numeroCreditoSadmin: "",
    cliente: "",
    cuota: "",
    fecha: "",
    fechaPago: "",
    frecuencia: "",
    imei: "",
    inicial: "",
    plazo: "",
    referencia: "",
    sede: "",
    telefono: "",
    valorCredito: "",
    vendedor: "",
    direccion: "",
    correo: "",
    fechaNacimiento: "",
    sexo: "",
  };
}

function defaultManualRow(): ManualRow {
  const today = new Date();
  const offset = today.getTimezoneOffset();
  const localDate = new Date(today.getTime() - offset * 60 * 1000);

  return {
    ...emptyRow(),
    ...INDIVIDUAL_DEFAULTS,
    fecha: localDate.toISOString().slice(0, 10),
    fechaPago: getQuincenalFirstPaymentDateObject(localDate.toISOString().slice(0, 10)).toISOString().slice(0, 10),
    frecuencia: "QUINCENAL",
    inicial: "0",
    plataforma: "",
  };
}

function hasManualCreditData(row: MassCreditInputRow) {
  return FIELD_ORDER.some((field) => {
    if (field === "fecha" || field === "fechaPago" || field === "frecuencia" || field === "inicial") return false;
    return String(row[field] || "").trim();
  });
}

function parseRows(raw: string) {
  let offset = 0;
  const lines = raw
    .split("\n")
    .map((line) => {
      const start = offset;
      offset += line.length + 1;
      return { text: line.trim(), start, end: start + line.trimEnd().length };
    })
    .filter(({ text }) => Boolean(text));

  if (!lines.length) return [];

  const delimiter = detectDelimiter(lines[0].text);
  const firstCells = parseDelimitedLine(lines[0].text, delimiter);
  const headerFields = firstCells.map((cell) => HEADER_ALIASES[normalizeHeader(cell)]);
  const hasHeader = headerFields.filter(Boolean).length >= 5;
  const rows = hasHeader ? lines.slice(1) : lines;
  const positions = hasHeader ? headerFields : FIELD_ORDER;

  return rows.flatMap(({ text, start, end }) => {
    const cells = parseDelimitedLine(text, delimiter);
    const row = emptyRow();

    positions.forEach((field, index) => {
      if (field) row[field] = cells[index] || "";
    });

    return FIELD_ORDER.some((field) => row[field]) ? [{ row, start, end }] : [];
  });
}

const pesoAmount = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

function money(value: number) {
  return `$ ${pesoAmount.format(Number(value || 0))}`;
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  return /[;"\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function postRows(rows: MassCreditInputRow[], inputMode: InputMode, commit: boolean, requestId?: string, temporaryImeiConfirmed = false, sadminMode: SadminMode = "EXISTING", welcomeOnCreate = false) {
  const response = await fetch("/api/creditos/masivos", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commit, rows, inputMode, requestId, sadminMode, sadminConfirmed: commit && sadminMode === "EXISTING", temporaryImeiConfirmed, ...(commit && welcomeOnCreate ? { welcomeOnCreate: true } : {}) }),
  });
  const data = (await response.json().catch(() => null)) as ValidationResponse | null;

  if (!response.ok || !data) {
    throw new Error(data?.error || "No se pudo procesar la carga");
  }

  return data;
}

function useCustomerLookup(
  manualRow: ManualRow,
  setManualRow: Dispatch<SetStateAction<ManualRow>>,
) {
  const [customerLookup, setCustomerLookup] = useState<CustomerLookup>({ status: "idle" });
  const pendingLookup = useRef<PendingLookup | null>(null);

  useEffect(() => () => pendingLookup.current?.controller.abort(), []);

  const cancelCustomerLookup = () => {
    pendingLookup.current?.controller.abort();
    pendingLookup.current = null;
    setCustomerLookup({ status: "idle" });
  };

  const lookupCustomer = (cedula: string, tipoDocumento: string, retry = false) => {
    cancelCustomerLookup();
    if (!/^\d{5,15}$/.test(cedula) || !tipoDocumento) return;

    const controller = new AbortController();
    const edited = new Set<keyof ManualRow>();
    if (retry || !manualRow.cedula) {
      for (const field of CUSTOMER_FIELDS) {
        if (manualRow[field]) edited.add(field);
      }
      if (edited.has("departamento")) edited.add("ciudad");
    }
    pendingLookup.current = { controller, edited };
    setCustomerLookup({ status: "searching" });
    const { signal } = controller;
    const timer = setTimeout(async () => {
      const timeout = setTimeout(() => {
        if (pendingLookup.current?.controller !== controller) return;
        controller.abort();
        pendingLookup.current = null;
        setCustomerLookup({ status: "error" });
      }, 10000);
      try {
        const response = await fetch("/api/creditos/masivos/cliente", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cedula, tipoDocumento }),
          cache: "no-store",
          signal,
        });
        if (!response.ok) throw new Error("lookup");
        const { cliente } = await response.json();
        if (signal.aborted) return;
        if (cliente === null) {
          setCustomerLookup({ status: "missing" });
          return;
        }
        if (cliente?.cedula !== cedula || cliente.tipoDocumento !== tipoDocumento) throw new Error("identity");
        setManualRow(current => {
          if (current.cedula !== cedula || current.tipoDocumento !== tipoDocumento) return current;
          const next = { ...current };
          for (const field of CUSTOMER_FIELDS) {
            if (!edited.has(field) && typeof cliente[field] === "string") next[field] = cliente[field];
          }
          return next;
        });
        setCustomerLookup({
          status: "found",
          fullName: !cliente.primerApellido && typeof cliente.nombreCompleto === "string" ? cliente.nombreCompleto : "",
        });
      } catch {
        if (!signal.aborted) setCustomerLookup({ status: "error" });
      } finally {
        clearTimeout(timeout);
        if (pendingLookup.current?.controller === controller) pendingLookup.current = null;
      }
    }, retry ? 0 : 450);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  };

  const markEdited = (field: keyof ManualRow) => {
    pendingLookup.current?.edited.add(field);
    if (field === "departamento") pendingLookup.current?.edited.add("ciudad");
  };

  return { customerLookup, lookupCustomer, cancelCustomerLookup, markEdited };
}

export default function MassCreditImportConsole() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorDetailsRef = useRef<HTMLDetailsElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<InputMode>("bulk");
  const [sadminMode, setSadminMode] = useState<SadminMode>("EXISTING");
  const [rawText, setRawText] = useState(TEMPLATE_HEADER);
  const [fileInfo, setFileInfo] = useState<LoadedFile | null>(null);
  const [dragging, setDragging] = useState(false);
  const [bulkDefaults, setBulkDefaults] = useState<AssignmentDefaults>({
    aliado: "",
    sede: "",
    vendedor: "",
  });
  const [manualRow, setManualRow] = useState<ManualRow>(defaultManualRow());
  const [showManualErrors, setShowManualErrors] = useState(false);
  const manualFormRef = useRef<HTMLDivElement>(null);
  const { customerLookup, lookupCustomer, cancelCustomerLookup, markEdited } =
    useCustomerLookup(manualRow, setManualRow);
  const [validations, setValidations] = useState<Record<InputMode, ValidationResponse | null>>({
    bulk: null,
    single: null,
  });
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState<"catalog" | "create" | "file" | "validate" | "template" | null>("catalog");
  const [notice, setNotice] = useState("");
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>("all");
  const [bulkEdited, setBulkEdited] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [creationFailed, setCreationFailed] = useState(false);
  const [temporaryImeiConfirmed, setTemporaryImeiConfirmed] = useState(false);
  const pendingRequests = useRef<Partial<Record<InputMode, { payload: string; id: string }>>>({});
  const creatingRef = useRef(false);

  const parsedRows = useMemo(() => parseRows(rawText), [rawText]);
  const bulkRows = useMemo(
    () =>
      parsedRows.map(({ row }) => ({
        ...row,
        aliado: row.aliado || bulkDefaults.aliado,
        sede: row.sede || bulkDefaults.sede,
        vendedor: row.vendedor || bulkDefaults.vendedor,
      })),
    [bulkDefaults, parsedRows]
  );
  const individual = useMemo(() => readIndividualCredit(manualRow), [manualRow]);
  const activeRows = mode === "single"
    ? (hasManualCreditData(manualRow) || individual.nombre ? [{ ...manualRow, cliente: individual.nombre }] : [])
    : bulkRows;
  const validation = mode === "bulk" && bulkEdited ? null : validations[mode];
  const bulkPreview = validations.bulk;
  const stalePreview = bulkEdited && Boolean(bulkPreview);
  const temporaryImeiForRequest = mode === "bulk" && temporaryImeiConfirmed;
  const templateExampleRow = TEMPLATE_EXAMPLE_ROW.map((value, index) =>
    sadminMode === "PENDING" && FIELD_ORDER[index] === "numeroCreditoSadmin" ? "" : value
  );
  const totalAmount = validation?.rows.length
    ? validation.rows.reduce((sum, row) => sum + parseMassCreditMoney(row.normalized.valorCredito), 0)
    : activeRows.reduce((sum, row) => sum + parseMassCreditMoney(row.valorCredito), 0);
  const assignmentValues = mode === "bulk" ? bulkDefaults : manualRow;

  const setModeValidation = (target: InputMode, value: ValidationResponse | null) => {
    setValidations((current) => ({ ...current, [target]: value }));
    if (target === "bulk") setBulkEdited(false);
    setCreationFailed(false);
  };

  const sedesById = useMemo(() => {
    const map = new Map<number, CatalogSede>();
    for (const sede of catalog?.sedes || []) map.set(sede.id, sede);
    return map;
  }, [catalog?.sedes]);

  const selectedAliado = useMemo(() => {
    const current = normalizeOption(assignmentValues.aliado);
    if (!current) return null;
    return (
      catalog?.aliados?.find(
        (aliado) =>
          normalizeOption(aliado.nombre) === current || normalizeOption(aliado.codigo) === current
      ) || null
    );
  }, [assignmentValues.aliado, catalog?.aliados]);

  const availableSedes = useMemo(() => {
    if (!selectedAliado) return [];
    return (catalog?.sedes || []).filter((sede) => sede.aliadoId === selectedAliado.id);
  }, [catalog?.sedes, selectedAliado]);

  const selectedSede = useMemo(() => {
    const current = normalizeOption(assignmentValues.sede);
    if (!current) return null;
    return availableSedes.find((sede) => normalizeOption(sede.nombre) === current) || null;
  }, [assignmentValues.sede, availableSedes]);

  const availableVendedores = useMemo(() => {
    if (!selectedAliado) return [];
    const sedeIds = new Set(
      selectedSede ? [selectedSede.id] : availableSedes.map((sede) => sede.id)
    );
    return (catalog?.vendedores || []).filter((vendedor) => sedeIds.has(vendedor.sedeId));
  }, [availableSedes, catalog?.vendedores, selectedAliado, selectedSede]);

  const manualProduct = PRODUCT_OPTIONS.find((option) => option.value === manualRow.plataforma);
  const searchingCustomer = mode === "single" && customerLookup.status === "searching";
  const canCreate =
    !searchingCustomer &&
    Boolean(validation) &&
    validation?.summary.invalid === 0 &&
    validation?.summary.total === activeRows.length &&
    activeRows.length > 0 &&
    (mode === "bulk" || Boolean(manualProduct)) &&
    !validation?.commit;

  const bulkStage = validation?.commit
    ? 4
    : bulkPreview?.summary.invalid
      ? 3
      : validation?.summary.valid
        ? 4
        : parsedRows.length
          ? 2
          : 1;

  const visibleRows = useMemo(() => {
    const rows = bulkPreview?.rows || [];
    if (previewFilter === "valid") return rows.filter((row) => row.ok);
    if (previewFilter === "errors") return rows.filter((row) => !row.ok);
    return rows;
  }, [previewFilter, bulkPreview]);

  const involvedAllies = new Set(activeRows.map((row) => normalizeOption(row.aliado)).filter(Boolean)).size;
  const involvedStores = new Set(activeRows.map((row) => normalizeOption(row.sede)).filter(Boolean)).size;

  const validationDisabledReason = searchingCustomer
    ? "Espera a que termine la búsqueda del cliente."
    : !activeRows.length
    ? mode === "bulk"
      ? "Carga un archivo CSV para continuar."
      : "Completa los datos del crédito para continuar."
    : mode === "single" && !manualProduct
      ? "Selecciona el producto del crédito (iPhone o Android)."
      : mode === "bulk" && activeRows.length > MAX_IMPORT_ROWS
        ? `El lote supera el límite de ${MAX_IMPORT_ROWS} registros.`
        : loading
          ? "Hay un proceso en curso."
          : "";

  const createDisabledReason = validation?.commit
    ? "Este lote ya fue creado."
    : !validation
      ? "Primero valida la información."
      : validation.summary.invalid > 0
        ? "Corrige los errores y valida nuevamente."
        : !validation.summary.valid
          ? "No hay filas válidas para crear."
          : "";

  const loadCatalog = useCallback((showNotice: boolean) =>
    fetch("/api/creditos/masivos", { cache: "no-store" })
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as (CatalogResponse & { error?: string }) | null;
        if (!response.ok || !data) throw new Error(data?.error || "No se pudo cargar el catálogo");
        setCatalog(data);
        if (showNotice) setNotice("Catálogo actualizado.");
      })
      .catch((error: unknown) => {
        setNotice(error instanceof Error ? error.message : "Error cargando el catálogo");
      })
      .finally(() => setLoading(null)), []);

  useEffect(() => {
    void loadCatalog(false);
  }, [loadCatalog]);

  const switchMode = (nextMode: InputMode) => {
    if (loading || nextMode === mode) return;
    setMode(nextMode);
    setCreationFailed(false);
    setPreviewFilter("all");
    setNotice("");
  };

  const updateSadminMode = (value: string) => {
    if (loading || (value !== "EXISTING" && value !== "PENDING") || value === sadminMode) return;
    setSadminMode(value);
    setValidations({ bulk: null, single: null });
    setBulkEdited(false);
    pendingRequests.current = {};
    setCreationFailed(false);
    setConfirmOpen(false);
    setPreviewFilter("all");
    setNotice("Vuelve a validar la información con el estado SADMIN seleccionado.");
  };


  const updateManualField = (field: keyof ManualRow, value: string) => {
    setNotice("");
    const identity = field === "cedula" || field === "tipoDocumento";
    if (identity) {
      if (field === "cedula") value = value.replace(/[.\s]/g, "");
      if (manualRow[field] === value) return;
      setShowManualErrors(false);
      lookupCustomer(field === "cedula" ? value : manualRow.cedula,
        field === "tipoDocumento" ? value : manualRow.tipoDocumento);
    } else {
      markEdited(field);
    }
    setManualRow((current) => {
      const next = { ...current, [field]: value };
      if (identity && current.cedula) {
        for (const key of CUSTOMER_FIELDS) next[key] = "";
      }
      if (field === "departamento" && current.departamento !== value) next.ciudad = "";
      if ((field === "fecha" || field === "frecuencia") && next.frecuencia === "QUINCENAL") {
        next.fechaPago = next.fecha
          ? getQuincenalFirstPaymentDateObject(next.fecha).toISOString().slice(0, 10)
          : "";
      }
      return next;
    });
    setModeValidation("single", null);
  };

  const control = (field: keyof ManualRow, key: keyof IndividualErrors) => ({
    value: manualRow[field] ?? "",
    onChange: (value: string) => updateManualField(field, value),
    error: showManualErrors ? individual.errors[key] : undefined,
    required: field !== "segundoApellido",
  });

  const referenceControl = (index: 1 | 2, field: "Nombre" | "Parentesco" | "Telefono") => {
    const key = `referenciaFamiliar${index}${field}` as const;
    return control(key, key);
  };

  const updateAssignment = (field: keyof AssignmentDefaults, value: string) => {
    const patch: Partial<AssignmentDefaults> = { [field]: value };
    if (field === "aliado") {
      patch.sede = "";
      patch.vendedor = "";
    } else if (field === "sede") {
      patch.vendedor = "";
    }

    if (mode === "bulk") {
      setBulkDefaults((current) => ({ ...current, ...patch }));
      setModeValidation("bulk", null);
    } else {
      setManualRow((current) => ({ ...current, ...patch }));
      setModeValidation("single", null);
    }
  };

  const processFile = async (file: File) => {
    if (loading) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setNotice("Para cargar créditos, guarda el archivo como CSV UTF-8. El Excel solo sirve para preparar la plantilla.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setNotice("El archivo supera el limite de 5 MB.");
      return;
    }

    try {
      setLoading("file");
      setNotice("");
      const text = (await file.text()).replace(/\r\n/g, "\n");
      const rows = parseRows(text);

      if (!rows.length) throw new Error("El archivo no contiene registros para validar.");
      if (rows.length > MAX_IMPORT_ROWS) {
        throw new Error(`Solo puedes cargar hasta ${MAX_IMPORT_ROWS} creditos por lote.`);
      }

      setRawText(text);
      setFileInfo({ name: file.name, selectedAt: new Date(), size: file.size });
      setTemporaryImeiConfirmed(false);
      setModeValidation("bulk", null);
      setMode("bulk");
      setPreviewFilter("all");
      setNotice(`${file.name} cargado correctamente.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "No se pudo leer el archivo.");
    } finally {
      setLoading(null);
    }
  };

  const loadFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void processFile(file);
    event.target.value = "";
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file && !loading) void processFile(file);
  };

  const loadExample = () => {
    const example = sadminMode === "PENDING" ? [TEMPLATE_HEADER, templateExampleRow.join("\t")].join("\n") : TEMPLATE_ROWS;
    setRawText(example);
    setFileInfo({ name: "ejemplo-creditos-masivos.csv", selectedAt: new Date(), size: example.length });
    setTemporaryImeiConfirmed(false);
    setModeValidation("bulk", null);
    setNotice("Ejemplo cargado. Reemplaza sus datos antes de crear creditos.");
  };

  const removeBulkFile = () => {
    setRawText(TEMPLATE_HEADER);
    setFileInfo(null);
    setTemporaryImeiConfirmed(false);
    setModeValidation("bulk", null);
    setNotice("");
    setPreviewFilter("all");
  };

  function correctCsvRow(rowNumber: number) {
    const entry = parsedRows[rowNumber - 1];
    const editor = editorRef.current;
    const editorDetails = editorDetailsRef.current;
    if (!entry || !editor || !editorDetails || stalePreview || loading) return;
    editorDetails.open = true;
    editor.focus();
    editor.setSelectionRange(entry.start, entry.end);
    const lineHeight = Number.parseFloat(getComputedStyle(editor).lineHeight);
    const precedingLines = rawText.slice(0, entry.start).split("\n").length - 1;
    editor.scrollTop = Math.max(0, precedingLines * lineHeight - editor.clientHeight / 3);
  }

  const validate = async () => {
    if (validationDisabledReason) return;
    if (mode === "single" && Object.keys(individual.errors).length) {
      setShowManualErrors(true);
      setNotice("Corrige los campos señalados antes de validar el crédito.");
      if (manualFormRef.current) {
        requestAnimationFrame(() => manualFormRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      }
      return;
    }
    try {
      setLoading("validate");
      setNotice("");
      const data = await postRows(activeRows, mode, false, undefined, temporaryImeiForRequest, sadminMode);
      setModeValidation(mode, data);
      setPreviewFilter(data.summary.invalid ? "errors" : "all");
      setNotice(
        data.summary.invalid
          ? `${data.summary.invalid} fila(s) requieren corrección.`
          : `${data.summary.valid} fila(s) listas para crear.`
      );
    } catch (error) {
      setModeValidation(mode, null);
      setNotice(error instanceof Error ? error.message : "No se pudo validar");
    } finally {
      setLoading(null);
    }
  };

  const createCredits = async () => {
    if (!canCreate || creatingRef.current) return;
    creatingRef.current = true;
    try {
      setLoading("create");
      setNotice("");
      const welcomeOnCreate = mode === "single";
      const payload = JSON.stringify({ rows: activeRows, inputMode: mode, temporaryImeiConfirmed: temporaryImeiForRequest, sadminMode, ...(welcomeOnCreate ? { welcomeOnCreate: true } : {}) });
      if (pendingRequests.current[mode]?.payload !== payload) {
        pendingRequests.current[mode] = { payload, id: crypto.randomUUID() };
      }
      const data = await postRows(activeRows, mode, true, pendingRequests.current[mode]!.id, temporaryImeiForRequest, sadminMode, welcomeOnCreate);
      setModeValidation(mode, data);
      setPreviewFilter(data.summary.invalid ? "errors" : "all");
      setNotice(data.commit
        ? `${data.created || 0} crédito(s) ${sadminMode === "PENDING" ? "creados en FINSER PAY; pendientes de creación en SADMIN." : "creados con su número SADMIN confirmado."}${temporaryImeiForRequest ? " IMEI temporales pendientes de corrección administrativa." : ""}`
        : `${data.summary.invalid} fila(s) requieren corrección. No se creó ningún crédito.`);
    } catch (error) {
      setCreationFailed(true);
      setNotice(error instanceof Error ? error.message : "No se pudo confirmar el guardado. Reintenta la misma operación.");
    } finally {
      setLoading(null);
      setConfirmOpen(false);
      creatingRef.current = false;
    }
  };

  const downloadTemplate = () => {
    const csv = sadminMode === "PENDING"
      ? [FIELD_ORDER.map((key) => FIELD_LABELS[key]).join(";"), templateExampleRow.join(";")].join("\n")
      : TEMPLATE_CSV;
    const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "plantilla-creditos-masivos.csv";
    link.click();
    URL.revokeObjectURL(url);
    setNotice("Plantilla descargada: plantilla-creditos-masivos.csv");
  };

  const downloadExcelTemplate = async () => {
    if (loading) return;
    setLoading("template");
    setNotice("");
    try {
      const { buildMassCreditWorkbook, MASS_CREDIT_XLSX_TYPE } = await import("@/lib/mass-credit-spreadsheet");
      const buffer = await buildMassCreditWorkbook(FIELD_ORDER.map(key => FIELD_LABELS[key]), templateExampleRow);
      const url = URL.createObjectURL(new Blob([new Uint8Array(buffer)], { type: MASS_CREDIT_XLSX_TYPE }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "plantilla-creditos-masivos.xlsx";
      link.click();
      URL.revokeObjectURL(url);
      setNotice("Llena la plantilla Excel con el IMEI como Texto y luego guarda una copia como CSV UTF-8 para cargarla.");
    } catch {
      setNotice("No se pudo descargar la plantilla Excel. Intenta de nuevo.");
    } finally { setLoading(null); }
  };

  const downloadResult = () => {
    if (!validation?.rows.length) return;
    const header = ["FILA", "ESTADO", "FOLIO", "CLIENTE", "CEDULA", "Número de crédito en SADMIN", "SEDE", "VENDEDOR", "CREDITO", "CUOTA", "NOTAS", "DIRECCION", "CORREO", "FECHA DE NACIMIENTO", "SEXO", "ESTADO SADMIN"];
    const rows = validation.rows.map((row) => [
      row.rowNumber,
      row.createdFolio ? "CREADO" : row.ok ? "VALIDO" : "ERROR",
      row.createdFolio || "",
      row.normalized.cliente,
      row.normalized.cedula,
      row.normalized.numeroCreditoSadmin,
      row.normalized.sede,
      row.normalized.vendedor,
      row.normalized.valorCredito,
      row.normalized.cuota,
      [...row.errors, ...row.warnings].join(" | "),
      row.normalized.direccion,
      row.normalized.correo,
      row.normalized.fechaNacimiento || "",
      row.normalized.sexo,
      row.normalized.estadoSadmin === "PENDIENTE_CREACION" || (!row.normalized.estadoSadmin && sadminMode === "PENDING")
        ? "PENDIENTE_CREACION"
        : row.createdFolio ? "CREADO_SADMIN" : "NUMERO_POR_CONFIRMAR",
    ]);
    const content = [header, ...rows].map((row) => row.map(csvCell).join(";")).join("\n");
    const blob = new Blob(["\uFEFF", content], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `resultado-creditos-${validation.batchId || "validacion"}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const clearCurrentMode = () => {
    if (mode === "bulk") {
      removeBulkFile();
      setBulkDefaults({ aliado: "", sede: "", vendedor: "" });
    } else {
      cancelCustomerLookup();
      setManualRow(defaultManualRow());
      setShowManualErrors(false);
      delete pendingRequests.current.single;
      setModeValidation("single", null);
      setNotice("");
    }
  };

  const noticeDanger = /error|no se pudo|no contiene|ningún crédito|requieren corrección|debe|supera|solo puedes|corrige/i.test(notice);

  return (
    <main className={styles.main}>
      <PageHeader
        className={styles.heading}
        title="Créditos masivos"
        actions={
          <>
            <Button onClick={() => { setLoading("catalog"); void loadCatalog(true); }} disabled={loading !== null}>
              <RefreshCw className={loading === "catalog" ? "h-4 w-4 animate-spin" : "h-4 w-4"} strokeWidth={1.8} />
              {loading === "catalog" ? "Actualizando" : "Catálogo"}
            </Button>
            <Button onClick={() => void downloadExcelTemplate()} disabled={loading !== null}>
              <Download className="h-4 w-4" strokeWidth={1.8} />
              {loading === "template" ? "Preparando plantilla" : "Plantilla Excel"}
            </Button>
            <Button onClick={downloadTemplate} disabled={loading !== null}>
              <Download className="h-4 w-4" strokeWidth={1.8} />
              Plantilla CSV
            </Button>
          </>
        }
      />

      <div className={styles.controls}>
        <Tabs className={styles.tabs} aria-label="Modo de creación">
          <button id="mass-credit-bulk" type="button" role="tab" aria-controls="mass-credit-panel" aria-selected={mode === "bulk"} disabled={Boolean(loading)} onClick={() => switchMode("bulk")}>
            Carga de archivo
          </button>
          <button id="mass-credit-single" type="button" role="tab" aria-controls="mass-credit-panel" aria-selected={mode === "single"} disabled={Boolean(loading)} onClick={() => switchMode("single")}>
            Crédito individual
          </button>
        </Tabs>
        <ManualSelect
          className={styles.sadmin}
          label="Estado en SADMIN"
          placeholder="Selecciona el estado SADMIN"
          value={sadminMode}
          disabled={loading !== null}
          describedBy="mass-credit-sadmin-note"
          onChange={updateSadminMode}
          options={[
            { value: "EXISTING", label: "Ya existen en SADMIN" },
            { value: "PENDING", label: "Pendientes de crear en SADMIN" },
          ]}
        />
      </div>
      <p className={styles.sadminNote} id="mass-credit-sadmin-note">
        {sadminMode === "PENDING"
          ? "Deja vacío el número de crédito en SADMIN. Registra el número real y confirma su creación desde Aprobaciones de SADMIN."
          : "Ingresa el número SADMIN con sus ceros iniciales. Antes de crear, confirma que el crédito y sus codeudores ya están registrados allí."}
      </p>

      <div id="mass-credit-panel" role="tabpanel" aria-labelledby={`mass-credit-${mode}`}>
        {mode === "bulk" && <BulkStepper stage={bulkStage} committed={Boolean(validation?.commit)} />}
        <section className={styles.workspace}>
          <fieldset className={styles.inputPanel} disabled={loading !== null}>
          {mode === "bulk" ? (
            <Card className={styles.uploadCard}>
                <div
                  className={styles.dropZone}
                  data-dragging={dragging}
                  onDragEnter={(event) => {
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragOver={(event) => event.preventDefault()}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                >
                  {fileInfo ? (
                    <div className="w-full max-w-xl">
                      <FileSpreadsheet className={styles.uploadIcon} aria-hidden="true" />
                      <p className={styles.fileName}>{fileInfo.name}</p>
                      <p className={styles.fileRequirements}>{formatBytes(fileInfo.size)} · {parsedRows.length} {parsedRows.length === 1 ? "registro" : "registros"}</p>
                      <div className={styles.fileActions}>
                        <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={Boolean(loading)}>
                          <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
                          Reemplazar
                        </Button>
                        <Button variant="ghost" onClick={removeBulkFile} disabled={Boolean(loading)}>
                          <Trash2 className="h-4 w-4" strokeWidth={1.8} />
                          Retirar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className={styles.dropPrompt}>
                      <UploadCloud className={styles.uploadIcon} aria-hidden="true" />
                      <p>Arrastra tu archivo CSV aquí</p>
                      <Button onClick={() => fileInputRef.current?.click()} aria-describedby="mass-credit-file-requirements" disabled={Boolean(loading)}>
                        {loading === "file" ? "Leyendo archivo…" : "Seleccionar archivo"}
                      </Button>
                    </div>
                  )}
                  <input ref={fileInputRef} type="file" accept=".csv,text/csv" onChange={loadFile} hidden />
                  <p id="mass-credit-file-requirements" className={styles.fileRequirements}>CSV UTF-8 · Máx. 5 MB · Hasta {MAX_IMPORT_ROWS} registros</p>
                </div>
                <div className={styles.defaults}>
                  <p>Valores predeterminados para celdas vacías</p>
                <AssignmentFields
                  className={styles.assignment}
                  values={bulkDefaults}
                  catalog={catalog}
                  loading={loading}
                  selectedAliado={selectedAliado}
                  selectedSede={selectedSede}
                  availableSedes={availableSedes}
                  availableVendedores={availableVendedores}
                  sedesById={sedesById}
                  onChange={updateAssignment}
                />
                </div>
                <label className={styles.historyCheck}>
                  <input
                    type="checkbox"
                    checked={temporaryImeiConfirmed}
                    disabled={loading !== null || Boolean(validation?.commit)}
                    onChange={(event) => {
                      setTemporaryImeiConfirmed(event.target.checked);
                      setModeValidation("bulk", null);
                      setNotice("Vuelve a validar el archivo antes de crear los créditos.");
                    }}
                    className="h-4 w-4 shrink-0 accent-[var(--fp-lime)]"
                  />
                  <span>Lote histórico con IMEI temporales</span>
                </label>
                {temporaryImeiConfirmed && <p className={styles.sadminNote}>Todos los créditos del lote quedarán pendientes de corrección administrativa. Usa IMEI únicos de 15 dígitos.</p>}
                <details className={styles.disclosure}>
                  <summary>
                    <Info size={16} aria-hidden="true" />Ayuda para preparar el CSV<ChevronDown size={16} aria-hidden="true" />
                  </summary>
                  <div className={styles.helpContent}>
                    <p>En Excel, guarda el IMEI como Texto y exporta la plantilla a CSV UTF-8. Si el IMEI se ve como 1E+15, comprueba los 15 dígitos y recupera el valor original si se truncó.</p>
                    <p>{FIELD_ORDER.map((field) => FIELD_LABELS[field]).join(" · ")}</p>
                    <p>El cliente debe ser mayor de edad. Usa fechas AAAA-MM-DD o D/M/AAAA y completa la dirección, el correo, la fecha de nacimiento y el sexo.</p>
                    <p>QUINCENAL paga los días 02 y 17. CATORCENAL paga cada 14 días. MENSUAL paga cada mes. El primer pago quincenal cae el 17 del mismo mes si el crédito se origina del día 1 al 5, el 02 del mes siguiente del día 6 al 20 y el 17 del mes siguiente del día 21 al 31.</p>
                    <p>El vendedor debe pertenecer a la sede de la fila. Los IMEI históricos requieren la corrección administrativa correspondiente.</p>
                    <Button variant="ghost" onClick={loadExample}>Ver ejemplo</Button>
                  </div>
                </details>
            </Card>
          ) : (
            <div ref={manualFormRef} className={singleStyles.form} role="group" aria-label="Datos del crédito individual">
              <FormSection title="Cliente" description="Registra los datos tal como aparecen en el documento de identidad.">
                <ManualField label="Fecha" type="date" value={manualRow.fecha} onChange={(value) => updateManualField("fecha", value)} />
                <ManualField label="Número de crédito en SADMIN" value={manualRow.numeroCreditoSadmin} onChange={(value) => updateManualField("numeroCreditoSadmin", value)} />
                <ManualSelect label="Tipo de documento" placeholder="Selecciona el documento" options={DOCUMENT_TYPE_OPTIONS} {...control("tipoDocumento", "clienteTipoDocumento")} />
                <ManualField label={manualRow.tipoDocumento === "CEDULA_DE_CIUDADANIA" ? "Cédula" : "Número de documento"} inputMode="numeric" {...control("cedula", "clienteDocumento")} />
                <ManualField label="Fecha de expedición" type="date" {...control("fechaExpedicion", "clienteFechaExpedicion")} />
                <ManualField label="Fecha de nacimiento" type="date" {...control("fechaNacimiento", "clienteFechaNacimiento")} />
                <ManualField label="Nombres" {...control("nombres", "clientePrimerNombre")} />
                <ManualField label="Primer apellido" {...control("primerApellido", "clientePrimerApellido")} />
                <ManualField label="Segundo apellido (opcional)" {...control("segundoApellido", "clienteSegundoApellido")} />
                <div role="status" aria-live="polite" className={singleStyles.lookup} data-status={customerLookup.status}>
                  {customerLookup.status === "idle" && "Al ingresar el documento buscamos los datos del cliente en FINSER PAY."}
                  {customerLookup.status === "searching" && "Buscando cliente en FINSER PAY…"}
                  {customerLookup.status === "missing" && "Sin datos previos para este documento. Completa los campos del cliente."}
                  {customerLookup.status === "found" && (
                    <>
                      <strong>Cliente encontrado.</strong>{" "}
                      {customerLookup.fullName && <>Nombre registrado <b>{customerLookup.fullName}</b>. Separa los nombres y apellidos según el documento. </>}
                      {validation?.commit ? "Datos guardados en el nuevo crédito." : "Revisa y actualiza los datos. Los cambios se guardarán al crear este crédito."}
                    </>
                  )}
                  {customerLookup.status === "error" && (
                    <>
                      No se pudo consultar al cliente. Puedes completar los datos manualmente.{" "}
                      <button type="button" onClick={() => {
                        setModeValidation("single", null);
                        setNotice("");
                        lookupCustomer(manualRow.cedula, manualRow.tipoDocumento, true);
                      }}>
                        Reintentar búsqueda
                      </button>
                    </>
                  )}
                </div>
              </FormSection>

              <FormSection title="Contacto y residencia">
                <ManualField label="Teléfono" inputMode="tel" placeholder="WhatsApp del cliente" {...control("telefono", "clienteTelefono")} />
                <ManualField label="Correo electrónico" type="email" {...control("correo", "clienteCorreo")} />
                <ManualSelect label="Sexo" placeholder="Selecciona el sexo" options={GENDER_OPTIONS} {...control("sexo", "clienteGenero")} />
                <ManualSelect label="Estado civil" placeholder="Selecciona el estado civil" options={MARITAL_STATUS_OPTIONS} {...control("estadoCivil", "clienteEstadoCivil")} />
                <ManualSelect label="Estrato" placeholder="Selecciona el estrato" options={STRATUM_OPTIONS} {...control("estrato", "clienteEstrato")} />
                <ManualSelect label="Departamento" placeholder="Elige departamento" options={COLOMBIA_DEPARTMENT_OPTIONS} {...control("departamento", "clienteDepartamento")} />
                <ManualField label="Ciudad" list="individual-cities" disabled={!manualRow.departamento} placeholder={manualRow.departamento ? "Elige o escribe" : "Elige departamento"} {...control("ciudad", "clienteCiudad")} />
                <datalist id="individual-cities">
                  {getColombiaCityOptions(manualRow.departamento).map(city => <option key={city} value={city} />)}
                </datalist>
                <ManualField label="Dirección" className={singleStyles.address} {...control("direccion", "clienteDireccion")} />
              </FormSection>

              <FormSection title="Referencias familiares" description="Usa tres teléfonos distintos de 10 dígitos, uno para el cliente y uno para cada referencia.">
                {([1, 2] as const).map(index => (
                  <div className={singleStyles.reference} key={index}>
                    <ManualField label={`Nombre de la referencia ${index}`} {...referenceControl(index, "Nombre")} />
                    <ManualField label={`Parentesco ${index}`} {...referenceControl(index, "Parentesco")} />
                    <ManualField label={`Teléfono de la referencia ${index}`} inputMode="tel" {...referenceControl(index, "Telefono")} />
                  </div>
                ))}
              </FormSection>

              <FormSection title="Equipo" fieldClassName={singleStyles.equipment} description="Selecciona el producto para la liquidación al aliado.">
                <ManualSelect
                  label="Producto"
                  placeholder="iPhone o Android"
                  value={manualRow.plataforma || ""}
                  onChange={(value) => updateManualField("plataforma", value)}
                  options={PRODUCT_OPTIONS}
                  disabled={Boolean(loading)}
                  required
                />
                <ManualField label="Marca" {...control("marca", "marca")} />
                <ManualField label="Modelo o referencia" {...control("referencia", "referencia")} />
                <ManualField label="IMEI" inputMode="numeric" value={manualRow.imei} onChange={(value) => updateManualField("imei", value)} />
              </FormSection>

              <FormSection title="Asignación comercial">
                <AssignmentFields
                  className={singleStyles.assignmentFields}
                  values={manualRow}
                  catalog={catalog}
                  loading={loading}
                  selectedAliado={selectedAliado}
                  selectedSede={selectedSede}
                  availableSedes={availableSedes}
                  availableVendedores={availableVendedores}
                  sedesById={sedesById}
                  onChange={updateAssignment}
                />
              </FormSection>

              <FormSection
                title="Condiciones del crédito"
                fieldClassName={singleStyles.financialFields}
                help="Quincenal paga los días 02 y 17. Catorcenal conserva intervalos de 14 días. Para el primer pago quincenal, los créditos del 1 al 5 pagan el día 17 del mismo mes. Los del 6 al 20 pagan el día 02 del mes siguiente. Los del 21 al 31 pagan el día 17 del mes siguiente."
              >
                <ManualField label="Inicial" inputMode="numeric" value={manualRow.inicial} onChange={(value) => updateManualField("inicial", value)} />
                <ManualField label="Valor del crédito" inputMode="numeric" value={manualRow.valorCredito} onChange={(value) => updateManualField("valorCredito", value)} />
                <ManualField label="Cuota" inputMode="numeric" value={manualRow.cuota} onChange={(value) => updateManualField("cuota", value)} />
                <ManualField label="Plazo" inputMode="numeric" value={manualRow.plazo} onChange={(value) => updateManualField("plazo", value)} />
                <label className="grid gap-1.5">
                  <span className="text-xs font-bold text-[#475467]">Frecuencia</span>
                  <Select value={manualRow.frecuencia} onChange={(event) => updateManualField("frecuencia", event.target.value)}>
                    <option value="QUINCENAL">Quincenal (días 02 y 17)</option>
                    <option value="CATORCENAL">Catorcenal (cada 14 días)</option>
                    <option value="MENSUAL">Mensual</option>
                  </Select>
                </label>
                <ManualField label="Fecha del primer pago" type="date" value={manualRow.fechaPago} onChange={(value) => updateManualField("fechaPago", value)} />
              </FormSection>
            </div>
          )}
          </fieldset>

          <Card className={mode === "single" ? `${styles.summary} ${singleStyles.summary}` : styles.summary}>
          <h2>{mode === "bulk" ? "Resumen de carga" : "Resumen del crédito"}</h2>
          {mode === "bulk" && (
            <dl className={styles.summaryList}>
              <div><dt>Filas</dt><dd>{activeRows.length}</dd></div>
              <div><dt>Válidas</dt><dd data-tone="positive">{stalePreview ? "—" : validation?.summary.valid ?? 0}</dd></div>
              <div><dt>Con errores</dt><dd data-tone="danger">{stalePreview ? "—" : validation?.summary.invalid ?? 0}</dd></div>
              <div><dt>Creadas</dt><dd>{validation?.summary.created ?? validation?.created ?? 0}</dd></div>
            </dl>
          )}
          <div className={styles.amount} data-single={mode === "single"}>
            <span>Monto total <small>COP</small></span>
            <strong>{money(totalAmount)}</strong>
          </div>
          {mode === "single" && (
            <dl className={styles.summaryList}>
              <div><dt>Valor del equipo</dt><dd>{money(parseMassCreditMoney(manualRow.valorCredito) + parseMassCreditMoney(manualRow.inicial))}</dd></div>
            </dl>
          )}
          {mode === "single" && validation && (
            <div className={styles.singleResult} role="status">
              <Badge tone={validation.commit || validation.summary.invalid === 0 ? "positive" : "danger"}>
                {validation.commit ? "Crédito creado" : validation.summary.invalid ? "Hay datos por corregir" : "Validación aprobada"}
              </Badge>
              {validation.rows.map(row => (
                <div key={row.rowNumber}>
                  {row.createdFolio && <p>Folio <strong>{row.createdFolio}</strong></p>}
                  {row.errors.length > 0 && <ul className={styles.errorList}>{row.errors.map((message, i) => <li key={i}>{message}</li>)}</ul>}
                  {row.warnings.length > 0 && <ul className={styles.warningList}>{row.warnings.map((message, i) => <li key={i}>{message}</li>)}</ul>}
                </div>
              ))}
            </div>
          )}

          <div className={styles.summaryActions}>
            <Button onClick={() => void validate()} disabled={Boolean(validationDisabledReason)} aria-describedby={validationDisabledReason ? "mass-credit-action-note" : undefined}>
              {loading === "validate" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <FileCheck2 className="h-4 w-4" strokeWidth={1.8} />}
              {loading === "validate" ? "Validando…" : mode === "bulk" ? "Validar archivo" : "Validar crédito"}
            </Button>
            <Button
              onClick={() => setConfirmOpen(true)}
              disabled={!canCreate || loading !== null}
              aria-describedby={createDisabledReason ? "mass-credit-action-note" : undefined}
            >
              {loading === "create" ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" strokeWidth={1.8} />}
              {loading === "create" ? "Creando…" : creationFailed ? "Reintentar guardado" : mode === "bulk" ? "Crear créditos" : "Crear crédito"}
            </Button>
            {(mode === "single" || fileInfo || activeRows.length > 0) && (
              <Button variant="secondary" onClick={clearCurrentMode} disabled={Boolean(loading)}>Limpiar</Button>
            )}
            {Boolean(validation?.rows.length) && (
              <Button variant="ghost" onClick={downloadResult} disabled={Boolean(loading)}>
                <Download className="h-4 w-4" strokeWidth={1.8} />
                Descargar resultado
              </Button>
            )}
          </div>

          {(validationDisabledReason || createDisabledReason) && (
            <p className={styles.actionNote} id="mass-credit-action-note">{validationDisabledReason || createDisabledReason}</p>
          )}

          {notice ? (
            <div className={styles.notice} data-tone={noticeDanger ? "danger" : "neutral"} role="status" aria-live="polite">
              {noticeDanger ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" />}
              <span>{notice}</span>
            </div>
          ) : null}
        </Card>
      </section>

        {mode === "bulk" && (
          <Card className={styles.preview}>
            <div className={styles.previewHeader}>
              <h2>Vista previa y validación</h2>
              <div className={styles.filters} role="group" aria-label="Filtrar filas">
                <button type="button" aria-pressed={previewFilter === "all"} onClick={() => setPreviewFilter("all")}>Todos</button>
                <button type="button" aria-pressed={previewFilter === "valid"} onClick={() => setPreviewFilter("valid")}>Válidos</button>
                <button type="button" aria-pressed={previewFilter === "errors"} onClick={() => setPreviewFilter("errors")}>Con errores</button>
              </div>
            </div>
            {stalePreview && <p className={styles.stalePreview} role="status">Resultado de la validación anterior. Valida el archivo para actualizarlo.</p>}
            {visibleRows.length > 0 ? (
              <DataTable className={styles.tableWrap}>
                <table className={styles.table} aria-label="Resultado por fila">
                  <thead>
                    <tr>
                      {["Fila", "Estado", "Cliente", "Cédula", "IMEI", "Número de crédito en SADMIN", "Sede", "Vendedor", "Crédito", "Cuota", "Notas"].map((label) => (
                        <th key={label} scope="col">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row) => {
                      const warning = row.ok && row.warnings.length > 0;
                      const pendingSadmin = row.normalized.estadoSadmin === "PENDIENTE_CREACION" || (!row.normalized.estadoSadmin && sadminMode === "PENDING");
                      return (
                        <tr key={row.rowNumber} data-error={!row.ok}>
                          <td data-label="Fila"><strong>{row.rowNumber}</strong></td>
                          <td data-label="Estado">
                            <Badge tone={row.ok ? (warning ? "warning" : "positive") : "danger"}>
                              {row.createdFolio || (row.ok ? (warning ? "Advertencia" : "Válido") : "Error")}
                            </Badge>
                          </td>
                          <td data-label="Cliente">
                            <div>
                              <strong>{row.normalized.cliente || "—"}</strong>
                              <dl className={styles.clientData}>
                                <div><dt>Dirección</dt><dd>{row.normalized.direccion || "—"}</dd></div>
                                <div><dt>Correo</dt><dd>{row.normalized.correo || "—"}</dd></div>
                                <div><dt>Nacimiento</dt><dd>{row.normalized.fechaNacimiento || "—"}</dd></div>
                                <div><dt>Sexo</dt><dd>{GENDER_OPTIONS.find((option) => option.value === row.normalized.sexo)?.label || row.normalized.sexo || "—"}</dd></div>
                              </dl>
                            </div>
                          </td>
                          <td data-label="Cédula">{row.normalized.cedula || "—"}</td>
                          <td data-label="IMEI">{row.normalized.imei || "—"}</td>
                          <td data-label="SADMIN">
                            <div>
                              <span className="block">{row.normalized.numeroCreditoSadmin || "—"}</span>
                              <Badge tone={pendingSadmin ? "warning" : row.createdFolio ? "positive" : "neutral"} className="mt-1">
                                {pendingSadmin ? "Pendiente de creación en SADMIN" : row.createdFolio ? "Confirmado en SADMIN" : "Número por confirmar"}
                              </Badge>
                            </div>
                          </td>
                          <td data-label="Sede">{row.normalized.sede || "—"}</td>
                          <td data-label="Vendedor">{row.normalized.vendedor || "—"}</td>
                          <td className={styles.numeric} data-label="Crédito"><strong>{money(row.normalized.valorCredito)}</strong></td>
                          <td className={styles.numeric} data-label="Cuota"><span>{money(row.normalized.cuota)} · {row.normalized.plazo} pagos</span></td>
                          <td data-label="Notas">
                            <div>
                              {row.errors.length > 0 && <ul className={styles.errorList}>{row.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
                              {row.warnings.length > 0 && <ul className={styles.warningList}>{row.warnings.map((message, index) => <li key={index}>{message}</li>)}</ul>}
                              {!row.errors.length && !row.warnings.length && "Sin novedades"}
                              {!row.ok && !stalePreview && (
                                <Button variant="ghost" className={styles.correctRow} disabled={Boolean(loading)} aria-label={`Corregir fila ${row.rowNumber}`} onClick={() => correctCsvRow(row.rowNumber)}>Corregir fila</Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </DataTable>
            ) : (
              <p className={styles.previewEmpty}>
                {bulkPreview?.rows.length ? "No hay registros para este filtro." : activeRows.length ? "Valida el archivo para revisar los registros." : "Aún no hay registros."}
              </p>
            )}
            <details ref={editorDetailsRef} className={styles.disclosure}>
              <summary>Editar contenido CSV<ChevronDown size={16} aria-hidden="true" /></summary>
              <div className={styles.helpContent}>
                <p id="mass-credit-edit-note">Conserva los encabezados del archivo y vuelve a validar después de corregir los datos.</p>
                <textarea
                  ref={editorRef}
                  aria-label="Contenido editable de la carga"
                  aria-describedby="mass-credit-edit-note"
                  className={styles.csvEditor}
                  disabled={Boolean(loading)}
                  readOnly={Boolean(bulkPreview?.commit)}
                  value={rawText}
                  onChange={(event) => {
                    setRawText(event.target.value);
                    setBulkEdited(true);
                    setCreationFailed(false);
                    setNotice("");
                  }}
                />
              </div>
            </details>
          </Card>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="Confirmar creación de créditos"
        description={`Se crearán ${validation?.summary.valid || activeRows.length} crédito(s) por ${money(totalAmount)}, distribuidos en ${involvedAllies} aliado(s) y ${involvedStores} sede(s). ${sadminMode === "PENDING" ? "Se crearán en FINSER PAY y aparecerán en Aprobaciones de SADMIN como pendientes de creación. El administrador deberá registrar el número real y confirmar su creación en SADMIN." : "Al confirmar, declaras que los créditos y sus codeudores ya existen en SADMIN y que verificaste cada número contra ese sistema. Se guardará tu confirmación con el crédito y su solicitud en FINSER PAY."}${temporaryImeiForRequest ? " Los IMEI de todo el lote son temporales y quedarán pendientes de corrección administrativa posterior." : ""}${mode === "single" ? ` Producto seleccionado: ${manualProduct?.label || ""}. Al guardar el crédito individual se enviará la bienvenida por WhatsApp al celular registrado del cliente.` : ""}`}
        confirmLabel={sadminMode === "PENDING" ? "Crear y dejar pendiente en SADMIN" : "Confirmar SADMIN y crear"}
        busy={loading === "create"}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void createCredits()}
      />
    </main>
  );
}

function BulkStepper({ stage, committed }: { stage: number; committed: boolean }) {
  const steps = ["Cargar archivo", "Validar", "Corregir errores", "Crear créditos"];

  return (
    <ol className={styles.stepper} aria-label="Progreso de la carga">
      {steps.map((title, index) => {
        const number = index + 1;
        const complete = committed || number < stage;
        return (
          <li key={title} aria-current={!committed && number === stage ? "step" : undefined} data-complete={complete}>
            <span className={styles.stepNumber} aria-hidden="true">{complete ? <Check size={16} /> : number}</span>
            <span>{title}</span>
          </li>
        );
      })}
    </ol>
  );
}

function FormSection({
  children,
  description,
  fieldClassName,
  help,
  title,
}: {
  children: ReactNode;
  description?: string;
  fieldClassName?: string;
  help?: string;
  title: string;
}) {
  return (
    <section className={singleStyles.section}>
      <h2>{title}</h2>
      {description && <p className={singleStyles.note}>{description}</p>}
      <div className={[singleStyles.fields, fieldClassName].filter(Boolean).join(" ")}>{children}</div>
      {help && (
        <details className={singleStyles.paymentHelp}>
          <summary>Reglas de frecuencia y primer pago</summary>
          <p className={singleStyles.note}>{help}</p>
        </details>
      )}
    </section>
  );
}

function AssignmentFields({
  availableSedes,
  availableVendedores,
  catalog,
  className,
  loading,
  onChange,
  sedesById,
  selectedAliado,
  selectedSede,
  values,
}: {
  availableSedes: NonNullable<CatalogResponse["sedes"]>;
  availableVendedores: NonNullable<CatalogResponse["vendedores"]>;
  catalog: CatalogResponse | null;
  className?: string;
  loading: "catalog" | "create" | "file" | "validate" | "template" | null;
  onChange: (field: keyof AssignmentDefaults, value: string) => void;
  sedesById: Map<number, CatalogSede>;
  selectedAliado: NonNullable<CatalogResponse["aliados"]>[number] | null;
  selectedSede: CatalogSede | null;
  values: AssignmentDefaults;
}) {
  return (
    <div className={["grid gap-4 md:grid-cols-3", className].filter(Boolean).join(" ")}>
      <ManualSelect
        label="Aliado"
        value={values.aliado}
        onChange={(value) => onChange("aliado", value)}
        disabled={!catalog?.aliados?.length || loading === "catalog"}
        placeholder={loading === "catalog" ? "Cargando aliados..." : "Selecciona un aliado"}
        options={(catalog?.aliados || []).map((aliado) => ({
          value: aliado.nombre,
          label: aliado.codigo ? `${aliado.nombre} (${aliado.codigo})` : aliado.nombre,
        }))}
      />
      <ManualSelect
        label="Sede"
        value={values.sede}
        onChange={(value) => onChange("sede", value)}
        disabled={!selectedAliado || !availableSedes.length}
        placeholder={
          selectedAliado
            ? availableSedes.length
              ? "Selecciona una sede"
              : "Sin sedes disponibles"
            : "Primero selecciona aliado"
        }
        options={availableSedes.map((sede) => ({ value: sede.nombre, label: sede.nombre }))}
      />
      <ManualSelect
        label="Vendedor"
        value={values.vendedor}
        onChange={(value) => onChange("vendedor", value)}
        disabled={!selectedSede || !availableVendedores.length}
        placeholder={
          !selectedAliado
            ? "Primero selecciona aliado"
            : !selectedSede
              ? "Primero selecciona sede"
              : availableVendedores.length
                ? "Selecciona un vendedor"
                : "Sin vendedores disponibles"
        }
        options={availableVendedores.map((vendedor) => ({
          key: `${vendedor.sedeId}-${vendedor.id}`,
          value: vendedor.nombre,
          label: selectedSede
            ? vendedor.nombre
            : `${vendedor.nombre} - ${sedesById.get(vendedor.sedeId)?.nombre || "Sede"}`,
        }))}
      />
    </div>
  );
}

function ManualField({
  className,
  disabled,
  error,
  list,
  placeholder,
  required,
  inputMode,
  label,
  onChange,
  type = "text",
  value,
}: {
  className?: string;
  disabled?: boolean;
  error?: string;
  list?: string;
  placeholder?: string;
  required?: boolean;
  inputMode?: "decimal" | "email" | "none" | "numeric" | "search" | "tel" | "text" | "url";
  label: string;
  onChange: (value: string) => void;
  type?: HTMLInputTypeAttribute;
  value: string;
}) {
  return (
    <label className={className || "grid gap-1.5"}>
      <span className="text-xs font-bold text-[#475467]">{label}</span>
      <Input
        type={type}
        inputMode={inputMode}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        list={list}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        aria-invalid={Boolean(error)}
      />
      {error && <small className={singleStyles.error}>{error}</small>}
    </label>
  );
}

function ManualSelect({
  className,
  describedBy,
  disabled = false,
  error,
  label,
  onChange,
  options,
  placeholder,
  required = false,
  value,
}: {
  className?: string;
  describedBy?: string;
  error?: string;
  disabled?: boolean;
  label: string;
  onChange: (value: string) => void;
  options: ReadonlyArray<{ key?: string; label: string; value: string }>;
  placeholder: string;
  required?: boolean;
  value: string;
}) {
  return (
    <label className={className || "grid gap-1.5"}>
      <span className="text-xs font-bold text-[#475467]">{label}</span>
      <Select aria-invalid={Boolean(error)} aria-describedby={describedBy} value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled} required={required}>
        <option value="">{placeholder}</option>
        {options.map((option) => (
          <option key={option.key || option.value} value={option.value}>{option.label}</option>
        ))}
      </Select>
      {error && <small className={singleStyles.error}>{error}</small>}
    </label>
  );
}
