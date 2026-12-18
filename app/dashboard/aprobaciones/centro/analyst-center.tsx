"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, BriefcaseBusiness, ChevronRight, ClipboardList, Clock3, Database, Signature, History, LockKeyholeOpen, MessageCircle, Search, ShieldCheck, Smartphone, Wallet, X } from "lucide-react";
import { Badge, Button, EmptyState, Input, LoadingState, StatusPill } from "@/app/_components/finser-ui";
import type { AnalystCenterCase, AnalystCenterDetailResponse, AnalystCenterSearchResponse } from "@/lib/analyst-center-types";
import { isExcludedCarteraCreditState } from "@/lib/cartera-export";
import styles from "./analyst-center.module.css";
import CreditWelcomeVoiceResult from "../credit-welcome-voice-result";
import AucoCreditReissue from "../auco-credit-reissue";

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
  | { status: "ready"; suffix: string; proof: string; reason: string };

function aucoMessage(value: unknown, fallback: string) {
  return typeof value === "string" && value.trim() && value.length <= 350 &&
    !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(value) ? value : fallback;
}

export function AnalystAucoDestination({ draftId, clientName }: { draftId: number; clientName: string }) {
  const endpoint = `/api/aprobaciones/centro/auco/${draftId}`;
  const [destination, setDestination] = useState<AucoDestination>({ status: "loading" });
  const [editing, setEditing] = useState(false);
  const [phone, setPhone] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const submitted = useRef(false);
  const active = useRef<AbortController | null>(null);
  const validPhone = /^3[0-9]{9}$/.test(phone);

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
        if (data?.available === false) return setDestination({ status: "hidden" });
        if (data?.available !== true || typeof data.state !== "string" || typeof data.canSend !== "boolean" ||
            (data.canSend && (typeof data.proof !== "string" || !/^[a-f0-9]{64}$/.test(data.proof) ||
              typeof data.suffix !== "string" || !/^\d{4}$/.test(data.suffix)))) {
          return setDestination({ status: "error", message: failure });
        }
        setDestination({
          status: "ready",
          suffix: typeof data.suffix === "string" && /^\d{4}$/.test(data.suffix) ? data.suffix : "",
          proof: data.canSend ? data.proof : "",
          reason: data.canSend ? "" : aucoMessage(data.reason, "El envío no está disponible para esta solicitud."),
        });
      } catch {
        if (!request.signal.aborted) setDestination({ status: "error", message: failure });
      }
    }
    void load();
    return () => request.abort();
  }, [endpoint]);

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
    {destination.status === "sent" && <p role="status">AUCO aceptó el envío al WhatsApp terminado en <strong>{destination.suffix}</strong>. Cuando apruebe la validación facial, enviará el folio para firmar al mismo chat.</p>}
    {destination.status === "ready" && (destination.reason ? <p role="status">{destination.reason}</p> : editing &&
      <form aria-label="Enviar validación por WhatsApp" onSubmit={event => { event.preventDefault(); void send(); }}>
        <p>AUCO iniciará una nueva validación facial. Si la aprueba, enviará el folio de seis páginas para firmar al mismo chat. El número de la venta no cambia.</p>
        <p className={styles.aucoWarning}>El envío puede consumir nuevos procesos. FINSER PAY desvinculará la validación anterior si existe. Esto no garantiza la anulación del enlace en AUCO. Usa solo el mensaje nuevo. Si la firma ya se envió, no se puede cambiar el destino aquí.</p>
        <label className={styles.aucoPhone}>Celular de WhatsApp
          <Input type="tel" inputMode="numeric" pattern="3[0-9]{9}" required autoComplete="off" value={phone}
            aria-describedby="auco-phone-help" aria-invalid={!!phone && !validPhone}
            onChange={event => { setPhone(event.currentTarget.value); setConfirmed(false); }} />
          <span id="auco-phone-help">Escribe 10 dígitos que empiecen por 3, sin +57.</span>
        </label>
        <label className={styles.aucoConsent}>
          <input type="checkbox" required disabled={!validPhone} checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} />
          <span>Confirmo que el número{validPhone && <strong> terminado en {phone.slice(-4)}</strong>} pertenece a <strong>{clientName}</strong> y que el cliente autorizó el contacto por WhatsApp y la validación facial.</span>
        </label>
        <div className={styles.actions}>
          <Button type="submit" disabled={!validPhone || !confirmed}>Enviar por WhatsApp</Button>
          <Button variant="secondary" onClick={clearForm}>Cancelar</Button>
        </div>
      </form>)}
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
  const canManageAucoDraft = aucoDraft && credit.signature.status === "PENDING" &&
    ["READY", "FACE_PENDING"].includes(credit.signature.rawStatus || "");
  const canImei = credit && (credit.capabilities.canChangeImei || credit.capabilities.canDispatchSignatureWithImei || credit.capabilities.canFinalizeImei || credit.capabilities.canConfirmReplacement);
  const canSignature = credit && (aucoDraft ? canManageAucoDraft : credit.capabilities.canUpdateContact ||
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
        {canSignature && <Link href={`/dashboard/aprobaciones/firma-seguro?${aucoDraft ? `caso=${encodeURIComponent(caseId)}` : caseParams}`}><Signature aria-hidden="true" />Gestionar firma<ArrowRight aria-hidden="true" /></Link>}
        {canSadmin && <Link href={`/dashboard/aprobaciones/sadmin?buscar=${encodeURIComponent(credit.numeroSadmin || credit.folio || credit.document || credit.number)}`}><Database aria-hidden="true" />Creación Sadmin<ArrowRight aria-hidden="true" /></Link>}
        <Link href={`/dashboard/aprobaciones/solicitudes/${caseId}`}><ClipboardList aria-hidden="true" />Ver solicitud<ArrowRight aria-hidden="true" /></Link>
      </div>
      {(!aucoCredit && !aucoDraft && !canImei && credit.capabilities.reason) && <p className={styles.availability}>{credit.capabilities.reason}</p>}
      {(!aucoCredit && !canSignature && credit.capabilities.signatureReason) && <p className={styles.availability}>{credit.capabilities.signatureReason}</p>}
      {aucoCredit && selected === `CREDIT-${credit.id}` &&
        <AucoCreditReissue key={credit.id} creditId={credit.id} clientName={credit.clientName} />}
      {canManageAucoDraft &&
        selected === `DRAFT-${credit.id}` && Number.isSafeInteger(credit.id) && credit.id > 0 &&
        <AnalystAucoDestination key={credit.id} draftId={credit.id} clientName={credit.clientName} />}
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
