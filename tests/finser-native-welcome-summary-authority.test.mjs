import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {createJiti} from 'jiti'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {prepareNativeWelcomePlan,sendNativeWelcomePlan,nativeWelcomePlanPayload,validateNativeWelcomePlanAuthority,validWelcomeEquipmentReference,
  prepareNativeWelcomePermission,nativeWelcomePermissionPayload,validateNativeWelcomePermission,
  welcomePermissionReservationFingerprint,matchesWelcomePermissionReservation}=await jiti.import('../lib/finser-native-welcome-plan.ts')
const {welcomeContractTermsMatch}=await jiti.import('../lib/finser-native-welcome-authority.ts')
const {calculateFrenchAmortization}=await jiti.import('../lib/credit-amortization.ts')
const {createFinancingTermsSeal}=await jiti.import('../lib/credit-amortization-contract.ts')
const {FINSER_WELCOME_PLAN_TEMPLATE:v1,FINSER_WELCOME_PLAN_V2_TEMPLATE:v2,FINSER_WELCOME_PLAN_V3_TEMPLATE:v3,FINSER_WELCOME_PLAN_V5_TEMPLATE:v5,FINSER_WELCOME_CONECTAMOS_TEMPLATE:con,
  META_AUTOMATION_SCOPE,WELCOME_PLAN_CONTENT,FINSER_WELCOME_PLAN_BUTTON}=await jiti.import('../lib/whatsapp-automation-meta-config.ts')
const at=new Date('2026-12-28T00:50:00.000Z')
const phone='573000000000'
const render=async()=>Buffer.from('%PDF-1.7 Synthetic document\n%%EOF')
const currency=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:2})
function source(){
  const credit={id:120,folio:'synthetic-folio',displayNumber:'test-credit',customerName:'Titular de laboratorio',document:'0000000000',phone,
    sede:'Sede de laboratorio',equipment:'Equipo de laboratorio',createdAt:'2026-12-28T00:38:00.000Z',activatedAt:'2026-12-28T00:45:00.000Z',
    formalizationVerifiedAt:'2026-12-28T00:40:00.000Z',contractAcceptedAt:'2026-12-28T00:39:00.000Z',pagareAcceptedAt:'2026-12-28T00:39:00.000Z',
    state:'ENTREGABLE',deliverableReady:true,origin:'individual-new-origination'}
  const contact={reference:'contact-lab',creditId:credit.id,phone,verifiedAt:'2026-12-28T00:40:00.000Z',validUntil:'2026-12-28T00:59:00.000Z',verified:true}
  return {scopeRef:'lab-scope',exclusiveWelcomeAuthority:true,ownerApprovedAt:'2026-12-27T00:00:00.000Z',cutoverAt:'2026-12-28T00:15:00.000Z',credit,contact,
    consent:{reference:'lab-opt-in',creditId:credit.id,phone,grantedAt:'2026-12-28T00:35:00.000Z',validUntil:contact.validUntil,channel:'whatsapp',purpose:'credit-welcome-and-servicing',revoked:false},
    plan:{cuotaInicial:0,saldoBaseFinanciado:400000,montoCredito:575300,valorCuota:143850,plazoMeses:4,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2027-01-02',
      fechaProximoPago:'2027-01-02',abonos:[],settled:false,today:'2026-12-27',revisionRef:'lab-revision'}}
}

test('v2 labels are bound to the PDF schedule, including zero initial and a differently rounded final installment',async()=>{
  const s=source()
  let scheduled
  const proof=await prepareNativeWelcomePlan(s,at,async input=>{scheduled=input.plan.installments.map(i=>i.valorProgramado);return render()},v2)
  assert.ok(proof);assert.deepEqual(scheduled,[143850,143850,143850,143750])
  const body=[s.credit.customerName,...[0,400000,143850].map(v=>currency.format(v)),'4 cuotas quincenales · Fechas de pago: 02 y 17 de cada mes',currency.format(575300),'2 de enero de 2027']
  const input={operationKey:'bienvenida:credito:120',phone,body,template:v2}
  assert.ok(nativeWelcomePlanPayload(proof,input,at))
  assert.equal(nativeWelcomePlanPayload(proof,{...input,template:v1},at),null)
  assert.equal(nativeWelcomePlanPayload(proof,{...input,body:body.map((v,i)=>i===5?currency.format(575400):v)},at),null)
  for(const key of ['cuotaInicial','saldoBaseFinanciado','valorCuota','montoCredito']){
    const other=source();other.plan[key]+=1
    assert.equal(validateNativeWelcomePlanAuthority(other,proof.authority,at),false,key)
  }
  assert.ok(validateNativeWelcomePlanAuthority(s,proof.authority,at))
})

