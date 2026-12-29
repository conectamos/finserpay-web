"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, BriefcaseBusiness, ChevronRight, ClipboardList, Clock3, Database, Signature, History, LockKeyholeOpen, MessageCircle, Search, ShieldCheck, Smartphone, Wallet, X } from "lucide-react";
import { Badge, Button, EmptyState, Input, LoadingState, StatusPill } from "@/app/_components/finser-ui";
import type { AnalystCenterCase, AnalystCenterDetailResponse, AnalystCenterSearchResponse } from "@/lib/analyst-center-types";
import { isExcludedCarteraCreditState } from "@/lib/cartera-export";
import styles from "./analyst-center.module.css";
import CreditWelcomeVoiceResult from "../credit-welcome-voice-result";

const primaryModules = [
  { href: "/dashboard/aprobaciones?vista=analista", title: "Aprobaciones", icon: ClipboardList },
  { href: "/dashboard/atencion", title: "Atención", icon: MessageCircle },
  { href: "/dashboard/aprobaciones/gestion-cartera", title: "Gestión de cartera", icon: BriefcaseBusiness },
];
const operationModules = [
  { href: "/dashboard/aprobaciones/cambio-imei", title: "Cambio de IMEI", icon: Smartphone },
  { href: "/dashboard/aprobaciones/enrolamiento", title: "Enrolamiento iPhone", icon: ShieldCheck },
  { href: "/dashboard/aprobaciones/firma-seguro", title: "Gestionar firma", icon: Signature },
  { href: "/dashboard/aprobaciones/sadmin", title: "Creación Sadmin", icon: Database },
];
const followUpModules = [
  { href: "/dashboard/aprobaciones/liberar-consulta", title: "Liberar consulta", icon: LockKeyholeOpen },
  { href: "/dashboard/aprobaciones/excepciones-mora", title: "Excepciones de mora", icon: Clock3 },
  { href: "/dashboard/aprobaciones/cartera-mora", title: "Cartera en mora", icon: Wallet },
  { href: "/dashboard/aprobaciones/centro/gestiones", title: "Mis gestiones", icon: History },
];

function ModuleGroup({ id, title, modules }: {
  id: string; title: string; modules: typeof operationModules;
}) {
  return <section className={styles.group} aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    <nav aria-labelledby={id}>
      {modules.map(({ href, title: label, icon: Icon }) => <Link className={styles.module} key={href} href={href}>
        <Icon className={styles.moduleIcon} aria-hidden="true" />
        <span>{label}</span>
        <ChevronRight className={styles.arrow} aria-hidden="true" />
      </Link>)}
    </nav>
  </section>;
}

function identifier(value: string | null | undefined) {
  return value?.replace(/[.\s]/g, "") || "No registrado";
}

function statusTone(status: string): "positive" | "warning" | "danger" | "neutral" {
  if (/MORA|ANUL|RECHAZ|ERROR/i.test(status)) return "danger";
  if (/PEND|BORRADOR|PROCESO|FIRMA/i.test(status)) return "warning";
  if (/PAGADO|FINALIZ|INSCRITO|APROB|ACTIVO|GENERADO/i.test(status)) return "positive";
  return "neutral";
}

function CreditNumber({ item }: { item: { numeroSadmin: string | null; folio: string | null } }) {
  return <div className={styles.creditNumber}>
    {item.numeroSadmin ? <strong>Sadmin: {item.numeroSadmin}</strong> : <Badge tone="warning">PENDIENTE SADMIN</Badge>}
    {item.folio && <span>Folio interno: {item.folio}</span>}
  </div>;
}

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: "no-store", signal });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "No se pudo consultar la información. Intenta nuevamente.");
  return payload as T;
}

type AucoDestination =
  | { status: "loading" | "hidden" | "sending" }
  | { status: "error"; message: string }
  | { status: "sent"; suffix: string }
  | { status: "ready"; suffix: string; proof: string; reason: string; signatureByEmail: boolean };

function aucoMessage(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() && value.length <= 350 &&
    !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(value) ? value : fallback;
}

