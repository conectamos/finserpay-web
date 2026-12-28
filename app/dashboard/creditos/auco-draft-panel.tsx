"use client";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { FileDown, FilePenLine, Info, MessageCircle, QrCode, RefreshCw, ScanFace } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, Input, StatusPill } from "@/app/_components/finser-ui";
import { canConsultAucoStatus, isAucoSummary, type AucoSummary } from "@/lib/auco/summary";
import { hasRequiredCreditAuthorizations, type CreditAuthorizationChoices } from "@/lib/credit-authorizations";
import CreditAuthorizationChecklist from "./credit-authorization-checklist";
import { preservesSignatureChannel, readProvider } from "./use-auco-process";
import styles from "./auco-draft-panel.module.css";

type Props = {
  draftId: number;
  summary: AucoSummary;
  onChange: (summary: AucoSummary) => void;
  authorizations: CreditAuthorizationChoices | null;
  registeredPhone: string;
  registeredEmail?: string;
  onAuthorizationsChange: (choices: CreditAuthorizationChoices) => void;
  prepareAuthorizations: () => Promise<void>;
};
type Access = { qr: string; expiresAt: number; revision: number };
type Action = "share" | "refresh" | "whatsapp" | "consult";
type Destination = {
  revision: number;
  suffix: string;
  proof: string;
  choice: "registered" | "alternate";
  alternatePhone: string;
  sameCustomer: boolean;
  signatureChannel: "whatsapp" | "email";
  signatureEmail?: string;
  emailSignatureProof?: string;
  sameEmailCustomer: boolean;
};

function readDestinationProof(summary: AucoSummary) {
  const value = summary.destinationProof;
  return summary.state === "READY" && summary.whatsappAvailable === true &&
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

function readEmailOffer(summary: AucoSummary, registeredEmail?: string) {
  const proof = summary.emailSignatureProof;
  if (summary.state !== "READY" || summary.emailSignatureAvailable !== true || !readDestinationProof(summary) ||
      typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof) || typeof registeredEmail !== "string" ||
      registeredEmail.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(registeredEmail)) return undefined;
  const [local, domain] = registeredEmail.split("@");
  const first = /^[a-zA-Z0-9]$/.test(local[0]) ? local[0] : "*";
  if (typeof summary.signatureEmailMasked !== "string" ||
      summary.signatureEmailMasked.toLowerCase() !== `${first}***@${domain}`.toLowerCase()) return undefined;
  return { email: registeredEmail, proof };
}

const progress = {
  READY: "Un solo acceso permite validar la identidad y, si se aprueba, revisar y firmar el folio de seis páginas.",
  SHARED: "El folio está reservado. El cliente puede escanear el QR para comenzar la validación facial.",
  FACE_RESERVED: "Preparando la validación facial. Espera antes de continuar.",
  FACE_PENDING: "El cliente debe completar la validación facial en su celular.",
  FACE_APPROVED: "Identidad confirmada. El cliente puede continuar con la firma en el mismo navegador.",
  SIGN_RESERVED: "Preparando el folio de seis páginas para la firma.",
  SIGN_PENDING: "El cliente puede revisar y firmar el folio en su celular.",
  SIGNED: "Contrato firmado. Se verificaron las seis páginas, el certificado y la integridad del PDF.",
  REVIEW: "La solicitud requiere revisión. No repitas la validación ni la firma.",
  BLOCKED: "El proceso está bloqueado. Solicita revisión antes de continuar.",
};

const chatProgress = {
  READY: "AUCO enviará la validación facial por WhatsApp. Al aprobarse, el cliente recibirá el folio de seis páginas para firmar en el mismo chat.",
  FACE_RESERVED: "AUCO está preparando la validación facial por WhatsApp.",
  FACE_PENDING: "El cliente debe completar la validación facial desde el mensaje de AUCO.",
  FACE_APPROVED: "Identidad confirmada. La solicitud de firma llegará al mismo chat de WhatsApp.",
  SIGN_RESERVED: "AUCO está preparando el folio de seis páginas para enviarlo al mismo chat.",
  SIGN_PENDING: "El cliente debe revisar y firmar el folio de seis páginas desde el chat de AUCO.",
};

