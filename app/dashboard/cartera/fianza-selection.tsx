"use client";

import Link from "next/link";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/app/_components/finser-ui";
import { isFianzaCreditId, MAX_FIANZA_CREDITS } from "@/lib/fianzas-simulation";

type Selection = {
  selected: ReadonlySet<number>;
  full: boolean;
  toggle: (id: number) => void;
};

const SelectionContext = createContext<Selection | null>(null);

export function FianzaCheckbox({ creditId }: { creditId: number }) {
  const selection = useContext(SelectionContext);
  if (!selection || !isFianzaCreditId(creditId)) return null;
  const checked = selection.selected.has(creditId);
  return (
    <label className="float-left -mt-2.5 -ml-3 flex size-10 cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        aria-label={`Seleccionar crédito ${creditId} para simular fianza`}
        className="size-4 accent-[var(--fp-graphite)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fp-lime-strong)]"
        checked={checked}
        disabled={selection.full && !checked}
        onChange={() => selection.toggle(creditId)}
      />
    </label>
  );
}

export default function FianzaSelection({ creditIds, children }: { creditIds: number[]; children: ReactNode }) {
  const visible = useMemo(() => new Set(creditIds.filter(isFianzaCreditId)), [creditIds]);
  const [selection, setSelection] = useState(new Set<number>());
  const selected = new Set([...selection].filter(id => visible.has(id)));
  const limit = Math.min(visible.size, MAX_FIANZA_CREDITS);
  const full = selected.size >= limit;

  function toggle(id: number) {
    if (!visible.has(id)) return;
    setSelection(previous => {
      const next = new Set([...previous].filter(value => visible.has(value)));
      if (next.has(id)) next.delete(id);
      else if (next.size < limit) next.add(id);
      return next;
    });
  }

  function selectBatch() {
    const next = new Set(selected);
    for (const id of visible) {
      if (next.size >= limit) break;
      next.add(id);
    }
    setSelection(next);
  }

  if (!visible.size) return children;
  const action = "EJECUTAR FIANZA · Simulación";
  return (
    <SelectionContext.Provider value={{ selected, full, toggle }}>
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--fp-border)] px-4 py-3">
        <div className="mr-auto text-sm">
          <strong aria-live="polite">{selected.size} de {limit} seleccionados</strong>
          <p className="text-xs text-[var(--fp-muted)]">La simulación no modifica saldos ni créditos.</p>
        </div>
        <Button variant="secondary" onClick={selectBatch} disabled={full}>
          {visible.size > limit ? `Completar lote de ${limit} en orden de lista` : "Seleccionar todos"}
        </Button>
        <Button variant="ghost" onClick={() => setSelection(new Set())} disabled={!selected.size}>Limpiar</Button>
        {selected.size ? (
          <Link className="fp-ui-button is-primary" prefetch={false} href={`/dashboard/fianzas?creditos=${[...selected].join(",")}`}>
            {action}
          </Link>
        ) : <Button disabled>{action}</Button>}
      </div>
      {children}
    </SelectionContext.Provider>
  );
}
