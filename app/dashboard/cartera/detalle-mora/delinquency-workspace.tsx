"use client";

import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, FileSpreadsheet, Filter, History, Search } from "lucide-react";
import { Button, Card, EmptyState, Input, PageHeader, Select, Tabs } from "@/app/_components/finser-ui";
import type { DashboardDelinquencyView, DashboardDelinquencyGroupView } from "@/lib/dashboard-delinquency-view";
import styles from "./mora.module.css";

const percent = (n: number) => n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (n: number) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
const count = (n: number) => n.toLocaleString("es-CO");
const pageSize = 6;
const modes = { sedes: "Por sede", vendedores: "Por vendedor" };
type Mode = keyof typeof modes;
type Group = {
  id: string;
  nombre: string;
  context: string | null;
  cantidad: number;
  participacion: number;
  aporte: number;
  saldoPendiente?: number;
};
type SortKey = "nombre" | "cantidad" | "saldoPendiente" | "participacion" | "aporte";

function mapGroup(group: DashboardDelinquencyGroupView): Group {
  return {
    id: group.key,
    nombre: group.name,
    context: group.context,
    cantidad: group.overdueCredits,
    participacion: group.overdueSharePercent,
    aporte: group.overduePortfolioPercent,
    saldoPendiente: group.overdueBalance,
  };
}

function Concentration({ items, keys, label }: { items: Group[]; keys: string[]; label: string }) {
  const leader = items.find(item => item.cantidad > 0 && keys.includes(item.id));

  return (
    <div>
      <h2>{label}</h2>
      <strong>{leader ? leader.nombre + " (" + percent(leader.participacion) + "%)" : "Sin créditos en mora"}</strong>
    </div>
  );
}

