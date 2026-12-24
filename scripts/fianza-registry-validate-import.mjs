import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { validateHistoricalClaimPackage } = await jiti.import("../lib/fianza-registry-historical-import.ts");
const files = { seed: "seed.json", registry: "registry.json", cross: "cartera-cross.json", selection: "seleccion-export.json" };

try {
  const entries = await Promise.all(Object.entries(files).map(async ([key, filename]) => {
    const path = new URL("../tmp/reclamaciones-afianzamos/" + filename, import.meta.url);
    const info = await lstat(path);
    if (!info.isFile() || info.size > 8_000_000) throw new Error("El paquete histórico contiene un archivo inválido.");
    const bytes = await readFile(path);
    return { key, value: JSON.parse(bytes.toString("utf8")), digest: createHash("sha256").update(bytes).digest("hex") };
  }));
  const validated = validateHistoricalClaimPackage(Object.fromEntries(entries.map(entry => [entry.key, entry.value])));
  console.log(JSON.stringify({ ...validated.metadata, sha256: Object.fromEntries(entries.map(entry => [entry.key, entry.digest])) }, null, 2));
} catch {
  console.error("Validación de paquete histórico fallida. Revise la integridad de los archivos locales.");
  process.exitCode = 1;
}
