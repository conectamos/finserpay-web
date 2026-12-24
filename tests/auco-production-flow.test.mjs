import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createJiti } from "jiti";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false,
});
const { calculateFrenchAmortization } = await jiti.import("../lib/credit-amortization.ts");
const { createFinancingTermsSeal } = await jiti.import("../lib/credit-amortization-contract.ts");
function fixture(identity) {
  const { row, credit } = aucoFolioFixture();
  row.payload.clienteCorreo=credit.clienteCorreo="firmante@demo.local";
  if (identity) {
    Object.assign(row.payload, identity);
    Object.assign(credit, identity);
    row.clienteNombre = identity.clienteNombre;
  }
  const draft = { ...row, imei: row.payload.imei };
  const financialTermsSeal = createFinancingTermsSeal({
    folio: credit.folio, documento: row.clienteDocumento,
    contrato: { ...row.payload, tipoDocumento: row.payload.clienteTipoDocumento },
    amortizacion: calculateFrenchAmortization({
      calculoVersion: credit.calculoVersion, valorVenta: credit.valorEquipoTotal, cuotaInicial: credit.cuotaInicial,
      numeroCuotas: credit.plazoMeses, frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: credit.fechaPrimerPago,
      tasaInteresEa: credit.tasaInteresEa, fianzaCuotaPorcentaje: credit.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: credit.seguroCuotaPorcentaje,
    }),
    parametros: { fianzaTotalPorcentaje: 75, fianzaModalidad: "TOTAL_CREDITO", fianzaFuente: "TEST",
      tasaPeriodoDecimales: 12, redondeoComercial: { modo: "PISO", multiplo: 50 } },
  });
  const startedAt = Date.now() - 10000;
  const initial = {
    startedAt, actorId: row.usuarioId, consentAt: startedAt, fingerprint: fingerprint(draft),
    documentNumber: draft.clienteDocumento, fullName: credit.clienteNombre,
    email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, credit, initial };
}


