"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Search, X } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Input, LoadingState } from "@/app/_components/finser-ui";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { COLLECTION_MESSAGE_RESUME_AFTER_DAYS, normalizeCollectionMessagePauseDocument,
  type CollectionMessagePauseItem } from "@/lib/collection-message-pause-core";
import styles from "./pause-list.module.css";

const endpoint = "/api/cartera/pausa-mensajes";
const pageSize = 25;
type List = { items: CollectionMessagePauseItem[]; total: number; page: number; pageSize: number };
type ApiBody = { ok?: boolean; error?: string; items?: CollectionMessagePauseItem[]; total?: number;
  page?: number; pageSize?: number; added?: number; reactivated?: number; unchanged?: number; removed?: boolean };
const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat("es-CO", {
    dateStyle: "medium", timeZone: "America/Bogota",
  }).format(parsed) : "Sin fecha";
};
function validList(body: ApiBody): body is ApiBody & List {
  return body.ok === true && Array.isArray(body.items) && body.items.every(item => item &&
    typeof item.id === "string" && typeof item.document === "string" &&
    typeof item.reason === "string" && typeof item.createdByName === "string" &&
    typeof item.createdAt === "string" && Number.isSafeInteger(item.version) && item.version > 0) &&
    Number.isSafeInteger(body.total) && body.total! >= 0 && Number.isSafeInteger(body.page) && body.page! > 0 &&
    Number.isSafeInteger(body.pageSize) && body.pageSize! > 0;
}

