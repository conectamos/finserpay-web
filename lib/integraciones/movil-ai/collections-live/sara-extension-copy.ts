export const saraExtensionConfirmLabel = 'CONFIRMAR PRÓRROGA';
const offerPrefix = 'Elige el plazo de tu prórroga para la cuota ';
const commitmentPrefix = 'Vas a solicitar una prórroga de ';
const peso = new Intl.NumberFormat('es-CO', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('es-CO', { dateStyle: 'long', timeZone: 'UTC' });
const localDate = (value: string) => date.format(new Date(value + 'T12:00:00Z'));

export function saraExtensionApproved(expiresOn: string) {
  return 'Tu prórroga quedó aprobada hasta el ' + localDate(expiresOn) + '. Recuerda pagar antes de que termine ese día.';
}

type Choice = { days: number; expiresOn: string; promiseAmount: number };
const duration = (days: number) => days === 1 ? '1 día' : '2 días';

export function saraExtensionOffer(installment: number, credit: string, due: string, choices: Choice[]) {
  return offerPrefix + installment + ' del crédito ' + credit + '.\nValor de la cuota: $' +
    peso.format(choices[0].promiseAmount) + '. Vence el ' + localDate(due) + '.\n' +
    choices.map(choice => duration(choice.days) + ' · ' + localDate(choice.expiresOn)).join('\n');
}

export function saraExtensionCommitment(installment: number, credit: string, choice: Choice) {
  return commitmentPrefix + duration(choice.days) + ' para la cuota ' + installment + ' del crédito ' + credit +
    '.\n¿Confirmas pagar $' + peso.format(choice.promiseAmount) + ' el ' + localDate(choice.expiresOn) + '?';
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
