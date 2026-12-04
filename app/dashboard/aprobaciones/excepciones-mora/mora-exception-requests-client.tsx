"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowRight, ChevronLeft, ChevronRight, Plus, RefreshCw, Search, Smartphone, X } from "lucide-react";
import { Badge, Button, Card, DataTable, EmptyState, Input, LoadingState, PageHeader, Select, StatusPill, Tabs } from "@/app/_components/finser-ui";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { MoraProrrogaComplianceAlert, MoraProrrogaComplianceSettings } from "@/app/_components/mora-prorroga-compliance";
import { colombiaDateKey } from "@/lib/colombia-date";
import type { MoraExceptionCreditSummary, MoraExceptionEligibility, MoraExceptionEvent, MoraExceptionRequestItem, MoraExceptionStatus, MoraExceptionType, MoraExtensionWhatsApp, MoraProrrogaCompliance } from "@/lib/mora-exception-types";
import MoraSupports from "../mora-supports";
import styles from "./mora-exception-requests.module.css";

const states: Record<MoraExceptionStatus, string> = { PENDING: "Pendiente", APPROVED: "Aprobada", REJECTED: "Rechazada", EXPIRED: "Vencida", REPLACED: "Reemplazada", CANCELLED: "Cancelada" };
const actions: Record<MoraExceptionEvent["action"], string> = { SUBMITTED: "Enviada a revisión", APPROVED: "Aprobada", REJECTED: "Rechazada", EXPIRED: "Vencida", OBSERVED: "Observación registrada", REPLACED: "Reemplazada", EDITED: "Solicitud editada", CANCELLED: "Solicitud cancelada" };
const tabs = [{ value: "", label: "Todas" }, { value: "PENDING", label: "Pendientes" }, { value: "APPROVED", label: "Aprobadas" }, { value: "EXPIRED", label: "Vencidas" }];
const money = (value: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);
const identifier = (value?: string | null) => value ? String(value).replace(/[.\s,]/g, "") : "Sin registro";
function date(value: string | null, time = false) {
  if (!value) return "Sin registro";
  const parsed = new Date(value.length === 10 ? value + "T12:00:00-05:00" : value);
  if (!Number.isFinite(parsed.getTime())) return "Fecha no disponible";
  return new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "2-digit", year: "numeric", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}), timeZone: "America/Bogota" }).format(parsed);
}
function tone(status: MoraExceptionStatus) { return status === "APPROVED" ? "positive" : status === "REJECTED" || status === "EXPIRED" ? "danger" : status === "REPLACED" || status === "CANCELLED" ? "neutral" : "warning"; }
function expiry(value: string | null) { return value ? date(value) : "Sin vencimiento"; }
const expiryFormatter = new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Bogota" });
function displayExpiry(value: string | null) {
  if (!value) return "Sin vencimiento";
  const parsed = new Date(value + "T12:00:00-05:00");
  if (!Number.isFinite(parsed.getTime())) return expiry(value);
  return expiryFormatter.formatToParts(parsed).filter(part => part.type !== "literal").map(part => part.value).join(" ");
}
function CreditNumber({ number }: { number?: string | null }) {
  return number ? <strong className={styles.creditNumber}>Sadmin: {number}</strong> : <Badge tone="warning" className={styles.pendingSadmin}>PENDIENTE SADMIN</Badge>;
}
function CreditProduct({ product }: { product?: MoraExceptionCreditSummary["producto"] }) {
  const label = product === "IPHONE" ? "iPhone" : product === "ANDROID" ? "Android" : "Sin identificar";
  const icon = product === "IPHONE" ? "/assets/dashboard/apple.svg" : product === "ANDROID" ? "/assets/dashboard/android.svg" : null;
  return <span className={styles.product}>{icon ? <Image src={icon} width={20} height={20} alt="" aria-hidden="true" /> : <Smartphone size={20} aria-hidden="true" />}<span>{label}</span></span>;
}
async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...options });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "No se pudo completar la solicitud.");
  return payload as T;
}
function eventReason(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  const body = payload as Record<string, unknown>;
  return [body.auditReason, body.reason, body.observation, body.decisionReason, body.bypassReason].filter(value => typeof value === "string").join(" · ");
}
function eventChanges(payload: unknown) {
  if (!payload || typeof payload !== "object") return [];
  const { before, after } = payload as { before?: Record<string, unknown>; after?: Record<string, unknown> };
  if (!before || !after || typeof before !== "object" || typeof after !== "object") return [];
  const fields: Array<{ key: string; label: string; format: (value: unknown) => string }> = [
    { key: "expiresOn", label: "Vencimiento", format: value => expiry(typeof value === "string" ? value : null) },
    { key: "promiseDate", label: "Fecha del compromiso", format: value => date(typeof value === "string" ? value : null) },
    { key: "promiseAmount", label: "Valor del compromiso", format: value => typeof value === "number" ? money(value) : "Sin compromiso" },
    { key: "reason", label: "Motivo de la solicitud", format: value => typeof value === "string" && value ? value : "Sin nota registrada" },
    { key: "observation", label: "Observación", format: value => typeof value === "string" && value ? value : "Sin observación" },
    { key: "status", label: "Estado", format: value => states[value as MoraExceptionStatus] || String(value) },
  ];
  return fields.filter(field => field.key in before && field.key in after && before[field.key] !== after[field.key])
    .map(field => ({ key: field.key, label: field.label, before: field.format(before[field.key]), after: field.format(after[field.key]) }));
}
type List = { items: MoraExceptionRequestItem[]; total: number; page: number; pageSize: number; totalPages: number; credit?: MoraExceptionCreditSummary; eligibility?: MoraExceptionEligibility };
type Detail = { item: MoraExceptionRequestItem; history: MoraExceptionEvent[]; credit?: MoraExceptionCreditSummary; eligibility?: MoraExceptionEligibility; compliance?: MoraProrrogaCompliance; whatsApp?: MoraExtensionWhatsApp | null };
type ListRead = { key: string; data: List | null; error?: string };
type DetailRead = { id: string; reload: number; data: Detail | null; error?: string };
type PreflightRead = { creditId: number; reload: number; data: List | null };
type AmendmentDraft = { action: "EDIT" | "CANCEL"; version: number; expiresOn: string; noExpiry: boolean; reason: string; observation: string; promiseAmount: string; promiseDate: string; auditReason: string };

