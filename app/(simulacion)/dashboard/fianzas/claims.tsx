"use client";

import { useState } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Badge, Button, Card, EmptyState, Input, Select } from "@/app/_components/finser-ui";
import {
  claimEvidence, claimStatus, recordClaim, refusalReasons, startClaimBook,
  type ClaimAction, type ClaimBook, type ClaimEvent, type ClaimPosition,
} from "@/lib/fianzas-claims";
import { fianzaBlock, parseFianzaAmount, type FianzaCredit, type FianzaSnapshot } from "@/lib/fianzas-simulation";
import { dateLabel, Figure, money } from "./fianza-figures";
import layout from "./fianzas.module.css";
import styles from "./claims.module.css";

type Props = { snapshot: FianzaSnapshot; actorId: number };
type Kind = ClaimAction["kind"];
const actionLabels: Record<Kind, string> = {
  submit: "Radicación", recognize: "Reconocimiento", reject: "Rechazo",
  payment: "Pago del garante", recovery: "Recobro para el garante",
};
const response = { recognize: "Reconocer capital", reject: "Rechazar reclamación" };

function nextActions(p?: ClaimPosition): Kind[] {
  if (!p) return ["submit"];
  if (p.rejected) return [];
  if (!p.recognized) return ["recognize", "reject"];
  const kinds: Kind[] = [];
  if (p.paid < p.recognized) kinds.push("payment");
  if (p.recovered < p.paid) kinds.push("recovery");
  return kinds;
}

function describe(action: ClaimAction) {
  if (action.kind === "reject") return refusalReasons[action.reason];
  const amount = money(action.amount);
  if (action.kind !== "recovery") return amount;
  return amount + (action.channel === "agency" ? " · Cobro por mandato del garante" : " · Cobro directo del garante");
}

