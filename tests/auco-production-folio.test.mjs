import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import PDFDocument from "pdfkit";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("../", import.meta.url)) } });
const { aucoSigner, buildAucoFolio } = await jiti.import("../lib/auco/folio.ts");
const { buildFirmaSeguroCreditPdf, buildFirmaSeguroFolioFileName } = await jiti.import("../lib/firmaseguro-folio-pdf.ts");

test("el adaptador envía sin modificaciones el PDF del generador con el logo de AUCO", async t => {
  // PDFKit includes the creation time in its metadata and ID.
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 17, 17) });
  const { row, credit } = aucoFolioFixture();
  const before = structuredClone({ row, credit });
  const signer = aucoSigner(row, credit);
  const result = await buildAucoFolio(row, credit);
  const source = await buildFirmaSeguroCreditPdf(credit, { provider: "AUCO" });

  assert.ok(result.bytes.equals(source));
  assert.equal(result.sha256, createHash("sha256").update(source).digest("hex"));
  assert.equal(result.draftId, row.id);
  assert.equal(result.folio, credit.folio);
  assert.equal(result.fileName, buildFirmaSeguroFolioFileName(credit.folio));
  assert.deepEqual(result.signer, signer);
  assert.deepEqual(signer, {
    name: row.payload.clienteNombre, identification: row.clienteDocumento, type: "CC", country: "CO",
    email: row.payload.clienteCorreo, phone: "+57" + row.payload.clienteTelefono,
  });
  assert.deepEqual({ row, credit }, before);
});

test("conserva el orden de las seis páginas y reserva una posición en cada una sin cubrir texto", async () => {
  const { row, credit } = aucoFolioFixture();
  const { pages, position, bytes } = await buildAucoFolio(row, credit);
  const titles = [
    "AUTORIZACION PARA EL TRATAMIENTO DE DATOS PERSONALES",
    "PAGARE",
    "CARTA DE INSTRUCCIONES ABIERTA ANEXA A PAGARE",
    "AUTORIZACION DE BLOQUEO EQUIPO ELECTRONICO O BIEN MUEBLE",
    "ACEPTACION DE LA GARANTIA Y AUTORIZACIONES FONDO DE GARANTIAS",
    "ENDOSO / CONTRATO DE ARRENDAMIENTO DE EQUIPO CELULAR CON OPCION DE COMPRA",
  ];
  const task = getDocument({ data: new Uint8Array(bytes), stopAtErrors: true });
  try {
    const doc = await task.promise;
    assert.equal(doc.numPages, titles.length);
    assert.equal(pages, doc.numPages);
    assert.deepEqual(position.map(stamp => stamp.page), [1, 2, 3, 4, 5, 6]);
    for (let n = 1; n <= pages; ++n) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const text = items.map(item => item.str).join(" ").replace(/\s+/g, " ");
      assert.ok(text.includes("DOCUMENTO " + n + " DE 6 " + titles[n - 1]), "Página " + n);
      assert.ok(text.includes("FOLIO " + credit.folio));
      assert.ok(text.includes(credit.clienteNombre));
      const stamp = position[n - 1];
      const role = n === 6 ? "FIRMA DIGITAL DEL CLIENTE" : [1, 4].includes(n) ? "FIRMA DEL CLIENTE" : "FIRMA DEL DEUDOR";
      assert.ok(text.includes(role));
      assert.equal(stamp.w, 227);
      assert.equal(stamp.h, 50);
      const [, , width, height] = page.view;
      // Observed AUCO text matrix: 0.65 * 612 = 397.8, 0.8 * 792 = 633.6.
      const left = stamp.x * width;
      const baseline = stamp.y * height;
      assert.ok(Math.abs(left - 40) < 0.01 && Math.abs(baseline - 103) < 0.01);
      assert.ok(left >= 36 && left + stamp.w <= 36 + 235);
      assert.ok(stamp.w >= 205.68 && stamp.h >= 31.5);
      const bottom = baseline - 18;
      const top = baseline + stamp.h;
      const right = width - 36;
      assert.ok(bottom > 82 && top < height);
      for (const item of items.filter(item => item.str?.trim())) {
        const [, , , , x, y] = item.transform;
        assert.ok(x >= right || x + item.width <= left || y - item.height >= top || y + item.height <= bottom);
      }
    }
  } finally {
    await task.destroy();
  }
});

