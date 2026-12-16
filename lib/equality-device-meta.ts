export type DeliveryTone = "amber" | "emerald" | "red" | "sky" | "slate";

export type EqualityDeviceSnapshot = {
  createdTimeStamp: string | null;
  deviceManufacturer: string | null;
  deviceMarketName: string | null;
  deviceModel: string | null;
  deviceUid: string | null;
  lastChanged: string | null;
  lastCheckIn: string | null;
  serviceDetails: string | null;
  stateInfo: string | null;
  tenantName: string | null;
  transitionQueue: string[];
  transitionState: string | null;
};

export type EqualityDeliveryStatus = {
  detail: string;
  label: string;
  ready: boolean;
  tone: DeliveryTone;
};

export function getPayloadSummary(payload: unknown) {
  if (typeof payload !== "object" || payload === null) {
    return {
      resultCode: null,
      resultMessage: null,
      remoteStatusCode: null,
    };
  }

  const record = payload as Record<string, unknown>;
  const dataResponse =
    typeof record.dataResponse === "object" && record.dataResponse !== null
      ? (record.dataResponse as Record<string, unknown>)
      : null;
  const trustonicResult = getTrustonicResultFromList(record);

  return {
    resultCode:
      typeof dataResponse?.resultCode === "string"
        ? dataResponse.resultCode
        : typeof record.resultCode === "string"
          ? record.resultCode
          : typeof trustonicResult?.resultCode === "string"
            ? trustonicResult.resultCode
            : null,
    resultMessage:
      typeof dataResponse?.resultMessage === "string"
        ? dataResponse.resultMessage
        : typeof record.message === "string"
          ? record.message
          : typeof record.resultMessage === "string"
            ? record.resultMessage
            : typeof trustonicResult?.resultMessage === "string"
              ? trustonicResult.resultMessage
              : null,
    remoteStatusCode:
      typeof record.statusCode === "number" ? record.statusCode : null,
  };
}

function getTrustonicResultFromList(record: Record<string, unknown>) {
  const listKeys = [
    "deviceList",
    "lockResponseList",
    "unlockResponseList",
    "releaseResponseList",
    "messageResponseList",
    "lockMessageResponseList",
    "pinUnlockResponseList",
  ];

  for (const key of listKeys) {
    const list = record[key];
    const first =
      Array.isArray(list) && list.length > 0 && typeof list[0] === "object"
        ? (list[0] as Record<string, unknown>)
        : null;

    if (!first) {
      continue;
    }

    if (Array.isArray(first.serviceList) && first.serviceList.length > 0) {
      const service = first.serviceList.find(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      );

      if (service) {
        return service;
      }
    }

    return first;
  }

  return null;
}

function getQueryDevices(payload: unknown): Record<string, unknown>[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }

  const record = payload as Record<string, unknown>;
  const dataResponse =
    typeof record.dataResponse === "object" && record.dataResponse !== null
      ? (record.dataResponse as Record<string, unknown>)
      : null;
  const rootDeviceResponseList = Array.isArray(record.deviceResponseList)
    ? record.deviceResponseList
    : [];
  const rootDeviceList = Array.isArray(record.deviceList) ? record.deviceList : [];
  const dataResponseDeviceResponseList = Array.isArray(dataResponse?.deviceResponseList)
    ? dataResponse.deviceResponseList
    : [];
  const dataResponseDeviceList = Array.isArray(dataResponse?.deviceList)
    ? dataResponse.deviceList
    : [];
  const deviceResponseList =
    dataResponseDeviceResponseList.length > 0
      ? dataResponseDeviceResponseList
      : dataResponseDeviceList.length > 0
        ? dataResponseDeviceList
        : rootDeviceResponseList.length > 0
          ? rootDeviceResponseList
          : rootDeviceList;
  return deviceResponseList;
}

// A successful HTTP response may contain a per-device failure.
export function getDeviceQueryIssue(payload: unknown, deviceUid: string) {
  const devices = getQueryDevices(payload);
  const device = devices[0];
  if (devices.length !== 1 || !device || typeof device !== "object") {
    return "DEVICE_RESPONSE_INVALID";
  }
  if (typeof device.deviceUid !== "string" || device.deviceUid.replace(/\s+/g, "") !== deviceUid) {
    return "DEVICE_UID_MISMATCH";
  }
  const resultCodes = [getPayloadSummary(payload).resultCode, device.resultCode];
  if (resultCodes.includes("DEVICE_UID_NOT_FOUND")) return "DEVICE_UID_NOT_FOUND";
  if (resultCodes.some(code => code && /ERROR|FAIL|INVALID|DENIED|NOT_FOUND/i.test(String(code)))) {
    return "DEVICE_QUERY_FAILED";
  }
  return null;
}

