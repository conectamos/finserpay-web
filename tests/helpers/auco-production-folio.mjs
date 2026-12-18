// Synthetic inputs for local tests only. No user, credit or database lookup.
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../../", import.meta.url)) } });
const { calculateFrenchAmortization } = await jiti.import("../../lib/credit-amortization.ts");
const { generatePaymentReference, resolveActivationFirstPaymentDate } = await jiti.import("../../lib/credit-factory.ts");

export function aucoFolioFixture() {
  const createdAt = new Date();
  const folio = "FC-AUCO-TEST-001";
  const payload = {
    clienteTipoDocumento: "CEDULA_DE_CIUDADANIA",
    clienteNombre: "CLIENTE DE PRUEBA", clienteDocumento: "1000000000",
    clienteTelefono: "3000000000", clienteCorreo: "firmante@example.com",
    clienteDireccion: "Direccion de prueba",
    referenciaFamiliar1Telefono: "3000000001", referenciaFamiliar2Telefono: "3000000002",
    equipoMarca: "MARCA", equipoModelo: "MODELO 128GB", referenciaEquipo: "MARCA MODELO 128GB",
    imei: "350000000000001", deviceUid: "350000000000001", plataformaDispositivo: "ANDROID",
    valorEquipoTotal: 1_000_000, cuotaInicial: 300_000, plazoMeses: 12, frecuenciaPago: "QUINCENAL",
  };
  const row = {
    id: 17, estado: "ABIERTO", creditoId: null, currentStep: 3,
    createdAt, expiresAt: new Date(createdAt.getTime() + 86_400_000),
    clienteDocumento: payload.clienteDocumento, clienteNombre: payload.clienteNombre,
    clienteTelefono: payload.clienteTelefono, payload,
    usuarioId: 1, usuarioNombre: "Usuario de prueba", usuarioLogin: "qa",
    vendedorId: null, vendedorNombre: null, vendedorDocumento: null, vendedorTelefono: null, vendedorEmail: null,
    sedeId: 1, sedeNombre: "Sede de prueba", sedeCodigo: "TST", sedeAliadoId: 1,
  };
  const { date: fechaPrimerPago } = resolveActivationFirstPaymentDate({
    frequency: payload.frecuenciaPago, activatedAt: createdAt,
  });
  const plan = calculateFrenchAmortization({
    calculoVersion: "ARES_FRANCES_V2", valorVenta: payload.valorEquipoTotal, cuotaInicial: payload.cuotaInicial,
    numeroCuotas: payload.plazoMeses, frecuenciaPago: payload.frecuenciaPago, fechaPrimerPago,
    tasaInteresEa: 29.24, fianzaCuotaPorcentaje: 75 / payload.plazoMeses, seguroCuotaPorcentaje: 0.03,
  });
  const credit = {
    ...payload, folio, contratoSnapshot: { borradorId: row.id }, fechaCredito: createdAt, fechaPrimerPago,
    referenciaPago: generatePaymentReference(folio, payload.clienteDocumento),
    montoCredito: plan.montoTotal, valorCuota: plan.cuotaCobro, valorCuotaComercial: plan.cuotaComercial,
    calculoVersion: plan.version, cuotaTotalExacta: plan.cuotaTotal, descuentoRedondeo: plan.descuentoRedondeo,
    tasaInteresEa: plan.tasaInteresEa, tasaPeriodo: plan.tasaPeriodo,
    fianzaModalidad: "TOTAL_CREDITO", fianzaTotalPorcentaje: 75, fianzaCuotaPorcentaje: plan.fianzaCuotaPorcentaje,
    seguroCuotaPorcentaje: plan.seguroCuotaPorcentaje, valorFianza: plan.valorFianzaTotal, valorSeguro: plan.valorSeguroTotal,
    redondeoComercialModo: "PISO", redondeoComercialMultiplo: 50,
    usuario: { nombre: row.usuarioNombre, usuario: row.usuarioLogin },
    sede: { nombre: row.sedeNombre, codigo: row.sedeCodigo, aliadoId: row.sedeAliadoId },
  };
  return { row, credit };
}
