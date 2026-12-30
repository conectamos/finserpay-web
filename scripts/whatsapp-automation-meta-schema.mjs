import { readFile } from "node:fs/promises";

const expectedV1Templates=["bienvenida","finser_bienvenida_plan_v1","1_dia_falta","hoyvence","vencehoy","data","2dias","cuotavencida","bloqueo","prorroga_activada","prorroga_activada_v2","prorroga_activada_v3","prorroga_incumplida"].sort();
const welcomeV2="finser_bienvenida_plan_v2";
const permissionTemplate="finser_permiso_plan_v1";
const expectedV2Templates=[...expectedV1Templates,welcomeV2,permissionTemplate].sort();
const expectedV3Templates=[...expectedV2Templates,"finser_bienvenida_plan_v4","finser_bienvenida_conectamos_v1"].sort();
const expectedV5Templates=[...expectedV3Templates,"finser_bienvenida_plan_v5"].sort();
const newerTemplates=expectedV5Templates.filter(name=>!expectedV1Templates.includes(name));
const sameTemplates=(left,right)=>JSON.stringify(left)===JSON.stringify(right);
const namesFromCheck=definition=>[...definition.matchAll(/'([^']+)'/g)].map(match=>match[1]).sort();

async function templateConstraint(client) {
  const {rows}=await client.query(`SELECT pg_get_constraintdef(c.oid) AS definition,c.convalidated AS valid
    FROM pg_catalog.pg_constraint c WHERE c.conrelid=to_regclass('public."WhatsAppAutomationMetaOutbox"')
      AND c.conname='WhatsAppAutomationMetaOutbox_templateName_check' AND c.contype='c'`);
  return rows.length===1&&typeof rows[0].definition==="string"?{names:namesFromCheck(rows[0].definition),valid:rows[0].valid===true}:null;
}

async function permissionIndex(client) {
  const {rows}=await client.query(`SELECT i.indisvalid AS valid,i.indisready AS ready,am.amname AS method,
    pg_get_expr(i.indpred,i.indrelid) AS predicate,ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(id,position)
      JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.id ORDER BY k.position) AS columns
    FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid JOIN pg_am am ON am.oid=x.relam
    WHERE i.indexrelid=to_regclass('public."WhatsAppAutomationMetaOutbox_welcome_permission"') AND i.indrelid='public."WhatsAppAutomationMetaOutbox"'::regclass`);
  if(rows.length===0)return false;
  if(rows.length!==1||!rows[0].valid||!rows[0].ready||rows[0].method!=="btree"||rows[0].predicate!=="(\"templateName\" = 'finser_permiso_plan_v1'::text)"||
    JSON.stringify(rows[0].columns)!==JSON.stringify(["operationKey","createdAt"]))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_PERMISSION_INDEX");
  return true;
}

function validVersion(current) {
  return current?.valid&&[expectedV1Templates,expectedV2Templates,expectedV3Templates,expectedV5Templates].some(version=>sameTemplates(current.names,version));
}
function includesVersion(current,expected) {
  return expected.every(name=>current.names.includes(name));
}

/** Run inside the caller's controlled installation transaction. Do not queue
 * an exclusive lock behind a live sender; the caller retries after rollback. */
async function installWelcomeTemplates(client,expected) {
  let current=await templateConstraint(client);
  if(!validVersion(current))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES");
  let indexed=await permissionIndex(client);
  if(includesVersion(current,expected)&&indexed)return;
  await client.query('LOCK TABLE public."WhatsAppAutomationMetaOutbox" IN ACCESS EXCLUSIVE MODE NOWAIT');
  current=await templateConstraint(client);
  if(!validVersion(current))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES");
  indexed=await permissionIndex(client);
  if(!includesVersion(current,expected))await client.query(`ALTER TABLE public."WhatsAppAutomationMetaOutbox"
    DROP CONSTRAINT "WhatsAppAutomationMetaOutbox_templateName_check",
    ADD CONSTRAINT "WhatsAppAutomationMetaOutbox_templateName_check"
    CHECK("templateName" IN (${expected.map(name=>"'"+name+"'").join(",")}))`);
  if(!indexed)await client.query(`CREATE INDEX "WhatsAppAutomationMetaOutbox_welcome_permission" ON public."WhatsAppAutomationMetaOutbox"("operationKey","createdAt") WHERE "templateName"='finser_permiso_plan_v1'`);
  const installed=await templateConstraint(client);
  if(!validVersion(installed)||!includesVersion(installed,expected))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES");
  if(!await permissionIndex(client))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_PERMISSION_INDEX");
}
export async function installWelcomeV2Template(client) {
  await installWelcomeTemplates(client,expectedV2Templates);
}
export async function installWelcomeV3Templates(client) {
  await installWelcomeTemplates(client,expectedV3Templates);
}
export async function installWelcomeV5Templates(client) {
  await installWelcomeTemplates(client,expectedV5Templates);
}

