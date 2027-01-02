// This exact release changes the Nequi form only and requires no schema changes.
const nequiPhoneUiCommit = process.env.FINSER_NEQUI_PHONE_UI_RELEASE_COMMIT;
if (nequiPhoneUiCommit && nequiPhoneUiCommit === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const conflictingRelease = Object.entries(process.env).some(([name, value]) =>
    name !== "FINSER_NEQUI_PHONE_UI_RELEASE_COMMIT" && /^FINSER_.*_COMMIT$/.test(name) && value === nequiPhoneUiCommit);
  if (!/^[0-9a-f]{40}$/.test(nequiPhoneUiCommit) || conflictingRelease) throw new Error("Revisión de despliegue inválida o en conflicto.");
  console.log("Formulario Nequi actualizado; no requiere migraciones.");
  process.exit(0);
}

// Only prepare the authorization schema for this exact web release.
const creditLimitCommit = process.env.FINSER_DOCUMENT_CREDIT_LIMIT_RELEASE_COMMIT;
if (creditLimitCommit && creditLimitCommit === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const conflict = Object.entries(process.env).some(([name, value]) =>
    name !== "FINSER_DOCUMENT_CREDIT_LIMIT_RELEASE_COMMIT" && /^FINSER_.*_COMMIT$/.test(name) && value === creditLimitCommit);
  if (!/^[0-9a-f]{40}$/.test(creditLimitCommit) || conflict) throw new Error("Revisión de despliegue inválida o en conflicto.");
  await import("./ensure-second-credit-authorization-schema.mjs");
  process.exit(0);
}

