import * as aucoControl from "../lib/auco/operations-control.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/aprobaciones/approval-operations.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const components = Object.fromEntries(["Badge", "Button", "Card", "Input", "LoadingState", "PageHeader", "Select", "StatusPill"]
  .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] :
  [value, ...nodes(value.props?.children)];
const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" ? value :
  value && typeof value === "object" ? text(value.props?.children) : "";
const button = (tree, label) => nodes(tree).find(node => node.type === components.Button && text(node.props.children).trim() === label);
const response = (payload, ok = true) => ({ ok, json: async () => payload });
const fixture = (status = "TECHNICAL_ERROR", id = 18) => ({
  kind: "DRAFT", id, number: "SOL-" + id, clientName: "Cliente " + id, document: "1234567890",
  phone: "3114921873", email: "cliente@example.test", status: "ACTIVO", equipment: "iPhone QA",
  imei: "111111111111111", timeline: [], updatedAt: "2026-10-17T16:32:00Z",
  signature: { status, processUuid: "process-" + id, sentPhone: "3114921873", sentEmail: "cliente@example.test",
    sentAt: "2026-10-17T16:32:00Z", signedAt: null },
  capabilities: { canChangeImei: false, canUpdateContact: false, canSendSignature: false, canResendSignature: false,
    canRedirectPendingSignature: false, preSettlementApprovalCreditId: null, signatureReason: null },
  replacement: null, remission: null,
});

function mockDiagnostic(row) {
  if (!row) return response({},false);
  const { rawStatus:state, aucoIssue:issue, aucoStage, withdrawalPending } = row.signature;
  const doc = aucoStage==="SIGNATURE" || ["SIGN_PENDING","SIGNED","SIGN_RESERVED"].includes(state);
  const code = withdrawalPending ? "WITHDRAWAL_PENDING" :
    ({ INVALIDATION:"IDENTITY_INVALIDATION", ALERT:"AUCO_ALERT", MANUAL_FACE:"MANUAL_FACE", CAPTURE_BLOCK:"TECHNICAL_CAPTURE_BLOCK",
      VERIFY_PDF:"VERIFY_EXISTING_PDF",SIGN_REJECT:"SIGN_REJECTED" })[issue] ||
    ({READY:"FACE_NOT_STARTED",REVIEW:doc?"SIGNATURE_REVIEW":"FACE_REVIEW",BLOCKED:"FACE_BLOCKED"})[state] || state;
  const control=aucoControl.projectAucoControl({state,issue,draftId:row.id,withdrawalPending:!!withdrawalPending,
    revision:3,reservations:state==="READY"?0:1,docHash:doc?"doc":null,faceHash:state==="READY"?null:"face"},
    state==="READY"?undefined:{channel:"whatsapp",identityAt:doc?3:undefined,...(row.testEmail?{signatureDelivery:{channel:"email"}}:{})},
    code,false,2,true);
  return response({control,code,title:"Diagnóstico",detail:"Consulta de prueba",action:doc?"verify":"revalidate"});
}
async function workspace({ item = fixture(), sync, openLegacy = true, routeProps, diagnostic=mockDiagnostic, preview } = {}) {
  const slots = [], requests = [];
  let poll, missing = false;
  let hookIndex = 0, dirty = true, effects = [], tree;
  const items = new Map([[item.id, item]]);
  const props = { mode: "signature", initialCase: { kind: item.kind, id: item.id }, ...routeProps };
  const loaded = { exports: {} };
  const hooks = {
    useState(initial) {
      const index = hookIndex++;
      slots[index] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        const next = typeof value === "function" ? value(slots[index].value) : value;
        if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; }
      }];
    },
    useRef(value) { const index = hookIndex++; slots[index] ||= { current: value }; return slots[index]; },
    useEffect(effect, deps) {
      const index = hookIndex++;
      if (!slots[index] || deps.some((value, part) => !Object.is(value, slots[index].deps[part]))) {
        effects.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      }
    },
  };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, AbortController, AbortSignal, Intl, Date,
    window: { setInterval: fn => {poll=fn;return 1;}, clearInterval() {poll=undefined;} },
    document: { get hidden(){ return !missing; }, addEventListener() {}, removeEventListener() {} },
    fetch: async (url, options = {}) => {
      if (url.endsWith("/acciones")) {
        assert.equal(options.method,"GET");
        assert.equal(options.cache,"no-store");
        const row=items.get(Number(url.split("/").at(-2)));
        const {control,code}=await mockDiagnostic(row).json();
        const status=control.hasDocument?"CREATED":code==="FACE_NOT_STARTED"?"LOCAL":code==="MANUAL_FACE"?"VALIDATED":
          code==="FACE_PENDING"?"INPROGRESS":"UNKNOWN";
        const sample={draftId:row.id,revision:control.revision,code,status,
          attempts:null,contact:"UNKNOWN",alternate:false,partial:false,reason:null,
          tools:aucoControl.planAucoOperations(control,code,true).tools};
        return preview ? preview(sample,options) : response(sample);
      }
      if (url.endsWith("/diagnostico")) {
        assert.equal(options.method, "GET");
        return diagnostic(items.get(Number(url.split("/").at(-2))));
      }
      requests.push({ url, method: options.method || "GET", ...options });
      if (url.endsWith("/firma/actualizar")) return sync({ url, options });
      if (url.endsWith("/revalidar")) return sync({ url, options, items });
      if (/^\/api\/creditos\/borradores\/\d+\/corregir-identidad$/.test(url)) return response({ ok: true, canCorrect: false });
      const match = /^\/api\/aprobaciones\/operativo\/(?:draft|credit)\/(\d+)$/.exec(url);
      if (match && missing) return {...response({ok:false},false),status:404};
      if (match) return response({ ok: true, item: items.get(Number(match[1])) });
      throw new Error("Unexpected request: " + url);
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }), Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: "ConfirmDialog" };
      if (name === "@/app/_components/finser-support-link") return { default: "FinserSupportLink" };
      if (name === "./credit-welcome-voice-result") return { default: () => null };
      if (name === "./auco-credit-reissue") return { default: "AucoCreditReissue" };
      if (name === "@/lib/auco/operations-control") return aucoControl;
      if (["./auco-history","./auco-withdrawal","./auco-inbox","./auco-capture-viewer"].includes(name)) return { default:name };
      if (name === "./auco-reactivate") return { default: "AucoReactivate" };
      if (name === "./centro/analyst-center") return { AnalystAucoDestination: "AnalystAucoDestination", AnalystAucoSurnameReview: "AnalystAucoSurnameReview",
        AnalystAucoPortalEvidence: "AnalystAucoPortalEvidence", AnalystAucoAdministrativeReview: "AnalystAucoAdministrativeReview" };
      if (name === "./approval-operations.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      throw new Error("Unexpected import: " + name);
    },
  });
  async function flush() {
    for (let cycle = 0; cycle < 30; cycle++) {
      if (dirty) { dirty = false; hookIndex = 0; effects = []; tree = loaded.exports.default(props); effects.forEach(effect => effect()); }
      await setImmediate();
      if (!dirty) return tree;
    }
    assert.fail("The signature component did not settle");
  }
  await flush();
  if (openLegacy) button(tree, item.signature.status === "SIGNED" ? "Firma histórica" : "FirmaSeguro").props.onClick();
  await flush();
  return {
    requests, flush, tree: () => tree,
    async choose(tool) {
      const el=button(tree,aucoControl.aucoTools[tool]);
      assert.ok(el && !el.props.disabled,"Herramienta disponible "+tool);
      el.props.onClick();
      return flush();
    },
    async closedElsewhere() {missing=true;poll();await setImmediate();await flush();},
    async select(next) { items.set(next.id, next); props.initialCase = { kind: next.kind, id: next.id }; dirty = true; return flush(); },
    dispose() { slots.forEach(slot => slot?.cleanup?.()); },
  };
}

