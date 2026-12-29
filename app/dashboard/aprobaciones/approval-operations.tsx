"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CalendarClock, CheckCircle2, FileClock, FilePenLine, Mail, Paperclip, Phone, RefreshCw, Search, ShieldCheck, Smartphone, UserRound } from "lucide-react";
import { Badge, Button, Card, Input, LoadingState, PageHeader, Select, StatusPill } from "@/app/_components/finser-ui";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import FinserSupportLink from "@/app/_components/finser-support-link";
import type { OperationalCaseDetail, OperationalCaseSummary } from "@/lib/approval-operations-types";
import styles from "./approval-operations.module.css";
import CreditWelcomeVoiceResult from "./credit-welcome-voice-result";
import AucoCreditReissue from "./auco-credit-reissue";
import AucoReactivate from "./auco-reactivate";
import AucoInbox from "./auco-inbox";
import AucoHistory from "./auco-history";
import AucoCaptureViewer from "./auco-capture-viewer";
import AucoWithdrawal from "./auco-withdrawal";
import { aucoTools, controlLabels, isAucoControl, planAucoOperations, providerLabels, toolsForAucoPreview, validAucoPreview,
  type AucoControl, type AucoPreview, type AucoTool } from "@/lib/auco/operations-control";
import { AnalystAucoAdministrativeReview, AnalystAucoDestination, AnalystAucoPortalEvidence, AnalystAucoSurnameReview } from "./centro/analyst-center";

type Operation = "imei" | "contact" | "signature" | "signature-state" | "auco-recheck" | "remission" | "identity";
type ActivePanel = "imei" | "signature" | "identity" | null;
type OperationMode = "all" | "imei" | "signature";
type ApiResult = { ok: boolean; code?: string; error?: string; message?: string; operation?: {
  id: string; status: string; message: string; processUuid?: string; retryable?: boolean;
} };
type IdentityCorrectionInfo = ApiResult & {
  draftId: number;
  clienteNombre: string;
  clienteDocumento: string;
  clientePrimerNombre: string;
  clientePrimerApellido: string;
  clienteSegundoApellido: string;
  expectedProcessUuid: string;
  canCorrect: boolean;
  reason: string | null;
  availableEvidenceTypes: Array<"VERIFF" | "CEDULA">;
};
type IdentityCorrectionResult = ApiResult & { correctionId: string; clienteNombre: string; requiresNewSignature: boolean };
type SearchResult = ApiResult & { items: OperationalCaseSummary[] };
type DetailResult = ApiResult & { item: OperationalCaseDetail };
type ApprovalReviewResult = ApiResult & { item: { review: { revision: number; reviewHash: string | null } } };
type Confirmation = "imei-request" | "imei-confirm" | "signature" | "signature-redirection" | "remission-verify" | "remission-reject" | "identity" | null;

const casePath = (item: Pick<OperationalCaseSummary, "kind" | "id">) =>
  "/api/aprobaciones/operativo/" + item.kind.toLowerCase() + "/" + item.id;

const dateFormat = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Bogota",
});

function dateLabel(value: string | null) {
  if (!value) return "Sin registro";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Sin registro" : dateFormat.format(date);
}

function visible(value: string | null | undefined) {
  return value?.trim() || "No disponible";
}

function colombianPhone(value: string | null | undefined) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length === 12 && digits.startsWith("57") ? digits.slice(2) : digits;
}

function creditTone(status: string | null): "positive" | "warning" | "danger" | "neutral" {
  const normalized = (status || "").toUpperCase();
  if (/MORA|VENCID|ATRAS/.test(normalized)) return "danger";
  if (/FINALIZ|PAGAD|APROB|ACTIV|VIGENTE/.test(normalized)) return "positive";
  if (/PEND|BORRADOR|FIRMA/.test(normalized)) return "warning";
  return "neutral";
}

function creditStatusLabel(status: string) {
  const normalized = status.trim().toUpperCase();
  if (/FINALIZ|PAGAD|CERRAD/.test(normalized)) return "Crédito finalizado";
  if (/MORA|VENCID|ATRAS/.test(normalized)) return "Crédito en mora";
  if (/ACTIV|VIGENTE/.test(normalized)) return "Crédito activo";
  return status;
}

function signatureLabel(status: OperationalCaseDetail["signature"]["status"]) {
  switch (status) {
    case "SIGNED": return "Firmada";
    case "PENDING": return "Pendiente de firma";
    case "TECHNICAL_ERROR": return "Error técnico: requiere revisión";
    default: return "Sin enviar";
  }
}

function aucoDraftLabel(signature: OperationalCaseDetail["signature"]) {
  if (signature.status === "SIGNED") return "Folio firmado";
  if (signature.aucoIssue === "MANUAL_FACE") return "Validación manual de AUCO";
  if (signature.aucoIssue === "VERIFY_PDF") return "Firma por verificar";
  if (signature.status === "TECHNICAL_ERROR") return signature.rawStatus === "BLOCKED" ? "Proceso bloqueado" : "Requiere revisión";
  switch (signature.rawStatus) {
    case "READY": return "Listo para validar";
    case "SHARED": return "QR generado";
    case "FACE_RESERVED": return "Preparando validación facial";
    case "FACE_PENDING": return "Validación facial pendiente";
    case "FACE_APPROVED": return "Identidad aprobada";
    case "SIGN_RESERVED": return "Preparando firma";
    case "SIGN_PENDING": return "Firma pendiente";
    default: return "Requiere revisión";
  }
}


type FaceRestartOffer = {
  suffix: string; proof: string; signal: AbortSignal; url: string; allowAlternatePhone: boolean;
  review?: "MIXED_CAPTURE" | "REPLACEMENT";
  signatureByEmail: boolean;
  firstPaymentChange?: { previousLabel: string; nextLabel: string; next: string };
};
type FaceRestartProps = {
  draftId: number;
  onDismiss?: () => void;
  signature?: boolean;
  redirectFolio?: boolean;
  centralReviewOnly?: boolean;
  recommended?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onNeedsCheckChange?: (needsCheck: boolean) => void;
  onUpdated: (signal: AbortSignal, message?: string) => Promise<void>;
};

function faceRestartMessage(value: unknown) {
  return typeof value === "string" && value.trim().length <= 250 &&
    !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(value) ? value.trim() : "";
}

const aucoDiagnosticActions = ["revalidate", "verify", "capture", "remind", "support", "none"] as const;
type AucoDiagnostic = { code: string; title: string; detail: string; action: typeof aucoDiagnosticActions[number]; control?:AucoControl };

function parseAucoDiagnostic(data: unknown,id:number): AucoDiagnostic | null {
  if (!data || typeof data !== "object") return null;
  const { code, title, detail, action, control } = data as Partial<AucoDiagnostic>;
  if (control !== undefined && !isAucoControl(control,id)) return null;
  const safeTitle = faceRestartMessage(title);
  const safeDetail = faceRestartMessage(detail);
  return typeof code === "string" && /^[A-Z0-9_]{1,48}$/.test(code) && !/\d{5,}/.test(code) &&
    safeTitle && safeDetail && action && aucoDiagnosticActions.includes(action)
    ? { code, title: safeTitle, detail: safeDetail, action, ...(control ? {control} : {}) } : null;
}

export function useAucoDiagnostic(draftId: number | null, scope: string | null) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{
    scope: string; attempt: number; data: AucoDiagnostic | null; signal: AbortSignal;
  } | null>(null);
  useEffect(() => {
    if (!draftId || !scope) return;
    const request = new AbortController();
    void (async () => {
      let data: AucoDiagnostic | null = null;
      try {
        const response = await fetch(`/api/aprobaciones/centro/auco/${draftId}/diagnostico`, {
          method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        });
        if (response.ok) data = parseAucoDiagnostic(await response.json(),draftId);
      } catch { /* Keep the locally known summary if a diagnosis cannot be read. */ }
      if (!request.signal.aborted) setLoaded({ scope, attempt, data, signal: request.signal });
    })();
    return () => request.abort();
  }, [draftId, scope, attempt]);
  const current = loaded && loaded.scope === scope && loaded.attempt === attempt && !loaded.signal.aborted ? loaded : null;
  return { data: current?.data ?? null, loading: Boolean(scope && !current), reload: () => setAttempt(value => value + 1) };
}

// Read the existing process once on opening or refreshing a particular
// revision. A local poll without changes never starts another AUCO request.
function useAucoPreview(control:AucoControl|undefined,code:string|undefined,scope:string|null) {
  const [loaded,setLoaded]=useState<{scope:string; signal:AbortSignal; value:AucoPreview|null}|null>(null);
  useEffect(()=>{
    if (!control || !scope || !code) return;
    const request=new AbortController();
    void (async()=>{
      let value:AucoPreview|null=null;
      try {
        const response=await fetch(`/api/aprobaciones/centro/auco/${control.draftId}/acciones`,{
          method:"GET",cache:"no-store",credentials:"same-origin",redirect:"error",
          signal:AbortSignal.any([request.signal,AbortSignal.timeout(45000)]),
        });
        if (response.ok) {
          const data=await response.json();
          if (validAucoPreview(data,control,code)) value=data;
        }
      } catch { /* A failed check must not expose speculative actions. */ }
      if (!request.signal.aborted) setLoaded({scope,value,signal:request.signal});
    })();
    return ()=>request.abort();
  },[scope,control,code]);
  const current=loaded && loaded.scope===scope && !loaded.signal.aborted ? loaded : null;
  return {preview:current?.value??null, loading:!!scope && !current};
}

function liveGuidance(view:AucoPreview,control:AucoControl) {
  if (view.tools.includes("email")) return "El cliente firmó por correo. Confirma el cambio de canal para verificar el documento.";
  if (view.status==="VALIDATED" && view.contact==="DIFFERENT" && view.tools.includes("contact"))
    return "AUCO validó la identidad manualmente con otro WhatsApp. Verifica la alerta de identidad y la autorización del titular antes de enviar el folio.";
  if (view.code.startsWith("PDF_") || (!view.tools.length && ["AUCO_ALERT","IDENTITY_INVALIDATION"].includes(view.code))) return null;
  if (view.status==="SIGN_RECORDED") return "El cliente ya firmó. Espera a que AUCO termine el documento y actualiza el estado.";
  if (view.status==="FINISH") return "El cliente ya firmó. Verifica el documento para continuar con la entrega.";
  if (view.contact==="DIFFERENT") return view.tools.includes("contact")
    ? "El cliente se validó con otro WhatsApp. Confirma que autorizó recibir allí el folio y el código de firma."
    : "El WhatsApp de la validación es distinto al autorizado. Pide a Administración Central que confirme el número.";
  if (view.tools.includes("guardian")) return "Revisa las alertas del Guardián antes de enviar el folio.";
  if (view.tools.includes("manual")) return "Confirma la revisión que hiciste en AUCO para continuar con la firma.";
  if (view.tools.includes("portal")) return "Comprueba las fotos que AUCO aceptó en los distintos intentos.";
  if (view.tools.includes("surname")) return "Compara los apellidos con la cédula antes de enviar el folio.";
  if (view.tools.includes("capture")) return view.alternate
    ? "Si el cliente no puede usar el mensaje original, elige su WhatsApp actual u otro autorizado. La nueva validación usa el segundo y último proceso y puede consumir otro crédito."
    : "Puedes pedir fotos nuevas al mismo WhatsApp. Es la última validación disponible y puede consumir otro crédito.";
  if (view.tools.includes("reactivate")) return "Si el cliente quiere continuar, puedes reactivar el mismo folio.";
  if (view.tools.includes("remind")) return "El cliente puede firmar desde el mensaje original. Puedes recordárselo sin crear otro folio.";
  if (view.reason && !view.reason.startsWith("Esta solicitud no admite una nueva captura")) return view.reason;
  if (view.status==="APPROVED" || view.status==="VALIDATED")
    return "Comprueba los datos del cliente. Si coinciden, AUCO enviará el folio al " +
      (control.channel==="EMAIL"?"correo registrado.":"WhatsApp autorizado.");
  if (view.status==="INPROGRESS" && control.reservations>=control.limit)
    return "Ya se solicitaron dos validaciones. El cliente puede continuar desde el último mensaje de WhatsApp.";
  if (view.status==="INPROGRESS") return "Pide al cliente que continúe desde el mensaje de WhatsApp.";
  if (view.status==="INVALIDATED") return "AUCO invalidó la identidad. Esta solicitud no admite otro intento.";
  if (view.status==="CREATED" && view.code==="SIGN_PENDING")
    return control.channel==="EMAIL"?"Pide al cliente que abra el enlace que recibió por correo.":"Pide al cliente que abra el folio en WhatsApp.";
  return null;
}

function nextStep(view:AucoPreview) {
  if (view.tools.includes("email")) return "Confirma el correo de firma";
  if (view.status==="FINISH") return "Falta verificar el documento";
  if (view.status==="SIGN_RECORDED") return "AUCO está preparando el PDF";
  if (view.contact==="DIFFERENT") return "Confirma el WhatsApp del cliente";
  if (view.tools.includes("guardian")) return "Hay una alerta por revisar";
  if (view.tools.includes("manual")) return "Confirma la aprobación manual";
  if (view.tools.includes("portal")) return "Revisa las fotos aceptadas";
  if (view.tools.includes("surname")) return "Revisa el apellido";
  if (view.tools.includes("capture")) return view.status==="INPROGRESS" ? "Faltan las fotos del cliente" : "Puedes pedir una nueva validación";
  if (view.tools.includes("reactivate")) return "Recupera el folio original";
  if (view.status==="CREATED") return "Falta la firma del cliente";
  if (view.status==="APPROVED" || view.status==="VALIDATED") return "Revisa los datos antes de firmar";
  if (view.status==="INPROGRESS") return "Falta completar la validación";
  return "Revisa la solicitud";
}

export function AucoStatus({control}:{control:AucoControl}) {
  const fields = [
    ["Solicitud",control.paused ? "Pausada" : "Abierta"],
    ["Estado en FINSER PAY",controlLabels.phase[control.phase]],
    ["Validación facial",controlLabels.identity[control.identity]],
    ["Firma electrónica",controlLabels.signature[control.signature]],
    ["Canal de firma",controlLabels.channel[control.channel]],
    ["Reservas de validación",`${control.reservations} de ${control.limit}`],
  ];
  return <dl aria-label="Estado por etapa" className="grid grid-cols-2 gap-x-4 gap-y-3 border-b border-[var(--fp-border)] pb-4 text-sm lg:grid-cols-3">
    {fields.map(([key,value])=><div key={key} className="min-w-0">
      <dt className="text-[var(--fp-muted)]">{key}</dt>
      <dd className="mt-1 font-semibold text-[var(--fp-graphite)]">{value}</dd>
    </div>)}
  </dl>;
}

export function AucoCaseDiagnostic({ draftId, data, loading, disabled, uncertain, onRefresh, liveHint, hasAction }: {
  draftId: number;
  data: AucoDiagnostic | null;
  liveHint?:string|null;
  hasAction?:boolean;
  loading: boolean;
  disabled?: boolean;
  uncertain?: boolean;
  onRefresh?: () => void;
}) {
  const [copied, setCopied] = useState("");
  const supportSummary = !uncertain && !hasAction && data?.action === "support" ? `Solicitud D-${draftId} · AUCO · ${data.code}` : "";
  async function copySummary() {
    try {
      await navigator.clipboard.writeText(supportSummary);
      setCopied(supportSummary);
    } catch { setCopied(""); }
  }
  return <section className={styles.aucoAdvice} aria-label="Siguiente paso">
    {uncertain ? <p role="status">Resultado pendiente de confirmar. Consulta el estado de la solicitud.</p>
      : data ? <div role="status">{liveHint ? <p>{liveHint}</p> : <><h3>{data.title}</h3><p>{data.detail}</p></>}</div>
      : !loading ? <p role="status">No se pudo consultar la solicitud. Actualiza el estado.</p> : null}
    {supportSummary && <details className={styles.aucoHelp}>
      <summary>Ayuda y soporte</summary>
      <p className={styles.muted}>{supportSummary}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={disabled} onClick={() => void copySummary()}>Copiar resumen</Button>
        <FinserSupportLink className="fp-ui-button is-secondary">Abrir soporte FINSER PAY</FinserSupportLink>
      </div>
      {copied === supportSummary && <p role="status">Resumen copiado.</p>}
    </details>}
    {onRefresh && <Button variant="ghost" disabled={disabled || loading} onClick={onRefresh}>
      {loading ? "Consultando diagnóstico…" : uncertain ? "Consultar solicitud" : "Actualizar estado"}
    </Button>}
  </section>;
}

