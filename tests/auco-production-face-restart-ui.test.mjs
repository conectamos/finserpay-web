import * as aucoControl from "../lib/auco/operations-control.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/aprobaciones/approval-operations.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const endpoint = "/api/aprobaciones/centro/auco/42/nuevo-intento";
const folioRedirectEndpoint = "/api/aprobaciones/centro/auco/42/cambiar-destino-folio";
const now = 1797690000000;
const offer = { available: true, suffix: "0054", proof: (now + 300000) + "." + "a".repeat(64) };
const sent = { state: "FACE_PENDING", message: "AUCO aceptó el nuevo intento por WhatsApp." };

function find(tree, type) {
  if (Array.isArray(tree)) return tree.flatMap(child => find(child, type));
  if (!tree?.props) return [];
  return [...(tree.type === type ? [tree.props] : []), ...find(tree.props.children, type)];
}

function mount(props = {}, renderComponent = (exports, input) => exports.AnalystAucoFaceRestart(input), program=compiled) {
  const values = [], effects = [], requests = [], updates = [], busy = [], copies = [];
  let cursor = 0, mapIndex = 0, view, clock = now;
  const jsx = (type, props) => ({ type, props });
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = initial;
      return [values[i], next => { values[i] = typeof next === "function" ? next(values[i]) : next; }];
    },
    useRef(initial) { return values[cursor++] ??= { current: initial }; },
    useEffect(effect, dependencies) {
      const i = mapIndex++;
      const prior = effects[i];
      if (prior?.dependencies.every((x, j) => x === dependencies[j])) return;
      prior?.cleanup?.();
      effects[i] = { dependencies, cleanup: effect() };
    },
  };
  const deps = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {},
    "@/app/_components/finser-ui": { Button: "Button", Input: "Input" },
    "@/app/_components/finser-confirm-dialog": { default: "ConfirmDialog" },
    "@/app/_components/finser-support-link": { default: "SupportLink" },
    "./approval-operations.module.css": { default: {} }, "./auco-credit-reissue": {},
    "./auco-reactivate": {}, "./auco-withdrawal": {}, "./auco-history": {}, "./auco-inbox": {}, "./auco-capture-viewer": {}, "@/lib/auco/operations-control":aucoControl,
    "./credit-welcome-voice-result": {}, "./centro/analyst-center": {},
  };
  const exports = {};
  runInNewContext(program, {
    exports, AbortController, AbortSignal, Date: class extends Date { static now() { return clock; } }, Intl,
    navigator: { clipboard: { async writeText(text) { copies.push(text); } } },
    require(name) {
      assert.ok(Object.hasOwn(deps, name), `Dependencia no registrada ${name}`);
      return deps[name];
    },
    fetch: (url, options) => new Promise((resolve, reject) => requests.push({
      url, options, reject, reply(data, status) { resolve({ status, ok: status < 400, json: async () => data }); },
    })),
  });
  const input = {
    draftId: 42, onBusyChange: value => busy.push(value),
    onUpdated: async (_signal, message) => updates.push(message), ...props,
  };
  function render() {
    cursor = 0;
    mapIndex = 0;
    view = renderComponent(exports, input);
  }
  const button = text => find(view, "Button").find(node => node.children === text);
  const dialog = () => find(view, "ConfirmDialog")[0];
  const radio = value => find(view, "input").find(node => node.type === "radio" && node.value === value);
  const phone = () => find(view, "Input")[0];
  const consent = () => find(view, "input").find(node => node.type === "checkbox");
  async function settle() { await setImmediate(); render(); }
  render();
  return {
    requests, updates, busy, copies, button, dialog, radio, phone, consent, render, settle,
    current: () => view,
    setProps(next) { Object.assign(input, next); render(); },
    setTime: value => { clock = value; },
    reply: async (result, status = 200) => { requests.at(-1).reply(result, status); await settle(); },
    click(label) { button(label).onClick(); render(); },
    snapshot: () => JSON.stringify(view),
    unmount: () => effects.forEach(effect => effect.cleanup?.()),
  };
}