export default function CollectionMessagePauseList() {
  const [documents, setDocuments] = useState("");
  const [reason, setReason] = useState("");
  const [search, setSearch] = useState("");
  const [criteria, setCriteria] = useState({ q: "", page: 1 });
  const [reload, setReload] = useState(0);
  const [list, setList] = useState<List | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"add" | "remove" | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, setConfirm] = useState<CollectionMessagePauseItem | null>(null);
  const busyRef = useRef(false), mounted = useRef(true), readSequence = useRef(0);
  const tokens = documents.split(/[,;\r\n]+/).map(value => value.trim()).filter(Boolean);
  const valid = tokens.length > 0 && tokens.length <= 200 && tokens.every(value => normalizeCollectionMessagePauseDocument(value) !== null);
  const refresh = () => setReload(value => value + 1);
  function deny() {
    setDenied(true); setList(null); setConfirm(null); setDocuments(""); setReason(""); setSearch("");
    setError("Tu sesión ya no tiene acceso a esta lista. Vuelve a ingresar con una cuenta administradora central.");
  }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (denied) return;
    const controller = new AbortController(), sequence = ++readSequence.current;
    setLoading(true); setError("");
    const query = new URLSearchParams({ q: criteria.q, page: String(criteria.page), pageSize: String(pageSize) });
    void (async () => {
      try {
        const response = await fetch(`${endpoint}?${query}`, { method: "GET", cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted || sequence !== readSequence.current || !mounted.current) return;
        if (response.status === 401 || response.status === 403) { deny(); return; }
        const body: ApiBody = await response.json();
        if (controller.signal.aborted || sequence !== readSequence.current || !mounted.current) return;
        if (!response.ok || !validList(body)) throw new Error("READ_FAILED");
        const lastPage = Math.max(1, Math.ceil(body.total / body.pageSize));
        if (criteria.page > lastPage) { setCriteria(value => ({ ...value, page: lastPage })); return; }
        setList({ items: body.items, total: body.total, page: body.page, pageSize: body.pageSize });
      } catch {
        if (!controller.signal.aborted && sequence === readSequence.current && mounted.current)
          setError("No se pudo actualizar la lista. Pulsa Actualizar para intentarlo de nuevo.");
      } finally {
        if (!controller.signal.aborted && sequence === readSequence.current && mounted.current) setLoading(false);
      }
    })();
    return () => { controller.abort(); };
  }, [criteria.q, criteria.page, reload, denied]);

  async function mutate(kind: "add" | "remove") {
    if (busyRef.current || denied || (kind === "add" ? !valid : !confirm)) return;
    busyRef.current = true; setBusy(kind); setError(""); setNotice("");
    try {
      const response = await fetch(endpoint, { method: kind === "add" ? "POST" : "PATCH", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(kind === "add"
          ? { documents, ...(reason.trim() ? { reason: reason.trim() } : {}) }
          : { id: confirm!.id, version: confirm!.version }) });
      if (!mounted.current) return;
      if (response.status === 401 || response.status === 403) { deny(); return; }
      const body: ApiBody = await response.json();
      if (!mounted.current) return;
      if (response.status === 409) {
        setConfirm(null); setList(null); setError("La lista cambió. Actualízala y revisa la cédula antes de confirmar nuevamente.");
        return;
      }
      if (!response.ok || body.ok !== true || (kind === "remove" ? body.removed !== true :
        ![body.added, body.reactivated, body.unchanged].every(value => Number.isSafeInteger(value) && value! >= 0))) {
        setError(typeof body.error === "string" && response.status === 400 ? body.error.slice(0, 400)
          : "No se pudo confirmar el cambio. Actualiza la lista antes de intentarlo de nuevo.");
        return;
      }
      if (kind === "add") {
        setDocuments(""); setReason("");
        setNotice(`Guardado: ${body.added} agregadas, ${body.reactivated} reactivadas y ${body.unchanged} que ya estaban en la lista.`);
      } else {
        setNotice("Cédula retirada. Retoma las reglas normales; no se inicia un envío inmediato.");
      }
      setConfirm(null); refresh();
    } catch {
      if (mounted.current) setError("No se pudo confirmar el cambio. Actualiza la lista antes de intentarlo de nuevo.");
    } finally {
      busyRef.current = false;
      if (mounted.current) { setBusy(null); setConfirm(null); }
    }
  }
  function submit(event: FormEvent) { event.preventDefault(); void mutate("add"); }
  function find(event: FormEvent) {
    event.preventDefault(); if (busyRef.current || denied) return;
    setCriteria({ q: search.trim(), page: 1 }); refresh();
  }
  const pages = Math.max(1, Math.ceil((list?.total || 0) / pageSize));
  return <div className={styles.sections}>
    <p className={styles.explanation}>Las cédulas de esta lista no reciben mensajes automáticos ni plantillas de cobro mientras estén al día o tengan menos de {COLLECTION_MESSAGE_RESUME_AFTER_DAYS} días de mora. Desde el día {COLLECTION_MESSAGE_RESUME_AFTER_DAYS} se aplican las reglas normales de mensajes. Las llamadas de cobranza se conservan desde que el crédito está en mora, con sus horarios y protecciones vigentes.</p>
    <p className={styles.muted}>Esta pausa no cambia la deuda, las fechas ni las prórrogas. No bloquea el texto libre ni los contactos realizados fuera de FINSER PAY.</p>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    <Card className={styles.card}>
      <h2>Agregar cédulas</h2>
      <form onSubmit={submit} className={styles.form}>
        <label htmlFor="pause-documents">Cédulas</label>
        <textarea id="pause-documents" className={`fp-ui-input ${styles.documents}`} value={documents} maxLength={12000}
          disabled={!!busy || denied} onChange={event => setDocuments(event.target.value)} aria-describedby="pause-document-help" />
        <p id="pause-document-help" className={styles.muted}>Hasta 200, separadas por comas, punto y coma o saltos de línea. De 5 a 15 dígitos; se admiten puntos, guiones y espacios.</p>
        {documents.trim() && !valid ? <p className={styles.error}>Revisa el formato y el límite de 200 cédulas.</p> : null}
        <label htmlFor="pause-reason">Motivo <span className={styles.muted}>(opcional)</span></label>
        <Input id="pause-reason" value={reason} maxLength={500} disabled={!!busy || denied} onChange={event => setReason(event.target.value)} />
        <div className={styles.actions}><Button type="submit" disabled={!valid || !!busy || denied}><Plus size={18} aria-hidden="true" />{busy === "add" ? "Guardando…" : "Agregar a la lista"}</Button></div>
      </form>
    </Card>
    <Card className={styles.card}>
      <div className={styles.listHeading}><h2>Cédulas en pausa {list ? <span className={styles.muted}>({list.total})</span> : null}</h2>
        <Button variant="secondary" onClick={refresh} disabled={loading || !!busy || denied}><RefreshCw size={18} aria-hidden="true" />Actualizar</Button></div>
      <form className={styles.search} onSubmit={find}>
        <label htmlFor="pause-search" className={styles.searchLabel}>Buscar por cédula</label>
        <Input id="pause-search" value={search} maxLength={100} disabled={!!busy || denied} onChange={event => setSearch(event.target.value)} />
        <Button variant="secondary" type="submit" disabled={!!busy || denied}><Search size={18} aria-hidden="true" />Buscar</Button>
      </form>
      <div aria-busy={loading}>
        {loading ? <LoadingState label="Cargando cédulas…" /> : denied ? null : list?.items.length ? <DataTable className={styles.table}>
          <table><caption className={styles.srOnly}>Cédulas con pausa de mensajes de cobro</caption>
            <thead><tr><th scope="col">Cédula</th><th scope="col">Motivo</th><th scope="col">Responsable</th><th scope="col">Fecha de registro</th><th scope="col">Acción</th></tr></thead>
            <tbody>{list.items.map(item => <tr key={item.id}><td className={styles.document}>{item.document}</td><td className={styles.reason}>{item.reason || "Sin motivo"}</td><td>{item.createdByName}</td><td>{date(item.createdAt)}</td><td>
              <Button variant="ghost" aria-label={`Quitar ${item.document} de la pausa`} disabled={!!busy || denied} onClick={() => { if (!busyRef.current) setConfirm(item); }}><X size={17} aria-hidden="true" />Quitar</Button>
            </td></tr>)}</tbody></table>
        </DataTable> : list ? <EmptyState title={criteria.q ? "Sin coincidencias" : "No hay cédulas en pausa"} description={criteria.q ? "Prueba con otra cédula." : "Agrega las cédulas que tendrán esta condición de mensajes."} /> : null}
      </div>
      <nav className={styles.pagination} aria-label="Páginas de cédulas en pausa">
        <span>{list ? `${list.total} registros · página ${list.page} de ${pages}` : "Lista sin consultar"}</span>
        <div><Button variant="secondary" disabled={loading || !!busy || denied || criteria.page <= 1} onClick={() => setCriteria(value => ({ ...value, page: value.page - 1 }))}>Anterior</Button>
          <Button variant="secondary" disabled={loading || !!busy || denied || !list || criteria.page >= pages} onClick={() => setCriteria(value => ({ ...value, page: value.page + 1 }))}>Siguiente</Button></div>
      </nav>
    </Card>
    <ConfirmDialog open={!!confirm} title="Quitar cédula de la pausa" description={`¿Quitar ${confirm?.document || "esta cédula"} de la lista? Retomará las reglas normales de mensajes de cobro. Esta acción no inicia un envío inmediato.`}
      confirmLabel="Quitar de la lista" busy={busy === "remove"} onCancel={() => { if (!busyRef.current) setConfirm(null); }} onConfirm={() => { void mutate("remove"); }} />
  </div>;
}
