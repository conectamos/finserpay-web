import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { userInfo } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { createJiti } from "jiti";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = join(root, "tmp", "reclamaciones-afianzamos");
const claimsPath = "/dashboard/cartera/reclamaciones";
const apiPath = "/api/fianza-reclamaciones";
const require = createRequire(import.meta.url);
const jiti = createJiti(import.meta.url, { alias: { "@": root }, fsCache: false });
const { registryFile } = await jiti.import("../lib/fianza-registry-file.ts");
const { handleLocalClaimRegistry } = await jiti.import("../lib/fianza-registry-http.ts");

// Compile the same client that is mounted by the Next.js Cartera route.
// This local runner never starts the full app or its background workers.
export async function buildClaimsClient() {
  const buildDir = join(root, "tmp-fianzas-reclamaciones-build");
  await mkdir(buildDir, { recursive: true });
  const tsLoader = join(buildDir, "transpile.cjs");
  const cssLoader = join(buildDir, "css-modules.cjs");
  await writeFile(tsLoader, `const ts = require("typescript");
module.exports = source => ts.transpileModule(source, { compilerOptions: {
  jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022
} }).outputText;
`);
  await writeFile(cssLoader, `const { transform } = require("lightningcss");
module.exports = function(source) {
  const output = transform({ filename: this.resourcePath, code: Buffer.from(source), cssModules: true });
  const styles = Object.fromEntries(Object.entries(output.exports).map(([key, value]) => [key, value.name]));
  return "document.head.appendChild(document.createElement('style')).textContent=" +
    JSON.stringify(output.code.toString()) + ";export default " + JSON.stringify(styles);
};
`);
  const { webpack } = require("next/dist/compiled/webpack/webpack");
  await new Promise((accept, reject) => webpack({
    mode: "production", devtool: false, optimization: { minimize: false }, context: root,
    entry: join(root, "scripts", "fianzas-reclamaciones-browser.tsx"),
    output: { path: buildDir, filename: "app.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], alias: { "@": root } },
    module: { rules: [{ test: /\.tsx?$/, use: tsLoader }, { test: /\.module\.css$/, use: cssLoader }] },
  }, (error, stats) => error || stats.hasErrors()
    ? reject(error ?? new Error(stats.toString({ all: false, errors: true }))) : accept()));
  const globals = join(root, "app", "globals.css");
  const tailwind = (await import("@tailwindcss/postcss")).default;
  const postcss = (await import("postcss")).default;
  const { css } = await postcss([tailwind({ base: join(root, "app") })])
    .process(await readFile(globals, "utf8"), { from: globals });
  return { css, js: await readFile(join(buildDir, "app.js")) };
}

const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reclamaciones de fianza · FINSER PAY</title><link rel="stylesheet" href="/local.css">
<script defer src="/local.js"></script></head><body><div id="app"></div></body></html>`;

const security = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function startClaimViewer({ dataDir, actor, port, assets }) {
  const server = createServer(async (incoming, outgoing) => {
    const respond = (status, contentType, body, extra = {}) => {
      outgoing.writeHead(status, { ...security, ...extra, "Content-Type": contentType });
      outgoing.end(body);
    };
    try {
      const host = "127.0.0.1:" + server.address().port;
      if (incoming.headers.host !== host || ![undefined, "same-origin", "none"].includes(incoming.headers["sec-fetch-site"])) {
        respond(403, "text/plain; charset=utf-8", "Origen no permitido");
        return;
      }
      const url = new URL(incoming.url, "http://" + host);
      if (url.origin !== "http://" + host || url.search) {
        respond(403, "text/plain; charset=utf-8", "Ruta no permitida");
        return;
      }
      if (url.pathname === apiPath + "/cruce" && incoming.method === "GET") {
        const cross = await registryFile(dataDir).readCross();
        respond(200, "application/json; charset=utf-8", JSON.stringify(cross));
        return;
      }
      if (url.pathname === apiPath) {
        const headers = new Headers();
        for (const name of ["host", "origin", "content-type", "content-length", "sec-fetch-site", "idempotency-key"]) {
          const value = incoming.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        const options = { method: incoming.method, headers };
        if (incoming.method === "POST") Object.assign(options, { body: Readable.toWeb(incoming), duplex: "half" });
        const reply = await handleLocalClaimRegistry(new Request(url, options), dataDir, actor);
        respond(reply.status, "application/json; charset=utf-8", await reply.text());
        return;
      }
      if (incoming.method !== "GET") {
        respond(405, "text/plain; charset=utf-8", "Método no permitido");
        return;
      }
      if (url.pathname === "/") respond(302, "text/plain; charset=utf-8", "", { Location: "/dashboard/cartera" });
      else if (url.pathname === claimsPath || url.pathname === "/dashboard/cartera") respond(200, "text/html; charset=utf-8", html);
      else if (url.pathname === "/local.css") respond(200, "text/css; charset=utf-8", assets.css);
      else if (url.pathname === "/local.js") respond(200, "text/javascript; charset=utf-8", assets.js);
      else if (url.pathname === "/favicon.ico") respond(204, "text/plain", "");
      else respond(404, "text/plain; charset=utf-8", "Ruta no disponible");
    } catch {
      if (!outgoing.headersSent) respond(503, "text/plain; charset=utf-8", "Registro local no disponible");
      else outgoing.destroy();
    }
  });
  server.requestTimeout = 12_000;
  server.headersTimeout = 6_000;
  await new Promise((accept, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", accept);
  });
  return { server, url: "http://127.0.0.1:" + server.address().port };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const actor = "local/" + userInfo().username;
    const registry = await registryFile(directory).initialize(actor);
    console.log(registry.batch.id + " · " + registry.batch.lines.length + " créditos · versión " + registry.version);
    if (!process.argv.includes("--preparar")) {
      const { url } = await startClaimViewer({ dataDir: directory, actor, port: 4317, assets: await buildClaimsClient() });
      console.log(url + claimsPath);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "No se pudo preparar el registro local.");
    process.exitCode = 1;
  }
}
