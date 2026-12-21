import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { buildMoraPortfolioWorkbook } = await jiti.import("../lib/analyst-mora-excel.ts");
const generatedAt = new Date("2026-10-29T02:30:15.000Z");
const COP = '[$$-es-CO] #,##0.00';
const fixture = (id = 1) => ({
  id, folio: `FC-${id}`, numeroCreditoVisible: `00000${id}`, clienteNombre: "María Muñoz & Hijos",
  clienteDocumento: "0012345678901234567890", clienteTelefono: "+57 03001234567", aliadoId: 7,
  referenciaFamiliar1Nombre: "María Ñandú", referenciaFamiliar1Parentesco: "Madre",
  referenciaFamiliar2Nombre: "Óscar Gómez", referenciaFamiliar2Parentesco: "Hermano",
  referenciaFamiliar1Telefono: "003001234567", referenciaFamiliar2Telefono: "+573100001234",
  aliadoNombre: "Aliado Bogotá", equipo: "Teléfono Ñ 256 GB", imei: "00123456789012345678",
  diasMora: 21, cuotasVencidas: 3, valorVencido: 1234.56, saldoPendiente: 9876.54,
  ultimoPago: "2026-10-28T04:59:59.000Z", fechaCredito: "2026-10-01T05:00:00.000Z", estadoGestion: "PRORROGA",
  ultimaGestion: { id: "event-1", creditoId: id, action: "LLAMADA", actedAt: "2026-10-28T05:00:00.000Z",
    responsibleUserId: 9, responsibleName: "José García", result: "Acuerdo de pago · 29/10/2026 · $ 1.234,56",
    resultCode: "ACUERDO_PAGO", agreementDate: "2026-10-29", agreementAmount: 1234.56,
    comment: "INTERNAL-COMMENT-NOT-EXPORTED", nextFollowUpAt: "2026-10-29T04:30:00.000Z", managementStatus: "ACUERDO_PAGO",
    actorUserId: 10, actorName: "INTERNAL-ACTOR-NOT-EXPORTED", createdAt: "2026-10-28T16:00:00.000Z", idempotencyKey: "PRIVATE-IDEMPOTENCY" },
  prorrogaActiva: { id: "private-extension-id", expiresOn: "2026-11-01", reason: "PRIVATE-EXTENSION-REASON",
    approvedAt: "2026-10-28T12:00:00.000Z", approvedByName: "PRIVATE-APPROVER", installmentNumber: 2, installmentDueDate: "2026-10-21" },
});
const headers = [
  "Crédito", "Cliente", "Documento", "Teléfono del cliente", "Nombre referencia 1", "Parentesco referencia 1", "Teléfono referencia 1",
  "Nombre referencia 2", "Parentesco referencia 2", "Teléfono referencia 2",
  "Aliado", "Equipo", "IMEI", "Días de mora", "Cuotas vencidas",
  "Valor vencido (COP)", "Saldo pendiente (COP)", "Último pago (Bogotá)", "Estado de gestión",
  "Última gestión (resultado)", "Responsable", "Fecha última gestión (Bogotá)", "Próxima gestión (Bogotá)",
  "Prórroga activa", "Prórroga hasta", "Fecha crédito",
];
async function roundTrip(items, options = { generatedAt }) {
  const before = structuredClone({ items, options });
  const buffer = await buildMoraPortfolioWorkbook(items, options).xlsx.writeBuffer();
  assert.equal(Buffer.from(buffer).subarray(0, 2).toString(), "PK", "debe ser un XLSX ZIP real");
  assert.deepEqual({ items, options }, before, "exportar no debe mutar la fuente ni los filtros");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}
function summaryValues(workbook) {
  const values = new Map();
  workbook.getWorksheet("Resumen").eachRow((row, index) => {
    if (index > 1) values.set(row.getCell(1).value, row.getCell(2));
  });
  return values;
}
function reportCell(sheet, header, row = 2) {
  const column = sheet.getRow(1).values.indexOf(header);
  assert.ok(column > 0, `No se encontró la columna ${header}`);
  return sheet.getRow(row).getCell(column);
}