const diagnosis = { code: "FINAL_APPROVAL", title: "AUCO informó una aprobación",
  detail: "Consulta la validación vinculada al expediente.", action: "revalidate" };

test("la reactivación exige autorización, WhatsApp y motivo antes de notificar una sola vez",async()=>{
  const program=ts.transpileModule(readFileSync(new URL("../app/dashboard/aprobaciones/auco-reactivate.tsx",import.meta.url),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  }).outputText;
  const ui=mount({},(component,props)=>component.default(props),program);
  assert.equal(ui.requests.length,0);
  ui.click("Consultar reactivación del folio");
  assert.equal(ui.requests[0].url,"/api/aprobaciones/centro/auco/42/reactivar-folio");
  assert.equal(ui.requests[0].options.body,undefined);
  await ui.reply({...offer,outcome:"REJECTED"});
  assert.equal(ui.dialog().confirmDisabled,true);
  const reason="El cliente rechazó por error";
  find(ui.current(),"Input")[1].onChange({target:{value:reason}});
  ui.phone().onChange({target:{value:"1234"}});
  ui.consent().onChange({target:{checked:true}});
  ui.render();
  assert.equal(ui.dialog().confirmDisabled,true);
  ui.phone().onChange({target:{value:offer.suffix}});
  ui.render();
  assert.equal(ui.dialog().confirmDisabled,false);
  ui.dialog().onConfirm();
  ui.dialog().onConfirm();
  assert.equal(ui.requests.length,2);
  assert.equal(ui.requests[1].options.method,"POST");
  assert.deepEqual(JSON.parse(ui.requests[1].options.body),{
    proof:offer.proof,suffix:offer.suffix,reason,confirm:true,sameCustomer:true,
  });
  await ui.reply({message:"Reactivación confirmada"});
  assert.deepEqual(ui.updates,["Reactivación confirmada"]);
  assert.equal(ui.dialog(),undefined);
  assert.deepEqual(ui.busy,[true,false,true,false]);
});

test("la consulta de diagnóstico usa GET, descarta una respuesta de otro expediente y recarga el caso vigente", async () => {
  const ui = mount({ scope: "D-42/estado" }, (exports, input) => exports.useAucoDiagnostic(input.draftId, input.scope));
  assert.equal(ui.current().loading, true);
  assert.equal(ui.requests[0].url, "/api/aprobaciones/centro/auco/42/diagnostico");
  ui.setProps({ draftId: 43, scope: "D-43/estado" });
  assert.equal(ui.requests[0].options.signal.aborted, true);
  ui.requests[0].reply(diagnosis, 200);
  await ui.settle();
  assert.equal(ui.current().data, null);
  await ui.reply({ ...diagnosis, title: "Diagnóstico del expediente vigente" });
  assert.equal(ui.current().data.title, "Diagnóstico del expediente vigente");
  ui.current().reload();
  ui.render();
  assert.equal(ui.current().data, null);
  await ui.reply({ ...diagnosis, detail: "El proveedor devolvió el código 123456" });
  assert.equal(ui.current().data, null);
  assert.equal(ui.current().loading, false);
  assert.deepEqual(ui.requests.map(({ url, options }) => [url, options.method, options.body]), [
    ["/api/aprobaciones/centro/auco/42/diagnostico", "GET", undefined],
    ["/api/aprobaciones/centro/auco/43/diagnostico", "GET", undefined],
    ["/api/aprobaciones/centro/auco/43/diagnostico", "GET", undefined],
  ]);

  const reopened = mount({ scope: "D-42/estado" }, (exports, input) => exports.useAucoDiagnostic(input.draftId, input.scope));
  await reopened.reply(diagnosis);
  reopened.setProps({ draftId: null, scope: null });
  reopened.setProps({ draftId: 42, scope: "D-42/estado" });
  assert.equal(reopened.current().data, null);
  assert.equal(reopened.current().loading, true);
});

