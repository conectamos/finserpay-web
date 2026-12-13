"use client";

import Link from "next/link";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { isAdminRole } from "@/lib/roles";
import { Button, Input, Select } from "./finser-ui";

type Sede = {
  id: number;
  nombre: string;
};

type SessionUser = {
  sedeId: number;
  sedeNombre: string;
  rolNombre: string;
};

function formatoPesos(valor: string) {
  return valor ? "$ " + Number(valor).toLocaleString("es-CO") : "";
}

type GastoCarteraFormProps = {
  backHref?: string;
  badgeLabel?: string;
  detailHref?: string | null;
  description?: string;
  mode?: "page" | "panel";
  initialSedeId?: string | number;
  onCancel?: () => void;
  onRegistered?: () => void;
  onPendingChange?: (pending: boolean) => void;
};

export default function GastoCarteraForm({
  backHref = "/dashboard",
  badgeLabel = "Financiero",
  detailHref = "/dashboard/financiero/cartera/detalle",
  description = "Registra gastos de operación que afectan las ganancias de cartera.",
  mode = "page",
  initialSedeId,
  onCancel,
  onRegistered,
  onPendingChange,
}: GastoCarteraFormProps) {
  const formId = useId();
  const enviando = useRef(false);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sedes, setSedes] = useState<Sede[]>([]);
  const [sedeId, setSedeId] = useState("");
  const [valor, setValor] = useState("");
  const [observacion, setObservacion] = useState("");
  const [cargando, setCargando] = useState(true);
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState("");
  const [mensaje, setMensaje] = useState("");
  const panel = mode === "panel";

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: "no-store", signal: controller.signal } as const;
    const init = async () => {
      try {
        const sessionResponse = await fetch("/api/session", options);
        if (!sessionResponse.ok) throw new Error();
        const session: SessionUser = await sessionResponse.json();
        let sedesDisponibles: Sede[] = [];

        if (isAdminRole(session.rolNombre)) {
          const sedesResponse = await fetch("/api/sedes", options);
          if (sedesResponse.ok) {
            const dataSedes = await sedesResponse.json();
            sedesDisponibles = Array.isArray(dataSedes) ? dataSedes : [];
          } else {
            sedesDisponibles = [{ id: session.sedeId, nombre: session.sedeNombre }];
            if (!controller.signal.aborted) setError("No se pudieron cargar todas las sedes.");
          }
        }

        if (controller.signal.aborted) return;
        const sedeInicial = sedesDisponibles.find((sede) => String(sede.id) === String(initialSedeId));
        setSedes(sedesDisponibles);
        setSedeId(String(sedeInicial?.id || session.sedeId || ""));
        setUser(session);
      } catch {
        if (!controller.signal.aborted) {
          setError("No se pudo cargar la información del formulario.");
        }
      } finally {
        if (!controller.signal.aborted) setCargando(false);
      }
    };

    void init();
    return () => controller.abort();
  }, [initialSedeId]);

  const guardar = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!user || cargando || enviando.current) return;

    enviando.current = true;
    setGuardando(true);
    setError("");
    setMensaje("");
    onPendingChange?.(true);

    try {
      const response = await fetch("/api/financiero/cartera", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          valor: Number(valor || 0),
          observacion,
          sedeId: Number(sedeId || 0),
        }),
      });

      if (!response.ok) {
        const data = await response.json();
        setError(data.error || "Error registrando el gasto de operación.");
        return;
      }
    } catch {
      setError("Error registrando el gasto de operación.");
      return;
    } finally {
      enviando.current = false;
      setGuardando(false);
      onPendingChange?.(false);
    }

    setMensaje("Gasto de operación registrado correctamente.");
    setValor("");
    setObservacion("");
    onRegistered?.();
  };

  const formulario = (
    <form onSubmit={guardar} className={panel ? "flex min-h-0 flex-1 flex-col" : undefined}>
      <fieldset
        disabled={cargando || guardando}
        className={panel ? "grid min-w-0 gap-5" : "grid min-w-0 gap-5 md:grid-cols-2"}
      >
        <div className="min-w-0">
          <label htmlFor={formId + "-sede"} className="mb-2 block text-sm font-semibold">
            Sede
          </label>
          {isAdminRole(user?.rolNombre) ? (
            <Select id={formId + "-sede"} value={sedeId} onChange={(event) => setSedeId(event.target.value)}>
              <option value="">Seleccionar sede</option>
              {sedes.map((sede) => (
                <option key={sede.id} value={sede.id}>
                  {sede.nombre}
                </option>
              ))}
            </Select>
          ) : (
            <Input id={formId + "-sede"} value={user?.sedeNombre || ""} readOnly />
          )}
        </div>

        <div className="min-w-0">
          <label htmlFor={formId + "-valor"} className="mb-2 block text-sm font-semibold">
            Valor en COP
          </label>
          <div className="flex">
            {panel ? (
              <span
                aria-hidden="true"
                className="flex items-center rounded-l-[var(--fp-radius-md)] border border-r-0 border-[var(--fp-border)] bg-[var(--fp-bg)] px-3 text-sm font-medium"
              >
                COP
              </span>
            ) : null}
            <Input
              id={formId + "-valor"}
              value={formatoPesos(valor)}
              onChange={(event) => setValor(event.target.value.replace(/\D/g, ""))}
              inputMode="numeric"
              placeholder="$ 0"
              className={panel ? "min-w-0 rounded-l-none!" : undefined}
            />
          </div>
        </div>

        <div className={panel ? "min-w-0" : "min-w-0 md:col-span-2"}>
          <label htmlFor={formId + "-observacion"} className="mb-2 block text-sm font-semibold">
            Observación
          </label>
          {panel ? (
            <textarea
              id={formId + "-observacion"}
              value={observacion}
              onChange={(event) => setObservacion(event.target.value)}
              rows={5}
              placeholder="Ingresa una observación del gasto"
              className="fp-ui-input min-h-24 resize-y"
            />
          ) : (
            <Input
              id={formId + "-observacion"}
              value={observacion}
              onChange={(event) => setObservacion(event.target.value)}
            />
          )}
        </div>
      </fieldset>

      {error && (
        <p role="alert" className="mt-4 rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] bg-[var(--fp-danger-soft)] px-3 py-2 text-sm text-[var(--fp-danger)]">
          {error}
        </p>
      )}
      {mensaje && !onRegistered && (
        <p role="status" className="mt-4 rounded-[var(--fp-radius-md)] bg-[var(--fp-lime-soft)] px-3 py-2 text-sm">
          {mensaje}
        </p>
      )}

      <div className={panel ? "mt-auto grid grid-cols-2 gap-3 pt-6" : "mt-6 flex gap-3"}>
        <Button
          type="submit"
          disabled={cargando || guardando || !user}
          className="flex-1"
        >
          {guardando ? "Registrando…" : panel ? "Registrar gasto" : "Registrar gasto de operación"}
        </Button>
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel} disabled={guardando}>
            Cancelar
          </Button>
        ) : null}
      </div>
    </form>
  );

  if (panel) return formulario;

  return (
    <div className="min-h-screen bg-[var(--fp-bg)] px-4 py-10">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="fp-ui-eyebrow">{badgeLabel}</span>
            <h1 className="mt-3 text-4xl font-black text-[var(--fp-graphite)]">
              Registrar gasto de operación
            </h1>
            <p className="mt-2 text-[var(--fp-muted)]">{description}</p>
          </div>
          <div className="flex gap-3">
            {detailHref ? (
              <Link href={detailHref} className="fp-ui-button is-primary">
                Detalle de gastos
              </Link>
            ) : null}
            <Link href={backHref} className="fp-ui-button is-secondary">
              Volver
            </Link>
          </div>
        </div>
        <div className="fp-ui-card p-6">{formulario}</div>
      </div>
    </div>
  );
}
