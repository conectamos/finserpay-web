import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const readProjectFile = (file) =>
  readFile(path.join(projectRoot, file), "utf8");

const factoryPromise = readProjectFile(
  "app/dashboard/creditos/credit-factory-console.tsx"
);
const stylesPromise = readProjectFile("app/globals.css");

// Exercise the shared proposal and equipment components with the actual
// props from the factory. Only CSS modules have no runtime in Node.
const require = createRequire(import.meta.url);
function executeTsx(source, context) {
  const code = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  return runInNewContext(code, { require, exports: {}, ...context }, { timeout: 1000 });
}

async function component(file, imports = {}) {
  const exports = {};
  executeTsx(await readProjectFile("app/dashboard/creditos/" + file + ".tsx"), {
    exports,
    require(name) {
      if (name.endsWith(".module.css")) return { default: {} };
      return imports[name] || require(name);
    },
  });
  return exports.default;
}

const EquipmentVisual = await component("equipment-visual");
const CreditFinancingProposal = await component("credit-financing-proposal", {
  "./equipment-visual": { default: EquipmentVisual },
});

function sourceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);

  assert.ok(start >= 0, `No se encontró ${startMarker}`);
  assert.ok(end > start, `No se encontró ${endMarker}`);
  return source.slice(start, end);
}

function sourceFrom(source, startMarker) {
  const start = source.indexOf(startMarker);

  assert.ok(start >= 0, `No se encontró ${startMarker}`);
  return source.slice(start);
}

function sourceWindow(source, marker, length = 6_000) {
  const start = source.indexOf(marker);

  assert.ok(start >= 0, `No se encontró ${marker}`);
  return source.slice(start, start + length);
}

async function stepTwoSources() {
  const factory = await factoryPromise;
  return {
    factory,
    derived: sourceBetween(
      factory,
      "const financialPreviewReady =",
      "const contratoListo ="
    ),
    step: sourceBetween(
      factory,
      "{wizardStep === 2 && (",
      "{!hideIdentityWizardStep && wizardStep === 3 && ("
    ),
  };
}

test("el equipo cuenta cuatro campos y exige un IMEI de exactamente 15 dígitos", async () => {
  const { factory, derived, step } = await stepTwoSources();

  assert.match(
    derived,
    /const stepTwoEquipmentFieldChecks = \[[\s\S]*Boolean\(equipoMarca\.trim\(\)\)[\s\S]*Boolean\(equipoModelo\.trim\(\)\)[\s\S]*simulatorMode \|\| imeiValido[\s\S]*valorTotalEquipoNumero > 0[\s\S]*\];/
  );
  assert.match(
    derived,
    /stepTwoEquipmentFieldChecks\.filter\(Boolean\)\.length/
  );
  assert.match(derived, /stepTwoEquipmentValidCount === 4/);
  assert.match(step, /stepTwoEquipmentValidCount \+\s*" de 4 datos del equipo válidos"/);
  assert.match(step, /\{stepTwoEquipmentValidCount\} de 4/);

  assert.match(factory, /const imeiDigits = imei\.replace\(\/\\D\/g, ""\);/);
  assert.match(factory, /const imeiValido = imeiDigits\.length === 15;/);
  assert.match(
    step,
    /setImei\([\s\S]*?event\.target\.value\.replace\(\/\\D\/g, ""\)\.slice\(0, 15\)[\s\S]*?\)/
  );
  assert.match(step, /inputMode="numeric"/);
  assert.match(step, /maxLength=\{15\}/);
  assert.match(step, /imeiDigits\.length > 0 && !imeiValido/);
  assert.match(step, /imeiDigits\.length \+ "\/15 dígitos"/);
});

