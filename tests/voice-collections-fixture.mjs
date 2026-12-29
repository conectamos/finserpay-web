import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {PGlite} from '@electric-sql/pglite'
import {attentionPaymentReceiptSchemaStatements} from '../scripts/atencion-payment-receipt-schema.mjs'
import {installSaraInboundRecovery} from '../scripts/movil-ai-mfin/sara-inbound-recovery.mjs'
import {installSaraObservePerformance} from '../scripts/movil-ai-mfin/sara-observe-performance.mjs'
import {installSaraPlannerEstimates} from '../scripts/movil-ai-mfin/sara-planner-estimates.mjs'
import {installSaraNaturalConversation} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'

const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)]
const phone='1162059967000416',waba='2148284059050848'

export async function createAudioLabDatabase(){
  const db=new PGlite()
  await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz,phone text,"linkedCreditId" int);
    CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text,"replyToWamid" text);
    CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
    CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,"requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,"leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
    CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);
    CREATE TABLE public."AttentionAudit"(id bigserial,"conversationId" uuid,action text,"createdAt" timestamptz,metadata jsonb,"userId" int,"sellerId" int,"actorKind" text,"actorKey" text);
    CREATE TABLE public."Rol"(id serial PRIMARY KEY,nombre text);
    CREATE TABLE public."Usuario"(id serial PRIMARY KEY,nombre text,activo boolean,"rolId" int,"sedeId" int);
    CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean);
    CREATE TABLE public."Aliado"(id int,activo boolean,codigo text);
    CREATE TABLE public."Credito"(id int PRIMARY KEY,folio text,estado text,"montoCredito" double precision,"valorCuota" double precision,"plazoMeses" int,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"clienteTelefono" text,"clienteDocumento" text,"clienteTipoDocumento" text,"saldoBaseFinanciado" double precision,"valorInteres" double precision,"valorFianza" double precision,"bloqueoRobo" boolean,"bloqueoMora" boolean);
    CREATE TABLE public."CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor double precision,"fechaAbono" timestamp,estado text,"anuladoAt" timestamp,"fechaEfectivaPagoVerificada" boolean,"updatedAt" timestamp);
    CREATE TABLE public."PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')))`)
  for(const statement of attentionPaymentReceiptSchemaStatements)await db.exec(statement)
  for(const script of ['setup-whatsapp-automation-meta.sql','setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql'])
    await db.exec(readFileSync(new URL('../scripts/'+script,import.meta.url),'utf8'))
  await db.query('BEGIN')
  await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
    VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '1 hour',now()-interval '1 hour')`,owner)
  await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$4,$5,$2,'OWNER-PROOF-0001',$3,now()-interval '1 hour',now()-interval '10 seconds',now()+interval '95 seconds',NULL)`,[...owner,phone,waba])
  const live=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
  await live.updateRoutingFunctions(db)
  await live.updateRoutingFunctions(db,true)
  await live.updateRoutingFunctions(db,true,true)
  for(const install of [live.installRecovery,live.installSaraRelease,live.installSaraQueries,
    (await import('../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs')).installAdditionalWhatsapp,live.installSaraFriendlyQueries,
    (await import('../scripts/movil-ai-mfin/sara-resume-ai.mjs')).installSaraResumeAI,
    (await import('../scripts/movil-ai-mfin/sara-public-info.mjs')).installSaraPublicInfo,
    (await import('../scripts/movil-ai-mfin/sara-device-state.mjs')).installSaraDeviceState,
    (await import('../scripts/movil-ai-mfin/sara-natural-language.mjs')).installSaraNaturalLanguage,
    (await import('../scripts/movil-ai-mfin/sara-question-topics.mjs')).installSaraQuestionTopics,
    (await import('../scripts/movil-ai-mfin/sara-daily-learning.mjs')).installSaraDailyLearning,
    (await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')).installSaraCommercialRouting,
    (await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')).installWelcomePermissionRouting,
    installSaraInboundRecovery,installSaraObservePerformance,installSaraPlannerEstimates,installSaraNaturalConversation
  ])await install(db)
  await db.query('COMMIT')
  return db
}


/** Synthetic owner pin and actual native marker, no seeded consent. */
export async function createAudioLabFixture({sha256='c'.repeat(64),mimeType='audio/ogg',mediaId='123456789001',markerText='AUTORIZO PRUEBA DE AUDIO MOVIL AI',recipient='573000000001',grantRuntime=true,dormantModel=false,legacyLookupCopy=false}={}) {
  const db=await createAudioLabDatabase()
  try {
    const {installVoiceCollections,grantVoiceCollectionsAccess,verifyVoiceWorkerAccess}=await import('../scripts/movil-ai-mfin/voice-collections-install.mjs')
    const {verifyVoiceResidentBoundary}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
    const approval={scopeRef:owner[0],recipient:'573000000001',expiresAt:new Date(Date.now()+3600000).toISOString()}
    await db.query('BEGIN')
    await verifyVoiceResidentBoundary(db,false)
    await (await import('../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs')).installSaraPaymentIntentRecovery(db)
    await (await import('../scripts/movil-ai-mfin/sara-document-context.mjs')).installSaraDocumentContext(db)
    if(legacyLookupCopy){
      const previous='No pude confirmar un crédito de FINSER PAY con la cédula que compartiste. ¿Puedes revisar el número o decirme con qué entidad tienes tu financiación?'
      const current='Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'
      for(const [signature,count] of [
        ['movil_collections_live.candidate(text,text,text,uuid,uuid)',1],
        ['movil_collections_live.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)',2],
        ['movil_collections_live.start_send(text,text,text,uuid,uuid)',2],
      ]){
        const {rows:[row]}=await db.query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[signature])
        if(row.ddl.split(current).length!==count+1)throw Error('Unexpected legacy lookup fixture')
        await db.query(row.ddl.replaceAll(current,previous))
      }
    }
    const installer={query:(sql,args)=>sql.startsWith('-- Owner-test schema')?db.exec(sql):db.query(sql,args)}
    await installVoiceCollections(installer,approval)
    if(dormantModel)await (await import('../scripts/movil-ai-mfin/sara-economic-model.mjs')).installSaraEconomicModel(db)
    await verifyVoiceResidentBoundary(db,false)
    if(await verifyVoiceWorkerAccess(db)!=='dormant')throw Error('Incumbent voice worker permissions changed')
    await db.query('COMMIT')
    if(grantRuntime){await db.query('BEGIN');await grantVoiceCollectionsAccess(db);await verifyVoiceResidentBoundary(db,true);await db.query('COMMIT')}
    const conversationId=randomUUID(),markerId=randomUUID(),inboundId=randomUUID(),wamid='wamid.'+inboundId,markerWamid='wamid.'+markerId
    await db.query(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",status,mode,version,phone) VALUES($1,'whatsapp',true,'pending','ai',1,$2)`,[conversationId,'+'+recipient])
    await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conversationId,phone,waba,recipient])
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") VALUES($1,$2,$3,'inbound',$4,clock_timestamp(),$5,$6)`,[markerId,conversationId,'meta:'+markerWamid,markerText,markerWamid,phone])
    await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2) WHERE id=$1',[conversationId,markerId])
    if(grantRuntime)await db.query("SELECT set_config('finser.movil_audio_mode','owner-test-v1',false)")
    const markerCandidate=(await db.query('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4,NULL)',[...owner,markerId])).rows
    const attachment=JSON.stringify({kind:'audio',mediaId,mimeType,...(sha256?{sha256}:{})})
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment) VALUES($1,$2,$3,'inbound','',clock_timestamp(),$4,$5,$6::jsonb)`,[inboundId,conversationId,'meta:'+wamid,wamid,phone,attachment])
    await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2) WHERE id=$1',[conversationId,inboundId])
    return {db,approval,owner:{scopeRef:owner[0],ownerRevision:owner[1],proofDigest:owner[2]},ownerArgs:[...owner],conversationId,inboundId,markerId,markerCandidate,mediaId,sourceSha256:sha256}
  } catch(error){await db.close();throw error}
}