test("XLSX real incluye todos los créditos, 26 columnas, tipos nativos y formato financiero", async () => {
  const items = Array.from({ length: 37 }, (_, index) => fixture(index + 1));
  const workbook = await roundTrip(items);
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Resumen", "Cartera en mora"]);
  const detail = workbook.getWorksheet("Cartera en mora");
  assert.equal(detail.rowCount, 38, "no debe truncarse a la página de 25 créditos");
  assert.equal(detail.columnCount, 26);
  assert.deepEqual(detail.getRow(1).values.slice(1), headers);
  assert.deepEqual(Array.from({ length: 37 }, (_, index) => reportCell(detail, "Crédito", index + 2).value), items.map(item => item.numeroCreditoVisible));
  for (const [header, expected] of [["Cliente", items[0].clienteNombre], ["Documento", items[0].clienteDocumento],
    ["Teléfono del cliente", items[0].clienteTelefono], ["Teléfono referencia 1", items[0].referenciaFamiliar1Telefono],
    ["Nombre referencia 1", items[0].referenciaFamiliar1Nombre], ["Parentesco referencia 1", items[0].referenciaFamiliar1Parentesco],
    ["Nombre referencia 2", items[0].referenciaFamiliar2Nombre], ["Parentesco referencia 2", items[0].referenciaFamiliar2Parentesco],
    ["Teléfono referencia 2", items[0].referenciaFamiliar2Telefono], ["Equipo", items[0].equipo], ["IMEI", items[0].imei],
    ["Estado de gestión", "Prórroga"], ["Última gestión (resultado)", items[0].ultimaGestion.result], ["Responsable", items[0].ultimaGestion.responsibleName]]) {
    const cell = reportCell(detail, header);
    assert.equal(cell.value, expected);
    assert.equal(cell.type, ExcelJS.ValueType.String);
    assert.equal(cell.numFmt, "@");
  }
  for (const [header, expected, format] of [["Días de mora", 21, "0"], ["Cuotas vencidas", 3, "0"], ["Valor vencido (COP)", 1234.56, COP], ["Saldo pendiente (COP)", 9876.54, COP]]) {
    const cell = reportCell(detail, header);
    assert.equal(cell.value, expected);
    assert.equal(cell.type, ExcelJS.ValueType.Number);
    assert.equal(cell.numFmt, format);
    assert.equal(cell.alignment.horizontal, "right");
  }
  for (const header of ["Último pago (Bogotá)", "Fecha última gestión (Bogotá)", "Próxima gestión (Bogotá)"]) {
    assert.equal(reportCell(detail, header).type, ExcelJS.ValueType.Date);
    assert.equal(reportCell(detail, header).numFmt, "dd/mm/yyyy hh:mm:ss");
  }
  for (const header of ["Prórroga hasta", "Fecha crédito"]) {
    assert.equal(reportCell(detail, header).type, ExcelJS.ValueType.Date);
    assert.equal(reportCell(detail, header).numFmt, "dd/mm/yyyy");
  }
  assert.equal(detail.autoFilter, "A1:Z38");
  assert.equal(detail.views[0].state, "frozen");
  assert.equal(detail.views[0].ySplit, 1);
  assert.equal(detail.views[0].showGridLines, false);
  assert.equal(detail.getCell("A1").fill.fgColor.argb, "FF151A21");
  assert.equal(detail.getCell("A2").border.bottom.color.argb, "FFD8DEE5");
  assert(detail.getColumn(reportCell(detail, "IMEI").col).width >= 23);
  const summary = summaryValues(workbook);
  assert.equal(summary.get("Créditos exportados").value, 37);
  assert.equal(summary.get("Total valor vencido (COP)").value, 45678.72);
  assert.equal(summary.get("Total saldo pendiente (COP)").value, 365431.98);
});

test("resumen conserva los filtros aplicados y fecha Bogotá, sin serializar parámetros adicionales", async () => {
  const filters = { q: "María <&> Bogotá", ally: "7", responsible: "9", minDays: "0", maxDays: "30",
    status: "PRORROGA", followUp: "2026-10-29", accessToken: "PRIVATE-FILTER-TOKEN", page: "9" };
  const workbook = await roundTrip([fixture()], { generatedAt, filters });
  const values = summaryValues(workbook);
  assert.equal(values.get("Búsqueda").value, filters.q);
  assert.equal(values.get("Aliado").value, "Aliado Bogotá · ID 7");
  assert.equal(values.get("Responsable").value, "José García · ID 9");
  assert.equal(values.get("Días de mora desde").value, "0");
  assert.equal(values.get("Días de mora hasta").value, "30");
  assert.equal(values.get("Estado de gestión").value, "Prórroga");
  assert.equal(values.get("Fecha próxima gestión").value.toISOString(), "2026-10-29T00:00:00.000Z");
  assert.equal(values.get("Generado el (Bogotá)").value.toISOString(), "2026-10-28T21:30:15.000Z");
  assert.equal(values.get("Zona horaria").value, "America/Bogota (UTC-05:00)");
  assert.equal(workbook.created.toISOString(), generatedAt.toISOString());
  assert(!JSON.stringify(workbook.model).includes("PRIVATE-FILTER-TOKEN"));
  const empty = summaryValues(await roundTrip([], { generatedAt, filters }));
  assert.equal(empty.get("Aliado").value, "ID 7", "sin registros conserva el filtro sin inventar el nombre");
  assert.equal(empty.get("Responsable").value, "ID 9");
});