const { buildAucoFolio }=await jiti.import("../lib/auco/folio.ts");
const { transition }=await jiti.import("../lib/auco/flow.ts");
const { digest,fingerprint,sealReceipt }=await jiti.import("../lib/auco/record.ts");
const { isAucoSummary }=await jiti.import("../lib/auco/summary.ts");
const { productionKeys }=await jiti.import("../lib/auco/config.ts");
const created={code:"DOC1234567",signerId:"AA"};
function trial(identity) {
  const {initial,credit,draft}=fixture(identity);
  const state={row:{state:"READY",revision:0,draftId:draft.id,processUuid:randomUUID(),creditoId:null},actorId:42,
    draft:{signer:{name:initial.fullName,email:initial.email,phone:initial.phone,identification:initial.documentNumber},
      fingerprint:initial.fingerprint,snapshot:initial.snapshot,render:()=>buildAucoFolio(draft,credit)}};
  const events=[];
  let attempted;
  const ports={
    sdk:"puk_"+"z".repeat(32),
    authorize:async()=>{},alerted:async()=>false,
    save:async (row,phase,data)=>{
      assert.equal(row.revision,state.row.revision);
      state.row={...row,state:phase,revision:row.revision+1};
      state.receipt=structuredClone(data);
      events.push(phase);
      return state.row;
    },
    api:{
      createFace:async p=>{
        assert.equal(state.row.state,"FACE_RESERVED");
        assert.equal(state.receipt.consentAt>0,true);
        assert.equal(p.reference,state.row.processUuid);
        events.push("POST_ID");return {code:"ABCDEF1234567890"};
      },
      getFace:async()=>{events.push("GET_ID");attempted??=Date.now();return {status:"APPROVED",approvedAt:attempted}},
      uploadDocument:async data=>{
        assert.equal(state.row.state,"SIGN_RESERVED");
        assert.equal(data.position.length,6);
        assert.equal(data.pdf.toString("base64"),state.receipt.original.bytes);
        assert.equal(data.documentNumber,initial.documentNumber);
        events.push("POST_SIGN");return created;
      },
      getDocument:async()=>({status:"FINISH",signerStatus:"FINISH",url:"https://documents.auco.ai/synthetic"}),
      getRoadmap:async()=>({signed:true,review:false}),
    },
    verify:async(url,bytes,code,version,signer)=>{
      assert.equal(version,"six-photo-v2");assert.equal(code,created.code);assert.deepEqual(signer,state.draft.signer);
      assert.equal(bytes.toString("base64"),state.receipt.original.bytes);
      events.push("CHECK_PDF");return Buffer.from("%PDF-verified-test");
    },
  };
  const run=(action,token)=>transition({...state,action,token},ports);
  const share=async()=>{const qr=await run("share");assert.match(qr.qr,/^data:image\/png;base64,/);return new URL(qr.mobileLink).hash.slice(1)};
  const start=async()=>{const response=await run("redeem",await share());return response.session.token};
  return {ports,events,run,share,start,state};
}
test("un correo que AUCO rechazaría al emitir el folio se detecta antes de reservar la validación",async()=>{
  for(const email of ["persona@example.com","falta-arroba","a".repeat(250)+"@demo.local"]) {
    const {ports,state,events,run}=trial();
    ports.whatsapp=true;
    state.draft.signer.email=email;
    await assert.rejects(run("whatsapp"),/AUCO_INPUT/);
    assert.equal(state.row.state,"READY");
    assert.deepEqual(events,[]);
  }
});
test("Un QR con consentimiento y dos altas. La consulta del asesor no crea la firma. Un webhook puede confirmar antes de que vuelva el celular",async()=>{
  const {ports,events,run,share,state}=trial();
  const stale=await share();
  const ticket=await share();
  assert.equal(events.includes("POST_ID"),false);
  await assert.rejects(run("redeem",stale), /AUCO_ACCESS/);
  const phone=await run("redeem",ticket);
  assert.equal(phone.frame.kind,"face");assert.equal(phone.frame.publicKey,ports.sdk);
  await assert.rejects(run("redeem",ticket),/AUCO_ACCESS/);
  assert.equal((await run("refresh")).state,"FACE_APPROVED");
  assert.equal(events.includes("POST_SIGN"),false);
  const sign=await run("continue",phone.session.token);
  assert.equal(sign.frame.kind,"sign");assert.equal(sign.frame.code,"DOC1234567AA");
  const finished=ports.api.getDocument;
  ports.api.getDocument=async()=>({status:"FINISH",signerStatus:"PENDING"});
  assert.equal((await run("refresh")).verifying,true);
  assert.equal(state.row.state,"SIGN_PENDING");
  ports.api.getDocument=finished;
  const final=await run("refresh");
  assert.equal(final.signed,true);assert.equal(isAucoSummary(final),true);
  assert.equal((await run("continue",phone.session.token)).state,"SIGNED");
  assert.equal(events.filter(x=>x==="POST_SIGN").length,1);
  assert.equal(events.filter(x=>x==="POST_ID").length,1);
  assert.equal(events.filter(x=>x==="CHECK_PDF").length,1);
  assert.doesNotMatch(JSON.stringify(final),/ABCDEF1234567890|DOC1234567|puk_|base64/);
});
test("Una respuesta de creación ambigua no permite repetir el cobro",async()=>{
  for(const which of ["createFace","uploadDocument"]){
    const {ports,run,share,state}=trial();
    let count=0;
    ports.api[which]=async()=>{count++;throw Error("timeout")};
    const phone=await run("redeem",await share());
    if(phone.session) await run("continue",phone.session.token);
    assert.equal(state.row.state,"REVIEW");
    assert.equal((await run("refresh")).signed,false);
    assert.equal((await run("share")).mobileLink,undefined);
    assert.equal(count,1);
  }
});
test("Ninguna señal parcial, alteración del titular o decisión dudosa genera una firma",async()=>{
  for(const change of ["BLOCKED","REVIEW","INVALIDATED","EXPIRED","altered","alert","failed-reread"]) {
    const {ports,run,events,start,state}=trial();
    const secret=await start();
    let n=0;
    if(change==="alert")ports.alerted=async()=>true;
    else if(change==="altered")state.draft.fingerprint="different";
    else ports.api.getFace=async()=>change==="failed-reread"&&++n===1?{status:"APPROVED",approvedAt:Date.now()}:{status:change};
    const resp=await run("continue",secret);
    assert.ok(["REVIEW","BLOCKED"].includes(resp.state));
    assert.equal(events.includes("POST_SIGN"),false);
  }
});
test("Fallar la integridad final impide avanzar y un QR nuevo revoca la sesión anterior",async()=>{
  const {ports,run,start,share,state}=trial();
  const old=await start();
  const replacement=await share();
  await assert.rejects(run("continue",old),/AUCO_ACCESS/);
  const {session}=await run("redeem",replacement);
  await run("continue",session.token);
  ports.verify=async(_url,_original,_code,_policy,_signer,onReview)=>{
    onReview("CERTIFICATE_LAYOUT");
    return null;
  };
  const failed=await run("continue",session.token);
  assert.equal(failed.state,"REVIEW");
  assert.equal(failed.pdfReview,"CERTIFICATE_LAYOUT");
  assert.equal(state.receipt.pdfReview,"CERTIFICATE_LAYOUT");
  assert.equal((await run("refresh")).signed,false);
});
test("Un fallo temporal permite consultar de nuevo. La identidad contradictoria exige revisión y revoca el enlace",async()=>{
  const {ports,run,share,state,events}=trial();
  const ticket=await share();
  assert.equal(state.row.state,"SHARED");
  const phone=await run("redeem",ticket);
  ports.api.getFace=async()=>{throw Error("AUCO_UNAVAILABLE")};
  await assert.rejects(run("refresh"),/AUCO_UNAVAILABLE/);
  assert.equal(state.row.state,"FACE_PENDING");
  ports.api.getFace=async()=>{throw Error("AUCO_MISMATCH")};
  const result=await run("continue",phone.session.token);
  assert.equal(result.state,"REVIEW");
  assert.equal(result.mobileActive,false);
  await assert.rejects(run("continue",phone.session.token),/AUCO_ACCESS/);
  assert.equal(events.includes("POST_SIGN"),false);
});
test("WhatsApp continúa con la firma solo al confirmar identidad y vincula el ID tardío sin repetir envíos",async()=>{
  const {run,ports,events,state}=trial();
  ports.whatsapp=true;
  delete ports.sdk;
  const {phone}=state.draft.signer;
  const original=ports.api.createFace;
  ports.api.createFace=async input=>{
    assert.equal(input.phone,phone);assert.equal(input.channel,"whatsapp");
    assert.ok(state.receipt.contactAuthorizedAt);assert.equal(state.receipt.consentAt,undefined);
    events.push("POST_ID");return {code:"ABCDEF1234567890"};
  };
  const launch=await run("whatsapp");
  assert.equal(launch.state,"FACE_PENDING");
  assert.equal(launch.channel,"whatsapp");
  assert.equal(launch.frame,undefined);
  assert.equal(launch.qr,undefined);
  assert.equal(launch.mobileLink,undefined);
  assert.equal(launch.mobileActive,false);
  assert.equal(launch.ticketActive,false);
  assert.equal((await run("whatsapp")).state,"FACE_PENDING");
  await assert.rejects(run("share"),/AUCO_CONFLICT/);
  ports.api.createFace=original;
  const read=ports.api.getFace,send=ports.api.uploadDocument;
  ports.api.getFace=async()=>({status:"INPROGRESS"});
  assert.equal((await run("refresh")).state,"FACE_PENDING");
  assert.equal(events.includes("POST_SIGN"),false);
  ports.api.getFace=async input=>{
    assert.equal(input.phone,phone);assert.equal(input.channel,"whatsapp");
    return read(input);
  };
  ports.api.uploadDocument=async input=>{
    assert.equal(input.phone,phone);assert.equal(input.channel,"whatsapp");
    return {...await send(input),signerId:""};
  };
  const sent=await run("refresh");
  assert.equal(sent.state,"SIGN_PENDING");
  assert.equal(sent.frame,undefined);
  const result=ports.api.getDocument;
  ports.api.getDocument=async input=>{
    assert.equal(input.signerId,"");assert.equal(input.phone,phone);assert.equal(input.channel,"whatsapp");
    return {status:"CREATED",signerStatus:"PENDING",signerId:created.signerId};
  };
  assert.equal((await run("refresh")).state,"SIGN_PENDING");
  assert.equal(state.receipt.signature.signerId,created.signerId);
  ports.api.getDocument=result;
  ports.api.getRoadmap=async input=>{
    assert.equal(input.phone,phone);assert.equal(input.channel,"whatsapp");
    assert.equal(input.signerId,created.signerId);return {signed:true,review:false};
  };
  assert.equal((await run("refresh")).signed,true);
  assert.equal((await run("refresh")).signed,true);
  for(const event of ["POST_ID","POST_SIGN","CHECK_PDF"])assert.equal(events.filter(e=>e===event).length,1);
});
async function redirectedTrial(){
  const f=trial();
  const {state,ports,run}=f;
  ports.whatsapp=true;
  delete ports.sdk;
  ports.api.createFace=async()=>({code:"ABCDEF1234567890"});
  assert.equal((await run("whatsapp")).state,"FACE_PENDING");
  const {receipt,row}=state;
  // Simula el recibo ya actualizado por el analista, antes de consultar el nuevo proceso.
  receipt.destination={
    phone:"+573110000005",reference:randomUUID(),
    changes:[{at:Date.now(),analystId:73,previousPhone:receipt.phone,previousReference:row.processUuid,
      previousFaceHash:digest("veriface:"+receipt.face)}],
  };
  receipt.face="UVWXYZ1234567890";
  return f;
}

