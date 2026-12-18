"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button, LoadingState } from "./finser-ui";

type Frame =
  | { kind: "face"; code: string; publicKey: string }
  | { kind: "sign"; code: string };

// The server must authorize this exact session before returning an SDK credential.
// Only the face SDK uses a public key. A signing frame receives the participant code alone.
export function parseAucoFrame(value: unknown): Frame {
  if (value && typeof value === "object" && !Array.isArray(value) &&
      "kind" in value && "code" in value && typeof value.code === "string") {
    if (value.kind === "face" && /^[A-Za-z0-9_-]{16}$/.test(value.code) &&
        "publicKey" in value && typeof value.publicKey === "string" &&
        /^puk_[A-Za-z0-9_-]{32}$/.test(value.publicKey) && Object.keys(value).length === 3) {
      return { kind: "face", code: value.code, publicKey: value.publicKey };
    }
    if (value.kind === "sign" && /^[A-Za-z0-9_-]{12}$/.test(value.code) &&
        Object.keys(value).length === 2) {
      return { kind: "sign", code: value.code };
    }
  }
  throw Error("AUCO_FRAME");
}

export default function AucoFrame({ frame, onClose }: {
  frame: Frame;
  onClose: (message: string, returned?: Frame["kind"]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const provider = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = useState(true);
  const origin = frame.kind === "face" ? "https://veriface.auco.ai" : "https://sign.auco.ai";
  const title = frame.kind === "face" ? "Validación facial" : "Firma del folio";

  useEffect(() => {
    const modal = dialog.current!;
    const iframe = provider.current!;
    modal.showModal();
    let closed = false;
    let ready = false;
    const close = (message: string, returned = false) => {
      if (closed) return;
      closed = true;
      onClose(message, returned ? frame.kind : undefined);
    };
    const timeout = window.setTimeout(() => close("AUCO tardó en abrir. Vuelve a consultar tu solicitud."), 40000);
    const receive = (event: MessageEvent) => {
      if (closed || event.origin !== origin || !iframe.contentWindow ||
          event.source !== iframe.contentWindow || !event.data || typeof event.data !== "object") return;
      const { type } = event.data;
      if (event.data.ready === true) {
        ready = true;
        window.clearTimeout(timeout);
        setLoading(false);
        iframe.contentWindow.postMessage({
          language: "es",
          document: frame.code,
          sdkParentURL: location.origin + location.pathname,
          uxOptions: { primaryColor: "#151a21", alternateColor: "#7ca613" },
          ...(frame.kind === "face" ? { keyPublic: frame.publicKey } : { signFlow: "document" }),
        }, origin);
      } else if (type === "SDK-PAY" || (typeof type === "string" && type.toLowerCase().includes("token"))) {
        close("AUCO pidió otra autorización. Avísale al asesor.");
      } else if (ready && (type === "SDK-FINISH" || type === "SDK-CLOSE" || type === "SDK-BACK")) {
        // Ignore redirects, similarity, status and any claimed acceptance. Reconcile on the server.
        close("", type !== "SDK-BACK");
      }
    };
    window.addEventListener("message", receive);
    iframe.src = origin + "/?id=" + new Date().toISOString().replaceAll(":", "-");
    return () => {
      closed = true;
      window.clearTimeout(timeout);
      window.removeEventListener("message", receive);
      modal.close();
    };
  }, [frame, onClose, origin]);

  return (
    <dialog ref={dialog} aria-label={title} aria-describedby={frame.kind === "sign" ? "auco-photo" : undefined}
      onCancel={event => { event.preventDefault(); onClose(""); }}
      className="m-auto h-dvh max-h-dvh w-screen max-w-none bg-[var(--fp-surface)] p-0 text-[var(--fp-graphite)]">
      <div className="flex h-full flex-col">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fp-border)] p-3 sm:px-6">
          <strong>{title}</strong>
          <Button variant="ghost" onClick={() => onClose("")}><X aria-hidden="true" size={18} />Cerrar</Button>
          {frame.kind === "sign" && (
            <p id="auco-photo" className="w-full text-sm text-[var(--fp-muted)]">
              AUCO te pedirá otra selfie para el certificado de firma.
            </p>
          )}
        </header>
        {loading && <LoadingState label="Abriendo AUCO…" />}
        <iframe ref={provider} className="min-h-0 w-full flex-1 border-0" title={title}
          sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"
          referrerPolicy="no-referrer" allow={`camera ${origin}; fullscreen ${origin}`} />
      </div>
    </dialog>
  );
}
