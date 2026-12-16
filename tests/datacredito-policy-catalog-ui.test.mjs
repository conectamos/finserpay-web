import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const [consoleSource, pageSource, manualCapSource, gateSource] = await Promise.all([
  readFile(
    new URL(
      "../app/dashboard/parametros-credito/datacredito-policy-console.tsx",
      import.meta.url
    ),
    "utf8"
  ),
  readFile(
    new URL(
      "../app/dashboard/parametros-credito/page.tsx",
      import.meta.url
    ),
    "utf8"
  ),
  readFile(
    new URL(
      "../app/dashboard/parametros-credito/manual-credit-cap-console.tsx",
      import.meta.url
    ),
    "utf8"
  ),
  readFile(
    new URL(
      "../app/dashboard/creditos/datacredito-prequalification-gate.tsx",
      import.meta.url
    ),
    "utf8"
  ),
]);

test("usa una sola vista de edición basada en políticas", () => {
  assert.match(pageSource, /import DatacreditoPolicyConsole/);
  assert.doesNotMatch(pageSource, /CreditParametersConsole/);
  assert.match(pageSource, /href="\/dashboard"/);
  assert.match(pageSource, /href="\/dashboard\/creditos"/);
  assert.match(pageSource, /Parámetros de crédito \| FINSER PAY/);
  assert.equal((consoleSource.match(/<h1\b/g) || []).length, 1);
  assert.doesNotMatch(consoleSource, /Fianza de banda legada/);
  assert.doesNotMatch(
    consoleSource,
    /excepción\s+explícita\s+por\s+cédula/i
  );
});

test("edita monto, plazo y tope de cuota desde cada banda DataCrédito", () => {
  assert.match(consoleSource, /installmentCount: number/);
  assert.match(consoleSource, /maxInstallmentAmount: number \| null/);
  assert.match(consoleSource, /Plazo máximo \(cuotas\)/);
  assert.match(consoleSource, /Monto máximo a financiar/);
  assert.match(consoleSource, /Tope de cuota iPhone/);
  assert.match(
    consoleSource,
    /MAX_INSTALLMENT_COUNT = DATACREDITO_MAX_INSTALLMENT_COUNT/
  );
  assert.match(
    consoleSource,
    /DEFAULT_ANDROID_INSTALLMENT_COUNT =\s*DATACREDITO_DEFAULT_ANDROID_INSTALLMENT_COUNT/
  );
  assert.match(
    consoleSource,
    /DEFAULT_IPHONE_INSTALLMENT_COUNT =\s*DATACREDITO_DEFAULT_IPHONE_INSTALLMENT_COUNT/
  );
  assert.match(
    consoleSource,
    /DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT =\s*DATACREDITO_DEFAULT_IPHONE_MAX_INSTALLMENT_AMOUNT/
  );
  assert.match(consoleSource, /suretyPercentage: String\(band\.suretyPercentage\)/);
});