test("el enlace de Solicitudes abre el borrador AUCO exacto sin cambiar al primer resultado de búsqueda", async () => {
  const jsx = (type, props) => ({ type, props });
  function load(file, dependencies) {
    const { outputText } = ts.transpileModule(readFileSync(new URL("../" + file, import.meta.url), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    });
    const loaded = { exports: {} };
    runInNewContext(outputText, { module: loaded, exports: loaded.exports, require(name) {
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      assert.ok(Object.hasOwn(dependencies, name), name);
      return dependencies[name];
    } });
    return loaded.exports;
  }
  let authorizations = 0;
  const model = load("lib/approval-request-detail-model.ts", { "@/lib/credit-amortization-contract": {} });
  const route = load("app/dashboard/aprobaciones/approval-operation-route.tsx", {
    "next/navigation": { useRouter: () => ({}) }, "./approval-operations": { default: "ApprovalOperations" },
  });
  const page = load("app/dashboard/aprobaciones/firma-seguro/page.tsx", {
    "@/app/dashboard/_components/admin-workspace-topbar": { default: "Topbar" },
    "../approval-dashboard-access": { requireNominalApprovalDashboardAccess: async () => {
      authorizations++;
      return { nombre: "Analista sintético", rolNombre: "ANALISTA_APROBACION" };
    } },
    "../approval-dashboard-shell": { default: "Shell" }, "../approval-operation-route": route,
    "@/lib/approval-request-detail-model": model,
  });
  const searchParams = Promise.resolve(Object.fromEntries(new URLSearchParams("caso=D-7&buscar=0000000")));
  const pageTree = await page.default({ searchParams });
  assert.equal(authorizations, 1);
  const outlet = nodes(pageTree).find(node => node.type === route.default);
  const routeProps = route.default(outlet.props).props;
  assert.equal(routeProps.mode, "signature");
  assert.equal(routeProps.initialQuery, "0000000");
  const item = { ...fixture("PENDING", 7), signature: { provider: "AUCO", rawStatus: "READY", status: "PENDING" } };
  const ui = await workspace({ item, routeProps, openLegacy: false });
  try {
    assert.deepEqual(ui.requests.map(r => [r.method, r.url]), [["GET", "/api/aprobaciones/operativo/draft/7"]]);
    assert.equal(nodes(ui.tree()).some(node => node.type === "AnalystAucoDestination"),false);
    await ui.choose("initial");
    assert.equal(nodes(ui.tree()).find(node => node.type === "AnalystAucoDestination").props.draftId, 7);
    assert.ok(!nodes(ui.tree()).some(node => node.type?.name === "EmptyCreditWorkspace"));
    assert.match(text(ui.tree()), /Listo para validar/);
    assert.equal(button(ui.tree(), "FirmaSeguro"), undefined);
  } finally { ui.dispose(); }
});

