import "server-only";
import { createHash } from "node:crypto";
import type { AttentionDatabase } from "./atencion-storage";
import { validateMetaAttentionMedia } from "./atencion-meta";
import {
  isMetaAutomationConfigured, metaAutomationHeaderUrl, META_AUTOMATION_SCOPE, META_AUTOMATION_TEMPLATES,
  PRORROGA_ACTIVADA_TEMPLATE_BODY, PRORROGA_ACTIVADA_V2_TEMPLATE_BODY, PRORROGA_ACTIVADA_V3_TEMPLATE_BODY,
  PRORROGA_INCUMPLIDA_TEMPLATE_BODY, VENCEHOY_TEMPLATE_BODY, VENCEHOY_META_TEMPLATE_ID, isWelcomePlanTemplate,
  WELCOME_PLAN_CONTENT, FINSER_WELCOME_PLAN_BUTTON, FINSER_WELCOME_PERMISSION_TEMPLATE, FINSER_WELCOME_PERMISSION_BODY,
  FINSER_WELCOME_PERMISSION_BUTTONS, FINSER_WELCOME_PERMISSION_META_ID, isWelcomePlanSummaryTemplate,
  welcomePlanMetaId, type MetaAutomationEnv, type MetaAutomationTemplate,
} from "./whatsapp-automation-meta-config";
import { AutomationError, createWhatsAppAutomationMetaStore, type AutomationInput, type AutomationRow } from "./whatsapp-automation-meta-storage";
import { createMetaRateLimitGuard, isMetaRateLimitResponse, MetaRateLimitError, MetaRateLimitStorageError } from "./whatsapp-meta-rate-limit";
import { nativeWelcomePlanPayload, nativeWelcomePermissionPayload } from "./finser-native-welcome-plan";
export { isMetaAutomationConfigured, isWhatsAppAutomationMetaConfigured } from "./whatsapp-automation-meta-config";
export type { MetaAutomationTemplate } from "./whatsapp-automation-meta-config";

export type MetaAutomationResult = { status: "accepted" | "failed" | "unknown"; code: string; providerMessageId?: string; outboxId?: string; httpStatus?: number; retryAt?: number };
export type MetaAutomationOptions = {
  env?: MetaAutomationEnv; fetcher?: typeof fetch; database?: AttentionDatabase; now?: () => number;
  timeoutMs?: number; deadlineAt?: number; beforeSend?: () => Promise<void>;
  withSendGuard?: <T>(send: () => Promise<T>) => Promise<T>;
  rateLimitGuard?: ReturnType<typeof createMetaRateLimitGuard>;
};
type Dict = Record<string, unknown>;
type TemplateMetadata = { id: string; name: string; language: string; body: string; footer: string; buttons: string[]; image: boolean; document?:true; names?:readonly string[] };
const dict = (value: unknown): Dict => value && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown) => typeof value === "string" ? value : "";
const safeId = (value: unknown) => typeof value === "string" && /^\d{5,30}$/.test(value);
const cache = new Map<string, { expires: number; value: TemplateMetadata }>();
const mediaCache = new Map<string, { expires: number; id: string; mime: string }>();

