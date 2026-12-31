"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, EmptyState, Input, LoadingState, Select, StatusPill } from "@/app/_components/finser-ui";
import { ParameterDisclosure, ParameterHelp, ParameterSection } from "./credit-parameters-ui";
import styles from "./credit-parameters.module.css";

type Authorization = {
  id: string;
  documento: string;
  active: boolean;
  maxActiveCredits?: number;
  version: number;
  reason: string;
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  updatedByName: string | null;
};

type Lookup = {
  documento: string;
  activeCredits: number;
  maxActiveCredits: number;
  activeFolios: string[];
  canCreate: boolean;
  authorization: Authorization | null;
};

type Mutation = {
  documentNumber: string;
  action: "AUTHORIZE" | "REVOKE";
  maxActiveCredits?: number;
  reason: string;
  mutationId: string;
  expectedVersion: number;
};

const ENDPOINT = "/api/creditos/autorizaciones-segundo-credito";
const CREDIT_LIMITS = [2, 3, 4, 5];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLookup(payload: unknown, documentNumber: string): Lookup {
  if (!isRecord(payload) || payload.ok !== true || payload.documento !== documentNumber ||
      !Number.isInteger(payload.activeCredits) || Number(payload.activeCredits) < 0 ||
      typeof payload.canCreate !== "boolean" || !Array.isArray(payload.activeFolios) ||
      !payload.activeFolios.every((folio) => typeof folio === "string")) {
    throw new Error("No se pudo confirmar el estado de la cédula. Consulta de nuevo.");
  }
  const authorization = payload.authorization;
  if (authorization !== null && (!isRecord(authorization) ||
      typeof authorization.id !== "string" || authorization.documento !== documentNumber ||
      typeof authorization.active !== "boolean" || !Number.isInteger(authorization.version) ||
      Number(authorization.version) < 1 || typeof authorization.reason !== "string" ||
      typeof authorization.createdAt !== "string" || typeof authorization.updatedAt !== "string")) {
    throw new Error("No se pudo confirmar la autorización. Consulta de nuevo.");
  }
  const maxActiveCredits = authorization?.active ? (authorization.maxActiveCredits ?? 2) : 1;
  if (typeof maxActiveCredits !== "number" || (authorization?.active && !CREDIT_LIMITS.includes(maxActiveCredits)) ||
      (payload.maxActiveCredits !== undefined && payload.maxActiveCredits !== maxActiveCredits)) {
    throw new Error("No se pudo confirmar el límite de créditos. Consulta de nuevo.");
  }
  return {
    documento: documentNumber,
    activeCredits: Number(payload.activeCredits),
    maxActiveCredits,
    activeFolios: payload.activeFolios as string[],
    canCreate: payload.canCreate,
    authorization: authorization as Authorization | null,
  };
}

function responseError(payload: unknown, fallback: string) {
  if (!isRecord(payload)) return fallback;
  if (typeof payload.error === "string" && payload.error) return payload.error;
  if (typeof payload.message === "string" && payload.message) return payload.message;
  if (isRecord(payload.error) && typeof payload.error.message === "string") return payload.error.message;
  return fallback;
}

function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Sin fecha" : new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota",
  }).format(date);
}

