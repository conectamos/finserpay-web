import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import ts from "typescript";

const path = "../app/dashboard/aprobaciones/centro/analyst-center.tsx";
const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const node = (type, props) => ({ type, props });
const children = value => Array.isArray(value) ? value.flatMap(children) : value && typeof value === "object"
  ? [value, ...children(value.props?.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" ? value :
  value && typeof value === "object" ? text(value.props?.children) : "";
const components = { Button: "finser-button", Input: "finser-input" };

function harness({ available = true, loseResponse = false, failRead = false, approvedContact = false, contactMismatch = false, approvedEmailSignature = false, onDismiss, manualValidation,
  guardianReview = false, guardianOffer, centralPortalReview, guardianPortalReview, emailMasked = "a***@example.com", registeredSuffix = "5678", suffix = "1234", postState = "SIGN_PENDING",signatureChannel } = {}) {
  const slots = [], requests = [], refreshes = [], pending = [];
  let cursor = 0, effects = [], tree;
  const proof = (Date.now() + 300000) + "." + "a".repeat(64);
  const loaded = { exports: {} };
  const hooks = {
    useState(initial) {
      const index = cursor++;
      slots[index] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        slots[index].value = typeof value === "function" ? value(slots[index].value) : value;
      }];
    },
    useRef(value) { const index = cursor++; slots[index] ||= { current: value }; return slots[index]; },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || deps.some((value, part) => !Object.is(value, previous.deps[part]))) {
        effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      }
    },
  };
  const props = {
    draftId: 8835,
    onDismiss,
    contactMismatch,
    approvedContact,
    approvedEmailSignature,
    guardianReview,
    onBusyChange() {},
    onNeedsCheckChange(needsCheck) { pending.push(needsCheck); },
    async onUpdated(signal, message) {
      assert.equal(signal.aborted, false);
      refreshes.push(message);
      if (failRead) { failRead = false; throw new Error("No se pudo consultar"); }
    },
  };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Date, AbortController, AbortSignal,
    async fetch(url, options) {
      requests.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
      if (options.method === "GET") return { ok: true, json: async () => ({ available, proof,signatureChannel,guardianReview:guardianOffer,centralPortalReview,guardianPortalReview,manualValidation,
        ...(approvedEmailSignature ? { emailMasked } : { suffix }), ...(approvedContact ? { registeredSuffix } : {}) }) };
      if (loseResponse) throw new Error("Respuesta perdida");
      return { ok: true, json: async () => ({ state: postState }) };
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "./analyst-center.module.css") return { default: {} };
      if (name === "next/link") return { default: "link" };
      if (name === "@/lib/cartera-export" || name === "../credit-welcome-voice-result" || name === "../auco-credit-reissue") return {};
      throw new Error("Unexpected dependency: " + name);
    },
  }, { filename: path });
  function render() {
    cursor = 0;
    effects = [];
    tree = loaded.exports.AnalystAucoAdministrativeReview(props);
    for (const effect of effects) effect();
  }
  async function settle() {
    await setImmediate();
    await setImmediate();
    render();
  }
  const find = predicate => children(tree).find(predicate);
  const button = label => find(item => item.type === components.Button && text(item.props.children).trim() === label);
  const input = predicate => find(item => item.type === components.Input && predicate(item.props));
  const checkbox = () => find(item => item.type === "input" && item.props.type === "checkbox");
  const form = () => find(item => item.type === "form");

  async function open() { render(); await settle(); }
  function validConfirmation() {
    button("Confirmar aprobación manual de AUCO").props.onClick();
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, true);
    input(props => props.maxLength === 16).props.onChange({ currentTarget: { value: "X".repeat(16) } });
    render();
    input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "  Revisé las capturas originales.  " } });
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, true);
    checkbox().props.onChange({ currentTarget: { checked: true } });
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, false);
  }
  async function send() {
    const submit = form().props.onSubmit;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    await settle();
  }
  return { open, validConfirmation, send, settle, button, requests, refreshes, pending, proof,
    contents: () => text(tree), changeCase: id => { props.draftId = id; render(); },
    input, checkbox, form, render };
}

test("la confirmación administrativa no se ofrece cuando el servidor declara el caso no disponible", async () => {
  const view = harness({ available: false });
  await view.open();
  assert.equal(view.button("Confirmar aprobación manual de AUCO"), undefined);
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].method, "GET");
});