test("rechaza un borrador vencido, cerrado, sin vínculo o ajeno a la etapa de firma", () => {
  const { row, credit } = aucoFolioFixture();
  for (const patch of [
    { id: row.id + 1 }, { estado: "CERRADO" }, { currentStep: 2 }, { currentStep: 5 }, { creditoId: 1 },
    { expiresAt: new Date(0) }, { expiresAt: "invalid" }, { createdAt: new Date(Date.now() - 16 * 86_400_000), expiresAt: null },
  ]) assert.throws(() => aucoSigner({ ...row, ...patch }, credit), /AUCO_DRAFT/);
  assert.throws(() => aucoSigner(row, { ...credit, contratoSnapshot: {} }), /AUCO_DRAFT/);
  assert.doesNotThrow(() => aucoSigner({ ...row, currentStep: 4, expiresAt: null }, credit));
});

test("no admite cambios de cédula, nombre, destinatario o datos del folio", async () => {
  const { row, credit } = aucoFolioFixture();
  assert.throws(() => aucoSigner({ ...row, clienteDocumento: "9999999" }, credit), /IDENTITY_MISMATCH/);
  for (const patch of [
    { clienteDocumento: "9999999" }, { clienteNombre: "Otro cliente" }, { clienteTipoDocumento: "CE" },
    { clienteCorreo: "otro@example.com" }, { clienteTelefono: "3000000099" },
    { firmaSeguroDraftFolio: "FC-OTRO" }, { imei: "350000000000002" }, { valorEquipoTotal: 1 }, { plazoMeses: 1 }, { cuotaInicial: 1 }, { frecuenciaPago: "MENSUAL" },
  ]) {
    await assert.rejects(buildAucoFolio({ ...row, payload: { ...row.payload, ...patch } }, credit),
      /AUCO_(IDENTITY|CONTACT|FOLIO)_MISMATCH/);
  }
});

test("el logo y la atribución al proveedor solo cambian para AUCO", async () => {
  const logo = readFileSync(new URL("../public/branding/finserpay-auco.png", import.meta.url));
  assert.equal(createHash("sha256").update(logo).digest("hex"),
    "5fb01e29e1b3283c8d9740afe10fffa33d3919ad57424ff4d00154928350d6e0");
  const { row, credit } = aucoFolioFixture();
  const normal = getDocument({ data: new Uint8Array(await buildFirmaSeguroCreditPdf(credit)) });
  const auco = getDocument({ data: new Uint8Array((await buildAucoFolio(row, credit)).bytes) });

  async function layout(page) {
    const text = await page.getTextContent();
    const ops = await page.getOperatorList();
    const image = ops.fnArray.indexOf(OPS.paintImageXObject);
    assert.ok(image > 0);
    const matrix = ops.fnArray.lastIndexOf(OPS.transform, image);
    return {
      text: text.items.map(({ str, transform, width, height }) => ({ str, transform, width, height })),
      pixels: ops.argsArray[image].slice(1), matrix: ops.argsArray[matrix],
    };
  }

  try {
    const [source, branded] = await Promise.all([normal.promise, auco.promise]);
    assert.equal(source.numPages, 6);
    assert.equal(branded.numPages, 6);
    assert.match((await source.getMetadata()).info.Subject, /por FirmaSeguro$/);
    assert.match((await branded.getMetadata()).info.Subject, /por AUCO$/);
    for (let n = 1; n <= 6; n++) {
      const before = await layout(await source.getPage(n));
      const after = await layout(await branded.getPage(n));
      if (n < 6) assert.deepEqual(after.text, before.text, "Página " + n);
      else {
        const toText = items => items.map(item => item.str).join("").replace(/\s+/g, "");
        const original = toText(before.text);
        assert.match(original, /certificadodeFirmaSeguro/);
        assert.equal(toText(after.text), original.replace("certificadodeFirmaSeguro", "certificadodeAUCO"));
      }
      assert.deepEqual(before.pixels, [1280, 1280]);
      assert.deepEqual(before.matrix, [58, 0, 0, -58, 36, 94]);
      assert.deepEqual(after.pixels, [160, 48]);
      assert.deepEqual(after.matrix, [64, 0, 0, -19.2, 36, 72.2]);
    }
  } finally {
    await Promise.all([normal.destroy(), auco.destroy()]);
  }
});

test("rechaza el folio completo si hay texto o líneas en el espacio de una página intermedia", async t => {
  const { row, credit } = aucoFolioFixture();
  const end = PDFDocument.prototype.end;
  for (const obstacle of ["texto", "línea"]) {
    const patch = t.mock.method(PDFDocument.prototype, "end", function () {
      this.switchToPage(2);
      const y = this.page.height - 115;
      if (obstacle === "texto") this.text("PRUEBA DE SUPERPOSICION", 50, y);
      else this.moveTo(45, y).lineTo(200, y).stroke();
      return end.call(this);
    });
    try {
      await assert.rejects(buildAucoFolio(row, credit), /AUCO_FOLIO_OVERLAP/);
    } finally {
      patch.mock.restore();
    }
  }
});