test("al elegir cambio de WhatsApp se abre el destino directamente y cancelar no envía",async()=>{
  let closed=false;
  const ui=mount({onDismiss:()=>{closed=true;}});
  await ui.reply({...offer,allowAlternatePhone:true,review:"REPLACEMENT"});
  assert.match(ui.snapshot(),/Otro WhatsApp del mismo cliente/);
  ui.click("Cancelar");
  assert.ok(closed);
  assert.equal(ui.requests.length,1);
});

test("el diagnóstico separa la incertidumbre de la ayuda y solo copia la referencia de la solicitud", async () => {
  let refreshed = 0;
  const support = { ...diagnosis, code: "UNCLEAR_EVIDENCE", action: "support" };
  const ui = mount({ data: support, loading: false, onRefresh: () => { refreshed++; } },
    (exports, input) => exports.AucoCaseDiagnostic(input));
  assert.equal(find(ui.current(), "SupportLink")[0].supportMessage, undefined);
  await ui.button("Copiar resumen").onClick();
  ui.render();
  assert.deepEqual(ui.copies, ["Solicitud D-42 · AUCO · UNCLEAR_EVIDENCE"]);
  ui.setProps({ uncertain: true });
  assert.equal(ui.button("Copiar resumen"), undefined);
  assert.equal(find(ui.current(), "SupportLink").length, 0);
  assert.doesNotMatch(ui.snapshot(), /informó una aprobación/);
  assert.match(ui.snapshot(), /Resultado pendiente de confirmar/);
  ui.click("Consultar solicitud");
  assert.equal(refreshed, 1);
  assert.equal(ui.requests.length, 0);
});

test("la recomendación destaca una captura ofrecida sin saltarse la confirmación de fecha", async () => {
  const ui = mount({ recommended: true });
  const title = "Nuevo intento de validación";
  await ui.reply({ available: false });
  assert.equal(ui.button(title), undefined);
  ui.click("Actualizar opciones");
  await ui.reply({ ...offer, firstPaymentChange: { previous: "2027-01-02", next: "2027-01-17" } });
  assert.equal(ui.button(title).variant, "primary");
  ui.click(title);
  assert.match(ui.dialog().description, /2 de enero de 2027.*17 de enero de 2027.*cliente aceptó/);
  assert.match(ui.dialog().description, /segundo y último proceso de validación facial/);
  assert.deepEqual(ui.requests.map(request => request.options.method), ["GET", "GET"]);
  ui.dialog().onConfirm();
  assert.deepEqual(JSON.parse(ui.requests.at(-1).options.body), { proof: offer.proof, confirm: true, confirmedFirstPaymentDate: "2027-01-17" });
});

test("el límite de dos procesos impide otra validación o cambio de destino y no restringe el recordatorio de firma", async () => {
  const reason = "Esta solicitud ya alcanzó el límite de dos procesos de validación de identidad en AUCO.";
  for (const [props, title] of [
    [{}, "Nuevo intento de validación"],
    [{ redirectFolio: true }, "Cambiar WhatsApp del folio"],
  ]) {
    const ui = mount(props);
    await ui.reply({ available: false, reason });
    assert.match(ui.snapshot(), /límite de dos procesos de validación de identidad/);
    assert.equal(ui.button(title), undefined);
    assert.equal(ui.dialog(), undefined);
    assert.deepEqual(ui.requests.map(request => request.options.method), ["GET"]);
  }
  const fresh = mount();
  await fresh.reply(offer);
  fresh.click("Nuevo intento de validación");
  assert.match(fresh.dialog().description, /segundo y último proceso de validación facial.*intentos de captura.*dentro del proceso/);
  const reminder = mount({ signature: true });
  await reminder.reply(offer);
  reminder.click("Enviar recordatorio de firma");
  assert.doesNotMatch(reminder.dialog().description, /segundo y último proceso/);
  assert.match(reminder.dialog().description, /sin repetir la validación facial/);
});