export function extractEqualityDeviceSnapshot(
  payload: unknown
): EqualityDeviceSnapshot | null {
  const firstItem = getQueryDevices(payload)[0];
  if (!firstItem || typeof firstItem !== "object") {
    return null;
  }

  const serviceList = Array.isArray(firstItem.serviceList)
    ? firstItem.serviceList.filter(
        (item): item is Record<string, unknown> =>
          typeof item === "object" && item !== null
      )
    : [];
  const firstService = serviceList[0] || null;
  const serviceName =
    typeof firstService?.serviceName === "string"
      ? firstService.serviceName
      : typeof firstService?.name === "string"
        ? firstService.name
        : "";
  const serviceStatus =
    typeof firstService?.serviceStatus === "string"
      ? firstService.serviceStatus
      : typeof firstService?.status === "string"
        ? firstService.status
        : "";
  const servicePaymentMethod =
    typeof firstService?.paymentMethod === "string" ? firstService.paymentMethod : "";

  return {
    createdTimeStamp:
      typeof firstItem.createdTimeStamp === "string"
        ? firstItem.createdTimeStamp
        : null,
    deviceManufacturer:
      typeof firstItem.deviceManufacturer === "string"
        ? firstItem.deviceManufacturer
        : null,
    deviceMarketName:
      typeof firstItem.deviceMarketName === "string"
        ? firstItem.deviceMarketName
        : null,
    deviceModel:
      typeof firstItem.deviceModel === "string" ? firstItem.deviceModel : null,
    deviceUid:
      typeof firstItem.deviceUid === "string" ? firstItem.deviceUid : null,
    lastChanged:
      typeof firstItem.lastChanged === "string" ? firstItem.lastChanged : null,
    lastCheckIn:
      typeof firstItem.lastCheckIn === "string" ? firstItem.lastCheckIn : null,
    serviceDetails:
      typeof firstItem.serviceDetails === "string"
        ? firstItem.serviceDetails
        : [serviceName, serviceStatus, servicePaymentMethod]
            .filter(Boolean)
            .join(" ")
            .trim() || null,
    stateInfo:
      typeof firstItem.stateInfo === "string" ? firstItem.stateInfo : null,
    tenantName:
      typeof firstItem.tenantName === "string" ? firstItem.tenantName : null,
    transitionQueue: Array.isArray(firstItem.transitionQueue)
      ? firstItem.transitionQueue.filter((item): item is string => typeof item === "string")
      : [],
    transitionState:
      typeof firstItem.transitionState === "string"
        ? firstItem.transitionState
        : null,
  };
}

export function normalizeRemoteState(value: string | null | undefined) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export function hasPendingRemoteTransition(snapshot: EqualityDeviceSnapshot | null) {
  return Boolean(
    snapshot &&
      (String(snapshot.transitionState || "").trim() ||
        snapshot.transitionQueue.length > 0)
  );
}

export function isConfirmedUnlockedSnapshot(
  snapshot: EqualityDeviceSnapshot | null
) {
  if (!snapshot) {
    return false;
  }

  if (hasPendingRemoteTransition(snapshot)) {
    return false;
  }

  return /^(?:device )?(?:unlocked|active|ready for use)$/.test(
    normalizeRemoteState(snapshot.stateInfo)
  );
}

export function isConfirmedLockedSnapshot(snapshot: EqualityDeviceSnapshot | null) {
  return !!snapshot && !hasPendingRemoteTransition(snapshot) &&
    /^(?:device )?locked$/.test(normalizeRemoteState(snapshot.stateInfo));
}

