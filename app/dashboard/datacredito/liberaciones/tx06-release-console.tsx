"use client";

import Link from "next/link";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AlertTriangle,
  ChevronDown,
  CircleCheckBig,
  FileSearch,
  LockKeyholeOpen,
  Search,
  ShieldCheck,
  ShieldX,
} from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import {
  Badge,
  Button,
  Card,
  Input,
  LoadingState,
  PageHeader,
  StatusPill,
} from "@/app/_components/finser-ui";
import type { EarlyRequeryCandidate } from "@/lib/datacredito/admin-early-requery-storage";
import styles from "./tx06-release-console.module.css";

type ReleaseActor = {
  userName: string | null;
  sellerName: string | null;
  sedeName: string | null;
  aliadoName: string | null;
};

type ReleaseLookupResult = {
  assessmentId: string;
  documentLabel: string;
  eligible: boolean;
  eligibilityMessage: string;
  alreadyAuthorized: boolean;
  status: string;
  errorCode: string | null;
  providerStatus: string | null;
  transactionCode: string | null;
  platform: string;
  createdAt: string | null;
  expiresAt: string | null;
  actor: ReleaseActor;
  draftId: number | null;
  authorizedAt: string | null;
  requiresNewSolicitud: boolean;
  retryKind?: "TX06_SURNAME" | "AMBIGUOUS_PROVIDER" | null;
  earlyRequery?: EarlyRequeryCandidate | null;
  earlyRequeryError?: string;
  adminRejection?: {
    canReject: boolean;
    eligible: boolean;
    eligibilityMessage: string;
    solicitudId: number | null;
    decision: AdministrativeRejection | null;
  };
};

type AdministrativeRejection = {
  id: string;
  assessmentId: string;
  solicitudId: number;
  actorUserId: number;
  reason: string;
  rejectedAt: string;
  expiresAt: string;
  source: "FINSER_ADMIN";
  status: "RECHAZADA";
};

type PendingRejection = {
  assessmentId: string;
  documentLabel: string;
  documentNumber: string;
  solicitudId: number;
  reason: string;
  mutationId: string;
};

type PendingRequery = {
  assessmentId: string;
  documentLabel: string;
  documentNumber: string;
  reason: string;
  mutationId: string;
  requiresNewSolicitud: boolean;
  draftId: number | null;
  expiresAt: string;
};

type ReleaseMutationResult = Partial<ReleaseLookupResult> & {
  actor?: ReleaseActor;
};

type ApiPayload<T> = {
  ok?: boolean;
  result?: T;
  error?: string;
  code?: string;
  correlationId?: string;
};

type PendingAuthorization = {
  assessmentId: string;
  documentLabel: string;
  documentNumber: string;
  firstSurname: string;
  mutationId: string;
  requiresNewSolicitud: boolean;
  retryKind: "TX06_SURNAME" | "AMBIGUOUS_PROVIDER";
  riskAcknowledged: boolean;
};

type SuccessNotice = {
  alreadyAuthorized: boolean;
  documentLabel: string;
  requiresNewSolicitud: boolean;
};

const REQUEST_TIMEOUT_MS = 15_000;
const LOOKUP_ENDPOINT = "/api/creditos/datacredito/admin/liberaciones/buscar";

function onlyDigits(value: string) {
  return value.replace(/\D/g, "").slice(0, 13);
}

function normalizeSurname(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

function displayText(value: string | null | undefined) {
  return String(value || "").trim() || "No informado";
}

function dateTime(value: string | null | undefined) {
  if (!value) return "No informado";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No informado";
  return new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "America/Bogota",
  }).format(date);
}

function humanStatus(value: string | null | undefined) {
  const normalized = String(value || "").trim().toUpperCase();
  const labels: Record<string, string> = {
    APROBADO: "Aprobado",
    RECHAZADO: "Rechazado",
    NO_EVALUADO: "No evaluado",
    PENDING: "En proceso",
  };
  return labels[normalized] || displayText(value);
}

function statusTone(value: string) {
  if (value === "APROBADO") return "positive" as const;
  if (value === "RECHAZADO") return "danger" as const;
  if (value === "NO_EVALUADO" || value === "PENDING") {
    return "warning" as const;
  }
  return "neutral" as const;
}

function transactionLabel(value: string | null | undefined) {
  const normalized = String(value || "").trim().toUpperCase();
  if (!normalized) return "No informado";
  return normalized.startsWith("TX") ? normalized : `TX${normalized}`;
}

function platformLabel(value: string | null | undefined) {
  return String(value || "").trim().toUpperCase() === "IPHONE"
    ? "iPhone"
    : displayText(value);
}

function apiErrorMessage<T>(payload: ApiPayload<T>, fallback: string) {
  const message = String(payload.error || "").trim() || fallback;
  const tracking = String(payload.correlationId || "").trim();
  return tracking ? `${message} Código de seguimiento: ${tracking}.` : message;
}

async function postForResult<T>(
  endpoint: string,
  body: Record<string, unknown>,
  messages: { fallback: string; network: string; timeout: string }
) {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(
    () => controller.abort(),
    REQUEST_TIMEOUT_MS
  );

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(messages.timeout);
    }
    throw new Error(messages.network);
  } finally {
    window.clearTimeout(timeoutId);
  }

  const payload = (await response.json().catch(() => ({}))) as ApiPayload<T>;
  if (!response.ok || payload.ok !== true || !payload.result) {
    throw new Error(apiErrorMessage(payload, messages.fallback));
  }
  return payload.result;
}

function DetailValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.detailValue}>
      <dt>{label}</dt>
      <dd>
        {children}
      </dd>
    </div>
  );
}

