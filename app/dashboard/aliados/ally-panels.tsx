"use client";

import { LockKeyhole, LockKeyholeOpen, MapPin, Plus, Save } from "lucide-react";
import QueryControl from "./datacredito-query-control";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import type { FormEvent } from "react";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { Button, Input, StatusPill } from "@/app/_components/finser-ui";
import {
  formatNumber,
  formatPercent,
  redescuentoPorPlataforma,
  type AliadoItem,
  type ContactoAliado,
  type NuevaSedeState,
  type Rediscounts,
} from "./ally-directory-data";
import styles from "./ally-panels.module.css";

export type NewAllyFields = ContactoAliado & {
  nombre: string;
  codigo: string;
  redescuentoAndroidPorcentaje: string;
  redescuentoIphonePorcentaje: string;
};

export type AllyPanelFeedback = { kind: "error" | "success"; text: string };

type PanelProps = {
  busy: boolean;
  onClose: () => void;
  feedback?: AllyPanelFeedback | null;
};

type NewAllyPanelProps = PanelProps & {
  open: boolean;
  values: NewAllyFields;
  onChange: (field: keyof NewAllyFields, value: string) => void;
  onSave: () => void;
};

type AllyDetailPanelProps = PanelProps & {
  ally: AliadoItem | null;
  canEditRediscounts: boolean;
  accessChange: { activo: boolean } | null;
  onRequestAccessChange?: () => void;
  onCancelAccessChange: () => void;
  onConfirmAccessChange: () => void;
  contact: ContactoAliado;
  rediscounts: Rediscounts;
  siteForm: NuevaSedeState;
  siteUserPlaceholder: string;
  onContactChange: (field: keyof ContactoAliado, value: string) => void;
  onRediscountChange: (field: keyof Rediscounts, value: string) => void;
  onSiteChange: (field: keyof NuevaSedeState, value: string) => void;
  onSaveContact: () => void;
  onSaveRediscounts: () => void;
  onCreateSite: () => void;
};

function PanelFeedback({ feedback }: { feedback?: AllyPanelFeedback | null }) {
  if (!feedback) return null;
  return (
    <p
      className={feedback.kind === "error" ? styles.error : styles.success}
      role={feedback.kind === "error" ? "alert" : "status"}
    >
      {feedback.text}
    </p>
  );
}

function ContactFields({ values, onChange }: {
  values: ContactoAliado;
  onChange: AllyDetailPanelProps["onContactChange"];
}) {
  return (
    <>
      <label>
        Correo electrónico
        <Input
          type="email"
          autoComplete="email"
          maxLength={254}
          value={values.email}
          onChange={(event) => onChange("email", event.target.value)}
          placeholder="Correo para liquidaciones"
        />
      </label>
      <label>
        WhatsApp
        <Input
          type="tel"
          autoComplete="tel"
          maxLength={32}
          value={values.telefonoWhatsapp}
          onChange={(event) => onChange("telefonoWhatsapp", event.target.value)}
          placeholder="Celular con indicativo"
        />
      </label>
    </>
  );
}

function RediscountFields({ values, onChange, placeholder }: {
  values: Rediscounts;
  onChange: AllyDetailPanelProps["onRediscountChange"];
  placeholder: string;
}) {
  return (
    <>
      <label>
        Android (%)
        <Input
          inputMode="decimal"
          value={values.android}
          onChange={(event) => onChange("android", event.target.value)}
          placeholder={placeholder}
        />
      </label>
      <label>
        iPhone (%)
        <Input
          inputMode="decimal"
          value={values.iphone}
          onChange={(event) => onChange("iphone", event.target.value)}
          placeholder={placeholder}
        />
      </label>
    </>
  );
}

