import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const revisionComment = /^\/\/ FINSER_PAY_BUILD_REVISION:[^\r\n]*(?:\r?\n|$)/gm;
const staticAssetRevision = /^const STATIC_ASSET_REVISION = "[a-z0-9]+";$/m;

async function readIconRevision(root) {
  const directory = path.join(root, "public", "icons");
  const files = (await readdir(directory)).filter((file) => /^finserpay-client-.*\.png$/.test(file)).sort();
  if (files.length === 0) throw new Error("No se encontraron los iconos de FINSER PAY.");

  const contents = await Promise.all(files.map((file) => readFile(path.join(directory, file))));
  const hash = createHash("sha256");
  files.forEach((file, index) => {
    hash.update(file);
    hash.update("\0");
    hash.update(createHash("sha256").update(contents[index]).digest());
  });
  return hash.digest("hex");
}

export async function stampClientWorker(root = projectRoot) {
  const workerPath = path.join(root, "public", "sw.js");
  const [rawBuildId, source] = await Promise.all([
    readFile(path.join(root, ".next", "BUILD_ID"), "utf8"),
    readFile(workerPath, "utf8"),
  ]);
  const buildId = rawBuildId.trim();
  if (!/^[A-Za-z0-9._-]{1,256}$/.test(buildId)) {
    throw new Error("El BUILD_ID de Next.js no es válido para publicar el worker.");
  }
  if (!staticAssetRevision.test(source)) {
    throw new Error("Falta la revisión de iconos del worker de FINSER PAY.");
  }
  const iconRevision = await readIconRevision(root);

  // A revision changes the worker bytes on every build without caching app data.
  // Its icon cache changes only when the static icon contents change.
  // Docker copies public/ after npm's postbuild, including this stamped worker.
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const worker = source.replace(revisionComment, "").replace(staticAssetRevision, `const STATIC_ASSET_REVISION = "${iconRevision}";`);
  const stamped = `// FINSER_PAY_BUILD_REVISION: ${buildId}${newline}${worker}`;
  const changed = stamped !== source;
  if (changed) await writeFile(workerPath, stamped, "utf8");
  return { buildId, changed };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { buildId } = await stampClientWorker();
  console.log(`Worker de clientes preparado para el build ${buildId}.`);
}