test("la segunda captura con revisión nominal exige motivo y autorización de una identidad nueva al mismo WhatsApp", async () => {
  const ui = mount();
  await ui.reply({ ...offer, review: "MIXED_CAPTURE" });
  ui.click("Nuevo intento de validación");
  assert.match(ui.dialog().title, /Autorizar una nueva validación/);
  assert.match(ui.dialog().description, /fallos de la validación anterior.*mismo WhatsApp terminado en 0054.*consumirá otro proceso/);
  assert.match(ui.dialog().description, /folio quedará pendiente.*AUCO apruebe esta nueva validación.*segundo y último proceso/);
  assert.equal(ui.radio("alternate"), undefined);
  assert.equal(ui.phone().type, "text");
  assert.equal(ui.dialog().confirmDisabled, true);
  ui.dialog().onConfirm();
  assert.equal(ui.requests.length, 1);
  ui.phone().onChange({ currentTarget: { value: "breve" } });
  ui.render();
  assert.equal(ui.consent().disabled, true);
  assert.equal(ui.dialog().confirmDisabled, true);
  ui.phone().onChange({ currentTarget: { value: "  Revisados los fallos, cliente autoriza una nueva captura.  " } });
  ui.render();
  assert.equal(ui.dialog().confirmDisabled, true);
  assert.match(ui.snapshot(), /cuenta personal.*motivo en la auditoría/);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  assert.equal(ui.dialog().confirmDisabled, false);
  const stale = ui.dialog().onConfirm;
  ui.phone().onChange({ currentTarget: { value: "  Captura nueva autorizada tras revisar las fotos.  " } });
  ui.render();
  assert.equal(ui.dialog().confirmDisabled, true);
  stale();
  assert.equal(ui.requests.length, 1);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  const confirm = ui.dialog().onConfirm;
  confirm();
  confirm();
  ui.render();
  assert.deepEqual(ui.requests.map(request => request.options.method), ["GET", "POST"]);
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), {
    proof: offer.proof, confirm: true, reason: "Captura nueva autorizada tras revisar las fotos.",
  });
  await ui.reply(sent);
  assert.deepEqual(ui.updates, [sent.message]);
  assert.equal(ui.button("Nuevo intento de validación"), undefined);
});

test("una oferta nominal inválida o cancelada no inicia otra captura", async () => {
  for (const [props, fields] of [
    [{}, { requiresCentralReason: "true" }],
    [{}, { review: "MIXED_CAPTURE", allowAlternatePhone: true }],
    [{}, { review: "REPLACEMENT" }],
    [{}, { review: "INVALID" }],
    [{}, { review: "MIXED_CAPTURE", firstPaymentChange: { previous: "2027-01-02", next: "2027-01-17" } }],
    [{ signature: true }, { review: "MIXED_CAPTURE" }],
    [{ redirectFolio: true }, { review: "MIXED_CAPTURE" }],
  ]) {
    const ui = mount(props);
    await ui.reply({ ...offer, ...fields });
    assert.equal(ui.dialog(), undefined);
    assert.equal(ui.button("Nuevo intento de validación"), undefined);
    assert.equal(ui.button("Enviar recordatorio de firma"), undefined);
    assert.equal(ui.button("Cambiar WhatsApp del folio"), undefined);
    assert.equal(ui.requests.length, 1);
  }
  const ui = mount();
  await ui.reply({ ...offer, review: "MIXED_CAPTURE" });
  ui.click("Nuevo intento de validación");
  ui.phone().onChange({ currentTarget: { value: "Cliente autorizó otra captura." } });
  ui.render();
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  const stale = ui.dialog().onConfirm;
  ui.dialog().onCancel();
  ui.render();
  stale();
  assert.equal(ui.requests.length, 1);
  ui.click("Nuevo intento de validación");
  assert.equal(ui.phone().value, "");
  assert.equal(ui.dialog().confirmDisabled, true);
});

