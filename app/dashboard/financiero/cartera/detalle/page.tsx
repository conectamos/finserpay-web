"use client";

import { ArrowLeft, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { Button, EmptyState, Input, LoadingState, PageHeader, Select } from "@/app/_components/finser-ui";
import GastoCarteraForm from "@/app/_components/gasto-cartera-form";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { useLiveRefresh } from "@/lib/use-live-refresh";
import styles from "./gastos.module.css";

type Sede = { id: number; nombre: string };
type Gasto = {
  id: number;
  valor: number;
  observacion: string | null;
  sedeId: number;
  createdAt: string;
  sede?: { nombre: string };
};
type Historial = { sedeId: string; items: Gasto[]; total: number };
type Panel = { tipo: "registro" } | { tipo: "edicion"; gasto: Gasto };

const gastosUrl = "/api/financiero/cartera";
const pesos = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 });
const fechaCorta = new Intl.DateTimeFormat("es-CO", {
  day: "2-digit", month: "short", year: "numeric", timeZone: "America/Bogota",
});
const fechaCompleta = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "long", timeStyle: "short", timeZone: "America/Bogota",
});

function formatoPesos(valor: number) {
  return "$ " + pesos.format(valor);
}

export default function DetalleCarteraPage() {
  const [esAdminCentral, setEsAdminCentral] = useState(false);
  const [sedes, setSedes] = useState<Sede[]>([]);
  const [sedeFiltro, setSedeFiltro] = useState("");
  const [historial, setHistorial] = useState<Historial | null>(null);
  const [errorCarga, setErrorCarga] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [errorAccion, setErrorAccion] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [panelOcupado, setPanelOcupado] = useState(false);
  const [porEliminar, setPorEliminar] = useState<Gasto | null>(null);
  const [eliminando, setEliminando] = useState(false);
  const peticion = useRef<AbortController | null>(null);
  const bloqueoEliminar = useRef(false);

  const cargarHistorial = useCallback((sedeId: string) => {
    peticion.current?.abort();
    const controller = new AbortController();
    peticion.current = controller;
    const url = sedeId ? gastosUrl + "?sedeId=" + encodeURIComponent(sedeId) : gastosUrl;
    return fetch(url, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) setHistorial(null);
          setErrorCarga(data.error || "No se pudo cargar el historial de gastos.");
          return;
        }
        setHistorial({ sedeId, items: data.items, total: data.total });
        setErrorCarga("");
      })
      .catch(() => {
        if (!controller.signal.aborted) setErrorCarga("No se pudo cargar el historial de gastos.");
      });
  }, []);

  const cargarPerfil = useCallback((signal?: AbortSignal) =>
    fetch("/api/session", { cache: "no-store", signal })
      .then(async (res) => {
        const user = res.ok ? await res.json() : null;
        if (signal?.aborted) return;
        setEsAdminCentral(
          String(user?.rolNombre || "").toUpperCase() === "ADMIN" &&
            isFinserPayCentralAlly(user?.aliadoAccesoCodigo),
        );
      })
      .catch(() => {}),
  []);

  useEffect(() => {
    const controller = new AbortController();
    void cargarPerfil(controller.signal);
    void fetch("/api/sedes", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (res.ok) {
          const data = await res.json();
          if (!controller.signal.aborted) setSedes(Array.isArray(data) ? data : []);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [cargarPerfil]);

  useEffect(() => {
    void cargarHistorial(sedeFiltro);
    return () => peticion.current?.abort();
  }, [cargarHistorial, sedeFiltro]);

  useLiveRefresh(() => {
    void cargarPerfil();
    return cargarHistorial(sedeFiltro);
  });

  const historialVisible = historial?.sedeId === sedeFiltro ? historial : null;

  function abrirPanel(nextPanel: Panel) {
    setMensaje("");
    setErrorAccion("");
    setPanel(nextPanel);
  }

  function completarAccion(aviso: string) {
    setPanel(null);
    setPorEliminar(null);
    setMensaje(aviso);
    void cargarHistorial(sedeFiltro);
  }

  async function eliminarGasto() {
    if (!porEliminar || bloqueoEliminar.current) return;
    bloqueoEliminar.current = true;
    setEliminando(true);
    setErrorAccion("");
    setMensaje("");
    try {
      const res = await fetch(gastosUrl, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: porEliminar.id }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "No se pudo eliminar el gasto.");
      }
      completarAccion("Gasto eliminado.");
    } catch (error) {
      setPorEliminar(null);
      setErrorAccion(error instanceof Error ? error.message : "No se pudo eliminar el gasto.");
    } finally {
      bloqueoEliminar.current = false;
      setEliminando(false);
    }
  }

  return (
    <div className={styles.page}>
      <header className={styles.brandBar}>
        <div className={styles.frame}>
          <Link href="/dashboard" className={styles.brand} aria-label="FINSER PAY, inicio">
            <span className={styles.wordmark} aria-hidden="true" />
          </Link>
        </div>
      </header>

      <main className={styles.frame}>
        <Link href="/dashboard/cartera" className={styles.back}>
          <ArrowLeft size={16} aria-hidden="true" /> Volver a cartera
        </Link>
        <PageHeader
          title="Gastos de operación"
          className={styles.heading}
          actions={
            <Button onClick={() => abrirPanel({ tipo: "registro" })}>
              <Plus size={17} aria-hidden="true" /> Registrar gasto
            </Button>
          }
        />

        <div className={styles.summary}>
          {esAdminCentral && (
            <label className={styles.filter} htmlFor="gastos-sede">
              Sede
              <Select
                id="gastos-sede"
                value={sedeFiltro}
                onChange={(event) => {
                  setErrorCarga("");
                  setSedeFiltro(event.target.value);
                }}
              >
                <option value="">Todas las sedes</option>
                {sedes.map((sede) => <option key={sede.id} value={sede.id}>{sede.nombre}</option>)}
              </Select>
            </label>
          )}
          <dl className={styles.total}>
            <dt>Total de gastos</dt>
            <dd aria-live="polite">{historialVisible ? formatoPesos(historialVisible.total) : "—"}</dd>
          </dl>
        </div>

        {mensaje && <p className={styles.notice} role="status">{mensaje}</p>}
        {errorAccion && <p className={styles.error} role="alert">{errorAccion}</p>}
        {errorCarga && (
          <div className={styles.error} role="alert">
            {errorCarga}
            <Button variant="secondary" onClick={() => void cargarHistorial(sedeFiltro)}>Reintentar</Button>
          </div>
        )}
        {historialVisible ? (
          historialVisible.items.length > 0 ? (
            <table className={styles.table} role="table" aria-label="Historial de gastos de operación">
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">ID</th>
                  <th scope="col" role="columnheader">Fecha</th>
                  <th scope="col" role="columnheader">Observación</th>
                  <th scope="col" role="columnheader">Sede</th>
                  <th scope="col" role="columnheader" className={styles.amount}>Valor</th>
                  {esAdminCentral && <th scope="col" role="columnheader">Acciones</th>}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {historialVisible.items.map((gasto) => {
                  const fecha = new Date(gasto.createdAt);
                  return (
                    <tr key={gasto.id} role="row">
                      <th scope="row" role="rowheader">
                        <span className={styles.mobileLabel} aria-hidden="true">ID</span>{gasto.id}
                      </th>
                      <td role="cell">
                        <span className={styles.mobileLabel} aria-hidden="true">Fecha</span>
                        <time dateTime={gasto.createdAt} title={fechaCompleta.format(fecha)}>{fechaCorta.format(fecha).replaceAll(" de ", " ")}</time>
                      </td>
                      <td role="cell" className={styles.observation}>
                        <span className={styles.mobileLabel} aria-hidden="true">Observación</span>
                        {gasto.observacion || "—"}
                      </td>
                      <td role="cell">
                        <span className={styles.mobileLabel} aria-hidden="true">Sede</span>{gasto.sede?.nombre || "—"}
                      </td>
                      <td role="cell" className={styles.amount}>
                        <span className={styles.mobileLabel} aria-hidden="true">Valor</span>{formatoPesos(gasto.valor)}
                      </td>
                      {esAdminCentral && (
                        <td role="cell" className={styles.actionsCell}>
                          <div className={styles.rowActions}>
                            <Button variant="ghost" aria-label={"Editar gasto " + gasto.id} onClick={() => abrirPanel({ tipo: "edicion", gasto })}>
                              <Pencil size={15} aria-hidden="true" /> Editar
                            </Button>
                            <Button variant="ghost" className={styles.danger} aria-label={"Eliminar gasto " + gasto.id} onClick={() => setPorEliminar(gasto)}>
                              <Trash2 size={15} aria-hidden="true" /> Eliminar
                            </Button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <EmptyState title="No hay gastos registrados" description={sedeFiltro ? "Selecciona otra sede para consultar sus gastos." : undefined} />
          )
        ) : !errorCarga && <LoadingState label="Cargando historial de gastos…" />}
      </main>

      <FinserSidePanel
        open={panel !== null}
        busy={panelOcupado}
        title={panel?.tipo === "edicion" ? "Editar gasto de operación" : "Registrar gasto de operación"}
        onClose={() => setPanel(null)}
      >
        <div className={styles.panelBody}>
          {panel?.tipo === "registro" && (
            <GastoCarteraForm
              mode="panel"
              initialSedeId={sedeFiltro}
              onCancel={() => setPanel(null)}
              onRegistered={() => completarAccion("Gasto registrado.")}
              onPendingChange={setPanelOcupado}
            />
          )}
          {panel?.tipo === "edicion" && (
            <EditarGasto
              key={panel.gasto.id}
              gasto={panel.gasto}
              sedes={sedes}
              onCancel={() => setPanel(null)}
              onSaved={() => completarAccion("Gasto actualizado.")}
              onPendingChange={setPanelOcupado}
            />
          )}
        </div>
      </FinserSidePanel>

      <ConfirmDialog
        open={porEliminar !== null}
        title="Eliminar gasto de operación"
        description={porEliminar ? "¿Deseas eliminar el gasto " + porEliminar.id + " por " + formatoPesos(porEliminar.valor) + "?" : ""}
        confirmLabel="Eliminar gasto"
        danger
        busy={eliminando}
        onCancel={() => setPorEliminar(null)}
        onConfirm={() => void eliminarGasto()}
      />
    </div>
  );
}

function EditarGasto({ gasto, sedes, onCancel, onSaved, onPendingChange }: {
  gasto: Gasto;
  sedes: Sede[];
  onCancel: () => void;
  onSaved: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const [error, setError] = useState("");
  const [pendiente, setPendiente] = useState(false);
  const bloqueo = useRef(false);
  const sedeDisponible = sedes.some((sede) => sede.id === gasto.sedeId);

  async function guardar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (bloqueo.current) return;
    const datos = new FormData(event.currentTarget);
    bloqueo.current = true;
    setPendiente(true);
    onPendingChange(true);
    setError("");
    try {
      const res = await fetch(gastosUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: gasto.id,
          sedeId: Number(datos.get("sedeId")),
          valor: Number(datos.get("valor")),
          observacion: datos.get("observacion"),
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "No se pudo actualizar el gasto.");
      }
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "No se pudo actualizar el gasto.");
    } finally {
      bloqueo.current = false;
      setPendiente(false);
      onPendingChange(false);
    }
  }

  return (
    <form onSubmit={guardar} className={styles.editForm} aria-busy={pendiente}>
      <fieldset disabled={pendiente} className={styles.fields}>
        <label htmlFor="gasto-editar-sede">Sede</label>
        <Select id="gasto-editar-sede" name="sedeId" defaultValue={gasto.sedeId} required>
          {!sedeDisponible && <option value={gasto.sedeId}>{gasto.sede?.nombre || gasto.sedeId}</option>}
          {sedes.map((sede) => <option key={sede.id} value={sede.id}>{sede.nombre}</option>)}
        </Select>
        <label htmlFor="gasto-editar-valor">Valor en COP</label>
        <Input id="gasto-editar-valor" name="valor" type="number" inputMode="decimal" step="any" defaultValue={gasto.valor} required />
        <label htmlFor="gasto-editar-observacion">Observación</label>
        <textarea id="gasto-editar-observacion" className="fp-ui-input" name="observacion" rows={5} defaultValue={gasto.observacion ?? ""} />
      </fieldset>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.formActions}>
        <Button type="submit" disabled={pendiente}>{pendiente ? "Guardando…" : "Guardar cambios"}</Button>
        <Button variant="secondary" disabled={pendiente} onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  );
}
