import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {setImmediate} from "node:timers/promises";
import test from "node:test";
import ts from "typescript";

const source=readFileSync(new URL("../app/dashboard/aprobaciones/auco-capture-viewer.tsx",import.meta.url),"utf8");
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const node=(type,props)=>({type,props});
const nodes=value=>Array.isArray(value)?value.flatMap(nodes):value&&typeof value==="object"?[value,...nodes(value.props?.children)]:[];
const text=value=>Array.isArray(value)?value.map(text).join(" "):typeof value==="string"?value:value&&typeof value==="object"?text(value.props?.children):"";
function harness(manifest,status=200){
  const slots=[],calls=[];let cursor=0,tree;
  const hooks={useState(initial){const index=cursor++;slots[index]??={value:initial};return[slots[index].value,update=>{
    slots[index].value=typeof update==="function"?update(slots[index].value):update; }];},
    useRef(initial){const index=cursor++;slots[index]??={current:initial};return slots[index];}, useEffect(){cursor++;}};
  const mod={exports:{}};
  runInNewContext(compiled,{module:mod,exports:mod.exports,AbortController,AbortSignal,Date,Set,
    fetch:async(url,options)=>{calls.push({url,options});return {ok:status===200,status,json:async()=>manifest};},
    require(name){if(name==="react")return hooks;if(name==="react/jsx-runtime")return{jsx:node,jsxs:node,Fragment:"fragment"};
      if(name==="@/app/_components/finser-ui")return{Button:"button",StatusPill:"tag"};throw Error(name);}});
  function render(){cursor=0;tree=mod.exports.default({draftId:42});}
  const button=label=>nodes(tree).find(entry=>entry.type==="button"&&text(entry.props.children)===label);
  async function open(){render();button("Ver capturas de AUCO").props.onClick();await setImmediate();await setImmediate();render();}
  return {open,render,button,calls,contents:()=>text(tree),images:()=>nodes(tree).filter(item=>item.type==="img")};
}
const href=`/api/aprobaciones/centro/auco/42/capturas/1/front?proof=${Date.now()+100000}.${"a".repeat(64)}`;
const attempt={number:1,date:"2026-12-26T18:00:00.000Z",outcome:"FAILED",similarity:84.43,errorCodes:["error_identification_not_document"],signalCodes:["ALERT_DEVICE"],images:[{role:"front",href}]};

test("las fotos solo se solicitan al abrir el visor y se muestran por intento con rutas privadas",async()=>{
  const view=harness({available:true,status:"VALIDATED",attempts:[attempt]});
  view.render();assert.equal(view.calls.length,0);
  await view.open();assert.equal(view.calls.length,1);
  assert.equal(view.calls[0].options.cache,"no-store");
  assert.match(view.contents(),/Validado manualmente/);
  assert.match(view.contents(),/Dispositivo usado por varias personas/);
  assert.equal(view.images().length,1);assert.equal(view.images()[0].props.src,href);
  assert.equal(view.images()[0].props.referrerPolicy,"no-referrer");
  view.button("Cerrar").props.onClick();view.render();assert.equal(view.images().length,0);
});

test("el visor rechaza rutas externas y respeta la denegación de acceso nominal",async()=>{
  for(const url of ["https://example.invalid/photo.jpg",href.replace("/42/","/99/")]){
    const view=harness({available:true,status:"BLOCKED",attempts:[{...attempt,images:[{role:"front",href:url}]}]});
    await view.open();assert.equal(view.images().length,0);
  }
  const denied=harness(null,403);await denied.open();assert.equal(denied.images().length,0);
  assert.match(denied.contents(),/Administración Central/);
});
