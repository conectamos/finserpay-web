"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, FileDown, FilePenLine, MessageCircle, QrCode, RefreshCw } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, StatusPill } from "@/app/_components/finser-ui";
import { isAucoSummary, type AucoSummary } from "@/lib/auco/summary";
import styles from "./equipment-signature.module.css";

type Props = { draftId: number; summary: AucoSummary; onChange: (summary: AucoSummary) => void };
type Access = { qr: string; expiresAt: number; revision: number };
type Action = "share" | "refresh" | "whatsapp";

function readDestinationProof(summary: AucoSummary) {
  const value = summary.destinationProof;
  return summary.state === "READY" && summary.whatsappAvailable === true &&
    typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : undefined;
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

function consistent(s: unknown): s is AucoSummary {
  if (!isAucoSummary(s) || s.revision < 0 || typeof s.mobileActive !== "boolean" ||
      typeof s.verifying !== "boolean" || (s.ticketActive != null && typeof s.ticketActive !== "boolean") ||
      (s.channel !== undefined && s.channel !== "web" && s.channel !== "whatsapp") ||
      (s.whatsappAvailable !== undefined && typeof s.whatsappAvailable !== "boolean") ||
      (s.qrAvailable !== undefined && typeof s.qrAvailable !== "boolean") ||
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
  return <DraftAccess key={props.draftId + ":" + props.summary.processUuid} {...props} />;
}

function DraftAccess({ draftId, summary, onChange }: Props) {
  const endpoint = `/api/creditos/borradores/${draftId}/auco`;
  const { state, revision, identityApproved, signed, mobileActive, ticketActive, verifying } = summary;
  const { channel, phoneSuffix, processUuid } = summary;
  const destinationProof = readDestinationProof(summary);
  const [issued, setIssued] = useState<Access | null>(null);
  const [confirmRevision, setConfirmRevision] = useState<number | null>(null);
  const [destination, setDestination] = useState<{ revision: number; suffix: string; proof: string } | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const latestRevision = useRef(revision);
  const latestProof = useRef(destinationProof);
  const dispatched = useRef(false);
  const stopped = state === "REVIEW" || state === "BLOCKED";
  const reserved = state === "FACE_RESERVED" || state === "SIGN_RESERVED";
  const whatsapp = channel === "whatsapp";
  const tracking = whatsapp && !stopped && !signed && state !== "READY";
  const replacing = !!(ticketActive || mobileActive);
  const canSend = !whatsapp && !attempted && !replacing && state === "READY" &&
    summary.whatsappAvailable === true && !!phoneSuffix && !!destinationProof;
  const confirming = canSend && destination?.revision === revision && destination.suffix === phoneSuffix &&
    destination.proof === destinationProof;
  const shareable = !whatsapp && !attempted && summary.qrAvailable === true &&
    !stopped && !signed && !reserved && !verifying;
  const access = shareable && ticketActive && !mobileActive && issued?.revision === revision ? issued : null;
  const issuedRevision = issued?.revision;
  const statusText = (tracking || canSend) && state in chatProgress
    ? chatProgress[state as keyof typeof chatProgress] : progress[state];

  useEffect(() => {
    latestRevision.current = revision;
    latestProof.current = destinationProof;
  }, [revision, destinationProof]);
  useEffect(() => () => flight.current?.abort(), []);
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
    if (flight.current || stopped || signed || (reserved && !tracking) || revision !== latestRevision.current) return;
    if (action !== "refresh" && (dispatched.current || error)) return;
    if (action === "share" && (!shareable || (replacing && confirmRevision !== revision))) return;
    if (action === "whatsapp") {
      if (!confirming || !destinationProof || latestProof.current !== destinationProof) return;
      // A lost response does not mean that AUCO did not start the process.
      dispatched.current = true;
      setAttempted(true);
    }
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setConfirmRevision(null);
    setDestination(null);
    setError("");
    if (action === "share") setIssued(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", credentials: "same-origin", mode: "same-origin", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "whatsapp" ? { action, destinationProof } : { action }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100000)]),
      });
      if (!response.ok) throw Error("AUCO_STATUS");
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!consistent(result) || result.processUuid !== processUuid ||
          result.revision < Math.max(revision, latestRevision.current) ||
          ((whatsapp || action === "whatsapp") && (result.channel !== "whatsapp" || result.state === "READY")) ||
          (action !== "refresh" && result.revision <= revision) ||
          (action === "share" && result.channel !== "web")) throw Error("AUCO_STATUS");
      const grant = action === "share" && result.ticketActive ? readAccess(result) : null;
      // Do not propagate QR, session, phone or other response-only data into the draft.
      const next: AucoSummary = {
        provider: "AUCO", state: result.state, processUuid: result.processUuid, revision: result.revision,
        identityApproved: result.identityApproved, signed: result.signed, verifying: result.verifying,
        ticketActive: result.ticketActive, mobileActive: result.mobileActive, folio: result.folio,
        financialTermsChecksum: result.financialTermsChecksum, remission: result.remission,
        channel: result.channel, whatsappAvailable: result.whatsappAvailable,
        qrAvailable: result.qrAvailable, phoneSuffix: result.phoneSuffix,
        ...(readDestinationProof(result) ? { destinationProof: result.destinationProof } : {}),
      };
      latestRevision.current = next.revision;
      latestProof.current = next.destinationProof;
      onChange(next);
      if (grant) setIssued(grant);
      else if (!next.ticketActive || next.revision !== issuedRevision) setIssued(null);
    } catch {
      if (controller.signal.aborted) return;
      setIssued(null);
      setError(dispatched.current || whatsapp
        ? "No se pudo confirmar el estado en AUCO. Actualiza la solicitud sin repetir el envío."
        : "No se pudo confirmar el estado. Actualiza antes de generar otro acceso.");
    } finally {
      if (!controller.signal.aborted) {
        flight.current = null;
        setBusy(false);
      }
    }
  }, [confirming, confirmRevision, destinationProof, endpoint, error, issuedRevision, onChange, processUuid,
    replacing, reserved, revision, shareable, signed, stopped, tracking, whatsapp]);

  useEffect(() => {
    if (!tracking) return;
    let cancelled = false;
    let timer: number;
    async function reconcile() {
      if (cancelled) return;
      await request("refresh");
      if (!cancelled) timer = window.setTimeout(reconcile, 15000);
    }
    timer = window.setTimeout(reconcile, 15000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [request, tracking]);

  return (
    <section aria-label="Identidad y firma con AUCO" className="flex flex-col gap-4 text-[var(--fp-graphite)]">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-lg font-bold">Identidad y firma</h3>
          <p className="mt-1 text-sm text-[var(--fp-muted)]">AUCO{summary.folio ? " · Folio " + summary.folio : ""}</p>
        </div>
        <Image alt="" width={110} height={82} className="hidden sm:block"
          src={signed ? "/assets/creditos/identity-signature-confirmed-mascot.png" : "/assets/creditos/client-validation-peek-mascot.png"} />
      </div>
      <div className={styles.signatureStates}>
        <div>
          <span className={styles.stateIcon}><Camera aria-hidden="true" /></span>
          <div><strong>Identidad facial</strong><p>
            <StatusPill tone={identityApproved ? "positive" : stopped ? "warning" : "neutral"}>
              {identityApproved ? "Confirmada" : stopped ? "Revisar" : state === "READY" ? "Por validar" : "En curso"}
            </StatusPill>
          </p></div>
        </div>
        <div>
          <span className={styles.stateIcon}><FilePenLine aria-hidden="true" /></span>
          <div><strong>Firma del folio</strong><p>
            <StatusPill tone={signed ? "positive" : stopped ? "warning" : "neutral"}>
              {signed ? "Verificada" : stopped ? "Revisar" : verifying ? "Verificando" : state === "SIGN_PENDING" ? "Por firmar" : "Sin firmar"}
            </StatusPill>
          </p></div>
        </div>
      </div>
      <div role="status" aria-live="polite">
        {verifying ? "Comprobando el PDF firmado y el certificado. No pidas otra firma."
          : attempted && state === "READY" ? "Confirma el estado del envío en AUCO antes de continuar."
          : state === "READY" && !canSend && !shareable ? "No hay un canal habilitado. Revisa los datos del cliente o actualiza el estado."
          : statusText}
        {(canSend || tracking) && !verifying && (
          <div className="mt-2 space-y-1 text-sm text-[var(--fp-muted)]">
            {phoneSuffix && <p>WhatsApp del cliente terminado en <strong>{phoneSuffix}</strong>.</p>}
            <p>Si AUCO solicita un código personal, el cliente debe ingresarlo únicamente en el chat oficial de AUCO. No se lo pidas.</p>
            {tracking && <p>El estado se actualiza automáticamente.</p>}
          </div>
        )}
        {mobileActive && !verifying && !reserved && (
          <p className="mt-1 text-sm text-[var(--fp-muted)]">El cliente ya abrió el acceso. Puede continuar en el mismo navegador.</p>
        )}
      </div>
      {access && (
        <div className="flex flex-col items-center gap-4 border-y border-[var(--fp-border)] py-3 sm:flex-row sm:gap-6">
          <Image unoptimized src={access.qr} alt="QR personal de un solo uso para el cliente" width={220} height={220} />
          <div className="space-y-3 text-center sm:text-left">
            <strong>Escanear con el celular del cliente</strong>
            <p>El QR vence a las {new Date(access.expiresAt).toLocaleTimeString("es-CO")}.</p>
            <p className="text-sm text-[var(--fp-muted)]">La validación y la firma se completan en el mismo navegador.</p>
            <Button disabled={busy} variant="ghost" onClick={() => setIssued(null)}>Ocultar QR</Button>
          </div>
        </div>
      )}
      {error && !signed && !stopped && <p role="alert" className="text-[var(--fp-danger)]">{error}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {signed && <a className="fp-ui-button is-secondary" href={endpoint + "?pdf=1"} download>
          <FileDown size={18} aria-hidden="true" />Descargar folio firmado
        </a>}
        {canSend && phoneSuffix && destinationProof && !error && (
          <Button disabled={busy} variant="primary" onClick={() => setDestination({ revision, suffix: phoneSuffix, proof: destinationProof })}>
            <MessageCircle size={18} aria-hidden="true" />Enviar por WhatsApp
          </Button>
        )}
        {shareable && !error && (
          <Button disabled={busy || confirming} variant={replacing || canSend ? "secondary" : "primary"}
            onClick={() => replacing ? setConfirmRevision(revision) : request("share")}>
            <QrCode size={18} aria-hidden="true" />{replacing ? "Reemplazar acceso" : "Generar QR"}
          </Button>
        )}
        {!stopped && !signed && (!reserved || tracking) && (
          <Button disabled={busy || confirming} variant="secondary" onClick={() => request("refresh")}>
            <RefreshCw size={18} aria-hidden="true" />{busy ? "Comprobando…" : "Actualizar estado"}
          </Button>
        )}
      </div>
      {confirming && !error && (
        <ConfirmDialog open busy={busy} title={"¿Enviar al WhatsApp terminado en " + phoneSuffix + "?"}
          description="Confirma con el cliente que este es su número y que autoriza el contacto por WhatsApp y la validación facial. Si AUCO aprueba la identidad, enviará el folio para firmar al mismo chat."
          confirmLabel="Confirmar y enviar" onCancel={() => setDestination(null)}
          onConfirm={() => request("whatsapp")} />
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