export default function MoraExceptionRequestsClient({ centralAdmin, initialCreditId = null, initialCreateOpen = false }: { centralAdmin: boolean; initialCreditId?: number | null; initialCreateOpen?: boolean }) {
  const [status, setStatus] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [searchText, setSearchText] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [listRead, setListRead] = useState<ListRead | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailRead, setDetailRead] = useState<DetailRead | null>(null);
  const [createOpen, setCreateOpen] = useState(Boolean(initialCreditId) || initialCreateOpen);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<MoraExceptionCreditSummary[]>([]);
  const [candidateSearched, setCandidateSearched] = useState(false);
  const [creditId, setCreditId] = useState<number | null>(initialCreditId);
  const [preflightRead, setPreflightRead] = useState<PreflightRead | null>(null);
  const [kind, setKind] = useState<MoraExceptionType>("EXCEPCION");
  const [expiresOn, setExpiresOn] = useState("");
  const [noExpiry, setNoExpiry] = useState(centralAdmin);
  const [promiseDate, setPromiseDate] = useState("");
  const [promiseAmount, setPromiseAmount] = useState("");
  const [reason, setReason] = useState("");
  const [observation, setObservation] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [searching, setSearching] = useState(false);
  const [confirm, setConfirm] = useState<"APPROVE" | "REJECT" | "EDIT" | "CANCEL" | null>(null);
  const [amendment, setAmendment] = useState<AmendmentDraft | null>(null);
  const [complianceConsent, setComplianceConsent] = useState(false);
  const [complianceReason, setComplianceReason] = useState("");
  const [complianceConfirmation, setComplianceConfirmation] = useState<string | null>(null);
  const createKey = useRef<string | null>(null);
  const currentComplianceReview = useRef<string | null>(null);
  const changeKey = useRef<{ intent: string; key: string } | null>(null);
  const submitting = useRef(false);
  const candidateController = useRef<AbortController | null>(null);
  const detailHeading = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const returnPoint = useRef<{ trigger: HTMLButtonElement; scrollY: number } | null>(null);
  const returnToList = useRef(false);
  const queryParams = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (status) queryParams.set("status", status);
  if (typeFilter) queryParams.set("type", typeFilter);
  if (appliedSearch) queryParams.set("q", appliedSearch);
  const queryString = queryParams.toString();
  const listKey = `${queryString}#${reload}`;
  const currentListRead = listRead?.key === listKey ? listRead : null;
  const list = currentListRead?.data ?? null;
  const loading = !currentListRead;
  const listError = currentListRead?.error;
  const currentDetailRead = detailRead?.id === detailId && detailRead.reload === reload ? detailRead : null;
  const detail = currentDetailRead?.data ?? null;
  const detailLoading = Boolean(detailId && !currentDetailRead);
  const detailError = currentDetailRead?.error;
  const currentPreflight = preflightRead?.creditId === creditId && preflightRead.reload === reload ? preflightRead : null;
  const preflight = currentPreflight?.data ?? null;
  const preflightLoading = Boolean(creditId && createOpen && !currentPreflight);
  const today = colombiaDateKey(new Date());
  useEffect(() => { createKey.current = null; }, [creditId, kind, expiresOn, noExpiry, promiseDate, promiseAmount, reason, observation]);
  useEffect(() => () => candidateController.current?.abort(), []);
  useEffect(() => {
    const heading = detailHeading.current;
    if (detailId && heading) {
      if (window.matchMedia("(max-width: 940px)").matches) heading.scrollIntoView({ block: "start" });
      heading.focus({ preventScroll: true });
    } else if (returnToList.current) {
      returnToList.current = false;
      const point = returnPoint.current;
      returnPoint.current = null;
      if (point) window.scrollTo({ top: point.scrollY });
      (point?.trigger.isConnected ? point.trigger : searchInput.current)?.focus({ preventScroll: true });
    }
  }, [detailId]);

  useEffect(() => {
    const controller = new AbortController();
    request<List>("/api/aprobaciones/excepciones-mora?" + queryString, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const nextPage = page > Math.max(1, data.totalPages) ? Math.max(1, data.totalPages) : data.page;
        if (nextPage !== page) setPage(nextPage);
        else setListRead({ key: listKey, data });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setListRead({ key: listKey, data: null, error: cause instanceof Error ? cause.message : "No se pudieron consultar las solicitudes." });
      });
    return () => controller.abort();
  }, [queryString, listKey, page]);
  useEffect(() => {
    if (!detailId) return;
    const controller = new AbortController();
    request<Detail>("/api/aprobaciones/excepciones-mora/" + detailId, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.item.id !== detailId || (data.credit && data.credit.id !== data.item.creditoId)) {
          throw new Error("El detalle recibido no corresponde a la solicitud seleccionada.");
        }
        setDetailRead({ id: detailId, reload, data });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setDetailRead({ id: detailId, reload, data: null, error: cause instanceof Error ? cause.message : "No se pudo consultar el detalle." });
      });
    return () => controller.abort();
  }, [detailId, reload]);
  useEffect(() => {
    if (!creditId || !createOpen) return;
    const controller = new AbortController();
    createKey.current = null;
    request<List>("/api/aprobaciones/excepciones-mora?creditoId=" + creditId, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        setPreflightRead({ creditId, reload, data });
        setPromiseAmount(String(data.eligibility?.promise.amount || ""));
        setPromiseDate(data.eligibility?.promise.date || "");
        setExpiresOn(data.eligibility?.promise.date || "");
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setPreflightRead({ creditId, reload, data: null });
        setError(cause instanceof Error ? cause.message : "No se pudo verificar el crédito.");
      });
    return () => controller.abort();
  }, [creditId, createOpen, reload]);
  const loadCandidate = useCallback(async (event: FormEvent) => {
    event.preventDefault(); if (query.trim().length < 2 || searching) return;
    candidateController.current?.abort(); const controller = new AbortController(); candidateController.current = controller;
    setSearching(true); setError(""); setCandidateSearched(false);
    try {
      const endpoint = centralAdmin ? "/api/aprobaciones/excepciones-mora/creditos?q=" : "/api/aprobaciones/cartera-mora?q=";
      const data = await request<{ items: MoraExceptionCreditSummary[] }>(endpoint + encodeURIComponent(query.trim()), { signal: controller.signal });
      if (!controller.signal.aborted) { setCandidates(data.items); setCandidateSearched(true); }
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "No se pudo buscar el crédito."); }
    finally { if (!controller.signal.aborted) setSearching(false); }
  }, [centralAdmin, query, searching]);
  const eligibility = preflight?.eligibility;
  const selectedCreditLoaded = Boolean(preflight?.credit && preflight.credit.id === creditId);
  const finiteAuthorization = kind === "PRORROGA" || !noExpiry;
  const complianceBlocked = eligibility?.compliance?.phase === "TOLERANCE" || eligibility?.compliance?.phase === "RESTRICTED";
  const canAuthorizeCompliance = centralAdmin && complianceBlocked && eligibility?.compliance?.canAuthorize === true
    && !eligibility.compliance.paymentDateReview && Boolean(eligibility.compliance.requestId);
  const complianceScope = JSON.stringify({ creditId, kind, expiresOn, noExpiry, amount: eligibility?.promise.amount,
    requestId: eligibility?.compliance?.requestId, phase: eligibility?.compliance?.phase,
    toleranceEndsOn: eligibility?.compliance?.toleranceEndsOn, enabledOn: eligibility?.compliance?.enabledOn,
    canAuthorizeCompliance });
  useEffect(() => { setComplianceConsent(false); setComplianceReason(""); setComplianceConfirmation(null); }, [complianceScope]);
  const complianceAuthorized = canAuthorizeCompliance && complianceConsent && complianceReason.trim().length >= 5 && complianceReason.trim().length <= 1000;
  const complianceReview = JSON.stringify({ scope: complianceScope, consent: complianceConsent, reason: complianceReason.trim() });
  currentComplianceReview.current = complianceAuthorized ? complianceReview : null;
  const allowed = selectedCreditLoaded && (!complianceBlocked || complianceAuthorized) && (centralAdmin || (kind === "PRORROGA" ? eligibility?.prorroga.canRequest : eligibility?.excepcion.canRequest));
  const blockedReason = kind === "PRORROGA" ? eligibility?.prorroga.blockedReason : eligibility?.excepcion.blockedReason;
  const maxDate = !centralAdmin && kind === "PRORROGA" ? eligibility?.maxExpiresOn || undefined : undefined;
  const minDate = !centralAdmin && kind === "PRORROGA" ? eligibility?.minExpiresOn || today : today;

  function filterStatus(value: string) { setStatus(value); setPage(1); }
  function resetDetailActions() {
    setDetailRead(null);
    setDecisionReason("");
    setAmendment(null);
    setConfirm(null);
    changeKey.current = null;
  }
  function openDetail(id: string, trigger?: HTMLButtonElement) {
    if (submitting.current || confirm || id === detailId) return;
    if (trigger) returnPoint.current = { trigger, scrollY: window.scrollY };
    resetDetailActions();
    setDetailId(id);
    setCreateOpen(false);
    setError("");
    setNotice("");
  }
  function openCreate(trigger?: HTMLButtonElement) {
    if (submitting.current || confirm) return;
    if (trigger) returnPoint.current = { trigger, scrollY: window.scrollY };
    resetDetailActions();
    setCreateOpen(true);
    setPreflightRead(null);
    setDetailId(null);
    setError("");
  }
  function closeDetail() {
    if (submitting.current || confirm) return;
    returnToList.current = true;
    resetDetailActions();
    setDetailId(null);
    setError("");
  }
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % tabs.length : event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault(); filterStatus(tabs[next].value);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }
  async function submit(event: FormEvent) {
    event.preventDefault(); if (submitting.current || !creditId || !allowed) return;
    if (canAuthorizeCompliance) { setComplianceConfirmation(complianceReview); return; }
    await createRequest();
  }
  async function createRequest(confirmedScope?: string) {
    if (submitting.current || !creditId || !allowed || (complianceBlocked && (!complianceAuthorized || confirmedScope !== complianceReview || currentComplianceReview.current !== confirmedScope))) return;
    submitting.current = true; setSaving(true); setError(""); setNotice(""); createKey.current ??= crypto.randomUUID();
    try {
      const payload = centralAdmin ? { creditoId: creditId, type: kind, expiresOn: finiteAuthorization ? expiresOn : null, reason, idempotencyKey: createKey.current,
        ...(complianceAuthorized ? { complianceOverride: { requestId: eligibility!.compliance!.requestId, reason: complianceReason.trim() } } : {}) } :
        { creditoId: creditId, type: kind, expiresOn, promiseAmount: Number(promiseAmount), promiseDate, reason, observation, idempotencyKey: createKey.current };
      const data = await request<{ item: MoraExceptionRequestItem; moraSync?: { ok: boolean; message: string } }>("/api/aprobaciones/excepciones-mora", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      createKey.current = null; resetDetailActions(); setCreateOpen(false); setDetailId(data.item.id); setReload(value => value + 1);
      setNotice(centralAdmin ? `${kind === "PRORROGA" ? "Prórroga" : "Excepción"} guardada y autorizada. La gestión quedó registrada en el historial.` : "Solicitud enviada a revisión. Puedes adjuntar sus soportes en el detalle.");
      if (data.moraSync && !data.moraSync.ok) setError(data.moraSync.message);
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo enviar la solicitud."); }
    finally { submitting.current = false; setSaving(false); setComplianceConfirmation(null); }
  }
  async function change(action: "APPROVE" | "REJECT" | "OBSERVE") {
    if (!detail || submitting.current) return;
    const payload = { action, version: detail.item.version, reason: decisionReason.trim() || (action === "APPROVE" ? "Aprobada por administrador central" : "Rechazada por administrador central") };
    const intent = JSON.stringify({ id: detail.item.id, ...payload });
    if (changeKey.current?.intent !== intent) changeKey.current = { intent, key: crypto.randomUUID() };
    submitting.current = true; setSaving(true); setError(""); setNotice("");
    try {
      const response = await request<{ moraSync?: { ok: boolean; message: string } }>("/api/aprobaciones/excepciones-mora/" + detail.item.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, idempotencyKey: changeKey.current.key }) });
      changeKey.current = null; setConfirm(null); setReload(value => value + 1);
      setNotice(action === "OBSERVE" ? "Observación guardada en el historial." : "Decisión guardada en el historial.");
      if (response.moraSync && !response.moraSync.ok) setError(response.moraSync.message);
    } catch (e) { setConfirm(null); setError(e instanceof Error ? e.message : "No se pudo registrar la gestión."); }
    finally { submitting.current = false; setSaving(false); }
  }
  async function retryWhatsApp() {
    if (!detail?.whatsApp?.canRetry || submitting.current) return;
    submitting.current = true; setSaving(true); setError(""); setNotice("");
    try {
      await request("/api/aprobaciones/excepciones-mora/" + detail.item.id + "/whatsapp", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
      });
      setReload(value => value + 1);
      setNotice("Reintento de WhatsApp programado. El envío continuará desde el servidor.");
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo programar el reintento de WhatsApp."); }
    finally { submitting.current = false; setSaving(false); }
  }
  function openAmendment(action: "EDIT" | "CANCEL") {
    if (!centralAdmin || !detail || saving || !["PENDING", "APPROVED"].includes(detail.item.status)) return;
    setError(""); setNotice("");
    setAmendment({ action, version: detail.item.version, expiresOn: detail.item.expiresOn || "", noExpiry: detail.item.expiresOn === null,
      reason: detail.item.reason, observation: detail.item.observation, promiseAmount: detail.item.promiseAmount === null ? "" : String(detail.item.promiseAmount),
      promiseDate: detail.item.promiseDate || "", auditReason: "" });
  }
  function updateAmendment(patch: Partial<AmendmentDraft>) {
    setAmendment(current => current ? { ...current, ...patch } : null);
  }
  function confirmAmendment(event: FormEvent) {
    event.preventDefault();
    if (!centralAdmin || !detail || !amendment || saving) return;
    if (amendment.action === "EDIT" && ((!amendment.noExpiry && !amendment.expiresOn) ||
      ((!detail.item.centralDirect && detail.item.source !== "SYSTEM_DIANA_REQUEST") && (!amendment.promiseDate || !Number.isFinite(Number(amendment.promiseAmount)) || Number(amendment.promiseAmount) <= 0)))) {
      setError("Completa el vencimiento y los datos del compromiso que correspondan."); return;
    }
    setConfirm(amendment.action);
  }
  async function amend() {
    if (!centralAdmin || !detail || !amendment || submitting.current) return;
    const payload = { action: amendment.action, version: amendment.version,
      auditReason: amendment.auditReason.trim() || (amendment.action === "EDIT" ? "Editada por administrador central" : "Cancelada por administrador central"),
      ...(amendment.action === "EDIT" ? { expiresOn: amendment.noExpiry ? null : amendment.expiresOn, reason: amendment.reason, observation: amendment.observation,
        ...((!detail.item.centralDirect && detail.item.source !== "SYSTEM_DIANA_REQUEST") ? { promiseAmount: Number(amendment.promiseAmount), promiseDate: amendment.promiseDate } : {}) } : {}) };
    const intent = JSON.stringify({ id: detail.item.id, ...payload });
    if (changeKey.current?.intent !== intent) changeKey.current = { intent, key: crypto.randomUUID() };
    submitting.current = true; setSaving(true); setError(""); setNotice("");
    try {
      const response = await request<{ moraSync?: { ok: boolean; message: string } }>("/api/aprobaciones/excepciones-mora/" + detail.item.id,
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, idempotencyKey: changeKey.current.key }) });
      changeKey.current = null; setConfirm(null); setAmendment(null); setReload(value => value + 1);
      setNotice(amendment.action === "EDIT" ? "Cambios guardados. La versión anterior permanece en el historial." : "Solicitud cancelada. La autorización dejó de estar vigente y su historial se conserva.");
      if (response.moraSync && !response.moraSync.ok) setError(response.moraSync.message);
    } catch (e) { setConfirm(null); setError(e instanceof Error ? e.message : "No se pudo guardar el cambio."); }
    finally { submitting.current = false; setSaving(false); }
  }
  const currentPage = list?.page || page;
  const total = list?.total ?? 0;
  const totalPages = list?.totalPages || 1;
  const from = total ? (currentPage - 1) * (list?.pageSize || pageSize) + 1 : 0;
  const to = total ? from + (list?.items.length || 0) - 1 : 0;
  const detailCredit = detail?.credit || detail?.item.credit;
  const detailCompliance = detail?.compliance || detail?.eligibility?.compliance || detail?.item.compliance;
  const approvalBlocked = detailCompliance?.phase === "TOLERANCE" || detailCompliance?.phase === "RESTRICTED";
  const canAmend = centralAdmin && detail && ["PENDING", "APPROVED"].includes(detail.item.status);
  const confirmationTitle = confirm === "EDIT" ? "Guardar cambios de la solicitud" : confirm === "CANCEL" ? "Cancelar solicitud" : confirm === "APPROVE" ? "Aprobar solicitud" : "Rechazar solicitud";
  const confirmationDescription = confirm === "CANCEL" ? "La solicitud quedará cancelada y dejará de autorizar la excepción o prórroga. Su historial se conservará con tu usuario, fecha y hora." :
    confirm === "EDIT" ? `Se actualizará la solicitud${amendment?.noExpiry ? " sin vencimiento" : ` con vencimiento ${date(amendment?.expiresOn || null)}`}. La versión anterior y el motivo del cambio quedarán en el historial.` :
    decisionReason.trim() ? `Se registrará tu decisión y el motivo: ${decisionReason}` : "Se registrará la decisión del administrador central con tu usuario, fecha y hora.";
  const confirmationLabel = confirm === "EDIT" ? "Confirmar cambios" : confirm === "CANCEL" ? "Confirmar cancelación" : confirm === "APPROVE" ? "Confirmar aprobación" : "Confirmar rechazo";

  return <main className={styles.main} data-detail={detailId ? "open" : undefined}>
    <PageHeader className={styles.heading} title="Excepciones de mora" actions={
      <div className={styles.headingActions}>
      {centralAdmin && <Button variant="secondary" disabled={saving || Boolean(confirm)} onClick={() => setPolicyOpen(true)}>Política de cumplimiento</Button>}
      <Button className={styles.newRequest} aria-haspopup="dialog" disabled={saving || Boolean(confirm)}
        onClick={event => openCreate(event?.currentTarget)}><Plus size={18} aria-hidden="true" /> Nueva solicitud</Button>
      </div>
    } />
    {error && !createOpen && !detailId && <p role="alert" className={styles.error}>{error}</p>}
    {notice && !detailId && <p role="status" className={styles.notice}>{notice}</p>}
    <Card className={styles.filters}>
      <div className={styles.tabsRow}>
        <Tabs className={styles.tabs} aria-label="Estados de solicitudes">
          {tabs.map((tab, index) => <button key={tab.value} type="button" role="tab" aria-selected={status === tab.value} aria-controls="mora-results" tabIndex={status === tab.value || (!tabs.some(item => item.value === status) && index === 0) ? 0 : -1} className={status === tab.value ? styles.activeTab : ""} onClick={() => filterStatus(tab.value)} onKeyDown={event => tabKey(event, index)}>{tab.label}</button>)}
        </Tabs>
        <Select aria-label="Otros estados" className={styles.otherStates} value={["REJECTED", "REPLACED", "CANCELLED"].includes(status) ? status : ""} onChange={event => { if (event.target.value) filterStatus(event.target.value); }}>
          <option value="">Otros estados</option><option value="REJECTED">Rechazadas</option><option value="REPLACED">Reemplazadas</option><option value="CANCELLED">Canceladas</option>
        </Select>
      </div>
      <div className={styles.toolbar}>
        <form className={styles.search} onSubmit={event => { event.preventDefault(); setAppliedSearch(searchText.trim()); setPage(1); }}>
          <Search size={21} aria-hidden="true" />
          <Input ref={searchInput} type="search" aria-label="Buscar por nombre, cédula o crédito" placeholder="Buscar por nombre, cédula o crédito" value={searchText} maxLength={100} onChange={event => setSearchText(event.target.value)} />
          <button type="submit" className={styles.searchSubmit} aria-label="Buscar solicitudes"><ArrowRight size={18} aria-hidden="true" /></button>
        </form>
        <Select aria-label="Filtrar tipo" value={typeFilter} className={styles.typeFilter} onChange={event => { setTypeFilter(event.target.value); setPage(1); }}><option value="">Todos los tipos</option><option value="EXCEPCION">Excepción</option><option value="PRORROGA">Prórroga</option></Select>
        <Button variant="secondary" className={styles.refresh} onClick={() => setReload(value => value + 1)} disabled={loading || saving || Boolean(confirm)}><RefreshCw size={19} aria-hidden="true" />Actualizar</Button>
      </div>
    </Card>

    <div className={styles.workspace} data-detail={detailId ? "open" : undefined}>
    <div className={styles.listColumn}>
    <Card className={styles.listing}>
      <section id="mora-results" role="tabpanel" aria-label={tabs.find(tab => tab.value === status)?.label || states[status as MoraExceptionStatus]} aria-busy={loading}>
        {loading ? <LoadingState label="Cargando solicitudes de excepción…" /> : listError ? <div className={styles.listError}><p role="alert">{listError}</p><Button variant="secondary" onClick={() => setReload(value => value + 1)}>Reintentar</Button></div> : !list?.items.length ? <EmptyState title="Sin solicitudes" description="No se encontraron solicitudes con estos filtros." /> :
          <DataTable className={styles.tableScroll}>
            <table className={styles.table} role="table" aria-label="Solicitudes de excepción o prórroga">
              <thead role="rowgroup"><tr role="row">
                <th scope="col" role="columnheader">Cliente / Crédito</th><th scope="col" role="columnheader">Producto</th>
                <th scope="col" role="columnheader">Tipo</th><th scope="col" role="columnheader">Vencimiento</th><th scope="col" role="columnheader">Estado</th>
              </tr></thead>
              <tbody role="rowgroup">{list.items.map(item => {
                const name = item.credit?.clienteNombre || "Sin nombre registrado";
                const credit = item.credit?.numeroSadmin || item.credit?.folio;
                return <tr key={item.id} role="row" data-selected={detailId === item.id ? "true" : undefined}>
                  <th scope="row" role="rowheader" className={styles.clientCell}>
                    <button type="button" className={styles.rowButton} aria-expanded={detailId === item.id}
                      aria-controls={detailId ? "mora-detail" : undefined} aria-label={`Ver detalle de ${name}${credit ? `, crédito ${credit}` : ""}`}
                      onClick={event => openDetail(item.id, event?.currentTarget)} disabled={saving || Boolean(confirm)}>
                      <span><strong className={styles.clientName}>{name}</strong>
                        {credit ? <span className={styles.rowCredit}>{item.credit?.numeroSadmin ? "Sadmin " : ""}{credit}</span> : <CreditNumber />}</span>
                      <ChevronRight size={17} aria-hidden="true" className={styles.rowChevron} />
                    </button>
                  </th>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Producto</span><CreditProduct product={item.credit?.producto} /></td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Tipo</span>{item.type === "PRORROGA" ? "Prórroga" : "Excepción"}</td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Vencimiento</span><strong className={styles.expiry}>{displayExpiry(item.expiresOn)}</strong></td>
                  <td role="cell"><span className={styles.mobileLabel} aria-hidden="true">Estado</span><StatusPill tone={tone(item.status)} className={styles.status}>{states[item.status]}</StatusPill>{item.compliance && item.conditionStatus === "BREACHED" && <Badge tone="danger">INCUMPLIDA</Badge>}</td>
                </tr>;
              })}</tbody>
            </table>
          </DataTable>}
      </section>
      <footer className={styles.pagination}>
        <span aria-live="polite">{loading ? "Cargando…" : listError ? "Resultados no disponibles" : `Mostrando ${from} – ${to} de ${total.toLocaleString("es-CO")} solicitudes`}</span>
        <div className={styles.pageActions}>
          <Select aria-label="Solicitudes por página" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}>{[10, 25, 50, 100].map(value => <option key={value} value={value}>{value} por página</option>)}</Select>
          <Button variant="secondary" aria-label="Página anterior" disabled={loading || Boolean(listError) || currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={18} aria-hidden="true" /></Button>
          <span className={styles.currentPage} aria-label={`Página ${currentPage} de ${totalPages}`}>{currentPage}</span>
          <Button variant="secondary" aria-label="Página siguiente" disabled={loading || Boolean(listError) || currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={18} aria-hidden="true" /></Button>
        </div>
      </footer>
    </Card>
    <Link href="/dashboard/aprobaciones/cartera-mora" className={styles.portfolioLink}>Consultar cartera en mora <ArrowRight size={17} aria-hidden="true" /></Link>
    </div>

    <FinserSidePanel open={createOpen} title="Nueva solicitud" closeLabel="Cerrar formulario" busy={saving} onClose={() => { if (!submitting.current) setCreateOpen(false); }}>
      <div className={styles.panelContent}>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        <form onSubmit={loadCandidate} className={styles.candidateSearch}><Input aria-label={centralAdmin ? "Buscar crédito" : "Buscar crédito en mora"} placeholder="Cédula, crédito o IMEI" value={query} onChange={event => { setQuery(event.target.value); setCandidateSearched(false); }} maxLength={100} /><Button type="submit" variant="secondary" disabled={searching || saving || query.trim().length < 2} aria-label="Buscar crédito"><Search size={19} aria-hidden="true" /></Button></form>
        {searching ? <LoadingState label="Buscando créditos…" /> : candidateSearched && !candidates.length ? <p role="status" className={styles.muted}>No se encontraron créditos.</p> : candidates.length > 0 && <div className={styles.candidates}>{candidates.map(item => <button key={item.id} type="button" onClick={() => { setCreditId(item.id); setError(""); }} disabled={saving} className={creditId === item.id ? styles.selectedCandidate : ""}><strong>{item.clienteNombre}</strong><CreditProduct product={item.producto} /><span>CC {identifier(item.clienteDocumento)}</span><span>{item.numeroSadmin ? `Sadmin: ${item.numeroSadmin}` : "PENDIENTE SADMIN"}</span><span>Folio: {item.folio}</span></button>)}</div>}
        {preflightLoading ? <LoadingState label={centralAdmin ? "Cargando crédito…" : "Verificando cuota y reglas…"} /> : preflight?.credit && selectedCreditLoaded && <>
          <div className={styles.selectedCredit}><strong>{preflight.credit.clienteNombre}</strong><p>CC {identifier(preflight.credit.clienteDocumento)}</p><CreditNumber number={preflight.credit.numeroSadmin} /><p>Folio: {preflight.credit.folio}</p><div className={styles.productField}><span className={styles.muted}>Producto</span><CreditProduct product={preflight.credit.producto} /></div><p>{preflight.credit.aliadoNombre} · {preflight.credit.equipo}</p><p>IMEI: {identifier(preflight.credit.imei)}</p><p>Vencido: <strong>{money(preflight.credit.valorVencido)}</strong> · {preflight.credit.diasMora} días de mora</p></div>
          <MoraProrrogaComplianceAlert compliance={eligibility?.compliance} allowRelease={centralAdmin} disabled={saving} onBusyChange={setSaving} onReleased={() => setReload(value => value + 1)} />
          <form onSubmit={submit} className={styles.form}>
            <label>Tipo<Select value={kind} onChange={event => setKind(event.target.value as MoraExceptionType)} disabled={saving}><option value="EXCEPCION">Excepción de mora</option><option value="PRORROGA">Prórroga de pago</option></Select></label>
            {centralAdmin ? <>
              {kind === "EXCEPCION" && <label className={styles.checkbox}><input type="checkbox" checked={noExpiry} onChange={event => setNoExpiry(event.target.checked)} disabled={saving} /> Sin vencimiento</label>}
              {finiteAuthorization && <label>Vencimiento<Input type="date" value={expiresOn} onChange={event => setExpiresOn(event.target.value)} min={today} required disabled={saving} /></label>}
              {finiteAuthorization && <p>Compromiso: <strong>{money(eligibility?.promise.amount || 0)}</strong>. Corresponde al saldo pendiente de la cuota indicado al otorgar.</p>}
              {canAuthorizeCompliance ? <section className={styles.complianceAuthorization} aria-label="Autorización excepcional del administrador central">
                <p>El bloqueo sigue vigente. Solo el administrador central puede autorizar esta solicitud; los demás usuarios y Diana conservarán la restricción.</p>
                <label className={styles.checkbox}><input type="checkbox" checked={complianceConsent} onChange={event => setComplianceConsent(event.target.checked)} disabled={saving} /> Autorizar esta solicitud durante el bloqueo</label>
                <label>Motivo de la autorización excepcional<textarea className="fp-ui-input" value={complianceReason} onChange={event => setComplianceReason(event.target.value)} required minLength={5} maxLength={1000} disabled={saving} /></label>
                <p className={styles.muted}>La autorización se limita a esta gestión y conserva el historial de cumplimiento, tu usuario, el motivo y la fecha.</p>
              </section> : blockedReason && <p className={styles.warning} role="status">{blockedReason}</p>}
              <label>Nota (opcional)<textarea className="fp-ui-input" placeholder="Agrega un motivo o una observación si lo necesitas" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} disabled={saving} /></label>
              <p className={styles.muted}>Se autoriza al guardar. Si existe una excepción vigente, se reemplaza y ambas quedan en el historial.</p>
              <Button type="submit" disabled={saving || !allowed}>{saving ? "Guardando…" : canAuthorizeCompliance ? "Revisar autorización excepcional" : kind === "PRORROGA" ? "Guardar prórroga" : "Guardar excepción"}</Button>
            </> : <>
              {eligibility?.regularInstallment && <p>Cuota {eligibility.regularInstallment.number} · Fecha regular {date(eligibility.regularInstallment.dueDate)}</p>}
              {kind === "PRORROGA" && <p className={styles.notice}>Fecha máxima permitida: <strong>{date(eligibility?.maxExpiresOn || null)}</strong>. Puede solicitarse antes de vencer la cuota pendiente. Autoriza de 1 a 4 días desde su vencimiento del 02 o 17.</p>}
              {blockedReason && <p className={styles.warning} role="status">{blockedReason}</p>}
              <label>Vencimiento<Input type="date" value={expiresOn} onChange={event => setExpiresOn(event.target.value)} min={minDate} max={maxDate} required disabled={saving} /></label>
              <label>Valor que se compromete a pagar<Input type="number" min="1" step="0.01" value={promiseAmount} onChange={event => setPromiseAmount(event.target.value)} required disabled={saving} /></label>
              <label>Fecha del compromiso<Input type="date" min={today} max={expiresOn || maxDate} value={promiseDate} onChange={event => setPromiseDate(event.target.value)} required disabled={saving} /></label>
              <label>Motivo<Input value={reason} onChange={event => setReason(event.target.value)} minLength={5} maxLength={500} required disabled={saving} /></label>
              <label>Observación<textarea className="fp-ui-input" value={observation} onChange={event => setObservation(event.target.value)} minLength={5} maxLength={2000} required disabled={saving} /></label>
              <p className={styles.muted}>Los soportes se adjuntan en el detalle después de enviar. La solicitud queda pendiente del responsable autorizado.</p>
              <Button type="submit" disabled={saving || !allowed}>{saving ? "Enviando…" : "Enviar a revisión"}</Button>
            </>}
          </form>
        </>}
      </div>
    </FinserSidePanel>

    {detailId && <aside id="mora-detail" className={styles.detailPanel} aria-labelledby="mora-detail-title" aria-busy={detailLoading}
      onKeyDown={event => { if (event.key === "Escape" && !confirm) { event.preventDefault(); closeDetail(); } }}>
      <header className={styles.detailHeader}>
        <h2 id="mora-detail-title" tabIndex={-1} ref={detailHeading}>Detalle de solicitud</h2>
        <Button variant="ghost" className={styles.closeDetail} onClick={closeDetail} disabled={saving || Boolean(confirm)} aria-label="Cerrar detalle">
          <X size={21} aria-hidden="true" /><span>Volver al listado</span>
        </Button>
      </header>
      <div className={`${styles.panelContent} ${styles.detailBody}`}>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {notice && <p role="status" className={styles.notice}>{notice}</p>}
        {detailLoading ? <LoadingState label="Cargando historial…" /> : detailError ? <div className={styles.listError}><p role="alert">{detailError}</p><Button variant="secondary" onClick={() => setReload(value => value + 1)}>Reintentar</Button></div> : detail && <>
          <section className={styles.detailIdentity}>
            <div><h3>{detailCredit?.clienteNombre || "Sin nombre registrado"}</h3><CreditNumber number={detailCredit?.numeroSadmin} /></div>
            <StatusPill tone={tone(detail.item.status)}>{states[detail.item.status]}</StatusPill>
          </section>
          <MoraProrrogaComplianceAlert compliance={detailCompliance} allowRelease={centralAdmin} disabled={saving} onBusyChange={setSaving} onReleased={() => setReload(value => value + 1)} />
          <dl className={styles.detailSummary}>
            <div><dt>Folio</dt><dd>{detailCredit?.folio || "Sin registro"}</dd></div>
            <div><dt>Cédula</dt><dd>{identifier(detailCredit?.clienteDocumento)}</dd></div>
            <div><dt>Producto</dt><dd><CreditProduct product={detailCredit?.producto} /></dd></div>
            <div><dt>Tipo</dt><dd>{detail.item.type === "PRORROGA" ? "Prórroga" : "Excepción"}</dd></div>
            <div><dt>Vencimiento</dt><dd className={styles.expiry}>{displayExpiry(detail.item.expiresOn)}</dd></div>
            <div><dt>Responsable</dt><dd>{detail.item.decidedByName || detail.item.createdByName || "Sin registro"}</dd></div>
          </dl>
          <details className={styles.creditContext}>
            <summary>Datos del crédito</summary>
            <dl className={styles.details}>
              <div><dt>Teléfono</dt><dd>{identifier(detailCredit?.clienteTelefono)}</dd></div>
              <div><dt>Equipo</dt><dd>{detailCredit?.equipo || "Sin registro"}</dd></div>
              <div><dt>IMEI</dt><dd>{identifier(detailCredit?.imei)}</dd></div>
              <div><dt>Aliado</dt><dd>{detailCredit?.aliadoNombre || "Sin registro"}</dd></div>
            </dl>
          </details>
          {(detail.item.installmentNumber !== null || (!detail.item.centralDirect && detail.item.source !== "SYSTEM_DIANA_REQUEST" && detail.item.promiseAmount !== null)) &&
            <dl className={styles.details}>
              {detail.item.installmentNumber !== null && <div><dt>Cuota regular</dt><dd>{detail.item.installmentNumber} · {date(detail.item.installmentDueDate)}</dd></div>}
              {(!detail.item.centralDirect && detail.item.source !== "SYSTEM_DIANA_REQUEST") && detail.item.promiseAmount !== null && <><div><dt>Compromiso</dt><dd>{money(detail.item.promiseAmount)} · {date(detail.item.promiseDate)}</dd></div><div><dt>Pago recibido</dt><dd>{money(detail.item.paidTowardPromise)}</dd></div></>}
            </dl>}
          <section className={styles.reason}><h3>Motivo</h3><p>{detail.item.reason || "Sin nota registrada"}</p>{detail.item.observation && <><h3>Observación</h3><p>{detail.item.observation}</p></>}</section>
          <dl className={styles.details}><div><dt>Solicitada por</dt><dd>{detail.item.createdByName}</dd></div><div><dt>Solicitud</dt><dd>{date(detail.item.submittedAt || detail.item.createdAt, true)}</dd></div>{detail.item.decidedByName && <div><dt>Responsable de decisión</dt><dd>{detail.item.decidedByName}</dd></div>}{detail.item.decidedAt && <div><dt>Decisión</dt><dd>{date(detail.item.decidedAt, true)}</dd></div>}{detail.item.decisionReason && <div className={styles.fullWidth}><dt>Motivo de decisión</dt><dd>{detail.item.decisionReason}</dd></div>}</dl>
          {detail.item.cooldownBypassed && <p className={styles.warning}>Enfriamiento omitido por autorización: {detail.item.cooldownBypassReason}</p>}
          {detail.item.conditionStatus === "FULFILLED" && <Badge tone="positive">Compromiso cumplido</Badge>}
          {detail.item.conditionStatus === "BREACHED" && <Badge tone="danger">{detail.item.compliance ? "INCUMPLIDA" : "Compromiso incumplido"}</Badge>}
          {detail.whatsApp && <section className={styles.history} aria-labelledby="mora-whatsapp-title">
            <h3 id="mora-whatsapp-title">WhatsApp de prórroga activada</h3>
            <StatusPill tone={detail.whatsApp.status === "SENT" ? "positive" : detail.whatsApp.status === "FAILED" ? "danger" : "warning"}>
              {detail.whatsApp.status === "SENT" ? "Enviado" : detail.whatsApp.status === "FAILED" ? "Fallido" : "Pendiente"}
            </StatusPill>
            <dl className={styles.details}>
              <div><dt>Activación</dt><dd>{date(detail.whatsApp.activatedAt, true)}</dd></div>
              <div><dt>Días aprobados</dt><dd>{detail.whatsApp.approvedDays === null ? "Sin determinar" : `${detail.whatsApp.approvedDays} días`}</dd></div>
              <div><dt>Autorizada por</dt><dd>{detail.whatsApp.authorizedByName}</dd></div>
              <div><dt>Vencimiento aprobado</dt><dd>{detail.whatsApp.expiresAt ? date(detail.whatsApp.expiresAt, true) : "Sin vencimiento"}</dd></div>
              <div><dt>Envío</dt><dd>{date(detail.whatsApp.sentAt, true)}</dd></div>
              <div><dt>Intentos</dt><dd>{detail.whatsApp.attempts}</dd></div>
            </dl>
            {detail.whatsApp.status === "SENT" && <p className={styles.muted}>El mensaje fue aceptado por WhatsApp. La entrega se confirma en el historial de Atención.</p>}
            {detail.whatsApp.error && <p className={styles.muted}>{detail.whatsApp.error}</p>}
            <div className={styles.management}>
              {detail.whatsApp.canRetry && <Button variant="secondary" disabled={saving} onClick={() => void retryWhatsApp()}>Reintentar WhatsApp</Button>}
              {detail.whatsApp.status === "PENDING" && <Button variant="secondary" disabled={saving} onClick={() => setReload(value => value + 1)}>Actualizar estado de WhatsApp</Button>}
            </div>
          </section>}
          <MoraSupports key={detail.item.id} creditoId={detail.item.creditoId} subjectKind="EXCEPCION" subjectId={detail.item.id} defaultOpen={!centralAdmin} />
          {canAmend && !amendment && <div className={styles.management} aria-label="Administrar solicitud"><Button variant="secondary" disabled={saving} onClick={() => openAmendment("EDIT")}>Editar solicitud</Button><Button variant="danger" disabled={saving} onClick={() => openAmendment("CANCEL")}>Cancelar solicitud</Button></div>}
          {amendment && <form className={`${styles.form} ${styles.amendment}`} aria-labelledby="mora-amendment-title" onSubmit={confirmAmendment}>
            <h3 id="mora-amendment-title">{amendment.action === "EDIT" ? "Editar solicitud" : "Cancelar solicitud"}</h3>
            {amendment.action === "EDIT" ? <>
              {detail.item.centralDirect && !detail.item.compliance && <label className={styles.checkbox}><input type="checkbox" checked={amendment.noExpiry} onChange={event => updateAmendment({ noExpiry: event.target.checked })} disabled={saving} /> Sin vencimiento</label>}
              {!amendment.noExpiry && <label>Vencimiento<Input type="date" value={amendment.expiresOn} onChange={event => updateAmendment({ expiresOn: event.target.value })} required disabled={saving} /></label>}
              <label>Motivo de la solicitud (opcional)<textarea className="fp-ui-input" value={amendment.reason} onChange={event => updateAmendment({ reason: event.target.value })} maxLength={500} disabled={saving} /></label>
              <label>Observación (opcional)<textarea className="fp-ui-input" value={amendment.observation} onChange={event => updateAmendment({ observation: event.target.value })} maxLength={2000} disabled={saving} /></label>
              {(!detail.item.centralDirect && detail.item.source !== "SYSTEM_DIANA_REQUEST") && <><label>Valor del compromiso<Input type="number" min="0.01" step="0.01" value={amendment.promiseAmount} onChange={event => { if (!detail.item.compliance) updateAmendment({ promiseAmount: event.target.value }); }} required disabled={saving} readOnly={Boolean(detail.item.compliance)} /></label>{detail.item.compliance && <p className={styles.muted}>El valor del compromiso aprobado se conserva para evaluar su cumplimiento.</p>}<label>Fecha del compromiso<Input type="date" value={amendment.promiseDate} onChange={event => updateAmendment({ promiseDate: event.target.value })} required disabled={saving} /></label></>}
            </> : <p>La cancelación desactiva esta autorización y conserva todos sus registros.</p>}
            <label>Motivo {amendment.action === "EDIT" ? "del cambio" : "de cancelación"} (opcional)<textarea className="fp-ui-input" value={amendment.auditReason} onChange={event => updateAmendment({ auditReason: event.target.value })} maxLength={1000} disabled={saving} /></label>
            <div className={styles.management}><Button type="submit" variant={amendment.action === "CANCEL" ? "danger" : "primary"} disabled={saving}>{saving ? "Guardando…" : amendment.action === "EDIT" ? "Revisar cambios" : "Revisar cancelación"}</Button><Button type="button" variant="secondary" disabled={saving} onClick={() => setAmendment(null)}>Volver al detalle</Button></div>
          </form>}
          {!amendment && <div className={styles.form}><label>{centralAdmin ? "Observación (opcional)" : "Observación o motivo de decisión"}<textarea className="fp-ui-input" value={decisionReason} onChange={event => { setDecisionReason(event.target.value); changeKey.current = null; }} minLength={centralAdmin ? undefined : 5} maxLength={1000} disabled={saving} /></label>
            <div className={styles.management}><Button variant="secondary" disabled={saving || decisionReason.trim().length < (centralAdmin ? 1 : 5)} onClick={() => void change("OBSERVE")}>Guardar observación</Button>{centralAdmin && detail.item.status === "PENDING" && <><Button disabled={saving || approvalBlocked} onClick={() => setConfirm("APPROVE")}>Aprobar</Button><Button variant="danger" disabled={saving} onClick={() => setConfirm("REJECT")}>Rechazar</Button></>}</div>
          </div>}
          {!centralAdmin && detail.item.status === "PENDING" && <p className={styles.muted}>La decisión corresponde al administrador central autorizado.</p>}
          <section className={styles.history}><h3>Historial de decisiones y responsables</h3><ol>{detail.history.map(item => <li key={item.id}><strong>{actions[item.action]}</strong><p>{date(item.createdAt, true)} · {item.actorName}</p><p>Resultado: {states[item.toStatus]}</p><p className={styles.muted}>{eventReason(item.payload)}</p>{eventChanges(item.payload).length > 0 && <dl className={styles.historyChanges}>{eventChanges(item.payload).map(change => <div key={change.key}><dt>{change.label}</dt><dd><span>Antes: {change.before}</span><span>Después: {change.after}</span></dd></div>)}</dl>}</li>)}</ol></section>
        </>}
      </div>
    </aside>}
    </div>
    <ConfirmDialog open={Boolean(confirm)} title={confirmationTitle} description={confirmationDescription} confirmLabel={confirmationLabel} danger={confirm === "REJECT" || confirm === "CANCEL"} busy={saving} onCancel={() => { if (!submitting.current) setConfirm(null); }} onConfirm={() => { if (confirm === "EDIT" || confirm === "CANCEL") void amend(); else if (confirm) void change(confirm); }} />
    <ConfirmDialog open={complianceConfirmation === complianceReview && complianceAuthorized && Boolean(complianceConfirmation)} title="Autorizar solicitud durante el bloqueo" description={`Se autorizará únicamente esta ${kind === "PRORROGA" ? "prórroga" : "excepción"}${finiteAuthorization ? ` hasta el ${date(expiresOn)}` : " sin vencimiento"}. El bloqueo y el historial anteriores se conservan para los demás canales. Motivo: ${complianceReason.trim()}`} confirmLabel="Confirmar autorización excepcional" busy={saving} onCancel={() => { if (!submitting.current) setComplianceConfirmation(null); }} onConfirm={() => { if (complianceConfirmation === complianceReview && currentComplianceReview.current === complianceConfirmation) void createRequest(complianceConfirmation); }} />
    {centralAdmin && <MoraProrrogaComplianceSettings open={policyOpen} onClose={() => setPolicyOpen(false)} />}
  </main>;
}
