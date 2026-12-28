import { useId } from "react";
import { ShieldCheck } from "lucide-react";
import {
  CREDIT_AUTHORIZATION_ITEMS,
  CREDIT_AUTHORIZATION_VERSION,
  createEmptyCreditAuthorizationChoices,
  hasRequiredCreditAuthorizations,
  type CreditAuthorizationChoices,
  type CreditAuthorizationKey,
} from "@/lib/credit-authorizations";

type Props = {
  choices: CreditAuthorizationChoices | null;
  registeredPhone: string;
  locked?: boolean;
  historical?: boolean;
  signed?: boolean;
  onChange: (choices: CreditAuthorizationChoices) => void;
};

export default function CreditAuthorizationChecklist({
  choices, registeredPhone, locked = false, historical = false, signed = false, onChange,
}: Props) {
  const headingId = useId();
  const instructionsId = useId();
  const ready = hasRequiredCreditAuthorizations(choices);
  const values = choices ?? createEmptyCreditAuthorizationChoices();
  const missing = CREDIT_AUTHORIZATION_ITEMS.filter(item => item.required && !values[item.key]).length;
  const update = (key: CreditAuthorizationKey, accepted: boolean) => {
    if (!locked) onChange({ ...values, [key]: accepted });
  };
  const renderItem = (item: (typeof CREDIT_AUTHORIZATION_ITEMS)[number]) => (
    <label key={item.key}
      className="flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--fp-radius-md)] border border-[var(--fp-border)] px-3 py-3 text-sm leading-6 has-[:disabled]:cursor-default">
      <input
        type="checkbox"
        name={item.key}
        checked={values[item.key]}
        onChange={event => update(item.key, event.currentTarget.checked)}
        className="mt-1 h-5 w-5 shrink-0 accent-[var(--fp-graphite)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--fp-graphite)]"
      />
      <span>
        <strong className="block text-[var(--fp-graphite)]">{item.label}</strong>
        <span className="block text-[var(--fp-muted)]">{item.text}</span>
        {item.key === "whatsappCredito" && registeredPhone.trim() ? (
          <span className="mt-1 block font-medium text-[var(--fp-graphite)]">
            Número registrado {registeredPhone}
          </span>
        ) : null}
      </span>
    </label>
  );

  return (
    <section aria-labelledby={headingId}
      className="space-y-4 rounded-[var(--fp-radius-lg)] border border-[var(--fp-border)] bg-[var(--fp-surface)] p-4 text-[var(--fp-graphite)] sm:p-5">
      <div className="flex items-start gap-3">
        <ShieldCheck aria-hidden="true" className="h-6 w-6 shrink-0" />
        <div>
          <h4 id={headingId} className="text-lg font-semibold">Autorizaciones del titular</h4>
          <p className="text-sm text-[var(--fp-muted)]">Versión {CREDIT_AUTHORIZATION_VERSION}</p>
        </div>
      </div>
      {historical && !choices ? (
        <p role="status" className="rounded-[var(--fp-radius-md)] bg-[var(--fp-amber-soft)] px-3 py-3 text-sm leading-6">
          Este expediente se preparó sin el checklist digital vigente. No se pueden agregar autorizaciones durante o después de la firma.
        </p>
      ) : (
        <>
          <p id={instructionsId} className="text-sm leading-6 text-[var(--fp-muted)]">
            El titular debe leer y seleccionar personalmente sus autorizaciones. Las decisiones quedarán en el documento que revisará y firmará.
          </p>
          <fieldset disabled={locked} aria-describedby={instructionsId} className="space-y-2">
            <legend className="mb-2 text-sm font-semibold">Autorizaciones necesarias para el trámite</legend>
            {CREDIT_AUTHORIZATION_ITEMS.filter(item => item.required).map(renderItem)}
          </fieldset>
          <fieldset disabled={locked} className="space-y-2">
            <legend className="mb-2 text-sm font-semibold">Canal de comunicación del crédito</legend>
            {CREDIT_AUTHORIZATION_ITEMS.filter(item => item.key === "whatsappCredito").map(renderItem)}
          </fieldset>
          <fieldset disabled={locked} className="space-y-2 border-t border-[var(--fp-border)] pt-3">
            <legend className="mb-2 text-sm font-semibold">Autorización comercial independiente</legend>
            {CREDIT_AUTHORIZATION_ITEMS.filter(item => item.key === "comunicacionesComerciales").map(renderItem)}
            <p className="text-sm leading-6 text-[var(--fp-muted)]">
              WhatsApp y las comunicaciones comerciales son voluntarios. Si una opción queda desmarcada se registra como no autorizada.
            </p>
          </fieldset>
          <p role="status" aria-live="polite"
            className={`rounded-[var(--fp-radius-md)] px-3 py-2 text-sm leading-6 ${ready ? "bg-[var(--fp-lime-soft)]" : "bg-[var(--fp-amber-soft)]"}`}>
            {locked
              ? signed ? "Selección del expediente firmado." : "Las selecciones están bloqueadas durante la preparación y la firma."
              : ready ? "Autorizaciones necesarias seleccionadas. El titular confirmará sus decisiones con la firma."
              : `Faltan ${missing} autorizaciones necesarias para continuar a la firma.`}
          </p>
        </>
      )}
    </section>
  );
}