test("una alerta solo muestra la captura revisada explícitamente ofrecida por el servidor", async () => {
  for (const data of [
    { available: false, reason: "Revisión de alertas pendiente." },
    { ...offer },
    { ...offer, requiresCentralReason: false },
    { ...offer, requiresCentralReason: "true" },
    { ...offer, review: "MIXED_CAPTURE", allowAlternatePhone: true },
    { ...offer, review: "REPLACEMENT", allowAlternatePhone: true },
  ]) {
    const ui = mount({ centralReviewOnly: true });
    assert.equal(ui.button("Nuevo intento de validación"),undefined);
    await ui.reply(data);
    assert.equal(ui.button("Nuevo intento de validación"),undefined);
    assert.match(ui.snapshot(), /bloqueo técnico/);
    assert.deepEqual(ui.requests.map(request => request.options.method), ["GET"]);
  }
  const ui = mount({ centralReviewOnly: true });
  await ui.reply({ ...offer, review: "MIXED_CAPTURE" });
  ui.click("Nuevo intento de validación");
  assert.equal(ui.dialog().confirmDisabled, true);
  ui.phone().onChange({ currentTarget: { value: "Cliente autorizó otra captura." } });
  ui.render();
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  ui.dialog().onConfirm();
  ui.render();
  assert.deepEqual(ui.requests.map(request => request.options.method), ["GET", "POST"]);
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), {
    proof: offer.proof, confirm: true, reason: "Cliente autorizó otra captura.",
  });
});

test("Aprobaciones usa el catálogo común y monta solo la herramienta elegida de la revisión actual", () => {
  assert.match(source, /planAucoOperations\(control,displayedDiagnosis.code/);
  assert.match(source, /selection\?\.scope===toolScope && plan\?\.tools.includes\(selection.key\)/);
});

test("Aprobaciones ofrece el cambio de WhatsApp solo en el borrador AUCO con firma pendiente", () => {
  assert.match(source, /redirectFolio=\{activeTool==="redirect"\}/);
  assert.match(source, /const busy = aucoBusy \|\| toolBusy/);
  assert.match(source, /onNeedsCheckChange=\{setChildNeedsCheck\}/);
});

test("el cambio de WhatsApp requiere oferta, otro destino autorizado y una confirmación que explica sus efectos", async () => {
  const title = "Cambiar WhatsApp del folio";
  const ui = mount({ redirectFolio: true });
  assert.equal(ui.requests[0].url, folioRedirectEndpoint);
  await ui.reply({ available: false, reason: "La firma ya se inició en AUCO." });
  assert.equal(ui.button(title), undefined);
  assert.match(ui.snapshot(), /La firma ya se inició en AUCO/);
  ui.click("Actualizar opciones");
  await ui.reply(offer);
  ui.click(title);
  assert.equal(ui.busy.at(-1), true);
  assert.equal(ui.radio("current"), undefined);
  assert.equal(ui.dialog(), undefined);
  assert.equal(ui.button("Continuar").disabled, true);
  assert.match(ui.snapshot(), /El enlace anterior dejará de funcionar/);

  const phone = "3100000017";
  ui.phone().onChange({ currentTarget: { value: phone } });
  ui.render();
  assert.equal(ui.button("Continuar").disabled, true);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  ui.click("Continuar");
  assert.match(ui.dialog().description, /anulará el enlace de firma .*0054.*folio original.*nueva validación facial .*0017.*enviará el folio para firma a ese chat/);
  assert.ok(!ui.snapshot().includes(phone));
  assert.ok(!ui.snapshot().includes(offer.proof));
  assert.equal(ui.requests.length, 2);

  const confirm = ui.dialog().onConfirm;
  confirm();
  confirm();
  ui.render();
  assert.deepEqual(ui.requests.map(request => [request.url, request.options.method]), [
    [folioRedirectEndpoint, "GET"], [folioRedirectEndpoint, "GET"], [folioRedirectEndpoint, "POST"],
  ]);
  assert.deepEqual(JSON.parse(ui.requests[2].options.body), { proof: offer.proof, phone, sameCustomer: true, confirm: true });
  await ui.reply(sent);
  assert.deepEqual(ui.updates, [sent.message]);
  assert.equal(ui.busy.at(-1), false);
  assert.equal(ui.button(title), undefined);
});

test("si AUCO no confirma la cancelación, la ficha conserva el motivo y pide consultar", async () => {
  const title = "Cambiar WhatsApp del folio";
  const ui = mount({ redirectFolio: true });
  await ui.reply(offer);
  ui.click(title);
  ui.phone().onChange({ currentTarget: { value: "3100000017" } });
  ui.render();
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  ui.click("Continuar");
  ui.dialog().onConfirm();
  await ui.reply({ error: "AUCO no confirmó la cancelación. El folio quedó en revisión. No repitas el envío." }, 502);
  assert.match(ui.snapshot(), /AUCO no confirmó la cancelación/);
  assert.equal(ui.button(title), undefined);
  assert.ok(ui.button("Consultar solicitud"));
  assert.deepEqual(ui.requests.map(request => request.options.method), ["GET", "POST"]);
});

test("el recordatorio confirma el mismo folio, no muestra la prueba y solo envía una petición", async () => {
  const ui = mount({ signature: true });
  assert.equal(ui.requests[0].url, endpoint + "?etapa=firma");
  await ui.reply(offer);
  assert.equal(ui.button("Nuevo intento de validación"), undefined);
  ui.click("Enviar recordatorio de firma");
  assert.match(ui.dialog().description, /mismo folio pendiente.*0054.*sin repetir la validación/);
  assert.ok(!ui.snapshot().includes(offer.proof));
  const confirm = ui.dialog().onConfirm;
  confirm();
  confirm();
  ui.render();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].url, endpoint + "?etapa=firma");
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), { proof: offer.proof, confirm: true });
  await ui.reply({state:"SIGN_PENDING", message:"Recordatorio aceptado."});
  assert.deepEqual(ui.updates, ["Recordatorio aceptado."]);
  assert.equal(ui.button("Enviar recordatorio de firma"), undefined);
  ui.click("Consultar solicitud");
  await ui.settle();
  ui.click("Actualizar opciones");
  await ui.reply({available:false,reason:"Espera cinco minutos."});
  assert.match(ui.snapshot(), /Espera cinco minutos/);
  confirm();
  assert.deepEqual(ui.requests.map(request=>request.options.method),["GET","POST","GET"]);
});

