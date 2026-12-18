import "server-only";
import { createDaptaAttentionAdapter } from "./atencion-dapta";
import { createMetaAttentionAdapter, getMetaAttentionScope } from "./atencion-meta";
import { attentionMetaSchemaReady, createAttentionMetaStore } from "./atencion-meta-storage";
import type { AttentionActor, AttentionDetail, AttentionIntegration } from "./atencion-types";
import type { AttentionDatabase } from "./atencion-storage";
import { createMetaRateLimitGuard, MetaRateLimitError } from "./whatsapp-meta-rate-limit";

type Options = { env?: NodeJS.ProcessEnv; database?: AttentionDatabase; now?:()=>Date };

/** Local configuration and database reads only; polling never calls either provider. */
export function createAttentionReadModel(options:Options={}) {
  const env=options.env??process.env;
  const dapta=createDaptaAttentionAdapter({env});
  const meta=createMetaAttentionAdapter({env});
  async function database() {
    if(options.database)return options.database;
    const {default:prisma}=await import("./prisma");
    return prisma as unknown as AttentionDatabase;
  }
  async function channelPause():Promise<{limited:boolean;message:string}|null> {
    const scope=getMetaAttentionScope(env);
    if(!scope)return null;
    try {
      const guard=createMetaRateLimitGuard(await database(),{now:()=>+(options.now?.()??new Date())});
      await guard.assertAllowed(scope);
      return null;
    } catch(error) {
      if(error instanceof MetaRateLimitError) {
        const until=new Intl.DateTimeFormat("es-CO",{timeZone:"America/Bogota",year:"numeric",month:"2-digit",day:"2-digit",
          hour:"2-digit",minute:"2-digit",second:"2-digit",hour12:false}).format(new Date(error.retryAt));
        return {limited:true,message:`WhatsApp está en pausa por un límite temporal de Meta hasta el ${until} (hora de Colombia). Después de esa hora, consulta el estado antes de enviar.`};
      }
      return {limited:false,message:"No se pudo comprobar la disponibilidad del canal de WhatsApp. Espera y consulta el estado del canal; si continúa, comunícalo a administración."};
    }
  }
  return {
    async integration(schemaReady:boolean):Promise<AttentionIntegration> {
      const previous=dapta.attentionIntegrationStatus();
      const status=meta.status();
      if(!getMetaAttentionScope(env))return previous;
      const ready=Boolean(schemaReady&&status.canSend&&await attentionMetaSchemaReady(await database()));
      const pause=ready?await channelPause():null;
      const canSend=ready&&!pause;
      return {...previous,configured:previous.configured||status.configured,canSend,canHandoff:false,
        status:pause?.limited?"meta_rate_limited":canSend?"meta_ready":"meta_pending",
        message:pause?.message??(canSend
          ? "Envío por Meta habilitado. Cada respuesta requiere permisos, línea verificada y una ventana de atención abierta. El historial Dapta conserva su sincronización independiente."
          : "La conexión con Meta está en preparación. Puedes consultar el historial y seguir respondiendo en Dapta mientras termina la configuración.")};
    },
    async detail(actor:AttentionActor,detail:AttentionDetail):Promise<AttentionDetail> {
      const scope=getMetaAttentionScope(env);
      if(!scope)return {...detail,permissions:{...detail.permissions,canSend:false},
        messaging:{windowExpiresAt:null,canReply:false,reason:"La conexión de envío con Meta está pendiente de configuración."}};
      const status=meta.status();
      const store=createAttentionMetaStore(await database(),{scope,sendingEnabled:status.canSend,
        cutoverConfirmed:status.cutoverConfirmed,now:options.now});
      const pause=status.canSend?await channelPause():null;
      // Never swallow 401/403/404: a reassignment between reads must remove the
      // entire detail response, not return data captured before access changed.
      // Keep this authorization read last, after the awaited channel lookup.
      const messaging=await store.getMessaging(actor,detail.conversation.id);
      const availability=pause&&messaging.canReply?{...messaging,canReply:false,reason:pause.message}:messaging;
      return {...detail,messaging:availability,permissions:{...detail.permissions,canSend:detail.permissions.manage&&availability.canReply}};
    },
  };
}

export async function attentionReadIntegration(schemaReady:boolean) {return createAttentionReadModel().integration(schemaReady);}
export async function attentionReadDetail(actor:AttentionActor,detail:AttentionDetail) {return createAttentionReadModel().detail(actor,detail);}