export default function Tx06ReleaseConsole({
  mode = "admin",
  initialDocument = "",
}: {
  mode?: "admin" | "analyst";
  initialDocument?: string;
} = {}) {
  const analystMode = mode === "analyst";
  const [documentNumber, setDocumentNumber] = useState(initialDocument);
  const [searchedDocument, setSearchedDocument] = useState("");
  const [firstSurname, setFirstSurname] = useState("");
  const [surnameError, setSurnameError] = useState("");
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [riskError, setRiskError] = useState("");
  const [lookupResult, setLookupResult] =
    useState<ReleaseLookupResult | null>(null);
  const [searching, setSearching] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [mutationError, setMutationError] = useState("");
  const [successNotice, setSuccessNotice] = useState<SuccessNotice | null>(null);
  const [pendingAuthorization, setPendingAuthorization] =
    useState<PendingAuthorization | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [rejectionReviewed, setRejectionReviewed] = useState(false);
  const [rejectionError, setRejectionError] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [pendingRejection, setPendingRejection] = useState<PendingRejection | null>(null);
  const lastRejectionMutationRef = useRef<{ signature: string; mutationId: string } | null>(null);
  const [requeryReason, setRequeryReason] = useState("");
  const [requeryRisk, setRequeryRisk] = useState(false);
  const [requeryIdentityVerified, setRequeryIdentityVerified] = useState(false);
  const [requeryError, setRequeryError] = useState("");
  const [authorizingRequery, setAuthorizingRequery] = useState(false);
  const [pendingRequery, setPendingRequery] = useState<PendingRequery | null>(null);
  const lastRequeryMutationRef = useRef<{ signature: string; mutationId: string } | null>(null);
  const submittingRef = useRef(false);
  const lastMutationRef = useRef<{
    signature: string;
    mutationId: string;
  } | null>(null);
  const lookupSequenceRef = useRef(0);
  const lookupErrorRef = useRef<HTMLDivElement>(null);
  const mutationErrorRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLDivElement>(null);
  const rejectionDecisionRef = useRef<HTMLElement>(null);
  const requeryAuthorizationRef = useRef<HTMLDivElement>(null);
  const mutationBusy = authorizing || rejecting || authorizingRequery;
  const confirmationOpen = Boolean(pendingAuthorization || pendingRejection || pendingRequery);

  useEffect(() => {
    if (successNotice) {
      successRef.current?.focus();
      return;
    }
    if (mutationError) {
      mutationErrorRef.current?.focus();
      return;
    }
    if (lookupError) lookupErrorRef.current?.focus();
  }, [lookupError, mutationError, successNotice]);

  useEffect(() => {
    if (lookupResult?.adminRejection?.decision) rejectionDecisionRef.current?.focus();
  }, [lookupResult?.adminRejection?.decision]);

  useEffect(() => {
    if (lookupResult?.earlyRequery?.authorization) requeryAuthorizationRef.current?.focus();
  }, [lookupResult?.earlyRequery?.authorization]);

  function resetResultForDocument(nextDocument: string) {
    if (mutationBusy || confirmationOpen || submittingRef.current) return;
    setDocumentNumber(nextDocument);
    if (nextDocument === searchedDocument) return;
    lookupSequenceRef.current += 1;
    setLookupResult(null);
    setFirstSurname("");
    setSurnameError("");
    setRiskAcknowledged(false);
    setRiskError("");
    setLookupError("");
    setMutationError("");
    setSuccessNotice(null);
    setPendingAuthorization(null);
    lastMutationRef.current = null;
    resetRejection();
    resetRequery();
  }

  function resetRejection() {
    setRejectionReason("");
    setRejectionReviewed(false);
    setRejectionError("");
    setPendingRejection(null);
    lastRejectionMutationRef.current = null;
  }

  function resetRequery() {
    setRequeryReason("");
    setRequeryRisk(false);
    setRequeryIdentityVerified(false);
    setRequeryError("");
    setPendingRequery(null);
    lastRequeryMutationRef.current = null;
  }

  async function searchDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (searching || mutationBusy || confirmationOpen || submittingRef.current) return;

    const normalizedDocument = onlyDigits(documentNumber);
    if (!/^\d{3,13}$/.test(normalizedDocument)) {
      setLookupError("Ingresa una cédula válida de 3 a 13 dígitos.");
      setLookupResult(null);
      return;
    }

    const sequence = ++lookupSequenceRef.current;
    setDocumentNumber(normalizedDocument);
    setSearchedDocument(normalizedDocument);
    setLookupResult(null);
    setFirstSurname("");
    setSurnameError("");
    setRiskAcknowledged(false);
    setRiskError("");
    setLookupError("");
    setMutationError("");
    setSuccessNotice(null);
    setPendingAuthorization(null);
    lastMutationRef.current = null;
    resetRejection();
    resetRequery();
    setSearching(true);

    try {
      const result = await postForResult<ReleaseLookupResult>(
        LOOKUP_ENDPOINT,
        { documentNumber: normalizedDocument },
        {
          fallback: "No se pudo buscar la consulta DataCrédito.",
          network: "No fue posible conectar con el servicio de búsqueda.",
          timeout:
            "La búsqueda tardó más de 15 segundos. Intenta nuevamente.",
        }
      );
      if (sequence !== lookupSequenceRef.current) return;
      setLookupResult(result);
    } catch (error) {
      if (sequence !== lookupSequenceRef.current) return;
      setLookupError(
        error instanceof Error
          ? error.message
          : "No se pudo buscar la consulta DataCrédito."
      );
    } finally {
      if (sequence === lookupSequenceRef.current) setSearching(false);
    }
  }

  function prepareAuthorization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lookupResult?.eligible || lookupResult.alreadyAuthorized || mutationBusy || confirmationOpen ||
      lookupResult.earlyRequery?.authorization?.status === "AVAILABLE" ||
      (analystMode && lookupResult.retryKind === "AMBIGUOUS_PROVIDER")) {
      return;
    }

    const retryKind = lookupResult.retryKind === "AMBIGUOUS_PROVIDER" ? "AMBIGUOUS_PROVIDER" : "TX06_SURNAME";
    const normalizedFirstSurname = normalizeSurname(firstSurname);
    if (retryKind === "TX06_SURNAME" && !normalizedFirstSurname) {
      setSurnameError(
        "Ingresa el primer apellido correcto antes de liberar la consulta."
      );
      return;
    }
    if (retryKind === "AMBIGUOUS_PROVIDER" && !riskAcknowledged) {
      setRiskError("Acepta el posible nuevo cobro para revisar esta liberación.");
      return;
    }

    const signature = [
      lookupResult.assessmentId,
      searchedDocument,
      retryKind,
      retryKind === "TX06_SURNAME" ? normalizedFirstSurname.toLocaleUpperCase("es-CO") : "RISK_ACKNOWLEDGED",
    ].join(":");
    if (lastMutationRef.current?.signature !== signature) {
      lastMutationRef.current = {
        signature,
        mutationId: crypto.randomUUID(),
      };
    }

    setFirstSurname(normalizedFirstSurname);
    setSurnameError("");
    setRiskError("");
    setMutationError("");
    setPendingAuthorization({
      assessmentId: lookupResult.assessmentId,
      documentLabel: lookupResult.documentLabel,
      documentNumber: searchedDocument,
      firstSurname: normalizedFirstSurname,
      mutationId: lastMutationRef.current.mutationId,
      requiresNewSolicitud: lookupResult.requiresNewSolicitud,
      retryKind,
      riskAcknowledged: retryKind === "AMBIGUOUS_PROVIDER" && riskAcknowledged,
    });
  }

  async function authorizeRetry() {
    const pending = pendingAuthorization;
    if (!pending || submittingRef.current) return;

    submittingRef.current = true;
    setAuthorizing(true);
    setMutationError("");

    try {
      const result = await postForResult<ReleaseMutationResult>(
        `/api/creditos/datacredito/admin/evaluaciones/${encodeURIComponent(
          pending.assessmentId
        )}/autorizar-reintento`,
        {
          documentNumber: pending.documentNumber,
          ...(pending.retryKind === "AMBIGUOUS_PROVIDER"
            ? { riskAcknowledged: pending.riskAcknowledged }
            : { firstSurname: pending.firstSurname }),
          mutationId: pending.mutationId,
        },
        {
          fallback: "No se pudo autorizar el nuevo intento.",
          network: "No fue posible conectar con el servicio de liberación.",
          timeout:
            "No se recibió confirmación de la liberación en 15 segundos. Reintenta: se conservará el mismo identificador para evitar duplicados.",
        }
      );

      const wasAlreadyAuthorized = result.alreadyAuthorized === true;
      setLookupResult((current) => {
        if (!current || current.assessmentId !== pending.assessmentId) {
          return current;
        }
        return {
          ...current,
          ...result,
          actor: result.actor || current.actor,
          eligible: false,
          alreadyAuthorized: true,
          ...(current.earlyRequery && { earlyRequery: {
            ...current.earlyRequery,
            eligible: false,
            eligibilityMessage: "Ya se autorizó una liberación técnica. Actualiza la búsqueda para revisar la consulta vigente.",
          } }),
          eligibilityMessage:
            result.eligibilityMessage ||
            "Esta consulta ya fue liberada para un nuevo intento.",
        } as ReleaseLookupResult;
      });
      setSuccessNotice({
        alreadyAuthorized: wasAlreadyAuthorized,
        documentLabel: result.documentLabel || pending.documentLabel,
        requiresNewSolicitud:
          result.requiresNewSolicitud ?? pending.requiresNewSolicitud,
      });
      setFirstSurname("");
      setSurnameError("");
      setRiskAcknowledged(false);
      setRiskError("");
      setPendingAuthorization(null);
    } catch (error) {
      setPendingAuthorization(null);
      setMutationError(
        error instanceof Error
          ? error.message
          : "No se pudo autorizar el nuevo intento."
      );
    } finally {
      submittingRef.current = false;
      setAuthorizing(false);
    }
  }

  function cancelConfirmation() {
    if (authorizing || submittingRef.current) return;
    setPendingAuthorization(null);
    window.setTimeout(() => {
      document.getElementById(pendingAuthorization?.retryKind === "AMBIGUOUS_PROVIDER"
        ? "dc-retry-risk" : "tx06-first-surname")?.focus();
    }, 0);
  }

  function prepareRejection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const review = lookupResult?.adminRejection;
    if (!lookupResult || !review?.canReject || !review.eligible || review.decision ||
      !review.solicitudId || mutationBusy || confirmationOpen || submittingRef.current ||
      lookupResult.earlyRequery?.authorization?.status === "AVAILABLE" ||
      documentNumber !== searchedDocument) return;

    const reason = rejectionReason.trim().replace(/\s+/g, " ");
    if (reason.length < 10 || reason.length > 500) {
      setRejectionError("Escribe un motivo de entre 10 y 500 caracteres.");
      return;
    }
    if (!rejectionReviewed) {
      setRejectionError("Confirma que revisaste la respuesta guardada y los datos del titular.");
      return;
    }
    const signature = JSON.stringify([lookupResult.assessmentId, searchedDocument, review.solicitudId, reason]);
    if (lastRejectionMutationRef.current?.signature !== signature) {
      lastRejectionMutationRef.current = { signature, mutationId: crypto.randomUUID() };
    }
    setRejectionReason(reason);
    setRejectionError("");
    setMutationError("");
    setPendingRejection({
      assessmentId: lookupResult.assessmentId,
      documentLabel: lookupResult.documentLabel,
      documentNumber: searchedDocument,
      solicitudId: review.solicitudId,
      reason,
      mutationId: lastRejectionMutationRef.current.mutationId,
    });
  }

  async function rejectAdministratively() {
    const pending = pendingRejection;
    if (!pending || submittingRef.current) return;
    submittingRef.current = true;
    setRejecting(true);
    setMutationError("");
    try {
      const result = await postForResult<{ rejection: AdministrativeRejection; idempotent: boolean }>(
        `/api/creditos/datacredito/admin/evaluaciones/${encodeURIComponent(pending.assessmentId)}/rechazo-administrativo`,
        {
          documentNumber: pending.documentNumber,
          solicitudId: pending.solicitudId,
          reason: pending.reason,
          reviewed: true,
          confirmed: true,
          mutationId: pending.mutationId,
        },
        {
          fallback: "No se pudo registrar el rechazo administrativo.",
          network: "No fue posible conectar con el servicio. Se conserva el motivo para reintentar.",
          timeout: "No se recibió confirmación en 15 segundos. Reintenta: se conservará el mismo identificador para evitar duplicados.",
        }
      );
      if (result.rejection?.assessmentId !== pending.assessmentId ||
        result.rejection.solicitudId !== pending.solicitudId ||
        result.rejection.source !== "FINSER_ADMIN" || result.rejection.status !== "RECHAZADA") {
        throw new Error("No se recibió una confirmación válida para esta solicitud. Conservamos el motivo para que puedas comprobar el resultado y reintentar.");
      }
      setLookupResult((current) => {
        if (!current || current.assessmentId !== pending.assessmentId || !current.adminRejection) return current;
        return {
          ...current,
          eligible: false,
          ...(current.earlyRequery && { earlyRequery: {
            ...current.earlyRequery,
            eligible: false,
            eligibilityMessage: "Se registró un rechazo administrativo. Actualiza la búsqueda para revisar la consulta vigente.",
          } }),
          adminRejection: {
            ...current.adminRejection,
            eligible: false,
            decision: result.rejection,
          },
        };
      });
      setPendingRejection(null);
      setRejectionError("");
    } catch (error) {
      setPendingRejection(null);
      setMutationError(error instanceof Error ? error.message : "No se pudo registrar el rechazo administrativo.");
    } finally {
      submittingRef.current = false;
      setRejecting(false);
    }
  }

  function cancelRejection() {
    if (rejecting || submittingRef.current) return;
    setPendingRejection(null);
    window.setTimeout(() => document.getElementById("dc-rejection-reason")?.focus(), 0);
  }

  function prepareRequery(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const requery = lookupResult?.earlyRequery;
    if (analystMode || !requery?.eligible || requery.authorization || mutationBusy || confirmationOpen ||
      submittingRef.current || documentNumber !== searchedDocument) return;

    const reason = requeryReason.trim().replace(/\s+/g, " ");
    if (reason.length < 10 || reason.length > 300) {
      setRequeryError("Escribe un motivo de entre 10 y 300 caracteres.");
      return;
    }
    if (!requeryIdentityVerified) {
      setRequeryError("Confirma que verificaste la identidad del titular.");
      return;
    }
    if (!requeryRisk) {
      setRequeryError("Acepta el posible nuevo cobro para revisar la autorización.");
      return;
    }

    const signature = JSON.stringify([requery.assessmentId, searchedDocument, reason]);
    if (lastRequeryMutationRef.current?.signature !== signature) {
      lastRequeryMutationRef.current = { signature, mutationId: crypto.randomUUID() };
    }
    setRequeryReason(reason);
    setRequeryError("");
    setMutationError("");
    setPendingRequery({
      assessmentId: requery.assessmentId,
      documentLabel: requery.documentLabel,
      documentNumber: searchedDocument,
      reason,
      mutationId: lastRequeryMutationRef.current.mutationId,
      requiresNewSolicitud: requery.requiresNewSolicitud,
      draftId: requery.draftId,
      expiresAt: requery.expiresAt,
    });
  }

  async function authorizeRequery() {
    const pending = pendingRequery;
    if (!pending || submittingRef.current) return;
    submittingRef.current = true;
    setAuthorizingRequery(true);
    setMutationError("");
    try {
      const result = await postForResult<EarlyRequeryCandidate>(
        `/api/creditos/datacredito/admin/evaluaciones/${encodeURIComponent(pending.assessmentId)}/autorizar-reconsulta`,
        {
          documentNumber: pending.documentNumber,
          reason: pending.reason,
          riskAcknowledged: true,
          identityVerified: true,
          confirmed: true,
          mutationId: pending.mutationId,
        },
        {
          fallback: "No se pudo autorizar la nueva consulta.",
          network: "No fue posible conectar con el servicio. Se conserva el motivo para reintentar.",
          timeout: "No se recibió confirmación en 15 segundos. Reintenta con los mismos datos para evitar duplicados.",
        }
      );
      if (result.assessmentId !== pending.assessmentId || result.documentLabel !== pending.documentLabel ||
        !result.authorization || !["AVAILABLE", "USED", "EXPIRED"].includes(result.authorization.status)) {
        throw new Error("No se recibió una confirmación válida para esta consulta. Conservamos el motivo para que puedas comprobar el resultado y reintentar.");
      }
      setLookupResult(current => current?.earlyRequery?.assessmentId === pending.assessmentId
        ? { ...current, earlyRequery: result, earlyRequeryError: undefined }
        : current);
      resetRequery();
    } catch (error) {
      setPendingRequery(null);
      setMutationError(error instanceof Error ? error.message : "No se pudo autorizar la nueva consulta.");
    } finally {
      submittingRef.current = false;
      setAuthorizingRequery(false);
    }
  }

  function cancelRequery() {
    if (authorizingRequery || submittingRef.current) return;
    setPendingRequery(null);
    window.setTimeout(() => document.getElementById("dc-requery-reason")?.focus(), 0);
  }

  const requery = analystMode ? undefined : lookupResult?.earlyRequery;
  const activeRequery = lookupResult?.earlyRequery?.authorization?.status === "AVAILABLE";
  const canAuthorize = Boolean(
    lookupResult?.eligible && !lookupResult.alreadyAuthorized && !activeRequery &&
    !(analystMode && lookupResult.retryKind === "AMBIGUOUS_PROVIDER")
  );
  const ambiguousRetry = lookupResult?.retryKind === "AMBIGUOUS_PROVIDER";
  const administrativeRejection = lookupResult?.adminRejection?.decision;
  const canReviewRejection = Boolean(lookupResult?.adminRejection?.canReject &&
    lookupResult.adminRejection.eligible && lookupResult.adminRejection.solicitudId && !administrativeRejection && !activeRequery);
  const eligibilityTone = lookupResult?.alreadyAuthorized
    ? ("positive" as const)
    : lookupResult?.eligible && !activeRequery
      ? ("warning" as const)
      : ("neutral" as const);
  const actorName = lookupResult
    ? lookupResult.actor.sellerName || lookupResult.actor.userName
    : null;
  const actorContext = lookupResult
    ? [lookupResult.actor.aliadoName, lookupResult.actor.sedeName]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    <main className={styles.page}>
      <div className={styles.content}>
        <PageHeader
          eyebrow={analystMode ? "Aprobaciones" : "Administración central"}
          title="Liberar consulta DataCrédito"
          description="Revisa una consulta y autoriza un nuevo intento."
          actions={
            analystMode ? undefined : <Link
              href="/dashboard/datacredito"
              className="fp-ui-button is-secondary"
            >
              <FileSearch className="h-4 w-4" aria-hidden="true" />
              Ver historial
            </Link>
          }
        />

        <div className={styles.scopeBar}>
          <span><ShieldCheck size={17} aria-hidden="true" />Operación auditada</span>
          <Badge tone="neutral">{analystMode ? "TX06 sin puntaje"
            : lookupResult?.adminRejection?.canReject
              ? "Liberación técnica · Nueva consulta · Revisión TX07"
              : "Liberación técnica · Nueva consulta"}</Badge>
        </div>

        <Card className={styles.searchCard}>
          <section className={styles.searchIntro} aria-labelledby="tx06-search-title">
            <span className={styles.searchIcon}><FileSearch size={27} aria-hidden="true" /></span>
            <div>
              <h2 id="tx06-search-title">Buscar consulta</h2>
              <p>Ingresa la cédula exacta del titular.</p>
            </div>
          </section>

            <form
              className={styles.searchForm}
              onSubmit={searchDocument}
              noValidate
            >
              <label htmlFor="tx06-document">Cédula exacta</label>
              <div className={styles.searchControls}>
                <Input
                  id="tx06-document"
                  type="search"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={13}
                  value={documentNumber}
                  onChange={(event) =>
                    resetResultForDocument(onlyDigits(event.target.value))
                  }
                  placeholder="Número de cédula"
                  disabled={searching || mutationBusy || confirmationOpen}
                  aria-invalid={Boolean(lookupError)}
                  aria-describedby={
                    lookupError ? "tx06-lookup-error" : "tx06-document-help"
                  }
                />
              <Button type="submit" disabled={searching || mutationBusy || confirmationOpen}>
                <Search className="h-4 w-4" aria-hidden="true" />
                {searching ? "Buscando..." : "Buscar"}
              </Button>
              </div>
              <span id="tx06-document-help" className={styles.searchHelp}>
                Búsqueda exacta. La cédula no se incluye en la URL.
              </span>
            </form>
        </Card>

        <div className={styles.policyNote} role="note">
          <AlertTriangle size={19} aria-hidden="true" />
          <div>
            <p><strong>La próxima consulta requiere consentimiento nuevo y consume cupo normal.</strong></p>
            <details>
              <summary>Condiciones de liberación<ChevronDown size={16} aria-hidden="true" /></summary>
              <p>Permite corregir el apellido en respuestas TX06 sin puntaje. La administración central también puede liberar un error técnico de resultado incierto después de aceptar el posible nuevo cobro.</p>
              {!analystMode ? <p>La administración central puede autorizar una sola nueva consulta individual durante la vigencia de la evaluación cuando se cumplen las condiciones de seguridad. El historial de la consulta anterior se conserva. El vendedor debe verificar la identidad, obtener un consentimiento nuevo y realizar la consulta antes del vencimiento.</p> : null}
              <p>
                La liberación no cambia un rechazo, una aprobación ni un puntaje, y
                no consulta al proveedor en este momento. El vendedor deberá usar el
                primer apellido correcto y obtener un consentimiento nuevo; la
                próxima consulta consumirá el cupo normal.
              </p>
              <p>{analystMode
                ? "Cada liberación queda asociada a tu usuario."
                : "Disponible solo para la administración central."}</p>
            </details>
          </div>
        </div>

        {lookupError ? (
          <div
            ref={lookupErrorRef}
            id="tx06-lookup-error"
            role="alert"
            tabIndex={-1}
            className={styles.errorNotice}
          >
            <strong>Error de búsqueda:</strong> {lookupError}
          </div>
        ) : null}

        {mutationError ? (
          <div
            ref={mutationErrorRef}
            role="alert"
            tabIndex={-1}
            className={styles.errorNotice}
          >
            <strong>No se completó la operación:</strong> {mutationError}
          </div>
        ) : null}

        {successNotice ? (
          <div
            ref={successRef}
            role="status"
            aria-live="polite"
            tabIndex={-1}
            className={styles.successNotice}
          >
            <CircleCheckBig
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--fp-lime-strong)]"
              aria-hidden="true"
            />
            <p>
              <strong>
                {successNotice.alreadyAuthorized
                  ? "La consulta ya estaba liberada."
                  : `${successNotice.documentLabel} quedó habilitada para un nuevo intento.`}
              </strong>{" "}
              {successNotice.requiresNewSolicitud
                ? "Cree una solicitud nueva y obtenga un consentimiento nuevo. Las solicitudes desistidas permanecen cerradas. "
                : "Retome la solicitud original para realizar la consulta nuevamente. "}
              No se hizo una consulta al proveedor ni se consumió cupo en esta operación.
            </p>
          </div>
        ) : null}

        <section className={styles.results} aria-labelledby="tx06-result-title" aria-busy={searching}>
          {searching ? (
            <Card className={styles.loadingCard}>
              <h2 id="tx06-result-title" className={styles.resultTitle}>Resultado de consulta</h2>
              <LoadingState label="Buscando la consulta más reciente..." />
            </Card>
          ) : !lookupResult ? (
            <Card className={styles.emptyCard}>
              <h2 id="tx06-result-title" className={styles.resultTitle}>Resultado de consulta</h2>
              <div className={styles.emptyState}>
                <span className={styles.emptyIcon}><FileSearch size={38} strokeWidth={1.5} aria-hidden="true" /></span>
                <h3>Busca una cédula para comenzar</h3>
                <p>Verás la consulta vigente y si permite autorizar un nuevo intento.</p>
                <span className={styles.emptyNote}><ShieldCheck size={16} aria-hidden="true" />Buscar no realiza una nueva consulta al proveedor.</span>
              </div>
            </Card>
          ) : (
            <Card className={styles.resultCard}>
              <div className={styles.resultHeader}>
                <div>
                  <p className={styles.eyebrow}>Consulta encontrada</p>
                  <h2 id="tx06-result-title">
                    {lookupResult.documentLabel}
                  </h2>
                  <p className={styles.resultDate}>
                    {dateTime(lookupResult.createdAt)}
                  </p>
                </div>
                <div className={styles.resultStatuses}>
                  <StatusPill tone={statusTone(lookupResult.status)}>
                    {humanStatus(lookupResult.status)}
                  </StatusPill>
                  {administrativeRejection ? <StatusPill tone="danger">Rechazo administrativo</StatusPill> : null}
                  <StatusPill tone={eligibilityTone}>
                    {lookupResult.alreadyAuthorized
                      ? "Liberación autorizada"
                      : activeRequery
                        ? "Autorización individual"
                      : lookupResult.eligible
                        ? "Elegible para liberación técnica"
                        : "Liberación técnica no elegible"}
                  </StatusPill>
                </div>
              </div>

              <dl className={styles.detailGrid}>
                <DetailValue label="Respuesta">
                  {transactionLabel(lookupResult.transactionCode)}
                </DetailValue>
                <DetailValue label="Estado del proveedor">
                  {displayText(lookupResult.providerStatus)}
                </DetailValue>
                <DetailValue label="Código interno">
                  {displayText(lookupResult.errorCode)}
                </DetailValue>
                <DetailValue label="Plataforma">
                  {platformLabel(lookupResult.platform)}
                </DetailValue>
                <DetailValue label="Consultó">
                  {displayText(actorName)}
                </DetailValue>
                <DetailValue label="Aliado y sede">
                  {displayText(actorContext)}
                </DetailValue>
                <DetailValue label="Solicitud">
                  {lookupResult.draftId ? `#${lookupResult.draftId}` : "No vinculada"}
                </DetailValue>
                <DetailValue label="Vigencia original">
                  {dateTime(lookupResult.expiresAt)}
                </DetailValue>
                <DetailValue label="Liberada">
                  {dateTime(lookupResult.authorizedAt)}
                </DetailValue>
              </dl>

              {!analystMode && (lookupResult.earlyRequery !== undefined || lookupResult.earlyRequeryError) ? (
                <section className={styles.authorization} aria-labelledby="dc-requery-title">
                  <div className={styles.requeryHeading}>
                    <h3 id="dc-requery-title">Autorizar una nueva consulta</h3>
                    {requery?.authorization ? (
                      <StatusPill tone={requery.authorization.status === "AVAILABLE" ? "positive" : "neutral"}>
                        {requery.authorization.status === "AVAILABLE" ? "Disponible"
                          : requery.authorization.status === "USED" ? "Utilizada" : "Vencida"}
                      </StatusPill>
                    ) : null}
                  </div>
                  {!requery ? (
                    lookupResult.earlyRequeryError ? (
                      <p role="alert" className={styles.fieldError}>{lookupResult.earlyRequeryError}</p>
                    ) : <p className={styles.requeryDescription}>No hay una nueva consulta individual disponible para esta cédula.</p>
                  ) : (
                    <>
                      <p className={styles.requeryDescription}>Una sola consulta adicional para esta cédula durante la vigencia original, hasta el {dateTime(requery.expiresAt)}. La consulta anterior conservará su resultado e historial.</p>
                      {requery.authorization ? (
                        <div ref={requeryAuthorizationRef} role="status" tabIndex={-1} className={styles.eligibility}
                          data-tone={requery.authorization.status === "AVAILABLE" ? "positive" : "neutral"}>
                          {requery.authorization.status === "AVAILABLE" ? <CircleCheckBig size={20} aria-hidden="true" /> : <ShieldCheck size={20} aria-hidden="true" />}
                          <div>
                            <strong>{requery.authorization.status === "AVAILABLE" ? "Nueva consulta habilitada"
                              : requery.authorization.status === "USED" ? "Autorización utilizada" : "Autorización vencida"}</strong>
                            <p>Autorizada el {dateTime(requery.authorization.authorizedAt)}. Vence el {dateTime(requery.authorization.expiresAt)}.</p>
                            {requery.authorization.status === "AVAILABLE" ? (
                              <p>{requery.authorization.targetSolicitudId ? `Retoma la solicitud #${requery.authorization.targetSolicitudId}. `
                                : requery.requiresNewSolicitud ? "Crea una solicitud nueva. " : "Retoma la solicitud original. "}
                                El asesor debe verificar la identidad y obtener un consentimiento nuevo antes de realizar la consulta. La consulta consumirá el cupo normal.</p>
                            ) : requery.authorization.status === "USED" ? (
                              <p>El intento adicional quedó reservado{requery.authorization.targetSolicitudId || requery.draftId ? ` en la solicitud #${requery.authorization.targetSolicitudId || requery.draftId}` : ""}.</p>
                            ) : <p>El plazo de autorización terminó.</p>}
                          </div>
                        </div>
                      ) : (
                        <div className={styles.eligibility} data-tone={requery.eligible ? "warning" : "neutral"}>
                          <LockKeyholeOpen size={20} aria-hidden="true" />
                          <div>
                            <strong>{requery.eligible ? "Puede autorizarse una nueva consulta" : "Nueva consulta individual no disponible"}</strong>
                            <p>{requery.eligibilityMessage}</p>
                            {requery.eligible ? <p>{requery.requiresNewSolicitud ? "El asesor deberá crear una solicitud nueva." : requery.draftId ? `El asesor deberá retomar la solicitud #${requery.draftId}.` : "El asesor deberá retomar la solicitud original."}</p> : null}
                          </div>
                        </div>
                      )}
                      {requery.eligible && !requery.authorization ? (
                        <form className={styles.requeryForm} onSubmit={prepareRequery} noValidate>
                          <label htmlFor="dc-requery-reason">Motivo de la nueva consulta</label>
                          <textarea id="dc-requery-reason" className="fp-ui-input" value={requeryReason}
                            onChange={event => { setRequeryReason(event.target.value); setRequeryError(""); }}
                            minLength={10} maxLength={300} rows={3} disabled={mutationBusy || confirmationOpen}
                            aria-invalid={Boolean(requeryError)}
                            aria-describedby={requeryError ? "dc-requery-help dc-requery-error" : "dc-requery-help"} />
                          <p id="dc-requery-help" className={styles.fieldHelp}>Entre 10 y 300 caracteres. El motivo, tu usuario y la fecha quedarán registrados.</p>
                          <label className={styles.rejectionAcknowledgement}>
                            <input id="dc-requery-identity" type="checkbox" checked={requeryIdentityVerified}
                              onChange={event => { setRequeryIdentityVerified(event.target.checked); setRequeryError(""); }}
                              disabled={mutationBusy || confirmationOpen} />
                            <span>Verifiqué la cédula y el primer apellido del titular. El asesor deberá obtener un consentimiento nuevo antes de consultar.</span>
                          </label>
                          <label className={styles.rejectionAcknowledgement}>
                            <input id="dc-requery-risk" type="checkbox" checked={requeryRisk}
                              onChange={event => { setRequeryRisk(event.target.checked); setRequeryError(""); }}
                              disabled={mutationBusy || confirmationOpen} />
                            <span>Acepto que se autorice un único intento que puede generar un nuevo cobro y consumirá el cupo normal.</span>
                          </label>
                          {requeryError ? <p id="dc-requery-error" role="alert" className={styles.fieldError}>{requeryError}</p> : null}
                          <Button type="submit" disabled={mutationBusy || confirmationOpen}>
                            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                            Revisar nueva consulta
                          </Button>
                        </form>
                      ) : null}
                    </>
                  )}
                </section>
              ) : null}

              <div className={styles.authorization}>
                <div
                  id="tx06-action-help"
                  className={styles.eligibility}
                  data-tone={lookupResult.alreadyAuthorized ? "positive" : lookupResult.eligible ? "warning" : "neutral"}
                >
                  {lookupResult.alreadyAuthorized ? <CircleCheckBig size={20} aria-hidden="true" /> : <LockKeyholeOpen size={20} aria-hidden="true" />}
                  <div><strong>
                    {lookupResult.alreadyAuthorized
                      ? "Nuevo intento ya autorizado"
                      : activeRequery
                        ? "Hay una autorización individual disponible"
                      : lookupResult.eligible
                        ? "Puede autorizarse un nuevo intento"
                        : "Esta consulta no permite una liberación técnica"}
                  </strong><p>{activeRequery ? "La autorización individual permite un intento adicional durante su vigencia." : lookupResult.eligibilityMessage}</p></div>
                </div>

                {canAuthorize ? (
                  <form
                    className={styles.authorizationForm}
                    onSubmit={prepareAuthorization}
                    noValidate
                  >
                    {ambiguousRetry ? (
                      <div>
                        <p className={styles.fieldHelp}>El proveedor pudo procesar la consulta anterior. Confirma el resultado con MiDecisor o acepta el riesgo de otro cobro para autorizar un nuevo intento.</p>
                        <label className={styles.rejectionAcknowledgement} htmlFor="dc-retry-risk">
                          <input
                            id="dc-retry-risk"
                            type="checkbox"
                            checked={riskAcknowledged}
                            onChange={(event) => {
                              setRiskAcknowledged(event.target.checked);
                              setRiskError("");
                              setMutationError("");
                            }}
                            disabled={mutationBusy || confirmationOpen}
                            aria-invalid={Boolean(riskError)}
                            aria-describedby={riskError ? "dc-retry-risk-error" : undefined}
                          />
                          <span>Acepto que el nuevo intento puede generar otro cobro y consumirá el cupo normal. El titular deberá otorgar un consentimiento nuevo.</span>
                        </label>
                        {riskError ? <p id="dc-retry-risk-error" role="alert" className={styles.fieldError}>{riskError}</p> : null}
                      </div>
                    ) : <label
                      className={styles.surnameField}
                      htmlFor="tx06-first-surname"
                    >
                      Primer apellido correcto
                      <Input
                        id="tx06-first-surname"
                        value={firstSurname}
                        onChange={(event) => {
                          setFirstSurname(event.target.value.slice(0, 80));
                          setSurnameError("");
                          setMutationError("");
                        }}
                        autoComplete="off"
                        maxLength={80}
                        placeholder="Primer apellido del titular"
                        disabled={mutationBusy || confirmationOpen}
                        aria-invalid={Boolean(surnameError)}
                        aria-describedby={
                          surnameError
                            ? "tx06-surname-help tx06-surname-error"
                            : "tx06-surname-help"
                        }
                      />
                      <span
                        id="tx06-surname-help"
                        className={styles.fieldHelp}
                      >
                        Debe coincidir con el documento. El vendedor lo revisará
                        antes de solicitar el consentimiento nuevo.
                      </span>
                      {surnameError ? (
                        <span
                          id="tx06-surname-error"
                          role="alert"
                          className={styles.fieldError}
                        >
                          {surnameError}
                        </span>
                      ) : null}
                    </label>}
                    <Button
                      type="submit"
                      disabled={mutationBusy || confirmationOpen}
                      aria-describedby="tx06-action-help"
                    >
                      <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                      Revisar liberación
                    </Button>
                  </form>
                ) : null}
              </div>

              {administrativeRejection ? (
                <section ref={rejectionDecisionRef} tabIndex={-1} className={styles.rejectionRecorded} aria-label="Decisión administrativa" role="status">
                  <div className={styles.rejectionHeading}>
                    <ShieldX size={20} aria-hidden="true" />
                    <h3>Rechazo administrativo de FINSER</h3>
                  </div>
                  <p>Solicitud #{administrativeRejection.solicitudId} cerrada el {dateTime(administrativeRejection.rejectedAt)}.</p>
                  <p><strong>Motivo:</strong> {administrativeRejection.reason}</p>
                  <p className={styles.fieldHelp}>La evaluación del proveedor conserva su estado original. La decisión, su responsable y la respuesta guardada quedan en el historial.</p>
                </section>
              ) : canReviewRejection ? (
                <details className={styles.rejectionSection}>
                  <summary><ShieldX size={20} aria-hidden="true" /><span>Revisar rechazo administrativo</span><ChevronDown size={18} aria-hidden="true" /></summary>
                  <div className={styles.rejectionBody}>
                    <p>{lookupResult.adminRejection?.eligibilityMessage}</p>
                    <p>Solo la administración central puede cerrar esta solicitud tras revisar la respuesta y confirmar los datos del titular. Se conserva el resultado original de DataCrédito.</p>
                    <Link href="/dashboard/datacredito" target="_blank" rel="noopener noreferrer" className={styles.reviewHistoryLink}>Ver historial y respuesta guardada</Link>
                    <form className={styles.rejectionForm} onSubmit={prepareRejection} noValidate>
                      <label htmlFor="dc-rejection-reason">Motivo del rechazo administrativo</label>
                      <textarea
                        id="dc-rejection-reason"
                        className="fp-ui-input"
                        value={rejectionReason}
                        onChange={(event) => { setRejectionReason(event.target.value); setRejectionError(""); }}
                        minLength={10}
                        maxLength={500}
                        rows={3}
                        disabled={mutationBusy || confirmationOpen}
                        aria-invalid={Boolean(rejectionError)}
                        aria-describedby={rejectionError ? "dc-rejection-help dc-rejection-error" : "dc-rejection-help"}
                      />
                      <p id="dc-rejection-help" className={styles.fieldHelp}>Entre 10 y 500 caracteres. El motivo y tu usuario quedarán registrados.</p>
                      <label className={styles.rejectionAcknowledgement}>
                        <input type="checkbox" checked={rejectionReviewed}
                          onChange={(event) => { setRejectionReviewed(event.target.checked); setRejectionError(""); }}
                          disabled={mutationBusy || confirmationOpen} />
                        <span>Revisé la respuesta guardada, confirmé la cédula y el primer apellido, y no es posible resolver la evaluación con la información disponible.</span>
                      </label>
                      {rejectionError ? <p id="dc-rejection-error" role="alert" className={styles.fieldError}>{rejectionError}</p> : null}
                      <Button type="submit" variant="danger" disabled={mutationBusy || confirmationOpen}>
                        Revisar rechazo
                      </Button>
                    </form>
                  </div>
                </details>
              ) : null}
            </Card>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(pendingAuthorization)}
        title="Autorizar nuevo intento DataCrédito"
        description={
          pendingAuthorization
            ? pendingAuthorization.retryKind === "AMBIGUOUS_PROVIDER"
              ? `Vas a liberar ${pendingAuthorization.documentLabel} después de un error técnico con resultado incierto. Aceptas el posible nuevo cobro. La autorización quedará registrada con tu usuario y la consulta anterior conservará su evidencia. ${pendingAuthorization.requiresNewSolicitud ? "Deberá crearse una solicitud nueva. " : "Retoma la solicitud original. "}El próximo intento requerirá consentimiento nuevo y consumirá el cupo normal.`
              : `Vas a liberar ${pendingAuthorization.documentLabel} usando el primer apellido “${pendingAuthorization.firstSurname}”. Esta autorización aplica solo al TX06 sin puntaje: no cambia un rechazo ni un puntaje y no consulta al proveedor ahora. ${pendingAuthorization.requiresNewSolicitud ? "Las solicitudes desistidas permanecerán cerradas y deberá crearse una solicitud nueva. " : "La solicitud original quedará lista para retomarse. "}La próxima consulta requerirá consentimiento nuevo y consumirá el cupo normal.`
            : "Confirma la liberación de la consulta DataCrédito."
        }
        confirmLabel="Autorizar nuevo intento"
        busy={authorizing}
        onCancel={cancelConfirmation}
        onConfirm={() => void authorizeRetry()}
      />
      <ConfirmDialog
        open={Boolean(pendingRequery)}
        title="Autorizar una nueva consulta DataCrédito"
        description={pendingRequery
          ? `Vas a habilitar ${pendingRequery.documentLabel} para una sola consulta adicional, como máximo hasta el ${dateTime(pendingRequery.expiresAt)}. Motivo registrado: ${pendingRequery.reason}. ${pendingRequery.requiresNewSolicitud ? "El asesor deberá crear una solicitud nueva. " : pendingRequery.draftId ? `El asesor deberá retomar la solicitud #${pendingRequery.draftId}. ` : "El asesor deberá retomar la solicitud original. "}La próxima consulta requiere el consentimiento nuevo del titular y consumirá cupo normal; puede generar un nuevo cobro. La consulta anterior conserva su resultado. Esta autorización no realiza una consulta al proveedor.`
          : "Confirma la autorización individual y la aceptación del posible nuevo cobro."}
        confirmLabel="Autorizar una nueva consulta"
        busy={authorizingRequery}
        onCancel={cancelRequery}
        onConfirm={() => void authorizeRequery()}
      />
      <ConfirmDialog
        open={Boolean(pendingRejection)}
        title="Rechazo administrativo de FINSER"
        description={pendingRejection
          ? `Vas a rechazar la solicitud #${pendingRejection.solicitudId} de ${pendingRejection.documentLabel}. Motivo: ${pendingRejection.reason}. Es una decisión administrativa de FINSER; DataCrédito conservará su resultado original sin evaluar. Se registrarán tu usuario y la fecha. Esta acción no realiza otra consulta al proveedor.`
          : "Revisa la solicitud y el motivo antes de registrar la decisión administrativa."}
        confirmLabel="Registrar rechazo administrativo"
        danger
        busy={rejecting}
        onCancel={cancelRejection}
        onConfirm={() => void rejectAdministratively()}
      />
    </main>
  );
}
