// A separate, short-lived renderer only sees the already authenticated PDF,
// its frozen original and the expected signer. It never exports image data.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AnnotationMode, OPS, Util, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const scale = 2;
const assets = fileURLToPath(new URL("../node_modules/pdfjs-dist/", import.meta.url));
const normalize = s => s.normalize("NFC").toUpperCase().replace(/\s+/g, " ").trim();
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const accept = value => { if (!value) throw Error("REVIEW"); };
const lines = values => normalize(values.map(item => item.str).join(" "));
const point = (m, x, y) => [m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]];
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
const within = (a, b, c) => a >= b && a <= c;
const pixel = (page, x, y) => {
  const i = (page.stride*y + x)*4;
  return (77*page.data[i] + 150*page.data[i+1] + 29*page.data[i+2]) >> 8;
};

async function render(document, n) {
  const page = await document.getPage(n);
  const { width, height } = page.getViewport({ scale: 1 });
  accept(page.rotate === 0 && page.view[0] === 0 && page.view[1] === 0 &&
    (n === 7 ? within(width, 500, 900) && within(height, 700, 1200)
             : near(width, 595.28, 0.1) && near(height, 841.89, 0.1)));
  const annotations = await page.getAnnotations();
  // A PAdES document can carry an invisible signature widget. Reject
  // anything that might obscure the pages or change their interactive view.
  accept(annotations.every(a =>
    (a.subtype === "Widget" && a.fieldType === "Sig" && a.rect &&
      (a.rect[2] === a.rect[0] || a.rect[3] === a.rect[1])) ||
    (n === 7 && a.subtype === "Link" && !a.hasAppearance &&
      /^https:\/\/(?:www\.)?auco\.ai\/verify(?:[/?#]|$)/.test(a.url))));
  const text = (await page.getTextContent()).items.filter(t => t.str?.trim());
  const viewport = page.getViewport({ scale });
  const stride = Math.ceil(viewport.width), rows = Math.ceil(viewport.height);
  const surface = document.canvasFactory.create(stride, rows);
  try {
    await page.render({ canvas: surface.canvas, viewport, canvasContext: surface.context,
      annotationMode: AnnotationMode.DISABLE }).promise;
    return { width, height, stride, rows, text, data: surface.context.getImageData(0, 0, stride, rows).data,
      ops: n === 7 ? await page.getOperatorList() : undefined };
  } finally {
    document.canvasFactory.destroy(surface);
    page.cleanup();
  }
}

function ink(before, after, left, top, right, bottom, footer = false) {
  const x0 = Math.max(0, Math.floor(left*scale)), x1 = Math.min(after.stride, Math.ceil(right*scale));
  const y0 = Math.max(0, Math.floor(top*scale)), y1 = Math.min(after.rows, Math.ceil(bottom*scale));
  let minX = x1, maxX = x0, minY = y1, maxY = y0, count = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    if (before) accept(pixel(before, x, y) >= 245);
    if (pixel(after, x, y) >= (footer ? 230 : 200)) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    count++;
  }
  const w = maxX - minX + 1, h = maxY - minY + 1;
  accept(count >= (footer ? 30 : 80) && w >= (footer ? 64 : 24) &&
    h >= (footer ? 3 : 6) && count < w*h*0.85);
}

function compare(before, after, stamp, signer, n) {
  const { height, width, stride } = before;
  accept(after.height === height && after.width === width);
  accept(lines(before.text.filter(x => within(x.transform[5], 61, 74))) === normalize(signer.name));
  if (n === 1) accept(before.text.some(x => x.str.trim() === signer.identification));
  // The printed AUCO hash links each page to the certificate. It is distinct
  // from the two independent SHA-256 digests of original and signed bytes.
  const footer = after.text.filter(t => within(t.transform[5], 0, 12));
  const values = footer.flatMap(t => [...t.str.matchAll(/\b[a-f0-9]{64}\b/ig)].map(m => ({ m, t })));
  accept(values.length === 1 && values[0].m[0].toLowerCase() === stamp);
  const { t, m } = values[0];
  const x = t.transform[4] + t.width * m.index / t.str.length;
  ink(before, after, x, height-12, x + t.width * 64 / t.str.length, height, true);
  ink(before, after, 40, height-153, 267, height-85);
  const original = Buffer.from(before.data.buffer, before.data.byteOffset, before.data.byteLength);
  const signed = Buffer.from(after.data.buffer, after.data.byteOffset, after.data.byteLength);
  const equal = (a, b) => accept(original.subarray(a, b).equals(signed.subarray(a, b)));
  for (let y = 0; y < Math.floor((height-12)*scale); y++) {
    const offset = stride*y*4, end = offset + stride*4;
    // Allow handwriting to overrun its line only inside a completely blank strip.
    if (y >= Math.floor((height-153)*scale) && y < Math.ceil((height-85)*scale)) {
      equal(offset, offset + 36*scale*4);
      equal(offset + Math.ceil((width-36)*scale)*4, end);
      for (let x = 36*scale; x < Math.ceil((width-36)*scale); x++) accept(pixel(before,x,y) >= 245);
    } else equal(offset, end);
  }
}

function imageBoxes({ fnArray, argsArray }, height) {
  const boxes = [], stack = [];
  let matrix = [1,0,0,1,0,0];
  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (fn === OPS.paintFormXObjectBegin && args[0]) matrix = Util.transform(matrix, args[0]);
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) {
      matrix = stack.pop();
      accept(matrix);
    } else if (fn === OPS.transform) matrix = Util.transform(matrix, args);
    else if (fn === OPS.paintImageXObject && !matrix[1] && !matrix[2]) {
      const [x0,y0] = point(matrix,0,0), [x1,y1] = point(matrix,1,1);
      boxes.push({ x: Math.min(x0,x1), y: height-Math.max(y0,y1),
        w: Math.abs(x1-x0), h: Math.abs(y1-y0), iw: args[1], ih: args[2] });
    }
  });
  return boxes;
}

function authenticityRows(page, start) {
  const rows = [];
  const sorted = page.text.filter(item => page.height - item.transform[5] > start)
    .sort((a,b) => b.transform[5] - a.transform[5]);
  for (const item of sorted) {
    const y = page.height - item.transform[5];
    const previous = rows.at(-1);
    if (previous && y - previous.y <= 2) previous.items.push(item);
    else rows.push({ y, items:[item] });
  }
  for (const row of rows) row.items.sort((a,b) => a.transform[4] - b.transform[4]);
  return rows;
}

function photo(page, label, names) {
  const { width, height } = page;
  const start = height - label.transform[5];
  const rows = authenticityRows(page,start);
  const documentDetails = rows.find(row =>
    /\b(?:INTEGRIDAD DEL DOCUMENTO|N[ÚU]MERO DE DOCUMENTO|HASH DEL DOCUMENTO)\b/.test(lines(row.items)));
  accept(documentDetails);
  const sectionBottom = documentDetails.y - Math.max(...documentDetails.items.map(item => item.height));
  const photoMethod = /\b(?:FOTO(?:GRAF[IÍ]A(?:S)?)?|SELFIE|BIOM[EÉ]TR(?:IC[OA]S?|[IÍ]A)|RECONOCIMIENTO FACIAL)\b/;
  const leftRail = label.transform[4];
  const candidates = imageBoxes(page.ops, height).filter(({ x,y,w,h,iw,ih }) => {
    const right = x+w, bottom = y+h;
    if (!Number.isFinite(right) || !Number.isFinite(bottom) || x < 0 || right > width ||
        !Number.isSafeInteger(iw) || !Number.isSafeInteger(ih) ||
        bottom > sectionBottom || Math.min(iw,ih) < 36 || Math.max(iw,ih) > 8192 ||
        !near(leftRail,x,0.03*width) || !within(y-start,0,0.075*height)) return false;
    const nameColumns = names.filter(name => right <= name.transform[4] &&
      within(height-name.transform[5],y-name.height,bottom));
    if (!nameColumns.length) return false;

    // Some compact certificates have no separate label for the photograph.
    // Keep their narrow bounds and require the same position in Autenticidad.
    const compact = within(x/width,0.075,0.135) && within(y/height,0.18,0.27) &&
      within(w/width,0.05,0.12) && within(h/height,0.075,0.17) && within(w/h,0.35,1.2);
    if (compact) return true;

    // The full portrait occupies the left column and retains its native proportions.
    // Its size may vary with the certificate layout and the source photograph.
    const nativeRatio = iw/ih;
    if (Math.min(iw,ih) < 96 || !within(nativeRatio,0.4,0.85) ||
        !near(w/h,nativeRatio,0.025*nativeRatio) ||
        !within(w/width,0.05,0.2) || !within(h/height,0.075,0.3)) return false;
    return nameColumns.some(name =>
      rows.some(row => within(row.y,y,bottom+name.height) && row.y < sectionBottom &&
        photoMethod.test(lines(row.items.filter(item =>
          item.transform[4] >= right && item.transform[4] >= name.transform[4]-0.025*width)))));
  });
  accept(candidates.length === 1);
  const { x,y,w,h } = candidates[0];
  const left = x+w*0.15, top = y+h*0.15, right = x+w*0.85, bottom = y+h*0.85;
  accept(!page.text.some(t => t.transform[4] < right && t.transform[4] + t.width > left &&
    height - t.transform[5] > top && height - t.transform[5] - t.height < bottom));
  // Visible texture and a real image beneath Autenticidad, not initials or a QR.
  // This says nothing about whose face it is. Identity is checked separately.
  const tones = Array(16).fill(0);
  let surfaces = 0, total = 0;
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const tile = Array(16).fill(0);
    let count = 0;
    const bound = (a,b,n) => Math.floor(scale*(a+(b-a)*n/3));
    for (let j=bound(top,bottom,row); j<bound(top,bottom,row+1); j++) {
      for (let i=bound(left,right,col); i<bound(left,right,col+1); i++) {
        const tone = pixel(page,i,j) >> 4;
        tile[tone]++; tones[tone]++; count++; total++;
      }
    }
    if (tile.filter(v => v >= 0.04*count).length >= 3) surfaces++;
  }
  const [one,two] = tones.slice().sort((a,b) => b-a);
  accept(tones.filter(v => v >= total*0.015).length >= 6 && one+two < total*0.65 &&
    tones[0]+tones[15] < total*0.5 && surfaces >= 5);
}

