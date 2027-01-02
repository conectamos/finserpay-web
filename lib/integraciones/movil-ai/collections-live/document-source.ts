import 'server-only'
import {createHmac,X509Certificate} from 'node:crypto'
import {checkServerIdentity} from 'node:tls'
import {types,type PoolConfig} from 'pg'
import {regularCollectionsCreditState as validState} from './credit-context'
import {createRecoverableCollectionsPool} from './resident-pool'
import {buildAttentionPaymentReceiptPdfInput,attentionFinancialCreditNumbers,type AttentionReceiptCredit,type AttentionReceiptPayment} from '@/lib/atencion-financial-storage'
import {ATTENTION_PAYMENT_RECEIPT_CAPTION} from '@/lib/atencion-payment-receipt-core'
import {buildClientPaymentReceiptBatchPdf,buildClientPaymentReceiptPdf,type ClientPaymentReceiptPdfInput} from '@/lib/client-payment-receipt-pdf'
import {buildCreditPazYSalvoPdf,type CreditPazYSalvoPdfInput} from '@/lib/credit-paz-y-salvo-pdf'
import {buildCreditPaymentPlan} from '@/lib/credit-payment-plan'
import {resolveCreditPaymentSummary} from '@/lib/credit-factory'
import {parseCapitalPlanSnapshot} from '@/lib/credit-principal-payment'
import {colombiaDateKey} from '@/lib/colombia-date'
import type {AttentionDb} from '@/lib/atencion-storage'
import type {OwnerContext} from './executor'

type SubjectCredit={id:number;folio:string;estado:string;montoCredito:number;valorCuota:number;plazoMeses:number|null;frecuenciaPago:string;fechaPrimerPago:string|null;fechaProximoPago:string|null;pazYSalvoEmitidoAt:string|null;planCapitalVigente:unknown;abonos:Array<{id:number;valor:number;fechaAbono:string}>}
type Bundle={conversationId:string;inboundId:string;version:number;receivedAt:string;proofRef:string;ownerObservedAt:string;validUntil:string;intent:'receipt'|'paz-y-salvo';receiptLimit?:3;reportedPayment?:true;credits:[SubjectCredit]}
type Credit=AttentionReceiptCredit&{cuotaInicial:number;deliverableLabel:string|null;deviceUid:string;referenciaEquipo:string|null;imei:string;sedeNombre:string}
type Payment=AttentionReceiptPayment&{fechaEfectivaPagoVerificada:boolean}
type SourceRow={bundle:unknown;source_digest:string|null}
type RenderInput={kind:'receipt';pdf:ClientPaymentReceiptPdfInput}|{kind:'receipt-batch';receipts:ClientPaymentReceiptPdfInput[]}|{kind:'paz-y-salvo';pdf:CreditPazYSalvoPdfInput}
export type DocumentPrepared={kind:'receipt'|'paz-y-salvo';sourceDigest:string;documentDigest:string;fileName:string;caption:string;render():Promise<Uint8Array>}
export type DocumentSource={verify():Promise<boolean>;read(owner:OwnerContext,inboundId:string,exceptOutbox:string|null,expectedSourceDigest:string):Promise<DocumentPrepared|null>}
export type DocumentDatabase={readOnly<T>(operation:(transaction:AttentionDb)=>Promise<T>):Promise<T>}
type DocumentClient={query(sql:string,values?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean):void}
type DocumentPool={connect():Promise<DocumentClient>}
type DocumentPoolFactory=(config:PoolConfig)=>DocumentPool

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const sha=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const ref=(value:unknown)=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value)
const exact=(value:unknown,fields:readonly string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(key=>Object.hasOwn(value,key))
const positiveId=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const money=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&Number.isSafeInteger(Math.round(value*100))&&Math.abs(Math.round(value*100)-value*100)<0.000001
function instant(value:unknown){
  if(value instanceof Date)return value.getTime()
  if(typeof value!=='string')return NaN
  // Prisma expresses timestamp-without-time-zone values as UTC Date objects;
  // PostgreSQL's JSON projection omits the zone for these stored UTC values.
  return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(value)?value+'Z':value)
}
const creditKeys=['id','folio','estado','montoCredito','valorCuota','plazoMeses','frecuenciaPago','fechaPrimerPago','fechaProximoPago','pazYSalvoEmitidoAt','planCapitalVigente','abonos']
const bundleKeys=['conversationId','inboundId','version','receivedAt','proofRef','ownerObservedAt','validUntil','intent','credits']
const validOwner=(owner:OwnerContext)=>exact(owner,['scopeRef','ownerRevision','proofDigest'])&&ref(owner.scopeRef)&&ref(owner.ownerRevision)&&sha(owner.proofDigest)

