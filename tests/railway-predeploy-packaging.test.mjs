import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import ts from "typescript";
import { runnerBuilderCopies, runnerPackagesFile } from "./helpers/dockerfile-packaging.mjs";

const root = new URL("../", import.meta.url);

function localDependencies(file) {
  const dependencies = new Set();
  const source = ts.createSourceFile(file, readFileSync(new URL(file, root), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const add = value => {
    if (value && ts.isConditionalExpression(value)) {
      add(value.whenTrue);
      add(value.whenFalse);
      return;
    }
    if (value && ts.isStringLiteralLike(value) && value.text.startsWith(".")) {
      dependencies.add(path.posix.normalize(path.posix.join(path.posix.dirname(file), value.text)));
    }
  };
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0]);
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "URL" &&
        node.arguments?.[1]?.getText(source) === "import.meta.url") add(node.arguments[0]);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return dependencies;
}

test("Railway runner packages predeploy and every transitive local import and SQL asset", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  const visited = new Set();
  const pending = ["scripts/railway-predeploy.mjs"];
  while (pending.length) {
    const file = pending.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    if (/\.[cm]?js$/.test(file)) pending.push(...localDependencies(file));
  }
  const missing = [...visited].filter(file => !runnerPackagesFile(dockerfile, file));
  assert.deepEqual(missing, [], "Predeploy dependencies missing from the production Docker image: " + missing.join(", "));
});

test("WhatsApp Flow installer and both conditional schema assets are copied into the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  const installer = "scripts/movil-ai-mfin/install-flow-fixture.mjs";
  const schemas = [
    "sql/finser-flow-fixture.sql",
    "sql/finser-flow-fixture-scoped.sql",
  ];
  assert.equal(runnerPackagesFile(dockerfile, installer), true);
  const dependencies = localDependencies(installer);
  for (const schema of schemas) {
    assert.ok(dependencies.has(schema), schema);
    assert.equal(runnerPackagesFile(dockerfile, schema), true, schema);
  }
});

test("delivery status has an exact release branch before legacy hooks and packages its private read artifacts", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  const predeploy = readFileSync(new URL("scripts/railway-predeploy.mjs", root), "utf8");
  const deliveryBranch = predeploy.indexOf("FINSER_MFIN_DELIVERY_STATUS_RELEASE_COMMIT");
  assert.ok(deliveryBranch >= 0 && deliveryBranch < predeploy.indexOf("FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_RELEASE_COMMIT"));
  assert.ok(dockerfile.includes("RUN node scripts/movil-ai-mfin/build-delivery-status-c02-pin.mjs"));
  for (const file of ["install-delivery-status.mjs", "delivery-status-c02-pin.cjs", "delivery-status-c02-context.sql", "delivery-status-read-boundary.sql"]) {
    assert.equal(runnerPackagesFile(dockerfile, `scripts/movil-ai-mfin/${file}`), true, file);
  }
});

test("Sara's learning migration and the same approved language catalog are included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  for (const file of [
    "scripts/movil-ai-mfin/sara-daily-learning.mjs",
    "lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json",
  ]) {
    assert.equal(runnerPackagesFile(dockerfile, file), true, file);
  }
});

test("Sofía's commercial routing migration and approved copy are included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  for (const file of [
    "scripts/movil-ai-mfin/sara-commercial-routing.mjs",
    "lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json",
  ]) {
    assert.equal(runnerPackagesFile(dockerfile, file), true, file);
  }
});

test("Sara's birthyear verification migration is included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-birthyear-auth.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-menu-principal-memory.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-verification-followup.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-read-logout.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-lookup-indexes.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-identity-lookup.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-payment-link-context.mjs"), true);
});

test("Sara's payoff context release is included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-payoff-context.mjs"), true);
});

test("Sara's Dapta context release and provider verification are included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-dapta-context.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-dapta-context-health.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/dapta-provider-probe.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "lib/integraciones/movil-ai/collections-live/dapta-context-words.json"), true);
});

