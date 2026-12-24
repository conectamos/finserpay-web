"use client";

import { useState } from "react";
import { Download, LockKeyhole } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Badge, Button, Card, Input, ProgressBar, Select } from "@/app/_components/finser-ui";
import { parseFianzaAmount } from "@/lib/fianzas-simulation";
import {
  approveCertification, assessCertification, certificationReport, evidenceLabels, prepareCertification,
  validEvidenceCode, type CertificationCut, type CertificationDraft, type LocalReview,
} from "@/lib/fianzas-certification";
import { dateLabel, Figure, money } from "./fianza-figures";
import common from "./fianzas.module.css";
import styles from "./certification.module.css";

const empty: CertificationDraft = { ownership: "PENDIENTE", amount: null, supportDate: "", references: {} };

export default function Certification(cut: CertificationCut) {
  try {
    assessCertification(cut, empty);
  } catch {
    return <Card className={common.panel}><p role="alert" className={common.warning}>
      El corte está incompleto o no concilia. La revisión está bloqueada.
    </p></Card>;
  }
  const { actorId, asOf, historical, held, estimated, base } = cut;
  return <Review key={[actorId, asOf, historical, held, estimated, base].join("/")} cut={cut} />;
}

function Review({ cut }: { cut: CertificationCut }) {
  const [draft, setDraft] = useState(empty);
  const [amount, setAmount] = useState("");
  const [saved, setRecord] = useState<LocalReview | null>(null);
  const stale = !!saved && saved.review.cut.revision !== (cut.revision ?? 0);
  const record = stale ? null : saved;
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const assessment = assessCertification(cut, draft);
  const { required, missing, issues, difference } = assessment;
  const complete = required.length - missing.length;
  const approved = record?.events.length === 2;
  const invalid = !!amount && draft.amount === null;
  const dateMismatch = !!draft.supportDate && draft.supportDate !== assessment.date;

  function update(change: Partial<CertificationDraft>) {
    if (saved) setChanged(true);
    setConfirm(false);
    setRecord(null);
    setError("");
    setDraft({ ...draft, ...change });
  }

  function prepare() {
    try {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      setRecord(prepareCertification(cut, draft, id, new Date().toISOString()));
      setError("");
      setChanged(false);
    } catch {
      setError("No se pudo preparar la revisión. Comprueba el corte y los soportes.");
    }
  }

  function approve() {
    if (!record || !confirm || approved) return;
    setConfirm(false);
    try {
      setRecord(approveCertification(cut, draft, record, new Date().toISOString()));
      setError("");
    } catch {
      setRecord(null);
      setError("No se pudo comprobar la preparación. Revisa los datos y repite el proceso.");
    }
  }

  function download() {
    try {
      const report = certificationReport(cut, draft, record);
      const data = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(data);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "revision-simulada-fianzas-" + assessment.date + ".json";
        anchor.click();
        setError("");
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch {
      setError("No fue posible generar el informe. Revisa el expediente antes de volver a intentar.");
    }
  }

  return <Card className={common.panel} role="region" aria-label="Certificación del fondo">
    <header className={common.between}>
      <h2>Certificación del fondo</h2>
      <Badge tone="warning"><LockKeyhole size={14} aria-hidden /> Ejecución real bloqueada</Badge>
    </header>
    <p>Ensayo administrativo con un solo usuario. El navegador conserva las referencias hasta reiniciar o recargar.
      Los importes del simulador permanecen intactos.</p>
    <div className={styles.columns}>
      <section>
        <h3>Origen de los recursos</h3>
        <p>Corte del {dateLabel(cut.asOf)} en Bogotá. Usa el saldo neto de custodia de ese mismo instante.</p>
        <label className={common.field}>Titularidad del fondo
          <Select value={draft.ownership} onChange={e => update({ ownership: e.target.value as CertificationDraft["ownership"] })}>
            <option value="PENDIENTE">Por determinar</option>
            <option value="PROPIO">Fondo propio</option>
            <option value="TERCEROS">Garantía de terceros</option>
          </Select>
        </label>
        <div className={styles.pair}>
          <label className={common.field}>Fecha del soporte
            <Input type="date" autoComplete="off" value={draft.supportDate} aria-invalid={dateMismatch}
              onChange={e => update({ supportDate: e.target.value })} />
          </label>
          <label className={common.field}>Saldo según el soporte (COP)
            <Input type="text" inputMode="decimal" placeholder="0,00" autoComplete="off" maxLength={24}
              value={amount} aria-invalid={invalid} onChange={e => {
                const raw = e.target.value;
                setAmount(raw);
                update({ amount: /^0([.,]00?)?$/.test(raw.trim()) ? 0 : parseFianzaAmount(raw) });
              }} />
          </label>
        </div>
        <dl className={common.figures}>
          <Figure label="Fianza histórica" value={cut.historical} />
          <Figure label="Estimaciones excluidas" value={-cut.estimated || 0} />
          <Figure label="Retenciones excluidas" value={-cut.held || 0} />
          <Figure label="Base prudente" value={cut.base} highlight />
          {assessment.amount !== null && <>
            <Figure label="Saldo propio declarado" value={assessment.own ?? 0} />
            <Figure label="Saldo de terceros declarado" value={assessment.thirdParty ?? 0} />
            {draft.ownership === "PENDIENTE" && <Figure label="Titularidad pendiente" value={assessment.amount} />}
          </>}
          {difference !== null && <Figure label="Soporte menos base prudente" value={difference} highlight />}
          <Figure label="Autorizado para ejecución real" value={0} />
        </dl>
        <p className={styles.note}>El saldo de terceros se registra por separado y queda fuera de la aprobación interna.
          Para recursos mixtos, identifica primero el importe propio respaldado.</p>
      </section>
      <section>
        <div className={common.between}>
          <h3>Soportes externos</h3>
          <Badge tone={missing.length ? "neutral" : "positive"}>{complete} de {required.length} referencias</Badge>
        </div>
        <ProgressBar value={complete * 100 / required.length} label="Referencias registradas" className={styles.progress} />
        <p>Usa códigos anónimos, por ejemplo DOC-001. Omite datos personales y bancarios.
          Las referencias son declarativas. La aplicación no consulta ni valida los archivos.</p>
        <div className={styles.evidence}>
          {required.map(key => {
            const value = draft.references[key] ?? "";
            const badCode = !!value && !validEvidenceCode(value);
            return <label className={common.field} key={key}>{evidenceLabels[key]}
              <Input data-fianza-evidence={key} autoComplete="off" spellCheck={false} maxLength={32}
                aria-invalid={badCode} placeholder="Código del soporte" value={value}
                onChange={e => update({ references: { ...draft.references, [key]: e.target.value } })} />
              {badCode && <span className={styles.invalid}>Empieza con una letra. Usa de 3 a 32 letras, dígitos o guiones y hasta 6 dígitos seguidos.</span>}
            </label>;
          })}
        </div>
      </section>
    </div>
    <section className={styles.outcome} aria-live="polite">
      <h3>{approved ? "Aprobación simulada registrada" : record ? "Revisión preparada" :
        issues.length ? "Revisión pendiente" : "Listo para preparar"}</h3>
      {(changed || stale) && <p>Los datos cambiaron. La revisión anterior perdió vigencia.</p>}
      {!!cut.receiptCount && <p>Recibos comparados · {cut.receiptCount}. Créditos pendientes de completar o corregir · {cut.unresolvedCredits}.</p>}
      {issues.length > 0 && <ul>{issues.map(item => <li key={item}>{item}</li>)}</ul>}
      {record && <div>
        {record.events.map(event => <p key={event.action}>
          {event.action === "PREPARACION" ? "Preparación" : "Aprobación simulada"} · Administrador {event.actorId} · {dateLabel(event.at)} en Bogotá
        </p>)}
        <p>Expediente {record.id}. Toda edición invalida la revisión.</p>
      </div>}
      <p>La aprobación local carece de validez contable. El informe JSON es editable y contiene solo referencias válidas e importes en centavos.</p>
      {error && <p role="alert" className={common.warning}>{error}</p>}
    </section>
    <div className={styles.actions}>
      <Button variant="secondary" onClick={download}><Download size={16} aria-hidden /> Descargar revisión JSON</Button>
      {!record ? <Button onClick={prepare} disabled={!!issues.length}>Preparar revisión</Button> :
        !approved && <Button onClick={() => setConfirm(true)}>Simular aprobación</Button>}
    </div>
    <ConfirmDialog open={confirm} title="Simular aprobación del fondo"
      description={"Revisión de " + money(cut.base) + " como fondo propio al corte del " + dateLabel(cut.asOf) + " en Bogotá."}
      confirmLabel="Confirmar aprobación simulada" confirmDisabled={!record || approved || !!issues.length}
      onConfirm={approve} onCancel={() => setConfirm(false)}>
      <section>
        <p>El administrador {cut.actorId} participa en ambas etapas de este ejercicio.
          La certificación real sigue pendiente y el saldo autorizado permanece en {money(0)}.</p>
      </section>
    </ConfirmDialog>
  </Card>;
}
