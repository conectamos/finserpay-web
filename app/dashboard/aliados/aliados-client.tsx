"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, MapPin, MoreHorizontal, Plus, Search, Store } from "lucide-react";
import { Button, Card, DataTable, EmptyState, Input, LoadingState, PageHeader, Select, Tabs } from "@/app/_components/finser-ui";
import { normalizeAllyEmail, normalizeAllyWhatsApp } from "@/lib/ally-contact";
import { AllyDetailPanel, NewAllyPanel, type AllyPanelFeedback, type NewAllyFields } from "./ally-panels";
import {
  commercialTotals, filterAllies, formatNumber, formatPercent, redescuentoPorPlataforma,
  type AliadoItem, type AliadosPayload, type AllyStatus, type ContactoAliado, type NuevaSedeState, type Rediscounts,
} from "./ally-directory-data";
import styles from "./aliados.module.css";

const ALLIES_API = "/api/aliados/admin";
const SITES_API = "/api/sedes/admin";
const PAGE_SIZE = 10;
const VIEWS = [
  { id: "commercial", label: "Red comercial" },
  { id: "internal", label: "Operación interna" },
] as const;

const EMPTY_NEW_ALLY: NewAllyFields = {
  nombre: "", codigo: "", email: "", telefonoWhatsapp: "",
  redescuentoAndroidPorcentaje: "10", redescuentoIphonePorcentaje: "10",
};
const EMPTY_SITE: NuevaSedeState = { nombre: "", codigo: "", usuario: "", clave: "" };

type View = (typeof VIEWS)[number]["id"];
type DetailDraft = { contact: ContactoAliado; rediscounts: Rediscounts; site: NuevaSedeState };
type ApiResponse = Partial<AliadosPayload> & { error?: string; mensaje?: string };

async function requestJson(url: string, fallback: string, init?: RequestInit): Promise<ApiResponse> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null) as ApiResponse | null;
  if (!response.ok || !data) throw new Error(data?.error || fallback);
  return data;
}

function hasDirectory(data: ApiResponse): data is AliadosPayload & ApiResponse {
  return Array.isArray(data.aliados);
}

function siteSlug(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "").trim();
}

function suggestedSiteUser(ally: AliadoItem, siteName: string) {
  return [siteSlug(ally.codigo || ally.nombre), siteSlug(siteName)].filter(Boolean).join(".");
}

function normalizeSiteUser(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9.]+/g, "").replace(/\.+/g, ".").replace(/^\.+|\.+$/g, "").trim();
}

function defaultContact(ally: AliadoItem): ContactoAliado {
  return { email: ally.email || "", telefonoWhatsapp: ally.telefonoWhatsapp || "" };
}

function defaultRediscounts(ally: AliadoItem): Rediscounts {
  return {
    android: String(redescuentoPorPlataforma(ally, "android")),
    iphone: String(redescuentoPorPlataforma(ally, "iphone")),
  };
}

