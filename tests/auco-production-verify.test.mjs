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
const expectedEmail = "persona@correo.co";
const expectedPhone = "+573000000000";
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
  if (variant === "two-tone-code") {
    for (let y=0;y<256;y++) for (let x=0;x<144;x++) {
      values[y*144+x] = (Math.floor(x/8)+Math.floor(y/8)) % 2 ? 255 : 0;
    }
  }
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
    const a4 = variant === "a4-extended";
    const phoneCertificate = variant.startsWith("phone-");
    const emailCertificate = variant.startsWith("email-");
    doc.addPage({size:a4 ? "A4" : "LETTER",margin:0}).font(font).fontSize(12);
    doc.text("Certificado de firma",100,44);
    const small = variant === "letter-small-shifted";
    const large = variant === "letter-large-shifted";
    const titleX = small ? 57 : large ? 73 : 63.4;
    const titleY = small ? 151 : large ? 191 : 164;
    const nameX = large ? 209 : 180;
    const nameY = titleY + 30;
    const metadataY = variant === "photo-crosses-metadata" ? 295 : large ? 464 : 410;
    doc.text("Autenticidad",titleX,titleY);
    doc.text(signer.name,nameX,nameY);
    if (variant === "certificate-cc-mismatch") doc.text("Cédula: 1000000001",nameX,nameY+32);
    if (emailCertificate || phoneCertificate) {
      const authY = nameY + 16;
      doc.fontSize(10).text("Autenticado con:",nameX,authY);
      if (emailCertificate) doc.text("Correo electrónico",nameX,authY+14);
      if (variant !== "phone-missing-phone") doc.text("Teléfono",nameX,authY+27);
      if (variant !== "email-missing-otp" && variant !== "phone-missing-otp") {
        doc.text("Código OTP", variant === "email-otp-outside-auth" ? 410 : nameX,
          variant === "email-otp-after-hash" ? authY+94 : authY+40);
      }
      if (variant !== "email-missing-photo-method" && variant!=="phone-missing-photo") doc.text("Fotografía",nameX,authY+53);
      if (variant !== "email-missing-hash") doc.text("Hash de firmante:",nameX,authY+79);
      doc.fontSize(9).text("E-mail",410,nameY);
      doc.text(variant === "email-mismatch" ? "otra@correo.co" :
        variant === "email-whitespace" ? "persona @correo.co" :
        variant === "email-unicode" ? "pérsona@correo.co" : expectedEmail,451,
        variant === "email-value-other-row" ? nameY+20 : nameY);
      if (variant === "email-mismatch") doc.text(expectedEmail,410,metadataY+60);
      if (phoneCertificate) {
        doc.text("Teléfono",410,nameY+18);
        doc.text(variant==="phone-mismatch"?"+573000000001":expectedPhone,460,
          variant==="phone-other-row"?nameY+39:nameY+18);
      }
    } else if (variant === "caption-in-footer") doc.text("Foto",nameX,metadataY+60);
    else if (a4 || variant === "caption-separated-rows") {
      doc.text("Reconocimiento",nameX,nameY+16);
      doc.text("facial",nameX+140,nameY+(a4 ? 16 : 33));
    } else if (variant !== "header-image-only" && variant !== "compact-without-caption") {
      doc.text(large ? "Fotografía" : "Foto",nameX,nameY+16);
    }
    if (a4) {
      doc.text("Número de documento:",50,metadataY);
      doc.text(signer.code,235,metadataY);
    } else doc.text("Número de documento: "+signer.code,50,metadataY);
    doc.fontSize(9).text("Hash del documento: "+stamp,50,metadataY+31);
    if (emailCertificate || phoneCertificate) {
      doc.image(png, 63.3, 183.3, { width: 94.1, height: 167 });
    } else if (variant === "letter-portrait") {
      doc.image(png, 63.3, 183.3, { width: 94.1, height: 167 });
    } else if (variant === "letter-short") {
      doc.image(png, 63.3, 178, { width: 90.6, height: 161 });
    } else if (variant === "letter-mid-size") {
      doc.image(png, 63.2, 181.35, { width: 92.94, height: 164.97 });
    } else if (small) {
      doc.image(png, titleX, titleY+23, { width: 85.5, height: 152 });
    } else if (large) {
      doc.image(png, titleX, titleY+22, { width: 101.25, height: 180 });
      doc.image(png, 63.3, 33, { width: 34, height: 60 });
    } else if (a4) {
      doc.image(png, 63.3, 185, { width: 97.875, height: 174 });
    } else if (variant === "compact-without-caption") {
      doc.image(png, 63.3, 183, { width: 64.125, height: 114 });
    } else if (variant === "photo-in-right-column") {
      doc.image(png, 330, 183.3, { width: 94.1, height: 167 });
    } else if (variant === "photo-below-authenticity") {
      doc.image(png, 63.3, 473, { width: 94.1, height: 167 });
    } else if (variant === "photo-far-from-name") {
      doc.image(png, 63.3, 259, { width: 80, height: 142.22 });
    } else if (variant === "header-image-only") {
      doc.image(png, 63.3, 45, { width: 60, height: 106.67 });
    } else if (variant === "letter-wrong-ratio") {
      doc.image(png, 63.3, 178, { width: 92.5, height: 159 });
    } else if (variant === "distorted-portrait") {
      doc.image(png, 63.3, 183.3, { width: 98.4, height: 166.1 });
    } else if (variant !== "photo") {
      doc.image(png, 63.4, 186.5, { width: 96, height: 170.5 });
      if (variant === "two-portraits") doc.image(png, 65, 184, { width: 90, height: 160 });
    }
    if (variant === "initials" || variant === "photo-under-text") doc.text("CS",90,240);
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
  for(const variant of ["extra","missing","hash","photo","initials","annex","certificate-cc-mismatch"]){
    await assert.rejects(verifyVisible(original,await specimen(variant),signer),/REVIEW/,variant);
  }
});

