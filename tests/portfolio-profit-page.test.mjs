import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { load, nodes, ui } from "./cartera-ui-harness.mjs";
const root=fileURLToPath(new URL("../",import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{"@":root}});
const modules=Object.fromEntries(await Promise.all(["portfolio-profit","portfolio-collections","credit-capital","credit-payment-plan","credit-outstanding-balance","credit-informative-balance","ally-payments-core","credit-factory","cartera-access","cartera-due-days","cartera-export","credit-display-number"].map(async n=>[`@/lib/${n}`,await jiti.import(`../lib/${n}.ts`)])));
const source=readFileSync(new URL("../app/dashboard/cartera/page.tsx",import.meta.url),"utf8");
const output=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const now=new Date("2026-09-26T17:00:00Z");
class FixedDate extends Date { constructor(...args){super(...(args.length?args:[now]));} }
const allies=[{id:1,nombre:"Aliado uno",codigo:"UNO",redescuentoPorcentaje:10,redescuentoAndroidPorcentaje:10,redescuentoIphonePorcentaje:10},{id:2,nombre:"Aliado dos",codigo:"DOS",redescuentoPorcentaje:10,redescuentoAndroidPorcentaje:10,redescuentoIphonePorcentaje:10}];
const styles = new Proxy({}, { get: (_, name) => String(name) });
const Link = ({ children, href, ...props }) => {
 delete props.prefetch;
 return jsxRuntime.jsx("a", { ...props, href, children });
};
const Icon = () => jsxRuntime.jsx("svg", {});
const portfolioTabsModule = load("../app/dashboard/cartera/portfolio-tabs.tsx", {
 "@/app/_components/finser-ui": ui, "./cartera.module.css": { default: styles },
});
const PortfolioTabs = portfolioTabsModule.default;
const fianzaSelection = load("../app/dashboard/cartera/fianza-selection.tsx", {
 "@/app/_components/finser-ui": ui, "next/link": { default: Link },
 "@/lib/fianzas-simulation": load("../lib/fianzas-simulation.ts"),
});
const PortfolioProfitBreakdown = load("../app/dashboard/cartera/portfolio-profit-breakdown.tsx", {
 "@/app/_components/finser-ui": ui,
 "./cartera.module.css": { default: styles },
}).default;
const PortfolioCollectionBreakdown = load("../app/dashboard/cartera/portfolio-collection-breakdown.tsx", {
 "@/app/_components/finser-ui": ui, "./cartera.module.css": { default: styles },
 "@/lib/credit-informative-balance": modules["@/lib/credit-informative-balance"],
}).default;
const PortfolioCollections = load("../app/dashboard/cartera/portfolio-collections.tsx", {
 "@/app/_components/finser-ui": ui, "./portfolio-collections.module.css": { default: styles },
 "lucide-react": new Proxy({}, { get: () => Icon }),
 "./push-massive-panel": { default: () => jsxRuntime.jsx("section", { children: "PUSH_DE_PRUEBA" }) },
 "./cuotavencida-whatsapp-button": { default: ({ campaign }) => jsxRuntime.jsx("button", { children: campaign === "bloqueo" ? "BLOQUEO_DE_PRUEBA" : "WHATSAPP_DE_PRUEBA" }) },
}).default;
const FinserNavigation = load("../app/dashboard/_components/finser-navigation.tsx", {
 "@/lib/roles": await jiti.import("../lib/roles.ts"),
 "next/link": { default: Link },
 "lucide-react": new Proxy({}, { get: () => Icon }),
 "@/app/_components/finser-brand": { default: () => jsxRuntime.jsx("span", { children: "FINSER PAY" }) },
 "./central-dashboard-menu": { default: ({ children, label }) => jsxRuntime.jsxs("details", { children: [jsxRuntime.jsx("summary", { children: label }), children] }) },
 "./logout-button": { default: () => jsxRuntime.jsx("button", { children: "Cerrar sesión" }) },
 "./attention-notifications": { AttentionNotificationBell: () => null },
 "./finser-navigation.module.css": { default: styles },
}).default;
function credit(id,{paid=false,historical=false,late=false,ally=1,platform="IPHONE",annulled=false}={}){
 const capital=historical?1_000_000:2_000_000,total=capital*1.2;
 return {id,folio:`QA-${id}`,clienteNombre:`Cliente ${id}`,clienteDocumento:String(id),estado:annulled?"ANULADO":"ACTIVO",referenciaEquipo:`Equipo ${id}`,equipoMarca:platform==="IPHONE"?"Apple":"Samsung",contratoSnapshot:{equipo:{plataforma:platform}},cuotaInicial:0,saldoBaseFinanciado:capital,valorEquipoTotal:capital,valorFianza:0,valorInteres:capital*.2,montoCredito:total,valorCuota:total,plazoMeses:1,frecuenciaPago:"MENSUAL",fechaPrimerPago:late?"2026-09-01":"2026-10-26",fechaProximoPago:late?"2026-09-01":"2026-10-26",pazYSalvoEmitidoAt:paid?now:null,abonos:paid?[{valor:total,fechaAbono:now}]:historical?[]:[{valor:200_000,fechaAbono:now}],sede:{nombre:"Sede",aliado:allies[ally-1]},liquidacionAliadoCredito:historical?null:{valorPagar:paid?1_700_000:1_800_000,valorIntermediacion:paid?300_000:200_000,estado:"PAGADO",liquidacion:{estado:"PAGADA",saldoNeto:100}},vendedor:null};
}
async function render({rows,params={},central=true,ownAlly=1,warranties=[],claimRegistry=false,host="127.0.0.1:3000"}={}){
 const calls={};const captured={};let navigation;
 const fits=(row,where)=>!where||(!where.sede||row.sede.aliado.id===where.sede.aliadoId)&&(!where.id||where.id.in.includes(row.id))&&(!where.AND||where.AND.every(w=>fits(row,w)));
 const project=(row,select)=>Object.fromEntries(Object.entries(select).filter(([,field])=>Boolean(field)).map(([key,field])=>{
  const value=row[key];
  return [key,field===true||value==null?value:Array.isArray(value)?value.map(item=>project(item,field.select)):project(value,field.select)];
 }));
 const prisma={aliado:{findMany:async()=>central?allies:allies.filter(x=>x.id===ownAlly)},credito:{findMany:async args=>{
  if(args.select?.abonos)calls.credit=args;
  return rows.filter(r=>fits(r,args.where)).map(row=>args.select?project(row,args.select):row);
 }},gastoCartera:{findMany:async args=>{calls.expense=args;return [{valor:100_000}];}}};
 const deps={
  ...modules, "react/jsx-runtime":jsxRuntime, "next/link":{default:Link},
  "next/navigation":{redirect:()=>{throw Error("redirect");}}, "lucide-react":new Proxy({},{get:()=>Icon}),
  "next/headers":{headers:async()=>new Headers({host})},
  "@/lib/fianza-registry-http":{localClaimsAppEnabled:(h)=>claimRegistry&&(h===undefined||h==="127.0.0.1:3000")},
  "@/lib/prisma":{default:prisma}, "@/lib/credit-assigned-seller":{resolveCreditAssignedAdministrator:()=>null},
  "@/lib/dashboard-access":{requireAdminDashboardAccess:async()=>({session:{aliadoAccesoCodigo:central?"FINSERPAY":"UNO",aliadoAccesoId:ownAlly,nombre:"Prueba",rolNombre:"ADMIN"}})},
  "@/lib/credit-display-number-server":{getCreditDisplayNumbers:async()=>new Map(),withCreditDisplayNumber:x=>x},
  "@/lib/portfolio-collection-evidence":{getPortfolioCollectionEvidence:async inputs=>{calls.collectionCredits=inputs;return new Map();}},
  "@/lib/credit-warranty-storage":{CREDIT_WARRANTY_ALERT_DAYS:30,getOpenCreditWarranties:async where=>{
    calls.warranties=where;
    const scopedIds=new Set(rows.filter(row=>fits(row,where)).map(row=>row.id));
    return warranties.filter(warranty=>scopedIds.has(warranty.creditId));
  }},
  "@/lib/aliados":{ALIADO_FINSER_PAY:{codigo:"FINSERPAY"},ensureAliadoSchema:async()=>{},isFinserPayCentralAlly:x=>x==="FINSERPAY",resolveRedescuentoPercentageByPlatform:(ally,platform)=>platform==="IPHONE"?ally.redescuentoIphonePorcentaje:ally.redescuentoAndroidPorcentaje},
  "@/app/_components/finser-ui":ui, "../_components/finser-navigation":{default:props=>{navigation=props;return jsxRuntime.jsx(FinserNavigation,props);}},
  "./cartera.module.css":{default:styles}, "./portfolio-tabs":portfolioTabsModule,
  "./fianza-selection":fianzaSelection,
  "./portfolio-collections":{default:PortfolioCollections}, "./portfolio-profit-breakdown":{default:props=>{Object.assign(captured,props);return jsxRuntime.jsx(PortfolioProfitBreakdown,props);}},
  "./portfolio-collection-breakdown":{default:props=>{calls.collectionBreakdown=props.breakdown;return jsxRuntime.jsx(PortfolioCollectionBreakdown,props);}},
 };
 const loaded={exports:{}};runInNewContext(output,{module:loaded,exports:loaded.exports,require:name=>{assert.ok(name in deps,`Missing dependency ${name}`);return deps[name];},Date:FixedDate,Intl,URLSearchParams});
 const element=await loaded.exports.default({searchParams:Promise.resolve(params)});
 const html=renderToStaticMarkup(element);
 const panels=nodes(element,node=>node.type===PortfolioTabs)[0]?.props;
 return {captured,calls,html,element,navigation,summary:panels?.summary??element,financial:panels?.financial,investment:findMetric(panels?.financial??element,"Inversión acumulada")};
}
const fixtures=()=>[credit(1),credit(2,{paid:true}),credit(3,{historical:true,late:true,ally:2,platform:"ANDROID"}),credit(4,{annulled:true})];

