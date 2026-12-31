import assert from "node:assert/strict";
import test from "node:test";
import { validateSaraRecoveryRelease, validateSaraNaturalConversationRelease, validateSaraBirthyearRelease, validateSaraPayoffContextRelease, validateSaraDaptaContextRelease, validateSaraDaptaDialogueRelease, validateSaraOpaqueBirthyearRelease, validateSaraPaymentProofRelease, validateSaraContextualAbonoRelease, validateSaraResumeContextRelease, validateSaraImageHandoffRelease } from "../scripts/movil-ai-mfin/install-collections-live.mjs";

const exact = "a".repeat(40);
const approved = {
  FINSER_SARA_RECOVERY_RELEASE_COMMIT: exact,
  RAILWAY_GIT_COMMIT_SHA: exact,
  FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: "b".repeat(40),
  FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT: "c".repeat(40),
  FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED: "true",
  FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED: "true",
  FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER: "finser-resident",
  WHATSAPP_AUTOMATIONS_PROVIDER: "meta",
  WHATSAPP_ATTENTION_SEND_ENABLED: "true",
  WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true",
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "1162059967000416",
  WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "2148284059050848",
};

test("Sara recovery predeploy requires an exact live resident release and official line", () => {
  assert.doesNotThrow(() => validateSaraRecoveryRelease(approved));
  assert.doesNotThrow(() => validateSaraRecoveryRelease({ ...approved,
    FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID: "11111111-1111-4111-8111-111111111111" }));
  for (const change of [
    { RAILWAY_GIT_COMMIT_SHA: "d".repeat(40) },
    { FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT: exact },
    { FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT: exact },
    { FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT: exact },
    { FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_COLLECTIONS_LIVE_INSTALL_ENABLED: "true" },
    { FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED: "false" },
    { FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED: "false" },
    { FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER: "external" },
    { WHATSAPP_AUTOMATIONS_PROVIDER: "dapta" },
    { WHATSAPP_ATTENTION_SEND_ENABLED: "false" },
    { WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "false" },
    { WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "other" },
    { WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "other" },
    { FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID: "all" },
  ]) {
    assert.throws(() => validateSaraRecoveryRelease({ ...approved, ...change }), /sara_recovery_release/);
  }
});

test("Natural dialogue release requires its own exact selector and existing commercial authority", () => {
  const { FINSER_SARA_RECOVERY_RELEASE_COMMIT: _recovery, ...base } = approved;
  const natural = { ...base, FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: exact,
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED: "true",
    FINSER_MOVIL_SARA_DAPTA_ENABLED: "true", FINSER_MOVIL_SARA_MODEL_ENABLED: "false" };
  assert.doesNotThrow(() => validateSaraNaturalConversationRelease(natural));
  for (const change of [
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: "b".repeat(40) },
    { FINSER_SARA_RECOVERY_RELEASE_COMMIT: exact },
    { FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID: "11111111-1111-4111-8111-111111111111" },
    { FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED: "false" },
    { FINSER_MOVIL_SARA_DAPTA_ENABLED: "false" },
    { FINSER_MOVIL_SARA_MODEL_ENABLED: "true" },
    { FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT: "d".repeat(40) },
    { FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE: "activate" },
    { FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT: exact },
    { FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED: "false" },
    { WHATSAPP_ATTENTION_SEND_ENABLED: "false" },
  ]) assert.throws(() => validateSaraNaturalConversationRelease({ ...natural, ...change }));
});

test("Birthyear verification requires an exact selector, explicit gate and installed resident context", () => {
  const { FINSER_SARA_RECOVERY_RELEASE_COMMIT: _recovery, ...base } = approved;
  const release = { ...base, FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT: exact,
    FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED: "false", FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY: "false",
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED: "true",
    FINSER_MOVIL_SARA_DAPTA_ENABLED: "true", FINSER_MOVIL_SARA_MODEL_ENABLED: "false" };
  assert.doesNotThrow(() => validateSaraBirthyearRelease(release));
  assert.doesNotThrow(() => validateSaraBirthyearRelease({ ...release, FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED: "true" }));
  for (const change of [
    { FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT: "b".repeat(40) },
    { FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED: undefined },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: exact },
    { FINSER_SARA_RECOVERY_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT: "d".repeat(40) },
    { FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE: "activate" },
    { FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY: "true" },
    { FINSER_MOVIL_SARA_DAPTA_ENABLED: "false" },
    { FINSER_MOVIL_SARA_MODEL_ENABLED: "true" },
    { WHATSAPP_ATTENTION_SEND_ENABLED: "false" },
  ]) assert.throws(() => validateSaraBirthyearRelease({ ...release, ...change }));
});

test("Payoff dialogue update requires its own pin and active identity and Dapta boundaries", () => {
  const { FINSER_SARA_RECOVERY_RELEASE_COMMIT: _recovery, ...base } = approved;
  const release = { ...base, FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT: exact,
    FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED: "true", FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY: "false",
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED: "true",
    FINSER_MOVIL_SARA_DAPTA_ENABLED: "true", FINSER_MOVIL_SARA_MODEL_ENABLED: "false" };
  assert.doesNotThrow(() => validateSaraPayoffContextRelease(release));
  for (const change of [
    { FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT: "b".repeat(40) },
    { FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED: "false" },
    { FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_SARA_DAPTA_ENABLED: "false" },
    { FINSER_MOVIL_SARA_MODEL_ENABLED: "true" },
    { FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT: exact },
    { FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY: "true" },
  ]) assert.throws(() => validateSaraPayoffContextRelease({ ...release, ...change }));
});

