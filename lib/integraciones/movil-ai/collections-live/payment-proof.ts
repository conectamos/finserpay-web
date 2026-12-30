import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import sharp from 'sharp'
import type {CreditProjection} from './credit-context'

export type PaymentProofDescriptor={mediaId:string;mimeType:'image/jpeg'|'image/png';sha256:string|null}
type PaymentClaim={day:string;amountCents:number}
type PaymentDownload=(input:{mediaId:string;maxBytes:number})=>Promise<{bytes:Uint8Array;mimeType:string;status:number}|null>
export type PaymentOcr=(bytes:Uint8Array)=>Promise<string|null>
export type PaymentProofDownload=PaymentDownload
type Inspection={state:'pending'}|{state:'ready';claim:PaymentClaim|null}
const maxImageBytes=5*1024*1024
const maxOcrText=24_000
const maxPaymentCents=100_000_000_000
const months:Record<string,number>={enero:1,ene:1,febrero:2,feb:2,marzo:3,mar:3,abril:4,abr:4,mayo:5,may:5,junio:6,jun:6,julio:7,jul:7,agosto:8,ago:8,septiembre:9,sept:9,sep:9,setiembre:9,octubre:10,oct:10,noviembre:11,nov:11,diciembre:12,dic:12}
const clean=(value:string)=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',minimumFractionDigits:0,maximumFractionDigits:2})
const dates=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
const displayDate=(day:string)=>dates.format(new Date(day+'T00:00:00Z'))

function paymentDate(day:string,month:string|number,year:string){
  const y=Number(year),m=Number(month),d=Number(day)
  if(!Number.isInteger(y)||y<2000||y>2100||!Number.isInteger(m)||m<1||m>12||!Number.isInteger(d)||d<1||d>31)return null
  const instant=new Date(Date.UTC(y,m-1,d))
  return instant.getUTCFullYear()===y&&instant.getUTCMonth()===m-1&&instant.getUTCDate()===d?instant.toISOString().slice(0,10):null
}

/** Colombian amounts, including the thousands and decimal separators used by
 * receipts. An irregular grouping is rejected instead of guessing a value. */
function paymentAmount(value:string):number|null{
  const raw=value.trim().replace(/^(?:cop\s*)?\$\s*/i,'').replace(/\s*cop$/i,'')
  if(/\s/.test(raw)&&!/^\d{1,3}(?: \d{3})+(?:[.,]\d{1,2})?$/.test(raw))return null
  const input=raw.replace(/ /g,'')
  if(!/^\d[\d.,]*$/.test(input)||input.length>24)return null
  let integer=input,fraction=''
  const decimal=input.match(/([.,])(\d{1,2})$/)
  if(decimal){integer=input.slice(0,-decimal[0].length);fraction=decimal[2]}
  const thousands=integer.match(/[.,]/)?.[0]
  if(thousands){
    if(decimal?.[1]===thousands||!new RegExp('^\\d{1,3}(?:\\'+thousands+'\\d{3})+$').test(integer))return null
    integer=integer.split(thousands).join('')
  }
  if(!/^\d+$/.test(integer))return null
  const cents=Number(integer)*100+Number(fraction.padEnd(2,'0'))
  return Number.isSafeInteger(cents)&&cents>0&&cents<=maxPaymentCents?cents:null
}

export function readTypedPaymentClaim(text:string):PaymentClaim|null{
  const match=clean(text).match(/^validar (?:el )?pago del (\d{2})\/(\d{2})\/(\d{4}) por \$?([\d., ]{1,24})$/)
  if(!match)return null
  const day=paymentDate(match[1],match[2],match[3]),amountCents=paymentAmount(match[4])
  return day&&amountCents!==null?{day,amountCents}:null
}