test("el analista conoce el motivo y puede actualizar la oferta sin enviar un mensaje", async () => {
  const ui = mount({ signature: true });
  await ui.reply({ available:false, reason:"Espera cinco minutos." });
  assert.match(ui.snapshot(), /Espera cinco minutos/);
  ui.click("Actualizar opciones");
  await ui.reply(offer);
  assert.ok(ui.button("Enviar recordatorio de firma"));
  assert.deepEqual(ui.requests.map(r => r.options.method), ["GET","GET"]);
});

test("la decisión del servidor habilita las nuevas fotos y conserva el borrador", async () => {
  const ui = mount();
  await ui.reply({ available: false, reason: "La validación requiere revisar la identidad antes de solicitar más fotos." });
  assert.match(ui.snapshot(), /requiere revisar la identidad/);
  assert.equal(ui.button("Nuevo intento de validación"), undefined);
  ui.click("Actualizar opciones");
  await ui.reply({ ...offer, reason: "AUCO confirmó que los intentos anteriores fallaron por errores de captura." });
  assert.match(ui.snapshot(), /fallaron por errores de captura/);
  ui.click("Nuevo intento de validación");
  assert.match(ui.dialog().description, /0054 para esta misma solicitud/);
  assert.deepEqual(ui.requests.map(request => [request.options.method, request.url]), [
    ["GET", endpoint], ["GET", endpoint],
  ]);
  ui.dialog().onConfirm();
  assert.equal(ui.requests.at(-1).options.method, "POST");
  assert.equal(ui.requests.at(-1).url, endpoint);
});