test("valida el retrato con distintos tamaños y posiciones del bloque Autenticidad", async () => {
  const original = await specimen();
  for (const variant of ["letter-portrait", "letter-short", "letter-mid-size",
    "letter-small-shifted", "letter-large-shifted", "a4-extended", "compact-without-caption"]) {
    const result = await verifyVisible(original, await specimen(variant), signer);
    assert.equal(result.certificatePhoto, true, variant);
    assert.equal(result.markedPages, 6, variant);
    assert.equal(result.stampedPages, 6, variant);
  }
});

test("exige un solo retrato visible y sin distorsión dentro de Autenticidad", async () => {
  const original = await specimen();
  for (const variant of ["photo-in-right-column", "photo-below-authenticity", "photo-far-from-name",
    "photo-crosses-metadata", "caption-in-footer", "caption-separated-rows", "header-image-only",
    "letter-wrong-ratio", "distorted-portrait", "two-portraits", "photo-under-text", "two-tone-code"]) {
    await assert.rejects(verifyVisible(original, await specimen(variant), signer), /REVIEW/, variant);
  }
});

test("el certificado para firma por correo exige el email exacto y los métodos dentro de Autenticado con", async () => {
  const original = await specimen();
  const signed = await specimen("email-valid");
  const result = await verifyVisible(original, signed, { ...signer, expectedEmail });
  assert.equal(result.emailAuthenticated, true);
  assert.equal(result.certificatePhoto, true);
  assert.equal(result.markedPages, 6);
  assert.equal((await verifyVisible(original, signed, { ...signer, expectedEmail: expectedEmail.toUpperCase() })).emailAuthenticated, true);
  assert.equal((await verifyVisible(original, signed, signer)).emailAuthenticated, undefined);
  await assert.rejects(verifyVisible(original,signed,{...signer,expectedEmail:"otra@correo.co"}),/REVIEW/);
  await assert.rejects(verifyVisible(original,signed,{...signer,expectedEmail:"OTRA@CORREO.CO"}),/REVIEW/);
  await assert.rejects(verifyVisible(original,await specimen("email-unicode"),{...signer,expectedEmail:"PÉRSONA@CORREO.CO"}),/REVIEW/);
  for (const variant of ["email-missing-otp", "email-otp-outside-auth", "email-otp-after-hash",
    "email-missing-photo-method", "email-missing-hash", "email-mismatch", "email-value-other-row", "email-whitespace"]) {
    await assert.rejects(verifyVisible(original, await specimen(variant), { ...signer, expectedEmail }), /REVIEW/, variant);
  }
});