test("el borrador AUCO muestra la fase y su panel autorizado sin abrir las acciones de FirmaSeguro", async () => {
  const draft = (id, status, rawStatus) => ({ ...fixture(status, id),
    signature: { status, rawStatus, provider: "AUCO", processUuid: null,
      signedAt: status === "SIGNED" ? "2026-10-17T16:50:00Z" : null } });
  const ui = await workspace({ item: draft(18, "PENDING", "FACE_PENDING"), openLegacy: false });
  const panel = () => nodes(ui.tree()).filter(node => node.type === "AnalystAucoDestination");
  const review = () => nodes(ui.tree()).find(node => node.type === "AnalystAucoSurnameReview");
  const pdf = () => nodes(ui.tree()).find(node => node.type === "a" && node.props.href?.endsWith("/folio-auco"));
  try {
    assert.equal(panel().length, 0, "La recuperación se concentra en la oferta vigente de nuevo intento");
    await ui.choose("capture");
    assert.equal(nodes(ui.tree()).find(node => node.type?.name === "AnalystAucoFaceRestart").props.draftId, 18);
    assert.equal(review(), undefined);
    assert.match(text(ui.tree()), /Validación facial pendiente/);
    assert.equal(button(ui.tree(), "FirmaSeguro"), undefined);
    assert.equal(pdf(), undefined);
    await ui.select(draft(19, "PENDING", "SIGN_PENDING"));
    assert.equal(review(), undefined);
    assert.equal(panel().length, 0);
    assert.match(text(ui.tree()), /Firma pendiente/);
    assert.equal(pdf(), undefined);
    await ui.select(draft(20, "TECHNICAL_ERROR", "REVIEW"));
    await ui.choose("surname");
    assert.equal(review().props.draftId, 20);
    assert.equal(panel().length, 0);
    assert.match(text(ui.tree()), /Requiere revisión/);
    assert.equal(button(ui.tree(), "Consultar estado en FirmaSeguro"), undefined);
    assert.equal(pdf(), undefined);
    review().props.onSent();
    await ui.flush();
    assert.match(text(ui.tree()), /aceptó el envío del folio/);
    assert.equal(ui.requests.at(-1).url, "/api/aprobaciones/operativo/draft/20");
    const refresh = ui.requests.at(-1);
    await ui.select(draft(25, "TECHNICAL_ERROR", "BLOCKED"));
    assert.equal(refresh.signal.aborted, true);
    assert.doesNotMatch(text(ui.tree()), /aceptó el envío del folio/);
    assert.equal(review(), undefined);
    assert.equal(panel().length, 0);
    await ui.select(draft(21, "SIGNED", "SIGNED"));
    assert.equal(review(), undefined);
    assert.match(text(ui.tree()), /Folio firmado/);
    assert.equal(pdf().props.href, "/api/aprobaciones/solicitudes/D-21/folio-auco");
    assert.equal(panel().length, 0);
    assert.equal(button(ui.tree(), "FirmaSeguro"), undefined);
    assert.ok(ui.requests.every(r => r.method === "GET" && r.url.startsWith("/api/aprobaciones/operativo/draft/")));
    await ui.select(fixture("PENDING", 22));
    assert.equal(review(), undefined);
    assert.ok(button(ui.tree(), "FirmaSeguro"));
    assert.equal(pdf(), undefined);
    assert.equal(panel().length, 0);
  } finally { ui.dispose(); }
});

const aucoDraft = (id = 18, rawStatus = "REVIEW") => ({
  ...fixture("TECHNICAL_ERROR", id),
  signature: { provider: "AUCO", processUuid: null, rawStatus,
    status: rawStatus === "SIGNED" ? "SIGNED" : rawStatus === "SIGN_PENDING" ? "PENDING" : "TECHNICAL_ERROR" },
});
const recheck = ui => button(ui.tree(), "Revalidar con AUCO");
const dialog = ui => nodes(ui.tree()).find(n => n.type === "ConfirmDialog" && n.props.open)?.props;
const posts = ui => ui.requests.filter(r => r.method === "POST");

test("un folio por correo conserva su historial y solo permite verificar el PDF sin notificar por WhatsApp", async () => {
  const item = { ...aucoDraft(18,"SIGN_PENDING"), testEmail:true };
  const ui=await workspace({ item,openLegacy:false });
  try {
    assert.ok(button(ui.tree(),"Verificar firma y PDF"));
    assert.equal(recheck(ui),undefined);
    for (const label of Object.values(aucoControl.aucoTools)) assert.equal(button(ui.tree(),label),undefined);
    assert.equal(nodes(ui.tree()).find(n=>n.type==="./auco-history")?.props.draftId,18);
    const state=nodes(ui.tree()).find(n=>n.type?.name==="AucoStatus").props.control;
    assert.equal(state.channel,"EMAIL");
    assert.equal(state.identity,"RECORDED");
    assert.equal(posts(ui).length,0);
  } finally { ui.dispose(); }
});

for (const mode of ["pausada","sin diagnóstico","otra solicitud"]) test("no habilita operaciones de envío con la ficha "+mode, async () => {
  const item=aucoDraft();
  if (mode==="pausada") item.signature.withdrawalPending=true;
  const ui=await workspace({ item,openLegacy:false,diagnostic:row=>
    mode==="sin diagnóstico" ? response({},false) : mockDiagnostic(mode==="otra solicitud"?aucoDraft(20):row) });
  try {
    assert.equal(recheck(ui),undefined);
    for (const label of Object.values(aucoControl.aucoTools)) assert.equal(button(ui.tree(),label),undefined);
    assert.equal(nodes(ui.tree()).find(n=>n.type==="./auco-withdrawal")?.props.draftId,18);
    assert.equal(posts(ui).length,0);
  } finally { ui.dispose(); }
});

test("abre una sola herramienta por expediente y bloquea las demás durante una operación", async () => {
  const ui=await workspace({item:aucoDraft(),openLegacy:false});
  const contact=()=>nodes(ui.tree()).find(n=>n.type==="AnalystAucoAdministrativeReview" && n.props.approvedContact);
  try {
    await ui.choose("contact");
    contact().props.onBusyChange(true);
    await ui.flush();
    assert.equal(recheck(ui).props.disabled,true);
    assert.equal(button(ui.tree(),aucoControl.aucoTools.capture).props.disabled,true);
    assert.equal(nodes(ui.tree()).find(n=>n.type==="./auco-withdrawal")?.props.disabled,true);
    contact().props.onBusyChange(false);
    await ui.flush();
    await ui.choose("capture");
    assert.equal(contact(),undefined);
    assert.ok(nodes(ui.tree()).find(n=>n.type?.name==="AnalystAucoFaceRestart"));
    assert.equal(posts(ui).length,0);
  } finally { ui.dispose(); }
});