test("El nuevo destino de WhatsApp se usa para identidad, firma y trazabilidad sin alterar el folio ni el teléfono registrado",async()=>{
  const {state,ports,run,events}=await redirectedTrial();
  const {phone,face,snapshot,destination,fingerprint:originalFingerprint}=structuredClone(state.receipt);
  const processUuid=state.row.processUuid;
  assert.notEqual(destination.phone,phone);
  assert.notEqual(destination.reference,processUuid);
  const calls=[];
  for(const method of ["getFace","uploadDocument","getDocument","getRoadmap"]){
    const invoke=ports.api[method];
    ports.api[method]=async input=>{
      calls.push({method,...input});
      return invoke(input);
    };
  }
  const render=state.draft.render;
  let folio;
  state.draft.render=async()=>{
    assert.equal(state.draft.signer.phone,phone);
    assert.deepEqual(state.draft.snapshot,snapshot);
    folio=await render();
    return folio;
  };
  assert.equal((await run("refresh")).state,"SIGN_PENDING");
  const sent=structuredClone(state.receipt.original);
  assert.equal(sent.bytes,folio.bytes.toString("base64"));
  assert.equal(sent.sha,digest(folio.bytes));
  assert.equal(sent.folio,snapshot.aucoFolio);
  assert.equal(state.receipt.phone,phone);
  const result=await run("refresh");
  assert.equal(result.signed,true);
  assert.equal(result.processUuid,processUuid);
  assert.deepEqual(calls.map(c=>c.method),["getFace","getFace","uploadDocument","getDocument","getRoadmap","getFace"]);
  for(const input of calls){
    assert.equal(input.phone,destination.phone,input.method);
    assert.equal(input.channel,"whatsapp");
    if(input.method!=="getRoadmap") {
      assert.equal(input.reference,destination.reference,input.method);
      assert.equal(input.documentNumber,snapshot.clienteDocumento);
    }
    if(input.method==="getFace")assert.equal(input.code,face);
    if(input.method==="uploadDocument")assert.deepEqual(input.pdf,folio.bytes);
    if(input.method==="getDocument")assert.equal(input.originalSha256,sent.sha);
  }
  assert.deepEqual(state.receipt.original,sent);
  assert.deepEqual(state.receipt.snapshot,snapshot);
  assert.deepEqual(state.receipt.destination,destination);
  assert.equal(state.receipt.fingerprint,originalFingerprint);
  assert.equal(state.receipt.phone,phone);
  assert.equal(state.draft.signer.phone,phone);
  assert.equal(events.filter(e=>e==="CHECK_PDF").length,1);
});