const amountLabel=/^(?:valor(?: de (?:venta|la (?:transferencia|transaccion)|pago|envio)| enviado| transferido| pagado)?|monto(?: enviado| transferido| pagado| de la transferencia)?|importe(?: enviado)?|total (?:enviado|pagado|transferido))\s*[:.]?\s*/
const dateLabel=/^(?:fecha(?: de (?:la )?(?:transferencia|transaccion|pago|venta|envio))?|fecha y hora|dia de pago)\s*[:.]?\s*/
const receiptWord=/\b(?:comprobante|transferencia|transaccion|envio|enviado|nequi|bancolombia|daviplata|bre-b|pago|valor de venta)\b/
function receiptDate(value:string){
  const found=new Set<string|null>()
  for(const item of value.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g))found.add(paymentDate(item[3],item[2],item[1]))
  for(const item of value.matchAll(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})\b/g))found.add(paymentDate(item[1],item[2],item[3]))
  for(const item of value.matchAll(/\b(\d{1,2})\s+(?:de\s+)?([a-z]+)\.?\s+(?:de\s+)?(\d{4})\b/g))found.add(months[item[2]]?paymentDate(item[1],months[item[2]],item[3]):null)
  return found.size===1?[...found][0]:null
}

/** The OCR result is untrusted. Extract only one clearly labelled date and
 * amount. Do not infer the transaction reference, sender, credit or identity. */
export function readPaymentProofText(text:string):PaymentClaim|null{
  if(typeof text!=='string'||!text.length||text.length>maxOcrText)return null
  const lines=clean(text).split(/\r?\n/).map(line=>line.trim()).filter(Boolean)
  if(!receiptWord.test(lines.join(' ')))return null
  const amounts=new Set<number>(),days=new Set<string>()
  for(const [index,line] of lines.entries()){
    const label=line.match(amountLabel)
    if(label){
      const amount=line.slice(label[0].length).trim()||lines[index+1]||''
      const numeric=amount.match(/^(?:cop\s*)?\$?\s*(\d[\d., ]*)(?:\s*cop)?$/i)
      const parsed=numeric?paymentAmount(numeric[1]):null
      if(parsed===null)return null
      amounts.add(parsed)
    }
    const date=line.match(dateLabel)
    if(date){
      const parsed=receiptDate(line.slice(date[0].length).trim()||lines[index+1]||'')
      if(!parsed)return null
      days.add(parsed)
    }
  }
  if(amounts.size!==1||days.size!==1)return null
  return {day:[...days][0],amountCents:[...amounts][0]}
}

/** Local, isolated OCR. The media is supplied via stdin to a fixed executable,
 * never a URL, shell command or caller-controlled file. No raw text is logged. */
export async function recognizePaymentProof(bytes:Uint8Array):Promise<string|null>{
  if(!bytes.length||bytes.length>maxImageBytes)return null
  let normalized:Buffer
  try{
    const image=sharp(bytes,{limitInputPixels:16_000_000,failOn:'error',pages:1}).timeout({seconds:3})
    const metadata=await image.metadata()
    if(metadata.format!=='png'&&metadata.format!=='jpeg')return null
    normalized=await image.rotate().resize({width:1400,height:2100,fit:'inside'}).greyscale().normalize().png().toBuffer()
    if(!normalized.length||normalized.length>5*1024*1024)return null
  }catch{return null}
  return new Promise(resolve=>{
    const child=spawn('/usr/bin/tesseract',['stdin','stdout','-l','spa','--psm','6'],{
      stdio:['pipe','pipe','ignore'],env:{NODE_ENV:'production',LANG:'C.UTF-8',OMP_THREAD_LIMIT:'1'},windowsHide:true
    })
    const chunks:Buffer[]=[];let length=0,finished=false
    const complete=(value:string|null)=>{if(finished)return;finished=true;clearTimeout(timer);resolve(value)}
    const stop=()=>{child.kill('SIGKILL');complete(null)}
    const timer=setTimeout(stop,7000)
    timer.unref?.()
    child.stdout.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>maxOcrText){stop();return}chunks.push(chunk)})
    child.once('error',()=>complete(null))
    child.stdin.on('error',()=>stop())
    child.once('close',code=>complete(code===0?Buffer.concat(chunks).toString('utf8'):null))
    child.stdin.end(normalized)
  })
}