test("Sara's v2 Dapta dialogue and its public vocabulary are included in the runner", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-dapta-dialogue.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "lib/integraciones/movil-ai/collections-live/dapta-dialogue-words.json"), true);
});

test("Sara's payment proof migration and Spanish local OCR are included in the runtime image", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-payment-proof-context.mjs"), true);
  assert.match(dockerfile, /apt-get install[^\n]+tesseract-ocr tesseract-ocr-spa/);
  for (const file of ["tests/sara-payment-proof-ocr-smoke.mjs", "tests/fixtures/sara-payment-proof-synthetic.png", "tests/fixtures/sara-payment-proof-mobile-synthetic.png", "lib/integraciones/movil-ai/collections-live/payment-proof.ts"]){
    assert.equal(runnerPackagesFile(dockerfile,file),true,file);
  }
  assert.match(dockerfile,/RUN node --experimental-strip-types \.\/tests\/sara-payment-proof-ocr-smoke\.mjs/);
});

test("Sara's verified conversational continuation is packaged for the exact release", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  for(const file of ["sara-hypothetical-payment.mjs","sara-historical-session-extension.mjs"]){
    assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/"+file), true);
  }
  const predeploy = readFileSync(new URL("scripts/railway-predeploy.mjs", root), "utf8");
  assert.ok(predeploy.indexOf("FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT") < predeploy.indexOf("FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT"));
  assert.match(predeploy, /contextualAbonoCommit===process\.env\.RAILWAY_GIT_COMMIT_SHA/);
});

test("Sara's resumed dialogue and shared public copies are packaged", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-resume-context.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json"), true);
  const predeploy = readFileSync(new URL("scripts/railway-predeploy.mjs", root), "utf8");
  assert.ok(predeploy.indexOf("FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT") < predeploy.indexOf("FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT"));
  assert.match(predeploy, /resumeContextCommit===process\.env\.RAILWAY_GIT_COMMIT_SHA/);
});

test("Sara's image handoff and CRM queue are packaged", () => {
  const dockerfile = readFileSync(new URL("Dockerfile", root), "utf8");
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-image-handoff.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-image-handoff-queue.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-credit-read-planner.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-extension-request-language.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-identity-continuity.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-financing-context.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-terminal-credit-denial.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-birthyear-turn-continuity.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-birthyear-same-second.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-extension-conversation-context.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-enrolled-credit-eligibility.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-persisted-credit-recognition.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-pay-installment.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "scripts/movil-ai-mfin/sara-dapta-first-bridge.mjs"), true);
  assert.equal(runnerPackagesFile(dockerfile, "lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json"), true);
  const predeploy = readFileSync(new URL("scripts/railway-predeploy.mjs", root), "utf8");
  assert.ok(predeploy.indexOf("FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT") < predeploy.indexOf("FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT"));
  assert.match(predeploy, /imageHandoffCommit===process\.env\.RAILWAY_GIT_COMMIT_SHA/);
});

test("packaging checks resolve multi-source COPY destinations without accepting the wrong folder", () => {
  const docker = "FROM node AS runner\nCOPY --from=builder \\\n  /app/scripts/first.mjs \\\n  /app/scripts/second.sql \\\n  ./scripts/\n";
  assert.equal(runnerBuilderCopies(docker).length, 2);
  assert.equal(runnerPackagesFile(docker, "scripts/first.mjs"), true);
  assert.equal(runnerPackagesFile(docker, "scripts/second.sql"), true);
  assert.equal(runnerPackagesFile(docker, "scripts/missing.mjs"), false);
  assert.equal(runnerPackagesFile(docker.replace("./scripts/", "./wrong/"), "scripts/first.mjs"), false);
  assert.throws(() => runnerBuilderCopies(docker.replace("./scripts/", "./scripts")), /trailing-slash/);
  assert.equal(runnerPackagesFile("FROM node AS runner\n# COPY --from=builder /app/scripts/first.mjs ./scripts/first.mjs\n", "scripts/first.mjs"), false);
});