function result(row: AutomationRow): MetaAutomationResult {
  return { status: ["accepted","sent","delivered","read"].includes(row.status) ? "accepted" : row.status === "failed" ? "failed" : "unknown",
    code: row.errorCode || (row.wamid ? "META_ACCEPTED" : "META_CONFIRMATION_PENDING"), ...(row.wamid ? {providerMessageId:row.wamid} : {}), outboxId:row.id };
}
function metadata(value: unknown, input: Pick<AutomationInput, "template">, env: MetaAutomationEnv): TemplateMetadata {
  const rule = META_AUTOMATION_TEMPLATES[input.template];
  const rows = list(dict(value).data).map(dict).filter(row => row.name === input.template && row.language === rule.language);
  const welcome = isWelcomePlanTemplate(input.template) ? WELCOME_PLAN_CONTENT[input.template] : null;
  const permission = input.template === FINSER_WELCOME_PERMISSION_TEMPLATE;
  if (rows.length !== 1 || rows[0].status !== "APPROVED" || !safeId(rows[0].id)) throw new AutomationError("TEMPLATE_NOT_APPROVED");
  if ((permission && rows[0].id!==FINSER_WELCOME_PERMISSION_META_ID) || (isWelcomePlanSummaryTemplate(input.template) && rows[0].id!==welcomePlanMetaId(input.template,env)))
    throw new AutomationError("TEMPLATE_CONTENT_CHANGED");
  const format = rows[0].parameter_format;
  if (!(format === "POSITIONAL" || (welcome || permission) && format === "NAMED" || permission && format === undefined)) throw new AutomationError("TEMPLATE_NOT_APPROVED");
  const components = list(rows[0].components).map(dict);
  const bodies = components.filter(c => c.type === "BODY"), headers = components.filter(c => c.type === "HEADER");
  if (permission) {
    const buttons = list(components.find(c=>c.type==="BUTTONS")?.buttons).map(dict);
    if (rows[0].category !== "UTILITY" || components.length !== 2 || bodies.length !== 1 || bodies[0].text !== FINSER_WELCOME_PERMISSION_BODY
      || buttons.length !== FINSER_WELCOME_PERMISSION_BUTTONS.length || buttons.some((b,i)=>b.type !== "QUICK_REPLY" || b.text !== FINSER_WELCOME_PERMISSION_BUTTONS[i] || b.url !== undefined))
      throw new AutomationError("TEMPLATE_CONTENT_CHANGED");
    return {id:str(rows[0].id),name:input.template,language:rule.language,body:FINSER_WELCOME_PERMISSION_BODY,footer:"",buttons:[...FINSER_WELCOME_PERMISSION_BUTTONS],image:false};
  }
  if(welcome){
    const buttons=components.filter(c=>c.type==="BUTTONS"),actual=list(buttons[0]?.buttons).map(dict).map(button=>({type:str(button.type),text:str(button.text),url:str(button.url)}));
    const named=rows[0].parameter_format==="NAMED",body=str(bodies[0]?.text);
    // Dapta names its slots while the approved Meta catalogue may expose the
    // same exact template as positional. Only the version's exact ordered
    // transformation is accepted; arbitrary positional content remains blocked.
    const names: readonly string[] = welcome.names;
    const positionalBody=names.reduce((text,name,index)=>text.replace(`{{${name}}}`,`{{${index+1}}}`),welcome.body);
    const expectedBody=named?welcome.body:positionalBody;
    if(rows[0].category!=="UTILITY"||components.length!==3||bodies.length!==1||headers.length!==1||headers[0].format!=="DOCUMENT"||buttons.length!==1||
      body!==expectedBody||JSON.stringify(actual)!==JSON.stringify([FINSER_WELCOME_PLAN_BUTTON]))throw new AutomationError("TEMPLATE_CONTENT_CHANGED");
    return {id:str(rows[0].id),name:input.template,language:rule.language,body,footer:"",buttons:[`${FINSER_WELCOME_PLAN_BUTTON.text}: ${FINSER_WELCOME_PLAN_BUTTON.url}`],image:false,document:true,...(named?{names}:{})};
  }
  if (bodies.length !== 1 || (rule.imageEnv ? headers.length !== 1 || headers[0].format !== "IMAGE" : headers.length !== 0)) throw new AutomationError("TEMPLATE_SHAPE_CHANGED");
  const body = str(bodies[0].text), parameters = [...body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
  // This notice must match the approved agreement warning, including parameter order.
  const expectedBody = input.template === "prorroga_activada" ? PRORROGA_ACTIVADA_TEMPLATE_BODY
    : input.template === "prorroga_activada_v2" ? PRORROGA_ACTIVADA_V2_TEMPLATE_BODY
    : input.template === "prorroga_activada_v3" ? PRORROGA_ACTIVADA_V3_TEMPLATE_BODY
    : input.template === "prorroga_incumplida" ? PRORROGA_INCUMPLIDA_TEMPLATE_BODY : null;
  if (expectedBody !== null && (components.length !== 1 || body !== expectedBody))
    throw new AutomationError("TEMPLATE_CONTENT_CHANGED");
  if (!body || body.length > 10000 || new Set(parameters).size !== rule.parameters || parameters.some(n => n < 1 || n > rule.parameters)
    || /\{\{|\}\}/.test(body.replace(/\{\{\d+\}\}/g, ""))) throw new AutomationError("TEMPLATE_SHAPE_CHANGED");
  const footer = components.filter(c => c.type === "FOOTER").map(c => str(c.text)).join("\n");
  const buttons = components.filter(c => c.type === "BUTTONS").flatMap(c => list(c.buttons).map(dict)).map(b => [str(b.text),str(b.url)].filter(Boolean).join(": "));
  if (input.template === "vencehoy") {
    const actualButtons = components.filter(c => c.type === "BUTTONS").flatMap(c => list(c.buttons).map(dict))
      .map(b => ({ type: str(b.type), text: str(b.text), ...(b.url === undefined ? {} : { url: str(b.url) }) }));
    const expectedButtons = [{ type: "URL", text: "CONSULTAR CUOTA", url: "https://finserpay.com/clientes" },
      { type: "QUICK_REPLY", text: "YA REALICE EL PAGO" }, { type: "QUICK_REPLY", text: "NO ENVIAR MENSAJES" }];
    if (rows[0].id !== VENCEHOY_META_TEMPLATE_ID || rows[0].category !== "UTILITY" || components.length !== 4
      || components.filter(c => c.type === "FOOTER").length !== 1 || components.filter(c => c.type === "BUTTONS").length !== 1
      || body !== VENCEHOY_TEMPLATE_BODY || footer !== "FINSER PAY" || JSON.stringify(actualButtons) !== JSON.stringify(expectedButtons))
      throw new AutomationError("TEMPLATE_CONTENT_CHANGED");
  }
  if ([footer,...buttons].some(value => value.includes("{{") || value.length > 2000)
    || components.some(c => !["BODY","HEADER","FOOTER","BUTTONS"].includes(str(c.type)))) throw new AutomationError("TEMPLATE_UNSUPPORTED_COMPONENTS");
  return {id:str(rows[0].id),name:input.template,language:rule.language,body,footer,buttons,image:Boolean(rule.imageEnv)};
}

export type MetaAutomationTemplateReadiness = { ready: boolean; code: string };
const readinessCache = new Map<string, { until: number; result: MetaAutomationTemplateReadiness }>();
const readinessChecks = new Map<string, Promise<MetaAutomationTemplateReadiness>>();
/** Approval is checked before a scheduled campaign consumes any financial claim or outbox row. */
export async function verifyWhatsAppAutomationTemplateReady(template: MetaAutomationTemplate, options: MetaAutomationOptions = {}): Promise<MetaAutomationTemplateReadiness> {
  const env = options.env ?? process.env, at = options.now?.() ?? Date.now();
  if (!Number.isFinite(at) || !META_AUTOMATION_TEMPLATES[template] || !isMetaAutomationConfigured(env, template))
    return { ready: false, code: "META_AUTOMATION_DISABLED" };
  const key = createHash("sha256").update(String(env.WHATSAPP_ATTENTION_ACCESS_TOKEN)).digest("hex") + ":" + template
    + ":" + (isWelcomePlanTemplate(template) ? welcomePlanMetaId(template,env) ?? "" : "");
  let guard: ReturnType<typeof createMetaRateLimitGuard>;
  try {
    const database = options.database ?? (await import("./prisma")).default;
    guard = options.rateLimitGuard ?? createMetaRateLimitGuard(database, { now: options.now });
    await guard.assertAllowed(META_AUTOMATION_SCOPE);
  } catch (error) {
    return { ready: false, code: error instanceof MetaRateLimitError || error instanceof MetaRateLimitStorageError
      ? error.code : "META_TEMPLATE_CHECK_FAILED" };
  }
  const cached = readinessCache.get(key);
  if (cached && cached.until > at && cached.until - at <= 60000) return cached.result;
  const existing = readinessChecks.get(key); if (existing) return existing;
  const check = (async (): Promise<MetaAutomationTemplateReadiness> => {
    try {
      const url = new URL(`https://graph.facebook.com/v25.0/${META_AUTOMATION_SCOPE.wabaId}/message_templates`);
      Object.entries({ name: template, fields: "id,name,status,category,language,parameter_format,components", limit: "100" }).forEach(([k,v]) => url.searchParams.set(k,v));
      const response = await (options.fetcher ?? fetch)(url, { headers: { Authorization: `Bearer ${env.WHATSAPP_ATTENTION_ACCESS_TOKEN}` },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
      const reader = response.body?.getReader(); if (!reader) throw new AutomationError("META_EMPTY_RESPONSE");
      const chunks: Uint8Array[] = []; let size = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length;
        if (size > 1024 * 1024) { await reader.cancel(); throw new AutomationError("META_RESPONSE_TOO_LARGE"); } chunks.push(part.value); } }
      finally { reader.releaseLock(); }
      let parsed: Dict;
      try { parsed = dict(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
      catch {
        if (isMetaRateLimitResponse(response.status, null)) await guard.observe(META_AUTOMATION_SCOPE, { status: response.status, code: null, headers: response.headers });
        throw new AutomationError("META_INVALID_RESPONSE");
      }
      if (!response.ok || parsed.error) {
        const code = Number(dict(parsed.error).code);
        await guard.observe(META_AUTOMATION_SCOPE, { status: response.status, code: Number.isSafeInteger(code) ? code : null, headers: response.headers });
        throw new AutomationError("META_TEMPLATE_CHECK_FAILED");
      }
      metadata(parsed, { template }, env); return { ready: true, code: "TEMPLATE_APPROVED" };
    } catch (error) {
      return { ready: false, code: error instanceof AutomationError || error instanceof MetaRateLimitError || error instanceof MetaRateLimitStorageError
        ? error.code : "META_TEMPLATE_CHECK_FAILED" };
    }
  })();
  readinessChecks.set(key, check);
  try {
    const result = await check;
    if (readinessCache.size >= 28) readinessCache.clear(); readinessCache.set(key, { until: at + 60000, result });
    return result;
  } finally { if (readinessChecks.get(key) === check) readinessChecks.delete(key); }
}

export function createWhatsAppAutomationMetaSender(options: MetaAutomationOptions & {database: AttentionDatabase}) {
  const env = options.env ?? process.env, fetcher = options.fetcher ?? fetch, now = options.now ?? Date.now;
  const store = createWhatsAppAutomationMetaStore(options.database,{now:()=>new Date(now())});
  const rateLimitGuard = options.rateLimitGuard ?? createMetaRateLimitGuard({
    $queryRawUnsafe: (sql, ...values) => options.database.$queryRawUnsafe(sql, ...values),
    $transaction: (run, transactionOptions) => options.database.$transaction(run, transactionOptions ?? { isolationLevel: "ReadCommitted", timeout: 10_000, maxWait: 5_000 }),
  }, { now });
  return async function send(input: AutomationInput & {beforeSend?:()=>Promise<void>}): Promise<MetaAutomationResult> {
    let row: AutomationRow | undefined, lease = "", attempted = false;
    const welcome = isWelcomePlanTemplate(input.template);
    const permission = input.template === FINSER_WELCOME_PERMISSION_TEMPLATE;
    const institutional = welcome || permission;
    const deadline = Math.min(options.deadlineAt ?? Infinity, now()+Math.max(1000,Math.min(options.timeoutMs??12000,20000)));
    const check = () => {
      if (!isMetaAutomationConfigured(env,institutional?input.template:undefined)) throw new AutomationError("META_AUTOMATION_DISABLED");
      if(welcome&&(!options.withSendGuard||!nativeWelcomePlanPayload(input.welcomePlanProof,input,new Date(now()))))throw new AutomationError("WELCOME_PLAN_AUTHORITY_UNAVAILABLE");
      if(permission&&(!options.withSendGuard||!nativeWelcomePermissionPayload(input.welcomePermissionProof,input,new Date(now()))))throw new AutomationError("WELCOME_PERMISSION_AUTHORITY_UNAVAILABLE");
      if (now() >= deadline) throw new AutomationError("AUTOMATION_DEADLINE");
    };
    async function request(url: URL, init: RequestInit, max = 1024*1024, beforePost?: () => void) {
      if (url.origin === "https://graph.facebook.com") await rateLimitGuard.assertAllowed(META_AUTOMATION_SCOPE);
      check(); const controller = new AbortController();
      const timer = setTimeout(()=>controller.abort(),Math.max(1,deadline-now()));
      try {
        const networkOnly = async () => {
          if(controller.signal.aborted)throw new AutomationError("AUTOMATION_DEADLINE");
          check();beforePost?.();
          const response = await fetcher(url,{...init,signal:controller.signal,cache:"no-store",redirect:"error"});
          if (Number(response.headers.get("content-length") || 0)>max) throw new AutomationError("META_RESPONSE_TOO_LARGE");
          const reader = response.body?.getReader(); const chunks: Uint8Array[] = []; let length=0;
          if (!reader) throw new AutomationError("META_EMPTY_RESPONSE");
          try { for (;;) { const next=await reader.read(); if(next.done)break; length+=next.value.length; if(length>max)throw new AutomationError("META_RESPONSE_TOO_LARGE"); chunks.push(next.value); } }
          finally { reader.releaseLock(); }
          return {response,bytes:Buffer.concat(chunks)};
        };
        // All asynchronous rate preflight finishes before the final business
        // transaction. Its callback contains only the checked HTTP operation.
        const read=beforePost && options.withSendGuard ? await options.withSendGuard(networkOnly) : await networkOnly();
        if(beforePost&&!attempted)throw new AutomationError("SEND_GUARD_NOT_CALLED");
        return read;
      } finally { clearTimeout(timer); controller.abort(); }
    }
    async function graph(path: string, query: Record<string,string> = {}, body?: Dict | FormData, beforePost?: () => void) {
      const url = new URL(`https://graph.facebook.com/v25.0/${path}`); Object.entries(query).forEach(([k,v])=>url.searchParams.set(k,v));
      const headers: Record<string,string> = {Authorization:`Bearer ${env.WHATSAPP_ATTENTION_ACCESS_TOKEN}`};
      if(body && !(body instanceof FormData))headers["Content-Type"]="application/json";
      const read = await request(url,{method:body?"POST":"GET",headers,...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{})},1024*1024,beforePost);
      let parsed: Dict;
      try { parsed=dict(JSON.parse(read.bytes.toString("utf8"))); }
      catch {
        if (isMetaRateLimitResponse(read.response.status, null)) {
          const observed = await rateLimitGuard.observe(META_AUTOMATION_SCOPE, { status: read.response.status, code: null, headers: read.response.headers });
          if (observed.limited && observed.retryAt !== null) throw new MetaRateLimitError(observed.retryAt);
        }
        throw new AutomationError("META_INVALID_RESPONSE");
      }
      if(!read.response.ok || parsed.error) {
        // Explicit Graph rejection is definitive; server failures remain uncertain after POST.
        const code=Number(dict(parsed.error).code);
        if (isMetaRateLimitResponse(read.response.status, Number.isSafeInteger(code) ? code : null)) {
          const observed = await rateLimitGuard.observe(META_AUTOMATION_SCOPE, { status: read.response.status, code: Number.isSafeInteger(code) ? code : null, headers: read.response.headers });
          if (observed.limited && observed.retryAt !== null) throw new MetaRateLimitError(observed.retryAt);
        }
        const error=new AutomationError(read.response.status>=400 && read.response.status<500 && code>0 ? `META_REJECTED_${code}` : "META_PROVIDER_FAILURE");
        throw error;
      }
      return parsed;
    }
    try {
      check(); const rule=META_AUTOMATION_TEMPLATES[input.template]; if(!rule)throw new AutomationError("INVALID_AUTOMATION_INPUT");
      const image = rule.imageEnv ? metaAutomationHeaderUrl(input.headerImageUrl || env[rule.imageEnv] || "",input.template) : undefined;
      if(rule.imageEnv && !image)throw new AutomationError("INVALID_TEMPLATE_IMAGE");
      if(!rule.imageEnv && input.headerImageUrl)throw new AutomationError("INVALID_TEMPLATE_IMAGE");
      const normalized={...input,phone:input.phone.replace(/^\+/,""),headerImageUrl:image || undefined};
      if(!institutional){
        const reserved=await store.reserve(normalized); row=reserved.row;
        if(!reserved.claimed)return result(row); lease=row.leaseToken!;
      }
      const credentialKey=createHash("sha256").update(String(env.WHATSAPP_ATTENTION_ACCESS_TOKEN)).digest("hex");
      const templateKey=`${credentialKey}:${input.template}:${isWelcomePlanTemplate(input.template)?welcomePlanMetaId(input.template,env)??"":""}`;
      let template=cache.get(templateKey);
      if(!template || template.expires<=now()) {
        const phone=await graph(META_AUTOMATION_SCOPE.phoneNumberId,{fields:"id,display_phone_number"});
        const matches=(item:Dict)=>item.id===META_AUTOMATION_SCOPE.phoneNumberId && str(item.display_phone_number).replace(/[+\s()-]/g,"")==="573124085562";
        if(!matches(phone))throw new AutomationError("META_SCOPE_MISMATCH");
        const numbers=await graph(`${META_AUTOMATION_SCOPE.wabaId}/phone_numbers`,{fields:"id,display_phone_number",limit:"100"});
        if(!list(numbers.data).map(dict).some(matches))throw new AutomationError("META_SCOPE_MISMATCH");
        const value=metadata(await graph(`${META_AUTOMATION_SCOPE.wabaId}/message_templates`,{name:input.template,fields:"id,name,status,category,language,parameter_format,components",limit:"100"}),normalized,env);
        if(cache.size>=28)cache.clear(); template={value,expires:now()+60000};cache.set(templateKey,template);
      }
      const content=template.value;
      // The new document template must pass its catalog check before it
      // consumes the existing welcome operation key. Legacy order is unchanged.
      if(institutional){
        check();const reserved=await store.reserve(normalized);row=reserved.row;
        if(!reserved.claimed)return result(row);lease=row.leaseToken!;
      }
      if(!row)throw new AutomationError("OUTBOX_NOT_FOUND");
      const renderedBody=content.names?content.body.replace(/\{\{([a-z_][a-z0-9_]*)\}\}/g,(_,name)=>normalized.body[content.names!.indexOf(name)]):content.body.replace(/\{\{(\d+)\}\}/g,(_,n)=>normalized.body[Number(n)-1]);
      const rendered=[renderedBody,content.footer,...content.buttons].filter(Boolean).join("\n");
      let media: {id:string;mime:string}|undefined;
      if(image) {
        const key=`${credentialKey}:${image}`,cached=mediaCache.get(key);
        if(cached && cached.expires>now())media=cached;
        else {
          const downloaded=await request(new URL(image),{method:"GET"},5*1024*1024);
          if(!downloaded.response.ok)throw new AutomationError("TEMPLATE_IMAGE_UNAVAILABLE");
          const mime=downloaded.response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
          validateMetaAttentionMedia({bytes:downloaded.bytes,mimeType:mime,kind:"image"});
          const form=new FormData();form.set("messaging_product","whatsapp");form.set("type",mime);
          form.set("file",new Blob([new Uint8Array(downloaded.bytes)],{type:mime}),mime==="image/png"?"plantilla.png":"plantilla.jpg");
          const upload=await graph(`${META_AUTOMATION_SCOPE.phoneNumberId}/media`,{},form);
          if(!safeId(upload.id))throw new AutomationError("INVALID_MEDIA_RECEIPT");
          media={id:str(upload.id),mime};if(mediaCache.size>=12)mediaCache.clear();mediaCache.set(key,{...media,expires:now()+3600000});
        }
      }
      if(welcome){
        check();const payload=nativeWelcomePlanPayload(input.welcomePlanProof,normalized,new Date(now()));
        if(!payload||!options.withSendGuard||!content.document)throw new AutomationError("WELCOME_PLAN_AUTHORITY_UNAVAILABLE");
        const mime="application/pdf";
        validateMetaAttentionMedia({bytes:payload.pdf,mimeType:mime,kind:"document",fileName:payload.fileName});
        const form=new FormData();form.set("messaging_product","whatsapp");form.set("type",mime);
        form.set("file",new Blob([new Uint8Array(payload.pdf)],{type:mime}),payload.fileName);
        // Revalidate current source and consent while holding the institutional
        // guard before private bytes leave FINSER. Do not cache per-client media.
        let uploaded=false;
        const upload=await options.withSendGuard(async()=>{
          check();if(uploaded)throw new AutomationError("SEND_ALREADY_STARTED");uploaded=true;
          return graph(`${META_AUTOMATION_SCOPE.phoneNumberId}/media`,{},form);
        });
        if(!uploaded||!safeId(upload?.id))throw new AutomationError("INVALID_MEDIA_RECEIPT");
        media={id:str(upload.id),mime};
      }
      row=await store.prepare(row.id,lease,{text:rendered,metadata:content,...(media?{mediaId:media.id,mimeType:media.mime}:{})});
      await (input.beforeSend ?? options.beforeSend)?.();check();
      row=await store.start(row.id,lease);
      const components: Dict[]=[];
      if(media)components.push({type:"header",parameters:[welcome?{type:"document",document:{id:media.id,filename:"plan-pagos.pdf"}}:{type:"image",image:{id:media.id}}]});
      if(normalized.body.length)components.push({type:"body",parameters:normalized.body.map((text,index)=>({type:"text",...(content.names?{parameter_name:content.names[index]}:{}),text}))});
      if(permission) {
        const grant=nativeWelcomePermissionPayload(input.welcomePermissionProof,normalized,new Date(now()));
        if(!grant)throw new AutomationError("WELCOME_PERMISSION_AUTHORITY_UNAVAILABLE");
        for(const [index,payload] of [grant.buttons.grant,grant.buttons.decline].entries()){
          components.push({type:"button",sub_type:"quick_reply",index:String(index),parameters:[{type:"payload",payload}]});
        }
      }
      let invoked=false;
      const networkOnly=async()=>{
        check();if(invoked)throw new AutomationError("SEND_ALREADY_STARTED");invoked=true;
        return graph(`${META_AUTOMATION_SCOPE.phoneNumberId}/messages`,{},{messaging_product:"whatsapp",recipient_type:"individual",to:normalized.phone,
          type:"template",template:{name:input.template,language:{code:rule.language},...(components.length?{components}:{})},biz_opaque_callback_data:row!.id},()=>{if(attempted)throw new AutomationError("SEND_ALREADY_STARTED");attempted=true;});
      };
      const ack=await networkOnly();
      if(!attempted)throw new AutomationError("SEND_GUARD_NOT_CALLED");
      const message=dict(list(dict(ack).messages)[0]),contact=dict(list(dict(ack).contacts)[0]);
      if(dict(ack).messaging_product!=="whatsapp" || !/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(str(message.id))
        || contact.wa_id!==normalized.phone || str(contact.input).replace(/^\+/,"")!==normalized.phone)throw new AutomationError("INVALID_SEND_RECEIPT");
      row=await store.accept(row.id,str(message.id));return result(row);
    } catch(error) {
      const code=error instanceof AutomationError || error instanceof MetaRateLimitError || error instanceof MetaRateLimitStorageError ? error.code : "AUTOMATION_FAILED";
      const uncertain=attempted && !/^META_REJECTED_\d+$/.test(code) && !(error instanceof MetaRateLimitError) && !(error instanceof MetaRateLimitStorageError);
      const rateInfo=error instanceof MetaRateLimitError?{retryAt:error.retryAt}:{};
      if(row && lease) {
        try { return {...result(await store.fail(row.id,lease,uncertain,code)),...rateInfo}; }
        catch { return {status:attempted?"unknown":"failed",code:attempted?"META_CONFIRMATION_PENDING":"AUTOMATION_STORAGE_FAILED",outboxId:row.id}; }
      }
      return {status:"failed",code};
    }
  };
}

export async function sendWhatsAppAutomationTemplate(input: AutomationInput & {beforeSend?:()=>Promise<void>}, options: MetaAutomationOptions = {}): Promise<MetaAutomationResult> {
  if(!isMetaAutomationConfigured(options.env ?? process.env,isWelcomePlanTemplate(input.template)||input.template===FINSER_WELCOME_PERMISSION_TEMPLATE?input.template:undefined))return {status:"failed",code:"META_AUTOMATION_DISABLED"};
  const database=options.database ?? (await import("./prisma")).default;
  return createWhatsAppAutomationMetaSender({...options,database})(input);
}