export function AnalystAucoDestination({ draftId, clientName, onBusyChange, onUpdated, showAvailability=false }: {
  draftId: number; clientName: string; onBusyChange?:(busy:boolean)=>void;
  showAvailability?: boolean;
  onUpdated?:(signal:AbortSignal,message:string)=>Promise<void>;
}) {
  const endpoint = `/api/aprobaciones/centro/auco/${draftId}`;
  const [destination, setDestination] = useState<AucoDestination>({ status: "loading" });
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const submitted = useRef(false);
  const active = useRef<AbortController | null>(null);
  const validPhone = /^3[0-9]{9}$/.test(phone);
  const busy = editing || destination.status==="sending";
  useEffect(()=>{
    if (!busy) return;
    onBusyChange?.(true);
    return ()=>onBusyChange?.(false);
  },[busy,onBusyChange]);

  useEffect(() => {
    const request = new AbortController();
    active.current = request;
    const failure = "No se pudo consultar el WhatsApp de AUCO. Vuelve a abrir la solicitud.";
    async function load() {
      try {
        const response = await fetch(endpoint, {
          cache: "no-store", redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        });
        const data = await response.json();
        if (request.signal.aborted) return;
        if (!response.ok) return setDestination({ status: "error", message: aucoMessage(data?.error, failure) });
        if (data?.available === false) return setDestination(showAvailability
          ? { status:"error",message:"El envío no está disponible. Actualiza el diagnóstico de la solicitud." }
          : { status:"hidden" });
        if (data?.available !== true || typeof data.state !== "string" || typeof data.canSend !== "boolean" ||
            (data.canSend && (typeof data.proof !== "string" || !/^[a-f0-9]{64}$/.test(data.proof) ||
              typeof data.suffix !== "string" || !/^\d{4}$/.test(data.suffix)))) {
          return setDestination({ status: "error", message: failure });
        }
        setDestination({
          status: "ready",
          suffix: typeof data.suffix === "string" && /^\d{4}$/.test(data.suffix) ? data.suffix : "",
          proof: data.canSend ? data.proof : "",
          signatureByEmail: data.signatureChannel === "email",
          reason: data.canSend ? "" : aucoMessage(data.reason, "El envío no está disponible para esta solicitud."),
        });
      } catch {
        if (!request.signal.aborted) setDestination({ status: "error", message: failure });
      }
    }
    void load();
    return () => request.abort();
  }, [endpoint,showAvailability]);

  function clearForm() {
    setEditing(false);
    setPhone("");
    setConfirmed(false);
  }

  async function send() {
    const request = active.current;
    if (!request || request.signal.aborted || submitted.current || !editing || !confirmed || !validPhone ||
        destination.status !== "ready" || !destination.proof) return;
    submitted.current = true;
    clearForm();
    setDestination({ status: "sending" });
    const failure = "No se pudo confirmar el envío. Consulta el estado de la solicitud antes de hacer otro intento.";
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proof: destination.proof, phone, confirmed: true }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(90000)]),
      });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (response.ok && data?.sent === true && data.suffix === phone.slice(-4)) {
        setDestination({ status: "sent", suffix: data.suffix });
        await onUpdated?.(request.signal,"AUCO aceptó la validación por WhatsApp. Espera el resultado de la captura.").catch(()=>{});
      } else {
        setDestination({ status: "error", message: response.ok ? failure : aucoMessage(data?.error, failure) });
      }
    } catch {
      if (!request.signal.aborted) setDestination({ status: "error", message: failure });
    }
  }

  if (destination.status === "hidden") return null;
  return <section className={styles.auco} aria-label="WhatsApp de AUCO">
    <div className={styles.aucoHeader}>
      <h3><MessageCircle aria-hidden="true" />WhatsApp de AUCO</h3>
      {destination.status === "ready" && <>
        <span>{destination.suffix ? `Destino actual terminado en ${destination.suffix}` : "Destino protegido"}</span>
        {destination.proof && !editing && <Button variant="secondary" onClick={() => setEditing(true)}>Gestionar envío</Button>}
      </>}
    </div>
    {destination.status === "loading" && <p role="status">Consultando disponibilidad…</p>}
    {destination.status === "sending" && <p role="status">Solicitando el envío a AUCO…</p>}
    {destination.status === "error" && <p className={styles.aucoError} role="alert">{destination.message}</p>}
    {destination.status === "sent" && <p role="status">AUCO aceptó el envío al WhatsApp terminado en <strong>{destination.suffix}</strong>. El folio requerirá una nueva validación aprobada y conservará su canal autorizado.</p>}
    {destination.status === "ready" && (destination.reason ? <p role="status">{destination.reason}</p> : editing &&
      <form aria-label="Enviar validación por WhatsApp" onSubmit={event => { event.preventDefault(); void send(); }}>
        <p>AUCO iniciará una nueva validación facial. Si la aprueba, enviará el folio de seis páginas para firmar {destination.signatureByEmail ? "al correo registrado" : "al mismo chat"}. El número de la venta no cambia.</p>
        <p className={styles.aucoWarning}>El envío puede consumir nuevos procesos. Cada solicitud admite un máximo de dos procesos de validación facial de AUCO, incluida la invitación inicial. FINSER PAY desvinculará la validación anterior si existe. Esto no garantiza la anulación del enlace en AUCO. Usa solo el mensaje nuevo. Si la firma ya se envió, no se puede cambiar el destino aquí.</p>
        <label className={styles.aucoPhone}>Celular de WhatsApp
          <Input type="tel" inputMode="numeric" pattern="3[0-9]{9}" required autoComplete="off" value={phone}
            aria-describedby="auco-phone-help" aria-invalid={!!phone && !validPhone}
            onChange={event => { setPhone(event.currentTarget.value); setConfirmed(false); }} />
          <span id="auco-phone-help">Escribe 10 dígitos que empiecen por 3, sin +57.</span>
        </label>
        <label className={styles.aucoConsent}>
          <input type="checkbox" required disabled={!validPhone} checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} />
          <span>Verifiqué que el número{validPhone && <strong> terminado en {phone.slice(-4)}</strong>} pertenece a <strong>{clientName}</strong> y que el cliente autorizó la validación facial por WhatsApp y la recepción del folio y el código de firma {destination.signatureByEmail ? "por correo" : "por WhatsApp"}.</span>
        </label>
        <div className={styles.actions}>
          <Button type="submit" disabled={!validPhone || !confirmed}>Enviar por WhatsApp</Button>
          <Button variant="secondary" onClick={clearForm}>Cancelar</Button>
        </div>
      </form>)}
  </section>;
}

type SurnameReview =
  | { status: "idle" | "loading" | "sending" }
  | { status: "ready"; registeredSurname: string; readSurname: string; suffix: string; proof: string; expiresAt: number; email:boolean }
  | { status: "unavailable" | "error" | "sent" | "pending"; message: string };

function normalizeSurname(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase();
}