export default function DelinquencyWorkspace({
  detail,
  canViewBalances: central,
  scopeLabel: ally,
  updatedAt,
  exportHref,
  filters,
  creditLinks = {},
  initialMode = "sedes",
  children,
}: {
  detail: DashboardDelinquencyView;
  canViewBalances: boolean;
  scopeLabel: string;
  updatedAt: string;
  exportHref: string;
  filters?: ReactNode;
  creditLinks?: Readonly<Record<string, string>>;
  initialMode?: Mode;
  children?: ReactNode;
}) {
  const date = new Date(updatedAt);
  const updated = Number.isNaN(date.getTime()) ? "al consultar" : new Intl.DateTimeFormat("es-CO", {
    timeZone: "America/Bogota",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);

  const [mode, setMode] = useState<Mode>(initialMode);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [group, setGroup] = useState("");
  const [state, setState] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "participacion", desc: true });

  const data = { sedes: detail.sites.map(mapGroup), vendedores: detail.sellers.map(mapGroup) };
  const singular = mode === "sedes" ? "Sede" : "Vendedor";
  const searchLabel = "Buscar " + singular.toLowerCase();
  const term = search.trim().toLocaleLowerCase("es");
  const rows = data[mode].filter(row =>
    row.nombre.toLocaleLowerCase("es").includes(term)
    && (!group || row.id === group)
    && (!state || (state === "mora" ? row.cantidad > 0 : row.cantidad === 0))
  ).sort((a, b) => {
    const x = a[sort.key] ?? 0;
    const y = b[sort.key] ?? 0;
    const comparison = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "es");
    return (sort.desc ? -comparison : comparison) || a.id.localeCompare(b.id);
  });
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pages);
  const start = (current - 1) * pageSize;
  const visible = rows.slice(start, start + pageSize);
  const columns: [SortKey, string][] = [
    ["nombre", singular],
    ["cantidad", "Créditos en mora"],
    ...(central ? [["saldoPendiente", "Saldo pendiente en mora"] as [SortKey, string]] : []),
    ["participacion", "Participación en la mora"],
    ["aporte", "Aporte a cartera"],
  ];

  function selectMode(next: Mode) {
    setMode(next);
    setGroup("");
    setSearch("");
    setPage(1);
  }

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    let next: Mode;
    switch (event.key) {
      case "Home": next = "sedes"; break;
      case "End": next = "vendedores"; break;
      case "ArrowLeft":
      case "ArrowRight": next = mode === "sedes" ? "vendedores" : "sedes"; break;
      default: return;
    }

    event.preventDefault();
    if (next !== mode) selectMode(next);
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>("#mora-tab-" + next)?.focus();
  }

  function orderBy(key: SortKey, desc = sort.key === key && !sort.desc) {
    setSort({ key, desc });
    setPage(1);
  }

  function clearFilters() {
    setGroup("");
    setState("");
    setSearch("");
    setPage(1);
  }

  const updatedLabel = (
    <p className={styles.updated}><History size={15} aria-hidden="true" />Actualizado {updated}</p>
  );

  return (
    <div className={styles.workspace}>
      <div className={styles.intro}>
        <a href="/dashboard/cartera" className={styles.back}>
          <ArrowLeft size={17} aria-hidden="true" />Volver a cartera
        </a>
        <PageHeader
          className={styles.heading}
          title="Detalle de mora"
          description={central ? undefined : ally}
          actions={
            <a href={exportHref} className={"fp-ui-button is-secondary " + styles.export}>
              <FileSpreadsheet size={18} aria-hidden="true" />Exportar Excel
            </a>
          }
        />
        {central && filters ? (
          <div className={styles.allyFilter} role="region" aria-label="Filtrar por aliado">
            {filters}
            {updatedLabel}
          </div>
        ) : updatedLabel}
      </div>

      <dl className={styles.summary} aria-label="Resumen de mora de cartera">
        <div>
          <dt>Mora de cartera</dt>
          <dd className={styles.danger}>{percent(detail.overduePortfolioPercent)}%</dd>
        </div>
        <div>
          <dt>Créditos en mora</dt>
          <dd>{count(detail.overdueCredits)}</dd>
        </div>
        {central ? (
          <div>
            <dt>Saldo pendiente de créditos en mora</dt>
            <dd>{money(detail.overdueBalance ?? 0)}</dd>
          </div>
        ) : null}
      </dl>

      <div className={styles.list}>
        <div className={styles.toolbar}>
          <Tabs aria-label="Agrupar mora" className={styles.tabs}>
            {(Object.keys(modes) as Mode[]).map(tab => (
              <button
                key={tab}
                id={"mora-tab-" + tab}
                type="button"
                role="tab"
                aria-selected={mode === tab}
                aria-controls="mora-group-list"
                tabIndex={mode === tab ? 0 : -1}
                onClick={() => selectMode(tab)}
                onKeyDown={handleTabKey}
              >
                {modes[tab]}
              </button>
            ))}
          </Tabs>
          <div className={styles.controls}>
            <label className={styles.search}>
              <Search size={18} aria-hidden="true" />
              <Input
                aria-label={searchLabel}
                placeholder={searchLabel + "…"}
                value={search}
                onChange={event => { setSearch(event.target.value); setPage(1); }}
              />
            </label>
            <Button variant="secondary" aria-expanded={expanded} aria-controls="mora-filters" onClick={() => setExpanded(!expanded)}>
              <Filter size={16} aria-hidden="true" />Filtros
            </Button>
          </div>
        </div>
        <Card id="mora-group-list" role="tabpanel" aria-labelledby={"mora-tab-" + mode} className={styles.tableCard}>
          <section id="mora-filters" hidden={!expanded} className={styles.filters} aria-label="Filtros de detalle">
            <label>{singular}
              <Select value={group} onChange={event => { setGroup(event.target.value); setPage(1); }}>
                <option value="">Todos</option>
                {data[mode].map(row => <option key={row.id} value={row.id}>{row.nombre}</option>)}
              </Select>
            </label>
            <label>Créditos en mora
              <Select value={state} onChange={event => { setState(event.target.value); setPage(1); }}>
                <option value="">Todos los grupos</option>
                <option value="mora">Con créditos en mora</option>
                <option value="sinMora">Sin créditos en mora</option>
              </Select>
            </label>
            <div className={styles.mobileOrder}>
              <label>Ordenar por
                <Select value={sort.key} onChange={event => orderBy(event.target.value as SortKey, false)}>
                  {columns.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </Select>
              </label>
              <Button
                variant="secondary"
                aria-label={sort.desc ? "Cambiar a orden ascendente" : "Cambiar a orden descendente"}
                onClick={() => orderBy(sort.key)}
              >
                {sort.desc ? <ArrowDown size={16} aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}
                {sort.desc ? "Descendente" : "Ascendente"}
              </Button>
            </div>
            <Button variant="secondary" onClick={clearFilters}>Limpiar filtros</Button>
          </section>

          {rows.length ? (
            <div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Grupos de mora">
              <table className={styles.groupTable} role="table">
                <thead role="rowgroup">
                  <tr role="row">
                    {columns.map(([key, label]) => (
                      <th
                        key={key}
                        scope="col"
                        role="columnheader"
                        className={key === "nombre" ? undefined : styles.numeric}
                        aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}
                      >
                        <span className={styles.mobileLabel}>{label}</span>
                        <button type="button" onClick={() => orderBy(key)}>
                          {label}<span aria-hidden="true">{sort.key === key ? (sort.desc ? " ↓" : " ↑") : " ↕"}</span>
                        </button>
                      </th>
                    ))}
                    <th scope="col" role="columnheader">Detalle</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {visible.map(row => (
                    <tr key={row.id} role="row">
                      <td role="rowheader">
                        <strong>{row.nombre}</strong>{row.context ? <small className={styles.context}>{row.context}</small> : null}
                      </td>
                      <td role="cell" className={styles.numeric}>
                        <span className={styles.mobileLabel} aria-hidden="true">Créditos en mora</span>
                        {count(row.cantidad)}
                      </td>
                      {central ? (
                        <td role="cell" className={styles.numeric}>
                          <span className={styles.mobileLabel} aria-hidden="true">Saldo pendiente en mora</span>
                          {money(row.saldoPendiente ?? 0)}
                        </td>
                      ) : null}
                      <td role="cell" className={styles.participation}>
                        <span className={styles.mobileLabel} aria-hidden="true">Participación en la mora</span>
                        <div className={styles.rate}>
                          <span>{percent(row.participacion)}%</span>
                          <span className={styles.track} aria-hidden="true"><span style={{ width: row.participacion + "%" }} /></span>
                        </div>
                      </td>
                      <td role="cell" className={styles.numeric}>
                        <span className={styles.mobileLabel} aria-hidden="true">Aporte a cartera</span>
                        {percent(row.aporte)} pp
                      </td>
                      <td role="cell" className={styles.groupAction}>
                        <a
                          className={styles.detailLink}
                          aria-label={"Ver créditos en mora de " + row.nombre}
                          href={creditLinks[mode === "sedes" ? row.id : "seller:" + row.id]}
                        >
                          Ver créditos<ArrowRight size={15} aria-hidden="true" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState title="Sin grupos para esta selección" description="Prueba otra búsqueda o limpia los filtros." />}

          <footer className={styles.footer}>
            <p aria-live="polite">Mostrando {rows.length ? (start + 1) + "–" + Math.min(start + pageSize, rows.length) : "0"} de {count(rows.length)} {mode}</p>
            <nav aria-label="Paginación de mora">
              <Button variant="secondary" aria-label="Página anterior" disabled={current === 1} onClick={() => setPage(current - 1)}>
                <ChevronLeft size={16} aria-hidden="true" />
              </Button>
              <span aria-current="page">{current} / {pages}</span>
              <Button variant="secondary" aria-label="Página siguiente" disabled={current === pages} onClick={() => setPage(current + 1)}>
                <ChevronRight size={16} aria-hidden="true" />
              </Button>
            </nav>
          </footer>
        </Card>
      </div>
      {children}

      <section className={styles.concentration} aria-label="Concentración de la mora">
        <Concentration items={data.sedes} keys={detail.leadingSiteKeys} label="Mayor concentración por sede" />
        <Concentration items={data.vendedores} keys={detail.leadingSellerKeys} label="Mayor concentración por vendedor" />
      </section>

      <details className={styles.notes}>
        <summary><ChevronDown size={18} aria-hidden="true" />Cómo se calcula la mora</summary>
        <p>El saldo pendiente en mora es el saldo total de los créditos en mora. La participación mide qué proporción de ese saldo corresponde al grupo. El aporte a cartera divide el saldo pendiente en mora del grupo por el saldo pendiente de toda la cartera y se expresa en puntos porcentuales.</p>
        <p>La búsqueda y los filtros de grupo se aplican a la tabla. El resumen y el Excel abarcan el aliado consultado.</p>
      </details>
    </div>
  );
}
