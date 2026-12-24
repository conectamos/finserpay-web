import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const [serviceWorker, pwaRegister, nextConfig] = await Promise.all([
  readFile(path.join(projectRoot, "public/sw.js"), "utf8"),
  readFile(path.join(projectRoot, "app/_components/pwa-register.tsx"), "utf8"),
  readFile(path.join(projectRoot, "next.config.ts"), "utf8"),
]);

test("el service worker no conserva HTML ni navegaciones del portal", () => {
  const staticAssets = serviceWorker.match(
    /const STATIC_ASSETS = \[([\s\S]*?)\];/
  )?.[1];

  assert.ok(staticAssets, "Debe existir la lista de recursos estaticos");
  assert.doesNotMatch(staticAssets, /["']\/clientes["']/);
  assert.doesNotMatch(serviceWorker, /cache\.put\(["']\/clientes["']/);
  assert.doesNotMatch(serviceWorker, /request\.mode\s*===\s*["']navigate["']/);
  assert.match(serviceWorker, /finserpay-client-/);
  assert.match(
    serviceWorker,
    /CACHE_NAME\s*=\s*`\$\{CACHE_PREFIX\}v8-\$\{STATIC_ASSET_REVISION\}`/,
    "El cache de iconos tiene una identidad independiente del BUILD_ID"
  );
});

const icons = [
  "/icons/finserpay-client-192.png",
  "/icons/finserpay-client-512.png",
  "/icons/finserpay-client-maskable-512.png",
];

function workerFixture(storedCaches = new Map(), revision = "dev") {
  const requested = [];
  const callbacks = new Map();
  let active;
  runInNewContext(serviceWorker.replace('const STATIC_ASSET_REVISION = "dev";', `const STATIC_ASSET_REVISION = "${revision}";`), {
    self: {
      addEventListener: (name, callback) => callbacks.set(name, callback),
      skipWaiting() {},
      clients: { claim: async () => {} },
      location: { origin: "https://finserpay.test" },
    },
    URL,
    caches: {
      keys: async () => [...storedCaches.keys()],
      delete: async (name) => storedCaches.delete(name),
      open: async (name) => {
        let entries = storedCaches.get(name);
        if (!entries) {
          entries = new Map();
          storedCaches.set(name, entries);
        }
        active = name;
        return {
          match: async (key) => entries.get(key),
          addAll: async (files) => {
            for (const file of files) {
              requested.push(file);
              entries.set(file, { ok: true });
            }
          },
        };
      },
    },
  });
  return {
    requested,
    get cacheName() { return active; },
    async event(name) {
      let complete;
      callbacks.get(name)({ waitUntil: (promise) => { complete = promise; } });
      await complete;
    },
    intercept(url) {
      let intercepted = false;
      callbacks.get("fetch")({
        request: { method: "GET", url },
        respondWith() { intercepted = true; },
      });
      return intercepted;
    },
  };
}

test("un despliegue con los mismos iconos usa la caché existente y solo repone recursos faltantes", async () => {
  const stored = new Map();
  const first = workerFixture(stored);
  await first.event("install");
  assert.deepEqual(first.requested, icons);

  const next = workerFixture(stored);
  await next.event("install");
  assert.equal(next.cacheName, first.cacheName);
  assert.deepEqual(next.requested, []);

  stored.get(next.cacheName).delete(icons[1]);
  const partial = workerFixture(stored);
  await partial.event("install");
  assert.deepEqual(partial.requested, [icons[1]]);
});

test("cambiar iconos instala la caché nueva y no intercepta datos ni navegación del panel", async () => {
  const stored = new Map([["unrelated-cache", new Map()]]);
  const first = workerFixture(stored, "first");
  await first.event("install");
  const next = workerFixture(stored, "second");
  await next.event("install");
  assert.deepEqual(next.requested, icons);
  await next.event("activate");
  assert.equal(stored.has(first.cacheName), false);
  assert.equal(stored.has(next.cacheName), true);
  assert.equal(stored.has("unrelated-cache"), true);
  for (const pathname of ["/dashboard", "/clientes", "/api/creditos", "/_next/static/file.js"]) {
    assert.equal(next.intercept(`https://finserpay.test${pathname}`), false);
  }
});

test("el registro busca actualizaciones y recarga al cambiar de version", () => {
  assert.match(pwaRegister, /updateViaCache:\s*["']none["']/);
  assert.match(pwaRegister, /\.update\(\)/);
  assert.match(pwaRegister, /["']controllerchange["']/);
  assert.match(pwaRegister, /window\.location\.reload\(\)/);
});

test("el worker y el portal se sirven sin cache de HTML", () => {
  assert.match(nextConfig, /source:\s*["']\/sw\.js["']/);
  assert.match(nextConfig, /source:\s*["']\/clientes\/:path\*["']/);
  assert.match(nextConfig, /no-cache, no-store, must-revalidate/);
});