test("identidades y resultados con prefijos de fórmula permanecen texto sin enlaces ni pérdida de ceros", async () => {
  const literals = ["=1+1", "+573001234567", "-00123", "@SUM(A1:A2)", '\t=HYPERLINK("https://example.test","x")',
    "000123456789012345678901234567890", "__proto__", "Niña Ñandú — Bogotá 😀"];
  const items = literals.map((value, index) => ({ ...fixture(index + 1), numeroCreditoVisible: value,
    clienteNombre: value, clienteDocumento: value, clienteTelefono: value, aliadoNombre: value, equipo: value,
    referenciaFamiliar1Nombre: value, referenciaFamiliar1Parentesco: value,
    referenciaFamiliar2Nombre: value, referenciaFamiliar2Parentesco: value,
    referenciaFamiliar1Telefono: value, referenciaFamiliar2Telefono: value,
    imei: value, estadoGestion: value, ultimaGestion: { ...fixture().ultimaGestion, result: value, responsibleName: value } }));
  const workbook = await roundTrip(items, { generatedAt, filters: { q: '=HYPERLINK("https://example.test")' } });
  const detail = workbook.getWorksheet("Cartera en mora");
  literals.forEach((value, index) => {
    for (const header of ["Crédito", "Cliente", "Documento", "Teléfono del cliente", "Nombre referencia 1", "Parentesco referencia 1", "Teléfono referencia 1", "Nombre referencia 2", "Parentesco referencia 2", "Teléfono referencia 2", "Aliado", "Equipo", "IMEI", "Estado de gestión", "Última gestión (resultado)", "Responsable"]) {
      const cell = reportCell(detail, header, index + 2);
      assert.equal(cell.value, value);
      assert.equal(cell.type, ExcelJS.ValueType.String);
      assert.equal(cell.formula, undefined);
      assert.equal(cell.hyperlink, undefined);
    }
  });
  for (const sheet of workbook.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    assert.equal(cell.formula, undefined);
    assert.equal(cell.hyperlink, undefined);
  }));
});

test("ceros permanecen números y ausencias no se convierten en saldos o gestiones inventados", async () => {
  const item = { ...fixture(), clienteDocumento: null, clienteTelefono: undefined, imei: null, diasMora: 0, cuotasVencidas: 0,
    referenciaFamiliar1Nombre: null, referenciaFamiliar1Parentesco: undefined,
    referenciaFamiliar2Nombre: undefined, referenciaFamiliar2Parentesco: null,
    referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: undefined,
    valorVencido: 0, saldoPendiente: 0, ultimoPago: null, ultimaGestion: null, prorrogaActiva: null, estadoGestion: "PENDIENTE" };
  const workbook = await roundTrip([item]);
  const detail = workbook.getWorksheet("Cartera en mora");
  for (const header of ["Días de mora", "Cuotas vencidas", "Valor vencido (COP)", "Saldo pendiente (COP)"]) assert.equal(reportCell(detail, header).value, 0);
  for (const header of ["Documento", "Teléfono del cliente", "Nombre referencia 1", "Parentesco referencia 1", "Teléfono referencia 1", "Nombre referencia 2", "Parentesco referencia 2", "Teléfono referencia 2", "IMEI", "Última gestión (resultado)", "Responsable"]) assert.equal(reportCell(detail, header).value, "");
  for (const header of ["Último pago (Bogotá)", "Fecha última gestión (Bogotá)", "Próxima gestión (Bogotá)", "Prórroga hasta"]) assert.equal(reportCell(detail, header).value, null);
  assert.equal(reportCell(detail, "Prórroga activa").value, "No");
  assert.equal(reportCell(detail, "Estado de gestión").value, "Pendiente");
  const missing = await roundTrip([{ ...item, valorVencido: null, saldoPendiente: undefined }, { ...item, id: 2, saldoPendiente: Infinity }]);
  const values = summaryValues(missing);
  assert.equal(values.get("Total valor vencido (COP)").value, null);
  assert.equal(values.get("Total saldo pendiente (COP)").value, null);
  assert(values.has("Importes no disponibles"));
  assert.equal(reportCell(missing.getWorksheet("Cartera en mora"), "Valor vencido (COP)").value, null);
  assert.equal(reportCell(missing.getWorksheet("Cartera en mora"), "Saldo pendiente (COP)", 3).value, null);
});