test("solo muestra la gestión confirmada y diferencia la consulta de un envío",async()=>{
  const ui=await workspace({item:aucoDraft(),openLegacy:false,preview:sample=>
    response({...sample,status:"APPROVED",contact:"DIFFERENT",tools:["contact"],attempts:3})});
  try {
    assert.match(text(ui.tree()),/Identidad aprobada/);
    assert.match(text(ui.tree()),/3 intentos de captura/);
    assert.match(text(ui.tree()),/WhatsApp diferente/);
    assert.equal(nodes(ui.tree()).some(n=>n.type==="./auco-capture-viewer"),false);
    assert.equal(recheck(ui),undefined);
    assert.equal(nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.hasAction,true);
    assert.ok(button(ui.tree(),aucoControl.aucoTools.contact));
    for (const key of ["surname","manual","capture","portal"]) assert.equal(button(ui.tree(),aucoControl.aucoTools[key]),undefined);
    assert.equal(posts(ui).length,0);
  } finally {ui.dispose();}
});

test("una aprobación tiene prioridad sobre el aviso genérico de captura y no se envía al abrir",async()=>{
  const ui=await workspace({item:aucoDraft(),openLegacy:false,preview:sample=>
    response({...sample,status:"APPROVED",tools:[],contact:"MATCH",reason:"Esta solicitud no admite una nueva captura."})});
  try {
    assert.ok(recheck(ui));
    assert.match(nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.liveHint,/Si coinciden, AUCO enviará el folio/);
    assert.equal(posts(ui).length,0);
  } finally {ui.dispose();}
});

test("distingue el segundo consumo de editar el contacto y no ofrece imágenes sin capturas",async()=>{
  const ui=await workspace({item:aucoDraft(18,"FACE_PENDING"),openLegacy:false,preview:sample=>
    response({...sample,tools:["capture"],alternate:true,attempts:0})});
  try {
    assert.ok(button(ui.tree(),"Nueva validación o cambio de WhatsApp"));
    assert.equal(recheck(ui),undefined);
    assert.equal(nodes(ui.tree()).some(n=>n.type==="./auco-capture-viewer"),false);
    assert.match(nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.liveHint,/segundo y último/);
    assert.equal(posts(ui).length,0);
  } finally {ui.dispose();}
});

for (const invalid of [{draftId:19},{revision:7},{status:"REJECT_PRIVATE"},{tools:["foo"]},{reason:"http://private"},null]) {
  test("no monta opciones ante una respuesta inválida o de otra revisión "+JSON.stringify(invalid),async()=>{
    const ui=await workspace({item:aucoDraft(),openLegacy:false,preview:sample=>invalid ? response({...sample,...invalid}) : response(null,false)});
    try {
      assert.match(text(ui.tree()),/No se pudo confirmar el estado actual/);
      for (const label of Object.values(aucoControl.aucoTools)) assert.equal(button(ui.tree(),label),undefined);
      assert.equal(posts(ui).length,0);
    } finally {ui.dispose();}
  });
}

test("descarta una respuesta tardía al cambiar de expediente sin enviar ni transferir acciones",async()=>{
  let release,first;
  const ui=await workspace({item:aucoDraft(),openLegacy:false,preview:(sample,options)=>{
    if (sample.draftId!==18) return response({...sample,tools:[],status:"FINISH"});
    first=options.signal;
    return new Promise(resolve=>{release=()=>resolve(response({...sample,tools:["capture"]}));});
  }});
  try {
    await ui.select(aucoDraft(19,"SIGN_PENDING"));
    assert.ok(first.aborted);
    release();
    await ui.flush();
    assert.match(text(ui.tree()),/Folio finalizado/);
    assert.equal(button(ui.tree(),aucoControl.aucoTools.capture),undefined);
    assert.equal(posts(ui).length,0);
  } finally {ui.dispose();}
});

test("un desistimiento incierto suspende la recuperación hasta comprobar el cierre de la misma solicitud",async()=>{
  const ui=await workspace({item:aucoDraft(),openLegacy:false});
  const withdrawal=()=>nodes(ui.tree()).find(n=>n.type==="./auco-withdrawal").props;
  try {
    await ui.choose("contact");
    withdrawal().onHoldChange(18);
    await ui.flush();
    assert.equal(recheck(ui),undefined);
    assert.equal(button(ui.tree(),aucoControl.aucoTools.contact),undefined);
    assert.equal(withdrawal().disabled,false);
    withdrawal().onHoldChange(null);
    await ui.flush();
    assert.ok(recheck(ui));
    assert.equal(posts(ui).length,0);
  } finally {ui.dispose();}
});

test("un aviso de contacto anterior no desplaza una revisión de evidencia que acaba de llegar", async () => {
  let updated=false;
  const ui=await workspace({item:aucoDraft(),openLegacy:false,diagnostic:async row=>{
    const data=await mockDiagnostic(row).json();
    return response(updated ? {...data,code:"PRIOR_EVIDENCE_REVIEW",action:"support"} : data);
  },sync:()=>{
    updated=true;
    return response({state:"REVIEW",code:"AUCO_FACE_CONTACT_MISMATCH",message:"Contacto por verificar."});
  }});
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    const data=nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.data;
    assert.equal(data.code,"PRIOR_EVIDENCE_REVIEW");
    assert.equal(button(ui.tree(),aucoControl.aucoTools.contact),undefined);
    assert.equal(posts(ui).length,1);
  } finally { ui.dispose(); }
});