function ClaimForm({ snapshot, credit, actorId, book, onConfirm }: Props & {
  credit: FianzaCredit; book: ClaimBook; onConfirm: (event: ClaimEvent) => void;
}) {
  const p = book.positions.get(credit.id);
  const choices = nextActions(p);
  const [kind, setKind] = useState(choices[0]);
  const [reference, setReference] = useState("");
  const [evidence, setEvidence] = useState({ registration: false, acceptance: false, note: false, statement: false });
  const [reason, setReason] = useState<keyof typeof refusalReasons>("evidence");
  const [agency, setAgency] = useState(false);
  const [holderConfirmed, setHolder] = useState(false);
  const [mandateConfirmed, setMandate] = useState(false);
  const [input, setInput] = useState<string | null>(null);
  const [review, setReview] = useState<ClaimEvent | null>(null);
  const [error, setError] = useState("");

  if (!choices.length) return <p>{p?.rejected
    ? "El rechazo cierra el ensayo de este crédito. Su deuda permanece intacta."
    : "El recobro cubre lo pagado por el garante. El ensayo no libera el dispositivo ni cierra el crédito."}</p>;

  const max = !p ? credit.components!.capital : kind === "recognize" ? p.requested :
    kind === "payment" ? p.recognized - p.paid : p.paid - p.recovered;
  const value = input ?? Math.floor(max / 100) + "," + String(max % 100).padStart(2, "0");
  const amount = parseFianzaAmount(value);
  const invalid = kind !== "reject" && (!amount || amount > max);
  const ready = reference.trim() && !invalid &&
    (kind !== "submit" || Object.values(evidence).every(Boolean)) &&
    (kind !== "recovery" || (holderConfirmed && (!agency || mandateConfirmed)));

  function preview() {
    if (!ready) return;
    let action: ClaimAction;
    switch (kind) {
      case "submit": action = { kind, amount: amount!, evidence }; break;
      case "reject": action = { kind, reason }; break;
      case "recognize":
      case "payment": action = { kind, amount: amount! }; break;
      case "recovery": action = {
        kind, amount: amount!, holderConfirmed, channel: agency ? "agency" : "direct", mandateConfirmed,
      }; break;
    }
    const event = {
      action, actorId, creditId: credit.id, version: book.history.length, asOf: snapshot.asOf,
      at: new Date().toISOString(), reference: reference.trim().toUpperCase(),
    };
    try {
      recordClaim(snapshot, book, event);
      setReview(event);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo verificar el movimiento.");
    }
  }

  return <section className={styles.form}>
    {choices.length === 2 ? <label className={styles.label}>
      {p?.recognized ? "Próximo movimiento" : "Respuesta del garante"}
      <Select value={kind} onChange={e => { setKind(e.target.value as Kind); setInput(null); setError(""); }}>
        {choices.map(k => <option key={k} value={k}>
          {k === "recognize" || k === "reject" ? response[k] : actionLabels[k]}
        </option>)}
      </Select>
    </label> : <h3>{actionLabels[kind]}</h3>}
    {kind === "submit" && <fieldset className={styles.checks}>
      <legend>Soportes del expediente de prueba</legend>
      {(Object.keys(claimEvidence) as (keyof typeof claimEvidence)[]).map(key =>
        <label key={key}><input type="checkbox" checked={evidence[key]}
          onChange={e => setEvidence({ ...evidence, [key]: e.target.checked })} />{claimEvidence[key]}</label>)}
    </fieldset>}
    {kind === "reject" && <label className={styles.label}>Motivo del rechazo
      <Select value={reason} onChange={e => setReason(e.target.value as keyof typeof refusalReasons)}>
        {(Object.keys(refusalReasons) as (keyof typeof refusalReasons)[]).map(k =>
          <option key={k} value={k}>{refusalReasons[k]}</option>)}
      </Select>
    </label>}
    {kind === "recovery" && <>
      <label className={styles.label}>Quién recauda para el garante
        <Select value={agency ? "agency" : "direct"} onChange={e => {
          setAgency(e.target.value === "agency"); setHolder(false); setMandate(false);
        }}>
          <option value="direct">El garante directamente</option>
          <option value="agency">FINSER PAY por mandato</option>
        </Select>
      </label>
      <div className={styles.checks}>
        <label><input type="checkbox" checked={holderConfirmed} onChange={e => setHolder(e.target.checked)} />
          El garante acredita la titularidad del cobro</label>
        {agency && <label><input type="checkbox" checked={mandateConfirmed} onChange={e => setMandate(e.target.checked)} />
          El mandato autoriza a FINSER PAY a recaudar para el garante</label>}
      </div>
    </>}
    <label className={styles.label}>Referencia de prueba
      <Input autoComplete="off" maxLength={32} value={reference} placeholder="Ej. SIM-001"
        onChange={e => { setReference(e.target.value); setError(""); }} />
      <small>Usa un código ficticio único por movimiento, sin datos personales.</small>
    </label>
    {kind !== "reject" && <label className={styles.label}>Valor de prueba (COP)
      <Input aria-label="Valor de prueba (COP)" inputMode="decimal" autoComplete="off" maxLength={24} value={value}
        aria-invalid={invalid} onChange={e => { setInput(e.target.value); setError(""); }} />
      <small>Máximo de esta etapa · {money(max)}</small>
    </label>}
    {invalid && <p role="alert" className={layout.warning}>Ingresa un valor positivo dentro del máximo, con hasta dos decimales.</p>}
    {error && <p role="alert" className={layout.warning}>{error}</p>}
    <Button onClick={preview} disabled={!ready}>
      {kind === "submit" ? "Simular radicación" : kind === "payment" ? "Simular pago del garante"
        : kind === "recovery" ? "Simular recobro" : "Simular respuesta"}
    </Button>
    <ConfirmDialog open={!!review} title={actionLabels[kind] + " · Crédito " + credit.number}
      description="El movimiento quedará solo en este ensayo. No se enviarán solicitudes ni se modificará el fondo."
      confirmLabel="Confirmar ensayo" onCancel={() => setReview(null)} onConfirm={() => {
        if (review) onConfirm({ ...review, at: new Date().toISOString() });
        setReview(null);
      }}>
      {review && <section className={styles.summary}>
        <strong>{describe(review.action)}</strong>
        <p>Referencia {review.reference} · ID {review.creditId}</p>
      </section>}
    </ConfirmDialog>
  </section>;
}

