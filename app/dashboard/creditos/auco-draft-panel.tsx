"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { Camera, FileDown, FilePenLine, MessageCircle, QrCode, RefreshCw } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, StatusPill } from "@/app/_components/finser-ui";
import { isAucoSummary, type AucoSummary } from "@/lib/auco/summary";
import styles from "./equipment-signature.module.css";

type Props = { draftId: number; summary: AucoSummary; onChange: (summary: AucoSummary) => void };
type Access = { qr: string; mobileLink: string; mobilePhone: string; expiresAt: number; revision: number };

const progress = {
  READY: "Un solo acceso permite validar la identidad y, si se aprueba, revisar y firmar el folio de seis páginas.",
  SHARED: "El folio está reservado. El cliente puede abrir el enlace para comenzar la validación facial.",
  FACE_RESERVED: "Preparando la validación facial. Espera antes de continuar.",
  FACE_PENDING: "El cliente debe completar la validación facial en su celular.",
  FACE_APPROVED: "Identidad confirmada. El cliente puede continuar con la firma en el mismo navegador.",
  SIGN_RESERVED: "Preparando el folio de seis páginas para la firma.",
  SIGN_PENDING: "El cliente puede revisar y firmar el folio en su celular.",
  SIGNED: "Contrato firmado. Se verificaron las seis páginas, el certificado y la integridad del PDF.",
  REVIEW: "La solicitud requiere revisión. No repitas la validación ni la firma.",
  BLOCKED: "El proceso está bloqueado. Solicita revisión antes de continuar.",
};

function consistent(s: unknown): s is AucoSummary {
  if (!isAucoSummary(s) || s.revision < 0 || typeof s.mobileActive !== "boolean" ||
      typeof s.verifying !== "boolean" || (s.ticketActive != null && typeof s.ticketActive !== "boolean") ||
      (s.mobileActive && s.ticketActive) || (s.verifying && s.state !== "SIGN_PENDING") ||
      (s.folio != null && typeof s.folio !== "string")) return false;
  if (s.state === "REVIEW" || s.state === "BLOCKED") return !s.mobileActive && !s.ticketActive;
  if (s.signed && (s.mobileActive || s.ticketActive)) return false;
  return s.identityApproved === ["FACE_APPROVED", "SIGN_RESERVED", "SIGN_PENDING", "SIGNED"].includes(s.state);
}

function readAccess(s: AucoSummary & Partial<Access>): Access {
  const { qr, mobilePhone, mobileLink, expiresAt, revision } = s;
  if (!s.ticketActive || s.mobileActive || s.verifying || !["SHARED", "FACE_PENDING", "FACE_APPROVED", "SIGN_PENDING"].includes(s.state) ||
      typeof qr !== "string" || qr.length > 250000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(qr) ||
      typeof mobilePhone !== "string" || !/^\+573\d{9}$/.test(mobilePhone) ||
      typeof mobileLink !== "string" || !/^https:\/\/finserpay\.com\/auco\/movil#[A-Za-z0-9_-]{43}$/.test(mobileLink) ||
      typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
    throw Error("AUCO_ACCESS");
  }
  return { qr, mobilePhone, mobileLink, expiresAt: Math.min(expiresAt, Date.now() + 300000), revision };
}

