import { z } from "zod";

export const ERP_CONNECTOR_CONTRACT_VERSION = 1 as const;
export const erpConnectorConfigSchema = z.object({ version: z.literal(ERP_CONNECTOR_CONTRACT_VERSION), timeoutMs: z.number().int().positive().max(30_000), maxAttempts: z.number().int().min(1).max(5) });
export type ErpConnectorConfig = z.infer<typeof erpConnectorConfigSchema>;
export interface ErpConnector<TSnapshot> {
  readonly name: string;
  readonly version: typeof ERP_CONNECTOR_CONTRACT_VERSION;
  readonly config: ErpConnectorConfig;
  readSnapshot(input: string): Promise<TSnapshot>;
}

async function withTimeout<T>(operation: () => Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("ERP connector timeout")), timeoutMs); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function withErpRetries<T>(operation: () => Promise<T>, config: ErpConnectorConfig): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
    try { return await withTimeout(operation, config.timeoutMs); } catch (error) {
      last = error;
      if (attempt === config.maxAttempts) throw error;
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** Teste de contrato genérico: todo adaptador homologado passa por aqui (versão, config válida, snapshot determinístico). */
export async function assertErpConnectorContract<T>(connector: ErpConnector<T>, validInput: string, invalidInput: string): Promise<void> {
  if (connector.version !== ERP_CONNECTOR_CONTRACT_VERSION) throw new Error("connector version is not the contract version");
  erpConnectorConfigSchema.parse(connector.config);
  const first = await withErpRetries(() => connector.readSnapshot(validInput), connector.config);
  const second = await withErpRetries(() => connector.readSnapshot(validInput), connector.config);
  if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error("connector snapshot is not deterministic");
  let rejected = false;
  try { await connector.readSnapshot(invalidInput); } catch { rejected = true; }
  if (!rejected) throw new Error("connector accepted an invalid input");
}