function MetricStrip({ label, metrics }: { label: string; metrics: { label: string; value: number }[] }) {
  return (
    <dl aria-label={label} className={styles.metrics}>
      {metrics.map(metric => (
        <div key={metric.label}>
          <dt>{metric.label}</dt>
          <dd>{formatNumber(metric.value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function InternalOperations({ system }: { system: AliadoItem | null }) {
  if (!system) return <Card><EmptyState title="Operación interna no disponible" description="No hay datos de la plataforma central para mostrar." /></Card>;

  return (
    <Card className={styles.internal}>
      <div className={styles.internalHeader}>
        <h2>Plataforma central FINSER PAY</h2>
        <div className={styles.internalActions}>
          <Link href="/dashboard/cartera" className="fp-ui-button is-primary">Cartera central</Link>
          <Link href="/dashboard/sedes" className="fp-ui-button is-secondary">Ver sedes internas</Link>
        </div>
      </div>
      <MetricStrip label="Indicadores de operación interna" metrics={[
        { label: "Sedes internas", value: system.totalSedes },
        { label: "Créditos globales", value: system.totalCreditos },
        { label: "Recaudos", value: system.totalRecaudos },
      ]} />
      <div className={styles.systemSites}>
        <h3>Sedes del sistema</h3>
        {system.sedes.length ? (
          <ul>
            {system.sedes.map(site => (
              <li key={site.id}>
                <Store size={18} aria-hidden="true" />
                <span><strong>{site.nombre}</strong><small>{site.codigo || `SEDE-${site.id}`}</small></span>
              </li>
            ))}
          </ul>
        ) : <p>No hay sedes internas configuradas.</p>}
      </div>
    </Card>
  );
}

function AllyAccessMenu({ ally, onManageAccess }: {
  ally: AliadoItem;
  onManageAccess: (ally: AliadoItem) => void;
}) {
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const action = ally.activo ? "Desactivar" : "Reactivar";

  useEffect(() => {
    if (!open) return;
    const dismiss = () => {
      if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  function placeMenu(button: HTMLButtonElement) {
    if (!menu.current) return;
    trigger.current = button;
    const rect = button.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom >= 60;
    menu.current.style.right = `${Math.max(8, window.innerWidth - rect.right)}px`;
    menu.current.style.top = below ? `${rect.bottom + 4}px` : "";
    menu.current.style.bottom = below ? "" : `${window.innerHeight - rect.top + 4}px`;
  }

  return (
    <>
      <Button
        variant="ghost"
        className={styles.moreActions}
        aria-label={`Más acciones de ${ally.nombre}`}
        popoverTarget={menuId}
        onClick={event => placeMenu(event.currentTarget)}
      >
        <MoreHorizontal size={20} aria-hidden="true" />
      </Button>
      <div
        id={menuId}
        ref={menu}
        popover="auto"
        className={styles.rowMenu}
        role="group"
        aria-label={`Acciones de ${ally.nombre}`}
        onToggle={event => {
          const isOpen = event.newState === "open";
          setOpen(isOpen);
          if (isOpen) event.currentTarget.querySelector("button")?.focus({ preventScroll: true });
        }}
      >
        <Button
          variant="ghost"
          className={ally.activo ? styles.accessDanger : undefined}
          aria-haspopup="dialog"
          aria-label={`${action} ${ally.nombre}`}
          onClick={() => {
            menu.current?.hidePopover();
            trigger.current?.focus({ preventScroll: true });
            onManageAccess(ally);
          }}
        >
          {action}
        </Button>
      </div>
    </>
  );
}

function AllyTable({ allies, onOpen, onManageAccess }: {
  allies: AliadoItem[];
  onOpen: (id: number) => void;
  onManageAccess?: (ally: AliadoItem) => void;
}) {
  return (
    <DataTable className={styles.tableWrap} role="region" aria-label="Directorio desplazable de aliados" tabIndex={0}>
      <table className={styles.table} aria-labelledby="registered-allies-title" role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Aliado</th>
            <th scope="col" role="columnheader">Sedes</th>
            <th scope="col" role="columnheader">Créditos</th>
            <th scope="col" role="columnheader">Recaudos</th>
            <th scope="col" role="columnheader">Redesc. Android</th>
            <th scope="col" role="columnheader">Redesc. iPhone</th>
            <th scope="col" role="columnheader">Acción</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {allies.map(ally => <tr key={ally.id} role="row">
            <th scope="row" role="rowheader" className={styles.allyCell}>
              <div className={styles.identity}>
                <strong>{ally.nombre}</strong>
                <div className={styles.allyMeta}>
                  <small>{ally.codigo || "Sin código"}</small>
                  <span className={styles.allyStatus} data-active={ally.activo}>{ally.activo ? "Activo" : "Inactivo"}</span>
                </div>
              </div>
            </th>
            <td role="cell">{formatNumber(ally.totalSedes)}</td>
            <td role="cell">{formatNumber(ally.totalCreditos)}</td>
            <td role="cell">{formatNumber(ally.totalRecaudos)}</td>
            <td role="cell">{formatPercent(redescuentoPorPlataforma(ally, "android"))} %</td>
            <td role="cell">{formatPercent(redescuentoPorPlataforma(ally, "iphone"))} %</td>
            <td role="cell" className={styles.actionCell}>
              <div className={styles.rowActions}>
                <Button variant="ghost" className={styles.detailLink} aria-haspopup="dialog" aria-label={`Ver detalle de ${ally.nombre}`} onClick={() => onOpen(ally.id)}>
                  Ver detalle <ArrowRight size={16} aria-hidden="true" />
                </Button>
                {onManageAccess && <AllyAccessMenu ally={ally} onManageAccess={onManageAccess} />}
              </div>
            </td>
          </tr>)}
        </tbody>
      </table>
    </DataTable>
  );
}

export default function AliadosClient() {
  const [data, setData] = useState<AliadosPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [feedback, setFeedback] = useState<AllyPanelFeedback | null>(null);
  const [view, setView] = useState<View>("commercial");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<AllyStatus>("todos");
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [newAlly, setNewAlly] = useState(EMPTY_NEW_ALLY);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [accessChange, setAccessChange] = useState<{ aliadoId: number; activo: boolean } | null>(null);
  const [drafts, setDrafts] = useState<Record<number, Partial<DetailDraft>>>({});
  const [busy, setBusy] = useState(false);
  const writeInFlight = useRef(false);

  const loadDirectory = useCallback((signal?: AbortSignal) => {
    return requestJson(ALLIES_API, "No se pudo cargar la gestión de aliados.", { cache: "no-store", signal })
      .then(result => {
        if (!hasDirectory(result)) throw new Error("El listado de aliados no está disponible.");
        if (signal?.aborted) return false;
        setData(result);
        setReadError("");
        return true;
      })
      .catch((error: unknown) => {
        if (!signal?.aborted) setReadError(error instanceof Error ? error.message : "Error cargando aliados y sedes.");
        return false;
      })
      .finally(() => { if (!signal?.aborted) setLoading(false); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => controller.abort();
  }, [loadDirectory]);

  function reloadDirectory() {
    setLoading(true);
    return loadDirectory();
  }

  const allies = data?.aliados ?? [];
  const central = Boolean(data?.scope?.central);
  const totals = commercialTotals(allies);
  const filtered = filterAllies(allies, query, status);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const resultsLabel = filtered.length === 1 ? "aliado" : "aliados";
  const currentPage = Math.min(page, totalPages);
  const firstIndex = (currentPage - 1) * PAGE_SIZE;
  const visible = filtered.slice(firstIndex, firstIndex + PAGE_SIZE);
  const selected = allies.find(ally => ally.id === selectedId) ?? null;
  const contact = selected ? drafts[selected.id]?.contact ?? defaultContact(selected) : { email: "", telefonoWhatsapp: "" };
  const rediscounts = selected ? drafts[selected.id]?.rediscounts ?? defaultRediscounts(selected) : { android: "", iphone: "" };
  const siteForm = selected ? drafts[selected.id]?.site ?? EMPTY_SITE : EMPTY_SITE;

  function openDetails(id: number) {
    setFeedback(null);
    setAccessChange(null);
    setSelectedId(id);
  }

  function requestAccessChange(ally: AliadoItem) {
    if (!central || loading || writeInFlight.current) return;
    openDetails(ally.id);
    setAccessChange({ aliadoId: ally.id, activo: !ally.activo });
  }

  async function updateAccess(ally: AliadoItem) {
    if (!central || loading || writeInFlight.current || accessChange?.aliadoId !== ally.id) return;
    const { activo } = accessChange;
    await save({
      method: "PATCH",
      fail: activo ? "No se pudo reactivar el aliado." : "No se pudo desactivar el aliado.",
      success: activo ? "Acceso del aliado reactivado." : "Acceso del aliado desactivado.",
      body: () => ({ aliadoId: ally.id, activo }),
    });
    setAccessChange(null);
  }

  function editDraft<Key extends keyof DetailDraft>(id: number, key: Key, value: DetailDraft[Key] | undefined) {
    setDrafts(previous => ({ ...previous, [id]: { ...previous[id], [key]: value } }));
  }

  async function save({
    url = ALLIES_API, method, body, fail, success, onSaved, closeAfter,
  }: {
    url?: string; method: "POST" | "PATCH"; body: () => object; fail: string;
    success: string; onSaved?: () => void; closeAfter?: boolean;
  }) {
    if (writeInFlight.current || loading) return;
    writeInFlight.current = true;
    setBusy(true);
    setNotice("");
    setFeedback(null);
    try {
      const result = await requestJson(url, fail, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()),
      });
      if (hasDirectory(result)) {
        setData(result);
        setReadError("");
      }
      onSaved?.();
      const upToDate = hasDirectory(result) || await reloadDirectory();
      const text = upToDate ? success : `${success} El listado está pendiente de actualización.`;
      if (closeAfter) {
        setCreating(false);
        setNotice(text);
      } else {
        setFeedback({ kind: "success", text });
      }
    } catch (error) {
      setFeedback({ kind: "error", text: error instanceof Error ? error.message : fail });
    } finally {
      writeInFlight.current = false;
      setBusy(false);
    }
  }

  function createAlly() {
    if (!central || !newAlly.nombre.trim()) return;
    void save({
      method: "POST", fail: "No se pudo crear el aliado.", success: "Aliado creado correctamente.",
      body: () => ({ ...newAlly, email: normalizeAllyEmail(newAlly.email), telefonoWhatsapp: normalizeAllyWhatsApp(newAlly.telefonoWhatsapp) }),
      onSaved: () => setNewAlly(EMPTY_NEW_ALLY), closeAfter: true,
    });
  }

  function saveContact(ally: AliadoItem) {
    void save({
      method: "PATCH", fail: "No se pudo guardar el contacto del aliado.", success: "Contacto del aliado actualizado.",
      body: () => ({ aliadoId: ally.id, email: normalizeAllyEmail(contact.email), telefonoWhatsapp: normalizeAllyWhatsApp(contact.telefonoWhatsapp) }),
      onSaved: () => editDraft(ally.id, "contact", undefined),
    });
  }

  function saveRediscounts(ally: AliadoItem) {
    if (!central) return;
    void save({
      method: "PATCH", fail: "No se pudieron actualizar los redescuentos.", success: "Redescuentos actualizados.",
      body: () => ({ aliadoId: ally.id, redescuentoAndroidPorcentaje: rediscounts.android, redescuentoIphonePorcentaje: rediscounts.iphone }),
      onSaved: () => editDraft(ally.id, "rediscounts", undefined),
    });
  }

  function editSite(ally: AliadoItem, field: keyof NuevaSedeState, value: string) {
    const next = { ...siteForm, [field]: field === "usuario" ? normalizeSiteUser(value) : value };
    if (field === "nombre" && (!siteForm.usuario || siteForm.usuario === suggestedSiteUser(ally, siteForm.nombre))) {
      next.usuario = suggestedSiteUser(ally, value);
    }
    editDraft(ally.id, "site", next);
  }

  function createSite(ally: AliadoItem) {
    if (!siteForm.nombre.trim() || !siteForm.usuario.trim() || !siteForm.clave.trim()) return;
    void save({
      url: SITES_API, method: "POST", fail: "No se pudo crear la sede.", success: `Sede creada correctamente para ${ally.nombre}.`,
      body: () => ({ aliadoId: ally.id, ...siteForm }),
      onSaved: () => editDraft(ally.id, "site", undefined),
    });
  }

  function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 }[event.key];
    if (next === undefined || !central) return;
    event.preventDefault();
    setView(VIEWS[next].id);
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
  }

  return (
    <main className={styles.main}>
      <PageHeader className={styles.heading} title="Aliados y cobertura"
        actions={<>
          <Link href="/dashboard/sedes" className="fp-ui-button is-secondary"><MapPin size={17} aria-hidden="true" />Gestionar sedes</Link>
          {central && <Button aria-haspopup="dialog" disabled={loading} onClick={() => { setFeedback(null); setCreating(true); }}>
            <Plus size={18} aria-hidden="true" />Nuevo aliado
          </Button>}
        </>}
      />

      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {readError && <div className={styles.readError}>
        <p role="alert">{readError}</p>
        <Button variant="secondary" disabled={loading} onClick={() => void reloadDirectory()}>Reintentar lectura</Button>
      </div>}
      {loading && !data && <LoadingState label="Cargando aliados y sedes…" />}

      {data && <>
        <Tabs className={styles.tabs} aria-label="Áreas de aliados y cobertura">
          {VIEWS.filter(item => item.id === "commercial" || central).map(({ id, label }, index) =>
            <button key={id} id={`alli-tab-${id}`} role="tab" type="button" aria-controls={`alli-panel-${id}`}
              aria-selected={view === id} tabIndex={view === id ? 0 : -1} onClick={() => setView(id)}
              onKeyDown={event => moveTabFocus(event, index)}>{label}</button>
          )}
        </Tabs>

        <section id="alli-panel-commercial" role="tabpanel" aria-labelledby="alli-tab-commercial" className={styles.view} hidden={view !== "commercial"}>
          <MetricStrip label="Indicadores de la red comercial" metrics={[
            { label: "Aliados activos", value: totals.active },
            { label: "Sedes comerciales", value: totals.sites },
            { label: "Créditos colocados", value: totals.credits },
            { label: "Recaudos registrados", value: totals.receipts },
          ]} />

          <Card className={styles.directory}>
            <div className={styles.directoryHeader}>
              <h2 id="registered-allies-title">Aliados registrados</h2>
              <div className={styles.filters}>
                <label className={styles.search}>
                  <Search size={18} aria-hidden="true" />
                  <span className={styles.srOnly}>Buscar por nombre o código</span>
                  <Input type="search" value={query} placeholder="Buscar por nombre o código"
                    onChange={event => { setQuery(event.target.value); setPage(1); }} />
                </label>
                <Select aria-label="Estado del aliado" value={status} onChange={event => { setStatus(event.target.value as AllyStatus); setPage(1); }}>
                  <option value="todos">Todos los estados</option>
                  <option value="activos">Activos</option>
                  <option value="inactivos">Inactivos</option>
                </Select>
              </div>
            </div>
            {visible.length ? <AllyTable allies={visible} onOpen={openDetails} onManageAccess={central ? requestAccessChange : undefined} /> : <EmptyState
              className={styles.empty}
              title={allies.length ? "No hay aliados con estos filtros" : "Aún no hay aliados comerciales"}
              action={allies.length ? <Button variant="secondary" onClick={() => { setQuery(""); setStatus("todos"); setPage(1); }}>Limpiar filtros</Button> : undefined}
            />}
            <footer className={styles.directoryFooter}>
              <p role="status">
                {totalPages > 1 ? `${firstIndex + 1}–${firstIndex + visible.length} de ` : ""}
                {formatNumber(filtered.length)} {resultsLabel}
              </p>
              {totalPages > 1 && <nav className={styles.pages} aria-label="Páginas de aliados">
                <Button variant="secondary" aria-label="Página anterior" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>
                  <ChevronLeft size={19} aria-hidden="true" />
                </Button>
                <span aria-current="page" aria-label={`Página ${currentPage} de ${totalPages}`}>{currentPage}</span>
                <Button variant="secondary" aria-label="Página siguiente" disabled={currentPage === totalPages} onClick={() => setPage(currentPage + 1)}>
                  <ChevronRight size={19} aria-hidden="true" />
                </Button>
              </nav>}
            </footer>
          </Card>
        </section>

        {central && <section id="alli-panel-internal" role="tabpanel" aria-labelledby="alli-tab-internal" className={styles.view} hidden={view !== "internal"}>
          <InternalOperations system={data.sistemaCentral ?? null} />
        </section>}
      </>}

      <NewAllyPanel open={creating} busy={busy} values={newAlly} feedback={creating ? feedback : null}
        onClose={() => setCreating(false)} onChange={(field, value) => setNewAlly(previous => ({ ...previous, [field]: value }))} onSave={createAlly} />
      {selected && <AllyDetailPanel ally={selected} canEditRediscounts={central} busy={busy} feedback={feedback}
        accessChange={central && accessChange?.aliadoId === selected.id ? accessChange : null}
        onRequestAccessChange={central ? () => requestAccessChange(selected) : undefined}
        onCancelAccessChange={() => { if (!writeInFlight.current) setAccessChange(null); }}
        onConfirmAccessChange={() => void updateAccess(selected)}
        onClose={() => { setAccessChange(null); setSelectedId(null); }}
        contact={contact} rediscounts={rediscounts} siteForm={siteForm} siteUserPlaceholder={suggestedSiteUser(selected, "principal")}
        onContactChange={(field, value) => editDraft(selected.id, "contact", { ...contact, [field]: value })}
        onRediscountChange={(field, value) => editDraft(selected.id, "rediscounts", { ...rediscounts, [field]: value.replace(/[^0-9,.]/g, "").replace(",", ".") })}
        onSiteChange={(field, value) => editSite(selected, field, value)}
        onSaveContact={() => saveContact(selected)} onSaveRediscounts={() => saveRediscounts(selected)} onCreateSite={() => createSite(selected)} />}
    </main>
  );
}