test("el IMEI no bloquea el cálculo del plan, pero sí el avance a identidad", async () => {
  const { factory, derived, step } = await stepTwoSources();
  const planEquipment = sourceBetween(
    derived,
    "const stepTwoPlanEquipmentReady =",
    "const stepTwoPolicyAvailable ="
  );

  assert.match(planEquipment, /Boolean\(equipoMarca\.trim\(\)\)/);
  assert.match(planEquipment, /Boolean\(equipoModelo\.trim\(\)\)/);
  assert.match(planEquipment, /valorTotalEquipoNumero > 0/);
  assert.doesNotMatch(planEquipment, /imeiValido|imeiDigits/);

  assert.match(
    derived,
    /const stepTwoPolicyAvailable = simulatorMode[\s\S]*\? simulationPolicyReady[\s\S]*!dataCreditoCreditCreationMode \|\|[\s\S]*dataCreditoBypassed \|\|[\s\S]*Boolean\(activeDataCreditoOffer\);/
  );
  assert.match(
    derived,
    /const stepTwoPlanLocked =\s*!stepTwoPlanEquipmentReady \|\|\s*!stepTwoPolicyAvailable \|\|\s*signedContractEditLocked \|\|\s*firmaSeguroDraftCorrectionPending \|\|\s*Boolean\(firmaSeguroDraftProcess\?\.processUuid\);/
  );
  assert.match(derived, /const signedContractEditLocked = aucoStarted \|\|/);
  assert.match(derived, /const stepEquipoReady =[\s\S]*?\(simulatorMode \|\| imeiValido\);/);
  assert.match(derived, /const stepTwoProposalReady =\s*stepTwoPlanEquipmentReady && stepTwoPolicyAvailable && financialPreviewReady;/);
  assert.match(derived, /const stepTwoComplete =\s*stepEquipoReady &&/);
  const optionSyncMarker = "setPlazoMeses(creditInstallmentOptions[0]);";
  const optionSyncPosition = factory.indexOf(optionSyncMarker);
  assert.ok(optionSyncPosition >= 0);
  const optionSyncStart = factory.lastIndexOf("  useEffect(() => {", optionSyncPosition);
  const optionSync = factory.slice(optionSyncStart, optionSyncPosition + optionSyncMarker.length);
  assert.match(optionSync, /!stepTwoPlanEquipmentReady \|\|/);
  assert.doesNotMatch(optionSync, /stepTwoEquipmentReady|imeiValido/);
  assert.match(step, /stepTwoPlanLocked \? "is-locked" : ""/);
  assert.match(step, /id="step-two-plan-availability"/);
  assert.match(step, /"Política no disponible"/);
  assert.match(step, /"Completa la marca, el modelo y el precio para configurar el plan\."/);
  assert.match(step, /"Configura el plan; ingresa el IMEI antes de continuar\."/);
  assert.match(step, /term=\{stepTwoPlanEquipmentReady && stepTwoPlanSelectionValid \? plazoMesesNumero : null\}/);
  assert.match(factory, /if \(createClientMode && !simulatorMode && wizardStep === 2 && targetStep > 2\) \{\s*await requestEquipmentImeiConfirmation\(targetStep\);\s*return;/);
  assert.match(
    step,
    /<fieldset[\s\S]*?disabled=\{stepTwoPlanLocked\}[\s\S]*?aria-describedby="step-two-plan-availability"[\s\S]*?className="fp-step2-plan-fields"/
  );
});

test("la inicial sincroniza input y range y los plazos provienen de opciones dinámicas", async () => {
  const { derived, step } = await stepTwoSources();

  assert.match(step, /value=\{currencyInputValue\(cuotaInicial\)\}/);
  assert.match(
    step,
    /setCuotaInicial\([\s\S]*?event\.target\.value\.replace\(\/\\D\/g, ""\)[\s\S]*?\)/
  );
  assert.match(
    step,
    /type="range"[\s\S]*?min=\{stepTwoInitialMinimum\}[\s\S]*?max=\{stepTwoInitialMaximum\}[\s\S]*?value=\{stepTwoInitialRangeValue\}[\s\S]*?setCuotaInicial\(event\.target\.value\)/
  );
  assert.match(step, /Mínimo: \{currency\(stepTwoInitialMinimum\)\}/);
  assert.match(step, /Máximo: \{currency\(stepTwoInitialMaximum\)\}/);
  assert.match(
    derived,
    /creditInstallmentOptions\.length > 0 &&[\s\S]*creditInstallmentOptions\.includes\(plazoMeses\)/
  );
  assert.match(step, /creditInstallmentOptions\.length <= 6/);
  assert.equal(
    (step.match(/creditInstallmentOptions\.map\(\(option\) => \(/g) || []).length,
    2
  );
  assert.match(step, /role="radiogroup"[\s\S]*checked=\{plazoMeses === option\}/);
  assert.match(
    step,
    /<select[\s\S]*?id="step-two-installments"[\s\S]*?setPlazoMeses\(event\.target\.value\)/
  );
  assert.doesNotMatch(
    step,
    /<option[^>]*value="(?:6|12|18|24|36|48)"/
  );
});

test("la propuesta se recalcula con las variables financieras reales", async () => {
  const { step } = await stepTwoSources();
  const element = sourceBetween(step, "<CreditFinancingProposal", "/>") + "/>";
  const render = (changes = {}) => renderToStaticMarkup(executeTsx("(" + element + ")", {
    CreditFinancingProposal, displayEquipmentName: "Equipo de prueba", equipoMarca: "Equipo",
    currentDevicePlatform: "android", stepTwoProposalReady: true, frecuenciaPagoLabel: "Quincenal",
    valorCuota: 73_210, valorTotalEquipoNumero: 1_250_000, cuotaInicialValida: true, cuotaInicialNumero: 350_000,
    saldoBaseFinanciado: 900_000, stepTwoPlanEquipmentReady: true, stepTwoPlanSelectionValid: true,
    plazoMesesNumero: 18, ...changes,
  })).replace(/\s+/g, " ");
  const proposal = render();
  assert.match(proposal, /aria-live="polite"/);
  assert.match(proposal, /<strong>Equipo de prueba<\/strong>/);
  assert.match(proposal, /<dt>Valor del equipo<\/dt><dd>\$ ?1\.250\.000<\/dd>/);
  assert.match(proposal, /<dt>Inicial<\/dt><dd>\$ ?350\.000<\/dd>/);
  assert.match(proposal, /<dt>Financiado<\/dt><dd>\$ ?900\.000<\/dd>/);
  assert.match(proposal, /<dt>Plazo<\/dt><dd>18 cuotas<\/dd>/);
  assert.match(proposal, /<dt>Cuota quincenal<\/dt><dd>\$ ?73\.210<\/dd>/);
  assert.match(render({ frecuenciaPagoLabel: "Mensual", valorCuota: 150_700 }), /<dt>Cuota mensual<\/dt><dd>\$ ?150\.700<\/dd>/);
  const pending = render({ stepTwoProposalReady: false, valorTotalEquipoNumero: 0,
    cuotaInicialValida: false, stepTwoPlanSelectionValid: false });
  assert.equal(pending.match(/<dd>—<\/dd>/g)?.length, 5);
  assert.doesNotMatch(pending, />\s*\$\s*0\s*</);
});

test("Continuar refleja pending, expone aria-busy y evita envíos duplicados", async () => {
  const { factory, derived } = await stepTwoSources();
  const handler = sourceBetween(
    factory,
    "const handleStepTwoContinue = async () => {",
    "const createWhatsAppOtp"
  );
  const actions = sourceBetween(factory, 'className="fp-step2-action-buttons"', "</div>");

  assert.match(factory, /const stepTwoContinueInFlightRef = useRef\(false\);/);
  assert.match(
    derived,
    /const stepTwoOperationPending =[\s\S]*creating \|\|[\s\S]*firmaSeguroSubmitting \|\|[\s\S]*iphoneFactorySignaturePending \|\|[\s\S]*draftStatus === "loading" \|\|[\s\S]*draftStatus === "saving" \|\|[\s\S]*stepTwoContinuing;/
  );
  const disabled = sourceBetween(derived, "const stepTwoContinueDisabled =", "const stepTwoProposalReady =");
  for (const correction of [false, true]) {
    for (const complete of [false, true]) {
      for (const pending of [false, true]) {
        for (const imei of ["9".repeat(14), "9".repeat(15), "9".repeat(16)]) {
          assert.equal(runInNewContext(disabled + "stepTwoContinueDisabled", {
            firmaSeguroDraftCorrectionPending: correction, stepTwoComplete: complete,
            stepTwoOperationPending: pending, imeiDigits: imei,
          }), pending || (correction ? imei.length !== 15 : !complete));
        }
      }
    }
  }
  assert.match(
    handler,
    /stepTwoContinueInFlightRef\.current \|\|[\s\S]*stepTwoContinueDisabled[\s\S]*return;/
  );
  assert.match(handler, /stepTwoContinueInFlightRef\.current = true;/);
  assert.match(handler, /setStepTwoContinuing\(true\);/);
  assert.match(
    handler,
    /try \{[\s\S]*await advanceToStep\(nextVisibleWizardStep\(wizardStep\)\);[\s\S]*\} finally \{[\s\S]*stepTwoContinueInFlightRef\.current = false;[\s\S]*setStepTwoContinuing\(false\);/
  );
  assert.match(actions, /onClick=\{\(\) => void handleStepTwoContinue\(\)\}/);
  assert.match(actions, /disabled=\{stepTwoContinueDisabled\}/);
  assert.match(actions, /aria-disabled=\{stepTwoContinueDisabled\}/);
  assert.match(
    actions,
    /aria-busy=\{[\s\S]*?stepTwoContinuing \|\| draftStatus === "saving"[\s\S]*?\}/
  );
  assert.match(actions, /draftStatus === "saving"[\s\S]*?"Guardando…"/);
  assert.match(actions, /stepTwoContinuing[\s\S]*?"Continuando…"[\s\S]*?: "Continuar"/);
});

test("un precio temporalmente inválido conserva la inicial y el borrador restaura el paso 2", async () => {
  const { factory } = await stepTwoSources();
  const preserveInitial = sourceWindow(
    factory,
    "setCuotaInicial((currentValue) => {",
    1_200
  );
  const restore = sourceBetween(
    factory,
    "const applyDraftPayload = (draft: CreditDraftItem, assigned: AucoSummary | null = null) => {",
    "const createNewSaleFromClient"
  );

  assert.match(
    preserveInitial,
    /if \(!valorTotalEquipoNumero && currentValue\) \{[\s\S]*return currentValue;[\s\S]*\}/
  );
  assert.match(
    preserveInitial,
    /resolveInitialPaymentAfterMinimumRefresh\(\{[\s\S]*currentValue,[\s\S]*totalValue: valorEquipoTotal,[\s\S]*minimumValue: cuotaInicialMinimaNumero,[\s\S]*preserveCurrent: draftResumeHydrating \|\| firmaSeguroProcessExists/
  );

  assert.match(
    restore,
    /const restoringAucoIphone = restoredDevicePlatform === "iphone" && hasStartedAucoProcess\(assigned\);/
  );
  assert.match(restore, /const signedPlan = restoringAucoIphone && assigned\?\.signed && assigned\.identityApproved &&\s*assigned\.financialTermsChecksum \? assigned\.remission : null;/);
  assert.match(restore, /const restoredInstallments = signedPlan \? String\(signedPlan\.numeroCuotas\)\s*: value\("plazoMeses"\) \|\| \(restoringAucoIphone \? "" : plazoMeses\);/);
  assert.match(restore, /if \(restoringAucoIphone\) \{\s*iphonePlanDefaultsLockedRef\.current = true;\s*if \(!parseCreditInstallmentSelection\(restoredInstallments, MAX_CREDIT_INSTALLMENTS\)/);
  assert.match(
    restore,
    /pendingDraftFinancialTermsRef\.current = \{[\s\S]*plazoMeses: restoredInstallments,[\s\S]*fechaPrimerPago: restoredFirstPaymentDate,[\s\S]*frecuenciaPago: restoredPaymentFrequency,[\s\S]*restoringDraft: true,/
  );
  assert.match(restore, /setEquipoMarca\(restoredEquipoMarca\);/);
  assert.match(restore, /setEquipoModelo\(restoredEquipoModelo\);/);
  assert.match(restore, /setImei\(restoredImei\);/);
  assert.match(
    restore,
    /setValorEquipoTotal\(value\("valorEquipoTotal"\)\);/
  );
  assert.match(restore, /setCuotaInicial\(signedPlan \? String\(signedPlan\.valorInicial\) : value\("cuotaInicial"\)\);/);
  assert.match(restore, /setPlazoMeses\(restoredInstallments\);/);
  assert.match(restore, /setFechaPrimerPago\(restoredFirstPaymentDate\);/);
});

test("Limpiar usa ConfirmDialog y solo borra los datos editables del paso 2", async () => {
  const { factory } = await stepTwoSources();
  const clear = sourceBetween(
    factory,
    "const clearStepTwoFields = () => {",
    "const resetForm = () => {"
  );
  const dialog = sourceWindow(
    factory,
    "open={stepTwoClearConfirmOpen}",
    1_000
  );

  assert.match(factory, /const firmaSeguroProcessExists = auco \? aucoStarted : Boolean\(\s*firmaSeguroDraftProcess\?\.processUuid\s*\);/);
  assert.match(clear, /if \(firmaSeguroProcessExists \|\| firmaSeguroDraftCorrectionPending\) \{[\s\S]*?return;\s*\}/);
  assert.match(factory, /onClick=\{\(\) => setStepTwoClearConfirmOpen\(true\)\}\s*disabled=\{stepTwoOperationPending \|\| firmaSeguroProcessExists \|\| firmaSeguroDraftCorrectionPending\}/);
  for (const setter of [
    "setEquipoMarca",
    "setEquipoModelo",
    "setImei",
    "setValorEquipoTotal",
    "setCuotaInicial",
    "setPlazoMeses",
  ]) {
    assert.match(clear, new RegExp(`${setter}\\(\"\"\\)`));
  }
  assert.match(
    clear,
    /Se limpiaron únicamente los datos editables de equipo y plan\./
  );
  assert.doesNotMatch(
    clear,
    /(?:setCliente|setReferenciaFamiliar|setDataCredito|setDraftId|setWizardStep|setContrato|setFechaPrimerPago|setFrecuenciaPagoCredito)\(/
  );

  assert.match(dialog, /title="Limpiar equipo y plan"/);
  assert.match(dialog, /Los datos del cliente, la oferta y los demás pasos se conservarán\./);
  assert.match(dialog, /confirmLabel="Limpiar paso 2"/);
  assert.match(dialog, /onCancel=\{\(\) => setStepTwoClearConfirmOpen\(false\)\}/);
  assert.match(dialog, /onConfirm=\{clearStepTwoFields\}/);
});

test("el equipo usa un Smartphone local como fallback y no solicita una imagen externa", async () => {
  const { step } = await stepTwoSources();
  const devicePreview = sourceBetween(
    step,
    'className="fp-step2-device-preview"',
    'className="fp-step2-equipment-details"'
  );
  const styles = sourceFrom(
    await stylesPromise,
    "/* Step 2 — equipment and plan */"
  );

  assert.match(devicePreview, /<EquipmentVisual reference=\{displayEquipmentName\} platform=\{currentDevicePlatform\} \/>/);
  assert.match(devicePreview, /displayEquipmentName \|\| "Sin equipo seleccionado"/);
  assert.match(devicePreview, /Selecciona una marca y modelo/);
  assert.doesNotMatch(devicePreview, /<(?:img|NextImage|Image)\b|\bimageUrl=/i);
  assert.doesNotMatch(sourceBetween(step, "<CreditFinancingProposal", "/>"), /\bimageUrl=/);
  const visual = platform => renderToStaticMarkup(createElement(EquipmentVisual, { reference: "", platform }));
  const fallback = visual(null);
  assert.match(fallback, /<svg [^>]*lucide-smartphone/);
  assert.doesNotMatch(fallback, /<img\b/i);
  for (const [platform, icon] of [["android", "android"], ["iphone", "apple"]]) {
    const html = decodeURIComponent(visual(platform));
    assert.ok(html.includes("/assets/dashboard/" + icon + ".svg"));
    assert.doesNotMatch(html, /(?:src|srcSet|url)=["']?(?:https?:)?\/\//i);
  }
  assert.doesNotMatch(styles, /url\(/i);
  assert.doesNotMatch(await readProjectFile("app/dashboard/creditos/equipment-signature.module.css"), /url\(/i);
});

test("el CSS del paso 2 responde sin overflow horizontal y respeta reduced motion", async () => {
  const styles = sourceFrom(
    await stylesPromise,
    "/* Step 2 — equipment and plan */"
  );

  assert.match(styles, /\.fp-step2 \{[\s\S]*?min-width: 0;/);
  assert.match(
    styles,
    /\.fp-step2-card \{[\s\S]*?grid-template-columns: minmax\(0, 1\.05fr\) minmax\(0, 0\.95fr\);[\s\S]*?overflow: hidden;/
  );
  assert.match(
    styles,
    /\.fp-step2-proposal \{[\s\S]*?grid-template-columns: minmax\(190px, 0\.95fr\) minmax\(0, 4fr\);[\s\S]*?overflow: hidden;/
  );
  assert.ok(
    (styles.match(/min-width: 0;/g) || []).length >= 6,
    "Los contenedores del paso 2 deben poder encogerse sin desbordar"
  );
  assert.match(
    styles,
    /@media \(max-width: 1180px\)[\s\S]*?\.fp-step2-card \{[\s\S]*?grid-template-columns: 1fr;[\s\S]*?\.fp-step2-proposal-metrics \{[\s\S]*?repeat\(3, minmax\(0, 1fr\)\)/
  );
  assert.match(
    styles,
    /@media \(max-width: 760px\)[\s\S]*?\.fp-step2-equipment-fields,[\s\S]*?\.fp-step2-equipment-lower,[\s\S]*?\.fp-step2-plan-meta \{[\s\S]*?grid-template-columns: 1fr;[\s\S]*?\.fp-step2-proposal-metrics \{[\s\S]*?repeat\(2, minmax\(0, 1fr\)\)/
  );
  assert.match(
    styles,
    /@media \(max-width: 440px\)[\s\S]*?\.fp-step2-proposal-metrics \{[\s\S]*?grid-template-columns: 1fr;[\s\S]*?\.fp-step2-action-buttons \{[\s\S]*?grid-template-columns: 1fr;/
  );
  assert.match(
    styles,
    /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.fp-step2 \*,[\s\S]*?\.fp-step2-actions \*[\s\S]*?transition: none !important;/
  );
  assert.doesNotMatch(styles, /overflow-x:\s*(?:auto|scroll)/);
});

test("el alcance visual fp-step2 tambien se activa en el simulador", async () => {
  const { factory } = await stepTwoSources();
  const appShell = sourceWindow(
    factory,
    '"fp-shell text-slate-950"',
    1_000
  );
  const styles = await stylesPromise;

  assert.match(
    styles,
    /\.fp-credit-factory \.fp-step2 \{/,
    "Los estilos del rediseno estan anclados a fp-credit-factory"
  );
  assert.match(
    appShell,
    /createClientMode\s*\|\|\s*simulatorMode\s*\?\s*"fp-credit-factory"\s*:\s*""/,
    "El simulador debe recibir el contenedor fp-credit-factory que habilita los estilos fp-step2"
  );
  assert.doesNotMatch(
    appShell,
    /createClientMode\s*\?\s*"fp-credit-factory"\s*:\s*""/,
    "No se debe limitar el alcance de fp-step2 unicamente al flujo de Fabrica"
  );
});
