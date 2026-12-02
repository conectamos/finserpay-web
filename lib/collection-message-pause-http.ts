import {
  CollectionMessagePauseError, parseCollectionMessagePauseAdd, parseCollectionMessagePauseFilters, parseCollectionMessagePauseRemove,
  type CollectionMessagePauseActor,
} from "./collection-message-pause-core";
import type { createCollectionMessagePauseStore } from "./collection-message-pause-store";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200) => Response.json(body,{status,headers});
async function body(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new CollectionMessagePauseError("INVALID_CONTENT_TYPE","Envía los datos en formato JSON.",415);
  const limit = 24000;
  if (Number(request.headers.get("content-length")) > limit)
    throw new CollectionMessagePauseError("INVALID_REQUEST","La solicitud es demasiado extensa.",413);
  const reader = request.body?.getReader();
  if (!reader) throw new CollectionMessagePauseError("INVALID_REQUEST","La solicitud no es válida.");
  const chunks: Uint8Array[]=[]; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read(); if(done)break;
      size+=value.byteLength;
      if(size>limit){ await reader.cancel(); throw new CollectionMessagePauseError("INVALID_REQUEST","La solicitud es demasiado extensa.",413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)) as unknown;}
  catch{throw new CollectionMessagePauseError("INVALID_REQUEST","La solicitud no es válida.");}
}

export function createCollectionMessagePauseHandlers(deps: {
  session: () => Promise<CollectionMessagePauseActor | null>;
  sameOrigin: (request: Request) => boolean;
  store: Pick<ReturnType<typeof createCollectionMessagePauseStore>,"list"|"add"|"remove">;
}) {
  async function handle(request: Request, method: "GET"|"POST"|"PATCH") {
    try {
      const actor=await deps.session();
      if(!actor)throw new CollectionMessagePauseError("UNAUTHENTICATED","Inicia sesión para administrar esta lista.",401);
      if(!actor.centralAdmin)throw new CollectionMessagePauseError("FORBIDDEN","Solo el administrador central puede administrar esta lista.",403);
      if(method!=="GET" && !deps.sameOrigin(request))throw new CollectionMessagePauseError("INVALID_ORIGIN","La solicitud debe realizarse desde FINSER PAY.",403);
      if(method==="GET")return json({ok:true,...await deps.store.list(parseCollectionMessagePauseFilters(new URL(request.url).searchParams),actor)});
      const value=await body(request);
      if(method==="POST"){
        parseCollectionMessagePauseAdd(value);
        return json({ok:true,...await deps.store.add(value as {documents:string;reason?:string},actor)});
      }
      return json({ok:true,...await deps.store.remove(parseCollectionMessagePauseRemove(value),actor)});
    }catch(error){
      if(error instanceof CollectionMessagePauseError)return json({ok:false,code:error.code,error:error.message},error.status);
      return json({ok:false,code:"UNAVAILABLE",error:"No fue posible consultar o actualizar la lista. Inténtalo nuevamente."},503);
    }
  }
  return { GET:(request:Request)=>handle(request,"GET"),POST:(request:Request)=>handle(request,"POST"),PATCH:(request:Request)=>handle(request,"PATCH") };
}
