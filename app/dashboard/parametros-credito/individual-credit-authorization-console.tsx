"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { ArrowRight, RefreshCw, Search } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, EmptyState, Input, LoadingState, StatusPill } from "@/app/_components/finser-ui";
import { ParameterHelp, ParameterSection } from "./credit-parameters-ui";
import styles from "./credit-parameters.module.css";

type Offer = {
  maxFinancedAmount: number;
  initialPaymentPercentage: number;
  suretyPercentage: number;
  installmentCount: number;
  maxInstallmentAmount: number | null;
};

type Preview = {
  solicitudId: number;
  assessmentId: string;
  documentLast4: string;
  platform: "ANDROID" | "IPHONE";
  decisionRule: "TOTAL_DELINQUENCY_THRESHOLD" | "TELCO_DELINQUENCY_THRESHOLD";
  expiresAt: string;
  offer: Offer;
  alreadyAuthorized: boolean;
};

type Lookup = { documentNumber: string; preview: Preview | null };
type Mutation = {
  documentNumber: string;
  solicitudId: number;
  assessmentId: string;
  maxFinancedAmount: number;
  reason: string;
  riskAcknowledged: true;
  mutationId: string;
};

type Authorization = { id: string; solicitudId: number; maxFinancedAmount: number; expiresAt: string };
const ENDPOINT = "/api/creditos/datacredito/autorizaciones-individuales";
const AUTHORIZED_FINANCING_CEILING = 1_500_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const cop = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
function formatCop(value: number) { return cop.format(value); }
function formatDate(value: string) {
  return new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" }).format(new Date(value));
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(new Date(value).getTime());
}
function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 100_000_000;
}
function percentage(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}
function responseError(payload: unknown, fallback: string) {
  if (!record(payload)) return fallback;
  if (typeof payload.error === "string" && payload.error) return payload.error;
  if (typeof payload.message === "string" && payload.message) return payload.message;
  if (record(payload.error) && typeof payload.error.message === "string") return payload.error.message;
  return fallback;
}
function parsePreview(payload: unknown, documentNumber: string): Lookup {
  const invalid = () => new Error("No se pudo confirmar la solicitud y sus condiciones. Consulta la cédula de nuevo.");
  if (!record(payload) || !("preview" in payload)) throw invalid();
  if (payload.preview === null) return { documentNumber, preview: null };
  const item = payload.preview;
  if (!record(item) || !Number.isSafeInteger(item.solicitudId) || Number(item.solicitudId) < 1 ||
      typeof item.assessmentId !== "string" || !UUID.test(item.assessmentId) ||
      item.documentLast4 !== documentNumber.slice(-4) || (item.platform !== "ANDROID" && item.platform !== "IPHONE") ||
      !["TOTAL_DELINQUENCY_THRESHOLD", "TELCO_DELINQUENCY_THRESHOLD"].includes(String(item.decisionRule)) ||
      !validDate(item.expiresAt) || typeof item.alreadyAuthorized !== "boolean" || !record(item.offer)) throw invalid();
  const offer = item.offer;
  if (!validAmount(offer.maxFinancedAmount) || !percentage(offer.initialPaymentPercentage) ||
      !percentage(offer.suretyPercentage) || !Number.isSafeInteger(offer.installmentCount) || Number(offer.installmentCount) < 1 ||
      !(offer.maxInstallmentAmount === null || validAmount(offer.maxInstallmentAmount))) throw invalid();
  return { documentNumber, preview: item as Preview };
}
function parseAuthorization(payload: unknown, mutation: Mutation): Authorization {
  if (!record(payload) || !record(payload.authorization)) throw new Error("El servidor no confirmó la autorización. Reintenta la misma operación para comprobarla.");
  const item = payload.authorization;
  if (typeof item.id !== "string" || !UUID.test(item.id) || item.solicitudId !== mutation.solicitudId ||
      item.maxFinancedAmount !== mutation.maxFinancedAmount || !validDate(item.expiresAt)) {
    throw new Error("El servidor no confirmó la solicitud y el cupo autorizados. Reintenta la misma operación para comprobarlos.");
  }
  return item as Authorization;
}
function cleanReason(value: string) { return value.normalize("NFC").replace(/\s+/g, " ").trim(); }
function requestLabel(id: number) { return `SOL-${String(id).padStart(6, "0")}`; }
function continueUrl(id: number) { return `/dashboard/creditos?draft=${id}&mode=create-client&returnTo=%2Fdashboard%2Fsolicitudes`; }

