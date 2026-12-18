import type { NextConfig } from "next";
import { networkInterfaces } from "node:os";

function resolveAllowedDevOrigins() {
  const allowed = new Set<string>([
    "localhost",
    "127.0.0.1",
  ]);

  const interfaces = networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    for (const item of entries || []) {
      if (item.family === "IPv4" && !item.internal) {
        allowed.add(item.address);
      }
    }
  }

  return [...allowed];
}

const nextConfig: NextConfig = {
  output: "standalone",
  allowedDevOrigins: resolveAllowedDevOrigins(),
  serverExternalPackages: ["ssh2-sftp-client", "ssh2", "pdfkit", "pdfjs-dist", "playwright", "playwright-core"],
  async headers() {
    const noStoreHeaders = [
      {
        key: "Cache-Control",
        value: "no-cache, no-store, must-revalidate",
      },
    ];

    return [
      {
        source: "/dashboard/notifications-sw.js",
        headers: [...noStoreHeaders, {key:"Content-Type",value:"application/javascript; charset=utf-8"}, {key:"X-Content-Type-Options",value:"nosniff"}],
      },
      {
        source: "/dashboard/manifest.webmanifest",
        headers: noStoreHeaders,
      },
      {
        source: "/sw.js",
        headers: noStoreHeaders,
      },
      {
        source: "/clientes/:path*",
        headers: noStoreHeaders,
      },
      {
        source: "/acceso-aprobaciones",
        headers: [
          ...noStoreHeaders,
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/auco/movil",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Permissions-Policy", value: 'camera=(self "https://veriface.auco.ai" "https://sign.auco.ai"), microphone=(), geolocation=()' },
          { key: "Content-Security-Policy", value: "default-src 'self'; frame-src https://veriface.auco.ai https://sign.auco.ai; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; form-action 'self'; img-src 'self' data: blob:; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:" },
        ],
      },
      {
        source: "/atencion-captura",
        headers: [
          ...noStoreHeaders,
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          { key: "Content-Security-Policy", value: "default-src 'self'; base-uri 'none'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'" },
        ],
      },
      {
        source: "/enrolamiento-iphone",
        headers: [
          ...noStoreHeaders,
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy",
            value:
              "default-src 'self'; base-uri 'none'; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data: blob:; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
          },
        ],
      },
    ];
  },
  experimental: {
    proxyClientMaxBodySize: "80mb",
  },
};

export default nextConfig;