export function NewAllyPanel({ open, busy, onClose, values, onChange, onSave, feedback }: NewAllyPanelProps) {
  const canSave = !busy && Boolean(values.nombre.trim());

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canSave) onSave();
  }

  return (
    <FinserSidePanel open={open} title="Nuevo aliado" closeLabel="Cerrar nuevo aliado" busy={busy} onClose={onClose}>
      <PanelFeedback feedback={feedback} />
      <form noValidate onSubmit={submit}>
        <fieldset className={styles.fieldset} disabled={busy}>
          <div className={styles.fields}>
            <label>
              Nombre comercial
              <Input
                required
                value={values.nombre}
                onChange={(event) => onChange("nombre", event.target.value)}
                placeholder="Ej. Punto Celular"
              />
            </label>
            <label>
              Código
              <Input
                value={values.codigo}
                onChange={(event) => onChange("codigo", event.target.value)}
                placeholder="PUNTO-CELULAR"
              />
            </label>
            <ContactFields values={values} onChange={onChange} />
          </div>
          <h3 className={styles.fieldHeading}>Redescuento por plataforma</h3>
          <div className={styles.fields}>
            <RediscountFields
              values={{ android: values.redescuentoAndroidPorcentaje, iphone: values.redescuentoIphonePorcentaje }}
              onChange={(platform, value) => onChange(
                platform === "android" ? "redescuentoAndroidPorcentaje" : "redescuentoIphonePorcentaje",
                value.replace(/[^0-9,.]/g, "").replace(",", "."),
              )}
              placeholder="10"
            />
          </div>
          <div className={styles.actions}>
            <Button type="submit" disabled={!canSave}>
              <Plus size={16} aria-hidden="true" />
              {busy ? "Guardando…" : "Crear aliado"}
            </Button>
          </div>
        </fieldset>
      </form>
    </FinserSidePanel>
  );
}