test("la aprobación consultada sin revisor requiere la confirmación nominal del mismo proceso", async () => {
  const view = harness({ centralPortalReview: true });
  await view.open();
  assert.match(view.contents(), /Falta la identificación del revisor/);
  view.validConfirmation();
  assert.match(view.contents(), /registra cómo verificaste la identidad pese a los fallos de similitud/);
  await view.send();
  assert.equal(view.requests.filter(request => request.method === "POST").length, 1);
});

test("el formulario administrativo exige código, motivo y confirmación y envía un solo POST", async () => {
  const view = harness();
  await view.open();
  view.validConfirmation();
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.deepEqual(view.requests[1].body, { confirm: true, proof: view.proof, portalCode: "X".repeat(16),
    reason: "Revisé las capturas originales." });
  assert.match(view.contents(), /AUCO aceptó el envío del folio/);
  assert.equal(view.refreshes.length, 1);
});

test("la revisión de alertas exige una oferta específica de AUCO, con motivo y confirmación del titular", async () => {
  for (const options of [{ guardianReview: true }, { guardianReview: true, guardianOffer: false }, { guardianReview: false, guardianOffer: true }]) {
    const view = harness(options);
    await view.open();
    assert.equal(view.button("Confirmar revisión de alertas del Guardián"), undefined);
    assert.equal(view.button("Confirmar aprobación manual de AUCO"), undefined);
    assert.deepEqual(view.requests.map(item => item.method), ["GET"]);
  }
  const view = harness({guardianReview:true,guardianOffer:true});
  await view.open();
  assert.match(view.contents(), /alertas de asociación de rostro o teléfono con otro registro/);
  view.button("Confirmar revisión de alertas del Guardián").props.onClick();
  view.render();
  assert.match(view.contents(), /rostro y el WhatsApp pertenecen al titular.*aclaré todas las alertas presentes/);
  assert.doesNotMatch(view.contents(), /ambas alertas|las dos alertas/);
  view.input(props => props.maxLength === 16).props.onChange({ currentTarget: { value: "X".repeat(16) } });
  view.render();
  view.input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "Verifiqué el rostro y el WhatsApp del titular y aclaré ambas alertas en AUCO." } });
  view.render();
  assert.equal(view.button("Confirmar alertas aclaradas y enviar folio").props.disabled, true);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  assert.equal(view.button("Confirmar alertas aclaradas y enviar folio").props.disabled, false);
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.deepEqual(view.requests[1].body, { confirm: true, proof: view.proof, portalCode: "X".repeat(16),
    reason: "Verifiqué el rostro y el WhatsApp del titular y aclaré ambas alertas en AUCO.", guardianAcknowledged: true });
});

test("la revisión de Guardián por portal exige confirmar las tres capturas aceptadas", async () => {
  const view = harness({guardianReview:true,guardianOffer:true,guardianPortalReview:true});
  await view.open();
  assert.match(view.contents(), /las tres capturas aceptadas en el portal/);
  view.button("Confirmar revisión de alertas del Guardián").props.onClick();
  view.render();
  assert.match(view.contents(), /el frente, el reverso y la selfie como Aceptada/);
  view.input(props => props.maxLength === 16).props.onChange({ currentTarget: { value: "X".repeat(16) } });
  view.render();
  view.input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "Comprobé las tres capturas y aclaré la alerta del dispositivo." } });
  view.render();
  assert.equal(view.button("Confirmar alertas aclaradas y enviar folio").props.disabled, true);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.equal(view.requests[1].body.guardianAcknowledged, true);
  assert.equal(view.requests[1].body.guardianPortalAcknowledged, true);
});

test("una respuesta ambigua no repite el envío y obliga a consultar la solicitud si falla la actualización", async () => {
  const view = harness({ loseResponse: true, failRead: true });
  await view.open();
  view.validConfirmation();
  await view.send();
  assert.equal(view.requests.filter(item => item.method === "POST").length, 1);
  assert.equal(view.pending.at(-1), true);
  view.button("Consultar solicitud").props.onClick();
  await view.settle();
  assert.equal(view.requests.filter(item => item.method === "POST").length, 1);
  assert.equal(view.pending.at(-1), false);
  assert.equal(view.refreshes.length, 2);
});

