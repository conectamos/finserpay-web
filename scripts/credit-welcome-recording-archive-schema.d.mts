export const creditWelcomeRecordingArchiveSchemaStatements: readonly string[];
export function installCreditWelcomeRecordingArchiveSchema(client: { query(sql: string): Promise<unknown> }): Promise<void>;