function parseBundle(value:unknown,inboundId:string,now:Date):Bundle|null{
  const batch=!!value&&typeof value==='object'&&'receiptLimit' in value&&value.receiptLimit===3&&'intent' in value&&value.intent==='receipt'
  const reported=!!value&&typeof value==='object'&&'reportedPayment' in value&&value.reportedPayment===true&&'intent' in value&&value.intent==='receipt'&&!batch
  // The document contract accepts only the registered holder's bundle.
  const fields=batch?[...bundleKeys,'receiptLimit']:reported?[...bundleKeys,'reportedPayment']:bundleKeys
  if(!exact(value,fields)||typeof value.conversationId!=='string'||!uuid.test(value.conversationId)||value.inboundId!==inboundId||!positiveId(value.version)||!ref(value.proofRef)||value.intent!=='receipt'&&value.intent!=='paz-y-salvo'||!Array.isArray(value.credits)||value.credits.length!==1)return null
  const received=instant(value.receivedAt),observed=instant(value.ownerObservedAt),until=instant(value.validUntil),at=now.getTime()
  if(![received,observed,until,at].every(Number.isFinite)||received>at||observed>at||until<=at||at-observed>120_000||until-observed>120_000)return null
  const subject=value.credits[0]
  if(!exact(subject,creditKeys)||!positiveId(subject.id)||typeof subject.folio!=='string'||!subject.folio.trim()||subject.folio.length>80||!validState(subject.estado)||!money(subject.montoCredito)||subject.montoCredito<=0||!money(subject.valorCuota)||!Array.isArray(subject.abonos)||subject.abonos.length>10000)return null
  return value as Bundle
}

function canonical(value:unknown):unknown{
  if(value instanceof Date)return value.toISOString()
  if(Array.isArray(value))return value.map(canonical)
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([left],[right])=>left.localeCompare(right)).map(([key,item])=>[key,canonical(item)]))
  return value
}

const officialPostgresCa='382f4fad47d483576d9f640e5221549362fc99299cdfa87fde4135bd0a2eee48'
const documentUnavailable=()=>Error('Official document unavailable.')

/** Build explicit connection parameters. Never pass a DSN or its SSL query
 * parameters to the driver, and never propagate URL errors containing input. */
export function readNativeDocumentDatabaseConfig(env:NodeJS.ProcessEnv,now:Date,approvedPin=officialPostgresCa):PoolConfig{
  try{
    const url=new URL(env.DATABASE_URL??''),username=decodeURIComponent(url.username),password=decodeURIComponent(url.password),database=decodeURIComponent(url.pathname.slice(1)),port=Number(url.port||5432)
    if(!['postgres:','postgresql:'].includes(url.protocol)||!/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||!/^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/.test(username)||!password||password.length>1024||url.hash||!Number.isSafeInteger(port)||port<1||port>65535)throw documentUnavailable()
    const pem=(env.FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_PEM??'').trim(),pin=(env.FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_SHA256??'').replaceAll(':','').toLowerCase()
    if(pem.length>65536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem)||pin!==approvedPin)throw documentUnavailable()
    const ca=new X509Certificate(pem),at=now.getTime()
    if(!ca.ca||ca.issuer!==ca.subject||!ca.verify(ca.publicKey)||ca.fingerprint256.replaceAll(':','').toLowerCase()!==approvedPin||!Number.isFinite(at)||at<Date.parse(ca.validFrom)||at>=Date.parse(ca.validTo))throw documentUnavailable()
    return {host:url.hostname,port,user:username,password,database,max:1,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,statement_timeout:12_000,application_name:'finser-movil-collections-documents',
      ssl:{ca:ca.toString(),rejectUnauthorized:true,servername:url.hostname,checkServerIdentity:(hostname,certificate)=>hostname===url.hostname?checkServerIdentity(url.hostname,certificate):documentUnavailable()},
      types:{getTypeParser(oid,format){return oid===1114&&format!=='binary'?(value:string)=>new Date(value.replace(' ','T')+'Z'):types.getTypeParser(oid,format)}}}
  }catch{throw documentUnavailable()}
}

