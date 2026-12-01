export type SedeItem = {
  id: number;
  nombre: string;
  codigo: string | null;
};

export type AliadoItem = {
  id: number;
  nombre: string;
  codigo: string | null;
  email: string | null;
  telefonoWhatsapp: string | null;
  activo: boolean;
  redescuentoPorcentaje?: number;
  redescuentoAndroidPorcentaje?: number;
  redescuentoIphonePorcentaje?: number;
  sedes: SedeItem[];
  totalSedes: number;
  totalCreditos: number;
  totalRecaudos: number;
};

export type ContactoAliado = { email: string; telefonoWhatsapp: string };
export type Rediscounts = { android: string; iphone: string };
export type NuevaSedeState = { nombre: string; codigo: string; usuario: string; clave: string };
export type AllyStatus = "todos" | "activos" | "inactivos";
export type AliadosPayload = {
  scope?: { central: boolean; aliadoId: number | null };
  sistemaCentral?: AliadoItem | null;
  aliados: AliadoItem[];
};

const countFormatter = new Intl.NumberFormat("es-CO");
const percentFormatter = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });

export function formatNumber(value: number) {
  return countFormatter.format(value || 0);
}

export function formatPercent(value: number) {
  return percentFormatter.format(Number.isFinite(value) ? value : 0);
}

export function redescuentoPorPlataforma(aliado: AliadoItem, plataforma: keyof Rediscounts) {
  const configured = plataforma === "android"
    ? aliado.redescuentoAndroidPorcentaje
    : aliado.redescuentoIphonePorcentaje;
  const percent = Number(configured);
  if (configured !== undefined && Number.isFinite(percent)) return percent;

  const legacyPercent = Number(aliado.redescuentoPorcentaje);
  return Number.isFinite(legacyPercent) ? legacyPercent : 0;
}

export function commercialTotals(aliados: AliadoItem[]) {
  return aliados.reduce((totals, aliado) => ({
    active: totals.active + Number(aliado.activo),
    sites: totals.sites + Number(aliado.totalSedes || 0),
    credits: totals.credits + Number(aliado.totalCreditos || 0),
    receipts: totals.receipts + Number(aliado.totalRecaudos || 0),
  }), { active: 0, sites: 0, credits: 0, receipts: 0 });
}

function searchText(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLocaleLowerCase("es-CO");
}

export function filterAllies(aliados: AliadoItem[], query: string, status: AllyStatus) {
  const term = searchText(query);
  return aliados.filter(aliado =>
    (status === "todos" || aliado.activo === (status === "activos")) &&
    (!term || searchText(aliado.nombre).includes(term) || searchText(aliado.codigo ?? "").includes(term))
  );
}