test('v2 states the actual recurring payment dates, including calendar exceptions and single-payment plans',async()=>{
  const formatDate=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
  const cases=[
    {frequency:'QUINCENAL',first:'2027-01-17',label:'4 cuotas quincenales · Fechas de pago: 02 y 17 de cada mes',general:'Días 02 y 17 de cada mes',message:'los días 02 y 17 de cada mes',second:'2027-02-02'},
    {frequency:'SEMANAL',first:'2027-01-04',label:'4 cuotas semanales · Fechas de pago: todos los lunes',general:'Todos los lunes',message:'todos los lunes',second:'2027-01-11'},
    {frequency:'CATORCENAL',first:'2027-01-02',label:'4 cuotas catorcenales · Fechas de pago: cada 14 días, los sábados',general:'Cada 14 días, los sábados',message:'cada 14 días, los sábados',second:'2027-01-16'},
    {frequency:'MENSUAL',first:'2027-01-31',label:'4 cuotas mensuales · Fechas de pago: día 31 de cada mes (o el último día si el mes es más corto)',general:'El día 31 de cada mes (o el último día si el mes es más corto)',message:'el día 31 de cada mes (o el último día si el mes es más corto)',second:'2027-02-28'},
    {frequency:'QUINCENAL',first:'2027-01-02',label:'1 cuota quincenal',general:'El 2 de enero de 2027',message:'el 2 de enero de 2027',single:true},
    {frequency:'QUINCENAL',first:'2027-01-02',label:'4 cuotas quincenales · Fechas de pago: 2 de enero de 2027 y 2 de febrero de 2027; las demás en el plan adjunto',general:'El 2 de enero de 2027 y el 2 de febrero de 2027; las demás en el plan adjunto',message:'el 2 de enero de 2027 y el 2 de febrero de 2027; las demás en el plan adjunto',irregular:true,second:'2027-02-02'},
  ]
  for(const entry of cases){
    const s=source();Object.assign(s.plan,{frecuenciaPago:entry.frequency,fechaPrimerPago:entry.first,fechaProximoPago:entry.first})
    if(entry.single)Object.assign(s.plan,{plazoMeses:1,montoCredito:143850,saldoBaseFinanciado:100000})
    if(entry.irregular){
      const dates=['2027-01-02','2027-02-02','2027-02-17','2027-03-02']
      s.plan.planCapitalVigente={version:'CAPITAL_REDUCCION_PLAZO_V1',revision:1,totalAbonadoAlCorte:0,abonosAlCorte:[],saldoCapitalAlCorte:400000,numeroCuotasOriginal:4,
        parametros:{capitalPendiente:400000,tasaPeriodo:0,cuotaCredito:143850,fianzaCuota:0,seguroCuota:0,numeroProximaCuota:1,fuente:'Calendario irregular ficticio'},
        cuotas:dates.map((fechaVencimiento,index)=>({numero:index+1,fechaVencimiento,valorProgramado:index===3?143750:143850,valorAbonadoAlCorte:0,eliminada:false,
          capital:100000,interes:index===3?43750:43850,fianza:0,seguro:0,saldoCapital:(3-index)*100000}))}
    }
    let dates
    const proof=await prepareNativeWelcomePlan(s,at,async input=>{dates=input.plan.installments.map(i=>i.fechaVencimiento);return render()},v2)
    assert.ok(proof,entry.label);assert.equal(dates[0],entry.first);if(entry.second)assert.equal(dates[1],entry.second)
    const body=[s.credit.customerName,...[s.plan.cuotaInicial,s.plan.saldoBaseFinanciado,s.plan.valorCuota].map(v=>currency.format(v)),entry.label,
      currency.format(s.plan.montoCredito),formatDate.format(new Date(entry.first+'T12:00:00Z'))]
    assert.ok(nativeWelcomePlanPayload(proof,{operationKey:'bienvenida:credito:120',phone,body,template:v2},at),entry.label)
    const reference=s.credit.equipment,plazo=entry.label.split(' · ')[0],costs=[s.plan.cuotaInicial,s.plan.saldoBaseFinanciado,s.plan.valorCuota].map(value=>currency.format(value)),first=formatDate.format(new Date(entry.first+'T12:00:00Z'));
    const general={...s,welcomeVariant:{kind:'general',allyId:null,reference}},specific={...s,welcomeVariant:{kind:'conectamos',allyId:1,reference}};
    for(const [routed,template,parameters] of [
      [general,v3,[s.credit.customerName,reference,'No disponible',...costs,plazo,currency.format(s.plan.montoCredito),entry.general,first]],
      [specific,con,[s.credit.customerName,entry.message,first,reference,...costs,plazo]],
    ]){
      const next=await prepareNativeWelcomePlan(routed,at,render,template);assert.ok(next,entry.message);
      assert.ok(nativeWelcomePlanPayload(next,{operationKey:'bienvenida:credito:120',phone,body:parameters,template},at),entry.message);
    }
  }
})

