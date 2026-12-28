import assert from 'node:assert/strict';
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs';

export async function testSaraResumeAI({db,row,owner,greeting}){
  await db.query('SAVEPOINT resume_ai');
  await db.exec(`ALTER TABLE public."AttentionAudit" ADD COLUMN id bigserial;
    ALTER TABLE public."AttentionAudit" ADD COLUMN metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE public."AttentionAudit" ADD COLUMN "userId" int;
    ALTER TABLE public."AttentionAudit" ADD COLUMN "sellerId" int;
    ALTER TABLE public."AttentionAudit" ADD COLUMN "actorKind" text NOT NULL DEFAULT 'user';
    ALTER TABLE public."Usuario" ADD COLUMN id serial PRIMARY KEY;
    INSERT INTO "Rol"(id,nombre) VALUES(500,'ANALISTA_APROBACION'),(501,'ADMIN');
    INSERT INTO "Usuario"(id,nombre,activo,"rolId","sedeId")
    VALUES(51,'Agente IA',true,500,1),(52,'Administración de prueba',true,501,1),(53,'Analista de prueba',true,500,1);
    UPDATE movil_collections_live.scope SET paused_at=now()-interval '1 hour';`);
  await installSaraResumeAI(db);
  await installSaraResumeAI(db);
  const assign=async (key,actor=52)=>db.query(`INSERT INTO public."AttentionAudit"("conversationId",action,metadata,"userId","createdAt")
    VALUES($1,'CONVERSATION_TRANSFER',jsonb_build_object('assigneeKey',$2::text,'requestId',$3::text,'version',1),$4,clock_timestamp())`,[row(11),key,row(92),actor]);
  async function latest(age) {
    await db.query(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-$2::interval WHERE id=$1`,[row(91),age]);
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1)`,[row(91)]);
  }
  await db.query(`UPDATE public."AttentionMessage" SET text='?' WHERE id=$1`,[row(91)]);
  await db.exec(`UPDATE public."AttentionConversation" SET "assigneeKey"='analyst:51',"assigneeUserId"=51,"assigneeSellerId"=NULL`);
  await assign('analyst:51',53);
  assert.deepEqual(await greeting(),[]);
  await assign('analyst:51');
  const [answer]=await greeting();
  assert.match(answer.reply_text,/Aquí estoy/);
  await db.query('SAVEPOINT resume_pre_send');
  const version=(await db.query('SELECT version FROM public."AttentionConversation" WHERE id=$1',[row(11)])).rows[0].version;
  const [pendingReply]=(await db.query(`SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,'CLAIM-RESUMED-0001',$6,'clarification',$7)`,
    [owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(91),version,'b'.repeat(64),answer.reply_text])).rows;
  assert.equal(pendingReply.result,'reserved');
  await db.query(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt","userId") VALUES($1,'CONVERSATION_HUMAN_REQUEST',clock_timestamp(),53)`,[row(11)]);
  assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',
    [owner.scopeRef,owner.ownerRevision,owner.proofDigest,pendingReply.outbox_id,pendingReply.lease_token])).rows[0].ok,false);
  await db.query('ROLLBACK TO resume_pre_send');
  await db.exec(`UPDATE public."Usuario" SET activo=false WHERE id=51`);
  assert.deepEqual(await greeting(),[]);
  await db.exec(`UPDATE public."Usuario" SET activo=true WHERE id=51`);
  await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt",author)
    VALUES($1,$2,'outbound','Respuesta humana sintética',clock_timestamp(),'WhatsApp Business')`,[row(94),row(11)]);
  assert.deepEqual(await greeting(),[]); // operator already answered
  await latest('0 seconds');
  assert.deepEqual(await greeting(),[]);
  await assign('analyst:51'); // same-assignee explicit return after business outbound
  assert.match((await greeting())[0].reply_text,/Aquí estoy/);
  await db.query('DELETE FROM public."AttentionMessage" WHERE id=$1',[row(94)]);
  await db.exec(`UPDATE public."AttentionConversation" SET mode='human',"assigneeKey"='analyst:53',"assigneeUserId"=53;
    DELETE FROM public."AttentionAudit";`);
  await db.query(`UPDATE public."AttentionMessage" SET "sentAt"=now()-interval '20 minutes' WHERE id=$1`,[row(10)]);
  await db.query(`UPDATE public."AttentionMessage" SET "sentAt"=now()-interval '21 minutes' WHERE id=$1`,[row(9)]);
  await latest('11 minutes');
  assert.deepEqual(await greeting(),[]); // no evidence, fail closed
  await assign('analyst:53');
  await db.exec(`UPDATE public."AttentionAudit" SET "createdAt"=clock_timestamp()-interval '9 minutes 59 seconds'`);
  assert.deepEqual(await greeting(),[]);
  await db.exec(`UPDATE public."AttentionAudit" SET "createdAt"=clock_timestamp()-interval '10 minutes'`);
  assert.match((await greeting())[0].reply_text,/Aquí estoy/); // pending inquiry, no additional client turn
  await latest('0 seconds');
  assert.match((await greeting())[0].reply_text,/Aquí estoy/); // new inquiry after inactivity
  await db.query(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt","userId") VALUES($1,'CONVERSATION_CLAIM',clock_timestamp(),53)`,[row(11)]);
  assert.deepEqual(await greeting(),[]);
  await db.exec(`UPDATE public."AttentionAudit" SET "createdAt"=clock_timestamp()-interval '12 minutes'`);
  await db.query(`UPDATE public."AttentionMessage" SET text='no enviar mensajes' WHERE id=$1`,[row(91)]);
  assert.deepEqual(await greeting(),[]);
  await db.query('ROLLBACK TO resume_ai');
}