test("fechas se interpretan en Bogotá con límites de día y fechas calendario sin desplazamientos", async () => {
  const item = fixture();
  const workbook = await roundTrip([item, { ...fixture(2), fechaCredito: "2024-02-29", ultimoPago: "2026-10-28T00:00:00-05:00" }]);
  const detail = workbook.getWorksheet("Cartera en mora");
  assert.equal(reportCell(detail, "Último pago (Bogotá)").value.toISOString(), "2026-10-27T23:59:59.000Z");
  assert.equal(reportCell(detail, "Fecha última gestión (Bogotá)").value.toISOString(), "2026-10-28T00:00:00.000Z");
  assert.equal(reportCell(detail, "Próxima gestión (Bogotá)").value.toISOString(), "2026-10-28T23:30:00.000Z");
  assert.equal(reportCell(detail, "Prórroga hasta").value.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(reportCell(detail, "Fecha crédito").value.toISOString(), "2026-10-01T00:00:00.000Z");
  assert.equal(reportCell(detail, "Fecha crédito", 3).value.toISOString(), "2024-02-29T00:00:00.000Z");
  assert.equal(reportCell(detail, "Último pago (Bogotá)", 3).value.toISOString(), "2026-10-28T00:00:00.000Z");
  const previousDay = await roundTrip([{ ...item, fechaCredito: "2026-10-01T04:59:59Z" }]);
  assert.equal(reportCell(previousDay.getWorksheet("Cartera en mora"), "Fecha crédito").value.toISOString(), "2026-09-30T00:00:00.000Z");
});

test("fechas inválidas o sin zona no se normalizan ni usan implícitamente la zona del servidor", async () => {
  const invalid = ["not-a-date", "2026-02-30T12:00:00Z", "2026-10-28T25:00:00Z", "2026-10-28T12:60:00Z",
    "2026-10-28T12:00:60Z", "2026-10-28T12:00:00", "2026-10-28T12:00:00+99:00", "1899-12-31T12:00:00Z"];
  const items = invalid.map((value, index) => ({ ...fixture(index + 1), ultimoPago: value, fechaCredito: value,
    ultimaGestion: { ...fixture().ultimaGestion, actedAt: value, nextFollowUpAt: value },
    prorrogaActiva: { ...fixture().prorrogaActiva, expiresOn: "2026-02-30" } }));
  const detail = (await roundTrip(items)).getWorksheet("Cartera en mora");
  invalid.forEach((_, index) => {
    for (const header of ["Último pago (Bogotá)", "Fecha última gestión (Bogotá)", "Próxima gestión (Bogotá)", "Prórroga hasta", "Fecha crédito"]) assert.equal(reportCell(detail, header, index + 2).value, null);
  });
  assert.throws(() => buildMoraPortfolioWorkbook([], { generatedAt: new Date(NaN) }), /fecha de generación/);
});

test("prórroga depende de la autorización actual y solo exporta los datos de referencia autorizados", async () => {
  const item = { ...fixture(), estadoGestion: "SEGUIMIENTO", prorrogaActiva: null,
    ultimaGestion: { ...fixture().ultimaGestion, result: "Prórroga aprobada 4 días", resultCode: "PRORROGA_APROBADA" },
    contratoSnapshot: { secret: "PRIVATE-SNAPSHOT", referenciaTelefono: "PRIVATE-NESTED-PHONE" }, referenciaFamiliar1Telefono: "003001234568",
    referenciaFamiliar2Telefono: "+573101234568", referenciaFamiliar1Nombre: "María Ñandú",
    referenciaFamiliar1Parentesco: "Madre", referenciaFamiliar2Nombre: "Óscar Gómez", referenciaFamiliar2Parentesco: "Hermano",
    referenciaFamiliar1Direccion: "PRIVATE-REFERENCE-ADDRESS", claveHash: "PRIVATE-PASSWORD-HASH", deviceUid: "PRIVATE-DEVICE-TOKEN" };
  const workbook = await roundTrip([item, { ...fixture(2), prorrogaActiva: { ...fixture().prorrogaActiva, expiresOn: null } }]);
  const detail = workbook.getWorksheet("Cartera en mora");
  assert.equal(reportCell(detail, "Prórroga activa").value, "No", "una mención de prórroga no es una autorización activa");
  assert.equal(reportCell(detail, "Prórroga hasta").value, null);
  assert.equal(reportCell(detail, "Prórroga activa", 3).value, "Sí");
  assert.equal(reportCell(detail, "Prórroga hasta", 3).value, null, "vigencia abierta no inventa un vencimiento");
  assert.equal(reportCell(detail, "Teléfono referencia 1").value, item.referenciaFamiliar1Telefono);
  assert.equal(reportCell(detail, "Teléfono referencia 2").value, item.referenciaFamiliar2Telefono);
  assert.equal(reportCell(detail, "Nombre referencia 1").value, item.referenciaFamiliar1Nombre);
  assert.equal(reportCell(detail, "Parentesco referencia 1").value, item.referenciaFamiliar1Parentesco);
  assert.equal(reportCell(detail, "Nombre referencia 2").value, item.referenciaFamiliar2Nombre);
  assert.equal(reportCell(detail, "Parentesco referencia 2").value, item.referenciaFamiliar2Parentesco);
  const serialized = JSON.stringify(workbook.model);
  for (const secret of ["PRIVATE-SNAPSHOT", "PRIVATE-NESTED-PHONE", "PRIVATE-REFERENCE-ADDRESS", "PRIVATE-PASSWORD-HASH",
    "PRIVATE-DEVICE-TOKEN", "PRIVATE-IDEMPOTENCY", "PRIVATE-EXTENSION-REASON", "PRIVATE-APPROVER", "INTERNAL-COMMENT-NOT-EXPORTED", "INTERNAL-ACTOR-NOT-EXPORTED"]) {
    assert(!serialized.includes(secret), `${secret} no pertenece a las columnas autorizadas`);
  }
});

test("exportación vacía conserva encabezados, filtros y totales cero sin filas ficticias", async () => {
  const workbook = await roundTrip([]);
  const detail = workbook.getWorksheet("Cartera en mora");
  assert.equal(detail.rowCount, 1);
  assert.equal(detail.autoFilter, "A1:Z1");
  const values = summaryValues(workbook);
  assert.equal(values.get("Créditos exportados").value, 0);
  assert.equal(values.get("Total valor vencido (COP)").value, 0);
  assert.equal(values.get("Total saldo pendiente (COP)").value, 0);
  assert.equal(values.get("Aliado").value, "Todos");
  assert.equal(values.get("Responsable").value, "Todos");
  assert.equal(values.get("Estado de gestión").value, "Todos");
  assert.equal(values.get("Fecha próxima gestión").value, "Cualquier fecha");
});

test("gestión de cartera exporta todos los estados con su historial y conserva tipos en un XLSX real", async () => {
  const states = ["EN_MORA", "AL_DIA", "PAGADO", "ANULADO"];
  const items = Array.from({ length: 37 }, (_, index) => ({
    ...fixture(index + 1), estadoCartera: states[index % states.length],
    estadoGestion: "SEGUIMIENTO", prorrogaActiva: null,
    diasMora: index % 4 === 0 ? 21 : 0, cuotasVencidas: index % 4 === 0 ? 3 : 0, valorVencido: index % 4 === 0 ? 1234.56 : 0,
    saldoPendiente: index % 4 < 2 ? 9876.54 : 0,
  }));
  const workbook = await roundTrip(items, { generatedAt, scope: "all" });
  assert.equal(workbook.title, "Gestión de cartera");
  assert.equal(workbook.subject, "Todos los créditos y seguimiento del analista");
  assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ["Resumen", "Gestión de cartera"]);
  const detail = workbook.getWorksheet("Gestión de cartera");
  assert.equal(detail.rowCount, 38, "todos los resultados incluyen los que están fuera de la primera página");
  assert.equal(detail.columnCount, 27);
  assert.deepEqual(detail.getRow(1).values.slice(1), [...headers.slice(0, 13), "Estado de cartera", ...headers.slice(13)]);
  assert.equal(detail.autoFilter, "A1:AA38");
  assert.equal(detail.views[0].state, "frozen");
  const labels = ["En mora", "Al día", "Pagado", "Anulado"];
  items.forEach((item, index) => {
    const row = index + 2;
    assert.equal(reportCell(detail, "Crédito", row).value, item.numeroCreditoVisible);
    assert.equal(reportCell(detail, "Documento", row).value, item.clienteDocumento);
    assert.equal(reportCell(detail, "IMEI", row).value, item.imei);
    assert.equal(reportCell(detail, "Estado de cartera", row).value, labels[index % 4]);
    assert.equal(reportCell(detail, "Estado de cartera", row).type, ExcelJS.ValueType.String);
    assert.equal(reportCell(detail, "Días de mora", row).value, item.diasMora);
    assert.equal(reportCell(detail, "Cuotas vencidas", row).value, item.cuotasVencidas);
    assert.equal(reportCell(detail, "Cuotas vencidas", row).type, ExcelJS.ValueType.Number);
    assert.equal(reportCell(detail, "Valor vencido (COP)", row).value, item.valorVencido);
    assert.equal(reportCell(detail, "Valor vencido (COP)", row).type, ExcelJS.ValueType.Number);
    assert.equal(reportCell(detail, "Valor vencido (COP)", row).numFmt, COP);
    assert.equal(reportCell(detail, "Última gestión (resultado)", row).value, item.ultimaGestion.result, "el historial sigue disponible al estar al día, pagado o anulado");
    assert.equal(reportCell(detail, "Fecha última gestión (Bogotá)", row).value.toISOString(), "2026-10-28T00:00:00.000Z");
  });
  const summary = summaryValues(workbook);
  assert.equal(summary.get("Reporte").value, "Gestión de cartera · FINSER PAY");
  assert.equal(summary.get("Estado de cartera").value, "Todos");
  assert.equal(summary.get("Créditos exportados").value, 37);
});