const emailProgress = {
  FACE_RESERVED: "AUCO está preparando la validación facial por WhatsApp.",
  FACE_PENDING: "El cliente debe completar la validación facial desde el mensaje de AUCO. Después recibirá el folio por correo electrónico.",
  FACE_APPROVED: "Identidad confirmada. La solicitud de firma llegará al correo electrónico registrado.",
  SIGN_RESERVED: "AUCO está preparando el folio de seis páginas para enviarlo por correo electrónico.",
  SIGN_PENDING: "El cliente debe revisar y firmar el folio de seis páginas desde el enlace de AUCO recibido por correo electrónico.",
};

function consistent(s: unknown): s is AucoSummary {
  if (!isAucoSummary(s) || s.revision < 0 || typeof s.mobileActive !== "boolean" ||
      typeof s.verifying !== "boolean" || (s.ticketActive != null && typeof s.ticketActive !== "boolean") ||
      (s.channel !== undefined && s.channel !== "web" && s.channel !== "whatsapp") ||
      (s.whatsappAvailable !== undefined && typeof s.whatsappAvailable !== "boolean") ||
      (s.qrAvailable !== undefined && typeof s.qrAvailable !== "boolean") ||
      (s.signatureChannel !== undefined && (s.channel !== "whatsapp" || !["whatsapp", "email"].includes(s.signatureChannel))) ||
      (s.phoneSuffix !== undefined && (typeof s.phoneSuffix !== "string" || !/^\d{4}$/.test(s.phoneSuffix))) ||
      (s.channel === "whatsapp" && (s.mobileActive || s.ticketActive || s.state === "SHARED" ||
        "qr" in s || "expiresAt" in s)) ||
      "mobilePhone" in s || "mobileLink" in s ||
      (s.mobileActive && s.ticketActive) || (s.verifying && s.state !== "SIGN_PENDING") ||
      (s.folio != null && typeof s.folio !== "string")) return false;
  if (s.state === "REVIEW" || s.state === "BLOCKED") return !s.mobileActive && !s.ticketActive;
  if (s.signed && (s.mobileActive || s.ticketActive)) return false;
  return s.identityApproved === ["FACE_APPROVED", "SIGN_RESERVED", "SIGN_PENDING", "SIGNED"].includes(s.state);
}

function readAccess(s: AucoSummary & Partial<Access>): Access {
  const { qr, expiresAt, revision } = s;
  if (s.channel !== "web" || !s.ticketActive || s.mobileActive || s.verifying || !["SHARED", "FACE_PENDING", "FACE_APPROVED", "SIGN_PENDING"].includes(s.state) ||
      typeof qr !== "string" || qr.length > 250000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(qr) ||
      typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    throw Error("AUCO_ACCESS");
  }
  return { qr, expiresAt: Math.min(expiresAt, Date.now() + 300000), revision };
}

export default function AucoDraftPanel(props: Props) {
  if (!Number.isSafeInteger(props.draftId) || props.draftId < 1 || !consistent(props.summary)) {
    return <p role="alert">No se pudo comprobar la solicitud. Vuelve a abrir el borrador.</p>;
  }
  if (props.summary.withdrawalPending) {
    return (
      <section aria-label="Identidad y firma con AUCO" className={styles.panel}>
        <div className={styles.card} role="status">
          <h3>Solicitud pausada por desistimiento</h3>
          <p>Un analista o Administración Central debe revisar el desistimiento en Solicitudes.</p>
          <Link className="fp-ui-button is-secondary" href={`/dashboard/solicitudes?id=D-${props.draftId}`}>Ver en Solicitudes</Link>
        </div>
      </section>
    );
  }
  return <DraftAccess key={props.draftId + ":" + props.summary.processUuid} {...props} />;
}