function validEmail(value) {
  return typeof value === "string" && value.length <= 254 && value.trim() === value &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function requireAuthentication(page, authenticity, names, {expectedEmail, expectedPhone}) {
  const email=expectedEmail!==undefined;
  accept(email ? expectedPhone===undefined && validEmail(expectedEmail) :
    typeof expectedPhone==="string" && /^\+573\d{9}$/.test(expectedPhone));
  const rows = authenticityRows(page, page.height - authenticity.transform[5]);
  const end = rows.find(row =>
    /\b(?:INTEGRIDAD DEL DOCUMENTO|N[ÚU]MERO DE DOCUMENTO|HASH DEL DOCUMENTO)\b/.test(lines(row.items)));
  accept(end);
  const section = rows.filter(row => row.y < end.y);
  const items = section.flatMap(row => row.items);
  const label = text => normalize(text).replace(/:\s*$/, "");
  const authLabels = items.filter(item => label(item.str) === "AUTENTICADO CON");
  const hashLabels = items.filter(item => /^HASH (?:DE|DEL) FIRMANTE$/.test(label(item.str)));
  accept(authLabels.length === 1 && hashLabels.length === 1);
  const [auth] = authLabels, [signerHash] = hashLabels;
  const x = auth.transform[4], top = auth.transform[5], bottom = signerHash.transform[5];
  const sameColumn = item => near(item.transform[4], x, 0.018 * page.width);
  accept(sameColumn(signerHash) && top > bottom &&
    names.some(name => sameColumn(name) && name.transform[5] > top));
  // The methods appear in the signer's column, between the authentication
  // heading and signer hash. Labels in the contact column or footer do not count.
  const methods = items.filter(item => sameColumn(item) && item.transform[5] < top && item.transform[5] > bottom)
    .sort((a,b) => b.transform[5] - a.transform[5]);
  const labels = methods.map(item => label(item.str));
  const required = [email ? "CORREO ELECTRÓNICO" : "TELÉFONO", "CÓDIGO OTP", "FOTOGRAFÍA"];
  accept(required.every(method => labels.includes(method)) &&
    labels.every(method => required.includes(method) || method === (email ? "TELÉFONO" : "CORREO ELECTRÓNICO")) &&
    new Set(labels).size === labels.length &&
    methods.every((item,index) => index === 0 || methods[index-1].transform[5] - item.transform[5] >= 5));
  const contactLabels = items.filter(item => label(item.str) === (email ? "E-MAIL" : "TELÉFONO") &&
    item.transform[4] > x + auth.width);
  accept(contactLabels.length === 1);
  const [contactLabel] = contactLabels;
  accept(contactLabel.transform[5] > bottom);
  const contactRow = section.find(row => row.items.includes(contactLabel));
  accept(contactRow);
  const fields = contactRow.items.filter(item => item.transform[4] >= contactLabel.transform[4] + contactLabel.width - 1);
  const address = fields[0]?.str;
  if (!email) {
    accept(fields.length===1 && typeof address==="string" && /^\+?57 ?3\d{2} ?\d{3} ?\d{4}$/.test(address) &&
      address.replace(/[+ ]/g,"")===expectedPhone.slice(1));
    return;
  }
  accept(fields.length === 1 && validEmail(address) &&
    (address === expectedEmail ||
      (/^[\x21-\x7e]+$/.test(address) && /^[\x21-\x7e]+$/.test(expectedEmail) &&
        address.toLowerCase() === expectedEmail.toLowerCase())));
}

function certificate(page, signer) {
  const text = lines(page.text);
  const labels = page.text.filter(t => normalize(t.str).replace(/:$/, "") === "AUTENTICIDAD");
  accept(labels.length === 1 && text.includes("CERTIFICADO DE FIRMA"));
  const codes = [...text.matchAll(/N[ÚU]MERO DE DOCUMENTO\s*:\s*([A-Z0-9_-]+)/g)];
  const hashes = [...text.matchAll(/HASH DEL DOCUMENTO\s*:\s*([A-F0-9]{64})\b/g)];
  accept(codes.length === 1 && codes[0][1] === signer.code.toUpperCase() && hashes.length === 1);
  // Compare the full name as printed in the certificate's authenticity block.
  const y = labels[0].transform[5];
  const block = page.text.filter(t => t.transform[5] < y && t.transform[5] >= y-130);
  const names = block.filter(t => normalize(t.str) === normalize(signer.name));
  accept(names.length > 0);
  for (const hit of lines(block).matchAll(/(?:C[ÉE]DULA|IDENTIFICACI[ÓO]N|C\.?C\.?)\s*:?\s*([\d.]{6,14})\b/g)) {
    accept(hit[1].replaceAll(".", "") === signer.identification);
  }
  if (signer.expectedEmail !== undefined || signer.expectedPhone !== undefined) requireAuthentication(page, labels[0], names, signer);
  photo(page, labels[0], names);
  return hashes[0][1].toLowerCase();
}

export async function verifyVisible(original, signed, signer) {
  const beforeHash = sha(original), afterHash = sha(signed);
  const open = bytes => getDocument({
    data: new Uint8Array(bytes), stopAtErrors: true, verbosity: 0, useSystemFonts: false,
    maxImageSize: 32*1024*1024, standardFontDataUrl: assets+"standard_fonts/", wasmUrl: assets+"wasm/",
  });
  const originalTask = open(original), signedTask = open(signed);
  try {
    const [before, after] = await Promise.all([originalTask.promise, signedTask.promise]);
    accept(before.numPages === 6 && after.numPages === 7);
    const stamp = certificate(await render(after,7),signer);
    for (let n=1;n<=6;n++) compare(await render(before,n), await render(after,n), stamp, signer, n);
    return { policy:"six-photo-v2", markedPages:6, stampedPages:6, certificatePages:1, signerMatched:true,
      certificatePhoto:true, originalSha256:beforeHash, signedSha256:afterHash,
      ...(signer.expectedEmail === undefined ? {} : { emailAuthenticated:true }),
      ...(signer.expectedPhone === undefined ? {} : { phoneAuthenticated:true }) };
  } finally {
    await Promise.all([originalTask.destroy(), signedTask.destroy()]);
  }
}

async function run() {
  const chunks = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    accept(total <= 35*1024*1024);
    chunks.push(chunk);
  }
  const input = Buffer.concat(chunks);
  let offset = 0;
  const read = limit => {
    const length = input.readUInt32BE(offset);
    offset += 4;
    accept(length > 0 && length <= limit && offset+length <= input.length);
    const value = input.subarray(offset,offset+length);
    offset += length;
    return value;
  };
  const source = read(10*1024*1024), result = read(24*1024*1024);
  const signer = JSON.parse(read(2048).toString("utf8"));
  accept(offset === input.length && /^[a-zA-Z0-9_-]{9,10}$/.test(signer.code));
  process.stdout.write(JSON.stringify(await verifyVisible(source,result,signer)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  run().catch(() => { process.exitCode = 1; });
}
