import test from 'node:test'
import assert from 'node:assert/strict'
import {PGlite} from '@electric-sql/pglite'
import {installWelcomePermissionRouting} from '../scripts/movil-ai-mfin/sara-commercial-routing.mjs'

test('only an audited exact Meta welcome decision bypasses conversational replies',async()=>{
  const db=new PGlite(); const conv='11111111-1111-4111-8111-111111111111',inbound='22222222-2222-4222-8222-222222222222',prompt='33333333-3333-4333-8333-333333333333'
  const contact='573000000001',phone='fixture-number',message='wamid.fixture.in',context='wamid.fixture.permission',operation='bienvenida:permiso:credito:1'
  try {
    await db.exec(`CREATE SCHEMA movil_collections_live;
      CREATE TABLE public."AttentionMessage"(id uuid,"conversationId" uuid,direction text,"metaWamid" text,"replyToWamid" text,"metaPhoneNumberId" text);
      CREATE TABLE public."AttentionAudit"("conversationId" uuid,"actorKind" text,"actorKey" text,"userId" integer,"sellerId" integer,action text,metadata jsonb);
      CREATE TABLE public."WhatsAppAutomationMetaOutbox"(id uuid,"templateName" text,"operationKey" text,"conversationId" uuid,"contactId" text,"phoneNumberId" text,"sendStartedAt" timestamptz,wamid text,status text);
      CREATE FUNCTION movil_collections_live.candidate(s text,rev text,proof text,inbound uuid,except_outbox uuid)
      RETURNS TABLE(inbound_id uuid,conversation_id uuid,conversation_version integer,inbound_at timestamptz,contact_key text,inbound_wamid text,action_kind text,reply_text text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
      SELECT '${inbound}'::uuid,'${conv}'::uuid,1,statement_timestamp(),'${contact}'::text,'${message}'::text,'clarification'::text,'Respuesta regular'::text
      $$;`)
    await db.query('INSERT INTO public."AttentionMessage" VALUES($1,$2,\'inbound\',$3,$4,$5)',[inbound,conv,message,context,phone])
    await db.query('INSERT INTO public."WhatsAppAutomationMetaOutbox" VALUES($1,\'finser_permiso_plan_v1\',$2,$3,$4,$5,now(),$6,\'delivered\')',[prompt,operation,conv,contact,phone,context])
    const call=async()=>(await db.query('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4,NULL)',['s','r','p',inbound])).rows.length
    await installWelcomePermissionRouting(db);await installWelcomePermissionRouting(db)
    assert.equal(await call(),1)
    const metadata={version:1,decision:'granted',operationKey:operation,promptId:prompt,promptWamid:context,conversationId:conv,inboundId:inbound,inboundWamid:message,grantedAt:'2026-12-28T18:00:00.000Z',mac:'a'.repeat(64)}
    const write=async(actor,decision)=>{
      await db.query('DELETE FROM public."AttentionAudit"')
      await db.query('INSERT INTO public."AttentionAudit" VALUES($1,\'system\',$2,NULL,NULL,\'META_WELCOME_PERMISSION_DECISION\',$3::jsonb)',[conv,actor,JSON.stringify(decision)])
    }
    await write('SYSTEM_DAPTA',metadata);assert.equal(await call(),1)
    await write('SYSTEM_META',{...metadata,inboundWamid:'wamid.other'});assert.equal(await call(),1)
    await write('SYSTEM_META',{...metadata,mac:'bad'});assert.equal(await call(),1)
    await write('SYSTEM_META',metadata);assert.equal(await call(),0)
    await write('SYSTEM_META',{...metadata,decision:'declined'});assert.equal(await call(),0)
    await db.query('UPDATE public."WhatsAppAutomationMetaOutbox" SET wamid=NULL,status=\'sending\'');assert.equal(await call(),0)
    await db.query('UPDATE public."WhatsAppAutomationMetaOutbox" SET "sendStartedAt"=NULL');assert.equal(await call(),1)
    await db.query('UPDATE public."WhatsAppAutomationMetaOutbox" SET "sendStartedAt"=now(),wamid=\'wamid.other\',status=\'delivered\'');assert.equal(await call(),1)
  }finally{await db.close()}
})