export async function installWhatsAppAutomationMetaSchema(client,{welcomeV2Enabled=false,welcomeV3Enabled=false,welcomeV5Enabled=false}={}) {
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '120s'");
  await client.query("SELECT pg_advisory_lock(hashtext('finserpay-whatsapp-automation-meta-schema'))");
  const existing=await templateConstraint(client);
  // The original manifest handles all previously supported legacy allowlists.
  // Any newer template requires an exact validated version, including partial
  // upgrades, so a legacy verification can never downgrade an upgraded queue.
  if(existing?.names.some(name=>newerTemplates.includes(name))) {
    if(!validVersion(existing)) throw new Error("WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES");
  } else {
    await client.query(await readFile(new URL("./setup-whatsapp-automation-meta.sql",import.meta.url),"utf8"));
  }
  if(welcomeV2Enabled||welcomeV3Enabled||welcomeV5Enabled) {
    await client.query("BEGIN");
    try {
      await (welcomeV5Enabled?installWelcomeV5Templates:welcomeV3Enabled?installWelcomeV3Templates:installWelcomeV2Template)(client);
      await client.query("COMMIT");
    }
    catch(error){await client.query("ROLLBACK");throw error;}
  }
  const {rows}=await client.query(`SELECT a.attname::text AS name,pg_catalog.format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS required
    FROM pg_catalog.pg_attribute a WHERE a.attrelid='public."WhatsAppAutomationMetaOutbox"'::regclass AND a.attnum>0 AND NOT a.attisdropped`);
  const required={id:"uuid",operationKey:"text",provider:"text",fingerprint:"text",templateName:"text",language:"text",phoneNumberId:"text",wabaId:"text",contactId:"text",bodyParameters:"jsonb",conversationId:"uuid",messageId:"uuid",renderedText:"text",status:"text",createdAt:"timestamp with time zone",updatedAt:"timestamp with time zone"};
  const optional={headerImageUrl:"text",templateMetadata:"jsonb",uploadedMediaId:"text",mediaMimeType:"text",wamid:"text",leaseToken:"uuid",leaseUntil:"timestamp with time zone",sendStartedAt:"timestamp with time zone",acceptedAt:"timestamp with time zone",deliveryAt:"timestamp with time zone",errorCode:"text"};
  for(const [name,type] of Object.entries({...required,...optional})) {
    const column=rows.find(row=>row.name===name);
    if(!column || column.type!==type || column.required!==Object.hasOwn(required,name))throw new Error(`WHATSAPP_AUTOMATION_SCHEMA_COLUMN_${name}`);
  }
  const {rows:keys}=await client.query(`SELECT c.conname AS name,pg_get_constraintdef(c.oid) AS definition,c.contype AS kind,ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(id,position)
    JOIN pg_catalog.pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.id ORDER BY k.position) AS columns,
    c.confrelid::regclass::text AS target,c.convalidated AS valid FROM pg_catalog.pg_constraint c WHERE c.conrelid='public."WhatsAppAutomationMetaOutbox"'::regclass`);
  const has=(kind,columns,target)=>keys.some(row=>row.kind===kind && row.valid && JSON.stringify(row.columns)===JSON.stringify(columns) && (!target || row.target===target));
  if(!has("p",["id"]) || !has("u",["operationKey"]) || !has("u",["phoneNumberId","wamid"])
    || !has("f",["conversationId"],'"AttentionConversation"') || !has("f",["messageId"],'"AttentionMessage"'))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_KEYS");
  const templateCheck=keys.find(row=>row.name==="WhatsAppAutomationMetaOutbox_templateName_check"&&row.kind==="c"&&row.valid);
  const templateNames=templateCheck?namesFromCheck(templateCheck.definition):[];
  const minimum=welcomeV5Enabled?expectedV5Templates:welcomeV3Enabled?expectedV3Templates:welcomeV2Enabled?expectedV2Templates:expectedV1Templates;
  const installed={valid:templateCheck?.valid,names:templateNames};
  if(!validVersion(installed)||!includesVersion(installed,minimum))throw new Error("WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES");
}