// Resume the existing conversation with bounded public context after human handling.
const resumeContextCommit=process.env.FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT;
if(resumeContextCommit&&resumeContextCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  const {upgradeSaraResumeContextRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraResumeContextRelease(process.env);
  process.exit(0);
}

// Hand over incoming WhatsApp images through the existing human review queue.
const imageHandoffCommit=process.env.FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT;
if(imageHandoffCommit&&imageHandoffCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  const {upgradeSaraImageHandoffRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraImageHandoffRelease(process.env);
  process.exit(0);
}

// Release the consolidated verified Sara conversation and collection changes.
const contextualAbonoCommit=process.env.FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT;
if(contextualAbonoCommit&&contextualAbonoCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  const {upgradeSaraContextualAbonoRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraContextualAbonoRelease(process.env);
  process.exit(0);
}

// Runtime-only supervision: check the live worker's existing TLS, ACL and
// redacted ownership using precisely its current read-only credential.
const residentSupervisionCommit=process.env.FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT;
if(residentSupervisionCommit&&residentSupervisionCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  const {verifyResidentSupervisionRelease}=await import('./movil-ai-mfin/collections-resident-boundary.mjs');
  console.log(JSON.stringify(await verifyResidentSupervisionRelease(process.env)));
  process.exit(0);
}

// Payment-proof and corrected-document handling is an exact live Sara release.
const paymentProofCommit=process.env.FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT;
if(paymentProofCommit&&paymentProofCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  if(!/^[a-f0-9]{40}$/.test(paymentProofCommit)||Object.entries(process.env).some(([name,value])=>
    name!=='FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT'&&name.startsWith('FINSER_')&&name.endsWith('_COMMIT')&&value===paymentProofCommit))
    throw Error('FINSER_SARA_PAYMENT_PROOF_COMPETING_RELEASE');
  const {upgradeSaraPaymentProofRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraPaymentProofRelease(process.env);
  process.exit(0);
}

// Update only the existing identity boundary for a verified opaque Meta contact.
const opaqueBirthyearCommit=process.env.FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT;
if(opaqueBirthyearCommit&&opaqueBirthyearCommit===process.env.RAILWAY_GIT_COMMIT_SHA){
  if(!/^[a-f0-9]{40}$/.test(opaqueBirthyearCommit)||Object.entries(process.env).some(([name,value])=>
    name!=='FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT'&&name.startsWith('FINSER_')&&name.endsWith('_COMMIT')&&value===opaqueBirthyearCommit))
    throw Error('FINSER_SARA_BIRTHYEAR_OPAQUE_COMPETING_RELEASE');
  const {upgradeSaraOpaqueBirthyearRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraOpaqueBirthyearRelease(process.env);
  process.exit(0);
}

// Dialogue adds restricted runtime functions in two phases of one exact release.
const dialogueCommit = process.env.FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT;
if (dialogueCommit && dialogueCommit === process.env.RAILWAY_GIT_COMMIT_SHA) {
  if (!/^[a-f0-9]{40}$/.test(dialogueCommit)) throw new Error('FINSER_SARA_DAPTA_DIALOGUE_RELEASE_MISMATCH');
  if (Object.entries(process.env).some(([name, value]) => name !== 'FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT' &&
      name.startsWith('FINSER_') && name.endsWith('_COMMIT') && value === dialogueCommit)) {
    throw new Error('FINSER_SARA_DAPTA_DIALOGUE_COMPETING_RELEASE');
  }
  const { upgradeSaraDaptaDialogue } = await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraDaptaDialogue(process.env);
  process.exit(0);
}

// A previously deployed score or seller pin may still be present. Only an
// exact, exclusive welcome release can precede those historical selectors.
const welcomeCommit = process.env.FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT;
if (welcomeCommit && welcomeCommit === process.env.RAILWAY_GIT_COMMIT_SHA) {
  if (!/^[a-f0-9]{40}$/.test(welcomeCommit)) throw new Error("FINSER_WELCOME_PLAN_V3_RELEASE_MISMATCH");
  if (Object.entries(process.env).some(([name, value]) => name !== "FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT" &&
      name.startsWith("FINSER_") && name.endsWith("_COMMIT") && value === welcomeCommit)) {
    throw new Error("FINSER_WELCOME_PLAN_V3_COMPETING_RELEASE");
  }
  const { upgradeWelcomePlanV3Templates } = await import("./movil-ai-mfin/install-collections-live.mjs");
  await upgradeWelcomePlanV3Templates(process.env);
  process.exit(0);
}

// Install only the seller chat migration on its exact authorized release.
if (process.env.FINSER_VENDEDOR_CHAT_RELEASE_COMMIT) {
  const { installSellerRelease } = await import("./install-vendedor-chat.mjs");
  await installSellerRelease(process.env);
  console.log("Seller chat ready: TLS, journal, withdrawal guards and step tracking verified.");
  process.exit(0);
}

// Reject a simultaneous score-range and Sara rollout before either installer
// is imported. A previous score-range pin must not shadow today's Sara release.
const scoreRangeCommit = process.env.FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT;
if (scoreRangeCommit && scoreRangeCommit === process.env.RAILWAY_GIT_COMMIT_SHA &&
    Object.keys(process.env).some(key => /^FINSER_(?:MOVIL_)?SARA_.+_RELEASE_COMMIT$/.test(key) &&
      process.env[key] === scoreRangeCommit)) {
  throw new Error("La publicación del rango DataCredito no corresponde al commit autorizado.");
}

// Only the exact code-only pin selects the read-only checks below. They
// reject competing pins and never replay previous Dapta or voice installers.
const performanceCommit = process.env.FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT;
const exactPerformanceRelease = performanceCommit && performanceCommit === process.env.RAILWAY_GIT_COMMIT_SHA;

if (process.env.FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT &&
    process.env.FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const {upgradeSaraDaptaContext}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraDaptaContext(process.env);
  process.exit(0);
}

if (process.env.FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT &&
    process.env.FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const {upgradeSaraPayoffContext}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraPayoffContext(process.env);
  process.exit(0);
}

// A separately pinned verification rollout cannot run a historical installer.
if (process.env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT &&
    process.env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const {upgradeSaraBirthyearAuth}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraBirthyearAuth(process.env);
  process.exit(0);
}

// This exact conversational copy release preserves the installed Dapta and
// voice boundaries, and must not replay a historical financial installer.
if (process.env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT &&
    process.env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT === process.env.RAILWAY_GIT_COMMIT_SHA) {
  const {upgradeSaraNaturalConversation} = await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraNaturalConversation(process.env);
  process.exit(0);
}

// Exact Dapta release: dormant installation and same-code activation are
// independent of historical voice retries and financial installations.
if (!exactPerformanceRelease &&
    (process.env.FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT || process.env.FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE)) {
  const {installSaraDaptaRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await installSaraDaptaRelease(process.env);
  process.exit(0);
}

// Owner-only exact second-note release. Installation keeps the prospective
// authority empty. After the private engine is upgraded, a separately signed
// short Spanish fixture must prove the stronger engine before activation.
if (process.env.FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT && !exactPerformanceRelease) {
  const {normalizeVoiceRetryRelease,verifyVoiceOwnerRetryRelease,applyVoiceOwnerRetryRelease}=await import('./movil-ai-mfin/install-collections-live.mjs');
  const {verifyAudioTranscriber,verifyAudioTranscriberQuality}=await import('./movil-ai-mfin/verify-audio-transcriber.mjs');
  const env=process.env,phase=env.FINSER_MOVIL_AUDIO_RETRY_PHASE;
  const normalized=normalizeVoiceRetryRelease(env);
  await verifyVoiceOwnerRetryRelease(env);
  const proof=phase==='install'?await verifyAudioTranscriber(normalized):await verifyAudioTranscriberQuality(env);
  if(proof?.verified!==true||proof.mode!==(phase==='install'?'activation':'retry'))throw Error('FINSER_AUDIO_RETRY_PROOF');
  await applyVoiceOwnerRetryRelease(env);
  console.log('MOVIL audio owner retry private synthetic proof verified',JSON.stringify(proof));
  process.exit(0);
}

// Exact code-only release: validate the installed controls without running
// historical financial or voice installers.
if (process.env.FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT) {
  const { selectsCarteraPerformanceRelease, verifyCarteraPerformanceRelease } = await import("./verify-cartera-performance-release.mjs");
  if (selectsCarteraPerformanceRelease(process.env)) {
    const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
    await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
    const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
    await verifyAucoAdminReviewRelease();
    await verifyCarteraPerformanceRelease();
    console.log("Optimización de Cartera y controles financieros verificados en modo lectura.");
    process.exit(0);
  }
}

// Independently pinned audio release. Installation verifies private audio before
// dormant schema changes without new worker grants. Once the new application is
// live, same-commit activation verifies installed state and its distinct synthetic
// proof before granting only the narrow audio role access.
if (process.env.FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT) {
  const {runVoiceReleasePredeploy} = await import('./movil-ai-mfin/verify-audio-transcriber.mjs');
  const {upgradeVoiceCollections, verifyVoiceCollectionsActivation, activateVoiceCollectionsPermissions} = await import('./movil-ai-mfin/install-collections-live.mjs');
  const proof = await runVoiceReleasePredeploy(process.env, {
    install: async env => {
      const {installSaraEconomicModel} = await import('./movil-ai-mfin/sara-economic-model.mjs');
      await upgradeVoiceCollections(env, {installModel: installSaraEconomicModel});
    },
    verifyActivation: verifyVoiceCollectionsActivation,
    activatePermissions: activateVoiceCollectionsPermissions
  });
  console.log('MOVIL audio private synthetic probe verified', JSON.stringify(proof));
  process.exit(0);
}

// Score coverage is an independent release; installing this protection does not
// publish credit policy revisions or run the previous Sara/financial installers.
if (scoreRangeCommit !== undefined) {
  const currentCommit = process.env.RAILWAY_GIT_COMMIT_SHA;
  const validCommit = value => /^[a-f0-9]{40}$/.test(value ?? "");
  const priorCommits = [process.env.FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT,
    process.env.FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT,
    process.env.FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT,
    process.env.FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT,
    process.env.FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT];
  // Sara is an independent optional release. An unset or empty pin is inactive.
  const saraCommit = process.env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT;
  if (!validCommit(scoreRangeCommit) || scoreRangeCommit !== currentCommit ||
      !priorCommits.every(commit => validCommit(commit) && commit !== currentCommit) ||
      (saraCommit && (!validCommit(saraCommit) || saraCommit === currentCommit))) {
    throw new Error("La publicación del rango DataCredito no corresponde al commit autorizado.");
  }
  const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
  await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
  const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
  await verifyAucoAdminReviewRelease();
  const { upgradeDataCreditoEarlyRequeryProtection } = await import("./ensure-datacredito-early-requery-schema.mjs");
  await upgradeDataCreditoEarlyRequeryProtection();
  console.log("Protección de reconsulta DataCredito actualizada. Esquemas anteriores verificados. Políticas y ejecuciones financieras bloqueadas.");
  process.exit(0);
}

// Natural-language and commercial handoff are a separate exact release.
if(paymentProofCommit)throw Error('FINSER_SARA_PAYMENT_PROOF_RELEASE_MISMATCH');
if(opaqueBirthyearCommit)throw Error('FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_MISMATCH');
if (dialogueCommit) {
  throw new Error('FINSER_SARA_DAPTA_DIALOGUE_RELEASE_MISMATCH');
}
if (process.env.FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT) {
  throw new Error('FINSER_SARA_DAPTA_CONTEXT_RELEASE_MISMATCH');
}
if (process.env.FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT) {
  throw new Error('FINSER_SARA_PAYOFF_CONTEXT_RELEASE_MISMATCH');
}
if (process.env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT) {
  throw new Error('FINSER_SARA_BIRTHYEAR_RELEASE_MISMATCH');
}
if (process.env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT) {
  const { upgradeSaraNaturalConversation } = await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraNaturalConversation(process.env);
  process.exit(0);
}

// Install only the explicitly approved resident recovery changes.
if (process.env.FINSER_SARA_RECOVERY_RELEASE_COMMIT) {
  const { upgradeSaraRecovery } = await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeSaraRecovery(process.env);
  process.exit(0);
}

// The exact welcome release ran above. A stale pin must not fall through
// to a financial installer.
if (welcomeCommit) {
  if (process.env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT &&
      process.env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT === process.env.RAILWAY_GIT_COMMIT_SHA) {
    throw new Error("AUCO_CAPTURE_RECOVERY_COMPETING_RELEASE");
  }
  throw new Error("FINSER_WELCOME_PLAN_V3_RELEASE_MISMATCH");
}

// An independent, exact-commit installation of the immutable holder checklist.
// Historical release pins and the resident native welcome schema remain untouched.
const holderAuthorizationReleaseCommit = process.env.FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT;
if (process.env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT) {
  const { selectsAucoCaptureRecoveryRelease, verifyAucoAdminReviewRelease, verifyAucoCaptureRecoveryPrerequisites } =
    await import("./verify-auco-admin-review-release.mjs");
  if (selectsAucoCaptureRecoveryRelease(process.env)) {
    const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
    await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
    await verifyAucoAdminReviewRelease();
    const { verifyDataCreditoPercentageAuthorizationRelease } = await import("./ensure-datacredito-percentage-authorization-schema.mjs");
    await verifyDataCreditoPercentageAuthorizationRelease();
    await verifyAucoCaptureRecoveryPrerequisites();
    console.log("Esquemas de AUCO, titular, bienvenida y controles anteriores verificados en modo lectura.");
    process.exit(0);
  }
}
if (holderAuthorizationReleaseCommit !== undefined) {
  if (!/^[a-f0-9]{40}$/.test(holderAuthorizationReleaseCommit) ||
      holderAuthorizationReleaseCommit !== process.env.RAILWAY_GIT_COMMIT_SHA) {
    throw new Error("La publicación de autorizaciones del titular no corresponde al commit autorizado.");
  }
  await import("./ensure-credit-holder-authorization-schema.mjs");
  console.log("Esquema de autorizaciones del titular preparado. Ejecuciones financieras bloqueadas.");
  process.exit(0);
}

// Load each independent selector only when its configuration is present.
// This also keeps old pinned releases independent of unrelated installers.
const hasReleaseConfiguration = prefix => Object.keys(process.env).some(key => key.startsWith(prefix));

if (process.env.FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT) {
  const {upgradeRouting}=await import('./movil-ai-mfin/install-collections-live.mjs');
  await upgradeRouting(process.env);
  process.exit(0);
}

// Exact resident cartera release, with all production owners initially shadow.
if (hasReleaseConfiguration('FINSER_MOVIL_COLLECTIONS_LIVE_')) {
  const {selectsCollectionsLiveRelease,prepareCollectionsLiveFromRailway}=await import('./movil-ai-mfin/install-collections-live.mjs');
  if (selectsCollectionsLiveRelease(process.env)) {
    await prepareCollectionsLiveFromRailway();
    process.exit(0);
  }
}

// Dedicated observational cartera release. Installation and activation proof
// are exact-commit scoped and never call any financial or WhatsApp send hook.
if (hasReleaseConfiguration('FINSER_MOVIL_COLLECTIONS_SHADOW_')) {
  const { selectsCollectionsShadowRelease, prepareCollectionsShadowFromRailway } = await import('./movil-ai-mfin/install-collections-shadow.mjs');
  if (selectsCollectionsShadowRelease(process.env)) {
    await prepareCollectionsShadowFromRailway();
    process.exit(0);
  }
}

// Independently pinned installation or read-only activation verification of
// the new-customer originator. Its selector precedes the delivery release.
if (hasReleaseConfiguration('FINSER_MFIN_ORIGINATION_')) {
  const { selectsMultiFinanceOriginationRelease, prepareMultiFinanceOriginationFromRailway } = await import('./movil-ai-mfin/install-multi-finance-origination.mjs');
  if (selectsMultiFinanceOriginationRelease(process.env)) {
    await prepareMultiFinanceOriginationFromRailway();
    process.exit(0);
  }
}
// The delivery observer is an independent read-only release. Its exact
// predeploy verifies the bounded case, CA and dedicated reader before startup.
if (process.env.FINSER_MFIN_DELIVERY_STATUS_RELEASE_COMMIT || process.env.FINSER_MFIN_DELIVERY_STATUS_INSTALL_ENABLED === 'true' || process.env.FINSER_MFIN_DELIVERY_STATUS_STEP5_UPGRADE_ENABLED === 'true' || process.env.FINSER_MFIN_DELIVERY_STATUS_ENABLED === 'true') {
  const { prepareDeliveryStatusFromRailway } = await import('./movil-ai-mfin/install-delivery-status.mjs');
  await prepareDeliveryStatusFromRailway();
  process.exit(0);
}
// Independent synthetic WhatsApp Flow release; never evaluate existing credit
// or C02 branches when this explicitly pinned release is selected.
if (process.env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_RELEASE_COMMIT || process.env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_INSTALL_ENABLED === 'true' || process.env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED === 'true') {
  const { prepareFlowFixtureFromRailway } = await import('./movil-ai-mfin/install-flow-fixture.mjs');
  await prepareFlowFixtureFromRailway();
  process.exit(0);
}
// Dedicated, status-only C02 release. Never fall through to any credit hook.
if (process.env.FINSER_MFIN_HOLDER_IMEI_STATUS_RELEASE_COMMIT || process.env.FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED === 'true' || process.env.FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED === 'true') {
  const { prepareHolderImeiStatusFromRailway } = await import('./movil-ai-mfin/install-holder-imei-status.mjs');
  await prepareHolderImeiStatusFromRailway();
  process.exit(0);
}
// A separate one-case record-only import never reruns the empty-table installer.
if (process.env.FINSER_MFIN_HOLDER_DATA_REVIEW_COMMIT || process.env.FINSER_MFIN_HOLDER_DATA_REVIEW_DIAGNOSTIC_COMMIT || process.env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_COMMIT || process.env.FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED === 'true' || process.env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED === 'true') {
  const { reviewHolderRecordFromRailway } = await import('./movil-ai-mfin/review-holder-record.mjs');
  await reviewHolderRecordFromRailway();
  process.exit(0);
}
// This override is scoped to one explicitly selected release commit. A typo or
// stale flag must stop the deployment before the general financial hooks run.
if (process.env.FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT || process.env.FINSER_MFIN_HOLDER_DATA_ACTIVATE_COMMIT || process.env.FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED === 'true') {
  const { prepareHolderIntakeFromRailway } = await import('./movil-ai-mfin/install-holder-data-intake.mjs');
  await prepareHolderIntakeFromRailway();
  process.exit(0);
}
const archiveActivationCommit = process.env.FINSER_MFIN_CONSENT_ARCHIVE_ACTIVATE_COMMIT;
if (archiveActivationCommit || process.env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED === 'true') {
  const { activateConsentArchiveFromRailway } = await import('./movil-ai-mfin/activate-consent-archive.mjs');
  await activateConsentArchiveFromRailway();
  process.exit(0);
}
const mfinSchemaCommit = process.env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT;
if (mfinSchemaCommit) {
  const { verifySchemaInstallEnvironment, installSchemaFromRailway } = await import("./movil-ai-mfin/install-schema.mjs");
  verifySchemaInstallEnvironment(process.env);
  const previous = [
    process.env.FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT,
    process.env.FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT,
    process.env.FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT,
    process.env.FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT,
    process.env.FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT,
  ];
  if (!previous.includes("e2367aa4a73669339538b9bff38c9115738452f5") ||
      previous.some(commit => !/^[a-f0-9]{40}$/.test(commit ?? ""))) {
    throw new Error("La instalación MFIN no corresponde a la base FINSER acreditada.");
  }
  const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
  await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
  const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
  await verifyAucoAdminReviewRelease();
  const { verifyDataCreditoPercentageAuthorizationRelease } = await import("./ensure-datacredito-percentage-authorization-schema.mjs");
  await verifyDataCreditoPercentageAuthorizationRelease();
  await installSchemaFromRailway();
  process.exit(0);
}
const claimsOnlyCommit = process.env.FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT;
const aucoAdminReviewCommit = process.env.FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT;
const percentageAuthorizationCommit = process.env.FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT;
const aucoContactCommit = process.env.FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT;
const earlyRequeryCommit = process.env.FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT;
if (earlyRequeryCommit !== undefined) {
  const currentCommit = process.env.RAILWAY_GIT_COMMIT_SHA;
  const validCommit = value => /^[a-f0-9]{40}$/.test(value ?? "");
  const priorCommits = [aucoContactCommit, percentageAuthorizationCommit, aucoAdminReviewCommit, claimsOnlyCommit];
  if (!validCommit(earlyRequeryCommit) || (earlyRequeryCommit !== currentCommit &&
      !priorCommits.some(commit => validCommit(commit) && commit === currentCommit))) {
    throw new Error("La publicación de reconsulta individual no corresponde al commit autorizado.");
  }
  if (earlyRequeryCommit === currentCommit) {
    if (!priorCommits.every(commit => validCommit(commit) && commit !== currentCommit)) {
      throw new Error("La publicación de reconsulta individual requiere los commits autorizados anteriores.");
    }
    const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
    await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
    const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
    await verifyAucoAdminReviewRelease();
    const { verifyDataCreditoPercentageAuthorizationRelease } = await import("./ensure-datacredito-percentage-authorization-schema.mjs");
    await verifyDataCreditoPercentageAuthorizationRelease();
    const { ensureDataCreditoEarlyRequerySchema } = await import("./ensure-datacredito-early-requery-schema.mjs");
    await ensureDataCreditoEarlyRequerySchema();
    console.log("Esquema de reconsulta individual DataCredito preparado. Esquemas anteriores verificados. Ejecuciones financieras bloqueadas.");
    process.exit(0);
  }
}
if (aucoContactCommit !== undefined) {
  const currentCommit = process.env.RAILWAY_GIT_COMMIT_SHA;
  const validCommit = value => /^[a-f0-9]{40}$/.test(value ?? "");
  // Preserve the priority and checks of the existing release gates. A later
  // explicitly authorized release can proceed even if this pin is now stale.
  const priorCommit = percentageAuthorizationCommit !== undefined ? percentageAuthorizationCommit :
    aucoAdminReviewCommit || claimsOnlyCommit;
  if (!validCommit(aucoContactCommit) ||
      (aucoContactCommit !== currentCommit && (!validCommit(priorCommit) || priorCommit !== currentCommit))) {
    throw new Error("La publicación de contacto AUCO no corresponde al commit autorizado.");
  }
  if (aucoContactCommit === currentCommit) {
    if (!validCommit(claimsOnlyCommit) || !validCommit(aucoAdminReviewCommit) ||
        !validCommit(percentageAuthorizationCommit) || percentageAuthorizationCommit === currentCommit) {
      throw new Error("La publicación de contacto AUCO requiere las autorizaciones anteriores.");
    }
    const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
    await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
    const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
    await verifyAucoAdminReviewRelease();
    const { verifyDataCreditoPercentageAuthorizationRelease } = await import("./ensure-datacredito-percentage-authorization-schema.mjs");
    await verifyDataCreditoPercentageAuthorizationRelease();
    console.log("Esquemas de reclamaciones, AUCO y DataCredito verificados en modo lectura. Ejecuciones financieras bloqueadas.");
    process.exit(0);
  }
}
if (percentageAuthorizationCommit !== undefined) {
  if (!/^[a-f0-9]{40}$/.test(percentageAuthorizationCommit) || percentageAuthorizationCommit !== process.env.RAILWAY_GIT_COMMIT_SHA ||
      !/^[a-f0-9]{40}$/.test(claimsOnlyCommit ?? "") || !/^[a-f0-9]{40}$/.test(aucoAdminReviewCommit ?? "")) {
    throw new Error("La publicación de autorización porcentual no corresponde al commit autorizado.");
  }
  const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
  await verifyClaimsRelease(process.env, undefined, { verifyInitialBatch: false });
  const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
  await verifyAucoAdminReviewRelease();
  const { ensureDataCreditoPercentageAuthorizationSchema } = await import("./ensure-datacredito-percentage-authorization-schema.mjs");
  await ensureDataCreditoPercentageAuthorizationSchema();
  console.log("Esquema porcentual DataCredito preparado. Esquemas administrativos verificados. Ejecuciones financieras bloqueadas.");
  process.exit(0);
}
if (aucoAdminReviewCommit) {
  if (!/^[a-f0-9]{40}$/.test(aucoAdminReviewCommit) || aucoAdminReviewCommit !== process.env.RAILWAY_GIT_COMMIT_SHA ||
      !/^[a-f0-9]{40}$/.test(claimsOnlyCommit ?? "")) {
    throw new Error("La publicación de revisión AUCO no corresponde al commit autorizado.");
  }
  const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
  await verifyClaimsRelease();
  const { verifyAucoAdminReviewRelease } = await import("./verify-auco-admin-review-release.mjs");
  await verifyAucoAdminReviewRelease();
  console.log("Esquemas administrativos verificados en modo lectura. Ejecuciones financieras bloqueadas.");
  process.exit(0);
}
if (claimsOnlyCommit) {
  if (!/^[a-f0-9]{40}$/.test(claimsOnlyCommit) || claimsOnlyCommit !== process.env.RAILWAY_GIT_COMMIT_SHA) {
    throw new Error("La publicación administrativa no corresponde al commit autorizado.");
  }
  const { verifyClaimsRelease } = await import("./verify-fianza-registry-release.mjs");
  await verifyClaimsRelease();
  console.log("Registro administrativo de reclamaciones verificado. Ejecuciones financieras bloqueadas.");
  process.exit(0);
}

await import("./ensure-aliado-redescuento-schema.mjs");
await import("./ensure-admin-session-schema.mjs");
await import("./ensure-document-blacklist-schema.mjs");
await import("./ensure-collection-message-pause-schema.mjs");
await import("./ensure-ally-payments-schema.mjs");
await import("./ensure-ally-contact-schema.mjs");
await import("./ensure-ally-settlement-delivery-schema.mjs");
await import("./ensure-iphone-identity-evidence-column.mjs");
await import("./ensure-datacredito-schema.mjs");
await import("./ensure-credit-amortization-schema.mjs");
await import("./ensure-credit-principal-payment-schema.mjs");
await import("./ensure-solicitudes-schema.mjs");
// Prepare the separately scoped, single-use authorization; this grants no sale.
await import("./ensure-paid-credit-case-authorization-schema.mjs");
// Only prepares the ledger; manual authorizations require an administrator's confirmation.
await import("./ensure-manual-sale-authorization-schema.mjs");
await import("./ensure-solicitudes-export-schema.mjs");
await import("./ensure-iphone-enrollment-schema.mjs");
await import("./ensure-credit-device-replacement-schema.mjs");
await import("./ensure-credit-device-replacement-remission-schema.mjs");
await import("./ensure-credit-warranty-schema.mjs");
await import("./ensure-credit-approval-schema.mjs");
await import("./ensure-approval-access-schema.mjs");
await import("./ensure-approval-analyst-account-audit-schema.mjs");
await import("./ensure-approval-evidence-schema.mjs");
await import("./ensure-credit-approval-reissue-schema.mjs");

await import("./ensure-credit-approval-actor-schema.mjs");
await import("./ensure-credit-approval-novelties-schema.mjs");
await import("./ensure-approval-shared-schema.mjs");
await import("./ensure-credit-approval-document-refresh-schema.mjs");
await import("./ensure-credit-approval-data-schema.mjs");
await import("./ensure-credit-approval-call-schema.mjs");
await import("./ensure-credit-sadmin-schema.mjs");
if (process.env.FINSERPAY_APPLY_HISTORICAL_ANNULMENT_20261211 === "1") {
  const { registerAuthorizedHistoricalAnnulment } = await import("./register-authorized-historical-annulment.mjs");
  await registerAuthorizedHistoricalAnnulment();
}
await import("./ensure-credit-mass-imei-correction-schema.mjs");
await import("./repair-credit-device-replacement-20260918.mjs");
await import("./correct-historic-mass-credit-first-payments-20260925.mjs");
await import("./ensure-second-credit-authorization-schema.mjs");
await import("./ensure-merchant-applications-schema.mjs");
await import("./ensure-commissions-schema.mjs");
await import("./ensure-approval-operations-schema.mjs");
await import("./ensure-firmaseguro-draft-dispatch-schema.mjs");
await import("./ensure-auco-factory.mjs");
await import("./ensure-analyst-mora-schema.mjs");
await import("./ensure-mora-exception-requests-schema.mjs");
await import("./ensure-credit-due-reminders-schema.mjs");
await import("./ensure-credit-overdue-data-schema.mjs");
await import("./ensure-cuotavencida-whatsapp-schema.mjs");
await import("./ensure-credit-welcome-voice-schema.mjs");
await import("./ensure-credit-welcome-recording-archive-schema.mjs");
await import("./ensure-cut-collection-schema.mjs");

await import("./ensure-atencion-schema.mjs");
await import("./ensure-credit-reminder-opt-out-schema.mjs");
await import("./ensure-atencion-payment-receipt-schema.mjs");
await import("./ensure-payment-applied-receipt-schema.mjs");
await import("./ensure-whatsapp-meta-rate-limit-schema.mjs");
// Preparing the native-request ledger does not activate automatic concessions.
// The independent feature flag and activation floor are checked at runtime.
const { ensureDianaExtensionRequestSchema } = await import("./ensure-diana-extension-request-schema.mjs");
const dianaRequestSchema = await ensureDianaExtensionRequestSchema({ apply: true });
if (!dianaRequestSchema.ready) throw new Error("El esquema de solicitudes directas de Diana no está listo.");
console.log("Esquema de solicitudes directas de Diana verificado; activación controlada por configuración.");
await import("./ensure-whatsapp-automation-meta-schema.mjs");
await import("./ensure-credit-holder-authorization-schema.mjs");
