"use client";

import { useCallback, useState } from "react";
import { Expand, FileSignature, ImageOff, ImageIcon, RefreshCw, Replace } from "lucide-react";
import { Button, Select } from "@/app/_components/finser-ui";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { creditDisplayNumber } from "@/lib/credit-display-number";
import ApprovalEvidenceCorrection from "./approval-evidence-correction";
import LastPdfPagePreview from "./last-pdf-page-preview";
import type { ApprovalDetail } from "./approval-client";
import styles from "./approval-evidence-workspace.module.css";

type Evidence = ApprovalDetail["evidence"][number];
const SIGNATURE_KEY = "firma-contrato";
type Props = {
  detail: ApprovalDetail; readOnly: boolean; disabled: boolean;
  onUpdated: () => Promise<void>; onBusyChange: (busy: boolean) => void;
};

function EvidenceImage({ item, clientName, thumbnail = false }: {
  item: Evidence; clientName: string; thumbnail?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [retry, setRetry] = useState(0);
  const href = retry ? `${item.href}${item.href.includes("?") ? "&" : "?"}retry=${retry}` : item.href;
  return <div className={thumbnail ? styles.thumbnailImage : styles.evidenceImage} aria-busy={!thumbnail && item.available && !failed && !loaded}>
    {item.available && !failed ? <>
      {!thumbnail && !loaded ? <span className={styles.imageLoading} role="status"><RefreshCw size={20} aria-hidden="true" />Cargando evidencia…</span> : null}
      {/* Fetch the authenticated original directly, never through a public optimizer. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={href} src={href} alt={thumbnail ? "" : `${item.label} de ${clientName}`} onLoad={() => setLoaded(true)} onError={() => { setFailed(true); setLoaded(false); }} />
    </> : <div className={styles.missingImage}>
      <ImageOff size={thumbnail ? 22 : 38} aria-hidden="true" />
      {!thumbnail ? <><p role={failed ? "alert" : undefined}>{failed ? "No se pudo cargar la evidencia" : `${item.label}: archivo no disponible`}</p>
        {failed ? <Button variant="secondary" onClick={() => { setRetry(value => value + 1); setFailed(false); }}>Reintentar</Button> : null}</> : null}
    </div>}
  </div>;
}

function EvidenceViewer({ detail, readOnly, disabled, onUpdated, onBusyChange }: Props) {
  const [selectedKey, setSelectedKey] = useState(detail.evidence[0]?.key || "");
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const signatureSelected = selectedKey === SIGNATURE_KEY;
  const selected = signatureSelected ? undefined : detail.evidence.find(item => item.key === selectedKey) || detail.evidence[0];
  const handleBusy = useCallback((busy: boolean) => { setCorrectionBusy(busy); onBusyChange(busy); }, [onBusyChange]);
  const versionKey = `${detail.id}:${detail.review.reviewHash}`;
  const replaceAllowed = !readOnly && detail.capabilities.canCorrectEvidence;
  const controlsDisabled = disabled || correctionBusy;
  const signatureAvailable = detail.document.available && Boolean(detail.document.href);
  const selectedLabel = signatureSelected ? "Firma del contrato" : selected?.label;
  const selectedHref = signatureSelected ? signatureAvailable ? detail.document.href : null : selected?.available ? selected.href : null;
  function selectEvidence(key: string) {
    if (controlsDisabled || key !== SIGNATURE_KEY && !detail.evidence.some(item => item.key === key)) return;
    setSelectedKey(key);
  }

  return <section className={styles.viewer} aria-label="Visor de evidencias">
    <div className={styles.viewerToolbar}>
      <label className={styles.evidenceSelector}>{signatureSelected ? <FileSignature size={21} aria-hidden="true" /> : <ImageIcon size={21} aria-hidden="true" />}<span className="sr-only">Evidencia seleccionada</span>
        <Select aria-label="Evidencia seleccionada" value={signatureSelected ? SIGNATURE_KEY : selected?.key || ""} disabled={controlsDisabled} onChange={event => selectEvidence(event.target.value)}>
          {detail.evidence.map(item => <option key={item.key} value={item.key}>{item.label}{item.available ? "" : " · No disponible"}</option>)}
          <option value={SIGNATURE_KEY}>Firma del contrato{signatureAvailable ? "" : " · No disponible"}</option>
        </Select>
      </label>
      {selectedHref ? <a href={selectedHref} target="_blank" rel="noopener noreferrer" className={styles.viewerAction} aria-label={`Ampliar ${selectedLabel}`}><Expand size={19} aria-hidden="true" />Ampliar</a> : <span className={styles.unavailableAction}><Expand size={19} aria-hidden="true" />Ampliar</span>}
      {replaceAllowed && !signatureSelected ? <Button variant="ghost" className={styles.viewerAction} disabled={controlsDisabled} onClick={() => { if (!controlsDisabled) setCorrectionOpen(true); }}><Replace size={19} aria-hidden="true" />Reemplazar</Button> : null}
    </div>
    {signatureSelected ? <div className={styles.signaturePreview} aria-label={`Firma del contrato de ${detail.clienteNombre}`}>
      {signatureAvailable ? <LastPdfPagePreview auco={detail.document.provider === "AUCO"} key={`${versionKey}:${detail.document.processUuid}:${detail.document.href}`} href={detail.document.href} folio={creditDisplayNumber(detail)} viewer /> : <div className={styles.missingImage}><FileSignature size={38} aria-hidden="true" /><p>Firma del contrato: documento firmado no disponible</p></div>}
    </div> : selected ? <EvidenceImage key={`${versionKey}:${selected.key}:${selected.href}`} item={selected} clientName={detail.clienteNombre} /> : <div className={styles.evidenceImage}><div className={styles.missingImage}><ImageOff size={38} /><p>Sin evidencias registradas</p></div></div>}
    <div className={styles.thumbnails} role="group" aria-label="Seleccionar evidencia del expediente">
      {detail.evidence.map((item, index) => <button key={`${versionKey}:${item.key}`} type="button" className={`${styles.thumbnail} ${selected?.key === item.key ? styles.thumbnailActive : ""}`}
        aria-label={`${item.label}${item.available ? "" : ", no disponible"}`} aria-pressed={selected?.key === item.key} disabled={controlsDisabled} onClick={() => selectEvidence(item.key)}>
        <EvidenceImage key={`${versionKey}:${item.key}:${item.href}`} item={item} clientName={detail.clienteNombre} thumbnail />
        <span>{["Frontal", "Posterior", "Selfie", "Entrega", "Remisión"][index] || item.label}</span>
        {!item.available ? <small>No disponible</small> : null}
      </button>)}
      <button type="button" className={`${styles.thumbnail} ${signatureSelected ? styles.thumbnailActive : ""}`} aria-label={`Firma del contrato${signatureAvailable ? "" : ", no disponible"}`} aria-pressed={signatureSelected} disabled={controlsDisabled} onClick={() => selectEvidence(SIGNATURE_KEY)}>
        <span className={`${styles.thumbnailImage} ${styles.signatureThumbnail}`}><FileSignature size={36} aria-hidden="true" /></span><span>Firma</span>
        {!signatureAvailable ? <small>No disponible</small> : null}
      </button>
    </div>
    {!readOnly && !detail.capabilities.canCorrectEvidence && detail.capabilities.correctionBlockedReason ? <p className={styles.help}>{detail.capabilities.correctionBlockedReason}</p> : null}
    <FinserSidePanel open={correctionOpen && !signatureSelected} title={`Reemplazar evidencia · ${detail.clienteNombre}`} closeLabel="Cerrar reemplazo de evidencia" busy={correctionBusy} onClose={() => setCorrectionOpen(false)}>
      <ApprovalEvidenceCorrection key={`${versionKey}:${selected?.key}`} detail={detail} initialKey={selected?.key} disabled={disabled} onUpdated={onUpdated} onBusyChange={handleBusy} />
    </FinserSidePanel>
  </section>;
}

export default function ApprovalEvidenceViewer(props: Props) {
  return <EvidenceViewer key={props.detail.id} {...props} />;
}