export default function SecondCreditAuthorizationConsole() {
  const [documentNumber, setDocumentNumber] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [selectedLimit, setSelectedLimit] = useState(2);
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingMutation, setPendingMutation] = useState<Mutation | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const busy = loading || saving;
  const authorization = lookup?.authorization;
  const canAuthorize = lookup && CREDIT_LIMITS.includes(selectedLimit) && selectedLimit !== lookup.maxActiveCredits &&
    (selectedLimit < lookup.maxActiveCredits || selectedLimit > lookup.activeCredits);
  const proposedSlots = lookup ? selectedLimit - lookup.activeCredits : 0;

  function showLookup(result: Lookup) {
    setLookup(result);
    setSelectedLimit(result.authorization?.active ? result.maxActiveCredits : 2);
  }

  useEffect(() => () => searchAbort.current?.abort(), []);

  function updateDocument(value: string) {
    setDocumentNumber(value.replace(/\D/g, "").slice(0, 13));
    setLookup(null);
    setReason("");
    setPendingMutation(null);
    setError(null);
    setNotice(null);
  }

  async function search(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busy) return;
    const normalizedDocumentNumber = documentNumber.replace(/^0+/, "");
    if (!/^\d{3,13}$/.test(normalizedDocumentNumber)) {
      setError("Ingresa una cédula de 3 a 13 dígitos para realizar una búsqueda exacta.");
      return;
    }
    searchAbort.current?.abort();
    const controller = new AbortController();
    searchAbort.current = controller;
    setLoading(true);
    setLookup(null);
    setError(null);
    setNotice(null);
    setPendingMutation(null);
    setReason("");
    try {
      const response = await fetch(`${ENDPOINT}/buscar`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        cache: "no-store", body: JSON.stringify({ documentNumber: normalizedDocumentNumber }), signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseError(payload, "No se pudo consultar la cédula. Reintenta."));
      if (!controller.signal.aborted) showLookup(parseLookup(payload, normalizedDocumentNumber));
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo consultar la cédula. Reintenta.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function prepareMutation(action: Mutation["action"]) {
    if (!lookup || busy || pendingMutation || (action === "AUTHORIZE" ? !canAuthorize : !authorization?.active)) return;
    const cleanReason = reason.trim();
    if (cleanReason.length < 5 || cleanReason.length > 500) {
      setError("Escribe un motivo de 5 a 500 caracteres para registrar la decisión.");
      return;
    }
    setError(null);
    setNotice(null);
    setPendingMutation({
      documentNumber: lookup.documento, action, reason: cleanReason,
      ...(action === "AUTHORIZE" ? { maxActiveCredits: selectedLimit } : {}),
      mutationId: crypto.randomUUID(), expectedVersion: lookup.authorization?.version ?? 0,
    });
    setConfirmOpen(true);
  }

  async function executeMutation() {
    if (!pendingMutation || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST", headers: { "Content-Type": "application/json" },
        cache: "no-store", body: JSON.stringify(pendingMutation),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 409) {
          setLookup(null);
          setPendingMutation(null);
        }
        throw new Error(responseError(payload, "No se pudo guardar la decisión. Reintenta."));
      }
      const next = parseLookup(payload, pendingMutation.documentNumber);
      if (next.authorization?.active !== (pendingMutation.action === "AUTHORIZE") ||
          (pendingMutation.action === "AUTHORIZE" && next.maxActiveCredits !== pendingMutation.maxActiveCredits)) {
        setLookup(null);
        setPendingMutation(null);
        throw new Error("El servidor no confirmó el cambio de autorización. Consulta de nuevo antes de continuar.");
      }
      showLookup(next);
      setReason("");
      setNotice(pendingMutation.action === "AUTHORIZE"
        ? (authorization?.active ? "Límite actualizado." : "Autorización registrada.") + ` Máximo de ${next.maxActiveCredits} créditos vigentes en total.`
        : "Autorización revocada. El límite vuelve a ser de un crédito vigente. Los créditos existentes se conservan.");
      setPendingMutation(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo guardar la decisión. Reintenta.");
    } finally {
      setConfirmOpen(false);
      setSaving(false);
      savingRef.current = false;
    }
  }

  const authorizing = pendingMutation?.action === "AUTHORIZE";
  const reasonValid = reason.trim().length >= 5 && reason.trim().length <= 500;
  const feedback = error ? (
    <div role="alert" className={styles.error}>
      <p>{error}</p>
      {!busy && pendingMutation ? <Button variant="secondary" className="mt-3" onClick={() => setConfirmOpen(true)}>
        <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reintentar {pendingMutation.action === "AUTHORIZE" ? "autorización" : "revocación"}
      </Button> : !busy && !lookup ? <Button variant="secondary" className="mt-3" disabled={!documentNumber} onClick={() => void search()}>
        <RefreshCw className="h-4 w-4" aria-hidden="true" /> Reintentar consulta
      </Button> : null}
    </div>
  ) : null;

  return (
    <section className={styles.tabContent} aria-label="Autorizaciones de créditos por cédula">
      <ParameterSection title="Segundo crédito y adicionales" action={
        <ParameterHelp title="Condiciones de autorización">
          El límite habitual es de un crédito vigente por cédula. Solo el administrador central puede
          autorizar de 2 a 5 en total, cambiar el límite o revocar la autorización. Cada solicitud
          conserva sus evaluaciones y aprobaciones.
        </ParameterHelp>
      }>
        <div className={styles.controlStack}>
          <form onSubmit={(event) => void search(event)} className={styles.controlLookup}>
            <label className={styles.field} htmlFor="second-credit-document">
              Buscar cédula exacta
              <Input id="second-credit-document" inputMode="numeric" autoComplete="off" maxLength={13}
                value={documentNumber} onChange={(event) => updateDocument(event.target.value)} disabled={busy}
                placeholder="Número de cédula" />
            </label>
            <Button type="submit" disabled={busy || !documentNumber}>
              <Search className="h-4 w-4" aria-hidden="true" /> {loading ? "Consultando..." : "Consultar cédula"}
            </Button>
          </form>
          {!lookup ? feedback : null}
        </div>
      </ParameterSection>

      {loading ? <LoadingState label="Consultando créditos vigentes y autorización..." /> : lookup ? (
        <ParameterSection title={`Cédula terminada en ${lookup.documento.slice(-4)}`} action={
            <StatusPill tone={authorization?.active ? "positive" : "neutral"}>
              {authorization?.active ? `Autorización activa · máximo ${lookup.maxActiveCredits}` : "Sin autorización activa"}
            </StatusPill>
        }>
          <div className={styles.controlLayout}>
            <div className={styles.controlStack}>
              <dl className={styles.controlMetrics}>
                <div><dt>Créditos vigentes</dt><dd>{lookup.activeCredits}</dd></div>
                <div><dt>Límite actual</dt><dd>{lookup.maxActiveCredits}</dd></div>
                <div><dt>Cupos disponibles</dt><dd>{Math.max(0, lookup.maxActiveCredits - lookup.activeCredits)}</dd></div>
              </dl>
              {lookup.activeFolios.length ? <p className={styles.muted}>Créditos vigentes {lookup.activeFolios.join(", ")}</p> : null}
              <p className={lookup.canCreate ? styles.muted : styles.warning}>
                {lookup.canCreate ? "Puede solicitar un nuevo crédito, sujeto a las evaluaciones y aprobaciones vigentes."
                  : lookup.activeCredits >= 5 ? "Ya tiene 5 o más créditos vigentes. No hay cupos disponibles."
                    : "Nueva solicitud bloqueada. Para habilitar otro crédito, autoriza un límite superior al número de créditos vigentes."}
              </p>
              {authorization ? <ParameterDisclosure title="Última decisión" badge={`Versión ${authorization.version}`}>
                <dl className={styles.controlMetrics}>
                  <div><dt>Actualización</dt><dd>{formatDate(authorization.updatedAt)}</dd></div>
                  <div><dt>Responsable</dt><dd>{authorization.updatedByName || "Sin registro"}</dd></div>
                </dl>
                <p className="mt-3 whitespace-pre-wrap break-words"><strong>Último motivo</strong> {authorization.reason}</p>
              </ParameterDisclosure> : null}
            </div>
            <div className={styles.controlEditor}>
              <h4 className={styles.controlHeading}>Gestionar autorización</h4>
              <div className={styles.field}>
                <label htmlFor="second-credit-limit">Máximo de créditos vigentes</label>
                <Select id="second-credit-limit" value={selectedLimit} disabled={busy}
                  aria-describedby="second-credit-limit-help"
                  onChange={(event) => {
                    setSelectedLimit(Number(event.target.value));
                    setPendingMutation(null);
                    setError(null);
                    setNotice(null);
                  }}>
                  {CREDIT_LIMITS.map(limit => <option key={limit} value={limit}>{limit} créditos en total</option>)}
                </Select>
                <p id="second-credit-limit-help" className={styles.muted} aria-live="polite">
                  {proposedSlots > 0
                    ? `El límite incluye los créditos vigentes. Con este límite ${proposedSlots === 1 ? "queda 1 cupo" : `quedan ${proposedSlots} cupos`}.`
                    : selectedLimit <= lookup.maxActiveCredits
                      ? "Los créditos existentes se conservan. No habrá cupo hasta que los créditos vigentes sean menos que el límite."
                      : "Para autorizar, el límite debe superar el número de créditos vigentes."}
                </p>
              </div>
              <div className={styles.field}>
                <label htmlFor="second-credit-reason">Motivo de la decisión</label>
                <textarea id="second-credit-reason" className="fp-ui-input resize-y" rows={3} maxLength={500}
                  value={reason} disabled={busy} aria-describedby="second-credit-reason-help"
                  onChange={(event) => { setReason(event.target.value); setPendingMutation(null); setError(null); setNotice(null); }}
                  placeholder="Explica el motivo de la autorización, el cambio o la revocación" />
                <p id="second-credit-reason-help" className={styles.muted}>
                  De 5 a 500 caracteres. Se registra motivo, responsable y fecha.
                </p>
              </div>
              <div className={styles.actions}>
                <Button disabled={busy || !reasonValid || Boolean(pendingMutation) || !canAuthorize}
                  onClick={() => prepareMutation("AUTHORIZE")}>
                  {saving && authorizing ? "Guardando..." : authorization?.active ? "Guardar límite"
                    : selectedLimit === 2 ? "Autorizar segundo crédito" : `Autorizar hasta ${selectedLimit} créditos`}
                </Button>
                {authorization?.active ? <Button variant="danger"
                  disabled={busy || !reasonValid || Boolean(pendingMutation)}
                  onClick={() => prepareMutation("REVOKE")}>
                  {saving && !authorizing ? "Revocando..." : "Revocar autorización"}
                </Button> : null}
              </div>
              {feedback}
              {notice ? <div role="status" aria-live="polite" className={styles.notice}>{notice}</div> : null}
            </div>
          </div>
        </ParameterSection>
      ) : !error ? <EmptyState title="Consulta una cédula para gestionar su límite de créditos"
        description="Puedes autorizar de 2 a 5 créditos vigentes en total para esa cédula." className={styles.empty} /> : null}

      <ConfirmDialog open={confirmOpen && Boolean(pendingMutation)}
        title={authorizing ? (authorization?.active ? "Cambiar límite de créditos" : "Autorizar créditos adicionales") : "Revocar autorización"}
        description={authorizing
          ? `Se autorizarán hasta ${pendingMutation?.maxActiveCredits} créditos vigentes en total para la cédula terminada en ${pendingMutation?.documentNumber.slice(-4)}. Los créditos existentes se conservan y cuentan para el límite. Se mantienen las evaluaciones y aprobaciones. Motivo: ${pendingMutation?.reason}`
          : `Se revocará la autorización de la cédula terminada en ${pendingMutation?.documentNumber.slice(-4)}. Los créditos existentes se conservan y una nueva solicitud queda bloqueada si hay saldo pendiente. Motivo: ${pendingMutation?.reason}`}
        confirmLabel={authorizing ? "Confirmar autorización" : "Confirmar revocación"}
        danger={!authorizing} busy={saving}
        onCancel={() => { if (!savingRef.current) { setConfirmOpen(false); setPendingMutation(null); } }}
        onConfirm={() => void executeMutation()} />
    </section>
  );
}
