import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream, existsSync, realpathSync, statSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtemp, readdir, symlink, writeFile, readFile, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createPreprodDatabase } from "./fianza-registry-preprod-db.mjs";
import { runClaimsPreprodSmoke } from "./fianza-registry-preprod-smoke.mjs";

const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
const base = "4b9abd592effa986365954dcd34761fe8ef892b2";
const deployed = "55bb0c5af4f32ba9d47c93b3ab438ecb4d0338da";
const overlayPaths = [
  "lib/auco/client.ts", "lib/auco/flow.ts", "lib/auco/manual-face.ts",
  "lib/auco/record.ts", "lib/auco/signature-reminder.ts",
  "tests/auco-production-client.test.mjs", "tests/auco-production-manual-face.test.mjs",
];
const allowedEnv = new Set(["PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "USERPROFILE",
  "LOCALAPPDATA", "APPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "SYSTEMDRIVE", "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS", "HOME", "LANG", "LC_ALL"]);
const delay = milliseconds => new Promise(done => setTimeout(done, milliseconds));
let active = null;
let interrupted = false;
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  interrupted = true;
  active?.kill();
});

function isWithin(parent, target) {
  const rel = relative(parent, target);
  return rel.length > 0 && !isAbsolute(rel) && rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../");
}

function checkRunDir(path) {
  const run = realpathSync(path);
  assert.ok(isWithin(realpathSync(join(root, "tmp")), run));
  assert.match(run, /[\\/]fianzas-preprod-[^\\/]+$/);
  return run;
}

async function prepareCandidate() {
  assert.equal(execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), base);
  await mkdir(join(root, "tmp"), { recursive: true });
  const run = checkRunDir(await mkdtemp(join(root, "tmp", "fianzas-preprod-")));
  const candidate = join(run, "candidate");
  await mkdir(candidate);
  const pathList = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 16_000_000 }).split("\0");
  const files = [...new Set(pathList.filter(Boolean))].filter(file =>
    !file.split("/").some(piece => /^\.env(?:\.|$)|^\.git$|^\.next$|^node_modules$|^tmp(?:-|$)/i.test(piece)));
  for (const file of files) {
    const from = resolve(root, file);
    const to = resolve(candidate, file);
    assert.ok(isWithin(root, from) && isWithin(candidate, to));
    if (!existsSync(from)) continue;
    assert.ok(isWithin(root, realpathSync(from)) && statSync(from).isFile());
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
  }
  const overlay = join(root, "tmp-fianzas-preprod-overlay");
  const blobs = {};
  for (const file of overlayPaths) {
    const from = join(overlay, file);
    const to = join(candidate, file);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
    const hash = p => execFileSync("git", ["hash-object", "--no-filters", p], { cwd: root, encoding: "utf8" }).trim();
    assert.equal(hash(from), hash(to));
    blobs[file] = hash(to);
  }
  await symlink(realpathSync(join(root, "node_modules")), join(candidate, "node_modules"), "junction");
  await writeFile(join(run, "candidate.json"), JSON.stringify({ base, deployed, overlay: blobs, copied: files.length }, null, 2));
  console.log("Candidato aislado preparado · base desplegada " + deployed.slice(0, 10) + " · " + files.length + " archivos");
  await writeFile(join(run, "candidate-path.txt"), candidate);
  return { run, candidate };
}

// The release candidate does not get any integration keys or Railway values.
// This preload is an additional guard for build/runtime socket connections.
async function makeNetworkGuard(run) {
  const location = join(run, "loopback-only.cjs");
  await writeFile(location, `
const net = require("node:net");
const dns = require("node:dns");
const local = value => value === undefined || value === null || value === "" ||
  ["127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"].includes(String(value).toLowerCase());
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const rest = Array.isArray(args[0]) ? args[0] : args;
  const address = first && typeof first === "object" ? first.host :
    (typeof first === "number" || (typeof first === "string" && /^\\d+$/.test(first))) ? rest[1] : undefined;
  if (typeof address !== "function" && !local(address)) throw new Error("Conexión externa bloqueada en preproducción");
  return connect.apply(this, args);
};
const lookup = dns.lookup;
dns.lookup = function(host, ...args) {
  if (!local(host)) throw new Error("DNS externo bloqueado en preproducción");
  return lookup.call(this, host, ...args);
};
`);
  return location;
}