test("AUCO distingue validación, firma y cierre y descarta la confirmación al cambiar de solicitud", async () => {
  const ui = await workspace({ item: aucoDraft(), openLegacy: false });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    assert.match(dialog(ui).description, /SOL-18.*validación facial.*aún no se ha enviado.*WhatsApp.*firmado.*sin reenviarlo/);
    dialog(ui).onCancel();
    await ui.flush();
    assert.equal(dialog(ui), undefined);
    recheck(ui).props.onClick();
    await ui.flush();
    const previous = dialog(ui);
    await ui.select(aucoDraft(19));
    assert.equal(dialog(ui), undefined);
    previous.onConfirm();
    await ui.flush();
    await ui.select(aucoDraft(20, "BLOCKED"));
    assert.ok(recheck(ui));
    await ui.select(aucoDraft(21, "SIGN_PENDING"));
    assert.ok(button(ui.tree(), "Verificar firma y PDF"));
    await ui.choose("remind");
    assert.ok(nodes(ui.tree()).some(n => n.type?.name === "AnalystAucoFaceRestart" && n.props.signature));
    for (const item of [aucoDraft(22, "SIGNED"), aucoDraft(25, "SIGN_RESERVED"),
      { ...aucoDraft(23), kind: "CREDIT" }, fixture()]) {
      await ui.select(item);
      assert.equal(recheck(ui), undefined);
    }
    assert.equal(posts(ui).length, 0);
  } finally { ui.dispose(); }
});

test("el sondeo retira opciones obsoletas si el borrador dejó de estar abierto", async () => {
  const ui = await workspace({ item:aucoDraft(), openLegacy:false });
  try {
    assert.ok(recheck(ui));
    await ui.closedElsewhere();
    assert.equal(recheck(ui),undefined);
    assert.match(text(ui.tree()), /Consulta su estado en Solicitudes/);
    assert.equal(posts(ui).length,0);
  } finally { ui.dispose(); }
});

test("AUCO solo permite verificar el folio cuando ya se notificó la firma", async () => {
  const item = aucoDraft();
  Object.assign(item.signature, {aucoStage:"SIGNATURE", aucoIssue:"VERIFY_PDF"});
  const ui = await workspace({ item, openLegacy:false });
  try {
    assert.ok(button(ui.tree(), "Verificar firma y PDF"));
    assert.equal(nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.data.code,"VERIFY_EXISTING_PDF");
    assert.equal(nodes(ui.tree()).some(n => n.type?.name === "AnalystAucoFaceRestart" || n.type==="AnalystAucoSurnameReview"), false);
  } finally { ui.dispose(); }
});

test("la revisión manual ofrece revalidar antes de pedir fotos y confirma el posible envío al mismo WhatsApp", async () => {
  const item = aucoDraft();
  Object.assign(item.signature, { aucoStage: "FACE", aucoIssue: "MANUAL_FACE" });
  const ui = await workspace({ item, openLegacy: false, sync: ({ items }) => {
    items.set(item.id, aucoDraft(item.id, "SIGN_PENDING"));
    return response({ state: "SIGN_PENDING", message: "AUCO recibió el folio." });
  } });
  try {
    assert.match(text(ui.tree()), /Identidad validada manualmente/);
    assert.match(text(ui.tree()), /Revalidar con AUCO/);
    assert.doesNotMatch(text(ui.tree()), /aprobada|nuevas fotos|«Validado»/i);
    assert.equal(button(ui.tree(), "Verificar firma y PDF"), undefined);
    assert.ok(!nodes(ui.tree()).some(node => node.type === "AnalystAucoSurnameReview" ||
      node.type === "AnalystAucoDestination" || node.type?.name === "AnalystAucoFaceRestart"));
    recheck(ui).props.onClick();
    await ui.flush();
    assert.match(dialog(ui).description, /revisión manual.*SOL-18.*Cliente 18.*único folio al mismo WhatsApp autorizado.*no se reenviará/);
    assert.equal(posts(ui).length, 0);
    dialog(ui).onConfirm();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.deepEqual(posts(ui).map(r => [r.url, JSON.parse(r.body)]), [["/api/aprobaciones/centro/auco/18/revalidar", { confirm: true }]]);
    assert.match(text(ui.tree()), /Firma pendiente/);
    assert.equal(recheck(ui), undefined);
    assert.ok(button(ui.tree(), "Verificar firma y PDF"));
  } finally { ui.dispose(); }
});

test("la revalidación manual sin evidencias suficientes conserva las opciones de captura solo para la ficha consultada", async () => {
  const item = aucoDraft();
  Object.assign(item.signature, { aucoStage: "FACE", aucoIssue: "MANUAL_FACE" });
  const ui = await workspace({ item, openLegacy: false, sync: () => response({
    state: "REVIEW", message: "Faltan evidencias de la validación."
  }) });
  const retry = () => nodes(ui.tree()).find(node => node.type?.name === "AnalystAucoFaceRestart");
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.match(text(ui.tree()), /Faltan evidencias/);
    await ui.choose("capture");
    assert.equal(retry().props.draftId, item.id);
    assert.equal(retry().props.signature, false);
    await ui.select({ ...aucoDraft(19), signature: { ...item.signature } });
    assert.equal(retry(), undefined);
    await ui.select(item);
    assert.equal(retry(), undefined);
    assert.equal(posts(ui).length, 1);
  } finally { ui.dispose(); }
});