function validSurname(value: unknown): value is string {
  return typeof value === "string" && /^[\p{L}\p{M} .'-]{1,120}$/u.test(value) && /\p{L}/u.test(value);
}

const expiredReview = "Venció la revisión. Vuelve a consultar los apellidos antes de aprobar.";
const uncertainSend = "No se pudo confirmar el envío. No lo repitas. Consulta el estado de la solicitud en Gestionar firma.";

export function AnalystAucoSurnameReview({ draftId, onSent, onBusyChange }: {
  draftId: number;
  onSent?: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const endpoint = `/api/aprobaciones/centro/auco/${draftId}/apellido`;
  const [review, setReview] = useState<SurnameReview>({ status: "idle" });
  const [surname, setSurname] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef<AbortController | null>(null);
  const submitted = useRef(false);
  const matches = review.status === "ready" && normalizeSurname(surname) === normalizeSurname(review.registeredSurname);
  const sending = review.status === "sending";

  // Both entry points remount the review on case changes. A lost POST must never be replayed.
  useEffect(() => () => active.current?.abort(), [endpoint]);
  useEffect(() => {
    if (!sending) return;
    onBusyChange?.(true);
    return () => onBusyChange?.(false);
  }, [sending, onBusyChange]);

  function reset(next: SurnameReview) {
    setSurname("");
    setConfirmed(false);
    setReview(next);
  }

  useEffect(() => {
    if (review.status !== "ready") return;
    const request = active.current;
    const timer = window.setTimeout(() => {
      if (!request?.signal.aborted && !submitted.current) reset({ status: "unavailable", message: expiredReview });
    }, Math.max(0, review.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [review]);

  async function inspect() {
    if (submitted.current || !Number.isSafeInteger(draftId) || draftId <= 0) return;
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    reset({ status: "loading" });
    const failure = "No se pudo verificar la diferencia de apellidos en AUCO. Vuelve a consultar la solicitud.";
    try {
      const response = await fetch(endpoint, {
        cache: "no-store", redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(40000)]),
      });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) return setReview({ status: "unavailable", message: aucoMessage(data?.error, failure) });
      if (data?.available === false) return setReview({ status: "unavailable",
        message: aucoMessage(data.reason, "Esta solicitud no admite revisión manual de apellidos.") });
      if (data?.available !== true || !validSurname(data.registeredSurname) || !validSurname(data.readSurname) ||
          normalizeSurname(data.registeredSurname) === normalizeSurname(data.readSurname) ||
          typeof data.suffix !== "string" || !/^\d{4}$/.test(data.suffix) ||
          typeof data.proof !== "string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) ||
          !Number.isSafeInteger(data.expiresAt)) return setReview({ status: "unavailable", message: failure });
      if (data.expiresAt <= Date.now()) return setReview({ status: "unavailable", message: expiredReview });
      setReview({ status: "ready", registeredSurname: data.registeredSurname, readSurname: data.readSurname,
        suffix: data.suffix, proof: data.proof, expiresAt: data.expiresAt,email:data.signatureChannel==="email" });
    } catch {
      if (!request.signal.aborted) setReview({ status: "unavailable", message: failure });
    }
  }

  async function approve() {
    const request = active.current;
    if (submitted.current || !request || request.signal.aborted || review.status !== "ready" || !confirmed || !matches) return;
    if (review.expiresAt <= Date.now()) return reset({ status: "unavailable", message: expiredReview });
    submitted.current = true;
    reset({ status: "sending" });
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmed: true, proof: review.proof, surname: normalizeSurname(surname) }),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
      });
      const data = await response.json();
      if (request.signal.aborted) return;
      if (response.ok && data?.sent === true && (data.pending === false || data.pending === undefined)) {
        setReview({ status: "sent", message: review.email ? "AUCO aceptó el envío del folio al correo registrado. Falta que el cliente firme." :
          `AUCO aceptó el envío del folio al WhatsApp terminado en ${review.suffix}. Falta que el cliente firme.` });
        onSent?.();
      } else if (response.ok && data?.sent === false && data.pending === true) {
        setReview({ status: "pending", message: aucoMessage(data.message, uncertainSend) });
      } else if (response.ok && data?.sent === false) {
        setReview({ status: "error", message: aucoMessage(data.message, uncertainSend) });
      } else {
        setReview({ status: "error", message: response.ok ? uncertainSend : aucoMessage(data?.error, uncertainSend) });
      }
    } catch {
      if (!request.signal.aborted) setReview({ status: "error", message: uncertainSend });
    }
  }

  function cancel() {
    active.current?.abort();
    reset({ status: "idle" });
  }

  return <section className={styles.auco} aria-label="Revisión manual de apellidos">
    <div className={styles.aucoHeader}>
      <h3><ShieldCheck aria-hidden="true" />Revisión de identidad</h3>
      <span>{"Solicitud SOL-" + String(draftId).padStart(6, "0")}</span>
      {review.status === "idle" && <Button variant="secondary" onClick={inspect}>Revisar apellido</Button>}
    </div>
    {review.status === "loading" && <div className={styles.actions}>
      <p role="status">Comprobando la validación facial con AUCO…</p>
      <Button variant="secondary" onClick={cancel}>Cancelar</Button>
    </div>}
    {sending && <p role="status">Verificando la aprobación y solicitando el envío a AUCO…</p>}
    {review.status === "unavailable" && <div className={styles.actions}>
      <p role="alert">{review.message}</p>
      <Button variant="secondary" onClick={inspect}>Volver a consultar</Button>
    </div>}
    {review.status === "error" && <p className={styles.aucoError} role="alert">{review.message}</p>}
    {(review.status === "sent" || review.status === "pending") && <p role="status">{review.message}</p>}
    {review.status === "ready" && <form aria-label="Aprobar apellidos y enviar folio"
      onSubmit={event => { event.preventDefault(); void approve(); }}>
      <p>AUCO aprobó la validación facial. Compara los apellidos con la cédula original, en físico o en una fuente autorizada.</p>
      <dl className={styles.surnames}>
        <div><dt>Registrados en la solicitud</dt><dd>{review.registeredSurname}</dd></div>
        <div><dt>Leídos por AUCO</dt><dd>{review.readSurname}</dd></div>
      </dl>
      <p className={styles.aucoWarning}>Si los apellidos registrados no coinciden con la cédula o no puedes verificarla, cancela la revisión. La aprobación conserva los datos de la venta.</p>
      <label className={styles.aucoPhone}>Apellidos completos de la cédula
        <Input type="text" required maxLength={120} autoComplete="off" spellCheck={false}
          aria-describedby="auco-surname-help" aria-invalid={!!surname && !matches} value={surname}
          onPaste={event => event.preventDefault()} onDrop={event => event.preventDefault()}
          onChange={event => { setSurname(event.currentTarget.value); setConfirmed(false); }} />
        <span id="auco-surname-help">{surname && !matches ? "Los apellidos no coinciden con la solicitud." : "Escribe los dos apellidos tal como aparecen en la cédula."}</span>
      </label>
      <label className={styles.aucoConsent}>
        <input type="checkbox" required checked={confirmed} disabled={!matches} onChange={event => setConfirmed(event.currentTarget.checked)} />
        <span>Confirmo que cotejé la cédula original y que los apellidos registrados en esta solicitud son correctos.</span>
      </label>
      {review.email ? <p>Al aprobar, AUCO enviará el folio de seis páginas al correo registrado. Solo el cliente debe ingresar el código de verificación.</p> :
        <p>Al aprobar, AUCO enviará una sola vez el folio de seis páginas al WhatsApp terminado en <strong>{review.suffix}</strong>, sin repetir la validación facial. Solo el cliente debe ingresar el código OTP en el chat de AUCO.</p>}
      <div className={styles.actions}>
        <Button type="submit" disabled={!matches || !confirmed}>Aprobar y enviar folio</Button>
        <Button variant="secondary" onClick={cancel}>Cancelar</Button>
      </div>
    </form>}
  </section>;
}