test("resumen general conserva la selección financiera y el grupo de seguimiento incluso sin resultados", async () => {
  for (const [state, label] of [["EN_MORA", "En mora"], ["AL_DIA", "Al día"], ["PAGADO", "Pagado"], ["ANULADO", "Anulado"]]) {
    for (const [followup, group] of [["overdue", "Vencidos"], ["today", "Hoy"], ["scheduled", "Programados"]]) {
      const workbook = await roundTrip([], { generatedAt, scope: "all", filters: {
        financialStatus: state, followup, status: "PRORROGA", q: "000001", token: "PRIVATE-FILTER-TOKEN",
      } });
      const summary = summaryValues(workbook);
      assert.equal(summary.get("Estado de cartera").value, label);
      assert.equal(summary.get("Seguimientos").value, group);
      assert.equal(summary.get("Estado de gestión").value, "Prórroga");
      assert.equal(summary.get("Búsqueda").value, "000001");
      assert.equal(summary.get("Créditos exportados").value, 0);
      assert.equal(workbook.getWorksheet("Gestión de cartera").rowCount, 1);
      assert.equal(workbook.getWorksheet("Gestión de cartera").autoFilter, "A1:AA1");
      assert(!JSON.stringify(workbook.model).includes("PRIVATE-FILTER-TOKEN"));
    }
  }
  const overdue = summaryValues(await roundTrip([], { generatedAt, filters: { financialStatus: "AL_DIA", followup: "today" } }));
  assert.equal(overdue.has("Estado de cartera"), false, "el reporte existente de mora mantiene su alcance por defecto");
  assert.equal(overdue.has("Seguimientos"), false);
});