test("Cambiar el teléfono registrado al del nuevo destino exige revisión antes de consultar a AUCO",async()=>{
  const {state,run,events}=await redirectedTrial();
  const {phone,destination}=state.receipt;
  state.draft.signer.phone=destination.phone;
  assert.equal((await run("refresh")).state,"REVIEW");
  assert.equal(state.receipt.phone,phone);
  assert.equal(state.receipt.signature,undefined);
  assert.equal(state.receipt.original,undefined);
  assert.equal(events.includes("GET_ID"),false);
  assert.equal(events.includes("POST_SIGN"),false);
});

const partialIdentity = {
  clienteNombre: "ANA MARÍA PEÑA DUARTE",
  clientePrimerNombre: "ANA MARÍA",
  clientePrimerApellido: "PEÑA",
  clienteSegundoApellido: "DUARTE",
};
const partialNameParts = { given: ["ANA", "MARÍA"], surnames: ["PEÑA", "DUARTE"] };
const partialNameDigest = digest("synthetic matching OCR");

async function partialFaceTrial(identity = partialIdentity) {
  const f = trial(identity);
  const { ports, state, run, events } = f;
  ports.whatsapp = true;
  delete ports.sdk;
  ports.api.createFace = async () => ({ code: "ABCDEF1234567890" });
  const save = ports.save;
  ports.save = (row, phase, data) => save({
    ...row,
    faceHash: data.face ? digest("veriface:" + data.face) : null,
    docHash: data.signature ? digest("document:" + data.signature.code) : null,
  }, phase, data);
  assert.equal((await run("whatsapp")).state, "FACE_PENDING");
  const approvedAt = state.receipt.contactAuthorizedAt;
  const reads = [];
  const approved = { status: "APPROVED", approvedAt, partialNameDigest };
  ports.api.getFace = async input => {
    reads.push(input);
    events.push("GET_ID");
    return approved;
  };
  return { ...f, reads, approved };
}

test("La lectura directa se sella, se coteja antes de enviar y se conserva al llegar el aviso tardío", async () => {
  for (const conflict of ["none","before-send","before-pdf"]) {
    const {ports, state, approved, events, run} = await partialFaceTrial();
    const directFace = {digest:digest("direct-face-proof"), observedAt:approved.approvedAt};
    let count = 0;
    ports.finalFaceNoticeAt = async () => count ? approved.approvedAt : null;
    ports.api.inspectFinalFaceApproval=async()=>assert.fail("No se sustituye la lectura ya sellada por un aviso tardío");
    ports.api.getFace=async input=>{
      assert.equal(input.directCheck.contactAt, approved.approvedAt);
      assert.equal(input.directCheck.observedAt, count ? directFace.observedAt : undefined);
      assert.deepEqual(input.directCheck.nameParts, partialNameParts);
      count++;
      const change = (count===2 && conflict==="before-send") || (count===3 && conflict==="before-pdf");
      return {status:"APPROVED", approvedAt:approved.approvedAt,
        directFace: change ? {...directFace,digest:digest("other-proof")} : directFace};
    };
    assert.equal((await run("refresh")).state, conflict==="before-send" ? "REVIEW" : "SIGN_PENDING");
    if(conflict!=="before-send") assert.equal((await run("refresh")).state,conflict==="none"?"SIGNED":"REVIEW");
    assert.deepEqual(state.receipt.directFace,directFace);
    assert.equal(state.receipt.finalFace,undefined);
    assert.equal(events.filter(event=>event==="POST_SIGN").length,conflict==="before-send"?0:1);
  }
});