function environment(run, guard, values) {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowedEnv.has(key.toUpperCase()))),
    TEMP: run, TMP: run, TMPDIR: run, NODE_ENV: "production", CI: "1", NO_COLOR: "1",
    NEXT_TELEMETRY_DISABLED: "1", CHECKPOINT_DISABLE: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1",
    npm_config_offline: "true", npm_config_audit: "false", npm_config_fund: "false",
    NODE_OPTIONS: '--max-old-space-size=6144 --require="' + guard.replaceAll("\\", "/") + '"',
    FINSER_CLAIMS_PREPRODUCTION: "1", FINSER_LOCAL_CLAIMS: "1", FINSER_LOCAL_CLAIMS_STORAGE: "postgres",
    FINSERPAY_INTERNAL_CRON: "0", ...values,
  };
}

function redact(value, env) {
  let output = String(value);
  for (const text of [env.DATABASE_URL, env.SESSION_SECRET,
    env.DATABASE_URL ? new URL(env.DATABASE_URL).password : undefined]) {
    if (text) output = output.replaceAll(text, "[redactado]");
  }
  return output;
}

function nodeStep(label, args, cwd, env, run, timeout = 600_000) {
  return new Promise((accept, reject) => {
    if (interrupted) return reject(new Error("Ensayo interrumpido"));
    console.log("Preproducción · " + label);
    const logPath = join(run, label.replace(/[^A-Za-z0-9_-]/g, "-") + ".log");
    const log = createWriteStream(logPath, { flags: "a" });
    const processChild = spawn(process.execPath, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    active = processChild;
    let tail = "";
    let last = Date.now();
    const capture = bytes => {
      const output = redact(bytes, env);
      log.write(output);
      tail = (tail + output).slice(-6500);
      if (/Compiled successfully|Collecting page data|Generating static pages|Creating an optimized|Finished TypeScript/i.test(output)) {
        if (Date.now() - last > 1000) {
          const line = output.split(/[\r\n]/).find(item => /compile|collecting|generating|creating|typescript/i.test(item));
          if (line) console.log(line.slice(0, 180));
          last = Date.now();
        }
      }
    };
    processChild.stdout.on("data", capture);
    processChild.stderr.on("data", capture);
    const timer = setTimeout(() => processChild.kill(), timeout);
    processChild.on("error", error => {
      clearTimeout(timer); log.end(); reject(error);
    });
    processChild.on("close", code => {
      clearTimeout(timer); active = null; log.end();
      if (code === 0 && !interrupted) accept();
      else reject(new Error(label + " falló (" + code + ").\n" + tail));
    });
  });
}

async function build({ run, candidate }) {
  for (const name of ["built.json", "result.json"]) {
    const path = join(run, name);
    if (existsSync(path)) await unlink(path);
  }
  const guard = await makeNetworkGuard(run);
  const env = environment(run, guard, {
    FINSER_LOCAL_CLAIMS_BATCH_ID: "PREPROD-RECLAMACIONES", FINSER_LOCAL_CLAIMS_ORIGIN: "http://127.0.0.1:31397",
    // Docker also builds without an application database. The build receives
    // a synthetic loopback URL; only the runtime gets the temporary database.
    DATABASE_URL: "postgresql://ensayo_abcd:build-only@127.0.0.1:31398/finser_claims_preprod_abcd",
    SESSION_SECRET: randomBytes(32).toString("hex"),
  });
  await nodeStep("prebuild-assets", ["scripts/prepare-pdfjs-assets.mjs"], candidate, env, run);
  await nodeStep("prisma-generate", ["node_modules/prisma/build/index.js", "generate"], candidate, env, run);
  await nodeStep("next-build", ["node_modules/next/dist/bin/next", "build"], candidate, env, run);
  await nodeStep("postbuild-worker", ["scripts/stamp-client-worker.mjs"], candidate, env, run);
  assert.ok(existsSync(join(candidate, ".next", "BUILD_ID")));
  await writeFile(join(run, "built.json"), JSON.stringify({ buildId: (await readFile(join(candidate, ".next", "BUILD_ID"), "utf8")).trim() }));
  console.log("Compilación de producción de Next.js aprobada");
}

async function standaloneRoot(candidate) {
  const top = join(candidate, ".next", "standalone");
  const candidates = [];
  async function walk(directory, depth = 0) {
    if (depth > 12) return;
    if (existsSync(join(directory, "server.js")) && existsSync(join(directory, ".next", "BUILD_ID"))) candidates.push(directory);
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (item.isDirectory() && !["node_modules", ".next", "public"].includes(item.name)) await walk(join(directory, item.name), depth + 1);
    }
  }
  await walk(top);
  assert.equal(candidates.length, 1);
  const app = candidates[0];
  await cp(join(candidate, "public"), join(app, "public"), { recursive: true });
  await cp(join(candidate, ".next", "static"), join(app, ".next", "static"), { recursive: true });
  await mkdir(join(app, "scripts"), { recursive: true });
  await copyFile(join(candidate, "scripts", "start-finserpay.mjs"), join(app, "scripts", "start-finserpay.mjs"));
  return app;
}