test("WhatsApp acredita teléfono, OTP y fotografía en el certificado del titular",async()=>{
  const original=await specimen();
  const signed=await specimen("phone-valid");
  const result=await verifyVisible(original,signed,{...signer,expectedPhone});
  assert.equal(result.phoneAuthenticated,true);
  assert.equal(result.certificatePhoto,true);
  assert.equal(result.markedPages,6);
  for (const variant of ["phone-missing-otp","phone-missing-phone","phone-missing-photo","phone-mismatch","phone-other-row"]) {
    await assert.rejects(verifyVisible(original,await specimen(variant),{...signer,expectedPhone}),/REVIEW/,variant);
  }
  await assert.rejects(verifyVisible(original,signed,{...signer,expectedPhone,expectedEmail}),/REVIEW/);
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
    child.stdin=Object.assign(new EventEmitter(),{end(input){
      if (calls === 1) {
        let offset = 0;
        for (let i=0;i<2;i++) offset += 4 + input.readUInt32BE(offset);
        invocations.at(-1).metadata = JSON.parse(input.subarray(offset+4).toString("utf8"));
      }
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
  assert.doesNotMatch(JSON.stringify(copy.invocations.map(({exe,args,env})=>({exe,args,env}))),/CLIENTE SINTETICO|1000000000|DEMO_01009|documents\.auco/);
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

test("exige la constancia telefónica del verificador sin exponer el teléfono en argumentos", async()=>{
  const rejected=simulate(proof,appearance);
  assert.equal(await rejected.run(url,original,signer.code,policy,signer,undefined,undefined,expectedPhone),null);
  const accepted=simulate(proof,{...appearance,phoneAuthenticated:true});
  assert.deepEqual(await accepted.run(url,original,signer.code,policy,signer,undefined,undefined,expectedPhone),signed);
  assert.equal(accepted.invocations[1].metadata.expectedPhone,expectedPhone);
  assert.doesNotMatch(JSON.stringify(accepted.invocations.map(({exe,args,env})=>({exe,args,env}))),/573000000000/);
  const malformed=simulate(proof,{...appearance,phoneAuthenticated:true});
  for (const phone of ["","3000000000","+573000000000x",null]) {
    assert.equal(await malformed.run(url,original,signer.code,policy,signer,undefined,undefined,phone),null);
  }
  assert.equal(malformed.requests.length,0);
});

test("la extensión para correo solo autoriza si el proceso visible acredita el método y recibe el email por stdin", async () => {
  const rejected = simulate(proof, appearance);
  const reviews = [];
  assert.equal(await rejected.run(url, original, signer.code, policy, signer, reason => reviews.push(reason), expectedEmail), null);
  assert.deepEqual(reviews, ["CERTIFICATE_LAYOUT"]);
  assert.equal(rejected.invocations[1].metadata.expectedEmail, expectedEmail);
  const accepted = simulate(proof, { ...appearance, emailAuthenticated: true });
  assert.deepEqual(await accepted.run(url, original, signer.code, policy, signer, undefined, expectedEmail), signed);
  assert.doesNotMatch(JSON.stringify(accepted.invocations.map(({exe,args,env})=>({exe,args,env}))), /persona@correo\.co/);
  const standard = simulate(proof, appearance);
  assert.deepEqual(await standard.run(url, original, signer.code, policy, signer), signed);
  assert.equal(standard.invocations[1].metadata.expectedEmail, undefined);
  const malformed = simulate(proof, { ...appearance, emailAuthenticated: true });
  for (const email of ["", "incorrecto", "a@b", "uno@correo.co\n", null]) {
    assert.equal(await malformed.run(url, original, signer.code, policy, signer, undefined, email), null);
  }
  assert.equal(malformed.requests.length, 0);
});