test('missing summary, changed contractual due date, invalid schedule and revoked consent prevent PDF generation',async()=>{
  let renders=0
  for(const change of [s=>delete s.plan.cuotaInicial,s=>{s.plan.cuotaInicial=null},s=>{s.plan.cuotaInicial=-1},s=>{s.plan.saldoBaseFinanciado=899999},
    s=>{s.plan.saldoBaseFinanciado=null},s=>{s.plan.montoCredito=100},s=>{s.plan.fechaProximoPago='2027-01-05'},s=>{s.consent.revoked=true}]){
    const s=source();change(s);assert.equal(await prepareNativeWelcomePlan(s,at,async()=>{renders++;return render()},v2),null)
  }
  assert.equal(renders,0)
  const legacy=source();delete legacy.plan.cuotaInicial;delete legacy.plan.saldoBaseFinanciado
  assert.ok(await prepareNativeWelcomePlan(legacy,at,render,v1))
})

function renderedBody(template,body){
  const content=WELCOME_PLAN_CONTENT[template];
  return content.body.replace(/\{\{([a-z_]+)\}\}/g,(_,name)=>body[content.names.indexOf(name)]);
}

test('both V3 layouts use the same canonical plan and operation key with the intended individual sales details',async()=>{
  const base=source(),reference='iPhone 13 128 GB',imei='000000000000001';
  base.credit.equipment=reference;
  const general={...base,welcomeVariant:{kind:'general',allyId:null,reference,imei}},ally={...base,welcomeVariant:{kind:'conectamos',allyId:41,reference}};
  const costs=[0,400000,143850].map(value=>currency.format(value));
  const generalBody=[base.credit.customerName,reference,imei,...costs,'4 cuotas quincenales',currency.format(575300),'Días 02 y 17 de cada mes','2 de enero de 2027'];
  const allyBody=[base.credit.customerName,'los días 02 y 17 de cada mes','2 de enero de 2027',reference,...costs,'4 cuotas quincenales'];
  const previews=[];
  for(const [variant,template,body] of [[general,v3,generalBody],[ally,con,allyBody]]){
    const proof=await prepareNativeWelcomePlan(variant,at,async input=>{previews.push(input);return render()},template);
    assert.ok(proof);assert.equal(proof.authority.operationKey,'bienvenida:credito:120');
    assert.ok(validateNativeWelcomePlanAuthority(variant,proof.authority,at));
    const send={operationKey:'bienvenida:credito:120',phone,body,template};
    assert.equal(nativeWelcomePlanPayload(proof,send,at).pdf.subarray(0,5).toString(),'%PDF-');
    assert.equal(nativeWelcomePlanPayload(proof,{...send,template:template===v3?con:v3},at),null);
    assert.equal(await prepareNativeWelcomePlan(variant,at,render,template===v3?con:v3),null);
    assert.equal(validateNativeWelcomePlanAuthority(template===v3?ally:general,proof.authority,at),false);
    const changed=structuredClone(variant);changed.welcomeVariant.allyId=42;
    assert.equal(validateNativeWelcomePlanAuthority(changed,proof.authority,at),false);
  }
  assert.deepEqual(previews[0].plan,previews[1].plan);
  const generalText=renderedBody(v3,generalBody),allyText=renderedBody(con,allyBody);
  assert.ok(generalText.includes(`\n\n━━━━━━━━━━━━━━━━\n📋 *RESUMEN DE TU CRÉDITO*\n━━━━━━━━━━━━━━━━\n\n▪️ Referencia: *${reference}*\n▪️ IMEI: *${imei}*\n`));
  assert.ok(generalText.includes('\n\n📅 *FECHAS DE PAGO*\n\n• Días 02 y 17 de cada mes.\n• Primer vencimiento: *2 de enero de 2027.*\n\n'));
  assert.ok(allyText.includes('\n\n🗓️ Recuerda que tus fechas de pago son los días 02 y 17 de cada mes.\n*Primer pago:* 2 de enero de 2027\n\n'));
  assert.ok(allyText.includes(`- *Referencia:* ${reference}\n- *Inicial:* ${costs[0]}\n- *Crédito:* ${costs[1]}\n- *Valor cuota:* ${costs[2]}\n- *Plazo:* 4 cuotas quincenales\n\n`));
  assert.equal(allyText.includes(imei),false);assert.equal(allyText.includes('*IMEI:*'),false);
  assert.equal(FINSER_WELCOME_PLAN_BUTTON.text,'APP FINSER PAY');
});