test("gestiona un catálogo de políticas con revisiones inmutables", () => {
  assert.match(
    consoleSource,
    /fetch\("\/api\/creditos\/datacredito\/politicas"/
  );
  assert.match(consoleSource, /method: "POST"/);
  assert.match(consoleSource, /setNewPolicyBands\(selectedProfile\.bands\.map\(toEditableBand\)\)/);
  assert.match(consoleSource, /bands: newPolicyBandValidation\.canonicalBands/);
  assert.match(consoleSource, /action: "SAVE_REVISION"/);
  assert.match(consoleSource, /expectedVersion: version/);
  assert.match(consoleSource, /POLICY_VERSION_CONFLICT/);
  assert.match(consoleSource, /Publicar nueva versión/);
  assert.match(consoleSource, /Las revisiones históricas se conservarán/);
});

test("guarda política y cupo diario por aliado con concurrencia optimista", () => {
  assert.match(consoleSource, /action: "ASSIGN_ALLY"/);
  assert.match(consoleSource, /expectedPolicyId: change\.ally\.policyId/);
  assert.match(consoleSource, /POLICY_ASSIGNMENT_CONFLICT/);
  assert.match(consoleSource, /value=\{draftPolicyId\}/);
  assert.match(consoleSource, /Guardar políticas y cupos diarios/);
  assert.match(consoleSource, /exactamente una política/);
  assert.match(consoleSource, /solo afecta las nuevas[\s\S]*consultas/);
});

test("la consola conserva navegación accesible y estados responsivos", () => {
  assert.match(consoleSource, /<Tabs\b[^>]*aria-label="Vistas de parámetros de crédito"/);
  assert.match(consoleSource, /role="tab"/);
  assert.match(consoleSource, /role="tabpanel"/);
  assert.match(consoleSource, /aria-controls="datacredito-policies-panel"/);
  assert.match(consoleSource, /aria-controls="datacredito-assignments-panel"/);
  assert.match(consoleSource, /aria-controls="datacredito-document-limits-panel"/);
  assert.match(consoleSource, /<DataTable className=\{[^\n]+styles\.table[^\n]+\}>/);
  assert.match(consoleSource, /aria-label=\{`Política para \$\{ally\.name\}`\}/);
});

test("integra cupos máximos manuales por cédula como una tercera pestaña", () => {
  assert.match(consoleSource, /import ManualCreditCapConsole/);
  assert.match(
    consoleSource,
    /type PolicyConsoleTab = "POLICIES" \| "ASSIGNMENTS" \| "DOCUMENT_LIMITS"/
  );
  assert.match(consoleSource, /Cupos por cédula/);
  assert.match(consoleSource, /id="datacredito-document-limits-tab"/);
  assert.match(consoleSource, /id="datacredito-document-limits-panel"/);
  assert.match(consoleSource, /<ManualCreditCapConsole \/>/);
});

test("administra cupos enmascarados con búsqueda exacta y concurrencia", () => {
  assert.match(
    manualCapSource,
    /ENDPOINT = "\/api\/creditos\/datacredito\/cupos-manuales"/
  );
  assert.match(manualCapSource, /payload\.items/);
  assert.match(manualCapSource, /documentLast4/);
  assert.match(manualCapSource, /return `•••• \$\{last4\}`/);
  assert.doesNotMatch(manualCapSource, /item\.documentNumber/);
  assert.match(manualCapSource, /Buscar cédula exacta/);
  assert.match(manualCapSource, /`\$\{ENDPOINT\}\/buscar`/);
  assert.match(
    manualCapSource,
    /JSON\.stringify\(\{ documentNumber: documentFilter, estado: statusFilter \}\)/
  );
  assert.doesNotMatch(manualCapSource, /params\.set\("documento"/);
  assert.match(manualCapSource, /method: exactSearch \? "POST" : "GET"/);
  assert.match(manualCapSource, /pendingMutation\.kind === "CREATE" \? "POST" : "PATCH"/);
  assert.match(manualCapSource, /expectedVersion: pendingMutation\.item\.version/);
  assert.match(manualCapSource, /mutationId: newMutationId\(\)/);
  assert.match(manualCapSource, /crypto\.randomUUID\(\)/);
});

test("confirma crear, editar, desactivar y reactivar un cupo manual", () => {
  assert.match(manualCapSource, /Crear cupo manual/);
  assert.match(manualCapSource, /Actualizar cupo manual/);
  assert.match(manualCapSource, /Desactivar cupo manual/);
  assert.match(manualCapSource, /Reactivar cupo manual/);
  assert.match(manualCapSource, /<ConfirmDialog/);
  assert.match(manualCapSource, /danger=\{confirmation\?\.danger === true\}/);
  assert.match(manualCapSource, /<LoadingState label="Cargando cupos manuales\.\.\." \/>/);
  assert.match(manualCapSource, /<EmptyState/);
  assert.match(manualCapSource, /role="alert"/);
  assert.match(manualCapSource, /<StatusPill tone=\{item\.active \? "positive" : "neutral"\}>/);
  assert.match(manualCapSource, /beginCreate\(documentFilter\)/);
  assert.doesNotMatch(manualCapSource, /#[0-9a-fA-F]{3,8}/);
});


test("tolera aliados sin código y muestra un fallback legible", () => {
  assert.match(consoleSource, /code: string \| null/);
  assert.match(consoleSource, /branchQuotaAlly\.code \|\| "Sin código"/);
  assert.match(consoleSource, /ally\.code \|\| ""/);
  assert.doesNotMatch(consoleSource, /!name \|\|\s*!code \|\|\s*!policyId/);
});

test("preserva borradores de asignación y limpia solo aliados confirmados", () => {
  assert.match(consoleSource, /preserveAssignmentDrafts = false/);
  assert.match(consoleSource, /confirmedAllyIds: number\[\] = \[\]/);
  assert.match(consoleSource, /confirmedAllyIdSet\.has\(ally\.id\)/);
  assert.match(consoleSource, /completedAllyIds\.push\(change\.ally\.id\)/);
  assert.match(consoleSource, /applyCatalog\(catalog, selectedProfile\.id, false, true\)/);
  assert.match(consoleSource, /applyCatalog\(catalog, createdPolicyId, false, true\)/);
});

test("bloquea duplicar un borrador y usa la fecha de la revisión publicada", () => {
  assert.match(consoleSource, /revisionCreatedAt: string \| null/);
  assert.match(consoleSource, /readString\(value\.revisionCreatedAt\)/);
  assert.match(
    consoleSource,
    /profile\?\.revisionCreatedAt \?\? profile\?\.updatedAt \?\? null/
  );
  assert.match(
    consoleSource,
    /disabled=\{policyActionDisabled \|\| hasUnsavedChanges \|\| Boolean\(pendingBandRemoval\)\}/
  );
  assert.match(consoleSource, /Publica los cambios o recarga para descartarlos/);
});

test("configura cuatro umbrales de mora versionados antes de las bandas", () => {
  assert.match(
    consoleSource,
    /priorityRules: DataCreditoPolicyPriorityRules \| null/
  );
  assert.match(
    consoleSource,
    /DEFAULT_PRIORITY_REJECTION_AMOUNT_COP = 2_000_000/
  );
  assert.match(
    consoleSource,
    /parsePriorityRules\(value\.priorityRules, `Política \$\{index \+ 1\}`\)/
  );
  assert.match(consoleSource, /telcoDelinquency\.enabled !== true/);
  assert.match(consoleSource, /totalDelinquency\.enabled !== true/);
  assert.match(
    consoleSource,
    /MAX_PRIORITY_REJECTION_AMOUNT_COP =\s*DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT/
  );
  assert.match(consoleSource, /key: "telcoDelinquency" as const/);
  assert.match(consoleSource, /title: "Mora vigente TELCOS"/);
  assert.match(consoleSource, /key: "totalDelinquency" as const/);
  assert.match(consoleSource, /title: "Mora vigente total"/);
  assert.match(consoleSource, /PLATFORMS\.map\(\(platform\)/);
  assert.match(
    consoleSource,
    /platform === "ANDROID" \? "Android" : "iPhone"/
  );
  assert.match(
    consoleSource,
    /\{definition\.title\} \{platformLabel\} superior a \(COP\)/
  );
  assert.match(
    consoleSource,
    /\$\{idPrefix\}-\$\{ruleKey\}-\$\{platformKey\}-threshold/
  );
  assert.match(
    consoleSource,
    /onThresholdChange\([\s\S]*?definition\.key,[\s\S]*?platform,[\s\S]*?event\.target\.value/
  );
  assert.match(consoleSource, /max=\{MAX_PRIORITY_REJECTION_AMOUNT_COP\}/);
  const telcoOrder = consoleSource.indexOf("1 · Mora TELCOS");
  const totalOrder = consoleSource.indexOf("2 · Mora total");
  const scoreOrder = consoleSource.indexOf("3 · Bandas de puntaje");
  assert.ok(telcoOrder >= 0);
  assert.ok(telcoOrder < totalOrder);
  assert.ok(totalOrder < scoreOrder);
  assert.match(consoleSource, /<StatusPill tone="danger">RECHAZADO<\/StatusPill>/);
  assert.match(
    consoleSource,
    /Rechaza únicamente la solicitud de la plataforma cuyo umbral fue[\s\S]*superado/
  );
  assert.match(
    consoleSource,
    /Solo[\s\S]*rechaza cuando la mora es mayor; el valor exacto continúa[\s\S]*a la siguiente regla/
  );
  assert.doesNotMatch(consoleSource, /onEnabledChange|PriorityRuleEnabled/);

  const priorityCard = consoleSource.indexOf("Reglas de evaluación");
  const scoreDisclosure = consoleSource.indexOf(
    '<ParameterDisclosure title="Bandas de puntaje"', priorityCard
  );
  const androidBands = consoleSource.indexOf('platform="ANDROID"', scoreDisclosure);
  const iphoneBands = consoleSource.indexOf('platform="IPHONE"', androidBands);
  const financialCard = consoleSource.indexOf(
    '<ParameterDisclosure title="Parámetros financieros"', priorityCard
  );
  assert.ok(priorityCard >= 0);
  assert.ok(priorityCard < scoreDisclosure);
  assert.ok(scoreDisclosure < androidBands);
  assert.ok(androidBands < iphoneBands);
  assert.ok(iphoneBands < financialCard);
});

test("no activa la mora total en revisiones históricas y la versiona en ambos payloads", () => {
  assert.match(consoleSource, /title="Mora total"[^\n]*Sin reglas publicadas/);
  assert.match(
    consoleSource,
    /No se activarán de forma silenciosa[\s\S]*completa expresamente los dos topes de mora total[\s\S]*publica una nueva revisión/
  );
  assert.match(
    consoleSource,
    /ANDROID: totalDelinquency[\s\S]*\? String\(totalDelinquency\.rejectAboveCopByPlatform\.ANDROID\)[\s\S]*: ""/
  );
  assert.match(
    consoleSource,
    /IPHONE: totalDelinquency[\s\S]*\? String\(totalDelinquency\.rejectAboveCopByPlatform\.IPHONE\)[\s\S]*: ""/
  );
  assert.match(consoleSource, /!priorityRulesValidation\.valid/);
  assert.match(
    consoleSource,
    /priorityRules: priorityRulesValidation\.canonical/
  );
  assert.match(
    consoleSource,
    /priorityRules: newPolicyPriorityRulesValidation\.canonical/
  );
  assert.match(
    consoleSource,
    /selectedProfile\.priorityRules \|\| DEFAULT_PRIORITY_RULES/
  );
  assert.match(
    consoleSource,
    /Completa los umbrales TELCOS y de mora vigente total[\s\S]*Publicar permanecerá deshabilitado mientras falte un tope/
  );
  assert.match(
    consoleSource,
    /Mora TELCOS: Android superior a[\s\S]*Mora vigente total: Android superior a[\s\S]*únicamente en consultas futuras/
  );
});

test("configura y muestra el cupo diario de consultas de cada aliado", () => {
  assert.match(consoleSource, /dailyQueryLimit: number \| null/);
  assert.match(consoleSource, /dailyQueriesUsed: number/);
  assert.match(consoleSource, /dailyQueriesRemaining: number \| null/);
  assert.match(consoleSource, /dailyQuotaResetsAt: string/);
  assert.match(consoleSource, /MAX_ALLY_DAILY_QUERY_LIMIT = 10_000/);
  assert.match(consoleSource, /Cupo diario/);
  assert.match(consoleSource, /Uso hoy/);
  assert.match(consoleSource, /Vacío: sin límite · 0: consultas bloqueadas/);
  assert.match(
    consoleSource,
    /type="number"[\s\S]*min=\{0\}[\s\S]*max=\{MAX_ALLY_DAILY_QUERY_LIMIT\}/
  );
  assert.match(consoleSource, /dailyQueriesRemaining/);
  assert.match(consoleSource, /timeZone: "America\/Bogota"/);
  assert.match(consoleSource, /hora de Bogotá/);
});

test("envía política y cupo en un solo flujo de guardado", () => {
  assert.match(consoleSource, /policyChanged: boolean/);
  assert.match(consoleSource, /dailyQueryLimitChanged: boolean/);
  assert.match(consoleSource, /if \(change\.policyChanged\)/);
  assert.match(consoleSource, /if \(change\.dailyQueryLimitChanged\)/);
  assert.match(consoleSource, /action: "SET_ALLY_DAILY_QUOTA"/);
  assert.match(consoleSource, /dailyQueryLimit: change\.dailyQueryLimit/);
  assert.match(
    consoleSource,
    /expectedDailyQueryLimit: change\.ally\.dailyQueryLimit/
  );
  assert.match(consoleSource, /ALLY_DAILY_QUERY_LIMIT_CONFLICT/);
  assert.match(consoleSource, /confirmLabel="Guardar cambios"/);
  assert.equal(
    (consoleSource.match(/onClick=\{openAssignmentConfirmation\}/g) || [])
      .length,
    1
  );
});

test("presenta el agotamiento en el modal operativo y conserva el formulario", () => {
  assert.match(gateSource, /\| "daily-limit-reached"/);
  assert.match(gateSource, /response\.status === 429/);
  assert.match(gateSource, /ALLY_DAILY_QUERY_LIMIT_REACHED/);
  assert.match(gateSource, /setView\("daily-limit-reached"\)/);
  assert.match(gateSource, /datacredito-daily-quota-modal/);
  assert.match(gateSource, /dailyQuotaModalOpen/);
  assert.match(gateSource, /percentUsed=\{dailyQueryLimitReached\.percentUsed\}/);
  assert.match(gateSource, /resetsAt=\{dailyQueryLimitReached\.resetsAt\}/);
  assert.match(gateSource, /onSubmit=\{submitAssessment\}/);
  assert.match(gateSource, /const submitDisabled = [^;]*dailyQuotaBlocked/);
  assert.match(gateSource, /disabled=\{submitDisabled\}/);
  assert.match(gateSource, /aria-disabled=\{submitDisabled\}/);
  assert.match(gateSource, /\/dashboard\/solicitudes\?estado=PROCESO/);
  assert.match(gateSource, /\/dashboard\/creditos\?mode=simulator/);
  assert.doesNotMatch(gateSource, /if \(view === "daily-limit-reached"\)\s*\{\s*return/);
});
