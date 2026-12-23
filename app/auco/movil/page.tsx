"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import AucoFrame, { parseAucoFrame } from "@/app/_components/auco-frame";
import { Badge, Button, Card } from "@/app/_components/finser-ui";
import FinserBrand from "@/app/_components/finser-brand";

type Frame = ReturnType<typeof parseAucoFrame>;
type Step = "opening" | "start" | "resume" | "signed" | "closed";
type Mode = "start" | "resume" | Frame["kind"];

const invalid = "El acceso venció o ya se usó. Pide al asesor un nuevo enlace o QR.";
const retry = "Aún no pudimos confirmar el resultado. Vuelve a consultar desde este navegador.";
const waiting = "AUCO aún está procesando el resultado. Puedes consultarlo sin volver a escanear el QR.";

export default function AucoMobile() {
  const token = useRef<string | null>(null);
  const pending = useRef(false);
  const cancelled = useRef(false);
  const [step, setStep] = useState<Step>("opening");
  const [accepted, setAccepted] = useState(false);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    cancelled.current = false;
    if (token.current === null) {
      const raw = location.hash.slice(1);
      const validOrigin = location.origin === "https://finserpay.com" && !location.search;
      history.replaceState(history.state, "", location.pathname);
      token.current = validOrigin && /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : "";
      // Reload can resume an already redeemed grant via the HttpOnly cookie.
      const resume = validOrigin && !raw &&
        (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";
      void Promise.resolve().then(() => {
        if (cancelled.current) return;
        if (token.current) {
          setStep("start");
        } else {
          setStep(resume ? "resume" : "closed");
          setMessage(resume ? "Retoma tu solicitud en este navegador." : invalid);
        }
      });
    }
    return () => { cancelled.current = true; };
  }, []);

  const exchange = useCallback(async (mode: Mode) => {
    if (pending.current || cancelled.current || (mode === "start" && (!token.current || !accepted))) return;
    pending.current = true;
    const first = token.current;
    token.current = "";
    setBusy(true);
    setStep("resume");
    setMessage(mode === "face" ? "Confirmando la validación facial para mostrarte el folio…"
      : mode === "sign" ? "Verificando el folio firmado y su certificado…" : "Consultando tu solicitud…");
    try {
      for (let attempt = 0; attempt < 15; attempt++) {
        if (attempt) await new Promise(resolve => window.setTimeout(resolve, 5000));
        if (cancelled.current) return;
        // Never replay a spent ticket. Only the first explicit tap can redeem it.
        const body = mode === "start" && attempt === 0 ? { token: first } : { action: "continue" };
        const response = await fetch("/api/auco/movil", {
          method: "POST", mode: "same-origin", credentials: "same-origin", cache: "no-store", redirect: "error",
          referrerPolicy: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body), signal: AbortSignal.timeout(90000),
        });
        if (cancelled.current) return;
        if ([401, 403, 404, 410].includes(response.status)) {
          setStep("closed");
          setMessage(invalid);
          return;
        }
        if (response.status === 409) {
          const conflict = await response.json().catch(() => null);
          if (cancelled.current) return;
          if (conflict?.code === "AUCO_WITHDRAWAL_PENDING") {
            setStep("closed");
            setMessage("Tu solicitud está pausada. Comunícate con tu asesor.");
            return;
          }
          if (mode !== "start" && attempt < 2) continue;
        }
        if (!response.ok) throw Error("AUCO_STATUS");
        const result = await response.json();
        if (cancelled.current) return;
        if (result.state === "SIGNED" && result.integrity === "VERIFIED" && !result.frame && !result.verifying) {
          setStep("signed");
          setMessage("Verificamos la firma de las seis páginas y el certificado del folio. Ya puedes cerrar esta ventana.");
          return;
        }
        if (["BLOCKED", "REVIEW"].includes(result.state) || result.integrity === "REVIEW") {
          setStep("closed");
          setMessage("El asesor debe revisar tu solicitud. No repitas la validación ni la firma.");
          return;
        }
        if (result.state === "SIGN_PENDING" && (result.verifying === true || mode === "sign")) {
          setMessage("Estamos comprobando la firma con AUCO. No necesitas volver a firmar.");
          continue;
        }
        if (["FACE_APPROVED", "SIGN_RESERVED"].includes(result.state)) {
          setMessage("Preparando el folio para que lo revises antes de firmar…");
          continue;
        }
        if (result.state === "FACE_RESERVED") continue;
        const next = parseAucoFrame(result.frame);
        if (result.state !== (next.kind === "face" ? "FACE_PENDING" : "SIGN_PENDING") ||
            (mode === "sign" && next.kind === "face")) throw Error("AUCO_ORDER");
        if (next.kind === mode) continue;
        setMessage("");
        setFrame(next);
        return;
      }
      setMessage(waiting);
    } catch {
      if (!cancelled.current) setMessage(retry);
    } finally {
      pending.current = false;
      if (!cancelled.current) setBusy(false);
    }
  }, [accepted]);

  const close = useCallback((reason: string, returned?: Frame["kind"]) => {
    setFrame(null);
    if (returned) void exchange(returned);
    else setMessage(reason || "Puedes retomar el proceso en este celular sin volver a escanear el QR.");
  }, [exchange]);

  return (
    <main className="grid min-h-dvh place-items-center bg-[var(--fp-bg)] p-4">
      <Card className="flex w-full max-w-md flex-col items-start gap-5 p-6 text-[var(--fp-graphite)]">
        <FinserBrand compact wordmarkOnly accentPay showTagline={false} />
        {step === "signed" && <Badge tone="positive"><CheckCircle2 aria-hidden="true" size={16} />Firma verificada</Badge>}
        <h1 className="text-2xl font-semibold">{step === "signed" ? "Proceso completado" : "Identidad y firma"}</h1>
        <p role="status" aria-live="polite" className="leading-6 text-[var(--fp-muted)]">
          {message || (step === "start"
            ? "Ten a mano tu cédula. Después de validar tu identidad, podrás revisar las seis páginas del folio y decidir si lo firmas."
            : "Abriendo tu solicitud…")}
        </p>
        {step === "start" && (
          <label className="flex cursor-pointer items-start gap-3 text-sm leading-6">
            <input type="checkbox" className="mt-1 h-5 w-5 shrink-0 accent-[var(--fp-graphite)]"
              checked={accepted} onChange={event => setAccepted(event.currentTarget.checked)} />
            <span>Autorizo a FINSER PAY y AUCO a usar las fotos de mi cédula y mi rostro para validar mi identidad.
              Si decido firmar, autorizo una segunda selfie para el certificado de firma.</span>
          </label>
        )}
        {(step === "start" || step === "resume") && !frame && (
          <Button className="w-full" disabled={busy || (step === "start" && !accepted)} onClick={() => exchange(step)}>
            {busy ? "Comprobando…" : step === "start" ? "Continuar con AUCO" : "Consultar y continuar"}
          </Button>
        )}
      </Card>
      {frame && <AucoFrame frame={frame} onClose={close} />}
    </main>
  );
}