test("una aprobación con WhatsApp distinto muestra el diagnóstico accionable y renueva las ofertas de solo lectura", async () => {
  const message = "AUCO reporta un WhatsApp distinto al autorizado. Administración Central debe confirmar el contacto aprobado.";
  const ui = await workspace({ item: aucoDraft(), openLegacy: false, sync: () => response({
    state: "REVIEW", code: "AUCO_FACE_CONTACT_MISMATCH", message,
  }) });
  const contact = () => nodes(ui.tree()).find(n => n.type === "AnalystAucoAdministrativeReview" && n.props.approvedContact);
  const diagnosis = () => nodes(ui.tree()).find(n => n.type?.name === "AucoCaseDiagnostic");
  try {
    assert.equal(contact(),undefined);
    await ui.choose("contact");
    assert.equal(contact().props.contactMismatch,false);
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.equal(posts(ui).length, 1);
    assert.equal(contact(),undefined);
    assert.equal(button(ui.tree(),aucoControl.aucoTools.capture),undefined);
    await ui.choose("contact");
    assert.equal(contact().props.draftId, 18);
    assert.equal(contact().props.contactMismatch, true);
    assert.equal(diagnosis().props.data.code, "AUCO_FACE_CONTACT_MISMATCH");
    assert.equal(diagnosis().props.data.action, "support");
    assert.equal(diagnosis().props.data.detail, message);
    assert.match(text(ui.tree()), /Administración Central debe confirmar el contacto aprobado/);
    assert.equal(recheck(ui).props.variant, "secondary");
    await ui.select(aucoDraft(19));
    assert.equal(diagnosis().props.data.code,"FACE_REVIEW");
    assert.equal(contact(),undefined);
    await ui.choose("contact");
    assert.equal(contact().props.draftId, 19);
    assert.equal(posts(ui).length, 1);
  } finally { ui.dispose(); }
});

test("la revisión manual con un folio existente solo ofrece verificar la firma y el PDF", async () => {
  const item = aucoDraft();
  Object.assign(item.signature, { aucoStage: "SIGNATURE", aucoIssue: "MANUAL_FACE" });
  const ui = await workspace({ item, openLegacy: false });
  try {
    assert.equal(nodes(ui.tree()).find(n=>n.type?.name==="AucoCaseDiagnostic").props.data.code,"MANUAL_FACE");
    assert.equal(recheck(ui), undefined);
    assert.ok(!nodes(ui.tree()).some(node => node.type?.name === "AnalystAucoFaceRestart"));
    button(ui.tree(), "Verificar firma y PDF").props.onClick();
    await ui.flush();
    assert.match(dialog(ui).description, /No se enviará otro folio/);
    assert.equal(posts(ui).length, 0);
  } finally { ui.dispose(); }
});

test("una invalidación confirmada retira las acciones de reenvío y cierra el panel", async () => {
  const item = aucoDraft();
  item.signature.aucoIssue="INVALIDATION";
  const ui = await workspace({ item, openLegacy:false, sync: () => response({
    state:"BLOCKED",identityRejected:true,message:"La solicitud quedó rechazada."
  }) });
  try {
    assert.equal(nodes(ui.tree()).some(n => n.type?.name === "AnalystAucoFaceRestart"), false);
    assert.ok(button(ui.tree(), aucoControl.aucoTools.capture));
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.match(text(ui.tree()), /La solicitud quedó rechazada/);
    assert.equal(recheck(ui), undefined);
    assert.equal(button(ui.tree(), aucoControl.aucoTools.capture), undefined);
    assert.equal(posts(ui).length, 1);
  } finally { ui.dispose(); }
});

test("Gestionar firma comprueba solo la oferta administrativa en alertas faciales sin folio", async () => {
  const withIssue = (id, rawStatus, aucoIssue, aucoStage = "FACE") => {
    const item = aucoDraft(id, rawStatus);
    Object.assign(item.signature, { aucoStage, aucoIssue });
    return item;
  };
  const ui = await workspace({ item: withIssue(18, "REVIEW", "ALERT"), openLegacy: false });
  const retry = () => nodes(ui.tree()).find(node => node.type?.name === "AnalystAucoFaceRestart");
  try {
    await ui.choose("capture");
    assert.equal(retry().props.centralReviewOnly, true);
    assert.equal(retry().props.signature, false);
    await ui.select(withIssue(19, "BLOCKED", "ALERT"));
    await ui.choose("capture");
    assert.equal(retry().props.centralReviewOnly, true);
    assert.equal(retry().props.draftId, 19);
    await ui.select(withIssue(20, "REVIEW", "INVALIDATION"));
    assert.equal(retry(), undefined);
    await ui.choose("capture");
    assert.equal(retry().props.centralReviewOnly, true);
    assert.equal(retry().props.draftId, 20);
    await ui.select(withIssue(21, "REVIEW", "ALERT", "SIGNATURE"));
    assert.equal(retry(), undefined);
    await ui.select(withIssue(22, "REVIEW", "CAPTURE_BLOCK"));
    await ui.choose("capture");
    assert.equal(retry().props.centralReviewOnly, false);
    assert.equal(posts(ui).length, 0);
  } finally { ui.dispose(); }
});

for (const state of ["SIGN_PENDING", "SIGNED", "REVIEW"]) test("AUCO revalida una sola vez y vuelve a leer " + state, async () => {
  let release;
  const ui = await workspace({ item: aucoDraft(), openLegacy: false, sync: ({ items }) => {
    items.set(18, aucoDraft(18, state));
    return new Promise(resolve => { release = resolve; });
  } });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    assert.equal(posts(ui).length, 0);
    dialog(ui).onConfirm();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.equal(dialog(ui).busy, true);
    assert.equal(recheck(ui).props.disabled, true);
    assert.equal(posts(ui).length, 1);
    assert.equal(posts(ui)[0].url, "/api/aprobaciones/centro/auco/18/revalidar");
    assert.deepEqual(JSON.parse(posts(ui)[0].body), { confirm: true });
    release(response({ state, message: "Resultado de AUCO" }));
    await ui.flush();
    assert.equal(dialog(ui), undefined);
    assert.equal(ui.requests.at(-1).url, "/api/aprobaciones/operativo/draft/18");
    assert.equal(ui.requests.at(-1).method, "GET");
    assert.equal(posts(ui).length, 1);
    assert.match(text(ui.tree()), state === "SIGNED" ? /Folio firmado/ : state === "REVIEW" ? /Requiere revisión/ : /Firma pendiente/);
    assert.equal(!!button(ui.tree(),aucoControl.aucoTools.surname),state==="REVIEW");
    assert.equal(nodes(ui.tree()).some(n => n.type === "AnalystAucoSurnameReview"),false);
    assert.match(text(ui.tree()), /Resultado de AUCO/);
  } finally { ui.dispose(); }
});