/** One current verified projection can start one bounded job. The cache holds
 * only the extracted date/amount for a short time; every ledger read and send
 * still uses the current native source digest and unchanged identity checks. */
export function createPaymentProofReader(download:PaymentDownload,ocr:PaymentOcr=recognizePaymentProof,clock=()=>Date.now()){
  const inspections=new Map<string,{inspection:Inspection;expires:number}>()
  let running=0
  return {
    inspect(sourceKey:string,proof:PaymentProofDescriptor):Inspection{
      const now=clock()
      for(const [key,entry] of inspections)if(entry.inspection.state==='ready'&&entry.expires<now)inspections.delete(key)
      const key=createHash('sha256').update(JSON.stringify([sourceKey,proof])).digest('hex')
      const previous=inspections.get(key)
      if(previous){
        if(previous.inspection.state==='pending'&&previous.expires<now){previous.inspection={state:'ready',claim:null};previous.expires=now+120_000}
        return previous.inspection
      }
      // Preserve other resident conversations when multiple pictures arrive.
      if(running>=2)return{state:'pending'}
      if(inspections.size>=128){const first=[...inspections.entries()].find(([,entry])=>entry.inspection.state==='ready');if(first)inspections.delete(first[0])}
      const entry:{inspection:Inspection;expires:number}={inspection:{state:'pending'},expires:now+30_000}
      inspections.set(key,entry);running++
      void(async()=>{
        try{
          const item=await download({mediaId:proof.mediaId,maxBytes:maxImageBytes})
          if(!item||item.status!==200||item.mimeType!==proof.mimeType||item.bytes.length<=0||item.bytes.length>maxImageBytes)return null
          if(proof.sha256!==null&&createHash('sha256').update(item.bytes).digest('hex')!==proof.sha256)return null
          const text=await ocr(item.bytes)
          return text===null?null:readPaymentProofText(text)
        }catch{return null}
      })().then(claim=>{if(entry.inspection.state==='pending'){entry.inspection={state:'ready',claim};entry.expires=clock()+120_000}}).finally(()=>{running--})
      return entry.inspection
    }
  }
}

const typedHelp='Escríbeme, por ejemplo: Validar el pago del 08/01/2025 por $72.450,75 (con la fecha y el valor de tu comprobante).'
export function paymentProofSummary(records:CreditProjection[],claim:PaymentClaim|null,mode:'proof'|'typed'|'general'){
  if(!records.length)return null
  const matches=records.flatMap(credit=>credit.pagosVerificables??[])
  if(claim){
    const exact=matches.filter(payment=>payment.fecha===claim.day&&Math.round(payment.valor*100)===claim.amountCents)
    if(exact.length===1)return `💚 En FINSER PAY encontré un pago registrado por ${cop.format(claim.amountCents/100)} el ${displayDate(claim.day)}, que coincide con la fecha y el valor informados. Si necesitas revisar otro pago, aquí estoy.`
    if(exact.length>1)return `Encontré más de un pago con esa misma fecha y valor. No puedo distinguir cuál corresponde a tu comprobante. Si quieres identificar uno de ellos, un asesor puede revisar la referencia de la transacción.`
    return `Por ahora no puedo confirmar un pago con esa fecha y valor (${cop.format(claim.amountCents/100)} del ${displayDate(claim.day)}). Si acabas de pagar, puedes volver a consultar cuando se actualice el registro. Conserva tu comprobante.`
  }
  if(mode!=='general')return `Gracias por compartir la información. Necesito confirmar la fecha y el valor para revisar ese pago en FINSER PAY. ${typedHelp}`
  return `Para revisar si ese pago ya aparece en FINSER PAY, necesito la fecha y el valor. También puedes responder al comprobante correspondiente. ${typedHelp}`
}