test("Contextual Dapta release has an explicit gate, exact pin and active incumbent authority", () => {
  const { FINSER_SARA_RECOVERY_RELEASE_COMMIT: _recovery, ...base } = approved;
  const release={...base,FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:"false",
    FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:"true",FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:"false",
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:"true",FINSER_MOVIL_SARA_DAPTA_ENABLED:"true",FINSER_MOVIL_SARA_MODEL_ENABLED:"false"};
  assert.doesNotThrow(()=>validateSaraDaptaContextRelease(release));
  assert.doesNotThrow(()=>validateSaraDaptaContextRelease({...release,FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:"true"}));
  for(const change of [
    {FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT:"b".repeat(40)},
    {FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:undefined},
    {FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT:exact},
    {FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:"false"},
    {FINSER_MOVIL_SARA_DAPTA_ENABLED:"false"},
    {FINSER_MOVIL_SARA_MODEL_ENABLED:"true"},
    {FINSER_CARTERA_PERFORMANCE_RELEASE_COMMIT:exact},
    {WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"false"},
  ])assert.throws(()=>validateSaraDaptaContextRelease({...release,...change}));
});

test("Dapta dialogue has two phases on the exact revision and preserves active context", () => {
  const { FINSER_SARA_RECOVERY_RELEASE_COMMIT: _recovery, ...base } = approved;
  const config={...base,FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:"false",
    FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:"true",FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:"true",FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:"false",
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:"true",FINSER_MOVIL_SARA_DAPTA_ENABLED:"true",FINSER_MOVIL_SARA_MODEL_ENABLED:"false"};
  assert.doesNotThrow(()=>validateSaraDaptaDialogueRelease(config));
  assert.doesNotThrow(()=>validateSaraDaptaDialogueRelease({...config,FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:"true"}));
  for(const change of [
    {FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:"b".repeat(40)},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:undefined},
    {FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:"false"},
    {FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT:"b".repeat(40)},
    {FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:exact},
    {FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_DAPTA_ENABLED:"false"},
    {FINSER_MOVIL_SARA_MODEL_ENABLED:"true"},
    {WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"false"},
  ])assert.throws(()=>validateSaraDaptaDialogueRelease({...config,...change}));
});

test("opaque Meta contact release requires current active identity and dialogue with no competing pin",()=>{
  const {FINSER_SARA_RECOVERY_RELEASE_COMMIT:_old,...base}=approved;
  const cfg={...base,FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:'false',
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_MODEL_ENABLED:'false'};
  assert.doesNotThrow(()=>validateSaraOpaqueBirthyearRelease(cfg));
  for(const changes of [
    {FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'false'},
    {WHATSAPP_ATTENTION_SEND_ENABLED:'false'}
  ])assert.throws(()=>validateSaraOpaqueBirthyearRelease({...cfg,...changes}));
});

test("payment-proof release requires active Sara identity and dialogue on the exact commit",()=>{
  const {FINSER_SARA_RECOVERY_RELEASE_COMMIT:_old,...base}=approved;
  const cfg={...base,FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:'false',
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_MODEL_ENABLED:'false'};
  assert.doesNotThrow(()=>validateSaraPaymentProofRelease(cfg));
  for(const changes of [
    {FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'false'},
    {WHATSAPP_ATTENTION_SEND_ENABLED:'false'}
  ])assert.throws(()=>validateSaraPaymentProofRelease({...cfg,...changes}));
});

test("contextual payment release preserves active identity and existing providers",()=>{
  const {FINSER_SARA_RECOVERY_RELEASE_COMMIT:_old,...base}=approved;
  const cfg={...base,FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:'false',
    FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_MODEL_ENABLED:'false'};
  assert.doesNotThrow(()=>validateSaraContextualAbonoRelease(cfg));
  for(const changes of [
    {FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'false'},
    {FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'false'},
    {WHATSAPP_ATTENTION_SEND_ENABLED:'false'}
  ])assert.throws(()=>validateSaraContextualAbonoRelease({...cfg,...changes}));
});

test("resume context is pinned to the incumbent live conversation authority",()=>{
  const {FINSER_SARA_RECOVERY_RELEASE_COMMIT:_old,...base}=approved;
  const cfg={...base,FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',
    FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:'false',FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_MODEL_ENABLED:'false'};
  assert.doesNotThrow(()=>validateSaraResumeContextRelease(cfg));
  for(const changes of [
    {FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'false'},
    {FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'false'},
    {WHATSAPP_ATTENTION_SEND_ENABLED:'false'}
  ])assert.throws(()=>validateSaraResumeContextRelease({...cfg,...changes}));
});

test("image handoff is an exact release under the existing conversation authority",()=>{
  const {FINSER_SARA_RECOVERY_RELEASE_COMMIT:_old,...base}=approved;
  const cfg={...base,FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT:exact,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',
    FINSER_MOVIL_COLLECTIONS_LIVE_PUBLIC_ONLY:'false',FINSER_MOVIL_COLLECTIONS_LIVE_SOFIA_COMMERCIAL_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_MODEL_ENABLED:'false'};
  assert.doesNotThrow(()=>validateSaraImageHandoffRelease(cfg));
  for(const changes of [
    {FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT:'b'.repeat(40)},
    {FINSER_DOCUMENT_CREDIT_LIMIT_RELEASE_COMMIT:exact},
    {FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'false'},
    {WHATSAPP_ATTENTION_SEND_ENABLED:'false'}
  ])assert.throws(()=>validateSaraImageHandoffRelease({...cfg,...changes}));
});