export function AllyDetailPanel({
  ally, canEditRediscounts, busy, onClose, contact, rediscounts, siteForm, siteUserPlaceholder,
  onContactChange, onRediscountChange, onSiteChange, onSaveContact, onSaveRediscounts, onCreateSite, feedback,
  accessChange, onRequestAccessChange, onCancelAccessChange, onConfirmAccessChange,
}: AllyDetailPanelProps) {
  if (!ally) return null;

  const canCreateSite = !busy && Boolean(siteForm.nombre.trim() && siteForm.usuario.trim() && siteForm.clave.trim());

  return (
    <FinserSidePanel open title={ally.nombre} closeLabel="Cerrar detalle del aliado" busy={busy} onClose={onClose}>
      <div className={styles.identity}>
        <span>{ally.codigo || "Sin código"}</span>
        <StatusPill tone={ally.activo ? "positive" : "neutral"}>{ally.activo ? "Activo" : "Inactivo"}</StatusPill>
      </div>
      <dl className={styles.metrics}>
        <div><dt>Sedes</dt><dd>{formatNumber(ally.totalSedes)}</dd></div>
        <div><dt>Créditos</dt><dd>{formatNumber(ally.totalCreditos)}</dd></div>
        <div><dt>Recaudos</dt><dd>{formatNumber(ally.totalRecaudos)}</dd></div>
      </dl>
      <PanelFeedback feedback={feedback} />
      {onRequestAccessChange ? (
        <section className={styles.section}>
          <h3>Acceso a FINSER PAY</h3>
          <p>{ally.activo
            ? "Las cuentas habilitadas del aliado pueden entrar y operar sus sedes."
            : "El acceso de los administradores, vendedores y sedes de este aliado está bloqueado."}</p>
          <Button variant={ally.activo ? "danger" : "secondary"} disabled={busy} aria-haspopup="dialog" onClick={onRequestAccessChange}>
            {ally.activo ? <LockKeyhole size={16} aria-hidden="true" /> : <LockKeyholeOpen size={16} aria-hidden="true" />}
            {ally.activo ? "Desactivar aliado" : "Reactivar aliado"}
          </Button>
        </section>
      ) : null}
      <section className={styles.section}>
        <h3>Redescuento por plataforma</h3>
        {canEditRediscounts ? (
          <form onSubmit={(event) => { event.preventDefault(); if (!busy) onSaveRediscounts(); }}>
            <fieldset className={styles.fieldset} disabled={busy}>
              <div className={styles.fields}>
                <RediscountFields values={rediscounts} onChange={onRediscountChange} placeholder="0" />
              </div>
              <div className={styles.actions}>
                <Button type="submit" variant="secondary" disabled={busy}><Save size={16} aria-hidden="true" /> Guardar redescuentos</Button>
              </div>
            </fieldset>
          </form>
        ) : (
          <dl className={styles.readonlyRates}>
            <div><dt>Android</dt><dd>{formatPercent(redescuentoPorPlataforma(ally, "android"))}%</dd></div>
            <div><dt>iPhone</dt><dd>{formatPercent(redescuentoPorPlataforma(ally, "iphone"))}%</dd></div>
          </dl>
        )}
      </section>
      <section className={styles.section}>
        <h3>Envío de liquidaciones</h3>
        <p>Las liquidaciones se envían al correo y al WhatsApp registrados. Si solo hay un canal, se usa ese.</p>
        <form noValidate onSubmit={(event) => { event.preventDefault(); if (!busy) onSaveContact(); }}>
          <fieldset className={styles.fieldset} disabled={busy}>
            <div className={styles.fields}>
              <ContactFields values={contact} onChange={onContactChange} />
            </div>
            <div className={styles.actions}>
              <Button type="submit" variant="secondary" disabled={busy}><Save size={16} aria-hidden="true" /> Guardar contacto</Button>
            </div>
          </fieldset>
        </form>
      </section>
      {onRequestAccessChange && <QueryControl key={ally.id} allyId={ally.id} name={ally.nombre} busy={busy} />}
      <section className={styles.section}>
        <h3>Sedes actuales</h3>
        {ally.sedes.length ? (
          <ul className={styles.sites}>
            {ally.sedes.map((sede) => (
              <li key={sede.id}>
                <MapPin size={17} aria-hidden="true" />
                <span><strong>{sede.nombre}</strong><small>{sede.codigo || `SEDE-${sede.id}`}</small></span>
              </li>
            ))}
          </ul>
        ) : <p>Este aliado aún no tiene sedes.</p>}
        <h4 className={styles.fieldHeading}>Crear sede</h4>
        <form onSubmit={(event) => { event.preventDefault(); if (canCreateSite) onCreateSite(); }}>
          <fieldset className={styles.fieldset} disabled={busy}>
            <div className={styles.fields}>
              <label>
                Nombre de sede
                <Input required value={siteForm.nombre} onChange={(event) => onSiteChange("nombre", event.target.value)} />
              </label>
              <label>
                Código
                <Input value={siteForm.codigo} onChange={(event) => onSiteChange("codigo", event.target.value)} />
              </label>
              <label>
                Usuario de acceso
                <Input
                  required
                  value={siteForm.usuario}
                  onChange={(event) => onSiteChange("usuario", event.target.value)}
                  placeholder={siteUserPlaceholder}
                />
              </label>
              <label>
                Clave inicial
                <Input
                  required
                  value={siteForm.clave}
                  onChange={(event) => onSiteChange("clave", event.target.value)}
                  type="password"
                  autoComplete="new-password"
                />
              </label>
            </div>
            <div className={styles.actions}>
              <Button type="submit" disabled={!canCreateSite}><Plus size={16} aria-hidden="true" /> Crear sede</Button>
            </div>
          </fieldset>
        </form>
      </section>
      {onRequestAccessChange && accessChange ? <ConfirmDialog
        open
        title={accessChange.activo ? "Reactivar aliado" : "Desactivar aliado"}
        description={accessChange.activo
          ? `Las cuentas y sedes habilitadas de ${ally.nombre} podrán volver a operar en FINSER PAY.`
          : `Se bloquearán el ingreso y las sesiones de administradores, vendedores y sedes de ${ally.nombre}. Sus créditos, recaudos e historial seguirán disponibles para la administración central.`}
        confirmLabel={accessChange.activo ? "Confirmar reactivación" : "Confirmar desactivación"}
        danger={!accessChange.activo}
        busy={busy}
        onCancel={onCancelAccessChange}
        onConfirm={onConfirmAccessChange}
      /> : null}
    </FinserSidePanel>
  );
}