test("el contacto aprobado solo se ofrece con una autorización vigente y ambos sufijos válidos", async () => {
  for (const input of [{ available: false }, { suffix: "1234567890" }, { registeredSuffix: "1234567890" }]) {
    const view = harness({ approvedContact: true, ...input });
    await view.open();
    assert.equal(view.button("Confirmar WhatsApp aprobado en AUCO"), undefined);
    assert.equal(view.requests.length, 1);
  }
  const view = harness({ approvedContact: true });
  await view.open();
  assert.match(view.contents(), /AUCO aprobó la identidad con el WhatsApp terminado en\s+1234.*contacto autorizado en la solicitud termina en\s+5678/);
  assert.ok(view.button("Confirmar WhatsApp aprobado en AUCO"));
  assert.equal(view.requests[0].url, "/api/aprobaciones/centro/auco/8835/confirmar-contacto-aprobado");
});

test("la acción de contacto abre el formulario sin confirmar el número ni hacer envíos", async () => {
  let closed=false;
  const view=harness({approvedContact:true,onDismiss:()=>{closed=true;}});
  await view.open();
  assert.ok(view.form());
  assert.equal(view.button("Confirmar contacto y enviar folio").props.disabled,true);
  assert.match(view.contents(),/5678.*1234/);
  view.button("Cancelar").props.onClick();
  assert.ok(closed);
  assert.equal(view.requests.length,1);
});

test("la discrepancia de WhatsApp explica una confirmación no disponible sin ofrecer envíos", async () => {
  const view = harness({approvedContact:true,contactMismatch:true,available:false});
  await view.open();
  assert.match(view.contents(),/no se puede vincular la aprobación al nuevo WhatsApp/);
  assert.equal(view.button("Confirmar WhatsApp aprobado en AUCO"), undefined);
  assert.deepEqual(view.requests.map(item=>item.method),["GET"]);
});

test("la firma por correo solo se ofrece con una autorización vigente y un correo enmascarado", async () => {
  for (const input of [{ available: false }, { emailMasked: "cliente@example.com" }, { emailMasked: "a***@example.com\n" }]) {
    const view = harness({ approvedEmailSignature: true, ...input });
    await view.open();
    assert.equal(view.button("Confirmar firma por correo"), undefined);
    assert.equal(view.requests.length, 1);
  }
  const view = harness({ approvedEmailSignature: true });
  await view.open();
  assert.ok(view.button("Confirmar firma por correo"));
  assert.match(view.contents(), /mismo folio por el correo\s+a\*\*\*@example\.com/);
  assert.equal(view.requests[0].url, "/api/aprobaciones/centro/auco/8835/confirmar-firma-correo");
});

test("la firma por correo exige dirección, motivo y consentimiento y solo verifica el folio existente", async () => {
  const view = harness({ approvedEmailSignature: true, postState: "SIGNED" });
  await view.open();
  view.button("Confirmar firma por correo").props.onClick();
  view.render();
  const verify = () => view.button("Confirmar y verificar firma por correo");
  assert.equal(verify().props.disabled, true);
  assert.match(view.contents(), /Administración Central/);
  assert.match(view.contents(), /validación facial existente, la firma del mismo folio/);
  view.input(props => props.type === "email").props.onChange({ currentTarget: { value: "incorrecto" } });
  view.render();
  assert.equal(verify().props.disabled, true);
  view.input(props => props.type === "email").props.onChange({ currentTarget: { value: "autorizado@example.com" } });
  view.render();
  view.input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "  Cliente confirmó que firmó por correo.  " } });
  view.render();
  assert.equal(verify().props.disabled, true);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  assert.equal(verify().props.disabled, false);
  const stale = view.form().props.onSubmit;
  view.input(props => props.type === "email").props.onChange({ currentTarget: { value: "autorizado2@example.com" } });
  view.render();
  stale({ preventDefault() {} });
  assert.equal(view.requests.length, 1);
  assert.equal(verify().props.disabled, true);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.deepEqual(view.requests[1].body, { proof: view.proof, email: "autorizado2@example.com", confirm: true,
    reason: "Cliente confirmó que firmó por correo." });
  assert.match(view.contents(), /folio está firmado y el PDF quedó verificado/);
  assert.doesNotMatch(view.contents(), /autorizado2@example\.com/);
  assert.equal(view.refreshes.length, 1);
});