test("AUCO ignora una revalidación tardía y no consulta ni modifica el siguiente expediente", async () => {
  let release;
  const ui = await workspace({ item: aucoDraft(), openLegacy: false, sync: () => new Promise(resolve => { release = resolve; }) });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    await ui.select(aucoDraft(19));
    assert.equal(posts(ui)[0].signal.aborted, true);
    release(response({ state: "SIGNED", message: "Respuesta tardía" }));
    await ui.flush();
    assert.equal(ui.requests.at(-1).url, "/api/aprobaciones/operativo/draft/19");
    assert.doesNotMatch(text(ui.tree()), /Respuesta tardía|Folio firmado/);
    assert.equal(dialog(ui), undefined);
    assert.equal(recheck(ui).props.disabled, false);
  } finally { ui.dispose(); }
});

test("AUCO no muestra una firma confirmada si el detalle devuelto corresponde a otra solicitud", async () => {
  const ui = await workspace({ item: aucoDraft(), openLegacy: false, sync: ({ items }) => {
    items.set(18, aucoDraft(19, "SIGNED"));
    return response({ state: "SIGNED", message: "Firma confirmada" });
  } });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.doesNotMatch(text(ui.tree()), /Firma confirmada|Folio firmado/);
    assert.match(text(ui.tree()), /No repitas el envío/);
    assert.equal(posts(ui).length, 1);
    assert.ok(!nodes(ui.tree()).some(n => n.props.href?.endsWith("/folio-auco")));
  } finally { ui.dispose(); }
});

test("un resultado incierto de AUCO permite consultar la ficha sin repetir el envío", async () => {
  const ui = await workspace({ item: aucoDraft(), openLegacy: false, sync: () => { throw Error("network"); } });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.match(text(ui.tree()), /No repitas el envío/);
    assert.equal(recheck(ui), undefined);
    button(ui.tree(), "Consultar solicitud").props.onClick();
    await ui.flush();
    assert.equal(posts(ui).length, 1);
    assert.equal(ui.requests.at(-1).method, "GET");
    assert.equal(ui.requests.at(-1).url, "/api/aprobaciones/operativo/draft/18");
  } finally { ui.dispose(); }
});

test("AUCO conserva la revisión manual si el servidor rechaza la revalidación", async () => {
  const ui = await workspace({ item: aucoDraft(), openLegacy: false,
    sync: () => ({ ...response({ error: "La solicitud cambió" }, false), status: 409 }) });
  try {
    recheck(ui).props.onClick();
    await ui.flush();
    dialog(ui).onConfirm();
    await ui.flush();
    assert.match(text(ui.tree()), /La solicitud cambió/);
    await ui.choose("surname");
    assert.ok(nodes(ui.tree()).some(n => n.type === "AnalystAucoSurnameReview"));
    assert.equal(posts(ui).length, 1);
  } finally { ui.dispose(); }
});

test("Gestionar firma aísla el crédito AUCO y retira la acción al seleccionar otro expediente", async () => {
  const item = { ...fixture("SIGNED"), kind: "CREDIT", signature: { status: "SIGNED", provider: "AUCO" } };
  const ui = await workspace({ item, openLegacy: false });
  try {
    assert.equal(button(ui.tree(), "FirmaSeguro"), undefined);
    assert.equal(nodes(ui.tree()).find(node => node.type === "AucoCreditReissue").props.creditId, item.id);
    assert.equal(nodes(ui.tree()).find(node => node.type === "AnalystAucoSurnameReview"), undefined);
    await ui.select(fixture("SIGNED", 78));
    assert.equal(nodes(ui.tree()).find(node => node.type === "AucoCreditReissue"), undefined);
    assert.ok(button(ui.tree(), "Firma histórica"));
    assert.equal(button(ui.tree(), "FirmaSeguro"), undefined);
    assert.ok(ui.requests.every(request => request.method === "GET"));
  } finally { ui.dispose(); }
});

for (const kind of ["DRAFT", "CREDIT"]) test(`firma histórica en ${kind} conserva el contrato sin activar envíos de AUCO`, async () => {
  const item = { ...fixture("SIGNED"), kind };
  item.signature.provider = "FIRMA_SEGURO";
  const ui = await workspace({ item, openLegacy: false });
  try {
    button(ui.tree(), "Firma histórica").props.onClick();
    await ui.flush();
    const panel = nodes(ui.tree()).find(node => node.props?.id === "approval-signature-panel");
    assert.match(text(panel), /Firma histórica\s+Firmada/);
    assert.match(text(panel), /proveedor anterior/);
    assert.doesNotMatch(text(panel), /AUCO|FirmaSeguro|Veriff|Enviar firma|Reenviar firma/i);
    assert.ok(!nodes(ui.tree()).some(node => ["AnalystAucoDestination", "AucoCreditReissue"].includes(node.type)));
    assert.ok(ui.requests.every(request => request.method === "GET"));
  } finally { ui.dispose(); }
});

