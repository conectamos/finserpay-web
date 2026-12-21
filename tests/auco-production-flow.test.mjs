import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
const { digest,fingerprint }=await jiti.import("../lib/auco/record.ts");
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
  const {ports,run,start,share}=trial();
  const old=await start();
  const replacement=await share();
  await assert.rejects(run("continue",old),/AUCO_ACCESS/);
  const {session}=await run("redeem",replacement);
  await run("continue",session.token);
  ports.verify=async()=>null;
  assert.equal((await run("continue",session.token)).state,"REVIEW");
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