test("alcance general conserva prórrogas activas, identificadores y texto literal sin crear fórmulas", async () => {
  const item = { ...fixture(), estadoCartera: "EN_MORA", clienteNombre: '=HYPERLINK("https://example.test")',
    estadoGestion: "PRORROGA", saldoPendiente: 0, valorVencido: 0, diasMora: 0, cuotasVencidas: 0 };
  const workbook = await roundTrip([item], { generatedAt, scope: "all", filters: { status: "PRORROGA" } });
  const detail = workbook.getWorksheet("Gestión de cartera");
  assert.equal(reportCell(detail, "Cliente").value, item.clienteNombre);
  assert.equal(reportCell(detail, "Documento").value, item.clienteDocumento);
  assert.equal(reportCell(detail, "IMEI").value, item.imei);
  assert.equal(reportCell(detail, "Estado de cartera").value, "En mora");
  assert.equal(reportCell(detail, "Estado de gestión").value, "Prórroga");
  assert.equal(reportCell(detail, "Prórroga activa").value, "Sí");
  assert.equal(reportCell(detail, "Prórroga hasta").value.toISOString(), "2026-11-01T00:00:00.000Z");
  for (const header of ["Días de mora", "Cuotas vencidas", "Valor vencido (COP)", "Saldo pendiente (COP)"]) assert.equal(reportCell(detail, header).value, 0);
  for (const sheet of workbook.worksheets) sheet.eachRow(row => row.eachCell(cell => {
    assert.equal(cell.formula, undefined);
    assert.equal(cell.hyperlink, undefined);
  }));
  assert(!JSON.stringify(workbook.model).includes("PRIVATE-IDEMPOTENCY"));
  assert(!JSON.stringify(workbook.model).includes("INTERNAL-COMMENT-NOT-EXPORTED"));
});

