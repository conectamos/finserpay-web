export const saraExtensionConfirmLabel = 'CONFIRMAR PRÓRROGA';
const offerPrefix = 'Elige el plazo de tu prórroga para la cuota ';
const commitmentPrefix = 'Vas a solicitar una prórroga de ';
const peso = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: 'UTC' });
export const saraExtensionDate = (value: string) => date.format(new Date(value + 'T12:00:00Z'));

export function saraExtensionApproved(expiresOn: string) {
  return 'Tu prórroga quedó aprobada hasta el ' + saraExtensionDate(expiresOn) + '. Recuerda pagar antes de que termine ese día.';
}

type Choice = { days: number; expiresOn: string; promiseAmount: number };
const duration = (days: number) => days === 1 ? '1 día' : '2 días';

export function saraExtensionOffer(installment: number, credit: string, due: string, choices: Choice[]) {
  return offerPrefix + installment + ' del crédito ' + credit + '.\nVence el ' + saraExtensionDate(due) + ' · $' +
    peso.format(choices[0].promiseAmount) + '.\nMáximo 2 días después del vencimiento.\n' +
    choices.map(choice => duration(choice.days) + ' · ' + saraExtensionDate(choice.expiresOn)).join('\n');
}

function previousOffer(installment: number, credit: string, due: string, choices: Choice[]) {
  return offerPrefix + installment + ' del crédito ' + credit + '.\nValor de la cuota: $' +
    peso.format(choices[0].promiseAmount) + '. Vence el ' + saraExtensionDate(due) + '.\n' +
    choices.map(choice => duration(choice.days) + ' · ' + saraExtensionDate(choice.expiresOn)).join('\n');
}

export function saraExtensionCommitment(installment: number, credit: string, choice: Choice) {
  return commitmentPrefix + duration(choice.days) + '.\nCuota ' + installment + ' del crédito ' + credit + '.\n' +
    '¿Confirmas pagar $' + peso.format(choice.promiseAmount) + ' el ' + saraExtensionDate(choice.expiresOn) + '?';
}

function previousCommitment(installment: number, credit: string, choice: Choice) {
  return commitmentPrefix + duration(choice.days) + ' para la cuota ' + installment + ' del crédito ' + credit +
    '.\n¿Confirmas pagar $' + peso.format(choice.promiseAmount) + ' el ' + saraExtensionDate(choice.expiresOn) + '?';
}

// A customer with a previously delivered menu can still use it if the
// amount, credit, due date and offered dates remain exactly the same.
export function matchesSaraExtensionOffer(body: string | undefined, installment: number, credit: string, due: string, choices: Choice[]) {
  return body === saraExtensionOffer(installment, credit, due, choices) || body === previousOffer(installment, credit, due, choices);
}

export function matchesSaraExtensionCommitment(body: string | undefined, installment: number, credit: string, choice: Choice) {
  return body === saraExtensionCommitment(installment, credit, choice) || body === previousCommitment(installment, credit, choice);
}

export function saraExtensionLabels(body: string) {
  if (body.startsWith(offerPrefix)) {
    const lines = body.split('\n');
    return lines.filter(line => /^(1 día|2 días) · \d{1,2} de [a-z]+ de \d{4}$/.test(line))
      .map(line => line.startsWith('1 día') ? 'PRÓRROGA 1 DÍA' : 'PRÓRROGA 2 DÍAS');
  }
  if (body.startsWith(commitmentPrefix) && /\n¿Confirmas pagar \$\d{1,3}(?:\.\d{3})*(?:,\d{1,2})? el \d{1,2} de [a-z]+ de \d{4}\?$/.test(body))
    return [saraExtensionConfirmLabel];
  return [];
}