test("El cruce OCR parcial conserva una prueba sellada para el mismo folio", async () => {
  const { ports, state, reads, approved, events, run } = await partialFaceTrial();
  const expectedProof = { digest: partialNameDigest, approvedAt: approved.approvedAt };
  const send = ports.api.uploadDocument;
  ports.api.uploadDocument = async input => {
    assert.equal(input.name, partialIdentity.clienteNombre);
    assert.deepEqual(state.receipt.partialFace, expectedProof);
    return send(input);
  };
  const sent = await run("refresh");
  assert.equal(sent.state, "SIGN_PENDING");
  assert.equal(reads.length, 2, "la identidad se comprueba de nuevo antes de reservar");
  assert.deepEqual(state.receipt.partialFace, expectedProof);
  assert.equal((await run("refresh")).signed, true);
  assert.equal(reads.length, 3, "la misma prueba se revalida antes de aceptar el PDF");
  assert.deepEqual(state.receipt.partialFace, expectedProof);
  for (const input of reads) assert.deepEqual(input.partialNameParts, partialNameParts);
  assert.equal(events.filter(event => event === "POST_SIGN").length, 1);
  assert.equal(events.filter(event => event === "CHECK_PDF").length, 1);
  assert.equal(JSON.stringify(sent).includes(partialNameDigest), false);
});

test("Si AUCO cambia o deja de devolver la prueba parcial, conserva la revisión", async () => {
  for (const phase of ["antes de enviar", "antes de verificar PDF"]) {
    for (const proof of [digest("different OCR"), undefined]) {
      const { ports, state, approved, events, run } = await partialFaceTrial();
      if (phase === "antes de verificar PDF") {
        assert.equal((await run("refresh")).state, "SIGN_PENDING");
      }
      let readCount = 0;
      ports.api.getFace = async input => {
        assert.deepEqual(input.partialNameParts, partialNameParts);
        if (++readCount === 1 && phase === "antes de enviar") return approved;
        const { status, approvedAt } = approved;
        return { status, approvedAt, ...(proof ? { partialNameDigest: proof } : {}) };
      };
      assert.equal((await run("refresh")).state, "REVIEW", phase);
      assert.equal(state.receipt.signed, undefined, phase);
      assert.equal(events.includes("CHECK_PDF"), false, phase);
      assert.equal(events.filter(event => event === "POST_SIGN").length, phase === "antes de enviar" ? 0 : 1);
    }
  }
});

const structuredFinalIdentity = { ...partialIdentity, clientePrimerNombre: "ANA", clienteSegundoNombre: "MARÍA" };
const fullNameOnlyIdentity = { clienteNombre: partialIdentity.clienteNombre };
const inferredFinalParts = { ...partialNameParts, inferredFromFullName: true };

async function finalFaceTrial(identity = structuredFinalIdentity, expectedParts = partialNameParts) {
  const f = await partialFaceTrial(identity);
  const approval = { digest: digest("synthetic final approval"), approvedAt: f.approved.approvedAt };
  const noticeAt = approval.approvedAt;
  const finalReads = [];
  f.ports.finalFaceNoticeAt = async row => {
    assert.equal(row.faceHash, digest("veriface:" + f.state.receipt.face));
    return noticeAt;
  };
  f.ports.api.inspectFinalFaceApproval = async (input, contactAt, approvedNoticeAt, parts) => {
    assert.equal(input.code, f.state.receipt.face);
    assert.equal(input.phone, f.state.receipt.phone);
    assert.equal(contactAt, f.state.receipt.contactAuthorizedAt);
    assert.equal(approvedNoticeAt, noticeAt);
    assert.deepEqual(parts, expectedParts);
    finalReads.push(input);
    return approval;
  };
  return { ...f, approval, noticeAt, finalReads };
}

