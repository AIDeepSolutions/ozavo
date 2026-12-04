import { describe, expect, it } from "vitest";
import type { OrgQuery } from "@ozavo/core";
import { crmSimulado } from "../../test/agenda";
import { serializeAgendaWrites } from "./agenda-reservation";

describe("trava da agenda sem transação", () => {
  it("recusa marcar, remarcar e cancelar em vez de gravar sem trava (t766 R1)", async () => {
    const crm = crmSimulado();
    const sql: string[] = [];
    const q: OrgQuery = { organizationId: "org-1", many: async () => [], one: async () => null, exec: async (text) => { sql.push(text); return 0; } };
    const client = serializeAgendaWrites(crm, "primary", q);
    await expect(client.book({ serviceType: "Visita", startsAt: "2026-11-18T14:00:00-03:00", callId: "c1" })).rejects.toThrow("no transaction");
    await expect(client.reschedule({ appointmentId: "a1", startsAt: "2026-11-18T15:00:00-03:00", callId: "c1" })).rejects.toThrow("no transaction");
    expect(crm.pedidos.marcacoes).toHaveLength(0);
    expect(crm.pedidos.remarcacoes).toHaveLength(0);
    expect(sql).toHaveLength(0);
  });
});
