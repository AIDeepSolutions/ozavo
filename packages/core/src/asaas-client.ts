import { z } from "zod";
import { collectionInvoiceUrl } from "./collection-rules";

export const asaasEnvironment = z.enum(["sandbox", "production"]);
const id = z.string().min(1).max(200);
export const asaasSubscription = z.object({
  id, customer: id, value: z.number().nonnegative(), cycle: z.literal("MONTHLY"),
  status: z.enum(["ACTIVE", "INACTIVE", "EXPIRED"]), deleted: z.boolean().default(false),
});
export const asaasCustomer = z.object({ id, name: z.string().trim().min(1).max(120), email: z.email().max(254) });
export const asaasEvent = z.object({
  id, event: z.string().regex(/^[A-Z_]+$/).max(100),
  dateCreated: z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/),
  payment: z.object({ id, subscription: id.nullish() }).optional(),
  subscription: z.object({ id }).optional(),
});
export type AsaasEvent = z.output<typeof asaasEvent>;
export const ASAAS_EVENTS = ["PAYMENT_CONFIRMED", "PAYMENT_RECEIVED", "PAYMENT_OVERDUE", "PAYMENT_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED", "SUBSCRIPTION_CREATED", "SUBSCRIPTION_UPDATED", "SUBSCRIPTION_INACTIVATED", "SUBSCRIPTION_DELETED"] as const;

/** Somente hosts oficiais. Sem redirects, timeout finito, sem corpo/erro do provedor nos logs. */
export function asaasClient(environment: z.output<typeof asaasEnvironment>, apiKey: string, fetcher: typeof fetch) {
  const base = environment === "sandbox" ? "https://api-sandbox.asaas.com/v3" : "https://api.asaas.com/v3";
  const get = async (path: string): Promise<unknown> => {
    try {
      const response = await fetcher(`${base}${path}`, { headers: { access_token: apiKey, "User-Agent": "Ozavo" }, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("Asaas API unavailable");
      return await response.json();
    } catch {
      throw new Error("Asaas API unavailable");
    }
  };
  return {
    async subscription(subscriptionId: string) {
      const parsed = asaasSubscription.safeParse(await get(`/subscriptions/${encodeURIComponent(subscriptionId)}`));
      if (!parsed.success || parsed.data.id !== subscriptionId) throw new Error("Asaas subscription invalid or not monthly");
      return parsed.data;
    },
    async customer(customerId: string) {
      const parsed = asaasCustomer.safeParse(await get(`/customers/${encodeURIComponent(customerId)}`));
      if (!parsed.success || parsed.data.id !== customerId) throw new Error("Asaas customer invalid or missing owner email");
      return parsed.data;
    },
  };
}

// --- Recupera (cobrança do responsável pela escola), somente sandbox -----------------------------

/** Evento de pagamento do Recupera. O valor vem em reais, como o Asaas manda. */
export const collectionAsaasEvent = z.object({
  id, event: z.string().regex(/^[A-Z_]+$/).max(100),
  dateCreated: z.string().regex(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/),
  payment: z.object({ id, value: z.number().positive().max(10_000_000) }).optional(),
});
export type CollectionAsaasEvent = z.output<typeof collectionAsaasEvent>;
export const COLLECTION_ASAAS_SANDBOX_BASE = "https://api-sandbox.asaas.com/v3";
const created = z.object({ id });
const createdPayment = z.object({ id, invoiceUrl: z.string().max(1000).optional(), status: z.string().max(50).optional() });

/**
 * Cliente da cobrança do Recupera. Não recebe ambiente: o endereço é o do sandbox e não há como
 * apontá-lo para produção por parâmetro (abrir produção é uma mudança de código e de migration).
 * Só manda o nome do responsável e o valor; nunca telefone, CPF, e-mail ou texto livre da escola.
 */
export function asaasCollectionClient(apiKey: string, fetcher: typeof fetch) {
  const post = async (path: string, body: object): Promise<unknown> => {
    try {
      const response = await fetcher(`${COLLECTION_ASAAS_SANDBOX_BASE}${path}`, {
        method: "POST", headers: { access_token: apiKey, "Content-Type": "application/json", "User-Agent": "Ozavo" },
        body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Asaas API unavailable");
      return await response.json();
    } catch {
      throw new Error("Asaas API unavailable");
    }
  };
  return {
    async createCustomer(name: string): Promise<string> {
      const parsed = created.safeParse(await post("/customers", { name }));
      if (!parsed.success) throw new Error("Asaas customer response invalid");
      return parsed.data.id;
    },
    async createPayment(input: { customer: string; valueCents: number; dueDate: string; description: string; externalReference: string }) {
      const parsed = createdPayment.safeParse(await post("/payments", {
        customer: input.customer, billingType: "UNDEFINED", value: input.valueCents / 100, dueDate: input.dueDate,
        description: input.description, externalReference: input.externalReference,
      }));
      if (!parsed.success) throw new Error("Asaas payment response invalid");
      // O link vai para um `href`: só o https do sandbox do Asaas passa; o resto é descartado e a cobrança fica sem link.
      return { id: parsed.data.id, invoiceUrl: collectionInvoiceUrl(parsed.data.invoiceUrl) ?? undefined, status: parsed.data.status };
    },
  };
}