test("confirmar el WhatsApp facial conserva el consentimiento de firma por correo", async () => {
  const view=harness({approvedContact:true,signatureChannel:"email"});
  await view.open();
  view.button("Confirmar WhatsApp aprobado en AUCO").props.onClick();
  view.render();
  assert.match(view.contents(), /WhatsApp para la validación facial y su correo registrado para firmar/);
  assert.doesNotMatch(view.contents(), /recibir allí el folio/);
  assert.ok(view.requests.every(r=>r.method!=="POST"));
});

test("la confirmación de WhatsApp tras VALIDATED exige aclarar la alerta y confirmar el destino antes de un único envío", async () => {
  const view=harness({approvedContact:true,manualValidation:true,onDismiss:()=>{}});
  await view.open();
  assert.match(view.contents(),/aprobación manual en AUCO y aclaré la alerta de identidad/);
  assert.match(view.contents(),/WhatsApp pertenece al mismo titular.*autorizó recibir allí el folio y el código/);
  assert.equal(view.input(props=>props.maxLength===16),undefined);
  const change=(length,value)=>{
    view.input(props=>props.maxLength===length).props.onChange({currentTarget:{value}});
    view.render();
  };
  const enabled=()=>!view.button("Confirmar contacto y enviar folio").props.disabled;
  const reason="Revisé la alerta y el titular autorizó este WhatsApp.";
  change(500,reason);
  change(10,"3120005678");
  assert.equal(view.checkbox().props.disabled,true);
  change(10,"3120001234");
  assert.equal(enabled(),false);
  assert.equal(view.requests.length,1);
  view.checkbox().props.onChange({currentTarget:{checked:true}});
  view.render();
  assert.equal(enabled(),true);
  await view.send();
  assert.deepEqual(view.requests.map(item=>item.method),["GET","POST"]);
  assert.deepEqual(view.requests[1].body,{proof:view.proof,phone:"3120001234",reason,confirm:true});
});

test("una oferta manual incompatible no abre el formulario de contacto", async () => {
  for (const patch of [{manualValidation:"true"},{signatureChannel:"email"},{guardianOffer:true},{centralPortalReview:true}]) {
    const view=harness({approvedContact:true,manualValidation:true,onDismiss:()=>{},...patch});
    await view.open();
    assert.equal(view.form(),undefined);
    assert.deepEqual(view.requests.map(item=>item.method),["GET"]);
  }
});

test("confirmar contacto exige número completo y autorización registrada y descarta un formulario anterior", async () => {
  const view = harness({ approvedContact: true });
  await view.open();
  view.button("Confirmar WhatsApp aprobado en AUCO").props.onClick();
  view.render();
  assert.match(view.contents(), /Administración Central/);
  assert.match(view.contents(), /validación facial existente.*número registrado en la venta se conserva/);
  const send = () => view.button("Confirmar contacto y enviar folio");
  for (const value of ["312001234", "3120005678", "+573120001234", "2120001234"]) {
    view.input(props => props.maxLength === 10).props.onChange({ currentTarget: { value } });
    view.render();
    assert.equal(send().props.disabled, true);
  }
  view.input(props => props.maxLength === 10).props.onChange({ currentTarget: { value: "3120001234" } });
  view.render();
  view.input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "  Cliente confirmó su WhatsApp de firma.  " } });
  view.render();
  assert.equal(send().props.disabled, true);
  assert.match(view.contents(), /mismo cliente.*folio, la firma y el código de verificación \(OTP\)/);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  assert.equal(send().props.disabled, false);
  const stale = view.form().props.onSubmit;
  view.input(props => props.maxLength === 10).props.onChange({ currentTarget: { value: "3130001234" } });
  view.render();
  stale({ preventDefault() {} });
  assert.equal(view.requests.length, 1);
  assert.equal(send().props.disabled, true);
  view.checkbox().props.onChange({ currentTarget: { checked: true } });
  view.render();
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.deepEqual(view.requests[1].body, { proof: view.proof, phone: "3130001234", confirm: true,
    reason: "Cliente confirmó su WhatsApp de firma." });
  assert.match(view.contents(), /AUCO aceptó el envío del folio/);
  assert.doesNotMatch(view.contents(), /3130001234/);
  assert.equal(view.refreshes.length, 1);
});
