import { z } from "zod";
import type { ErpConnector } from "./erp";

export const ERP_CONNECTOR_VERSION = 1 as const;
export const erpCsvRowSchema = z.object({ externalId: z.string().min(1), studentStatus: z.enum(["enrolled", "cancelled", "pending"]), paymentStatus: z.enum(["paid", "pending", "overdue"]) });
export type ErpCsvRow = z.infer<typeof erpCsvRowSchema>;
export const erpCsvConnector: ErpConnector<ErpCsvRow[]> = {
  name: "erp-csv", version: 1, config: { version: 1, timeoutMs: 1000, maxAttempts: 1 }, readSnapshot: async (input) => parseErpCsv(input),
};

/** Adaptador de homologação: CSV local, sem rede e sem escrever no ERP. */
export function parseErpCsv(csv: string): ErpCsvRow[] {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0 || lines[0] !== "external_id,student_status,payment_status") throw new Error("ERP CSV header is invalid");
  return lines.slice(1).map((line, index) => {
    const fields = line.split(",");
    if (fields.length !== 3) throw new Error(`ERP CSV row ${index + 2} is invalid`);
    return erpCsvRowSchema.parse({ externalId: fields[0], studentStatus: fields[1], paymentStatus: fields[2] });
  });
}

export function reconcileErpCsv(local: ReadonlyMap<string, Pick<ErpCsvRow, "studentStatus" | "paymentStatus">>, csv: string): { checked: number; divergences: Array<{ externalId: string; local?: object; external: object }> } {
  const rows = parseErpCsv(csv); const divergences = rows.flatMap((row) => {
    const current = local.get(row.externalId); const external = { studentStatus: row.studentStatus, paymentStatus: row.paymentStatus };
    return !current || current.studentStatus !== row.studentStatus || current.paymentStatus !== row.paymentStatus ? [{ externalId: row.externalId, local: current, external }] : [];
  });
  return { checked: rows.length, divergences };
}