export function AnalystAucoPortalEvidence({ draftId, disabled, onBusyChange, onUpdated,showAvailability=false }: {
  showAvailability?:boolean;
  draftId: number;
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
  onUpdated: (signal: AbortSignal, message: string) => Promise<void>;
}) {
  const endpoint = `/api/aprobaciones/centro/auco/${draftId}/evidencia-portal`;
  const [offer, setOffer] = useState<{ endpoint: string; proof: string; suffix: string; signal: AbortSignal; email:boolean } | null>(null);
  const [inquiry,setInquiry] = useState("Comprobando las evidencias disponibles…");
  const [phase, setPhase] = useState<"idle" | "editing" | "sending" | "finished">("idle");
  const [portalCode, setPortalCode] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState("");
  const submitted = useRef(false);
  const eligible = offer?.endpoint === endpoint && !offer.signal.aborted ? offer : null;
  const busy = phase === "editing" || phase === "sending";
  const validCode = /^[a-zA-Z0-9_-]{16}$/.test(portalCode);

  useEffect(() => {
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, { method: "GET", cache: "no-store", credentials: "same-origin",
          redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]) });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!request.signal.aborted && data?.available === true && typeof data.proof === "string" &&
            /^\d{13}\.[a-f0-9]{64}$/.test(data.proof) && Number(data.proof.slice(0, 13)) > Date.now() &&
            typeof data.suffix === "string" && /^\d{4}$/.test(data.suffix)) {
          setOffer({ endpoint, proof: data.proof, suffix: data.suffix, signal: request.signal,email:data.signatureChannel==="email" });
        } else if (!request.signal.aborted) setInquiry("No hay capturas que puedan conciliarse desde el portal para esta solicitud. Consulta el diagnóstico.");
      } catch { if (!request.signal.aborted) setInquiry("No se pudo consultar la evidencia. Actualiza el diagnóstico para volver a comprobarla."); }
    })();
    return () => request.abort();
  }, [endpoint]);

  useEffect(() => {
    if (!busy) return;
    onBusyChange(true);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  async function send() {
    if (disabled || !eligible || eligible.signal.aborted || phase !== "editing" || !validCode || !confirmed || submitted.current) return;
    submitted.current = true;
    setPortalCode("");
    setConfirmed(false);
    if (Number(eligible.proof.slice(0, 13)) <= Date.now()) {
      setResult("La confirmación venció. Vuelve a abrir la solicitud para consultar su estado.");
      setPhase("finished");
      return;
    }
    setPhase("sending");
    const { signal } = eligible;
    let message = "No se pudo confirmar el resultado. Consulta el estado de la solicitud en Gestionar firma.";
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proof: eligible.proof, portalCode, confirm: true }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(100000)]) });
      if (response.status === 409) {
        message = "La solicitud cambió o las evidencias requieren revisión. Consulta el expediente.";
      } else if (response.ok) {
        const data = await response.json();
        if (data?.state === "SIGN_PENDING") {
          message = eligible.email ? "AUCO aceptó el envío del folio por correo. Falta la firma del cliente." : "AUCO aceptó el envío del folio por WhatsApp. Falta la firma del cliente.";
        } else if (data?.state === "FACE_APPROVED" || data?.state === "SIGN_RESERVED") {
          message = "Identidad aprobada. El envío del folio sigue pendiente de confirmación.";
        } else if (data?.state === "REVIEW") {
          message = "La solicitud sigue en revisión. Consulta el expediente para verificar el estado del envío.";
        } else if (data?.state === "BLOCKED") {
          message = "La solicitud quedó bloqueada. Consulta el expediente antes de continuar.";
        } else if (data?.state === "SIGNED") {
          message = "El folio está firmado y el PDF quedó verificado.";
        }
      }
    } catch { /* The server may already have processed the confirmation. */ }
    if (signal.aborted) return;
    setResult(message);
    setPhase("finished");
    try { await onUpdated(signal, message); }
    catch { /* The result stays visible if refreshing the case fails. */ }
  }

  if (!eligible) return showAvailability ? <p role="status">{inquiry}</p> : null;
  if (phase === "idle") return <Button variant="secondary" disabled={disabled}
    onClick={() => setPhase("editing")}>Revisar evidencias en el portal de AUCO</Button>;
  if (phase === "sending") return <p role="status">Confirmando las evidencias con AUCO…</p>;
  if (phase === "finished") return <p role="status">{result}</p>;

  return <section className={styles.auco} aria-label="Revisión de evidencias en el portal de AUCO">
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <p>Abre la validación en tu sesión de AUCO y copia el código que aparece en ese proceso.</p>
      <label className={styles.aucoPhone}>Código del proceso en AUCO
        <Input type="text" required pattern="[a-zA-Z0-9_\x2d]{16}" autoComplete="off" autoCapitalize="none" spellCheck={false}
          maxLength={64} disabled={disabled} value={portalCode} aria-invalid={Boolean(portalCode) && !validCode}
          onChange={event => { setPortalCode(event.currentTarget.value); setConfirmed(false); }} />
      </label>
      <label className={styles.aucoConsent}>
        <input type="checkbox" required checked={confirmed} disabled={disabled || !validCode}
          onChange={event => setConfirmed(event.currentTarget.checked)} />
        <span>Confirmo que el mismo proceso muestra «Identidad verificada» y que el frente de la cédula, el reverso y la selfie aparecen como «Aceptada» en AUCO.</span>
      </label>
      {eligible.email ? <p>Si la revisión se confirma, AUCO enviará el folio al correo registrado.</p> :
        <p>Si la revisión se confirma, AUCO enviará el folio para firma al WhatsApp terminado en <strong>{eligible.suffix}</strong>.</p>}
      <div className={styles.actions}>
        <Button type="submit" disabled={disabled || !validCode || !confirmed}>Confirmar evidencias y enviar folio</Button>
        <Button variant="secondary" onClick={() => { setPortalCode(""); setConfirmed(false); setPhase("idle"); }}>Cancelar</Button>
      </div>
    </form>
  </section>;
}