async function freePort() {
  return new Promise((accept, reject) => {
    const socket = createServer();
    socket.once("error", reject).listen(0, "127.0.0.1", () => {
      const port = socket.address().port;
      socket.close(error => error ? reject(error) : accept(port));
    });
  });
}

async function smoke({ run, candidate }) {
  assert.ok(existsSync(join(run, "built.json")));
  const buildMetadata = JSON.parse(await readFile(join(run, "built.json"), "utf8"));
  assert.equal((await readFile(join(candidate, ".next", "BUILD_ID"), "utf8")).trim(), buildMetadata.buildId);
  if (existsSync(join(run, "result.json"))) await unlink(join(run, "result.json"));
  const appRoot = await standaloneRoot(candidate);
  const guard = await makeNetworkGuard(run);
  const fixture = await createPreprodDatabase({ sourceRoot: candidate, runDir: run });
  let port;
  try { port = await freePort(); }
  catch (error) { await fixture.stop(); throw error; }
  const origin = "http://127.0.0.1:" + port;
  const env = environment(run, guard, {
    FINSER_LOCAL_CLAIMS_BATCH_ID: fixture.batchId, FINSER_LOCAL_CLAIMS_ORIGIN: origin,
    DATABASE_URL: fixture.databaseUrl, SESSION_SECRET: randomBytes(40).toString("hex"),
    HOSTNAME: "127.0.0.1", PORT: String(port),
  });
  let server = null, done = null, log = null;
  let tail = "";
  async function stopServer() {
    if (!server) return;
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await done;
    server = null; active = null; log?.end();
  }
  async function startServer() {
    log = createWriteStream(join(run, "standalone.log"), { flags: "a" });
    server = spawn(process.execPath, ["scripts/start-finserpay.mjs"], {
      cwd: appRoot, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    active = server;
    done = new Promise((resolve, reject) => { server.once("close", resolve); server.once("error", reject); });
    function capture(bytes) { const out = redact(bytes, env); log.write(out); tail = (tail + out).slice(-5500); }
    server.stdout.on("data", capture); server.stderr.on("data", capture);
    for (let n = 0; n < 100; n++) {
      if (server.exitCode !== null || server.signalCode !== null || interrupted) break;
      try {
        const result = await fetch(origin + "/api/health", { signal: AbortSignal.timeout(2000), redirect: "error" });
        if (result.ok && (await result.json()).ok === true) return;
      } catch { /* Local process is still starting. */ }
      await delay(800);
    }
    throw new Error("El servidor de producción aislado no respondió.\n" + tail);
  }
  try {
    await startServer();
    const checks = await runClaimsPreprodSmoke({ origin, fixture,
      restartServer: async () => { await stopServer(); await startServer(); } });
    const report = { ...JSON.parse(await readFile(join(run, "candidate.json"), "utf8")),
      ...buildMetadata,
      evaluatedAt: new Date().toISOString(), rights: fixture.rights, checks };
    await writeFile(join(run, "result.json"), JSON.stringify(report, null, 2));
    console.log("Preproducción integral aprobada · " + checks.length + " escenarios");
  } finally {
    try { await stopServer(); }
    finally { await fixture.stop(); }
  }
}

try {
  if (process.argv[2] === "--build-only") {
    const options = await prepareCandidate();
    console.log("Directorio de ensayo · " + options.run);
    await build(options);
  } else if (["--smoke", "--rebuild"].includes(process.argv[2]) && process.argv[3]) {
    const run = checkRunDir(resolve(process.argv[3]));
    const options = { run, candidate: join(run, "candidate") };
    if (process.argv[2] === "--smoke") await smoke(options);
    else await build(options);
  } else {
    const options = await prepareCandidate();
    console.log("Directorio de ensayo · " + options.run);
    await build(options);
    await smoke(options);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Ensayo interrumpido");
  process.exitCode = 1;
}
