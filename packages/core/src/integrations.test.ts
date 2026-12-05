import { describe, expect, it } from "vitest";
import { assertSupportedIntegrationVersion, integrationEventSchema } from "./integrations";

describe("contrato de eventos de integração", () => {
  it("exige envelope v1 versionado, fonte e organização", () => {
    const event = integrationEventSchema.parse({ id: "00000000-0000-4000-8000-000000000001", event: "enrollment.updated", version: 1, occurredAt: "2026-12-05T22:00:00.000Z", source: "erp:csv", organizationId: "00000000-0000-4000-8000-000000000002", data: { externalId: "aluno-1" } });
    expect(event.version).toBe(1);
    expect(() => integrationEventSchema.parse({ ...event, version: 0 })).toThrow();
  });
  it("recusa uma versão desconhecida em vez de processar um evento incompatível", () => {
    expect(() => assertSupportedIntegrationVersion("enrollment.updated", 2)).toThrow("Unsupported integration event version");
    expect(() => assertSupportedIntegrationVersion("enrollment.updated", 1)).not.toThrow();
  });
});