export function createDocumentReadOnlyDatabase(configure:()=>PoolConfig,makePool:DocumentPoolFactory=config=>createRecoverableCollectionsPool(config) as unknown as DocumentPool):DocumentDatabase{
  let config:PoolConfig|undefined,pool:DocumentPool|undefined
  return {async readOnly<T>(operation:(transaction:AttentionDb)=>Promise<T>){
    let client:DocumentClient|undefined,complete=false
    try{
      config??=configure();pool??=makePool(config);client=await pool.connect()
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const {rows}=await client.query(`SELECT session_user::text AS login,current_user::text AS role,current_setting('transaction_read_only')='on' AS read_only,
        EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)
      const session=rows[0] as Record<string,unknown>|undefined
      if(rows.length!==1||!session||session.login!==config.user||session.role!==config.user||session.read_only!==true||session.encrypted!==true)throw documentUnavailable()
      const tx:AttentionDb={async $queryRawUnsafe<R>(sql:string,...values:unknown[]){return (await client!.query(sql,values)).rows as R}}
      const result=await operation(tx)
      await client.query('COMMIT');complete=true;return result
    }catch{throw documentUnavailable()}
    finally{if(client){if(!complete)await client.query('ROLLBACK').catch(()=>undefined);client.release(!complete)}}
  }}
}

const documentSessionSql=`WITH procedures AS (
  SELECT to_regprocedure(signature) AS oid FROM unnest(ARRAY['movil_collections_identity.read_bundle(text,text,text,uuid,uuid)','movil_collections_identity.source_digest(text,text,text,uuid,uuid)']) signature
), required_tables AS (
  SELECT to_regclass(name) AS oid FROM unnest(ARRAY['public."Credito"','public."CreditoAbono"','public."Sede"']) name
), optional_tables AS (
  SELECT to_regclass(name) AS oid FROM unnest(ARRAY['public."CreditSadminRegistration"','public."CreditPrincipalPaymentRevision"','public."WompiPaymentIntent"','public."CreditAresReconciliation"']) name
)
SELECT current_user::text AS role,session_user::text AS login,current_setting('transaction_read_only')='on' AS read_only,
  EXISTS(SELECT FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted,
  EXISTS(SELECT FROM pg_catalog.pg_roles WHERE rolname=current_user AND rolcanlogin) AS login_role,
  COALESCE(has_schema_privilege(current_user,to_regnamespace('movil_collections_identity'),'USAGE'),false) AS schema_usage,
  (SELECT count(*)=2 AND bool_and(COALESCE(p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog'] AND has_function_privilege(current_user,p.oid,'EXECUTE'),false)) FROM procedures f LEFT JOIN pg_catalog.pg_proc p ON p.oid=f.oid) AS scoped_functions,
  (SELECT bool_and(oid IS NOT NULL AND COALESCE(has_table_privilege(current_user,oid,'SELECT'),false)) FROM required_tables) AS required_reads,
  (SELECT bool_and(oid IS NULL OR COALESCE(has_table_privilege(current_user,oid,'SELECT'),false)) FROM optional_tables) AS optional_reads`

async function verifiedDocumentSession(tx:AttentionDb){
  const rows=await tx.$queryRawUnsafe<Record<string,unknown>[]>(documentSessionSql)
  const row=rows[0]
  return rows.length===1&&typeof row?.role==='string'&&row.role.length>0&&row.role===row.login&&['read_only','encrypted','login_role','schema_usage','scoped_functions','required_reads','optional_reads'].every(key=>row[key]===true)
}

/** The institutional SQL function authorizes one exact current native inbound,
 * owner revision, recipient and credit context before any sensitive reads.
 * The wider FINSER application role is used only inside the read-only snapshot. */
export function createCollectionsDocumentSource(input:{
  enabled:boolean;database:DocumentDatabase;referenceKey:Uint8Array;clock?:()=>Date;
  renderReceipt?:(pdf:ClientPaymentReceiptPdfInput)=>Promise<Uint8Array>;
  renderReceiptBatch?:(receipts:ClientPaymentReceiptPdfInput[])=>Promise<Uint8Array>;
  renderCertificate?:(pdf:CreditPazYSalvoPdfInput)=>Promise<Uint8Array>;
}):DocumentSource{
  if(input.referenceKey.byteLength!==32||input.referenceKey.every(value=>value===0))throw Error('Invalid document reference key.')
  const clock=input.clock??(()=>new Date())
  const secret=Buffer.from(input.referenceKey)
  const digest=(sourceDigest:string,document:RenderInput)=>createHmac('sha256',secret).update(JSON.stringify(canonical(['finser-collections-document-v1',sourceDigest,document]))).digest('hex')
  return {async verify(){if(!input.enabled)return false;try{return await input.database.readOnly(verifiedDocumentSession)}catch{return false}},
    async read(owner,inboundId,exceptOutbox,expectedSourceDigest){
    if(!input.enabled||!validOwner(owner)||!uuid.test(inboundId)||exceptOutbox!==null&&!uuid.test(exceptOutbox)||!sha(expectedSourceDigest))return null
    try{
      const document=await input.database.readOnly(async tx=>{
        if(!await verifiedDocumentSession(tx))return null
        const at=clock()
        const rows=await tx.$queryRawUnsafe<SourceRow[]>(`SELECT movil_collections_identity.read_bundle($1,$2,$3,$4::uuid,$5::uuid) AS bundle,
          movil_collections_identity.source_digest($1,$2,$3,$4::uuid,$5::uuid) AS source_digest`,owner.scopeRef,owner.ownerRevision,owner.proofDigest,inboundId,exceptOutbox)
        if(rows.length!==1||rows[0].source_digest!==expectedSourceDigest)return null
        const bundle=parseBundle(rows[0].bundle,inboundId,at)
        if(!bundle)return null
        const subject=bundle.credits[0]
        const credits=await tx.$queryRawUnsafe<Credit[]>(`SELECT c.id,c.folio,c.estado,c."clienteNombre",regexp_replace(c."clienteDocumento",'[[:space:].-]','','g') AS "clienteDocumento",
          NULL::text AS "clienteTipoDocumento",NULL::text AS "clienteTelefono",c."montoCredito",c."valorCuota",
          c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",c."planCapitalVigente",c."cuotaInicial",
          CASE WHEN $4::boolean THEN c."deliverableLabel" END AS "deliverableLabel",CASE WHEN $4 THEN c."deviceUid" END AS "deviceUid",
          CASE WHEN $4 THEN c."referenciaEquipo" END AS "referenciaEquipo",CASE WHEN $4 THEN c.imei END AS imei,CASE WHEN $4 THEN s.nombre END AS "sedeNombre" FROM public."Credito" c
          LEFT JOIN public."Sede" s ON s.id=c."sedeId" WHERE c.id=$1 AND c.folio=$2 AND c.estado=$3 LIMIT 2`,subject.id,subject.folio,subject.estado,bundle.intent==='paz-y-salvo')
        if(credits.length!==1)return null
        const credit=credits[0]
        if(credit.id!==subject.id||credit.folio!==subject.folio||credit.estado!==subject.estado||!validState(credit.estado)||typeof credit.clienteNombre!=='string'||!credit.clienteNombre.trim()||typeof credit.clienteDocumento!=='string'||!/^\d{5,15}$/.test(credit.clienteDocumento.trim())||!money(credit.montoCredito)||credit.montoCredito!==subject.montoCredito||!money(credit.valorCuota)||credit.valorCuota!==subject.valorCuota)return null
        const active=await tx.$queryRawUnsafe<Payment[]>(`SELECT id,"creditoId",valor,"fechaAbono","createdAt","metodoPago",observacion,"fechaEfectivaPagoVerificada"
          FROM public."CreditoAbono" WHERE "creditoId"=$1 AND upper(trim(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
          ORDER BY "fechaAbono",id LIMIT 10001`,credit.id)
        if(active.length>10000||active.length!==subject.abonos.length||active.some((payment,index)=>payment.creditoId!==credit.id||!positiveId(payment.id)||!money(payment.valor)||payment.valor<=0||
          payment.id!==subject.abonos[index]?.id||payment.valor!==subject.abonos[index]?.valor||instant(payment.fechaAbono)!==instant(subject.abonos[index]?.fechaAbono)||!Number.isFinite(instant(payment.fechaAbono))||!Number.isFinite(instant(payment.createdAt))||typeof payment.fechaEfectivaPagoVerificada!=='boolean'))return null
        if(bundle.intent==='receipt'){
          if(bundle.receiptLimit===3){
            const recent=active.slice(-3).reverse()
            if(!recent.length||recent.some(payment=>!payment.fechaEfectivaPagoVerificada||instant(payment.fechaAbono)>at.getTime()))return null
            const receipts:ClientPaymentReceiptPdfInput[]=[]
            for(const payment of recent){
              const official=await buildAttentionPaymentReceiptPdfInput(tx,credit,payment,active)
              receipts.push(official.pdf)
            }
            return {kind:'receipt-batch',receipts} as const
          }
          // A pending latest payment must not silently produce an older receipt.
          const latest=active.at(-1)
          if(!latest||latest.fechaEfectivaPagoVerificada!==true||instant(latest.fechaAbono)>at.getTime())return null
          if(bundle.reportedPayment){
            const paymentDay=Date.parse(colombiaDateKey(new Date(instant(latest.fechaAbono)))+'T00:00:00Z')
            const requestedDay=Date.parse(colombiaDateKey(new Date(instant(bundle.receivedAt)))+'T00:00:00Z')
            if(!Number.isFinite(paymentDay)||!Number.isFinite(requestedDay)||paymentDay>requestedDay||requestedDay-paymentDay>2*86_400_000)return null
          }
          const official=await buildAttentionPaymentReceiptPdfInput(tx,credit,latest,active)
          return {kind:'receipt',pdf:official.pdf} as const
        }
        const issued=instant(credit.pazYSalvoEmitidoAt)
        if(credit.estado.trim().toUpperCase()!=='PAZ_Y_SALVO'||!Number.isFinite(issued)||issued>at.getTime()||!money(credit.cuotaInicial)||active.some(payment=>!payment.fechaEfectivaPagoVerificada||instant(payment.fechaAbono)>at.getTime()))return null
        if(credit.planCapitalVigente!==null&&!parseCapitalPlanSnapshot(credit.planCapitalVigente))return null
        if(credit.planCapitalVigente===null&&(!positiveId(credit.plazoMeses)||credit.plazoMeses>500||!credit.frecuenciaPago||credit.valorCuota<=0||!Number.isFinite(instant(credit.fechaPrimerPago))))return null
        // Confirm the official balance without the settled-state override: an
        // old issuance timestamp cannot make a balance disappear by itself.
        const plan=buildCreditPaymentPlan({...credit,abonos:active,settled:false,today:at})
        const summary=resolveCreditPaymentSummary({montoCredito:credit.montoCredito,cuotaInicial:credit.cuotaInicial,totalAbonado:active.reduce((sum,payment)=>sum+payment.valor,0),abonosCount:active.length})
        if(plan.estadoPago!=='PAGADO'||plan.saldoPendiente!==0||Math.round(summary.saldoPendiente*100)!==0||typeof credit.sedeNombre!=='string'||!credit.sedeNombre.trim())return null
        const numbers=await attentionFinancialCreditNumbers(tx,[credit])
        const pdf:CreditPazYSalvoPdfInput={clienteDocumento:credit.clienteDocumento,clienteNombre:credit.clienteNombre,deliverableLabel:credit.deliverableLabel,deviceUid:credit.deviceUid,
          equipo:credit.referenciaEquipo,estado:'PAZ_Y_SALVO',folio:credit.folio,numeroCreditoVisible:numbers.get(credit.id)||credit.folio,imei:credit.imei,issuedAt:new Date(issued),issuer:'FINSER PAY',referenciaPago:null,sedeNombre:credit.sedeNombre}
        return {kind:'paz-y-salvo',pdf} as const
      })
      if(!document)return null
      const receipt=document.kind==='receipt'
      const batch=document.kind==='receipt-batch'
      return {kind:batch?'receipt':document.kind,sourceDigest:expectedSourceDigest,documentDigest:digest(expectedSourceDigest,document),
        fileName:batch?'recibos-pago-finser.pdf':receipt?'recibo-pago-finser.pdf':'paz-y-salvo-finser.pdf',caption:batch?'Tus últimos recibos de pago registrados en FINSER PAY.':receipt?ATTENTION_PAYMENT_RECEIPT_CAPTION:'Tu certificado de paz y salvo emitido por FINSER PAY.',
        async render(){
          const rendered=document.kind==='receipt-batch'?await(input.renderReceiptBatch??buildClientPaymentReceiptBatchPdf)(document.receipts):document.kind==='receipt'?await(input.renderReceipt??buildClientPaymentReceiptPdf)(document.pdf):await(input.renderCertificate??buildCreditPazYSalvoPdf)(document.pdf)
          const bytes=new Uint8Array(rendered)
          if(bytes.length<5||bytes.length>10_000_000||Buffer.from(bytes.subarray(0,5)).toString('ascii')!=='%PDF-')throw Error('Official document unavailable.')
          return bytes
        }}
    }catch{return null}
  }}
}

export function createNativeCollectionsDocumentSource(input:{enabled:boolean;referenceKey:Uint8Array;clock?:()=>Date}){
  return createCollectionsDocumentSource({...input,database:createDocumentReadOnlyDatabase(()=>readNativeDocumentDatabaseConfig(process.env,(input.clock??(()=>new Date()))()))})
}
