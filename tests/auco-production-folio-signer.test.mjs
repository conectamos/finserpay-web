import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import PDFDocument from "pdfkit";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const jiti = createJiti(import.meta.url, { alias: { "@": root } });

async function loadProductionFolio() {
  // The renderer resolves the system font directory at import time. Use the
  // bundled Geist font from the Linux container even on Windows test hosts.
  const previous = process.env.WINDIR;
  try {
    process.env.WINDIR = root;
    return await jiti.import("../lib/auco/folio.ts");
  } finally {
    if (previous === undefined) delete process.env.WINDIR;
    else process.env.WINDIR = previous;
  }
}

const { buildAucoFolio, signatureLayout } = await loadProductionFolio();

test("AUCO conserva el nombre de 54 caracteres en un renglón sobre el rótulo de las seis hojas", async () => {
  const { row, credit } = aucoFolioFixture();
  // At 7.2 pt in Geist this name was 238.5 pt wide. The last surname
  // wrapped to y=59.4 and escaped the verifier's [61, 74] pt band.
  const name = "MARGARITA ALEJANDRA DEL SOCORRO MONTENEGRO CASTELLANOS";
  assert.equal(name.length, 54);
  row.currentStep = 4;
  row.clienteNombre = row.payload.clienteNombre = credit.clienteNombre = name;
  const { bytes, position } = await buildAucoFolio(row, credit);
  assert.deepEqual(position.map(mark => mark.page), [1, 2, 3, 4, 5, 6]);
  const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true });
  try {
    const doc = await task.promise;
    assert.equal(doc.numPages, 6);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items, styles } = await page.getTextContent();
      const text = items.filter(t => t.str?.trim());
      const band = text.filter(t => t.transform[5] >= 61 && t.transform[5] <= 74);
      const printed = band.map(t => t.str).join(" ").normalize("NFC").toUpperCase().replace(/\s+/g, " ").trim();
      assert.equal(printed, name, "Nombre visible en la hoja " + n);
      assert.equal(new Set(band.map(t => t.transform[5])).size, 1, "Un solo renglón en la hoja " + n);
      const role = n === 6 ? "FIRMA DIGITAL DEL CLIENTE" : [1, 4].includes(n) ? "FIRMA DEL CLIENTE" : "FIRMA DEL DEUDOR";
      const label = text.find(t => t.str === role && Math.abs(t.transform[5] - 56) < 3);
      assert.ok(label, "Rótulo en la hoja " + n);
      const labelTop = label.transform[5] + label.height * styles[label.fontName].ascent;
      for (const item of band) {
        const bottom = item.transform[5] + item.height * styles[item.fontName].descent;
        assert.ok(bottom > labelTop, "El nombre invade el rótulo en la hoja " + n);
      }
    }
  } finally {
    await task.destroy();
  }
});

test("AUCO rechaza un folio si el nombre esperado difiere del impreso", async () => {
  const { row, credit } = aucoFolioFixture();
  const { bytes } = await buildAucoFolio(row, credit);
  assert.equal((await signatureLayout(bytes, credit.clienteNombre)).pages, 6);
  assert.equal((await signatureLayout(bytes)).pages, 6);
  await assert.rejects(signatureLayout(bytes, "OTRO CLIENTE DE PRUEBA"), { message: "AUCO_FOLIO_SIGNER" });
});

test("AUCO comprueba el firmante de cada hoja antes de enviar el folio", async t => {
  const { row, credit } = aucoFolioFixture();
  const end = PDFDocument.prototype.end;
  t.mock.method(PDFDocument.prototype, "end", function () {
    this.switchToPage(3);
    this.fontSize(7).text("OTRO", 200, this.page.height - 75);
    return end.call(this);
  });
  await assert.rejects(buildAucoFolio(row, credit), { message: "AUCO_FOLIO_SIGNER" });
});