test("La aprobación final con aviso autenticado autoriza un folio y se vuelve a comprobar al recibirlo", async () => {
  const { state, reads, approval, noticeAt, finalReads, events, run } = await finalFaceTrial();
  const expected = { ...approval, noticeAt };
  const sent = await run("refresh");
  assert.equal(sent.state, "SIGN_PENDING");
  assert.equal(finalReads.length, 2);
  assert.deepEqual(state.receipt.finalFace, expected);
  assert.equal(state.receipt.identityAt, approval.approvedAt);
  assert.equal(state.receipt.partialFace, undefined);
  assert.equal(JSON.stringify(sent).includes(approval.digest), false);
  assert.equal((await run("refresh")).signed, true);
  assert.equal(finalReads.length, 3);
  assert.equal(reads.length, 0);
  assert.deepEqual(state.receipt.finalFace, expected);
  assert.equal(events.filter(event => event === "POST_SIGN").length, 1);
  assert.equal(events.filter(event => event === "CHECK_PDF").length, 1);
});

test("el contacto reconciliado conserva la invitación y exige nuevamente su prueba completa antes de enviar y aceptar el mismo folio",async t=>{
  const previousKey=process.env.AUCO_PRODUCTION_STORAGE_KEY;
  process.env.AUCO_PRODUCTION_STORAGE_KEY=randomBytes(32).toString("base64url");
  t.after(()=>{
    if(previousKey===undefined) delete process.env.AUCO_PRODUCTION_STORAGE_KEY;
    else process.env.AUCO_PRODUCTION_STORAGE_KEY=previousKey;
  });
  for(const failAt of [null,"send","pdf"]){
    const {state,ports,events,run}=await partialFaceTrial(structuredFinalIdentity);
    const prior=structuredClone(state.receipt), actualPhone="+573000000009";
    const priorRow={...state.row,state:"REVIEW",revision:3,docHash:null,ticketHash:null,mobileHash:null};
    const approvedAt=prior.contactAuthorizedAt, noticeAt=approvedAt, proof=digest("prueba completa del contacto");
    state.row={...priorRow,state:"FACE_APPROVED",revision:4};
    state.receipt={...prior,identityAt:approvedAt,finalFace:{digest:proof,approvedAt,noticeAt},
      destination:{phone:actualPhone,reference:priorRow.processUuid,changes:[],approvedReconciliation:{
        actorId:23,at:Date.now(),reason:"Cliente confirmó el WhatsApp autorizado",sameCustomer:true,
        previousPhone:prior.phone,confirmedPhone:actualPhone,sourceRevision:3,faceHash:priorRow.faceHash,
        noticeAt,evidenceDigest:proof,previousSealed:sealReceipt(priorRow,prior),
      }}};
    ports.finalFaceNoticeAt=async()=>noticeAt;
    let reads=0;
    ports.api.inspectFinalFaceApproval=async(input,contactAt,approvedNoticeAt,_parts,complete)=>{
      reads++;
      assert.equal(input.code,prior.face);
      assert.equal(input.reference,priorRow.processUuid);
      assert.equal(input.phone,actualPhone);
      assert.equal(contactAt,prior.contactAuthorizedAt);
      assert.equal(approvedNoticeAt,noticeAt);
      assert.equal(complete,true);
      return failAt==="send" || (failAt==="pdf"&&reads>1) ? null : {digest:proof,approvedAt};
    };
    ports.api.createFace=async()=>assert.fail("No se crea otra validación");
    ports.api.getFace=async()=>assert.fail("Se exige la misma prueba, no una aprobación distinta");
    const upload=ports.api.uploadDocument;
    ports.api.uploadDocument=async input=>{assert.equal(input.phone,actualPhone);return upload(input)};
    const initial=await run("refresh");
    if(failAt==="send") assert.equal(initial.state,"REVIEW");
    else {
      assert.equal(initial.state,"SIGN_PENDING");
      assert.equal(initial.phoneSuffix,"0009");
      const signed=await run("refresh");
      assert.equal(signed.state,failAt==="pdf"?"REVIEW":"SIGNED");
    }
    assert.equal(state.receipt.phone,prior.phone);
    assert.deepEqual(state.receipt.snapshot,prior.snapshot);
    assert.equal(state.receipt.contactAuthorizedAt,prior.contactAuthorizedAt);
    assert.equal(state.row.faceHash,priorRow.faceHash);
    assert.equal(events.filter(event=>event==="POST_SIGN").length,failAt==="send"?0:1);
    assert.equal(events.filter(event=>event==="CHECK_PDF").length,failAt===null?1:0);
  }
});

test("Un nombre completo de cuatro componentes se verifica en AUCO antes de enviar y aceptar el mismo folio", async () => {
  const { ports, state, reads, approval, noticeAt, finalReads, events, run } =
    await finalFaceTrial(fullNameOnlyIdentity, inferredFinalParts);
  ports.api.createFace = async () => assert.fail("Debe conservarse la invitación original");
  const sent = await run("refresh");
  assert.equal(sent.state, "SIGN_PENDING");
  assert.equal(finalReads.length, 2);
  assert.deepEqual(state.receipt.finalFace, { ...approval, noticeAt });
  assert.equal((await run("refresh")).signed, true);
  assert.equal(finalReads.length, 3);
  assert.equal(reads.length, 0);
  assert.equal(state.receipt.snapshot.clienteNombre, fullNameOnlyIdentity.clienteNombre);
  assert.equal(state.receipt.snapshot.clientePrimerNombre, undefined);
  assert.equal(events.filter(event => event === "POST_SIGN").length, 1);
  assert.equal(events.filter(event => event === "CHECK_PDF").length, 1);
});