test("Cartera enlaza las reclamaciones cuando la instalación local está habilitada para el administrador central", async () => {
  const rows = fixtures();
  const href = 'href="/dashboard/cartera/reclamaciones"';
  for (const options of [
    { claimRegistry: true, central: false },
    { claimRegistry: true, host: "finserpay.example" },
    { claimRegistry: false },
  ]) {
    assert.ok(!(await render({ rows, ...options })).html.includes(href));
  }
  assert.ok((await render({ rows, claimRegistry: true })).html.includes(href));
});

test("las garantías abiertas se muestran con los filtros de Cartera, incluyendo créditos al día",async()=>{
 const rows=[credit(1),credit(2,{late:true}),credit(3,{platform:"ANDROID"}),credit(4,{ally:2}),credit(5,{annulled:true})];
 const warranties=rows.map(row=>({id:`warranty-${row.id}`,creditId:row.id,receivedOn:"2026-08-27",daysOpen:30,
  customerName:row.clienteNombre,folio:row.folio,device:row.referenciaEquipo,branchName:row.sede.nombre,allyName:row.sede.aliado.nombre}));
 const {html,calls}=await render({rows,warranties,central:false,params:{aliadoId:"2",plataforma:"IPHONE"}});
 assert.equal(calls.warranties.AND[0].sede.aliadoId,1);
 assert.deepEqual([...calls.warranties.AND[1].id.in],[1,2,5]);
 assert.match(html,/Equipos en garantía/);
 assert.match(html,/2 casos abiertos/);
 assert.match(html,/href="\/dashboard\/clientes\?selected=1"/);
 assert.match(html,/href="\/dashboard\/clientes\?selected=2"/);
 assert.match(html,/<time dateTime="2026-08-27">[^<]+<\/time>/i);
 assert.match(html,/class="fp-ui-status is-warning">30 días<\/span>/);
 assert.match(html,/class="fp-ui-status is-warning mt-1">En garantía<\/span>/);
 assert.doesNotMatch(html,/href="\/dashboard\/clientes\?selected=[345]"/);
});

