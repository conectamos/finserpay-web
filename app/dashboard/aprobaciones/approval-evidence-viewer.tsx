"use client";

import { useCallback, useState } from "react";
import { Expand, ImageOff, ImageIcon, RefreshCw, Replace } from "lucide-react";
import { Button, Select } from "@/app/_components/finser-ui";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import ApprovalEvidenceCorrection from "./approval-evidence-correction";
import type { ApprovalDetail } from "./approval-client";
import styles from "./approval-evidence-workspace.module.css";

type Evidence = ApprovalDetail["evidence"][number];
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

export default function ApprovalEvidenceViewer({ detail, readOnly, disabled, onUpdated, onBusyChange }: Props) {
  const [selectedKey, setSelectedKey] = useState(detail.evidence[0]?.key || "");
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionBusy, setCorrectionBusy] = useState(false);
  const selected = detail.evidence.find(item => item.key === selectedKey) || detail.evidence[0];
  const handleBusy = useCallback((busy: boolean) => { setCorrectionBusy(busy); onBusyChange(busy); }, [onBusyChange]);
  const versionKey = `${detail.id}:${detail.review.reviewHash}`;
  const replaceAllowed = !readOnly && detail.capabilities.canCorrectEvidence;

  return <section className={styles.viewer} aria-label="Visor de evidencias">
    <div className={styles.viewerToolbar}>
      <label className={styles.evidenceSelector}><ImageIcon size={21} aria-hidden="true" /><span className="sr-only">Evidencia seleccionada</span>
        <Select aria-label="Evidencia seleccionada" value={selected?.key || ""} disabled={correctionBusy || !selected} onChange={event => setSelectedKey(event.target.value)}>
          {detail.evidence.map(item => <option key={item.key} value={item.key}>{item.label}{item.available ? "" : " · No disponible"}</option>)}
        </Select>
      </label>
      {selected?.available ? <a href={selected.href} target="_blank" rel="noopener noreferrer" className={styles.viewerAction} aria-label={`Ampliar ${selected.label}`}><Expand size={19} aria-hidden="true" />Ampliar</a> : <span className={styles.unavailableAction}><Expand size={19} aria-hidden="true" />Ampliar</span>}
      {replaceAllowed ? <Button variant="ghost" className={styles.viewerAction} disabled={disabled || correctionBusy} onClick={() => setCorrectionOpen(true)}><Replace size={19} aria-hidden="true" />Reemplazar</Button> : null}
    </div>
    {selected ? <EvidenceImage key={`${versionKey}:${selected.key}:${selected.href}`} item={selected} clientName={detail.clienteNombre} /> : <div className={styles.evidenceImage}><div className={styles.missingImage}><ImageOff size={38} /><p>Sin evidencias registradas</p></div></div>}
    <div className={styles.thumbnails} role="group" aria-label="Seleccionar evidencia del expediente">
      {detail.evidence.map((item, index) => <button key={`${versionKey}:${item.key}`} type="button" className={`${styles.thumbnail} ${selected?.key === item.key ? styles.thumbnailActive : ""}`}
        aria-label={`${item.label}${item.available ? "" : ", no disponible"}`} aria-pressed={selected?.key === item.key} disabled={correctionBusy} onClick={() => setSelectedKey(item.key)}>
        <EvidenceImage key={`${versionKey}:${item.key}:${item.href}`} item={item} clientName={detail.clienteNombre} thumbnail />
        <span>{["Frontal", "Posterior", "Selfie", "Entrega", "Remisión"][index] || item.label}</span>
        {!item.available ? <small>No disponible</small> : null}
      </button>)}
    </div>
    {!readOnly && !detail.capabilities.canCorrectEvidence && detail.capabilities.correctionBlockedReason ? <p className={styles.help}>{detail.capabilities.correctionBlockedReason}</p> : null}
    <FinserSidePanel open={correctionOpen} title={`Reemplazar evidencia · ${detail.clienteNombre}`} closeLabel="Cerrar reemplazo de evidencia" busy={correctionBusy} onClose={() => setCorrectionOpen(false)}>
      <ApprovalEvidenceCorrection key={`${versionKey}:${selected?.key}`} detail={detail} initialKey={selected?.key} disabled={disabled} onUpdated={onUpdated} onBusyChange={handleBusy} />
    </FinserSidePanel>
  </section>;
}
