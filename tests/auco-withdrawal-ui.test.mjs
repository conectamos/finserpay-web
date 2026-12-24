import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as policy from "../lib/solicitudes.ts";

const file = new URL("../app/dashboard/aprobaciones/auco-withdrawal.tsx", import.meta.url);
const program = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const lookup = "/api/solicitudes?id=D-7&desistimientoAuco=1";
const paused = { ok: true, id: "D-7", status: "PAUSED" };
const closed = { ok: true, id: "D-7", estado: "CANCELADA" };

function mount() {
  const slots = [], calls = [], busy = [], withdrawn = [];
  let cursor, cleanup, tree;
  const jsx = (type, props) => ({ type, props });
  const dependencies = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    react: {
      useRef: value => slots[cursor++] ??= { current: value },
      useEffect: callback => { cleanup ??= callback(); },
      useState(value) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = value;
        return [slots[index], next => { slots[index] = next; }];
      },
    },
    "@/lib/solicitudes": policy,
    "@/app/_components/finser-ui": { Button: "Button" },
    "@/app/_components/finser-confirm-dialog": { default: "Dialog" },
  };
  const exports = {};
  runInNewContext(program, {
    exports, AbortController, AbortSignal, require: name => dependencies[name],
    fetch: (url, options) => new Promise((resolve, reject) => calls.push({ url, options, reject,
      reply: (body, status = 200) => resolve({ ok: status === 200, status, json: async () => body }),
    })),
  });
  const props = { draftId: 7, disabled: false, onBusyChange: value => busy.push(value),
    onHoldChange: value => { props.hold = value; }, onWithdrawn: () => withdrawn.push(7) };
  function render() {
    cursor = 0;
    tree = exports.default(props);
  }
  function get(type, node = tree) {
    if (Array.isArray(node)) return node.map(child => get(type, child)).find(Boolean);
    if (!node?.props) return;
    return node.type === type ? node.props : get(type, node.props.children);
  }
  render();
  return {
    calls, busy, withdrawn, props, render, get, snapshot: () => JSON.stringify(tree), unmount: () => cleanup(),
    setReason(value) { get("textarea").onChange({ target: { value } }); render(); },
    check() { get("Button").onClick(); render(); },
    async reply(body, status) { calls.at(-1).reply(body, status); await setImmediate(); render(); },
  };
}

test("desistir exige consulta explícita, motivo y confirmación única sobre el mismo borrador", async () => {
  const ui = mount();
  assert.equal(ui.calls.length, 0);
  ui.check();
  assert.equal(ui.calls[0].url, lookup);
  assert.equal(ui.calls[0].options.body, undefined);
  await ui.reply(paused);
  assert.equal(ui.get("Dialog").danger, true);
  assert.match(ui.get("Dialog").description, /cliente solicitó detener.*D-7/);
  for (const invalid of [" ", "x".repeat(501)]) {
    ui.setReason(invalid);
    assert.equal(ui.get("Dialog").confirmDisabled, true);
    ui.get("Dialog").onConfirm();
    assert.equal(ui.calls.length, 1);
  }
  ui.setReason("  El cliente desistió  ");
  const dialog = ui.get("Dialog");
  assert.equal(dialog.confirmDisabled, false);
  dialog.onConfirm();
  dialog.onConfirm();
  dialog.onCancel();
  ui.render();
  assert.equal(ui.get("Dialog").busy, true);
  assert.equal(ui.calls.length, 2);
  const { url, options } = ui.calls[1];
  assert.equal(url, "/api/solicitudes");
  assert.equal(options.method, "PATCH");
  assert.deepEqual(JSON.parse(options.body), { id: "D-7", action: "DESISTIR_EXCEPCIONAL", reason: "El cliente desistió" });
  await ui.reply(closed);
  assert.deepEqual(ui.busy, [true, false, true, false]);
  assert.deepEqual(ui.withdrawn, [7]);
  assert.equal(ui.get("Button"), undefined);
});

test("sesión inválida, borrador ajeno o estado desconocido no ofrecen confirmación", async () => {
  for (const [body, status] of [[paused, 403], [{ ...paused, id: "D-8" }, 200], [{ ...paused, status: "READY" }, 200]]) {
    const ui = mount();
    ui.check();
    await ui.reply(body, status);
    assert.equal(ui.get("Dialog"), undefined);
    assert.deepEqual(ui.withdrawn, []);
  }
  const ui = mount();
  ui.check();
  await ui.reply({ ...paused, status: "OPEN" });
  ui.setReason("Razón anotada");
  ui.props.disabled = true;
  ui.render();
  ui.get("Dialog").onConfirm();
  ui.get("Dialog").onCancel();
  ui.render();
  assert.equal(ui.get("Dialog"), undefined);
  assert.equal(ui.calls.length, 1);
});

test("tras un cierre incierto solo se consulta el registro, sin repetir la escritura", async () => {
  for (const status of ["WITHDRAWN", "OPEN","PAUSED"]) {
    const ui = mount();
    ui.check();
    await ui.reply(paused);
    ui.setReason("Solicitud del titular");
    ui.get("Dialog").onConfirm();
    ui.calls.at(-1).reject(new Error("network"));
    await setImmediate();
    ui.render();
    assert.match(ui.snapshot(), /Consultar registro/);
    assert.equal(ui.props.hold,7);
    assert.equal(ui.get("Dialog"), undefined);
    ui.check();
    await ui.reply({ ...paused, status, id: "D-8" });
    assert.equal(ui.props.hold,7);
    assert.deepEqual(ui.withdrawn, []);
    ui.check();
    await ui.reply({ ...paused, status });
    assert.equal(ui.props.hold,status==="PAUSED"?7:null);
    assert.deepEqual(ui.calls.map(call => call.url), [lookup, "/api/solicitudes", lookup, lookup]);
    assert.equal(ui.calls.filter(call => call.options.method === "PATCH").length, 1);
    assert.equal(ui.get("Dialog"), undefined);
    assert.deepEqual(ui.withdrawn, status === "WITHDRAWN" ? [7] : []);
  }
});

test("al abandonar el expediente se ignora el cierre tardío y se libera la vista", async () => {
  const ui = mount();
  ui.check();
  await ui.reply(paused);
  ui.setReason("Solicitud del titular");
  ui.get("Dialog").onConfirm();
  ui.unmount();
  assert.equal(ui.calls[1].options.signal.aborted, true);
  await ui.reply(closed);
  assert.deepEqual(ui.busy, [true, false, true, false]);
  assert.deepEqual(ui.withdrawn, []);
});