export default function IndividualCreditAuthorizationConsole() {
  const [documentNumber, setDocumentNumber] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [riskAcknowledged, setRiskAcknowledged] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [authorization, setAuthorization] = useState<Authorization | null>(null);
  const [pendingMutation, setPendingMutation] = useState<Mutation | null>(null);
  const [confirmationOpen, setConfirmationOpen] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const busy = loading || saving;
  const inputsLocked = busy || Boolean(pendingMutation);
  const preview = lookup?.preview;
  const financingCeiling = preview ? Math.min(preview.offer.maxFinancedAmount, AUTHORIZED_FINANCING_CEILING) : 0;
  const amountNumber = /^\d+$/.test(amount) ? Number(amount) : 0;
  const amountValid = validAmount(amountNumber) && Boolean(preview && amountNumber <= financingCeiling);
  const reasonValid = cleanReason(reason).length >= 10 && cleanReason(reason).length <= 500;

  useEffect(() => () => searchAbort.current?.abort(), []);

  function updateDocument(value: string) {
    if (inputsLocked) return;
    setDocumentNumber(value.replace(/\D/g, "").slice(0, 13));
    setLookup(null); setAmount(""); setReason(""); setRiskAcknowledged(false);
    setError(null); setAuthorization(null); setUncertain(false);
  }

  async function search(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (inputsLocked) return;
    if (!/^\d{3,13}$/.test(documentNumber)) {
      setError("Ingresa una cédula de 3 a 13 dígitos para realizar una búsqueda exacta.");
      return;
    }
    searchAbort.current?.abort();
    const controller = new AbortController(); searchAbort.current = controller;
    setLoading(true); setLookup(null); setError(null); setAuthorization(null);
    setAmount(""); setReason(""); setRiskAcknowledged(false); setUncertain(false);
    try {
      const response = await fetch(`${ENDPOINT}/buscar`, {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ documentNumber }), signal: controller.signal,
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(responseError(payload, "No se pudo consultar la solicitud. Reintenta."));
      const next = parsePreview(payload, documentNumber);
      if (controller.signal.aborted) return;
      setLookup(next);
      setAmount(next.preview ? String(Math.min(next.preview.offer.maxFinancedAmount, AUTHORIZED_FINANCING_CEILING)) : "");
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "No se pudo consultar la solicitud. Reintenta.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function prepareAuthorization() {
    if (!lookup || !preview || preview.alreadyAuthorized || authorization || inputsLocked) return;
    if (!amountValid || !reasonValid || !riskAcknowledged) {
      setError("Revisa el cupo, registra el motivo y confirma la decisión del administrador.");
      return;
    }
    if (new Date(preview.expiresAt).getTime() <= Date.now()) {
      setLookup(null); setError("La solicitud ya no está vigente. Consulta la cédula de nuevo."); return;
    }
    setError(null); setUncertain(false);
    setPendingMutation({ documentNumber: lookup.documentNumber, solicitudId: preview.solicitudId,
      assessmentId: preview.assessmentId, maxFinancedAmount: amountNumber, reason: cleanReason(reason),
      riskAcknowledged: true, mutationId: crypto.randomUUID() });
    setConfirmationOpen(true);
  }

  async function authorize() {
    if (!pendingMutation || savingRef.current) return;
    savingRef.current = true; setSaving(true); setError(null);
    let rejected = false;
    try {
      const response = await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" },
        cache: "no-store", body: JSON.stringify(pendingMutation) });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) {
          rejected = true;
          setLookup(null); setPendingMutation(null); setUncertain(false);
        } else setUncertain(true);
        throw new Error(responseError(payload, "No se pudo confirmar la autorización. Reintenta la misma operación."));
      }
      setAuthorization(parseAuthorization(payload, pendingMutation));
      setPendingMutation(null); setUncertain(false); setReason(""); setRiskAcknowledged(false);
    } catch (cause) {
      // Keep the original body and mutationId after an uncertain response. A retry
      // recovers that decision instead of creating a second authorization.
      setError(cause instanceof Error ? cause.message : "No se pudo confirmar la autorización. Reintenta la misma operación.");
      if (!rejected) setUncertain(true);
    } finally {
      setConfirmationOpen(false); setSaving(false); savingRef.current = false;
    }
  }

  const authorized = Boolean(authorization || preview?.alreadyAuthorized);
  const currentId = authorization?.solicitudId ?? preview?.solicitudId;
  const currentCap = authorization?.maxFinancedAmount ?? preview?.offer.maxFinancedAmount;
  const currentExpiry = authorization?.expiresAt ?? preview?.expiresAt;
  const feedback = error ? (
    <div role="alert" className={styles.error}>
      <p>{error}</p>
      {pendingMutation && !busy ? <>
        <p className="mt-2">El resultado aún no está confirmado. Reintenta esta misma operación antes de iniciar otra.</p>
        <Button className="mt-3" variant="secondary" onClick={() => setConfirmationOpen(true)}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" /> Comprobar autorización
        </Button>
      </> : !busy && !lookup ? <Button className="mt-3" variant="secondary" onClick={() => void search()}>Reintentar consulta</Button> : null}
    </div>
  ) : null;

  return <section className={styles.tabContent} aria-label="Habilitación de la venta autorizada">
    <ParameterSection title="Habilitación de venta" action={<ParameterHelp title="Alcance de la habilitación">
      Revisión de la solicitud autorizada. El administrador central confirma una habilitación vinculada
      únicamente a esa solicitud, su evaluación, plataforma y condiciones, con un cupo máximo de $1.500.000.
      Se consume con una sola venta y conserva su fecha de vencimiento.
    </ParameterHelp>}>
      <div className={styles.controlStack}>
        <form onSubmit={(event) => void search(event)} className={styles.controlLookup}>
          <label className={styles.field} htmlFor="individual-credit-document">Cédula de la solicitud
            <Input id="individual-credit-document" inputMode="numeric" autoComplete="off" maxLength={13}
              value={documentNumber} onChange={(event) => updateDocument(event.target.value)} disabled={inputsLocked}
              placeholder="Número de cédula" />
          </label>
          <Button type="submit" disabled={inputsLocked || !documentNumber}>
            <Search className="h-4 w-4" aria-hidden="true" /> {loading ? "Consultando..." : "Consultar cédula"}
          </Button>
        </form>
        {!preview ? feedback : null}
      </div>
    </ParameterSection>

    {loading ? <LoadingState label="Consultando la solicitud y el crédito anterior..." /> : null}

    {authorized && currentId && currentCap && currentExpiry ? (
      <ParameterSection title={`Autorización registrada para ${requestLabel(currentId)}`} action={
        <StatusPill tone="positive">Habilitación vigente</StatusPill>
      }>
        <div role="status" aria-live="polite" className={styles.controlStack}>
          <dl className={styles.controlMetrics}>
            <div><dt>Cupo máximo</dt><dd>{formatCop(currentCap)}</dd></div>
            <div><dt>Vigente hasta</dt><dd>{formatDate(currentExpiry)} o hasta completar esta venta</dd></div>
          </dl>
          <p className={styles.muted}>El resultado original de DataCrédito se conserva. Continúan las validaciones de identidad, firma y entrega.</p>
          <div className={styles.actions}>
            <Link href={continueUrl(currentId)} className="fp-ui-button is-primary">Continuar solicitud <ArrowRight size={18} aria-hidden="true" /></Link>
          </div>
        </div>
      </ParameterSection>
    ) : preview ? (
      <ParameterSection title={`${requestLabel(preview.solicitudId)} · Cédula terminada en ${preview.documentLast4}`}
        action={<StatusPill tone="warning">Pendiente de habilitación</StatusPill>}>
        <div className={styles.controlLayout}>
          <div className={styles.controlStack}>
            <dl className={styles.controlMetrics}>
              <div><dt>Plataforma</dt><dd>{preview.platform === "IPHONE" ? "iPhone" : "Android"}</dd></div>
              <div><dt>Cupo máximo de esta habilitación</dt><dd>{formatCop(financingCeiling)}</dd></div>
              <div><dt>Inicial</dt><dd>{preview.offer.initialPaymentPercentage} %</dd></div>
              <div><dt>Fianza</dt><dd>{preview.offer.suretyPercentage} %</dd></div>
              <div><dt>Plazo máximo</dt><dd>{preview.offer.installmentCount} cuotas</dd></div>
              {preview.offer.maxInstallmentAmount !== null ? <div><dt>Tope por cuota</dt><dd>{formatCop(preview.offer.maxInstallmentAmount)}</dd></div> : null}
              <div><dt>Vencimiento de la autorización</dt><dd>{formatDate(preview.expiresAt)}</dd></div>
            </dl>
            <div className={styles.warning}>
              <strong>Rechazo por {preview.decisionRule === "TOTAL_DELINQUENCY_THRESHOLD" ? "mora total" : "mora TELCOS"}</strong>
              <p>Esta decisión autoriza una sola venta. El resultado de DataCrédito y las políticas generales se conservan.</p>
            </div>
          </div>
          <div className={styles.controlEditor}>
            <h4 className={styles.controlHeading}>Preparar autorización</h4>
            <label className={styles.field} htmlFor="individual-credit-amount">Cupo máximo financiable (COP)
              <Input id="individual-credit-amount" inputMode="numeric" autoComplete="off" placeholder="Valor en pesos"
                value={amount} disabled={inputsLocked} aria-describedby="individual-credit-amount-help"
                onChange={(event) => { setAmount(event.target.value.replace(/\D/g, "").slice(0, 9)); setError(null); }} />
              <span id="individual-credit-amount-help" className={styles.muted}>{formatCop(amountNumber)}. Hasta {formatCop(financingCeiling)} únicamente para esta solicitud.</span>
            </label>
            <label className={styles.field} htmlFor="individual-credit-reason">Motivo de la autorización
              <textarea id="individual-credit-reason" className="fp-ui-input resize-y" rows={3} maxLength={500}
                value={reason} disabled={inputsLocked} aria-describedby="individual-credit-reason-help"
                placeholder="Registra la razón de la decisión individual"
                onChange={(event) => { setReason(event.target.value); setError(null); }} />
              <span id="individual-credit-reason-help" className={styles.muted}>De 10 a 500 caracteres. Se registra el motivo, el responsable y la fecha.</span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm leading-6">
              <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[var(--fp-client-green)]" checked={riskAcknowledged} disabled={inputsLocked}
                onChange={(event) => { setRiskAcknowledged(event.target.checked); setError(null); }} />
              <span>Como administrador central, autorizo esta venta individual a pesar del rechazo por mora reportada y acepto dejar registro de la decisión.</span>
            </label>
            <div className={styles.actions}><Button onClick={prepareAuthorization}
              disabled={inputsLocked || !amountValid || !reasonValid || !riskAcknowledged}>
              Revisar autorización
            </Button></div>
            {feedback}
          </div>
        </div>
      </ParameterSection>
    ) : !busy && !error ? <EmptyState className={styles.empty}
      title={lookup ? "La cédula no tiene una solicitud autorizada para esta habilitación" : "Consulta la cédula de la solicitud autorizada"}
      description="Esta habilitación se limita a la solicitud expresamente autorizada. Solo el administrador central puede confirmarla." /> : null}

    <ConfirmDialog open={confirmationOpen && Boolean(pendingMutation)} title="Autorizar venta individual"
      description={pendingMutation ? `Se autorizará únicamente ${requestLabel(pendingMutation.solicitudId)}, de la cédula terminada en ${pendingMutation.documentNumber.slice(-4)}, con un cupo máximo de ${formatCop(pendingMutation.maxFinancedAmount)}${preview ? ` hasta el ${formatDate(preview.expiresAt)}` : ""}. Se conservan la inicial, fianza y plazo de sus condiciones. El rechazo original de DataCrédito y las políticas generales se conservan. Motivo: ${pendingMutation.reason}` : "Revisa la solicitud y el cupo antes de autorizar."}
      confirmLabel={uncertain ? "Comprobar la misma autorización" : "Autorizar esta venta"} busy={saving}
      onCancel={() => { if (!savingRef.current) { setConfirmationOpen(false); if (!uncertain) setPendingMutation(null); } }}
      onConfirm={() => void authorize()} />
  </section>;
}