test("ambos reportes incluyen referencias completas o parciales y cuotas vencidas exactas", async () => {
  const items = [
    fixture(),
    { ...fixture(2), referenciaFamiliar1Nombre: "Referencia sin teléfono", referenciaFamiliar1Parentesco: null,
      referenciaFamiliar1Telefono: null, referenciaFamiliar2Nombre: null, referenciaFamiliar2Parentesco: "Prima",
      referenciaFamiliar2Telefono: "0001234567890", cuotasVencidas: 1 },
    { ...fixture(3), referenciaFamiliar1Nombre: null, referenciaFamiliar1Parentesco: undefined,
      referenciaFamiliar2Nombre: undefined, referenciaFamiliar2Parentesco: null,
      referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: undefined, cuotasVencidas: 0, diasMora: 0, valorVencido: 0 },
    { ...fixture(4), clienteTelefono: "+573001234569", referenciaFamiliar1Telefono: '=HYPERLINK("https://example.test")',
      referenciaFamiliar2Telefono: "@SUM(A1:A2)", referenciaFamiliar1Nombre: "=1+1", referenciaFamiliar1Parentesco: "+00123",
      referenciaFamiliar2Nombre: "00000 Ñandú 😀", referenciaFamiliar2Parentesco: "@SUM(A1:A2)", cuotasVencidas: 7, valorVencido: 1 },
  ];
  for (const scope of ["overdue", "all"]) {
    const workbook = await roundTrip(items, { generatedAt, scope });
    const detail = workbook.getWorksheet(scope === "all" ? "Gestión de cartera" : "Cartera en mora");
    assert.equal(detail.columnCount, scope === "all" ? 27 : 26);
    const exportedHeaders = detail.getRow(1).values.slice(1);
    assert.deepEqual(exportedHeaders.slice(3, 10), ["Teléfono del cliente", "Nombre referencia 1", "Parentesco referencia 1", "Teléfono referencia 1", "Nombre referencia 2", "Parentesco referencia 2", "Teléfono referencia 2"]);
    assert.equal(exportedHeaders[exportedHeaders.indexOf("Días de mora") + 1], "Cuotas vencidas");
    items.forEach((item, index) => {
      for (const [header, value] of [["Teléfono del cliente", item.clienteTelefono],
        ["Nombre referencia 1", item.referenciaFamiliar1Nombre], ["Parentesco referencia 1", item.referenciaFamiliar1Parentesco], ["Teléfono referencia 1", item.referenciaFamiliar1Telefono],
        ["Nombre referencia 2", item.referenciaFamiliar2Nombre], ["Parentesco referencia 2", item.referenciaFamiliar2Parentesco], ["Teléfono referencia 2", item.referenciaFamiliar2Telefono]]) {
        const cell = reportCell(detail, header, index + 2);
        assert.equal(cell.value, value ?? "");
        assert.equal(cell.type, ExcelJS.ValueType.String);
        assert.equal(cell.numFmt, "@");
        assert.equal(cell.formula, undefined);
        assert.equal(cell.hyperlink, undefined);
      }
      const count = reportCell(detail, "Cuotas vencidas", index + 2);
      assert.equal(count.value, item.cuotasVencidas, "el conteo se recibe del plan: no se divide el valor vencido ni los días");
      assert.equal(count.type, ExcelJS.ValueType.Number);
      assert.equal(count.numFmt, "0");
    });
  }
});
