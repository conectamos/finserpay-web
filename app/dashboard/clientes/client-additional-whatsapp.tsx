"use client";

import { useId, useState, type FormEvent } from "react";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { Button, Input } from "@/app/_components/finser-ui";
import { normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";

type Grant = { id: string; phone: string; grantedAt: string; revokedAt: string | null; usable: boolean; canExtend: boolean };
type Props = { creditId: number; folio: string; clientName: string; primaryPhone: string | null };
const date = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" });

export default function ClientAdditionalWhatsApp({ creditId, folio, clientName, primaryPhone }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<Grant[] | null>(null);
  const [phone, setPhone] = useState("");
  const [evidence, setEvidence] = useState("");
  const [approved, setApproved] = useState(false);
  const [canExtend, setCanExtend] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = `/api/clientes/creditos/${creditId}/whatsapp-adicional`;
  const active = events?.find(grant => !grant.revokedAt);

  async function read() {
    const response = await fetch(endpoint, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.events)) throw Error(data.error || "No pudimos consultar el registro.");
    setEvents(data.events);
  }

  async function refresh() {
    setBusy(true); setError(""); setEvents(null);
    try { await read(); }
    catch (err) { setError(err instanceof Error ? err.message : "No pudimos consultar el registro."); }
    finally { setBusy(false); }
  }

  function start() {
    setOpen(true); setPhone(""); setEvidence(""); setApproved(false); setCanExtend(false); setNotice("");
    void refresh();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !events) return;
    const local = normalizeCreditContactPhoneInput(phone);
    const support = evidence.trim();
    if (!active && (!/^3\d{9}$/.test(local) || !/^[+\d ().-]+$/.test(phone) || local === normalizeCreditContactPhoneInput(primaryPhone))) {
      setError("Ingresa un celular colombiano diferente del principal."); return;
    }
    if (!active && (!approved || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,119}$/.test(support))) {
      setError("Confirma la autorización e ingresa la referencia del soporte."); return;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await fetch(endpoint, {
        method: active ? "DELETE" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(active ? { grantId: active.id } : { phone: local, evidenceRef: support, holderAuthorizationConfirmed: approved, canExtend }),
      });
      const data = await result.json();
      if (!result.ok || !data.id) throw Error(data.error || "No se pudo confirmar el cambio.");
      setNotice(active ? "Autorización revocada." : "WhatsApp adicional autorizado.");
      setPhone(""); setEvidence(""); setApproved(false); setCanExtend(false);
      await read();
    } catch (err) {
      setEvents(null);
      setError(err instanceof Error ? err.message : "Consulta el estado antes de volver a intentarlo.");
    } finally { setBusy(false); }
  }

  return <>
    <Button variant="ghost" onClick={start}>WhatsApp adicional</Button>
    <FinserSidePanel open={open} title="WhatsApp adicional" busy={busy} onClose={() => setOpen(false)}>
      <div className="space-y-5">
        <div>
          <p className="font-semibold text-[var(--fp-graphite)]">{clientName}</p>
          <p>Crédito {folio}</p>
          <p className="text-sm text-[var(--fp-muted)]">Celular principal {primaryPhone || "sin registrar"}</p>
        </div>
        {notice && <p role="status">{notice}</p>}
        {error && <p className="text-[var(--fp-danger)]" role="alert">{error}</p>}
        {!events && (busy ? <p role="status">Consultando autorización…</p> : <Button variant="secondary" onClick={() => void refresh()}>Consultar estado</Button>)}
        {events && <form onSubmit={submit} className="space-y-4">
          <p className="text-sm">El WhatsApp adicional podrá consultar fechas de pago, saldo y valor para liquidar este crédito. Los recibos se entregan al WhatsApp principal.</p>
          {active ? <>
            <p><strong>{active.usable ? "WhatsApp autorizado" : "Requiere revalidación"}</strong><br />+{active.phone}<br /><small>Registrado el {date.format(new Date(active.grantedAt))}</small></p>
            {!active.usable && <p className="text-sm">Esta autorización ya no permite consultas. Revócala antes de registrar una nueva.</p>}
            {active.usable && <p className="text-sm">{active.canExtend ? "También puede solicitar prórrogas de hasta dos días desde el vencimiento, según la elegibilidad del crédito." : "Autorizado solo para consultas."}</p>}
            <Button type="submit" variant="danger" disabled={busy}>Revocar autorización</Button>
          </> : <>
            <label htmlFor={id+"-phone"} className="block font-semibold">Número adicional</label>
            <Input id={id+"-phone"} type="tel" autoComplete="off" value={phone} onChange={e=>setPhone(e.target.value)} required maxLength={24} disabled={busy} />
            <label htmlFor={id+"-support"} className="block font-semibold">Referencia del soporte de autorización</label>
            <Input id={id+"-support"} autoComplete="off" maxLength={120} value={evidence} onChange={e=>setEvidence(e.target.value)} required disabled={busy} />
            <small>Ingresa el identificador del soporte que verificaste en el expediente.</small>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" required checked={approved} onChange={e=>setApproved(e.target.checked)} disabled={busy} />
              Verifiqué que el titular autorizó a este número para consultar las fechas, el saldo y la liquidación de este crédito.
            </label>
            <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={canExtend} onChange={e=>setCanExtend(e.target.checked)} disabled={busy} />
              El titular también autorizó expresamente a este número para gestionar prórrogas de hasta dos días desde el vencimiento.
            </label>
            <Button type="submit" disabled={busy || !approved}>Autorizar WhatsApp adicional</Button>
          </>}
        </form>}
        {!!events?.some(grant => grant.revokedAt) && <details>
          <summary>Autorizaciones revocadas</summary>
          <ul className="mt-2 space-y-2 text-sm">{events.filter(grant=>grant.revokedAt).map(grant =>
            <li key={grant.id}>Terminación {grant.phone.slice(-4)} · revocada el {date.format(new Date(grant.revokedAt!))}</li>)}</ul>
        </details>}
      </div>
    </FinserSidePanel>
  </>;
}