export function deriveEqualityDeliveryStatus(
  snapshot: EqualityDeviceSnapshot | null
): EqualityDeliveryStatus | null {
  if (!snapshot) {
    return null;
  }

  const state = String(snapshot.stateInfo || "").trim().toLowerCase();
  const service = String(snapshot.serviceDetails || "").trim().toUpperCase();
  const hasPostpaidService = service.includes("POSTPAID");
  const hasCheckIn = Boolean(String(snapshot.lastCheckIn || "").trim());
  const hasPendingTransitions =
    Boolean(String(snapshot.transitionState || "").trim()) ||
    snapshot.transitionQueue.length > 0;

  if (hasPendingTransitions) {
    return {
      label: "Configurando",
      detail:
        "Zero Touch aun reporta transiciones activas o pendientes. Espera a que termine la configuracion antes de marcar el equipo como entregable.",
      ready: false,
      tone: "amber",
    };
  }

  if (state.includes("ready for use") && hasPostpaidService && hasCheckIn) {
    return {
      label: "100% entregable",
      detail:
        "El equipo ya aparece listo para uso, con servicio activo en Equality, sin transiciones pendientes y estable para entrega.",
      ready: true,
      tone: "emerald",
    };
  }

  if (state.includes("active") && hasPostpaidService) {
    return {
      label: "100% entregable",
      detail:
        "Entrega autorizada en tiempo real: el equipo reporta Active y servicio POSTPAID en Equality.",
      ready: true,
      tone: "emerald",
    };
  }

  if (state.includes("active") && hasPostpaidService && hasCheckIn) {
    return {
      label: "100% entregable",
      detail:
        "El equipo ya reporta servicio activo, check-in reciente, sin transiciones pendientes y operacion remota funcional. Para la operacion comercial se puede entregar.",
      ready: true,
      tone: "emerald",
    };
  }

  if (state.includes("ready for use")) {
    return {
      label: "Listo en plataforma",
      detail:
        "Equality ya lo muestra listo para uso, pero aun falta confirmar servicio activo estable y que no existan cambios recientes antes de entregarlo.",
      ready: false,
      tone: "sky",
    };
  }

  if (state.includes("active")) {
    return {
      label: "Activo",
      detail:
        "El servicio ya esta activo. Verifica si el equipo ya paso a Ready For Use para marcarlo como entregable al 100%.",
      ready: false,
      tone: "sky",
    };
  }

  if (state.includes("enrolled")) {
    return {
      label: "Inscrito pendiente",
      detail:
        "El equipo ya esta inscrito en Equality, pero aun no aparece como listo para entrega.",
      ready: false,
      tone: "amber",
    };
  }

  if (state.includes("locked")) {
    return {
      label: "Bloqueado",
      detail:
        "El equipo esta bajo control del hub y no debe marcarse como entregable mientras siga bloqueado.",
      ready: false,
      tone: "red",
    };
  }

  if (state.includes("released")) {
    return {
      label: "Liberado",
      detail:
        "El equipo ya fue liberado del control del hub. No corresponde al estado de entrega financiada activa.",
      ready: false,
      tone: "slate",
    };
  }

  if (state.includes("idle")) {
    return {
      label: "Pendiente de activacion",
      detail:
        "El equipo existe en Equality, pero aun no termina el proceso para quedar listo de entrega.",
      ready: false,
      tone: "amber",
    };
  }

  if (service) {
    return {
      label: "Servicio activo",
      detail:
        "Equality ya muestra un servicio asociado al equipo, pero el estado remoto aun no confirma que este listo para entrega.",
      ready: false,
      tone: "sky",
    };
  }

  if (snapshot.deviceUid && !state && !hasCheckIn) {
    return {
      label: "Inscrito sin check-in",
      detail:
        "El equipo ya fue recibido por Zero Touch, pero aun no reporta estado remoto ni primer check-in. Debe encenderse con internet y esperar a que Trustonic actualice el estado.",
      ready: false,
      tone: "amber",
    };
  }

  if (snapshot.deviceUid && !state) {
    return {
      label: "Sin estado remoto",
      detail:
        "Zero Touch encontro el equipo, pero todavia no devolvio stateInfo. Reintenta la consulta despues de que el equipo tenga conexion y complete la sincronizacion.",
      ready: false,
      tone: "amber",
    };
  }

  return {
    label: snapshot.stateInfo || "Sin clasificar",
    detail:
      "La API devolvio informacion del equipo, pero el estado remoto no coincide con una regla de entregabilidad definida.",
    ready: false,
    tone: "slate",
  };
}

export function getEqualityDeviceMeta(payload: unknown) {
  const deviceSnapshot = extractEqualityDeviceSnapshot(payload);
  const deliveryStatus = deriveEqualityDeliveryStatus(deviceSnapshot);

  return {
    deliveryStatus,
    deviceSnapshot,
    deviceState: deviceSnapshot?.stateInfo || null,
    serviceDetails: deviceSnapshot?.serviceDetails || null,
  };
}
