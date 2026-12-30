import type { PublicReply, SellerIntent } from "./types";
import {validDocument} from "./dialogue";

type Line = { from:"seller"|"assistant"; text:string; fields?:PublicReply["fields"]; at:number; refreshStudy?:boolean };
export type History = {
  messages: Line[];
  documento?: string;
  pending?: SellerIntent;
  open: boolean;
  showMenu: boolean;
  draft?: string;
  unread?: boolean;
};

// One tab, one signed-in profile. The key is only ever kept in memory.
// No cached choice, commitment or request can be submitted on restoration.
const slot = "finser.sofia.history.v1";
const ttl = 8 * 60 * 60 * 1000;
type Binding = {profile:string; key:CryptoKey; tag:string};
let current: Binding | undefined;
let sequence = 0;
let establishing: {profile:string; promise:Promise<Binding>} | undefined;

function wipe() {
  sequence++;
  current = undefined;
  establishing = undefined;
  try { sessionStorage.removeItem(slot); } catch { /* Optional browser storage. */ }
}

const encode = (bytes:Uint8Array) => {
  let result="";
  for (const byte of bytes) result+=String.fromCharCode(byte);
  return btoa(result);
};
const decode = (text:string) => Uint8Array.from(atob(text), ch=>ch.charCodeAt(0));
const additionalData=(profile:string)=>new TextEncoder().encode(slot+"|"+profile);

async function bind(profile:string,signal?:AbortSignal):Promise<Binding> {
  const response = await fetch("/api/ventas/asistente",{
    method:"POST",cache:"no-store",credentials:"same-origin",redirect:"error",signal,
    headers:{"content-type":"application/json","x-finser-perfil":profile},
    body:JSON.stringify({action:"chat-memory"}),
  });
  if ([401,403,404].includes(response.status)) throw Error("PROFILE_CHANGED");
  if (!response.ok) throw Error("HISTORY_UNAVAILABLE");
  const {key} = await response.json();
  if (typeof key!=="string"||!/^[a-f0-9]{64}$/.test(key)) throw Error("HISTORY_UNAVAILABLE");
  const bytes = Uint8Array.from(key.match(/../g)!,pair=>parseInt(pair,16));
  const secret = await crypto.subtle.importKey("raw",bytes,"AES-GCM",false,["encrypt","decrypt"]);
  const tag = encode(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)));
  return {profile,key:secret,tag};
}

function forSaving(profile:string) {
  if(current?.profile===profile) return Promise.resolve(current);
  if (establishing?.profile===profile) return establishing.promise;
  const promise=bind(profile).finally(()=>{if(establishing?.promise===promise)establishing=undefined});
  establishing={profile,promise};
  return promise;
}

// A previously open application may have become a sale. Keep the turn in the
// conversation, but never replay the offer from storage (including v1 history).
export function pastStudy(line:Line):Line {
  if(line.from!=="assistant")return line;
  const terms=line.fields?.some(field=>field.label==="Cupo máximo");
  const oldRestriction=line.text.includes("Solo el vendedor titular puede ver la inicial y el cupo");
  const rejected=line.text==="La solicitud se encuentra rechazada y no se puede continuar.";
  if(!terms && !oldRestriction && !rejected && !line.refreshStudy)return line;
  return {from:"assistant",text:"Vuelve a consultar para ver si el estudio sigue disponible.",at:line.at,refreshStudy:true};
}

// Explicit allowlist: never serialize a server token, selection or checkbox.
function snapshot(h:History):History {
  const pending = h.pending && ["ubicacion","condiciones","prorroga","desistir"].includes(h.pending) ? h.pending : undefined;
  return {
    messages:h.messages.slice(-60).map(pastStudy).map(({from,text,at,fields,refreshStudy})=>({
      from:from==="seller"?"seller":"assistant",text:text.slice(0,2048),at,
      ...(from==="assistant" && refreshStudy ? {refreshStudy:true} : {}),
      ...(fields ? {fields:fields.slice(0,16).map(({label,value})=>({label:label.slice(0,140),value:value.slice(0,500)}))}:{}),
    })),
    ...(h.documento && validDocument(h.documento) ? {documento:h.documento}:{}),
    ...(pending?{pending}:{}),
    ...(h.draft?{draft:h.draft.slice(0,1024)}:{}),
    open:h.open===true,showMenu:h.showMenu===true,unread:h.unread===true,
  };
}

export async function saveSellerHistory(profile:string,history:History|null):Promise<void> {
  if (!history) { wipe(); return; }
  const revision=++sequence;
  try {
    const active=await forSaving(profile);
    if (revision!==sequence) return;
    current=active;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const clear=new TextEncoder().encode(JSON.stringify({at:Date.now(),value:snapshot(history)}));
    const sealed=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:additionalData(profile)},active.key,clear);
    if (revision===sequence) sessionStorage.setItem(slot,encode(iv)+"."+encode(new Uint8Array(sealed)));
  } catch(error) {
    if(revision!==sequence)return;
    if(error instanceof Error && error.message==="PROFILE_CHANGED") {wipe(); throw error}
    // Leave the in-memory conversation and its session binding intact.
    try { sessionStorage.removeItem(slot); } catch { /* Storage may be disabled. */ }
    throw Error("HISTORY_UNAVAILABLE");
  }
}

export async function readSellerHistory(profile:string,signal:AbortSignal):Promise<History|null> {
  let raw:string|null;
  try {raw=sessionStorage.getItem(slot)} catch {return null}
  if (!raw) return null;
  const revision=++sequence;
  let active:Binding;
  try {active=await bind(profile,signal)}
  catch(error) {
    if (!signal.aborted && revision===sequence && error instanceof Error && error.message==="PROFILE_CHANGED") wipe();
    throw error;
  }
  if(signal.aborted || revision!==sequence) return null;
  try {
    if (raw.length>1_000_000) throw Error();
    const [nonce,data,extra]=raw.split(".");
    if (!nonce || !data || extra!==undefined || nonce.length!==16) throw Error();
    const bytes=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(nonce),additionalData:additionalData(profile)},active.key,decode(data));
    const {at,value}=JSON.parse(new TextDecoder().decode(bytes));
    if (signal.aborted || revision!==sequence) return null;
    if (!Number.isSafeInteger(at)||at>Date.now()||Date.now()-at>=ttl) throw Error();
    current=active;
    return snapshot(value);
  } catch {
    if(!signal.aborted && revision===sequence) wipe();
    return null;
  }
}

export async function verifySellerHistory(profile:string,signal:AbortSignal):Promise<boolean> {
  const previous=current;
  try {
    const active=await bind(profile,signal);
    if(signal.aborted) return false;
    if (previous && (previous.profile!==profile || previous.tag!==active.tag)) {
      if (current===previous) wipe();
      return false;
    }
    if (current===previous) current=active;
    return true;
  } catch(error) {
    if (!signal.aborted && error instanceof Error && error.message==="PROFILE_CHANGED") {
      if(current===previous) wipe();
      return false;
    }
    throw error;
  }
}