test("Una aprobación final inválida queda en revisión aunque el método anterior apruebe", async () => {
  const { ports, state, reads, events, run } = await finalFaceTrial();
  ports.api.inspectFinalFaceApproval = async () => null;
  assert.equal((await run("refresh")).state, "REVIEW");
  assert.equal(reads.length, 0);
  assert.equal(state.receipt.finalFace, undefined);
  assert.equal(events.includes("POST_SIGN"), false);
});

test("Dos nombres registrados juntos y ambos apellidos separados se cotejan por grupos", async () => {
  const { run, state, approval, noticeAt } = await finalFaceTrial(partialIdentity);
  assert.equal((await run("refresh")).state, "SIGN_PENDING");
  assert.deepEqual(state.receipt.finalFace, { ...approval, noticeAt });
});

test("Los componentes parciales, los nombres ambiguos y un nombre de registro distinto impiden inferir los campos", async () => {
  for (const { identity, sealedName } of [
    { identity: { ...partialIdentity, clienteSegundoNombre: "TERCERO" } },
    { identity: { ...partialIdentity, clienteSegundoNombre: false } },
    { identity: { ...fullNameOnlyIdentity, clienteSegundoApellido: "DUARTE" } },
    { identity: { ...structuredFinalIdentity, clienteSegundoApellido: "OTRO" } },
    { identity: { ...fullNameOnlyIdentity, clientePrimerNombre: false } },
    { identity: { clienteNombre: "ANA MARÍA PEÑA" } },
    { identity: { clienteNombre: "ANA MARÍA DE LA PEÑA" } },
    { identity: fullNameOnlyIdentity, sealedName: "ANA MARÍA DUARTE PEÑA" },
  ]) {
    const { ports, state, reads, events, approved, run } = await partialFaceTrial(identity);
    if (sealedName) state.receipt.snapshot.clienteNombre = sealedName;
    ports.finalFaceNoticeAt = async () => approved.approvedAt;
    ports.api.inspectFinalFaceApproval = async (_input, _contactAt, _noticeAt, parts) => {
      assert.equal(parts, undefined);
      return null;
    };
    assert.equal((await run("refresh")).state, "REVIEW");
    assert.equal(state.receipt.finalFace, undefined);
    assert.equal(reads.length, 0);
    assert.equal(events.includes("POST_SIGN"), false);
  }
});

test("Una aprobación final ya sellada se retoma con la misma prueba después de un fallo temporal", async () => {
  const { ports, state, reads, approval, noticeAt, events, run } =
    await finalFaceTrial(fullNameOnlyIdentity, inferredFinalParts);
  const inspect = ports.api.inspectFinalFaceApproval;
  let attempts = 0;
  ports.api.inspectFinalFaceApproval = async (...args) => {
    if (++attempts === 2) throw Error("AUCO_UNAVAILABLE");
    return inspect(...args);
  };
  await assert.rejects(run("refresh"), /AUCO_UNAVAILABLE/);
  assert.equal(state.row.state, "FACE_APPROVED");
  assert.deepEqual(state.receipt.finalFace, { ...approval, noticeAt });
  assert.equal(events.includes("POST_SIGN"), false);
  assert.equal((await run("refresh")).state, "SIGN_PENDING");
  assert.equal(reads.length, 0);
  assert.equal(events.filter(event => event === "POST_SIGN").length, 1);
});

test("Un cambio en la prueba o el aviso de identidad deja en revisión el folio firmado", async () => {
  for (const change of ["digest", "approvedAt", "noticeAt", "missingNotice"]) {
    const { ports, reads, state, approval, noticeAt, events, run } = await finalFaceTrial();
    assert.equal((await run("refresh")).state, "SIGN_PENDING");
    if (change === "digest") ports.api.inspectFinalFaceApproval = async () => ({ ...approval, digest: digest("changed") });
    if (change === "approvedAt") ports.api.inspectFinalFaceApproval = async () => ({ ...approval, approvedAt: approval.approvedAt + 1 });
    if (change === "noticeAt") ports.finalFaceNoticeAt = async () => noticeAt + 1;
    if (change === "missingNotice") ports.finalFaceNoticeAt = async () => null;
    assert.equal((await run("refresh")).state, "REVIEW");
    assert.equal(state.receipt.signed, undefined);
    assert.equal(reads.length, 0);
    assert.equal(events.includes("CHECK_PDF"), false);
    assert.equal(events.filter(event => event === "POST_SIGN").length, 1);
  }
});