export function AnalystAucoAdministrativeReview({ draftId, approvedContact = false, contactMismatch = false, approvedEmailSignature = false, guardianReview = false, disabled, onBusyChange, onNeedsCheckChange, onUpdated,showAvailability=false, onDismiss }: {
  onDismiss?:()=>void;
  showAvailability?:boolean;
  draftId: number;
  approvedContact?: boolean;
  contactMismatch?: boolean;
  approvedEmailSignature?: boolean;
  guardianReview?: boolean;
  disabled?: boolean;
  onBusyChange: (busy: boolean) => void;
  onNeedsCheckChange: (needsCheck: boolean) => void;
  onUpdated: (signal: AbortSignal, message: string) => Promise<void>;
}) {
  const endpoint = `/api/aprobaciones/centro/auco/${draftId}/${approvedEmailSignature ? "confirmar-firma-correo" : approvedContact ? "confirmar-contacto-aprobado" : "revision-administrativa"}`;
  const [offer, setOffer] = useState<{ endpoint: string; proof: string; suffix?: string; registeredSuffix?: string; emailMasked?: string; signal: AbortSignal; email:boolean; guardianReview:boolean; centralPortalReview:boolean; guardianPortalReview:boolean; manualValidation:boolean } | null>(null);
  const [phase, setPhase] = useState<"idle" | "editing" | "sending" | "check" | "consulting" | "finished">("idle");
  const [verificationInput, setVerificationInput] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [result, setResult] = useState("");
  const [formRevision, setFormRevision] = useState(0);
  const currentFormRevision = useRef(0);
  const submitted = useRef(false);
  const consulting = useRef(false);
  const eligible = offer?.endpoint === endpoint && offer.guardianReview === guardianReview && !offer.signal.aborted ? offer : null;
  const openContact=approvedContact && !!onDismiss;
  const busy = phase === "editing" || phase === "sending" || phase === "consulting";
  const needsCheck = phase === "check" || phase === "consulting";
  const [availability, setAvailability] = useState<"pending"|"forbidden"|"failed"|"ineligible">("pending");
  const validEvidence = approvedEmailSignature
    ? verificationInput.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(verificationInput)
    : approvedContact
    ? /^3\d{9}$/.test(verificationInput) && !!eligible?.suffix && verificationInput.endsWith(eligible.suffix)
    : /^[a-zA-Z0-9_-]{16}$/.test(verificationInput);
  const validReason = reason.trim().length >= 8 && reason.trim().length <= 500;

  useEffect(() => {
    const request = new AbortController();
    void (async () => {
      try {
        const response = await fetch(endpoint, { method: "GET", cache: "no-store", credentials: "same-origin",
          redirect: "error", signal: AbortSignal.any([request.signal, AbortSignal.timeout(45000)]) });
        if (!response.ok) {
          if (!request.signal.aborted) setAvailability(response.status === 403 ? "forbidden" : "failed");
          return;
        }
        const data = await response.json();
        const validTarget = approvedEmailSignature
          ? typeof data?.emailMasked === "string" && data.emailMasked.length <= 254 && /^[A-Za-z0-9*]\*{3}@[A-Za-z0-9.-]+\.[A-Za-z0-9-]+$/.test(data.emailMasked)
          : typeof data?.suffix === "string" && /^\d{4}$/.test(data.suffix) &&
            (!approvedContact || (typeof data.registeredSuffix === "string" && /^\d{4}$/.test(data.registeredSuffix)));
        const validReview = (guardianReview ? data?.guardianReview === true
          : data?.guardianReview === undefined || data.guardianReview === false) &&
          (data?.manualValidation === undefined || (data.manualValidation === true && approvedContact &&
            !guardianReview && !approvedEmailSignature && data.signatureChannel !== "email")) &&
          (data?.centralPortalReview !== true || (!guardianReview && !approvedContact && !approvedEmailSignature)) &&
          (data?.guardianPortalReview !== true || (guardianReview && !approvedContact && !approvedEmailSignature));
        if (!request.signal.aborted && data?.available === true && validReview && typeof data.proof === "string" &&
            /^\d{13}\.[a-f0-9]{64}$/.test(data.proof) && Number(data.proof.slice(0, 13)) > Date.now() && validTarget) {
          if (openContact) setPhase("editing");
          setOffer({ endpoint, proof: data.proof, suffix: data.suffix,email:data.signatureChannel==="email", guardianReview,
            manualValidation: data.manualValidation===true,
            centralPortalReview: data.centralPortalReview===true, guardianPortalReview: data.guardianPortalReview===true,
            ...(approvedContact ? { registeredSuffix: data.registeredSuffix } : {}),
            ...(approvedEmailSignature ? { emailMasked: data.emailMasked } : {}), signal: request.signal });
        } else if (!request.signal.aborted) setAvailability(data?.available === false || !validReview ? "ineligible" : "failed");
      } catch { if (!request.signal.aborted) setAvailability("failed"); }
    })();
    return () => request.abort();
  }, [endpoint, approvedContact, approvedEmailSignature, guardianReview, openContact]);

  useEffect(() => {
    if (!busy) return;
    onBusyChange(true);
    return () => onBusyChange(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (!needsCheck) return;
    onNeedsCheckChange(true);
    return () => onNeedsCheckChange(false);
  }, [needsCheck, onNeedsCheckChange]);

  function invalidateForm() {
    setFormRevision(++currentFormRevision.current);
  }

  function clearForm() {
    invalidateForm();
    setVerificationInput("");
    setReason("");
    setConfirmed(false);
  }

  async function consult() {
    if (disabled || phase !== "check" || !eligible || eligible.signal.aborted || consulting.current) return;
    consulting.current = true;
    setPhase("consulting");
    try {
      await onUpdated(eligible.signal, result);
      if (!eligible.signal.aborted) setPhase("finished");
    } catch {
      if (!eligible.signal.aborted) {
        setResult("No se pudo consultar la solicitud. Vuelve a consultar antes de continuar.");
        setPhase("check");
      }
    } finally { consulting.current = false; }
  }

  async function send() {
    if (disabled || !eligible || eligible.signal.aborted || phase !== "editing" || !validEvidence || !validReason ||
        !confirmed || submitted.current || formRevision !== currentFormRevision.current) return;
    if (Number(eligible.proof.slice(0, 13)) <= Date.now()) {
      clearForm();
      setResult("La autorización venció. Vuelve a abrir la solicitud para consultar su estado.");
      setPhase("finished");
      return;
    }
    submitted.current = true;
    const body = { proof: eligible.proof,
      ...(approvedEmailSignature ? { email: verificationInput } : approvedContact ? { phone: verificationInput } : { portalCode: verificationInput }),
      reason: reason.trim(), confirm: true, ...(guardianReview ? { guardianAcknowledged: true } : {}),
      ...(eligible.guardianPortalReview ? { guardianPortalAcknowledged: true } : {}) };
    clearForm();
    setPhase("sending");
    const { signal } = eligible;
    let message = "No se pudo confirmar el resultado. Consulta la solicitud antes de continuar.";
    try {
      const response = await fetch(endpoint, { method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
        signal: AbortSignal.any([signal, AbortSignal.timeout(100000)]) });
      if (response.status === 409) {
        message = approvedEmailSignature
          ? "La solicitud cambió o AUCO no confirmó la firma por correo. Consulta el expediente."
          : approvedContact
          ? "La solicitud cambió o AUCO no confirmó el contacto aprobado. Consulta el expediente."
          : "La solicitud cambió o la aprobación manual requiere revisión. Consulta el expediente.";
      } else if (response.ok) {
        const data = await response.json();
        if (data?.state === "SIGNED") {
          message = "El folio está firmado y el PDF quedó verificado.";
        } else if (approvedEmailSignature) {
          message = "La firma por correo requiere revisión. Consulta el expediente para comprobar el PDF.";
        } else if (data?.state === "SIGN_PENDING") {
          message = eligible.email ? "AUCO aceptó el envío del folio por correo. Falta la firma del cliente." : "AUCO aceptó el envío del folio por WhatsApp. Falta la firma del cliente.";
        } else if (data?.state === "FACE_APPROVED" || data?.state === "SIGN_RESERVED") {
          message = "La revisión administrativa quedó registrada. El envío del folio sigue pendiente de confirmación.";
        } else if (data?.state === "REVIEW" || data?.state === "BLOCKED") {
          message = "La solicitud requiere revisión. Consulta el expediente para verificar el estado del envío.";
        }
      }
    } catch { /* A lost response must never replay the POST. */ }
    if (signal.aborted) return;
    setResult(message);
    try {
      await onUpdated(signal, message);
      if (!signal.aborted) setPhase("finished");
    } catch {
      if (!signal.aborted) setPhase("check");
    }
  }

  if (!eligible) {
    if (!approvedContact || !contactMismatch) return showAvailability ? <p role="status">{availability==="pending"
      ? "Consultando si la revisión está disponible…"
      : availability==="forbidden" ? "Esta revisión exige una cuenta personal de Administración Central."
      : availability==="failed" ? "No se pudo consultar esta opción. Actualiza el diagnóstico para volver a comprobarla."
      : approvedEmailSignature ? "No se pudo vincular una firma por correo al mismo documento y titular. Verifica el PDF existente."
      : approvedContact ? "No se encontró otro WhatsApp que pueda confirmarse con la aprobación actual."
      : guardianReview ? "AUCO no confirma las condiciones para registrar la revisión de estas alertas. Consulta la validación vigente en el portal."
      : "La validación actual no reúne las condiciones para conciliar una aprobación manual."}</p> : null;
    return <p role="status" className="mt-3">{availability === "forbidden"
      ? "Confirma el contacto desde una cuenta personal de Administración Central."
      : availability === "ineligible"
      ? "Aún no se puede vincular la aprobación al nuevo WhatsApp. Revisa la invitación vigente y el resultado final en AUCO. No repitas las fotos ni el envío."
      : availability === "failed"
      ? "No se pudo consultar el contacto. Pulsa «Actualizar estado» para volver a comprobarlo."
      : "Comprobando el contacto aprobado en AUCO…"}</p>;
  }
  if (phase === "idle") return <div className="mt-3 space-y-2">
    {approvedEmailSignature && <p role="status">AUCO registró la firma del mismo folio por el correo <strong>{eligible.emailMasked}</strong>. Administración Central puede confirmar la autorización del cliente y verificar el PDF.</p>}
    {approvedContact && <p role="status">AUCO aprobó la identidad con el WhatsApp terminado en <strong>{eligible.suffix}</strong>. El contacto autorizado en la solicitud termina en <strong>{eligible.registeredSuffix}</strong>. Administración Central debe confirmar el contacto aprobado para continuar.</p>}
    {guardianReview && <p role="status">{eligible.guardianPortalReview
      ? "AUCO mantiene la aprobación manual. Administración Central debe confirmar las tres capturas aceptadas en el portal y aclarar las alertas presentes, incluidas las de uso del dispositivo cuando correspondan."
      : "AUCO registra una validación aprobada manualmente con alertas de asociación de rostro o teléfono con otro registro. Administración Central debe confirmar que aclaró todas las alertas presentes y comprobó la identidad y el WhatsApp autorizado del titular."}</p>}
    {eligible.centralPortalReview && <p role="status">AUCO mantiene el proceso como VALIDADO y los datos coinciden. Falta la identificación del revisor en su respuesta. Administración Central puede registrar la revisión efectuada en AUCO con su propia cuenta.</p>}
    <Button variant={approvedContact || approvedEmailSignature ? "primary" : "secondary"} disabled={disabled}
      onClick={() => { invalidateForm(); setPhase("editing"); }}>
      {approvedEmailSignature ? "Confirmar firma por correo" : approvedContact ? "Confirmar WhatsApp aprobado en AUCO" : guardianReview ? "Confirmar revisión de alertas del Guardián" : "Confirmar aprobación manual de AUCO"}
    </Button>
  </div>;
  if (phase === "sending") return <p role="status">{approvedEmailSignature ? "Verificando el folio firmado y su certificado…" : "Registrando la revisión administrativa y consultando AUCO…"}</p>;
  if (phase === "check" || phase === "consulting") return <div>
    <p role="status">{result}</p>
    <Button variant="secondary" disabled={disabled || phase === "consulting"} onClick={() => void consult()}>Consultar solicitud</Button>
  </div>;
  if (phase === "finished") return <p role="status">{result}</p>;

  return <section className={styles.auco} aria-label={approvedEmailSignature ? "Confirmación de firma por correo en AUCO" : approvedContact ? "Confirmación del WhatsApp aprobado en AUCO" : guardianReview ? "Revisión de alertas del Guardián" : "Revisión administrativa de AUCO"}>
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <p>{approvedEmailSignature
        ? "Confirma el correo completo registrado para el cliente y la autorización del cambio de canal de firma. Tu revisión quedará registrada con tu cuenta de Administración Central."
        : approvedContact
        ? <>El WhatsApp anterior termina en <strong>{eligible.registeredSuffix}</strong> y el de AUCO en <strong>{eligible.suffix}</strong>. La confirmación quedará registrada con tu cuenta de Administración Central.</>
        : eligible.guardianPortalReview
        ? "Abre el mismo proceso en el portal de AUCO. Comprueba que el frente, el reverso y la selfie aparecen como Aceptada y que el estado figura como VALIDADO. Copia el código y explica cómo aclaraste las alertas, incluido el uso compartido del dispositivo cuando corresponda."
        : guardianReview
        ? "Abre la validación vigente en AUCO. Revisa las alertas de asociación de rostro o teléfono y explica cómo verificaste al titular y aclaraste las alertas presentes. Copia el código del proceso. Tu revisión quedará registrada con tu cuenta de Administración Central."
        : eligible.centralPortalReview
        ? "Comprueba que la validación vigente en AUCO figura como VALIDADO tras tu revisión de las fotos. Copia su código y registra cómo verificaste la identidad pese a los fallos de similitud. Tu revisión quedará registrada con tu cuenta de Administración Central."
        : "Abre la validación vigente en AUCO y copia su código. Tu revisión quedará registrada con tu cuenta de Administración Central."}</p>
      {approvedEmailSignature ? <label className={styles.aucoPhone}>Correo electrónico registrado
        <Input type="email" required autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254}
          disabled={disabled} value={verificationInput} aria-invalid={Boolean(verificationInput) && !validEvidence}
          onChange={event => { invalidateForm(); setVerificationInput(event.currentTarget.value); setConfirmed(false); }} />
        <span>Escribe el correo completo correspondiente a {eligible.emailMasked}.</span>
      </label> : approvedContact ? <label className={styles.aucoPhone}>WhatsApp aprobado en AUCO
        <Input type="tel" inputMode="numeric" required pattern="3[0-9]{9}" autoComplete="off" maxLength={10}
          disabled={disabled} value={verificationInput} aria-invalid={Boolean(verificationInput) && !validEvidence}
          onChange={event => { invalidateForm(); setVerificationInput(event.currentTarget.value); setConfirmed(false); }} />
        <span>Escribe los 10 dígitos completos del celular terminado en {eligible.suffix}, sin +57.</span>
      </label> :
      <label className={styles.aucoPhone}>Código del proceso en AUCO
        <Input type="text" required pattern="[a-zA-Z0-9_\x2d]{16}" autoComplete="off" autoCapitalize="none" spellCheck={false}
          maxLength={16} disabled={disabled} value={verificationInput} aria-invalid={Boolean(verificationInput) && !validEvidence}
          onChange={event => { invalidateForm(); setVerificationInput(event.currentTarget.value); setConfirmed(false); }} />
      </label>}
      <label className={styles.aucoPhone}>{approvedEmailSignature ? "Motivo de la autorización del cambio a correo" : approvedContact ? "Motivo de la confirmación del contacto" : guardianReview ? "Motivo y aclaración de las alertas" : "Motivo de la aprobación manual"}
        <Input type="text" required minLength={8} maxLength={500} autoComplete="off"
          disabled={disabled} value={reason} aria-invalid={Boolean(reason) && !validReason}
          onChange={event => { invalidateForm(); setReason(event.currentTarget.value); setConfirmed(false); }} />
        <span>{eligible.manualValidation ? "Explica cómo aclaraste la alerta de identidad y confirmaste que el titular autorizó el nuevo WhatsApp."
          : approvedEmailSignature ? "Describe cómo confirmaste que el mismo cliente autorizó y completó la firma por correo." : approvedContact ? "Describe cómo confirmaste que ese WhatsApp corresponde al mismo cliente." : guardianReview ? "Explica cómo comprobaste al titular y su WhatsApp autorizado y cómo aclaraste las alertas presentes antes de aprobar en AUCO." : "Describe el resultado de tu revisión de identidad."}</span>
      </label>
      <label className={styles.aucoConsent}>
        <input type="checkbox" required checked={confirmed} disabled={disabled || !validEvidence || !validReason}
          onChange={event => { invalidateForm(); setConfirmed(event.currentTarget.checked); }} />
        <span>{approvedEmailSignature
          ? "Confirmo que el correo registrado pertenece al mismo cliente, que autorizó el cambio de canal y que completó personalmente la firma del folio por correo electrónico."
          : eligible.manualValidation
          ? "Verifiqué la aprobación manual en AUCO y aclaré la alerta de identidad. Confirmo que este WhatsApp pertenece al mismo titular y que autorizó recibir allí el folio y el código de firma (OTP)."
          : approvedContact && eligible.email
          ? "Confirmo que el cliente autorizó este WhatsApp para la validación facial y su correo registrado para firmar el folio."
          : approvedContact
          ? "Confirmo que este WhatsApp pertenece al mismo cliente y que autorizó recibir allí el folio, la firma y el código de verificación (OTP)."
          : eligible.guardianPortalReview
          ? "Confirmo que verifiqué la identidad y el WhatsApp autorizado del titular, aclaré todas las alertas del Guardián y comprobé que AUCO presenta el frente, el reverso y la selfie como Aceptada en este mismo proceso VALIDADO."
          : guardianReview
          ? "Confirmo que el rostro y el WhatsApp pertenecen al titular, que aclaré todas las alertas presentes del Guardián y que aprobé manualmente la validación de este mismo proceso en AUCO."
          : "Confirmo que revisé la identidad de la clienta o el cliente en este mismo proceso y que aprobé manualmente la validación en AUCO pese a los fallos de similitud facial."}</span>
      </label>
      {approvedEmailSignature ? <p>Se comprobará la validación facial existente, la firma del mismo folio, la autenticación del cliente y la integridad del certificado.</p>
        : eligible.email ? <p>Si AUCO mantiene la aprobación, enviará un único folio para firma al correo registrado.</p>
        : <p>Si AUCO mantiene la aprobación y se verifican las evidencias, enviará un único folio para firma al WhatsApp terminado en <strong>{eligible.suffix}</strong>.</p>}
      {approvedContact && <p>Se utilizará la validación facial existente. El número registrado en la venta se conserva.</p>}
      <div className={styles.actions}>
        <Button type="submit" disabled={disabled || !validEvidence || !validReason || !confirmed}>
          {approvedEmailSignature ? "Confirmar y verificar firma por correo" : approvedContact ? "Confirmar contacto y enviar folio" : guardianReview ? "Confirmar alertas aclaradas y enviar folio" : "Confirmar aprobación y enviar folio"}
        </Button>
        <Button variant="secondary" onClick={() => { clearForm(); setPhase("idle"); onDismiss?.(); }}>Cancelar</Button>
      </div>
    </form>
  </section>;
}