test("usa netos registrados sin compensar recaudos, conserva pagados y estima históricos",async()=>{
 const {captured,calls,html}=await render({rows:fixtures()});
 assert.deepEqual({...captured.input},{outstandingBalance:2_200_000,accumulatedCollections:2_600_000,accumulatedInvestment:4_400_000,operatingExpenses:100_000,recognizedProfit:400_000});
 assert.equal(captured.total,-100_000);assert.equal(captured.estimatedInvestment,900_000);assert.equal(captured.estimatedCount,1);
 assert.equal(calls.credit.select.liquidacionAliadoCredito.select.valorPagar,true);assert.equal(calls.credit.take,undefined);
 assert.match(html,/Inversión acumulada/);assert.doesNotMatch(html,/Inversion activa/);
 const profit = renderToStaticMarkup(jsxRuntime.jsx(PortfolioProfitBreakdown, captured));
 for (const [label, signedAmount] of [
  ["Saldo por cobrar", "+ " + money(2_200_000)],
  ["Recaudo acumulado", "+ " + money(2_600_000)],
  ["Inversión acumulada", "− " + money(4_400_000)],
  ["Gastos", "− " + money(100_000)],
  ["Ganancia reconocida", "− " + money(400_000)],
 ]) {
  assert.equal(profit.match(new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>([^<]+)</dd>`))?.[1], signedAmount, label);
 }
 assert.doesNotMatch(profit,/<dt[^>]*>Capital(?: comprometido)?<\/dt>/);
 assert.match(profit,/<dt[^>]*>Ganancia estimada<\/dt>/);
 assert.match(profit,/<h[2-6][^>]*id="portfolio-profit-calculation"/);
 assert.match(profit,/<details(?![^>]*\bopen\b)[^>]*>\s*<summary[^>]*>[\s\S]*?Cómo se calcula[\s\S]*?<\/summary>/);
});
test("Cartera conserva las cifras sin solicitar fotos ni firma de los expedientes",async()=>{
 const sensitiveFields=["contratoFirmaDataUrl","contratoFotoDataUrl","contratoSelfieDataUrl","contratoCedulaFrenteDataUrl","contratoCedulaRespaldoDataUrl","iphoneSelfieCedulaDataUrl","fotoEntregaDataUrl","fotoRemisionDataUrl","equalityPayload"];
 for (const central of [true,false]) {
  const baseline=await render({rows:fixtures(),central});
  const rows=fixtures();
  for(const row of rows)for(const field of sensitiveFields)Object.defineProperty(row,field,{get(){throw new Error("No solicitar "+field);}});
  const result=await render({rows,central});
  assert.equal(result.calls.credit.include,undefined);
  for(const field of sensitiveFields)assert.ok(!(field in result.calls.credit.select),field);
  assert.deepEqual(structuredClone(result.captured.input),structuredClone(baseline.captured.input));
  assert.equal(result.html,baseline.html);
 }
});

test("los filtros conservan el mismo alcance de créditos e inversión y no omiten gastos por producto",async()=>{
 const {captured,calls}=await render({rows:fixtures(),params:{aliadoId:"1",plataforma:"IPHONE"}});
 assert.equal(calls.credit.where.AND[0].sede.aliadoId,1);assert.equal(calls.expense.where.sede.aliadoId,1);
 assert.equal(captured.input.accumulatedInvestment,3_500_000);assert.equal(captured.input.accumulatedCollections,2_600_000);assert.equal(captured.input.operatingExpenses,100_000);assert.equal(captured.productFiltered,true);assert.equal(captured.estimatedCount,0);
});
test("el desglose del recaudo concilia con el mismo total filtrado y queda reservado a central",async()=>{
 const documented=credit(1);
 Object.assign(documented,{
  saldoBaseFinanciado:1_000_000,valorEquipoTotal:1_000_000,montoCredito:1_600_000,valorCuota:400_000,plazoMeses:4,
  valorFianza:300_000,valorInteres:200_000,abonos:[{id:11,valor:100_000,fechaAbono:now}],
  contratoSnapshot:{equipo:{plataforma:"IPHONE"},financiero:{saldoBaseFinanciado:1_000_000,montoCredito:1_600_000,
   valorCuota:400_000,plazo:4,valorInteres:200_000,valorFianza:300_000,valorSeguro:100_000}},
 });
 const unresolved={...credit(2),plazoMeses:null,abonos:[{id:22,valor:91.19,fechaAbono:now}]};
 const rows=[documented,unresolved,credit(3,{ally:2}),credit(4,{platform:"ANDROID"}),credit(5,{annulled:true})];
 const params={aliadoId:"1",plataforma:"IPHONE",vista:"financiera"};
 const {calls,captured,html}=await render({rows,params});
 assert.deepEqual([...calls.collectionCredits.map(row=>row.id)],[1,2]);
 const value=calls.collectionBreakdown;
 assert.equal(value.total,captured.input.accumulatedCollections);
 assert.equal(value.total,100_091.19);
 assert.equal(value.unclassified,0);
 assert.equal(value.policyEstimated,91.19);
 assert.equal(Object.values(value.estimated).reduce((sum,amount)=>sum+Math.round(amount*100),0),10_009_119);
 assert.match(html,/Desglose del recaudo acumulado/);
 assert.match(html,/Pendiente de conciliar/);
 assert.match(html,/29,24 % de interés E.A., 75 % de fianza total y 0,03 % de seguro por cuota/);
 const ally=await render({rows,params,central:false});
 assert.equal(ally.calls.collectionCredits,undefined);
 assert.doesNotMatch(ally.html,/Capital recuperado|Pendiente de conciliar/);
});
test("el resumen filtrado conserva montos, conteos y bases de porcentajes",async()=>{
 const rows=[credit(1,{late:true}),credit(2),credit(3,{paid:true}),credit(99,{ally:2,late:true}),credit(100,{platform:"ANDROID",late:true})];
 const rendered=await render({rows,params:{aliadoId:"1",plataforma:"IPHONE"}});
 for(const [label,value,detail] of [
  ["Saldo por cobrar",money(2_200_000),"1 crédito al día"],
  ["Cartera al día","50%",`${money(2_200_000)} sin mora`],
  ["Cartera en mora",money(2_200_000),"50% del saldo pendiente"],
  ["Recuperado","38,9%",money(2_800_000)],
 ]) {
  const metric=findMetric(rendered.summary,label);
  assert.ok(metric,label);
  assert.equal(metric.value,value);
  assert.equal(metric.detail,detail);
 }
 assert.equal(findMetric(rendered.summary,"Ganancia estimada").value,money(rendered.captured.total));
 const downloads=[...rendered.html.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*\bdownload=""[^>]*>/g)]
  .map(match=>match[1].replaceAll("&amp;","&"));
 assert.deepEqual(downloads,[
  "/api/dashboard/cartera/export?aliadoId=1&plataforma=IPHONE",
  "/api/dashboard/cartera/export?aliadoId=1&plataforma=IPHONE&scope=mora",
 ]);
});
test("al normalizar la mora el saldo vuelve a la proyección una sola vez",async()=>{
 const rows=fixtures();rows[2].fechaPrimerPago="2026-10-26";rows[2].fechaProximoPago="2026-10-26";
 const {captured}=await render({rows});assert.equal(captured.input.outstandingBalance,3_400_000);assert.equal(captured.total,1_100_000);
});
test("discrimina el saldo completo de créditos en mora, conserva el abono y excluye cancelados y cuotas que vencen hoy",async()=>{
 const overdue=credit(1,{late:true});
 Object.assign(overdue,{
  saldoBaseFinanciado:1_000_000,valorEquipoTotal:1_000_000,montoCredito:1_600_000,valorCuota:400_000,plazoMeses:4,
  valorFianza:300_000,valorInteres:200_000,abonos:[{valor:100_000,fechaAbono:now}],
  contratoSnapshot:{equipo:{plataforma:"IPHONE"},financiero:{saldoBaseFinanciado:1_000_000,montoCredito:1_600_000,
   valorCuota:400_000,plazo:4,valorInteres:200_000,valorFianza:300_000,valorSeguro:100_000}},
 });
 const today={...credit(2),fechaPrimerPago:"2026-09-26",fechaProximoPago:"2026-09-26"};
 const inactive=[{...credit(3),estado:"CANCELADA"},{...credit(4,{late:true}),estado:"ANULADO"}];
 const rendered=await render({rows:[overdue,today,...inactive],params:{aliadoId:"1",plataforma:"IPHONE"}});
 const precise=value=>new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",minimumFractionDigits:2,maximumFractionDigits:2}).format(value);
 for(const [label,value] of [
  ["Capital",937_500],["Intereses",187_500],["Fianza",281_250],
  ["Seguro",93_750],["Total comprometido",1_500_000],
 ]) {
  const metric=rendered.html.match(new RegExp(`<dt[^>]*>${label}</dt><dd[^>]*>([^<]+)</dd>`));
  assert.equal(metric?.[1],precise(value),label);
 }
 assert.equal(findMetric(rendered.summary,"Saldo por cobrar").value,money(2_200_000));
 assert.equal(findMetric(rendered.summary,"Cartera en mora").value,money(300_000),"solo la primera cuota tiene saldo vencido");
 assert.equal(rendered.captured.input.outstandingBalance,2_200_000);
 assert.equal(rendered.captured.input.accumulatedCollections,300_000);
 assert.equal(rendered.captured.total,-1_200_000,"el saldo comprometido no se descuenta otra vez");
 assert.equal(rendered.calls.credit.select.amortizacion.select.totalSeguro,true);
});
test("el administrador aliado no recibe el desglose de mora ni ganancia al solicitar la vista financiera",async()=>{
 const debt=credit(9,{late:true});
 const rendered=await render({
  rows:[...fixtures(),debt],central:false,params:{aliadoId:"2",plataforma:"IPHONE",vista:"financiera"},
 });
 expectAllyFinancialHidden(rendered);
 assert.equal(rendered.calls.credit.select.amortizacion,false);
 assert.equal(rendered.calls.credit.where.AND[0].sede.aliadoId,1);
 assert.doesNotMatch(rendered.html,/cartera-tab-financial|Saldo comprometido en mora|Total comprometido/);
 assert.ok(!linksIn(rendered.html).some(href=>href.startsWith("/dashboard/financiero/cartera")));
});
test("incluye inversión histórica más allá de los 1000 registros",async()=>{
 const rows=Array.from({length:1001},(_,i)=>credit(i+1,{historical:true,paid:true}));
 const {captured,calls}=await render({rows,params:{plataforma:"IPHONE"}});
 assert.equal(calls.credit.where.AND[1].id.in.length,1001);assert.equal(captured.input.accumulatedInvestment,900_000*1001);assert.equal(captured.estimatedCount,1001);
});


function findMetric(element,label){
 if(!element||typeof element!=="object") return null;
 if(element.props?.label===label) return element.props;
 for(const child of [element.props?.children].flat(Infinity)){
  const found=findMetric(child,label);if(found)return found;
 }
 return null;
}
const money=value=>new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",maximumFractionDigits:0}).format(value);
function expectInvestment(rendered,amount,detail){
 assert.ok(rendered.investment,"La tarjeta de inversión debe existir en el árbol renderizado");
 assert.equal(rendered.investment.value,money(amount));
 assert.equal(rendered.investment.detail,detail);
 assert.ok(rendered.html.includes(money(amount)),"El monto calculado debe aparecer en el HTML SSR");
 assert.match(rendered.html,/Inversión acumulada/);
 assert.doesNotMatch(rendered.investment.detail,/estimada ·|créditos sin liquidación/);
}
function expectAllyFinancialHidden(rendered){
 assert.equal(rendered.investment,null,"El aliado no recibe la tarjeta de inversión en el árbol RSC");
 assert.equal(rendered.captured.input,undefined);
 assert.doesNotMatch(rendered.html,/Detalle financiero|Inversión acumulada|Capital comprometido|Ganancia estimada/);
}

test("el aliado no recibe inversión ni detalle financiero de activos, pagados o históricos",async()=>{
 const rows=[credit(1),credit(2,{paid:true}),credit(3,{historical:true,ally:1})];
 const rendered=await render({rows,central:false});
 expectAllyFinancialHidden(rendered);
 // Neither historical values nor changed settlement amounts may reveal the block.
 rows[0].liquidacionAliadoCredito.valorPagar=1;
 rows[1].liquidacionAliadoCredito.valorPagar=10_000_000;
 rows[0].sede={...rows[0].sede,aliado:{...rows[0].sede.aliado,redescuentoIphonePorcentaje:75}};
 const changed=await render({rows,central:false});
 expectAllyFinancialHidden(changed);
});

test("las distintas fuentes de capital no exponen el detalle financiero al aliado",async()=>{
 const rows=[credit(1,{historical:true}),credit(2,{historical:true}),credit(3,{historical:true})];
 Object.assign(rows[0],{saldoBaseFinanciado:0,valorEquipoTotal:900_000,cuotaInicial:100_000,montoCredito:1_200_000,valorInteres:200_000,valorFianza:100_000});
 Object.assign(rows[1],{saldoBaseFinanciado:0,valorEquipoTotal:0,cuotaInicial:0,montoCredito:1_500_000,valorInteres:300_000,valorFianza:200_000});
 Object.assign(rows[2],{saldoBaseFinanciado:850_000,valorEquipoTotal:2_000_000,cuotaInicial:500_000,montoCredito:2_000_000,valorInteres:900_000,valorFianza:100_000});
 const rendered=await render({rows,central:false});
 expectAllyFinancialHidden(rendered);
});

test("el aliado mantiene alcance y producto sin recibir inversión aunque solicite otro aliado",async()=>{
 const rows=[credit(1),credit(2,{paid:true}),credit(3,{historical:true,ally:1,platform:"ANDROID"}),credit(4,{historical:true,ally:2})];
 rows[1].sede={...rows[1].sede,nombre:"Segunda sede"};
 const all=await render({rows,central:false,params:{aliadoId:"2"}});
 expectAllyFinancialHidden(all);
 assert.equal(all.calls.credit.where.sede.aliadoId,1);
 const iphone=await render({rows,central:false,params:{plataforma:"IPHONE"}});
 expectAllyFinancialHidden(iphone);
 assert.equal(iphone.calls.credit.where.AND[0].sede.aliadoId,1);
 const android=await render({rows,central:false,params:{plataforma:"ANDROID"}});
 expectAllyFinancialHidden(android);
 assert.equal(android.calls.credit.where.AND[0].sede.aliadoId,1);
});

test("los anulados y cancelados no hacen aparecer inversión ni detalle financiero al aliado",async()=>{
 const rows=[credit(1),...["ANULADO","ANULADA","CANCELADO","CANCELADA"].map((estado,index)=>({...credit(index+2),estado}))];
 const rendered=await render({rows,central:false});
 expectAllyFinancialHidden(rendered);
});

test("central conserva inversión neta de ganancia y detalle sin texto de estimación en la tarjeta",async()=>{
 const rendered=await render({rows:fixtures()});
 expectInvestment(rendered,4_400_000,"Neto por crédito · activos y pagados");
 assert.equal(rendered.captured.input.accumulatedInvestment,4_400_000);
 assert.equal(rendered.captured.total,-100_000);
 assert.equal(rendered.captured.estimatedInvestment,900_000);
 assert.equal(rendered.captured.estimatedCount,1);
});

test("el aliado no recibe el bloque financiero aunque su historial supere mil registros",async()=>{
 const rows=Array.from({length:1001},(_,index)=>credit(index+1,{historical:true,paid:true}));
 const rendered=await render({rows,central:false,params:{plataforma:"IPHONE"}});
 expectAllyFinancialHidden(rendered);
 assert.equal(rendered.calls.credit.where.AND[1].id.in.length,1001);
 assert.equal(rendered.calls.credit.take,undefined);
});

function linksIn(html) {
 return [...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map(match => match[1].replaceAll("&amp;", "&"));
}

test("central recibe navegación de cartera, exportación filtrada y acciones financieras autorizadas",async()=>{
 const rendered=await render({rows:fixtures(),params:{aliadoId:"1",plataforma:"IPHONE"}});
 assert.deepEqual({...rendered.navigation},{admin:true,variant:"requests",activeSection:"portfolio",adminCentral:true,originalWordmark:true,nombreUsuario:"Prueba",rolUsuario:"ADMIN"});
 const links=linksIn(rendered.html);
 for (const href of ["/dashboard/cartera","/dashboard/cartera/detalle-mora","/dashboard/fianzas","/dashboard/riesgo-referencia","/dashboard/financiero/cartera","/dashboard/financiero/cartera/detalle"]) {
  assert.ok(links.includes(href),`Acceso vigente: ${href}`);
 }
 assert.ok(links.includes("/api/dashboard/cartera/export?aliadoId=1&plataforma=IPHONE"));
 assert.match(rendered.html,/Exportar Excel<\/a>/);
 assert.match(rendered.html,/PUSH_DE_PRUEBA/);
 assert.match(rendered.html,/WHATSAPP_DE_PRUEBA/);
 assert.match(rendered.html,/BLOQUEO_DE_PRUEBA/);
 assert.match(rendered.html,/Los avisos de mora excluyen créditos con prórroga o excepción vigente\./);
 assert.match(rendered.html,/<h1>Cartera<\/h1>/);
 assert.match(rendered.html,/Perfil de Prueba/);
});

test("aliado conserva su Excel y navegación sin recibir acciones ni información reservada a central",async()=>{
 const rendered=await render({rows:fixtures(),central:false,params:{aliadoId:"2",plataforma:"IPHONE"}});
 assert.equal(rendered.navigation.adminCentral,false);
 assert.equal(rendered.navigation.activeSection,"portfolio");
 const links=linksIn(rendered.html);
 assert.ok(links.includes("/api/dashboard/cartera/export?aliadoId=1&plataforma=IPHONE"),"el Excel debe quedar limitado al aliado de la sesión");
 assert.ok(links.includes("/dashboard/cartera/detalle-mora"));
 assert.ok(!links.includes("/dashboard/reportes/recaudo-por-corte"));
 assert.ok(!links.includes("/dashboard/financiero/cartera"));
 assert.ok(!links.includes("/dashboard/fianzas"));
 assert.ok(!links.includes("/dashboard/financiero/cartera/detalle"));
 assert.doesNotMatch(rendered.html,/PUSH_DE_PRUEBA|WHATSAPP_DE_PRUEBA|BLOQUEO_DE_PRUEBA|Ganancia estimada|Saldo por cobrar/);
 assert.equal(nodes(rendered.element,node=>node.type===ui.Select&&node.props.name==="aliadoId").length,0);
 const product=nodes(rendered.element,node=>node.type===ui.Select&&node.props.name==="plataforma")[0];
 assert.equal(product.props.defaultValue,"IPHONE");
});

test("central inicia en Resumen y los paneles ocultos conservan sus flujos montados",async()=>{
 const {html}=await render({rows:fixtures()});
 assert.match(html,/<button[^>]*id="cartera-tab-summary"[^>]*aria-selected="true"[^>]*>Resumen<\/button>/);
 const summaryPanel=html.match(/<div[^>]*id="cartera-panel-summary"[^>]*>/)?.[0];
 assert.ok(summaryPanel);
 assert.doesNotMatch(summaryPanel,/\bhidden=/);
 assert.match(html,/<div[^>]*id="cartera-panel-summary"[^>]*>[\s\S]*Saldo por cobrar/);
 assert.match(html,/<div[^>]*id="cartera-panel-financial"[^>]*hidden=""[^>]*>[\s\S]*Inversión acumulada/);
 assert.match(html,/<div[^>]*id="cartera-panel-collections"[^>]*hidden=""[^>]*>[\s\S]*PUSH_DE_PRUEBA/);
});

test("aplicar los mismos filtros desde Detalle financiero conserva la pestaña y las cifras", async () => {
 const rows = [...fixtures(), credit(9, { late: true })];
 const filters = { aliadoId: "1", plataforma: "IPHONE" };
 const summary = await render({ rows, params: filters });
 const financial = await render({ rows, params: { ...filters, vista: "financiera" } });
 assert.deepEqual(structuredClone(financial.captured), structuredClone(summary.captured));
 assert.deepEqual(structuredClone(financial.calls.credit.where), structuredClone(summary.calls.credit.where));
 assert.deepEqual(structuredClone(financial.calls.expense.where), structuredClone(summary.calls.expense.where));
 assert.match(financial.html, /<button[^>]*id="cartera-tab-financial"[^>]*aria-selected="true"[^>]*>Detalle financiero<\/button>/);
 assert.match(financial.html, /<form\b[^>]*\bid="cartera-filtros"/);
 assert.match(financial.html, /<input\b(?=[^>]*\bname="vista")(?=[^>]*\bform="cartera-filtros")(?=[^>]*\bvalue="financiera")/);
 assert.doesNotMatch(summary.html, /<input\b[^>]*\bname="vista"/);
 const panel = financial.html.match(/<div[^>]*id="cartera-panel-financial"[^>]*>/)?.[0];
 assert.ok(panel);
 assert.doesNotMatch(panel, /\bhidden=/);
 for (const [name, selected] of Object.entries(filters)) {
  const select = nodes(financial.element, node => node.type === ui.Select && node.props.name === name)[0];
  assert.equal(select.props.defaultValue, selected);
 }
});

test("ambos alcances conservan tabla desplazable por teclado con columnas y métricas autorizadas",async()=>{
 for(const central of [true,false]) {
  const rendered=await render({rows:[credit(1,{late:true})],central});
  const container=nodes(rendered.element,node=>node.type==="main")[0];
  assert.equal(container.props.className,"content");
  const metrics=nodes(rendered.summary,node=>node.props?.["aria-label"]==="Resumen de cartera")[0];
  if(central) assert.equal(metrics.type,"dl");
  else assert.equal(metrics,undefined,"El aliado no recibe las tarjetas financieras");
  const tableRegion=nodes(rendered.summary,node=>node.props?.role==="region"&&node.props?.["aria-label"]?.startsWith("Créditos en mora"))[0];
  assert.equal(tableRegion.props.tabIndex,0,"en móvil y teclado se puede consultar todo el detalle horizontal");
  assert.equal(tableRegion.props.className,"tableScroll");
  const headers=nodes(tableRegion,node=>node.type==="th");
  assert.equal(headers.length,central?12:11);
  for(const label of ["Documento","Celular","Ref. familiar","Número de crédito","Equipo","Capital pendiente","Cuota"]) {
   assert.ok(headers.some(node=>node.props.children===label),`Columna preservada: ${label}`);
  }
  assert.match(rendered.html,/Cliente 1/);
  assert.ok(linksIn(rendered.html).some(href=>href.startsWith("/api/dashboard/cartera/export?")&&new URL(href,"https://finserpay.test").searchParams.get("scope")==="mora"));
  assert.doesNotMatch(rendered.html,/<aside/);
 }
});
