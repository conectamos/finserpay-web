import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import ts from "typescript";
import { verifyVisible } from "../scripts/auco-visible.mjs";

const signer = { name: "CLIENTE SINTETICO", identification: "1000000000", code: "DEMO_01009" };
const stamp = "0123456789abcdef".repeat(4);
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const policy = "six-photo-v2";

async function specimen(variant) {
  const doc = new PDFDocument({ size:"A4", margin:0, autoFirstPage:false });
  const chunks=[];
  doc.on("data",data => chunks.push(data));
  const done=new Promise(resolve => doc.on("end",()=>resolve(Buffer.concat(chunks))));
  const values = Buffer.alloc(144*256);
  // Procedural test texture. No camera images or identifiable people.
  for (let y=0;y<256;y++) for(let x=0;x<144;x++) values[y*144+x]=30+((x*2+y+x*y%39)%186);
  if (variant === "initials") values.fill(140);
  const png = await sharp(values,{raw:{width:144,height:256,channels:1}}).png().toBuffer();
  const font="public/pdf-fonts/Geist-Regular.ttf";
  for(let i=1;i<=6;i++) {
    doc.addPage().font(font).fontSize(9).text("Folio sintético " + i, 36, 36);
    doc.text(signer.identification, 36, 58);
    const bottom=doc.page.height;
    doc.fontSize(7).text(signer.name,36,bottom-76);
    if(!variant) continue;
    if(i===2 && variant==="extra") doc.text("cambio",40,144);
    if(i!==4 || variant!=="missing") doc.fontSize(15).text("PRUEBA DE FIRMA",40,bottom-120);
    doc.fontSize(5).text(i===5 && variant==="hash"?"b".repeat(64):stamp,40,bottom-9);
  }
  if(variant) {
    doc.addPage({size:"LETTER",margin:0}).font(font).fontSize(12);
    doc.text("Certificado de firma",100,44);
    doc.text("Autenticidad",63.4,164);
    doc.text(signer.name,180,194).text("Foto",180,210);
    doc.text("Número de documento: "+signer.code,50,410);
    doc.fontSize(9).text("Hash del documento: "+stamp,50,441);
    if (variant === "letter-portrait") {
      doc.image(png, 63.3, 183.3, { width: 94.1, height: 167 });
    } else if (variant === "letter-short") {
      doc.image(png, 63.3, 178, { width: 90.6, height: 161 });
    } else if (variant === "letter-mid-size") {
      doc.image(png, 63.2, 181.35, { width: 92.94, height: 164.97 });
    } else if (variant === "letter-mid-size-shifted") {
      doc.image(png, 63.2, 177, { width: 92.94, height: 164.97 });
    } else if (variant === "letter-wrong-position") {
      doc.image(png, 63.3, 186.5, { width: 90.6, height: 161 });
    } else if (variant === "letter-wrong-ratio") {
      doc.image(png, 63.3, 178, { width: 92.5, height: 159 });
    } else if (variant === "distorted-portrait") {
      doc.image(png, 63.3, 183.3, { width: 98.4, height: 166.1 });
    } else if (variant !== "photo") {
      doc.image(png, 63.4, 186.5, { width: 96, height: 170.5 });
    }
    if(variant==="initials") doc.text("CS",90,240);
    if(variant==="annex") doc.addPage();
  }
  doc.end();
  return done;
}

test("valida el certificado, foto, seis marcas y seis sellos sobre datos sintéticos",async()=>{
  const original=await specimen(), signed=await specimen("valid");
  const result=await verifyVisible(original,signed,signer);
  assert.deepEqual(result,{policy,markedPages:6,stampedPages:6,certificatePages:1,certificatePhoto:true,
    signerMatched:true,originalSha256:digest(original),signedSha256:digest(signed)});
  const frame=bytes=>{
    const size=Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    return [size,bytes];
  };
  const child=spawnSync(process.execPath,["--max-old-space-size=256","scripts/auco-visible.mjs"],{
    input:Buffer.concat([original,signed,Buffer.from(JSON.stringify(signer))].flatMap(frame)),
    timeout:25000,windowsHide:true,
  });
  assert.equal(child.status,0,child.stderr.toString());
  assert.deepEqual(JSON.parse(child.stdout),result);
  for(const patch of [{code:"INCORRECTO"},{name:"OTRA PERSONA"},{identification:"1000000001"}]){
    await assert.rejects(verifyVisible(original,signed,{...signer,...patch}),/REVIEW/);
  }
  for(const variant of ["extra","missing","hash","photo","initials","annex","distorted-portrait"]){
    await assert.rejects(verifyVisible(original,await specimen(variant),signer),/REVIEW/,variant);
  }
});

test("valida el retrato de AUCO en la variante compacta del certificado carta", async () => {
  const result = await verifyVisible(await specimen(), await specimen("letter-portrait"), signer);
  assert.equal(result.certificatePhoto, true);
  assert.equal(result.markedPages, 6);
  assert.equal(result.stampedPages, 6);
});