for (const kind of ["DRAFT", "CREDIT"]) for (const status of ["PENDING", "TECHNICAL_ERROR"])
  test(`consulta manual recupera el mismo contrato ${kind} ${status} sin reenviarlo`, async () => {
  const item = { ...fixture(status), kind };
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const view = await workspace({ item, sync: () => pending });
  try {
    assert.equal(view.requests.filter(request => request.method === "POST").length, 0,
      "abrir el panel solo consulta la ficha local");
    const consult = button(view.tree(), "Consultar estado en FirmaSeguro");
    assert.ok(consult, "el estado técnico conserva una salida para consultar al proveedor");
    consult.props.onClick();
    consult.props.onClick();
    await view.flush();
    const posts = view.requests.filter(request => request.method === "POST");
    assert.equal(posts.length, 1, "el doble clic no consulta dos veces");
    assert.equal(posts[0].url, "/api/aprobaciones/operativo/" + kind.toLowerCase() + "/18/firma/actualizar");
    assert.deepEqual(JSON.parse(posts[0].body), { expectedProcessUuid: "process-18" });
    assert.equal(button(view.tree(), "Consultando estado...").props.disabled, true);
    assert.equal(button(view.tree(), "Consultando estado...").props["aria-busy"], true);
    release(response({ ok: true, message: "Firma confirmada. Documento sincronizado.",
      item: { ...item, signature: { ...item.signature, status: "SIGNED", signedAt: "2026-10-17T16:50:00Z" } } }));
    await view.flush();
    assert.match(text(view.tree()), /Firma confirmada\. Documento sincronizado\./);
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Firmada"));
    assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro"), undefined);
    assert.ok(view.requests.every(request => request.method === "GET" || request.url.endsWith("/firma/actualizar")),
      "la recuperación nunca crea ni reenvía otro proceso de firma");
  } finally { view.dispose(); }
});

test("una consulta fallida conserva el crédito, el contacto y el estado anterior", async () => {
  const view = await workspace({ sync: async () => response({ ok: false, error: "FirmaSeguro no está disponible" }, false) });
  try {
    button(view.tree(), "Consultar estado en FirmaSeguro").props.onClick();
    await view.flush();
    assert.match(text(view.tree()), /FirmaSeguro no está disponible/);
    assert.ok(nodes(view.tree()).some(node => node.props?.role === "alert"));
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Error técnico: requiere revisión"));
    assert.equal(nodes(view.tree()).find(node => node.props?.id === "approval-signature-phone").props.value, "3114921873");
    assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro").props.disabled, false);
  } finally { view.dispose(); }
});

test("consultar no marca firmada una respuesta que continúa pendiente", async () => {
  const item = fixture("PENDING");
  const view = await workspace({ item, sync: async () => response({ ok: true, item }) });
  try {
    button(view.tree(), "Consultar estado en FirmaSeguro").props.onClick();
    await view.flush();
    assert.match(text(view.tree()), /sigue pendiente de firma/);
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Pendiente de firma"));
    assert.ok(button(view.tree(), "Consultar estado en FirmaSeguro"));
  } finally { view.dispose(); }
});

test("no aplica una respuesta correspondiente a otro proceso", async () => {
  const item = fixture();
  const view = await workspace({ item, sync: async () => response({ ok: true,
    item: { ...item, signature: { ...item.signature, status: "SIGNED", processUuid: "other-process" } } }) });
  try {
    button(view.tree(), "Consultar estado en FirmaSeguro").props.onClick();
    await view.flush();
    assert.match(text(view.tree()), /La firma vigente cambió/);
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Error técnico: requiere revisión"));
    assert.ok(button(view.tree(), "Consultar estado en FirmaSeguro"));
  } finally { view.dispose(); }
});

test("cambiar la solicitud descarta la respuesta tardía del proceso anterior", async () => {
  const item = fixture();
  let release;
  const view = await workspace({ item, sync: () => new Promise(resolve => { release = resolve; }) });
  try {
    button(view.tree(), "Consultar estado en FirmaSeguro").props.onClick();
    await view.flush();
    const request = view.requests.find(request => request.method === "POST");
    const next = fixture("PENDING", 24);
    await view.select(next);
    assert.equal(request.signal.aborted, true);
    release(response({ ok: true, message: "Mensaje tardío del crédito anterior",
      item: { ...item, signature: { ...item.signature, status: "SIGNED" } } }));
    await view.flush();
    assert.doesNotMatch(text(view.tree()), /Mensaje tardío del crédito anterior/);
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Pendiente de firma"));
    assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro").props.disabled, false);
  } finally { view.dispose(); }
});

for (const status of ["NOT_SENT", "SIGNED"]) test(`no ofrece recuperación manual cuando la firma está ${status}`, async () => {
  const item = fixture(status);
  if (status === "NOT_SENT") item.signature.processUuid = null;
  const view = await workspace({ item, sync: () => assert.fail("No debe consultar el proveedor") });
  try { assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro"), undefined); }
  finally { view.dispose(); }
});

test("sin identificador de proceso no ofrece una consulta ni instrucciones imposibles", async () => {
  const item = fixture();
  item.signature.processUuid = null;
  const view = await workspace({ item, sync: () => assert.fail("No debe consultar el proveedor") });
  try {
    assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro"), undefined);
    assert.doesNotMatch(text(view.tree()), /Consulta el estado en FirmaSeguro/);
  } finally { view.dispose(); }
});

test("el crédito conserva el aviso específico si FirmaSeguro terminó la firma pero falta recuperar el PDF", async () => {
  const item = { ...fixture(), kind: "CREDIT" };
  const message = "FirmaSeguro reporta la firma completada, pero todavía no está disponible su PDF firmado. No se creó ni reenvió otra firma.";
  const view = await workspace({ item, sync: async () => response({ ok: true, item, message }) });
  try {
    button(view.tree(), "Consultar estado en FirmaSeguro").props.onClick();
    await view.flush();
    assert.ok(nodes(view.tree()).some(node => node.props?.role === "alert" && node.props.children === message));
    assert.ok(nodes(view.tree()).some(node => node.type === components.StatusPill && node.props.children === "Error técnico: requiere revisión"));
    assert.equal(button(view.tree(), "Consultar estado en FirmaSeguro").props.disabled, false);
  } finally { view.dispose(); }
});