const paymentDateFormat = new Intl.DateTimeFormat("es-CO", { dateStyle: "long", timeZone: "UTC" });

function paymentDateLabel(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? paymentDateFormat.format(date) : null;
}

export function AnalystAucoFaceRestart({ draftId, signature, redirectFolio, centralReviewOnly = false, recommended, disabled, onBusyChange, onDismiss,
  onNeedsCheckChange, onUpdated }: FaceRestartProps) {
  const path = redirectFolio ? "cambiar-destino-folio" : signature ? "nuevo-intento?etapa=firma" : "nuevo-intento";
  const url = `/api/aprobaciones/centro/auco/${draftId}/${path}`;
  const title = redirectFolio ? "Cambiar WhatsApp del folio" : signature ? "Enviar recordatorio de firma" : "Nuevo intento de validación";
  const [attempt, setAttempt] = useState(0);
  const [lastOffer, setOffer] = useState<FaceRestartOffer | null>(null);
  const [phase, setPhase] = useState<"idle" | "destination" | "confirm" | "sending" | "consulting" | "check" | "checked">("idle");
  const [useAlternate, setUseAlternate] = useState(false);
  const [phone, setPhone] = useState("");
  const [sameCustomer, setSameCustomer] = useState(false);
  const [centralConfirmation, setCentralConfirmation] = useState({ reason: "", confirmed: false });
  const currentCentralConfirmation = useRef<typeof centralConfirmation | null>(null);
  const [message, setMessage] = useState("");
  const [uncertainOutcome, setUncertainOutcome] = useState(false);
  const active = useRef<AbortController | null>(null);
  const submitted = useRef(false);
  const updating = useRef(false);
  const offer = lastOffer?.url === url && !lastOffer.signal.aborted &&
    (!centralReviewOnly || lastOffer.review === "MIXED_CAPTURE") ? lastOffer : null;
  const editingNumber = Boolean(redirectFolio || useAlternate);
  const openDestination=!!onDismiss;
  const validPhone = /^3[0-9]{9}$/.test(phone);
  const destinationReady = (redirectFolio || offer?.allowAlternatePhone) && validPhone && sameCustomer;
  const centralReady = centralConfirmation.reason.trim().length >= 8 && centralConfirmation.reason.trim().length <= 500 &&
    centralConfirmation.confirmed;
  const busy = phase === "destination" || phase === "confirm" || phase === "sending" || phase === "consulting";
  const needsCheck = uncertainOutcome && (phase === "check" || phase === "consulting");

  useEffect(() => {
    if (!Number.isSafeInteger(draftId) || draftId <= 0 || draftId > 2147483647) return;
    const request = new AbortController();
    active.current = request;
    void (async () => {
      try {
        const response = await fetch(url, {
          method: "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]),
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (request.signal.aborted) return;
        if (centralReviewOnly && data?.review !== "MIXED_CAPTURE") {
          setMessage("Solo un bloqueo técnico recuperable permite otra captura. " +
            (data?.available===false && faceRestartMessage(data.reason) || "Actualiza el estado para comprobar el resultado."));
          return;
        }
        if (data?.available === false) {
          setMessage(faceRestartMessage(data.reason) || (redirectFolio
            ? "El cambio de WhatsApp del folio aún no está disponible."
            : signature
            ? "El recordatorio no está disponible. Consulta el estado de la firma en AUCO."
            : "La validación sigue en revisión. Actualiza las opciones si cambia el resultado en AUCO."));
          return;
        }
        if (data?.available !== true ||
            typeof data.suffix !== "string" || !/^\d{4}$/.test(data.suffix) ||
            typeof data.proof !== "string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) ||
            Number(data.proof.slice(0, 13)) <= Date.now()) throw new Error();
        const review = data.review;
        if (data.requiresCentralReason !== undefined ||
            (review !== undefined && (signature || redirectFolio || data.firstPaymentChange !== undefined ||
              !["MIXED_CAPTURE", "REPLACEMENT"].includes(review) ||
              (review === "REPLACEMENT") !== (data.allowAlternatePhone === true)))) throw new Error();
        let firstPaymentChange: FaceRestartOffer["firstPaymentChange"];
        if (data.firstPaymentChange !== undefined) {
          const change = data.firstPaymentChange;
          const previousLabel = paymentDateLabel(change?.previous);
          const nextLabel = paymentDateLabel(change?.next);
          if (signature || redirectFolio || data.allowAlternatePhone === true || !previousLabel || !nextLabel ||
              change.previous === change.next) throw new Error();
          firstPaymentChange = { previousLabel, nextLabel, next: change.next };
        }
        setMessage(faceRestartMessage(data.reason));
        if (openDestination && (redirectFolio || (!signature && data.allowAlternatePhone===true))) {
          clearDestination();
          setPhase("destination");
        }
        setOffer({
          suffix: data.suffix, proof: data.proof, signal: request.signal, url,
          allowAlternatePhone: !signature && !redirectFolio && data.allowAlternatePhone === true,
          review, signatureByEmail: data.signatureChannel === "email",
          firstPaymentChange,
        });
      } catch {
        if (!request.signal.aborted) setMessage(centralReviewOnly
          ? "No se pudo confirmar el bloqueo técnico. Actualiza el estado antes de solicitar una nueva captura."
          : "No se pudo comprobar si hay un envío disponible. Vuelve a consultar.");
      }
    })();
    return () => request.abort();
  }, [draftId, url, attempt, signature, redirectFolio, centralReviewOnly, openDestination]);

  useEffect(() => {
    if (!busy) return;
    onBusyChange?.(true);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (!needsCheck) return;
    onNeedsCheckChange?.(true);
    return () => onNeedsCheckChange?.(false);
  }, [needsCheck, onNeedsCheckChange]);

  function clearDestination() {
    setUseAlternate(false);
    setPhone("");
    setSameCustomer(false);
    const next = { reason: "", confirmed: false };
    currentCentralConfirmation.current = next;
    setCentralConfirmation(next);
  }

  function editCentralConfirmation(next: typeof centralConfirmation) {
    if (currentCentralConfirmation.current !== centralConfirmation || phase !== "confirm" || submitted.current) return;
    currentCentralConfirmation.current = next;
    setCentralConfirmation(next);
  }

  function start() {
    if (disabled || !offer || offer.signal.aborted || phase !== "idle" || submitted.current) return;
    clearDestination();
    setPhase(redirectFolio || offer.allowAlternatePhone ? "destination" : "confirm");
  }

  function cancel() {
    if (submitted.current) return;
    clearDestination();
    setPhase("idle");
    onDismiss?.();
  }

  async function consult() {
    const signal = active.current?.signal;
    if (disabled || phase !== "check" || !signal || signal.aborted || updating.current) return;
    updating.current = true;
    setPhase("consulting");
    try {
      await onUpdated(signal);
      if (!signal.aborted) {
        setUncertainOutcome(false);
        setPhase("checked");
      }
    } catch {
      if (!signal.aborted) {
        setMessage("No se pudo consultar la solicitud. Vuelve a consultar antes de continuar.");
        setPhase("check");
      }
    } finally {
      updating.current = false;
    }
  }

  function refreshOptions() {
    if (disabled || busy || updating.current) return;
    active.current?.abort();
    submitted.current = false;
    clearDestination();
    setOffer(null);
    setMessage("");
    setPhase("idle");
    setAttempt(value => value + 1);
  }

  async function send() {
    const signal = active.current?.signal;
    if (disabled || !offer || phase !== "confirm" || !signal || offer.signal !== signal || signal.aborted || submitted.current) return;
    if (editingNumber && !destinationReady) return;
    if (offer.review && (!centralReady || currentCentralConfirmation.current !== centralConfirmation)) return;
    if (Number(offer.proof.slice(0, 13)) <= Date.now()) {
      clearDestination();
      setPhase("check");
      setMessage("La autorización de envío venció. Consulta la solicitud y actualiza las opciones.");
      return;
    }
    submitted.current = true;
    setPhase("sending");
    const body = redirectFolio ? { proof: offer.proof, phone, sameCustomer: true, confirm: true } : {
      proof: offer.proof, confirm: true,
      ...(useAlternate && { alternatePhone: phone, sameCustomer: true }),
      ...(offer.firstPaymentChange && { confirmedFirstPaymentDate: offer.firstPaymentChange.next }),
      ...(offer.review && { reason: centralConfirmation.reason.trim() }),
    };
    try {
      const response = await fetch(url, {
        method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
      });
      const data = await response.json();
      if (signal.aborted) return;
      if (response.status === 409 || (redirectFolio && response.status === 502)) {
        setUncertainOutcome(true);
        const fallback = response.status === 409 ? "La solicitud cambió. Consulta el expediente antes de continuar."
          : "AUCO no confirmó el cambio de WhatsApp. Consulta la solicitud antes de continuar.";
        setMessage(faceRestartMessage(data?.error) || fallback);
        return;
      }
      if (!response.ok || data?.state !== (signature && !redirectFolio ? "SIGN_PENDING" : "FACE_PENDING")) throw new Error();
      const sent = faceRestartMessage(data.message) || (redirectFolio
        ? "AUCO aceptó la nueva validación para el WhatsApp autorizado."
        : signature ? "AUCO aceptó el recordatorio de firma." : "AUCO aceptó el nuevo envío de validación facial por WhatsApp.");
      setMessage(sent);
      try { await onUpdated(signal, sent); }
      catch { if (!signal.aborted) setMessage(sent + " Consulta la solicitud para verificar el estado."); }
    } catch {
      if (!signal.aborted) {
        setUncertainOutcome(true);
        setMessage(redirectFolio
          ? "No se pudo confirmar el cambio de WhatsApp. Consulta la solicitud antes de intentar otro envío."
          : "No se pudo confirmar el envío. Consulta la solicitud antes de solicitar otro intento.");
      }
    } finally {
      if (!signal.aborted) {
        clearDestination();
        setPhase("check");
      }
    }
  }

  if (!offer && centralReviewOnly) return <p role="status" className="mt-3">{message || "Solo se permite una nueva captura si AUCO confirma un bloqueo técnico recuperable. Consulta el diagnóstico antes de continuar."}</p>;
  if (!offer) return <div className="mt-4 space-y-2">
    <p role="status">{message || "Comprobando las opciones de envío…"}</p>
    {message && <Button variant="secondary" disabled={disabled} onClick={refreshOptions}>Actualizar opciones</Button>}
  </div>;
  return <div className="mt-4 space-y-2">
    {message && <p role="status">{message}</p>}
    {phase === "idle" && <Button variant={recommended ? "primary" : "secondary"} disabled={disabled} onClick={start}>
      {title}
    </Button>}
    {phase === "destination" && (redirectFolio || offer.allowAlternatePhone) && <fieldset className="space-y-2" disabled={disabled}>
      <legend>¿A qué WhatsApp enviamos la nueva validación?</legend>
      {redirectFolio ? <p>El enlace anterior dejará de funcionar. El folio original se conservará en el expediente.</p> : <>
        <label className="flex items-center gap-2">
          <input type="radio" name="auco-restart-destination" value="current" checked={!useAlternate}
            onChange={clearDestination} />
          WhatsApp actual terminado en {offer.suffix}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="auco-restart-destination" value="alternate" checked={useAlternate}
            onChange={() => setUseAlternate(true)} />
          Otro WhatsApp del mismo cliente
        </label>
      </>}
      {editingNumber && <div className="space-y-2">
        <label className="block space-y-1">
          <span>Nuevo WhatsApp</span>
          <Input type="tel" inputMode="numeric" pattern="3[0-9]{9}" autoComplete="off" required value={phone}
            aria-describedby="auco-restart-phone-help" aria-invalid={!!phone && !validPhone}
            onChange={event => { setPhone(event.currentTarget.value); setSameCustomer(false); }} />
          <span id="auco-restart-phone-help" className="block">Escribe 10 dígitos que empiecen por 3, sin +57.</span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" required disabled={!validPhone} checked={sameCustomer}
            onChange={event => setSameCustomer(event.currentTarget.checked)} />
          <span>Verifiqué que este número pertenece al mismo cliente y que autorizó recibir {offer.signatureByEmail
            ? "la validación por WhatsApp y la firma en su correo registrado."
            : "la validación, la firma y el código por WhatsApp."}</span>
        </label>
      </div>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={cancel}>Cancelar</Button>
        <Button disabled={disabled || (editingNumber && !destinationReady)} onClick={() => {
          if (!disabled && (!editingNumber || destinationReady)) setPhase("confirm");
        }}>Continuar</Button>
      </div>
    </fieldset>}
    {(phase === "check" || phase === "consulting") && <Button variant="secondary"
      disabled={disabled || phase === "consulting"} onClick={() => void consult()}>Consultar solicitud</Button>}
    {phase === "checked" && <Button variant="secondary" disabled={disabled} onClick={refreshOptions}>Actualizar opciones</Button>}
    {(phase === "confirm" || phase === "sending") && <ConfirmDialog open
      title={offer.review ? "Autorizar una nueva validación" : title}
      description={(redirectFolio
        ? `AUCO anulará el enlace de firma del WhatsApp terminado en ${offer.suffix}. El folio original quedará en el expediente. El cliente recibirá una nueva validación facial en el WhatsApp terminado en ${phone.slice(-4)} y deberá tomar nuevas fotos. Después de verificar la identidad, AUCO enviará el folio para firma a ese chat. La nueva validación y el envío pueden consumir procesos adicionales.`
        : signature
        ? `AUCO enviará un recordatorio del mismo folio pendiente al WhatsApp terminado en ${offer.suffix}. El cliente podrá continuar con la firma sin repetir la validación facial.`
        : offer.review === "MIXED_CAPTURE"
        ? `Se conservarán los fallos de la validación anterior en el expediente. AUCO enviará al mismo WhatsApp terminado en ${offer.suffix} una nueva validación facial, que consumirá otro proceso. El folio quedará pendiente hasta que AUCO apruebe esta nueva validación y FINSER PAY verifique la identidad.`
        : offer.firstPaymentChange
        ? `La fecha del primer pago cambia del ${offer.firstPaymentChange.previousLabel} al ${offer.firstPaymentChange.nextLabel}. Confirma que el cliente aceptó la nueva fecha y autorizó repetir la captura. AUCO enviará una nueva validación al WhatsApp terminado en ${offer.suffix}. El cliente deberá fotografiar ambas caras de la cédula y tomarse una selfie.`
        : `AUCO enviará una nueva validación al WhatsApp terminado en ${useAlternate ? phone.slice(-4) : offer.suffix} para esta misma solicitud y usará una validación adicional. El cliente deberá tomar de nuevo las fotos del documento y la selfie. Después de verificar la identidad, AUCO enviará el folio para firma ${offer.signatureByEmail ? "al correo registrado" : "al mismo chat"}.`)
        + (offer.review === "REPLACEMENT" ? " FINSER PAY desvinculará la invitación anterior. AUCO podría mantener activo su enlace. Pide al cliente usar solo el mensaje nuevo." : "")
        + (signature && !redirectFolio ? "" : " Esta invitación corresponde al segundo y último proceso de validación facial permitido para esta solicitud. El cliente podrá usar los intentos de captura que AUCO ofrezca dentro del proceso.")}
      confirmLabel={offer.firstPaymentChange ? "Confirmar aceptación y enviar" : "Confirmar y enviar"}
      confirmDisabled={!!offer.review && !centralReady}
      busy={phase === "sending" || disabled}
      onCancel={cancel}
      onConfirm={() => void send()}>
      {offer.review && <fieldset className="mt-3 space-y-3" disabled={phase === "sending" || disabled}>
        <label className="block space-y-1">
          <span className="font-semibold">Motivo del nuevo proceso</span>
          <Input type="text" required minLength={8} maxLength={500} autoComplete="off"
            value={centralConfirmation.reason}
            aria-invalid={Boolean(centralConfirmation.reason) && (centralConfirmation.reason.trim().length < 8 || centralConfirmation.reason.trim().length > 500)}
            onChange={event => editCentralConfirmation({ reason: event.currentTarget.value, confirmed: false })} />
          <span className={styles.muted}>Se registrarán tu cuenta personal y el motivo en la auditoría. Escribe al menos 8 caracteres sin incluir datos personales.</span>
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" required checked={centralConfirmation.confirmed}
            disabled={centralConfirmation.reason.trim().length < 8 || centralConfirmation.reason.trim().length > 500}
            onChange={event => editCentralConfirmation({ ...centralConfirmation, confirmed: event.currentTarget.checked })} />
          <span>Revisé la validación anterior y confirmé que el cliente no puede continuarla y autorizó una nueva captura en el WhatsApp seleccionado. El folio requiere una nueva validación aprobada.</span>
        </label>
      </fieldset>}
    </ConfirmDialog>}
  </div>;
}

function replacementLabel(status: string) {
  const labels: Record<string, string> = {
    PENDING_ENROLLMENT: "Pendiente de enrolamiento",
    ENROLLMENT_APPROVED: "Enrolamiento aprobado",
    COMPLETED: "Cambio aplicado",
    CANCELLED: "Solicitud cancelada",
  };
  return labels[status] || status.replace(/_/g, " ").toLowerCase();
}

function remissionLabel(status: string) {
  switch (status) {
    case "PENDING_UPLOAD": return "Foto solicitada";
    case "PENDING_REVIEW": return "Por verificar";
    case "VERIFIED": return "Verificada";
    case "REJECTED": return "Corrección solicitada";
    default: return "En revisión";
  }
}

function eventStatusLabel(status: string, label: string) {
  const normalized = status.toUpperCase();
  if (/FIRMA/i.test(label) && /ERROR|FAIL|REJECT|DECLIN/.test(normalized)) return "Error técnico: requiere revisión";
  const labels: Record<string, string> = {
    PENDING_ENROLLMENT: "Pendiente de enrolamiento",
    ENROLLMENT_APPROVED: "Enrolamiento aprobado",
    PENDING_REAPPROVAL: "Pendiente de nueva aprobación",
    COMPLETED: "Completado",
    PENDING: "Pendiente",
    REQUESTED: "Solicitado",
    SIGNED: "Firmado",
    TECHNICAL_ERROR: "Error técnico: requiere revisión",
  };
  return labels[normalized] || status.replace(/_/g, " ");
}

function technicalOperation(status: string | undefined) {
  return status === "FAILED_SAFE" || status === "UNCERTAIN" || status === "TECHNICAL_ERROR";
}

class ApiRequestError extends Error {
  constructor(message: string, readonly code?: string, readonly status?: number) {
    super(message);
    this.name = "ApiRequestError";
  }
}

async function jsonRequest<T extends ApiResult>(url: string, init: RequestInit, fallback: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null) as T | null;
  if (!response.ok || !payload?.ok) throw new ApiRequestError(payload?.error || fallback, payload?.code, response.status);
  return payload;
}

async function reviewGuard(detail: OperationalCaseDetail) {
  const approvalCreditId = detail.kind === "CREDIT" ? detail.capabilities.preSettlementApprovalCreditId : null;
  if (approvalCreditId == null) return {};
  const result = await jsonRequest<ApprovalReviewResult>(`/api/aprobaciones/${approvalCreditId}/datos`, {},
    "No fue posible verificar la versión actual del expediente. Actualiza el crédito e intenta de nuevo.");
  const revision = result.item?.review?.revision;
  const reviewHash = result.item?.review?.reviewHash;
  if (!Number.isSafeInteger(revision) || revision < 1 || !reviewHash || !/^[a-f0-9]{64}$/i.test(reviewHash)) {
    throw new Error("El expediente necesita una revisión actual antes de modificar el contacto o la firma.");
  }
  return { expectedRevision: revision, expectedReviewHash: reviewHash };
}

function Field({ label, value, icon: Icon }: { label: string; value: string | null | undefined; icon: typeof UserRound }) {
  return <div className={styles.field}><dt className="sr-only">{label}</dt><dd><Icon size={17} strokeWidth={1.8} aria-hidden="true" />{value?.trim() || `${label} no disponible`}</dd></div>;
}

function CaseSummary({ detail, compact=false }: { detail: OperationalCaseDetail; compact?:boolean }) {
  const recentEvents = detail.timeline.slice(0, 3).reverse();
  const olderEvents = detail.timeline.slice(3);
  const renderEvent = (event: OperationalCaseDetail["timeline"][number]) => <li key={event.id}>
    <span className={styles.timelineMark} aria-hidden="true" />
    <div className={styles.eventBody}>
      <div className={styles.eventTop}><strong>{event.label}</strong>
        {event.status ? <span className={`${styles.eventStatus} ${/ERROR|FAIL|REJECT/i.test(event.status) ? styles.eventStatusDanger : /PENDING|WAIT/i.test(event.status) ? styles.eventStatusWarning : ""}`}>{eventStatusLabel(event.status, event.label)}</span> : null}</div>
      <time dateTime={event.at}>{dateLabel(event.at)}</time>
      {event.detail ? <p>{event.detail}</p> : null}
      {event.actor ? <small>Por {event.actor}</small> : null}
      {event.evidenceHref?.startsWith("/api/") ? <a className={styles.evidenceLink} href={event.evidenceHref} target="_blank" rel="noopener noreferrer">Ver evidencia</a> : null}
    </div>
  </li>;
  if (compact) return <Card className={styles.aucoClient}>
    <header>
      <p className={styles.aucoReference}>Solicitud {visible(detail.number)}</p>
      <h2>{visible(detail.clientName)}</h2>
    </header>
    <dl className={styles.aucoContacts}>
      <Field label="Cédula" value={detail.document} icon={UserRound} />
      <Field label="Celular registrado" value={detail.phone} icon={Phone} />
      <Field label="Correo registrado" value={detail.email} icon={Mail} />
    </dl>
    <details className={styles.aucoMore}>
      <summary>Equipo e historial del crédito</summary>
      <p className="mt-3 text-sm"><strong>{visible(detail.equipment)}</strong></p>
      <p className={styles.muted}>IMEI {visible(detail.imei)}</p>
      <div className={styles.timeline}>
        {detail.timeline.length ? <ol>{[...recentEvents,...olderEvents].map(renderEvent)}</ol> : <p className={styles.muted}>Sin movimientos.</p>}
      </div>
    </details>
  </Card>;
  return <Card className={styles.summary}>
    <header className={styles.cardHeader}>
      <div>
        <h2>{visible(detail.clientName)}</h2>
        <p className={styles.creditNumber}>{detail.kind === "DRAFT" ? "Solicitud" : "Crédito"} {visible(detail.number)}</p>
      </div>
      <Badge tone={creditTone(detail.status)}>{creditStatusLabel(visible(detail.status))}</Badge>
    </header>
    <dl className={styles.customer}>
      <Field label="Cédula" value={detail.document} icon={UserRound} />
      <Field label="Celular" value={detail.phone} icon={Phone} />
      <Field label="Correo" value={detail.email} icon={Mail} />
    </dl>
    <div className={styles.equipment}>
      <div className={styles.equipmentIcon}><Smartphone aria-hidden="true" size={48} strokeWidth={1.35} /></div>
      <div className={styles.equipmentDetails}>
        <strong>{visible(detail.equipment)}</strong>
        <p>Equipo financiado</p>
        <dl><dt>IMEI actual</dt><dd>{visible(detail.imei)}</dd></dl>
      </div>
    </div>
    <section className={styles.timeline} aria-labelledby="operations-timeline-title">
      <h3 id="operations-timeline-title">Historial del crédito</h3>
      {recentEvents.length ? <ol>{recentEvents.map(renderEvent)}</ol> : <p className={styles.muted}>Aún no hay acciones registradas para este crédito.</p>}
      {olderEvents.length ? <details className={styles.olderEvents}><summary>Ver {olderEvents.length} acciones anteriores</summary>
        <ol>{olderEvents.map(renderEvent)}</ol></details> : null}
    </section>
  </Card>;
}

function EmptyCreditWorkspace({ notFound = false }: { notFound?: boolean }) {
  return <Card className={styles.emptyWorkspace} aria-label="Detalle del crédito sin seleccionar">
    <div className={styles.emptySummary}>
      <Search size={22} aria-hidden="true" />
      <h2>{notFound ? "No se encontraron créditos" : "Selecciona un crédito"}</h2>
      <p>{notFound ? "Comprueba la cédula, el número del crédito o los 15 dígitos del IMEI." :
        "Busca por cédula, crédito o IMEI para ver los datos reales del cliente y gestionar el caso."}</p>
    </div>
  </Card>;
}

export default function ApprovalOperations({ onOpenApproval, active = true, mode = "all", initialQuery = "", initialCase }: {
  onOpenApproval?: (creditId: number) => void;
  active?: boolean;
  mode?: OperationMode;
  preferredPanel?: Exclude<ActivePanel, "identity" | null> | null;
  initialQuery?: string;
  initialCase?: Pick<OperationalCaseSummary, "kind" | "id">;
}) {
  const [query, setQuery] = useState(initialQuery.trim());
  const [results, setResults] = useState<OperationalCaseSummary[]>([]);
  const [selected, setSelected] = useState<OperationalCaseSummary | null>(null);
  const [detail, setDetail] = useState<OperationalCaseDetail | null>(null);
  const [searched, setSearched] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [operation, setBusy] = useState<Operation | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);
  const aucoDraft = detail?.kind === "DRAFT" && detail.signature.provider === "AUCO";
  const showAucoDraft = aucoDraft && active && selected?.kind === "DRAFT" && selected.id === detail.id &&
    (mode === "signature" || (mode === "all" && activePanel === "signature")) &&
    !loadingDetail && !searching && !detailError && !searchError;
  const [newImei, setNewImei] = useState("");
  const [reasonPreset, setReasonPreset] = useState("");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState<File | null>(null);
  const [editingContact, setEditingContact] = useState(false);
  const [contactPhone, setContactPhone] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactReason, setContactReason] = useState("");
  const [signatureReason, setSignatureReason] = useState("");
  const [preparingSignature, setPreparingSignature] = useState(false);
  const [redirectingSignature, setRedirectingSignature] = useState(false);
  const [redirectPhone, setRedirectPhone] = useState("");
  const [redirectEmail, setRedirectEmail] = useState("");
  const [redirectReason, setRedirectReason] = useState("");
  const [rejectingRemission, setRejectingRemission] = useState(false);
  const [remissionRejectNote, setRemissionRejectNote] = useState("");
  const [identityInfo, setIdentityInfo] = useState<IdentityCorrectionInfo | null>(null);
  const [identityFirstNames, setIdentityFirstNames] = useState("");
  const [identitySecondSurname, setIdentitySecondSurname] = useState("");
  const [identityReason, setIdentityReason] = useState("");
  const [identityEvidenceType, setIdentityEvidenceType] = useState<"VERIFF" | "CEDULA" | "">("");
  const [identityAttested, setIdentityAttested] = useState(false);
  const searchController = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);
  const signatureStateController = useRef<AbortController | null>(null);
  const evidenceInput = useRef<HTMLInputElement | null>(null);
  const signatureReasonInput = useRef<HTMLInputElement | null>(null);
  const redirectPhoneInput = useRef<HTMLInputElement | null>(null);
  const submitting = useRef(false);
  const wasActive = useRef(active);
  const operationKeys = useRef<{ contact: string | null; signature: string | null }>({ contact: null, signature: null });
  const redirectionRequest = useRef<{ intent: string; key: string } | null>(null);
  const imeiKeys = useRef<{ request: string | null; confirm: string | null }>({ request: null, confirm: null });
  const identityRequest = useRef<{ key: string; fingerprint: string } | null>(null);
  const [aucoBusy, setAucoBusy] = useState(false);
  const [toolBusy,setToolBusy] = useState(false);
  const [childNeedsCheck,setChildNeedsCheck] = useState(false);
  const [selection,setSelection] = useState<{scope:string; key:AucoTool}|null>(null);
  const [diagnosticRead, setDiagnosticRead] = useState<AbortSignal | null>(null);
  const diagnosticReadController = useRef<AbortSignal | null>(null);
  const [aucoRecheck, setAucoRecheck] = useState<{ id: number; signal: AbortSignal; uncertain: boolean } | null>(null);
  const [manualFaceChecked, setManualFaceChecked] = useState<{ id: number; signal: AbortSignal; updated?: string | null } | null>(null);
  const [aucoOfferRevision, setAucoOfferRevision] = useState(0);
  const [contactMismatch, setContactMismatch] = useState<{
    id: number; processUuid: string | null; signal: AbortSignal; detail: string; updated?: string | null;
  } | null>(null);
  const [withdrawn,setWithdrawn]=useState("");
  const [withdrawalHold,setWithdrawalHold]=useState<number|null>(null);
  const busy = aucoBusy || toolBusy ? "auco" : operation;
  const diagnoseDraft = showAucoDraft;
  const diagnosticScope = diagnoseDraft ? JSON.stringify([
    detail.id, detail.signature.processUuid, detail.signature.rawStatus, detail.signature.aucoIssue, detail.updatedAt,
    detail.signature.aucoUpdatedAt, detail.signature.withdrawalPending,
  ]) : null;
  const diagnostic = useAucoDiagnostic(diagnoseDraft ? detail.id : null, diagnosticScope);
  const control = diagnostic.data?.control;
  const withdrawalInReview = showAucoDraft && withdrawalHold === detail.id;
  const paused = Boolean(aucoDraft && (detail.signature.withdrawalPending || control?.paused));
  const aucoDocument = showAucoDraft && (control?.hasDocument ?? (detail.signature.aucoStage === "SIGNATURE" || detail.signature.rawStatus === "SIGN_PENDING"));
  const manualFace = showAucoDraft && !aucoDocument && detail.signature.aucoIssue === "MANUAL_FACE";
  const confirmedContactMismatch = showAucoDraft && !aucoDocument && !paused &&
    detail.signature.rawStatus==="REVIEW" && !["INVALIDATION","ALERT"].includes(detail.signature.aucoIssue??"") &&
    (diagnostic.data?.code==="AUCO_FACE_CONTACT_MISMATCH" || Boolean(contactMismatch && !contactMismatch.signal.aborted &&
      ["FACE_REVIEW","FACE_PROOF_REVIEW","NAME_REVIEW","PROVIDER_DATA_REVIEW"].includes(diagnostic.data?.code??"") &&
      contactMismatch.updated === detail.signature.aucoUpdatedAt &&
      contactMismatch.id === detail.id && contactMismatch.processUuid === detail.signature.processUuid));
  const displayedDiagnosis: AucoDiagnostic | null = confirmedContactMismatch && contactMismatch && diagnostic.data?.code!=="AUCO_FACE_CONTACT_MISMATCH" ? {
    code: "AUCO_FACE_CONTACT_MISMATCH", title: "AUCO reporta otro WhatsApp",
    detail: contactMismatch.detail, action: "support",
  } : diagnostic.data;
  const candidates = control && displayedDiagnosis && !paused && !withdrawalInReview && detail?.signature.status!=="SIGNED"
    ? planAucoOperations(control,displayedDiagnosis.code,Boolean(manualFaceChecked && manualFaceChecked.id===detail?.id &&
      manualFaceChecked.updated===detail?.signature.aucoUpdatedAt && !manualFaceChecked.signal.aborted))
    : null;
  const toolScope = diagnosticScope+"-"+control?.revision+"-"+aucoOfferRevision+"-"+displayedDiagnosis?.code;
  const liveScope=candidates && (candidates.check || candidates.tools.length>0) ? toolScope : null;
  const {preview,loading:previewLoading}=useAucoPreview(control,diagnostic.data?.code,liveScope);
  const allowedTools=candidates && control && preview ? toolsForAucoPreview(candidates,control,preview) : [];
  const plan=candidates && {...candidates,tools:(preview?.tools??[]).filter(key=>
    allowedTools.includes(key) || (control?.central && allowedTools.includes("manual") && key==="guardian"))};
  const contactRequired=preview?.contact==="DIFFERENT" && plan?.tools.includes("contact");
  const waitingForCustomer=preview?.status==="INPROGRESS" && preview.attempts===0 && diagnostic.data?.code==="FACE_PENDING";
  const canRecheckAuco = showAucoDraft && !!plan?.check && !previewLoading && !contactRequired && !waitingForCustomer &&
    preview?.status!=="SIGN_RECORDED" && !(preview?.status==="FINISH" && plan.tools.includes("email"));
  const currentRecheck = showAucoDraft && aucoRecheck?.id===detail.id && !aucoRecheck.signal.aborted ? aucoRecheck : null;
  const diagnosticUncertain = Boolean(currentRecheck?.uncertain || childNeedsCheck);
  const recommendedAucoAction = diagnosticUncertain || busy || currentRecheck ? null : displayedDiagnosis?.action;
  const currentPreview=preview && plan ? {...preview,tools:plan.tools} : null;
  const guidance=currentPreview && control ? liveGuidance(currentPreview,control) : null;
  const liveStatus=preview && !["LOCAL","UNKNOWN"].includes(preview.status) ? preview.status : null;
  const liveTone=liveStatus && (["APPROVED","VALIDATED","FINISH","SIGN_RECORDED"].includes(liveStatus) ? "positive" :
    ["INVALIDATED","REJECTED","BLOCKED","SIGN_BLOCKED"].includes(liveStatus) ? "danger" : "warning");
  const hasCaptures=control && !control.hasDocument && ["FACE_PENDING","FACE_APPROVED","REVIEW","BLOCKED"].includes(control.phase) &&
    control.reservations>0 && !previewLoading && preview?.contact!=="DIFFERENT" && preview?.attempts!==0;
  const activeTool = selection?.scope===toolScope && plan?.tools.includes(selection.key) ? selection.key : null;
  const toolDisabled = Boolean(aucoBusy || operation || confirmation || currentRecheck || diagnosticRead && !diagnosticRead.aborted);
  const controlsDisabled = Boolean(toolDisabled || toolBusy || childNeedsCheck);
  async function afterAucoAction(signal:AbortSignal,message?:string) {
    if (!selected || signal.aborted) return;
    if (message) setNotice(message);
    setActionError("");
    await refreshDetail(selected,signal);
    if (!signal.aborted) {
      setSelection(null);
      setAucoOfferRevision(value=>value+1);
      diagnostic.reload();
    }
  }

  useEffect(() => () => {
    searchController.current?.abort();
    detailController.current?.abort();
    signatureStateController.current?.abort();
  }, []);

  useEffect(() => {
    if (selected || !initialQuery.trim()) return;
    setQuery(initialQuery.trim());
  }, [initialQuery, selected]);

  // Contextual links select the exact request, even when the client has several credits.
  useEffect(() => {
    if (!initialCase || !active) return;
    searchController.current?.abort();
    setSearching(false);
    setResults([]);
    setSearched(false);
    setSelection(null);
    setWithdrawn("");
    setContactMismatch(null);
    setManualFaceChecked(null);
    signatureStateController.current?.abort();
    const controller = new AbortController();
    detailController.current?.abort();
    detailController.current = controller;
    setSelected(null);
    setDetail(null);
    setDetailError("");
    setActionError("");
    setNotice("");
    setLoadingDetail(true);
    setSearchError("");
    void jsonRequest<DetailResult>(casePath(initialCase), { signal: controller.signal },
      "No fue posible abrir la solicitud seleccionada.")
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.item.id !== initialCase.id || result.item.kind !== initialCase.kind) throw new Error("El expediente no corresponde a la solicitud seleccionada.");
        setSelected(result.item);
        setDetail(result.item);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setSearchError(error instanceof Error ? error.message : "No fue posible abrir la solicitud.");
      })
      .finally(() => { if (!controller.signal.aborted) setLoadingDetail(false); });
    return () => controller.abort();
  }, [initialCase, active]);

  useEffect(() => {
    const returnedToDetail = active && !wasActive.current;
    wasActive.current = active;
    if (!returnedToDetail || !selected || !detail) return;
    const target = selected;
    const controller = new AbortController();
    void refreshDetail(target,controller.signal)
      .catch(() => {
        if (!controller.signal.aborted) setActionError("No fue posible actualizar el estado. Busca nuevamente el crédito.");
      });
    return () => controller.abort();
  }, [active, selected, detail]);

  useEffect(() => {
    if (preparingSignature) signatureReasonInput.current?.focus();
  }, [preparingSignature]);

  useEffect(() => {
    if (redirectingSignature) redirectPhoneInput.current?.focus();
  }, [redirectingSignature]);

  useEffect(() => {
    setContactPhone(detail?.signature.sentPhone || detail?.phone || "");
    setContactEmail(detail?.signature.sentEmail || detail?.email || "");
    setEditingContact(false);
    setContactReason("");
  }, [detail?.id, detail?.kind, detail?.signature.sentPhone, detail?.signature.sentEmail, detail?.phone, detail?.email]);

  useEffect(() => {
    setRedirectingSignature(false);
    setRedirectPhone("");
    setRedirectEmail("");
    setRedirectReason("");
    redirectionRequest.current = null;
  }, [detail?.id, detail?.kind, detail?.signature.processUuid]);

  useEffect(() => {
    setIdentityInfo(null);
    setIdentityReason("");
    setIdentityAttested(false);
    if (!active || aucoDraft || detail?.kind !== "DRAFT" || detail.signature.status !== "SIGNED") return;
    const controller = new AbortController();
    void jsonRequest<IdentityCorrectionInfo>(`/api/creditos/borradores/${detail.id}/corregir-identidad`,
      { signal: controller.signal }, "No fue posible comprobar la corrección de identidad.")
      .then(result => {
        if (controller.signal.aborted || !result.canCorrect) return;
        setIdentityInfo(result);
        setIdentityFirstNames(result.clientePrimerNombre || "");
        setIdentitySecondSurname(result.clienteSegundoApellido || "");
        setIdentityEvidenceType(result.availableEvidenceTypes[0] || "");
      })
      .catch(() => { /* La ruta solo expone la operación a un administrador autorizado. */ });
    return () => controller.abort();
  }, [active, aucoDraft, detail?.id, detail?.kind, detail?.signature.status, detail?.signature.processUuid]);

  useEffect(() => {
    if (!active || (activePanel !== "signature" && !showAucoDraft) ||
        (detail?.signature.status !== "PENDING" && (!showAucoDraft || detail?.signature.status!=="TECHNICAL_ERROR")) ||
        (showAucoDraft && (busy || currentRecheck || childNeedsCheck)) || !selected ||
        selected.id !== detail?.id || selected.kind !== detail?.kind) return;
    const target = selected;
    let closed = false;
    let inFlight = false;
    let controller: AbortController | null = null;
    const poll = async () => {
      if (closed || inFlight || document.hidden || submitting.current) return;
      inFlight = true;
      controller = new AbortController();
      try {
        const result = await jsonRequest<DetailResult>(casePath(target), { signal: controller.signal },
          "No fue posible actualizar el estado de la firma.");
        if (closed || submitting.current || result.item.id!==target.id || result.item.kind!==target.kind) return;
        setDetail(current => current?.id === target.id && current.kind === target.kind ? result.item : current);
        if (result.item.signature.status === "SIGNED") {
          if (showAucoDraft) setActionError("");
          setNotice("Firma aprobada. El estado del expediente se actualizó.");
        }
      } catch (error) {
        if (!closed && !submitting.current && showAucoDraft && error instanceof ApiRequestError && error.status === 404) {
          setDetail(null);
          setSelected(null);
          setDetailError("El expediente ya no está disponible en Gestionar firma. Consulta su estado en Solicitudes.");
        }
      } finally {
        inFlight = false;
        controller = null;
      }
    };
    const onVisible = () => { if (!document.hidden) void poll(); };
    const interval = window.setInterval(() => void poll(), 15_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      controller?.abort();
    };
  }, [active, activePanel, showAucoDraft, childNeedsCheck, busy, currentRecheck, detail?.id, detail?.kind, detail?.signature.status, selected]);

  async function loadDetail(item: OperationalCaseSummary) {
    signatureStateController.current?.abort();
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setSelection(null);
    setWithdrawn("");
    setContactMismatch(null);
    setManualFaceChecked(null);
    setSelected(item);
    setDetail(null);
    setActivePanel(null);
    setDetailError("");
    setActionError("");
    setNotice("");
    setNewImei("");
    setReasonPreset("");
    setReason("");
    setEvidence(null);
    setSignatureReason("");
    setPreparingSignature(false);
    setRedirectingSignature(false);
    setRedirectPhone("");
    setRedirectReason("");
    setRejectingRemission(false);
    setRemissionRejectNote("");
    setIdentityInfo(null);
    setIdentityFirstNames("");
    setIdentitySecondSurname("");
    setIdentityReason("");
    setIdentityAttested(false);
    identityRequest.current = null;
    operationKeys.current = { contact: null, signature: null };
    redirectionRequest.current = null;
    imeiKeys.current = { request: null, confirm: null };
    setLoadingDetail(true);
    try {
      const result = await jsonRequest<DetailResult>(casePath(item), { signal: controller.signal }, "No fue posible cargar el crédito.");
      if (controller.signal.aborted) return;
      if (result.item?.id !== item.id || result.item.kind !== item.kind) throw new Error("La respuesta no corresponde al expediente elegido.");
      setDetail(result.item);
    } catch (error) {
      if (!controller.signal.aborted) setDetailError(error instanceof Error ? error.message : "No fue posible cargar el crédito.");
    } finally {
      if (!controller.signal.aborted) setLoadingDetail(false);
    }
  }

  async function refreshDetail(item: OperationalCaseSummary, signal?: AbortSignal) {
    const result = await jsonRequest<DetailResult>(casePath(item), { signal }, "No fue posible actualizar el crédito.");
    if (result.item.id!==item.id || result.item.kind!==item.kind) throw new Error("El expediente cambió.");
    setDetail(current => !signal?.aborted && current?.id === item.id && current.kind === item.kind ? result.item : current);
    return result.item;
  }

  async function refreshAucoDiagnosis() {
    const signal = detailController.current?.signal;
    if (!diagnoseDraft || !selected || !signal || signal.aborted || busy || diagnosticReadController.current === signal) return;
    diagnosticReadController.current = signal;
    setDiagnosticRead(signal);
    try {
      const item = await refreshDetail(selected, signal);
      if (signal.aborted) return;
      if (!childNeedsCheck && !currentRecheck?.uncertain) setAucoOfferRevision(value => value + 1);
      if (currentRecheck?.uncertain && (item.signature.rawStatus !== detail.signature.rawStatus ||
          item.signature.aucoIssue !== detail.signature.aucoIssue || item.signature.processUuid !== detail.signature.processUuid)) {
        setAucoRecheck(null);
        setActionError("");
      }
    } catch {
      if (!signal.aborted) setActionError("No se pudo actualizar la solicitud. Vuelve a consultar.");
    } finally {
      if (!signal.aborted) diagnostic.reload();
      if (diagnosticReadController.current === signal) {
        diagnosticReadController.current = null;
        setDiagnosticRead(null);
      }
    }
  }

  async function searchCases(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || busy) return;
    setWithdrawn("");
    setSelection(null);
    signatureStateController.current?.abort();
    detailController.current?.abort();
    setLoadingDetail(false);
    const q = query.trim();
    setSearched(true);
    setSelected(null);
    setDetail(null);
    setActivePanel(null);
    setResults([]);
    setSearchError("");
    setDetailError("");
    setActionError("");
    setNotice("");
    setIdentityInfo(null);
    identityRequest.current = null;
    searchController.current?.abort();
    detailController.current?.abort();
    if (!q) {
      setSearchError("Ingresa una cédula, un número de crédito o un IMEI.");
      return;
    }
    const controller = new AbortController();
    searchController.current = controller;
    setSearching(true);
    try {
      const result = await jsonRequest<SearchResult>("/api/aprobaciones/operativo?q=" + encodeURIComponent(q),
        { signal: controller.signal }, "No fue posible buscar los créditos.");
      if (controller.signal.aborted) return;
      setResults(result.items);
      if (result.items.length === 1) void loadDetail(result.items[0]);
    } catch (error) {
      if (!controller.signal.aborted) setSearchError(error instanceof Error ? error.message : "No fue posible buscar los créditos.");
    } finally {
      if (!controller.signal.aborted) setSearching(false);
    }
  }

  function validateImei() {
    if (!detail || !detail.capabilities.canChangeImei) return false;
    if (!/^\d{15}$/.test(newImei)) {
      setActionError("El nuevo IMEI debe tener exactamente 15 dígitos.");
      return false;
    }
    if (newImei === detail.imei) {
      setActionError("El nuevo IMEI debe ser diferente al actual.");
      return false;
    }
    if (reason.trim().length < 5) {
      setActionError("Describe el motivo del cambio en al menos 5 caracteres.");
      return false;
    }
    if (evidence && (evidence.size > 10 * 1024 * 1024 || !["image/jpeg", "image/png", "application/pdf"].includes(evidence.type))) {
      setActionError("La evidencia debe ser JPG, PNG o PDF y pesar máximo 10 MB.");
      return false;
    }
    setActionError("");
    return true;
  }

  function requestImeiChange(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || submitting.current || !validateImei()) return;
    setConfirmation("imei-request");
  }

  async function submitImeiChange(action: "REQUEST" | "CONFIRM") {
    if (!detail || busy || submitting.current || (action === "REQUEST" && !validateImei()) ||
        (action === "CONFIRM" && (!detail.capabilities.canConfirmReplacement || !detail.replacement))) return;
    submitting.current = true;
    setBusy("imei");
    setActionError("");
    setNotice("");
    const target = detail;
    try {
      const body = new FormData();
      body.set("action", action);
      body.set("idempotencyKey", action === "REQUEST"
        ? (imeiKeys.current.request ||= crypto.randomUUID())
        : target.pendingVersion?.status === "PREPARING" || target.pendingVersion?.status === "FAILED_SAFE"
          ? target.pendingVersion.id : (imeiKeys.current.confirm ||= crypto.randomUUID()));
      body.set("confirmed", "true");
      if (action === "CONFIRM") {
        body.set("replacementId", target.replacement!.id);
        if (target.signature.processUuid) body.set("expectedProcessUuid", target.signature.processUuid);
      } else {
        body.set("newImei", newImei);
        body.set("reason", reason.trim());
        body.set("expectedImei", target.imei || "");
        if (target.signature.processUuid) body.set("expectedProcessUuid", target.signature.processUuid);
        if (target.kind === "DRAFT") body.set("expectedEnrollmentReviewId", target.enrollmentReviewId || "");
        if (evidence) body.set("evidence", evidence);
      }
      const result = await jsonRequest<ApiResult>(casePath(target) + "/imei", { method: "POST", body },
        "No fue posible confirmar el cambio de IMEI.");
      const message = result.operation?.message || result.message || (action === "REQUEST" && target.kind === "CREDIT"
        ? "Solicitud registrada. Espera la aprobación del enrolamiento antes de aplicar el IMEI."
        : action === "REQUEST" && target.kind === "DRAFT"
          ? "IMEI actualizado. Consulta el estado de la nueva firma y los controles pendientes."
          : "Cambio aplicado. Consulta el estado actualizado de la firma.");
      if (technicalOperation(result.operation?.status)) setActionError(message);
      else setNotice(message);
      if (action === "REQUEST") imeiKeys.current.request = null;
      else imeiKeys.current.confirm = null;
      setNewImei("");
      setReasonPreset("");
      setReason("");
      setEvidence(null);
      if (evidenceInput.current) evidenceInput.current.value = "";
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "No fue posible confirmar el cambio de IMEI.");
    } finally {
      setConfirmation(null);
      try { await refreshDetail(target); }
      catch { setActionError("Actualiza el crédito para comprobar si el cambio quedó registrado antes de intentar otra vez."); }
      submitting.current = false;
      setBusy(null);
    }
  }

  async function updateContact() {
    if (!detail || busy || submitting.current || !detail.capabilities.canUpdateContact) return;
    const nextPhone = contactPhone.trim();
    const nextEmail = contactEmail.trim();
    const phoneChanged = nextPhone !== (detail.phone || detail.signature.sentPhone || "").trim();
    const emailChanged = nextEmail !== (detail.email || detail.signature.sentEmail || "").trim();
    if (!phoneChanged && !emailChanged) {
      setActionError("Cambia el celular o el correo antes de guardar.");
      return;
    }
    if (phoneChanged && !/^(?:\+?57)?\d{10}$/.test(nextPhone)) {
      setActionError("El celular debe tener 10 dígitos o el prefijo +57.");
      return;
    }
    if (emailChanged && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      setActionError("Ingresa un correo válido.");
      return;
    }
    if (contactReason.trim().length < 5) {
      setActionError("Describe el motivo del cambio de contacto en al menos 5 caracteres.");
      return;
    }
    submitting.current = true;
    setBusy("contact");
    setActionError("");
    setNotice("");
    const target = detail;
    let saved = false;
    try {
      const approvalGuard = await reviewGuard(target);
      const result = await jsonRequest<ApiResult>(casePath(target) + "/contacto", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(phoneChanged ? { phone: nextPhone } : {}),
          ...(emailChanged ? { email: nextEmail } : {}),
          reason: contactReason.trim(), idempotencyKey: operationKeys.current.contact ||= crypto.randomUUID(),
          expectedProcessUuid: target.signature.processUuid, ...approvalGuard }),
      }, "No fue posible actualizar el contacto.");
      setNotice(result.operation?.message || result.message || "Contacto actualizado para el próximo envío.");
      saved = true;
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "No fue posible actualizar el contacto.");
    } finally {
      try {
        await refreshDetail(target);
        if (saved) {
          operationKeys.current.contact = null;
          setEditingContact(false);
          setContactReason("");
        }
      } catch {
        setActionError("No fue posible verificar el contacto actualizado. Busca nuevamente el crédito antes de enviar la firma.");
      }
      submitting.current = false;
      setBusy(null);
    }
  }

  async function revalidateAuco() {
    if (!canRecheckAuco || !currentRecheck || currentRecheck.uncertain || busy || submitting.current ||
        currentRecheck.signal.aborted || currentRecheck.signal !== detailController.current?.signal) return;
    const target = detail;
    const { signal } = currentRecheck;
    submitting.current = true;
    setBusy("auco-recheck");
    setManualFaceChecked(null);
    setContactMismatch(null);
    setActionError("");
    setNotice("");
    try {
      const response = await fetch(`/api/aprobaciones/centro/auco/${target.id}/revalidar`, {
        method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }), signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      });
      const result = await response.json();
      if (signal.aborted) return;
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500 && typeof result?.error === "string" && result.error.trim()) {
          setActionError(result.error);
          setAucoRecheck(null);
          return;
        }
        throw new Error();
      }
      if (typeof result?.state !== "string" || !result.state || typeof result.message !== "string" || !result.message.trim()) {
        throw new Error();
      }
      if (result.identityRejected === true && result.state === "BLOCKED") {
        setAucoRecheck(null);
        setDetail(null);
        setSelected(null);
        setDetailError(result.message);
        return;
      }
      // Read the actual local record once. A lost response must never replay the POST.
      const { item } = await jsonRequest<DetailResult>(casePath(target),
        { signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) }, "No se pudo consultar la solicitud.");
      if (signal.aborted) return;
      if (item?.id !== target.id || item.kind !== "DRAFT" || item.signature.provider !== "AUCO" ||
          item.signature.processUuid !== target.signature.processUuid ||
          (item.signature.rawStatus !== result.state && item.signature.status !== "SIGNED" &&
           !(result.state === "BLOCKED" && item.signature.rawStatus === "REVIEW"))) throw new Error();
      setDetail(item);
      setAucoRecheck(null);
      diagnostic.reload();
      setAucoOfferRevision(value => value + 1);
      if (result.code === "AUCO_FACE_CONTACT_MISMATCH" && item.signature.rawStatus === "REVIEW") {
        setContactMismatch({
          id: item.id, processUuid: item.signature.processUuid ?? null, signal, updated: item.signature.aucoUpdatedAt,
          detail: faceRestartMessage(result.message) || "El WhatsApp usado en la validación de AUCO es distinto al contacto autorizado. Administración Central puede confirmar ese contacto antes del envío del folio.",
        });
      }
      if (manualFace && item.signature.aucoIssue === "MANUAL_FACE" && item.signature.status === "TECHNICAL_ERROR") {
        setManualFaceChecked({ id: target.id, signal, updated: item.signature.aucoUpdatedAt });
      }
      if (item.signature.status === "TECHNICAL_ERROR") setActionError(result.message);
      else setNotice(item.signature.status === "SIGNED" && result.state !== "SIGNED"
        ? "Firma verificada. Actualiza la fábrica para continuar a entrega." : result.message);
    } catch {
      if (!signal.aborted) {
        setAucoRecheck({ ...currentRecheck, uncertain: true });
        setActionError("No se pudo confirmar el resultado. Consulta la solicitud antes de continuar. No repitas el envío.");
      }
    } finally {
      submitting.current = false;
      setBusy(null);
    }
  }

  async function refreshSignatureState() {
    if (!detail || detail.signature.provider === "AUCO" || busy || submitting.current || !detail.signature.processUuid ||
        !["PENDING", "TECHNICAL_ERROR"].includes(detail.signature.status)) return;
    const target = detail;
    const expectedProcessUuid = target.signature.processUuid;
    const controller = new AbortController();
    signatureStateController.current?.abort();
    signatureStateController.current = controller;
    submitting.current = true;
    setBusy("signature-state");
    setActionError("");
    setNotice("");
    try {
      const result = await jsonRequest<DetailResult>(casePath(target) + "/firma/actualizar", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedProcessUuid }),
      }, "No fue posible consultar la firma en FirmaSeguro. El estado anterior se conserva.");
      if (controller.signal.aborted) return;
      if (result.item?.kind !== target.kind || result.item.id !== target.id ||
          result.item.signature.processUuid !== expectedProcessUuid) {
        throw new Error("La firma vigente cambió. Busca nuevamente el crédito antes de continuar.");
      }
      setDetail(current => current?.kind === target.kind && current.id === target.id &&
        current.signature.processUuid === expectedProcessUuid ? result.item : current);
      const message = result.message || (result.item.signature.status === "SIGNED"
        ? "Firma confirmada en FirmaSeguro. El expediente se actualizó."
        : result.item.signature.status === "PENDING"
          ? "FirmaSeguro confirma que el documento sigue pendiente de firma."
          : "La firma sigue requiriendo revisión técnica. El estado no se marcó como firmado.");
      if (result.item.signature.status === "TECHNICAL_ERROR") setActionError(message);
      else setNotice(message);
    } catch (error) {
      if (!controller.signal.aborted) setActionError(error instanceof Error ? error.message :
        "No fue posible consultar la firma en FirmaSeguro. El estado anterior se conserva.");
    } finally {
      if (signatureStateController.current === controller) signatureStateController.current = null;
      submitting.current = false;
      setBusy(null);
    }
  }

  async function sendSignature() {
    if (!detail || busy || submitting.current ||
        !(detail.capabilities.canSendSignature || detail.capabilities.canResendSignature)) return;
    const firstSend = detail.capabilities.canSendSignature;
    if (signatureReason.trim().length < 5) {
      setActionError("Describe el motivo del envío en al menos 5 caracteres.");
      return;
    }
    submitting.current = true;
    setBusy("signature");
    setActionError("");
    setNotice("");
    const target = detail;
    let accepted = false;
    try {
      const approvalGuard = await reviewGuard(target);
      const result = await jsonRequest<ApiResult>(casePath(target) + "/firma", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: signatureReason.trim(), idempotencyKey: operationKeys.current.signature ||= crypto.randomUUID(),
          expectedProcessUuid: target.signature.processUuid, confirmed: true, ...approvalGuard }),
      }, firstSend ? "No fue posible enviar la firma." : "No fue posible confirmar el reenvío de firma.");
      const message = result.operation?.message || result.message || "Solicitud de firma registrada. Consulta el estado actualizado.";
      // FAILED_SAFE is terminal and confirms no dispatch; an explicit retry needs a fresh ledger operation.
      if (result.operation?.status === "FAILED_SAFE") operationKeys.current.signature = null;
      if (technicalOperation(result.operation?.status)) setActionError(message);
      else {
        setNotice(message);
        accepted = true;
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "No fue posible enviar la firma.");
    } finally {
      setConfirmation(null);
      try {
        const updated = await refreshDetail(target);
        if (accepted && updated.signature.status !== "NOT_SENT") {
          operationKeys.current.signature = null;
          setPreparingSignature(false);
          setSignatureReason("");
        }
      } catch {
        setActionError("No fue posible verificar el envío. Busca nuevamente el crédito antes de intentar de nuevo.");
      }
      submitting.current = false;
      setBusy(null);
    }
  }

  async function redirectPendingSignature() {
    if (!detail || busy || submitting.current) return;
    if (!detail.capabilities.canRedirectPendingSignature) {
      setConfirmation(null);
      setRedirectingSignature(false);
      setActionError("La firma cambió de estado. Actualiza el caso antes de intentar otro reenvío.");
      return;
    }
    const nextPhone = colombianPhone(redirectPhone);
    const nextEmail = redirectEmail.trim().toLowerCase();
    const motive = redirectReason.trim();
    if (!/^3\d{9}$/.test(nextPhone)) {
      setActionError("Ingresa un celular colombiano válido de 10 dígitos.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      setActionError("Ingresa un correo válido para el destinatario.");
      return;
    }
    if (motive.length < 5) {
      setActionError("Describe el motivo del reenvío en al menos 5 caracteres.");
      return;
    }
    const processUuid = detail.signature.processUuid;
    if (!processUuid) {
      setActionError("La firma pendiente cambió. Actualiza el caso antes de continuar.");
      return;
    }
    const intent = [detail.kind, detail.id, processUuid, nextPhone, nextEmail, motive].join(":");
    const pending = detail.pendingRecipientDelivery;
    if (pending && (pending.processUuid !== processUuid || !pending.retryable ||
        colombianPhone(pending.phone) !== nextPhone || (pending.email || "").toLowerCase() !== nextEmail || pending.reason !== motive)) {
      setActionError("Hay un reenvío por verificar. Conserva su contacto y motivo para continuar con la misma operación.");
      return;
    }
    const request = redirectionRequest.current?.intent === intent
      ? redirectionRequest.current
      : { intent, key: pending?.id || crypto.randomUUID() };
    redirectionRequest.current = request;
    submitting.current = true;
    setBusy("signature");
    setActionError("");
    setNotice("");
    const target = detail;
    let accepted = false;
    let failedSafely = false;
    try {
      const result = await jsonRequest<ApiResult>(casePath(target) + "/firma/redireccion", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: nextPhone, email: nextEmail, reason: motive, idempotencyKey: request.key,
          expectedProcessUuid: processUuid, confirmed: true }),
      }, "No fue posible cambiar el número y reenviar la firma.");
      const message = result.operation?.message || result.message ||
        (pending && pending.transport !== "PORTAL"
          ? "FirmaSeguro aceptó la solicitud de reenvío por correo. La entrega y el envío por WhatsApp no están confirmados."
          : "Se solicitó el reenvío desde el portal de FirmaSeguro. El canal y la entrega al destinatario no están confirmados.");
      failedSafely = result.operation?.status === "FAILED_SAFE";
      if (result.operation?.status !== "RESENT" || result.operation.processUuid !== processUuid) setActionError(message);
      else {
        setNotice(message);
        accepted = true;
      }
    } catch (error) {
      failedSafely = error instanceof ApiRequestError && [
        "DRAFT_DISPATCH_DOCUMENT_INVALID",
        "DRAFT_DISPATCH_PREPARATION_FAILED",
        "DRAFT_DISPATCH_TERMS_CHANGED",
        "DRAFT_DISPATCH_CHANGED",
      ].includes(error.code || "");
      setActionError(error instanceof Error ? error.message : "No fue posible cambiar el número y reenviar la firma.");
    } finally {
      setConfirmation(null);
      try {
        const updated = await refreshDetail(target);
        if (accepted && updated.signature.processUuid === processUuid &&
            colombianPhone(updated.signature.sentPhone) === nextPhone && updated.signature.sentEmail?.toLowerCase() === nextEmail) {
          redirectionRequest.current = null;
          setRedirectingSignature(false);
          setRedirectPhone("");
          setRedirectEmail("");
          setRedirectReason("");
        } else if (accepted) {
          setNotice("");
          setActionError("No fue posible comprobar el reenvío del mismo documento. Actualiza el crédito antes de intentarlo otra vez.");
        } else if (failedSafely && updated.signature.processUuid === processUuid &&
            updated.capabilities.canRedirectPendingSignature) {
          redirectionRequest.current = null;
        }
      } catch {
        if (accepted) setNotice("");
        setActionError("No fue posible verificar el reenvío. Busca nuevamente el crédito antes de intentarlo otra vez.");
      }
      submitting.current = false;
      setBusy(null);
    }
  }

  async function reviewRemission(action: "VERIFY" | "REJECT") {
    const replacementId = detail?.replacement?.id;
    if (!detail || detail.kind !== "CREDIT" || !replacementId ||
        detail.remission?.status !== "PENDING_REVIEW" || busy || submitting.current) return;
    const note = remissionRejectNote.trim();
    if (action === "REJECT" && (note.length < 5 || note.length > 500)) {
      setActionError("Explica por qué se necesita otra foto de remisión en 5 a 500 caracteres.");
      return;
    }
    submitting.current = true;
    setBusy("remission");
    setActionError("");
    setNotice("");
    const target = detail;
    try {
      await jsonRequest<ApiResult>(casePath(target) + "/remision", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ replacementId, action, ...(action === "REJECT" ? { note } : {}) }),
      }, "No fue posible revisar la remisión.");
      setNotice(action === "VERIFY" ? "Remisión verificada. Continúa cuando el enrolamiento del nuevo equipo esté aprobado." :
        "Se solicitó al aliado una nueva foto firmada de la remisión.");
      setRejectingRemission(false);
      setRemissionRejectNote("");
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "No fue posible revisar la remisión.");
    } finally {
      setConfirmation(null);
      try { await refreshDetail(target); }
      catch { setActionError("Actualiza el crédito para comprobar el estado de la remisión antes de intentarlo otra vez."); }
      submitting.current = false;
      setBusy(null);
    }
  }

  async function correctIdentity() {
    if (!detail || detail.kind !== "DRAFT" || detail.signature.status !== "SIGNED" ||
        !identityInfo?.canCorrect || identityInfo.draftId !== detail.id ||
        identityInfo.expectedProcessUuid !== detail.signature.processUuid || busy || submitting.current) return;
    const firstNames = identityFirstNames.trim().replace(/\s+/g, " ");
    const secondSurname = identitySecondSurname.trim().replace(/\s+/g, " ");
    const reason = identityReason.trim();
    if (firstNames.length < 2 || (secondSurname.length > 0 && secondSurname.length < 2) || reason.length < 5 ||
        !identityInfo.availableEvidenceTypes.includes(identityEvidenceType as "VERIFF" | "CEDULA") || !identityAttested) {
      setActionError("Completa los nombres, motivo y verificación del documento antes de continuar.");
      return;
    }
    submitting.current = true;
    setBusy("identity");
    setActionError("");
    setNotice("");
    const target = detail;
    let saved = false;
    try {
      const requestFields = {
        expectedProcessUuid: identityInfo.expectedProcessUuid,
        expectedCurrentName: identityInfo.clienteNombre,
        firstNames, secondSurname, reason,
        evidenceType: identityEvidenceType, attestation: true,
      };
      const fingerprint = JSON.stringify(requestFields);
      if (identityRequest.current?.fingerprint !== fingerprint) {
        identityRequest.current = { key: crypto.randomUUID(), fingerprint };
      }
      const result = await jsonRequest<IdentityCorrectionResult>(`/api/creditos/borradores/${target.id}/corregir-identidad`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...requestFields,
          idempotencyKey: identityRequest.current.key,
        }),
      }, "No fue posible corregir la identidad.");
      if (!result.requiresNewSignature) throw new Error("No se pudo confirmar que el contrato corregido requiera una nueva firma.");
      saved = true;
      setNotice(`Identidad corregida a ${result.clienteNombre}. Revisa el contacto y solicita una nueva firma. La remisión se habilitará cuando el proveedor confirme el contrato nuevo.`);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "No fue posible corregir la identidad.");
    } finally {
      setConfirmation(null);
      try {
        await refreshDetail(target);
        if (saved) {
          identityRequest.current = null;
          setIdentityInfo(null);
          setActivePanel("signature");
        }
      } catch {
        setActionError("No fue posible verificar la corrección. Busca nuevamente el crédito antes de continuar.");
      }
      submitting.current = false;
      setBusy(null);
    }
  }

  function togglePanel(panel: Exclude<ActivePanel, null>) {
    const next = activePanel === panel ? null : panel;
    setActionError("");
    if (next === "signature" && selected && detail && selected.id === detail.id && selected.kind === detail.kind) {
      void refreshDetail(selected).catch(() => setActionError("No fue posible actualizar la firma. Busca nuevamente el crédito."));
    }
    if (next === "imei" && detail?.kind === "CREDIT" && !reasonPreset) {
      setReasonPreset("Garantía");
      setReason("Garantía");
    }
    if (next !== "signature") {
      setEditingContact(false);
      setPreparingSignature(false);
      setRedirectingSignature(false);
      setContactReason("");
      setSignatureReason("");
      setRedirectPhone("");
      setRedirectReason("");
      setContactPhone(detail?.signature.sentPhone || detail?.phone || "");
      setContactEmail(detail?.signature.sentEmail || detail?.email || "");
    }
    setActivePanel(next);
  }

  const signature = detail?.signature;
  const aucoCredit = detail?.kind === "CREDIT" && signature?.provider === "AUCO";
  const signatureHeading = signature?.provider === "AUCO" ? "AUCO"
    : signature?.status === "SIGNED" ? "Firma histórica" : "FirmaSeguro";
  const signatureTone = signature?.status === "SIGNED" ? "positive" : signature?.status === "TECHNICAL_ERROR" ? "danger" : "warning";
  const canSendSignature = Boolean(detail?.capabilities.canSendSignature);
  const canResendSignature = Boolean(detail?.capabilities.canResendSignature);
  const canManageSignature = canSendSignature || canResendSignature;
  const canRefreshSignature = Boolean(signature?.provider !== "AUCO" && signature?.processUuid &&
    (signature.status === "PENDING" || signature.status === "TECHNICAL_ERROR"));
  const canRedirectPendingSignature = Boolean(detail?.capabilities.canRedirectPendingSignature);
  const pendingRedirectBlockReason = detail?.kind === "DRAFT" &&
    (signature?.status === "PENDING" || signature?.status === "TECHNICAL_ERROR") &&
    !canRedirectPendingSignature ? detail.capabilities.pendingSignatureRedirectReason : null;
  const signatureActionLabel = canSendSignature ? "Enviar firma" : "Reenviar firma";
  const signatureActionNoun = canSendSignature ? "envío" : "reenvío";
  const canSubmitImei = Boolean(detail?.capabilities.canChangeImei && !busy && /^\d{15}$/.test(newImei) && newImei !== detail?.imei && reason.trim().length >= 5);
  const normalizedRedirectPhone = colombianPhone(redirectPhone);
  const pendingDelivery = detail?.pendingRecipientDelivery;
  const redirectionUsesPortal = !pendingDelivery || pendingDelivery.transport === "PORTAL";
  const redirectionActionLabel = pendingDelivery
    ? redirectionUsesPortal ? "Completar reenvío desde el portal" : "Completar reenvío por correo"
    : "Actualizar celular y reenviar firma";
  const deliveryLocked = Boolean(pendingDelivery);
  const canSubmitRedirection = Boolean(canRedirectPendingSignature && !busy && /^3\d{9}$/.test(normalizedRedirectPhone) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(redirectEmail.trim()) && redirectReason.trim().length >= 5 &&
    (!pendingDelivery || pendingDelivery.retryable));
  const imeiRequestLabel = detail?.kind === "CREDIT" ? "Solicitar cambio y nueva remisión" :
    detail?.capabilities.canDispatchSignatureWithImei ? "Guardar cambio y enviar nueva firma" : "Guardar cambio de IMEI";
  const canCorrectIdentity = Boolean(!aucoDraft && detail?.kind === "DRAFT" && detail.signature.status === "SIGNED" &&
    identityInfo?.canCorrect && identityInfo.draftId === detail.id &&
    identityInfo.expectedProcessUuid === detail.signature.processUuid);
  const correctedName = identityInfo ? [identityFirstNames.trim(), identityInfo.clientePrimerApellido.trim(),
    identitySecondSurname.trim()].filter(Boolean).join(" ").replace(/\s+/g, " ") : "";
  const identityChanged = Boolean(identityInfo && correctedName.toLocaleUpperCase("es-CO") !==
    identityInfo.clienteNombre.trim().replace(/\s+/g, " ").toLocaleUpperCase("es-CO"));
  const canSubmitIdentity = canCorrectIdentity && identityChanged && identityFirstNames.trim().length >= 2 &&
    (identitySecondSurname.trim().length === 0 || identitySecondSurname.trim().length >= 2) && identityReason.trim().length >= 5 &&
    identityInfo!.availableEvidenceTypes.includes(identityEvidenceType as "VERIFF" | "CEDULA") && identityAttested && !busy;

  const focusedHeading = mode === "imei"
    ? {
        title: "Cambio de IMEI",
        description: "Busca el crédito por cédula, número o IMEI para revisar el equipo y gestionar el cambio autorizado.",
      }
    : mode === "signature"
      ? {
          title: "Gestionar firma",
          description: undefined,
        }
      : null;

  const compact=mode==="signature" && showAucoDraft;
  const signed=signature?.status==="SIGNED";
  const identityDone=control?.identity==="RECORDED" || signed;
  const liveIdentity=liveStatus && !aucoDocument;
  const liveSignature=liveStatus && aucoDocument;
  const primaryTool=plan?.tools.find(key=>["contact","manual","portal","surname","guardian","email","initial","remind","reactivate"].includes(key) ||
    (key==="capture" && waitingForCustomer));
  const pendingCheck=diagnostic.loading || previewLoading || Boolean(diagnosticRead && !diagnosticRead.aborted);
  return <main className={mode==="signature" ? styles.aucoRoot : styles.root}>
    {focusedHeading ? <PageHeader eyebrow={mode==="signature"?"Aprobaciones":"Gestión operativa"} title={focusedHeading.title} description={focusedHeading.description}
      actions={mode==="signature" && (initialCase || searched || withdrawn) && !busy &&
        <a className="fp-ui-button is-ghost" href="/dashboard/aprobaciones/firma-seguro">Volver a incidencias de AUCO</a>} /> : null}
    <form className={styles.search} onSubmit={searchCases} role="search">
      <label htmlFor="approval-operations-search" className="sr-only">Buscar por cédula, número de crédito o IMEI</label>
      <Search size={20} aria-hidden="true" />
      <Input id="approval-operations-search" type="search" autoComplete="off" maxLength={100}
        placeholder="Buscar por cédula, crédito o IMEI" value={query} onChange={event => setQuery(event.target.value)}
        disabled={Boolean(busy)} />
      <Button variant="ghost" type="submit" disabled={Boolean(busy) || searching}>{searching ? "Buscando..." : "Buscar"}</Button>
    </form>
    {withdrawn && <p className={styles.notice} role="status">{withdrawn}</p>}
    {searchError ? <p className={styles.error} role="alert">{searchError}</p> : null}
    {searching ? <LoadingState label="Buscando créditos..." /> : null}
    {searched && !withdrawn && !searching && !searchError && !results.length ? <EmptyCreditWorkspace notFound /> : null}
    {results.length > 1 ? <section className={styles.results} aria-label="Resultados de búsqueda">
      <h2>Selecciona una solicitud o un crédito</h2>
      <ul>{results.map(item => <li key={item.kind + ":" + item.id}>
        <button type="button" className={styles.result} onClick={() => void loadDetail(item)} disabled={Boolean(busy)}
          aria-current={selected?.id === item.id && selected.kind === item.kind ? "true" : undefined}>
          <span><strong>{visible(item.clientName)}</strong><small>{visible(item.document)} · {visible(item.equipment)}</small></span>
          <span>{item.kind === "DRAFT" ? "Solicitud" : "Crédito"} {visible(item.number)} <Badge tone={creditTone(item.status)}>{creditStatusLabel(visible(item.status))}</Badge></span>
        </button>
      </li>)}</ul>
    </section> : null}
    {loadingDetail ? <LoadingState label="Cargando detalle del crédito..." /> : null}
    {detailError ? <div className={styles.error} role="alert">{detailError}{selected ? <Button variant="secondary" onClick={() => void loadDetail(selected)}>Reintentar</Button> : null}</div> : null}
    {mode==="signature" && active && !detail && !searching && !loadingDetail && !results.length && !searchError && !initialQuery && !initialCase && !searched
      ? <AucoInbox /> : !initialCase && !searched && !searching && mode!=="signature" ? <EmptyCreditWorkspace /> : null}
    {detail ? <>
      {notice ? <p className={styles.notice} role="status"><CheckCircle2 size={19} aria-hidden="true" />{notice}</p> : null}
      {actionError ? <p className={styles.error} role="alert">{actionError}</p> : null}
      <div className={compact ? styles.aucoColumns : styles.columns}>
        <div className={compact ? styles.aucoSide : "min-w-0 space-y-6"}><CaseSummary detail={detail} compact={compact} />
          {showAucoDraft && <AucoHistory key={detail.id} draftId={detail.id} refreshKey={diagnosticScope+"-"+aucoOfferRevision} />}
          {detail.kind === "CREDIT" ? <CreditWelcomeVoiceResult key={`welcome-voice:${detail.id}`} creditId={detail.id} /> : null}</div>
        <section className={styles.operationWorkspace} aria-label="Gestiones del crédito">
          <div className={styles.operationActions} role="group" aria-label="Gestiones disponibles">
            {mode !== "signature" ? <Button variant="secondary" className={`${styles.operationAction} ${activePanel === "imei" ? styles.operationActionActive : ""}`}
              onClick={() => togglePanel("imei")} aria-expanded={activePanel === "imei"} aria-controls={activePanel === "imei" ? "approval-imei-panel" : undefined} disabled={Boolean(busy)}>
              <Smartphone size={20} aria-hidden="true" />Cambio de IMEI
            </Button> : null}
            {mode !== "imei" && !aucoCredit && (!aucoDraft || mode === "all") ? <Button variant="secondary" className={`${styles.operationAction} ${activePanel === "signature" ? styles.operationActionActive : ""}`}
              onClick={() => togglePanel("signature")} aria-expanded={activePanel === "signature"} aria-controls={activePanel === "signature" ? "approval-signature-panel" : undefined} disabled={Boolean(busy)}>
              <FilePenLine size={20} aria-hidden="true" />{signatureHeading}
            </Button> : null}
            {mode === "all" && canCorrectIdentity ? <Button variant="secondary"
              className={`${styles.operationAction} ${styles.identityAction} ${activePanel === "identity" ? styles.operationActionActive : ""}`}
              onClick={() => togglePanel("identity")} aria-expanded={activePanel === "identity"}
              aria-controls={activePanel === "identity" ? "approval-identity-panel" : undefined} disabled={Boolean(busy)}>
              <ShieldCheck size={20} aria-hidden="true" />Corregir identidad
            </Button> : null}
          </div>
        {activePanel === "identity" && canCorrectIdentity && identityInfo ? <Card id="approval-identity-panel" className={styles.identity}>
          <header className={styles.sectionHeading}>
            <span className={styles.sectionIcon}><ShieldCheck size={22} aria-hidden="true" /></span>
            <div><h2>Corrección de identidad</h2><p>Comprueba la cédula antes de corregir la solicitud firmada. El primer apellido verificado permanece fijo.</p></div>
          </header>
          <dl className={styles.identityCurrent}>
            <div><dt>Nombre en el contrato firmado</dt><dd>{identityInfo.clienteNombre}</dd></div>
            <div><dt>Documento</dt><dd>{identityInfo.clienteDocumento}</dd></div>
          </dl>
          <form className={styles.identityForm} onSubmit={event => {
            event.preventDefault();
            if (canSubmitIdentity) { setActionError(""); setConfirmation("identity"); }
          }}>
            <div className={styles.identityNames}>
              <div><label htmlFor="approval-identity-first-names">Nombres correctos</label><Input id="approval-identity-first-names"
                autoComplete="off" minLength={2} maxLength={120} required value={identityFirstNames}
                onChange={event => setIdentityFirstNames(event.target.value)} disabled={Boolean(busy)} /></div>
              <div><label htmlFor="approval-identity-first-surname">Primer apellido verificado</label><Input id="approval-identity-first-surname"
                value={identityInfo.clientePrimerApellido} readOnly /></div>
              <div><label htmlFor="approval-identity-second-surname">Segundo apellido correcto <span className={styles.muted}>(si aplica)</span></label><Input id="approval-identity-second-surname"
                autoComplete="off" minLength={2} maxLength={80} value={identitySecondSurname}
                onChange={event => setIdentitySecondSurname(event.target.value)} disabled={Boolean(busy)} /></div>
            </div>
            <div><label htmlFor="approval-identity-source">Fuente de verificación</label><Select id="approval-identity-source"
              required value={identityEvidenceType} onChange={event => setIdentityEvidenceType(event.target.value as "VERIFF" | "CEDULA")}
              disabled={Boolean(busy)}>
              <option value="">Selecciona una fuente</option>
              {identityInfo.availableEvidenceTypes.includes("VERIFF") ? <option value="VERIFF">Identidad aprobada en Veriff</option> : null}
              {identityInfo.availableEvidenceTypes.includes("CEDULA") ? <option value="CEDULA">Cédula capturada en el expediente</option> : null}
            </Select></div>
            <div><label htmlFor="approval-identity-reason">Motivo de la corrección</label><Input id="approval-identity-reason"
              minLength={5} maxLength={500} required value={identityReason} onChange={event => setIdentityReason(event.target.value)}
              disabled={Boolean(busy)} placeholder="Explica la diferencia entre el documento y el contrato" /></div>
            <p className={styles.identityPreview}>Nombre que figurará en la nueva solicitud y remisión: <strong>{correctedName}</strong></p>
            <label className={styles.identityAttestation} htmlFor="approval-identity-attestation">
              <input id="approval-identity-attestation" type="checkbox" checked={identityAttested}
                onChange={event => setIdentityAttested(event.target.checked)} disabled={Boolean(busy)} required />
              <span>Verifiqué que la cédula y el nombre corresponden al mismo cliente.</span>
            </label>
            <p className={styles.muted}>El contrato firmado actual quedará en el historial. Tendrás que enviar una nueva versión a FirmaSeguro y esperar su aprobación antes de continuar con la remisión.</p>
            <Button type="submit" className={styles.primary} disabled={!canSubmitIdentity}>
              {busy === "identity" ? "Guardando corrección..." : "Guardar corrección y preparar nueva firma"}<ArrowRight size={20} aria-hidden="true" />
            </Button>
          </form>
        </Card> : null}
        {activePanel === "imei" ? <Card id="approval-imei-panel" className={styles.change}>
          <header className={styles.sectionHeading}>
            <span className={styles.sectionIcon}><Smartphone size={22} aria-hidden="true" /></span>
            <div><h2>Cambio de IMEI</h2><p>{detail.kind === "CREDIT"
              ? "Por garantía, se pedirá al aliado una nueva foto firmada de la remisión. El IMEI se aplicará después de verificarla y aprobar el nuevo equipo."
              : "Registra el nuevo IMEI del dispositivo y solicita una nueva firma del contrato."}</p></div>
          </header>
          {detail.replacement ? <div className={`${styles.replacement} ${detail.replacement.status === "PENDING_ENROLLMENT" ? styles.replacementPending : ""}`} role="status">
            <FileClock size={18} aria-hidden="true" />
            <div><strong>Último cambio: {replacementLabel(detail.replacement.status)}</strong>
              <p>{visible(detail.replacement.reason)} · {dateLabel(detail.replacement.createdAt)}</p>
              <p>Nuevo IMEI: {visible(detail.replacement.newImei)}</p>
              {detail.replacement.status === "PENDING_ENROLLMENT" ? <p>Espera la remisión verificada y la aprobación del enrolamiento antes de enviar el contrato.</p> : null}
            </div>
          </div> : null}
          {detail.kind === "CREDIT" && detail.remission ? <section className={styles.remission} aria-labelledby="approval-remission-title">
            <div className={styles.remissionHead}>
              <h3 id="approval-remission-title">Nueva remisión firmada</h3>
              <StatusPill tone={detail.remission.status === "VERIFIED" ? "positive" : detail.remission.status === "REJECTED" ? "danger" : "warning"}>
                {remissionLabel(detail.remission.status)}
              </StatusPill>
            </div>
            <p>{detail.remission.status === "PENDING_UPLOAD" ? "Se solicitó al aliado una nueva foto firmada de la remisión. Espera su carga." :
              detail.remission.status === "PENDING_REVIEW" ? "El aliado cargó una foto de la remisión. Revísala antes de aplicar el nuevo IMEI." :
              detail.remission.status === "VERIFIED" ? "La foto firmada fue verificada. El cambio continuará después de aprobar el enrolamiento del equipo." :
              "Se solicitó al aliado corregir la foto de la remisión."}</p>
            {detail.remission.photoSha256 ? <a className={styles.remissionPhoto}
              href={casePath(detail) + "/remision/foto?replacementId=" + encodeURIComponent(detail.remission.replacementId)}
              target="_blank" rel="noopener noreferrer">Ver foto de remisión firmada</a> : null}
            {detail.remission.status === "PENDING_REVIEW" ? <div className={styles.remissionActions}>
              <Button variant="secondary" onClick={() => { setActionError(""); setConfirmation("remission-verify"); }} disabled={Boolean(busy)}>
                Verificar remisión
              </Button>
              <Button variant="ghost" onClick={() => { setActionError(""); setRejectingRemission(true); }} disabled={Boolean(busy)}>
                Solicitar nueva foto
              </Button>
            </div> : null}
            {rejectingRemission && detail.remission.status === "PENDING_REVIEW" ? <div className={styles.remissionReject}>
              <label htmlFor="approval-remission-note">Motivo para solicitar otra foto</label>
              <Input id="approval-remission-note" maxLength={500} minLength={5} value={remissionRejectNote}
                onChange={event => setRemissionRejectNote(event.target.value)} disabled={Boolean(busy)}
                placeholder="Explica qué debe corregir el aliado" />
              <div className={styles.remissionActions}>
                <Button variant="ghost" onClick={() => { setRejectingRemission(false); setRemissionRejectNote(""); }} disabled={Boolean(busy)}>Cancelar</Button>
                <Button variant="secondary" onClick={() => { setActionError(""); setConfirmation("remission-reject"); }}
                  disabled={Boolean(busy) || remissionRejectNote.trim().length < 5}>Continuar</Button>
              </div>
            </div> : null}
          </section> : null}
          <form onSubmit={requestImeiChange} className={styles.changeForm}>
            {detail.capabilities.canChangeImei ? <>
            <div className={styles.imeiFields}>
              <div><label htmlFor="approval-old-imei">IMEI anterior</label><Input id="approval-old-imei" value={detail.imei || ""} readOnly /></div>
              <div><label htmlFor="approval-new-imei">Nuevo IMEI</label><Input id="approval-new-imei" inputMode="numeric" pattern="[0-9]{15}" maxLength={15}
                placeholder="15 dígitos" value={newImei} onChange={event => setNewImei(event.target.value.replace(/\D/g, ""))}
                disabled={Boolean(busy)} required /></div>
            </div>
            <div><label htmlFor="approval-imei-reason">Motivo del cambio</label>
              <Select id="approval-imei-reason" value={reasonPreset}
                onChange={event => { const next = event.target.value; setReasonPreset(next); setReason(next === "Otro" ? "" : next); }}
                disabled={Boolean(busy)} required>
                <option value="">Selecciona un motivo</option>
                <option value="Garantía">Garantía</option>
                <option value="Corrección de IMEI">Corrección de IMEI</option>
                <option value="Otro">Otro motivo</option>
              </Select>
              {reasonPreset === "Otro" ? <Input className={styles.otherReason} aria-label="Describe el motivo del cambio"
                placeholder="Describe el motivo del cambio" minLength={5} maxLength={500} value={reason}
                onChange={event => setReason(event.target.value)} disabled={Boolean(busy)} required /> : null}
            </div>
            <div><label htmlFor="approval-imei-evidence">Evidencia <span className={styles.muted}>(opcional)</span></label>
              <label className={styles.upload} htmlFor="approval-imei-evidence"><span className={styles.uploadIcon}><Paperclip size={20} aria-hidden="true" /></span>
                <span>{evidence ? evidence.name : "Adjuntar evidencia del cambio de IMEI"}<small>Puedes subir fotos, documentos o comprobantes. JPG, PNG o PDF · máximo 10 MB.</small></span></label>
              <input id="approval-imei-evidence" ref={evidenceInput} type="file" accept="image/jpeg,image/png,application/pdf"
                onChange={event => setEvidence(event.target.files?.[0] || null)}
                disabled={Boolean(busy)} className={styles.fileInput} />
            </div>
            </> : null}
            {detail.capabilities.canChangeImei ? <Button type="submit" className={styles.primary} disabled={!canSubmitImei}>
              {busy === "imei" ? "Guardando cambio..." : imeiRequestLabel}<ArrowRight size={20} aria-hidden="true" />
            </Button> : null}
            {detail.capabilities.canConfirmReplacement && detail.replacement ? <Button className={styles.primary}
              onClick={() => { setActionError(""); setConfirmation("imei-confirm"); }} disabled={Boolean(busy)}>
              Guardar cambio y enviar nueva firma<ArrowRight size={20} aria-hidden="true" />
            </Button> : null}
            {detail.capabilities.reason && !detail.capabilities.canChangeImei && !detail.capabilities.canConfirmReplacement ? <p className={styles.muted}>{detail.capabilities.reason}</p> : null}
            {(detail.capabilities.canChangeImei || detail.capabilities.canConfirmReplacement ||
              detail.replacement?.status === "PENDING_ENROLLMENT" || detail.requiresEnrollmentReapproval) ?
              <p className={styles.explanation}><CheckCircle2 size={20} aria-hidden="true" /><span>El contrato anterior se conserva. La nueva versión se enviará cuando terminen las aprobaciones y controles necesarios.</span></p> : null}
          </form>
        </Card> : null}
      {aucoCredit && mode === "signature" && active && selected?.id === detail.id && selected.kind === "CREDIT" &&
        !loadingDetail && !searching && !detailError && !searchError &&
        <AucoCreditReissue key={detail.id} creditId={detail.id} clientName={detail.clientName}
          disabled={Boolean(operation || confirmation)} onBusyChange={setAucoBusy}
          onUpdated={async () => { await refreshDetail(selected); }} />}
      {showAucoDraft && <div id="approval-signature-panel" className="space-y-4">
        <Card className={styles.aucoPanel}>
          <header className={styles.aucoTop}>
            <h2>Identidad y firma</h2>
            {!signed && !diagnosticUncertain && !withdrawalInReview && <Button variant="ghost"
              disabled={Boolean(controlsDisabled || pendingCheck)} onClick={()=>void refreshAucoDiagnosis()}>
              <RefreshCw size={16} aria-hidden="true" />{pendingCheck ? "Consultando…" : "Actualizar estado"}
            </Button>}
          </header>
          <ol className={styles.aucoSteps} aria-label="Progreso de AUCO">
            <li>
              <span className={styles.aucoStepIcon} data-done={identityDone || liveStatus==="APPROVED" || liveStatus==="VALIDATED"}>
                <ShieldCheck size={22} aria-hidden="true" />
              </span>
              <div><h3>Validación facial</h3>
                <StatusPill tone={paused?"warning":liveIdentity?liveTone??"neutral":identityDone?"positive":"neutral"}>
                  {paused?"Solicitud pausada":liveIdentity?providerLabels[liveStatus]:identityDone?"Identidad verificada":
                    control && !aucoDocument?aucoDraftLabel(detail.signature):"Por comprobar"}
                </StatusPill>
              </div>
            </li>
            <li>
              <span className={styles.aucoStepIcon} data-done={signed}><FilePenLine size={21} aria-hidden="true" /></span>
              <div><h3>Firma del folio</h3>
                <StatusPill tone={signed?"positive":liveSignature?liveTone??"neutral":"neutral"}>
                  {signed?"Folio firmado":liveSignature?providerLabels[liveStatus]:control?.signature==="VERIFY"?"Firma por verificar":
                    control?.signature==="DISPATCH"?"Envío por confirmar":aucoDocument?aucoDraftLabel(detail.signature):"Sin enviar"}
                </StatusPill>
              </div>
            </li>
          </ol>
          <div className={styles.aucoNext}>
            {paused && <p role="status">El cliente solicitó detener el trámite. La firma y la entrega quedan suspendidas.</p>}
            {withdrawalInReview && !paused && <p role="status">Antes de gestionar otro envío, comprueba el registro de desistimiento.</p>}
            {signed ? <>
              <h3>Documento verificado</h3>
              <p>Firmado el {dateLabel(detail.signature.signedAt)}.</p>
              <a className="fp-ui-button is-primary mt-4" target="_blank" rel="noopener noreferrer"
                href={`/api/aprobaciones/solicitudes/D-${detail.id}/folio-auco`}>Ver folio firmado</a>
            </> : !paused && !withdrawalInReview && <>
              {liveScope && !diagnosticUncertain && <div role="status">
                {previewLoading ? <p>Consultando la solicitud en AUCO…</p> :
                  !preview ? <p>No se pudo confirmar el estado actual en AUCO. Actualiza el estado para volver a consultar.</p> :
                  preview.partial && <p>Falta comprobar algunas opciones. Actualiza el estado antes de repetir un envío.</p>}
              </div>}
              {currentPreview && guidance && !diagnosticUncertain && <h3>{nextStep(currentPreview)}</h3>}
              {!previewLoading && <AucoCaseDiagnostic key={detail.id} draftId={detail.id} data={displayedDiagnosis}
                liveHint={guidance} hasAction={Boolean(plan?.tools.length)}
                loading={pendingCheck} uncertain={diagnosticUncertain}
                disabled={Boolean(busy || confirmation || currentRecheck)} />}
            </>}
              {(canRecheckAuco || currentRecheck?.uncertain) && (currentRecheck?.uncertain
                ? <Button className="mt-4" variant="secondary" disabled={Boolean(busy || (diagnosticRead && !diagnosticRead.aborted))}
                    onClick={() => void refreshAucoDiagnosis()}>Consultar solicitud</Button>
                : <Button className="mt-4" variant={!primaryTool && (liveStatus==="FINISH" || recommendedAucoAction === (aucoDocument ? "verify" : "revalidate")) ? "primary" : "secondary"}
                    disabled={controlsDisabled}
                    onClick={() => {
                      const signal = detailController.current?.signal;
                      if (signal && !signal.aborted && !busy && !childNeedsCheck && !submitting.current) {
                        setAucoRecheck({ id: detail.id, signal, uncertain: false });
                      }
                    }}>
                    <RefreshCw size={17} aria-hidden="true" />{aucoDocument ? "Verificar firma y PDF" : "Revalidar con AUCO"}
                </Button>)}
          </div>
          {plan && plan.tools.length>0 && <section aria-label="Herramientas de recuperación" className={styles.aucoActions}>
            <div className={toolBusy && activeTool && ["capture","redirect","contact"].includes(activeTool)?"hidden":"flex flex-wrap gap-2"}>
              {plan.tools.map(key=><Button key={key} variant={(activeTool??primaryTool)===key?"primary":"secondary"} disabled={controlsDisabled}
                aria-expanded={activeTool===key} aria-controls={activeTool===key?"auco-tool":undefined}
                onClick={()=>{
                  if (controlsDisabled || submitting.current) return;
                  setSelection(activeTool===key ? null : {key,scope:toolScope});
                }}>{key==="capture" && preview?.alternate ? "Nueva validación o cambio de WhatsApp" : aucoTools[key]}</Button>)}
            </div>
            {activeTool && <div id="auco-tool" className="mt-3" key={toolScope+"-"+activeTool}>
              {activeTool==="reactivate" && <AucoReactivate draftId={detail.id} disabled={toolDisabled}
                onBusyChange={setToolBusy} onUpdated={afterAucoAction} />}
              {["capture","remind","redirect"].includes(activeTool) && <AnalystAucoFaceRestart draftId={detail.id}
                signature={activeTool==="remind"} redirectFolio={activeTool==="redirect"} centralReviewOnly={plan.mixedOnly}
                recommended disabled={toolDisabled} onBusyChange={setToolBusy} onDismiss={()=>setSelection(null)}
                onNeedsCheckChange={setChildNeedsCheck} onUpdated={afterAucoAction} />}
              {activeTool==="portal" && <AnalystAucoPortalEvidence draftId={detail.id}
                showAvailability disabled={toolDisabled} onBusyChange={setToolBusy} onUpdated={afterAucoAction} />}
              {["contact","manual","guardian","email"].includes(activeTool) && <AnalystAucoAdministrativeReview
                draftId={detail.id} approvedContact={activeTool==="contact"} contactMismatch={confirmedContactMismatch}
                showAvailability approvedEmailSignature={activeTool==="email"} guardianReview={activeTool==="guardian"} disabled={toolDisabled}
                onDismiss={()=>setSelection(null)}
                onBusyChange={setToolBusy} onNeedsCheckChange={setChildNeedsCheck} onUpdated={afterAucoAction} />}
              {activeTool==="surname" && <AnalystAucoSurnameReview draftId={detail.id} onBusyChange={setToolBusy}
                onSent={()=>{
                  const signal=detailController.current?.signal;
                  if (signal) void afterAucoAction(signal,"AUCO aceptó el envío del folio. Falta la firma del cliente.").catch(()=>{
                    if (!signal.aborted) setActionError("Consulta la solicitud para confirmar el envío antes de continuar.");
                  });
                }} />}
              {activeTool==="initial" && <AnalystAucoDestination showAvailability draftId={detail.id} clientName={detail.clientName}
                onBusyChange={setToolBusy} onUpdated={afterAucoAction} />}
            </div>}
          </section>}
          {control?.central && !paused && !withdrawalInReview && hasCaptures && <AucoCaptureViewer key={`${detail.id}-${control.revision}`} draftId={detail.id} disabled={controlsDisabled} />}
          {control && !diagnosticUncertain && <details className={styles.aucoMore} key={toolScope}>
            <summary>Detalles de la solicitud</summary>
            <AucoStatus control={control} />
            {preview && <div className="my-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
              {preview.attempts!==null && <span>{preview.attempts===1?"1 intento de captura":preview.attempts+" intentos de captura"}</span>}
              {preview.contact==="MATCH" && <span>WhatsApp coincidente</span>}
              {preview.contact==="DIFFERENT" && <strong>WhatsApp diferente</strong>}
            </div>}
            {guidance && <div className={styles.muted}><strong>{displayedDiagnosis?.title}</strong><p>{displayedDiagnosis?.detail}</p></div>}
          </details>}
        </Card>
        {currentRecheck && !currentRecheck.uncertain && <ConfirmDialog open title={aucoDocument ? "Verificar firma y PDF" : "Revalidar con AUCO"}
          description={aucoDocument
            ? `Se consultará la firma de la solicitud ${visible(detail.number)} y se verificará el PDF si ya está disponible. No se enviará otro folio.`
            : control?.channel==="EMAIL"
            ? `Se comprobará la validación de la solicitud ${visible(detail.number)}. Si cumple los controles y aún no se ha enviado el folio, AUCO lo enviará al correo registrado. Una invalidación definitiva de identidad impide continuar.`
            : manualFace
            ? `FINSER PAY comprobará la revisión manual de AUCO para la solicitud ${visible(detail.number)} de ${visible(detail.clientName)}. Si se confirma la identidad y el folio aún no se ha enviado, AUCO enviará un único folio al mismo WhatsApp autorizado. Si ya se envió, no se reenviará.`
            : `Se revisará la solicitud ${visible(detail.number)} de ${visible(detail.clientName)}. Si la validación facial ya fue aprobada, los datos coinciden y el folio aún no se ha enviado, AUCO lo enviará por WhatsApp. Si ya está firmado, se verificará sin reenviarlo. Si AUCO confirma una invalidación definitiva de identidad, la solicitud quedará rechazada.`}
          confirmLabel="Confirmar revalidación" busy={busy === "auco-recheck"}
          onCancel={() => { if (!submitting.current) setAucoRecheck(null); }} onConfirm={() => void revalidateAuco()} />}
        {mode==="signature" && <details key={detail.id} className={styles.aucoException} open={paused || withdrawalInReview || undefined}>
          <summary>Desistimiento excepcional</summary>
          <AucoWithdrawal key={detail.id} draftId={detail.id}
          disabled={Boolean(busy || confirmation || currentRecheck || childNeedsCheck || diagnosticRead && !diagnosticRead.aborted)}
          onBusyChange={setAucoBusy} onHoldChange={setWithdrawalHold} onWithdrawn={()=>{
            detailController.current?.abort();
            setDetail(null);
            setSelected(null);
            setResults(items=>items.filter(item=>item.kind!=="DRAFT" || item.id!==detail.id));
            setWithdrawn("Se registró el desistimiento de la solicitud D-"+detail.id+" en la auditoría.");
          }} />
        </details>}
      </div>}
      {activePanel === "signature" && !aucoCredit && !aucoDraft ? <Card id="approval-signature-panel" className={styles.signature}>
        <div className={styles.signatureHead}>
          <span className={styles.sectionIcon}><FilePenLine size={23} aria-hidden="true" /></span>
          <div><div className={styles.signatureTitle}><h2>{signatureHeading}</h2><StatusPill tone={signatureTone}>{signatureLabel(signature!.status)}</StatusPill></div>
            <p>{signature?.status === "TECHNICAL_ERROR" ? (canRefreshSignature
              ? "Consulta el estado en FirmaSeguro para verificar si el documento ya fue firmado."
              : "El envío necesita revisión técnica antes de continuar.") :
              signature?.status === "SIGNED" ? "El cliente firmó este contrato con el proveedor anterior. El expediente conserva el documento original." :
              signature?.status === "PENDING" && canRedirectPendingSignature
                ? "Solicitud enviada y aún sin firma. Puedes actualizar el celular en FirmaSeguro y reenviar el mismo documento."
                : signature?.status === "PENDING" ? "Solicitud enviada. Espera la confirmación real de FirmaSeguro." :
              canSendSignature ? "Revisa el contacto y envía el contrato. El estado cambiará cuando FirmaSeguro confirme la firma." :
              "No hay una solicitud de firma activa."}</p></div>
        </div>
        <div className={styles.signatureBottom}>
          <div className={styles.contacts}>
            <div><label htmlFor="approval-signature-phone"><Phone size={16} aria-hidden="true" />Celular del firmante</label>
              <Input id="approval-signature-phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={20}
                value={contactPhone} onChange={event => setContactPhone(event.target.value)}
                readOnly={!editingContact} disabled={Boolean(busy)} /></div>
            <div><label htmlFor="approval-signature-email"><Mail size={16} aria-hidden="true" />Correo del firmante</label>
              <Input id="approval-signature-email" type="email" autoComplete="email" maxLength={254}
                value={contactEmail} onChange={event => setContactEmail(event.target.value)}
                readOnly={!editingContact} disabled={Boolean(busy)} /></div>
          </div>
          {signature?.lastResend && signature.status === "PENDING" ? <p className={styles.redirectionWarning} role="status">
            <FileClock size={18} aria-hidden="true" /><span>
              {signature.lastResend.transport === "PORTAL" ? <>
                Reenvío solicitado desde el portal: celular {signature.lastResend.phone || "sin registro"}; correo {signature.lastResend.email || "sin registro"}. {signature.lastResend.configuredNotificationChannel === "WHATSAPP"
                  ? "Configuración WhatsApp verificada. El portal aceptó el reenvío; el envío efectivo y la entrega no están confirmados."
                  : "Canal y entrega no confirmados."}
              </> : <>
                Reenvío por correo aceptado: {signature.lastResend.email || "correo registrado"}. Entrega no confirmada.
                {" "}No hay confirmación de envío por WhatsApp.
              </>} {dateLabel(signature.lastResend.acceptedAt)}.
            </span>
          </p> : null}
          {detail.capabilities.canUpdateContact || canManageSignature || canRedirectPendingSignature || canRefreshSignature ? <div className={styles.signatureActions}>
            {canRefreshSignature ? <Button variant="secondary" onClick={() => void refreshSignatureState()}
              disabled={Boolean(busy) || editingContact || preparingSignature || redirectingSignature} aria-busy={busy === "signature-state"}>
              <RefreshCw size={17} aria-hidden="true" />{busy === "signature-state" ? "Consultando estado..." : "Consultar estado en FirmaSeguro"}
            </Button> : null}
            {editingContact ? <>
              <Button variant="secondary" onClick={() => { setEditingContact(false); setContactReason(""); setContactPhone(signature?.sentPhone || detail.phone || ""); setContactEmail(signature?.sentEmail || detail.email || ""); }} disabled={Boolean(busy)}>Cancelar</Button>
              <Button variant="secondary" onClick={() => void updateContact()} disabled={Boolean(busy) || contactReason.trim().length < 5}>Guardar contacto</Button>
            </> : detail.capabilities.canUpdateContact && signature?.status !== "SIGNED" ? <Button variant="secondary" onClick={() => { setActionError(""); setEditingContact(true); }} disabled={Boolean(busy)}>Actualizar contacto</Button> : null}
            {canManageSignature ? <Button className={styles.resendButton} onClick={() => { setActionError(""); setPreparingSignature(true); }}
              disabled={Boolean(busy) || editingContact || redirectingSignature}>
              {busy === "signature" ? "Enviando..." : signatureActionLabel}<ArrowRight size={18} aria-hidden="true" />
            </Button> : null}
            {canRedirectPendingSignature && !redirectingSignature ? <Button className={styles.resendButton}
              onClick={() => { setActionError(""); setPreparingSignature(false); setEditingContact(false);
                setRedirectPhone(pendingDelivery?.phone || signature?.sentPhone || detail.phone || "");
                setRedirectEmail(pendingDelivery?.email || signature?.sentEmail || detail.email || "");
                setRedirectReason(pendingDelivery?.reason || ""); setRedirectingSignature(true); }} disabled={Boolean(busy)}>
              {redirectionActionLabel}<ArrowRight size={18} aria-hidden="true" />
            </Button> : null}
          </div> : null}
        </div>
        {editingContact ? <div className={styles.reasonField}><label htmlFor="approval-contact-reason">Motivo de actualización del contacto</label>
          <Input id="approval-contact-reason" minLength={5} maxLength={500} value={contactReason}
            onChange={event => setContactReason(event.target.value)} disabled={Boolean(busy)} placeholder="Describe el motivo del cambio" /></div> : null}
        {preparingSignature && canManageSignature ? <div className={styles.resendReason}>
          <div className={styles.reasonField}><label htmlFor="approval-signature-reason">Motivo del {signatureActionNoun}</label>
            <Input id="approval-signature-reason" ref={signatureReasonInput} minLength={5} maxLength={500} value={signatureReason}
              onChange={event => setSignatureReason(event.target.value)} disabled={Boolean(busy) || editingContact} placeholder={canSendSignature ? "Describe por qué se envía la firma" : "Describe por qué se reenvía la firma"} /></div>
          <div className={styles.resendReasonActions}><Button variant="ghost" onClick={() => { setPreparingSignature(false); setSignatureReason(""); }} disabled={Boolean(busy)}>Cancelar</Button>
            <Button onClick={() => { setActionError(""); setConfirmation("signature"); }}
              disabled={Boolean(busy) || signatureReason.trim().length < 5}>Continuar</Button></div>
        </div> : null}
        {redirectingSignature && canRedirectPendingSignature ? <div className={styles.signatureRedirection}>
          <p className={styles.redirectionWarning}><FileClock size={18} aria-hidden="true" /><span>
            {redirectionUsesPortal
              ? "Se ingresará al portal de FirmaSeguro para actualizar el celular y reenviar la solicitud pendiente. Antes de continuar se verificará que las notificaciones por WhatsApp estén activas y las de correo desactivadas. Se conservarán el mismo documento y proceso de firma. El acuse del portal no confirma el envío efectivo ni la entrega al destinatario. El cambio quedará registrado en el historial."
              : "Se completará el reenvío por correo del mismo documento pendiente en FirmaSeguro con el destinatario registrado. Esta operación no confirma un envío por WhatsApp ni la entrega. El cambio quedará registrado en el historial."}
          </span></p>
          {pendingDelivery ? <p className={styles.muted}>Responsable: {pendingDelivery.actorName}. {pendingDelivery.retryable
            ? "Hay un reenvío pendiente de completar. Continúa con el contacto y el motivo registrados."
            : "FirmaSeguro aún no confirmó el resultado del reenvío. Se requiere verificarlo antes de volver a enviar."}</p> : null}
          <div className={styles.redirectionFields}>
            <div><label htmlFor="approval-signature-redirect-phone">Celular del destinatario</label>
              <Input id="approval-signature-redirect-phone" ref={redirectPhoneInput} type="tel" inputMode="numeric" autoComplete="tel" maxLength={20}
                value={redirectPhone} onChange={event => setRedirectPhone(event.target.value)} disabled={Boolean(busy) || deliveryLocked}
                placeholder="Ej. 3101234567" aria-describedby="approval-signature-redirect-phone-help" />
              <small id="approval-signature-redirect-phone-help">Celular colombiano de 10 dígitos.</small></div>
            <div><label htmlFor="approval-signature-redirect-email">Correo del destinatario</label>
              <Input id="approval-signature-redirect-email" type="email" autoComplete="email" maxLength={254}
                value={redirectEmail} onChange={event => setRedirectEmail(event.target.value)} disabled={Boolean(busy) || deliveryLocked} /></div>
            <div><label htmlFor="approval-signature-redirect-reason">Motivo del reenvío</label>
              <Input id="approval-signature-redirect-reason" minLength={5} maxLength={500} value={redirectReason}
                onChange={event => setRedirectReason(event.target.value)} disabled={Boolean(busy) || deliveryLocked}
                placeholder="Ej. El número anterior no tiene WhatsApp" /></div>
          </div>
          <div className={styles.redirectionActions}>
            <Button variant="ghost" onClick={() => { setRedirectingSignature(false); setRedirectPhone(""); setRedirectEmail(""); setRedirectReason(""); }} disabled={Boolean(busy)}>Cancelar</Button>
            <Button onClick={() => { setActionError(""); setConfirmation("signature-redirection"); }} disabled={!canSubmitRedirection}>
              {redirectionActionLabel}<ArrowRight size={18} aria-hidden="true" />
            </Button>
          </div>
        </div> : null}
        {pendingDelivery && !canRedirectPendingSignature ? <p className={styles.muted} role="status">
          El reenvío gestionado por {pendingDelivery.actorName} necesita verificación en FirmaSeguro. Revisa el mismo proceso antes de volver a enviar.
        </p> : null}
        {!canManageSignature && !canRedirectPendingSignature && detail.capabilities.preSettlementApprovalCreditId != null ? <div className={styles.approvalHandoff}>
          <p>{signature?.status === "NOT_SENT"
            ? detail.capabilities.signatureReason || "No hay una firma verificable para este crédito. Solicita revisión del expediente antes de enviar."
            : detail.capabilities.signatureReason || "Revisa el expediente de aprobaciones para continuar con la firma de este crédito."}</p>
          <Button variant="secondary" onClick={() => onOpenApproval?.(detail.capabilities.preSettlementApprovalCreditId!)}
            disabled={!onOpenApproval || Boolean(busy)}>{signature?.status === "NOT_SENT" ? "Abrir revisión" : "Gestionar firma en aprobaciones"}<ArrowRight size={18} aria-hidden="true" /></Button>
        </div> : null}
        {!canManageSignature && !canRedirectPendingSignature && detail.capabilities.preSettlementApprovalCreditId == null &&
          (signature?.status === "NOT_SENT" || detail.capabilities.signatureReason || pendingRedirectBlockReason) ?
          <p className={styles.muted}>{pendingRedirectBlockReason || (detail.kind === "CREDIT" && signature?.status === "NOT_SENT"
            ? detail.capabilities.signatureReason || "No hay una firma verificable para este crédito. Solicita revisión del expediente antes de enviar."
            : detail.capabilities.signatureReason || "El envío de firma no está disponible para este caso.")}</p> : null}
        {signature?.sentAt ? <p className={styles.sentAt}><CalendarClock size={15} aria-hidden="true" />{signature.lastResend ? "Último reenvío aceptado" : "Último envío registrado"}: {dateLabel(signature.sentAt)}</p> : null}
      </Card> : null}
        </section>
      </div>
    </> : null}
    <ConfirmDialog open={confirmation === "imei-request"} title="Confirmar solicitud de cambio de IMEI"
      description={"Se registrará el nuevo IMEI del crédito " + visible(detail?.number) + ". " +
        (detail?.kind === "CREDIT" ? "Se solicitará al aliado una nueva foto firmada de la remisión. El cambio quedará pendiente de verificarla y aprobar el enrolamiento. Solo después se regenerará el contrato y se enviará para firma." :
          detail?.capabilities.canDispatchSignatureWithImei
            ? "Se regenerará el contrato con el nuevo IMEI antes de enviar la nueva versión al cliente. El contrato anterior se conservará."
            : "El contrato anterior se conservará. Tras las revisiones técnicas que correspondan se regenerará el contrato con el nuevo equipo antes de enviarlo a firma.") +
        " No se modificarán valores, cuotas ni condiciones financieras."}
      confirmLabel={imeiRequestLabel} busy={busy === "imei"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void submitImeiChange("REQUEST")} />
    <ConfirmDialog open={confirmation === "imei-confirm"} title="Confirmar cambio de IMEI y nueva firma"
      description={"El enrolamiento del nuevo equipo fue aprobado. Se aplicará el IMEI aprobado al crédito " + visible(detail?.number) +
        ", se regenerará una nueva versión del contrato y se enviará al cliente para firma. El contrato firmado anterior y la auditoría permanecerán disponibles."}
      confirmLabel="Guardar cambio y enviar nueva firma" busy={busy === "imei"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void submitImeiChange("CONFIRM")} />
    <ConfirmDialog open={confirmation === "signature"} title={signatureActionLabel}
      description={"Se confirmará el " + signatureActionNoun + " para el crédito " + visible(detail?.number) +
        " al celular " + visible(detail?.phone || detail?.signature.sentPhone) +
        " y correo " + visible(detail?.email || detail?.signature.sentEmail) +
        ". El estado solo cambiará a firmado tras la confirmación real de FirmaSeguro."}
      confirmLabel={signatureActionLabel} busy={busy === "signature"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void sendSignature()} />
    <ConfirmDialog open={confirmation === "signature-redirection"} title={redirectionActionLabel}
      description={(redirectionUsesPortal
        ? "Se ingresará al portal de FirmaSeguro para actualizar el destinatario del mismo documento pendiente al celular " + visible(normalizedRedirectPhone) +
          " y correo " + visible(redirectEmail) + ", y reenviar la solicitud pendiente. Antes de continuar se verificará la configuración: WhatsApp activo y correo desactivado. El acuse del portal no confirma el envío efectivo ni la entrega al destinatario."
        : "Se completará el reenvío del mismo documento pendiente en FirmaSeguro al celular registrado " + visible(normalizedRedirectPhone) +
          " y se solicitará el reenvío al correo " + visible(redirectEmail) + ". El envío por WhatsApp no está confirmado por esta operación.") +
        " Se conservarán la solicitud de firma y el documento existentes."}
      confirmLabel={redirectionUsesPortal ? "Confirmar reenvío desde el portal" : "Confirmar reenvío por correo"} busy={busy === "signature"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void redirectPendingSignature()} />
    <ConfirmDialog open={confirmation === "remission-verify"} title="Verificar nueva remisión"
      description="Confirma que la foto muestra la nueva remisión firmada y corresponde al equipo de este crédito. Después de verificarla aún se requerirá aprobar el enrolamiento antes de aplicar el IMEI."
      confirmLabel="Verificar remisión" busy={busy === "remission"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void reviewRemission("VERIFY")} />
    <ConfirmDialog open={confirmation === "remission-reject"} title="Solicitar otra foto de remisión"
      description="Se conservará la foto actual en el historial y se pedirá al aliado una nueva foto firmada con la corrección indicada."
      confirmLabel="Solicitar nueva foto" busy={busy === "remission"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void reviewRemission("REJECT")} />
    <ConfirmDialog open={confirmation === "identity"} title="Confirmar corrección de identidad"
      description={"Se cambiará el nombre de " + visible(identityInfo?.clienteNombre) + " a " + correctedName +
        " en el borrador " + visible(detail?.number) + ". La firma actual se conservará en el historial y no servirá para continuar. " +
        "Deberás enviar el contrato corregido para nueva firma y esperar la confirmación real de FirmaSeguro antes de generar la remisión."}
      confirmLabel="Corregir identidad" busy={busy === "identity"}
      onCancel={() => { if (!submitting.current) setConfirmation(null); }} onConfirm={() => void correctIdentity()} />
  </main>;
}