test("muestra solo el sufijo, exige confirmar y envía una sola vez al mismo WhatsApp", async () => {
  const ui = mount();
  assert.equal(ui.requests[0].url, endpoint);
  assert.equal(ui.requests[0].options.method, "GET");
  assert.equal(ui.requests[0].options.cache, "no-store");
  await ui.reply(offer);
  ui.click("Nuevo intento de validación");
  assert.equal(ui.requests.length, 1);
  assert.match(ui.dialog().description, /WhatsApp terminado en 0054.*validación adicional.*fotos del documento y la selfie.*Después de verificar la identidad.*folio para firma al mismo chat/);
  assert.ok(!ui.snapshot().includes(offer.proof));
  assert.equal(ui.busy.at(-1), true);
  ui.dialog().onCancel();
  ui.render();
  assert.equal(ui.requests.length, 1);
  ui.click("Nuevo intento de validación");
  const confirm = ui.dialog().onConfirm;
  confirm();
  confirm();
  ui.render();
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].url, endpoint);
  assert.equal(ui.requests[1].options.method, "POST");
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), { proof: offer.proof, confirm: true });
  assert.equal(ui.dialog().busy, true);
  await ui.reply(sent);
  assert.deepEqual(ui.updates, [sent.message]);
  assert.equal(ui.busy.at(-1), false);
  assert.equal(ui.button("Nuevo intento de validación"), undefined);
});

test("la opción alterna requiere permiso expreso del servidor para validación facial", async () => {
  for (const flag of [undefined, false, "true", 1]) {
    const ui = mount();
    await ui.reply({ ...offer, allowAlternatePhone: flag });
    ui.click("Nuevo intento de validación");
    assert.equal(ui.radio("alternate"), undefined);
    assert.match(ui.dialog().description, /0054 para esta misma solicitud/);
  }

  const signature = mount({ signature: true });
  await signature.reply({ ...offer, allowAlternatePhone: true });
  signature.click("Enviar recordatorio de firma");
  assert.equal(signature.radio("alternate"), undefined);
  assert.match(signature.dialog().description, /mismo folio pendiente.*0054/);
});

test("con permiso para elegir, el WhatsApp actual sigue preseleccionado y conserva el mismo envío", async () => {
  const ui = mount();
  await ui.reply({ ...offer, allowAlternatePhone: true });
  ui.click("Nuevo intento de validación");
  assert.equal(ui.radio("current").checked, true);
  assert.equal(ui.radio("alternate").checked, false);
  assert.equal(ui.phone(), undefined);
  assert.equal(ui.dialog(), undefined);
  ui.click("Continuar");
  assert.match(ui.dialog().description, /WhatsApp terminado en 0054/);
  ui.dialog().onConfirm();
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), { proof: offer.proof, confirm: true });
});

test("el destino alterno exige reconfirmar la titularidad al editar el número y se envía una sola vez", async () => {
  const ui = mount();
  await ui.reply({ ...offer, allowAlternatePhone: true });
  ui.click("Nuevo intento de validación");
  ui.radio("alternate").onChange();
  ui.render();
  assert.equal(ui.button("Continuar").disabled, true);
  assert.equal(ui.consent().disabled, true);

  ui.phone().onChange({ currentTarget: { value: "300123456" } });
  ui.render();
  assert.equal(ui.button("Continuar").disabled, true);
  assert.equal(ui.consent().disabled, true);

  ui.phone().onChange({ currentTarget: { value: "3001234567" } });
  ui.render();
  assert.equal(ui.button("Continuar").disabled, true);
  assert.equal(ui.consent().disabled, false);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  assert.equal(ui.button("Continuar").disabled, false);

  const alternatePhone = "3101234568";
  ui.phone().onChange({ currentTarget: { value: alternatePhone } });
  ui.render();
  assert.equal(ui.consent().checked, false);
  assert.equal(ui.button("Continuar").disabled, true);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  ui.click("Continuar");
  assert.match(ui.dialog().description, /WhatsApp terminado en 4568.*folio para firma al mismo chat/);
  assert.ok(!ui.snapshot().includes(alternatePhone));
  assert.ok(!ui.snapshot().includes(offer.proof));
  assert.equal(ui.requests.length, 1);
  const confirm = ui.dialog().onConfirm;
  confirm();
  confirm();
  ui.render();
  assert.deepEqual(ui.requests.map(request => request.options.method), ["GET", "POST"]);
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), { proof: offer.proof, confirm: true, alternatePhone, sameCustomer: true });

  await ui.reply({ error: "La solicitud cambió." }, 409);
  assert.equal(ui.button("Nuevo intento de validación"), undefined);
  ui.click("Consultar solicitud");
  await ui.settle();
  ui.click("Actualizar opciones");
  await ui.reply(offer);
  ui.click("Nuevo intento de validación");
  assert.equal(ui.radio("alternate"), undefined);
  assert.match(ui.dialog().description, /WhatsApp terminado en 0054/);
});