export default function AnalystCenter() {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<AnalystCenterCase[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<AnalystCenterDetailResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const searchRequest = useRef<AbortController | null>(null);
  const detailRequest = useRef<AbortController | null>(null);
  const detailSection = useRef<HTMLElement>(null);
  useEffect(() => () => { searchRequest.current?.abort(); detailRequest.current?.abort(); }, []);

  async function select(item: Pick<AnalystCenterCase, "kind" | "id">) {
    detailRequest.current?.abort();
    const request = new AbortController();
    detailRequest.current = request;
    setSelected(`${item.kind}-${item.id}`);
    setDetail(null);
    setDetailError("");
    setDetailLoading(true);
    try {
      const response = await read<AnalystCenterDetailResponse>(`/api/aprobaciones/centro/expediente/${item.kind.toLowerCase()}/${item.id}`, request.signal);
      if (!request.signal.aborted) {
        if (response?.item?.id !== item.id || response.item.kind !== item.kind) {
          setDetailError("La respuesta no corresponde al expediente elegido. Vuelve a consultar.");
          return;
        }
        setDetail(response);
        requestAnimationFrame(() => detailSection.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
      }
    } catch (cause) {
      if (!request.signal.aborted) setDetailError(cause instanceof Error ? cause.message : "No se pudo abrir el crédito.");
    } finally {
      if (!request.signal.aborted) setDetailLoading(false);
    }
  }

  async function search() {
    const text = query.trim();
    if (text.length < 3 || text.length > 100) {
      setError("Escribe entre 3 y 100 caracteres para consultar.");
      return;
    }
    searchRequest.current?.abort();
    detailRequest.current?.abort();
    const request = new AbortController();
    searchRequest.current = request;
    setLoading(true);
    setSearched(false);
    setItems([]);
    setDetail(null);
    setSelected(null);
    setDetailLoading(false);
    setDetailError("");
    setError("");
    try {
      const response = await read<AnalystCenterSearchResponse>(`/api/aprobaciones/centro/buscar?q=${encodeURIComponent(text)}`, request.signal);
      if (!request.signal.aborted) {
        setItems(response.items);
        setSearched(true);
        if (response.items.length === 1) void select(response.items[0]);
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo realizar la consulta.");
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }

  const credit = detail?.item;
  const aucoCredit = credit?.kind === "CREDIT" && credit.signature?.provider === "AUCO";
  const aucoDraft = credit?.kind === "DRAFT" && credit.signature?.provider === "AUCO";
  const canImei = credit && (credit.capabilities.canChangeImei || credit.capabilities.canDispatchSignatureWithImei || credit.capabilities.canFinalizeImei || credit.capabilities.canConfirmReplacement);
  const canSignature = credit && (aucoDraft || aucoCredit || credit.capabilities.canUpdateContact ||
    credit.capabilities.canSendSignature || credit.capabilities.canResendSignature || credit.capabilities.canRedirectPendingSignature);
  const canSadmin = credit?.kind === "CREDIT" && !isExcludedCarteraCreditState(credit.status);
  const caseId = credit ? `${credit.kind === "CREDIT" ? "C" : "D"}-${credit.id}` : "";
  const caseParams = credit ? `caso=${encodeURIComponent(caseId)}&buscar=${encodeURIComponent(credit.numeroSadmin || credit.folio || credit.document || credit.number)}` : "";

  return <main className={styles.main}>
    <section className={styles.intro} aria-labelledby="analyst-center-title">
      <h1 id="analyst-center-title">Centro del analista</h1>
      <form className={styles.search} onSubmit={event => { event.preventDefault(); void search(); }} aria-label="Consultar crédito">
        <div className={styles.searchField}>
          <Search aria-hidden="true" />
          <Input type="search" aria-label="Buscar por cédula, crédito, Sadmin o IMEI" placeholder="Buscar por cédula, crédito, Sadmin o IMEI"
            maxLength={100} value={query} onChange={event => setQuery(event.target.value)} disabled={loading} />
        </div>
        <Button type="submit" disabled={loading}>{loading ? "Consultando…" : "Consultar"}</Button>
      </form>
    </section>

    {error && <div className={styles.error} role="alert">{error}</div>}
    {loading && <div className={styles.results}><LoadingState label="Consultando créditos..." /></div>}
    {searched && !items.length && <EmptyState className={styles.results} title="Sin resultados" description="No se encontraron créditos o solicitudes con ese identificador." />}
    {searched && items.length > 1 && <section className={styles.results} aria-label="Resultados de la consulta">
      <h2>Selecciona un crédito <span>({items.length} coincidencias)</span></h2>
      <div className={styles.resultList}>{items.map(item => <button type="button" key={`${item.kind}-${item.id}`} className={styles.result} aria-pressed={selected === `${item.kind}-${item.id}`} onClick={() => void select(item)}>
        <div><strong>{item.clientName}</strong><span>CC {identifier(item.document)} · Tel. {identifier(item.phone)}</span><span>{item.equipment} · IMEI {identifier(item.imei)}</span></div>
        <CreditNumber item={item} />
        <StatusPill tone={statusTone(item.status)}>{item.status}</StatusPill><ChevronRight aria-hidden="true" />
      </button>)}</div>
    </section>}
    {detailLoading && <div className={styles.results}><LoadingState label="Consultando expediente..." /></div>}
    {detailError && <div className={styles.error} role="alert">{detailError}<Button variant="secondary" onClick={() => { const item = items.find(item => `${item.kind}-${item.id}` === selected); if (item) void select(item); }}>Reintentar</Button></div>}
    {credit && <section ref={detailSection} className={styles.expedient} aria-label="Crédito consultado">
      <header><div><h2>{credit.clientName}</h2><StatusPill tone={statusTone(credit.status)}>{credit.status}</StatusPill></div><Button variant="ghost" aria-label="Cerrar crédito consultado" onClick={() => { setDetail(null); setSelected(null); }}><X aria-hidden="true" /></Button></header>
      <CreditNumber item={credit} />
      <dl className={styles.fields}><div><dt>Cédula</dt><dd>{identifier(credit.document)}</dd></div><div><dt>Teléfono</dt><dd>{identifier(credit.phone)}</dd></div><div><dt>Equipo</dt><dd>{credit.equipment || "No registrado"}</dd></div><div><dt>IMEI</dt><dd>{identifier(credit.imei)}</dd></div></dl>
      <div className={styles.actions}>
        {canImei && <Link href={`/dashboard/aprobaciones/cambio-imei?${caseParams}`}><Smartphone aria-hidden="true" />Cambio de IMEI<ArrowRight aria-hidden="true" /></Link>}
        {canSignature && <Link href={`/dashboard/aprobaciones/firma-seguro?${aucoDraft || aucoCredit ? `caso=${encodeURIComponent(caseId)}` : caseParams}`}><Signature aria-hidden="true" />Gestionar firma<ArrowRight aria-hidden="true" /></Link>}
        {canSadmin && <Link href={`/dashboard/aprobaciones/sadmin?buscar=${encodeURIComponent(credit.numeroSadmin || credit.folio || credit.document || credit.number)}`}><Database aria-hidden="true" />Creación Sadmin<ArrowRight aria-hidden="true" /></Link>}
        <Link href={`/dashboard/aprobaciones/solicitudes/${caseId}`}><ClipboardList aria-hidden="true" />Ver solicitud<ArrowRight aria-hidden="true" /></Link>
      </div>
      {(!aucoCredit && !aucoDraft && !canImei && credit.capabilities.reason) && <p className={styles.availability}>{credit.capabilities.reason}</p>}
      {(!aucoCredit && !canSignature && credit.capabilities.signatureReason) && <p className={styles.availability}>{credit.capabilities.signatureReason}</p>}
      {credit.kind === "CREDIT" ? <CreditWelcomeVoiceResult key={`welcome-voice:${credit.id}`} creditId={credit.id} /> : <div className={styles.welcome}><strong>Bienvenida por voz</strong><span>Disponible cuando finalice la creación del crédito.</span></div>}
    </section>}

    <nav className={styles.primaryModules} aria-label="Accesos principales">
      {primaryModules.map(({ href, title, icon: Icon }) => <Link className={styles.primaryModule} key={href} href={href}>
        <Icon aria-hidden="true" />
        <span>{title}</span>
      </Link>)}
    </nav>

    <div className={styles.groups}>
      <ModuleGroup id="analyst-operation" title="Operación" modules={operationModules} />
      <ModuleGroup id="analyst-followup" title="Seguimiento y control" modules={followUpModules} />
    </div>
  </main>;
}
