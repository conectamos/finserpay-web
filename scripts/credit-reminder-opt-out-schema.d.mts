export const creditReminderOptOutSchemaStatements: readonly string[];
export function installCreditReminderOptOutSchema(client: { query(sql: string): Promise<unknown> }): Promise<void>;