test('V5 binds the ten parameters to a verified model without a concatenated product',async()=>{
  const s=source(),reference='IPHONE 17 PRO MAX 256 GB',imei='000000000000001';
  s.credit.signedModel=reference;
  s.credit.equipment='IPHONE '+reference;
  s.welcomeVariant={kind:'general',allyId:1,reference,imei};
  const proof=await prepareNativeWelcomePlan(s,at,render,v5);
  assert.ok(proof);
  const body=[s.credit.customerName,reference,imei,...[0,400000,143850].map(value=>currency.format(value)),
    '4 cuotas quincenales',currency.format(575300),'Días 02 y 17 de cada mes','2 de enero de 2027'];
  const input={operationKey:'bienvenida:credito:120',phone,body,template:v5};
  assert.ok(nativeWelcomePlanPayload(proof,input,at));
  assert.equal(nativeWelcomePlanPayload(proof,{...input,template:v3},at),null);
  assert.equal(nativeWelcomePlanPayload(proof,{...input,body:body.map(value=>value===reference?s.credit.equipment:value)},at),null);
  const text=renderedBody(v5,body);
  assert.ok(text.includes('▪️ Referencia: *IPHONE 17 PRO MAX 256 GB*'));
  assert.ok(!text.includes('IPHONE IPHONE'));
  for(const change of [entry=>delete entry.credit.signedModel,entry=>{entry.welcomeVariant.reference=entry.credit.equipment}]){
    const altered=structuredClone(s);change(altered);
    assert.equal(await prepareNativeWelcomePlan(altered,at,render,v5),null);
    assert.equal(validateNativeWelcomePlanAuthority(altered,proof.authority,at),false);
  }
});

test('V3 displays availability honestly, rejects invalid reference and IMEI, and validates routing and consent again',async()=>{
  const base=source();base.welcomeVariant={kind:'general',allyId:2};
  const proof=await prepareNativeWelcomePlan(base,at,render,v3);assert.ok(proof);
  const body=[base.credit.customerName,'No disponible','No disponible',...[0,400000,143850].map(value=>currency.format(value)),
    '4 cuotas quincenales',currency.format(575300),'Días 02 y 17 de cada mes','2 de enero de 2027'];
  assert.ok(nativeWelcomePlanPayload(proof,{operationKey:'bienvenida:credito:120',phone,body,template:v3},at));
  assert.equal(validWelcomeEquipmentReference('iPhone 13 128 GB'),true);
  for(const invalid of ['000000000000001','IMEI 00000-0000000001','<nombre>','iPhone\n13',' iPhone 13 ']){
    assert.equal(validWelcomeEquipmentReference(invalid),false);
    const invalidGeneral={...base,credit:{...base.credit,equipment:invalid},welcomeVariant:{kind:'general',allyId:2,reference:invalid}};
    const invalidAlly={...invalidGeneral,welcomeVariant:{kind:'conectamos',allyId:2,reference:invalid}};
    assert.equal(await prepareNativeWelcomePlan(invalidGeneral,at,render,v3),null);
    assert.equal(await prepareNativeWelcomePlan(invalidAlly,at,render,con),null);
  }
  for(const tamper of [s=>delete s.welcomeVariant,s=>{s.welcomeVariant.imei='000000000000001'},s=>{s.welcomeVariant.reference=s.credit.equipment},s=>{s.consent.revoked=true},s=>{s.credit.phone='573000000001'}]){
    const other=structuredClone(base);tamper(other);assert.equal(validateNativeWelcomePlanAuthority(other,proof.authority,at),false);
  }
  for(const invalid of ['', '00000000000000', '0000000000000000', 123456789012345]){
    const other=structuredClone(base);other.welcomeVariant.imei=invalid;
    assert.equal(await prepareNativeWelcomePlan(other,at,render,v3),null);
  }
});