test("el retrato corto de AUCO solo corresponde a su posición y proporción en carta", async () => {
  const original = await specimen();
  const result = await verifyVisible(original, await specimen("letter-short"), signer);
  assert.equal(result.certificatePhoto, true);
  assert.equal(result.markedPages, 6);
  assert.equal(result.stampedPages, 6);
  for (const variant of ["letter-wrong-position", "letter-wrong-ratio"]) {
    await assert.rejects(verifyVisible(original, await specimen(variant), signer), /REVIEW/);
  }
});

test("el retrato intermedio conserva la posición bajo Autenticidad y las seis firmas", async () => {
  const original = await specimen();
  const result = await verifyVisible(original, await specimen("letter-mid-size"), signer);
  assert.equal(result.certificatePhoto, true);
  assert.equal(result.markedPages, 6);
  assert.equal(result.stampedPages, 6);
  await assert.rejects(verifyVisible(original, await specimen("letter-mid-size-shifted"), signer), /REVIEW/);
});

const code = ts.transpileModule(readFileSync("lib/auco/verify.ts","utf8"),{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS
}}).outputText;
const require=createRequire(import.meta.url);
const original=Buffer.from("%PDF-original"), signed=Buffer.from("%PDF-signed");
const url="https://documents.auco.ai/test";
const proof={integrity:"VERIFIED",coverage:"ENTIRE_FILE",revocationChecked:true,timestampChecked:true,
  operatorChecked:true,originalSha256:digest(original),signedSha256:digest(signed)};
const appearance={policy,markedPages:6,stampedPages:6,certificatePages:1,certificatePhoto:true,
  signerMatched:true,originalSha256:digest(original),signedSha256:digest(signed)};
function simulate(cryptoResult,visualResult) {
  let calls=0;
  const requests=[], invocations=[], exports={};
  const fetch=async(location,opts)=>{
    requests.push([location.origin,opts.redirect,opts.credentials,opts.headers]);
    return new Response(signed);
  };
  function spawn(exe,args,options){
    invocations.push({exe,args,env:options.env});
    const child=new EventEmitter();
    child.stdout=Object.assign(new EventEmitter(),{setEncoding(){}});
    child.stdin=Object.assign(new EventEmitter(),{end(){
      child.stdout.emit("data",JSON.stringify(calls++?visualResult:cryptoResult));
      child.emit("close",0);
    }});
    return child;
  }
  runInNewContext(code,{exports,Buffer,URL,AbortSignal,fetch,process:{cwd:process.cwd,execPath:process.execPath,env:{}},
    require(name){
      if(name==="node:child_process")return {spawn};
      if(name==="node:crypto")return {createHash,X509Certificate:class { raw=signed }};
      return require(name);
    }});
  return {run:exports.verifyAucoPdf,requests,invocations};
}

test("el verificador solo descarga en producción con política completa y sin exponer credenciales",async()=>{
  const copy=simulate(proof,appearance);
  for(const other of ["https://documents-stage.auco.ai/file","https://user@documents.auco.ai/file",
    "https://documents.auco.ai.example.invalid/test","https://documents.auco.ai/a#test","http://documents.auco.ai/"]){
    assert.equal(await copy.run(other,original,signer.code,policy,signer),null);
  }
  assert.equal(await copy.run(url,original,signer.code,undefined,signer),null);
  assert.equal(await copy.run(url,original,signer.code,policy),null);
  assert.equal(copy.requests.length,0);
  assert.deepEqual(await copy.run(url,original,signer.code,policy,signer),signed);
  assert.equal(copy.requests.length,9);
  assert.ok(copy.requests.every(([,r,c,h])=>r==="error"&&c==="omit"&&!h));
  assert.equal(copy.invocations.length,2);
  assert.doesNotMatch(JSON.stringify(copy.invocations),/CLIENTE SINTETICO|1000000000|DEMO_01009|documents\.auco/);
});
test("ninguna evidencia parcial permite autorizar la firma",async()=>{
  for(const patch of [{integrity:"REVIEW"},{timestampChecked:false},{operatorChecked:false},{coverage:"PARTIAL"},
    {revocationChecked:false},{originalSha256:"wrong"},{signedSha256:"wrong"}]){
    const copy=simulate({...proof,...patch},appearance);
    assert.equal(await copy.run(url,original,signer.code,policy,signer),null);
    assert.equal(copy.invocations.length,1);
  }
  for(const patch of [{policy:"legacy"},{markedPages:5},{stampedPages:4},{certificatePages:2},
    {certificatePhoto:false},{signerMatched:false},{signedSha256:"wrong"}]){
    assert.equal(await simulate(proof,{...appearance,...patch}).run(url,original,signer.code,policy,signer),null);
  }
});