test("Un folio en curso conserva la prueba anterior aunque llegue un aviso de aprobación", async () => {
  const { ports, state, approved, reads, finalReads, noticeAt, run } = await finalFaceTrial();
  ports.finalFaceNoticeAt = async () => null;
  assert.equal((await run("refresh")).state, "SIGN_PENDING");
  ports.finalFaceNoticeAt = async () => noticeAt;
  assert.equal((await run("refresh")).signed, true);
  assert.equal(finalReads.length, 0);
  assert.equal(reads.length, 3);
  assert.equal(state.receipt.finalFace, undefined);
  assert.deepEqual(state.receipt.partialFace, { digest: partialNameDigest, approvedAt: approved.approvedAt });
});

test("El flujo bloquea una prueba parcial sin los dos nombres y dos apellidos registrados", async () => {
  for (const identity of [
    { clienteNombre: partialIdentity.clienteNombre },
    { ...partialIdentity, clienteSegundoApellido: "OTRO" },
  ]) {
    const { state, reads, events, run } = await partialFaceTrial(identity);
    assert.equal((await run("refresh")).state, "REVIEW");
    assert.equal(state.receipt.partialFace, undefined);
    assert.equal(reads.length, 1);
    assert.ok(reads.every(input => input.partialNameParts === undefined));
    assert.equal(events.includes("POST_SIGN"), false);
  }
});

test("Una aprobación por coincidencia exacta no cambia después a evidencia parcial", async () => {
  const { ports, state, approved, events, run } = await partialFaceTrial();
  let reads = 0;
  ports.api.getFace = async () => {
    const { status, approvedAt } = approved;
    return ++reads === 1 ? { status, approvedAt } : approved;
  };
  assert.equal((await run("refresh")).state, "REVIEW");
  assert.equal(reads, 2);
  assert.equal(state.receipt.identityAt, approved.approvedAt);
  assert.equal(state.receipt.partialFace, undefined);
  assert.equal(events.includes("POST_SIGN"), false);
  assert.equal(events.includes("CHECK_PDF"), false);
});

test("El flujo de reemisión conserva la exigencia de coincidencia exacta", async () => {
  const { ports, state, reads, events, run } = await partialFaceTrial();
  ports.exactFaceName = true;
  assert.equal((await run("refresh")).state, "REVIEW");
  assert.equal(state.receipt.partialFace, undefined);
  assert.equal(reads[0].partialNameParts, undefined);
  assert.equal(events.includes("POST_SIGN"), false);
});

test("La firma por WhatsApp no se inicia ante rechazo o si ya se entregó el QR",async()=>{
  const {run,ports,events,share}=trial();
  ports.whatsapp=true;
  await share();
  await assert.rejects(run("whatsapp"),/AUCO_CONFLICT/);
  assert.equal(events.length,1);
  const next=trial();
  next.ports.whatsapp=true;
  next.ports.api.createFace=async()=>({code:"ABCDEF1234567890"});
  next.ports.api.getFace=async()=>({status:"BLOCKED"});
  assert.equal((await next.run("whatsapp")).state,"FACE_PENDING");
  assert.equal((await next.run("refresh")).state,"BLOCKED");
  assert.equal(next.events.includes("POST_SIGN"),false);
});
test("Nunca entrega al móvil la llave que consulta la compañía",()=>{
  const puk="puk_"+"e".repeat(32);
  const settings={NODE_ENV:"production",RAILWAY_ENVIRONMENT_NAME:"production",RAILWAY_SERVICE_NAME:"finserpay-web",
    AUCO_PRODUCTION_ENABLED:"true",AUCO_PRODUCTION_WEBHOOKS_ENABLED:"true",
    AUCO_PRODUCTION_WEBHOOK_URL:"https://finserpay.com/api/auco/webhook",
    AUCO_PRODUCTION_PUBLIC_KEY:puk, AUCO_PRODUCTION_CREATOR:"admin@example.com",
    AUCO_PRODUCTION_PRIVATE_KEY:"prk_"+"e".repeat(32),AUCO_PRODUCTION_COMPANY_SHA256:"a".repeat(64),
    AUCO_PRODUCTION_WEBHOOK_SECRET:"a".repeat(43),AUCO_PRODUCTION_STORAGE_KEY:Buffer.alloc(32,2).toString("base64url")};
  assert.throws(()=>productionKeys(settings),/AUCO_SDK_SCOPE/);
  const wa=productionKeys({...settings,AUCO_PRODUCTION_WHATSAPP_ENABLED:"true"});
  assert.equal(wa.whatsapp,true);
  assert.equal(wa.sdk,undefined);
  assert.throws(()=>productionKeys({...settings,AUCO_PRODUCTION_SDK_PUBLIC_KEY:puk}),/AUCO_SDK_SCOPE/);
});