// Never put the one-use link into a prefetchable href or the advisor's URL.
function openWhatsApp(access: Access) {
  if (Date.now() >= access.expiresAt) return;
  const message = "FINSER PAY · Enlace personal de un solo uso para tu solicitud de crédito. " +
    "Ábrelo en tu celular en los próximos 5 minutos. No lo compartas.\n" + access.mobileLink;
  const chat = document.createElement("a");
  chat.href = "https://wa.me/" + access.mobilePhone.slice(1) + "?text=" + encodeURIComponent(message);
  chat.target = "_blank";
  chat.rel = "noopener noreferrer";
  chat.referrerPolicy = "no-referrer";
  chat.click();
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
  const [issued, setIssued] = useState<Access | null>(null);
  const [confirmRevision, setConfirmRevision] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const flight = useRef<AbortController | null>(null);
  const latestRevision = useRef(revision);
  const stopped = state === "REVIEW" || state === "BLOCKED";
  const reserved = state === "FACE_RESERVED" || state === "SIGN_RESERVED";
  const shareable = !stopped && !signed && !reserved && !verifying;
  const access = shareable && ticketActive && !mobileActive && issued?.revision === revision ? issued : null;
  const replacing = !!(ticketActive || mobileActive);

  useEffect(() => { latestRevision.current = revision; }, [revision]);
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

  async function request(action: "share" | "refresh") {
    if (flight.current || stopped || signed || reserved) return;
    if (action === "share" && (!shareable || (replacing && confirmRevision !== revision))) return;
    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    setConfirmRevision(null);
    setError("");
    if (action === "share") setIssued(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", cache: "no-store", credentials: "same-origin", mode: "same-origin", redirect: "error",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(100000)]),
      });
      if (!response.ok) throw Error("AUCO_STATUS");
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!consistent(result) || result.processUuid !== summary.processUuid ||
          result.revision < Math.max(revision, latestRevision.current)) throw Error("AUCO_STATUS");
      // Do not propagate QR, session, phone or other response-only data into the draft.
      const next: AucoSummary = {
        provider: "AUCO", state: result.state, processUuid: result.processUuid, revision: result.revision,
        identityApproved: result.identityApproved, signed: result.signed, verifying: result.verifying,
        ticketActive: result.ticketActive, mobileActive: result.mobileActive, folio: result.folio,
        financialTermsChecksum: result.financialTermsChecksum, remission: result.remission,
      };
      onChange(next);
      if (action === "share" && next.ticketActive) setIssued(readAccess(result));
      else if (!next.ticketActive || next.revision !== issued?.revision) setIssued(null);
    } catch {
      if (controller.signal.aborted) return;
      setIssued(null);
      setError("No se pudo confirmar el estado. Actualiza antes de generar otro acceso.");
    } finally {
      if (!controller.signal.aborted) {
        flight.current = null;
        setBusy(false);
      }
    }
  }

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
        {verifying ? "Comprobando el PDF firmado y el certificado. No pidas otra firma." : progress[state]}
        {mobileActive && !verifying && !reserved && (
          <p className="mt-1 text-sm text-[var(--fp-muted)]">El cliente ya abrió el acceso. Puede continuar en el mismo navegador.</p>
        )}
      </div>
      {access && (
        <div className="flex flex-col items-center gap-4 border-y border-[var(--fp-border)] py-3 sm:flex-row sm:gap-6">
          <Image unoptimized src={access.qr} alt="QR personal de un solo uso para el cliente" width={220} height={220} />
          <div className="space-y-3 text-center sm:text-left">
            <strong>Escanear o abrir desde WhatsApp</strong>
            <p>El mismo acceso vence a las {new Date(access.expiresAt).toLocaleTimeString("es-CO")}.</p>
            <p className="text-sm text-[var(--fp-muted)]">
              Verifica el número terminado en <strong>{access.mobilePhone.slice(-4)}</strong> con el cliente.
              Para compartir el enlace, confirma el destinatario y pulsa Enviar en el chat.
            </p>
            <div className="flex flex-wrap justify-center gap-2 sm:justify-start">
              <Button disabled={busy} onClick={() => openWhatsApp(access)}>
                <MessageCircle size={18} aria-hidden="true" />Abrir WhatsApp
              </Button>
              <Button disabled={busy} variant="ghost" onClick={() => setIssued(null)}>Ocultar QR</Button>
            </div>
          </div>
        </div>
      )}
      {error && !signed && !stopped && <p role="alert" className="text-[var(--fp-danger)]">{error}</p>}
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {signed && <a className="fp-ui-button is-secondary" href={endpoint + "?pdf=1"} download>
          <FileDown size={18} aria-hidden="true" />Descargar folio firmado
        </a>}
        {shareable && !error && (
          <Button disabled={busy} variant={replacing ? "secondary" : "primary"}
            onClick={() => replacing ? setConfirmRevision(revision) : request("share")}>
            <QrCode size={18} aria-hidden="true" />{replacing ? "Reemplazar acceso" : "Generar QR y enlace"}
          </Button>
        )}
        {!stopped && !signed && !reserved && (
          <Button disabled={busy} variant="secondary" onClick={() => request("refresh")}>
            <RefreshCw size={18} aria-hidden="true" />{busy ? "Comprobando…" : "Actualizar estado"}
          </Button>
        )}
      </div>
      {shareable && replacing && confirmRevision === revision && (
        <ConfirmDialog open busy={busy} title="¿Reemplazar el acceso del cliente?"
          description="El QR y el enlace anteriores dejarán de funcionar. Si el cliente ya inició, su sesión se cerrará. Genera otro acceso solo si lo necesita."
          confirmLabel="Revocar y generar acceso" onCancel={() => setConfirmRevision(null)}
          onConfirm={() => request("share")} />
      )}
    </section>
  );
}