test('historical operation keys block either new layout before source or media work',async()=>{
  const env={WHATSAPP_AUTOMATIONS_PROVIDER:'meta',WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_AUTOMATION_SCOPE.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_AUTOMATION_SCOPE.wabaId,
    WHATSAPP_ATTENTION_ACCESS_TOKEN:'synthetic-test-no-network',WHATSAPP_GRAPH_API_VERSION:'v25.0',WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'true',
    WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:'true',WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v3,WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:'111111111111111',
    WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:'222222222222222'};
  for(const template of [v3,con,v5]){
    if(template===v5)Object.assign(env,{WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v5,WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:'1848082876428300'});
    let reads=0;
    const result=await sendNativeWelcomePlan(120,{existingReservation:async key=>{reads++;assert.equal(key,'bienvenida:credito:120');return 'existing'},
      loadSource:async()=>assert.fail('read despite prior send'),withAuthoritativeGuard:async()=>assert.fail('network path despite prior send')},{env,template});
    assert.deepEqual(result,{status:'unknown',code:'WELCOME_PLAN_EXISTING_RESERVATION'});assert.equal(reads,1);
  }
});

test('all seven summary terms must match the accepted contract for the same credit',()=>{
  const plan=calculateFrenchAmortization({valorVenta:500000,cuotaInicial:100000,numeroCuotas:4,tasaInteresEa:15,
    fianzaCuotaPorcentaje:1,seguroCuotaPorcentaje:0,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2027-01-02'})
  const seal=createFinancingTermsSeal({folio:'test-folio',documento:'0000000000',contrato:{tipoDocumento:'CC',clienteNombre:'Prueba',
    clienteTelefono:phone,clienteCorreo:'test@example.invalid',clienteDireccion:'Laboratorio',equipoMarca:'Prueba',equipoModelo:'T1',referenciaEquipo:'T1',imei:'000000000000000'},
    amortizacion:plan,parametros:{fianzaTotalPorcentaje:null,fianzaModalidad:'POR_CUOTA',fianzaFuente:'standard',tasaPeriodoDecimales:8,redondeoComercial:{modo:'PISO',multiplo:50}}})
  const credit={cuotaInicial:plan.cuotaInicial,saldoBaseFinanciado:plan.valorFinanciado,montoCredito:Math.round(plan.montoTotal*100)/100,valorCuota:plan.cuotaCobro,plazoMeses:4,frecuenciaPago:'QUINCENAL',fechaPrimerPago:new Date('2027-01-02T00:00:00.000Z')}
  const financial={cuotaInicial:credit.cuotaInicial,saldoBaseFinanciado:credit.saldoBaseFinanciado,saldoFinanciado:credit.montoCredito,valorCuota:credit.valorCuota,
    cuotas:4,frecuenciaPago:'QUINCENAL',fechaPrimerPago:credit.fechaPrimerPago.toISOString(),selloFinanciero:seal}
  const valid=(financiero)=>welcomeContractTermsMatch({...credit,contratoSnapshot:{financiero}})
  assert.equal(valid(financial),true)
  for(const key of Object.keys(financial)){const other={...financial};delete other[key];assert.equal(valid(other),false,key)}
  assert.equal(valid({...financial,saldoBaseFinanciado:575300}),false)
  assert.equal(valid({...financial,cuotaInicial:'0'}),false)
  assert.equal(welcomeContractTermsMatch({...credit,montoCredito:990000,contratoSnapshot:{financiero:{...financial,saldoFinanciado:990000}}}),false)
})

test('the contact-only permission proof is short-lived and cannot grant or render any credit plan',async()=>{
  const {consent,...request}=source()
  const env={WHATSAPP_ATTENTION_APP_SECRET:'synthetic-welcome-test-key'}
  const proof=prepareNativeWelcomePermission(request,at,env)
  assert.ok(proof)
  const input={operationKey:'bienvenida:permiso:credito:120',phone,body:[],template:'finser_permiso_plan_v1'}
  const payload=nativeWelcomePermissionPayload(proof,input,at)
  assert.match(payload.buttons.grant,/^fwp1_y_[A-Za-z0-9_-]{43}$/)
  assert.match(payload.buttons.decline,/^fwp1_n_[A-Za-z0-9_-]{43}$/)
  const stored=welcomePermissionReservationFingerprint(phone,proof.authority.sourceDigest,payload.buttons)
  const later=structuredClone(request);later.contact.validUntil='2026-12-29T00:38:00.000Z'
  assert.equal(matchesWelcomePermissionReservation(later,stored,env),true)
  for(const tamper of [s=>{s.plan.saldoBaseFinanciado++},s=>{s.plan.valorCuota++},s=>{s.plan.montoCredito++},
    s=>{s.contact.reference='changed-lab-draft'},s=>{s.plan.revisionRef='changed-lab-revision'},s=>{s.credit.phone='573000000001'}]){
    const changed=structuredClone(later);tamper(changed);assert.equal(matchesWelcomePermissionReservation(changed,stored,env),false)
  }
  assert.equal(matchesWelcomePermissionReservation(later,stored,{WHATSAPP_ATTENTION_APP_SECRET:'other-synthetic-test-key'}),false)
  assert.ok(validateNativeWelcomePermission(request,proof,at))
  assert.equal(nativeWelcomePermissionPayload({...proof},input,at),null)
  assert.equal(nativeWelcomePermissionPayload(proof,{...input,body:['Datos financieros']},at),null)
  assert.equal(nativeWelcomePermissionPayload(proof,{...input,phone:'573000000001'},at),null)
  assert.equal(nativeWelcomePermissionPayload(proof,{...input,operationKey:'bienvenida:permiso:credito:121'},at),null)
  assert.equal(nativeWelcomePermissionPayload(proof,{...input,template:v2},at),null)
  assert.equal(nativeWelcomePlanPayload(proof,{...input,template:v2},at),null)
  assert.equal(await prepareNativeWelcomePlan(request,at,render,v2),null)
  assert.equal(prepareNativeWelcomePermission({...request,consent},at,env),null)
  assert.equal(prepareNativeWelcomePermission(request,at,{}),null)
  assert.equal(prepareNativeWelcomePermission(request,new Date('2026-12-28T00:53:00Z'),env),null)
  assert.equal(nativeWelcomePermissionPayload(proof,input,new Date(proof.authority.validUntil)),null)
  const altered=structuredClone(request);altered.plan.saldoBaseFinanciado+=100
  assert.equal(validateNativeWelcomePermission(altered,proof,at),false)
})

test('consent from the later confirmed button authorizes only validated summary formats for the same credit inside the 24-hour window',async()=>{
  const s=source()
  const confirmed=new Date('2026-12-28T02:00:00Z')
  s.consent={...s.consent,purpose:'send-current-credit-plan-once',grantedAt:confirmed.toISOString(),validUntil:'2026-12-29T00:38:00.000Z'}
  s.contact.validUntil=s.consent.validUntil
  assert.ok(await prepareNativeWelcomePlan(s,confirmed,render,v2))
  assert.equal(await prepareNativeWelcomePlan(s,confirmed,render,v1),null)
  assert.equal(await prepareNativeWelcomePlan(s,confirmed,render,v3),null)
  assert.equal(await prepareNativeWelcomePlan(s,confirmed,render,con),null)
  assert.ok(await prepareNativeWelcomePlan({...s,welcomeVariant:{kind:'general',allyId:null}},confirmed,render,v3))
  assert.ok(await prepareNativeWelcomePlan({...s,welcomeVariant:{kind:'conectamos',allyId:41,reference:s.credit.equipment}},confirmed,render,con))
  const sameSecond=structuredClone(s)
  sameSecond.credit.createdAt='2026-12-28T00:38:00.500Z'
  sameSecond.consent.grantedAt='2026-12-28T00:38:00.000Z'
  assert.ok(await prepareNativeWelcomePlan(sameSecond,confirmed,render,v2))
  sameSecond.consent.grantedAt='2026-12-28T00:37:59.000Z'
  assert.equal(await prepareNativeWelcomePlan(sameSecond,confirmed,render,v2),null)
  for(const override of [{revoked:true},{creditId:42},{phone:'573000000001'},{grantedAt:'2026-12-27T01:00:00.000Z'},{validUntil:'2027-01-01T00:00:00.000Z'}]){
    assert.equal(await prepareNativeWelcomePlan({...s,consent:{...s.consent,...override}},confirmed,render,v2),null)
  }
})
