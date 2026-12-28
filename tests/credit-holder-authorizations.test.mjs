import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { createCreditAuthorizationChecklist, hasRequiredCreditAuthorizations, readSignedCreditAuthorizationChecklist } =
  await jiti.import("../lib/credit-authorizations.ts");
const { buildAucoFolio } = await jiti.import("../lib/auco/folio.ts");
const { buildFirmaSeguroCreditPdf } = await jiti.import("../lib/firmaseguro-folio-pdf.ts");
const storage = loadReissueModule("lib/credit-authorizations-storage.ts", {
  "@/lib/prisma": { default: {} },
  "@/lib/credit-contact-phones": await jiti.import("../lib/credit-contact-phones.ts"),
});
const requiredChoices = { tratamientoDatos: true, centralesRiesgo: true, gestionCartera: true,
  whatsappCredito: false, comunicacionesComerciales: false };

test("requires five explicit booleans and keeps both WhatsApp permissions independent", () => {
  assert.equal(hasRequiredCreditAuthorizations(requiredChoices), true);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, whatsappCredito: true }).choices.comunicacionesComerciales, false);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, comunicacionesComerciales: true }).choices.whatsappCredito, false);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, tratamientoDatos: false }), null);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, whatsappCredito: "false" }), null);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, comunicacionesComerciales: undefined }), null);
  assert.equal(createCreditAuthorizationChecklist({ ...requiredChoices, version: "old" }), null);
  const changed = structuredClone(createCreditAuthorizationChecklist(requiredChoices));
  changed.statements[3].text = "Texto modificado";
  assert.equal(readSignedCreditAuthorizationChecklist(changed), null);
});

test("both provider folios render the exact accepted and declined choices in six signature pages", async () => {
  const { row, credit } = aucoFolioFixture();
  const checklist = createCreditAuthorizationChecklist({ ...requiredChoices, whatsappCredito: true });
  credit.contratoSnapshot.autorizacionesTitular = checklist;
  row.payload.autorizacionesTitular = checklist.choices;
  const auco = await buildAucoFolio(row, credit);
  assert.equal(auco.position.length, 6);
  for (const bytes of [auco.bytes, await buildFirmaSeguroCreditPdf(credit)]) {
    const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true });
    try {
      const pdf = await task.promise;
      assert.equal(pdf.numPages, 6);
      const page = await pdf.getPage(1);
      const text = (await page.getTextContent()).items.map(item => item.str).join(" ").replace(/\s+/g, " ");
      assert.match(text, /Checklist de autorizaciones del titular - version 1/i);
      assert.ok(text.includes(credit.clienteTelefono));
      for (const statement of checklist.statements) {
        assert.ok(text.includes(`${checklist.choices[statement.key] ? "ACEPTADA" : "NO AUTORIZADA"}. ${statement.text}`), statement.key);
      }
      assert.doesNotMatch(text, /gestiones comerciales o de cobranza|autorizo recibir informacion comercial/i);
    } finally {
      await task.destroy();
    }
  }
});

test("permanent ledger stores signed decisions and fails closed for declined or missing WhatsApp", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE TABLE "Credito" (id INTEGER PRIMARY KEY); INSERT INTO "Credito" VALUES (1),(2),(3);');
  await db.exec(readFileSync(new URL("../scripts/setup-credit-holder-authorization.sql", import.meta.url), "utf8"));
  const adapter = {
    $queryRawUnsafe: async (sql, ...values) => (await db.query(sql, values)).rows,
    $executeRaw: async (parts, ...values) => db.query(parts.map((part, i) => i ? `$${i}${part}` : part).join(""), values),
  };
  const base = { checklist: createCreditAuthorizationChecklist(requiredChoices), documentType: "CC", documentNumber: "1000000000",
    phone: "3000000000", acceptedAt: new Date("2026-12-26T03:30:00Z"), provider: "AUCO", processUuid: "verified-test-1",
    signedDocumentSha256: "a".repeat(64), signedDocumentFileName: "test.pdf", financingTermsChecksum: "b".repeat(64) };
  const declined = storage.buildCreditAuthorizationEvidence(base);
  const accepted = storage.buildCreditAuthorizationEvidence({ ...base, processUuid: "verified-test-2",
    checklist: createCreditAuthorizationChecklist({ ...requiredChoices, whatsappCredito: true }) });
  await storage.persistCreditHolderAuthorization(adapter, 1, declined);
  await storage.persistCreditHolderAuthorization(adapter, 2, accepted);
  assert.deepEqual(JSON.parse(JSON.stringify(await storage.readVerifiedCreditHolderAuthorization(1, adapter))), JSON.parse(JSON.stringify(declined)));
  assert.equal(await storage.readVerifiedCreditWhatsAppAuthorization(1, adapter), null);
  assert.equal(await storage.readVerifiedCreditWhatsAppAuthorization(3, adapter), null);
  assert.deepEqual(JSON.parse(JSON.stringify(await storage.readVerifiedCreditWhatsAppAuthorization(2, adapter))), { authorized: true, phone: "+573000000000",
    acceptedAt: "2026-12-26T03:30:00.000Z", version: "1", documentType: "CC", documentNumber: "1000000000" });
  await assert.rejects(storage.persistCreditHolderAuthorization(adapter, 3, accepted), /duplicate key/);
  await assert.rejects(db.query('UPDATE "CreditHolderAuthorization" SET "version"=\'2\' WHERE "creditId"=1'), /inmutable/);
  await assert.rejects(db.query('DELETE FROM "CreditHolderAuthorization" WHERE "creditId"=2'), /inmutable/);
  await assert.rejects(db.query('TRUNCATE "CreditHolderAuthorization"'), /inmutable/);
  await assert.rejects(db.query('DELETE FROM "Credito" WHERE id=2'), /foreign key/);
  assert.equal(storage.buildCreditAuthorizationEvidence({ ...base, signedDocumentSha256: "fake" }), null);
});
