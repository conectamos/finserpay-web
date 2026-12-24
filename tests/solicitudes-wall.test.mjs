import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  canSeeSensitiveSolicitudData,
  canViewSolicitud,
  compareActiveSolicitudDraftPriority,
  getSolicitudActions,
  isSolicitudIdentityReleased,
  isSolicitudExpired,
  isSolicitudVisibleOnWall,
  normalizeSolicitudFilters,
  resolveSolicitudDeliveryStage,
  resolveSolicitudProcessStage,
  resolveSolicitudStage,
  selectCanonicalSolicitudesByDocument,
} from "../lib/solicitudes.ts";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readProjectFile = async (file) =>
  (await readFile(path.join(projectRoot, file), "utf8")).replace(/\r\n/g, "\n");

function sourceBlock(source, start, end) {
  const normalizedSource = source.replace(/\r\n/g, "\n");
  const startIndex = normalizedSource.indexOf(start);
  const endIndex = normalizedSource.indexOf(end, startIndex);

  assert.notEqual(startIndex, -1, `No se encontro el inicio: ${start}`);
  assert.notEqual(endIndex, -1, `No se encontro el final: ${end}`);
  return normalizedSource.slice(startIndex, endIndex);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const centralAdmin = {
  kind: "CENTRAL_ADMIN",
  userId: 1,
  aliadoId: 1,
  sedeId: null,
  vendedorId: null,
};
const approvalAnalyst = {
  kind: "APPROVAL_ANALYST",
  userId: 17,
  aliadoId: null,
  sedeId: null,
  vendedorId: null,
};
const allyAdmin = {
  kind: "ALLY_ADMIN",
  userId: 2,
  aliadoId: 10,
  sedeId: 101,
  vendedorId: null,
};
const supervisor = {
  kind: "SUPERVISOR",
  userId: 3,
  aliadoId: 10,
  sedeId: 101,
  vendedorId: 300,
};
const seller = {
  kind: "SELLER",
  userId: 4,
  aliadoId: 10,
  sedeId: 101,
  vendedorId: 401,
};
const ownSolicitud = {
  aliadoId: 10,
  sedeId: 101,
  vendedorId: 401,
  usuarioId: 4,
};
const supervisorOwnSolicitud = {
  aliadoId: 10,
  sedeId: 101,
  vendedorId: 300,
  usuarioId: 3,
};

test("normaliza filtros, limita paginacion y descarta valores invalidos", () => {
  const filters = normalizeSolicitudFilters({
    q: "  Ana\n   Pérez  ",
    desde: "2026-08-01",
    hasta: "2026-02-29",
    aliadoId: "10",
    sedeId: "0",
    asesorId: "401",
    plataforma: " iphone ",
    estado: " validacion_facial ",
    page: "999999",
    pageSize: "500",
    id: " draft:12 ",
  });

  assert.deepEqual(filters, {
    q: "Ana Pérez",
    desde: "2026-08-01",
    hasta: "",
    aliadoId: 10,
    sedeId: null,
    asesorId: 401,
    plataforma: "IPHONE",
    estado: "VALIDACION_FACIAL",
    page: 10_000,
    pageSize: 100,
    id: "draft:12",
  });
  assert.equal(normalizeSolicitudFilters({ estado: "INVENTADO" }).estado, "");
});

test("acepta URLSearchParams y valida fechas calendario reales", () => {
  const query = new URLSearchParams({
    q: "1110508726",
    desde: "2028-02-29",
    hasta: "2028-08-25",
    page: "2",
    pageSize: "50",
  });

  assert.deepEqual(normalizeSolicitudFilters(query), {
    q: "1110508726",
    desde: "2028-02-29",
    hasta: "2028-08-25",
    aliadoId: null,
    sedeId: null,
    asesorId: null,
    plataforma: "",
    estado: "",
    page: 2,
    pageSize: 50,
    id: "",
  });
});

test("aplica alcance central, de aliado, de sede y de asesor propietario", () => {
  const anotherAlly = { ...ownSolicitud, aliadoId: 20 };
  const anotherSite = { ...ownSolicitud, sedeId: 102 };
  const anotherSeller = { ...ownSolicitud, vendedorId: 402 };

  assert.equal(canViewSolicitud(centralAdmin, anotherAlly), true);
  assert.equal(canViewSolicitud(approvalAnalyst, anotherAlly), true);
  assert.equal(canViewSolicitud(allyAdmin, ownSolicitud), true);
  assert.equal(canViewSolicitud(allyAdmin, anotherSite), true);
  assert.equal(canViewSolicitud(allyAdmin, anotherAlly), false);
  assert.equal(canViewSolicitud(supervisor, ownSolicitud), true);
  assert.equal(canViewSolicitud(supervisor, anotherSeller), true);
  assert.equal(canViewSolicitud(supervisor, anotherSite), false);
  assert.equal(canViewSolicitud(supervisor, anotherAlly), false);
  assert.equal(canViewSolicitud(seller, ownSolicitud), true);
  assert.equal(canViewSolicitud(seller, anotherSeller), false);
  assert.equal(canViewSolicitud(seller, anotherSite), true);
  assert.equal(canViewSolicitud(seller, anotherAlly), false);
});

test("datos sensibles quedan restringidos a administradores y soporte nominal", () => {
  assert.equal(canSeeSensitiveSolicitudData(centralAdmin), true);
  assert.equal(canSeeSensitiveSolicitudData(approvalAnalyst), true);
  assert.equal(canSeeSensitiveSolicitudData(allyAdmin), true);
  assert.equal(canSeeSensitiveSolicitudData(supervisor), false);
  assert.equal(canSeeSensitiveSolicitudData(seller), false);
});

test("deriva etapas usando los estados reales de los subsistemas", () => {
  const cases = [
    [{ source: "DRAFT", draftState: "ABIERTO" }, "PROCESO"],
    [{ source: "DRAFT", dataCreditoStatus: "PENDING" }, "PROCESO"],
    [
      {
        source: "DRAFT",
        dataCreditoStatus: "PENDING",
        dataCreditoErrorCode: "RATE_LIMITED",
      },
      "PROCESO",
    ],
    [{ source: "DRAFT", dataCreditoStatus: "APROBADO" }, "PROCESO"],
    [{ source: "DRAFT", dataCreditoStatus: "RECHAZADO" }, "RECHAZADA"],
    [
      { source: "DRAFT", dataCreditoStatus: "APROBADO", veriffStatus: "REVIEW" },
      "PROCESO",
    ],
    [
      {
        source: "DRAFT",
        dataCreditoStatus: "APROBADO",
        veriffStatus: "APPROVED",
        currentStep: 4,
      },
      "PROCESO",
    ],
    [
      {
        source: "DRAFT",
        dataCreditoStatus: "APROBADO",
        veriffStatus: "APPROVED",
        firmaStatus: "SIGNED",
      },
      "PROCESO",
    ],
    [
      {
        source: "DRAFT",
        dataCreditoStatus: "NO_EVALUADO",
        dataCreditoErrorCode: "PROVIDER_TIMEOUT",
      },
      "ERROR_TECNICO",
    ],
    [
      { source: "DRAFT", draftState: "CERRADO", closedReason: "DESISTIDA" },
      "CANCELADA",
    ],
    [
      {
        source: "DRAFT",
        draftState: "CERRADO",
        closedReason: "EXPIRADA_15_DIAS",
      },
      "CANCELADA",
    ],
    [{ source: "CREDIT", creditState: "ENTREGABLE" }, "APROBADA"],
    [{ source: "CREDIT", creditState: "ANULADO" }, "CANCELADA"],
  ];

  for (const [signals, expected] of cases) {
    assert.equal(resolveSolicitudStage(signals), expected);
  }
});

test("la decisión final de identidad prevalece sobre la alerta de AUCO y conserva el estudio aprobado", () => {
  for (const aucoPhase of ["BLOCKED", "REVIEW"]) {
    const draft = { source: "DRAFT", draftState: "ABIERTO", dataCreditoStatus: "APROBADO", currentStep: 4, aucoPhase };
    assert.equal(resolveSolicitudStage(draft), "ERROR_TECNICO");
    const closed = { ...draft, draftState: "CERRADO", closedReason: "RECHAZADA", manualSaleAuthorized: true };
    assert.equal(resolveSolicitudStage(closed), "RECHAZADA");
    assert.equal(resolveSolicitudProcessStage(closed), null);
    assert.equal(resolveSolicitudStage({ ...closed, closedReason: "DESISTIDA" }), "CANCELADA");
    assert.equal(resolveSolicitudStage({ ...closed, source: "CREDIT", creditState: "ENTREGADO" }), "APROBADA");
  }
});

test("el muro oculta canceladas y desistidas sin borrar su clasificación histórica", () => {
  const desistida = resolveSolicitudStage({
    source: "DRAFT",
    draftState: "CERRADO",
    closedReason: "DESISTIDA",
  });
  const cancelada = resolveSolicitudStage({
    source: "CREDIT",
    creditState: "CANCELADO",
  });

  assert.equal(desistida, "CANCELADA");
  assert.equal(cancelada, "CANCELADA");
  assert.equal(isSolicitudVisibleOnWall(desistida), false);
  assert.equal(isSolicitudVisibleOnWall(cancelada), false);
  assert.equal(isSolicitudVisibleOnWall(desistida, "CANCELADA"), true);
  assert.equal(isSolicitudVisibleOnWall(cancelada, "CANCELADA"), true);
  for (const state of [
    "PROCESO",
    "APROBADA",
    "RECHAZADA",
    "ERROR_TECNICO",
    "VALIDACION_FACIAL",
  ]) {
    assert.equal(isSolicitudVisibleOnWall(state), true);
  }
});

test("mantiene la etapa operativa separada del estado PROCESO", () => {
  assert.equal(
    resolveSolicitudProcessStage({ source: "DRAFT", dataCreditoStatus: "PENDING" }),
    "CONSULTA_PENDIENTE"
  );
  assert.equal(
    resolveSolicitudProcessStage({
      source: "DRAFT",
      dataCreditoStatus: "PENDING",
      dataCreditoErrorCode: "EVALUATION_IN_PROGRESS",
    }),
    "CONSULTA_PENDIENTE"
  );
  assert.equal(
    resolveSolicitudProcessStage({ source: "DRAFT", dataCreditoStatus: "APROBADO" }),
    null
  );
  assert.equal(
    resolveSolicitudProcessStage({
      source: "DRAFT",
      dataCreditoStatus: "APROBADO",
      veriffStatus: "REVIEW",
    }),
    "VALIDACION_FACIAL"
  );
  assert.equal(
    resolveSolicitudProcessStage({
      source: "DRAFT",
      dataCreditoStatus: "APROBADO",
      veriffStatus: "APPROVED",
      currentStep: 4,
    }),
    "CONTRATOS"
  );
  assert.equal(
    resolveSolicitudProcessStage({
      source: "DRAFT",
      dataCreditoStatus: "APROBADO",
      firmaStatus: "SIGNED",
    }),
    "LISTA_PARA_ENTREGA"
  );
});

test("mantiene APROBADA como estado comercial y entrega como etapa operativa", () => {
  assert.equal(
    resolveSolicitudStage({ source: "CREDIT", creditState: "ENTREGABLE" }),
    "APROBADA"
  );
  assert.equal(
    resolveSolicitudDeliveryStage({ creditState: "ENTREGABLE", deliverableReady: true }),
    "LISTA_PARA_ENTREGA"
  );
  assert.equal(
    resolveSolicitudDeliveryStage({ creditState: "ENTREGABLE", hasDeliveryEvidence: true }),
    "ENTREGADA"
  );
});

test("expira exactamente al cumplir 15 dias calendario", () => {
  const createdAt = "2026-08-01T15:30:00.000Z";
  assert.equal(isSolicitudExpired(createdAt, "2026-08-16T15:29:59.999Z"), false);
  assert.equal(isSolicitudExpired(createdAt, "2026-08-16T15:30:00.000Z"), true);
  assert.equal(isSolicitudExpired("fecha-invalida", new Date()), false);
});

test("desistimiento, vencimiento o conciliacion liberan la cedula canonica", () => {
  assert.equal(
    isSolicitudIdentityReleased({
      source: "DRAFT",
      draftState: "CERRADO",
      closedReason: "DESISTIDA",
    }),
    true
  );
  assert.equal(
    isSolicitudIdentityReleased({
      source: "DRAFT",
      draftState: "CERRADO",
      closedReason: "DUPLICADA",
    }),
    true
  );
  assert.equal(
    isSolicitudIdentityReleased({
      source: "DRAFT",
      draftState: "CERRADO",
      closedReason: "EXPIRADA_15_DIAS",
    }),
    true
  );
  for (const input of [
    { source: "DRAFT", draftState: "ABIERTO", closedReason: null },
    { source: "DRAFT", draftState: "CERRADO", closedReason: "RECHAZADA" },
    { source: "DRAFT", draftState: "CERRADO", closedReason: "FINALIZADA" },
    { source: "CREDIT", draftState: null, closedReason: null },
  ]) {
    assert.equal(isSolicitudIdentityReleased(input), false);
  }
});

test("el muro prioriza el borrador abierto mas avanzado antes que el mas reciente", () => {
  const advanced = {
    source: "DRAFT",
    entityId: 1347,
    clienteDocumento: "1.105.616.341",
    currentStep: 3,
    createdAt: "2026-09-15T14:00:00.000Z",
    rawState: "ABIERTO",
  };
  const recent = {
    source: "DRAFT",
    entityId: 1348,
    clienteDocumento: "1105616341",
    currentStep: 2,
    createdAt: "2026-09-15T15:00:00.000Z",
    rawState: "ABIERTO",
  };

  assert.ok(compareActiveSolicitudDraftPriority(advanced, recent) > 0);
  assert.deepEqual(selectCanonicalSolicitudesByDocument([advanced, recent]), [
    advanced,
  ]);
});

test("el muro elige una sola solicitud reciente por cedula sin agrupar documentos vacios", () => {
  const rows = [
    {
      source: "DRAFT",
      entityId: 394,
      clienteDocumento: "93.448.416",
      createdAt: "2026-08-26T16:15:00.000Z",
    },
    {
      source: "DRAFT",
      entityId: 395,
      clienteDocumento: "93448416",
      createdAt: "2026-08-26T16:16:00.000Z",
    },
    {
      source: "DRAFT",
      entityId: 396,
      clienteDocumento: "93448416",
      createdAt: "2026-08-26T16:19:00.000Z",
    },
    {
      source: "DRAFT",
      entityId: 500,
      clienteDocumento: null,
      createdAt: "2026-08-26T16:20:00.000Z",
    },
    {
      source: "DRAFT",
      entityId: 501,
      clienteDocumento: "",
      createdAt: "2026-08-26T16:21:00.000Z",
    },
    {
      source: "DRAFT",
      entityId: 700,
      clienteDocumento: "10000001",
      createdAt: "2026-08-26T17:00:00.000Z",
    },
    {
      source: "CREDIT",
      entityId: 701,
      clienteDocumento: "10000001",
      createdAt: "2026-08-26T17:00:00.000Z",
    },
  ];

  const selected = selectCanonicalSolicitudesByDocument(rows);
  assert.deepEqual(
    selected.map((item) => `${item.source}-${item.entityId}`),
    ["DRAFT-396", "DRAFT-500", "DRAFT-501", "CREDIT-701"]
  );
});

test("una renovación rechazada más reciente conserva su expediente visible frente al crédito histórico", () => {
  const selected = selectCanonicalSolicitudesByDocument([
    {
      source: "CREDIT",
      entityId: 801,
      clienteDocumento: "1.083.028.847",
      createdAt: "2026-08-20T12:00:00.000Z",
      rawState: "ENTREGABLE",
    },
    {
      source: "DRAFT",
      entityId: 802,
      clienteDocumento: "1083028847",
      createdAt: "2026-08-26T12:00:00.000Z",
      rawState: "CERRADO",
      closedReason: "RECHAZADA",
    },
  ]);

  assert.deepEqual(
    selected.map((item) => `${item.source}-${item.entityId}`),
    ["DRAFT-802"]
  );
});

test("un credito anulado conserva su historial sin ocultar una nueva solicitud activa", () => {
  const annulledCredit = {
    source: "CREDIT",
    entityId: 811,
    clienteDocumento: "1.234.567.890",
    createdAt: "2026-10-07T12:00:00.000Z",
    rawState: "ANULADO",
  };
  const newDraft = {
    source: "DRAFT",
    entityId: 812,
    clienteDocumento: "1234567890",
    createdAt: "2026-10-07T13:00:00.000Z",
    rawState: "ABIERTO",
  };

  assert.deepEqual(selectCanonicalSolicitudesByDocument([annulledCredit]), [
    annulledCredit,
  ]);
  assert.deepEqual(
    selectCanonicalSolicitudesByDocument([annulledCredit, newDraft]),
    [newDraft]
  );
  assert.deepEqual(
    selectCanonicalSolicitudesByDocument([newDraft, annulledCredit]),
    [newDraft]
  );
});

test("una solicitud no liberada prevalece sobre una desistida mas reciente", () => {
  const selected = selectCanonicalSolicitudesByDocument([
    {
      source: "DRAFT",
      entityId: 901,
      clienteDocumento: "93448416",
      createdAt: "2026-08-20T12:00:00.000Z",
      rawState: "CERRADO",
      closedReason: "RECHAZADA",
    },
    {
      source: "DRAFT",
      entityId: 902,
      clienteDocumento: "93.448.416",
      createdAt: "2026-08-26T12:00:00.000Z",
      rawState: "CERRADO",
      closedReason: "DESISTIDA",
    },
  ]);

  assert.deepEqual(
    selected.map((item) => `${item.source}-${item.entityId}`),
    ["DRAFT-901"]
  );
});

test("la fabrica del borrador permite al vendedor o supervisor titular y rechaza ventas ajenas", () => {
  const openDraft = {
    ownership: ownSolicitud,
    source: "DRAFT",
    state: "PROCESO",
    draftState: "ABIERTO",
  };
  assert.deepEqual(getSolicitudActions({ viewer: seller, ...openDraft }), [
    "VER_DETALLE",
    "ABRIR_FABRICA",
    "DESISTIR",
  ]);
  assert.deepEqual(
    getSolicitudActions({
      viewer: seller,
      ...openDraft,
      ownership: { ...ownSolicitud, sedeId: 102 },
    }),
    ["VER_DETALLE", "ABRIR_FABRICA", "DESISTIR"]
  );
  assert.deepEqual(
    getSolicitudActions({
      viewer: seller,
      ...openDraft,
      state: "RECHAZADA",
      draftState: "CERRADO",
    }),
    ["VER_DETALLE", "DESISTIR"]
  );
  assert.deepEqual(
    getSolicitudActions({
      viewer: centralAdmin,
      ...openDraft,
      state: "RECHAZADA",
      draftState: "CERRADO",
    }),
    ["VER_DETALLE", "DESISTIR"]
  );
  assert.deepEqual(getSolicitudActions({ viewer: supervisor, ...openDraft }), [
    "VER_DETALLE",
  ]);
  assert.deepEqual(
    getSolicitudActions({
      viewer: supervisor,
      ...openDraft,
      ownership: supervisorOwnSolicitud,
    }),
    ["VER_DETALLE", "ABRIR_FABRICA", "DESISTIR"]
  );
  assert.deepEqual(
    getSolicitudActions({
      viewer: { ...supervisor, aliadoId: 20 },
      ...openDraft,
      ownership: supervisorOwnSolicitud,
    }),
    [],
    "el supervisor titular no puede cruzar aliados"
  );
  assert.deepEqual(getSolicitudActions({ viewer: allyAdmin, ...openDraft }), [
    "VER_DETALLE",
  ]);
  assert.deepEqual(getSolicitudActions({ viewer: centralAdmin, ...openDraft }), [
    "VER_DETALLE",
    "ABRIR_FABRICA",
    "DESISTIR",
  ]);
  assert.deepEqual(
    getSolicitudActions({ viewer: { ...seller, vendedorId: 402 }, ...openDraft }),
    []
  );
  assert.deepEqual(
    getSolicitudActions({ viewer: { ...seller, aliadoId: 20 }, ...openDraft }),
    []
  );
  assert.deepEqual(
    getSolicitudActions({
      viewer: seller,
      ...openDraft,
      state: "CANCELADA",
      draftState: "CERRADO",
    }),
    ["VER_DETALLE"]
  );
});

test("el muro respeta el bloqueo de desistimiento antes del QR y tras volver a pasos anteriores", () => {
  const protectedDraft = {
    ownership: ownSolicitud,
    source: "DRAFT",
    state: "PROCESO",
    draftState: "ABIERTO",
    withdrawalProtected: true,
  };
  assert.deepEqual(getSolicitudActions({ viewer: seller, ...protectedDraft }), [
    "VER_DETALLE", "ABRIR_FABRICA", "SOLICITAR_DESISTIMIENTO",
  ]);
  assert.deepEqual(getSolicitudActions({ viewer: approvalAnalyst, ...protectedDraft }), [
    "VER_DETALLE", "DESISTIR_EXCEPCIONAL", "ABRIR_SOLICITUD",
  ]);
  assert.deepEqual(getSolicitudActions({ viewer: allyAdmin, ...protectedDraft }), ["VER_DETALLE"]);
  assert.deepEqual(getSolicitudActions({ viewer: centralAdmin, ...protectedDraft }), [
    "VER_DETALLE", "DESISTIR_EXCEPCIONAL", "ABRIR_FABRICA",
  ]);

  for (const viewer of [seller, supervisor, allyAdmin]) {
    assert.deepEqual(
      getSolicitudActions({ viewer, ...protectedDraft, withdrawalPending: true }),
      ["VER_DETALLE"],
    );
  }
  for (const viewer of [centralAdmin, approvalAnalyst]) {
    assert.deepEqual(
      getSolicitudActions({ viewer, ...protectedDraft, withdrawalPending: true }),
      ["VER_DETALLE", "DESISTIR_EXCEPCIONAL"],
    );
    for (const state of ["RECHAZADA", "CANCELADA", "APROBADA"]) {
      assert.deepEqual(
        getSolicitudActions({ viewer, ...protectedDraft, state, draftState: "CERRADO" }),
        ["VER_DETALLE"],
      );
    }
  }
});

test("solo central abre en fabrica un credito aprobado", () => {
  assert.deepEqual(
    getSolicitudActions({
      viewer: centralAdmin,
      ownership: ownSolicitud,
      source: "CREDIT",
      state: "APROBADA",
      platform: "IPHONE",
    }),
    ["VER_DETALLE", "ABRIR_FABRICA", "CAMBIO_GARANTIA"]
  );
  for (const viewer of [allyAdmin, supervisor, seller]) {
    assert.deepEqual(
      getSolicitudActions({
        viewer,
        ownership: ownSolicitud,
        source: "CREDIT",
        state: "APROBADA",
        platform: "IPHONE",
      }),
      ["VER_DETALLE"]
    );
  }
  assert.deepEqual(
    getSolicitudActions({
      viewer: centralAdmin,
      ownership: ownSolicitud,
      source: "CREDIT",
      state: "CANCELADA",
      platform: "IPHONE",
    }),
    ["VER_DETALLE"]
  );
});

test("el analista ingresa a solicitudes y créditos de todos los estados sin operar la fábrica", () => {
  for (const source of ["DRAFT", "CREDIT"]) {
    for (const state of ["PROCESO", "APROBADA", "RECHAZADA", "CANCELADA", "ERROR_TECNICO"]) {
      for (const draftState of ["ABIERTO", "CERRADO"]) {
        assert.deepEqual(
          getSolicitudActions({
            viewer: approvalAnalyst,
            ownership: { aliadoId: 99, sedeId: 999, vendedorId: 9999 },
            source,
            state,
            draftState,
            platform: "IPHONE",
          }),
          source === "DRAFT" && state !== "CANCELADA"
            ? ["VER_DETALLE", "ABRIR_SOLICITUD", "DESISTIR"]
            : ["VER_DETALLE", "ABRIR_SOLICITUD"],
          `${source}/${state}/${draftState}`,
        );
      }
    }
  }
});

test("el endpoint aplica sesion, alcance y no permite eliminaciones", async () => {
  const [route, storage] = await Promise.all([
    readProjectFile("app/api/solicitudes/route.ts"),
    readProjectFile("lib/solicitudes-storage.ts"),
  ]);
  assert.match(route, /getSessionUser|getDashboardSession|requireDashboardSession/);
  assert.match(route, /getNominalApprovalAnalystSessionUser/);
  assert.match(route, /APPROVAL_ANALYST[\s\S]*desistSolicitudAsApprovalAnalyst/);
  assert.match(route, /normalizeSolicitudFilters/);
  assert.match(route, /viewer|SolicitudViewer/);
  assert.match(route, /Cache-Control[\s\S]{0,100}no-store|no-store[\s\S]{0,100}Cache-Control/i);
  assert.match(route, /DESISTIR/);
  assert.match(route, /CENTRAL_ADMIN[\s\S]*desistSolicitudAsCentralAdmin/);
  assert.match(route, /identityReleased: result\.identityReleased/);
  assert.match(
    storage,
    /desistSolicitudAsCentralAdmin[\s\S]*"closedReason" = 'DESISTIDA'[\s\S]*"desistedBySellerId" = NULL/
  );
  assert.match(storage, /APPROVAL_ANALYST/);
  assert.doesNotMatch(route, /export\s+async\s+function\s+DELETE/);
  assert.doesNotMatch(storage, /DELETE\s+FROM\s+"CreditoBorrador"/i);
});

test("consultar el muro nunca dispara una consulta a DataCredito", async () => {
  const [route, storage, ui] = await Promise.all([
    readProjectFile("app/api/solicitudes/route.ts"),
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("app/dashboard/solicitudes/solicitudes-wall-client.tsx"),
  ]);
  const wallSources = `${route}\n${storage}\n${ui}`;
  assert.doesNotMatch(wallSources, /queryDataCreditoNaturalPerson/);
  assert.doesNotMatch(
    wallSources,
    /\/api\/creditos\/datacredito\/evaluaciones(?:["'/?]|$)/
  );
  assert.doesNotMatch(wallSources, /providerPayload|secureRecord/);
});

test("el muro usa la fecha operativa y conserva el inicio original de la solicitud", async () => {
  const [storage, ui] = await Promise.all([
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("app/dashboard/solicitudes/solicitudes-wall-client.tsx"),
  ]);
  const listSection = ui.slice(
    ui.indexOf("<thead"),
    ui.indexOf('aria-labelledby="solicitud-detail-title"')
  );

  assert.equal(
    [...listSection.matchAll(/Fecha de operación/g)].length,
    1,
    "debe rotular la fecha de operación en la tabla"
  );
  assert.equal([...listSection.matchAll(/displayDate\(item\.operationAt\)/g)].length, 2);
  assert.match(listSection, /item\.source === "CREDIT" \? "Fecha del crédito" : "Fecha de solicitud"/);
  assert.doesNotMatch(listSection, /item\.updatedAt \|\| item\.fechaActualizacion/);
  assert.match(ui, /Última actualización/);

  assert.match(storage, /operationAtExpression: string/);
  assert.match(
    storage,
    /operationAtExpression: `d\."createdAt"`[\s\S]*operationAtExpression: operationAt/
  );
  assert.match(
    storage,
    /SELECT MIN\(draft\."createdAt"\) AS "createdAt"[\s\S]*draft\."creditoId" = c\."id"/
  );
  assert.match(
    storage,
    /String\(right\.(?:item\.)?operationAt \|\| ""\)\.localeCompare\(\s*String\(left\.(?:item\.)?operationAt \|\| ""\)\s*\)/
  );
  assert.doesNotMatch(
    storage,
    /\.sort\([\s\S]{0,180}String\(right\.updatedAt/
  );
  assert.match(storage, /at: toIso\(row\.finalizedAt\)/);
  assert.match(storage, /createdAt: toIso\(row\.createdAt\)/);
});

test("alinea las acciones de escritorio en dos carriles y conserva el flujo movil", async () => {
  const ui = await readProjectFile(
    "app/dashboard/solicitudes/solicitudes-wall-client.tsx"
  );
  const desktop = sourceBlock(
    ui,
    '<div className="hidden lg:block">',
    '<div className="grid gap-3 lg:hidden">'
  );
  const mobile = sourceBlock(
    ui,
    '<div className="grid gap-3 lg:hidden">',
    'aria-labelledby="solicitud-detail-title"'
  );

  assert.match(
    desktop,
    /grid grid-cols-\[184px_112px\] justify-end gap-2/
  );
  assert.equal(
    (desktop.match(/w-full justify-center whitespace-nowrap/g) || []).length,
    5,
    "cada variante de accion debe ocupar por completo su carril"
  );
  assert.equal(
    (
      desktop.match(
        /col-start-2 w-full justify-center whitespace-nowrap/g
      ) || []
    ).length,
    3,
    "Continuar, Ver e Ingresar deben permanecer en el segundo carril"
  );
  assert.doesNotMatch(desktop, /flex justify-end gap-2/);
  assert.match(mobile, /flex flex-wrap justify-end gap-2/);
});

test("central retoma y finaliza sin reemplazar al asesor propietario", async () => {
  const [draftRoute, creditRoute, storage, factory, assessmentRoute, gate] =
    await Promise.all([
      readProjectFile("app/api/creditos/borradores/route.ts"),
      readProjectFile("app/api/creditos/route.ts"),
      readProjectFile("lib/solicitudes-storage.ts"),
      readProjectFile("app/dashboard/creditos/credit-factory-console.tsx"),
      readProjectFile("app/api/creditos/datacredito/evaluaciones/[id]/route.ts"),
      readProjectFile(
        "app/dashboard/creditos/datacredito-prequalification-gate.tsx"
      ),
    ]);

  assert.match(
    draftRoute,
    /const existingDraft[\s\S]{0,180}draftId[\s\S]{0,180}getActiveSolicitudCreditContext\(draftId\)/
  );
  assert.match(
    draftRoute,
    /canOperateExistingDraft[\s\S]{0,300}canOperateSolicitud\(\{[\s\S]{0,220}central: access\.central[\s\S]{0,220}viewerAllyId: access\.user\.aliadoId[\s\S]{0,120}owner: existingDraft/
  );
  assert.match(
    draftRoute,
    /const owner = existingDraft \|\|[\s\S]*usuarioId: owner\.usuarioId[\s\S]*vendedorId: owner\.vendedorId[\s\S]*sedeId: owner\.sedeId/
  );
  assert.doesNotMatch(storage, /allowCentralAdminAccess/);
  assert.match(factory, /solicitudId: draftId/);
  assert.match(factory, /initialSolicitudId={draftId}/);
  assert.match(
    factory,
    /restoredDraftSnapshotRef = useRef<\{[\s\S]*wizardStep: number;[\s\S]*plazoMeses: string;[\s\S]*fechaPrimerPago: string;[\s\S]*frecuenciaPago: string;[\s\S]*fianzaPorcentaje: string;/
  );
  assert.match(
    factory,
    /if \(restoringDraftAssessment\) \{[\s\S]{0,180}cancelPendingDraftAutosave\(true\);[\s\S]{0,140}applyingDraftRef\.current = true;[\s\S]{0,140}\} else if \(result\.solicitudId\)/
  );
  assert.match(
    factory,
    /restoringDraftAssessment && restoredDraftSnapshot[\s\S]{0,220}parseCreditInstallmentSelection\([\s\S]{0,120}restoredDraftSnapshot\.plazoMeses/
  );
  assert.match(
    factory,
    /normalizePaymentFrequency\(restoredDraftSnapshot\.frecuenciaPago\)[\s\S]{0,500}restoredDraftSnapshot\.fechaPrimerPago/
  );
  const approvalStart = factory.indexOf("setDataCreditoApproval(approvedResult)");
  const approvalEnd = factory.indexOf("if (refreshingFinancialTerms)", approvalStart);
  assert.ok(approvalStart >= 0 && approvalEnd > approvalStart);
  assert.match(
    factory.slice(approvalStart, approvalEnd),
    /setFianzaPorcentaje\(String\(restoredSuretyPercentage\)\)/
  );
  assert.match(
    factory,
    /if \(restoringDraftAssessment && restoredDraftSnapshot\) \{\s*setWizardStep\(restoredDraftSnapshot\.wizardStep\)/
  );
  assert.match(
    factory,
    /preservedTerms\?\.restoringDraft[\s\S]{0,160}cancelPendingDraftAutosave\(true\);[\s\S]{0,120}applyingDraftRef\.current = true;/
  );
  assert.doesNotMatch(
    factory,
    /!restoringDraftAssessment && wizardStep !== 1/
  );
  assert.match(gate, /initialSolicitudId[\s\S]*assessmentParams\.set\("draftId"/);
  assert.match(
    assessmentRoute,
    /getActiveSolicitudCreditContext\(draftId, true\)[\s\S]*canOperateSolicitud\(\{[\s\S]*owner: requestedDraft[\s\S]*userId: requestedDraft\.usuarioId[\s\S]*sedeId: requestedDraft\.sedeId/
  );
  assert.doesNotMatch(assessmentRoute, /queryDataCreditoNaturalPerson/);
  assert.match(draftRoute, /canonicalAssessmentId[\s\S]*serializedPayload/);
  assert.match(
    draftRoute,
    /d\."dataCreditoAssessmentId"[\s\S]*\$\{payload\} AS "payload"/
  );

  assert.match(
    creditRoute,
    /canOperateSolicitud[\s\S]*canOperateSolicitudContext\(\{[\s\S]*central: adminCentral[\s\S]*owner: solicitudContext/
  );
  assert.match(
    creditRoute,
    /reserveSolicitudForIdentity\(\{[\s\S]*solicitudId: solicitudContext\?\.id \|\| null/
  );
  assert.match(
    storage,
    /if \(input\.solicitudId\)[\s\S]*WHERE "id" = \$1[\s\S]*return \{ id: selected\[0\]\.id, reused: true \}/
  );
  assert.match(creditRoute, /SOLICITUD_DOCUMENTO_DIFERENTE/);
  assert.match(creditRoute, /SOLICITUD_DATACREDITO_DIFERENTE/);
  assert.match(
    storage,
    /getActiveSolicitudCreditContext[\s\S]*d\."estado" = 'ABIERTO'[\s\S]*INTERVAL '15 days'/
  );
  assert.ok(
    (creditRoute.match(/creditOwner\.usuarioId/g) || []).length >= 3,
    "DataCrédito, el crédito y el cierre deben conservar el usuario propietario"
  );
  assert.ok(
    (creditRoute.match(/creditOwner\.vendedorId/g) || []).length >= 3,
    "DataCrédito, el crédito y el cierre deben conservar el asesor propietario"
  );
  assert.ok(
    (creditRoute.match(/creditOwner\.sedeId/g) || []).length >= 3,
    "DataCrédito, el crédito y el cierre deben conservar la sede propietaria"
  );
});

test("retomar una solicitud usa el paso canonico y no retrocede por un payload obsoleto", async () => {
  const [factory, draftRoute] = await Promise.all([
    readProjectFile("app/dashboard/creditos/credit-factory-console.tsx"),
    readProjectFile("app/api/creditos/borradores/route.ts"),
  ]);
  const applyDraft = sourceBlock(
    factory,
    "const applyDraftPayload",
    "const createNewSaleFromClient"
  );
  const restoredStep = applyDraft.match(
    /const restoredWizardStep\s*=\s*clampWizardStep\(([\s\S]{0,220}?)\);/
  );
  const serverCanonicalizesPayload =
    /const canonicalStep\s*=\s*Math\.max\([\s\S]{0,180}row\.currentStep[\s\S]{0,180}payloadStep/.test(draftRoute) &&
    (/wizardStep:\s*canonicalStep/.test(draftRoute) ||
      (/const confirmedStep = imeiConfirmationReady \? canonicalStep : Math\.min\(canonicalStep, 2\)/.test(draftRoute) &&
       /wizardStep:\s*confirmedStep/.test(draftRoute)));
  const clientPrefersCanonicalColumn = Boolean(
    restoredStep &&
      restoredStep[1].indexOf("draft.currentStep") >= 0 &&
      restoredStep[1].indexOf("payload.wizardStep") >= 0 &&
      restoredStep[1].indexOf("draft.currentStep") <
        restoredStep[1].indexOf("payload.wizardStep")
  );

  assert.ok(
    serverCanonicalizesPayload || clientPrefersCanonicalColumn,
    "currentStep debe prevalecer sobre payload.wizardStep al reabrir"
  );
  if (!serverCanonicalizesPayload) {
    assert.match(applyDraft, /setWizardStep\(restoredWizardStep\)/);
    assert.doesNotMatch(
      applyDraft,
      /setWizardStep\(\s*clampWizardStep\(\s*Number\(\s*payload\.wizardStep/
    );
  }
});

test("el GET del borrador entrega plataforma y Veriff canonicos aunque el JSON este incompleto", async () => {
  const draftRoute = await readProjectFile(
    "app/api/creditos/borradores/route.ts"
  );
  const serializer = sourceBlock(
    draftRoute,
    "function serializeDraft",
    "async function getAccess"
  );
  const reader = sourceBlock(
    draftRoute,
    "async function readDrafts",
    "export async function GET"
  );

  assert.match(reader, /d\."plataforma"/);
  assert.match(reader, /"VeriffIdentityValidation"/);
  assert.match(
    reader,
    /validation\."draftId"\s*=\s*d\."id"[\s\S]*ORDER BY validation\."id" DESC[\s\S]*LIMIT 1/
  );
  assert.match(
    reader,
    /(?:validation|latest_veriff)\."id"[^\n]*"veriffValidationId"/
  );
  assert.match(
    serializer,
    /serializedPayload[\s\S]*\.\.\.payload[\s\S]*plataformaDispositivo:\s*(?:row\.plataforma|canonicalPlatform)[\s\S]*veriffValidationId:\s*(?:row\.veriffValidationId|canonicalVeriffValidationId)/
  );
});

test("retomar recupera la identidad canónica cifrada solo después de autorizar la evaluación", async () => {
  const [draftRoute, assessmentRoute, dataCreditoStorage] = await Promise.all([
    readProjectFile("app/api/creditos/borradores/route.ts"),
    readProjectFile(
      "app/api/creditos/datacredito/evaluaciones/[id]/route.ts"
    ),
    readProjectFile("lib/datacredito/storage.ts"),
  ]);
  const helper = sourceBlock(
    dataCreditoStorage,
    "export async function getDataCreditoAssessmentResumeIdentity",
    "export async function getDataCreditoAssessmentDocumentState"
  );
  const assessmentAuthorization = sourceBlock(
    assessmentRoute,
    "    const requestedDraft",
    "    const draftDocument"
  );

  assert.match(
    helper,
    /COALESCE\([\s\S]*assessment\."reusedFromAssessmentId"[\s\S]*assessment\."id"[\s\S]*\)/
  );
  assert.match(helper, /DataCreditoAssessmentSecurePayload/);
  assert.match(
    helper,
    /assessment\."retainedUntil" > CURRENT_TIMESTAMP[\s\S]*root\."retainedUntil" > CURRENT_TIMESTAMP/
  );
  assert.match(helper, /decryptDataCreditoSecureRecord/);
  assert.match(
    helper,
    /documentNumber !== expectedDocument[\s\S]*identity\.documentHash !== row\.documentHash[\s\S]*identity\.surnameHash !== row\.surnameHash/
  );
  assert.doesNotMatch(helper, /providerPayload|queryDataCreditoNaturalPerson/);

  assert.match(
    assessmentAuthorization,
    /canOperateSolicitud\(\{[\s\S]*owner: requestedDraft[\s\S]*requestedDraft\.dataCreditoAssessmentId[\s\S]*dataCreditoAssessmentMatchesScope\(row, scope\)[\s\S]*requestedDraft\.dataCreditoAssessmentId\.toLowerCase\(\) !== id\.toLowerCase\(\)/
  );
  assert.ok(
    assessmentRoute.indexOf("requestedDraft.dataCreditoAssessmentId.toLowerCase() !== id.toLowerCase()") <
      assessmentRoute.indexOf("getDataCreditoAssessmentResumeIdentity("),
    "scope y vínculo assessment-borrador deben validarse antes de descifrar"
  );
  assert.doesNotMatch(draftRoute, /getDataCreditoAssessmentResumeIdentity/);
  assert.doesNotMatch(`${draftRoute}\n${assessmentRoute}`, /queryDataCreditoNaturalPerson/);
});

test("la evaluación retomada conserva la identidad válida y usa el expediente cifrado solo como fallback", async () => {
  const assessmentRoute = await readProjectFile(
    "app/api/creditos/datacredito/evaluaciones/[id]/route.ts"
  );
  const identityRestore = sourceBlock(
    assessmentRoute,
    "    const draftDocument",
    "    if (expectedPlatform"
  );
  const successResponse = sourceBlock(
    assessmentRoute,
    "    return NextResponse.json({\n      ok: true,",
    "  } catch (error) {"
  );

  assert.match(
    identityRestore,
    /draftIdentity[\s\S]*draftIdentity\.documentHash === row\.documentHash[\s\S]*draftIdentity\.surnameHash === row\.surnameHash/
  );
  assert.match(
    identityRestore,
    /draftId && requestedDraft && !draftIdentityMatches[\s\S]*getDataCreditoAssessmentResumeIdentity/
  );
  assert.match(
    identityRestore,
    /resumeIdentity\?\.documentNumber \|\| draftDocument[\s\S]*resumeIdentity\?\.firstSurname \|\| draftSurname/
  );
  assert.match(identityRestore, /ASSESSMENT_IDENTITY_MISMATCH/);
  assert.match(
    successResponse,
    /documentNumber: normalizeDataCreditoDocument\(identityDocument\)[\s\S]*firstSurname: normalizeDataCreditoSurname\(identitySurname\)/
  );
  assert.doesNotMatch(assessmentRoute, /queryDataCreditoNaturalPerson/);
});

test("el autosave deriva Veriff del borrador y no confia en el payload del navegador", async () => {
  const storage = await readProjectFile("lib/solicitudes-storage.ts");
  const saveDraft = sourceBlock(
    storage,
    "export async function saveSolicitudDraft",
    "export async function desistSolicitud"
  );

  assert.match(
    saveDraft,
    /FROM "VeriffIdentityValidation" validation[\s\S]*validation\."draftId"\s*=\s*\$1[\s\S]*targetId/
  );
  assert.match(
    saveDraft,
    /veriffValidationId:\s*canonicalVeriffValidationId/
  );
  assert.doesNotMatch(
    saveDraft,
    /canonical\.payload\.veriffValidationId\s*\|\|/
  );
});

test("la hidratacion bloquea invalidaciones y autosave hasta restaurar DataCredito y Veriff", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const hydrationStateMatch = factory.match(
    /const\s*\[\s*([A-Za-z_$][\w$]*(?:resume|hydrat)[\w$]*)\s*,\s*([A-Za-z_$][\w$]*)\s*\]\s*=\s*useState(?:<[^;]+?>)?\(\s*Boolean\(initialDraftId\)\s*\)/i
  );
  const hydrationRefMatch = factory.match(
    /const\s+([A-Za-z_$][\w$]*(?:resume|hydrat)[\w$]*Ref)\s*=\s*useRef(?:<[^;]+?>)?\(\s*Boolean\(initialDraftId\)\s*\);/i
  );
  const hydrationUpdaterMatch = factory.match(
    /const\s+([A-Za-z_$][\w$]*(?:resume|hydrat)[\w$]*)\s*=\s*useCallback\(\(active:\s*boolean\)\s*=>\s*\{([\s\S]{0,400}?)\},\s*\[\]\);/i
  );

  assert.ok(
    hydrationStateMatch || hydrationRefMatch,
    "la fabrica debe conservar una guarda explicita para toda la hidratacion"
  );
  const hydrationGuard = hydrationRefMatch
    ? `${hydrationRefMatch[1]}.current`
    : hydrationStateMatch[1];
  const escapedGuard = escapeRegExp(hydrationGuard);
  const startHydration = hydrationUpdaterMatch
    ? new RegExp(`${escapeRegExp(hydrationUpdaterMatch[1])}\\(true\\)`)
    : hydrationStateMatch
      ? new RegExp(`${escapeRegExp(hydrationStateMatch[2])}\\(true\\)`)
      : new RegExp(`${escapedGuard}\\s*=\\s*true`);
  const finishHydration = hydrationUpdaterMatch
    ? new RegExp(`${escapeRegExp(hydrationUpdaterMatch[1])}\\(false\\)`)
    : hydrationStateMatch
      ? new RegExp(`${escapeRegExp(hydrationStateMatch[2])}\\(false\\)`)
      : new RegExp(`${escapedGuard}\\s*=\\s*false`);
  const identityReset = sourceBlock(
    factory,
    "useEffect(() => {\n    setCedulaValidation",
    "useEffect(() => {\n    if (!dataCreditoApproval)"
  );
  const loadDraft = sourceBlock(
    factory,
    "const loadDraft = async",
    "void loadDraft();"
  );
  const autosaveStart = factory.indexOf(
    "useEffect(() => {",
    factory.indexOf("void loadDraft();")
  );
  const autosaveEnd = factory.indexOf("const handleDataCreditoBypass", autosaveStart);
  const autosave = factory.slice(autosaveStart, autosaveEnd);
  const applyDraft = sourceBlock(
    factory,
    "const applyDraftPayload",
    "const createNewSaleFromClient"
  );
  const approvedHandler = sourceBlock(
    factory,
    "const handleDataCreditoApproved",
    "const openLookupCredit"
  );

  if (hydrationUpdaterMatch && hydrationRefMatch && hydrationStateMatch) {
    assert.match(
      hydrationUpdaterMatch[2],
      new RegExp(`${escapeRegExp(hydrationRefMatch[1])}\\.current\\s*=\\s*active`)
    );
    assert.match(
      hydrationUpdaterMatch[2],
      new RegExp(`${escapeRegExp(hydrationStateMatch[2])}\\(active\\)`)
    );
  }
  assert.match(identityReset, new RegExp(`if\\s*\\(\\s*${escapedGuard}\\s*\\)`));
  assert.match(
    autosave,
    new RegExp(
      `if\\s*\\([\\s\\S]{0,320}${escapedGuard}[\\s\\S]{0,320}\\)\\s*\\{[\\s\\S]{0,240}cancelPendingDraftAutosave\\(\\);[\\s\\S]{0,100}return;`
    ),
    "el autosave debe salir antes de programar o enviar cambios durante la hidratacion"
  );
  assert.match(loadDraft, startHydration);
  assert.match(applyDraft, /restoredDraftSnapshotRef\.current\s*=\s*\{/);
  assert.match(
    approvedHandler,
    new RegExp(
      `restoringDraftAssessment[\\s\\S]*setWizardStep\\(restoredDraftSnapshot\\.wizardStep\\)[\\s\\S]*restoredDraftSnapshot\\.veriffValidationId[\\s\\S]*await\\s+refreshVeriffValidation\\([\\s\\S]*finally\\s*\\{[\\s\\S]*${finishHydration.source}`
    ),
    "DataCredito y Veriff deben restaurarse antes de liberar la hidratacion"
  );
  assert.match(approvedHandler, finishHydration);
  assert.match(approvedHandler, /lockDataCreditoIdentity:\s*true/);
});

test("DataCredito aprobado se reanuda por GET en la misma solicitud sin POST ni redireccion", async () => {
  const [factory, gate] = await Promise.all([
    readProjectFile("app/dashboard/creditos/credit-factory-console.tsx"),
    readProjectFile(
      "app/dashboard/creditos/datacredito-prequalification-gate.tsx"
    ),
  ]);
  const bootstrap = sourceBlock(
    gate,
    "const loadInitialState",
    "const validateForm"
  );
  const normalizer = sourceBlock(
    gate,
    "function normalizeApprovedAssessment",
    "function normalizeDecision"
  );
  const approvedStart = bootstrap.search(/if\s*\(decision === "APROBADO"(?:\s*\|\|\s*decision === "INTERNAL_EXCEPTION")?\)/);
  assert.ok(approvedStart >= 0, "la restauración conserva el camino aprobado y sólo admite la autoridad interna explícita adicional");
  const approvedEnd = bootstrap.indexOf("} catch (error)", approvedStart);
  const approvedBootstrap = bootstrap.slice(approvedStart, approvedEnd);
  const resumeBranch = approvedBootstrap.match(
    /if\s*\(\s*initialSolicitudId\s*\)\s*\{([\s\S]{0,1200}?)\n\s*\}/
  );
  const applyDraft = sourceBlock(
    factory,
    "const applyDraftPayload",
    "const createNewSaleFromClient"
  );
  const loadDraft = sourceBlock(
    factory,
    "const loadDraft = async",
    "void loadDraft();"
  );
  const approvedHandler = sourceBlock(
    factory,
    "const handleDataCreditoApproved",
    "const openLookupCredit"
  );

  assert.doesNotMatch(bootstrap, /method:\s*["']POST["']/);
  assert.ok(
    resumeBranch && /onApprovedRef\.current\(/.test(resumeBranch[1]),
    "un assessment aprobado de una solicitud retomada debe hidratarse automaticamente"
  );
  assert.match(
    approvedBootstrap,
    /normalizeApprovedAssessment\(assessmentPayload,\s*\{[\s\S]*solicitudId:\s*initialSolicitudId/
  );
  assert.match(normalizer, /fallback\.solicitudId/);
  assert.match(normalizer, /return\s*\{[\s\S]*solicitudId,/);
  assert.match(applyDraft, /veriffValidationId:\s*restoredVeriffValidationId/);
  assert.match(
    approvedHandler,
    /restoredDraftSnapshot\.veriffValidationId[\s\S]*await\s+refreshVeriffValidation/
  );
  assert.doesNotMatch(applyDraft, /validateIdentityWithVeriff/);
  assert.doesNotMatch(
    `${loadDraft}\n${applyDraft}`,
    /window\.location\.(?:assign|replace)|window\.history\.replaceState/
  );
});

test("un borrador obsoleto se libera antes de iniciar otra validacion", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const loadDraft = sourceBlock(
    factory,
    "const loadDraft = async",
    "void loadDraft();"
  );
  const cancelledGuard = loadDraft.indexOf("if (cancelled)");
  const notFoundBranch = loadDraft.indexOf("if (result.status === 404)");

  assert.ok(cancelledGuard >= 0);
  assert.ok(notFoundBranch > cancelledGuard);
  assert.match(loadDraft, /if \(result.status === 404 && !recoveringProfile\) return \{ result, assigned: null \}/);
  assert.match(
    loadDraft,
    /if\s*\(result\.status\s*===\s*404\)\s*\{[\s\S]*cancelPendingDraftAutosave\(true\);[\s\S]*setDraftId\(null\);[\s\S]*setDraftStatus\("idle"\);[\s\S]*setDraftErrorMessage\(""\);[\s\S]*replaceDraftInUrl\(null\);[\s\S]*updateDraftResumeHydration\(false\);[\s\S]*return;/
  );
  assert.match(
    loadDraft,
    /const message\s*=\s*error instanceof Error[\s\S]*setDraftErrorMessage\(message\)/
  );
});

test("la interfaz conserva filtros en URL y confirma el desistimiento", async () => {
  const ui = await readProjectFile(
    "app/dashboard/solicitudes/solicitudes-wall-client.tsx"
  );
  assert.match(ui, /useSearchParams/);
  assert.match(ui, /new URLSearchParams|URLSearchParams\(/);
  assert.match(ui, /router\.(?:replace|push)/);
  assert.match(ui, /cedula|cédula/i);
  assert.match(ui, /IMEI/);
  for (const filter of [
    "desde",
    "hasta",
    "aliadoId",
    "sedeId",
    "asesorId",
    "plataforma",
    "estado",
  ]) {
    assert.match(ui, new RegExp(filter));
  }
  assert.match(ui, /DESISTIR/);
  assert.match(ui, /ABRIR_FABRICA/);
  assert.match(ui, /factoryHref/);
  assert.match(ui, /"Continuar"/);
  assert.match(ui, /"Continuar solicitud"/);
  assert.match(ui, /mode=correction/);
  assert.match(ui, /ConfirmDialog/);
  assert.match(ui, /identityReleased/);
  assert.match(ui, /Es necesario gestionarlos antes de iniciar otra venta/);
  assert.match(ui, /style=\{\{ paddingLeft: "2\.5rem" \}\}/);
});

test("el perfil comercial retoma y desiste solo sus borradores por vendedor y aliado", async () => {
  const [policy, storage, draftRoute] = await Promise.all([
    readProjectFile("lib/solicitudes.ts"),
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("app/api/creditos/borradores/route.ts"),
  ]);
  const commonWhere = storage.slice(
    storage.indexOf("function buildCommonWhere"),
    storage.indexOf("async function readDraftRows")
  );
  const actionPolicy = sourceBlock(
    policy,
    "function ownsSolicitud",
    "export function maskDocument"
  );
  const readScope = sourceBlock(
    draftRoute,
    "function addReadScope",
    "export async function GET"
  );
  const saveOwner = sourceBlock(
    draftRoute,
    "    const draftId = parsePositiveId(body.id);",
    "    const rows = await readDrafts"
  );
  const desist = sourceBlock(
    storage,
    "export async function desistSolicitud",
    "export async function desistSolicitudAsCentralAdmin"
  );

  assert.match(commonWhere, /viewer\.kind === "SUPERVISOR"/);
  assert.doesNotMatch(
    commonWhere,
    /viewer\.kind === "SUPERVISOR" \|\| viewer\.kind === "SELLER"/
  );
  assert.match(
    commonWhere,
    /viewer\.kind === "SELLER"[\s\S]*vendedorId/
  );
  assert.match(commonWhere, /s\."aliadoId" =/);
  assert.match(
    actionPolicy,
    /(?:input\.)?viewer\.vendedorId === (?:input\.)?ownership\.vendedorId|(?:input\.)?ownership\.vendedorId === (?:input\.)?viewer\.vendedorId/
  );
  assert.doesNotMatch(
    actionPolicy,
    /ownership\.sedeId === viewer\.sedeId|viewer\.sedeId === ownership\.sedeId/
  );
  assert.doesNotMatch(readScope, /SUPERVISOR[\s\S]*sedeId/);
  assert.match(
    readScope,
    /access\.user\.aliadoId[\s\S]*s\."aliadoId"[\s\S]*access\.seller\?\.id[\s\S]*d\."vendedorId"/
  );
  assert.match(
    draftRoute,
    /addReadScope\(where, values, access\)/,
    "todo GET de borradores debe forzar aliadoId y vendedorId también para supervisor"
  );
  assert.match(
    saveOwner,
    /canOperateSolicitud\(\{[\s\S]*viewerAllyId: access\.user\.aliadoId[\s\S]*owner: existingDraft/
  );
  assert.match(saveOwner, /const owner = existingDraft \|\|/);
  assert.match(saveOwner, /sedeId: owner\.sedeId/);
  assert.match(desist, /sellerId: number \| null;[\s\S]*aliadoId: number;/);
  assert.match(desist, /\$2::integer IS NULL AND draft\."vendedorId" IS NULL AND draft\."usuarioId" = \$4/);
  assert.match(desist, /\$3::integer IS NULL AND draft\."vendedorId" IS NULL AND draft\."usuarioId" = \$2/);
  assert.match(
    desist,
    /INNER JOIN "Sede" sede[\s\S]*draft\."vendedorId" = \$2[\s\S]*sede\."aliadoId" = \$3/
  );
  assert.match(
    desist,
    /draft\."vendedorId" = \$3[\s\S]*SELECT sede\."id" FROM "Sede" sede WHERE sede\."aliadoId" = \$4/
  );
});

test("el muro enlaza la correccion aprobada sin convertir el detalle en fabrica", async () => {
  const [storage, ui] = await Promise.all([
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("app/dashboard/solicitudes/solicitudes-wall-client.tsx"),
  ]);

  assert.match(
    storage,
    /creditHref:[\s\S]{0,180}mode=correction&selected=\$\{row\.entityId\}/
  );
  assert.match(
    ui,
    /actions\.includes\("ABRIR_FABRICA"\)[\s\S]{0,220}<Link[\s\S]{0,220}factoryHref/
  );
  assert.match(
    ui,
    /:\s*item\.actions\.includes\("VER_DETALLE"\)[\s\S]{0,180}openDetail\(item\)/
  );
});

test("la respuesta y la interfaz no exponen puntajes", async () => {
  const [route, ui] = await Promise.all([
    readProjectFile("app/api/solicitudes/route.ts"),
    readProjectFile("app/dashboard/solicitudes/solicitudes-wall-client.tsx"),
  ]);
  assert.doesNotMatch(`${route}\n${ui}`, /\bscore\b|\bpuntaje\b|providerPayload/i);
});

test("reserva globalmente la cedula antes de consultar al proveedor", async () => {
  const [storage, evaluationRoute] = await Promise.all([
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("app/api/creditos/datacredito/evaluaciones/route.ts"),
  ]);

  assert.match(storage, /pg_advisory_xact_lock/);
  assert.match(storage, /solicitud:\$\{lockDigest\(kind, value\)\}/);
  assert.match(storage, /findBlockingSolicitudByDocument/);
  assert.match(storage, /FROM "CreditoBorrador" draft[\s\S]*UNION ALL[\s\S]*FROM "Credito" credit/);
  assert.match(
    storage,
    /findBlockingSolicitudByDocument[\s\S]*candidate\."source" = 'CREDIT'[\s\S]*candidate\."createdAt" DESC/
  );
  assert.match(storage, /ActiveSolicitudConflictError/);
  assert.match(storage, /EXPIRADA_15_DIAS/);
  assert.match(storage, /INTERVAL '15 days'/);

  const reservation = evaluationRoute.indexOf(
    "const solicitudReservation = await reserveSolicitudForIdentity"
  );
  const reuse = evaluationRoute.indexOf(
    "const cached = await reuseDataCreditoAssessment"
  );
  const providerCall = evaluationRoute.indexOf(
    "await queryDataCreditoNaturalPerson({"
  );
  assert.ok(reservation >= 0, "debe reservar la solicitud");
  assert.ok(reuse > reservation, "debe reservar antes de reutilizar DataCredito");
  assert.ok(providerCall > reuse, "debe reutilizar antes de consultar al proveedor");
});

test("la revalidacion DataCredito reutiliza la solicitud retomada sin bloquearse a si misma", async () => {
  const [gate, evaluationRoute] = await Promise.all([
    readProjectFile(
      "app/dashboard/creditos/datacredito-prequalification-gate.tsx"
    ),
    readProjectFile("app/api/creditos/datacredito/evaluaciones/route.ts"),
  ]);

  assert.match(
    gate,
    /body:\s*JSON\.stringify\(\{[\s\S]{0,180}solicitudId:\s*initialSolicitudId/
  );
  assert.match(evaluationRoute, /type EvaluationBody = \{[\s\S]*solicitudId\?: unknown/);
  assert.match(
    evaluationRoute,
    /requestedSolicitudId[\s\S]*getActiveSolicitudCreditContext\(requestedSolicitudId, true\)/
  );
  assert.match(
    evaluationRoute,
    /normalizeDataCreditoDocument\(solicitudContext\.clienteDocumento\)[\s\S]*normalizeDataCreditoSurname\(solicitudContext\.clientePrimerApellido\)[\s\S]*SOLICITUD_IDENTITY_MISMATCH/
  );
  assert.match(
    evaluationRoute,
    /requestedSolicitudId[\s\S]*canOperateSolicitud\(\{[\s\S]*central,[\s\S]*owner: solicitudContext[\s\S]*SOLICITUD_NOT_AUTHORIZED/
  );
  assert.match(
    evaluationRoute,
    /const solicitudOwner = solicitudContext \|\|[\s\S]*userId: solicitudOwner\.usuarioId[\s\S]*sellerId: solicitudOwner\.vendedorId[\s\S]*sedeId: solicitudOwner\.sedeId[\s\S]*aliadoId: solicitudOwner\.aliadoId/
  );
  assert.match(
    evaluationRoute,
    /reserveSolicitudForIdentity\(\{[\s\S]*solicitudId: requestedSolicitudId[\s\S]*usuarioId: solicitudOwner\.usuarioId/
  );
});

test("consolida duplicados antes de filtrar, ajusta la pagina y retira la nueva consulta tras rechazo", async () => {
  const [storage, gate] = await Promise.all([
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile(
      "app/dashboard/creditos/datacredito-prequalification-gate.tsx"
    ),
  ]);
  const list = storage.slice(
    storage.indexOf("export async function listSolicitudes"),
    storage.indexOf("export async function getSolicitudDetail")
  );

  assert.match(
    storage,
    /function scopeOnlyFilters[\s\S]*q:\s*""[\s\S]*desde:\s*""[\s\S]*hasta:\s*""[\s\S]*estado:\s*""[\s\S]*id:\s*""/
  );
  assert.match(list, /const scopeFilters = scopeOnlyFilters\(input\.filters\)/);
  assert.match(list, /readDraftRows\(input\.viewer, scopeFilters\)/);
  assert.match(list, /readCreditRows\(input\.viewer, scopeFilters\)/);
  assert.match(list, /const rawRows = \[\.\.\.drafts, \.\.\.credits\]/);
  assert.match(list, /selectCanonicalSolicitudesByDocument\(rawRows\)/);
  assert.match(
    list,
    /isSolicitudVisibleOnWall\(item\.estado, input\.filters\.estado\)/
  );
  assert.ok(
    list.indexOf(
      "isSolicitudVisibleOnWall(item.estado, input.filters.estado)"
    ) <
      list.indexOf("matchesOperationalFilters")
  );
  assert.ok(
    list.indexOf("selectCanonicalSolicitudesByDocument") <
      list.indexOf("matchesOperationalFilters")
  );
  assert.ok(
    list.indexOf("matchesOperationalFilters") <
      list.indexOf("const total = all.length")
  );
  assert.match(list, /const totalPages = Math\.max\(1, Math\.ceil\(total \/ input\.filters\.pageSize\)\)/);
  assert.match(list, /const page = Math\.min\(input\.filters\.page, totalPages\)/);
  assert.match(list, /const start = \(page - 1\) \* input\.filters\.pageSize/);
  assert.match(list, /page,[\s\S]*filters:\s*\{\s*\.\.\.input\.filters,\s*page\s*\}/);
  assert.doesNotMatch(gate, /Realizar nueva consulta/);
  assert.match(gate, /SOLICITUD_ACTIVA_EXISTENTE/);
  assert.match(gate, /Ver solicitud en el muro|Buscar en mi muro/);
});

test("cierra y vincula el borrador dentro de la transaccion del credito", async () => {
  const [creditRoute, storage] = await Promise.all([
    readProjectFile("app/api/creditos/route.ts"),
    readProjectFile("lib/solicitudes-storage.ts"),
  ]);

  const transaction = creditRoute.indexOf(
    "const createCreditWithAmortization = async"
  );
  const completion = creditRoute.indexOf(
    "const linkedSolicitudId = await completeSolicitudForCredit"
  );
  const consume = creditRoute.indexOf(
    "const consumed = await consumeDataCreditoAssessment"
  );
  assert.ok(transaction >= 0);
  assert.ok(completion > transaction);
  assert.ok(consume > completion);
  assert.match(storage, /"closedReason" = 'FINALIZADA'/);
  assert.match(storage, /"creditoId" = \$7/);
});

test("Railway prepara el esquema e indices del muro y produccion solo lo verifica", async () => {
  const [storage, predeploy, dockerfile, schemaScript, veriffStorage] = await Promise.all([
    readProjectFile("lib/solicitudes-storage.ts"),
    readProjectFile("scripts/railway-predeploy.mjs"),
    readProjectFile("Dockerfile"),
    readProjectFile("scripts/ensure-solicitudes-schema.mjs"),
    readProjectFile("lib/veriff-storage.ts"),
  ]);

  assert.match(
    storage,
    /process\.env\.NODE_ENV === "production"[\s\S]*?information_schema\.columns[\s\S]*?return;[\s\S]*?CREATE TABLE/
  );
  assert.match(predeploy, /ensure-solicitudes-schema\.mjs/);
  assert.match(dockerfile, /ensure-solicitudes-schema\.mjs/);
  assert.match(schemaScript, /BEGIN/);
  assert.match(schemaScript, /pg_advisory_xact_lock/);
  assert.match(
    schemaScript,
    /WHERE "estado" = 'ABIERTO' AND "expiresAt" IS NULL/
  );
  assert.match(schemaScript, /ADD COLUMN IF NOT EXISTS "dataCreditoStatus" TEXT/);
  assert.match(schemaScript, /ADD COLUMN IF NOT EXISTS "dataCreditoErrorCode" TEXT/);
  assert.match(
    schemaScript,
    /"dataCreditoAssessmentId" = COALESCE\([\s\S]*?\("payload"->>'dataCreditoAssessmentId'\)::uuid/
  );
  assert.match(schemaScript, /VeriffIdentityValidation_draft_idx/);
  assert.match(
    veriffStorage,
    /VeriffIdentityValidation_draft_idx[\s\S]*?\("draftId", "id" DESC\)[\s\S]*?INCLUDE \("status", "updatedAt"\)/
  );
  assert.match(schemaScript, /COMMIT/);
});
