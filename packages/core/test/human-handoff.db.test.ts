import { afterAll, describe, expect, it } from "vitest";
import { assumeHandoff, humanHandoffOpen, listHandoffs, releaseHandoff, requestHandoff } from "../src/human-handoff";
import { saveRealSendSetting } from "../src/real-send";
import { checkSendAllowed } from "../src/send-gate";
import type { OrgQuery } from "../src/types";
import { withOrg } from "../src/with-org";
import { createOrganization, openTestDbs } from "./helpers";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });

// 12:00 em São Paulo: dentro da janela de contato, para o portão não recusar por horário.
const T0 = new Date("2031-03-03T15:00:00Z");
const PHONE = "+5531999991234";
const clock = { now: () => T0 };

async function school(label: string): Promise<{ org: string; ana: string; bia: string }> {
  const org = await createOrganization(app, label);
  return withOrg(app, org, async (q) => {
    const user = async (name: string): Promise<string> => (await q.one<{ id: string }>("insert into users (organization_id, email, name, password_hash, role) values ($1, $2, $3, 'x', 'operator') returning id", [org, `${name}-${org}@example.test`, name]))!.id;
    const ana = await user("Ana");
    const bia = await user("Bia");
    await saveRealSendSetting(q, true, ana, T0);
    return { org, ana, bia };
  });
}
const inOrg = <T>(org: string, fn: (q: OrgQuery) => Promise<T>): Promise<T> => withOrg(app, org, fn);

describe("fila de atendimento humano de texto (RF-04)", () => {
  it("pede, reaproveita a conversa aberta, assume uma vez e devolve", async () => {
    const s = await school("Fila humana ciclo");
    const first = await inOrg(s.org, (q) => requestHandoff(q, { phone: "(31) 99999-1234", reason: "Sem resposta na base", summary: "Perguntou o valor da mensalidade", requestedBy: "agent" }, T0));
    expect(first).toMatchObject({ created: true, handoff: { phone: PHONE, status: "waiting", requestedBy: "agent", reason: "Sem resposta na base" } });
    const again = await inOrg(s.org, (q) => requestHandoff(q, { phone: PHONE, reason: "Outra vez", summary: "x", requestedBy: "agent" }, T0));
    expect(again).toMatchObject({ created: false });
    expect(await inOrg(s.org, (q) => listHandoffs(q, "open", s.ana))).toHaveLength(1);
    const id = "handoff" in first ? first.handoff.id : "";
    expect(await inOrg(s.org, (q) => assumeHandoff(q, id, s.ana, T0))).toMatchObject({ ok: true, handoff: { status: "attending", assignedName: "Ana" } });
    expect(await inOrg(s.org, (q) => assumeHandoff(q, id, s.bia, T0))).toEqual({ ok: false, error: "already_assumed" });
    expect(await inOrg(s.org, (q) => listHandoffs(q, "mine", s.bia))).toEqual([]);
    expect(await inOrg(s.org, (q) => listHandoffs(q, "mine", s.ana))).toHaveLength(1);
    // Outra pessoa não devolve a conversa de Ana; um gestor (force) devolve.
    expect(await inOrg(s.org, (q) => releaseHandoff(q, id, { userId: s.bia, note: null, force: false }, T0))).toEqual({ ok: false, error: "not_assigned" });
    expect(await inOrg(s.org, (q) => releaseHandoff(q, id, { userId: s.ana, note: "Matrícula combinada", force: false }, T0))).toMatchObject({ ok: true, handoff: { status: "closed", closingNote: "Matrícula combinada" } });
    expect(await inOrg(s.org, (q) => releaseHandoff(q, id, { userId: s.ana, note: null, force: false }, T0))).toEqual({ ok: false, error: "already_closed" });
    const events = await withOrg(app, s.org, (q) => q.many<{ kind: string; actor_user_id: string | null }>("select kind, actor_user_id from organization_events where kind like 'human_handoff_%' order by id"));
    expect(events).toEqual([
      { kind: "human_handoff_requested", actor_user_id: null },
      { kind: "human_handoff_assumed", actor_user_id: s.ana },
      { kind: "human_handoff_released", actor_user_id: s.ana },
    ]);
  });

  it("o portão de envio recusa enquanto há conversa aberta e libera ao devolver", async () => {
    const s = await school("Fila humana portão");
    const gate = () => inOrg(s.org, (q) => checkSendAllowed(q, PHONE, "whatsapp", clock, { inboundResponse: true }));
    expect(await gate()).toMatchObject({ allowed: true });
    const requested = await inOrg(s.org, (q) => requestHandoff(q, { phone: PHONE, reason: "Pediu uma pessoa", summary: "Quer falar com a coordenação", requestedBy: "staff" }, T0, s.ana));
    const id = "handoff" in requested ? requested.handoff.id : "";
    // Esperando já suspende: o agente não segue falando enquanto ninguém assumiu.
    expect(await gate()).toMatchObject({ allowed: false, code: "human_attending" });
    await inOrg(s.org, (q) => assumeHandoff(q, id, s.ana, T0));
    expect(await gate()).toMatchObject({ allowed: false, code: "human_attending" });
    expect(await inOrg(s.org, (q) => humanHandoffOpen(q, PHONE))).toBe(true);
    // Outro telefone não é afetado.
    expect(await inOrg(s.org, (q) => checkSendAllowed(q, "+5531988887777", "whatsapp", clock, { inboundResponse: true }))).toMatchObject({ allowed: true });
    await inOrg(s.org, (q) => releaseHandoff(q, id, { userId: s.ana, note: null, force: false }, T0));
    expect(await gate()).toMatchObject({ allowed: true });
  });

  it("a conversa aberta de uma escola não suspende o mesmo telefone em outra", async () => {
    const a = await school("Fila humana A");
    const b = await school("Fila humana B");
    await inOrg(a.org, (q) => requestHandoff(q, { phone: PHONE, reason: "x", summary: "y", requestedBy: "staff" }, T0, a.ana));
    expect(await inOrg(b.org, (q) => humanHandoffOpen(q, PHONE))).toBe(false);
    expect(await inOrg(b.org, (q) => listHandoffs(q, "open", b.ana))).toEqual([]);
  });

  it("telefone inválido não entra na fila", async () => {
    const s = await school("Fila humana inválido");
    expect(await inOrg(s.org, (q) => requestHandoff(q, { phone: "abc", reason: "x", summary: "y", requestedBy: "staff" }, T0))).toEqual({ error: "invalid_phone" });
  });
});
