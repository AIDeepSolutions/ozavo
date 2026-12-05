import { afterAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../test/kit";
import { POST as assume } from "./handoffs/[id]/assume/route";
import { POST as release } from "./handoffs/[id]/release/route";
import { GET as list, POST as create } from "./handoffs/route";

const panel = startPanel();
afterAll(() => panel.close());

interface Item { id: string; phone: string; status: string; assignedName: string | null; history: Array<{ kind: string; actorName: string | null }> }
type Listed = { items: Item[]; canForceRelease: boolean; userId: string };
const view = async (cookie: string, name = "open"): Promise<Listed> => (await call(list, { cookie, query: `?view=${name}` })).data as Listed;
const put = (cookie: string, phone: string) => call(create, { method: "POST", cookie, body: { phone, reason: "Pediu uma pessoa", summary: "Quer falar com a coordenação" } });

describe("a fila de atendimento humano de texto", () => {
  it("a equipe põe na fila, outra pessoa assume, só ela (ou um gestor) devolve, e tudo fica no histórico com o ator", async () => {
    const org = await createOrganization(panel.app, "fila humana api");
    const ana = await createUser(panel.app, org, "attendant");
    const bia = await createUser(panel.app, org, "attendant");
    const gestor = await createUser(panel.app, org, "manager");

    const created = await put(ana.cookie, "(31) 99999-4321");
    expect(created).toMatchObject({ status: 200, data: { status: "waiting", phone: "+5531999994321", requestedBy: "staff" } });
    const id = (created.data as { id: string }).id;
    expect((await view(bia.cookie)).items.map((item) => item.phone)).toEqual(["+5531999994321"]);

    expect((await call(assume, { method: "POST", cookie: ana.cookie, params: { id } })).data).toMatchObject({ status: "attending", assignedName: expect.any(String) });
    const second = await call(assume, { method: "POST", cookie: bia.cookie, params: { id } });
    expect(second).toMatchObject({ status: 409, code: "handoff_assumed" });
    expect((await view(ana.cookie, "mine")).items).toHaveLength(1);
    expect((await view(bia.cookie, "mine")).items).toHaveLength(0);

    // Bia não devolve a conversa de Ana; o gestor devolve.
    expect(await call(release, { method: "POST", cookie: bia.cookie, params: { id }, body: {} })).toMatchObject({ status: 403 });
    expect((await view(gestor.cookie)).canForceRelease).toBe(true);
    expect((await view(bia.cookie)).canForceRelease).toBe(false);
    const done = await call(release, { method: "POST", cookie: gestor.cookie, params: { id }, body: { note: "Matrícula combinada" } });
    expect(done.data).toMatchObject({ status: "closed", closingNote: "Matrícula combinada" });
    expect(await call(release, { method: "POST", cookie: ana.cookie, params: { id }, body: {} })).toMatchObject({ status: 409, code: "handoff_closed" });

    const closed = (await view(ana.cookie, "closed")).items;
    expect(closed).toHaveLength(1);
    expect(closed[0]?.history.map((entry) => entry.kind)).toEqual(["human_handoff_requested", "human_handoff_assumed", "human_handoff_released"]);
    expect(closed[0]?.history.every((entry) => entry.actorName !== null)).toBe(true);
    expect((await view(ana.cookie)).items).toEqual([]);
  });

  it("recusa telefone inválido, visão desconhecida, perfil sem acesso e conversa de outra escola", async () => {
    const org = await createOrganization(panel.app, "fila humana recusas");
    const other = await createOrganization(panel.app, "fila humana outra escola");
    const ana = await createUser(panel.app, org, "attendant");
    const finance = await createUser(panel.app, org, "finance");
    const foreign = await createUser(panel.app, other, "manager");
    expect(await put(ana.cookie, "abc")).toMatchObject({ status: 400, code: "validation_error" });
    expect(await call(list, { cookie: ana.cookie, query: "?view=todas" })).toMatchObject({ status: 400 });
    expect(await call(list, { cookie: finance.cookie })).toMatchObject({ status: 403 });
    const id = ((await put(ana.cookie, "+5531999990001")).data as { id: string }).id;
    expect(await call(assume, { method: "POST", cookie: foreign.cookie, params: { id } })).toMatchObject({ status: 404 });
    expect((await view(foreign.cookie)).items).toEqual([]);
  });
});