test("el reemplazo conserva el correo de firma y exige revisar el intento y autorizar el nuevo WhatsApp", async () => {
  const ui = mount();
  await ui.reply({ ...offer, review: "REPLACEMENT", allowAlternatePhone: true, signatureChannel: "email" });
  ui.click("Nuevo intento de validación");
  ui.radio("alternate").onChange();
  ui.render();
  ui.phone().onChange({ currentTarget: { value: "3101234568" } });
  ui.render();
  assert.equal(ui.button("Continuar").disabled, true);
  assert.match(ui.snapshot(), /firma en su correo registrado/);
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  ui.click("Continuar");
  assert.match(ui.dialog().description, /4568.*correo registrado.*desvinculará.*podría mantener activo.*segundo y último/);
  assert.equal(ui.dialog().confirmDisabled, true);
  ui.dialog().onConfirm();
  assert.equal(ui.requests.length, 1);
  const reason = "El cliente no pudo continuar en el chat anterior.";
  ui.phone().onChange({ currentTarget: { value: reason } });
  ui.render();
  ui.consent().onChange({ currentTarget: { checked: true } });
  ui.render();
  assert.equal(ui.dialog().confirmDisabled, false);
  ui.dialog().onConfirm();
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), {
    proof: offer.proof, confirm: true, alternatePhone: "3101234568", sameCustomer: true, reason,
  });
});

test("un envío incierto o un conflicto solo permite consultar el expediente", async () => {
  for (const status of [409, 502, 200, null]) {
    const ui = mount();
    await ui.reply(offer);
    ui.click("Nuevo intento de validación");
    const confirm = ui.dialog().onConfirm;
    confirm();
    ui.render();
    if (status === null) {
      ui.requests[1].reject(new Error("Tiempo de espera agotado"));
      await ui.settle();
    } else await ui.reply({ error: "La solicitud cambió." }, status);
    assert.equal(ui.button("Nuevo intento de validación"), undefined);
    assert.ok(ui.button("Consultar solicitud"));
    assert.match(ui.snapshot(), status === 409 ? /La solicitud cambió/ : /No se pudo confirmar el envío/);
    ui.click("Consultar solicitud");
    await ui.settle();
    assert.deepEqual(ui.updates, [undefined]);
    confirm();
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.requests.filter(request => request.options.method === "POST").length, 1);
  }
});

test("con respuesta incompleta, oferta vencida o expediente desmontado no envía solicitudes", async () => {
  for (const result of [
    { available: false }, { ...offer, suffix: "3000000054" }, { ...offer, proof: "x" },
  ]) {
    const ui = mount();
    await ui.reply(result);
    assert.equal(ui.button("Nuevo intento de validación"), undefined);
    assert.equal(ui.requests.length, 1);
  }
  const expired = mount();
  await expired.reply(offer);
  expired.click("Nuevo intento de validación");
  expired.setTime(now + 300000);
  expired.dialog().onConfirm();
  expired.render();
  assert.equal(expired.requests.length, 1);
  assert.match(expired.snapshot(), /autorización de envío venció/);
  expired.click("Consultar solicitud");
  await expired.settle();
  expired.click("Actualizar opciones");
  await expired.reply({...offer,proof:String(now+600000)+offer.proof.slice(13)});
  assert.ok(expired.button("Nuevo intento de validación"));
  assert.ok(expired.requests.every(request=>request.options.method==="GET"));

  const stale = mount();
  await stale.reply(offer);
  stale.click("Nuevo intento de validación");
  stale.dialog().onConfirm();
  stale.render();
  stale.unmount();
  assert.equal(stale.requests[1].options.signal.aborted, true);
  stale.requests[1].reply(sent, 200);
  await setImmediate();
  assert.deepEqual(stale.updates, []);
  assert.equal(stale.requests.length, 2);
});
