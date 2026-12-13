'use client';

import { createContext, useContext, useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Tabs } from "@/app/_components/finser-ui";
import styles from "./cartera.module.css";

const labels = {
  summary: "Resumen",
  financial: "Detalle financiero",
  collections: "Gestión de cobranza",
};

type Tab = keyof typeof labels;
const tabOrder: Tab[] = ["summary", "financial", "collections"];
const CalculationContext = createContext<() => void>(() => {});

export default function PortfolioTabs({ summary, financial, collections, initialTab = "summary" }: {
  summary: ReactNode;
  financial?: ReactNode;
  collections?: ReactNode;
  initialTab?: Tab;
}) {
  const panels = { summary, financial, collections };
  const availableTabs = tabOrder.filter((tab) => panels[tab] != null);
  const [active, setActive] = useState<Tab>(availableTabs.includes(initialTab) ? initialTab : "summary");
  const [focusCalculation, setFocusCalculation] = useState(false);

  useEffect(() => {
    if (active === "financial" && focusCalculation) {
      document.getElementById("portfolio-profit-calculation")?.focus();
    }
  }, [active, focusCalculation]);

  function activate(tab: Tab) {
    setFocusCalculation(false);
    setActive(tab);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = availableTabs.length - 1;
    let next: number;

    switch (event.key) {
      case "ArrowLeft":
        next = index === 0 ? last : index - 1;
        break;
      case "ArrowRight":
        next = index === last ? 0 : index + 1;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = last;
        break;
      default:
        return;
    }

    event.preventDefault();
    const tab = availableTabs[next];
    activate(tab);
    document.getElementById("cartera-tab-" + tab)?.focus();
  }

  if (availableTabs.length === 1) {
    return <div className={styles.view}>{summary}</div>;
  }

  return (
    <CalculationContext.Provider value={() => {
      setActive("financial");
      setFocusCalculation(true);
    }}>
      {active === "financial" && <input type="hidden" name="vista" value="financiera" form="cartera-filtros" />}
      <Tabs className={styles.tabs} aria-label="Vistas de cartera">
        {availableTabs.map((tab, index) => (
          <button
            key={tab}
            type="button"
            id={"cartera-tab-" + tab}
            role="tab"
            aria-selected={active === tab}
            aria-controls={"cartera-panel-" + tab}
            tabIndex={active === tab ? 0 : -1}
            onClick={() => activate(tab)}
            onKeyDown={(event) => navigate(event, index)}
          >
            {labels[tab]}
          </button>
        ))}
      </Tabs>
      {availableTabs.map((tab) => (
        <div
          key={tab}
          className={styles.view}
          id={"cartera-panel-" + tab}
          role="tabpanel"
          aria-labelledby={"cartera-tab-" + tab}
          tabIndex={0}
          hidden={active !== tab}
        >
          {panels[tab]}
        </div>
      ))}
    </CalculationContext.Provider>
  );
}

export function PortfolioCalculationLink() {
  const openCalculation = useContext(CalculationContext);

  return (
    <button type="button" className={styles.financeLink} onClick={openCalculation}>
      Ver cálculo
    </button>
  );
}
