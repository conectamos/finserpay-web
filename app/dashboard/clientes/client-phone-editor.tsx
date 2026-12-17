"use client";

import { Pencil } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { Button, Input } from "@/app/_components/finser-ui";
import { isValidCreditContactPhone, normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";

type Props = {
  creditId: number;
  clientName: string;
  currentPhone: string | null;
  onPhoneConfirmed: (phone: string | null, creditIds: number[]) => void;
};

type PhoneResponse = {
  phone?: string;
  creditIds?: number[];
  error?: string;
  code?: string;
};

export default function ClientPhoneEditor({ creditId, clientName, currentPhone, onPhoneConfirmed }: Props) {
  const fieldId = useId();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState("");
  const [expectedPhone, setExpectedPhone] = useState(currentPhone);
  const [request, setRequest] = useState<"saving" | "reading" | null>(null);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function startEditing() {
    setPhone(currentPhone ?? "");
    setExpectedPhone(currentPhone);
    setConflict(false);
    setError("");
    setMessage("");
    setOpen(true);
  }

  async function refreshPhone() {
    if (request) return;
    setRequest("reading");
    setError("");
    try {
      const response = await fetch(`/api/creditos?id=${creditId}&take=1`, { cache: "no-store" });
      const data = await response.json() as { items?: Array<{ id: number; clienteTelefono: string | null }> };
      const credit = data.items?.find((item) => item.id === creditId);
      if (!response.ok || !credit) {
        setError("No pudimos consultar el teléfono actual. Inténtalo de nuevo.");
        return;
      }
      setExpectedPhone(credit.clienteTelefono);
      onPhoneConfirmed(credit.clienteTelefono, [credit.id]);
      setConflict(false);
    } catch {
      setError("No pudimos consultar el teléfono actual. Inténtalo de nuevo.");
    } finally {
      setRequest(null);
    }
  }

  async function savePhone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request || conflict) return;

    const normalized = normalizeCreditContactPhoneInput(phone);
    if (!isValidCreditContactPhone(normalized) || !normalized.startsWith("3")) {
      setError("Ingresa un celular colombiano de 10 dígitos que empiece por 3.");
      return;
    }
    if (normalized === normalizeCreditContactPhoneInput(expectedPhone)) {
      setError("Ingresa un teléfono diferente al actual.");
      return;
    }

    setRequest("saving");
    setError("");
    try {
      const response = await fetch(`/api/clientes/creditos/${creditId}/telefono`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: normalized, expectedPhone }),
      });
      const data = await response.json().catch(() => null) as PhoneResponse | null;
      if (response.status === 409 && data?.code === "PHONE_CHANGED") {
        setConflict(true);
        setError(data?.error || "El teléfono cambió durante la edición. Consulta el número actual antes de guardar.");
        return;
      }
      if (!response.ok || typeof data?.phone !== "string" || !Array.isArray(data.creditIds)) {
        setError(data?.error || "No pudimos guardar el teléfono.");
        return;
      }
      onPhoneConfirmed(data.phone, data.creditIds);
      setOpen(false);
      setMessage("Teléfono actualizado.");
    } catch {
      setError("No pudimos guardar el teléfono. Inténtalo de nuevo.");
    } finally {
      setRequest(null);
    }
  }

  return (
    <>
      <Button variant="ghost" onClick={startEditing}>
        <Pencil className="h-4 w-4" aria-hidden="true" />
        Editar teléfono
      </Button>
      <span className={message ? "text-sm text-[var(--fp-client-green)]" : "sr-only"} role="status">{message}</span>
      <FinserSidePanel open={open} title="Editar teléfono" busy={request !== null} onClose={() => setOpen(false)}>
        <form className="space-y-6" noValidate onSubmit={savePhone}>
          <div>
            <p className="font-semibold text-[var(--fp-graphite)]">{clientName}</p>
            <p className="mt-1 text-sm text-[var(--fp-muted)]" aria-live="polite">
              Teléfono actual {expectedPhone || "sin registrar"}
            </p>
          </div>
          <div>
            <label className="mb-2 block text-sm font-semibold" htmlFor={fieldId}>Nuevo teléfono</label>
            <Input
              id={fieldId}
              type="tel"
              autoComplete="off"
              maxLength={30}
              required
              value={phone}
              disabled={request !== null}
              onChange={(event) => { setPhone(event.target.value); if (!conflict) setError(""); }}
            />
          </div>
          {error && <p className="text-sm text-[var(--fp-danger)]" role="alert">{error}</p>}
          <div className="flex flex-wrap gap-2">
            {conflict ? (
              <Button disabled={request !== null} onClick={() => void refreshPhone()}>
                {request === "reading" ? "Consultando…" : "Consultar teléfono actual"}
              </Button>
            ) : (
              <Button type="submit" disabled={request !== null}>
                {request === "saving" ? "Guardando…" : "Guardar teléfono"}
              </Button>
            )}
            <Button variant="secondary" disabled={request !== null} onClick={() => setOpen(false)}>Cancelar</Button>
          </div>
        </form>
      </FinserSidePanel>
    </>
  );
}
