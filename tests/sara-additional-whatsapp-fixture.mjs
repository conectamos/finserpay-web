import assert from 'node:assert/strict'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'

export async function testAdditionalWhatsapp({db,bundle,owner,row}) {
  await db.exec(`ALTER TABLE public."Usuario" ADD COLUMN id serial PRIMARY KEY;
    INSERT INTO public."Rol"(nombre) VALUES('ADMIN');
    INSERT INTO public."Usuario"(nombre,activo,"rolId","sedeId") SELECT 'Admin fixture',true,id,1 FROM public."Rol" WHERE nombre='ADMIN'`)
  const admin=(await db.query(`SELECT id FROM "Usuario" WHERE nombre='Admin fixture'`)).rows[0].id
  await installAdditionalWhatsapp(db)
  await installAdditionalWhatsapp(db)
  const grant=(phone,expected=null,evidence=null,actor=admin,canExtend=false)=>db.query(
    'SELECT movil_collections_identity.set_additional_whatsapp(1,$1,$2,$3,$4,$5) AS id',[actor,phone,expected,evidence,canExtend]).then(r=>r.rows[0].id)
  const events=()=>db.query('SELECT * FROM movil_collections_identity.additional_whatsapp_events(1,$1)',[admin]).then(r=>r.rows)
  const rejected=async (fn,code)=>{
    await db.query('SAVEPOINT bad_input')
    await assert.rejects(fn,e=>e.code===code)
    await db.query('ROLLBACK TO bad_input')
  }
  const phone='573000000001'
  await rejected(()=>grant(phone,null,'LAB-AUTH'),'22023') // already primary
  await db.exec(`UPDATE public."Credito" SET "clienteTelefono"='3000000002' WHERE id=1`)
  assert.equal(await bundle(),null)
  await rejected(()=>grant(phone,null,'LAB-AUTH',-1),'42501')
  await rejected(()=>grant(phone,null,null),'22023')
  const id=await grant(phone,null,'LAB-AUTH')
  assert.equal(await grant(phone,null,'LAB-AUTH'),id)
  assert.equal((await events())[0].usable,true)
  assert.equal((await db.query('SELECT "clienteTelefono" AS primary FROM public."Credito" WHERE id=1')).rows[0].primary,'3000000002')
  assert.equal(await bundle(),null) // old enquiries cannot be adopted after grant
  const query=async(text,doc='987654321')=>{
    await db.query(`UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2`,[text,row(9)])
    await db.query(`UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2`,[doc,row(10)])
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[row(10),row(11)])
    return bundle()
  }
  const alternate=await query('Liquidar crédito')
  assert.equal(alternate.alternateGrantRef,id)
  assert.deepEqual(alternate.credits.map(c=>c.id),[1])
  await db.query('SAVEPOINT old_denial')
  await db.query(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","actorKey","authorName",status) VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI','read')`,[row(92),row(11)])
  await db.query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,expected_version,outbox_id)
    VALUES($1,$2,$3,$4,$5,'FIXTURE-DENIAL',$5,'clarification',1,$6)`,[row(10),row(11),owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(92)])
  await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
    SELECT $1,"conversationId",'inbound','Liquidar crédito',clock_timestamp(),'wamid.after.denial',"metaPhoneNumberId" FROM public."AttentionMessage" WHERE id=$2`,[row(93),row(10)])
  await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[row(93),row(11)])
  assert.equal((await bundle(row(93))).alternateGrantRef,id)
  await db.query('ROLLBACK TO old_denial')
  assert.equal(await query('Liquidar crédito','55555555'),null)
  assert.equal(await query('Quiero una prórroga'),null)
  assert.equal(await query('Confirmo prórroga 2 días por 100000 el 2027-01-04'),null)
  assert.equal(await query('Quiero mi paz y salvo'),null)
  await db.exec(`INSERT INTO public."Credito"(id,folio,estado,"clienteDocumento","clienteTipoDocumento","clienteTelefono") VALUES(2,'SYNTH-2','ACTIVO','44444444','CC','3000000001'),(3,'SYNTH-3','ACTIVO','987654321','CC','3000000003')`)
  assert.deepEqual((await query('Liquidar crédito')).credits.map(c=>c.id),[1])
  assert.equal(await query('Mis últimos 3 recibos'),null)
  assert.equal(await query('Quiero mi recibo'),null)
  assert.equal(await query('Liquidar crédito','44444444'),null) // linked to credit 1
  await db.exec(`UPDATE public."Credito" SET "clienteDocumento"='11111111' WHERE id=1`)
  assert.equal(await query('Liquidar crédito','11111111'),null)
  assert.equal((await events())[0].usable,false)
  await db.exec(`UPDATE public."Credito" SET "clienteDocumento"='987654321',"clienteTelefono"='3000000009' WHERE id=1`)
  assert.equal(await query('Liquidar crédito'),null)
  await db.exec(`UPDATE public."Credito" SET "clienteTelefono"='3000000002' WHERE id=1`)
  const verified=await query('Liquidar crédito')
  assert.equal(verified.alternateCanExtend,false)
  assert.equal(verified.alternateGrantRef,id)
  const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10)]
  const digest=(await db.query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS d',args)).rows[0].d
  const turn=(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [...args,verified.version,'CLAIM-ALTERNATE-BALANCE','d'.repeat(64),'balance','El saldo vigente es de prueba.',digest,null])).rows[0]
  assert.equal(turn.result,'reserved')
  const lease=[...args.slice(0,3),turn.outbox_id,turn.lease_token]
  assert.equal(await grant(null,id),id)
  assert.equal(await grant(null,id),id)
  assert.equal((await events())[0].usable,false)
  assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',lease)).rows[0].ok,false)
  await rejected(()=>grant(phone,null,'LAB-AUTH'),'40001')
  const next=await grant(phone,null,'LAB-NEW-AUTH',admin,true)
  assert.notEqual(next,id)
  await rejected(()=>grant(null,id),'40001')
  assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',lease)).rows[0].ok,false)
  await db.query(`UPDATE public."AttentionMetaOutbox" SET status='failed' WHERE id=$1`,[turn.outbox_id])
  const extension=await query('Quiero una prórroga de 2 días')
  assert.equal(extension.alternateCanExtend,true)
  assert.equal(extension.alternateGrantRef,next)
  assert.equal(await query('Quiero mi recibo'),null)
  await db.query('SET ROLE movil_collections_identity_reader')
  await rejected(()=>db.query('SELECT * FROM movil_collections_identity.additional_whatsapp'),'42501')
  await rejected(()=>grant(null,next),'42501')
  await db.query('RESET ROLE')
}