function DraftAccess({
  draftId, summary, onChange, authorizations, registeredPhone, registeredEmail, onAuthorizationsChange, prepareAuthorizations,
}: Props) {
  const endpoint = `/api/creditos/borradores/${draftId}/auco`;
  const { state, revision, identityApproved, signed, mobileActive, ticketActive, verifying } = summary;
  const { channel, phoneSuffix, processUuid } = summary;
  const destinationProof = readDestinationProof(summary);
  const emailOffer = readEmailOffer(summary, registeredEmail);
  const emailSignatureProof = emailOffer?.proof;
  const signatureEmail = emailOffer?.email;
  const [issued, setIssued] = useState<Access | null>(null);
  const [confirmRevision, setConfirmRevision] = useState<number | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [checkedRevision, setCheckedRevision] = useState<number | null>(null);
  const [pendingAction, setPendingAction] = useState<Action | null>(null);
  const [error, setError] = useState<{ action: Action; message: string } | null>(null);
  const [authorizationSaveError, setAuthorizationSaveError] = useState("");
  const busy = pendingAction !== null;
  const flight = useRef<AbortController | null>(null);
  const latestRevision = useRef(revision);
  const latestProof = useRef(destinationProof);
  const latestSuffix = useRef(phoneSuffix);
  const latestEmailSignatureProof = useRef(emailSignatureProof);
  const latestSignatureEmail = useRef(signatureEmail);
  const prepareAuthorizationsRef = useRef(prepareAuthorizations);
  const destinationRef = useRef<Destination | null>(null);
  const dispatched = useRef(false);
  const stopped = state === "REVIEW" || state === "BLOCKED";
  const reserved = state === "FACE_RESERVED" || state === "SIGN_RESERVED";
  const whatsapp = channel === "whatsapp";
  const signingByEmail = whatsapp && summary.signatureChannel === "email";
  const rejected = summary.identityRejected === true;
  const canConsult = canConsultAucoStatus(summary);
  const tracking = whatsapp && !stopped && !signed && state !== "READY";
  const replacing = !!(ticketActive || mobileActive);
  const newAuthorizationDispatch = state === "READY" && !replacing;
  const authorizationsReady = !newAuthorizationDispatch || hasRequiredCreditAuthorizations(authorizations);
  const canSend = !whatsapp && !attempted && !replacing && state === "READY" &&
    summary.whatsappAvailable === true && !!phoneSuffix && !!destinationProof;
  const emailChoiceAvailable = !!destination && !!emailSignatureProof && !!signatureEmail &&
    destination.emailSignatureProof === emailSignatureProof && destination.signatureEmail === signatureEmail;
  const confirming = canSend && destination?.revision === revision && destination.suffix === phoneSuffix &&
    destination.proof === destinationProof && (destination.signatureChannel === "whatsapp" || emailChoiceAvailable);
  const validAlternatePhone = /^3\d{9}$/.test(destination?.alternatePhone ?? "");
  const destinationReady = confirming && (destination.choice === "registered" ||
    (validAlternatePhone && destination.sameCustomer)) &&
    (destination.signatureChannel === "whatsapp" || (emailChoiceAvailable && destination.sameEmailCustomer));
  const shareable = !whatsapp && !attempted && summary.qrAvailable === true &&
    !stopped && !signed && !reserved && !verifying;
  const access = shareable && ticketActive && !mobileActive && issued?.revision === revision ? issued : null;
  const issuedRevision = issued?.revision;
  const statusText = signingByEmail && state in emailProgress ? emailProgress[state as keyof typeof emailProgress]
    : (tracking || canSend) && state in chatProgress
    ? chatProgress[state as keyof typeof chatProgress] : progress[state];
  const whatsappFlow = whatsapp || attempted || (state === "READY" && summary.whatsappAvailable === true);
  const statusNote = rejected ? "AUCO invalidó la identidad. La solicitud quedó cerrada y no se puede continuar con la entrega."
    : verifying ? "Comprobando el PDF firmado y el certificado. No pidas otra firma."
    : canConsult && summary.identityRecorded && summary.pdfReview ? "La validación ya está registrada. Pide al analista que verifique el PDF del mismo folio en «Gestionar firma». No repitas la firma."
    : canConsult ? "Pide al analista que revise la solicitud en «Gestionar firma». El estado se actualizará automáticamente. No repitas la validación ni la firma."
    : attempted && state === "READY" ? "Confirma el estado del envío en AUCO antes de continuar."
    : state === "READY" && !canSend && !shareable ? "No hay un canal habilitado. Revisa los datos del cliente o actualiza el estado."
    : state === "READY" && canSend ? null : statusText;
  const faceStatus = rejected ? "Rechazada" : identityApproved ? "Validada" : summary.identityRecorded ? "Validación registrada" : stopped ? "Revisar"
    : state === "FACE_RESERVED" ? "Preparando" : state === "FACE_PENDING" ? "En validación" : "Por validar";
  const signatureStatus = rejected || (stopped && !summary.folio && !identityApproved) ? "No enviada" : signed ? "Verificada" : stopped ? "Revisar" : verifying ? "Verificando"
    : state === "SIGN_RESERVED" ? "Preparando" : state === "SIGN_PENDING" ? "Por firmar" : "Sin firmar";

  useEffect(() => {
    latestRevision.current = revision;
    latestProof.current = destinationProof;
    latestSuffix.current = phoneSuffix;
    latestEmailSignatureProof.current = emailSignatureProof;
    latestSignatureEmail.current = signatureEmail;
  }, [revision, destinationProof, phoneSuffix, emailSignatureProof, signatureEmail]);
  useEffect(() => {
    prepareAuthorizationsRef.current = prepareAuthorizations;
  }, [prepareAuthorizations]);
  useEffect(() => () => {
    destinationRef.current = null;
    flight.current?.abort();
  }, []);
  useEffect(() => {
    if (!issued) return;
    const expire = () => {
      if (Date.now() >= issued.expiresAt) setIssued(null);
    };
    const timer = window.setTimeout(expire, Math.max(0, issued.expiresAt - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [issued]);

  const request = useCallback(async (action: Action) => {
    if (flight.current || signed || revision !== latestRevision.current) return;
    if (action === "consult" ? !canConsult : stopped || (reserved && !tracking)) return;
    if ((action === "share" || action === "whatsapp") && (dispatched.current || error)) return;
    if ((action === "share" || action === "whatsapp") && !authorizationsReady) return;
    if (action === "share" && (!shareable || (replacing && confirmRevision !== revision))) return;
    if (action === "whatsapp") {
      if (!destinationReady || !destination || destinationRef.current !== destination || !destinationProof ||
          latestProof.current !== destinationProof || latestSuffix.current !== destination.suffix ||
          (destination.signatureChannel === "email" && (latestEmailSignatureProof.current !== destination.emailSignatureProof ||
            latestSignatureEmail.current !== destination.signatureEmail))) return;
    }
    const alternatePhone = action === "whatsapp" && destination?.choice === "alternate" ? destination.alternatePhone : undefined;
    const requestedSuffix = action === "whatsapp" ? alternatePhone?.slice(-4) ?? destination?.suffix : undefined;
    const requestedSignatureChannel = action === "whatsapp" ? destination?.signatureChannel : undefined;
    const controller = new AbortController();
    flight.current = controller;
    setPendingAction(action);
    setConfirmRevision(null);
    destinationRef.current = null;
    setDestination(null);
    setError(null);
    setAuthorizationSaveError("");
    if (action === "consult") setCheckedRevision(null);
    if (action === "share") setIssued(null);
    try {
      if ((action === "share" || action === "whatsapp") && newAuthorizationDispatch) {
        try {
          await prepareAuthorizationsRef.current();
        } catch {
          if (!controller.signal.aborted) {
            setAuthorizationSaveError("No se pudieron guardar las autorizaciones. Revisa los datos e intenta de nuevo.");
          }
          return;
        }
        if (controller.signal.aborted) return;
        if (latestRevision.current !== revision ||
            (action === "whatsapp" && (latestProof.current !== destinationProof || latestSuffix.current !== destination?.suffix ||
              (requestedSignatureChannel === "email" && (latestEmailSignatureProof.current !== destination?.emailSignatureProof ||
                latestSignatureEmail.current !== destination?.signatureEmail))))) {
          setAuthorizationSaveError("La solicitud cambió. Revisa el checklist antes de generar el acceso o enviar.");
          return;
        }
      }
      if (action === "whatsapp") {
        // A lost response does not mean that AUCO did not start the process.
        dispatched.current = true;
        setAttempted(true);
      }
      let result: unknown;
      if (action === "consult") {
        // Una consulta local no concilia con AUCO ni ordena el envío del folio.
        result = await readProvider(draftId, controller.signal);
        if (latestRevision.current !== revision) return;
      } else {
        const response = await fetch(endpoint, {
          method: "POST", cache: "no-store", credentials: "same-origin", mode: "same-origin", redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action === "whatsapp" ? {
            action, destinationProof,
            ...(alternatePhone ? { alternatePhone, sameCustomer: true } : {}),
            ...(requestedSignatureChannel === "email" ? { signatureChannel: "email", sameEmailCustomer: true,
              signatureEmail: destination?.signatureEmail, emailSignatureProof: destination?.emailSignatureProof } : {}),
          } : { action }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100000)]),
        });
        if (!response.ok) throw Error("AUCO_STATUS");
        result = await response.json();
      }
      if (controller.signal.aborted) return;
      if (!consistent(result) || result.processUuid !== processUuid ||
          result.revision < Math.max(revision, latestRevision.current) ||
          ((whatsapp || action === "whatsapp") && (result.channel !== "whatsapp" || result.state === "READY")) ||
          (action === "whatsapp" && result.phoneSuffix !== requestedSuffix) ||
          (action === "whatsapp" && (result.signatureChannel ?? "whatsapp") !== requestedSignatureChannel) ||
          (whatsapp && !preservesSignatureChannel(summary,result)) ||
          (action === "share" && result.channel !== "web")) throw Error("AUCO_STATUS");
      if (action === "consult") {
        if (result.state === "FACE_RESERVED") throw Error("AUCO_STATUS");
        if (canConsultAucoStatus(result)) {
          if (result.revision === revision && result.state !== state) throw Error("AUCO_STATUS");
          setCheckedRevision(result.revision);
          if (result.revision === revision) return;
        }
      }
      if (action !== "refresh" && result.revision <= revision) throw Error("AUCO_STATUS");
      const grant = action === "share" && result.ticketActive ? readAccess(result) : null;
      // Do not propagate QR, session, phone or other response-only data into the draft.
      const next: AucoSummary = {
        provider: "AUCO", state: result.state, processUuid: result.processUuid, revision: result.revision,
        identityApproved: result.identityApproved, signed: result.signed, verifying: result.verifying,
        identityRejected: result.identityRejected, identityRecorded: result.identityRecorded, canResume: result.canResume, withdrawalPending: result.withdrawalPending, pdfReview: result.pdfReview,
        ticketActive: result.ticketActive, mobileActive: result.mobileActive, folio: result.folio,
        financialTermsChecksum: result.financialTermsChecksum, remission: result.remission,
        channel: result.channel, whatsappAvailable: result.whatsappAvailable,
        qrAvailable: result.qrAvailable, phoneSuffix: result.phoneSuffix,
        ...(result.signatureChannel ? { signatureChannel: result.signatureChannel } : {}),
        ...(result.signatureChannelReconciled === true ? { signatureChannelReconciled: true } : {}),
        ...(readDestinationProof(result) ? { destinationProof: result.destinationProof } : {}),
        ...(readEmailOffer(result, registeredEmail) ? { emailSignatureAvailable: true, signatureEmailMasked: result.signatureEmailMasked,
          emailSignatureProof: result.emailSignatureProof } : {}),
      };
      latestRevision.current = next.revision;
      latestProof.current = next.destinationProof;
      onChange(next);
      if (grant) setIssued(grant);
      else if (!next.ticketActive || next.revision !== issuedRevision) setIssued(null);
    } catch {
      if (controller.signal.aborted) return;
      setIssued(null);
      setError({ action, message: action === "consult"
        ? "No se pudo consultar el estado. Vuelve a intentarlo sin repetir el envío."
        : dispatched.current || whatsapp
        ? "No se pudo confirmar el estado en AUCO. Actualiza la solicitud sin repetir el envío."
        : "No se pudo confirmar el estado. Actualiza antes de generar otro acceso." });
    } finally {
      if (!controller.signal.aborted) {
        flight.current = null;
        setPendingAction(null);
      }
    }
  }, [authorizationsReady, canConsult, destination, destinationReady, confirmRevision, destinationProof, draftId, endpoint, error,
    issuedRevision, newAuthorizationDispatch, onChange, processUuid,
    registeredEmail, replacing, reserved, revision, shareable, signed, state, stopped, summary, tracking, whatsapp]);

  function openDestination() {
    if (!canSend || !phoneSuffix || !destinationProof || busy || error || !authorizationsReady) return;
    const next: Destination = { revision, suffix: phoneSuffix, proof: destinationProof,
      choice: "registered", alternatePhone: "", sameCustomer: false, signatureChannel: "whatsapp",
      signatureEmail, emailSignatureProof, sameEmailCustomer: false };
    destinationRef.current = next;
    setDestination(next);
  }

  function editDestination(change: Partial<Pick<Destination, "choice" | "alternatePhone" | "sameCustomer" | "signatureChannel" | "sameEmailCustomer">>) {
    if (!destination || destinationRef.current !== destination || !confirming || busy) return;
    const next = { ...destination, ...change };
    destinationRef.current = next;
    setDestination(next);
  }

  function cancelDestination() {
    if (busy || destinationRef.current !== destination) return;
    destinationRef.current = null;
    setDestination(null);
  }

  // Local GETs replace the summary every 5 s. Keep the provider clock independent
  // of those renders, while always using the latest revision and abort guards.
  const latestRequest = useRef(request);
  useEffect(() => { latestRequest.current = request; }, [request]);
  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let timer: number;
    async function reconcile() {
      if (cancelled) return;
      await latestRequest.current("refresh");
      if (!cancelled) timer = window.setTimeout(reconcile, 15000);
    }
    timer = window.setTimeout(reconcile, 15000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [draftId, processUuid, tracking]);

  return (
    <section aria-label="Identidad y firma con AUCO" className={`${styles.panel} space-y-4`}>
      <CreditAuthorizationChecklist
        choices={authorizations}
        registeredPhone={registeredPhone}
        locked={!newAuthorizationDispatch || busy || attempted || Boolean(error && (error.action === "share" || error.action === "whatsapp"))}
        historical={!newAuthorizationDispatch}
        signed={signed}
        onChange={choices => {
          setAuthorizationSaveError("");
          onAuthorizationsChange(choices);
        }}
      />
      {authorizationSaveError && <p role="alert" className={styles.error}>{authorizationSaveError}</p>}
      <div className={styles.card}>
        <div className={styles.send}>
          <div>
            <h3>{rejected ? "Solicitud rechazada" : signed ? "Solicitud completada" : canConsult ? "Solicitud en revisión" : "Envía la solicitud al cliente"}</h3>
            {phoneSuffix && <p>WhatsApp terminado en <strong>{phoneSuffix}</strong></p>}
            {whatsapp && !rejected && <p>Firma por <strong>{signingByEmail ? "correo electrónico" : "WhatsApp"}</strong></p>}
            {summary.folio && <p>Folio {summary.folio}</p>}
          </div>
          {canSend && phoneSuffix && destinationProof && !error && (
            <Button disabled={busy || !authorizationsReady} variant="primary" className={styles.sendButton}
              onClick={openDestination}>
              <MessageCircle size={20} aria-hidden="true" />Enviar por WhatsApp
            </Button>
          )}
          {pendingAction === "whatsapp" && <p className={styles.sendStatus} role="status">Enviando validación por WhatsApp…</p>}
          {error && error.action !== "refresh" && !signed && !stopped && <p role="alert" className={styles.error}>{error.message}</p>}
        </div>

        {!rejected && !signed && (
          <Link className="fp-ui-button is-ghost" href={`/dashboard/solicitudes?id=D-${draftId}`}>
            Si el cliente desea desistir, abre la solicitud
          </Link>
        )}

        <div className={styles.timeline} aria-live="polite">
          <div className={styles.step}>
            <span className={styles.stateIcon}><ScanFace aria-hidden="true" /></span>
            <strong>Validación facial</strong>
            <StatusPill tone={rejected ? "danger" : identityApproved ? "positive" : stopped ? "warning" : "neutral"}>{faceStatus}</StatusPill>
          </div>
          <div className={styles.step}>
            <span className={styles.stateIcon}><FilePenLine aria-hidden="true" /></span>
            <div>
              <strong>Firma del folio</strong>
              {!rejected && <p>{signingByEmail ? "AUCO envía el folio al correo registrado después de validar la identidad por WhatsApp."
                : whatsappFlow ? "AUCO envía el folio después de validar la identidad." : "El cliente firma el folio después de validar su identidad."}</p>}
            </div>
            <StatusPill tone={signed ? "positive" : stopped && !rejected ? "warning" : "neutral"}>{signatureStatus}</StatusPill>
          </div>
        </div>

        {(statusNote || (mobileActive && !verifying && !reserved)) && (
          <div className={styles.feedback} role="status">
            {statusNote && <p>{statusNote}</p>}
            {mobileActive && !verifying && !reserved && <p>El cliente ya abrió el acceso. Puede continuar en el mismo navegador.</p>}
          </div>
        )}
        {access && (
          <div className={styles.qr}>
            <Image unoptimized src={access.qr} alt="QR personal de un solo uso para el cliente" width={220} height={220} />
            <div>
              <strong>Escanear con el celular del cliente</strong>
              <p>El QR vence a las {new Date(access.expiresAt).toLocaleTimeString("es-CO")}.</p>
              <p>La validación y la firma se completan en el mismo navegador.</p>
              <Button disabled={busy} variant="ghost" onClick={() => setIssued(null)}>Ocultar QR</Button>
            </div>
          </div>
        )}
        <div className={styles.actions}>
          {signed && <a className="fp-ui-button is-secondary" href={endpoint + "?pdf=1"} download>
            <FileDown size={18} aria-hidden="true" />Descargar folio firmado
          </a>}
          {shareable && !error && (
            <Button disabled={busy || confirming || !authorizationsReady} variant={replacing || canSend ? "secondary" : "primary"}
              onClick={() => replacing ? setConfirmRevision(revision) : request("share")}>
              <QrCode size={18} aria-hidden="true" />{replacing ? "Reemplazar acceso" : "Generar QR"}
            </Button>
          )}
          {canConsult && (
            <div className={styles.statusAction}>
              <Button disabled={busy} aria-busy={pendingAction === "consult"} variant="ghost" className={styles.refresh}
                onClick={() => request("consult")}>
                <RefreshCw size={16} aria-hidden="true" />{pendingAction === "consult" ? "Consultando…" : "Consultar estado"}
              </Button>
              {checkedRevision === revision && <p role="status">La solicitud sigue en revisión.</p>}
              {error?.action === "consult" && <p role="alert" className={styles.error}>{error.message}</p>}
            </div>
          )}
          {!stopped && !signed && (!reserved || tracking) && (
            <div className={styles.statusAction}>
              <Button disabled={busy || confirming} aria-busy={pendingAction === "refresh"} variant="ghost" className={styles.refresh}
                onClick={() => request("refresh")}>
                <RefreshCw size={16} aria-hidden="true" />{pendingAction === "refresh" ? "Comprobando…" : "Actualizar estado"}
              </Button>
              {error?.action === "refresh" && <p role="alert" className={styles.error}>{error.message}</p>}
            </div>
          )}
        </div>
      </div>
      {whatsappFlow && !rejected && (
        <p className={styles.codeNote}><Info size={18} aria-hidden="true" />{signingByEmail
          ? "Si AUCO solicita un código personal para firmar, el cliente debe ingresarlo únicamente en el acceso oficial que recibió por correo."
          : "Si AUCO solicita un código personal, el cliente debe ingresarlo únicamente en el chat oficial de AUCO."}</p>
      )}
      {confirming && destination && !error && (
        <ConfirmDialog open busy={busy} title={destination.choice === "registered"
          ? "¿Enviar al WhatsApp terminado en " + phoneSuffix + "?"
          : "¿Enviar al otro WhatsApp del cliente?"}
          description={destination.signatureChannel === "email"
            ? "AUCO enviará primero la validación facial por WhatsApp. Cuando apruebe la identidad, enviará el folio al correo registrado que autorizó el cliente."
            : "Confirma con el cliente que este es su número y que autoriza el contacto por WhatsApp y la validación facial, la firma y el código de verificación. Si AUCO aprueba la identidad, enviará el folio para firmar al mismo chat."}
          confirmLabel="Confirmar y enviar" confirmDisabled={!destinationReady || !authorizationsReady} onCancel={cancelDestination}
          onConfirm={() => request("whatsapp")}>
          <fieldset className="mt-4 space-y-3" disabled={busy}>
            <legend className="mb-2 text-sm font-semibold">Elige el WhatsApp de la solicitud</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="auco-initial-destination" value="registered" checked={destination.choice === "registered"}
                onChange={() => editDestination({ choice: "registered", alternatePhone: "", sameCustomer: false, sameEmailCustomer: false })} />
              Número registrado terminado en {phoneSuffix}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="auco-initial-destination" value="alternate" checked={destination.choice === "alternate"}
                onChange={() => editDestination({ choice: "alternate", alternatePhone: "", sameCustomer: false, sameEmailCustomer: false })} />
              Otro WhatsApp del mismo cliente
            </label>
            {destination.choice === "alternate" && <>
              <label className="block space-y-1 text-sm">
                <span className="font-semibold">Nuevo WhatsApp</span>
                <Input type="tel" inputMode="numeric" autoComplete="off" maxLength={10} pattern="3[0-9]{9}"
                  value={destination.alternatePhone} aria-invalid={!!destination.alternatePhone && !validAlternatePhone}
                  aria-describedby="auco-initial-phone-help"
                  onChange={event => editDestination({ alternatePhone: event.currentTarget.value, sameCustomer: false, sameEmailCustomer: false })} />
                <span id="auco-initial-phone-help" className="block text-[var(--fp-muted)]">Escribe 10 dígitos que empiecen por 3, sin +57. El número de la venta no cambia.</span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={destination.sameCustomer} disabled={!validAlternatePhone}
                  onChange={event => editDestination({ sameCustomer: event.currentTarget.checked })} />
                <span>{destination.signatureChannel === "email"
                  ? "Confirmo que este WhatsApp pertenece al mismo cliente y que autorizó recibir allí la validación facial."
                  : "Confirmo que este WhatsApp pertenece al mismo cliente y que autorizó recibir allí la validación facial, la firma y el código de verificación."}</span>
              </label>
            </>}
          </fieldset>
          {emailChoiceAvailable && <fieldset className="mt-4 space-y-3" disabled={busy}>
            <legend className="mb-2 text-sm font-semibold">Canal para firmar el folio</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="auco-signature-channel" value="whatsapp" checked={destination.signatureChannel === "whatsapp"}
                onChange={() => editDestination({ signatureChannel: "whatsapp", sameCustomer: false, sameEmailCustomer: false })} />
              WhatsApp
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="auco-signature-channel" value="email" checked={destination.signatureChannel === "email"}
                onChange={() => editDestination({ signatureChannel: "email", sameCustomer: false, sameEmailCustomer: false })} />
              Correo electrónico registrado
            </label>
            {destination.signatureChannel === "email" && <div className="space-y-2 text-sm">
              <p className="break-all">Correo de firma <strong>{destination.signatureEmail}</strong></p>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={destination.sameEmailCustomer}
                  onChange={event => editDestination({ sameEmailCustomer: event.currentTarget.checked })} />
                <span>Confirmo que este correo pertenece al mismo cliente y que autorizó recibir allí el folio, la firma y el código de verificación.</span>
              </label>
            </div>}
          </fieldset>}
        </ConfirmDialog>
      )}
      {shareable && replacing && confirmRevision === revision && (
        <ConfirmDialog open busy={busy} title="¿Reemplazar el acceso del cliente?"
          description="El QR anterior dejará de funcionar. Si el cliente ya inició, su sesión se cerrará. Genera otro acceso solo si lo necesita."
          confirmLabel="Revocar y generar acceso" onCancel={() => setConfirmRevision(null)}
          onConfirm={() => request("share")} />
      )}
    </section>
  );
}
