import assert from "node:assert/strict";
import test from "node:test";
import { createContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";
import { load, nodes, text, ui } from "./cartera-ui-harness.mjs";

const simulation = load("../lib/fianzas-simulation.ts");
const Link = ({ href, children, prefetch, "aria-current": current }) => {
  if (href === "/dashboard/fianzas") assert.equal(prefetch, false);
  return jsx("a", { href, children, "aria-current": current });
};
const Empty = () => null;
const dependencies = {
  "next/link": { default: Link },
  "lucide-react": new Proxy({}, { get: () => Empty }),
  "@/lib/roles": load("../lib/roles.ts"),
  "@/app/_components/finser-ui": ui,
  "@/app/_components/finser-brand": { default: Empty },
  "./attention-notifications": { AttentionNotificationBell: Empty },
  "./central-dashboard-menu": { default: ({ children }) => children },
  "./logout-button": { default: Empty },
  "./central-dashboard-filters": { default: Empty },
  "./ally-dashboard-fpd-panel": { default: Empty },
  "./admin-central-dashboard.module.css": { default: {} },
  "./finser-navigation.module.css": { default: {} },
};

test("el panel, la navegación y las dos barras laterales reservan Fianzas al ADMIN central", () => {
  for (const file of ["admin-central-dashboard", "finser-navigation", "admin-sidebar"]) {
    const Menu = load(`../app/dashboard/_components/${file}.tsx`, dependencies).default;
    for (const rolUsuario of ["ADMIN", "VENDEDOR", "SUPERVISOR", "ANALISTA_APROBACION"]) {
      for (const adminCentral of [true, false]) {
        const html = renderToStaticMarkup(jsx(Menu, {
          admin: true, adminCentral, rolUsuario, nombreUsuario: "Prueba", activeHref: "/dashboard/fianzas",
          data: { daily: [], productHealth: { IPHONE: {}, ANDROID: {} }, creditPerformance: [] },
        }));
        const allowed = adminCentral && rolUsuario === "ADMIN";
        assert.equal(html.includes('href="/dashboard/fianzas"'), allowed, `${file}, ${rolUsuario}, central=${adminCentral}`);
        assert.equal(html.includes("Ejecución de fianzas"), allowed);
        if (allowed && file === "admin-sidebar") {
          assert.equal((html.match(/href="\/dashboard\/fianzas" aria-current="page"/g) || []).length, 2);
          assert.equal((html.match(/<details open="" class="group\/cartera"/g) || []).length, 2);
        }
      }
    }
  }
});

test("el proxy redirige sesiones sin acceso y descarta los créditos del enlace", () => {
  const { proxy } = load("../proxy.ts", {
    "next/server": { NextResponse: { next: () => "next", redirect: url => url.pathname + url.search } },
  });
  const visit = (...cookies) => proxy({
    method: "GET", cookies: { get: name => cookies.includes(name) && { value: "test" } },
    nextUrl: { pathname: "/dashboard/fianzas", search: "?creditos=1,2", clone() { return { ...this }; } },
  });
  assert.equal(visit(), "/aliados");
  assert.equal(visit("session", "seller_session"), "/dashboard");
  assert.equal(visit("approval_analyst_session"), "/dashboard/aprobaciones/centro");
  assert.equal(visit("session"), "next");
});

function selectionHarness(creditIds) {
  let state, tree;
  const react = {
    createContext, useMemo: calculate => calculate(), useContext: () => tree.props.value,
    useState(initial) {
      state ??= initial;
      return [state, value => { state = typeof value === "function" ? value(state) : value; }];
    },
  };
  const { default: Selection, FianzaCheckbox } = load("../app/dashboard/cartera/fianza-selection.tsx", {
    ...dependencies, react, "@/lib/fianzas-simulation": simulation,
  });
  function render(ids = creditIds) {
    creditIds = ids;
    tree = Selection({ creditIds });
  }
  render();
  const checkbox = creditId => nodes(FianzaCheckbox({ creditId }), node => node.type === "input")[0]?.props;
  const button = name => nodes(tree, node => node.type === ui.Button && text(node).startsWith(name))[0]?.props;
  return {
    button, checkbox, render,
    link: () => nodes(tree, node => node.type === Link)[0]?.props,
    toggle(id) { checkbox(id).onChange(); render(); },
    click(name) { button(name).onClick(); render(); },
  };
}

test("la selección individual y masiva envía únicamente IDs únicos visibles y nunca precarga la simulación", () => {
  const list = selectionHarness([9, 2, 9, 0, -1, 1.5, "3", 2147483648]);
  assert.ok(list.button("EJECUTAR FIANZA · Simulación").disabled);
  assert.equal(list.link(), undefined);
  list.toggle(9);
  assert.equal(list.checkbox(9).checked, true);
  assert.equal(list.link().href, "/dashboard/fianzas?creditos=9");
  assert.equal(list.link().prefetch, false);
  assert.equal(list.link().children, "EJECUTAR FIANZA · Simulación");
  list.click("Seleccionar todos");
  assert.equal(list.link().href, "/dashboard/fianzas?creditos=9,2");
  list.render([2, 5]);
  assert.equal(list.link().href, "/dashboard/fianzas?creditos=2");
  list.click("Limpiar");
  assert.equal(list.link(), undefined);
});

test("el límite de 250 conserva la selección manual, respeta el orden de mora y permite reemplazos", () => {
  const list = selectionHarness(Array.from({ length: 252 }, (_, index) => index + 1));
  list.toggle(252);
  list.click("Completar lote");
  assert.equal(list.checkbox(250).disabled, true);
  assert.equal(list.checkbox(252).disabled, false);
  list.toggle(250);
  const selection = () => simulation.parseFianzaSelection(list.link().href.split("=")[1]);
  assert.equal(selection().error, null);
  assert.deepEqual([...selection().ids], [252, ...Array.from({ length: 249 }, (_, index) => index + 1)]);
  list.toggle(1);
  assert.equal(list.checkbox(250).disabled, false);
  list.toggle(250);
  assert.equal(selection().ids.length, 250);
  assert.equal(selection().ids.at(-1), 250);
});