export default function Claims({ snapshot, actorId }: Props) {
  const [book, setBook] = useState(() => startClaimBook(snapshot));
  const eligible = snapshot.credits.filter(c => !fianzaBlock(c));
  const [creditId, setCreditId] = useState(eligible[0]?.id);
  const [error, setError] = useState("");
  const credit = eligible.find(c => c.id === creditId);
  if (!credit || !credit.components) return <EmptyState title="Sin créditos para ensayar reclamaciones"
    description="Se necesita un crédito en mora que supere los controles del simulador." />;
  const p = book.positions.get(credit.id);
  const events = book.history.filter(row => row.creditId === credit.id);

  function confirm(event: ClaimEvent) {
    try {
      setBook(recordClaim(snapshot, book, event));
      setError("");
    } catch {
      setError("No se pudo validar el movimiento. Revisa el corte y la secuencia de la reclamación.");
    }
  }

  return <Card className={layout.panel}>
    <div className={layout.between}>
      <h2>Reclamación ante un garante externo</h2>
      <Badge tone="warning">Ensayo independiente</Badge>
    </div>
    <p>Prueba la reclamación de capital y el recobro a favor del garante. Confirma la cobertura y la titularidad
      con el convenio vigente. Este ensayo no mueve el fondo propio ni modifica el recaudo, el crédito o su certificación.</p>
    <div className={layout.review}>
      <section className={styles.sheet}>
        <label className={styles.label}>Crédito del expediente
          <Select aria-label="Crédito del expediente" value={credit.id}
            onChange={e => { setCreditId(Number(e.target.value)); setError(""); }}>
            {eligible.map(c => <option key={c.id} value={c.id}>
              {c.number} · ID {c.id} · {claimStatus(book.positions.get(c.id))}
            </option>)}
          </Select>
        </label>
        <div className={layout.between} role="status">
          <Badge>{claimStatus(p)}</Badge>
          <span>{book.positions.size === 1 ? "1 expediente" : book.positions.size + " expedientes"} en memoria</span>
        </div>
        <dl className={layout.figures}>
          <Figure label="Capital del crédito" value={credit.components.capital} />
          <Figure label="Reclamado" value={p?.requested ?? 0} />
          <Figure label="Reconocido por el garante" value={p?.recognized ?? 0} />
          <Figure label="Pagado por el garante" value={p?.paid ?? 0} />
          <Figure label="Pago pendiente del garante" value={p ? p.recognized - p.paid : 0} highlight />
          <Figure label="Recobrado para el garante" value={p?.recovered ?? 0} />
          <Figure label="Por recobrar para el garante" value={p ? p.paid - p.recovered : 0} highlight />
        </dl>
        {!!p?.recognized && p.recognized < p.requested && <p>Capital reclamado sin reconocer · {money(p.requested - p.recognized)}.
          El ensayo no aplica condonaciones.</p>}
      </section>
      <ClaimForm key={credit.id + "-" + book.history.length} credit={credit} actorId={actorId}
        snapshot={snapshot} book={book} onConfirm={confirm} />
    </div>
    {error && <p role="alert" className={layout.warning}>{error}</p>}
    {events.length > 0 && <details className={layout.event}>
      <summary>Movimientos del expediente · {events.length}</summary>
      <ol className={styles.history}>
        {events.map(e => <li key={e.reference}>
          <strong>{actionLabels[e.action.kind]} · {describe(e.action)}</strong>
          <p>{e.reference} · Administrador {e.actorId} · {dateLabel(e.at)} Bogotá</p>
          <p>{claimStatus(e.before.requested ? e.before : undefined)} → {claimStatus(e.after)}</p>
          {e.action.kind === "submit" && <p>Soportes marcados · {Object.values(claimEvidence).join(", ")}</p>}
          {e.action.kind === "payment" && <p>Pago pendiente del garante · {money(e.before.recognized - e.before.paid)}
            {" → "}{money(e.after.recognized - e.after.paid)}</p>}
          {e.action.kind === "recovery" && <p>Por recobrar para el garante · {money(e.before.paid - e.before.recovered)}
            {" → "}{money(e.after.paid - e.after.recovered)}</p>}
        </li>)}
      </ol>
    </details>}
  </Card>;
}
